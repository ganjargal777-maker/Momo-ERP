// Fresh owned PostgreSQL17, synthetic identities only. No .env or hosted data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261214081057_role_administration_actions.sql';
test('role administration: guarded cards, disabled runtime, atomic explicit transfers and rollback',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),id=()=>randomUUID();
 const u=Object.fromEntries(['owner','otherAdmin','employee','archived','otherOwner','foreign'].map(k=>[k,id()]));
 const org=id(),otherOrg=id();let adminRole,custom,sql,baselineSave;
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(statement,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const action=(payload,user=u.owner)=>rpc(user,'settings_role_action',[payload]);
 const save=(name,codes=['leads.read'],extra={})=>rpc(u.owner,'settings_save_role',[{name,description:'Synthetic role only',permission_codes:codes,scopes:{},...extra}]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501'),invalid=fn=>assert.rejects(fn,e=>e.code==='22023');
 const rows=async table=>(await db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text')).rows;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set([migration,'202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  for(const f of (await readdir(dir)).filter(f=>f.endsWith('.sql')).sort())if(f<migration&&!skip.has(f))await db.query(await readFile(join(dir,f),'utf8'));
  for(const o of [org,otherOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[o,'SYNTHETIC role organization',id()]);
  for(const [key,user]of Object.entries(u)){const o=['otherOwner','foreign'].includes(key)?otherOrg:org;await db.query("insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())",[user,key+'@example.invalid',{organization_id:o}]);await createEmployeeAuthSession(db,user,sessions);}
  for(const o of [org,otherOrg])await db.query('select public.provision_default_roles($1)',[o]);
  for(const [user,o]of [[u.owner,org],[u.otherAdmin,org],[u.otherOwner,otherOrg]])await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[user,o]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,otherOrg,u.otherOwner]);
  adminRole=(await db.query("select id from public.roles where organization_id=$1 and name='Admin'",[org])).rows[0].id;
  sql=await readFile(join(dir,migration),'utf8');baselineSave=(await db.query("select pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure) definition")).rows[0].definition;
  await t.test('migration transaction rollback preserves exact grants, assignments and role fields',async()=>{
   const before=await rows('public.roles'),grants=await rows('public.role_permissions'),links=await rows('public.user_roles');
   await db.query('begin');await db.query(sql);await db.query('rollback');
   assert.deepEqual(await rows('public.roles'),before);assert.deepEqual(await rows('public.role_permissions'),grants);assert.deepEqual(await rows('public.user_roles'),links);
  });
  await db.query(sql);
  await t.test('owner can edit and rename own core Admin while mandatory management stays protected',async()=>{
   const before=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole);assert.equal(before.can_edit,true);assert.equal(before.is_core_admin,true);
   const changed=await save('SYNTHETIC renamed core',before.permission_codes,{id:adminRole,description:'Editable system role'});
   assert.equal(changed.name,'SYNTHETIC renamed core');assert.equal(changed.is_core_admin,true);
   await denied(()=>save('Must rollback',['leads.read'],{id:adminRole}));
   for(const type of ['delete','set_active','merge'])await denied(()=>action({action:type,source_id:adminRole,active:false,confirmed:true}));
   assert.equal(await rpc(u.owner,'has_permission',['users.manage']),true);
  });
  await t.test('system templates editable; copy is independent; duplicate names reject atomically',async()=>{
   const c=await rpc(u.owner,'settings_role_context'),operator=c.roles.find(r=>r.is_system&&r.name==='Operator');
   const edited=await save('SYNTHETIC Оператор',['leads.read','leads.create'],{id:operator.id});assert.equal(edited.is_system,true);
   custom=await action({action:'copy',source_id:operator.id,name:'SYNTHETIC copy'});
   assert.equal(custom.is_system,false);assert.equal(custom.is_core_admin,false);assert.deepEqual(custom.permission_codes,['leads.create','leads.read']);
   const n=(await rows('public.roles')).length;await assert.rejects(()=>save(custom.name),e=>e.code==='23505');assert.equal((await rows('public.roles')).length,n);
  });
  await t.test('cross organization, non-owner, anonymous and direct DML stay denied',async()=>{
   await denied(()=>action({action:'delete',source_id:custom.id,confirmed:true},u.otherOwner));
   await denied(()=>action({action:'copy',source_id:custom.id},u.otherAdmin));
   await denied(()=>rpc(null,'settings_role_action',[{action:'copy',source_id:custom.id}],'anon'));
   await denied(()=>actor(u.owner,'update public.roles set is_active=false where false'));
   await invalid(()=>action({action:'delete',source_id:custom.id}));
  });
  await rpc(u.owner,'assign_user_role',[u.employee,custom.id]);
  await t.test('disabled role denies existing-session core and employee grants without fallback, then enables',async()=>{
   assert.equal(await rpc(u.employee,'has_permission',['leads.read']),true);
   assert.equal((await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===custom.id).employee_count,1);
   await action({action:'set_active',source_id:custom.id,active:false,confirmed:true});
   assert.equal(await rpc(u.employee,'has_permission',['leads.read']),false);
   assert.deepEqual((await rpc(u.employee,'employee_social_context')).capabilities,[]);
   assert.equal((await db.query("select momo_social_private.user_has_permission($1,$2,'leads.read') allowed",[u.employee,org])).rows[0].allowed,false);
   await denied(()=>rpc(u.owner,'assign_user_role',[u.foreign,custom.id]));
   await denied(()=>rpc(u.owner,'assign_user_role',[u.archived,custom.id]));
   assert.equal((await db.query('select count(*)::int n from public.user_roles where role_id=$1',[custom.id])).rows[0].n,1);
   await action({action:'set_active',source_id:custom.id,active:true,confirmed:true});
   assert.equal(await rpc(u.employee,'has_permission',['leads.read']),true);
  });
  await t.test('assigned delete requires explicit replacement; merge moves archived and active staff without union',async()=>{
   await invalid(()=>action({action:'delete',source_id:custom.id,confirmed:true}));
   await rpc(u.owner,'assign_user_role',[u.archived,custom.id]);
   await rpc(u.owner,'settings_archive_employee',[u.archived,id()]);
   const archiveBefore=await rows('momo_employee_private.employee_archives');
   const target=await save('SYNTHETIC retained target',['products.read']);
   const merged=await action({action:'merge',source_id:custom.id,target_id:target.id,confirmed:true});
   assert.equal(merged.employee_count,2);assert.equal((await db.query('select count(*)::int n from public.roles where id=$1',[custom.id])).rows[0].n,0);
   assert.equal((await db.query('select count(*)::int n from public.user_roles where role_id=$1',[target.id])).rows[0].n,2);
   assert.deepEqual((await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===target.id).permission_codes,['products.read']);
   assert.deepEqual(await rows('momo_employee_private.employee_archives'),archiveBefore);
   assert.equal((await db.query('select count(*)::int n from momo_employee_private.role_transfer_context')).rows[0].n,0);
   assert.equal(await rpc(u.employee,'has_permission',['leads.read']),false);assert.equal(await rpc(u.employee,'has_permission',['products.read']),true);
   await action({action:'delete',source_id:target.id,target_id:adminRole,confirmed:true});
  });
  await t.test('self management and last active core Admin cannot be lost through old or direct routes',async()=>{
   const own=await save('SYNTHETIC owner access',['users.manage','settings.manage']);
   await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.owner,own.id]);
   const all=(await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole);
   await denied(()=>save(all.name,all.permission_codes.filter(c=>c!=='users.manage'),{id:adminRole}));
   await denied(()=>rpc(u.owner,'assign_user_role',[u.owner,own.id]));
   await db.query('delete from public.user_roles where user_id=$1 and role_id=$2',[u.owner,own.id]);
   await db.query('delete from public.user_roles where user_id=$1',[u.otherAdmin]);
   await denied(()=>db.query('delete from public.user_roles where user_id=$1',[u.owner]));
   assert.equal(await rpc(u.owner,'has_permission',['settings.manage']),true);
  });
  await t.test('concurrent stale updates serialize to one winner without partial data',async()=>{
   const role=await save('SYNTHETIC concurrent'),payload={action:'set_active',source_id:role.id,active:false,confirmed:true,expected_updated_at:role.updated_at};
   const settled=await Promise.allSettled([action(payload),action(payload)]);
   assert.equal(settled.filter(r=>r.status==='fulfilled').length,1);
   assert.equal(settled.find(r=>r.status==='rejected').reason.code,'40001');
   await assert.rejects(()=>save('Stale',['leads.read'],{id:role.id,expected_updated_at:role.updated_at}),e=>e.code==='40001');
  });
  await t.test('queued role mutation rechecks expired actor session after organization lock',async()=>{
   const role=await save('SYNTHETIC queued'),holder=await connect();
   try{await holder.query('begin');await holder.query('select pg_advisory_xact_lock(hashtextextended($1,110))',[org]);
    const waiting=action({action:'set_active',source_id:role.id,active:false,confirmed:true});
    const rejected=assert.rejects(waiting,e=>e.code==='42501');let blocked=false;
    for(let i=0;i<50;i++){if((await db.query("select count(*)::int n from pg_locks where locktype='advisory' and not granted")).rows[0].n>0){blocked=true;break;}await new Promise(r=>setTimeout(r,20));}
    assert.equal(blocked,true);await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.owner)]);
    await holder.query('commit');await rejected;
    assert.equal((await db.query('select is_active from public.roles where id=$1',[role.id])).rows[0].is_active,true);
   }finally{await holder.query('rollback');await holder.end();await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.owner)]);}
  });
  await t.test('real action grants allow only their operation and legacy manage remains compatible',async()=>{
   const createRole=await save('SYNTHETIC product creator',['products.read','products.create']);
   await rpc(u.owner,'assign_user_role',[u.employee,createRole.id]);
   const product=await rpc(u.employee,'core_save_product',[{sku:'SYNTHETIC-'+id(),name:'Synthetic only',sale_price:10}]);
   await denied(()=>rpc(u.employee,'core_save_product',[{id:product.id,sku:product.sku,name:'Denied edit',expected_updated_at:product.updated_at}]));
   assert.equal((await actor(u.employee,'delete from public.products where id=$1',[product.id])).rowCount,0);
   await save(createRole.name,['products.read','products.update'],{id:createRole.id});
   const updated=await rpc(u.employee,'core_save_product',[{id:product.id,sku:product.sku,name:'Permitted edit',sale_price:11,expected_updated_at:product.updated_at}]);
   assert.equal(updated.name,'Permitted edit');
   await denied(()=>rpc(u.employee,'core_save_product',[{sku:'SYNTHETIC-'+id(),name:'Denied create'}]));
   assert.equal((await actor(u.employee,'delete from public.products where id=$1',[product.id])).rowCount,0);
   await save(createRole.name,['products.read','products.manage'],{id:createRole.id});
   const managed=await rpc(u.employee,'core_save_product',[{sku:'SYNTHETIC-'+id(),name:'Legacy manage allowed'}]);
   assert.equal((await actor(u.employee,'delete from public.products where id=$1',[managed.id])).rowCount,1);
   await save(createRole.name,['products.read','products.delete'],{id:createRole.id});
   assert.equal((await actor(u.employee,'delete from public.products where id=$1',[product.id])).rowCount,1);
   const stockRole=await save('SYNTHETIC warehouse creator',['inventory.read','inventory.create']);
   await rpc(u.owner,'assign_user_role',[u.employee,stockRole.id]);
   const warehouse=await rpc(u.employee,'core_save_warehouse',[{name:'SYNTHETIC warehouse '+id()}]);
   await denied(()=>rpc(u.employee,'core_save_warehouse',[{id:warehouse.id,name:'Denied',expected_updated_at:warehouse.updated_at}]));
   await denied(()=>rpc(u.employee,'core_adjust_inventory',[{}]));
   await save(stockRole.name,['inventory.read','inventory.update'],{id:stockRole.id});
   const changed=await rpc(u.employee,'core_save_warehouse',[{id:warehouse.id,name:'SYNTHETIC warehouse changed',expected_updated_at:warehouse.updated_at}]);assert.equal(changed.name,'SYNTHETIC warehouse changed');
   assert.equal((await actor(u.employee,'delete from public.warehouses where id=$1',[warehouse.id])).rowCount,0);
  });
  await t.test('every finance grant requires finance/director classification or configured owner core Admin',async()=>{
   const role=await save('SYNTHETIC restricted finance',['finance.view','finance.create','finance.manage']);
   await rpc(u.owner,'assign_user_role',[u.employee,role.id]);
   for(const code of ['finance.view','finance.create','finance.manage'])assert.equal(await rpc(u.employee,'has_permission',[code]),false);
   assert.equal((await rpc(u.employee,'employee_social_context')).capabilities.some(c=>c.startsWith('finance.')),false);
   await denied(()=>rpc(u.employee,'core_record_finance',[{request_id:id(),entry_type:'income',amount:1,description:'Synthetic only'}]));
   await save(role.name,['finance.view','finance.create'],{id:role.id,role_type:'finance'});
   assert.equal(await rpc(u.employee,'has_permission',['finance.create']),true);
   const entry=await rpc(u.employee,'core_record_finance',[{request_id:id(),entry_type:'income',amount:1,description:'SYNTHETIC isolated ledger'}]);assert.equal(entry.entry_type,'income');
   const directorRole=await save('SYNTHETIC director finance',['finance.view','finance.create'],{role_type:'director'});
   await rpc(u.owner,'assign_user_role',[u.employee,directorRole.id]);
   assert.equal(await rpc(u.employee,'has_permission',['finance.view']),true);assert.equal(await rpc(u.employee,'has_permission',['finance.create']),true);
   assert.equal(await rpc(u.owner,'has_permission',['finance.manage']),true);
   const policies=(await db.query("select policyname,qual from pg_policies where schemaname='public' and policyname in('leads_delete','orders_delete','call_logs_delete') order by policyname")).rows;
   assert.equal(policies.length,3);for(const policy of policies){assert.match(policy.qual,/\.delete/);assert.doesNotMatch(policy.qual,/orders.cancel|leads.update|calls.create/);}
  });
  await t.test('forward-safe rollback preserves disabled denial and every existing row',async()=>{
   const beforeRoles=await rows('public.roles'),beforeGrants=await rows('public.role_permissions'),beforeLinks=await rows('public.user_roles');
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   await denied(()=>action({action:'copy',source_id:adminRole}));assert.equal((await db.query("select pg_get_functiondef('momo_employee_private.settings_save_role(jsonb)'::regprocedure) definition")).rows[0].definition,baselineSave);
   assert.deepEqual(await rows('public.roles'),beforeRoles);assert.deepEqual(await rows('public.role_permissions'),beforeGrants);assert.deepEqual(await rows('public.user_roles'),beforeLinks);
   assert.equal((await rpc(u.owner,'settings_role_context')).roles.find(r=>r.id===adminRole).can_edit,false);
   assert.equal((await db.query("select pg_get_functiondef('public.bot_staff_access_decision(uuid,text,uuid,uuid,text,text,uuid,uuid)'::regprocedure) definition")).rows[0].definition.includes('and r.is_active'),true);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});

