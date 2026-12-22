"""Amostra de referência: as 79 exigências sem preenchimento do Criador de Notas."""
import hashlib
import html
import re

import pytest
from fastapi import HTTPException

from backend.app.gerador_notas.servico import previa, redator, catalogo_para_tela
from backend.app.gerador_notas.tratativa import PADRAO
from backend.app.rotas.gerador_notas import _validar_carga


def test_redacao_original_das_79_previas_inclusive_fragmentos_e_genero():
    modelos = redator().cat.exigencias
    itens = [{"exigencia": eid} for eid in modelos]
    par = previa({"titulo": "Exemplo", "itens": itens})
    blocos = re.findall(r'<div class="p-exigencia">(.*?)</div>', par["html_formal"])
    linhas = [html.unescape(re.sub("<[^>]+>", "", b)).split(". ", 1)[1] for b in blocos]
    assert len(linhas) == len(set(linhas)) == len(par["resumo"]["itens"]) == 79
    # Ignora a ordem de seleção e a numeração, mas não pontuação ou espaços.
    assert hashlib.sha256("\n".join(sorted(linhas)).encode()).hexdigest() == (
        "3f7ae15fc29c14539e2ca09fbbef4979ec7e20f26e6da9b93f6708cd87c79d2c"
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
