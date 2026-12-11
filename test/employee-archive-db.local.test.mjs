// Only synthetic users/data in a new owned local PostgreSQL17 container.
// No hosted credentials, Auth service, production employee or paid resource.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims,LIVE_SESSION_MIGRATION} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('reversible employee archive: Owner, retained history, sessions, exact-cycle receipts and rollback',
 {skip:!dockerBin?'Explicit local Docker required; no hosted fallback':false,timeout:180000},async t=>{
 const org=randomUUID(),foreignOrg=randomUUID(),sessions=new Map();
 const u=Object.fromEntries(['owner','employee','employee2','invited','disabled','finance','director1','director2','reviewer','foreign','foreignOwner','queued'].map(k=>[k,randomUUID()]));
 let cluster,db,presets,firstCycle,secondCycle,oldNoop,oldRestore,openClock,originalEmployee,retained;
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(key,sql,args=[],claims={})=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,key?u[key]:null,sessions,claims);await c.query('set local role '+(key?'authenticated':'anon'));const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(key,name,args=[],claims={})=>actor(key,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args,claims).then(r=>r.rows[0].result);
 const context=key=>rpc(key,'settings_employee_archive_context');
 const archive=(key,user,request=randomUUID())=>rpc(key,'settings_archive_employee',[user,request]);
 const restore=(key,id,request=randomUUID())=>rpc(key,'settings_restore_employee',[id,request]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501'),invalid=fn=>assert.rejects(fn,e=>e.code==='22023');
 const status=async user=>(await db.query('select status from public.profiles where id=$1',[user])).rows[0].status;
 const tables=['public.roles','public.permissions','public.role_permissions','public.role_permission_scopes','public.user_roles','momo_reports_private.settings_owners','momo_employee_private.records','momo_employee_private.attendance_sessions','momo_employee_private.attendance_requests','momo_employee_private.audit','auth.users'];
 const snapshot=async()=>Object.fromEntries(await Promise.all(tables.map(async table=>[table,(await db.query("select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) value from "+table+' t')).rows[0].value])));
 const waitForLock=async(method='settings_archive_employee')=>{for(let n=0;n<150;n++){if((await db.query("select exists(select 1 from pg_stat_activity where query like $1 and wait_event_type='Lock') waiting",['%select public.'+method+'%'])).rows[0].waiting)return;await new Promise(r=>setTimeout(r,10));}assert.fail('Expected actual queued archive lock');};
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query(`create publication supabase_realtime;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
   create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;`);
  await installEmployeeAuthSessionFixture(db);
  await db.query('create table auth.synthetic_refresh_tokens(id uuid primary key default gen_random_uuid(),session_id uuid not null references auth.sessions(id) on delete cascade)');
  for(const file of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql','202609180004_create_custom_role.sql','202609250001_role_management.sql'])await db.query(await readFile(join(root,'supabase/migrations',file),'utf8'));
  await db.query('alter table public.profiles add column employment_start_date date');
  await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC archive',randomUUID(),foreignOrg,'SYNTHETIC foreign',randomUUID()]);
  for(const[key,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values($1,$2,$3,$4,$5)',[id,key+'@example.invalid',key==='invited'?null:new Date(),JSON.stringify({organization_id:key.startsWith('foreign')?foreignOrg:org}),JSON.stringify({first_name:'Synthetic '+key})]);await db.query('update public.profiles set department=$2,status=$3 where id=$1',[id,'Sales',key==='invited'?'invited':key==='disabled'?'disabled':'active']);const sid=await createEmployeeAuthSession(db,id,sessions);await db.query('insert into auth.synthetic_refresh_tokens(session_id) values($1)',[sid]);}
  const admin=randomUUID(),foreignAdmin=randomUUID(),reviewer=randomUUID();
  for(const[id,targetOrg,name,system]of [[admin,org,'Admin',true],[foreignAdmin,foreignOrg,'Admin',true],[reviewer,org,'Meta App Reviewer',false]])await db.query('insert into public.roles(id,organization_id,name,is_system) values($1,$2,$3,$4)',[id,targetOrg,name,system]);
  for(const role of [admin,foreignAdmin])for(const code of ['users.manage','users.read','settings.manage'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[role,code]);
  for(const[key,role]of [['owner',admin],['foreignOwner',foreignAdmin],['reviewer',reviewer]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u[key],role]);
  for(const file of ['20261210071123_periodic_department_reports.sql','20261210090224_owner_settings_two_report_types.sql','20261210090643_employee_social_portal.sql','20261210095152_unified_employee_permissions.sql','20261211000100_employee_attendance_clock.sql',LIVE_SESSION_MIGRATION])await db.query(await readFile(join(root,'supabase/migrations',file),'utf8'));
  presets=Object.fromEntries((await rpc('owner','settings_role_context')).presets.map(r=>[r.preset,r]));
  for(const[key,preset]of [['employee','employee'],['employee2','operator'],['finance','finance'],['director1','director'],['director2','director']])await rpc('owner','assign_user_role',[u[key],presets[preset].id]);
  const sql=await readFile(join(root,'supabase/migrations/20261211155035_employee_archive_restore.sql'),'utf8');
  await t.test('new migration and transaction rollback preserve old data, ACLs and legacy definitions',async()=>{
   const before=await snapshot(),beforeProfiles=(await db.query('select * from public.profiles order by id')).rows,definitions=(await db.query("select oid::regprocedure::text signature,pg_get_functiondef(oid) body,proacl::text acl from pg_proc where oid in('momo_employee_private.settings_assign_role(uuid,uuid)'::regprocedure,'momo_employee_private.settings_update_employee(jsonb)'::regprocedure) order by oid")).rows;
   await db.query('begin');try{await db.query(sql);assert.equal((await db.query("select to_regclass('momo_employee_private.employee_archives') is not null present")).rows[0].present,true);}finally{await db.query('rollback');}
   assert.equal((await db.query("select to_regclass('momo_employee_private.employee_archives') present")).rows[0].present,null);assert.deepEqual(await snapshot(),before);
   assert.deepEqual((await db.query("select oid::regprocedure::text signature,pg_get_functiondef(oid) body,proacl::text acl from pg_proc where oid in('momo_employee_private.settings_assign_role(uuid,uuid)'::regprocedure,'momo_employee_private.settings_update_employee(jsonb)'::regprocedure) order by oid")).rows,definitions);
   await db.query(sql);assert.deepEqual(await snapshot(),before);assert.deepEqual((await db.query('select * from public.profiles order by id')).rows,beforeProfiles);
   for(const row of definitions)assert.equal((await db.query('select proacl::text acl from pg_proc where oid=$1::regprocedure',[row.signature])).rows[0].acl,row.acl);
  });
  await t.test('Owner-only live context is narrow; protected, cross-tenant and stale actors are denied',async()=>{
   const c=await context('owner');assert.deepEqual(Object.keys(c).sort(),['organization_id','archives','protected_user_ids'].sort());assert.deepEqual(c.archives,[]);assert.equal(c.organization_id,org);assert.ok(c.protected_user_ids.includes(u.owner)&&c.protected_user_ids.includes(u.reviewer));
   for(const key of ['finance','director1','employee',null])await denied(()=>context(key));
   for(const target of [u.owner,u.reviewer,u.foreign,u.foreignOwner])await denied(()=>archive('owner',target));
   await denied(()=>rpc('owner','settings_employee_archive_context',[],{session_id:randomUUID()}));
   await invalid(()=>archive('owner',null));await invalid(()=>rpc('owner','settings_archive_employee',[u.employee,null]));
   await rpc('owner','settings_update_employee',[{id:u.director2,status:'disabled'}]);assert.ok((await context('owner')).protected_user_ids.includes(u.director1));await denied(()=>archive('owner',u.director1));await rpc('owner','settings_update_employee',[{id:u.director2,status:'active'}]);
  });
  await t.test('archive revokes target sessions but preserves Auth user, roles, payroll and the open clock exactly',async()=>{
   let pay=await rpc('finance','employee_social_save',['payroll',{user_id:u.employee,period:'2026-12',base_amount:123.45,additions:0,deductions:0}]);await rpc('finance','employee_social_save',['payroll',{id:pay.id,version:1,status:'published'}]);
   await rpc('director1','employee_social_save',['schedule',{user_id:u.employee,work_date:'2026-12-20',starts_at:'2026-12-20T09:00:00+08:00',ends_at:'2026-12-20T17:00:00+08:00'}]);
   openClock=(await rpc('employee','employee_attendance_clock_in',[randomUUID()])).session;
   originalEmployee=(await db.query('select * from public.profiles where id=$1',[u.employee])).rows[0];retained=await snapshot();
   const extra=randomUUID();await db.query("insert into auth.sessions(id,user_id,not_after) values($1,$2,now()+interval '1 hour')",[extra,u.employee]);await db.query('insert into auth.synthetic_refresh_tokens(session_id) values($1)',[extra]);
   const request=randomUUID(),results=await Promise.all([archive('owner',u.employee,request),archive('owner',u.employee,request)]);assert.equal(results.filter(r=>r.replayed).length,1);assert.equal(results[0].archive.id,results[1].archive.id);firstCycle=results[0].archive;
   assert.deepEqual(Object.keys(firstCycle).sort(),['id','user_id','archived_at','previous_status','restored_at','version'].sort());assert.equal(firstCycle.previous_status,'active');assert.equal(firstCycle.version,1);assert.equal(firstCycle.restored_at,null);assert.equal(await status(u.employee),'disabled');
   assert.equal(Number((await db.query('select count(*) n from auth.sessions where user_id=$1',[u.employee])).rows[0].n),0);assert.equal(Number((await db.query('select count(*) n from auth.synthetic_refresh_tokens where session_id=$1',[extra])).rows[0].n),0);assert.deepEqual(await snapshot(),retained);
   const after=(await db.query('select * from public.profiles where id=$1',[u.employee])).rows[0];for(const key of Object.keys(originalEmployee))if(!['status','updated_at'].includes(key))assert.deepEqual(after[key],originalEmployee[key]);
   const c=await context('owner');assert.equal(c.archives.filter(r=>r.user_id===u.employee).length,1);assert.deepEqual(Object.keys(c.archives[0]).sort(),['id','user_id','archived_at','previous_status','version'].sort());
   assert.equal((await db.query('select ended_at from momo_employee_private.attendance_sessions where id=$1',[openClock.id])).rows[0].ended_at,null);
  });
  await t.test('every legacy profile/role edit is blocked while archived, including a new login',async()=>{
   oldNoop=randomUUID();assert.equal((await archive('owner',u.employee,oldNoop)).outcome,'already_archived');
   await denied(()=>rpc('owner','settings_update_employee',[{id:u.employee,first_name:'Denied'}]));await denied(()=>rpc('owner','settings_update_employee',[{id:u.employee,status:'active'}]));await denied(()=>rpc('owner','assign_user_role',[u.employee,presets.finance.id]));
   const fresh=await createEmployeeAuthSession(db,u.employee,sessions);await denied(()=>rpc('employee','employee_social_context'));
    const ownEdit=await actor('employee',"update public.profiles set first_name='Denied' where id=$1",[u.employee]).catch(e=>{assert.equal(e.code,'42501');return {rowCount:0};});assert.equal(ownEdit.rowCount,0);
    await denied(()=>actor('owner',"update public.profiles set first_name='Denied' where id=$1",[u.employee]));
   await denied(()=>db.query("update public.profiles set phone='12345678' where id=$1",[u.employee]));await denied(()=>db.query("update public.profiles set status='active' where id=$1",[u.employee]));
   await denied(()=>db.query('delete from public.user_roles where user_id=$1',[u.employee]));await denied(()=>db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.employee,presets.finance.id]));
   assert.equal((await db.query('select id from auth.sessions where id=$1',[fresh])).rows.length,1);assert.deepEqual(await snapshot(),retained);
  });
  await t.test('restore keeps prior status, open attendance and no resurrected sessions; old no-op cannot archive again',async()=>{
   const beforeSessions=(await db.query('select id from auth.sessions where user_id=$1 order by id',[u.employee])).rows;oldRestore=randomUUID();const value=await restore('owner',firstCycle.id,oldRestore);assert.equal(value.outcome,'restored');assert.equal(value.archive.version,2);assert.ok(value.archive.restored_at);assert.equal(await status(u.employee),'active');
   assert.deepEqual((await db.query('select id from auth.sessions where user_id=$1 order by id',[u.employee])).rows,beforeSessions);assert.deepEqual(await snapshot(),retained);assert.equal((await rpc('employee','employee_attendance_state')).current_session.id,openClock.id);
   const replay=await archive('owner',u.employee,oldNoop);assert.equal(replay.replayed,true);assert.equal(replay.outcome,'already_archived');assert.equal(replay.archive.id,firstCycle.id);assert.equal(replay.archive.version,2);assert.equal(await status(u.employee),'active');assert.deepEqual((await context('owner')).archives,[]);
  });
  await t.test('exact old restore and no-op receipts cannot activate a later cycle; UUID action/target reuse rejects',async()=>{
   secondCycle=(await archive('owner',u.employee)).archive;assert.notEqual(secondCycle.id,firstCycle.id);
   const old=await restore('owner',firstCycle.id,oldRestore);assert.equal(old.replayed,true);assert.equal(old.archive.id,firstCycle.id);assert.equal((await restore('owner',firstCycle.id)).outcome,'already_restored');
   assert.equal((await archive('owner',u.employee,oldNoop)).archive.id,firstCycle.id);assert.equal(await status(u.employee),'disabled');assert.equal((await context('owner')).archives[0].id,secondCycle.id);
   await invalid(()=>archive('owner',u.employee2,oldNoop));await invalid(()=>restore('owner',secondCycle.id,oldNoop));await invalid(()=>restore('owner',secondCycle.id,oldRestore));await denied(()=>restore('foreignOwner',secondCycle.id));
   await restore('owner',secondCycle.id);assert.deepEqual(await snapshot(),retained);
  });
  await t.test('invited and disabled employees restore their exact previous status, not always active',async()=>{
   for(const key of ['invited','disabled']){const before=await snapshot(),cycle=(await archive('owner',u[key])).archive;assert.equal(cycle.previous_status,key);await restore('owner',cycle.id);assert.equal(await status(u[key]),key);assert.equal(Number((await db.query('select count(*) n from auth.sessions where user_id=$1',[u[key]])).rows[0].n),0);assert.deepEqual(await snapshot(),before);}
  });
  await t.test('concurrent new UUIDs bind both transitions and no-op receipts to one cycle',async()=>{
   const requests=[randomUUID(),randomUUID()],values=await Promise.all(requests.map(id=>archive('owner',u.employee2,id)));assert.equal(new Set(values.map(r=>r.archive.id)).size,1);assert.deepEqual(values.map(r=>r.outcome).sort(),['already_archived','archived']);
   const id=values[0].archive.id,restores=await Promise.all([restore('owner',id),restore('owner',id)]);assert.deepEqual(restores.map(r=>r.outcome).sort(),['already_restored','restored']);
   for(const req of requests){assert.equal((await archive('owner',u.employee2,req)).replayed,true);assert.equal(await status(u.employee2),'active');}
  });
  await t.test('queued archive rechecks Owner session after organization and target profile lock waits',async()=>{
   for(const lock of ['organization','profile']){const blocker=await connect();try{await blocker.query('begin');if(lock==='organization')await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,110))',[org]);else await blocker.query('select id from public.profiles where id=$1 for update',[u.queued]);
    const pending=archive('owner',u.queued).then(()=>false,e=>e.code==='42501');await waitForLock();await db.query('delete from auth.sessions where id=$1',[sessions.get(u.owner)]);await blocker.query('commit');assert.equal(await pending,true);assert.equal(await status(u.queued),'active');
   }finally{await blocker.query('rollback');await blocker.end();await createEmployeeAuthSession(db,u.owner,sessions);}}
   assert.equal((await context('owner')).archives.some(r=>r.user_id===u.queued),false);
  });
  await t.test('queued already-archived action rechecks Owner session after ledger row lock, before recording a no-op receipt',async()=>{
   const cycle=(await archive('owner',u.employee2)).archive,request=randomUUID(),blocker=await connect();
   try{await blocker.query('begin');await blocker.query('select id from momo_employee_private.employee_archives where id=$1 for update',[cycle.id]);
    const pending=archive('owner',u.employee2,request).then(()=>false,e=>e.code==='42501');await waitForLock();await db.query('delete from auth.sessions where id=$1',[sessions.get(u.owner)]);await blocker.query('commit');assert.equal(await pending,true);
   }finally{await blocker.query('rollback');await blocker.end();await createEmployeeAuthSession(db,u.owner,sessions);}
   assert.equal(Number((await db.query('select count(*) n from momo_employee_private.employee_archive_requests where request_id=$1',[request])).rows[0].n),0);assert.equal(await status(u.employee2),'disabled');await restore('owner',cycle.id);
  });
  await t.test('Owner revocation during target-session deletion rolls back profile, ledger, receipt and token revocation',async()=>{
   const targetSession=sessions.get(u.queued),request=randomUUID(),blocker=await connect();
   try{await blocker.query('begin');await blocker.query('select id from auth.sessions where id=$1 for update',[targetSession]);
    const pending=archive('owner',u.queued,request).then(()=>false,e=>e.code==='42501');await waitForLock();await db.query('delete from auth.sessions where id=$1',[sessions.get(u.owner)]);await blocker.query('commit');assert.equal(await pending,true);
   }finally{await blocker.query('rollback');await blocker.end();await createEmployeeAuthSession(db,u.owner,sessions);}
   assert.equal(await status(u.queued),'active');assert.equal(Number((await db.query('select count(*) n from auth.sessions where id=$1',[targetSession])).rows[0].n),1);
   assert.equal(Number((await db.query('select count(*) n from auth.synthetic_refresh_tokens where session_id=$1',[targetSession])).rows[0].n),1);
   assert.equal(Number((await db.query('select count(*) n from momo_employee_private.employee_archive_requests where request_id=$1',[request])).rows[0].n),0);assert.equal((await context('owner')).archives.some(r=>r.user_id===u.queued),false);
  });
  await t.test('restore rechecks Owner after ledger lock and never closes its tombstone with stale authority',async()=>{
   const cycle=(await archive('owner',u.employee2)).archive,request=randomUUID(),blocker=await connect();
   try{await blocker.query('begin');await blocker.query('select id from momo_employee_private.employee_archives where id=$1 for update',[cycle.id]);
    const pending=restore('owner',cycle.id,request).then(()=>false,e=>e.code==='42501');await waitForLock('settings_restore_employee');await db.query('delete from auth.sessions where id=$1',[sessions.get(u.owner)]);await blocker.query('commit');assert.equal(await pending,true);
   }finally{await blocker.query('rollback');await blocker.end();await createEmployeeAuthSession(db,u.owner,sessions);}
   assert.equal(await status(u.employee2),'disabled');assert.equal((await context('owner')).archives.find(r=>r.id===cycle.id).version,1);
   assert.equal(Number((await db.query('select count(*) n from momo_employee_private.employee_archive_requests where request_id=$1',[request])).rows[0].n),0);await restore('owner',cycle.id);
  });
  await t.test('private tables/helpers and public RPC ACL/RLS remain fail closed',async()=>{
   for(const table of ['employee_archives','employee_archive_requests']){assert.equal((await db.query('select relrowsecurity enabled from pg_class where oid=$1::regclass',['momo_employee_private.'+table])).rows[0].enabled,true);for(const key of ['owner','finance','employee'])await denied(()=>actor(key,'select * from momo_employee_private.'+table));}
   for(const name of ['settings_employee_archive_context()','settings_archive_employee(uuid,uuid)','settings_restore_employee(uuid,uuid)']){assert.equal((await db.query('select prosecdef from pg_proc where oid=$1::regprocedure',['public.'+name])).rows[0].prosecdef,false);for(const role of ['anon','service_role'])assert.equal((await db.query('select has_function_privilege($1,$2,\'execute\') allowed',[role,'public.'+name])).rows[0].allowed,false);}
   await denied(()=>actor('owner','select momo_employee_private.archive_owner_actor()'));assert.deepEqual(await snapshot(),retained);
  });
 }finally{await db?.end();await cluster?.stop();}
});
