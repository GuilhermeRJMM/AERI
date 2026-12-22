// Tela da nota devolutiva. Conversa com o servidor local em notadev/servidor.py.
'use strict';
import {perfisDoTitulo,pertinenteAoTitulo,numeroDigitado,listaMatriculas} from '/static/js/nota_regras.js?v=20261215-filtro-atos-v2';

const API = '/api/gerador-notas';
let csrfToken = '';
let CAT = null;                    // catalogo vindo do servidor
const selecionadas = new Set();
let apenasSelecionadas = false;            // filtro: esconder o que ainda não foi selecionado
let mostrarTodas=false,assinaturaFiltro='';
const valores = new Map();         // "exigencia|campo" -> texto digitado
let liberacao = null, exigePorServidor = null, relogioAutorizacao, chaveApresentada = null;
let autorizando = false, gerando = false;

const $ = (id) => document.getElementById(id);

// Fecha qualquer caixa de marcação aberta ao clicar fora ou apertar Esc. Um
// ouvinte so, montado uma vez: a lista de exigencias e redesenhada a cada
// filtro, e um ouvinte por campo se acumularia a cada redesenho.
// O painel e 'position: fixed' e recebe as coordenadas do gatilho a cada
// abertura. Motivo: a coluna dos campos rola e tem tres ancestrais que cortam o
// que transborda (.grupo, .campos, .cartao) - em 'absolute' o painel aparecia
// como uma listra de 5 px, o resto ficava fora do recorte.
function posicionaMulti(caixa) {
  const gatilho = caixa.querySelector('.multi-gatilho');
  const painel = caixa.querySelector('.multi-painel');
  if (!gatilho || !painel || painel.hidden) return;
  const r = gatilho.getBoundingClientRect();
  const abaixo = window.innerHeight - r.bottom - 12;
  const acima = r.top - 12;
  const paraCima = abaixo < 180 && acima > abaixo;   // sem espaco embaixo, abre para cima
  painel.style.left = r.left + 'px';
  painel.style.width = r.width + 'px';
  painel.style.maxHeight = Math.min(320, paraCima ? acima : abaixo) + 'px';
  if (paraCima) {
    painel.style.top = 'auto';
    painel.style.bottom = (window.innerHeight - r.top + 4) + 'px';
  } else {
    painel.style.bottom = 'auto';
    painel.style.top = (r.bottom + 4) + 'px';
  }
}

// Rolagem e redimensionamento nao fecham a caixa: ela e reposicionada, para nao
// descolar do gatilho. Rolar dentro do proprio painel tambem passa por aqui, e
// nesse caso o gatilho nao se moveu - reposicionar e inofensivo.
function reposicionaMultiplos() {
  for (const painel of document.querySelectorAll('.multi-painel:not([hidden])')) {
    posicionaMulti(painel.closest('.multi'));
  }
}
window.addEventListener('resize', reposicionaMultiplos);
document.addEventListener('scroll', reposicionaMultiplos, true);

function fechaMultiplos(alvoClique) {
  for (const painel of document.querySelectorAll('.multi-painel:not([hidden])')) {
    const caixa = painel.closest('.multi');
    if (alvoClique && caixa && caixa.contains(alvoClique)) continue;
    painel.hidden = true;
    caixa?.querySelector('.multi-gatilho')?.setAttribute('aria-expanded', 'false');
  }
}
document.addEventListener('click', (ev) => fechaMultiplos(ev.target));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') fechaMultiplos(null); });

function escaparHtml(valor) {
  const elemento = document.createElement('span');
  elemento.textContent = String(valor ?? '');
  return elemento.innerHTML;
}

