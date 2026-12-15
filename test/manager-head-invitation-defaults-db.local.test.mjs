// Future appointment defaults only: synthetic local PG17; no hosted settings or identities.
import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';
import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN,migration='20261215064038_manager_head_invitation_defaults.sql',hierarchy='20261214081728_department_permission_delegation.sql';
const signatures=['public.assign_user_role(uuid,uuid)','momo_employee_private.settings_update_employee(jsonb)',
 'public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)'];
const definitions=async db=>(await db.query(`select s signature,pg_get_functiondef(p.oid) definition,p.proacl::text acl,p.proowner::regrole::text owner from unnest($1::text[]) s join pg_proc p on p.oid=s::regprocedure order by s`,[signatures])).rows;
const snapshot=async db=>{const out={};for(const table of['public.roles','public.role_permissions','public.role_permission_scopes','public.user_roles','public.profiles','momo_employee_private.delegation_configs','momo_employee_private.audit'])out[table]=(await db.query('select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),\'[]\'::jsonb) rows from '+table+' r')).rows[0].rows;return out;};
test('future trusted Manager and Head appointments seed only live bounded defaults and preserve revocations',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,roles,originalFunctions,initial,managerConfig;
 const org=randomUUID(),foreignOrg=randomUUID(),sessions=new Map();
 const u=Object.fromEntries(['owner','manager','head','oldManager','explicitManager','revokedHead','combined','ordinary','fake','outside','otherDepartment','expiredTarget','foreign'].map(k=>[k,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:15000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const cfg=id=>db.query('select * from momo_employee_private.delegation_configs where principal_id=$1',[id]).then(r=>r.rows[0]);
 const configure=(user,target,codes,departments=['Sales'],employees=[])=>rpc(user,'settings_save_delegation',[{principal_id:target,allowed_codes:codes,departments,employee_ids:employees}]);
 const invite=async(by,role,department='Sales')=>{const id=randomUUID(),email='synthetic-'+id+'@example.invalid';
  await rpc(by,'authorize_employee_invitation',[role,department]);await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)',[id,email]);
  await rpc(null,'provision_delegated_invited_user',[id,by,org,role,'SYNTHETIC','Future invite',email,'00000000',department,'SYNTHETIC',null,true,sessions.get(by)],'service_role');await createEmployeeAuthSession(db,id,sessions);return id;};
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']),files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  const apply=async f=>db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  for(const f of files.filter(f=>f<hierarchy))await apply(f);
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC future appointments',randomUUID()]);
  for(const[k,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreign'?foreignOrg:org}]);await db.query('update public.profiles set department=$2 where id=$1',[id,['combined','otherDepartment'].includes(k)?'Other':'Sales']);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const catalog=(await db.query('select * from public.roles where organization_id=$1',[org])).rows;roles={admin:catalog.find(r=>r.name==='Admin').id,manager:catalog.find(r=>r.preset_key==='manager').id,head:catalog.find(r=>r.preset_key==='department_head').id,employee:catalog.find(r=>r.preset_key==='employee').id};
  for(const[k,id]of Object.entries(u)){if(k==='foreign')continue;const role=k==='owner'?roles.admin:['oldManager','explicitManager'].includes(k)?roles.manager:k==='revokedHead'?roles.head:roles.employee;await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[id,role]);}
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreign,foreignOrg]);await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreign]);
  for(const f of files.filter(f=>f>=hierarchy))await apply(f);
  // Explicit synthetic parent scopes permit the full preset appointment. A
  // real narrower supervisor is still rejected by the unchanged role guards.
  await db.query("update public.role_permission_scopes set scope='organization' where role_id=$1 and permission_code<>'social.attendance.clock'",[roles.admin]);
  const base=(await db.query('select momo_employee_private.base_codes() codes')).rows[0].codes;
  await configure(u.owner,u.explicitManager,base);await configure(u.owner,u.revokedHead,[]);
  initial=await snapshot(db);originalFunctions=await definitions(db);const sql=await readFile(join(dir,migration),'utf8');
  await t.test('installation preserves all existing profiles roles grants and explicit or absent configs',async()=>{
   await db.query('begin');await db.query("create or replace function public.assign_user_role(target_user_id uuid,target_role_id uuid) returns void language sql security invoker set search_path='' as $$select momo_employee_private.settings_assign_role(target_user_id,target_role_id) /* SYNTHETIC stale wrapper */$$");
   await assert.rejects(()=>db.query(sql),e=>e.message.startsWith('Exact appointment predecessor requires review:'));await db.query('rollback');assert.deepEqual(await definitions(db),originalFunctions);assert.deepEqual(await snapshot(db),initial);
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual(await snapshot(db),initial);assert.deepEqual(await definitions(db),originalFunctions);
   await db.query('begin');await db.query(sql);await db.query('commit');assert.deepEqual(await snapshot(db),initial);assert.equal(await cfg(u.oldManager),undefined);assert.equal(await cfg(u.manager),undefined);
   for(const f of await definitions(db)){const old=originalFunctions.find(x=>x.signature===f.signature);assert.equal(f.acl,old.acl);assert.equal(f.owner,old.owner);}
  });
  await t.test('future Manager to Head to Employee follows the live preset ceiling and empty own team',async()=>{
   await rpc(u.owner,'assign_user_role',[u.manager,roles.manager]);managerConfig=await cfg(u.manager);assert.equal(managerConfig.configured_by,u.owner);assert.deepEqual(managerConfig.departments,['Sales']);assert.deepEqual(managerConfig.employee_ids,[]);
   assert.ok(managerConfig.allowed_codes.includes('users.invite'));assert.ok(managerConfig.allowed_codes.includes('roles.create'));assert.ok(managerConfig.allowed_codes.includes('social.tasks.assign'));
   for(const code of['settings.system_manage','users.manage','settings.manage','reports.manage','social.technical.manage'])assert.equal(managerConfig.allowed_codes.includes(code),false);
   await rpc(u.manager,'assign_user_role',[u.head,roles.head]);const headConfig=await cfg(u.head);assert.equal(headConfig.configured_by,u.manager);assert.deepEqual(headConfig.departments,['Sales']);assert.deepEqual(headConfig.employee_ids,[]);
   const context=await rpc(u.head,'settings_role_context');assert.equal(context.can_invite,true);assert.ok(context.invitation_role_ids.includes(roles.employee));assert.deepEqual(context.scope.departments,['Sales']);
   const newEmployee=await invite(u.head,roles.employee);assert.deepEqual((await cfg(u.head)).employee_ids,[newEmployee]);assert.equal((await db.query('select role_id from public.user_roles where user_id=$1',[newEmployee])).rows[0].role_id,roles.employee);assert.equal(await cfg(newEmployee),undefined);
   await denied(()=>rpc(newEmployee,'authorize_employee_invitation',[roles.employee,'Sales']));await denied(()=>rpc(u.head,'authorize_employee_invitation',[roles.employee,'Other']));await denied(()=>rpc(u.manager,'authorize_employee_invitation',[roles.employee,'Other']));
   await denied(()=>rpc(u.head,'assign_user_role',[u.outside,roles.employee]));await denied(()=>rpc(u.manager,'assign_user_role',[u.otherDepartment,roles.head]));
   const log=(await db.query("select details from momo_employee_private.audit where action='invitation_defaults_seeded' and record_id=$1",[u.head])).rows[0].details;assert.equal(log.configured_by,u.manager);assert.equal(log.preset,'department_head');assert.deepEqual(log.employee_ids,[]);assert.equal(log.automatic,true);
  });
  await t.test('invited trusted Head receives defaults and combined profile edit uses final department',async()=>{
   const invitedHead=await invite(u.manager,roles.head);const config=await cfg(invitedHead);assert.equal(config.configured_by,u.manager);assert.deepEqual(config.departments,['Sales']);assert.deepEqual(config.employee_ids,[]);await rpc(invitedHead,'authorize_employee_invitation',[roles.employee,'Sales']);
   await rpc(u.owner,'settings_update_employee',[{id:u.combined,role_id:roles.manager,department:'Sales'}]);assert.deepEqual((await cfg(u.combined)).departments,['Sales']);assert.equal((await db.query('select department from public.profiles where id=$1',[u.combined])).rows[0].department,'Sales');
   await rpc(u.owner,'assign_user_role',[u.ordinary,roles.employee]);assert.equal(await cfg(u.ordinary),undefined);
   const fake=await rpc(u.owner,'settings_save_role',[{name:'SYNTHETIC Manager label only',description:'SYNTHETIC',role_type:'manager',hierarchy_level:2,scope_department:'Sales',permission_codes:['settings.read','users.invite','social.tasks.read'],scopes:{'social.tasks.read':'own'}}]);
   await rpc(u.owner,'assign_user_role',[u.fake,fake.id]);assert.equal(await cfg(u.fake),undefined);await denied(()=>rpc(u.fake,'authorize_employee_invitation',[roles.employee,'Sales']));
  });
  await t.test('explicit basic or empty revocations survive reappointment and department edits without rescoping',async()=>{
   const basic=await cfg(u.explicitManager),empty=await cfg(u.revokedHead);
   await rpc(u.owner,'assign_user_role',[u.explicitManager,roles.manager]);await rpc(u.owner,'assign_user_role',[u.revokedHead,roles.head]);assert.deepEqual(await cfg(u.explicitManager),basic);assert.deepEqual(await cfg(u.revokedHead),empty);
   await rpc(u.owner,'assign_user_role',[u.revokedHead,roles.employee]);await rpc(u.owner,'assign_user_role',[u.revokedHead,roles.head]);assert.deepEqual(await cfg(u.revokedHead),empty);await denied(()=>rpc(u.revokedHead,'authorize_employee_invitation',[roles.employee,'Sales']));
   await rpc(u.owner,'settings_update_employee',[{id:u.explicitManager,department:'Other',role_id:roles.manager}]);assert.deepEqual(await cfg(u.explicitManager),basic);await denied(()=>rpc(u.explicitManager,'authorize_employee_invitation',[roles.employee,'Other']));
  });
  await t.test('upstream revocation demotion expiry and foreign calls cannot create or revive defaults',async()=>{
   const headBefore=await cfg(u.head);await configure(u.owner,u.manager,[]);await denied(()=>rpc(u.head,'authorize_employee_invitation',[roles.employee,'Sales']));assert.deepEqual(await cfg(u.head),headBefore);
   await rpc(u.owner,'assign_user_role',[u.manager,roles.employee]);await rpc(u.owner,'assign_user_role',[u.manager,roles.manager]);assert.deepEqual((await cfg(u.manager)).allowed_codes,[]);await denied(()=>rpc(u.manager,'authorize_employee_invitation',[roles.employee,'Sales']));
   await configure(u.owner,u.manager,managerConfig.allowed_codes);await rpc(u.head,'authorize_employee_invitation',[roles.employee,'Sales']);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.owner)]);await denied(()=>rpc(u.owner,'assign_user_role',[u.expiredTarget,roles.manager]));assert.equal(await cfg(u.expiredTarget),undefined);
   await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.owner)]);await denied(()=>rpc(u.foreign,'assign_user_role',[u.expiredTarget,roles.manager]));await denied(()=>rpc(null,'assign_user_role',[u.expiredTarget,roles.manager],'anon'));
   await denied(()=>actor(u.manager,'select momo_employee_private.seed_appointment_invitation_defaults($1,$2,$3)',[u.manager,u.expiredTarget,roles.head]));
   await denied(()=>actor(u.manager,'select * from momo_employee_private.appointment_invitation_baselines'));
   const role=(await db.query('select role_id from public.user_roles where user_id=$1',[u.expiredTarget])).rows[0].role_id;assert.equal(role,roles.employee);
  });
  await t.test('code rollback restores exact three predecessors and retains defaults appointments and audit',async()=>{
   const before=await snapshot(db);await db.query('begin');await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));await db.query('commit');assert.deepEqual(await snapshot(db),before);assert.deepEqual(await definitions(db),originalFunctions);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
