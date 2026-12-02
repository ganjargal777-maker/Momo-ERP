import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBackupOptions, validateRuntime, validateUiReleaseBackup } from '../scripts/validate-ui-release-backup.mjs';
const SHA='136c68c2a6e0ec6f7e0d1216f784aea9f7c9190b';
const old={expectedBaseline:SHA,previousDeploymentOrigin:'https://momo-15urd9pjl-momoshop1.vercel.app',previousDeploymentId:'JujZefmHFdnVdhcPkpsoRD2vebiQ'};
const runtime=extra=>Buffer.from('window.__NEXERP_CONFIG__ = '+JSON.stringify({url:'https://lxjkkqypiwnnrjmnpick.supabase.co',publishableKey:'sb_publishable_SYNTHETIC_FIXTURE_123456789',uiMode:'full',phase9Messaging:true,...extra})+';');

test('backup is inert by default even without any baseline or deployment credentials',async()=>{
  assert.deepEqual(await validateUiReleaseBackup(),{status:'SKIPPED',reason:'explicit_execution_required',networkRequests:0,filesWritten:0,productionWrites:0});
  for(const execute of [false,'false',1])assert.equal((await validateUiReleaseBackup({execute})).networkRequests,0);
});
test('backup requires an exact full commit, not a branch, Git option, or abbreviated/malformed identity',()=>{
  for(const expectedBaseline of [undefined,'main','HEAD','136c68c','--help',SHA+' ',SHA.toUpperCase()])assert.throws(()=>validateBackupOptions({expectedBaseline}),/explicit full expected baseline/);
  assert.equal(validateBackupOptions({expectedBaseline:SHA}).expectedBaseline,SHA);
});
test('rollback URL and ID are paired and limited to immutable HTTPS hosts in the existing Vercel team',()=>{
  assert.deepEqual(validateBackupOptions(old),old);
  assert.throws(()=>validateBackupOptions({expectedBaseline:SHA,previousDeploymentId:old.previousDeploymentId}),/together/);
  for(const previousDeploymentOrigin of ['http://momo-15urd9pjl-momoshop1.vercel.app','https://momo-15urd9pjl-momoshop1.vercel.app/','https://momo-15urd9pjl-momoshop1.vercel.app/path','https://user:password@momo-15urd9pjl-momoshop1.vercel.app','https://momo-15urd9pjl-momoshop1.vercel.app?key=fixture','https://momo-15urd9pjl-other.vercel.app','https://momo-erp-git-main-momoshop1.vercel.app','https://example.invalid'])assert.throws(()=>validateBackupOptions({...old,previousDeploymentOrigin}),/canonical immutable/);
  assert.throws(()=>validateBackupOptions({...old,previousDeploymentId:'--unexpected'}),/ID is invalid/);
});
test('runtime accepts only existing public review fields pinned to production, never private or send controls',()=>{
  assert.deepEqual(validateRuntime(runtime()),{projectRef:'lxjkkqypiwnnrjmnpick',uiMode:'full',phase9Messaging:true});
  for(const extra of [{send:true},{autoReply:false},{service_role:'SYNTHETIC_PRIVATE'},{token:'SYNTHETIC_PRIVATE'},{phase9Messaging:'true'},{phase9Messaging:false},{uiMode:'ai-social'},{url:'https://mmvmvweitrhlgqtjadaz.supabase.co'},{publishableKey:'sb_secret_SYNTHETIC_PRIVATE_123456789'},{publishableKey:'sb_publishable_abc\n'}])assert.throws(()=>validateRuntime(runtime(extra)));
});
test('runtime parser rejects appended executable code and missing reviewed mode fields',()=>{
  assert.throws(()=>validateRuntime(Buffer.concat([runtime(),Buffer.from('alert(1)')])));
  assert.throws(()=>validateRuntime(Buffer.from('window.__NEXERP_CONFIG__={"url":"https://lxjkkqypiwnnrjmnpick.supabase.co","publishableKey":"sb_publishable_SYNTHETIC_123456789"};')),/missing public fields/);
});
