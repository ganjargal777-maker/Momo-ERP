// Fresh local synthetic PostgreSQL only. Never reads hosted env, business data,
// credentials or an existing database. Tests run on PG17 by default, PG15 opt-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG,LOCAL_PG_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims,LIVE_SESSION_MIGRATION} from './helpers/employee-auth-sessions.mjs';
const liveSessions=new Map();

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const major=process.env.MOMO_OWNER_TEST_PG_MAJOR==='15'?15:17;
test(`owner Settings and canonical reports: isolated PostgreSQL${major}`,
 {skip:!dockerBin?'Explicit local Docker binary required':false,timeout:180000},async t=>{
  let cluster,admin;const uid=()=>randomUUID();
  const ids=Object.fromEntries(['org','foreignOrg','emptyOrg','owner','foreignOwner','managementManager','marketingManager','marketingManager2','unknownManager','reviewer','operator','otherAdmin','adminRole','managerRole','reviewerRole','operatorRole','foreignAdminRole'].map(k=>[k,uid()]));
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
  const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,liveSessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
  const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
  const denied=fn=>assert.rejects(fn,e=>['42501','P0002','P0001'].includes(e.code));
  const isOwner=user=>rpc(user,'is_settings_owner');
  const permission=(user,code)=>rpc(user,'has_permission',[code]);
  const fixtureUser=async(user,org,department='')=>{await admin.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[user,'synthetic-'+user+'@example.invalid',JSON.stringify({organization_id:org})]);await createEmployeeAuthSession(admin,user,liveSessions);await admin.query('update public.profiles set department=$1 where id=$2',[department,user]);};
  let sql,management,marketing,currentReport,reportBefore,departmentBefore;
  try{
    cluster=await startDockerPostgres15({dockerBin,imageTag:major===17?LOCAL_PG17_IMAGE_TAG:LOCAL_PG_IMAGE_TAG,expectedMajor:major});admin=await connect();
    await admin.query('create publication supabase_realtime');
    await admin.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
    await installEmployeeAuthSessionFixture(admin);
    for(const name of ['202609170001_core_schema.sql','202609170002_auth_rbac_rls.sql','202609180004_create_custom_role.sql','202609180005_harden_user_role_visibility.sql','202609250001_role_management.sql'])await admin.query(await readFile(join(root,'supabase/migrations',name),'utf8'));
    await admin.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6),($7,$8,$9)',[ids.org,'SYNTHETIC owner org',uid(),ids.foreignOrg,'SYNTHETIC other org',uid(),ids.emptyOrg,'SYNTHETIC empty org',uid()]);
    for(const [user,org,department]of [[ids.owner,ids.org,'Удирдлага'],[ids.foreignOwner,ids.foreignOrg,'Удирдлага'],[ids.managementManager,ids.org,'Удирдлага'],[ids.marketingManager,ids.org,'Маркетинг'],[ids.marketingManager2,ids.org,'МАРКЕТИНГ'],[ids.unknownManager,ids.org,'Тодорхойгүй'],[ids.reviewer,ids.org,'Маркетинг'],[ids.operator,ids.org,'Маркетинг']])await fixtureUser(user,org,department);
    await admin.query("insert into public.roles(id,organization_id,name,is_system) values($1,$6,'Admin',true),($2,$6,'Manager',true),($3,$6,'MetaAppReviewer',false),($4,$6,'Operator',true),($5,$7,'Admin',true)",[ids.adminRole,ids.managerRole,ids.reviewerRole,ids.operatorRole,ids.foreignAdminRole,ids.org,ids.foreignOrg]);
    for(const role of [ids.adminRole,ids.foreignAdminRole])await admin.query('insert into public.role_permissions(role_id,permission_code) select $1,code from public.permissions',[role]);
    for(const role of [ids.managerRole,ids.reviewerRole,ids.operatorRole])await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'orders.read')",[role]);
    for(const [user,role]of [[ids.owner,ids.adminRole],[ids.foreignOwner,ids.foreignAdminRole],[ids.managementManager,ids.managerRole],[ids.marketingManager,ids.managerRole],[ids.marketingManager2,ids.managerRole],[ids.unknownManager,ids.managerRole],[ids.reviewer,ids.reviewerRole],[ids.operator,ids.operatorRole]])await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
    await admin.query(await readFile(join(root,'supabase/migrations/20261210071123_periodic_department_reports.sql'),'utf8'));
    management=await rpc(ids.owner,'report_create_department',[{name:'Удирлагын тайлан · хадгалсан нэр',template_key:'management'}]);
    const period=await rpc(ids.owner,'report_rollover',['weekly']);
    currentReport=(await admin.query('select to_jsonb(r) row from public.periodic_reports r where department_id=$1',[management.id])).rows[0].row;
    currentReport=await rpc(ids.owner,'report_save',[{...currentReport,expected_version:currentReport.version,title:'SYNTHETIC existing report',data:{metrics:[{key:'revenue',label:'Орлого',unit:'₮',scope:'Нийт',actual:725,previous:700,target:800}],actions:[],summary:'Existing synthetic input survives'}}]);
    await admin.query("insert into public.periodic_reports(organization_id,department_id,period_type,period_start,period_end,title,data,version,archived_at,created_by,updated_by,ai_analysis,ai_version) values($1,$2,'weekly',$3::date-7,$4::date-7,'SYNTHETIC archive',$5,4,now(),$6,$6,$7,4)",[ids.org,management.id,period.period_start,period.period_end,currentReport.data,ids.owner,{summary:'SYNTHETIC archived analysis'}]);
    reportBefore=(await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows;
    departmentBefore=(await admin.query('select to_jsonb(d) row from public.report_departments d where id=$1',[management.id])).rows[0].row;
    const name=(await readdir(join(root,'supabase/migrations'))).find(n=>n.endsWith('_owner_settings_two_report_types.sql'));assert.ok(name);sql=await readFile(join(root,'supabase/migrations',name),'utf8');
    await t.test('ambiguous active Admin ownership aborts without selecting a user',async()=>{
      await admin.query('begin');try{await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[ids.marketingManager,ids.adminRole]);await assert.rejects(()=>admin.query(sql),e=>e.code==='22023');}finally{await admin.query('rollback');}
      assert.equal((await admin.query("select to_regclass('momo_reports_private.settings_owners') name")).rows[0].name,null);
    });
    await t.test('migration transaction rollback preserves permissions, helper definitions and report rows',async()=>{
      const definition=(await admin.query("select pg_get_functiondef('public.has_permission(text)'::regprocedure) body")).rows[0].body;
      await admin.query('begin');try{await admin.query(sql);assert.equal((await admin.query('select count(*)::int n from momo_reports_private.settings_owners')).rows[0].n,2);}finally{await admin.query('rollback');}
      assert.equal((await admin.query("select pg_get_functiondef('public.has_permission(text)'::regprocedure) body")).rows[0].body,definition);
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,reportBefore);
      assert.equal((await admin.query("select count(*)::int n from public.role_permissions where role_id=$1 and permission_code='reports.edit'",[ids.managerRole])).rows[0].n,0);
    });
    await admin.query('begin');try{await admin.query(sql);await admin.query('commit');}catch(e){await admin.query('rollback');throw e;}
    await t.test('bootstrap pins one active owner per organization; empty organization stays fail closed',async()=>{
      assert.equal(await isOwner(ids.owner),true);assert.equal(await isOwner(ids.foreignOwner),true);
      for(const user of [ids.managementManager,ids.marketingManager,ids.reviewer,ids.operator])assert.equal(await isOwner(user),false);
      await fixtureUser(ids.otherAdmin,ids.org);await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[ids.otherAdmin,ids.adminRole]);assert.equal(await isOwner(ids.otherAdmin),false);
      const emptyAdmin=uid(),emptyRole=uid();await fixtureUser(emptyAdmin,ids.emptyOrg);await admin.query("insert into public.roles(id,organization_id,name,is_system) values($1,$2,'Admin',true)",[emptyRole,ids.emptyOrg]);await admin.query('insert into public.role_permissions(role_id,permission_code) select $1,code from public.permissions',[emptyRole]);await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[emptyAdmin,emptyRole]);
      assert.equal(await isOwner(emptyAdmin),false);assert.equal(await permission(emptyAdmin,'settings.manage'),false);assert.equal(await permission(emptyAdmin,'orders.read'),true);
      await admin.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2)',[ids.emptyOrg,emptyAdmin]);
      assert.equal(await isOwner(emptyAdmin),true,'Trusted local fixture can explicitly provision a later owner');
    });
    await t.test('only configured owner has effective Settings/user/report administration, even another Admin',async()=>{
      for(const code of ['users.manage','settings.manage','reports.manage']){assert.equal(await permission(ids.owner,code),true);assert.equal(await permission(ids.otherAdmin,code),false);assert.equal(await permission(ids.managementManager,code),false);}
      assert.equal(await permission(ids.otherAdmin,'orders.read'),true,'Unrelated raw Admin rights are preserved');
      for(const user of [ids.managementManager,ids.marketingManager,ids.marketingManager2,ids.unknownManager])for(const code of ['reports.view','reports.edit'])assert.equal(await permission(user,code),true);
      for(const user of [ids.reviewer,ids.operator])for(const code of ['reports.view','reports.edit','reports.manage'])assert.equal(await permission(user,code),false);
    });
    await t.test('two canonical departments reuse existing ID and preserve all report input/archive bytes',async()=>{
      const context=await rpc(ids.owner,'report_context');assert.deepEqual(context.departments.map(d=>d.template_key).sort(),['management','marketing']);marketing=context.departments.find(d=>d.template_key==='marketing');
      assert.equal(context.departments.find(d=>d.template_key==='management').id,management.id);
      assert.deepEqual((await admin.query('select to_jsonb(d) row from public.report_departments d where id=$1',[management.id])).rows[0].row,departmentBefore);
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,reportBefore);
      const again=await rpc(ids.owner,'report_create_department',[{name:'Attempted duplicate name',template_key:'management'}]);assert.equal(again.id,management.id);assert.equal(again.name,departmentBefore.name);
      await assert.rejects(()=>rpc(ids.owner,'report_create_department',[{name:'Finance',template_key:'finance'}]),e=>e.code==='22023');
    });
    await t.test('Managers are assigned by stored department and cannot view another department',async()=>{
      for(const user of [ids.managementManager,ids.marketingManager,ids.marketingManager2]){const c=await rpc(user,'report_context');assert.equal(c.departments.length,1);assert.equal(c.assignments.length,1);assert.equal(c.assignments[0].can_edit,true);assert.deepEqual(c.employees,[]);assert.equal(c.departments[0].id,user===ids.managementManager?management.id:marketing.id);}
      assert.deepEqual((await rpc(ids.unknownManager,'report_context')).departments,[]);
      assert.equal((await actor(ids.marketingManager,'select id from public.periodic_reports where department_id=$1',[management.id])).rowCount,0);
      assert.equal((await actor(ids.otherAdmin,'select id from public.periodic_reports')).rowCount,0);
    });
    await t.test('Manager own-department save/rollover works, cross-department/configuration APIs deny',async()=>{
      const before=(await actor(ids.managementManager,'select count(*)::int n from public.periodic_reports')).rows[0].n;assert.equal(before,2);
      const saved=await rpc(ids.managementManager,'report_save',[{...currentReport,expected_version:currentReport.version,title:'SYNTHETIC Manager edit'}]);assert.equal(saved.version,currentReport.version+1);currentReport=saved;
      await denied(()=>rpc(ids.marketingManager,'report_save',[{...currentReport,expected_version:currentReport.version}]));
      await rpc(ids.marketingManager,'report_rollover',['weekly']);assert.equal((await actor(ids.marketingManager,'select id from public.periodic_reports where department_id=$1',[marketing.id])).rowCount,1);
      for(const user of [ids.managementManager,ids.otherAdmin]){await denied(()=>rpc(user,'report_create_department',[{name:'Forbidden',template_key:'marketing'}]));await denied(()=>rpc(user,'report_set_assignment',[{department_id:management.id,user_id:ids.marketingManager,can_edit:true}]));}
    });
    await t.test('direct client owner-table DML/RLS and permission/role escalation are denied',async()=>{
      for(const user of [ids.owner,ids.managementManager,ids.otherAdmin])for(const query of ['select * from momo_reports_private.settings_owners','update momo_reports_private.settings_owners set user_id=auth.uid()','delete from momo_reports_private.settings_owners'])await denied(()=>actor(user,query));
      await denied(()=>actor(ids.managementManager,"insert into public.role_permissions(role_id,permission_code) values($1,'settings.manage')",[ids.managerRole]));
      await denied(()=>rpc(ids.managementManager,'create_custom_role',['Forbidden Settings','',['settings.manage']]));
      await denied(()=>rpc(ids.otherAdmin,'assign_user_role',[ids.marketingManager,ids.adminRole]));
      assert.equal((await actor(ids.managementManager,'update public.profiles set status=$1 where id=$2',['disabled',ids.owner])).rowCount,0);
      assert.equal((await admin.query('select status from public.profiles where id=$1',[ids.owner])).rows[0].status,'active');
      for(const role of ['anon','authenticated','service_role'])assert.equal((await admin.query("select has_table_privilege($1,'momo_reports_private.settings_owners','INSERT,UPDATE,DELETE') allowed",[role])).rows[0].allowed,false);
    });
    await t.test('even raw administrative grants cannot bypass effective owner or AI department checks',async()=>{
      await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'settings.manage'),($1,'users.manage'),($1,'reports.manage')",[ids.managerRole]);
      for(const code of ['settings.manage','users.manage','reports.manage'])assert.equal(await permission(ids.marketingManager,code),false);
      await denied(()=>rpc(null,'report_claim_ai',[currentReport.id,currentReport.version,ids.marketingManager],'service_role'));
      await denied(()=>rpc(null,'report_claim_ai',[currentReport.id,currentReport.version,ids.otherAdmin],'service_role'));
      const own=await rpc(null,'report_claim_ai',[currentReport.id,currentReport.version,ids.managementManager],'service_role');assert.equal(own.claimed,true);
    });
    await t.test('owner-only identity remains organization-bound and responds immediately to disabled profile',async()=>{
      await assert.rejects(()=>rpc(ids.foreignOwner,'report_set_assignment',[{department_id:management.id,user_id:ids.foreignOwner,can_edit:true}]),e=>e.code==='22023');
      assert.equal((await actor(ids.foreignOwner,'select id from public.report_departments where organization_id=$1',[ids.org])).rowCount,0);
      await admin.query("update public.profiles set status='disabled' where id=$1",[ids.owner]);assert.equal(await isOwner(ids.owner),false);assert.equal(await permission(ids.owner,'settings.manage'),false);await admin.query("update public.profiles set status='active' where id=$1",[ids.owner]);assert.equal(await isOwner(ids.owner),true);
      await denied(()=>rpc(null,'is_settings_owner',[],'anon'));
    });
    t.diagnostic('All users/data synthetic, all SQL isolated local; production writes=0.');
  }finally{await admin?.end();await cluster?.stop();}
});
