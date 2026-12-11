// Isolated synthetic browser coverage. Service is mocked; this is not hosted/RLS evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root=new URL('../',import.meta.url);
const ui=await readFile(new URL('dist/employee-social-ui.js',root),'utf8');
const css=await readFile(new URL('dist/employee-social.css',root),'utf8');
const styles=await readFile(new URL('dist/styles.css',root),'utf8');
let chromium;
try{({chromium}=await import(process.env.MOMO_UI_PLAYWRIGHT_MODULE?pathToFileURL(process.env.MOMO_UI_PLAYWRIGHT_MODULE).href:'playwright-core'));}catch{}
let executable=process.env.MOMO_UI_CHROMIUM_PATH;
if(!executable)for(const candidate of ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']){try{await access(candidate);executable=candidate;break;}catch{}}

test('employee Social UI: synthetic role flows, privacy, errors, stale sessions and mobile layout',
  {skip:!chromium||!executable?'Local playwright-core and Chromium required; no hosted browser used':false,timeout:120000},async t=>{
  const browser=await chromium.launch({executablePath:executable,headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',route=>route.abort());
  const errors=[];
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  const mount=async(role='employee',options={})=>{
    await page.goto('about:blank');
    await page.setContent('<!doctype html><html lang="mn"><head><meta charset="UTF-8"></head><body><main style="padding:24px"><section id="view-employee-social"></section></main></body></html>');
    await page.addStyleTag({content:styles+css});
    await page.evaluate(({role,options})=>{
      let uuidSequence=0;if(!crypto.randomUUID)Object.defineProperty(crypto,'randomUUID',{value:()=> 'aaaaaaaa-aaaa-4aaa-8aaa-'+String(++uuidSequence).padStart(12,'0')});
      const people=[{id:'self',name:'SYNTHETIC Me',department:'Маркетинг',position:'Ажилтан',role},
        {id:'staff',name:'SYNTHETIC Staff',department:'Маркетинг',position:'Мэргэжилтэн',role:'employee'},
        {id:'other',name:'SYNTHETIC Other',department:'Борлуулалт',position:'Мэргэжилтэн',role:'employee'},
        {id:'head',name:'SYNTHETIC Head',department:'Борлуулалт',position:'Албаны дарга',role:'department_head'},
        {id:'samehead',name:'SYNTHETIC Same Head',department:'Маркетинг',position:'Албаны дарга',role:'department_head'},
        {id:'director',name:'SYNTHETIC Director',department:'Удирдлага',position:'Захирал',role:'director'}];
      const caps=['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update','social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read'];
      if(['department_head','manager','director'].includes(role))caps.push('social.tasks.assign','social.attendance.manage','social.leave.approve');
      if(['manager','director'].includes(role))caps.push('social.tasks.assign_heads');
      if(['finance','director'].includes(role))caps.push('social.payroll.prepare','social.payroll.publish');
      if(role==='developer')caps.push('social.roles.manage');
      const data={post:[{id:'post-1',created_by:'staff',created_at:'2026-12-10T01:00:00Z',title:'<img src=x onerror="window.__xss=true">',body:'SYNTHETIC <script>window.__xss=true</script>'}],task:[{id:'task-1',version:1,created_by:'staff',title:'SYNTHETIC task',description:'Work',assignee_id:'self',due_date:'2026-12-12',status:'planned'}],event:[{id:'event-1',title:'SYNTHETIC meeting',starts_at:'2026-12-10T01:00:00Z',ends_at:'2026-12-10T02:00:00Z',location:'SYNTHETIC Room',description:'SYNTHETIC agenda'}],leave:[{id:'leave-self',version:1,user_id:'self',starts_on:'2026-12-12',ends_on:'2026-12-13',reason:'SYNTHETIC own',status:'pending'},{id:'leave-staff',version:1,user_id:'staff',starts_on:'2026-12-12',ends_on:'2026-12-13',reason:'SYNTHETIC staff',status:'pending'}],schedule:[{id:'schedule-1',version:1,user_id:'staff',work_date:'2026-12-12',starts_at:'2026-12-12T01:00:00Z',ends_at:'2026-12-12T09:00:00Z',note:'SYNTHETIC shift'}],payroll:[{id:'pay-self',version:1,user_id:'self',period:'2026-12',base_amount:1000,additions:200,deductions:50,net_amount:1150,status:'published'},{id:'pay-foreign',version:1,user_id:'other',period:'2026-12',base_amount:99999,additions:0,deductions:0,status:'published'},{id:'pay-draft',version:1,user_id:'self',period:'2026-11',base_amount:1000,additions:0,deductions:0,status:'draft'}]};
      window.nexerpAuth={employeeAccess:true,settingsOwner:options.owner===true,can:code=>role==='developer'&&options.owner===true&&['users.manage','settings.manage'].includes(code),client:{synthetic:true},profile:{id:'self',firstName:'SYNTHETIC',organizationId:'org-synthetic',organizationName:'SYNTHETIC organization'}};
      const scopes=Object.fromEntries(caps.map(code=>[code,['social.posts.read','social.directory.read','social.events.read'].includes(code)?'organization':'own']));if(['department_head','manager'].includes(role))for(const code of ['social.tasks.read','social.tasks.update','social.tasks.assign','social.leave.read','social.leave.approve','social.attendance.read','social.attendance.manage'])scopes[code]='department';if(['finance','director'].includes(role))for(const code of ['social.payroll.read','social.payroll.prepare','social.payroll.publish'])scopes[code]='organization';if(caps.includes('social.tasks.assign_heads'))scopes['social.tasks.assign_heads']='organization';const result={scopes,actor:{id:'self',name:'SYNTHETIC Me',department:'Маркетинг',role},capabilities:caps,members:people,roles:['employee','finance','department_head','manager','director','developer'].map(code=>({code,label:code,description:'SYNTHETIC role'}))};
      window.__esFixture={data,calls:[],result,options};
      window.MomoEmployeeSocialService=class{
        constructor(auth){if(auth!==window.nexerpAuth||auth.employeeAccess!==true)throw new Error('Exact authenticated context required');}
        async context(){if(options.denied)throw Object.assign(new Error('synthetic permission denied'),{code:'42501'});if(options.unavailable)throw Object.assign(new Error('synthetic backend unavailable'),{code:'PGRST202'});return structuredClone(result);}
        async list(kind){window.__esFixture.calls.push({op:'list',kind});if(options.delayed&&kind==='post')await new Promise(resolve=>window.__esFixture.release=resolve);return structuredClone(data[kind]??[]);}
        async save(kind,payload,requestOptions={}){window.__esFixture.calls.push({op:'save',kind,payload:structuredClone(payload),requestOptions:structuredClone(requestOptions)});if(kind==='task'&&window.__esFixture.options.failTask)throw Object.assign(new Error('Synthetic task response timeout'),{code:'timeout'});const row=payload.id?data[kind].find(row=>row.id===payload.id):null;if(row){Object.assign(row,payload);row.version++;return structuredClone(row);}const added={id:'new-'+kind,version:1,user_id:payload.user_id??'self',created_by:'self',created_at:'2026-12-10T02:00:00Z',...payload};data[kind].unshift(added);return structuredClone(added);}
        async assignRole(payload){window.__esFixture.calls.push({op:'assignRole',payload:structuredClone(payload)});return structuredClone(result);}
      };
    },{role,options});
    await page.addScriptTag({content:ui});
    await page.evaluate(()=>window.dispatchEvent(new Event('momo:core-ready')));
    if(!options.delayed)await page.waitForFunction(()=>!document.querySelector('.es-loading'));
  };
  const tab=async name=>{await page.locator(`.es-tabs [data-es-tab="${name}"]`).click();await page.waitForFunction(()=>!document.querySelector('.es-loading'));};
  const saved=async kind=>page.evaluate(kind=>window.__esFixture.calls.filter(call=>call.op==='save'&&call.kind===kind),kind);
  await t.test('feed shortcuts respect the actual custom role tabs',async()=>{
    await mount();await page.evaluate(()=>{const f=window.__esFixture;f.result.capabilities=['social.posts.read'];f.result.scopes={'social.posts.read':'organization'};});
    await page.locator('[data-es-refresh]').click();await page.waitForFunction(()=>!document.querySelector('.es-loading'));
    assert.equal(await page.locator('[data-es-tab="directory"]').count(),0);assert.equal(await page.locator('[data-es-tab="tasks"]').count(),0);
    await mount();assert.equal(await page.locator('aside [data-es-tab="directory"]').count(),1);assert.equal(await page.locator('aside [data-es-tab="tasks"]').count(),1);
  });
  try{
    await t.test('ordinary employee gets all portal tabs without business rights; content escaped',async()=>{
      await mount();assert.equal(await page.locator('.es-tabs button').count(),7);
      assert.equal(await page.locator('.es-post img,.es-post script').count(),0);assert.equal(await page.evaluate(()=>window.__xss),undefined);
      await page.locator('[data-es-form="post"] [name=title]').fill('SYNTHETIC unsaved draft');await tab('directory');await tab('feed');assert.equal(await page.locator('[data-es-form="post"] [name=title]').inputValue(),'SYNTHETIC unsaved draft');
      await tab('tasks');assert.equal(await page.locator('[data-es-form="task"]').count(),1);
      assert.deepEqual(await page.locator('[data-es-form="task"] [name=assignee_id] option').evaluateAll(nodes=>nodes.map(node=>node.value)),['','self']);
      await page.locator('[data-es-status-kind="task"] [name=status]').selectOption('done');await page.locator('[data-es-status-kind="task"] button').click();
      await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='task'));
      assert.deepEqual((await saved('task'))[0].payload,{id:'task-1',status:'done',version:1});
      await tab('payroll');assert.equal(await page.locator('.es-payslip').count(),1);assert.ok((await page.locator('.es-payslip').textContent()).includes('1,150'));assert.equal(await page.locator('[data-es-form="payroll"]').count(),0);
      assert.equal((await page.locator('.es-body').textContent()).includes('99,999'),false);
      await tab('access');assert.equal(await page.locator('[data-es-form="access"]').count(),0);
    });
    await t.test('employee leave and calendar inputs persist through service, no external transmission',async()=>{
      await mount();await tab('attendance');const form=page.locator('[data-es-form="leave"]');
      await form.locator('[name=starts_on]').fill('2026-12-12');await form.locator('[name=ends_on]').fill('2026-12-13');await form.locator('[name=reason]').fill('SYNTHETIC reason');await form.locator('button[type=submit]').click();
      await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='leave'));
      assert.equal((await saved('leave'))[0].payload.status,'pending');assert.equal(await page.locator('[data-es-status-kind="leave"] button[value=approved]').count(),0);
      await tab('calendar');const event=page.locator('[data-es-form="event"]');await event.locator('[name=title]').fill('SYNTHETIC new event');await event.locator('[name=starts_at]').fill('2026-12-11T09:00');await event.locator('[name=ends_at]').fill('2026-12-11T10:00');await event.locator('button[type=submit]').click();
      await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='event'));assert.equal((await saved('event'))[0].payload.starts_at,'2026-12-11T01:00:00.000Z');
    });
    await t.test('department head controls are scoped; self approval absent',async()=>{
      await mount('department_head');await tab('tasks');assert.deepEqual(await page.locator('[data-es-form="task"] [name=assignee_id] option').evaluateAll(nodes=>nodes.map(node=>node.value)),['','self','staff']);
      await tab('attendance');assert.deepEqual(await page.locator('[data-es-form="schedule"] [name=user_id] option').evaluateAll(nodes=>nodes.map(node=>node.value)),['','self','staff','samehead']);
      assert.equal(await page.locator('[data-es-status-kind="leave"] button[value=approved]').count(),1);assert.equal(await page.locator('[data-es-id="leave-self"] button[value=approved]').count(),0);
      await page.locator('[data-es-id="leave-staff"] button[value=approved]').click();await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='leave'));assert.equal((await saved('leave'))[0].payload.status,'approved');
      await page.locator('[data-es-edit-kind="schedule"]').click();const schedule=page.locator('[data-es-form="schedule"]');assert.equal(await schedule.locator('[name=starts_at]').inputValue(),'2026-12-12T09:00');await schedule.locator('[name=note]').fill('SYNTHETIC corrected shift');await schedule.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='schedule'));assert.equal((await saved('schedule'))[0].payload.id,'schedule-1');assert.equal((await saved('schedule'))[0].payload.version,1);
    });
    await t.test('manager can assign across department heads; finance prepares and publishes internally',async()=>{
      await mount('manager');await tab('tasks');assert.deepEqual(await page.locator('[data-es-form="task"] [name=assignee_id] option').evaluateAll(nodes=>nodes.map(node=>node.value)),['','self','staff','head','samehead']);
      await mount('finance');await tab('payroll');const payroll=page.locator('[data-es-form="payroll"]');
      await payroll.locator('[name=user_id]').selectOption('staff');await payroll.locator('[name=base_amount]').fill('1000');await payroll.locator('[name=additions]').fill('200');await payroll.locator('[name=deductions]').fill('50');assert.ok((await page.locator('[data-es-net]').textContent()).includes('1,150'));
      await payroll.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.some(call=>call.op==='save'&&call.kind==='payroll'));assert.equal((await saved('payroll'))[0].payload.status,'draft');
      await page.locator('[data-es-edit-kind="payroll"][data-es-id="new-payroll"]').click();await page.locator('[data-es-form="payroll"] [name=base_amount]').fill('1100');await page.locator('[data-es-form="payroll"] button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(call=>call.op==='save'&&call.kind==='payroll').length===2);assert.equal((await saved('payroll'))[1].payload.id,'new-payroll');assert.equal((await saved('payroll'))[1].payload.version,1);await page.locator('form[data-es-id="new-payroll"] button').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(call=>call.op==='save'&&call.kind==='payroll').length===3);assert.equal((await saved('payroll'))[2].payload.status,'published');
    });
    await t.test('developer uses unified Settings link without separate Social role form',async()=>{await mount('developer');await tab('access');assert.equal(await page.locator('[data-es-form="access"]').count(),0);assert.equal(await page.locator('a[href="#settings"]').count(),0);await mount('developer',{owner:true});await tab('access');assert.equal(await page.locator('a[href="#settings"]').count(),1);await tab('payroll');assert.equal(await page.locator('[data-es-form="payroll"]').count(),0);await tab('attendance');assert.equal(await page.locator('[data-es-status-kind="leave"] button[value=approved]').count(),0);assert.equal(await page.locator('[data-es-form="schedule"]').count(),0);});
    await t.test('fresh context revokes Finance controls and clears private drafts; denial clears directory',async()=>{
      await mount('finance');await tab('payroll');await page.locator('[data-es-form="payroll"] [name=base_amount]').fill('98765');await tab('feed');
      await page.evaluate(()=>{window.__esFixture.result.actor.role='employee';window.__esFixture.result.capabilities=['social.posts.read','social.posts.write','social.tasks.read','social.tasks.create','social.tasks.update','social.directory.read','social.events.read','social.events.write','social.leave.read','social.leave.request','social.attendance.read','social.payroll.read'];window.__esFixture.result.scopes['social.payroll.read']='own';});
      await tab('payroll');assert.equal(await page.locator('[data-es-form="payroll"]').count(),0);assert.equal(await page.locator('.es-payslip').count(),1);
      await page.evaluate(()=>{window.__esFixture.result.actor.role='finance';window.__esFixture.result.capabilities.push('social.payroll.prepare','social.payroll.publish');for(const code of ['social.payroll.read','social.payroll.prepare','social.payroll.publish'])window.__esFixture.result.scopes[code]='organization';});
      await tab('feed');await tab('payroll');assert.equal(await page.locator('[data-es-form="payroll"] [name=base_amount]').inputValue(),'');
      await tab('directory');assert.equal(await page.locator('.es-member').count(),6);await page.evaluate(()=>window.__esFixture.options.denied=true);await page.locator('[data-es-refresh]').click();await page.waitForFunction(()=>!document.querySelector('.es-loading'));assert.equal(await page.locator('.es-member').count(),0);assert.equal(await page.locator('.es-payslip').count(),0);assert.equal(await page.locator('[data-es-form]').count(),0);
    });
    await t.test('custom payroll organization read retains authorized rows without write controls',async()=>{await mount('employee');await page.evaluate(()=>window.__esFixture.result.scopes['social.payroll.read']='organization');await tab('payroll');assert.equal(await page.locator('.es-payslip').count(),3);assert.equal(await page.locator('[data-es-form="payroll"]').count(),0);assert.equal(await page.locator('[data-es-status-kind="payroll"]').count(),0);assert.equal(await page.locator('[data-es-edit-kind="payroll"]').count(),0);});
    await t.test('missing backend is explicit; stale async response cannot restore private DOM',async()=>{
      await mount('employee',{unavailable:true});assert.ok((await page.locator('[role=alert]').textContent()).includes('хараахан нэвтрээгүй'));assert.equal(await page.locator('[data-es-form]').count(),0);
      await mount('employee',{delayed:true});await page.waitForFunction(()=>typeof window.__esFixture.release==='function');
      await page.evaluate(()=>{delete window.nexerpAuth;window.MomoEmployeeSocialUI.dispose();window.__esFixture.release();});await page.waitForTimeout(30);assert.equal(await page.locator('#view-employee-social').textContent(),'');
    });
    await t.test('task form retains its operation key after unknown outcome and creates a new key only after success',async()=>{
      await mount('department_head',{failTask:true});await tab('tasks');let form=page.locator('[data-es-form="task"]');await form.locator('[name=title]').fill('SYNTHETIC retry-safe assignment');await form.locator('[name=assignee_id]').selectOption('staff');await form.locator('[name=due_date]').fill('2026-12-20');await form.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(c=>c.op==='save'&&c.kind==='task').length===1);await page.waitForFunction(()=>document.querySelector('[data-es-form="task"] button[type=submit]').disabled===false);assert.equal(await form.locator('[name=title]').inputValue(),'SYNTHETIC retry-safe assignment');await form.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(c=>c.op==='save'&&c.kind==='task').length===2);const first=await saved('task');assert.equal(first[0].requestOptions.requestId,first[1].requestOptions.requestId);await page.waitForFunction(()=>document.querySelector('[data-es-form="task"] button[type=submit]').disabled===false);await page.evaluate(()=>window.__esFixture.options.failTask=false);await form.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(c=>c.op==='save'&&c.kind==='task').length===3);assert.equal((await saved('task'))[2].requestOptions.requestId,first[0].requestOptions.requestId);await page.waitForFunction(()=>document.querySelector('[data-es-form="task"] button[type=submit]').disabled===false);form=page.locator('[data-es-form="task"]');await form.locator('[name=title]').fill('SYNTHETIC retry-safe assignment');await form.locator('[name=assignee_id]').selectOption('staff');await form.locator('[name=due_date]').fill('2026-12-20');await form.locator('button[type=submit]').click();await page.waitForFunction(()=>window.__esFixture.calls.filter(c=>c.op==='save'&&c.kind==='task').length===4);assert.notEqual((await saved('task'))[3].requestOptions.requestId,first[0].requestOptions.requestId);
    });
    await t.test('mobile form, directory and calendar fit viewport',async()=>{
      await mount();await page.setViewportSize({width:390,height:844});
      for(const name of ['feed','directory','calendar','attendance','payroll','access']){await tab(name);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'no page overflow '+name);}
    });
    assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();}
});
