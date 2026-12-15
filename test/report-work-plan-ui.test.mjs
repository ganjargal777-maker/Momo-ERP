import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const plain=value=>JSON.parse(JSON.stringify(value)),flush=async()=>{await new Promise(done=>setImmediate(done));await new Promise(done=>setImmediate(done));};
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
function fixture({taskRead=true,taskReply}={}){
 const rootEvents=new Map(),windowEvents=new Map(),elements=new Map(),calls=[],saves=[];let html='',panelHTML='',renders=0;
 const panel={set outerHTML(value){panelHTML=value;},get outerHTML(){return panelHTML;}};
 const element=()=>({dataset:{},value:'',disabled:false,innerHTML:'',textContent:'',focus(){}});
 const root=element();Object.defineProperty(root,'innerHTML',{get:()=>html,set:value=>{html=value;panelHTML='';renders++;}});
 root.querySelector=selector=>{if(selector==='#report-work-plan')return html.includes('id="report-work-plan"')?panel:null;if(!elements.has(selector))elements.set(selector,element());return elements.get(selector);};
 root.querySelectorAll=()=>[];root.addEventListener=(name,fn)=>rootEvents.set(name,fn);root.contains=()=>true;root.replaceChildren=()=>{html='';};
 const auth={profile:{id:'synthetic-actor',organizationId:'synthetic-org'},can:code=>['periodic_reports.view','periodic_reports.edit',...(taskRead?['social.tasks.read']:[])].includes(code)};
 const window={nexerpAuth:auth,addEventListener:(name,fn)=>windowEvents.set(name,fn),removeEventListener(){},setInterval:()=>1,clearInterval(){}};
 const document={visibilityState:'visible',querySelector:selector=>selector==='#periodic-report-root'?root:null,addEventListener(){}};
 const sandbox={window,document,Intl,Date,TextEncoder,AbortController,crypto:{randomUUID:()=> 'synthetic-id'}};
 runInNewContext(readFileSync(new URL('../dist/report-model.js',import.meta.url),'utf8'),sandbox);
 const period=plain(window.MomoReportModel.period('weekly','2026-12-14')),row={id:'synthetic-report',department_id:'synthetic-department',title:'SYNTHETIC report',version:2,...period,data:{metrics:[],summary:'SYNTHETIC preserved report narrative',completed:'',issues:'',next_plan:'',actions:[]}};
 window.MomoReportService=class{constructor(){this.actorId=auth.profile.id;}can(){return false;}canEdit(){return true;}async context(){return{departments:[{id:row.department_id,template_key:'marketing',name:'SYNTHETIC marketing'}],assignments:[{department_id:row.department_id,user_id:auth.profile.id,can_edit:true}],employees:[],capabilities:{can_delegate:false}};}async rollover(){return{};}async list(){return{rows:[plain(row)],total:1};}async previousWeek(){return null;}async save(value){saves.push(plain(value));return{...plain(value),version:3};}};
 window.MomoEmployeeSocialService=class{constructor(actual){assert.equal(actual,auth);}async taskWeek(args){calls.push(plain(args));return taskReply?taskReply(args,calls.length):workData();}};
 runInNewContext(readFileSync(new URL('../dist/report-ui.js',import.meta.url),'utf8').replace('active=s;','active=s;global.__reportWorkPlanState=s;'),sandbox);
 const click=dataset=>{const button={dataset,disabled:false,closest:()=>button};rootEvents.get('click')({target:button});};
 return{window,auth,row,calls,saves,ready:()=>windowEvents.get('momo:core-ready')(),click,markup:()=>panelHTML||html,html:()=>html,renders:()=>renders,input:value=>rootEvents.get('input')({target:{dataset:{reportData:'summary'},value,hasAttribute:name=>name==='data-report-data'}})};
}
function workData(title='SYNTHETIC authorized task'){return{week_start:'2026-12-14',week_end:'2026-12-20',scope_label:'SYNTHETIC own team',summary:{total:201,done:0,in_progress:1,overdue:0,average_progress:40,known_progress:1,truncated:true,completed_in_period:0,unknown_completion_date:0},previous:[],current:[{id:'synthetic-task',title,assignee_label:'SYNTHETIC employee',department:'SYNTHETIC department',due_date:'2026-12-20',status:'in_progress',progress_percent:40}],next:[]};}
test('weekly report shows scoped work without overwriting a dirty report or taking control of task mutations',async()=>{
 const later=deferred(),f=fixture({taskReply:(_,n)=>n===1?workData('SYNTHETIC <img src=x onerror=alert(1)>'):later.promise});f.ready();await flush();
 assert.deepEqual(f.calls,[{week_start:'2026-12-14'}]);assert.match(f.markup(),/SYNTHETIC own team/);assert.match(f.markup(),/40 %/);assert.match(f.markup(),/Харуулж буй: 1 \/ 201/);assert.match(f.markup(),/1 ажлын бүртгэсэн хувь/);assert.match(f.markup(),/Энэ долоо хоногт дууссан: 0/);assert.match(f.markup(),/Хийгдэж байгаа/);assert.match(f.markup(),/&lt;img/);assert.ok(!f.markup().includes('<img src=x'));
 assert.match(f.markup(),/Өмнөх долоо хоногийн ажлууд · одоогийн төлөв/);assert.match(f.markup(),/Дараагийн долоо хоногийн төлөвлөгөө/);
 f.input('SYNTHETIC unsaved narrative');const state=f.window.__reportWorkPlanState,beforeRenders=f.renders();assert.equal(state.dirty,true);
 f.click({reportWorkPlanRefresh:''});later.resolve(workData('SYNTHETIC refreshed task'));await flush();
 assert.match(f.markup(),/SYNTHETIC refreshed task/);assert.equal(state.editor.data.summary,'SYNTHETIC unsaved narrative');assert.equal(state.dirty,true);assert.equal(f.renders(),beforeRenders);assert.deepEqual(f.saves,[]);
});
test('missing task permission or failed scoped task read never prevents reports and stale identities cannot repaint',async()=>{
 const denied=fixture({taskRead:false});denied.ready();await flush();assert.deepEqual(denied.calls,[]);assert.ok(!denied.html().includes('id="report-work-plan"'));assert.match(denied.html(),/report-editor/);
 const failed=fixture({taskReply:()=>{throw Object.assign(Error('private internal detail'),{code:'42501'});}});failed.ready();await flush();assert.match(failed.markup(),/эрх өөрчлөгдсөн/);assert.ok(!failed.markup().includes('private internal detail'));assert.match(failed.html(),/report-editor/);
 const pending=deferred(),stale=fixture({taskReply:()=>pending.promise});stale.ready();await flush();const before=stale.markup();stale.window.nexerpAuth={...stale.auth};pending.resolve(workData('SYNTHETIC stale secret'));await flush();assert.equal(stale.markup(),before);assert.ok(!stale.markup().includes('SYNTHETIC stale secret'));
});
