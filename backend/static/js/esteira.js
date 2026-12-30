import {escaparHtml as esc, hojeLocal} from './util.js';

const nomes = ['Intimação','Edital','Consolidação','Desistência em andamento','Nota de exigência'];
const etapas = [
    ['Pedido recebido','Aguardando pagamento','Pedido prenotado','Intimação expedida',
     'Aguardando orçamento','Orçamento recebido','Aguardando pagamento','Aguardando diligências','Diligências realizadas'],
    ['Aguardando pedido de edital','Pedido recebido','Aguardando pagamento','Prenotado','Publicações em andamento','Aguardando prazo de purga'],
    ['Aguardando purga da mora','Emitir certidão de decurso de prazo','Aguardando pedido de consolidação','Aguardando pagamento','Prenotado','Encaminhado ao Registro de Imóveis','Consolidado'],
    ['Valores a devolver','Aguardando dados para devolução','Arquivado por desinteresse'],
    ['Aguardando cumprimento','Em análise']
];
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
    if (/desist|desinteresse/.test(t)) return {fase:3,etapa:/dados/.test(t)?1:/devolver|devolucao/.test(t)?0:2};
    if (/^intimado\b/.test(t) && /15 dias|purga/.test(t)) return {fase:2,etapa:0};
    if (/^aguardando repasse$/.test(t) && item.fase==='INTIMACAO') return {fase:0,etapa:1};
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


