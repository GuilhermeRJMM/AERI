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
let exigeContato = true, novaNota = null, aprovada = false, salvas = 0;
let expirou = false, geracoes = 0;
let validadeTeste = 1200;
let previasRestritasAntesDeAprovar = 0;
const erros = [];

async function preparar(b, podeSupervisionar, legado=false) {
    const page = await b.newPage({viewport:{width:1366,height:920}});
    page.on('pageerror', err => erros.push(err.message));
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'notas-tratativa.invalid') return route.abort();
        const json = (valor,status=200) => route.fulfill({status,contentType:'application/json',body:JSON.stringify(valor)});
        const req = route.request();
        if (url.pathname === '/api/gerador-notas/interface') {
            return route.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(root,'backend/private/gerador_notas/index.html'),'utf8')});
        }
        if (url.pathname === '/api/sessao') return json({csrfToken:'csrf-teste'});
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
        if (url.pathname.endsWith('/tratativa/autorizar')) {
            assert.equal(req.method(), 'POST');
            assert.equal(req.headers()['x-csrf-token'], 'csrf-teste');
            assert(!podeSupervisionar);
            const {nota, supervisor, senha, codigoMfa} = req.postDataJSON();
            assert.equal(supervisor, 'supervisor.teste');
            assert.equal(nota.senha, undefined);
            if (senha !== 'senha-do-teste') return json({detail:'Credenciais de supervisão inválidas.'},422);
            if (codigoMfa !== '987654') return json({detail:'Digite novamente a senha e informe o código do autenticador.'},428);
            novaNota = nota;
            aprovada = true;
            return json({estado:'APROVADA',validade_segundos:validadeTeste});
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
    await page.goto('https://notas-tratativa.invalid/' + (legado ? 'api/gerador-notas/interface' : ''));
    await page.locator(legado ? '#especie option' : '#gn-editor').first().waitFor({state:legado ? 'attached' : 'visible'});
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
        await editor.locator('#gn-abrir-autorizacao').click();
        const autorizacao=editor.getByRole('dialog',{name:'Autorização da supervisão'});
        assert(await autorizacao.isVisible());
        assert.equal(await autorizacao.locator('input[type=password]').count(),1);
        assert(await editor.locator('#gn-gerar').isDisabled());
        assert.match(await editor.locator('#gn-previa').textContent(),/Prévia bloqueada/);
        await autorizacao.screenshot({path:path.join(pasta,'supervisao-senha.png')});
        await autorizacao.getByRole('button',{name:'Voltar ao rascunho'}).click();
        assert(await autorizacao.isHidden());
        assert(await editor.locator('#gn-gerar').isDisabled());
        await editor.locator('#gn-abrir-autorizacao').click();
        const usuario=autorizacao.getByLabel('Usuário da supervisão');
        const senha=autorizacao.getByLabel('Senha da supervisão');
        const liberar=autorizacao.getByRole('button',{name:'Liberar este rascunho'});
        await usuario.fill('supervisor.teste');
        await senha.fill('senha-incorreta');
        await liberar.click();
        await autorizacao.getByRole('alert').getByText('Credenciais de supervisão inválidas.').waitFor();
        assert.equal(await editor.locator('#gn-supervisao-senha').inputValue(),'');
        assert(await editor.locator('#gn-gerar').isDisabled());
        await senha.fill('senha-do-teste');
        await liberar.click();
        const codigo=autorizacao.getByLabel('Código do autenticador');
        await codigo.waitFor();
        assert.equal(await senha.inputValue(),'');
        assert(await editor.locator('#gn-gerar').isDisabled());
        await senha.fill('senha-do-teste');
        await codigo.fill('987654');
        await liberar.click();
        await editor.getByRole('button',{name:'Autorizada pela supervisão',exact:true}).waitFor({state:'visible'});
        assert(await autorizacao.isHidden());
        assert.equal(await editor.locator('#gn-supervisao-senha').inputValue(),'');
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
        assert(await editor.locator('#gn-abrir-autorizacao').isEnabled());
        await editor.locator('#gn-titulo').fill('Averbação fictícia');
        assert(await editor.locator('#gn-gerar').isDisabled());
        validadeTeste = 2;
        await editor.locator('#gn-abrir-autorizacao').click();
        await usuario.fill('supervisor.teste');
        await senha.fill('senha-do-teste');
        await liberar.click();
        await codigo.waitFor();
        await senha.fill('senha-do-teste');
        await codigo.fill('987654');
        await liberar.click();
        await editor.getByRole('button',{name:'Autorizada pela supervisão',exact:true}).waitFor({state:'visible'});
        await editor.getByText(/A autorização expirou/).waitFor({state:'visible'});
        expirou = true;
        assert(await editor.locator('#gn-gerar').isDisabled());
        assert.match(await editor.locator('#gn-previa').textContent(),/Prévia bloqueada/);
        assert.equal(previasRestritasAntesDeAprovar,0);
        assert(await editor.locator('#gn-abrir-autorizacao').isEnabled());
        const supervisor=await preparar(browser,true);
        await supervisor.locator('[data-gn-aba=tratativa]').click();
        assert(await supervisor.getByText('Atualizar solicitações').isHidden());
        await supervisor.locator('#gn-tratativa-filtro').fill('Requerimento não apresentado');
        await supervisor.locator('[data-gn-regra="'+pendencia+'"]').uncheck();
        await supervisor.getByText('Regra de tratativa atualizada.').waitFor({state:'visible'});
        assert.equal(salvas,1);
        exigeContato = true; expirou = false; validadeTeste = 1200;
        const legado = await preparar(browser,false,true);
        await legado.locator('#titulo').fill('Averbação fictícia no editor legado');
        await legado.locator('#protocolo').fill('999002');
        await legado.locator('#filtro').fill('Requerimento não apresentado');
        await legado.getByRole('checkbox',{name:/Requerimento não apresentado/}).check();
        assert(await legado.locator('#gerar').isDisabled());
        await legado.locator('#abrir-autorizacao').click();
        const dialogoLegado = legado.getByRole('dialog',{name:'Autorização da supervisão'});
        await dialogoLegado.getByLabel('Usuário da supervisão').fill('supervisor.teste');
        await dialogoLegado.getByLabel('Senha da supervisão').fill('senha-do-teste');
        await dialogoLegado.getByRole('button',{name:'Liberar este rascunho'}).click();
        const codigoLegado = dialogoLegado.getByLabel('Código do autenticador');
        await codigoLegado.waitFor();
        await dialogoLegado.getByLabel('Senha da supervisão').fill('senha-do-teste');
        await codigoLegado.fill('987654');
        await dialogoLegado.getByRole('button',{name:'Liberar este rascunho'}).click();
        await legado.locator('#previa').getByText('Prévia de teste').waitFor();
        assert(await legado.locator('#gerar').isEnabled());
        await legado.locator('#titulo').fill('Rascunho diferente no editor legado');
        assert(await legado.locator('#gerar').isDisabled());
        assert.equal(previasRestritasAntesDeAprovar,0);
        assert.deepEqual(erros,[]);
        console.log('OK: senha mascarada, erro sem perder nota, MFA, autorização local, download, alteração e expiração.');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
