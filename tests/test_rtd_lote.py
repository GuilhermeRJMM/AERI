import importlib.util
import unittest
from datetime import date

from backend.app.servicos.rtd_cliente import ErroRTD


P1, P2, P3, P4 = ('20990101111111110', '20990101111111123',
                 '20990101111111144', '20990101111111178')
OUTRO = '20990101111111180'
URL = 'https://apicentral.rtdbrasil.org.br/api/arquivo?arquivo=remessa-42'


def pedido(protocolo, **campos):
    return {'Protocolo': protocolo, 'UrlArquivoEnviado': URL, 'CNS': '123456',
            'InformacoesAdicionais': 'Credor de teste', 'DataSituacao': '2026-12-18T11:09:45',
            'Situacao': 'Orçamento', **campos}


class CentralLeitura:
    base = 'https://apicentral.rtdbrasil.org.br'

    def __init__(self, paginas, principal=None):
        self.paginas = paginas
        self.principal = principal or pedido(P1)
        self.consultadas = []

    def pedido(self, protocolo):
        if protocolo != P1:
            raise AssertionError('A consulta individual deve ser somente para a âncora.')
        return self.principal

    def atualizacoes(self, desde, pagina):
        if desde != date(2026, 12, 18):
            raise AssertionError('A comparação deve partir da data do envio.')
        self.consultadas.append(pagina)
        resultado = self.paginas[pagina - 1]
        if isinstance(resultado, Exception):
            raise resultado
        return {'Data': resultado, 'TotalPages': len(self.paginas)}


class TesteLoteRTD(unittest.TestCase):
    def localizar(self, central, total):
        caminho = 'backend.app.servicos.rtd_lote'
        self.assertIsNotNone(importlib.util.find_spec(caminho), 'Falta vincular os protocolos do lote pelo arquivo.')
        from backend.app.servicos.rtd_lote import localizar_protocolos_lote
        return localizar_protocolos_lote(central, P1, total)

    def test_localiza_quatro_nao_sequenciais_com_o_mesmo_arquivo_sem_outro_post(self):
        central = CentralLeitura([
            [pedido(P2), pedido(OUTRO, UrlArquivoEnviado=URL.replace('42', '43'))],
            [pedido(P4), pedido(P1), pedido(P3), pedido(P3)],
        ])
        self.assertEqual(self.localizar(central, 4), (P1, P2, P3, P4))
        self.assertEqual(central.consultadas, [1, 2])

    def test_ignora_mesmo_arquivo_com_referencia_ou_destino_diferentes(self):
        central = CentralLeitura([[pedido(P2, CNS='654321'),
                                 pedido(P3, InformacoesAdicionais='Outro credor'),
                                 pedido(P4), pedido(P1)]])
        self.assertEqual(self.localizar(central, 2), (P1, P4))

    def test_evidencia_ambigua_nao_vincula_protocolo_adicional(self):
        central = CentralLeitura([[pedido(P1), pedido(P2), pedido(P3)]])
        self.assertEqual(self.localizar(central, 2), (P1,))

    def test_pagina_falha_preserva_ancora_e_nao_repete_envio(self):
        central = CentralLeitura([[pedido(P2), pedido(P1)], ErroRTD('Falha de leitura')])
        self.assertEqual(self.localizar(central, 4), (P1,))

    def test_envio_unitario_nao_acessa_listagem(self):
        central = CentralLeitura([])
        self.assertEqual(self.localizar(central, 1), (P1,))
        self.assertEqual(central.consultadas, [])

    def test_quando_a_central_ainda_lista_so_tres_preserva_tres_confirmados(self):
        central = CentralLeitura([[pedido(P3), pedido(P1), pedido(P2)]])
        self.assertEqual(self.localizar(central, 4), (P1, P2, P3))
