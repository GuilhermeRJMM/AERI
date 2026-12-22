"""Amostra de referência: as 79 exigências sem preenchimento do Criador de Notas."""
import hashlib
import html
import re

import pytest
from fastapi import HTTPException

from backend.app.gerador_notas.servico import previa, redator, catalogo_para_tela
from backend.app.gerador_notas.tratativa import PADRAO
from backend.app.rotas.gerador_notas import _validar_carga


def test_79_previas_distintas_e_sete_redacoes_originais_preservadas():
    modelos = redator().cat.exigencias
    itens = [{"exigencia": eid} for eid in modelos]
    par = previa({"titulo": "Exemplo", "itens": itens})
    blocos = re.findall(r'<div class="p-exigencia">(.*?)</div>', par["html_formal"])
    linhas = [html.unescape(re.sub("<[^>]+>", "", b)).split(". ", 1)[1] for b in blocos]
    assert len(linhas) == len(set(linhas)) == len(par["resumo"]["itens"]) == 79
    preservados = {
        "incorporacao-sem-memorial-registrado", "condominio-fracoes-nao-somam",
        "continuidade-titulo-anterior", "itbi-transmitentes-divergentes",
        "bloqueio-matricula-ativo", "desmembramento-sem-remanescente",
        "edital-usucapiao-sem-publicacao",
    }
    originais = [linha for eid, linha in zip(modelos, linhas) if eid in preservados]
    assert hashlib.sha256("\n".join(sorted(originais)).encode()).hexdigest() == (
        "e54508e38d169d200705d4843cf9f821fab1717b518c8cf4522e930bb2748903"
    )
    assert PADRAO == {k for k, e in modelos.items() if e.get("resolucao_direta")}
    assert not any(e["revisado"] for e in catalogo_para_tela()["exigencias"])


@pytest.mark.parametrize("itens", [
    [{"exigencia": "requerimento-notificacao-confrontante"}] * 2,
    [{"exigencia": "requerimento-notificacao-confrontante", "valores": {"assinatura": "outra"}}],
])
def test_nao_duplica_pendencia_nem_permite_sobrescrever_redacao(itens):
    with pytest.raises(HTTPException) as erro:
        _validar_carga({"especie": "devolutiva", "itens": itens})
    assert erro.value.status_code == 422
