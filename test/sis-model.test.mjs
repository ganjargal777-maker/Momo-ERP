import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const model = require('../dist/sis-model.js');
const headers = ['#', 'Барааны нэр', 'Дотоод код', 'Ангилал', 'Тасаг', 'Үлд', 'Үнэ', 'Хямдрал үнэ', 'Бүтээгдэхүүний дугаар', 'Үүсэгсэн огноо', 'өртөг үнэ'];
const row = (changes = {}) => Object.assign([1, 'Synthetic product', 'SYN-001', 'Synthetic category', null, 2, 10000, null, '0000123456789', null, 5000], changes);
const parse = (...rows) => model.parseCatalogRows([headers, ...rows]);

test('same pure model is available to browser and node without exposing an adapter or write action', () => {
  const window = {};
  runInNewContext(readFileSync(new URL('../dist/sis-model.js', import.meta.url), 'utf8'), { window, Intl, Date, URL });
  assert.equal(typeof window.MomoSISModel.parseCatalogRows, 'function');
  assert.equal(window.MomoSISModel, window.SisModel);
  assert.equal(model.apply, undefined);
});

test('official catalog preserves text identifiers, explicit zero, and missing source fields', () => {
  const result = parse(row({ 2: '00000001', 5: 0, 6: '0', 7: 0, 10: null }));
  assert.deepEqual(result.counts, { total: 1, accepted: 1, rejected: 0 });
  assert.equal(result.errors.length, 0);
  const product = result.rows[0];
  assert.equal(product.sku, '00000001');
  assert.equal(product.productNumber, '0000123456789');
  assert.equal(product.barcode, null, 'SIS product number is not proven to be a barcode');
  assert.equal(product.stock, 0); assert.equal(product.price, 0); assert.equal(product.discountPrice, 0);
  for (const field of ['cost', 'image', 'active', 'warehouseStocks']) assert.equal(product[field], null);
  const missingStock = parse(row({ 5: null })).rows[0];
  assert.equal(missingStock.stock, null);
});

test('missing required headers and duplicate or foreign headers block the workbook', () => {
  for (const header of [headers.filter(value => value !== 'Үнэ'), [...headers, 'Цена'], [...headers, 'Дотоод код'], model.ORDER_TEMPLATE_HEADERS]) {
    const result = model.parseCatalogRows([header, row()]);
    assert.equal(result.rows.length, 0); assert.ok(result.errors.length > 0);
  }
  assert.equal(model.parseCatalogRows(null).errors[0].code, 'missing_header');
});

test('numeric and formula identifiers are not silently reconstructed', () => {
  for (const value of [1234, Number.MAX_SAFE_INTEGER + 1, { formula: '1+1', result: 'SYN-001' }, false]) {
    const result = parse(row({ 2: value }));
    assert.equal(result.rows.length, 0); assert.ok(result.errors.some(item => item.code === 'invalid_sku'));
  }
  assert.equal(parse(row({ 8: 1234 })).rows.length, 0);
  assert.equal(model.identifier('0001234'), '0001234');
});

test('required price and invalid numeric data are quarantined without copying source values to errors', () => {
  for (const value of [null, '', 'bad-price-secret', '-1', -1, Infinity, NaN, {}, true, '1,000', '1e3']) {
    const result = parse(row({ 6: value }));
    assert.equal(result.rows.length, 0); assert.ok(result.errors.some(item => item.code === 'invalid_price'));
    assert.equal(JSON.stringify(result.errors).includes('bad-price-secret'), false);
  }
  for (const changes of [{ 1: '' }, { 5: -1 }, { 5: 1.5 }, { 10: 'bad' }]) assert.equal(parse(row(changes)).rows.length, 0);
});

test('money uses exact decimal scale and DB range without floating point rounding', () => {
  for (const value of [0, 0.29, '0.29', 12.34, '999999999999.99', 999999999999.99]) assert.equal(model.money(value), Number(value));
  for (const value of [1.000009, 0.1 + 0.2, '0.001', '1.2300', 1000000000000, '1000000000000.00', '999999999999.999', '9007199254740992', '1e2', false]) assert.equal(model.money(value), null);
  for (const index of [6, 7, 10]) {
    assert.equal(parse(row({ [index]: 1.000009 })).rows.length, 0);
    assert.equal(parse(row({ [index]: 1000000000000 })).rows.length, 0);
    assert.equal(parse(row({ [index]: 0.29 })).rows.length, 1);
  }
  assert.equal(parse(row({ 5: 1000000000000 })).rows.length, 0);
});

test('optional category and section enforce text bounds before DB submission', () => {
  for (const index of [3, 4]) {
    for (const value of ['x'.repeat(501), 'bad\nmetadata', 12]) assert.equal(parse(row({ [index]: value })).rows.length, 0);
    assert.equal(parse(row({ [index]: 'x'.repeat(500) })).rows.length, 1);
    assert.equal(parse(row({ [index]: null })).rows.length, 1);
  }
});

test('every duplicate SKU is quarantined including a row with another validation failure', () => {
  const result = parse(row(), row({ 6: 'bad' }), row({ 2: 'SYN-002' }));
  assert.equal(result.rows.length, 1); assert.equal(result.rows[0].sku, 'SYN-002');
  assert.equal(result.errors.filter(item => item.code === 'duplicate_sku').length, 2);
  assert.deepEqual(result.counts, { total: 3, accepted: 1, rejected: 2 });
  const barcodes = model.parseCatalogRows([headers, row(), row({ 2: 'SYN-002' })], { productNumberIsBarcode: true });
  assert.equal(barcodes.rows.length, 0);
  assert.equal(barcodes.errors.filter(item => item.code === 'duplicate_barcode').length, 2);
});

