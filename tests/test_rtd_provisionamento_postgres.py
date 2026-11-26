"""PostgreSQL efêmero exclusivo; nenhum dado operacional ou token real."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
from uuid import uuid4

from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization
from fastapi import HTTPException
import psycopg
from psycopg import sql
from psycopg.rows import dict_row
import pytest

from backend.app.servicos.rtd_provisionamento import emitir_envelope_cursor, consumir_envelope_cursor, abrir_envelope

pytestmark=pytest.mark.skipif(os.getenv('AERI_TEST_RTD_LOCAL_DB')!='1',reason='Schema efêmero PostgreSQL opt-in')


@pytest.fixture
def autorizacao(monkeypatch):
    from backend.app.servicos import rtd_provisionamento as servico
    url=os.environ['POSTGRES_URL'];schema='codex_rtd_prov_teste_'+uuid4().hex
    with psycopg.connect(url,autocommit=True) as con:con.execute(sql.SQL('CREATE SCHEMA {}').format(sql.Identifier(schema)))
    @contextmanager
    def conectar():
        with psycopg.connect(url,row_factory=dict_row) as con:
            con.execute("SELECT set_config('search_path',%s,true)",(schema,))
            con.execute("SET LOCAL lock_timeout='3s'")
            con.execute("SET LOCAL statement_timeout='15s'")
            yield con
    privada=rsa.generate_private_key(public_exponent=65537,key_size=3072)
    publica=privada.public_key().public_bytes(serialization.Encoding.PEM,serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    ident=uuid4();desafio='a'*64;impressao=hashlib.sha256(publica.encode()).hexdigest()
    try:
        with conectar() as con:
            con.execute((Path(__file__).parents[1]/'backend/app/migrations/070_rtd_provisionamento.sql').read_text(encoding='utf8'))
            con.execute('''INSERT INTO rtd_provisionamentos_aeri(id,maquina,chave_publica,impressao_publica,desafio_hash,ambiente)
                VALUES (%s,'maquina-teste',%s,%s,%s,'producao')''',(ident,publica,impressao,hashlib.sha256(desafio.encode()).hexdigest()))
        monkeypatch.setenv('AERI_RTD_TOKEN','token-de-teste-sem-valor-operacional')
        monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','segredo-sintetico-provisionamento-'*3)
        monkeypatch.setenv('AERI_RTD_NOTIFICACAO_AMBIENTE','producao')
        yield conectar,ident,desafio,impressao,privada
    finally:
        with psycopg.connect(url,autocommit=True) as con:con.execute(sql.SQL('DROP SCHEMA {} CASCADE').format(sql.Identifier(schema)))


def test_entrega_uma_vez_apaga_envelope_e_nao_responde_token(autorizacao):
    conectar,ident,desafio,impressao,privada=autorizacao
    with conectar() as con:resposta=emitir_envelope_cursor(con.cursor(),ident,desafio,impressao)
    assert 'token' not in json.dumps(resposta)
    with conectar() as con:envelope,ambiente=consumir_envelope_cursor(con.cursor(),ident,desafio)
    assert abrir_envelope(privada,ident,ambiente,envelope)['token']=='token-de-teste-sem-valor-operacional'
    with conectar() as con:
        registro=con.execute('SELECT estado,envelope FROM rtd_provisionamentos_aeri WHERE id=%s',(ident,)).fetchone()
        assert registro=={'estado':'CONSUMIDO','envelope':None}
        with pytest.raises(ValueError):consumir_envelope_cursor(con.cursor(),ident,desafio)
    with conectar() as con:
        with pytest.raises(ValueError):emitir_envelope_cursor(con.cursor(),ident,desafio,impressao)


@pytest.mark.parametrize('falha',['desafio','impressao','expirado','ambiente','publica_trocada'])
def test_autorizacao_errada_nao_exporta_segredo(autorizacao,falha):
    conectar,ident,desafio,impressao,_=autorizacao
    with conectar() as con:
        if falha=='expirado':con.execute("UPDATE rtd_provisionamentos_aeri SET expira_em=clock_timestamp()-INTERVAL '1 second'")
        if falha=='ambiente':con.execute("UPDATE rtd_provisionamentos_aeri SET ambiente='homologacao'")
        if falha=='publica_trocada':con.execute("UPDATE rtd_provisionamentos_aeri SET chave_publica='chave-substituida'")
    with conectar() as con:
        with pytest.raises(ValueError):emitir_envelope_cursor(con.cursor(),ident,'b'*64 if falha=='desafio' else desafio,'b'*64 if falha=='impressao' else impressao)
    with conectar() as con:assert con.execute('SELECT envelope FROM rtd_provisionamentos_aeri').fetchone()['envelope'] is None


def test_duas_consumidoras_nao_obtem_o_mesmo_envelope(autorizacao):
    conectar,ident,desafio,impressao,_=autorizacao
    with conectar() as con:emitir_envelope_cursor(con.cursor(),ident,desafio,impressao)
    def consumir(_):
        try:
            with conectar() as con:return bool(consumir_envelope_cursor(con.cursor(),ident,desafio))
        except ValueError:return False
    with ThreadPoolExecutor(max_workers=2) as pool:resultados=list(pool.map(consumir,range(2)))
    assert sorted(resultados)==[False,True]


def test_duas_liberacoes_concorrentes_nao_reemitem_envelope(autorizacao):
    conectar,ident,desafio,impressao,_=autorizacao
    def emitir(_):
        try:
            with conectar() as con:return emitir_envelope_cursor(con.cursor(),ident,desafio,impressao)['ok']
        except ValueError:return False
    with ThreadPoolExecutor(max_workers=2) as pool:resultados=list(pool.map(emitir,range(2)))
    assert sorted(resultados)==[False,True]


def test_envelope_expirado_nao_e_consumido(autorizacao):
    conectar,ident,desafio,impressao,_=autorizacao
    with conectar() as con:
        emitir_envelope_cursor(con.cursor(),ident,desafio,impressao)
        con.execute("UPDATE rtd_provisionamentos_aeri SET envelope_expira_em=clock_timestamp()-INTERVAL '1 second'")
    with conectar() as con:
        with pytest.raises(ValueError):consumir_envelope_cursor(con.cursor(),ident,desafio)


def test_cli_resposta_perdida_so_consulta_envelope_e_nunca_notifica(autorizacao,monkeypatch):
    if os.name!='nt':pytest.skip('Provisionador exclusivo do Windows')
    from unittest.mock import Mock
    from scripts import provisionar_rtd_executor as cli
    conectar,*_=autorizacao
    monkeypatch.setattr(cli,'conectar',conectar)
    monkeypatch.setattr(cli,'registrar_auditoria_cursor',lambda *a,**k:None)
    def liberar(_origem,dados):
        with conectar() as con:emitir_envelope_cursor(con.cursor(),dados['id'],dados['desafio'],dados['impressao_publica'])
        raise RuntimeError('Resposta perdida depois do commit simulado')
    transporte=Mock(side_effect=liberar)
    monkeypatch.setattr(cli,'solicitar_liberacao',transporte)
    salvar=Mock();monkeypatch.setattr(cli,'salvar_credencial',salvar)
    central=Mock();central.cartorios.return_value=[{'id':123,'nome':'Teste'}]
    monkeypatch.setattr('backend.app.servicos.rtd_cliente.ClienteRTD',Mock(return_value=central))
    # A emissão do servidor usa o mesmo Mock, com token sintético explicitamente.
    central.token='token-de-teste-sem-valor-operacional'
    resultado=cli.provisionar('https://aeri-two.vercel.app','producao')
    assert resultado['instalado'] and resultado['notificacoesEnviadas']==0
    transporte.assert_called_once();salvar.assert_called_once()
    central.cartorios.assert_called_once_with('GO','Morrinhos')
    central.enviar_arquivo.assert_not_called();central.criar_notificacao.assert_not_called()
