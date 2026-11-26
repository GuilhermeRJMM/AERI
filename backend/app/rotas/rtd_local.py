"""Somente JSON pequeno. O PDF nunca atravessa a Vercel neste fluxo."""
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from psycopg.errors import UniqueViolation

from backend.app.autenticacao import exigir_permissao, proteger_csrf
from backend.app.database import conectar, preparar_banco
from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd, _resumo_envio
from backend.app.seguranca_web import registrar_auditoria_cursor
from backend.app.servicos.contratos import cifrar, decifrar
from backend.app.servicos.rtd_executor_local import impressao_envio, validar_pedido_local

router = APIRouter(prefix='/api/rtd-intimacoes/local', tags=['RTD local'], dependencies=[Depends(preparar_banco)])


class Preparacao(BaseModel):
    model_config = ConfigDict(extra='forbid')
    intimacao_id: UUID
    sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    tamanho: int = Field(strict=True, gt=0, le=25*1024*1024)


async def _json(request):
    if request.headers.get('content-type', '').split(';')[0].strip().lower() != 'application/json':
        raise HTTPException(415, 'Use application/json.')
    corpo = bytearray()
    async for parte in request.stream():
        corpo.extend(parte)
        if len(corpo) > 64 * 1024:
            raise HTTPException(413, 'Requisição acima do limite.')
    import json
    try:
        dados = json.loads(corpo)
        if not isinstance(dados, dict):
            raise ValueError()
        return dados
    except ValueError:
        raise HTTPException(422, 'Revise os dados informados.') from None


def _preparacao(cur, ident, usuario):
    cur.execute('''SELECT p.*,i.protocolo,i.fase,i.excluida_em,p.expira_em>NOW() AS valido
        FROM rtd_preparacoes_locais_aeri p JOIN intimacoes_aeri i ON i.id=p.intimacao_id
        WHERE p.id=%s AND p.usuario=%s''', (ident, usuario))
    item = cur.fetchone()
    if not item or item['excluida_em']:
        raise HTTPException(404, 'Preparação não encontrada.')
    return item


@router.post('/preparacoes', status_code=201, dependencies=[Depends(proteger_csrf)])
async def preparar(request: Request, usuario=Depends(exigir_permissao('alterar_intimacoes'))):
    try:
        dados = Preparacao.model_validate(await _json(request))
    except ValidationError:
        raise HTTPException(422, 'Selecione Documentos RTD.pdf, com até 25 MB.') from None
    with conectar() as con, con.cursor() as cur:
        # Serializa a cota por usuário, inclusive cliques de abas distintas.
        cur.execute('SELECT usuario FROM usuarios_aeri WHERE usuario=%s FOR UPDATE', (usuario,))
        cur.execute('SELECT protocolo,fase FROM intimacoes_aeri WHERE id=%s AND excluida_em IS NULL', (dados.intimacao_id,))
        item = cur.fetchone()
        if not item or item['fase'] != 'INTIMACAO':
            raise HTTPException(409, 'Confira a intimação e sua fase antes de preparar o PDF.')
        cur.execute('''SELECT id FROM rtd_preparacoes_locais_aeri WHERE usuario=%s AND intimacao_id=%s
            AND sha256=%s AND tamanho=%s AND estado IN ('AGUARDANDO','LENDO','PRONTO') AND expira_em>NOW()
            ORDER BY criado_em DESC LIMIT 1''', (usuario, dados.intimacao_id, dados.sha256, dados.tamanho))
        existente = cur.fetchone()
        if existente:
            return {'preparacao_id':str(existente['id'])}
        cur.execute("SELECT COUNT(*) AS total FROM rtd_preparacoes_locais_aeri WHERE usuario=%s AND estado IN ('AGUARDANDO','LENDO') AND expira_em>NOW()", (usuario,))
        if cur.fetchone()['total'] >= 5:
            raise HTTPException(429, 'Aguarde o executor concluir as preparações pendentes.')
        ident = uuid4()
        cur.execute('''INSERT INTO rtd_preparacoes_locais_aeri(id,intimacao_id,usuario,sha256,tamanho)
            VALUES (%s,%s,%s,%s,%s)''', (ident,dados.intimacao_id,usuario,dados.sha256,dados.tamanho))
        registrar_auditoria_cursor(cur, request, 'rtd_preparacao_local', 'sucesso', usuario, str(dados.intimacao_id))
        con.commit()
    return {'preparacao_id':str(ident)}


@router.get('/preparacoes/{ident}')
def consultar_preparacao(ident: UUID, usuario=Depends(exigir_permissao('alterar_intimacoes'))):
    with conectar() as con, con.cursor() as cur:
        item = _preparacao(cur, ident, usuario)
        if not item['valido']:
            return {'estado':'EXPIRADO', 'erro':'Preparação expirada. Selecione o PDF novamente.'}
        cur.execute("SELECT EXISTS(SELECT 1 FROM executores_aeri WHERE maquina LIKE %s AND visto_em>NOW()-INTERVAL '90 seconds') AS ativo", ('%:rtd-local',))
        ativo = cur.fetchone()['ativo']
    return {'estado':item['estado'], 'erro':item['erro'], 'executorAtivo':ativo,
            'dados':decifrar(item['dados_cifrados']) if item['estado']=='PRONTO' else None}


