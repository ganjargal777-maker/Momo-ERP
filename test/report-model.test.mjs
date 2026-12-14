import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const window={};runInNewContext(readFileSync(new URL('../dist/report-model.js',import.meta.url),'utf8'),{window,Intl,Date,TextEncoder});
const M=window.MomoReportModel,plain=value=>JSON.parse(JSON.stringify(value));
const metric=(key,actual,scope='',unit='₮',extra={})=>({key,label:key,actual,scope,unit,...extra});
const levels=(values={})=>({management:'none',marketing:'none',online_sales:'none',retail:'none',finance:'none',purchasing:'none',...values});

test('access levels come only from the six active department assignments without role prerequisites',()=>{
  const context={departments:[{id:'management-existing',template_key:'management',active:true},{id:'marketing-existing',template_key:'marketing',active:true},{id:'retired',template_key:'marketing',active:false}],assignments:[{department_id:'management-existing',user_id:'employee',can_edit:false},{department_id:'marketing-existing',user_id:'employee',can_edit:true},{department_id:'retired',user_id:'other',can_edit:true}]};
  const before=JSON.stringify(context);assert.deepEqual(plain(M.accessFor(context,'employee')),levels({management:'view',marketing:'edit'}));assert.deepEqual(plain(M.accessFor(context,'other')),levels());assert.deepEqual(plain(M.accessLevels),{none:'Эрхгүй',view:'Харах',edit:'Засах'});assert.equal(JSON.stringify(context),before);
  assert.deepEqual(plain(M.access(levels({management:'edit'}))),levels({management:'edit'}));
  for(const invalid of [null,[],{}, {management:'view'}, {management:'owner',marketing:'edit'}, {management:'constructor',marketing:'view'}])assert.throws(()=>M.access(invalid));
  assert.equal(M.sameAccess(levels({management:'view'}),levels({management:'view'})),true);assert.equal(M.sameAccess(levels({management:'view'}),levels({management:'view',finance:'edit'})),false);
});

