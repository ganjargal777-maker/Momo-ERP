import { createMetaDashboardProvider, safeBoostMetaProviderError, BoostMetaProviderError, combineSignals } from './meta-provider.mjs';
import { weeklyAnalysis, calendarPeriods, pendingWeekly } from './weekly-analysis.mjs';
import { createMetaContentProvider } from './content-provider.mjs';

/* MOMO ERP read-only gateway. The ERP employee JWT stays with ERP authorization;
 * the Meta provider uses only explicitly bound server-side Meta credentials. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const EXTERNAL = /^[1-9]\d{0,31}$/u;
const ACCOUNT = /^act_[1-9]\d{0,31}$/u;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
class Failure extends Error { constructor(status, code, message) { super(message); Object.assign(this, { status, code }); } }
const fail = (status, code, message) => { throw new Failure(status, code, message); };
const invalid = () => fail(400, 'invalid_request', 'Бүүстийн хүсэлтийн бүтэц буруу байна.');
const upstreamInvalid = () => fail(502, 'invalid_provider_response', 'Meta-ийн хариуны бүтэц эсвэл Page холболт тохирохгүй байна.');
const numeric = value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e12;
const clean = (value, max) => typeof value === 'string' && value.length <= max ? value : null;

function publicKey(env) {
  const configured = env('SUPABASE_PUBLISHABLE_KEYS');
  if (configured !== undefined) {
    try { const values = JSON.parse(configured); if (object(values) && /^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(values.default ?? '')) return values.default; } catch { /* Configuration error below. */ }
    fail(503, 'connection_unavailable', 'Бүүстийн серверийн холболт хараахан тохируулагдаагүй байна.');
  }
  const value = env('SUPABASE_ANON_KEY');
  if (/^sb_publishable_[A-Za-z0-9_-]{8,512}$/u.test(value ?? '')) return value;
  try {
    const claims = JSON.parse(atob(value.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (claims.role === 'anon') return value;
  } catch { /* Never accept secret/service-role credentials. */ }
  fail(503, 'connection_unavailable', 'Бүүстийн серверийн холболт хараахан тохируулагдаагүй байна.');
}

function allowedOrigins(value) {
  const result = new Set(['https://erp.momoshop.mn']);
  if (value === undefined || value === '') return result;
  for (const origin of String(value).split(',').map(item => item.trim())) {
    try {
      const url = new URL(origin);
      if (url.origin !== origin || url.username || url.password ||
          !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error();
      result.add(origin);
    } catch { fail(503, 'connection_unavailable', 'Бүүстийн Origin тохиргоо буруу байна.'); }
  }
  return result;
}

async function boundedJson(source, limit, signal) {
  const size = source.headers.get('content-length');
  if (size !== null && (!/^\d+$/u.test(size) || Number(size) > limit)) fail(413, 'body_too_large', 'Бүүстийн өгөгдөл хэт их байна.');
  const reader = source.body?.getReader();
  if (!reader) invalid();
  const parts = []; let length = 0;
  const abort = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw signal.reason;
      const { value, done } = await reader.read();
      if (signal.aborted) throw signal.reason;
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel().catch(() => {}); fail(413, 'body_too_large', 'Бүүстийн өгөгдөл хэт их байна.'); }
      parts.push(value);
    }
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { invalid(); }
}

function requestBody(value) {
  if (!object(value) || Object.keys(value).some(key => !['pageId', 'adAccountId', 'cursor', 'action', 'weekStart'].includes(key)) ||
      value.action !== undefined && value.action !== 'weekly-analysis' ||
      value.weekStart !== undefined && (value.action !== 'weekly-analysis' || typeof value.weekStart !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value.weekStart)) ||
      !UUID.test(value.pageId ?? '') || value.adAccountId !== undefined && !ACCOUNT.test(value.adAccountId) ||
      value.cursor !== undefined && value.cursor !== null && value.cursor !== '') invalid();
  return { pageId: value.pageId.toLowerCase(), ...(value.adAccountId === undefined ? {} : { adAccountId: value.adAccountId }), ...(value.action === undefined ? {} : { action: value.action }), ...(value.weekStart === undefined ? {} : { weekStart: value.weekStart }) };
}

function postLink(value) {
  if (value === null || value === undefined || value === '') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com'].includes(url.hostname) || url.username || url.password || url.port) return null;
    // Drop fragments/queries so provider credentials cannot enter the browser.
    return url.origin + url.pathname;
  } catch { return null; }
}

