/* One local management-meeting PowerPoint, styled from the supplied 12.14 reference. */
(function(global){
  'use strict';
  const TYPES=Object.freeze({marketing:'Маркетингийн алба',online_sales:'Цахим борлуулалтын алба',retail:'Шууд борлуулалтын алба',finance:'Санхүүгийн алба',purchasing:'Бүтээгдэхүүн, захиалга'});
  const STYLE=Object.freeze({width:10,height:5.625,background:'ECE7D7',ink:'191919',blue:'0164C1',red:'DA0233',yellow:'EEB003',muted:'64645C',rule:'B5B0A2',coverFont:'Unbounded ExtraBold',dividerFont:'Unbounded ExtraLight',bodyFont:'Comfortaa'});
  const STATUS={planned:'Төлөвлөсөн',review:'Хянагдаж байгаа',in_progress:'Хийгдэж буй',done:'Дууссан',blocked:'Саадтай'};
  const PARTS={summary:'Товч дүгнэлт',completed:'Төлөвлөсөн ажлын гүйцэтгэл',issues:'Асуудал, шийдвэрлэх арга хэмжээ',next_plan:'Дараагийн хугацааны төлөвлөгөө'};
  const array=v=>Array.isArray(v)?v:[];
  const text=v=>typeof v==='string'?v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu,''):typeof v==='number'||typeof v==='boolean'?String(v):'';
  const number=v=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&/^\s*-?(?:\d+(?:\.\d*)?|\.\d+)\s*$/u.test(v)&&Number.isFinite(Number(v))?Number(v):null;
  const fmt=v=>number(v)===null?'—':new Intl.NumberFormat('mn-MN',{maximumFractionDigits:2}).format(number(v));
  const chunks=(rows,size)=>Array.from({length:Math.ceil(rows.length/size)},(_,i)=>rows.slice(i*size,(i+1)*size));
  const key=m=>JSON.stringify([text(m?.key),text(m?.unit)]);
  const impactColor=m=>m.change?.impact==='positive'?'197B5B':m.change?.impact==='negative'?'C2343D':STYLE.muted;
  const impactLabel=m=>({positive:'Сайжирсан',negative:'Муудсан',neutral:'Өөрчлөлтгүй',unknown:'Үнэлэх суурь алга'}[m.change?.impact]||'Үнэлэх суурь алга');
  function metric(raw){
    const actual=raw?.available===false?null:number(raw?.actual),previous=number(raw?.previous),unit=text(raw?.unit);
    const known=actual!==null&&previous!==null,delta=known?actual-previous:null,percent=known&&previous!==0?(actual-previous)/Math.abs(previous)*100:null,change=global.MomoReportModel?.comparison?global.MomoReportModel.comparison(actual,previous,unit,raw):{delta,deltaUnit:unit==='%'?'пункт':unit,percent,impact:known&&delta===0?'neutral':'unknown'};
    return {label:text(raw?.label||raw?.key)||'Үзүүлэлт',scope:text(raw?.scope),unit,actual,previous,change,reason:text(raw?.reason||raw?.source),partial:raw?.partial===true||raw?.available===false};
  }
  function erpMetrics(automatic){
    const prior=new Map(array(automatic?.previous?.metrics).map(row=>[key(row),row]));
    return array(automatic?.current?.metrics).filter(row=>!['target_progress','target_achievement','achievement'].includes(row?.key)).map(row=>metric({...row,previous:prior.get(key(row))?.available===false?null:prior.get(key(row))?.actual}));
  }
  function textPages(value,width=80,maxLines=10){
    const lines=[];
    for(const paragraph of (text(value)||'Бөглөгдөөгүй').split(/\r?\n/u)){
      if(!paragraph){lines.push('');continue;}
      let rest=paragraph;
      while(rest.length>width){const space=rest.lastIndexOf(' ',width),at=space>width/2?space:width;lines.push(rest.slice(0,at));rest=rest.slice(at).trimStart();}
      lines.push(rest);
    }
    return chunks(lines,maxLines).map(page=>page.join('\n'));
  }
  function authState(){
    const auth=global.nexerpAuth,actor=auth?.profile?.id,organization=auth?.profile?.organizationId??auth?.profile?.organization_id;
    if(!auth||!actor||!organization||auth.can?.('periodic_reports.view')!==true)throw Error('Удирдлагын тайлан татах эрх байхгүй.');
    return {auth,actor,organization};
  }
  function current(state,workPlan=null){
    if(global.nexerpAuth!==state.auth||state.auth.profile?.id!==state.actor||(state.auth.profile?.organizationId??state.auth.profile?.organization_id)!==state.organization||state.auth.can?.('periodic_reports.view')!==true)throw Error('Нэвтрэх эрх шинэчлэгдсэн тул таталтыг зогсоолоо.');
    if(workPlan&&state.auth.can?.('social.tasks.read')!==true)throw Error('Ажлын төлөвлөгөө харах эрх өөрчлөгдсөн тул таталтыг зогсоолоо.');
  }
  function normalizeWorkPlan(value,input,state){
    if(value==null)return null;
    const M=global.MomoReportModel,week=M.period('weekly',input.from),uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
    if(state.auth.can?.('social.tasks.read')!==true)throw Error('Ажлын төлөвлөгөө харах эрх байхгүй.');
    if(value.source!=='momo_employee_tasks'||value.actor_id!==state.actor||value.organization_id!==state.organization||input.kind!=='weekly'||week.period_start!==input.from||week.period_end!==input.to||value.week_start!==input.from||value.week_end!==input.to||typeof value.scope_label!=='string')throw Error('Ажлын төлөвлөгөөний эрхийн хүрээ, хугацаа таарахгүй байна.');
    const result={scope_label:text(value.scope_label),week_start:value.week_start,week_end:value.week_end};
    for(const key of ['previous','current','next']){
      const rows=value[key],summary=value[key==='current'?'summary':key+'_summary'];
      if(!Array.isArray(rows)||rows.length>200||!summary||!Number.isSafeInteger(summary.total)||summary.total<rows.length||typeof summary.truncated!=='boolean')throw Error('Ажлын төлөвлөгөөний бүтэц буруу байна.');
      const stats={total:summary.total,truncated:summary.truncated};
      for(const field of ['done','in_progress','overdue','known_progress','completed_in_period','unknown_completion_date']){if(!Number.isSafeInteger(summary[field])||summary[field]<0||summary[field]>summary.total)throw Error('Ажлын гүйцэтгэлийн тоо буруу байна.');stats[field]=summary[field];}
      if(summary.average_progress!==null&&(typeof summary.average_progress!=='number'||!Number.isFinite(summary.average_progress)||summary.average_progress<0||summary.average_progress>100))throw Error('Ажлын гүйцэтгэлийн хувь буруу байна.');stats.average_progress=summary.average_progress;
      result[key]=rows.map(row=>{
        if(!uuid.test(row?.id??'')||typeof row.title!=='string'||row.title.length>200||typeof row.assignee_label!=='string'||typeof row.department!=='string'||!['planned','in_progress','review','done'].includes(row.status)||row.progress_percent!==null&&(!Number.isSafeInteger(row.progress_percent)||row.progress_percent<0||row.progress_percent>100))throw Error('Ажлын төлөвлөгөөний мөр буруу байна.');
        if(row.due_date!==null)M.date(row.due_date);if(row.completed_at!==null&&!Number.isFinite(new Date(row.completed_at).getTime()))throw Error('Ажлын дууссан огноо буруу байна.');
        return{title:text(row.title),assignee_label:text(row.assignee_label),department:text(row.department),due_date:row.due_date,status:row.status,progress_percent:row.progress_percent,completed_at:row.completed_at};
      });result[key==='current'?'summary':key+'_summary']=stats;
    }
    return result;
  }
  function comparisonLabels(input,from,to){
    const c=input?.comparison;if(!c)return{current:'Одоогийн үе',previous:'Өмнөх үе',description:from+' — '+to};
    for(const range of [c.current,c.previous]){if(!range||!/^\d{4}-\d{2}-\d{2}$/u.test(text(range.from))||!/^\d{4}-\d{2}-\d{2}$/u.test(text(range.to))||range.from>range.to)throw Error('Харьцуулах хоёр хугацаа буруу байна.');global.MomoReportModel?.date(range.from);global.MomoReportModel?.date(range.to);}
    if(c.current.from!==from||c.current.to!==to)throw Error('Харьцуулалтын одоогийн хугацаа эх тайлантай тохирохгүй байна.');
    const range=v=>v.from+' — '+v.to;return{current:range(c.current),previous:range(c.previous),description:'1-р үе: '+range(c.previous)+' / 2-р үе: '+range(c.current)};
  }
  function filterDescription(input){const names={department_id:'Алба',branch_id:'Салбар',team_id:'Баг',employee_id:'Ажилтан'};return Object.entries(names).filter(([key])=>input?.filters?.[key]).map(([key,label])=>label+': '+(text(input.filterLabels?.[key])||text(input.filters[key]))).join(' · ');}
  function analysisSections(input){const a=input?.analysis;if(!a||!['evidence','ai'].includes(a.mode))return[];return[{label:a.mode==='ai'?'AI анализ':'Өгөгдөлд суурилсан дүгнэлт',value:text(a.summary)},...['findings','recommendations','limitations'].map((key,i)=>({label:['Ажиглалт, боломжит шалтгаан','Сайжруулах санал','Өгөгдлийн хязгаарлалт'][i],value:array(a[key]).map(text).filter(Boolean).join('\n')}))].filter(p=>p.value);}
  function normalize(input,state){
    const M=global.MomoReportModel;
    if(!M||typeof input!=='object'||input===null)throw Error('Хурлын тайлангийн мэдээлэл буруу байна.');
    M.date(input.from);M.date(input.to);if(input.from>input.to||!['daily','weekly','monthly','custom','quarterly'].includes(input.kind))throw Error('Хурлын тайлангийн хугацаа буруу байна.');
    const management=input.management;
    if(management?.source!=='momo_erp'||management.department?.template_key!=='management'||!management.department.id||management.from!==input.from||management.to!==input.to||!Array.isArray(management.components)||!Array.isArray(management.manual?.rows)||!Array.isArray(management.current?.metrics)||!Array.isArray(management.previous?.metrics))throw Error('Удирдлагын нэгдсэн тайлангийн эрхийг дахин шалгаж татна уу.');
    if(!Array.isArray(input.departments)||input.departments.length>5)throw Error('Албадын тайлангийн жагсаалт буруу байна.');
    const departments=new Map();
    for(const row of input.departments){
      if(!Object.hasOwn(TYPES,row?.type)||departments.has(row.type)||!Array.isArray(row.rows))throw Error('Албын тайлангийн төрөл буруу эсвэл давхардсан байна.');
      if(row.automatic?.department?.template_key&&row.automatic.department.template_key!==row.type)throw Error('Албын эх тайлан сонгосон төрөлтэй тохирохгүй байна.');
      if(row.automatic?.from&&row.automatic.from!==input.from||row.automatic?.to&&row.automatic.to!==input.to)throw Error('Албын тайлангийн хугацаа тохирохгүй байна.');
      departments.set(row.type,row);
    }
    const allRows=[...management.manual.rows,...management.components.flatMap(c=>array(c?.rows)),...input.departments.flatMap(d=>[...d.rows,...array(d.automatic?.manual?.rows),...array(d.automatic?.components).flatMap(c=>array(c?.rows))])];
    for(const row of allRows)if(row?.organization_id&&row.organization_id!==state.organization)throw Error('Өөр байгууллагын тайланг экспортлохгүй.');
    return {periods:comparisonLabels(input,input.from,input.to),filterDescription:filterDescription(input),analysis:analysisSections(input),from:input.from,to:input.to,kind:input.kind,management,workPlan:normalizeWorkPlan(input.workPlan,input,state),workPlanStatus:['unavailable','range_unsupported','not_authorized'].includes(input.workPlanStatus)?input.workPlanStatus:'',departments:[...Object.entries(TYPES)].map(([type,title])=>({...departments.get(type),type,title,rows:array(departments.get(type)?.rows)}))};
  }
  function loadedLogo(){
    const image=global.document?.querySelector?.('.brand-mark img');
    if(!image?.complete||!image.naturalWidth||!image.naturalHeight)return null;
    try{const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;canvas.getContext('2d').drawImage(image,0,0);return{data:canvas.toDataURL('image/png'),ratio:image.naturalWidth/image.naturalHeight};}catch{return null;}
  }
  async function download(input){
    const identity=authState(),report=normalize(input,identity),Constructor=global.pptxgen||global.PptxGenJS;
    if(typeof Constructor!=='function')throw Error('PowerPoint экспортын сан ачаалагдаагүй байна. Хуудсаа шинэчилнэ үү.');
    const deck=new Constructor();deck.defineLayout({name:'MOMO_MEETING',width:STYLE.width,height:STYLE.height});deck.layout='MOMO_MEETING';deck.author='MOMO ERP';deck.company='MOMO ERP';deck.subject=report.from+' — '+report.to;deck.title='Удирдлагын багийн хурал';deck.lang='mn-MN';deck.theme={headFontFace:STYLE.coverFont,bodyFontFace:STYLE.bodyFont,lang:'mn-MN'};
    let slideCount=0;const period=report.from+' — '+report.to,logo=loadedLogo();
    function base({title='',subtitle='',divider=false,cover=false}={}){
      if(slideCount>=1000)throw Error('Хурлын файл хэт олон слайдтай байна. Огнооны хүрээг багасгана уу.');
      const s=deck.addSlide();s.background={color:STYLE.background};slideCount++;
      const box=(value,options={})=>s.addText(text(value),{fontFace:STYLE.bodyFont,fontSize:12,color:STYLE.ink,margin:0,breakLine:false,...options});
      if(!cover&&!divider){box(title,{x:.45,y:.32,w:9.1,h:.65,fontSize:20,bold:false});box(subtitle||period,{x:.45,y:1.01,w:9.1,h:.24,fontSize:8.5,color:STYLE.muted});}
      if(!cover){s.addShape(deck.ShapeType.line,{x:.45,y:5.14,w:9.1,h:0,line:{color:STYLE.rule,width:.5}});box('MOMO ERP',{x:.45,y:5.28,w:1.45,h:.15,fontSize:7.5});box(period,{x:2.1,y:5.28,w:5.4,h:.15,fontSize:7.5,align:'center'});box(String(slideCount),{x:8.9,y:5.28,w:.65,h:.15,fontSize:7.5,align:'right'});}
      return {s,box};
    }
    function paragraphs(title,value,subtitle){
      const pages=textPages(value);for(const [i,body]of pages.entries()){const {box}=base({title:title+(pages.length>1?' '+(i+1)+'/'+pages.length:''),subtitle});box(body,{x:.55,y:1.45,w:8.9,h:3.45,fontSize:13,valign:'top',paraSpaceAfterPt:6});}
    }
    function table(title,headers,rawRows,subtitle,widths){
      if(!rawRows.length){paragraphs(title,'Бөглөгдөөгүй',subtitle);return;}
      const columns=headers.map((_,i)=>i),groups=widths?[columns]:[...chunks(columns.slice(1),4)].map(rest=>[0,...rest]);
      if(!groups.length)groups.push([0]);
      for(const cols of groups){
        const details=[];
        for(const [page,rows]of chunks(rawRows,6).entries()){
          const {s,box}=base({title:title+(rawRows.length>6?' '+(page+1)+'/'+Math.ceil(rawRows.length/6):''),subtitle});
          const columnWidths=widths??cols.map((_,i)=>i===0?2.7:6.4/Math.max(1,cols.length-1));
          const body=rows.map((r,rowIndex)=>cols.map((i,column)=>{const full=typeof r[i]==='number'?fmt(r[i]):text(r[i]?.text??r[i])||'—',limit=Math.max(14,Math.floor(columnWidths[column]*16));let display=full;if(full.length>limit){details.push((text(r[0])||'Мөр '+(page*6+rowIndex+1))+' / '+headers[i]+': '+full);display=full.slice(0,limit-1)+'…';}return r[i]?.color?{text:display,options:{color:r[i].color}}:display;}));
          const head=cols.map(i=>({text:headers[i],options:{bold:true,color:STYLE.background,fill:STYLE.ink}}));
          s.addTable([head,...body],{x:.45,y:1.4,w:9.1,colW:columnWidths,fontFace:STYLE.bodyFont,fontSize:10.5,color:STYLE.ink,border:{type:'solid',pt:.4,color:STYLE.rule},fill:STYLE.background,margin:4,autoPage:false,rowH:.48,headerRows:1});
          box('—: Бөглөгдөөгүй. Хоосон утгыг 0 гэж тооцоогүй.',{x:.5,y:4.91,w:9,h:.15,fontSize:7.5,color:STYLE.muted});
        }
        if(details.length)paragraphs(title+' / Дэлгэрэнгүй',details.join('\n\n'),subtitle);
      }
    }
    function metricSlides(title,values,subtitle){
      table(title,['Үзүүлэлт','Нэгж','Өмнөх үе','Одоогийн үе','Өөрчлөлт · дүн','Өөрчлөлт · %','Үнэлгээ'],values.map(m=>[m.label+(m.scope?'\n'+m.scope:''),m.unit,m.previous,m.actual,...[fmt(m.change?.delta)+' '+(m.change?.deltaUnit||m.unit),fmt(m.change?.percent)+' %',impactLabel(m)].map(value=>({text:value,color:impactColor(m)}))]),subtitle+' / '+report.periods.description,[2.7,.55,1.2,1.2,1.3,1,1.15]);
      const reasons=values.filter(m=>m.partial||m.reason&&m.reason!=='erp').map(m=>m.label+': '+(m.reason||(m.partial?'Мэдээлэл дутуу':'')));
      if(reasons.length)paragraphs(title+' / Хамрах хүрээ',reasons.join('\n\n'),subtitle);
      const byUnit=new Map();for(const m of values)if(m.actual!==null&&m.previous!==null){if(!byUnit.has(m.unit))byUnit.set(m.unit,[]);byUnit.get(m.unit).push(m);}
      for(const [unit,rows]of byUnit)for(const group of chunks(rows,6)){
        const {s,box}=base({title:title+' / Харьцуулалт',subtitle:subtitle+' / '+(unit||'Нэгж оруулаагүй')});
        s.addChart(deck.ChartType.bar,[{name:report.periods.previous,labels:group.map(m=>m.label+(m.scope?' · '+m.scope:'')),values:group.map(m=>m.previous)},{name:report.periods.current,labels:group.map(m=>m.label+(m.scope?' · '+m.scope:'')),values:group.map(m=>m.actual)}],{x:.55,y:1.5,w:8.9,h:3.25,barDir:'col',catName:'',grouping:'clustered',showLegend:true,legendPos:'b',legendFontFace:STYLE.bodyFont,legendFontSize:9,showTitle:false,showValue:true,showBorder:false,chartColors:[STYLE.blue,STYLE.yellow],catAxisLabelFontFace:STYLE.bodyFont,catAxisLabelFontSize:9,valAxisLabelFontFace:STYLE.bodyFont,valAxisLabelFontSize:9,dataLabelFormatCode:'#,##0.##',dataLabelPosition:'outEnd',showMarker:false,showCatName:false});
        box('Өмнөх болон одоогийн утга хоёул бүртгэлтэй үзүүлэлтийг харуулав.',{x:.5,y:4.91,w:9,h:.15,fontSize:7.5,color:STYLE.muted});
      }
    }
    function operations(raw,automatic,subtitle){
      if(!raw&&!automatic)return;
      const model=global.MomoProductOrderReport;if(typeof model?.tables!=='function')throw Error('Бүтээгдэхүүний тайлангийн сан ачаалагдаагүй байна.');
      for(const t of array(model.tables(raw,automatic))){
        const columns=array(t.columns),headers=columns.map(c=>typeof c==='string'?c:text(c.label));
        if(!headers.length)continue;
        table(t.title,headers,array(t.rows).map(row=>columns.map((c,i)=>Array.isArray(row)?row[i]:row?.[typeof c==='string'?c:c.key])),subtitle);
        if(t.note)paragraphs(t.title+' / Тайлбар',t.note,subtitle);
      }
    }
    function workPlanSlides(){
      const plan=report.workPlan;
      if(!plan){const note={unavailable:'Ажлын төлөвлөгөөний мэдээллийг уншиж чадсангүй. Албадын хадгалсан тайлан, төлөвлөгөө энэ файлд хэвээр багтсан.',range_unsupported:'Ажлын долоо хоногийн төлөвлөгөөг оруулахын тулд бүтэн Даваа–Ням хугацааг, долоо хоногийн тайлангаар сонгоно уу. Албадын хадгалсан төлөвлөгөө хэвээр багтсан.',not_authorized:'Ажлын төлөвлөгөө харах тусдаа эрх олгогдоогүй тул ажлын бүртгэлийг энэ файлд оруулаагүй. Албадын зөвшөөрөгдсөн тайлан хэвээр багтсан.'}[report.workPlanStatus];if(note)paragraphs('Ажлын төлөвлөгөөний мэдээлэл',note,period);return;}
      const date=value=>{if(value===null)return '—';const parts=new Intl.DateTimeFormat('mn-MN',{timeZone:'Asia/Ulaanbaatar',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));return ['year','month','day'].map(type=>parts.find(part=>part.type===type).value).join('-');};
      for(const [key,title]of [['previous','Өмнөх долоо хоногийн ажлууд'],['current','Тухайн долоо хоногийн ажлууд'],['next','Дараагийн долоо хоногийн төлөвлөгөө']]){
        const rows=plan[key],summary=plan[key==='current'?'summary':key+'_summary'],start=global.MomoReportModel.date(plan.week_start);start.setUTCDate(start.getUTCDate()+({previous:-7,current:0,next:7})[key]);const end=new Date(start);end.setUTCDate(end.getUTCDate()+6);const scope=plan.scope_label+' / '+start.toISOString().slice(0,10)+' — '+end.toISOString().slice(0,10)+' / Одоогийн хадгалсан төлөв';
        const notes=[plan.scope_label,'Төлөв ба гүйцэтгэлийн хувь нь одоогийн бүртгэл. Дууссан тоо нь бүртгэсэн дууссан огноонд үндэслэнэ.','Энэ долоо хоногт бүртгэлээр дууссан: '+fmt(summary.completed_in_period)+'.','Одоогоор дууссан: '+fmt(summary.done)+'. Хийгдэж байгаа: '+fmt(summary.in_progress)+'. Хоцорсон: '+fmt(summary.overdue)+'.','Одоогийн дундаж гүйцэтгэл: '+(summary.average_progress===null?'—':fmt(summary.average_progress)+' %')+' ('+fmt(summary.known_progress)+' ажлын бүртгэсэн хувь).'];
        if(summary.unknown_completion_date)notes.push('Дууссан огноо бүртгэлгүй: '+fmt(summary.unknown_completion_date)+'. Тухайн долоо хоногт дууссан гэж тооцоогүй.');
        if(summary.truncated)notes.push('Харуулсан ажил: '+rows.length+' / '+fmt(summary.total)+'. Жагсаалт хязгаартай; бүх ажлыг Ажилтны порталд харна уу.');
        paragraphs(title+' / Товч',notes.join('\n\n'),scope);
        table(title,['Ажил','Хариуцагч / алба','Дуусах хугацаа','Одоогийн төлөв','Гүйцэтгэл','Дууссан огноо'],rows.map(row=>[row.title,row.assignee_label+(row.department?' / '+row.department:''),row.due_date,STATUS[row.status]||row.status,row.progress_percent===null?null:fmt(row.progress_percent)+' %',date(row.completed_at)]),scope,[2.8,1.5,1.15,1.25,.95,1.45]);
      }
    }
    const cover=base({cover:true});cover.box('Удирдлагын\nбагийн хурал',{x:1.15,y:.64,w:7.7,h:3.15,fontFace:STYLE.coverFont,fontSize:64,align:'center',valign:'bottom',bold:false});cover.box(report.periods.description.replace(' / ','\n'),{x:1.9,y:3.96,w:6.2,h:.7,fontSize:13,align:'center'});cover.s.addShape(deck.ShapeType.line,{x:0,y:4.853,w:10,h:0,line:{color:STYLE.ink,width:1}});
    cover.box('MOMO ERP',{x:.45,y:5.12,w:3,h:.2,fontFace:STYLE.coverFont,fontSize:13});if(logo)cover.s.addImage({data:logo.data,x:8.9,y:5.01,w:.4*logo.ratio,h:.4});
    const agenda=base({title:'Хурлын дараалал',subtitle:period});
    const agendaRows=[['Өмнөх хугацааны гүйцэтгэл','Удирдлагын нэгдсэн үзүүлэлт'],...report.departments.map((d,i)=>[String(i+1).padStart(2,'0'),d.title])];
    agendaRows.forEach(([index,title],i)=>{const y=1.53+i*.5;agenda.box(index,{x:.65,y,w:2.9,h:.3,fontSize:i?16:11,bold:i>0});agenda.box(title,{x:3.65,y,w:5.7,h:.35,fontSize:13});});
    metricSlides('Удирдлагын нэгдсэн үзүүлэлт',erpMetrics(report.management),period);
    if(report.filterDescription)paragraphs('Сонгосон хүрээ',report.filterDescription,report.periods.description);
    for(const p of report.analysis)paragraphs(p.label,p.value,report.periods.description);
    if(array(report.management.warnings).length)paragraphs('Удирдлагын тайлбар',report.management.warnings.join('\n\n'),period);
    for(const [index,department]of report.departments.entries()){
      const divider=base({divider:true});divider.s.addShape(deck.ShapeType.line,{x:0,y:1.046,w:10,h:0,line:{color:STYLE.ink,width:1}});
      divider.box(String(index+1).padStart(2,'0'),{x:4.2,y:1.52,w:1.6,h:1.12,fontFace:STYLE.dividerFont,fontSize:64,align:'center'});
      const dividerTitle=department.type==='purchasing'?'Бүтээгдэхүүн болон\nзахиалга':department.title.replace(' алба','\nалба');divider.box(dividerTitle,{x:.06,y:2.68,w:9.88,h:1.9,fontFace:STYLE.dividerFont,fontSize:48,align:'center',bold:false});
      const subtitle=department.title+' / '+period,rows=department.rows,summary=department.summary??(rows.length&&global.MomoReportStatisticsModel?.summarize?global.MomoReportStatisticsModel.summarize(rows,{from:report.from,to:report.to}):null);
      const savedMetrics=array(summary?.totals).filter(m=>!['target_progress','target_achievement','achievement'].includes(m?.key)).map(metric);if(savedMetrics.length||!rows.length)metricSlides('Хоёр үеийн үзүүлэлт',savedMetrics,subtitle);
      metricSlides('ERP-ийн бодит үзүүлэлт',erpMetrics(department.automatic),subtitle);
      if(department.type==='purchasing')operations(null,department.automatic?.product_order,subtitle+' / ERP');
      if(!rows.length)paragraphs('Гүйцэтгэл, асуудал, дараагийн төлөвлөгөө','Бөглөгдөөгүй',subtitle);
      for(const row of rows){
        const source=text(row.period_start)+' — '+text(row.period_end),sourceSubtitle=department.title+' / '+source;
        if(!savedMetrics.length||row.period_start<report.from||row.period_end>report.to||array(row.data?.metrics).some(value=>text(value?.scope))){const manual=array(row.data?.metrics).filter(m=>!['target_progress','target_achievement','achievement'].includes(m?.key)).map(metric);if(manual.length)metricSlides('Эх тайлангийн үзүүлэлт',manual,sourceSubtitle+(row.period_start<report.from||row.period_end>report.to?' / Хугацаа хэсэгчлэн давхцсан':''));}
        if(department.type==='purchasing'&&row.data?.product_order)operations(row.data.product_order,null,sourceSubtitle+' / Хадгалсан');
        for(const [field,label]of Object.entries(PARTS))paragraphs(label,row.data?.[field]||'Бөглөгдөөгүй',sourceSubtitle);
        const actions=array(row.data?.actions);table('Хариуцсан ажил, хугацаа',['Ажил','Хариуцагч','Дуусах огноо','Төлөв','Үр дүн, тайлбар'],actions.map(a=>[a.title,a.owner,a.due_date||a.due,STATUS[a.status]||a.status,a.note]),sourceSubtitle,[3,1.25,1.25,1.25,2.35]);
      }
      const warnings=[...array(summary?.warnings),...array(department.automatic?.warnings)];if(warnings.length)paragraphs('Албын тайлбар',warnings.join('\n\n'),subtitle);
    }
    workPlanSlides();
    paragraphs('Хурлын шийдвэр, дараагийн ажил',report.departments.flatMap(department=>department.rows.flatMap(row=>array(row.data?.actions).map(a=>department.title+'\n'+(text(a.title)||'Бөглөгдөөгүй')+'\nХариуцагч: '+(text(a.owner)||'Бөглөгдөөгүй')+'\nДуусах огноо: '+(text(a.due_date||a.due)||'Бөглөгдөөгүй')+'\nТөлөв: '+(STATUS[a.status]||text(a.status)||'Бөглөгдөөгүй')))).join('\n\n')||'Бөглөгдөөгүй',period);
    const blob=await deck.write({outputType:'blob',compression:true});current(identity,report.workPlan);if(!(blob instanceof Blob)||!blob.size)throw Error('Хурлын PowerPoint файл үүссэнгүй.');
    const fileName='MOMO_Удирдлагын_хурал_'+report.from+'_'+report.to+'.pptx',url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=fileName;link.hidden=true;document.body.appendChild(link);link.click();link.remove();global.setTimeout(()=>URL.revokeObjectURL(url),30000);
    return {format:'pptx',fileName,bytes:blob.size,slides:slideCount,departments:report.departments.length};
  }
  global.MomoReportMeetingExport=Object.freeze({download});
})(window);
