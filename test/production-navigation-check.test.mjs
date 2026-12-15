import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkReleasedNavigation,reviewedPublicFiles,runProductionUiChecks} from '../scripts/validate-two-module-production-ui.mjs';

test('production navigation acceptance follows released permission-bound modules and preserves Inbox default without network access',async()=>{
  const source=readFileSync(new URL('../dist/navigation-policy.js',import.meta.url),'utf8');
  assert.deepEqual(checkReleasedNavigation(source),{releasedViews:8,suspendedViews:3,employeeUnheldRoutesDenied:true,inboxRemainsDefault:true});
  assert.throws(()=>checkReleasedNavigation(source.replace("permissions[view].some(can)","true")),/employee_unheld_route_not_denied/);
  assert.throws(()=>checkReleasedNavigation(source.replace("allowed(requested)?requested:","false?requested:")),/authorized_operational_navigation_not_released/);
  assert.equal((await runProductionUiChecks()).status,'SKIPPED');
});

test('reviewed public list accepts actual minified report vendors and rejects path traversal',()=>{
 const source=readFileSync(new URL('../scripts/build-deployment.mjs',import.meta.url),'utf8'),files=reviewedPublicFiles(source);assert.ok(files.includes('report-export-xlsx.min.js'));assert.ok(files.includes('report-insights.js'));assert.equal(files.length,49);
 assert.throws(()=>reviewedPublicFiles(source.replace("'report-insights.js'","'../private.js'")),/reviewed_public_allowlist_unsafe/);assert.throws(()=>reviewedPublicFiles(source.replace("'report-insights.js'","'report..js'")),/reviewed_public_allowlist_unsafe/);
});
