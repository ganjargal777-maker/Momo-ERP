import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkReleasedNavigation,runProductionUiChecks} from '../scripts/validate-two-module-production-ui.mjs';

test('production navigation acceptance follows released permission-bound modules and preserves Inbox default without network access',async()=>{
  const source=readFileSync(new URL('../dist/navigation-policy.js',import.meta.url),'utf8');
  assert.deepEqual(checkReleasedNavigation(source),{releasedViews:8,suspendedViews:3,employeeUnheldRoutesDenied:true,inboxRemainsDefault:true});
  assert.throws(()=>checkReleasedNavigation(source.replace("permissions[view].some(can)","true")),/employee_unheld_route_not_denied/);
  assert.throws(()=>checkReleasedNavigation(source.replace("allowed(requested)?requested:","false?requested:")),/authorized_operational_navigation_not_released/);
  assert.equal((await runProductionUiChecks()).status,'SKIPPED');
});
