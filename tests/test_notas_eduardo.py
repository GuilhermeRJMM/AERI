"""Amostra de referência: as 79 exigências sem preenchimento do Criador de Notas."""
import hashlib
import html
import re
from io import BytesIO
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pytest
from fastapi import HTTPException

from backend.app.gerador_notas.servico import previa, redator, catalogo_para_tela, gerar_documento, MOLDE
from backend.app.gerador_notas.tratativa import PADRAO
from backend.app.rotas.gerador_notas import _validar_carga


def test_coluna_do_criador_no_a4_sem_recuar_resumo():
    _, docx, _ = gerar_documento({
        "especie": "devolutiva", "titulo": "Formal de partilha", "protocolo": "000.001",
        "itens": [{"exigencia": "area-divergente-itcd",
                   "valores": {"area_documento": "105,00 ha", "area_matricula": "90,00 ha"}}],
    })
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

    def folha(origem):
        with ZipFile(origem) as arquivo:
            corpo = ET.fromstring(arquivo.read("word/document.xml")).find(w+"body")
        sec = corpo.find(w+"sectPr")
        margens = sec.find(w+"pgMar")
        largura = int(sec.find(w+"pgSz").get(w+"w"))
        return corpo.findall(w+"p"), largura, int(margens.get(w+"left")), int(margens.get(w+"right"))

    _, papel, esq, dir_ = folha(MOLDE.with_name("molde-nota.docx"))
    coluna = papel - esq - dir_
    ps, a4, margem_e, margem_d = folha(BytesIO(docx))
    assert ps[0].find(f"{w}pPr/{w}ind") is None
    inicio = next(i for i, p in enumerate(ps) if p.find(f"{w}pPr/{w}pageBreakBefore") is not None)
    corpo, _, exigencia, _, norma, artigo = ps[inicio:inicio+6]
    recuo = corpo.find(f"{w}pPr/{w}ind")
    e, d = int(recuo.get(w+"left")), int(recuo.get(w+"right"))
    assert a4 - margem_e - margem_d - e - d == coluna == 8480
    assert abs(margem_e + e - margem_d - d) <= 1
    assert recuo.get(w+"firstLine") == "709"
    for p, deslocamento, tamanho, linha in [
        (corpo, 0, "20", "360"), (exigencia, 714, "20", "360"),
        (norma, 2268, "18", "240"), (artigo, 2268, "18", "240"),
    ]:
        pr = p.find(w+"pPr")
        assert pr.find(w+"jc").get(w+"val") == "both"
        assert pr.find(w+"ind").get(w+"left") == str(e + deslocamento)
        assert pr.find(w+"ind").get(w+"right") == str(d)
        assert pr.find(w+"spacing").get(w+"line") == linha
        assert p.find(f"{w}r/{w}rPr/{w}rFonts").get(w+"ascii") == "Arial"
        assert p.find(f"{w}r/{w}rPr/{w}sz").get(w+"val") == tamanho
    assert exigencia.find(f"{w}pPr/{w}ind").get(w+"hanging") == "357"
    assert exigencia.find(f"{w}pPr/{w}tabs/{w}tab").get(w+"pos") == str(e + 714)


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
