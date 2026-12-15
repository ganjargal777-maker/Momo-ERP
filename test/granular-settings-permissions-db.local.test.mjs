// Isolated synthetic PostgreSQL; no hosted identities, mail, Meta or business writes.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';
import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261214121159_granular_settings_permissions.sql',hierarchy='20261214081728_department_permission_delegation.sql';
const granular=['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete'];
test('granular Settings grants persist without exposing system/integration or crossing hierarchy scope',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),org=randomUUID(),foreignOrg=randomUUID();
 const u=Object.fromEntries(['owner','secondAdmin','director','manager','head','employee','outsideTeam','otherEmployee','menuOnly','userViewer','systemOnly','foreignOwner'].map(key=>[key,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const result=await c.query(statement,args);await c.query('commit');return result;}catch(error){await c.query('rollback');throw error;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const denied=fn=>assert.rejects(fn,error=>error.code==='42501');
 const save=(user,name,codes,extra={})=>rpc(user,'settings_save_role',[{name,description:'Synthetic Settings regression',permission_codes:codes,scopes:{},...extra}]);
 const cfg=(user,target,codes,employees=[])=>rpc(user,'settings_save_delegation',[{principal_id:target,allowed_codes:codes,departments:['Sales'],employee_ids:employees}]);
 const links=()=>db.query('select * from public.user_roles order by user_id,role_id').then(r=>r.rows);
 const grants=()=>db.query('select * from public.role_permissions order by role_id,permission_code').then(r=>r.rows);
 const roles=()=>db.query('select * from public.roles order by id').then(r=>r.rows);
 const definition=signature=>db.query('select pg_get_functiondef($1::regprocedure) value',[signature]).then(r=>r.rows[0].value);
 let adminRole,directorRole,managerRole,headRole,employeeRole,candidate,sql,beforeRoles,beforeLinks,beforeGrants,beforeDefinitions,headStaffRole;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  for(const id of [org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Settings regression',randomUUID()]);
  for(const[key,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,key+'@example.invalid',{organization_id:key==='foreignOwner'?foreignOrg:org}]);await db.query('update public.profiles set department=$2,first_name=$3 where id=$1',[id,key==='otherEmployee'?'Other':'Sales','SYNTHETIC '+key]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of [org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const catalog=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows;
  adminRole=catalog.find(r=>r.name==='Admin').id;directorRole=catalog.find(r=>r.preset_key==='director').id;managerRole=catalog.find(r=>r.preset_key==='manager').id;headRole=catalog.find(r=>r.preset_key==='department_head').id;employeeRole=catalog.find(r=>r.preset_key==='employee').id;
  for(const[user,role]of[[u.owner,adminRole],[u.secondAdmin,adminRole],[u.director,directorRole],[u.manager,managerRole],[u.head,headRole],...[u.employee,u.outsideTeam,u.otherEmployee,u.menuOnly,u.userViewer,u.systemOnly].map(user=>[user,employeeRole])])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreignOwner,foreignOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreignOwner]);
  for(const role of[managerRole,headRole])for(const code of['leads.read','leads.create'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2) on conflict do nothing',[role,code]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  candidate=await save(u.owner,'SYNTHETIC original menu candidate',['leads.read']);
  await t.test('reproduces protected Settings checkbox error before the new contract',async()=>{
   await denied(()=>save(u.owner,candidate.name,['leads.read','settings.manage'],{id:candidate.id}));
  });
  beforeRoles=await roles();beforeLinks=await links();beforeGrants=await grants();
  const signatures=['momo_employee_private.can_manage_role(uuid,uuid)','momo_employee_private.grantable_codes(uuid,uuid[])','momo_employee_private.settings_access_context()','momo_employee_private.settings_context()','momo_employee_private.role_info(uuid)','momo_employee_private.settings_save_role(jsonb)','momo_employee_private.settings_role_action(jsonb)','momo_employee_private.settings_assign_role(uuid,uuid)','momo_employee_private.settings_update_employee(jsonb)','momo_employee_private.settings_save_delegation(jsonb)','momo_employee_private.settings_role_history()','public.authorize_employee_invitation(uuid,text)','public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)'];
  beforeDefinitions=new Map(await Promise.all(signatures.map(async s=>[s,await definition(s)])));
  const protectedDefinition=await definition('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)');
  sql=await readFile(join(dir,migration),'utf8');
  await t.test('transactional compatibility backfill retains all original role/assignment/grant data',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');
   assert.deepEqual(await roles(),beforeRoles);assert.deepEqual(await links(),beforeLinks);assert.deepEqual(await grants(),beforeGrants);
   await db.query(sql);assert.deepEqual(await roles(),beforeRoles);assert.deepEqual(await links(),beforeLinks);
   const current=await grants();for(const row of beforeGrants)assert.ok(current.some(r=>r.role_id===row.role_id&&r.permission_code===row.permission_code&&r.created_at.toISOString()===row.created_at.toISOString()));
   const seeded=(await db.query('select role_id,permission_code,created_at from momo_employee_private.granular_settings_seeded_grants')).rows;
   assert.equal(current.length,beforeGrants.length+seeded.length);assert.equal((await db.query('select count(*)::int n from momo_employee_private.granular_settings_baselines')).rows[0].n,13);
   for(const table of['granular_settings_baselines','granular_settings_seeded_grants','granular_settings_catalog']){const row=(await db.query("select relrowsecurity rls,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') api,has_table_privilege('service_role',oid,'SELECT') service from pg_class where oid=$1::regclass",['momo_employee_private.'+table])).rows[0];assert.deepEqual(row,{rls:true,api:false,service:false});}
   assert.equal(await definition('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)'),protectedDefinition);
   // Rollback before any live-use edits restores the exact old grant fingerprint.
   await db.query('begin');await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));assert.deepEqual(await grants(),beforeGrants);for(const[s,body]of beforeDefinitions)assert.equal(await definition(s),body);await db.query('rollback');
  });
  await t.test('Admin saves each Settings capability independently and fresh sessions reread it',async()=>{
   for(const code of [...granular,'settings.system_manage']){
    const codes=code==='settings.read'?['settings.read']:['settings.read',code];
    candidate=await save(u.owner,candidate.name,codes,{id:candidate.id,expected_updated_at:candidate.updated_at});
    assert.deepEqual([...candidate.permission_codes].sort(),[...new Set(codes)].sort());
    const fresh=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===candidate.id);assert.deepEqual(fresh.permission_codes,candidate.permission_codes);
   }
   await denied(()=>save(u.owner,'Legacy system permission still protected',['settings.manage']));
   await denied(()=>save(u.director,'Director must not delegate system management',['settings.read','settings.system_manage']));
   const core=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole);await denied(()=>save(u.director,core.name,core.permission_codes,{id:core.id,hierarchy_level:4,scopes:core.scopes}));
   assert.equal((await rpc(u.director,'settings_role_context')).roles.find(r=>r.id===adminRole).can_edit,false);
   const privileged=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===candidate.id);await denied(()=>save(u.director,privileged.name,[],{id:privileged.id}));
  });
  await t.test('menu-only and read-only grants never inherit mutations from role hierarchy',async()=>{
   const menu=await save(u.owner,'SYNTHETIC menu only',['settings.read'],{hierarchy_level:2});await rpc(u.owner,'assign_user_role',[u.menuOnly,menu.id]);
   const context=await rpc(u.menuOnly,'settings_role_context');assert.equal(context.can_view_settings,true);assert.equal(context.can_manage,false);assert.equal(context.can_view_users,false);assert.deepEqual(context.employees,[]);assert.deepEqual(context.roles,[]);assert.deepEqual(context.delegation_configs,[]);
   for(const name of['can_invite','can_assign_roles','can_create_roles','can_edit_roles','can_delete_roles','can_manage_system'])assert.equal(context[name],false,name);
   await denied(()=>save(u.menuOnly,'Must not create',[]));await denied(()=>rpc(u.menuOnly,'assign_user_role',[u.employee,employeeRole]));
   const viewer=await save(u.owner,'SYNTHETIC user viewer',['settings.read','users.read'],{hierarchy_level:2});await rpc(u.owner,'assign_user_role',[u.userViewer,viewer.id]);
   const vc=await rpc(u.userViewer,'settings_role_context');assert.equal(vc.can_view_users,true);assert.equal(vc.can_assign_roles,false);assert.ok(vc.employees.every(e=>!e.management.can_edit&&!e.management.can_assign_role));await denied(()=>rpc(u.userViewer,'settings_update_employee',[{id:u.employee,first_name:'Forbidden'}]));
  });
  await t.test('Manager and Head keep only scoped delegation with independent operations and live revocation',async()=>{
   const allowed=[...granular,'leads.read','leads.create'];await cfg(u.owner,u.manager,allowed);await cfg(u.manager,u.head,allowed,[u.employee]);
   headStaffRole=await save(u.head,'SYNTHETIC scoped staff',['leads.read'],{scope_department:'Sales'});await rpc(u.head,'assign_user_role',[u.employee,headStaffRole.id]);
   for(const target of[u.outsideTeam,u.otherEmployee,u.foreignOwner,u.head,u.manager])await denied(()=>rpc(u.head,'assign_user_role',[target,headStaffRole.id]));
   await denied(()=>save(u.head,'Forbidden higher',[],{hierarchy_level:1,scope_department:'Sales'}));await denied(()=>save(u.head,'Forbidden system',['settings.system_manage'],{scope_department:'Sales'}));
   // Removing only the create grant immediately denies create while assign stays.
   const h=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===headRole);const codes=h.permission_codes.filter(c=>c!=='roles.create');await save(u.owner,h.name,codes,{id:h.id,hierarchy_level:1,scopes:Object.fromEntries(Object.entries(h.scopes).filter(([c])=>codes.includes(c)))});
   assert.equal((await rpc(u.head,'settings_access_context')).can_create_roles,false);assert.equal((await rpc(u.head,'settings_access_context')).can_assign_roles,true);
   await denied(()=>save(u.head,'Revoked create',['leads.read'],{scope_department:'Sales'}));await rpc(u.head,'assign_user_role',[u.employee,headStaffRole.id]);
   const restored={...h,permission_codes:h.permission_codes};await save(u.owner,h.name,restored.permission_codes,{id:h.id,hierarchy_level:1,scopes:h.scopes});
  });
  await t.test('role create edit active and delete actions stay independent without user-directory access',async()=>{
   const mode=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.name==='SYNTHETIC menu only');
   const setMode=async codes=>save(u.owner,mode.name,codes,{id:mode.id,hierarchy_level:2});
   await setMode(['settings.read','roles.create','leads.read']);await cfg(u.owner,u.menuOnly,['leads.read','roles.create','roles.update','roles.delete']);
   let c=await rpc(u.menuOnly,'settings_role_context');assert.deepEqual(c.scope.departments,['Sales']);assert.deepEqual(c.employees,[]);assert.deepEqual(c.scope.employee_ids,[]);assert.deepEqual(c.delegation_configs,[]);
   let work=await save(u.menuOnly,'SYNTHETIC action-separated',['leads.read'],{scope_department:'Sales'}),empty=await save(u.menuOnly,'SYNTHETIC empty deletion',['leads.read'],{scope_department:'Sales'});
   await denied(()=>rpc(u.menuOnly,'settings_role_action',[{action:'set_active',source_id:work.id,active:false,confirmed:true}]));await denied(()=>rpc(u.menuOnly,'settings_role_action',[{action:'delete',source_id:work.id,confirmed:true}]));
   await setMode(['settings.read','roles.update','leads.read']);work=await save(u.menuOnly,'SYNTHETIC edited by update only',['leads.read'],{id:work.id,scope_department:'Sales'});
   await rpc(u.menuOnly,'settings_role_action',[{action:'set_active',source_id:work.id,active:false,confirmed:true}]);await rpc(u.menuOnly,'settings_role_action',[{action:'set_active',source_id:work.id,active:true,confirmed:true}]);
   await denied(()=>rpc(u.menuOnly,'settings_role_action',[{action:'copy',source_id:work.id}]));
   await setMode(['settings.read','roles.delete','leads.read']);await rpc(u.owner,'assign_user_role',[u.outsideTeam,work.id]);
   await denied(()=>rpc(u.menuOnly,'settings_role_action',[{action:'delete',source_id:work.id,target_id:empty.id,confirmed:true}]));
   await rpc(u.menuOnly,'settings_role_action',[{action:'delete',source_id:empty.id,confirmed:true}]);
   const core=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole);await denied(()=>rpc(u.owner,'settings_role_action',[{action:'delete',source_id:adminRole,confirmed:true}]));
   await denied(()=>save(u.owner,core.name,core.permission_codes.filter(c=>c!=='settings.manage'),{id:core.id,hierarchy_level:4,scopes:Object.fromEntries(Object.entries(core.scopes).filter(([c])=>c!=='settings.manage'))}));
  });
  await t.test('invitation precheck and service postcheck require invite independently of assignment',async()=>{
   const hr=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===headRole),codes=hr.permission_codes.filter(c=>c!=='users.assign_role');
   await save(u.owner,hr.name,codes,{id:hr.id,hierarchy_level:1,scopes:Object.fromEntries(Object.entries(hr.scopes).filter(([c])=>codes.includes(c)))});
   const proof=await rpc(u.head,'authorize_employee_invitation',[headStaffRole.id,'Sales']);assert.equal(proof.authorized,true);await denied(()=>rpc(u.head,'assign_user_role',[u.employee,headStaffRole.id]));
   const invited=randomUUID(),email=invited+'@example.invalid';await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)',[invited,email]);
   const args=[invited,u.head,org,headStaffRole.id,'Synthetic','Invite',email,'00000000','Sales','Synthetic',null,true,proof.session_id];
   const withoutInvite=codes.filter(c=>c!=='users.invite');await save(u.owner,hr.name,withoutInvite,{id:hr.id,hierarchy_level:1,scopes:Object.fromEntries(Object.entries(hr.scopes).filter(([c])=>withoutInvite.includes(c)))});
   await denied(()=>rpc(u.head,'authorize_employee_invitation',[headStaffRole.id,'Sales']));await denied(()=>rpc(null,'provision_delegated_invited_user',args,'service_role'));
   assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1',[invited])).rows[0].n,0);
   await save(u.owner,hr.name,hr.permission_codes,{id:hr.id,hierarchy_level:1,scopes:hr.scopes});
  });
  await t.test('system setting is name-only, audited, session-bound and never legacy system authority',async()=>{
   const r=await save(u.owner,'SYNTHETIC name management',['settings.read','settings.system_manage']);await rpc(u.owner,'assign_user_role',[u.systemOnly,r.id]);
   assert.equal((await rpc(u.systemOnly,'settings_role_context')).system_profile.name,'SYNTHETIC Settings regression');
   assert.deepEqual(await rpc(u.systemOnly,'settings_update_system_profile',[{name:'SYNTHETIC changed display'}]),{name:'SYNTHETIC changed display'});
   assert.equal((await rpc(u.systemOnly,'settings_role_context')).system_profile.name,'SYNTHETIC changed display');
   assert.equal(await rpc(u.systemOnly,'has_permission',['settings.manage']),false);assert.equal(await rpc(u.systemOnly,'has_permission',['users.manage']),false);
   await assert.rejects(()=>rpc(u.systemOnly,'settings_update_system_profile',[{name:'SYNTHETIC',slug:'forbidden'}]),e=>e.code==='22023');
   await denied(()=>actor(u.systemOnly,"update public.organizations set slug='forbidden' where id=$1",[org]));
   await denied(()=>rpc(u.menuOnly,'settings_update_system_profile',[{name:'Forbidden'}]));
   assert.equal((await db.query("select count(*)::int n from momo_employee_private.audit where actor_id=$1 and action='system_profile_updated'",[u.systemOnly])).rows[0].n,1);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.systemOnly)]);await denied(()=>rpc(u.systemOnly,'settings_update_system_profile',[{name:'Expired'}]));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.systemOnly)]);
   await denied(()=>rpc(null,'settings_update_system_profile',[{name:'Anon'}],'anon'));
  });
  await t.test('rollback preserves subsequent grants, role assignments and audit while restoring exact code',async()=>{
   const retainedLinks=await links(),retainedAudit=(await db.query('select * from momo_employee_private.audit order by id')).rows;
   const editedHead=(await grants()).filter(r=>r.role_id===headRole);await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   for(const[s,body]of beforeDefinitions)assert.equal(await definition(s),body);
   assert.deepEqual(await links(),retainedLinks);assert.deepEqual((await db.query('select * from momo_employee_private.audit order by id')).rows,retainedAudit);
   assert.deepEqual((await grants()).filter(r=>r.role_id===headRole),editedHead);
   assert.equal(await definition('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)'),protectedDefinition);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
