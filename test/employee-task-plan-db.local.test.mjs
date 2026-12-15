// Same task store, synthetic users, loopback-only PostgreSQL. No hosted writes.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN,migration='20261214124740_employee_task_progress_weekly_plan.sql',hierarchy='20261214081728_department_permission_delegation.sql';
test('task progress and weekly plan stay in existing store with current team/session authorization',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),org=randomUUID(),foreignOrg=randomUUID(),u=Object.fromEntries(['owner','director','manager','head','employee','outsider','otherDepartment','foreignOwner'].map(k=>[k,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const save=(user,payload)=>rpc(user,'employee_social_save',['task',payload]),week=user=>rpc(user,'employee_task_week',['2026-12-14']),denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const definition=s=>db.query('select pg_get_functiondef($1::regprocedure) value',[s]).then(r=>r.rows[0].value);
 let task,otherTask,outsideTask,legacyDone,before,definitions;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Task Plan',randomUUID()]);
  for(const[k,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreignOwner'?foreignOrg:org}]);await db.query('update public.profiles set first_name=$2,department=$3 where id=$1',[id,'SYNTHETIC '+k,k==='otherDepartment'?'Other':'Sales']);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const roles=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows,adminRole=roles.find(r=>r.name==='Admin').id;
  for(const[k,preset]of[['owner',null],['director','director'],['manager','manager'],['head','department_head'],['employee','employee'],['outsider','employee'],['otherDepartment','employee']])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u[k],preset?roles.find(r=>r.preset_key===preset).id:adminRole]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreignOwner,foreignOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreignOwner]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query(await readFile(join(dir,file),'utf8'));
  const taskCodes=['social.tasks.read','social.tasks.create','social.tasks.update','social.tasks.assign','social.tasks.assign_heads'];
  for(const code of taskCodes){await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2) on conflict do nothing',[adminRole,code]);await db.query("insert into public.role_permission_scopes(role_id,permission_code,scope) values($1,$2,'organization') on conflict(role_id,permission_code) do update set scope='organization'",[adminRole,code]);}
  await rpc(u.owner,'settings_save_delegation',[{principal_id:u.manager,allowed_codes:taskCodes,departments:['Sales'],employee_ids:[]}]);
  await rpc(u.manager,'settings_save_delegation',[{principal_id:u.head,allowed_codes:taskCodes.filter(c=>c!=='social.tasks.assign_heads'),departments:['Sales'],employee_ids:[u.employee]}]);
  task=await save(u.head,{title:'SYNTHETIC team task',assignee_id:u.employee,due_date:'2026-12-16',status:'planned'});
  outsideTask=await save(u.director,{title:'SYNTHETIC outside team',assignee_id:u.outsider,due_date:'2026-12-16',status:'planned'});
  otherTask=await save(u.director,{title:'SYNTHETIC other department',assignee_id:u.otherDepartment,due_date:'2026-12-16',status:'planned'});
  legacyDone=await save(u.director,{title:'SYNTHETIC old done unknown date',assignee_id:u.employee,due_date:'2026-12-10',status:'done'});
  before=(await db.query('select * from momo_employee_private.records order by id')).rows;
  const signatures=['momo_employee_private.can_assign(jsonb,jsonb)','momo_employee_private.visible(jsonb,momo_employee_private.records)','momo_employee_private.save(text,jsonb)','momo_employee_private.export_record(momo_employee_private.records)','momo_employee_private.context()'];definitions=new Map(await Promise.all(signatures.map(async s=>[s,await definition(s)])));
  await t.test('additive install/rollback preserves all existing tasks and protected baseline ACL',async()=>{
   const sql=await readFile(join(dir,migration),'utf8');await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual((await db.query('select * from momo_employee_private.records order by id')).rows,before);
   await db.query(sql);assert.deepEqual((await db.query('select * from momo_employee_private.records order by id')).rows,before);
   const p=(await db.query("select relrowsecurity rls,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') api,has_table_privilege('service_role',oid,'SELECT') service from pg_class where oid='momo_employee_private.task_plan_baselines'::regclass")).rows[0];assert.deepEqual(p,{rls:true,api:false,service:false});
   assert.equal((await rpc(u.employee,'employee_social_context')).task_progress_supported,true);
  });
  await t.test('non-task posts keep the same validated persistence contract',async()=>{
   const post=await rpc(u.employee,'employee_social_save',['post',{title:'SYNTHETIC unchanged post workflow',body:'No task fields here'}]);
   assert.equal(Object.hasOwn(post,'progress_percent'),false);assert.equal(Object.hasOwn(post,'completed_at'),false);
   const changed=await rpc(u.employee,'employee_social_save',['post',{id:post.id,version:post.version,body:'SYNTHETIC edited post'}]);assert.equal(changed.version,post.version+1);assert.equal(changed.body,'SYNTHETIC edited post');
  });
  await t.test('assignee progress persists, completion timestamp is real, optimistic conflict rejected',async()=>{
   task=await save(u.employee,{id:task.id,version:task.version,status:'in_progress',progress_percent:45});assert.equal(task.progress_percent,45);
   assert.equal((await rpc(u.employee,'employee_social_list',['task'])).find(r=>r.id===task.id).progress_percent,45);
   await assert.rejects(()=>save(u.employee,{id:task.id,version:1,status:'done'}),e=>e.code==='40001');
   for(const progress of[-1,101,1.5,'50',null])await assert.rejects(()=>save(u.employee,{id:task.id,version:task.version,progress_percent:progress}),e=>e.code==='22023');
   await denied(()=>save(u.employee,{id:task.id,version:task.version,title:'Cannot rewrite supervisor title',progress_percent:60}));
   await assert.rejects(()=>save(u.employee,{id:task.id,version:task.version,completed_at:'2026-12-10'}),e=>e.code==='22023');
   task=await save(u.employee,{id:task.id,version:task.version,status:'done'});assert.equal(task.progress_percent,100);assert.ok(Date.parse(task.completed_at)>Date.now()-60000);
   const old=(await rpc(u.employee,'employee_social_list',['task'])).find(r=>r.id===legacyDone.id);assert.equal(old.progress_percent,100);assert.equal(old.completed_at,null);
  });
  await t.test('Director organization Manager department Head delegated team Employee own lists and mutations',async()=>{
   const ids=async user=>(await rpc(user,'employee_social_list',['task'])).map(r=>r.id);
   assert.ok((await ids(u.director)).includes(otherTask.id));assert.ok(!(await ids(u.manager)).includes(otherTask.id));assert.ok((await ids(u.manager)).includes(outsideTask.id));
   assert.ok(!(await ids(u.head)).includes(outsideTask.id));assert.ok(!(await ids(u.employee)).includes(outsideTask.id));assert.ok((await ids(u.employee)).includes(task.id));
   await denied(()=>save(u.head,{title:'Outside delegated team',assignee_id:u.outsider}));await denied(()=>save(u.manager,{title:'Other department',assignee_id:u.otherDepartment}));
   await denied(()=>save(u.head,{id:outsideTask.id,version:outsideTask.version,status:'done'}));
   const foreign=await week(u.foreignOwner);assert.equal(foreign.summary.total,0);await denied(()=>rpc(null,'employee_task_week',['2026-12-14'],'anon'));
  });
  await t.test('weekly reports use same scope and real old/completion/due dates without fabricating progress',async()=>{
   const previous=await save(u.employee,{title:'SYNTHETIC previous plan',due_date:'2026-12-09',status:'in_progress'});
   const next=await save(u.employee,{title:'SYNTHETIC next plan',due_date:'2026-12-23',status:'planned',progress_percent:0});
   await db.query("update momo_employee_private.records set data=data-'progress_percent' where id=$1",[previous.id]);
   const boundary=await save(u.employee,{title:'SYNTHETIC UTC Sunday Mongolian Monday completion',due_date:'2026-12-23',status:'done'});
   await db.query("update momo_employee_private.records set data=data||jsonb_build_object('completed_at','2026-12-13T16:30:00Z') where id=$1",[boundary.id]);
   const future=await save(u.employee,{title:'SYNTHETIC future completion invalid history',due_date:'2026-12-23',status:'done'});
   await db.query("update momo_employee_private.records set data=data||jsonb_build_object('completed_at','2026-12-20T12:00:00Z') where id=$1",[future.id]);
   const w=await week(u.employee);assert.equal(w.week_start,'2026-12-14');assert.equal(w.week_end,'2026-12-20');assert.ok(w.current.some(r=>r.id===task.id));assert.ok(w.previous.some(r=>r.id===previous.id));assert.ok(w.next.some(r=>r.id===next.id));
   assert.equal(w.previous.find(r=>r.id===previous.id).progress_percent,null);assert.equal(w.current.some(r=>r.id===outsideTask.id),false);assert.equal(w.current.some(r=>r.id===boundary.id),true);assert.equal(w.current.some(r=>r.id===previous.id),true);assert.ok(w.summary.overdue>=1);assert.ok(w.summary.completed_in_period>=1);assert.equal(w.previous_summary.completed_in_period,0);assert.ok(w.previous_summary.unknown_completion_date>=1);assert.equal(w.current.some(r=>r.id===future.id),false);
   assert.equal((await week(u.head)).current.some(r=>r.id===outsideTask.id),false);assert.equal((await week(u.manager)).current.some(r=>r.id===otherTask.id),false);assert.equal((await week(u.director)).current.some(r=>r.id===otherTask.id),true);
   await assert.rejects(()=>rpc(u.employee,'employee_task_week',['2026-12-15']),e=>e.code==='22023');
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.employee)]);await denied(()=>week(u.employee));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.employee)]);
  });
  await t.test('exact code rollback retains later progress, timestamps, tasks and audit',async()=>{
   const rows=(await db.query('select * from momo_employee_private.records order by id')).rows,audit=(await db.query('select * from momo_employee_private.audit order by id')).rows;
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   for(const[s,body]of definitions)assert.equal(await definition(s),body);
   assert.deepEqual((await db.query('select * from momo_employee_private.records order by id')).rows,rows);assert.deepEqual((await db.query('select * from momo_employee_private.audit order by id')).rows,audit);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});

