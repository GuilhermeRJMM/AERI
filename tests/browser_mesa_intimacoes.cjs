// Chrome + Playwright. Apenas dados sintéticos; nenhuma chamada de produção.
const {chromium} = require('playwright');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
    const browser = await chromium.launch({channel:'chrome', headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:1080}});
        const erros = [];
        page.setDefaultTimeout(4800);
        page.on('pageerror', erro => erros.push(erro.message));
        page.on('dialog', dialog => dialog.type() === 'confirm' ? dialog.accept() : dialog.dismiss());
        const registros = Array.from({length:6}, (_, i) => ({
            id:`teste-${i}`, protocolo:`IN0000000${i+1}X`, credor:i === 0 ? 'BANCO EXEMPLO' : 'CREDOR TESTE',
            devedor:`Pessoa Exemplo ${i+1}`, fase:['INTIMACAO','INTIMACAO','EDITAL','CONSOLIDACAO','EDITAL','INTIMACAO'][i],
            nomeAndamento:'Aguardando orçamento', ultimoAndamento:'2026-10-20', ultimaConferencia:null,
            protocoloTri7:'180.00'+i, numeroOsTri7:'20261020-0'+i, valorPagoOnr:530.07, valorUsado:200, saldoOs:330.07,
            dataCertificacao:i===2?'2026-10-21':i===3?'2027-01-12':null,
            historico:[], protocoloRtd:i === 0 ? '20260000000000001' : '', atualizadoEm:'2026-10-20T12:00:00Z',
            rtd:i===0 ? ['20260000000000001','20260000000000002'].map(protocolo=>({
                protocolo,novo:false,situacao:'Orçamento',eventos:[],dados:{Situacao:'Orçamento'},
                consultadoEm:new Date().toISOString(),vinculo:'ENVIO_AERI'
            })) : [],
            situacaoConferencia:{classe:'cinza',rotulo:'Falta conferir',detalhe:'',ordem:3},
        }));
        const envios = [];
        let falhar = false;
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.hostname !== 'aeri-teste.invalid') return route.abort();
            const json = (body, status=200) => route.fulfill({status, contentType:'application/json',body:JSON.stringify(body)});
            if (url.pathname === '/') {
                let html = fs.readFileSync(path.join(root,'backend/templates/index.html'),'utf8');
                html = html.replace(/\{%\s*include\s+['"]([^'"]+)['"]\s*%\}/g,
                    (_,nome) => fs.readFileSync(path.join(root,'backend/templates',nome),'utf8'));
                html = html.replace(/<script type="module" src="\/static\/js\/app.js[^\"]*"><\/script>/,
                    `<script type="module">import {iniciarIntimacoes,carregarIntimacoes} from '/static/js/intimacoes.js';
                    import {iniciarNavegacao,mostrarPagina} from '/static/js/navegacao.js';
                    window.mostrarPaginaTeste=mostrarPagina;iniciarNavegacao();
                    for(const id of ['inicio','certidao','rotina']) {
                        const n=document.querySelector('[data-page="'+id+'"]');
                        n.hidden=false;n.dataset.autorizado='true';
                    }
                    window.recarregarMesa=carregarIntimacoes;document.getElementById('splash-aeri').remove();
                    document.body.classList.remove('splash-active','auth-pending');document.body.dataset.perfil='ADMIN';
                    document.querySelectorAll('.page').forEach(p=>p.classList.remove('active','ativa'));
                    const p=document.getElementById('page-rotina');p.classList.add('active','ativa');p.style.display='block';
                    document.getElementById('login-aeri').style.display='none';
                    iniciarIntimacoes();await carregarIntimacoes();</script>`);
                return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
            }
            if (url.pathname === '/api/sessao') return json({csrfToken:'teste-sintetico'});
            if (url.pathname === '/api/intimacoes') return json(registros);
            if(url.pathname.endsWith('/ordens-servico')){
                assert.equal(route.request().method(),'GET');
                const item=registros.find(r=>url.pathname.includes('/'+r.id+'/'));
                return json({protocolo:item.protocoloTri7,tipo:'exame',ordens:[
                    {numero:'2026102011',prenotacoes:['180123'],saldo:'120.58',situacao:'Aberta',atualizadoEm:'2026-12-30'},
                    {numero:'2026102012',saldo:null}
                ]});
            }
            if (url.pathname.endsWith('/conferir')) {
                const dados = route.request().postDataJSON() || {};
                envios.push(dados);
                if (falhar) return json({detail:'Falha sintética ao salvar'},500);
                const registro = registros.find(r=>url.pathname.includes(r.id));
                Object.assign(registro,{ultimaConferencia:'2026-10-26',atualizadoEm:'2099-01-01T12:00:00Z',
                    situacaoConferencia:{classe:'verde',rotulo:'Conferida hoje',ordem:0}});
                if (dados.nomeAndamento) Object.assign(registro,{nomeAndamento:dados.nomeAndamento,ultimoAndamento:dados.dataAndamento});
                return json(registro);
            }
            if (url.pathname.startsWith('/api/')) return json([]);
            if (url.pathname.startsWith('/static/')) {
                const arquivo = path.resolve(root,'backend','.'+decodeURIComponent(url.pathname));
                if (!arquivo.startsWith(path.join(root,'backend/static')+path.sep) || !fs.existsSync(arquivo)) return route.abort();
                return route.fulfill({contentType:arquivo.endsWith('.js')?'text/javascript':arquivo.endsWith('.css')?'text/css':'image/svg+xml',body:fs.readFileSync(arquivo)});
            }
            return route.abort();
        });
        await page.goto('https://aeri-teste.invalid/');
        await page.locator('#esteira-in button[data-go="p0"]').waitFor({timeout:6000});
        assert.equal(await page.locator('.rotina-cobertura,.rotina-fila-painel').count(),0);
        assert(await page.locator('#rotina-foco').isHidden());
        assert.equal(await page.locator('.sidebar-nav .nav-item:not(button)').count(),0,'Navegação usa botões nativos');
        const folhas=await page.evaluate(()=>[...document.styleSheets].map(s=>s.href || ''));
        assert(folhas.findIndex(s=>s.includes('rtd_intimacoes.css')) < folhas.findIndex(s=>s.includes('sync-theme.css')));
        assert(folhas.findIndex(s=>s.includes('sync-theme.css')) < folhas.findIndex(s=>s.includes('design-system.css')));
        assert(folhas.findIndex(s=>s.includes('design-system.css')) < folhas.findIndex(s=>s.includes('intimacoes-mesa.css')));
        const foco=page.locator('#rotina-foco');
        page.setDefaultTimeout(6000);
        const painel = page.locator('#esteira-in');
        assert(await painel.locator('button[data-go="p0"]').isVisible());
        await page.locator('#in-painel').screenshot({path:path.join(require('os').tmpdir(),'aeri-in-geral.png')});
        await page.locator('#in-acoes summary').click();
        await page.locator('[aria-controls=in-oficio]').click();
        assert(await page.locator('#in-oficio').isVisible());
        await page.locator('#in-acoes summary').click();
        await page.locator('[aria-controls=in-prazos]').click();
        assert(await page.locator('#in-prazos').isVisible());
        assert(await page.locator('#in-oficio').isHidden());
        await page.locator('#in-acoes summary').click();
        await page.locator('[aria-controls=in-prazos]').click();
        await painel.locator('button[data-go="p0"]').click();
        await painel.screenshot({path:path.join(require('os').tmpdir(),'aeri-in-rtd.png')});
        await painel.locator('[data-go="rtd"]').first().click();
        await painel.locator('[data-abrir="teste-0"]').click();
        assert.equal(await foco.locator('h2').textContent(),'IN00000001X');
        const aba=async nome=>{
            if (!await foco.locator('.in-abas').count()) {
                const atual=await foco.locator('h2').textContent();
                const id=registros.find(i=>i.protocolo===atual).id;
                await fechar();
                await page.locator('#in-acoes summary').click();
                await page.locator('#in-operacoes').selectOption(id);
            }
            await foco.getByRole('tab',{name:nome,exact:true}).click();
        };
        const fechar=()=>foco.locator('[data-fechar-ficha]').click();
        const abrir=i=>painel.locator('[data-abrir="teste-'+i+'"]').first().click();
        assert(await painel.isHidden());
        await foco.getByText(/120,58/).waitFor();
        assert(await foco.getByText(/Prenotação 180123 · OS 2026102011/).isVisible());
        assert.equal(await foco.getByText('Saldo não informado').count(),1);
        assert.equal(await foco.locator('[role=tab]').count(),0);
        assert.equal(await foco.locator('button:not([data-fechar-ficha])').count(),2);
        await foco.screenshot({path:path.join(require('os').tmpdir(),'aeri-in-ficha.png')});
        await foco.locator('[data-acao=novo-envio-rtd]').click();
        const montar = page.locator('#montagem-rtd');
        await montar.locator('summary').click();
        const pdfs = await page.evaluate(async()=>{
            await import('/static/vendor/pdf-lib-1.17.1.min.js');
            return Promise.all([300,400].map(async largura=>{
                const doc=await PDFLib.PDFDocument.create();
                doc.addPage([largura,500]).drawText('Teste ' + largura,{x:30,y:360});
                return Array.from(await doc.save());
            }));
        });
        const arquivos = pdfs.map((p,i)=>({name:'parte-'+i+'.pdf', mimeType:'application/pdf',buffer:Buffer.from(p)}));
        await montar.locator('input').setInputFiles(arquivos);
        await montar.locator('li').nth(1).waitFor();
        await montar.locator('input').setInputFiles(arquivos[0]);
        await montar.getByText(/PDF repetido/).waitFor();
        await montar.locator('[data-pdf="descer"]').first().click();
        const [download] = await Promise.all([page.waitForEvent('download'),montar.locator('[data-pdf="baixar"]').click()]);
        const bytes = Array.from(fs.readFileSync(await download.path()));
        assert.deepEqual(await page.evaluate(async b=>(await PDFLib.PDFDocument.load(new Uint8Array(b))).getPages().map(p=>p.getWidth()), bytes),[400,300]);
        await montar.screenshot({path:path.join(require('os').tmpdir(),'aeri-in-pdf.png')});
        assert.equal(await page.locator('#rtd-arquivo-notificacao').inputValue(),'');
        await page.locator('#btn-fechar-rtd-notificacao').click();
        await fechar();
        await abrir(1);
        await foco.locator('[data-acao=novo-envio-rtd]').click();
        assert.equal(await montar.locator('li').count(),0);
        await page.locator('#btn-fechar-rtd-notificacao').click();
        await fechar();
        await abrir(0);
        await aba('Documentos');
        const documentos=foco.getByRole('button',{name:'Preparar documentos',exact:true});
        assert(await documentos.isVisible());
        await documentos.click();
        assert(await page.locator('#modal-documentos-intimacao').isVisible());
        assert.equal(await page.locator('#doc-int-in').inputValue(),'IN00000001X');
        await page.locator('#btn-fechar-documentos-intimacao').click();
        await aba('Histórico');
        await foco.getByText('Nenhum evento registrado.').waitFor();
        await aba('Resumo');
        assert(await foco.getByText('20260000000000001',{exact:true}).isVisible());
        assert(await foco.getByText('20260000000000002',{exact:true}).isVisible());
        await aba('Andamento');
        assert(await foco.locator('.mesa-confirmar').isDisabled());
        await foco.getByLabel('Mesmo andamento',{exact:false}).check();
        assert.equal(envios.length,0,'Selecionar opção não salva');
        await foco.getByRole('button',{name:'Registrar conferência sem alteração'}).click();
        await page.locator('#mesa-feedback').waitFor({state:'visible'});
        assert.equal(envios.length,1);
        assert(await painel.isHidden());
        assert.equal(await foco.locator('h2').textContent(),'IN00000001X');
        await foco.getByLabel('Mesmo andamento',{exact:false}).check();
        assert(await foco.locator('.mesa-confirmar').isDisabled(),'Evita dupla conferência sem alteração');
        await foco.getByRole('radio',{name:'Novo andamento Encontrei uma movimentação diferente.'}).check();
        await foco.locator('[name=novoAndamento]').fill('Orçamento disponível');
        await foco.locator('[name=dataAndamento]').fill('2026-10-23');
        await aba('Resumo');
        await aba('Andamento');
        await page.evaluate(()=>window.recarregarMesa());
        assert.equal(await foco.locator('[name=novoAndamento]').inputValue(),'Orçamento disponível','Polling preserva rascunho');
        assert.equal(await foco.locator('[name=dataAndamento]').inputValue(),'2026-10-23');
        await foco.getByRole('button',{name:'Salvar novo andamento e conferir'}).click();
        await page.waitForFunction(()=>document.querySelector('.mesa-referencia strong')?.textContent==='Orçamento disponível');
        assert.equal(envios[1].dataAndamento,'2026-10-23');
        assert.equal(envios[1].nomeAndamento,'Orçamento disponível');
        await fechar();
        const fila = painel.locator('.entry[data-abrir]');
        const busca = page.locator('#busca-intimacao');
        for (const [termo,total] of [['BANCO EXEMPLO',1],['Pessoa Exemplo 3',1],['IN00000004X',1],['180003',1],['20260000000000002',1]]) {
            await busca.fill(termo); assert.equal(await fila.count(),total,`Busca ${termo}`);
        }
        assert.match(await fila.locator('.in-saldo-lista').innerText(),/120,58/);
        await abrir(0);
        await page.keyboard.press('Escape');
        assert.equal(await busca.inputValue(),'20260000000000002');
        await busca.fill('');
        const lixeira=page.locator('[data-lixeira-intimacoes]');
        await lixeira.click();
        await fila.first().waitFor();
        await abrir(0);
        assert.equal(await foco.locator('[data-acao=novo-envio-rtd],[data-acao=editar]').count(),0);
        assert.equal(await foco.locator('[data-acao=restaurar]').count(),1);
        await fechar();
        await lixeira.click();
        if (await page.locator('#in-crumb [data-go=home]').count()) await page.locator('#in-crumb [data-go=home]').click();
        await painel.locator('button[data-go="p0"]').waitFor();
        for (const fase of [1,2]) {
            await painel.locator('button[data-go="p'+fase+'"]').click();
            await painel.locator('[data-abrir]').first().click();
            assert.equal(await foco.locator('[data-acao=novo-envio-rtd]').count(),0);
            await fechar();
            await page.locator('#in-crumb [data-go=home]').click();
        }
        await painel.locator('button[data-go="p0"]').click();
        await painel.locator('[data-go="rtd"]').first().click();
        await abrir(1);
        await aba('Andamento');
        falhar=true;
        await foco.getByLabel('Mesmo andamento',{exact:false}).check();
        await foco.locator('.mesa-confirmar').click();
        await page.waitForFunction(()=>!document.querySelector('.mesa-editor fieldset').disabled);
        await aba('Resumo');
        assert.equal(await foco.locator('.rotina-in-estado').textContent(),'Falta conferir','Falha não confirma item');
        falhar=false;
        await fechar();
        await abrir(0);
        await aba('Andamento');
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.evaluate(()=>window.mostrarPaginaTeste('inicio'));
        await page.evaluate(()=>window.mostrarPaginaTeste('rotina'));
        await page.goBack();
        assert(await page.locator('#page-inicio').evaluate(n=>n.classList.contains('active')));
        await page.goForward();
        assert.equal(await page.locator('[data-page=rotina]').getAttribute('aria-current'),'page');
        await page.locator('#aeri-breadcrumb [data-destino=certidao]').focus();
        await page.keyboard.press('Enter');
        assert(await page.locator('#page-certidao').evaluate(n=>n.classList.contains('active')),'Breadcrumb funciona por teclado');
        await page.evaluate(()=>window.mostrarPaginaTeste('rotina'));
        await page.screenshot({path:path.join(require('os').tmpdir(),'aeri-mesa-real-desktop.png'),fullPage:true});
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth),'Sem overflow horizontal');
        await page.screenshot({path:path.join(require('os').tmpdir(),'aeri-mesa-real-mobile.png'),fullPage:true});
        await aba('Resumo');
        await fechar();
        await abrir(0);
        assert(await foco.locator('[data-fechar-ficha]').evaluate(b=>{const r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b;}));
        await foco.screenshot({path:path.join(require('os').tmpdir(),'aeri-in-celular.png')});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth));
        await aba('Andamento');
        await page.evaluate(async()=>{document.body.dataset.perfil='USUARIO';window.aeriPermissoes={};await window.recarregarMesa();});
        assert.equal(await foco.locator('[data-mesa-conferencia]').count(),0,'Perfil sem permissão não registra conferência');
        await aba('Resumo');
        assert.equal(await foco.locator('[data-acao=novo-envio-rtd],[data-acao=editar]').count(),0);
        assert.deepEqual(erros,[]);
        console.log('OK Mesa: seis INs, busca, fases, RTD, confirmação explícita, data, rascunho, erro, tema branco e mobile.');
    } finally {await browser.close();}
})().catch(erro=>{console.error(erro);process.exitCode=1;});
