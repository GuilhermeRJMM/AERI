import json
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.app.rotas.rtd_provisionamento import router
from backend.app.database import preparar_banco
from backend.app.servicos.rtd_provisionamento import assinar


@pytest.fixture
def cliente(monkeypatch):
    monkeypatch.setenv('AERI_CONTRATOS_ENCRYPTION_KEY','chave-teste-sem-valor-operacional-'*2)
    app=FastAPI();app.include_router(router);app.dependency_overrides[preparar_banco]=lambda:None
    with TestClient(app,base_url='https://aeri-two.vercel.app') as c:yield c


def test_rota_nao_aceita_navegador_get_hmac_errado_ou_corpo_grande(cliente):
    url='/api/integracoes/executor/rtd/provisionamento'
    assert cliente.get(url).status_code==405
    assert cliente.post(url,json={}).status_code==401
    assert cliente.post(url,json={},headers={'Origin':'https://aeri-two.vercel.app'}).status_code==403
    assert cliente.post(url,json={},headers={'Cookie':'sessao=qualquer'}).status_code==403
    assert cliente.post(url,json={},headers={'Host':'outro.example'}).status_code==403
    assert cliente.post(url,content=b'x'*5000,headers={'Content-Type':'application/json'}).status_code==413
    assert cliente.post(url,content='{}',headers={'Content-Type':'text/plain'}).status_code==415


def test_resposta_de_maquina_nao_tem_chave_ou_envelope(cliente):
    dados={'id':str(uuid4()),'desafio':'a'*64,'impressao_publica':'b'*64}
    corpo=json.dumps(dados,separators=(',',':'),sort_keys=True).encode()
    with patch('backend.app.rotas.rtd_provisionamento.emitir',return_value={'ok':True,'ambiente':'producao'}) as emitir:
        r=cliente.post('/api/integracoes/executor/rtd/provisionamento',content=corpo,headers={'Content-Type':'application/json','Authorization':assinar(corpo)})
    assert r.status_code==200
    assert r.json()=={'ok':True,'ambiente':'producao'}
    assert r.headers['cache-control']=='no-store'
    emitir.assert_called_once()
