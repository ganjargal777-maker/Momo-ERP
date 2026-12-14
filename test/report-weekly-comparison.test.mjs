import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const window={};for(const file of ['report-model.js','product-order-report.js','report-weekly-comparison.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Date,Intl,URL,TextEncoder});
const clone=v=>JSON.parse(JSON.stringify(v));
test('exact previous week fills only missing comparison values and preserves saved report, plans and entered previous values',()=>{
 const prior={id:'prior',organization_id:'org',department_id:'department',period_type:'weekly',period_start:'2026-12-07',period_end:'2026-12-13',data:{metrics:[{key:'revenue',label:'Revenue',unit:'₮',actual:80,previous:1,target:120}],actions:[{title:'SYNTHETIC action',owner:'SYNTHETIC staff',due_date:'2026-12-20',status:'in_progress',note:''}],product_order:{warehouse:{total_quantity:70,total_cost:700},sales:[{code:'SKU-1',name:'SYNTHETIC',category:'A',branch:'B',region:'west',channel:'shop',revenue:80}]}}};
 const row={...prior,id:'current',period_start:'2026-12-14',period_end:'2026-12-20',data:{metrics:[{key:'revenue',label:'Revenue',unit:'₮',actual:100,previous:null,target:120}],next_plan:'SYNTHETIC next plan',actions:clone(prior.data.actions),product_order:{warehouse:{total_quantity:60,total_cost:600},sales:[{code:'SKU-1',name:'SYNTHETIC',category:'A',branch:'B',region:'west',channel:'shop',revenue:100}]}}};
 const before=JSON.stringify([row,prior]),value=window.MomoReportWeeklyComparison.apply(row,prior);assert.equal(value.row.data.metrics[0].previous,80);assert.equal(value.row.data.product_order.warehouse.previous_quantity,70);assert.equal(value.row.data.product_order.warehouse.previous_cost,700);assert.equal(value.row.data.product_order.sales[0].previous_revenue,80);assert.equal(value.row.data.next_plan,row.data.next_plan);assert.deepEqual(clone(value.row.data.actions),row.data.actions);assert.equal(JSON.stringify([row,prior]),before);assert.ok(value.changed>=4);
 row.data.metrics[0].previous=33;assert.equal(window.MomoReportWeeklyComparison.apply(row,prior).row.data.metrics[0].previous,33);
 const wrong={...prior,department_id:'other'};assert.equal(window.MomoReportWeeklyComparison.apply(row,wrong).changed,0);assert.equal(window.MomoReportWeeklyComparison.apply(row,{...prior,organization_id:'other'}).changed,0);assert.equal(window.MomoReportWeeklyComparison.apply(row,{...prior,period_start:'2026-11-30'}).changed,0);
 const missing=window.MomoReportWeeklyComparison.apply(row,null);assert.equal(missing.source,null);assert.equal(missing.row.data.product_order.sales[0].previous_revenue,undefined);
});
