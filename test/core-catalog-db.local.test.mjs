// Isolated synthetic PostgreSQL; no hosted identities, mail, Meta or business writes.
import test from 'node:test';import assert from 'node:assert/strict';import{randomUUID}from'node:crypto';
import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';
import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const migration='20261215051933_core_catalog_media_import.sql',hierarchy='20261214081728_department_permission_delegation.sql';
const granular=['settings.read','users.read','users.invite','users.assign_role','roles.create','roles.update','roles.delete'];
test('catalogue media and approved metadata imports are atomic scoped idempotent and safely reversible',
 {skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db;const sessions=new Map(),org=randomUUID(),foreignOrg=randomUUID();
 const u=Object.fromEntries(['owner','secondAdmin','director','manager','head','employee','outsideTeam','otherEmployee','menuOnly','userViewer','systemOnly','foreignOwner'].map(key=>[key,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const result=await c.query(statement,args);await c.query('commit');return result;}catch(error){await c.query('rollback');throw error;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value);
 const denied=fn=>assert.rejects(fn,error=>error.code==='42501');
 const save=(user,name,codes,extra={})=>rpc(user,'settings_save_role',[{name,description:'Synthetic Settings regression',permission_codes:codes,scopes:{},...extra}]);
 const cfg=(user,target,codes,employees=[])=>rpc(user,'settings_save_delegation',[{principal_id:target,allowed_codes:codes,departments:['Sales'],employee_ids:employees}]);
 const links=()=>db.query('select * from public.user_roles order by user_id,role_id').then(r=>r.rows);
 const grants=()=>db.query('select * from public.role_permissions order by role_id,permission_code').then(r=>r.rows);
 const roles=()=>db.query('select * from public.roles order by id').then(r=>r.rows);
 const definition=signature=>db.query('select pg_get_functiondef($1::regprocedure) value',[signature]).then(r=>r.rows[0].value);
 let adminRole,directorRole,managerRole,headRole,employeeRole,sql;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  const files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<='20261214125908_core_admin_catalogue_grant_authority.sql'&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  for(const id of [org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Settings regression',randomUUID()]);
  for(const[key,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,key+'@example.invalid',{organization_id:key==='foreignOwner'?foreignOrg:org}]);await db.query('update public.profiles set department=$2,first_name=$3 where id=$1',[id,key==='otherEmployee'?'Other':'Sales','SYNTHETIC '+key]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of [org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  const catalog=(await db.query('select id,name,preset_key from public.roles where organization_id=$1',[org])).rows;
  adminRole=catalog.find(r=>r.name==='Admin').id;directorRole=catalog.find(r=>r.preset_key==='director').id;managerRole=catalog.find(r=>r.preset_key==='manager').id;headRole=catalog.find(r=>r.preset_key==='department_head').id;employeeRole=catalog.find(r=>r.preset_key==='employee').id;
  for(const[user,role]of[[u.owner,adminRole],[u.secondAdmin,adminRole],[u.director,directorRole],[u.manager,managerRole],[u.head,headRole],...[u.employee,u.outsideTeam,u.otherEmployee,u.menuOnly,u.userViewer,u.systemOnly].map(user=>[user,employeeRole])])await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[user,role]);
  await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u.foreignOwner,foreignOrg]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreignOwner]);
  for(const role of[managerRole,headRole])for(const code of['leads.read','leads.create'])await db.query('insert into public.role_permissions(role_id,permission_code) values($1,$2) on conflict do nothing',[role,code]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  const original=(await db.query("select pg_get_functiondef('public.core_save_product(jsonb)'::regprocedure) definition,(select proacl::text from pg_proc where oid='public.core_save_product(jsonb)'::regprocedure) acl")).rows[0];
  const baseProduct={sku:'SYN-BASE',name:'SYNTHETIC baseline',category_id:null,sale_price:20,cost_price:10,discount_price:0,is_active:true};
  const legacy=await rpc(u.owner,'core_save_product',[baseProduct]);
  const baselineRoles=await roles(),baselineLinks=await links(),baselineGrants=await grants();
  const counts=async()=>Object.fromEntries(await Promise.all(['inventory_balances','inventory_movements','finance_entries','orders'].map(async table=>[table,(await db.query('select count(*)::int n from public.'+table)).rows[0].n])));
  const businessCounts=await counts();let creatorRole,editorRole,created,category;
  await t.test('additive install is transactional data-preserving and exact-source private snapshot is protected',async()=>{
   await db.query('begin');await db.query(await readFile(join(dir,migration),'utf8'));await db.query('rollback');assert.equal((await db.query("select count(*)::int n from information_schema.columns where table_schema='public' and table_name='products' and column_name='image_url'")).rows[0].n,0);
   await db.query(await readFile(join(dir,migration),'utf8'));assert.deepEqual(await roles(),baselineRoles);assert.deepEqual(await links(),baselineLinks);assert.deepEqual(await grants(),baselineGrants);assert.deepEqual(await counts(),businessCounts);
   const row=(await db.query('select * from public.products where id=$1',[legacy.id])).rows[0];assert.equal(row.image_url,null);assert.equal(row.barcode,null);assert.equal(row.name,baseProduct.name);
   const baseline=(await db.query('select * from momo_core_private.catalog_extension_baselines')).rows[0];assert.equal(baseline.definition,original.definition);assert.equal(baseline.acl,original.acl);
   const acl=(await db.query("select relrowsecurity rls,has_table_privilege('anon',oid,'SELECT') anon,has_table_privilege('authenticated',oid,'SELECT') api,has_table_privilege('service_role',oid,'SELECT') service from pg_class where oid='momo_core_private.catalog_extension_baselines'::regclass")).rows[0];assert.deepEqual(acl,{rls:true,anon:false,api:false,service:false});
   for(const role of['anon','service_role'])for(const signature of['public.core_catalog_context()','public.core_save_category(jsonb)','public.core_catalog_import(jsonb)'])assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') value',[role,signature])).rows[0].value,false);
   assert.equal((await rpc(u.owner,'core_catalog_context')).version,1);
   creatorRole=await save(u.owner,'SYNTHETIC catalog creator',['products.read','products.create']);editorRole=await save(u.owner,'SYNTHETIC catalog editor',['products.read','products.update']);
   await rpc(u.owner,'assign_user_role',[u.menuOnly,creatorRole.id]);await rpc(u.owner,'assign_user_role',[u.userViewer,editorRole.id]);
   await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'products.read') on conflict do nothing",[employeeRole]);
  });
  await t.test('legacy payload survives and explicit image/barcode save is idempotent validated and CAS-protected',async()=>{
   const old=await rpc(u.owner,'core_save_product',[{...baseProduct,sku:'SYN-LEGACY',name:'SYNTHETIC old client'}]);assert.equal(old.image_url,null);
   const payload={...baseProduct,request_id:randomUUID(),sku:'SYN-MEDIA',name:'SYNTHETIC media',image_url:'https://example.invalid/item.png',barcode:'000007'};
   created=await rpc(u.menuOnly,'core_save_product',[payload]);assert.equal(created.barcode,'000007');assert.equal(created.image_url,payload.image_url);assert.deepEqual(await rpc(u.menuOnly,'core_save_product',[payload]),created);
   assert.equal((await db.query('select count(*)::int n from public.products where organization_id=$1 and sku=$2',[org,payload.sku])).rows[0].n,1);
   await assert.rejects(()=>rpc(u.menuOnly,'core_save_product',[{...payload,name:'Different request body'}]),e=>e.code==='23505');
   for(const image of['javascript:alert(1)','https://user:password@example.invalid/a.png','http://example.invalid/a.png'])await assert.rejects(()=>rpc(u.menuOnly,'core_save_product',[{...baseProduct,sku:randomUUID(),image_url:image}]),e=>e.code==='22023');
   await assert.rejects(()=>rpc(u.menuOnly,'core_save_product',[{...baseProduct,sku:randomUUID(),quantity:12}]),e=>e.code==='22023');
   await denied(()=>rpc(u.employee,'core_save_product',[{...baseProduct,sku:'SYN-FORBIDDEN'}]));
   await assert.rejects(()=>rpc(u.userViewer,'core_save_product',[{...baseProduct,id:created.id,sku:created.sku,expected_updated_at:'2000-01-01T00:00:00Z'}]),e=>e.code==='40001');
  });
  await t.test('reviewed atomic import replays once and rolls back every row on invalid reference or duplicate',async()=>{
   category=await rpc(u.menuOnly,'core_save_category',[{name:'SYNTHETIC category',request_id:randomUUID()}]);
   const payload={request_id:randomUUID(),rows:[{...baseProduct,sku:'SYN-I-1',category_id:category.id},{...baseProduct,sku:'SYN-I-2',image_url:'https://example.invalid/two.png',barcode:'1234567890123'}]};
   const result=await rpc(u.menuOnly,'core_catalog_import',[payload]);assert.deepEqual(result,{request_id:payload.request_id,total:2,created:2,updated:0});assert.deepEqual(await rpc(u.menuOnly,'core_catalog_import',[payload]),result);
   assert.equal((await db.query("select count(*)::int n from public.products where organization_id=$1 and sku like 'SYN-I-%'",[org])).rows[0].n,2);
   const bad={request_id:randomUUID(),rows:[{...baseProduct,sku:'SYN-ATOMIC-ONE'},{...baseProduct,sku:'SYN-ATOMIC-TWO',image_url:'javascript:forbidden'}]};await assert.rejects(()=>rpc(u.menuOnly,'core_catalog_import',[bad]),e=>e.code==='22023');assert.equal((await db.query("select count(*)::int n from public.products where sku like 'SYN-ATOMIC-%'")).rows[0].n,0);
   await assert.rejects(()=>rpc(u.menuOnly,'core_catalog_import',[{request_id:randomUUID(),rows:[{...baseProduct,sku:'SYN-DUP'},{...baseProduct,sku:'SYN-DUP'}]}]),e=>e.code==='23505');
   const foreign=await db.query("insert into public.categories(organization_id,name) values($1,'SYNTHETIC foreign') returning id",[foreignOrg]);await assert.rejects(()=>rpc(u.menuOnly,'core_catalog_import',[{request_id:randomUUID(),rows:[{...baseProduct,sku:'SYN-FOREIGN-REF',category_id:foreign.rows[0].id}]}]),e=>e.code==='23514');
   assert.deepEqual(await counts(),businessCounts);
  });
  await t.test('update requires reviewed version and revoked rights deny cached import replay',async()=>{
   const payload={request_id:randomUUID(),rows:[{...baseProduct,id:created.id,expected_updated_at:created.updated_at,sku:created.sku,name:'SYNTHETIC edited',image_url:created.image_url,barcode:created.barcode}]};
   const result=await rpc(u.userViewer,'core_catalog_import',[payload]);assert.equal(result.updated,1);assert.deepEqual(await rpc(u.userViewer,'core_catalog_import',[payload]),result);await denied(()=>rpc(u.employee,'core_catalog_import',[payload]));
   const changed=await save(u.owner,editorRole.name,['products.read'],{id:editorRole.id});assert.equal(changed.permission_codes.includes('products.update'),false);await denied(()=>rpc(u.userViewer,'core_catalog_import',[payload]));
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.menuOnly)]);await denied(()=>rpc(u.menuOnly,'core_catalog_context'));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.menuOnly)]);
  });
  await t.test('category save is explicit idempotent tenant-bound and does not create stock/finance',async()=>{
   const payload={name:'SYNTHETIC named category',request_id:randomUUID()};const first=await rpc(u.menuOnly,'core_save_category',[payload]);assert.deepEqual(await rpc(u.menuOnly,'core_save_category',[payload]),first);await denied(()=>rpc(u.employee,'core_save_category',[{name:'Forbidden',request_id:randomUUID()}]));assert.deepEqual(await counts(),businessCounts);
  });
  await t.test('exact legacy rollback retains every product category barcode image audit and receipt',async()=>{
   const retained=async()=>({products:(await db.query('select * from public.products order by id')).rows,categories:(await db.query('select * from public.categories order by id')).rows,audit:(await db.query('select * from public.audit_logs order by id')).rows,receipts:(await db.query('select * from momo_core_private.operation_receipts order by organization_id,actor_id,operation,request_id')).rows});
   const before=await retained();await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));assert.deepEqual(await retained(),before);const source=(await db.query("select pg_get_functiondef('public.core_save_product(jsonb)'::regprocedure) definition,(select proacl::text from pg_proc where oid='public.core_save_product(jsonb)'::regprocedure) acl")).rows[0];assert.deepEqual(source,original);
   assert.equal((await db.query("select to_regprocedure('public.core_catalog_context()') value")).rows[0].value,null);assert.equal((await db.query("select barcode from public.products where id=$1",[created.id])).rows[0].barcode,'000007');assert.deepEqual(await counts(),businessCounts);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});