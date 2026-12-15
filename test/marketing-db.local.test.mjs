// Synthetic identities in a newly owned local Docker PostgreSQL only.
// No hosted clients, credentials, customer records, Meta or catalogue imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';

const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261215063954_marketing_content_tracker_scoped.sql',hierarchy='20261214081728_department_permission_delegation.sql';
const blank=product_id=>({product_id,version:0,change_type:'',work_status:'planned',product_status:'active',description:'',page_names:[],voice_date:null,video_date:null,boost_date:null,repost_date:null,due_date:null,boost_status:'none'});

test('native marketing metadata stays scoped, permission-guarded and separate from the ERP ledger',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required for isolated local DB':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),org=randomUUID(),foreignOrg=randomUUID();
 const users=Object.fromEntries(['owner','reader','manageOnly','employee','foreignOwner','director','manager','head','marketing1','marketing2','outsideTeam','otherDepartment','reviewer','disabledMarketing'].map(key=>[key,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated',overrides={})=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions,overrides);await c.query('set local role '+role);const result=await c.query(sql,args);await c.query('commit');return result;}catch(error){await c.query('rollback');throw error;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated',overrides={})=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role,overrides).then(r=>r.rows[0].value);
 const list=(user,after=null,size=200,assignee=null)=>rpc(user,'marketing_content_list',[after,size,assignee]);
 const save=(user,payload)=>rpc(user,'marketing_content_save',[{assignee_id:user,...payload}]);
 const context=user=>rpc(user,'marketing_content_context');
 const summary=(user,assignee=null)=>rpc(user,'marketing_content_summary',['2026-12-01','2026-12-31',assignee]);
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const business=async()=>Object.fromEntries(await Promise.all(['products','categories','inventory_balances','inventory_movements','orders','finance_entries'].map(async table=>[table,(await db.query('select coalesce(jsonb_agg(to_jsonb(t) order by t::text),\'[]\'::jsonb) rows from public.'+table+' t')).rows[0].rows])));
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Marketing',randomUUID()]);
  for(const[key,id]of Object.entries(users)){
   await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,key+'@example.invalid',{organization_id:key==='foreignOwner'?foreignOrg:org}]);
   const department=['manager','head','marketing1','marketing2','outsideTeam','reviewer','disabledMarketing'].includes(key)?'Маркетинг':'Sales';
   await db.query('update public.profiles set first_name=$2,department=$3 where id=$1',[id,'SYNTHETIC '+key,department]);
   await createEmployeeAuthSession(db,id,sessions);
  }
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const admin=(await db.query("select id from public.roles where organization_id=$1 and name='Admin'",[org])).rows[0].id;
  const employee=(await db.query("select id from public.roles where organization_id=$1 and preset_key='employee'",[org])).rows[0].id;
  for(const[key,user]of Object.entries(users)){
   const preset={director:'director',manager:'manager',head:'department_head'}[key];
   if(preset)await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and preset_key=$3',[user,org,preset]);
   else await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and '+(key==='owner'||key==='foreignOwner'?"name='Admin'":"id=$3"),key==='owner'||key==='foreignOwner'?[user,key==='foreignOwner'?foreignOrg:org]:[user,org,employee]);
  }
  const reviewerRole=(await db.query("insert into public.roles(organization_id,name,description,is_system) values($1,'Meta App Reviewer','SYNTHETIC external review',false) returning id",[org])).rows[0].id;
  await db.query('delete from public.user_roles where user_id=$1',[users.reviewer]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users.reviewer,reviewerRole]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,users.owner,foreignOrg,users.foreignOwner]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  await db.query("update public.profiles set status='disabled' where id=$1",[users.disabledMarketing]);
  const category=(await db.query("insert into public.categories(organization_id,name) values($1,'SYNTHETIC category') returning id",[org])).rows[0].id;
  const products=[];
  for(let i=0;i<3;i++)products.push((await db.query('insert into public.products(organization_id,category_id,sku,name,sale_price,cost_price) values($1,$2,$3,$4,19900,9876) returning id',[org,category,'SYN-'+i,'SYNTHETIC product '+i])).rows[0].id);
  products.sort();
  const foreignProduct=(await db.query("insert into public.products(organization_id,sku,name,sale_price) values($1,'SYN-FOREIGN','SYNTHETIC foreign',99) returning id",[foreignOrg])).rows[0].id;
  const warehouse=(await db.query("insert into public.warehouses(organization_id,name) values($1,'SYNTHETIC warehouse') returning id",[org])).rows[0].id;
  await db.query('insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) values($1,$2,$3,7)',[org,warehouse,products[0]]);
  const baseline=await business(),sql=await readFile(join(dir,migration),'utf8');
  let first;
  await t.test('additive provisioning grants established Marketing staff and trusted monitors without external or Sales access',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.equal((await db.query("select to_regclass('momo_marketing_private.content') name")).rows[0].name,null);
   await db.query(sql);assert.deepEqual(await business(),baseline);
   const grants=(await db.query("select r.is_system,r.is_core_admin,r.name,r.preset_key,rp.permission_code from public.role_permissions rp join public.roles r on r.id=rp.role_id where rp.permission_code like 'marketing.%'")).rows;
   assert.ok(grants.every(g=>g.is_system&&g.is_core_admin&&g.name==='Admin'||g.is_system&&['manager','department_head','director'].includes(g.preset_key)&&g.permission_code==='marketing.read'||g.name==='Маркетинг · Контентын ажилтан'));
   const assignments=(await db.query("select user_id from public.user_roles where role_id=(select role_id from momo_marketing_private.installed_roles where organization_id=$1)",[org])).rows.map(r=>r.user_id).sort();
   assert.deepEqual(assignments,[users.manager,users.head,users.marketing1,users.marketing2,users.outsideTeam].sort());
   assert.equal((await db.query('select count(*)::int n from public.role_permissions where role_id=$1 and permission_code like \'marketing.%\'',[reviewerRole])).rows[0].n,0);
   await denied(()=>context(users.employee));await denied(()=>context(users.reviewer));
   const acl=(await db.query("select relrowsecurity rls,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') api,has_table_privilege('anon',oid,'SELECT') anon,has_table_privilege('service_role',oid,'SELECT') service from pg_class where oid='momo_marketing_private.content'::regclass")).rows[0];
   assert.deepEqual(acl,{rls:true,api:false,anon:false,service:false});
   for(const role of['anon','service_role'])for(const sig of['public.marketing_content_list(uuid,integer,uuid)','public.marketing_content_save(jsonb)','public.marketing_content_create(jsonb)','public.marketing_content_context()','public.marketing_content_summary(date,date,uuid)','momo_marketing_private.content_list(uuid,integer,uuid)','momo_marketing_private.content_save(jsonb)','momo_marketing_private.content_create(jsonb)'])assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') value',[role,sig])).rows[0].value,false);
  });
  await t.test('catalogue list is read-only, cost-free and uses stable bounded keyset pages',async()=>{
   const initial=await list(users.owner);assert.deepEqual(initial.items.map(r=>r.product_id),products);assert.equal(initial.next_cursor,null);
   assert.equal(initial.items[0].id,null);assert.equal(initial.items[0].version,0);assert.equal(initial.items[0].stock,7);assert.equal(initial.items[1].stock,null);
   assert.equal(initial.items[0].category,'SYNTHETIC category');assert.equal(initial.items[0].sale_price,19900);assert.ok(initial.items.every(r=>!Object.keys(r).some(k=>k.includes('cost')||k==='organization_id')));
   assert.equal((await db.query('select count(*)::int n from momo_marketing_private.content')).rows[0].n,0);assert.deepEqual(await business(),baseline);
   const one=await list(users.owner,null,1),two=await list(users.owner,one.next_cursor,1),three=await list(users.owner,two.next_cursor,1);
   assert.deepEqual([...one.items,...two.items,...three.items].map(r=>r.product_id),products);assert.equal(three.next_cursor,null);
   for(const size of[0,201,null])await assert.rejects(()=>list(users.owner,null,size),e=>e.code==='22023');
  });
  await t.test('read/manage permissions are distinct and stock needs separate inventory read authority',async()=>{
   for(const[key,code]of[['reader','marketing.read'],['manageOnly','marketing.manage']]){
    const role=(await db.query('insert into public.roles(organization_id,name,description,is_system) values($1,$2,$3,false) returning id',[org,'SYNTHETIC '+key,'Synthetic isolated test'])).rows[0].id;
    await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2)',[role,code]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users[key],role]);
   }
   assert.ok((await list(users.reader)).items.every(r=>r.stock===null));await denied(()=>save(users.reader,blank(products[0])));
   await denied(()=>list(users.manageOnly));await denied(()=>save(users.manageOnly,blank(products[0])));await denied(()=>list(users.employee));
   await denied(()=>rpc(null,'marketing_content_list',[null,200],'anon'));await denied(()=>actor(users.owner,'select * from momo_marketing_private.content'));
  });
  await t.test('save persists complete metadata and stale/concurrent writes never overwrite it',async()=>{
   const payload={...blank(products[0]),change_type:'video',work_status:'in_progress',description:'SYNTHETIC content brief',page_names:['SYNTHETIC Page'],video_date:'2026-12-15',due_date:'2026-12-17',boost_status:'paused'};
   first=await save(users.owner,payload);assert.equal(first.product_id,products[0]);assert.equal(first.version,1);assert.equal(first.description,payload.description);assert.ok(first.id);assert.equal(Object.hasOwn(first,'organization_id'),false);
   await assert.rejects(()=>save(users.owner,payload),e=>e.code==='40001');
   const versions=await Promise.allSettled([save(users.owner,{...payload,version:1,description:'SYNTHETIC competing A'}),save(users.owner,{...payload,version:1,description:'SYNTHETIC competing B'})]);
   assert.equal(versions.filter(r=>r.status==='fulfilled').length,1);assert.equal(versions.find(r=>r.status==='rejected').reason.code,'40001');
   first=versions.find(r=>r.status==='fulfilled').value;assert.equal(first.version,2);assert.equal((await list(users.owner)).items[0].description,first.description);assert.deepEqual(await business(),baseline);
  });
  await t.test('foreign references, malformed metadata and forged organization/prices are rejected',async()=>{
   await assert.rejects(()=>save(users.owner,blank(foreignProduct)),e=>e.code==='P0002');assert.deepEqual((await list(users.foreignOwner)).items.map(r=>r.product_id),[foreignProduct]);
   const bad=[{version:'0'},{version:0.5},{version:-1},{change_type:'unknown'},{work_status:'published'},{product_status:null},{description:'x'.repeat(12001)},{page_names:'not array'},{page_names:[null]},{page_names:['x'.repeat(101)]},{page_names:Array(21).fill('X')},{page_names:['same','same']},{page_names:[' space ']},{page_names:['line\nbreak']},{video_date:'2026-02-30'},{voice_date:'2026-12-15T10:00Z'},{due_date:7},{boost_status:'spending'},{organization_id:foreignOrg},{sale_price:1},{quantity:3}];
   for(const extra of bad)await assert.rejects(()=>save(users.owner,{...blank(products[1]),...extra}),e=>e.code==='22023',JSON.stringify(extra));
   const incomplete=blank(products[1]);delete incomplete.description;await assert.rejects(()=>save(users.owner,incomplete),e=>e.code==='22023');
   assert.equal((await db.query('select count(*)::int n from momo_marketing_private.content')).rows[0].n,1);assert.deepEqual(await business(),baseline);
  });
  await t.test('each employee owns independent content while canonical explicit subordinate chains constrain monitors',async()=>{
   for(const[key,by,employees]of[['manager','owner',[users.head,users.marketing1]],['head','manager',[users.marketing1]]])await db.query('insert into momo_employee_private.delegation_configs(organization_id,principal_id,configured_by,allowed_codes,departments,employee_ids) values($1,$2,$3,$4,$5,$6)',[org,users[key],users[by],['marketing.read','marketing.manage'],['Маркетинг'],employees]);
   const own=await context(users.marketing1);assert.equal(own.scope,'own');assert.equal(own.can_manage,true);assert.equal(own.can_edit_all,false);assert.deepEqual(own.members.map(m=>m.id),[users.marketing1]);assert.equal(own.actor.organization_id,org);
   const a=await save(users.marketing1,{...blank(products[0]),change_type:'video',description:'SYNTHETIC employee one',video_date:'2026-12-15'});
   const b=await save(users.marketing2,{...blank(products[0]),change_type:'voice',description:'SYNTHETIC employee two',voice_date:'2026-12-15'});
   assert.equal(a.version,1);assert.equal(b.version,1);assert.notEqual(a.id,b.id);assert.equal(a.assignee_id,users.marketing1);assert.equal(b.assignee_id,users.marketing2);
   assert.equal((await list(users.marketing1)).items[0].description,a.description);assert.equal((await list(users.marketing2)).items[0].description,b.description);
   await denied(()=>list(users.marketing1,null,200,users.marketing2));await denied(()=>save(users.marketing1,{...blank(products[0]),assignee_id:users.marketing2,version:b.version}));
   const head=await context(users.head),manager=await context(users.manager),director=await context(users.director);
   assert.equal(head.scope,'team');assert.deepEqual(head.members.map(m=>m.id).sort(),[users.head,users.marketing1].sort());
   assert.deepEqual(manager.members.map(m=>m.id).sort(),[users.manager,users.head,users.marketing1].sort());assert.equal(director.scope,'organization');assert.equal(director.can_edit_all,false);
   assert.ok(director.members.some(m=>m.id===users.marketing2));assert.ok(!director.members.some(m=>m.id===users.reviewer||m.id===users.foreignOwner));
   assert.equal((await list(users.head,null,200,users.marketing1)).items[0].can_edit,false);await denied(()=>list(users.head,null,200,users.marketing2));await denied(()=>list(users.manager,null,200,users.outsideTeam));
   await denied(()=>save(users.head,{...blank(products[0]),assignee_id:users.marketing1,version:a.version}));await denied(()=>save(users.manager,{...blank(products[0]),assignee_id:users.marketing1,version:a.version}));
   assert.equal((await context(users.owner)).can_edit_all,true);assert.equal((await list(users.owner,null,200,users.marketing1)).items[0].can_edit,true);
   const fixed=await save(users.owner,{...blank(products[0]),assignee_id:users.marketing1,version:a.version,description:'SYNTHETIC administrative correction'});assert.equal(fixed.assignee_id,users.marketing1);assert.equal(fixed.version,2);
   await db.query('update momo_employee_private.delegation_configs set employee_ids=$2 where principal_id=$1',[users.manager,[users.head]]);await denied(()=>list(users.head,null,200,users.marketing1));assert.deepEqual((await context(users.head)).members.map(m=>m.id),[users.head]);
   await db.query('update momo_employee_private.delegation_configs set employee_ids=$2 where principal_id=$1',[users.manager,[users.head,users.marketing1]]);
   assert.deepEqual(await business(),baseline);
  });
  await t.test('server-attributed completion and scoped period summaries retain activity when work is reopened',async()=>{
   const a=(await list(users.marketing1)).items[0],payload={...blank(products[0]),version:a.version,work_status:'done',change_type:'video',video_date:'2026-12-15',description:a.description};
   const done=await save(users.marketing1,payload);assert.equal(done.completed_by,users.marketing1);assert.ok(Date.parse(done.completed_at)>Date.now()-60000);
   const kept=await save(users.marketing1,{...payload,version:done.version,description:'SYNTHETIC edited done'});assert.equal(kept.completed_at,done.completed_at);
   const reopened=await save(users.marketing1,{...payload,version:kept.version,work_status:'in_progress'});assert.equal(reopened.completed_at,null);assert.equal(reopened.completed_by,null);
   const one=await summary(users.marketing1),head=await summary(users.head),director=await summary(users.director);
   assert.equal(one.totals.records,1);assert.equal(one.totals.in_progress,1);assert.equal(one.totals.done,0);assert.equal(one.totals.completed_in_period,1);assert.equal(one.totals.updated_in_period,1);assert.equal(one.totals.video,1);assert.deepEqual(one.members.map(m=>m.id),[users.marketing1]);
   assert.equal(head.totals.records,1);assert.ok(director.totals.records>=3);assert.equal(director.totals.voice,1);assert.ok(director.members.every(m=>Object.values(m.totals).every(n=>typeof n==='number'&&n>=0)));
   await denied(()=>summary(users.head,users.marketing2));await denied(()=>summary(users.marketing1,users.marketing2));await denied(()=>summary(users.owner,users.foreignOwner));
   await assert.rejects(()=>rpc(users.owner,'marketing_content_summary',['2026-12-31','2026-12-01',null]),e=>e.code==='22023');
   assert.equal((await rpc(users.marketing1,'marketing_content_summary',['2020-01-01','2020-01-31',null])).totals.completed_in_period,0);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(users.head)]);await denied(()=>context(users.head));await denied(()=>summary(users.head));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(users.head)]);
  });
  await t.test('revoked grants, expired sessions and disabled actors fail closed',async()=>{
   await denied(()=>rpc(users.owner,'marketing_content_list',[null,200],'authenticated',{session_id:randomUUID()}));
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(users.owner)]);await denied(()=>list(users.owner));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(users.owner)]);
   await db.query("update public.profiles set status='disabled' where id=$1",[users.reader]);await denied(()=>list(users.reader));await db.query("update public.profiles set status='active' where id=$1",[users.reader]);
   await db.query("delete from public.role_permissions where role_id=$1 and permission_code='marketing.manage'",[admin]);await denied(()=>save(users.owner,{...blank(products[0]),version:first.version}));assert.equal((await list(users.owner)).items.length,3);
   await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'marketing.manage')",[admin]);
  });
  await t.test('empty-catalog employees create retry-safe owned content and change status without writing ERP products',async()=>{
   const emptyOrg=randomUUID(),emptyOwner=randomUUID(),emptyStaff=randomUUID();
   await db.query('begin');
   await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[emptyOrg,'SYNTHETIC empty catalog',randomUUID()]);
   for(const id of[emptyOwner,emptyStaff])await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,randomUUID()+'@example.invalid',{organization_id:emptyOrg}]);
   await db.query('select public.provision_default_roles($1)',[emptyOrg]);await db.query('select momo_employee_private.seed_presets($1)',[emptyOrg]);
   await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[emptyOwner,emptyOrg]);
   await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2)',[emptyOrg,emptyOwner]);
   const employeeRole=(await db.query("insert into public.roles(organization_id,name,description,is_system,role_type,hierarchy_level) values($1,'SYNTHETIC standalone employee','Synthetic own content',false,'employee',0) returning id",[emptyOrg])).rows[0].id;
   await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'marketing.read'),($1,'marketing.manage')",[employeeRole]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[emptyStaff,employeeRole]);
   await createEmployeeAuthSession(db,emptyOwner,sessions);await createEmployeeAuthSession(db,emptyStaff,sessions);await db.query('commit');
   assert.equal((await list(emptyStaff)).items.length,0);assert.equal((await context(emptyStaff)).standalone_content,true);
   const request={title:'SYNTHETIC standalone content',sku:'SYN-CONTENT',request_id:randomUUID()};
   const create=(user,payload)=>rpc(user,'marketing_content_create',[payload]);
   const results=await Promise.all([create(emptyStaff,request),create(emptyStaff,request)]),created=results[0];
   assert.equal(results[0].id,results[1].id);assert.equal(created.version,1);assert.equal(created.assignee_id,emptyStaff);assert.equal(created.name,request.title);assert.equal(created.sale_price,null);assert.equal(created.stock,null);
   assert.equal((await list(emptyStaff)).items.length,1);assert.equal((await list(emptyOwner,null,200,emptyStaff)).items[0].name,request.title);
   const progressing=await save(emptyStaff,{...blank(created.product_id),version:created.version,work_status:'in_progress',description:'SYNTHETIC real draft text'});
   const done=await save(emptyStaff,{...blank(created.product_id),version:progressing.version,work_status:'done'});assert.equal(done.completed_by,emptyStaff);assert.ok(done.completed_at);
   const replay=await create(emptyStaff,request);assert.equal(replay.id,created.id);assert.equal(replay.version,done.version);assert.equal(replay.work_status,'done');
   await assert.rejects(()=>create(emptyStaff,{...request,title:'Changed request fields'}),e=>e.code==='22023');
   for(const extra of[{assignee_id:emptyOwner},{organization_id:org},{product_id:products[0]},{title:''},{title:'x'.repeat(501)},{sku:'x'.repeat(101)},{request_id:'bad'}])await assert.rejects(()=>create(emptyStaff,{...request,request_id:randomUUID(),...extra}),e=>e.code==='22023');
   await denied(()=>create(users.reader,{...request,request_id:randomUUID()}));await denied(()=>create(users.employee,{...request,request_id:randomUUID()}));await denied(()=>rpc(null,'marketing_content_create',[request],'anon'));
   await assert.rejects(()=>save(emptyStaff,{...blank(randomUUID()),version:0}),e=>e.code==='P0002');await denied(()=>list(users.owner,null,200,emptyStaff));
   const teamContent=await create(users.marketing1,{title:'SYNTHETIC supervised standalone',sku:'',request_id:randomUUID()});
   const monitored=(await list(users.head,null,200,users.marketing1)).items.find(row=>row.product_id===teamContent.product_id);assert.equal(monitored.can_edit,false);assert.equal(monitored.category,'Контент');
   await denied(()=>save(users.head,{...blank(teamContent.product_id),assignee_id:users.marketing1,version:1,work_status:'done'}));
   assert.equal((await db.query('select count(*)::int n from public.products where organization_id=$1',[emptyOrg])).rows[0].n,0);assert.deepEqual(await business(),baseline);
  });
  await t.test('metadata archiving is retained and disable rollback preserves every business/metadata row',async()=>{
   const archived=await save(users.owner,{...blank(products[0]),version:first.version,product_status:'archived',description:first.description});assert.equal(archived.product_status,'archived');assert.equal((await list(users.owner)).items[0].product_status,'archived');
   const content=(await db.query('select * from momo_marketing_private.content order by id')).rows;
   const audit=(await db.query('select * from momo_marketing_private.audit order by id')).rows;
   const installedRole=(await db.query('select role_id from momo_marketing_private.installed_roles where organization_id=$1',[org])).rows[0].role_id;
   await db.query('delete from public.user_roles where user_id=$1 and role_id=$2',[users.marketing2,installedRole]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users.marketing2,installedRole]);
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));
   assert.deepEqual((await db.query('select * from momo_marketing_private.content order by id')).rows,content);assert.deepEqual(await business(),baseline);
   assert.deepEqual((await db.query('select * from momo_marketing_private.audit order by id')).rows,audit);
   assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1 and role_id=$2',[users.marketing2,installedRole])).rows[0].n,1);
   assert.equal((await db.query('select count(*)::int n from public.user_roles where user_id=$1 and role_id=$2',[users.marketing1,installedRole])).rows[0].n,0);
   await denied(()=>list(users.owner));await denied(()=>save(users.owner,{...blank(products[0]),version:archived.version}));
   assert.equal((await db.query("select count(*)::int n from public.role_permissions rp join public.roles r on r.id=rp.role_id where rp.permission_code='marketing.read' and r.name='SYNTHETIC reader'")).rows[0].n,1);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
