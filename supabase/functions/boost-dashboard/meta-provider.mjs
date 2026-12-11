/* Read-only Marketing API provider for the existing ERP Edge runtime.
 * Web APIs only: no Node imports, filesystem, OAuth exchange or Meta mutations.
 * The authorized gateway supplies Page context; credentials are server bindings.
 * BOOST_META_BINDINGS_JSON is an array of exact {organizationId,pageId,
 * externalPageId,adAccountId,tokenSecretName,expiresAt} objects. expiresAt is an
 * integer Unix timestamp in milliseconds. Alternatively replace expiresAt with
 * expiryMode:'meta': META_APP_ID is then required, and Meta verifies token type,
 * app, grants and both expiry fields on every read. Explicit Meta zero differs
 * from missing expiry. META_GRAPH_VERSION defaults to v26.0; only vN.N is valid.
 * tokenSecretName matches BOOST_META_ACCESS_TOKEN_[A-Z0-9_]+. Tokens and common
 * META_APP_SECRET stay in server secrets. Several accounts for one Page require
 * explicit adAccountId; no account/owner is guessed. */
import { calendarPeriods } from './weekly-analysis.mjs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ID = /^[1-9]\d{0,31}$/u;
const ACCOUNT = /^act_[1-9]\d{0,31}$/u;
const TOKEN_REFERENCE = /^BOOST_META_ACCESS_TOKEN_[A-Z0-9_]{1,80}$/u;
const GRAPH_VERSION = /^v[1-9]\d{0,2}\.\d{1,2}$/u;
const MAX_TOKEN_TIMESTAMP_SECONDS = 253402300799; // Latest representable year 9999.
const MAX_BODY = 2 * 1024 * 1024;
const MAX_ROWS = 10000;
const MESSAGES = Object.freeze({
  connection_unavailable: [503, 'Meta унших серверийн баталгаатай холболт хараахан тохируулагдаагүй байна.'],
  page_forbidden: [403, 'Энэ Page-ийн баталгаатай Meta холболт тохирохгүй байна.'],
  account_forbidden: [403, 'Энэ Page-д сонгосон Meta зарын данс зөвшөөрөгдөөгүй байна.'],
  account_required: [409, 'Энэ Page-ийн Meta зарын дансыг сонгох шаардлагатай.'],
  provider_permission_denied: [403, 'Одоогийн Meta холболтын унших эрх эсвэл хугацааг шалгана уу.'],
  provider_unavailable: [502, 'Meta унших үйлчилгээ одоогоор боломжгүй байна.'],
  provider_timeout: [504, 'Meta мэдээлэл унших хугацаа хэтэрсэн эсвэл хүсэлт цуцлагдсан.'],
  invalid_provider_response: [502, 'Meta-ийн хариуны өгөгдлийг баталгаажуулж чадсангүй.'],
  inventory_incomplete: [503, 'Meta зарын бүрэн жагсаалтыг баталгаажуулж чадсангүй.'],
});
export const BOOST_CONVERSATION_ACTION = 'onsite_conversion.messaging_conversation_started_7d';
export class BoostMetaProviderError extends Error {
  constructor(code) {
    const key = Object.hasOwn(MESSAGES, code) ? code : 'provider_unavailable';
    super(MESSAGES[key][1]); this.name = 'BoostMetaProviderError'; this.code = key; this.status = MESSAGES[key][0];
  }
}
export function safeBoostMetaProviderError(error) {
  const code = error instanceof BoostMetaProviderError && Object.hasOwn(MESSAGES, error.code) ? error.code : 'provider_unavailable';
  return { status: MESSAGES[code][0], code, message: MESSAGES[code][1] };
}
// Shared only by the optional read-only content adapter, never by a request URL.
export { combineSignals, boundedJson, redact };
const fail = code => { throw new BoostMetaProviderError(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max) => typeof value === 'string' && value.length <= max;
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : null;
const redact = (value, secrets) => {
  if (typeof value === 'string') return secrets.reduce((result, secret) => result.replaceAll(secret, '[REDACTED]'), value);
  if (Array.isArray(value)) return value.map(item => redact(item, secrets));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item, secrets)]));
  return value;
};
const amount = value => typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value) && Number.isFinite(Number(value)) && Number(value) < 1e12 ? Number(value) : null;
const date = value => {
  if (!string(value, 10) || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  try { return new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value; } catch { return false; }
};
// Meta's budget offsets differ from ISO minor digits. Unknown offsets stay null.
const OFFSET_ONE = new Set('CLP COP CRC HUF ISK IDR JPY KRW PYG TWD VND'.split(' '));
const OFFSET_HUNDRED = new Set('DZD ARS AUD BHD BDT BOB BGN BRL GBP CAD CNY HRK CZK DKK EGP EUR GTQ HNL HKD INR ILS JOD KES LVL LTL MOP MYR MXN NZD NIO NGN NOK PKR PEN PHP PLN QAR RON RUB SAR RSD SGD SKK ZAR SEK CHF THB TRY AED UAH USD UYU VEF FBZ VES'.split(' '));

function configuration(env, page, requestedAccount, now) {
  if (!object(page) || !UUID.test(page.id ?? '') || !UUID.test(page.organization_id ?? '') || !ID.test(page.external_page_id ?? '') ||
      page.is_active !== true || typeof page.name !== 'string' || !page.name.trim() || page.name.length > 500) fail('page_forbidden');
  if (requestedAccount !== undefined && !ACCOUNT.test(requestedAccount)) fail('account_forbidden');
  const raw = env('BOOST_META_BINDINGS_JSON');
  if (!string(raw, 1024 * 1024) || !raw) fail('connection_unavailable');
  let bindings;
  try { bindings = JSON.parse(raw); } catch { fail('connection_unavailable'); }
  if (!Array.isArray(bindings) || !bindings.length || bindings.length > 1000) fail('connection_unavailable');
  const commonKeys = ['organizationId', 'pageId', 'externalPageId', 'adAccountId', 'tokenSecretName'];
  const seen = new Set();
  for (const binding of bindings) {
    const metaExpiry = object(binding) && binding.expiryMode === 'meta';
    const keys = [...commonKeys, metaExpiry ? 'expiryMode' : 'expiresAt'];
    if (!object(binding) || Object.keys(binding).length !== keys.length || Object.keys(binding).some(key => !keys.includes(key)) ||
        !UUID.test(binding.organizationId ?? '') || !UUID.test(binding.pageId ?? '') || !ID.test(binding.externalPageId ?? '') ||
        !ACCOUNT.test(binding.adAccountId ?? '') || !TOKEN_REFERENCE.test(binding.tokenSecretName ?? '') ||
        !metaExpiry && (!Number.isSafeInteger(binding.expiresAt) || binding.expiresAt < 1)) fail('connection_unavailable');
    const key = [binding.organizationId.toLowerCase(), binding.pageId.toLowerCase(), binding.adAccountId].join('/');
    if (seen.has(key)) fail('connection_unavailable'); seen.add(key);
  }
  const available = bindings.filter(item => item.organizationId.toLowerCase() === page.organization_id.toLowerCase() && item.pageId.toLowerCase() === page.id.toLowerCase() && item.externalPageId === page.external_page_id);
  if (!available.length) fail('connection_unavailable');
  const matching = available.filter(item => requestedAccount === undefined || item.adAccountId === requestedAccount);
  if (!matching.length) fail('account_forbidden'); if (matching.length !== 1) fail('account_required');
  const binding = matching[0];
  if (binding.expiryMode !== 'meta' && binding.expiresAt <= now) fail('connection_unavailable');
  const token = env(binding.tokenSecretName), appSecret = env('META_APP_SECRET');
  if (!string(token, 8192) || token.length < 8 || /[\s\u0000-\u001f\u007f]/u.test(token) ||
      !string(appSecret, 4096) || appSecret.length < 8 || /[\u0000-\u001f\u007f]/u.test(appSecret)) fail('connection_unavailable');
  const version = env('META_GRAPH_VERSION') ?? 'v26.0';
  if (typeof version !== 'string' || !GRAPH_VERSION.test(version)) fail('connection_unavailable');
  const appId = binding.expiryMode === 'meta' ? env('META_APP_ID') : null;
  if (binding.expiryMode === 'meta' && (typeof appId !== 'string' || !ID.test(appId))) fail('connection_unavailable');
  return { adAccountId: binding.adAccountId, token, appSecret, expiresAt: binding.expiresAt ?? null,
    expiryMode: binding.expiryMode ?? 'finite', version, appId, appAccessToken: appId ? `${appId}|${appSecret}` : null };
}

function verifiedTokenDeadline(envelope, appId, now) {
  const data = envelope?.data;
  if (!object(data)) fail('invalid_provider_response');
  if (data.is_valid !== true || data.app_id !== appId || !['USER', 'SYSTEM_USER'].includes(data.type)) fail('provider_permission_denied');
  if (!Array.isArray(data.scopes) || data.scopes.length > 1000 || data.scopes.some(scope => !string(scope, 200)) ||
      !data.scopes.some(scope => scope === 'ads_read' || scope === 'ads_management')) fail('provider_permission_denied');
  // Meta uses Unix seconds. Missing/unknown values are not "never expires".
  for (const key of ['expires_at', 'data_access_expires_at']) if (!Number.isSafeInteger(data[key]) || data[key] < 0 || data[key] > MAX_TOKEN_TIMESTAMP_SECONDS) fail('invalid_provider_response');
  const positive = [data.expires_at, data.data_access_expires_at].filter(value => value > 0);
  const deadline = positive.length ? Math.min(...positive) * 1000 : null;
  if (!Number.isFinite(now) || deadline !== null && deadline <= now) fail('provider_permission_denied');
  return deadline;
}

function combineSignals(signals) {
  const controller = new AbortController(), listeners = [];
  for (const signal of signals.filter(Boolean)) {
    const abort = () => controller.abort(new BoostMetaProviderError('provider_timeout'));
    if (signal.aborted) { abort(); break; }
    signal.addEventListener('abort', abort, { once: true }); listeners.push([signal, abort]);
  }
  return { signal: controller.signal, cleanup: () => listeners.forEach(([signal, abort]) => signal.removeEventListener('abort', abort)) };
}

async function boundedJson(response, signal) {
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:;|$)/iu.test(response.headers.get('content-type') ?? '')) fail('invalid_provider_response');
  const size = response.headers.get('content-length');
  if (size !== null && (!/^\d+$/u.test(size) || Number(size) > MAX_BODY)) fail('invalid_provider_response');
  const reader = response.body?.getReader(); if (!reader) fail('invalid_provider_response');
  const parts = []; let length = 0;
  const abort = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (signal.aborted) fail('provider_timeout');
      const part = await reader.read();
      if (signal.aborted) fail('provider_timeout'); if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_BODY) { await reader.cancel().catch(() => {}); fail('invalid_provider_response'); }
      parts.push(part.value);
    }
    const buffer = new Uint8Array(length); let offset = 0;
    for (const part of parts) { buffer.set(part, offset); offset += part.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); } catch { fail('invalid_provider_response'); }
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
}

