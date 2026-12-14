import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
const loaderStart=source.indexOf('let userManagementLoadRevision=0;');
const loaderEnd=source.indexOf('async function toggleSupabaseUser(',loaderStart);
assert.ok(loaderStart>=0&&loaderEnd>loaderStart,'test exercises the actual application loader');
const loaderCode=source.slice(loaderStart,loaderEnd);
const submitStart=source.indexOf('let userInvitePending=false,userModalRevision=0;userForm.onsubmit=');
const submitEnd=source.indexOf("document.querySelector('#permission-select-all')",submitStart);
assert.ok(submitStart>=0&&submitEnd>submitStart,'test exercises the actual invite form submit');
const submitCode=source.slice(submitStart,submitEnd);
const defer=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const fixtureResult=name=>({profiles:{data:[{id:'employee',email:'synthetic@example.invalid',first_name:name,status:'active'}]},roles:{data:[{id:'role',name:'Synthetic role',description:'Synthetic',role_permissions:[]}]},user_roles:{data:[{user_id:'employee',role_id:'role',roles:{name:'Synthetic role'}}]}});
function loaderFixture(){
  const plans=[],toasts=[],renders=[];let requests=0;
  const client={from(table){const plan=plans[Math.floor(requests++/3)];assert.ok(plan,'only expected fixture requests are allowed');const query={select(){return query},order(){return query},then(yes,no){return plan.promise.then(result=>result[table]).then(yes,no)}};return query;},rpc(name){assert.ok(['settings_employee_archive_context','settings_role_context'].includes(name));const plan=plans[Math.floor((requests-1)/3)];return plan.promise.then(result=>name==='settings_role_context'?(result.roleContext??{data:{is_owner:true,roles:[]}}):(result.archive??{data:{organization_id:'organization-a',archives:[],protected_user_ids:[]}}));}};
  const window={nexerpAuth:{client,profile:{id:'actor-a',organizationId:'organization-a'},settingsOwner:true,can:code=>code==='settings.manage'}};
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
  const next=f.load();failed.resolve({profiles:{data:null,error:{code:'42501',message:'private failure'}},roles:{data:[]},user_roles:{data:[]}});
  assert.equal(await next,false);assert.equal(f.state().users[0].firstName,'Known user');assert.equal(f.renders.length,2);
  assert.equal(f.toasts.length,1);assert.equal(f.toasts[0].type,'error');assert.ok(!f.toasts[0].message.includes('private failure'));
});

test('failure of a superseded load does not replace newer success with a stale error',async()=>{
  const f=loaderFixture(),old=defer(),fresh=defer();f.plans.push(old,fresh);const first=f.load(),second=f.load();
  fresh.resolve(fixtureResult('Fresh'));assert.equal(await second,true);old.reject(new Error('private old failure'));
  assert.equal(await first,false);assert.equal(f.state().users[0].firstName,'Fresh');assert.deepEqual(f.toasts,[]);
});

test('Owner directory joins authoritative archive metadata without guessing employee state',async()=>{
  const f=loaderFixture(),plan=defer();f.plans.push(plan);const loading=f.load(),result=fixtureResult('Archived synthetic');
  result.archive={data:{organization_id:'organization-a',archives:[{id:'archive-cycle',user_id:'employee',archived_at:'2026-12-11T00:00:00Z',version:1,previous_status:'active'}],protected_user_ids:['employee']}};
  plan.resolve(result);assert.equal(await loading,true);const user=f.state().users[0];assert.equal(user.archiveId,'archive-cycle');assert.equal(user.archivedAt,'2026-12-11T00:00:00Z');assert.equal(user.archiveProtected,true);
});

test('missing, foreign or ambiguous archive context fails closed and preserves the known directory',async()=>{
  for(const archive of [{error:{code:'PGRST202'},data:null},{data:{organization_id:'other-org',archives:[],protected_user_ids:[]}},{data:{organization_id:'organization-a',archives:[{id:'cycle',user_id:'missing-user',archived_at:'2026-12-11T00:00:00Z',version:1}],protected_user_ids:[]}}]){
    const f=loaderFixture(),initial=defer(),failed=defer();f.plans.push(initial,failed);const first=f.load();initial.resolve(fixtureResult('Known staff'));assert.equal(await first,true);
    const next=f.load(),result=fixtureResult('Must not replace');result.archive=archive;failed.resolve(result);assert.equal(await next,false);assert.equal(f.state().users[0].firstName,'Known staff');assert.equal(f.toasts.at(-1).type,'error');
  }
});

