import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';
const window={};runInNewContext(readFileSync(new URL('../dist/navigation-policy.js',import.meta.url),'utf8'),{window});
const create=window.MomoNavigationPolicy.create;

test('Marketing hub proof adds no linked business rights and preserves existing tracker read access',()=>{
 for(const marketingAccess of[undefined,true,()=>false,()=> 'true'])assert.equal(create({employee:true,can:p=>p!=='marketing.read',marketingAccess}).allowed('marketing'),false);
 assert.equal(create({can:p=>p==='marketing.read'}).allowed('marketing'),true);
 let proof=false;const p=create({employee:true,can:()=>false,marketingAccess:()=>proof});assert.equal(p.allowed('marketing'),false);proof=true;assert.equal(p.allowed('marketing'),true);for(const view of['finance','ai-agent','ai-inbox','boost','reports'])assert.equal(p.allowed(view),false);assert.equal(create({employee:false,marketingAccess:()=>true}).allowed('marketing'),false);
});

test('verified scoped Settings access exposes administration without business or global grants',()=>{
  for(const mode of ['full','ai-social']){
    const head=create({mode,can:()=>false,settingsAccess:true});
    assert.equal(head.allowed('settings'),true);assert.equal(head.initial('settings'),'settings');
    for(const view of ['finance','orders','reports','ai-inbox','products'])assert.equal(head.allowed(view),false);
    for(const value of [false,'true',1,null])assert.equal(create({mode,can:()=>false,settingsAccess:value}).allowed('settings'),false);
  }
});


test('operational release preserves Inbox default and permits authorized core deep links',()=>{
  const p=create({mode:'ai-social',can:()=>true});assert.equal(p.initial('orders'),'orders');assert.equal(p.initial('ai-assistant'),'ai-inbox');
  assert.equal(p.comingSoon('customers'),true);assert.equal(p.allowed('customers'),false);
  for(const name of ['dashboard','leads','regional','orders','delivery','products','warehouse','finance']){assert.equal(p.comingSoon(name),false);assert.equal(p.allowed(name),true);assert.equal(p.initial(name),name);}
  assert.equal(p.comingSoon('settings'),false);assert.equal(p.allowed('settings'),true);assert.equal(p.initial('settings'),'settings');
  assert.equal(p.comingSoon('reports'),false);assert.equal(p.allowed('reports'),true);assert.equal(p.initial('reports'),'reports');
  assert.equal(p.allowed('ai-assistant'),true);assert.equal(p.allowed('ai-inbox'),true);
});

test('Settings has no coming-soon shortcut and requires its owner-filtered permission',()=>{
  for(const code of ['users.read','users.manage','reports.manage','reports.view']){
    const p=create({mode:'ai-social',can:permission=>permission===code});
    assert.equal(p.allowed('settings'),false);assert.equal(p.comingSoon('settings'),false);assert.notEqual(p.initial('settings'),'settings');
  }
  const owner=create({mode:'ai-social',can:code=>code==='settings.manage'});assert.equal(owner.initial('settings'),'settings');
  const local=create({mode:'ai-social',localMock:true,can:()=>false});assert.equal(local.allowed('settings'),false);
});
test('two-module navigation never grants a missing permission and rejects unknown/deep-link targets',()=>{
  const inbox=create({mode:'ai-social',can:p=>p==='social_inbox.read'});assert.equal(inbox.allowed('ai-assistant'),false);assert.equal(inbox.initial('dashboard'),'ai-inbox');
  const ai=create({mode:'ai-social',can:p=>p==='ai_assistant.use'});assert.equal(ai.initial(),'ai-assistant');assert.equal(ai.allowed('ai-inbox'),false);
  const none=create({mode:'ai-social',can:()=>false});assert.equal(none.initial(),null);for(const p of [none,inbox,ai]){assert.equal(p.allowed('__proto__'),false);assert.equal(p.allowed('constructor'),false);assert.equal(p.allowed('orders'),false);}
});
test('full-mode rollback preserves legacy permissions and valid requested views',()=>{
  const p=create({mode:'full',can:p=>['orders.read','social_inbox.read'].includes(p)});assert.equal(p.initial('ai-inbox'),'ai-inbox');assert.equal(p.allowed('orders'),true);assert.equal(p.allowed('settings'),false);assert.equal(p.comingSoon('orders'),false);assert.throws(()=>create({mode:'unknown'}));
});

