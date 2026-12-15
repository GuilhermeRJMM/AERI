"""Tratativa prévia: integração do catálogo, da API e da autorização por rascunho."""
from copy import deepcopy
from unittest.mock import patch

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


def test_autorizacao_exige_sessao_csrf_e_rascunho_completo_sem_trocar_usuario():
    app = FastAPI()
    app.include_router(rotas.router)
    app.dependency_overrides[rotas.preparar_banco] = lambda: None
    token = "sessao-de-teste"
    sessao = {"usuario": "operador", "perfil": "PRODUTOR", "deve_trocar_senha": False,
              "pode_acessar_gerador_notas": True}
    rota = "/api/gerador-notas/tratativa/autorizar"
    cabecalhos = {"X-CSRF-Token": autenticacao._derivar_csrf(token)}
    carga = {"nota": nota(), "supervisor": " exemplo.supervisor ", "senha": "Senha fictícia!"}
    with TestClient(app) as client, \
         patch.object(autenticacao, "_obter_sessao", return_value=sessao), \
         patch.object(rotas.tratativa, "obter_restritas", return_value={FALTA}), \
         patch.object(rotas.tratativa, "autorizar_com_senha", return_value={"estado": "APROVADA", "validade_segundos": 1200}) as gravar:
        assert client.post(rota, json=carga, headers=cabecalhos).status_code in (401, 403)
        client.cookies.set(autenticacao.COOKIE_SESSAO, token)
        assert client.post(rota, json=carga).status_code == 403
        assert client.post(rota, content="senha-ficticia", headers=cabecalhos).status_code == 415
        for invalida in ({**carga, "senha": ""}, {**carga, "senha": "x" * 257},
                         {**carga, "nota": {**nota(), "protocolo": "fictício/URL"}},
                         {**carga, "nota": {**nota(), "itens": [{"exigencia": FALTA, "valores": {}}]}}):
            assert client.post(rota, json=invalida, headers=cabecalhos).status_code == 422
        assert client.post("/api/gerador-notas/tratativa/solicitacoes", json=nota(), headers=cabecalhos).status_code in (404, 405)
        assert client.post("/api/gerador-notas/tratativa/solicitacoes/anterior", json={"aprovar": True},
                           headers=cabecalhos).status_code in (404, 405)
        gravar.assert_not_called()
        resposta = client.post(rota, json=carga, headers=cabecalhos)
        assert resposta.status_code == 200
        assert resposta.json()["estado"] == "APROVADA"
        assert resposta.headers["cache-control"] == "no-store"
        assert "set-cookie" not in resposta.headers
        assert gravar.call_args.args[:7] == (
            "operador", assinatura_nota(nota(), [FALTA]), "185650", [FALTA],
            "EXEMPLO.SUPERVISOR", carga["senha"], "",
        )
        sessao["pode_acessar_gerador_notas"] = False
        assert client.post(rota, json=carga, headers=cabecalhos).status_code == 403


@pytest.fixture
def banco_autorizacao():
    with patch.object(rotas.tratativa, "conectar") as conectar, \
         patch.object(rotas.tratativa, "contar_tentativas_invalidas", return_value=0), \
         patch.object(rotas.tratativa, "registrar_tentativa_cursor"), \
         patch.object(rotas.tratativa, "registrar_auditoria_cursor") as auditoria:
        con = conectar.return_value.__enter__.return_value
        cur = con.cursor.return_value.__enter__.return_value
        conta = {
            "usuario": "SUP.TESTE", "perfil": "SUPERVISOR", "mfa_ativo": False,
            "senha_hash": autenticacao.hash_senha("Senha fictícia!"), "mfa_segredo_criptografado": "",
            "permissoes_relacionais": {"acessar_gerador_notas": True, "acessar_rgi": True},
        }
        yield con, cur, conta, auditoria


def simular_autorizacao(senha="Senha fictícia!", codigo_mfa=""):
    return rotas.tratativa.autorizar_com_senha(
        "OPERADOR", "a" * 64, "185650", [FALTA], "SUP.TESTE", senha, codigo_mfa, request(),
    )


def test_senha_valida_libera_apenas_um_rascunho_com_auditoria_sem_segredos(banco_autorizacao):
    _, cur, conta, auditoria = banco_autorizacao
    cur.fetchone.side_effect = [{"ok": True}, {"ok": True}, {"operador": 0, "supervisor": 0}, conta, {"id": "liberacao"}]
    assert simular_autorizacao() == {"estado": "APROVADA", "validade_segundos": 1200}
    assert cur.execute.call_args.args[1][1:4] == ("OPERADOR", "a" * 64, "185650")
    assert cur.execute.call_args.args[1][-1] == "SUP.TESTE"
    assert auditoria.call_args.args[-1] == {"supervisor": "SUP.TESTE", "pendencias": [FALTA]}
    assert "Senha fictícia!" not in repr(cur.execute.call_args_list)
    assert "Senha fictícia!" not in repr(auditoria.call_args_list)


@pytest.mark.parametrize("modo", ["errada", "inexistente", "sem_acesso", "limite", "paralela", "mfa_incorreto"])
def test_supervisao_invalida_nao_grava_aprovacao(banco_autorizacao, modo):
    con, cur, conta, auditoria = banco_autorizacao
    falhas = {"operador": 0, "supervisor": 5 if modo == "limite" else 0}
    if modo == "sem_acesso":
        conta["permissoes_relacionais"]["acessar_gerador_notas"] = False
    if modo == "mfa_incorreto":
        conta["mfa_ativo"] = True
    cur.fetchone.side_effect = [{"ok": modo != "paralela"}, {"ok": True}, falhas,
                                conta if modo != "inexistente" else None]
    with patch.object(rotas.tratativa, "decifrar_segredo", return_value="segredo-de-teste"), \
         patch.object(rotas.tratativa, "validar_totp", return_value=False), pytest.raises(HTTPException) as erro:
        simular_autorizacao(senha="incorreta" if modo == "errada" else "Senha fictícia!", codigo_mfa="000000")
    assert erro.value.status_code == (429 if modo in {"limite", "paralela"} else 428 if modo == "mfa_incorreto" else 422)
    assert not any("INSERT INTO notas_liberacoes_aeri" in c.args[0] for c in cur.execute.call_args_list)
    if modo not in {"limite", "paralela"}:
        con.commit.assert_called_once()
        assert auditoria.call_args.args[3] == "credenciais_invalidas"


def test_supervisor_com_mfa_exige_codigo_mas_nao_cria_sessao(banco_autorizacao):
    _, cur, conta, _ = banco_autorizacao
    conta["mfa_ativo"] = True
    anteriores = [{"ok": True}, {"ok": True}, {"operador": 0, "supervisor": 0}, conta]
    cur.fetchone.side_effect = anteriores
    with pytest.raises(HTTPException) as erro:
        simular_autorizacao()
    assert erro.value.status_code == 428
    cur.fetchone.side_effect = [*anteriores, {"id": "liberacao"}]
    with patch.object(rotas.tratativa, "decifrar_segredo", return_value="segredo-de-teste"), \
         patch.object(rotas.tratativa, "validar_totp", return_value=True):
        assert simular_autorizacao(codigo_mfa="000001")["estado"] == "APROVADA"
    assert not any("sessoes_aeri" in c.args[0] for c in cur.execute.call_args_list)
