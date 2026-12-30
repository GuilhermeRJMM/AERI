import {escaparHtml as esc, hojeLocal} from './util.js';

const nomes = ['Intimação','Edital','Consolidação','Desistência em andamento','Nota de exigência'];
const etapas = [
    ['Pedido recebido','Aguardando pagamento','Pedido prenotado','Intimação expedida',
     'Aguardando orçamento','Orçamento recebido','Aguardando pagamento','Aguardando diligências','Diligências realizadas'],
    ['Aguardando pedido de edital','Pedido recebido','Aguardando pagamento','Prenotado','Publicações em andamento','Aguardando prazo de purga'],
    ['Aguardando purga da mora','Emitir certidão de decurso de prazo','Aguardando pedido de consolidação','Aguardando pagamento','Prenotado','Encaminhado ao Registro de Imóveis','Consolidado'],
    ['Devolução de valores','Outras desistências'],
    ['Aguardando cumprimento','Em análise']
];
const cores = ['#2864e9','#8252d8','#078a80','#da8127','#d1496c'];
const normalizeRTD=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
function validDay(value){
 const d=String(value??'').slice(0,10);
 return /^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d?d:null
}
function classify(data){
 const status=normalizeRTD(data.Situacao);
 if(data.DataExcluido||data.MotivoCancelamento||/cancel|exig|exclu|devolv|suspens/.test(status))return null;
 if(['concluido','concluida','diligencia realizada','finalizado','finalizada'].includes(status)){
  const day=validDay(data.DataDiligencia);
  const flag=data.DiligenciaPositiva;
  const textResult=normalizeRTD(data.Resultado);
  const positive=['positivo','positiva'].includes(textResult)?true:['negativo','negativa'].includes(textResult)?false:null;
  if(textResult&&positive===null||flag!=null&&typeof flag!=='boolean'||positive!==null&&flag!=null&&flag!==positive)return null;
  const ok=flag??positive;
  if(typeof ok!=='boolean'||data.DataDiligencia&&!day||day&&day>validDay(data.DataSituacao))return null;
  return {step:4,result:ok?'Positiva':'Negativa',day}
 }
 if(['aguardando registro','aguardando diligencia','aguardando diligencias','pagamento confirmado','em diligencia'].includes(status))return {step:3};
 if(status==='aguardando pagamento')return {step:2};
 if(['orcamento','orcamento disponivel'].includes(status)){
  const amount=String(data.ValorOrcamento??'').trim();
  if((!amount||Number(amount)===0)&&status==='orcamento')return {step:0};
  if(!/^\d{1,9}([.,]\d{1,2})?$/.test(amount))return null;
  const cents=Math.round(Number(amount.replace(',','.'))*100);
  return cents>0?{step:1,cents}:null
 }
 return null
}

function retorno(item, texto, agora) {
    const pedidos = item.rtd;
    const conferir = {fase:0, etapa:-2, aviso:'Conferir retorno do RTD'};
    if (item.protocoloRtd && !pedidos.some(p=>p.protocolo===item.protocoloRtd))
        return {...conferir, aviso:'Conferir vínculos do RTD'};
    const dados = [];
    for (const p of pedidos) {
        const idade = agora - Date.parse(p.consultadoEm);
        if (!['ENVIO_AERI','DOCUMENTO','CADASTRO_EXISTENTE'].includes(p.vinculo))
            return {...conferir,aviso:'Conferir vínculo do RTD'};
        if (p.erro || p.pendente || !(idade>=0 && idade<=86400000)) {
            const cadastro = etapaRtdCadastrada(texto);
            return {...conferir,etapa:cadastro===8?-2:cadastro,aviso:'Sem atualização do RTD · confira o cadastro'};
        }
        const info = classify(p.dados || {});
        if (!info) return conferir;
        dados.push(info);
    }
    const resultados = new Set(dados.map(d=>d.result).filter(Boolean));
    if (resultados.size>1) return {...conferir,aviso:'Resultados divergentes'};
    const etapa = Math.min(...dados.map(d=>d.step));
    if (etapa===4) {
        const positivo = dados[0].result==='Positiva';
        return {fase:positivo?2:1, etapa:0, resultado:positivo?'Intimado':'Não intimado'};
    }
    const parcial = dados.some(d=>d.step!==etapa);
    return {fase:0, etapa:4+(etapa===1 && /pagamento|cobranca enviada/.test(texto)?2:etapa),
        aviso:parcial?'Retorno parcial · confira os protocolos':''};
}

