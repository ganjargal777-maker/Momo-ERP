import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const actor='11111111-1111-4111-8111-111111111111',org='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(handler=async()=>({data:[]})) {
  let uuidSequence=0;const calls=[],window={crypto:{randomUUID:()=> 'aaaaaaaa-aaaa-4aaa-8aaa-'+String(++uuidSequence).padStart(12,'0')}};
  const auth={employeeAccess:true,profile:{id:actor,organizationId:org},client:{async rpc(name,args){calls.push({name,args});return handler(name,args);}}};
  window.nexerpAuth=auth;
  for(const name of ['model','service'])runInNewContext(readFileSync(new URL(`../dist/employee-social-${name}.js`,import.meta.url),'utf8'),{window});
  return {window,auth,calls,model:window.MomoEmployeeSocialModel,service:new window.MomoEmployeeSocialService(auth)};
}
test('employee Social uses only bounded RPCs and validates mutations before transport',async()=>{
  const f=fixture();await f.service.list('post');
  await f.service.save('task',{title:'Synthetic self task',due_date:'',assignee_id:actor});
  assert.deepEqual(plain(f.calls),[{name:'employee_social_list',args:{kind:'post'}},{name:'employee_workplace_task_save',args:{request_id:f.calls[1].args.request_id,payload:{title:'Synthetic self task',due_date:null,assignee_id:actor}}}]);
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

test('task save retries the same operation key and never falls back to the legacy creator',async()=>{let count=0;const f=fixture(async()=>++count===1?{error:{code:'PGRST202',message:'missing'}}:{data:{id:'synthetic-task'}}),payload={title:'Synthetic retry-safe task',assignee_id:actor};await assert.rejects(()=>f.service.save('task',payload),e=>e.code==='PGRST202');await f.service.save('task',payload);assert.equal(f.calls[0].args.request_id,f.calls[1].args.request_id);assert.ok(f.calls.every(c=>c.name==='employee_workplace_task_save'));await f.service.save('task',payload);assert.notEqual(f.calls[2].args.request_id,f.calls[1].args.request_id);});
test('explicit current-form task request key is preserved; other Social writes keep their existing RPC',async()=>{const f=fixture(async()=>({data:{id:'synthetic'}})),requestId='aaaaaaaa-aaaa-4aaa-8aaa-000000000999';await f.service.save('task',{title:'Synthetic task'},{requestId});assert.equal(f.calls[0].args.request_id,requestId);await f.service.save('post',{title:'Synthetic post',body:'Preserved'});assert.equal(f.calls[1].name,'employee_social_save');assert.equal(f.calls[1].args.kind,'post');});
