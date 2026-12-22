"""Rotas protegidas do módulo Gerador de Notas."""

import base64
import json
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse

from backend.app.autenticacao import exigir_perfis, exigir_permissao, proteger_csrf
from backend.app.database import preparar_banco
from backend.app.gerador_notas import tratativa
from backend.app.gerador_notas.servico import (
    candidatas_em_revisao,
    catalogo_para_tela,
    gerar_documento_com_resumo,
    legislacao,
    previa,
    procurar_artigos,
    redator,
    revisao,
)
from backend.app.seguranca_web import registrar_auditoria


router = APIRouter(
    prefix="/api/gerador-notas",
    tags=["gerador-notas"],
    dependencies=[Depends(preparar_banco)],
)
INTERFACES = Path(__file__).resolve().parents[2] / "private" / "gerador_notas"
MAXIMO_ITENS = 100
MAXIMO_TEXTO_CAMPO = 4_000
acesso_notas = exigir_permissao("acessar_gerador_notas")
acesso_supervisao = exigir_perfis(*tratativa.PERFIS_SUPERVISAO)


def _validar_carga(dados: object, exigir_titulo: bool = False) -> dict:
    if not isinstance(dados, dict):
        raise HTTPException(status_code=422, detail="Dados da nota inválidos.")
    titulo = str(dados.get("titulo", "")).strip()
    protocolo = str(dados.get("protocolo", "")).strip()
    especie = str(dados.get("especie", "")).strip()
    itens = dados.get("itens", [])
    if exigir_titulo and not titulo:
        raise HTTPException(status_code=422, detail="Informe o título apresentado.")
    if len(titulo) > 2_000 or len(protocolo) > 100 or len(especie) > 80:
        raise HTTPException(status_code=422, detail="Um dos campos gerais excede o limite permitido.")
    if not isinstance(itens, list) or len(itens) > MAXIMO_ITENS:
        raise HTTPException(status_code=422, detail="Quantidade de exigências inválida.")
    if exigir_titulo and not itens:
        raise HTTPException(status_code=422, detail="Selecione ao menos uma pendência.")
    selecionadas = set()
    for item in itens:
        if not isinstance(item, dict) or not isinstance(item.get("valores", {}), dict):
            raise HTTPException(status_code=422, detail="Exigência inválida.")
        eid = item.get("exigencia")
        if not isinstance(eid, str) or eid not in redator().cat.exigencias:
            raise HTTPException(status_code=422, detail="Pendência não encontrada no catálogo.")
        if eid in selecionadas:
            raise HTTPException(status_code=422, detail="A mesma pendência foi selecionada mais de uma vez.")
        selecionadas.add(eid)
        if set(item.get("valores", {})) - set(redator().cat.exigencia(eid)["campos"]):
            raise HTTPException(status_code=422, detail="Os campos desta pendência mudaram. Atualize a tela e confira os dados.")
        if len(item.get("valores", {})) > 80:
            raise HTTPException(status_code=422, detail="Exigência excede o limite permitido.")
        if any(len(str(valor)) > MAXIMO_TEXTO_CAMPO for valor in item.get("valores", {}).values()):
            raise HTTPException(status_code=422, detail="Um campo da exigência excede o limite permitido.")
    return {**dados, "titulo": titulo, "protocolo": protocolo, "especie": especie, "itens": itens}


@router.get("/interface", response_class=FileResponse)
def abrir_interface(_usuario: str = Depends(exigir_permissao("acessar_gerador_notas"))):
    return FileResponse(INTERFACES / "index.html", media_type="text/html")


@router.get("/interface/legislacao", response_class=FileResponse)
def abrir_legislacao(_usuario: str = Depends(exigir_permissao("acessar_gerador_notas"))):
    return FileResponse(INTERFACES / "legislacao.html", media_type="text/html")


@router.get("/interface/revisao", response_class=FileResponse)
def abrir_revisao(_usuario: str = Depends(exigir_permissao("acessar_gerador_notas"))):
    return FileResponse(INTERFACES / "revisar.html", media_type="text/html")


@router.get("/catalogo")
def obter_catalogo(request: Request, _usuario: str = Depends(acesso_notas)):
    catalogo = catalogo_para_tela()
    restritas = tratativa.obter_restritas()
    for item in catalogo["exigencias"]:
        item["resolucao_direta"] = item["id"] in restritas
    catalogo["pode_supervisionar"] = request.state.sessao["perfil"] in tratativa.PERFIS_SUPERVISAO
    return catalogo


