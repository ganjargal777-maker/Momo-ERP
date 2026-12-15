import test from 'node:test';
import assert from 'node:assert/strict';
import {outboundKey, prepareOutboundRecord, dispatchOutcome, mayRetryCreate, assertAutomationReady} from '../server/sis-policy.mjs';

const organization_id = '10000000-0000-4000-8000-000000000001';
const id = '20000000-0000-4000-8000-000000000001';
const cutoff = '2026-12-15T13:10:00.000Z';
const sample = () => ({organization_id,id,kind:'order',created_at:'2026-12-15T12:00:00Z',ready_at:cutoff,ready_for_sis:true,status:'confirmed',customer_name:'Synthetic Customer',phone:'00000000',address:'Synthetic address',employee_id:'synthetic-employee',employee_name:'Synthetic Employee',facebook_page_id:null,sales_channel:'synthetic',notes:'Synthetic fixture',items:[{code:'SYN-001',name:'Synthetic product',quantity:2,unit_price:100.25}],delivery_fee:50,total:250.50});

test('outbound identity is stable per tenant, kind and ERP ID; payload retains required fields', () => {
  const row = prepareOutboundRecord(sample(),cutoff);
  assert.equal(row.idempotency_key,outboundKey(organization_id,'order',id));
  assert.equal(row.payload.total,250.50);
  assert.equal(row.payload.employee_name,'Synthetic Employee');
  assert.equal(row.payload.facebook_page_id,null);
  const changed = sample(); changed.total=350.50; changed.delivery_fee=150;
  assert.equal(prepareOutboundRecord(changed,cutoff).idempotency_key,row.idempotency_key);
  assert.notEqual(prepareOutboundRecord(changed,cutoff).payload_sha256,row.payload_sha256);
  assert.notEqual(outboundKey('10000000-0000-4000-8000-000000000002','order',id),row.idempotency_key);
});
test('orders created or confirmed after cutoff wait; non-confirmed and nonready stay out', () => {
  for (const change of [{ready_at:'2026-12-15T13:10:00.001Z'},{created_at:'2026-12-15T13:10:00.001Z',ready_at:'2026-12-15T13:11:00Z'},{ready_for_sis:false},{status:'new'}]) assert.equal(prepareOutboundRecord({...sample(),...change},cutoff),null);
});
test('missing contact, source context or inconsistent financial totals are rejected before queueing', () => {
  for (const change of [{phone:''},{address:''},{employee_id:''},{sales_channel:''},{facebook_page_id:undefined},{total:1},{delivery_fee:-1},{items:[{code:'SYN-001',name:'Synthetic',quantity:0,unit_price:10}]}]) assert.throws(()=>prepareOutboundRecord({...sample(),...change},cutoff));
});
test('fractional money and impossible calendar dates are never silently normalized', () => {
  assert.throws(()=>prepareOutboundRecord({...sample(),total:250.500009},cutoff));
  assert.throws(()=>prepareOutboundRecord({...sample(),items:[{code:'SYN-001',name:'Synthetic',quantity:2,unit_price:100.250009}]},cutoff));
  assert.throws(()=>prepareOutboundRecord({...sample(),created_at:'2026-02-31T12:00:00Z'},cutoff));
  assert.equal(prepareOutboundRecord({...sample(),notes:''},cutoff).payload.notes,'');
});
test('ambiguous provider outcomes quarantine and cannot cause a duplicate create', () => {
  for (const result of [null,{outcome:'created'}, {outcome:'timeout'}, {outcome:'rejected'}]) {
    const state=dispatchOutcome(result);
    assert.equal(state.state,'needs_reconciliation');
    assert.equal(mayRetryCreate(state,{verified:true,durable_idempotency:true}),false);
  }
  assert.equal(dispatchOutcome({outcome:'created',sis_id:'SYN-SIS-001'}).state,'succeeded');
  const retry=dispatchOutcome({outcome:'rejected',guaranteed_not_created:true,retryable:true});
  assert.equal(mayRetryCreate(retry,{verified:true,durable_idempotency:true}),true);
  assert.equal(mayRetryCreate(retry,{verified:false,durable_idempotency:true}),false);
});
test('automatic reads and writes stay blocked until actual server/provider gates pass', () => {
  assert.throws(()=>assertAutomationReady({}));
  const read={official_contract_verified:true,server_scheduler_verified:true,credential_storage_verified:true};
  assert.doesNotThrow(()=>assertAutomationReady(read));
  assert.throws(()=>assertAutomationReady(read,{outbound:true}));
  assert.doesNotThrow(()=>assertAutomationReady({...read,single_record_verified:true,idempotency_verified:true,identity_reconciliation_verified:true},{outbound:true}));
});
