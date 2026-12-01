import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { prepareMessengerOrderReview } from '../supabase/functions/_shared/messenger-order-draft.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const REF = /^[a-z]{20}$/u;

function required(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function exactOrigin(value, suffix) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      url.origin !== value || !url.hostname.endsWith(suffix)) throw new Error('Invalid isolated HTTPS target');
  return url.origin;
}

export function stagingConfiguration(env = process.env) {
  const projectRef = required(env, 'PHASE6C_APPROVED_PROJECT_REF');
  if (!REF.test(projectRef) || projectRef === 'lxjkkqypiwnnrjmnpick') throw new Error('Protected or invalid project ref');
  const supabaseOrigin = exactOrigin(required(env, 'PHASE6C_SUPABASE_ORIGIN'), '.supabase.co');
  if (new URL(supabaseOrigin).hostname !== `${projectRef}.supabase.co`) throw new Error('Supabase target mismatch');
  const botOrigin = exactOrigin(required(env, 'PHASE6C_BOT_ORIGIN'), '.onrender.com');
  const publishableKey = required(env, 'PHASE6C_PUBLISHABLE_KEY');
  if (!/^sb_publishable_[A-Za-z0-9_-]{10,480}$/u.test(publishableKey)) throw new Error('Invalid publishable key');
  const jwt = required(env, 'PHASE6C_ACTOR_JWT');
  const botToken = required(env, 'PHASE6C_BOT_TOKEN');
  if (jwt.split('.').length !== 3 || jwt.length > 4096 || botToken.length < 32 || botToken.length > 512) throw new Error('Invalid credential shape');
  const ids = Object.fromEntries(['ACTOR_ID', 'ORGANIZATION_ID', 'ERP_PAGE_ID', 'PRODUCT_ID', 'WAREHOUSE_ID']
    .map(name => [name.toLowerCase(), required(env, `PHASE6C_${name}`).toLowerCase()]));
  if (Object.values(ids).some(value => !UUID.test(value))) throw new Error('Invalid fixture UUID');
  const externalPageId = required(env, 'PHASE6C_EXTERNAL_PAGE_ID');
  if (!/^\d{1,32}$/u.test(externalPageId)) throw new Error('Invalid external Page id');
  return Object.freeze({ projectRef, supabaseOrigin, botOrigin, publishableKey, jwt, botToken, externalPageId, ...ids });
}

async function jsonRequest(url, { headers = {}, body, method = body === undefined ? 'GET' : 'POST', expected = 200 } = {}) {
  const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15_000), headers: {
    Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers,
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => null);
  if (response.status !== expected) throw new Error(`Unexpected HTTP ${response.status} for ${new URL(url).pathname}`);
  return data;
}

