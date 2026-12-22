"""Regressões de pertinência e de exceções: não substituem revisão do registrador."""
import json
import pytest
from backend.app.gerador_notas.catalogo import Catalogo, BASE
from backend.app.gerador_notas.redator import Item, Redator
from backend.app.gerador_notas.servico import indice_artigos, legislacao, catalogo_para_tela

CAT=Catalogo()

TELA = {e['id']:e for e in catalogo_para_tela()['exigencias']}

def orientacao(id_):
    return TELA[id_]['orientacao'].lower()

def base(id_):
    e=CAT.exigencia(id_)
    return ' '.join(CAT.texto_dispositivo(f['norma'],f['artigo'],f.get('partes')) for f in e['fundamentos'])

def test_itcd_parcelado_nao_exige_quitacao_integral_incondicional():
    s=orientacao('dare-parcelamento-sem-quitacao')
    assert 'garantia real' in s and 'regularidade' in s
    assert 'todos os dares' not in s
    assert 'alternativamente' in base('dare-parcelamento-sem-quitacao').lower()

def test_itcd_alternativas_e_condicoes_na_nota_formal():
    from backend.app.gerador_notas.servico import previa
    r = previa({'especie':'devolutiva', 'protocolo':'999001', 'titulo':'Exemplo sem validade',
                'itens':[{'exigencia':'dare-parcelamento-sem-quitacao', 'valores':{}}]})
    formal = r['html'].split('<section class="nota-formal"', 1)[1].lower()
    assert 'não sendo exigível quitação integral em todos os casos' not in formal
    assert 'todos os dares' not in formal
    assert 'por si só, não autoriza o registro' in formal
    assert 'garantia real esteja registrada' in formal
    assert 'valor total equivalente ou superior ao do tributo' in formal
    assert 'conferência interna' not in formal
    aviso = orientacao('dare-parcelamento-sem-quitacao')
    assert 'por si só, não autoriza o registro' in aviso
    assert 'documento expedido pela secretaria de estado da economia' in aviso
    assert 'garantia real esteja registrada no cartório de registro de imóveis' in aviso
    assert 'valor total equivalente ou superior ao do tributo' in aviso
    assert 'qualificação registral' in aviso and 'demais exigências' in aviso

def test_itbi_cita_documentacao_e_identificacao_das_partes():
    for id_ in ['itbi-adquirentes-divergentes','itbi-transmitentes-divergentes','itbi-nao-apresentado']:
        b=base(id_).lower()
        assert 'comprovante de pagamento' in b
        assert 'transmitentes' in b and 'adquirentes' in b

def test_qualificacao_pessoal_cita_item_4_e_requisitos_do_registro():
    for id_ in ['qualificacao-endereco-ausente','qualificacao-profissao-ausente']:
        b=base(id_).lower()
        assert 'domicílio' in b and 'profissão' in b
        assert 'complementados' in b

def test_prenotacao_considera_dias_uteis_e_inercia():
    s=orientacao('prenotacao-vencida')
    assert 'úteis' in s and 'inércia' in s and 'prorrogação' in s
    assert 'dias úteis' in base('prenotacao-vencida').lower()

def test_certidao_civil_exclui_obito_e_titulo_judicial():
    s=orientacao('certidao-rcpn-vencida')
    assert 'óbito' in s and 'judicial' in s

def test_itr_admite_certidao_fiscal_e_excecoes():
    for id_ in ['itr-ausente','itr-nao-apresentado']:
        s=orientacao(id_)
        assert 'certidão' in s and 'dispensa' in s

def test_hipoteca_nao_impede_alienacao_so_por_existir():
    s=orientacao('hipoteca-ativa')
    assert 'não impede' in s
    assert 'não' in base('hipoteca-ativa') and 'alienar imóvel hipotecado' in base('hipoteca-ativa')

def test_usufruto_nao_exige_anuencia_para_vender_apenas_nua_propriedade():
    s=orientacao('usufruto-ativo-sem-anuencia')
    assert 'nua-propriedade' in s and 'preservado' in s

def test_indisponibilidade_nao_e_cancelada_por_simples_requerimento():
    s=orientacao('indisponibilidade-ativa')
    assert 'simples requerimento' in s and 'não' in s
    assert '320-H' in base('indisponibilidade-ativa')

def test_representacao_observa_dispensa_de_documentos_ja_qualificados():
    assert '806' in base('procuracao-poderes-ausente')
    assert '808' in base('pj-atos-constitutivos-ausentes')

def test_retificacao_nao_inventa_teto_legal_de_dez_por_cento():
    e=CAT.exigencia('retificacao-acima-do-limite')
    assert '10%' not in TELA[e['id']]['rotulo']
    assert not e.get('impossibilidade')
    assert not e.get('precedentes')
    assert 'não constitui' in orientacao(e['id'])

def test_anuencia_observa_notificacao_e_dispensas_legais():
    for id_ in ['confrontante-sem-declaracao','declaracao-limites-sem-assinatura']:
        s=orientacao(id_)
        assert 'notificação' in s and 'dispensa' in s

def test_edificacao_cita_dispensa_legal_de_habite_se():
    assert 'dispensa' in orientacao('construcao-sem-habite-se')
    assert '§ 1' in base('construcao-sem-habite-se')

