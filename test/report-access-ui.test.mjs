import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const ORG='10000000-0000-4000-8000-000000000001',OWNER='10000000-0000-4000-8000-000000000002',MANAGEMENT='10000000-0000-4000-8000-000000000003',MARKETING='10000000-0000-4000-8000-000000000004',EMPLOYEE='10000000-0000-4000-8000-000000000005',SECOND='10000000-0000-4000-8000-000000000006',REPORT='10000000-0000-4000-8000-000000000007';
const DEPARTMENTS={management:MANAGEMENT,marketing:MARKETING,online_sales:'10000000-0000-4000-8000-000000000008',retail:'10000000-0000-4000-8000-000000000009',finance:'10000000-0000-4000-8000-00000000000a',purchasing:'10000000-0000-4000-8000-00000000000b'};
const levels=value=>({management:'none',marketing:'none',online_sales:'none',retail:'none',finance:'none',purchasing:'none',...value});
const plain=value=>JSON.parse(JSON.stringify(value));
const defer=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const flush=async()=>{await new Promise(done=>setImmediate(done));await new Promise(done=>setImmediate(done));};
const scripts=['report-model.js','report-service.js','report-ui.js'].map(name=>readFileSync(new URL(`../dist/${name}`,import.meta.url),'utf8'));
class Element{
  constructor(){this.value='';this.disabled=false;this.textContent='';this.innerHTML='';this.focuses=0;this.dataset={};}
  focus(){this.focuses++;}
}
function fixture({permissions=['periodic_reports.view','periodic_reports.edit','periodic_reports.manage'],actor=OWNER,accessReply,contextReply,storedAI=false}={}){
  const calls=[],queries=[],root=new Element(),elements=new Map(),rootEvents=new Map(),windowEvents=new Map(),documentEvents=new Map();let rootHTML='',writes=0,panelHTML='',contextFailure=false;
  Object.defineProperty(root,'innerHTML',{get:()=>rootHTML,set:value=>{rootHTML=value;panelHTML='';writes++;}});
  const panel=new Element();Object.defineProperty(panel,'outerHTML',{get:()=>panelHTML,set:value=>{panelHTML=value;}});
  root.addEventListener=(name,handler)=>rootEvents.set(name,handler);root.contains=()=>true;root.replaceChildren=()=>{rootHTML='';writes++;};
  root.querySelector=selector=>{if(selector==='#report-management')return rootHTML.includes('id="report-management"')?panel:null;if(!elements.has(selector))elements.set(selector,new Element());return elements.get(selector);};
  const document={visibilityState:'visible',querySelector:selector=>selector==='#periodic-report-root'?root:null,addEventListener:(name,handler)=>documentEvents.set(name,handler)};
  const auth={profile:{id:actor,organizationId:ORG,firstName:'SYNTHETIC Owner',email:'owner@example.invalid'},can:code=>permissions.includes(code)};
  const window={nexerpAuth:auth,addEventListener:(name,handler)=>windowEvents.set(name,handler),removeEventListener:(name)=>windowEvents.delete(name),setInterval:()=>1,clearInterval(){}};
  const sandbox={window,document,AbortController,Intl,Date,TextEncoder,crypto:{randomUUID:()=>REPORT}};
  runInNewContext(scripts[0],sandbox);const M=window.MomoReportModel;
  const serverContext={departments:Object.entries(DEPARTMENTS).map(([template_key,id])=>({id,template_key,name:'SYNTHETIC '+template_key,active:true})),assignments:[{department_id:MANAGEMENT,user_id:EMPLOYEE,can_edit:false}],employees:[{id:OWNER,first_name:'SYNTHETIC Owner',email:'owner@example.invalid',status:'active'},{id:EMPLOYEE,first_name:'SYNTHETIC employee',email:'employee@example.invalid',status:'active'},{id:SECOND,first_name:'\"><img src=x onerror="syntheticXss=true">',email:'second@example.invalid',status:'active'}]};
  const rows=[{id:REPORT,department_id:MANAGEMENT,title:'SYNTHETIC existing report',version:2,...plain(M.period('weekly')),data:plain(M.template('management'))}];
  if(storedAI)Object.assign(rows[0],{ai_analysis:{summary:'SYNTHETIC previous AI summary',findings:[],risks:[],recommendations:[],missing_data:[]},ai_version:2});
  class Query{
    constructor(){this.filters=[];queries.push(this);}select(){return this;}eq(key,value){this.filters.push([key,value]);return this;}gte(){return this;}lt(){return this;}order(){return this;}range(){return this;}
    then(resolve,reject){const id=this.filters.find(([key])=>key==='department_id')?.[1],selected=rows.filter(row=>row.department_id===id);return Promise.resolve({data:plain(selected),count:selected.length}).then(resolve,reject);}
  }
  auth.client={from:()=>new Query(),functions:{invoke:async(name,parameters)=>{calls.push({name:'AI:'+name,parameters:plain(parameters??{})});return{error:{message:'SYNTHETIC unavailable AI'}};}},rpc:async(name,parameters)=>{
    calls.push({name,parameters:plain(parameters??{})});
    if(name==='report_context'){
      if(contextFailure)return{error:{code:'PGRST202',message:'private'}};
      const snapshot=plain(serverContext);if(contextReply){const result=await contextReply(snapshot);if(result)return result;}
      return{data:snapshot};
    }
    if(name==='report_rollover')return{data:{created:0,archived:0}};
    if(name==='report_save'){
      const payload=parameters.payload,index=rows.findIndex(row=>row.id===payload.id),previous=rows[index];
      const saved={...previous,...payload,id:previous.id,version:previous.version+1};delete saved.expected_version;rows[index]=plain(saved);
      return{data:plain(saved)};
    }
    if(name==='report_set_department_access'){
      if(accessReply){const result=await accessReply(parameters.payload);if(result)return result;}
      const p=parameters.payload;serverContext.assignments=serverContext.assignments.filter(row=>row.user_id!==p.user_id);
      for(const [type,id]of Object.entries(DEPARTMENTS))if(p.access[type]!=='none')serverContext.assignments.push({department_id:id,user_id:p.user_id,can_edit:p.access[type]==='edit'});
      return{data:{user_id:p.user_id,access:plain(p.access)}};
    }
    throw new Error('Unexpected synthetic RPC '+name);
  }};
  runInNewContext(scripts[1],sandbox);
  // Observe closure state only in this VM; no test hooks are shipped in the UI.
  runInNewContext(scripts[2].replace('active=s;','active=s;global.__reportFixtureState=s;'),sandbox);
  const click=dataset=>{const button={dataset,disabled:false,closest:()=>button};rootEvents.get('click')?.({target:button});};
  const change=(userId,type,value)=>rootEvents.get('change')?.({target:{dataset:{reportAccessType:type,user:userId},value,hasAttribute:name=>name==='data-report-access-type'}});
  const reportInput=value=>rootEvents.get('input')?.({target:{dataset:{reportData:'summary'},value,hasAttribute:name=>name==='data-report-data'}});
  return{window,auth,M,calls,queries,serverContext,root,ready:()=>windowEvents.get('momo:core-ready')?.(),state:()=>window.__reportFixtureState,html:()=>panelHTML||rootHTML,writes:()=>writes,click,change,reportInput,submit:()=>rootEvents.get('submit')?.({target:{id:'report-editor'},preventDefault(){}}),setContextFailure:value=>{contextFailure=value;},unload:event=>windowEvents.get('beforeunload')?.(event)};
}

