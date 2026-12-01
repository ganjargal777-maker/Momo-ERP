import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createBotAccessCheckHandler } from '../supabase/functions/_shared/bot-access-check.mjs';

const TOKEN = 'synthetic-bot-access-token-000000000000000001';
const SERVICE_KEY = 'synthetic-service-role-key-never-print';
const USER = '00000000-0000-4000-8000-000000000011';
const ORG = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-000000000101';
const ASSIGNMENT = '00000000-0000-4000-8000-000000000102';
const REQUEST = '00000000-0000-4000-8000-000000000201';
const PAGE = '390502957490832';
const input = { requestId: REQUEST, subjectId: USER, pageId: PAGE,
  permission: 'social_inbox.reply_send', organizationId: ORG, teamId: TEAM,
  assignmentId: ASSIGNMENT };

function fixture(options = {}) {
  const calls = [];
  const decision = options.decision ?? { active: true, userId: USER, organizationId: ORG,
    teamIds: [TEAM], pageIds: [PAGE], permissions: ['social_inbox.reply_send'], assignmentId: ASSIGNMENT };
  const createClient = (url, key, config) => {
    calls.push({ url, key, config });
    return { rpc: async (name, payload) => {
      calls.push({ name, payload });
      return options.rpcError ? { data: null, error: { code: options.rpcCode, message: SERVICE_KEY } } : { data: decision, error: null };
    } };
  };
  const values = { BOT_ACCESS_CHECK_TOKEN: TOKEN, SUPABASE_URL: 'https://synthetic.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, ...options.env };
  const handler = createBotAccessCheckHandler({ createClient, env: name => values[name], clock: () => 1_000_000 });
  const submit = ({ body = input, authorization = `Bearer ${TOKEN}`, origin, method = 'POST', raw } = {}) => {
    const headers = { Authorization: authorization, 'Content-Type': 'application/json',
      'X-Momo-Request-Id': REQUEST, ...(origin ? { Origin: origin } : {}) };
    return handler(new Request('https://synthetic.supabase.co/functions/v1/bot-access-check', {
      method, headers, ...(method === 'POST' ? { body: raw ?? JSON.stringify(body) } : {}),
    }));
  };
  return { calls, submit };
}

test('dedicated Bearer authenticates a bounded staff decision without leaking server secrets', async () => {
  const f = fixture();
  const response = await f.submit();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.deepEqual(result, { active: true, userId: USER, organizationId: ORG, teamIds: [TEAM],
    pageIds: [PAGE], permissions: ['social_inbox.reply_send'], assignmentId: ASSIGNMENT,
    expiresAt: 1_015_000, requestId: REQUEST });
  assert.equal(f.calls[0].url, 'https://synthetic.supabase.co');
  assert.equal(f.calls[0].key, SERVICE_KEY);
  assert.equal(f.calls[1].name, 'bot_staff_access_decision');
  assert.deepEqual({ ...f.calls[1].payload, credential_key_id: undefined }, {
    access_request_id: REQUEST, credential_key_id: undefined, target_user: USER,
    target_assignment: ASSIGNMENT, target_external_page: PAGE,
    required_permission: 'social_inbox.reply_send', expected_organization: ORG, required_team: TEAM,
  });
  assert.match(f.calls[1].payload.credential_key_id, /^[a-f0-9]{64}$/u);
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  assert.ok(!JSON.stringify(result).includes(SERVICE_KEY));
});

test('missing/bad Bearer, browser Origin and unsupported methods never reach the database', async () => {
  for (const request of [
    { authorization: '' },
    { authorization: 'Bearer wrong-but-long-token-00000000000000000000' },
    { origin: 'https://erp.momoshop.mn' },
    { method: 'GET' },
  ]) {
    const f = fixture();
    const response = await f.submit(request);
    assert.ok([401, 403, 405].includes(response.status));
    assert.deepEqual(f.calls, []);
  }
});

test('request correlation, exact fields, UUIDs, fixed permission and body size fail closed', async () => {
  const invalid = [
    { ...input, requestId: '00000000-0000-4000-8000-000000000202' },
    { ...input, subjectId: 'staff-1' },
    { ...input, permission: 'social_inbox.read' },
    { ...input, assignmentId: 'assignment-1' },
    { ...input, pageId: 'not-a-page' },
    { ...input, extra: true },
  ];
  for (const body of invalid) {
    const f = fixture(); const response = await f.submit({ body });
    assert.equal(response.status, 400); assert.deepEqual(f.calls, []);
  }
  const malformed = fixture(); assert.equal((await malformed.submit({ raw: '{' })).status, 400);
  const oversized = fixture();
  assert.equal((await oversized.submit({ raw: JSON.stringify({ ...input, padding: 'x'.repeat(17_000) }) })).status, 413);
});

test('inactive decisions remain verified denials while database/malformed results are unavailable', async () => {
  const denied = fixture({ decision: { active: false, userId: USER, organizationId: ORG,
    teamIds: [], pageIds: [], permissions: [], assignmentId: ASSIGNMENT } });
  const deniedResponse = await denied.submit();
  assert.equal(deniedResponse.status, 200); assert.equal((await deniedResponse.json()).active, false);
  for (const options of [{ rpcError: true }, { decision: { active: true } }, {
    decision: { active: true, userId: USER, organizationId: ORG, teamIds: [TEAM],
      pageIds: [PAGE], permissions: ['social_inbox.reply_send'], assignmentId: ASSIGNMENT, extra: true },
  }]) {
    const f = fixture(options), response = await f.submit(), result = await response.json();
    assert.equal(response.status, 503); assert.equal(result.error.code, 'authorization_unavailable');
    assert.ok(!JSON.stringify(result).includes(SERVICE_KEY));
  }
});

test('credential-scoped duplicate request is reported as replay without exposing the database error', async () => {
  const f = fixture({ rpcError: true, rpcCode: '23505' });
  const response = await f.submit();
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.error.code, 'replay_detected');
  assert.ok(!JSON.stringify(result).includes(SERVICE_KEY));
});

