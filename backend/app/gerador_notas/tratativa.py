"""Controles operacionais da nota: configuração e liberação por rascunho."""
from __future__ import annotations

import hashlib
import json
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from backend.app.database import conectar
from backend.app.seguranca_web import registrar_auditoria_cursor

PERFIS_SUPERVISAO = ("ADMIN", "SUBSTITUTO", "SUPERVISOR")
PADRAO = frozenset({"requerimento-nao-apresentado"})


def obter_restritas() -> set[str]:
    with conectar() as con, con.cursor() as cur:
        cur.execute("SELECT exigencia, exige_contato FROM notas_tratativa_aeri")
        regras = {r["exigencia"]: r["exige_contato"] for r in cur.fetchall()}
    return (set(PADRAO) - regras.keys()) | {eid for eid, exige in regras.items() if exige}


def restritas_da_nota(dados: dict, restritas: set[str]) -> list[str]:
    return list(dict.fromkeys(
        item["exigencia"] for item in dados["itens"] if item.get("exigencia") in restritas
    ))


def assinatura_nota(dados: dict, bloqueadas: list[str]) -> str:
    # O cliente não fornece a assinatura. Não persistimos os valores da nota.
    fonte = {
        "v": 1, "especie": dados["especie"], "titulo": dados["titulo"],
        "protocolo": dados["protocolo"], "judicial": bool(dados.get("judicial")),
        "itens": [{"exigencia": i["exigencia"], "valores": i.get("valores", {})} for i in dados["itens"]],
        "bloqueadas": sorted(bloqueadas),
    }
    return hashlib.sha256(json.dumps(fonte, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def gravar_regra(eid: str, exige: bool, usuario: str, request) -> None:
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """INSERT INTO notas_tratativa_aeri (exigencia, exige_contato) VALUES (%s, %s)
            ON CONFLICT (exigencia) DO UPDATE SET exige_contato=EXCLUDED.exige_contato""", (eid, exige)
        )
        registrar_auditoria_cursor(cur, request, "configurar_tratativa_nota", "sucesso", usuario,
                                   eid, {"exige_contato": exige})


def autorizacao(usuario: str, assinatura: str) -> str | None:
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """SELECT id FROM notas_liberacoes_aeri
            WHERE usuario=%s AND assinatura=%s AND estado='APROVADA' AND expira_em>NOW()""",
            (usuario, assinatura),
        )
        registro = cur.fetchone()
        return str(registro["id"]) if registro else None


def estado_solicitacao(id_: UUID, usuario: str) -> str | None:
    """Consulta somente o estado e a validade do próprio pedido."""
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """SELECT CASE WHEN expira_em <= NOW() THEN 'EXPIRADA' ELSE estado END AS estado
            FROM notas_liberacoes_aeri WHERE id=%s AND usuario=%s""",
            (id_, usuario),
        )
        registro = cur.fetchone()
        return registro["estado"] if registro else None


def solicitar(usuario: str, assinatura: str, protocolo: str, pendencias: list[str], request) -> dict:
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """INSERT INTO notas_liberacoes_aeri
                (id, usuario, assinatura, protocolo, pendencias, estado, expira_em)
            VALUES (%s, %s, %s, %s, %s, 'PENDENTE', NOW()+INTERVAL '8 hours')
            ON CONFLICT (usuario, assinatura) DO UPDATE SET
                id=EXCLUDED.id, pendencias=EXCLUDED.pendencias, estado='PENDENTE',
                solicitado_em=NOW(), expira_em=EXCLUDED.expira_em, supervisor=NULL
            WHERE notas_liberacoes_aeri.expira_em<=NOW()
            RETURNING id, estado""",
            (uuid4(), usuario, assinatura, protocolo, Jsonb(pendencias)),
        )
        item = cur.fetchone()
        if item:
            registrar_auditoria_cursor(cur, request, "solicitar_liberacao_nota", "sucesso", usuario,
                                       str(item["id"]), {"pendencias": pendencias})
        else:
            cur.execute("SELECT id, estado FROM notas_liberacoes_aeri WHERE usuario=%s AND assinatura=%s",
                        (usuario, assinatura))
            item = cur.fetchone()
        return {"id": str(item["id"]), "estado": item["estado"]}


def fila_supervisao() -> list[dict]:
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """SELECT id, usuario, protocolo, pendencias, solicitado_em FROM notas_liberacoes_aeri
            WHERE estado='PENDENTE' AND expira_em>NOW() ORDER BY solicitado_em LIMIT 100"""
        )
        return cur.fetchall()


def decidir(id_: UUID, aprovar: bool, supervisor: str, request) -> dict | None:
    estado = "APROVADA" if aprovar else "RECUSADA"
    with conectar() as con, con.cursor() as cur:
        cur.execute(
            """UPDATE notas_liberacoes_aeri SET estado=%s, supervisor=%s,
                expira_em=CASE WHEN %s THEN NOW()+INTERVAL '20 minutes' ELSE expira_em END
            WHERE id=%s AND estado='PENDENTE' AND expira_em>NOW()
            RETURNING id, estado""",
            (estado, supervisor, aprovar, id_),
        )
        item = cur.fetchone()
        if item:
            registrar_auditoria_cursor(cur, request, "decidir_liberacao_nota", "sucesso", supervisor,
                                       str(id_), {"estado": estado})
        return item
