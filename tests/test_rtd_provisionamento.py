import json
import os
from uuid import uuid4

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization
import pytest

from backend.app.servicos.rtd_provisionamento import (
    assinar, conferir_assinatura, selar, abrir_envelope,
    proteger_windows, desproteger_windows, salvar_credencial, carregar_credencial,
)


@pytest.fixture(autouse=True)
def chave_autenticacao_teste(monkeypatch):
    monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','segredo-sintetico-provisionamento-'*3)


@pytest.fixture(scope='module')
def privada():
    return rsa.generate_private_key(public_exponent=65537,key_size=3072)


def publica(privada):
    return privada.public_key().public_bytes(serialization.Encoding.PEM,serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def test_envelope_somente_para_a_maquina_e_autorizacao(privada):
    ident=uuid4(); segredo='token-sintetico-nao-operacional'
    envelope=selar(publica(privada),ident,'producao',segredo)
    assert segredo not in json.dumps(envelope)
    assert abrir_envelope(privada,ident,'producao',envelope)=={'ambiente':'producao','token':segredo}
    with pytest.raises((ValueError,InvalidTag)):
        abrir_envelope(privada,uuid4(),'producao',envelope)
    with pytest.raises((ValueError,InvalidTag)):
        abrir_envelope(privada,ident,'homologacao',envelope)
    outra=rsa.generate_private_key(public_exponent=65537,key_size=3072)
    with pytest.raises(ValueError):
        abrir_envelope(outra,ident,'producao',envelope)


def test_rejeita_chave_fraca_e_envelope_adulterado(privada):
    fraca=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    with pytest.raises(ValueError):selar(publica(fraca),uuid4(),'producao','token-teste')
    ident=uuid4();envelope=selar(publica(privada),ident,'producao','token-teste')
    envelope['dados']='AAAA'
    with pytest.raises((ValueError,InvalidTag)):abrir_envelope(privada,ident,'producao',envelope)


def test_envelope_novo_forjado_so_com_publica_nao_e_confiavel(privada,monkeypatch):
    import base64
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from backend.app.servicos.rtd_provisionamento import _aad
    monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','segredo-teste-remetente-'*3)
    ident=uuid4();aad=_aad(ident,'producao')
    original=selar(publica(privada),ident,'producao','token-correto-teste')
    # Adversário só tem pública e registro anterior; não usa selar/segredo.
    chave=AESGCM.generate_key(bit_length=256);nonce=os.urandom(12)
    cifrado=AESGCM(chave).encrypt(nonce,json.dumps({'ambiente':'producao','token':'token-de-outra-conta-teste'}).encode(),aad)
    original.update(chave=base64.b64encode(privada.public_key().encrypt(chave,padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=aad))).decode(),nonce=base64.b64encode(nonce).decode(),dados=base64.b64encode(cifrado).decode())
    with pytest.raises(ValueError):abrir_envelope(privada,ident,'producao',original)


def test_hmac_separado_por_dominio_e_corpo(monkeypatch):
    monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','segredo-de-teste-'*4)
    corpo=b'{"teste":true}'
    assinatura=assinar(corpo)
    assert conferir_assinatura(corpo,assinatura)
    assert not conferir_assinatura(corpo+b' ',assinatura)
    assert not conferir_assinatura(corpo,'Bearer qualquer')
    monkeypatch.delenv('AERI_CONTRATOS_ENCRYPTION_KEY')
    monkeypatch.delenv('AERI_BUSCAS_HMAC_KEY',raising=False)
    with pytest.raises(ValueError):assinar(corpo)


@pytest.mark.skipif(os.name!='nt',reason='DPAPI CurrentUser é exclusivo do Windows')
def test_dpapi_real_nao_guarda_token_em_claro(tmp_path,monkeypatch):
    segredo='token-sintetico-nao-operacional'
    cifrado=proteger_windows(segredo.encode())
    assert segredo.encode() not in cifrado
    assert desproteger_windows(cifrado)==segredo.encode()
    arquivo=tmp_path/'credencial.dpapi'
    salvar_credencial({'ambiente':'producao','token':segredo},arquivo)
    assert segredo.encode() not in arquivo.read_bytes()
    with monkeypatch.context() as m:
        for nome in ('AERI_RTD_TOKEN','AERI_RTD_NOTIFICACAO_AMBIENTE'):m.delenv(nome,raising=False)
        assert carregar_credencial(arquivo)
        assert os.environ['AERI_RTD_TOKEN']==segredo
        assert os.environ['AERI_RTD_NOTIFICACAO_AMBIENTE']=='producao'


