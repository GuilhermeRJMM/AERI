import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {perfisDoTitulo,pertinenteAoTitulo,numeroDigitado} from '../backend/static/js/nota_regras.js';
const python=process.env.AERI_PYTHON;if(!python)throw Error('Configure AERI_PYTHON.');
const cat=JSON.parse(execFileSync(python,['-B','-X','utf8','-c','import json;from backend.app.gerador_notas.servico import catalogo_para_tela;print(json.dumps(catalogo_para_tela()))'],{encoding:'utf8'}));
const casos=[['Formal de Partilha','inventario'],['Inventário e partilha','inventario'],
 ['Escritura Pública de Compra e Venda','transferencia'],['VENDA E COMPRA','transferencia'],
 ['Doação','doacao'],['Averbação de construção','construcao'],['EDIFICAÇÃO','construcao'],
 ['Retificação de área','area'],['Georreferenciamento','georreferenciamento'],['Desmembramento rural','desmembramento'],
 ['Loteamento','loteamento'],['Incorporação imobiliária','incorporacao'],['Condomínio','condominio'],
 ['Alienação fiduciária','garantia'],['Cédula de Produto Rural','cedula'],['Penhor','garantia'],['CPR','cedula'],['CCB','cedula'],
 ['Cancelamento de hipoteca','cancelamento'],['Certidão de óbito','cadastro']];
for(const [titulo,perfil] of casos)for(const variante of [titulo,titulo.toUpperCase(),`  ${titulo}  `])
 assert(perfisDoTitulo(variante,cat.filtros_titulo).some(p=>p.id===perfil),variante);
const gerais = `documento-copia-simples requerimento-sem-assinatura
 requerimento-dado-incorreto requerimento-nao-apresentado
 prenotacao-vencida protocolo-vinculado-a-outro emolumentos-nao-complementados
 qualificacao-divergente-do-titulo`.split(/\s+/).sort();
const sugere = titulo => cat.exigencias.filter(e=>pertinenteAoTitulo(e,perfisDoTitulo(titulo,cat.filtros_titulo))).map(e=>e.id);
for(const titulo of ['', 'Escritura Pública','Mandado judicial','Título não classificado','Contrato de instrumento particular','Instrumento Particular',
 'CONTRATO PARTICULAR', 'PARTICULAR / documento em análise', 'Contrato de instrumento particular de imóvel georreferenciado']) {
 const perfis=perfisDoTitulo(titulo,cat.filtros_titulo);assert.equal(perfis.length,0);
 assert.deepEqual(sugere(titulo).sort(),gerais,titulo);
}
assert(cat.exigencias.every(e=>e.contextos.length>0 && e.regras_sugestao.length>0),'Todos os itens classificados explicitamente');
assert.equal(pertinenteAoTitulo({id:'nova-pendencia',regras_sugestao:[]},[]),false);
const construcao=perfisDoTitulo('Averbação de construção',cat.filtros_titulo);
assert(pertinenteAoTitulo(cat.exigencias.find(e=>e.id==='construcao-sem-habite-se'),construcao));
assert(!pertinenteAoTitulo(cat.exigencias.find(e=>e.id==='itbi-nao-apresentado'),construcao));
const cpr=perfisDoTitulo('CPR',cat.filtros_titulo);
const desmembramento=perfisDoTitulo('Desmembramento voluntário',cat.filtros_titulo);
for(const eid of ['cedula-proprietario-localizacao-incompleto','cedula-conjuge-localizacao-incompleto']) {
 const e=cat.exigencias.find(item=>item.id===eid);assert(pertinenteAoTitulo(e,cpr));assert(!pertinenteAoTitulo(e,desmembramento));
}
for(const eid of ['desmembramento-sem-remanescente']) {
 const e=cat.exigencias.find(item=>item.id===eid);assert(pertinenteAoTitulo(e,desmembramento));assert(!pertinenteAoTitulo(e,cpr));
}
const cobertura = new Set(gerais);
const inclui = (titulo, ...ids) => {
 const itens=sugere(titulo);
 for(const id of ids) { assert(itens.includes(id),`${titulo}: deveria sugerir ${id}`); cobertura.add(id); }
};
const exclui = (titulo,...ids) => {
 const itens=sugere(titulo);
 for(const id of ids) assert(!itens.includes(id),`${titulo}: não deve sugerir ${id}`);
};
inclui('Compra e venda','itbi-nao-apresentado','itbi-adquirentes-divergentes','itbi-transmitentes-divergentes',
 'continuidade-titulo-anterior','bloqueio-matricula-ativo','indisponibilidade-ativa');
inclui('Compra e venda com assinatura eletrônica de pessoa jurídica representada por procurador',
 'assinatura-digital-nao-validavel','procuracao-poderes-ausente','pj-atos-constitutivos-ausentes');
