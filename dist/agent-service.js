(() => {
  'use strict';
  const SCHEMA = 'momo.agent.v1';
  const SETTINGS = 'momo-agent:settings:v1', SOURCE = 'momo-agent:source:v1', ARCHIVED = 'momo-agent:archived:v1';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  const FB = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com']);
  const DEFAULTS = Object.freeze({ version: 0, name: 'MomoShop AI Agent', instructions: 'Монгол хэлээр товч, эелдэг хариул. Зөвхөн шинэчилсэн бараа, постын мэдээллийг ашигла. Үнэ, үлдэгдэл болон хүргэлтийг таамаглахгүй. Нийтийн сэтгэгдэлд хувийн мэдээлэл асуухгүй.', deliveryConditions: '', enabled: false, messengerEnabled: true, commentsEnabled: true });
  const failure = (code, message) => Object.assign(new Error(message), { code });
  const fail = (code, message) => { throw failure(code, message); };
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  function text(value, max, label) {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail('invalid_content', `${label} 1–${max} тэмдэгт байна.`);
    if (/\bsk-(?:proj-)?[a-z0-9_-]{16,}/iu.test(value) || /\bBearer\s+[a-z0-9._~-]{20,}/iu.test(value)) fail('secret_in_content', 'Нууц түлхүүр, token-ийг бараа болон зааварт оруулахгүй.');
    return value.trim();
  }
  const flag = value => { if (typeof value !== 'boolean') fail('invalid_content', 'Асаах, унтраах тохиргоог шалгана уу.'); return value; };
  function settings(input) {
    return { name: text(input.name, 120, 'Agent-ийн нэр'), instructions: text(input.instructions, 8000, 'Хариулах заавар'),
      deliveryConditions: input.deliveryConditions == null || (typeof input.deliveryConditions === 'string' && !input.deliveryConditions.trim()) ? '' : text(input.deliveryConditions, 4000, 'Хүргэлтийн нөхцөл'),
      enabled: flag(input.enabled), messengerEnabled: flag(input.messengerEnabled), commentsEnabled: flag(input.commentsEnabled) };
  }
  function source(input) {
    if (!['product', 'post', 'video'].includes(input.kind)) fail('invalid_content', 'Бараа, пост эсвэл бичлэг сонгоно уу.');
    let url = input.url || '';
    if (url) {
      if (typeof url !== 'string' || url.length > 2048) fail('invalid_url', 'Эх сурвалжийн холбоос буруу байна.');
      let parsed; try { parsed = new URL(url); } catch { fail('invalid_url', 'HTTPS холбоос оруулна уу.'); }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
          (input.kind !== 'product' && !FB.has(parsed.hostname)) || [...parsed.searchParams.keys()].some(key => /^(?:access_token|appsecret_proof|api_key)$/iu.test(key))) fail('invalid_url', 'Нууц утгагүй HTTPS эх сурвалжийн холбоос оруулна уу.');
      parsed.hash = ''; url = parsed.href;
    }
    if (input.erpProductId !== undefined && !UUID.test(input.erpProductId)) fail('invalid_product', 'ERP барааны холбоос буруу байна.');
    return { kind: input.kind, title: text(input.title, 200, 'Гарчиг'), text: text(input.text, 12000, 'Бараа эсвэл постын мэдээлэл'), url,
      ...(input.erpProductId ? { erpProductId: input.erpProductId } : {}),
      enabled: flag(input.enabled ?? true), deleted: input.deleted === true };
  }
  function decode(row) {
    if (![SETTINGS, SOURCE].includes(row.source_reply_id)) return null;
    let data; try { data = JSON.parse(row.answer); } catch { return null; }
    if (!object(data) || data.schema !== SCHEMA || !Number.isSafeInteger(data.revision) || data.revision < 1) return null;
    try {
      if (row.source_reply_id === SETTINGS && data.kind === 'settings') return { ...settings(data), version: data.revision };
      if (row.source_reply_id === SOURCE) return { ...source(data), id: row.id, version: data.revision, updatedAt: row.updated_at };
    } catch { return null; }
    return null;
  }
  const conflict = () => failure('version_conflict', 'Мэдээлэл өөр цонхноос шинэчлэгдсэн байна. Дахин ачаалж шалгаад хадгална уу.');
  function checked(result, label) {
    if (result?.error) {
      if (['23505', 'PGRST116', '40001'].includes(result.error.code)) throw conflict();
      if (result.error.code === '42501') fail('permission_denied', 'Энэ мэдээллийг өөрчлөх эрх байхгүй.');
      fail('database_error', label + ' амжилтгүй. Холболт болон эрхээ шалгана уу.');
    }
    return result.data;
  }
  async function settingsId(organizationId, pageId) {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${SCHEMA}:${organizationId}:${pageId}:settings`))).slice(0, 16);
    bytes[6] = (bytes[6] & 15) | 128; bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(n => n.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  class MomoAgentService {
    constructor(auth) {
      if (!auth?.client || !UUID.test(auth.profile?.organizationId || '') || !UUID.test(auth.profile?.id || '')) fail('authentication_required', 'Эхлээд ERP-д нэвтэрнэ үү.');
      this.auth = auth; this.client = auth.client; this.organizationId = auth.profile.organizationId; this.userId = auth.profile.id;
      this.records = new Map();
    }
    access(write = false) {
      if (!this.auth.can('ai_assistant.use') || (write && !this.auth.can('ai_suggestions.create'))) fail('permission_denied', 'AI Agent-ийн энэ үйлдэлд хандах эрх байхгүй.');
    }
    page(pageId) { if (!UUID.test(pageId || '')) fail('page_required', 'Facebook Page сонгоно уу.'); }
    async pages() {
      this.access();
      const profile = checked(await this.client.from('profiles').select('id,organization_id,status').eq('id', this.userId).single(), 'Нэвтрэх эрх шалгах');
      if (!profile || profile.organization_id !== this.organizationId || profile.status !== 'active') fail('permission_denied', 'Нэвтрэх хугацаа дууссан байна. Дахин нэвтэрнэ үү.');
      return checked(await this.client.from('facebook_pages').select('id,name,external_page_id').eq('organization_id', this.organizationId).eq('is_active', true).order('name'), 'Page ачаалах') || [];
    }
    async invoke(action, pageId, input = {}) {
      this.access(!['status','load','catalog','usage'].includes(action)); this.page(pageId);
      if (!this.auth.invokeAuthenticated) fail('server_unavailable', 'AI серверийн холболт бэлэн биш байна.');
      return this.auth.invokeAuthenticated('agent-management', { ...input, action, pageId });
    }
    async load(pageId) {
      const state = await this.invoke('load', pageId);
      if (!object(state.settings) || !Array.isArray(state.sources)) fail('invalid_records', 'AI мэдээллийн бүтэц буруу байна.');
      return state;
    }
    async saveSettings(pageId, input) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) throw conflict();
      await this.invoke('saveSettings', pageId, { settings: { ...settings(input), expectedVersion: input.expectedVersion } });
      return this.load(pageId);
    }
    async catalog(pageId, query = '') {
      if (typeof query !== 'string' || query.length > 120) fail('invalid_query', 'Барааны нэр эсвэл SKU-г 120 хүртэл тэмдэгтээр оруулна уу.');
      const response = await this.invoke('catalog', pageId, { query: query.trim() });
      if (!Array.isArray(response.products)) fail('invalid_catalog', 'ERP барааны мэдээллийн бүтэц буруу байна.');
      return response;
    }
    async usage(pageId, { period = 'month' } = {}) {
      if (!['day', 'month'].includes(period)) fail('invalid_period', 'Өдөр эсвэл сарын хэрэглээг сонгоно уу.');
      const response = await this.invoke('usage', pageId, { period });
      if (!object(response.usage) || !Number.isSafeInteger(response.usage.calls) || response.usage.calls < 0) fail('invalid_usage', 'AI хэрэглээний бүртгэлийн бүтэц буруу байна.');
      return response.usage;
    }
    async linkProduct(pageId, input) {
      if (!UUID.test(input?.productId || '')) fail('invalid_product', 'ERP бараа сонгоно уу.');
      await this.invoke('linkProduct', pageId, { productId: input.productId });
      return this.load(pageId);
    }
    async saveSource(pageId, input) {
      if (input.id && (!UUID.test(input.id) || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) throw conflict();
      await this.invoke('saveSource', pageId, { source: { ...source(input), ...(input.id ? { id: input.id, expectedVersion: input.expectedVersion } : {}) } });
      return this.load(pageId);
    }
    async archiveSource(pageId, id, expectedVersion) {
      if (!UUID.test(id) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw conflict();
      await this.invoke('archiveSource', pageId, { id, expectedVersion });
      return this.load(pageId);
    }
    async importSource(pageId, input) {
      this.access(true); this.page(pageId);
      const initial = await this.load(pageId);
      const response = await this.invoke('import', pageId, input);
      const imported = source(response.source || {});
      const before = initial.sources.find(s => s.kind === imported.kind && s.url === imported.url);
      const current = await this.load(pageId), after = current.sources.find(s => s.kind === imported.kind && s.url === imported.url);
      if ((before && (!after || before.id !== after.id || before.version !== after.version || before.updatedAt !== after.updatedAt)) || (!before && after)) throw conflict();
      return this.saveSource(pageId, { ...imported, ...(after ? { id: after.id, expectedVersion: after.version } : {}) });
    }
    async preview(pageId, input) {
      this.access(true); this.page(pageId);
      const response = await this.invoke('preview', pageId, input);
      if (typeof response.text !== 'string' || !response.text.trim() || response.text.length > 2000) fail('invalid_preview', 'AI хариуны бүтэц буруу байна.');
      return response;
    }
  }
  window.MomoAgentModel = Object.freeze({ schema: SCHEMA, settingsMarker: SETTINGS, sourceMarker: SOURCE, settings, source, decode, settingsId, defaults: DEFAULTS });
  window.MomoAgentService = MomoAgentService;
})();
