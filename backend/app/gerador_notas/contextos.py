"""Filtro editorial da lista; não cria exigências nem decide sua aplicação jurídica."""
PERFIS=[
    {'id':'transferencia','rotulo':'Compra e venda / transmissão onerosa','termos':[
        'compra e venda','venda e compra','compra venda','venda compra','permuta','dacao em pagamento','arrematacao',
        'adjudicacao compulsoria','adjudicacao em execucao','adjudicacao executiva',
    ]},
    {'id':'inventario','rotulo':'Inventário / partilha sucessória','termos':['inventario','causa mortis','partilha de heranca','adjudicacao de heranca'],
     'termos_condicionais':['formal de partilha'],
     'excluir_condicionais':['divorcio','separacao judicial','separacao consensual','dissolucao de uniao estavel']},
    {'id':'doacao','rotulo':'Doação','termos':['doacao']},
    {'id':'partilha','rotulo':'Partilha · natureza a conferir','termos':['partilha','sobrepartilha'], 'alternativo_a':['inventario']},
    {'id':'adjudicacao','rotulo':'Adjudicação · natureza a conferir','termos':['adjudicacao'], 'alternativo_a':['inventario','transferencia']},
    {'id':'construcao','rotulo':'Construção / edificação','termos':['construcao','edificacao','habite se','demolicao']},
    {'id':'area','rotulo':'Área / georreferenciamento','termos':['retificacao de area','georreferenciamento','georreferenciada','certificacao sigef']},
    {'id':'parcelamento','rotulo':'Desmembramento / parcelamento','termos':['desmembramento','desdobro','loteamento','parcelamento','remembramento','unificacao']},
    {'id':'condominio','rotulo':'Condomínio / incorporação','termos':['condominio','incorporacao']},
    {'id':'garantia','rotulo':'Garantias','termos':['alienacao fiduciaria','penhor','hipoteca','cedula rural','cedula de credito','cedula de produto rural','cedula pignoraticia','cedula imobiliaria rural','cpr','ccr','ccb']},
    {'id':'cancelamento','rotulo':'Cancelamento / baixa','termos':['cancelamento','baixa de garantia','liberacao de garantia']},
    {'id':'cadastro','rotulo':'Atualização cadastral','termos':['averbacao de obito','certidao de obito','alteracao de nome','averbacao de casamento','atualizacao cadastral','averbacao de cep']},
]
COMUNS={'casamento','certidao','continuidade','copia','firma','pj','prazo','procuracao','protocolo','qualif','requerimento','selo'}
GRUPOS={
 'transferencia':{'cci','ccir','cep','cib','car','fiduciaria','incapaz','itr','levantamento','onus','pacto','reserva','transcricao','uniao','usufruto'},
 'inventario':{'cci','ccir','cep','cib','car','fiduciaria','incapaz','itr','obito','onus','pacto','reserva','transcricao','uniao','usufruto'},
 'doacao':{'cci','ccir','cep','cib','car','doacao','fiduciaria','incapaz','itr','onus','pacto','reserva','transcricao','uniao','usufruto'},
 'partilha':{'cci','ccir','cep','cib','car','fiduciaria','incapaz','itr','onus','pacto','reserva','transcricao','uniao','usufruto'},
 'adjudicacao':{'cci','ccir','cep','cib','car','fiduciaria','incapaz','itr','onus','transcricao','usufruto'},
 'construcao':{'edificacao','cci','cep','onus','fiduciaria','transcricao'},
 'area':{'art_tec','car','ccir','cep','cib','confront','geo','itr','memorial','onus','reserva','retificacao','sig','transcricao'},
 'parcelamento':{'art_tec','car','ccir','cci','cep','cib','confront','desmembramento','geo','itr','loteamento','memorial','onus','reserva','retificacao','sig','transcricao'},
 'condominio':{'art_tec','cci','cep','condominio','edificacao','onus','transcricao'},
 'garantia':{'car','ccir','cci','cedula','cep','cib','fiduciaria','itr','onus','pacto','penhor','transcricao','uniao','usufruto'},
 'cancelamento':{'fiduciaria','onus','penhor','servidao','usufruto','obito'},
 'cadastro':{'car','ccir','cci','cep','cib','itr','obito','pacto','uniao','transcricao'},
}

# Pendências tributárias dependem do ato sugerido, não do assunto editorial.
# Ex.: área da matrícula, DARE e avaliação SEFAZ aqui são verificações de ITCD.
TRIBUTOS_POR_ASSUNTO = {'itbi': ['transferencia'], 'itcd': ['inventario', 'doacao']}
TRIBUTO_POR_EXIGENCIA = {
    'area-divergente-itcd': 'itcd',
    'dare-parcelamento-sem-quitacao': 'itcd',
    'sefaz-valor-divergente': 'itcd',
}


def contextos(exigencia):
    tributo = TRIBUTO_POR_EXIGENCIA.get(exigencia['id'], exigencia['assunto'])
    if tributo in TRIBUTOS_POR_ASSUNTO:
        return list(TRIBUTOS_POR_ASSUNTO[tributo])
    if exigencia['assunto'] in COMUNS or exigencia['id']=='emolumentos-nao-complementados':
        return ['*']
    if exigencia['assunto']=='emolumentos':
        return ['transferencia','garantia']
    return [p for p,assuntos in GRUPOS.items() if exigencia['assunto'] in assuntos]
