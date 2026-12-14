import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const sources=['report-model.js','report-service.js'].map(name=>readFileSync(new URL(`../dist/${name}`,import.meta.url),'utf8'));
const ORG='10000000-0000-4000-8000-000000000001',USER='10000000-0000-4000-8000-000000000002',DEPT='10000000-0000-4000-8000-000000000003',REPORT='10000000-0000-4000-8000-000000000004',OTHER='10000000-0000-4000-8000-000000000005';
const plain=value=>JSON.parse(JSON.stringify(value));
const levels=(values={})=>({management:'none',marketing:'none',online_sales:'none',retail:'none',finance:'none',...values});
function fixture({permissions=['periodic_reports.view','periodic_reports.edit'],rpcError,queryError,rows=[],rpcData,rpcReply,analysisError,queryResult}={}){
  const calls=[],queries=[],functions=[];
  class Query{constructor(table){this.table=table;this.filters=[];this.orders=[];queries.push(this);}select(columns,options){this.columns=columns;this.options=options;return this;}eq(key,value){this.filters.push(['eq',key,value]);return this;}lt(key,value){this.filters.push(['lt',key,value]);return this;}gte(key,value){this.filters.push(['gte',key,value]);return this;}lte(key,value){this.filters.push(['lte',key,value]);return this;}order(key,options){this.orders.push([key,options.ascending]);return this;}range(first,last){this.rangeValues=[first,last];return this;}then(resolve,reject){return Promise.resolve(queryResult?queryResult(this):{data:rows,count:rows.length,error:queryError}).then(resolve,reject);}}
  const client={from:table=>new Query(table),rpc:async(name,params)=>{calls.push({name,params:plain(params)});if(rpcReply){const reply=await rpcReply(name,params);if(reply)return reply;}return{data:rpcData??(name==='report_context'?{departments:[],assignments:[],employees:[]}:name==='report_save'?{id:REPORT,version:2}:name==='report_set_department_access'?{user_id:params.payload.user_id,access:params.payload.access}:{ok:true}),error:rpcError};},functions:{invoke:async(name,options)=>{functions.push({name,options:plain(options)});return analysisError?{error:{message:'secret raw provider error'}}:{data:{report:{id:REPORT,version:2}}};}}};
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

test('statistics reads complete stable pages with tenant, department and inclusive overlap filters',async()=>{
  const rows=Array.from({length:101},(_,index)=>{const start=new Date('2020-01-06T12:00:00Z');start.setUTCDate(start.getUTCDate()+index*7);const end=new Date(start);end.setUTCDate(end.getUTCDate()+6);return{id:'10000000-0000-4000-8000-'+String(index+10).padStart(12,'0'),organization_id:ORG,department_id:DEPT,period_type:'weekly',period_start:start.toISOString().slice(0,10),period_end:end.toISOString().slice(0,10),data:{metrics:[]}};});
  const f=fixture({permissions:['periodic_reports.view'],queryResult:query=>({data:rows.slice(query.rangeValues[0],query.rangeValues[1]+1),count:rows.length})});
  const result=await f.service.statistics({departmentId:DEPT,from:'2020-01-01',to:'2022-01-01'});assert.equal(result.rows.length,101);assert.equal(result.total,101);assert.equal(f.queries.length,2);
  assert.deepEqual(f.queries[0].filters,[['eq','organization_id',ORG],['eq','department_id',DEPT],['eq','period_type','weekly'],['gte','period_end','2020-01-01'],['lte','period_start','2022-01-01']]);assert.deepEqual(f.queries[0].orders,[['period_start',true],['id',true]]);assert.deepEqual(f.queries.map(query=>query.rangeValues),[[0,99],[100,199]]);assert.equal(f.calls.length,0);assert.equal(f.functions.length,0);
});

test('statistics denies malformed calendars, raw permissions, foreign responses and silent truncation',async()=>{
  const f=fixture();for(const options of [{from:'2023-02-29',to:'2023-03-01'},{from:'2026-12-02',to:'2026-12-01'},{from:'2026-12-01',to:'2026-12-02',kind:'daily'}])await assert.rejects(()=>f.service.statistics({departmentId:DEPT,...options}));assert.equal(f.queries.length,0);
  const raw=fixture({permissions:['reports.view']});await assert.rejects(()=>raw.service.statistics({departmentId:DEPT,from:'2026-12-01',to:'2026-12-31'}));assert.equal(raw.queries.length,0);
  const foreign=fixture({rows:[{id:REPORT,organization_id:OTHER,department_id:DEPT,period_type:'weekly',period_start:'2026-12-07',period_end:'2026-12-13'}]});await assert.rejects(()=>foreign.service.statistics({departmentId:DEPT,from:'2026-12-01',to:'2026-12-31'}));
  const large=fixture({queryResult:()=>({data:[],count:5001})});await assert.rejects(()=>large.service.statistics({departmentId:DEPT,from:'2026-12-01',to:'2026-12-31'}),/5 000/u);
});

test('statistics rejects a stale authorization response before it can return records',async()=>{
  const f=fixture({queryResult:()=>{f.window.nexerpAuth={...f.auth};return {data:[],count:0};}});await assert.rejects(()=>f.service.statistics({departmentId:DEPT,from:'2026-12-01',to:'2026-12-31'}),error=>error.code==='42501');assert.equal(f.queries.length,1);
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
test('owner access update is one atomic version-checked RPC for all five report types',async()=>{
  const denied=fixture();await assert.rejects(()=>denied.service.setAccess({user_id:OTHER,management:'edit',marketing:'view',expected:{management:'none',marketing:'none'}}));assert.equal(denied.calls.length,0);
  const owner=fixture({permissions:['periodic_reports.manage']});const expected=levels({marketing:'view'}),desired=levels({management:'edit',online_sales:'view'});
  const result=await owner.service.setAccess({user_id:OTHER,...desired,expected});assert.deepEqual(plain(result),{user_id:OTHER,access:desired});assert.deepEqual(owner.calls,[{name:'report_set_department_access',params:{payload:{user_id:OTHER,access:desired,expected}}}]);
  assert.deepEqual(expected,levels({marketing:'view'}));
  await assert.rejects(()=>owner.service.setAccess({user_id:USER,...desired,expected}));
  await assert.rejects(()=>owner.service.setAccess({user_id:OTHER,...desired,expected:{management:'none'}}));
  await assert.rejects(()=>owner.service.setAccess({user_id:OTHER,...desired,expected,marketing:'owner'}));assert.equal(owner.calls.length,1);
});

test('automatic data summary uses the scoped read-only RPC and validates the selected range and department',async()=>{
  const response={source:'momo_erp',department:{id:DEPT,template_key:'finance'},from:'2026-12-08',to:'2026-12-08',current:{metrics:[]},previous:{metrics:[]},series:[],manual:{rows:[]},components:[],warnings:[]};
  const f=fixture({permissions:['periodic_reports.view'],rpcData:response});assert.deepEqual(plain(await f.service.dataSummary({departmentId:DEPT,from:response.from,to:response.to})),response);assert.deepEqual(f.calls,[{name:'report_data_summary',params:{payload:{department_id:DEPT,from:response.from,to:response.to,period_kind:'weekly'}}}]);assert.equal(f.functions.length,0);
  const foreign=fixture({rpcData:{...response,department:{id:OTHER,template_key:'finance'}}});await assert.rejects(()=>foreign.service.dataSummary({departmentId:DEPT,from:response.from,to:response.to}));
  await assert.rejects(()=>f.service.dataSummary({departmentId:DEPT,from:'2000-01-01',to:'2026-12-08'}));assert.equal(f.calls.length,1);
});
test('raw legacy report role grants never substitute for scoped periodic-report capabilities',async()=>{
  const f=fixture({permissions:['reports.view','reports.edit','reports.manage']});assert.equal(f.service.can('reports.view'),false);assert.equal(f.service.can('reports.manage'),false);await assert.rejects(()=>f.service.context());await assert.rejects(()=>f.service.save(f.row,f.context));assert.deepEqual(f.calls,[]);
});
test('scoped delegation requires auth-safe server context and propagates a server overgrant denial safely',async()=>{
  const context={departments:[{id:DEPT,template_key:'marketing',active:true}],assignments:[],employees:[{id:OTHER,report_access_ceiling:levels({marketing:'view'})}],capabilities:{can_delegate:true},delegation:{level:2,global:false}},input={user_id:OTHER,...levels({marketing:'view'}),expected:levels()};
  const manager=fixture({permissions:['periodic_reports.view'],rpcReply:name=>name==='report_context'?{data:plain(context)}:undefined});
  await assert.rejects(()=>manager.service.setAccess(input),error=>error.code==='42501');assert.equal(manager.calls.length,0);assert.equal(manager.service.contextValue,undefined);
  assert.deepEqual(plain(await manager.service.context()),context);assert.deepEqual(plain(manager.service.contextValue),context);await manager.service.setAccess(input);assert.equal(manager.service.can('reports.manage'),false);assert.deepEqual(manager.calls.at(-1),{name:'report_set_department_access',params:{payload:{user_id:OTHER,access:levels({marketing:'view'}),expected:levels()}}});
  manager.window.nexerpAuth={...manager.auth};await assert.rejects(()=>manager.service.setAccess(input),error=>error.code==='42501');assert.equal(manager.calls.length,2);
  const stale=fixture({permissions:['periodic_reports.view'],rpcReply:name=>{if(name==='report_context'){stale.window.nexerpAuth={...stale.auth};return{data:plain(context)};}}});await assert.rejects(()=>stale.service.context(),error=>error.code==='42501');assert.equal(stale.service.contextValue,undefined);assert.equal(stale.calls.length,1);
  const denied=fixture({permissions:['periodic_reports.view'],rpcReply:name=>name==='report_context'?{data:plain(context)}:{error:{code:'42501',message:'private overgrant SQL details'}}});await denied.service.context();await assert.rejects(()=>denied.service.setAccess({...input,marketing:'edit'}),error=>error.code==='42501'&&/эрх/u.test(error.message)&&!/private|SQL/u.test(error.message));assert.equal(denied.calls.at(-1).params.payload.access.marketing,'edit');
});
test('access conflicts preserve caller baselines and reject mismatched server responses',async()=>{
  const f=fixture({permissions:['periodic_reports.manage'],rpcError:{code:'40001',message:'private SQL detail'}}),expected=levels({marketing:'view'});
  await assert.rejects(()=>f.service.setAccess({user_id:OTHER,...levels({management:'edit',marketing:'view'}),expected}),error=>error.code==='40001'&&/эрх/u.test(error.message)&&!/private/u.test(error.message));assert.deepEqual(expected,levels({marketing:'view'}));
  const mismatch=fixture({permissions:['periodic_reports.manage'],rpcData:{user_id:USER,access:{management:'edit',marketing:'edit'}}});await assert.rejects(()=>mismatch.service.setAccess({user_id:OTHER,management:'edit',marketing:'view',expected}));
});
test('no report query may omit a selected department, and legacy/inactive departments cannot edit',async()=>{
  const f=fixture();await assert.rejects(()=>f.service.list());assert.equal(f.queries.length,0);
  assert.equal(f.service.canEdit(f.row,{...f.context,departments:[{id:DEPT,template_key:'purchasing',active:true}]}),false);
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