test('report-only employees can open reports in the restricted release without other module grants',()=>{
  for(const permission of ['periodic_reports.view']){
    const p=create({mode:'ai-social',can:code=>code===permission});
    assert.equal(p.initial(),'reports');assert.equal(p.initial('reports'),'reports');
    assert.equal(p.allowed('reports'),true);assert.equal(p.allowed('settings'),false);
    assert.equal(p.allowed('ai-inbox'),false);assert.equal(p.allowed('orders'),false);
  }
  for(const permission of ['reports.view','reports.edit','reports.manage','periodic_reports.edit','periodic_reports.manage']){
    const denied=create({mode:'ai-social',can:code=>code===permission});
    assert.equal(denied.allowed('reports'),false);assert.equal(denied.initial('reports'),null);
  }
  const local=create({mode:'ai-social',localMock:true,can:()=>false});
  assert.equal(local.allowed('reports'),false);assert.equal(local.allowed('ai-inbox'),true);
});


test('active employee Social route is isolated from every business permission',()=>{
  for(const mode of ['full','ai-social']) {
    const employee=create({mode,employee:true,can:()=>false});
    assert.equal(employee.allowed('employee-social'),true);
    assert.equal(employee.initial('employee-social'),'employee-social');
    assert.equal(employee.initial(),'employee-social');
    assert.equal(employee.comingSoon('employee-social'),false);
    for(const target of ['settings','finance','reports','ai-inbox','orders','constructor','__proto__'])assert.equal(employee.allowed(target),false);
    assert.equal(create({mode,employee:false,can:()=>true}).allowed('employee-social'),false);
    assert.equal(create({mode,employee:'true',can:()=>true}).allowed('employee-social'),false);
  }
  assert.equal(create({mode:'ai-social',employee:true,can:code=>code==='social_inbox.read'}).initial(),'ai-inbox');
});

test('operational release initializes the existing Supabase service in ai-social mode',()=>{
  let handler,constructed=0;
  const sentinel=new Error('Reached operational service');
  const window={__NEXERP_CONFIG__:{uiMode:'ai-social'},addEventListener(name,callback){assert.equal(name,'momo:core-ready');handler=callback;},MomoCoreService:class{constructor(){constructed++;throw sentinel;}}};
  runInNewContext(readFileSync(new URL('../dist/core-ui.js',import.meta.url),'utf8'),{window});
  assert.throws(()=>handler(),error=>error===sentinel);assert.equal(constructed,1);
});

test('each operational menu requires its own grant and is reachable without Inbox permission',()=>{
  for(const [view,permission] of [['dashboard','dashboard.view'],['leads','leads.read'],['products','products.read'],['warehouse','inventory.read'],['orders','orders.read'],['delivery','deliveries.read'],['finance','finance.view']]){
    const policy=create({mode:'ai-social',can:code=>code===permission});
    assert.equal(policy.initial(view),view);assert.equal(policy.initial(),view);
    for(const target of ['dashboard','leads','products','warehouse','orders','delivery','finance'])assert.equal(policy.allowed(target),target===view);
  }
});

test('explicit Settings menu access does not imply a business module',()=>{const menu=create({mode:'ai-social',can:code=>code==='settings.read'});assert.equal(menu.allowed('settings'),true);for(const name of ['orders','finance','ai-inbox','reports'])assert.equal(menu.allowed(name),false);});


test('Dashboard and number list need their own read grant; write and administration grants do not expose them',()=>{
  for(const code of ['calls.create','leads.create','leads.update','orders.create','reports.view','finance.view','settings.read']){
    const policy=create({mode:'ai-social',can:permission=>permission===code});
    assert.equal(policy.allowed('dashboard'),false);assert.equal(policy.allowed('leads'),false);
  }
  const dashboard=create({mode:'ai-social',can:code=>code==='dashboard.view'});
  assert.equal(dashboard.initial('dashboard'),'dashboard');assert.equal(dashboard.initial(),'dashboard');assert.equal(dashboard.allowed('leads'),false);
  const leads=create({mode:'ai-social',can:code=>code==='leads.read'});
  assert.equal(leads.initial('leads'),'leads');assert.equal(leads.initial(),'leads');assert.equal(leads.allowed('dashboard'),false);assert.equal(leads.allowed('orders'),false);
  const all=create({mode:'ai-social',can:()=>true});assert.equal(all.initial(),'ai-inbox');assert.equal(all.comingSoon('customers'),true);
});
