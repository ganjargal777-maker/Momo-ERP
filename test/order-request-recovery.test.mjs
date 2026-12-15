import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {runInNewContext} from 'node:vm';
const window={};runInNewContext(readFileSync(new URL('../dist/order-request-recovery.js',import.meta.url),'utf8'),{window,TextEncoder,Uint8Array});
const Recovery=window.MomoOrderRequestRecovery;
const actor='11111111-1111-4111-8111-111111111111',org='22222222-2222-4222-8222-222222222222',order='33333333-3333-4333-8333-333333333333';
const payload={customer_name:'Synthetic customer',phone:'99112233',delivery_address:'Synthetic test address',warehouse_id:'44444444-4444-4444-8444-444444444444',items:[{product_id:'55555555-5555-4555-8555-555555555555',quantity:1}],collect_amount:12000,note:'synthetic-private-note'};
function store(){const data=new Map();return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};}
function locks(){const tails=new Map();return {request(key,_options,work){const next=(tails.get(key)??Promise.resolve()).catch(()=>{}).then(work);tails.set(key,next);return next;}};}
function make(storage=store(),mutex=locks(),extras={}){return new Recovery({actorId:actor,organizationId:org,isCurrent:()=>true,storage,crypto:webcrypto,locks:mutex,...extras});}
// Inputs originate in this test realm; JSON data is reconstructed in the helper
// realm by its Object.fromEntries boundary, as with a normal browser RPC payload.
test('unknown order outcome survives a new browser instance and reuses its exact server idempotency key without PII storage',async()=>{
 const storage=store(),mutex=locks(),first=make(storage,mutex);let sent;
 await assert.rejects(first.run(payload,async p=>{sent=p;throw new Error('network outcome unknown');}),/network outcome/);
 const serialized=[...storage.data.values()].join('');
 for(const secret of [payload.customer_name,payload.phone,payload.delivery_address,payload.note,'access_token','Authorization'])assert.ok(!serialized.includes(secret));
 const second=make(storage,mutex);assert.equal(second.pending().requestId,sent.request_id);
 let replay;const result=await second.run(payload,async p=>{replay=p;return {id:order};});
 assert.equal(replay.request_id,sent.request_id);assert.deepEqual(JSON.parse(JSON.stringify(replay)),JSON.parse(JSON.stringify(sent)));
 assert.equal(result.recovered,true);assert.equal(result.result.id,order);assert.equal(second.pending(),null);
});
test('changed order data cannot rotate or discard an unknown key',async()=>{
 const storage=store(),first=make(storage);await assert.rejects(first.run(payload,async()=>{throw new Error('unknown');}));
 const before=[...storage.data.values()][0];let calls=0;
 await assert.rejects(make(storage).run({...payload,collect_amount:13000},async()=>{calls++;return {id:order};}),e=>e.code==='order_recovery_pending');
 assert.equal(calls,0);assert.equal([...storage.data.values()][0],before);
});
test('a recovered request keeps its key when current authorization or validation fails',async()=>{
 for(const code of ['42501','23514','23505']){
  const storage=store();await assert.rejects(make(storage).run(payload,async()=>{throw new Error('unknown');}));
  const before=make(storage).pending();await assert.rejects(make(storage).run(payload,async()=>{throw Object.assign(new Error('denied'),{code});}));
  assert.deepEqual(make(storage).pending(),before);
 }
});
test('a proven first atomic validation rollback releases only its own unused key for correction',async()=>{
 const storage=store(),recovery=make(storage);await assert.rejects(recovery.run(payload,async()=>{throw Object.assign(new Error('invalid'),{code:'22023'});}));
 assert.equal(recovery.pending(),null);const result=await recovery.run({...payload,collect_amount:11000},async()=>({id:order}));assert.equal(result.recovered,false);
});
test('scope changes and corrupt or unavailable storage never trigger an order send',async()=>{
 let current=true,calls=0;const storage=store(),recovery=make(storage,locks(),{isCurrent:()=>current});current=false;
 await assert.rejects(recovery.run(payload,async()=>{calls++;}),e=>e.code==='42501');
 const corrupt=make(storage);storage.data.set(corrupt.key,'{"unexpected":"not-a-record"}');
 await assert.rejects(corrupt.run(payload,async()=>{calls++;}),e=>e.code==='order_recovery_corrupt');
 await assert.rejects(make({getItem:()=>null,setItem:()=>{throw new Error('blocked');}}).run(payload,async()=>{calls++;}),e=>e.code==='order_recovery_storage');
 assert.equal(calls,0);
});
test('cross-tab exclusive lock serializes an unknown attempt and its same-key retry',async()=>{
 const storage=store(),mutex=locks(),one=make(storage,mutex),two=make(storage,mutex),ids=[];let release,started;
 const firstStarted=new Promise(resolve=>{started=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const a=one.run(payload,async p=>{ids.push(p.request_id);started();await gate;throw new Error('unknown');});
 const caught=assert.rejects(a,/unknown/);const b=two.run(payload,async p=>{ids.push(p.request_id);return {id:order};});
 await firstStarted;assert.equal(ids.length,1);release();await caught;await b;
 assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);assert.equal(one.pending(),null);
});
test('another actor or tenant cannot reuse the first actor pending request',async()=>{
 const storage=store();await assert.rejects(make(storage).run(payload,async()=>{throw new Error('unknown');}));
 const other=make(storage,locks(),{actorId:'66666666-6666-4666-8666-666666666666'});assert.equal(other.pending(),null);
 const otherTenant=make(storage,locks(),{organizationId:'77777777-7777-4777-8777-777777777777'});assert.equal(otherTenant.pending(),null);
 const result=await other.run(payload,async()=>({id:order}));assert.equal(result.recovered,false);assert.notEqual(make(storage).pending(),null);
});


test('actual core order service recovers the same normalized request after reload and blocks changed payload or stale auth',async()=>{
 const storage=store(),mutex=locks(),calls=[];let unknown=true;
 const client={async rpc(name,args){calls.push({name,args:JSON.parse(JSON.stringify(args))});if(unknown){unknown=false;throw new Error('synthetic unknown network outcome');}return {data:{id:order},error:null};}};
 const auth={client,profile:{id:actor,organizationId:org,status:'active'},can:code=>code==='orders.create'};
 function instance(){
  const browser={nexerpAuth:auth,localStorage:storage,crypto:webcrypto,navigator:{locks:mutex}};
  const context={window:browser,TextEncoder,Uint8Array};
  runInNewContext(readFileSync(new URL('../dist/order-request-recovery.js',import.meta.url),'utf8'),context);
  runInNewContext(readFileSync(new URL('../dist/core-service.js',import.meta.url),'utf8'),context);
  return {browser,service:new browser.MomoCoreService(auth)};
 }
 const input={...payload,request_id:'88888888-8888-4888-8888-888888888888',customer_name:' Synthetic customer ',phone:'+976 9911-2233',delivery_address:' Synthetic test address ',items:payload.items.map(item=>({...item,quantity:'1'})),collect_amount:'12000',note:' synthetic-private-note '};
 await assert.rejects(instance().service.createOrder(input));
 assert.equal(calls.length,1);assert.equal(calls[0].name,'core_create_order');assert.equal(calls[0].args.payload.phone,'99112233');
 const reloaded=instance();
 await assert.rejects(reloaded.service.createOrder({...input,collect_amount:13000}),error=>error.code==='order_recovery_pending');
 assert.equal(calls.length,1);
 const result=await reloaded.service.createOrder({...input,request_id:'99999999-9999-4999-8999-999999999999',customer_name:'Synthetic customer',phone:'99112233',delivery_address:'Synthetic test address',items:payload.items,collect_amount:12000,note:'synthetic-private-note'});
 assert.equal(result.id,order);assert.equal(calls.length,2);assert.deepEqual(calls[0].args.payload,calls[1].args.payload);
 assert.notEqual(calls[0].args.payload.request_id,input.request_id);assert.equal(storage.data.size,0);
 reloaded.browser.nexerpAuth={...auth,profile:{...auth.profile,id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}};
 await assert.rejects(reloaded.service.createOrder(input),error=>error.code==='42501');assert.equal(calls.length,2);
});