test('report saving succeeds without AI requests and keeps prior AI as versioned read-only history',async()=>{
  const f=fixture({storedAI:true});f.ready();await flush();
  f.click({reportOpen:REPORT});await flush();assert.match(f.root.innerHTML,/SYNTHETIC previous AI summary/u);assert.ok(!f.root.innerHTML.includes('data-report-analysis'));
  f.reportInput('SYNTHETIC report saves while AI unavailable');f.click({reportAnalysis:''});f.submit();await flush();
  assert.equal(f.calls.filter(call=>call.name==='report_save').length,1);assert.equal(f.calls.filter(call=>call.name.startsWith('AI:')).length,0);
  assert.equal(f.state().editor.data.summary,'SYNTHETIC report saves while AI unavailable');assert.equal(f.state().editor.version,3);assert.equal(f.state().dirty,false);assert.equal(f.state().busy,false);assert.equal(f.state().error,'');assert.equal(f.state().notice,'Тайлан хадгалагдлаа.');
  assert.equal(f.state().editor.ai_analysis.summary,'SYNTHETIC previous AI summary');assert.equal(f.state().editor.ai_version,2);
  assert.match(f.root.innerHTML,/AI дүгнэлтийг дараа нэмнэ. Тоон тайлан хэвийн ажиллаж байна./u);assert.ok(!f.root.innerHTML.includes('SYNTHETIC previous AI summary'));assert.ok(!f.root.innerHTML.includes('data-report-analysis'));
});

