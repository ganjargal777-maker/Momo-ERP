import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createMetaDashboardProvider, safeBoostMetaProviderError, BOOST_CONVERSATION_ACTION } from '../supabase/functions/boost-dashboard/meta-provider.mjs';
import { normalizeBoostDashboard } from '../supabase/functions/boost-dashboard/handler.mjs';

const ids = { org: '10000000-0000-4000-8000-000000000001', page: '20000000-0000-4000-8000-000000000001', foreign: '30000000-0000-4000-8000-000000000001' };
const page = { id: ids.page, organization_id: ids.org, external_page_id: '123456', name: 'SYNTHETIC ERP Page', is_active: true };
const binding = { organizationId: ids.org, pageId: ids.page, externalPageId: page.external_page_id, adAccountId: 'act_123', tokenSecretName: 'BOOST_META_ACCESS_TOKEN_SYNTHETIC', expiresAt: Date.parse('2027-01-01T00:00:00Z') };
const TOKEN = 'SYNTHETIC_META_TOKEN_ONLY', SECRET = 'SYNTHETIC_APP_SECRET';
const ad = (id, values = {}) => ({ id, name: 'SYNTHETIC ad ' + id, effective_status: 'ACTIVE', creative: { actor_id: page.external_page_id, effective_object_story_id: page.external_page_id + '_987', body: 'SYNTHETIC post' }, adset: { daily_budget: '1500', start_time: '2026-12-01T00:00:00+08:00', end_time: '2026-12-08T00:00:00+08:00' }, ...values });
const insight = (id, spend, conversations, values = {}) => ({ ad_id: id, ...(spend === undefined ? {} : { spend }), date_start: '2026-12-03', date_stop: '2026-12-09', ...(conversations === undefined ? {} : { actions: [{ action_type: BOOST_CONVERSATION_ACTION, value: conversations }, { action_type: 'onsite_conversion.total_messaging_connection', value: '999' }] }), ...values });

function fixture(options = {}) {
  const calls = [];
  const values = { BOOST_META_BINDINGS_JSON: JSON.stringify([binding]), [binding.tokenSecretName]: TOKEN, META_APP_SECRET: SECRET, ...options.env };
  const reader = createMetaDashboardProvider({ env: name => values[name], now: options.now ?? (() => Date.parse('2026-12-10T04:00:00Z')), timeoutMs: options.timeoutMs ?? 1000, perCallTimeoutMs: options.perCallTimeoutMs ?? 1000, signal: options.signal,
    fetchImpl: async (input, init) => {
      const url = new URL(input); calls.push({ url, init });
      assert.equal(url.origin, 'https://graph.facebook.com'); assert.ok(url.pathname.startsWith('/v26.0/'));
      assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.equal(init.cache, 'no-store');
      assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN); assert.equal(url.searchParams.has('access_token'), false);
      assert.equal(url.searchParams.get('appsecret_proof'), createHmac('sha256', SECRET).update(TOKEN).digest('hex'));
      if (options.fetchImpl) { const result = await options.fetchImpl(url, init); if (result !== undefined) return result; }
      if (url.pathname === '/v26.0/me/adaccounts') return Response.json({ data: options.accounts ?? [{ id: 'act_123', name: 'SYNTHETIC account', account_status: 1 }] });
      if (url.pathname === '/v26.0/act_123') return Response.json(options.account ?? { id: 'act_123', name: 'SYNTHETIC account', account_status: 1, currency: options.currency ?? 'USD', timezone_name: 'Asia/Ulaanbaatar' });
      if (url.pathname.endsWith('/ads')) return Response.json({ data: options.ads ?? [ad('11'), ad('12'), ad('13'), ad('14'), ad('15', { creative: { actor_id: '999', effective_object_story_id: '999_987' } })] });
      assert.equal(url.pathname, '/v26.0/act_123/insights');
      assert.equal(url.searchParams.get('level'), 'ad'); assert.equal(url.searchParams.get('time_increment'), 'all_days');
      assert.deepEqual(JSON.parse(url.searchParams.get('time_range')), { since: '2026-12-03', until: '2026-12-09' });
      return Response.json({ data: options.insights ?? [insight('11', '24', '6'), insight('12', '0', '0'), insight('13', '12')] });
    },
  });
  return { calls, read: (input = {}) => reader({ page, ...input }) };
}

