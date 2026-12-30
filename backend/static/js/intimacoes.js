import {mostrarEsteira, limparEsteira, faseDaEsteira} from './esteira.js?v=in-painel-v2';
import {iniciarMontagem} from './montagem_rtd.js?v=1';
import {requisicaoAeri} from './api.js?v=20260902-arquivo-v1';
import {baixarArquivo, escaparHtml, hojeLocal} from './util.js';
import {temNovidadeRtd, ordenarNovidadesRtd, detalhesRtd, carregarDocumentosRtd} from './rtd_intimacoes.js?v=20261103-marca-rgi-v1';
import {abrirDocumentosIntimacao, iniciarDocumentosIntimacao} from './intimacao_documentos.js?v=20261103-folhas-v1';
import {iniciarConsultaOficio, carregarConsultaOficio, limparConsultaOficio, statusOficioHtml} from './oficio_consultas.js?v=20261110-consulta-v1';
import {prepararPdfLocal, enviarRtdLocal} from './rtd_local.js?v=20261126-executor-v1';

let intimacoes = [];
const intimacoesPendentes = new Set();
let ultimoHtmlFicha = '';
const historicosOperacionais = new Map();
let intimacaoCheckId = null;
const FASES_INTIMACAO = ['INTIMACAO', 'EDITAL', 'CONSOLIDACAO'];
let filtroSituacao = 'TODAS';
let exibindoLixeira = false;
let intimacaoSelecionadaId = null;
const rascunhosConferencia = new Map();
let avisoMesa = '';
let deslocamentoSemanaAgenda = 0;
const enviosRtdPorIntimacao = new Map();
const enviosRtdCarregando = new Set();
let envioRtdEmCurso = false;
let extracaoRtdEmCurso = false;
let versaoExtracaoRtd = 0;
let filaRtdSeparada = null;
let filaRtdDosOriginais = false;
let indiceFilaRtdSeparada = 0;
let filaRtdFinalizada = false;
let intimacaoEnvioRtdId = null;
let envioRtdConcluido = false;
let uploadRtdAtual = null;
let uploadRtdController = null;
let arquivoRtdPendente = null;
let exclusaoRtdIntimacaoId = null;
let exclusaoRtdEmCurso = false;
const LIMITE_PDF_RTD = 25 * 1024 * 1024;

function opcoesJsonRtd(dados, signal) {
    return {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(dados), signal};
}

async function removerUploadRtd(upload = uploadRtdAtual) {
    if (!upload?.id) return;
    if (uploadRtdAtual?.id === upload.id) uploadRtdAtual = null;
    // Preparações expiram em 24 h. Fechar o formulário nunca cancela um envio confirmado.
}

function novaChaveOperacaoRtd() {
    return globalThis.crypto?.randomUUID?.()
        || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, letra => {
            const numero = Math.random() * 16 | 0;
            return (letra === 'x' ? numero : (numero & 0x3 | 0x8)).toString(16);
        });
}

function pode(permissao) {
    return ['ADMIN', 'SUBSTITUTO'].includes(document.body.dataset.perfil) || Boolean(window.aeriPermissoes?.[permissao]);
}

function cargoAdministrativo() {
    return ['ADMIN', 'SUBSTITUTO'].includes(document.body.dataset.perfil);
}

function somenteAdm() {
    return document.body.dataset.perfil === 'ADMIN';
}

function diasDesde(data) {
    if (!data) return null;
    const hoje = new Date(`${hojeLocal()}T00:00:00`);
    const referencia = new Date(`${data}T00:00:00`);
    return Math.max(0, Math.floor((hoje - referencia) / 86400000));
}

function situacaoIntimacao(item) {
    return item.situacaoConferencia || {classe:'cinza', rotulo:'Aguardando', detalhe:'Atualize a lista para conferir', ordem:2};
}

