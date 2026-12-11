/* Boost metrics are observations: missing and failed requests never become 0. */
(function (global) {
  'use strict';
  const number = value => {
    if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null;
    const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const safeUrl = value => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || !/^(?:www\.|m\.)?facebook\.com$/iu.test(url.hostname) || [...url.searchParams.keys()].some(key => /token|secret|credential|authorization/iu.test(key))) return null;
      url.hash = ''; return url.href;
    }
    catch { return null; }
  };
  function normalizeAd(raw, context = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !/^[1-9]\d{0,31}$/u.test(raw.id)) throw new Error('Зарын мэдээллийн бүтэц буруу байна.');
    const spend = number(raw.spend), parsedConversations = number(raw.conversations);
    const conversations = Number.isSafeInteger(parsedConversations) ? parsedConversations : null;
    const metricsState = raw.metricsState === 'error' ? 'error' : raw.metricsState === 'missing' || spend === null || conversations === null ? 'missing' : raw.metricsState === 'ok' ? 'ok' : 'missing';
    const durationDays = number(raw.durationDays);
    return {
      id: raw.id, name: String(raw.name ?? '').slice(0, 500) || 'Нэргүй зар',
      pageId: context.pageId ?? raw.pageId, externalPageId: context.externalPageId ?? raw.externalPageId,
      pageName: String(context.pageName ?? raw.pageName ?? 'Page нэр тодорхойгүй').slice(0, 500),
      adAccountId: context.adAccountId ?? raw.adAccountId, currency: context.currency ?? raw.currency ?? null,
      period: context.period ?? raw.period ?? null, metaStatus: String(raw.metaStatus ?? 'UNKNOWN').slice(0, 80),
      spend, conversations, metricsState,
      metricsError: metricsState === 'error' ? 'Meta API-аас үзүүлэлт уншиж чадсангүй.' : null,
      costPerConversation: metricsState === 'ok' && spend !== null && conversations > 0 ? spend / conversations : null,
      originalPost: { id: typeof raw.originalPost?.id === 'string' ? raw.originalPost.id.slice(0, 100) : null,
        text: typeof raw.originalPost?.text === 'string' ? raw.originalPost.text.slice(0, 12000) : null,
        url: safeUrl(raw.originalPost?.url) },
      budget: number(raw.budget), budgetBasis: ['daily', 'lifetime'].includes(raw.budgetBasis) ? raw.budgetBasis : null,
      budgetCurrency: /^[A-Z]{3}$/u.test(raw.budgetCurrency ?? '') ? raw.budgetCurrency : context.currency ?? raw.currency ?? null,
      durationDays: Number.isSafeInteger(durationDays) && durationDays > 0 ? durationDays : null,
    };
  }
  function assess(ad, { minSpend, maxCost } = {}) {
    const minimum = number(minSpend), maximum = number(maxCost);
    if (ad.metricsState === 'error') return { poor: false, state: 'error', reasons: ['Meta API алдаа: үр дүнг дүгнэх боломжгүй.'] };
    const spend = number(ad.spend), conversations = number(ad.conversations);
    if (ad.metricsState !== 'ok' || spend === null || !Number.isSafeInteger(conversations)) return { poor: false, state: 'missing', reasons: ['Өгөгдөл дутуу: үр дүнг дүгнэх боломжгүй.'] };
    if (minimum === null || minimum <= 0 || conversations > 0 && (maximum === null || maximum <= 0)) return { poor: false, state: 'insufficient', reasons: ['Шүүлтийн босго тохируулаагүй.'] };
    if (spend < minimum) return { poor: false, state: 'insufficient', reasons: ['Зарцуулалт сонгосон босгод хүрээгүй.'] };
    const reasons = conversations === 0 ? ['Зарцуулалт босгод хүрсэн боловч мессежийн яриа 0 байна.'] : spend / conversations > maximum ? ['Нэг ярианы өртөг сонгосон босгоос өндөр байна.'] : [];
    return { poor: reasons.length > 0, state: reasons.length ? 'poor' : 'healthy', reasons };
  }
  function validateDraft(value) {
    const offer = typeof value?.offer === 'string' ? value.offer.trim() : '';
    if (!offer || offer.length > 4000) throw new Error('Саналыг 1–4000 тэмдэгтэд багтаана уу.');
    const budget = number(value?.budget), durationDays = number(value?.durationDays);
    if (budget === null || budget <= 0 || budget > 1e8) throw new Error('Төсөв 0-ээс их, 100,000,000-аас хэтрэхгүй байна.');
    if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 90) throw new Error('Хугацааг 1–90 бүтэн хоногоор оруулна уу.');
    return { offer, budget, durationDays };
  }
  function change(current, previous) {
    const currentValue=number(current),previousValue=number(previous);
    if(currentValue===null||previousValue===null)return {current:currentValue,previous:previousValue,delta:null,percent:null,state:'missing'};
    return {current:currentValue,previous:previousValue,delta:currentValue-previousValue,percent:previousValue>0?(currentValue-previousValue)/previousValue*100:null,state:previousValue===0?'zero_baseline':'ok'};
  }
  function assessVideo(video,{minReach,minAgeHours=72}={},now=Date.now()){
    const minimum=number(minReach),reach=number(video?.reach),published=Date.parse(video?.publishedAt),observed=Date.parse(video?.observedAt);
    if(reach===null||video?.metricBasis!=='lifetime')return{candidate:false,state:'missing',reason:'Видеоны баталгаатай хэмжүүр алга.'};
    if(minimum===null||minimum<=0||!Number.isFinite(published)||!Number.isFinite(observed)||observed<published||observed>now+300000||observed-published<Math.max(72,minAgeHours)*3600000)return{candidate:false,state:'insufficient',reason:'Босго тохируулаагүй эсвэл 72 цагийн ажиглалт бүрдээгүй.'};
    return {candidate:reach<minimum,state:reach<minimum?'review':'meets_threshold',reason:reach<minimum?'Нийтэлснээс 72+ цагийн дараах lifetime хэмжүүр сонгосон босгоос доогуур; ажилтан шалгана.':'Сонгосон босго хүрсэн.'};
  }
  function weekly(value,page) {
    const bad=()=>{throw new Error('Долоо хоногийн анализын бүтэц эсвэл Page тохирохгүй байна.');};
    const metaWindow=raw=>raw?.metric==='page_total_media_view_unique'&&typeof raw.currentEndAt==='string'&&typeof raw.previousEndAt==='string'&&Number.isFinite(Date.parse(raw.currentEndAt))&&Number.isFinite(Date.parse(raw.previousEndAt))?'Meta native 7 өдрийн window · дууссан '+new Date(raw.currentEndAt).toISOString()+' · өмнөх '+new Date(raw.previousEndAt).toISOString():null;
    if(!value||value.pageId!==page.id||value.externalPageId!==page.external_page_id)bad();
    const paidMissing=value.paidState==='not_connected';if(paidMissing?(value.adAccountId!==null||value.currency!==null):(!/^act_[1-9]\d{0,31}$/u.test(value.adAccountId??'')||!/^[A-Z]{3}$/u.test(value.currency??'')))bad();
    const exactDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
    if(value.status==='pending'){if(!paidMissing||!exactDate(value.current?.period?.since)||!exactDate(value.previous?.period?.since)||value.current.period.until!==null||value.previous.period.until!==null||Date.parse(value.current.period.since)-Date.parse(value.previous.period.since)!==7*86400000)bad();return {status:'pending',pageId:page.id,externalPageId:page.external_page_id,adAccountId:null,currency:null,paidState:'not_connected',current:{period:{since:value.current.period.since,until:null},ads:[]},previous:{period:{since:value.previous.period.since,until:null},ads:[]},videos:[],previousVideos:[],videosState:'not_connected',weekStart:value.current.period.since,reportingTimezone:String(value.reportingTimezone??'').slice(0,100),notes:['Долоо хоногийн эхний бүтэн өдөр хараахан дуусаагүй. Тоо болон өсөлт тооцоогүй.']};}
    const cleanPeriod=period=>{if(!period||!exactDate(period.since)||!exactDate(period.until)||Date.parse(period.until)<Date.parse(period.since)||Date.parse(period.until)-Date.parse(period.since)>6*86400000)bad();return {since:period.since,until:period.until,label:String(period.label??'').slice(0,200)};};
    const cleanWeek=week=>{if(!week||week.adAccountId!==value.adAccountId||week.currency!==value.currency||!Array.isArray(week.ads)||week.ads.length>5000||(paidMissing?(week.complete!==false||week.ads.length!==0):(week.complete!==true||week.nextCursor!==null)))bad();const period=cleanPeriod(week.period),seen=new Set();const ads=week.ads.map(raw=>{if(raw?.pageId!==page.id||raw.externalPageId!==page.external_page_id||seen.has(raw.id))bad();seen.add(raw.id);return normalizeAd(raw,{pageId:page.id,externalPageId:page.external_page_id,pageName:page.name,adAccountId:value.adAccountId,currency:value.currency,period});});return {period,ads,complete:!paidMissing};};
    const current=cleanWeek(value.current),previous=cleanWeek(value.previous);
    const paired=(a,b)=>Date.parse(a.since)-Date.parse(b.since)===7*86400000&&Date.parse(a.until)-Date.parse(a.since)===Date.parse(b.until)-Date.parse(b.since);
    if(!paired(current.period,previous.period))bad();const contentWindow=cleanPeriod(value.contentWindow??current.period),previousContentWindow=cleanPeriod(value.previousContentWindow??previous.period);if(!paired(contentWindow,previousContentWindow))bad();
    const metric=raw=>{if(!raw||!['ok','missing','error','not_connected'].includes(raw.state))bad();const details=raw.metric==='page_total_media_view_unique'?{metric:raw.metric,label:'Facebook давтагдаагүй медиа үзэгч',scope:'including_ads'}:raw.metric==='reach'?{metric:'reach',label:'Instagram хүртээмж',scope:'including_ads'}:{};if(raw.state!=='ok')return {state:raw.state,current:null,previous:null,delta:null,percent:null,...details,reason:({permission_denied:'Meta унших эрх баталгаажаагүй.',page_forbidden:'Page token/холболт тохирохгүй.',rate_limited:'Meta хязгаарт хүрсэн.',timeout:'Унших хугацаа хэтэрсэн.',unsupported:'Энэ хэмжүүр API-д боломжгүй эсвэл дэмжигдээгүй.',connection_unavailable:'Серверийн холболт бэлэн биш.'})[raw.code]??'Хэмжүүрийн баталгаатай өгөгдөл алга.'};const result=change(raw.current,raw.previous);if(result.state==='missing')bad();return {...result,coverage:'ok',...details,windowNote:metaWindow(raw)};};
    if(!['complete','partial','not_connected'].includes(value.videosState)||!Array.isArray(value.videos)||value.videos.length>500||value.videosState==='not_connected'&&value.videos.length)bad();
    const seenVideos=new Set(),cleanVideos=(rows,period)=>{if(!Array.isArray(rows)||rows.length>500)bad();return rows.map(raw=>{if(!raw||!['facebook','instagram'].includes(raw.platform)||typeof raw.id!=='string'||!/^\d+(?:_\d+)?$/u.test(raw.id)||seenVideos.has(raw.platform+':'+raw.id)||!exactDate(raw.publishedDate)||raw.publishedDate<period.since||raw.publishedDate>period.until)bad();seenVideos.add(raw.platform+':'+raw.id);return {id:raw.id,platform:raw.platform,title:String(raw.title??'Видео').slice(0,500),publishedDate:raw.publishedDate,publishedAt:typeof raw.publishedAt==='string'?raw.publishedAt:null,observedAt:typeof raw.observedAt==='string'?raw.observedAt:null,metricBasis:'lifetime',reachMetric:raw.platform==='facebook'?'post_total_media_view_unique':'reach',reach:number(raw.reach),views:number(raw.views)};});};
    const videos=cleanVideos(value.videos,contentWindow),previousVideos=cleanVideos(value.previousVideos??[],previousContentWindow);
    const sum=(rows,key)=>rows.every(ad=>ad.metricsState==='ok'&&number(ad[key])!==null)?rows.reduce((total,ad)=>total+ad[key],0):null;
    const totals=paidMissing?{spend:change(null,null),conversations:change(null,null)}:{spend:change(sum(current.ads,'spend'),sum(previous.ads,'spend')),conversations:change(sum(current.ads,'conversations'),sum(previous.ads,'conversations'))};
    const allowedCoverage=new Set(['complete','partial','api_limited','not_connected','connection_unavailable','permission_denied','page_forbidden','rate_limited','invalid_response','unavailable','timeout','limit','unsupported']);const coverage=Object.fromEntries(['facebook','instagram'].map(platform=>[platform,allowedCoverage.has(value.coverage?.[platform])?value.coverage[platform]:'not_connected']));
    return {status:'ready',pageId:page.id,externalPageId:page.external_page_id,adAccountId:value.adAccountId,currency:value.currency,paidState:paidMissing?'not_connected':'ok',reportingTimezone:typeof value.reportingTimezone==='string'?value.reportingTimezone.slice(0,100):null,adAccountTimezone:typeof value.adAccountTimezone==='string'?value.adAccountTimezone.slice(0,100):null,weekStart:typeof value.weekStart==='string'?value.weekStart:contentWindow.since,contentWindow,previousContentWindow,current,previous,totals,videos,previousVideos,videosState:value.videosState,coverage,facebookReach:metric(value.facebookReach),instagramReach:metric(value.instagramReach),notes:Array.isArray(value.notes)?value.notes.filter(note=>typeof note==='string').slice(0,12).map(note=>note.slice(0,1000)):[]};
  }
  global.MomoBoostModel = Object.freeze({ number, normalizeAd, assess, validateDraft, change, weekly, assessVideo });
})(window);
