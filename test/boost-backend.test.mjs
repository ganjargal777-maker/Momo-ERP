import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoostDashboardHandler } from '../supabase/functions/boost-dashboard/handler.mjs';
import { BoostMetaProviderError } from '../supabase/functions/boost-dashboard/meta-provider.mjs';

const userId = '10000000-0000-4000-8000-000000000001';
const organizationId = '10000000-0000-4000-8000-000000000002';
const pageId = '10000000-0000-4000-8000-000000000003';
const foreignPageId = '10000000-0000-4000-8000-000000000004';
const page = { id: pageId, organization_id: organizationId, external_page_id: '123456', name: 'ERP Page нэр', is_active: true };
const ad = (id, values = {}) => ({ id, name: 'Synthetic ad', pageId, externalPageId: page.external_page_id, pageName: 'Untrusted upstream name', metaStatus: 'ACTIVE',
  spend: 0, conversations: 0, metricsState: 'ok', originalPost: { id: '123456_456789', text: 'Synthetic post', url: 'https://www.facebook.com/123456/posts/456789?access_token=SHOULD_NOT_SURVIVE' },
  budget: 5, durationDays: 7, budgetBasis: 'daily', budgetCurrency: 'USD', ...values });
const dashboard = (ads = [ad('111')]) => ({ adAccountId: 'act_123', currency: 'USD', period: { since: '2026-12-03', until: '2026-12-09', label: 'Сүүлийн 7 хоног' }, ads, nextCursor: null, complete: true });

function fixture(options = {}) {
  const calls = [], providerCalls = [], networkCalls = [], sdkCalls = [];
  let pageReads = 0, profileReads = 0;
  const config = { SUPABASE_URL: 'https://syntheticproject.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_synthetic_only_123456', BOOST_ALLOWED_ORIGINS: 'http://127.0.0.1:4173', ...options.env };
  const client = {
    auth: { getUser: async jwt => { calls.push(['getUser', jwt]); return options.auth ?? { data: { user: { id: userId } }, error: null }; } },
    from(table) {
      calls.push(['from', table]);
      return { select(fields) { calls.push(['select', fields]); return this; }, eq(key, value) { calls.push(['eq', key, value]); return this; },
        async single() { profileReads++; return (typeof options.profile === 'function' ? options.profile(profileReads) : options.profile) ?? { data: { id: userId, organization_id: organizationId, status: 'active' }, error: null }; } };
    },
    async rpc(name, args) {
      calls.push(['rpc', name, args]);
      if (options.rpc) { const result = options.rpc(name, args); if (result !== undefined) return result; }
      if (name === 'get_social_page_context') {
        pageReads++; const { name: _name, ...context } = options.page?.(pageReads) ?? page;
        return { data: context, error: null }; // Actual ERP RPC omits display name.
      }
      if (name === 'list_social_page_registry') return { data: options.registry ?? [options.page?.(pageReads) ?? page], error: null };
      return { data: true, error: null };
    },
  };
  const handler = createBoostDashboardHandler({ env: name => config[name], timeoutMs: options.timeoutMs ?? 1000,
    now: options.now ?? (()=>Date.parse('2026-12-10T04:00:00Z')),paidTimeoutMs:options.paidTimeoutMs??400,
    createClient: (...args) => { sdkCalls.push(args); return client; },
    fetchImpl: async (...args) => { networkCalls.push(args); if (options.fetchImpl) return options.fetchImpl(...args); throw new Error('Network unavailable in isolated fixture'); },
    ...(options.useDefaultProvider ? {} : { readDashboard: async input => { providerCalls.push(input); if (options.readDashboard) return options.readDashboard(input); return options.data ?? dashboard(); } }),
    ...(options.readWeeklyContent ? { readWeeklyContent: options.readWeeklyContent } : {}),
  });
  const request = (body = { pageId }, init = {}) => new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic.jwt.token', 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173', ...init.headers }, body: JSON.stringify(body), ...init,
  });
  const run = async (body, init) => { const response = await handler(request(body, init)); return { response, body: await response.json() }; };
  return { handler, request, run, calls, providerCalls, networkCalls, sdkCalls };
}