function inviteFixture({refresh=true}={}){
  const pending=defer(),calls=[],toasts=[];let resets=0,closes=0,loads=0;
  const button={disabled:false,setAttribute(){},removeAttribute(){}};
  const values={lastName:'Synthetic',firstName:'Staff',email:'synthetic@example.invalid',phone:'99000000',department:'Test',position:'Test',role:'role',startDate:'',active:'on'};
  const userForm={querySelector:()=>button,reset(){resets++;}};
  const window={nexerpAuth:{settingsOwner:true,employeeAccess:true,invokeAuthenticated:async(...args)=>{calls.push(args);return pending.promise;}}};
  const sandbox={window,userForm,FormData:class{get(key){return values[key];}},showToast:(message,type)=>toasts.push({message,type}),closeUserModal:()=>{closes++;},loadUserManagementData:async()=>{loads++;return refresh;}};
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
  const sandbox={window:{nexerpAuth:{settingsOwner:true,can:()=>true}},settingsEligible:()=>true,settingsHtml:String,roles:[{id:'role-a',name:'Operator'},{id:'role-b',name:'Finance'}],document:{querySelector:selector=>selector==='#new-user-role'?role:filter}};
  runInNewContext(code+';refreshRoleOptions();',sandbox);
  assert.match(role.innerHTML,/<option value="role-b" selected>/u);assert.match(filter.innerHTML,/<option value="Finance" selected>/u);
  role.value='removed';runInNewContext('refreshRoleOptions();',sandbox);assert.match(role.innerHTML,/<option value="" disabled selected>/u);
});

function directoryActionsFixture({refresh=false}={}){
  const pending=defer(),calls=[],toasts=[],user={id:'employee',roleId:'previous',role:'Operator',active:true};
  const select={dataset:{assignRole:'employee'},value:'next',disabled:false},button={dataset:{toggleUser:'employee'},disabled:false};
  const window={nexerpAuth:{settingsOwner:true,can:()=>true,profile:{id:'owner'},client:{rpc:async(name,args)=>{calls.push({name,args});return pending.promise;}}}};
  const toggleCode=source.slice(source.indexOf('async function toggleSupabaseUser('),source.indexOf('const settingsHtml='));
  const actionsStart=source.indexOf("  document.querySelectorAll('[data-assign-role]')"),actionsEnd=source.indexOf("  document.querySelector('#role-grid')",actionsStart);
  const sandbox={window,userManagementArchiveReady:window.nexerpAuth,users:[user],roles:[{id:'next',name:'Finance'}],document:{querySelectorAll:selector=>selector==='[data-assign-role]'?[select]:[button]},loadUserManagementData:async()=>typeof refresh==='function'?refresh():refresh,renderSettings(){},showToast:(message,type)=>toasts.push({message,type})};
  runInNewContext(toggleCode+source.slice(actionsStart,actionsEnd),sandbox);
  return{window,user,select,button,pending,calls,toasts,invalidateArchiveContext:()=>{sandbox.userManagementArchiveReady=null;}};
}

test('committed inline role assignment keeps its value, reports a stale list and releases the control',async()=>{
  const f=directoryActionsFixture(),first=f.select.onchange();await f.select.onchange();assert.equal(f.calls.length,1);assert.equal(f.select.disabled,true);
  f.pending.resolve({error:null});await first;assert.equal(f.user.roleId,'next');assert.equal(f.select.value,'next');assert.equal(f.select.disabled,false);
  assert.equal(f.toasts.length,1);assert.equal(f.toasts[0].type,'error');assert.match(f.toasts[0].message,/Хандах эрх хадгалагдсан\./u);assert.match(f.toasts[0].message,/Жагсаалтыг шинэчилж чадсангүй/u);
});

test('a denied assignment restores its previous value, and a revoked Owner issues no RPC',async()=>{
  const f=directoryActionsFixture(),first=f.select.onchange();f.pending.resolve({error:{code:'42501'}});await first;assert.equal(f.select.value,'previous');assert.equal(f.user.roleId,'previous');assert.equal(f.select.disabled,false);
  const revoked=directoryActionsFixture();revoked.window.nexerpAuth.settingsOwner=false;await revoked.select.onchange();assert.equal(revoked.calls.length,0);
});

test('a role refresh completing after authorization replacement cannot show success or alter the old control',async()=>{
  const refresh=defer(),f=directoryActionsFixture({refresh:()=>refresh.promise}),first=f.select.onchange();f.pending.resolve({error:null});await new Promise(resolve=>setImmediate(resolve));
  f.window.nexerpAuth={...f.window.nexerpAuth};refresh.resolve(true);await first;assert.deepEqual(f.toasts,[]);assert.equal(f.select.disabled,true);
});

test('committed status change retains its known state and reports a failed refresh without resubmission',async()=>{
  const f=directoryActionsFixture(),first=f.button.onclick();await f.button.onclick();assert.equal(f.calls.length,1);f.pending.resolve({error:null});await first;
  assert.equal(f.calls[0].args.payload.status,'disabled');assert.equal(f.user.active,false);assert.equal(f.button.disabled,false);assert.equal(f.toasts[0].type,'error');assert.match(f.toasts[0].message,/Ажилтны төлөв хадгалагдсан\./u);
});

