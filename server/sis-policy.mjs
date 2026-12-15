import { createHash } from 'node:crypto';

// Provider-independent outbound policy. This module sends no requests. A real
// provider adapter must be reviewed against the official SIS contract first.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const hash = value => createHash('sha256').update(value).digest('hex');
function required(value, name, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) throw new TypeError(`Invalid ${name}`);
  return value.trim();
}
function timestamp(value, name) {
  const parts = typeof value === 'string' && /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?(?:Z|[+-]\d\d:\d\d)$/u.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) throw new TypeError(`Invalid ${name}`);
  const [year,month,day,hour,minute,second] = parts.slice(1,7).map(Number);
  const wall = new Date(0);
  wall.setUTCFullYear(year,month-1,day); wall.setUTCHours(hour,minute,second,0);
  if (wall.getUTCFullYear()!==year || wall.getUTCMonth()!==month-1 || wall.getUTCDate()!==day || wall.getUTCHours()!==hour || wall.getUTCMinutes()!==minute || wall.getUTCSeconds()!==second) throw new TypeError(`Invalid ${name}`);
  return new Date(value).toISOString();
}
function cents(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 999999999999.99 || !/^\d+(?:\.\d{1,2})?$/u.test(String(value)) || !Number.isSafeInteger(Math.round(value*100))) throw new TypeError(`Invalid ${name}`);
  return Math.round(value * 100);
}
export function outboundKey(organizationId, kind, erpId) {
  if (!uuid.test(organizationId) || !uuid.test(erpId) || !['lead', 'order'].includes(kind)) throw new TypeError('Invalid outbound identity');
  return 'momo-sis-v1-' + hash(`${organizationId.toLowerCase()}:${kind}:${erpId.toLowerCase()}`);
}
export function prepareOutboundRecord(record, cutoffAt) {
  const cutoff = timestamp(cutoffAt, 'cutoff_at');
  const key = outboundKey(record.organization_id, record.kind, record.id);
  const created = timestamp(record.created_at, 'created_at');
  const ready = timestamp(record.ready_at, 'ready_at');
  // Readiness is captured at confirmation time. Creation before the cutoff does
  // not make an order confirmed after 21:10 eligible for that day's run.
  if (Date.parse(ready) < Date.parse(created)) throw new TypeError('Readiness predates creation');
  if (record.ready_for_sis !== true || Date.parse(created) > Date.parse(cutoff) || Date.parse(ready) > Date.parse(cutoff)) return null;
  if (record.kind === 'order' && record.status !== 'confirmed') return null;
  const payload = {
    external_id: key,
    erp_id: record.id,
    kind: record.kind,
    customer_name: required(record.customer_name, 'customer_name', 300),
    phone: required(record.phone, 'phone', 40),
    address: record.kind === 'order' ? required(record.address, 'address', 3000) : (record.address == null || record.address === '' ? null : required(record.address, 'address', 3000)),
    employee_id: required(record.employee_id, 'employee_id', 200),
    employee_name: required(record.employee_name, 'employee_name', 300),
    facebook_page_id: record.facebook_page_id === null ? null : required(record.facebook_page_id, 'facebook_page_id', 200),
    sales_channel: required(record.sales_channel, 'sales_channel', 200),
    notes: record.notes == null || record.notes === '' ? '' : required(record.notes, 'notes', 8000),
    created_at: created,
    ready_at: ready,
  };
  if (!/^\+?[0-9][0-9 ()-]{5,38}[0-9]$/u.test(payload.phone)) throw new TypeError('Invalid phone');
  if (record.kind === 'order') {
    if (!Array.isArray(record.items) || !record.items.length || record.items.length > 500) throw new TypeError('Invalid order items');
    let productCents = 0;
    payload.items = record.items.map(item => {
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000000) throw new TypeError('Invalid quantity');
      const unit = cents(item.unit_price, 'unit_price');
      productCents += unit * item.quantity;
      if (!Number.isSafeInteger(productCents)) throw new TypeError('Order total overflow');
      return {code: required(item.code, 'product_code', 200), name: required(item.name, 'product_name', 1000), quantity: item.quantity, unit_price: unit / 100};
    });
    const fee = cents(record.delivery_fee, 'delivery_fee'), total = cents(record.total, 'total');
    if (total !== productCents + fee) throw new TypeError('Order total does not match items and delivery fee');
    payload.product_total = productCents / 100;
    payload.delivery_fee = fee / 100;
    payload.total = total / 100;
    payload.currency = 'MNT';
  }
  const encoded = JSON.stringify(payload);
  return {organization_id: record.organization_id, kind: record.kind, erp_id: record.id, idempotency_key: key, payload, payload_sha256: hash(encoded), state: 'pending', cutoff_at: cutoff};
}

// A transport failure after dispatch can mean that SIS created the order.
// Never put that record straight back into the create queue.
export function dispatchOutcome(result) {
  if (result?.outcome === 'created' && typeof result.sis_id === 'string' && result.sis_id.trim()) return {state: 'succeeded', sis_id: result.sis_id.trim(), last_error_code: null};
  if (result?.outcome === 'rejected' && result.guaranteed_not_created === true) return {state: result.retryable === true ? 'retryable' : 'blocked', sis_id: null, last_error_code: result.retryable === true ? 'provider_retryable_rejection' : 'provider_rejected'};
  return {state: 'needs_reconciliation', sis_id: null, last_error_code: 'provider_outcome_unknown'};
}
export function mayRetryCreate(row, contract) {
  return row?.state === 'retryable' && contract?.verified === true && contract?.durable_idempotency === true;
}
export function assertAutomationReady(config, {outbound = false} = {}) {
  if (config?.official_contract_verified !== true || config?.server_scheduler_verified !== true || config?.credential_storage_verified !== true) throw new Error('SIS server integration has not been verified');
  if (outbound && (config?.single_record_verified !== true || config?.idempotency_verified !== true || config?.identity_reconciliation_verified !== true)) throw new Error('SIS controlled outbound verification is required');
}