function periodFor(timezone, now, weekOffset = 0) {
  if (![0, 1].includes(weekOffset)) fail('invalid_provider_response');
  if (typeof timezone !== 'string' || timezone.length > 100 || !timezone) fail('invalid_provider_response');
  let today;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
    const get = type => parts.find(part => part.type === type)?.value;
    today = `${get('year')}-${get('month')}-${get('day')}`;
  } catch { fail('invalid_provider_response'); }
  if (!date(today)) fail('invalid_provider_response');
  const midnight = Date.parse(today + 'T00:00:00.000Z') - weekOffset * 7 * 86400000;
  return { since: new Date(midnight - 7 * 86400000).toISOString().slice(0, 10), until: new Date(midnight - 86400000).toISOString().slice(0, 10), label: `${weekOffset === 1 ? 'Өмнөх' : 'Сүүлийн'} 7 бүтэн өдөр · ${timezone}` };
}

function creativePage(creative) {
  if (!object(creative)) return null;
  const story = creative.effective_object_story_id || creative.object_story_id;
  const storyPage = typeof story === 'string' ? /^([1-9]\d{0,31})_([1-9]\d{0,31})$/u.exec(story)?.[1] : undefined;
  const candidates = [creative.actor_id, creative.object_story_spec?.page_id, storyPage].filter(value => value !== undefined && value !== null && value !== '');
  if (!candidates.length || candidates.some(value => typeof value !== 'string' || !ID.test(value)) || new Set(candidates).size !== 1) return null;
  return candidates[0];
}

