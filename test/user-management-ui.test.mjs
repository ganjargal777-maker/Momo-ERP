import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
const permissionsSource=readFileSync(new URL('../dist/settings-permissions.js',import.meta.url),'utf8');
const loaderStart=source.indexOf('let userManagementLoadRevision=0;');
const loaderEnd=source.indexOf('async function toggleSupabaseUser(',loaderStart);
assert.ok(loaderStart>=0&&loaderEnd>loaderStart,'test exercises the actual application loader');
const loaderCode=source.slice(loaderStart,loaderEnd);
const submitStart=source.indexOf('let userInvitePending=false,userModalRevision=0;userForm.onsubmit=');
const submitEnd=source.indexOf("document.querySelector('#permission-select-all')",submitStart);
assert.ok(submitStart>=0&&submitEnd>submitStart,'test exercises the actual invite form submit');
const submitCode=source.slice(submitStart,submitEnd);
const defer=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const fixtureResult=name=>({data:{can_manage:true,is_owner:true,can_invite:true,roles:[{id:'role',name:'Synthetic role',description:'Synthetic',permission_codes:[]}],employees:[{id:'employee',email:'synthetic@example.invalid',first_name:name,status:'active',role_id:'role',role_name:'Synthetic role',management:{can_edit:true,can_assign_role:true}}]}});
function loaderFixture(){
  const plans=[],toasts=[],renders=[];let requests=0;
  const client={rpc(name){assert.equal(name,'settings_role_context');const plan=plans[requests++];assert.ok(plan,'only expected fixture requests are allowed');return plan.promise;}};
  const window={nexerpAuth:{client,employeeAccess:true,profile:{id:'actor-a',organizationId:'organization-a'},settingsOwner:true,can:code=>code==='settings.manage'}};
  const sandbox={window,showToast:(message,type)=>toasts.push({message,type}),refreshRoleOptions:()=>{},renderSettings:()=>renders.push(sandbox.state())};
  runInNewContext('let users=[],roles=[],usersBackedBySupabase=false;\n'+loaderCode+'\nthis.load=loadUserManagementData;this.state=()=>JSON.parse(JSON.stringify({users,roles,usersBackedBySupabase}));',sandbox);
  return{...sandbox,window,plans,toasts,renders};
}

test('late initial user snapshot cannot overwrite the newer post-invitation refresh',async()=>{
  const f=loaderFixture(),old=defer(),fresh=defer();f.plans.push(old,fresh);
  const first=f.load(),second=f.load();
  fresh.resolve(fixtureResult('New employee'));assert.equal(await second,true);
  old.resolve(fixtureResult('Old snapshot'));assert.equal(await first,false);
  assert.equal(f.state().users[0].firstName,'New employee');assert.equal(f.renders.length,1);assert.deepEqual(f.toasts,[]);
});

test('non-owner directory loading performs zero queries even with users.read or raw administrative grants',async()=>{
  const f=loaderFixture();f.window.nexerpAuth.settingsOwner=false;f.window.nexerpAuth.can=()=>true;
  assert.equal(await f.load(),false);assert.deepEqual(f.renders,[]);assert.deepEqual(f.toasts,[]);
});

test('authorization context replacement prevents previous actor data from rendering',async()=>{
  const f=loaderFixture(),pending=defer();f.plans.push(pending);const loading=f.load();
  f.window.nexerpAuth={...f.window.nexerpAuth,profile:{id:'actor-b',organizationId:'organization-b'}};
  pending.resolve(fixtureResult('Private old actor'));assert.equal(await loading,false);
  assert.equal(f.state().users.length,0);assert.equal(f.renders.length,0);assert.deepEqual(f.toasts,[]);
});

test('mutating the captured actor organization also invalidates the response',async()=>{
  const f=loaderFixture(),pending=defer();f.plans.push(pending);const loading=f.load();
  f.window.nexerpAuth.profile.organizationId='organization-b';
  pending.resolve(fixtureResult('Old organization'));assert.equal(await loading,false);assert.equal(f.renders.length,0);
});

test('current refresh failure is visible and preserves the known snapshot without inventing a new user',async()=>{
  const f=loaderFixture(),first=defer(),failed=defer();f.plans.push(first,failed);
  const initial=f.load();first.resolve(fixtureResult('Known user'));assert.equal(await initial,true);
  const next=f.load();failed.resolve({data:null,error:{code:'08006',message:'private failure'}});
  assert.equal(await next,false);assert.equal(f.state().users[0].firstName,'Known user');assert.equal(f.renders.length,1);
  assert.equal(f.toasts.length,1);assert.equal(f.toasts[0].type,'error');assert.ok(!f.toasts[0].message.includes('private failure'));
});

test('authoritative management denial clears the previously scoped directory',async()=>{const f=loaderFixture(),first=defer(),denied=defer();f.plans.push(first,denied);const loaded=f.load();first.resolve(fixtureResult('Previously visible'));assert.equal(await loaded,true);const retry=f.load();denied.resolve({data:null,error:{code:'42501'}});assert.equal(await retry,false);assert.equal(f.state().users.length,0);assert.equal(f.state().roles.length,0);assert.equal(f.state().usersBackedBySupabase,false);});

