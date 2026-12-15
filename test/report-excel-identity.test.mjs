import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const plain=value=>JSON.parse(JSON.stringify(value));
function fixture(){
 const window={},sandbox={window,Intl,Date,TextEncoder,URL};
 for(const name of ['report-model.js','product-order-report.js','report-excel-import.js'])runInNewContext(readFileSync(new URL('../dist/'+name,import.meta.url),'utf8'),sandbox);
 const workbook=values=>{const sheet={name:'SYNTHETIC local rows',rowCount:values.length,columnCount:Math.max(...values.map(row=>row.length)),getCell(row,column){return{value:values[row-1]?.[column-1]??null,numFmt:'General'};},getRow(row){return{eachCell(_options,fn){for(const value of values[row-1]??[])if(value!==null&&value!==undefined&&value!=='')fn({value});}};}};return{worksheets:[sheet],properties:{date1904:false},getWorksheet(){return sheet;}};};
 return{I:window.MomoReportExcelImport,M:window.MomoReportModel,workbook};
}
test('Excel import preserves meaningful SKU and branch punctuation while exact duplicates remain blocked',()=>{
 const {I,M,workbook}=fixture(),base=plain(M.template('purchasing'));
 const header=['Барааны нэр','SKU','Үлдэгдэл'];
 const distinct=I.preview(workbook([header,['SYNTHETIC hyphen','AB-1',1],['SYNTHETIC compact','AB1',2],['SYNTHETIC slash','AB/1',3]]),{section:'inventory',baseData:base});
 assert.deepEqual(plain(distinct.errors),[]);assert.deepEqual(plain(distinct.rows.map(row=>row.code)),['AB-1','AB1','AB/1']);
 const applied=I.applyPreview(base,distinct);assert.equal(applied.product_order.inventory.length,3);assert.equal(applied.metrics.find(row=>row.key==='stock_quantity').actual,6);
 const existing={...base,product_order:{...base.product_order,inventory:[{name:'SYNTHETIC existing',code:'AB-1',warehouse_stock:2}]}};
 assert.equal(I.preview(workbook([header,['SYNTHETIC compact','AB1',3]]),{section:'inventory',baseData:existing}).errors.length,0);
 assert.ok(I.preview(workbook([header,['SYNTHETIC exact duplicate',' ab-1 ',3]]),{section:'inventory',baseData:existing}).errors.some(row=>row.field==='code'));
 assert.ok(I.preview(workbook([header,['SYNTHETIC one','A-1',1],['SYNTHETIC repeat','a-1',2]]),{section:'inventory',baseData:base}).errors.some(row=>row.field==='code'));
 const salesHeader=['Барааны нэр','SKU','Борлуулсан тоо','Борлуулалт','Салбар'];
 const sales=I.preview(workbook([salesHeader,['SYNTHETIC product','S-1',1,10,'Төв-1'],['SYNTHETIC product','S-1',2,20,'Төв1']]),{section:'sales',baseData:base});
 assert.equal(sales.errors.length,0);assert.equal(sales.rows.length,2);
 const names=I.preview(workbook([header,['SYNTHETIC аяга 1/2','',1],['SYNTHETIC аяга 12','',2]]),{section:'inventory',baseData:base});assert.equal(names.errors.length,0);
 const collision=I.preview(workbook([salesHeader,['SYNTHETIC product','S|1',1,10,'A'],['SYNTHETIC product','S',2,20,'1|A']]),{section:'sales',baseData:base});assert.equal(collision.errors.length,0,'tuple delimiters in real source cells must not create collisions');
 assert.deepEqual(base,plain(M.template('purchasing')),'preview/apply never mutates the original draft');
});