function etapaRtdCadastrada(t) {
    if (/diligencias? realizadas?/.test(t)) return 8;
    if (/aguard.*(diligenc|registro)/.test(t)) return 7;
    if (/aguard.*(pagamento|repasse)|cobranca enviada/.test(t)) return 6;
    if (/orcamento recebido/.test(t)) return 5;
    return /aguard.*orcamento/.test(t)?4:-2;
}

// Projeção para a mesa: nunca grava fase, prazo ou conferência no cadastro.
export function classificarIN(item, agora=Date.now()) {
    const t = normalizeRTD(item.nomeAndamento);
    if (/desist/.test(t)) return {fase:3,etapa:/devolver|devolucao/.test(t)?0:1};
    if (/exigencia/.test(t) && !/exigencia cumprida/.test(t)) return {fase:4,etapa:/analise/.test(t)?1:0};
    const fase = ['INTIMACAO','EDITAL','CONSOLIDACAO'].indexOf(item.fase);
    if (fase===0 && item.rtd?.length) return retorno(item,t,agora);
    const pago = /aguard.*(pagamento|repasse)|cobran[cç]a enviada/.test(t);
    const pedido = /pedido recebido|recebido.*pedido/.test(t);
    const prenotado = /prenotad[oa]/.test(t);
    const purga = /purga|15 dias/.test(t);
    let etapa = -1;
    if (fase===0) {
        if (/rtd|orcamento|diligencia/.test(t) || item.protocoloRtd) {
            etapa = etapaRtdCadastrada(t);
        } else etapa = pago?1:/intimacao expedida/.test(t)?3:prenotado?2:pedido?0:-1;
    } else if (fase===1) {
        etapa = purga?5:pago?2:/aguard.*pedido/.test(t)?0:pedido?1:
            /publica|edital expedido/.test(t)?4:prenotado?3:-1;
    } else if (fase===2) {
        etapa = /^(consolidado|consolidada)$/.test(t)?6:/encaminhado.*(registro|ri\b)/.test(t)?5:
            pago?3:/aguard.*pedido/.test(t)?2:/emitir.*certidao/.test(t)?1:purga?0:prenotado?4:-1;
    }
    return {fase:fase<0?0:fase,etapa};
}

export function prazoInformado(item) {
    if (validDay(item.dataCertificacao)) return validDay(item.dataCertificacao);
    const t = normalizeRTD(item.nomeAndamento);
    if (!/prazo|purga|\bdias\b|vencimento/.test(t)) return null;
    const datas = [...t.matchAll(/\b(\d{1,2})\/(\d{1,2}|[a-z]{3})(?:\/(\d{4}))?\b/g)];
    if (datas.length!==1) return null;
    const [,dia,mes,ano] = datas[0];
    const m = Number(mes) || 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ').indexOf(mes)+1;
    const base = validDay(item.ultimoAndamento);
    if (!ano && !base) return null;
    const delta = ano ? 0 : m - Number(base.slice(5,7));
    if (Math.abs(delta)>6 && Math.abs(delta)<9) return null;
    const a = ano || Number(base.slice(0,4)) + (delta<=-9 ? 1 : delta>=9 ? -1 : 0);
    return validDay(a+'-'+String(m).padStart(2,'0')+'-'+dia.padStart(2,'0'));
}

let selecionada = -1, chave = '';
export function limparEsteira() {
    selecionada = -1;
    chave = '';
    document.getElementById('esteira-in').open = true;
}