test('portable Meta provider uses GET, fixed graph version, bearer token and WebCrypto proof only; ERP normalization accepts output', async () => {
  const f = fixture(), data = await f.read();
  assert.equal(f.calls.length, 4); assert.equal(data.complete, true); assert.equal(data.nextCursor, null);
  assert.deepEqual(data.ads.map(row => row.id), ['11', '12', '13', '14']);
  assert.deepEqual(data.ads.map(row => [row.spend, row.conversations, row.metricsState]), [[24, 6, 'ok'], [0, 0, 'ok'], [12, null, 'missing'], [null, null, 'missing']]);
  assert.equal(data.ads[0].budget, 15); assert.equal(data.ads[0].budgetBasis, 'daily'); assert.equal(data.ads[0].durationDays, 7);
  assert.equal(data.ads[0].pageName, page.name); assert.equal(data.ads[0].originalPost.id, '123456_987');
  assert.deepEqual(normalizeBoostDashboard(data, page).ads[1].spend, 0);
  assert.ok(!JSON.stringify(data).includes(TOKEN)); assert.ok(!JSON.stringify(data).includes(SECRET)); assert.ok(!JSON.stringify(data).includes(binding.tokenSecretName));
});

test('configuration is server-only, exact, expiring and rejects caller-controlled/foreign bindings before network', async t => {
  for (const [name, options, input, code] of [
    ['missing', { env: { BOOST_META_BINDINGS_JSON: undefined } }, {}, 'connection_unavailable'],
    ['bad JSON', { env: { BOOST_META_BINDINGS_JSON: '{' } }, {}, 'connection_unavailable'],
    ['empty', { env: { BOOST_META_BINDINGS_JSON: '[]' } }, {}, 'connection_unavailable'],
    ['foreign org', {}, { page: { ...page, organization_id: ids.foreign } }, 'connection_unavailable'],
    ['foreign Page', {}, { page: { ...page, id: ids.foreign } }, 'connection_unavailable'],
    ['wrong external Page', {}, { page: { ...page, external_page_id: '555' } }, 'connection_unavailable'],
    ['inactive Page', {}, { page: { ...page, is_active: false } }, 'page_forbidden'],
    ['wrong account', {}, { adAccountId: 'act_999' }, 'account_forbidden'],
    ['invalid account', {}, { adAccountId: '../../me' }, 'account_forbidden'],
    ['expired', { env: { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...binding, expiresAt: 1 }]) } }, {}, 'connection_unavailable'],
    ['duplicate', { env: { BOOST_META_BINDINGS_JSON: JSON.stringify([binding, binding]) } }, {}, 'connection_unavailable'],
    ['forged reference', { env: { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...binding, tokenSecretName: 'SUPABASE_SERVICE_ROLE_KEY' }]) } }, {}, 'connection_unavailable'],
    ['extra binding field', { env: { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...binding, accessToken: TOKEN }]) } }, {}, 'connection_unavailable'],
    ['missing token', { env: { [binding.tokenSecretName]: undefined } }, {}, 'connection_unavailable'],
    ['missing app secret', { env: { META_APP_SECRET: undefined } }, {}, 'connection_unavailable'],
    ['header injection', { env: { [binding.tokenSecretName]: 'TOKEN\r\nAuthorization: bad' } }, {}, 'connection_unavailable'],
  ]) await t.test(name, async () => { const f = fixture(options); await assert.rejects(() => f.read(input), error => error.code === code && !error.message.includes(TOKEN)); assert.equal(f.calls.length, 0); });
});

test('multiple bindings require an explicit bound account, never choose an unrelated owner token', async () => {
  const f = fixture({ env: { BOOST_META_BINDINGS_JSON: JSON.stringify([binding, { ...binding, adAccountId: 'act_999', tokenSecretName: 'BOOST_META_ACCESS_TOKEN_OTHER' }]) } });
  await assert.rejects(() => f.read(), error => error.code === 'account_required'); assert.equal(f.calls.length, 0);
  assert.equal((await f.read({ adAccountId: 'act_123' })).adAccountId, 'act_123');
});

