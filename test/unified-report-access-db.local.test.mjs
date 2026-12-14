// Fresh synthetic-only PostgreSQL. No hosted connection, env credentials,
// production fixtures, provider calls or paid AI requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG,LOCAL_PG_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const major=process.env.MOMO_REPORT_ACCESS_PG_MAJOR==='15'?15:17;
test(`unified periodic access with unchanged analytics grants: PostgreSQL${major}`,
 {skip:!dockerBin?'Explicit local Docker binary required':false,timeout:180000},async t=>{
  let cluster,admin;const sessions=new Map(),uid=()=>randomUUID();
  const ids=Object.fromEntries(['org','otherOrg','owner','otherOwner','editor','viewer','otherAdmin','legacyViewer','disabled','revoked','foreign','legacyRole'].map(k=>[k,uid()]));
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
  const actor=async(user,sql,args=[],role='authenticated',overrides={})=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions,overrides);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
  const rpc=(user,name,args=[],role='authenticated',overrides={})=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role,overrides).then(r=>r.rows[0].value);
  const denied=fn=>assert.rejects(fn,e=>['42501','P0002','P0001'].includes(e.code));
  const level=(management,marketing)=>({management,marketing});
  const setAccess=(user,next,expected,owner=ids.owner)=>rpc(owner,'report_set_access',[{user_id:user,...next,expected}]);
  const caps=user=>rpc(user,'report_access_capabilities');
  const snapshotAccess=async user=>(await admin.query('select to_jsonb(a) row from public.report_assignments a where user_id=$1 order by department_id',[user])).rows;
  let management,marketing,report,baselineReports,baselineDepartments,baselineRoles,baselineFunctions,newSql;
  try{
    cluster=await startDockerPostgres15({dockerBin,imageTag:major===17?LOCAL_PG17_IMAGE_TAG:LOCAL_PG_IMAGE_TAG,expectedMajor:major});admin=await connect();
    await admin.query('create publication supabase_realtime');
    await admin.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
    await installEmployeeAuthSessionFixture(admin);
    const dir=join(root,'supabase/migrations'),files=(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort();
    const target=files.find(f=>f.endsWith('_unified_periodic_report_access.sql'));assert.ok(target);newSql=await readFile(join(dir,target),'utf8');
    const skip=new Set([target,'202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
    for(const f of files)if(!skip.has(f))await admin.query(await readFile(join(dir,f),'utf8'));
    await admin.query('insert into public.organizations(id,name,slug) values($1,$2,$3),($4,$5,$6)',[ids.org,'SYNTHETIC report access A',uid(),ids.otherOrg,'SYNTHETIC report access B',uid()]);
    for(const [user,org]of [[ids.owner,ids.org],[ids.editor,ids.org],[ids.viewer,ids.org],[ids.otherAdmin,ids.org],[ids.legacyViewer,ids.org],[ids.disabled,ids.org],[ids.revoked,ids.org],[ids.otherOwner,ids.otherOrg],[ids.foreign,ids.otherOrg]]){
      await admin.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[user,'synthetic-'+user+'@example.invalid',JSON.stringify({organization_id:org})]);await createEmployeeAuthSession(admin,user,sessions);
    }
    for(const org of [ids.org,ids.otherOrg])await admin.query('select public.provision_default_roles($1)',[org]);
    for(const [user,org]of [[ids.owner,ids.org],[ids.otherAdmin,ids.org],[ids.otherOwner,ids.otherOrg]])await admin.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[user,org]);
    await admin.query("insert into public.roles(id,organization_id,name) values($1,$2,'SYNTHETIC legacy analytics viewer')",[ids.legacyRole,ids.org]);
    await admin.query("insert into public.role_permissions(role_id,permission_code) values($1,'reports.view')",[ids.legacyRole]);
    await admin.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[ids.legacyViewer,ids.legacyRole]);
    await admin.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[ids.org,ids.owner,ids.otherOrg,ids.otherOwner]);
    management=await rpc(ids.owner,'report_create_department',[{template_key:'management'}]);marketing=await rpc(ids.owner,'report_create_department',[{template_key:'marketing'}]);
    await rpc(ids.otherOwner,'report_create_department',[{template_key:'management'}]);await rpc(ids.otherOwner,'report_create_department',[{template_key:'marketing'}]);
    const bounds=await rpc(ids.owner,'report_rollover',['weekly']);report=(await admin.query('select to_jsonb(r) row from public.periodic_reports r where department_id=$1',[management.id])).rows[0].row;
    report=await rpc(ids.owner,'report_save',[{...report,expected_version:report.version,title:'SYNTHETIC retained current',data:{metrics:[{key:'revenue',label:'Орлого',unit:'₮',scope:'Нийт',actual:500,previous:450,target:600}],actions:[],summary:'Retained synthetic report input'}}]);
    await admin.query("insert into public.periodic_reports(organization_id,department_id,period_type,period_start,period_end,title,data,archived_at,created_by,updated_by,ai_analysis,ai_version) values($1,$2,'weekly',$3::date-7,$4::date-7,'SYNTHETIC retained archive',$5,now(),$6,$6,$7,1)",[ids.org,management.id,bounds.period_start,bounds.period_end,report.data,ids.owner,{summary:'Retained archive analysis'}]);
    for(const [user,dept,edit]of [[ids.editor,management.id,true],[ids.viewer,marketing.id,false],[ids.disabled,management.id,true],[ids.revoked,management.id,true]])await admin.query('insert into public.report_assignments(organization_id,department_id,user_id,can_edit,assigned_by) values($1,$2,$3,$4,$5)',[ids.org,dept,user,edit,ids.owner]);
    await admin.query("update public.profiles set status='disabled' where id=$1",[ids.disabled]);
    baselineReports=(await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows;
    baselineDepartments=(await admin.query('select to_jsonb(d) row from public.report_departments d order by id')).rows;
    baselineRoles=(await admin.query('select to_jsonb(r) row from public.role_permissions r order by role_id,permission_code')).rows;
    baselineFunctions=(await admin.query("select pg_get_functiondef('public.has_permission(text)'::regprocedure) legacy,pg_get_functiondef('momo_reports_private.actor_permission(uuid,text)'::regprocedure) actor")).rows[0];
    await t.test('migration rollback leaves existing report/archive data, grants and legacy permission functions unchanged',async()=>{
      const assignments=(await admin.query('select to_jsonb(a) row from public.report_assignments a order by department_id,user_id')).rows;
      await admin.query('begin');try{await admin.query(newSql);assert.equal((await admin.query("select to_regprocedure('public.report_set_access(jsonb)') is not null present")).rows[0].present,true);}finally{await admin.query('rollback');}
      assert.equal((await admin.query("select to_regprocedure('public.report_set_access(jsonb)') name")).rows[0].name,null);
      assert.deepEqual((await admin.query('select to_jsonb(a) row from public.report_assignments a order by department_id,user_id')).rows,assignments);
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,baselineReports);
    });
    await admin.query('begin');try{await admin.query(newSql);await admin.query('commit');}catch(e){await admin.query('rollback');throw e;}
    await t.test('DDL performs no seed or business/grant mutation and does not widen legacy analytics authorization',async()=>{
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,baselineReports);
      assert.deepEqual((await admin.query('select to_jsonb(d) row from public.report_departments d order by id')).rows,baselineDepartments);
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.role_permissions r order by role_id,permission_code')).rows,baselineRoles);
      assert.deepEqual((await admin.query("select pg_get_functiondef('public.has_permission(text)'::regprocedure) legacy,pg_get_functiondef('momo_reports_private.actor_permission(uuid,text)'::regprocedure) actor")).rows[0],baselineFunctions);
      assert.equal(await rpc(ids.editor,'has_permission',['reports.view']),false);assert.equal(await rpc(ids.editor,'has_permission',['reports.edit']),false);
      assert.equal(await rpc(ids.legacyViewer,'has_permission',['reports.view']),true);
      assert.deepEqual(await caps(ids.legacyViewer),{can_view:false,can_edit:false,can_manage:false});
      assert.deepEqual(await caps(ids.otherAdmin),{can_view:false,can_edit:false,can_manage:false});
    });
    await t.test('role-less assigned employees can view/edit periodic reports without any organization role grant',async()=>{
      assert.equal((await admin.query('select count(*)::int n from public.user_roles where user_id=$1',[ids.editor])).rows[0].n,0);
      assert.deepEqual(await caps(ids.editor),{can_view:true,can_edit:true,can_manage:false});assert.deepEqual(await caps(ids.viewer),{can_view:true,can_edit:false,can_manage:false});
      const context=await rpc(ids.editor,'report_context');assert.equal(context.departments.length,1);assert.equal(context.departments[0].id,management.id);assert.equal(context.assignments[0].can_edit,true);assert.deepEqual(context.employees,[]);
      assert.equal((await actor(ids.editor,'select id from public.periodic_reports where department_id=$1',[management.id])).rowCount,2);
      assert.equal((await actor(ids.viewer,'select id from public.periodic_reports where department_id=$1',[management.id])).rowCount,0);
      const saved=await rpc(ids.editor,'report_save',[{...report,expected_version:report.version,title:'SYNTHETIC role-less editor save'}]);assert.equal(saved.version,report.version+1);report=saved;
      await denied(()=>rpc(ids.viewer,'report_save',[{...report,expected_version:report.version}]));
    });
    await t.test('read-only rollover cannot write, while an assigned editor creates only own periodic draft',async()=>{
      const before=(await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows;
      const readonly=await rpc(ids.viewer,'report_rollover',['monthly']);assert.equal(readonly.created,0);assert.equal(readonly.archived,0);
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,before);
      const editable=await rpc(ids.editor,'report_rollover',['monthly']);assert.equal(editable.created,1);
      assert.equal((await actor(ids.editor,"select id from public.periodic_reports where period_type='monthly'")).rowCount,1);
    });
    await t.test('only configured owner can atomically change the two canonical type levels; self/foreign/disabled targets deny',async()=>{
      assert.deepEqual(await caps(ids.owner),{can_view:true,can_edit:true,can_manage:true});
      for(const user of [ids.editor,ids.otherAdmin,ids.legacyViewer])await denied(()=>setAccess(ids.viewer,level('edit','edit'),level('none','view'),user));
      await denied(()=>setAccess(ids.owner,level('none','none'),level('none','none')));
      await denied(()=>setAccess(ids.foreign,level('edit','edit'),level('none','none')));
      await denied(()=>setAccess(ids.disabled,level('edit','edit'),level('edit','none')));
      const saved=await setAccess(ids.viewer,level('view','edit'),level('none','view'));assert.deepEqual(saved,{user_id:ids.viewer,access:level('view','edit')});
      assert.deepEqual(await caps(ids.viewer),{can_view:true,can_edit:true,can_manage:false});
      assert.equal(await rpc(ids.viewer,'has_permission',['reports.view']),false,'Scoped access must not add an analytics grant');
    });
    await t.test('invalid or stale expected matrix rolls back both types and preserves assignment metadata',async()=>{
      const before=await snapshotAccess(ids.viewer);
      await assert.rejects(()=>setAccess(ids.viewer,level('edit','none'),level('none','edit')),e=>e.code==='40001');
      assert.deepEqual(await snapshotAccess(ids.viewer),before);
      for(const payload of [{user_id:ids.viewer,management:'edit',marketing:'view'},
        {user_id:ids.viewer,management:'admin',marketing:'view',expected:level('view','edit')},
        {user_id:ids.viewer,management:'edit',marketing:'view',expected:{management:'view'}},
        {user_id:ids.viewer,management:'edit',marketing:'view',expected:level('view','edit'),role_id:uid()}])await assert.rejects(()=>rpc(ids.owner,'report_set_access',[payload]),e=>e.code==='22023');
      assert.deepEqual(await snapshotAccess(ids.viewer),before);
    });
    await t.test('concurrent owner matrix edits commit one full state and reject the stale contender',async()=>{
      const outcomes=await Promise.allSettled([setAccess(ids.viewer,level('edit','edit'),level('view','edit')),setAccess(ids.viewer,level('none','view'),level('view','edit'))]);
      assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(outcomes.find(r=>r.status==='rejected').reason.code,'40001');
      const winner=outcomes.find(r=>r.status==='fulfilled').value.access;
      const context=await rpc(ids.owner,'report_context'),actual={management:'none',marketing:'none'};
      for(const a of context.assignments.filter(a=>a.user_id===ids.viewer)){const key=context.departments.find(d=>d.id===a.department_id)?.template_key;if(key in actual)actual[key]=a.can_edit?'edit':'view';}
      assert.deepEqual(actual,winner);
    });
    await t.test('revoked assignment immediately closes read, context and service-only AI claim/store access',async()=>{
      const claim=await rpc(null,'report_claim_ai',[report.id,report.version,ids.editor],'service_role');assert.equal(claim.claimed,true);
      await setAccess(ids.editor,level('view','none'),level('edit','none'));
      await denied(()=>rpc(null,'report_store_ai',[report.id,report.version,ids.editor,{summary:'SYNTHETIC forbidden save'},claim.claim_token],'service_role'));
      await denied(()=>rpc(null,'report_claim_ai',[report.id,report.version,ids.editor],'service_role'));
      assert.deepEqual(await caps(ids.editor),{can_view:true,can_edit:false,can_manage:false});
      await setAccess(ids.editor,level('none','none'),level('view','none'));
      assert.deepEqual(await caps(ids.editor),{can_view:false,can_edit:false,can_manage:false});
      assert.equal((await actor(ids.editor,'select id from public.periodic_reports')).rowCount,0);await denied(()=>rpc(ids.editor,'report_context'));
    });
    await t.test('Trash retains exact report levels and data while revoking old sessions across active and disabled restores',async()=>{
      const target=(await admin.query("select to_jsonb(r) row from public.periodic_reports r where department_id=$1 and period_type='monthly' order by period_start desc limit 1",[management.id])).rows[0].row;
      const selected=level('edit','view');
      const noReportRows=async user=>{
        // Disabled profiles can fail the organization predicate before the
        // live-session predicate runs. Both an empty RLS result and 42501 deny
        // all data; do not require a particular planner evaluation order.
        const result=await actor(user,'select id from public.periodic_reports').catch(error=>{assert.equal(error.code,'42501');return {rowCount:0};});
        assert.equal(result.rowCount,0);
      };
      for(const previousStatus of ['active','disabled']){
        const user=uid();
        await admin.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[user,'synthetic-trash-'+user+'@example.invalid',JSON.stringify({organization_id:ids.org})]);
        const oldSession=await createEmployeeAuthSession(admin,user,sessions);
        await setAccess(user,selected,level('none','none'));
        assert.deepEqual(await caps(user),{can_view:true,can_edit:true,can_manage:false});
        const claim=await rpc(null,'report_claim_ai',[target.id,target.version,user],'service_role');assert.equal(claim.claimed,true);
        if(previousStatus==='disabled')await admin.query("update public.profiles set status='disabled' where id=$1",[user]);
        const assignments=await snapshotAccess(user),reports=(await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows;
        const authUser=(await admin.query('select to_jsonb(u) row from auth.users u where id=$1',[user])).rows;
        const roleLinks=(await admin.query('select to_jsonb(ur) row from public.user_roles ur where user_id=$1 order by role_id',[user])).rows;
        const retained=async()=>{
          assert.deepEqual(await snapshotAccess(user),assignments);
          assert.deepEqual((await admin.query('select to_jsonb(r) row from public.periodic_reports r order by id')).rows,reports);
          assert.deepEqual((await admin.query('select to_jsonb(u) row from auth.users u where id=$1',[user])).rows,authUser);
          assert.deepEqual((await admin.query('select to_jsonb(ur) row from public.user_roles ur where user_id=$1 order by role_id',[user])).rows,roleLinks);
        };
        const archived=await rpc(ids.owner,'settings_archive_employee',[user,uid()]);assert.equal(archived.archive.previous_status,previousStatus);
        assert.equal((await admin.query('select status from public.profiles where id=$1',[user])).rows[0].status,'disabled');
        assert.equal((await admin.query('select id from auth.sessions where id=$1',[oldSession])).rowCount,0);
        await denied(()=>caps(user));await noReportRows(user);
        await denied(()=>rpc(user,'report_context'));await denied(()=>rpc(user,'report_save',[{...target,expected_version:target.version,title:'SYNTHETIC forbidden archived save'}]));
        await denied(()=>setAccess(user,level('view','none'),selected));
        await denied(()=>rpc(null,'report_claim_ai',[target.id,target.version,user],'service_role'));
        await denied(()=>rpc(null,'report_store_ai',[target.id,target.version,user,{summary:'SYNTHETIC forbidden archived AI'},claim.claim_token],'service_role'));
        assert.equal((await rpc(ids.owner,'report_context')).employees.some(employee=>employee.id===user),false);await retained();
        await rpc(ids.owner,'settings_restore_employee',[archived.archive.id,uid()]);
        assert.equal((await admin.query('select status from public.profiles where id=$1',[user])).rows[0].status,previousStatus);
        assert.equal((await admin.query('select id from auth.sessions where id=$1',[oldSession])).rowCount,0);
        await denied(()=>caps(user));await noReportRows(user);
        await denied(()=>rpc(user,'report_save',[{...target,expected_version:target.version,title:'SYNTHETIC forbidden stale-session save'}]));
        const freshSession=await createEmployeeAuthSession(admin,user,sessions);assert.notEqual(freshSession,oldSession);
        if(previousStatus==='active'){
          assert.deepEqual(await caps(user),{can_view:true,can_edit:true,can_manage:false});
          assert.equal(await rpc(user,'has_permission',['reports.view']),false);
          const context=await rpc(user,'report_context'),actual={management:'none',marketing:'none'};
          for(const assignment of context.assignments){const type=context.departments.find(department=>department.id===assignment.department_id)?.template_key;if(type in actual)actual[type]=assignment.can_edit?'edit':'view';}
          assert.deepEqual(actual,selected);assert.ok((await actor(user,'select id from public.periodic_reports where id=$1',[target.id])).rowCount>0);
          await rpc(null,'report_release_ai',[target.id,target.version,user,claim.claim_token],'service_role');
        }else{
          await denied(()=>caps(user));await noReportRows(user);
          await denied(()=>rpc(null,'report_claim_ai',[target.id,target.version,user],'service_role'));
          await denied(()=>rpc(null,'report_store_ai',[target.id,target.version,user,{summary:'SYNTHETIC forbidden disabled restore'},claim.claim_token],'service_role'));
        }
        await retained();
      }
    });
    await t.test('live-session revocation, expiry, disabled profile and foreign tenant checks fail before access',async()=>{
      await denied(()=>caps(ids.disabled));
      await admin.query('delete from auth.sessions where id=$1',[sessions.get(ids.revoked)]);await denied(()=>caps(ids.revoked));await denied(()=>actor(ids.revoked,'select id from public.periodic_reports'));
      await denied(()=>rpc(ids.owner,'report_access_capabilities',[],'authenticated',{exp:Math.floor(Date.now()/1000)-1}));
      assert.equal((await actor(ids.otherOwner,'select id from public.periodic_reports where organization_id=$1',[ids.org])).rowCount,0);
      await denied(()=>setAccess(ids.viewer,level('edit','edit'),level('none','none'),ids.otherOwner));
      await denied(()=>rpc(null,'report_access_capabilities',[],'anon'));await denied(()=>rpc(null,'report_set_access',[{}],'service_role'));
    });
    await t.test('direct assignment DML stays unavailable and all shared role grants remain bitwise unchanged',async()=>{
      for(const user of [ids.owner,ids.viewer]){
        await denied(()=>actor(user,'update public.report_assignments set can_edit=true where user_id=$1',[ids.viewer]));
        await denied(()=>actor(user,'delete from public.report_assignments where user_id=$1',[ids.viewer]));
      }
      assert.deepEqual((await admin.query('select to_jsonb(r) row from public.role_permissions r order by role_id,permission_code')).rows,baselineRoles);
      assert.deepEqual((await admin.query("select pg_get_functiondef('public.has_permission(text)'::regprocedure) legacy,pg_get_functiondef('momo_reports_private.actor_permission(uuid,text)'::regprocedure) actor")).rows[0],baselineFunctions);
      const archived=(await admin.query("select to_jsonb(r) row from public.periodic_reports r where title='SYNTHETIC retained archive'")).rows[0].row;
      assert.deepEqual(archived,baselineReports.find(r=>r.row.id===archived.id).row);
    });
    t.diagnostic('Production writes=0; no provider calls. Existing analytics permission functions and role grants unchanged.');
  }finally{await admin?.end();await cluster?.stop();}
});