test('legacy role grants do not initialize scoped reports and staff or unconfigured managers cannot grant access',async()=>{
  const raw=fixture({permissions:['reports.view','reports.edit','reports.manage']});raw.ready();await flush();assert.equal(raw.writes(),0);assert.deepEqual(raw.calls,[]);
  const staff=fixture({permissions:['periodic_reports.view'],actor:EMPLOYEE});staff.ready();await flush();assert.ok(!staff.html().includes('id="report-management"'));assert.ok(!staff.html().includes('data-report-access-save'));assert.equal(staff.queries.length,1);
  const unconfigured=fixture({permissions:['periodic_reports.view'],actor:EMPLOYEE,contextReply:value=>({data:{...value,employees:[],capabilities:{can_delegate:false},delegation:{level:2,global:false}}})});unconfigured.ready();await flush();
  assert.match(unconfigured.html(),/Тохиргоо → Эрх олгох хязгаар/u);assert.ok(!unconfigured.html().includes('data-report-access-save'));assert.ok(!unconfigured.html().includes('data-report-access-type'));
  unconfigured.change(SECOND,'marketing','view');unconfigured.click({reportAccessSave:SECOND});await flush();assert.equal(unconfigured.calls.some(call=>call.name==='report_set_department_access'),false);
});
test('owner access matrix opens directly, escapes staff names, and keeps owner controls static',async()=>{
  const f=fixture();f.ready();await flush();const html=f.html();assert.match(html,/Тайлангийн эрх/u);assert.ok(!html.includes('<details'));assert.ok(!html.includes('<img'));assert.match(html,/&lt;img/u);assert.match(html,/Таны эрх · өөрчлөх боломжгүй/u);assert.ok(!html.includes(`data-user="${OWNER}"`));assert.ok(!html.includes('report-assignment-form'));assert.ok(!html.includes('data-report-create-preset'));
  assert.equal(f.state().access.get(EMPLOYEE).draft.management,'view');assert.equal(f.state().access.get(EMPLOYEE).draft.marketing,'none');
});
test('configured manager grants only a returned subordinate within a department view ceiling',async()=>{
  const f=fixture({permissions:['periodic_reports.view'],actor:SECOND,contextReply:value=>({data:{...value,
    assignments:[{department_id:MARKETING,user_id:SECOND,can_edit:false}],
    employees:[{id:EMPLOYEE,first_name:'SYNTHETIC team member',status:'active',report_access_ceiling:levels({marketing:'view'})}],
    capabilities:{can_view:true,can_edit:false,can_manage:false,can_delegate:true},delegation:{level:2,global:false}}})});
  f.ready();await flush();const html=f.html();assert.match(html,/Хариуцсан алба \/ багийн хүрээ/u);assert.ok(html.includes(`data-report-access-user="${EMPLOYEE}"`));assert.ok(!html.includes(`data-report-access-user="${OWNER}"`));assert.ok(!html.includes(`data-report-access-user="${SECOND}"`));assert.equal(f.state().access.size,1);
  const select=type=>html.match(new RegExp(`<select[^>]+id="report-access-${EMPLOYEE}-${type}"[^>]*>[\\s\\S]*?<\\/select>`))?.[0];
  assert.ok(select('marketing'));assert.ok(!select('marketing').includes(' disabled'));assert.ok(select('marketing').includes('value="view"'));assert.ok(!select('marketing').includes('value="edit"'));assert.match(select('finance'),/ disabled/u);assert.ok(!select('finance').includes('value="view"'));
  f.change(EMPLOYEE,'marketing','edit');f.change(EMPLOYEE,'finance','view');f.change(OWNER,'marketing','view');assert.deepEqual(plain(f.state().access.get(EMPLOYEE).draft),levels());
  f.change(EMPLOYEE,'marketing','view');f.click({reportAccessSave:EMPLOYEE});await flush();const request=f.calls.find(call=>call.name==='report_set_department_access');assert.deepEqual(request.parameters.payload,{user_id:EMPLOYEE,access:levels({marketing:'view'}),expected:levels()});assert.match(f.html(),/Хадгалагдсан/u);assert.equal(f.auth.can('periodic_reports.manage'),false);assert.equal(f.calls.some(call=>call.name==='report_save'),false);
});
test('access save leaves a dirty report editor and its DOM intact, including edits during a pending save',async()=>{
  const pending=defer(),f=fixture({accessReply:()=>pending.promise});f.ready();await flush();f.reportInput('SYNTHETIC unsaved report');const writes=f.writes(),editor=f.state().editor;
  f.change(EMPLOYEE,'marketing','edit');f.click({reportAccessSave:EMPLOYEE});await flush();assert.equal(f.state().access.get(EMPLOYEE).pending,true);f.reportInput('SYNTHETIC typed while access save pending');
  pending.resolve({data:{user_id:EMPLOYEE,access:levels({management:'view',marketing:'edit'})}});await flush();
  assert.equal(f.writes(),writes);assert.equal(f.state().editor,editor);assert.equal(editor.data.summary,'SYNTHETIC typed while access save pending');assert.equal(f.state().dirty,true);assert.equal(f.state().access.get(EMPLOYEE).pending,false);assert.match(f.html(),/Хадгалагдсан/u);
  const mutation=f.calls.find(call=>call.name==='report_set_department_access');assert.deepEqual(mutation.parameters.payload,{user_id:EMPLOYEE,access:levels({management:'view',marketing:'edit'}),expected:levels({management:'view',marketing:'none'})});assert.equal(f.calls.some(call=>call.name==='report_save'),false);
});
test('stale access saves preserve drafts and rebase explicitly without losing another employee or report draft',async()=>{
  let conflict=true;const f=fixture({accessReply:()=>conflict?{error:{code:'40001',message:'private SQL'}}:undefined});f.ready();await flush();f.reportInput('SYNTHETIC keep report');f.change(EMPLOYEE,'marketing','edit');f.change(SECOND,'management','view');f.click({reportAccessSave:EMPLOYEE});await flush();
  const entry=f.state().access.get(EMPLOYEE);assert.equal(entry.conflict,true);assert.equal(entry.draft.marketing,'edit');assert.equal(entry.expected.marketing,'none');assert.ok(!f.html().includes('private SQL'));assert.match(f.html(),/Одоогийн эрхийг унших/u);
  f.serverContext.assignments=f.serverContext.assignments.filter(row=>row.user_id!==EMPLOYEE);f.serverContext.assignments.push({department_id:MARKETING,user_id:EMPLOYEE,can_edit:false});const writes=f.writes();f.click({reportAccessReload:EMPLOYEE});await flush();
  assert.deepEqual(plain(entry.expected),levels({management:'none',marketing:'view'}));assert.deepEqual(plain(entry.draft),levels({management:'view',marketing:'edit'}));assert.equal(entry.conflict,false);assert.equal(f.state().access.get(SECOND).draft.management,'view');assert.equal(f.state().editor.data.summary,'SYNTHETIC keep report');assert.equal(f.writes(),writes);
  conflict=false;f.click({reportAccessSave:EMPLOYEE});await flush();assert.deepEqual(f.calls.filter(call=>call.name==='report_set_department_access').at(-1).parameters.payload.expected,levels({management:'none',marketing:'view'}));
});

