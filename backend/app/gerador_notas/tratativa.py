"""Controles operacionais da nota: configuração e liberação por rascunho."""
from __future__ import annotations

import hashlib
import json
from uuid import uuid4

from fastapi import HTTPException, Request
from psycopg.types.json import Jsonb

from backend.app.autenticacao import (
    JANELA_TENTATIVAS_MINUTOS, MAX_TENTATIVAS, contar_tentativas_invalidas,
    permissoes_sessao, registrar_tentativa_cursor, verificar_senha_login,
)
from backend.app.database import conectar
from backend.app.permissoes import projecao_permissoes
from backend.app.seguranca_mfa import decifrar_segredo, validar_totp
from backend.app.seguranca_web import ip_cliente, registrar_auditoria_cursor

PERFIS_SUPERVISAO = ("ADMIN", "SUBSTITUTO", "SUPERVISOR")
PADRAO = frozenset({"requerimento-nao-apresentado", "requerimento-notificacao-confrontante"})
MINUTOS_LIBERACAO = 20
ACAO_SENHA = "autorizar_tratativa_nota"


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
    # Não reutilizar autorizações de minutas anteriores à troca de redação.
    fonte = {
        "v": 3, "especie": dados["especie"], "titulo": dados["titulo"],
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
            f"""SELECT n.id, u.perfil, {projecao_permissoes()}
            FROM notas_liberacoes_aeri n JOIN usuarios_aeri u
                ON u.usuario=n.supervisor AND u.ativo AND NOT u.deve_trocar_senha
            WHERE n.usuario=%s AND n.assinatura=%s AND n.estado='APROVADA' AND n.expira_em>NOW()
              AND u.perfil=ANY(%s)""",
            (usuario, assinatura, list(PERFIS_SUPERVISAO)),
        )
        registro = cur.fetchone()
        return str(registro["id"]) if registro and permissoes_sessao(registro).get("acessar_gerador_notas") else None


def autorizar_com_senha(
    usuario: str, assinatura: str, protocolo: str, pendencias: list[str],
    supervisor: str, senha: str, codigo_mfa: str, request: Request,
) -> dict:
    """Confere credenciais sem criar sessão e autoriza apenas o rascunho atual."""
    ip = ip_cliente(request)
    alvo = hashlib.sha256(supervisor.encode("utf-8")).hexdigest()
    with conectar() as con, con.cursor() as cur:
        # Serialize tentativas por operador e conta-alvo, inclusive em instâncias distintas.
        for chave in (f"notas:operador:{usuario}", f"notas:supervisor:{alvo}"):
            cur.execute("SELECT pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS ok", (chave,))
            if not cur.fetchone()["ok"]:
                raise HTTPException(429, "Outra autorização está em andamento. Tente em instantes.")
        cur.execute(
            """SELECT COUNT(*) FILTER (WHERE usuario=%s) AS operador,
                      COUNT(*) FILTER (WHERE recurso=%s) AS supervisor
            FROM auditoria_aeri WHERE acao=%s AND resultado='credenciais_invalidas'
              AND criada_em>NOW()-(%s*INTERVAL '1 minute') AND (usuario=%s OR recurso=%s)""",
            (usuario, alvo, ACAO_SENHA, JANELA_TENTATIVAS_MINUTOS, usuario, alvo),
        )
        falhas = cur.fetchone()
        if max(falhas.values()) >= MAX_TENTATIVAS or contar_tentativas_invalidas(cur, supervisor, ip) >= MAX_TENTATIVAS:
            raise HTTPException(429, f"Muitas tentativas. Aguarde {JANELA_TENTATIVAS_MINUTOS} minutos.")
        cur.execute(
            f"""SELECT u.usuario, u.perfil, u.senha_hash, u.mfa_ativo, u.mfa_segredo_criptografado,
                       {projecao_permissoes()}
            FROM usuarios_aeri u WHERE UPPER(u.usuario)=%s AND u.ativo AND NOT u.deve_trocar_senha
              AND u.perfil=ANY(%s) FOR SHARE OF u""",
            (supervisor, list(PERFIS_SUPERVISAO)),
        )
        conta = cur.fetchone()
        if not conta or not permissoes_sessao(conta).get("acessar_gerador_notas"):
            conta = None

        # A sessão do escrevente é válida; não tratar erro da supervisão como falha de login/CSRF.
        def negar_credenciais(status=422, mensagem="Credenciais de supervisão inválidas. Nada foi liberado."):
            if conta:
                registrar_tentativa_cursor(cur, supervisor, ip, False)
            registrar_auditoria_cursor(cur, request, ACAO_SENHA, "credenciais_invalidas", usuario, alvo)
            con.commit()
            raise HTTPException(status, mensagem)

        if not verificar_senha_login(senha, conta):
            negar_credenciais()
        if conta["mfa_ativo"]:
            if not codigo_mfa:
                raise HTTPException(428, "Digite novamente a senha e informe o código do autenticador.")
            try:
                codigo_valido = validar_totp(decifrar_segredo(conta["mfa_segredo_criptografado"]), codigo_mfa)
            except (RuntimeError, ValueError, TypeError, AttributeError):
                raise HTTPException(503, "Não foi possível verificar o autenticador da supervisão.") from None
            if not codigo_valido:
                negar_credenciais(428, "Código do autenticador inválido. Confira a senha e o código.")

        cur.execute(
            """INSERT INTO notas_liberacoes_aeri
                (id, usuario, assinatura, protocolo, pendencias, estado, expira_em, supervisor)
            VALUES (%s, %s, %s, %s, %s, 'APROVADA', NOW()+(%s*INTERVAL '1 minute'), %s)
            ON CONFLICT (usuario, assinatura) DO UPDATE SET
                protocolo=EXCLUDED.protocolo, pendencias=EXCLUDED.pendencias, estado='APROVADA',
                solicitado_em=NOW(), expira_em=EXCLUDED.expira_em, supervisor=EXCLUDED.supervisor
            RETURNING id""",
            (uuid4(), usuario, assinatura, protocolo, Jsonb(pendencias), MINUTOS_LIBERACAO, conta["usuario"]),
        )
        item = cur.fetchone()
        registrar_auditoria_cursor(cur, request, ACAO_SENHA, "sucesso", usuario, str(item["id"]),
                                   {"supervisor": conta["usuario"], "pendencias": pendencias})
        return {"estado": "APROVADA", "validade_segundos": MINUTOS_LIBERACAO * 60}
