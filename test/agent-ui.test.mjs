import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const enabled = process.env.MOMO_AGENT_UI_BROWSER === 'true';
const pageA = '11111111-1111-4111-8111-111111111111';
const pageB = '22222222-2222-4222-8222-222222222222';
const sourceA = '33333333-3333-4333-8333-333333333333';
const productId = '77777777-7777-4777-8777-777777777777';
const linkedSourceId = '88888888-8888-4888-8888-888888888888';
const fixture = `<!doctype html><html lang="mn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/agent.css"></head><body><main class="view active" id="view-ai-agent"></main><script>
const copy = value => JSON.parse(JSON.stringify(value));
const A=${JSON.stringify(pageA)}, B=${JSON.stringify(pageB)};
window.agentFixture={calls:[],delays:{},db:{[A]:{settings:{version:2,name:'Тест агент A',instructions:'Хадгалсан анхны заавар',enabled:true,messengerEnabled:true,commentsEnabled:true},sources:[{id:${JSON.stringify(sourceA)},version:1,kind:'product',title:'Тест аяга A',text:'Үнэ 12000₮.',url:'',enabled:true,updatedAt:Date.now()}],capabilities:{aiConfigured:true,facebookConfigured:true,model:'mock-local-model',suggestionOnly:true}},[B]:{settings:{version:1,name:'Тест агент B',instructions:'Тусдаа Page B',enabled:false,messengerEnabled:true,commentsEnabled:true},sources:[{id:'44444444-4444-4444-8444-444444444444',version:1,kind:'product',title:'Тест цүнх B',text:'Үнэ 24000₮.',url:'',enabled:true,updatedAt:Date.now()}],capabilities:{aiConfigured:false,facebookConfigured:false,model:'mock-local-model',suggestionOnly:true}}}};
agentFixture.catalogProduct={id:${JSON.stringify(productId)},name:'Тест ERP цүнх',sku:'TEST-ERP-BAG',price:29000,salePrice:34000,discountPrice:29000,stock:null,stockKnown:false,updatedAt:Date.now()};
agentFixture.db[A].capabilities.aiBackend=agentFixture.db[B].capabilities.aiBackend='render';agentFixture.db[A].capabilities.gatewayConfigured=agentFixture.db[B].capabilities.gatewayConfigured=true;
agentFixture.usageDelays={};agentFixture.usageByPage={
 [A]:{calls:0,inputTokens:0,outputTokens:0,cachedInputTokens:0,totalTokens:0,costUsdEstimate:0,knownCostUsdEstimate:0,uncostedCalls:0,unknownTokenCalls:0,partial:false,limit:1000,scope:'recorded-ai-calls',currency:'USD'},
 [B]:{calls:3,inputTokens:null,outputTokens:null,cachedInputTokens:null,totalTokens:null,costUsdEstimate:null,knownCostUsdEstimate:0.0004,uncostedCalls:2,unknownTokenCalls:2,partial:false,limit:1000,scope:'recorded-ai-calls',currency:'USD'}
};
const canWrite = !new URLSearchParams(location.search).has('readonly');
window.nexerpAuth={profile:{id:'55555555-5555-4555-8555-555555555555',organizationId:'66666666-6666-4666-8666-666666666666'},can:code=>code==='ai_assistant.use'||(code==='ai_suggestions.create'&&canWrite)};
window.MomoAgentService=class {
 constructor(auth){this.auth=auth;}
 async pages(){agentFixture.calls.push({method:'pages'});return[{id:A,name:'Тест Page A',external_page_id:'12345'},{id:B,name:'Тест Page B',external_page_id:'67890'}];}
 async load(id){agentFixture.calls.push({method:'load',id});const snapshot=copy(agentFixture.db[id]);await new Promise(done=>setTimeout(done,agentFixture.delays[id]||0));return snapshot;}
 async saveSettings(id,body){agentFixture.calls.push({method:'saveSettings',id,body:copy(body)});const state=agentFixture.db[id];if(body.expectedVersion!==state.settings.version)throw new Error('Тохиргоо шинэчлэгдсэн. Дахин ачаална уу.');state.settings={...state.settings,...body,version:state.settings.version+1};return copy(state);}
 async saveSource(id,body){agentFixture.calls.push({method:'saveSource',id,body:copy(body)});const state=agentFixture.db[id];if(body.id){const old=state.sources.find(row=>row.id===body.id);if(!old||body.expectedVersion!==old.version)throw new Error('Эх сурвалж шинэчлэгдсэн.');Object.assign(old,body,{version:old.version+1});}else state.sources.push({...body,id:crypto.randomUUID(),version:1,updatedAt:Date.now()});return copy(state);}
 async archiveSource(id,sourceId,version){agentFixture.calls.push({method:'archiveSource',id,sourceId,version});const state=agentFixture.db[id];state.sources=state.sources.filter(row=>row.id!==sourceId);return copy(state);}
 async importSource(id,body){agentFixture.calls.push({method:'importSource',id,body:copy(body)});return copy(agentFixture.db[id]);}
 async catalog(id,query){agentFixture.calls.push({method:'catalog',id,query});return{products:[copy(agentFixture.catalogProduct)],availability:{products:true}};}
 async usage(id,{period}){agentFixture.calls.push({method:'usage',id,period});const value=copy(agentFixture.usageByPage[id]);value.period=period;value.periodStart=period==='day'?'2026-12-14T16:00:00.000Z':'2026-11-30T16:00:00.000Z';value.periodEnd=period==='day'?'2026-12-15T16:00:00.000Z':'2026-12-31T16:00:00.000Z';await new Promise(done=>setTimeout(done,agentFixture.usageDelays[id]||0));return value;}
 async linkProduct(id,body){agentFixture.calls.push({method:'linkProduct',id,body:copy(body)});const state=agentFixture.db[id];state.sources.push({id:${JSON.stringify(linkedSourceId)},version:1,kind:'product',title:agentFixture.catalogProduct.name,text:'ERP барааны баталгаатай холбоос',url:'',enabled:true,erpProductId:body.productId,updatedAt:Date.now()});return copy(state);}
 async preview(id,body){agentFixture.calls.push({method:'preview',id,body:copy(body)});const source=agentFixture.db[id].sources.find(row=>row.id===body.sourceId);if(source?.erpProductId)return{text:agentFixture.catalogProduct.name+' '+agentFixture.catalogProduct.price+'₮. Үлдэгдэл тодорхойгүй. '+(agentFixture.db[id].settings.deliveryConditions||''),source:'verified-data-draft',model:null,matchedSources:[{id:source.id,title:source.title}],needsReview:true};Object.assign(agentFixture.usageByPage[id],{calls:1,inputTokens:100,outputTokens:20,cachedInputTokens:40,totalTokens:120,costUsdEstimate:0.002,knownCostUsdEstimate:0.002});return{text:'Тест аяга 12000₮. <b>Энэ бол текст.</b>',source:'mock-local',model:'mock-local-model',matchedSources:[{id:${JSON.stringify(sourceA)},title:'Тест аяга A'}],needsReview:false,usageRecorded:false,usageWarning:'Энэ туршилтын дуудлагын бүртгэл дутуу байж болно.'};}
};
</script><script defer src="/agent-ui.js"></script></body></html>`;

