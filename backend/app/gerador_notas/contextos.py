"""Regras editoriais de sugestão, por ID de exigência e por ato identificado."""

PERFIS = [
    {"id": "transferencia", "rotulo": "Compra e venda / transmissão onerosa", "termos": [
        "compra e venda", "venda e compra", "compra venda", "venda compra", "permuta", "dacao em pagamento",
        "arrematacao", "adjudicacao compulsoria", "adjudicacao em execucao", "adjudicacao executiva",
    ]},
    {"id": "promessa", "rotulo": "Promessa / compromisso", "termos": [
        "promessa de compra e venda", "promessa de venda e compra", "compromisso de compra e venda",
        "compromisso de venda e compra", "promessa de compra venda", "compromisso de compra venda",
        "promessa de venda", "promessa de compra", "compromisso de compra",
    ]},
    {"id": "inventario", "rotulo": "Inventário / partilha sucessória",
     "termos": ["inventario", "causa mortis", "partilha de heranca", "adjudicacao de heranca",
                "adjudicacao sucessoria", "adjudicacao em inventario"],
     "termos_condicionais": ["formal de partilha"],
     "excluir_condicionais": ["divorcio", "separacao", "dissolucao de uniao estavel"]},
    {"id": "doacao", "rotulo": "Doação", "termos": ["doacao"]},
    {"id": "partilha", "rotulo": "Partilha · natureza a conferir",
     "termos": ["partilha", "formal de partilha", "sobrepartilha", "formal de sobrepartilha"], "alternativo_a": ["inventario"]},
    {"id": "adjudicacao", "rotulo": "Adjudicação · natureza a conferir",
     "termos": ["adjudicacao"], "alternativo_a": ["inventario", "transferencia"]},
    {"id": "construcao", "rotulo": "Construção / edificação", "termos": ["construcao", "edificacao", "habite se"]},
    {"id": "demolicao", "rotulo": "Demolição", "termos": ["demolicao"]},
    {"id": "area", "rotulo": "Retificação de área", "termos": [
        "retificacao de area", "retificacao de confrontacoes", "confrontacoes e area retificacao",
        "area e confrontacoes retificacao", "retificacao de limites", "retificacao com desmembramento",
        "retificacao e desmembramento", "retificacao rural",
    ], "aceita_com": True},
    {"id": "georreferenciamento", "rotulo": "Georreferenciamento",
     "termos": ["georreferenciamento", "georreferenciacao", "certificacao sigef", "georref", "geo"]},
    {"id": "desmembramento", "rotulo": "Desmembramento / desdobro", "termos": ["desmembramento", "desdobro"], "aceita_com": True},
    {"id": "loteamento", "rotulo": "Loteamento / parcelamento", "termos": ["loteamento", "parcelamento do solo", "parcelamento urbano", "parcelamento rural"]},
    {"id": "remembramento", "rotulo": "Remembramento / unificação", "termos": ["remembramento", "unificacao", "fusao de matriculas"]},
    {"id": "condominio", "rotulo": "Condomínio", "termos": ["condominio", "instituicao de condominio",
        "especificacao de condominio", "convencao de condominio", "divisao de condominio"]},
    {"id": "incorporacao", "rotulo": "Incorporação imobiliária", "termos": ["incorporacao imobiliaria", "memorial de incorporacao"]},
    {"id": "cedula", "rotulo": "Cédula de crédito / produto rural", "termos": [
        "cedula rural", "cedula de credito", "cedula de produto rural", "cedula pignoraticia",
        "cedula hipotecaria", "cedula imobiliaria rural", "cpr", "ccr", "ccb", "cir",
    ]},
    {"id": "garantia", "rotulo": "Garantia", "termos": ["alienacao fiduciaria", "penhor", "hipoteca"],
     "aceita_com": True},
    {"id": "cancelamento", "rotulo": "Cancelamento / baixa", "termos": [
        "cancelamento", "baixa de garantia", "baixa de onus", "baixa de hipoteca", "baixa de penhor",
        "baixa de alienacao fiduciaria", "extincao de usufruto", "extincao de servidao", "liberacao de garantia",
    ]},
    {"id": "usufruto", "rotulo": "Usufruto", "termos": ["usufruto", "instituicao de usufruto", "reserva de usufruto"],
     "aceita_com": True},
    {"id": "servidao", "rotulo": "Servidão", "termos": ["servidao", "instituicao de servidao"]},
    {"id": "consolidacao", "rotulo": "Consolidação fiduciária", "termos": [
        "consolidacao da propriedade", "consolidacao fiduciaria", "consolidacao em nome do credor fiduciario",
    ]},
    {"id": "constricao", "rotulo": "Constrição judicial", "termos": ["penhora", "arresto", "sequestro", "indisponibilidade"]},
    {"id": "usucapiao", "rotulo": "Usucapião", "termos": ["usucapiao", "usucapiao extrajudicial", "usucapiao judicial"]},
    {"id": "reurb", "rotulo": "Regularização fundiária", "termos": ["reurb", "regularizacao fundiaria", "legitimacao fundiaria"]},
    {"id": "cessao", "rotulo": "Cessão de direitos · natureza a conferir", "termos": [
        "cessao de direitos", "cessao de direitos hereditarios", "cessao de direitos aquisitivos",
    ]},
    {"id": "cadastro", "rotulo": "Atualização cadastral", "termos": [
        "casamento", "certidao de casamento", "certidao de obito", "obito", "divorcio", "alteracao de nome",
        "alteracao de denominacao", "uniao estavel", "pacto antenupcial", "atualizacao cadastral",
        "retificacao de cpf", "designacao cadastral", "designacao cadastral do imovel",
        "cep", "codigo de enderecamento postal", "inscricao no car", "cadastro ambiental rural",
        "numero do itr", "ccir", "cib",
    ]},
    {"id": "abertura", "rotulo": "Abertura de matrícula", "termos": ["abertura de matricula", "transporte de transcricao"]},
]