async function requisicao(caminho, opcoes = {}) {
  const metodo = String(opcoes.method || 'GET').toUpperCase();
  const headers = new Headers(opcoes.headers || {});
  if (!['GET', 'HEAD', 'OPTIONS'].includes(metodo)) {
    if (!csrfToken) {
      const sessao = await fetch('/api/sessao', {credentials: 'same-origin'});
      if (!sessao.ok) throw new Error('Sua sessão expirou. Entre novamente no Analisador RGI.');
      csrfToken = (await sessao.json()).csrfToken || '';
    }
    headers.set('X-CSRF-Token', csrfToken);
  }
  if (opcoes.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let resposta;
  try {
    resposta = await fetch(`${API}${caminho}`, {
      ...opcoes, method: metodo, headers, credentials: 'same-origin',
    });
  } catch (_) {
    throw new Error('Não foi possível conectar ao Analisador RGI. Confira sua conexão e tente novamente. Seus dados permanecem nesta tela.');
  }
  const texto = await resposta.text();
  let dados = {};
  try {
    dados = texto ? JSON.parse(texto) : {};
  } catch (_erro) {
    throw new Error('O servidor respondeu em um formato inesperado. Atualize a página e tente novamente.');
  }

  if (!resposta.ok) {
    const erro = new Error(dados.detail || dados.erro || `Não foi possível concluir a operação (${resposta.status}).`);
    erro.status = resposta.status;
    throw erro;
  }
  return dados;
}

async function iniciar() {
  CAT = await requisicao('/catalogo');

  for (const e of CAT.especies) {
    const o = document.createElement('option');
    o.value = e.id; o.textContent = e.rotulo;
    $('especie').appendChild(o);
  }
  desenhaLista();
  desenhaCampos();

  $('filtro').addEventListener('input', desenhaLista);
  $('titulo').addEventListener('input',desenhaLista);
  $('protocolo').addEventListener('input',()=>{apenasSelecionadas=false;desenhaLista();});
  $('todas-pendencias').addEventListener('click',()=>{
    mostrarTodas=apenasSelecionadas || !mostrarTodas; apenasSelecionadas=false; desenhaLista();
  });
  $('apenas-selecionadas').addEventListener('click', () => {
    apenasSelecionadas = !apenasSelecionadas;
    desenhaLista();
  });
  $('gerar').addEventListener('click', gerar);
  $('abrir-autorizacao').addEventListener('click', abrirAutorizacao);
  $('supervisao-form').addEventListener('submit', autorizarRascunho);
  $('supervisao-cancelar').addEventListener('click', () => $('supervisao-modal').close());
  $('supervisao-modal').addEventListener('cancel', e => { if (autorizando) e.preventDefault(); });
  $('supervisao-modal').addEventListener('close', () => {
    if (!$('supervisao-modal').open) limparCredenciais();
  });
  $('supervisao-usuario').addEventListener('input', () => {
    $('supervisao-senha').value = $('supervisao-mfa').value = '';
    $('supervisao-mfa-campo').hidden = true;
    $('supervisao-mfa').required = false;
    $('supervisao-erro').textContent = '';
  });
  window.addEventListener('focus', atualizarAutorizacao);
  for (const id of ['especie', 'titulo', 'protocolo', 'judicial'])
    $(id).addEventListener('input', pedePrevia);
  $('judicial').addEventListener('change', pedePrevia);
  atualizaPrevia();
  $('modal-fechar').addEventListener('click', () => $('modal').hidden = true);
}

function desenhaLista() {
  const perfis=perfisDoTitulo($('titulo').value,CAT.filtros_titulo);
  const assinatura=JSON.stringify([$('protocolo').value.trim(),perfis.map(p=>[p.id,p.sinais])]);
  if (assinatura!==assinaturaFiltro) { assinaturaFiltro=assinatura;mostrarTodas=false; }
  const termo = $('filtro').value.trim().toLowerCase();
  const lista = $('lista');
  lista.textContent = '';

  const pertinente = new Set(CAT.exigencias.filter(e=>pertinenteAoTitulo(e,perfis)).map(e=>e.id));
  const foraDoFiltro = [...selecionadas].filter(id=>!pertinente.has(id)).length;
  const visiveis = CAT.exigencias.filter(e =>
    (apenasSelecionadas ? selecionadas.has(e.id) : (mostrarTodas || pertinente.has(e.id))) &&
    (!termo || (e.rotulo + ' ' + e.assunto + ' ' + e.defeito).toLowerCase().includes(termo)));

  atualizaAlternador();
  const ato=[...new Set(perfis.map(p=>p.rotulo))].join(' + ');
  const modo=apenasSelecionadas?'Apenas selecionadas':mostrarTodas?'Catálogo completo':
    ato?'Sugestões pelo ato identificado':'Ato não identificado. Somente conferências gerais.';
  $('contexto-titulo').textContent=[ato,modo,foraDoFiltro?`${foraDoFiltro} fora das sugestões em “Selecionadas”. Confira antes de emitir.`:''].filter(Boolean).join(' · ');
  $('todas-pendencias').hidden=false;
  $('todas-pendencias').textContent=mostrarTodas?'Voltar às sugestões':'Ver todas as pendências';

  if (!visiveis.length) {
    lista.innerHTML = '<div class="vazio">'
      + (apenasSelecionadas && !selecionadas.size ? 'Nenhuma pendência selecionada ainda.'
         : apenasSelecionadas ? 'Nenhuma das selecionadas atende a esse termo.'
         : 'Nenhuma pendência com esse termo.')
      + '</div>';
    return;
  }

  for (const e of visiveis) {
    const div = document.createElement('label');
    div.className = 'item' + (selecionadas.has(e.id) ? ' marcado' : '');

    const cx = document.createElement('input');
    cx.type = 'checkbox';
    cx.checked = selecionadas.has(e.id);
    cx.addEventListener('change', () => {
      cx.checked ? selecionadas.add(e.id) : selecionadas.delete(e.id);
      div.classList.toggle('marcado', cx.checked);
      desenhaCampos();
      atualizaContagem();
      pedePrevia();
      if ((apenasSelecionadas && !cx.checked) || !pertinente.has(e.id)) desenhaLista();
      else atualizaAlternador();
    });

    const texto = document.createElement('div');
    const nome = document.createElement('div');
    nome.className = 'nome';
    nome.textContent = e.rotulo + (e.resolucao_direta ? ' · contato prévio' : '');
    const meta = document.createElement('div');
    meta.className = 'meta';
    if (cx.checked && !pertinente.has(e.id)) {
      const p = document.createElement('span');
      p.className = 'pilula';
      p.textContent = 'selecionada, fora do filtro do título';
      meta.append(p);
    }
    if (!e.revisado) {
      const p = document.createElement('span');
      p.className = 'pilula';
      p.textContent = 'não revisada';
      meta.append(p);
    }
    if (!e.fundamentos && !e.precedentes) {
      const p = document.createElement('span');
      p.className = 'pilula';
      p.textContent = 'sem lei citada';
      meta.append(p);
    }
    if (e.impossibilidade) {
      const p = document.createElement('span');
      p.className = 'pilula impossivel';
      p.textContent = 'devolve o título';
      meta.append(p);
    }
    texto.append(nome);
    if (meta.childElementCount) texto.append(meta);
    div.append(cx, texto);
    lista.append(div);
  }
}

function atualizaAlternador() {
  const b = $('apenas-selecionadas');
  b.textContent = selecionadas.size
    ? `Apenas selecionadas (${selecionadas.size})`
    : 'Apenas selecionadas';
  b.classList.toggle('ligado', apenasSelecionadas);
  b.setAttribute('aria-pressed', String(apenasSelecionadas));
}

function desenhaCampos() {
  const alvo = $('campos');
  alvo.textContent = '';

  if (!selecionadas.size) {
    alvo.innerHTML = '<div class="vazio">Selecione as pendências ao lado.</div>';
    return;
  }

  for (const e of CAT.exigencias.filter(x => selecionadas.has(x.id))) {
    const g = document.createElement('div');
    g.className = 'grupo';
    const h = document.createElement('h3');
    h.textContent = e.rotulo;
    g.append(h);
    if (e.orientacao) {
      const aviso = document.createElement('p');
      aviso.textContent = 'Conferência interna: ' + e.orientacao;
      g.append(aviso);
    }

    if (!e.campos.length) {
      const p = document.createElement('div');
      p.className = 'nada';
      p.textContent = 'Não pede nenhum dado.';
      g.append(p);
    }

    for (const c of e.campos) {
      const info = CAT.campos[c] || {};
      const exemplo = (e.exemplos && e.exemplos[c]) || info.exemplo || '';
      const linha = document.createElement('div');
      linha.className = 'linha';

      const lab = document.createElement('label');
      lab.textContent = info.rotulo || c;
      // opcional de dois jeitos: campo com 'padrao', ou usado só dentro de
      // colchetes na exigência — aí o trecho inteiro some se ficar vazio
      const opcional = info.padrao || !(e.obrigatorios || []).includes(c);
      if (opcional) {
        const op = document.createElement('span');
        op.className = 'opcional';
        op.textContent = ' (opcional)';
        lab.append(op);
      }
      // Lista fechada com 'multiplos' vira uma caixa que abre: fechada mostra o
      // resumo do que foi marcado; aberta, a lista com uma marcação por item.
      // Doze itens sempre à mostra viravam uma parede na tela. O valor guardado
      // é o texto dos marcados unido por "; ", na ordem da lista, de modo que
      // servidor, redator e .docx continuam recebendo uma string.
      if (info.opcoes && info.multiplos) {
        const caixa = document.createElement('div');
        caixa.className = 'multi';

        const gatilho = document.createElement('button');
        gatilho.type = 'button';
        gatilho.className = 'multi-gatilho';
        const resumo = document.createElement('span');
        resumo.className = 'multi-resumo';
        const seta = document.createElement('span');
        seta.className = 'multi-seta';
        seta.textContent = '▾';
        gatilho.append(resumo, seta);

        const painel = document.createElement('div');
        painel.className = 'multi-painel';
        painel.hidden = true;

        const atuais = new Set((valores.get(e.id + '|' + c) || '')
                               .split(';').map(x => x.trim()).filter(Boolean));
        const vazio = opcional ? '— não informar —' : '— escolha —';
        const mostraResumo = () => {
          const n = atuais.size;
          resumo.textContent = n === 0 ? vazio
                             : n === 1 ? [...atuais][0]
                             : n + ' selecionados';
          resumo.classList.toggle('multi-vazio', n === 0);
        };
        const recolhe = () => {
          valores.set(e.id + '|' + c, info.opcoes.filter(o => atuais.has(o)).join('; '));
          mostraResumo();
          pedePrevia();
        };
        for (const o of info.opcoes) {
          const item = document.createElement('label');
          item.className = 'multi-item';
          const cx = document.createElement('input');
          cx.type = 'checkbox';
          cx.checked = atuais.has(o);
          cx.addEventListener('change', () => {
            cx.checked ? atuais.add(o) : atuais.delete(o);
            recolhe();
          });
          const txt = document.createElement('span');
          txt.textContent = o;
          item.append(cx, txt);
          painel.append(item);
        }
        gatilho.addEventListener('click', () => {
          const abrindo = painel.hidden;
          fechaMultiplos(null);                 // so uma aberta por vez
          painel.hidden = !abrindo;
          gatilho.setAttribute('aria-expanded', String(abrindo));
          if (abrindo) posicionaMulti(caixa);
        });
        mostraResumo();
        caixa.append(gatilho, painel);
        linha.append(lab, caixa);
        g.append(linha);
        continue;
      }

      // campo com lista fechada vira <select>; os demais, caixa de texto
      if (info.tipo==='matriculas') {
        const chave=e.id+'|'+c,numeros=listaMatriculas(valores.get(chave));
        const grupo=document.createElement('div');
        for (const [indice,valor] of numeros.entries()) {
          const inp=document.createElement('input');inp.value=valor;inp.inputMode='numeric';inp.pattern='[0-9]*';inp.maxLength=12;inp.dataset.numero='true';
          inp.placeholder='10100';inp.setAttribute('aria-label','Matrícula '+(indice+1));
          inp.addEventListener('input',()=>{
            const v=numeroDigitado(inp.value);inp.setCustomValidity(v===null?'Use somente números, uma matrícula por campo.':'');
            if (v===null) { inp.value=listaMatriculas(valores.get(chave))[indice]||'';return; }
            inp.value=v;const lista=listaMatriculas(valores.get(chave));lista[indice]=v;valores.set(chave,lista);pedePrevia();
          });grupo.append(inp);
        }
        const adicionar=document.createElement('button');adicionar.type='button';adicionar.textContent='+ Outra matrícula';
        adicionar.addEventListener('click',()=>{const lista=listaMatriculas(valores.get(chave));if(lista.length>=40)return;lista.push('');valores.set(chave,lista);desenhaCampos();});
        grupo.append(adicionar);linha.append(lab,grupo);g.append(linha);continue;
      }
      const inp = document.createElement(info.opcoes ? 'select' : 'input');
      if (info.tipo==='matricula') { inp.inputMode='numeric';inp.pattern='[0-9]*';inp.maxLength=12;inp.dataset.numero='true'; }
      if (info.opcoes) {
        const vazio = document.createElement('option');
        vazio.value = ''; vazio.textContent = opcional ? '— não informar —' : '— escolha —';
        inp.append(vazio);
        for (const o of info.opcoes) {
          const op = document.createElement('option');
          op.value = o; op.textContent = o;
          inp.append(op);
        }
      } else {
        inp.placeholder = exemplo;
      }
      inp.value = valores.get(e.id + '|' + c) || '';
      inp.title = info.padrao ? `Em branco, a nota diz: "${info.padrao}"`
                              : (opcional ? 'Em branco, o trecho não entra na nota.' : '');
      inp.addEventListener(info.opcoes ? 'change' : 'input', () => {
        if (info.tipo==='matricula') {
          const numero=numeroDigitado(inp.value);inp.setCustomValidity(numero===null?'Use somente números.':'');
          if(numero===null){inp.value=valores.get(e.id+'|'+c)||'';return;}inp.value=numero;
        }
        valores.set(e.id + '|' + c, inp.value);
        pedePrevia();
      });

      linha.append(lab, inp);
      g.append(linha);
    }
    alvo.append(g);
  }
}

// A prévia é refeita no servidor, que é quem sabe montar a nota. O atraso
// evita uma requisição por tecla digitada.
let relogioPrevia;
function pedePrevia() {
  clearTimeout(relogioPrevia);
  if (atualizarAutorizacao()) return;
  relogioPrevia = setTimeout(atualizaPrevia, 350);
}

function montaItens() {
  return [...selecionadas].map(id => {
    const e = CAT.exigencias.find(x => x.id === id);
    const v = {};
    for (const c of e.campos) {const valor=valores.get(id+'|'+c);v[c]=Array.isArray(valor)?valor.filter(Boolean):(valor||'').trim();}
    return { exigencia: id, valores: v };
  });
}

async function atualizaPrevia() {
  if (atualizarAutorizacao()) return;
  const alvo = $('previa');
  if (!selecionadas.size) {
    alvo.innerHTML = '<div class="vazio">A nota aparece aqui conforme você seleciona as pendências.</div>';
    $('previa-aviso').textContent = '';
    return;
  }
  const corpo = JSON.stringify(cargaNota());
  try {
    const res = await requisicao('/previa', {
      method: 'POST',
      body: corpo,
    });
    if (corpo !== JSON.stringify(cargaNota()) || atualizarAutorizacao()) return;
    const semConteudo = res.erro || 'A prévia ainda não possui conteúdo.';
    alvo.innerHTML = res.html || `<div class="vazio">${escaparHtml(semConteudo)}</div>`;
    $('previa-aviso').textContent = res.faltando && res.faltando.length
      ? `falta preencher: ${res.faltando.join(', ')}`
      : '';
  } catch (erro) {
    if (corpo !== JSON.stringify(cargaNota())) return;
    if (erro.status === 409) {
      exigePorServidor = corpo;
      liberacao = null;
      atualizarAutorizacao();
      return;
    }
    alvo.innerHTML = `<div class="vazio">${escaparHtml(erro.message)}</div>`;
    $('previa-aviso').textContent = '';
  }
}

function atualizaContagem() {
  const n = selecionadas.size;
  const naoRevisadas = CAT.exigencias.filter(e => selecionadas.has(e.id) && !e.revisado).length;
  $('contagem').textContent = n
    ? `${n} pendência${n > 1 ? 's' : ''} selecionada${n > 1 ? 's' : ''}`
    : 'nenhuma pendência selecionada';
  $('aviso').textContent = naoRevisadas
    ? `${naoRevisadas} com fundamentação ainda não revisada por registrador`
    : '';
}

function baixa(base64, nome) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes],
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  const a = document.createElement('a');
  a.href = url; a.download = nome;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function avisa(titulo, html, caminho) {
  $('modal-titulo').textContent = titulo;
  $('modal-corpo').innerHTML = html;
  const b = $('modal-pasta');
  b.hidden = !caminho;
  b.onclick = null;
  $('modal').hidden = false;
}

