// Fresh synthetic, loopback-only PostgreSQL. No .env/hosted credentials or data.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims,LIVE_SESSION_MIGRATION} from './helpers/employee-auth-sessions.mjs';
const liveSessions=new Map();
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('unified Settings roles: custom permissions, per-grant scopes and legacy bypass guards',
{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required for isolated synthetic DB':false,timeout:180000},async t=>{
 let cluster,db;const org=randomUUID(),foreignOrg=randomUUID();const u=Object.fromEntries(['admin','otherAdmin','employee','marketer','finance','head','head2','manager','director','custom','other','foreign','reviewer','roleless'].map(k=>[k,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,liveSessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=async(user,name,args=[],role='authenticated')=>(await actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role)).rows[0].value;
 const context=user=>rpc(user,'employee_social_context'),list=(user,kind)=>rpc(user,'employee_social_list',[kind]),save=(user,kind,payload)=>rpc(user,'employee_social_save',[kind,payload]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501'),invalid=fn=>assert.rejects(fn,e=>e.code==='22023');
 const role=(name,permissions,scopes={},preset='custom')=>rpc(u.admin,'settings_save_role',[{name,description:'Synthetic only',permission_codes:permissions,scopes,preset}]);
 const assign=(user,id)=>rpc(u.admin,'assign_user_role',[user,id]);let presets,ownPay,otherPay,task,post,customRole;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
    await installEmployeeAuthSessionFixture(db);
  for(const file of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql','202609180004_create_custom_role.sql','202609250001_role_management.sql'])await db.query(await readFile(join(root,'supabase/migrations',file),'utf8'));
  await db.query('alter table public.profiles add column employment_start_date date');
  await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC unified org',randomUUID(),foreignOrg,'SYNTHETIC foreign org',randomUUID()]);
  for(const[name,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values($1,$2,now(),$3,$4)',[id,name+'@example.invalid',JSON.stringify({organization_id:name==='foreign'?foreignOrg:org}),JSON.stringify({first_name:'Synthetic '+name})]);await db.query("update public.profiles set department=$2,position=$3 where id=$1",[id,['other','head2'].includes(name)?'Other':'Sales',name==='marketer'?'Marketer':'Synthetic position']);}
  for(const id of Object.values(u))await createEmployeeAuthSession(db,id,liveSessions);
  const adminRole=randomUUID(),foreignAdminRole=randomUUID(),legacyManager=randomUUID(),collision=randomUUID(),reviewerRole=randomUUID();
  for(const[id,name,system]of [[adminRole,'Admin',true],[legacyManager,'Manager',true],[collision,'Санхүүгийн ажилтан',false],[reviewerRole,'Meta App Reviewer',false]])await db.query('insert into public.roles(id,organization_id,name,is_system) values($1,$2,$3,$4)',[id,org,name,system]);
  await db.query("insert into public.permissions(code,module,description) values('social_inbox.read','social','Synthetic legacy permission') on conflict do nothing");
  for(const[r,code]of [[adminRole,'users.manage'],[adminRole,'users.read'],[adminRole,'settings.manage'],[adminRole,'reports.view'],[legacyManager,'leads.read'],[collision,'leads.read'],[reviewerRole,'social_inbox.read']])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[r,code]);
  for(const[user,r]of [[u.admin,adminRole],[u.marketer,legacyManager],[u.employee,collision],[u.reviewer,reviewerRole]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,r]);
  await db.query("insert into public.roles(id,organization_id,name,is_system) values($1,$2,'Admin',true)",[foreignAdminRole,foreignOrg]);
  for(const code of ['users.manage','settings.manage','reports.view'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[foreignAdminRole,code]);
  await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.foreign,foreignAdminRole]);
  await db.query(await readFile(join(root,'supabase/migrations/20261210071123_periodic_department_reports.sql'),'utf8'));
  await db.query(await readFile(join(root,'supabase/migrations/20261210090224_owner_settings_two_report_types.sql'),'utf8'));
  await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.otherAdmin,adminRole]);
  await db.query(await readFile(join(root,'supabase/migrations/20261210090643_employee_social_portal.sql'),'utf8'));
  const sql=await readFile(join(root,'supabase/migrations/20261210095152_unified_employee_permissions.sql'),'utf8');
  const beforeRoles=(await db.query('select * from public.roles order by id')).rows,beforeUsers=(await db.query('select * from public.user_roles order by user_id,role_id')).rows;
  await t.test('migration rollback is exact and never assigns real or synthetic staff',async()=>{
   await db.query('begin');try{await db.query(sql);}finally{await db.query('rollback');}
   assert.deepEqual((await db.query('select * from public.roles order by id')).rows,beforeRoles);assert.deepEqual((await db.query('select * from public.user_roles order by user_id,role_id')).rows,beforeUsers);
  });
  await db.query(sql);
  await db.query(await readFile(join(root,'supabase/migrations/20261211000100_employee_attendance_clock.sql'),'utf8'));
  await db.query(await readFile(join(root,'supabase/migrations',LIVE_SESSION_MIGRATION),'utf8'));
  await t.test('presets have distinct IDs on name collision; existing roles remain defaults and assignments unchanged',async()=>{
   assert.deepEqual((await db.query('select * from public.user_roles order by user_id,role_id')).rows,beforeUsers);
   for(const old of beforeRoles){const current=(await db.query('select * from public.roles where id=$1',[old.id])).rows[0];assert.equal(current.preset_key,null);assert.equal(current.role_type,'custom');for(const k of Object.keys(old))assert.deepEqual(current[k],old[k]);}
   const c=await rpc(u.admin,'settings_role_context');presets=Object.fromEntries(c.presets.map(r=>[r.preset,r]));assert.equal(Object.keys(presets).length,7);assert.notEqual(presets.finance.id,collision);assert.notEqual(presets.finance.name,'Санхүүгийн ажилтан');
   assert.equal((await context(u.employee)).capabilities.includes('social.payroll.prepare'),false);assert.equal((await context(u.marketer)).capabilities.includes('social.leave.approve'),false);assert.equal((await context(u.marketer)).capabilities.includes('social.tasks.assign'),false);
   assert.equal((await context(u.admin)).actor.role,'developer');assert.equal((await context(u.admin)).capabilities.includes('social.payroll.prepare'),false);assert.equal((await context(u.roleless)).capabilities.includes('social.posts.write'),true);
   assert.equal(c.permissions.find(p=>p.code==='orders.read').scope_options.join(','),'organization');
   assert.equal(c.is_owner,true);assert.equal(c.permissions.find(p=>p.code==='users.manage').owner_only,true);
  });
  for(const[name,preset]of [['finance','finance'],['head','department_head'],['head2','department_head'],['manager','manager'],['director','director'],['other','operator']])await assign(u[name],presets[preset].id);
  await t.test('generic Social and Settings reject malformed, expired, mismatched, banned and deleted live Auth sessions',async()=>{
   const invalidClaims=[{session_id:randomUUID()},{session_id:liveSessions.get(u.foreign)},{session_id:null},{session_id:'malformed'},{exp:0},{exp:null}];
   for(const claims of invalidClaims){const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,u.admin,liveSessions,claims);await c.query('set local role authenticated');await assert.rejects(()=>c.query('select public.employee_social_context()'),e=>e.code==='42501');}finally{await c.query('rollback');await c.end();}}
   try{
    await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[liveSessions.get(u.admin)]);await denied(()=>rpc(u.admin,'settings_role_context'));
    await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[liveSessions.get(u.admin)]);
    await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[u.admin]);await denied(()=>context(u.admin));
    await db.query('update auth.users set banned_until=null,deleted_at=now() where id=$1',[u.admin]);await denied(()=>rpc(u.admin,'settings_role_context'));
   }finally{await db.query('update auth.users set banned_until=null,deleted_at=null where id=$1',[u.admin]);await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[liveSessions.get(u.admin)]);}
   assert.equal((await context(u.admin)).is_owner,true);
  });
  await t.test('configured Owner remains the only protected administrator after unified presets',async()=>{
   for(const user of [u.otherAdmin,u.director]){
    const c=await context(user);assert.equal(c.is_owner,false);
    for(const code of ['users.manage','settings.manage','reports.manage']){assert.equal(c.capabilities.includes(code),false);assert.equal(Object.hasOwn(c.scopes,code),false);assert.equal(await rpc(user,'has_permission',[code]),false);}
    await denied(()=>rpc(user,'settings_role_context'));await denied(()=>rpc(user,'settings_save_role',[{name:'Forbidden',permission_codes:['social.posts.read'],scopes:{}}]));
    await denied(()=>rpc(user,'settings_update_employee',[{id:u.employee,first_name:'Forbidden'}]));await denied(()=>rpc(user,'assign_user_role',[u.employee,presets.finance.id]));
    await denied(()=>rpc(user,'create_custom_role',['Forbidden legacy','',['social.posts.read']]));
   }
   assert.equal((await context(u.director)).capabilities.includes('social.payroll.prepare'),true,'Director retains all business permissions');
   assert.equal(await rpc(u.admin,'is_settings_owner'),true);assert.equal(await rpc(u.admin,'has_permission',['users.manage']),true);
  });
  await t.test('old private Social membership does not grant authority',async()=>{
   await db.query("insert into momo_employee_private.memberships(user_id,organization_id,role_code,department_name,assigned_by) values($1,$2,'director','Sales',$3)",[u.marketer,org,u.admin]);
   assert.equal((await context(u.marketer)).capabilities.includes('social.payroll.prepare'),false);await denied(()=>rpc(u.admin,'employee_social_assign_role',[u.employee,'director','Sales']));
  });
  await t.test('checked capabilities authorize custom roles; missing read hides sections/directory',async()=>{
   const r=await role('Synthetic custom empty',[],{});await assign(u.custom,r.id);assert.deepEqual((await context(u.custom)).capabilities,[]);assert.equal((await context(u.custom)).members.length,1);assert.deepEqual(await list(u.custom,'post'),[]);await denied(()=>save(u.custom,'post',{title:'Denied',body:'Denied'}));
   const author=await role('Synthetic author',['social.posts.read','social.posts.write'],{'social.posts.read':'organization','social.posts.write':'own'});await assign(u.custom,author.id);
   post=await save(u.custom,'post',{title:'Synthetic custom grant',body:'Specific checkbox permits this'});assert.ok(post.id);assert.equal((await list(u.employee,'post')).length,1);
   await denied(()=>save(u.employee,'post',{id:post.id,version:post.version,title:'Other author'}));
  });
  await t.test('head and manager task scopes are specific; target head classification is not free-text position',async()=>{
   task=await save(u.head,'task',{title:'Scoped head task',assignee_id:u.employee});
   await denied(()=>save(u.head,'task',{title:'Other department',assignee_id:u.other}));await denied(()=>save(u.head,'task',{title:'Head target',assignee_id:u.head2}));
   assert.ok((await save(u.manager,'task',{title:'Head assignment',assignee_id:u.head2})).id);
   await db.query("update public.profiles set position='Албаны ахлах' where id=$1",[u.other]);await denied(()=>save(u.manager,'task',{title:'Position text is not authority',assignee_id:u.other}));
   task=await save(u.employee,'task',{id:task.id,version:task.version,status:'in_progress'});assert.equal(task.status,'in_progress');await denied(()=>save(u.employee,'task',{id:task.id,version:task.version,title:'Assignee field edit'}));
  });
  await t.test('payroll scopes remain per permission and published delivery stays private',async()=>{
   ownPay=await save(u.finance,'payroll',{user_id:u.employee,period:'2026-12',base_amount:1000,additions:200,deductions:50});otherPay=await save(u.finance,'payroll',{user_id:u.other,period:'2026-12',base_amount:500});
   const own=await role('Synthetic own payroll',['social.payroll.read','social.directory.read','social.posts.read'],{'social.payroll.read':'own','social.directory.read':'organization','social.posts.read':'organization'});await assign(u.employee,own.id);
   assert.deepEqual(await list(u.employee,'payroll'),[]);assert.equal((await context(u.employee)).scopes['social.payroll.read'],'own');
   ownPay=await save(u.finance,'payroll',{id:ownPay.id,version:ownPay.version,status:'published'});assert.equal((await list(u.employee,'payroll')).length,1);assert.equal((await list(u.employee,'payroll'))[0].net_amount,1150);assert.deepEqual(await list(u.admin,'payroll'),[]);
   const mixed=await role('Synthetic prep without broad read',['social.payroll.prepare','social.payroll.read'],{'social.payroll.prepare':'organization','social.payroll.read':'own'});await assign(u.custom,mixed.id);await denied(()=>save(u.custom,'payroll',{user_id:u.other,period:'2026-11',base_amount:1}));
   const publisher=await role('Synthetic publish only',['social.payroll.read','social.payroll.publish'],{'social.payroll.read':'organization','social.payroll.publish':'organization'});await assign(u.custom,publisher.id);assert.equal((await list(u.custom,'payroll')).length,2);await denied(()=>save(u.custom,'payroll',{id:otherPay.id,version:1,base_amount:900,status:'published'}));otherPay=await save(u.custom,'payroll',{id:otherPay.id,version:1,status:'published'});assert.equal(otherPay.status,'published');
   const targetContext=await context(u.custom);assert.equal(targetContext.members.length,1,'Action scope must not widen the directory');assert.ok(targetContext.targets.payroll.some(p=>p.id===u.other));assert.equal(targetContext.targets.tasks.length,0);
   assert.equal(targetContext.targets.payroll.some(p=>p.id===u.foreign||p.id===u.reviewer),false);
  });
  await t.test('multiple roles aggregate scope only for the same permission',async()=>{
   const first=await role('Synthetic multi own',['social.payroll.read','social.directory.read'],{'social.payroll.read':'own','social.directory.read':'organization'});
   const second=await role('Synthetic multi department',['social.payroll.read'],{'social.payroll.read':'department'});
   await assign(u.employee,first.id);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.employee,second.id]);
   const c=await context(u.employee);assert.equal(c.scopes['social.payroll.read'],'department');assert.equal(c.scopes['social.directory.read'],'organization');
   assert.equal((await list(u.employee,'payroll')).some(p=>p.id===otherPay.id),false,'Unrelated organization directory scope must not widen salary access');
  });
  await t.test('custom role editing rejects own grants via new/old RPC and direct role tables',async()=>{
   const ownerCustom=await role('Synthetic Owner assigned custom',['users.manage','settings.manage','social.posts.read'],{'users.manage':'organization','settings.manage':'organization','social.posts.read':'own'});
   await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.admin,ownerCustom.id]);
   try{
    assert.equal((await context(u.admin)).is_owner,true);assert.equal((await context(u.admin)).capabilities.includes('users.manage'),true);
    await denied(()=>rpc(u.admin,'settings_save_role',[{id:ownerCustom.id,name:ownerCustom.name,description:'',permission_codes:ownerCustom.permission_codes,scopes:ownerCustom.scopes}]));
    await denied(()=>rpc(u.admin,'update_custom_role',[ownerCustom.id,ownerCustom.name,'',['users.manage','settings.manage']]));
   }finally{await db.query('delete from public.user_roles where user_id=$1 and role_id=$2',[u.admin,ownerCustom.id]);}
   customRole=await role('Synthetic own manager',['users.manage','social.payroll.read','social.directory.read'],{'users.manage':'organization','social.payroll.read':'department','social.directory.read':'organization'});await assign(u.custom,customRole.id);
   await denied(()=>rpc(u.custom,'settings_save_role',[{id:customRole.id,name:customRole.name,description:'',permission_codes:['users.manage','social.payroll.prepare'],scopes:{'users.manage':'organization','social.payroll.prepare':'organization'}}]));
   await denied(()=>rpc(u.custom,'update_custom_role',[customRole.id,customRole.name,'',['users.manage','social.payroll.prepare']]));await denied(()=>rpc(u.custom,'assign_user_role',[u.custom,presets.director.id]));
   for(const table of ['roles','role_permissions','user_roles','role_permission_scopes'])await denied(()=>actor(u.custom,'delete from public.'+table+' where false'));
   await denied(()=>rpc(u.admin,'settings_save_role',[{id:presets.finance.id,name:'Alter locked',permission_codes:[],scopes:{}}]));
   await invalid(()=>role('Invalid legacy scope',['orders.read'],{'orders.read':'own'}));await invalid(()=>role('Invalid extra scope',['social.posts.read'],{'social.payroll.read':'organization'}));
   const clone=await role('Synthetic finance-classified no payroll',['social.posts.read'],{'social.posts.read':'own'},'finance');await assign(u.employee,clone.id);assert.equal((await context(u.employee)).capabilities.includes('social.payroll.prepare'),false);
  });
  await t.test('profile scope metadata cannot be self-edited even by users.manage; employee update is atomic',async()=>{
   await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.admin,department:'Other'}]));await denied(()=>actor(u.admin,"update public.profiles set department='Other' where id=$1",[u.admin]));
   await denied(()=>actor(u.admin,"update public.profiles set position='Director' where id=$1",[u.admin]));
   const before=(await db.query('select first_name,department from public.profiles where id=$1',[u.employee])).rows[0];
   await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.employee,first_name:'Must rollback',role_id:randomUUID()}]));assert.deepEqual((await db.query('select first_name,department from public.profiles where id=$1',[u.employee])).rows[0],before);
   const updated=await rpc(u.admin,'settings_update_employee',[{id:u.employee,first_name:'Updated synthetic',phone:'00000000',department:'Sales',role_id:presets.employee.id}]);assert.equal(updated.first_name,'Updated synthetic');assert.equal(updated.role_id,presets.employee.id);
  });
  await t.test('external reviewer marker is sealed in all client mutation routes',async()=>{
   await denied(()=>context(u.reviewer));assert.equal((await actor(u.reviewer,"select public.has_permission('social_inbox.read') allowed")).rows[0].allowed,true);
   await denied(()=>rpc(u.admin,'assign_user_role',[u.reviewer,presets.employee.id]));await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.reviewer,first_name:'Not staff'}]));
   await denied(()=>rpc(u.admin,'update_custom_role',[reviewerRole,'Employee marker lost','',['social.posts.read']]));assert.equal((await context(u.employee)).members.some(m=>m.id===u.reviewer),false);
  });
  await t.test('queued payroll update rereads unified public role grants after lock',async()=>{
   const draft=await save(u.finance,'payroll',{user_id:u.employee,period:'2026-10',base_amount:100});
   await db.query('begin');let pending;
   try{
    await db.query('select id from momo_employee_private.records where id=$1 for update',[draft.id]);
    pending=save(u.finance,'payroll',{id:draft.id,version:1,base_amount:900}).then(value=>({value}),error=>({error}));
    let queued=false;for(let i=0;i<40;i++){await db.query('select pg_stat_clear_snapshot()');if((await db.query("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and query like '%employee_social_save%' and pid<>pg_backend_pid()")).rows[0].n){queued=true;break;}await new Promise(r=>setTimeout(r,25));}
    assert.equal(queued,true);await assign(u.finance,presets.operator.id);await db.query('commit');assert.equal((await pending).error?.code,'42501');
    assert.equal((await db.query("select data->>'base_amount' n from momo_employee_private.records where id=$1",[draft.id])).rows[0].n,'100');
   }catch(e){await db.query('rollback');await pending;throw e;}finally{await assign(u.finance,presets.finance.id);}
  });
  await t.test('queued employee edit rechecks caller active status after profile row lock',async()=>{
   const before=(await db.query('select first_name from public.profiles where id=$1',[u.employee])).rows[0].first_name;
   await db.query('begin');let pending;
   try{
    await db.query('select id from public.profiles where id=$1 for update',[u.employee]);
    pending=rpc(u.admin,'settings_update_employee',[{id:u.employee,first_name:'Must not persist'}]).then(value=>({value}),error=>({error}));
    let queued=false;for(let i=0;i<40;i++){await db.query('select pg_stat_clear_snapshot()');if((await db.query("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and query like '%settings_update_employee%' and pid<>pg_backend_pid()")).rows[0].n){queued=true;break;}await new Promise(r=>setTimeout(r,25));}
    assert.equal(queued,true);await db.query("update public.profiles set status='disabled' where id=$1",[u.admin]);await db.query('commit');assert.equal((await pending).error?.code,'42501');
    assert.equal((await db.query('select first_name from public.profiles where id=$1',[u.employee])).rows[0].first_name,before);
   }catch(e){await db.query('rollback');await pending;throw e;}finally{await db.query("update public.profiles set status='active' where id=$1",[u.admin]);}
  });
  await t.test('last active Director cannot be disabled through atomic employee editor',async()=>{
   await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.director,status:'disabled'}]));
   await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.director,status:'disabled',role_id:presets.director.id}]));
   await denied(()=>actor(u.admin,"update public.profiles set status='disabled' where id=$1",[u.director]));
   assert.equal((await db.query('select status from public.profiles where id=$1',[u.director])).rows[0].status,'active');
  });
  await t.test('historical content and payslips remain scoped after subject deactivation',async()=>{
   await db.query("update public.profiles set status='disabled' where id=$1",[u.other]);assert.equal((await list(u.finance,'payroll')).some(p=>p.id===otherPay.id),true);const archived=(await list(u.finance,'payroll')).find(p=>p.id===otherPay.id);assert.ok(archived.subject_name);assert.equal(archived.subject_department,'Other');
   await denied(()=>context(u.other));assert.equal((await context(u.finance)).members.some(m=>m.id===u.other),false);
  });
  await t.test('anonymous/foreign actors and direct table writes remain denied',async()=>{
   await denied(()=>rpc(null,'settings_role_context',[],'anon'));const foreignContext=await rpc(u.foreign,'settings_role_context');assert.equal(foreignContext.roles.some(r=>r.id===presets.finance.id),false);await denied(()=>rpc(u.admin,'settings_update_employee',[{id:u.foreign,first_name:'Foreign'}]));assert.deepEqual(await list(u.foreign,'payroll'),[]);
   assert.equal((await db.query("select relrowsecurity enabled from pg_class where oid='public.role_permission_scopes'::regclass")).rows[0].enabled,true);
   for(const name of ['settings_role_context()','settings_save_role(jsonb)','settings_update_employee(jsonb)','create_custom_role(text,text,text[])','update_custom_role(uuid,text,text,text[])','assign_user_role(uuid,uuid)'])assert.equal((await db.query("select has_function_privilege('anon',$1,'execute') allowed",['public.'+name])).rows[0].allowed,false);
  });
 }finally{await db?.end();await cluster?.stop();}
});