SINAIS = {
    "rural": [
        "imovel rural", "imoveis rurais", "area rural", "gleba rural", "zona rural",
        "desmembramento rural", "parcelamento rural", "retificacao rural", "georreferenciamento rural",
        "venda e compra rural", "compra e venda rural", "doacao rural", "cadastro rural",
    ],
    "urbano": [
        "imovel urbano", "imoveis urbanos", "area urbana", "lote urbano", "zona urbana", "perimetro urbano",
        "desmembramento urbano", "parcelamento urbano", "desdobro urbano", "compra e venda urbana", "venda e compra urbana",
    ],
    "particular": ["instrumento particular", "contrato particular", "contrato de instrumento particular"],
    "estado_civil": ["casamento", "casado", "casada", "conjuge", "viuvo", "viuva", "divorcio", "estado civil"],
    "pacto": ["pacto antenupcial", "regime de bens", "separacao convencional", "comunhao universal"],
    "uniao": ["uniao estavel", "companheiro", "companheira"],
    "obito": ["certidao de obito", "obito", "falecimento", "falecido", "falecida"],
    "incapaz": ["menor de idade", "menor impubere", "bem de menor", "incapaz", "curatelado", "tutelado"],
    "sfh": ["sfh", "sistema financeiro da habitacao", "primeira aquisicao residencial"],
    "selo": ["selo", "selo eletronico"],
    "cep": ["cep", "codigo de enderecamento postal"],
    "municipal": ["cci", "designacao cadastral", "cadastro municipal", "inscricao municipal"],
    "car": ["car", "cadastro ambiental rural"],
    "ccir": ["ccir", "certificado de cadastro de imovel rural"],
    "itr": ["itr", "cib", "nirf", "certidao de regularidade fiscal do imovel rural"],
    "cnd": ["cnd", "certidao negativa de debitos"],
    "assinatura_digital": ["assinatura digital", "assinatura eletronica", "assinado digitalmente", "nato digital", "icp brasil"],
    "representacao": ["procuracao", "procurador", "procuradora", "representante", "representado", "representada"],
    "pessoa_juridica": ["pessoa juridica", "cnpj", "ltda", "sociedade empresaria", "empresa"],
    "pessoa_fisica": ["pessoa fisica", "pessoa natural", "cpf", "conjuge", "profissao", "residencia", "qualificacao pessoal"],
    "fiduciaria_ativa": ["alienacao fiduciaria ativa", "alienacao fiduciaria em vigor", "alienacao fiduciaria vigente",
                         "gravado com alienacao fiduciaria", "anuencia do credor fiduciario"],
    "hipoteca": ["hipoteca", "hipotecaria", "hipotecario"],
    "hipoteca_ativa": ["hipoteca ativa", "hipoteca em vigor", "hipoteca vigente", "gravado com hipoteca"],
    "penhor": ["penhor", "pignoraticia", "pignoraticio"],
    "servidao": ["servidao"],
    "usufruto_ativo": ["usufruto ativo", "usufruto em vigor", "usufruto vigente", "gravado com usufruto", "anuencia do usufrutuario"],
    "geo_tecnico": ["georreferenciamento", "memorial certificado", "certificacao sigef", "sigef", "sig ri"],
    "limites": ["confrontacoes", "confrontacao", "limites", "divisas"],
    "faixa_dominio": ["faixa de dominio", "rodovia", "ferrovia"],
    "transcricao": ["transcricao", "transcricao anterior"],
    "levantamento": ["certidao de levantamento", "levantamento cadastral"],
    "usucapiao_extrajudicial": ["usucapiao extrajudicial", "usucapiao pela via extrajudicial"],
    "incorporacao": ["incorporacao imobiliaria", "memorial de incorporacao"],
    "fracao": ["fracao ideal", "fracoes ideais"],
}

