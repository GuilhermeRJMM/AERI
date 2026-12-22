import {requisicaoAeri} from './api.js?v=20260902-arquivo-v1';
import {escaparHtml} from './util.js';
import {iniciarConsultaProtocoloNota} from './nota_protocolo.js?v=20261106-protocolo-v1';
import {perfisDoTitulo,pertinenteAoTitulo,numeroDigitado,listaMatriculas} from './nota_regras.js?v=20261215-filtro-atos-v2';

const API = '/api/gerador-notas';
let acessoPermitido = false;
let consultaProtocolo = null;
let iniciado = false;
let catalogo = null;
let legislacao = null;
let legislacaoAtual = null;
let base = null;
let candidatas = null;
let carregandoCandidatas = false;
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
let chaveEmAutorizacao = null;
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

function postNota(rota, dados, method = 'POST', opcoes = {}) {
    return requisicaoAeri(`${API}${rota}`, {
        ...opcoes,
        method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(dados),
    });
}

const rotulosLiberacao = {
    ENVIANDO: 'Validando…', APROVADA: 'Autorizada pela supervisão',
};
const retornosLiberacao = {
    APROVADA: 'A supervisão aprovou este rascunho. O resumo, a nota e o DOCX estão liberados.',
    EXPIRADA: 'A autorização expirou. A supervisão precisa autorizar este rascunho novamente.',
};
const chaveRascunho = () => JSON.stringify(cargaNota());

function limparLiberacao() {
    clearTimeout(temporizadorLiberacao);
    liberacao = null;
}

function avisoTratativa() {
    const chave = catalogo && (liberacao || bloqueioServidor) ? chaveRascunho() : null;
    if (liberacao && liberacao.chave !== chave) limparLiberacao();
    if (liberacao?.estado === 'APROVADA' && Date.now() >= liberacao.expiraEm) liberacao.estado = 'EXPIRADA';
    if (bloqueioServidor !== chave) bloqueioServidor = null;
    const itens = catalogo?.exigencias.filter(e => selecionadas.has(e.id) && e.resolucao_direta) || [];
    const exige = Boolean(itens.length || bloqueioServidor);
    $('tratativa-aviso').hidden = !exige;
    $('tratativa-texto').textContent = itens.length
        ? `Tente resolver por contato antes de emitir: ${itens.map(e => e.rotulo).join('; ')}. Se a nota ainda for necessária, chame a supervisão para autorizar com a senha.`
        : 'A regra de tratativa mudou. A supervisão precisa autorizar esta nota com a senha.';
    const situacao = liberacao?.estado;
    const botao = $('abrir-autorizacao');
    const rotulo = rotulosLiberacao[situacao] || 'Autorizar com senha';
    if (botao.textContent !== rotulo) botao.textContent = rotulo;
    botao.disabled = Boolean(rotulosLiberacao[situacao]);
    const retorno = $('tratativa-retorno');
    const mensagem = retornosLiberacao[situacao] || '';
    if (retorno.textContent !== mensagem) retorno.textContent = mensagem;
    retorno.hidden = !mensagem;
    const bloqueado = exige && situacao !== 'APROVADA';
    $('gerar').disabled = gerandoNota || bloqueado;
    atualizarBloqueioPrevia(bloqueado);
    return exige;
}

function limparFormularioAutorizacao() {
    chaveEmAutorizacao = null;
    $('supervisao-form').reset();
    $('supervisao-mfa-campo').hidden = true;
    $('supervisao-mfa').required = false;
    $('supervisao-erro').textContent = '';
}

