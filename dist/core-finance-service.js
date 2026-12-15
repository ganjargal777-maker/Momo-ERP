/* One existing append-only cash ledger; RPCs enforce live employee and finance scope. */
(function(global){'use strict';
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
 const error=value=>Object.assign(new Error(({PGRST202:'Санхүүгийн өргөтгөл хараахан нэвтрээгүй байна.','42883':'Санхүүгийн өргөтгөл хараахан нэвтрээгүй байна.','42501':'Санхүүгийн эрх байхгүй эсвэл нэвтрэлт өөрчлөгдсөн байна.','23505':'Төлбөрийн дугаар ашиглагдсан эсвэл гүйлгээ буцаагдсан байна. Шинэ дугаараар давтахгүй, хадгалсан төлөвийг шалгана уу.','23514':'Үлдэгдлээс хэтэрсэн, цуцлагдсан эсвэл нийт өртөг тодорхойгүй баримт байна.','22023':'Дүн, огноо болон сонгосон баримтаа шалгана уу.'})[value?.code]??'Холболт амжилтгүй. Ижил маягтаар дахин оролдоно уу; шинэ төлбөр бүү давхар бүртгээрэй.'),{code:value?.code??'request_failed'});
 const id=value=>{if(!UUID.test(value??''))throw error({code:'22023'});return value;};
 const optional=value=>value==null||value===''?null:id(value);
 const amount=value=>{if(value===''||value==null)throw error({code:'22023'});const n=Number(value);if(!Number.isFinite(n)||n<=0||n>=1e12||Math.abs(n*100-Math.round(n*100))>0.0001)throw error({code:'22023'});return n;};
 const text=value=>{const v=String(value??'').trim();if(!v||v.length>1000)throw error({code:'22023'});return v;};
 class MomoCoreFinanceService{
  constructor(auth){this.auth=auth;this.client=auth?.client;this.actorId=id(auth?.profile?.id);this.organizationId=id(auth?.profile?.organizationId??auth?.profile?.organization_id);this.ensure();}
  ensure(write=false){const a=this.auth;if(global.nexerpAuth!==a||a.employeeAccess!==true||!this.client||a.client!==this.client||a.profile?.id!==this.actorId||(a.profile?.organizationId??a.profile?.organization_id)!==this.organizationId||!a.can?.('finance.view')||write&&!(a.can('finance.create')||a.can('finance.manage')))throw error({code:'42501'});}
  canWrite(){try{this.ensure(true);return true;}catch{return false;}}
  async rpc(name,payload,write=false){this.ensure(write);let r;try{r=await this.client.rpc(name,{payload});}catch(e){throw error(e);}this.ensure(write);if(r?.error)throw error(r.error);if(!r?.data||typeof r.data!=='object'||Array.isArray(r.data))throw error({code:'invalid_response'});return r.data;}
  async summary({from,to,branch_id}={}){const p={};for(const[key,value]of Object.entries({from,to})){if(value){if(!/^\d{4}-\d{2}-\d{2}$/u.test(value))throw error({code:'22023'});p[key]=value;}}if(branch_id)p.branch_id=id(branch_id);const r=await this.rpc('core_finance_summary',p);if(r.source!=='supabase'||r.currency!=='MNT'||!r.cash||!r.sales||!r.receivables||!r.payables||['entries','branches','channels','procurements','orders'].some(k=>!Array.isArray(r[k])))throw error({code:'invalid_response'});return r;}
  record(input){const p={request_id:id(input.request_id),payment_id:id(input.payment_id??input.request_id),entry_type:input.entry_type,amount:amount(input.amount),description:text(input.description),category:input.category??'other'};
   if(!['income','expense'].includes(p.entry_type)||!['other','operating','procurement','order_collection'].includes(p.category))throw error({code:'22023'});
   for(const k of ['order_id','procurement_id','branch_id']){const v=optional(input[k]);if(v)p[k]=v;}
   if(p.order_id&&p.procurement_id)throw error({code:'22023'});
   if(input.sales_channel){if(!['facebook','instagram','website','store','phone','other'].includes(input.sales_channel))throw error({code:'22023'});p.sales_channel=input.sales_channel;}
   return this.rpc('core_record_finance',p,true);
  }
  reverse(input){return this.rpc('core_reverse_finance',{request_id:id(input.request_id),payment_id:id(input.payment_id??input.request_id),entry_id:id(input.entry_id),reason:text(input.reason)},true);}
 }
 global.MomoCoreFinanceService=MomoCoreFinanceService;
})(window);
