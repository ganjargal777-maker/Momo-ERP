import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createMetaDashboardProvider, safeBoostMetaProviderError, BOOST_CONVERSATION_ACTION } from '../supabase/functions/boost-dashboard/meta-provider.mjs';
import { normalizeBoostDashboard } from '../supabase/functions/boost-dashboard/handler.mjs';

const ids = { org: '10000000-0000-4000-8000-000000000001', page: '20000000-0000-4000-8000-000000000001', foreign: '30000000-0000-4000-8000-000000000001' };
const page = { id: ids.page, organization_id: ids.org, external_page_id: '123456', name: 'SYNTHETIC ERP Page', is_active: true };
const binding = { organizationId: ids.org, pageId: ids.page, externalPageId: page.external_page_id, adAccountId: 'act_123', tokenSecretName: 'BOOST_META_ACCESS_TOKEN_SYNTHETIC', expiresAt: Date.parse('2027-01-01T00:00:00Z') };
const TOKEN = 'SYNTHETIC_META_TOKEN_ONLY', SECRET = 'SYNTHETIC_APP_SECRET';
const APP_ID = '999123456789';
const { expiresAt: _finiteExpiry, ...bindingIdentity } = binding;
const metaBinding = { ...bindingIdentity, expiryMode: 'meta' };
const tokenMetadata = { app_id: APP_ID, type: 'USER', is_valid: true, scopes: ['ads_read'], expires_at: Date.parse('2027-01-01T00:00:00Z') / 1000, data_access_expires_at: Date.parse('2027-02-01T00:00:00Z') / 1000 };
const ad = (id, values = {}) => ({ id, name: 'SYNTHETIC ad ' + id, effective_status: 'ACTIVE', creative: { actor_id: page.external_page_id, effective_object_story_id: page.external_page_id + '_987', body: 'SYNTHETIC post' }, adset: { daily_budget: '1500', start_time: '2026-12-01T00:00:00+08:00', end_time: '2026-12-08T00:00:00+08:00' }, ...values });
const insight = (id, spend, conversations, values = {}) => ({ ad_id: id, ...(spend === undefined ? {} : { spend }), date_start: '2026-12-03', date_stop: '2026-12-09', ...(conversations === undefined ? {} : { actions: [{ action_type: BOOST_CONVERSATION_ACTION, value: conversations }, { action_type: 'onsite_conversion.total_messaging_connection', value: '999' }] }), ...values });