@router.put("/tratativa/{exigencia}", dependencies=[Depends(proteger_csrf), Depends(acesso_notas)])
def configurar_tratativa(exigencia: str, dados: dict, request: Request,
                         usuario: str = Depends(acesso_supervisao)):
    if exigencia not in redator().cat.exigencias:
        raise HTTPException(404, "Pendência não encontrada no catálogo.")
    exige = dados.get("exige_contato")
    if not isinstance(exige, bool):
        raise HTTPException(422, "Informe se a pendência exige contato prévio.")
    tratativa.gravar_regra(exigencia, exige, usuario, request)
    return {"id": exigencia, "resolucao_direta": exige}


def _protocolo_tratativa(protocolo: str) -> str:
    if not re.fullmatch(r"(?:[0-9]{1,10}|[0-9]{1,3}(?:\.[0-9]{3}){1,2})", protocolo):
        raise HTTPException(422, "Informe um protocolo válido antes de autorizar.")
    return protocolo.replace(".", "")


async def _ler_autorizacao(request: Request) -> dict:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HTTPException(415, "Envie os dados de autorização em JSON.")
    corpo = bytearray()
    async for bloco in request.stream():
        if len(corpo) + len(bloco) > 512_000:
            raise HTTPException(413, "Dados de autorização excedem o limite permitido.")
        corpo.extend(bloco)
    try:
        dados = json.loads(corpo.decode("utf-8"))
    except (UnicodeError, ValueError, RecursionError):
        raise HTTPException(422, "Dados de autorização inválidos.") from None
    if not isinstance(dados, dict) or not isinstance(dados.get("nota"), dict):
        raise HTTPException(422, "Dados de autorização inválidos.")
    return dados


@router.post("/tratativa/autorizar", dependencies=[Depends(proteger_csrf)])
def autorizar_liberacao(request: Request, response: Response,
                        usuario: str = Depends(acesso_notas), dados: dict = Depends(_ler_autorizacao)):
    supervisor, senha, codigo = dados.get("supervisor"), dados.get("senha"), dados.get("codigoMfa", "")
    if not isinstance(supervisor, str) or not isinstance(senha, str) or not isinstance(codigo, str):
        raise HTTPException(422, "Informe o usuário e a senha da supervisão.")
    supervisor = supervisor.strip().upper()
    if not (0 < len(supervisor) <= 80 and 0 < len(senha) <= 256) or not all(c.isprintable() for c in supervisor):
        raise HTTPException(422, "Informe o usuário e a senha da supervisão.")
    if (codigo and not re.fullmatch(r"[0-9]{6}", codigo)) or re.search(r"[\ud800-\udfff]", senha):
        raise HTTPException(422, "Dados de autorização inválidos.")
    nota = dados["nota"]
    carga = _validar_carga({k: nota[k] for k in ("especie", "titulo", "protocolo", "judicial", "itens") if k in nota},
                           exigir_titulo=True)
    pendencias = tratativa.restritas_da_nota(carga, tratativa.obter_restritas())
    if not pendencias:
        raise HTTPException(409, "A nota não exige liberação pela regra atual.")
    protocolo = _protocolo_tratativa(carga["protocolo"])
    try:
        campos_faltando = previa(carga)["faltando"]
    except (KeyError, ValueError) as erro:
        raise HTTPException(422, str(erro)) from erro
    if campos_faltando:
        raise HTTPException(422, f"Preencha antes de autorizar: {', '.join(campos_faltando)}.")
    response.headers["Cache-Control"] = "no-store"
    return tratativa.autorizar_com_senha(
        usuario, tratativa.assinatura_nota(carga, pendencias), protocolo, pendencias,
        supervisor, senha, codigo, request,
    )