exclui('Compra e venda por pessoa jurídica','qualificacao-endereco-ausente','qualificacao-profissao-ausente');
inclui('Compra e venda por pessoa física, com CPF','qualificacao-endereco-ausente','qualificacao-profissao-ausente');
exclui('Compra e venda por pessoa física, com CPF','pj-atos-constitutivos-ausentes');
inclui('Compra e venda — imóvel rural','car-nao-averbado','ccir-ausente','ccir-divergente-da-matricula',
 'cib-nao-averbado','itr-ausente','itr-nao-apresentado','reserva-legal-insuficiente');
inclui('Compra e venda de imóvel urbano, CEP informado','cci-nao-averbado','cep-nao-averbado');
inclui('Escritura pública de venda e compra com financiamento pelo SFH','desconto-50-declaracao-ambigua','desconto-50-nao-declarado','selo-divergente');
inclui('Venda e compra de imóvel gravado com hipoteca','hipoteca-ativa');
inclui('Venda e compra com alienação fiduciária vigente','alienacao-fiduciaria-ativa','fiduciaria-sem-anuencia-credor');
inclui('Venda e compra de imóvel com usufruto ativo','usufruto-ativo-sem-anuencia');
inclui('Venda e compra de bem de menor de idade','bem-de-incapaz-sem-alvara');
inclui('Venda e compra de fração ideal em incorporação imobiliária','incorporacao-sem-memorial-registrado');
inclui('Venda e compra — certidão de levantamento','levantamento-numero-ausente');
inclui('Inventário e partilha','area-divergente-itcd','dare-parcelamento-sem-quitacao','itcd-minuta','sefaz-valor-divergente',
 'certidao-rcpn-vencida','obito-nao-averbado');
inclui('Doação por instrumento particular','doacao-instrumento-particular');
inclui('Averbação de casamento — pessoa casada, pacto antenupcial e regime de bens','casamento-data-nao-comprovada','pacto-antenupcial-ausente');
inclui('Averbação de união estável','uniao-estavel-nao-declarada');
inclui('Averbação de construção com CND','construcao-sem-habite-se');
exclui('Averbação de construção com CND','cnd-nao-apresentada');
inclui('Registro de loteamento com certidão negativa de débitos','cnd-nao-apresentada');
inclui('Instituição de condomínio','condominio-fracoes-nao-somam');
inclui('Retificação de área','requerimento-notificacao-confrontante');
inclui('Usucapião extrajudicial','edital-usucapiao-sem-publicacao');
assert(!sugere('Usucapião judicial').includes('edital-usucapiao-sem-publicacao'));
assert(!sugere('Compra e venda').includes('requerimento-notificacao-confrontante'));
inclui('Retificação de área e confrontações em faixa de domínio','art-area-nao-corresponde','art-dados-divergentes',
 'art-nao-apresentada','art-sem-assinatura','faixa-dominio-sem-declaracao','memorial-denominacao-divergente',
 'confrontante-sem-declaracao','declaracao-confrontacao-divergente','declaracao-limites-sem-assinatura','retificacao-acima-do-limite');
const tecnicas=['geo-area-divergente','sig-area-divergente','sig-marcos-divergentes','sig-nao-lancado','sobreposicao-de-area'];
inclui('Averbação de georreferenciamento',...tecnicas);
inclui('Retificação de área com memorial certificado no SIGEF',...tecnicas);
inclui('Retificação com desmembramento rural','desmembramento-sem-remanescente',
 'desmembramento-benfeitoria-sem-gleba','parcelas-nao-somam-area-global');
inclui('Desmembramento urbano','desmembramento-edificacao-sem-lote');
inclui('Registro de loteamento','loteamento-documentos-incompletos');
exclui('Registro de loteamento urbano','parcelamento-memorial-sem-origem');
inclui('Desmembramento rural','parcelamento-memorial-sem-origem');
inclui('Abertura de matrícula por transcrição','transcricao-sem-caracterizacao');
inclui('Cédula de Produto Rural pignoratícia','cedula-proprietario-localizacao-incompleto','cedula-conjuge-localizacao-incompleto','penhor-grau-divergente');
inclui('Cancelamento de servidão','servidao-cancelamento-sem-credor');
assert.deepEqual([...cobertura].sort(),cat.exigencias.map(e=>e.id).sort(),'Todo modelo deve ter ao menos um caso positivo documentado');

