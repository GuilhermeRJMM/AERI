"""Tratativa prévia: integração do catálogo, da API e da autorização por rascunho."""
from copy import deepcopy
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from starlette.requests import Request

from backend.app.gerador_notas.servico import catalogo_para_tela, previa
from backend.app.gerador_notas.tratativa import assinatura_nota, restritas_da_nota
from backend.app.rotas import gerador_notas as rotas
from backend.app import autenticacao

FALTA = "requerimento-nao-apresentado"
INCORRETO = "requerimento-dado-incorreto"


def nota(eid=FALTA):
    return {
        "especie": "devolutiva", "titulo": "Averbação de atualização cadastral",
        "protocolo": "185.650", "judicial": False,
        "itens": [{"exigencia": eid, "valores": {
            "tipo_requerimento": "para averbação da atualização do CCI",
            **({"dado_incorreto": "número da matrícula"} if eid == INCORRETO else {}),
        }}],
    }


def request(perfil="PRODUTOR"):
    r = Request({"type": "http", "method": "POST", "path": "/api/gerador-notas/gerar", "headers": []})
    r.state.sessao = {"perfil": perfil}
    return r


def test_requerimento_incorreto_tem_resumo_formal_e_revisao_pendente():
    e = next(i for i in catalogo_para_tela()["exigencias"] if i["id"] == INCORRETO)
    assert not e["revisado"] and "dado_incorreto" in e["obrigatorios"]
    r = previa(nota(INCORRETO))
    assert not r["faltando"] and "número da matrícula" in r["html"]
    assert "requerimento" in r["html"].lower() and '<section class="nota-formal"' in r["html"]


def test_assinatura_inutiliza_liberacao_se_mudar_nota_ou_regras():
    a = nota()
    digest = assinatura_nota(a, [FALTA])
    for campo, valor in (("titulo", "Outro título"), ("protocolo", "185.651"), ("judicial", True)):
        b = {**a, campo: valor}
        assert assinatura_nota(b, [FALTA]) != digest
    b = deepcopy(a)
    b["itens"][0]["valores"]["tipo_requerimento"] = "para outra averbação"
    assert assinatura_nota(b, [FALTA]) != digest
    assert assinatura_nota(a, [FALTA, INCORRETO]) != digest
    assert assinatura_nota({**a, "liberacao": "qualquer", "supervisor": True}, [FALTA]) == digest


def test_regras_nao_confiam_na_marcacao_enviada_pela_tela():
    a = nota()
    a["itens"][0]["resolucao_direta"] = False
    assert restritas_da_nota(a, {FALTA}) == [FALTA]
    a["itens"].append(a["itens"][0])
    assert restritas_da_nota(a, {FALTA}) == [FALTA]


def test_api_nao_gera_docx_sem_liberacao_registrada():
    with patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "autorizacao", return_value=None), \
         patch.object(rotas, "gerar_documento_com_resumo") as gerar:
        with pytest.raises(HTTPException) as erro:
            rotas.gerar_nota({**nota(), "liberacao": "forjada"}, request(), "operador")
        assert erro.value.status_code == 409
        gerar.assert_not_called()


def test_previa_nao_entrega_texto_da_nota_que_aguarda_liberacao():
    a = nota()
    a["itens"].extend(nota(INCORRETO)["itens"])
    with patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "autorizacao", return_value=None) as autorizar, \
         patch.object(rotas, "previa") as montar:
        with pytest.raises(HTTPException) as erro:
            rotas.gerar_previa(a, "operador")
        assert erro.value.status_code == 409
        autorizar.assert_called_once_with("operador", assinatura_nota(a, [FALTA]))
        montar.assert_not_called()


def test_previa_libera_somente_autor_e_versao_aprovados_e_mantem_itens_comuns():
    a = nota()
    assinatura = assinatura_nota(a, [FALTA])
    def conferir(usuario, chave):
        return "liberacao-ativa" if (usuario, chave) == ("operador", assinatura) else None
    with patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "autorizacao", side_effect=conferir):
        assert "solicitação" in rotas.gerar_previa(a, "operador")["html"]
        assert "matrícula" in rotas.gerar_previa(nota(INCORRETO), "outro-usuario")["html"]
        for carga, usuario in ((a, "outro-usuario"), ({**a, "titulo": "Editado"}, "operador")):
            with pytest.raises(HTTPException) as erro:
                rotas.gerar_previa(carga, usuario)
            assert erro.value.status_code == 409


