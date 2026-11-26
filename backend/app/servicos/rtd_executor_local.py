"""Fila local RTD: nenhuma chamada de escrita é repetida automaticamente."""
import hashlib
import json
import os
from pathlib import Path
from uuid import uuid4

from backend.app.database import conectar
from backend.app.servicos.contratos import cifrar, decifrar
from backend.app.servicos.rtd_arquivos_locais import guardar_snapshot, ler_snapshot, limpar_snapshots


def impressao_envio(intimacao, sha, ambiente, pedido):
    bruto = json.dumps([str(intimacao), sha, ambiente, pedido], sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(bruto.encode()).hexdigest()


def pode_executar(estado, autorizado, fase, ambiente, atual):
    return estado == 'AGUARDANDO_EXECUTOR' and autorizado and fase == 'INTIMACAO' and ambiente == atual


def validar_pedido_local(corpo):
    if corpo.get('confirmado') is not True:
        raise ValueError('Confirme a revisão e o envio da notificação.')
    from backend.app.rotas.rtd_intimacoes import PedidoNotificacao
    return PedidoNotificacao.model_validate(corpo.get('pedido'))


def autorizado_cursor(cur, usuario):
    from backend.app.autenticacao import permissoes_sessao
    from backend.app.permissoes import selecionar_usuarios_com_permissoes
    cur.execute(selecionar_usuarios_com_permissoes('WHERE u.usuario=%s', ordem=''), (usuario,))
    registro = cur.fetchone()
    return bool(registro and registro['ativo'] and permissoes_sessao(registro).get('alterar_intimacoes'))


def autorizacao_atual_cursor(cur, envio_id, ambiente, estado):
    """Releitura após I/O. No despacho, o lock persiste durante o POST externo."""
    from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd
    cur.execute('''SELECT e.usuario,e.estado,e.ambiente,i.fase,i.excluida_em,
        p.estado AS preparacao_estado,p.expira_em>clock_timestamp() AS valido,
        e.alterado_em>clock_timestamp()-INTERVAL '5 minutes' AS recente
        FROM rtd_notificacao_envios_aeri e JOIN rtd_envios_locais_aeri l ON l.envio_id=e.id
        JOIN rtd_preparacoes_locais_aeri p ON p.id=l.preparacao_id
        JOIN intimacoes_aeri i ON i.id=e.intimacao_id WHERE e.id=%s FOR UPDATE OF e''', (envio_id,))
    atual = cur.fetchone()
    return bool(atual and atual['estado'] == estado and atual['ambiente'] == ambiente == _ambiente_envio_rtd()
                and atual['fase']=='INTIMACAO' and not atual['excluida_em'] and atual['valido']
                and atual['preparacao_estado']=='PRONTO' and (estado!='ENVIANDO' or atual['recente'])
                and autorizado_cursor(cur, atual['usuario']))


def raiz_privada():
    return Path(os.getenv('LOCALAPPDATA') or Path.home()) / 'AnalisadorRGI' / 'rtd-privado'


def obter_pdf(preparacao):
    try:
        return ler_snapshot(raiz_privada(), preparacao['id'], preparacao['sha256'], preparacao['tamanho'])
    except FileNotFoundError:
        from ferramentas.abrir_pasta_intimacao import localizar_pasta_existente, RAIZES_BUSCA
        pasta = localizar_pasta_existente(preparacao['protocolo'])
        if not pasta:
            raise ValueError('Pasta do IN não localizada. Salve Documentos RTD.pdf na pasta deste IN acessível ao executor.')
        if not any(pasta.resolve().is_relative_to(raiz.resolve()) for raiz in RAIZES_BUSCA):
            raise ValueError('Pasta do IN fora das raízes autorizadas.')
        guardar_snapshot(pasta, raiz_privada(), preparacao['id'], preparacao['sha256'], preparacao['tamanho'])
        return ler_snapshot(raiz_privada(), preparacao['id'], preparacao['sha256'], preparacao['tamanho'])


def _falha_envio(ident, mensagem):
    with conectar() as con, con.cursor() as cur:
        cur.execute("UPDATE rtd_notificacao_envios_aeri SET estado='FALHA_VALIDACAO',erro=%s,alterado_em=NOW() WHERE id=%s AND estado='AGUARDANDO_EXECUTOR'", (mensagem, ident))
        con.commit()


def processar_rtd_local():
    from ferramentas.abrir_pasta_intimacao import RAIZES_BUSCA
    from backend.app.servicos.executor_presenca import registrar_presenca
    # Não permite que uma instância na nuvem reclame esta fila.
    if not any(raiz.is_dir() for raiz in RAIZES_BUSCA):
        return 'SEM_REDE'
    from backend.app.servicos.rtd_cliente import ClienteRTD, ErroRTD
    from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd
    try:
        ClienteRTD(ambiente=_ambiente_envio_rtd())
    except ErroRTD:
        # Configuração incompleta não consome nem cancela intenções dos usuários.
        return 'SEM_CONFIGURACAO'
    limpar_snapshots(raiz_privada())
    registrar_presenca((os.getenv('COMPUTERNAME') or 'local')[:100] + ':rtd-local', indexa=False)
    with conectar() as con, con.cursor() as cur:
        cur.execute("""UPDATE rtd_preparacoes_locais_aeri SET estado='EXPIRADO',dados_cifrados=NULL,lease=NULL
            WHERE expira_em<=NOW() AND estado<>'EXPIRADO'""")
        cur.execute("""UPDATE rtd_preparacoes_locais_aeri SET estado='FALHA',lease=NULL,
            erro='Leitura interrompida. Selecione o PDF novamente.',alterado_em=NOW()
            WHERE estado='LENDO' AND alterado_em<NOW()-INTERVAL '5 minutes'""")
        cur.execute("""UPDATE rtd_notificacao_envios_aeri SET estado='INCERTO',
            erro='Execução interrompida. Confira na Central antes de qualquer nova tentativa.',alterado_em=NOW()
            WHERE id IN (SELECT envio_id FROM rtd_envios_locais_aeri)
            AND estado='ENVIANDO' AND alterado_em<NOW()-INTERVAL '5 minutes'""")
        cur.execute("""UPDATE rtd_envios_locais_aeri l SET pedido_cifrado=NULL FROM rtd_notificacao_envios_aeri e
            WHERE e.id=l.envio_id AND e.estado<>'AGUARDANDO_EXECUTOR'
            AND e.alterado_em<NOW()-INTERVAL '24 hours'""")
        cur.execute("""SELECT p.*,i.protocolo,i.fase,i.excluida_em FROM rtd_preparacoes_locais_aeri p
            JOIN intimacoes_aeri i ON i.id=p.intimacao_id WHERE p.estado='AGUARDANDO' AND p.expira_em>NOW()
            ORDER BY p.criado_em FOR UPDATE OF p SKIP LOCKED LIMIT 1""")
        preparacao = cur.fetchone()
        lease = uuid4()
        if preparacao:
            cur.execute("UPDATE rtd_preparacoes_locais_aeri SET estado='LENDO',lease=%s,alterado_em=NOW() WHERE id=%s", (lease, preparacao['id']))
        con.commit()
    if preparacao:
        try:
            with conectar() as con, con.cursor() as cur:
                autorizado = autorizado_cursor(cur, preparacao['usuario'])
            if not autorizado or preparacao['fase'] != 'INTIMACAO' or preparacao['excluida_em']:
                raise ValueError('Preparação cancelada: confira as permissões e a fase do IN.')
            conteudo = obter_pdf(preparacao)
            try:
                from backend.app.servicos.documentos_intimacao import extrair_dados_documento_rtd
                from backend.app.servicos.enderecos_documentos_intimacao import completar_ceps_rtd
                dados = completar_ceps_rtd(extrair_dados_documento_rtd(conteudo, preparacao['protocolo']))
            except Exception:
                dados = {'devedores':[], 'enderecos':[], 'avisos':['PDF verificado. A leitura automática falhou; confira e preencha os campos manualmente.']}
            estado, erro, dados_cifrados = 'PRONTO', None, cifrar(dados)
        except (OSError, ValueError):
            estado, erro, dados_cifrados = 'FALHA', 'Não foi possível verificar o PDF. Salve o mesmo Documentos RTD.pdf na pasta deste IN e selecione novamente.', None
        with conectar() as con, con.cursor() as cur:
            cur.execute("""UPDATE rtd_preparacoes_locais_aeri SET estado=%s,erro=%s,dados_cifrados=%s,lease=NULL,alterado_em=NOW()
                WHERE id=%s AND estado='LENDO' AND lease=%s AND expira_em>NOW()""", (estado, erro, dados_cifrados, preparacao['id'], lease))
            con.commit()
        return estado
    return _processar_envio()


def _processar_envio():
    from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd, _concluir_envio_rtd, PedidoNotificacao
    with conectar() as con, con.cursor() as cur:
        cur.execute("""SELECT e.*,l.pedido_cifrado,p.id AS preparacao_id,p.sha256,p.tamanho,
            p.estado AS preparacao_estado,p.expira_em>NOW() AS valido,i.protocolo AS protocolo_in,i.fase,i.excluida_em
            FROM rtd_notificacao_envios_aeri e JOIN rtd_envios_locais_aeri l ON l.envio_id=e.id
            JOIN rtd_preparacoes_locais_aeri p ON p.id=l.preparacao_id JOIN intimacoes_aeri i ON i.id=e.intimacao_id
            WHERE e.estado='AGUARDANDO_EXECUTOR' ORDER BY e.criado_em
            FOR UPDATE OF e SKIP LOCKED LIMIT 1""")
        envio = cur.fetchone()
        if not envio:
            return 'SEM_TRABALHO'
        autorizado = autorizado_cursor(cur, envio['usuario'])
        if (not pode_executar(envio['estado'], autorizado, envio['fase'], envio['ambiente'], _ambiente_envio_rtd())
                or envio['excluida_em'] or not envio['valido'] or envio['preparacao_estado'] != 'PRONTO'):
            cur.execute("UPDATE rtd_notificacao_envios_aeri SET estado='FALHA_VALIDACAO',erro=%s,alterado_em=NOW() WHERE id=%s",
                        ('Envio cancelado: preparação expirada, permissões, ambiente ou fase alterados.', envio['id']))
            con.commit()
            return 'FALHA_VALIDACAO'
        # Valida dados/arquivo ANTES do marco irreversível, mantendo o lock.
        try:
            dados = PedidoNotificacao.model_validate(decifrar(envio['pedido_cifrado']))
            conteudo = obter_pdf({'id':envio['preparacao_id'], 'protocolo':envio['protocolo_in'], 'sha256':envio['sha256'], 'tamanho':envio['tamanho']})
        except Exception:
            cur.execute("UPDATE rtd_notificacao_envios_aeri SET estado='FALHA_VALIDACAO',erro=%s,alterado_em=NOW() WHERE id=%s",
                        ('PDF ou dados indisponíveis. Nenhuma notificação foi enviada.', envio['id']))
            con.commit()
            return 'FALHA_VALIDACAO'
        if not autorizacao_atual_cursor(cur, envio['id'], envio['ambiente'], 'AGUARDANDO_EXECUTOR'):
            cur.execute("UPDATE rtd_notificacao_envios_aeri SET estado='FALHA_VALIDACAO',erro=%s,alterado_em=NOW() WHERE id=%s",
                        ('Envio cancelado: autorização alterada durante a preparação.', envio['id']))
            con.commit()
            return 'FALHA_VALIDACAO'
        cur.execute("UPDATE rtd_notificacao_envios_aeri SET estado='ENVIANDO',alterado_em=clock_timestamp() WHERE id=%s", (envio['id'],))
        con.commit()
    try:
        _concluir_envio_rtd(None, envio['usuario'], envio['intimacao_id'], envio['id'], dados, envio['ambiente'], 'Documentos RTD.pdf', conteudo)
    except Exception:
        # Inclusive queda no banco após a Central aceitar: nunca repetir o POST.
        with conectar() as con, con.cursor() as cur:
            cur.execute("""UPDATE rtd_notificacao_envios_aeri SET estado='INCERTO',erro=%s,alterado_em=NOW()
                WHERE id=%s AND estado='ENVIANDO'""", ('Sem confirmação final. Confira na Central; não foi agendada repetição.', envio['id']))
            con.commit()
    return 'PROCESSADO'
