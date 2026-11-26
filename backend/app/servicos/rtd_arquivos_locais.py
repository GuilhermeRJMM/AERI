"""Cópias privadas verificadas byte a byte; nunca reprocessa um PDF assinado."""
import hashlib
import os
from pathlib import Path
import re
import tempfile
import time
from uuid import UUID

MAX_PDF = 25 * 1024 * 1024


def limpar_snapshots(raiz):
    raiz = Path(raiz)
    if not raiz.is_dir() or raiz.is_symlink():
        return
    for arquivo in raiz.glob('*.pdf'):
        if (not re.fullmatch(r'[a-f0-9-]{36}\.pdf', arquivo.name) or arquivo.is_symlink()
                or not arquivo.resolve().is_relative_to(raiz.resolve())):
            continue
        if arquivo.stat().st_mtime < time.time() - 24 * 3600:
            arquivo.unlink()


def _destino(raiz, identificador):
    raiz = Path(raiz)
    if raiz.is_symlink():
        raise ValueError('Pasta privada inválida.')
    raiz.mkdir(parents=True, exist_ok=True, mode=0o700)
    destino = raiz / (str(UUID(str(identificador))) + '.pdf')
    if destino.is_symlink() or not destino.resolve().is_relative_to(raiz.resolve()):
        raise ValueError('Arquivo fora da pasta privada.')
    return destino


def _validar(conteudo, sha, tamanho):
    if (type(tamanho) is not int or not 0 < tamanho <= MAX_PDF
            or not re.fullmatch(r'[a-f0-9]{64}', str(sha))
            or len(conteudo) != tamanho or not conteudo.startswith(b'%PDF-')
            or hashlib.sha256(conteudo).hexdigest() != sha):
        raise ValueError('O PDF não corresponde ao selecionado. Salve o mesmo Documentos RTD.pdf na pasta deste IN e selecione novamente.')
    return conteudo


def ler_snapshot(raiz, identificador, sha, tamanho):
    destino = _destino(raiz, identificador)
    with destino.open('rb') as arquivo:
        return _validar(arquivo.read(MAX_PDF + 1), sha, tamanho)


def guardar_snapshot(pasta, raiz, identificador, sha, tamanho):
    destino = _destino(raiz, identificador)
    pasta = Path(pasta)
    if pasta.is_symlink() or not re.fullmatch(r'IN\d{8}C', pasta.name.upper()):
        raise ValueError('Pasta do IN inválida.')
    origem = pasta / 'Documentos RTD.pdf'
    if origem.is_symlink() or not origem.resolve().is_relative_to(pasta.resolve()):
        raise ValueError('O PDF está fora da pasta deste IN.')
    with origem.open('rb') as arquivo:
        conteudo = _validar(arquivo.read(MAX_PDF + 1), sha, tamanho)
    temporario = None
    try:
        with tempfile.NamedTemporaryFile(dir=destino.parent, delete=False) as arquivo:
            temporario = Path(arquivo.name)
            os.chmod(temporario, 0o600)
            arquivo.write(conteudo)
            arquivo.flush()
            os.fsync(arquivo.fileno())
        os.replace(temporario, destino)
    finally:
        if temporario and temporario.exists():
            temporario.unlink()
    return destino