test('weekly analysis reuses Page-authorized reads for adjacent seven-day periods without inventing content metrics',async()=>{
  const f=fixture({readDashboard:async({weekOffset=0})=>({...dashboard(),period:weekOffset?{since:'2026-11-26',until:'2026-12-02',label:'Previous'}:dashboard().period})});
  const {response,body}=await f.run({pageId,action:'weekly-analysis'});assert.equal(response.status,200);
  assert.equal(f.providerCalls.length,2);assert.equal(f.providerCalls[1].weekOffset,1);assert.equal(f.providerCalls[1].adAccountId,'act_123');
  assert.equal(body.data.pageId,pageId);assert.equal(body.data.videosState,'not_connected');assert.deepEqual(body.data.videos,[]);
  assert.deepEqual(body.data.facebookReach,{state:'not_connected',current:null,previous:null});assert.equal(body.data.instagramReach.current,null);
  assert.equal(f.calls.filter(call=>call[0]==='rpc'&&call[1]==='can_access_social_page').length,4);assert.equal(f.networkCalls.length,0);
});

test('weekly analysis rechecks revoked Page rights before second read and after waiting',async()=>{
  for(const allowedChecks of [1,2]){let count=0;const f=fixture({rpc:name=>name==='can_access_social_page'?{data:++count<=allowedChecks}:undefined,
    readDashboard:async({weekOffset=0})=>({...dashboard(),period:weekOffset?{since:'2026-11-26',until:'2026-12-02',label:'Previous'}:dashboard().period})});
    const result=await f.run({pageId,action:'weekly-analysis'});assert.equal(result.response.status,403);assert.equal(result.body.data,undefined);assert.equal(f.providerCalls.length,allowedChecks);}
});

test('weekly period/account mismatches fail closed and invalid current account never starts previous read',async()=>{
  const wrongAccount=fixture({data:{...dashboard(),adAccountId:'act_999'}});const unknown=await wrongAccount.run({pageId,adAccountId:'act_123',action:'weekly-analysis'});assert.equal(unknown.response.status,200);assert.equal(unknown.body.data.adAccountId,null);assert.equal(unknown.body.data.currency,null);assert.equal(unknown.body.data.paidState,'not_connected');assert.equal(wrongAccount.providerCalls.length,1);
  const gap=fixture({readDashboard:async()=>dashboard()});assert.equal((await gap.run({pageId,action:'weekly-analysis'})).response.status,502);
});

test('optional verified content adapter requires Page/time binding and strips unknown fields',async()=>{
  const content={pageId,externalPageId:page.external_page_id,since:'2026-12-07',until:'2026-12-09',previousSince:'2026-11-30',previousUntil:'2026-12-02',videosState:'complete',videos:[{pageId,externalPageId:page.external_page_id,id:'123456_22',platform:'facebook',title:'Synthetic video',publishedDate:'2026-12-08',publishedAt:'2026-12-08T04:00:00Z',reach:12,views:20,token:'DO_NOT_EXPOSE'}],facebookReach:{state:'ok',current:100,previous:0},instagramReach:{state:'missing',current:null,previous:null},token:'DO_NOT_EXPOSE'};
  const make=readWeeklyContent=>fixture({readWeeklyContent,readDashboard:async({weekOffset=0})=>({...dashboard(),period:weekOffset?{since:'2026-11-26',until:'2026-12-02',label:'Previous'}:dashboard().period})});
  const good=await make(async()=>content).run({pageId,action:'weekly-analysis'});assert.equal(good.response.status,200);assert.equal(good.body.data.videos[0].reach,12);assert.ok(!JSON.stringify(good.body).includes('DO_NOT_EXPOSE'));
  for(const patch of [{pageId:foreignPageId},{since:'2026-12-01'},{videos:[{...content.videos[0],pageId:foreignPageId}]},{facebookReach:{state:'ok',current:null,previous:0}}])assert.equal((await make(async()=>({...content,...patch})).run({pageId,action:'weekly-analysis'})).response.status,502);
});

test('Page-only weekly analytics retain authenticated content without inventing paid account/currency/zero',async()=>{
  let contentReads=0;const f=fixture({readDashboard:async()=>{throw new BoostMetaProviderError('provider_permission_denied');},readWeeklyContent:async({currentPeriod,previousPeriod,timezone})=>{contentReads++;assert.equal(timezone,'Asia/Ulaanbaatar');return{pageId,externalPageId:page.external_page_id,since:currentPeriod.since,until:currentPeriod.until,previousSince:previousPeriod.since,previousUntil:previousPeriod.until,videosState:'partial',videos:[],previousVideos:[],facebookReach:{state:'missing',current:null,previous:null},instagramReach:{state:'ok',current:40,previous:20,metric:'reach'},notes:['Synthetic content-only']};}});
  const result=await f.run({pageId,action:'weekly-analysis'});assert.equal(result.response.status,200);const data=result.body.data;assert.equal(data.adAccountId,null);assert.equal(data.currency,null);assert.equal(data.paidState,'not_connected');assert.equal(data.current.complete,false);assert.equal(data.current.ads.length,0);assert.equal(data.instagramReach.current,40);assert.equal(data.contentWindow.since,'2026-12-07');assert.equal(data.previousContentWindow.until,'2026-12-02');assert.equal(contentReads,1);
  let blockedReads=0;const denied=fixture({rpc:name=>name==='can_access_social_page'?{data:false}:undefined,readWeeklyContent:async()=>{blockedReads++;return null;}});assert.equal((await denied.run({pageId,action:'weekly-analysis'})).response.status,403);assert.equal(denied.providerCalls.length,0);assert.equal(blockedReads,0);
});