def test_api_gera_apenas_quando_autorizacao_coincide_com_rascunho_e_autor():
    a = nota()
    with patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "autorizacao", return_value="liberacao-interna") as autorizar, \
         patch.object(rotas, "registrar_auditoria"):
        resp = rotas.gerar_nota(a, request(), "operador")
    autorizar.assert_called_once_with("operador", assinatura_nota(a, [FALTA]))
    assert resp["resumo_incluido"] and resp["conteudo"]


def test_editar_regra_exige_supervisao_e_csrf_mesmo_com_login():
    app = FastAPI()
    app.include_router(rotas.router)
    app.dependency_overrides[rotas.preparar_banco] = lambda: None
    sessao = {"usuario": "operador", "perfil": "PRODUTOR", "deve_trocar_senha": False,
              "pode_acessar_gerador_notas": True}
    token = "sessao-de-teste"
    cabecalhos = {"X-CSRF-Token": autenticacao._derivar_csrf(token)}
    rota = f"/api/gerador-notas/tratativa/{FALTA}"
    with TestClient(app, cookies={autenticacao.COOKIE_SESSAO: token}) as client, \
         patch.object(autenticacao, "_obter_sessao", return_value=sessao), \
         patch.object(rotas.tratativa, "gravar_regra") as gravar:
        assert client.put(rota, json={"exige_contato": False}, headers=cabecalhos).status_code == 403
        sessao["perfil"] = "SUPERVISOR"
        assert client.put(rota, json={"exige_contato": False}).status_code == 403
        gravar.assert_not_called()
        assert client.put(rota, json={"exige_contato": "false"}, headers=cabecalhos).status_code == 422
        assert client.put(rota, json={"exige_contato": False}, headers=cabecalhos).json()["resolucao_direta"] is False
        assert gravar.call_args.args[:3] == (FALTA, False, "operador")


def test_solicitacao_vincula_protocolo_operador_e_pendencia_sem_guardar_nota():
    a = nota()
    with patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "solicitar", return_value={"estado": "PENDENTE"}) as gravar:
        r = request()
        assert rotas.solicitar_liberacao(a, r, "operador")["estado"] == "PENDENTE"
        assert gravar.call_args.args == ("operador", assinatura_nota(a, [FALTA]), "185650", [FALTA], r)
        with pytest.raises(HTTPException) as erro:
            rotas.solicitar_liberacao({**a, "protocolo": "fictício/URL"}, r, "operador")
        assert erro.value.status_code == 422


def test_estado_da_solicitacao_e_privado_e_nao_fica_em_cache():
    app = FastAPI()
    app.include_router(rotas.router)
    app.dependency_overrides[rotas.preparar_banco] = lambda: None
    token = "sessao-de-teste"
    sessao = {"usuario": "operador", "perfil": "PRODUTOR", "deve_trocar_senha": False,
              "pode_acessar_gerador_notas": True}
    id_ = UUID("10000000-0000-4000-8000-000000000001")
    rota = f"/api/gerador-notas/tratativa/solicitacoes/{id_}"
    def obter_sessao(request):
        return sessao if request.cookies.get(autenticacao.COOKIE_SESSAO) == token else None

    with TestClient(app) as client, patch.object(autenticacao, "_obter_sessao", side_effect=obter_sessao):
        assert client.get(rota).status_code == 401
        client.cookies.set(autenticacao.COOKIE_SESSAO, token)
        with patch.object(rotas.tratativa, "estado_solicitacao") as buscar:
            buscar.side_effect = lambda id_, usuario: "APROVADA" if usuario == "operador" else None
            resposta = client.get(rota)
            assert resposta.status_code == 200
            assert resposta.json() == {"estado": "APROVADA"}
            assert resposta.headers["cache-control"] == "no-store"
            buscar.assert_called_once_with(id_, "operador")
            sessao["usuario"] = "outro-operador"
            assert client.get(rota).status_code == 404
