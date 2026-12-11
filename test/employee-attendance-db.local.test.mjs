// Synthetic users/data in an owned loopback-only PostgreSQL17 fixture. Never
// reads project .env or connects to Supabase, Auth, Meta or a paid service.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {LIVE_SESSION_MIGRATION} from './helpers/employee-auth-sessions.mjs';

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('server attendance: live Auth, own clock, scoped immutable history and retries',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required; no production fallback':false,timeout:180000},async t=>{
 const org=randomUUID(),foreignOrg=randomUUID();
 const ids=Object.fromEntries(['owner','employee','employee2','head','manager','director','finance','developer','custom','roleless','reviewer','foreign','blankhead','blankemployee','revoked','disabled','banned','expired'].map(k=>[k,randomUUID()]));
 const sessions=Object.fromEntries(Object.keys(ids).map(k=>[k,randomUUID()]));
 const legacyManager=randomUUID(),customRole=randomUUID(),reviewerRole=randomUUID();
 let cluster,db,presets,day,revocableRole;
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const claims=(key,override={})=>({sub:ids[key],role:'authenticated',session_id:sessions[key],exp:Math.floor(Date.now()/1000)+3600,...override});
 const setActor=async(c,key,override={})=>{await c.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[key?ids[key]:'',JSON.stringify(key?claims(key,override):{})]);await c.query("set local time zone 'Asia/Ulaanbaatar'");await c.query('set local role '+(key?'authenticated':'anon'));};
 const actor=async(key,sql,args=[],override={})=>{const c=await connect();try{await c.query('begin');await setActor(c,key,override);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(key,name,args=[],override={})=>actor(key,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args,override).then(r=>r.rows[0].result);
 const clockIn=(key,request=randomUUID())=>rpc(key,'employee_attendance_clock_in',[request]);
 const clockOut=(key,id,request=randomUUID())=>rpc(key,'employee_attendance_clock_out',[id,request]);
 const state=key=>rpc(key,'employee_attendance_state');
 const history=(key,from=day,to=day,cursor=null,size=25)=>rpc(key,'employee_attendance_list',[from,to,cursor,size]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const invalid=fn=>assert.rejects(fn,e=>e.code==='22023');
 const role=async(name,codes,scopes={})=>rpc('owner','settings_save_role',[{name,description:'ISOLATED SYNTHETIC',permission_codes:codes,scopes}]);
 const assign=(key,id)=>rpc('owner','assign_user_role',[ids[key],id]);
 const tableRows=async()=>Object.fromEntries(await Promise.all(['attendance_sessions','attendance_requests'].map(async name=>[name,Number((await db.query('select count(*) n from momo_employee_private.'+name)).rows[0].n)])));
 const waitForAttendanceLock=async()=>{for(let attempt=0;attempt<100;attempt++){
  const waiting=(await db.query("select exists(select 1 from pg_stat_activity where query like '%select public.employee_attendance_clock%' and wait_event_type='Lock') waiting")).rows[0].waiting;
  if(waiting)return;await new Promise(resolve=>setTimeout(resolve,10));
 }assert.fail('Expected actual queued attendance RPC lock wait');};
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query(`create publication supabase_realtime;create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
   create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now(),deleted_at timestamptz,banned_until timestamptz);
   create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,not_after timestamptz);
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
   grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,anon,service_role;`);
  for(const name of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql','202609180004_create_custom_role.sql','202609250001_role_management.sql'])await db.query(await readFile(join(root,'supabase/migrations',name),'utf8'));
  await db.query('alter table public.profiles add column employment_start_date date');
  await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC attendance',randomUUID(),foreignOrg,'SYNTHETIC foreign',randomUUID()]);
  for(const[key,id]of Object.entries(ids)){
   const targetOrg=key==='foreign'?foreignOrg:org,department=key.startsWith('blank')?'':key==='employee2'?'Other':'Sales';
   await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values($1,$2,now(),$3,$4)',[id,key+'@example.invalid',JSON.stringify({organization_id:targetOrg}),JSON.stringify({first_name:'Synthetic '+key})]);
   await db.query('update public.profiles set department=$2,position=$3 where id=$1',[id,department,'Synthetic only']);
   await db.query("insert into auth.sessions(id,user_id,not_after) values($1,$2,now()+interval '1 hour')",[sessions[key],id]);
  }
  const admin=randomUUID(),foreignAdmin=randomUUID();
  for(const[id,targetOrg,name,system]of [[admin,org,'Admin',true],[foreignAdmin,foreignOrg,'Admin',true],[legacyManager,org,'Manager',true],[customRole,org,'SYNTHETIC restricted custom',false],[reviewerRole,org,'Meta App Reviewer',false]])await db.query('insert into public.roles(id,organization_id,name,is_system) values($1,$2,$3,$4)',[id,targetOrg,name,system]);
  await db.query("insert into public.permissions(code,module,description) values('social_inbox.read','social','Synthetic reviewer compatibility') on conflict do nothing");
  for(const[id,codes]of [[admin,['users.manage','users.read','settings.manage','reports.view']],[foreignAdmin,['users.manage','settings.manage']],[reviewerRole,['social_inbox.read']],[legacyManager,['leads.read']],[customRole,['leads.read']]])for(const code of codes)await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[id,code]);
  for(const[key,id]of [['owner',admin],['foreign',foreignAdmin],['employee',legacyManager],['employee2',legacyManager],['blankemployee',legacyManager],['custom',customRole],['reviewer',reviewerRole]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[ids[key],id]);
  for(const name of ['20261210071123_periodic_department_reports.sql','20261210090224_owner_settings_two_report_types.sql','20261210090643_employee_social_portal.sql','20261210095152_unified_employee_permissions.sql'])await db.query(await readFile(join(root,'supabase/migrations',name),'utf8'));
  const before={roles:(await db.query('select * from public.roles order by id')).rows,users:(await db.query('select * from public.user_roles order by user_id,role_id')).rows,grants:(await db.query('select * from public.role_permissions where role_id=$1 order by permission_code',[customRole])).rows};
  const migration=await readFile(join(root,'supabase/migrations/20261211000100_employee_attendance_clock.sql'),'utf8');
  await t.test('migration transaction rolls back exactly, preserves assignments/custom roles and applies only additive grants',async()=>{
   await db.query('begin');try{await db.query(migration);}finally{await db.query('rollback');}
   assert.equal((await db.query("select to_regclass('momo_employee_private.attendance_sessions') x")).rows[0].x,null);
   assert.deepEqual((await db.query('select * from public.roles order by id')).rows,before.roles);
   await db.query(migration);
   assert.deepEqual((await db.query('select * from public.roles order by id')).rows,before.roles);
   assert.deepEqual((await db.query('select * from public.user_roles order by user_id,role_id')).rows,before.users);
   assert.deepEqual((await db.query('select * from public.role_permissions where role_id=$1 order by permission_code',[customRole])).rows,before.grants);
   assert.equal(Number((await db.query("select count(*) n from public.role_permissions rp join public.roles r on r.id=rp.role_id where not r.is_system and rp.permission_code like 'social.attendance.%' and rp.permission_code<>'social.attendance.read'")).rows[0].n),0);
  });
  const sessionFix=await readFile(join(root,'supabase/migrations',LIVE_SESSION_MIGRATION),'utf8');
  await t.test('live-session and name-bound migration rolls back definitions/constraint and never changes authorization rows',async()=>{
   const definitions=async()=>({actor:(await db.query("select pg_get_functiondef('momo_employee_private.actor()'::regprocedure) body")).rows[0].body,
    attendance:(await db.query("select pg_get_functiondef('momo_employee_private.attendance_actor()'::regprocedure) body")).rows[0].body,
    constraint:(await db.query("select pg_get_constraintdef(oid) body from pg_constraint where conrelid='momo_employee_private.attendance_sessions'::regclass and conname='attendance_sessions_subject_name_check'")).rows[0].body});
   const rows=async()=>JSON.parse((await db.query("select json_build_object('roles',(select json_agg(r order by id) from public.roles r),'grants',(select json_agg(r order by role_id,permission_code) from public.role_permissions r),'scopes',(select json_agg(r order by role_id,permission_code) from public.role_permission_scopes r),'users',(select json_agg(r order by user_id,role_id) from public.user_roles r),'profiles',(select json_agg(r order by id) from public.profiles r),'owners',(select json_agg(r order by organization_id) from momo_reports_private.settings_owners r))::text value")).rows[0].value);
   const old=await definitions(),oldRows=await rows();await db.query('begin');try{await db.query(sessionFix);assert.match((await definitions()).constraint,/1001/);}finally{await db.query('rollback');}
   assert.deepEqual(await definitions(),old);assert.deepEqual(await rows(),oldRows);
   await db.query(sessionFix);assert.deepEqual(await rows(),oldRows);
   assert.equal((await db.query("select has_function_privilege('authenticated','momo_employee_private.require_live_session()','execute') allowed")).rows[0].allowed,true);
   for(const role of ['anon','service_role'])assert.equal((await db.query('select has_function_privilege($1,\'momo_employee_private.require_live_session()\',\'execute\') allowed',[role])).rows[0].allowed,false);
   assert.equal(Number((await db.query("select count(*) n from pg_policies where schemaname='public' and policyname='employee_live_session_required' and permissive='RESTRICTIVE' and cmd='ALL' and roles=array['authenticated']::name[]")).rows[0].n),7);
   assert.equal((await db.query("select p.prosecdef and p.prorettype='boolean'::regtype and n.nspname='momo_employee_private' protected from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid='momo_employee_private.require_live_session()'::regprocedure")).rows[0].protected,true);
   assert.equal(Number((await db.query("select count(*) n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=any($1::text[]) and c.relrowsecurity",[['organizations','profiles','permissions','roles','role_permissions','user_roles','role_permission_scopes']])).rows[0].n),7);
  });
  presets=Object.fromEntries((await rpc('owner','settings_role_context')).presets.map(r=>[r.preset,r]));
  for(const[key,preset]of [['head','department_head'],['blankhead','department_head'],['manager','manager'],['director','director'],['finance','finance'],['developer','developer']])await assign(key,presets[preset].id);
  day=(await db.query("select (now() at time zone 'Asia/Ulaanbaatar')::date::text d")).rows[0].d;
  await t.test('preset scopes, future presets, own-only clock validation and Owner/payroll separation remain exact',async()=>{
   for(const[preset,scope]of [['head','department'],['manager','department'],['director','organization'],['finance','own'],['developer','own'],['employee','own'],['roleless','own']]){
    const ctx=await rpc(preset,'employee_social_context');assert.equal(ctx.scopes['social.attendance.actual.read'],scope);assert.equal(ctx.scopes['social.attendance.clock'],'own');
   }
   const settings=await rpc('owner','settings_role_context');assert.deepEqual(settings.permissions.find(p=>p.code==='social.attendance.clock').scope_options,['own']);
   await invalid(()=>role('SYNTHETIC bad clock',['social.attendance.clock'],{'social.attendance.clock':'organization'}));
   await assert.rejects(()=>db.query("update public.role_permission_scopes set scope='department' where role_id=$1 and permission_code='social.attendance.clock'",[presets.employee.id]),e=>e.code==='23514');
   const futureOrg=randomUUID();await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[futureOrg,'SYNTHETIC future',randomUUID()]);await db.query('select momo_employee_private.seed_presets($1)',[futureOrg]);
   const future=(await db.query("select r.preset_key,s.permission_code,s.scope from public.roles r join public.role_permission_scopes s on s.role_id=r.id where r.organization_id=$1 and s.permission_code in('social.attendance.clock','social.attendance.actual.read')",[futureOrg])).rows;
   assert.equal(future.length,14);assert.ok(future.filter(r=>r.permission_code.endsWith('.clock')).every(r=>r.scope==='own'));assert.equal(future.find(r=>r.preset_key==='manager'&&r.permission_code.endsWith('.read')).scope,'department');
   for(const key of ['developer','owner']){const ctx=await rpc(key,'employee_social_context');assert.equal(ctx.capabilities.includes('social.payroll.prepare'),false);assert.equal(ctx.capabilities.includes('social.payroll.publish'),false);}
   await denied(()=>rpc('director','settings_role_context'));assert.equal((await rpc('owner','settings_role_context')).is_owner,true);
  });
  await t.test('anonymous, reviewer, inactive, banned, expired, missing and mismatched live sessions fail closed',async()=>{
   await denied(()=>rpc(null,'employee_attendance_state'));await denied(()=>clockIn('reviewer'));assert.equal(await rpc('reviewer','has_permission',['social_inbox.read']),true);
   await db.query("update public.profiles set status='disabled' where id=$1",[ids.disabled]);await denied(()=>state('disabled'));
   await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[ids.banned]);await denied(()=>state('banned'));
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.expired]);await denied(()=>state('expired'));
   for(const override of [{session_id:randomUUID()},{session_id:sessions.employee2},{session_id:null},{session_id:'bad'},{exp:1},{exp:null}])await denied(()=>rpc('employee','employee_attendance_state',[],override));
   await denied(()=>state('custom'));await invalid(()=>clockIn('employee',null));await invalid(()=>clockOut('employee',null));
  });
  let original,newOpen,startRequest=randomUUID(),stopRequest=randomUUID();
  await t.test('concurrent starts, operation retries, duplicate stops and old-target retries never change a later interval',async()=>{
   const beforeRows=await tableRows();const started=await Promise.all([clockIn('employee',startRequest),clockIn('employee',startRequest)]);
   assert.equal(started.filter(r=>r.replayed).length,1);assert.equal(started[0].session.id,started[1].session.id);original=started[0].session;
   assert.deepEqual(Object.keys(original).sort(),['id','user_id','subject_name','subject_department','started_at','ended_at','status','version','elapsed_seconds'].sort());assert.equal(original.status,'open');assert.equal(original.version,1);
   const extra=await Promise.all([clockIn('employee'),clockIn('employee')]);assert.ok(extra.every(r=>r.session.id===original.id&&r.outcome==='already_open'));
   assert.equal((await tableRows()).attendance_sessions,beforeRows.attendance_sessions+1);
   const stopped=await Promise.all([clockOut('employee',original.id,stopRequest),clockOut('employee',original.id,stopRequest)]);assert.equal(stopped.filter(r=>r.replayed).length,1);assert.equal(stopped[0].session.version,2);assert.ok(Date.parse(stopped[0].session.ended_at)>=Date.parse(original.started_at));
   newOpen=(await clockIn('employee')).session;assert.notEqual(newOpen.id,original.id);
   const oldStart=await clockIn('employee',startRequest);assert.equal(oldStart.session.id,original.id);assert.equal(oldStart.session.status,'closed');assert.equal(oldStart.replayed,true);
   assert.equal((await clockOut('employee',original.id,stopRequest)).replayed,true);assert.equal((await clockOut('employee',original.id)).outcome,'already_closed');assert.equal((await state('employee')).current_session.id,newOpen.id);
   await invalid(()=>clockOut('employee',original.id,startRequest));
   assert.equal(Number((await db.query("select count(*) n from momo_employee_private.audit where kind='attendance' and record_id=$1",[original.id])).rows[0].n),2);
  });
  await t.test('only own sessions mutate, direct tables/helpers deny access and client timestamp inputs have no endpoint',async()=>{
   const foreign=(await clockIn('foreign')).session;
   for(const key of ['head','director','owner','employee2']){await denied(()=>clockOut(key,newOpen.id));await denied(()=>clockOut(key,foreign.id));}
   for(const key of ['owner','director','employee'])for(const name of ['attendance_sessions','attendance_requests'])await denied(()=>actor(key,'select * from momo_employee_private.'+name));
   await denied(()=>actor('employee',"select momo_employee_private.attendance_actor()"));
   await denied(()=>actor('employee',"update momo_employee_private.attendance_sessions set started_at=now() where id=$1",[newOpen.id]));
   assert.equal(Number((await db.query("select count(*) n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'employee_attendance_%' and p.prosecdef")).rows[0].n),0);
  });
  await t.test('scoped history honors snapshot department, blank departments, custom grants and independent payroll/directory scopes',async()=>{
   const other=(await clockIn('employee2')).session,blank=(await clockIn('blankemployee')).session,finance=(await clockIn('finance')).session;
   await clockIn('head');await clockIn('blankhead');
   assert.ok((await history('employee')).items.every(r=>r.user_id===ids.employee));
   const headRows=(await history('head')).items;assert.ok(headRows.some(r=>r.id===newOpen.id));assert.ok(!headRows.some(r=>r.id===other.id||r.id===blank.id));
   assert.ok((await history('blankhead')).items.every(r=>r.user_id===ids.blankhead));
   assert.ok((await history('finance')).items.every(r=>r.user_id===ids.finance));assert.ok((await history('director')).items.some(r=>r.id===other.id));assert.ok(!(await history('director')).items.some(r=>r.user_id===ids.foreign));
   const reader=await role('SYNTHETIC actual reader',['social.attendance.actual.read','social.payroll.read','social.directory.read'],{'social.attendance.actual.read':'organization','social.payroll.read':'own','social.directory.read':'own'});await assign('custom',reader.id);
   assert.equal((await state('custom')).current_session,null);await denied(()=>clockIn('custom'));assert.ok((await history('custom')).items.some(r=>r.id===other.id));
   const ctx=await rpc('custom','employee_social_context');assert.equal(ctx.members.length,1);assert.equal(ctx.scopes['social.payroll.read'],'own');
   await rpc('owner','settings_update_employee',[{id:ids.employee,department:'Other',first_name:'Synthetic renamed'}]);
   const historical=(await history('head')).items.find(r=>r.id===newOpen.id);assert.equal(historical.subject_department,'Sales');assert.equal(historical.subject_name,newOpen.subject_name);
   await clockOut('employee',newOpen.id);const moved=(await clockIn('employee')).session;assert.equal(moved.subject_department,'Other');assert.ok(!(await history('head')).items.some(r=>r.id===moved.id));
   await rpc('owner','settings_update_employee',[{id:ids.employee,status:'disabled'}]);assert.ok((await history('head')).items.some(r=>r.id===newOpen.id));await denied(()=>state('employee'));
   await rpc('owner','settings_update_employee',[{id:ids.employee,status:'active'}]);assert.equal(finance.subject_department,'Sales');
  });
  await t.test('start-date range, midnight interval and keyset cursor preserve all microseconds with no duplicates',async()=>{
   const user=ids.roleless,inserted=[],starts=[];
   for(const [start,end]of [['2026-12-09T15:59:59.999999Z','2026-12-09T16:01:00.000001Z'],['2026-12-09T16:00:00.123455Z','2026-12-09T16:00:01.123455Z'],['2026-12-09T16:00:00.123456Z','2026-12-10T17:00:00.123456Z'],['2026-12-09T16:00:00.123457Z','2026-12-09T16:00:01.123457Z'],['2026-12-09T16:00:00.123456Z','2026-12-09T16:00:02.123456Z']]){
    const id=randomUUID();inserted.push(id);starts.push(start);await db.query('insert into momo_employee_private.attendance_sessions(id,organization_id,user_id,subject_name,subject_department,started_at,ended_at,version) values($1,$2,$3,$4,$5,$6,$7,2)',[id,org,user,'Synthetic midnight','Sales',start,end]);
   }
   let cursor=null,items=[];do{const page=await history('roleless','2026-12-10','2026-12-10',cursor,1);items.push(...page.items);cursor=page.next_cursor;if(cursor)assert.match(cursor.started_at,/\.12345[567]Z$/);}while(cursor);
   const expected=inserted.map((id,i)=>({id,start:starts[i]})).slice(1).sort((a,b)=>b.start.localeCompare(a.start)||b.id.localeCompare(a.id)).map(r=>r.id);
   assert.deepEqual(items.map(r=>r.id),expected);assert.equal(new Set(items.map(r=>r.id)).size,4);assert.equal(items.find(r=>r.id===inserted[2]).elapsed_seconds,90000);
   for(const args of [[null,'2026-12-10',null,25],['2026-12-10','2026-12-09',null,25],['2026-12-01','2027-01-01',null,25],['2026-12-10','2026-12-10',null,0],['2026-12-10','2026-12-10',{started_at:null,id:randomUUID()},25],['2026-12-10','2026-12-10',{started_at:'infinity',id:randomUUID()},25]])await invalid(()=>rpc('roleless','employee_attendance_list',args));
  });
  await t.test('queued organization authority revocation is checked after acquiring shared lock',async()=>{
   revocableRole=await role('SYNTHETIC revocable',['social.attendance.clock','social.attendance.actual.read'],{'social.attendance.clock':'own','social.attendance.actual.read':'own'});await assign('revoked',revocableRole.id);
   const blocker=await connect();let queued;try{await blocker.query('begin');await blocker.query('select pg_advisory_xact_lock(hashtextextended($1,110))',[org]);
    queued=clockIn('revoked').then(()=>({denied:false}),e=>({denied:e.code==='42501'}));
    await waitForAttendanceLock();await setActor(blocker,'owner');await blocker.query('select public.settings_save_role($1)',[{id:revocableRole.id,name:revocableRole.name,permission_codes:['social.attendance.actual.read'],scopes:{'social.attendance.actual.read':'own'}}]);await blocker.query('commit');assert.equal((await queued).denied,true);
   }finally{await blocker.query('rollback');await blocker.end();}
   assert.equal(Number((await db.query('select count(*) n from momo_employee_private.attendance_sessions where user_id=$1',[ids.revoked])).rows[0].n),0);
  });
  await t.test('authority is refreshed again after a blocked attendance row lock, including privileged out-of-band revocation',async()=>{
   await rpc('owner','settings_save_role',[{id:revocableRole.id,name:revocableRole.name,permission_codes:['social.attendance.clock','social.attendance.actual.read'],scopes:{'social.attendance.clock':'own','social.attendance.actual.read':'own'}}]);
   const open=(await clockIn('revoked')).session,request=randomUUID(),blocker=await connect();
   try{await blocker.query('begin');await blocker.query('select id from momo_employee_private.attendance_sessions where id=$1 for update',[open.id]);
    const queued=clockOut('revoked',open.id,request).then(()=>false,e=>e.code==='42501');await waitForAttendanceLock();
    // Synthetic superuser change deliberately bypasses the normal exclusive
    // organization lock. The after-record-lock reread must still fail closed.
    await db.query("delete from public.role_permissions where role_id=$1 and permission_code='social.attendance.clock'",[revocableRole.id]);await blocker.query('commit');assert.equal(await queued,true);
   }finally{await blocker.query('rollback');await blocker.end();}
   assert.equal((await db.query('select ended_at from momo_employee_private.attendance_sessions where id=$1',[open.id])).rows[0].ended_at,null);
   assert.equal(Number((await db.query('select count(*) n from momo_employee_private.attendance_requests where request_id=$1',[request])).rows[0].n),0);
  });
  await t.test('queued profile disable and Auth session removal deny writes after their row locks release',async()=>{
   await assign('revoked',presets.employee.id);
   for(const kind of ['profile','session']){
    const blocker=await connect();try{await blocker.query('begin');await blocker.query(kind==='profile'?'select id from public.profiles where id=$1 for update':'select id from auth.sessions where id=$1 for update',[kind==='profile'?ids.revoked:sessions.revoked]);
     const queued=clockIn('revoked').then(()=>false,e=>e.code==='42501');await waitForAttendanceLock();
     await blocker.query(kind==='profile'?"update public.profiles set status='disabled' where id=$1":'delete from auth.sessions where id=$1',[kind==='profile'?ids.revoked:sessions.revoked]);await blocker.query('commit');assert.equal(await queued,true);
    }finally{await blocker.query('rollback');await blocker.end();}
    await db.query("update public.profiles set status='active' where id=$1",[ids.revoked]);
   }
  });
  await t.test('all already-valid Settings names clock successfully without truncation, including1001-character full name',async()=>{
   const first='A'.repeat(500),last='B'.repeat(500);const saved=await rpc('owner','settings_update_employee',[{id:ids.roleless,first_name:first,last_name:last}]);
   assert.equal(saved.first_name,first);assert.equal(saved.last_name,last);
   const start=await clockIn('roleless');assert.equal(start.session.subject_name,last+' '+first);assert.equal(start.session.subject_name.length,1001);
   const stop=await clockOut('roleless',start.session.id);assert.equal(stop.session.subject_name,start.session.subject_name);
  });
  await t.test('deleted Finance and Owner sessions immediately deny generic payroll, Social mutations and Settings as well as attendance',async()=>{
   const tables=['organizations','profiles','permissions','roles','role_permissions','user_roles','role_permission_scopes'];
   for(const table of tables){assert.ok(Number((await actor('owner','select count(*) n from public.'+table)).rows[0].n)>0);await actor('employee','select count(*) n from public.'+table);}
   assert.equal(Number((await actor('employee','select count(*) n from public.profiles where id=$1',[ids.employee])).rows[0].n),1);
   const draft=await rpc('finance','employee_social_save',['payroll',{user_id:ids.roleless,period:'2026-11',base_amount:123.45,additions:0,deductions:0}]);
   assert.ok((await rpc('finance','employee_social_list',['payroll'])).some(r=>r.id===draft.id));
   await db.query('delete from auth.sessions where id=$1',[sessions.finance]);
   for(const[name,args]of [['employee_social_context',[]],['employee_social_list',['payroll']],['employee_social_save',['payroll',{id:draft.id,version:1,status:'published'}]],['employee_attendance_state',[]]])await denied(()=>rpc('finance',name,args));
   await db.query('delete from auth.sessions where id=$1',[sessions.owner]);
   for(const table of tables)await denied(()=>actor('owner','select * from public.'+table));
   for(const[name,args]of [['settings_role_context',[]],['settings_save_role',[{name:'Synthetic denied',permission_codes:[],scopes:{}}]],['settings_update_employee',[{id:ids.roleless,position:'Denied'}]],['assign_user_role',[ids.roleless,presets.director.id]],['employee_social_context',[]]])await denied(()=>rpc('owner',name,args));
   assert.equal((await db.query('select data->>\'status\' status from momo_employee_private.records where id=$1',[draft.id])).rows[0].status,'draft');
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