test('six public report choices select only active, assigned canonical departments',()=>{
  assert.deepEqual(plain(M.types),{management:'Удирдлагын тайлан',marketing:'Маркетингийн тайлан',online_sales:'Цахим борлуулалтын тайлан',retail:'Шууд борлуулалтын тайлан',finance:'Санхүүгийн тайлан',purchasing:'Бүтээгдэхүүн болон захиалга'});
  const context={departments:[{id:'existing-management',name:'Existing title preserved',template_key:'management',active:true},{id:'marketing',template_key:'marketing',active:true},{id:'old-finance',template_key:'finance',active:true},{id:'inactive-marketing',template_key:'marketing',active:false}],assignments:[{department_id:'marketing',user_id:'employee',can_edit:true},{department_id:'existing-management',user_id:'another',can_edit:true},{department_id:'inactive-marketing',user_id:'employee',can_edit:true}]};
  const before=JSON.stringify(context);
  assert.deepEqual(plain(M.departmentsFor(context,'management',{actorId:'employee'})),[]);
  assert.deepEqual(plain(M.departmentsFor(context,'marketing',{actorId:'employee'})).map(row=>row.id),['marketing']);
  assert.deepEqual(plain(M.departmentsFor(context,'management',{actorId:'owner',manage:true})).map(row=>row.id),['existing-management']);
  assert.deepEqual(plain(M.departmentsFor(context,'finance',{actorId:'owner',manage:true})).map(row=>row.id),['old-finance']);
  assert.deepEqual(plain(M.departmentsFor(context,'constructor',{actorId:'owner',manage:true})),[]);
  assert.equal(JSON.stringify(context),before,'selection preserves existing IDs, names and assignments');
});
test('Ulaanbaatar date and calendar boundaries respect weeks, leap months and quarters',()=>{
  assert.equal(M.today(new Date('2026-12-31T16:01:00Z')),'2027-01-01');
  assert.deepEqual(plain(M.period('weekly','2027-01-03')),{period_type:'weekly',period_start:'2026-12-28',period_end:'2027-01-03'});
  assert.deepEqual(plain(M.period('monthly','2028-02-29')),{period_type:'monthly',period_start:'2028-02-01',period_end:'2028-02-29'});
  assert.deepEqual(plain(M.period('quarterly','2026-12-10')),{period_type:'quarterly',period_start:'2026-10-01',period_end:'2026-12-31'});
  assert.equal(M.nextPeriod(M.period('quarterly','2026-12-10')).period_start,'2027-01-01');
  assert.throws(()=>M.date('2026-02-29'));assert.throws(()=>M.period('annual','2026-01-01'));
});
test('expired, explicitly archived and future reports are read only',()=>{
  assert.equal(M.readOnly({period_start:'2026-12-07',period_end:'2026-12-13'},'2026-12-10'),false);
  assert.equal(M.readOnly({period_end:'2026-12-09'},'2026-12-10'),true);
  assert.equal(M.readOnly({archived_at:'2026-12-10'},'2026-12-10'),true);
  assert.equal(M.readOnly({period_start:'2026-12-14',period_end:'2026-12-20'},'2026-12-10'),true);
});
test('blank values stay unknown, confirmed zero remains zero, invalid or enormous values fail',()=>{
  for(const blank of ['',null,undefined,'  '])assert.equal(M.number(blank),null);
  assert.equal(M.number('0'),0);assert.equal(M.number('-25'),-25);
  for(const invalid of [NaN,Infinity,{},true,'unknown',1e12,-1e12])assert.throws(()=>M.number(invalid));
  assert.equal(M.number(999999999999),999999999999);
  assert.equal(M.comparison(0,20,'тоо').value,-100);
  assert.equal(M.comparison(20,0,'тоо').value,null);
  assert.equal(M.comparison(null,20,'тоо').value,null);
  assert.equal(M.comparison(53,50,'%').value,3);assert.equal(M.comparison(53,50,'%').unit,'пункт');
  assert.equal(M.achievement(0,100),0);assert.equal(M.achievement(30,0),null);assert.equal(M.achievement(30,60),50);
});
test('all six templates are blank reference structures and ratios/snapshots cannot be added',()=>{
  assert.equal(Object.keys(M.definitions).length,6);assert.ok(M.definitions.purchasing);
  for(const key of Object.keys(M.definitions))for(const row of M.template(key).metrics){assert.ok(row.label);assert.equal(row.actual,null);assert.equal(row.previous,null);assert.equal(row.target,null);}
  assert.equal(M.template('purchasing').metrics[0].aggregation,'snapshot');
  assert.equal(M.template('retail').metrics.find(row=>row.key==='basket_average').aggregation,'ratio');
  assert.equal(M.template('marketing').metrics.find(row=>row.key==='ad_share').aggregation,'ratio');
});
test('totals isolate metric/unit, avoid totals plus scopes, preserve gaps and reject duplicate scopes',()=>{
  const rows=[metric('revenue',10,'A'),metric('revenue',20,'B'),metric('revenue',99,'Нийт'),metric('revenue',3,'A','$'),metric('cost',4,'A')];
  const sums=M.totals(rows);assert.equal(sums.length,3);assert.equal(sums.find(row=>row.key==='revenue'&&row.unit==='₮').actual,99);assert.equal(sums.find(row=>row.unit==='$').actual,3);
  assert.equal(M.totals([metric('revenue',null)])[0].actual,null);
  const blankTotal=M.totals([metric('revenue',null),metric('revenue',10,'A'),metric('revenue',null,'B')])[0];assert.equal(blankTotal.actual,10);assert.equal(blankTotal.partial,true);
  const gaps=M.totals([metric('revenue',10,'A','₮',{previous:5,target:null}),metric('revenue',20,'B','₮',{previous:null,target:50})])[0];assert.equal(gaps.actual,30);assert.equal(gaps.partialFields.previous,true);assert.equal(gaps.partialFields.target,true);
  assert.match(M.totals([metric('revenue',10,'A'),metric('revenue',20,'a')])[0].reason,/давхардсан/u);
  assert.match(M.totals([metric('revenue',10),metric('revenue',20,'Нийт')])[0].reason,/давхардсан/u);
  assert.equal(M.totals([metric('rate',50,'A','%'),metric('rate',75,'B','%')])[0].actual,null);
  assert.equal(M.totals([metric('stock_quantity',50,'A','тоо'),metric('stock_quantity',75,'B','тоо')])[0].actual,null);
  assert.equal(M.totals([metric('stock_quantity',50,'A','тоо',{aggregation:'sum'}),metric('stock_quantity',75,'B','тоо',{aggregation:'sum'})])[0].actual,null);
});
test('derived rates use matching scope and currency, no zero denominator or duplicate-base fabrication',()=>{
  const rows=[metric('ad_spend',20,'A'),metric('revenue',200,'A'),metric('ad_share',999,'A','%'),metric('ad_spend',9,'B','$'),metric('revenue',30,'B'),metric('ad_share',7,'B','%'),metric('orders',25,'A','тоо'),metric('leads',100,'A','тоо'),metric('conversion',0,'A','%'),metric('delivered',20,'A','тоо'),metric('delivery_rate',0,'A','%')];
  const result=M.derivedMetrics(rows);assert.equal(result.metrics[2].actual,10);assert.ok(result.computed.has(2));assert.equal(result.metrics[5].actual,null);assert.equal(result.computed.has(5),true);assert.equal(result.metrics[8].actual,25);assert.equal(result.metrics[10].actual,80);
  assert.equal(M.derivedMetrics([metric('orders',2,'','тоо'),metric('leads',0,'','тоо'),metric('conversion',5,'','%')]).metrics[2].actual,null);
  assert.equal(M.derivedMetrics([metric('orders',2,'','тоо'),metric('orders',3,'','тоо'),metric('leads',10,'','тоо'),metric('conversion',5,'','%')]).computed.has(3),true);
});
test('previously derived values clear when a source disappears, duplicates, or changes currency',()=>{
  const source=[metric('ad_spend',20,'','₮',{previous:10,target:30}),metric('revenue',100,'','₮',{previous:50,target:200}),metric('ad_share',null,'','%')];
  const initial=M.derivedMetrics(source);assert.equal(initial.metrics[2].actual,20);assert.equal(initial.metrics[2].previous,20);assert.equal(initial.metrics[2].target,15);
  for(const rows of [[...initial.metrics,metric('ad_spend',40)],initial.metrics.filter(row=>row.key!=='ad_spend'),initial.metrics.map(row=>row.key==='ad_spend'?{...row,unit:'$'}:row)]){
    const result=M.derivedMetrics(rows),index=result.metrics.findIndex(row=>row.key==='ad_share');assert.ok(result.computed.has(index));assert.equal(result.metrics[index].actual,null);assert.equal(result.metrics[index].previous,null);assert.equal(result.metrics[index].target,null);
  }
});
test('large finite aggregate values format safely beyond individual input bounds',()=>{
  const total=M.totals([metric('revenue',999999999999,'A'),metric('revenue',999999999999,'B')])[0];
  assert.equal(total.actual,1999999999998);assert.match(M.format(total.actual,'₮'),/₮/u);assert.match(M.format(total.actual).replace(/\D/gu,''),/1999999999998/u);
  assert.equal(M.format(null),'—');assert.equal(M.format(Infinity),'—');assert.throws(()=>M.number(total.actual));
});
test('basket averages and finance net losses derive actual, previous, and target independently',()=>{
  const result=M.derivedMetrics([metric('revenue',100,'','₮',{previous:200,target:300}),metric('transactions',4,'','тоо',{previous:5,target:10}),metric('basket_average',null),metric('cost',80,'','₮',{previous:100,target:100}),metric('expenses',40,'','₮',{previous:30,target:50}),metric('net_result',null)]).metrics;
  assert.equal(result[2].actual,25);assert.equal(result[2].previous,40);assert.equal(result[2].target,30);assert.equal(result[5].actual,-20);assert.equal(result[5].previous,70);assert.equal(result[5].target,150);
});
test('saving validates canonical periods, row limits, titles and exchange rate',()=>{
  const row={title:'Test',...M.period('monthly','2026-12-10'),data:M.template('finance')};
  assert.equal(M.validate(row).title,'Test');assert.throws(()=>M.validate({...row,period_end:'2026-12-30'}));
  assert.throws(()=>M.validate({...row,title:''}));assert.throws(()=>M.validate({...row,data:{metrics:Array.from({length:151},()=>metric('x',0))}}));
  assert.throws(()=>M.validate({...row,data:{exchange_rate:1000001}}));assert.throws(()=>M.validate({...row,data:{metrics:[metric('x',0,'','₮',{label:''})]}}));
  assert.throws(()=>M.validate({...row,data:{actions:[{title:'',due_date:'2026-12-10'}]}}));assert.throws(()=>M.data({metrics:{}}));
});
