/* Read-only comparison from the exact preceding saved weekly report. */
(function(global){
  'use strict';
  const DAY=86400000,clone=v=>JSON.parse(JSON.stringify(v));
  const finite=v=>typeof v==='number'&&Number.isFinite(v);
  const blank=v=>v===null||v===undefined||v==='';
  const key=m=>JSON.stringify([m.key,m.unit,m.scope??'']);
  const salesKey=r=>JSON.stringify([r.code?['code',r.code]:['name',r.name??''],r.category??'',r.branch??'',r.region??'',r.channel??'']);
  function unique(rows,identity){const values=new Map();for(const row of rows??[]){const id=identity(row);values.set(id,values.has(id)?null:row);}return values;}
  function preceding(row){if(!['weekly','monthly'].includes(row?.period_type))return null;const M=global.MomoReportModel,period=M.period(row.period_type,row.period_start);if(period.period_start!==row.period_start||period.period_end!==row.period_end)return null;const date=new Date(M.date(row.period_start));if(row.period_type==='weekly')date.setUTCDate(date.getUTCDate()-7);else date.setUTCMonth(date.getUTCMonth()-1);const prior=M.period(row.period_type,date.toISOString().slice(0,10));return{from:prior.period_start,to:prior.period_end};}
  function apply(row,previous,{selected=false,allowEnteredPrevious=false}={}){
    const result=clone(row),range=preceding(row);let changed=0;const entered=selected&&allowEnteredPrevious&&(!previous||previous.period_start===range?.from&&previous.period_end===range?.to);
    if(!range||previous&&(previous.period_type!==row.period_type||previous.department_id!==row.department_id||row.organization_id&&previous.organization_id&&row.organization_id!==previous.organization_id)||!selected&&(!previous||previous.period_start!==range.from||previous.period_end!==range.to))return{row:result,changed,source:null};
    const data=result.data??(result.data={}),prior=previous?.data??{},metrics=unique(prior.metrics,key);
    for(const metric of data.metrics??[]){const old=metrics.get(key(metric));if(selected){metric.previous=finite(old?.actual)?old.actual:entered&&finite(metric.previous)?metric.previous:null;changed++;}else if(blank(metric.previous)&&finite(old?.actual)){metric.previous=old.actual;changed++;}}
    if(data.product_order&&(selected||prior.product_order)){
      const current=data.product_order,old=prior.product_order??{},warehouse=current.warehouse??(current.warehouse={});
      for(const [field,source] of [['previous_quantity','total_quantity'],['previous_cost','total_cost']])if(selected){warehouse[field]=finite(old.warehouse?.[source])?old.warehouse[source]:entered&&finite(warehouse[field])?warehouse[field]:null;changed++;}else if(blank(warehouse[field])&&finite(old.warehouse?.[source])){warehouse[field]=old.warehouse[source];changed++;}
      const sales=unique(old.sales,salesKey);for(const item of current.sales??[]){const saved=sales.get(salesKey(item));if(selected){item.previous_revenue=finite(saved?.revenue)?saved.revenue:entered&&finite(item.previous_revenue)?item.previous_revenue:null;changed++;}else if(blank(item.previous_revenue)&&finite(saved?.revenue)){item.previous_revenue=saved.revenue;changed++;}}
      if(global.MomoProductOrderReport)data.product_order=global.MomoProductOrderReport.normalize(current);
    }
    result.data=global.MomoReportModel.withDerived(data);
    return{row:result,changed,source:previous?{id:previous.id??null,from:previous.period_start,to:previous.period_end}:null};
  }
  function rows(rows){const index=new Map((rows??[]).map(row=>[JSON.stringify([row.department_id,row.period_type,row.period_start,row.period_end]),row]));return(rows??[]).map(row=>{const range=preceding(row);return range?apply(row,index.get(JSON.stringify([row.department_id,row.period_type,range.from,range.to]))).row:clone(row);});}
  function selectedProduct(current,previous){
    const result=clone(current),update=(rows,old,identity,fields)=>{const complete=Array.isArray(old),index=unique(old,identity);for(const item of rows??[]){const k=identity(item),saved=index.get(k),missing=!index.has(k);for(const [target,source]of fields)item[target]=finite(saved?.[source])?saved[source]:complete&&missing?0:null;}};
    update(result.stock,previous?.stock,r=>r.product_id||r.sku,[['previous_units','period_units']]);
    for(const section of ['products','categories','branches'])update(result.sales?.[section],previous?.sales?.[section],r=>section==='products'?String(r.product_id||r.sku):JSON.stringify([r.category??'',section==='branches'?r.branch??'':'']),[['previous_units','units'],['previous_revenue','revenue']]);
    return result;
  }
  function compareAutomatic(current,previous,pair){if(!current)return null;const result=clone(current);result.previous=previous?.current?clone(previous.current):{from:pair?.previous?.from??null,to:pair?.previous?.to??null,metrics:[]};if(pair)result.comparison=clone(pair);if(result.product_order)result.product_order=selectedProduct(result.product_order,previous?.product_order);for(const c of result.components??[]){const old=previous?.components?.find(p=>c.department?.id?p.department?.id===c.department.id:p.department?.template_key===c.department?.template_key);c.previous=old?.current?clone(old.current):{from:pair?.previous?.from??null,to:pair?.previous?.to??null,metrics:[]};if(c.product_order)c.product_order=selectedProduct(c.product_order,old?.product_order);}return result;}
  global.MomoReportWeeklyComparison=Object.freeze({preceding,apply,applySelected:(row,previous,options={})=>apply(row,previous,{selected:true,allowEnteredPrevious:options.allowEnteredPrevious===true}),rows,compareAutomatic});
})(window);