test('current Meta account membership and account identity are verified before ads are read', async () => {
  const absent = fixture({ accounts: [] }); await assert.rejects(() => absent.read(), error => error.code === 'account_forbidden'); assert.equal(absent.calls.length, 1);
  const wrong = fixture({ account: { id: 'act_999', currency: 'USD', timezone_name: 'Asia/Ulaanbaatar', account_status: 1 } });
  await assert.rejects(() => wrong.read(), error => error.code === 'invalid_provider_response'); assert.equal(wrong.calls.length, 2);
});

test('cursor pagination remains on fixed endpoint, rejects repeated/missing cursors and never follows next URL', async () => {
  const f = fixture({ fetchImpl: async url => {
    if (!url.pathname.endsWith('/ads')) return;
    return Response.json(url.searchParams.has('after') ? { data: [ad('12')] } : { data: [ad('11')], paging: { next: 'https://evil.invalid/?access_token=' + TOKEN, cursors: { after: 'safe-cursor' } } });
  } });
  assert.deepEqual((await f.read()).ads.map(row => row.id), ['11', '12']);
  assert.equal(f.calls.filter(call => call.url.pathname.endsWith('/ads'))[1].url.searchParams.get('after'), 'safe-cursor');
  for (const paging of [{ next: 'https://evil.invalid' }, { next: 'https://evil.invalid', cursors: { after: 'repeated' } }]) {
    const bad = fixture({ fetchImpl: async url => url.pathname.endsWith('/ads') ? Response.json({ data: [], paging }) : undefined });
    await assert.rejects(() => bad.read(), error => error.code === 'inventory_incomplete');
    assert.ok(bad.calls.every(call => call.url.hostname === 'graph.facebook.com'));
  }
});

test('all-page inventory is bounded, duplicate Page ads fail closed, ambiguous/unknown creative Pages are excluded', async () => {
  const duplicate = fixture({ ads: [ad('11'), ad('11')] }); await assert.rejects(() => duplicate.read(), error => error.code === 'inventory_incomplete');
  const f = fixture({ ads: [ad('11', { creative: { actor_id: page.external_page_id, object_story_spec: { page_id: '999' } } }), ad('12', { creative: {} }), ad('13')] });
  assert.deepEqual((await f.read()).ads.map(row => row.id), ['13']);
  let counter = 0;
  const capped = fixture({ fetchImpl: async url => url.pathname.endsWith('/ads') ? Response.json({ data: [], paging: { next: 'https://evil.invalid', cursors: { after: String(++counter) } } }) : undefined });
  await assert.rejects(() => capped.read(), error => error.code === 'inventory_incomplete'); assert.equal(counter, 100);
  const oversized = fixture({ fetchImpl: async url => {
    if (!url.pathname.endsWith('/ads')) return;
    const index = Number(url.searchParams.get('after') ?? '0');
    return Response.json({ data: Array.from({ length: 100 }, (_, offset) => ad(String(index * 100 + offset + 1))),
      ...(index < 50 ? { paging: { next: 'https://evil.invalid', cursors: { after: String(index + 1) } } } : {}) });
  } });
  await assert.rejects(() => oversized.read(), error => error.code === 'inventory_incomplete');
});

test('failed, malformed, duplicate or wrong-interval Insights produce explicit errors without changing known inventory', async t => {
  for (const [name, options] of [
    ['permission API error', { fetchImpl: async url => url.pathname.endsWith('/insights') ? Response.json({ error: { message: TOKEN } }, { status: 403 }) : undefined }],
    ['malformed amount', { insights: [insight('11', 'NaN', '2')] }],
    ['invalid calendar', { insights: [insight('11', '2', '2', { date_start: '2026-02-30' })] }],
    ['duplicate rows', { insights: [insight('11', '2', '2'), insight('11', '2', '2')] }],
    ['duplicate metric', { insights: [insight('11', '2', undefined, { actions: [{ action_type: BOOST_CONVERSATION_ACTION, value: '2' }, { action_type: BOOST_CONVERSATION_ACTION, value: '2' }] })] }],
    ['fractional conversations', { insights: [insight('11', '2', '2.5')] }],
    ['wrong interval', { insights: [insight('11', '2', '2', { date_start: '2026-12-02' })] }],
  ]) await t.test(name, async () => { const f = fixture(options); const result = await f.read(); assert.equal(result.ads.length, 4); assert.equal(result.ads[0].metricsState, 'error'); assert.equal(result.ads[0].spend, null); assert.equal(result.ads[0].conversations, null); assert.ok(!JSON.stringify(result).includes(TOKEN)); });
});