test('Agent UI isolates Page switches, preserves original versions, and respects view-only permissions', { skip: !enabled }, async t => {
  const modulePath = process.env.MOMO_PLAYWRIGHT_MODULE;
  const { chromium } = modulePath ? await import(pathToFileURL(resolve(modulePath, 'index.mjs')).href) : await import('playwright-core');
  const root = resolve(import.meta.dirname, '..');
  const files = { '/agent-ui.js': await readFile(resolve(root, 'dist/agent-ui.js')), '/agent.css': await readFile(resolve(root, 'dist/agent.css')) };
  const server = http.createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(fixture); }
    else if (files[path]) { response.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'text/javascript' : 'text/css' }); response.end(files[path]); }
    else { response.writeHead(404); response.end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(async () => { await browser.close(); await new Promise(done => server.close(done)); });
  const context = await browser.newContext();
  const outbound = [];
  await context.route('**/*', route => { if (new URL(route.request().url()).origin === origin) return route.continue(); outbound.push(route.request().url()); return route.abort(); });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin); await page.waitForFunction(() => document.querySelector('#agent-name')?.value === 'Тест агент A' && !document.querySelector('#agent-name').disabled);
  await page.waitForFunction(() => document.querySelector('#agent-usage-calls')?.textContent==='0');
  assert.match(await page.locator('#agent-usage-status').textContent(), /бүртгэгдсэн AI дуудлага 0/u);
  assert.equal(await page.locator('#agent-usage-cost').textContent(),'$0.000000');
  assert.match(await page.locator('#agent-status').textContent(), /Render AI серверт түлхүүр тохируулсан/u);

  await t.test('knowledge and generated replies render as text without interpreting markup', async () => {
    await page.evaluate(id => { const row=agentFixture.db[id].sources[0];row.title='<img src=x onerror="window.agentXss=true">';row.text='Үнэ 12000₮. <script>Энэ нь текст'; }, pageA);
    await page.locator('#agent-reload').click();
    await page.waitForFunction(() => document.querySelector('#agent-source-list')?.textContent.includes('<img src=x'));
    assert.equal(await page.locator('#agent-source-list img').count(), 0);
    assert.equal(await page.evaluate(() => window.agentXss === true), false);
    await page.locator('#agent-preview-message').fill('Аяга хэд вэ?'); await page.locator('#agent-preview-submit').click();
    await page.locator('#agent-preview-result').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('#agent-usage-calls')?.textContent==='1');
    assert.equal(await page.locator('#agent-usage-input-tokens').textContent(),'100');
    assert.equal(await page.locator('#agent-usage-cached-tokens').textContent(),'40');
    assert.equal(await page.locator('#agent-usage-cost').textContent(),'$0.002000');
    assert.equal(await page.locator('#agent-preview-usage-warning').isVisible(),true);
    assert.match(await page.locator('#agent-preview-text').textContent(), /<b>Энэ бол текст\.<\/b>/u);
    assert.equal(await page.locator('#agent-preview-result b').count(), 0);
    await page.locator('#agent-preview-message').fill('Өөр асуулт');
    assert.equal(await page.locator('#agent-preview-result').isVisible(), false);
  });

  await t.test('unrelated source save cannot upgrade an unseen dirty settings version', async () => {
    await page.locator('#agent-instructions').fill('Хадгалаагүй миний заавар');
    await page.evaluate(id => { agentFixture.db[id].settings.version=3;agentFixture.db[id].settings.instructions='Өөр ажилтны шинэ заавар'; }, pageA);
    await page.locator('#agent-source-title').fill('Тест шинэ бараа'); await page.locator('#agent-source-text').fill('Үнэ 19000₮.');
    await page.locator('#agent-source-save').click(); await page.waitForFunction(() => document.querySelector('#agent-feedback')?.textContent.includes('Мэдээлэл хадгалагдлаа'));
    assert.equal(await page.locator('#agent-instructions').inputValue(), 'Хадгалаагүй миний заавар');
    await page.locator('#agent-settings-save').click();
    await page.waitForFunction(() => document.querySelector('#agent-error')?.textContent.includes('Тохиргоо шинэчлэгдсэн'));
    const result = await page.evaluate(id => ({ settings:agentFixture.db[id].settings,call:agentFixture.calls.filter(value=>value.method==='saveSettings').at(-1) }), pageA);
    assert.equal(result.call.body.expectedVersion, 2);
    assert.equal(result.settings.instructions, 'Өөр ажилтны шинэ заавар');
    assert.equal(await page.locator('#agent-instructions').inputValue(), 'Хадгалаагүй миний заавар');
    page.once('dialog', dialog => dialog.accept()); await page.locator('#agent-reload').click();
    await page.waitForFunction(() => document.querySelector('#agent-instructions')?.value === 'Өөр ажилтны шинэ заавар');
  });

  await t.test('slow previous Page response cannot replace the current Page data', async () => {
    await page.evaluate(id => { agentFixture.delays[id]=220; }, pageB);
    await page.locator('#agent-page').selectOption(pageB);
    await page.locator('#agent-page').selectOption(pageA);
    await page.waitForFunction(() => document.querySelector('#agent-name')?.value === 'Тест агент A' && !document.querySelector('#agent-name').disabled);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#agent-name').inputValue(), 'Тест агент A');
    assert.ok(!(await page.locator('#agent-source-list').textContent()).includes('Тест цүнх B'));
  });

  await t.test('ERP products link to a Page and standalone factual chat works without a model key or automatic replies', async () => {
    await page.locator('#agent-page').selectOption(pageB);
    await page.waitForFunction(() => document.querySelector('#agent-name')?.value === 'Тест агент B' && !document.querySelector('#agent-preview-submit').disabled);
    assert.equal(await page.locator('#agent-enabled').isChecked(), false);
    assert.match(await page.locator('#agent-status').textContent(), /AI түлхүүр хүлээгдэж/u);
    assert.equal(await page.locator('#agent-delivery-conditions').inputValue(), '');
    await page.locator('#agent-delivery-conditions').fill('Тест Page B хүргэлт 5000₮.');
    await page.locator('#agent-settings-save').click();
    await page.waitForFunction(() => document.querySelector('#agent-feedback')?.textContent.includes('Хариулах заавар хадгалагдлаа'));
    await page.locator('#agent-catalog-query').fill('ERP цүнх'); await page.locator('#agent-catalog-search').click();
    const catalogCard = page.locator('[data-agent-catalog-product="'+productId+'"]');
    await catalogCard.waitFor();
    assert.match(await catalogCard.textContent(), /Тодорхойгүй/u);
    await catalogCard.locator('[data-agent-link-product]').click();
    await page.waitForFunction(() => document.querySelector('#agent-feedback')?.textContent.includes('ERP бараа энэ Page-д холбогдлоо'));
    const sourceCard = page.locator('[data-agent-source="'+linkedSourceId+'"]'); await sourceCard.waitFor();
    await page.locator('#agent-preview-source').selectOption(linkedSourceId);
    await page.evaluate(() => { agentFixture.catalogProduct.price=31000; });
    await page.locator('#agent-preview-message').fill('Үнэ хэд вэ? Хүргэлтийн нөхцөл юу вэ?'); await page.locator('#agent-preview-submit').click();
    await page.locator('#agent-preview-result').waitFor({state:'visible'});
    assert.match(await page.locator('#agent-preview-text').textContent(), /31000₮/u);
    assert.match(await page.locator('#agent-preview-text').textContent(), /Page B хүргэлт 5000₮/u);
    assert.match(await page.locator('#agent-preview-provider').textContent(), /ERP баримтаар · AI загвар биш/u);
    await sourceCard.locator('[aria-label$="мэдээллийг засах"]').click();
    for(const id of ['agent-source-kind','agent-source-title','agent-source-text','agent-source-url'])assert.equal(await page.locator('#'+id).isDisabled(),true);
    await page.locator('#agent-source-enabled').uncheck(); await page.locator('#agent-source-save').click();
    await page.waitForFunction(() => document.querySelector('#agent-feedback')?.textContent.includes('Мэдээлэл хадгалагдлаа'));
    const state=await page.evaluate(({id,sourceId})=>({settings:agentFixture.db[id].settings,source:agentFixture.db[id].sources.find(row=>row.id===sourceId),last:agentFixture.calls.filter(call=>call.method==='saveSource').at(-1)}),{id:pageB,sourceId:linkedSourceId});
    assert.equal(state.source.enabled,false);assert.equal(state.last.body.erpProductId,productId);assert.equal('facts' in state.last.body,false);assert.equal(state.settings.enabled,false);
  });

  await t.test('usage shows unknown and partial costs honestly and ignores a slow response from another Page', async () => {
    await page.waitForFunction(() => document.querySelector('#agent-usage-calls')?.textContent==='3');
    assert.equal(await page.locator('#agent-usage-cost').textContent(),'Тодорхойгүй');
    assert.equal(await page.locator('#agent-usage-input-tokens').textContent(),'Тодорхойгүй');
    assert.match(await page.locator('#agent-usage-status').textContent(),/2 дуудлагын зардлыг/u);
    assert.match(await page.locator('#agent-usage-status').textContent(),/Энэ нь нийт зардал биш/u);
    await page.locator('#agent-usage-period').selectOption('day');
    await page.waitForFunction(() => agentFixture.calls.filter(call=>call.method==='usage').at(-1)?.period==='day'&&!document.querySelector('#agent-usage-refresh').disabled);
    await page.evaluate(id=>{Object.assign(agentFixture.usageByPage[id],{calls:1000,partial:true});},pageB);
    await page.locator('#agent-usage-refresh').click();
    await page.waitForFunction(() => document.querySelector('#agent-usage-calls')?.textContent.startsWith('≥'));
    assert.match(await page.locator('#agent-usage-status').textContent(),/бүтэн хэрэглээ биш/u);
    await page.evaluate(id=>{agentFixture.usageDelays[id]=240;},pageB);
    await page.locator('#agent-usage-refresh').click();
    await page.locator('#agent-page').selectOption(pageA);
    await page.waitForFunction(() => document.querySelector('#agent-name')?.value==='Тест агент A'&&document.querySelector('#agent-usage-calls')?.textContent==='1');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#agent-usage-calls').textContent(),'1');
    assert.equal(await page.locator('#agent-usage-cost').textContent(),'$0.002000');
  });

  await t.test('390px layout stays within viewport', async () => {
    await page.setViewportSize({ width:390, height:844 });
    const sizes=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(sizes.scroll <= sizes.width, JSON.stringify(sizes));
  });

  await t.test('view-only grants disable writes, import and preview and show no archive controls', async () => {
    const readonly = await context.newPage(); await readonly.goto(origin+'/?readonly');
    await readonly.waitForFunction(() => document.querySelector('#agent-name')?.value === 'Тест агент A');
    for (const id of ['agent-settings-save','agent-source-save','agent-import-submit','agent-preview-submit']) assert.equal(await readonly.locator('#'+id).isDisabled(), true);
    assert.equal(await readonly.locator('[aria-label$="мэдээллийг архивлах"]').count(), 0);
    await readonly.waitForFunction(()=>document.querySelector('#agent-usage-calls')?.textContent==='0');
    assert.equal(await readonly.locator('#agent-usage-refresh').isDisabled(),false);
    assert.equal(await readonly.evaluate(() => agentFixture.calls.some(call => !['pages','load','usage'].includes(call.method))), false);
    await readonly.close();
  });
  await t.test('authorization removal clears private Agent data on focus', async () => {
    await page.evaluate(() => { delete window.nexerpAuth; window.dispatchEvent(new Event('focus')); });
    assert.equal(await page.locator('#view-ai-agent').textContent(), '');
  });
  assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
});
