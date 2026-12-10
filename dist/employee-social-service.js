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
      if(value.actor?.id!==this.actorId||!Array.isArray(value.capabilities)||!Array.isArray(value.members)||!Array.isArray(value.roles))throw friendly({code:'invalid_response'});
      return value;
    }
    async list(kind) {
      if(!Object.hasOwn(global.MomoEmployeeSocialModel.fields,kind))throw new Error('Бүртгэлийн төрөл буруу.');
      const value=await this.rpc('employee_social_list',{kind});if(!Array.isArray(value))throw friendly({code:'invalid_response'});return value;
    }
    async save(kind,payload) {this.ensure();return this.rpc('employee_social_save',{kind,payload:global.MomoEmployeeSocialModel.validate(kind,payload)});}
    async assignRole({userId,role,department=''}) {
      this.ensure();if(!['employee','finance','department_head','manager','director','developer'].includes(role)||typeof department!=='string'||department.trim().length>120)throw new Error('Эрх эсвэл албаны нэр буруу.');
      const target=global.MomoEmployeeSocialModel.uuid(userId);if(target===this.actorId)throw new Error('Өөрийн эрхийг өөрчлөх боломжгүй.');
      return this.rpc('employee_social_assign_role',{target_user_id:target,role_code:role,department_name:department.trim()});
    }
  }
  global.MomoEmployeeSocialService=MomoEmployeeSocialService;
})(window);
