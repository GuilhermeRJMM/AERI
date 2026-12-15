import {requisicaoAeri} from './api.js?v=20260902-arquivo-v1';
import {escaparHtml} from './util.js';
import {iniciarConsultaProtocoloNota} from './nota_protocolo.js?v=20261106-protocolo-v1';
import {perfisDoTitulo,pertinenteAoTitulo,numeroDigitado,listaMatriculas} from './nota_regras.js?v=20261110-notas-v1';

const API = '/api/gerador-notas';
let acessoPermitido = false;
let consultaProtocolo = null;
let iniciado = false;
let catalogo = null;
let legislacao = null;
let legislacaoAtual = null;
let base = null;
let apenasSelecionadas = false;
let mostrarTodas = false;
let assinaturaFiltro = '';
let temporizadorArtigos;
let sequenciaArtigos = 0;
let donoEditor = null;
let versaoSessao = 0;
let liberacao = null;
let bloqueioServidor = null;
let temporizadorLiberacao;
let gerandoNota = false;
let pendenciaDoAviso = null;
const selecionadas = new Set();
const valores = new Map();
const $ = id => document.getElementById(`gn-${id}`);

function identificarErro(erro) {
    if (erro instanceof TypeError) return 'Não foi possível conectar ao Analisador RGI. Confira sua conexão e tente novamente. Seus dados permanecem nesta tela.';
    return erro.identificador ? `${erro.message} Código para suporte: ${erro.identificador}.` : erro.message;
}

function estado(tipo, mensagem) {
    const alvo = $('estado');
    alvo.className = `modulo-estado ${tipo || ''}`.trim();
    alvo.querySelector('span:last-child').textContent = mensagem;
    alvo.hidden = !mensagem;
}

function vazio(texto) {
    return `<div class="gerador-notas-vazio">${escaparHtml(texto)}</div>`;
}

function abrirModal(titulo, corpo) {
    $('modal-titulo').textContent = titulo;
    $('modal-corpo').innerHTML = corpo;
    const modal = $('modal');
    modal.hidden = false;
    modal.classList.add('aberta');
}

function fecharModal() {
    const modal = $('modal');
    modal.classList.remove('aberta');
    modal.hidden = true;
}

function montarItens() {
    return [...selecionadas].map(id => {
        const exigencia = catalogo.exigencias.find(item => item.id === id);
        return {
            exigencia: id,
            valores: Object.fromEntries(exigencia.campos.map(campo => [
                campo, Array.isArray(valores.get(`${id}|${campo}`))
                    ? valores.get(`${id}|${campo}`).filter(Boolean) : (valores.get(`${id}|${campo}`) || '').trim(),
            ])),
        };
    });
}

function cargaNota() {
    return {especie: $('especie').value, titulo: $('titulo').value.trim(),
        protocolo: $('protocolo').value.trim(), judicial: $('judicial').checked, itens: montarItens()};
}

function postNota(rota, dados, method = 'POST') {
    return requisicaoAeri(`${API}${rota}`, {
        method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(dados),
    });
}

const rotulosLiberacao = {
    ENVIANDO: 'Solicitando…', PENDENTE: 'Aguardando aprovação',
    APROVADA: 'Aprovação recebida', RECUSADA: 'Liberação recusada',
};
const retornosLiberacao = {
    PENDENTE: 'Pedido enviado à supervisão. Pode manter esta nota aberta.',
    APROVADA: 'A supervisão aprovou este rascunho. O resumo, a nota e o DOCX estão liberados.',
    RECUSADA: 'A supervisão não liberou esta nota. Confira a tratativa antes de prosseguir.',
    EXPIRADA: 'A liberação expirou. Solicite novamente se ainda precisar emitir esta nota.',
};
const chaveRascunho = () => JSON.stringify(cargaNota());

function limparLiberacao() {
    clearTimeout(temporizadorLiberacao);
    liberacao = null;
}

