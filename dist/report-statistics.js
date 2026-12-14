/* Saved report statistics. Existing tenant/department RLS remains authoritative. */
(function(global){
  'use strict';
  const h=value=>String(value??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const presets={day:'Өдөр',week:'Долоо хоног',month:'Сар',custom:'Дурын хугацаа'};
  let active=null;
  function init(){
    const root=document.querySelector('#report-statistics-root'),auth=global.nexerpAuth,M=global.MomoReportModel,A=global.MomoReportStatisticsModel;
    if(!root||!auth?.can?.('periodic_reports.view')||!M||!A)return;
    if(active?.auth===auth)return;
    active?.controller.abort();
    const controller=new AbortController(),service=new global.MomoReportService(auth);
    const state={auth,controller,context:null,type:'management',kind:'weekly',preset:'month',...A.range('month',{today:M.today()}),summary:null,sourceRows:[],automatic:null,autoError:'',autoMetric:'orders',exporting:false,exportError:'',metric:'',loading:false,error:'',revision:0};active=state;
    const current=()=>active===state&&global.nexerpAuth===auth;
    const departments=()=>state.context?.departments?.filter(d=>d.active!==false&&Object.hasOwn(M.types,d.template_key))??[];
    const department=()=>departments().find(d=>d.template_key===state.type);
    const metricId=m=>JSON.stringify([m.key,m.unit]);
    const option=(value,label,selected)=>`<option value="${h(value)}"${value===selected?' selected':''}>${h(label)}</option>`;
    const availableMetrics=()=>[...new Map([...(state.summary?.series??[]).flatMap(row=>row.values),...(state.summary?.totals??[])].map(metric=>[metricId(metric),metric])).values()];
    const autoSeriesKey=key=>key==='website_revenue'?'revenue':key==='revenue'&&state.type==='finance'?'income':key;
    function autoChart(metrics){
      const series=state.automatic?.series??[],options=metrics.filter(m=>m.available!==false&&series.some(row=>Number.isFinite(row[autoSeriesKey(m.key)])));
      if(!options.length)return '';
      if(!options.some(m=>m.key===state.autoMetric))state.autoMetric=options[0].key;
      const metric=options.find(m=>m.key===state.autoMetric),values=series.map(row=>row[autoSeriesKey(metric.key)]).filter(Number.isFinite),min=Math.min(0,...values),top=Math.max(0,...values),max=top===min?1:top,width=Math.max(640,series.length*45+60),step=(width-60)/Math.max(1,series.length),y=v=>20+(max-v)/(max-min)*135,zero=y(0);
      return `<div class="report-section-head"><h3>Өдөр бүрийн ERP бүртгэл</h3><label>Үзүүлэлт<select data-stat-auto-metric>${options.map(m=>option(m.key,m.label+' · '+m.unit,state.autoMetric)).join('')}</select></label></div><div class="report-stat-chart-scroll"><svg role="img" aria-label="Өдөр бүрийн ${h(metric.label)}" viewBox="0 0 ${width} 210" style="min-width:${width}px"><title>${h(metric.label)} · ${h(metric.unit)}</title><line x1="38" y1="${zero}" x2="${width-12}" y2="${zero}" stroke="#c4d8d0"/>${series.map((row,i)=>{const v=row[autoSeriesKey(metric.key)],bar=Number.isFinite(v)?Math.max(1,Math.abs(y(v)-zero)):0;return `<rect x="${42+i*step}" y="${Number.isFinite(v)?Math.min(zero,y(v)):zero}" width="${Math.max(3,step-12)}" height="${bar}" rx="2" fill="${v<0?'#b65b52':'#197b5b'}"><title>${h(row.date)}: ${h(M.format(v,metric.unit))}</title></rect><text x="${42+i*step+step/2-6}" y="178" text-anchor="middle">${h(row.date?.slice(5))}</text>`;}).join('')}<text x="38" y="202">${h(metric.unit)} · Бүртгэлгүй өдөр 0, боломжгүй эх сурвалжийг тооцоогүй</text></svg></div>`;
    }
    function automaticResults(){
      if(state.autoError)return `<p class="report-stat-warnings" role="status">${h(state.autoError)}</p>`;
      const data=state.automatic;if(!data)return '';
      const metrics=data.current?.metrics??[],prior=data.previous?.metrics??[];
      const cards=metrics.map(m=>{const p=prior.find(x=>x.key===m.key&&x.unit===m.unit),comparison=M.comparison(m.available===false?null:m.actual,p?.available===false?null:p?.actual,m.unit);return `<article data-auto-metric="${h(m.key)}"><span>${h(m.label)}</span><strong>${h(M.format(m.available===false?null:m.actual,m.unit))}</strong><small>${m.available===false?'Эх өгөгдөл бүртгэгдээгүй':'ERP бүртгэлээс автоматаар'}</small>${comparison.value!==null?`<small>Өмнөх ижил хугацаанаас ${h(M.format(comparison.value,comparison.unit))}</small>`:''}</article>`;}).join('');
      const components=(data.components??[]).map(c=>{
        let report;try{report=A.summarize(c.rows??[],{from:state.from,to:state.to});}catch{return '';}
        const key=c.department?.template_key,open=departments().some(d=>d.template_key===key);
        return `<article class="report-stat-department" data-stat-department="${h(key)}"><header><h3>${h(M.types[key]||c.department?.name)}</h3>${open?`<button type="button" class="btn secondary" data-stat-component="${h(key)}">Албын тайлан</button>`:'<small>Нэгдсэн харагдац</small>'}</header><p>${report.coverage.withValues} тоон мэдээлэлтэй эх тайлан</p><dl>${report.totals.map(m=>`<div><dt>${h(m.label)}</dt><dd>${h(M.format(m.actual,m.unit))}${m.partial?' *':''}</dd>${m.achievement!==null?`<small>Биелэлт ${h(M.format(m.achievement,'%'))}</small>`:''}</div>`).join('')||'<p class="report-muted">Албын тайлангийн үзүүлэлт хараахан бөглөгдөөгүй.</p>'}</dl>${(c.rows??[]).filter(row=>row.data?.issues||row.data?.next_plan).map(row=>`<details><summary>${h(row.period_start)} — ${h(row.period_end)} · Асуудал, төлөвлөгөө</summary><p>${h(row.data.issues||'Асуудал бүртгээгүй')}</p><p>${h(row.data.next_plan||'Дараагийн төлөвлөгөө бүртгээгүй')}</p></details>`).join('')}</article>`;
      }).join('');
      return `<section class="report-stat-automatic"><header><h3>${state.type==='management'?'Удирдлагын нэгдсэн самбар':'ERP-ийн автомат тайлан'}</h3><p>Бодит бүртгэлээс · ${h(data.current?.from)} — ${h(data.current?.to)} · Өмнөх ижил хугацаа ${h(data.previous?.from)} — ${h(data.previous?.to)}</p></header>${(data.warnings??[]).map(w=>`<p class="report-stat-warnings">${h(w)}</p>`).join('')}<div class="report-stat-cards">${cards}</div>${autoChart(metrics)}${components?`<h3>Таван албын мэдээлэл</h3><p class="report-muted">Албын дүнг тус тусад нь харуулна. Маркетингийн хамааруулсан орлогыг борлуулалтын орлоготой давхар нэмэхгүй.</p><div class="report-stat-departments">${components}</div>`:''}</section>`;
    }
    function narratives(){
      const rows=state.sourceRows.filter(row=>['summary','completed','issues','next_plan'].some(key=>row.data?.[key])||row.data?.actions?.length);
      if(!rows.length)return '';
      return `<section class="report-stat-narratives"><h3>Гүйцэтгэл, асуудал, дараагийн төлөвлөгөө</h3>${rows.map(row=>`<details><summary>${h(row.title)} · ${h(row.period_start)} — ${h(row.period_end)}</summary>${[['summary','Товч дүгнэлт'],['completed','Гүйцэтгэл'],['issues','Асуудал ба шийдвэрлэх арга'],['next_plan','Дараагийн ажлын төлөвлөгөө']].map(([key,label])=>row.data[key]?`<h4>${label}</h4><p>${h(row.data[key])}</p>`:'').join('')}${row.data.actions?.length?`<h4>Хариуцсан ажил, арга хэмжээ</h4><ul>${row.data.actions.map(action=>`<li>${h(action.title)} · ${h(action.due_date||action.due||'Хугацаа заагаагүй')} · ${h(action.status||'Төлөвлөсөн')}</li>`).join('')}</ul>`:''}</details>`).join('')}</section>`;
    }
    const canMeeting=()=>{const d=departments().find(d=>d.template_key==='management');return Boolean(d&&(service.can('reports.manage')||state.context?.assignments?.some(a=>a.user_id===service.actorId&&a.department_id===d.id)));};
    async function meetingDownload(){if(state.loading||state.exporting||!current()||!canMeeting())return;const revision=state.revision;state.exporting=true;state.exportError='';render();try{if(!global.MomoReportMeetingExport?.download)throw Error('Хурлын PPT хэрэгсэл ачаалагдаагүй байна. Хуудсаа шинэчилнэ үү.');const data=await service.meetingData({from:state.from,to:state.to,kind:state.kind});if(!current()||revision!==state.revision)return;await global.MomoReportMeetingExport.download(data);}catch(error){if(current())state.exportError=error.message||'Хурлын PPT бэлтгэж чадсангүй.';}finally{if(current()){state.exporting=false;render();}}}
    async function download(format){
      if(state.exporting||!state.summary||!current())return;
      state.exporting=true;state.exportError='';render();
      try{
        if(!global.MomoReportExport?.download)throw new Error('Татах хэрэгсэл ачаалагдаагүй байна. Хуудсаа шинэчлээд дахин оролдоно уу.');
        await global.MomoReportExport.download(format,{title:M.types[state.type],type:state.type,from:state.from,to:state.to,kind:state.kind,summary:state.summary,automatic:state.automatic,sourceRows:state.sourceRows});
      }catch(error){if(current())state.exportError=String(error.message||'Файл бэлтгэж чадсангүй. Тоон тайлан хэвийн харагдана.');}
      finally{if(current()){state.exporting=false;render();}}
    }
    function chart(){
      const summary=state.summary,metric=availableMetrics().find(m=>metricId(m)===state.metric);
      if(!metric)return '<p class="report-stat-empty">Энэ хугацаанд график гаргах тоон үзүүлэлт бүртгэгдээгүй.</p>';
      const points=summary.series.map(row=>({...row,value:row.values.find(m=>metricId(m)===state.metric)}));
      const values=points.flatMap(p=>[p.value?.actual,p.value?.target]).filter(Number.isFinite);
      if(!values.length)return '<p class="report-stat-empty">Сонгосон үзүүлэлтийн тоо бүртгэгдээгүй. Хоосон утгыг 0 гэж тооцоогүй.</p>';
      const width=Math.max(640,points.length*84+64),height=230,min=Math.min(0,...values),max=Math.max(0,...values),span=max-min||1;
      const y=v=>20+(max-v)/span*140,zero=y(0),step=(width-70)/Math.max(points.length,1);
      return `<div class="report-stat-chart-scroll"><svg role="img" aria-label="${h(metric.label)} · эх тайлангийн хугацаагаар" viewBox="0 0 ${width} ${height}" style="min-width:${width}px"><title>${h(metric.label)} · ${h(metric.unit)}</title><line x1="38" y1="${zero}" x2="${width-16}" y2="${zero}" stroke="#c4d8d0"/>${points.map((point,index)=>{
        const x=44+index*step,actual=point.value?.actual,target=point.value?.target,label=point.from.slice(5)+'–'+point.to.slice(5);
        const bar=Number.isFinite(actual)?`<rect x="${x}" y="${Math.min(zero,y(actual))}" width="${Math.min(38,step-12)}" height="${Math.max(1,Math.abs(y(actual)-zero))}" rx="3" fill="${point.fullyContained?'#197b5b':'#a9bfb7'}"><title>${h(point.from)} — ${h(point.to)}: ${h(M.format(actual,metric.unit))}${point.fullyContained?'':' · Нийлбэрт ороогүй бүтэн эх үе'}</title></rect><text x="${x+18}" y="${actual>=0?Math.max(12,y(actual)-7):y(actual)+15}" text-anchor="middle">${h(M.format(actual))}</text>`:`<text x="${x+18}" y="${zero-10}" text-anchor="middle">—</text>`;
        return `${bar}${Number.isFinite(target)?`<line x1="${x-3}" x2="${x+43}" y1="${y(target)}" y2="${y(target)}" stroke="#b06d26" stroke-width="2" stroke-dasharray="4 3"><title>Зорилт: ${h(M.format(target,metric.unit))}</title></line>`:''}<text x="${x+18}" y="195" text-anchor="middle">${h(label)}</text>`;
      }).join('')}<text x="38" y="222">${h(metric.unit)} · ${h(M.kinds[state.kind])}ийн эх тайлан</text></svg></div><p class="report-muted">Ногоон: гүйцэтгэл · Тасархай: зорилт · Саарал: сонгосон хугацаатай хэсэгчлэн давхцсан бүтэн эх үе; нийлбэрт ороогүй.</p>`;
    }
    function results(){
      const s=state.summary;if(!s)return '';
      const coverage=s.coverage;
      return `<div class="report-stat-scope"><strong>${h(s.from)} — ${h(s.to)}</strong><span>${coverage.includedReports} бүтэн эх тайлан · ${coverage.withValues} тоон мэдээлэлтэй · ${coverage.partialReports} хэсэгчлэн давхцсан</span></div>${s.warnings.length?`<div class="report-stat-warnings" role="status">${s.warnings.map(w=>`<p>${h(w)}</p>`).join('')}</div>`:''}${!s.reports.length?'<p class="report-stat-empty">Сонгосон хугацаанд хадгалсан тайлан алга. Өөр хугацаа сонгох эсвэл доорх хэсэгт тайлангаа бөглөнө үү.</p>':`<div class="report-stat-cards">${s.totals.map(m=>`<article data-stat-total="${h(m.key)}" data-unit="${h(m.unit)}"><span>${h(m.label)}</span><strong>${h(M.format(m.actual,m.unit))}</strong><small>${m.partial?'Дутуу бүртгэлтэй · ':''}${h(m.reason||'Бүртгэгдсэн дүн')}</small>${m.change?.value!==null&&m.change?.value!==undefined?`<small>Өмнөх үеэс ${h(M.format(m.change.value,m.change.unit))}</small>`:''}${m.achievement!==null&&m.achievement!==undefined?`<small>Зорилтын биелэлт ${h(M.format(m.achievement,'%'))}</small>`:''}</article>`).join('')}</div><section class="report-stat-chart"><div class="report-section-head"><h3>Үзүүлэлтийн график</h3><label>Үзүүлэлт<select data-stat-metric aria-label="Графикийн үзүүлэлт">${availableMetrics().map(m=>option(metricId(m),m.label+' · '+m.unit,state.metric)).join('')}</select></label></div>${chart()}</section><div class="report-table-wrap"><table class="report-stat-table"><thead><tr><th>Эх тайлангийн хугацаа</th><th>Тайлан</th><th>Тоон үзүүлэлт</th><th>Хугацааны нийлбэр</th></tr></thead><tbody>${s.reports.map(row=>`<tr><td>${h(row.period_start)}<br>${h(row.period_end)}</td><td>${h(row.title)}</td><td>${row.hasValues?'Бүртгэлтэй':'Бөглөөгүй'}</td><td>${row.fullyContained?'Бүтнээр багтсан':'Хэсэгчлэн давхцсан · нийлбэрт ороогүй'}</td></tr>`).join('')}</tbody></table></div>`}`;
    }
    function render(){
      if(!current())return;
      const choices=departments();
      root.innerHTML=`<section class="report-statistics" aria-labelledby="report-stat-title"><header class="report-stat-heading"><div><p class="report-eyebrow">MOMO · ӨГӨГДЛИЙН ТАЙЛАН</p><h2 id="report-stat-title">Тооцоо, график, статистик</h2><p>Хадгалсан бодит тайлангийн өгөгдөл · AI холболтоос хамаарахгүй</p></div><div class="report-buttons"><button type="button" class="btn secondary" data-stat-entry>Тайлан бөглөх</button>${auth.can('periodic_reports.manage')||state.context?.capabilities?.can_delegate===true?'<button type="button" class="btn secondary" data-stat-access>Тайлангийн эрх</button>':''}</div></header><form data-stat-form><div class="report-stat-presets" role="group" aria-label="Тайлангийн хугацаа">${Object.entries(presets).map(([key,label])=>`<button type="button" data-stat-preset="${key}" aria-pressed="${state.preset===key}" class="${state.preset===key?'active':''}">${label}</button>`).join('')}</div><div class="report-stat-filters"><label>Тайлангийн төрөл<select name="type" data-stat-type aria-label="Статистикийн тайлангийн төрөл"${!choices.length?' disabled':''}>${choices.map(d=>option(d.template_key,M.types[d.template_key],state.type)).join('')}</select></label><label>Эх тайлангийн давтамж<select name="kind" data-stat-kind>${Object.entries(M.kinds).map(([key,label])=>option(key,label,state.kind)).join('')}</select></label><label>Эхлэх огноо<input name="from" data-stat-from type="date" required value="${h(state.from)}"></label><label>Дуусах огноо<input name="to" data-stat-to type="date" required value="${h(state.to)}"></label><button id="report-stat-run" class="btn primary" type="submit"${state.loading?' disabled':''}>${state.loading?'Тайлан гаргаж байна…':'Тайлан гаргах'}</button></div></form><p class="report-muted report-stat-definition">Зөвхөн сонгосон эх давтамжийг нэгтгэнэ. Долоо хоног, сарын дүнг давхар нэмэхгүй; бүртгэгдээгүй өдрийн задаргааг зохиохгүй.</p><div class="report-stat-exports"><span>Тайлан татах</span>${canMeeting()?'<button type="button" class="btn primary" data-stat-meeting'+(state.loading||state.exporting?' disabled':'')+'>Хурлын нэгдсэн PPT · 5 алба</button>':''}${[['xlsx','Excel'],['pdf','PDF'],['pptx','PPT']].map(([format,label])=>`<button type="button" class="btn secondary" data-stat-export="${format}"${state.loading||state.exporting||!state.summary?' disabled':''}>${label}</button>`).join('')}${state.exporting?'<small role="status">Файл бэлтгэж байна…</small>':''}${state.exportError?`<small role="alert">${h(state.exportError)}</small>`:''}</div><div data-stat-result aria-live="polite" aria-busy="${state.loading}">${state.loading?'<p class="report-stat-empty" role="status">Хадгалсан өгөгдлөөс тайлан гаргаж байна…</p>':state.error?`<p class="report-alert error" role="alert">${h(state.error)}</p>`:automaticResults()+results()+(state.type==='purchasing'&&global.MomoProductOrderReport?global.MomoProductOrderReport.statisticsHTML({automatic:state.automatic?.product_order,sourceRows:state.sourceRows}):'')+narratives()}</div></section>`;
    }
    async function load({refreshContext=false}={}){
      if(!current())return;
      const revision=++state.revision;state.loading=true;state.error='';state.exportError='';state.summary=null;state.automatic=null;state.autoError='';state.sourceRows=[];render();
      try{
        if(!state.context||refreshContext){const context=await service.context();if(!current()||revision!==state.revision)return;state.context=context;}
        if(!department())state.type=departments()[0]?.template_key??'management';
        const selected=department();if(!selected)throw new Error('Энэ хэрэглэгчид тайлан харах эрх оноогоогүй байна.');
        const range=A.range('custom',{from:state.from,to:state.to});
        const previousFrom=state.kind==='weekly'&&global.MomoReportWeeklyComparison?new Date(M.date(range.from)-7*86400000).toISOString().slice(0,10):range.from;
        const [saved,automatic]=await Promise.allSettled([service.statistics({departmentId:selected.id,...range,from:previousFrom,kind:state.kind}),service.dataSummary({departmentId:selected.id,...range,kind:state.kind})]);
        if(!current()||revision!==state.revision)return;
        if(automatic.status==='fulfilled')state.automatic=automatic.value;else state.autoError='ERP-ийн автомат нэгтгэлийг уншиж чадсангүй. Хадгалсан тайлан хэвийн харагдана.';
        if(saved.status==='fulfilled')state.sourceRows=(global.MomoReportWeeklyComparison?.rows(saved.value.rows)??saved.value.rows).filter(r=>r.period_end>=range.from&&r.period_start<=range.to);else if(state.automatic)state.sourceRows=state.automatic.manual?.rows??[];else throw saved.reason;
        state.summary=A.summarize(state.sourceRows,range);
        const metrics=availableMetrics();if(!metrics.some(m=>metricId(m)===state.metric))state.metric=metricId(metrics.find(m=>m.key==='revenue'&&m.actual!==null)||metrics.find(m=>m.actual!==null)||metrics[0]||{key:'',unit:''});
      }catch(error){if(current()&&revision===state.revision)state.error=String(error.message||'Тайлан уншиж чадсангүй. Дахин оролдоно уу.');}
      finally{if(current()&&revision===state.revision){state.loading=false;render();}}
    }
    root.addEventListener('submit',event=>{if(!event.target.matches('[data-stat-form]'))return;event.preventDefault();state.from=event.target.elements.from.value;state.to=event.target.elements.to.value;load({refreshContext:true});},{signal:controller.signal});
    root.addEventListener('change',event=>{
      if(event.target.matches('[data-stat-metric]')){state.metric=event.target.value;render();return;}
      if(event.target.matches('[data-stat-auto-metric]')){state.autoMetric=event.target.value;render();return;}
      if(event.target.matches('[data-stat-type]')){state.type=event.target.value;load();}
      else if(event.target.matches('[data-stat-kind]')){state.kind=event.target.value;load();}
      else if(event.target.matches('[data-stat-from],[data-stat-to]')){state.from=root.querySelector('[data-stat-from]').value;state.to=root.querySelector('[data-stat-to]').value;state.preset='custom';root.querySelectorAll('[data-stat-preset]').forEach(button=>{button.classList.toggle('active',button.dataset.statPreset==='custom');button.setAttribute('aria-pressed',String(button.dataset.statPreset==='custom'));});}
    },{signal:controller.signal});
    root.addEventListener('click',event=>{
      const preset=event.target.closest('[data-stat-preset]');if(preset){state.preset=preset.dataset.statPreset;if(state.preset==='custom'){render();root.querySelector('[data-stat-from]').focus();return;}Object.assign(state,A.range(state.preset,{today:M.today()}));load();return;}
      if(event.target.closest('[data-stat-meeting]')){meetingDownload();return;}
      const exportButton=event.target.closest('[data-stat-export]');if(exportButton){download(exportButton.dataset.statExport);return;}
      const component=event.target.closest('[data-stat-component]');if(component){state.type=component.dataset.statComponent;load();return;}
      if(event.target.closest('[data-stat-entry]')){document.querySelector('#periodic-report-root [data-report-type="'+state.type+'"]')?.click();document.querySelector('#periodic-report-root')?.scrollIntoView({behavior:'smooth',block:'start'});}
      if(event.target.closest('[data-stat-access]'))document.querySelector('#report-management')?.scrollIntoView({behavior:'smooth',block:'start'});
    },{signal:controller.signal});
    load();
  }
  global.addEventListener('momo:core-ready',init);
  global.MomoReportStatistics={init};
})(window);