@router.post("/consultar-protocolo", dependencies=[Depends(proteger_csrf)])
def consultar_protocolo_nota(
    dados: dict,
    _usuario: str = Depends(exigir_permissao("acessar_gerador_notas")),
):
    """Consulta somente a descrição literal do título, sem expor partes ou GED."""
    from backend.app.servicos.tri7 import (
        cliente_tri7, ErroTri7, ProtocoloTri7NaoEncontrado,
        ConfiguracaoTri7Invalida, normalizar_numero_matricula,
    )
    valor = dados.get("protocolo")
    if not isinstance(valor, str) or not re.fullmatch(r"(?:[0-9]{1,10}|[0-9]{1,3}(?:\.[0-9]{3}){1,2})", valor.strip()):
        raise HTTPException(422, "Informe um número de protocolo válido.")
    try:
        numero = normalizar_numero_matricula(valor)
    except ValueError:
        raise HTTPException(422, "Informe um número de protocolo válido.") from None
    try:
        protocolo = cliente_tri7().buscar_protocolo_completo(numero)["protocolo"]
    except ProtocoloTri7NaoEncontrado:
        raise HTTPException(404, "Protocolo não encontrado na Tri7. Confira o número ou preencha o título manualmente.") from None
    except ConfiguracaoTri7Invalida:
        raise HTTPException(503, "Consulta à Tri7 indisponível. O preenchimento manual continua disponível.") from None
    except ErroTri7:
        raise HTTPException(502, "Não foi possível consultar a Tri7. Tente novamente ou preencha o título manualmente.") from None
    try:
        if normalizar_numero_matricula(protocolo.get("protocolo_numero")) != numero:
            raise ValueError()
    except ValueError:
        raise HTTPException(502, "A Tri7 não confirmou o protocolo solicitado. Nenhum campo foi preenchido.") from None
    titulo = protocolo.get("descricao_titulo")
    titulo = re.sub(r"\s+", " ", titulo).strip() if isinstance(titulo, str) else ""
    if len(titulo) > 2000:
        raise HTTPException(502, "A descrição do título excede o tamanho permitido. Preencha manualmente.")
    return {"protocolo": numero, "titulo": titulo, "fonte": "Tri7 · descrição do título"}


@router.get("/legislacao")
def obter_legislacao(_usuario: str = Depends(exigir_permissao("acessar_gerador_notas"))):
    return legislacao()


@router.get("/artigos")
def buscar_artigos(
    norma: str = Query(max_length=80),
    q: str = Query(default="", max_length=160),
    _usuario: str = Depends(exigir_permissao("acessar_gerador_notas")),
):
    return procurar_artigos(norma, q)


@router.get("/revisao")
def obter_revisao(_usuario: str = Depends(exigir_permissao("acessar_gerador_notas"))):
    return revisao()


@router.get("/revisao/candidatas")
def consultar_candidatas(_usuario: str = Depends(acesso_notas)):
    return candidatas_em_revisao()


def _exigir_liberacao_da_nota(carga: dict, usuario: str) -> str | None:
    if not carga["itens"]:
        return None
    pendencias = tratativa.restritas_da_nota(carga, tratativa.obter_restritas())
    if not pendencias:
        return None
    liberacao = tratativa.autorizacao(usuario, tratativa.assinatura_nota(carga, pendencias))
    if not liberacao:
        raise HTTPException(
            status_code=409,
            detail="Esta nota exige liberação da supervisão. Tente a tratativa direta antes de emitir.",
        )
    return liberacao


@router.post("/previa", dependencies=[Depends(proteger_csrf)])
def gerar_previa(
    dados: dict,
    usuario: str = Depends(acesso_notas),
):
    carga = _validar_carga(dados)
    _exigir_liberacao_da_nota(carga, usuario)
    try:
        return previa(carga)
    except (KeyError, ValueError) as erro:
        raise HTTPException(status_code=422, detail=str(erro)) from erro


@router.post("/gerar", dependencies=[Depends(proteger_csrf)])
def gerar_nota(
    dados: dict,
    request: Request,
    usuario: str = Depends(exigir_permissao("acessar_gerador_notas")),
):
    carga = _validar_carga(dados, exigir_titulo=True)
    liberacao = _exigir_liberacao_da_nota(carga, usuario)
    try:
        nome, conteudo, nao_revisadas, resumo = gerar_documento_com_resumo(carga)
    except (KeyError, ValueError, FileNotFoundError) as erro:
        raise HTTPException(status_code=422, detail=str(erro)) from erro
    registrar_auditoria(
        request,
        "gerar_nota_devolutiva",
        "sucesso",
        usuario,
        carga.get("protocolo") or None,
        {"especie": carga["especie"], "quantidade_exigencias": len(carga["itens"]),
         "resumo_incluido": True, "versao_resumo": resumo['versao'],
         "liberacao_tratativa": liberacao},
    )
    return {
        "ok": True,
        "arquivo": nome,
        "conteudo": base64.b64encode(conteudo).decode("ascii"),
        "nao_revisadas": nao_revisadas,
        "resumo": resumo,
        "resumo_incluido": True,
    }
