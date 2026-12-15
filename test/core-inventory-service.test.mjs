import test from'node:test';import assert from'node:assert/strict';import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';
const source=readFileSync(new URL('../dist/core-inventory-service.js',import.meta.url),'utf8'),a='11111111-1111-4111-8111-111111111111',org='22222222-2222-4222-8222-222222222222',w='33333333-3333-4333-8333-333333333333',x='44444444-4444-4444-8444-444444444444',p='55555555-5555-4555-8555-555555555555',r='66666666-6666-4666-8666-666666666666';
function fixture(handler=async()=>({ok:true})){const calls=[],auth={client:{},profile:{id:a,organizationId:org}},window={nexerpAuth:auth,MomoCoreService:class{async rpc(name,args){calls.push({name,args});return handler(name,args);}}};runInNewContext(source,{window});return{calls,auth,window,service:new window.MomoCoreInventoryService(auth)};}
test('inventory client validates movement/count/procurement fields and keeps exact request/version timestamps',async()=>{
 const f=fixture();await f.service.transfer({request_id:r,source_warehouse_id:w,destination_warehouse_id:x,product_id:p,quantity:'2',note:'Synthetic'});assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])),{name:'core_inventory_transfer',args:{payload:{request_id:r,source_warehouse_id:w,destination_warehouse_id:x,product_id:p,quantity:2,note:'Synthetic'}}});
 const stamp='2026-12-15T01:02:03.123456+00:00';await f.service.stocktake({request_id:r,warehouse_id:w,product_id:p,counted_quantity:0,expected_updated_at:stamp});assert.equal(f.calls[1].args.payload.expected_updated_at,stamp);
 await f.service.createProcurement({request_id:r,warehouse_id:w,supplier_name:'Synthetic',items:[{product_id:p,quantity:3,unit_cost:''}]});assert.equal(f.calls[2].args.payload.items[0].unit_cost,null);
 assert.throws(()=>f.service.transfer({request_id:r,source_warehouse_id:w,destination_warehouse_id:w,product_id:p,quantity:1}));assert.throws(()=>f.service.transfer({request_id:r,source_warehouse_id:w,destination_warehouse_id:x,product_id:p,quantity:-1}));assert.throws(()=>f.service.createProcurement({request_id:r,warehouse_id:w,supplier_name:'Synthetic',items:[{product_id:p,quantity:3,unit_cost:1.555}]}));assert.equal(f.calls.length,3);
});
test('read responses are bounded and stale actor/client identity cannot publish results',async()=>{
 const f=fixture(async()=>({balances:[],balance_count:0,procurements:[],cost_visible:false}));await f.service.state();assert.equal(f.calls[0].name,'core_inventory_state');
 const g=fixture(async()=>({balances:[],balance_count:0,procurements:Array(101).fill({}),cost_visible:false}));await assert.rejects(g.service.state());
 let release;const gate=new Promise(resolve=>release=resolve),h=fixture(()=>gate),pending=h.service.state();h.window.nexerpAuth={...h.auth};release({balances:[],balance_count:0,procurements:[],cost_visible:false});await assert.rejects(pending,e=>e.code==='42501');
});