function avisoTratativa() {
    const chave = catalogo && (liberacao || bloqueioServidor) ? chaveRascunho() : null;
    if (liberacao && liberacao.chave !== chave) limparLiberacao();
    if (bloqueioServidor !== chave) bloqueioServidor = null;
    const itens = catalogo?.exigencias.filter(e => selecionadas.has(e.id) && e.resolucao_direta) || [];
    const exige = Boolean(itens.length || bloqueioServidor);
    $('tratativa-aviso').hidden = !exige;
    $('tratativa-texto').textContent = itens.length
        ? `Tente resolver por contato antes de emitir: ${itens.map(e => e.rotulo).join('; ')}. Se a nota ainda for necessária, solicite a liberação.`
        : 'A regra de tratativa mudou. Solicite a liberação para esta nota.';
    const situacao = liberacao?.estado;
    const botao = $('solicitar-liberacao');
    const rotulo = rotulosLiberacao[situacao] || 'Solicitar liberação';
    if (botao.textContent !== rotulo) botao.textContent = rotulo;
    botao.disabled = Boolean(rotulosLiberacao[situacao]);
    const retorno = $('tratativa-retorno');
    const mensagem = liberacao?.mensagem || retornosLiberacao[situacao] || '';
    if (retorno.textContent !== mensagem) retorno.textContent = mensagem;
    retorno.hidden = !mensagem;
    const bloqueado = exige && situacao !== 'APROVADA';
    $('gerar').disabled = gerandoNota || bloqueado;
    atualizarBloqueioPrevia(bloqueado);
    return exige;
}

function agendarConsultaLiberacao(atraso) {
    clearTimeout(temporizadorLiberacao);
    if (!liberacao?.id || !['PENDENTE', 'APROVADA', 'RECUSADA'].includes(liberacao.estado)) return;
    if (document.hidden || $('editor').hidden || !document.getElementById('page-geradornotas').classList.contains('active')) return;
    temporizadorLiberacao = setTimeout(consultarLiberacao, atraso);
}

async function consultarLiberacao() {
    const atual = liberacao;
    if (!atual?.id || atual.consultando) return;
    atual.consultando = true;
    try {
        const resposta = await requisicaoAeri(`${API}/tratativa/solicitacoes/${encodeURIComponent(atual.id)}`, {
            background: true, cache: 'no-store', signal: AbortSignal.timeout(10_000),
        });
        if (liberacao !== atual) return;
        atual.estado = resposta.estado;
        atual.mensagem = '';
    } catch (erro) {
        if (liberacao !== atual) return;
        if ([403, 404].includes(erro.status)) {
            atual.estado = 'ERRO';
            atual.mensagem = 'Não foi possível consultar este pedido. Confira o acesso e solicite novamente.';
        } else {
            // Sem resposta nova, não liberar o download com um estado antigo.
            if (atual.estado === 'APROVADA') atual.estado = 'PENDENTE';
            atual.mensagem = 'Não foi possível atualizar a aprovação agora. Vamos tentar novamente.';
        }
    } finally {
        atual.consultando = false;
        if (liberacao === atual) {
            avisoTratativa();
            agendarConsultaLiberacao(atual.mensagem ? 10_000 : atual.estado === 'PENDENTE' ? 3_000 : 10_000);
        }
    }
}

async function solicitarLiberacao() {
    if (!catalogo || !selecionadas.size || $('solicitar-liberacao').disabled) return;
    const carga = cargaNota();
    const atual = {chave: JSON.stringify(carga), estado: 'ENVIANDO'};
    liberacao = atual;
    avisoTratativa();
    try {
        const r = await postNota('/tratativa/solicitacoes', carga);
        if (liberacao !== atual) return;
        atual.id = r.id;
        atual.estado = r.estado;
        agendarConsultaLiberacao(3_000);
    } catch (erro) {
        if (liberacao !== atual) return;
        atual.estado = 'ERRO';
        atual.mensagem = identificarErro(erro);
    } finally { if (liberacao === atual) avisoTratativa(); }
}

function atualizarResumo() {
    const total = selecionadas.size;
    $('contagem').textContent = total
        ? `${total} pendência${total === 1 ? '' : 's'} selecionada${total === 1 ? '' : 's'}`
        : 'Nenhuma pendência selecionada';
    const pendentes = catalogo.exigencias.filter(item => selecionadas.has(item.id) && !item.revisado).length;
    $('aviso').textContent = pendentes
        ? `${pendentes} item(ns) ainda exige(m) conferência interna da fundamentação.` : '';
    avisoTratativa();
}

function atualizarSelecao() {
    desenharLista();
    desenharCampos();
    atualizarResumo();
    solicitarPrevia();
}

function abrirAvisoDeContato(item) {
    const modal = $('tratativa-modal');
    pendenciaDoAviso = item.id;
    $('tratativa-modal-pendencia').textContent = item.rotulo;
    modal.returnValue = '';
    modal.showModal();
}