for (const titulo of ['Contrato de instrumento particular de compra e venda',
 'Instrumento particular de compra e venda — imóvel georreferenciado',
 'Compra e venda de imóvel recebido por doação',
 'Compra e venda de imóvel urbano com construção existente em condomínio',
 'Cédula de Produto Rural', 'Alienação fiduciária', 'Averbação de construção',
 'Averbação de casamento', 'Cancelamento de hipoteca', 'Parcelamento do ITCD']) {
 exclui(titulo,...tecnicas);
}
exclui('Compra e venda urbana','car-nao-averbado','ccir-ausente','cib-nao-averbado','itr-nao-apresentado',
 'desconto-50-nao-declarado','construcao-sem-habite-se','condominio-fracoes-nao-somam','cedula-proprietario-localizacao-incompleto');
exclui('Cédula de Produto Rural','ccir-ausente','itr-nao-apresentado','desmembramento-benfeitoria-sem-gleba','itbi-nao-apresentado','itcd-minuta');
exclui('Cancelamento de alienação fiduciária','fiduciaria-sem-anuencia-credor','penhor-grau-divergente','servidao-cancelamento-sem-credor');
exclui('Cancelamento de hipoteca','hipoteca-ativa','penhor-grau-divergente','servidao-cancelamento-sem-credor');
exclui('Promessa de compra e venda','itbi-nao-apresentado');
exclui('Instrumento particular de compra e venda com força de escritura pública','selo-divergente',...tecnicas);
exclui('Consolidação da propriedade fiduciária','itbi-nao-apresentado','itcd-minuta',...tecnicas);
exclui('Mandado de penhora','penhor-grau-divergente','itbi-nao-apresentado',...tecnicas);
inclui('Usucapião extrajudicial com memorial certificado SIGEF',...tecnicas);
exclui('Doação por escritura pública','doacao-instrumento-particular');
exclui('Doação com reserva de usufruto','usufruto-ativo-sem-anuencia');
exclui('Averbação de demolição','construcao-sem-habite-se');
exclui('Desmembramento rural','desmembramento-edificacao-sem-lote','parcelas-nao-somam-area-global','loteamento-documentos-incompletos');
exclui('Desmembramento urbano','desmembramento-benfeitoria-sem-gleba','parcelas-nao-somam-area-global');
exclui('Unificação urbana','desmembramento-sem-remanescente','loteamento-documentos-incompletos');
inclui('Contrato de instrumento particular de venda e compra; Averbação de georreferenciamento','itbi-nao-apresentado',...tecnicas);
inclui('Compra e venda de imóvel urbano; Desmembramento rural','itbi-nao-apresentado','desmembramento-benfeitoria-sem-gleba');
exclui('Compra e venda de imóvel urbano; Desmembramento rural','desmembramento-edificacao-sem-lote');
assert.equal(perfisDoTitulo('Compra e venda com alienação fiduciária',cat.filtros_titulo).length,2);
const itbi = cat.exigencias.filter(e=>e.assunto==='itbi');
const itcd = cat.exigencias.filter(e=>/\bitcm?d\b/i.test(e.rotulo));
assert.equal(itbi.length,3);
assert.equal(itcd.length,4,'Inclui área, parcelamento e divergência SEFAZ, além da minuta');
for (const [titulos,sugereItbi,sugereItcd] of [
 ['VENDA E COMPRA|Escritura Pública de Compra e Venda|COMPRA/VENDA|Venda & Compra|Compra e venda com alienação fiduciária|Compra e venda de imóvel recebido por doação|Compra e venda de imóvel oriundo de inventário|Compra e venda sem doação',true,false],
 ['Doação|Doação com reserva de usufruto|Formal de Partilha|Inventário e partilha|Carta de adjudicação em inventário',false,true],
 ['Compra e venda e doação|Venda e compra + inventário|Formal de Partilha; Compra e venda',true,true],
 ['Averbação de construção|Alienação fiduciária|Carta de adjudicação|Partilha de divórcio|Formal de Partilha de divórcio|Sobrepartilha em divórcio',false,false],
 ['Arrematação|Adjudicação compulsória|Adjudicação em execução',true,false],
]) for (const titulo of titulos.split('|')) {
 const perfis=perfisDoTitulo(titulo,cat.filtros_titulo);
 assert(perfis.length, titulo);
 for (const [itens,sugere] of [[itbi,sugereItbi],[itcd,sugereItcd]]) {
  for (const item of itens) assert.equal(pertinenteAoTitulo(item,perfis),sugere,`${titulo}: ${item.rotulo}`);
 }
}
for(const [entrada,saida] of [['',''],['18552','18552'],['18.552','18552'],['1.234.567','1234567']])assert.equal(numeroDigitado(entrada),saida);
for(const invalido of ['R.20','123 e 456','12,34','1e3','-10','１２３','1234567890123','1.23'])assert.equal(numeroDigitado(invalido),null);
console.log('OK: matriz de sugestões com casos positivos para os 79 modelos, incompatibilidades, títulos mistos e formas genéricas.');
