import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../dist/settings-ui.js',import.meta.url),'utf8');
const payload='\'\"><img src=x onerror="window.syntheticXss=true">&';
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
class Element{
  constructor(){this.innerHTML='';this.textContent='';this.value='';this.disabled=false;this.dataset={};this.notes=[];}
  before(element){this.notes.push(element);}
}
function fixture({settingsOwner=true,permissions=['settings.manage','users.manage'],rpc}={}){
  const elements=new Map(),queries=[],controls=new Map(),calls={loads:0,counts:0,toggles:0,modals:0,rpc:[],toasts:[]};let ready;
  const document={querySelector(selector){queries.push(selector);if(!elements.has(selector))elements.set(selector,new Element());return elements.get(selector);},querySelectorAll(selector){return controls.get(selector)??[];},createElement(){return new Element();}};
  const auth={settingsOwner,profile:{id:'owner-synthetic'},can:code=>permissions.includes(code),client:{rpc:async(name,parameters)=>{calls.rpc.push({name,parameters});return rpc?rpc(name,parameters):{};}}};
  const window={nexerpAuth:auth,addEventListener(name,callback){assert.equal(name,'momo:core-ready');ready=callback;}};
  const sandbox={window,document,
    roles:[{id:'role-synthetic',name:payload,description:payload,locked:false,permissions:['reports.view']}],
    users:[{id:'owner-synthetic',firstName:'Synthetic Owner',lastName:'Synthetic',email:'owner@example.invalid',roleId:'role-synthetic',role:payload,active:true},{id:'employee-synthetic',firstName:payload,lastName:payload,email:payload,phone:payload,department:payload,position:payload,roleId:'role-synthetic',role:payload,active:true}],
    availablePermissions:[{code:'users.manage',module:'users',description:'PROTECTED_USERS'},{code:'settings.manage',module:'settings',description:'PROTECTED_SETTINGS'},{code:'reports.manage',module:'reports',description:'PROTECTED_REPORTS'},{code:'reports.view',module:payload,description:payload},{code:'reports.edit',module:'reports',description:'Тайлан засах'}],
    permissionModuleLabels:{reports:'Тайлан'},refreshRoleOptions(){},renderSettings(){},renderPermissionPicker(){},
    loadUserManagementData:async()=>{calls.loads++;return true;},updatePermissionCounts:()=>{calls.counts++;},
    toggleSupabaseUser:async()=>{calls.toggles++;},openRoleModal:()=>{calls.modals++;},showToast:(message,type)=>{calls.toasts.push({message,type});}
  };
  runInNewContext(source,sandbox);
  return{window,auth,sandbox,document,queries,controls,calls,ready:()=>ready(),node:selector=>document.querySelector(selector)};
}

test('non-owner settings initialization performs zero directory loads and zero DOM reads even with raw grants',()=>{
  const f=fixture({settingsOwner:false});f.ready();assert.equal(f.calls.loads,0);assert.deepEqual(f.queries,[]);assert.deepEqual(f.calls.rpc,[]);
  const noPermission=fixture({settingsOwner:true,permissions:['users.manage']});noPermission.ready();assert.equal(noPermission.calls.loads,0);assert.deepEqual(noPermission.queries,[]);
});

test('scoped Settings proof enables only the unified management UI; legacy fallback stays denied',()=>{
  const modern=fixture({settingsOwner:false,permissions:[]});modern.auth.settingsAccess=true;modern.window.MomoSettingsPermissions={};modern.ready();
  assert.equal(modern.calls.loads,1);assert.equal(modern.calls.rpc.length,0);
  assert.equal(modern.node('#users-table').innerHTML,'');
  const legacy=fixture({settingsOwner:false,permissions:[]});legacy.auth.settingsAccess=true;legacy.ready();assert.equal(legacy.calls.loads,0);
});

test('owner directory and role options escape every stored label and attribute',()=>{
  const f=fixture();f.ready();assert.equal(f.calls.loads,1);
  for(const selector of ['#users-table','#role-grid','#new-user-role','#user-role-filter']){
    const html=f.node(selector).innerHTML;assert.ok(!html.includes('<img'),selector);assert.ok(!html.includes('<svg'),selector);assert.match(html,/&lt;img/u,selector);assert.match(html,/&#39;&quot;&gt;/u,selector);
  }
  assert.ok(!f.node('#users-table').innerHTML.includes('data-settings-role="owner-synthetic"'));
  assert.ok(f.node('#users-table').innerHTML.includes('data-settings-role="employee-synthetic"'));
});

test('permission picker escapes descriptions and excludes all owner-only grants',()=>{
  const f=fixture();f.ready();f.sandbox.renderPermissionPicker();const html=f.node('#permission-grid').innerHTML;
  assert.ok(!html.includes('<img'));assert.match(html,/&lt;img/u);assert.match(html,/value="reports\.view"/u);assert.match(html,/value="reports\.edit"/u);
  for(const forbidden of ['users.manage','settings.manage','reports.manage','PROTECTED_USERS','PROTECTED_SETTINGS','PROTECTED_REPORTS'])assert.ok(!html.includes(forbidden),forbidden);
  assert.equal(f.calls.counts,1);
});

test('replaced or revoked owner context cannot issue role changes from an old control',async()=>{
  for(const revoke of [f=>{f.window.nexerpAuth={...f.auth};},f=>{f.auth.settingsOwner=false;}]){
    const f=fixture(),select=new Element();select.dataset.settingsRole='employee-synthetic';select.value='role-synthetic';f.controls.set('[data-settings-role]',[select]);f.ready();revoke(f);await select.onchange();assert.equal(f.calls.rpc.length,0);assert.equal(f.calls.loads,1);
  }
});

test('a role-write completion from the previous owner context cannot reload another actor or show success',async()=>{
  const wait=deferred(),f=fixture({rpc:()=>wait.promise}),select=new Element();select.dataset.settingsRole='employee-synthetic';select.value='role-synthetic';f.controls.set('[data-settings-role]',[select]);f.ready();
  const completion=select.onchange();assert.equal(f.calls.rpc.length,1);assert.equal(select.disabled,true);
  f.window.nexerpAuth={...f.auth,profile:{id:'different-synthetic'}};wait.resolve({});await completion;
  assert.equal(f.calls.loads,1);assert.deepEqual(f.calls.toasts,[]);
});