test('missing server configuration fails closed after authentication', async () => {
  for (const env of [{ SUPABASE_URL: '' }, { SUPABASE_SERVICE_ROLE_KEY: '' }, { BOT_ACCESS_CHECK_TOKEN: '' }]) {
    const f = fixture({ env }), response = await f.submit();
    assert.ok([401, 503].includes(response.status)); assert.deepEqual(f.calls, []);
  }
});

test('entrypoint delegates to the tested factory and function JWT bypass is narrowly configured', async () => {
  const [entry, config, migration, hardeningMigration] = await Promise.all([
    readFile(new URL('../supabase/functions/bot-access-check/index.ts', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/202612010001_bot_staff_access_recheck.sql', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/202612010003_enable_bot_nonce_rls.sql', import.meta.url), 'utf8'),
  ]);
  assert.match(entry, /createBotAccessCheckHandler/u);
  assert.match(entry, /SUPABASE_SERVICE_ROLE_KEY|env/u);
  assert.match(config, /\[functions\.bot-access-check\]\s*verify_jwt = false/u);
  assert.match(config, /\[functions\.social-integration\]\s*verify_jwt = true/u);
  assert.match(migration, /momo_bot_private\.access_request_nonces/u);
  assert.match(migration, /alter table momo_bot_private\.access_request_nonces enable row level security/u);
  assert.match(migration, /revoke all on function public\.bot_staff_access_decision[\s\S]+from public, anon, authenticated/u);
  assert.match(migration, /grant execute on function public\.bot_staff_access_decision[\s\S]+to service_role/u);
  assert.match(hardeningMigration, /alter table momo_bot_private\.access_request_nonces enable row level security/u);
  assert.match(hardeningMigration, /revoke all on momo_bot_private\.access_request_nonces[\s\S]+service_role/u);
});
