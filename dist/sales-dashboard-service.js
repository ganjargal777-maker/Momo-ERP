/* Read-only, permission-scoped ERP Dashboard. */
(function(global){'use strict';
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
 const fail=code=>Object.assign(new Error(({42501:'Dashboard-ийн эрх эсвэл нэвтрэх сесс өөрчлөгдсөн байна.',22023:'Огноо болон шүүлтийн мэдээллээ шалгана уу.',PGRST202:'Dashboard-ийн серверийн шинэчлэлт хийгдээгүй байна.',42883:'Dashboard-ийн серверийн шинэчлэлт хийгдээгүй байна.'})[code]??'Dashboard-ийн бодит мэдээллийг одоогоор уншиж чадсангүй.'),{code});
 const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(v)||!Number.isFinite(Date.parse(v+'T00:00:00Z'))||new Date(v+'T00:00:00Z').toISOString().slice(0,10)!==v)throw fail('22023');return v;};
 class SalesDashboardService{
  constructor(auth){this.auth=auth;this.client=auth?.client;this.actor=auth?.profile?.id;this.org=auth?.profile?.organizationId??auth?.profile?.organization_id;if(!UUID.test(this.actor??'')||!UUID.test(this.org??''))throw fail('42501');this.ensure();}
  ensure(){if(global.nexerpAuth!==this.auth||this.auth?.employeeAccess!==true||this.auth.client!==this.client||this.auth.profile?.id!==this.actor||(this.auth.profile?.organizationId??this.auth.profile?.organization_id)!==this.org||!this.auth.can?.('dashboard.view'))throw fail('42501');}
  async summary(input={}){this.ensure();const p={};for(const k of['from','to'])if(input[k])p[k]=date(input[k]);for(const k of['page_id','employee_id'])if(input[k]){if(!UUID.test(input[k]))throw fail('22023');p[k]=input[k];}if(input.department){const d=String(input.department).trim();if(d.length>200||/[\u0000-\u001f]/u.test(d))throw fail('22023');if(d)p.department=d;}let r;try{r=await this.client.rpc('core_sales_dashboard',{payload:p});}catch(e){throw fail(e?.code??'unknown');}this.ensure();if(r?.error)throw fail(r.error.code);const v=r?.data;if(!v||v.version!==1||v.timezone!=='Asia/Ulaanbaatar'||!v.totals||!v.options||!v.chats||!v.financials||!Array.isArray(v.by_page)||!Array.isArray(v.by_employee))throw fail('invalid_response');
   return{...v,financials:this.auth.can('finance.view')?v.financials:{available:false,reason:'finance_permission_required'},chats:this.auth.can('social_inbox.read')?v.chats:{available:false,conversations:null,inboundMessages:null,coverage_verified:false,reason:'social_inbox_permission_required'}};
  }
 }
 global.MomoSalesDashboardService=SalesDashboardService;
})(window);