function abrirAutorizacao() {
    if (!catalogo || !selecionadas.size || $('abrir-autorizacao').disabled || !avisoTratativa()) return;
    const carga = cargaNota();
    if (!/^(?:[0-9]{1,10}|[0-9]{1,3}(?:\.[0-9]{3}){1,2})$/.test(carga.protocolo) || !carga.titulo) {
        estado('erro', 'Preencha o protocolo e o título antes de chamar a supervisão.');
        $(carga.titulo ? 'protocolo' : 'titulo').focus();
        return;
    }
    for (const item of carga.itens) {
        const exigencia = catalogo.exigencias.find(e => e.id === item.exigencia);
        const faltante = exigencia.obrigatorios?.find(campo => !item.valores[campo]?.length);
        if (faltante) {
            estado('erro', `Preencha os dados de “${exigencia.rotulo}” antes de chamar a supervisão.`);
            $('campos').querySelector(`[data-gn-item="${CSS.escape(item.exigencia)}"][data-gn-campo="${CSS.escape(faltante)}"]`)?.focus();
            return;
        }
    }
    limparFormularioAutorizacao();
    chaveEmAutorizacao = JSON.stringify(carga);
    $('supervisao-rascunho').textContent = `Protocolo ${carga.protocolo} · ${carga.titulo}`;
    $('supervisao-pendencias').textContent = catalogo.exigencias
        .filter(e => selecionadas.has(e.id)).map(e => e.rotulo).join('; ');
    $('supervisao-modal').showModal();
}

async function autorizarRascunho(evento) {
    evento.preventDefault();
    if (!catalogo || !$('supervisao-modal').open || !avisoTratativa() || liberacao?.estado === 'ENVIANDO') return;
    const carga = cargaNota();
    const sessao = versaoSessao;
    const atual = {chave: JSON.stringify(carga), estado: 'ENVIANDO'};
    if (atual.chave !== chaveEmAutorizacao) {
        $('supervisao-senha').value = $('supervisao-mfa').value = '';
        $('supervisao-erro').textContent = 'O rascunho mudou. Volte, confira os dados e abra a autorização novamente.';
        return;
    }
    const inicio = Date.now();
    liberacao = atual;
    const campos = $('supervisao-campos');
    const cancelar = $('supervisao-cancelar');
    $('supervisao-erro').textContent = '';
    campos.disabled = cancelar.disabled = true;
    avisoTratativa();
    try {
        const envio = postNota('/tratativa/autorizar', {
            nota: carga, supervisor: $('supervisao-usuario').value.trim(), senha: $('supervisao-senha').value,
            codigoMfa: $('supervisao-mfa-campo').hidden ? '' : $('supervisao-mfa').value,
        }, 'POST', {signal: AbortSignal.timeout(15_000), cache: 'no-store'});
        $('supervisao-senha').value = $('supervisao-mfa').value = '';
        const r = await envio;
        if (liberacao !== atual) return;
        if (r.estado !== 'APROVADA' || !Number.isFinite(r.validade_segundos) || r.validade_segundos <= 0) {
            throw new Error('A autorização não foi confirmada pelo servidor.');
        }
        atual.estado = 'APROVADA';
        atual.expiraEm = inicio + r.validade_segundos * 1000;
        temporizadorLiberacao = setTimeout(avisoTratativa, Math.max(0, atual.expiraEm - Date.now()));
        $('supervisao-modal').close();
        estado('', '');
    } catch (erro) {
        if (liberacao !== atual) return;
        limparLiberacao();
        if (erro.status === 428) {
            $('supervisao-mfa-campo').hidden = false;
            $('supervisao-mfa').required = true;
        }
        $('supervisao-erro').textContent = erro.name === 'TimeoutError'
            ? 'O servidor demorou a responder. Confira a conexão e tente novamente.' : identificarErro(erro);
    } finally {
        if (sessao === versaoSessao) {
            campos.disabled = cancelar.disabled = false;
            if ($('supervisao-modal').open) $('supervisao-senha').focus();
            avisoTratativa();
        }
    }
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
    const assinatura=JSON.stringify([$('protocolo').value.trim(),perfis.map(p=>[p.id,p.sinais])]);
    if (assinatura!==assinaturaFiltro) { mostrarTodas=false; assinaturaFiltro=assinatura; }
    const termo = $('filtro').value.trim().toLocaleLowerCase('pt-BR');
    const pertinente = new Set(catalogo.exigencias.filter(item=>pertinenteAoTitulo(item,perfis)).map(item=>item.id));
    const foraDoFiltro = [...selecionadas].filter(id=>!pertinente.has(id)).length;
    const visiveis = catalogo.exigencias.filter(item =>
        (apenasSelecionadas ? selecionadas.has(item.id) : (mostrarTodas || pertinente.has(item.id)))
        && (!termo || `${item.rotulo} ${item.assunto} ${item.defeito}`.toLocaleLowerCase('pt-BR').includes(termo))
    );
    const ato = [...new Set(perfis.map(p=>p.rotulo))].join(' + ');
    const modo = apenasSelecionadas ? 'Apenas selecionadas' : mostrarTodas ? 'Catálogo completo'
        : ato ? 'Sugestões pelo ato identificado' : 'Ato não identificado. Somente conferências gerais.';
    $('contexto-titulo').textContent=[ato,modo,`${visiveis.length} de ${catalogo.exigencias.length} pendências`,
        foraDoFiltro ? `${foraDoFiltro} fora das sugestões em “Selecionadas”. Confira antes de emitir.` : '',
    ].filter(Boolean).join(' · ');
    $('todas-pendencias').textContent=mostrarTodas?'Voltar às sugestões':'Ver todas as pendências';
    $('todas-pendencias').hidden=false;
    $('todas-pendencias').setAttribute('aria-pressed',String(mostrarTodas));
    $('apenas-selecionadas').classList.toggle('ativo', apenasSelecionadas);
    $('apenas-selecionadas').textContent = selecionadas.size
        ? `Selecionadas (${selecionadas.size})` : 'Apenas selecionadas';
    $('lista').innerHTML = visiveis.length ? visiveis.map(item => {
        const selecionada = selecionadas.has(item.id);
        const foraDoFiltro = selecionada && !pertinente.has(item.id);
        return `<label class="gerador-notas-item ${selecionada ? 'marcado' : ''}">
            <input type="checkbox" data-gn-exigencia="${item.id}" ${selecionada ? 'checked' : ''}>
            <span><strong>${escaparHtml(item.rotulo)}</strong><small>${escaparHtml(item.assunto)}${item.revisado ? '' : ' · conferência pendente'}${item.resolucao_direta ? ' · contato prévio' : ''}${foraDoFiltro ? ' · selecionada, fora do filtro do título' : ''}</small></span>
        </label>`;
    }).join('') : vazio('Nenhuma pendência encontrada.');
}