function fecharAvisoDeContato() {
    const id = pendenciaDoAviso;
    pendenciaDoAviso = null;
    if (!id || !catalogo) return;
    if ($('tratativa-modal').returnValue === 'continuar') {
        $('campos').querySelector(`[data-gn-item="${CSS.escape(id)}"]`)?.focus({preventScroll: true});
        return;
    }
    selecionadas.delete(id);
    atualizarSelecao();
    $('lista').querySelector(`[data-gn-exigencia="${CSS.escape(id)}"]`)?.focus({preventScroll: true});
}

function desenharLista() {
    if (!catalogo) return;
    const perfis=perfisDoTitulo($('titulo').value,catalogo.filtros_titulo);
    const assinatura=perfis.map(p=>p.id).join('|');
    if (assinatura!==assinaturaFiltro) { mostrarTodas=false; assinaturaFiltro=assinatura; }
    const termo = $('filtro').value.trim().toLocaleLowerCase('pt-BR');
    const visiveis = catalogo.exigencias.filter(item =>
        (!apenasSelecionadas || selecionadas.has(item.id))
        && (mostrarTodas || selecionadas.has(item.id) || pertinenteAoTitulo(item,perfis))
        && (!termo || `${item.rotulo} ${item.assunto} ${item.defeito}`.toLocaleLowerCase('pt-BR').includes(termo))
    );
    $('contexto-titulo').textContent=perfis.length
        ? `${perfis.map(p=>p.rotulo).join(' + ')} · ${visiveis.length} de ${catalogo.exigencias.length} pendências. Seleções anteriores são mantidas.`
        : 'Título não específico: exibindo todas as pendências disponíveis.';
    $('todas-pendencias').textContent=mostrarTodas?'Voltar ao filtro do título':'Ver todas as pendências';
    $('todas-pendencias').hidden=!perfis.length;
    $('todas-pendencias').setAttribute('aria-pressed',String(mostrarTodas));
    $('apenas-selecionadas').classList.toggle('ativo', apenasSelecionadas);
    $('apenas-selecionadas').textContent = selecionadas.size
        ? `Selecionadas (${selecionadas.size})` : 'Apenas selecionadas';
    $('lista').innerHTML = visiveis.length ? visiveis.map(item => `<label class="gerador-notas-item ${selecionadas.has(item.id) ? 'marcado' : ''}">
        <input type="checkbox" data-gn-exigencia="${item.id}" ${selecionadas.has(item.id) ? 'checked' : ''}>
        <span><strong>${escaparHtml(item.rotulo)}</strong><small>${escaparHtml(item.assunto)}${item.revisado ? '' : ' · conferência pendente'}${item.resolucao_direta ? ' · contato prévio' : ''}</small></span>
    </label>`).join('') : vazio('Nenhuma pendência encontrada.');
}

function desenharCampos() {
    const itens = catalogo.exigencias.filter(item => selecionadas.has(item.id));
    if (!itens.length) {
        $('campos').innerHTML = vazio('Selecione as pendências ao lado.');
        return;
    }
    $('campos').innerHTML = itens.map(item => `<section class="gerador-notas-grupo">
        <h3>${escaparHtml(item.rotulo)}</h3>
        ${item.campos.length ? item.campos.map(campo => {
            const definicao = catalogo.campos[campo] || {};
            const opcional = !(item.obrigatorios || []).includes(campo);
            const valor = valores.get(`${item.id}|${campo}`) || '';
            if (definicao.tipo==='matriculas') {
                const numeros=listaMatriculas(valor);
                return `<div class="gerador-notas-campo"><label>${escaparHtml(definicao.rotulo||campo)}${opcional?' (opcional)':''}</label><div class="gn-matriculas">${numeros.map((n,i)=>`<div class="gn-matricula-linha"><input inputmode="numeric" pattern="[0-9]*" maxlength="12" data-gn-numerico data-gn-campo="${campo}" data-gn-item="${item.id}" data-gn-indice="${i}" value="${escaparHtml(n)}" placeholder="10100" aria-label="Matrícula ${i+1}">${numeros.length>1?`<button type="button" data-gn-remover-matricula="${campo}" data-gn-item="${item.id}" data-gn-indice="${i}" aria-label="Remover matrícula ${i+1}">Remover</button>`:''}</div>`).join('')}<button type="button" data-gn-adicionar-matricula="${campo}" data-gn-item="${item.id}">+ Outra matrícula</button><small data-gn-erro role="status"></small></div></div>`;
            }
            const controle = definicao.opcoes
                ? `<select data-gn-campo="${campo}" data-gn-item="${item.id}"><option value="">${opcional ? '— não informar —' : '— escolha —'}</option>${definicao.opcoes.map(opcao => `<option ${opcao === valor ? 'selected' : ''}>${escaparHtml(opcao)}</option>`).join('')}</select>`
                : `<input ${definicao.tipo==='matricula'?'inputmode="numeric" pattern="[0-9]*" maxlength="12" data-gn-numerico':''} data-gn-campo="${campo}" data-gn-item="${item.id}" value="${escaparHtml(valor)}" placeholder="${escaparHtml(definicao.tipo==='matricula'?'12345':item.exemplos?.[campo] || definicao.exemplo || '')}">`;
            return `<div class="gerador-notas-campo"><label>${escaparHtml(definicao.rotulo || campo)}${opcional ? ' (opcional)' : ''}</label>${controle}<small data-gn-erro role="status"></small></div>`;
        }).join('') : '<div class="gerador-notas-vazio">Esta pendência não pede dados adicionais.</div>'}
    </section>`).join('');
}

