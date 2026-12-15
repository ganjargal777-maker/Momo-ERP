/* Recorded ERP profit and manual verified advertising; no Meta connection. */
(function(global){'use strict';
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
 const fail=code=>Object.assign(new Error(({42501:'Санхүүгийн эрх эсвэл нэвтрэх сесс өөрчлөгдсөн байна.',22023:'Дүн, огноо, эх баримтын мэдээллээ шалгана уу.',23505:'Эх баримт эсвэл хүсэлтийн дугаар өмнө ашиглагдсан байна. Давхар зарлага үүсгэхгүй.',23514:'Өөр байгууллагын эсвэл буцаагдсан/холбоотой зарлагыг сонгохгүй.',PGRST202:'Ашгийн тайлангийн серверийн шинэчлэлт хийгдээгүй байна.',42883:'Ашгийн тайлангийн серверийн шинэчлэлт хийгдээгүй байна.'})[code]??'Үр дүн тодорхойгүй. Ижил эх баримт, ижил хүсэлтээр дахин шалгана уу.'),{code});
 const id=(v,optional=false)=>{if(optional&&(v==null||v===''))return null;if(!UUID.test(v??''))throw fail('22023');return v;};
 const text=(v,max=200,required=false)=>{const s=String(v??'').trim();if(required&&!s||s.length>max||/[\u0000-\u001f]/u.test(s))throw fail('22023');return s;};
 const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)throw fail('22023');return v;};
 class ERPProfitService{
  constructor(auth){this.auth=auth;this.client=auth?.client;this.actor=id(auth?.profile?.id);this.org=id(auth?.profile?.organizationId??auth?.profile?.organization_id);this.ensure();}
  ensure(write=false){if(global.nexerpAuth!==this.auth||this.auth?.employeeAccess!==true||this.auth.client!==this.client||this.auth.profile?.id!==this.actor||(this.auth.profile?.organizationId??this.auth.profile?.organization_id)!==this.org||!this.auth.can?.('finance.view')||write&&!(this.auth.can('finance.create')||this.auth.can('finance.manage')))throw fail('42501');}
  canWrite(){try{this.ensure(true);return true;}catch{return false;}}
  async rpc(name,payload,write=false){this.ensure(write);let r;try{r=await this.client.rpc(name,{payload});}catch(e){throw fail(e?.code??'unknown');}this.ensure(write);if(r?.error)throw fail(r.error.code);if(!r?.data||typeof r.data!=='object')throw fail('invalid_response');return r.data;}
  async summary(input={}){const p={};for(const field of['from','to'])if(input[field])p[field]=date(input[field]);for(const field of['page_id','employee_id','branch_id'])if(input[field])p[field]=id(input[field]);if(input.department)p.department=text(input.department);const r=await this.rpc('core_sales_profit',p);if(r.version!==1||r.currency!=='MNT'||!r.totals||!r.options||!r.advertising||['by_page','by_employee','by_product'].some(k=>!Array.isArray(r[k])))throw fail('invalid_response');return r;}
  record(input){const p={request_id:id(input.request_id),source_ref:text(input.source_ref,200,true),period_start:date(input.period_start),period_end:date(input.period_end),verified:input.verified===true};if(!p.verified)throw fail('22023');
   for(const field of['page_id','product_id','employee_id','branch_id']){const v=id(input[field],true);if(v)p[field]=v;}
   for(const field of['department','ad_account_id','ad_id'])if(input[field])p[field]=text(input[field]);
   if(input.finance_entry_id)p.finance_entry_id=id(input.finance_entry_id);else{const n=Number(input.amount);if(input.amount===''||!Number.isFinite(n)||n<=0||n>=1e12||!/^\d+(?:\.\d{1,2})?$/u.test(String(n)))throw fail('22023');p.amount=n;p.description=text(input.description,1000,true);if(input.occurred_at){const d=new Date(input.occurred_at);if(!Number.isFinite(d.getTime()))throw fail('22023');p.occurred_at=d.toISOString();}}
   return this.rpc('core_record_advertising_expense',p,true);
  }
 }
 global.MomoERPProfitService=ERPProfitService;
})(window);
