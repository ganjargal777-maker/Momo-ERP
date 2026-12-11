import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const actor='11111111-1111-4111-8111-111111111111',org='22222222-2222-4222-8222-222222222222';
const other='33333333-3333-4333-8333-333333333333',session='44444444-4444-4444-8444-444444444444';
const request='55555555-5555-4555-8555-555555555555',stopRequest='66666666-6666-4666-8666-666666666666';
const now='2026-12-10T16:05:00.123456+00:00';
const open=()=>({id:session,user_id:actor,subject_name:'SYNTHETIC employee',subject_department:'SYNTHETIC department',started_at:'2026-12-10T15:55:00.123456+00:00',ended_at:null,status:'open',version:1,elapsed_seconds:600});
const closed=()=>({...open(),ended_at:now,status:'closed',version:2});
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(handler=async name=>({data:name==='employee_attendance_state'?{server_now:now,current_session:null}:name==='employee_attendance_list'?{server_now:now,items:[],next_cursor:null}:{server_now:now,session:name.endsWith('_in')?open():closed(),replayed:false,outcome:name.endsWith('_in')?'started':'stopped'}})) {
  const calls=[],window={};
  const auth={employeeAccess:true,profile:{id:actor,organizationId:org},client:{async rpc(name,args){calls.push({name,args});return handler(name,args);}}};
  window.nexerpAuth=auth;
  for(const name of ['model','service'])runInNewContext(readFileSync(new URL(`../dist/employee-social-${name}.js`,import.meta.url),'utf8'),{window});
  return {calls,window,auth,model:window.MomoEmployeeSocialModel,service:new window.MomoEmployeeSocialService(auth)};
}

test('clock transport sends only operation and specific checkout IDs; schedules stay separate',async()=>{
  const f=fixture();await f.service.attendanceState();await f.service.clockIn({request_id:request});
  await f.service.clockOut({request_id:stopRequest,session_id:session});
  await f.service.attendanceHistory({from_date:'2026-12-01',to_date:'2026-12-31'});
  assert.deepEqual(plain(f.calls),[
    {name:'employee_attendance_state',args:{}},
    {name:'employee_attendance_clock_in',args:{request_id:request}},
    {name:'employee_attendance_clock_out',args:{request_id:stopRequest,session_id:session}},
    {name:'employee_attendance_list',args:{from_date:'2026-12-01',to_date:'2026-12-31',cursor:null,page_size:25}},
  ]);
  await assert.rejects(f.service.save('attendance',{user_id:actor}));assert.equal(f.calls.length,4);
});

test('actor IDs, client timestamps, missing checkout targets and unbounded history never reach RPC',async()=>{
  const f=fixture();
  for(const payload of [{request_id:request,user_id:other},{request_id:request,started_at:now},{request_id:request,location:'SYNTHETIC'},{}])await assert.rejects(f.service.clockIn(payload));
  await assert.rejects(f.service.clockOut({request_id:request}));
  for(const options of [
    {from_date:'2026-12-01',to_date:'2027-01-01'},
    {from_date:'2026-12-11',to_date:'2026-12-10'},
    {from_date:'2026-02-30',to_date:'2026-03-01'},
    {from_date:'2026-12-01',to_date:'2026-12-31',page_size:201},
    {from_date:'2026-12-01',to_date:'2026-12-31',page_size:'25'},
    {from_date:'2026-12-01',to_date:'2026-12-31',user_id:other},
    {from_date:'2026-12-01',to_date:'2026-12-31',cursor:{started_at:now,id:session,user_id:other}},
  ])await assert.rejects(f.service.attendanceHistory(options));
  assert.equal(f.calls.length,0);
});

test('pagination preserves exact PostgreSQL microseconds and canonical overnight session timestamps',async()=>{
  const cursor={started_at:'2026-12-10T23:55:00.123456+08:00',id:session};
  const f=fixture(async()=>({data:{server_now:now,items:[{...closed(),user_id:other}],next_cursor:cursor}}));
  const result=await f.service.attendanceHistory({from_date:'2026-12-01',to_date:'2026-12-31',cursor,page_size:1});
  assert.equal(f.calls[0].args.cursor.started_at,cursor.started_at);
  assert.equal(result.next_cursor.started_at,cursor.started_at);
  assert.equal(result.items[0].started_at,'2026-12-10T15:55:00.123456+00:00');
  assert.equal(result.items[0].ended_at,now);assert.equal(result.items[0].elapsed_seconds,600);
});

test('malformed or foreign own-state responses cannot be rendered as successful clock operations',async()=>{
  for(const data of [{server_now:now,current_session:{...open(),user_id:other}},
    {server_now:now,current_session:closed()}, {current_session:null},
    {server_now:'2026-02-30T09:00:00Z',current_session:null}]){
    const f=fixture(async()=>({data}));await assert.rejects(f.service.attendanceState(),error=>error.code==='invalid_response');
  }
  for(const data of [{server_now:now,session:open(),replayed:'false',outcome:'started'},
    {server_now:now,session:{...open(),elapsed_seconds:-1},replayed:false,outcome:'started'},
    {server_now:now,session:open(),replayed:false,outcome:'stopped'}]){
    const f=fixture(async()=>({data}));await assert.rejects(f.service.clockIn({request_id:request}),error=>error.code==='invalid_response');
  }
  const f=fixture(async()=>({data:{server_now:now,items:[open(),closed()],next_cursor:null}}));
  await assert.rejects(f.service.attendanceHistory({from_date:'2026-12-01',to_date:'2026-12-31',page_size:1}),error=>error.code==='invalid_response');
});

test('an old operation receipt may refer to a now-closed session without starting another shift',async()=>{
  const f=fixture(async()=>({data:{server_now:now,session:closed(),replayed:true,outcome:'started'}}));
  const result=await f.service.clockIn({request_id:request});assert.equal(result.replayed,true);assert.equal(result.session.status,'closed');
});

test('delayed clock results cannot cross auth or organization replacement and backend errors stay redacted',async()=>{
  let release;const waiting=new Promise(resolve=>release=resolve),f=fixture(()=>waiting);
  const pending=f.service.clockIn({request_id:request});f.window.nexerpAuth={...f.auth};
  release({data:{server_now:now,session:open(),replayed:false,outcome:'started'}});
  await assert.rejects(pending,error=>error.code==='42501');
  let releaseStop;const stopWaiting=new Promise(resolve=>releaseStop=resolve),g=fixture(()=>stopWaiting);
  const stopping=g.service.clockOut({session_id:session,request_id:stopRequest});g.auth.profile.organizationId=other;
  releaseStop({data:{server_now:now,session:closed(),replayed:false,outcome:'stopped'}});await assert.rejects(stopping,error=>error.code==='42501');
  const inactive=fixture();inactive.auth.employeeAccess=false;await assert.rejects(inactive.service.attendanceState(),error=>error.code==='42501');assert.equal(inactive.calls.length,0);
  const missing=fixture(async()=>({error:{code:'PGRST202',message:'SYNTHETIC_PRIVATE_PROVIDER_DETAIL'}}));
  await assert.rejects(missing.service.attendanceState(),error=>error.code==='PGRST202'&&!error.message.includes('PRIVATE_PROVIDER'));
});
