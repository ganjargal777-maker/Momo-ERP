// Isolated synthetic PostgreSQL; no hosted identities, mail, Meta or business writes.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';
import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261214125908_core_admin_catalogue_grant_authority.sql',hierarchy='20261214081728_department_permission_delegation.sql';
const granular=['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete'];
test('trusted core Admin can grant catalogue permissions while daily access and delegated scopes stay explicit',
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
 let adminRole,directorRole,managerRole,headRole,employeeRole,sql;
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
  const assignment='social.tasks.assign',signatures=['momo_employee_private.grantable_codes(uuid,uuid[])','momo_employee_private.grant_scope_rank(uuid,text,uuid[])'];
  await db.query('delete from public.role_permissions where role_id=$1 and permission_code=$2',[adminRole,assignment]);
  await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'social.tasks.read'),($1,'social.tasks.create') on conflict do nothing",[adminRole]);
  for(const code of['social.tasks.read','social.tasks.create'])await db.query("insert into public.role_permission_scopes(role_id,permission_code,scope) values($1,$2,'own') on conflict(role_id,permission_code) do update set scope='own'",[adminRole,code]);
  const catalogCodes=(user)=>db.query('select momo_employee_private.grantable_codes($1) value',[user]).then(r=>r.rows[0].value);
  const rank=(user,code)=>db.query('select momo_employee_private.grant_scope_rank($1,$2) value',[user,code]).then(r=>r.rows[0].value);
  const scopes=()=>db.query('select * from public.role_permission_scopes order by role_id,permission_code').then(r=>r.rows);
  const functions=()=>db.query('select oid::regprocedure::text signature,pg_get_functiondef(oid) definition,proacl::text acl from pg_proc where oid=any($1::regprocedure[]) order by oid::regprocedure::text',[signatures]).then(r=>r.rows);
  const snapshot=async()=>({roles:await roles(),links:await links(),grants:await grants(),scopes:await scopes()});
  const core=async()=>((await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole));
  const update=async(user,role,codes,scopeOverrides={})=>save(user,role.name,codes,{id:role.id,hierarchy_level:role.hierarchy_level,expected_updated_at:role.updated_at,scopes:{...Object.fromEntries(Object.entries(role.scopes).filter(([code])=>codes.includes(code))),...scopeOverrides}});
  await t.test('reproduces Admin deadlock for a registered but unheld action and own scope',async()=>{
   assert.equal((await catalogCodes(u.owner)).includes(assignment),false);
   assert.equal(await rank(u.owner,assignment),-1);assert.equal(await rank(u.owner,'social.tasks.read'),0);
   const r=await core();await denied(()=>update(u.owner,r,[...r.permission_codes,assignment],{[assignment]:'organization'}));
   assert.equal(await rpc(u.owner,'has_permission',[assignment]),false);
  });
  const before=await snapshot(),beforeFunctions=await functions(),protectedSignatures=['momo_employee_private.guard_role_administration_state()','momo_employee_private.assert_role_administration_state(uuid)','momo_employee_private.role_admin_base_settings_assign_role(uuid,uuid)','momo_employee_private.settings_save_role(jsonb)','momo_reports_private.actor_permission(uuid,text)','public.has_permission(text)'];
  const protectedFunctions=async()=>db.query('select oid::regprocedure::text signature,pg_get_functiondef(oid) definition,proacl::text acl from pg_proc where oid=any($1::regprocedure[]) order by oid::regprocedure::text',[protectedSignatures]).then(r=>r.rows);
  const originalProtected=await protectedFunctions();sql=await readFile(join(dir,migration),'utf8');
  await t.test('migration is atomic and changes no runtime grant role assignment scope or public guard',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual(await snapshot(),before);assert.deepEqual(await functions(),beforeFunctions);
   await db.query(sql);assert.deepEqual(await snapshot(),before);assert.deepEqual(await protectedFunctions(),originalProtected);
   const base=(await db.query('select * from momo_employee_private.core_admin_catalogue_grant_baselines order by signature')).rows;
   assert.equal(base.length,2);for(const r of base){const f=beforeFunctions.find(f=>f.signature===r.signature);assert.equal(r.definition,f.definition);assert.equal(r.acl,f.acl);}
   const p=(await db.query("select relrowsecurity rls,has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') anon,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') authenticated,has_table_privilege('service_role',oid,'SELECT,INSERT,UPDATE,DELETE') service from pg_class where oid='momo_employee_private.core_admin_catalogue_grant_baselines'::regclass")).rows[0];assert.deepEqual(p,{rls:true,anon:false,authenticated:false,service:false});
   for(const role of['anon','authenticated','service_role'])for(const signature of signatures)assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') value',[role,signature])).rows[0].value,false);
  });
  await t.test('active core Admin can select all registered nonlegacy codes without gaining daily access automatically',async()=>{
   const registered=(await db.query("select code from public.permissions where code not in('users.manage','settings.manage','reports.manage') order by code")).rows.map(r=>r.code);
   for(const user of[u.owner,u.secondAdmin]){assert.deepEqual(await catalogCodes(user),registered);assert.equal(await rank(user,assignment),2);assert.equal(await rank(user,'social.tasks.read'),2);}
   for(const legacy of['users.manage','settings.manage','reports.manage']){assert.equal((await catalogCodes(u.owner)).includes(legacy),false);assert.equal(await rank(u.owner,legacy),-1);}
   assert.equal(await rank(u.owner,'synthetic.not_registered'),-1);
   assert.equal(await rpc(u.owner,'has_permission',[assignment]),false);assert.equal((await db.query("select momo_employee_private.permission_scopes($1)->>'social.tasks.read' value",[u.owner])).rows[0].value,'own');
   assert.deepEqual((await db.query('select momo_employee_private.grantable_codes($1,array[$1]::uuid[]) value',[u.owner])).rows[0].value,[]);
   assert.equal((await db.query("select momo_employee_private.grant_scope_rank($1,'social.tasks.read',array[$1]::uuid[]) value",[u.owner])).rows[0].value,-1);
   await db.query("insert into public.permissions(code,module,description) values('synthetic.future.assign','synthetic','Synthetic future registered action')");
   assert.equal((await catalogCodes(u.owner)).includes('synthetic.future.assign'),true);assert.equal(await rank(u.owner,'synthetic.future.assign'),2);assert.equal(await rpc(u.owner,'has_permission',['synthetic.future.assign']),false);
  });
  await t.test('Admin explicitly saves an unheld permission on the own core role and fresh sessions persist it',async()=>{
   const r=await core(),codes=[...r.permission_codes,assignment];const saved=await update(u.owner,r,codes,{[assignment]:'organization'});
   assert.equal(saved.permission_codes.includes(assignment),true);assert.equal(saved.scopes[assignment],'organization');
   const fresh=(await rpc(u.owner,'settings_role_context')).roles.find(row=>row.id===adminRole);assert.equal(fresh.permission_codes.includes(assignment),true);assert.equal(fresh.scopes[assignment],'organization');assert.equal(await rpc(u.owner,'has_permission',[assignment]),true);
   assert.equal((await rpc(u.owner,'is_settings_owner')),true);
   await denied(()=>save(u.owner,'SYNTHETIC forbidden legacy',['settings.manage']));
   await denied(()=>save(u.owner,'SYNTHETIC unknown action',['synthetic.unknown']));
   await denied(()=>update(u.owner,saved,saved.permission_codes.filter(code=>code!=='users.manage')));
  });
  await t.test('Manager and Head ceilings remain held explicit recursive scopes and never become registry authority',async()=>{
   let manager=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===managerRole),head=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===headRole);
   manager=await update(u.owner,manager,[...new Set([...manager.permission_codes,assignment])],{[assignment]:'department'});
   head=await update(u.owner,head,[...new Set([...head.permission_codes,assignment])],{[assignment]:'own'});
   const allowed=[...granular,assignment,'social.tasks.read','social.tasks.create','leads.read','leads.create'];await cfg(u.owner,u.manager,allowed);await cfg(u.manager,u.head,allowed,[u.employee]);
   assert.equal(await rank(u.manager,assignment),1);assert.equal(await rank(u.head,assignment),0);assert.equal((await catalogCodes(u.manager)).includes('synthetic.future.assign'),false);
   await denied(()=>save(u.manager,'SYNTHETIC wider assign',[assignment],{scope_department:'Sales',scopes:{[assignment]:'organization'}}));
   await denied(()=>save(u.head,'SYNTHETIC wider head assign',[assignment],{scope_department:'Sales',scopes:{[assignment]:'department'}}));
   const scoped=await save(u.manager,'SYNTHETIC scoped action',[assignment],{scope_department:'Sales',scopes:{[assignment]:'department'}});assert.equal(scoped.scopes[assignment],'department');
   await denied(()=>save(u.manager,'SYNTHETIC unheld future',['synthetic.future.assign'],{scope_department:'Sales'}));
   await cfg(u.owner,u.manager,allowed.filter(code=>code!==assignment));assert.equal(await rank(u.manager,assignment),-1);assert.equal(await rank(u.head,assignment),-1);assert.equal((await catalogCodes(u.manager)).includes(assignment),false);
  });
  await t.test('Director spoofed hierarchy inactive session cross-org and last-Admin protections remain denied',async()=>{
   assert.equal((await catalogCodes(u.director)).includes('synthetic.future.assign'),false);await denied(()=>save(u.director,'SYNTHETIC Director unheld',['synthetic.future.assign']));
   await db.query("insert into public.roles(organization_id,name,description,is_system,role_type,hierarchy_level) values($1,'SYNTHETIC rank label only','Not core identity',false,'custom',4) returning id",[org]).then(async r=>{await db.query('insert into public.user_roles(user_id,role_id) values($1,$2),($1,$3)',[u.userViewer,r.rows[0].id,directorRole]);});
   assert.equal((await db.query('select momo_employee_private.management_level($1) value',[u.userViewer])).rows[0].value,4);assert.equal((await db.query('select momo_employee_private.is_global_role_admin($1) value',[u.userViewer])).rows[0].value,true);assert.equal((await catalogCodes(u.userViewer)).includes('synthetic.future.assign'),false);
   await db.query("update public.profiles set status='disabled' where id=$1",[u.secondAdmin]);assert.deepEqual(await catalogCodes(u.secondAdmin),[]);assert.equal(await rank(u.secondAdmin,assignment),-1);await db.query("update public.profiles set status='active' where id=$1",[u.secondAdmin]);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.owner)]);await denied(()=>save(u.owner,'SYNTHETIC expired attempt',['synthetic.future.assign']));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.owner)]);
   const foreign=(await db.query("select * from public.roles where organization_id=$1 and name='Admin'",[foreignOrg])).rows[0];await denied(()=>save(u.owner,foreign.name,['settings.read'],{id:foreign.id,hierarchy_level:4}));
   await db.query('delete from public.user_roles where user_id=$1',[u.secondAdmin]);await db.query('begin');await db.query('delete from public.user_roles where user_id=$1',[u.owner]);await assert.rejects(()=>db.query('commit'),error=>error.code==='42501');await db.query('rollback');
  });
  await t.test('exact rollback restores only authority code and retains every legitimate later grant assignment and audit',async()=>{
   const retained=await snapshot(),audit=(await db.query('select * from momo_employee_private.audit order by id')).rows;
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   assert.deepEqual(await functions(),beforeFunctions);assert.deepEqual(await snapshot(),retained);assert.deepEqual((await db.query('select * from momo_employee_private.audit order by id')).rows,audit);assert.deepEqual(await protectedFunctions(),originalProtected);
   assert.equal((await catalogCodes(u.owner)).includes('synthetic.future.assign'),false);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});