function cargaNota() {
  return {especie: $('especie').value, titulo: $('titulo').value.trim(),
    protocolo: $('protocolo').value.trim(), judicial: $('judicial').checked, itens: montaItens()};
}

function atualizarAutorizacao() {
  const chave = JSON.stringify(cargaNota());
  if (liberacao && (liberacao.chave !== chave || Date.now() >= liberacao.expiraEm)) liberacao = null;
  const exige = exigePorServidor === chave || CAT.exigencias.some(i => selecionadas.has(i.id) && i.resolucao_direta);
  const bloqueada = exige && !liberacao;
  $('abrir-autorizacao').hidden = !bloqueada;
  $('gerar').disabled = gerando || bloqueada;
  if (bloqueada) {
    $('previa').innerHTML = '<div class="vazio">Prévia bloqueada até a autorização da supervisão.</div>';
    $('previa-aviso').textContent = '';
  }
  return bloqueada;
}

function limparCredenciais() {
  $('supervisao-form').reset();
  $('supervisao-mfa-campo').hidden = true;
  $('supervisao-mfa').required = false;
  $('supervisao-erro').textContent = '';
  chaveApresentada = null;
}

function abrirAutorizacao() {
  const nota = cargaNota();
  if (!nota.protocolo || !nota.titulo) return avisa('Faltam dados', '<p>Preencha o protocolo e o título antes de autorizar.</p>');
  limparCredenciais();
  chaveApresentada = JSON.stringify(nota);
  $('supervisao-rascunho').textContent = `Protocolo ${nota.protocolo} · ${nota.titulo}`;
  $('supervisao-modal').showModal();
}