export async function validatePhase6cStagingPipeline(env = process.env) {
  const c = stagingConfiguration(env), checks = [];
  const pass = name => checks.push({ name, status: 'PASS' });
  const erpHeaders = { apikey: c.publishableKey, Authorization: `Bearer ${c.jwt}` };
  const actor = await jsonRequest(`${c.supabaseOrigin}/auth/v1/user`, { headers: erpHeaders });
  if (actor?.id !== c.actor_id || actor?.is_anonymous === true) throw new Error('Synthetic actor mismatch');
  pass('synthetic JWT authenticated');

  const profile = await jsonRequest(`${c.supabaseOrigin}/rest/v1/profiles?select=id,organization_id,status&id=eq.${c.actor_id}`, { headers: erpHeaders });
  if (!Array.isArray(profile) || profile.length !== 1 || profile[0].organization_id !== c.organization_id || profile[0].status !== 'active') throw new Error('Synthetic profile mismatch');
  pass('profile organization and active status');

  const permission = async required_permission => jsonRequest(`${c.supabaseOrigin}/rest/v1/rpc/has_permission`, { headers: erpHeaders, body: { required_permission } });
  const permissions = [];
  for (const name of ['social_inbox.read', 'orders.create', 'products.read', 'inventory.read']) {
    if (await permission(name) !== true) throw new Error(`Missing synthetic permission ${name}`);
    permissions.push(name);
  }
  for (const name of ['social_inbox.reply_draft', 'social_inbox.reply_send']) if (await permission(name) !== false) throw new Error(`Unsafe permission enabled ${name}`);
  pass('read/order/catalog permissions and no reply/send grants');

  const page = await jsonRequest(`${c.supabaseOrigin}/rest/v1/rpc/get_social_page_context`, { headers: erpHeaders,
    body: { target_page: c.erp_page_id, required_action: 'read' } });
  if (page?.id !== c.erp_page_id || page?.organization_id !== c.organization_id || page?.external_page_id !== c.externalPageId || page?.is_active !== true) throw new Error('Page binding mismatch');
  pass('RLS Page/team context');

  const edge = await jsonRequest(`${c.supabaseOrigin}/functions/v1/social-integration`, { headers: { ...erpHeaders, Origin: 'http://localhost:4173' },
    body: { action: 'capabilities', pageId: c.erp_page_id, resource: 'messenger' } });
  if (edge?.ok !== true || edge?.data?.pageId !== c.externalPageId || edge?.data?.sending !== false || edge?.meta?.mode !== 'live') throw new Error('ERP Edge to bot adapter mismatch');
  pass('ERP Edge to hosted bot positive request');

  const sourceEventId = `phase6c-pipeline-${randomUUID()}`;
  const event = { pageId: c.externalPageId, senderId: 'phase6c-synthetic-customer', messageId: sourceEventId, timestamp: Date.now(),
    text: 'Бараа: Synthetic test product\nТоо: 1\nУтас: 99001122\nХаяг: Synthetic staging address', customer: { name: 'Synthetic Customer' } };
  const botHeaders = { Authorization: `Bearer ${c.botToken}`, 'Idempotency-Key': sourceEventId };
  const first = await jsonRequest(`${c.botOrigin}/erp/v1/ingest/dry-run`, { headers: botHeaders, body: { event }, expected: 201 });
  if (first?.accepted !== true || first?.replayed !== false || first?.payload?.effects?.productionWrites !== 0 || first?.payload?.effects?.metaSends !== 0 || first?.payload?.effects?.externalErpWrites !== 0) throw new Error('Unsafe or invalid bot dry-run receipt');
  const replay = await jsonRequest(`${c.botOrigin}/erp/v1/ingest/dry-run`, { headers: botHeaders, body: { event } });
  if (replay?.accepted !== true || replay?.replayed !== true || replay?.payload?.idempotency?.fingerprint !== first.payload.idempotency.fingerprint) throw new Error('Dry-run replay mismatch');
  const conflict = structuredClone(event); conflict.text += ' changed';
  const denied = await jsonRequest(`${c.botOrigin}/erp/v1/ingest/dry-run`, { headers: botHeaders, body: { event: conflict }, expected: 409 });
  if (denied?.error?.code !== 'duplicate_message_conflict') throw new Error('Dry-run conflict was not denied');
  pass('hosted dry-run, replay and duplicate conflict');

  const encoded = value => encodeURIComponent(value);
  const [products, warehouses, inventoryBalances] = await Promise.all([
    jsonRequest(`${c.supabaseOrigin}/rest/v1/products?select=id,organization_id,sku,name,sale_price,discount_price,is_active&id=eq.${encoded(c.product_id)}`, { headers: erpHeaders }),
    jsonRequest(`${c.supabaseOrigin}/rest/v1/warehouses?select=id,organization_id,name,is_active&id=eq.${encoded(c.warehouse_id)}`, { headers: erpHeaders }),
    jsonRequest(`${c.supabaseOrigin}/rest/v1/inventory_balances?select=organization_id,warehouse_id,product_id,quantity&warehouse_id=eq.${encoded(c.warehouse_id)}&product_id=eq.${encoded(c.product_id)}`, { headers: erpHeaders }),
  ]);
  if (products.length !== 1 || warehouses.length !== 1 || inventoryBalances.length !== 1 ||
      [...products, ...warehouses, ...inventoryBalances].some(row => row.organization_id !== c.organization_id)) throw new Error('Catalog RLS fixture mismatch');
  products[0].sale_price = Number(products[0].sale_price); products[0].discount_price = Number(products[0].discount_price);
  inventoryBalances[0].quantity = Number(inventoryBalances[0].quantity);
  pass('RLS-scoped product, warehouse and stock facts');

  const review = await prepareMessengerOrderReview(first.payload, { authorization: { actorId: c.actor_id,
    organizationId: c.organization_id, checkedPageId: c.erp_page_id, permissions, pageRead: true }, page,
    catalogFacts: { source: 'authorized_erp_lookup', organizationId: c.organization_id, observedAt: new Date().toISOString(), products, warehouses, inventoryBalances },
    selection: { productId: c.product_id, warehouseId: c.warehouse_id } });
  if (review.readiness?.fieldAlignmentComplete !== true || review.readiness?.humanApprovalRequired !== true ||
      review.readiness?.canCreateOrder !== false || review.readiness?.canSendReply !== false ||
      review.reviewDraft?.observedUnitPrice !== 9900 || review.reviewDraft?.observedStock !== 12 ||
      Object.values(review.effects ?? {}).some(value => value !== 0)) throw new Error('Grounded review mapper mismatch');
  pass('grounded ERP review remains human-only with zero side effects');
  return { status: 'PASS', projectRef: c.projectRef, botOrigin: c.botOrigin, checks,
    effects: review.effects, observedFacts: { unitPrice: review.reviewDraft.observedUnitPrice, stock: review.reviewDraft.observedStock },
    productionWrites: 0, metaSends: 0 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await validatePhase6cStagingPipeline(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