test('failure of a superseded load does not replace newer success with a stale error',async()=>{
  const f=loaderFixture(),old=defer(),fresh=defer();f.plans.push(old,fresh);const first=f.load(),second=f.load();
  fresh.resolve(fixtureResult('Fresh'));assert.equal(await second,true);old.reject(new Error('private old failure'));
  assert.equal(await first,false);assert.equal(f.state().users[0].firstName,'Fresh');assert.deepEqual(f.toasts,[]);
});

function inviteFixture({refresh=true}={}){
  const pending=defer(),calls=[],toasts=[];let resets=0,closes=0,loads=0;
  const button={disabled:false,setAttribute(){},removeAttribute(){}};
  const values={lastName:'Synthetic',firstName:'Staff',email:'synthetic@example.invalid',phone:'99000000',department:'Test',position:'Test',role:'role',startDate:'',active:'on'};
  const userForm={querySelector:()=>button,reset(){resets++;}};
  const window={nexerpAuth:{invokeAuthenticated:async(...args)=>{calls.push(args);return pending.promise;}}};
  const sandbox={window,userForm,settingsSnapshotCurrent:()=>true,settingsManagementContext:{can_invite:true},FormData:class{get(key){return values[key];}},showToast:(message,type)=>toasts.push({message,type}),closeUserModal:()=>{closes++;},loadUserManagementData:async()=>{loads++;return refresh;}};
  runInNewContext(submitCode,sandbox);
  return{window,userForm,button,pending,calls,toasts,replaceForm:()=>runInNewContext('userModalRevision++;',sandbox),state:()=>({resets,closes,loads})};
}

test('invite double-submit remains one POST; accepted invite plus refresh failure shows a precise partial-success warning',async()=>{
  const f=inviteFixture({refresh:false}),event={preventDefault(){}};
  const first=f.userForm.onsubmit(event);await f.userForm.onsubmit(event);assert.equal(f.calls.length,1);assert.equal(f.button.disabled,true);
  f.pending.resolve({ok:true,message:'Invitation accepted'});await first;
  assert.equal(f.calls.length,1);assert.deepEqual(f.state(),{resets:1,closes:1,loads:1});assert.equal(f.button.disabled,false);
  assert.equal(f.toasts.length,1);assert.equal(f.toasts[0].type,'error');assert.match(f.toasts[0].message,/Урилга илгээгдсэн/);assert.match(f.toasts[0].message,/жагсаалтыг шинэчилж чадсангүй/);
});

test('an invitation completion from the previous authorization context cannot reset a new actor form',async()=>{
  const f=inviteFixture(),first=f.userForm.onsubmit({preventDefault(){}});
  f.window.nexerpAuth={invokeAuthenticated:async()=>({ok:true})};f.pending.resolve({ok:true});await first;
  assert.deepEqual(f.state(),{resets:0,closes:0,loads:0});assert.deepEqual(f.toasts,[]);
});

test('an invitation completion cannot close a replacement form belonging to the same Owner',async()=>{
  const f=inviteFixture(),first=f.userForm.onsubmit({preventDefault(){}});f.replaceForm();f.button.disabled=true;f.pending.resolve({ok:true});await first;
  assert.deepEqual(f.state(),{resets:0,closes:0,loads:0});assert.deepEqual(f.toasts,[]);assert.equal(f.button.disabled,true);
});

test('refreshing role catalogs preserves the employee draft role and directory filter',()=>{
  const role={value:'role-b',innerHTML:''},filter={value:'Finance',innerHTML:''};
  const code=source.slice(source.indexOf('function refreshRoleOptions()'),source.indexOf('let userManagementLoadRevision='));
  const sandbox={settingsSnapshotCurrent:()=>true,window:{nexerpAuth:{settingsOwner:true,can:()=>true}},settingsHtml:String,roles:[{id:'role-a',name:'Operator'},{id:'role-b',name:'Finance'}],document:{querySelector:selector=>selector==='#new-user-role'?role:filter}};
  runInNewContext(code+';refreshRoleOptions();',sandbox);
  assert.match(role.innerHTML,/<option value="role-b" selected>/u);assert.match(filter.innerHTML,/<option value="Finance" selected>/u);
  role.value='removed';runInNewContext('refreshRoleOptions();',sandbox);assert.match(role.innerHTML,/<option value="" disabled selected>/u);
});

