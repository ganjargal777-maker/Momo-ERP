// Isolated synthetic stock/money invariants. Never reads hosted credentials or data.
import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile,readdir}from'node:fs/promises';import{join,resolve}from'node:path';import pg from'pg';
import{startDockerPostgres15,LOCAL_PG17_IMAGE_TAG}from'../scripts/local-social-docker.mjs';import{installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims}from'./helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),migration='20261215051819_core_inventory_operations.sql',hierarchy='20261214081728_department_permission_delegation.sql',dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
test('inventory transfers, physical count, procurement and cost snapshot preserve atomic stock/tenant/history invariants',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required':false,timeout:180000},async t=>{
 let cluster,db,product,warehouse,otherWarehouse,foreignWarehouse,oldOrder,originalCreator,sql;
 const org=randomUUID(),foreignOrg=randomUUID(),users={owner:randomUUID(),reader:randomUUID(),foreign:randomUUID()},sessions=new Map();
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:10000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const actor=async(user,statement,args=[],role='authenticated')=>{const c=await connect();try{await c.query('begin');await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(statement,args);await c.query('commit');return r;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const rpc=(user,name,args=[],role='authenticated')=>actor(user,'select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,role).then(r=>r.rows[0].value),call=(name,payload)=>rpc(users.owner,name,[payload]);
 const denied=fn=>assert.rejects(fn,e=>['42501','23514','22023','P0002'].includes(e.code)),balance=w=>db.query('select quantity from public.inventory_balances where warehouse_id=$1 and product_id=$2',[w,product.id]).then(r=>r.rows[0]?.quantity??0);
 const stock=w=>rpc(users.owner,'core_inventory_state',[w]);
 const order=qty=>call('core_create_order',{request_id:randomUUID(),warehouse_id:warehouse.id,customer_name:'SYNTHETIC customer',phone:'99112233',delivery_address:'SYNTHETIC local address',sales_channel:'store',assignee_id:users.reader,items:[{product_id:product.id,quantity:qty}]});
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");
  await installEmployeeAuthSessionFixture(db);const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']),files=(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<migration&&!skip.has(f)).sort();
  for(const file of files.filter(f=>f<hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  for(const id of[org,foreignOrg])await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[id,'SYNTHETIC Inventory',randomUUID()]);
  for(const[k,id]of Object.entries(users)){await db.query('insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data) values($1,$2,now(),$3)',[id,k+'@example.invalid',{organization_id:k==='foreign'?foreignOrg:org}]);await createEmployeeAuthSession(db,id,sessions);}
  for(const id of[org,foreignOrg]){await db.query('select public.provision_default_roles($1)',[id]);await db.query('select momo_employee_private.seed_presets($1)',[id]);}
  for(const[k,tenant]of[['owner',org],['foreign',foreignOrg]])await db.query("insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and name='Admin'",[users[k],tenant]);
  await db.query('insert into momo_reports_private.settings_owners(organization_id,user_id) values($1,$2),($3,$4)',[org,users.owner,foreignOrg,users.foreign]);
  const readerRole=randomUUID();await db.query("insert into public.roles(id,organization_id,name) values($1,$2,'SYNTHETIC inventory read')",[readerRole,org]);await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'inventory.read')",[readerRole]);await db.query('insert into public.user_roles(user_id,role_id) values($1,$2)',[users.reader,readerRole]);
  for(const file of files.filter(f=>f>=hierarchy))await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/g,'\n'));
  product=await call('core_save_product',{sku:'SYNTHETIC',name:'SYNTHETIC goods',sale_price:1000,cost_price:700,is_active:true});
  warehouse=await call('core_save_warehouse',{name:'SYNTHETIC A',is_active:true});otherWarehouse=await call('core_save_warehouse',{name:'SYNTHETIC B',is_active:true});foreignWarehouse=await rpc(users.foreign,'core_save_warehouse',[{name:'SYNTHETIC foreign',is_active:true}]);
  await call('core_adjust_inventory',{request_id:randomUUID(),warehouse_id:warehouse.id,product_id:product.id,quantity_delta:30,movement_type:'income',note:'SYNTHETIC opening'});
  oldOrder=await call('core_create_order',{request_id:randomUUID(),warehouse_id:warehouse.id,customer_name:'SYNTHETIC old',phone:'99112233',delivery_address:'SYNTHETIC',items:[{product_id:product.id,quantity:1}]});
  originalCreator=(await db.query("select pg_get_functiondef('public.core_create_order(jsonb)'::regprocedure) definition")).rows[0].definition;const initialOrders=(await db.query('select id,product_total,status from public.orders order by id')).rows;
  sql=await readFile(join(dir,migration),'utf8');
  await t.test('additive installation and rollback do not edit original orders or invent old cost',async()=>{
   await db.query('begin');await db.query(sql);await db.query('rollback');assert.deepEqual((await db.query('select id,product_total,status from public.orders order by id')).rows,initialOrders);
   await db.query(sql);assert.deepEqual((await db.query('select id,product_total,status from public.orders order by id')).rows,initialOrders);assert.equal((await db.query('select count(*)::int n from momo_core_private.order_line_costs')).rows[0].n,0);
  });
  await t.test('deterministic two-balance transfers replay once and concurrent spending never oversells',async()=>{
   const p={request_id:randomUUID(),source_warehouse_id:warehouse.id,destination_warehouse_id:otherWarehouse.id,product_id:product.id,quantity:5,note:'SYNTHETIC transfer'};
   await call('core_inventory_transfer',p);await call('core_inventory_transfer',p);assert.equal(await balance(warehouse.id),24);assert.equal(await balance(otherWarehouse.id),5);
   assert.equal((await db.query("select count(*)::int n from public.inventory_movements where reference_type='transfer' and reference_id=$1",[p.request_id])).rows[0].n,2);
   await assert.rejects(()=>call('core_inventory_transfer',{...p,quantity:6}),e=>e.code==='23505');await denied(()=>call('core_inventory_transfer',{...p,request_id:randomUUID(),destination_warehouse_id:foreignWarehouse.id}));
   const outcomes=await Promise.allSettled([1,2].map(()=>call('core_inventory_transfer',{...p,request_id:randomUUID(),quantity:20})));assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);assert.equal(await balance(warehouse.id),4);
   const reverse=await Promise.allSettled([call('core_inventory_transfer',{...p,request_id:randomUUID(),quantity:1}),call('core_inventory_transfer',{...p,request_id:randomUUID(),source_warehouse_id:otherWarehouse.id,destination_warehouse_id:warehouse.id,quantity:1})]);assert.ok(reverse.every(r=>r.status==='fulfilled'));assert.equal(await balance(warehouse.id)+await balance(otherWarehouse.id),29);
  });
  await t.test('stocktake respects reserved physical stock and rejects stale counts',async()=>{
   const o=await order(2),snapshot=(await stock(warehouse.id)).balances.find(b=>b.product_id===product.id);assert.equal(snapshot.reserved_quantity,3); // oldorder1 + neworder2
   const p={request_id:randomUUID(),warehouse_id:warehouse.id,product_id:product.id,counted_quantity:10,expected_updated_at:snapshot.updated_at,note:'SYNTHETIC stocktake'};
   const r=await call('core_inventory_stocktake',p);assert.equal(r.available_quantity,7);assert.equal(await balance(warehouse.id),7);await call('core_inventory_stocktake',p);assert.equal(await balance(warehouse.id),7);
   await assert.rejects(()=>call('core_inventory_stocktake',{...p,request_id:randomUUID()}),e=>e.code==='40001');const fresh=(await stock(warehouse.id)).balances.find(b=>b.product_id===product.id);await denied(()=>call('core_inventory_stocktake',{...p,request_id:randomUUID(),counted_quantity:1,expected_updated_at:fresh.updated_at}));
   await rpc(users.owner,'core_update_order',[o.id,{status:'cancelled',expected_updated_at:o.updated_at}]);assert.equal(await balance(warehouse.id),9);
  });
  await t.test('new order snapshot is private immutable and old/zero cost remains unknown',async()=>{
   const o=await order(1);assert.equal(o.sales_channel,'store');assert.equal(o.assignee_id,users.reader);
   const cost=(await db.query('select c.* from momo_core_private.order_line_costs c join public.order_items i on i.id=c.order_item_id where i.order_id=$1',[o.id])).rows[0];assert.equal(Number(cost.unit_cost),700);
   await call('core_save_product',{id:product.id,sku:product.sku,name:product.name,sale_price:1100,cost_price:800,is_active:true,expected_updated_at:product.updated_at});assert.equal(Number((await db.query('select unit_cost from momo_core_private.order_line_costs where order_item_id=$1',[cost.order_item_id])).rows[0].unit_cost),700);
   await assert.rejects(()=>db.query('update momo_core_private.order_line_costs set unit_cost=1 where order_item_id=$1',[cost.order_item_id]),e=>e.code==='42501');
   await denied(()=>actor(users.owner,'select * from momo_core_private.order_line_costs'));await denied(()=>order(-1));assert.equal((await db.query('select count(*)::int n from momo_core_private.order_line_costs c join public.order_items i on i.id=c.order_item_id where i.order_id=$1',[oldOrder.id])).rows[0].n,0);
  });
  await t.test('procurement partial receipt is idempotent stock-only and never fabricates a payment',async()=>{
   const p={request_id:randomUUID(),warehouse_id:warehouse.id,supplier_name:'SYNTHETIC vendor',expected_on:'2026-12-20',items:[{product_id:product.id,quantity:6,unit_cost:100}]},before=await balance(warehouse.id),ledger=(await db.query('select count(*)::int n from public.finance_entries')).rows[0].n;
   await denied(()=>call('core_save_procurement',{...p,request_id:randomUUID(),expected_on:'infinity'}));const created=await call('core_save_procurement',p);await call('core_save_procurement',p);assert.equal((await db.query('select count(*)::int n from public.core_procurements')).rows[0].n,1);assert.equal(await balance(warehouse.id),before);
   const receive={request_id:randomUUID(),procurement_id:created.id,version:created.version,action:'receive',items:[{product_id:product.id,quantity:2}]};const part=await call('core_procurement_action',receive);await call('core_procurement_action',receive);assert.equal(part.status,'partially_received');assert.equal(await balance(warehouse.id),before+2);
   await denied(()=>call('core_procurement_action',{...receive,request_id:randomUUID(),version:part.version,items:[{product_id:product.id,quantity:5}]}));
   const done=await call('core_procurement_action',{...receive,request_id:randomUUID(),version:part.version,items:[{product_id:product.id,quantity:4}]});assert.equal(done.status,'received');assert.equal(await balance(warehouse.id),before+6);assert.equal((await db.query('select count(*)::int n from public.finance_entries')).rows[0].n,ledger);
   const viewed=await rpc(users.reader,'core_inventory_state',[null]);assert.equal(viewed.cost_visible,false);assert.equal(viewed.procurements[0].total_amount,null);assert.equal(viewed.procurements[0].items[0].unit_cost,null);await denied(()=>actor(users.reader,'select * from public.core_procurements'));
   await denied(()=>rpc(users.reader,'core_inventory_transfer',[{request_id:randomUUID(),source_warehouse_id:warehouse.id,destination_warehouse_id:otherWarehouse.id,product_id:product.id,quantity:1}]));
   await denied(()=>rpc(null,'core_inventory_state',[null],'anon'));await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(users.owner)]);await denied(()=>call('core_save_procurement',p));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(users.owner)]);
  });
  await t.test('orders-only options are tenant narrow and live order replay cannot bypass revoked session',async()=>{
   await db.query("delete from public.role_permissions where role_id=$1 and permission_code='inventory.read'",[readerRole]);
   await db.query("insert into public.role_permissions(role_id,permission_code) values($1,'orders.create')",[readerRole]);
   const options=await rpc(users.reader,'core_order_assignment_options');assert.equal(options.supported,true);assert.equal(options.members.some(p=>p.id===users.foreign),false);for(const member of options.members)assert.deepEqual(Object.keys(member).sort(),['id','name']);
   await denied(()=>rpc(users.reader,'core_inventory_state',[null]));
   const payload={request_id:randomUUID(),warehouse_id:warehouse.id,customer_name:'SYNTHETIC replay',phone:'99112233',delivery_address:'SYNTHETIC',items:[{product_id:product.id,quantity:1}]};await call('core_create_order',payload);
   await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[sessions.get(users.owner)]);await denied(()=>call('core_create_order',payload));await db.query("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[sessions.get(users.owner)]);
  });
  await t.test('rollback restores exact original order routine and retains all new real-use history',async()=>{
   const count=async table=>(await db.query('select count(*)::int n from '+table)).rows[0].n,tables=['public.orders','public.order_items','public.inventory_balances','public.inventory_movements','public.core_procurements','public.core_procurement_items','momo_core_private.order_line_costs','momo_core_private.operation_receipts','public.audit_logs'],counts=await Promise.all(tables.map(count));
   await db.query(await readFile(join(root,'supabase/rollback',migration),'utf8'));assert.equal((await db.query("select pg_get_functiondef('public.core_create_order(jsonb)'::regprocedure) definition")).rows[0].definition,originalCreator);assert.deepEqual(await Promise.all(tables.map(count)),counts);await denied(()=>stock(warehouse.id));
  });
 }finally{if(db)await db.end();if(cluster)await cluster.stop();}
});

