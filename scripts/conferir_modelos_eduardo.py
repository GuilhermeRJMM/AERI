"""Compara a redação sem alterar o catálogo nem enviar dados ao repositório.

Use --ref main para verificar novidades, ou --arquivo exigencias.json sem rede.
A revisão jurídica, os fundamentos e as regras de uso são próprios do Analisador.
"""
import argparse
import json
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

REFERENCIA = "30dbbdbd33ab893fb7512cee4d1b9c82adf77258"
ORIGEM = "https://raw.githubusercontent.com/dudufamilia2005-cmd/Criador-de-Notas"
LOCAL = Path(__file__).resolve().parents[1] / "backend/app/gerador_notas/dados/exigencias.json"


def indexar(catalogo):
    modelos = {}
    for item in catalogo["exigencias"]:
        eid = item["id"]
        if eid in modelos:
            raise ValueError(f"ID duplicado: {eid}")
        modelos[eid] = {chave: item.get(chave) for chave in (
            "rotulo", "assunto", "campos", "exemplos", "defeito", "providencia", "genero", "fecho",
            "resolucao_direta",
        )}
    return modelos


def comparar(local, externo):
    for grupo, a, b in (
        ("modelos", indexar(local), indexar(externo)),
        ("campos", local["campos"], externo["campos"]),
        ("fragmentos", local["fragmentos"], externo["fragmentos"]),
    ):
        for chave in sorted(a.keys() | b.keys()):
            if chave not in a:
                yield f"{grupo}: novo na origem: {chave}"
            elif chave not in b:
                yield f"{grupo}: somente local: {chave}"
            elif a[chave] != b[chave]:
                yield f"{grupo}: diverge: {chave}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    fonte = parser.add_mutually_exclusive_group()
    fonte.add_argument("--ref", default=REFERENCIA)
    fonte.add_argument("--arquivo", type=Path)
    args = parser.parse_args()
    if args.arquivo:
        externo = json.loads(args.arquivo.read_text(encoding="utf-8-sig"))
    else:
        url = f"{ORIGEM}/{quote(args.ref, safe='')}/dados/exigencias.json"
        with urlopen(url, timeout=20) as resposta:
            externo = json.load(resposta)
    local = json.loads(LOCAL.read_text(encoding="utf-8"))
    diferencas = list(comparar(local, externo))
    for linha in diferencas:
        print(linha)
    print(f"{len(local['exigencias'])} modelos locais; {len(diferencas)} diferenças editoriais.")
    return int(bool(diferencas))


if __name__ == "__main__":
    raise SystemExit(main())