TRANSMISSOES = ("transferencia", "inventario", "doacao", "partilha", "adjudicacao")
ATOS_TECNICOS = ("area", "georreferenciamento", "desmembramento", "loteamento", "remembramento")
ATOS_RURAIS = (*TRANSMISSOES, *ATOS_TECNICOS, "cedula", "garantia", "abertura")
ATO_IMOVEL = (*TRANSMISSOES, *ATOS_TECNICOS, "promessa", "construcao", "demolicao",
              "condominio", "incorporacao", "cedula", "garantia", "cancelamento", "usufruto", "servidao", "abertura",
              "consolidacao", "constricao", "usucapiao", "reurb", "cessao")
REGRAS_EXIGENCIAS = {}


def _regra(ids, *, atos=(), todos=(), algum=()):
    # Uma exigência pode ter mais de uma hipótese independente.
    regra = {"atos": atos, "todos": todos, "algum": algum}
    for id_ in ids.split():
        REGRAS_EXIGENCIAS.setdefault(id_, []).append(regra)


# Só estes itens são sugeridos quando ainda não foi possível identificar o ato.
_regra("""
    documento-copia-simples requerimento-sem-assinatura
    requerimento-dado-incorreto requerimento-nao-apresentado
    prenotacao-vencida protocolo-vinculado-a-outro emolumentos-nao-complementados
    qualificacao-divergente-do-titulo
""")
_regra("assinatura-digital-nao-validavel", todos=("assinatura_digital",))
_regra("procuracao-poderes-ausente", todos=("representacao",))
_regra("pj-atos-constitutivos-ausentes", todos=("pessoa_juridica",))
_regra("qualificacao-endereco-ausente qualificacao-profissao-ausente", algum=("pessoa_fisica", "estado_civil"))
_regra("continuidade-titulo-anterior bloqueio-matricula-ativo indisponibilidade-ativa", atos=ATO_IMOVEL)
_regra("certidao-rcpn-vencida", atos=("cadastro", *TRANSMISSOES, "cedula", "garantia"), algum=("estado_civil", "obito", "uniao"))
_regra("certidao-rcpn-vencida obito-nao-averbado", atos=("inventario",))
_regra("casamento-data-nao-comprovada", atos=(*TRANSMISSOES, "cadastro", "cedula", "garantia"), todos=("estado_civil",))
_regra("pacto-antenupcial-ausente", atos=(*TRANSMISSOES, "cadastro", "cedula", "garantia"), todos=("pacto",))
_regra("uniao-estavel-nao-declarada", atos=(*TRANSMISSOES, "cadastro", "cedula", "garantia"), todos=("uniao",))
_regra("obito-nao-averbado", atos=("cadastro",), todos=("obito",))
_regra("bem-de-incapaz-sem-alvara", atos=(*TRANSMISSOES, "promessa", "garantia", "cedula"), todos=("incapaz",))
_regra("selo-divergente", algum=("selo", "forma:escritura"))
_regra("cnd-nao-apresentada", atos=(*TRANSMISSOES, "loteamento", "incorporacao"), todos=("cnd",))
_regra("transcricao-sem-caracterizacao", atos=ATO_IMOVEL, todos=("transcricao",))
_regra("levantamento-numero-ausente", atos=(*TRANSMISSOES, *ATOS_TECNICOS, "abertura"), todos=("levantamento",))

_regra("itbi-nao-apresentado itbi-adquirentes-divergentes itbi-transmitentes-divergentes", atos=("transferencia",))
_regra("area-divergente-itcd dare-parcelamento-sem-quitacao itcd-minuta sefaz-valor-divergente", atos=("inventario", "doacao"))
_regra("doacao-instrumento-particular", atos=("doacao",), todos=("particular",))
_regra("desconto-50-declaracao-ambigua desconto-50-nao-declarado", atos=("transferencia", "garantia"), todos=("sfh",))