@router.post('/envios', status_code=202, dependencies=[Depends(proteger_csrf)])
async def enfileirar(request: Request, usuario=Depends(exigir_permissao('alterar_intimacoes'))):
    corpo = await _json(request)
    try:
        preparacao_id = UUID(str(corpo.get('preparacao_id', '')))
        operacao = UUID(str(corpo.get('chave_operacao', '')))
        dados = validar_pedido_local(corpo)
    except (ValueError, ValidationError):
        raise HTTPException(422, 'Revise e confirme remetente, destinatário, endereço e cartório.') from None
    ambiente = _ambiente_envio_rtd()
    try:
        with conectar() as con, con.cursor() as cur:
            item = _preparacao(cur, preparacao_id, usuario)
            # Serializa por IN: dois cliques, abas ou usuários não criam duas intenções iguais.
            cur.execute('SELECT fase,excluida_em FROM intimacoes_aeri WHERE id=%s FOR UPDATE', (item['intimacao_id'],))
            intimacao = cur.fetchone()
            if not intimacao or intimacao['excluida_em'] or intimacao['fase'] != 'INTIMACAO':
                raise HTTPException(409, 'Confira a fase e o cadastro da intimação.')
            pedido = dados.model_dump(by_alias=True)
            impressao = impressao_envio(item['intimacao_id'],item['sha256'],ambiente,pedido)
            cur.execute('''SELECT e.*,l.impressao AS impressao_salva FROM rtd_notificacao_envios_aeri e
                LEFT JOIN rtd_envios_locais_aeri l ON l.envio_id=e.id
                WHERE e.chave_operacao=%s OR l.impressao=%s ORDER BY e.criado_em LIMIT 1''', (operacao,impressao))
            existente = cur.fetchone()
            if existente:
                if existente['intimacao_id'] != item['intimacao_id']:
                    raise HTTPException(409, 'Chave de operação indisponível. Reabra a intimação.')
                if existente['chave_operacao'] == operacao and existente['impressao_salva'] != impressao:
                    raise HTTPException(409, 'Esta chave já pertence a outro envio. Confira o histórico; alterar o destinatário não altera uma notificação já confirmada.')
                return {'repetido':True, **_resumo_envio(existente)}
            if not item['valido'] or item['estado'] != 'PRONTO':
                raise HTTPException(409, 'Aguarde o PDF ser verificado pelo executor ou selecione novamente.')
            ident = uuid4()
            cur.execute('''INSERT INTO rtd_notificacao_envios_aeri
                (id,chave_operacao,intimacao_id,usuario,estado,cartorio_id,ambiente)
                VALUES (%s,%s,%s,%s,'AGUARDANDO_EXECUTOR',%s,%s) RETURNING *''',
                (ident,operacao,item['intimacao_id'],usuario,dados.cartorio_id,ambiente))
            registro = cur.fetchone()
            cur.execute('''INSERT INTO rtd_envios_locais_aeri(envio_id,preparacao_id,impressao,pedido_cifrado)
                VALUES (%s,%s,%s,%s)''', (ident,preparacao_id,impressao,cifrar(pedido)))
            registrar_auditoria_cursor(cur, request, 'rtd_envio_local_confirmado', 'sucesso', usuario, str(item['intimacao_id']), {'ambiente':ambiente})
            con.commit()
        return _resumo_envio(registro)
    except UniqueViolation:
        # Conflito não permite repetir. O cliente consulta a chave persistida.
        raise HTTPException(409, 'Envio já registrado. Consulte o histórico antes de repetir.') from None


@router.get('/envios/{operacao}')
def consultar_envio(operacao: UUID, usuario=Depends(exigir_permissao('alterar_intimacoes'))):
    with conectar() as con, con.cursor() as cur:
        cur.execute('SELECT * FROM rtd_notificacao_envios_aeri WHERE chave_operacao=%s AND usuario=%s', (operacao,usuario))
        item = cur.fetchone()
    if not item:
        raise HTTPException(404, 'Envio não encontrado.')
    return _resumo_envio(item)


@router.get('/envios/registro/{ident}')
def consultar_registro(ident: UUID, _usuario=Depends(exigir_permissao('alterar_intimacoes'))):
    with conectar() as con, con.cursor() as cur:
        cur.execute('''SELECT e.* FROM rtd_notificacao_envios_aeri e JOIN intimacoes_aeri i ON i.id=e.intimacao_id
            WHERE e.id=%s AND i.excluida_em IS NULL''', (ident,))
        item = cur.fetchone()
    if not item:
        raise HTTPException(404, 'Envio não encontrado.')
    return _resumo_envio(item)
