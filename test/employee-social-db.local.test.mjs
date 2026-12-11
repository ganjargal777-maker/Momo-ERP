// All fixtures are synthetic in a fresh owned loopback-only PG15 container.
// This test never reads .env, hosted credentials, or production business rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG_IMAGE_TAG,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims,LIVE_SESSION_MIGRATION} from './helpers/employee-auth-sessions.mjs';
const liveSessions=new Map();

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const major=Number(process.env.MOMO_EMPLOYEE_PG_MAJOR||15);
test('employee Social: tenant, role, private payroll and workflow guards in real local PG'+major,
  {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required for isolated synthetic DB':false,timeout:180000},async t=>{
  let cluster,admin;
  const org=randomUUID(),foreignOrg=randomUUID();
  const users=Object.fromEntries(['employee','finance','head','manager','director','developer','head2','employee2','foreign','disabled','reviewer'].map(k=>[k,randomUUID()]));
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
  const actor=async(user,sql,values=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,liveSessions);await c.query('set local role '+role);const r=await c.query(sql,values);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
  const rpc=async(user,name,args=[],role='authenticated')=>(await actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role)).rows[0].value;
  const context=user=>rpc(user,'employee_social_context');
  const list=(user,kind)=>rpc(user,'employee_social_list',[kind]);
  const save=(user,kind,payload)=>rpc(user,'employee_social_save',[kind,payload]);
  const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
  const invalid=fn=>assert.rejects(fn,e=>e.code==='22023');
  let post,task,leave,payroll,schedule,event;
  try{
    assert.ok([15,17].includes(major),'Only pinned local PG15/17 images are allowed');
    cluster=await startDockerPostgres15({dockerBin,dockerHost:process.env.MOMO_LOCAL_DOCKER_HOST,imageTag:major===17?LOCAL_PG17_IMAGE_TAG:LOCAL_PG_IMAGE_TAG,expectedMajor:major});admin=await connect();
    await admin.query('create publication supabase_realtime');
    await admin.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
    await installEmployeeAuthSessionFixture(admin);
    for(const file of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql'])await admin.query(await readFile(join(root,'supabase/migrations',file),'utf8'));
    await admin.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC Social org',randomUUID(),foreignOrg,'SYNTHETIC other org',randomUUID()]);
    for(const[name,id]of Object.entries(users)){
      await admin.query('insert into auth.users(id,email,raw_app_meta_data,raw_user_meta_data,email_confirmed_at) values($1,$2,$3,$4,now())',[id,name+'@example.invalid',JSON.stringify({organization_id:name==='foreign'?foreignOrg:org}),JSON.stringify({first_name:'SYNTHETIC '+name})]);
      await admin.query("update public.profiles set department=$2,position='SYNTHETIC position',status=$3 where id=$1",[id,['head2','employee2'].includes(name)?'Other':'Sales',name==='disabled'?'disabled':'active']);
      await createEmployeeAuthSession(admin,id,liveSessions);
    }
    const adminRole=randomUUID();await admin.query("insert into public.roles(id,organization_id,name,is_system) values($1,$2,'Admin',true);",[adminRole,org]);
    await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'users.manage')",[adminRole]);
    await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users.developer,adminRole]);
    const reviewerRole=randomUUID();
    await admin.query("insert into public.roles(id,organization_id,name,is_system) values($1,$2,'Meta App Reviewer',false)",[reviewerRole,org]);
    await admin.query("insert into public.permissions(code,module,description) values('social_inbox.read','social','Synthetic legacy Messenger reviewer permission') on conflict do nothing");
    await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'social_inbox.read')",[reviewerRole]);
    await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users.reviewer,reviewerRole]);
    const migration=(await readdir(join(root,'supabase/migrations'))).find(n=>n.endsWith('_employee_social_portal.sql'));
    assert.ok(migration);const sql=await readFile(join(root,'supabase/migrations',migration),'utf8');
    await t.test('migration is additive and rollback preserves prior roles/data',async()=>{
      const before=(await admin.query('select * from public.user_roles')).rows;
      await admin.query('begin');try{await admin.query(sql);assert.equal((await admin.query("select to_regclass('momo_employee_private.records')::text name")).rows[0].name,'momo_employee_private.records');}finally{await admin.query('rollback');}
      assert.equal((await admin.query("select to_regnamespace('momo_employee_private')::text name")).rows[0].name,null);
      assert.deepEqual((await admin.query('select * from public.user_roles')).rows,before);
    });
    await admin.query(sql);
    for(const[name,role,dept]of [['finance','finance','Sales'],['head','department_head','Sales'],['manager','manager','Sales'],['director','director',''],['head2','department_head','Other']]){
      await admin.query('insert into momo_employee_private.memberships(user_id,organization_id,role_code,department_name,assigned_by) values($1,$2,$3,$4,$5)',[users[name],org,role,dept,users.developer]);
    }
    await t.test('every active employee enters without role; directory is narrow and tenant bound',async()=>{
      const c=await context(users.employee);assert.equal(c.actor.role,'employee');assert.ok(c.capabilities.includes('social.posts.write'));assert.ok(c.capabilities.includes('social.events.write'));
      assert.equal(c.members.length,8);assert.equal(c.members.some(m=>m.id===users.foreign||m.id===users.disabled||m.id===users.reviewer),false);
      for(const m of c.members){assert.deepEqual(Object.keys(m).sort(),['department','id','name','position','role']);}
      assert.equal((await context(users.developer)).actor.role,'developer');assert.equal((await context(users.director)).actor.role,'director');
      await denied(()=>context(users.disabled));await denied(()=>rpc(null,'employee_social_context',[],'anon'));await denied(()=>context(null));
    });
    await t.test('external Meta App Reviewer retains Messenger review but never enters internal Social',async()=>{
      assert.equal((await actor(users.reviewer,"select public.has_permission('social_inbox.read') allowed")).rows[0].allowed,true);
      await denied(()=>context(users.reviewer));
      for(const kind of ['post','task','event','leave','schedule','payroll'])await denied(()=>list(users.reviewer,kind));
      await denied(()=>save(users.reviewer,'post',{title:'External identity',body:'Forbidden'}));
      await invalid(()=>rpc(users.developer,'employee_social_assign_role',[users.reviewer,'employee','Sales']));
      assert.equal((await context(users.employee)).members.some(m=>m.id===users.reviewer),false);
    });
    await t.test('org posts/events persist, foreign edits denied and version conflicts fail',async()=>{
      post=await save(users.employee,'post',{title:'SYNTHETIC post',body:'<script>not executed by DB</script>'});assert.equal(post.version,1);
      assert.equal((await list(users.head,'post')).length,1);assert.deepEqual(await list(users.foreign,'post'),[]);
      await denied(()=>save(users.foreign,'post',{id:post.id,version:post.version,title:'foreign'}));
      await denied(()=>save(users.head,'post',{id:post.id,version:post.version,title:'not author'}));
      const outcomes=await Promise.allSettled([save(users.employee,'post',{id:post.id,version:1,title:'first'}),save(users.employee,'post',{id:post.id,version:1,title:'second'})]);
      assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'40001');
      event=await save(users.employee,'event',{title:'Synthetic meeting',starts_at:'2026-12-20T10:00:00+08:00',ends_at:'2026-12-20T11:00:00+08:00',location:'Local room',description:''});assert.ok(event.id);
      await invalid(()=>save(users.employee,'event',{title:'Invalid',starts_at:'2026-12-20T11:00:00+08:00',ends_at:'2026-12-20T10:00:00+08:00'}));
      await invalid(()=>save(users.employee,'post',{title:'No body',body:'',organization_id:foreignOrg}));
    });
    await t.test('task assignment follows rank/department; assignee edits status only',async()=>{
      task=await save(users.head,'task',{title:'Synthetic task',description:'Safe fixture',assignee_id:users.employee,due_date:'2026-12-20',status:'planned'});
      await denied(()=>save(users.head,'task',{title:'Other dept',assignee_id:users.employee2}));
      await denied(()=>save(users.head,'task',{title:'Assign peer',assignee_id:users.head2}));
      await denied(()=>save(users.employee,'task',{title:'Assign boss',assignee_id:users.head}));
      assert.ok((await save(users.manager,'task',{title:'Assign other head',assignee_id:users.head2})).id);
      await denied(()=>save(users.manager,'task',{title:'Other employee',assignee_id:users.employee2}));
      await invalid(()=>save(users.director,'task',{title:'Foreign target',assignee_id:users.foreign}));
      await denied(()=>save(users.employee,'task',{id:task.id,version:task.version,title:'Alter supervisor task'}));
      task=await save(users.employee,'task',{id:task.id,version:task.version,status:'in_progress'});assert.equal(task.status,'in_progress');
      const own=await save(users.employee,'task',{title:'Personal todo'});assert.equal(own.assignee_id,users.employee);
      await invalid(()=>save(users.employee,'task',{title:'Invalid null status',status:null}));
      await invalid(()=>save(users.employee,'task',{title:'Infinite due date',due_date:'infinity'}));
      await invalid(()=>save(users.employee,'task',{title:'Numeric due date',due_date:20261220}));
      await invalid(()=>save(users.employee,'task',{title:null}));
      assert.equal((await list(users.employee2,'task')).length,0);
    });
    await t.test('own leave requests are private and approval cannot be self/cross-department',async()=>{
      leave=await save(users.employee,'leave',{starts_on:'2026-12-20',ends_on:'2026-12-21',reason:'SYNTHETIC request'});assert.equal(leave.user_id,users.employee);
      assert.equal((await list(users.head,'leave')).length,1);assert.equal((await list(users.finance,'leave')).length,0);assert.equal((await list(users.developer,'leave')).length,0);
      await denied(()=>save(users.employee,'leave',{id:leave.id,version:leave.version,status:'approved'}));
      await denied(()=>save(users.head2,'leave',{id:leave.id,version:leave.version,status:'approved'}));
      leave=await save(users.head,'leave',{id:leave.id,version:leave.version,status:'approved'});assert.equal(leave.decided_by,users.head);
      const self=await save(users.head,'leave',{starts_on:'2026-12-20',ends_on:'2026-12-21',reason:'Own head request'});
      await denied(()=>save(users.head,'leave',{id:self.id,version:self.version,status:'approved'}));
      assert.equal((await save(users.manager,'leave',{id:self.id,version:self.version,status:'approved'})).status,'approved');
      await denied(()=>save(users.director,'leave',{user_id:users.employee2,starts_on:'2026-12-20',ends_on:'2026-12-21',reason:'On behalf'}));
      await invalid(()=>save(users.employee,'leave',{starts_on:'2026-12-20',ends_on:'2026-12-21',reason:'Null status',status:null}));
      await invalid(()=>save(users.employee,'leave',{starts_on:null,ends_on:'2026-12-21',reason:'Null start'}));
      await invalid(()=>save(users.employee,'leave',{starts_on:'2026-12-20',ends_on:'2026-12-21',reason:null}));
    });
    await t.test('head/manager schedule own department, employee cannot change schedule',async()=>{
      schedule=await save(users.head,'schedule',{user_id:users.employee,work_date:'2026-12-20',starts_at:'2026-12-20T09:00:00+08:00',ends_at:'2026-12-20T18:00:00+08:00',note:'SYNTHETIC'});
      assert.equal((await list(users.employee,'schedule')).length,1);assert.equal((await list(users.employee2,'schedule')).length,0);
      await denied(()=>save(users.employee,'schedule',{id:schedule.id,version:1,note:'Unauthorized'}));
      await denied(()=>save(users.head2,'schedule',{user_id:users.employee,work_date:'2026-12-21',starts_at:'2026-12-21T09:00:00+08:00',ends_at:'2026-12-21T18:00:00+08:00'}));
      await invalid(()=>save(users.head,'schedule',{user_id:users.employee,work_date:'2026-12-21',starts_at:'2026-12-22T09:00:00+08:00',ends_at:'2026-12-22T18:00:00+08:00'}));
    });
    await t.test('finance drafts arithmetic payslip, only recipient sees published result',async()=>{
      payroll=await save(users.finance,'payroll',{user_id:users.employee,period:'2026-12',base_amount:2000000,additions:250000,deductions:125000});
      assert.equal(payroll.net_amount,2125000);assert.equal(payroll.status,'draft');assert.equal((await list(users.employee,'payroll')).length,0);
      for(const user of [users.employee,users.head,users.manager,users.developer])await denied(()=>save(user,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:1}));
      await denied(()=>save(users.developer,'payroll',{id:payroll.id,version:payroll.version,status:'published'}));
      assert.deepEqual(await list(users.developer,'payroll'),[]);assert.deepEqual(await list(users.head,'payroll'),[]);
      payroll=await save(users.finance,'payroll',{id:payroll.id,version:payroll.version,status:'published'});assert.ok(payroll.published_at);
      assert.equal((await list(users.employee,'payroll'))[0].net_amount,2125000);assert.deepEqual(await list(users.employee2,'payroll'),[]);
      assert.equal((await list(users.director,'payroll')).length,1);assert.deepEqual(await list(users.foreign,'payroll'),[]);
      await denied(()=>save(users.finance,'payroll',{id:payroll.id,version:payroll.version,base_amount:3}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-13',base_amount:2}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:1,deductions:2}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:'3'}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:3,status:'published'}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:3,status:null}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:null,base_amount:3}));
      await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:202612,base_amount:3}));
      for(const field of ['base_amount','additions','deductions'])await invalid(()=>save(users.finance,'payroll',{user_id:users.employee2,period:'2026-12',base_amount:3,[field]:null}));
    });
    await t.test('queued payroll update rechecks Finance role after acquiring record lock',async()=>{
      const draft=await save(users.finance,'payroll',{user_id:users.employee2,period:'2026-11',base_amount:500});
      await admin.query('begin');let pending;
      try{
        await admin.query('select id from momo_employee_private.records where id=$1 for update',[draft.id]);
        pending=save(users.finance,'payroll',{id:draft.id,version:draft.version,base_amount:900}).then(value=>({value}),error=>({error}));
        let queued=false;
        for(let i=0;i<40;i++){
          await admin.query('select pg_stat_clear_snapshot()');
          if((await admin.query("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and query like '%employee_social_save%' and pid<>pg_backend_pid()")).rows[0].n>0){queued=true;break;}
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        assert.equal(queued,true,'Synthetic payroll update reached the record lock');
        await admin.query("update momo_employee_private.memberships set role_code='employee' where user_id=$1",[users.finance]);
        await admin.query('commit');
        const result=await pending;assert.equal(result.error?.code,'42501','Already revoked Finance role must not update queued payroll');
        const unchanged=(await admin.query("select version,data->>'base_amount' amount from momo_employee_private.records where id=$1",[draft.id])).rows[0];
        assert.equal(unchanged.version,1);assert.equal(unchanged.amount,'500');
      }catch(error){await admin.query('rollback');await pending;throw error;}
      finally{await admin.query("update momo_employee_private.memberships set role_code='finance' where user_id=$1",[users.finance]);}
    });
    await t.test('developer manages others without self escalation; preserve last director',async()=>{
      await denied(()=>rpc(users.developer,'employee_social_assign_role',[users.developer,'director','']));
      await denied(()=>rpc(users.employee,'employee_social_assign_role',[users.employee2,'finance','Other']));
      await invalid(()=>rpc(users.developer,'employee_social_assign_role',[users.foreign,'finance','Other']));
      await denied(()=>rpc(users.developer,'employee_social_assign_role',[users.director,'employee','']));
      const changed=await rpc(users.developer,'employee_social_assign_role',[users.employee2,'finance','Other']);
      assert.equal(changed.members.find(m=>m.id===users.employee2).role,'finance');assert.equal(changed.actor.role,'developer');
      assert.deepEqual(await list(users.developer,'payroll'),[]);
      await invalid(()=>rpc(users.developer,'employee_social_assign_role',[users.employee2,'department_head','']));
      await rpc(users.developer,'employee_social_assign_role',[users.head2,'director','Other']);
      const demotions=await Promise.allSettled([users.director,users.head2].map(user=>rpc(users.developer,'employee_social_assign_role',[user,'employee',''])));
      assert.equal(demotions.filter(result=>result.status==='fulfilled').length,1,'Concurrent demotions preserve one director');
      assert.equal(demotions.find(result=>result.status==='rejected').reason.code,'42501');
      assert.equal((await admin.query("select count(*)::int n from momo_employee_private.memberships m join public.profiles p on p.id=m.user_id and p.organization_id=m.organization_id where m.organization_id=$1 and m.role_code='director' and p.status='active'",[org])).rows[0].n,1);
    });
    await t.test('inactive employee immediately loses all private reads and writes',async()=>{
      await admin.query("update public.profiles set status='disabled' where id=$1",[users.finance]);
      await denied(()=>list(users.finance,'payroll'));await denied(()=>save(users.finance,'post',{title:'Blocked',body:'Blocked'}));
    });
    await t.test('role manager queued behind lock rechecks revoked authority after lock',async()=>{
      await admin.query("insert into momo_employee_private.memberships(user_id,organization_id,role_code,department_name,assigned_by) values($1,$2,'developer','Sales',$3) on conflict(user_id) do update set role_code='developer'",[users.manager,org,users.developer]);
      await admin.query('begin');
      let pending;
      try{
        await admin.query('select pg_advisory_xact_lock(hashtextextended($1,110))',[org]);
        pending=rpc(users.manager,'employee_social_assign_role',[users.employee2,'employee','Other']).then(value=>({value}),error=>({error}));
        let queued=false;
        for(let i=0;i<40;i++){
          await admin.query('select pg_stat_clear_snapshot()');
          if((await admin.query("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and wait_event='advisory'")).rows[0].n>0){queued=true;break;}
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        assert.equal(queued,true,'Synthetic RPC reached the organization lock');
        await admin.query("update momo_employee_private.memberships set role_code='employee' where user_id=$1",[users.manager]);
        await admin.query('commit');
        const result=await pending;assert.equal(result.error?.code,'42501','Revoked manager must not perform the queued assignment');
      }catch(error){await admin.query('rollback');await pending;throw error;}
    });
    await t.test('RLS, grants, function security and audit avoid exposing payroll details',async()=>{
      for(const table of ['memberships','records','audit']){
        assert.equal((await admin.query('select relrowsecurity enabled from pg_class where oid=$1::regclass',['momo_employee_private.'+table])).rows[0].enabled,true);
        for(const role of ['authenticated','anon','service_role'])for(const privilege of ['SELECT','INSERT','UPDATE','DELETE'])assert.equal((await admin.query('select has_table_privilege($1,$2,$3) allowed',[role,'momo_employee_private.'+table,privilege])).rows[0].allowed,false);
      }
      await denied(()=>actor(users.employee,'select * from momo_employee_private.records'));
      const wrappers=(await admin.query("select proname,prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname like 'employee_social_%'")).rows;
      assert.equal(wrappers.length,4);assert.equal(wrappers.every(r=>r.prosecdef===false),true);
      for(const signature of ['public.employee_social_context()','public.employee_social_list(text)','public.employee_social_save(text,jsonb)','public.employee_social_assign_role(uuid,text,text)'])assert.equal((await admin.query("select has_function_privilege('anon',$1,'execute') allowed",[signature])).rows[0].allowed,false);
      const audits=(await admin.query("select details from momo_employee_private.audit where kind='payroll'")).rows;
      assert.equal(audits.every(a=>!JSON.stringify(a.details).includes('amount')),true);
    });
    t.diagnostic('Production writes: 0; fresh isolated synthetic PostgreSQL'+major+' only.');
  }finally{await admin?.end();await cluster?.stop();}
});