_regra("car-nao-averbado reserva-legal-insuficiente ccir-ausente ccir-divergente-da-matricula "
       "cib-nao-averbado itr-ausente itr-nao-apresentado", atos=ATOS_RURAIS, todos=("rural",))
_regra("car-nao-averbado reserva-legal-insuficiente", atos=("cadastro",), todos=("car",))
_regra("ccir-ausente ccir-divergente-da-matricula", atos=("cadastro",), todos=("ccir",))
_regra("cib-nao-averbado itr-ausente itr-nao-apresentado", atos=("cadastro",), todos=("itr",))
_regra("cci-nao-averbado", atos=(*ATO_IMOVEL, "cadastro"), algum=("urbano", "municipal"))
_regra("cep-nao-averbado", atos=(*ATO_IMOVEL, "cadastro"), todos=("cep",))

_regra("construcao-sem-habite-se", atos=("construcao",))
_regra("condominio-fracoes-nao-somam", atos=("condominio", "incorporacao"))
_regra("incorporacao-sem-memorial-registrado", atos=("transferencia", "promessa"), todos=("incorporacao", "fracao"))
_regra("art-area-nao-corresponde art-dados-divergentes art-nao-apresentada art-sem-assinatura "
       "memorial-denominacao-divergente", atos=ATOS_TECNICOS)
_regra("art-nao-apresentada art-sem-assinatura", atos=("loteamento", "incorporacao"))
_regra("faixa-dominio-sem-declaracao", atos=ATOS_TECNICOS, todos=("faixa_dominio",))
_regra("confrontante-sem-declaracao declaracao-confrontacao-divergente declaracao-limites-sem-assinatura",
       atos=("area", "georreferenciamento"))
_regra("confrontante-sem-declaracao declaracao-confrontacao-divergente declaracao-limites-sem-assinatura",
       atos=("desmembramento", "loteamento", "remembramento"), todos=("limites",))
_regra("geo-area-divergente sig-area-divergente sig-marcos-divergentes sig-nao-lancado sobreposicao-de-area",
       atos=("georreferenciamento",))
_regra("geo-area-divergente sig-area-divergente sig-marcos-divergentes sig-nao-lancado sobreposicao-de-area",
       atos=(*ATOS_TECNICOS, "usucapiao", "reurb"), todos=("geo_tecnico",))
_regra("retificacao-acima-do-limite", atos=("area",))
_regra("requerimento-notificacao-confrontante", atos=("area",))
_regra("edital-usucapiao-sem-publicacao", atos=("usucapiao",), todos=("usucapiao_extrajudicial",))
_regra("desmembramento-sem-remanescente", atos=("desmembramento",))
_regra("desmembramento-benfeitoria-sem-gleba", atos=("desmembramento",), todos=("rural",))
_regra("desmembramento-edificacao-sem-lote", atos=("desmembramento",), todos=("urbano",))
_regra("parcelas-nao-somam-area-global", atos=("desmembramento", "remembramento"), todos=("rural", "ato:area"))
_regra("loteamento-documentos-incompletos", atos=("loteamento",))
_regra("parcelamento-memorial-sem-origem", atos=("desmembramento", "remembramento", "loteamento"), todos=("rural",))

_regra("cedula-conjuge-localizacao-incompleto cedula-proprietario-localizacao-incompleto", atos=("cedula",))
_regra("alienacao-fiduciaria-ativa fiduciaria-sem-anuencia-credor", atos=(*TRANSMISSOES, "promessa", "garantia", "cedula"),
       todos=("fiduciaria_ativa",))
_regra("penhor-grau-divergente", atos=("garantia", "cedula"), algum=("hipoteca", "penhor"))
_regra("hipoteca-ativa", atos=(*TRANSMISSOES, "promessa", "garantia", "cedula"), todos=("hipoteca_ativa",))
_regra("servidao-cancelamento-sem-credor", atos=("cancelamento",), todos=("servidao",))
_regra("usufruto-ativo-sem-anuencia", atos=(*TRANSMISSOES, "promessa", "usufruto"), todos=("usufruto_ativo",))


def regras_exigencia(exigencia):
    # Novos modelos sem regra continuam disponíveis no catálogo manual, nunca viram sugestão.
    return REGRAS_EXIGENCIAS.get(exigencia["id"], [])


def contextos(exigencia):
    """Metadado simples mantido para consumidores do catálogo."""
    grupos = dict.fromkeys(ato for regra in regras_exigencia(exigencia) for ato in regra["atos"])
    return list(grupos) or (["*"] if regras_exigencia(exigencia) else [])