let temporizadorPrevia;
let sequenciaPrevia = 0;
let previaBloqueada = false;

function atualizarBloqueioPrevia(bloquear) {
    if (bloquear === previaBloqueada) return;
    previaBloqueada = bloquear;
    if (!bloquear) { agendarPrevia(); return; }
    clearTimeout(temporizadorPrevia);
    sequenciaPrevia++;
    $('previa-aviso').textContent = '';
    $('previa').innerHTML = '<div class="gerador-notas-vazio gn-previa-bloqueada" role="status"><strong>Prévia bloqueada</strong><span>O resumo e a nota só aparecem após a aprovação da supervisão.</span></div>';
}

function solicitarPrevia() {
    avisoTratativa();
    if (!previaBloqueada) agendarPrevia();
}

function agendarPrevia() {
    const sequencia = ++sequenciaPrevia;
    clearTimeout(temporizadorPrevia);
    temporizadorPrevia = setTimeout(() => atualizarPrevia(sequencia), 350);
}

async function atualizarPrevia(sequencia = ++sequenciaPrevia) {
    if (previaBloqueada || !catalogo) return;
    if (!selecionadas.size) {
        $('previa').innerHTML = vazio('A nota aparecerá aqui conforme as pendências forem selecionadas.');
        $('previa-aviso').textContent = '';
        return;
    }
    try {
        const resposta = await postNota('/previa', cargaNota());
        if (sequencia !== sequenciaPrevia) return;
        $('previa').innerHTML = resposta.html || vazio('A prévia ainda não possui conteúdo.');
        $('previa-aviso').textContent = resposta.faltando?.length ? `Falta preencher: ${resposta.faltando.join(', ')}` : '';
    } catch (erro) {
        if (sequencia !== sequenciaPrevia) return;
        if (erro.status === 409) {
            registrarBloqueioServidor();
            return;
        }
        $('previa').innerHTML = vazio(identificarErro(erro));
    }
}

function baixarDocumento(base64, nome) {
    if (typeof base64 !== 'string' || !base64 || typeof nome !== 'string' || !nome) {
        throw new Error('O servidor não devolveu um documento válido.');
    }
    const bytes = Uint8Array.from(atob(base64), caractere => caractere.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}));
    const link = document.createElement('a');
    link.href = url; link.download = nome; link.hidden = true;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function registrarBloqueioServidor() {
    limparLiberacao();
    bloqueioServidor = chaveRascunho();
    avisoTratativa();
}

