import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {buildSisImport,executePreparedSisImport,SIS_PROJECT,SIS_ORGANIZATION} from '../scripts/sis-catalog-import.mjs';
const headers=['#','Барааны нэр','Дотоод код','Ангилал','Тасаг','Үлд','Үнэ','Хямдрал үнэ','Бүтээгдэхүүний дугаар','Үүсэгсэн огноо','өртөг үнэ'];
const row=(code,stock=5,number='PN-'+code)=>[1,'SYNTHETIC '+code,code,'Synthetic category','Synthetic section',stock,100,null,number,'2026-01-01',null];
const hash='a'.repeat(64),capturedAt='2026-12-15T00:00:00.000Z';
const metadata={fileName:'synthetic.xlsx',fileSha256:hash,capturedAt};
test('canonical parser quarantines every duplicate and negative stock; no description/barcode/available stock invented',()=>{
 const result=buildSisImport([headers,row('GOOD'),row('DUP'),row('DUP'),row('NEG',-1)],metadata);
 assert.deepEqual(result.summary.counts,{total:4,accepted:1,rejected:3});
 assert.deepEqual(result.payload.rejections,[{row:3,codes:['duplicate_sku']},{row:4,codes:['duplicate_sku']},{row:5,codes:['invalid_stock']}]);
 const accepted=result.payload.rows[0];assert.equal(accepted.code,'GOOD');assert.equal(accepted.product_number,'PN-GOOD');assert.equal(accepted.total_stock,5);assert.equal(accepted.cost_price,null);
 for(const key of ['description','barcode','available_stock','warehouse_id'])assert.equal(Object.hasOwn(accepted,key),false);
 assert.equal(result.summary.warehouseStockWrites,0);assert.equal(result.summary.stockSemantics,'external_unreconciled');
 assert.throws(()=>buildSisImport([['unknown'],['x']],metadata),/invalid_sis_headers/);
});
test('prepared transport requires explicit verified evidence, exact live tenant Admin context, same immutable payload and safe response',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'momo-sis-synthetic-'));try{
  const built=buildSisImport([headers,row('ONE')],metadata),bytes=Buffer.from(JSON.stringify(built.payload));
  const manifest={sourceSha256:hash,payloadSha256:createHash('sha256').update(bytes).digest('hex'),counts:built.summary.counts};
  writeFileSync(join(directory,'approved-payload.private.json'),bytes);writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest));
  const approval={allowProductionImport:true,projectId:SIS_PROJECT,organizationId:SIS_ORGANIZATION,sourceSha256:hash,backupVerified:true,rollbackVerified:true,backupEvidenceSha256:'b'.repeat(64),rollbackEvidenceSha256:'c'.repeat(64)};
  const opts={directory,approval,accessToken:'synthetic-token',publishableKey:'synthetic-public-key'};let calls=0;
  await assert.rejects(()=>executePreparedSisImport({...opts,approval:{...approval,backupVerified:false},fetchFn:()=>{calls++;}}),/verified_import_approval/);assert.equal(calls,0);
  const context={organization_id:SIS_ORGANIZATION,actor_id:'11111111-1111-4111-8111-111111111111',can_import:true};
  const response=value=>({ok:true,text:async()=>JSON.stringify(value)});
  await assert.rejects(()=>executePreparedSisImport({...opts,fetchFn:async()=>{calls++;return response({...context,organization_id:'22222222-2222-4222-8222-222222222222'});}}),/scope_mismatch/);assert.equal(calls,1);
  const requests=[];const fetchFn=async(url,options)=>{requests.push({url,options});return response(requests.length===1?context:{run_id:'33333333-3333-4333-8333-333333333333',counts:{...manifest.counts,created:1,updated:0,identity_conflicts:0,warehouse_stock_writes:0},replayed:false});};
  const result=await executePreparedSisImport({...opts,fetchFn});assert.equal(result.counts.created,1);assert.equal(requests.length,2);
  assert.equal(requests[0].options.redirect,'error');assert.equal(requests[1].url,'https://'+SIS_PROJECT+'.supabase.co/rest/v1/rpc/core_import_sis_catalog');assert.deepEqual(JSON.parse(requests[1].options.body),{payload:built.payload});
  assert.equal(readFileSync(join(directory,'import-result.json'),'utf8').includes('synthetic-token'),false);
  writeFileSync(join(directory,'approved-payload.private.json'),'{}');await assert.rejects(()=>executePreparedSisImport({...opts,fetchFn}),/hash_changed/);assert.equal(requests.length,2);
 }finally{rmSync(directory,{recursive:true,force:true});}
});