export function normalizeBoostDashboard(value, page, requestedAccount) {
  if (!object(value) || !ACCOUNT.test(value.adAccountId ?? '') || requestedAccount && value.adAccountId !== requestedAccount ||
      !/^[A-Z]{3}$/u.test(value.currency ?? '') || !Array.isArray(value.ads) || value.ads.length > 5000 ||
      value.nextCursor !== null || value.complete !== true || !object(value.period)) upstreamInvalid();
  const period = value.period;
  const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!validDate(period.since) || !validDate(period.until) || period.since > period.until || !clean(period.label, 160)) upstreamInvalid();
  if (value.timezone !== undefined) { try { if (!clean(value.timezone, 100)) upstreamInvalid(); new Intl.DateTimeFormat('en-CA', { timeZone: value.timezone }).format(); } catch { upstreamInvalid(); } }
  const seen = new Set();
  const ads = value.ads.map(row => {
    if (!object(row) || !EXTERNAL.test(row.id ?? '') || seen.has(row.id) || row.pageId !== page.id || row.externalPageId !== page.external_page_id ||
        !clean(row.name, 500) || !clean(row.metaStatus, 80) || !/^[A-Z_]+$/u.test(row.metaStatus) ||
        !numeric(row.spend) || !numeric(row.conversations) || row.conversations !== null && !Number.isSafeInteger(row.conversations) ||
        !['ok', 'missing', 'error'].includes(row.metricsState) || row.metricsState === 'ok' && (row.spend === null || row.conversations === null) ||
        !numeric(row.budget) || row.durationDays !== null && (!Number.isSafeInteger(row.durationDays) || row.durationDays < 1 || row.durationDays > 3660) ||
        !object(row.originalPost) || row.originalPost.id !== null && !/^[1-9]\d{0,31}(?:_[1-9]\d{0,31})?$/u.test(row.originalPost.id ?? '') ||
        row.originalPost.text !== null && clean(row.originalPost.text, 20000) === null) upstreamInvalid();
    seen.add(row.id);
    if (row.budgetBasis !== undefined && row.budgetBasis !== null && !['daily', 'lifetime'].includes(row.budgetBasis)) upstreamInvalid();
    if (row.budgetCurrency !== undefined && row.budgetCurrency !== null && row.budgetCurrency !== value.currency) upstreamInvalid();
    return { id: row.id, name: row.name, pageId: page.id, externalPageId: page.external_page_id, pageName: page.name,
      metaStatus: row.metaStatus, spend: row.spend, conversations: row.conversations, metricsState: row.metricsState,
      ...(row.metricsState === 'error' ? { metricsError: 'Meta API-аас хэмжүүрийг уншиж чадсангүй.' } : {}),
      originalPost: { id: row.originalPost.id, text: row.originalPost.text, url: postLink(row.originalPost.url) },
      budget: row.budget, durationDays: row.durationDays,
      budgetBasis: row.budgetBasis ?? null, budgetCurrency: row.budgetCurrency ?? value.currency };
  });
  return { adAccountId: value.adAccountId, currency: value.currency, ...(value.timezone === undefined ? {} : { timezone: value.timezone }),
    period: { since: period.since, until: period.until, label: period.label }, ads, nextCursor: null, complete: true };
}

