// Metadados apenas: o PDF permanece no executor da serventia.
export async function sha256ArquivoRtd(arquivo) {
    const hash = await crypto.subtle.digest('SHA-256', await arquivo.arrayBuffer());
    return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
}

function esperarPadrao(ms, signal) {
    return new Promise((resolve, reject) => {
        const abortar = () => { clearTimeout(timer); reject(new DOMException('Operação interrompida', 'AbortError')); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abortar); resolve(); }, ms);
        if (signal?.aborted) return abortar();
        signal?.addEventListener('abort', abortar, {once:true});
    });
}

export async function acompanharRtdLocal(consultar, finais, {signal, esperar=esperarPadrao, tentativas=90, onStatus=()=>{}}={}) {
    for (let n=0; n<tentativas; n++) {
        if (signal?.aborted) throw new DOMException('Operação interrompida', 'AbortError');
        const dados = await consultar();
        onStatus(dados);
        if (finais.includes(dados.estado) || ['FALHA','EXPIRADO','INCERTO','RECUSADO','FALHA_ARQUIVO','FALHA_VALIDACAO','CRIADO_REVISAR'].includes(dados.estado)) return dados;
        await esperar(2000, signal);
    }
    throw new Error('O trabalho continua registrado. Confira o histórico ou tente acompanhar novamente; não será feito reenvio automático.');
}

const post = (dados, signal) => ({method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(dados), signal});

export async function prepararPdfLocal(requisitar, intimacao, arquivo, opcoes={}) {
    const sha256 = await sha256ArquivoRtd(arquivo);
    const registro = await requisitar('/api/rtd-intimacoes/local/preparacoes', post({intimacao_id:intimacao, sha256, tamanho:arquivo.size}, opcoes.signal));
    const resultado = await acompanharRtdLocal(() => requisitar(`/api/rtd-intimacoes/local/preparacoes/${registro.preparacao_id}`, {signal:opcoes.signal}), ['PRONTO'], opcoes);
    if (resultado.estado !== 'PRONTO') throw new Error(resultado.erro || 'Não foi possível verificar o PDF pelo executor local.');
    return {id:registro.preparacao_id, dados:resultado.dados || {}};
}

export async function enviarRtdLocal(requisitar, dados, opcoes={}) {
    // Uma única escrita por chamada, sempre com a mesma chave em tentativas manuais.
    const resultado = await requisitar('/api/rtd-intimacoes/local/envios', post({...dados, confirmado:true}));
    if (!['AGUARDANDO_EXECUTOR','ENVIANDO'].includes(resultado.estado)) return resultado;
    return acompanharRtdLocal(() => requisitar(`/api/rtd-intimacoes/local/envios/registro/${resultado.id}`), ['CRIADO','HOMOLOGACAO_OK'], opcoes);
}
