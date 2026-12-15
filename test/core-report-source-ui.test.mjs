import test from 'node:test';import assert from 'node:assert/strict';import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';
const window={};for(const file of ['report-model.js','product-order-report.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Intl,Date});
test('operational procurement report stays separate from manual totals and masks finance columns',()=>{
 const source={stock:[],sales:{products:[]},procurement:{source:'core_procurements',truncated:true,cost_visible:false,rows:[{warehouse:'SYNTHETIC warehouse',status:'partially_received',units:10,received_units:4,remaining_units:6,total_amount:null,paid:null,payable:null}]}};
 const table=window.MomoProductOrderReport.tables(source).find(t=>t.key==='erp_procurement');assert.ok(table);assert.equal(table.rows[0].status,'Хэсэгчлэн ирсэн');assert.match(table.note,/100/);assert.equal(table.columns.length,7);assert.equal(window.MomoProductOrderReport.tables(source).some(t=>t.key==='erp_procurement_cash'),false);
 source.procurement.cost_visible=true;const cash=window.MomoProductOrderReport.tables(source).find(t=>t.key==='erp_procurement_cash');assert.equal(cash.columns.length,4);assert.match(cash.note,/нэмж тооцоогүй/);
 delete source.procurement;assert.equal(window.MomoProductOrderReport.tables(source).some(t=>t.key==='erp_procurement'),false);
});


test('nullable optional product detail from hosted report rows does not block departmental comparisons',()=>{
 runInNewContext(readFileSync(new URL('../dist/report-statistics-model.js',import.meta.url),'utf8'),{window,Intl,Date});const M=window.MomoReportModel,A=window.MomoReportStatisticsModel,pair=A.periodPair('weekly',{current:'2026-12-14',previous:'2026-12-07'});
 const row=(id,date,actual)=>({id,department_id:'SYNTHETIC department',period_type:'weekly',...M.period('weekly',date),data:{metrics:[{key:'revenue',label:'Борлуулалт',unit:'₮',actual}],product_order:null}});
 const current=row('current','2026-12-14',120),prior=row('prior','2026-12-07',100),before=JSON.stringify([current,prior]);const result=A.comparePeriods([current],[prior],pair);assert.equal(result.totals[0].actual,120);assert.equal(result.totals[0].previous,100);assert.equal(JSON.stringify([current,prior]),before);assert.equal(Object.hasOwn(M.data(current.data),'product_order'),false);assert.throws(()=>M.data({...current.data,product_order:{forged:'unexpected'}}));
});
