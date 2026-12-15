(function(global){'use strict';
 const uuid=v=>{if(typeof v!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(v))throw Error('Бүртгэлийн дугаар буруу.');return v;};
 const identity=a=>String(a?.profile?.id??'')+'|'+String(a?.profile?.organizationId??a?.profile?.organization_id??'');
 class Service{
  constructor(auth){this.auth=auth;this.identity=identity(auth);}
  current(){return global.nexerpAuth===this.auth&&this.identity===identity(this.auth)&&this.auth.employeeAccess===true;}
  async rpc(name,args){if(!this.current())throw Error('Нэвтрэх сесс өөрчлөгдсөн.');let r;try{r=await this.auth.client.rpc(name,args);}catch{throw Object.assign(Error('Үр дүн тодорхойгүй. Ижил хүсэлтийг дахин шалгана уу.'),{unknownOutcome:true});}if(!this.current())throw Error('Нэвтрэх сесс өөрчлөгдсөн.');if(r.error){const code=r.error.code;throw Object.assign(Error(code==='42501'?'Таны эрх эсвэл хариуцсан багийн хүрээнд энэ үйлдэл зөвшөөрөгдөөгүй.':code==='40001'?'Бүртгэл өөрчлөгдсөн байна. Шинэчилж дахин шалгана уу.':code==='23505'?'Энэ төлбөр эсвэл бүртгэл өмнө ашиглагдсан байна.':['PGRST202','42883'].includes(code)?'Борлуулалтын серверийн шинэчлэлт хараахан нэвтрээгүй.':'Мэдээлэл, бодит төлбөр, үнэ болон захиалгын төлөвийг дахин шалгана уу.'),{code});}return r.data;}
  list(payload){return this.rpc('core_sales_workspace',{payload});}
  options(){return this.rpc('core_sales_workspace_options');}
  update(payload){uuid(payload.request_id);uuid(payload.id);return this.rpc('core_sales_update_lead',{payload});}
  candidates(payload){uuid(payload.id);return this.rpc('core_regional_payment_candidates',{payload});}
  verify(payload){uuid(payload.request_id);uuid(payload.id);uuid(payload.finance_entry_id);return this.rpc('core_regional_verify_payment',{payload});}
  release(payload){uuid(payload.request_id);uuid(payload.id);return this.rpc('core_regional_release_payment',{payload});}
  convert(payload){uuid(payload.request_id);uuid(payload.id);return this.rpc('core_regional_convert',{payload});}
 }
 global.MomoSalesWorkspaceService=Service;
})(window);
