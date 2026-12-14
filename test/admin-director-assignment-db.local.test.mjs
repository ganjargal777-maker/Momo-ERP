// One isolated synthetic regression: no hosted users, email or production writes.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID,createHash}from'node:crypto';
import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261214112506_admin_director_assignment_override.sql',hierarchy='20261214081728_department_permission_delegation.sql';
test('core Admin can persist a sole Director role reassignment without weakening other guards',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),org=randomUUID(),foreignOrg=randomUUID();
 const u=Object.fromEntries(['owner','secondAdmin','director','peerDirector','manager','head','employee','foreignOwner'].map(key=>[key,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const result=await c.query(statement,args);await c.query('commit');return result;}catch(error){await c.query('rollback');throw error;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const denied=fn=>assert.rejects(fn,error=>error.code==='42501');
 const assignments=()=>db.query('select * from public.user_roles order by user_id,role_id').then(r=>r.rows);
 const roles=()=>db.query('select * from public.roles order by id').then(r=>r.rows);
 let adminRole,directorRole,managerRole,headRole,employeeRole,originalDefinition;
 const resetDirector=async()=>{await db.query('begin');try{await db.query('delete from public.user_roles where user_id=$1',[u.director]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.director,directorRole]);await db.query('commit');}catch(error){await db.query('rollback');throw error;}};
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  for(const id of [org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Admin regression',randomUUID()]);
  for(const[key,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,key+'@example.invalid',{organization_id:key==='foreignOwner'?foreignOrg:org}]);await db.query("update public.profiles set department='Sales',first_name=$2 where id=$1",[id,'SYNTHETIC '+key]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of [org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const catalog=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows;
  adminRole=catalog.find(r=>r.name==='Admin').id;directorRole=catalog.find(r=>r.preset_key==='director').id;managerRole=catalog.find(r=>r.preset_key==='manager').id;headRole=catalog.find(r=>r.preset_key==='department_head').id;employeeRole=catalog.find(r=>r.preset_key==='employee').id;
  for(const[user,role]of[[u.owner,adminRole],[u.secondAdmin,adminRole],[u.director,directorRole],[u.manager,managerRole],[u.head,headRole],[u.employee,employeeRole],[u.peerDirector,employeeRole]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreignOwner,foreignOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreignOwner]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  const peer=await rpc(u.owner,'settings_save_role',[{name:'SYNTHETIC peer Director',description:'Regression only',permission_codes:['leads.read'],scopes:{},hierarchy_level:3}]);
  await rpc(u.owner,'assign_user_role',[u.peerDirector,peer.id]);
  originalDefinition=(await db.query("select pg_get_functiondef('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)'::regprocedure) definition")).rows[0].definition;
  assert.equal(createHash('md5').update(originalDefinition.replace(/\r\n/gu,'\n')).digest('hex'),'c847b1c405fc972dcc60ed5192eda973','fixture predecessor (normalized checkout line endings) must match the read-only production function capture');
  await t.test('reproduces the server/UI mismatch before the migration',async()=>{
   const context=await rpc(u.owner,'settings_role_context'),target=context.employees.find(p=>p.id===u.director);
   assert.equal(target.management.can_assign_role,true);assert.equal(target.management.allowed_role_ids.includes(employeeRole),true);
   await assert.rejects(()=>rpc(u.owner,'assign_user_role',[u.director,employeeRole]),error=>error.code==='42501'&&/Cannot remove last director/u.test(error.message));
  });
  await t.test('install is transactional, metadata-only and keeps its exact private rollback',async()=>{
   const beforeRoles=await roles(),beforeLinks=await assignments(),sql=await readFile(join(dir,migration),'utf8');
   await db.query('begin');await db.query(sql);await db.query('rollback');
   assert.deepEqual(await roles(),beforeRoles);assert.deepEqual(await assignments(),beforeLinks);
   await db.query(sql);assert.deepEqual(await roles(),beforeRoles);assert.deepEqual(await assignments(),beforeLinks);
   const baseline=(await db.query('select definition from momo_employee_private.admin_director_assignment_baseline')).rows;
   assert.equal(baseline.length,1);assert.equal(baseline[0].definition,originalDefinition);
   const protection=(await db.query("select c.relrowsecurity as rls,has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') as authenticated,has_table_privilege('anon',c.oid,'SELECT') as anon,has_table_privilege('service_role',c.oid,'SELECT') as service from pg_class c where c.oid='momo_employee_private.admin_director_assignment_baseline'::regclass")).rows[0];
   assert.deepEqual(protection,{rls:true,authenticated:false,anon:false,service:false});
  });
  await t.test('primary and trusted secondary Admin demote a sole Director and fresh sessions reread persisted assignment',async()=>{
   for(const admin of [u.owner,u.secondAdmin])for(const role of [managerRole,headRole,employeeRole]){
    await resetDirector();await rpc(admin,'assign_user_role',[u.director,role]);
    const row=(await actor(admin,'select role_id from public.user_roles where user_id=$1',[u.director])).rows;
    assert.deepEqual(row,[{role_id:role}]);
    const reread=await rpc(admin,'settings_role_context');assert.equal(reread.employees.find(p=>p.id===u.director).role_id,role);
   }
   await resetDirector();await rpc(u.owner,'settings_update_employee',[{id:u.director,role_id:managerRole}]);
   assert.deepEqual((await actor(u.owner,'select role_id from public.user_roles where user_id=$1',[u.director])).rows,[{role_id:managerRole}]);
  });
  await t.test('Director Manager Head cross-org self and last-Admin guards remain denied',async()=>{
   await resetDirector();await denied(()=>rpc(u.peerDirector,'assign_user_role',[u.director,employeeRole]));
   for(const user of [u.manager,u.head])await denied(()=>rpc(user,'assign_user_role',[u.director,employeeRole]));
   await denied(()=>rpc(u.foreignOwner,'assign_user_role',[u.director,employeeRole]));
   await denied(()=>rpc(u.owner,'assign_user_role',[u.owner,employeeRole]));
   await db.query('delete from public.user_roles where user_id=$1',[u.secondAdmin]);
   await db.query('begin');await db.query('delete from public.user_roles where user_id=$1',[u.owner]);
   await assert.rejects(()=>db.query('commit'),error=>error.code==='42501');await db.query('rollback');
   assert.equal((await assignments()).some(row=>row.user_id===u.owner&&row.role_id===adminRole),true);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.owner)]);
   await denied(()=>rpc(u.owner,'assign_user_role',[u.director,employeeRole]));
   await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.owner)]);
  });
  await t.test('exact code rollback retains all assignments and restores the old Director guard',async()=>{
   const beforeLinks=await assignments();await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   assert.equal((await db.query("select pg_get_functiondef('momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)'::regprocedure) definition")).rows[0].definition,originalDefinition);
   assert.deepEqual(await assignments(),beforeLinks);
   await assert.rejects(()=>rpc(u.owner,'assign_user_role',[u.director,employeeRole]),error=>error.code==='42501'&&/Cannot remove last director/u.test(error.message));
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
