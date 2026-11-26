"""Opt-in: schema efêmero e isolado, sem ler nem alterar registros operacionais."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import threading
from uuid import uuid4
from unittest.mock import patch

import psycopg
from psycopg.rows import dict_row
from psycopg import sql
import pytest
from starlette.requests import Request

from backend.app.rotas import rtd_local
from backend.app.servicos import rtd_executor_local as executor

pytestmark = pytest.mark.skipif(os.getenv('AERI_TEST_RTD_LOCAL_DB') != '1', reason='Exige schema PostgreSQL efêmero opt-in')


def request(payload):
    async def receive():
        return {'type':'http.request', 'body':json.dumps(payload).encode(), 'more_body':False}
    return Request({'type':'http','method':'POST','path':'/','headers':[(b'content-type',b'application/json')],
                    'client':('127.0.0.1',1),'scheme':'http','server':('localhost',80),'query_string':b''}, receive)


@pytest.fixture
def banco(monkeypatch):
    url = os.environ['POSTGRES_URL']
    schema = 'codex_rtd_teste_' + uuid4().hex
    with psycopg.connect(url, autocommit=True) as con:
        con.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))

    @contextmanager
    def conectar():
        with psycopg.connect(url, row_factory=dict_row) as con:
            con.execute("SELECT set_config('search_path', %s, true)", (schema,))
            con.execute("SET LOCAL lock_timeout='3s'")
            con.execute("SET LOCAL statement_timeout='15s'")
            yield con

    try:
        with conectar() as con:
            con.execute('CREATE TABLE usuarios_aeri(usuario varchar(80) PRIMARY KEY)')
            con.execute('CREATE TABLE intimacoes_aeri(id uuid PRIMARY KEY,protocolo text,fase text,excluida_em timestamptz)')
            con.execute('CREATE TABLE executores_aeri(maquina text,visto_em timestamptz)')
            raiz = Path(__file__).resolve().parents[1] / 'backend/app/migrations'
            con.execute((raiz/'053_rtd_notificacoes_enviadas.sql').read_text(encoding='utf8'))
            con.execute((raiz/'069_rtd_executor_local.sql').read_text(encoding='utf8'))
            con.execute("INSERT INTO usuarios_aeri VALUES ('usuario_teste')")
            intimacao, preparacao = uuid4(), uuid4()
            con.execute("INSERT INTO intimacoes_aeri VALUES (%s,'IN01708442C','INTIMACAO',NULL)",(intimacao,))
            con.execute("""INSERT INTO rtd_preparacoes_locais_aeri(id,intimacao_id,usuario,sha256,tamanho,estado)
                VALUES (%s,%s,'usuario_teste',%s,12,'PRONTO')""",(preparacao,intimacao,'a'*64))
        monkeypatch.setattr(rtd_local, 'conectar', conectar)
        monkeypatch.setattr(executor, 'conectar', conectar)
        monkeypatch.setattr(rtd_local, 'registrar_auditoria_cursor', lambda *a, **k:None)
        monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY', 'chave-exclusiva-de-teste-sem-valor-operacional')
        monkeypatch.setenv('AERI_RTD_NOTIFICACAO_AMBIENTE','homologacao')
        yield conectar, intimacao, preparacao
    finally:
        with psycopg.connect(url, autocommit=True) as con:
            con.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


def pedido(preparacao, chave=None):
    endereco = {'CEP':'75650000','Logradouro':'Rua de teste','Numero':'1','Bairro':'Centro','Cidade':'Morrinhos','UF':'GO'}
    return {'preparacao_id':str(preparacao),'chave_operacao':str(chave or uuid4()),'confirmado':True,
            'pedido':{'Remetente':{'Nome':'Remetente de teste','CPFCNPJ':'12345678000190','Endereco':endereco},
                      'CartorioId':123,'CidadeDestino':'Morrinhos','UFDestino':'GO',
                      'InformacoesAdicionais':'Recebido em nome de: Credor de teste, inscrita no CNPJ: 12.345.678/0001-90.',
                      'Notificados':[{'Nome':'Destinatário de teste','CpfCnpj':'12345678900','Endereco':endereco}]}}


def test_duas_abas_com_chaves_novas_criam_um_unico_envio(banco):
    conectar, _, preparacao = banco
    with ThreadPoolExecutor(max_workers=2) as pool:
        resultados = list(pool.map(lambda _: asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste')), range(2)))
    assert resultados[0]['id'] == resultados[1]['id']
    with conectar() as con:
        assert con.execute('SELECT count(*) AS n FROM rtd_notificacao_envios_aeri').fetchone()['n'] == 1
        assert con.execute('SELECT count(*) AS n FROM rtd_envios_locais_aeri').fetchone()['n'] == 1


def test_dois_workers_so_executam_uma_vez_e_crash_nao_reenvia(banco):
    conectar, _, preparacao = banco
    asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    chamadas = []
    def central(*a):
        chamadas.append(1)
        raise RuntimeError('Resposta perdida após aceite simulado')
    with patch.object(executor,'autorizado_cursor',return_value=True), patch.object(executor,'obter_pdf',return_value=b'%PDF-teste'), \
         patch('backend.app.rotas.rtd_intimacoes._concluir_envio_rtd',side_effect=central):
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: executor._processar_envio(), range(2)))
        assert executor._processar_envio() == 'SEM_TRABALHO'
    assert len(chamadas) == 1
    with conectar() as con:
        assert con.execute('SELECT estado FROM rtd_notificacao_envios_aeri').fetchone()['estado'] == 'INCERTO'
    repetido = asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    assert repetido['estado'] == 'INCERTO'


def test_entrega_completa_compartilhada_e_confirmacao_persistida(banco):
    conectar, _, preparacao = banco
    asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    from unittest.mock import Mock
    central = Mock()
    central.cartorios.return_value = [{'id':123}]
    central.enviar_arquivo.return_value = 4321
    central.criar_notificacao.return_value = {'protocolo':'20261126123456789'}
    with patch.object(executor,'autorizado_cursor',return_value=True), patch.object(executor,'obter_pdf',return_value=b'%PDF-teste'), \
         patch('backend.app.rotas.rtd_intimacoes.conectar',conectar), \
         patch('backend.app.rotas.rtd_intimacoes.registrar_auditoria_cursor'), \
         patch('backend.app.rotas.rtd_intimacoes.ClienteRTD',return_value=central):
        executor._processar_envio()
        executor._processar_envio()
    central.enviar_arquivo.assert_called_once()
    central.criar_notificacao.assert_called_once()
    with conectar() as con:
        registro = con.execute('SELECT estado,protocolo FROM rtd_notificacao_envios_aeri').fetchone()
        assert registro == {'estado':'HOMOLOGACAO_OK','protocolo':'20261126123456789'}


def test_chave_reutilizada_com_destinatario_diferente_nao_confirma_outra_pessoa(banco):
    from fastapi import HTTPException
    conectar, _, preparacao = banco
    corpo = pedido(preparacao)
    asyncio.run(rtd_local.enfileirar(request(corpo), 'usuario_teste'))
    with conectar() as con:
        con.execute("UPDATE rtd_notificacao_envios_aeri SET estado='HOMOLOGACAO_OK',protocolo='20261126123456789'")
    corpo['pedido']['Notificados'][0]['Nome'] = 'Outra pessoa de teste'
    with pytest.raises(HTTPException) as erro:
        asyncio.run(rtd_local.enfileirar(request(corpo), 'usuario_teste'))
    assert erro.value.status_code == 409


def test_revogacao_durante_leitura_do_pdf_impede_upload_e_notificacao(banco):
    conectar, _, preparacao = banco
    asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    permitido = True
    def ler(_preparacao):
        nonlocal permitido
        permitido = False
        return b'%PDF-teste'
    with patch.object(executor,'autorizado_cursor',side_effect=lambda *a:permitido), \
         patch.object(executor,'obter_pdf',side_effect=ler), \
         patch('backend.app.rotas.rtd_intimacoes._concluir_envio_rtd') as central:
        executor._processar_envio()
        central.assert_not_called()


def test_worker_antigo_nao_despacha_depois_de_incerto(banco):
    conectar, _, preparacao = banco
    asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    from unittest.mock import Mock
    central = Mock()
    central.cartorios.return_value = [{'id':123}]
    def arquivo(*a):
        with conectar() as con:
            con.execute("UPDATE rtd_notificacao_envios_aeri SET estado='INCERTO'")
        return 4321
    central.enviar_arquivo.side_effect = arquivo
    central.criar_notificacao.return_value = {'protocolo':'20261126123456789'}
    with patch.object(executor,'autorizado_cursor',return_value=True), patch.object(executor,'obter_pdf',return_value=b'%PDF-teste'), \
         patch('backend.app.rotas.rtd_intimacoes.conectar',conectar), \
         patch('backend.app.rotas.rtd_intimacoes.registrar_auditoria_cursor'), \
         patch('backend.app.rotas.rtd_intimacoes.ClienteRTD',return_value=central):
        executor._processar_envio()
    central.criar_notificacao.assert_not_called()


@pytest.mark.parametrize('mudanca', ['permissao','fase','ambiente','expirado','pdf'])
def test_cancelamento_antes_da_chamada_externa(banco, mudanca):
    conectar, intimacao, preparacao = banco
    asyncio.run(rtd_local.enfileirar(request(pedido(preparacao)), 'usuario_teste'))
    if mudanca == 'fase':
        with conectar() as con:
            con.execute("UPDATE intimacoes_aeri SET fase='EDITAL' WHERE id=%s",(intimacao,))
    if mudanca == 'ambiente':
        os.environ['AERI_RTD_NOTIFICACAO_AMBIENTE']='producao'
    if mudanca == 'expirado':
        with conectar() as con:
            con.execute("UPDATE rtd_preparacoes_locais_aeri SET expira_em=NOW()-INTERVAL '1 minute'")
    with patch.object(executor,'autorizado_cursor',return_value=mudanca != 'permissao'), \
         patch.object(executor,'obter_pdf',side_effect=ValueError('PDF alterado') if mudanca=='pdf' else None,return_value=b'%PDF-teste'), \
         patch('backend.app.rotas.rtd_intimacoes._concluir_envio_rtd') as central:
        assert executor._processar_envio() == 'FALHA_VALIDACAO'
        central.assert_not_called()
