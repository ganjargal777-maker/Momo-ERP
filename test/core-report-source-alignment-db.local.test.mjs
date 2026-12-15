// Focused actual source alignment. Disposable local PG, synthetic records only.
import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),migration='20261215053416_core_report_source_alignment.sql',hierarchy='20261214081728_department_permission_delegation.sql',dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('existing five reports consume real channels and distinct procurement sources without modifying saved data',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,product,warehouse,departments,day,page,proc,previousProc;
 const org=randomUUID(),foreignOrg=randomUUID(),u={owner:randomUUID(),reader:randomUUID(),foreign:randomUUID()},sessions=new Map(),definitions=new Map();
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:15000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value),call=(name,p)=>rpc(u.owner,name,p===undefined?[]:[p]);
 const summary=(kind,user=u.owner)=>rpc(user,'report_data_summary',[{department_id:departments[kind],from:day,to:day,period_kind:'weekly'}]);
 const metric=(value,key,side='current')=>value[side].metrics.find(m=>m.key===key)?.actual;
 const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
 const rows=table=>db.query('select to_jsonb(t) row from '+table+' t order by to_jsonb(t)::text').then(r=>r.rows);
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']),files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const f of files.filter(f=>f<hierarchy))await db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Report sources',randomUUID()]);
  for(const[k,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreign'?foreignOrg:org}]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  for(const[k,tenant]of[['owner',org],['foreign',foreignOrg]])await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u[k],tenant]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreign]);
  for(const f of files.filter(f=>f>=hierarchy))await db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  for(const kind of['management','marketing','online_sales','retail','finance','purchasing'])await call('report_create_department',{template_key:kind});
  departments=Object.fromEntries((await db.query('select template_key,id from public.report_departments where organization_id=$1 and active',[org])).rows.map(r=>[r.template_key,r.id]));
  await call('report_set_department_access',{user_id:u.reader,access:{management:'none',marketing:'none',online_sales:'none',retail:'view',finance:'none',purchasing:'view'},expected:{management:'none',marketing:'none',online_sales:'none',retail:'none',finance:'none',purchasing:'none'}});
  day=(await db.query("select (now() at time zone 'Asia/Ulaanbaatar')::date::text d")).rows[0].d;
  product=await call('core_save_product',{sku:'SYNTHETIC-R',name:'SYNTHETIC product',sale_price:100,cost_price:50,is_active:true});
  warehouse=await call('core_save_warehouse',{name:'SYNTHETIC warehouse',is_active:true});page=randomUUID();await db.query("insert into public.facebook_pages(id,organization_id,name) values($1,$2,'SYNTHETIC Page')",[page,org]);
  for(const[channel,linked,amount,demo,status]of[['store',true,100,false,'delivered'],['facebook',false,200,false,'delivered'],['instagram',false,300,false,'delivered'],['website',false,400,false,'delivered'],[null,true,500,false,'delivered'],[null,false,600,false,'delivered'],['phone',true,700,false,'delivered'],['other',true,800,false,'delivered'],['store',false,9000,true,'delivered'],['store',false,1100,false,'cancelled']]){
   const id=randomUUID();await db.query("insert into public.orders(id,organization_id,customer_name,phone,phone_normalized,delivery_address,sales_channel,facebook_page_id,product_total,collect_amount,status,is_demo,created_at,delivered_at) values($1,$2,'SYNTHETIC PRIVATE','99112233','99112233','SYNTHETIC PRIVATE',$3,$4,$5,$5,$6,$7,now(),now())",[id,org,channel,linked?page:null,amount,status,demo]);await db.query('insert into public.order_items(organization_id,order_id,product_id,quantity,unit_price) values($1,$2,$3,1,$4)',[org,id,product.id,amount]);
  }
  await db.query("insert into public.orders(organization_id,customer_name,phone,phone_normalized,delivery_address,sales_channel,product_total,collect_amount,status,created_at,delivered_at) values($1,'SYNTHETIC FOREIGN','99112233','99112233','SYNTHETIC','store',10000,10000,'delivered',now(),now())",[foreignOrg]);
  proc=await call('core_save_procurement',{request_id:randomUUID(),warehouse_id:warehouse.id,supplier_name:'SYNTHETIC vendor',items:[{product_id:product.id,quantity:4,unit_cost:10}]});
  previousProc=await call('core_save_procurement',{request_id:randomUUID(),warehouse_id:warehouse.id,supplier_name:'SYNTHETIC previous',items:[{product_id:product.id,quantity:3}]});await db.query("update public.core_procurements set created_at=($2::date-1)::timestamp at time zone 'Asia/Ulaanbaatar' where id=$1",[previousProc.id,day]);
  const receipt={request_id:randomUUID(),procurement_id:proc.id,version:proc.version,action:'receive',items:[{product_id:product.id,quantity:2}]};await call('core_procurement_action',receipt);await call('core_procurement_action',receipt);
  await call('core_record_finance',{request_id:randomUUID(),entry_type:'expense',amount:20,description:'SYNTHETIC procurement cash',procurement_id:proc.id});
  await rpc(u.owner,'report_rollover',['weekly']);const manual={metrics:[{key:'manual_procurement','label':'SYNTHETIC manual','scope':'total','unit':'тоо','actual':777,'previous':null,'target':null,'aggregation':'sum'}],actions:[],summary:'SYNTHETIC manual source',product_order:{purchases:[{name:'SYNTHETIC manual purchase',quantity:999}]}};
  await db.query('update public.periodic_reports set data=$1 where department_id=$2',[manual,departments.purchasing]);
  const tables=['public.periodic_reports','public.report_assignments','public.orders','public.finance_entries','public.inventory_movements'],before=await Promise.all(tables.map(rows));
  const sigs=['momo_reports_private.erp_period_summary(uuid,text,date,date)','momo_reports_private.product_order_erp(uuid,date,date)','momo_reports_private.data_summary(jsonb)'];for(const sig of sigs)definitions.set(sig,(await db.query('select pg_get_functiondef($1::regprocedure) d',[sig])).rows[0].d);
  const sql=await readFile(join(dir,migration),'utf8');
  await t.test('transactional install is read-only for every saved manual report and operational row',async()=>{await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual(await Promise.all(tables.map(rows)),before);await db.query(sql);assert.deepEqual(await Promise.all(tables.map(rows)),before);for(const r of(await db.query('select * from momo_reports_private.core_source_baselines')).rows)assert.equal(r.definition,definitions.get(r.signature));});
  await t.test('store online legacy and marketing attribution do not double-count management',async()=>{
   const retail=await summary('retail',u.reader),online=await summary('online_sales'),marketing=await summary('marketing'),management=await summary('management');
   assert.equal(metric(retail,'revenue'),100);assert.equal(metric(retail,'transactions'),1);assert.equal(metric(retail,'basket_average'),100);assert.equal(retail.series[0].revenue,100);assert.equal(metric(online,'revenue'),1400);assert.equal(online.series[0].revenue,1400);assert.equal(metric(marketing,'revenue'),2100);assert.equal(metric(management,'revenue'),3600);assert.equal(metric(management,'orders'),9);assert.equal(management.components.length,5);assert.equal(retail.warnings.some(w=>w.includes('ERP-д байхгүй')),false);assert.equal(online.warnings.some(w=>w.includes('Store/phone/other')),true);assert.equal(JSON.stringify(management).includes('PRIVATE'),false);
  });
  await t.test('procurement actual receipt date, current snapshot and manual sources remain distinct',async()=>{
   const value=await summary('purchasing'),source=value.product_order.procurement;
   assert.equal(metric(value,'procurement_ordered_units'),4);assert.equal(metric(value,'procurement_ordered_units','previous'),3);assert.equal(metric(value,'procurement_received_units'),2);assert.equal(metric(value,'procurement_received_units','previous'),0);
   assert.equal(source.current_remaining_units,5);assert.equal(source.total_documents,2);assert.equal(source.truncated,false);assert.equal(source.cost_visible,true);assert.equal(source.rows.find(r=>r.document_id===proc.id).paid,20);assert.equal(source.rows.find(r=>r.document_id===proc.id).payable,20);assert.equal(source.rows.find(r=>r.document_id===previousProc.id).payable,null);
   assert.equal(value.product_order.availability.procurement,true);assert.equal(value.manual.rows[0].data.metrics[0].actual,777);assert.equal(value.manual.rows[0].data.product_order.purchases[0].quantity,999);
   const nonFinance=(await summary('purchasing',u.reader)).product_order.procurement;assert.equal(nonFinance.cost_visible,false);assert.ok(nonFinance.rows.every(r=>r.total_amount===null&&r.paid===null&&r.payable===null));
   assert.equal((await summary('finance')).current.metrics.find(m=>m.key==='expenses').actual,20);
  });
  await t.test('private helpers, department permissions and tenant separation remain denied',async()=>{
   await denied(()=>actor(u.reader,'select momo_reports_private.procurement_report_source($1,$2,$2)',[org,day]));await denied(()=>summary('management',u.reader));await denied(()=>summary('purchasing',u.foreign));await denied(()=>rpc(null,'report_data_summary',[{}],'anon'));
   for(const name of['erp_period_summary(uuid,text,date,date)','product_order_erp(uuid,date,date)','procurement_report_source(uuid,date,date)'])for(const role of['anon','authenticated','service_role'])assert.equal((await db.query("select has_function_privilege($1,$2,'execute') v",[role,'momo_reports_private.'+name])).rows[0].v,false);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.reader)]);await denied(()=>summary('purchasing',u.reader));
  });
  await t.test('exact rollback preserves reports and every ledger/source row',async()=>{
   const unchanged=await Promise.all(tables.map(rows));await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));for(const[sig,d]of definitions)assert.equal((await db.query('select pg_get_functiondef($1::regprocedure) d',[sig])).rows[0].d,d);assert.deepEqual(await Promise.all(tables.map(rows)),unchanged);const retail=await summary('retail');assert.equal(metric(retail,'revenue'),null);
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
