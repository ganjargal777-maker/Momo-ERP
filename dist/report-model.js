/* Periodic report calculations. Dates are calendar dates in Ulaanbaatar. */
(function (global) {
  'use strict';
  const kinds = Object.freeze({ weekly: 'Долоо хоног', monthly: 'Сар', quarterly: 'Улирал' });
  const types = Object.freeze({ management: 'Удирдлагын тайлан', marketing: 'Маркетингийн тайлан', online_sales: 'Цахим борлуулалтын тайлан', retail: 'Шууд борлуулалтын тайлан', finance: 'Санхүүгийн тайлан', purchasing: 'Бүтээгдэхүүн болон захиалга' });
  const accessLevels = Object.freeze({ none: 'Эрхгүй', view: 'Харах', edit: 'Засах' });
  const units = Object.freeze(['₮', '$', 'тоо', '%', 'хоног']);
  const definitions = {
    management: ['Удирдлагын тайлан', [['revenue','Нийт орлого','₮'],['orders','Захиалга','тоо'],['delivered','Хүргэгдсэн захиалга','тоо'],['expenses','Нийт зардал','₮'],['target_progress','Зорилтын биелэлт','%']]],
    marketing: ['Маркетингийн алба', [['ad_spend','Бүүстийн зардал','₮'],['ad_spend_usd','Бүүстийн зардал','$'],['leads','Дугаар / хандалт','тоо'],['orders','Захиалга','тоо'],['revenue','Орлого','₮'],['ad_share','Бүүст / орлого','%'],['views','Нийт үзэлт','тоо'],['organic_views','Органик үзэлт','тоо'],['paid_views','Төлбөртэй үзэлт','тоо'],['content','Бэлтгэсэн контент','тоо']]],
    online_sales: ['Цахим борлуулалтын алба', [['leads','Нийт дугаар','тоо'],['orders','Нийт захиалга','тоо'],['delivered','Хүргэгдсэн захиалга','тоо'],['cancelled','Цуцалсан захиалга','тоо'],['missed_calls','Алдсан дуудлага','тоо'],['conversion','Дугаараас захиалга болсон хувь','%'],['delivery_rate','Амжилттай хүргэлтийн хувь','%'],['website_revenue','Сайтын орлого','₮']]],
    retail: ['Шууд борлуулалтын алба', [['revenue','Борлуулалтын орлого','₮'],['transactions','Худалдан авалтын тоо','тоо'],['items_sold','Борлуулсан бараа','тоо'],['basket_average','Сагсны дундаж','₮'],['target_progress','Зорилтын биелэлт','%']]],
    finance: ['Санхүүгийн алба', [['revenue','Нийт орлого','₮'],['delivery_revenue','Хүргэлтийн орлого','₮'],['retail_revenue','Дэлгүүрийн орлого','₮'],['cost','Барааны өртөг','₮'],['expenses','Нийт зардал','₮'],['net_result','Орлого − өртөг − зардал','₮'],['purchases','Бараа захиалгын төлбөр','₮'],['planned_expenses','Дараагийн үеийн зардлын төлөвлөгөө','₮'],['payables','Өглөг','₮']]],
    purchasing: ['Бүтээгдэхүүн болон захиалга', [['stock_quantity','Агуулахын үлдэгдэл','тоо'],['stock_value','Бүртгэсэн нөөцийн өртөг','₮'],['items_sold','Борлуулсан бараа','тоо'],['received','Ирсэн бараа','тоо'],['ordered','Захиалсан бараа','тоо'],['stock_days','Нөөц хүрэлцэх хоног','хоног']]]
  };
  const text = (value, limit = 1000) => String(value ?? '').trim().slice(0, limit);
  function departmentsFor(context,type,{actorId,manage=false}={}) {
    if(!Object.hasOwn(types,type))return [];
    return (context?.departments??[]).filter(department=>department.active!==false&&department.template_key===type&&
      (manage||(context.assignments??[]).some(assignment=>assignment.department_id===department.id&&assignment.user_id===actorId)));
  }
  function access(value) {
    if(value&&typeof value==='object'&&!Array.isArray(value)&&!Object.hasOwn(value,'purchasing'))value={...value,purchasing:'none'};
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(types).some(type=>!Object.hasOwn(value,type)||!Object.hasOwn(accessLevels,value[type])))throw new Error('Тайлангийн эрхийг Эрхгүй, Харах эсвэл Засах гэж сонгоно уу.');
    return Object.fromEntries(Object.keys(types).map(type=>[type,value[type]]));
  }
  function accessFor(context,userId) {
    return Object.fromEntries(Object.keys(types).map(type=>{
      const ids=(context?.departments??[]).filter(department=>department.active!==false&&department.template_key===type).map(department=>department.id);
      const assignments=(context?.assignments??[]).filter(item=>item.user_id===userId&&ids.includes(item.department_id));
      return [type,assignments.some(item=>item.can_edit===true)?'edit':assignments.length?'view':'none'];
    }));
  }
  const sameAccess=(left,right)=>Object.keys(types).every(type=>left?.[type]===right?.[type]);
  function number(value) {
    if (value === '' || value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
    if (!['string','number'].includes(typeof value)) throw new Error('Тоон талбарт зөв утга оруулна уу.');
    const result = Number(value);
    if (!Number.isFinite(result) || Math.abs(result) >= 1e12) throw new Error('Тоон утга −1 их наядаас их, 1 их наядаас бага байна.');
    return result;
  }
  function today(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const part = type => parts.find(item => item.type === type).value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  function date(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value ?? '')) throw new Error('Огноог зөв оруулна уу.');
    const result = new Date(`${value}T12:00:00Z`);
    if (!Number.isFinite(result.getTime()) || result.toISOString().slice(0,10) !== value) throw new Error('Огноог зөв оруулна уу.');
    return result;
  }
  const iso = value => value.toISOString().slice(0,10);
  function period(kind, anchor = today()) {
    if (!Object.hasOwn(kinds,kind)) throw new Error('Тайлангийн давтамж буруу байна.');
    const start = date(anchor), end = date(anchor);
    if (kind === 'weekly') { const offset = (start.getUTCDay() + 6) % 7; start.setUTCDate(start.getUTCDate()-offset); end.setTime(start.getTime()); end.setUTCDate(end.getUTCDate()+6); }
    else { start.setUTCDate(1); if (kind === 'quarterly') start.setUTCMonth(Math.floor(start.getUTCMonth()/3)*3); end.setTime(start.getTime()); end.setUTCMonth(end.getUTCMonth()+(kind === 'quarterly' ? 3 : 1)); end.setUTCDate(0); }
    return { period_type: kind, period_start: iso(start), period_end: iso(end) };
  }
  function nextPeriod(row) { const anchor = date(row.period_end); anchor.setUTCDate(anchor.getUTCDate()+1); return period(row.period_type,iso(anchor)); }
  function readOnly(row, now = today()) { return Boolean(row?.archived_at) || Boolean(row?.period_end && row.period_end < now) || Boolean(row?.period_start && row.period_start > now); }
  function aggregation(key,unit) { return unit === '%' || /average|rate|share|conversion|progress/iu.test(key) ? 'ratio' : /stock|balance|payable|followers/iu.test(key) || unit === 'хоног' ? 'snapshot' : 'sum'; }
  function metric(raw = {}, index = 0) {
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Үзүүлэлтийн бүтэц буруу байна.');
    const key = text(raw.key,80) || `custom_${index+1}`;
    const unit = text(raw.unit,20) || 'тоо';
    return { key, label: text(raw.label,160), scope: text(raw.scope,120), unit,
      actual: number(raw.actual), previous: number(raw.previous), target: number(raw.target),
      aggregation: ['sum','snapshot','ratio'].includes(raw.aggregation) ? raw.aggregation : aggregation(key,unit) };
  }
  function data(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Тайлангийн бүтэц буруу байна.');
    if ((raw.metrics?.length ?? 0)>150 || (raw.actions?.length ?? 0)>100) throw new Error('Нэг тайланд 150 үзүүлэлт, 100 хүртэл ажил оруулна уу.');
    if (raw.metrics !== undefined && !Array.isArray(raw.metrics) || raw.actions !== undefined && !Array.isArray(raw.actions)) throw new Error('Тайлангийн мөрүүд буруу байна.');
    return { metrics: (raw.metrics ?? []).map(metric), summary: text(raw.summary,12000), completed: text(raw.completed,12000), issues: text(raw.issues,12000), next_plan: text(raw.next_plan,12000),
      actions: (raw.actions ?? []).map(raw => ({ title: text(raw.title,500), owner: text(raw.owner,160), due_date: raw.due_date ? iso(date(raw.due_date)) : '', status: ['planned','in_progress','done','blocked'].includes(raw.status) ? raw.status : 'planned', note: text(raw.note,2000) })), exchange_rate: number(raw.exchange_rate), ...(raw.product_order!=null?{product_order:productOrder(raw.product_order)}:{}) };
  }
  function productOrder(raw){if(!global.MomoProductOrderReport)throw Error('Бүтээгдэхүүний тайлангийн модуль ачаалагдсангүй. Хуудсаа шинэчилнэ үү.');return global.MomoProductOrderReport.normalize(raw);}
  function template(key) {
    const source = Object.hasOwn(definitions,key) ? definitions[key] : definitions.management;
    return data({ metrics: source[1].map(([key,label,unit]) => ({key,label,unit,scope:'',aggregation:aggregation(key,unit)})), ...(key==='purchasing'&&global.MomoProductOrderReport?{product_order:global.MomoProductOrderReport.normalize()}:{}) });
  }
  const lowerBetter=new Set(['ad_spend','ad_spend_usd','ad_share','expenses','expense','cost','costs','purchase_cost','delivery_cost','shipping_cost','transport_cost','cargo_cost','cost_per_lead','cost_per_order','refunds','refund_amount','refund_rate','cancel_rate','cancelled','canceled','cancellations','cancelled_orders','cancelled_rate','cancellation_rate','returned','returns','return_rate','missed_calls','payables','overdue','stockout','stockout_risk']);
  const neutralChange=new Set(['stock_quantity','stock_value','stock_days','received','ordered','purchases','planned_expenses','next_budget','exchange_rate']);
  function comparison(current, previous, unit, metric = {}) {
    current = number(current); previous = number(previous);const key=typeof metric==='string'?metric:metric?.key??'',direction=lowerBetter.has(key)?'lower':neutralChange.has(key)?'neutral':'higher',base={delta:null,deltaUnit:unit==='%'?'пункт':unit,percent:null,sign:0,direction,impact:'unknown'};
    if (current === null || previous === null) return { value: null, label: 'Харьцуулах утга дутуу',...base };
    const delta=current-previous,percent=previous===0?null:delta/Math.abs(previous)*100,sign=Math.sign(delta),impact=sign===0||direction==='neutral'?'neutral':(direction==='lower'?-sign:sign)>0?'positive':'negative';
    return {value:unit==='%'?delta:percent,unit:unit==='%'?'пункт':'%',label:previous===0&&unit!=='%'?'Өмнөх утга 0':unit==='%'?'Хувийн зөрүү':'Өөрчлөлт',...base,delta,percent,sign,impact};
  }
  function changeText(change,unit='') {if(!change||change.delta===null||change.delta===undefined)return '—';const signed=(v,u)=>(v>0?'+':'')+format(v,u);return signed(change.delta,change.deltaUnit??(unit==='%'?'пункт':unit))+' · '+(change.percent===null?'— %':signed(change.percent,'%'));}
  function achievement(actual,target) { actual=number(actual); target=number(target); return actual === null || target === null || target <= 0 ? null : actual/target*100; }
  const formulas={ad_share:[['ad_spend','₮'],['revenue','₮']],conversion:[['orders','тоо'],['leads','тоо']],delivery_rate:[['delivered','тоо'],['orders','тоо']],basket_average:[['revenue','₮'],['transactions','тоо']],net_result:[['revenue','₮'],['cost','₮'],['expenses','₮']]};
  function derivedMetrics(metrics) {
    const rows=metrics.map(metric),computed=new Set();
    rows.forEach((row,index)=>{
      const recipe=formulas[row.key];if(!recipe)return;
      computed.add(index);
      const source=recipe.map(([key,unit])=>rows.filter(item=>item.key===key&&item.unit===unit&&item.scope===row.scope));
      if(row.unit!==(row.key==='basket_average'||row.key==='net_result'?'₮':'%')||source.some(matches=>matches.length!==1)){for(const field of ['actual','previous','target'])row[field]=null;return;}
      for(const field of ['actual','previous','target']) {
        const values=source.map(matches=>matches[0][field]);
        const value=values.some(value=>value===null)?null:row.key==='net_result'?values[0]-values[1]-values[2]:values[1]===0?null:values[0]/values[1]*(row.key==='basket_average'?1:100);
        row[field]=value!==null&&(!Number.isFinite(value)||Math.abs(value)>=1e12)?null:value;
      }
    });
    return {metrics:rows,computed};
  }
  function withDerived(raw) {const result=data(raw);result.metrics=derivedMetrics(result.metrics).metrics;if(result.product_order&&global.MomoProductOrderReport)result.metrics=global.MomoProductOrderReport.metrics(result);return result;}
  function totals(metrics) {
    const groups = new Map();
    metrics.map(metric).forEach(row => { const id = JSON.stringify([row.key,row.unit]); if(!groups.has(id)) groups.set(id,[]); groups.get(id).push(row); });
    return [...groups.values()].map(rows => {
      const first=rows[0], base={key:first.key,label:first.label,unit:first.unit};
      if(rows.some(row=>row.aggregation!=='sum'||aggregation(row.key,row.unit)!=='sum') || first.unit==='%') return {...base,actual:null,previous:null,target:null,reason:'Хувь, дундаж болон үлдэгдлийг нэмэхгүй'};
      const totalRows=rows.filter(row=>!row.scope || /^(total|нийт)$/iu.test(row.scope));
      const scopes=rows.map(row=>!row.scope||/^(total|нийт)$/iu.test(row.scope)?'__total__':row.scope.toLocaleLowerCase());
      if(new Set(scopes).size!==scopes.length) return {...base,actual:null,previous:null,target:null,reason:'Ижил хүрээтэй мөр давхардсан'};
      const scoped=rows.filter(row=>row.scope&&!/^(total|нийт)$/iu.test(row.scope));
      const chosen=field=>totalRows.some(row=>row[field]!==null)?totalRows:scoped.length?scoped:totalRows;
      const sum=field=>chosen(field).every(row=>row[field]===null) ? null : chosen(field).reduce((value,row)=>value+(row[field]??0),0);
      const partialFields=Object.fromEntries(['actual','previous','target'].map(field=>[field,chosen(field).some(row=>row[field]===null)]));
      return {...base,actual:sum('actual'),previous:sum('previous'),target:sum('target'),partial:partialFields.actual,partialFields,source:totalRows.some(row=>row.actual!==null)?'total':'scopes'};
    });
  }
  function validate(row) {
    if(!row || !text(row.title,201) || String(row.title).trim().length>200) throw new Error('Тайлангийн нэрийг 200 тэмдэгтэд багтаана уу.');
    const expected=period(row.period_type,row.period_start);
    if(expected.period_start!==row.period_start || expected.period_end!==row.period_end) throw new Error('Долоо хоног Даваа–Ням, сар болон улирал бүтэн хугацаатай байна.');
    const result=withDerived(row.data);
    if(result.product_order)result.product_order=global.MomoProductOrderReport.validate(result.product_order);
    if(result.metrics.some(row=>!row.label)) throw new Error('Үзүүлэлт бүрд нэр оруулна уу.');
    if(result.actions.some(row=>!row.title)) throw new Error('Төлөвлөсөн ажил бүрд нэр оруулна уу.');
    if(result.exchange_rate!==null && (result.exchange_rate<=0||result.exchange_rate>1e6)) throw new Error('Валютын ханш 0-ээс их, 1 саяас ихгүй байна.');
    if(new TextEncoder().encode(JSON.stringify(result)).length>(result.product_order?2097152:190000)) throw new Error('Тайлангийн мэдээлэл хэт их байна. Тайлбар эсвэл мөрийн тоогоо багасгана уу.');
    return {...row,...expected,title:row.title.trim(),data:result};
  }
  const format = (value, unit = '') => { if(value===null||value===undefined||value===''||typeof value==='string'&&!value.trim())return '—';const parsed=typeof value==='number'||typeof value==='string'?Number(value):NaN;return !Number.isFinite(parsed) ? '—' : `${new Intl.NumberFormat('mn-MN',{maximumFractionDigits:2}).format(parsed)}${unit ? ` ${unit}` : ''}`; };
  global.MomoReportModel=Object.freeze({kinds,types,accessLevels,access,accessFor,sameAccess,units,definitions,departmentsFor,text,number,today,date,period,nextPeriod,readOnly,aggregation,metric,data,template,comparison,changeText,achievement,derivedMetrics,withDerived,totals,validate,format});
})(window);