function normalizeAd(ad, page, currency, metrics, failed, period) {
  const rows = metrics.filter(row => row.ad_id === ad.id), row = rows.length === 1 ? rows[0] : null;
  const actions = row?.actions?.filter(action => action.action_type === BOOST_CONVERSATION_ACTION) ?? [];
  const rawConversations = actions.length === 1 ? amount(actions[0].value) : null;
  const invalid = failed || rows.length > 1 || actions.length > 1 || row && (row.date_start !== period.since || row.date_stop !== period.until) ||
    rawConversations !== null && !Number.isSafeInteger(rawConversations);
  const spend = !invalid && row?.spend !== undefined ? amount(row.spend) : null;
  const conversations = !invalid ? rawConversations : null;
  const metricsState = invalid ? 'error' : spend !== null && conversations !== null ? 'ok' : 'missing';
  const creative = ad.creative, rawStory = creative.effective_object_story_id || creative.object_story_id;
  const storyId = typeof rawStory === 'string' && new RegExp(`^${page.external_page_id}_[1-9]\\d{0,31}$`, 'u').test(rawStory) ? rawStory : null;
  const storyText = creative.object_story_spec?.link_data?.message ?? creative.object_story_spec?.video_data?.message ?? creative.body;
  const daily = amount(ad.adset?.daily_budget), lifetime = amount(ad.adset?.lifetime_budget);
  const budgetBasis = lifetime !== null && lifetime > 0 ? 'lifetime' : daily !== null ? 'daily' : lifetime !== null ? 'lifetime' : null;
  const rawBudget = budgetBasis === 'lifetime' ? lifetime : budgetBasis === 'daily' ? daily : null;
  const offset = OFFSET_ONE.has(currency) ? 1 : OFFSET_HUNDRED.has(currency) ? 100 : null;
  const start = typeof ad.adset?.start_time === 'string' ? Date.parse(ad.adset.start_time) : NaN;
  const end = typeof ad.adset?.end_time === 'string' ? Date.parse(ad.adset.end_time) : NaN;
  const duration = Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.ceil((end - start) / 86400000) : null;
  return { id: ad.id, name: ad.name.slice(0, 500) || 'Нэргүй зар', pageId: page.id, externalPageId: page.external_page_id, pageName: page.name,
    metaStatus: ad.effective_status, spend, conversations, metricsState,
    ...(invalid ? { metricsError: 'Meta API-аас хэмжүүрийг бүрэн баталгаажуулж чадсангүй.' } : {}),
    originalPost: { id: storyId, text: text(storyText, 12000), url: storyId ? `https://www.facebook.com/${storyId}` : null },
    budget: offset && rawBudget !== null ? rawBudget / offset : null, budgetBasis, budgetCurrency: currency,
    durationDays: duration !== null && duration >= 1 && duration <= 3660 ? duration : null };
}

