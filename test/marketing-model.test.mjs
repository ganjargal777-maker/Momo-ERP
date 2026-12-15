import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const window = {};
runInNewContext(readFileSync(new URL('../dist/marketing-model.js', import.meta.url), 'utf8'), { window, Date, Intl });
const model = window.MomoMarketingModel;
const ASSIGNEE = '10000000-0000-4000-8000-000000000002';
const PRODUCT = '10000000-0000-4000-8000-000000000001';
const plain = value => JSON.parse(JSON.stringify(value));

test('metadata defaults form a complete detached save payload without catalog fields', () => {
  const first = model.defaults(PRODUCT, ASSIGNEE), second = model.defaults(PRODUCT, ASSIGNEE);
  assert.equal(first.version, 0); assert.equal(first.work_status, 'planned'); assert.equal(first.product_status, 'active');
  assert.equal(first.boost_status, 'none'); assert.equal(first.video_date, null);
  first.page_names.push('Synthetic Page'); assert.equal(second.page_names.length, 0);
  assert.deepEqual(plain(model.validate(second)), plain(second));
  for (const key of ['stock', 'price', 'sale_price', 'organization_id', 'owner_id', 'id', 'updated_at']) assert.throws(() => model.validate({ ...second, [key]: 1 }));
});

test('validation checks required fields, safe version, all enums and detached page names', () => {
  const raw = { ...model.defaults(PRODUCT, ASSIGNEE), page_names: ['  Synthetic Page  '], description: '  Synthetic content  ', change_type: 'video', work_status: 'in_progress', product_status: 'seasonal', boost_status: 'paused' };
  const checked = model.validate(raw);
  assert.deepEqual(plain(checked.page_names), ['Synthetic Page']); assert.equal(checked.description, 'Synthetic content');
  checked.page_names.push('Other'); assert.equal(raw.page_names.length, 1);
  for (const patch of [{ product_id: 'not-a-uuid' }, { version: -1 }, { version: 0.5 }, { version: '1' }, { version: Number.MAX_SAFE_INTEGER + 1 }, { change_type: 'stock' }, { work_status: '' }, { product_status: 'deleted' }, { boost_status: 'live' }, { description: null }, { description: 'x'.repeat(12001) }]) assert.throws(() => model.validate({ ...raw, ...patch }));
  const incomplete = { ...raw }; delete incomplete.voice_date; assert.throws(() => model.validate(incomplete));
  for (const value of [null, false, [], 'metadata']) assert.throws(() => model.validate(value));
});

test('page choices reject duplicate, blank, oversized or nontext values', () => {
  for (const page_names of [null, 'Page', [''], [' '], ['Page', ' Page '], ['Page\tname'], ['Page\nname'], ['\tPage'], ['Page\u007fname'], ['x'.repeat(101)], [42], Array.from({ length: 21 }, (_, i) => String(i))]) assert.throws(() => model.validate({ ...model.defaults(PRODUCT, ASSIGNEE), page_names }));
  assert.equal(model.validate({ ...model.defaults(PRODUCT, ASSIGNEE), page_names: Array.from({ length: 20 }, (_, i) => 'Synthetic ' + i) }).page_names.length, 20);
});

test('all five dates distinguish absent from impossible or loosely formatted calendar dates', () => {
  for (const field of ['voice_date', 'video_date', 'boost_date', 'repost_date', 'due_date']) {
    for (const value of ['', '2026-02-29', '2026-04-31', '2026-1-02', '0000-01-01', '2026-12-01T00:00:00Z', 1]) assert.throws(() => model.validate({ ...model.defaults(PRODUCT, ASSIGNEE), [field]: value }));
    assert.equal(model.validate({ ...model.defaults(PRODUCT, ASSIGNEE), [field]: '2024-02-29' })[field], '2024-02-29');
  }
});

test('today uses Ulaanbaatar midnight independently of workstation timezone', () => {
  assert.equal(model.today(new Date('2026-12-14T15:59:59Z')), '2026-12-14');
  assert.equal(model.today(new Date('2026-12-14T16:00:00Z')), '2026-12-15');
});

test('day, Monday weeks, leap months and custom ranges include full period boundaries', () => {
  assert.deepEqual(plain(model.range('day', '2026-12-15')), { from: '2026-12-15', to: '2026-12-15' });
  assert.deepEqual(plain(model.range('week', '2027-01-03')), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(plain(model.range('month', '2024-02-29')), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(plain(model.range('month', '2026-12-31')), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(plain(model.range('range', null, '2026-12-16', '2026-12-01')), { from: '2026-12-01', to: '2026-12-16' });
  assert.throws(() => model.range('unknown', '2026-12-15')); assert.throws(() => model.range('day', '2026-02-29'));
  assert.throws(() => model.range('range', null, '2026-01-01', ''));
});

test('summary counts inclusive activity dates and overdue unfinished work without interpreting stock or prices', () => {
  const rows = [
    { ...model.defaults(PRODUCT, ASSIGNEE), due_date: '2001-01-01', video_date: '2026-12-01', voice_date: '2026-12-15' },
    { ...model.defaults(PRODUCT, ASSIGNEE), work_status: 'done', due_date: '2001-01-01', video_date: '2026-11-30', boost_date: '2026-12-31', repost_date: '2027-01-01' },
    { ...model.defaults(PRODUCT, ASSIGNEE), work_status: 'review', due_date: '9999-12-31', repost_date: '2026-12-31' },
    model.defaults(PRODUCT, ASSIGNEE),
  ];
  assert.deepEqual(plain(model.summary(rows, { from: '2026-12-01', to: '2026-12-31' })), { total: 4, pending: 2, overdue: 1, video: 1, voice: 1, boost: 1, repost: 1 });
  assert.equal(model.summary([model.defaults(PRODUCT, ASSIGNEE)], { from: '2026-12-01', to: '2026-12-31' }).pending, 0);
  assert.throws(() => model.summary(rows, { from: '2026-12-31', to: '2026-12-01' }));
});

test('content age uses latest actual post or repost and CSV cells escape formulas and quotes', () => {
  assert.equal(model.age({ video_date: '2026-12-01', repost_date: '2026-12-10' }, '2026-12-15'), 5);
  assert.equal(model.age({ video_date: null }, '2026-12-15'), null);
  assert.equal(model.age({ video_date: '2026-12-20' }, '2026-12-15'), 0);
  assert.equal(model.csvCell('Synthetic "content", text'), '"Synthetic ""content"", text"');
  for (const value of ['=1+1', '+SUM(A1)', ' -2', '@command', '\t=1', '\n=1']) assert.equal(model.csvCell(value).slice(0, 2), '"\'');
  assert.equal(model.csvCell(null), '""');
});