test('daily/lifetime/unknown currency budgets use Meta offsets; names/text are bounded', async () => {
  for (const [currency, expected] of [['USD', 15], ['JPY', 1500], ['BHD', 15], ['MNT', null]]) {
    const result = await fixture({ currency }).read(); assert.equal(result.ads[0].budget, expected);
  }
  const f = fixture({ ads: [ad('11', { name: 'x'.repeat(1000), creative: { actor_id: page.external_page_id, body: 'y'.repeat(13000) }, adset: { daily_budget: '0', lifetime_budget: '3500' } })] });
  const row = (await f.read()).ads[0]; assert.equal(row.budget, 35); assert.equal(row.budgetBasis, 'lifetime'); assert.equal(row.durationDays, null); assert.equal(row.name.length, 500); assert.equal(row.originalPost.text.length, 12000);
});

test('account timezone is required and determines real complete calendar dates', async () => {
  const f = fixture({ account: { id: 'act_123', currency: 'USD', account_status: 1, timezone_name: 'bad/zone' } });
  await assert.rejects(() => f.read(), error => error.code === 'invalid_provider_response');
  const valid = fixture({ now: () => Date.parse('2026-12-09T18:00:00Z') });
  assert.deepEqual((await valid.read()).period.since, '2026-12-03', 'Account local date already Dec10');
});

test('overall deadline cancels hanging network/body, stops further reads and surfaces safe code', async () => {
  let aborted = false;
  const hanging = fixture({ timeoutMs: 20, fetchImpl: async (_url, init) => { init.signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); } });
  await assert.rejects(() => hanging.read(), error => error.code === 'provider_timeout' && error.status === 504); assert.equal(aborted, true); assert.equal(hanging.calls.length, 1);
  let cancelled = false;
  const streaming = fixture({ timeoutMs: 20, fetchImpl: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); }, cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'application/json' } }) });
  await assert.rejects(() => streaming.read(), error => error.code === 'provider_timeout'); assert.equal(cancelled, true);
  const controller = new AbortController(); controller.abort(new Error(TOKEN));
  const cancelledBeforeStart = fixture({ signal: controller.signal }); await assert.rejects(() => cancelledBeforeStart.read(), error => error.code === 'provider_timeout' && !error.message.includes(TOKEN)); assert.equal(cancelledBeforeStart.calls.length, 0);
});

test('per-call timeout bounds Insights and leaves inventory with API error; oversized/non-JSON bodies fail safely', async () => {
  const f = fixture({ timeoutMs: 200, perCallTimeoutMs: 10, fetchImpl: async url => url.pathname.endsWith('/insights') ? new Promise(() => {}) : undefined });
  const result = await f.read(); assert.equal(result.ads[0].metricsState, 'error');
  for (const response of [new Response('x', { headers: { 'Content-Type': 'text/html' } }), new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '2097153' } })]) {
    const invalid = fixture({ fetchImpl: async () => response }); await assert.rejects(() => invalid.read(), error => error.code === 'invalid_provider_response');
  }
});

test('raw network/config/provider failures and forged safe fields cannot expose credentials', async () => {
  const f = fixture({ fetchImpl: async () => { throw Object.assign(new Error(TOKEN + SECRET), { status: 401, code: TOKEN }); } });
  await assert.rejects(() => f.read(), error => error.code === 'provider_unavailable' && !error.message.includes(TOKEN));
  assert.deepEqual(safeBoostMetaProviderError({ code: TOKEN, status: 200, message: SECRET }), { status: 502, code: 'provider_unavailable', message: 'Meta унших үйлчилгээ одоогоор боломжгүй байна.' });
  const reflected = fixture({ ads: [ad('11', { name: TOKEN, creative: { actor_id: page.external_page_id, body: 'Untrusted upstream reflection: ' + SECRET + ' ' + TOKEN, access_token: TOKEN } })] });
  const result = await reflected.read(); assert.ok(!JSON.stringify(result).includes(TOKEN)); assert.ok(!JSON.stringify(result).includes(SECRET)); assert.equal(result.ads[0].name, '[REDACTED]');
});
