// Real, fresh local Auth/PostgREST/PG15 and Chromium. No production credentials.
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
import { createReportAnalysisHandler } from '../supabase/functions/report-analysis/handler.mjs';

const root = resolve(import.meta.dirname, '..');
const types = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png' };
const pause = ms => new Promise(done => setTimeout(done, ms));

export async function runReportBrowserAcceptance({ dockerBin, chromiumPath } = {}) {
  const evidence = { checkedAtUtc:new Date().toISOString(), scope:'fresh-loopback-GoTrue-PostgREST-PG15-Chromium',
    checks:[], status:'FAIL', productionWrites:0, externalEmails:0, liveOpenAIRequests:0,
    hostedProductionVerified:false, aiProvider:'synthetic mock; actual auth/RLS/store handler', iconMockOnly:true };
  let server, stack, database, browser, config, activePage, stage='start';
  const secrets=[];
  const safe = value => secrets.reduce((text,secret)=>secret?text.replaceAll(secret,'[REDACTED]'):text,String(value))
    .replace(/https?:\/\/[^\s"'<>]+/gu,address=>{try{const u=new URL(address);return u.origin+u.pathname;}catch{return '[URL]';}}).slice(0,450);
  const check = async(name,fn)=>{stage=name;await fn();evidence.checks.push({name,status:'PASS'});console.log('PASS '+name);};
  try {
    server=http.createServer(async(req,res)=>{
      try {
        const pathname=new URL(req.url,'http://127.0.0.1').pathname;
        if(pathname==='/runtime-config.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});res.end('window.__NEXERP_CONFIG__='+JSON.stringify(config)+';');return;}
        const file=resolve(root,'dist','.'+(pathname==='/'?'/index.html':decodeURIComponent(pathname)));
        if(!file.startsWith(join(root,'dist')+sep)||pathname==='/products.json')throw new Error('Not public');
        res.writeHead(200,{'Content-Type':(types[extname(file)]??'application/octet-stream')+'; charset=utf-8','Cache-Control':'no-store'});res.end(await readFile(file));
      }catch{res.writeHead(404);res.end();}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    stage='start owned local Supabase stack';stack=await startBrowserStack({dockerBin,uiOrigin:origin});
    secrets.push(stack.publicKey,stack.serviceKey);config={url:stack.apiUrl,publishableKey:stack.publicKey,uiMode:'ai-social'};
    database=new pg.Client({connectionString:stack.dbUrl});await database.connect();
    const skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
    await check('all non-production-bootstrap migrations compile on the fresh local database',async()=>{
      const files=(await readdir(join(root,'supabase/migrations'))).filter(file=>file.endsWith('.sql')&&!skip.has(file)).sort();
      for(const file of files){stage='migration '+file;await database.query('BEGIN');try{await database.query(await readFile(join(root,'supabase/migrations',file),'utf8'));await database.query('COMMIT');}catch(error){await database.query('ROLLBACK');throw Object.assign(new Error('Migration failed '+file),{code:error.code});}}
      await database.query("NOTIFY pgrst, 'reload schema'");evidence.appliedMigrations=files.length;
    });
    const org=randomUUID(),userPassword='Synthetic!'+randomBytes(12).toString('hex');secrets.push(userPassword);
    await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)',[org,'SYNTHETIC reports acceptance','report-browser-'+randomUUID()]);
    const admin=createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const created=await admin.auth.admin.createUser({email:'reports-browser@example.invalid',password:userPassword,email_confirm:true,app_metadata:{organization_id:org},user_metadata:{first_name:'SYNTHETIC'}});
    assert.equal(created.error,null);const user=created.data.user.id,role=randomUUID();
    await database.query("UPDATE public.profiles SET organization_id=$1,status='active' WHERE id=$2",[org,user]);
    await database.query("INSERT INTO public.roles(id,organization_id,name) VALUES($1,$2,'Synthetic report manager')",[role,org]);
    await database.query("INSERT INTO public.role_permissions(role_id,permission_code) SELECT $1,code FROM public.permissions WHERE code IN('reports.view','reports.edit','reports.manage','users.read','users.manage','settings.manage')",[role]);
    await database.query('INSERT INTO public.user_roles(user_id,role_id) VALUES($1,$2)',[user,role]);
    await database.query('INSERT INTO momo_reports_private.settings_owners(organization_id,user_id) VALUES($1,$2)',[org,user]);
    const staffResult=await admin.auth.admin.createUser({email:'reports-editor@example.invalid',password:userPassword,email_confirm:true,app_metadata:{organization_id:org},user_metadata:{first_name:'SYNTHETIC EDITOR'}});
    assert.equal(staffResult.error,null);const staff=staffResult.data.user.id;
    await database.query("UPDATE public.profiles SET organization_id=$1,status='active' WHERE id=$2",[org,staff]);
    const actor=createClient(stack.apiUrl,stack.publicKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const signed=await actor.auth.signInWithPassword({email:'reports-browser@example.invalid',password:userPassword});assert.equal(signed.error,null);
    const rpc=async(name,parameters={})=>{const result=await actor.rpc(name,parameters);if(result.error)throw Object.assign(new Error('Local RPC failed '+name),{code:result.error.code});return result.data;};
    await pause(500);
    const department=await rpc('report_create_department',{payload:{name:'Маркетингийн тайлан',template_key:'marketing'}});
    const management=await rpc('report_create_department',{payload:{name:'Удирлагын тайлан',template_key:'management'}});
    evidence.departmentCount=2;
    await rpc('report_rollover',{period_kind:'weekly'});
    const current=(await database.query("SELECT * FROM public.periodic_reports WHERE department_id=$1 AND period_type='weekly' ORDER BY period_start DESC",[department.id])).rows[0];assert.ok(current?.id);
    const old=(await database.query("INSERT INTO public.periodic_reports(organization_id,department_id,period_type,period_start,period_end,title,data,created_by,updated_by,archived_at) SELECT $1,$2,'weekly',$3::date-7,$4::date-7,'SYNTHETIC өмнөх долоо хоног',$5::jsonb,$6,$6,now() RETURNING id,data",[org,department.id,current.period_start,current.period_end,JSON.stringify({metrics:[{key:'revenue',label:'Орлого',unit:'₮',scope:'',actual:12345,previous:null,target:null}],summary:'SYNTHETIC archive retained',actions:[]}),user])).rows[0];
    const sdk=await readFile(join(root,'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));
    let aiRequests=0;
    const handler=createReportAnalysisHandler({createClient,env:name=>({SUPABASE_URL:stack.apiUrl,SUPABASE_ANON_KEY:stack.publicKey,SUPABASE_SERVICE_ROLE_KEY:stack.serviceKey,OPENAI_API_KEY:'sk-synthetic-not-a-live-key',REPORT_AI_MODEL:'synthetic-model',REPORT_ALLOWED_ORIGINS:origin})[name],fetchImpl:async(input,init)=>{const url=new URL(typeof input==='string'?input:input.url);if(url.origin===stack.apiUrl)return fetch(input,init);assert.equal(url.href,'https://api.openai.com/v1/responses');aiRequests++;return new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'SYNTHETIC баталгаажуулсан анализ',findings:['Бүртгэсэн тоон мэдээлэлд суурилсан дүгнэлт.'],risks:[],recommendations:['Дараагийн төлөвлөгөөг хянах.'],missing_data:[]})}]}]}),{status:200,headers:{'Content-Type':'application/json'}});}});
    browser=await chromium.launch({executablePath:chromiumPath,headless:true});
    const context=await browser.newContext({viewport:{width:1440,height:1100}});
    const pageErrors=[];evidence.pageErrors=pageErrors;
    const routeLocally=async route=>{
      const request=route.request(),u=new URL(request.url());
      if(u.origin===stack.apiUrl&&u.pathname==='/functions/v1/report-analysis'){
        const response=await handler(new Request(request.url(),{method:request.method(),headers:await request.allHeaders(),...(request.postData()?{body:request.postData()}: {})}));
        return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
      }
      if([origin,stack.apiUrl].includes(u.origin))return route.continue();
      if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('@supabase/supabase-js@2.112.3'))return route.fulfill({contentType:'application/javascript',body:sdk});
      if(u.hostname==='unpkg.com'&&u.pathname.includes('lucide@0.468.0'))return route.fulfill({contentType:'application/javascript',body:'window.lucide={createIcons(){}};'});
      return route.abort();
    };
    await context.route('**/*',routeLocally);
    const page=await context.newPage();activePage=page;page.on('pageerror',error=>pageErrors.push(safe(error.message)));
    await page.goto(origin+'/#reports');
    await page.locator('#login-form [name=email]').fill('reports-browser@example.invalid');
    await page.locator('#login-form [name=password]').fill(userPassword);await page.locator('#login-form button[type=submit]').click();
    await page.locator('#view-reports.active #periodic-report-root').waitFor();
    await check('report-only employee can navigate directly to released Reports',async()=>{
      await page.locator('#report-editor').waitFor();
      assert.equal(await page.locator('[data-view="reports"]').isVisible(),true);
      assert.equal(await page.locator('[data-view="reports"] .nav-soon').count(),0);
      assert.equal(await page.locator('#legacy-record-reports').isVisible(),false);
    });
    await check('exactly two report types isolate management and marketing with unsaved-change protection',async()=>{
      assert.equal(await page.locator('[data-report-type]').count(),2);
      assert.equal(await page.locator('#report-department-filter').inputValue(),management.id);
      await page.locator('[data-report-type="marketing"]').click();await page.locator('#report-save').waitFor();
      assert.equal(await page.locator('#report-department-filter').inputValue(),department.id);
      await page.locator('[data-report-metric="0"][data-field="actual"]').fill('99');
      await page.locator('[data-report-type="management"]').click();await page.locator('[data-report-cancel]').waitFor();
      await page.locator('[data-report-cancel]').click();
      assert.equal(await page.locator('[data-report-metric="0"][data-field="actual"]').inputValue(),'99');
      await page.locator('[data-report-type="management"]').click();await page.locator('[data-report-discard]').click();await page.locator('#report-save').waitFor();
      assert.equal(await page.locator('#report-department-filter').inputValue(),management.id);
      await page.locator('[data-report-type="marketing"]').click();await page.locator('#report-save').waitFor();
    });
    await page.locator('#report-editor [data-report-metric="9"]').first().waitFor();
    const metric=(index,field)=>page.locator(`[data-report-metric="${index}"][data-field="${field}"]`);
    await check('manual inputs calculate change, target achievement and spend/revenue immediately',async()=>{
      await metric(0,'previous').fill('100');await metric(0,'actual').fill('200');await metric(0,'target').fill('300');
      await metric(4,'previous').fill('500');await metric(4,'actual').fill('1000');await metric(4,'target').fill('2000');
      assert.equal(await metric(5,'actual').inputValue(),'20');assert.equal(await metric(5,'actual').isDisabled(),true);
      assert.match(await page.locator('[data-report-change="0"]').textContent(),/100/);
      assert.match(await page.locator('[data-report-progress="4"]').textContent(),/50/);
      assert.match(await page.locator('#report-live-totals').textContent(),/1[\s,]?000/);
      await page.locator('[data-report-data="summary"]').fill('SYNTHETIC weekly result <img src=x onerror="window.__reportXss=true">');
      await page.locator('[data-report-data="next_plan"]').fill('SYNTHETIC next period plan.');
      await page.locator('[data-report-add-action]').click();
      await page.locator('[data-report-action="0"][data-field="title"]').fill('SYNTHETIC campaign review');
      await page.locator('[data-report-action="0"][data-field="owner"]').fill('SYNTHETIC owner');
    });
    await check('real Auth token renewal preserves the open unsaved report and owner controls',async()=>{
      const same=await page.evaluate(async()=>{
        const before=window.nexerpAuth;const result=await before.client.auth.refreshSession();
        await new Promise(resolve=>setTimeout(resolve,250));return !result.error&&window.nexerpAuth===before&&before.settingsOwner;
      });assert.equal(same,true);assert.equal(await metric(0,'actual').inputValue(),'200');
      assert.equal(await page.locator('[data-view="settings"]').isVisible(),true);
    });
    await check('save persists inputs and automatically stores AI for the exact department and version',async()=>{
      await page.locator('#report-save').click();
      await page.locator('#report-ai-content').getByText('SYNTHETIC баталгаажуулсан анализ',{exact:true}).waitFor();
      const stored=(await database.query('SELECT * FROM public.periodic_reports WHERE id=$1',[current.id])).rows[0];
      assert.equal(stored.data.metrics[0].actual,200);assert.equal(stored.data.metrics[5].actual,20);
      assert.equal(stored.data.metrics[1].actual,null);assert.equal(stored.ai_version,stored.version);assert.equal(aiRequests,1);
      assert.equal(await page.evaluate(()=>Boolean(window.__reportXss)),false);
      await page.locator('[data-report-analysis]').click();
      await page.locator('#report-ai-content').getByText('SYNTHETIC баталгаажуулсан анализ',{exact:true}).waitFor();
      assert.equal(aiRequests,1,'same-version AI refresh is cached before provider');
    });
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:join(root,'docs/evidence/periodic-reports-desktop.png'),fullPage:true});
    await check('Slide show supports fullscreen dialog, keyboard navigation, exit and focus restoration',async()=>{
      await page.locator('[data-report-slideshow]').click();await page.locator('#report-slideshow[open]').waitFor();
      assert.match(await page.locator('#report-slide-counter').textContent(),/^1 \/ /);
      await page.keyboard.press('ArrowRight');assert.match(await page.locator('#report-slide-counter').textContent(),/^2 \/ /);
      await page.screenshot({path:join(root,'docs/evidence/periodic-reports-slideshow.png')});
      await page.keyboard.press('End');const counter=await page.locator('#report-slide-counter').textContent();assert.equal(counter.split(' / ')[0],counter.split(' / ')[1]);
      await page.keyboard.press('Home');assert.match(await page.locator('#report-slide-counter').textContent(),/^1 \/ /);
      await page.keyboard.press('Escape');await page.locator('#report-slideshow').waitFor({state:'detached'});
      assert.equal(await page.locator('[data-report-slideshow]').evaluate(el=>el===document.activeElement),true);
      assert.equal(await page.evaluate(()=>Boolean(window.__reportXss)),false);
    });
    await check('unsaved changes hide stale AI and slideshow clearly identifies the draft',async()=>{
      await metric(2,'actual').fill('100');
      assert.match(await page.locator('#report-ai-content').textContent(),/Хадгалаагүй/);
      assert.equal(await page.locator('#report-ai-content').getByText('SYNTHETIC баталгаажуулсан анализ',{exact:true}).count(),0);
      await page.locator('[data-report-slideshow]').click();await page.locator('#report-slideshow[open]').waitFor();
      assert.match(await page.locator('#report-slideshow .report-slide-note').textContent(),/Хадгалаагүй/);
      await page.keyboard.press('End');assert.doesNotMatch(await page.locator('#report-slide-canvas').textContent(),/SYNTHETIC баталгаажуулсан анализ/);
      await page.keyboard.press('Escape');await page.locator('#report-slideshow').waitFor({state:'detached'});
      await page.locator('[data-report-refresh]').click();await page.locator('[data-report-discard]').click();await page.locator('#report-save').waitFor();
      assert.equal(await metric(2,'actual').inputValue(),'');assert.equal(aiRequests,1);
    });
    await check('reload retains inputs and past weekly reports remain immutable in archive',async()=>{
      await page.reload();await page.locator('#report-editor').waitFor();await page.locator('[data-report-type="marketing"]').click();await page.locator('#report-save').waitFor();
      await metric(0,'actual').waitFor();assert.equal(await metric(0,'actual').inputValue(),'200');
      await page.locator('[data-report-archive="true"]').click();await page.locator(`[data-report-open="${old.id}"]`).waitFor();
      await metric(0,'actual').waitFor();assert.equal(await metric(0,'actual').inputValue(),'12345');assert.equal(await metric(0,'actual').isDisabled(),true);
      assert.equal(await page.locator('[data-report-save]').count(),0);
      assert.deepEqual((await database.query('SELECT data FROM public.periodic_reports WHERE id=$1',[old.id])).rows[0].data,old.data);
    });
    await check('monthly and quarterly tabs create separate idempotent current reports',async()=>{
      await page.locator('[data-report-archive="false"]').click();await page.locator('#report-save').waitFor();
      for(const kind of ['monthly','quarterly']){
        await page.locator(`[data-report-kind="${kind}"]`).click();await page.locator('#report-save').waitFor();
        assert.equal(await metric(0,'actual').inputValue(),'');
        await page.locator('[data-report-refresh]').click();await page.locator('#report-save').waitFor();
        const count=(await database.query('SELECT count(*)::int n FROM public.periodic_reports WHERE department_id=$1 AND period_type=$2',[department.id,kind])).rows[0].n;assert.equal(count,1);
      }
      const saved=(await database.query('SELECT data FROM public.periodic_reports WHERE id=$1',[current.id])).rows[0];assert.equal(saved.data.metrics[0].actual,200);
    });
    const accessSelect=(target,type)=>target.locator('[data-report-access-type="'+type+'"][data-user="'+staff+'"]');
    const saveAccess=async(target,managementLevel,marketingLevel)=>{
      await accessSelect(target,'management').selectOption(managementLevel);await accessSelect(target,'marketing').selectOption(marketingLevel);
      await target.locator('[data-report-access-save="'+staff+'"]').click();
      const wanted={management:managementLevel,marketing:marketingLevel};let found=false;
      for(let i=0;i<80;i++){
        const rows=(await database.query('SELECT d.template_key,a.can_edit FROM public.report_assignments a JOIN public.report_departments d ON d.id=a.department_id WHERE a.user_id=$1',[staff])).rows;
        const levels=Object.fromEntries(rows.map(row=>[row.template_key,row.can_edit?'edit':'view']));
        if(['management','marketing'].every(type=>(levels[type]??'none')===wanted[type])){found=true;break;}await pause(50);
      }
      assert.equal(found,true,'matrix levels persisted');
      await target.waitForFunction(id=>{const row=document.querySelector('[data-report-access-user="'+id+'"]');return row&&row.querySelector('[data-report-access-save]')?.disabled&&!row.textContent.includes('Хадгалж байна');},staff);
    };
    await check('Owner Settings directs periodic access to one employee matrix without duplicate edit controls',async()=>{
      await page.locator('[data-view="settings"]').click();await page.locator('#add-role').waitFor();await page.locator('#add-role').click();await page.locator('#role-modal.open').waitFor();
      assert.match(await page.locator('[data-sp-report-help]').textContent(),/Тайлан → Тайлангийн эрх/u);
      assert.equal(await page.locator('#role-form input[value="reports.edit"]').count(),0);
      assert.equal(await page.locator('#role-form input[value="reports.manage"]').count(),0);
      await page.locator('[data-sp-close]').click();await page.locator('[data-view="reports"]').click();await page.locator('#report-editor').waitFor();
      assert.equal(await page.locator('#report-management').isVisible(),true);
      assert.match(await page.locator('#report-management').textContent(),/Тайлангийн эрх/u);
      assert.equal(await page.locator('[data-report-access-user="'+user+'"] select').count(),0);
    });
    await check('single matrix grants View to a role-less employee while preserving the open report draft',async()=>{
      const input=metric(0,'actual');await input.fill('99');
      await saveAccess(page,'none','view');assert.equal(await input.inputValue(),'99');
      assert.equal((await database.query('SELECT count(*)::int n FROM public.user_roles WHERE user_id=$1',[staff])).rows[0].n,0);
      await page.screenshot({path:join(root,'docs/evidence/unified-report-access-desktop.png'),fullPage:true});
      await page.locator('[data-report-refresh]').click();await page.locator('[data-report-discard]').click();await page.locator('#report-editor').waitFor();
    });
    await check('matrix fits a mobile viewport with readable View and Edit selectors',async()=>{
      await page.setViewportSize({width:390,height:844});
      await page.waitForFunction(()=>document.querySelector('#sidebar').getBoundingClientRect().right<=1);
      const width=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(width.page<=width.viewport+2,JSON.stringify(width));
      assert.equal(await accessSelect(page,'marketing').isVisible(),true);
      await page.screenshot({path:join(root,'docs/evidence/unified-report-access-mobile.png'),fullPage:true});
      await page.setViewportSize({width:1440,height:1100});
    });
    await check('role-less assigned employee receives View without Settings or legacy analytics grants',async()=>{
      const staffContext=await browser.newContext({viewport:{width:1440,height:1000}});await staffContext.route('**/*',routeLocally);
      const employeePage=await staffContext.newPage();employeePage.on('pageerror',error=>pageErrors.push(safe(error.message)));
      await employeePage.goto(origin+'/#reports');await employeePage.locator('#login-form [name=email]').fill('reports-editor@example.invalid');await employeePage.locator('#login-form [name=password]').fill(userPassword);await employeePage.locator('#login-form button[type=submit]').click();await employeePage.locator('#report-editor').waitFor();
      const actual=employeePage.locator('[data-report-metric="0"][data-field="actual"]');
      assert.equal(await actual.inputValue(),'200');assert.equal(await actual.isDisabled(),true);
      assert.equal(await employeePage.locator('#report-management').count(),0);assert.equal(await employeePage.locator('#report-save').count(),0);
      assert.equal(await employeePage.locator('[data-report-type="management"]').isDisabled(),true);assert.equal(await employeePage.locator('[data-view="settings"]').isVisible(),false);
      assert.deepEqual(await employeePage.evaluate(()=>['periodic_reports.view','periodic_reports.edit','reports.view','reports.edit','settings.manage'].map(code=>window.nexerpAuth.can(code))),[true,false,false,false,false]);
      await employeePage.goto(origin+'/#settings');await employeePage.locator('#report-editor').waitFor();assert.equal(await employeePage.locator('#view-settings.active').count(),0);
      const stalePage=await context.newPage();await stalePage.goto(origin+'/#reports');await stalePage.locator('#report-management').waitFor();
      await saveAccess(page,'none','edit');
      await accessSelect(stalePage,'management').selectOption('view');await stalePage.locator('[data-report-access-save="'+staff+'"]').click();await stalePage.locator('[data-report-access-reload="'+staff+'"]').waitFor();
      assert.equal(await accessSelect(stalePage,'management').inputValue(),'view');assert.equal((await database.query('SELECT count(*)::int n FROM public.report_assignments WHERE user_id=$1 AND department_id=$2',[staff,management.id])).rows[0].n,0);
      await stalePage.close();
      await employeePage.goto(origin+'/#reports');await employeePage.reload();await employeePage.locator('#report-save').waitFor();
      await actual.fill('250');await employeePage.locator('#report-save').click();await employeePage.locator('#report-ai-content').getByText('SYNTHETIC баталгаажуулсан анализ',{exact:true}).waitFor();assert.equal(aiRequests,2);
      await saveAccess(page,'none','view');await employeePage.reload();await employeePage.locator('#report-editor').waitFor();assert.equal(await actual.inputValue(),'250');assert.equal(await actual.isDisabled(),true);assert.equal(await employeePage.locator('#report-save').count(),0);
      await saveAccess(page,'none','none');await employeePage.reload();await employeePage.locator('#auth-gate').waitFor({state:'hidden'});await employeePage.waitForFunction(()=>window.nexerpAuth&&!document.querySelector('[data-view="reports"]')?.offsetParent);
      assert.equal(await employeePage.locator('[data-view="reports"]').isVisible(),false);assert.equal(await employeePage.locator('#view-reports.active').count(),0);
      const denied=await employeePage.evaluate(async()=>{const result=await window.nexerpAuth.client.rpc('report_context');return result.error?.code;});assert.equal(denied,'42501');
      await staffContext.close();
    });
    assert.deepEqual(pageErrors,[]);evidence.aiProviderRequests=aiRequests;evidence.status='PASS';
  }catch(error){evidence.failedStage=stage;evidence.error=safe(error.message);evidence.errorCode=error.code??null;
    if(activePage){try{evidence.metricInputs=await activePage.locator('#report-editor [data-report-metric]').evaluateAll(els=>els.map(el=>({index:el.dataset.reportMetric,field:el.dataset.field,value:el.value})));await activePage.screenshot({path:join(root,'docs/evidence/periodic-reports-failure.png'),fullPage:true});}catch{}}
  }
  finally{
    const failures=[];const clean=async(name,fn)=>{try{await fn();}catch{failures.push(name);}};
    await clean('browser',async()=>browser?.close());await clean('database',async()=>database?.end());
    await clean('server',async()=>{if(server?.listening){server.closeAllConnections();await new Promise(done=>server.close(done));}});
    if(stack)await clean('owned-stack',async()=>{await stack.stop();evidence.ownedStackCleaned=true;});
    evidence.cleanupFailures=failures;if(failures.length)evidence.status='FAIL';
  }
  await mkdir(join(root,'docs/evidence'),{recursive:true});
  await writeFile(join(root,'docs/evidence/periodic-reports-browser.json'),JSON.stringify(evidence,null,2)+'\n');return evidence;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);
  if(args.length!==4||args[0]!=='--docker-bin'||args[2]!=='--chromium'){console.error('Usage: node scripts/browser-reports-acceptance.mjs --docker-bin <local docker> --chromium <installed Chromium>');process.exitCode=2;}
  else{const result=await runReportBrowserAcceptance({dockerBin:args[1],chromiumPath:args[3]});console.log(JSON.stringify(result,null,2));if(result.status!=='PASS')process.exitCode=1;}
}
