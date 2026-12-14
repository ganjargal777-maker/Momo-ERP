// Actual full ERP shell -> local GoTrue -> PostgREST -> PG15 Social RPCs.
// Every account/record is synthetic in a uniquely owned loopback stack.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID,randomBytes } from 'node:crypto';
import { readFile,readdir,writeFile,mkdir } from 'node:fs/promises';
import { resolve,join,extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';
import { startBrowserStack } from '../test/helpers/local-browser-stack.mjs';
import { PUBLIC_FILES } from './build-deployment.mjs';

const root=resolve(import.meta.dirname,'..');
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
export async function runEmployeeSocialBrowserAcceptance({dockerBin,chromiumPath,rollbackDirectory,outputDirectory}={}) {
  const evidence={checkedAtUtc:new Date().toISOString(),scope:'synthetic-fresh-loopback-GoTrue-PostgREST-PG15-full-ERP-shell-Chromium',status:'FAIL',checks:[],productionWrites:0,externalMessages:0,externalPayments:0,hostedProductionVerified:false,socialProviderMocked:false,iconsMocked:true};
  let server,stack,database,browser,config,activePage,stage='start',staticRoot=join(root,'dist');
  const secrets=[],pageErrors=[],contexts=[];
  const safe=value=>secrets.reduce((text,secret)=>secret?text.replaceAll(secret,'[REDACTED]'):text,String(value)).replace(/https?:\/\/[^\s"'<>]+/gu,address=>{try{const u=new URL(address);return u.origin+u.pathname;}catch{return '[URL]';}}).slice(0,450);
  const check=async(name,fn)=>{stage=name;await fn();evidence.checks.push({name,status:'PASS'});console.log('PASS '+name);};
  const output=outputDirectory?resolve(outputDirectory):join(root,'docs/evidence');await mkdir(output,{recursive:true});
  try{
    server=http.createServer(async(req,res)=>{
      try{
        const pathname=new URL(req.url,'http://127.0.0.1').pathname;
        if(pathname==='/runtime-config.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});res.end('window.__NEXERP_CONFIG__='+JSON.stringify(config)+';');return;}
        const relative=pathname==='/'?'index.html':decodeURIComponent(pathname.slice(1));
        if(!PUBLIC_FILES.includes(relative)&&!/^assets\/[a-zA-Z0-9._-]+\.png$/u.test(relative))throw new Error('Not public');
        res.writeHead(200,{'Content-Type':(types[extname(relative)]??'application/octet-stream')+'; charset=utf-8','Cache-Control':'no-store'});res.end(await readFile(join(staticRoot,relative)));
      }catch{res.writeHead(404);res.end();}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
    stage='start isolated local stack';stack=await startBrowserStack({dockerBin,uiOrigin:origin});
    secrets.push(stack.publicKey,stack.serviceKey);config={url:stack.apiUrl,publishableKey:stack.publicKey,uiMode:'ai-social'};
    database=new pg.Client({connectionString:stack.dbUrl});await database.connect();
    await check('all non-production-bootstrap migrations compile in fresh local PG15',async()=>{
      const skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
      const files=(await readdir(join(root,'supabase/migrations'))).filter(file=>file.endsWith('.sql')&&!skip.has(file)).sort();
      for(const filename of files){stage='migration '+filename;await database.query('BEGIN');try{await database.query(await readFile(join(root,'supabase/migrations',filename),'utf8'));await database.query('COMMIT');}catch(error){await database.query('ROLLBACK');throw Object.assign(new Error('Migration failed '+filename),{code:error.code});}}
      await database.query("NOTIFY pgrst, 'reload schema'");evidence.appliedMigrations=files.length;
    });
    const org=randomUUID(),foreignOrg=randomUUID(),password='Synthetic!'+randomBytes(12).toString('hex');secrets.push(password);
    await database.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC Social acceptance','social-'+randomUUID(),foreignOrg,'SYNTHETIC foreign organization','other-'+randomUUID()]);
    await database.query('SELECT momo_employee_private.seed_presets($1)',[org]);await database.query('SELECT momo_employee_private.seed_presets($1)',[foreignOrg]);
    const presetIds=Object.fromEntries((await database.query('SELECT id,preset_key FROM public.roles WHERE organization_id=$1 AND preset_key IS NOT NULL',[org])).rows.map(row=>[row.preset_key,row.id]));
    const admin=createClient(stack.apiUrl,stack.serviceKey,{auth:{persistSession:false,autoRefreshToken:false}}),users={};
    await check('synthetic employees are active with zero ERP business roles',async()=>{
      for(const [key,department]of [['developer','Техник'],['technician','Техник'],['employee','Маркетинг'],['finance','Санхүү'],['head','Маркетинг'],['otherhead','Борлуулалт'],['manager','Маркетинг'],['director','Удирдлага'],['other','Борлуулалт'],['foreign','Бусад']]){
        const created=await admin.auth.admin.createUser({email:`social-${key}@example.invalid`,password,email_confirm:true,app_metadata:{organization_id:key==='foreign'?foreignOrg:org},user_metadata:{first_name:'SYNTHETIC '+key}});assert.equal(created.error,null);users[key]=created.data.user.id;
        await database.query("UPDATE public.profiles SET organization_id=$2,status='active',first_name=$3,department=$4,position='SYNTHETIC role' WHERE id=$1",[users[key],key==='foreign'?foreignOrg:org,'SYNTHETIC '+key,department]);
      }
      assert.equal(Number((await database.query('SELECT count(*) n FROM public.user_roles WHERE user_id=ANY($1::uuid[])',[Object.values(users)])).rows[0].n),0);
      // Explicit local fixture bootstrap of the technical administrator only.
      await database.query('INSERT INTO public.user_roles(user_id,role_id,assigned_by) VALUES($1,$2,$1)',[users.developer,presetIds.developer]);await database.query('INSERT INTO momo_reports_private.settings_owners(organization_id,user_id) VALUES($1,$2)',[org,users.developer]);
      evidence.syntheticAccounts=Object.keys(users).length;evidence.fixtureBootstrap='system presets seeded in two new synthetic organizations; one Developer ERP preset and explicit private configured Owner bootstrap; all staff roles assigned through actual Settings UI';
    });
    const sdk=await readFile(join(root,'node_modules/@supabase/supabase-js/dist/umd/supabase.js'));
    browser=await chromium.launch({executablePath:chromiumPath,headless:true});
    const routeLocally=async route=>{
      const u=new URL(route.request().url());
      if([origin,stack.apiUrl].includes(u.origin))return route.continue();
      if(u.hostname==='cdn.jsdelivr.net'&&u.pathname.includes('@supabase/supabase-js@2.112.3'))return route.fulfill({contentType:'application/javascript',body:sdk});
      if(u.hostname==='unpkg.com'&&u.pathname.includes('lucide@0.468.0'))return route.fulfill({contentType:'application/javascript',body:'window.lucide={createIcons(){}};'});
      return route.abort();
    };
    const ready=async page=>{await page.locator('#view-employee-social.active .es-portal').waitFor();await page.waitForFunction(()=>!document.querySelector('#view-employee-social .es-loading')&&document.querySelector('#view-employee-social .es-body')?.getAttribute('aria-busy')==='false');const alert=page.locator('#view-employee-social .es-live .es-alert.error');if(await alert.count())throw new Error('Social UI error: '+await alert.textContent());};
    const clockReady=async page=>{await ready(page);await page.waitForFunction(()=>!document.querySelector('.es-loading')&&document.querySelector('.es-body')?.getAttribute('aria-busy')==='false'&&document.querySelector('[data-es-actual-attendance]')?.getAttribute('aria-busy')==='false');};
    const tab=async(page,name)=>{await page.locator(`.es-tabs [data-es-tab="${name}"]`).click();await ready(page);};
    const submit=async(page,kind)=>{await page.locator(`[data-es-form="${kind}"] button[type=submit]`).click();await ready(page);};
    const login=async key=>{
      const context=await browser.newContext({viewport:{width:1440,height:1050}});contexts.push(context);await context.route('**/*',routeLocally);
      const page=await context.newPage();activePage=page;page.on('pageerror',error=>pageErrors.push(safe(error.message)));page.setDefaultTimeout(15000);
      await page.goto(origin+'/#employee-social');await page.locator('#login-form [name=email]').fill(`social-${key}@example.invalid`);await page.locator('#login-form [name=password]').fill(password);await page.locator('#login-form button[type=submit]').click();await ready(page);return page;
    };
    const settings=async page=>{await page.locator('[data-view="settings"]').click();await page.locator('#view-settings.active').waitFor();await page.locator('[data-settings-tab="users"]').click();};
    const assign=async(page,user,roleId)=>{await settings(page);const select=page.locator('[data-assign-role="'+user+'"]');await select.selectOption(roleId);await page.waitForFunction(({user,roleId})=>{const select=document.querySelector('[data-assign-role="'+user+'"]');return select&&!select.disabled&&select.value===roleId;},{user,roleId});};
    const openSocial=async page=>{await page.locator('[data-view="employee-social"]').click();await ready(page);};
    const developer=await login('developer');let customReaderRole,otherPage,technicianPage;
    await check('technical Developer uses one Settings role selector for all ERP and Social assignments',async()=>{
      assert.equal(await developer.evaluate(()=>window.nexerpAuth.employeeAccess),true);assert.equal(await developer.evaluate(()=>window.nexerpAuth.can('users.manage')),true);assert.equal(await developer.evaluate(()=>window.nexerpAuth.can('social.payroll.prepare')),false);
      for(const [key,preset]of [['technician','developer'],['finance','finance'],['head','department_head'],['otherhead','department_head'],['manager','manager'],['director','director']])await assign(developer,users[key],presetIds[preset]);
      assert.equal(Number((await database.query('SELECT count(*) n FROM public.user_roles WHERE user_id=ANY($1::uuid[])',[Object.values(users)])).rows[0].n),7);
      await openSocial(developer);await tab(developer,'access');assert.equal(await developer.locator('[data-es-form="access"]').count(),0);assert.equal(await developer.locator('a[href="#settings"]').count(),1);await tab(developer,'payroll');assert.equal(await developer.locator('[data-es-form="payroll"]').count(),0);
    });
    await check('Settings clones locked preset, persists granular scopes and renders module matrix',async()=>{
      await settings(developer);await developer.locator('[data-settings-tab="roles"]').click();await developer.locator('[data-edit-role="'+presetIds.finance+'"]').click();await developer.locator('[data-sp-clone]').waitFor();assert.equal(await developer.locator('#role-form input[name=permissions]:not([disabled])').count(),0);await developer.locator('[data-sp-clone]').click();
      await developer.locator('#role-form [name=name]').fill('SYNTHETIC Reader <b>safe</b>');await developer.locator('#role-form [name=description]').fill('SYNTHETIC <img src=x onerror="window.__settingsXss=true">');
      const keep=new Set(['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update','social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read']);
      for(const code of await developer.locator('#role-form input[name=permissions]:checked').evaluateAll(nodes=>nodes.map(node=>node.value)))if(!keep.has(code))await developer.locator('#role-form input[name=permissions][value="'+code+'"]').uncheck();
      await developer.locator('[data-sp-scope="social.payroll.read"]').selectOption('organization');await developer.locator('[data-sp-scope="social.tasks.read"]').selectOption('department');assert.equal(await developer.locator('[data-sp-scope="social.tasks.update"]').inputValue(),'own');
      await developer.locator('#role-modal .role-modal').evaluate(node=>node.scrollTop=0);await developer.screenshot({path:join(output,'settings-permissions-desktop.png')});await developer.setViewportSize({width:390,height:844});assert.ok(await developer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));await developer.locator('#role-modal .role-modal').evaluate(node=>node.scrollTop=0);await developer.screenshot({path:join(output,'settings-permissions-mobile.png')});await developer.setViewportSize({width:1440,height:1050});
      await developer.locator('#role-form button[type=submit]').click();await developer.locator('#role-modal').waitFor({state:'hidden'});customReaderRole=(await database.query('SELECT id FROM public.roles WHERE organization_id=$1 AND name=$2',[org,'SYNTHETIC Reader <b>safe</b>'])).rows[0].id;
      await developer.locator('[data-edit-role="'+customReaderRole+'"]').click();await developer.locator('[data-sp-scope="social.tasks.read"]').waitFor();assert.equal(await developer.locator('[data-sp-scope="social.tasks.read"]').inputValue(),'department');assert.equal(await developer.locator('[data-sp-scope="social.payroll.read"]').inputValue(),'organization');await developer.locator('#role-form [name=description]').fill('SYNTHETIC updated <script>window.__settingsXss=true</script>');await developer.locator('#role-form button[type=submit]').click();await developer.locator('#role-modal').waitFor({state:'hidden'});
      assert.equal(await developer.locator('#role-grid img,#role-grid script').count(),0);assert.equal(await developer.evaluate(()=>Boolean(window.__settingsXss)),false);
      const scopes=(await database.query('SELECT permission_code,scope FROM public.role_permission_scopes WHERE role_id=$1',[customReaderRole])).rows;assert.equal(scopes.find(row=>row.permission_code==='social.tasks.read').scope,'department');assert.equal(scopes.find(row=>row.permission_code==='social.tasks.update').scope,'own');
      await developer.locator('#add-user').click();await developer.locator('#user-modal.open').waitFor();assert.equal(await developer.locator('#new-user-role').inputValue(),presetIds.operator);await developer.locator('#user-modal-cancel').click();
      evidence.invitationSubmission='SKIPPED; create form/default role verified, no external invitation submitted';
    });
    await check('non-owner Developer raw grants do not confer configured Owner controls',async()=>{
      const technician=technicianPage=await login('technician');assert.equal(await technician.evaluate(()=>window.nexerpAuth.settingsOwner),false);assert.equal(await technician.evaluate(()=>window.nexerpAuth.can('settings.manage')),false);assert.equal(await technician.locator('[data-view="settings"]').isVisible(),false);await tab(technician,'access');assert.equal(await technician.locator('a[href="#settings"]').count(),0);
      const denied=await technician.evaluate(async()=>{const result=await window.nexerpAuth.client.rpc('settings_role_context');return {code:result.error?.code??null};});assert.equal(denied.code,'42501');assert.equal(Number((await database.query("SELECT count(*) n FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_id=ur.role_id WHERE ur.user_id=$1 AND rp.permission_code='users.manage'",[users.technician])).rows[0].n),1);
    });
    let employee=await login('employee');
    await check('role-less employee reads directory and remains denied unrelated ERP modules',async()=>{
      assert.equal(await employee.locator('.es-tabs button').count(),7);assert.equal(await employee.locator('[data-view="ai-inbox"]').isVisible(),false);assert.equal(await employee.locator('[data-view="reports"]').isVisible(),false);assert.deepEqual(await employee.evaluate(()=>window.nexerpAuth.permissions),[]);
      await tab(employee,'directory');assert.equal(await employee.locator('.es-member').count(),9);assert.equal((await employee.locator('.es-body').textContent()).includes('SYNTHETIC foreign'),false);
      await employee.evaluate(()=>location.hash='#orders');await employee.waitForFunction(()=>location.hash==='#employee-social');assert.equal(await employee.locator('#view-orders.active').count(),0);
    });
    let taskId,leaveId,payrollId,scheduleId;
    await check('actual feed, personal task, calendar event and leave saves persist through RPC',async()=>{
      await tab(employee,'feed');let form=employee.locator('[data-es-form="post"]');await form.locator('[name=title]').fill('SYNTHETIC team update');await form.locator('[name=body]').fill('SYNTHETIC <img src=x onerror="window.__socialXss=true">');await submit(employee,'post');assert.equal(await employee.locator('.es-post img').count(),0);
      assert.equal((await database.query("SELECT count(*) n FROM momo_employee_private.records WHERE organization_id=$1 AND kind='post'",[org])).rows[0].n,'1');
      await tab(employee,'tasks');form=employee.locator('[data-es-form="task"]');await form.locator('[name=title]').fill('SYNTHETIC personal task');await form.locator('[name=description]').fill('SYNTHETIC description');await form.locator('[name=due_date]').fill('2026-12-20');await submit(employee,'task');
      taskId=(await database.query("SELECT id FROM momo_employee_private.records WHERE organization_id=$1 AND kind='task'",[org])).rows[0].id;
      await employee.locator(`[data-es-status-kind="task"][data-es-id="${taskId}"] [name=status]`).selectOption('in_progress');await employee.locator(`[data-es-status-kind="task"][data-es-id="${taskId}"] button`).click();await ready(employee);
      assert.equal((await database.query('SELECT data FROM momo_employee_private.records WHERE id=$1',[taskId])).rows[0].data.status,'in_progress');
      await tab(employee,'calendar');form=employee.locator('[data-es-form="event"]');await form.locator('[name=title]').fill('SYNTHETIC planning meeting');await form.locator('[name=starts_at]').fill('2026-12-15T09:00');await form.locator('[name=ends_at]').fill('2026-12-15T10:00');await form.locator('[name=location]').fill('SYNTHETIC meeting room');await submit(employee,'event');
      assert.equal((await database.query("SELECT data->>'starts_at' stamp FROM momo_employee_private.records WHERE organization_id=$1 AND kind='event'",[org])).rows[0].stamp,'2026-12-15T01:00:00+00:00');
      await tab(employee,'attendance');form=employee.locator('[data-es-form="leave"]');await form.locator('[name=starts_on]').fill('2026-12-16');await form.locator('[name=ends_on]').fill('2026-12-17');await form.locator('[name=reason]').fill('SYNTHETIC leave request');await submit(employee,'leave');
      leaveId=(await database.query("SELECT id FROM momo_employee_private.records WHERE organization_id=$1 AND kind='leave'",[org])).rows[0].id;
      assert.equal(await employee.locator('[data-es-status-kind="leave"] button[value=approved]').count(),0);assert.equal(await employee.evaluate(()=>Boolean(window.__socialXss)),false);
    });
    const head=await login('head');
    await check('department head approves leave, creates and corrects persisted schedule',async()=>{
      await tab(head,'attendance');await head.locator(`[data-es-id="${leaveId}"] button[value=approved]`).click();await ready(head);assert.equal((await database.query('SELECT data FROM momo_employee_private.records WHERE id=$1',[leaveId])).rows[0].data.status,'approved');
      const form=head.locator('[data-es-form="schedule"]');await form.locator('[name=user_id]').selectOption(users.employee);await form.locator('[name=work_date]').fill('2026-12-18');await form.locator('[name=starts_at]').fill('2026-12-18T09:00');await form.locator('[name=ends_at]').fill('2026-12-18T18:00');await form.locator('[name=note]').fill('SYNTHETIC original shift');await submit(head,'schedule');
      scheduleId=(await database.query("SELECT id FROM momo_employee_private.records WHERE organization_id=$1 AND kind='schedule'",[org])).rows[0].id;
      await head.locator(`[data-es-edit-kind="schedule"][data-es-id="${scheduleId}"]`).click();assert.equal(await form.locator('[name=starts_at]').inputValue(),'2026-12-18T09:00');await form.locator('[name=note]').fill('SYNTHETIC corrected shift');await submit(head,'schedule');const row=(await database.query('SELECT version,data FROM momo_employee_private.records WHERE id=$1',[scheduleId])).rows[0];assert.equal(row.version,2);assert.equal(row.data.note,'SYNTHETIC corrected shift');
    });
    const manager=await login('manager');
    await check('manager assigns actual task to another department head',async()=>{
      await tab(manager,'tasks');const form=manager.locator('[data-es-form="task"]');await form.locator('[name=title]').fill('SYNTHETIC cross-department coordination');await form.locator('[name=assignee_id]').selectOption(users.otherhead);await form.locator('[name=due_date]').fill('2026-12-22');await submit(manager,'task');assert.equal(Number((await database.query("SELECT count(*) n FROM momo_employee_private.records WHERE kind='task' AND subject_id=$1",[users.otherhead])).rows[0].n),1);
    });
    await check('actual attendance clock retries a lost committed response without duplicate sessions',async()=>{
      activePage=employee;await tab(employee,'attendance');await clockReady(employee);await employee.locator('[data-es-form="leave"] [name=reason]').fill('SYNTHETIC preserved attendance draft');
      let dropped=false,firstRequest;
      const fault=async route=>{firstRequest=route.request().postDataJSON();const response=await route.fetch();assert.equal(response.ok(),true);dropped=true;await route.abort('failed');};
      await employee.route('**/rest/v1/rpc/employee_attendance_clock_in',fault,{times:1});
      await employee.evaluate(()=>{Date.now=()=>1;const button=document.querySelector('[data-es-clock-action]');button.click();button.click();});await clockReady(employee);assert.equal(dropped,true);assert.match(await employee.locator('[data-es-clock-action]').textContent(),/дахин шалгах/u);
      assert.equal(Number((await database.query('SELECT count(*) n FROM momo_employee_private.attendance_sessions WHERE user_id=$1',[users.employee])).rows[0].n),1);
      let retryRequest;await employee.route('**/rest/v1/rpc/employee_attendance_clock_in',async route=>{retryRequest=route.request().postDataJSON();await route.continue();},{times:1});await employee.locator('[data-es-clock-action]').click();await clockReady(employee);assert.equal(retryRequest.request_id,firstRequest.request_id);assert.match(await employee.locator('[data-es-clock-action]').textContent(),/Явснаа/u);assert.equal(await employee.locator('[data-es-form="leave"] [name=reason]').inputValue(),'SYNTHETIC preserved attendance draft');
      const row=(await database.query('SELECT id,started_at,version FROM momo_employee_private.attendance_sessions WHERE user_id=$1',[users.employee])).rows[0];assert.equal(row.version,1);assert.ok(Math.abs(row.started_at.getTime()-Date.now())<120000,'server timestamp ignores browser clock skew');
      assert.equal(Number((await database.query('SELECT count(*) n FROM momo_employee_private.attendance_requests WHERE user_id=$1',[users.employee])).rows[0].n),1);
      let checkout;await employee.route('**/rest/v1/rpc/employee_attendance_clock_out',async route=>{checkout=route.request().postDataJSON();await route.continue();},{times:1});await employee.locator('[data-es-clock-action]').click();await clockReady(employee);assert.equal(checkout.session_id,row.id);assert.equal((await database.query('SELECT version FROM momo_employee_private.attendance_sessions WHERE id=$1',[row.id])).rows[0].version,2,await employee.locator('[data-es-actual-attendance]').textContent());assert.match(await employee.locator('[data-es-clock-action]').textContent(),/Ирснээ/u);assert.equal(await employee.locator('.es-clock-row').count(),1);
      await employee.reload();await ready(employee);await tab(employee,'attendance');await clockReady(employee);assert.equal(await employee.locator('.es-clock-row').count(),1);assert.match(await employee.locator('[data-es-clock-action]').textContent(),/Ирснээ/u);
      evidence.attendanceTransportFault='one actual local PostgREST clock-in committed before response aborted; retry used exact same UUID; no Social provider mocked';
    });
    await check('actual attendance history applies own, department and organization scopes',async()=>{
      const otherHead=await login('otherhead');await tab(otherHead,'attendance');await clockReady(otherHead);await otherHead.locator('[data-es-clock-action]').click();await clockReady(otherHead);await otherHead.locator('[data-es-clock-action]').click();await clockReady(otherHead);
      await tab(head,'feed');await tab(head,'attendance');await clockReady(head);assert.match(await head.locator('.es-clock-history h3').textContent(),/Хэлтсийн/u);assert.equal(await head.locator('.es-clock-row').count(),1);assert.ok((await head.locator('.es-clock-history-rows').textContent()).includes('SYNTHETIC employee'));assert.equal((await head.locator('.es-clock-history-rows').textContent()).includes('SYNTHETIC otherhead'),false);
      const director=await login('director');await tab(director,'attendance');await clockReady(director);assert.match(await director.locator('.es-clock-history h3').textContent(),/Байгууллагын/u);assert.equal(await director.locator('.es-clock-row').count(),2);assert.equal(await employee.locator('.es-clock-row').count(),1);
      const denied=await head.evaluate(async id=>{try{await new window.MomoEmployeeSocialService(window.nexerpAuth).clockOut({session_id:id,request_id:crypto.randomUUID()});return null;}catch(error){return error.code;}},(await database.query('SELECT id FROM momo_employee_private.attendance_sessions WHERE user_id=$1',[users.otherhead])).rows[0].id);assert.equal(denied,'42501');
      await director.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await director.screenshot({path:join(output,'social-attendance-desktop.png'),fullPage:true});
    });
    await check('attendance Ulaanbaatar start-date range, missing-RPC fallback and mobile are isolated',async()=>{
      // Synthetic historical fixture is necessary to exercise a cross-midnight interval without changing server time.
      const historical=randomUUID();await database.query("INSERT INTO momo_employee_private.attendance_sessions(id,organization_id,user_id,subject_name,subject_department,started_at,ended_at,version) VALUES($1,$2,$3,'SYNTHETIC midnight','Маркетинг','2026-10-01T15:59:00.123456Z','2026-10-01T16:01:00.123456Z',2)",[historical,org,users.employee]);
      const form=employee.locator('[data-es-clock-range]');await form.locator('[name=from_date]').fill('2026-10-01');await form.locator('[name=to_date]').fill('2026-10-01');await form.locator('button').click();await clockReady(employee);assert.equal(await employee.locator('.es-clock-row').count(),1);assert.match(await employee.locator('.es-clock-row').textContent(),/00:02:00/u);
      await form.locator('[name=from_date]').fill('2026-10-02');await form.locator('[name=to_date]').fill('2026-10-02');await form.locator('button').click();await clockReady(employee);assert.equal(await employee.locator('.es-clock-row').count(),0,'selection uses start date rather than end date');
      await employee.route('**/rest/v1/rpc/employee_attendance_state',route=>route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({code:'PGRST202',message:'Synthetic missing new RPC'})}),{times:1});await employee.locator('[data-es-clock-refresh]').click();await clockReady(employee);assert.match(await employee.locator('.es-clock [role=alert]').textContent(),/хараахан нэвтрээгүй/u);assert.equal(await employee.locator('[data-es-form="leave"] fieldset').isDisabled(),false);assert.equal(await employee.locator('.es-live .error').count(),0);
      await employee.locator('[data-es-clock-refresh]').click();await clockReady(employee);await employee.setViewportSize({width:390,height:844});await employee.waitForFunction(()=>document.querySelector('#sidebar').getBoundingClientRect().right<=1);await employee.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));assert.ok(await employee.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));assert.ok((await employee.locator('[data-es-clock-action]').boundingBox()).height>=44);await employee.screenshot({path:join(output,'social-attendance-mobile.png'),fullPage:true});await employee.setViewportSize({width:1440,height:1050});
      await assign(developer,users.employee,customReaderRole);await employee.locator('[data-es-refresh]').click();await ready(employee);assert.equal(await employee.locator('[data-es-actual-attendance]').count(),0,'role revocation purges clock and history');assert.equal(await employee.locator('[data-es-form="leave"]').count(),1);await assign(developer,users.employee,presetIds.employee);await employee.locator('[data-es-refresh]').click();await clockReady(employee);assert.equal(await employee.locator('[data-es-actual-attendance]').count(),1);
      evidence.attendanceCrossMidnight='explicit isolated synthetic historical session; all clock mutations otherwise actual RPC server timestamps';evidence.attendanceMissingRpc='one synthetic HTTP missing-function response only; schedule/leave remained usable';
    });
    const finance=await login('finance');
    await check('Finance calculates, corrects and privately publishes a real persisted payslip',async()=>{
      await tab(finance,'payroll');const form=finance.locator('[data-es-form="payroll"]');await form.locator('[name=user_id]').selectOption(users.employee);await form.locator('[name=period]').fill('2026-12');await form.locator('[name=base_amount]').fill('1000');await form.locator('[name=additions]').fill('200');await form.locator('[name=deductions]').fill('50');await submit(finance,'payroll');
      payrollId=(await database.query("SELECT id FROM momo_employee_private.records WHERE organization_id=$1 AND kind='payroll'",[org])).rows[0].id;
      await tab(employee,'payroll');assert.equal(await employee.locator('.es-payslip').count(),0,'draft is private from employee');
      await finance.locator(`[data-es-edit-kind="payroll"][data-es-id="${payrollId}"]`).click();await form.locator('[name=base_amount]').fill('1100');await submit(finance,'payroll');
      let row=(await database.query('SELECT version,data FROM momo_employee_private.records WHERE id=$1',[payrollId])).rows[0];assert.equal(row.version,2);assert.equal(Number(row.data.net_amount),1250);
      await finance.locator(`form[data-es-status-kind="payroll"][data-es-id="${payrollId}"] button`).click();await ready(finance);row=(await database.query('SELECT version,data FROM momo_employee_private.records WHERE id=$1',[payrollId])).rows[0];assert.equal(row.version,3);assert.equal(row.data.status,'published');
      await employee.locator('[data-es-refresh]').click();await ready(employee);assert.equal(await employee.locator('.es-payslip').count(),1);assert.match(await employee.locator('.es-payslip').textContent(),/1[\s,]?250/);
      otherPage=await login('other');await tab(otherPage,'payroll');assert.equal(await otherPage.locator('.es-payslip').count(),0);
      await openSocial(developer);await tab(developer,'payroll');await developer.locator('[data-es-refresh]').click();await ready(developer);assert.equal(await developer.locator('.es-payslip').count(),0);
    });
    await check('own pending leave can be cancelled without approval rights',async()=>{
      await tab(employee,'attendance');const form=employee.locator('[data-es-form="leave"]');await form.locator('[name=starts_on]').fill('2026-12-23');await form.locator('[name=ends_on]').fill('2026-12-23');await form.locator('[name=reason]').fill('SYNTHETIC cancellable request');await submit(employee,'leave');await employee.locator('[data-es-status-kind="leave"] button[value=cancelled]').click();await ready(employee);assert.equal(Number((await database.query("SELECT count(*) n FROM momo_employee_private.records WHERE organization_id=$1 AND kind='leave' AND data->>'status'='cancelled'",[org])).rows[0].n),1);
    });
    await check('Settings employee edit assigns custom role once; organization salary read stays read-only',async()=>{
      await settings(developer);await developer.locator('[data-sp-edit-user="'+users.other+'"]').click();await developer.locator('#user-modal.open').waitFor();const form=developer.locator('#user-form');await form.locator('[name=lastName]').fill('SYNTHETIC');await form.locator('[name=firstName]').fill('<img src=x onerror="window.__settingsXss=true">');await form.locator('[name=phone]').fill('99112233');await form.locator('[name=role]').selectOption(customReaderRole);await form.locator('button[type=submit]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});assert.equal(await developer.locator('#users-table img,#users-table script').count(),0);assert.equal(await developer.evaluate(()=>Boolean(window.__settingsXss)),false);
      assert.equal((await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1',[users.other])).rows[0].role_id,customReaderRole);
      await otherPage.reload();await ready(otherPage);await tab(otherPage,'payroll');assert.equal(await otherPage.locator('.es-payslip').count(),1);assert.equal(await otherPage.locator('[data-es-form="payroll"]').count(),0);assert.equal(await otherPage.locator('[data-es-status-kind="payroll"]').count(),0);
      await tab(otherPage,'tasks');assert.equal(await otherPage.locator('.es-task').count(),1,'department read sees manager-assigned task');assert.equal(await otherPage.locator('[data-es-status-kind="task"]').count(),0,'own update does not expand with department read');assert.deepEqual(await otherPage.locator('[data-es-form="task"] [name=assignee_id] option').evaluateAll(nodes=>nodes.filter(node=>node.value).map(node=>node.value)),[users.other]);
    });
    await check('employee contact edit preserves existing multiple roles and invitation status until explicitly changed',async()=>{
      // Legacy multi-role state is a synthetic fixture; the contact save itself
      // traverses the actual Owner Settings UI and guarded public RPC.
      await database.query('INSERT INTO public.user_roles(user_id,role_id,assigned_by) VALUES($1,$2,$3)',[users.otherhead,presetIds.employee,users.developer]);
      const invited=await developer.evaluate(async id=>{const result=await window.nexerpAuth.client.rpc('settings_update_employee',{payload:{id,status:'invited'}});return result.error?.code??null;},users.otherhead);assert.equal(invited,null);
      const before=(await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1 ORDER BY role_id',[users.otherhead])).rows;assert.equal(before.length,2);
      await developer.evaluate(()=>loadUserManagementData());await settings(developer);await developer.locator('[data-sp-edit-user="'+users.otherhead+'"]').click();await developer.locator('#user-modal.open').waitFor();
      const form=developer.locator('#user-form');await form.locator('[name=lastName]').fill('SYNTHETIC');await form.locator('[name=phone]').fill('99112233');await form.locator('[name=position]').fill('SYNTHETIC contact correction');
      await form.locator('button[type=submit]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});
      assert.deepEqual((await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1 ORDER BY role_id',[users.otherhead])).rows,before);
      let profile=(await database.query('SELECT status,position FROM public.profiles WHERE id=$1',[users.otherhead])).rows[0];assert.equal(profile.status,'invited');assert.equal(profile.position,'SYNTHETIC contact correction');
      await developer.locator('[data-sp-edit-user="'+users.otherhead+'"]').click();await developer.locator('#user-modal.open').waitFor();await form.locator('[name=role]').selectOption(presetIds.operator);await form.locator('[name=active]').check();await form.locator('button[type=submit]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});
      assert.deepEqual((await database.query('SELECT role_id FROM public.user_roles WHERE user_id=$1',[users.otherhead])).rows,[{role_id:presetIds.operator}]);profile=(await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.otherhead])).rows[0];assert.equal(profile.status,'active');
    });
    let firstArchive,firstArchiveRequest,firstRestoreRequest,noOpArchiveRequest;
    const archiveHistoryFingerprint=async user=>{
      const result={};
      for(const table of ['records','audit','attendance_sessions','attendance_requests'])result[table]=(await database.query('SELECT md5(coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),\'[]\'::jsonb)::text) fingerprint FROM momo_employee_private.'+table+' r WHERE organization_id=$1',[org])).rows[0].fingerprint;
      result.roles=(await database.query('SELECT md5(coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),\'[]\'::jsonb)::text) fingerprint FROM public.user_roles r WHERE user_id=$1',[user])).rows[0].fingerprint;
      result.authUser=(await database.query('SELECT md5(to_jsonb(u)::text) fingerprint FROM auth.users u WHERE id=$1',[user])).rows[0].fingerprint;
      return result;
    };
    const openDeleteReview=async user=>{await settings(developer);await developer.locator('#user-archive-filter').selectOption('current');await developer.locator('[data-sp-edit-user="'+user+'"]').click();await developer.locator('#user-modal.open').waitFor();await developer.locator('[data-sp-archive-open]').click();await developer.locator('.sp-archive-review').waitFor();};
    const restoreFromTrash=async user=>{await developer.locator('#user-archive-filter').selectOption('trash');const response=developer.waitForResponse(r=>r.url().endsWith('/rpc/settings_restore_employee')&&r.request().method()==='POST');await developer.locator('[data-sp-restore-user="'+user+'"]').click();const result=await response;const request=result.request().postDataJSON();await developer.waitForFunction(user=>!document.querySelector('[data-sp-restore-user="'+user+'"]'),user);return request;};
    await check('Owner Delete and Trash Restore preserve history and credentials after a lost committed response',async()=>{
      const before=await archiveHistoryFingerprint(users.employee),requests=[];
      await openDeleteReview(users.employee);assert.match(await developer.locator('.sp-archive-person').textContent(),/SYNTHETIC/u);assert.equal(await developer.locator('#user-form [name=phone]').inputValue(),'','Delete is independent of unrelated required fields');
      await developer.route('**/rest/v1/rpc/settings_archive_employee',async route=>{requests.push(route.request().postDataJSON());if(requests.length===1){await route.fetch();await route.abort('failed');}else await route.continue();});
      await developer.locator('[data-sp-archive-confirm]').click();await developer.locator('[data-sp-archive-confirm]').waitFor({state:'visible'});await developer.waitForFunction(()=>{const button=document.querySelector('[data-sp-archive-confirm]');return button&&!button.disabled&&button.textContent.includes('дахин');});
      await developer.locator('[data-sp-archive-confirm]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});await developer.unroute('**/rest/v1/rpc/settings_archive_employee');
      assert.equal(requests.length,2);assert.equal(requests[0].request_id,requests[1].request_id);firstArchiveRequest=requests[0].request_id;
      firstArchive=(await database.query('SELECT id,previous_status FROM momo_employee_private.employee_archives WHERE organization_id=$1 AND user_id=$2 AND restored_at IS NULL',[org,users.employee])).rows[0];assert.equal(firstArchive.previous_status,'active');
      assert.equal(Number((await database.query('SELECT count(*) n FROM momo_employee_private.employee_archive_requests WHERE organization_id=$1 AND request_id=$2',[org,firstArchiveRequest])).rows[0].n),1);
      assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.employee])).rows[0].status,'disabled');assert.equal(Number((await database.query('SELECT count(*) n FROM auth.sessions WHERE user_id=$1',[users.employee])).rows[0].n),0);
      assert.equal(await developer.locator('[data-sp-user-id="'+users.employee+'"]').count(),0,'removed from current roster');assert.deepEqual(await archiveHistoryFingerprint(users.employee),before);
      const denied=await employee.evaluate(async()=>{const social=await window.nexerpAuth.client.rpc('employee_social_list',{kind:'payroll'}),profile=await window.nexerpAuth.client.from('profiles').select('id').limit(1);return [social.error?.code,profile.error?.code];});assert.deepEqual(denied,['42501','42501']);
      for(const [name,args]of [['settings_update_employee',{payload:{id:users.employee,status:'active'}}],['assign_user_role',{target_user_id:users.employee,target_role_id:presetIds.finance}]]){const code=await developer.evaluate(async({name,args})=>{const value=await window.nexerpAuth.client.rpc(name,args);return value.error?.code??null;},{name,args});assert.equal(code,'42501');}
      noOpArchiveRequest=randomUUID();const noop=await developer.evaluate(async args=>{const value=await window.nexerpAuth.client.rpc('settings_archive_employee',args);return {data:value.data,code:value.error?.code??null};},{employee_id:users.employee,request_id:noOpArchiveRequest});assert.equal(noop.code,null);assert.equal(noop.data.outcome,'already_archived');
      await developer.locator('#user-archive-filter').selectOption('trash');assert.equal(await developer.locator('[data-sp-user-id="'+users.employee+'"] [data-assign-role]').count(),0);assert.equal(await developer.locator('[data-sp-user-id="'+users.employee+'"] [data-toggle-user]').count(),0);
      const restored=await restoreFromTrash(users.employee);firstRestoreRequest=restored.request_id;assert.equal(restored.archive_id,firstArchive.id);assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.employee])).rows[0].status,'active');assert.deepEqual(await archiveHistoryFingerprint(users.employee),before);
      await developer.locator('#user-archive-filter').selectOption('current');employee=await login('employee');await tab(employee,'payroll');assert.equal(await employee.locator('.es-payslip').count(),1,'same credentials and original private payslip remain usable after Restore');
    });
    await check('old Delete and Restore receipts cannot mutate a newer archive cycle',async()=>{
      await openDeleteReview(users.employee);await developer.locator('[data-sp-archive-confirm]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});
      const cycle=(await database.query('SELECT id FROM momo_employee_private.employee_archives WHERE organization_id=$1 AND user_id=$2 AND restored_at IS NULL',[org,users.employee])).rows[0].id;assert.notEqual(cycle,firstArchive.id);
      for(const [name,args]of [['settings_archive_employee',{employee_id:users.employee,request_id:firstArchiveRequest}],['settings_archive_employee',{employee_id:users.employee,request_id:noOpArchiveRequest}],['settings_restore_employee',{archive_id:firstArchive.id,request_id:firstRestoreRequest}]]){const replay=await developer.evaluate(async({name,args})=>{const value=await window.nexerpAuth.client.rpc(name,args);return {data:value.data,code:value.error?.code??null};},{name,args});assert.equal(replay.code,null);assert.equal(replay.data.replayed,true);assert.equal(replay.data.archive.id,firstArchive.id);}
      assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.employee])).rows[0].status,'disabled');assert.equal((await database.query('SELECT id FROM momo_employee_private.employee_archives WHERE user_id=$1 AND restored_at IS NULL',[users.employee])).rows[0].id,cycle);
      await restoreFromTrash(users.employee);await developer.locator('#user-archive-filter').selectOption('current');employee=await login('employee');
    });
    await check('Trash Restore preserves invited status and normal staff cannot access archive management',async()=>{
      const updated=await developer.evaluate(async id=>{const value=await window.nexerpAuth.client.rpc('settings_update_employee',{payload:{id,status:'invited'}});return value.error?.code??null;},users.otherhead);assert.equal(updated,null);await developer.evaluate(()=>loadUserManagementData());
      await openDeleteReview(users.otherhead);await developer.locator('[data-sp-archive-confirm]').click();await developer.locator('#user-modal').waitFor({state:'hidden'});await restoreFromTrash(users.otherhead);assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.otherhead])).rows[0].status,'invited');
      await developer.locator('#user-archive-filter').selectOption('current');const denied=await finance.evaluate(async()=>{const value=await window.nexerpAuth.client.rpc('settings_employee_archive_context');return value.error?.code??null;});assert.equal(denied,'42501');
      evidence.employeeDeletion={mode:'reversible archive; no Auth user or business record deletion',lostCommittedResponseSameRequestId:true,oldCycleReplaysDoNotMutateNewCycle:true,restoredCredentialsAndPayroll:true,invitedStatusRestoredExactly:true,productionDeletionTests:0};
    });
    await check('actual Settings role revocation hides Finance controls and erases private drafts',async()=>{
      await finance.locator('[data-es-form="payroll"] [name=base_amount]').fill('98765');await tab(finance,'feed');await assign(developer,users.finance,presetIds.employee);await tab(finance,'payroll');assert.equal(await finance.locator('[data-es-form="payroll"]').count(),0);assert.equal(await finance.locator('.es-payslip').count(),0);await assign(developer,users.finance,presetIds.finance);await tab(finance,'feed');await tab(finance,'payroll');assert.equal(await finance.locator('[data-es-form="payroll"] [name=base_amount]').inputValue(),'');
    });
    await check('real full shell fits mobile and renders synthetic Social evidence',async()=>{
      await tab(employee,'feed');await employee.screenshot({path:join(output,'social-browser-desktop.png'),fullPage:true});await employee.setViewportSize({width:390,height:844});
      for(const name of ['feed','directory','calendar','attendance','payroll','access']){await tab(employee,name);const size=await employee.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(size.page<=size.viewport+2,'mobile page overflow '+name);}
      await tab(employee,'feed');await employee.screenshot({path:join(output,'social-browser-mobile.png'),fullPage:true});
    });
    await check('signout clears private portal state and returns to actual auth gate',async()=>{
      employee.once('dialog',dialog=>dialog.accept());await employee.locator('#auth-profile').click();await employee.locator('#login-form').waitFor({state:'visible'});await employee.waitForFunction(()=>!window.nexerpAuth&&!document.querySelector('.es-portal'));assert.equal(await employee.locator('.es-portal').count(),0);
    });
    if(rollbackDirectory){
      const rollbackRoot=resolve(rollbackDirectory),legacyIndex=await readFile(join(rollbackRoot,'index.html'),'utf8'),legacyApp=await readFile(join(rollbackRoot,'app.js'),'utf8'),previousSocial=/employee-social-ui\.js/u.test(legacyIndex),previousClock=previousSocial&&/data-es-actual-attendance/u.test(await readFile(join(rollbackRoot,'employee-social-ui.js'),'utf8'));
      await check(previousClock?'prepared previous attendance frontend preserves clock and Owner Settings over the hardened backend':previousSocial?'prepared previous Social frontend preserves portal and Owner Settings over the new attendance backend':'prepared previous CF frontend preserves Owner Settings status changes over the new backend',async()=>{
        assert.match(legacyIndex,/settings-ui\.js/u);assert.doesNotMatch(legacyIndex,/window\.__NEXERP_CONFIG__\s*=/u);assert.match(legacyApp,/settings_update_employee/u);
        if(previousSocial){assert.match(legacyIndex,/settings-permissions\.js/u);if(!previousClock)assert.doesNotMatch(await readFile(join(rollbackRoot,'employee-social-ui.js'),'utf8'),/data-es-actual-attendance|attendanceState/u);}else assert.doesNotMatch(legacyIndex,/employee-social-ui\.js|settings-permissions\.js/u);
        const recordsFingerprint=async()=>(await database.query("SELECT count(*)::integer n,md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)::text) fingerprint FROM momo_employee_private.records r WHERE organization_id=$1",[org])).rows[0];
        const attendanceFingerprint=async()=>({sessions:(await database.query("SELECT count(*)::integer n,md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)::text) fingerprint FROM momo_employee_private.attendance_sessions r WHERE organization_id=$1",[org])).rows[0],requests:(await database.query("SELECT count(*)::integer n,md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.user_id,r.request_id),'[]'::jsonb)::text) fingerprint FROM momo_employee_private.attendance_requests r WHERE organization_id=$1",[org])).rows[0]});
        const archivedFixture=await developer.evaluate(async id=>{const value=await window.nexerpAuth.client.rpc('settings_archive_employee',{employee_id:id,request_id:crypto.randomUUID()});return {code:value.error?.code??null,id:value.data?.archive?.id};},users.otherhead);assert.equal(archivedFixture.code,null);
        const employeeArchiveFingerprint=async()=>Object.fromEntries(await Promise.all(['employee_archives','employee_archive_requests'].map(async table=>[table,(await database.query('SELECT count(*)::integer n,md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),\'[]\'::jsonb)::text) fingerprint FROM momo_employee_private.'+table+' r WHERE organization_id=$1',[org])).rows[0]])));
        const employeeArchivesBefore=await employeeArchiveFingerprint();
        const before=await recordsFingerprint(),attendanceBefore=await attendanceFingerprint(),ownerBefore=(await database.query('SELECT organization_id,user_id,configured_at FROM momo_reports_private.settings_owners WHERE organization_id=$1',[org])).rows[0];
        staticRoot=rollbackRoot;activePage=developer;await developer.goto(origin+'/?rollback=previous-compat#settings');await developer.reload();await developer.locator('#view-settings.active').waitFor();
        assert.equal(await developer.locator('[data-view="employee-social"]').count(),previousSocial?1:0);assert.equal(await developer.evaluate(()=>typeof window.MomoSettingsPermissions),previousSocial?'object':'undefined');
        await developer.locator('[data-settings-tab="users"]').click();const target=users.other;
        const toggleSelector='[data-settings-toggle="'+target+'"],[data-toggle-user="'+target+'"],[data-safe-toggle="'+target+'"]';
        const waitStatus=async status=>developer.waitForFunction(({selector,status})=>{const button=document.querySelector(selector),row=button?.closest('tr');return button&&!button.disabled&&row?.cells[4]?.textContent?.trim()===status;},{selector:toggleSelector,status});
        assert.equal(await developer.evaluate(()=>window.nexerpAuth.settingsOwner),true);
        await developer.locator(toggleSelector).click();await waitStatus('Идэвхгүй');assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[target])).rows[0].status,'disabled');
        await developer.locator(toggleSelector).click();await waitStatus('Идэвхтэй');assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[target])).rows[0].status,'active');
        const archivedToggle='[data-settings-toggle="'+users.otherhead+'"],[data-toggle-user="'+users.otherhead+'"],[data-safe-toggle="'+users.otherhead+'"]';await developer.locator(archivedToggle).click();await developer.waitForFunction(selector=>{const button=document.querySelector(selector);return button&&!button.disabled&&document.querySelector('#toast')?.classList.contains('error');},archivedToggle);
        assert.equal((await database.query('SELECT status FROM public.profiles WHERE id=$1',[users.otherhead])).rows[0].status,'disabled');assert.deepEqual(await employeeArchiveFingerprint(),employeeArchivesBefore,'old UI cannot reactivate or alter archived staff/receipts');
        if(previousSocial){
          activePage=head;await head.goto(origin+'/?rollback=previous-social#employee-social');await head.reload();await ready(head);await tab(head,'attendance');if(previousClock)await clockReady(head);assert.equal(await head.locator('[data-es-actual-attendance]').count(),previousClock?1:0);assert.equal(await head.evaluate(()=>typeof window.MomoEmployeeSocialService.prototype.attendanceState),previousClock?'function':'undefined');assert.equal(await head.locator('[data-es-form="schedule"]').count(),1);assert.equal(await head.locator('[data-es-form="leave"]').count(),1);assert.ok((await head.locator('.es-body').textContent()).includes('SYNTHETIC corrected shift'));assert.ok((await head.locator('.es-body').textContent()).includes('SYNTHETIC leave request'));await head.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await head.screenshot({path:join(output,'social-rollback-portal.png'),fullPage:true});
        }
        assert.deepEqual(await recordsFingerprint(),before);assert.deepEqual(await attendanceFingerprint(),attendanceBefore);assert.deepEqual((await database.query('SELECT organization_id,user_id,configured_at FROM momo_reports_private.settings_owners WHERE organization_id=$1',[org])).rows[0],ownerBefore);
        await developer.screenshot({path:join(output,'social-rollback-settings.png'),fullPage:true});
        await technicianPage.goto(origin+'/?rollback=previous-compat#settings');await technicianPage.reload();await technicianPage.waitForFunction(()=>window.nexerpAuth&&document.body.classList.contains('auth-ready')&&typeof window.showView==='function'&&document.querySelector('[data-view="settings"]')?.hidden===true);
        assert.equal(await technicianPage.evaluate(()=>window.nexerpAuth.settingsOwner),false,'legacy non-Owner proof');assert.equal(await technicianPage.locator('[data-view="settings"]').isVisible(),false,'legacy non-Owner navigation');assert.equal(await technicianPage.locator('#view-settings.active').count(),0);
        const denial=await technicianPage.evaluate(async()=>{const result=await window.nexerpAuth.client.rpc('settings_role_context');return result.error?.code;});assert.equal(denial,'42501');
        evidence.rollbackCompatibility={status:'PASS',frontend:previousClock?'previous-attendance-28-assets':previousSocial?'previous-Social-28-assets':'previous-CF-22-assets-with-status-RPC-bridge',sameNewBackend:true,...(previousSocial?{socialPortalPreserved:true,plannedLeaveAndScheduleVisible:true,actualClockCardAbsent:!previousClock,actualClockCardPreserved:previousClock}:{}),syntheticStaffDisabledAndReenabled:true,storedSocialRecords:before.n,storedSocialRecordsAndPayrollUnchanged:true,storedAttendanceSessions:attendanceBefore.sessions.n,storedAttendanceRequests:attendanceBefore.requests.n,attendanceSessionsAndReceiptsUnchanged:true,employeeArchivesAndReceiptsUnchanged:true,storedEmployeeArchives:employeeArchivesBefore.employee_archives.n,storedEmployeeArchiveRequests:employeeArchivesBefore.employee_archive_requests.n,legacyArchivedReactivationDenied:true,configuredOwnerUnchanged:true,nonOwnerRawGrantsDenied:true,databaseRestorePerformed:false,runtimeConfig:'loopback synthetic override; artifact runtime file never loaded'};
      });
    }else evidence.rollbackCompatibility={status:'SKIPPED',reason:'Pass --rollback-root to verify a prepared prior frontend on the same synthetic backend.'};
    await check('deleted live Owner session denies retained-token Social, Settings and direct REST reads',async()=>{
      const tables=[['organizations','id'],['profiles','id'],['permissions','code'],['roles','id'],['role_permissions','permission_code'],['user_roles','role_id'],['role_permission_scopes','permission_code']];
      const live=await developer.evaluate(async tables=>{const result={};for(const [name,column] of tables){const value=await window.nexerpAuth.client.from(name).select(column).limit(1);result[name]={code:value.error?.code??null,rows:value.data?.length??0};}return result;},tables);
      for(const value of Object.values(live)){assert.equal(value.code,null);assert.equal(value.rows,1);}
      await database.query('DELETE FROM auth.sessions WHERE user_id=$1',[users.developer]);
      const denied=await developer.evaluate(async()=>{const result={};for(const [name,args] of [['employee_social_context',{}],['employee_social_list',{kind:'payroll'}],['settings_role_context',{}],['employee_attendance_state',{}]]){const value=await window.nexerpAuth.client.rpc(name,args);result[name]=value.error?.code??null;}return result;});
      assert.deepEqual(Object.values(denied),['42501','42501','42501','42501']);
      const rest=await developer.evaluate(async tables=>{const result={};for(const [name,column] of tables){const value=await window.nexerpAuth.client.from(name).select(column).limit(1);result[name]=value.error?.code??null;}return result;},tables);
      assert.deepEqual(Object.values(rest),tables.map(()=>'42501'));
    });
    assert.deepEqual(pageErrors,[]);evidence.pageErrors=pageErrors;evidence.status='PASS';
  }catch(error){evidence.failedStage=stage;evidence.error=safe(error.message);evidence.errorCode=error.code??null;if(activePage){try{await activePage.screenshot({path:join(output,'social-browser-failure.png'),fullPage:true});}catch{}}}
  finally{
    const failures=[],clean=async(name,fn)=>{try{await fn();}catch{failures.push(name);}};
    await clean('browser',async()=>browser?.close());await clean('database',async()=>database?.end());await clean('server',async()=>{if(server?.listening){server.closeAllConnections();await new Promise(done=>server.close(done));}});if(stack)await clean('owned-stack',async()=>{await stack.stop();evidence.ownedStackCleaned=true;});evidence.cleanupFailures=failures;if(failures.length)evidence.status='FAIL';
  }
  await writeFile(join(output,'social-browser.json'),JSON.stringify(evidence,null,2)+'\n');return evidence;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){const args=process.argv.slice(2),flags=new Map();for(let index=0;index<args.length;index+=2)flags.set(args[index],args[index+1]);if(args.length%2||flags.size!==args.length/2||!flags.get('--docker-bin')||!flags.get('--chromium')||[...flags].some(([key,value])=>!['--docker-bin','--chromium','--rollback-root','--output-dir'].includes(key)||!value)){console.error('Usage: node scripts/browser-employee-social-acceptance.mjs --docker-bin <local docker> --chromium <installed Chromium> [--rollback-root <prepared previous frontend>] [--output-dir <evidence directory>]');process.exitCode=2;}else{const result=await runEmployeeSocialBrowserAcceptance({dockerBin:flags.get('--docker-bin'),chromiumPath:flags.get('--chromium'),rollbackDirectory:flags.get('--rollback-root'),outputDirectory:flags.get('--output-dir')});console.log(JSON.stringify(result,null,2));if(result.status!=='PASS')process.exitCode=1;}}
