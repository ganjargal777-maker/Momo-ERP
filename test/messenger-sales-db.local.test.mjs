// Actual owned PostgreSQL with synthetic records only. No .env, hosted target,
// provider fetch, Meta send or external model is used by this acceptance test.
import test from 'node:test';import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';import {pathToFileURL} from 'node:url';import pg from 'pg';
import {startDockerPostgres15,LOCAL_PG17_IMAGE_TAG} from '../scripts/local-social-docker.mjs';
import {installEmployeeAuthSessionFixture,createEmployeeAuthSession,setEmployeeAuthClaims} from './helpers/employee-auth-sessions.mjs';
const root=resolve(import.meta.dirname,'..'),target='20261215061229_messenger_sales_intake.sql',dockerBin=process.env.MOMO_LOCAL_DOCKER_BIN;
const botRoot=resolve(root,'../../messenger-sales-20261215/momoshop-messenger-bot');
test('Messenger sales canonical evidence quote confirmation stock atomicity and preserving rollback',{skip:!dockerBin?'MOMO_LOCAL_DOCKER_BIN required; hosted targets forbidden':false,timeout:180000},async t=>{
 let cluster,db,worker,proof;const checks=[],sessions=new Map(),captured=new Map(),workerErrors=[];
 const ids=Object.fromEntries(['org','foreignOrg','admin','staff','foreignActor','product','warehouse','page','pausedPage','namespace','foreignNamespace','team'].map(k=>[k,randomUUID()]));
 const pageId='123456789001',pausedId='574979225690328';let sequence=0;
 const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port:cluster.port,user:cluster.user,password:cluster.password,database:'postgres',ssl:false,statement_timeout:20000,connectionTimeoutMillis:5000});await c.connect();return c;};
 const roleCall=async(role,sql,args=[],user=null)=>{const c=await connect();try{await c.query('begin');if(user)await setEmployeeAuthClaims(c,user,sessions);await c.query('set local role '+role);const r=await c.query(sql,args);await c.query('commit');return r.rows[0]?.value;}catch(e){await c.query('rollback');throw e;}finally{await c.end();}};
 const p9=(operation,args={},binding={})=>roleCall('service_role','select public.phase9_messaging($1,$2,$3,$4,$5,$6,$7) value',[binding.namespace??ids.namespace,binding.org??ids.org,binding.page??ids.page,binding.pageId??pageId,binding.actor??ids.admin,operation,args]);
 const sales=(operation,args={},binding={})=>roleCall('service_role','select public.phase9_sales($1,$2,$3,$4,$5,$6,$7) value',[binding.namespace??ids.namespace,binding.org??ids.org,binding.page??ids.page,binding.pageId??pageId,binding.actor??ids.admin,operation,args]);
 const admin=(name,args=[])=>roleCall('authenticated','select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') value',args,ids.admin);
 const expectCode=(fn,code)=>assert.rejects(fn,e=>e.message==='PHASE9:'+code);
 const sub=async(name,fn)=>{let failure;await t.test(name,async()=>{try{await fn();}catch(e){failure=e;throw e;}});if(failure)throw failure;checks.push({name,status:'PASS'});};
 const setting=(changes={})=>({page_id:ids.page,enabled:true,auto_order_enabled:true,warehouse_id:ids.warehouse,assignee_id:ids.staff,delivery_fee_urban:20,delivery_fee_regional:null,...changes});
 const ingest=async(thread,text,extra={})=>{const n=++sequence;return p9('ingest',{operationId:randomUUID(),channel:'messenger',eventId:'synthetic-event-'+n,conversationId:thread,senderId:thread,messageId:'synthetic-message-'+n,text,timestamp:Date.now()+5,...extra});};
 const cycle=cid=>db.query('select * from momo_sales_private.cycles where namespace_id=$1 and conversation_id=$2 and active',[ids.namespace,cid]).then(r=>r.rows[0]);
 const balance=()=>db.query('select quantity from public.inventory_balances where warehouse_id=$1 and product_id=$2',[ids.warehouse,ids.product]).then(r=>r.rows[0].quantity);
 const count=table=>db.query('select count(*)::int n from '+table).then(r=>r.rows[0].n);
 const receive=async(thread,texts,extra={})=>{let last;for(const text of texts)last=await ingest(thread,text,extra);await worker.tick();return last.conversation.id;};
 const full=(phone='99112233',address='УБ БЗД 3 хороо 10 байр 2 тоот')=>['SYN-01 авъя','тоо: 2',phone,'хаяг: '+address];
 // This helper models an already completed controlled delivery exclusively in
 // the private disposable fixture. It never calls a provider or human Auth RPC.
 const delivered=async(cy,{mode='live',delivery='sent',edited=false}={})=>{
  const job=randomUUID();await db.query("insert into momo_messaging.approvals(namespace_id,reply_id,version,approved_by,text_hash) select $1,$2,1,$3,encode(sha256(convert_to(text,'UTF8')),'hex') from momo_messaging.revisions where namespace_id=$1 and reply_id=$2 and version=1",[ids.namespace,cy.quote_reply_id,ids.admin]);
  await db.query("insert into momo_messaging.outbox(namespace_id,id,reply_id,version,conversation_id,basis_id,approval_actor,state,delivery_mode) select $1,$2,id,1,conversation_id,basis_id,$3,'sent',$4 from momo_messaging.replies where namespace_id=$1 and id=$5",[ids.namespace,job,ids.admin,mode,cy.quote_reply_id]);
  await db.query("insert into momo_messaging.phase9_history(namespace_id,conversation_id,text,created_at,remote_id,delivery,job_id) select $1,$2,text,clock_timestamp(),'synthetic-remote',$3,$4 from momo_messaging.revisions where namespace_id=$1 and reply_id=$5 and version=1",[ids.namespace,cy.conversation_id,delivery,job,cy.quote_reply_id]);
  if(edited)await db.query("update momo_messaging.phase9_history set text='Synthetic unrelated sent text' where namespace_id=$1 and job_id=$2",[ids.namespace,job]);return job;
 };
 try{
  cluster=await startDockerPostgres15({dockerBin,imageTag:LOCAL_PG17_IMAGE_TAG,expectedMajor:17});db=await connect();await db.query('create publication supabase_realtime');
  await db.query("create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,raw_app_meta_data jsonb default '{}'::jsonb,email_confirmed_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated,anon,service_role;grant execute on function auth.uid() to authenticated,anon,service_role;");await installEmployeeAuthSessionFixture(db);
  const dir=join(root,'supabase/migrations'),skip=new Set(['202609170003_bootstrap_momo_erp.sql','202609180001_verify_admin_auth_rls.sql','202609180002_set_admin_first_name.sql','202612010002_bootstrap_khoroolol_social.sql']);
  for(const file of(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<target&&!skip.has(f)).sort())await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/gu,'\n'));
  for(const file of['20261127130004_phase8_durable_messaging.sql','20261130051241_phase9_unified_messaging.sql','20261130083758_phase9_page_guard_hardening.sql','20261130090034_phase9_history_visibility.sql','20261130090806_phase9_assignment_filter_alignment.sql','20261130092143_phase9_raw_event_idempotency.sql','20261130184636_phase9_controlled_delivery.sql'])await db.query((await readFile(join(botRoot,'supabase/migrations',file),'utf8')).replace(/\r\n/gu,'\n'));
  for(const org of[ids.org,ids.foreignOrg]){await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'SYNTHETIC SALES',randomUUID()]);await db.query('select public.provision_default_roles($1)',[org]);await db.query('select momo_employee_private.seed_presets($1)',[org]);}
  for(const key of['admin','staff','foreignActor']){const org=key==='foreignActor'?ids.foreignOrg:ids.org;await db.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[ids[key],ids[key]+'@example.invalid',{organization_id:org}]);await createEmployeeAuthSession(db,ids[key],sessions);await db.query("update public.profiles set department='Synthetic Sales' where id=$1",[ids[key]]);}
  await db.query('insert into public.user_roles(user_id,role_id) select $1,id from public.roles where organization_id=$2 and is_core_admin',[ids.admin,ids.org]);
  await db.query("insert into public.facebook_pages(id,organization_id,name,external_page_id,connection_status) values($1,$2,'Synthetic sales Page',$3,'connected'),($4,$2,'Synthetic paused MOMY',$5,'disconnected')",[ids.page,ids.org,pageId,ids.pausedPage,pausedId]);
  await db.query("insert into public.social_teams(id,organization_id,name) values($1,$2,'Synthetic sales team')",[ids.team,ids.org]);await db.query('insert into public.social_team_members(team_id,user_id) values($1,$2)',[ids.team,ids.admin]);await db.query("insert into public.social_page_teams(page_id,team_id,assignment_type,priority) values($1,$2,'primary',1)",[ids.page,ids.team]);
  await db.query("insert into public.feature_flags(organization_id,key,enabled) values($1,'social_inbox_read',true),($1,'social_inbox_ai_draft',true),($1,'social_inbox_reply_send',false) on conflict(organization_id,key) do update set enabled=excluded.enabled",[ids.org]);
  await db.query("insert into public.products(id,organization_id,name,sku,sale_price,cost_price) values($1,$2,'Synthetic serum','SYN-01',100,60)",[ids.product,ids.org]);await db.query("insert into public.warehouses(id,organization_id,name) values($1,$2,'Synthetic warehouse')",[ids.warehouse,ids.org]);await db.query('insert into public.inventory_balances(organization_id,warehouse_id,product_id,quantity) values($1,$2,$3,30)',[ids.org,ids.warehouse,ids.product]);
  const sql=await readFile(join(dir,target),'utf8');await db.query('begin');await db.query(sql);await db.query('rollback');assert.equal((await db.query("select to_regclass('momo_sales_private.cycles') value")).rows[0].value,null);await db.query(sql);
  for(const file of(await readdir(dir)).filter(f=>f.endsWith('.sql')&&f>target).sort())await db.query((await readFile(join(dir,file),'utf8')).replace(/\r\n/gu,'\n'));
  for(const table of['momo_employee_private.invitation_scope_baselines','momo_reports_private.flexible_scope_baselines','momo_employee_private.appointment_invitation_baselines','momo_regional_private.order_payment_recoveries'])assert.ok((await db.query('select to_regclass($1) value',[table])).rows[0].value,table);
  await p9('init',{operationId:randomUUID(),retryBaseMs:50,maxAttempts:3});await p9('bind_page',{operationId:randomUUID()});
  const {createSalesWorker}=await import(pathToFileURL(join(botRoot,'src/sales-worker.js')).href);
  worker=createSalesWorker({phase9SalesEnabled:true,phase9SalesIntervalMs:1000},{pageIds:[pageId],forPage:()=>({pageId,request:async(op,args)=>{if(op==='sales_apply')captured.set(args.conversationId,structuredClone(args));try{return await sales(op,args);}catch(error){workerErrors.push({code:error.code,message:error.message});throw error;}}})});
  await sub('service-only ACL default-off intake and live administrator overview exclude MOMY and secrets',async()=>{
   for(const role of['anon','authenticated'])await assert.rejects(()=>roleCall(role,'select public.phase9_sales($1,$2,$3,$4,$5,$6,$7) value',[ids.namespace,ids.org,ids.page,pageId,ids.admin,'sales_pending',{}]),e=>e.code==='42501');
   assert.deepEqual(await sales('sales_pending',{}),{items:[]});await expectCode(()=>sales('sales_apply',{}),'feature_disabled');
   const view=await admin('core_messenger_sales_overview');assert.equal(view.pages.length,1);assert.equal(view.pages[0].registry_bound,true);assert.equal(view.pages[0].enabled,false);assert.equal(view.meta_auto_reply_enabled,false);assert.equal(JSON.stringify(view).includes('token'),false);
   await assert.rejects(()=>roleCall('authenticated','select public.core_messenger_sales_overview() value',[],ids.staff),e=>e.code==='42501');
   await assert.rejects(()=>admin('core_messenger_sales_settings',[setting({page_id:ids.pausedPage})]),e=>e.code==='42501');await admin('core_messenger_sales_settings',[setting()]);
  });
  await sub('binding and conversation gates reject cross-tenant actor Page and paused/standby contexts',async()=>{
   for(const binding of[{namespace:ids.foreignNamespace},{org:ids.foreignOrg},{actor:ids.foreignActor},{page:ids.pausedPage,pageId:pausedId}])await expectCode(()=>sales('sales_pending',{},binding),'binding_mismatch');
   const c=(await ingest('standby','99110001',{replyAllowed:false})).conversation.id;assert.equal((await sales('sales_context',{conversationId:c})).enabled,false);
   await db.query("update public.facebook_pages set connection_status='disconnected' where id=$1",[ids.page]);await expectCode(()=>sales('sales_pending',{}),'binding_mismatch');await db.query("update public.facebook_pages set connection_status='connected' where id=$1",[ids.page]);
  });
  let cid,cy,firstReply;
  await sub('rapid historical phone/address messages create one attributed lead and one unsent quote, with exact replay',async()=>{
   cid=await receive('urban',full(),{timestamp:Date.now()-3600000});cy=await cycle(cid);firstReply=cy.quote_reply_id;
   assert.ok(cy.lead_id);assert.equal(cy.details.phone,'99112233');assert.match(cy.details.address,/10 байр/u);assert.equal(Number(cy.quote.total),220);assert.equal(await count('momo_messaging.outbox'),0);
   const lead=(await db.query('select * from public.leads where id=$1',[cy.lead_id])).rows[0];assert.equal(lead.origin,'messenger_ai');assert.equal(lead.sales_channel,'facebook');assert.equal(lead.department,'Synthetic Sales');assert.equal(lead.source_conversation_id,cid);
   const args=captured.get(cid),replyCount=await count('momo_messaging.replies');assert.equal((await sales('sales_apply',args)).replayed,true);
   assert.equal((await sales('sales_apply',{...args,operationId:randomUUID()})).replyId,firstReply);assert.equal(await count('momo_messaging.replies'),replyCount);assert.equal(await count('public.leads'),1);
   await expectCode(()=>sales('sales_apply',{...args,proposal:{...args.proposal,reply:'Changed'}}),'idempotency_conflict');
  });
  await sub('unsent quote, simulated delivery and unrelated sent text cannot authorize conversion',async()=>{
   await receive('urban',['Тийм авъя']);assert.equal((await cycle(cid)).order_id,null);assert.equal(await count('public.orders'),0);
   const job=await delivered(await cycle(cid),{mode:'simulation'});await receive('urban',['Тийм авъя']);assert.equal((await cycle(cid)).order_id,null);
   await db.query("update momo_messaging.outbox set delivery_mode='live' where id=$1",[job]);await db.query("update momo_messaging.phase9_history set text='Unrelated synthetic reply' where job_id=$1",[job]);await receive('urban',['Тийм авъя']);assert.equal((await cycle(cid)).order_id,null);
   await db.query('update momo_messaging.phase9_history h set text=v.text from momo_messaging.outbox ob join momo_messaging.revisions v on(v.namespace_id,v.reply_id,v.version)=(ob.namespace_id,ob.reply_id,ob.version) where h.job_id=ob.id and ob.id=$1',[job]);
  });
  await sub('order conversion is atomic on failure then reserves once with exact cost and delivery snapshots',async()=>{
   await db.query("create function public.synthetic_reject_delivery() returns trigger language plpgsql as $$begin raise exception 'SYNTHETIC rollback probe';end$$;create trigger synthetic_delivery_probe before insert on public.deliveries for each row execute function public.synthetic_reject_delivery()");
   await ingest('urban','Тийм авъя');await worker.tick();assert.equal(await count('public.orders'),0);assert.equal(await balance(),30);assert.equal((await db.query('select status from public.leads where id=$1',[cy.lead_id])).rows[0].status,'new');
   await db.query('drop trigger synthetic_delivery_probe on public.deliveries;drop function public.synthetic_reject_delivery()');await worker.tick();cy=await cycle(cid);assert.ok(cy.order_id,JSON.stringify({route:captured.get(cid)?.proposal.route,reason:captured.get(cid)?.proposal.reason,workerErrors}));assert.equal(await balance(),28);
   const row=(await db.query('select o.*,c.unit_cost,i.quantity from public.orders o join public.order_items i on i.order_id=o.id join momo_core_private.order_line_costs c on c.order_item_id=i.id where o.id=$1',[cy.order_id])).rows[0];assert.equal(Number(row.product_total),200);assert.equal(Number(row.delivery_fee),20);assert.equal(Number(row.collect_amount),220);assert.equal(Number(row.unit_cost),60);assert.equal(row.inventory_reserved,true);assert.ok(row.confirmed_at);assert.equal(row.sis_ready_at,null);assert.equal(row.origin,'messenger_ai');
   assert.equal((await db.query('select converted_order_id from public.leads where id=$1',[cy.lead_id])).rows[0].converted_order_id,cy.order_id);const oldOrders=await count('public.orders');await sales('sales_apply',{...captured.get(cid),operationId:randomUUID()});assert.equal(await count('public.orders'),oldOrders);assert.equal(await balance(),28);
  });
  await sub('new purchase cannot reuse an earlier cycle phone/address and same phone can be provided again',async()=>{
   await ingest('urban','шинэ захиалга SYN-01 авъя');const view=await sales('sales_context',{conversationId:cid});
   const forged={...captured.get(cid).proposal,route:'lead',confirmed:false,newPurchase:true,reply:'Synthetic draft',details:{...cy.details},quote:null};
   await expectCode(()=>sales('sales_apply',{operationId:randomUUID(),conversationId:cid,expectedVersion:view.expectedVersion,basisMessageId:view.basisMessageId,proposal:forged}),'version_conflict');
   assert.equal((await cycle(cid)).id,cy.id);await worker.tick();const fresh=await cycle(cid);assert.notEqual(fresh.id,cy.id);assert.equal(fresh.details.phone,'');assert.equal(fresh.lead_id,null);
   await receive('urban',['тоо: 1','99112233','хаяг: УБ БЗД 4 хороо 22 байр 8 тоот']);assert.ok((await cycle(cid)).lead_id);assert.equal(await count('public.leads'),2);assert.equal(await count('public.orders'),1);
  });
  await sub('changed live product facts invalidate prior quote and fresh drafts renew time and reply binding',async()=>{
   const fresh=await cycle(cid),oldReply=fresh.quote_reply_id;await db.query("update momo_sales_private.cycles set quote_at=clock_timestamp()-interval '20 minutes' where id=$1",[fresh.id]);
   await receive('urban',['баярлалаа']);const renewed=await cycle(cid);assert.notEqual(renewed.quote_reply_id,oldReply);assert.ok(Date.now()-Date.parse(renewed.quote_at)<5000);
   await db.query('update public.products set sale_price=120 where id=$1',[ids.product]);await receive('urban',['Тийм авъя']);const changed=await cycle(cid);assert.equal(Number(changed.quote.unitPrice),120);assert.equal(changed.order_id,null);
   const view=await sales('sales_context',{conversationId:cid});assert.equal(view.enabled,false); // No unprocessed basis remains.
   await receive('urban',['хаяг: УБ БЗД 4 хороо 23 байр 9 тоот']);const moved=await cycle(cid);assert.notEqual(moved.quote_reply_id,changed.quote_reply_id);assert.match(moved.quote.address,/23 байр/u);
   await db.query('update public.inventory_balances set quantity=0 where warehouse_id=$1 and product_id=$2',[ids.warehouse,ids.product]);await receive('urban',['Тийм авъя']);assert.equal((await cycle(cid)).quote,null);assert.equal(await count('public.orders'),1);await db.query('update public.inventory_balances set quantity=28 where warehouse_id=$1 and product_id=$2',[ids.warehouse,ids.product]);
  });
  await sub('regional intake preserves contact but cannot verify payment or produce an urban order',async()=>{
   const id=await receive('regional',full('99887766','хөвсгөл мөрөн 3 баг 10 тоот'));await receive('regional',['Тийм авъя','Гүйлгээний зураг явууллаа']);const regional=await cycle(id),lead=(await db.query('select * from public.leads where id=$1',[regional.lead_id])).rows[0];
   assert.equal(regional.state,'regional');assert.equal(regional.order_id,null);assert.equal(lead.regional_required,true);assert.equal(lead.regional_status,'payment_pending');assert.equal(lead.phone_normalized,'99887766');assert.equal(await count('public.orders'),1);
   const view=await admin('core_messenger_sales_overview');const drafts=(await db.query("select count(*)::int n from momo_messaging.replies r where r.state='draft' and not exists(select 1 from momo_messaging.outbox ob where(ob.namespace_id,ob.reply_id)=(r.namespace_id,r.id))")).rows[0].n;assert.equal(Number(view.counts.drafts),drafts);
  });
  await sub('manual employee edits win, malformed timestamps are safe, rollback retains business and receipts',async()=>{
   const current=await cycle(cid);await db.query("update public.leads set comment='Synthetic employee edit' where id=$1",[current.lead_id]);await receive('urban',['тоо: 3']);assert.equal((await cycle(cid)).state,'review');assert.equal((await db.query('select comment from public.leads where id=$1',[current.lead_id])).rows[0].comment,'Synthetic employee edit');
   const product=(await db.query('select to_jsonb(p) p from public.products p where id=$1',[ids.product])).rows[0].p;
   assert.equal((await db.query("select momo_sales_private.quote_matches($1,jsonb_populate_record(null::public.products,$2),1,20,'99112233','Synthetic address','urban') value",[{...current.quote,productUpdatedAt:'not-a-date'},product])).rows[0].value,false);
   const tables=['public.leads','public.orders','momo_sales_private.cycles','momo_sales_private.receipts','momo_sales_private.basis_receipts','momo_messaging.messages','momo_messaging.replies'],before=await Promise.all(tables.map(count));
   await db.query(await readFile(join(root,'supabase/rollback',target),'utf8'));assert.deepEqual(await Promise.all(tables.map(count)),before);assert.equal((await db.query('select bool_or(enabled or auto_order_enabled) value from momo_sales_private.page_policies')).rows[0].value,false);
   await assert.rejects(()=>sales('sales_pending',{}),e=>e.code==='42501');await assert.rejects(()=>admin('core_messenger_sales_overview'),e=>e.code==='42501');
  });
  proof={status:'PASS',scope:'isolated synthetic PostgreSQL17 full merged ERP chain with canonical Phase8/9',erp_migrations:(await readdir(dir)).filter(f=>f.endsWith('.sql')&&!skip.has(f)).sort(),excluded_production_bootstrap:[...skip],migration_sha256:createHash('sha256').update(sql).digest('hex'),checks,production_writes:0,provider_requests:0,real_meta_sends:0};
 }finally{if(worker)await worker.close();if(db)await db.end();if(cluster)await cluster.stop();}
 if(proof)await writeFile(join(root,'docs/evidence/messenger-sales-local.json'),JSON.stringify({...proof,fixture_cleaned:true},null,2)+'\n');
});
