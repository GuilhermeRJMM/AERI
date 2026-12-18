"""Reconcilia, por leitura, os pedidos criados em uma única remessa RTD."""
import re
from datetime import date
from urllib.parse import urlsplit

from psycopg.types.json import Jsonb

from backend.app.servicos.rtd_cliente import ErroRTD, hash_resumo, validar_url


LIMITE_PAGINAS = 4


def _identidade_arquivo(pedido):
    return tuple(str(pedido.get(campo) or '').strip() for campo in (
        'UrlArquivoEnviado', 'CNS', 'InformacoesAdicionais',
    ))


def localizar_protocolos_lote(cliente, protocolo, total):
    """O POST retorna uma âncora; não deduz protocolos pela numeração."""
    principal = (protocolo,)
    if total <= 1:
        return principal
    try:
        pedido = cliente.pedido(protocolo)
        identidade = _identidade_arquivo(pedido)
        if str(pedido.get('Protocolo')) != protocolo or not all(identidade):
            return principal
        validar_url(identidade[0], urlsplit(cliente.base).hostname)
        desde = date.fromisoformat(str(pedido.get('DataSituacao') or '')[:10])
        encontrados = {protocolo}
        paginas_esperadas = None
        for numero in range(1, LIMITE_PAGINAS + 1):
            pagina = cliente.atualizacoes(desde, numero)
            paginas = pagina['TotalPages']
            if paginas_esperadas is None:
                paginas_esperadas = paginas
            if paginas != paginas_esperadas or paginas > LIMITE_PAGINAS:
                return principal
            for linha in pagina['Data']:
                candidato = str(linha.get('Protocolo') or '')
                if re.fullmatch(r'[0-9]{17}', candidato) and _identidade_arquivo(linha) == identidade:
                    encontrados.add(candidato)
            if len(encontrados) > total:
                return principal
            if numero >= paginas:
                return principal + tuple(sorted(encontrados - {protocolo}))
    except (ErroRTD, ValueError):
        # Uma falha de leitura não invalida o cadastro confirmado pelo POST.
        return principal
    return principal


def vincular_protocolos_lote(cur, id_intimacao, protocolos, retratos=None):
    """Não restaura excluídos nem toma protocolos vinculados a outro IN."""
    vinculados = set()
    for protocolo in sorted(set(protocolos)):
        dados = (retratos or {}).get(protocolo) or {
            'Situacao': 'Enviado pelo Analisador RGI; aguardando consulta na Central',
        }
        cur.execute('''INSERT INTO rtd_pedidos_aeri
            (protocolo,intimacao_id,vinculo,dados,resumo_hash,pendente,tentar_em)
            SELECT %s,%s,'ENVIO_AERI',%s,%s,TRUE,NOW()
            WHERE NOT EXISTS (SELECT 1 FROM rtd_protocolos_excluidos_aeri WHERE protocolo=%s)
            ON CONFLICT(protocolo) DO UPDATE SET
                intimacao_id=EXCLUDED.intimacao_id,
                vinculo=CASE WHEN rtd_pedidos_aeri.intimacao_id=EXCLUDED.intimacao_id
                    THEN rtd_pedidos_aeri.vinculo ELSE 'ENVIO_AERI' END,
                pendente=TRUE,tentar_em=NOW(),erro=NULL,alterado_em=NOW()
            WHERE rtd_pedidos_aeri.intimacao_id IS NULL
                OR rtd_pedidos_aeri.intimacao_id=EXCLUDED.intimacao_id
            RETURNING protocolo''',
            (protocolo, id_intimacao, Jsonb(dados), hash_resumo(dados), protocolo))
        if cur.fetchone():
            vinculados.add(protocolo)
    return vinculados
