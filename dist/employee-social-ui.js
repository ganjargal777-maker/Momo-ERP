/* Internal employee portal. Shared records are supplied by the authenticated service. */
(function(global) {
  'use strict';
  const h=value=>String(value??'').replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const roleDescriptions={employee:'Дотоод мэдээ, өөрийн даалгавар, чөлөөний хүсэлт болон өөрийн цалингийн хуудас.',finance:'Цалингийн дүн тооцоолох, хуудас бэлтгэх, тухайн ажилтанд хүргэх.',department_head:'Өөрийн хэлтсийн ажлыг хуваарилах, хуваарь гаргах, чөлөөний хүсэлт шийдвэрлэх.',manager:'Өөрийн хэлтсийн ажлыг удирдах, албаны дарга нарт даалгавар оноох.',director:'Байгууллагын бизнесийн ажил, хуваарь, хүсэлт болон цалингийн удирдлага.',developer:'Social хандах эрх болон техникийн удирдлага. Цалин, чөлөө батлах үүрэг тусдаа.'};
  const labels={planned:'Төлөвлөсөн',accepted:'Хүлээн авсан',in_progress:'Хийгдэж буй',review:'Хянагдаж буй',done:'Дууссан',blocked:'Саадтай',pending:'Хүлээгдэж буй',cancelled:'Цуцалсан',approved:'Зөвшөөрсөн',rejected:'Татгалзсан',draft:'Ноорог',published:'Нийтэлсэн'};
  const tabs=[['feed','Нүүр','Дотоод мэдээ'],['tasks','Даалгавар','Багийн ажлын явц'],['directory','Манайхан','Ажилтны лавлах'],['calendar','Календарь','Уулзалт, арга хэмжээ'],['attendance','Ирц, чөлөө','Хуваарь ба хүсэлт'],['payroll','Миний цалин','Цалингийн хуудас'],['access','Хандах эрх','Үүрэг ба боломж']];
  const kinds={feed:['post'],tasks:['task'],calendar:['event'],attendance:['leave','schedule'],payroll:['payroll'],directory:[],access:[]};
  const money=value=>new Intl.NumberFormat('mn-MN',{maximumFractionDigits:2}).format(Number(value)||0)+' ₮';
  const dateKey=value=>{try{return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ulaanbaatar',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));}catch{return '';}};
  const dateTime=value=>{if(!value)return '—';try{return new Intl.DateTimeFormat('mn-MN',{timeZone:'Asia/Ulaanbaatar',dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return '—';}};
  const shortDate=value=>{if(!value)return '—';try{return new Intl.DateTimeFormat('mn-MN',{timeZone:'Asia/Ulaanbaatar',dateStyle:'medium'}).format(new Date(String(value).length===10?value+'T12:00:00+08:00':value));}catch{return '—';}};
  const localInput=value=>{if(!value)return '';if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value))return value;try{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ulaanbaatar',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));return dateKey(value)+'T'+parts;}catch{return '';}};
  const option=(value,label,selected)=>`<option value="${h(value)}"${String(value)===String(selected)?' selected':''}>${h(label)}</option>`;
  const input=(name,label,{type='text',value='',required=false,max=200,min,step,full=false}={})=>`<label class="es-field${full?' es-full':''}"><span>${h(label)}</span><input name="${h(name)}" type="${h(type)}" value="${h(value)}"${required?' required':''}${['text','search','date','month','datetime-local'].includes(type)?` maxlength="${max}"`:''}${min!==undefined?` min="${h(min)}"`:''}${step?` step="${h(step)}"`:''}></label>`;
  const area=(name,label,value='',max=8000)=>`<label class="es-field es-full"><span>${h(label)}</span><textarea name="${h(name)}" maxlength="${max}" rows="4">${h(value)}</textarea></label>`;
  const badge=status=>`<span class="es-badge es-status-${h(status)}">${h(labels[status]??status??'—')}</span>`;
  const duration=value=>{const seconds=Math.max(0,Math.floor(Number(value)||0));return `${String(Math.floor(seconds/3600)).padStart(2,'0')}:${String(Math.floor(seconds/60)%60).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;};
  const moveDate=(value,days)=>{const stamp=new Date(value+'T12:00:00Z');stamp.setUTCDate(stamp.getUTCDate()+days);return stamp.toISOString().slice(0,10);};
  const clockState=()=>({generation:0,loading:false,busy:false,ready:false,session:null,server:0,anchor:0,error:'',historyError:'',notice:'',pending:null,items:[],cursor:null,from:'',to:'',timer:null});
  let active=null;

  function init() {
    const view=document.querySelector('#view-employee-social'),auth=global.nexerpAuth;
    if(!view||!auth?.client||!auth.profile?.id||auth.employeeAccess!==true)return;
    if(active?.auth===auth)return;
    active?.dispose?.();
    const root=view.querySelector('#employee-social-root')??view;
    const controller=new AbortController(),authenticatedId=auth.profile.id;
    const s={root,view,auth,service:null,tab:'feed',context:null,rows:{},loading:true,busy:false,error:'',notice:'',revision:0,search:'',department:'',drafts:{},taskRequest:null,month:dateKey(new Date()).slice(0,7),backendReady:false,clock:clockState()};
    active=s;
    const current=()=>active===s&&global.nexerpAuth===auth&&auth.employeeAccess===true&&auth.profile?.id===authenticatedId;
    const can=code=>s.context?.capabilities?.includes(code)===true;
    const actor=()=>s.context?.actor??{};
    const scope=code=>can(code)?s.context?.scopes?.[code]??'own':null;
    const inScope=(code,row)=>{if(!can(code)||!row)return false;const value=scope(code);return value==='organization'||row.id===actor().id||value==='department'&&Boolean(actor().department)&&row.department===actor().department;};
    const visibleTabs=()=>tabs.filter(([key])=>key==='access'||({feed:['social.posts.read','social.posts.write'],tasks:['social.tasks.read','social.tasks.create','social.tasks.update','social.tasks.assign','social.tasks.assign_heads'],directory:['social.directory.read'],calendar:['social.events.read','social.events.write'],attendance:['social.leave.read','social.leave.request','social.leave.approve','social.attendance.read','social.attendance.manage','social.attendance.clock','social.attendance.actual.read'],payroll:['social.payroll.read','social.payroll.prepare','social.payroll.publish']})[key]?.some(can));
    const readable={post:'social.posts.read',task:'social.tasks.read',event:'social.events.read',leave:'social.leave.read',schedule:'social.attendance.read',payroll:'social.payroll.read'};
    const members=()=>Array.isArray(s.context?.members)?s.context.members:[];
    const targets=kind=>Array.isArray(s.context?.targets?.[kind])?s.context.targets[kind]:members();
    const member=id=>members().find(row=>row.id===id)??Object.values(s.context?.targets??{}).filter(Array.isArray).flat().find(row=>row.id===id);
    const name=(id,fallback='')=>member(id)?.name||(id===actor().id?actor().name:fallback)||'Ажилтан';
    const subject=row=>member(row.user_id??row.assignee_id??row.created_by)??{id:row.user_id??row.assignee_id??row.created_by,department:row.subject_department??''};
    const actorRoleName=()=>actor().role_name||actor().role_names?.filter(Boolean).join(', ')||roleLabel(actor().role);
    const roleLabel=code=>s.context?.roles?.find(role=>role.code===code)?.label??code??'Ажилтан';
    const records=kind=>s.rows[kind]??[];
    const privatePayroll=()=>scope('social.payroll.read')==='own'&&!can('social.payroll.prepare')&&!can('social.payroll.publish');
    const enabled=()=>s.backendReady&&!s.loading&&!s.busy&&!s.clock.busy;
    const errorText=error=>['PGRST202','PGRST205','42883','42P01','backend_unavailable'].includes(error?.code)
      ?'Social үйлчилгээний шинэчлэлт хараахан нэвтрээгүй байна. Түр хүлээгээд дахин ачаална уу.'
      :error?.code==='42501'?'Энэ үйлдлийг хийх эрх байхгүй. Эрхээ шинэчлэн шалгана уу.'
        :String(error?.message||'Хүсэлт амжилтгүй. Холболтоо шалгаад дахин оролдоно уу.').slice(0,240);
    const canTarget=(row,task=false)=>task?(row.id===actor().id&&inScope('social.tasks.create',row)||((row.is_department_head||row.role==='department_head')?inScope('social.tasks.assign_heads',row):inScope('social.tasks.assign',row))):inScope('social.attendance.manage',row);
    const selection=(field,label,value='',{optional=false,taskScope=false,attendanceScope=false,excludeSelf=false,locked=false,permissionScope=''}={})=>{
      const source=taskScope?targets('tasks'):attendanceScope?targets('attendance'):permissionScope?.startsWith('social.payroll.')?targets('payroll'):members();
      const list=source.filter(row=>(!excludeSelf||row.id!==actor().id)&&(!taskScope||canTarget(row,true))&&(!attendanceScope||canTarget(row))&&(!permissionScope||inScope(permissionScope,row)&&(permissionScope!=='social.payroll.prepare'||inScope('social.payroll.read',row))));
      return `<label class="es-field"><span>${h(label)}</span>${locked?`<input type="hidden" name="${h(field)}" value="${h(value)}">`:''}<select name="${h(field)}"${optional?'':' required'}${locked?' disabled':''}>${option('',optional?'Сонгохгүй':'Ажилтан сонгох',value)}${list.map(row=>option(row.id,`${row.name}${row.department?' · '+row.department:''}`,value)).join('')}</select></label>`;
    };
    const draft=kind=>s.drafts[kind]??{};
    const form=(kind,title,body,submit='Хадгалах',description='')=>`<section class="es-card es-editor"><div class="es-section-title"><div><h2>${h(draft(kind).id?'Бүртгэл засах':title)}</h2>${description?`<p>${h(description)}</p>`:''}</div></div><form data-es-form="${h(kind)}"><fieldset${enabled()?'':' disabled'}>${draft(kind).id?`<input type="hidden" name="id" value="${h(draft(kind).id)}"><input type="hidden" name="version" value="${h(draft(kind).version)}">`:''}<div class="es-form-grid">${body}</div><div class="es-form-actions">${draft(kind).id?`<button class="btn secondary" type="button" data-es-cancel-edit="${h(kind)}">Болих</button>`:''}<button class="btn primary" type="submit">${s.busy?'Хадгалж байна…':h(draft(kind).id?'Өөрчлөлт хадгалах':submit)}</button></div></fieldset></form></section>`;
    const empty=(title,copy='Шинэ бүртгэл нэмэгдэхэд энд харагдана.')=>`<div class="es-empty"><span aria-hidden="true">○</span><h3>${h(title)}</h3><p>${h(copy)}</p></div>`;
    const panel=(title,content,extra='')=>`<section class="es-card"><div class="es-section-title"><h2>${h(title)}</h2>${extra}</div>${content}</section>`;

    function saveDrafts() {
      root.querySelectorAll('[data-es-form]').forEach(node=>{if(!node.querySelector('fieldset')?.disabled)s.drafts[node.dataset.esForm]=Object.fromEntries(new FormData(node));});
    }
    function clearClock() {clearInterval(s.clock.timer);const generation=s.clock.generation+1;s.clock=clockState();s.clock.generation=generation;}
    function syncClockTimer() {
      clearInterval(s.clock.timer);s.clock.timer=null;
      if(s.tab!=='attendance'||!s.clock.ready)return;
      const tick=()=>{if(!current()){clearClock();if(active===s)root.replaceChildren();return;}const c=s.clock;if(s.tab!=='attendance'){clearInterval(c.timer);return;}const elapsed=Math.max(0,(performance.now()-c.anchor)/1000);const timer=root.querySelector('[data-es-clock-elapsed]');if(timer&&c.session)timer.textContent=duration(Number(c.session.elapsed_seconds)+elapsed);const server=root.querySelector('[data-es-clock-server]');if(server)server.textContent=dateTime(c.server+elapsed*1000);};
      tick();if(s.clock.session)s.clock.timer=setInterval(tick,1000);
    }
    function renderClock() {if(!current()||s.tab!=='attendance')return;const node=root.querySelector('[data-es-actual-attendance]');if(node)node.outerHTML=actualAttendance();syncClockTimer();}
    function render() {
      if(!current())return;
      const tab=tabs.find(row=>row[0]===s.tab);
      root.innerHTML=`<div class="es-portal"><header class="es-hero"><div><p class="es-eyebrow">MOMO · SOCIAL</p><h1>Хамтдаа бүтээе.</h1><p>Мэдээллээ хуваалцаж, ажлаа төлөвлөж, хамт олонтойгоо холбоотой байгаарай.</p></div><div class="es-identity"><span class="es-avatar">${h((actor().name??auth.profile.firstName??'А').slice(0,1))}</span><div><strong>${h(actor().name??auth.profile.firstName??'Ажилтан')}</strong><small>${h(actor().department??'MOMO хамт олон')}${actor().role?' · '+h(actorRoleName()):''}</small></div></div></header><nav class="es-tabs" aria-label="Social хэсгүүд">${(s.context?visibleTabs():[]).map(([key,label])=>`<button type="button" data-es-tab="${key}" class="${key===s.tab?'active':''}" aria-current="${key===s.tab?'page':'false'}">${h(key==='payroll'&&!privatePayroll()?'Цалин':label)}</button>`).join('')}</nav><div class="es-toolbar"><div><p class="es-eyebrow">${h(tab[2])}</p><h2>${h(s.tab==='payroll'&&!privatePayroll()?'Цалин':tab[1])}</h2></div><button class="btn secondary" type="button" data-es-refresh${s.busy||s.loading?' disabled':''}>Шинэчлэх</button></div><div class="es-live" aria-live="polite">${s.error?`<div class="es-alert error" role="alert">${h(s.error)}</div>`:''}${s.notice?`<div class="es-alert" role="status">${h(s.notice)}</div>`:''}${s.loading?'<div class="es-loading" role="status">Social мэдээлэл ачаалж байна…</div>':''}</div><div class="es-body" aria-busy="${s.loading||s.busy}">${content()}</div><footer class="es-footer">Байгууллагын дотоод орон зай · ${h(auth.profile.organizationName??'MOMO ERP')}</footer></div>`;
      syncClockTimer();
    }
    function content() {
      if(!s.context)return panel('Хамт олны орон зай',empty(s.loading?'Мэдээллээ бэлдэж байна':'Үйлчилгээтэй холбогдож чадсангүй','Дахин ачаалахын тулд “Шинэчлэх” товчийг дарна уу.'));
      return ({feed:feed,tasks:tasks,directory:directory,calendar:calendar,attendance:attendance,payroll:payroll,access:access})[s.tab]();
    }
    function feed() {
      const d=draft('post');
      return `<div class="es-feed-layout"><div>${can('social.posts.write')?form('post','Хамт олондоо хуваалцах',input('title','Гарчиг',{value:d.title,required:true,max:200,full:true})+area('body','Мэдээ, зарлал',d.body),'Нийтлэх'):''}${panel('Шинэ нийтлэлүүд',records('post').length?records('post').map(row=>`<article class="es-post"><div class="es-person"><span class="es-avatar">${h(name(row.created_by,row.author_name).slice(0,1))}</span><div><strong>${h(name(row.created_by,row.author_name))}</strong><small>${h(dateTime(row.created_at))}</small></div></div><h3>${h(row.title)}</h3><p class="es-preserve">${h(row.body)}</p></article>`).join(''):empty('Нийтлэл хараахан алга','Байгууллагын мэдээ, зарлал, хамтын амжилтаа энд хуваалцаарай.'))}</div><aside>${panel('Бидний орон зай',`<p class="es-muted">Байгууллагын бүх идэвхтэй ажилтан Social хэсэгт нэвтэрнэ.</p><div class="es-summary"><strong>${members().length}</strong><span>Хамт олон</span></div>${visibleTabs().some(([key])=>key==='directory')?'<button class="btn secondary es-wide" type="button" data-es-tab="directory">Манайхантай танилцах</button>':''}`)}${visibleTabs().some(([key])=>key==='tasks')?panel('Өнөөдрийн төвлөрөл','<p class="es-muted">Томилсон ажлуудаа шалгаж, дараагийн алхмаа төлөвлөөрэй.</p><button class="btn secondary es-wide" type="button" data-es-tab="tasks">Даалгавар руу</button>'):''}</aside></div>`;
    }
    function tasks() {
      const assign=can('social.tasks.assign')||can('social.tasks.assign_heads'),d=draft('task');
      const rows=records('task').filter(row=>!s.search||`${row.title??''} ${row.description??''} ${name(row.assignee_id,row.subject_name)}`.toLocaleLowerCase().includes(s.search.toLocaleLowerCase()));
      const taskStatus=['planned','in_progress','review','done'];
      return `${can('social.tasks.create')?form('task','Даалгавар үүсгэх',input('title','Ажлын нэр',{value:d.title,required:true,max:200,full:true})+area('description','Тайлбар',d.description,4000)+selection('assignee_id','Хариуцах ажилтан',d.assignee_id||actor().id,{taskScope:true})+input('due_date','Дуусах огноо',{type:'date',value:d.due_date,required:true}),'Даалгавар хадгалах'):''}<div class="es-filter"><label class="es-field"><span>Даалгавар хайх</span><input type="search" data-es-search placeholder="Нэр, ажилтнаар хайх" value="${h(s.search)}"></label><span class="es-muted">${rows.length} ажил</span></div><div class="es-board">${taskStatus.map(status=>`<section class="es-column"><h3><span class="es-status-dot es-status-${status}"></span>${h(labels[status])}<b>${rows.filter(row=>(row.status??'planned')===status).length}</b></h3>${rows.filter(row=>(row.status??'planned')===status).map(row=>`<article class="es-task"><h4>${h(row.title)}</h4><p class="es-preserve">${h(row.description)}</p><div class="es-task-meta"><span>${h(name(row.assignee_id,row.subject_name))}</span><time>${h(shortDate(row.due_date))}</time></div>${inScope('social.tasks.update',member(row.assignee_id))?`<form data-es-status-kind="task" data-es-id="${h(row.id)}"><input type="hidden" name="version" value="${h(row.version)}"><label class="es-field"><span>Ажлын төлөв</span><select name="status"${enabled()?'':' disabled'}>${taskStatus.map(value=>option(value,labels[value],row.status)).join('')}</select></label><button class="es-small-button" type="submit"${enabled()?'':' disabled'}>Төлөв шинэчлэх</button></form>`:''}</article>`).join('')||'<p class="es-column-empty">Ажил алга</p>'}</section>`).join('')}</div>`;
    }
    function directory() {
      const departments=[...new Set(members().map(row=>row.department).filter(Boolean))].sort();
      const list=members().filter(row=>(!s.department||row.department===s.department)&&(!s.search||`${row.name} ${row.department??''} ${row.position??''}`.toLocaleLowerCase().includes(s.search.toLocaleLowerCase())));
      return `<div class="es-filter"><label class="es-field"><span>Хамт олноос хайх</span><input type="search" data-es-search value="${h(s.search)}" placeholder="Нэр, албан тушаал"></label><label class="es-field"><span>Хэлтэс</span><select data-es-department>${option('','Бүх хэлтэс',s.department)}${departments.map(dep=>option(dep,dep,s.department)).join('')}</select></label><span class="es-muted">${list.length} ажилтан</span></div><div class="es-member-grid">${list.map(row=>`<article class="es-card es-member"><span class="es-avatar">${h(row.name?.slice(0,1)??'А')}</span><h3>${h(row.name)}</h3><p>${h(row.position||'Ажилтан')}</p><span class="es-badge">${h(row.department||'Хэлтэс тохируулаагүй')}</span><small>${h(roleLabel(row.role))}</small></article>`).join('')||empty('Ажилтан олдсонгүй','Хайлтын утга эсвэл хэлтсийн шүүлтүүрээ өөрчилнө үү.')}</div>`;
    }
    function calendar() {
      const d=draft('event'),rows=records('event'),[year,month]=s.month.split('-').map(Number);
      const first=new Date(Date.UTC(year,month-1,1)),offset=(first.getUTCDay()+6)%7,total=new Date(Date.UTC(year,month,0)).getUTCDate(),today=dateKey(new Date());
      const currentEvents=rows.filter(row=>dateKey(row.starts_at).startsWith(s.month)).sort((a,b)=>String(a.starts_at).localeCompare(String(b.starts_at)));
      const dayRows=day=>currentEvents.filter(row=>dateKey(row.starts_at)===`${s.month}-${String(day).padStart(2,'0')}`);
      return `${can('social.events.write')?form('event','Уулзалт, арга хэмжээ нэмэх',input('title','Нэр',{value:d.title,required:true,max:200,full:true})+input('starts_at','Эхлэх цаг · Улаанбаатар',{type:'datetime-local',value:d.starts_at,required:true})+input('ends_at','Дуусах цаг · Улаанбаатар',{type:'datetime-local',value:d.ends_at,required:true})+input('location','Байршил / холбоос',{value:d.location,max:300,full:true})+area('description','Тайлбар',d.description,4000),'Календарьт нэмэх'):''}<section class="es-card"><div class="es-month-heading"><button type="button" class="btn secondary" data-es-month="-1" aria-label="Өмнөх сар">←</button><h3>${year} оны ${month}-р сар</h3><button type="button" class="btn secondary" data-es-month="1" aria-label="Дараагийн сар">→</button></div><div class="es-calendar" role="grid" aria-label="Сарын календарь">${['Да','Мя','Лх','Пү','Ба','Бя','Ня'].map(day=>`<div class="es-weekday" role="columnheader">${day}</div>`).join('')}${Array.from({length:offset},()=>'<div class="es-calendar-blank" aria-hidden="true"></div>').join('')}${Array.from({length:total},(_,i)=>{const day=i+1,key=`${s.month}-${String(day).padStart(2,'0')}`;return `<div class="es-calendar-day${key===today?' today':''}" role="gridcell"><b>${day}</b>${dayRows(day).slice(0,3).map(row=>`<span title="${h(row.title)}">${h(row.title)}</span>`).join('')}${dayRows(day).length>3?`<small>+${dayRows(day).length-3}</small>`:''}</div>`;}).join('')}</div></section>${panel('Энэ сарын хуваарь',currentEvents.map(row=>`<article class="es-agenda"><span class="es-agenda-date">${h(shortDate(row.starts_at))}</span><div><h3>${h(row.title)}</h3><p>${h(dateTime(row.starts_at))} — ${h(dateTime(row.ends_at))}</p>${row.location?`<p>${h(row.location)}</p>`:''}${row.description?`<p class="es-preserve">${h(row.description)}</p>`:''}</div></article>`).join('')||empty('Энэ сард арга хэмжээ алга'))}`;
    }
    function actualAttendance() {
      if(!can('social.attendance.clock')&&!can('social.attendance.actual.read'))return '';
      const c=s.clock,read=can('social.attendance.actual.read'),broad=scope('social.attendance.actual.read')!=='own';
      const disabled=!enabled()||c.busy||c.loading||!c.ready;
      const title=({own:'Миний бүртгэл',department:'Хэлтсийн ирцийн бүртгэл',organization:'Байгууллагын ирцийн бүртгэл'})[scope('social.attendance.actual.read')]??'Миний бүртгэл';
      return `<section class="es-card es-clock" data-es-actual-attendance aria-busy="${s.loading||c.loading||c.busy}"><div class="es-section-title"><div><h2>Ирсэн, явсан цаг</h2><p>Серверийн цагаар бүртгэнэ · Улаанбаатар (UTC+8)</p></div><button type="button" class="btn secondary" data-es-clock-refresh${c.busy||c.loading||s.loading?' disabled':''}>Дахин шалгах</button></div><div class="es-clock-feedback" aria-live="polite">${c.error?`<div class="es-alert error" role="alert">${h(c.error)}</div>`:''}${c.notice?`<div class="es-alert" role="status">${h(c.notice)}</div>`:''}${c.loading?'<p class="es-muted" role="status">Ирцийн бүртгэл шалгаж байна…</p>':''}${c.pending?'<p class="es-muted">Өмнөх хүсэлтийн хариу баталгаажаагүй байна. Дахин оролдоход ижил хүсэлтийг шалгана.</p>':''}</div><div class="es-clock-summary"><div><span class="es-badge ${c.session?'es-status-in_progress':''}" data-es-clock-status>${c.ready?(c.session?'Ирсэн · ажиллаж байна':'Явсан · нээлттэй бүртгэлгүй'):'Бүртгэл баталгаажаагүй'}</span>${c.session?`<p>Ирсэн: <time datetime="${h(c.session.started_at)}">${h(dateTime(c.session.started_at))}</time></p><strong class="es-clock-duration" data-es-clock-elapsed aria-label="Эхэлснээс хойш өнгөрсөн хугацаа" aria-live="off">${h(duration(c.session.elapsed_seconds))}</strong>`:''}${c.ready?`<p class="es-clock-server">Сервер: <time data-es-clock-server>${h(dateTime(c.server))}</time></p>`:''}</div>${can('social.attendance.clock')?`<button type="button" class="btn primary es-clock-action" data-es-clock-action${disabled?' disabled':''}>${c.busy?'Бүртгэж байна…':c.pending?'Хүсэлтийг дахин шалгах':c.session?'Явснаа бүртгэх':'Ирснээ бүртгэх'}</button>`:''}</div>${read?`<div class="es-clock-history"><h3>${h(title)}</h3><p class="es-muted">Ирсэн өдрийн Улаанбаатарын огноогоор шүүнэ. Нэг удаад 31 хүртэл өдөр. Хугацаа нь цалин, илүү цагийн тооцоо агуулахгүй.</p><form data-es-clock-range><div class="es-clock-filter">${input('from_date','Эхлэх өдөр',{type:'date',value:c.from,required:true})}${input('to_date','Дуусах өдөр',{type:'date',value:c.to,required:true})}<button type="submit" class="btn secondary"${c.loading||c.busy||!c.from?' disabled':''}>Харах</button></div></form>${c.historyError?`<div class="es-alert error" role="alert">${h(c.historyError)}</div>`:''}<div class="es-clock-history-rows">${c.items.length?c.items.map(row=>`<article class="es-clock-row"><div><strong>${h(shortDate(dateKey(row.started_at)))}</strong>${broad?`<span>${h(row.subject_name||name(row.user_id))}${row.subject_department?' · '+h(row.subject_department):''}</span>`:''}</div><dl><div><dt>Ирсэн</dt><dd><time datetime="${h(row.started_at)}">${h(dateTime(row.started_at))}</time></dd></div><div><dt>Явсан</dt><dd>${row.ended_at?`<time datetime="${h(row.ended_at)}">${h(dateTime(row.ended_at))}</time>`:'Бүртгээгүй'}</dd></div><div><dt>Хугацаа</dt><dd>${h(duration(row.elapsed_seconds))}${row.status==='open'?' · Үргэлжилж буй':''}</dd></div></dl></article>`).join(''):empty('Энэ хугацаанд ирцийн бүртгэл алга','Ирсэн, явсан цагаа бүртгэсний дараа энд харагдана.')}</div>${c.cursor?`<button type="button" class="btn secondary es-wide" data-es-clock-more${c.loading||c.busy?' disabled':''}>Дараагийн 25 бүртгэл</button>`:''}</div>`:''}</section>`;
    }
    const clockMissing=error=>['PGRST202','PGRST205','42883','42P01','backend_unavailable'].includes(error?.code);
    const clockError=error=>clockMissing(error)?'Ирсэн, явсан цагийн үйлчилгээ хараахан нэвтрээгүй байна. Хуваарь болон чөлөөний хүсэлтээ үргэлжлүүлэн ашиглаж болно.':errorText(error);
    const clockAllowed=()=>can('social.attendance.clock')||can('social.attendance.actual.read');
    const validRange=(from,to)=>{if(!/^\d{4}-\d{2}-\d{2}$/u.test(from)||!/^\d{4}-\d{2}-\d{2}$/u.test(to))return false;const days=(Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000;return Number.isFinite(days)&&days>=0&&days<31;};
    async function loadClock({append=false,historyOnly=false}={}) {
      if(!current()||s.tab!=='attendance'||!clockAllowed()||!s.service||s.loading)return;
      const c=s.clock,generation=++c.generation,revision=s.revision;
      const fresh=()=>current()&&s.clock===c&&generation===c.generation&&revision===s.revision&&s.tab==='attendance'&&clockAllowed();
      c.loading=true;c.error='';c.historyError='';if(!historyOnly)c.ready=false;renderClock();
      try {
        if(!historyOnly){if(typeof s.service.attendanceState!=='function')throw Object.assign(new Error('Attendance unavailable'),{code:'backend_unavailable'});const value=await s.service.attendanceState();if(!fresh())return;c.session=value.current_session??null;c.server=Date.parse(value.server_now);if(!Number.isFinite(c.server))throw new Error('Серверийн цаг уншигдсангүй.');c.anchor=performance.now();c.ready=true;if(!c.from){c.to=dateKey(value.server_now);c.from=moveDate(c.to,-6);}}
        if(can('social.attendance.actual.read')){
          if(!validRange(c.from,c.to)){c.historyError='Эхлэх, дуусах өдрийг 31 хүртэл өдрийн хүрээнд сонгоно уу.';return;}
          try{const value=await s.service.attendanceHistory({from_date:c.from,to_date:c.to,cursor:append?c.cursor:null,page_size:25});if(!fresh())return;c.items=append?[...c.items,...value.items]:value.items;c.cursor=value.next_cursor??null;}
          catch(error){if(!fresh())return;c.items=[];c.cursor=null;c.historyError=clockError(error);if(error?.code==='42501'){c.ready=false;c.session=null;c.pending=null;}}
        }else{c.items=[];c.cursor=null;}
      }catch(error){if(!fresh())return;c.ready=false;c.session=null;c.items=[];c.cursor=null;c.error=clockError(error);if(error?.code==='42501')c.pending=null;}
      finally{if(fresh()){c.loading=false;renderClock();}}
    }
    async function clockAction() {
      const c=s.clock;if(!current()||!enabled()||!can('social.attendance.clock')||!c.ready||c.busy||c.loading)return;
      saveDrafts();const pending=c.pending??{action:c.session?'out':'in',session_id:c.session?.id??null,request_id:global.crypto.randomUUID()};c.pending=pending;c.busy=true;c.error='';c.notice='';render();
      try{const value=await (pending.action==='in'?s.service.clockIn({request_id:pending.request_id}):s.service.clockOut({session_id:pending.session_id,request_id:pending.request_id}));if(!current()||s.clock!==c)return;c.pending=null;c.notice=['started','already_open'].includes(value.outcome)?'Ирсэн цаг бүртгэгдлээ.':'Явсан цаг бүртгэгдлээ.';}
      catch(error){if(!current()||s.clock!==c)return;c.error=clockError(error);if(error?.code==='42501'||error?.code==='22023'||clockMissing(error))c.pending=null;}
      finally{if(current()&&s.clock===c){c.busy=false;c.ready=false;const notice=c.notice,error=c.error;await load();if(current()&&s.clock===c){c.notice=notice;c.error=error;renderClock();}}}
    }
    function attendance() {
      const d=draft('leave'),plan=draft('schedule'),manager=can('social.attendance.manage'),approve=can('social.leave.approve');
      const leaves=records('leave').filter(row=>inScope('social.leave.read',subject(row)));
      return `${actualAttendance()}<div class="es-two-column">${can('social.leave.request')?form('leave','Чөлөөний хүсэлт',input('starts_on','Эхлэх огноо',{type:'date',value:d.starts_on,required:true})+input('ends_on','Дуусах огноо',{type:'date',value:d.ends_on,required:true})+area('reason','Шалтгаан',d.reason,2000),'Хүсэлт илгээх','Таны хүсэлт хариуцсан удирдлагад харагдана.'):''}${manager?form('schedule','Ажлын хуваарь',selection('user_id','Ажилтан',plan.user_id,{attendanceScope:true,locked:Boolean(plan.id)})+input('work_date','Ажлын өдөр',{type:'date',value:plan.work_date,required:true})+input('starts_at','Эхлэх цаг · Улаанбаатар',{type:'datetime-local',value:localInput(plan.starts_at),required:true})+input('ends_at','Дуусах цаг · Улаанбаатар',{type:'datetime-local',value:localInput(plan.ends_at),required:true})+input('note','Тэмдэглэл',{value:plan.note,max:1000,full:true}),'Хуваарь хадгалах'):panel('Миний ажлын хуваарь','<p class="es-muted">Удирдлагын оруулсан ажлын хуваарь доорх жагсаалтад харагдана.</p>')}</div>${panel('Чөлөөний хүсэлтүүд',leaves.length?`<div class="es-record-list">${leaves.map(row=>`<article class="es-record"><div><h3>${h(name(row.user_id??row.created_by,row.subject_name??row.author_name))}</h3><p>${h(shortDate(row.starts_on))} — ${h(shortDate(row.ends_on))}</p><p class="es-preserve">${h(row.reason)}</p></div><div class="es-record-actions">${badge(row.status??'pending')}${can('social.leave.request')&&row.user_id===actor().id&&row.status==='pending'?`<form data-es-status-kind="leave" data-es-id="${h(row.id)}"><input type="hidden" name="version" value="${h(row.version)}"><button class="btn secondary" name="status" value="cancelled" type="submit"${enabled()?'':' disabled'}>Хүсэлт цуцлах</button></form>`:''}${inScope('social.leave.approve',member(row.user_id))&&row.user_id!==actor().id&&row.status==='pending'?`<form data-es-status-kind="leave" data-es-id="${h(row.id)}"><input type="hidden" name="version" value="${h(row.version)}"><button class="btn secondary" name="status" value="approved" type="submit"${enabled()?'':' disabled'}>Зөвшөөрөх</button><button class="btn secondary" name="status" value="rejected" type="submit"${enabled()?'':' disabled'}>Татгалзах</button></form>`:''}</div></article>`).join('')}</div>`:empty('Чөлөөний хүсэлт алга'))}${panel('Ажлын хуваарь',records('schedule').length?`<div class="es-record-list">${records('schedule').map(row=>`<article class="es-record"><div><h3>${h(name(row.user_id,row.subject_name))}</h3><p>${h(shortDate(row.work_date))}</p><p>${h(dateTime(row.starts_at))} — ${h(dateTime(row.ends_at))}</p>${row.note?`<p class="es-preserve">${h(row.note)}</p>`:''}</div>${manager&&canTarget(member(row.user_id)??{})?`<button type="button" class="btn secondary" data-es-edit-kind="schedule" data-es-id="${h(row.id)}"${enabled()?'':' disabled'}>Засах</button>`:''}</article>`).join('')}</div>`:empty('Хуваарь хараахан ороогүй'))}`;
    }
    function payroll() {
      const prepare=can('social.payroll.prepare'),publish=can('social.payroll.publish'),d=draft('payroll');
      const list=records('payroll').filter(row=>inScope('social.payroll.read',subject(row))&&(scope('social.payroll.read')!=='own'||row.status==='published'||inScope('social.payroll.prepare',member(row.user_id))||inScope('social.payroll.publish',member(row.user_id))));
      const net=Number(d.base_amount||0)+Number(d.additions||0)-Number(d.deductions||0);
      return `${prepare?form('payroll','Цалингийн хуудас бэлтгэх',selection('user_id','Ажилтан',d.user_id,{locked:Boolean(d.id),permissionScope:'social.payroll.prepare'})+input('period','Цалингийн сар',{type:'month',value:d.period||dateKey(new Date()).slice(0,7),required:true})+input('base_amount','Үндсэн дүн',{type:'number',value:d.base_amount??'',required:true,min:0,step:'0.01'})+input('additions','Нэмэгдэл',{type:'number',value:d.additions??'0',required:true,min:0,step:'0.01'})+input('deductions','Суутгал',{type:'number',value:d.deductions??'0',required:true,min:0,step:'0.01'})+`<div class="es-payroll-preview"><span>Олгох дүн</span><strong data-es-net>${h(money(net))}</strong></div>`,'Ноорог хадгалах','Үндсэн дүн + нэмэгдэл − суутгал. Бодит баталсан дүнгээ оруулна уу.'):''}<div class="es-alert">Цалингийн хуудас зөвхөн тухайн ажилтан болон цалингийн эрхтэй хариуцагчид харагдана.</div>${panel(!privatePayroll()?'Цалингийн хуудсууд':'Миний нийтлэгдсэн цалин',list.length?`<div class="es-payroll-grid">${list.map(row=>`<article class="es-payslip"><div class="es-section-title"><div><h3>${h(name(row.user_id,row.subject_name))}</h3><p>${h(row.period)}</p></div>${badge(row.status??'draft')}</div><dl><div><dt>Үндсэн дүн</dt><dd>${h(money(row.base_amount))}</dd></div><div><dt>Нэмэгдэл</dt><dd>${h(money(row.additions))}</dd></div><div><dt>Суутгал</dt><dd>${h(money(row.deductions))}</dd></div><div class="es-payroll-total"><dt>Олгох дүн</dt><dd>${h(money(row.net_amount??Number(row.base_amount||0)+Number(row.additions||0)-Number(row.deductions||0)))}</dd></div></dl>${inScope('social.payroll.prepare',member(row.user_id))&&row.status==='draft'?`<button type="button" class="btn secondary es-wide" data-es-edit-kind="payroll" data-es-id="${h(row.id)}"${enabled()?'':' disabled'}>Ноорог засах</button>`:''}${inScope('social.payroll.publish',member(row.user_id))&&row.status!=='published'?`<form data-es-status-kind="payroll" data-es-id="${h(row.id)}"><input type="hidden" name="version" value="${h(row.version)}"><button class="btn primary es-wide" type="submit" name="status" value="published"${enabled()?'':' disabled'}>Ажилтанд хүргэх</button><small>Зөвхөн ажилтны хувийн цалингийн хэсэгт хүргэнэ.</small></form>`:''}</article>`).join('')}</div>`:empty('Цалингийн хуудас алга','Цалин нийтлэгдэхэд ажилтан өөрийн хуудсаа эндээс харна.'))}`;
    }
    function access() {
      const scopeLabels={own:'Өөрийн',department:'Өөрийн хэлтэс',organization:'Байгууллага дотор'},permissionLabels={'social.posts.read':'Нийтлэл харах','social.posts.write':'Нийтлэл нэмэх, засах','social.tasks.read':'Даалгавар харах','social.tasks.create':'Даалгавар үүсгэх','social.tasks.update':'Даалгавар засах','social.tasks.assign':'Даалгавар хуваарилах','social.tasks.assign_heads':'Албаны даргад даалгавар оноох','social.directory.read':'Манайхан','social.events.read':'Календарь харах','social.events.write':'Арга хэмжээ нэмэх','social.leave.read':'Чөлөөний хүсэлт харах','social.leave.request':'Чөлөө хүсэх','social.leave.approve':'Чөлөө батлах','social.attendance.read':'Хуваарь харах','social.attendance.manage':'Хуваарь удирдах','social.attendance.clock':'Ирсэн, явснаа бүртгэх','social.attendance.actual.read':'Ирсэн, явсан цаг харах','social.payroll.read':'Цалингийн хуудас харах','social.payroll.prepare':'Цалин бэлтгэх','social.payroll.publish':'Цалинг ажилтанд хүргэх','social.technical.manage':'Техникийн удирдлага'};
      return panel('Миний хандах эрх','<div class="es-access-identity"><span class="es-avatar">'+h(actor().name?.slice(0,1)??'А')+'</span><div><h3>'+h(actor().name)+'</h3><p>'+h(actorRoleName())+(actor().department?' · '+h(actor().department):'')+'</p></div></div><p class="es-muted">Ажил үүрэг, модулийн зөвшөөрөл болон мэдээллийн хүрээг Тохиргоо → Ажилтан ба хандах эрх хэсгээс нэг дор удирдана.</p>'+(auth.settingsOwner===true&&auth.can?.('settings.manage')&&auth.can?.('users.manage')?'<a class="btn primary" href="#settings">Тохиргоо руу очих</a>':''))+panel('Миний Social зөвшөөрлүүд','<div class="es-scopes">'+(s.context?.capabilities??[]).map(code=>'<div><strong>'+h(permissionLabels[code]??code)+'</strong><span>'+h(scopeLabels[scope(code)]??'Өөрийн')+'</span></div>').join('')+'</div>');
    }

    async function load({context=false}={}) {
      const revision=++s.revision;let tab=s.tab;
      s.clock.generation++;s.clock.loading=false;clearInterval(s.clock.timer);
      s.loading=true;s.backendReady=false;s.error='';s.notice='';render();
      try {
        if(!s.service){if(!global.MomoEmployeeSocialService)throw Object.assign(new Error('Social үйлчилгээ ачаалагдсангүй. Дахин ачаална уу.'),{code:'backend_unavailable'});s.service=new global.MomoEmployeeSocialService(auth);}
        {const value=await s.service.context();if(!current()||revision!==s.revision)return;if(!value?.actor?.id||!Array.isArray(value.capabilities)||!Array.isArray(value.members)||!Array.isArray(value.roles))throw new Error('Social мэдээллийн бүтэц буруу байна. Дахин ачаална уу.');
          const previous=s.context;if(previous&&(previous.actor.role!==value.actor.role||previous.actor.department!==value.actor.department||JSON.stringify([...previous.capabilities].sort())!==JSON.stringify([...value.capabilities].sort())||JSON.stringify(previous.scopes??{})!==JSON.stringify(value.scopes??{}))){clearClock();s.rows={};for(const kind of ['payroll','schedule','access','task'])delete s.drafts[kind];}
          s.context=value;if(!visibleTabs().some(([key])=>key===s.tab))s.tab=visibleTabs()[0]?.[0]??'access';tab=s.tab;}
        const data=await Promise.all(kinds[tab].filter(kind=>can(readable[kind])).map(async kind=>{const rows=await s.service.list(kind);if(!Array.isArray(rows))throw new Error('Бүртгэлийн мэдээлэл уншигдсангүй.');return [kind,rows];}));
        if(!current()||revision!==s.revision||s.tab!==tab)return;
        for(const [kind,rows]of data)s.rows[kind]=rows;
        s.backendReady=true;
      }catch(error){if(!current()||revision!==s.revision)return;clearClock();s.error=errorText(error);s.backendReady=false;s.context=null;s.rows={};if(error?.code==='42501')s.drafts={};else for(const kind of ['payroll','schedule','access','task'])delete s.drafts[kind];}
      finally{if(current()&&revision===s.revision){s.loading=false;render();if(s.backendReady&&s.tab==='attendance')await loadClock();}}
    }
    async function saveRecord(kind,payload) {
      if(kind!=='task')return s.service.save(kind,payload);
      const fingerprint=JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([a],[b])=>a.localeCompare(b))));
      if(!s.taskRequest||s.taskRequest.fingerprint!==fingerprint)s.taskRequest={fingerprint,id:global.crypto.randomUUID()};
      const pending=s.taskRequest,value=await s.service.save('task',payload,{requestId:pending.id});
      if(current()&&s.taskRequest===pending)s.taskRequest=null;return value;
    }
    async function write(action,success,{clearKind=''}={}) {
      if(!current()||!enabled())return;
      saveDrafts();s.busy=true;s.error='';s.notice='';render();
      try{await action();if(!current())return;if(clearKind)delete s.drafts[clearKind];await load({context:true});if(!current())return;if(!s.error)s.notice=success;}
      catch(error){if(!current())return;s.error=errorText(error);}
      finally{if(current()){s.busy=false;render();}}
    }
    root.addEventListener('click',event=>{
      if(event.target.closest('[data-es-clock-action]')){clockAction();return;}
      if(event.target.closest('[data-es-clock-refresh]')){if(!s.clock.busy&&!s.clock.loading){saveDrafts();load();}return;}
      if(event.target.closest('[data-es-clock-more]')){if(!s.clock.busy&&!s.clock.loading&&s.clock.cursor)loadClock({append:true,historyOnly:true});return;}
      const cancel=event.target.closest('[data-es-cancel-edit]');if(cancel){saveDrafts();delete s.drafts[cancel.dataset.esCancelEdit];render();return;}
      const edit=event.target.closest('[data-es-edit-kind]');if(edit){if(!enabled())return;const kind=edit.dataset.esEditKind,row=records(kind).find(item=>item.id===edit.dataset.esId);if(!row)return;saveDrafts();s.drafts[kind]={};for(const field of kind==='payroll'?['id','version','user_id','period','base_amount','additions','deductions']:['id','version','user_id','work_date','starts_at','ends_at','note'])s.drafts[kind][field]=row[field]??'';render();root.querySelector(`[data-es-form="${kind}"]`)?.scrollIntoView({behavior:'smooth',block:'start'});root.querySelector(`[data-es-form="${kind}"] select`)?.focus();return;}
      const tab=event.target.closest('[data-es-tab]');if(tab){if(s.busy||s.clock.busy||s.tab===tab.dataset.esTab)return;saveDrafts();s.tab=tab.dataset.esTab;s.search='';s.department='';s.error='';s.notice='';load();return;}
      if(event.target.closest('[data-es-refresh]')){if(s.clock.busy)return;saveDrafts();load({context:true});return;}
      const month=event.target.closest('[data-es-month]');if(month){const [year,number]=s.month.split('-').map(Number);const value=new Date(Date.UTC(year,number-1+Number(month.dataset.esMonth),1));s.month=value.toISOString().slice(0,7);saveDrafts();render();}
    },{signal:controller.signal});
    root.addEventListener('input',event=>{
      if(event.target.matches('[data-es-search]')){const start=event.target.selectionStart;s.search=event.target.value;saveDrafts();render();const field=root.querySelector('[data-es-search]');field?.focus();try{field?.setSelectionRange(start,start);}catch{}return;}
      if(event.target.closest('[data-es-form="payroll"]')){const node=event.target.closest('form');const values=Object.fromEntries(new FormData(node));s.drafts.payroll=values;const net=Number(values.base_amount||0)+Number(values.additions||0)-Number(values.deductions||0);const target=node.querySelector('[data-es-net]');if(target)target.textContent=money(net);}
    },{signal:controller.signal});
    root.addEventListener('change',event=>{if(event.target.matches('[data-es-department]')){s.department=event.target.value;saveDrafts();render();}},{signal:controller.signal});
    root.addEventListener('submit',event=>{
      if(event.target.matches('[data-es-clock-range]')){event.preventDefault();const c=s.clock;if(c.busy||c.loading)return;const values=Object.fromEntries(new FormData(event.target));c.from=values.from_date;c.to=values.to_date;c.items=[];c.cursor=null;c.historyError='';if(!validRange(c.from,c.to)){c.historyError='Эхлэх, дуусах өдрийг 31 хүртэл өдрийн хүрээнд сонгоно уу.';renderClock();return;}loadClock({historyOnly:true});return;}
      const formNode=event.target;if(!formNode.matches('[data-es-form],[data-es-status-kind]'))return;event.preventDefault();if(!enabled())return;
      const values=Object.fromEntries(new FormData(formNode));
      if(event.submitter?.name)values[event.submitter.name]=event.submitter.value;
      const kind=formNode.dataset.esForm??formNode.dataset.esStatusKind;
      if(formNode.dataset.esStatusKind){const row=records(kind).find(item=>item.id===formNode.dataset.esId);if(!row)return;write(()=>saveRecord(kind,{id:row.id,status:values.status,version:Number(values.version)}),'Төлөв шинэчлэгдлээ.');return;}
      if(kind==='access')return;
      const payload={...values};
      if(payload.version)payload.version=Number(payload.version);
      if(kind==='task')payload.status='planned';
      if(kind==='leave')payload.status='pending';
      if(kind==='payroll'){payload.status='draft';for(const key of ['base_amount','additions','deductions'])payload[key]=Number(payload[key]||0);}
      if(['event','schedule'].includes(kind)){try{for(const key of ['starts_at','ends_at'])if(payload[key])payload[key]=new Date(payload[key]+(payload[key].length===16?':00':'')+'+08:00').toISOString();}catch{s.error='Огноо болон цагийг зөв оруулна уу.';saveDrafts();render();return;}}
      write(()=>saveRecord(kind,payload),kind==='post'?'Нийтлэл нэмэгдлээ.':kind==='leave'?'Чөлөөний хүсэлт илгээгдлээ.':'Бүртгэл хадгалагдлаа.',{clearKind:kind});
    },{signal:controller.signal});
    s.dispose=()=>{controller.abort();clearClock();s.revision++;s.rows={};s.context=null;s.drafts={};s.taskRequest=null;root.replaceChildren();};
    load({context:true});
  }
  global.MomoEmployeeSocialUI={init,dispose(){active?.dispose?.();active=null;}};
  global.addEventListener('momo:core-ready',init);
})(window);