test('archived rows and unverified archive metadata cannot use legacy role or status controls',async()=>{
  for(const archived of [true,false]){const f=directoryActionsFixture();if(archived)f.user.archiveId='synthetic-archive';else f.invalidateArchiveContext();await f.select.onchange();await f.button.onclick();assert.equal(f.calls.length,0);}
});

test('cancelled or superseded create preparation cannot open an employee modal',async()=>{
  let opened=0;const code=source.slice(source.indexOf('async function openUserModal()'),source.indexOf('function closeUserModal()'));
  const sandbox={window:{nexerpAuth:{profile:{}},MomoSettingsPermissions:{prepareUserCreate:async()=>false}},loadUserManagementData:async()=>true,userForm:{reset(){},elements:{active:{},organization:{}}},userModal:{classList:{add(){opened++;}},setAttribute(){}},showToast(){},setTimeout(){},userModalRevision:0};
  runInNewContext(code+';this.open=openUserModal;',sandbox);await sandbox.open();assert.equal(opened,0);
});


test('role context preserves server capabilities, system editing, disabled status and employee counts',async()=>{
  const f=loaderFixture(),plan=defer();f.plans.push(plan);const loading=f.load(),result=fixtureResult('Synthetic');
  result.roles.data[0].is_system=true;result.roleContext={data:{is_owner:true,roles:[{id:'role',name:'Synthetic localized role',is_system:true,is_active:false,is_core_admin:false,can_edit:true,can_copy:true,can_delete:true,can_set_active:true,can_merge:true,employee_count:7,permission_codes:['social.tasks.delete'],protection_reason:'Synthetic protected reason'}]}};
  plan.resolve(result);assert.equal(await loading,true);const role=f.state().roles[0];assert.equal(role.name,'Synthetic localized role');assert.equal(role.locked,false);assert.equal(role.is_system,true);assert.equal(role.employee_count,7);assert.equal(role.is_active,false);assert.equal(role.can_merge,true);assert.deepEqual(Array.from(role.permissions),['social.tasks.delete']);
});


test('scoped loader uses only filtered Settings RPC and retains hierarchy capabilities',async()=>{
 const calls=[],context={employeeAccess:true,settingsOwner:false,settingsAccess:true,profile:{id:'synthetic-manager',organizationId:'synthetic-org'},can:()=>false};context.client={from(){throw new Error('Unscoped directory query forbidden');},async rpc(name){calls.push(name);assert.equal(name,'settings_role_context');return {data:{can_manage:true,can_manage_roles:true,can_invite:true,is_owner:false,management_level:2,roles:[{id:'synthetic-role',name:'SYNTHETIC Team Employee',hierarchy_level:0,can_edit:true,can_copy:true,permission_codes:['social.tasks.read']}],employees:[{id:'synthetic-employee',first_name:'SYNTHETIC Team employee',department:'Team A',status:'active',role_id:'synthetic-role',management:{can_edit:true,can_assign_role:true,allowed_role_ids:['synthetic-role']}}]}};}};
 const snapshots=[],window={nexerpAuth:context,MomoSettingsPermissions:{rememberContext(value){snapshots.push(value);}}},sandbox={window,showToast(){throw new Error('Unexpected loader error');},refreshRoleOptions(){},renderSettings(){}};runInNewContext('let users=[],roles=[],usersBackedBySupabase=false;\n'+loaderCode+'\nthis.load=loadUserManagementData;this.snapshot=()=>JSON.parse(JSON.stringify({users,roles,settingsManagementContext}));',sandbox);assert.equal(await sandbox.load(),true);assert.deepEqual(calls,['settings_role_context']);assert.equal(sandbox.snapshot().roles[0].hierarchy_level,0);assert.equal(sandbox.snapshot().roles[0].can_edit,true);assert.equal(sandbox.snapshot().users[0].department,'Team A');assert.equal(sandbox.snapshot().users[0].archiveProtected,true);assert.equal(snapshots[0].management_level,2);
});

test('menu-only Settings loads the filtered empty context without requesting a raw directory',async()=>{
 const calls=[],context={employeeAccess:true,settingsOwner:false,settingsAccess:true,profile:{id:'synthetic-menu',organizationId:'synthetic-org'},can:code=>code==='settings.read'};
 context.client={from(){throw Error('raw directory forbidden');},async rpc(name){calls.push(name);return {data:{can_view_settings:true,can_view_users:false,can_manage:false,can_manage_roles:false,can_invite:false,employees:[],roles:[]}};}};
 const window={nexerpAuth:context,MomoSettingsPermissions:{rememberContext(){}}},sandbox={window,showToast(){throw Error('menu-only access must succeed');},refreshRoleOptions(){},renderSettings(){}};runInNewContext('let users=[],roles=[],usersBackedBySupabase=false;\n'+loaderCode+'\nthis.load=loadUserManagementData;this.snapshot=()=>({users,roles});',sandbox);assert.equal(await sandbox.load(),true);assert.deepEqual(calls,['settings_role_context']);assert.equal(sandbox.snapshot().users.length,0);
});