test('default content factory uses bound Page token when paid provider is absent, but PageDENY starts zero HTTP',async()=>{
  const env={BOOST_META_CONTENT_BINDINGS_JSON:JSON.stringify([{organizationId,pageId,externalPageId:page.external_page_id,pageTokenSecretName:'BOOST_META_PAGE_ACCESS_TOKEN_TEST'}]),BOOST_META_PAGE_ACCESS_TOKEN_TEST:'SYNTHETIC_PAGE_TOKEN_ONLY',META_APP_ID:'999111',META_APP_SECRET:'SYNTHETIC_APP_SECRET'};
  const options={env,readDashboard:async()=>{throw new BoostMetaProviderError('connection_unavailable');},fetchImpl:async(input,init)=>{const url=new URL(input);assert.equal(init.method,'GET');assert.equal(url.origin,'https://graph.facebook.com');if(url.pathname.endsWith('/debug_token'))return Response.json({data:{app_id:'999111',type:'PAGE',is_valid:true,scopes:['pages_read_engagement','read_insights'],expires_at:0,data_access_expires_at:0}});if(url.pathname.endsWith('/me'))return Response.json({id:page.external_page_id});if(url.pathname.endsWith('/published_posts'))return Response.json({data:[]});throw Error('Unexpected fakeMeta request');}};
  const f=fixture(options),result=await f.run({pageId,action:'weekly-analysis'});assert.equal(result.response.status,200);assert.equal(result.body.data.paidState,'not_connected');assert.equal(result.body.data.adAccountId,null);assert.equal(result.body.data.facebookReach.code,'unsupported');assert.equal(result.body.data.videosState,'partial');assert.equal(f.networkCalls.length,3);
  const denied=fixture({...options,rpc:name=>name==='can_access_social_page'?{data:false}:undefined});assert.equal((await denied.run({pageId,action:'weekly-analysis'})).response.status,403);assert.equal(denied.networkCalls.length,0);
});

test('missing both providers is honest no-data; a paid timeout yields bounded partial content without late reads',async()=>{
  const none=fixture({readDashboard:async()=>{throw new BoostMetaProviderError('connection_unavailable');}});const empty=await none.run({pageId,action:'weekly-analysis'});assert.equal(empty.response.status,200);assert.equal(empty.body.data.adAccountId,null);assert.equal(empty.body.data.videosState,'not_connected');assert.equal(empty.body.data.facebookReach.current,null);
  let release,content=0;const slow=fixture({paidTimeoutMs:15,readDashboard:async()=>new Promise(resolve=>release=resolve),readWeeklyContent:async()=>{content++;return null;}});const result=await slow.run({pageId,action:'weekly-analysis'});assert.equal(result.response.status,200);assert.equal(result.body.data.paidState,'not_connected');assert.equal(content,1);release(dashboard());await new Promise(resolve=>setTimeout(resolve,15));assert.equal(slow.providerCalls.length,1);
});

test('calendar week selector rejects non-Monday/future/out-of-bound input and Monday early state is pending',async()=>{
  for(const weekStart of['2026-12-08','2026-12-14','2026-08-31','2026-02-30']){const f=fixture();assert.equal((await f.run({pageId,action:'weekly-analysis',weekStart})).response.status,400);assert.equal(f.providerCalls.length,0);}
  const monday=fixture({now:()=>Date.parse('2026-12-07T04:00:00Z')});const pending=await monday.run({pageId,action:'weekly-analysis'});assert.equal(pending.response.status,200);assert.equal(pending.body.data.status,'pending');assert.equal(pending.body.data.current.period.until,null);assert.equal(pending.body.data.currency,null);assert.equal(monday.providerCalls.length,0);
});