export function mostrarEsteira(itens, lixeira, abrir, enviar) {
    const raiz = document.getElementById('esteira-in');
    const el = document.getElementById('esteira-painel');
    raiz.hidden = lixeira;
    if (lixeira) { el.replaceChildren(); el.onclick=null; chave=''; return; }
    const hoje = hojeLocal();
    const linhas = itens.map(item=>({
        ...classificarIN(item), id:item.id, in:item.protocolo, andamento:item.nomeAndamento,
        prazo:prazoInformado(item), inicial:item.fase==='INTIMACAO', novo:item.rtd?.some(p=>p.novo)
    })).sort((a,b)=>(a.prazo || 'z').localeCompare(b.prazo || 'z') || a.in.localeCompare(b.in));
    const atual = JSON.stringify([selecionada,hoje,linhas,!!enviar]);
    if (chave===atual) return;
    chave=atual;
    const pendentes = linhas.filter(r=>r.prazo && r.prazo<=hoje);
    const total = document.getElementById('esteira-total');
    total.textContent = itens.length+' INs'+(pendentes.length?' · '+pendentes.length+' prazos para conferir agora':'');
    total.classList.toggle('ein-urgente',!!pendentes.length);
    const grupos = nomes.map((_,i)=>linhas.filter(r=>r.fase===i));
    const card = (r,compacto=false) => {
        const data = r.prazo && r.prazo.split('-').reverse().join('/');
        const urgente = r.prazo && r.prazo<=hoje;
        const aviso = urgente?(r.prazo===hoje?'Vence hoje':'Prazo vencido')+' · '+data:data;
        return `<div class="ein-item"><button type="button" data-abrir="${esc(r.id)}">
            <strong>${esc(r.in)}</strong>
            ${aviso?`<span class="${urgente?'ein-urgente':''}">${aviso}</span>`:''}
            ${r.resultado?'<b>RTD · '+r.resultado+'</b>':''}
            ${r.novo?'<b>Novo retorno RTD</b>':''}
            ${r.aviso?'<b>'+esc(r.aviso)+'</b>':''}
            <small>${esc(r.andamento||'Sem andamento informado')}</small></button>
            ${enviar && r.inicial && !compacto && !r.resultado ? `<button type="button" data-enviar="${esc(r.id)}">Preparar envio ao RTD →</button>`:''}</div>`;
    };
    const botoes = nomes.map((n,i)=>`<button type="button" data-fase="${i}" style="--cor:${cores[i]}" aria-pressed="${selecionada===i}">
        ${n} <strong>${grupos[i].length}</strong></button>`).join('');
    let corpo;
    if (selecionada===-1) {
        let acc=0;
        const gradiente = grupos.map((g,i)=>{
            const inicio=acc;
            acc+=100*g.length/(linhas.length||1);
            return cores[i]+' '+inicio+'% '+acc+'%';
        }).join(',');
        corpo=`<div class="ein-inicio"><div class="ein-distribuicao">
            <div class="ein-anel" style="background:conic-gradient(${linhas.length?gradiente:'#e6edf7 0% 100%'})"><strong>${linhas.length} INs</strong></div>
            <div class="ein-nav">${botoes}</div></div>
            <section><h3>Prazos para conferir</h3><div class="ein-scroll">${linhas.filter(r=>r.prazo).map(r=>card(r,true)).join('')||'Nenhum prazo identificado.'}</div></section></div>`;
    } else {
        const grupo=grupos[selecionada];
        const coluna = (n,i,lista=grupo.filter(r=>r.etapa===i)) =>
            `<section><h4>${n} · ${lista.length}</h4><div class="ein-scroll">${lista.map(r=>card(r)).join('')||'Sem protocolos'}</div></section>`;
        const faixa = (rotulo,de,ate,extra) => {
            const colunas=etapas[selecionada].slice(de,ate).map((n,i)=>coluna(n,i+de));
            if(grupo.some(r=>r.etapa===extra)) colunas.push(coluna('Conferir',extra));
            return `<h3>${rotulo}</h3><div class="ein-faixa">${colunas.join('')}</div>`;
        };
        corpo=`<div class="ein-nav"><button type="button" data-fase="-1">← Visão geral</button>${botoes}</div>`;
        if (selecionada===0) {
            corpo+=faixa('Expedição de intimação',0,4,-1)+faixa('RTD',4,9,-2);
            corpo+='<h3>Resultado do RTD · já incluído na fase de destino</h3><div class="ein-faixa">'+
                ['Intimado','Não intimado'].map((n,i)=>coluna(n+' → '+nomes[i?1:2],null,linhas.filter(r=>r.resultado===n))).join('')+'</div>';
        } else corpo+=faixa(nomes[selecionada],0,etapas[selecionada].length,-1);
    }
    el.innerHTML = corpo+'<p>Visão dos andamentos e retornos sincronizados. A classificação não altera o cadastro. Confira os prazos informados antes de agir.</p>';
    el.onclick = e => {
        const b=e.target.closest('button');
        if (!b) return;
        if (b.dataset.fase!==undefined) {
            selecionada=Number(b.dataset.fase);
            mostrarEsteira(itens,lixeira,abrir,enviar);
        } else if (b.dataset.abrir) abrir(b.dataset.abrir);
        else if (b.dataset.enviar) enviar?.(b.dataset.enviar);
    };
}
