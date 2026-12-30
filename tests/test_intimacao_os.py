from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException, Response

from backend.app.servicos import intimacao_os as servico
from backend.app.servicos.tri7 import ProtocoloTri7NaoEncontrado, RespostaTri7Invalida
from backend.app.servicos.tri7_v2 import ClienteTri7V2


@pytest.fixture
def cliente(monkeypatch):
    cliente = Mock()
    monkeypatch.setattr(servico, "_cliente", lambda: cliente)
    cliente.consultar_protocolo.return_value = {
        "numero_protocolo": 123456, "tipo_protocolo": "protocolo", "ordens_servico": [11, 11, 12, 13],
        "titulo": "INTIMAÇÃO",
    }

    def obter(numero, tipo_protocolo):
        if tipo_protocolo == "exame":
            raise ProtocoloTri7NaoEncontrado("Ausente", status=404)
        return cliente.consultar_protocolo.return_value

    cliente.consultar_protocolo.side_effect = obter
    cliente.consultar_ordem_servico.side_effect = lambda numero: {
        "ordem_servico_id": int(numero), "situacao": "Aberta", "tomador": "NÃO DEVOLVER",
        "saldo": {"11": "0.00", "12": None, "13": "-9.12"}[numero],
        "protocolos": [{"tipo_protocolo": "protocolo", "numero_protocolo": 123456}],
        "data_atualizacao_saldo": "2026-12-30T10:39:01",
    }
    return cliente


def test_ordens_distintas_com_saldo_zero_nulo_e_negativo(cliente):
    resultado = servico.consultar_ordens_intimacao("123.456")
    assert cliente.consultar_protocolo.call_count == 2
    cliente.consultar_protocolo.assert_any_call("123456", tipo_protocolo="protocolo")
    assert resultado["protocolo"] == "123.456"
    assert [i["saldo"] for i in resultado["ordens"]] == ["0.00", None, "-9.12"]
    assert cliente.consultar_ordem_servico.call_count == 3
    assert "tomador" not in str(resultado)


@pytest.mark.parametrize("numero", [None, "123.456 / 456.789", "1a", "000", "1.2.3"])
def test_protocolo_ambiguo_nao_consulta(numero, cliente):
    with pytest.raises(ValueError):
        servico.consultar_ordens_intimacao(numero)
    cliente.consultar_protocolo.assert_not_called()


def test_os_sem_vinculo_nao_expoe_saldo(cliente):
    cliente.consultar_ordem_servico.side_effect = None
    cliente.consultar_ordem_servico.return_value = {
        "protocolos": [{"tipo_protocolo": "exame", "numero_protocolo": 123456}], "saldo": "11.12",
    }
    with pytest.raises(ValueError):
        servico.consultar_ordens_intimacao("123456")


def test_sem_os_e_diferente_de_resposta_incompleta(cliente):
    resposta = cliente.consultar_protocolo.return_value
    resposta["ordens_servico"] = []
    assert servico.consultar_ordens_intimacao("123456")["ordens"] == []
    del resposta["ordens_servico"]
    with pytest.raises(ValueError):
        servico.consultar_ordens_intimacao("123456")


def test_confere_identidade_os():
    cliente = SimpleNamespace(_buscar_json_autenticado=Mock(return_value=(200, {"ordem_servico_id": 12})))
    with pytest.raises(RespostaTri7Invalida):
        ClienteTri7V2.consultar_ordem_servico(cliente, 11)
    cliente._buscar_json_autenticado.assert_called_once_with("/v1/cartorio/imoveis/ordens-servico/11", {})


def test_rota_so_consulta_in_ativo(monkeypatch, cliente):
    from unittest.mock import MagicMock
    from backend.app.rotas import intimacoes as rota
    banco = MagicMock()
    cursor = banco.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
    cursor.fetchone.return_value = None
    monkeypatch.setattr(rota, "conectar", banco)
    response = Response()
    with pytest.raises(HTTPException) as erro:
        rota.ordens_servico_intimacao("id", response, "usuario")
    assert erro.value.status_code == 404
    assert "excluida_em IS NULL" in cursor.execute.call_args.args[0]
    cliente.consultar_protocolo.assert_not_called()
    cursor.fetchone.return_value = {"protocolo_tri7": "123.456"}
    assert len(rota.ordens_servico_intimacao("id", response, "usuario")["ordens"]) == 3
    assert response.headers["Cache-Control"] == "private, no-store"


def test_exame_com_prenotacao_confirmada(cliente):
    livro = cliente.consultar_protocolo.return_value
    livro["protocolos_relacionados"] = [{"tipo_protocolo": "exame", "numero_protocolo": 12345}]
    exame = {"tipo_protocolo": "exame", "numero_protocolo": 12345, "titulo": "Intimação",
             "ordens_servico": [], "protocolos_relacionados": [
                 {"tipo_protocolo": "protocolo", "numero_protocolo": 123456}]}
    cliente.consultar_protocolo.side_effect = [ProtocoloTri7NaoEncontrado("Ausente", status=404), exame, livro]
    resultado = servico.consultar_ordens_intimacao("12.345")
    assert resultado["tipo"] == "exame"
    assert resultado["ordens"][0]["prenotacoes"] == ["123456"]
    assert resultado["ordens"][0]["saldo"] == "0.00"
    livro["protocolos_relacionados"] = []
    cliente.consultar_protocolo.side_effect = [ProtocoloTri7NaoEncontrado("Ausente", status=404), exame, livro]
    assert servico.consultar_ordens_intimacao("12345")["ordens"] == []


def test_titulo_incompativel_e_numero_ambiguo_ocultam_saldo(cliente):
    livro = cliente.consultar_protocolo.return_value
    livro["titulo"] = "CÉDULA DE CRÉDITO BANCÁRIO"
    assert "título" in servico.consultar_ordens_intimacao("123456")["aviso"]
    exame = dict(livro, tipo_protocolo="exame", titulo="INTIMAÇÃO")
    cliente.consultar_protocolo.side_effect = [livro, exame]
    assert "existe como" in servico.consultar_ordens_intimacao("123456")["aviso"]
    cliente.consultar_ordem_servico.assert_not_called()
