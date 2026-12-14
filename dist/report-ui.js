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
    if(!root||!auth||(!auth.can?.('periodic_reports.view')&&!auth.can?.('periodic_reports.manage')))return;
    if(active?.auth===auth)return;
    active?.dispose?.();
    const service=new global.MomoReportService(auth);
    const controller=new AbortController();
    const s={auth,root,service,type:null,kind:'weekly',departmentId:'',archived:false,page:0,pageSize:30,total:0,context:{departments:[],assignments:[],employees:[]},access:new Map(),rows:[],editor:null,dirty:false,busy:false,loading:true,error:'',notice:'',pending:null,revision:0,previousRows:new Map(),comparison:null,workPlan:null,workPlanLoading:false,workPlanError:'',workPlanRevision:0};
    active=s;
    const current=()=>active===s&&global.nexerpAuth===auth;
    const department=id=>s.context.departments.find(item=>item.id===id);
    const canManage=()=>service.can('reports.manage');
    const canDelegate=()=>canManage()||s.context.capabilities?.can_delegate===true;
    const accessRank={none:0,view:1,edit:2};
    const ceiling=(person,type)=>person.report_access_ceiling?.[type]??(canManage()?'edit':'none');
    const typeDepartments=(type=s.type)=>M.departmentsFor(s.context,type,{actorId:service.actorId,manage:canManage()});
    const editable=()=>Boolean(s.editor&&service.canEdit(s.editor,s.context)&&!s.busy&&!s.loading);
    const safeData=raw=>M.withDerived(raw??{});
    const previousKey=row=>JSON.stringify([row?.department_id,row?.period_type,row?.period_start,row?.period_end]);
    const workPlanAllowed=()=>auth.can?.('social.tasks.read')===true;
    const workPlanProgress=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?M.format(value,'%'):'—';
    function workPlanHTML(){
      if(s.editor?.period_type!=='weekly'||!workPlanAllowed())return '';
      const value=s.workPlan,summary=value?.summary;
      const list=(title,rows,bucketSummary)=>'<details class="report-work-plan-bucket"'+(title==='Тухайн долоо хоногийн ажлууд'?' open':'')+'><summary>'+h(title)+' · '+h(bucketSummary?.total??rows.length)+'</summary>'+(Number.isInteger(bucketSummary?.completed_in_period)?'<p class="report-muted">Энэ долоо хоногт дууссан: '+h(bucketSummary.completed_in_period)+'.'+(Number.isInteger(bucketSummary.unknown_completion_date)&&bucketSummary.unknown_completion_date>0?' Дууссан огноо бүртгээгүй: '+h(bucketSummary.unknown_completion_date)+'.':'')+'</p>':'')+(rows.length?'<div class="report-table-wrap"><table class="report-stat-table"><thead><tr><th>Ажил</th><th>Хариуцагч / алба</th><th>Дуусах хугацаа</th><th>Одоогийн төлөв</th><th>Гүйцэтгэл</th></tr></thead><tbody>'+rows.slice(0,100).map(task=>'<tr><td>'+h(task.title)+'</td><td>'+h(task.assignee_label||'Хариуцагчгүй')+(task.department?'<small>'+h(task.department)+'</small>':'')+'</td><td>'+h(task.due_date||'Хугацаа тогтоогоогүй')+'</td><td>'+h(({planned:'Төлөвлөсөн',todo:'Төлөвлөсөн',review:'Хянагдаж байгаа',in_progress:'Хийгдэж байгаа',done:'Дууссан',blocked:'Саадтай',cancelled:'Цуцалсан'})[task.status]||task.status||'—')+(task.status!=='done'&&task.status!=='cancelled'&&task.due_date&&task.due_date<M.today()?'<small class="report-work-plan-overdue">Хоцорсон</small>':'')+'</td><td>'+h(workPlanProgress(task.progress_percent))+'</td></tr>').join('')+'</tbody></table></div>'+(rows.length>100||bucketSummary?.truncated===true?'<p class="report-muted">Харуулж буй: '+h(Math.min(rows.length,100))+' / '+h(bucketSummary?.total??rows.length)+'. Бүх ажлыг Ажилтны портал → Ажлын төлөвлөгөө хэсэгт харна уу.</p>':''):'<p class="report-muted">Бүртгэлтэй ажил алга.</p>')+'</details>';
      return '<section class="report-section report-work-plan" id="report-work-plan" aria-live="polite"><div class="report-section-head"><div><h4>Ажлын төлөвлөгөө, гүйцэтгэл</h4><p>Танд харагдах хүрээний ажлууд. Тайлангийн алба сонголт нь ажилтны багийн хүрээг өөрчлөхгүй.</p></div><button type="button" class="btn secondary" data-report-work-plan-refresh'+(s.workPlanLoading?' disabled':'')+'>Шинэчлэх</button></div>'+(s.workPlanLoading?'<p class="report-muted" role="status">Ажлын төлөвлөгөөг уншиж байна…</p>':s.workPlanError?'<p class="report-muted">'+h(s.workPlanError)+' Тайлангаа хэвийн бөглөж, хадгалж болно.</p>':value?'<p class="report-muted">'+h(value.scope_label||'Танд харагдах ажил')+' · '+h(value.week_start)+' — '+h(value.week_end)+'. Гүйцэтгэл нь ажлын одоогийн хадгалсан төлөв.</p>'+(summary?'<div class="report-work-plan-summary"><span>Нийт <strong>'+h(summary.total??'—')+'</strong></span><span>Дууссан <strong>'+h(summary.done??'—')+'</strong></span><span>Хийгдэж байгаа <strong>'+h(summary.in_progress??'—')+'</strong></span><span>Хоцорсон <strong>'+h(summary.overdue??'—')+'</strong></span><span>Одоогийн дундаж гүйцэтгэл <strong>'+h(workPlanProgress(summary.average_progress))+'</strong>'+(Number.isInteger(summary.known_progress)?'<small>'+h(summary.known_progress)+' ажлын бүртгэсэн хувь</small>':'')+'</span></div>':'')+list('Өмнөх долоо хоногийн ажлууд · одоогийн төлөв',value.previous,value.previous_summary)+list('Тухайн долоо хоногийн ажлууд',value.current,value.summary)+list('Дараагийн долоо хоногийн төлөвлөгөө',value.next,value.next_summary):'<p class="report-muted">Ажлын төлөвлөгөө хараахан уншигдаагүй байна.</p>')+'</section>';
    }
    function renderWorkPlan(){const panel=root.querySelector('#report-work-plan');if(panel&&current())panel.outerHTML=workPlanHTML();}
    async function loadWorkPlan(){
      const revision=++s.workPlanRevision,editor=s.editor;s.workPlan=null;s.workPlanError='';s.workPlanLoading=false;
      if(editor?.period_type!=='weekly'||!workPlanAllowed())return;
      s.workPlanLoading=true;renderWorkPlan();
      try{
        if(typeof global.MomoEmployeeSocialService!=='function')throw Error('Ажлын төлөвлөгөөний модуль хараахан ачаалагдаагүй байна.');
        const tasks=new global.MomoEmployeeSocialService(auth);if(typeof tasks.taskWeek!=='function')throw Error('Ажлын төлөвлөгөөний шинэчлэлт хараахан нэвтрээгүй байна.');
        const value=await tasks.taskWeek({week_start:editor.period_start});
        if(!current()||revision!==s.workPlanRevision||s.editor!==editor)return;
        if(value?.week_start!==editor.period_start||value?.week_end!==editor.period_end||!['previous','current','next'].every(key=>Array.isArray(value[key])))throw Error('Ажлын төлөвлөгөөний хугацаа, бүтэц таарахгүй байна.');
        s.workPlan=value;
      }catch(error){if(current()&&revision===s.workPlanRevision&&s.editor===editor)s.workPlanError=error?.code==='42501'?'Ажлын төлөвлөгөө харах эрх өөрчлөгдсөн байна.':'Ажлын төлөвлөгөөг уншиж чадсангүй.';}
      finally{if(current()&&revision===s.workPlanRevision&&s.editor===editor){s.workPlanLoading=false;renderWorkPlan();}}
    }
    function setEditor(row) {
      s.editor=row?clone(row):null;s.dirty=false;s.comparison=null;
      if(s.editor){s.editor.data=safeData(s.editor.data);if(!s.editor.data.product_order&&!s.editor.data.metrics.length&&!s.editor.data.actions.length&&s.editor.data.exchange_rate===null&&s.editor.version===1&&!['summary','completed','issues','next_plan'].some(key=>s.editor.data[key]))s.editor.data=M.template(department(row.department_id)?.template_key);const compared=global.MomoReportWeeklyComparison?.apply(s.editor,s.previousRows.get(previousKey(row)));if(compared){s.editor=compared.row;s.comparison=compared.source;}}
      loadWorkPlan();
    }
    function typeChoicesHTML() {
      return `<div class="report-type-tabs" role="tablist" aria-label="Тайлангийн төрөл">${Object.entries(M.types).map(([key,label],index)=>{
        const available=canManage()||typeDepartments(key).length>0;
        return `<button type="button" role="tab" data-report-type="${key}" aria-selected="${s.type===key}" class="report-type-card${s.type===key?' active':''}"${s.busy||s.loading||!available?' disabled':''}><span class="report-type-number">0${index+1}</span><span><strong>${h(label)}</strong><small>${h(!available?'Энэ төрөлд хуваарилагдаагүй':({management:'Таван албын нэгдсэн мэдээлэл',marketing:'Бүүст, хандалт, захиалга, орлого',online_sales:'Дугаар, захиалга, хүргэлт, хөрвөлт',retail:'Борлуулалт, худалдан авалт, сагсны дундаж',finance:'Орлого, зардал, төлөвлөгөө, үр дүн',purchasing:'Нөөц, татан авалт, борлуулалт, захиалгын санхүү'})[key])}</small></span><span class="report-type-arrow" aria-hidden="true">→</span></button>`;
      }).join('')}</div>`;
    }
    const accessDirty=entry=>!M.sameAccess(entry.expected,entry.draft);
    const accessDraftCount=()=>[...s.access.values()].filter(accessDirty).length;
    const accessPending=()=>[...s.access.values()].some(entry=>entry.pending);
    function contextRefreshAllowed() {
      if(!accessPending())return true;
      notice('Тайлангийн эрхийн хүсэлт дууссаны дараа шинэчилнэ үү.');return false;
    }
    function accessEmployees(context=s.context) {
      const people=(context.employees??[]).filter(person=>person.status==='active'||person.status===undefined);
      if(canManage()&&!people.some(person=>person.id===service.actorId))people.unshift({id:service.actorId,first_name:auth.profile.firstName,last_name:auth.profile.lastName,email:auth.profile.email,status:'active'});
      return people.sort((left,right)=>left.id===service.actorId?-1:right.id===service.actorId?1:String(left.first_name||left.email||'').localeCompare(String(right.first_name||right.email||''),'mn'));
    }
    function syncAccess(context) {
      if(!canDelegate()){s.access.clear();return;}
      const people=accessEmployees(context),ids=new Set(people.map(person=>person.id));
      for(const person of people){
        if(person.id===service.actorId)continue;
        const baseline=M.accessFor(context,person.id),existing=s.access.get(person.id);
        if(existing&&(accessDirty(existing)||existing.pending||existing.conflict)){existing.person=person;existing.unavailable=false;existing.latest=baseline;}
        else s.access.set(person.id,{person,expected:clone(baseline),draft:clone(baseline),latest:baseline,pending:false,conflict:false,error:'',message:existing?.message||'',unavailable:false});
      }
      for(const [id,entry]of s.access){if(!ids.has(id)){if(accessDirty(entry)||entry.pending||entry.conflict){entry.unavailable=true;entry.error='Энэ ажилтан идэвхтэй жагсаалтад алга. Хадгалаагүй сонголтоо буцаана уу.';}else s.access.delete(id);}}
    }
    function applyAccess(userId,levels) {
      const departments=s.context.departments.filter(item=>item.active!==false&&Object.hasOwn(M.types,item.template_key)),ids=departments.map(item=>item.id);
      s.context.assignments=s.context.assignments.filter(item=>item.user_id!==userId||!ids.includes(item.department_id));
      for(const department of departments)if(levels[department.template_key]!=='none')s.context.assignments.push({department_id:department.id,user_id:userId,can_edit:levels[department.template_key]==='edit'});
    }
    function renderAccessPanel(focus) {
      if(!current())return;const panel=root.querySelector('#report-management');if(panel)panel.outerHTML=managerHTML();
      if(focus)root.querySelector(`[data-report-access-type="${focus.type}"][data-user="${focus.userId}"]`)?.focus();
    }
    async function saveAccessUser(userId) {
      const entry=s.access.get(userId);if(!current()||s.busy||s.loading||!canDelegate()||!entry||entry.pending||entry.unavailable||!accessDirty(entry)||userId===service.actorId)return;
      const desired=clone(entry.draft),expected=clone(entry.expected);entry.pending=true;entry.error='';entry.message='Хадгалж байна…';renderAccessPanel();
      try{
        const result=await service.setAccess({user_id:userId,...desired,expected});if(!current()||s.access.get(userId)!==entry)return;
        entry.expected=clone(result.access);entry.draft=clone(result.access);entry.latest=clone(result.access);entry.conflict=false;entry.message='Хадгалагдсан';applyAccess(userId,result.access);
      }catch(error){if(current()&&s.access.get(userId)===entry){entry.error=error.message;entry.message='';entry.conflict=error.code==='40001';}}
      finally{if(current()&&s.access.get(userId)===entry){entry.pending=false;renderAccessPanel();}}
    }
    async function reloadAccessUser(userId,{discard=false}={}) {
      const entry=s.access.get(userId);if(!current()||s.busy||s.loading||!canDelegate()||!entry||entry.pending)return;
      if(entry.unavailable&&discard){s.access.delete(userId);renderAccessPanel();return;}
      entry.pending=true;entry.error='';entry.message='Одоогийн эрхийг уншиж байна…';renderAccessPanel();
      try{
        const context=await service.context();if(!current()||s.access.get(userId)!==entry)return;
        // A row reload may finish after another employee's successful save.
        // Merge only its requested employee, keeping newer rows and report
        // editor state outside this snapshot untouched.
        const person=accessEmployees(context).find(person=>person.id===userId);
        s.context.employees=s.context.employees.filter(person=>person.id!==userId);
        if(person)s.context.employees.push(person);
        s.context.assignments=s.context.assignments.filter(item=>item.user_id!==userId)
          .concat(context.assignments.filter(item=>item.user_id===userId));
        if(!person){entry.unavailable=true;entry.error='Энэ ажилтан идэвхтэй жагсаалтад алга. Хадгалаагүй сонголтоо буцаана уу.';entry.message='';return;}
        entry.person=person;entry.unavailable=false;
        entry.expected=M.accessFor(context,userId);entry.latest=clone(entry.expected);if(discard)entry.draft=clone(entry.expected);entry.conflict=false;
        entry.message=discard?'Өөрчлөлтийг буцаалаа.':accessDirty(entry)?'Одоогийн хадгалсан эрхийг уншлаа. Таны сонголт хэвээр; шалгаад дахин хадгална уу.':'Одоогийн эрх таны сонголттой ижил байна.';
      }catch(error){if(current()&&s.access.get(userId)===entry){entry.error=error.message;entry.message='';}}
      finally{if(current()&&s.access.get(userId)===entry){entry.pending=false;renderAccessPanel();}}
    }
    function cancelAccessUser(userId) {
      const entry=s.access.get(userId);if(!current()||!canManage()||!entry||entry.pending)return;
      if(entry.conflict||entry.unavailable){reloadAccessUser(userId,{discard:true});return;}
      entry.draft=clone(entry.expected);entry.error='';entry.message='Өөрчлөлтийг буцаалаа.';renderAccessPanel();
    }
    function guard(action) {if(!s.dirty){action();return;}s.pending=action;renderNotice();root.querySelector('[data-report-discard]')?.focus();}
    function notice(message,error=false){if(error)s.error=message;else s.notice=message;renderNotice();}
    function renderNotice() {
      const target=root.querySelector('#report-status');if(!target)return;
      target.innerHTML=s.pending?'<div class="report-alert warning"><span>Хадгалаагүй өөрчлөлт байна. Үргэлжлэхээс өмнө хадгална уу.</span><div><button class="btn primary" data-report-save-pending>Хадгалаад үргэлжлэх</button><button class="btn secondary" data-report-discard>Хадгалахгүй үргэлжлэх</button><button class="btn secondary" data-report-cancel>Буцах</button></div></div>':s.error?`<div class="report-alert error" role="alert">${h(s.error)}</div>`:s.notice?`<div class="report-alert" role="status">${h(s.notice)}</div>`:'';
    }
    const metricInput=(index,field,value,readOnly=false)=>`<input type="number" step="any" inputmode="decimal" data-report-metric="${index}" data-field="${field}" aria-label="${h(s.editor.data.metrics[index].label)} ${field==='actual'?'гүйцэтгэл':field==='previous'?'өмнөх үе':'зорилт'}" value="${h(value??'')}"${!editable()||readOnly?' disabled':''}>`;
    function metricRow(row,index,computed) {
      const actualComputed=Boolean(s.editor.data.product_order&&global.MomoProductOrderReport?.metrics(s.editor.data)[index]!==row);
      const disabled=editable()?'':' disabled',difference=M.comparison(row.actual,row.previous,row.unit),progress=M.achievement(row.actual,row.target);
      return `<tr data-report-metric-row="${index}"><td><input data-report-metric="${index}" data-field="label" aria-label="Үзүүлэлтийн нэр" maxlength="160" value="${h(row.label)}"${disabled}><small>${computed?'Томьёогоор бодно':actualComputed?'Доорх хүснэгтээс бодно':h(row.key)}</small></td><td><input data-report-metric="${index}" data-field="scope" aria-label="Баг, пэйж, салбар" placeholder="Нийт / баг / салбар" maxlength="120" value="${h(row.scope)}"${disabled}></td><td><select data-report-metric="${index}" data-field="unit" aria-label="Нэгж"${disabled}>${[...new Set([...M.units,row.unit])].map(unit=>option(unit,unit,unit===row.unit)).join('')}</select></td><td>${metricInput(index,'previous',row.previous,computed)}</td><td>${metricInput(index,'actual',row.actual,computed||actualComputed)}</td><td>${metricInput(index,'target',row.target,computed)}</td><td><strong data-report-change="${index}">${h(difference.value===null?'—':M.format(difference.value,difference.unit))}</strong><small data-report-progress="${index}">${h(progress===null?'Зорилт оруулаагүй':`Биелэлт ${M.format(progress,'%')}`)}</small></td><td><select data-report-metric="${index}" data-field="aggregation" aria-label="Нэгтгэх арга"${disabled}>${Object.entries(aggregationLabels).map(([key,label])=>option(key,label,key===row.aggregation)).join('')}</select></td><td>${editable()?`<button type="button" class="report-icon" data-report-copy-metric="${index}" aria-label="${h(row.label)} хүрээ нэмэх" title="Ижил үзүүлэлтэд баг / салбар нэмэх">＋</button><button type="button" class="report-icon" data-report-remove-metric="${index}" aria-label="${h(row.label)} мөр хасах">×</button>`:''}</td></tr>`;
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
      const deferred='<p class="report-muted">AI дүгнэлтийг дараа нэмнэ. Тоон тайлан хэвийн ажиллаж байна.</p>';
      if(!valid)return deferred+(ai?'<small class="report-muted">Хадгалаагүй эсвэл шинэчлэгдсэн тайланд өмнөх AI дүгнэлтийг харуулахгүй.</small>':'');
      return deferred+`<p class="report-ai-summary">${h(ai.summary||'')}</p>${[['findings','Гол өөрчлөлт'],['risks','Эрсдэл'],['recommendations','Санал болгох ажил'],['missing_data','Дутуу мэдээлэл']].map(([key,label])=>{const values=Array.isArray(ai[key])?ai[key]:ai[key]?[ai[key]]:[];return values.length?`<div><h4>${label}</h4><ul>${values.map(value=>`<li>${h(value)}</li>`).join('')}</ul></div>`:'';}).join('')}<small class="report-muted">Энэ албаны хадгалсан тайлангийн ${h(row.version)}-р хувилбарт үндэслэсэн. Эцсийн шийдвэрийг хариуцсан ажилтан гаргана.</small>`;
    }
    function editorHTML() {
      if(s.loading)return '<div class="report-loading" role="status">Сонгосон тайланг уншиж байна…</div>';
      const row=s.editor;if(!row)return `<section class="report-empty"><span>▤</span><h3>${s.departmentId?(s.archived?'Архивын тайлан алга':'Тайлан хараахан үүсээгүй'):canManage()?'Тайлангийн төрөл тохируулаагүй':'Тайлан хуваарилагдаагүй'}</h3><p>${s.departmentId?'Сонгосон төрөл, хугацаанд тайлан алга. Шинэ хугацаанд тусдаа хоосон тайлан үүснэ.':canManage()?'Хэрэглэгчийн хуваарилалт хэсгээс удирдлагын эсвэл маркетингийн тайлангийн төрлийг тохируулна уу.':'Энэ төрлийн тайланд танд хуваарилалт олгоогүй байна. Эзэмшигч «Тайлангийн эрх» хэсгээс танд «Харах» эсвэл «Засах» эрх өгнө.'}</p></section>`;
      const disabled=editable()?'':' disabled',derived=M.derivedMetrics(row.data.metrics);row.data.metrics=derived.metrics;
      return `<form id="report-editor" class="report-editor"><header class="report-editor-head"><div><span class="report-eyebrow">${h(department(row.department_id)?.name||'Алба')}</span><h3>${h(row.title)}</h3><p>${h(row.period_start)} — ${h(row.period_end)} <span class="report-state">${M.readOnly(row)?'Архив · зөвхөн унших':editable()?'Ноорог · засах боломжтой':'Зөвхөн унших'}</span></p></div><div class="report-buttons"><button type="button" class="btn secondary" data-report-slideshow>Слайд үзүүлэх</button>${editable()&&department(row.department_id)?.template_key==='purchasing'?'<button type="button" class="btn secondary" data-report-import>Excel импорт</button>':''}${editable()?'<button type="submit" class="btn primary" id="report-save" data-report-save>Хадгалах</button>':''}</div></header>${M.readOnly(row)?'<p class="report-readonly">Энэ хугацааны тайлан хадгалагдсан хэвээр. Одоогийн хугацааны тайланг «Одоогийн» хэсгээс нээнэ.</p>':!editable()?'<p class="report-readonly">Энэ тайланг харах эрхтэй байна. Засахын тулд эрх олгох удирдлага «Тайлангийн эрх» хэсгээс «Засах» гэж сонгоно.</p>':''}${s.comparison?'<p class="report-muted" data-report-comparison>Өмнөх долоо хоног: '+h(s.comparison.from)+' — '+h(s.comparison.to)+'. Харьцуулалтын эх нь хадгалсан өмнөх тайлан. Өмнө оруулсан утгыг хэвээр үлдээв.</p>':''}<div class="report-meta"><label>Тайлангийн нэр<input id="report-title" data-report-field="title" maxlength="200" value="${h(row.title)}"${disabled}></label><label>Хугацаа<input value="${h(row.period_start)} — ${h(row.period_end)}" disabled aria-label="Тайлангийн хугацаа"></label><label>USD → MNT ханш <small>Лавлагаа, дүнг автоматаар хөрвүүлэхгүй</small><input type="number" min="0.0001" step="any" data-report-data="exchange_rate" value="${h(row.data.exchange_rate??'')}"${disabled}></label></div><section class="report-section"><div class="report-section-head"><div><h4>Тоон үзүүлэлт</h4><p>Өмнөх үе, гүйцэтгэл, зорилтыг бөглөнө. Хоосон утга 0-ээс ялгаатай. Жижиг дэлгэцэд хүснэгтийг хажуу тийш гүйлгэнэ үү.</p></div>${editable()?'<button type="button" class="btn secondary" data-report-add-metric>＋ Үзүүлэлт нэмэх</button>':''}</div><div class="report-table-wrap"><table class="report-metrics"><thead><tr><th>Үзүүлэлт</th><th>Баг / пэйж / салбар</th><th>Нэгж</th><th>Өмнөх үе</th><th>Гүйцэтгэл</th><th>Зорилт</th><th>Өөрчлөлт / биелэлт</th><th>Нэгтгэх арга</th><th></th></tr></thead><tbody>${row.data.metrics.map((metric,index)=>metricRow(metric,index,derived.computed.has(index))).join('')}</tbody></table></div><p class="report-muted">Хувийн үзүүлэлтийн өөрчлөлт пунктээр гарна. Суурь утга 0 бол өсөлтийн хувь бодохгүй. ＋ товчоор ижил үзүүлэлтэд баг, салбарын мөр нэмнэ.</p><div id="report-live-totals" class="report-totals" aria-live="polite">${totalsHTML()}</div></section>${department(row.department_id)?.template_key==='purchasing'&&global.MomoProductOrderReport?global.MomoProductOrderReport.editor(row.data.product_order,{disabled:!editable()}):''}${workPlanHTML()}<section class="report-narratives">${[['summary','Товч дүгнэлт','Гол үр дүн, өөрчлөлтөө тайлбарлана.'],['completed','Төлөвлөсөн ажлын гүйцэтгэл','Өмнөх хугацаанд төлөвлөсөн ажил, биелэлт, үр дүн.'],['issues','Асуудал, шийдэл','Тулгарсан асуудал, шалтгаан, санал болгох шийдэл.'],['next_plan','Дараагийн хугацааны төлөвлөгөө','Дараа хийх ажил болон зорилт.']].map(([key,label,placeholder])=>`<label>${label}<textarea data-report-data="${key}" maxlength="12000" rows="5" placeholder="${placeholder}"${disabled}>${h(row.data[key])}</textarea></label>`).join('')}</section><section class="report-section"><div class="report-section-head"><h4>Хариуцсан ажил, хугацаа</h4>${editable()?'<button type="button" class="btn secondary" data-report-add-action>＋ Ажил нэмэх</button>':''}</div><div id="report-actions">${row.data.actions.length?row.data.actions.map(actionRow).join(''):'<p class="report-muted">Хариуцах ажил хараахан оруулаагүй.</p>'}</div></section><section class="report-section report-ai"><div class="report-section-head"><div><span class="report-eyebrow">AI ДҮН ШИНЖИЛГЭЭ</span><h4>AI дүгнэлт · дараа нэмнэ</h4></div></div><div id="report-ai-content" aria-live="polite">${aiHTML()}</div></section><footer class="report-editor-footer"><span id="report-dirty-label" class="report-muted">${s.dirty?'Хадгалаагүй өөрчлөлттэй':row.id?`Хадгалсан · ${h(row.version)}-р хувилбар`:'Шинэ ноорог'}</span>${editable()?'<button type="submit" class="btn primary" data-report-save>Тайлан хадгалах</button>':''}</footer></form>`;
    }
    function managerHTML() {
      if(!canDelegate())return Number(s.context.delegation?.level)>0?'<section class="report-management"><h3>Тайлангийн эрх</h3><p>Танд тайлангийн эрх дамжуулах хүрээ хараахан тохируулаагүй байна. Дээд шатны удирдлага Тохиргоо → Эрх олгох хязгаар хэсэгт алба, баг болон олгож болох эрхийг тохируулна.</p></section>':'';
      const people=accessEmployees(),retained=[...s.access.values()].filter(entry=>entry.unavailable).map(entry=>entry.person),count=accessDraftCount();
      const levelSummary=levels=>Object.entries(M.types).map(([type,label])=>`${label}: ${M.accessLevels[levels[type]]}`).join(' · ');
      return `<section class="report-management report-access-panel" id="report-management" aria-labelledby="report-access-title"><header class="report-access-head"><div><h3 id="report-access-title">Тайлангийн эрх</h3><p>Захирал → Менежер → Албаны ахлах → Ажилтан. Зөвхөн өөрийн хариуцсан хүмүүсийн эрхийг, өөрт зөвшөөрөгдсөн алба ба эрхийн хязгаарт тохируулна. «Засах» нь тайлан бөглөх, хадгалах эрхийг хамарна.</p></div><span>${count?`${count} ажилтны өөрчлөлт хадгалаагүй`:(canManage()?'Захирал / эзэмшигчийн хүрээ':s.context.delegation?.global?'Захирлын хүрээ':'Хариуцсан алба / багийн хүрээ')}</span></header><div class="report-access-table-wrap"><table class="report-access-table"><thead><tr><th>Ажилтан</th>${Object.values(M.types).map(label=>`<th>${h(label)}</th>`).join('')}<th>Хадгалалт</th></tr></thead><tbody>${[...people,...retained].map(person=>{
        const name=[person.last_name,person.first_name].filter(Boolean).join(' ')||person.email||'Ажилтан';
        if(person.id===service.actorId)return `<tr data-report-access-user="${h(person.id)}" class="report-access-owner"><td><strong>${h(name)}</strong><small>${h(person.email||'')}</small></td><td colspan="${Object.keys(M.types).length+1}">Таны эрх · өөрчлөх боломжгүй</td></tr>`;
        const entry=s.access.get(person.id);if(!entry)return '';const dirty=accessDirty(entry),disabled=entry.pending||entry.unavailable||s.loading||s.busy;
        return `<tr data-report-access-user="${h(person.id)}" class="${entry.conflict?'report-access-conflict':dirty?'report-access-dirty':''}"><td><strong>${h(name)}</strong><small>${h(person.email||'')}</small><small class="report-access-baseline">${h(`Хадгалсан: ${levelSummary(entry.expected)}`)}</small></td>${Object.entries(M.types).map(([type,label])=>`<td><label class="report-access-mobile-label" for="report-access-${h(person.id)}-${type}">${h(label)}</label><select id="report-access-${h(person.id)}-${type}" data-report-access-type="${type}" data-user="${h(person.id)}" aria-label="${h(name)} · ${h(label)}"${disabled||ceiling(person,type)==='none'?' disabled':''}>${Object.entries(M.accessLevels).filter(([value])=>accessRank[value]<=accessRank[ceiling(person,type)]).map(([value,label])=>option(value,label,entry.draft[type]===value)).join('')}</select>${ceiling(person,type)==='none'?'<small>Таны олгох хүрээнд хамаарахгүй</small>':''}</td>`).join('')}<td><div class="report-access-buttons"><button type="button" class="btn primary" data-report-access-save="${h(person.id)}"${disabled||!dirty||entry.conflict?' disabled':''}>${entry.pending?'Хүлээнэ үү…':'Хадгалах'}</button>${dirty||entry.conflict||entry.unavailable?`<button type="button" class="btn secondary" data-report-access-cancel="${h(person.id)}"${entry.pending?' disabled':''}>Буцаах</button>`:''}${entry.conflict?`<button type="button" class="btn secondary" data-report-access-reload="${h(person.id)}"${entry.pending?' disabled':''}>Одоогийн эрхийг унших</button>`:''}</div><div data-report-access-status="${h(person.id)}" class="report-access-status${entry.error?' error':''}" role="${entry.error?'alert':'status'}">${h(entry.error||entry.message||(dirty?'Хадгалаагүй өөрчлөлттэй':'Хадгалсан эрх'))}</div></td></tr>`;
      }).join('')||`<tr><td colspan="${Object.keys(M.types).length+2}">Идэвхтэй ажилтан алга.</td></tr>`}</tbody></table></div></section>`;
    }
    function render() {
      if(!current())return;
      root.innerHTML=`<section class="periodic-reports"><header class="report-heading"><div><p class="report-eyebrow">MOMO · ТАЙЛАН</p><h2>Тайлан бэлтгэх</h2><p>Таван албын төлөвлөгөө, гүйцэтгэл, KPI-г бүртгэж, удирдлагын нэгдсэн тайланд харуулна.</p></div><span class="report-calendar-label">Улаанбаатар · ${h(M.today())}</span></header>${typeChoicesHTML()}${managerHTML()}<div class="report-toolbar"><div class="report-kind-tabs" role="tablist" aria-label="Тайлангийн давтамж">${Object.entries(M.kinds).map(([key,label])=>`<button type="button" role="tab" aria-selected="${s.kind===key}" data-report-kind="${key}" class="${s.kind===key?'active':''}">${h(label)}</button>`).join('')}</div><select id="report-department-filter" hidden aria-hidden="true" tabindex="-1" aria-label="Сонгосон тайлангийн алба">${option(s.departmentId,department(s.departmentId)?.name||'',true)}</select><div class="report-period-tabs" aria-label="Хадгалсан хугацаа"><button type="button" data-report-archive="false" class="${!s.archived?'active':''}" aria-pressed="${!s.archived}">Одоогийн</button><button type="button" data-report-archive="true" class="${s.archived?'active':''}" aria-pressed="${s.archived}">Архив</button></div><button type="button" class="btn secondary" data-report-refresh${s.loading||s.busy?' disabled':''}>${s.loading?'Уншиж байна…':'Шинэчлэх'}</button></div><div id="report-status" aria-live="polite"></div>${s.loading&&!s.rows.length?'<div class="report-loading" role="status">Албадын тайланг уншиж байна…</div>':`<div class="report-workspace"><aside class="report-list" aria-label="Тайлангийн жагсаалт"><div class="report-list-head"><strong>${s.archived?'Хадгалсан тайлан':'Одоогийн тайлан'}</strong><small>${s.total??s.rows.length} тайлан</small></div>${s.rows.map(row=>`<button type="button" data-report-open="${h(row.id)}" class="report-list-item${s.editor?.id===row.id?' active':''}" aria-current="${s.editor?.id===row.id?'true':'false'}"><span>${h(department(row.department_id)?.name||'Алба')}</span><strong>${h(row.title)}</strong><small>${h(row.period_start)} — ${h(row.period_end)}</small><b>${M.readOnly(row)?'Архив':'Ноорог'} · v${h(row.version)}</b></button>`).join('')||'<p class="report-muted report-list-empty">Энэ шүүлтэд тайлан алга.</p>'}${s.total>s.pageSize?`<div class="report-list-pages"><button type="button" class="btn secondary" data-report-page="${s.page-1}"${s.page===0?' disabled':''}>Өмнөх</button><span>${s.page+1}</span><button type="button" class="btn secondary" data-report-page="${s.page+1}"${(s.page+1)*s.pageSize>=s.total?' disabled':''}>Дараах</button></div>`:''}</aside><div class="report-detail">${editorHTML()}</div></div>`}<p class="report-period-help">Хугацаа солигдоход өмнөх тайлан архивт хадгалагдаж, засах эрхтэй албанд шинэ хоосон тайлан үүснэ. Бодит тоонуудыг тайлан бэлтгэгч бөглөнө.</p></section>`;
      renderNotice();
    }
    async function load({context=true,keepId=s.editor?.id,rollover=true,forceRollover=false}={}) {
      if(context&&!contextRefreshAllowed())return;
      const revision=++s.revision;s.loading=true;s.error='';render();
      try {
        if(context){const value=await service.context();if(!current()||revision!==s.revision)return;s.context=value;syncAccess(value);}
        if(!s.type)s.type=Object.keys(M.types).find(type=>typeDepartments(type).length>0)||'management';
        s.departmentId=typeDepartments()[0]?.id||'';
        if(!s.departmentId){s.rows=[];s.total=0;setEditor(null);return;}
        if(rollover&&(!s.archived||forceRollover))await service.rollover(s.kind);
        const value=await service.list({kind:s.kind,departmentId:s.departmentId,archived:s.archived,page:s.page,pageSize:s.pageSize});
        if(!current()||revision!==s.revision)return;s.rows=value.rows.filter(row=>row.department_id===s.departmentId);s.total=value.total;const selected=s.rows.find(row=>row.id===keepId)||s.rows[0]||null;
        if(selected?.period_type==='weekly'){try{const prior=await service.previousWeek(selected);if(!current()||revision!==s.revision)return;s.previousRows.set(previousKey(selected),prior);}catch{if(current()&&revision===s.revision)s.notice='Өмнөх долоо хоногийн харьцуулалтыг уншиж чадсангүй. Тайлангаа хэвийн бөглөж болно.';}}
        setEditor(selected);
      } catch(error){if(current()&&revision===s.revision){s.error=error.message;s.rows=[];s.total=0;setEditor(null);}}
      finally{if(current()&&revision===s.revision){s.loading=false;render();}}
    }
    function updateDerived() {
      if(!s.editor)return;
      try {
        if(s.editor.data.product_order&&global.MomoProductOrderReport)s.editor.data.metrics=global.MomoProductOrderReport.metrics(s.editor.data);
        const result=M.derivedMetrics(s.editor.data.metrics);s.editor.data.metrics=result.metrics;
        result.metrics.forEach((row,index)=>{
          if(s.editor.data.product_order&&global.MomoProductOrderReport?.metrics(s.editor.data)[index]!==row){const actual=root.querySelector(`[data-report-metric="${index}"][data-field="actual"]`);if(actual){actual.value=row.actual??'';actual.disabled=true;}}
          if(result.computed.has(index))for(const field of ['actual','previous','target']){const input=root.querySelector(`[data-report-metric="${index}"][data-field="${field}"]`);if(input){input.value=row[field]??'';input.disabled=true;}}
          const change=M.comparison(row.actual,row.previous,row.unit),progress=M.achievement(row.actual,row.target),changeElement=root.querySelector(`[data-report-change="${index}"]`),progressElement=root.querySelector(`[data-report-progress="${index}"]`);
          if(changeElement)changeElement.textContent=change.value===null?'—':M.format(change.value,change.unit);
          if(progressElement)progressElement.textContent=progress===null?'Зорилт оруулаагүй':`Биелэлт ${M.format(progress,'%')}`;
        });
        const target=root.querySelector('#report-live-totals');if(target)target.innerHTML=totalsHTML();
      }catch{/* Incomplete numeric input stays in the editor until validation on save. */}
    }
    function markDirty() {s.dirty=true;s.notice='';s.error='';const label=root.querySelector('#report-dirty-label');if(label)label.textContent='Хадгалаагүй өөрчлөлттэй';const aiContent=root.querySelector('#report-ai-content');if(aiContent)aiContent.innerHTML=aiHTML();renderNotice();}
    async function save({continuePending=false}={}) {
      if(!editable()){if(s.dirty&&M.readOnly(s.editor))notice('Тайлангийн хугацаа дууссан байна. Хадгалаагүй бичсэн зүйлээ хуулж аваад одоогийн хугацааны шинэ тайланг нээнэ үү.');return false;}s.error='';let checked;
      try{checked=M.validate(s.editor);}catch(error){notice(error.message,true);return false;}
      s.busy=true;render();
      try {
        const result=await service.save(checked,s.context);if(!current())return false;
        const index=s.rows.findIndex(row=>row.id===result.id);if(index>=0)s.rows[index]=result;else{s.rows.unshift(result);s.total=(s.total??0)+1;}
        setEditor(result);s.notice='Тайлан хадгалагдлаа.';s.busy=false;const pending=continuePending?s.pending:null;s.pending=null;render();
        // Report saving and navigation never depend on AI availability.
        if(pending)pending();return true;
      }catch(error){if(current())s.error=error.message;return false;}
      finally{if(current()){s.busy=false;render();}}
    }
    root.addEventListener('input',event=>{
      const target=event.target;if(!current()||!editable())return;
      if(global.MomoProductOrderReport?.input(s.editor.data,target)){markDirty();global.MomoProductOrderReport.refresh(root,s.editor.data);updateDerived();return;}
      if(target.hasAttribute('data-report-field')){s.editor[target.dataset.reportField]=target.value;markDirty();}
      else if(target.hasAttribute('data-report-data')){s.editor.data[target.dataset.reportData]=target.value;markDirty();}
      else if(target.hasAttribute('data-report-metric')){const row=s.editor.data.metrics[Number(target.dataset.reportMetric)];if(row&&['label','scope','unit','actual','previous','target','aggregation'].includes(target.dataset.field)){row[target.dataset.field]=target.value;markDirty();updateDerived();}}
      else if(target.hasAttribute('data-report-action')){const row=s.editor.data.actions[Number(target.dataset.reportAction)];if(row&&['title','owner','due_date','status','note'].includes(target.dataset.field)){row[target.dataset.field]=target.value;markDirty();}}
    },{signal:controller.signal});
    root.addEventListener('change',event=>{
      const target=event.target;if(!current())return;
      if(target.hasAttribute('data-report-access-type')){
        const type=target.dataset.reportAccessType,userId=target.dataset.user,entry=s.access.get(userId);
        if(!canDelegate()||s.busy||s.loading||!entry||entry.pending||entry.unavailable||!Object.hasOwn(M.types,type)||!Object.hasOwn(M.accessLevels,target.value)||ceiling(entry.person,type)==='none'||accessRank[target.value]>accessRank[ceiling(entry.person,type)])return;
        entry.draft[type]=target.value;entry.message='';if(!entry.conflict)entry.error='';renderAccessPanel({userId,type});return;
      }
      if(s.busy||s.loading){render();return;}if(target.id==='report-department-filter'){render();return;}
      if(target.hasAttribute('data-report-metric')&&['scope','unit','aggregation'].includes(target.dataset.field)){if(editable()){const row=s.editor.data.metrics[Number(target.dataset.reportMetric)];if(row){row[target.dataset.field]=target.value;markDirty();render();}}}
    },{signal:controller.signal});
    root.addEventListener('submit',event=>{
      const form=event.target;if(!current()||form.id!=='report-editor')return;event.preventDefault();if(s.busy||s.loading)return;save();
    },{signal:controller.signal});
    root.addEventListener('click',event=>{
      const button=event.target.closest('button');if(!current()||!button||button.disabled||!root.contains(button)||s.busy||s.loading)return;
      const d=button.dataset;
      if(Object.hasOwn(d,'reportWorkPlanRefresh')){loadWorkPlan();return;}
      if(['reportType','reportKind','reportArchive','reportRefresh','reportDiscard','reportSavePending'].some(key=>Object.hasOwn(d,key))&&!contextRefreshAllowed())return;
      if(Object.hasOwn(d,'reportAccessSave')){saveAccessUser(d.reportAccessSave);return;}
      if(Object.hasOwn(d,'reportAccessCancel')){cancelAccessUser(d.reportAccessCancel);return;}
      if(Object.hasOwn(d,'reportAccessReload')){reloadAccessUser(d.reportAccessReload);return;}
      if(Object.hasOwn(d,'reportDiscard')){const action=s.pending;s.pending=null;setEditor(s.rows.find(row=>row.id===s.editor?.id)||null);action?.();return;}
      if(Object.hasOwn(d,'reportCancel')){s.pending=null;render();return;}
      if(Object.hasOwn(d,'reportSavePending')){save({continuePending:true});return;}
      if(Object.hasOwn(d,'reportType')){const type=d.reportType;if(!Object.hasOwn(M.types,type)||!canManage()&&!typeDepartments(type).length)return;guard(()=>{s.type=type;s.departmentId='';s.page=0;s.rows=[];s.total=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportKind')){guard(()=>{s.kind=d.reportKind;s.page=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportArchive')){guard(()=>{s.archived=d.reportArchive==='true';s.page=0;setEditor(null);load({keepId:null});});return;}
      if(Object.hasOwn(d,'reportPage')){guard(()=>{s.page=Number(d.reportPage);load({context:false,keepId:null,rollover:false});});return;}
      if(Object.hasOwn(d,'reportRefresh')){guard(()=>load());return;}
      if(Object.hasOwn(d,'reportOpen')){guard(()=>load({context:false,keepId:d.reportOpen,rollover:false}));return;}
      if(Object.hasOwn(d,'reportSlideshow')){openSlides(s.editor,department(s.editor.department_id)?.name,button,s.dirty);return;}
      if(!editable())return;
      if(Object.hasOwn(d,'reportImport')){const editor=s.editor,revision=s.revision;try{if(!global.MomoReportExcelImport)throw Error('Excel импортын хэрэгсэл ачаалагдаагүй байна. Хуудсаа шинэчилнэ үү.');global.MomoReportExcelImport.open({editor,isCurrent:()=>current()&&s.editor===editor&&s.revision===revision&&editable(),onApply:(data,summary)=>{if(!current()||s.editor!==editor||s.revision!==revision||!editable())return;editor.data=data;markDirty();updateDerived();render();notice(typeof summary==='string'?summary:'Excel-ийн мэдээлэл ноорогт орлоо. Шалгаад «Хадгалах» дарна уу.');}});}catch(error){notice(error.message,true);}return;}
      if(Object.hasOwn(d,'poAdd')){try{global.MomoProductOrderReport?.addRow(s.editor.data,d.poAdd);markDirty();updateDerived();render();root.querySelector('[data-po-group="'+d.poAdd+'"]:not([disabled])')?.focus();}catch(error){notice(error.message,true);}return;}
      if(Object.hasOwn(d,'poRemove')){if(global.MomoProductOrderReport?.removeRow(s.editor.data,d.poRemove,Number(d.poIndex))){markDirty();updateDerived();render();}return;}
      if(Object.hasOwn(d,'reportAddMetric')){if(s.editor.data.metrics.length>=150){notice('150 хүртэл үзүүлэлт оруулна уу.',true);return;}s.editor.data.metrics.push(M.metric({key:`custom_${crypto.randomUUID()}`,label:''}));markDirty();render();root.querySelector('.report-metrics tbody tr:last-child input')?.focus();}
      else if(Object.hasOwn(d,'reportCopyMetric')){if(s.editor.data.metrics.length>=150)return;const row=s.editor.data.metrics[Number(d.reportCopyMetric)];s.editor.data.metrics.push({...row,scope:'',actual:null,previous:null,target:null});markDirty();render();root.querySelector('.report-metrics tbody tr:last-child [data-field="scope"]')?.focus();}
      else if(Object.hasOwn(d,'reportRemoveMetric')){s.editor.data.metrics.splice(Number(d.reportRemoveMetric),1);markDirty();render();}
      else if(Object.hasOwn(d,'reportAddAction')){if(s.editor.data.actions.length>=100)return;s.editor.data.actions.push({title:'',owner:'',due_date:'',status:'planned',note:''});markDirty();render();root.querySelector('.report-action-row:last-child input')?.focus();}
      else if(Object.hasOwn(d,'reportRemoveAction')){s.editor.data.actions.splice(Number(d.reportRemoveAction),1);markDirty();render();}
    },{signal:controller.signal});
    const unload=event=>{if(current()&&(s.dirty||accessDraftCount()>0||[...s.access.values()].some(entry=>entry.pending))){event.preventDefault();event.returnValue='';}};
    global.addEventListener('beforeunload',unload);
    // The timer only compares local calendar dates. Network reads occur once a
    // visible, clean editor reaches a new date; this never invokes the AI.
    let calendarDate=M.today(),calendarWarnedDate='',calendarRefreshPending=false;
    const refreshCalendar=async()=>{
      if(!current()||document.visibilityState==='hidden'||calendarRefreshPending)return;
      const nextDate=M.today();
      if(nextDate===calendarDate||s.busy||s.loading||accessPending())return;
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
    s.refresh=()=>{if(contextRefreshAllowed())guard(()=>load());};
  }
  function openSlides(row,departmentName,trigger,dirty=false) {
    if(!row)return;const report=clone(row);report.data=M.withDerived(report.data);
    const slides=[{type:'cover',title:report.title,eyebrow:departmentName,body:`${report.period_start} — ${report.period_end}`,note:dirty?'Хадгалаагүй өөрчлөлттэй ноорог':report.id?`Хадгалсан тайлан · ${report.version}-р хувилбар`:'Хадгалаагүй ноорог'}];
    if(report.data.product_order&&global.MomoProductOrderReport)for(const table of global.MomoProductOrderReport.exportTables(report.data.product_order))for(let i=0;i<table.rows.length;i+=6)slides.push({type:'table',title:table.title,columns:table.columns,rows:table.rows.slice(i,i+6)});
    for(let index=0;index<report.data.metrics.length;index+=4)slides.push({type:'metrics',title:'Тоон үзүүлэлт',rows:report.data.metrics.slice(index,index+4)});
    for(const [key,title]of [['summary','Товч дүгнэлт'],['completed','Ажлын гүйцэтгэл'],['issues','Асуудал, шийдэл'],['next_plan','Дараагийн төлөвлөгөө']])if(report.data[key]){
      const lines=report.data[key].split(/\n/u).flatMap(line=>line.match(/[\s\S]{1,700}/gu)||['']);
      for(let index=0;index<lines.length;index+=5)slides.push({type:'text',title,body:lines.slice(index,index+5).join('\n')});
    }
    for(let index=0;index<report.data.actions.length;index+=3)slides.push({type:'actions',title:'Хариуцсан ажил, хугацаа',rows:report.data.actions.slice(index,index+3)});
    if(!dirty&&report.ai_analysis&&report.ai_version===report.version){const ai=report.ai_analysis;slides.push({type:'text',title:'AI · Гол дүгнэлт',body:String(ai.summary||'')});for(const [key,title]of [['findings','AI · Гол өөрчлөлт'],['risks','AI · Эрсдэл'],['recommendations','AI · Зөвлөмж'],['missing_data','AI · Дутуу мэдээлэл']]){const values=Array.isArray(ai[key])?ai[key]:ai[key]?[ai[key]]:[];for(let index=0;index<values.length;index+=4)slides.push({type:'text',title,body:values.slice(index,index+4).map(value=>`• ${value}`).join('\n\n')});}}
    const dialog=document.createElement('dialog');dialog.id='report-slideshow';dialog.className='report-slideshow';dialog.setAttribute('aria-label','Тайлангийн слайд');dialog.innerHTML='<header><span>MOMO · ТАЙЛАН</span><button type="button" data-report-slide-exit aria-label="Слайд хаах">Хаах ×</button></header><main id="report-slide-canvas" tabindex="0"></main><footer><button type="button" data-report-slide-prev aria-label="Өмнөх слайд">← Өмнөх</button><span id="report-slide-counter" aria-live="polite"></span><button type="button" data-report-slide-next aria-label="Дараах слайд">Дараах →</button></footer>';
    document.body.appendChild(dialog);let index=0,hadFullscreen=false,closed=false;
    function renderSlide(){const slide=slides[index],canvas=dialog.querySelector('#report-slide-canvas');canvas.innerHTML=`<div class="report-slide-content ${slide.type==='cover'?'report-slide-cover':''}"><p class="report-slide-eyebrow">${h(slide.eyebrow||departmentName||'АЛБАНЫ ТАЙЛАН')}</p><h2>${h(slide.title)}</h2>${slide.type==='table'?`<div class="report-table-wrap"><table class="po-table"><thead><tr>${slide.columns.map(c=>`<th>${h(c)}</th>`).join('')}</tr></thead><tbody>${slide.rows.map(row=>`<tr>${row.map(v=>`<td>${h(v??'—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:slide.type==='metrics'?`<div class="report-slide-kpis">${slide.rows.map(metric=>{const difference=M.comparison(metric.actual,metric.previous,metric.unit),progress=M.achievement(metric.actual,metric.target);return `<article><span>${h(metric.label)}</span><small>${h(metric.scope||'Нийт')} · ${h(metric.unit)}</small><strong>${h(M.format(metric.actual,metric.unit))}</strong><div><span>Өмнөх үе</span><b>${h(M.format(metric.previous,metric.unit))}</b></div><div><span>Өөрчлөлт</span><b>${h(difference.value===null?'—':M.format(difference.value,difference.unit))}</b></div><div><span>Зорилт / биелэлт</span><b>${h(M.format(metric.target,metric.unit))} / ${h(M.format(progress,'%'))}</b></div></article>`;}).join('')}</div>`:slide.type==='actions'?`<div class="report-slide-actions">${slide.rows.map(action=>`<article><span>${h(actionLabels[action.status])}</span><h3>${h(action.title)}</h3><p>${h(action.owner||'Хариуцах ажилтан оруулаагүй')} · ${h(action.due_date||'Хугацаа оруулаагүй')}</p>${action.note?`<p>${h(action.note)}</p>`:''}</article>`).join('')}</div>`:`<div class="report-slide-prose">${h(slide.body)}</div>${slide.note?`<p class="report-slide-note">${h(slide.note)}</p>`:''}`}</div>`;canvas.scrollTop=0;dialog.querySelector('#report-slide-counter').textContent=`${index+1} / ${slides.length}`;dialog.querySelector('[data-report-slide-prev]').disabled=index===0;dialog.querySelector('[data-report-slide-next]').disabled=index===slides.length-1;}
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