function validAd(row) {
  if (!object(row) || !ID.test(row.id ?? '') || typeof row.name !== 'string' || row.name.length > 20000 ||
      typeof row.effective_status !== 'string' || !/^[A-Z_]{1,80}$/u.test(row.effective_status) ||
      row.creative !== undefined && !object(row.creative) || row.adset !== undefined && !object(row.adset)) fail('invalid_provider_response');
  if (row.creative) {
    const creative = row.creative;
    for (const key of ['body', 'object_story_id', 'effective_object_story_id']) if (creative[key] !== undefined && typeof creative[key] !== 'string') fail('invalid_provider_response');
    if (creative.object_story_spec !== undefined && !object(creative.object_story_spec)) fail('invalid_provider_response');
    for (const key of ['link_data', 'video_data']) {
      const value = creative.object_story_spec?.[key];
      if (value !== undefined && (!object(value) || value.message !== undefined && typeof value.message !== 'string')) fail('invalid_provider_response');
    }
  }
  if (row.adset) {
    for (const key of ['daily_budget', 'lifetime_budget']) if (row.adset[key] !== undefined && amount(row.adset[key]) === null) fail('invalid_provider_response');
    for (const key of ['start_time', 'end_time']) if (row.adset[key] !== undefined && typeof row.adset[key] !== 'string') fail('invalid_provider_response');
  }
  return row;
}

