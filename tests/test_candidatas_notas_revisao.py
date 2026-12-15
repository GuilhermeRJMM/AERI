from urllib.parse import urlsplit

import pytest
from fastapi import HTTPException

from backend.app.gerador_notas.servico import candidatas_em_revisao, catalogo_para_tela, redator
from backend.app.rotas.gerador_notas import _validar_carga


def test_candidatas_sao_rastreaveis_e_ficam_fora_do_catalogo_de_emissao():
    lote = candidatas_em_revisao()
    assert lote["estado"] == "aguardando_validacao_juridica"
    assert lote["exemplos"] == 458
    assert len(lote["modelos"]) == len({m["id"] for m in lote["modelos"]}) == 34
    assert sum(m["exemplos"] for m in lote["modelos"]) >= lote["exemplos"]
    emitidas = {m["id"] for m in catalogo_para_tela()["exigencias"]}
    assert all(m["id"] not in emitidas and m["id"] not in redator().cat.exigencias for m in lote["modelos"])
    assert all(m["hipotese"] and m["minuta"] and m["ressalva"] and m["fundamentos"] for m in lote["modelos"])
    for m in lote["modelos"]:
        for f in m["fundamentos"]:
            assert urlsplit(f["url"]).scheme == "https"
            assert f["nome"] and f["referencia"] and f["aplicacao"]
        carga = {"especie": "devolutiva", "titulo": "Teste", "protocolo": "100000",
                 "itens": [{"exigencia": m["id"], "valores": {}}]}
        for exigir_titulo in (True, False):
            with pytest.raises(HTTPException) as erro:
                _validar_carga(carga, exigir_titulo=exigir_titulo)
            assert erro.value.status_code == 422


def test_minuta_de_itcd_distingue_lavratura_e_registro():
    m = next(m for m in candidatas_em_revisao()["modelos"] if m["id"] == "revisao-itcd-guia-ausente")
    assert "Não condicionar a lavratura" in m["ressalva"]
    assert {"CNPFE", "LRP", "RES695"} == {f["fonte"] for f in m["fundamentos"]}