test('MOMO gateway verifies employee and Page, passes only verified context to reader, and preserves zero/missing/API error', async () => {
  const data = dashboard([ad('111'), ad('112', { spend: 18, conversations: null, metricsState: 'missing' }), ad('113', { spend: null, conversations: null, metricsState: 'error', metricsError: 'unsafe credential' })]);
  const f = fixture({ data }); const { response, body } = await f.run({ pageId, adAccountId: 'act_123' });
  assert.equal(response.status, 200); assert.equal(body.ok, true);
  assert.deepEqual(body.data.ads.map(row => [row.spend, row.conversations, row.metricsState]), [[0, 0, 'ok'], [18, null, 'missing'], [null, null, 'error']]);
  assert.equal(body.data.ads[0].pageName, page.name); assert.equal(body.data.ads[0].budgetBasis, 'daily'); assert.equal(body.data.ads[0].budgetCurrency, 'USD');
  assert.equal(body.data.ads[0].originalPost.url, 'https://www.facebook.com/123456/posts/456789');
  assert.equal(body.data.ads[2].metricsError, 'Meta API-аас хэмжүүрийг уншиж чадсангүй.');
  const input = f.providerCalls[0]; assert.equal(input.page.name, page.name); assert.equal(input.page.organization_id, organizationId); assert.equal(input.adAccountId, 'act_123'); assert.ok(input.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(input).sort(), ['adAccountId', 'page', 'signal']);
  assert.equal(f.networkCalls.length, 0); assert.ok(!JSON.stringify(input).includes('synthetic.jwt.token')); assert.ok(!JSON.stringify(body).includes('synthetic.jwt.token'));
  assert.equal(f.calls.filter(call => call[0] === 'rpc' && call[1] === 'get_social_page_context').length, 2);
  assert.equal(response.headers.get('Cache-Control'), 'no-store'); assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://127.0.0.1:4173');
});

test('complete empty inventory is success, and secret/unknown provider fields cannot reach the browser', async () => {
  const empty = await fixture({ data: dashboard([]) }).run(); assert.equal(empty.response.status, 200); assert.deepEqual(empty.body.data.ads, []);
  const f = fixture({ data: { ...dashboard([ad('111', { token: 'META_SECRET', originalPost: { id: null, text: null, url: 'https://evil.invalid/steal' } })]), access_token: 'META_SECRET', tokenSecretName: 'PRIVATE_REFERENCE' } });
  const { body } = await f.run(); assert.equal(body.data.ads[0].originalPost.url, null); assert.ok(!JSON.stringify(body).includes('META_SECRET')); assert.equal(body.data.tokenSecretName, undefined);
});

test('real-shaped context uses matching authorized registry name and rejects missing/foreign/duplicate mappings', async () => {
  const f = fixture(); assert.equal((await f.run()).body.data.ads[0].pageName, page.name);
  assert.equal(f.calls.filter(call => call[0] === 'rpc' && call[1] === 'list_social_page_registry').length, 2);
  for (const registry of [[], [{ ...page, organization_id: foreignPageId }], [{ ...page, external_page_id: '999' }], [page, page]]) assert.equal((await fixture({ registry }).run()).response.status, 403);
});

test('invalid, anonymous and inactive ERP users cannot reach the Meta reader', async t => {
  for (const [name, options, status] of [
    ['bad token', { auth: { data: { user: null }, error: { message: 'SECRET' } } }, 401],
    ['anonymous account', { auth: { data: { user: { id: userId, is_anonymous: true } }, error: null } }, 401],
    ['disabled profile', { profile: { data: { id: userId, organization_id: organizationId, status: 'disabled' }, error: null } }, 403],
    ['mismatched profile', { profile: { data: { id: foreignPageId, organization_id: organizationId, status: 'active' }, error: null } }, 403],
  ]) await t.test(name, async () => { const f = fixture(options); const result = await f.run(); assert.equal(result.response.status, status); assert.equal(f.providerCalls.length, 0); assert.equal(f.networkCalls.length, 0); assert.ok(!JSON.stringify(result.body).includes('SECRET')); });
});

test('global permission, Page ownership and active Page are authoritative', async t => {
  for (const [name, options] of [
    ['global permission', { rpc: name => name === 'has_permission' ? { data: false } : undefined }],
    ['Page permission', { rpc: name => name === 'can_access_social_page' ? { data: false } : undefined }],
    ['foreign Page', { page: () => ({ ...page, id: foreignPageId }) }],
    ['foreign organization', { page: () => ({ ...page, organization_id: foreignPageId }) }],
    ['inactive Page', { page: () => ({ ...page, is_active: false }) }],
  ]) await t.test(name, async () => { const f = fixture(options); assert.equal((await f.run()).response.status, 403); assert.equal(f.providerCalls.length, 0); });
});

