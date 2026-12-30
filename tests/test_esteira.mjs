import test from 'node:test';
import assert from 'node:assert/strict';
import {classificarIN, prazoInformado} from '../backend/static/js/esteira.js';

const agora = Date.parse('2026-12-30T14:00:00Z');
const pedido = (protocolo, positivo) => ({
    protocolo, consultadoEm:'2026-12-30T13:00:00Z', vinculo:'ENVIO_AERI',
    dados:{Situacao:'Concluído',DiligenciaPositiva:positivo,ValorOrcamento:'174,16'}
});
const inRTD = (...rtd) => classificarIN({fase:'INTIMACAO', rtd},agora);
test('destino somente por resultado explícito e unânime',()=>{
    assert.equal(inRTD(pedido('1',true),pedido('2',true)).fase,2);
    assert.equal(inRTD(pedido('1',false)).fase,1);
    assert.equal(inRTD(pedido('1',true),pedido('2',false)).etapa,-2);
    assert.equal(inRTD(pedido('1',null)).etapa,-2);
    for (const p of [{pendente:true},{erro:'timeout'},{consultadoEm:'2025-01-01'},{vinculo:'CONFLITO'}])
        assert.equal(inRTD({...pedido('1',true), ...p}).etapa,-2);
});
test('orçamento, pagamento e diligências parciais não concluem o IN',()=>{
    const etapa = (Situacao,ValorOrcamento) => inRTD(pedido('1',true),
        {...pedido('2',false),dados:{Situacao,ValorOrcamento}}).etapa;
    assert.equal(etapa('Orçamento',0),4);
    assert.equal(etapa('Orçamento',150),5);
    assert.equal(etapa('Aguardando pagamento'),6);
    assert.equal(etapa('Aguardando registro'),7);
    assert.equal(etapa('Cancelado'),-2);
});
test('classificação e prazos não modificam o cadastro',()=>{
    const item=Object.freeze({fase:'EDITAL',nomeAndamento:'Aguardando 15 dias úteis – 04/jan',ultimoAndamento:'2026-12-30'});
    assert.equal(prazoInformado(item),'2027-01-04');
    assert.equal(prazoInformado({...item,dataCertificacao:'2027-01-05'}),'2027-01-05');
    assert.equal(prazoInformado({...item,nomeAndamento:'Prazo 31/fev'}),null);
    assert.equal(classificarIN(item).etapa,5);
    assert.equal(classificarIN({...item,nomeAndamento:'Desistência com valores a devolver'}).fase,3);
    assert.equal(classificarIN({...item,nomeAndamento:'Aguardando cumprir exigência'}).fase,4);
});