test('late employee reload merges only that row and cannot overwrite another completed employee save',async()=>{
  const reload=defer();let staleContext,contextCount=0;
  const f=fixture({accessReply:payload=>payload.user_id===EMPLOYEE?{error:{code:'40001'}}:undefined,
    contextReply:snapshot=>{if(++contextCount===2){staleContext=snapshot;return reload.promise;}}});
  f.ready();await flush();f.reportInput('SYNTHETIC report draft survives row reload');
  f.change(EMPLOYEE,'marketing','edit');f.click({reportAccessSave:EMPLOYEE});await flush();
  const first=f.state().access.get(EMPLOYEE);assert.equal(first.conflict,true);
  f.click({reportAccessReload:EMPLOYEE});await flush();assert.equal(first.pending,true);
  f.window.MomoReports.refresh();await flush();assert.equal(contextCount,2,'Global context cannot overlap a pending row reload');
  f.change(SECOND,'management','view');f.click({reportAccessSave:SECOND});await flush();
  const savedSecond=f.state().access.get(SECOND),editor=f.state().editor,writes=f.writes();
  assert.deepEqual(plain(savedSecond.expected),levels({management:'view',marketing:'none'}));assert.equal(savedSecond.message,'Хадгалагдсан');
  reload.resolve({data:staleContext});await flush();
  assert.equal(f.state().access.get(SECOND),savedSecond);assert.deepEqual(plain(savedSecond.expected),levels({management:'view',marketing:'none'}));
  assert.deepEqual(plain(savedSecond.draft),levels({management:'view',marketing:'none'}));assert.equal(savedSecond.message,'Хадгалагдсан');
  assert.equal(f.state().context.assignments.find(row=>row.user_id===SECOND&&row.department_id===MANAGEMENT)?.can_edit,false);
  assert.deepEqual(plain(first.expected),levels({management:'view',marketing:'none'}));assert.equal(first.draft.marketing,'edit');assert.equal(first.conflict,false);
  assert.equal(f.state().editor,editor);assert.equal(editor.data.summary,'SYNTHETIC report draft survives row reload');assert.equal(f.writes(),writes);
});

