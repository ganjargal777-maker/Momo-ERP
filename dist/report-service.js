/* Tenant-scoped periodic reports. PostgreSQL RPC/RLS remain authoritative. */
(function(global) {
  'use strict';
  const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const capabilities=Object.freeze({'reports.view':'periodic_reports.view','reports.edit':'periodic_reports.edit','reports.manage':'periodic_reports.manage'});
  const uuid=value=>{if(!uuidPattern.test(value??''))throw new Error('Бүртгэлийн дугаар буруу байна.');return value;};
  const friendly=error=>Object.assign(new Error(({PGRST202:'Тайлангийн backend шинэчлэлт хараахан нэвтрээгүй байна.',PGRST205:'Тайлангийн хүснэгт хараахан нэвтрээгүй байна.','42501':'Энэ тайланд хандах эсвэл засах эрх байхгүй.','40001':'Тайлан өөр хэрэглэгчээр шинэчлэгдсэн байна. Бичсэнээ хуулж аваад шинэ төлөв ачаална уу.','23505':'Энэ албаны ижил хугацааны тайлан аль хэдийн байна. Жагсаалтаа шинэчилнэ үү.','P0002':'Тайлан олдсонгүй эсвэл хандах эрхгүй байна.','23514':'Тайлангийн мэдээлэл шаардлага хангахгүй байна.'})[error?.code]??'Хүсэлт амжилтгүй. Холболтоо шалгаад дахин оролдоно уу.'),{code:error?.code??'request_failed'});
  class MomoReportService {
    constructor(auth) {
      if(!auth?.client) throw new Error('Нэвтэрсэн Supabase холболт шаардлагатай.');
      this.auth=auth;this.client=auth.client;this.organizationId=uuid(auth.profile?.organizationId??auth.profile?.organization_id);this.actorId=uuid(auth.profile?.id);
    }
    can(code){return Object.hasOwn(capabilities,code)&&this.auth.can?.(capabilities[code])===true;}
    ensure(code='reports.view') {
      if(!(this.can(code)||(code==='reports.view'&&this.can('reports.manage'))) || this.auth.profile?.id!==this.actorId || (this.auth.profile?.organizationId??this.auth.profile?.organization_id)!==this.organizationId || global.nexerpAuth!==this.auth) throw friendly({code:'42501'});
    }
    async rpc(name,parameters) {
      this.ensure();let result;
      try{result=await this.client.rpc(name,parameters);}catch(error){throw friendly(error);}
      this.ensure();if(result?.error)throw friendly(result.error);
      if(result?.data===undefined||result?.data===null)throw friendly({code:'invalid_response'});
      return result.data;
    }
    async context(){const value=await this.rpc('report_context',{});if(!value||!Array.isArray(value.departments)||!Array.isArray(value.assignments)||!Array.isArray(value.employees))throw friendly({code:'invalid_response'});this.contextValue=value;return value;}
    async previousWeek(row){
      this.ensure();const range=global.MomoReportWeeklyComparison?.preceding(row);if(!range)return null;
      const department_id=uuid(row.department_id);const {data,error}=await this.client.from('periodic_reports').select('*').eq('organization_id',this.organizationId).eq('department_id',department_id).eq('period_type',row.period_type).eq('period_start',range.from).eq('period_end',range.to).order('id',{ascending:true}).range(0,1);
      this.ensure();if(error)throw friendly(error);if(!Array.isArray(data)||data.length>1)throw friendly({code:'invalid_response'});const saved=data[0];if(!saved)return null;
      if(saved.organization_id!==this.organizationId||saved.department_id!==department_id||saved.period_type!==row.period_type||saved.period_start!==range.from||saved.period_end!==range.to)throw friendly({code:'invalid_response'});return saved;
    }
    async meetingData({from,to,kind='weekly',comparison,filters={},filterLabels={},visibleSnapshot}={}){
      this.ensure();const context=await this.context(),department=context.departments.find(d=>d.active!==false&&d.template_key==='management');if(!department)throw friendly({code:'42501'});
      const M=global.MomoReportModel,W=global.MomoReportWeeklyComparison;M.date(from);M.date(to);const defaultPrior=W?.preceding?.({period_type:kind,period_start:from,period_end:to});let chosen=comparison??(defaultPrior?{current:{from,to,label:from+' — '+to},previous:{...defaultPrior,label:defaultPrior.from+' — '+defaultPrior.to}}:null);
      if(chosen){
        if(!['daily','weekly','monthly','custom'].includes(kind)||chosen.current?.from!==from||chosen.current?.to!==to)throw Error('Харьцуулах хугацаагаа зөв сонгоно уу.');
        for(const period of [chosen.current,chosen.previous]){M.date(period?.from);M.date(period?.to);if(period.from>period.to||M.date(period.to)-M.date(period.from)>3660*86400000)throw Error('Харьцуулах хугацаа буруу.');if(kind==='daily'&&period.from!==period.to)throw Error('Хоёр өдөр сонгоно уу.');if(['weekly','monthly'].includes(kind)){const p=M.period(kind,period.from);if(p.period_start!==period.from||p.period_end!==period.to)throw Error('Бүтэн долоо хоног эсвэл бүтэн сар сонгоно уу.');}}
        if(chosen.previous.from===from&&chosen.previous.to===to)throw Error('Харьцуулах өөр хоёр хугацаа сонгоно уу.');chosen={kind,current:{from,to,label:from+' — '+to},previous:{from:chosen.previous.from,to:chosen.previous.to,label:chosen.previous.from+' — '+chosen.previous.to}};
      }
      const priorTo=chosen?.previous.to??new Date(M.date(from)-86400000).toISOString().slice(0,10),priorFrom=chosen?.previous.from??new Date(M.date(from)-7*86400000).toISOString().slice(0,10);
      const [current,previous]=await Promise.allSettled([this.dataSummary({departmentId:department.id,from,to,kind,filters}),['daily','weekly','monthly','custom'].includes(kind)?this.dataSummary({departmentId:department.id,from:priorFrom,to:priorTo,kind,filters}):Promise.resolve(null)]);this.ensure();if(current.status!=='fulfilled')throw current.reason;
      let management=current.value;const old=previous.status==='fulfilled'?previous.value:null;if(chosen&&W?.compareAutomatic)management=W.compareAutomatic(management,old,chosen);if(previous.status==='rejected')management.warnings=[...(management.warnings??[]),'Харьцуулах үеийн эх тайланг уншиж чадсангүй; дутуу харьцуулалтын утга — хэвээр.'];
      const allowEnteredPrevious=Boolean(chosen&&defaultPrior&&chosen.previous.from===defaultPrior.from&&chosen.previous.to===defaultPrior.to),A=global.MomoReportStatisticsModel;
      const types=['marketing','online_sales','retail','finance','purchasing'],departments=types.map(type=>{const component=management.components.find(c=>c.department?.template_key===type),past=old?.components?.find(c=>c.department?.template_key===type),rows=component?.rows??[];const combined=W?.rows?.([...(past?.rows??[]),...rows])??rows;const byId=new Map(combined.map(r=>[r.id,r]));const selectedPrior=past?.rows?.find(r=>r.period_type===kind&&r.period_start===priorFrom&&r.period_end===priorTo),comparedRows=rows.map(r=>chosen&&W?.applySelected?W.applySelected(r,selectedPrior,{allowEnteredPrevious}).row:byId.get(r.id)||r);const productAutomatic=component?{current:component.current,previous:component.previous,series:component.series,components:[],warnings:component.warnings??[],...(component.product_order?{product_order:component.product_order}:{})}:null,priorProductAutomatic=past?{current:past.current,previous:past.previous,series:past.series,...(past.product_order?{product_order:past.product_order}:{})}:null;return{type,title:M.types[type],rows:comparedRows,automatic:chosen&&productAutomatic&&W?.compareAutomatic?W.compareAutomatic(productAutomatic,priorProductAutomatic):productAutomatic,summary:chosen&&A?.comparePeriods?A.comparePeriods(comparedRows,past?.rows??[],{...chosen,kind}):A?.summarize(comparedRows,{from,to})??null};});
      let workPlan=null,workPlanStatus='not_authorized';
      if(this.auth.can?.('social.tasks.read')===true){
        const week=M.period('weekly',from);workPlanStatus='range_unsupported';
        if(kind==='weekly'&&week.period_start===from&&week.period_end===to){
          workPlanStatus='unavailable';
          try{
            if(typeof global.MomoEmployeeSocialService!=='function')throw Error('Task service unavailable');
            const value=await new global.MomoEmployeeSocialService(this.auth).taskWeek({week_start:from});this.ensure();
            if(this.auth.can?.('social.tasks.read')!==true)throw friendly({code:'42501'});
            if(value.week_start!==from||value.week_end!==to)throw Error('Task range mismatch');
            const fields=['total','done','in_progress','overdue','average_progress','known_progress','completed_in_period','unknown_completion_date','truncated'];
            const summary=raw=>Object.fromEntries(fields.map(key=>[key,raw?.[key]]));
            const rows=raw=>raw.map(row=>Object.fromEntries(['id','title','assignee_label','department','due_date','status','progress_percent','completed_at'].map(key=>[key,row[key]])));
            workPlan={source:'momo_employee_tasks',actor_id:this.actorId,organization_id:this.organizationId,week_start:from,week_end:to,scope_label:value.scope_label,
              previous:rows(value.previous),current:rows(value.current),next:rows(value.next),previous_summary:summary(value.previous_summary),summary:summary(value.summary),next_summary:summary(value.next_summary)};
            workPlanStatus='available';
          }catch{this.ensure();}
        }
      }
      const result={from,to,kind,comparison:chosen,filters:management.filters??filters,filterLabels:management.filterLabels??filterLabels,management,departments,workPlan,workPlanStatus};
      if(visibleSnapshot){
        const numeric=value=>(value??[]).map(m=>[m.key,m.unit,m.actual??null,m.available!==false]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const saved=value=>(value??[]).map(r=>[r.id,r.period_start,r.period_end,numeric(r.data?.metrics)]).sort();
        const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).filter(k=>!['generated_at','snapshot_at'].includes(k)).sort().map(k=>[k,canonical(value[k])])):value;
        const fingerprint=value=>JSON.stringify({current:numeric(value?.current?.metrics),previous:numeric(value?.previous?.metrics),manual:saved(value?.manual?.rows),product:canonical(value?.product_order??null),components:(value?.components??[]).map(c=>[c.department?.id,numeric(c.current?.metrics),numeric(c.previous?.metrics),saved(c.rows)]).sort()});
        const bounds=p=>[p?.from,p?.to],cleanFilters=v=>Object.fromEntries(['branch_id','team_id','employee_id'].filter(k=>v?.[k]).map(k=>[k,v[k]]));
        const matching=management.components?.find(c=>c.department?.id===visibleSnapshot.departmentId),priorMatch=old?.components?.find(c=>c.department?.id===visibleSnapshot.departmentId),sameMain=visibleSnapshot.departmentId===department.id;
        const fresh=sameMain?management:matching?{...matching,manual:{rows:matching.rows??[]},components:[]}:null;
        const source=sameMain?management.manual?.rows??[]:matching?.rows??[],priorSource=sameMain?old?.manual?.rows??[]:priorMatch?.rows??[];
        const compared=source.map(row=>{const matches=priorSource.filter(p=>p.department_id===row.department_id&&p.period_type===row.period_type&&p.period_start===chosen?.previous.from&&p.period_end===chosen?.previous.to);const prior=matches.length===1?matches[0]:null;return W?.applySelected?W.applySelected(row,prior,{allowEnteredPrevious}).row:row;});
        const freshSummary=A?.comparePeriods?A.comparePeriods(compared,priorSource,{...chosen,kind}):null,totals=v=>(v?.totals??[]).map(m=>[m.key,m.unit,m.actual??null,m.previous??null]).sort();
        if(!fresh||visibleSnapshot.kind!==kind||JSON.stringify(bounds(visibleSnapshot.comparison?.current))!==JSON.stringify(bounds(chosen?.current))||JSON.stringify(bounds(visibleSnapshot.comparison?.previous))!==JSON.stringify(bounds(chosen?.previous))||JSON.stringify(cleanFilters(visibleSnapshot.filters))!==JSON.stringify(cleanFilters(filters))||fingerprint(visibleSnapshot.automatic)!==fingerprint(fresh)||visibleSnapshot.summary&&JSON.stringify(totals(visibleSnapshot.summary))!==JSON.stringify(totals(freshSummary)))throw Error('Өгөгдөл шинэчлэгдсэн тул тайлангаа шинэчлээд татна уу.');
        if(visibleSnapshot.analysis)result.analysis=JSON.parse(JSON.stringify(visibleSnapshot.analysis));
      }
      return result;
    }
    async rollover(kind){if(!Object.hasOwn(global.MomoReportModel.kinds,kind))throw new Error('Тайлангийн давтамж буруу.');return this.rpc('report_rollover',{period_kind:kind});}
    async list({kind='weekly',departmentId='',archived=false,legacyArchive=false,page=0,pageSize=30}={}) {
      this.ensure();if(!Object.hasOwn(global.MomoReportModel.kinds,kind)||!Number.isSafeInteger(page)||page<0||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw new Error('Тайлангийн шүүлт буруу.');
      const selectedDepartment=uuid(departmentId);
      let query=this.client.from('periodic_reports').select('*',{count:'exact'}).eq('organization_id',this.organizationId).eq('period_type',kind).eq('department_id',selectedDepartment);
      if(!(archived&&legacyArchive&&kind==='quarterly'))query=archived?query.lt('period_end',global.MomoReportModel.today()):query.gte('period_end',global.MomoReportModel.today());
      const {data,error,count}=await query.order('period_start',{ascending:false}).order('id',{ascending:false}).range(page*pageSize,(page+1)*pageSize-1);
      this.ensure();if(error)throw friendly(error);if(!Array.isArray(data))throw friendly({code:'invalid_response'});
      return {rows:data,total:Number.isSafeInteger(count)?count:null};
    }
    async filterOptions({departmentId}={}){
      const department_id=uuid(departmentId),value=await this.rpc('report_filter_options',{payload:{department_id}});
      for(const key of ['branches','teams','employees'])if(!Array.isArray(value?.[key])||value[key].some(v=>!uuidPattern.test(v?.id??'')||typeof v.label!=='string'))throw friendly({code:'invalid_response'});
      return value;
    }
    async statistics({departmentId,from,to,kind='weekly',filters={}}={}){
      const value=await this.dataSummary({departmentId,from,to,kind,filters});
      return {...value.manual,from,to,kind,warnings:value.warnings,filters:value.filters,filterLabels:value.filterLabels};
    }
    canEdit(row,context) {const department=context?.departments?.find(item=>item.id===row?.department_id);return department?.active!==false&&Object.hasOwn(global.MomoReportModel.types,department?.template_key??'')&&!global.MomoReportModel.readOnly(row)&&(this.can('reports.manage')||this.can('reports.edit')&&context?.assignments?.some(item=>item.department_id===row.department_id&&item.user_id===this.actorId&&item.can_edit===true));}
    async save(row,context) {
      this.ensure();if(!this.canEdit(row,context))throw friendly({code:'42501'});
      const checked=global.MomoReportModel.validate(row),payload={department_id:uuid(checked.department_id),period_type:checked.period_type,period_start:checked.period_start,period_end:checked.period_end,title:checked.title,data:checked.data};
      if(row.id){payload.id=uuid(row.id);if(!Number.isSafeInteger(row.version)||row.version<1)throw new Error('Тайлангийн хувилбар буруу. Шинэчилнэ үү.');payload.expected_version=row.version;}
      return this.rpc('report_save',{payload});
    }
    async setAccess(input={}) {
      this.ensure();if(!this.can('reports.manage')&&this.contextValue?.capabilities?.can_delegate!==true)throw friendly({code:'42501'});const user_id=uuid(input.user_id),expected=input.expected;
      if(user_id===this.actorId)throw friendly({code:'42501'});
      const selected=global.MomoReportModel.access(input.access??input),baseline=global.MomoReportModel.access(expected);
      let result;try{result=await this.rpc('report_set_department_access',{payload:{user_id,access:selected,expected:baseline}});}catch(error){if(error.code==='40001')throw Object.assign(new Error('Энэ ажилтны тайлангийн эрх өөр хэрэглэгчээр өөрчлөгдсөн байна. Одоогийн эрхийг уншаад сонголтоо дахин шалгана уу.'),{code:'40001'});throw error;}
      if(result?.user_id!==user_id)throw friendly({code:'invalid_response'});
      return {user_id,access:global.MomoReportModel.access(result.access)};
    }
    async dataSummary({departmentId,from,to,kind='weekly',filters={}}={}) {
      this.ensure();const department_id=uuid(departmentId),model=global.MomoReportModel;model.date(from);model.date(to);
      if(from>to||model.date(to)-model.date(from)>3660*86400000||!['daily','weekly','monthly','quarterly','custom'].includes(kind))throw new Error('Тайлангийн хугацааг зөв сонгоно уу (10 жилээс ихгүй).');
      if(!filters||typeof filters!=='object'||Array.isArray(filters)||Object.keys(filters).some(k=>!['branch_id','team_id','employee_id'].includes(k)))throw new Error('Тайлангийн шүүлт буруу байна.');const selectedFilters={};for(const k of ['branch_id','team_id','employee_id'])if(filters[k])selectedFilters[k]=uuid(filters[k]);
      const result=await this.rpc('report_data_summary',{payload:{department_id,from,to,period_kind:kind,...(Object.keys(selectedFilters).length?{filters:selectedFilters}:{})}});
      if(result?.department?.id!==department_id||!Object.hasOwn(model.types,result.department.template_key)||result.from!==from||result.to!==to||!Array.isArray(result.current?.metrics)||!Array.isArray(result.previous?.metrics)||!Array.isArray(result.series)||!Array.isArray(result.manual?.rows)||!Array.isArray(result.components)||!Array.isArray(result.warnings))throw friendly({code:'invalid_response'});
      return result;
    }
    async analyze(row) {
      this.ensure();if(!(this.can('reports.edit')||this.can('reports.manage'))||global.MomoReportModel.readOnly(row))throw friendly({code:'42501'});uuid(row?.id);if(!Number.isSafeInteger(row.version)||row.version<1)throw new Error('Тайлангийн хувилбар буруу.');
      let result;try{result=await this.client.functions.invoke('report-analysis',{body:{report_id:row.id,expected_version:row.version}});}catch{throw new Error('AI дүн шинжилгээ одоогоор боломжгүй. Тайлан хадгалагдсан хэвээр.');}
      this.ensure();if(result?.error||!result?.data?.report)throw new Error('AI дүн шинжилгээ одоогоор боломжгүй. Тайлан хадгалагдсан хэвээр.');
      return result.data.report;
    }
  }
  global.MomoReportService=MomoReportService;
})(window);
