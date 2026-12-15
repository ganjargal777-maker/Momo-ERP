import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const window={};for(const file of ['report-model.js','report-statistics-model.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Intl,Date,TextEncoder});
const S=window.MomoReportStatisticsModel,plain=value=>JSON.parse(JSON.stringify(value));
const metric=(key,actual,unit='тоо',extra={})=>({key,label:key,unit,actual,previous:null,target:null,...extra});
const report=(id,start,end,metrics,extra={})=>({id,department_id:'department',period_type:'weekly',period_start:start,period_end:end,title:'SYNTHETIC '+id,data:{metrics},...extra});
const two=(metrics1,metrics2)=>[report('one','2026-12-07','2026-12-13',metrics1),report('two','2026-12-14','2026-12-20',metrics2)];
const month={from:'2026-12-01',to:'2026-12-31'};

test('calendar windows use inclusive dates, Monday weeks and leap February',()=>{
 assert.deepEqual(plain(S.range('day',{today:'2024-02-29'})),{from:'2024-02-29',to:'2024-02-29'});
 assert.deepEqual(plain(S.range('week',{today:'2024-03-03'})),{from:'2024-02-26',to:'2024-03-03'});
 assert.deepEqual(plain(S.range('month',{today:'2024-02-20'})),{from:'2024-02-01',to:'2024-02-29'});
 assert.deepEqual(plain(S.range('custom',{from:'2024-02-29',to:'2024-03-01'})),{from:'2024-02-29',to:'2024-03-01'});
 for(const options of [{from:'2023-02-29',to:'2023-03-01'},{from:'2026-12-03',to:'2026-12-02'}])assert.throws(()=>S.range('custom',options));
});

test('whole saved periods aggregate scopes once, preserving missing values and separate currencies',()=>{
 const result=S.summarize(two([metric('revenue',100,'₮'),metric('revenue',30,'₮',{scope:'branch'}),metric('revenue',10,'$')],[metric('revenue',200,'₮'),metric('revenue',null,'$')]),month);
 const mnt=result.totals.find(row=>row.key==='revenue'&&row.unit==='₮'),usd=result.totals.find(row=>row.unit==='$');
 assert.equal(mnt.actual,300);assert.equal(mnt.partial,false);assert.equal(usd.actual,10);assert.equal(usd.partial,true);assert.equal(usd.previous,null);assert.equal(result.coverage.includedReports,2);
 assert.equal(result.series[0].values.find(row=>row.unit==='₮').actual,100);
});

test('derived ratios use combined bases rather than summing or averaging percentages',()=>{
 const rows=two([metric('ad_spend',10,'₮'),metric('revenue',100,'₮'),metric('ad_share',999,'%')],[metric('ad_spend',90,'₮'),metric('revenue',300,'₮'),metric('ad_share',999,'%')]);
 const result=S.summarize(rows,month),ratio=result.totals.find(row=>row.key==='ad_share');assert.equal(ratio.actual,25);assert.equal(ratio.partial,false);assert.equal(result.series[0].values.find(row=>row.key==='ad_share').actual,10);
 const zero=S.summarize([report('zero','2026-12-07','2026-12-13',[metric('ad_spend',10,'₮'),metric('revenue',0,'₮'),metric('ad_share',20,'%')])],month);assert.equal(zero.totals.find(row=>row.key==='ad_share').actual,null);
});

test('missing whole periods and partial base scopes never invent a derived percentage',()=>{
 const result=S.summarize(two([metric('ad_spend',10,'₮'),metric('revenue',100,'₮'),metric('ad_share',10,'%')],[]),month);assert.equal(result.totals.find(row=>row.key==='revenue').actual,100);assert.equal(result.totals.find(row=>row.key==='revenue').partial,true);assert.equal(result.totals.find(row=>row.key==='ad_share').actual,null);assert.equal(result.coverage.missingReports,1);
 const scoped=S.summarize([report('scoped','2026-12-07','2026-12-13',[metric('ad_spend',10,'₮',{scope:'one'}),metric('ad_spend',null,'₮',{scope:'two'}),metric('revenue',100,'₮'),metric('ad_share',null,'%')])],month);assert.equal(scoped.totals.find(row=>row.key==='ad_share').actual,null);
});

test('daily/custom partial overlaps retain source ranges without prorating weekly totals',()=>{
 const result=S.summarize(two([metric('orders',70)],[metric('orders',140)]),{from:'2026-12-13',to:'2026-12-14'});assert.equal(result.reports.length,2);assert.equal(result.coverage.partialReports,2);assert.equal(result.coverage.includedReports,0);assert.equal(result.totals.length,0);assert.equal(result.series[0].values[0].actual,70);assert.equal(result.series[0].fullyContained,false);assert.match(result.warnings.join(' '),/хуваагаагүй/u);
 const inclusive=S.summarize(two([metric('orders',70)],[metric('orders',140)]),{from:'2026-12-07',to:'2026-12-13'});assert.equal(inclusive.totals[0].actual,70);assert.equal(inclusive.coverage.totalReports,1);
});

test('snapshot uses the latest source, unknown ratios stay uncombined, and empty data is not zero',()=>{
 const result=S.summarize(two([metric('followers',100),metric('custom_rate',10,'%')],[metric('followers',150),metric('custom_rate',40,'%')]),month);assert.equal(result.totals.find(row=>row.key==='followers').actual,150);assert.equal(result.totals.find(row=>row.key==='custom_rate').actual,null);
 const blank=S.summarize(two([metric('orders',null)],[]),month);assert.equal(blank.totals[0].actual,null);assert.equal(blank.coverage.missingReports,2);const empty=S.summarize([],month);assert.deepEqual(plain(empty.totals),[]);assert.equal(empty.coverage.totalReports,0);
});

test('mixed source kinds, overlapping observations and incompatible ratio units are safe',()=>{
 assert.throws(()=>S.summarize([report('weekly','2026-12-07','2026-12-13',[]),report('monthly','2026-12-01','2026-12-31',[],{period_type:'monthly'})],month));
 assert.throws(()=>S.summarize([report('a','2026-12-07','2026-12-13',[]),report('b','2026-12-10','2026-12-16',[])],month));
 const result=S.summarize([report('wrong','2026-12-07','2026-12-13',[metric('ad_spend',10,'₮'),metric('revenue',100,'₮'),metric('ad_share',10,'$')])],month);assert.equal(result.totals.find(row=>row.key==='ad_share').actual,null);
});