def test_fundamentos_72_rastreaveis_sem_fingir_aprovacao_humana():
    dados=json.loads((BASE/'revisoes'/'2026-11-11.json').read_text(encoding='utf-8'))
    ids_base = {x['id'] for x in dados['itens']}
    assert ids_base <= set(CAT.exigencias)
    assert set(CAT.exigencias)-ids_base == {
        'requerimento-dado-incorreto', 'cedula-proprietario-localizacao-incompleto',
        'cedula-conjuge-localizacao-incompleto', 'desmembramento-sem-remanescente',
        'parcelas-nao-somam-area-global',
        'requerimento-notificacao-confrontante', 'edital-usucapiao-sem-publicacao',
    }
    assert len(dados['itens'])==72
    for item in dados['itens']:
        assert item['correcao'] and item['aplicabilidade']
        assert item['fontes']
        assert not CAT.exigencia(item['id']).get('revisado')

def test_legislacao_exibida_usa_mesma_versao_dos_dispositivos_conferidos():
    indice=indice_artigos()
    for d in CAT.dispositivos.values():
        if d.get('conferido_em'):
            item=next(x for x in indice[d['norma']] if x['artigo']==d['artigo'])
            assert item['texto']==d['texto']
    norma=next(x for x in legislacao() if x['id']=='CNPFE-GO')
    assert norma['arquivo']=='https://tjdocs.tjgo.jus.br/documentos/913955'

def test_recortes_nao_inventam_texto_e_marcam_omissoes():
    for d in CAT.dispositivos.values():
        if not d.get('conferido_em'): continue
        for parte in [d['caput']]+[p['texto'] for p in d['partes']]:
            for segmento in parte.split(' (...) '):
                assert segmento.strip() in d['texto'], (d['norma'],d['artigo'],segmento)

def test_sobreposicao_e_indisponibilidade_nao_bloqueiam_partilha_automaticamente():
    assert 'não bloqueia' in orientacao('sobreposicao-de-area')
    assert 'sucessão causa mortis' in base('indisponibilidade-ativa')

@pytest.mark.parametrize('id_', list(CAT.exigencias))
def test_todo_fundamento_tem_fonte_oficial_e_trecho_valido(id_):
    e=CAT.exigencia(id_)
    assert e['fundamentos']
    for f in e['fundamentos']:
        # [] significa caput escolhido conscientemente; omissão não é escolha.
        assert 'partes' in f
        d=CAT.dispositivos[(f['norma'],f['artigo'])]
        assert d.get('url_oficial','').startswith('https://')
        assert len(d.get('sha256_fonte',''))==64
        assert CAT.texto_dispositivo(f['norma'],f['artigo'],f.get('partes'))


@pytest.mark.parametrize("eid,trechos", [
    ("prenotacao-vencida", ["dias úteis", "inércia", "prorrogação"]),
    ("hipoteca-ativa", ["não impede", "hipoteca comum"]),
    ("retificacao-acima-do-limite", ["não constitui impedimento", "origem da diferença"]),
    ("indisponibilidade-ativa", ["sucessão causa mortis", "não é levantada por simples requerimento"]),
    ("sobreposicao-de-area", ["não bloqueia", "tolerância"]),
    ("confrontante-sem-declaracao", ["avançada ou qualificada", "notificação", "dispensa"]),
    ("requerimento-notificacao-confrontante", ["não autoriza o edital", "certificação"]),
    ("procuracao-poderes-ausente", ["dispensada a reapresentação"]),
    ("cedula-proprietario-localizacao-incompleto", ["documentação hábil", "avalista"]),
    ("parcelas-nao-somam-area-global", ["somente se exigível", "unificação"]),
    ("art-nao-apresentada", ["rrt", "equivalente"]),
    ("cep-nao-averbado", ["não impede", "gratuidade"]),
])
def test_ressalva_consta_na_exigencia_impressa_e_nao_so_no_aviso(eid, trechos):
    modelo = CAT.exigencia(eid)
    valores = {campo: CAT.campos[campo]["exemplo"] for campo in modelo["campos"]}
    bloco = Redator(CAT)._exigencia(Item(eid, valores), 1)[0]
    texto = "".join(t for t, _ in bloco.partes).lower()
    for trecho in trechos:
        assert trecho in texto


@pytest.mark.parametrize("eid,campo", [
    ("art-sem-assinatura", "regra_art"),
    ("cnd-nao-apresentada", "base_fiscal"),
    ("penhor-grau-divergente", "regra_garantia"),
    ("penhor-grau-divergente", "registro_garantia"),
    ("doacao-instrumento-particular", "valor_imovel"),
    ("emolumentos-nao-complementados", "data_aptidao"),
    ("emolumentos-nao-complementados", "saldo"),
])
def test_faltando_motivacao_especifica_impede_docx(eid, campo):
    from backend.app.gerador_notas.servico import gerar_documento_com_resumo
    assert campo in TELA[eid]["obrigatorios"]
    valores = {c: CAT.campos[c]["exemplo"] for c in CAT.exigencia(eid)["campos"] if c != campo}
    with pytest.raises(ValueError, match=campo):
        gerar_documento_com_resumo({"especie": "devolutiva", "titulo": "Teste",
                                    "itens": [{"exigencia": eid, "valores": valores}]})
