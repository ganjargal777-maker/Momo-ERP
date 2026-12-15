import test from 'node:test';import assert from 'node:assert/strict';import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';
const window={};for(const file of ['report-model.js','product-order-report.js'])runInNewContext(readFileSync(new URL('../dist/'+file,import.meta.url),'utf8'),{window,Intl,Date});
test('operational procurement report stays separate from manual totals and masks finance columns',()=>{
 const source={stock:[],sales:{products:[]},procurement:{source:'core_procurements',truncated:true,cost_visible:false,rows:[{warehouse:'SYNTHETIC warehouse',status:'partially_received',units:10,received_units:4,remaining_units:6,total_amount:null,paid:null,payable:null}]}};
 const table=window.MomoProductOrderReport.tables(source).find(t=>t.key==='erp_procurement');assert.ok(table);assert.equal(table.rows[0].status,'Хэсэгчлэн ирсэн');assert.match(table.note,/100/);assert.equal(table.columns.length,7);assert.equal(window.MomoProductOrderReport.tables(source).some(t=>t.key==='erp_procurement_cash'),false);
 source.procurement.cost_visible=true;const cash=window.MomoProductOrderReport.tables(source).find(t=>t.key==='erp_procurement_cash');assert.equal(cash.columns.length,4);assert.match(cash.note,/нэмж тооцоогүй/);
 delete source.procurement;assert.equal(window.MomoProductOrderReport.tables(source).some(t=>t.key==='erp_procurement'),false);
});