test('Page permission revocation or changed binding during the Meta wait discards stale data', async () => {
  let checks = 0;
  const revoked = fixture({ rpc: name => name === 'can_access_social_page' ? { data: ++checks === 1 } : undefined });
  assert.equal((await revoked.run()).response.status, 403); assert.equal(revoked.providerCalls.length, 1);
  const changed = fixture({ page: count => count === 1 ? page : { ...page, external_page_id: '999999' } });
  assert.equal((await changed.run()).response.status, 409);
  for (const after of [{ id: userId, organization_id: organizationId, status: 'disabled' }, { id: userId, organization_id: foreignPageId, status: 'active' }]) {
    const changedProfile = fixture({ profile: count => ({ data: count === 1 ? { id: userId, organization_id: organizationId, status: 'active' } : after, error: null }) });
    const result = await changedProfile.run(); assert.equal(result.response.status, 403); assert.equal(result.body.data, undefined); assert.equal(changedProfile.providerCalls.length, 1);
  }
});

test('Meta mutations, arbitrary endpoints, credential references and callback injection are rejected before reader', async t => {
  for (const body of [{ pageId, action: 'stop' }, { pageId, action: 'publish' }, { pageId, action: 'delete' }, { pageId, url: 'https://evil.invalid' },
    { pageId, tokenSecretName: 'BOOST_META_ACCESS_TOKEN_FOREIGN' }, { pageId, readDashboard: 'callback' }, { pageId, adAccountId: '123' }, { pageId: '123' }, { pageId, cursor: 'nonempty' }, { pageId, actorId: userId }]) {
    await t.test(JSON.stringify(body), async () => { const f = fixture(); assert.equal((await f.run(body)).response.status, 400); assert.equal(f.providerCalls.length, 0); assert.equal(f.networkCalls.length, 0); });
  }
});

test('missing MOMO Meta server binding returns explicit 503; privileged public SDK keys are refused', async () => {
  const missing = fixture({ useDefaultProvider: true }); const result = await missing.run();
  assert.equal(result.response.status, 503); assert.equal(result.body.error.code, 'connection_unavailable'); assert.equal(missing.networkCalls.length, 0);
  const secret = fixture({ env: { SUPABASE_ANON_KEY: 'sb_secret_forbidden' } }); assert.equal((await secret.run()).response.status, 503); assert.equal(secret.sdkCalls.length, 0);
});

test('reader errors use whitelisted code/status/messages; raw SDK or forged errors expose no secret', async () => {
  for (const code of ['connection_unavailable', 'provider_permission_denied', 'provider_unavailable', 'provider_timeout']) {
    const f = fixture({ readDashboard: async () => { throw new BoostMetaProviderError(code); } }); const result = await f.run();
    assert.equal(result.body.error.code, code); assert.equal(result.response.status, { connection_unavailable: 503, provider_permission_denied: 403, provider_unavailable: 502, provider_timeout: 504 }[code]);
  }
  const raw = fixture({ readDashboard: async () => { throw Object.assign(new Error('META_CREDENTIAL'), { code: 'connection_unavailable', status: 200 }); } });
  const result = await raw.run(); assert.equal(result.response.status, 502); assert.equal(result.body.error.code, 'provider_unavailable'); assert.ok(!JSON.stringify(result.body).includes('META_CREDENTIAL'));
});

test('cross-Page/account, duplicates, invalid metrics and incomplete inventory are never accepted', async t => {
  for (const data of [{ ...dashboard(), adAccountId: 'act_999' }, dashboard([ad('111', { pageId: foreignPageId })]), dashboard([ad('111', { externalPageId: '999' })]),
    dashboard([ad('111'), ad('111')]), dashboard([ad('111', { spend: '0' })]), dashboard([ad('111', { spend: -1 })]), dashboard([ad('111', { conversations: 0.5 })]),
    dashboard([ad('111', { conversations: null, metricsState: 'ok' })]), { ...dashboard(), complete: false }, { ...dashboard(), nextCursor: 'untrusted' },
    { ...dashboard(), period: { since: '2026-02-30', until: '2026-12-09', label: 'bad' } }, dashboard([ad('111', { budgetCurrency: 'MNT' })])]) {
    await t.test(JSON.stringify(data).slice(0, 70), async () => { const result = await fixture({ data }).run({ pageId, adAccountId: 'act_123' }); assert.equal(result.response.status, 502); assert.equal(result.body.data, undefined); });
  }
});

