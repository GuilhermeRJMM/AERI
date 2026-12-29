// Navegador real, API/motor local e dados sintéticos. Rede de produção bloqueada.
const {chromium}=require('playwright'),{spawnSync}=require('child_process');
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'..'),python=process.env.AERI_PYTHON;
if(!python)throw Error('Configure AERI_PYTHON.');
function motor(acao,dados={}) {
    const r=spawnSync(python,['-B','-X','utf8','-c',`import sys,json\nfrom backend.app.gerador_notas.servico import catalogo_para_tela,previa\nd=json.load(sys.stdin)\nprint(json.dumps(catalogo_para_tela() if sys.argv[1]=='catalogo' else previa(d),ensure_ascii=False))`,acao],{cwd:root,input:JSON.stringify(dados),encoding:'utf8'});
    if(r.status!==0)throw Error(r.stderr);return JSON.parse(r.stdout);
}
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});try {
    const p=await b.newPage({viewport:{width:1440,height:1000}}),erros=[],previas=[];let geracoes=0;
    p.on('pageerror',e=>erros.push(e.message));
    await p.route('**/*',async r=>{
        const u=new URL(r.request().url());if(u.hostname!=='notas-ajustes.invalid')return r.abort();
        const json=(v,status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(v)});
        if(u.pathname==='/'){
            let h=fs.readFileSync(path.join(root,'backend/templates/index.html'),'utf8').replace(/\{%\s*include\s+['"]([^'"]+)['"]\s*%\}/g,(_,n)=>fs.readFileSync(path.join(root,'backend/templates',n),'utf8'));
            h=h.replace(/<script type="module" src="\/static\/js\/app.js[^\"]*"><\/script>/,`<script type="module">import {iniciarGeradorNotas,configurarAcessoGeradorNotas} from '/static/js/gerador_notas.js';import {definirCsrfToken} from '/static/js/api.js?v=20260902-arquivo-v1';definirCsrfToken('csrf-teste');document.getElementById('splash-aeri').remove();document.body.classList.remove('splash-active','auth-pending');document.querySelectorAll('.page').forEach(e=>e.classList.remove('active'));document.getElementById('page-geradornotas').classList.add('active');document.querySelectorAll('.nav-item').forEach(e=>e.classList.toggle('active',e.dataset.page==='geradornotas'));iniciarGeradorNotas();configurarAcessoGeradorNotas(true,'pessoa-teste');</script>`);
            return r.fulfill({contentType:'text/html; charset=utf-8',body:h});
        }
        if(u.pathname==='/api/gerador-notas/catalogo')return json(motor('catalogo'));
        if(u.pathname==='/api/gerador-notas/consultar-protocolo'){
            const n=r.request().postDataJSON().protocolo.replace(/\./g,'');
            const titulo={
                '186804':'Averbação de construção',
                '186805':'Escritura pública de venda e compra',
                '186806':'Inventário e partilha',
                '186807':'Escritura pública de compra e venda e doação',
                '186808':'CONTRATO DE INSTRUMENTO PARTICULAR',
                '186809':'Averbação de georreferenciamento',
            }[n];
            return json({protocolo:n,titulo});
        }
        if(u.pathname==='/api/gerador-notas/previa') {
            const d=r.request().postDataJSON();previas.push(d);return json(motor('previa',d));
        }
        if(u.pathname==='/api/gerador-notas/gerar'){geracoes++;return json({},422);}
        if(u.pathname.startsWith('/static/')){
            const f=path.resolve(root,'backend','.'+u.pathname);
            if(!f.startsWith(path.join(root,'backend/static')+path.sep)||!fs.existsSync(f))return r.abort();
            return r.fulfill({contentType:f.endsWith('.css')?'text/css':f.endsWith('.png')?'image/png':'text/javascript',body:fs.readFileSync(f)});
        }return r.abort();
    });
    await p.goto('https://notas-ajustes.invalid/');await p.locator('#gn-editor').waitFor({state:'visible'});
    assert.equal(await p.locator('[data-gn-exigencia]').count(),8);
    await p.locator('#gn-todas-pendencias').click();
    assert.equal(await p.locator('[data-gn-exigencia]').count(),79);
    await p.locator('#gn-protocolo').fill('186808');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value==='CONTRATO DE INSTRUMENTO PARTICULAR');
    assert.match(await p.locator('#gn-contexto-titulo').textContent(),/Ato não identificado.*Somente conferências gerais/);
    assert.equal(await p.locator('[data-gn-exigencia]').count(),8);
    await p.locator('#gn-filtro').fill('geo');
    assert.equal(await p.locator('[data-gn-exigencia]').count(),0);
    await p.locator('#gn-todas-pendencias').click();
    assert(await p.locator('[data-gn-exigencia="geo-area-divergente"]').isVisible());
    await p.locator('#gn-filtro').fill('');
    fs.mkdirSync(path.join(root,'.tmp/notas-ajustes'),{recursive:true});
    await p.locator('#gn-todas-pendencias').click();
    await p.locator('#gn-lista').screenshot({path:path.join(root,'.tmp/notas-ajustes/instrumento-particular.png')});
    await p.locator('#gn-protocolo').fill('186809');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value==='Averbação de georreferenciamento');
    assert(await p.locator('[data-gn-exigencia="geo-area-divergente"]').isVisible());
    assert.equal(await p.locator('[data-gn-exigencia="construcao-sem-habite-se"]').count(),0);
    await p.locator('#gn-protocolo').fill('186804');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value==='Averbação de construção');
    assert(await p.locator('[data-gn-exigencia="construcao-sem-habite-se"]').isVisible());
    assert.equal(await p.locator('[data-gn-exigencia="itbi-nao-apresentado"]').count(),0);
    assert.equal(await p.locator('[data-gn-exigencia="art-area-nao-corresponde"]').count(),0);
    await p.locator('[data-gn-exigencia="construcao-sem-habite-se"]').check();
    const matricula=p.locator('[data-gn-campo="matricula"]');
    assert.equal(await matricula.getAttribute('inputmode'),'numeric');
    await matricula.fill('18.552');assert.equal(await matricula.inputValue(),'18552');
    await matricula.fill('R20');assert.equal(await matricula.inputValue(),'18552');
    assert.equal(await matricula.evaluate(e=>e.checkValidity()),false);
    await p.locator('#gn-gerar').click();assert.equal(geracoes,0);
    await matricula.fill('18552');
    await p.waitForFunction(()=>document.querySelector('.nota-resumo-balao')?.textContent.includes('18.552'));
    assert(await p.locator('#gn-previa').evaluate(e=>e.firstElementChild.classList.contains('nota-resumo')));
    assert.equal(await p.locator('.nota-resumo-balao').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(234, 244, 255)');
    assert.equal(await p.locator('.nota-resumo h2').evaluate(e=>getComputedStyle(e).textAlign),'center');
    assert.deepEqual(await p.locator('.nota-resumo-meta').evaluateAll(es=>es.map(e=>getComputedStyle(e).textAlign)),['center','center']);
    assert.equal(await p.locator('.nota-resumo-recuo').first().evaluate(e=>getComputedStyle(e).textAlign),'left');
    assert.equal(await p.locator('.nota-resumo-balao p').evaluate(e=>getComputedStyle(e).color),'rgb(16, 36, 58)');
    assert.equal(await p.locator('.nota-resumo > p').first().textContent().then(t=>t.includes('Referência conjunta')),false);
    assert(await p.locator('.nota-referencia').isVisible());
    await p.locator('#gn-protocolo').fill('186805');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value==='Escritura pública de venda e compra');
    const itcdIds=['area-divergente-itcd','dare-parcelamento-sem-quitacao','itcd-minuta','sefaz-valor-divergente'];
    const item=id=>p.locator(`[data-gn-exigencia="${id}"]`);
    assert(await p.locator('[data-gn-exigencia="itbi-nao-apresentado"]').isVisible());
    assert.equal(await item('construcao-sem-habite-se').count(),0,'Seleção antiga não vira sugestão de compra e venda');
    assert.match(await p.locator('#gn-contexto-titulo').textContent(),/1 fora das sugestões/);
    await p.locator('#gn-apenas-selecionadas').click();
    assert(await item('construcao-sem-habite-se').isChecked(),'Não apagar seleção anterior');
    assert.match(await item('construcao-sem-habite-se').locator('..').textContent(),/selecionada, fora do filtro do título/);
    await p.locator('#gn-apenas-selecionadas').click();
    for (const id of itcdIds) assert.equal(await item(id).count(),0,`Venda e compra não sugere ${id}`);
    fs.mkdirSync(path.join(root,'.tmp/notas-ajustes'),{recursive:true});
    await p.locator('#gn-editor').screenshot({path:path.join(root,'.tmp/notas-ajustes/venda-e-compra.png')});
    await p.locator('#gn-todas-pendencias').click();
    assert(await item('itcd-minuta').isVisible(),'Catálogo completo oferece opção manual');
    await p.locator('#gn-protocolo').fill('186806');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value==='Inventário e partilha');
    for (const id of itcdIds) assert(await item(id).isVisible(),`Inventário sugere ${id}`);
    assert.equal(await item('itbi-nao-apresentado').count(),0);
    await p.locator('#gn-protocolo').fill('186807');
    await p.waitForFunction(()=>document.getElementById('gn-titulo').value.endsWith('e doação'));
    assert(await item('itbi-nao-apresentado').isVisible());
    for (const id of itcdIds) assert(await item(id).isVisible(),`Título misto sugere ${id}`);
    await p.locator('#gn-todas-pendencias').click();assert.equal(await p.locator('[data-gn-exigencia]').count(),79);
    // A busca completa, aberta deliberadamente, conserva o acesso aos casos especiais.
    const cedula = item('cedula-proprietario-localizacao-incompleto');
    await cedula.check();
    const escolhas = p.locator('[data-gn-campo="dado_proprietario"]');
    await escolhas.nth(0).check();
    await escolhas.nth(1).check();
    await p.waitForFunction(()=>document.getElementById('gn-previa').textContent.includes('o nome completo; a nacionalidade'));
    assert(!(await p.locator('#gn-previa').textContent()).includes('Conferência interna:'));
    await cedula.uncheck();
    await p.locator('[data-gn-exigencia="declaracao-limites-sem-assinatura"]').check();
    const numeros=p.locator('[data-gn-campo="matriculas_confrontantes"]');
    await numeros.first().fill('10100');await p.locator('[data-gn-adicionar-matricula="matriculas_confrontantes"]').click();
    await numeros.nth(1).fill('10200');
    await p.waitForFunction(()=>document.getElementById('gn-previa').textContent.includes('10.100 e 10.200'));
    assert.deepEqual(previas.at(-1).itens.find(i=>i.exigencia==='declaracao-limites-sem-assinatura').valores.matriculas_confrontantes,['10100','10200']);
    assert.match(await p.locator('#gn-previa').textContent(),/10\.100 e 10\.200/);
    await p.locator('#gn-titulo').fill('Documento excepcional sem classificação');assert.equal(await p.locator('[data-gn-exigencia]').count(),8);
    // Capturas do estado mais simples, sem alerta de formulário ou balão nativo.
    await p.locator('#gn-apenas-selecionadas').click();
    await p.locator('[data-gn-exigencia="declaracao-limites-sem-assinatura"]').click();
    assert.equal(await item('declaracao-limites-sem-assinatura').count(),0);
    await p.locator('#gn-apenas-selecionadas').click();
    await p.locator('#gn-titulo').fill('Averbação de construção');await p.waitForTimeout(600);
    fs.mkdirSync(path.join(root,'.tmp/notas-ajustes'),{recursive:true});
    await p.locator('#gn-editor').screenshot({path:path.join(root,'.tmp/notas-ajustes/desktop.png')});
    await p.setViewportSize({width:390,height:900});
    assert(await p.locator('#gn-gerar').isVisible());
    await p.screenshot({path:path.join(root,'.tmp/notas-ajustes/mobile.png'),fullPage:true});
    assert.deepEqual(erros,[]);
    const legado=await b.newPage();
    legado.on('pageerror',e=>erros.push(e.message));
    await legado.route('**/*',async r=>{
        const u=new URL(r.request().url());if(u.hostname!=='notas-legado.invalid')return r.abort();
        const json=v=>r.fulfill({contentType:'application/json',body:JSON.stringify(v)});
        if(u.pathname==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:fs.readFileSync(path.join(root,'backend/private/gerador_notas/index.html'))});
        if(u.pathname==='/api/sessao')return json({csrfToken:'csrf-teste'});
        if(u.pathname==='/api/gerador-notas/catalogo')return json(motor('catalogo'));
        if(u.pathname==='/api/gerador-notas/previa')return json(motor('previa',r.request().postDataJSON()));
        if(u.pathname.startsWith('/static/')){
            const f=path.resolve(root,'backend','.'+u.pathname);
            if(!f.startsWith(path.join(root,'backend/static')+path.sep)||!fs.existsSync(f))return r.abort();
            return r.fulfill({contentType:f.endsWith('.css')?'text/css':'text/javascript',body:fs.readFileSync(f)});
        }return r.abort();
    });
    await legado.goto('https://notas-legado.invalid/');
    await legado.waitForFunction(()=>document.querySelectorAll('#lista input[type=checkbox]').length===8);
    await legado.locator('#titulo').fill('Contrato de instrumento particular');
    assert.equal(await legado.locator('#lista label').filter({hasText:/memorial|SIG-RI|georreferenc/i}).count(),0);
    await legado.locator('#todas-pendencias').click();
    assert.equal(await legado.locator('#lista input[type=checkbox]').count(),79);
    await legado.locator('#titulo').fill('Averbação de construção');
    assert(await legado.locator('#lista input[type=checkbox]').count()<79);
    await legado.locator('#lista label').filter({hasText:'Averbação de construção sem habite-se'}).locator('input').check();
    await legado.locator('[data-numero]').fill('18.552');
    assert.equal(await legado.locator('[data-numero]').inputValue(),'18552');
    await legado.waitForFunction(()=>document.querySelector('.nota-resumo-balao')?.textContent.includes('18.552'));
    assert.equal(await legado.locator('.nota-formal .p-exigencia').first().evaluate(el=>getComputedStyle(el).textIndent),'-19.2px');
    assert.equal(await legado.locator('.nota-formal .p-fund_artigo').first().evaluate(el=>getComputedStyle(el).marginLeft),'27.3px');
    await legado.locator('#titulo').fill('Escritura pública de venda e compra');
    assert.equal(await legado.locator('#lista label').filter({hasText:/\bITCD\b/}).count(),0);
    assert(await legado.locator('#lista label').filter({hasText:'ITBI não apresentado'}).isVisible());
    assert.deepEqual(erros,[]);
    console.log('OK: instrumento genérico só tem conferências gerais; GEO aparece no procedimento técnico; títulos fiscais/mistos e seleções antigas; catálogo explícito; desktop/mobile e editor separado.');
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
