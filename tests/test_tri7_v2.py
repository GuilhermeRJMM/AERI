import base64
import io
import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from backend.app.servicos import tri7
from backend.app.servicos.tri7 import (
    AutenticacaoTri7Falhou, ClienteTri7, ConfiguracaoTri7, ConfiguracaoTri7Invalida,
    ErroTri7, MatriculaTri7NaoEncontrada, MatriculaTri7SemTexto,
    RegistroAuxiliarTri7NaoEncontrado, RegistroAuxiliarTri7SemTexto,
    ProtocoloTri7NaoEncontrado, RespostaTri7Invalida,
)
from backend.app.servicos.tri7_v2 import (
    ClienteTri7V2, ClienteTri7Hibrido, ConfiguracaoTri7V2,
    SemRedirecionamentoTri7V2,
)


class Resposta:
    def __init__(self, dados, status=200):
        self.status = status
        self.conteudo = json.dumps(dados).encode()

    def read(self, limite):
        return self.conteudo[:limite]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class TransporteSimulado(unittest.TestCase):
    def setUp(self):
        self.requisicoes = []
        self.agora = 1000.0
        self.logins = 0
        self.resposta = {"numero_matricula": 42, "letra": None, "texto": "MATRÍCULA 42"}
        self.status = 200
        self.config = ConfiguracaoTri7V2("https://nova.example", "integracao", "segredo-falso")
        self.addCleanup(patch.stopall)
        patch.object(tri7.limitador_tri7(), "aguardar").start()
        patch.object(tri7.time, "sleep").start()

    def abrir(self, req, timeout):
        self.requisicoes.append(req)
        if urlsplit(req.full_url).path == "/v1/auth/token":
            self.logins += 1
            return Resposta({"access_token": f"token-{self.logins}", "token_type": "Bearer", "expires_in": 3600})
        return Resposta(self.resposta, self.status)

    def cliente(self, abrir=None):
        return ClienteTri7V2(self.config, abridor=abrir or self.abrir)