function desenharCampos() {
    const itens = catalogo.exigencias.filter(item => selecionadas.has(item.id));
    if (!itens.length) {
        $('campos').innerHTML = vazio('Selecione as pendências ao lado.');
        return;
    }
    $('campos').innerHTML = itens.map(item => `<section class="gerador-notas-grupo">
        <h3>${escaparHtml(item.rotulo)}</h3>
        ${item.orientacao ? `<p class="gerador-notas-vazio"><strong>Conferência interna:</strong> ${escaparHtml(item.orientacao)}</p>` : ''}
        ${item.campos.length ? item.campos.map(campo => {
            const definicao = catalogo.campos[campo] || {};
            const opcional = !(item.obrigatorios || []).includes(campo);
            const valor = valores.get(`${item.id}|${campo}`) || '';
            if (definicao.tipo==='matriculas') {
                const numeros=listaMatriculas(valor);
                return `<div class="gerador-notas-campo"><label>${escaparHtml(definicao.rotulo||campo)}${opcional?' (opcional)':''}</label><div class="gn-matriculas">${numeros.map((n,i)=>`<div class="gn-matricula-linha"><input inputmode="numeric" pattern="[0-9]*" maxlength="12" data-gn-numerico data-gn-campo="${campo}" data-gn-item="${item.id}" data-gn-indice="${i}" value="${escaparHtml(n)}" placeholder="10100" aria-label="Matrícula ${i+1}">${numeros.length>1?`<button type="button" data-gn-remover-matricula="${campo}" data-gn-item="${item.id}" data-gn-indice="${i}" aria-label="Remover matrícula ${i+1}">Remover</button>`:''}</div>`).join('')}<button type="button" data-gn-adicionar-matricula="${campo}" data-gn-item="${item.id}">+ Outra matrícula</button><small data-gn-erro role="status"></small></div></div>`;
            }
            if (definicao.multiplos && definicao.opcoes) {
                const selecionados = new Set(valor.split('; '));
                return `<fieldset class="gn-opcoes"><legend>${escaparHtml(definicao.rotulo)}${opcional?' (opcional)':''}</legend>
                    ${definicao.opcoes.map(o => `<label><input type="checkbox" data-gn-campo="${campo}" data-gn-item="${item.id}" value="${escaparHtml(o)}" ${selecionados.has(o)?'checked':''}> ${escaparHtml(o)}</label>`).join('')}
                </fieldset>`;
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
                $('abrir-autorizacao').focus();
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
    </article>`).join('') : vazio('Nenhum modelo do catálogo de emissão corresponde ao filtro.');
}

