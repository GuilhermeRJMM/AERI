"""As quatro inclusões precisam de fundamento específico e não automático."""
from io import BytesIO
from zipfile import ZipFile

import pytest

from backend.app.gerador_notas.catalogo import Catalogo
from backend.app.gerador_notas.servico import catalogo_para_tela, gerar_documento_com_resumo, previa

CASOS = {
    "cedula-proprietario-localizacao-incompleto": ("Cédula de Crédito Rural", {
        "dado_proprietario": "a nacionalidade; o estado civil",
    }),
    "cedula-conjuge-localizacao-incompleto": ("Cédula de Produto Rural", {
        "dado_faltante": "o nome completo; o regime de bens",
    }),
    "desmembramento-sem-remanescente": ("Desmembramento voluntário", {"matricula": "18552"}),
    "parcelas-nao-somam-area-global": ("Retificação e desmembramento rural", {
        "soma_parcelas": "94,2000 ha", "ato_parcelamento": "o desmembramento", "area_global": "94,7616 ha",
    }),
}


def dados(eid):
    titulo, valores = CASOS[eid]
    return {"especie": "devolutiva", "titulo": titulo, "protocolo": "999001",
            "itens": [{"exigencia": eid, "valores": valores}]}


@pytest.mark.parametrize("eid", CASOS)
def test_novos_modelos_geram_resumo_e_nota_sem_aprovacao_humana(eid):
    catalogo = {item["id"]: item for item in catalogo_para_tela()["exigencias"]}
    item = catalogo[eid]
    assert item["revisado"] is False
    if eid == "parcelas-nao-somam-area-global":
        assert item["contextos"] == ["desmembramento", "remembramento"]
    else:
        assert item["contextos"] == (["cedula"] if eid.startswith("cedula-") else ["desmembramento"])
    carga = dados(eid)
    r = previa(carga)
    assert not r["faltando"]
    assert r["resumo"]["itens"][0]["exigencia"] == eid
    nome, docx, nao_revisadas, resumo = gerar_documento_com_resumo(carga)
    assert nome.endswith(".docx") and nao_revisadas == [eid]
    assert resumo["itens"][0]["comoResolver"]
    with ZipFile(BytesIO(docx)) as z:
        xml = z.read("word/document.xml").decode()
    assert xml.index(">RESUMO<") < xml.index("qualificação registrária")


def test_cedulas_citam_regra_especifica_e_preservam_limites():
    c = Catalogo()
    dono, conjuge = (c.exigencia(e) for e in CASOS if e.startswith("cedula-"))
    assert dono["fundamentos"][0] == {"norma": "CNPFE-GO", "artigo": "Art. 1022", "partes": ["§ 3º"]}
    assert conjuge["fundamentos"][0] == {"norma": "CNPFE-GO", "artigo": "Art. 1022", "partes": ["§ 1º"]}
    assert "casado" in conjuge["defeito"] and "anuência" not in conjuge["providencia"]
    avisos = {e["id"]: e["orientacao"] for e in catalogo_para_tela()["exigencias"]}
    for e in (dono, conjuge):
        assert "documentação hábil" in avisos[e["id"]]
        assert "documentação hábil" in e["providencia"].lower()
        assert not e["providencia"].startswith("a retificação da cédula")
        assert e["fundamentos"][1]["artigo"] == "Art. 440-AR"
    assert "avalista" in avisos[dono["id"]]
    assert "casado" in c.texto_dispositivo("CNPFE-GO", "Art. 1022", ["§ 1º"])


def test_desmembramento_diferencia_remanescente_e_transicao_do_geo():
    c = Catalogo()
    rem = c.exigencia("desmembramento-sem-remanescente")
    geo = c.exigencia("parcelas-nao-somam-area-global")
    avisos = {e["id"]: e["orientacao"] for e in catalogo_para_tela()["exigencias"]}
    assert rem["fundamentos"][0]["artigo"] == "Art. 1081"
    assert "voluntário" in rem["defeito"] and "remanescente existente" in avisos[rem["id"]]
    assert "certificação" not in rem["providencia"]
    assert geo["fundamentos"][0]["partes"] == ["§ 4º", "§ 5º", "§ 6º"]
    assert geo["fundamentos"][1]["artigo"] == "Art. 10"
    assert "retificação da área global" in avisos[geo["id"]] and "certificadas" in avisos[geo["id"]]
    assert "somente se for exigível" in avisos[geo["id"]]
    assert "21 de outubro de 2029" in c.texto_dispositivo("DEC4449", "Art. 10")