function fixture(options = {}) {
  const calls = [];
  const values = { BOOST_META_BINDINGS_JSON: JSON.stringify([binding]), [binding.tokenSecretName]: TOKEN, META_APP_SECRET: SECRET,
    ...(options.metaExpiry ? { BOOST_META_BINDINGS_JSON: JSON.stringify([metaBinding]), META_APP_ID: APP_ID } : {}), ...options.env };
  const reader = createMetaDashboardProvider({ env: name => values[name], now: options.now ?? (() => Date.parse('2026-12-10T04:00:00Z')), timeoutMs: options.timeoutMs ?? 1000, perCallTimeoutMs: options.perCallTimeoutMs ?? 1000, signal: options.signal,
    fetchImpl: async (input, init) => {
      const url = new URL(input); calls.push({ url, init });
      const version = values.META_GRAPH_VERSION ?? 'v26.0';
      assert.equal(url.origin, 'https://graph.facebook.com'); assert.ok(url.pathname.startsWith('/' + version + '/'));
      assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.equal(init.cache, 'no-store');
      assert.equal(url.searchParams.has('access_token'), false);
      const debugging = url.pathname.endsWith('/debug_token');
      if (debugging) {
        assert.equal(init.headers.Authorization, 'Bearer ' + APP_ID + '|' + SECRET); assert.equal(url.searchParams.get('input_token'), TOKEN);
        assert.equal(url.searchParams.has('appsecret_proof'), false, 'Do not mix a User-token proof with app bearer');
      } else {
        assert.equal(init.headers.Authorization, 'Bearer ' + TOKEN); assert.equal(url.searchParams.has('input_token'), false);
        assert.equal(url.searchParams.get('appsecret_proof'), createHmac('sha256', SECRET).update(TOKEN).digest('hex'));
      }
      if (options.fetchImpl) { const result = await options.fetchImpl(url, init); if (result !== undefined) return result; }
      if (debugging) return Response.json({ data: typeof options.debugData === 'function' ? options.debugData() : options.debugData ?? tokenMetadata });
      if (url.pathname === '/' + version + '/me/adaccounts') return Response.json({ data: options.accounts ?? [{ id: 'act_123', name: 'SYNTHETIC account', account_status: 1 }] });
      if (url.pathname === '/' + version + '/act_123') return Response.json(options.account ?? { id: 'act_123', name: 'SYNTHETIC account', account_status: 1, currency: options.currency ?? 'USD', timezone_name: 'Asia/Ulaanbaatar' });
      if (url.pathname.endsWith('/ads')) return Response.json({ data: options.ads ?? [ad('11'), ad('12'), ad('13'), ad('14'), ad('15', { creative: { actor_id: '999', effective_object_story_id: '999_987' } })] });
      assert.equal(url.pathname, '/' + version + '/act_123/insights');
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

test('previous weekly interval uses the same authorized provider and exact account calendar without arbitrary offsets',async()=>{
  const f=fixture({fetchImpl:async url=>{if(!url.pathname.endsWith('/insights'))return;const interval=JSON.parse(url.searchParams.get('time_range'));return Response.json({data:[insight('11','10','2',{date_start:interval.since,date_stop:interval.until})]});}});
  const data=await f.read({weekOffset:1});assert.equal(data.period.since,'2026-11-26');assert.equal(data.period.until,'2026-12-02');assert.equal(data.ads[0].spend,10);assert.equal(data.ads[0].metricsState,'ok');
  for(const weekOffset of [-1,2,'1',null]){const denied=fixture();await assert.rejects(()=>denied.read({weekOffset}),error=>error.code==='invalid_provider_response');assert.equal(denied.calls.length,0);}
});

test('calendar-week paid reads use completed WTD days, equal prior days and selected full week; ordinary dashboard stays rolling',async()=>{
  const make=()=>fixture({fetchImpl:async url=>{if(!url.pathname.endsWith('/insights'))return;const p=JSON.parse(url.searchParams.get('time_range'));return Response.json({data:[insight('11','10','2',{date_start:p.since,date_stop:p.until})]});}});
  const current=await make().read({calendarWeek:true});assert.deepEqual([current.period.since,current.period.until],['2026-12-07','2026-12-09']);const prior=await make().read({calendarWeek:true,weekOffset:1});assert.deepEqual([prior.period.since,prior.period.until],['2026-11-30','2026-12-02']);const selected=await make().read({calendarWeek:true,weekStart:'2026-11-30'});assert.deepEqual([selected.period.since,selected.period.until],['2026-11-30','2026-12-06']);assert.equal((await make().read()).period.since,'2026-12-03');
  const monday=fixture({now:()=>Date.parse('2026-12-07T04:00:00Z')});const pending=await monday.read({calendarWeek:true});assert.equal(pending.pending,true);assert.equal(pending.period.until,null);assert.ok(!monday.calls.some(call=>call.url.pathname.endsWith('/ads')||call.url.pathname.endsWith('/insights')));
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

test('Meta-authoritative expiry mode debugs on every read with app bearer before reading accounts', async () => {
  const f = fixture({ metaExpiry: true, env: { META_GRAPH_VERSION: 'v27.0' } });
  const first = await f.read(), second = await f.read();
  assert.equal(first.ads[1].spend, 0); assert.equal(second.ads[1].conversations, 0);
  assert.equal(f.calls.length, 10); assert.ok(f.calls[0].url.pathname.endsWith('/debug_token')); assert.ok(f.calls[5].url.pathname.endsWith('/debug_token'));
  assert.ok(f.calls.every(call => call.url.pathname.startsWith('/v27.0/')));
  for (const secret of [TOKEN, SECRET, APP_ID + '|' + SECRET]) assert.ok(!JSON.stringify(first).includes(secret));
  assert.equal(first.expires_at, undefined); assert.equal(first.app_id, undefined);
});

test('Meta expiry binding is exact and requires correct numeric app ID, with no guessed expiry', async t => {
  for (const [name, change] of [
    ['missing app', { META_APP_ID: undefined }], ['nonnumeric app', { META_APP_ID: 'wrong-app' }],
    ['ambiguous expiry', { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...metaBinding, expiresAt: binding.expiresAt }]) }],
    ['unknown expiry mode', { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...metaBinding, expiryMode: 'unknown' }]) }],
    ['manual zero is not verified Meta zero', { BOOST_META_BINDINGS_JSON: JSON.stringify([{ ...binding, expiresAt: 0 }]) }],
  ]) await t.test(name, async () => { const f = fixture({ metaExpiry: true, env: change }); await assert.rejects(() => f.read(), error => error.code === 'connection_unavailable'); assert.equal(f.calls.length, 0); });
});

