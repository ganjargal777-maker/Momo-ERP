import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';
const window={};runInNewContext(readFileSync(new URL('../dist/navigation-policy.js',import.meta.url),'utf8'),{window});
const create=window.MomoNavigationPolicy.create;


test('two-module release defaults to Inbox even with a bookmarked legacy module',()=>{
  const p=create({mode:'ai-social',can:()=>true});assert.equal(p.initial('orders'),'ai-inbox');assert.equal(p.initial('ai-assistant'),'ai-inbox');
  for(const name of ['dashboard','leads','orders','delivery','products','warehouse','finance','customers']){assert.equal(p.comingSoon(name),true);assert.equal(p.allowed(name),false);}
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
  for(const permission of ['reports.view','reports.manage']){
    const p=create({mode:'ai-social',can:code=>code===permission});
    assert.equal(p.initial(),'reports');assert.equal(p.initial('reports'),'reports');
    assert.equal(p.allowed('reports'),true);assert.equal(p.allowed('settings'),false);
    assert.equal(p.allowed('ai-inbox'),false);assert.equal(p.allowed('orders'),false);
  }
  const denied=create({mode:'ai-social',can:code=>code==='reports.edit'});
  assert.equal(denied.allowed('reports'),false);assert.equal(denied.initial('reports'),null);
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

test('paused core modules perform zero CRUD initialization even for an all-permission actor',()=>{
  let handler,constructed=0,hidden=false;
  const window={__NEXERP_CONFIG__:{uiMode:'ai-social'},addEventListener(name,callback){assert.equal(name,'momo:core-ready');handler=callback;},MomoCoreService:class{constructor(){constructed++;throw new Error('Paused core must not initialize');}}};
  const document={querySelector(selector){assert.equal(selector,'#core-data-status');return{closest(tag){assert.equal(tag,'section');return{setAttribute(name){assert.equal(name,'hidden');hidden=true;}};}};}};
  runInNewContext(readFileSync(new URL('../dist/core-ui.js',import.meta.url),'utf8'),{window,document});
  handler();assert.equal(constructed,0);assert.equal(hidden,true);
});


test('delegated management adds only Settings navigation and requires strict server-derived boolean',()=>{
 for(const mode of ['full','ai-social']){const p=create({mode,management:true,can:()=>false});assert.equal(p.allowed('settings'),true);assert.equal(p.initial('settings'),'settings');for(const v of ['finance','reports','orders','ai-inbox'])assert.equal(p.allowed(v),false);}
 for(const management of [false,'true',1,null])assert.equal(create({mode:'ai-social',management,can:()=>false}).allowed('settings'),false);
});


test('requested workplace and help routes are active-employee only in both release modes',()=>{
 for(const mode of ['full','ai-social'])for(const route of ['workplace-notifications','workplace-feedback','workplace-polls','help']){
  const employee=create({mode,employee:true,can:()=>false});assert.equal(employee.allowed(route),true);assert.equal(employee.comingSoon(route),false);assert.equal(employee.initial(route),route);
  for(const value of [false,'true',1,null])assert.equal(create({mode,employee:value,can:()=>true}).allowed(route),false);
 }
});
test('new marketing analysis preserves inbox permission and never grants a business module',()=>{
 const p=create({mode:'ai-social',can:c=>c==='social_inbox.read'});assert.equal(p.allowed('marketing-analysis'),true);assert.equal(p.initial('marketing-analysis'),'marketing-analysis');
 for(const route of ['finance','reports','settings','orders'])assert.equal(p.allowed(route),false);
 assert.equal(create({mode:'ai-social',employee:true,can:()=>false}).allowed('marketing-analysis'),false);
});
test('explicit bound report proof wins over stale raw report permissions',()=>{
 for(const mode of ['full','ai-social']){
  assert.equal(create({mode,reporting:true,can:()=>false}).allowed('reports'),true);
  for(const reporting of [false,'true',1,null])assert.equal(create({mode,reporting,can:()=>true}).allowed('reports'),false);
  const p=create({mode,reporting:true,can:()=>false});for(const route of ['finance','orders','settings','ai-inbox'])assert.equal(p.allowed(route),false);
 }
});