def test_cache_nao_sobrescreve_configuracao_explicita(tmp_path,monkeypatch):
    monkeypatch.setenv('AERI_RTD_TOKEN','configuracao-explicita-teste')
    monkeypatch.setenv('AERI_RTD_NOTIFICACAO_AMBIENTE','producao')
    assert not carregar_credencial(tmp_path/'nao-existe')
    assert os.environ['AERI_RTD_TOKEN']=='configuracao-explicita-teste'


def test_destino_http_redirect_e_url_com_credencial_sao_recusados():
    from scripts.provisionar_rtd_executor import validar_origem
    assert validar_origem('https://aeri-two.vercel.app')=='https://aeri-two.vercel.app'
    for origem in ('http://aeri-two.vercel.app','https://usuario:senha@aeri-two.vercel.app','https://aeri-two.vercel.app/?token=x','https://aeri-two.vercel.app/#x','https://aeri-two.vercel.app/caminho'):
        with pytest.raises(ValueError):validar_origem(origem)


def test_resposta_perdida_nao_repete_post_de_provisionamento(monkeypatch):
    from scripts.provisionar_rtd_executor import solicitar_liberacao
    from unittest.mock import Mock
    from urllib.error import URLError
    monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','chave-sintetica-de-teste-'*3)
    abrir=Mock(side_effect=URLError('rede indisponível'))
    with pytest.raises(RuntimeError):solicitar_liberacao('https://aeri-two.vercel.app',{'id':str(uuid4()),'desafio':'a'*64,'impressao_publica':'b'*64},abrir=abrir)
    assert abrir.call_count==1


@pytest.mark.skipif(os.name!='nt',reason='DPAPI CurrentUser é exclusivo do Windows')
def test_cache_adulterado_ou_ambiente_divergente_nao_instala(tmp_path,monkeypatch):
    arquivo=tmp_path/'credencial.dpapi'
    salvar_credencial({'ambiente':'producao','token':'sintetico-sem-valor-operacional'},arquivo)
    with monkeypatch.context() as m:
        m.delenv('AERI_RTD_TOKEN',raising=False)
        m.setenv('AERI_RTD_NOTIFICACAO_AMBIENTE','homologacao')
        m.delenv('AERI_RTD_TOKEN_HOMOLOGACAO',raising=False)
        with pytest.raises(ValueError):carregar_credencial(arquivo)
        m.delenv('AERI_RTD_NOTIFICACAO_AMBIENTE')
        arquivo.write_bytes(arquivo.read_bytes()[:-5]+b'errado')
        with pytest.raises((ValueError,OSError)):carregar_credencial(arquivo)
        assert not os.environ.get('AERI_RTD_TOKEN')


@pytest.mark.skipif(os.name!='nt',reason='DPAPI Windows')
def test_duas_instalacoes_nao_compartilham_cache(tmp_path,monkeypatch):
    from backend.app.servicos.rtd_provisionamento import arquivo_credencial
    monkeypatch.setenv('LOCALAPPDATA',str(tmp_path/'perfil'))
    a=tmp_path/'serventia-a';b=tmp_path/'serventia-b'
    salvar_credencial({'ambiente':'producao','token':'credencial-a-sintetica'},instalacao=a)
    salvar_credencial({'ambiente':'producao','token':'credencial-b-sintetica'},instalacao=b)
    assert arquivo_credencial(a)!=arquivo_credencial(b)
    with monkeypatch.context() as m:
        m.delenv('AERI_RTD_TOKEN',raising=False);m.delenv('AERI_RTD_NOTIFICACAO_AMBIENTE',raising=False)
        assert carregar_credencial(instalacao=a)
        assert os.environ['AERI_RTD_TOKEN']=='credencial-a-sintetica'
    with monkeypatch.context() as m:
        m.delenv('AERI_RTD_TOKEN',raising=False);m.delenv('AERI_RTD_NOTIFICACAO_AMBIENTE',raising=False)
        assert carregar_credencial(instalacao=b)
        assert os.environ['AERI_RTD_TOKEN']=='credencial-b-sintetica'


@pytest.mark.skipif(os.name!='nt',reason='DPAPI Windows')
def test_homologacao_explicita_sem_seletor_nao_vira_producao(tmp_path,monkeypatch):
    arquivo=tmp_path/'credencial.dpapi'
    salvar_credencial({'ambiente':'producao','token':'producao-sintetico'},arquivo)
    monkeypatch.delenv('AERI_RTD_NOTIFICACAO_AMBIENTE',raising=False)
    monkeypatch.setenv('AERI_RTD_TOKEN_HOMOLOGACAO','homologacao-explicita-sintetica')
    monkeypatch.delenv('AERI_RTD_TOKEN',raising=False)
    assert not carregar_credencial(arquivo)
    from backend.app.rotas.rtd_intimacoes import _ambiente_envio_rtd
    assert _ambiente_envio_rtd()=='homologacao'
    assert not os.environ.get('AERI_RTD_TOKEN')
