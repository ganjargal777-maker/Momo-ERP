/* Department reports: no business fixtures or browser persistence. */
(function(global) {
  'use strict';
  const M=global.MomoReportModel;
  const h=value=>String(value??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const option=(value,label,selected)=>`<option value="${h(value)}"${selected?' selected':''}>${h(label)}</option>`;
  const actionLabels={planned:'Төлөвлөсөн',in_progress:'Хийгдэж буй',done:'Дууссан',blocked:'Саадтай'};
  const aggregationLabels={sum:'Нэмж нэгтгэнэ',ratio:'Хувь / дундаж',snapshot:'Үлдэгдэл / агшин'};
  const clone=value=>JSON.parse(JSON.stringify(value));
  let active=null;
  function init() {
    const root=document.querySelector('#periodic-report-root'),auth=global.nexerpAuth;
    if(!root||!auth||(!auth.can?.('reports.view')&&!auth.can?.('reports.manage')))return;
    if(active?.auth===auth)return;
    active?.dispose?.();
    const service=new global.MomoReportService(auth);
    const controller=new AbortController();
    const s={auth,root,service,type:null,kind:'weekly',departmentId:'',archived:false,page:0,pageSize:30,total:0,context:{departments:[],assignments:[],employees:[]},rows:[],editor:null,dirty:false,busy:false,loading:true,error:'',notice:'',aiError:'',aiBusy:false,pending:null,revision:0,executive:null,legacyRows:null};
    active=s;
    const current=()=>active===s&&global.nexerpAuth===auth;
    const department=id=>s.context.departments.find(item=>item.id===id);
    const canManage=()=>service.can('reports.manage');
    const canExecutive=()=>auth.reportingCapabilities?.can_view_executive===true;
    const typeDepartments=(type=s.type)=>M.departmentsFor(s.context,type,{actorId:service.actorId,manage:canManage()});
    const editable=()=>Boolean(s.editor&&service.canEdit(s.editor,s.context)&&!s.busy&&!s.loading);
    const safeData=raw=>M.withDerived(raw??{});
    function setEditor(row) {
      s.editor=row?clone(row):null;s.dirty=false;s.aiError='';
      if(s.editor){s.editor.data=safeData(s.editor.data);if(!s.editor.data.metrics.length&&!s.editor.data.actions.length&&s.editor.data.exchange_rate===null&&s.editor.version===1&&!['summary','completed','issues','next_plan'].some(key=>s.editor.data[key]))s.editor.data=M.template(department(row.department_id)?.template_key);}
    }
    function typeChoicesHTML() {
      return `<div class="report-type-tabs" role="tablist" aria-label="Тайлангийн төрөл">${Object.entries(M.types).map(([key,label],index)=>{
        const available=canManage()||typeDepartments(key).length>0;
        return `<button type="button" role="tab" data-report-type="${key}" aria-selected="${s.type===key}" class="report-type-card${s.type===key?' active':''}"${s.busy||s.loading||!available?' disabled':''}><span class="report-type-number">0${index+1}</span><span><strong>${h(label)}</strong><small>${h(!available?'Энэ төрөлд хуваарилагдаагүй':'Өөрийн албаны гүйцэтгэл, асуудал, дараагийн төлөвлөгөө')}</small></span><span class="report-type-arrow" aria-hidden="true">→</span></button>`;
      }).join('')}</div>`;
    }
    function guard(action) {if(!s.dirty){action();return;}s.pending=action;renderNotice();root.querySelector('[data-report-discard]')?.focus();}
    function notice(message,error=false){if(error)s.error=message;else s.notice=message;renderNotice();}
    function renderNotice() {
      const target=root.querySelector('#report-status');if(!target)return;
      target.innerHTML=s.pending?'<div class="report-alert warning"><span>Хадгалаагүй өөрчлөлт байна. Үргэлжлэхээс өмнө хадгална уу.</span><div><button class="btn primary" data-report-save-pending>Хадгалаад үргэлжлэх</button><button class="btn secondary" data-report-discard>Хадгалахгүй үргэлжлэх</button><button class="btn secondary" data-report-cancel>Буцах</button></div></div>':s.error?`<div class="report-alert error" role="alert">${h(s.error)}</div>`:s.notice?`<div class="report-alert" role="status">${h(s.notice)}</div>`:'';
    }
    const metricInput=(index,field,value,readOnly=false)=>`<input type="number" step="any" inputmode="decimal" data-report-metric="${index}" data-field="${field}" aria-label="${h(s.editor.data.metrics[index].label)} ${field==='actual'?'гүйцэтгэл':field==='previous'?'өмнөх үе':'зорилт'}" value="${h(value??'')}"${!editable()||readOnly?' disabled':''}>`;
    function metricRow(row,index,computed) {
      const disabled=editable()?'':' disabled',difference=M.comparison(row.actual,row.previous,row.unit),progress=M.achievement(row.actual,row.target);
      return `<tr data-report-metric-row="${index}"><td><input data-report-metric="${index}" data-field="label" aria-label="Үзүүлэлтийн нэр" maxlength="160" value="${h(row.label)}"${disabled}><small>${computed?'Томьёогоор бодно':h(row.key)}</small></td><td><input data-report-metric="${index}" data-field="scope" aria-label="Баг, пэйж, салбар" placeholder="Нийт / баг / салбар" maxlength="120" value="${h(row.scope)}"${disabled}></td><td><select data-report-metric="${index}" data-field="unit" aria-label="Нэгж"${disabled}>${[...new Set([...M.units,row.unit])].map(unit=>option(unit,unit,unit===row.unit)).join('')}</select></td><td>${metricInput(index,'previous',row.previous,computed)}</td><td>${metricInput(index,'actual',row.actual,computed)}</td><td>${metricInput(index,'target',row.target,computed)}</td><td><strong data-report-change="${index}">${h(difference.value===null?'—':M.format(difference.value,difference.unit))}</strong><small data-report-progress="${index}">${h(progress===null?'Зорилт оруулаагүй':`Биелэлт ${M.format(progress,'%')}`)}</small></td><td><select data-report-metric="${index}" data-field="aggregation" aria-label="Нэгтгэх арга"${disabled}>${Object.entries(aggregationLabels).map(([key,label])=>option(key,label,key===row.aggregation)).join('')}</select></td><td>${editable()?`<button type="button" class="report-icon" data-report-copy-metric="${index}" aria-label="${h(row.label)} хүрээ нэмэх" title="Ижил үзүүлэлтэд баг / салбар нэмэх">＋</button><button type="button" class="report-icon" data-report-remove-metric="${index}" aria-label="${h(row.label)} мөр хасах">×</button>`:''}</td></tr>`;
    }
    function totalsHTML() {
      if(!s.editor)return '';
      try {const totals=M.totals(M.derivedMetrics(s.editor.data.metrics).metrics);return totals.map(row=>`<article class="report-total${row.reason?' muted':''}"><span>${h(row.label)} <small>${h(row.unit)}</small></span><strong>${h(row.reason?'—':M.format(row.actual,row.unit))}</strong><small>${h(row.reason||`${row.source==='total'?'Нийт мөрөөс':'Баг / салбарын нийлбэр'}${row.partial?' · дутуу утгатай':''}`)}</small></article>`).join('');}
      catch{return '<p class="report-muted">Тоон утгаа шалгана уу.</p>';}
    }
    function actionRow(row,index) {
      const disabled=editable()?'':' disabled';
      return `<div class="report-action-row" data-report-action-row="${index}"><label>Хийх ажил<input data-report-action="${index}" data-field="title" maxlength="500" value="${h(row.title)}"${disabled}></label><label>Хариуцах ажилтан<input data-report-action="${index}" data-field="owner" maxlength="160" value="${h(row.owner)}"${disabled}></label><label>Дуусах огноо<input type="date" data-report-action="${index}" data-field="due_date" value="${h(row.due_date)}"${disabled}></label><label>Төлөв<select data-report-action="${index}" data-field="status"${disabled}>${Object.entries(actionLabels).map(([key,label])=>option(key,label,key===row.status)).join('')}</select></label><label class="report-action-note">Үр дүн / тайлбар<input data-report-action="${index}" data-field="note" maxlength="2000" value="${h(row.note)}"${disabled}></label>${editable()?`<button type="button" class="report-icon" data-report-remove-action="${index}" aria-label="Ажил хасах">×</button>`:''}</div>`;
    }
    function aiHTML(row=s.editor) {
      const ai=row?.ai_analysis,valid=ai&&row.ai_version===row.version&&!s.dirty;
      if(s.aiBusy&&row?.id===s.editor?.id)return '<p class="report-muted" role="status">AI дүн шинжилгээ бэлтгэж байна…</p>';
      if(!valid)return `<p class="report-muted">${h(s.dirty?'Хадгалаагүй өөрчлөлттэй тул өмнөх AI дүгнэлт харагдахгүй. Эхлээд тайлангаа хадгална уу.':s.aiError||(!row?.id?'Эхлээд тайлангаа хадгална уу.':ai?'Тайлан өөрчлөгдсөн тул өмнөх AI дүгнэлт хуучирсан. Дахин бэлтгэнэ үү.':'AI дүн шинжилгээ хараахан бэлтгээгүй байна.'))}</p>`;
      return `<p class="report-ai-summary">${h(ai.summary||'')}</p>${[['findings','Гол өөрчлөлт'],['risks','Эрсдэл'],['recommendations','Санал болгох ажил'],['missing_data','Дутуу мэдээлэл']].map(([key,label])=>{const values=Array.isArray(ai[key])?ai[key]:ai[key]?[ai[key]]:[];return values.length?`<div><h4>${label}</h4><ul>${values.map(value=>`<li>${h(value)}</li>`).join('')}</ul></div>`:'';}).join('')}<small class="report-muted">Энэ албаны хадгалсан тайлангийн ${h(row.version)}-р хувилбарт үндэслэсэн. Эцсийн шийдвэрийг хариуцсан ажилтан гаргана.</small>`;
    }
    function editorHTML() {
      if(s.loading)return '<div class="report-loading" role="status">Сонгосон тайланг уншиж байна…</div>';
      const row=s.editor;if(!row)return `<section class="report-empty"><span>▤</span><h3>${s.departmentId?(s.archived?'Архивын тайлан алга':'Тайлан хараахан үүсээгүй'):canManage()?'Тайлангийн төрөл тохируулаагүй':'Тайлан хуваарилагдаагүй'}</h3><p>${s.departmentId?'Сонгосон төрөл, хугацаанд тайлан алга. Шинэ хугацаанд тусдаа хоосон тайлан үүснэ.':canManage()?'Хэрэглэгчийн хуваарилалт хэсгээс өөрийн албаны тайлангийн төрлийг тохируулна уу.':'Энэ төрлийн тайланд танд хуваарилалт олгоогүй байна. Захирал эсвэл админаар өөрийн тайлангийн төрлөө хуваарилуулна уу.'}</p></section>`;
      const disabled=editable()?'':' disabled',derived=M.derivedMetrics(row.data.metrics);row.data.metrics=derived.metrics;
      return `<form id="report-editor" class="report-editor"><header class="report-editor-head"><div><span class="report-eyebrow">${h(department(row.department_id)?.name||'Алба')}</span><h3>${h(row.title)}</h3><p>${h(row.period_start)} — ${h(row.period_end)} <span class="report-state">${M.readOnly(row)?'Архив · зөвхөн унших':editable()?'Ноорог · засах боломжтой':'Зөвхөн унших'}</span></p></div><div class="report-buttons"><button type="button" class="btn secondary" data-report-slideshow>Слайд үзүүлэх</button>${editable()?'<button type="submit" class="btn primary" id="report-save" data-report-save>Хадгалах</button>':''}</div></header>${M.readOnly(row)?'<p class="report-readonly">Энэ хугацааны тайлан хадгалагдсан хэвээр. Одоогийн хугацааны тайланг «Одоогийн» хэсгээс нээнэ.</p>':!editable()?'<p class="report-readonly">Засахын тулд «Тайлан засах» эрх болон энэ албаны засах хуваарилалт шаардлагатай.</p>':''}<div class="report-meta"><label>Тайлангийн нэр<input id="report-title" data-report-field="title" maxlength="200" value="${h(row.title)}"${disabled}></label><label>Хугацаа<input value="${h(row.period_start)} — ${h(row.period_end)}" disabled aria-label="Тайлангийн хугацаа"></label><label>USD → MNT ханш <small>Лавлагаа, дүнг автоматаар хөрвүүлэхгүй</small><input type="number" min="0.0001" step="any" data-report-data="exchange_rate" value="${h(row.data.exchange_rate??'')}"${disabled}></label></div><section class="report-section"><div class="report-section-head"><div><h4>Тоон үзүүлэлт</h4><p>Өмнөх үе, гүйцэтгэл, зорилтыг бөглөнө. Хоосон утга 0-ээс ялгаатай. Жижиг дэлгэцэд хүснэгтийг хажуу тийш гүйлгэнэ үү.</p></div>${editable()?'<button type="button" class="btn secondary" data-report-add-metric>＋ Үзүүлэлт нэмэх</button>':''}</div><div class="report-table-wrap"><table class="report-metrics"><thead><tr><th>Үзүүлэлт</th><th>Баг / пэйж / салбар</th><th>Нэгж</th><th>Өмнөх үе</th><th>Гүйцэтгэл</th><th>Зорилт</th><th>Өөрчлөлт / биелэлт</th><th>Нэгтгэх арга</th><th></th></tr></thead><tbody>${row.data.metrics.map((metric,index)=>metricRow(metric,index,derived.computed.has(index))).join('')}</tbody></table></div><p class="report-muted">Хувийн үзүүлэлтийн өөрчлөлт пунктээр гарна. Суурь утга 0 бол өсөлтийн хувь бодохгүй. ＋ товчоор ижил үзүүлэлтэд баг, салбарын мөр нэмнэ.</p><div id="report-live-totals" class="report-totals" aria-live="polite">${totalsHTML()}</div></section><section class="report-narratives">${[['summary','Товч дүгнэлт','Гол үр дүн, өөрчлөлтөө тайлбарлана.'],['completed','Төлөвлөсөн ажлын гүйцэтгэл','Өмнөх хугацаанд төлөвлөсөн ажил, биелэлт, үр дүн.'],['issues','Асуудал, шийдэл','Тулгарсан асуудал, шалтгаан, санал болгох шийдэл.'],['next_plan','Дараагийн хугацааны төлөвлөгөө','Дараа хийх ажил болон зорилт.']].map(([key,label,placeholder])=>`<label>${label}<textarea data-report-data="${key}" maxlength="12000" rows="5" placeholder="${placeholder}"${disabled}>${h(row.data[key])}</textarea></label>`).join('')}</section><section class="report-section"><div class="report-section-head"><h4>Хариуцсан ажил, хугацаа</h4>${editable()?'<button type="button" class="btn secondary" data-report-add-action>＋ Ажил нэмэх</button>':''}</div><div id="report-actions">${row.data.actions.length?row.data.actions.map(actionRow).join(''):'<p class="report-muted">Хариуцах ажил хараахан оруулаагүй.</p>'}</div></section><section class="report-section report-ai"><div class="report-section-head"><div><span class="report-eyebrow">AI ДҮН ШИНЖИЛГЭЭ</span><h4>Энэ албаны тайлангийн зөвлөмж</h4></div>${row.id&&editable()?`<button type="button" class="btn secondary" data-report-analysis${s.aiBusy||s.dirty?' disabled':''}>${s.aiBusy?'Бэлтгэж байна…':'Дахин шинжлэх'}</button>`:''}</div><div id="report-ai-content" aria-live="polite">${aiHTML()}</div></section><footer class="report-editor-footer"><span id="report-dirty-label" class="report-muted">${s.dirty?'Хадгалаагүй өөрчлөлттэй':row.id?`Хадгалсан · ${h(row.version)}-р хувилбар`:'Шинэ ноорог'}</span>${editable()?'<button type="submit" class="btn primary" data-report-save>Тайлан хадгалах</button>':''}</footer></form>`;
    }
    function managerHTML() {
      if(!canManage())return '';
      const depts=s.context.departments.filter(item=>item.active!==false&&Object.hasOwn(M.types,item.template_key)),staff=s.context.employees.filter(person=>person.status!=='disabled');
      const missing=Object.keys(M.types).filter(key=>!depts.some(dept=>dept.template_key===key));
      return `<details class="report-management" id="report-management"><summary>Ажилтны тайлангийн хуваарилалт <span>Захирал / Админ</span></summary><p class="report-muted">Ажилтны өөрийн алба болон серверийн эрхээр хязгаарлана. Санхүүгийн тайланг зөвхөн санхүүгийн ажилтан, захирал, админ харна.</p>${missing.length?`<div class="report-presets">${missing.map(key=>`<button type="button" class="btn secondary" data-report-create-preset="${key}">＋ ${h(M.types[key])}</button>`).join('')}</div>`:''}<div class="report-management-grid report-canonical-management"><form id="report-assignment-form"><h4>Ажилтан хуваарилах</h4><label>Тайлангийн төрөл<select name="department_id" required><option value="">Төрөл сонгох</option>${depts.map(dept=>option(dept.id,M.types[dept.template_key],false)).join('')}</select></label><label>Ажилтан<select name="user_id" required><option value="">Ажилтан сонгох</option>${staff.map(person=>option(person.id,[person.last_name,person.first_name].filter(Boolean).join(' ')||person.email,false)).join('')}</select></label><label class="report-check"><input type="checkbox" name="can_edit"> Энэ тайланг засах</label><button class="btn secondary" type="submit"${s.busy||!depts.length||!staff.length?' disabled':''}>Хуваарилах</button>${!staff.length?'<p class="report-muted">Хуваарилах идэвхтэй ажилтан алга.</p>':''}</form></div><div class="report-assignment-list">${s.context.assignments.filter(item=>depts.some(dept=>dept.id===item.department_id)).map(item=>{const person=staff.find(person=>person.id===item.user_id);return `<div><span><strong>${h(M.types[department(item.department_id)?.template_key])}</strong> · ${h(person?[person.last_name,person.first_name].filter(Boolean).join(' ')||person.email:'Ажилтан')} <small>${item.can_edit?'Засах хуваарилалт':'Унших хуваарилалт'}</small></span><button type="button" class="btn secondary" data-report-remove-assignment="${h(item.department_id)}" data-user="${h(item.user_id)}"${s.busy?' disabled':''}>Хуваарилалт цуцлах</button></div>`;}).join('')}</div></details>`;
    }
    function executiveHTML() {
      if(!canExecutive())return '';
      const cards=(s.executive?.departments||[]).map(d=>{const r=d.report;return '<article class="panel"><h4>'+h(M.types[d.template_key]||d.name)+'</h4>'+(r?'<strong>'+h(r.title)+'</strong><p>'+h(r.data?.summary||'Дүгнэлт бөглөөгүй')+'</p><small>Хадгалсан тайлан · v'+h(r.version)+'</small>':'<p>Энэ хугацааны хадгалсан тайлан алга.</p>')+'</article>';}).join('');
      const legacy=s.legacyRows===null?'':s.legacyRows.map(r=>'<article class="panel"><h4>'+h(r.title)+'</h4><p>'+h(r.period_start)+' — '+h(r.period_end)+'</p><p>'+h(r.data?.summary||'Дүгнэлт бөглөөгүй')+'</p><small>Өмнөх удирдлагын тайлан · зөвхөн унших · v'+h(r.version)+'</small><button class="btn secondary" data-report-legacy-open="'+h(r.id)+'">Бүтэн тайлан үзэх</button></article>').join('')||'<p>Сонгосон хугацаанд өмнөх удирдлагын тайлан алга.</p>';
      return '<section class="report-executive"><button class="btn secondary" data-report-executive'+(s.busy||s.loading?' disabled':'')+'>Захирлын нэгтгэл харах</button>'+(s.context.departments.some(d=>d.template_key==='management')?'<button class="btn secondary" data-report-legacy'+(s.busy||s.loading?' disabled':'')+'>Өмнөх удирдлагын тайлан</button>':'')+(s.executive?'<h3>Хадгалсан албадын тайлан · '+h(s.executive.period_start)+' — '+h(s.executive.period_end)+'</h3><p>Зөвхөн бодитоор хадгалсан тайлан. Санхүүгийн дүнг давхар нэмж нэгтгээгүй.</p><div class="management-grid">'+cards+'</div>':'')+(legacy?'<div class="management-grid">'+legacy+'</div>':'')+'</section>';
    }
    function render() {
      if(!current())return;
      root.innerHTML=`<section class="periodic-reports"><header class="report-heading"><div><p class="report-eyebrow">MOMO · ТАЙЛАН</p><h2>Тайлан бэлтгэх</h2><p>Таван алба өөрийн тайлангаа хугацаагаар нь бэлтгэж хадгална.</p></div><span class="report-calendar-label">Улаанбаатар · ${h(M.today())}</span></header>${executiveHTML()}${typeChoicesHTML()}${managerHTML()}<div class="report-toolbar"><div class="report-kind-tabs" role="tablist" aria-label="Тайлангийн давтамж">${Object.entries(M.kinds).map(([key,label])=>`<button type="button" role="tab" aria-selected="${s.kind===key}" data-report-kind="${key}" class="${s.kind===key?'active':''}">${h(label)}</button>`).join('')}</div><select id="report-department-filter" hidden aria-hidden="true" tabindex="-1" aria-label="Сонгосон тайлангийн алба">${option(s.departmentId,department(s.departmentId)?.name||'',true)}</select><div class="report-period-tabs" aria-label="Хадгалсан хугацаа"><button type="button" data-report-archive="false" class="${!s.archived?'active':''}" aria-pressed="${!s.archived}">Одоогийн</button><button type="button" data-report-archive="true" class="${s.archived?'active':''}" aria-pressed="${s.archived}">Архив</button></div><button type="button" class="btn secondary" data-report-refresh${s.loading||s.busy?' disabled':''}>${s.loading?'Уншиж байна…':'Шинэчлэх'}</button></div><div id="report-status" aria-live="polite"></div>${s.loading&&!s.rows.length?'<div class="report-loading" role="status">Албадын тайланг уншиж байна…</div>':`<div class="report-workspace"><aside class="report-list" aria-label="Тайлангийн жагсаалт"><div class="report-list-head"><strong>${s.archived?'Хадгалсан тайлан':'Одоогийн тайлан'}</strong><small>${s.total??s.rows.length} тайлан</small></div>${s.rows.map(row=>`<button type="button" data-report-open="${h(row.id)}" class="report-list-item${s.editor?.id===row.id?' active':''}" aria-current="${s.editor?.id===row.id?'true':'false'}"><span>${h(department(row.department_id)?.name||'Алба')}</span><strong>${h(row.title)}</strong><small>${h(row.period_start)} — ${h(row.period_end)}</small><b>${M.readOnly(row)?'Архив':'Ноорог'} · v${h(row.version)}</b></button>`).join('')||'<p class="report-muted report-list-empty">Энэ шүүлтэд тайлан алга.</p>'}${s.total>s.pageSize?`<div class="report-list-pages"><button type="button" class="btn secondary" data-report-page="${s.page-1}"${s.page===0?' disabled':''}>Өмнөх</button><span>${s.page+1}</span><button type="button" class="btn secondary" data-report-page="${s.page+1}"${(s.page+1)*s.pageSize>=s.total?' disabled':''}>Дараах</button></div>`:''}</aside><div class="report-detail">${editorHTML()}</div></div>`}<p class="report-period-help">Хугацаа солигдоход өмнөх тайлан архивт хадгалагдаж, засах эрхтэй албанд шинэ хоосон тайлан үүснэ. Бодит тоонуудыг тайлан бэлтгэгч бөглөнө.</p></section>`;
      renderNotice();
    }
    async function load({context=true,keepId=s.editor?.id,rollover=true,forceRollover=false}={}) {
      const revision=++s.revision;s.loading=true;s.error='';render();
      try {
        if(context){const value=await service.context();if(!current()||revision!==s.revision)return;s.context=value;}
        if(!s.type)s.type=Object.keys(M.types).find(type=>typeDepartments(type).length>0)||'marketing';
        s.departmentId=typeDepartments()[0]?.id||'';
        if(!s.departmentId){s.rows=[];s.total=0;setEditor(null);return;}
        if(rollover&&(!s.archived||forceRollover))await service.rollover(s.kind);
        const value=await service.list({kind:s.kind,departmentId:s.departmentId,archived:s.archived,page:s.page,pageSize:s.pageSize});
        if(!current()||revision!==s.revision)return;s.rows=value.rows.filter(row=>row.department_id===s.departmentId);s.total=value.total;setEditor(s.rows.find(row=>row.id===keepId)||s.rows[0]||null);
      } catch(error){if(current()&&revision===s.revision){s.error=error.message;s.rows=[];s.total=0;setEditor(null);}}
      finally{if(current()&&revision===s.revision){s.loading=false;render();}}
    }
    function updateDerived() {
      if(!s.editor)return;
      try {
        const result=M.derivedMetrics(s.editor.data.metrics);s.editor.data.metrics=result.metrics;
        result.metrics.forEach((row,index)=>{
          if(result.computed.has(index))for(const field of ['actual','previous','target']){const input=root.querySelector(`[data-report-metric="${index}"][data-field="${field}"]`);if(input){input.value=row[field]??'';input.disabled=true;}}
          const change=M.comparison(row.actual,row.previous,row.unit),progress=M.achievement(row.actual,row.target),changeElement=root.querySelector(`[data-report-change="${index}"]`),progressElement=root.querySelector(`[data-report-progress="${index}"]`);
          if(changeElement)changeElement.textContent=change.value===null?'—':M.format(change.value,change.unit);
          if(progressElement)progressElement.textContent=progress===null?'Зорилт оруулаагүй':`Биелэлт ${M.format(progress,'%')}`;
        });
        const target=root.querySelector('#report-live-totals');if(target)target.innerHTML=totalsHTML();
      }catch{/* Incomplete numeric input stays in the editor until validation on save. */}
    }
    function markDirty() {s.dirty=true;s.notice='';s.error='';const label=root.querySelector('#report-dirty-label');if(label)label.textContent='Хадгалаагүй өөрчлөлттэй';const aiButton=root.querySelector('[data-report-analysis]');if(aiButton)aiButton.disabled=true;const aiContent=root.querySelector('#report-ai-content');if(aiContent)aiContent.innerHTML=aiHTML();renderNotice();}
    async function analyze(row) {
      if(!row?.id||s.aiBusy)return;s.aiBusy=true;s.aiError='';render();
      try{const result=await service.analyze(row);if(!current())return;const index=s.rows.findIndex(item=>item.id===result.id);if(index>=0)s.rows[index]=result;if(s.editor?.id===result.id&&!s.dirty&&s.editor.version===result.version)s.editor={...clone(result),data:safeData(result.data)};}
      catch(error){if(current()&&s.editor?.id===row.id)s.aiError=error.message;}
      finally{if(current()){s.aiBusy=false;render();}}
    }
    async function save({continuePending=false}={}) {
      if(!editable()){if(s.dirty&&M.readOnly(s.editor))notice('Тайлангийн хугацаа дууссан байна. Хадгалаагүй бичсэн зүйлээ хуулж аваад одоогийн хугацааны шинэ тайланг нээнэ үү.');return false;}s.error='';let checked;
      try{checked=M.validate(s.editor);}catch(error){notice(error.message,true);return false;}
      s.busy=true;render();
      try {
        const result=await service.save(checked,s.context);if(!current())return false;
        const index=s.rows.findIndex(row=>row.id===result.id);if(index>=0)s.rows[index]=result;else{s.rows.unshift(result);s.total=(s.total??0)+1;}
        setEditor(result);s.notice='Тайлан хадгалагдлаа.';s.busy=false;const pending=continuePending?s.pending:null;s.pending=null;render();
        // Analysis belongs to this saved department/version, even if navigation follows.
        const analysis=analyze(result);if(pending)pending();await analysis;return true;
      }catch(error){if(current())s.error=error.message;return false;}
      finally{if(current()){s.busy=false;render();}}
    }
    async function management(action,after) {
      if(s.busy)return;s.busy=true;s.error='';render();
      try{await action();if(!current())return;s.notice='Тайлангийн тохиргоо хадгалагдлаа.';after?.();await load();}
      catch(error){if(current())s.error=error.message;}
      finally{if(current()){s.busy=false;render();}}
    }
    root.addEventListener('input',event=>{
      const target=event.target;if(!current()||!editable())return;
      if(target.hasAttribute('data-report-field')){s.editor[target.dataset.reportField]=target.value;markDirty();}
      else if(target.hasAttribute('data-report-data')){s.editor.data[target.dataset.reportData]=target.value;markDirty();}
      else if(target.hasAttribute('data-report-metric')){const row=s.editor.data.metrics[Number(target.dataset.reportMetric)];if(row&&['label','scope','unit','actual','previous','target','aggregation'].includes(target.dataset.field)){row[target.dataset.field]=target.value;markDirty();updateDerived();}}
      else if(target.hasAttribute('data-report-action')){const row=s.editor.data.actions[Number(target.dataset.reportAction)];if(row&&['title','owner','due_date','status','note'].includes(target.dataset.field)){row[target.dataset.field]=target.value;markDirty();}}
    },{signal:controller.signal});
    root.addEventListener('change',event=>{
      const target=event.target;if(!current())return;if(s.busy||s.loading){render();return;}if(target.id==='report-department-filter'){render();return;}
      if(target.hasAttribute('data-report-metric')&&['scope','unit','aggregation'].includes(target.dataset.field)){if(editable()){const row=s.editor.data.metrics[Number(target.dataset.reportMetric)];if(row){row[target.dataset.field]=target.value;markDirty();render();}}}
    },{signal:controller.signal});
    root.addEventListener('submit',event=>{
      const form=event.target;if(!current()||!['report-editor','report-assignment-form'].includes(form.id))return;event.preventDefault();if(s.busy||s.loading)return;
      if(form.id==='report-editor'){save();return;}
      const values=new FormData(form);
      const assignment={department_id:values.get('department_id'),user_id:values.get('user_id'),can_edit:values.get('can_edit')==='on'};guard(()=>management(()=>service.setAssignment(assignment)));
    },{signal:controller.signal});
    root.addEventListener('click',event=>{
      const button=event.target.closest('button');if(!current()||!button||button.disabled||!root.contains(button)||s.busy||s.loading)return;
      const d=button.dataset;
      if(Object.hasOwn(d,'reportExecutive')||Object.hasOwn(d,'reportLegacy')){if(!canExecutive())return;guard(async()=>{s.busy=true;s.error='';render();try{if(Object.hasOwn(d,'reportExecutive')){const value=await service.executiveSummary(s.kind);if(current())s.executive=value;}else{const legacy=s.context.departments.find(d=>d.template_key==='management');const value=await service.list({kind:s.kind,departmentId:legacy.id,archived:s.archived,pageSize:100});if(current())s.legacyRows=value.rows;}}catch(error){if(current())s.error=error.message;}finally{if(current()){s.busy=false;render();}}});return;}

      if(Object.hasOwn(d,'reportDiscard')){const action=s.pending;s.pending=null;setEditor(s.rows.find(row=>row.id===s.editor?.id)||null);action?.();return;}
      if(Object.hasOwn(d,'reportCancel')){s.pending=null;render();return;}
      if(Object.hasOwn(d,'reportSavePending')){save({continuePending:true});return;}
      if(Object.hasOwn(d,'reportType')){const type=d.reportType;if(!Object.hasOwn(M.types,type)||!canManage()&&!typeDepartments(type).length)return;guard(()=>{s.type=type;s.departmentId='';s.page=0;s.rows=[];s.total=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportKind')){guard(()=>{s.kind=d.reportKind;s.executive=null;s.legacyRows=null;s.page=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportArchive')){guard(()=>{s.archived=d.reportArchive==='true';s.legacyRows=null;s.page=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportPage')){guard(()=>{s.page=Number(d.reportPage);load({context:false,keepId:null,rollover:false});});return;}
      if(Object.hasOwn(d,'reportRefresh')){guard(()=>load());return;}
      if(Object.hasOwn(d,'reportOpen')){guard(()=>{setEditor(s.rows.find(row=>row.id===d.reportOpen));render();});return;}
      if(Object.hasOwn(d,'reportCreatePreset')){const key=d.reportCreatePreset;if(!canManage()||!Object.hasOwn(M.types,key))return;guard(()=>management(()=>service.createDepartment(M.types[key],key)));return;}
      if(Object.hasOwn(d,'reportRemoveAssignment')){guard(()=>management(()=>service.setAssignment({department_id:d.reportRemoveAssignment,user_id:d.user,remove:true})));return;}
      if(Object.hasOwn(d,'reportLegacyOpen')){if(canExecutive())openSlides(s.legacyRows?.find(r=>r.id===d.reportLegacyOpen),'Өмнөх удирдлагын тайлан',button,false);return;}
      if(Object.hasOwn(d,'reportSlideshow')){openSlides(s.editor,department(s.editor.department_id)?.name,button,s.dirty);return;}
      if(Object.hasOwn(d,'reportAnalysis')){if(!s.dirty)analyze(s.editor);return;}
      if(!editable())return;
      if(Object.hasOwn(d,'reportAddMetric')){if(s.editor.data.metrics.length>=150){notice('150 хүртэл үзүүлэлт оруулна уу.',true);return;}s.editor.data.metrics.push(M.metric({key:`custom_${crypto.randomUUID()}`,label:''}));markDirty();render();root.querySelector('.report-metrics tbody tr:last-child input')?.focus();}
      else if(Object.hasOwn(d,'reportCopyMetric')){if(s.editor.data.metrics.length>=150)return;const row=s.editor.data.metrics[Number(d.reportCopyMetric)];s.editor.data.metrics.push({...row,scope:'',actual:null,previous:null,target:null});markDirty();render();root.querySelector('.report-metrics tbody tr:last-child [data-field="scope"]')?.focus();}
      else if(Object.hasOwn(d,'reportRemoveMetric')){s.editor.data.metrics.splice(Number(d.reportRemoveMetric),1);markDirty();render();}
      else if(Object.hasOwn(d,'reportAddAction')){if(s.editor.data.actions.length>=100)return;s.editor.data.actions.push({title:'',owner:'',due_date:'',status:'planned',note:''});markDirty();render();root.querySelector('.report-action-row:last-child input')?.focus();}
      else if(Object.hasOwn(d,'reportRemoveAction')){s.editor.data.actions.splice(Number(d.reportRemoveAction),1);markDirty();render();}
    },{signal:controller.signal});
    const unload=event=>{if(current()&&s.dirty){event.preventDefault();event.returnValue='';}};
    global.addEventListener('beforeunload',unload);
    // The timer only compares local calendar dates. Network reads occur once a
    // visible, clean editor reaches a new date; this never invokes the AI.
    let calendarDate=M.today(),calendarWarnedDate='',calendarRefreshPending=false;
    const refreshCalendar=async()=>{
      if(!current()||document.visibilityState==='hidden'||calendarRefreshPending)return;
      const nextDate=M.today();
      if(nextDate===calendarDate||s.busy||s.loading||s.aiBusy)return;
      if(s.dirty){
        if(s.editor&&M.readOnly(s.editor,nextDate)&&calendarWarnedDate!==nextDate){calendarWarnedDate=nextDate;notice('Шинэ тайлангийн хугацаа эхэллээ. Өмнөх тайлангийн хадгалаагүй өөрчлөлтийг хадгалах боломжгүй. Бичсэн зүйлээ эхлээд хуулж аваад «Шинэчлэх» товчоор одоогийн шинэ тайланг нээнэ үү.');}
        return;
      }
      calendarRefreshPending=true;
      try{await load({forceRollover:true});if(current()&&!s.error){calendarDate=nextDate;calendarWarnedDate='';}}
      finally{calendarRefreshPending=false;}
    };
    const calendarTimer=global.setInterval(refreshCalendar,60000);
    document.addEventListener('visibilitychange',refreshCalendar,{signal:controller.signal});
    s.dispose=()=>{controller.abort();global.clearInterval(calendarTimer);global.removeEventListener('beforeunload',unload);s.revision++;root.replaceChildren();};
    render();load();
    s.refresh=()=>guard(()=>load());
  }
  function openSlides(row,departmentName,trigger,dirty=false) {
    if(!row)return;const report=clone(row);report.data=M.withDerived(report.data);
    const slides=[{type:'cover',title:report.title,eyebrow:departmentName,body:`${report.period_start} — ${report.period_end}`,note:dirty?'Хадгалаагүй өөрчлөлттэй ноорог':report.id?`Хадгалсан тайлан · ${report.version}-р хувилбар`:'Хадгалаагүй ноорог'}];
    for(let index=0;index<report.data.metrics.length;index+=4)slides.push({type:'metrics',title:'Тоон үзүүлэлт',rows:report.data.metrics.slice(index,index+4)});
    for(const [key,title]of [['summary','Товч дүгнэлт'],['completed','Ажлын гүйцэтгэл'],['issues','Асуудал, шийдэл'],['next_plan','Дараагийн төлөвлөгөө']])if(report.data[key]){
      const lines=report.data[key].split(/\n/u).flatMap(line=>line.match(/[\s\S]{1,700}/gu)||['']);
      for(let index=0;index<lines.length;index+=5)slides.push({type:'text',title,body:lines.slice(index,index+5).join('\n')});
    }
    for(let index=0;index<report.data.actions.length;index+=3)slides.push({type:'actions',title:'Хариуцсан ажил, хугацаа',rows:report.data.actions.slice(index,index+3)});
    if(!dirty&&report.ai_analysis&&report.ai_version===report.version){const ai=report.ai_analysis;slides.push({type:'text',title:'AI · Гол дүгнэлт',body:String(ai.summary||'')});for(const [key,title]of [['findings','AI · Гол өөрчлөлт'],['risks','AI · Эрсдэл'],['recommendations','AI · Зөвлөмж'],['missing_data','AI · Дутуу мэдээлэл']]){const values=Array.isArray(ai[key])?ai[key]:ai[key]?[ai[key]]:[];for(let index=0;index<values.length;index+=4)slides.push({type:'text',title,body:values.slice(index,index+4).map(value=>`• ${value}`).join('\n\n')});}}
    const dialog=document.createElement('dialog');dialog.id='report-slideshow';dialog.className='report-slideshow';dialog.setAttribute('aria-label','Тайлангийн слайд');dialog.innerHTML='<header><span>MOMO · ТАЙЛАН</span><button type="button" data-report-slide-exit aria-label="Слайд хаах">Хаах ×</button></header><main id="report-slide-canvas" tabindex="0"></main><footer><button type="button" data-report-slide-prev aria-label="Өмнөх слайд">← Өмнөх</button><span id="report-slide-counter" aria-live="polite"></span><button type="button" data-report-slide-next aria-label="Дараах слайд">Дараах →</button></footer>';
    document.body.appendChild(dialog);let index=0,hadFullscreen=false,closed=false;
    function renderSlide(){const slide=slides[index],canvas=dialog.querySelector('#report-slide-canvas');canvas.innerHTML=`<div class="report-slide-content ${slide.type==='cover'?'report-slide-cover':''}"><p class="report-slide-eyebrow">${h(slide.eyebrow||departmentName||'АЛБАНЫ ТАЙЛАН')}</p><h2>${h(slide.title)}</h2>${slide.type==='metrics'?`<div class="report-slide-kpis">${slide.rows.map(metric=>{const difference=M.comparison(metric.actual,metric.previous,metric.unit),progress=M.achievement(metric.actual,metric.target);return `<article><span>${h(metric.label)}</span><small>${h(metric.scope||'Нийт')} · ${h(metric.unit)}</small><strong>${h(M.format(metric.actual,metric.unit))}</strong><div><span>Өмнөх үе</span><b>${h(M.format(metric.previous,metric.unit))}</b></div><div><span>Өөрчлөлт</span><b>${h(difference.value===null?'—':M.format(difference.value,difference.unit))}</b></div><div><span>Зорилт / биелэлт</span><b>${h(M.format(metric.target,metric.unit))} / ${h(M.format(progress,'%'))}</b></div></article>`;}).join('')}</div>`:slide.type==='actions'?`<div class="report-slide-actions">${slide.rows.map(action=>`<article><span>${h(actionLabels[action.status])}</span><h3>${h(action.title)}</h3><p>${h(action.owner||'Хариуцах ажилтан оруулаагүй')} · ${h(action.due_date||'Хугацаа оруулаагүй')}</p>${action.note?`<p>${h(action.note)}</p>`:''}</article>`).join('')}</div>`:`<div class="report-slide-prose">${h(slide.body)}</div>${slide.note?`<p class="report-slide-note">${h(slide.note)}</p>`:''}`}</div>`;canvas.scrollTop=0;dialog.querySelector('#report-slide-counter').textContent=`${index+1} / ${slides.length}`;dialog.querySelector('[data-report-slide-prev]').disabled=index===0;dialog.querySelector('[data-report-slide-next]').disabled=index===slides.length-1;}
    function close(){if(closed)return;closed=true;document.removeEventListener('fullscreenchange',fullscreen);if(document.fullscreenElement===dialog)document.exitFullscreen?.().catch(()=>{});if(dialog.open&&dialog.close)dialog.close();dialog.remove();if(trigger?.isConnected)trigger.focus();else document.querySelector('#periodic-report-root [data-report-slideshow]')?.focus();}
    function fullscreen(){if(hadFullscreen&&document.fullscreenElement!==dialog)close();}
    dialog.querySelector('[data-report-slide-exit]').onclick=close;
    dialog.querySelector('[data-report-slide-prev]').onclick=()=>{index=Math.max(0,index-1);renderSlide();};dialog.querySelector('[data-report-slide-next]').onclick=()=>{index=Math.min(slides.length-1,index+1);renderSlide();};
    dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
    dialog.addEventListener('keydown',event=>{let handled=true;if(['ArrowRight','ArrowDown','PageDown',' '].includes(event.key))index=Math.min(slides.length-1,index+1);else if(['ArrowLeft','ArrowUp','PageUp'].includes(event.key))index=Math.max(0,index-1);else if(event.key==='Home')index=0;else if(event.key==='End')index=slides.length-1;else if(event.key==='Escape'){event.preventDefault();close();return;}else handled=false;if(handled){event.preventDefault();renderSlide();}});
    renderSlide();if(dialog.showModal)dialog.showModal();else{dialog.setAttribute('open','');dialog.setAttribute('aria-modal','true');}dialog.querySelector('[data-report-slide-exit]').focus();
    if(dialog.requestFullscreen)dialog.requestFullscreen().then(()=>{hadFullscreen=true;document.addEventListener('fullscreenchange',fullscreen);}).catch(()=>{});
  }
  global.MomoReports={init,refresh:()=>active?.refresh?.()};
  global.addEventListener('momo:core-ready',init);
})(window);
