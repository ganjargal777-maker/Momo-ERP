import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const window={};for(const file of ['report-model.js','report-statistics-model.js','report-weekly-comparison.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Date,Intl,TextEncoder});
const M=window.MomoReportModel,A=window.MomoReportStatisticsModel,W=window.MomoReportWeeklyComparison,plain=v=>JSON.parse(JSON.stringify(v));
test('two daily/custom/calendar periods preserve dates, reject invalid/same ranges and never prorate saved weekly reports',()=>{
 const daily=A.periodPair('daily',{current:'2024-03-01'});assert.equal(daily.previous.from,'2024-02-29');assert.equal(daily.current.to,'2024-03-01');
 const monthly=A.periodPair('monthly',{current:'2024-03',previous:'2024-02'});assert.equal(monthly.previous.to,'2024-02-29');
 const weekly=A.periodPair('weekly',{current:'2026-12-16',previous:'2026-11-04'});assert.equal(weekly.current.from,'2026-12-14');assert.equal(weekly.previous.to,'2026-11-08');
 const pair=A.periodPair('custom',{current:{from:'2026-12-07',to:'2026-12-13'},previous:{from:'2026-11-02',to:'2026-11-15'}});assert.equal(pair.previous.to,'2026-11-15');
 const automaticPrior=A.periodPair('custom',{current:{from:'2026-12-07',to:'2026-12-13'}});assert.equal(automaticPrior.previous.from,'2026-11-30');assert.equal(automaticPrior.previous.to,'2026-12-06');
 for(const args of [{kind:'daily',current:'2026-12-01',previous:'2026-12-01'},{kind:'custom',current:{from:'2026-12-02',to:'2026-12-01'}},{kind:'daily',current:'2023-02-29'}])assert.throws(()=>A.periodPair(args.kind,args));
 const row={id:'synthetic-week',department_id:'synthetic-department',period_type:'weekly',period_start:'2026-12-07',period_end:'2026-12-13',data:{metrics:[{key:'revenue',label:'SYNTHETIC revenue',unit:'₮',actual:700,previous:999,target:1000}]}};
 const selected=A.periodPair('daily',{current:'2026-12-09',previous:'2026-12-08'}),summary=A.comparePeriods([row],[row],selected);assert.equal(summary.totals.length,0);assert.equal(summary.coverage.partialReports,1);assert.match(summary.warnings.join(' '),/хуваагаагүй/u);assert.equal(row.data.metrics[0].target,1000);
});
test('absolute delta and percent are shared with inverse cost/cancellation impact, zero/missing data remain explicit',()=>{
 for(const key of ['ad_spend','ad_spend_usd','expenses','cost','cancelled','returns','missed_calls','refunds','cancel_rate','cost_per_lead','cost_per_order']){const decreased=M.comparison(80,100,'тоо',{key});assert.equal(decreased.delta,-20);assert.equal(decreased.percent,-20);assert.equal(decreased.impact,'positive');assert.equal(M.comparison(120,100,'тоо',{key}).impact,'negative');}
 assert.equal(M.comparison(120,100,'₮','revenue').impact,'positive');assert.equal(M.comparison(80,100,'₮','revenue').impact,'negative');assert.equal(M.comparison(200,100,'тоо','stock_quantity').impact,'neutral');
 const ratio=M.comparison(60,50,'%','conversion');assert.equal(ratio.delta,10);assert.equal(ratio.deltaUnit,'пункт');assert.equal(ratio.percent,20);assert.match(M.changeText(ratio,'%'),/10 пункт.*20 %/u);
 const zero=M.comparison(25,0,'₮','revenue');assert.equal(zero.delta,25);assert.equal(zero.percent,null);assert.equal(zero.value,null);assert.match(M.changeText(zero,'₮'),/25 ₮.*— %/u);
 const missing=M.comparison(null,0,'тоо','orders');assert.equal(missing.delta,null);assert.equal(missing.impact,'unknown');assert.equal(M.changeText(missing),'—');
 assert.equal(M.comparison(-20,-100,'₮','net_result').percent,80);
});
test('selected automatic comparison uses each department prior actual, retaining missing metrics and immutable source',()=>{
 const current={current:{metrics:[{key:'orders',actual:20}]},components:[{department:{id:'marketing',template_key:'marketing'},current:{metrics:[{key:'orders',actual:5}]}},{department:{id:'online',template_key:'online_sales'},current:{metrics:[{key:'orders',actual:15}]}}]},prior={current:{metrics:[{key:'orders',actual:10}]},components:[{department:{id:'marketing',template_key:'marketing'},current:{metrics:[{key:'orders',actual:2}]}},{department:{id:'online',template_key:'online_sales'},current:{metrics:[{key:'orders',actual:8}]}}]},before=JSON.stringify(current),actual=W.compareAutomatic(current,prior,A.periodPair('daily',{current:'2026-12-15'}));assert.equal(actual.previous.metrics[0].actual,10);assert.equal(actual.components[0].previous.metrics[0].actual,2);assert.equal(actual.components[1].previous.metrics[0].actual,8);assert.equal(JSON.stringify(current),before);assert.deepEqual(plain(W.compareAutomatic(current,null).previous.metrics),[]);
});
