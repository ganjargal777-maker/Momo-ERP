import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(type='marketing'){
  const calls=[],window={},rights=new Set(['marketing.read','marketing.manage','periodic_reports.view']);
  const totals={records:3,done:1,in_progress:1,review:0,planned:1,video:2,voice:1,boost:0,repost:1,pending:2,overdue:0,completed_in_period:1,updated_in_period:3};
  const ctx={actor:{id:id(1),organization_id:id(2),name:'SYNTHETIC Actor',department:'Маркетинг'},scope:'team',can_manage:true,can_edit_all:false,default_assignee_id:id(1),members:[{id:id(1),name:'SYNTHETIC Actor',department:'Маркетинг'},{id:id(6),name:'SYNTHETIC Member',department:'Маркетинг'}]};
  const department={id:id(3),template_key:type},current={from:'2026-12-10',to:'2026-12-12',metrics:[{key:'revenue',unit:'₮',actual:100}]},previous={from:'2026-12-07',to:'2026-12-09',metrics:[]};
  const response={department,from:current.from,to:current.to,current,previous,series:[],manual:{rows:[],total:0},components:type==='management'?[{department:{id:id(4),template_key:'marketing'},current:structuredClone(current),previous:structuredClone(previous),rows:[]}]:[],warnings:[]};
  const auth={profile:{id:id(1),organizationId:id(2)},can:code=>rights.has(code),client:{rpc:async(name,args)=>{calls.push({name,args:plain(args)});if(name==='marketing_content_context')return{data:structuredClone(ctx)};if(name==='marketing_content_summary')return{data:{...args,scope:'team',totals:{...totals,video:args.from_date==='2026-12-10'?2:1},members:[]}};return{data:structuredClone(response)};}}};
  window.nexerpAuth=auth;
  for(const name of ['report-model.js','report-service.js','marketing-model.js','marketing-service.js','marketing-report.js'])runInNewContext(readFileSync(new URL('../dist/'+name,import.meta.url),'utf8'),{window,Date,Intl,URL});
  return{window,auth,calls,ctx,rights,response,totals,service:new window.MomoMarketingService(auth),report:new window.MomoReportService(auth),query:{departmentId:id(3),from:current.from,to:current.to,kind:'custom'}};
}
test('context grants own edits and scoped monitoring while only verified Admin can edit another owner',async()=>{
  const f=fixture();await f.service.context();assert.equal(f.service.canManage(id(1)),true);assert.equal(f.service.canManage(id(6)),false);
  await assert.rejects(()=>f.service.save(f.window.MomoMarketingModel.defaults(id(8),id(6))),e=>e.code==='42501');assert.equal(f.calls.filter(c=>c.name==='marketing_content_save').length,0);
  f.ctx.can_edit_all=true;await f.service.context();assert.equal(f.service.canManage(id(6)),true);
  f.ctx.actor.organization_id=id(9);await assert.rejects(()=>f.service.context(),e=>e.code==='invalid_response');
});
test('selected owner, summary identity and completion attribution remain validated',async()=>{
  const f=fixture();const row={...f.window.MomoMarketingModel.defaults(id(8),id(6)),id:null,updated_at:null,sku:'SYN',name:'SYNTHETIC',category:'SYNTHETIC',sale_price:10,stock:null,can_edit:false,completed_at:null};
  f.auth.client.rpc=async()=>({data:{items:[row],next_cursor:null}});await assert.rejects(()=>f.service.list({assignee_id:id(1)}),e=>e.code==='invalid_response');assert.equal((await f.service.list({assignee_id:id(6)}))[0].can_edit,false);
  assert.throws(()=>f.service.row({...row,completed_at:'invalid date'}),e=>e.code==='invalid_response');
  f.auth.client.rpc=async()=>({data:{from_date:'2026-12-10',to_date:'2026-12-12',scope:'team',totals:f.totals,members:[{id:id(6),name:'SYNTHETIC',department:'Маркетинг',totals:f.totals}]}});
  await assert.rejects(()=>f.service.summary({from_date:'2026-12-10',to_date:'2026-12-12',assignee_id:id(1)}),e=>e.code==='invalid_response');
});
test('marketing automatic reports use scoped content dates and previous period without overwriting manual data',async()=>{
  const f=fixture();const result=await f.report.dataSummary(f.query);
  assert.equal(result.current.metrics.find(m=>m.key==='marketing_content_video').actual,2);assert.equal(result.previous.metrics.find(m=>m.key==='marketing_content_video').actual,1);
  assert.equal(result.current.metrics.find(m=>m.key==='revenue').actual,100);assert.equal(result.manual.total,0);assert.equal(f.response.current.metrics.length,1);
  assert.deepEqual(f.calls.filter(c=>c.name==='marketing_content_summary').map(c=>c.args.assignee_id),[null,null]);
});
test('management adds content once in authorized marketing component and employee filter is sent to server',async()=>{
  const f=fixture('management');const result=await f.report.dataSummary({...f.query,filters:{employee_id:id(6)}});
  assert.equal(result.current.metrics.length,1);assert.equal(result.components[0].current.metrics.filter(m=>m.source==='marketing_content').length,6);
  assert.ok(f.calls.filter(c=>c.name==='marketing_content_summary').every(c=>c.args.assignee_id===id(6)));
});
test('unsupported branch/team attribution, missing marketing rights and backend failure keep existing reports available',async()=>{
  for(const filter of [{branch_id:id(7)},{team_id:id(7)}]){const f=fixture();const result=await f.report.dataSummary({...f.query,filters:filter});assert.equal(result.current.metrics.length,1);assert.equal(f.calls.filter(c=>c.name==='marketing_content_summary').length,0);assert.ok(result.warnings.length);}
  const f=fixture();f.rights.delete('marketing.read');assert.equal((await f.report.dataSummary(f.query)).current.metrics.length,1);assert.equal(f.calls.length,1);
  const g=fixture(),rpc=g.auth.client.rpc;g.auth.client.rpc=async(name,args)=>name==='marketing_content_summary'?{error:{code:'42501'}}:rpc(name,args);const result=await g.report.dataSummary(g.query);assert.equal(result.current.metrics.length,1);assert.ok(result.warnings.length);
});

