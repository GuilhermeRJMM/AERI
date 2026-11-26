import hashlib
from pathlib import Path
from uuid import uuid4

import pytest

from backend.app.servicos.rtd_arquivos_locais import guardar_snapshot, ler_snapshot


def test_limpeza_so_apaga_snapshots_expirados(tmp_path):
    from backend.app.servicos.rtd_arquivos_locais import limpar_snapshots
    import os
    antigo = tmp_path / (str(uuid4()) + '.pdf')
    recente = tmp_path / (str(uuid4()) + '.pdf')
    outro = tmp_path / 'nao-remover.pdf'
    for item in (antigo, recente, outro):
        item.write_bytes(b'%PDF-teste')
    os.utime(antigo, (1,1))
    os.utime(outro, (1,1))
    limpar_snapshots(tmp_path)
    assert not antigo.exists()
    assert recente.exists() and outro.exists()


def test_snapshot_preserva_bytes_e_recusa_troca(tmp_path):
    pasta = tmp_path / 'IN01708442C'
    pasta.mkdir()
    pdf = b'%PDF-1.7\nassinatura original\n%%EOF'
    (pasta / 'Documentos RTD.pdf').write_bytes(pdf)
    identificador = uuid4()
    sha = hashlib.sha256(pdf).hexdigest()
    destino = guardar_snapshot(pasta, tmp_path / 'privado', identificador, sha, len(pdf))
    assert ler_snapshot(tmp_path / 'privado', identificador, sha, len(pdf)) == pdf
    (pasta / 'Documentos RTD.pdf').write_bytes(pdf + b'alterado')
    assert destino.read_bytes() == pdf
    with pytest.raises(ValueError):
        guardar_snapshot(pasta, tmp_path / 'outro', uuid4(), sha, len(pdf))


@pytest.mark.parametrize('tamanho', [0, 25 * 1024 * 1024 + 1])
def test_limite_e_caminho_invalido(tmp_path, tamanho):
    with pytest.raises(ValueError):
        guardar_snapshot(tmp_path, tmp_path / 'privado', uuid4(), 'a' * 64, tamanho)
    with pytest.raises(ValueError):
        ler_snapshot(tmp_path, '../fora', 'a' * 64, 20)


def test_pdf_no_limite_nao_e_regravado(tmp_path):
    pasta = tmp_path / 'IN01708442C'
    pasta.mkdir()
    pdf = b'%PDF-' + b'x' * (25 * 1024 * 1024 - 5)
    (pasta / 'Documentos RTD.pdf').write_bytes(pdf)
    sha = hashlib.sha256(pdf).hexdigest()
    ident = uuid4()
    guardar_snapshot(pasta, tmp_path / 'privado', ident, sha, len(pdf))
    assert ler_snapshot(tmp_path / 'privado', ident, sha, len(pdf)) == pdf


def test_link_fora_da_pasta_e_recusado(tmp_path):
    pasta = tmp_path / 'IN01708442C'
    pasta.mkdir()
    externo = tmp_path / 'outro.pdf'
    externo.write_bytes(b'%PDF-exterior')
    try:
        (pasta / 'Documentos RTD.pdf').symlink_to(externo)
    except OSError:
        pytest.skip('Windows sem permissão para criar link simbólico')
    with pytest.raises(ValueError):
        guardar_snapshot(pasta, tmp_path / 'privado', uuid4(), hashlib.sha256(externo.read_bytes()).hexdigest(), externo.stat().st_size)
