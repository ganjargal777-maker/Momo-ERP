import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const actor='11111111-1111-4111-8111-111111111111',org='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(handler=async()=>({data:[]})) {
  const calls=[],window={};
  const auth={employeeAccess:true,profile:{id:actor,organizationId:org},client:{async rpc(name,args){calls.push({name,args});return handler(name,args);}}};
  window.nexerpAuth=auth;
  for(const name of ['model','service'])runInNewContext(readFileSync(new URL(`../dist/employee-social-${name}.js`,import.meta.url),'utf8'),{window});
  return {window,auth,calls,model:window.MomoEmployeeSocialModel,service:new window.MomoEmployeeSocialService(auth)};
}
test('employee Social uses only bounded RPCs and validates mutations before transport',async()=>{
  const f=fixture();await f.service.list('post');
  await f.service.save('task',{title:'Synthetic self task',due_date:'',assignee_id:actor});
  assert.deepEqual(plain(f.calls),[{name:'employee_social_list',args:{kind:'post'}},{name:'employee_social_save',args:{kind:'task',payload:{title:'Synthetic self task',due_date:null,assignee_id:actor}}}]);
  await assert.rejects(f.service.list('__proto__'));
  await assert.rejects(f.service.save('post',{title:'x',body:'x',organization_id:org}));
  assert.equal(typeof f.service.assignRole,'undefined','Roles are managed only through unified Settings');
  assert.equal(f.calls.length,2);
});
test('payroll arithmetic is exact in cents and rejects invalid amounts or negative net',()=>{
  const {model}=fixture();assert.deepEqual(plain(model.calculatePayroll({base_amount:'0.10',additions:'0.20',deductions:'0.01'})),{base_amount:0.1,additions:0.2,deductions:0.01,net_amount:0.29});
  for(const value of ['NaN','1e5','-1','0.001','1000000000001'])assert.throws(()=>model.calculatePayroll({base_amount:value}));
  assert.throws(()=>model.calculatePayroll({base_amount:1,deductions:2}));
  assert.throws(()=>model.validate('event',{title:'x',starts_at:'2026-12-10T09:00',ends_at:'2026-12-10T10:00'}));
  assert.throws(()=>model.validate('leave',{starts_on:'2026-02-30',ends_on:'2026-03-01',reason:'Synthetic'}));
});
test('delayed response cannot reach a replaced session or tenant',async()=>{
  let release;const gate=new Promise(resolve=>release=resolve),f=fixture(()=>gate);
  const pending=f.service.list('payroll');f.window.nexerpAuth={...f.auth};release({data:[{synthetic:'private'}]});
  await assert.rejects(pending,e=>e.code==='42501');
  const next=fixture();next.auth.profile.organizationId=other;await assert.rejects(next.service.list('post'),e=>e.code==='42501');assert.equal(next.calls.length,0);
});
test('backend errors are safe and a different actor context fails closed',async()=>{
  const missing=fixture(async()=>({error:{code:'PGRST202',message:'provider secret'}}));await assert.rejects(missing.service.context(),e=>e.code==='PGRST202'&&!e.message.includes('secret'));
  const wrong=fixture(async()=>({data:{actor:{id:other},capabilities:[],members:[],roles:[]}}));await assert.rejects(wrong.service.context(),e=>e.code==='invalid_response');
});

test('task progress and Monday week contracts reject fabricated server fields and invalid values',()=>{
 const {model}=fixture();
 assert.deepEqual(plain(model.validate('task',{title:'Synthetic',progress_percent:'45'})),{title:'Synthetic',progress_percent:45});
 for(const progress_percent of[-1,101,1.5,null,'1e2','-1'])assert.throws(()=>model.validate('task',{title:'Synthetic',progress_percent}));
 assert.throws(()=>model.validate('task',{title:'Synthetic',completed_at:'2026-12-14T00:00:00Z'}));
 assert.deepEqual(plain(model.taskWeekRange('2026-12-14')),{week_start:'2026-12-14',week_end:'2026-12-20'});assert.throws(()=>model.taskWeekRange('2026-12-15'));
 assert.equal(model.taskProgress({status:'review'}),null);assert.equal(model.taskProgress({status:'done'}),100);
 assert.equal(model.taskState({status:'in_progress',due_date:'2026-12-13'},'2026-12-14'),'overdue');
 assert.equal(model.taskState({status:'done',due_date:'2026-12-13'},'2026-12-14'),'done');
});
test('weekly tasks use one authenticated RPC and bounded, validated server envelope',async()=>{
 const summary={total:0,done:0,in_progress:0,overdue:0,average_progress:null,known_progress:0,completed_in_period:0,unknown_completion_date:0,truncated:false};
 const response={week_start:'2026-12-14',week_end:'2026-12-20',scope_label:'Өөрийн ажил',previous:[],current:[],next:[],previous_summary:summary,summary,next_summary:summary};
 const f=fixture(async()=>({data:response}));assert.deepEqual(await f.service.taskWeek({week_start:'2026-12-14'}),response);
 assert.deepEqual(plain(f.calls),[{name:'employee_task_week',args:{week_start:'2026-12-14'}}]);
 await assert.rejects(()=>f.service.taskWeek({week_start:'2026-12-14',department:'SYNTHETIC other'}));await assert.rejects(()=>f.service.taskWeek({week_start:'2026-12-15'}));assert.equal(f.calls.length,1);
 const bad=fixture(async()=>({data:{...response,week_start:'2026-12-07'}}));await assert.rejects(()=>bad.service.taskWeek({week_start:'2026-12-14'}),e=>e.code==='invalid_response');
});
