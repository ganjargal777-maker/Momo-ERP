import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyMarketingPolicy,verifyMarketingService,runMarketingProductionUi} from '../scripts/verify-marketing-production-ui.mjs';
const file=name=>readFileSync(new URL('../dist/'+name,import.meta.url),'utf8');
test('new production verifier stays inert without exact explicit execution',async()=>{
  const result=await runMarketingProductionUi();assert.equal(result.status,'SKIPPED');assert.equal(result.networkRequests,0);
  await assert.rejects(()=>runMarketingProductionUi({execute:true,expectedCommit:'main'}),error=>error.safeCode==='exact_reviewed_commit_required');
});
test('reviewed marketing permissions preserve latest main dashboard and leads release',()=>{
  const result=verifyMarketingPolicy(file('navigation-policy.js'));assert.equal(result.currentDashboardLeadsPreserved,true);assert.equal(result.missingReadDenied,true);
});
test('downloaded marketing service denies read-only cross-owner and changed identities before transport',async()=>{
  const result=await verifyMarketingService(file('marketing-model.js'),file('marketing-service.js'));assert.equal(result.localTransportCalls,0);assert.equal(result.otherEmployeeWriteDenied,true);
});