async function autorizarRascunho(evento) {
  evento.preventDefault();
  if (autorizando) return;
  const nota = cargaNota(), chave = JSON.stringify(nota), inicio = Date.now();
  if (chave !== chaveApresentada) {
    $('supervisao-senha').value = $('supervisao-mfa').value = '';
    $('supervisao-erro').textContent = 'O rascunho mudou. Feche e abra a autorização novamente.';
    return;
  }
  autorizando = $('supervisao-campos').disabled = true;
  $('supervisao-erro').textContent = '';
  try {
    const envio = requisicao('/tratativa/autorizar', {method: 'POST', cache: 'no-store',
      signal: AbortSignal.timeout(15_000), body: JSON.stringify({nota, supervisor: $('supervisao-usuario').value,
        senha: $('supervisao-senha').value, codigoMfa: $('supervisao-mfa-campo').hidden ? '' : $('supervisao-mfa').value})});
    $('supervisao-senha').value = $('supervisao-mfa').value = '';
    const res = await envio;
    if (res.estado !== 'APROVADA' || !Number.isFinite(res.validade_segundos) || res.validade_segundos <= 0) {
      throw new Error('A autorização não foi confirmada pelo servidor.');
    }
    liberacao = {chave, expiraEm: inicio + res.validade_segundos * 1000};
    clearTimeout(relogioAutorizacao);
    relogioAutorizacao = setTimeout(atualizarAutorizacao, Math.max(0, liberacao.expiraEm - Date.now()));
    $('supervisao-modal').close();
    pedePrevia();
  } catch (erro) {
    if (erro.status === 428) {
      $('supervisao-mfa-campo').hidden = false;
      $('supervisao-mfa').required = true;
    }
    $('supervisao-erro').textContent = erro.message;
  } finally {
    autorizando = $('supervisao-campos').disabled = false;
    if ($('supervisao-modal').open) $('supervisao-senha').focus();
  }
}

