// Isolated synthetic PostgreSQL17; no hosted identities or production writes.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';import {resolve,join} from 'node:path';import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN,migration='20261214081728_department_permission_delegation.sql';
test('hierarchy delegation: live scope, recursive ceiling, invitation recheck and scoped audit',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,roleA;const sessions=new Map(),uid=()=>randomUUID(),org=uid(),otherOrg=uid();
 const u=Object.fromEntries(['owner','secondAdmin','director','manager','head','otherHead','secondHead','employee','outsideTeam','otherEmployee','otherOwner','foreign'].map(k=>[k,uid()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(statement,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const save=(user,name,codes,extra={})=>rpc(user,'settings_save_role',[{name,description:'Synthetic hierarchy only',permission_codes:codes,scopes:{},...extra}]);
 const config=(user,principal,codes,departments,employees=[])=>rpc(user,'settings_save_delegation',[{principal_id:principal,allowed_codes:codes,departments,employee_ids:employees}]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 let adminRole,directorRole,managerRole,headRole,employeeRole,sql;
 const allowed=['leads.read','leads.create','products.read','products.create','social.tasks.read'];
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  for(const f of(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort())if(f<migration&&!skip.has(f))await db.query(await readFile(join(dir,f),'utf8'));
  for(const o of [org,otherOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[o,'SYNTHETIC hierarchy org',uid()]);
  for(const [key,user]of Object.entries(u)){const foreign=['otherOwner','foreign'].includes(key),department=['otherHead','otherEmployee'].includes(key)?'Other':'Sales';await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[user,key+'@example.invalid',{organization_id:foreign?otherOrg:org}]);await db.query("update public.profiles set department=$2,first_name=$3 where id=$1",[user,department,'SYNTHETIC '+key]);await createEmployeeAuthSession(db,user,sessions);}
  for(const o of [org,otherOrg]){await db.query('select public.provision_default_roles($1)',[o]);await db.query('select momo_employee_private.seed_presets($1)',[o]);}
  const ids=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows;
  adminRole=ids.find(r=>r.name==='Admin').id;managerRole=ids.find(r=>r.name==='Manager').id;directorRole=ids.find(r=>r.preset_key==='director').id;headRole=ids.find(r=>r.preset_key==='department_head').id;employeeRole=ids.find(r=>r.preset_key==='employee').id;
  for(const [user,role]of [[u.owner,adminRole],[u.secondAdmin,adminRole],[u.director,directorRole],[u.manager,managerRole],[u.head,headRole],[u.otherHead,headRole],[u.secondHead,headRole],[u.employee,employeeRole],[u.outsideTeam,employeeRole],[u.otherEmployee,employeeRole]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.otherOwner,otherOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,otherOrg,u.otherOwner]);
  // Synthetic actual grants are explicit fixture setup, never installation seeds.
  for(const role of [managerRole,headRole])for(const code of ['leads.read','leads.create','products.read','products.create','social.tasks.read'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2) on conflict do nothing',[role,code]);
  sql=await readFile(join(dir,migration),'utf8');
  await t.test('migration is transactional and preserves every original role field and grant',async()=>{
   const before=(await db.query('select to_jsonb(r) row from public.roles r order by id')).rows,grants=(await db.query('select * from public.role_permissions order by role_id,permission_code')).rows;
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual((await db.query('select to_jsonb(r) row from public.roles r order by id')).rows,before);
   await db.query(sql);const after=(await db.query('select to_jsonb(r) row from public.roles r order by id')).rows;
   for(let i=0;i<before.length;i++)for(const key of Object.keys(before[i].row))assert.deepEqual(after[i].row[key],before[i].row[key],key);
   assert.deepEqual((await db.query('select * from public.role_permissions order by role_id,permission_code')).rows,grants);
  });
  await t.test('hierarchy proof shows Head settings safely before team/ceiling configuration',async()=>{
   for(const [user,level,global]of [[u.owner,4,true],[u.secondAdmin,4,true],[u.director,3,true],[u.manager,2,false],[u.head,1,false],[u.employee,0,false]]){const a=await rpc(user,'settings_access_context');assert.equal(a.management_level,level);assert.equal(a.is_global_admin,global);assert.equal(a.can_manage,level>0);}
   const c=await rpc(u.head,'settings_role_context');assert.deepEqual(c.effective_grantable_codes,[]);assert.deepEqual(c.scope.employee_ids,[]);assert.equal(c.can_invite,false);
   assert.equal((await rpc(u.secondAdmin,'settings_role_context')).is_owner,false);assert.equal(await rpc(u.secondAdmin,'is_settings_owner'),false);assert.equal(await rpc(u.secondAdmin,'has_permission',['finance.view']),true);assert.equal(await rpc(u.secondAdmin,'has_permission',['finance.manage']),true);await denied(()=>rpc(u.secondAdmin,'settings_employee_archive_context'));await denied(()=>rpc(u.employee,'settings_role_context'));await denied(()=>rpc(null,'settings_access_context',[],'anon'));
  });
  await t.test('Admin sets Manager ceiling and Manager sets Head team within that ceiling',async()=>{
   await config(u.owner,u.manager,allowed,['Sales']);
   await config(u.manager,u.head,['leads.read','leads.create','social.tasks.read'],['Sales'],[u.employee]);
   await denied(()=>config(u.manager,u.otherHead,['leads.read'],['Other'],[u.otherEmployee]));
   await denied(()=>config(u.head,u.employee,['leads.read'],['Sales'],[]));
   await denied(()=>config(u.manager,u.head,['products.update'],['Sales'],[u.employee]));
   const c=await rpc(u.head,'settings_role_context');assert.deepEqual(c.effective_grantable_codes,['leads.create','leads.read','social.tasks.read']);assert.deepEqual(c.scope.employee_ids,[u.employee]);
   assert.deepEqual(c.permissions.find(p=>p.code==='social.tasks.read').scope_options,['own']);
  });
  await t.test('Head grants only owned and delegable actions to own explicit team',async()=>{
   roleA=await save(u.head,'SYNTHETIC Head employee role',['leads.read','leads.create'],{hierarchy_level:0,scope_department:'Sales'});
   assert.equal(roleA.hierarchy_level,0);assert.equal(roleA.scope_department,'Sales');const inviteContext=await rpc(u.head,'settings_role_context');assert.equal(inviteContext.allowed_role_ids.includes(roleA.id),true);assert.equal(inviteContext.roles.some(r=>r.id===roleA.id),true);
   await rpc(u.head,'assign_user_role',[u.employee,roleA.id]);
   assert.equal(await rpc(u.employee,'has_permission',['leads.create']),true);
   for(const target of [u.outsideTeam,u.otherEmployee,u.foreign,u.head,u.manager])await denied(()=>rpc(u.head,'assign_user_role',[target,roleA.id]));
   await denied(()=>save(u.head,'Outside department',['leads.read'],{scope_department:'Other'}));
   await denied(()=>save(u.head,'Protected',['users.manage']));
   await denied(()=>save(u.head,'Not delegable',['products.create']));
   await denied(()=>save(u.head,'Own scope exceeded',['social.tasks.read'],{scopes:{'social.tasks.read':'organization'}}));
   for(const level of [1,2,3,4])await denied(()=>save(u.head,'Forbidden hierarchy '+level,[],{hierarchy_level:level}));
   await denied(()=>save(u.head,'Own head edit',['social.tasks.read'],{id:headRole,hierarchy_level:1}));
  });
  await t.test('scoped role actions cannot affect shared/outside assignees or higher roles',async()=>{
   await rpc(u.owner,'assign_user_role',[u.outsideTeam,roleA.id]);
   assert.equal((await rpc(u.head,'settings_role_context')).roles.find(r=>r.id===roleA.id).can_edit,false);
   await denied(()=>save(u.head,'Must not edit shared role',['leads.read'],{id:roleA.id}));
   await denied(()=>rpc(u.head,'settings_role_action',[{action:'set_active',source_id:roleA.id,active:false,confirmed:true}]));
   await denied(()=>rpc(u.head,'settings_role_action',[{action:'copy',source_id:managerRole}]));
   await rpc(u.owner,'assign_user_role',[u.outsideTeam,employeeRole]);
   const copied=await rpc(u.head,'settings_role_action',[{action:'copy',source_id:roleA.id,name:'SYNTHETIC Head copy'}]);
   await rpc(u.head,'settings_role_action',[{action:'delete',source_id:copied.id,confirmed:true}]);
  });
  await t.test('same-code wider existing scopes and another Head unassigned template remain inaccessible',async()=>{
   const wide=await save(u.head,'SYNTHETIC legacy wide scope',['social.tasks.read'],{scope_department:'Sales'});
   await db.query("update public.role_permission_scopes set scope='organization' where role_id=$1 and permission_code='social.tasks.read'",[wide.id]);
   await denied(()=>rpc(u.head,'assign_user_role',[u.employee,wide.id]));
   await denied(()=>save(u.head,wide.name,['social.tasks.read'],{id:wide.id}));
   await config(u.manager,u.secondHead,['leads.read','leads.create'],['Sales'],[u.outsideTeam]);
   const otherTeam=await save(u.secondHead,'SYNTHETIC second Head unassigned',['leads.read'],{scope_department:'Sales'});
   await denied(()=>save(u.head,'Cannot edit another team',['leads.read'],{id:otherTeam.id}));
   await denied(()=>rpc(u.head,'settings_role_action',[{action:'delete',source_id:otherTeam.id,confirmed:true}]));
   assert.equal((await rpc(u.head,'settings_role_context')).roles.some(r=>r.id===otherTeam.id),false);
  });
  await t.test('upstream revocation immediately closes stale Head grants without direct DB access',async()=>{
   await config(u.owner,u.manager,[],['Sales']);
   assert.deepEqual((await rpc(u.head,'settings_role_context')).effective_grantable_codes,[]);
   await denied(()=>save(u.head,'Stale ceiling',['leads.read']));
   await denied(()=>actor(u.manager,'update momo_employee_private.delegation_configs set allowed_codes=$1',['{users.manage}']));
   await denied(()=>actor(u.head,'update public.roles set hierarchy_level=3 where false'));
   await config(u.owner,u.manager,allowed,['Sales']);
  });
  await t.test('trusted explicit Director3 is global, but classification/name alone is not',async()=>{
   const role=await save(u.owner,'SYNTHETIC trusted Director',['leads.read','finance.view'],{hierarchy_level:3});
   await rpc(u.owner,'assign_user_role',[u.outsideTeam,role.id]);
   assert.equal((await rpc(u.outsideTeam,'settings_access_context')).is_global_admin,true);
   assert.equal(await rpc(u.outsideTeam,'has_permission',['finance.view']),true);
   const peerDirector=await save(u.outsideTeam,'SYNTHETIC peer Director',['leads.read'],{hierarchy_level:3});assert.equal(peerDirector.hierarchy_level,3);   const proof=await rpc(u.outsideTeam,'authorize_employee_invitation',[peerDirector.id,'Sales']);assert.equal(proof.authorized,true);
   await rpc(u.outsideTeam,'assign_user_role',[u.otherHead,peerDirector.id]);
   assert.equal((await rpc(u.outsideTeam,'settings_role_context')).employees.find(p=>p.id===u.otherHead).management.can_edit,true);
   await rpc(u.outsideTeam,'settings_update_employee',[{id:u.otherHead,first_name:'SYNTHETIC peer Director edited'}]);
   const invitedPeer=uid(),peerEmail='peer-'+invitedPeer+'@example.invalid';await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)",[invitedPeer,peerEmail]);
   await rpc(null,'provision_delegated_invited_user',[invitedPeer,u.outsideTeam,org,peerDirector.id,'Synthetic','Peer Director',peerEmail,'00000000','Sales','Synthetic',null,true,proof.session_id],'service_role');
   assert.equal((await db.query('select momo_employee_private.is_global_role_admin($1) allowed',[invitedPeer])).rows[0].allowed,true);
   await rpc(u.secondAdmin,'assign_user_role',[u.otherEmployee,adminRole]);assert.equal((await rpc(u.otherEmployee,'settings_access_context')).is_global_admin,true);assert.equal(await rpc(u.otherEmployee,'is_settings_owner'),false);
   await denied(()=>rpc(u.outsideTeam,'assign_user_role',[u.otherEmployee,peerDirector.id]));

   await denied(()=>save(u.outsideTeam,role.name,['leads.read'],{id:role.id,hierarchy_level:0}));
   const fake=await save(u.owner,'Director name alone',[],{role_type:'director'});
   await rpc(u.owner,'assign_user_role',[u.outsideTeam,fake.id]);assert.equal((await rpc(u.outsideTeam,'settings_access_context')).is_global_admin,false);
  });
  await t.test('invitation SQL proof and service postcheck bind live session, department and newly attached Head team',async()=>{
   const proof=await rpc(u.head,'authorize_employee_invitation',[roleA.id,'Sales']);assert.equal(proof.authorized,true);assert.equal(proof.actor_id,u.head);assert.equal(proof.session_id,sessions.get(u.head));
   await denied(()=>rpc(u.head,'authorize_employee_invitation',[roleA.id,'Other']));
   const invited=uid(),email='new-'+invited+'@example.invalid';await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)",[invited,email]);
   const args=[invited,u.head,org,roleA.id,'Synthetic','Invited',email,'00000000','Sales','Synthetic',null,true,sessions.get(u.head)];
   await rpc(null,'provision_delegated_invited_user',args,'service_role');
   assert.equal((await rpc(u.head,'settings_role_context')).scope.employee_ids.includes(invited),true);
   await denied(()=>rpc(u.head,'provision_delegated_invited_user',args));
   const next=uid(),nextEmail='new-'+next+'@example.invalid';await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)",[next,nextEmail]);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.head)]);
   await denied(()=>rpc(null,'provision_delegated_invited_user',[next,u.head,org,roleA.id,'Synthetic','Denied',nextEmail,'00000000','Sales','Synthetic',null,true,sessions.get(u.head)],'service_role'));
   assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1',[next])).rows[0].n,0);
   await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.head)]);
  });
  await t.test('audit is server-authored, keeps deleted role labels and filters other departments',async()=>{
   const history=await rpc(u.head,'settings_role_history');assert.ok(history.some(h=>h.action==='role_scope_delete'&&h.role_label==='SYNTHETIC Head copy'));
   assert.ok(history.every(h=>h.details.scope_department!=='Other'));
   const parent=await rpc(u.manager,'settings_role_history');assert.ok(parent.some(h=>h.action==='role_scope_delete'&&h.role_label==='SYNTHETIC Head copy'));
   const foreign=await rpc(u.otherOwner,'settings_role_history');assert.equal(foreign.some(h=>h.role_label==='SYNTHETIC Head employee role'),false);
   await denied(()=>actor(u.head,"insert into momo_employee_private.audit(organization_id,actor_id,action,kind) values($1,$2,'forged','settings_role')",[org,u.head]));
  });
  await t.test('hierarchy rollback restores owner-only administration and retains role/grant/account rows',async()=>{
   const before=(await db.query('select to_jsonb(r) row from public.roles r order by id')).rows,links=(await db.query('select * from public.user_roles order by user_id,role_id')).rows;
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   await denied(()=>rpc(u.head,'settings_role_context'));await denied(()=>rpc(u.head,'settings_access_context'));assert.equal((await rpc(u.owner,'settings_role_context')).is_owner,true);
   assert.deepEqual((await db.query('select to_jsonb(r) row from public.roles r order by id')).rows,before);assert.deepEqual((await db.query('select * from public.user_roles order by user_id,role_id')).rows,links);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});

