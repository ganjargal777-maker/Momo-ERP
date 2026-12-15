// Focused invitation authorization/provisioning; fresh local synthetic PostgreSQL only.
import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';import {join,resolve} from 'node:path';import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN,migration='20261215055649_employee_invitation_scope.sql';
const hierarchy='20261214081728_department_permission_delegation.sql';
const signatures=['momo_employee_private.settings_context()','public.authorize_employee_invitation(uuid,text)',
 'public.provision_delegated_invited_user(uuid,uuid,uuid,uuid,text,text,text,text,text,text,date,boolean,uuid)','momo_employee_private.settings_role_history()'];
const definitions=async db=>(await db.query(`select s signature,pg_get_functiondef(p.oid) definition,p.proacl::text acl,p.proowner::regrole::text owner
 from unnest($1::text[]) s join pg_proc p on p.oid=s::regprocedure order by s`,[signatures])).rows;
const snapshot=async db=>{const out={};for(const table of ['public.roles','public.role_permissions','public.role_permission_scopes','public.user_roles',
 'public.profiles','momo_employee_private.delegation_configs','momo_employee_private.audit'])out[table]=(await db.query('select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),\'[]\'::jsonb) rows from '+table+' r')).rows[0].rows;return out;};
test('bounded Employee invitations keep strict hierarchy, live ceiling, own team and exact rollback',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,employeeRole,managerRole,headRole,customHead,originalFunctions,originalPreset;
 const org=randomUUID(),foreignOrg=randomUUID(),sessions=new Map(),u=Object.fromEntries(['owner','manager','head','otherHead','employee','outsideTeam','otherEmployee','foreign','emptyManager','inviteOnlyManager','inviteOnlyHead'].map(k=>[k,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:15000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const config=(by,target,codes,department='Sales',employees=[])=>rpc(by,'settings_save_delegation',[{principal_id:target,allowed_codes:codes,departments:[department],employee_ids:employees}]);
 const grantState=async id=>(await db.query(`select coalesce(jsonb_agg(rp.permission_code order by rp.permission_code),'[]'::jsonb) codes,
 coalesce(jsonb_object_agg(rp.permission_code,coalesce(s.scope,'own')),'{}'::jsonb) scopes from public.role_permissions rp left join public.role_permission_scopes s on s.role_id=rp.role_id and s.permission_code=rp.permission_code where rp.role_id=$1`,[id])).rows[0];
 const invite=async(by,role=employeeRole,department='Sales',override={})=>{const id=randomUUID(),email='synthetic-'+id+'@example.invalid';
  await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)',[id,email]);
  const args=[id,by,org,role,'SYNTHETIC','Invited',email,'00000000',department,'SYNTHETIC',null,true,sessions.get(by)];
  for(const[key,value]of Object.entries(override))args[Number(key)]=value;
  await rpc(null,'provision_delegated_invited_user',args,'service_role');
  await createEmployeeAuthSession(db,id,sessions);
  const assigned=(await db.query('select r.* from public.user_roles ur join public.roles r on r.id=ur.role_id where ur.user_id=$1',[id])).rows[0];return{id,email,role:assigned};};
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  const apply=async f=>db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  for(const f of files.filter(f=>f<hierarchy))await apply(f);
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC invitation scope',randomUUID()]);
  for(const[k,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreign'?foreignOrg:org}]);await db.query('update public.profiles set department=$2 where id=$1',[id,['otherHead','otherEmployee'].includes(k)?'Other':'Sales']);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const roles=(await db.query('select * from public.roles where organization_id=$1',[org])).rows;
  const admin=roles.find(r=>r.name==='Admin').id;managerRole=roles.find(r=>r.preset_key==='manager').id;headRole=roles.find(r=>r.preset_key==='department_head').id;employeeRole=roles.find(r=>r.preset_key==='employee').id;
  for(const[k,r]of[['owner',admin],['manager',managerRole],['emptyManager',managerRole],['head',headRole],['otherHead',headRole],['employee',employeeRole],['outsideTeam',employeeRole],['otherEmployee',employeeRole]])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u[k],r]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreign,foreignOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreign]);
  for(const f of files.filter(f=>f>=hierarchy))await apply(f);
  // Explicit synthetic delegation, never migration seeds or real employee changes.
  const ceiling=['social.tasks.read','social.posts.read','social.events.read'];
  await config(u.owner,u.manager,ceiling);await config(u.manager,u.head,['social.tasks.read'],'Sales',[u.employee]);
  await config(u.owner,u.otherHead,['social.tasks.read'],'Other',[u.otherEmployee]);await config(u.owner,u.emptyManager,[]);
  for(const[key,level]of[['inviteOnlyManager',2],['inviteOnlyHead',1]]){const id=randomUUID();await db.query("insert into public.roles(id,organization_id,name,role_type,hierarchy_level,created_by,scope_department) values($1,$2,$3,$4,$5,$6,'Sales')",[id,org,'SYNTHETIC '+key,level===2?'manager':'department_head',level,u.owner]);
   for(const code of['settings.read','users.invite','social.tasks.read'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[id,code]);await db.query("insert into public.role_permission_scopes(role_id,permission_code,scope) values($1,'social.tasks.read','own')",[id]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u[key],id]);}
  await config(u.owner,u.inviteOnlyManager,['social.tasks.read']);await config(u.manager,u.inviteOnlyHead,['social.tasks.read'],'Sales',[]);
  // Customized canonical scope must be clamped, not silently broadened or edited.
  await db.query("update public.role_permission_scopes set scope='organization' where role_id=$1 and permission_code='social.tasks.read'",[employeeRole]);
  customHead=await rpc(u.owner,'settings_save_role',[{name:'SYNTHETIC Invitable Head',description:'SYNTHETIC',permission_codes:['social.tasks.read'],scopes:{'social.tasks.read':'own'},hierarchy_level:1,scope_department:'Sales',role_type:'department_head'}]);
  originalPreset={role:(await db.query('select to_jsonb(r) row from public.roles r where id=$1',[employeeRole])).rows[0].row,grants:await grantState(employeeRole)};
  originalFunctions=await definitions(db);
  await denied(()=>rpc(u.head,'authorize_employee_invitation',[employeeRole,'Sales']));
  const originalContext=await rpc(u.head,'settings_role_context'),before=await snapshot(db),sql=await readFile(join(dir,migration),'utf8');
  await t.test('install is additive and invitation context does not expand role assignment',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual(await snapshot(db),before);assert.deepEqual(await definitions(db),originalFunctions);
   await db.query('begin');await db.query(sql);await db.query('commit');assert.deepEqual(await snapshot(db),before);
   const context=await rpc(u.head,'settings_role_context');assert.deepEqual(context.allowed_role_ids,originalContext.allowed_role_ids);assert.deepEqual(context.roles,originalContext.roles);
   assert.equal(context.invitation_role_ids.includes(employeeRole),true);const entry=context.invitation_roles.find(r=>r.id===employeeRole);
   assert.equal(entry.invitation_mode,'scoped_employee');assert.deepEqual(entry.permission_codes,['social.tasks.read']);assert.deepEqual(entry.scopes,{'social.tasks.read':'department'});assert.deepEqual(entry.allowed_departments,['Sales']);
   const empty=await rpc(u.emptyManager,'settings_role_context');assert.equal(empty.invitation_role_ids.includes(employeeRole),false);assert.match(empty.invitation_block_reason,/хүрээ/);
   await denied(()=>rpc(u.emptyManager,'authorize_employee_invitation',[employeeRole,'Sales']));
   for(const f of await definitions(db)){const old=originalFunctions.find(x=>x.signature===f.signature);assert.equal(f.acl,old.acl);assert.equal(f.owner,old.owner);}
  });
  let first,second,third;
  await t.test('Head employee invite is scoped, reusable, automatically team-bound and audited',async()=>{
   const proof=await rpc(u.head,'authorize_employee_invitation',[employeeRole,'Sales']);assert.equal(proof.invitation_mode,'scoped_employee');
   first=await invite(u.head);second=await invite(u.head);assert.equal(first.role.id,second.role.id);assert.notEqual(first.role.id,employeeRole);
   assert.equal(first.role.hierarchy_level,0);assert.equal(first.role.scope_department,'Sales');assert.equal(first.role.created_by,u.head);assert.equal(first.role.role_type,'employee');assert.equal(first.role.is_system,false);
   assert.deepEqual(await grantState(first.role.id),{codes:['social.tasks.read'],scopes:{'social.tasks.read':'department'}});
   const own=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[u.head])).rows[0].employee_ids;
   assert.ok(own.includes(first.id)&&own.includes(second.id)&&own.includes(u.employee));assert.equal(own.includes(u.outsideTeam),false);
   const other=(await db.query('select employee_ids from momo_employee_private.delegation_configs where principal_id=$1',[u.otherHead])).rows[0].employee_ids;assert.deepEqual(other,[u.otherEmployee]);
   assert.equal((await rpc(u.head,'settings_role_context')).employees.some(e=>e.id===first.id),true);
   assert.equal((await rpc(u.otherHead,'settings_role_context')).employees.some(e=>e.id===first.id),false);
   const scopes=(await rpc(first.id,'employee_social_context')).scopes;assert.deepEqual(scopes,{'social.tasks.read':'department'});
   await denied(()=>rpc(u.head,'assign_user_role',[u.outsideTeam,first.role.id]));
   const audit=(await db.query("select details from momo_employee_private.audit where action='employee_invited' and record_id=$1",[first.id])).rows[0].details;
   assert.equal(audit.requested_role_id,employeeRole);assert.equal(audit.effective_role_id,first.role.id);assert.equal(audit.team_principal_id,u.head);assert.equal(audit.team_configured_by,u.manager);assert.deepEqual(audit.permission_codes,['social.tasks.read']);
   const history=(await rpc(u.head,'settings_role_history')).find(h=>h.employee_id===first.id&&h.action==='employee_invited');
   assert.ok(history);assert.equal(history.employee_label,'Invited SYNTHETIC');assert.equal(history.details.effective_role_id,first.role.id);assert.ok(history.created_at);
   assert.equal((await rpc(u.manager,'settings_role_history')).some(h=>h.employee_id===first.id),true);
   assert.equal((await rpc(u.otherHead,'settings_role_history')).some(h=>h.employee_id===first.id),false);
   assert.equal((await rpc(u.foreign,'settings_role_history')).some(h=>h.employee_id===first.id),false);
  });
  await t.test('Manager invites own-department Employee and retains existing Head invitation',async()=>{
   const employee=await invite(u.manager);assert.equal(employee.role.hierarchy_level,0);assert.equal(employee.role.scope_department,'Sales');
   assert.deepEqual((await grantState(employee.role.id)).codes,ceiling.sort());
   const proof=await rpc(u.manager,'authorize_employee_invitation',[customHead.id,'Sales']);assert.equal(proof.invitation_mode,'existing_role');
   const head=await invite(u.manager,customHead.id);assert.equal(head.role.id,customHead.id);assert.equal(head.role.hierarchy_level,1);
   await denied(()=>rpc(u.manager,'authorize_employee_invitation',[employeeRole,'Other']));await denied(()=>rpc(u.head,'authorize_employee_invitation',[employeeRole,'Other']));
   await denied(()=>rpc(u.head,'authorize_employee_invitation',[customHead.id,'Sales']));
   await denied(()=>rpc(u.manager,'authorize_employee_invitation',[admin,'Sales']));
  });
  await t.test('invite-only Manager and Head need no general role-authoring or staff-assignment grants',async()=>{
   for(const key of['inviteOnlyManager','inviteOnlyHead']){const context=await rpc(u[key],'settings_role_context');assert.equal(context.can_invite,true);assert.equal(context.can_create_roles,false);assert.equal(context.can_edit_roles,false);assert.equal(context.can_assign_roles,false);
    await rpc(u[key],'authorize_employee_invitation',[employeeRole,'Sales']);const invited=await invite(u[key]);assert.equal(invited.role.hierarchy_level,0);assert.deepEqual((await grantState(invited.role.id)).codes,['social.tasks.read']);
    await denied(()=>rpc(u[key],'settings_save_role',[{name:'Denied new role',permission_codes:[],scopes:{}}]));}
  });
  await t.test('edited or disabled cached roles are never reused or changed behind current holders',async()=>{
   await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'leads.read')",[first.role.id]);
   const edited=await grantState(first.role.id);third=await invite(u.head);assert.notEqual(third.role.id,first.role.id);assert.deepEqual(await grantState(first.role.id),edited);
   assert.equal((await db.query('select role_id from public.user_roles where user_id=$1',[first.id])).rows[0].role_id,first.role.id);
   await db.query('update public.roles set is_active=false where id=$1',[third.role.id]);const next=await invite(u.head);assert.notEqual(next.role.id,third.role.id);
   assert.equal((await db.query('select is_active from public.roles where id=$1',[third.role.id])).rows[0].is_active,false);
   assert.deepEqual(await grantState(next.role.id),{codes:['social.tasks.read'],scopes:{'social.tasks.read':'department'}});
  });
  await t.test('live ceiling, organization, expired session, anonymous and direct helper guards deny',async()=>{
   const foreignRole=(await db.query("select id from public.roles where organization_id=$1 and preset_key='employee'",[foreignOrg])).rows[0].id;
   await denied(()=>rpc(u.head,'authorize_employee_invitation',[foreignRole,'Sales']));await denied(()=>rpc(null,'authorize_employee_invitation',[employeeRole,'Sales'],'anon'));
   await denied(()=>actor(u.head,'select momo_employee_private.materialize_invitation_employee($1,$2,$3)',[u.head,employeeRole,'Sales']));
   await denied(()=>actor(u.head,'select * from momo_employee_private.invitation_employee_roles'));
   const pending=randomUUID(),email='pending-'+pending+'@example.invalid';await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)',[pending,email]);
   const args=[pending,u.head,org,employeeRole,'SYNTHETIC','Pending',email,'00000000','Sales','SYNTHETIC',null,true,sessions.get(u.head)];
   await denied(()=>rpc(u.head,'provision_delegated_invited_user',args));
   await rpc(u.head,'authorize_employee_invitation',[employeeRole,'Sales']);await config(u.manager,u.head,[],'Sales',[u.employee]);
   const beforeRoles=(await db.query('select count(*)::int n from public.roles')).rows[0].n;
   await denied(()=>rpc(null,'provision_delegated_invited_user',args,'service_role'));assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1',[pending])).rows[0].n,0);
   assert.equal((await db.query('select count(*)::int n from public.roles')).rows[0].n,beforeRoles);
   await config(u.manager,u.head,['social.tasks.read'],'Sales',[u.employee]);await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.head)]);
   await denied(()=>rpc(null,'provision_delegated_invited_user',args,'service_role'));await denied(()=>rpc(u.head,'authorize_employee_invitation',[employeeRole,'Sales']));
   await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.head)]);
   await denied(()=>rpc(null,'provision_delegated_invited_user',[...args.slice(0,2),foreignOrg,...args.slice(3)],'service_role'));
   await denied(()=>actor(u.owner,'delete from public.user_roles where user_id=$1',[u.owner]));
   assert.deepEqual({role:(await db.query('select to_jsonb(r) row from public.roles r where id=$1',[employeeRole])).rows[0].row,grants:await grantState(employeeRole)},originalPreset);
  });
  await t.test('rollback restores exact predecessors and retains every invitation, role, team and audit',async()=>{
   const before=await snapshot(db);await db.query('begin');await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));await db.query('commit');assert.deepEqual(await snapshot(db),before);assert.deepEqual(await definitions(db),originalFunctions);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
