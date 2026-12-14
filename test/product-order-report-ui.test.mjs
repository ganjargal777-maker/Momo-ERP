import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const plain=value=>JSON.parse(JSON.stringify(value));
const flush=async()=>{await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};
class Element{constructor(){this.dataset={};this.value='';this.disabled=false;this.innerHTML='';this.textContent='';}focus(){}scrollIntoView(){}}

test('purchasing has six operational sections, source-labelled ERP data, computed saved values and six-scope rights without changing other departments',async()=>{
  const events=new Map(),windowEvents=new Map(),elements=new Map(),calls=[],root=new Element();
  root.addEventListener=(name,fn)=>events.set(name,fn);root.querySelector=key=>{if(!elements.has(key))elements.set(key,new Element());return elements.get(key);};root.querySelectorAll=()=>[];root.contains=()=>true;root.replaceChildren=()=>{root.innerHTML='';};
  const document={visibilityState:'visible',querySelector:selector=>selector==='#periodic-report-root'?root:null,addEventListener(){}};
  const auth={profile:{id:id(2),organizationId:id(1),firstName:'SYNTHETIC owner'},can:code=>['periodic_reports.view','periodic_reports.edit','periodic_reports.manage'].includes(code)};
  const window={nexerpAuth:auth,addEventListener:(name,fn)=>windowEvents.set(name,fn),removeEventListener(){},setInterval:()=>1,clearInterval(){}};
  const sandbox={window,document,AbortController,Intl,Date,TextEncoder,URL,crypto:{randomUUID:()=>id(99)}};
  const load=name=>runInNewContext(readFileSync(new URL('../dist/'+name,import.meta.url),'utf8'),sandbox);
  load('report-model.js');load('product-order-report.js');const M=window.MomoReportModel,P=window.MomoProductOrderReport;
  const context={departments:Object.keys(M.types).map((template_key,i)=>({id:id(10+i),template_key,name:M.types[template_key],active:true})),assignments:[],employees:[{id:id(2),first_name:'SYNTHETIC owner',status:'active'},{id:id(3),first_name:'SYNTHETIC employee',status:'active'}],capabilities:{can_delegate:true,can_manage:true}};
  const purchasing=context.departments.find(d=>d.template_key==='purchasing'),marketing=context.departments.find(d=>d.template_key==='marketing');
  const rows=[{id:id(20),department_id:purchasing.id,title:'SYNTHETIC product/order report',version:1,...plain(M.period('weekly')),data:plain(M.template('purchasing'))},{id:id(21),department_id:marketing.id,title:'SYNTHETIC preserved marketing',version:4,...plain(M.period('weekly')),data:{...plain(M.template('marketing')),summary:'SYNTHETIC preserved content'}}],marketingBefore=plain(rows[1]);
  class Query{constructor(){this.filters=[];}select(){return this;}eq(k,v){this.filters.push([k,v]);return this;}gte(){return this;}lt(){return this;}order(){return this;}range(){return this;}then(resolve,reject){return Promise.resolve({data:plain(rows.filter(r=>r.department_id===this.filters.find(([k])=>k==='department_id')?.[1])),count:1}).then(resolve,reject);}}
  auth.client={from:()=>new Query(),functions:{invoke(){throw Error('AI must not be called');}},rpc:async(name,args)=>{calls.push({name,args:plain(args)});if(name==='report_context')return{data:plain(context)};if(name==='report_rollover')return{data:{created:0}};if(name==='report_save'){const original=rows.find(r=>r.id===args.payload.id),saved={...original,...plain(args.payload),version:original.version+1};Object.assign(original,saved);return{data:plain(saved)};}throw Error('Unexpected '+name);}};
  load('report-service.js');const ui=readFileSync(new URL('../dist/report-ui.js',import.meta.url),'utf8');runInNewContext(ui.replace('active=s;','active=s;global.__productReportState=s;'),sandbox);
  const click=dataset=>{const button={dataset,disabled:false,closest:()=>button};events.get('click')({target:button});};
  const input=(group,index,field,value)=>events.get('input')({target:{dataset:{poGroup:group,poIndex:String(index),poField:field},value:String(value),hasAttribute:()=>false}});
  const narrative=(field,value)=>events.get('input')({target:{dataset:{reportData:field},value,hasAttribute:name=>name==='data-report-data'}});
  windowEvents.get('momo:core-ready')();await flush();
  assert.equal(Object.keys(M.types).length,6);assert.match(root.innerHTML,/Бүтээгдэхүүн болон захиалга/u);assert.equal((root.innerHTML.match(/data-report-type=/gu)??[]).length,6);
  click({reportType:'purchasing'});await flush();assert.match(root.innerHTML,/1\. Бүтээгдэхүүн ба нөөцийн эрсдэл/u);assert.match(root.innerHTML,/2\. Бараа татан авалт/u);assert.match(root.innerHTML,/3\. Борлуулалтын задаргаа/u);assert.match(root.innerHTML,/4\. Агуулахын нэгтгэл/u);assert.match(root.innerHTML,/5\. Захиалгын санхүү/u);assert.match(root.innerHTML,/6\. Гүйцэтгэл/u);
  click({poAdd:'inventory'});for(const[k,v]of Object.entries({name:'SYNTHETIC stock',image:'https://example.invalid/product.png',code:'SYN-01',category:'SYNTHETIC category',warehouse_stock:70,weekly_sales:7,status:'ordered',stockout_risk:'SYNTHETIC risk',reorder_suggestion:'SYNTHETIC reorder'}))input('inventory',0,k,v);
  click({poAdd:'purchases'});for(const[k,v]of Object.entries({name:'SYNTHETIC purchase',buy_price:10,sell_price:30,quantity:4,transport:5,status:'in_transit',eta:M.today()}))input('purchases',0,k,v);
  click({poAdd:'sales'});for(const[k,v]of Object.entries({name:'SYNTHETIC sold item',category:'SYNTHETIC category',quantity:4,revenue:120,previous_revenue:60,branch:'SYNTHETIC branch',region:'west',channel:'shop'}))input('sales',0,k,v);
  click({poAdd:'overlap'});for(const[k,v]of Object.entries({branch:'SYNTHETIC branch',share:28.95,note:'SYNTHETIC verified SKU overlap'}))input('overlap',0,k,v);
  for(const[k,v]of Object.entries({product_types:1,total_quantity:70,total_cost:700,previous_quantity:60,previous_cost:600}))input('warehouse',0,k,v);
  for(const[k,v]of Object.entries({opening_balance:100,allocated_funds:50,purchase_payments:45,cargo_transport:5,exchange_rate_cny_mnt:550,cny_amount:2,total_payables:25,next_week_budget:100}))input('funding',0,k,v);
  narrative('completed','SYNTHETIC completed work');narrative('issues','SYNTHETIC issue and remedy');narrative('next_plan','SYNTHETIC next plan');click({reportAddAction:''});
  for(const[field,value]of Object.entries({title:'SYNTHETIC followup',owner:'SYNTHETIC responsible employee',due_date:M.today(),status:'in_progress'}))events.get('input')({target:{dataset:{reportAction:'0',field},value,hasAttribute:name=>name==='data-report-action'}});
  assert.equal(window.__productReportState.dirty,true);assert.match(elements.get('[data-po-live]').innerHTML,/75/u);
  events.get('submit')({target:{id:'report-editor'},preventDefault(){}});await flush();
  const saved=calls.find(c=>c.name==='report_save')?.args.payload;assert.ok(saved);const product=saved.data.product_order;
  assert.equal(product.inventory[0].cover_days,70);assert.equal(product.inventory[0].status,'ordered');assert.equal(product.purchases[0].total_cost,45);assert.equal(product.purchases[0].planned_profit,75);assert.equal(product.funding.current_balance,100);assert.equal(product.funding.mnt_amount,1100);assert.equal(product.overlap[0].share,28.95);assert.equal(saved.data.actions[0].owner,'SYNTHETIC responsible employee');assert.equal(saved.data.completed,'SYNTHETIC completed work');assert.equal(saved.data.next_plan,'SYNTHETIC next plan');assert.equal(saved.data.metrics.find(m=>m.key==='stock_quantity').actual,70);assert.deepEqual(rows[1],marketingBefore);
  const exported=P.tables(product);assert.ok(exported.some(t=>t.key==='overlap'&&t.rows[0].share===28.95));assert.ok(exported.some(t=>t.key==='regions'));assert.equal(P.chartData(product).points[0].value,120);assert.equal(P.chartData({inventory:[{name:'SYNTHETIC',category:'SYNTHETIC',warehouse_stock:4}]}).unit,'тоо');
  const auto={stock:[{name:'SYNTHETIC ERP stock',sku:'SYN-ERP',category:'SYNTHETIC',current_stock:12,weekly_units:4,cover_days:21,risk:'sufficient',reorder_suggestion:0}],sales:{products:[{name:'SYNTHETIC ERP stock',units:3,revenue:90}],categories:[{category:'SYNTHETIC',units:3,revenue:90,share_pct:100}],branches:[]},warehouse:{totals:{product_types:1,units:12,cost:36},locations:[]},availability:{historical_stock:false},snapshot_at:'2026-12-14T00:00:00Z',warnings:['SYNTHETIC source warning']};
  const html=P.statisticsHTML({automatic:auto,sourceRows:[{...rows[0],data:saved.data}]});assert.match(html,/ERP · Бүтээгдэхүүн/u);assert.match(html,/SYNTHETIC ERP stock/u);assert.match(html,/Гараар хадгалсан/u);assert.match(html,/Өмнөх агуулахын snapshot байхгүй/u);assert.ok(!html.includes('data:image'));
  assert.equal(P.normalize().funding.current_balance,null);assert.throws(()=>P.normalize({funding:{exchange_rate_cny_mnt:0}}),/ханш/u);assert.throws(()=>P.normalize({purchases:[{name:'SYNTHETIC',image:'javascript:alert(1)'}]}),/HTTPS/u);assert.throws(()=>P.normalize({overlap:[{branch:'SYNTHETIC',share:101}]}),/0–100/u);assert.throws(()=>P.normalize({inventory:[{name:'SYNTHETIC',warehouse_stock:-1}]}));assert.equal(M.access({management:'none',marketing:'view',online_sales:'none',retail:'none',finance:'none'}).purchasing,'none');
  assert.equal(calls.some(c=>c.name.startsWith('AI')),false);
});