function validInsight(row) {
  if (!object(row) || !ID.test(row.ad_id ?? '') || !date(row.date_start) || !date(row.date_stop) || row.date_start > row.date_stop ||
      row.spend !== undefined && amount(row.spend) === null || row.actions !== undefined && (!Array.isArray(row.actions) || row.actions.length > 1000)) fail('invalid_provider_response');
  for (const action of row.actions ?? []) if (!object(action) || !string(action.action_type, 200) || amount(action.value) === null) fail('invalid_provider_response');
  return row;
}

export function createMetaDashboardProvider({ env, fetchImpl = fetch, now = () => Date.now(), signal: providerSignal, timeoutMs = 12000, perCallTimeoutMs = 5000 } = {}) {
  return async function readMetaDashboard({ page, adAccountId, signal: requestSignal, weekOffset = 0, calendarWeek = false, weekStart } = {}) {
    const controller = new AbortController();
    const joined = combineSignals([providerSignal, requestSignal, controller.signal]);
    const totalMs = Number.isFinite(timeoutMs) ? Math.min(Math.max(timeoutMs, 1), 12000) : 12000;
    const callMs = Number.isFinite(perCallTimeoutMs) ? Math.min(Math.max(perCallTimeoutMs, 1), 5000, totalMs) : Math.min(5000, totalMs);
    let timer;
    const deadline = new Promise((_, reject) => {
      const abort = () => reject(new BoostMetaProviderError('provider_timeout'));
      joined.signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => controller.abort(), totalMs);
      if (joined.signal.aborted) abort();
    });
    try {
      const operation = async () => {
        if (joined.signal.aborted) fail('provider_timeout');
        if (![0, 1].includes(weekOffset)) fail('invalid_provider_response');
        if (typeof env !== 'function' || typeof now !== 'function') fail('connection_unavailable');
        const timestamp = now(); if (!Number.isFinite(timestamp)) fail('connection_unavailable');
        const config = configuration(env, page, adAccountId, timestamp);
        const key = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(config.appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const signature = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(config.token));
        const proof = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
        if (joined.signal.aborted) fail('provider_timeout');
        const get = async (path, params = {}) => {
          if (joined.signal.aborted) fail('provider_timeout');
          const debugging = path === 'debug_token' && config.expiryMode === 'meta';
          if (!debugging && path !== 'me/adaccounts' && path !== config.adAccountId && path !== config.adAccountId + '/ads' && path !== config.adAccountId + '/insights') fail('provider_permission_denied');
          const callController = new AbortController(), call = combineSignals([joined.signal, callController.signal]); let callTimer;
          const callTimeout = new Promise((_, reject) => {
            const abort = () => reject(new BoostMetaProviderError('provider_timeout'));
            call.signal.addEventListener('abort', abort, { once: true });
            callTimer = setTimeout(() => callController.abort(), callMs);
            if (call.signal.aborted) abort();
          });
          try {
            const request = async () => {
              const url = new URL('https://graph.facebook.com/' + config.version + '/' + path);
              for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
              if (debugging) url.searchParams.set('input_token', config.token);
              else url.searchParams.set('appsecret_proof', proof);
              let response;
              try { response = await fetchImpl(url, { method: 'GET', headers: { Authorization: 'Bearer ' + (debugging ? config.appAccessToken : config.token), Accept: 'application/json' }, signal: call.signal, redirect: 'error', cache: 'no-store' }); }
              catch { if (call.signal.aborted) fail('provider_timeout'); fail('provider_unavailable'); }
              if (call.signal.aborted) fail('provider_timeout');
              if (response.status === 401 || response.status === 403) fail('provider_permission_denied');
              if (response.status === 429) fail('provider_unavailable');
              let body;
              try { body = await boundedJson(response, call.signal); }
              catch (error) { if (call.signal.aborted) fail('provider_timeout'); if (!response.ok) fail('provider_unavailable'); throw error; }
              if (call.signal.aborted) fail('provider_timeout');
              if (!object(body)) fail('invalid_provider_response');
              if (body.error !== undefined) fail([10, 190, 200].includes(body.error?.code) ? 'provider_permission_denied' : 'provider_unavailable');
              if (!response.ok) fail('provider_unavailable');
              return body;
            };
            return await Promise.race([request(), callTimeout]);
          } finally { clearTimeout(callTimer); callController.abort(); call.cleanup(); }
        };
        const tokenDeadline = config.expiryMode === 'meta'
          ? verifiedTokenDeadline(await get('debug_token'), config.appId, now())
          : config.expiresAt;
        const list = async (path, params, validate) => {
          const rows = [], cursors = new Set(); let after;
          for (let index = 0; index < 100; index++) {
            if (joined.signal.aborted) fail('provider_timeout');
            const body = await get(path, { ...params, limit: '100', ...(after ? { after } : {}) });
            if (!Array.isArray(body.data) || body.data.length > 1000) fail('invalid_provider_response');
            rows.push(...body.data.map(validate));
            if (rows.length > MAX_ROWS) fail('inventory_incomplete');
            if (body.paging !== undefined && !object(body.paging)) fail('invalid_provider_response');
            if (body.paging?.next === undefined || body.paging.next === '') return rows;
            if (typeof body.paging.next !== 'string') fail('invalid_provider_response');
            const cursor = body.paging.cursors?.after;
            // Do not follow next URLs: they may contain a token or an attacker URL.
            if (!string(cursor, 4096) || !cursor || cursors.has(cursor)) fail('inventory_incomplete');
            cursors.add(cursor); after = cursor;
          }
          fail('inventory_incomplete');
        };
        const accounts = await list('me/adaccounts', { fields: 'id,name,account_status' }, row => {
          if (!object(row) || !ACCOUNT.test(row.id ?? '') || typeof row.name !== 'string' || !Number.isSafeInteger(row.account_status)) fail('invalid_provider_response'); return row;
        });
        if (!accounts.some(account => account.id === config.adAccountId)) fail('account_forbidden');
        const account = await get(config.adAccountId, { fields: 'id,name,account_status,currency,timezone_name' });
        if (account.id !== config.adAccountId || !/^[A-Z]{3}$/u.test(account.currency ?? '') || !Number.isSafeInteger(account.account_status)) fail('invalid_provider_response');
        const calendar=calendarWeek?calendarPeriods(account.timezone_name,timestamp,weekStart):null;
        if(calendar?.status==='pending')return {pending:true,adAccountId:config.adAccountId,currency:account.currency,timezone:account.timezone_name,period:calendar.current,ads:[],complete:false,nextCursor:null};
        const period = calendar ? (weekOffset===1?calendar.previous:calendar.current) : periodFor(account.timezone_name, timestamp, weekOffset);
        const inventory = await list(config.adAccountId + '/ads', { fields: 'id,name,effective_status,creative{actor_id,object_story_id,effective_object_story_id,body,object_story_spec},adset{daily_budget,lifetime_budget,start_time,end_time}' }, validAd);
        const ads = inventory.filter(ad => creativePage(ad.creative) === page.external_page_id);
        if (ads.length > 5000 || new Set(ads.map(ad => ad.id)).size !== ads.length) fail('inventory_incomplete');
        let metrics = [], metricsFailed = false;
        try { metrics = await list(config.adAccountId + '/insights', { fields: 'ad_id,spend,actions,date_start,date_stop', level: 'ad', time_increment: 'all_days', time_range: JSON.stringify({ since: period.since, until: period.until }), action_breakdowns: 'action_type' }, validInsight); }
        catch (error) { if (joined.signal.aborted) fail('provider_timeout'); metricsFailed = true; }
        if (joined.signal.aborted) fail('provider_timeout');
        if (tokenDeadline !== null && tokenDeadline <= now()) fail(config.expiryMode === 'meta' ? 'provider_permission_denied' : 'connection_unavailable');
        return redact({ adAccountId: config.adAccountId, currency: account.currency, timezone: account.timezone_name, period,
          ads: ads.map(ad => normalizeAd(ad, page, account.currency, metrics, metricsFailed, period)), nextCursor: null, complete: true }, [config.token, config.appAccessToken, config.appSecret, proof].filter(value => typeof value === 'string' && value.length > 0));
      };
      return await Promise.race([operation(), deadline]);
    } catch (error) { const safe = safeBoostMetaProviderError(error); throw new BoostMetaProviderError(safe.code); }
    finally { clearTimeout(timer); controller.abort(); joined.cleanup(); }
  };
}