export function createBoostDashboardHandler({ createClient, env, fetchImpl = fetch, timeoutMs = 15000, paidTimeoutMs = 4500, now = () => Date.now(), readDashboard, readWeeklyContent } = {}) {
  // Dependency injection is a constructor argument for isolated tests only.
  // No request/environment field can supply a callback or upstream URL.
  const read = typeof readDashboard === 'function' ? readDashboard : createMetaDashboardProvider({ env, fetchImpl, now });
  const readContent = typeof readWeeklyContent === 'function' ? readWeeklyContent : createMetaContentProvider({ env, fetchImpl, now });
  return async function handle(request) {
    const controller = new AbortController(); let timer, origin;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin',
      'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info', 'Access-Control-Allow-Methods': 'POST,OPTIONS' };
    const respond = (status, data) => new Response(JSON.stringify(data), { status, headers });
    try {
      origin = request.headers.get('origin');
      if (origin && !allowedOrigins(env('BOOST_ALLOWED_ORIGINS')).has(origin)) fail(403, 'origin_forbidden', 'Энэ Origin зөвшөөрөгдөөгүй байна.');
      if (origin) headers['Access-Control-Allow-Origin'] = origin;
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST') fail(405, 'method_not_allowed', 'Зөвхөн унших POST хүсэлт зөвшөөрнө.');
      const authorization = request.headers.get('authorization');
      if (!/^Bearer [A-Za-z0-9._~-]{1,4096}$/u.test(authorization ?? '')) fail(401, 'unauthorized', 'Нэвтрэх шаардлагатай.');
      if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) fail(415, 'json_required', 'JSON хүсэлт шаардлагатай.');
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
        const error = new Failure(504, 'provider_timeout', 'Бүүстийн мэдээлэл унших хугацаа хэтэрлээ. Дахин оролдоно уу.');
        controller.abort(error); reject(error);
      }, Math.min(Math.max(timeoutMs, 1), 30000)); });
      const operation = async () => {
        const body = requestBody(await boundedJson(request, 8192, controller.signal));
        const url = env('SUPABASE_URL');
        if (!url) fail(503, 'connection_unavailable', 'ERP холболт хараахан тохируулагдаагүй байна.');
        const key = publicKey(env);
        const client = createClient(url, key, { global: { headers: { Authorization: authorization }, fetch: (input, init) => fetchImpl(input, { ...init, signal: controller.signal }) }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
        const db = async query => { const result = await query; if (result?.error) fail(503, 'authorization_unavailable', 'ERP эрхийн мэдээллийг шалгаж чадсангүй.'); return result?.data; };
        const user = await client.auth.getUser(authorization.slice(7));
        if (user?.error || !UUID.test(user?.data?.user?.id ?? '') || user.data.user.is_anonymous === true) fail(401, 'unauthorized', 'Нэвтрэх шаардлагатай.');
        let actorOrganizationId = null;
        const authorize = async () => {
          const profile = await db(client.from('profiles').select('id,organization_id,status').eq('id', user.data.user.id).single());
          if (!profile || profile.id !== user.data.user.id || !UUID.test(profile.organization_id ?? '') || profile.status !== 'active' ||
              actorOrganizationId !== null && profile.organization_id !== actorOrganizationId) fail(403, 'inactive_profile', 'Идэвхтэй ижил байгууллагын ERP хэрэглэгч шаардлагатай.');
          actorOrganizationId = profile.organization_id;
          if (await db(client.rpc('has_permission', { required_permission: 'social_inbox.read' })) !== true ||
              await db(client.rpc('can_access_social_page', { target_page: body.pageId, required_action: 'read' })) !== true) fail(403, 'page_forbidden', 'Энэ Page-ийн мэдээлэл харах эрхгүй байна.');
          const page = await db(client.rpc('get_social_page_context', { target_page: body.pageId, required_action: 'read' }));
          if (!object(page) || page.id !== body.pageId || page.organization_id !== profile.organization_id || page.is_active !== true || !EXTERNAL.test(page.external_page_id ?? '')) fail(403, 'page_forbidden', 'Page-ийн байгууллага эсвэл холболт тохирохгүй байна.');
          // Context deliberately omits the display name; the safe registry RPC
          // supplies it without exposing facebook_pages credential/settings.
          const registry = await db(client.rpc('list_social_page_registry'));
          const matches = Array.isArray(registry) ? registry.filter(item => item?.id === page.id) : [];
          if (matches.length !== 1 || matches[0].organization_id !== profile.organization_id || matches[0].external_page_id !== page.external_page_id ||
              matches[0].is_active !== true || !clean(matches[0].name, 500)) fail(403, 'page_forbidden', 'Page-ийн нэр эсвэл эрхтэй холболтыг баталгаажуулж чадсангүй.');
          return { ...page, name: matches[0].name };
        };
        const page = await authorize();
        if (body.action === 'weekly-analysis') {
          // The organization reporting zone is server-owned, distinct from the
          // ad account's zone. Clients select only a bounded ISO Monday.
          const timezone = env('BOOST_CONTENT_REPORTING_TIMEZONE') ?? 'Asia/Ulaanbaatar';
          try { if (!clean(timezone,100)) throw new Error(); new Intl.DateTimeFormat('en-CA',{timeZone:timezone}).format(); } catch { fail(503,'connection_unavailable','Тайлангийн цагийн бүс тохируулагдаагүй.'); }
          let windows;try { windows = calendarPeriods(timezone,now(),body.weekStart); } catch { invalid(); }
          const checkBinding = current => { if (current.external_page_id !== page.external_page_id) fail(409,'page_binding_changed','Page холболт өөрчлөгдсөн тул дахин ачаална уу.'); };
          if (windows.status === 'pending') { const current=await authorize();checkBinding(current);return respond(200,{ok:true,data:pendingWeekly(current,windows)}); }
          let dashboard,previous,paidError=null,paidTimer;
          const paidController=new AbortController(),paidSignal=combineSignals([controller.signal,paidController.signal]);
          const livePaid=()=>{if(paidSignal.signal.aborted)throw new BoostMetaProviderError('provider_timeout');};
          try {
            const attempt=async()=>{livePaid();let current=await read({page,adAccountId:body.adAccountId,signal:paidSignal.signal,calendarWeek:true,...(body.weekStart===undefined?{}:{weekStart:body.weekStart})});livePaid();if(current?.pending)throw new BoostMetaProviderError('connection_unavailable');current=normalizeBoostDashboard(current,page,body.adAccountId);const checked=await authorize();livePaid();checkBinding(checked);const prior=await read({page:checked,adAccountId:current.adAccountId,signal:paidSignal.signal,weekOffset:1,calendarWeek:true,...(body.weekStart===undefined?{}:{weekStart:body.weekStart})});livePaid();return {current,prior:normalizeBoostDashboard(prior,checked,current.adAccountId)};};
            const timeout=new Promise((_,reject)=>{paidTimer=setTimeout(()=>{paidController.abort();reject(new BoostMetaProviderError('provider_timeout'));},Math.min(Math.max(paidTimeoutMs,1),Math.max(1,timeoutMs*0.4)));});
            const result=await Promise.race([attempt(),timeout]);dashboard=result.current;previous=result.prior;
          } catch(error) {
            if(error instanceof Failure&&['authorization_unavailable','inactive_profile','page_forbidden','page_binding_changed'].includes(error.code))throw error;
            paidError=safeBoostMetaProviderError(error).code;
            const unknown=period=>({adAccountId:null,currency:null,timezone:null,period,ads:[],nextCursor:null,complete:false,paidState:'not_connected'});
            dashboard=unknown(windows.current);previous=unknown(windows.previous);
          } finally {clearTimeout(paidTimer);paidController.abort();paidSignal.cleanup();}
          const checked=await authorize();checkBinding(checked);if(controller.signal.aborted)throw controller.signal.reason;
          let content;try { content=await readContent({page:checked,currentPeriod:windows.current,previousPeriod:windows.previous,timezone,calendarWeek:true,weekStart:windows.weekStart,signal:controller.signal}); } catch { content=null; }
          const current=await authorize();checkBinding(current);if(controller.signal.aborted)throw controller.signal.reason;
          let data;try{data=weeklyAnalysis(dashboard,previous,current,content,windows);}catch{upstreamInvalid();}
          if(paidError)data.notes.push('Зарын account/эрх/хугацаа баталгаажаагүй тул paid дүн болон валют тодорхойгүй. Контентын эрхийг тусад нь шалгасан.');
          return respond(200,{ok:true,data});
        }
        let dashboard;try { dashboard=await read({page,adAccountId:body.adAccountId,signal:controller.signal}); }catch(error){const safe=safeBoostMetaProviderError(error);fail(safe.status,safe.code,safe.message);}
        const currentPage = await authorize();
        if (currentPage.external_page_id !== page.external_page_id) fail(409, 'page_binding_changed', 'Page холболт өөрчлөгдсөн тул дахин ачаална уу.');
        const data = normalizeBoostDashboard(dashboard, currentPage, body.adAccountId);
        if (controller.signal.aborted) throw controller.signal.reason;
        return respond(200, { ok: true, data });
      };
      return await Promise.race([operation(), timeout]);
    } catch (error) {
      const known = error instanceof Failure;
      return respond(known ? error.status : 503, { ok: false, error: { code: known ? error.code : 'connection_unavailable', message: known ? error.message : 'Бүүстийн мэдээллийг одоогоор уншиж чадсангүй.' } });
    } finally { clearTimeout(timer); controller.abort(); }
  };
}