test('global refresh and type changes refuse pending access saves without losing a dirty report draft',async()=>{
  const pending=defer(),f=fixture({accessReply:()=>pending.promise});f.ready();await flush();
  f.reportInput('SYNTHETIC report draft kept while access saves');f.change(SECOND,'management','view');f.click({reportAccessSave:SECOND});await flush();
  const entry=f.state().access.get(SECOND),editor=f.state().editor,writes=f.writes(),contextCalls=f.calls.filter(call=>call.name==='report_context').length;
  assert.equal(entry.pending,true);f.window.MomoReports.refresh();f.click({reportType:'marketing'});f.click({reportRefresh:''});await flush();
  assert.equal(f.calls.filter(call=>call.name==='report_context').length,contextCalls);assert.equal(f.state().type,'management');assert.equal(f.state().loading,false);assert.equal(f.state().pending,null);
  assert.equal(f.state().editor,editor);assert.equal(editor.data.summary,'SYNTHETIC report draft kept while access saves');assert.equal(f.state().dirty,true);assert.equal(f.writes(),writes);
  assert.match(f.state().notice,/хүсэлт дууссаны дараа/u);
  pending.resolve();await flush();assert.deepEqual(plain(entry.expected),levels({management:'view',marketing:'none'}));assert.equal(entry.message,'Хадгалагдсан');
  assert.equal(f.state().context.assignments.find(row=>row.user_id===SECOND&&row.department_id===MANAGEMENT)?.can_edit,false);
  assert.equal(f.state().editor,editor);assert.equal(f.state().dirty,true);
});