test('exact match planner excludes unknown and conflicting identities and never writes core stock', () => {
  const input = parse(row(), row({ 2: 'SYN-002', 1: 'Same name as ERP' })).rows;
  const erp = [{ id: 'erp-1', sku: 'SYN-001', barcode: null, name: 'Different name', stock_quantity: 99 }, { id: 'erp-2', sku: 'OTHER', name: 'Same name as ERP' }];
  const before = JSON.stringify(erp), catalogBefore = JSON.stringify(input);
  const plan = model.planCatalogMatches(input, erp);
  assert.equal(plan.matches.length, 1); assert.equal(plan.matches[0].productId, 'erp-1');
  assert.deepEqual(plan.matches[0].matchedBy, ['sku']);
  assert.equal(plan.unmatched.length, 1, 'matching names cannot establish an identity');
  assert.equal(JSON.stringify(erp), before); assert.equal(JSON.stringify(input), catalogBefore);
  assert.equal(plan.matches[0].patch, undefined);
  const conflict = model.planCatalogMatches([{ ...input[0], barcode: '000001' }], [{ id: 'erp-1', sku: 'SYN-001', barcode: '000002' }, { id: 'erp-2', sku: 'SYN-003', barcode: '000001' }]);
  assert.equal(conflict.matches.length, 0); assert.equal(conflict.errors[0].code, 'ambiguous_match');
});

test('duplicate ERP identities and multiple source rows targeting one product are blocked', () => {
  const input = parse(row()).rows;
  assert.equal(model.planCatalogMatches(input, [{ id: 'erp-1', sku: 'SYN-001' }, { id: 'erp-2', sku: 'SYN-001' }]).errors[0].code, 'ambiguous_match');
  const duplicate = model.planCatalogMatches([input[0], { ...input[0], rowNumber: 3 }], [{ id: 'erp-1', sku: 'SYN-001' }]);
  assert.equal(duplicate.matches.length, 0); assert.equal(duplicate.errors.length, 2);
  const barcodeConflict = model.planCatalogMatches([{ ...input[0], barcode: '000001' }], [{ id: 'erp-1', sku: 'ANOTHER-SKU', barcode: '000001' }]);
  assert.equal(barcodeConflict.matches.length, 0); assert.equal(barcodeConflict.errors[0].code, 'identity_conflict');
});

test('only observed SIS delivery labels are mapped; check/new/pending never imply delivery', () => {
  assert.deepEqual(model.mapDeliveryStatus('Хүргэгдсэн'), { sisUiCode: 'COMPLETED', status: 'delivered', quarantined: false });
  for (const [label, expected] of [['Шинэ', 'new'], ['Хойшилсон', 'postponed'], ['Хүлээгдэж байна', 'pending'], ['Шалгах', 'needs_review'], ['Цуцлагдсан', 'canceled']]) {
    assert.equal(model.mapDeliveryStatus(label).status, expected);
  }
  for (const label of ['CHECK', 'COMPLETED', 'Бүгд', 'Хүргэлтэд гарсан', 'Буцаагдсан', 'toString', '__proto__', null]) assert.equal(model.mapDeliveryStatus(label).quarantined, true);
});

test('daily 21:10 cutoff respects Ulaanbaatar boundary and keeps later orders for next run', () => {
  assert.equal(model.scheduleCutoff('2026-12-15T13:09:59Z'), '2026-12-14T13:10:00.000Z');
  assert.equal(model.scheduleCutoff('2026-12-15T13:10:00Z'), '2026-12-15T13:10:00.000Z');
  assert.equal(model.scheduleCutoff('2026-12-15T13:10:01Z'), '2026-12-15T13:10:00.000Z');
  assert.equal(model.nextOrderRun('2026-12-15T13:10:01Z'), '2026-12-16T13:10:00.000Z');
  assert.equal(model.nextOrderRun('2026-12-15T13:09:59Z'), '2026-12-15T13:10:00.000Z');
  assert.equal(model.scheduleCutoff('2027-01-01T12:00:00Z'), '2026-12-31T13:10:00.000Z');
  assert.equal(model.scheduleCutoff('2026-12-15T01:00:00Z', { orderTime: '08:30' }), '2026-12-15T00:30:00.000Z');
});

test('hourly schedule and timestamps reject ambiguous local input', () => {
  assert.equal(model.nextHourly('2026-12-15T13:10:01Z'), '2026-12-15T14:00:00.000Z');
  assert.equal(model.nextHourly('2026-12-15T15:59:59Z'), '2026-12-15T16:00:00.000Z');
  assert.equal(model.nextHourly('2026-12-15T14:00:00Z'), '2026-12-15T15:00:00.000Z');
  assert.throws(() => model.scheduleCutoff('2026-12-15 21:10'));
  assert.throws(() => model.scheduleCutoff('invalid'));
  assert.throws(() => model.scheduleCutoff(null));
  assert.throws(() => model.nextOrderRun('2026-12-15T13:00:00Z', { orderTime: '25:10' }));
});

test('oversized workbook fails closed without accepting a prefix', () => {
  const result = model.parseCatalogRows([headers, ...Array.from({ length: model.MAX_CATALOG_ROWS + 1 }, (_, index) => row({ 2: 'SYN-' + index }))]);
  assert.equal(result.rows.length, 0); assert.equal(result.errors[0].code, 'row_limit');
});
