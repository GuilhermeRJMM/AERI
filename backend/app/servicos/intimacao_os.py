"""Projeção somente para leitura. Nunca lançar o saldo da OS no financeiro do IN."""
import re
from dataclasses import replace
from datetime import datetime
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from unicodedata import normalize

from backend.app.servicos.tri7 import ProtocoloTri7NaoEncontrado
from backend.app.servicos.tri7_v2 import ClienteTri7V2, ConfiguracaoTri7V2


@lru_cache(maxsize=1)
def _cliente():
    config = ConfiguracaoTri7V2.do_ambiente()
    return ClienteTri7V2(replace(config, timeout=5, tentativas_transitorias=1))


def _saldo(valor):
    if valor is None:
        return None
    try:
        numero = Decimal(str(valor))
        if not numero.is_finite() or abs(numero) >= 10**13 or numero.quantize(Decimal("0.01")) != numero:
            raise ValueError("Saldo inválido.")
        return format(numero, ".2f")
    except InvalidOperation:
        raise ValueError("Saldo inválido.") from None


def _consultar(cliente, numero, tipo):
    dados = cliente.consultar_protocolo(numero, tipo_protocolo=tipo)
    if dados.get("tipo_protocolo") != tipo or str(dados.get("numero_protocolo")) != numero:
        raise ValueError("Identidade do protocolo divergente.")
    return dados


def _intimacao(dados):
    titulo = normalize("NFKD", str(dados.get("titulo") or "")).encode("ascii", "ignore").decode()
    return titulo.strip().casefold() == "intimacao"


def _relacionados(dados, tipo):
    itens = dados.get("protocolos_relacionados")
    if not isinstance(itens, list):
        raise ValueError("Relações de protocolo indisponíveis.")
    numeros = []
    for item in itens:
        if not isinstance(item, dict):
            raise ValueError("Relação inválida.")
        if item.get("tipo_protocolo") == tipo:
            numero = str(item.get("numero_protocolo"))
            if not re.fullmatch(r"[1-9][0-9]{0,9}", numero):
                raise ValueError("Protocolo relacionado inválido.")
            if numero not in numeros:
                numeros.append(numero)
    return numeros


def consultar_ordens_intimacao(protocolo):
    original = str(protocolo or "").strip()
    if not re.fullmatch(r"(?:[0-9]{1,10}|[0-9]{1,3}(?:\.[0-9]{3}){1,3})", original):
        raise ValueError("Informe um único protocolo do Registro de Imóveis.")
    numero = original.replace(".", "").lstrip("0")
    if not numero or len(numero) > 10:
        raise ValueError("Protocolo inválido.")
    cliente = _cliente()
    # Livro 1 e Exame e Cálculo têm numerações independentes. Não inferir pelo tamanho.
    encontrados = []
    for tipo in ("protocolo", "exame"):
        try:
            encontrados.append(_consultar(cliente, numero, tipo))
        except ProtocoloTri7NaoEncontrado:
            continue

    def conferir(aviso):
        return {"protocolo": original, "ordens": [], "aviso": aviso}

    if not encontrados:
        return conferir("Número não localizado na Tri7. Confira o cadastro.")
    if len(encontrados) != 1:
        return conferir("O número existe como protocolo e exame. Confira a prenotação antes de usar o saldo.")
    origem = encontrados[0]
    if not _intimacao(origem):
        return conferir("Confira o vínculo: o título na Tri7 não foi identificado como Intimação. Saldo ocultado.")
    fontes = [origem]
    if origem["tipo_protocolo"] == "exame":
        for prenotacao in _relacionados(origem, "protocolo"):
            livro = _consultar(cliente, prenotacao, "protocolo")
            if not _intimacao(livro) or numero not in _relacionados(livro, "exame"):
                return conferir("Confira o vínculo entre o exame e a prenotação na Tri7. Saldo ocultado.")
            fontes.append(livro)

    referencias = {}
    for fonte in fontes:
        ids = fonte.get("ordens_servico")
        if not isinstance(ids, list) or any(not re.fullmatch(r"[1-9][0-9]{0,18}", str(i)) for i in ids):
            raise ValueError("Relação de OS inválida.")
        for oid in ids:
            chave = (fonte["tipo_protocolo"], str(fonte["numero_protocolo"]))
            referencias.setdefault(str(oid), set()).add(chave)
    ordens = []
    for oid, chaves in referencias.items():
        os = cliente.consultar_ordem_servico(oid)
        vinculos = os.get("protocolos")
        if not isinstance(vinculos, list) or not chaves.issubset({
            (v.get("tipo_protocolo"), str(v.get("numero_protocolo")))
            for v in vinculos if isinstance(v, dict) and isinstance(v.get("tipo_protocolo"), str)
        }):
            raise ValueError("Vínculo não confirmado pela Tri7.")
        data = os.get("data_atualizacao_saldo")
        ordens.append({
            "numero": oid, "saldo": _saldo(os.get("saldo")),
            "prenotacoes": sorted(n for tipo, n in chaves if tipo == "protocolo"),
            "situacao": os.get("situacao") if isinstance(os.get("situacao"), str) else "",
            "atualizadoEm": datetime.fromisoformat(str(data)).isoformat() if data else None,
        })
    return {"protocolo": original, "tipo": origem["tipo_protocolo"], "ordens": ordens}
