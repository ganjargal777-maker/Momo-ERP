const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PAGE_ID = /^[1-9]\d{0,31}$/u;
const MAX_BODY = 16 * 1024;
const DECISION_KEYS = ['active', 'assignmentId', 'organizationId', 'pageIds', 'permissions', 'teamIds', 'userId'];

const json = (status, value, requestId) => new Response(JSON.stringify(value), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-Id': requestId,
  },
});

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function equalSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length < 32 || right.length < 32 ||
      left.length > 512 || right.length > 512) return false;
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let mismatch = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    mismatch |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return mismatch === 0;
}

async function boundedJson(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY) throw Object.assign(new Error('body_too_large'), { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error('invalid_request'), { status: 400 });
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) throw Object.assign(new Error('body_too_large'), { status: 413 });
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw Object.assign(new Error('invalid_request'), { status: 400 }); }
}

function validateInput(value, headerRequestId) {
  const keys = ['assignmentId', 'organizationId', 'pageId', 'permission', 'requestId', 'subjectId', 'teamId'];
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key)) ||
      !UUID.test(value.requestId ?? '') || value.requestId !== headerRequestId ||
      !UUID.test(value.subjectId ?? '') || !UUID.test(value.assignmentId ?? '') ||
      !PAGE_ID.test(value.pageId ?? '') || value.permission !== 'social_inbox.reply_send' ||
      !UUID.test(value.organizationId ?? '') || !UUID.test(value.teamId ?? '')) {
    throw Object.assign(new Error('invalid_request'), { status: 400 });
  }
  return value;
}

function exactArray(value, expected) {
  return Array.isArray(value) && value.length === expected.length && value.every((item, index) => item === expected[index]);
}

function validDecision(value, input) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== DECISION_KEYS.length || Object.keys(value).some(key => !DECISION_KEYS.includes(key)) ||
      typeof value.active !== 'boolean' || value.userId !== input.subjectId ||
      value.organizationId !== input.organizationId || value.assignmentId !== input.assignmentId) return false;
  if (value.active) return exactArray(value.teamIds, [input.teamId]) &&
    exactArray(value.pageIds, [input.pageId]) && exactArray(value.permissions, [input.permission]);
  return exactArray(value.teamIds, []) && exactArray(value.pageIds, []) && exactArray(value.permissions, []);
}

export function createBotAccessCheckHandler({ createClient, env = () => undefined, clock = Date.now } = {}) {
  if (typeof createClient !== 'function') throw new TypeError('createClient dependency required');
  return async request => {
    const requestId = request.headers.get('x-momo-request-id') ?? crypto.randomUUID();
    const reply = (status, code, message) => json(status, { error: { code, message }, requestId }, requestId);
    try {
      if (request.headers.has('origin')) return reply(403, 'server_to_server_only', 'Server-to-server хүсэлт шаардлагатай.');
      if (request.method !== 'POST') return reply(405, 'method_not_allowed', 'POST шаардлагатай.');
      if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
        return reply(415, 'json_required', 'JSON шаардлагатай.');
      }
      const expected = env('BOT_ACCESS_CHECK_TOKEN');
      const authorization = request.headers.get('authorization') ?? '';
      const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!await equalSecret(supplied, expected)) return reply(401, 'unauthorized', 'Нэвтрэх шаардлагатай.');
      const supabaseUrl = env('SUPABASE_URL');
      const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY');
      if (typeof supabaseUrl !== 'string' || !supabaseUrl.startsWith('https://') ||
          typeof serviceRoleKey !== 'string' || !serviceRoleKey) {
        return reply(503, 'configuration_unavailable', 'ERP authorization тохиргоо дутуу.');
      }
      const input = validateInput(await boundedJson(request), request.headers.get('x-momo-request-id'));
      const client = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data, error } = await client.rpc('bot_staff_access_decision', {
        access_request_id: input.requestId,
        credential_key_id: await digest(expected),
        target_user: input.subjectId,
        target_assignment: input.assignmentId,
        target_external_page: input.pageId,
        required_permission: input.permission,
        expected_organization: input.organizationId,
        required_team: input.teamId,
      });
      if (error?.code === '23505') return reply(409, 'replay_detected', 'Authorization хүсэлт давтагдсан.');
      if (error || !validDecision(data, input)) return reply(503, 'authorization_unavailable', 'ERP authorization шалгалт боломжгүй.');
      return json(200, {
        active: data.active,
        userId: data.userId,
        organizationId: data.organizationId,
        teamIds: data.teamIds,
        pageIds: data.pageIds,
        permissions: data.permissions,
        assignmentId: data.assignmentId,
        expiresAt: clock() + 15_000,
        requestId: input.requestId,
      }, requestId);
    } catch (error) {
      const status = error?.status === 413 ? 413 : error?.status === 400 ? 400 : 500;
      return reply(status, status === 413 ? 'body_too_large' : status === 400 ? 'invalid_request' : 'internal_error',
        status === 413 ? 'Хүсэлт хэт том.' : status === 400 ? 'Хүсэлтийн бүтэц буруу.' : 'ERP authorization дотоод алдаа.');
    }
  };
}
