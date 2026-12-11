/* Tenant-scoped periodic reports. PostgreSQL RPC/RLS remain authoritative. */
(function(global) {
  'use strict';
  const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const uuid=value=>{if(!uuidPattern.test(value??''))throw new Error('Бүртгэлийн дугаар буруу байна.');return value;};
  const friendly=error=>Object.assign(new Error(({PGRST202:'Тайлангийн backend шинэчлэлт хараахан нэвтрээгүй байна.',PGRST205:'Тайлангийн хүснэгт хараахан нэвтрээгүй байна.','42501':'Энэ тайланд хандах эсвэл засах эрх байхгүй.','40001':'Тайлан өөр хэрэглэгчээр шинэчлэгдсэн байна. Бичсэнээ хуулж аваад шинэ төлөв ачаална уу.','23505':'Энэ албаны ижил хугацааны тайлан аль хэдийн байна. Жагсаалтаа шинэчилнэ үү.','P0002':'Тайлан олдсонгүй эсвэл хандах эрхгүй байна.','23514':'Тайлангийн мэдээлэл шаардлага хангахгүй байна.'})[error?.code]??'Хүсэлт амжилтгүй. Холболтоо шалгаад дахин оролдоно уу.'),{code:error?.code??'request_failed'});
  class MomoReportService {
    constructor(auth) {
      if(!auth?.client) throw new Error('Нэвтэрсэн Supabase холболт шаардлагатай.');
      this.auth=auth;this.client=auth.client;this.organizationId=uuid(auth.profile?.organizationId??auth.profile?.organization_id);this.actorId=uuid(auth.profile?.id);
    }
    can(code){return this.auth.can?.(code)===true;}
    ensure(code='reports.view') {
      const caps=this.auth.reportingCapabilities;
      const allowed=caps?(code==='reports.manage'?caps.can_manage===true:code==='reports.edit'?caps.can_edit===true:caps.can_view===true):(this.can(code)||(code==='reports.view'&&this.can('reports.manage')));
      if(!allowed || this.auth.profile?.id!==this.actorId || (this.auth.profile?.organizationId??this.auth.profile?.organization_id)!==this.organizationId || global.nexerpAuth!==this.auth) throw friendly({code:'42501'});
    }
    async rpc(name,parameters) {
      this.ensure();let result;
      try{result=await this.client.rpc(name,parameters);}catch(error){throw friendly(error);}
      this.ensure();if(result?.error)throw friendly(result.error);
      if(result?.data===undefined||result?.data===null)throw friendly({code:'invalid_response'});
      return result.data;
    }
    async context(){const value=await this.rpc('report_context',{});if(!value||!Array.isArray(value.departments)||!Array.isArray(value.assignments)||!Array.isArray(value.employees))throw friendly({code:'invalid_response'});return value;}
    async executiveSummary(kind='weekly',anchor=null) {this.ensure();if(this.auth.reportingCapabilities?.can_view_executive!==true)throw friendly({code:'42501'});return this.rpc('report_executive_summary',{period_kind:kind,period_anchor:anchor});}
    async rollover(kind){if(!Object.hasOwn(global.MomoReportModel.kinds,kind))throw new Error('Тайлангийн давтамж буруу.');return this.rpc('report_rollover',{period_kind:kind});}
    async list({kind='weekly',departmentId='',archived=false,page=0,pageSize=30}={}) {
      this.ensure();if(!Object.hasOwn(global.MomoReportModel.kinds,kind)||!Number.isSafeInteger(page)||page<0||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw new Error('Тайлангийн шүүлт буруу.');
      const selectedDepartment=uuid(departmentId);
      let query=this.client.from('periodic_reports').select('*',{count:'exact'}).eq('organization_id',this.organizationId).eq('period_type',kind).eq('department_id',selectedDepartment);
      query=archived?query.lt('period_end',global.MomoReportModel.today()):query.gte('period_end',global.MomoReportModel.today());
      const {data,error,count}=await query.order('period_start',{ascending:false}).order('id',{ascending:false}).range(page*pageSize,(page+1)*pageSize-1);
      this.ensure();if(error)throw friendly(error);if(!Array.isArray(data))throw friendly({code:'invalid_response'});
      return {rows:data,total:Number.isSafeInteger(count)?count:null};
    }
    canEdit(row,context) {if(this.auth.reportingCapabilities&&this.auth.reportingCapabilities.can_edit!==true)return false;const department=context?.departments?.find(item=>item.id===row?.department_id);return department?.active!==false&&Object.hasOwn(global.MomoReportModel.types,department?.template_key??'')&&!global.MomoReportModel.readOnly(row)&&(this.can('reports.manage')||this.can('reports.edit')&&context?.assignments?.some(item=>item.department_id===row.department_id&&item.user_id===this.actorId&&item.can_edit===true));}
    async save(row,context) {
      this.ensure();if(!this.canEdit(row,context))throw friendly({code:'42501'});
      const checked=global.MomoReportModel.validate(row),payload={department_id:uuid(checked.department_id),period_type:checked.period_type,period_start:checked.period_start,period_end:checked.period_end,title:checked.title,data:checked.data};
      if(row.id){payload.id=uuid(row.id);if(!Number.isSafeInteger(row.version)||row.version<1)throw new Error('Тайлангийн хувилбар буруу. Шинэчилнэ үү.');payload.expected_version=row.version;}
      return this.rpc('report_save',{payload});
    }
    async createDepartment(name,templateKey) {this.ensure('reports.manage');if(!Object.hasOwn(global.MomoReportModel.types,templateKey)||name!==global.MomoReportModel.types[templateKey])throw new Error('Зөвхөн баталгаажсан таван албаны тайлангийн төрөл үүсгэнэ.');return this.rpc('report_create_department',{payload:{name,template_key:templateKey}});}
    async setAssignment({department_id,user_id,can_edit=false,remove=false}) {this.ensure('reports.manage');return this.rpc('report_set_assignment',{payload:{department_id:uuid(department_id),user_id:uuid(user_id),can_edit:can_edit===true,remove:remove===true}});}
    async analyze(row) {
      this.ensure();if(!(this.can('reports.edit')||this.can('reports.manage'))||global.MomoReportModel.readOnly(row))throw friendly({code:'42501'});uuid(row?.id);if(!Number.isSafeInteger(row.version)||row.version<1)throw new Error('Тайлангийн хувилбар буруу.');
      let result;try{result=await this.client.functions.invoke('report-analysis',{body:{report_id:row.id,expected_version:row.version}});}catch{throw new Error('AI дүн шинжилгээ одоогоор боломжгүй. Тайлан хадгалагдсан хэвээр.');}
      this.ensure();if(result?.error||!result?.data?.report)throw new Error('AI дүн шинжилгээ одоогоор боломжгүй. Тайлан хадгалагдсан хэвээр.');
      return result.data.report;
    }
  }
  global.MomoReportService=MomoReportService;
})(window);
