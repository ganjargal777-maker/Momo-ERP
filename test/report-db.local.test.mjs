// Owns a fresh loopback-only PostgreSQL15 container. No hosted credentials,
// production data, .env reads, or existing database connections are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { startDockerPostgres15 } from '../scripts/local-social-docker.mjs';

const root=resolve(import.meta.dirname,'..');
const dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const id=()=>randomUUID();

test('periodic reports: real local PostgreSQL15 security, calendar archive and concurrency',
  {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required for isolated synthetic DB':false,timeout:180000},async t=>{
  let cluster,admin;
  const org=id(),foreignOrg=id(),manager=id(),editor=id(),reader=id(),outsider=id(),foreign=id();
  const managerRole=id(),editorRole=id(),readerRole=id(),foreignRole=id(),lockedAdminRole=id(),plainManagerRole=id();
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
  const actor=async(user,sql,values=[],role='authenticated')=>{
    const c=await connect();try{await c.query('begin');await c.query("select set_config('request.jwt.claim.sub',$1,true)",[user??'']);
      await c.query('set local role '+role);const result=await c.query(sql,values);await c.query('commit');return result;
    }catch(e){await c.query('rollback');throw e;}finally{await c.end();}
  };
  const rpc=async(user,name,args=[],role='authenticated')=>(await actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args,role)).rows[0].value;
  const denied=action=>assert.rejects(action,e=>['42501','P0002'].includes(e.code));
  let department,otherDepartment,report,bounds;
  const metrics={metrics:[{key:'sales',label:'Борлуулалт',scope:'Нийт',unit:'₮',actual:1250,previous:null,target:2000,aggregation:'sum'},
    {key:'net_result',label:'Цэвэр үр дүн',scope:'Нийт',unit:'₮',actual:-250,previous:-500,target:0,aggregation:'sum'}],actions:[],summary:'Synthetic only',completed:'',issues:'',next_plan:'',exchange_rate:null};
  try{
    cluster=await startDockerPostgres15({dockerBin,dockerHost:process.env.MOMO_LOCAL_DOCKER_HOST});
    admin=await connect();assert.equal(Math.floor(Number((await admin.query('show server_version_num')).rows[0].server_version_num)/10000),15);
    await admin.query('create publication supabase_realtime');
    await admin.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
    for(const filename of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql'])await admin.query(await readFile(join(root,'supabase/migrations',filename),'utf8'));
    await admin.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[org,'SYNTHETIC report org',id(),foreignOrg,'SYNTHETIC other org',id()]);
    for(const [user,organization]of [[manager,org],[editor,org],[reader,org],[outsider,org],[foreign,foreignOrg]])await admin.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[user,'synthetic-'+user+'@example.invalid',JSON.stringify({organization_id:organization})]);
    await admin.query('insert into public.roles(id,organization_id,name,is_system) values($1,$7,$8,false),($2,$7,$9,false),($3,$7,$10,false),($4,$11,$12,false),($5,$7,$13,true),($6,$7,$14,true)',[managerRole,editorRole,readerRole,foreignRole,lockedAdminRole,plainManagerRole,org,'Report Manager','Report Editor','Report Reader',foreignOrg,'Foreign Manager','Admin','Manager']);
    await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'users.manage'),($1,'reports.view'),($2,'reports.view')",[lockedAdminRole,plainManagerRole]);
    const migration=(await readdir(join(root,'supabase/migrations'))).find(n=>n.endsWith('_periodic_department_reports.sql'));
    assert.ok(migration);const sql=await readFile(join(root,'supabase/migrations',migration),'utf8');
    await t.test('migration rollback restores schema and existing role grants',async()=>{
      const before=(await admin.query('select role_id,permission_code from public.role_permissions order by role_id,permission_code')).rows;
      await admin.query('begin');try{await admin.query(sql);assert.equal((await admin.query("select to_regclass('public.periodic_reports')::text name")).rows[0].name,'periodic_reports');}finally{await admin.query('rollback');}
      assert.equal((await admin.query("select to_regclass('public.periodic_reports')::text name")).rows[0].name,null);
      assert.deepEqual((await admin.query('select role_id,permission_code from public.role_permissions order by role_id,permission_code')).rows,before);
    });
    await admin.query(sql);
    await t.test('only qualifying locked system Admin receives new administration rights',async()=>{
      assert.deepEqual((await admin.query("select permission_code from public.role_permissions where role_id=$1 and permission_code like 'reports.%' order by permission_code",[lockedAdminRole])).rows.map(x=>x.permission_code),['reports.edit','reports.manage','reports.view']);
      assert.deepEqual((await admin.query("select permission_code from public.role_permissions where role_id=$1 and permission_code like 'reports.%' order by permission_code",[plainManagerRole])).rows.map(x=>x.permission_code),['reports.view']);
    });
    for(const [role,code]of [[managerRole,'reports.manage'],[editorRole,'reports.view'],[editorRole,'reports.edit'],[readerRole,'reports.view'],[foreignRole,'reports.manage']])await admin.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[role,code]);
    for(const [user,role]of [[manager,managerRole],[editor,editorRole],[reader,readerRole],[outsider,editorRole],[foreign,foreignRole]])await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
    await t.test('context is read-only; manager explicitly creates departments and tenant-bound assignments',async()=>{
      const empty=await rpc(manager,'report_context');assert.deepEqual(empty.departments,[]);assert.equal(empty.employees.length,4);
      department=await rpc(manager,'report_create_department',[{name:'Маркетинг SYNTHETIC',template_key:'marketing'}]);
      otherDepartment=await rpc(foreign,'report_create_department',[{name:'Other tenant SYNTHETIC',template_key:'finance'}]);
      await rpc(manager,'report_set_assignment',[{department_id:department.id,user_id:editor,can_edit:true}]);
      await rpc(manager,'report_set_assignment',[{department_id:department.id,user_id:reader,can_edit:false}]);
      await assert.rejects(()=>rpc(manager,'report_set_assignment',[{department_id:department.id,user_id:foreign,can_edit:true}]),e=>e.code==='22023');
      await denied(()=>rpc(editor,'report_create_department',[{name:'Forbidden',template_key:'marketing'}]));
      assert.deepEqual((await rpc(editor,'report_context')).employees,[]);
    });
    await t.test('rollover is idempotent and creates exact current Mongolian calendar period',async()=>{
      const first=await rpc(editor,'report_rollover',['weekly']);assert.equal(first.created,1);bounds=first;
      assert.equal((await rpc(editor,'report_rollover',['weekly'])).created,0);
      report=(await actor(editor,'select * from public.periodic_reports')).rows[0];assert.ok(report.id);
      const date=(await admin.query("select date_trunc('week',now() at time zone 'Asia/Ulaanbaatar')::date::text starts")).rows[0].starts;
      assert.equal((await actor(editor,'select period_start::text starts from public.periodic_reports where id=$1',[report.id])).rows[0].starts,date);
      for(const kind of ['monthly','quarterly']){const value=await rpc(editor,'report_rollover',[kind]);assert.equal(value.created,1);assert.equal((await rpc(editor,'report_rollover',[kind])).created,0);}
      assert.equal((await rpc(reader,'report_rollover',['weekly'])).created,0);
    });
    const save=(value=report,data=metrics)=>rpc(editor,'report_save',[{id:value.id,department_id:department.id,period_type:value.period_type,period_start:bounds.period_start,period_end:bounds.period_end,title:'SYNTHETIC weekly report',data,expected_version:value.version}]);
    await t.test('save persists typed inputs including null and rejects stale concurrent changes',async()=>{
      report=await save();assert.equal(report.version,2);assert.equal(report.data.metrics[0].actual,1250);assert.equal(report.data.metrics[0].previous,null);assert.equal(report.data.metrics[1].actual,-250,'Net loss remains a signed value');
      const outcomes=await Promise.allSettled([save(),save()]);assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.find(x=>x.status==='rejected').reason.code,'40001');report=outcomes.find(x=>x.status==='fulfilled').value;
      assert.equal((await actor(editor,'select count(*)::int n from public.periodic_reports where period_type=$1',['weekly'])).rows[0].n,1);
    });
    await t.test('RLS isolates tenant, assignment and revoked employee; direct writes and anonymous RPC denied',async()=>{
      for(const user of [foreign,outsider])assert.equal((await actor(user,'select id from public.periodic_reports')).rowCount,0);
      await denied(()=>actor(editor,'update public.periodic_reports set title=$1 where id=$2',['forbidden',report.id]));
      await denied(()=>actor(editor,'delete from public.periodic_reports where id=$1',[report.id]));
      await denied(()=>rpc(reader,'report_save',[{...report,expected_version:report.version}]));
      await denied(()=>rpc(null,'report_context',[],'anon'));
      await rpc(manager,'report_set_assignment',[{department_id:department.id,user_id:editor,remove:true}]);assert.equal((await actor(editor,'select id from public.periodic_reports')).rowCount,0);await denied(()=>save());
      await rpc(manager,'report_set_assignment',[{department_id:department.id,user_id:editor,can_edit:true}]);
      await admin.query("update public.profiles set status='disabled' where id=$1",[editor]);await denied(()=>save());assert.equal((await actor(editor,'select id from public.periodic_reports')).rowCount,0);
      await admin.query("update public.profiles set status='active' where id=$1",[editor]);
    });
    await t.test('server rejects invalid numbers, oversize data and non-calendar periods',async()=>{
      for(const actual of [-1e12,'100','NaN',1e12])await assert.rejects(()=>save(report,{...metrics,metrics:[{...metrics.metrics[0],actual}]}),e=>e.code==='22023');
      await assert.rejects(()=>save(report,{...metrics,summary:'x'.repeat(12001)}),e=>e.code==='22023');
      await assert.rejects(()=>rpc(editor,'report_save',[{...report,period_start:'2000-01-01',expected_version:report.version}]),e=>e.code==='22023');
    });
    await t.test('AI service claim is atomic and token/actor/version-bound; public callers cannot store AI',async()=>{
      await denied(()=>rpc(editor,'report_claim_ai',[report.id,report.version,editor]));
      const claims=await Promise.all([rpc(null,'report_claim_ai',[report.id,report.version,editor],'service_role'),rpc(null,'report_claim_ai',[report.id,report.version,editor],'service_role')]);
      assert.equal(claims.filter(x=>x.claimed).length,1);let claim=claims.find(x=>x.claimed);assert.ok(claim.claim_token);
      const expiredToken=claim.claim_token;await admin.query("update momo_reports_private.ai_claims set claimed_at=now()-interval '2 minutes' where report_id=$1",[report.id]);
      claim=await rpc(null,'report_claim_ai',[report.id,report.version,editor],'service_role');assert.equal(claim.claimed,true);assert.notEqual(claim.claim_token,expiredToken);
      assert.equal((await rpc(null,'report_release_ai',[report.id,report.version,editor,expiredToken],'service_role')).released,false,'Expired worker cannot release newer lease');
      await assert.rejects(()=>rpc(null,'report_store_ai',[report.id,report.version,editor,{summary:'Synthetic AI'},id()],'service_role'),e=>e.code==='40001');
      assert.equal((await rpc(null,'report_release_ai',[report.id,report.version,editor,id()],'service_role')).released,false);
      report=await rpc(null,'report_store_ai',[report.id,report.version,editor,{summary:'Synthetic AI',strengths:[],risks:[],recommendations:[],missing_data:[]},claim.claim_token],'service_role');assert.equal(report.ai_version,report.version);
      assert.equal((await rpc(null,'report_claim_ai',[report.id,report.version,editor],'service_role')).cached,true);
      report=await save();assert.notEqual(report.ai_version,report.version);
      const newer=await rpc(null,'report_claim_ai',[report.id,report.version,editor],'service_role');assert.equal(newer.claimed,true);
      await admin.query("delete from public.role_permissions where role_id=$1 and permission_code='reports.edit'",[editorRole]);
      await denied(()=>rpc(null,'report_store_ai',[report.id,report.version,editor,{summary:'Forbidden'},newer.claim_token],'service_role'));
      await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'reports.edit')",[editorRole]);
    });
    await t.test('elapsed reports archive without deleting history; current refresh never overwrites input',async()=>{
      const old=id();await admin.query("insert into public.periodic_reports(id,organization_id,department_id,period_type,period_start,period_end,title,data,created_by,updated_by) values($1,$2,$3,'weekly',$4::date-7,$5::date-7,'SYNTHETIC old report',$6,$7,$7)",[old,org,department.id,bounds.period_start,bounds.period_end,metrics,editor]);
      const before=(await actor(editor,'select data from public.periodic_reports where id=$1',[old])).rows[0].data;
      assert.equal((await rpc(editor,'report_rollover',['weekly'])).archived,1);
      const previous=(await actor(editor,'select * from public.periodic_reports where id=$1',[old])).rows[0];assert.ok(previous.archived_at);assert.deepEqual(previous.data,before);
      await denied(()=>rpc(editor,'report_save',[{...report,id:old,expected_version:1}]));
      await denied(()=>rpc(null,'report_claim_ai',[old,1,editor],'service_role'));
      assert.equal((await actor(editor,'select data from public.periodic_reports where id=$1',[report.id])).rows[0].data.metrics[0].actual,1250);
    });
    await t.test('new tables enforce RLS, public RPC privileges and no authenticated DML',async()=>{
      for(const table of ['report_departments','report_assignments','periodic_reports']){
        assert.equal((await admin.query('select relrowsecurity enabled from pg_class where oid=$1::regclass',['public.'+table])).rows[0].enabled,true);
        for(const role of ['authenticated','anon','service_role'])for(const privilege of ['INSERT','UPDATE','DELETE'])assert.equal((await admin.query('select has_table_privilege($1,$2,$3) allowed',[role,'public.'+table,privilege])).rows[0].allowed,false);
      }
      assert.equal((await admin.query("select has_function_privilege('authenticated','public.report_store_ai(uuid,integer,uuid,jsonb,uuid)','execute') allowed")).rows[0].allowed,false);
      assert.equal((await admin.query("select has_function_privilege('service_role','public.report_store_ai(uuid,integer,uuid,jsonb,uuid)','execute') allowed")).rows[0].allowed,true);
    });
    t.diagnostic('Production writes: 0. All SQL ran in a fresh owned local PostgreSQL15 container.');
  }finally{await admin?.end();await cluster?.stop();}
});
