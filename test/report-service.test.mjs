import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const sources=['report-model.js','report-service.js'].map(name=>readFileSync(new URL(`../dist/${name}`,import.meta.url),'utf8'));
const ORG='10000000-0000-4000-8000-000000000001',USER='10000000-0000-4000-8000-000000000002',DEPT='10000000-0000-4000-8000-000000000003',REPORT='10000000-0000-4000-8000-000000000004',OTHER='10000000-0000-4000-8000-000000000005';
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture({permissions=['periodic_reports.view','periodic_reports.edit'],rpcError,queryError,rows=[],rpcData,analysisError}={}){
  const calls=[],queries=[],functions=[];
  class Query{constructor(table){this.table=table;this.filters=[];this.orders=[];queries.push(this);}select(columns,options){this.columns=columns;this.options=options;return this;}eq(key,value){this.filters.push(['eq',key,value]);return this;}lt(key,value){this.filters.push(['lt',key,value]);return this;}gte(key,value){this.filters.push(['gte',key,value]);return this;}order(key,options){this.orders.push([key,options.ascending]);return this;}range(first,last){this.rangeValues=[first,last];return this;}then(resolve,reject){return Promise.resolve({data:rows,count:rows.length,error:queryError}).then(resolve,reject);}}
  const client={from:table=>new Query(table),rpc:async(name,params)=>{calls.push({name,params:plain(params)});return{data:rpcData??(name==='report_context'?{departments:[],assignments:[],employees:[]}:name==='report_save'?{id:REPORT,version:2}:name==='report_set_access'?{user_id:params.payload.user_id,access:{management:params.payload.management,marketing:params.payload.marketing}}:{ok:true}),error:rpcError};},functions:{invoke:async(name,options)=>{functions.push({name,options:plain(options)});return analysisError?{error:{message:'secret raw provider error'}}:{data:{report:{id:REPORT,version:2}}};}}};
  const auth={client,profile:{id:USER,organizationId:ORG},can:code=>permissions.includes(code)},window={nexerpAuth:auth};
  for(const source of sources)runInNewContext(source,{window,Intl,Date,TextEncoder});
  const context={departments:[{id:DEPT,template_key:'marketing',active:true}],assignments:[{department_id:DEPT,user_id:USER,can_edit:true}],employees:[]};
  const row={id:REPORT,department_id:DEPT,title:'Synthetic report',...window.MomoReportModel.period('weekly'),version:1,data:window.MomoReportModel.template('marketing')};
  return{window,auth,service:new window.MomoReportService(auth),context,row,calls,queries,functions};
}
test('report service requires authenticated tenant/user and performs no unauthorized calls',async()=>{
  const f=fixture({permissions:[]});assert.throws(()=>new f.window.MomoReportService({client:{},profile:{}}));await assert.rejects(()=>f.service.context());assert.equal(f.calls.length,0);await assert.rejects(()=>f.service.list());assert.equal(f.queries.length,0);
  f.window.nexerpAuth=null;await assert.rejects(()=>f.service.context());assert.equal(f.calls.length,0);
});
test('list requests tenant scoped stable pages and current/archive date conditions',async()=>{
  const f=fixture();await f.service.list({kind:'monthly',departmentId:DEPT,page:2,pageSize:25});const query=f.queries[0];assert.equal(query.table,'periodic_reports');assert.deepEqual(query.filters.slice(0,3),[['eq','organization_id',ORG],['eq','period_type','monthly'],['eq','department_id',DEPT]]);assert.equal(query.filters[3][0],'gte');assert.deepEqual(query.orders,[['period_start',false],['id',false]]);assert.deepEqual(query.rangeValues,[50,74]);await f.service.list({archived:true,departmentId:DEPT});assert.equal(f.queries[1].filters.at(-1)[0],'lt');
  await assert.rejects(()=>f.service.list({kind:'weekly)'}));await assert.rejects(()=>f.service.list({departmentId:'wrong'}));await assert.rejects(()=>f.service.list({page:-1}));
});
test('view+edit and department edit assignment are required; manager can work without reports.view',async()=>{
  for(const permissions of [['periodic_reports.view'],['periodic_reports.edit']]){const f=fixture({permissions});await assert.rejects(()=>f.service.save(f.row,f.context));assert.equal(f.calls.length,0);}
  const noAssignment=fixture();await assert.rejects(()=>noAssignment.service.save(noAssignment.row,{assignments:[]}));assert.equal(noAssignment.calls.length,0);
  const manager=fixture({permissions:['periodic_reports.manage']});await manager.service.context();await manager.service.save(manager.row,{...manager.context,assignments:[]});assert.equal(manager.calls.at(-1).name,'report_save');
});
test('save sends versioned RPC payload and server-derived formulas with blanks and zero preserved',async()=>{
  const f=fixture();f.row.data.metrics[0].actual=0;f.row.data.metrics[0].previous='10';f.row.data.metrics.find(row=>row.key==='revenue').actual=100;
  await f.service.save(f.row,f.context);const payload=f.calls[0].params.payload;assert.equal(payload.expected_version,1);assert.equal(payload.id,REPORT);assert.equal(payload.department_id,DEPT);assert.equal(payload.data.metrics[0].actual,0);assert.equal(payload.data.metrics[0].target,null);assert.equal(payload.data.metrics.find(row=>row.key==='ad_share').actual,0);assert.equal('organization_id' in payload,false);
  delete f.row.id;delete f.row.version;await f.service.save(f.row,f.context);assert.equal('expected_version' in f.calls[1].params.payload,false);
});
test('archived/future reports and malformed version/period cannot write',async()=>{
  const f=fixture();await assert.rejects(()=>f.service.save({...f.row,archived_at:'2026-12-01'},f.context));await assert.rejects(()=>f.service.save({...f.row,...f.window.MomoReportModel.nextPeriod(f.row)},f.context));await assert.rejects(()=>f.service.save({...f.row,version:0},f.context));await assert.rejects(()=>f.service.save({...f.row,period_end:'2026-01-01'},f.context));assert.equal(f.calls.length,0);
});
test('permission changes and session replacement invalidate in-flight responses',async()=>{
  const f=fixture();f.auth.client.rpc=async()=>{f.window.nexerpAuth={...f.auth};return{data:{departments:[],assignments:[],employees:[]}};};await assert.rejects(()=>f.service.context(),error=>error.code==='42501');
});
test('owner access update is one atomic version-checked RPC for both report types',async()=>{
  const denied=fixture();await assert.rejects(()=>denied.service.setAccess({user_id:OTHER,management:'edit',marketing:'view',expected:{management:'none',marketing:'none'}}));assert.equal(denied.calls.length,0);
  const owner=fixture({permissions:['periodic_reports.manage']});const expected={management:'none',marketing:'view'},desired={management:'edit',marketing:'none'};
  const result=await owner.service.setAccess({user_id:OTHER,...desired,expected});assert.deepEqual(plain(result),{user_id:OTHER,access:desired});assert.deepEqual(owner.calls,[{name:'report_set_access',params:{payload:{user_id:OTHER,...desired,expected}}}]);
  assert.deepEqual(expected,{management:'none',marketing:'view'});
  await assert.rejects(()=>owner.service.setAccess({user_id:USER,...desired,expected}));
  await assert.rejects(()=>owner.service.setAccess({user_id:OTHER,...desired,expected:{management:'none'}}));
  await assert.rejects(()=>owner.service.setAccess({user_id:OTHER,...desired,expected,marketing:'owner'}));assert.equal(owner.calls.length,1);
});
test('raw legacy report role grants never substitute for scoped periodic-report capabilities',async()=>{
  const f=fixture({permissions:['reports.view','reports.edit','reports.manage']});assert.equal(f.service.can('reports.view'),false);assert.equal(f.service.can('reports.manage'),false);await assert.rejects(()=>f.service.context());await assert.rejects(()=>f.service.save(f.row,f.context));assert.deepEqual(f.calls,[]);
});
test('access conflicts preserve caller baselines and reject mismatched server responses',async()=>{
  const f=fixture({permissions:['periodic_reports.manage'],rpcError:{code:'40001',message:'private SQL detail'}}),expected={management:'none',marketing:'view'};
  await assert.rejects(()=>f.service.setAccess({user_id:OTHER,management:'edit',marketing:'view',expected}),error=>error.code==='40001'&&/эрх/u.test(error.message)&&!/private/u.test(error.message));assert.deepEqual(expected,{management:'none',marketing:'view'});
  const mismatch=fixture({permissions:['periodic_reports.manage'],rpcData:{user_id:USER,access:{management:'edit',marketing:'edit'}}});await assert.rejects(()=>mismatch.service.setAccess({user_id:OTHER,management:'edit',marketing:'view',expected}));
});
test('no report query may omit a selected department, and legacy/inactive departments cannot edit',async()=>{
  const f=fixture();await assert.rejects(()=>f.service.list());assert.equal(f.queries.length,0);
  assert.equal(f.service.canEdit(f.row,{...f.context,departments:[{id:DEPT,template_key:'finance',active:true}]}),false);
  assert.equal(f.service.canEdit(f.row,{...f.context,departments:[{id:DEPT,template_key:'marketing',active:false}]}),false);
  const owner=fixture({permissions:['periodic_reports.manage']});assert.equal(owner.service.canEdit(owner.row,{...owner.context,departments:[{id:DEPT,template_key:'marketing',active:false}]}),false);
});
test('rollover is explicit, bounded by supported kind, and never seeds business values',async()=>{
  const f=fixture();await f.service.rollover('quarterly');assert.deepEqual(f.calls,[{name:'report_rollover',params:{period_kind:'quarterly'}}]);await assert.rejects(()=>f.service.rollover('daily'));assert.equal(f.calls.length,1);
});
test('AI invokes exact saved ID and version; provider errors never leak',async()=>{
  const f=fixture();await f.service.analyze(f.row);assert.deepEqual(f.functions,[{name:'report-analysis',options:{body:{report_id:REPORT,expected_version:1}}}]);
  const failed=fixture({analysisError:true});await assert.rejects(()=>failed.service.analyze(failed.row),error=>/хадгалагдсан/u.test(error.message)&&!/secret/u.test(error.message));assert.equal(failed.calls.length,0);
  const reader=fixture({permissions:['periodic_reports.view']});await assert.rejects(()=>reader.service.analyze(reader.row));assert.equal(reader.functions.length,0);
});
test('RPC error mapping exposes no raw database details and flags optimistic conflict',async()=>{
  const f=fixture({rpcError:{code:'40001',message:'secret SQL details'}});await assert.rejects(()=>f.service.save(f.row,f.context),error=>error.code==='40001'&&/шинэчлэгдсэн/u.test(error.message)&&!/secret/u.test(error.message));
  const missing=fixture({rpcError:{code:'PGRST202'}});await assert.rejects(()=>missing.service.context(),/backend/u);
});
