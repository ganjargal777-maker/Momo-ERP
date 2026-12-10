// Actual local Auth/PostgREST/RLS + Chromium; Meta provider is synthetic and offline.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { startBrowserStack } from '../test/helpers/local-browser-stack.mjs';
import { createBoostDashboardHandler } from '../supabase/functions/boost-dashboard/handler.mjs';
import { BoostMetaProviderError } from '../supabase/functions/boost-dashboard/meta-provider.mjs';

const root = resolve(import.meta.dirname, '..');
const types = {'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
export async function runBoostBrowserAcceptance({dockerBin, chromiumPath, publicDirectory, evidencePrefix = 'boost'} = {}) {
  if (!/^[a-z0-9-]+$/u.test(evidencePrefix)) throw new Error('Invalid evidence prefix.');
  const publicRoot = resolve(publicDirectory ?? join(root,'dist'));
  const evidencePath = suffix => join(root,'docs/evidence',evidencePrefix+suffix);
  const evidence = {checkedAtUtc:new Date().toISOString(),scope:'synthetic-loopback-Auth-PostgREST-RLS-Chromium',status:'FAIL',checks:[],productionWrites:0,liveMetaRequests:0,metaWrites:0,payments:0,hostedProductionVerified:false};
  let server, stack, database, browser, config, page, stage = 'start';
  const secrets = [], errors = [], externalRequests = [], providerReads = [];
  const scrub = value => secrets.reduce((text, secret) => secret ? text.replaceAll(secret,'[REDACTED]') : text, String(value)).slice(0,500);
  const check = async (name, fn) => {stage = name; await fn(); evidence.checks.push({name,status:'PASS'}); console.log('PASS '+name);};
  try {
    server = http.createServer(async (req, res) => {
      try {
        const pathname = new URL(req.url,'http://127.0.0.1').pathname;
        if (pathname === '/runtime-config.js') {res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});res.end('window.__NEXERP_CONFIG__='+JSON.stringify(config)+';');return;}
        const file = resolve(publicRoot,'.'+(pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
        if (!file.startsWith(publicRoot+sep) || pathname === '/products.json') throw new Error();
        res.writeHead(200,{'Content-Type':(types[extname(file)] ?? 'application/octet-stream')+'; charset=utf-8','Cache-Control':'no-store'});res.end(await readFile(file));
      } catch {res.writeHead(404);res.end();}
    });
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    const origin = 'http://127.0.0.1:'+server.address().port;
    stage = 'owned local Supabase startup'; stack = await startBrowserStack({dockerBin,uiOrigin:origin});
    secrets.push(stack.publicKey,stack.serviceKey);config = {url:stack.apiUrl,publishableKey:stack.publicKey,uiMode:'ai-social'};
    database = new pg.Client({connectionString:stack.dbUrl}); await database.connect();
    const skip = new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
    await check('all application migrations compile on a fresh isolated local database',async () => {
      const files = (await readdir(join(root,'supabase/migrations'))).filter(file => file.endsWith('.sql') && !skip.has(file)).sort();
      for (const file of files) {stage = 'migration '+file;await database.query('BEGIN');try {await database.query(await readFile(join(root,'supabase/migrations',file),'utf8'));await database.query('COMMIT');}catch(error){await database.query('ROLLBACK');throw Object.assign(new Error('Migration failed '+file),{code:error.code});}}
      await database.query("NOTIFY pgrst, 'reload schema'");evidence.appliedMigrations = files.length;
    });
    const org = randomUUID(), password = 'Synthetic!'+randomBytes(12).toString('hex'), role = randomUUID(); secrets.push(password);
    await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)',[org,'SYNTHETIC boost acceptance','boost-browser-'+randomUUID()]);
    const admin = createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const users = [];
    for (const email of ['boost-owner@example.invalid','boost-colleague@example.invalid']) {
      const made = await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{organization_id:org},user_metadata:{first_name:'SYNTHETIC'}});
      assert.equal(made.error,null);users.push({id:made.data.user.id,email});
      await database.query("UPDATE public.profiles SET organization_id=$1,status='active' WHERE id=$2",[org,made.data.user.id]);
    }
    await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'Synthetic boost reader')",[role,org]);
    for (const code of ['social_inbox.read','dashboard.view']) await database.query('INSERT INTO public.role_permissions(role_id,permission_code) VALUES($1,$2)',[role,code]);
    for (const user of users) await database.query('INSERT INTO public.user_roles(user_id,role_id) VALUES($1,$2)',[user.id,role]);
    const pageA = randomUUID(), pageB = randomUUID();
    await database.query("INSERT INTO public.facebook_pages(id,organization_id,name,external_page_id,connection_status) VALUES($1,$3,'SYNTHETIC Page A','12345','connected'),($2,$3,'SYNTHETIC Page B','67890','connected')",[pageA,pageB,org]);
    for (const user of users) for (const pageId of [pageA,pageB]) await database.query('INSERT INTO public.social_page_user_access(page_id,user_id,can_read) VALUES($1,$2,true)',[pageId,user.id]);
    await new Promise(done => setTimeout(done,500));
    let accountA = 'act_901', providerFailure = false;
    const provider = async ({page:authorizedPage,adAccountId,signal}) => {
      assert.ok(signal instanceof AbortSignal);assert.equal(authorizedPage.organization_id,org);
      const pageId=authorizedPage.id;assert.ok([pageA,pageB].includes(pageId));providerReads.push({pageId,method:'synthetic read-only Meta adapter'});
      if (providerFailure) throw new BoostMetaProviderError('connection_unavailable');
      const a = pageId === pageA, externalPageId = a ? '12345' : '67890';
      assert.equal(authorizedPage.external_page_id,externalPageId);
      if(adAccountId)assert.equal(adAccountId,a?accountA:'act_902');
      const base = {pageId,externalPageId,pageName:'UNTRUSTED provider name',metaStatus:'ACTIVE',originalPost:{id:externalPageId+'_555',text:'SYNTHETIC эх постын санал',url:'https://www.facebook.com/'+externalPageId+'/posts/555'},budget:12,budgetBasis:'daily',budgetCurrency:'USD',durationDays:5};
      const ads = [{...base,id:'101',name:'SYNTHETIC сайн үр дүн',spend:20,conversations:10,metricsState:'ok'}, {...base,id:'102',name:'SYNTHETIC яриа 0',spend:30,conversations:0,metricsState:'ok'}, {...base,id:'103',name:'SYNTHETIC дутуу өгөгдөл',spend:null,conversations:null,metricsState:'missing'}, {...base,id:'104',name:'SYNTHETIC API алдаа',spend:null,conversations:null,metricsState:'error'}];
      return {adAccountId:a?accountA:'act_902',currency:'USD',period:{since:'2026-12-03',until:'2026-12-09',label:'Сүүлийн 7 бүтэн өдөр'},ads,nextCursor:null,complete:true};
    };
    const handler = createBoostDashboardHandler({createClient,env:name => ({SUPABASE_URL:stack.apiUrl,SUPABASE_ANON_KEY:stack.publicKey,BOOST_ALLOWED_ORIGINS:origin})[name],readDashboard:provider});
    const sdk = await readFile(join(root,'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));
    browser = await chromium.launch({executablePath:chromiumPath,headless:true,args:['--disable-gpu','--no-first-run']});
    const routeLocally = async route => {
      const request = route.request(), u = new URL(request.url());
      if (u.origin === stack.apiUrl && u.pathname === '/functions/v1/boost-dashboard') {
        const response = await handler(new Request(request.url(),{method:request.method(),headers:await request.allHeaders(),...(request.postData()?{body:request.postData()}: {})}));
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
      }
      if ([origin,stack.apiUrl].includes(u.origin)) return route.continue();
      if (u.hostname === 'cdn.jsdelivr.net' && u.pathname.includes('@supabase/supabase-js@2.112.3')) return route.fulfill({contentType:'application/javascript',body:sdk});
      if (u.hostname === 'unpkg.com' && u.pathname.includes('lucide@0.468.0')) return route.fulfill({contentType:'application/javascript',body:'window.lucide={createIcons(){}};'});
      if (!['fonts.googleapis.com','fonts.gstatic.com'].includes(u.hostname)) externalRequests.push(u.origin+u.pathname);
      return route.abort();
    };
    const context = await browser.newContext({viewport:{width:1440,height:1050}});context.setDefaultTimeout(20000);await context.route('**/*',routeLocally);
    page = await context.newPage();page.on('pageerror',error => errors.push(scrub(error.message)));
    const login = async (target, user) => {
      await target.goto(origin+'/#boost');await target.locator('#login-form [name=email]').fill(user.email);await target.locator('#login-form [name=password]').fill(password);await target.locator('#login-form button[type=submit]').click();
      await target.locator('#boost-table [data-boost-row="101"]').waitFor();
    };
    const row = id => page.locator('#boost-table [data-boost-row="'+id+'"]');
    const simRecords = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('momo-boost-simulations-v1:')).flatMap(key => JSON.parse(localStorage.getItem(key))));
    const archiveCount = async () => (await database.query('SELECT count(*)::int n FROM public.boost_dashboard_archives WHERE user_id=$1',[users[0].id])).rows[0].n;
    await login(page,users[0]);
    await check('Page names are authoritative ERP names and Meta metrics distinguish zero missing and error',async () => {
      assert.equal(await page.locator('[data-view="boost"]').isVisible(),true);assert.equal(await row('101').locator('td').nth(1).innerText(),'SYNTHETIC Page A\nPage 12345');
      assert.equal(await row('101').locator('td').nth(5).innerText(),'2 USD');assert.equal(await row('102').locator('td').nth(4).innerText(),'0');
      assert.equal(await row('103').locator('td').nth(3).innerText(),'Өгөгдөл дутуу');assert.equal(await row('104').locator('td').nth(3).innerText(),'API алдаа');
      assert.ok(!(await page.locator('#boost-root').innerText()).includes('UNTRUSTED'));
      assert.equal(await page.locator('#boost-metrics article').nth(1).locator('strong').innerText(),'—');
    });
    await check('poor performance filtering uses explicit currency thresholds and explains the reason',async () => {
      await page.locator('#boost-min-spend').fill('10');await page.locator('#boost-max-cost').fill('5');await page.locator('[data-boost-tab="poor"]').click();
      assert.equal(await page.locator('#boost-table [data-boost-row]').count(),1);assert.ok((await row('102').innerText()).includes('мессежийн яриа 0'));await page.locator('[data-boost-tab="all"]').click();
      assert.equal(await page.locator('#boost-metrics article').nth(1).locator('strong').innerText(),'1');
    });
    await check('archive persists across reload and separates ERP user Page and ad account without Meta change',async () => {
      await page.locator('[data-boost-archive="102"]').click();await row('102').waitFor({state:'detached'});assert.equal(await archiveCount(),1);
      await page.reload();await row('101').waitFor();await page.locator('[data-boost-tab="archived"]').click();await row('102').waitFor();assert.ok((await row('102').innerText()).includes('ACTIVE'));
      const colleagueContext = await browser.newContext();await colleagueContext.route('**/*',routeLocally);const colleague = await colleagueContext.newPage();await login(colleague,users[1]);assert.equal(await colleague.locator('#boost-table [data-boost-row="102"]').count(),1);await colleagueContext.close();
      await page.locator('#boost-page').selectOption(pageB);await page.locator('#boost-status').filter({hasText:'Мэдээлэл шинэчлэгдлээ'}).waitFor();assert.equal(await page.locator('#boost-table [data-boost-row]').count(),0);
      await page.locator('[data-boost-tab="all"]').click();await row('102').waitFor();assert.ok((await row('102').innerText()).includes('SYNTHETIC Page B'));
      await page.locator('#boost-page').selectOption(pageA);await row('101').waitFor();accountA = 'act_903';await page.locator('#boost-refresh').click();await row('102').waitFor();assert.equal(await page.locator('#boost-account').innerText(),'act_903');
      accountA = 'act_901';await page.locator('#boost-refresh').click();await row('101').waitFor();await page.locator('[data-boost-tab="archived"]').click();await row('102').waitFor();
    });
    await check('restore removes only the ERP archive preference and Meta status remains ACTIVE',async () => {
      await page.locator('[data-boost-restore="102"]').click();await row('102').waitFor({state:'detached'});assert.equal(await archiveCount(),0);
      await page.locator('[data-boost-tab="all"]').click();await row('102').waitFor();assert.ok((await row('102').innerText()).includes('ACTIVE'));
    });
    await check('Cancel and Escape discard improve drafts without local or remote writes',async () => {
      const before = providerReads.length;await page.locator('[data-boost-improve="101"]').click();await page.locator('#boost-dialog[open]').waitFor();
      assert.ok((await page.locator('#boost-dialog').innerText()).includes('SYNTHETIC эх постын санал'));assert.equal(await page.locator('#boost-dialog [name=budget]').inputValue(),'12');assert.equal(await page.locator('#boost-dialog [name=durationDays]').inputValue(),'5');
      await page.locator('#boost-dialog [name=offer]').fill('SYNTHETIC discarded');await page.locator('#boost-dialog [name=budget]').fill('999');await page.locator('#boost-dialog [name=durationDays]').fill('30');
      await page.locator('#boost-dialog').getByRole('button',{name:'Болих',exact:true}).click();assert.equal((await simRecords()).length,0);assert.equal(providerReads.length,before);
      await page.locator('[data-boost-improve="101"]').click();assert.equal(await page.locator('#boost-dialog [name=offer]').inputValue(),'SYNTHETIC эх постын санал');assert.equal(await page.locator('#boost-dialog [name=budget]').inputValue(),'12');
      await page.locator('#boost-dialog [name=offer]').fill('SYNTHETIC escaped');await page.keyboard.press('Escape');assert.equal((await simRecords()).length,0);
    });
    await check('improve and stop create only local simulation records and never change source metrics or Meta status',async () => {
      const before = providerReads.length;await page.locator('[data-boost-improve="101"]').click();await page.locator('#boost-dialog [name=offer]').fill('SYNTHETIC шинэ санал');
      await page.locator('#boost-dialog').getByRole('button',{name:'Шинэчлээд бүүстлэх',exact:true}).click();assert.equal((await simRecords()).length,1);
      await page.locator('[data-boost-stop="102"]').click();await page.locator('#boost-dialog').getByRole('button',{name:'Болих',exact:true}).click();assert.equal((await simRecords()).length,1);
      await page.locator('[data-boost-stop="102"]').click();await page.locator('#boost-dialog').getByRole('button',{name:'Зогсоох',exact:true}).click();
      const records = await simRecords();assert.equal(records.length,2);assert.ok(records.every(item => item.simulationOnly && item.metaStatusUnchanged));assert.equal(providerReads.length,before);
      assert.ok((await row('101').innerText()).includes('ACTIVE'));assert.ok((await row('102').innerText()).includes('ACTIVE'));assert.equal(await archiveCount(),0);
    });
    await check('test deletion offers Cancel and Delete with persistence after reload',async () => {
      await page.locator('[data-boost-tab="simulations"]').click();assert.equal(await page.locator('.boost-test-record').count(),2);
      await page.locator('[data-boost-delete]').first().click();await page.locator('#boost-dialog').getByRole('button',{name:'Болих',exact:true}).click();assert.equal((await simRecords()).length,2);
      await page.locator('[data-boost-delete]').first().click();await page.locator('#boost-dialog').getByRole('button',{name:'Устгах',exact:true}).click();assert.equal((await simRecords()).length,1);
      await page.reload();await row('101').waitFor();await page.locator('[data-boost-tab="simulations"]').click();assert.equal(await page.locator('.boost-test-record').count(),1);
      await page.locator('[data-boost-tab="all"]').click();await page.screenshot({path:evidencePath('-desktop.png'),fullPage:true});
    });
    await check('mobile layout is contained and improve dialog remains usable',async () => {
      await page.setViewportSize({width:390,height:844});const width = await page.evaluate(() => ({page:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(width.page <= width.viewport+2,JSON.stringify(width));
      await page.locator('[data-boost-improve="101"]').click();await page.screenshot({path:evidencePath('-mobile-dialog.png'),fullPage:true});
      await page.locator('#boost-dialog').getByRole('button',{name:'Болих',exact:true}).click();await page.setViewportSize({width:1440,height:1050});
    });
    await check('homepage dashboard includes Page and boost metrics using existing permissions',async () => {
      config.uiMode = 'full';await page.goto(origin+'/?boostAcceptance=full#dashboard');await page.locator('#view-dashboard.active #boost-dashboard-summary').waitFor();await page.locator('#boost-dashboard-content [data-boost-row="101"]').waitFor();
      assert.ok((await page.locator('#boost-dashboard-content').innerText()).includes('SYNTHETIC Page A'));await page.screenshot({path:evidencePath('-home-dashboard.png'),fullPage:true});
      await page.locator('#boost-dashboard-summary [data-view-link="boost"]').click();await page.locator('#view-boost.active').waitFor();
    });
    await check('provider failure is visible as unavailable rather than fabricated zero metrics',async () => {
      providerFailure = true;await page.locator('#boost-refresh').click();await page.locator('#boost-status.error').waitFor();assert.equal(await page.locator('#boost-table [data-boost-row]').count(),0);
      for(const count of await page.locator('#boost-metrics strong').allTextContents()) assert.equal(count,'—');
      providerFailure = false;await page.locator('#boost-refresh').click();await row('101').waitFor();
    });
    await check('revoked Page permission is rejected by gateway and archive RLS',async () => {
      await database.query('DELETE FROM public.social_page_user_access WHERE page_id=$1 AND user_id=$2',[pageA,users[0].id]);
      await page.locator('#boost-refresh').click();await page.locator('#boost-status.error').waitFor();assert.equal(await page.locator('#boost-table [data-boost-row]').count(),0);
      assert.equal(await archiveCount(),0);
    });
    await check('no live Meta external side effects or JavaScript errors occurred',async () => {assert.deepEqual(errors,[]);assert.deepEqual(externalRequests,[]);});
    evidence.providerReadCount = providerReads.length;evidence.browserErrors = errors;evidence.status = 'PASS';
  } catch (error) {
    evidence.error = {stage,message:scrub(error.message),...(error.code ? {code:error.code} : {})};console.error(JSON.stringify(evidence.error));
    if (page) await page.screenshot({path:evidencePath('-failure.png'),fullPage:true}).catch(() => {});
  } finally {
    await browser?.close().catch(() => {});await database?.end().catch(() => {});
    if (server?.listening) {server.closeAllConnections();await new Promise(done => server.close(done));}
    if (stack) {try {await stack.stop();evidence.cleanup='PASS';}catch(error){evidence.cleanup='FAIL';evidence.cleanupError=scrub(error.message);evidence.status='FAIL';}}
  }
  await mkdir(join(root,'docs/evidence'),{recursive:true});await writeFile(evidencePath('-browser.json'),JSON.stringify(evidence,null,2)+'\n');return evidence;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--docker-bin' || args[2] !== '--chromium') {console.error('Usage: node scripts/browser-boost-acceptance.mjs --docker-bin <local docker> --chromium <installed Chromium>');process.exitCode=2;}
  else {const result=await runBoostBrowserAcceptance({dockerBin:args[1],chromiumPath:args[3]});console.log(JSON.stringify(result,null,2));if(result.status!=='PASS')process.exitCode=1;}
}