async function gerar() {
    if (gerandoNota || (avisoTratativa() && liberacao?.estado !== 'APROVADA')) return;
    const invalido=$('campos').querySelector('input:invalid');
    if (invalido) { invalido.reportValidity(); invalido.focus(); estado('erro','Corrija o número da matrícula antes de gerar.'); return; }
    if (!selecionadas.size) {
        estado('erro', 'Selecione ao menos uma pendência para gerar o DOCX.');
        abrirModal('Nota vazia', '<p>Selecione ao menos uma pendência.</p>');
        return;
    }
    if (!$('titulo').value.trim()) {
        estado('erro', 'Informe o título apresentado para gerar o DOCX.');
        $('titulo').focus();
        abrirModal('Falta o título', '<p>Informe o título apresentado. O texto exibido em cinza é apenas um exemplo.</p>');
        return;
    }
    const carga = cargaNota();
    gerandoNota = true;
    avisoTratativa();
    const sessao = versaoSessao;
    estado('', 'Gerando o resumo e a nota formal no mesmo documento…');
    try {
        const resposta = await postNota('/gerar', carga);
        if (sessao !== versaoSessao) return;
        if (resposta.resumo_incluido !== true) throw new Error('O documento não confirmou a inclusão do resumo. Atualize a página e tente novamente; nenhum arquivo foi baixado.');
        baixarDocumento(resposta.conteudo, resposta.arquivo);
        estado('sucesso', `Documento ${resposta.arquivo} gerado com sucesso.`);
        const alerta = resposta.nao_revisadas?.length
            ? `<p><strong>Confira antes de expedir:</strong> ${resposta.nao_revisadas.map(escaparHtml).join(', ')}.</p>` : '';
        abrirModal('Resumo e nota gerados', `<p>O arquivo <strong>${escaparHtml(resposta.arquivo)}</strong> foi baixado com o resumo primeiro e a nota formal em seguida, na mesma numeração. Entregue o documento completo.</p>${alerta}`);
    } catch (erro) {
        if (sessao !== versaoSessao) return;
        estado('erro', identificarErro(erro));
        if (erro.status === 409) {
            if (JSON.stringify(carga) === chaveRascunho()) {
                registrarBloqueioServidor();
                $('solicitar-liberacao').focus();
            }
            return;
        }
        abrirModal('Não foi possível gerar', `<p>${escaparHtml(identificarErro(erro))}</p>`);
    } finally {
        if (sessao === versaoSessao) {
            gerandoNota = false;
            avisoTratativa();
        }
    }
}

function renderizarLegislacao() {
    const termo = $('legislacao-filtro').value.trim().toLocaleLowerCase('pt-BR');
    const itens = legislacao.filter(item => `${item.nome} ${item.referencia} ${item.esfera} ${item.id}`.toLocaleLowerCase('pt-BR').includes(termo));
    $('legislacao-lista').innerHTML = itens.length ? itens.map(item => `<button type="button" class="gerador-notas-norma ${legislacaoAtual === item.id ? 'ativa' : ''}" data-gn-norma="${escaparHtml(item.id)}">
        <strong>${escaparHtml(item.nome)}</strong>
        <span>${escaparHtml(item.referencia || 'Referência não informada')}</span>
        <small>${escaparHtml(item.esfera || 'Esfera não informada')} · ${item.artigos} artigo(s)</small>
    </button>`).join('') : vazio('Nenhuma norma encontrada.');
}

function mostrarFichaDaNorma() {
    const norma = legislacao.find(item => item.id === legislacaoAtual);
    if (!norma) return;
    $('legislacao-titulo').textContent = norma.nome;
    $('legislacao-meta').textContent = `${norma.referencia || 'Referência não informada'} · ${norma.artigos} artigo(s) indexado(s)`;
    $('artigo-lista').innerHTML = `<div class="gerador-notas-legislacao-ficha">
        <div><span>Esfera</span><strong>${escaparHtml(norma.esfera || 'Não informada')}</strong></div>
        <div><span>Fonte</span><strong>${escaparHtml(norma.arquivo || 'Não informada')}</strong></div>
        <div><span>Pesquisa</span><strong>Digite o número do artigo ou um assunto.</strong></div>
    </div>`;
}

function selecionarNorma(id) {
    if (!legislacao.some(item => item.id === id)) return;
    legislacaoAtual = id;
    sequenciaArtigos += 1;
    renderizarLegislacao();
    $('artigo-filtro').disabled = false;
    $('artigo-filtro').value = '';
    mostrarFichaDaNorma();
    $('artigo-filtro').focus();
}

async function buscarArtigos() {
    if (!legislacaoAtual) return;
    const termo = $('artigo-filtro').value.trim();
    if (!termo) {
        sequenciaArtigos += 1;
        mostrarFichaDaNorma();
        return;
    }
    const sequencia = ++sequenciaArtigos;
    $('artigo-lista').innerHTML = vazio('Pesquisando nesta lei…');
    try {
        const artigos = await requisicaoAeri(`${API}/artigos?norma=${encodeURIComponent(legislacaoAtual)}&q=${encodeURIComponent(termo)}`);
        if (sequencia !== sequenciaArtigos) return;
        $('artigo-lista').innerHTML = artigos.length ? artigos.map(item => `<article class="gerador-notas-artigo">
            <h4>${escaparHtml(item.artigo)}</h4>
            <p>${escaparHtml(item.texto)}</p>
        </article>`).join('') : vazio('Nenhum artigo encontrado nesta lei.');
    } catch (erro) {
        if (sequencia !== sequenciaArtigos) return;
        $('artigo-lista').innerHTML = vazio(identificarErro(erro));
    }
}

