// One isolated synthetic fixture; never loads source workbook, hosted credentials or production rows.
import test from 'node:test';import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises';import {join,resolve} from 'node:path';
import pg from 'pg';import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),filename='20261215073713_sis_catalog_products_bridge.sql',compatibility='20261215100330_sis_core_admin_catalog_manage_compatibility.sql';
test('SIS Admin import exact identity, replay, tenant isolation, private stock and retained rollback',{skip:!process.env.MOMO_LOCAL_DOCKER_BIN?'Explicit local Docker binary required':false,timeout:180000},async t=>{
 let cluster,db,proof;const sessions=new Map(),id=randomUUID,checks=[],ids=Object.fromEntries(['org','otherOrg','admin','reader','foreign','readRole','foreignRole','existing'].map(k=>[k,id()]));
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,connectionTimeoutMillis:5000,statement_timeout:30000});await c.connect();return c;};
 const as=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,payload)=>as(user,'select public.'+name+'('+(payload===undefined?'':'$1')+') value',payload===undefined?[]:[payload]).then(r=>r.rows[0].value);
 const rejects=(call,codes=['42501'])=>assert.rejects(call,e=>codes.includes(e.code));
 const snapshot=async table=>(await db.query('select to_jsonb(r) value from '+table+' r order by to_jsonb(r)::text')).rows;
 const check=async(name,fn)=>{let failure;await t.test(name,async()=>{try{await fn();}catch(e){failure=e;throw e;}});if(failure)throw failure;checks.push({name,status:'PASS'});};
 const row=(code,number,n,extra={})=>({row:n,code,name:'SYNTHETIC '+code,category:'SYNTHETIC category',department:'SYNTHETIC department',sale_price:100,discount_price:null,cost_price:null,total_stock:9,product_number:number,source_created_at:'2026-01-01',...extra});
 const payload=(rows,hash='a',rejections=[])=>({file_sha256:hash.repeat(64),file_name:'SYNTHETIC.xlsx',captured_at:new Date().toISOString(),total_rows:rows.length+rejections.length,rows,rejections});
 try{
  cluster=await startDockerPostgres15({dockerBin:process.env.MOMO_LOCAL_DOCKER_BIN,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();
  await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);
  const migrations=join(root,'supabase/migrations'),skip=new Set([filename,'202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql','20261215072951_core_regional_order_intakes.sql','20261215074024_messenger_commerce_qualification.sql','20261215074339_commerce_dashboard_summary.sql']);
  for(const file of(await readdir(migrations)).filter(n=>n.endsWith('.sql')&&n<'20261215054241_sis_read_only_integration.sql').sort())if(!skip.has(file))await db.query((await readFile(join(migrations,file),'utf8')).replace(/\r\n/gu,'\n'));
  for(const org of[ids.org,ids.otherOrg]){await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'SYNTHETIC SIS organization',id()]);await db.query('select public.provision_default_roles($1)',[org]);await db.query('select momo_employee_private.seed_presets($1)',[org]);}
  for(const user of[ids.admin,ids.reader,ids.foreign]){await db.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[user,'synthetic-'+user+'@example.invalid',JSON.stringify({organization_id:user===ids.foreign?ids.otherOrg:ids.org})]);await createEmployeeAuthSession(db,user,sessions);}
  for(const[user,org]of[[ids.admin,ids.org],[ids.foreign,ids.otherOrg]])await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and is_core_admin',[user,org]);
  await db.query("insert into public.roles(id,organization_id,name) values($1,$2,'SYNTHETIC reader')",[ids.readRole,ids.org]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[ids.reader,ids.readRole]);await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'products.read')",[ids.readRole]);
  await db.query("delete from public.role_permissions rp using public.roles r where rp.role_id=r.id and r.is_core_admin and rp.permission_code in('products.create','products.update')");
  const compatibilitySql=await readFile(join(migrations,compatibility),'utf8'),compatibilityRollback=await readFile(join(root,'supabase/rollback',compatibility),'utf8');
  const migration=(await readFile(join(migrations,filename),'utf8'))+'\n'+compatibilitySql,rollback=await readFile(join(root,'supabase/rollback',filename),'utf8');
  // The pre-SIS schema is intentional here; the full archive gate covers the real deployed legacy SIS.
  // Synthetic predecessor drift: identically named legacy tables, read ACL and
  // function must survive installation/import/rollback/reapply byte-for-byte.
  await db.query('create schema momo_sis_private;grant usage on schema momo_sis_private to authenticated;alter table public.products add column if not exists description text');
  const legacyTables=['runs','catalog','import_rejections','settings','outbox'].map(name=>'momo_sis_private.'+name);
  for(const table of legacyTables){await db.query('create table '+table+'(id integer primary key,marker text not null)');await db.query('insert into '+table+' values(1,$1)',['SYNTHETIC legacy retained']);}
  await db.query('grant select on momo_sis_private.catalog to authenticated;create function momo_sis_private.legacy_fixture_read() returns integer language sql stable as $$select count(*)::integer from momo_sis_private.catalog$$;grant execute on function momo_sis_private.legacy_fixture_read() to authenticated');
  const legacyMetadata=async()=>(await db.query("select 'schema' kind,nspacl::text value from pg_namespace where nspname='momo_sis_private' union all select relname,relacl::text from pg_class where relnamespace='momo_sis_private'::regnamespace union all select 'function',pg_get_functiondef('momo_sis_private.legacy_fixture_read()'::regprocedure) order by kind")).rows;
  const legacyBefore={rows:await Promise.all(legacyTables.map(snapshot)),metadata:await legacyMetadata()};
  const legacyUnchanged=async()=>assert.deepEqual({rows:await Promise.all(legacyTables.map(snapshot)),metadata:await legacyMetadata()},legacyBefore);
  await check('transactional additive install preserves preexisting legacy SIS; active Admin only, no direct private access',async()=>{
   await db.query('begin');await db.query(migration);await db.query('rollback');assert.equal((await db.query("select to_regclass('momo_sis_catalog_private.runs') x")).rows[0].x,null);await db.query(migration);
   assert.equal((await rpc(ids.admin,'core_sis_import_context')).organization_id,ids.org);await rejects(()=>rpc(ids.reader,'core_sis_import_context'));
   for(const role of['anon','authenticated','service_role'])assert.equal((await db.query("select has_table_privilege($1,'momo_sis_catalog_private.catalog','select') allowed",[role])).rows[0].allowed,false);
   await rejects(()=>as(ids.admin,'select * from momo_sis_catalog_private.catalog'));await rejects(()=>as(ids.admin,'select momo_sis_catalog_private.import_admin()'));await legacyUnchanged();assert.equal((await as(ids.admin,'select momo_sis_private.legacy_fixture_read() n')).rows[0].n,1);
  });
  await db.query("insert into public.products(id,organization_id,sku,name,sale_price,cost_price,description,image_url,barcode,is_active) values($1,$2,'EXISTING','SYNTHETIC old name',50,8,'SYNTHETIC preserved description','https://example.invalid/image.png','SYNTHETIC-BARCODE',false)",[ids.existing,ids.org]);
  const unaffected=['public.inventory_balances','public.inventory_movements','public.orders','public.finance_entries'],before=await Promise.all(unaffected.map(snapshot));
  const input=payload([row('EXISTING','PN-1',2),row('NEW','PN-2',3)],'a',[{row:4,codes:['invalid_stock']}]);let result,newId;
  await check('exact SKU upsert preserves manual fields; approved products and rejection trace, never stock/cash/order',async()=>{
   result=await rpc(ids.admin,'core_import_sis_catalog',input);assert.deepEqual(result.counts,{total:3,accepted:2,rejected:1,created:1,updated:1,identity_conflicts:0,warehouse_stock_writes:0});
   const p=(await db.query('select * from public.products where id=$1',[ids.existing])).rows[0];assert.equal(p.description,'SYNTHETIC preserved description');assert.equal(p.image_url,'https://example.invalid/image.png');assert.equal(p.barcode,'SYNTHETIC-BARCODE');assert.equal(p.is_active,false);assert.equal(Number(p.cost_price),8);assert.equal(p.sis_stock_semantics,'external_unreconciled');assert.equal(p.sis_source_row,2);
   newId=(await db.query("select id from public.products where organization_id=$1 and sku='NEW'",[ids.org])).rows[0].id;assert.equal((await db.query('select count(*)::int n from momo_sis_catalog_private.import_rejections')).rows[0].n,1);assert.deepEqual(await Promise.all(unaffected.map(snapshot)),before);
  });
  await check('same source replays once, changed source body and ambiguous identities fail before mutation',async()=>{
   const replay=await rpc(ids.admin,'core_import_sis_catalog',input);assert.equal(replay.replayed,true);assert.equal(replay.run_id,result.run_id);
   await rejects(()=>rpc(ids.admin,'core_import_sis_catalog',{...input,rows:[{...input.rows[0],name:'changed'},input.rows[1]]}),['23505']);
   await rejects(()=>rpc(ids.admin,'core_import_sis_catalog',payload([row('DUP','P3',2),row('DUP','P4',3)],'b')),['23505']);
   assert.equal((await db.query('select count(*)::int n from momo_sis_catalog_private.runs')).rows[0].n,1);
  });
  await check('identity conflict stays unlinked; product reader cannot see exported stock/cost; tenant and stale sessions isolated',async()=>{
   const conflict=await rpc(ids.admin,'core_import_sis_catalog',payload([row('DIFFERENT','PN-1',2)],'c'));assert.equal(conflict.counts.identity_conflicts,1);assert.equal(conflict.counts.created,0);
   const sources=await rpc(ids.reader,'core_sis_product_sources',[ids.existing,newId]);assert.equal(sources.length,2);assert.ok(sources.every(s=>s.exported_stock===null&&s.warehouse_available===null&&!Object.hasOwn(s,'cost_price')));
   const adminSources=await rpc(ids.admin,'core_sis_product_sources',[newId]);assert.equal(adminSources[0].exported_stock,9);assert.equal(adminSources[0].warehouse_available,null);assert.deepEqual(await rpc(ids.foreign,'core_sis_product_sources',[newId]),[]);
   await db.query('delete from auth.sessions where id=$1',[sessions.get(ids.admin)]);await rejects(()=>rpc(ids.admin,'core_import_sis_catalog',input));await createEmployeeAuthSession(db,ids.admin,sessions);assert.deepEqual(await Promise.all(unaffected.map(snapshot)),before);
  });
  await check('rollback retains exact catalog/business records and blocks calls; reapply retains idempotent import',async()=>{
   const tables=['public.products','momo_sis_catalog_private.catalog','momo_sis_catalog_private.runs','momo_sis_catalog_private.import_rejections',...unaffected],retained=await Promise.all(tables.map(snapshot));await db.query(rollback);await rejects(()=>rpc(ids.admin,'core_sis_import_context'));await rejects(()=>rpc(ids.admin,'core_import_sis_catalog',input));assert.deepEqual(await Promise.all(tables.map(snapshot)),retained);
   await db.query(migration);assert.deepEqual(await Promise.all(tables.map(snapshot)),retained);assert.equal((await rpc(ids.admin,'core_import_sis_catalog',input)).replayed,true);await legacyUnchanged();assert.equal((await as(ids.admin,'select momo_sis_private.legacy_fixture_read() n')).rows[0].n,1);
  });
  await check('catalog.manage compatibility has a tested predecessor rollback without adding employee grants',async()=>{await db.query(compatibilityRollback);await rejects(()=>rpc(ids.admin,'core_sis_import_context'));await db.query(compatibilitySql);assert.equal((await rpc(ids.admin,'core_sis_import_context')).can_import,true);await legacyUnchanged();});
  proof={status:'PASS',scope:'one isolated synthetic PostgreSQL17 fixture',checkedAtUtc:new Date().toISOString(),checks,migrationSha256:createHash('sha256').update(migration).digest('hex'),rollbackSha256:createHash('sha256').update(rollback).digest('hex'),productionWrites:0,sourceWorkbookLoaded:false,warehouseStockWrites:0,preexistingLegacySisUntouched:true,privateCatalogSchema:'momo_sis_catalog_private'};
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
 if(proof&&process.env.MOMO_SIS_TEST_ARTIFACTS){await mkdir(process.env.MOMO_SIS_TEST_ARTIFACTS,{recursive:true});await writeFile(join(process.env.MOMO_SIS_TEST_ARTIFACTS,'sis-db-local.json'),JSON.stringify({...proof,ownedFixtureCleaned:true},null,2)+'\n');}
});
