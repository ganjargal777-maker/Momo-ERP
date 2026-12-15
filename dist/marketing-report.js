/* Adds permission-scoped content evidence to existing automatic marketing reports. */
(function(global){
  'use strict';
  const Service=global.MomoReportService;
  if(!Service||Service.prototype.marketingContentLinked)return;
  const original=Service.prototype.dataSummary;
  const definitions=[['video','Бичлэг шинэчилсэн'],['voice','Хоолой өөрчилсөн'],['boost','Бүүст бүртгэсэн'],['repost','Дахин нийтэлсэн'],['completed_in_period','Дуусгасан ажил'],['updated_in_period','Шинэчилсэн бүртгэл']];
  const metrics=summary=>definitions.map(([key,label])=>({key:'marketing_content_'+key,label:'Контент · '+label,unit:'ш',actual:summary.totals[key],source:'marketing_content',scope:summary.scope,available:true}));
  Service.prototype.dataSummary=async function(options={}){
    const base=await original.call(this,options);this.ensure();
    const targets=base.department.template_key==='marketing'?[base]:(base.components??[]).filter(item=>item.department?.template_key==='marketing');
    if(!targets.length||this.auth.can?.('marketing.read')!==true||!global.MomoMarketingService)return base;
    const result=JSON.parse(JSON.stringify(base)),destinations=result.department.template_key==='marketing'?[result]:result.components.filter(item=>item.department?.template_key==='marketing');
    const warn=message=>{result.warnings=[...(result.warnings??[]),message];};
    if(options.filters?.branch_id||options.filters?.team_id){warn('Контентын бүртгэлд салбар/багийн баталгаатай холбоос байхгүй тул энэ шүүлтэд контентын нийт дүнг оруулаагүй. Ажилтны шүүлтээр хянах боломжтой.');return result;}
    const service=new global.MomoMarketingService(this.auth),assignee_id=options.filters?.employee_id||null;
    const prior=base.previous??{},date=global.MomoMarketingModel.calendarDate;
    const ranges=[{from_date:options.from,to_date:options.to,assignee_id}];
    if(date(prior.from)&&date(prior.to))ranges.push({from_date:prior.from,to_date:prior.to,assignee_id});
    const responses=await Promise.allSettled(ranges.map(range=>service.summary(range)));this.ensure();
    if(responses[0].status!=='fulfilled'){warn('Контентын гүйцэтгэлийг уншиж чадсангүй. Бусад тайлангийн өгөгдөл хэвийн харагдана.');return result;}
    for(const target of destinations){
      target.current.metrics=[...(target.current.metrics??[]),...metrics(responses[0].value)];
      if(responses[1]?.status==='fulfilled')target.previous.metrics=[...(target.previous.metrics??[]),...metrics(responses[1].value)];
      target.marketing_content={scope:responses[0].value.scope,from:options.from,to:options.to,totals:responses[0].value.totals};
    }
    warn('Контентын гүйцэтгэл нь эрхээр зөвшөөрөгдсөн ажилтнуудын бүртгэлээс автоматаар тооцогдов. Нийтлэлийн үзүүлэлт нь хамгийн сүүлд хадгалсан огноо; ажлын дуусгалт нь серверийн цагтай.');
    return result;
  };
  Object.defineProperty(Service.prototype,'marketingContentLinked',{value:true});
})(window);
