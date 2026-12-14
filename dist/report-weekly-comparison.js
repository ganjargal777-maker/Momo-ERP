/* Read-only comparison from the exact preceding saved weekly report. */
(function(global){
  'use strict';
  const DAY=86400000,clone=v=>JSON.parse(JSON.stringify(v));
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const blank=v=>v===null||v===undefined||v==='';
  const key=m=>JSON.stringify([m.key,m.unit,m.scope??'']);
  const salesKey=r=>JSON.stringify([r.code?['code',r.code]:['name',r.name??''],r.category??'',r.branch??'',r.region??'',r.channel??'']);
  function unique(rows,identity){const values=new Map();for(const row of rows??[]){const id=identity(row);values.set(id,values.has(id)?null:row);}return values;}
  function preceding(row){if(row?.period_type!=='weekly')return null;const M=global.MomoReportModel,start=M.date(row.period_start),end=M.date(row.period_end);if(end-start!==6*DAY)return null;return{from:new Date(start-7*DAY).toISOString().slice(0,10),to:new Date(end-7*DAY).toISOString().slice(0,10)};}
  function apply(row,previous){
    const result=clone(row),range=preceding(row);let changed=0;
    if(!range||!previous||previous.period_type!=='weekly'||previous.department_id!==row.department_id||previous.period_start!==range.from||previous.period_end!==range.to||row.organization_id&&previous.organization_id&&row.organization_id!==previous.organization_id)return{row:result,changed,source:null};
    const data=result.data??(result.data={}),prior=previous.data??{},metrics=unique(prior.metrics,key);
    for(const metric of data.metrics??[]){const old=metrics.get(key(metric));if(blank(metric.previous)&&finite(old?.actual)){metric.previous=old.actual;changed++;}}
    if(data.product_order&&prior.product_order){
      const current=data.product_order,old=prior.product_order,warehouse=current.warehouse??(current.warehouse={});
      for(const [field,source] of [['previous_quantity','total_quantity'],['previous_cost','total_cost']])if(blank(warehouse[field])&&finite(old.warehouse?.[source])){warehouse[field]=old.warehouse[source];changed++;}
      const sales=unique(old.sales,salesKey);for(const item of current.sales??[]){const saved=sales.get(salesKey(item));if(blank(item.previous_revenue)&&finite(saved?.revenue)){item.previous_revenue=saved.revenue;changed++;}}
      if(global.MomoProductOrderReport)data.product_order=global.MomoProductOrderReport.normalize(current);
    }
    result.data=global.MomoReportModel.withDerived(data);
    return{row:result,changed,source:{id:previous.id??null,from:range.from,to:range.to}};
  }
  function rows(rows){const index=new Map((rows??[]).map(row=>[JSON.stringify([row.department_id,row.period_type,row.period_start,row.period_end]),row]));return(rows??[]).map(row=>{const range=preceding(row);return range?apply(row,index.get(JSON.stringify([row.department_id,'weekly',range.from,range.to]))).row:clone(row);});}
  global.MomoReportWeeklyComparison=Object.freeze({preceding,apply,rows});
})(window);
