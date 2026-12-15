// Navegador local isolado. A aprovação usa dados fictícios e nenhuma API de produção.
const {chromium} = require('playwright');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const fonte = spawnSync(process.env.AERI_PYTHON, ['-B','-X','utf8','-c',
    'import json; from backend.app.gerador_notas.servico import catalogo_para_tela; print(json.dumps(catalogo_para_tela()))'],
    {cwd:root, encoding:'utf8'});
assert.equal(fonte.status, 0, fonte.stderr);
const catalogo = JSON.parse(fonte.stdout);
const pendencia = 'requerimento-nao-apresentado';
const idSolicitacao = '10000000-0000-4000-8000-000000000001';
let exigeContato = true, novaNota = null, aprovada = false, salvas = 0;
let expirou = false, geracoes = 0;
let previasRestritasAntesDeAprovar = 0;
const erros = [];

async function preparar(b, podeSupervisionar) {
    const page = await b.newPage({viewport:{width:1366,height:920}});
    page.on('pageerror', err => erros.push(err.message));
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'notas-tratativa.invalid') return route.abort();
        const json = (valor,status=200) => route.fulfill({status,contentType:'application/json',body:JSON.stringify(valor)});
        const req = route.request();
        if (url.pathname === '/') {
            const h = fs.readFileSync(path.join(root,'backend/templates/index.html'),'utf8')
                .replace(/\{%\s*include\s+['"]([^'"]+)['"]\s*%\}/g, (_,n) => fs.readFileSync(path.join(root,'backend/templates',n),'utf8'))
                .replace(/<script type="module" src="\/static\/js\/app.js[^"]*"><\/script>/,
                    '<script type="module">import {iniciarGeradorNotas,configurarAcessoGeradorNotas} from "/static/js/gerador_notas.js";'
                    + 'import {definirCsrfToken} from "/static/js/api.js?v=20260902-arquivo-v1";definirCsrfToken("csrf-teste");'
                    + 'document.getElementById("splash-aeri").remove();document.body.classList.remove("splash-active","auth-pending");'
                    + 'document.querySelectorAll(".page").forEach(e=>e.classList.toggle("active",e.id==="page-geradornotas"));'
                    + 'document.querySelectorAll(".nav-item").forEach(e=>e.classList.toggle("active",e.dataset.page==="geradornotas"));'
                    + 'iniciarGeradorNotas();configurarAcessoGeradorNotas(true,"teste-' + podeSupervisionar + '");</script>');
            return route.fulfill({contentType:'text/html; charset=utf-8',body:h});
        }
        if (url.pathname === '/api/gerador-notas/catalogo') {
            return json({...catalogo,pode_supervisionar:podeSupervisionar,
                exigencias:catalogo.exigencias.map(e => ({...e,resolucao_direta:e.id === pendencia && exigeContato}))});
        }
        if (url.pathname === '/api/gerador-notas/consultar-protocolo') return json({titulo:'',protocolo:'999001'});
        if (url.pathname === '/api/gerador-notas/previa') {
            const carga = req.postDataJSON();
            const restrito = exigeContato && carga.itens.some(i=>i.exigencia===pendencia);
            const liberado = aprovada && !expirou && JSON.stringify(carga)===JSON.stringify(novaNota);
            if (restrito && !liberado) {
                previasRestritasAntesDeAprovar++;
                return json({detail:'Esta nota exige liberação da supervisão.'},409);
            }
            return json({html:'<p>Prévia de teste</p>',faltando:[]});
        }
        if (url.pathname === '/api/gerador-notas/gerar') {
            geracoes++;
            const igual = JSON.stringify(req.postDataJSON()) === JSON.stringify(novaNota);
            if (exigeContato && !(aprovada && igual)) return json({detail:'A nota exige liberação da supervisão.'},409);
            return json({resumo_incluido:true, arquivo:'nota-teste.docx', conteudo:'UEsDBA==', nao_revisadas:[]});
        }
        if (url.pathname === '/api/gerador-notas/tratativa/solicitacoes') {
            if (req.method() === 'POST') {
                assert.equal(req.headers()['x-csrf-token'], 'csrf-teste');
                const carga = req.postDataJSON();
                if (JSON.stringify(carga) !== JSON.stringify(novaNota)) aprovada = false;
                novaNota = carga;
                return json({id:idSolicitacao,estado:aprovada?'APROVADA':'PENDENTE'});
            }
            return json(novaNota && !aprovada
                ? [{id:idSolicitacao,usuario:'escrevente-teste',protocolo:'999001',pendencias:[pendencia]}] : []);
        }
        if (url.pathname.endsWith('/solicitacoes/'+idSolicitacao)) {
            if (req.method() === 'GET') {
                assert(!podeSupervisionar);
                assert.equal(req.headers()['x-aeri-background'], '1');
                return json({estado:expirou ? 'EXPIRADA' : aprovada ? 'APROVADA' : 'PENDENTE'});
            }
            assert(podeSupervisionar);
            aprovada = req.postDataJSON().aprovar === true;
            return json({estado:'APROVADA'});
        }
        if (url.pathname.endsWith('/tratativa/'+pendencia)) {
            assert(podeSupervisionar && req.method() === 'PUT');
            exigeContato = req.postDataJSON().exige_contato;
            salvas++;
            return json({id:pendencia,resolucao_direta:exigeContato});
        }
        if (url.pathname.startsWith('/static/')) {
            const f=path.resolve(root,'backend','.'+url.pathname);
            if(!f.startsWith(path.join(root,'backend/static')+path.sep)||!fs.existsSync(f))return route.abort();
            return route.fulfill({contentType:f.endsWith('.css')?'text/css':f.endsWith('.png')?'image/png':'text/javascript',body:fs.readFileSync(f)});
        }
        return route.abort();
    });
    await page.goto('https://notas-tratativa.invalid/');
    await page.locator('#gn-editor').waitFor({state:'visible'});
    return page;
}