function directoryActionsFixture({refresh=false}={}){
  const pending=defer(),calls=[],toasts=[],user={id:'employee',email:'synthetic@example.invalid',roleId:'previous',role:'Operator',active:true,management:{can_assign_role:true,can_revoke_access:true}},listeners={};
  const select={dataset:{assignRole:'employee'},value:'next',disabled:false,isConnected:true},button={dataset:{toggleUser:'employee'},disabled:false,isConnected:true};
  const catalog={is_owner:true,can_manage:true,roles:[{id:'previous',name:'Operator'},{id:'next',name:'Finance'}],permissions:[],presets:[],employees:[user]};
  const window={nexerpAuth:{employeeAccess:true,settingsOwner:true,can:()=>true,profile:{id:'owner'},client:{rpc:async(name,args)=>{if(name==='settings_role_context')return {data:catalog};calls.push({name,args});return pending.promise;}}}};
  const document={addEventListener:(type,handler)=>listeners[type]=handler,querySelector:()=>null,querySelectorAll:selector=>selector==='[data-assign-role]'?[select]:[button],body:{appendChild(){queueMicrotask(()=>listeners.click({target:{closest:selector=>selector==='[data-sp-confirm-yes]'?{}:null}}));}},createElement:()=>({classList:{add(){},remove(){}},setAttribute(){},querySelector:()=>({focus(){}}),remove(){}})};
  const sandbox={window,document,queueMicrotask,settingsEligible:context=>window.nexerpAuth===context&&context.settingsOwner===true,settingsSnapshotCurrent:()=>window.nexerpAuth.settingsOwner===true,users:[user],roles:catalog.roles,loadUserManagementData:async()=>typeof refresh==='function'?refresh():refresh,renderSettings(){},showToast:(message,type)=>toasts.push({message,type})};
  runInNewContext(permissionsSource,sandbox);window.MomoSettingsPermissions.configure({getAuth:()=>window.nexerpAuth,getUsers:()=>[user],refresh:sandbox.loadUserManagementData,notify:(message,type)=>toasts.push({message,type})});
  const toggleCode=source.slice(source.indexOf('async function toggleSupabaseUser('),source.indexOf('const settingsHtml='));
  const actionsStart=source.indexOf("  document.querySelectorAll('[data-assign-role]')"),actionsEnd=source.indexOf("  document.querySelector('#role-grid')",actionsStart);
  runInNewContext(toggleCode+source.slice(actionsStart,actionsEnd),sandbox);
  return{window,user,select,button,pending,calls,toasts};
}
test('committed inline role assignment keeps its value, reports a stale list and releases the control',async()=>{
  const f=directoryActionsFixture(),first=f.select.onchange();await f.select.onchange();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,1);assert.equal(f.select.disabled,true);
  f.pending.resolve({error:null});await first;assert.equal(f.user.roleId,'next');assert.equal(f.select.value,'next');assert.equal(f.select.disabled,false);
  assert.equal(f.toasts.length,1);assert.equal(f.toasts[0].type,'error');assert.match(f.toasts[0].message,/Хандах эрх хадгалагдсан\./u);assert.match(f.toasts[0].message,/Жагсаалтыг дахин нээнэ үү/u);
});

test('a denied assignment restores its previous value, and a revoked Owner issues no RPC',async()=>{
  const f=directoryActionsFixture(),first=f.select.onchange();await new Promise(resolve=>setImmediate(resolve));f.pending.resolve({error:{code:'42501'}});await first;assert.equal(f.select.value,'previous');assert.equal(f.user.roleId,'previous');assert.equal(f.select.disabled,false);
  const revoked=directoryActionsFixture();revoked.window.nexerpAuth.settingsOwner=false;await revoked.select.onchange();assert.equal(revoked.calls.length,0);
});

test('a role refresh completing after authorization replacement cannot show success or alter the old control',async()=>{
  const refresh=defer(),f=directoryActionsFixture({refresh:()=>refresh.promise}),first=f.select.onchange();await new Promise(resolve=>setImmediate(resolve));f.pending.resolve({error:null});await new Promise(resolve=>setImmediate(resolve));
  f.window.nexerpAuth={...f.window.nexerpAuth};refresh.resolve(true);await first;assert.deepEqual(f.toasts,[]);assert.equal(f.select.disabled,true);
});

test('committed status change retains its known state and reports a failed refresh without resubmission',async()=>{
  const f=directoryActionsFixture(),first=f.button.onclick();await f.button.onclick();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,1);f.pending.resolve({error:null});await first;
  assert.equal(f.calls[0].args.payload.status,'disabled');assert.equal(f.user.active,false);assert.equal(f.button.disabled,false);assert.equal(f.toasts[0].type,'error');assert.match(f.toasts[0].message,/Ажилтны төлөв хадгалагдсан\./u);
});

test('cancelled or superseded create preparation cannot open an employee modal',async()=>{
  let opened=0;const code=source.slice(source.indexOf('async function openUserModal()'),source.indexOf('function closeUserModal()'));
  const sandbox={window:{nexerpAuth:{profile:{}},MomoSettingsPermissions:{prepareUserCreate:async()=>false}},loadUserManagementData:async()=>true,userForm:{reset(){},elements:{active:{},organization:{}}},userModal:{classList:{add(){opened++;}},setAttribute(){}},showToast(){},setTimeout(){},userModalRevision:0};
  runInNewContext(code+';this.open=openUserModal;',sandbox);await sandbox.open();assert.equal(opened,0);
});
