from pathlib import Path
import os
import re
import subprocess
import sys
from urllib.parse import unquote, urlparse


# Componentes separados também no Linux, onde a barra invertida não é separador.
RAIZ_PROCESSOS_SAEC = Path("T:/Setor Apoio/Setor Certidao/04. Processos Intimacao/02 - Processos SAEC")
RAIZES_BUSCA = (
    RAIZ_PROCESSOS_SAEC / "07 - 2026",
    RAIZ_PROCESSOS_SAEC / "06 - 2025",
)
PASTA_BASE = RAIZES_BUSCA[0] / "02 - Agua. pagamento (emolu informados)"
PASTAS_PROTOCOLOS = {
    protocolo: RAIZES_BUSCA[1] / etapa / protocolo
    for protocolo, etapa in {
        "IN01504624C": "01 - Abertos (pagos)",
        "IN01503150C": "02 - Agua. pagamento (emolu informados)",
        "IN01473689C": "02 - Agua. pagamento (emolu informados)",
        "IN01460329C": "02 - Agua. pagamento (emolu informados)",
        "IN01430613C": "03 - Intimacao por Edital",
        "IN01422847C": "03 - Intimacao por Edital",
        "IN01401145C": "02 - Agua. pagamento (emolu informados)",
        "IN01394314C": "03 - Intimacao por Edital",
        "IN01391476C": "03 - Intimacao por Edital",
        "IN01381247C": "02 - Agua. pagamento (emolu informados)",
        "IN01369960C": "02 - Agua. pagamento (emolu informados)",
        "IN01358054C": "01 - Abertos (pagos)",
        "IN01345616C": "01 - Abertos (pagos)",
    }.items()
}
PADRAO_PROTOCOLO = re.compile(r"^IN\d{8}C$")
ACOES_VALIDAS = {"ABRIR", "GERAR-DESISTENCIA"}


def extrair_protocolo(argumento: str) -> str:
    texto = str(argumento or "").strip().strip('"')
    if PADRAO_PROTOCOLO.fullmatch(texto.upper()):
        return texto.upper()

    url = urlparse(texto)
    candidatos = [
        url.netloc,
        url.path.strip("/").split("/")[-1] if url.path else "",
    ]
    for candidato in candidatos:
        candidato = str(candidato or "").strip().upper()
        if PADRAO_PROTOCOLO.fullmatch(candidato):
            return candidato

    raise ValueError("Protocolo inválido.")


def extrair_comando(argumento: str) -> tuple[str, str]:
    texto = str(argumento or "").strip().strip('"')
    if PADRAO_PROTOCOLO.fullmatch(texto.upper()):
        return "ABRIR", texto.upper()
    url = urlparse(texto)
    acao = unquote(str(url.netloc or "")).strip().upper()
    protocolo = unquote(url.path.strip("/").split("/")[-1] if url.path else "").upper()
    if acao not in ACOES_VALIDAS:
        raise ValueError("Ação local inválida.")
    if not PADRAO_PROTOCOLO.fullmatch(protocolo):
        raise ValueError("Protocolo inválido.")
    return acao, protocolo


def caminho_pasta(protocolo: str) -> Path:
    protocolo = str(protocolo or "").strip().upper()
    if not PADRAO_PROTOCOLO.fullmatch(protocolo):
        raise ValueError("Protocolo inválido.")
    return PASTAS_PROTOCOLOS.get(protocolo, PASTA_BASE / protocolo)


def localizar_pasta_existente(protocolo: str, raizes=None) -> Path | None:
    preferencial = caminho_pasta(protocolo)
    if preferencial.is_dir():
        return preferencial
    encontradas = []
    for raiz in raizes or RAIZES_BUSCA:
        raiz = Path(raiz)
        if not raiz.is_dir():
            continue
        encontradas.extend(
            item for item in raiz.rglob(protocolo)
            if item.is_dir() and item.name.upper() == protocolo.upper()
        )
    unicas = list(dict.fromkeys(item.resolve() for item in encontradas))
    if len(unicas) > 1:
        raise ValueError("O protocolo foi encontrado em mais de uma pasta.")
    return unicas[0] if unicas else None


def abrir_pasta(protocolo: str) -> Path:
    pasta = localizar_pasta_existente(protocolo) or caminho_pasta(protocolo)
    if not pasta.is_dir():
        copiar_caminho(pasta)
        notificar(f"Pasta de {protocolo} não localizada. O caminho esperado foi copiado para a área de transferência.")
        return pasta
    try:
        os.startfile(str(pasta))
    except OSError:
        copiar_caminho(pasta)
        notificar(f"Não foi possível abrir a pasta de {protocolo}. O caminho foi copiado para a área de transferência.")
    return pasta


def copiar_caminho(caminho: Path) -> None:
    """Copia o caminho local para que o usuário possa colá-lo no Explorer."""
    subprocess.run(
        ["clip.exe"],
        input=str(caminho),
        text=True,
        check=True,
        timeout=5,
    )


def notificar(mensagem: str) -> None:
    texto = re.sub(r"[\r\n]+", " ", str(mensagem or "")).strip()[:900]
    try:
        subprocess.run(["msg", "*", f"AERI: {texto}"], check=False, timeout=10)
    except (OSError, subprocess.SubprocessError):
        pass


def executar_comando(argumento: str) -> Path:
    acao, protocolo = extrair_comando(argumento)
    if acao == "ABRIR":
        return abrir_pasta(protocolo)
    pasta = localizar_pasta_existente(protocolo)
    if pasta is None:
        raise RuntimeError("A pasta da intimação não foi localizada.")
    try:
        from ferramentas.nota_desistencia import gerar_nota_desistencia
    except ModuleNotFoundError as erro:
        if erro.name != "ferramentas":
            raise
        from nota_desistencia import gerar_nota_desistencia

    destino = gerar_nota_desistencia(pasta, protocolo)
    os.startfile(str(destino))
    notificar(
        f"Nota criada em {destino.name}. Confira obrigatoriamente no ITI o nome do signatário antes de salvar em PDF."
    )
    return destino


if __name__ == "__main__":
    try:
        executar_comando(sys.argv[1] if len(sys.argv) > 1 else "")
    except Exception as erro:
        notificar(str(erro))