function linkOficial(fonte) {
    try {
        const url = new URL(fonte.url);
        if (url.protocol === 'https:') {
            return `<a href="${escaparHtml(url.href)}" target="_blank" rel="noopener noreferrer">Fonte oficial</a>`;
        }
    } catch (_) { /* Sem link quando a fonte não tem URL válida. */ }
    return '';
}

function renderizarCandidatas() {
    if (!candidatas) return;
    const filtro = $('base-filtro').value.trim().toLocaleLowerCase('pt-BR');
    const itens = candidatas.modelos.filter(n => `${n.rotulo} ${n.hipotese} ${n.minuta}`
        .toLocaleLowerCase('pt-BR').includes(filtro));
    $('candidatas-titulo').textContent = `Modelos candidatos em revisão (${candidatas.modelos.length})`;
    $('candidatas-lista').innerHTML = itens.map(n => `<article class="gerador-notas-base-item">
        <h3>${escaparHtml(n.rotulo)}</h3>
        <p>${escaparHtml(n.exemplos)} nota(s) de referência · aguardando validação jurídica</p>
        <p><strong>Quando se aplica:</strong> ${escaparHtml(n.hipotese)}</p>
        <p><strong>Minuta:</strong> ${escaparHtml(n.minuta)}</p>
        <p><strong>Ponto para validar:</strong> ${escaparHtml(n.ressalva)}</p>
        <details><summary>Fundamentação proposta</summary>
            ${n.fundamentos.map(f => `<p><strong>${escaparHtml(f.nome)} · ${escaparHtml(f.referencia)}</strong>
                <br>${escaparHtml(f.aplicacao)} · ${linkOficial(f)}</p>`).join('')}
        </details></article>`).join('') || vazio('Nenhum modelo candidato encontrado.');
}

async function carregarCandidatas() {
    if (candidatas || carregandoCandidatas || !acessoPermitido) return;
    const sessao = versaoSessao;
    carregandoCandidatas = true;
    $('candidatas-lista').innerHTML = vazio('Carregando modelos candidatos…');
    try {
        const r = await requisicaoAeri(`${API}/revisao/candidatas`);
        if (sessao !== versaoSessao) return;
        candidatas = r;
        renderizarCandidatas();
    } catch (erro) {
        if (sessao === versaoSessao) $('candidatas-lista').innerHTML = vazio(identificarErro(erro));
    } finally {
        if (sessao === versaoSessao) carregandoCandidatas = false;
    }
}

function desenharTratativa() {
    const termo = $('tratativa-filtro').value.trim().toLocaleLowerCase('pt-BR');
    const itens = catalogo.exigencias.filter(e => `${e.rotulo} ${e.assunto}`.toLocaleLowerCase('pt-BR').includes(termo));
    $('tratativa-lista').innerHTML = itens.map(e => `<label class="gerador-notas-item">
        <input type="checkbox" data-gn-regra="${escaparHtml(e.id)}" ${e.resolucao_direta ? 'checked' : ''}>
        <span><strong>${escaparHtml(e.rotulo)}</strong><small>${escaparHtml(e.assunto)}</small></span></label>`).join('')
        || vazio('Nenhuma pendência encontrada.');
}

