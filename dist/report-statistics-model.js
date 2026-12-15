/* Saved report statistics only. A weekly observation never becomes daily data. */
(function(global){
  'use strict';
  const fields=['actual','previous','target'];
  const dependencies={ad_share:[['ad_spend','₮'],['revenue','₮']],conversion:[['orders','тоо'],['leads','тоо']],delivery_rate:[['delivered','тоо'],['orders','тоо']],basket_average:[['revenue','₮'],['transactions','тоо']],net_result:[['revenue','₮'],['cost','₮'],['expenses','₮']]};
  const id=metric=>JSON.stringify([metric.key,metric.unit]);
  const copy=value=>JSON.parse(JSON.stringify(value));
  const finite=value=>Number.isFinite(value)&&Math.abs(value)<1e12?value:null;
  function dates(from,to){const M=global.MomoReportModel;M.date(from);M.date(to);if(from>to)throw new Error('Эхлэх огноо дуусах огнооноос хойш байна.');return {from,to};}
  function range(preset,{from,to,today=global.MomoReportModel.today()}={}){
    const M=global.MomoReportModel;M.date(today);
    if(preset==='custom')return dates(from,to);
    if(preset==='day')return {from:today,to:today};
    if(!['week','month'].includes(preset))throw new Error('Хугацааны сонголт буруу байна.');
    const p=M.period(preset==='week'?'weekly':'monthly',today);return dates(p.period_start,p.period_end);
  }
  function reportTotals(metrics){
    const M=global.MomoReportModel,normalized=M.derivedMetrics(metrics).metrics,sums=M.totals(normalized),groups=new Map();
    for(const metric of normalized){const key=id(metric);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(metric);}
    return [...groups].map(([key,rows])=>{
      const first=rows[0],aggregation=rows.some(row=>row.aggregation!=='sum')?first.aggregation:M.aggregation(first.key,first.unit);
      if(aggregation==='sum')return {...sums.find(row=>id(row)===key),aggregation};
      const totals=rows.filter(row=>!row.scope||/^(total|нийт)$/iu.test(row.scope)),selected=totals.length===1?totals[0]:!totals.length&&rows.length===1?first:null;
      return {key:first.key,label:first.label,unit:first.unit,aggregation,...Object.fromEntries(fields.map(field=>[field,selected?.[field]??null])),partial:!selected||selected.actual===null,reason:selected?'':'Хувь, дундаж болон үлдэгдлийн хүрээг давхар нэгтгэхгүй'};
    });
  }
  function summarize(rows,{from,to}={}){
    dates(from,to);if(!Array.isArray(rows))throw new Error('Тайлангийн жагсаалт буруу байна.');
    const M=global.MomoReportModel,seen=new Set(),kinds=new Set(),departments=new Set();
    const reports=rows.map(row=>{
      if(!row||!row.id||seen.has(row.id))throw new Error('Ижил тайлан давхар ирсэн байна.');seen.add(row.id);
      dates(row.period_start,row.period_end);if(!Object.hasOwn(M.kinds,row.period_type))throw new Error('Эх тайлангийн давтамж буруу байна.');
      kinds.add(row.period_type);departments.add(row.department_id);
      const totals=reportTotals(M.data(row.data??{}).metrics);
      return {id:row.id,title:M.text(row.title,200),period_start:row.period_start,period_end:row.period_end,period_type:row.period_type,fullyContained:row.period_start>=from&&row.period_end<=to,hasValues:totals.some(row=>row.actual!==null),totals};
    }).filter(row=>row.period_end>=from&&row.period_start<=to).sort((a,b)=>a.period_start.localeCompare(b.period_start)||String(a.id).localeCompare(String(b.id)));
    if(kinds.size>1||departments.size>1)throw new Error('Нэг төрлийн, нэг албаны тайланг тусад нь нэгтгэнэ.');
    const included=reports.filter(row=>row.fullyContained),partialReports=reports.length-included.length;
    for(let i=1;i<included.length;i++)if(included[i].period_start<=included[i-1].period_end)throw new Error('Эх тайлангийн хугацаа давхардсан тул дүнг давхар нэгтгэхгүй.');
    const groups=new Map();for(const report of included)for(const metric of report.totals)if(!groups.has(id(metric)))groups.set(id(metric),metric);
    const combined=[...groups].map(([key,first])=>{
      const observations=included.map(report=>report.totals.find(metric=>id(metric)===key)),present=observations.filter(Boolean),aggregation=present.every(metric=>metric.aggregation===first.aggregation)?first.aggregation:'ratio';
      const result={key:first.key,label:first.label,unit:first.unit,aggregation,actual:null,previous:null,target:null,partial:false,partialFields:{},reason:''};
      if(aggregation==='sum')for(const field of fields){const values=observations.map(row=>row?.[field]??null),known=values.filter(value=>value!==null),sum=known.length?finite(known.reduce((a,b)=>a+b,0)):null;result[field]=sum;result.partialFields[field]=values.some(value=>value===null)||present.some(row=>row.partialFields?.[field]===true||field==='actual'&&row.partial===true)||known.length>0&&sum===null;}
      else if(aggregation==='snapshot'){const latest=observations.at(-1);for(const field of fields){result[field]=latest?.[field]??null;result.partialFields[field]=result[field]===null;}result.reason='Сүүлийн тайлангийн үлдэгдэл; хугацаануудыг нэмээгүй.';}
      else if(included.length===1){for(const field of fields){result[field]=first[field];result.partialFields[field]=result[field]===null;}}
      else{for(const field of fields)result.partialFields[field]=true;result.reason='Хувь, дундажийг хугацаануудаар нэмэхгүй.';}
      result.partial=result.partialFields.actual||present.some(row=>row.partial===true);if(result.partial&&!result.reason)result.reason='Зарим хугацааны утга дутуу байна.';return result;
    });
    for(const metric of combined){const recipe=dependencies[metric.key];if(!recipe)continue;const expectedUnit=['net_result','basket_average'].includes(metric.key)?'₮':'%';if(metric.unit!==expectedUnit){for(const field of fields){metric[field]=null;metric.partialFields[field]=true;}metric.partial=true;metric.reason='Томьёоны нэгж таарахгүй байна.';continue;}const bases=recipe.map(([key,unit])=>combined.find(row=>row.key===key&&row.unit===unit));
      for(const field of fields){const values=bases.map(row=>row?.[field]??null),missing=bases.some(row=>!row||row.partialFields[field]===true)||values.some(value=>value===null);metric[field]=missing?null:finite(metric.key==='net_result'?values[0]-values[1]-values[2]:values[1]===0?NaN:values[0]/values[1]*(metric.key==='basket_average'?1:100));metric.partialFields[field]=missing||metric[field]===null;}
      metric.partial=metric.partialFields.actual;metric.reason=metric.partial?'Томьёоны суурь утга дутуу эсвэл хуваарь 0 байна.':'Нийлбэр суурь үзүүлэлтээс дахин тооцов.';
    }
    const totals=combined.map(metric=>({...metric,change:M.comparison(metric.actual,metric.previous,metric.unit,metric),achievement:M.achievement(metric.actual,metric.target)}));
    const coverage={totalReports:reports.length,includedReports:included.length,partialReports,withValues:reports.filter(row=>row.hasValues).length,missingReports:reports.filter(row=>!row.hasValues).length};
    const warnings=[];if(!reports.length)warnings.push('Сонгосон хугацаанд хадгалсан тайлан алга.');if(partialReports)warnings.push('Хугацаа нь хэсэгчлэн давхцсан эх тайланг жагсаалтад үлдээсэн. Дүнг өдөрт хуваагаагүй, нэгтгэсэн дүнд оруулаагүй.');if(reports.length&&!included.length)warnings.push('Энэ сонголтод бүтэн багтсан эх тайлан алга. Өдрийн задаргаа бүртгэгдээгүй бол өдрийн дүн тооцохгүй.');if(coverage.missingReports||totals.some(metric=>metric.partial))warnings.push('Бөглөөгүй утга байна. Хоосон утгыг 0 гэж тооцоогүй.');
    return {from,to,reports:copy(reports),totals,series:reports.map(row=>({id:row.id,from:row.period_start,to:row.period_end,label:row.period_start+' — '+row.period_end,fullyContained:row.fullyContained,values:copy(row.totals)})),coverage,warnings};
  }
  function periodPair(kind,{current,previous,today=global.MomoReportModel.today()}={}){
    const M=global.MomoReportModel;if(!['daily','weekly','monthly','custom'].includes(kind))throw Error('Харьцуулах хугацаагаа сонгоно уу.');
    const normalize=value=>{value=value??today;if(kind==='custom'){const r=typeof value==='object'?dates(value.from,value.to):dates(value,value);if(M.date(r.to)-M.date(r.from)>3660*86400000)throw Error('Нэг хугацааг 10 жилд багтаана уу.');return{...r,label:r.from+' — '+r.to};}value=typeof value==='object'?value.from:value;if(/^\d{4}-\d{2}$/u.test(value))value+='-01';M.date(value);if(kind==='daily')return{from:value,to:value,label:value};const p=M.period(kind,value);return{from:p.period_start,to:p.period_end,label:p.period_start+' — '+p.period_end};};
    const selected=normalize(current);let prior;if(previous)prior=normalize(previous);else{const d=new Date(M.date(selected.from));if(kind==='monthly')d.setUTCMonth(d.getUTCMonth()-1);else d.setUTCDate(d.getUTCDate()-(kind==='weekly'?7:kind==='custom'?(M.date(selected.to)-M.date(selected.from))/86400000+1:1));prior=normalize(kind==='custom'?{from:d.toISOString().slice(0,10),to:new Date(M.date(selected.from)-86400000).toISOString().slice(0,10)}:d.toISOString().slice(0,10));}
    if(prior.from===selected.from&&prior.to===selected.to)throw Error('Харьцуулах хоёр өөр хугацаа сонгоно уу.');return{kind,current:selected,previous:prior};
  }
  function comparePeriods(currentRows,previousRows,pair){
    const M=global.MomoReportModel,a=summarize(currentRows,pair.current),b=summarize(previousRows,pair.previous),goals=new Set(['target_progress','target_achievement','achievement']),ident=m=>JSON.stringify([m.key,m.unit]),kind=pair.kind??currentRows[0]?.period_type;
    let adjacent=false;if(['weekly','monthly'].includes(kind)){const current=M.period(kind,pair.current.from),prior=M.period(kind,new Date(M.date(pair.current.from)-86400000).toISOString().slice(0,10));adjacent=current.period_start===pair.current.from&&current.period_end===pair.current.to&&prior.period_start===pair.previous.from&&prior.period_end===pair.previous.to;}
    const fallbackText='Өмнөх эх тайлангүй тул гараар оруулсан өмнөх үеийн дүнг ашиглав.',selected=new Map([...b.totals,...a.totals].map(m=>[ident(m),m]));let usedEntered=false;
    const totals=[...selected].filter(([,m])=>!goals.has(m.key)).map(([key,m])=>{const c=a.totals.find(x=>ident(x)===key),p=b.totals.find(x=>ident(x)===key),actual=c?.actual??null,fallback=adjacent&&!Number.isFinite(p?.actual)&&Number.isFinite(c?.previous),previous=Number.isFinite(p?.actual)?p.actual:fallback?c.previous:null;if(fallback)usedEntered=true;return{...m,actual,previous,change:M.comparison(actual,previous,m.unit,m),achievement:null,partial:!c||c.partial,reason:[c?.reason||'',fallback?fallbackText:''].filter(Boolean).join(' '),previousSource:fallback?'entered_previous':Number.isFinite(p?.actual)?'saved_period':'missing'};});
    const series=[{from:pair.previous.from,to:pair.previous.to,label:pair.previous.label,fullyContained:true,values:totals.map(m=>({...m,actual:m.previous}))},{from:pair.current.from,to:pair.current.to,label:pair.current.label,fullyContained:true,values:totals.map(m=>({...m,actual:m.actual}))}];return{...a,totals,series,comparison:pair,previousReports:b.reports,warnings:[...a.warnings,...b.warnings.map(w=>'Эхний хугацаа: '+w),...(usedEntered?[fallbackText]:[])]};
  }
  global.MomoReportStatisticsModel=Object.freeze({range,summarize,periodPair,comparePeriods});
})(window);
