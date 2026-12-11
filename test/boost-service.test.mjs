import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
const ORG = '10000000-0000-4000-8000-000000000001', USER = '10000000-0000-4000-8000-000000000002', PAGE = '10000000-0000-4000-8000-000000000003', OTHER_PAGE = '10000000-0000-4000-8000-000000000004';
const sources = ['boost-model.js', 'boost-service.js'].map(name => readFileSync(new URL(`../dist/${name}`, import.meta.url), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const calls = [], queries = [], functions = [], archives = [], memory = new Map();
  let allow = true;
  const registry = [{ id: PAGE, organization_id: ORG, external_page_id: '111', name: 'Synthetic ERP Page', is_active: true }, { id: OTHER_PAGE, organization_id: ORG, external_page_id: '222', name: 'Forbidden Page', is_active: true }];
  const response = { ok: true, data: { adAccountId: 'act_555', currency: 'USD', period: { since: '2026-12-01', until: '2026-12-10', label: 'Synthetic period' }, nextCursor: null, complete: true, ads: [{ id: '123', name: 'Synthetic ad', pageId: PAGE, externalPageId: '111', pageName: 'Provider name', spend: 20, conversations: 0, metricsState: 'ok', metaStatus: 'ACTIVE' }] } };
  class Query {
    constructor(table) { this.table = table; this.filters = []; this.operation = 'select'; queries.push(this); }
    select(columns) { this.columns = columns; return this; }
    eq(key, value) { this.filters.push([key, value]); return this; }
    insert(row) { this.operation = 'insert'; this.row = plain(row); return this; }
    delete() { this.operation = 'delete'; return this; }
    then(resolve, reject) {
      let data;
      if (this.operation === 'insert') { archives.push(this.row); data = [{ ad_id: this.row.ad_id }]; }
      else if (this.operation === 'delete') { for (let i = archives.length - 1; i >= 0; i--) if (this.filters.every(([key, value]) => archives[i][key] === value)) archives.splice(i, 1); data = []; }
      else data = archives.filter(row => this.filters.every(([key, value]) => row[key] === value)).map(row => ({ ad_id: row.ad_id }));
      return Promise.resolve({ data, error: null }).then(resolve, reject);
    }
  }
  const client = { from: table => new Query(table), rpc: async (name, parameters) => { calls.push({ name, parameters: plain(parameters) }); return { data: name === 'list_social_page_registry' ? registry : parameters.target_page === PAGE, error: null }; }, functions: { invoke: async (name, options) => { functions.push({ name, options: plain(options) }); return { data: response, error: null }; } } };
  const auth = { client, profile: { id: USER, organizationId: ORG }, can: code => allow && code === 'social_inbox.read' };
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  const window = { nexerpAuth: auth, crypto: { randomUUID }, localStorage: storage };
  for (const source of sources) runInNewContext(source, { window, URL, Date });
  return { window, auth, client, service: new window.MomoBoostService(auth, { storage }), calls, queries, functions, registry, response, archives, memory, revoke: () => { allow = false; } };
}
async function loaded(f = fixture()) { await f.service.pages(); f.ad = (await f.service.list(PAGE)).ads[0]; return f; }
function weeklyResponse(f){const ad=f.response.data.ads[0],week=period=>({adAccountId:'act_555',currency:'USD',period,ads:[ad],complete:true,nextCursor:null});f.response.data={pageId:PAGE,externalPageId:'111',adAccountId:'act_555',currency:'USD',current:week({since:'2026-12-03',until:'2026-12-09'}),previous:week({since:'2026-11-26',until:'2026-12-02'}),videosState:'not_connected',videos:[],facebookReach:{state:'not_connected',current:null,previous:null},instagramReach:{state:'missing',current:null,previous:null},notes:[]};return f;}

test('weekly read uses the same authorized gateway and rejects absent Page, wrong account and stale actor',async()=>{
  const f=weeklyResponse(fixture());await assert.rejects(()=>f.service.weekly(PAGE),error=>error.code==='page_forbidden');assert.equal(f.functions.length,0);await f.service.pages();const data=await f.service.weekly(PAGE);assert.equal(data.totals.spend.current,20);assert.equal(data.facebookReach.current,null);assert.deepEqual(f.functions[0],{name:'boost-dashboard',options:{body:{pageId:PAGE,action:'weekly-analysis'}}});await assert.rejects(()=>f.service.weekly(PAGE,{adAccountId:'act_999'}),error=>error.code==='invalid_response');
  const stale=weeklyResponse(fixture());await stale.service.pages();stale.client.functions.invoke=async()=>{stale.window.nexerpAuth={...stale.auth};return{data:stale.response};};await assert.rejects(()=>stale.service.weekly(PAGE),error=>error.code==='42501');
  const foreign=weeklyResponse(fixture());await foreign.service.pages();foreign.response.data.current.ads[0].externalPageId='222';await assert.rejects(()=>foreign.service.weekly(PAGE),error=>error.code==='invalid_response');
});

test('content-only nullable paid contract and selected Monday never become invented paid totals',async()=>{const f=weeklyResponse(fixture());await f.service.pages();f.response.data.paidState='not_connected';f.response.data.adAccountId=null;f.response.data.currency=null;for(const week of[f.response.data.current,f.response.data.previous]){week.adAccountId=null;week.currency=null;week.complete=false;week.ads=[];}const data=await f.service.weekly(PAGE,{weekStart:'2026-11-30'});assert.equal(data.totals.spend.current,null);assert.equal(data.totals.conversations.previous,null);assert.equal(data.currency,null);assert.equal(f.functions[0].options.body.weekStart,'2026-11-30');await assert.rejects(()=>f.service.weekly(PAGE,{weekStart:'2026-12-01'}));assert.equal(f.functions.length,1);f.response.data.current.ads=[{id:'123'}];await assert.rejects(()=>f.service.weekly(PAGE),error=>error.code==='invalid_response');});

test('current ERP identity and permission are required before all IO and after async loads', async () => {
  const f = fixture(); f.revoke(); await assert.rejects(() => f.service.pages(), error => error.code === '42501'); assert.equal(f.calls.length, 0);
  const g = fixture(); g.client.rpc = async () => { g.window.nexerpAuth = { ...g.auth }; return { data: g.registry }; };
  await assert.rejects(() => g.service.pages(), error => error.code === '42501');
  const h = await loaded(); h.auth.profile.organizationId = OTHER_PAGE;
  await assert.rejects(() => h.service.list(PAGE)); assert.throws(() => h.service.simulate(h.ad, 'stop'));
});

test('Page discovery reuses current registry and independently filters Page read grants', async () => {
  const f = fixture(), pages = await f.service.pages(); assert.equal(pages.length, 1); assert.equal(pages[0].id, PAGE);
  assert.equal(f.calls.filter(call => call.name === 'can_access_social_page').length, 2);
  await assert.rejects(() => f.service.list(OTHER_PAGE), error => error.code === 'page_forbidden'); assert.equal(f.functions.length, 0);
});

test('list invokes only read-only gateway and binds Page/account/currency observations', async () => {
  const f = await loaded();
  assert.deepEqual(f.functions[0], { name: 'boost-dashboard', options: { body: { pageId: PAGE } } });
  assert.equal(f.ad.pageName, 'Synthetic ERP Page'); assert.equal(f.ad.conversations, 0); assert.equal(f.ad.costPerConversation, null);
  await f.service.list(PAGE, { adAccountId: 'act_555', cursor: 'page-two' });
  assert.deepEqual(f.functions[1].options.body, { pageId: PAGE, adAccountId: 'act_555', cursor: 'page-two' });
  await assert.rejects(() => f.service.list(PAGE, { adAccountId: 'https://provider.invalid' }));
});

test('wrong Page, external Page, account, partial cursor contract and duplicates reject data', async () => {
  for (const change of [data => { data.ads[0].pageId = OTHER_PAGE; }, data => { data.ads[0].externalPageId = '222'; }, data => { data.adAccountId = 'act_999'; }, data => { data.complete = false; }, data => { data.ads.push({ ...data.ads[0] }); }]) {
    const f = fixture(); await f.service.pages(); change(f.response.data); await assert.rejects(() => f.service.list(PAGE, { adAccountId: 'act_555' }), error => error.code === 'invalid_response');
    assert.equal(f.service.verifiedAds.size, 0);
  }
});

test('provider response limit accepts more than 500 ads and rejects more than 5000', async () => {
  const f = fixture(); await f.service.pages(); const template = f.response.data.ads[0];
  f.response.data.ads = Array.from({ length: 501 }, (_, index) => ({ ...template, id: String(index + 1) }));
  assert.equal((await f.service.list(PAGE)).ads.length, 501);
  f.response.data.ads = Array.from({ length: 5001 }, (_, index) => ({ ...template, id: String(index + 1) }));
  await assert.rejects(() => f.service.list(PAGE), error => error.code === 'invalid_response');
});

test('period dates must be exact real calendar days in chronological order', async () => {
  for (const period of [{ since: '2026-02-29', until: '2026-03-01' }, { since: '2026-04-31', until: '2026-05-01' }, { since: '2026-01-01', until: '2026-13-01' }, { since: '2026-12-01', until: '2026-11-30' }, { since: '2026-1-01', until: '2026-01-31' }]) {
    const f = fixture(); await f.service.pages(); f.response.data.period = period;
    await assert.rejects(() => f.service.list(PAGE), error => error.code === 'invalid_response');
    assert.equal(f.service.verifiedAds.size, 0);
  }
  const leap = fixture(); await leap.service.pages(); leap.response.data.period = { since: '2024-02-29', until: '2024-03-01' };
  assert.equal((await leap.service.list(PAGE)).period.since, '2024-02-29');
});

test('provider/transport failures are distinct errors without exposing raw tokens', async () => {
  const f = fixture(); await f.service.pages();
  f.client.functions.invoke = async () => ({ data: { ok: false, error: { code: 'connection_unavailable', message: 'secret-token' } } });
  await assert.rejects(() => f.service.list(PAGE), error => error.code === 'connection_unavailable' && !error.message.includes('secret'));
  f.client.functions.invoke = async () => { throw new Error('secret-token'); };
  await assert.rejects(() => f.service.list(PAGE), error => !error.message.includes('secret'));
});

test('permission, provider, timeout, authorization and binding failures have distinct safe messages', async () => {
  const codes = ['provider_permission_denied', 'provider_unavailable', 'provider_timeout', 'authorization_unavailable', 'invalid_provider_response', 'page_binding_changed'];
  const messages = new Set();
  for (const code of codes) {
    const f = fixture(); await f.service.pages();
    f.client.functions.invoke = async () => ({ data: { ok: false, error: { code, message: 'secret provider details' } } });
    await assert.rejects(() => f.service.list(PAGE), error => { messages.add(error.message); return error.code === code && !error.message.includes('secret'); });
  }
  assert.equal(messages.size, codes.length);
});

test('in-flight old-user boost results cannot populate verified ad state', async () => {
  const f = fixture(); await f.service.pages();
  f.client.functions.invoke = async () => { f.window.nexerpAuth = { ...f.auth }; return { data: f.response }; };
  await assert.rejects(() => f.service.list(PAGE), error => error.code === '42501');
  assert.equal(f.service.verifiedAds.size, 0);
});

test('archive insert/read/delete are isolated by actor, organization, Page and account', async () => {
  const f = await loaded(); await f.service.setArchived(f.ad, true);
  assert.deepEqual(f.archives, [{ organization_id: ORG, user_id: USER, page_id: PAGE, ad_account_id: 'act_555', ad_id: '123' }]);
  assert.deepEqual(plain(await f.service.listArchives(PAGE, 'act_555')), ['123']);
  assert.deepEqual(plain(await f.service.listArchives(PAGE, 'act_777')), []);
  await f.service.setArchived(f.ad, false); assert.equal(f.archives.length, 0);
  for (const query of f.queries.filter(q => q.operation !== 'insert')) for (const pair of [['organization_id', ORG], ['user_id', USER], ['page_id', PAGE]]) assert.ok(query.filters.some(([key, value]) => key === pair[0] && value === pair[1]));
  assert.equal(f.functions.length, 1, 'archive operations never call Meta gateway');
  await assert.rejects(() => f.service.setArchived({ ...f.ad, id: '456' }, true));
});

test('silent archive denial cannot report success, and raw database errors stay private', async () => {
  const f = await loaded(); f.client.from = () => { const q = { select: () => q, insert: () => q, eq: () => q, then: done => Promise.resolve({ data: [], error: null }).then(done) }; return q; };
  await assert.rejects(() => f.service.setArchived(f.ad, true), error => error.code === 'archive_unconfirmed');
  f.client.from = () => { const q = { select: () => q, insert: () => q, eq: () => q, then: done => Promise.resolve({ error: { code: '42501', message: 'secret SQL' } }).then(done) }; return q; };
  await assert.rejects(() => f.service.setArchived(f.ad, true), error => error.code === '42501' && !error.message.includes('secret'));
});

test('improve/stop simulations write only scoped local records and preserve Meta state', async () => {
  const f = await loaded(), before = { queries: f.queries.length, functions: f.functions.length, rpc: f.calls.length };
  const improve = f.service.simulate(f.ad, 'improve', { offer: 'Synthetic offer', budget: 30, durationDays: 7 });
  const stop = f.service.simulate(f.ad, 'stop');
  assert.equal(improve.simulationOnly, true); assert.equal(stop.metaStatusUnchanged, true); assert.equal(f.ad.metaStatus, 'ACTIVE');
  assert.equal(f.service.listSimulations(PAGE, 'act_555').length, 2); assert.equal(f.service.listSimulations(PAGE, 'act_777').length, 0);
  assert.match([...f.memory.keys()][0], new RegExp([ORG, USER, PAGE, 'act_555'].join(':')));
  assert.deepEqual({ queries: f.queries.length, functions: f.functions.length, rpc: f.calls.length }, before);
  f.service.deleteSimulation(PAGE, 'act_555', improve.id); assert.equal(f.service.listSimulations(PAGE, 'act_555').length, 1);
  assert.throws(() => f.service.simulate(f.ad, 'publish')); assert.throws(() => f.service.simulate(f.ad, 'improve', { offer: '', budget: 1, durationDays: 2 }));
  f.revoke(); assert.throws(() => f.service.deleteSimulation(PAGE, 'act_555', stop.id), error => error.code === '42501');
});

test('corrupt or disabled local storage is explicit and never treated as an empty successful trial', async () => {
  const f = await loaded(), key = f.service.simulationKey(PAGE, 'act_555'); f.memory.set(key, 'bad-json');
  assert.throws(() => f.service.listSimulations(PAGE, 'act_555'), error => error.code === 'storage_unavailable');
  f.memory.set(key, '[]'); f.service.storage = { getItem: () => '[]', setItem: () => { throw new Error('quota'); } };
  assert.throws(() => f.service.simulate(f.ad, 'stop'), error => error.code === 'storage_unavailable');
});