function fasePorAndamento(nomeAndamento, faseAtual = 'INTIMACAO') {
    const texto = String(nomeAndamento || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (texto.includes('consolida') || texto.includes('intimacao positiva')) return 'CONSOLIDACAO';
    if (texto.includes('edital') && faseAtual !== 'CONSOLIDACAO') return 'EDITAL';
    return FASES_INTIMACAO.includes(faseAtual) ? faseAtual : 'INTIMACAO';
}

function formatarDataRotina(data) {
    if (!data) return '—';
    return new Intl.DateTimeFormat('pt-BR').format(new Date(`${data}T12:00:00`));
}

function normalizarBuscaIntimacao(valor) {
    return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function dataIsoLocal(data) {
    return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`;
}

function inicioSemanaAgenda() {
    const hoje = new Date(`${hojeLocal()}T12:00:00`);
    hoje.setDate(hoje.getDate() - ((hoje.getDay() + 6) % 7) + deslocamentoSemanaAgenda * 7);
    return hoje;
}

function renderizarAgendaIntimacoes() {
    const periodo = document.getElementById('rotina-agenda-periodo');
    const metricas = document.getElementById('rotina-agenda-metricas');
    const dias = document.getElementById('rotina-agenda-dias');
    if (!periodo || !metricas || !dias) return;
    if (exibindoLixeira) {
        periodo.textContent = 'Intimações ativas';
        metricas.innerHTML = '<span class="rotina-agenda-metrica">A agenda não inclui itens enviados à lixeira.</span>';
        dias.innerHTML = '<p class="rotina-agenda-vazia">Volte às intimações ativas para consultar os prazos.</p>';
        return;
    }

    const hoje = hojeLocal();
    const comPrazo = intimacoes.filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item.dataCertificacao || ''));
    const inicio = inicioSemanaAgenda();
    const fim = new Date(inicio);
    fim.setDate(fim.getDate() + 6);
    periodo.textContent = `${formatarDataRotina(dataIsoLocal(inicio))} – ${formatarDataRotina(dataIsoLocal(fim))}`;
    const semana = comPrazo.filter(item => item.dataCertificacao >= dataIsoLocal(inicio) && item.dataCertificacao <= dataIsoLocal(fim));
    const atrasados = comPrazo.filter(item => item.dataCertificacao < hoje).length;
    const semPrazo = intimacoes.length - comPrazo.length;
    metricas.innerHTML = [
        `<span class="rotina-agenda-metrica"><strong>${intimacoes.length}</strong> INs ativos na conferência diária</span>`,
        `<span class="rotina-agenda-metrica"><strong>${semana.length}</strong> prazos nesta semana</span>`,
        `<span class="rotina-agenda-metrica alerta"><strong>${atrasados}</strong> com data anterior a hoje</span>`,
        `<span class="rotina-agenda-metrica"><strong>${semPrazo}</strong> sem prazo calculado</span>`,
    ].join('');

    const nomesDias = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
    dias.innerHTML = nomesDias.map((nome, indice) => {
        const data = new Date(inicio);
        data.setDate(data.getDate() + indice);
        const iso = dataIsoLocal(data);
        const compromissos = comPrazo.filter(item => item.dataCertificacao === iso)
            .sort((a, b) => a.protocolo.localeCompare(b.protocolo));
        const lista = compromissos.length
            ? compromissos.map(item => `<button type="button" class="rotina-agenda-in" data-agenda-intimacao="${escaparHtml(item.id)}" title="Abrir ${escaparHtml(item.protocolo)}">${escaparHtml(item.protocolo)}</button>`).join('')
            : '<span class="rotina-agenda-sem-prazo">Sem prazo</span>';
        return `<article class="rotina-agenda-dia ${iso === hoje ? 'hoje' : ''} ${compromissos.length ? 'com-itens' : ''}">
            <div class="rotina-agenda-dia-cabecalho"><span>${nome}</span><strong>${String(data.getDate()).padStart(2, '0')}</strong><small>${new Intl.DateTimeFormat('pt-BR', {month:'short'}).format(data).replace('.', '')}</small></div>
            <div class="rotina-agenda-dia-itens">${lista}</div>
            ${compromissos.length ? `<span class="rotina-agenda-contagem">${compromissos.length} ${compromissos.length === 1 ? 'prazo' : 'prazos'}</span>` : ''}
        </article>`;
    }).join('');
}

function correspondeBuscaIntimacao(item, termo) {
    if (!termo) return true;
    const valores = [
        item.protocolo, item.credor, item.devedor, item.nomeAndamento, item.certidaoDecursoPrazo,
        item.numeroOsTri7, item.protocoloTri7,
        ...(item.fase === 'INTIMACAO' ? [item.protocoloRtd,
            ...(item.rtd || []).flatMap(p => [p.protocolo, p.situacao])] : []),
    ];
    const alvo = normalizarBuscaIntimacao(termo);
    const alvoCompacto = alvo.replace(/[^a-z0-9]/g, '');
    return valores.some(valor => {
        const campo = normalizarBuscaIntimacao(valor);
        return campo.includes(alvo) || (alvoCompacto && campo.replace(/[^a-z0-9]/g, '').includes(alvoCompacto));
    });
}

function formatarMoeda(valor) {
    const numero = Number(valor);
    if (!Number.isFinite(numero)) return '—';
    return new Intl.NumberFormat('pt-BR', {style:'currency', currency:'BRL'}).format(numero);
}

function valorOuTraco(valor) {
    return valor ? escaparHtml(valor) : '—';
}

function botaoPastaIntimacao(item, comRotulo = false) {
    const titulo = `Abrir pasta de ${item.protocolo}`;
    return `<button class="rotina-folder-btn ativo" data-acao="abrir-pasta" data-protocolo="${escaparHtml(item.protocolo)}" title="${escaparHtml(titulo)}" aria-label="${escaparHtml(titulo)}">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/>
        </svg>
        ${comRotulo ? '<span>Abrir pasta</span>' : ''}
    </button>`;
}

function rotuloFaseIntimacao(fase) {
    return ({INTIMACAO:'Intimação', EDITAL:'Edital', CONSOLIDACAO:'Consolidação'})[fase] || 'Intimação';
}

function protocolosRtdIntimacao(item) {
    if (item?.fase !== 'INTIMACAO') return [];
    const vinculados = Array.isArray(item.rtd) ? item.rtd.map(pedido => pedido?.protocolo) : [];
    return [...new Set([item.protocoloRtd, ...vinculados]
        .map(valor => String(valor || '').trim())
        .filter(Boolean))];
}

const abasFicha = {resumo:'Resumo', documentos:'Documentos', andamento:'Andamento', historico:'Histórico'};
let abaFicha = 'resumo';
let origemFicha = null;

function abrirFicha(id, origem) {
    if (!intimacoes.some(item => item.id === id)) return;
    origemFicha = origem;
    intimacaoSelecionadaId = id;
    abaFicha = 'resumo';
    avisoMesa = '';
    renderizarIntimacoes();
    const titulo = document.getElementById('in-titulo');
    titulo?.focus({preventScroll:true});
    titulo?.scrollIntoView({block:'start'});
}

function fecharFicha() {
    const id = intimacaoSelecionadaId;
    intimacaoSelecionadaId = null;
    avisoMesa = '';
    renderizarIntimacoes();
    const alvo = origemFicha?.isConnected ? origemFicha :
        [...document.querySelectorAll('[data-abrir]')].find(b=>b.dataset.abrir===id);
    (alvo || document.getElementById('busca-intimacao')).focus();
    origemFicha = null;
}

async function trocarAba(aba) {
    if (!Object.hasOwn(abasFicha,aba)) return;
    const id = intimacaoSelecionadaId;
    abaFicha = aba;
    if (aba==='historico') historicosOperacionais.delete(id);
    renderizarIntimacoes();
    document.querySelector('#rotina-foco [aria-selected=true]')?.focus({preventScroll:true});
    if (aba==='historico' && !exibindoLixeira) {
        await Promise.all([carregarHistoricoOperacional(id), carregarEnviosRtd(id,true)]);
        if (id===intimacaoSelecionadaId && abaFicha===aba) renderizarIntimacoes();
    }
}

// Um saldo consultado nunca substitui os lançamentos financeiros do AERI.
const ordensPorIN = new Map();
const validadeOs = 5 * 60 * 1000;
let consultaLista = null;
let proximaConsulta = 0;

function ordensAtuais(item) {
    const entrada = ordensPorIN.get(item.id);
    return entrada?.protocolo === item.protocoloTri7 && entrada.validade > Date.now() ? entrada : null;
}

function consultarOs(item) {
    const atual = {protocolo:item.protocoloTri7, validade:Infinity, mensagem:'Consultando a Tri7…'};
    ordensPorIN.set(item.id, atual);
    atual.pendente = requisicaoAeri('/api/intimacoes/'+encodeURIComponent(item.id)+'/ordens-servico',
        {background:true, signal:AbortSignal.timeout(30000)})
        .then(dados => {
            if (dados.protocolo !== item.protocoloTri7.trim() || !Array.isArray(dados.ordens)) throw Error();
            atual.ordens = dados.ordens;
            atual.tipo = dados.tipo;
            atual.mensagem = dados.ordens.length ? '' : dados.aviso || 'Nenhuma OS vinculada a este protocolo na Tri7.';
        })
        .catch(() => { atual.mensagem = 'Saldo indisponível. Confira o protocolo e a conexão com a Tri7.'; })
        .finally(() => {
            atual.validade = Date.now()+validadeOs;
            if (ordensPorIN.get(item.id)!==atual) return;
            if (intimacaoSelecionadaId===item.id) renderizarIntimacoes();
            else atualizarListaOs();
        });
    return atual;
}

// Consulta só uma linha por vez e não refaz o HTML da lista.
function atualizarListaOs() {
    if (document.hidden || exibindoLixeira || intimacaoSelecionadaId ||
        !document.getElementById('in-painel').getClientRects().length) return;
    const itens = new Map(intimacoes.map(i=>[i.id,i]));
    for (const linha of document.querySelectorAll('#esteira-painel .entry[data-abrir]')) {
        const item = itens.get(linha.dataset.abrir);
        let detalhe = linha.querySelector('.in-saldo-lista');
        if (!item?.protocoloTri7) {
            detalhe?.remove();
            continue;
        }
        let entrada = ordensAtuais(item);
        if (!entrada && !consultaLista && Date.now() >= proximaConsulta) {
            proximaConsulta = Date.now()+4500;
            entrada = consultaLista = consultarOs(item);
            entrada.pendente.finally(()=>{ if (consultaLista===entrada) consultaLista=null; });
        }
        if (!detalhe) {
            detalhe = document.createElement('small');
            detalhe.className = 'in-saldo-lista';
            linha.children[2].append(detalhe);
        }
        detalhe.textContent = !entrada ? 'Aguardando consulta da OS' :
            entrada.ordens?.length ? entrada.ordens.map(os=>origemOs(entrada,os)+'OS '+os.numero+' · '+
                (os.saldo == null ? 'Saldo não informado' : formatarMoeda(os.saldo))).join('  |  ') : entrada.mensagem;
    }
}

function origemOs(consulta,os) {
    if (consulta.tipo !== 'exame') return '';
    const vinculo = os.prenotacoes?.length ? ' → Prenotação '+os.prenotacoes.join(', ') : '';
    return 'Exame '+consulta.protocolo+vinculo+' · ';
}

function saldosTri7(item) {
    if (exibindoLixeira || !item.protocoloTri7) return '';
    const consultaOs = ordensAtuais(item) || consultarOs(item);
    const linhas = (consultaOs.ordens || []).map(os => {
        const data = os.atualizadoEm?.slice(0,10);
        return `<div class="in-os"><strong>${escaparHtml(origemOs(consultaOs,os))}OS ${escaparHtml(os.numero)}</strong>
            <span>${escaparHtml(os.situacao || '')}</span>
            <b>${os.saldo == null ? 'Saldo não informado' : formatarMoeda(Number(os.saldo))}</b>
            <small>${data ? 'Saldo atualizado em '+formatarDataRotina(data) : 'Sem data de atualização'}</small></div>`;
    });
    return `<section class="in-quadro" aria-live="polite"><h3>Saldo por OS · Tri7</h3>${linhas.join('') || escaparHtml(consultaOs.mensagem)}</section>`;
}

function renderizarFocoIntimacao(item) {
    const foco = document.getElementById('rotina-foco');
    const id = escaparHtml(item.id);
    const etapa = faseDaEsteira(item);
    const editavel = pode('alterar_intimacoes') && !exibindoLixeira;
    const campo = (nome,valor) => `<div><dt>${nome}</dt><dd>${valorOuTraco(valor)}</dd></div>`;
    const moeda = valor => valor == null || valor === '' ? '—' : formatarMoeda(valor);
    const acao = (nome,texto,destaque=false) =>
        `<button type="button" data-id="${id}" data-acao="${nome}" class="${destaque?'in-principal':''}">${texto}</button>`;
    const situacao = situacaoIntimacao(item);
    const novidade = temNovidadeRtd(item);
    const protocolosRtd = protocolosRtdIntimacao(item);
    const fase = item.fase || 'INTIMACAO';
    const podeExcluirProtocolosRtd = somenteAdm() && fase === 'INTIMACAO'
        && (protocolosRtd.length > 0 || Boolean(item.protocoloRtd));
    const status = novidade ? 'Novidade do RTD' : situacao.rotulo;
    const classeStatus = novidade ? 'amarelo' : situacao.classe;
    const conferidoHoje = situacao.classe === 'verde' && !novidade;
    const pendente = intimacoesPendentes.has(item.id);
    const somenteLeitura = exibindoLixeira || !pode('conferir_intimacoes');
    const rascunho = rascunhosConferencia.get(item.id) || {modo:'', nome:'', data:hojeLocal()};
    const ativo = document.activeElement;
    const preservarFoco = ativo?.closest('[data-mesa-conferencia]')?.dataset.id === item.id
        ? {nome:ativo.name, valor:ativo.value, inicio:ativo.selectionStart, fim:ativo.selectionEnd} : null;
    const mudou = rascunho.modo === 'mudou';
    const desabilitar = pendente || !rascunho.modo || (rascunho.modo === 'igual' && conferidoHoje);
    const rotuloConfirmar = pendente ? 'Salvando conferência…'
        : mudou ? 'Salvar novo andamento e conferir'
        : rascunho.modo === 'igual' ? (conferidoHoje ? 'Conferência já registrada hoje' : 'Registrar conferência sem alteração')
        : 'Escolha o resultado da sua consulta';
    const botoesConferencia = somenteLeitura
        ? `<p class="mesa-somente-leitura">${exibindoLixeira ? 'Este IN está na lixeira. A restauração está disponível em Mais ações.' : 'Seu perfil permite consultar este IN, mas não registrar a conferência.'}</p>`
        : `<form class="mesa-editor" data-mesa-conferencia data-id="${escaparHtml(item.id)}">
            <fieldset ${pendente ? 'disabled' : ''}>
                <legend>Como está o andamento no Ofício?</legend>
                <div class="mesa-escolhas">
                    <label><input type="radio" name="tipoConferencia" value="igual" data-mesa-modo ${rascunho.modo === 'igual' ? 'checked' : ''} required><span><strong>Mesmo andamento</strong><small>Está igual ao registro do Analisador RGI.</small></span></label>
                    <label><input type="radio" name="tipoConferencia" value="mudou" data-mesa-modo ${mudou ? 'checked' : ''} required><span><strong>Novo andamento</strong><small>Encontrei uma movimentação diferente.</small></span></label>
                </div>
                <div class="mesa-novo-andamento" ${mudou ? '' : 'hidden'}>
                    <label><span>Novo andamento no Ofício</span><input id="rotina-in-novo-andamento" name="novoAndamento" maxlength="160" value="${escaparHtml(rascunho.nome)}" ${mudou ? 'required' : 'disabled'} placeholder="Digite exatamente o que aparece no Ofício"></label>
                    <label><span>Data desse andamento</span><input name="dataAndamento" type="date" value="${escaparHtml(rascunho.data)}" max="${hojeLocal()}" ${mudou ? 'required' : 'disabled'}></label>
                </div>
                <button type="submit" class="mesa-confirmar" ${desabilitar ? 'disabled' : ''}>${rotuloConfirmar}</button>
                <p class="mesa-ajuda">${mudou ? 'O novo andamento e sua data serão salvos junto com a conferência de hoje.' : 'Selecionar uma opção não salva nada. Confirme a conferência no botão acima.'}</p>
            </fieldset>
        </form>`;
    const enviar = editavel && fase==='INTIMACAO' ? acao('novo-envio-rtd','Preparar envio ao RTD',true) : '';
    const conteudo = {
        resumo: () => `<div class="in-opcoes">
            <span class="in-fase">${escaparHtml(etapa.fase)}</span>
            <span class="rotina-in-estado ${classeStatus}">${escaparHtml(status || 'Falta conferir')}</span>
            <div class="in-botoes">
                ${editavel ? acao('editar','Editar cadastro') : ''}${enviar}
            </div>
        </div>
        <dl class="in-dados">
            ${campo('Etapa',etapa.etapa)}
            ${campo('Protocolo Tri7',item.protocoloTri7)}
            ${campo('OS cadastrada',item.numeroOsTri7)}
            ${campo('Credor',item.credor)}
            ${campo('Devedor',item.devedor)}
            ${campo('Certidão de decurso de prazo',item.certidaoDecursoPrazo)}
            ${campo('Data da intimação',formatarDataRotina(item.dataIntimacao))}
            ${campo('Certificação',formatarDataRotina(item.dataCertificacao))}
            ${campo('Última conferência',formatarDataRotina(item.ultimaConferencia))}
            ${campo('Pago na ONR',moeda(item.valorPagoOnr))}
            ${campo('Valor usado',moeda(item.valorUsado))}
            ${campo('Saldo interno · AERI',moeda(item.saldoOs))}
        </dl>
        ${saldosTri7(item)}
        <section class="in-quadro"><h3>Último andamento · ${formatarDataRotina(item.ultimoAndamento)}</h3>
            <p>${valorOuTraco(item.nomeAndamento)}</p>
            ${etapa.aviso || etapa.resultado ? '<p>RTD · '+escaparHtml(etapa.aviso || etapa.resultado)+'</p>' : ''}
        </section>
        ${protocolosRtd.length ? `<section class="in-quadro"><h3>Protocolos RTD vinculados a este IN · ${protocolosRtd.length}</h3>
            <div class="in-vinculos">${protocolosRtd.map(numero=>{
                const pedido = item.rtd?.find(p=>p.protocolo===numero);
                const rotulo = '<strong>'+escaparHtml(numero)+'</strong> '+escaparHtml(pedido?.situacao || 'Cadastro do IN');
                return `<span>${rotulo}</span>`;
            }).join('')}</div></section>` : ''}
        ${exibindoLixeira && cargoAdministrativo() ? acao('restaurar','Restaurar IN') : ''}`,
        documentos: () => `<div class="in-botoes">${botaoPastaIntimacao(item,true)}
            ${editavel && fase==='INTIMACAO' ? acao('preparar-documentos-intimacao','Preparar documentos') : ''}${enviar}</div>
            <div class="rotina-intimacao-detalhes">
                ${!exibindoLixeira && fase==='INTIMACAO' ? detalhesRtd(item) : ''}
                        ${editavel ? `<section class="rotina-documentos-acoes">
            <div>
                <h3>Documentos do processo</h3>
                <p>Lê os PDFs do processo e o arquivo "Pedido de Desistência" em "Recebido para Intimacao". A nota abre no Word para conferir o signatário no ITI.</p>
            </div>
            <button type="button" class="rotina-gerar-desistencia" data-acao="gerar-desistencia" data-protocolo="${escaparHtml(item.protocolo)}">
                Gerar nota de Desistência
            </button>
        </section>` : ''}
            </div>`,
        andamento: () => `
        ${cargoAdministrativo() ? `<details class="rotina-in-mais-acoes"><summary>Mais ações administrativas</summary><div>${exibindoLixeira ? `<button type="button" data-acao="restaurar" data-id="${escaparHtml(item.id)}">Restaurar IN</button>` : `<button type="button" class="perigo" data-acao="excluir" data-id="${escaparHtml(item.id)}">Mover IN para a lixeira</button>`}${podeExcluirProtocolosRtd && !exibindoLixeira ? `<button type="button" class="rtd-exclusao-atalho" data-acao="excluir-protocolos-rtd" data-id="${escaparHtml(item.id)}">Remover protocolos RTD</button>` : ''}</div></details>` : ''}
                    <div class="mesa-comparacao">
            <section class="mesa-referencia"><span class="mesa-rotulo">NO Analisador RGI</span><strong>${escaparHtml(item.nomeAndamento || 'Não informado')}</strong><small>Último andamento · ${formatarDataRotina(item.ultimoAndamento)}</small></section>
            ${statusOficioHtml(item.protocolo)}
        </div>
        ${botoesConferencia}
            <div class="rotina-intimacao-detalhes">
                        ${editavel ? `<section class="rotina-documentos-acoes">
            <div><h3>Movimentação financeira</h3><p>Crédito, repasse e estorno são lançados sem sobrescrever o histórico.</p></div>
            <button type="button" data-acao="financeiro" data-id="${id}">Novo lançamento</button>
        </section>
        <section class="rotina-documentos-acoes">
            <div><h3>Checklist da desistência</h3><p>Pedido, documentos, signatário e nota permanecem registrados no protocolo.</p></div>
            <button type="button" data-acao="checklist" data-id="${id}">Atualizar checklist</button>
        </section>` : ''}
            </div>`,
        historico: () => exibindoLixeira ? '<p>Restaure o IN para consultar o histórico.</p>' : historicoFicha(item),
    };
    const html = `<header class="in-topo">
        <div><h2 id="in-titulo" tabindex="-1">${escaparHtml(item.protocolo)}</h2>
        <p>${exibindoLixeira?'Lixeira · ':''}${escaparHtml(rotuloFaseIntimacao(fase))} · Protocolo Tri7: ${valorOuTraco(item.protocoloTri7)}</p></div>
        <button type="button" aria-label="Fechar ficha" title="Voltar à esteira" data-fechar-ficha>×</button>
    </header>
    ${abaFicha==='resumo' ? '<div id="in-conteudo"><h3 class="in-resumo">Resumo</h3>'+conteudo.resumo()+'</div>' : `
    <div class="in-abas" role="tablist" aria-label="Informações do IN">
        ${Object.entries(abasFicha).map(([chave,nome])=>`<button type="button" role="tab" id="aba-in-${chave}" aria-controls="in-conteudo" aria-selected="${abaFicha===chave}" tabindex="${abaFicha===chave?0:-1}" data-aba-in="${chave}">${nome}</button>`).join('')}
    </div>
    <div role="tabpanel" id="in-conteudo" aria-labelledby="aba-in-${abaFicha}">${conteudo[abaFicha]()}</div>`}`;
    // Não substituir a ficha durante consultas periódicas sem mudança.
    if (ultimoHtmlFicha === html) return;
    ultimoHtmlFicha = html;
    const abertos = [...foco.querySelectorAll('details')].map(d=>d.open);
    const mesmaAba = foco.querySelector('[aria-selected=true]')?.dataset.abaIn === abaFicha;
    foco.innerHTML = html;
    if (mesmaAba) foco.querySelectorAll('details').forEach((d,i)=>{ d.open=!!abertos[i]; });
    if (preservarFoco) {
        const campo = [...foco.querySelectorAll('[name]')].find(el => el.name === preservarFoco.nome
            && (el.type !== 'radio' || el.value === preservarFoco.valor));
        campo?.focus({preventScroll:true});
        if (campo?.type === 'text' && preservarFoco.inicio !== null) campo.setSelectionRange(preservarFoco.inicio, preservarFoco.fim);
    }
}

function historicoFicha(item) {
    const historico = historicosOperacionais.get(item.id);
    const eventos = Array.isArray(historico)
        ? historico.map(evento => `<li><strong>${escaparHtml(evento.tipo)}</strong><span>${new Intl.DateTimeFormat('pt-BR', {dateStyle:'short', timeStyle:'short'}).format(new Date(evento.criado_em))} · ${escaparHtml(evento.usuario)}</span></li>`).join('')
        : '<li><span>Carregando histórico operacional…</span></li>';
    const envios = enviosRtdPorIntimacao.get(item.id) || [];
    const rotulosEnvio = {
        AGUARDANDO_EXECUTOR: 'Confirmado · aguardando executor local',
        ENVIANDO: 'Envio em andamento', CRIADO: 'Enviado à Central',
        HOMOLOGACAO_OK: 'Teste aceito na homologação',
        CRIADO_REVISAR: 'Enviado · conferir protocolo e vínculo', INCERTO: 'Verificar na Central antes de reenviar',
        FALHA_ARQUIVO: 'Documento principal não enviado',
        FALHA_VALIDACAO: 'Revisar destino', RECUSADO: 'Central recusou o pedido',
    };
    const listaEnvios = envios.length
        ? `<ul class="rtd-envios-lista">${envios.map(envio => `<li><strong>${escaparHtml(rotulosEnvio[envio.estado] || envio.estado)}</strong>${envio.ambiente === 'homologacao' ? '<span class="rtd-envio-ambiente">HOMOLOGAÇÃO</span>' : ''}${envio.protocolo ? `<span>Protocolo ${escaparHtml(envio.protocolo)}</span>` : ''}${envio.erro ? `<small>${escaparHtml(envio.erro)}</small>` : ''}<time>${new Intl.DateTimeFormat('pt-BR', {dateStyle:'short', timeStyle:'short'}).format(new Date(envio.criadoEm))}</time></li>`).join('')}</ul>`
        : (enviosRtdCarregando.has(item.id) ? '<p>Carregando envios…</p>' : '<p>Nenhum envio feito pelo Analisador RGI.</p>');
    return `<div class="rotina-intimacao-detalhes">
        ${item.fase === 'INTIMACAO' ? `<section class="rtd-envios-historico">
            <div class="rtd-envio-cabecalho"><div><span class="rtd-origem">SOLICITAÇÕES ENVIADAS PELO Analisador RGI</span><h3>Histórico de envios</h3></div>
            </div>
            ${listaEnvios}
            <p>Enviar uma notificação cria um novo pedido na Central RTD; isso não responde nem altera o andamento interno do Analisador RGI.</p>
        </section>` : ''}
        <section class="rotina-historico-operacional">
            <h3>Histórico operacional</h3>
            <ul>${eventos || '<li><span>Nenhum evento registrado.</span></li>'}</ul>
        </section>
    </div>`;
}

async function carregarHistoricoOperacional(id) {
    if (historicosOperacionais.has(id)) return;
    try {
        historicosOperacionais.set(id, await requisicaoAeri(`/api/intimacoes/${id}/historico`));
    } catch (erro) {
        historicosOperacionais.set(id, [{tipo:'ERRO', criado_em:new Date().toISOString(), usuario:erro.message}]);
    }
}

async function carregarEnviosRtd(id, forcar = false) {
    if (intimacoes.find(registro => registro.id === id)?.fase !== 'INTIMACAO') return;
    if (!forcar && (enviosRtdPorIntimacao.has(id) || enviosRtdCarregando.has(id))) return;
    enviosRtdCarregando.add(id);
    try {
        const dados = await requisicaoAeri(`/api/rtd-intimacoes/intimacao/${id}/envios`);
        enviosRtdPorIntimacao.set(id, dados.envios || []);
    } catch (_erro) {
        enviosRtdPorIntimacao.set(id, []);
    } finally {
        enviosRtdCarregando.delete(id);
    }
}

function novoCampoNotificado({copiarPessoa = false} = {}) {
    const lista = document.getElementById('rtd-notificados-lista');
    const atual = lista.querySelectorAll('[data-rtd-notificado]').length;
    if (atual >= 20) return;
    const origem = copiarPessoa ? lista.querySelector('[data-rtd-notificado]:last-of-type') : null;
    const indice = atual + 1;
    const bloco = document.createElement('section');
    bloco.className = 'rtd-notificado';
    bloco.dataset.rtdNotificado = '';
    bloco.innerHTML = `<div class="rtd-envio-secao-titulo"><h4>Destinatário/endereço ${indice}</h4>${indice > 1 ? '<button type="button" class="rtd-remover-notificado" data-remover-notificado>Remover</button>' : ''}</div>
        <div class="rtd-envio-linha">
            <label><span>Nome completo</span><input data-pessoa="Nome" maxlength="160" required></label>
            <label><span>CPF/CNPJ</span><input data-pessoa="CpfCnpj" maxlength="18" inputmode="numeric" required></label>
        </div>
        <div class="rtd-envio-endereco">
            <label><span>CEP</span><input data-endereco="CEP" maxlength="9" inputmode="numeric" required></label>
            <label><span>Logradouro</span><input data-endereco="Logradouro" maxlength="160" required></label>
            <label><span>Número</span><input data-endereco="Numero" maxlength="40" required></label>
            <label><span>Complemento</span><input data-endereco="Complemento" maxlength="100"></label>
            <label><span>Bairro</span><input data-endereco="Bairro" maxlength="100" required></label>
            <label><span>Cidade</span><input data-endereco="Cidade" maxlength="100" required></label>
            <label><span>Estado</span><input data-endereco="UF" maxlength="2" required></label>
        </div>`;
    lista.append(bloco);
    if (origem) {
        for (const campo of ['Nome', 'CpfCnpj']) {
            bloco.querySelector(`[data-pessoa="${campo}"]`).value = origem.querySelector(`[data-pessoa="${campo}"]`)?.value || '';
        }
    }
    return bloco;
}

function preencherParRtd(par) {
    const bloco = document.querySelector('#rtd-notificados-lista [data-rtd-notificado]');
    bloco.querySelector('[data-pessoa="Nome"]').value = par.pessoa.nome;
    bloco.querySelector('[data-pessoa="CpfCnpj"]').value = par.pessoa.cpf || par.pessoa.cnpj || '';
    for (const [chave, valor] of Object.entries(par.endereco)) {
        const input = bloco.querySelector(`[data-endereco="${chave}"]`);
        if (input) input.value = valor;
    }
    document.getElementById('rtd-destino-cidade').value = par.endereco.Cidade || 'Morrinhos';
    document.getElementById('rtd-destino-uf').value = par.endereco.UF || 'GO';
}

function atualizarFilaRtd() {
    const ativa = Array.isArray(filaRtdSeparada);
    document.getElementById('btn-adicionar-notificado-rtd').hidden = ativa;
    document.getElementById('btn-adicionar-endereco-rtd').hidden = ativa;
    document.getElementById('rtd-fila-indicador').hidden = !ativa;
    document.getElementById('rtd-ajuda-notificados').textContent = ativa
        ? 'Um envio por vez. Após a confirmação da Central, o Analisador RGI mostrará o próximo par de pessoa e endereço para nova revisão.'
        : 'Cadastre cada endereço como um destinatário separado. Se for a mesma pessoa em dois endereços, use o botão correspondente; os dados pessoais serão repetidos para conferência.';
    if (ativa) {
        const total = filaRtdSeparada.length;
        document.getElementById('rtd-fila-indicador').textContent = `Notificação ${indiceFilaRtdSeparada + 1} de ${total}: um devedor em um endereço por pedido.`;
        document.getElementById('btn-confirmar-rtd-notificacao').textContent = `Enviar ${indiceFilaRtdSeparada + 1} de ${total}`;
    }
}

let limparMontagem;
function descartarPreparacaoEnvioRtd() {
    limparMontagem?.();
    versaoExtracaoRtd += 1;
    uploadRtdController?.abort();
    uploadRtdController = null;
    if (uploadRtdAtual) void removerUploadRtd(uploadRtdAtual);
    arquivoRtdPendente = null;
    intimacaoEnvioRtdId = null;
    envioRtdConcluido = false;
    filaRtdSeparada = null;
    filaRtdDosOriginais = false;
    indiceFilaRtdSeparada = 0;
    filaRtdFinalizada = false;
}

function abrirEnvioRtd(id, paresRtd = null, dadosCredor = null) {
    const item = intimacoes.find(registro => registro.id === id);
    if (!item || item.fase !== 'INTIMACAO' || !pode('alterar_intimacoes')) return;

    const modal = document.getElementById('modal-rtd-notificacao');
    // Reabrir o mesmo IN sempre retoma a preparação desta aba, inclusive
    // depois de um envio concluído. Uma nova remessa precisa ser explícita.
    if (intimacaoEnvioRtdId === id && !paresRtd?.length) {
        modal.classList.add('aberta');
        return;
    }
    if (intimacaoEnvioRtdId === id && !envioRtdConcluido) {
        modal.classList.add('aberta');
        return;
    }
    if (intimacaoEnvioRtdId && !envioRtdConcluido) {
        if (envioRtdEmCurso || extracaoRtdEmCurso) {
            alert('Aguarde a etapa atual terminar antes de trocar de intimação.');
            return;
        }
        const enviados = filaRtdSeparada ? indiceFilaRtdSeparada : 0;
        const aviso = enviados
            ? `${enviados} notificação(ões) já confirmada(s) continuam registradas. Somente a preparação ainda não enviada será descartada. Quer prosseguir?`
            : 'A preparação desta notificação será descartada. Nenhum envio concluído será desfeito. Quer prosseguir?';
        if (!confirm(aviso)) return;
    }
    if (intimacaoEnvioRtdId) descartarPreparacaoEnvioRtd();

    versaoExtracaoRtd += 1;
    extracaoRtdEmCurso = false;
    document.getElementById('form-rtd-notificacao').reset();
    document.getElementById('rtd-arquivo-notificacao').disabled = false;
    limparMontagem?.();
    arquivoRtdPendente = null;
    document.getElementById('btn-repetir-envio-pdf-rtd').hidden = true;
    document.getElementById('rtd-extracao-status').textContent = '';
    document.getElementById('rtd-envio-intimacao-id').value = id;
    document.getElementById('rtd-envio-operacao-id').value = novaChaveOperacaoRtd();
    intimacaoEnvioRtdId = id;
    envioRtdConcluido = false;
    document.getElementById('btn-nova-notificacao-rtd').hidden = true;
    document.getElementById('rtd-destino-uf').value = 'GO';
    document.getElementById('rtd-destino-cidade').value = 'Morrinhos';
    document.getElementById('rtd-entrega-destinatario').checked = true;
    document.getElementById('rtd-credor-notificacao').value = dadosCredor?.credor || item.credor || '';
    document.getElementById('rtd-credor-cnpj').value = dadosCredor?.cnpj || '';
    document.getElementById('rtd-destino-cartorio').innerHTML = '<option value="">Busque pela cidade primeiro</option>';
    document.getElementById('rtd-destino-cartorio').disabled = true;
    document.getElementById('rtd-envio-ambiente-aviso').hidden = true;
    const avisoEnvio = document.getElementById('rtd-envio-status');
    avisoEnvio.textContent = `Intimação ${item.protocolo}. Nenhum pedido será enviado até você confirmar.`;
    document.getElementById('btn-confirmar-rtd-notificacao').textContent = 'Enviar notificação';
    document.getElementById('rtd-confirmacao-envio-texto').textContent = 'Revisei destinatários, endereços, cartório e documento; autorizo o envio desta notificação à Central RTD.';
    document.getElementById('rtd-notificados-lista').replaceChildren();
    novoCampoNotificado();
    filaRtdSeparada = paresRtd?.length ? paresRtd : null;
    filaRtdDosOriginais = Boolean(filaRtdSeparada);
    indiceFilaRtdSeparada = 0;
    filaRtdFinalizada = false;
    if (filaRtdSeparada) preencherParRtd(filaRtdSeparada[0]);
    atualizarFilaRtd();
    modal.classList.add('aberta');
}

function fecharEnvioRtd() {
    if (envioRtdEmCurso) return;
    document.getElementById('modal-rtd-notificacao').classList.remove('aberta');
    document.getElementById('rtd-envio-status').textContent =
        'Janela fechada; progresso mantido nesta aba. Reabra este IN para continuar sem repetir as notificações já confirmadas.';
}

function prepararProximoEnvioRtd() {
    if (!envioRtdConcluido || envioRtdEmCurso || !intimacaoEnvioRtdId) return;
    if (!confirm('O envio anterior permanece no histórico. Um novo envio criará outro protocolo no RTD. Revise os destinatários para evitar duplicidade. Continuar?')) return;

    document.getElementById('rtd-arquivo-notificacao').value = '';
    document.getElementById('rtd-arquivo-notificacao').disabled = false;
    limparMontagem?.();
    document.getElementById('btn-repetir-envio-pdf-rtd').hidden = true;
    document.getElementById('rtd-confirmar-sem-duplicidade').checked = false;
    document.getElementById('rtd-confirmar-envio').checked = false;
    document.getElementById('rtd-envio-operacao-id').value = novaChaveOperacaoRtd();
    document.getElementById('btn-confirmar-rtd-notificacao').disabled = true;
    document.getElementById('btn-confirmar-rtd-notificacao').textContent = 'Enviar notificação';
    document.getElementById('btn-nova-notificacao-rtd').hidden = true;
    filaRtdSeparada = null;
    filaRtdDosOriginais = false;
    indiceFilaRtdSeparada = 0;
    filaRtdFinalizada = false;
    envioRtdConcluido = false;
    document.getElementById('rtd-envio-status').textContent =
        'Envio anterior preservado no histórico. Os dados preenchidos foram mantidos; selecione o PDF e revise os destinatários antes de enviar novamente.';
}

async function extrairDocumentoRtdSelecionado(arquivoForcado = null) {
    const arquivoInput = document.getElementById('rtd-arquivo-notificacao');
    const arquivo = arquivoForcado instanceof File ? arquivoForcado : arquivoInput.files?.[0];
    const status = document.getElementById('rtd-envio-status');
    const statusExtracao = document.getElementById('rtd-extracao-status');
    const mostrarStatus = mensagem => { status.textContent = mensagem; statusExtracao.textContent = mensagem; };
    const id = document.getElementById('rtd-envio-intimacao-id').value;
    if (!arquivo || !id) return;
    const versao = ++versaoExtracaoRtd;
    uploadRtdController?.abort();
    const controlador = new AbortController();
    uploadRtdController = controlador;
    const uploadAnterior = uploadRtdAtual;
    uploadRtdAtual = null;
    document.getElementById('btn-repetir-envio-pdf-rtd').hidden = true;
    if (arquivo.name.toLocaleLowerCase('pt-BR') !== 'documentos rtd.pdf' || arquivo.size > LIMITE_PDF_RTD) {
        mostrarStatus('Selecione Documentos RTD.pdf da pasta deste IN, com até 25 MB.');
        arquivoInput.value = '';
        extracaoRtdEmCurso = false;
        document.getElementById('btn-confirmar-rtd-notificacao').disabled = true;
        if (uploadAnterior) void removerUploadRtd(uploadAnterior);
        uploadRtdController = null;
        return;
    }
    extracaoRtdEmCurso = true;
    document.getElementById('btn-confirmar-rtd-notificacao').disabled = true;
    mostrarStatus('Conferindo o PDF pelo executor local. O mesmo Documentos RTD.pdf precisa estar salvo na pasta deste IN.');
    let uploadConcluido = false;
    let etapaExtracao = 'iniciar o envio seguro do PDF';
    try {
        if (uploadAnterior) await removerUploadRtd(uploadAnterior);
        etapaExtracao = 'verificar o PDF pelo executor local';
        const sessao = await prepararPdfLocal(requisicaoAeri, id, arquivo, {
            signal:controlador.signal,
            onStatus:dados => mostrarStatus(dados.executorAtivo === false
                ? 'Aguardando o executor local. Deixe a máquina do executor ligada e com acesso à pasta do IN. Nenhuma notificação foi enviada.'
                : 'Executor verificando o PDF e lendo os devedores e endereços…'),
        });
        const upload = {id:sessao.id, arquivo};
        uploadRtdAtual = upload;
        uploadConcluido = true;
        arquivoRtdPendente = null;
        if (versao !== versaoExtracaoRtd || document.getElementById('rtd-envio-intimacao-id').value !== id
            || arquivoInput.files?.[0] !== arquivo) return;
        if (filaRtdDosOriginais) {
            mostrarStatus('PDF verificado pelo executor local. Os devedores e endereços vieram dos documentos originais; confira-os antes de enviar ao RTD.');
            return;
        }
        filaRtdSeparada = null;
        indiceFilaRtdSeparada = 0;
        filaRtdFinalizada = false;
        document.getElementById('rtd-notificados-lista').replaceChildren();
        novoCampoNotificado();
        atualizarFilaRtd();
        const dados = sessao.dados;
        if (versao !== versaoExtracaoRtd || document.getElementById('rtd-envio-intimacao-id').value !== id
            || arquivoInput.files?.[0] !== arquivo) return;
        const pessoas = dados.devedores || [];
        const enderecos = (dados.enderecos || []).filter(endereco =>
            String(endereco.cidade).toLocaleUpperCase('pt-BR') === 'MORRINHOS' && endereco.uf === 'GO');
        const pares = pessoas.flatMap(pessoa => enderecos.map(endereco => ({
            pessoa,
            endereco:{CEP:endereco.cep, Logradouro:endereco.logradouro, Numero:endereco.numero,
                Complemento:endereco.complemento, Bairro:endereco.bairro,
                Cidade:endereco.cidade, UF:endereco.uf},
        })));
        if (!pares.length || pares.length > 20) {
            mostrarStatus('O PDF foi guardado e será anexado à notificação ao RTD. Não consegui identificar uma combinação válida de devedor e endereço de Morrinhos; confira o documento e preencha esses campos manualmente antes de enviar.');
            return;
        }
        if (dados.cnpjCredor) document.getElementById('rtd-credor-cnpj').value = dados.cnpjCredor;
        filaRtdSeparada = pares;
        indiceFilaRtdSeparada = 0;
        filaRtdFinalizada = false;
        preencherParRtd(pares[0]);
        atualizarFilaRtd();
        for (const campoId of ['rtd-confirmar-sem-duplicidade', 'rtd-confirmar-envio']) {
            document.getElementById(campoId).checked = false;
        }
        mostrarStatus(`${pessoas.length} devedor(es) e ${enderecos.length} endereço(s) de Morrinhos identificados: ${pares.length} notificação(ões) individual(is). ${dados.cnpjCredor ? 'CNPJ do credor preenchido a partir do PDF; confira se corresponde ao nome exibido.' : ''} ${(dados.avisos || []).join(' ')}`);
    } catch (erro) {
        if (!uploadConcluido && uploadRtdAtual?.arquivo === arquivo) {
            const uploadFalhou = uploadRtdAtual;
            uploadRtdAtual = null;
            void removerUploadRtd(uploadFalhou);
        }
        if (versao === versaoExtracaoRtd && erro.name !== 'AbortError') {
            const falhaDeRede = erro instanceof TypeError
                && /failed to fetch|networkerror|load failed/i.test(erro.message || '');
            if (!uploadConcluido) {
                arquivoRtdPendente = arquivo;
                document.getElementById('btn-repetir-envio-pdf-rtd').hidden = false;
                const motivo = falhaDeRede ? `A conexão falhou ao ${etapaExtracao}.` : erro.message;
                mostrarStatus(`${motivo} O PDF ainda não foi confirmado pelo executor; por isso não pode ser enviado ao RTD. Mantive o arquivo selecionado. Salve o mesmo PDF na pasta do IN e tente novamente.`);
            } else {
                const motivo = falhaDeRede ? `A conexão falhou ao ${etapaExtracao}.` : erro.message;
                mostrarStatus(`${motivo} O PDF já foi guardado e será anexado quando você confirmar o envio ao RTD. A leitura automática não terminou; confira e preencha os campos manualmente. A notificação ainda não foi enviada.`);
            }
        }
    } finally {
        if (versao === versaoExtracaoRtd) {
            extracaoRtdEmCurso = false;
            document.getElementById('btn-confirmar-rtd-notificacao').disabled = filaRtdFinalizada || !uploadRtdAtual;
        }
        if (uploadRtdController === controlador) uploadRtdController = null;
    }
}

async function buscarCartoriosRtd() {
    const uf = document.getElementById('rtd-destino-uf').value.trim().toUpperCase();
    const cidade = document.getElementById('rtd-destino-cidade').value.trim();
    const seletor = document.getElementById('rtd-destino-cartorio');
    const status = document.getElementById('rtd-envio-status');
    const avisoAmbiente = document.getElementById('rtd-envio-ambiente-aviso');
    const botao = document.getElementById('btn-buscar-cartorios-rtd');
    seletor.disabled = true;
    botao.disabled = true;
    avisoAmbiente.hidden = true;
    status.textContent = 'Consultando os cartórios disponíveis na Central…';
    try {
        const query = new URLSearchParams({uf, cidade});
        const dados = await requisicaoAeri(`/api/rtd-intimacoes/cartorios?${query}`);
        const homologacao = dados.ambiente === 'homologacao';
        status.classList.toggle('is-homologacao', homologacao);
        seletor.innerHTML = '<option value="">Selecione o cartório de destino</option>' + (dados.cartorios || []).map(item =>
            `<option value="${Number(item.id)}">${escaparHtml(item.nome)}</option>`).join('');
        seletor.disabled = !(dados.cartorios || []).length;
        if (homologacao) {
            avisoAmbiente.textContent = 'HOMOLOGAÇÃO: o envio será registrado somente na Central de treinamento. Não gera pedido na produção nem entra na fila de produção.';
            avisoAmbiente.hidden = false;
            document.getElementById('btn-confirmar-rtd-notificacao').textContent = 'Enviar teste';
            document.getElementById('rtd-confirmacao-envio-texto').textContent = 'Revisei os dados e autorizo o envio deste teste ao ambiente de homologação.';
            status.textContent = (dados.cartorios || []).length ? 'Selecione o cartório de destino.' : 'Nenhum cartório foi encontrado para essa cidade e estado.';
        } else {
            document.getElementById('btn-confirmar-rtd-notificacao').textContent = 'Enviar notificação';
            document.getElementById('rtd-confirmacao-envio-texto').textContent = 'Revisei destinatários, endereços, cartório e documento; autorizo o envio desta notificação à Central RTD.';
            status.textContent = (dados.cartorios || []).length ? 'Selecione o cartório de destino.' : 'Nenhum cartório foi encontrado para essa cidade e estado.';
        }
    } catch (erro) {
        seletor.innerHTML = '<option value="">Não foi possível carregar os cartórios</option>';
        status.textContent = erro.message;
    } finally {
        botao.disabled = false;
    }
}

function lerParteRtd(container, tipo) {
    const camposEndereco = Object.fromEntries([...container.querySelectorAll('[data-endereco]')]
        .map(input => [input.dataset.endereco, input.value.trim()]));
    const nome = container.querySelector('[data-pessoa="Nome"]')?.value.trim()
        || document.getElementById('rtd-remetente-nome').value.trim();
    const documento = (container.querySelector('[data-pessoa="CpfCnpj"]')?.value
        || document.getElementById('rtd-remetente-documento').value).replace(/\D/g, '');
    const parte = {Nome:nome, Endereco:camposEndereco};
    parte[tipo === 'remetente' ? 'CPFCNPJ' : 'CpfCnpj'] = documento;
    return parte;
}

function formatarCnpjRtd(valor) {
    const numeros = String(valor || '').replace(/\D/g, '');
    if (numeros.length !== 14) return '';
    return `${numeros.slice(0,2)}.${numeros.slice(2,5)}.${numeros.slice(5,8)}/${numeros.slice(8,12)}-${numeros.slice(12)}`;
}

async function enviarNotificacaoRtd(evento) {
    evento.preventDefault();
    const form = evento.currentTarget;
    if (extracaoRtdEmCurso || !form.reportValidity() || envioRtdEmCurso || filaRtdFinalizada) return;
    const arquivo = document.getElementById('rtd-arquivo-notificacao').files?.[0];
    const status = document.getElementById('rtd-envio-status');
    const pdfValido = arquivoItem => arquivoItem && arquivoItem.size <= LIMITE_PDF_RTD
        && arquivoItem.name.toLocaleLowerCase('pt-BR').endsWith('.pdf')
        && (!arquivoItem.type || arquivoItem.type === 'application/pdf');
    if (!pdfValido(arquivo)) {
        status.textContent = 'Selecione o PDF Documentos RTD.pdf, com até 25 MB.';
        return;
    }
    if (arquivo.name.toLocaleLowerCase('pt-BR') !== 'documentos rtd.pdf') {
        status.textContent = 'Selecione o arquivo chamado exatamente “Documentos RTD.pdf” da pasta deste IN.';
        return;
    }
    if (!uploadRtdAtual || uploadRtdAtual.arquivo !== arquivo) {
        status.textContent = 'Aguarde o envio seguro do PDF terminar ou selecione-o novamente.';
        return;
    }
    const cartorioId = Number(document.getElementById('rtd-destino-cartorio').value);
    if (!cartorioId) {
        status.textContent = 'Pesquise e selecione o cartório de destino antes de enviar.';
        return;
    }
    const credor = document.getElementById('rtd-credor-notificacao').value.trim();
    const cnpjCredor = formatarCnpjRtd(document.getElementById('rtd-credor-cnpj').value);
    if (!credor || !cnpjCredor) {
        status.textContent = 'Informe o nome e o CNPJ do credor conforme os documentos do processo.';
        return;
    }
    const observacoes = document.getElementById('rtd-informacoes-adicionais').value.trim();
    const pedido = {
        Remetente:lerParteRtd(document.querySelector('[data-parte="remetente"]'), 'remetente'),
        CartorioId:cartorioId,
        CidadeDestino:document.getElementById('rtd-destino-cidade').value.trim(),
        UFDestino:document.getElementById('rtd-destino-uf').value.trim().toUpperCase(),
        InformacoesAdicionais:`Recebido em nome de: ${credor}, inscrita no CNPJ: ${cnpjCredor}.${observacoes ? ` ${observacoes}` : ''}`,
        EntregueSomenteAoDestinatario:document.getElementById('rtd-entrega-destinatario').checked,
        Notificados:[...document.querySelectorAll('[data-rtd-notificado]')].map(bloco => lerParteRtd(bloco, 'destinatario')),
    };
    if (filaRtdSeparada && pedido.Notificados.length !== 1) {
        status.textContent = 'Esta sequência exige exatamente um destinatário e um endereço por pedido.';
        return;
    }
    envioRtdEmCurso = true;
    document.getElementById('btn-confirmar-rtd-notificacao').disabled = true;
    document.getElementById('btn-cancelar-rtd-notificacao').disabled = true;
    document.getElementById('btn-fechar-rtd-notificacao').disabled = true;
    status.textContent = 'Preparando o documento privado e solicitando a notificação à Central. Não feche esta janela.';
    let removerAoFinal = false;
    try {
        status.textContent = 'Envio confirmado na fila do executor. Aguardando a Central. Não confirme outro envio deste destinatário.';
        const dados = {
            intimacao_id:document.getElementById('rtd-envio-intimacao-id').value,
            chave_operacao:document.getElementById('rtd-envio-operacao-id').value,
            pedido,
            preparacao_id:uploadRtdAtual.id,
        };
        const resultado = await enviarRtdLocal(requisicaoAeri, dados);
        if (resultado.estado === 'CRIADO') {
            status.textContent = `Notificação enviada à Central. Protocolo: ${resultado.protocolo}.`;
        } else if (resultado.estado === 'HOMOLOGACAO_OK') {
            status.textContent = `Teste aceito pela Central de homologação. Protocolo: ${resultado.protocolo}. Não entrou na fila de produção.`;
        } else {
            status.textContent = `A Central respondeu, mas o Analisador RGI marcou o resultado para revisão. Protocolo: ${resultado.protocolo || 'não informado'}.`;
            throw new Error(resultado.erro || 'Envio não concluído. Confira o histórico e a Central antes de qualquer nova tentativa.');
        }
        await carregarEnviosRtd(document.getElementById('rtd-envio-intimacao-id').value, true);
        await carregarIntimacoes();
        if (filaRtdSeparada && ['CRIADO', 'HOMOLOGACAO_OK'].includes(resultado.estado)) {
            document.getElementById('rtd-arquivo-notificacao').disabled = true;
            indiceFilaRtdSeparada += 1;
            if (indiceFilaRtdSeparada < filaRtdSeparada.length) {
                document.getElementById('rtd-envio-operacao-id').value = novaChaveOperacaoRtd();
                preencherParRtd(filaRtdSeparada[indiceFilaRtdSeparada]);
                for (const id of ['rtd-confirmar-sem-duplicidade', 'rtd-confirmar-envio']) {
                    document.getElementById(id).checked = false;
                }
                atualizarFilaRtd();
                status.textContent += ` Próximo pedido: ${indiceFilaRtdSeparada + 1} de ${filaRtdSeparada.length}. Revise e confirme de novo; o próximo não será enviado automaticamente.`;
            } else {
                filaRtdFinalizada = true;
                removerAoFinal = true;
                status.textContent += ` Sequência concluída: ${filaRtdSeparada.length} pedidos individuais.`;
            }
        } else if (['CRIADO', 'HOMOLOGACAO_OK'].includes(resultado.estado)) {
            removerAoFinal = true;
        }
        if (removerAoFinal) {
            const upload = uploadRtdAtual;
            document.getElementById('rtd-arquivo-notificacao').value = '';
            await removerUploadRtd(upload);
            envioRtdConcluido = true;
            document.getElementById('btn-nova-notificacao-rtd').hidden = false;
        }
    } catch (erro) {
        status.textContent = erro.message;
        const id = document.getElementById('rtd-envio-intimacao-id').value;
        await carregarEnviosRtd(id, true);
        renderizarIntimacoes();
    } finally {
        envioRtdEmCurso = false;
        document.getElementById('btn-confirmar-rtd-notificacao').disabled = filaRtdFinalizada || envioRtdConcluido || !uploadRtdAtual;
        document.getElementById('btn-cancelar-rtd-notificacao').disabled = false;
        document.getElementById('btn-fechar-rtd-notificacao').disabled = false;
    }
}

function renderizarIntimacoes() {
    document.querySelector('label[for="importar-intimacoes"]').hidden = !(pode('criar_intimacoes') && pode('alterar_intimacoes'));
    document.getElementById('btn-nova-intimacao').hidden = !pode('criar_intimacoes');
    document.getElementById('oficio-consulta-acoes').hidden = !pode('alterar_intimacoes');
    const termo = document.getElementById('busca-intimacao').value.trim();
    const filtradas = intimacoes.filter(item => correspondeBuscaIntimacao(item, termo))
        .filter(item => filtroSituacao === 'TODAS' || (filtroSituacao === 'RTD' ? temNovidadeRtd(item) : filtroSituacao === 'PENDENTES' ? ['vermelho','cinza'].includes(situacaoIntimacao(item).classe) : situacaoIntimacao(item).classe === filtroSituacao))
        .sort((a, b) => ordenarNovidadesRtd(a,b) || situacaoIntimacao(a).ordem - situacaoIntimacao(b).ordem || a.protocolo.localeCompare(b.protocolo));

    const item = intimacoes.find(i=>i.id===intimacaoSelecionadaId);
    document.getElementById('in-painel').hidden = !!item;
    document.getElementById('rotina-central-acao').hidden = !item;
    const feedback = document.getElementById('mesa-feedback');
    feedback.textContent = avisoMesa;
    feedback.hidden = !avisoMesa || abaFicha!=='andamento';
    if (item) {
        renderizarFocoIntimacao(item);
        return;
    }
    intimacaoSelecionadaId = null;
    ultimoHtmlFicha = '';
    document.getElementById('rotina-foco').replaceChildren();
    renderizarAgendaIntimacoes();
    const gestao = document.getElementById('in-operacoes');
    if (gestao) {
        gestao.hidden = exibindoLixeira;
        const opcoes = '<option value="">Outras ações de um IN…</option>' + filtradas.map(i=>`<option value="${escaparHtml(i.id)}">${escaparHtml(i.protocolo)}</option>`).join('');
        if (gestao.innerHTML !== opcoes) gestao.innerHTML = opcoes;
    }
    mostrarEsteira(filtradas, exibindoLixeira, abrirFicha, !!termo || filtroSituacao !== 'TODAS');
    atualizarListaOs();
}

export async function carregarIntimacoes(opcoes = {}) {
    const lixeiraSolicitada = exibindoLixeira;
    iniciarConsultaOficio(renderizarIntimacoes, () => pode('alterar_intimacoes'));
    void carregarConsultaOficio();
    try {
        const recebidas = await requisicaoAeri(
            `/api/intimacoes${exibindoLixeira ? '?lixeira=true' : ''}`,
            {background:Boolean(opcoes.background)},
        );
        if (lixeiraSolicitada !== exibindoLixeira) return;
        const atuaisPorId = new Map(intimacoes.map(item => [item.id, item]));
        intimacoes = recebidas.map(recebida => {
            const atual = atuaisPorId.get(recebida.id);
            // A atualização automática roda a cada 30s (INTERVALO_ATUALIZACAO_MS
            // em app.js) e pode buscar a intimação um instante antes de uma
            // criação/edição/conferência ter comitado no banco. Sem essa
            // checagem, essa resposta desatualizada sobrescrevia silenciosamente
            // a mudança recém-feita, fazendo o item "voltar" na tela (mesma
            // causa do bug em custas.js).
            if (atual && new Date(atual.atualizadoEm) > new Date(recebida.atualizadoEm)) return atual;
            return recebida;
        });
    } catch (falha) {
        console.error(falha);
        // Mantém a última lista conhecida em vez de zerar: uma falha
        // passageira do polling não deve apagar tudo que já estava na tela.
    }
    renderizarIntimacoes();
}

export function limparIntimacoes() {
    limparEsteira();
    ordensPorIN.clear();
    consultaLista = null;
    proximaConsulta = 0;
    document.getElementById('in-operacoes')?.replaceChildren();
    limparMontagem?.();
    limparConsultaOficio();
    intimacoes = [];
    rascunhosConferencia.clear();
    origemFicha = null;
    historicosOperacionais.clear();
    enviosRtdPorIntimacao.clear();
    exibindoLixeira = false;
    filtroSituacao = 'TODAS';
    document.getElementById('busca-intimacao').value = '';
    const filtro = document.getElementById('filtro-situacao-intimacao');
    if (filtro) filtro.value = 'TODAS';
    avisoMesa = '';
    intimacaoSelecionadaId = null;
    renderizarIntimacoes();
}

let edicaoIntimacaoAtualizadoEm = null;

function atualizarCamposFaseIntimacao() {
    const secao = document.getElementById('intimacao-campos-fase-inicial');
    const fase = document.getElementById('intimacao-fase')?.value;
    if (secao) secao.hidden = fase !== 'INTIMACAO';
}

function abrirFormularioIntimacao() {
    if (!pode('criar_intimacoes')) return;
    edicaoIntimacaoAtualizadoEm = null;
    document.getElementById('form-intimacao').reset();
    document.getElementById('intimacao-id').value = '';
    document.getElementById('titulo-form-intimacao').textContent = 'Nova intimação';
    document.getElementById('intimacao-andamento').value = hojeLocal();
    document.getElementById('intimacao-fase').value = 'INTIMACAO';
    atualizarCamposFaseIntimacao();
    document.getElementById('intimacao-valor-pago').value = '530.07';
    document.getElementById('intimacao-valor-usado').value = '0.00';
    atualizarSaldoFormulario();
    document.getElementById('modal-intimacao').classList.add('aberta');
    document.getElementById('intimacao-protocolo').focus();
}

function fecharFormularioIntimacao() {
    document.getElementById('modal-intimacao').classList.remove('aberta');
}

function atualizarSaldoFormulario() {
    const pago = Number(document.getElementById('intimacao-valor-pago').value || 0);
    const usado = Number(document.getElementById('intimacao-valor-usado').value || 0);
    document.getElementById('intimacao-saldo-os').value = formatarMoeda(pago - usado);
}

async function salvarIntimacao(evento) {
    evento.preventDefault();
    const botaoSalvar = evento.submitter;
    const id = document.getElementById('intimacao-id').value;
    const protocolo = document.getElementById('intimacao-protocolo').value.trim().toUpperCase();
    if (intimacoes.some(item => item.protocolo === protocolo && item.id !== id)) {
        return alert('Este protocolo já está cadastrado.');
    }
    const item = {
        protocolo,
        credor: document.getElementById('intimacao-credor').value.trim(),
        devedor: document.getElementById('intimacao-devedor').value.trim(),
        nomeAndamento: document.getElementById('intimacao-nome-andamento').value.trim(),
        ultimoAndamento: document.getElementById('intimacao-andamento').value,
        fase: document.getElementById('intimacao-fase').value,
        protocoloRtd: document.getElementById('intimacao-protocolo-rtd').value.trim(),
        numeroOsTri7: document.getElementById('intimacao-os-tri7').value.trim(),
        protocoloTri7: document.getElementById('intimacao-protocolo-tri7').value.trim(),
        certidaoDecursoPrazo: document.getElementById('intimacao-certidao-decurso').value.trim(),
        dataIntimacao: document.getElementById('intimacao-data-intimacao').value,
        dataCertificacao: document.getElementById('intimacao-data-certificacao').value,
        valorPagoOnr: document.getElementById('intimacao-valor-pago').value,
        valorUsado: document.getElementById('intimacao-valor-usado').value,
        atualizadoEm: edicaoIntimacaoAtualizadoEm,
    };
    try {
        botaoSalvar.disabled = true;
        botaoSalvar.textContent = 'Salvando...';
        const salvo = await requisicaoAeri(id ? `/api/intimacoes/${id}` : '/api/intimacoes', {
            method: id ? 'PUT' : 'POST',
            headers: {'Content-Type':'application/json'},
            body: JSON.stringify(item),
        });
        const indice = intimacoes.findIndex(atual => atual.id === salvo.id);
        if (indice >= 0) intimacoes[indice] = salvo;
        else intimacoes.push(salvo);
        fecharFormularioIntimacao();
        ordensPorIN.delete(salvo.id);
        if (salvo.protocoloTri7) {
            abrirFicha(salvo.id, document.getElementById('busca-intimacao'));
        } else renderizarIntimacoes();
    } catch (falha) {
        if (falha.message.includes('alterada por outra pessoa')) {
            fecharFormularioIntimacao();
            alert(falha.message);
            carregarIntimacoes();
            return;
        }
        alert(falha.message);
    } finally {
        botaoSalvar.disabled = false;
        botaoSalvar.textContent = 'Salvar intimação';
    }
}

function editarIntimacao(id) {
    if (!pode('alterar_intimacoes')) return;
    const item = intimacoes.find(atual => atual.id === id);
    if (!item) return;
    edicaoIntimacaoAtualizadoEm = item.atualizadoEm;
    document.getElementById('intimacao-id').value = item.id;
    document.getElementById('intimacao-protocolo').value = item.protocolo;
    document.getElementById('intimacao-credor').value = item.credor;
    document.getElementById('intimacao-devedor').value = item.devedor;
    document.getElementById('intimacao-nome-andamento').value = item.nomeAndamento || 'Não informado';
    document.getElementById('intimacao-andamento').value = item.ultimoAndamento;
    document.getElementById('intimacao-fase').value = item.fase || 'INTIMACAO';
    atualizarCamposFaseIntimacao();
    document.getElementById('intimacao-protocolo-rtd').value = item.protocoloRtd || '';
    document.getElementById('intimacao-os-tri7').value = item.numeroOsTri7 || '';
    document.getElementById('intimacao-protocolo-tri7').value = item.protocoloTri7 || '';
    document.getElementById('intimacao-certidao-decurso').value = item.certidaoDecursoPrazo || '';
    document.getElementById('intimacao-data-intimacao').value = item.dataIntimacao || '';
    document.getElementById('intimacao-data-certificacao').value = item.dataCertificacao || '';
    document.getElementById('intimacao-valor-pago').value = Number(item.valorPagoOnr ?? 530.07).toFixed(2);
    document.getElementById('intimacao-valor-usado').value = Number(item.valorUsado ?? 0).toFixed(2);
    atualizarSaldoFormulario();
    document.getElementById('titulo-form-intimacao').textContent = 'Editar intimação';
    document.getElementById('modal-intimacao').classList.add('aberta');
}

function fecharCheckIntimacao() {
    document.getElementById('modal-check-intimacao').classList.remove('aberta');
    document.getElementById('form-check-andamento').hidden = true;
    document.getElementById('check-intimacao-escolha').hidden = false;
    document.getElementById('form-check-andamento').reset();
    intimacaoCheckId = null;
}

function abrirCheckIntimacao(id) {
    if (!pode('conferir_intimacoes')) return;
    const item = intimacoes.find(atual => atual.id === id);
    if (!item || intimacoesPendentes.has(id)) return;
    intimacaoCheckId = id;
    document.getElementById('check-intimacao-protocolo').textContent = `${item.protocolo} — andamento atual: ${item.nomeAndamento || 'Não informado'}`;
    document.getElementById('check-intimacao-escolha').hidden = false;
    document.getElementById('form-check-andamento').hidden = true;
    document.getElementById('modal-check-intimacao').classList.add('aberta');
}

function escolherNovoAndamento() {
    document.getElementById('check-intimacao-escolha').hidden = true;
    document.getElementById('form-check-andamento').hidden = false;
    document.getElementById('check-novo-andamento').focus();
}

async function conferirIntimacao(id, novoAndamento = null, dataAndamento = null) {
    const indice = intimacoes.findIndex(item => item.id === id);
    if (indice < 0 || intimacoesPendentes.has(id)) return;
    const anterior = {...intimacoes[indice], historico:[...(intimacoes[indice].historico || [])]};
    const faseNova = novoAndamento ? fasePorAndamento(novoAndamento, anterior.fase) : anterior.fase;
    if (faseNova !== anterior.fase && !confirm(
        `O andamento "${novoAndamento}" moverá o protocolo de ${anterior.fase} para ${faseNova}. Confirmar?`,
    )) return;
    const hoje = hojeLocal();
    intimacoesPendentes.add(id);
    intimacoes[indice] = {
        ...anterior,
        ultimaConferencia: hoje,
        historico: [...new Set([...(anterior.historico || []), hoje])],
        ...(novoAndamento ? {
            nomeAndamento: novoAndamento,
            ultimoAndamento: dataAndamento || hoje,
            fase: fasePorAndamento(novoAndamento, anterior.fase),
        } : {}),
    };
    fecharCheckIntimacao();
    renderizarIntimacoes();
    try {
        const opcoes = {method:'POST'};
        if (novoAndamento) {
            opcoes.headers = {'Content-Type':'application/json'};
            opcoes.body = JSON.stringify({nomeAndamento: novoAndamento, ...(dataAndamento ? {dataAndamento} : {})});
        }
        const salvo = await requisicaoAeri(`/api/intimacoes/${id}/conferir`, opcoes);
        const indiceAtual = intimacoes.findIndex(item => item.id === id);
        if (indiceAtual >= 0) intimacoes[indiceAtual] = salvo;
        historicosOperacionais.delete(id);
        rascunhosConferencia.delete(id);
        if (id === intimacaoSelecionadaId) avisoMesa = `${salvo.protocolo}: ${novoAndamento ? 'novo andamento salvo e conferência registrada.' : 'conferência registrada sem alteração do andamento.'}`;
    } catch (falha) {
        const indiceAtual = intimacoes.findIndex(item => item.id === id);
        if (indiceAtual >= 0) intimacoes[indiceAtual] = anterior;
        alert(falha.message);
    } finally {
        intimacoesPendentes.delete(id);
        renderizarIntimacoes();
    }
}

async function excluirIntimacao(id) {
    if (!confirm('Mover esta intimação para a lixeira? Ela poderá ser restaurada.')) return;
    try {
        await requisicaoAeri(`/api/intimacoes/${id}`, {method:'DELETE'});
        intimacoes = intimacoes.filter(item => item.id !== id);
        renderizarIntimacoes();
    } catch (falha) {
        alert(falha.message);
    }
}

function fecharExclusaoRtd() {
    const modal = document.getElementById('modal-rtd-exclusao');
    if (!modal) return;
    modal.classList.remove('aberta');
    modal.hidden = true;
    document.getElementById('form-rtd-exclusao')?.reset();
    document.getElementById('rtd-exclusao-status').textContent = '';
    exclusaoRtdIntimacaoId = null;
}

function abrirExclusaoRtd(id) {
    if (!somenteAdm()) return;
    const item = intimacoes.find(registro => registro.id === id);
    if (!item || item.fase !== 'INTIMACAO') return;
    exclusaoRtdIntimacaoId = id;
    document.getElementById('rtd-exclusao-intimacao-id').value = id;
    document.getElementById('rtd-exclusao-protocolo').textContent = `IN selecionado: ${item.protocolo}`;
    document.getElementById('rtd-exclusao-confirmacao').placeholder = item.protocolo;
    document.getElementById('rtd-exclusao-senha').value = '';
    document.getElementById('rtd-exclusao-status').textContent = '';
    const modal = document.getElementById('modal-rtd-exclusao');
    modal.hidden = false;
    modal.classList.add('aberta');
    document.getElementById('rtd-exclusao-confirmacao').focus();
}

async function confirmarExclusaoRtd(evento) {
    evento.preventDefault();
    if (!somenteAdm() || !exclusaoRtdIntimacaoId || exclusaoRtdEmCurso) return;
    const item = intimacoes.find(registro => registro.id === exclusaoRtdIntimacaoId);
    const confirmacao = document.getElementById('rtd-exclusao-confirmacao').value.trim().toUpperCase();
    const senha = document.getElementById('rtd-exclusao-senha').value;
    const status = document.getElementById('rtd-exclusao-status');
    const botao = document.getElementById('btn-confirmar-rtd-exclusao');
    if (!item || confirmacao !== item.protocolo.toUpperCase()) {
        status.textContent = 'O número digitado não corresponde ao IN selecionado.';
        document.getElementById('rtd-exclusao-confirmacao').focus();
        return;
    }
    exclusaoRtdEmCurso = true;
    botao.disabled = true;
    status.textContent = 'Validando a senha e removendo os vínculos RTD somente do Analisador RGI…';
    try {
        const resultado = await requisicaoAeri(
            `/api/rtd-intimacoes/intimacao/${encodeURIComponent(item.id)}/excluir-protocolos`,
            {method:'POST', headers:{'Content-Type':'application/json'},
                body:JSON.stringify({senha, confirmacao})},
        );
        enviosRtdPorIntimacao.delete(item.id);
        fecharExclusaoRtd();
        await carregarIntimacoes();
        const removidos = Number(resultado.pedidos_rtd || 0) + Number(resultado.envios_com_protocolo || 0);
        alert(resultado.jaEstavaLimpo
            ? `O IN ${item.protocolo} já estava sem protocolos RTD no Analisador RGI. A verificação foi registrada.`
            : `Concluído: ${removidos} registro(s) RTD removido(s) do Analisador RGI para o ${item.protocolo}. A ação foi registrada; tentativas sem protocolo foram preservadas.`);
    } catch (erro) {
        status.textContent = erro.message;
        if (erro.status === 401) {
            document.getElementById('rtd-exclusao-senha').value = '';
            document.getElementById('rtd-exclusao-senha').focus();
        }
    } finally {
        exclusaoRtdEmCurso = false;
        botao.disabled = false;
    }
}

async function abrirPastaIntimacao(protocolo) {
    // O caminho de rede é resolvido pelo aplicativo local. Ele não fica
    // exposto nem codificado no JavaScript servido aos navegadores.
    window.location.href = `aeri-intimacao://abrir/${encodeURIComponent(protocolo)}`;
}

async function restaurarIntimacao(id) {
    try {
        await requisicaoAeri(`/api/intimacoes/${id}/restaurar`, {method:'POST'});
        intimacoes = intimacoes.filter(item => item.id !== id);
        renderizarIntimacoes();
    } catch (falha) { alert(falha.message); }
}

async function novoLancamentoFinanceiro(id) {
    const tipo = prompt('Tipo do lançamento: CREDITO, REPASSE ou ESTORNO', 'REPASSE');
    if (!tipo) return;
    const valor = prompt('Valor do lançamento (ex.: 139,93):', '0,00');
    if (!valor) return;
    const descricao = prompt('Descrição do lançamento:', '') || '';
    try {
        await requisicaoAeri(`/api/intimacoes/${id}/financeiro`, {
            method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({tipo:tipo.toUpperCase(), valor:valor.replace(',', '.'), descricao}),
        });
        await carregarIntimacoes();
    } catch (erro) { alert(erro.message); }
}

async function atualizarChecklist(id) {
    const item = intimacoes.find(atual => atual.id === id);
    const atual = item?.checklistDesistencia || {};
    const signatario = prompt('Nome do signatário validado no ITI:', atual.signatario || '');
    if (signatario === null) return;
    const dados = {
        pedidoLocalizado: confirm('O Pedido de Desistência foi localizado?'),
        documentosConferidos: confirm('Todos os documentos foram conferidos?'),
        signatario,
        notaGerada: confirm('A nota em DOCX já foi gerada?'),
    };
    try {
        await requisicaoAeri(`/api/intimacoes/${id}/checklist-desistencia`, {
            method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(dados),
        });
        await carregarIntimacoes();
    } catch (erro) { alert(erro.message); }
}

function gerarNotaDesistencia(protocolo) {
    const confirmado = confirm(
        `O Analisador RGI analisará os PDFs da pasta ${protocolo} e o "Pedido de Desistência" em "Recebido para Intimacao". O DOCX será aberto para conferir obrigatoriamente o signatário no ITI. Continuar?`,
    );
    if (!confirmado) return;
    window.location.href = `aeri-intimacao://gerar-desistencia/${encodeURIComponent(protocolo)}`;
}

function normalizarCabecalho(valor) {
    return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function lerLinhaCsv(linha, separador) {
    const valores = [];
    let atual = '';
    let aspas = false;
    for (let i = 0; i < linha.length; i++) {
        const caractere = linha[i];
        if (caractere === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
        else if (caractere === '"') aspas = !aspas;
        else if (caractere === separador && !aspas) { valores.push(atual.trim()); atual = ''; }
        else atual += caractere;
    }
    valores.push(atual.trim());
    return valores;
}

function converterDataImportada(valor) {
    const texto = String(valor || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;
    const partes = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return partes ? `${partes[3]}-${partes[2].padStart(2,'0')}-${partes[1].padStart(2,'0')}` : '';
}

function importarIntimacoesCsv(evento) {
    if (!(pode('criar_intimacoes') && pode('alterar_intimacoes'))) return;
    const input = evento.target;
    const arquivo = input.files?.[0];
    if (!arquivo) return;
    const leitor = new FileReader();
    leitor.onload = async () => {
        const texto = String(leitor.result || '').replace(/^\uFEFF/, '');
        const linhas = texto.split(/\r?\n/).filter(linha => linha.trim());
        if (linhas.length < 2) return alert('O CSV não possui registros.');
        const separador = (linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',';
        const cabecalhos = lerLinhaCsv(linhas[0], separador).map(normalizarCabecalho);
        const indice = nome => cabecalhos.findIndex(cabecalho => cabecalho.includes(nome));
        const ip = indice('protocolo');
        const ic = indice('credor') >= 0 ? indice('credor') : indice('solicitante');
        const id = indice('devedor');
        const ina = indice('nome do andamento') >= 0 ? indice('nome do andamento')
            : (indice('nome andamento') >= 0 ? indice('nome andamento') : indice('status'));
        const ia = indice('data do ultimo andamento') >= 0 ? indice('data do ultimo andamento')
            : (indice('ultimo andamento') >= 0 ? indice('ultimo andamento') : indice('data status'));
        if ([ip,ic,ia].some(i => i < 0)) return alert('Use as colunas: Protocolo, Credor/Solicitante e Data do Último Andamento/Data Status.');
        let importados = 0, atualizados = 0, ignorados = 0;
        const registros = new Map();
        linhas.slice(1).forEach(linha => {
            const colunas = lerLinhaCsv(linha, separador);
            const protocolo = (colunas[ip] || '').trim().toUpperCase();
            const nomeAndamento = ina >= 0 ? (colunas[ina] || '').trim() : 'Não informado';
            if (normalizarCabecalho(nomeAndamento) === 'desistencia concluida') { ignorados++; return; }
            if (!/^IN\d{8}C$/.test(protocolo)) { ignorados++; return; }
            const existente = intimacoes.find(item => item.protocolo === protocolo);
            const item = {
                protocolo,
                credor:(colunas[ic] || '').trim(),
                devedor:id >= 0 ? (colunas[id] || '').trim() : (existente?.devedor || 'Não informado no relatório'),
                nomeAndamento: nomeAndamento || 'Não informado',
                ultimoAndamento:converterDataImportada(colunas[ia]),
                fase: existente?.fase || fasePorAndamento(nomeAndamento),
                protocoloRtd: existente?.protocoloRtd || '',
                numeroOsTri7: existente?.numeroOsTri7 || '',
                protocoloTri7: existente?.protocoloTri7 || '',
                certidaoDecursoPrazo: existente?.certidaoDecursoPrazo || '',
                dataIntimacao: existente?.dataIntimacao || '',
                dataCertificacao: existente?.dataCertificacao || '',
                valorPagoOnr: existente?.valorPagoOnr ?? 530.07,
                valorUsado: existente?.valorUsado ?? 0,
            };
            if (item.credor && item.devedor && item.ultimoAndamento) registros.set(protocolo, {item, existente});
            else ignorados++;
        });
        for (const {item, existente} of registros.values()) {
            try {
                const salvo = await requisicaoAeri(existente ? `/api/intimacoes/${existente.id}` : '/api/intimacoes', {
                    method: existente ? 'PUT' : 'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(item),
                });
                if (existente) {
                    intimacoes[intimacoes.findIndex(atual => atual.id === existente.id)] = salvo;
                    atualizados++;
                } else {
                    intimacoes.push(salvo);
                    importados++;
                }
            } catch (falha) {
                console.warn(item.protocolo, falha.message);
                ignorados++;
            }
        }
        renderizarIntimacoes();
        input.value = '';
        alert(`${importados} novas, ${atualizados} atualizadas e ${ignorados} ignoradas.`);
    };
    leitor.readAsText(arquivo, 'UTF-8');
}

function exportarIntimacoesCsv() {
    const cabecalho = 'Protocolo ONR;Protocolo RTD;N.º OS Tri7;Saldo na OS;Protocolo Tri7;Certidão de Decurso de Prazo;Credor;Devedor;Fase;Último Andamento;Data do Último Andamento;Data da Intimação;Dias Úteis Certificação;Valor pago pelo Cliente na ONR;Valor Usado;Última Conferência';
    const linhas = intimacoes.map(item => [
        item.protocolo, item.fase === 'INTIMACAO' ? item.protocoloRtd || '' : '', item.numeroOsTri7 || '', item.saldoOs ?? '',
        item.protocoloTri7 || '', item.certidaoDecursoPrazo || '', item.credor, item.devedor,
        item.fase || '', item.nomeAndamento || 'Não informado', item.ultimoAndamento,
        item.dataIntimacao || '', item.dataCertificacao || '', item.valorPagoOnr ?? '',
        item.valorUsado ?? '', item.ultimaConferencia || '',
    ]
        .map(valor => `"${String(valor).replace(/"/g,'""')}"`).join(';'));
    baixarArquivo('\uFEFF' + [cabecalho,...linhas].join('\n'), 'text/csv;charset=utf-8', `intimacoes-analisador-rgi-${hojeLocal()}.csv`);
}

async function tratarAcaoTabela(evento) {
    const botao = evento.target.closest('button[data-acao]');
    if (!botao) return;
    if (botao.dataset.acao === 'rtd-lido') {
        botao.disabled = true;
        try {
            await requisicaoAeri(`/api/rtd-intimacoes/${botao.dataset.rtd}/lido`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({versao:Number(botao.dataset.versao)})});
            await carregarIntimacoes();
        } catch (erro) { alert(erro.message); }
        finally { botao.disabled = false; }
        return;
    }
    if (botao.dataset.acao === 'rtd-documentos') {
        const protocolo = botao.dataset.rtd;
        botao.disabled = true;
        await carregarDocumentosRtd(protocolo);
        renderizarIntimacoes();
        return;
    }
    if (botao.dataset.acao === 'abrir-pasta') abrirPastaIntimacao(botao.dataset.protocolo);
    if (botao.dataset.acao === 'gerar-desistencia') gerarNotaDesistencia(botao.dataset.protocolo);
    if (botao.dataset.acao === 'novo-envio-rtd') abrirEnvioRtd(botao.dataset.id);
    if (botao.dataset.acao === 'excluir-protocolos-rtd') abrirExclusaoRtd(botao.dataset.id);
    if (botao.dataset.acao === 'preparar-documentos-intimacao') {
        const item = intimacoes.find(registro => registro.id === botao.dataset.id);
        if (item && pode('alterar_intimacoes')) abrirDocumentosIntimacao(item);
    }
    if (botao.dataset.acao === 'conferir') abrirCheckIntimacao(botao.dataset.id);
    if (botao.dataset.acao === 'editar') editarIntimacao(botao.dataset.id);
    if (botao.dataset.acao === 'excluir') excluirIntimacao(botao.dataset.id);
    if (botao.dataset.acao === 'restaurar') restaurarIntimacao(botao.dataset.id);
    if (botao.dataset.acao === 'financeiro') novoLancamentoFinanceiro(botao.dataset.id);
    if (botao.dataset.acao === 'checklist') atualizarChecklist(botao.dataset.id);
}

export function iniciarIntimacoes() {
    setInterval(atualizarListaOs, 5000);
    document.getElementById('in-painel').addEventListener('click', () => queueMicrotask(atualizarListaOs));
    limparMontagem = iniciarMontagem();
    iniciarDocumentosIntimacao((id, pares, credor) => abrirEnvioRtd(id, pares, credor));
    if (!document.getElementById('rtd-estilos')) {
        const css = document.createElement('link');
        css.id = 'rtd-estilos'; css.rel = 'stylesheet';
        css.href = '/static/css/rtd_intimacoes.css?v=20261022-modais-claros-v1';
        // O legado RTD vem antes dos temas, sem mudar a prioridade das telas.
        document.head.insertBefore(css, document.getElementById('sync-theme'));
    }
    const atalhos = document.querySelectorAll('[data-in-painel]');
    atalhos.forEach(botao => botao.addEventListener('click', () => {
        const abrir = botao.getAttribute('aria-expanded') !== 'true';
        atalhos.forEach(atalho => {
            const ativo = abrir && atalho === botao;
            atalho.setAttribute('aria-expanded', String(ativo));
            document.getElementById(atalho.getAttribute('aria-controls')).hidden = !ativo;
        });
    }));
    window.addEventListener('aeri:abrir-alerta', async evento => {
        if (evento.detail.modulo !== 'rotina') return;
        intimacaoSelecionadaId = null;
        filtroSituacao = 'PENDENTES';
        if (exibindoLixeira) intimacoes = [];
        exibindoLixeira = false;
        const voltar = document.querySelector('[data-lixeira-intimacoes]');
        if (voltar) voltar.textContent = 'Lixeira';
        document.getElementById('filtro-situacao-intimacao').value='PENDENTES';
        await carregarIntimacoes();
    });
    const busca = document.getElementById('busca-intimacao');
    const seletor = document.createElement('select');
    seletor.id = 'filtro-situacao-intimacao';
    seletor.innerHTML = '<option value="TODAS">Todas as situações</option><option value="RTD">Novidades do RTD</option><option value="PENDENTES">Pendentes / atrasadas / sem atividade</option><option value="verde">Conferidas hoje</option><option value="amarelo">Vencem hoje</option><option value="vermelho">Atrasadas</option><option value="cinza">Sem atividade</option>';
    seletor.setAttribute('aria-label','Filtrar por situação');
    seletor.addEventListener('change', () => { filtroSituacao = seletor.value; renderizarIntimacoes(); });
    const menu = document.getElementById('in-acoes');
    const extras = document.createElement('select');
    extras.id = 'in-operacoes';
    extras.setAttribute('aria-label','Outras ações de um IN');
    menu.querySelector('.in-menu').append(seletor,extras);
    extras.addEventListener('change', () => {
        if (!extras.value) return;
        const id = extras.value;
        extras.value = '';
        menu.open = false;
        abrirFicha(id,menu.querySelector('summary'));
        trocarAba('andamento');
    });
    menu.addEventListener('click', e=>{ if(e.target.closest('button,label')) menu.open=false; });
    document.addEventListener('click', e=>{ if(!menu.contains(e.target)) menu.open=false; });
    document.addEventListener('keydown', e=>{
        if (e.key==='Escape') menu.open=false;
        if (e.key==='/' && !e.ctrlKey && !e.altKey && !e.metaKey && busca.getClientRects().length &&
            !e.target.closest('input, textarea, select, [contenteditable], [role="dialog"]')) {
            e.preventDefault();
            busca.focus();
        }
    });
    if (cargoAdministrativo()) {
        const lixeira = document.createElement('button');
        lixeira.type = 'button'; lixeira.className = 'btn'; lixeira.textContent = 'Lixeira';
        lixeira.dataset.lixeiraIntimacoes = '';
        lixeira.addEventListener('click', async () => {
            exibindoLixeira = !exibindoLixeira;
            intimacoes = [];
            filtroSituacao = seletor.value = 'TODAS';
            busca.value = '';
            renderizarIntimacoes();
            lixeira.textContent = exibindoLixeira ? 'Voltar às intimações' : 'Lixeira';
            await carregarIntimacoes();
        });
        menu.before(lixeira);
    }
    document.getElementById('busca-intimacao').addEventListener('input', renderizarIntimacoes);
    document.getElementById('btn-nova-intimacao').addEventListener('click', abrirFormularioIntimacao);
    document.getElementById('btn-fechar-intimacao').addEventListener('click', fecharFormularioIntimacao);
    document.getElementById('btn-cancelar-intimacao').addEventListener('click', fecharFormularioIntimacao);
    document.getElementById('modal-intimacao').addEventListener('click', evento => {
        if (evento.target.id === 'modal-intimacao') fecharFormularioIntimacao();
    });
    document.getElementById('btn-fechar-check-intimacao').addEventListener('click', fecharCheckIntimacao);
    document.getElementById('modal-check-intimacao').addEventListener('click', evento => {
        if (evento.target.id === 'modal-check-intimacao') fecharCheckIntimacao();
    });
    document.getElementById('btn-check-sem-andamento').addEventListener('click', () => {
        if (intimacaoCheckId) conferirIntimacao(intimacaoCheckId);
    });
    document.getElementById('btn-check-com-andamento').addEventListener('click', escolherNovoAndamento);
    document.getElementById('btn-voltar-check').addEventListener('click', () => {
        document.getElementById('form-check-andamento').hidden = true;
        document.getElementById('check-intimacao-escolha').hidden = false;
    });
    document.getElementById('form-check-andamento').addEventListener('submit', evento => {
        evento.preventDefault();
        const novoAndamento = document.getElementById('check-novo-andamento').value.trim();
        if (intimacaoCheckId && novoAndamento) conferirIntimacao(intimacaoCheckId, novoAndamento);
    });
    document.getElementById('intimacao-protocolo').addEventListener('input', evento => {
        evento.target.value = evento.target.value.toUpperCase();
    });
    document.getElementById('form-intimacao').addEventListener('submit', salvarIntimacao);
    document.getElementById('intimacao-fase').addEventListener('change', atualizarCamposFaseIntimacao);
    document.getElementById('intimacao-valor-pago').addEventListener('input', atualizarSaldoFormulario);
    document.getElementById('intimacao-valor-usado').addEventListener('input', atualizarSaldoFormulario);
    document.getElementById('intimacao-protocolo-rtd').addEventListener('input', evento => {
        evento.target.value = evento.target.value.replace(/\D/g, '').slice(0, 17);
    });
    const centralMesa = document.getElementById('rotina-central-acao');
    centralMesa.addEventListener('click', evento => {
        const botao = evento.target.closest('button');
        if (!botao) return;
        if (botao.hasAttribute('data-fechar-ficha')) return fecharFicha();
        if (botao.dataset.verRtd) {
            trocarAba('documentos');
            const documentos = [...centralMesa.querySelectorAll('[data-acao="rtd-documentos"]')];
            const alvo = documentos.find(b=>b.dataset.rtd===botao.dataset.verRtd);
            alvo?.closest('.rtd-pedido')?.scrollIntoView({block:'start'});
            alvo?.focus({preventScroll:true});
            return;
        }
        if (botao.dataset.abaIn) return trocarAba(botao.dataset.abaIn);
        return tratarAcaoTabela(evento);
    });
    centralMesa.addEventListener('keydown', evento => {
        if (evento.key==='Escape') return fecharFicha();
        if (!evento.target.matches('[data-aba-in]')) return;
        const abas = Object.keys(abasFicha);
        const indice = abas.indexOf(abaFicha);
        const destinos = {ArrowLeft:indice-1,ArrowRight:indice+1,Home:0,End:abas.length-1};
        if (Object.hasOwn(destinos,evento.key)) {
            evento.preventDefault();
            trocarAba(abas[(destinos[evento.key]+abas.length)%abas.length]);
        }
    });
    centralMesa.addEventListener('input', evento => {
        const formulario = evento.target.closest('[data-mesa-conferencia]');
        if (!formulario || evento.target.type === 'radio') return;
        const dados = new FormData(formulario);
        rascunhosConferencia.set(formulario.dataset.id, {
            modo:dados.get('tipoConferencia') || '',
            nome:dados.get('novoAndamento') || '',
            data:dados.get('dataAndamento') || hojeLocal(),
        });
    });
    centralMesa.addEventListener('change', evento => {
        if (!evento.target.matches('[data-mesa-modo]')) return;
        const formulario = evento.target.closest('[data-mesa-conferencia]');
        const anterior = rascunhosConferencia.get(formulario.dataset.id) || {nome:'', data:hojeLocal()};
        rascunhosConferencia.set(formulario.dataset.id, {...anterior, modo:evento.target.value});
        renderizarFocoIntimacao(intimacoes.find(item => item.id === formulario.dataset.id));
    });
    centralMesa.addEventListener('submit', async evento => {
        const formulario = evento.target.closest('[data-mesa-conferencia]');
        if (!formulario) return;
        evento.preventDefault();
        if (!pode('conferir_intimacoes') || exibindoLixeira || !formulario.reportValidity()) return;
        const id = formulario.dataset.id;
        const dados = new FormData(formulario);
        const modo = dados.get('tipoConferencia');
        const andamento = dados.get('novoAndamento')?.toString().trim();
        if (modo === 'igual') await conferirIntimacao(id);
        else if (modo === 'mudou' && andamento) await conferirIntimacao(id, andamento, dados.get('dataAndamento'));
    });
    document.getElementById('rotina-agenda-dias').addEventListener('click', evento => {
        const protocolo = evento.target.closest('[data-agenda-intimacao]');
        if (!protocolo) return;
        abrirFicha(protocolo.dataset.agendaIntimacao, protocolo);
    });
    document.querySelector('.rotina-agenda-controles').addEventListener('click', evento => {
        const deslocamento = evento.target.closest('[data-agenda-semana]');
        if (deslocamento) deslocamentoSemanaAgenda += Number(deslocamento.dataset.agendaSemana);
        else if (evento.target.closest('[data-agenda-hoje]')) deslocamentoSemanaAgenda = 0;
        else return;
        renderizarAgendaIntimacoes();
    });
    document.getElementById('importar-intimacoes').addEventListener('change', importarIntimacoesCsv);
    document.getElementById('btn-exportar-intimacoes').addEventListener('click', exportarIntimacoesCsv);
    document.getElementById('btn-fechar-rtd-notificacao').addEventListener('click', fecharEnvioRtd);
    document.getElementById('btn-cancelar-rtd-notificacao').addEventListener('click', fecharEnvioRtd);
    document.getElementById('btn-nova-notificacao-rtd').addEventListener('click', prepararProximoEnvioRtd);
    document.getElementById('modal-rtd-notificacao').addEventListener('click', evento => {
        if (evento.target !== evento.currentTarget) return;
        // Um clique/soltura do mouse fora do painel não fecha nem aciona a tela
        // que está atrás do modal. O usuário fecha pelo botão explícito.
        evento.preventDefault();
        evento.stopPropagation();
        if (!envioRtdEmCurso) {
            document.getElementById('rtd-envio-status').textContent =
                'A preparação continua aberta. Use “Fechar por agora” para sair sem perder o progresso.';
        }
    });
    document.getElementById('btn-buscar-cartorios-rtd').addEventListener('click', buscarCartoriosRtd);
    document.getElementById('rtd-arquivo-notificacao').addEventListener('change', () => {
        arquivoRtdPendente = null;
        document.getElementById('btn-repetir-envio-pdf-rtd').hidden = true;
        void extrairDocumentoRtdSelecionado();
    });
    document.getElementById('btn-repetir-envio-pdf-rtd').addEventListener('click', () => {
        if (arquivoRtdPendente) void extrairDocumentoRtdSelecionado(arquivoRtdPendente);
    });
    document.getElementById('btn-adicionar-notificado-rtd').addEventListener('click', novoCampoNotificado);
    document.getElementById('btn-adicionar-endereco-rtd').addEventListener('click', () => novoCampoNotificado({copiarPessoa:true}));
    document.getElementById('btn-abrir-pasta-rtd').addEventListener('click', () => {
        const id = document.getElementById('rtd-envio-intimacao-id').value;
        const item = intimacoes.find(registro => registro.id === id);
        if (item) abrirPastaIntimacao(item.protocolo);
    });
    document.getElementById('rtd-notificados-lista').addEventListener('click', evento => {
        if (evento.target.closest('[data-remover-notificado]')) evento.target.closest('[data-rtd-notificado]')?.remove();
    });
    document.getElementById('modal-rtd-notificacao').addEventListener('input', evento => {
        if (evento.target.matches('#rtd-remetente-documento,#rtd-credor-cnpj,[data-pessoa="CpfCnpj"],[data-endereco="CEP"]')) {
            const limite = evento.target.matches('[data-endereco="CEP"]') ? 8 : 14;
            evento.target.value = evento.target.value.replace(/\D/g, '').slice(0, limite);
        }
        if (evento.target.matches('[data-endereco="UF"],#rtd-destino-uf')) evento.target.value = evento.target.value.toUpperCase();
    });
    document.getElementById('form-rtd-notificacao').addEventListener('submit', enviarNotificacaoRtd);
    document.getElementById('btn-fechar-rtd-exclusao').addEventListener('click', fecharExclusaoRtd);
    document.getElementById('btn-cancelar-rtd-exclusao').addEventListener('click', fecharExclusaoRtd);
    document.getElementById('modal-rtd-exclusao').addEventListener('click', evento => {
        if (evento.target.id === 'modal-rtd-exclusao' && !exclusaoRtdEmCurso) fecharExclusaoRtd();
    });
    document.getElementById('form-rtd-exclusao').addEventListener('submit', confirmarExclusaoRtd);
    document.addEventListener('keydown', evento => {
        if (evento.key === 'Escape' && !exclusaoRtdEmCurso
            && document.getElementById('modal-rtd-exclusao').classList.contains('aberta')) fecharExclusaoRtd();
    });
    renderizarIntimacoes();
}

