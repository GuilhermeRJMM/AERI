from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException, Response

from backend.app.servicos import intimacao_os as servico
from backend.app.servicos.tri7 import RespostaTri7Invalida
from backend.app.servicos.tri7_v2 import ClienteTri7V2


@pytest.fixture
def cliente(monkeypatch):
    cliente = Mock()
    monkeypatch.setattr(servico, "_cliente", lambda: cliente)
    cliente.consultar_protocolo.return_value = {
        "numero_protocolo": 123456, "tipo_protocolo": "protocolo", "ordens_servico": [11, 11, 12, 13],
    }
    cliente.consultar_ordem_servico.side_effect = lambda numero: {
        "ordem_servico_id": int(numero), "situacao": "Aberta", "tomador": "NÃO DEVOLVER",
        "saldo": {"11": "0.00", "12": None, "13": "-9.12"}[numero],
        "protocolos": [{"tipo_protocolo": "protocolo", "numero_protocolo": 123456}],
        "data_atualizacao_saldo": "2026-12-30T10:39:01",
    }
    return cliente


def test_ordens_distintas_com_saldo_zero_nulo_e_negativo(cliente):
    resultado = servico.consultar_ordens_intimacao("123.456")
    cliente.consultar_protocolo.assert_called_once_with("123456")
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
