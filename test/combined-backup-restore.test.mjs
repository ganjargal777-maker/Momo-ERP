import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCombinedAuthBridge,combinedSyntheticProbeSql,COMBINED_PROBE_CHECKS } from '../scripts/combined-backup-restore.mjs';
const fn=`CREATE OR REPLACE FUNCTION "public"."handle_new_auth_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into public.profiles(id,organization_id) values(new.id,(new.raw_app_meta_data->>'organization_id')::uuid);
  return new;
end $$;`;
const auth='CREATE OR REPLACE TRIGGER "on_auth_user_created" AFTER INSERT ON "auth"."users" FOR EACH ROW EXECUTE FUNCTION "public"."handle_new_auth_user"();';
test('combined bridge is the exact real source rather than a no-op placeholder',()=>{
  const bridge=prepareCombinedAuthBridge(fn,auth);
  assert.ok(bridge.includes(fn)); assert.match(bridge,/OWNER TO "postgres"/);
  assert.doesNotMatch(bridge,/create table auth\.users|create.*auth\.uid/i);
});
test('missing/duplicate/incomplete trigger dependencies fail closed',()=>{
  assert.throws(()=>prepareCombinedAuthBridge('',auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn+fn,auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn,auth+auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn,auth.replace('on_auth_user_created','other')));
  assert.throws(()=>prepareCombinedAuthBridge(fn.slice(0,-3),auth));
  assert.throws(()=>prepareCombinedAuthBridge(fn.replace('new.raw_app_meta_data','new.raw_user_meta_data'),auth));
});
test('probe transaction uses reserved synthetic identity and no credential or provider data',()=>{
  const sql=combinedSyntheticProbeSql();
  assert.match(sql,/^BEGIN;/); assert.match(sql,/ROLLBACK;\s*$/);
  assert.match(sql,/@example\.invalid/); assert.match(sql,/gen_random_uuid\(\)/);
  assert.doesNotMatch(sql,/encrypted_password|refresh_token_hmac_key|https?:\/\/|390502957490832/);
  assert.equal(COMBINED_PROBE_CHECKS.length,12);
});