const paths={
 confirmed:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12l3 3 5-6',
 missed:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M9 9l6 6m0-6-6 6',
 bin:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
 search:'M21 21l-5.5-5.5 M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
 arrow:'M9 6l6 6-6 6',next:'M4 12h16m-6-6 6 6-6 6',close:'M6 6l12 12M18 6 6 18',
 cal:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2',
 mail:'M4 5h16q1 0 1 1v12q0 1-1 1H4q-1 0-1-1V6q0-1 1-1ZM3 6l9 7 9-7',
 news:'M6 4h15v14q0 2-2 2H5q-2 0-2-2V8h3ZM6 8v9M10 8h7m-7 4h7m-7 4h4',
 home:'M3 10l9-7 9 7M5 9v11h14V9M10 20v-7h4v7',
 cancel:'M3 7h14a4 4 0 0 1 0 8h-5M7 3 3 7l4 4M15 19H5',
 file:'M6 3h9l4 4v14H5V3ZM14 3v6h5M9 13h6m-6 4h4',info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.4',
 list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
 board:'M3 4h18v16H3ZM9 4v16m6-16v16',chart:'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a9 9 0 0 0-8-8Z',
 clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2'};
const icon=(name,n=18)=>'<svg aria-hidden="true" width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[name]+'"/></svg>';
const colors=['#2864e4','#8055d9','#0c9788','#dc852b','#da5378'],icons=['mail','news','home','cancel','file'];
const color=i=>'--a:'+colors[i]+';--soft:'+colors[i]+'11', arrow='<span class="arrow">'+icon('arrow',16)+'</span>';
const stepColors=['#4264bf','#b76510','#8750c5','#167ca5','#078263'];
const names=nomes, stages=etapas, labels=etapas[0].slice(4);

const full=d=>d?d.split('-').reverse().join('/'):'—';
const fmt=d=>d?d.slice(-2)+'/'+['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][+d.slice(5,7)-1]:'—';
const tag=p=>'<span class="tag" style="'+color(p)+'">'+names[p]+'</span>';
const btn=(action,label,cls='link')=>'<button class="'+cls+'" type="button" data-go="'+action+'">'+label+'</button>';
const num=(n,a='IN',b='INs')=>n+' '+(n===1?a:b);
const abrirIN=(r,html,classe)=>`<button type="button" class="${classe}" data-abrir="${esc(r.key)}">${html}</button>`;
let tela='home', mode='board', chave='';
export function limparEsteira() {
    tela='home';
    mode='board';
    chave='';
}
export function faseDaEsteira(item) {
    const {fase, etapa, resultado, aviso} = classificarIN(item);
    return {fase:nomes[fase], etapa:etapas[fase]?.[etapa] || 'Conferir', resultado, aviso};
}

export function mostrarEsteira(itens, lixeira, abrir, filtrando) {
 const hoje=hojeLocal();
 const rows=itens.map(item=>{
    const {fase:p,etapa:s,resultado,aviso}=classificarIN(item);
    return {key:item.id,id:item.protocolo,p,s,outcome:resultado,aviso,d:prazoInformado(item),
        label:item.nomeAndamento,novo:item.rtd?.some(a=>a.novo),quantidade:item.rtd?.length||0};
 });
 const page=lixeira?'trash':filtrando?'search':tela;
 const atual=JSON.stringify([page,mode,hoje,rows]);
 if(chave===atual)return;
 const app=document.getElementById('esteira-painel');
 const phaseRows=i=>rows.filter(r=>r.p===i);
 const dates=()=>rows.filter(r=>r.d).sort((a,b)=>a.d.localeCompare(b.d));
 const old=r=>r.d && r.d<hoje, sameDay=r=>r.d===hoje;
 const ref={value:hoje};
 function byDeadline(a,b){
 const rank=r=>old(r)?0:sameDay(r)?1:2;
 return rank(a)-rank(b)||(rank(a)<2?a.d.localeCompare(b.d):0)
}
function urgency(r){
 if(sameDay(r))return 'Vence hoje';
 if(!old(r))return '';
 const days=(Date.parse(ref.value)-Date.parse(r.d))/86400000;
 return 'Vencido há '+num(days,'dia','dias')
}
function badgeDue(r){
 return urgency(r)?'<span class="dueFlag '+(old(r)?'overdue':'today')+'">'+icon('clock',14)+urgency(r)+'</span>':''
}
 const phase=page==='rtd'||/^b\d+$/.test(page) ? 0 : Number(page.match(/^p(\d+)/)?.[1]??-1);
 const stage=Number(page.match(/s(-?\d+)$/)?.[1]??-1);
 const bucket=page.startsWith('b')?Number(page.slice(1)):-1;
 const box=document.getElementById('deadlines');
 function deadlineBar(view){
 const relevant=dates().filter(r=>view==='home'||view==='phase'&&r.p===phase);
 const late=relevant.filter(old),today=relevant.filter(sameDay);
 const urgent=late.length>0,first=late[0]||today[0];

 if(!first){box.replaceChildren();return}
 const title=urgent?'Ação imediata · '+num(late.length,'prazo vencido','prazos vencidos'):num(today.length,'prazo vence hoje','prazos vencem hoje');
 const caption=esc(first.id)+' · '+names[first.p]+' · '+(urgent?'venceu em ':'último dia ')+full(first.d);
 const direct=view==='phase';
 const link=direct?'open'+rows.indexOf(first):urgent?'late':'today';
 const label=direct?(urgent&&late.length>1?'Abrir o mais antigo':'Abrir IN'):urgent?'Ver vencidos':'Ver prazos de hoje';
 box.innerHTML='<section class="deadlineBar '+(urgent?'overdue':'today')+'">'+icon('clock',24)+'<div><strong>'+title+'</strong><div>'+caption+'</div></div>'+btn(link,label+icon('next',16),'btn')+'</section>'
}
 function ring(){
 let sum=0,paths='';
 const coord=ang=>[115+96*Math.sin(ang),115-96*Math.cos(ang)].join(' ');
 names.forEach((name,i)=>{
  let n=phaseRows(i).length;if(!n)return;
  let angle=n/(rows.length||1)*2*Math.PI, gap=.016;
  paths+='<path data-fase="'+i+'" data-go="p'+i+'" d="M '+coord(sum+gap)+' A 96 96 0 '+(angle-2*gap>Math.PI?1:0)+' 1 '+coord(sum+angle-gap)+'" fill="none" stroke="'+colors[i]+'" stroke-width="31"><title>'+name+': '+n+'</title></path>';sum+=angle;
 });
 return '<div class="ring"><svg viewBox="0 0 230 230" aria-label="Distribuição dos protocolos">'+paths+'</svg><div class="center"><strong>'+rows.length+'</strong><span>Protocolos</span></div></div>'
}
function home(){
 const d=dates(),late=d.filter(old).length,today=d.filter(sameDay).length;
 let dist=names.map((name,i)=>{let n=phaseRows(i).length;return '<button style="'+color(i)+'" data-go="p'+i+'"><span class="ico">'+icon(icons[i],19)+'</span><span class="label">'+name+'</span><span class="num">'+n+'</span><span class="percent">'+(100*n/(rows.length||1)).toFixed(1).replace('.',',')+'%</span>'+arrow+'</button>'}).join('');
 let agenda=d.map(r=>abrirIN(r,'<span class="date '+(old(r)?'old':'')+'"><b>'+r.d.slice(-2)+'</b>'+fmt(r.d).slice(3)+'</span><span class="label">'+esc(r.id)+'<small class="'+(old(r)?'overdue':sameDay(r)?'today':'')+'">'+names[r.p]+(urgency(r)?' · '+urgency(r):'')+'</small></span>'+arrow,'due')).join('');
 app.innerHTML='<div class="dash"><section class="box"><div class="panelhead"><div><h2>Distribuição por fase</h2><p>Escolha uma fase para ver os andamentos.</p></div><span class="icon">'+icon('chart',20)+'</span></div><div class="dist">'+ring()+'<div class="list">'+dist+'</div></div><div class="summary">'+icon('info')+'<span>'+num(phaseRows(3).filter(r=>r.s===0||r.s===1).length)+' com devolução pendente</span></div><div class="footline"><span class="stored flex">'+icon('clock',16)+'Atualizado em '+full(hoje)+'</span>'+btn('all','Ver todos os INs '+icon('next',17))+'</div></section><section class="box"><div class="panelhead"><div><h2>Agenda de prazos</h2><p>'+num(late,'vencido','vencidos')+' · '+today+' hoje · '+(d.length-late-today)+' próximos</p></div><span class="count">'+d.length+'</span></div><div class="dueGroup">'+(agenda||'<p>Sem datas informadas.</p>')+'</div></section></div>'
}
 function laneHead(i,title,n,action=''){
 const count=n==null?'':' <span class="count">'+n+'</span>';
 return '<div class="lanehead"><div class="row"><span class="phaseindex">Fase '+String(i+1).padStart(2,'0')+'</span>'+action+'</div><h2>'+title+count+'</h2></div>'
}
 function switchView(){
 return '<div class="seg">'+btn('board',icon('board',15)+'Esteira',mode==='board'&&bucket<0&&stage<0?'on':'')+btn('list',icon('list',15)+'Lista',mode==='list'||bucket>=0||stage>=0?'on':'')+'</div>'
}
 const status=r=>esc(r.label || stages[r.p][r.s] || 'Conferir');
 const zoom=r=>'<span class="row"><strong>'+esc(r.id)+'</strong>'+arrow+'</span>'+badgeDue(r)+'<small>'+status(r)+'</small>'+(r.novo?'<small class="pending">Novo retorno RTD</small>':'')+'<span class="line">'+stages[r.p].map((_,i)=>'<i class="'+(r.s===i?'current':'')+'"></i>').join('')+'</span>';
 const cards=a=>a.slice().sort(byDeadline).map(r=>abrirIN(r,zoom(r),'tile')).join('');
 const table=a=>a.length?'<div class="table box"><div class="entry labels"><span>Protocolo</span><span>Fase</span><span>Andamento</span><span>Prazo</span></div>'+a.map(r=>abrirIN(r,'<strong>'+esc(r.id)+'</strong><span>'+tag(r.p)+'</span><span>'+status(r)+(r.novo?'<small class="pending"> · Novo retorno RTD</small>':'')+'</span><span>'+full(r.d)+badgeDue(r)+'</span>'+arrow,'entry')).join('')+'</div>':'<div class="box empty">Nenhum IN encontrado.</div>';
 const rtdRows=()=>phaseRows(0).filter(r=>r.s>=4||r.s===-2);
 const step=r=>r.s===-2?5:r.s-4;
 const sub=labels.concat(rtdRows().some(r=>r.s===-2)?['Conferir retorno']:[]);
 const section=(title,n)=>'<div class="row sectiontitle"><h2>'+title+' <span class="count">'+n+'</span></h2>'+switchView()+'</div>';
 function intake(){
    const a=phaseRows(0), rt=rtdRows(), exp=a.filter(r=>r.s<4 && r.s!==-2);
    const dispatch=stages[0].slice(0,4).map((label,i)=>{
        const set=exp.filter(r=>r.s===i);
        return '<div class="dispatch"><div class="row"><span>'+label+'</span><span class="count">'+set.length+'</span></div>'+cards(set)+'</div>';
    }).join('')+cards(exp.filter(r=>r.s<0));
    const steps=sub.map((label,i)=>{
        const n=rt.filter(r=>step(r)===i).length;
        return btn('b'+i,'<span class="label">'+label+'</span><span class="bar"><i style="--w:'+100*n/(rt.length||1)+'%;--a:'+(stepColors[i]||'#ad6827')+'"></i></span><strong>'+n+'</strong>'+arrow,'rbox');
    }).join('');
    const results=['Intimado','Não intimado'].map((nome,i)=>{
        const destino=rows.filter(r=>r.outcome===nome);
        return '<div class="autoGroup">'+icon(i?'missed':'confirmed',20)+'<div><strong>'+nome+'</strong><small>'+(i?'Edital · Aguardando pedido':'Consolidação · Purga da mora')+'</small></div><span class="count">'+destino.length+'</span></div>'+
          destino.map(r=>abrirIN(r,'<span>'+esc(r.id)+'</span>'+arrow,'autoLink')).join('');
    }).join('');
    app.innerHTML=section('Esteira de protocolos',a.length)+(mode==='list'?table(a):
        '<div class="intake"><section class="box">'+laneHead(0,'Expedição de Intimação',exp.length)+dispatch+'</section>'+
        '<section class="box">'+laneHead(1,'RTD',rt.length,btn('rtd','Abrir RTD '+icon('next',16)))+'<div class="rboxes">'+steps+'</div><details class="rtorders"><summary>Ver os INs do RTD ('+rt.length+')</summary><div class="incards">'+cards(rt)+'</div></details></section>'+
        '<section class="box outcomes">'+laneHead(2,'Resultado')+'<p class="muted">Encaminhamentos confirmados pelo RTD</p>'+results+'</section></div>');
 }
 function rtdBoard(){
    const a=rtdRows(), chosen=bucket<0?a:a.filter(r=>step(r)===bucket);
    app.innerHTML=section(sub[bucket]||'Etapas do RTD',chosen.length)+(mode==='list'||bucket>=0?table(chosen):
        '<div class="board" style="--n:'+sub.length+'">'+sub.map((label,i)=>{
            const set=a.filter(r=>step(r)===i);
            return '<section class="column" style="--tone:'+(stepColors[i]||'#ad6827')+'">'+btn('b'+i,'<span>'+label+'</span><span class="count">'+set.length+'</span>','colhead')+(cards(set)||'<p class="muted">Sem protocolos</p>')+'</section>';
        }).join('')+'</div>');
 }
 function fase(){
    const a=phaseRows(phase);
    const titulos=stages[phase].concat(a.some(r=>r.s<0)?['Conferir']:[]);
    const sets=titulos.map((_,i)=>a.filter(r=>(r.s<0?stages[phase].length:r.s)===i));
    const lista=sets[stage]||a;
    app.innerHTML=section(titulos[stage]||'Esteira de protocolos',lista.length)+(mode==='list'||stage>=0?table(lista):
        '<div class="intake workflow phases'+sets.length+'">'+sets.map((set,i)=>
            '<section class="box">'+laneHead(i,titulos[i],set.length,btn(page+'s'+i,'Ver lista '+icon('next',14)))+'<div class="incards">'+(cards(set)||'<div class="vacant">Sem INs</div>')+'</div></section>').join('')+'</div>');
 }
 const titulos={home:'Intimações',dates:'Agenda de prazos',late:'Prazos vencidos',today:'Vencem hoje',all:'Todos os INs',trash:'Lixeira',search:'Resultados',rtd:'RTD'};
 const areaRtd=page==='rtd'||bucket>=0;
 const titulo=titulos[page]||sub[bucket]||names[phase];
 const crumb=document.getElementById('in-crumb');
 crumb.innerHTML=page==='home'?'':btn('home','Intimações')+arrow+
    (areaRtd?btn('p0','Intimação')+arrow:'')+(bucket>=0?btn('rtd','RTD')+arrow:'')+'<span>'+titulo+'</span>';
 document.getElementById('in-heading').textContent=titulo;
 document.getElementById('in-sub').textContent=page==='home'?'Acompanhe os pedidos por fase e andamento.':'Selecione um IN para abrir o resumo.';
 const cal=document.getElementById('in-cal');
 cal.innerHTML=icon('cal')+'Prazos ('+dates().length+')';
 cal.classList.toggle('hasLate',dates().some(old));
 document.getElementById('in-search-icon').innerHTML=icon('search');
 const trash=document.querySelector('[data-lixeira-intimacoes]');
 if(trash)trash.innerHTML=icon('bin')+(lixeira?'Voltar às intimações':'Lixeira');
 deadlineBar(page==='home'?'home':phase>=0?'phase':'');
 if(page==='home') home();
 else if(areaRtd)rtdBoard();
 else if(phase===0)intake();
 else if(phase>=0)fase();
 else app.innerHTML=table(page==='late'?dates().filter(old):page==='today'?dates().filter(sameDay):page==='dates'?dates():rows);
 const painel=document.getElementById('in-painel');
 painel.onclick=e=>{
    const target=e.target.closest('[data-go],[data-abrir]');
    if(!target)return;
    if(target.dataset.abrir)return abrir(target.dataset.abrir,target);
    const go=target.dataset.go;
    if(go.startsWith('open'))return abrir(rows[Number(go.slice(4))].key,target);
    if(go==='home'||go==='dates'){
        document.getElementById('busca-intimacao').value='';
        const seletor=document.getElementById('filtro-situacao-intimacao');
        seletor.value='TODAS';
        tela=go;mode='board';
        if(lixeira)trash?.click();
        else seletor.dispatchEvent(new Event('change'));
        return;
    }
    if(go==='board'||go==='list'){
        mode=go;tela=areaRtd?'rtd':'p'+phase;
    } else {tela=go;mode='board'}
    mostrarEsteira(itens,lixeira,abrir,filtrando);
 };
 chave=atual;
}
