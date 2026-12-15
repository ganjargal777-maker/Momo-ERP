import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const org = '10000000-0000-4000-8000-000000000001';
const actor = '10000000-0000-4000-8000-000000000002';
const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const product = (n, name = `Product ${n}`, sku = `SKU-${n}`) => ({ id: id(n), organization_id: org, name, sku, is_active: true, created_at: '2026-12-14T08:00:00Z' });
function setup({ permissions = ['social_inbox.read', 'products.read'], read = () => ({ data: [], count: 0, error: null }) } = {}) {
  const calls = [], window = {}, context = vm.createContext({ window, URL, Intl, Date });
  vm.runInContext(readFileSync(new URL('../dist/boost-model.js', import.meta.url), 'utf8'), context);
  vm.runInContext(readFileSync(new URL('../dist/boost-service.js', import.meta.url), 'utf8'), context);
  const grants = new Set(permissions);
  const auth = { profile: { id: actor, organization_id: org }, can: code => grants.has(code), client: {
    from(table) {
      assert.equal(table, 'products');
      const call = { table, filters: [] }; calls.push(call);
      const query = {
        select(columns, options) { call.columns = columns; call.options = options; return query; },
        eq(key, value) { call.filters.push([key, value]); return query; },
        order(key, options) { call.order = [key, options]; return query; },
        range(from, to) { call.range = [from, to]; return Promise.resolve().then(() => read(call, calls.length)); },
      };
      return query;
    },
    functions: { invoke() { assert.fail('Product display must not invoke a Meta function'); } },
  } };
  window.nexerpAuth = auth;
  return { window, auth, grants, calls, model: window.MomoBoostModel, service: new window.MomoBoostService(auth) };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('explicit product code matches despite different ad title; price/phone alone do not', () => {
  const { model } = setup(), catalog = [product(1, 'Саван', '1999')];
  assert.deepEqual(plain(model.matchProduct({ name: 'Campaign', originalPost: { text: 'Үнэ: 1999₮ Утас: 19999999\n🔢Барааны код: 1999.' } }, catalog)), {
    state: 'matched', product: { id: id(1), name: 'Саван', sku: '1999', createdAt: '2026-12-14T08:00:00Z' }, basis: 'sku',
  });
  assert.equal(model.matchProduct({ name: 'Campaign', originalPost: { text: 'Үнэ: 1999₮, Утас: 19999999' } }, catalog).state, 'unmatched');
});

test('only a unique exact normalized name matches; fuzzy titles remain unverified', () => {
  const { model } = setup(), catalog = [product(1, 'Хуурай   ШАМПУНЬ')];
  assert.equal(model.matchProduct({ name: ' хуурай шампунь ' }, catalog).basis, 'name');
  assert.equal(model.matchProduct({ name: 'Хуурай шампунь 2' }, catalog).state, 'unmatched');
  assert.equal(model.matchProduct({ name: 'Шампунь' }, catalog).state, 'unmatched');
});

test('duplicate catalog names or codes never silently select one product', () => {
  const { model } = setup();
  assert.equal(model.matchProduct({ name: 'Саван' }, [product(1, 'Саван'), product(2, 'Саван')]).state, 'ambiguous');
  assert.equal(model.matchProduct({ name: 'Campaign', originalPost: { text: 'SKU: AB-2' } }, [product(1, 'A', 'ab-2'), product(2, 'B', 'AB-2')]).state, 'ambiguous');
});

test('conflicting SKU/name evidence or multiple labelled products stays ambiguous', () => {
  const { model } = setup(), catalog = [product(1, 'Саван', 'AA'), product(2, 'Шампунь', 'BB')];
  assert.equal(model.matchProduct({ name: 'Саван', originalPost: { text: 'SKU: BB' } }, catalog).state, 'ambiguous');
  assert.equal(model.matchProduct({ name: 'Саван', originalPost: { text: 'SKU: missing-code' } }, catalog).state, 'ambiguous');
  assert.equal(model.matchProduct({ name: 'Bundle', originalPost: { text: 'SKU: AA\nБарааны код: BB' } }, catalog).state, 'ambiguous');
});

test('new means an observed ERP registration within 30 days; old, invalid and future dates are excluded', () => {
  const { model } = setup(), now = Date.parse('2026-12-15T08:00:00Z');
  assert.equal(model.isNewProduct({ created_at: '2026-12-14T08:00:00Z' }, now), true);
  assert.equal(model.isNewProduct({ createdAt: '2026-11-15T08:00:00Z' }, now), true);
  for (const value of [undefined, '', 'invalid', '2026-02-30T08:00:00Z', '2026-11-15T07:59:59Z', '2026-12-15T08:00:01Z']) assert.equal(model.isNewProduct({ createdAt: value }, now), false, String(value));
});

test('empty or absent catalog cannot invent product membership or newness from an ad', () => {
  const { model } = setup();
  assert.deepEqual(plain(model.matchProduct({ name: 'Саван', originalPost: { text: 'SKU: AA' } }, [])), { state: 'unmatched', product: null, basis: null });
  assert.equal(model.matchProduct({ name: 'Саван' }, null).state, 'unmatched');
  assert.equal(model.isNewProduct({ name: 'Саван' }), false);
});

test('catalog access uses existing products.read permission and never requests data when absent', async () => {
  const { service, calls } = setup({ permissions: ['social_inbox.read'] });
  assert.deepEqual(plain(await service.products()), { state: 'forbidden', products: [], complete: false });
  assert.equal(calls.length, 0);
});

test('an observed empty catalog is complete, distinct from API failure or forbidden data', async () => {
  const empty = setup();
  assert.deepEqual(plain(await empty.service.products()), { state: 'ready', products: [], complete: true });
  for (const read of [() => ({ data: null, error: { code: 'PGRST000', message: 'private provider text' } }), () => { throw new Error('network'); }]) {
    const { service } = setup({ read });
    assert.deepEqual(plain(await service.products()), { state: 'unavailable', products: [], complete: false });
  }
});

test('catalog pages use organization+active scope, stable offsets and a whitelist without financial data', async () => {
  const rows = [product(1), product(2), product(3)];
  const { service, calls } = setup({ read: call => ({ data: rows.slice(call.range[0], call.range[0] + 2), count: rows.length, error: null }) });
  const result = await service.products();
  assert.equal(result.state, 'ready'); assert.equal(result.complete, true); assert.equal(result.products.length, 3);
  assert.deepEqual(calls.map(call => call.range), [[0, 499], [2, 501]]);
  for (const call of calls) {
    assert.equal(call.columns, 'id,organization_id,sku,name,created_at,is_active');
    assert.deepEqual(call.filters, [['organization_id', org], ['is_active', true]]);
    assert.equal(call.order[0], 'id'); assert.equal(call.order[1].ascending, true);
  }
  assert.deepEqual(Object.keys(result.products[0]).sort(), ['createdAt', 'id', 'name', 'sku']);
});

test('catalog reads stop at 5000 and mark partial data incomplete', async () => {
  const { service, calls } = setup({ read: call => ({ data: Array.from({ length: call.range[1] - call.range[0] + 1 }, (_, n) => product(call.range[0] + n + 1)), count: 5001, error: null }) });
  const result = await service.products();
  assert.equal(result.state, 'ready'); assert.equal(result.complete, false); assert.equal(result.products.length, 5000);
  assert.equal(calls.length, 10);
});

test('foreign, duplicate, incomplete or changing catalog responses are unavailable rather than trusted', async () => {
  const badReads = [
    () => ({ data: [{ ...product(1), organization_id: id(9) }], count: 1 }),
    () => ({ data: [product(1), product(1)], count: 2 }),
    () => ({ data: [], count: 1 }),
    (_, page) => ({ data: [product(page)], count: page === 1 ? 2 : 3 }),
  ];
  for (const read of badReads) assert.deepEqual(plain(await setup({ read }).service.products()), { state: 'unavailable', products: [], complete: false });
});

test('permission and identity are rechecked after awaits; catalog cannot populate a stale user', async () => {
  let access;
  access = setup({ read: () => { access.grants.delete('products.read'); return { data: [product(1)], count: 1 }; } });
  assert.equal((await access.service.products()).state, 'forbidden');
  let stale;
  stale = setup({ read: () => { stale.window.nexerpAuth = {}; return { data: [product(1)], count: 1 }; } });
  await assert.rejects(stale.service.products(), error => error.code === '42501');
});
