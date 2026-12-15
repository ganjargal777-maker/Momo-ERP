// Isolated synthetic finance test. No provider calls, credentials or hosted records.
import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),migration='20261215051930_core_finance_operations.sql',hierarchy='20261214081728_department_permission_delegation.sql',dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('one append-only cash ledger, private immutable COGS, atomic settlement and exact rollback',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,product,warehouse,branch,order,legacy,proc,foreignOrder;
 const org=randomUUID(),foreignOrg=randomUUID(),u=Object.fromEntries(['owner','admin','reader','finance','director','foreign'].map(k=>[k,randomUUID()])),sessions=new Map(),definitions=new Map();
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:15000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const actor=async(user,sql,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value),call=(name,p)=>rpc(u.owner,name,p===undefined?[]:[p]);
 const denied=fn=>assert.rejects(fn,e=>['42501','23514','22023','P0002'].includes(e.code));
 const pay=p=>call('core_record_finance',{request_id:randomUUID(),entry_type:'income',amount:100,description:'SYNTHETIC cash',...p});
 const count=()=>db.query('select count(*)::int n from public.finance_entries').then(r=>r.rows[0].n);
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']),files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const f of files.filter(f=>f<hierarchy))await db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Finance',randomUUID()]);
  for(const[k,id]of Object.entries(u)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreign'?foreignOrg:org}]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  for(const[k,tenant]of[['owner',org],['admin',org],['foreign',foreignOrg]])await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[u[k],tenant]);
  for(const[k,preset]of[['finance','finance'],['director','director']])await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and preset_key=$3',[u[k],org,preset]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,u.owner,foreignOrg,u.foreign]);
  const r=randomUUID();await db.query("insert into public.roles(id,organization_id,name) values($1,$2,'SYNTHETIC inventory employee')",[r,org]);await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'inventory.read')",[r]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[u.reader,r]);
  for(const f of files.filter(f=>f>=hierarchy))await db.query((await readFile(join(dir,f),'utf8')).replace(/\r\n/g,'\n'));
  product=await call('core_save_product',{sku:'SYNTHETIC-F',name:'SYNTHETIC goods',sale_price:1000,cost_price:700,is_active:true});
  branch=(await db.query('insert into public.branches(organization_id,name) values($1,$2) returning *',[org,'SYNTHETIC branch'])).rows[0];warehouse=await call('core_save_warehouse',{name:'SYNTHETIC warehouse',branch_id:branch.id,is_active:true});
  await call('core_adjust_inventory',{request_id:randomUUID(),warehouse_id:warehouse.id,product_id:product.id,quantity_delta:50,movement_type:'income',note:'SYNTHETIC stock'});
  const makeOrder=()=>call('core_create_order',{request_id:randomUUID(),warehouse_id:warehouse.id,branch_id:branch.id,customer_name:'SYNTHETIC',phone:'99112233',delivery_address:'SYNTHETIC',sales_channel:'store',items:[{product_id:product.id,quantity:1}]});
  order=await makeOrder();legacy=await makeOrder();await db.query("update public.orders set status='delivered',delivered_at=now() where id=$1",[order.id]);
  // Unknown legacy cost is absent, never sourced from today's product cost.
  const legacyItem=(await db.query('select id from public.order_items where order_id=$1',[legacy.id])).rows[0].id;
  await db.query('alter table momo_core_private.order_line_costs disable trigger immutable_order_line_cost');await db.query('delete from momo_core_private.order_line_costs where order_item_id=$1',[legacyItem]);await db.query('alter table momo_core_private.order_line_costs enable trigger immutable_order_line_cost');
  proc=await call('core_save_procurement',{request_id:randomUUID(),warehouse_id:warehouse.id,branch_id:branch.id,supplier_name:'SYNTHETIC supplier',items:[{product_id:product.id,quantity:10,unit_cost:100}]});
  await pay({amount:30,description:'SYNTHETIC existing'});
  const before=(await db.query('select * from public.finance_entries order by id')).rows;for(const sig of['public.core_record_finance(jsonb)','public.core_dashboard_summary()'])definitions.set(sig,(await db.query('select pg_get_functiondef($1::regprocedure) definition',[sig])).rows[0].definition);
  const sql=await readFile(join(dir,migration),'utf8');
  await t.test('transactional additive migration preserves cash and exact private baselines',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual((await db.query('select * from public.finance_entries order by id')).rows,before);
   await db.query(sql);const after=(await db.query('select id,organization_id,entry_type,amount,description,order_id,occurred_at,is_demo,created_by,created_at from public.finance_entries order by id')).rows;assert.deepEqual(after,before);
   for(const row of(await db.query('select * from momo_finance_private.baselines')).rows)assert.equal(row.definition,definitions.get(row.signature));
   await denied(()=>actor(u.owner,'select * from momo_finance_private.baselines'));await denied(()=>actor(u.owner,'select momo_finance_private.order_paid($1,$2)',[org,order.id]));
  });
  await t.test('four concurrent and cross-actor payment replays append one entry and one audit',async()=>{
   const payment=randomUUID(),p={request_id:randomUUID(),payment_id:payment,entry_type:'income',amount:400,description:'SYNTHETIC shared payment',order_id:order.id,sales_channel:'store'};
   const results=await Promise.all([u.owner,u.admin,u.owner,u.admin].map(user=>rpc(user,'core_record_finance',[{...p,request_id:randomUUID()}])));assert.equal(new Set(results.map(x=>x.id)).size,1);
   assert.equal((await db.query('select count(*)::int n from public.finance_entries where payment_id=$1',[payment])).rows[0].n,1);assert.equal((await db.query("select count(*)::int n from public.audit_logs where action='core.finance.record' and entity_id=$1",[results[0].id])).rows[0].n,1);
   await assert.rejects(()=>pay({...p,amount:401}),e=>e.code==='23505');
   await denied(()=>pay({order_id:order.id,amount:601}));await denied(()=>pay({amount:-1}));await denied(()=>pay({amount:1.001}));await denied(()=>pay({amount:10,occurred_at:'-infinity'}));
   const s=await call('core_finance_summary',{});assert.equal(s.receivables.receivable,600);assert.equal(s.sales.cogs,700);assert.equal(s.sales.grossProfit,300);assert.equal(s.cash.income,430);assert.equal(s.sales_channels[0].sales_channel,'store');assert.equal(s.sales_branches[0].revenue,1000);assert.equal(s.sales_branches[0].gross_profit,300);
   await db.query('update public.products set cost_price=999 where id=$1',[product.id]);assert.equal((await call('core_finance_summary',{})).sales.cogs,700);
  });
  await t.test('procurement payments are atomic cash only and cannot overpay unknown/cancelled documents',async()=>{
   const p={request_id:randomUUID(),payment_id:randomUUID(),entry_type:'expense',amount:600,description:'SYNTHETIC supplier payment',procurement_id:proc.id};
   await call('core_record_finance',p);await call('core_record_finance',p);assert.equal((await call('core_finance_summary',{})).payables.payable,400);
   await denied(()=>pay({entry_type:'expense',amount:401,procurement_id:proc.id}));assert.equal((await call('core_finance_summary',{})).cash.procurementCashOutflow,600);assert.equal((await call('core_finance_summary',{})).sales.grossProfit,300);
   const missing=await call('core_save_procurement',{request_id:randomUUID(),warehouse_id:warehouse.id,supplier_name:'SYNTHETIC unknown',items:[{product_id:product.id,quantity:2}]});await denied(()=>pay({entry_type:'expense',procurement_id:missing.id}));
   await db.query("update public.core_procurements set status='cancelled' where id=$1",[proc.id]);await denied(()=>pay({entry_type:'expense',procurement_id:proc.id}));assert.equal((await call('core_finance_summary',{})).payables.supplierRefundsDue,600);
   const original=(await db.query('select id from public.finance_entries where payment_id=$1',[p.payment_id])).rows[0].id,rev={request_id:randomUUID(),entry_id:original,reason:'SYNTHETIC returned payment'};const a=await call('core_reverse_finance',rev),b=await call('core_reverse_finance',rev);assert.equal(a.id,b.id);
   await assert.rejects(()=>call('core_reverse_finance',{...rev,request_id:randomUUID()}),e=>e.code==='23505');assert.equal((await call('core_finance_summary',{})).payables.supplierRefundsDue,0);assert.equal((await call('core_finance_summary',{})).cash.procurementCashOutflow,0);
  });
  await t.test('order refund reverses net paid, legacy unknown COGS stays unknown, ledger is immutable',async()=>{
   const original=(await db.query("select id from public.finance_entries where order_id=$1 and entry_type='income'",[order.id])).rows[0].id;await call('core_reverse_finance',{request_id:randomUUID(),entry_id:original,reason:'SYNTHETIC refund'});
   const s=await call('core_finance_summary',{});assert.equal(s.receivables.receivable,1000);assert.equal((await call('core_dashboard_summary')).finance.receivable,1000);
   await assert.rejects(()=>db.query('delete from public.finance_entries where id=$1',[original]),e=>e.code==='42501');
   await db.query("update public.orders set status='delivered',delivered_at=now() where id=$1",[legacy.id]);const missing=await call('core_finance_summary',{});assert.equal(missing.sales.unknownCostOrders,1);assert.equal(missing.sales.grossProfit,null);assert.equal(missing.sales.cogs,null);assert.equal(missing.sales.knownCogs,700);
   await db.query("update public.orders set status='cancelled' where id=$1",[legacy.id]);await denied(()=>pay({order_id:legacy.id}));await db.query("update public.orders set is_demo=true where id=$1",[legacy.id]);await denied(()=>pay({order_id:legacy.id}));
  });
  await t.test('live financial roles, cross-tenant, anon and direct mutations stay denied',async()=>{
   const n=await count();for(const user of[u.finance,u.director])assert.equal((await rpc(user,'core_finance_summary',[{}])).source,'supabase');await db.query("insert into public.role_permissions(role_id,permission_code) select role_id,'finance.view' from public.user_roles where user_id=$1",[u.reader]);await denied(()=>rpc(u.reader,'core_finance_summary',[{}]));await denied(()=>rpc(u.reader,'core_record_finance',[{request_id:randomUUID(),amount:1,entry_type:'income',description:'denied'}]));await denied(()=>rpc(u.foreign,'core_record_finance',[{request_id:randomUUID(),amount:1,entry_type:'income',order_id:order.id,description:'denied'}]));await denied(()=>rpc(null,'core_finance_summary',[{}],'anon'));
   await denied(()=>actor(u.owner,"insert into public.finance_entries(organization_id,entry_type,amount,description,created_by) values($1,'income',1,'denied',$2)",[org,u.owner]));
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(u.owner)]);await denied(()=>call('core_finance_summary',{}));await denied(()=>pay({amount:1}));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(u.owner)]);assert.equal(await count(),n);
   const foreign=await rpc(u.foreign,'core_finance_summary',[{}]);assert.equal(foreign.entries.length,0);assert.equal(foreign.sales.deliveredRevenue,0);
  });
  await t.test('exact rollback restores two predecessors while every real-use row and audit is retained',async()=>{
   const tables=['public.finance_entries','public.audit_logs','momo_core_private.operation_receipts','public.core_procurements'],counts=await Promise.all(tables.map(x=>db.query('select count(*)::int n from '+x).then(r=>r.rows[0].n)));
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));for(const[sig,d]of definitions)assert.equal((await db.query('select pg_get_functiondef($1::regprocedure) definition',[sig])).rows[0].definition,d);
   assert.deepEqual(await Promise.all(tables.map(x=>db.query('select count(*)::int n from '+x).then(r=>r.rows[0].n))),counts);await denied(()=>call('core_finance_summary',{}));await denied(()=>actor(u.owner,'select momo_finance_private.record($1)',[{request_id:randomUUID()}]));
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});