test('invalid Meta token, wrong app, Page token and absent advertising scope stop before account reads', async t => {
  for (const [name, data] of [
    ['invalid', { ...tokenMetadata, is_valid: false }], ['wrong issuing app', { ...tokenMetadata, app_id: '888123456789' }],
    ['PAGE even with ads_read', { ...tokenMetadata, type: 'PAGE' }], ['APP', { ...tokenMetadata, type: 'APP' }],
    ['missing type', { ...tokenMetadata, type: undefined }], ['Messenger scopes only', { ...tokenMetadata, scopes: ['pages_messaging', 'public_profile'] }],
    ['malformed scopes', { ...tokenMetadata, scopes: 'ads_read' }],
  ]) await t.test(name, async () => { const f = fixture({ metaExpiry: true, debugData: data }); await assert.rejects(() => f.read(), error => error.code === 'provider_permission_denied'); assert.equal(f.calls.length, 1); });
  const existingManagement = fixture({ metaExpiry: true, debugData: { ...tokenMetadata, scopes: ['ads_management'] } });
  assert.equal((await existingManagement.read()).ads.length, 4, 'Existing management grant permits reads; no new grants or writes are requested');
  assert.ok(existingManagement.calls.every(call => call.init.method === 'GET'));
});

test('Meta expiry fields are mandatory integer seconds; explicit zero differs from missing or malformed data', async t => {
  for (const [name, data] of [
    ['missing token expiry', { ...tokenMetadata, expires_at: undefined }], ['missing data expiry', { ...tokenMetadata, data_access_expires_at: undefined }],
    ['null is unknown', { ...tokenMetadata, expires_at: null }], ['string is not seconds', { ...tokenMetadata, expires_at: '1800000000' }],
    ['negative', { ...tokenMetadata, expires_at: -1 }], ['fractional', { ...tokenMetadata, data_access_expires_at: 0.5 }],
    ['unbounded', { ...tokenMetadata, expires_at: 253402300800 }],
  ]) await t.test(name, async () => { const f = fixture({ metaExpiry: true, debugData: data }); await assert.rejects(() => f.read(), error => error.code === 'invalid_provider_response'); assert.equal(f.calls.length, 1); });
  const system = fixture({ metaExpiry: true, debugData: { ...tokenMetadata, type: 'SYSTEM_USER', expires_at: 0, data_access_expires_at: 0 } });
  assert.equal((await system.read()).ads.length, 4);
  const dataLimited = fixture({ metaExpiry: true, debugData: { ...tokenMetadata, expires_at: 0 } });
  assert.equal((await dataLimited.read()).ads.length, 4);
});