class TesteTri7V2(TransporteSimulado):
    def test_oauth_basic_formulario_e_token_reutilizado(self):
        c = self.cliente()
        self.assertEqual(c.buscar_texto_matricula(42), {"numero_matricula": "42", "texto": "MATRÍCULA 42"})
        c.buscar_texto_matricula(42)
        req = self.requisicoes[0]
        esperado = base64.b64encode(b"integracao:segredo-falso").decode()
        self.assertEqual(req.headers["Authorization"], "Basic " + esperado)
        self.assertEqual(req.data, b"grant_type=client_credentials")
        self.assertEqual(req.method, "POST")
        self.assertEqual(req.headers["Content-type"], "application/x-www-form-urlencoded")
        self.assertEqual(self.logins, 1)
        for req in self.requisicoes[1:]:
            self.assertEqual(req.method, "GET")
            self.assertEqual(req.headers["Authorization"], "Bearer token-1")
            self.assertNotIn("token-", req.full_url)
            self.assertEqual(parse_qs(urlsplit(req.full_url).query), {"include": ["texto"]})

    def test_renova_por_expires_in_mesmo_token_opaco(self):
        with patch.object(tri7.time, "monotonic", side_effect=lambda: self.agora):
            c = self.cliente()
            c.buscar_texto_matricula(42)
            self.agora += 3580
            c.buscar_texto_matricula(42)
        self.assertEqual(self.logins, 2)

    def test_renovacao_unica_entre_threads(self):
        c = self.cliente()
        c.buscar_texto_matricula(42)
        with ThreadPoolExecutor(max_workers=8) as pool:
            tokens = list(pool.map(c._renovar_token_rejeitado, ["token-1"] * 8))
        self.assertEqual(tokens, ["token-2"] * 8)
        self.assertEqual(self.logins, 2)

    def test_401_renova_uma_vez(self):
        consultas = []
        def abrir(req, timeout):
            if req.method == "GET":
                consultas.append(req)
                if len(consultas) == 1:
                    return Resposta({}, 401)
            return self.abrir(req, timeout)
        self.cliente(abrir).buscar_texto_matricula(42)
        self.assertEqual(self.logins, 2)
        self.assertEqual(len(consultas), 2)

    def test_403_nao_renova_nem_mascara_permissao(self):
        self.status = 403
        with self.assertRaises(AutenticacaoTri7Falhou):
            self.cliente().buscar_texto_matricula(42)
        self.assertEqual(self.logins, 1)

    def test_resposta_oauth_invalida_recusada(self):
        for alteracao in ({"expires_in": 0}, {"expires_in": "x"}, {"expires_in": True},
                          {"access_token": "a\nb"}, {"token_type": "Basic"}, {"token_type": None},
                          {"access_token": ""}):
            with self.subTest(alteracao=alteracao):
                def abrir(req, timeout):
                    return Resposta({"access_token": "token", "token_type": "Bearer", "expires_in": 3600, **alteracao})
                with self.assertRaises(AutenticacaoTri7Falhou):
                    self.cliente(abrir).buscar_texto_matricula(42)

    def test_404_e_texto_vazio_nao_sao_resultado_negativo(self):
        for status, texto, erro in [(404, "", MatriculaTri7NaoEncontrada), (200, " ", MatriculaTri7SemTexto),
                                     (200, None, MatriculaTri7SemTexto)]:
            with self.subTest(status=status, texto=texto):
                self.status = status
                self.resposta = {"numero_matricula": 42, "texto": texto}
                with self.assertRaises(erro):
                    self.cliente().buscar_texto_matricula(42)

    def test_recusa_identidade_ausente_divergente_e_letra_nao_solicitada(self):
        for dados in ({"texto": "TEXTO"}, {"numero_matricula": 43, "texto": "TEXTO"},
                      {"numero_matricula": 42, "letra": "A", "texto": "TEXTO"}, []):
            with self.subTest(dados=dados), self.assertRaises(RespostaTri7Invalida):
                self.resposta = dados
                self.cliente().buscar_texto_matricula(42)

    def test_matricula_estruturada_include_repetido_e_letra(self):
        self.resposta = {"numero_matricula": 42, "letra": "A", "pessoas": [], "onus": []}
        d = self.cliente().consultar_matricula(42, incluir=("pessoas", "onus"), letra="A")
        self.assertEqual(d, self.resposta)
        self.assertEqual(parse_qs(urlsplit(self.requisicoes[-1].full_url).query),
                         {"include": ["pessoas", "onus"], "letra": ["A"]})

    def test_auxiliar_texto_e_garantias_sem_transformar_produto_safra(self):
        self.resposta = {"numero_registro_auxiliar": 42, "texto": "FICHA", "garantias": [{"produto": "SOJA", "safra": "2026/2027"}]}
        c = self.cliente()
        self.assertEqual(c.buscar_texto_registro_auxiliar(42), {"numero_registro": "42", "texto": "FICHA"})
        self.assertEqual(c.consultar_registro_auxiliar(42, incluir=("garantias",))["garantias"], self.resposta["garantias"])

    def test_auxiliar_erros_especificos(self):
        self.resposta = {"numero_registro_auxiliar": 42, "texto": ""}
        with self.assertRaises(RegistroAuxiliarTri7SemTexto):
            self.cliente().buscar_texto_registro_auxiliar(42)
        self.status = 404
        with self.assertRaises(RegistroAuxiliarTri7NaoEncontrado):
            self.cliente().buscar_texto_registro_auxiliar(42)

    def test_transcricao_preserva_texto(self):
        self.resposta = {"numero_transcricao": 42, "texto": "TRANSCRIÇÃO"}
        self.assertEqual(self.cliente().consultar_transcricao(42, incluir=("texto",)), self.resposta)

    def test_validacao_de_entrada_antes_de_autenticar(self):
        c = self.cliente()
        chamadas = [lambda: c.consultar_matricula("../42"),
                    lambda: c.consultar_matricula(42, incluir=("inexistente",)),
                    lambda: c.consultar_matricula(42, incluir="texto"),
                    lambda: c.consultar_matricula(42, letra="A&x=1"),
                    lambda: c.buscar_documento_ged(0),
                    lambda: c.buscar_pessoas("123"),
                    lambda: c.listar_protocolos(date(2026, 1, 1), date(2026, 2, 2)),
                    lambda: c.listar_protocolos(date(2026, 1, 1), date(2026, 1, 1), pagina=0),
                    lambda: c.listar_protocolos(date(2026, 1, 1), date(2026, 1, 1), tipo_data="outro")]
        for chamada in chamadas:
            with self.assertRaises(ValueError):
                chamada()
        self.assertEqual(self.requisicoes, [])

    def test_ged_normalizado_e_base64_invalido_recusado(self):
        self.resposta = {"nome_arquivo": "arquivo.pdf", "tipo_conteudo": "application/pdf", "conteudo_base64": base64.b64encode(b"%PDF-teste").decode()}
        d = self.cliente().buscar_documento_ged(42)
        self.assertEqual(d, {"dados": b"%PDF-teste", "filename": "arquivo.pdf", "content_type": "application/pdf"})
        self.resposta["conteudo_base64"] = "$$$"
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().buscar_documento_ged(42)

    def test_ged_aceita_mais_de_oito_mb_sem_ampliar_outras_rotas(self):
        self.resposta = {"conteudo_base64": base64.b64encode(b"x" * 6_100_000).decode()}
        self.assertEqual(len(self.cliente().buscar_documento_ged(42)["dados"]), 6_100_000)
        self.resposta = {"numero_matricula": 42, "texto": "x" * 8_100_000}
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().buscar_texto_matricula(42)

    def test_ged_vazio_recusado(self):
        self.resposta = {"conteudo_base64": ""}
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().buscar_documento_ged(42)

    def test_protocolo_v2_nativo_nao_finge_ser_contrato_legado(self):
        self.resposta = {"numero_protocolo": 42, "itens": [], "ordens_servico": [100]}
        self.assertEqual(self.cliente().consultar_protocolo(42, incluir=("itens",)), self.resposta)
        self.status = 404
        with self.assertRaises(ProtocoloTri7NaoEncontrado):
            self.cliente().consultar_protocolo(42)

    def test_paginacao_explicita_validada(self):
        self.resposta = {"items": [{"numero_protocolo": 42}], "page": 2, "page_size": 100, "total": 101}
        d = self.cliente().listar_protocolos(date(2026, 12, 1), date(2026, 12, 1), pagina=2, tipo_data="registro")
        self.assertEqual(d, self.resposta)
        self.assertEqual(parse_qs(urlsplit(self.requisicoes[-1].full_url).query)["tipo_data"], ["registro"])
        self.resposta["page"] = 1
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().listar_protocolos(date(2026, 12, 1), date(2026, 12, 1), pagina=2)

    def test_paginacao_nao_aceita_booleano_como_numero(self):
        self.resposta = {"items": [], "page": True, "page_size": 100, "total": 0}
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().listar_protocolos(date(2026, 12, 1), date(2026, 12, 1))

    def test_protocolo_recusa_blocos_solicitados_ausentes(self):
        self.resposta = {"numero_protocolo": 42}
        with self.assertRaises(RespostaTri7Invalida):
            self.cliente().consultar_protocolo(42, incluir=("itens",))

    def test_respostas_500_e_429_nao_sao_tratadas_como_ausencia(self):
        for status in (429, 500, 503):
            self.status = status
            with self.subTest(status=status), self.assertRaises(ErroTri7) as contexto:
                self.cliente().buscar_texto_matricula(42)
            self.assertIs(type(contexto.exception), ErroTri7)

    def test_numeros_float_e_booleanos_recusados(self):
        for valor in (True, 4.2):
            with self.subTest(valor=valor), self.assertRaises(ValueError):
                self.cliente().buscar_texto_matricula(valor)

    def test_pessoas_por_documento_sem_valores_nos_logs(self):
        self.resposta = {"items": [], "page": 1, "page_size": 100, "total": 0}
        with self.assertLogs("aeri.tri7", level="INFO") as logs:
            self.cliente().buscar_pessoas("123.456.789-01")
        self.assertNotIn("12345678901", " ".join(logs.output))
        self.assertNotIn("segredo-falso", " ".join(logs.output))

    def test_logs_mascaram_ids_no_caminho(self):
        self.resposta = {"numero_matricula": 987654, "texto": "DADOS PRIVADOS"}
        with self.assertLogs("aeri.tri7", level="INFO") as logs:
            self.cliente().buscar_texto_matricula(987654)
        texto = " ".join(logs.output)
        for segredo in ("987654", "DADOS PRIVADOS", "token-1", "segredo-falso"):
            self.assertNotIn(segredo, texto)

    def test_bloqueia_redirecionamento(self):
        self.assertIsNone(SemRedirecionamentoTri7V2().redirect_request(None, None, 302, "", {}, "https://outra.example"))
        def abrir(req, timeout):
            raise HTTPError(req.full_url, 302, "redirect", {"Location": "https://outra.example"}, io.BytesIO(b""))
        with self.assertRaises(AutenticacaoTri7Falhou):
            self.cliente(abrir).buscar_texto_matricula(42)

    def test_tentativas_transitorias_compartilhadas(self):
        erros = [503, 200]
        def abrir(req, timeout):
            if req.method == "GET":
                return Resposta(self.resposta, erros.pop(0))
            return self.abrir(req, timeout)
        self.cliente(abrir).buscar_texto_matricula(42)
        self.assertEqual(erros, [])


