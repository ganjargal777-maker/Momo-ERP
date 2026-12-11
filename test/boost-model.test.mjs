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

test('weekly change preserves missing values and zero baseline without infinite growth',()=>{
  assert.deepEqual(plain(model.change(20,10)),{current:20,previous:10,delta:10,percent:100,state:'ok'});
  assert.equal(model.change(10,0).percent,null);assert.equal(model.change(10,0).state,'zero_baseline');assert.equal(model.change(null,10).delta,null);assert.equal(model.change(0,0).delta,0);
});

test('video review requires explicit threshold, measured lifetime reach and at least72hours observation',()=>{
  const now=Date.parse('2026-12-10T04:00:00Z'),video={reach:10,metricBasis:'lifetime',publishedAt:'2026-12-04T04:00:00Z',observedAt:'2026-12-10T04:00:00Z'};
  assert.equal(model.assessVideo(video,{minReach:20},now).candidate,true);
  for(const patch of[{reach:null},{metricBasis:'unknown'},{publishedAt:'2026-12-09T04:00:00Z'},{observedAt:'2026-12-11T04:00:00Z'}])assert.equal(model.assessVideo({...video,...patch},{minReach:20},now).candidate,false);
  assert.equal(model.assessVideo(video,{},now).candidate,false);assert.equal(model.assessVideo({...video,reach:0},{minReach:20},now).candidate,true);
});

test('weekly comparison rejects foreign data, keeps unknown coverage and never sums incomplete observations as totals',()=>{
  const page={id:'synthetic-page',external_page_id:'111',name:'ERP Page'},ad={...raw,pageId:page.id,externalPageId:'111'};
  const week=period=>({adAccountId:'act_123',currency:'USD',complete:true,nextCursor:null,period,ads:[ad]});
  const value={pageId:page.id,externalPageId:'111',adAccountId:'act_123',currency:'USD',current:week({since:'2026-12-03',until:'2026-12-09'}),previous:week({since:'2026-11-26',until:'2026-12-02'}),videos:[],videosState:'not_connected',facebookReach:{state:'not_connected'},instagramReach:{state:'missing'},notes:['Coverage']};
  const clean=model.weekly(value,page);assert.equal(clean.totals.spend.current,20);assert.equal(clean.facebookReach.current,null);assert.equal(clean.totals.spend.percent,0);
  value.previous.ads=[{...ad,metricsState:'error'}];assert.equal(model.weekly(value,page).totals.spend.previous,null);assert.equal(model.weekly(value,page).totals.spend.delta,null);
  assert.throws(()=>model.weekly({...value,pageId:'foreign'},page));value.current.ads=[{...ad,externalPageId:'222'}];assert.throws(()=>model.weekly(value,page));
});
