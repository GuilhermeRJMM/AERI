"""Projeção somente para leitura. Nunca lançar o saldo da OS no financeiro do IN."""
import re
from dataclasses import replace
from datetime import datetime
from decimal import Decimal, InvalidOperation
from functools import lru_cache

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


def consultar_ordens_intimacao(protocolo):
    original = str(protocolo or "").strip()
    if not re.fullmatch(r"(?:[0-9]{1,10}|[0-9]{1,3}(?:\.[0-9]{3}){1,3})", original):
        raise ValueError("Informe um único protocolo do Registro de Imóveis.")
    numero = original.replace(".", "").lstrip("0")
    if not numero or len(numero) > 10:
        raise ValueError("Protocolo inválido.")
    cliente = _cliente()
    dados = cliente.consultar_protocolo(numero)
    ids = dados.get("ordens_servico")
    if (dados.get("tipo_protocolo") != "protocolo" or str(dados.get("numero_protocolo")) != numero
            or not isinstance(ids, list) or any(not re.fullmatch(r"[1-9][0-9]{0,18}", str(i)) for i in ids)):
        raise ValueError("Relação de OS inválida.")
    ordens = []
    for oid in dict.fromkeys(map(str, ids)):
        os = cliente.consultar_ordem_servico(oid)
        vinculos = os.get("protocolos")
        if not isinstance(vinculos, list) or not any(
            isinstance(v, dict) and v.get("tipo_protocolo") == "protocolo"
            and str(v.get("numero_protocolo")) == numero for v in vinculos
        ):
            raise ValueError("Vínculo não confirmado pela Tri7.")
        data = os.get("data_atualizacao_saldo")
        ordens.append({
            "numero": oid, "saldo": _saldo(os.get("saldo")),
            "situacao": os.get("situacao") if isinstance(os.get("situacao"), str) else "",
            "atualizadoEm": datetime.fromisoformat(str(data)).isoformat() if data else None,
        })
    return {"protocolo": original, "ordens": ordens}