test('standalone content works without a catalogue product and create requests stay owned and retryable',async()=>{
 const f=fixture(),request=id(10),product=id(11),record=id(12),payload={title:' SYNTHETIC full content 007 ',sku:' SKU-FU-007 ',request_id:request};
 f.auth.client.rpc=async(name,args)=>{f.calls.push({name,args:plain(args)});return {data:{...f.window.MomoMarketingModel.defaults(product,id(1)),id:record,version:1,updated_at:'2026-12-15T07:00:00Z'}};};
 const first=await f.service.create(payload),retry=await f.service.create(payload);assert.equal(first.product_id,product);assert.equal(retry.id,record);assert.deepEqual(f.calls[0],f.calls[1]);assert.equal(f.calls[0].name,'marketing_content_create');assert.equal(f.calls[0].args.payload.title,'SYNTHETIC full content 007');
 for(const invalid of [{...payload,title:''},{...payload,request_id:'invalid'},{...payload,assignee_id:id(6)},{...payload,title:'SYN'+String.fromCharCode(9)+'THETIC'}])await assert.rejects(()=>f.service.create(invalid),e=>e.code==='22023');
 const row=f.service.row({...f.window.MomoMarketingModel.defaults(product,id(1)),id:record,version:1,updated_at:null,name:'SYNTHETIC content',sku:'',category:'Контент',sale_price:null,stock:null,can_edit:true});assert.equal(row.sale_price,null);assert.equal(row.stock,null);
 f.rights.delete('marketing.manage');await assert.rejects(()=>f.service.create(payload),e=>e.code==='42501');
});
