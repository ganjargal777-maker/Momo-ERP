import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const ORG = '10000000-0000-4000-8000-000000000001', USER = '10000000-0000-4000-8000-000000000002', PRODUCT = '10000000-0000-4000-8000-000000000003', OTHER = '10000000-0000-4000-8000-000000000004', RECORD = '20000000-0000-4000-8000-000000000001';
const plain = value => JSON.parse(JSON.stringify(value));
const sources = ['marketing-model.js', 'marketing-service.js'].map(name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8'));
function fixture() {
  const calls = [], rights = new Set(['marketing.read', 'marketing.manage']);
  const client = { rpc: async (name, parameters) => { calls.push({ name, parameters: plain(parameters) }); return { data: name === 'marketing_content_list' ? { items: [row()], next_cursor: null } : { ...parameters.payload, id: RECORD, version: parameters.payload.version + 1, updated_at: '2026-12-15T01:00:00Z' }, error: null }; } };
  const auth = { client, profile: { id: USER, organizationId: ORG }, can: code => rights.has(code) };
  const window = { nexerpAuth: auth, localStorage: { getItem() { throw new Error('No browser persistence permitted'); }, setItem() { throw new Error('No browser persistence permitted'); } } };
  for (const source of sources) runInNewContext(source, { window, Date, Intl });
  const model = window.MomoMarketingModel;
  function row(productId = PRODUCT) { return { ...model.defaults(productId, USER), id: null, sku: 'SYN-001', name: 'Synthetic product', category: 'Synthetic category', sale_price: 19900, stock: null, updated_at: null }; }
  return { window, model, service: new window.MomoMarketingService(auth), auth, client, rights, calls, row };
}

test('read and manage rights are separate and denied before IO, with no browser persistence', async () => {
  const f = fixture(); f.rights.delete('marketing.manage'); assert.equal(f.service.canRead(), true); assert.equal(f.service.canManage(), false);
  assert.equal((await f.service.list()).length, 1);
  await assert.rejects(() => f.service.save(f.model.defaults(PRODUCT, USER)), error => error.code === '42501');
  assert.equal(f.calls.length, 1); f.rights.delete('marketing.read');
  await assert.rejects(() => f.service.list(), error => error.code === '42501'); assert.equal(f.calls.length, 1);
});

test('auth object, user, organization and client must stay pinned before and after awaited requests', async () => {
  const mutations = [f => { f.window.nexerpAuth = { ...f.auth }; }, f => { f.auth.profile.id = OTHER; }, f => { f.auth.profile.organizationId = OTHER; }, f => { f.auth.client = { rpc() {} }; }, f => { f.rights.delete('marketing.read'); }];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f); await assert.rejects(() => f.service.list(), error => error.code === '42501'); assert.equal(f.calls.length, 0);
    const g = fixture(); g.client.rpc = async () => { mutate(g); return { data: { items: [g.row()], next_cursor: null } }; };
    await assert.rejects(() => g.service.list(), error => error.code === '42501');
  }
});

test('list walks complete keyset pages and preserves unknown stock without leaking extra backend fields', async () => {
  const f = fixture(); f.client.rpc = async (name, parameters) => { f.calls.push({ name, parameters: plain(parameters) }); return { data: parameters.after_id === null ? { items: [{ ...f.row(), organization_id: ORG, ignored: 'private' }], next_cursor: PRODUCT } : { items: [{ ...f.row(OTHER), stock: 0 }], next_cursor: null } }; };
  const rows = await f.service.list(); assert.equal(rows.length, 2); assert.equal(rows[0].stock, null); assert.equal(rows[1].stock, 0); assert.equal('ignored' in rows[0], false); assert.equal('organization_id' in rows[0], false);
  assert.deepEqual(f.calls, [{ name: 'marketing_content_list', parameters: { after_id: null, page_size: 200, assignee_id: USER } }, { name: 'marketing_content_list', parameters: { after_id: PRODUCT, page_size: 200, assignee_id: USER } }]);
});