test('gateway deadline aborts a hanging reader and incoming body stream', async () => {
  let aborted = false;
  const f = fixture({ timeoutMs: 20, readDashboard: async ({ signal }) => { signal.addEventListener('abort', () => { aborted = true; }); return new Promise(() => {}); } });
  assert.equal((await f.run()).response.status, 504); assert.equal(aborted, true);
  let cancelled = false;
  const streaming = fixture({ timeoutMs: 20 });
  const request = new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard', { method: 'POST', duplex: 'half', headers: { Authorization: 'Bearer synthetic.jwt.token', 'Content-Type': 'application/json' },
    body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"pageId":')); }, cancel() { cancelled = true; } }) });
  assert.equal((await streaming.handler(request)).status, 504); assert.equal(cancelled, true); assert.equal(streaming.providerCalls.length, 0);
});

test('request size, CORS, HTTP method and JSON content type fail closed', async () => {
  const f = fixture(); assert.equal((await f.run({ pageId, extra: 'x'.repeat(9000) })).response.status, 413);
  const wrong = await f.handler(new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard', { method: 'OPTIONS', headers: { Origin: 'https://evil.invalid' } })); assert.equal(wrong.status, 403); assert.equal(wrong.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await f.handler(new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:4173' } }))).status, 204);
  assert.equal((await f.handler(new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard'))).status, 405);
  assert.equal((await f.handler(new Request('https://syntheticproject.supabase.co/functions/v1/boost-dashboard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))).status, 401);
  assert.equal((await f.run({ pageId }, { headers: { Authorization: 'Bearer synthetic.jwt.token', 'Content-Type': 'text/plain' } })).response.status, 415);
});

test('default MOMO reader connects directly to Meta using server-bound Meta bearer, never ERP JWT', async () => {
  const token = 'SYNTHETIC_MOMO_META_TOKEN', secret = 'SYNTHETIC_MOMO_APP_SECRET';
  const f = fixture({ useDefaultProvider: true, env: { BOOST_META_BINDINGS_JSON: JSON.stringify([{ organizationId, pageId, externalPageId: page.external_page_id, adAccountId: 'act_123', tokenSecretName: 'BOOST_META_ACCESS_TOKEN_GATEWAY_TEST', expiresAt: Date.now() + 3600000 }]), BOOST_META_ACCESS_TOKEN_GATEWAY_TEST: token, META_APP_SECRET: secret },
    fetchImpl: async (input, init) => {
      const url = new URL(input); assert.equal(url.origin, 'https://graph.facebook.com'); assert.equal(init.method, 'GET');
      assert.equal(init.headers.Authorization, 'Bearer ' + token); assert.ok(!JSON.stringify([url.href, init.headers]).includes('synthetic.jwt.token'));
      assert.equal(url.searchParams.has('access_token'), false); assert.equal(url.searchParams.get('appsecret_proof').length, 64);
      if (url.pathname === '/v26.0/me/adaccounts') return Response.json({ data: [{ id: 'act_123', name: 'SYNTHETIC account', account_status: 1 }] });
      if (url.pathname === '/v26.0/act_123') return Response.json({ id: 'act_123', name: 'SYNTHETIC account', account_status: 1, currency: 'USD', timezone_name: 'Asia/Ulaanbaatar' });
      if (url.pathname.endsWith('/ads')) return Response.json({ data: [{ id: '111', name: 'SYNTHETIC ad', effective_status: 'ACTIVE', creative: { actor_id: page.external_page_id, body: 'SYNTHETIC post' } }] });
      const period = JSON.parse(url.searchParams.get('time_range')); return Response.json({ data: [{ ad_id: '111', spend: '0', date_start: period.since, date_stop: period.until, actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '0' }] }] });
    } });
  const result = await f.run(); assert.equal(result.response.status, 200); assert.equal(result.body.data.ads[0].pageName, page.name); assert.equal(result.body.data.ads[0].spend, 0); assert.equal(result.body.data.ads[0].conversations, 0);
  assert.equal(f.networkCalls.length, 4); assert.equal(f.providerCalls.length, 0);
  for (const value of [token, secret, 'synthetic.jwt.token', 'BOOST_META_ACCESS_TOKEN_GATEWAY_TEST']) assert.ok(!JSON.stringify(result.body).includes(value));
});