function agendarBuscaArtigos() {
    clearTimeout(temporizadorArtigos);
    temporizadorArtigos = setTimeout(buscarArtigos, 250);
}

function renderizarBase() {
    const termo = $('base-filtro').value.trim().toLocaleLowerCase('pt-BR');
    const itens = base.filter(item => `${item.rotulo} ${item.texto}`.replace(/<[^>]+>/g, ' ').toLocaleLowerCase('pt-BR').includes(termo));
    $('base-lista').innerHTML = itens.length ? itens.map(item => `<article class="gerador-notas-base-item">
        <h3>${escaparHtml(item.rotulo)}</h3><p>${item.texto}</p>
        <details><summary>${item.fundamentos.length} fundamento(s) e ${item.precedentes.length} precedente(s)</summary>
            ${item.fundamentos.map(f => `<p><strong>${escaparHtml(f.norma)} · ${escaparHtml(f.artigo)}</strong><br>${escaparHtml(f.texto || '')}</p>`).join('') || '<p>Nenhum fundamento cadastrado.</p>'}
        </details>
    </article>`).join('') : vazio('Nenhum texto encontrado.');
}

function desenharTratativa() {
    const termo = $('tratativa-filtro').value.trim().toLocaleLowerCase('pt-BR');
    const itens = catalogo.exigencias.filter(e => `${e.rotulo} ${e.assunto}`.toLocaleLowerCase('pt-BR').includes(termo));
    $('tratativa-lista').innerHTML = itens.map(e => `<label class="gerador-notas-item">
        <input type="checkbox" data-gn-regra="${escaparHtml(e.id)}" ${e.resolucao_direta ? 'checked' : ''}>
        <span><strong>${escaparHtml(e.rotulo)}</strong><small>${escaparHtml(e.assunto)}</small></span></label>`).join('')
        || vazio('Nenhuma pendência encontrada.');
}

async function atualizarLiberacoes() {
    if (!catalogo?.pode_supervisionar) return;
    const sessao = versaoSessao;
    const fila = $('liberacoes-lista');
    fila.innerHTML = vazio('Carregando solicitações…');
    try {
        const solicitacoes = await requisicaoAeri(`${API}/tratativa/solicitacoes`);
        if (sessao !== versaoSessao) return;
        const rotulos = new Map(catalogo.exigencias.map(e => [e.id, e.rotulo]));
        fila.innerHTML = solicitacoes.map(item => `<article class="gerador-notas-base-item">
            <h3>Protocolo ${escaparHtml(item.protocolo)}</h3>
            <p>Solicitado por ${escaparHtml(item.usuario)} · ${item.pendencias.map(id => escaparHtml(rotulos.get(id) || id)).join('; ')}</p>
            <div class="gerador-notas-rodape">
                <button type="button" class="rotina-btn-secondary" data-gn-solicitacao="${escaparHtml(item.id)}" data-gn-aprovar="false">Recusar</button>
                <button type="button" class="btn btn-primary" data-gn-solicitacao="${escaparHtml(item.id)}" data-gn-aprovar="true">Liberar por 20 minutos</button>
            </div></article>`).join('') || vazio('Nenhuma solicitação aguardando supervisão.');
    } catch (erro) {
        if (sessao === versaoSessao) fila.innerHTML = vazio(identificarErro(erro));
    }
}

async function trocarAba(aba) {
    if (aba === 'tratativa' && !catalogo?.pode_supervisionar) return;
    document.querySelectorAll('[data-gn-aba]').forEach(botao => botao.classList.toggle('ativa', botao.dataset.gnAba === aba));
    ['editor', 'legislacao', 'base', 'tratativa'].forEach(nome => $(nome).hidden = nome !== aba);
    agendarConsultaLiberacao(0);
    try {
        if (aba === 'legislacao' && !legislacao) {
            estado('', 'Carregando legislação…'); legislacao = await requisicaoAeri(`${API}/legislacao`); renderizarLegislacao(); estado('', '');
        }
        if (aba === 'base' && !base) {
            estado('', 'Carregando a base cadastrada…'); base = await requisicaoAeri(`${API}/revisao`); renderizarBase(); estado('', '');
        }
        if (aba === 'tratativa') {
            const sessao = versaoSessao;
            const novo = await requisicaoAeri(`${API}/catalogo`);
            if (sessao !== versaoSessao) return;
            catalogo = novo;
            if (!catalogo.pode_supervisionar) {
                document.querySelector('[data-gn-aba="tratativa"]').hidden = true;
                await trocarAba('editor');
                return;
            }
            desenharTratativa();
            desenharLista();
            avisoTratativa();
            await atualizarLiberacoes();
        }
    } catch (erro) { estado('erro', identificarErro(erro)); }
}