test('missing envelopes, malformed catalog/metadata and inconsistent pagination fail explicitly', async () => {
  for (const result of [null, {}, { items: [] }, { items: [], next_cursor: PRODUCT }, { items: [], next_cursor: 'bad-cursor' }]) {
    const f = fixture(); f.client.rpc = async () => ({ data: result }); await assert.rejects(() => f.service.list(), error => error.code === 'invalid_response');
  }
  for (const patch of [{ product_id: 'bad' }, { sku: null }, { name: '' }, { category: null }, { sale_price: null }, { sale_price: -1 }, { stock: undefined }, { stock: Infinity }, { work_status: 'bogus' }, { video_date: '2026-02-29' }, { page_names: ['x', 'x'] }, { id: RECORD, version: 0 }, { updated_at: 'nonsense' }]) {
    const f = fixture(); f.client.rpc = async () => ({ data: { items: [{ ...f.row(), ...patch }], next_cursor: null } }); await assert.rejects(() => f.service.list(), error => error.code === 'invalid_response');
  }
});

test('duplicate, out-of-order, wrong-tail and looping cursors cannot silently return a partial catalog', async () => {
  for (const make of [f => ({ items: [f.row(), f.row()], next_cursor: null }), f => ({ items: [f.row(OTHER), f.row()], next_cursor: null }), f => ({ items: [f.row()], next_cursor: OTHER })]) {
    const f = fixture(); f.client.rpc = async () => ({ data: make(f) }); await assert.rejects(() => f.service.list(), error => error.code === 'invalid_response');
  }
  const f = fixture(); f.client.rpc = async () => ({ data: { items: [f.row()], next_cursor: PRODUCT } });
  await assert.rejects(() => f.service.list(), error => error.code === 'invalid_response');
});

test('the 50,000 item bound rejects continuation instead of reporting truncated success', async () => {
  const f = fixture(); let page = 0;
  f.client.rpc = async () => {
    const rows = Array.from({ length: 200 }, (_, index) => f.row('10000000-0000-4000-8000-' + String(page * 200 + index + 1).padStart(12, '0'))); page++;
    return { data: { items: rows, next_cursor: rows.at(-1).product_id } };
  };
  await assert.rejects(() => f.service.list(), error => error.code === 'limit_reached'); assert.equal(page, 250);
});

test('save validates a complete metadata whitelist and confirms product and next version', async () => {
  const f = fixture(), payload = { ...f.model.defaults(PRODUCT, USER), page_names: [' Synthetic Page '], change_type: 'video' };
  const result = await f.service.save(payload); assert.equal(result.version, 1); assert.equal(result.id, RECORD);
  assert.deepEqual(f.calls, [{ name: 'marketing_content_save', parameters: { payload: { ...plain(f.model.validate(payload)) } } }]);
  await assert.rejects(() => f.service.save({ ...payload, stock: 100 })); assert.equal(f.calls.length, 1);
  for (const data of [{ product_id: OTHER, id: RECORD, version: 1 }, { product_id: PRODUCT, id: RECORD, version: 0 }, { product_id: PRODUCT, id: RECORD, version: 3 }, { product_id: PRODUCT, id: null, version: 1 }]) {
    f.client.rpc = async () => ({ data }); await assert.rejects(() => f.service.save(payload), error => error.code === 'invalid_response');
  }
  f.client.rpc = async () => ({ data: { product_id: PRODUCT, id: RECORD, version: 1 } }); assert.equal((await f.service.save(payload)).change_type, 'video');
});

test('stale edits, missing backend and request failures get safe distinct messages without raw SQL details', async () => {
  const messages = new Set();
  for (const code of ['40001', 'P0002', '22023', 'PGRST202', '42501']) {
    const f = fixture(); f.client.rpc = async () => ({ error: { code, message: 'secret database detail' } });
    await assert.rejects(() => f.service.save(f.model.defaults(PRODUCT, USER)), error => { messages.add(error.message); return error.code === code && !error.message.includes('secret'); });
  }
  assert.equal(messages.size, 5);
  const f = fixture(); f.client.rpc = async () => { throw new Error('secret connection data'); };
  await assert.rejects(() => f.service.list(), error => error.code === 'request_failed' && !error.message.includes('secret'));
});

test('revoked manage access during a save rejects the stale response even when read access remains', async () => {
  const f = fixture(); f.client.rpc = async () => { f.rights.delete('marketing.manage'); return { data: { product_id: PRODUCT, id: RECORD, version: 1 } }; };
  await assert.rejects(() => f.service.save(f.model.defaults(PRODUCT, USER)), error => error.code === '42501'); assert.equal(f.service.canRead(), true);
});
