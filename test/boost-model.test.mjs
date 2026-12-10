import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const window = {};
runInNewContext(readFileSync(new URL('../dist/boost-model.js', import.meta.url), 'utf8'), { window, URL });
const model = window.MomoBoostModel;
const plain = value => JSON.parse(JSON.stringify(value));
const raw = { id: '123', name: 'Synthetic ad', spend: 20, conversations: 4, metricsState: 'ok', metaStatus: 'ACTIVE', originalPost: { text: 'Synthetic post', url: 'https://www.facebook.com/123/posts/456' } };

test('boost numbers preserve explicit zero and distinguish missing, malformed and negative values', () => {
  for (const value of [null, undefined, '', ' ', false, true, {}, [], NaN, Infinity, -1, 'bad']) assert.equal(model.number(value), null);
  assert.equal(model.number(0), 0); assert.equal(model.number('0'), 0); assert.equal(model.number('12.5'), 12.5);
});

test('normalized ad keeps zero conversations and undefined cost, rather than inventing a free conversation', () => {
  const ad = model.normalizeAd({ ...raw, spend: 0, conversations: 0 });
  assert.equal(ad.metricsState, 'ok'); assert.equal(ad.spend, 0); assert.equal(ad.conversations, 0); assert.equal(ad.costPerConversation, null);
  assert.equal(model.normalizeAd(raw).costPerConversation, 5);
  assert.equal(model.normalizeAd({ ...raw, spend: 0 }).costPerConversation, 0);
  assert.equal(model.normalizeAd({ ...raw, conversations: 2.5 }).metricsState, 'missing');
  assert.equal(model.normalizeAd({ ...raw, conversations: null }).conversations, null);
});

test('missing and API error remain distinct and cannot be classed as poor', () => {
  for (const state of ['missing', 'error']) {
    const ad = model.normalizeAd({ ...raw, spend: 100, conversations: 0, metricsState: state, metricsError: 'secret upstream token' });
    assert.equal(ad.metricsState, state); assert.equal(ad.costPerConversation, null);
    assert.equal(model.assess(ad, { minSpend: 10, maxCost: 5 }).poor, false);
    assert.equal(model.assess(ad, { minSpend: 10, maxCost: 5 }).state, state);
    assert.equal(JSON.stringify(ad).includes('secret'), false);
  }
});

test('assessment uses explicit account-currency thresholds and reasoned minimum evidence', () => {
  const thresholds = { minSpend: 10, maxCost: 5 };
  assert.equal(model.assess(model.normalizeAd(raw), thresholds).state, 'healthy');
  const expensive = model.assess(model.normalizeAd({ ...raw, spend: 21 }), thresholds);
  assert.equal(expensive.poor, true); assert.match(expensive.reasons[0], /өртөг/u);
  const noConversations = model.assess(model.normalizeAd({ ...raw, conversations: 0 }), { minSpend: 10 });
  assert.equal(noConversations.poor, true); assert.match(noConversations.reasons[0], /яриа 0/u);
  assert.equal(model.assess(model.normalizeAd({ ...raw, spend: 9, conversations: 0 }), thresholds).state, 'insufficient');
  for (const value of [undefined, {}, { minSpend: null, maxCost: null }, { minSpend: 0, maxCost: 5 }, { minSpend: 10 }]) {
    const assessment = model.assess(model.normalizeAd(raw), value); assert.equal(assessment.poor, false); assert.match(assessment.reasons[0], /тохируулаагүй/u);
  }
});

test('normalization whitelists observations, keeps budget basis and pins context without secrets', () => {
  const ad = model.normalizeAd({ ...raw, pageName: 'untrusted Page', token: 'not-for-browser', budget: '25', budgetBasis: 'daily', budgetCurrency: 'USD', durationDays: '7' }, { pageId: 'erp-page', pageName: 'ERP Page', adAccountId: 'act_123', currency: 'USD' });
  assert.equal(ad.pageName, 'ERP Page'); assert.equal(ad.adAccountId, 'act_123'); assert.equal(ad.budgetBasis, 'daily'); assert.equal(ad.durationDays, 7); assert.equal('token' in ad, false);
  assert.equal(model.normalizeAd({ ...raw, originalPost: { url: 'javascript:alert(1)' } }).originalPost.url, null);
  assert.equal(model.normalizeAd({ ...raw, originalPost: { url: 'https://facebook.com.attacker.invalid/123' } }).originalPost.url, null);
  assert.equal(model.normalizeAd({ ...raw, originalPost: { url: 'https://token@facebook.com/123' } }).originalPost.url, null);
  assert.equal(model.normalizeAd({ ...raw, originalPost: { url: 'https://www.facebook.com/123?access_token=private' } }).originalPost.url, null);
  assert.throws(() => model.normalizeAd({ ...raw, id: 'unsafe-id' }));
});

test('draft validation makes explicit budget and duration mandatory and returns a detached whitelist', () => {
  assert.deepEqual(plain(model.validateDraft({ offer: '  Synthetic offer  ', budget: '20', durationDays: '7', token: 'drop' })), { offer: 'Synthetic offer', budget: 20, durationDays: 7 });
  for (const patch of [{ offer: '' }, { offer: 'x'.repeat(4001) }, { budget: null }, { budget: 0 }, { budget: -1 }, { budget: Infinity }, { budget: 100000001 }, { durationDays: 0 }, { durationDays: 91 }, { durationDays: 2.5 }]) assert.throws(() => model.validateDraft({ offer: 'Synthetic offer', budget: 20, durationDays: 7, ...patch }));
});
