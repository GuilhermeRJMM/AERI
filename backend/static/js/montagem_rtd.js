import {escaparHtml as esc} from './util.js';

// Montagem em memória: os originais nunca são modificados.
const MAX_BYTES=25*1024*1024;
async function readPart(file){
 const {PDFDocument,PDFName,PDFDict}=PDFLib;
 if(!file.size||file.size>MAX_BYTES)throw Error('Use arquivos PDF de até 25 MB.');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')throw Error('O arquivo não é um PDF.');
 let doc;
 try{doc=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true})}
 catch{throw Error('Não foi possível ler o PDF. Confira se está íntegro e sem senha.')}
 const count=doc.getPageCount();
 if(!count||count>200)throw Error('Use documentos de 1 a 200 páginas.');
 const n=PDFName.of;
 let signed=false;
 for(const [,obj] of doc.context.enumerateIndirectObjects()){
  if(!(obj instanceof PDFDict))continue;
  if(obj.has(n('ByteRange'))||String(obj.get(n('FT')))==='/Sig')signed=true;
  if(obj.has(n('XFA'))||obj.has(n('JS'))||obj.has(n('EmbeddedFiles'))||
    ['/JavaScript','/Launch','/SubmitForm','/ImportData','/GoToR'].includes(String(obj.get(n('S')))))
    throw Error('PDF com conteúdo interativo. Use uma cópia estática.');
 }
 return {file,bytes,count,signed}
}
async function joinParts(parts){
 if(!parts.length)throw Error('Adicione os documentos primeiro.');
 if(parts.length===1)return parts[0].bytes;
 const {PDFDocument,PDFName}=PDFLib,output=await PDFDocument.create();
 for(const part of parts){
  const doc=await PDFDocument.load(part.bytes,{updateMetadata:false});
  const form=doc.catalog.get(PDFName.of('AcroForm'));
  if(form){
   try{doc.getForm().flatten({updateFieldAppearances:false})}
   catch{throw Error('Não foi possível preservar os campos do formulário. Exporte uma cópia estática antes de juntar.')}
  }
  const pages=await output.copyPages(doc,doc.getPageIndices());
  for(const page of pages){
   page.node.delete(PDFName.of('AA'));
   output.addPage(page);
  }
 }
 const bytes=await output.save();
 if(bytes.length>MAX_BYTES)throw Error('O PDF final ultrapassa 25 MB. Reduza o tamanho dos documentos.');
 if((await PDFDocument.load(bytes)).getPageCount()!==parts.reduce((n,p)=>n+p.count,0))throw Error('Confira a quantidade de páginas.');
 return bytes
}
function sameFile(a,b){
 return a.bytes.length===b.bytes.length&&a.bytes.every((v,i)=>v===b.bytes[i])
}

export function iniciarMontagem() {
    const painel = document.querySelector('#montagem-rtd');
    const input = painel.querySelector('input');
    const lista = painel.querySelector('ol');
    const status = painel.querySelector('[role=status]');
    const baixar = painel.querySelector('[data-pdf=baixar]');
    const final = document.querySelector('#rtd-arquivo-notificacao');
    let partes = [], versao = 0, ocupado = false;

    function render() {
        const total = partes.reduce((s,p)=>s+p.count,0);
        input.disabled = ocupado;
        baixar.disabled = ocupado || partes.length < 2;
        baixar.textContent = 'Baixar PDF para assinar' + (total ? ' · ' + total + ' pág.' : '');
        lista.innerHTML = partes.map(({file,count,signed},i) => {
            const botao = (acao,nome,desativado=false) =>
                `<button type="button" data-pdf="${acao}" data-i="${i}" ${ocupado||desativado?'disabled':''} aria-label="${nome} arquivo ${i+1}">${nome}</button>`;
            return `<li><span>${i+1}. ${esc(file.name)} · ${count} pág.${signed?' · Campo de assinatura detectado':''}</span>
                ${botao('subir','Subir',!i)}${botao('descer','Descer',i===partes.length-1)}${botao('remover','Remover')}</li>`;
        }).join('');
    }
    function limpar() {
        versao++;
        partes = [];
        ocupado = false;
        painel.open = false;
        input.value = status.textContent = '';
        painel.hidden = final.disabled || !!final.files.length;
        render();
    }
    async function executar(acao) {
        if (ocupado || final.disabled || final.files.length) return;
        const atual = versao;
        ocupado = true;
        status.textContent = 'Preparando arquivos…';
        render();
        try {
            await import('../vendor/pdf-lib-1.17.1.min.js');
            if (versao === atual) await acao(()=>versao === atual);
        } catch (e) {
            if (versao === atual) status.textContent = 'Não foi possível montar o PDF. ' + e.message;
        } finally {
            if (versao === atual) { ocupado=false; render(); }
        }
    }
    input.addEventListener('change', () => {
        const arquivos = [...input.files];
        input.value = '';
        if (!arquivos.length) return;
        executar(async ativo => {
            const novas = [...partes];
            if (novas.length + arquivos.length > 30 ||
                [...novas.map(p=>p.file), ...arquivos].reduce((s,f)=>s+f.size,0)>MAX_BYTES)
                throw Error('Use até 30 arquivos e 25 MB no total.');
            for (const file of arquivos) {
                const p = await readPart(file);
                if (!ativo()) return;
                if (novas.some(a=>sameFile(a,p))) throw Error('PDF repetido: ' + file.name + '. Selecione apenas os arquivos novos.');
                novas.push(p);
                if (novas.reduce((s,a)=>s+a.count,0)>200) throw Error('Limite de 200 páginas no total.');
            }
            partes = novas;
            status.textContent = 'Confira a ordem. Assinaturas dos originais não são transferidas para o novo PDF.';
        });
    });
    lista.addEventListener('click', e => {
        const b = e.target.closest('[data-i]');
        if (!b || ocupado || b.disabled) return;
        const i = Number(b.dataset.i);
        const j = i + (b.dataset.pdf==='subir'?-1:1);
        if (b.dataset.pdf==='remover') partes.splice(i,1);
        else [partes[i],partes[j]]=[partes[j],partes[i]];
        status.textContent = 'Lista alterada. Baixe novamente antes de assinar.';
        render();
    });
    baixar.addEventListener('click', () => {
        if (partes.length < 2 || (partes.some(p=>p.signed) &&
            !confirm('Há campos de assinatura. O novo PDF não preserva as assinaturas digitais. Guarde os originais e assine o novo arquivo. Continuar?'))) return;
        executar(async ativo => {
            const bytes = await joinParts(partes);
            if (!ativo()) return;
            const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'Documentos RTD - para assinar.pdf';
            link.click();
            setTimeout(()=>URL.revokeObjectURL(url),60000);
            status.textContent = 'PDF montado. Assine antes de selecionar o arquivo final abaixo.';
        });
    });
    final.addEventListener('change', limpar);
    return limpar;
}