async function carregar() {
    if (iniciado || !acessoPermitido) return;
    iniciado = true;
    const sessao = versaoSessao;
    estado('', 'Carregando o Gerador de Notas…');
    try {
        const novo = await requisicaoAeri(`${API}/catalogo`);
        if (sessao !== versaoSessao) return;
        catalogo = novo;
        document.querySelector('[data-gn-aba="tratativa"]').hidden = !catalogo.pode_supervisionar;
        $('especie').innerHTML = catalogo.especies.map(item => `<option value="${item.id}">${escaparHtml(item.rotulo)}</option>`).join('');
        desenharLista(); desenharCampos(); atualizarResumo(); atualizarPrevia();
        $('editor').hidden = false; estado('', '');
    } catch (erro) { if (sessao === versaoSessao) { iniciado = false; estado('erro', identificarErro(erro)); } }
}

function carregarSeNecessario() {
    if (document.querySelector('.nav-item.active')?.dataset.page === 'geradornotas') carregar();
}

export function configurarAcessoGeradorNotas(permitido, usuario = null) {
    consultaProtocolo?.configurar(permitido, usuario);
    if (donoEditor !== usuario || (acessoPermitido && !permitido)) {
        donoEditor = usuario; versaoSessao++; sequenciaPrevia++; iniciado = false; catalogo = null;
        selecionadas.clear(); valores.clear();
        limparLiberacao(); bloqueioServidor = null; gerandoNota = false;
        clearTimeout(temporizadorPrevia);
        previaBloqueada = false;
        $('previa').textContent = '';
        $('previa-aviso').textContent = '';
        pendenciaDoAviso = null;
        $('tratativa-modal').close();
        for (const id of ['protocolo', 'titulo', 'filtro']) $(id).value = '';
        $('judicial').checked = false;
        $('tratativa-aviso').hidden = true;
        $('liberacoes-lista').textContent = '';
        $('tratativa-lista').textContent = '';
        document.querySelector('[data-gn-aba="tratativa"]').hidden = true;
        fecharModal();
        trocarAba('editor');
        $('editor').hidden = true;
    }
    acessoPermitido = Boolean(permitido);
    carregarSeNecessario();
}