test('earliest positive Meta expiry is converted once to milliseconds and rechecked after network', async () => {
  const current = Date.parse('2026-12-10T04:00:00Z');
  for (const field of ['expires_at', 'data_access_expires_at']) {
    const expired = fixture({ metaExpiry: true, debugData: { ...tokenMetadata, [field]: current / 1000 - 1 } });
    await assert.rejects(() => expired.read(), error => error.code === 'provider_permission_denied'); assert.equal(expired.calls.length, 1);
    let clock = current;
    const duringRead = fixture({ metaExpiry: true, now: () => clock, debugData: { ...tokenMetadata, [field]: current / 1000 + 1 },
      fetchImpl: async url => { if (url.pathname.endsWith('/insights')) clock = current + 1001; } });
    await assert.rejects(() => duringRead.read(), error => error.code === 'provider_permission_denied');
  }
  const valid = fixture({ metaExpiry: true, debugData: { ...tokenMetadata, expires_at: current / 1000 + 1, data_access_expires_at: 0 } });
  assert.equal((await valid.read()).ads.length, 4, 'Seconds are multiplied once; not mistaken for expired milliseconds');
});

test('verified nonexpiring token is checked again next read and cannot survive revocation', async () => {
  let checks = 0;
  const f = fixture({ metaExpiry: true, debugData: () => ({ ...tokenMetadata, type: 'SYSTEM_USER', expires_at: 0, data_access_expires_at: 0, is_valid: ++checks === 1 }) });
  assert.equal((await f.read()).ads.length, 4);
  const before = f.calls.length; await assert.rejects(() => f.read(), error => error.code === 'provider_permission_denied');
  assert.equal(f.calls.length, before + 1, 'Revocation prevents account/ads requests');
});

test('Graph error codes 10/190/200 with HTTP400 and debug401 expose safe permission errors only', async () => {
  for (const code of [10, 190, 200]) {
    const f = fixture({ metaExpiry: true, fetchImpl: async () => Response.json({ error: { code, message: TOKEN + SECRET } }, { status: 400 }) });
    await assert.rejects(() => f.read(), error => error.code === 'provider_permission_denied' && error.status === 403 && !error.message.includes(TOKEN)); assert.equal(f.calls.length, 1);
  }
  const unauthorized = fixture({ metaExpiry: true, fetchImpl: async () => new Response(TOKEN, { status: 401 }) });
  await assert.rejects(() => unauthorized.read(), error => error.code === 'provider_permission_denied'); assert.equal(unauthorized.calls.length, 1);
});

test('configured Graph version is strict server-only vN.N with unchanged v26.0 default', async () => {
  for (const version of ['https://evil.invalid', 'v27.0/../debug_token', '27.0', 'v0.0', '', 'v27.0?access_token=bad']) {
    const f = fixture({ env: { META_GRAPH_VERSION: version } }); await assert.rejects(() => f.read(), error => error.code === 'connection_unavailable'); assert.equal(f.calls.length, 0);
  }
  const defaultVersion = fixture(); await defaultVersion.read(); assert.ok(defaultVersion.calls.every(call => call.url.pathname.startsWith('/v26.0/')));
});

test('debug body obeys deadline; rate limits do not retry and late pagination cannot restart reads', async () => {
  let cancelled = false;
  const streaming = fixture({ metaExpiry: true, timeoutMs: 20, fetchImpl: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); }, cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'application/json' } }) });
  await assert.rejects(() => streaming.read(), error => error.code === 'provider_timeout'); assert.equal(cancelled, true); assert.equal(streaming.calls.length, 1);
  const rateLimited = fixture({ metaExpiry: true, fetchImpl: async url => url.pathname.endsWith('/me/adaccounts') ? Response.json({ error: { code: 4, message: TOKEN } }, { status: 429 }) : undefined });
  await assert.rejects(() => rateLimited.read(), error => error.code === 'provider_unavailable'); assert.equal(rateLimited.calls.length, 2);
  const late = fixture({ metaExpiry: true, timeoutMs: 20, fetchImpl: async url => {
    if (url.pathname.endsWith('/ads')) return new Promise(resolve => setTimeout(() => resolve(Response.json({ data: [ad('11')], paging: { next: 'https://evil.invalid', cursors: { after: 'must-not-follow' } } })), 45));
  } });
  await assert.rejects(() => late.read(), error => error.code === 'provider_timeout'); const count = late.calls.length;
  await new Promise(resolve => setTimeout(resolve, 65)); assert.equal(late.calls.length, count); assert.equal(late.calls.some(call => call.url.searchParams.has('after')), false);
});