(async()=>{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try {
        const editor=await preparar(browser,false);
        assert(await editor.locator('[data-gn-aba=tratativa]').isHidden());
        await editor.locator('#gn-titulo').fill('Averbação fictícia');
        await editor.locator('#gn-protocolo').fill('999001');
        await editor.locator('#gn-filtro').fill('Requerimento');
        const comum=editor.locator('[data-gn-exigencia="requerimento-dado-incorreto"]');
        const restrita=editor.locator('[data-gn-exigencia="'+pendencia+'"]');
        await comum.check();
        await editor.locator('#gn-previa').getByText('Prévia de teste').waitFor({state:'visible'});
        await restrita.check();
        const dialogo=editor.getByRole('dialog',{name:'Antes de gerar a nota'});
        assert(await dialogo.isVisible(),'abrir o aviso no próprio clique da pendência');
        const caixa=await dialogo.boundingBox();
        const tela=editor.viewportSize();
        assert(Math.abs(caixa.x + caixa.width/2 - tela.width/2)<3);
        assert(Math.abs(caixa.y + caixa.height/2 - tela.height/2)<3);
        assert.doesNotMatch(await editor.locator('#gn-previa').textContent(),/Prévia de teste/);
        await dialogo.getByRole('button',{name:'Vou entrar em contato'}).click();
        // O evento nativo close é entregue depois do clique.
        await editor.waitForFunction(id=>!document.querySelector('[data-gn-exigencia="'+id+'"]')?.checked,pendencia);
        assert(await comum.isChecked());
        assert(!(await restrita.isChecked()));
        await editor.locator('#gn-previa').getByText('Prévia de teste').waitFor({state:'visible'});
        await restrita.check();
        const pasta=path.join(root,'.tmp/notas-tratativa');
        fs.mkdirSync(pasta,{recursive:true});
        await editor.screenshot({path:path.join(pasta,'aviso-antes-da-previa.png')});
        await dialogo.getByRole('button',{name:'Tentativa sem êxito, seguir com a nota'}).click();
        await comum.uncheck();
        await editor.locator('[data-gn-campo="tipo_requerimento"]').fill('atualização cadastral de teste');
        assert.match(await editor.locator('#gn-tratativa-texto').textContent(),/contato antes de emitir/);
        assert(await editor.locator('#gn-gerar').isDisabled(), 'DOCX deve ficar bloqueado antes da liberação');
        await editor.locator('#gn-solicitar-liberacao').click();
        await editor.getByRole('button',{name:'Aguardando aprovação',exact:true}).waitFor({state:'visible'});
        assert(await editor.locator('#gn-solicitar-liberacao').isDisabled());
        assert(await editor.locator('#gn-gerar').isDisabled());
        assert.match(await editor.locator('#gn-previa').textContent(),/Prévia bloqueada/);
        const supervisor=await preparar(browser,true);
        await supervisor.locator('[data-gn-aba=tratativa]').click();
        await supervisor.getByText('Protocolo 999001').waitFor({state:'visible'});
        await supervisor.locator('#gn-tratativa').screenshot({path:path.join(pasta,'supervisao.png')});
        await supervisor.getByRole('button',{name:'Liberar por 20 minutos'}).click();
        await supervisor.getByText(/Nenhuma solicitação aguardando/).waitFor({state:'visible'});
        await editor.getByRole('button',{name:'Aprovação recebida',exact:true}).waitFor({state:'visible'});
        assert(await editor.locator('#gn-gerar').isEnabled());
        await editor.locator('#gn-previa').getByText('Prévia de teste').waitFor({state:'visible'});
        assert.equal(await editor.locator('#gn-titulo').inputValue(),'Averbação fictícia');
        assert.equal(await editor.locator('#gn-protocolo').inputValue(),'999001');
        assert.equal(await editor.locator('[data-gn-campo="tipo_requerimento"]').inputValue(),'atualização cadastral de teste');
        assert.equal(geracoes,0,'aprovação não dispara um download');
        const download=editor.waitForEvent('download');
        await editor.locator('#gn-gerar').click();
        assert.equal((await download).suggestedFilename(),'nota-teste.docx');
        await editor.locator('#gn-modal-ok').click();
        await editor.locator('#gn-titulo').fill('Outro rascunho');
        assert(await editor.locator('#gn-gerar').isDisabled());
        assert.match(await editor.locator('#gn-previa').textContent(),/Prévia bloqueada/);
        assert(await editor.locator('#gn-solicitar-liberacao').isEnabled());
        await editor.locator('#gn-titulo').fill('Averbação fictícia');
        assert(await editor.locator('#gn-gerar').isDisabled());
        // O mesmo pedido pode ser retomado sem novo registro no servidor.
        await editor.locator('#gn-solicitar-liberacao').click();
        await editor.getByRole('button',{name:'Aprovação recebida',exact:true}).waitFor({state:'visible'});
        await editor.locator('#gn-previa').getByText('Prévia de teste').waitFor({state:'visible'});
        expirou = true;
        await editor.getByText(/A liberação expirou/).waitFor({state:'visible'});
        assert(await editor.locator('#gn-gerar').isDisabled());
        assert.match(await editor.locator('#gn-previa').textContent(),/Prévia bloqueada/);
        assert.equal(previasRestritasAntesDeAprovar,0);
        assert(await editor.locator('#gn-solicitar-liberacao').isEnabled());
        await supervisor.locator('#gn-tratativa-filtro').fill('Requerimento não apresentado');
        await supervisor.locator('[data-gn-regra="'+pendencia+'"]').uncheck();
        await supervisor.getByText('Regra de tratativa atualizada.').waitFor({state:'visible'});
        assert.equal(salvas,1);
        assert.deepEqual(erros,[]);
        console.log('OK: navegador conferiu aviso, solicitação, aprovação, bloqueio ao editar e configuração por supervisão.');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