export function iniciarGeradorNotas() {
    consultaProtocolo = iniciarConsultaProtocoloNota(() => {desenharLista();solicitarPrevia();});
    window.addEventListener('aeri:pagina-alterada', carregarSeNecessario);
    for (const evento of ['aeri:pagina-alterada', 'focus']) window.addEventListener(evento, () => agendarConsultaLiberacao(0));
    document.addEventListener('visibilitychange', () => agendarConsultaLiberacao(0));
    $('tratativa-modal').addEventListener('close', fecharAvisoDeContato);
    document.querySelectorAll('[data-gn-aba]').forEach(botao => botao.addEventListener('click', () => trocarAba(botao.dataset.gnAba)));
    $('lista').addEventListener('change', evento => {
        const campo = evento.target.closest('[data-gn-exigencia]');
        if (!campo) return;
        const id = campo.dataset.gnExigencia;
        const item = campo.checked && !selecionadas.has(id) && catalogo?.exigencias.find(e => e.id === id && e.resolucao_direta);
        campo.checked ? selecionadas.add(id) : selecionadas.delete(id);
        atualizarSelecao();
        if (item) abrirAvisoDeContato(item);
    });
    $('campos').addEventListener('input', evento => {
        const campo = evento.target.closest('[data-gn-campo]');
        if (!campo) return;
        const chave=`${campo.dataset.gnItem}|${campo.dataset.gnCampo}`;
        if (campo.hasAttribute('data-gn-numerico')) {
            const numero=numeroDigitado(campo.value);
            const aviso=campo.closest('.gerador-notas-campo').querySelector('[data-gn-erro]');
            campo.setCustomValidity(numero===null?'Use somente números, uma matrícula por campo.':'');
            aviso.textContent=numero===null?'Use somente números, uma matrícula por campo.':'';
            if (numero===null) { campo.value=campo.dataset.gnIndice!==undefined?listaMatriculas(valores.get(chave))[Number(campo.dataset.gnIndice)]||'':valores.get(chave)||''; return; }
            campo.value=numero;
        }
        if (campo.dataset.gnIndice!==undefined) {
            const lista=listaMatriculas(valores.get(chave));lista[Number(campo.dataset.gnIndice)]=campo.value;valores.set(chave,lista);
        } else valores.set(chave,campo.value);
        solicitarPrevia();
    });
    $('campos').addEventListener('click',evento=>{
        const botao=evento.target.closest('[data-gn-adicionar-matricula],[data-gn-remover-matricula]');
        if (!botao) return;
        const campo=botao.dataset.gnAdicionarMatricula||botao.dataset.gnRemoverMatricula;
        const chave=`${botao.dataset.gnItem}|${campo}`,lista=listaMatriculas(valores.get(chave));
        if (botao.dataset.gnAdicionarMatricula) { if (lista.length>=40) return; lista.push(''); }
        else lista.splice(Number(botao.dataset.gnIndice),1);
        valores.set(chave,lista);desenharCampos();solicitarPrevia();
    });
    $('campos').addEventListener('change', evento => {
        if (evento.target.matches('select[data-gn-campo]')) evento.target.dispatchEvent(new Event('input', {bubbles: true}));
    });
    $('filtro').addEventListener('input', desenharLista);
    $('titulo').addEventListener('input',desenharLista);
    $('todas-pendencias').addEventListener('click',()=>{mostrarTodas=!mostrarTodas;desenharLista();});
    $('apenas-selecionadas').addEventListener('click', () => { apenasSelecionadas = !apenasSelecionadas; desenharLista(); });
    ['especie', 'titulo', 'protocolo', 'judicial'].forEach(id => $(id).addEventListener(id === 'judicial' ? 'change' : 'input', solicitarPrevia));
    $('gerar').addEventListener('click', gerar);
    $('solicitar-liberacao').addEventListener('click', solicitarLiberacao);
    $('atualizar-liberacoes').addEventListener('click', atualizarLiberacoes);
    $('tratativa-filtro').addEventListener('input', () => catalogo?.pode_supervisionar && desenharTratativa());
    $('tratativa-lista').addEventListener('change', async evento => {
        const campo = evento.target.closest('[data-gn-regra]');
        if (!campo || !catalogo?.pode_supervisionar) return;
        const sessao = versaoSessao;
        const item = catalogo.exigencias.find(e => e.id === campo.dataset.gnRegra);
        if (!item) return;
        campo.disabled = true;
        try {
            const r = await postNota(`/tratativa/${encodeURIComponent(item.id)}`, {exige_contato: campo.checked}, 'PUT');
            if (sessao !== versaoSessao) return;
            item.resolucao_direta = r.resolucao_direta;
            campo.checked = r.resolucao_direta;
            desenharLista(); avisoTratativa(); estado('sucesso', 'Regra de tratativa atualizada.');
        } catch (erro) {
            campo.checked = item.resolucao_direta;
            if (sessao === versaoSessao) estado('erro', identificarErro(erro));
        } finally { campo.disabled = false; }
    });
    $('liberacoes-lista').addEventListener('click', async evento => {
        const botao = evento.target.closest('[data-gn-solicitacao]');
        if (!botao || !catalogo?.pode_supervisionar) return;
        const sessao = versaoSessao;
        const botoes = botao.closest('article').querySelectorAll('button');
        botoes.forEach(b => b.disabled = true);
        try {
            await postNota(`/tratativa/solicitacoes/${encodeURIComponent(botao.dataset.gnSolicitacao)}`, {aprovar: botao.dataset.gnAprovar === 'true'});
            if (sessao !== versaoSessao) return;
            estado('sucesso', 'Decisão da supervisão registrada.');
            await atualizarLiberacoes();
        } catch (erro) { if (sessao === versaoSessao) estado('erro', identificarErro(erro)); }
        finally { botoes.forEach(b => b.disabled = false); }
    });
    $('legislacao-filtro').addEventListener('input', () => legislacao && renderizarLegislacao());
    $('legislacao-lista').addEventListener('click', evento => {
        const norma = evento.target.closest('[data-gn-norma]');
        if (norma) selecionarNorma(norma.dataset.gnNorma);
    });
    $('artigo-filtro').addEventListener('input', agendarBuscaArtigos);
    $('base-filtro').addEventListener('input', () => base && renderizarBase());
    $('modal-fechar').addEventListener('click', fecharModal);
    $('modal-ok').addEventListener('click', fecharModal);
}