async function gerar() {
  if (gerando || atualizarAutorizacao()) return;
  const invalido=$('campos').querySelector('input:invalid');if(invalido){invalido.reportValidity();return;}
  if (!selecionadas.size) return avisa('Nota vazia', '<p>Selecione ao menos uma pendência.</p>');
  if (!$('titulo').value.trim())
    return avisa('Falta o título', '<p>Informe o título apresentado — ele entra no preâmbulo.</p>');

  gerando = $('gerar').disabled = true;
  try {
    const res = await requisicao('/gerar', {
      method: 'POST',
      body: JSON.stringify(cargaNota()),
    });

    if (res.resumo_incluido !== true) throw new Error('O documento não confirmou a inclusão do resumo. Atualize a página e tente novamente.');
    let html;
    if (res.conteudo) {
      // servidor sem disco: a nota volta embutida e o navegador a salva
      baixa(res.conteudo, res.arquivo);
      html = `<p>Resumo primeiro, seguido da nota formal. Entregue o documento completo:</p><div class="caminho">${escaparHtml(res.arquivo)}</div>`;
    } else {
      html = `<p>Nota gravada em:</p><div class="caminho">${escaparHtml(res.caminho)}</div>`;
    }
    if (res.nao_revisadas.length) {
      html += '<p><strong>Fundamentação ainda não revisada por registrador:</strong></p><ul>'
            + res.nao_revisadas.map(x => `<li>${escaparHtml(x)}</li>`).join('') + '</ul>'
            + '<p>Confira os artigos citados antes de expedir.</p>';
    }
    avisa('Resumo e nota gerados', html, res.caminho);
  } catch (erro) {
    if (erro.status === 409) {
      liberacao = null;
      exigePorServidor = JSON.stringify(cargaNota());
    }
    avisa('Não foi possível gerar', `<p>${escaparHtml(erro.message)}</p>`);
  } finally {
    gerando = false;
    atualizarAutorizacao();
  }
}

iniciar().catch(erro => {
  $('lista').innerHTML = `<div class="vazio">${escaparHtml(erro.message)}</div>`;
  $('gerar').disabled = true;
});
