/* Uses only tenant-scoped employee RPCs; never broadens generic profiles access. */
(function(global) {
  'use strict';
  const friendly=error=>Object.assign(new Error(({PGRST202:'Social үйлчилгээний шинэчлэлт хараахан нэвтрээгүй байна.',PGRST205:'Social үйлчилгээний шинэчлэлт хараахан нэвтрээгүй байна.','42883':'Social үйлчилгээний шинэчлэлт хараахан нэвтрээгүй байна.','42501':'Энэ үйлдлийг хийх эрх байхгүй.','40001':'Өөр ажилтан шинэчилсэн байна. Бичсэнээ хадгалж аваад жагсаалтаа шинэчилнэ үү.','23505':'Энэ ажилтны ижил өдөр эсвэл сарын бүртгэл аль хэдийн байна.','22023':'Талбаруудын утга буруу. Огноо, төлөв болон дүнгээ шалгана уу.','P0002':'Бүртгэл олдсонгүй эсвэл хандах эрхгүй байна.'})[error?.code]??'Хүсэлт амжилтгүй. Холболтоо шалгаад дахин оролдоно уу.'),{code:error?.code??'request_failed'});
  class MomoEmployeeSocialService {
    constructor(auth) {
      if(!auth?.client)throw new Error('Нэвтэрсэн холболт шаардлагатай.');
      this.auth=auth;this.client=auth.client;this.actorId=global.MomoEmployeeSocialModel.uuid(auth.profile?.id);this.organizationId=global.MomoEmployeeSocialModel.uuid(auth.profile?.organizationId);this.ensure();
    }
    ensure() {
      if(global.nexerpAuth!==this.auth||this.auth.employeeAccess!==true||this.auth.client!==this.client||this.auth.profile?.id!==this.actorId||this.auth.profile?.organizationId!==this.organizationId)throw friendly({code:'42501'});
    }
    async rpc(name,args={}) {
      this.ensure();let result;try{result=await this.client.rpc(name,args);}catch(error){throw friendly(error);}
      this.ensure();if(result?.error)throw friendly(result.error);if(result?.data==null)throw friendly({code:'invalid_response'});return result.data;
    }
    async context() {
      const value=await this.rpc('employee_social_context');
      if(value.actor?.id!==this.actorId||!Array.isArray(value.capabilities)||!Array.isArray(value.members)||!Array.isArray(value.roles)||!value.scopes||typeof value.scopes!=='object'||Array.isArray(value.scopes))throw friendly({code:'invalid_response'});
      return value;
    }
    async list(kind) {
      if(!Object.hasOwn(global.MomoEmployeeSocialModel.fields,kind))throw new Error('Бүртгэлийн төрөл буруу.');
      const value=await this.rpc('employee_social_list',{kind});if(!Array.isArray(value))throw friendly({code:'invalid_response'});return value;
    }

    async taskWeek(options) {
      this.ensure();const model=global.MomoEmployeeSocialModel;
      if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>key!=='week_start'))throw new Error('Долоо хоногийн сонголт буруу.');
      const range=model.taskWeekRange(options.week_start),value=await this.rpc('employee_task_week',{week_start:range.week_start});
      try {
        if(!value||value.week_start!==range.week_start||value.week_end!==range.week_end||typeof value.scope_label!=='string')throw new Error();
        for(const key of ['previous','current','next']) {
          const rows=value[key],summary=value[key==='current'?'summary':key+'_summary'];
          if(!Array.isArray(rows)||rows.length>200||!summary||!Number.isSafeInteger(summary.total)||summary.total<rows.length||typeof summary.truncated!=='boolean')throw new Error();
          for(const count of ['done','in_progress','overdue','known_progress','completed_in_period','unknown_completion_date'])if(!Number.isSafeInteger(summary[count])||summary[count]<0||summary[count]>summary.total)throw new Error();
          if(summary.average_progress!==null&&(typeof summary.average_progress!=='number'||summary.average_progress<0||summary.average_progress>100))throw new Error();
          for(const row of rows){model.uuid(row.id);if(typeof row.title!=='string'||row.title.length>200||typeof row.assignee_label!=='string'||typeof row.department!=='string'||!['planned','in_progress','review','done'].includes(row.status))throw new Error();if(row.due_date!==null)model.validate('task',{id:row.id,version:1,due_date:row.due_date});if(row.progress_percent!==null&&(!Number.isSafeInteger(row.progress_percent)||row.progress_percent<0||row.progress_percent>100))throw new Error();if(row.completed_at!==null)model.attendanceTimestamp(row.completed_at);}
        }
      }catch{throw friendly({code:'invalid_response'});}
      return value;
    }
    async save(kind,payload) {this.ensure();return this.rpc('employee_social_save',{kind,payload:global.MomoEmployeeSocialModel.validate(kind,payload)});}
    attendanceSession(value,{own=false,open=false}={}) {
      try {
        const model=global.MomoEmployeeSocialModel;
        if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
        model.uuid(value.id);model.uuid(value.user_id);model.attendanceTimestamp(value.started_at);
        if(own&&value.user_id!==this.actorId||typeof value.subject_name!=='string'||typeof value.subject_department!=='string'||!Number.isSafeInteger(value.elapsed_seconds)||value.elapsed_seconds<0||![1,2].includes(value.version))throw new Error();
        if(value.ended_at===null){if(value.status!=='open'||value.version!==1)throw new Error();}
        else {model.attendanceTimestamp(value.ended_at);if(value.status!=='closed'||value.version!==2||Date.parse(value.ended_at)<Date.parse(value.started_at))throw new Error();}
        if(open&&value.ended_at!==null)throw new Error();
        return value;
      }catch{throw friendly({code:'invalid_response'});}
    }
    attendanceEnvelope(value) {
      try{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();global.MomoEmployeeSocialModel.attendanceTimestamp(value.server_now);}
      catch{throw friendly({code:'invalid_response'});}
      return value;
    }
    async attendanceState() {
      const value=this.attendanceEnvelope(await this.rpc('employee_attendance_state'));
      if(!Object.hasOwn(value,'current_session'))throw friendly({code:'invalid_response'});
      if(value.current_session!==null)this.attendanceSession(value.current_session,{own:true,open:true});
      return value;
    }
    async clockIn(payload) {
      this.ensure();const args=global.MomoEmployeeSocialModel.validateClockRequest('in',payload);
      return this.clockResult(await this.rpc('employee_attendance_clock_in',args),['started','already_open']);
    }
    async clockOut(payload) {
      this.ensure();const args=global.MomoEmployeeSocialModel.validateClockRequest('out',payload);
      return this.clockResult(await this.rpc('employee_attendance_clock_out',args),['stopped','already_closed']);
    }
    clockResult(value,outcomes) {
      this.attendanceEnvelope(value);this.attendanceSession(value.session,{own:true});
      if(typeof value.replayed!=='boolean'||!outcomes.includes(value.outcome))throw friendly({code:'invalid_response'});
      return value;
    }
    async attendanceHistory(options) {
      this.ensure();const args=global.MomoEmployeeSocialModel.validateAttendanceOptions(options);
      const value=this.attendanceEnvelope(await this.rpc('employee_attendance_list',args));
      if(!Array.isArray(value.items)||value.items.length>args.page_size||!Object.hasOwn(value,'next_cursor'))throw friendly({code:'invalid_response'});
      for(const row of value.items)this.attendanceSession(row);
      try{global.MomoEmployeeSocialModel.validateAttendanceCursor(value.next_cursor);}catch{throw friendly({code:'invalid_response'});}
      if(value.next_cursor!==null&&value.items.length===0)throw friendly({code:'invalid_response'});
      return value;
    }
  }
  global.MomoEmployeeSocialService=MomoEmployeeSocialService;
})(window);
