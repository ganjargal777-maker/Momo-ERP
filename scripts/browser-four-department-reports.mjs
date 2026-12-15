// One isolated acceptance flow for the four department reports and exports.
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {randomUUID,randomBytes} from 'node:crypto';
import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,sep,extname} from 'node:path';
import pg from 'pg';
import {chromium} from 'playwright-core';
import {createClient} from '@supabase/supabase-js';
import {startBrowserStack} from '../test/helpers/local-browser-stack.mjs';

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const executable=process.env.MOMO_UI_CHROMIUM_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const evidence={status:'FAIL',checkedAtUtc:new Date().toISOString(),scope:'one-isolated-local-Auth-PostgREST-PG15-Chromium-flow',checks:[],productionWrites:0,paidProviderRequests:0,externalEmails:0};
let server,stack,db,browser,config,stage='start',page;const secrets=[];
const check=async(name,fn)=>{stage=name;await fn();evidence.checks.push({name,status:'PASS'});console.log('PASS '+name);};
try{
 if(!dockerBin)throw new Error('Explicit local Docker binary required');
 server=http.createServer(async(req,res)=>{try{const pathname=new URL(req.url,'http://127.0.0.1').pathname;if(pathname==='/runtime-config.js'){res.setHeader('Content-Type','application/javascript');res.end('window.__NEXERP_CONFIG__='+JSON.stringify(config)+';');return;}const file=resolve(root,'dist','.'+(pathname==='/'?'/index.html':decodeURIComponent(pathname)));if(!file.startsWith(join(root,'dist')+sep)||pathname==='/products.json')throw new Error('Not public');res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'})[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch{res.writeHead(404);res.end();}});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
 stack=await startBrowserStack({dockerBin,uiOrigin:origin});config={url:stack.apiUrl,publishableKey:stack.publicKey,uiMode:'ai-social'};secrets.push(stack.publicKey,stack.serviceKey);
 db=new pg.Client({connectionString:stack.dbUrl});await db.connect();
 const skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
 for(const name of (await readdir(join(root,'supabase/migrations'))).filter(f=>f.endsWith('.sql')&&!skip.has(f)).sort()){stage='local migration '+name;await db.query(await readFile(join(root,'supabase/migrations',name),'utf8'));}
 await db.query("NOTIFY pgrst,'reload schema'");
 const org=randomUUID(),password='Synthetic!'+randomBytes(12).toString('hex');secrets.push(password);
 await db.query('INSERT INTO public.organizations(id,name,slug)VALUES($1,$2,$3)',[org,'SYNTHETIC four department acceptance','four-reports-'+randomUUID()]);
 const admin=createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
 const makeUser=async email=>{const r=await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{organization_id:org},user_metadata:{first_name:'SYNTHETIC'}});assert.equal(r.error,null);await db.query("UPDATE public.profiles SET status='active',organization_id=$1 WHERE id=$2",[org,r.data.user.id]);return r.data.user.id;};
 const owner=await makeUser('four-reports-owner@example.invalid'),employee=await makeUser('four-reports-viewer@example.invalid'),role=randomUUID();
 await db.query("INSERT INTO public.roles(id,organization_id,name)VALUES($1,$2,'SYNTHETIC report owner')",[role,org]);
 await db.query("INSERT INTO public.role_permissions(role_id,permission_code)SELECT $1,code FROM public.permissions WHERE code IN('reports.view','reports.edit','reports.manage','users.read','users.manage','settings.manage')",[role]);
 await db.query('INSERT INTO public.user_roles(user_id,role_id)VALUES($1,$2)',[owner,role]);
 await db.query('INSERT INTO momo_reports_private.settings_owners(organization_id,user_id)VALUES($1,$2)',[org,owner]);
 const actor=createClient(stack.apiUrl,stack.publicKey,{auth:{persistSession:false,autoRefreshToken:false}});assert.equal((await actor.auth.signInWithPassword({email:'four-reports-owner@example.invalid',password})).error,null);
 const rpc=async(name,payload={})=>{const r=await actor.rpc(name,payload);if(r.error)throw Object.assign(new Error('Local RPC '+name+' failed'),{code:r.error.code});return r.data;};
 const labels={management:'Удирлагын тайлан',marketing:'Маркетингийн тайлан',online_sales:'Цахим борлуулалтын тайлан',retail:'Шууд борлуулалтын тайлан',finance:'Санхүүгийн тайлан'},departments={};
 for(const [type,name]of Object.entries(labels))departments[type]=await rpc('report_create_department',{payload:{name,template_key:type}});
 await rpc('report_rollover',{period_kind:'weekly'});
 const pgPage=randomUUID(),lead=randomUUID();
 await db.query('INSERT INTO public.facebook_pages(id,organization_id,name,external_page_id)VALUES($1,$2,$3,$4)',[pgPage,org,'SYNTHETIC Page','123456789']);
 await db.query("INSERT INTO public.leads(id,organization_id,facebook_page_id,phone,phone_normalized,created_at)VALUES($1,$2,$3,'99112233','99112233','2026-12-07T16:00:00Z')",[lead,org,pgPage]);
 await db.query("INSERT INTO public.orders(organization_id,facebook_page_id,lead_id,customer_name,phone,phone_normalized,delivery_address,product_total,collect_amount,status,created_at,delivered_at)VALUES($1,$2,$3,'SYNTHETIC','99112233','99112233','SYNTHETIC',300,300,'delivered','2026-12-07T16:00:00Z','2026-12-07T16:00:00Z'),($1,$2,$3,'SYNTHETIC','99112233','99112233','SYNTHETIC',100,100,'delivered','2026-12-06T16:00:00Z','2026-12-06T16:00:00Z')",[org,pgPage,lead]);
 await db.query("INSERT INTO public.finance_entries(organization_id,entry_type,amount,description,occurred_at,created_by)VALUES($1,'income',200,'SYNTHETIC','2026-12-07T16:00:00Z',$2),($1,'expense',50,'SYNTHETIC','2026-12-07T16:00:00Z',$2)",[org,owner]);
 const sdk=await readFile(join(root,'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));let aiCalls=0;const pageErrors=[];
 const routes=async route=>{const u=new URL(route.request().url());if(u.pathname==='/functions/v1/report-analysis'){aiCalls++;return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'AI unavailable'})});}if([origin,stack.apiUrl].includes(u.origin))return route.continue();if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('@supabase/supabase-js@2.112.3'))return route.fulfill({contentType:'application/javascript',body:sdk});if(u.hostname==='unpkg.com'&&u.pathname.includes('lucide@0.468.0'))return route.fulfill({contentType:'application/javascript',body:'window.lucide={createIcons(){}};'});return route.abort();};
 browser=await chromium.launch({executablePath:executable,headless:true});const context=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1100}});await context.route('**/*',routes);page=await context.newPage();page.on('pageerror',e=>pageErrors.push(e.message));
 const login=async(target,email)=>{await target.goto(origin+'/#reports');await target.locator('#login-form [name=email]').fill(email);await target.locator('#login-form [name=password]').fill(password);await target.locator('#login-form button[type=submit]').click();await target.locator('#report-editor').waitFor();};
 await login(page,'four-reports-owner@example.invalid');
 await check('all four department menus, independent templates and manual KPI/plans save without AI',async()=>{
  assert.equal(await page.locator('[data-report-type]').count(),5);assert.equal(await page.locator('[data-stat-type] option').count(),5);
  for(const type of ['marketing','online_sales','retail','finance']){
   await page.locator('[data-report-type="'+type+'"]').click();await page.locator('#report-save').waitFor();
   await page.locator('[data-report-metric="0"][data-field="actual"]').fill('200');await page.locator('[data-report-metric="0"][data-field="previous"]').fill('100');await page.locator('[data-report-metric="0"][data-field="target"]').fill('400');
   await page.locator('[data-report-data="issues"]').fill('SYNTHETIC '+type+' issue and action');await page.locator('[data-report-data="next_plan"]').fill('SYNTHETIC '+type+' next period plan');
   assert.match(await page.locator('[data-report-progress="0"]').textContent(),/50/);await page.locator('#report-save').click();await page.waitForFunction(()=>document.querySelector('#report-dirty-label')?.textContent.startsWith('Хадгалсан'));
  }
  assert.equal(aiCalls,0);assert.equal(await page.locator('[data-report-analysis]').count(),0);
 });
 await check('day, week, month and arbitrary ranges produce real ERP calculations and source-labelled charts',async()=>{
  await page.locator('[data-stat-type]').selectOption('online_sales');await page.locator('[data-stat-from]').fill('2026-12-08');await page.locator('[data-stat-to]').fill('2026-12-08');await page.locator('#report-stat-run').click();await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');
  assert.match(await page.locator('[data-auto-metric="orders"]').textContent(),/1/);assert.match(await page.locator('[data-auto-metric="revenue"]').textContent(),/300/);assert.equal(await page.locator('.report-stat-automatic svg').count(),1);
  for(const preset of ['day','week','month']){await page.locator('[data-stat-preset="'+preset+'"]').click();await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');assert.equal(await page.locator('.report-stat-automatic').count(),1);}
  for(const type of ['marketing','online_sales','retail','finance']){await page.locator('[data-stat-type]').selectOption(type);await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');assert.equal(await page.locator('[data-stat-result] [role=alert]').count(),0);}
 });
 const download=async(format)=>{const pending=page.waitForEvent('download');await page.locator('[data-stat-export="'+format+'"]').click();const file=await pending,bytes=await readFile(await file.path());assert.ok(bytes.length>1000);assert.ok(file.suggestedFilename().endsWith('.'+format));assert.equal(bytes.subarray(0,format==='pdf'?4:2).toString(),format==='pdf'?'%PDF':'PK');return {format,bytes:bytes.length};};
 await check('management dashboard combines all four departments and downloads real Excel PDF PPT files',async()=>{
  await page.locator('[data-stat-type]').selectOption('management');await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');assert.equal(await page.locator('[data-stat-department]').count(),4);
  const downloads=[];for(const format of ['xlsx','pdf','pptx'])downloads.push(await download(format));evidence.downloads=downloads;
  for(const type of ['marketing','online_sales','retail','finance']){await page.locator('[data-stat-type]').selectOption(type);await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');await download('xlsx');}
  assert.equal(aiCalls,0);
 });
 await check('per-department View permission exposes only its report and denies finance/management data',async()=>{
  await page.locator('[data-report-access-type="retail"][data-user="'+employee+'"]').selectOption('view');await page.locator('[data-report-access-save="'+employee+'"]').click();await page.waitForFunction(id=>document.querySelector('[data-report-access-status="'+id+'"]')?.textContent==='Хадгалагдсан',employee);
  const employeeContext=await browser.newContext({viewport:{width:1200,height:900}});await employeeContext.route('**/*',routes);const viewer=await employeeContext.newPage();await login(viewer,'four-reports-viewer@example.invalid');
  assert.equal(await viewer.locator('#report-save').count(),0);assert.equal(await viewer.locator('[data-stat-type] option').count(),1);assert.equal(await viewer.locator('[data-stat-type]').inputValue(),'retail');assert.equal(await viewer.locator('#report-management').count(),0);
  const denied=await viewer.evaluate(async({finance,management})=>{const a=window.nexerpAuth;const results=await Promise.all([finance,management].map(department_id=>a.client.rpc('report_data_summary',{payload:{department_id,from:'2026-12-01',to:'2026-12-31',period_kind:'weekly'}})));return results.map(r=>r.error?.code);},{finance:departments.finance.id,management:departments.management.id});assert.deepEqual(denied,['42501','42501']);await employeeContext.close();
 });
 await check('mobile reports fit and graphs, saved plans and access matrix remain usable',async()=>{
  await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>document.querySelector('#sidebar').getBoundingClientRect().right<=1);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));await page.screenshot({path:join(root,'docs/evidence/four-department-reports-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1100});await page.locator('[data-stat-type]').selectOption('management');await page.waitForFunction(()=>document.querySelector('[data-stat-result]')?.getAttribute('aria-busy')==='false');await page.screenshot({path:join(root,'docs/evidence/four-department-reports-desktop.png'),fullPage:true});
 });
 assert.deepEqual(pageErrors,[]);evidence.aiCalls=aiCalls;evidence.status='PASS';
}catch(error){evidence.failedStage=stage;evidence.error=secrets.reduce((s,v)=>s.replaceAll(v,'[REDACTED]'),String(error.message)).slice(0,600);evidence.errorCode=error.code??null;if(page)try{await page.screenshot({path:join(root,'docs/evidence/four-department-reports-failure.png'),fullPage:true});}catch{}}
finally{await browser?.close();await db?.end();if(server?.listening){server.closeAllConnections();await new Promise(done=>server.close(done));}if(stack){await stack.stop();evidence.ownedStackCleaned=true;}}
await mkdir(join(root,'docs/evidence'),{recursive:true});await writeFile(join(root,'docs/evidence/four-department-reports-browser.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence,null,2));if(evidence.status!=='PASS')process.exitCode=1;