async function trocarAba(aba) {
    if (aba === 'tratativa' && !catalogo?.pode_supervisionar) return;
    document.querySelectorAll('[data-gn-aba]').forEach(botao => botao.classList.toggle('ativa', botao.dataset.gnAba === aba));
    ['editor', 'legislacao', 'base', 'tratativa'].forEach(nome => $(nome).hidden = nome !== aba);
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
        candidatas = null; carregandoCandidatas = false;
        $('candidatas').open = false;
        $('candidatas-titulo').textContent = 'Modelos candidatos em revisão';
        $('candidatas-lista').textContent = '';
        clearTimeout(temporizadorPrevia);
        previaBloqueada = false;
        $('previa').textContent = '';
        $('previa-aviso').textContent = '';
        pendenciaDoAviso = null;
        $('tratativa-modal').close();
        $('supervisao-modal').close();
        limparFormularioAutorizacao();
        $('supervisao-campos').disabled = $('supervisao-cancelar').disabled = false;
        for (const id of ['protocolo', 'titulo', 'filtro']) $(id).value = '';
        $('judicial').checked = false;
        $('tratativa-aviso').hidden = true;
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
    window.addEventListener('focus', avisoTratativa);
    document.addEventListener('visibilitychange', avisoTratativa);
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
        if (campo.type === 'checkbox') {
            const marcados = campo.closest('fieldset').querySelectorAll('input:checked');
            valores.set(chave, Array.from(marcados, el => el.value).join('; '));
        } else if (campo.dataset.gnIndice!==undefined) {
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
    $('protocolo').addEventListener('input',()=>{apenasSelecionadas=false;desenharLista();});
    $('todas-pendencias').addEventListener('click',()=>{
        mostrarTodas=apenasSelecionadas || !mostrarTodas; apenasSelecionadas=false; desenharLista();
    });
    $('apenas-selecionadas').addEventListener('click', () => { apenasSelecionadas = !apenasSelecionadas; desenharLista(); });
    ['especie', 'titulo', 'protocolo', 'judicial'].forEach(id => $(id).addEventListener(id === 'judicial' ? 'change' : 'input', solicitarPrevia));
    $('gerar').addEventListener('click', gerar);
    $('abrir-autorizacao').addEventListener('click', abrirAutorizacao);
    $('supervisao-form').addEventListener('submit', autorizarRascunho);
    $('supervisao-modal').addEventListener('close', () => {
        if (!$('supervisao-modal').open) limparFormularioAutorizacao();
    });
    $('supervisao-modal').addEventListener('cancel', evento => {
        if (liberacao?.estado === 'ENVIANDO') evento.preventDefault();
    });
    $('supervisao-cancelar').addEventListener('click', () => $('supervisao-modal').close());
    $('supervisao-usuario').addEventListener('input', () => {
        $('supervisao-mfa-campo').hidden = true;
        $('supervisao-mfa').required = false;
        $('supervisao-mfa').value = '';
        $('supervisao-senha').value = '';
        $('supervisao-erro').textContent = '';
    });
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
    $('legislacao-filtro').addEventListener('input', () => legislacao && renderizarLegislacao());
    $('legislacao-lista').addEventListener('click', evento => {
        const norma = evento.target.closest('[data-gn-norma]');
        if (norma) selecionarNorma(norma.dataset.gnNorma);
    });
    $('artigo-filtro').addEventListener('input', agendarBuscaArtigos);
    $('base-filtro').addEventListener('input', () => { if (base) renderizarBase(); renderizarCandidatas(); });
    $('candidatas').addEventListener('toggle', () => { if ($('candidatas').open) carregarCandidatas(); });
    $('modal-fechar').addEventListener('click', fecharModal);
    $('modal-ok').addEventListener('click', fecharModal);
}
