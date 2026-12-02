import test from 'node:test';
import assert from 'node:assert/strict';
import {runProductionUiChecks} from '../scripts/validate-two-module-production-ui.mjs';

test('production static acceptance stays inert without explicit execution', async()=>{
  assert.deepEqual(await runProductionUiChecks(), {
    status:'SKIPPED', reason:'explicit_execution_required', networkRequests:0, productionWrites:0,
  });
});

test('production static acceptance rejects branch names, short IDs and Git options before any HTTP or report write', async()=>{
  for(const expectedCommit of [undefined, 'main', 'e80c48c', '--help', 'A'.repeat(40), '0'.repeat(40)+'\n']) {
    await assert.rejects(runProductionUiChecks({execute:true,expectedCommit}), {
      message:'explicit_full_reviewed_commit_required',
    });
  }
});
