/* Reuses the authorized Boost gateway. Missing content grants are never zeros. */
const unavailable = () => ({ state: 'not_connected', current: null, previous: null });
const day = value => Date.parse(value + 'T00:00:00Z');
const count = value => value === null || Number.isSafeInteger(value) && value >= 0 && value < 1e12;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const invalid = () => { throw new Error('Invalid weekly observations'); };
export function calendarPeriods(timezone, timestamp, weekStart) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(timestamp));
  const get=key=>parts.find(part=>part.type===key)?.value,today=`${get('year')}-${get('month')}-${get('day')}`,todayAt=day(today);
  const elapsed=(new Date(todayAt).getUTCDay()+6)%7,monday=todayAt-elapsed*86400000;
  if(weekStart!==undefined&&(typeof weekStart!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(weekStart)||!Number.isFinite(day(weekStart))||new Date(day(weekStart)).toISOString().slice(0,10)!==weekStart||new Date(day(weekStart)).getUTCDay()!==1||day(weekStart)>monday||monday-day(weekStart)>70*86400000))invalid();
  const start=weekStart===undefined?monday:day(weekStart),days=start===monday?elapsed:7;
  const fmt=value=>new Date(value).toISOString().slice(0,10),period=offset=>({since:fmt(start-offset*7*86400000),until:days?fmt(start-offset*7*86400000+(days-1)*86400000):null,days,label:days===7?'Бүтэн хуанлийн долоо хоног':days?'Долоо хоногийн дууссан өдрүүд':'Эхний бүтэн өдөр хүлээгдэж байна'});
  return {timezone,weekStart:fmt(start),status:days?'ready':'pending',current:period(0),previous:period(1),cutoff:'last_completed_day'};
}
export function pendingWeekly(page,periods){return {pageId:page.id,externalPageId:page.external_page_id,status:'pending',weekStart:periods.weekStart,reportingTimezone:periods.timezone,paidState:'not_connected',adAccountId:null,currency:null,current:{period:periods.current,ads:[],complete:false},previous:{period:periods.previous,ads:[],complete:false},videos:[],previousVideos:[],videosState:'not_connected',facebookReach:unavailable(),instagramReach:unavailable(),notes:['Энэ хуанлийн долоо хоногийн эхний бүтэн өдөр хараахан дуусаагүй. Тоо, өсөлт, төсөөлөл гаргаагүй.']};}
function validPeriods(current,previous){return current&&previous&&Number.isFinite(day(current.since))&&Number.isFinite(day(current.until))&&Number.isFinite(day(previous.since))&&Number.isFinite(day(previous.until))&&day(current.until)>=day(current.since)&&day(current.until)-day(current.since)<=6*86400000&&day(current.until)-day(current.since)===day(previous.until)-day(previous.since)&&day(current.since)-day(previous.since)===7*86400000;}
export function weeklyAnalysis(current, previous, page, content = null, contentPeriods = null) {
  if (current.adAccountId !== previous.adAccountId || current.currency !== previous.currency ||
      !validPeriods(current.period,previous.period)) invalid();
  const paidMissing=current.paidState==='not_connected';
  if(paidMissing&&(current.adAccountId!==null||current.currency!==null||current.ads?.length!==0||previous.ads?.length!==0||current.complete!==false||previous.complete!==false))invalid();
  const expectedContent=contentPeriods??{current:current.period,previous:previous.period,timezone:current.timezone??null,weekStart:current.period.since};
  const result = { pageId: page.id, externalPageId: page.external_page_id,
    adAccountId: current.adAccountId, currency: current.currency,
    current, previous, paidState:paidMissing?'not_connected':'ok',paidReason:paidMissing?'Зарын баталгаатай холболт/эрх эсвэл хугацаа бүрдээгүй; paid дүнг тооцоогүй.':null,status:'ready',weekStart:expectedContent.weekStart??expectedContent.current.since,reportingTimezone:expectedContent.timezone??null,adAccountTimezone:current.timezone??null,contentWindow:expectedContent.current,previousContentWindow:expectedContent.previous,videos: [], previousVideos: [], videosState: 'not_connected',
    facebookReach: unavailable(), instagramReach: unavailable(),
    notes: ['Зарын нэр, пост нь ERP бараатай баталгаатай холбогдоогүй. Барааны борлуулалт гэж тооцохгүй.',
      'Facebook/Instagram нийт хүртээмж нь зарын хүртээмжтэй адил хэмжүүр биш.',
      'Нийтэлсэн видео болон органик хүртээмжийн баталгаатай холболт хараахан тохируулагдаагүй.'] };
  // The optional server provider returns null without a configured Page binding.
  // Test dependency injection cannot be selected by a browser/environment URL.
  if (content !== null) {
    if (!object(content) || content.pageId !== page.id || content.externalPageId !== page.external_page_id ||
        content.since !== expectedContent.current.since || content.until !== expectedContent.current.until ||
        content.previousSince !== expectedContent.previous.since || content.previousUntil !== expectedContent.previous.until ||
        !['complete', 'partial', 'not_connected'].includes(content.videosState) || !Array.isArray(content.videos) || content.videos.length > 500) invalid();
    const metric = value => {
      if (!object(value) || !['ok', 'missing', 'error', 'not_connected'].includes(value.state) || !count(value.current) || !count(value.previous) ||
          value.state === 'ok' && (value.current === null || value.previous === null)) invalid();
      const details = value.metric === 'page_total_media_view_unique' ? { metric: value.metric, label: 'Facebook давтагдаагүй медиа үзэгч', scope: 'including_ads', basis: 'meta_week' }
        : value.metric === 'reach' ? { metric: 'reach', label: 'Instagram хүртээмж', scope: 'including_ads', basis: 'range_total_value' } : {};
      if (['connection_unavailable','permission_denied','page_forbidden','rate_limited','timeout','unsupported','missing_data','invalid_response'].includes(value.code)) details.code = value.code;
      if(value.metric==='page_total_media_view_unique')for(const key of['currentEndAt','previousEndAt'])if(typeof value[key]==='string'&&value[key].length<50&&Number.isFinite(Date.parse(value[key])))details[key]=new Date(value[key]).toISOString();
      return { state: value.state, current: value.state === 'ok' ? value.current : null, previous: value.state === 'ok' ? value.previous : null, ...details };
    };
    const seen = new Set();
    const videos = (rows, period) => {
      if (!Array.isArray(rows) || rows.length > 500) invalid();
      return rows.map(row => {
      if (!object(row) || row.pageId !== page.id || row.externalPageId !== page.external_page_id || !['facebook', 'instagram'].includes(row.platform) || typeof row.id !== 'string' || !/^[1-9]\d{0,31}(?:_[1-9]\d{0,31})?$/u.test(row.id) ||
          seen.has(row.platform + ':' + row.id) || typeof row.title !== 'string' || row.title.length > 500 ||
          typeof row.publishedAt !== 'string' || !Number.isFinite(Date.parse(row.publishedAt)) ||
          typeof row.publishedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(row.publishedDate) ||
          row.publishedDate < period.since || row.publishedDate > period.until ||
          new Date(day(row.publishedDate)).toISOString().slice(0, 10) !== row.publishedDate ||
          !count(row.reach) || !count(row.views)) invalid();
      seen.add(row.platform + ':' + row.id);
      const observedAt = typeof row.observedAt === 'string' && Number.isFinite(Date.parse(row.observedAt)) ? row.observedAt : null;
      return { id: row.id, platform: row.platform, title: row.title, publishedAt: row.publishedAt, publishedDate: row.publishedDate, reach: row.reach, views: row.views, observedAt, metricBasis: 'lifetime', reachMetric: row.platform === 'facebook' ? 'post_total_media_view_unique' : 'reach', viewsMetric: row.platform === 'facebook' ? 'post_media_view' : 'views' };
    }); };
    result.videos = videos(content.videos, expectedContent.current);
    result.previousVideos = videos(content.previousVideos ?? [], expectedContent.previous);
    if (content.videosState === 'not_connected' && (result.videos.length || result.previousVideos.length)) invalid();
    result.videosState = content.videosState;
    result.facebookReach = metric(content.facebookReach); result.instagramReach = metric(content.instagramReach);
    result.notes = result.notes.slice(0, 2).concat(Array.isArray(content.notes) ? content.notes.filter(note => typeof note === 'string').slice(0, 8).map(note => note.slice(0, 1000)) : []);
    const allowedCoverage = new Set(['complete','partial','api_limited','not_connected','connection_unavailable','permission_denied','page_forbidden','rate_limited','invalid_response','unavailable','timeout','limit','unsupported']);
    if (object(content.coverage)) result.coverage = Object.fromEntries(['facebook','instagram'].map(key => [key, allowedCoverage.has(content.coverage[key]) ? content.coverage[key] : 'not_connected']));
  }
  return result;
}