test('an in-flight global context load blocks access edits, saves and row reloads until it completes',async()=>{
  const pending=defer();let contextCount=0,snapshot;
  const f=fixture({contextReply:value=>{if(++contextCount===2){snapshot=value;return pending.promise;}}});
  f.ready();await flush();f.change(SECOND,'management','view');f.window.MomoReports.refresh();await flush();assert.equal(f.state().loading,true);
  const entry=f.state().access.get(SECOND),requests=f.calls.length;f.change(SECOND,'marketing','edit');f.click({reportAccessSave:SECOND});f.click({reportAccessReload:EMPLOYEE});await flush();
  assert.equal(f.calls.length,requests);assert.deepEqual(plain(entry.draft),levels({management:'view',marketing:'none'}));assert.equal(entry.pending,false);
  pending.resolve({data:snapshot});await flush();assert.equal(f.state().loading,false);assert.deepEqual(plain(f.state().access.get(SECOND).draft),levels({management:'view',marketing:'none'}));
  f.click({reportAccessSave:SECOND});await flush();assert.deepEqual(plain(f.state().access.get(SECOND).expected),levels({management:'view',marketing:'none'}));
});

test('an already queued report transition waits for access saves before discarding or saving a report draft',async()=>{
  const pending=defer(),f=fixture({accessReply:()=>pending.promise});f.ready();await flush();
  f.reportInput('SYNTHETIC queued report draft');f.click({reportType:'marketing'});assert.equal(typeof f.state().pending,'function');
  const editor=f.state().editor;f.change(SECOND,'management','view');f.click({reportAccessSave:SECOND});await flush();
  f.click({reportDiscard:''});f.click({reportSavePending:''});await flush();
  assert.equal(f.state().editor,editor);assert.equal(editor.data.summary,'SYNTHETIC queued report draft');assert.equal(f.state().type,'management');assert.equal(f.state().dirty,true);
  assert.equal(typeof f.state().pending,'function');assert.equal(f.calls.some(call=>call.name==='report_save'),false);assert.equal(f.calls.filter(call=>call.name==='report_context').length,1);
  pending.resolve();await flush();f.click({reportCancel:''});assert.equal(f.state().pending,null);assert.equal(f.state().editor,editor);assert.equal(f.state().dirty,true);
});
test('type switches and refresh failures retain unsaved access rows; row cancel is local and unload warns',async()=>{
  const f=fixture();f.ready();await flush();f.change(EMPLOYEE,'marketing','edit');f.click({reportType:'marketing'});await flush();assert.equal(f.state().access.get(EMPLOYEE).draft.marketing,'edit');assert.equal(f.state().access.get(EMPLOYEE).expected.marketing,'none');
  f.setContextFailure(true);f.window.MomoReports.refresh();await flush();assert.equal(f.state().access.get(EMPLOYEE).draft.marketing,'edit');let warned=false;f.unload({preventDefault(){warned=true;}});assert.equal(warned,true);
  const requests=f.calls.length;f.click({reportAccessCancel:EMPLOYEE});assert.equal(f.state().access.get(EMPLOYEE).draft.marketing,'none');assert.equal(f.calls.length,requests);
});
