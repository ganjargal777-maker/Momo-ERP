// One disposable loopback-only PostgreSQL acceptance. Synthetic data exclusively.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { startDockerPostgres15, LOCAL_PG17_IMAGE_TAG } from '../scripts/local-social-docker.mjs';
import { installEmployeeAuthSessionFixture, createEmployeeAuthSession, setEmployeeAuthClaims } from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),target='20261215054241_sis_read_only_integration.sql';
const dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('SIS manual catalog staging, tenant/session authority, duplicate safety and retained rollback',{
 skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required; never use hosted database':false,timeout:180000
},async t=>{
 let cluster,db,proof;const sessions=new Map(),checks=[],prerequisites=[];
 const ids=Object.fromEntries(['org','foreignOrg','admin','foreignAdmin','staff','product','foreignProduct','warehouse'].map(key=>[key,randomUUID()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:20000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated',overrides={})=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions,overrides);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,payload,role='authenticated',overrides={})=>actor(user,'select public.'+name+'('+(payload===undefined?'':'$1')+') value',payload===undefined?[]:[payload],role,overrides).then(r=>r.rows[0].value);
 const reject=(fn,codes=['42501'])=>assert.rejects(fn,e=>codes.includes(e.code));
 const run=async(name,fn)=>{let failure;await t.test(name,async()=>{try{await fn();}catch(e){failure=e;throw e;}});if(failure)throw failure;checks.push({name,status:'PASS'});};
 const hash=text=>createHash('sha256').update(text).digest('hex');
 const payload=(rows,file='synthetic-export-1')=>({source_file_name:file+'.xlsx',source_sha256:hash(file),captured_at:new Date().toISOString(),rows});
 const sourceRows=[{code:'SYNTH-001',name:'SIS synthetic matched',sale_price:150,cost_price:80,total_stock:999,category:'SIS category',product_number:'not-a-barcode'},
  {code:'SYNTH-NEW',name:'SIS synthetic staged',sale_price:200,cost_price:100,total_stock:3,department:'SIS department',discount_price:190}];
 let first,baselineProducts,baselineStock;
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  // Historical text-patch migrations compare LF bodies; normalize Git's
  // Windows checkout line endings without changing their authored SQL files.
  for(const file of(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<target&&!skip.has(f)).sort()){const sql=await readFile(join(dir,file),'utf8');await db.query(sql.replace(/\r\n/gu,'\n'));prerequisites.push({file,sha256:hash(sql)});}
  for(const org of[ids.org,ids.foreignOrg]){await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'SYNTHETIC SIS fixture',randomUUID()]);await db.query('select public.provision_default_roles($1)',[org]);await db.query('select momo_employee_private.seed_presets($1)',[org]);}
  for(const key of['admin','foreignAdmin','staff']){const org=key==='foreignAdmin'?ids.foreignOrg:ids.org;await db.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[ids[key],ids[key]+'@example.invalid',{organization_id:org}]);await createEmployeeAuthSession(db,ids[key],sessions);await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and '+(key==='staff'?"preset_key='employee'":"is_core_admin"),[ids[key],org]);}
  for(const [product,org]of[[ids.product,ids.org],[ids.foreignProduct,ids.foreignOrg]])await db.query("insert into public.products(id,organization_id,sku,name,sale_price,cost_price) values($1,$2,'SYNTH-001','ERP synthetic baseline',100,50)",[product,org]);
  await db.query("insert into public.warehouses(id,organization_id,name) values($1,$2,'SYNTHETIC warehouse')",[ids.warehouse,ids.org]);
  await db.query('insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) values($1,$2,$3,7)',[ids.org,ids.warehouse,ids.product]);
  baselineProducts=(await db.query('select to_jsonb(p) row from public.products p order by id')).rows;
  baselineStock=(await db.query('select to_jsonb(b) row from public.inventory_balances b')).rows;
  const migration=await readFile(join(dir,target),'utf8');
  await run('transaction rollback installs no objects and additive install preserves original core data',async()=>{
   await db.query('begin');await db.query(migration);await db.query('rollback');assert.equal((await db.query("select to_regnamespace('momo_sis_private') value")).rows[0].value,null);await db.query(migration);
   assert.deepEqual((await db.query('select to_jsonb(p) row from public.products p order by id')).rows,baselineProducts);
  });
  await run('private RLS/ACL and public invoker RPCs deny anon service and nonadmin staff',async()=>{
   for(const name of['settings','runs','import_rejections','catalog','order_identity','delivery_snapshots','outbox']){const row=(await db.query("select relrowsecurity rls,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') api,has_table_privilege('service_role',oid,'SELECT,INSERT,UPDATE,DELETE') service from pg_class where oid=$1::regclass",['momo_sis_private.'+name])).rows[0];assert.deepEqual(row,{rls:true,api:false,service:false});}
   for(const name of['sis_connection_status()','sis_save_settings(jsonb)','sis_import_catalog(jsonb)','sis_request_sync(jsonb)','sis_catalog_list(jsonb)']){const row=(await db.query('select prosecdef definer,has_function_privilege(\'anon\',oid,\'execute\') anon,has_function_privilege(\'service_role\',oid,\'execute\') service from pg_proc where oid=$1::regprocedure',['public.'+name])).rows[0];assert.deepEqual(row,{definer:false,anon:false,service:false});}
   await reject(()=>rpc(ids.staff,'sis_connection_status'));await reject(()=>rpc(null,'sis_connection_status',undefined,'anon'));await reject(()=>rpc(null,'sis_connection_status',undefined,'service_role'));
   await reject(()=>actor(ids.admin,'select * from momo_sis_private.catalog'));
   await reject(()=>actor(ids.admin,'select momo_sis_private.admin_org()'));
   const status=await rpc(ids.admin,'sis_connection_status');assert.equal(status.settings.auto_enabled,false);assert.equal(status.settings.order_time,'21:10');assert.equal(status.catalog_total,0);
  });
  await run('manual catalog import is durable, exactly matches SKU and never updates core price or stock',async()=>{
   first=payload(sourceRows);const result=await rpc(ids.admin,'sis_import_catalog',first);assert.equal(result.imported,2);assert.equal(result.matched,1);assert.equal(result.staged,1);assert.equal(result.updated,0);
   const list=await rpc(ids.admin,'sis_catalog_list',{limit:1,offset:0,search:'SYNTH-001'});assert.equal(list.total,1);assert.equal(list.rows[0].erp_product_id,ids.product);assert.equal(list.rows[0].match_state,'exact_sku');assert.equal(list.rows[0].sale_price,150);assert.equal(list.rows[0].erp_sale_price,100);assert.equal(list.rows[0].total_stock,999);assert.equal(list.rows[0].product_number,'not-a-barcode');assert.equal(list.rows[0].barcode,undefined);
   assert.deepEqual((await db.query('select to_jsonb(p) row from public.products p order by id')).rows,baselineProducts);assert.deepEqual((await db.query('select to_jsonb(b) row from public.inventory_balances b')).rows,baselineStock);
   const foreign=await rpc(ids.foreignAdmin,'sis_catalog_list',{});assert.equal(foreign.total,0);assert.deepEqual(foreign.rows,[]);
   assert.equal((await rpc(ids.admin,'sis_connection_status')).counts.products_updated,0);
  });
  await run('file replay is stable and changed body duplicate codes malformed totals and old snapshots reject atomically',async()=>{
   const result=await rpc(ids.admin,'sis_import_catalog',first);assert.equal(result.replayed,true);assert.equal((await rpc(ids.admin,'sis_connection_status')).counts.catalog_imported,2);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',{...first,rows:[{...sourceRows[0],sale_price:151}]}),['23505']);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',payload([sourceRows[0],sourceRows[0]],'duplicate')),['23505']);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',payload([{...sourceRows[0],sale_price:-1}],'negative')),['22023']);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',payload([{...sourceRows[0],organization_id:ids.foreignOrg}],'foreign-field')),['22023']);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',{...payload([sourceRows[0]],'old'),captured_at:'2020-01-01T00:00:00Z'}),['40001']);
   assert.equal((await rpc(ids.admin,'sis_catalog_list',{})).total,2);
   const next=payload([{code:'SYNTH-001',name:'SIS newest name',total_stock:4}],'next');await rpc(ids.admin,'sis_import_catalog',next);const row=(await rpc(ids.admin,'sis_catalog_list',{search:'SYNTH-001'})).rows[0];assert.equal(row.sale_price,150);assert.equal(row.total_stock,4);assert.equal(row.product_number,'not-a-barcode');
   assert.equal(Date.parse(row.field_captured_at.sale_price),Date.parse(first.captured_at));assert.equal(Date.parse(row.field_captured_at.total_stock),Date.parse(next.captured_at));
  });
  await run('read requests and scheduling controls expose blockers and cannot enable automatic writes',async()=>{
   const save=await rpc(ids.admin,'sis_save_settings',{order_time:'22:15',auto_enabled:false});assert.equal(save.settings.order_time,'22:15');assert.equal(save.next_orders_at,null);
   await reject(()=>rpc(ids.admin,'sis_save_settings',{auto_enabled:true}),['22023']);await reject(()=>rpc(ids.admin,'sis_save_settings',{organization_id:ids.foreignOrg}),['22023']);
   assert.equal((await rpc(ids.admin,'sis_request_sync',{kind:'read'})).reason,'official_api_contract_required');
   assert.equal((await rpc(ids.admin,'sis_connection_status')).history[0].status,'blocked');
   await reject(()=>rpc(ids.admin,'sis_catalog_list',{limit:1000}),['22023']);await reject(()=>rpc(ids.admin,'sis_catalog_list',{search:'',offset:-1}),['22023']);
  });
  await run('quarantined source rows persist sanitized receipts and participate in immutable file replay',async()=>{
   const request={...payload([{code:'SYNTH-VALID',name:'SIS accepted remainder'}],'quarantine'),source_total:3,rejected_rows:[{row:3,code:'duplicate_sku',message:'untrusted source text'},{row:4,code:'invalid_stock',message:'untrusted source text'}]};
   const receipt=await rpc(ids.admin,'sis_import_catalog',request);assert.equal(receipt.imported,1);assert.equal(receipt.errors,2);assert.equal(receipt.source_total,3);
   const errors=(await rpc(ids.admin,'sis_connection_status')).errors;assert.equal(errors.length,2);assert.equal(errors[0].source_row,3);assert.equal(JSON.stringify(errors).includes('untrusted source text'),false);
   assert.equal((await rpc(ids.admin,'sis_connection_status')).catalog_total,3);assert.equal((await rpc(ids.foreignAdmin,'sis_connection_status')).errors.length,0);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',{...request,rejected_rows:[{row:3,code:'invalid_name'},{row:4,code:'invalid_stock'}]}),['23505']);
   await reject(()=>rpc(ids.admin,'sis_import_catalog',{...payload([],'invalid-rejection'),source_total:1,rejected_rows:[{row:1,code:'invalid_stock'}]}),['22023']);
  });
  await run('stored session revocation immediately denies SIS even with retained claims',async()=>{
   await reject(()=>rpc(ids.admin,'sis_connection_status',undefined,'authenticated',{exp:1}));const sid=sessions.get(ids.admin);await db.query('update auth.sessions set not_after=now()-interval \'1 minute\' where id=$1',[sid]);await reject(()=>rpc(ids.admin,'sis_connection_status'));await db.query('update auth.sessions set not_after=now()+interval \'1 hour\' where id=$1',[sid]);
  });
  await run('optional core barcodes cannot override contradictory product codes or create double links',async()=>{
   // Support both older and current core; never remove a core-owned column.
   const barcodeProduct=randomUUID(),hadBarcode=(await db.query("select exists(select 1 from information_schema.columns where table_schema='public' and table_name='products' and column_name='barcode') value")).rows[0].value;
   if(!hadBarcode)await db.query('alter table public.products add column barcode text');
   await db.query("insert into public.products(id,organization_id,sku,name,barcode) values($1,$2,'SYNTH-BARCODE','ERP synthetic barcode baseline','SYNTH-BARCODE-1')",[barcodeProduct,ids.org]);
   try{
    const conflict=await rpc(ids.admin,'sis_import_catalog',payload([{code:'SYNTH-BARCODE',name:'SIS conflicting identity',barcode:'SYNTH-BARCODE-2'}],'barcode-conflict'));
    assert.equal(conflict.matched,0);assert.equal(conflict.errors,1);let row=(await rpc(ids.admin,'sis_catalog_list',{search:'SYNTH-BARCODE'})).rows[0];assert.equal(row.match_state,'identity_conflict');assert.equal(row.erp_product_id,null);
    const alias=await rpc(ids.admin,'sis_import_catalog',payload([{code:'SYNTH-ALIAS',name:'SIS contradictory code',barcode:'SYNTH-BARCODE-1'}],'barcode-alias'));
    assert.equal(alias.matched,0);row=(await rpc(ids.admin,'sis_catalog_list',{search:'SYNTH-ALIAS'})).rows[0];assert.equal(row.match_state,'identity_conflict');assert.equal(row.erp_product_id,null);
   }finally{await db.query('delete from public.products where id=$1',[barcodeProduct]);if(!hadBarcode)await db.query('alter table public.products drop column barcode');}
   assert.deepEqual((await db.query('select to_jsonb(p) row from public.products p order by id')).rows,baselineProducts);
  });
  await run('durable unknown outbound rows cannot blindly retry change payload or duplicate ERP identity',async()=>{
   const erpId=randomUUID(),key='momo:'+erpId,body={synthetic:true},sha=hash(JSON.stringify(body));const out=(await db.query("insert into momo_sis_private.outbox(organization_id,kind,erp_id,idempotency_key,payload,payload_sha256,state,cutoff_at) values($1,'order',$2,$3,$4,$5,'needs_reconciliation',now()) returning id",[ids.org,erpId,key,body,sha])).rows[0].id;
   await reject(()=>db.query("update momo_sis_private.outbox set state='pending' where id=$1",[out]),['23514']);await reject(()=>db.query("update momo_sis_private.outbox set payload='{}' where id=$1",[out]),['23514']);
   await reject(()=>db.query("insert into momo_sis_private.outbox(organization_id,kind,erp_id,idempotency_key,payload,payload_sha256,state,cutoff_at) values($1,'order',$2,$3,'{}',$4,'blocked',now())",[ids.org,erpId,key,sha]),['23505']);
   const status=(await db.query('select state,next_attempt_at from momo_sis_private.outbox where id=$1',[out])).rows[0];assert.deepEqual(status,{state:'needs_reconciliation',next_attempt_at:null});
  });
  await run('feature rollback revokes APIs while retaining every imported snapshot and request',async()=>{
   const before=(await db.query('select to_jsonb(c) row from momo_sis_private.catalog c order by code')).rows;await db.query(await readFile(join(root,'supabase/rollback',target),'utf8'));assert.deepEqual((await db.query('select to_jsonb(c) row from momo_sis_private.catalog c order by code')).rows,before);await reject(()=>rpc(ids.admin,'sis_connection_status'));assert.equal((await db.query('select count(*)::int n from momo_sis_private.outbox')).rows[0].n,1);
   assert.deepEqual((await db.query('select to_jsonb(p) row from public.products p order by id')).rows,baselineProducts);assert.deepEqual((await db.query('select to_jsonb(b) row from public.inventory_balances b')).rows,baselineStock);
  });
  proof={status:'PASS',scope:'isolated synthetic PostgreSQL17 only',checked_at:new Date().toISOString(),migration_sha256:hash(migration),prerequisite_migrations:prerequisites,checks,production_writes:0,provider_requests:0,core_product_mutations:0,core_stock_mutations:0};
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
 if(proof)await writeFile(join(root,'docs/evidence/sis-db-local.json'),JSON.stringify({...proof,owned_fixture_cleaned:true},null,2)+'\n');
});
