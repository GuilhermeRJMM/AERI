"""API Cartório V2, somente leitura; contratos legados ficam separados.

Não derivar titularidade ou ausência de ônus exclusivamente do cadastro.
Os blocos estruturados complementam, mas não substituem o texto registral.
"""
import base64
import binascii
import os
import re
import time
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from backend.app.servicos.tri7 import (
    HEADERS_PADRAO, TAMANHO_MAXIMO_RESPOSTA, TIMEOUT_PADRAO,
    TENTATIVAS_TRANSITORIAS_PADRAO, ClienteTri7, ConfiguracaoTri7,
    ConfiguracaoTri7Invalida, AutenticacaoTri7Falhou, ErroTri7,
    MatriculaTri7NaoEncontrada, MatriculaTri7SemTexto,
    RegistroAuxiliarTri7NaoEncontrado, RegistroAuxiliarTri7SemTexto,
    ProtocoloTri7NaoEncontrado, RespostaTri7Invalida,
    logger, normalizar_numero_matricula,
)


class _ConsultaIncompleta(ErroTri7):
    """O bloco V2 não basta para atender ao contrato do consumidor."""


class SemRedirecionamentoTri7V2(HTTPRedirectHandler):
    """Nunca encaminhar Basic/Bearer a outro endereço por redirecionamento."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _inteiro_ambiente(nome: str, padrao: int, minimo: int, maximo: int) -> int:
    try:
        return max(minimo, min(int(os.getenv(nome, str(padrao))), maximo))
    except ValueError:
        return padrao


@dataclass(frozen=True)
class ConfiguracaoTri7V2:
    base_url: str
    client_id: str = field(repr=False)
    client_secret: str = field(repr=False)
    timeout: int = TIMEOUT_PADRAO
    tentativas_transitorias: int = TENTATIVAS_TRANSITORIAS_PADRAO

    def __post_init__(self):
        try:
            u = urlsplit(self.base_url)
            porta = u.port
            valida = (u.scheme == "https" and u.hostname and not u.username and not u.password
                      and not u.query and not u.fragment and u.path in ("", "/")
                      and not re.search(r"\s", self.base_url) and porta != 0)
        except (ValueError, TypeError):
            valida = False
        if not valida:
            raise ConfiguracaoTri7Invalida("Configure uma URL HTTPS válida para a Tri7 V2, sem credenciais ou parâmetros.")
        if (not isinstance(self.client_id, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,200}", self.client_id)
                or not isinstance(self.client_secret, str) or not self.client_secret
                or len(self.client_secret) > 4096 or re.search(r"[\r\n\x00]", self.client_secret)):
            raise ConfiguracaoTri7Invalida("As credenciais da Tri7 V2 não estão configuradas corretamente.")
        if (type(self.timeout) is not int or not 3 <= self.timeout <= 60
                or type(self.tentativas_transitorias) is not int or not 1 <= self.tentativas_transitorias <= 5):
            raise ConfiguracaoTri7Invalida("Os limites da integração Tri7 V2 são inválidos.")
        object.__setattr__(self, "base_url", self.base_url.rstrip("/"))

    @property
    def access_token(self) -> str:
        # Tokens são obtidos e mantidos apenas em memória, nunca pelo ambiente.
        return ""

    @classmethod
    def do_ambiente(cls) -> "ConfiguracaoTri7V2":
        return cls(
            base_url=os.getenv("TRI7_V2_BASE_URL", ""),
            client_id=os.getenv("TRI7_V2_CLIENT_ID", ""),
            client_secret=os.getenv("TRI7_V2_CLIENT_SECRET", ""),
            timeout=_inteiro_ambiente("TRI7_V2_TIMEOUT_SECONDS", TIMEOUT_PADRAO, 3, 60),
            tentativas_transitorias=_inteiro_ambiente(
                "TRI7_V2_TRANSIENT_ATTEMPTS", TENTATIVAS_TRANSITORIAS_PADRAO, 1, 5),
        )


class ClienteTri7V2(ClienteTri7):
    """Reutiliza limites de transporte, não os endpoints/autenticação legados."""

    def __init__(self, configuracao: ConfiguracaoTri7V2 | None = None, abridor=None):
        super().__init__(configuracao or ConfiguracaoTri7V2.do_ambiente(),
                         abridor=abridor or build_opener(SemRedirecionamentoTri7V2()).open)
        self._renovar_em = 0.0

    @staticmethod
    def _rota_segura(requisicao: Request) -> str:
        caminho = urlsplit(requisicao.full_url).path
        return re.sub(r"/(matriculas|transcricoes|registros-auxiliares|protocolos|pessoas|documentos|minutas|ordens-servico)/[^/]+",
                      r"/\1/:id", caminho)

    @staticmethod
    def _limite_resposta(requisicao: Request) -> int:
        caminho = urlsplit(requisicao.full_url).path
        return (85_000_000 if re.fullmatch(r"/v1/cartorio/ged/documentos/\d+", caminho)
                else TAMANHO_MAXIMO_RESPOSTA)

    def _autenticar(self) -> str:
        cfg = self.configuracao
        basic = base64.b64encode(f"{cfg.client_id}:{cfg.client_secret}".encode("utf-8")).decode("ascii")
        requisicao = Request(
            cfg.base_url + "/v1/auth/token", data=b"grant_type=client_credentials", method="POST",
            headers={**HEADERS_PADRAO, "Content-Type": "application/x-www-form-urlencoded",
                     "Authorization": "Basic " + basic},
        )
        status, dados = self._ler_json(requisicao)
        if not isinstance(dados, dict):
            dados = {}
        token, ttl = dados.get("access_token"), dados.get("expires_in")
        if (not 200 <= status < 300 or not isinstance(token, str)
                or not 1 <= len(token) <= 16384 or re.search(r"[\s\x00-\x1f\x7f]", token)
                or not isinstance(dados.get("token_type"), str) or dados["token_type"].lower() != "bearer"
                or type(ttl) is not int or not 1 <= ttl <= 86400):
            raise AutenticacaoTri7Falhou("Não foi possível autenticar na Tri7 V2.", status=status)
        self._token = token
        self._renovar_em = time.monotonic() + ttl - min(30, ttl / 10)
        return token

    def _obter_token(self, forcar: bool = False) -> str:
        with self._trava_token:
            if not forcar and self._token and time.monotonic() < self._renovar_em:
                return self._token
            return self._autenticar()

    def _buscar_json_autenticado(self, caminho: str, parametros) -> tuple[int, object]:
        consulta = urlencode(parametros, doseq=True)
        url = self.configuracao.base_url + caminho + ("?" + consulta if consulta else "")
        token = self._obter_token()
        for tentativa in range(2):
            status, dados = self._ler_json(Request(url, method="GET", headers={
                **HEADERS_PADRAO, "Authorization": "Bearer " + token,
            }))
            if status == 403:
                raise AutenticacaoTri7Falhou("A consulta não foi autorizada pela Tri7 V2.", status=403)
            if status != 401:
                return status, dados
            if tentativa == 0:
                token = self._renovar_token_rejeitado(token)
        raise AutenticacaoTri7Falhou("A autenticação com a Tri7 V2 expirou.", status=401)

    @staticmethod
    def _numero(valor: object) -> str:
        if not isinstance(valor, (str, int)) or isinstance(valor, bool):
            raise ValueError("Informe um número de registro válido.")
        return normalizar_numero_matricula(valor)

    @staticmethod
    def _letra(valor: str | None) -> str:
        if valor in (None, ""):
            return ""
        if not isinstance(valor, str) or not re.fullmatch(r"[A-Za-z]{1,3}", valor):
            raise ValueError("A letra do registro é inválida.")
        return valor.upper()

    @staticmethod
    def _includes(incluir, permitidos: set[str]) -> list[str]:
        if not isinstance(incluir, (tuple, list)) or len(incluir) > len(permitidos):
            raise ValueError("Informe uma lista válida de blocos da consulta.")
        if any(not isinstance(v, str) or v not in permitidos for v in incluir):
            raise ValueError("Um bloco da consulta não é permitido.")
        return list(dict.fromkeys(incluir))

    def _consultar_registro(self, entidade, campo_numero, numero, incluir, permitidos, letra,
                           erro_ausente=ErroTri7, *, todos_atos=False):
        numero = self._numero(numero)
        letra = self._letra(letra)
        parametros = {"include": self._includes(incluir, permitidos)}
        if todos_atos:
            parametros["atos_situacao"] = "todos"
        if letra:
            parametros["letra"] = letra
        status, dados = self._buscar_json_autenticado(f"/v1/cartorio/imoveis/{entidade}/{numero}", parametros)
        if status == 404:
            raise erro_ausente("Registro não encontrado na Tri7 V2.", status=404)
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível consultar o registro na Tri7 V2.", status=status)
        if not isinstance(dados, dict):
            raise RespostaTri7Invalida("A Tri7 V2 retornou um registro inválido.")
        try:
            identidade_correta = (self._numero(dados.get(campo_numero)) == numero
                                  and self._letra(dados.get("letra")) == letra)
        except ValueError:
            identidade_correta = False
        if not identidade_correta:
            raise RespostaTri7Invalida("A Tri7 V2 retornou um registro diferente do solicitado.")
        for bloco in incluir:
            if bloco == "texto":
                continue  # Ausência de ficha é tratada especificamente nos métodos de texto.
            if bloco == "atos" and todos_atos and dados.get(bloco) is None:
                raise _ConsultaIncompleta("Índice de atos indisponível na V2.")
            if not isinstance(dados.get(bloco), list) or any(not isinstance(x, dict) for x in dados[bloco]):
                raise RespostaTri7Invalida("A Tri7 V2 não retornou os blocos solicitados corretamente.")
        return dados

    def consultar_matricula(self, numero, *, incluir=(), letra=None, todos_atos=False) -> dict:
        return self._consultar_registro("matriculas", "numero_matricula", numero, incluir,
            {"proprietarios", "pessoas", "onus", "atos", "documentos", "texto"}, letra,
            MatriculaTri7NaoEncontrada, todos_atos=todos_atos)

    def buscar_atos_matricula(self, numero_matricula: object) -> dict:
        numero = self._numero(numero_matricula)
        dados = self.consultar_matricula(numero, incluir=("atos",), todos_atos=True)
        atos = []
        vistos = set()
        for item in dados["atos"]:
            codigo = item.get("ato_id")
            # Só o estado registrado foi homologado. Nunca promover rascunhos
            # ou descartar em silêncio um ato com situação desconhecida.
            if (item.get("situacao") != "registrado" or type(codigo) is not int or codigo <= 0
                    or codigo in vistos or not isinstance(item.get("ato"), str) or not item["ato"].strip()
                    or not isinstance(item.get("data_ato"), str) or not item["data_ato"]
                    or "origem" not in item):
                raise _ConsultaIncompleta("Índice de atos não homologado na V2.")
            vistos.add(codigo)
            origem = item["origem"]
            if origem is not None:
                if not isinstance(origem, dict) or not {"numero_protocolo", "data_protocolo", "natureza"} <= origem.keys():
                    raise _ConsultaIncompleta("Origem do ato incompleta na V2.")
                origem = {"protocolo": origem["numero_protocolo"], "data": origem["data_protocolo"],
                          "natureza": origem["natureza"]}
            atos.append({"codigo": codigo, "status": "Registrado", "ato": item["ato"],
                         "data_ato": item["data_ato"], "origem": origem})
        if not atos:
            raise _ConsultaIncompleta("Índice de atos vazio na V2.")
        return {"numero_matricula": numero, "atos": atos}

    def consultar_registro_auxiliar(self, numero, *, incluir=(), letra=None) -> dict:
        return self._consultar_registro("registros-auxiliares", "numero_registro_auxiliar", numero, incluir,
            {"pessoas", "garantias", "imoveis", "atos", "documentos", "texto"}, letra, RegistroAuxiliarTri7NaoEncontrado)

    def consultar_transcricao(self, numero, *, incluir=(), letra=None) -> dict:
        return self._consultar_registro("transcricoes", "numero_transcricao", numero, incluir,
            {"proprietarios", "pessoas", "onus", "atos", "documentos", "texto"}, letra)

    def buscar_texto_matricula(self, numero_matricula: object) -> dict:
        numero = self._numero(numero_matricula)
        dados = self.consultar_matricula(numero, incluir=("texto",))
        if not isinstance(dados.get("texto"), str) or not dados["texto"].strip():
            raise MatriculaTri7SemTexto("A matrícula não possui texto disponível na Tri7 V2.")
        return {"numero_matricula": numero, "texto": dados["texto"]}

    def buscar_texto_registro_auxiliar(self, numero_registro: object) -> dict:
        numero = self._numero(numero_registro)
        dados = self.consultar_registro_auxiliar(numero, incluir=("texto",))
        if not isinstance(dados.get("texto"), str) or not dados["texto"].strip():
            raise RegistroAuxiliarTri7SemTexto("O Registro Auxiliar não possui texto disponível na Tri7 V2.")
        return {"numero_registro": numero, "texto": dados["texto"]}

    def buscar_documento_ged(self, documento_id: object) -> dict:
        numero = self._numero(documento_id)
        status, dados = self._buscar_json_autenticado(f"/v1/cartorio/ged/documentos/{numero}", {})
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível obter o arquivo do GED na Tri7 V2.", status=status)
        if not isinstance(dados, dict) or not isinstance(dados.get("conteudo_base64"), str):
            raise RespostaTri7Invalida("O GED da Tri7 V2 retornou um documento inválido.")
        try:
            arquivo = base64.b64decode(dados["conteudo_base64"], validate=True)
        except (ValueError, binascii.Error) as erro:
            raise RespostaTri7Invalida("O GED da Tri7 V2 retornou um arquivo corrompido.") from erro
        if not arquivo or len(arquivo) > 60_000_000:
            raise RespostaTri7Invalida("O documento está vazio ou excede o limite de 60 MB.")
        return {"dados": arquivo, "filename": str(dados.get("nome_arquivo") or "documento"),
                "content_type": str(dados.get("tipo_conteudo") or "application/octet-stream")}

    def consultar_ordem_servico(self, ordem_id) -> dict:
        numero = str(ordem_id)
        if not re.fullmatch(r"[1-9][0-9]{0,18}", numero):
            raise ValueError("Número de OS inválido.")
        status, dados = self._buscar_json_autenticado(f"/v1/cartorio/imoveis/ordens-servico/{numero}", {})
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível consultar a OS na Tri7 V2.", status=status)
        if not isinstance(dados, dict) or str(dados.get("ordem_servico_id")) != numero:
            raise RespostaTri7Invalida("A Tri7 V2 retornou uma OS diferente da solicitada.")
        return dados

    def consultar_protocolo(self, numero, *, incluir=(), tipo_protocolo="protocolo") -> dict:
        numero = self._numero(numero)
        if tipo_protocolo not in ("protocolo", "exame"):
            raise ValueError("O tipo de protocolo é inválido.")
        parametros = {"tipo_protocolo": tipo_protocolo, "include": self._includes(incluir,
            {"itens", "andamentos", "pessoas", "documentos", "texto"})}
        status, dados = self._buscar_json_autenticado(f"/v1/cartorio/imoveis/protocolos/{numero}", parametros)
        if status == 404:
            raise ProtocoloTri7NaoEncontrado("Protocolo não encontrado na Tri7 V2.", status=404)
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível consultar o protocolo na Tri7 V2.", status=status)
        try:
            valido = isinstance(dados, dict) and self._numero(dados.get("numero_protocolo")) == numero
        except ValueError:
            valido = False
        if not valido:
            raise RespostaTri7Invalida("A Tri7 V2 retornou um protocolo diferente do solicitado.")
        for bloco in incluir:
            valor = dados.get(bloco)
            if bloco == "texto":
                valido = isinstance(valor, dict)
            else:
                valido = isinstance(valor, list) and all(isinstance(x, dict) for x in valor)
            if not valido:
                raise RespostaTri7Invalida("A Tri7 V2 não retornou os blocos solicitados corretamente.")
        return dados

    def buscar_cabecalho_protocolo(self, numero_protocolo: object) -> dict:
        p = self.consultar_protocolo(numero_protocolo)
        if p.get("tipo_protocolo") != "protocolo":
            raise RespostaTri7Invalida("A Tri7 V2 não confirmou o tipo do protocolo.")
        titulo = p.get("titulo")
        if not isinstance(titulo, str) or not titulo.strip():
            raise _ConsultaIncompleta("Título indisponível na V2.")
        try:
            datetime.fromisoformat(p.get("data_protocolo"))
        except (ValueError, TypeError):
            raise _ConsultaIncompleta("Data do protocolo inválida na V2.") from None
        return {"protocolo_numero": p["numero_protocolo"], "descricao_titulo": titulo,
                "data_protocolo": p["data_protocolo"]}

    def buscar_minutas(self, *, minuta_id=None, descricao=None) -> list[dict]:
        parametros = {}
        if minuta_id not in (None, ""):
            parametros["minuta_id"] = self._numero(minuta_id)
        if descricao is not None and str(descricao).strip():
            parametros["descricao"] = str(descricao).strip()
            if len(parametros["descricao"]) > 200:
                raise ValueError("A descrição da minuta excede o limite permitido.")
        if len(parametros) != 1:
            raise _ConsultaIncompleta("A busca V2 exige um filtro de minuta.")
        saida, vistos = [], set()
        total = None
        tamanho = 100
        for pagina in range(1, 21):
            status, dados = self._buscar_json_autenticado("/v1/tri7/imoveis/minutas",
                {**parametros, "pagina": pagina, "tamanho": tamanho})
            if not 200 <= status < 300:
                raise ErroTri7("Não foi possível listar as minutas na V2.", status=status)
            if (not isinstance(dados, dict) or type(dados.get("pagina")) is not int
                    or dados["pagina"] != pagina or dados.get("tamanho") != tamanho
                    or type(dados.get("total")) is not int or not 0 < dados["total"] <= 20 * tamanho
                    or total is not None and dados["total"] != total
                    or not isinstance(dados.get("itens"), list)
                    or len(dados["itens"]) != min(tamanho, dados["total"] - len(saida))):
                raise _ConsultaIncompleta("Catálogo de minutas vazio ou incompleto na V2.")
            total = dados["total"]
            for item in dados["itens"]:
                if (not isinstance(item, dict) or type(item.get("minuta_id")) is not int
                        or item["minuta_id"] <= 0 or item["minuta_id"] in vistos
                        or not isinstance(item.get("descricao"), str) or not item["descricao"].strip()):
                    raise _ConsultaIncompleta("Minuta inválida ou repetida na V2.")
                if "minuta_id" in parametros and str(item["minuta_id"]) != parametros["minuta_id"]:
                    raise RespostaTri7Invalida("A Tri7 V2 retornou outra minuta.")
                vistos.add(item["minuta_id"])
                saida.append({"minuta_id": item["minuta_id"], "descricao": item["descricao"].strip()})
            if len(saida) == total:
                return saida
        raise _ConsultaIncompleta("Catálogo de minutas incompleto na V2.")

    def buscar_texto_minuta(self, minuta_id: object) -> dict:
        numero = self._numero(minuta_id)
        status, dados = self._buscar_json_autenticado(f"/v1/tri7/imoveis/minutas/{numero}/texto", {})
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível obter a minuta na V2.", status=status)
        if (not isinstance(dados, dict) or type(dados.get("minuta_id")) is not int
                or dados["minuta_id"] != int(numero)):
            raise RespostaTri7Invalida("A Tri7 V2 não confirmou a minuta solicitada.")
        if not isinstance(dados.get("texto"), str) or not dados["texto"].strip():
            raise _ConsultaIncompleta("Modelo de minuta vazio na V2.")
        return {"minuta_id": int(numero), "texto": dados["texto"].strip()}

    def _pagina(self, caminho, parametros, pagina, tamanho_pagina) -> dict:
        if (type(pagina) is not int or not 1 <= pagina <= 100000
                or type(tamanho_pagina) is not int or not 1 <= tamanho_pagina <= 500):
            raise ValueError("A paginação da consulta é inválida.")
        status, dados = self._buscar_json_autenticado(caminho, {
            **parametros, "page": pagina, "page_size": tamanho_pagina,
        })
        if not 200 <= status < 300:
            raise ErroTri7("Não foi possível consultar a lista na Tri7 V2.", status=status)
        if (not isinstance(dados, dict) or type(dados.get("page")) is not int or dados["page"] != pagina
                or type(dados.get("page_size")) is not int or dados["page_size"] != tamanho_pagina
                or type(dados.get("total")) is not int
                or dados["total"] < 0 or not isinstance(dados.get("items"), list)
                or len(dados["items"]) > min(tamanho_pagina, dados["total"])
                or any(not isinstance(x, dict) for x in dados["items"])):
            raise RespostaTri7Invalida("A Tri7 V2 retornou uma página inválida.")
        return dados

    def listar_protocolos(self, data_inicio: date, data_fim: date, *, tipo_data="protocolo",
                          tipo_protocolo="protocolo", pagina=1, tamanho_pagina=100) -> dict:
        if (type(data_inicio) is not date or type(data_fim) is not date
                or not 0 <= (data_fim - data_inicio).days <= 30):
            raise ValueError("Informe um intervalo de até 31 dias para a consulta.")
        if tipo_data not in ("protocolo", "registro") or tipo_protocolo not in ("protocolo", "exame"):
            raise ValueError("O filtro de protocolos é inválido.")
        return self._pagina("/v1/cartorio/imoveis/protocolos", {
            "data_inicio": data_inicio.isoformat(), "data_fim": data_fim.isoformat(),
            "tipo_data": tipo_data, "tipo_protocolo": tipo_protocolo,
        }, pagina, tamanho_pagina)

    def buscar_pessoas(self, cpf_cnpj: str, *, pagina=1, tamanho_pagina=100) -> dict:
        if not isinstance(cpf_cnpj, str) or len(cpf_cnpj) > 20 or not re.fullmatch(r"[0-9. /-]+", cpf_cnpj):
            raise ValueError("Informe um CPF ou CNPJ completo.")
        documento = re.sub(r"\D", "", cpf_cnpj)
        if len(documento) not in (11, 14):
            raise ValueError("Informe um CPF ou CNPJ completo.")
        return self._pagina("/v1/cartorio/imoveis/pessoas", {"cpf_cnpj": documento}, pagina, tamanho_pagina)


class ClienteTri7Hibrido(ClienteTri7):
    """Somente leituras homologadas passam pela V2. Livro, protocolo completo e GED ficam juntos na V1."""

    def __init__(self, configuracao: ConfiguracaoTri7 | None = None,
                 configuracao_v2: ConfiguracaoTri7V2 | None = None, **kwargs):
        super().__init__(configuracao, **kwargs)
        self.v2 = ClienteTri7V2(configuracao_v2)

    def com_limites(self, *, timeout: int, tentativas_transitorias: int) -> "ClienteTri7Hibrido":
        limites = dict(timeout=timeout, tentativas_transitorias=tentativas_transitorias)
        return ClienteTri7Hibrido(replace(self.configuracao, **limites),
                                 replace(self.v2.configuracao, **limites))

    @staticmethod
    def _consultar(nova, antiga, *args, **kwargs):
        try:
            return nova(*args, **kwargs)
        except ErroTri7 as erro:
            # Não contornar autorização, limites de taxa ou falha de identidade.
            if isinstance(erro, (AutenticacaoTri7Falhou, ConfiguracaoTri7Invalida, RespostaTri7Invalida)):
                raise
            if not (isinstance(erro, (_ConsultaIncompleta, MatriculaTri7SemTexto,
                                      RegistroAuxiliarTri7SemTexto))
                    or erro.status in {404, 405, 422, 500, 502, 503, 504}
                    or isinstance(erro.__cause__, OSError)):
                raise
            logger.warning("tri7_retorno_legada operacao=%s motivo=%s status=%s",
                           getattr(nova, "__name__", "consulta"), type(erro).__name__, erro.status)
        # Não combinar resultados parciais das duas APIs.
        return antiga(*args, **kwargs)

    def buscar_texto_matricula(self, numero_matricula: object) -> dict:
        return self._consultar(self.v2.buscar_texto_matricula, super().buscar_texto_matricula, numero_matricula)

    def buscar_texto_registro_auxiliar(self, numero_registro: object) -> dict:
        return self._consultar(self.v2.buscar_texto_registro_auxiliar,
                               super().buscar_texto_registro_auxiliar, numero_registro)

    def buscar_atos_matricula(self, numero_matricula: object) -> dict:
        return self._consultar(self.v2.buscar_atos_matricula, super().buscar_atos_matricula, numero_matricula)

    def buscar_cabecalho_protocolo(self, numero_protocolo: object) -> dict:
        return self._consultar(self.v2.buscar_cabecalho_protocolo,
                               super().buscar_cabecalho_protocolo, numero_protocolo)

    def buscar_minutas(self, *, minuta_id=None, descricao=None) -> list[dict]:
        por_id = minuta_id not in (None, "")
        por_descricao = bool(str(descricao or "").strip())
        if por_id == por_descricao:  # Sem filtro ou ambos: contrato exclusivo da V1.
            return super().buscar_minutas(minuta_id=minuta_id, descricao=descricao)
        return self._consultar(self.v2.buscar_minutas, super().buscar_minutas,
                               minuta_id=minuta_id, descricao=descricao)

    def buscar_texto_minuta(self, minuta_id: object) -> dict:
        return self._consultar(self.v2.buscar_texto_minuta, super().buscar_texto_minuta, minuta_id)