class TesteConfiguracaoEHibrido(TransporteSimulado):
    def test_configuracao_obrigatoria_sem_padrao_de_cartorio(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(ConfiguracaoTri7Invalida):
            ConfiguracaoTri7V2.do_ambiente()

    def test_url_insegura_ou_com_credencial_recusada(self):
        for url in ("http://nova.example", "https://user:pass@nova.example", "https://nova.example?x=y", "https://nova.example/#x", "https://nova.example/caminho", "https://nova.example\n"):
            with self.subTest(url=url), self.assertRaises(ConfiguracaoTri7Invalida):
                ConfiguracaoTri7V2(url, "id", "senha")

    def test_segredo_nao_aparece_no_repr(self):
        c = ConfiguracaoTri7V2("https://nova.example", "id", "segredo-falso")
        self.assertNotIn("segredo-falso", repr(c))

    def test_ambiente_limita_timeout_e_tentativas(self):
        env = {"TRI7_V2_BASE_URL": "https://nova.example", "TRI7_V2_CLIENT_ID": "id",
               "TRI7_V2_CLIENT_SECRET": "segredo-falso", "TRI7_V2_TIMEOUT_SECONDS": "999",
               "TRI7_V2_TRANSIENT_ATTEMPTS": "0"}
        with patch.dict(os.environ, env, clear=True):
            config = ConfiguracaoTri7V2.do_ambiente()
        self.assertEqual(config.timeout, 60)
        self.assertEqual(config.tentativas_transitorias, 1)

    def test_hibrida_sem_segredo_falha_sem_retorno_silencioso_ao_legado(self):
        env = {"TRI7_API_USERNAME": "usuario", "TRI7_API_PASSWORD": "senha", "TRI7_API_PROVIDER": "hibrida"}
        with patch.dict(os.environ, env, clear=True), patch.object(tri7, "_cliente_compartilhado", None):
            with self.assertRaises(ConfiguracaoTri7Invalida):
                tri7.cliente_tri7()

    def test_hibrido_encaminha_auxiliar_v2_e_preserva_ged_legado(self):
        c = ClienteTri7Hibrido(ConfiguracaoTri7("https://antiga.example", "", "", access_token="t"),
                             ConfiguracaoTri7V2("https://nova.example", "id", "segredo-falso"))
        with patch.object(c.v2, "buscar_texto_registro_auxiliar", return_value={"texto": "FICHA"}) as aux, \
             patch.object(c.v2, "buscar_documento_ged") as ged_v2, \
             patch.object(tri7.ClienteTri7, "buscar_documento_ged", return_value={"dados": b"PDF"}) as ged:
            self.assertEqual(c.buscar_texto_registro_auxiliar(42)["texto"], "FICHA")
            self.assertEqual(c.buscar_documento_ged(17)["dados"], b"PDF")
            aux.assert_called_once_with(42)
            ged.assert_called_once_with(17)
            ged_v2.assert_not_called()

    def test_fabrica_legada_por_padrao_e_hibrida_por_opcao_explicita(self):
        env = {"TRI7_API_BASE_URL": "https://antiga.example", "TRI7_API_USERNAME": "usuario", "TRI7_API_PASSWORD": "senha",
               "TRI7_V2_BASE_URL": "https://nova.example", "TRI7_V2_CLIENT_ID": "id", "TRI7_V2_CLIENT_SECRET": "segredo-falso"}
        with patch.dict(os.environ, env, clear=True), patch.object(tri7, "_cliente_compartilhado", None):
            self.assertIs(type(tri7.cliente_tri7()), tri7.ClienteTri7)
        with patch.dict(os.environ, {**env, "TRI7_API_PROVIDER": "hibrida"}, clear=True), patch.object(tri7, "_cliente_compartilhado", None):
            self.assertIsInstance(tri7.cliente_tri7(), ClienteTri7Hibrido)
        with patch.dict(os.environ, {**env, "TRI7_API_PROVIDER": "erro"}, clear=True), patch.object(tri7, "_cliente_compartilhado", None):
            with self.assertRaises(ConfiguracaoTri7Invalida):
                tri7.cliente_tri7()

    def hibrido(self):
        c = ClienteTri7Hibrido(ConfiguracaoTri7("https://antiga.example", "", "", access_token="t"), self.config)
        c.v2 = self.cliente()
        return c

    def test_cabecalho_sem_itens_ou_dados_pessoais(self):
        self.resposta = dict(numero_protocolo=42, tipo_protocolo="protocolo", titulo="Venda",
                             data_protocolo="2026-01-02T13:35:00", adquirente={"nome": "privado"})
        c = self.hibrido()
        with patch.object(c, "buscar_protocolo_completo") as antiga:
            self.assertEqual(c.buscar_cabecalho_protocolo("042"), {
                "protocolo_numero": 42, "descricao_titulo": "Venda", "data_protocolo": "2026-01-02T13:35:00"})
            antiga.assert_not_called()
        self.assertNotIn("include", self.requisicoes[-1].full_url)

    def test_cabecalho_ausente_volta_inteiro_ao_legado_sem_misturar_data(self):
        self.resposta = dict(numero_protocolo=42, tipo_protocolo="protocolo", titulo=" ",
                             data_protocolo="2026-01-02")
        c = self.hibrido()
        with patch.object(c, "buscar_protocolo_completo", return_value={
                "protocolo": {"protocolo_numero": 42, "descricao_titulo": "Doação"}}) as antiga:
            with self.assertLogs("aeri.tri7", level="WARNING"):
                self.assertEqual(c.buscar_cabecalho_protocolo(42), {
                    "protocolo_numero": 42, "descricao_titulo": "Doação", "data_protocolo": None})
            antiga.assert_called_once_with(42)

    def test_nao_usa_legada_para_outro_protocolo_exame_ou_acesso_negado(self):
        c = self.hibrido()
        with patch.object(c, "buscar_protocolo_completo") as antiga:
            for self.status, numero, tipo in [(200, 41, "protocolo"), (200, 42, "exame"),
                                              (403, 42, "protocolo"), (429, 42, "protocolo")]:
                self.resposta = dict(numero_protocolo=numero, tipo_protocolo=tipo)
                with self.assertRaises(ErroTri7):
                    c.buscar_cabecalho_protocolo(42)
            antiga.assert_not_called()

    def test_indice_usa_todos_e_preserva_origem(self):
        self.resposta = dict(numero_matricula=42, atos=[dict(ato_id=3, situacao="registrado",
            ato="R.2", data_ato="2026-01-01", origem=dict(numero_protocolo=9,
                data_protocolo="2025-12-30", natureza="Venda"))])
        self.assertEqual(self.hibrido().buscar_atos_matricula(42), {"numero_matricula": "42",
            "atos": [dict(codigo=3, status="Registrado", ato="R.2", data_ato="2026-01-01",
                          origem=dict(protocolo=9, data="2025-12-30", natureza="Venda"))]})
        self.assertEqual(parse_qs(urlsplit(self.requisicoes[-1].full_url).query),
                         {"include": ["atos"], "atos_situacao": ["todos"]})

    def test_indice_vazio_duplicado_ou_nao_registrado_reconsulta_tudo(self):
        c = self.hibrido()
        ato = dict(ato_id=3, situacao="registrado", ato="R.2", data_ato="2026-01-01", origem=None)
        with patch.object(ClienteTri7, "buscar_atos_matricula", return_value={"atos": []}) as antiga:
            for atos in (None, [], [ato, ato], [ato, dict(ato, ato_id=4, situacao="em_edicao")]):
                self.resposta = dict(numero_matricula=42, atos=atos)
                with self.assertLogs("aeri.tri7", level="WARNING"):
                    self.assertEqual(c.buscar_atos_matricula(42), {"atos": []})
            self.assertEqual(antiga.call_count, 4)

    def test_texto_vazio_consulta_legada_mas_identidade_incorreta_nao(self):
        c = self.hibrido()
        with patch.object(ClienteTri7, "buscar_texto_matricula", return_value={"texto": "V1"}) as antiga:
            self.resposta = {"numero_matricula": 42, "texto": ""}
            with self.assertLogs("aeri.tri7", level="WARNING"):
                self.assertEqual(c.buscar_texto_matricula(42), {"texto": "V1"})
            self.resposta = {"numero_matricula": 43, "texto": "OUTRA"}
            with self.assertRaises(RespostaTri7Invalida):
                c.buscar_texto_matricula(42)
            antiga.assert_called_once_with(42)

    def test_catalogo_varre_paginas_e_descarta_parcial_se_repetida(self):
        c = self.hibrido()
        itens = [dict(minuta_id=i, descricao="Venda") for i in range(1, 102)]
        inicio = dict(pagina=1, tamanho=100, total=101, itens=itens[:100])
        fim = dict(pagina=2, tamanho=100, total=101, itens=itens[100:])
        with patch.object(c.v2, "_buscar_json_autenticado", side_effect=[
                (200, inicio), (200, fim), (200, inicio), (200, dict(fim, itens=itens[:1]))]) as get, \
             patch.object(ClienteTri7, "buscar_minutas", return_value=[]) as antiga:
            self.assertEqual(c.buscar_minutas(descricao="Venda"), itens)
            self.assertEqual(get.call_args.args[1]["pagina"], 2)
            antiga.assert_not_called()
            with self.assertLogs("aeri.tri7", level="WARNING"):
                self.assertEqual(c.buscar_minutas(descricao="Venda"), [])
            antiga.assert_called_once()

    def test_minuta_por_id_texto_e_protecao_de_identidade(self):
        c = self.hibrido()
        self.resposta = dict(pagina=1, tamanho=100, total=1, itens=[dict(minuta_id=42, descricao="Venda")])
        self.assertEqual(c.buscar_minutas(minuta_id=42), self.resposta["itens"])
        self.resposta = dict(minuta_id=42, texto="  Modelo  ")
        self.assertEqual(c.buscar_texto_minuta(42), dict(minuta_id=42, texto="Modelo"))
        self.assertNotIn("42", c.v2._rota_segura(self.requisicoes[-1]))
        with patch.object(ClienteTri7, "buscar_texto_minuta") as antiga:
            with self.assertRaises(RespostaTri7Invalida):
                c.buscar_texto_minuta(43)
            antiga.assert_not_called()

    def test_limites_independentes_e_retorno_a_legada_apos_503(self):
        c = self.hibrido()
        curto = c.com_limites(timeout=3, tentativas_transitorias=1)
        self.assertIsInstance(curto, ClienteTri7Hibrido)
        self.assertEqual(curto.v2.configuracao.timeout, 3)
        self.assertEqual(curto.configuracao.timeout, 3)
        self.assertNotEqual(c.v2.configuracao.timeout, 3)
        curto.v2._abridor = self.abrir
        self.status = 503
        with patch.object(ClienteTri7, "buscar_texto_registro_auxiliar", return_value={"texto": "V1"}) as antiga:
            with self.assertLogs("aeri.tri7", level="WARNING") as logs:
                self.assertEqual(curto.buscar_texto_registro_auxiliar(123456), {"texto": "V1"})
            antiga.assert_called_once_with(123456)
            self.assertNotIn("123456", str(logs.output))
        self.assertEqual(len(self.requisicoes), 2)

    def test_hibrido_roteia_textos_ged_e_preserva_operacoes_legadas(self):
        legado = ConfiguracaoTri7("https://antiga.example", "", "", access_token="token-legado")
        novo = ConfiguracaoTri7V2("https://nova.example", "id", "segredo-falso")
        c = ClienteTri7Hibrido(legado, novo)
        with patch.object(c.v2, "buscar_texto_matricula", return_value={"texto": "NOVO"}) as novo_texto, \
             patch.object(c.v2, "buscar_atos_matricula", return_value={"atos": []}) as atos, \
             patch.object(tri7.ClienteTri7, "buscar_protocolo_completo", return_value={"protocolo": {}}) as protocolo, \
             patch.object(tri7.ClienteTri7, "buscar_minutas", return_value=[]) as minutas:
            self.assertEqual(c.buscar_texto_matricula(42)["texto"], "NOVO")
            c.buscar_atos_matricula(42)
            c.buscar_protocolo_completo(42)
            c.buscar_minutas()
            novo_texto.assert_called_once_with(42)
            atos.assert_called_once_with(42)
            protocolo.assert_called_once_with(42)
            minutas.assert_called_once()

    def test_erro_v2_nao_dispara_busca_silenciosa_na_antiga(self):
        c = ClienteTri7Hibrido(ConfiguracaoTri7("https://antiga.example", "", "", access_token="t"),
                             ConfiguracaoTri7V2("https://nova.example", "id", "segredo-falso"))
        with patch.object(c.v2, "buscar_texto_matricula", side_effect=ErroTri7("Indisponível")), \
             patch.object(tri7.ClienteTri7, "buscar_texto_matricula") as antigo:
            with self.assertRaises(ErroTri7):
                c.buscar_texto_matricula(42)
            antigo.assert_not_called()


if __name__ == "__main__":
    unittest.main()
