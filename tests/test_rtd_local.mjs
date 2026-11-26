import assert from 'node:assert/strict';
import {sha256ArquivoRtd, acompanharRtdLocal, prepararPdfLocal, enviarRtdLocal} from '../backend/static/js/rtd_local.js';
const arquivo = new Blob(['%PDF-1.7 original']);
assert.match(await sha256ArquivoRtd(arquivo), /^[a-f0-9]{64}$/);
let consultas = 0;
assert.equal((await acompanharRtdLocal(async () => ({estado: ++consultas === 2 ? 'PRONTO' : 'LENDO'}), ['PRONTO'], {esperar:async()=>{}, tentativas:3})).estado, 'PRONTO');
let escritas = 0;
const requisitar = async (url, opcoes) => {
    if (opcoes) { escritas++; assert.equal(JSON.parse(opcoes.body).confirmado, true); return {estado:'AGUARDANDO_EXECUTOR', id:'envio'}; }
    return {estado:'CRIADO',protocolo:'12345678901234567'};
};
assert.equal((await enviarRtdLocal(requisitar, {chave_operacao:'chave'}, {esperar:async()=>{}})).estado, 'CRIADO');
assert.equal(escritas, 1);
await assert.rejects(() => acompanharRtdLocal(async()=>({estado:'LENDO'}), ['PRONTO'], {esperar:async()=>{}, tentativas:2}), /continua|histórico/i);
assert.equal((await acompanharRtdLocal(async()=>({estado:'INCERTO'}), ['CRIADO'], {esperar:async()=>{}})).estado, 'INCERTO');
let urls = [];
const preparar = async (url, opcoes) => {
    urls.push(url);
    if (opcoes?.method === 'POST') { const dados=JSON.parse(opcoes.body); assert.equal(dados.tamanho, arquivo.size); assert.equal(dados.sha256, await sha256ArquivoRtd(arquivo)); return {preparacao_id:'prep'}; }
    return {estado:'PRONTO', dados:{devedores:[]}};
};
assert.equal((await prepararPdfLocal(preparar, 'in', arquivo, {esperar:async()=>{}})).id, 'prep');
assert.ok(urls.every(url=>url.startsWith('/api/rtd-intimacoes/local/')));
console.log('RTD local: hash, polling limitado, uma única escrita e resultado incerto sem repetição aprovados.');
