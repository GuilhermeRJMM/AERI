from uuid import uuid4

import pytest

from backend.app.servicos.rtd_executor_local import impressao_envio, pode_executar, validar_pedido_local


def test_intencao_independe_da_ordem_das_chaves_e_do_clique():
    ident = uuid4()
    assert impressao_envio(ident, 'a'*64, 'producao', {'b':2,'a':1}) == impressao_envio(ident, 'a'*64, 'producao', {'a':1,'b':2})
    assert impressao_envio(ident, 'a'*64, 'producao', {'a':1}) != impressao_envio(ident, 'a'*64, 'homologacao', {'a':1})
    assert impressao_envio(ident, 'a'*64, 'producao', {'a':1}) != impressao_envio(ident, 'b'*64, 'producao', {'a':1})


@pytest.mark.parametrize('estado', ['ENVIANDO','INCERTO','CRIADO','CRIADO_REVISAR','RECUSADO','FALHA_ARQUIVO'])
def test_nenhum_estado_iniciado_pode_ser_reenviado(estado):
    assert not pode_executar(estado, True, 'INTIMACAO', 'producao', 'producao')


def test_revalida_permissao_fase_e_ambiente():
    assert pode_executar('AGUARDANDO_EXECUTOR', True, 'INTIMACAO', 'producao', 'producao')
    assert not pode_executar('AGUARDANDO_EXECUTOR', False, 'INTIMACAO', 'producao', 'producao')
    assert not pode_executar('AGUARDANDO_EXECUTOR', True, 'EDITAL', 'producao', 'producao')
    assert not pode_executar('AGUARDANDO_EXECUTOR', True, 'INTIMACAO', 'homologacao', 'producao')


def test_confirmacao_expressa_obrigatoria():
    with pytest.raises(ValueError):
        validar_pedido_local({'confirmado': False})


def test_fluxo_antigo_nao_pode_contornar_a_fila_local():
    from backend.app.rotas.rtd_intimacoes import exigir_fluxo_local
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as erro:
        exigir_fluxo_local()
    assert erro.value.status_code == 409


def test_executor_sem_chave_nao_reclama_nem_anuncia_capacidade():
    from unittest.mock import Mock, patch
    from backend.app.servicos.rtd_executor_local import processar_rtd_local
    from backend.app.servicos.rtd_cliente import ErroRTD
    raiz = Mock()
    raiz.is_dir.return_value = True
    with patch('ferramentas.abrir_pasta_intimacao.RAIZES_BUSCA', [raiz]), \
         patch('backend.app.servicos.rtd_cliente.ClienteRTD', side_effect=ErroRTD('Configuração ausente')), \
         patch('backend.app.servicos.executor_presenca.registrar_presenca') as presenca, \
         patch('backend.app.servicos.rtd_executor_local.conectar') as banco:
        assert processar_rtd_local() == 'SEM_CONFIGURACAO'
        presenca.assert_not_called()
        banco.assert_not_called()
