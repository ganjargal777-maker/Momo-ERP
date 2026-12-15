/* Current ERP JWT/RLS guard remote reads and personal archives. Simulations stay local. */
(function (global) {
  'use strict';
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const uuid = value => { if (!uuidPattern.test(value ?? '')) throw new Error('Page эсвэл хэрэглэгчийн дугаар буруу байна.'); return value; };
  const account = value => { if (!/^act_[1-9]\d{0,31}$/u.test(value ?? '')) throw new Error('Зарын дансны дугаар буруу байна.'); return value; };
  const adId = value => { if (!/^[1-9]\d{0,31}$/u.test(value ?? '')) throw new Error('Зарын дугаар буруу байна.'); return value; };
  const productAmount=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value))&&Number(value)>=0&&Number(value)<1e12?Number(value):null;
  const productImage=value=>{try{const u=new URL(value);return typeof value==='string'&&value.length<=2000&&u.protocol==='https:'&&!u.username&&!u.password&&![...u.searchParams.keys()].some(key=>/token|secret|password|api_key|authorization/iu.test(key))?u.href:null;}catch{return null;}};
  const calendarDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
    try { return new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value; } catch { return false; }
  };
  const friendly = code => Object.assign(new Error(({ '42501': 'Энэ Page-д хандах эрх байхгүй эсвэл нэвтрэлт өөрчлөгдсөн.',
    PGRST205: 'Архивын backend шинэчлэлт хараахан нэвтрээгүй байна.', connection_unavailable: 'MOMO ERP-ийн Meta зарын холболт хараахан тохируулагдаагүй байна.',
    provider_permission_denied: 'Одоогийн Meta холболт зарын үзүүлэлт унших эрхгүй байна. Холболтын эрхийг шалгана уу.',
    provider_unavailable: 'Meta-ийн унших үйлчилгээ одоогоор боломжгүй байна. Дараа дахин оролдоно уу.',
    provider_timeout: 'Зарын мэдээлэл унших хугацаа хэтэрлээ. Дахин шинэчилнэ үү.',
    authorization_unavailable: 'ERP хэрэглэгчийн эрхийг одоогоор баталгаажуулж чадсангүй. Дахин оролдоно уу.',
    invalid_provider_response: 'Meta-ийн хариу шаардлагатай бүтэцтэй таарахгүй байна.',
    page_binding_changed: 'Page болон зарын дансны холболт өөрчлөгдсөн байна. Мэдээллээ шинэчилнэ үү.',
    page_forbidden: 'Энэ Page-д хандах эрх байхгүй.', invalid_response: 'Бүүстийн хариуны бүтэц эсвэл Page тохирохгүй байна.',
    archive_unconfirmed: 'Архивын өөрчлөлт баталгаажаагүй. Жагсаалтаа шинэчилнэ үү.', storage_unavailable: 'Локал туршилтын хадгалалт боломжгүй байна.' })[code] ?? 'Бүүстийн мэдээллийг уншиж чадсангүй. Холболт, эрхээ шалгаад дахин оролдоно уу.'), { code: code ?? 'request_failed' });
  const errorCode = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/u.test(value) ? value : 'request_failed';
  class MomoBoostService {
    constructor(auth, { storage } = {}) {
      if (!auth?.client) throw new Error('ERP нэвтрэлт шаардлагатай.');
      this.auth = auth; this.client = auth.client; this.organizationId = uuid(auth.profile?.organizationId ?? auth.profile?.organization_id); this.actorId = uuid(auth.profile?.id);
      this.storage = storage; this.verifiedAds = new Set(); this.verifiedPages = new Map();
    }
    can(code = 'social_inbox.read') { return this.auth.can?.(code) === true; }
    ensure() {
      if (!this.can() || global.nexerpAuth !== this.auth || this.auth.profile?.id !== this.actorId || (this.auth.profile?.organizationId ?? this.auth.profile?.organization_id) !== this.organizationId) throw friendly('42501');
    }
    async products() {
      this.ensure();
      const absent = state => ({ state, products: [], complete: false });
      if (!this.can('products.read')) return absent('forbidden');
      const products = [], ids = new Set(), verifiedAt=new Date().toISOString(); let total = null;
      while (products.length < 5000) {
        let result;
        try {
          result = await this.client.from('products').select('id,organization_id,sku,name,barcode,image_url,category:categories(name),sale_price,discount_price,updated_at,created_at,is_active', { count: 'exact' })
            .eq('organization_id', this.organizationId).eq('is_active', true).order('id', { ascending: true })
            .range(products.length, Math.min(products.length + 499, 4999));
        } catch {
          this.ensure();
          return absent(this.can('products.read') ? 'unavailable' : 'forbidden');
        }
        this.ensure();
        if (!this.can('products.read')) return absent('forbidden');
        if (result?.error) return absent(result.error.code === '42501' ? 'forbidden' : 'unavailable');
        if (!Array.isArray(result?.data) || result.data.length > 500 || !Number.isSafeInteger(result.count) || result.count < 0 || total !== null && total !== result.count) return absent('unavailable');
        total = result.count;
        const stocks=new Map();
        if(result.data.length&&this.can('inventory.read'))try{const read=await this.client.rpc('core_product_stock',{product_ids:result.data.map(row=>row.id)});this.ensure();if(!read.error&&Array.isArray(read.data)&&this.can('inventory.read'))for(const row of read.data){const n=productAmount(row.quantity);if(uuidPattern.test(row.product_id??'')&&n!==null&&Number.isSafeInteger(n))stocks.set(row.product_id,n);}}catch{this.ensure();}
        this.ensure();if(!this.can('products.read'))return absent('forbidden');
        for (const row of result.data) {
          if (!row || !uuidPattern.test(row.id ?? '') || ids.has(row.id) || row.organization_id !== this.organizationId || row.is_active !== true || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 500 || row.sku !== null && (typeof row.sku !== 'string' || row.sku.length > 100) || row.created_at !== null && typeof row.created_at !== 'string') return absent('unavailable');
          ids.add(row.id);
          const salePrice=productAmount(row.sale_price),discountPrice=productAmount(row.discount_price);
          products.push({ id: row.id, name: row.name, sku: row.sku ?? '', createdAt: row.created_at,
            barcode:typeof row.barcode==='string'&&row.barcode.length<=100?row.barcode:null,imageUrl:productImage(row.image_url),
            category:typeof row.category?.name==='string'&&row.category.name.length<=200?row.category.name:null,
            salePrice,discountPrice,price:salePrice===null?null:discountPrice!==null&&discountPrice>0&&discountPrice<salePrice?discountPrice:salePrice,
            stock:this.can('inventory.read')&&stocks.has(row.id)?stocks.get(row.id):null,stockKnown:this.can('inventory.read')&&stocks.has(row.id),
            updatedAt:typeof row.updated_at==='string'?row.updated_at:null,verifiedAt });
        }
        if (products.length > total || !result.data.length && products.length < total) return absent('unavailable');
        if (products.length === total) {if(!this.can('inventory.read'))for(const p of products){p.stock=null;p.stockKnown=false;}return { state: 'ready', products, complete: true };}
      }
      if(!this.can('inventory.read'))for(const p of products){p.stock=null;p.stockKnown=false;}
      return { state: 'ready', products, complete: false };
    }
    async pages() {
      this.ensure(); let result;
      try { result = await this.client.rpc('list_social_page_registry', {}); } catch { throw friendly(); }
      this.ensure(); if (result?.error) throw friendly(errorCode(result.error.code));
      if (!Array.isArray(result?.data)) throw friendly('invalid_response');
      const pages = [];
      for (const raw of result.data) {
        if (raw?.is_active !== true || raw.organization_id !== this.organizationId || !uuidPattern.test(raw.id ?? '') || !/^[1-9]\d{0,31}$/u.test(raw.external_page_id ?? '')) continue;
        let checked; try { checked = await this.client.rpc('can_access_social_page', { target_page: raw.id, required_action: 'read' }); } catch { throw friendly(); }
        this.ensure(); if (checked?.error) throw friendly(errorCode(checked.error.code));
        if (checked?.data !== true) continue;
        pages.push({ id: raw.id, organization_id: this.organizationId, external_page_id: raw.external_page_id, name: String(raw.name ?? 'Page нэр тодорхойгүй'), is_active: true, connection_status: raw.connection_status });
      }
      this.verifiedPages = new Map(pages.map(page => [page.id, page]));
      return pages;
    }
    async list(pageId, { adAccountId, cursor } = {}) {
      this.ensure(); uuid(pageId);
      const page = this.verifiedPages.get(pageId); if (!page) throw friendly('page_forbidden');
      if (adAccountId !== undefined) account(adAccountId);
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 2048)) throw new Error('Хуудаслалтын утга буруу байна.');
      let result; try { result = await this.client.functions.invoke('boost-dashboard', { body: { pageId, ...(adAccountId === undefined ? {} : { adAccountId }), ...(cursor === undefined ? {} : { cursor }) } }); } catch { throw friendly(); }
      this.ensure(); let envelope = result?.data;
      if (result?.error?.context && typeof result.error.context.clone === 'function') { try { envelope = await result.error.context.clone().json(); } catch { /* Friendly transport error. */ } }
      this.ensure(); if (result?.error || envelope?.ok !== true) throw friendly(errorCode(envelope?.error?.code));
      const data = envelope.data;
      if (!data || !Array.isArray(data.ads) || data.ads.length > 5000 || !/^act_[1-9]\d{0,31}$/u.test(data.adAccountId ?? '') || (adAccountId && adAccountId !== data.adAccountId) || !/^[A-Z]{3}$/u.test(data.currency ?? '') || typeof data.complete !== 'boolean' || (data.nextCursor !== null && (typeof data.nextCursor !== 'string' || !data.nextCursor || data.nextCursor.length > 2048)) || data.complete !== (data.nextCursor === null)) throw friendly('invalid_response');
      if (!data.period || !calendarDate(data.period.since) || !calendarDate(data.period.until) || data.period.since > data.period.until) throw friendly('invalid_response');
      const period = { since: data.period.since, until: data.period.until, label: String(data.period.label ?? '').slice(0, 200) };
      const ids = new Set();
      const ads = data.ads.map(raw => {
        if (raw?.pageId !== pageId || raw.externalPageId !== page.external_page_id || ids.has(raw.id)) throw friendly('invalid_response');
        let ad; try { ad = global.MomoBoostModel.normalizeAd(raw, { pageId, externalPageId: page.external_page_id, pageName: page.name, adAccountId: data.adAccountId, currency: data.currency, period }); } catch { throw friendly('invalid_response'); }
        ids.add(ad.id); return ad;
      });
      this.ensure(); for (const ad of ads) this.verifiedAds.add(this.adKey(ad));
      return { adAccountId: data.adAccountId, currency: data.currency, period, ads, nextCursor: data.nextCursor, complete: data.complete };
    }
    adKey(ad) { return JSON.stringify([uuid(ad?.pageId), account(ad?.adAccountId), adId(ad?.id)]); }
    verifiedAd(ad) { this.ensure(); const key = this.adKey(ad); if (!this.verifiedAds.has(key) || !this.verifiedPages.has(ad.pageId)) throw friendly('page_forbidden'); return key; }
    async listArchives(pageId, adAccountId) {
      this.ensure(); uuid(pageId); account(adAccountId); if (!this.verifiedPages.has(pageId)) throw friendly('page_forbidden');
      let result; try { result = await this.client.from('boost_dashboard_archives').select('ad_id').eq('organization_id', this.organizationId).eq('user_id', this.actorId).eq('page_id', pageId).eq('ad_account_id', adAccountId); } catch { throw friendly(); }
      this.ensure(); if (result?.error) throw friendly(errorCode(result.error.code)); if (!Array.isArray(result?.data) || result.data.some(row => !/^[1-9]\d{0,31}$/u.test(row?.ad_id ?? ''))) throw friendly('invalid_response');
      return result.data.map(row => row.ad_id);
    }
    async setArchived(ad, archived) {
      this.verifiedAd(ad); if (typeof archived !== 'boolean') throw new Error('Архивын сонголт буруу байна.');
      const row = { organization_id: this.organizationId, user_id: this.actorId, page_id: ad.pageId, ad_account_id: ad.adAccountId, ad_id: ad.id };
      let result;
      try {
        if (archived) result = await this.client.from('boost_dashboard_archives').insert(row).select('ad_id');
        else result = await this.client.from('boost_dashboard_archives').delete().eq('organization_id', row.organization_id).eq('user_id', row.user_id).eq('page_id', row.page_id).eq('ad_account_id', row.ad_account_id).eq('ad_id', row.ad_id).select('ad_id');
      } catch { throw friendly(); }
      this.ensure();
      if (result?.error && !(archived && result.error.code === '23505')) throw friendly(errorCode(result.error.code));
      // A duplicate archive is idempotent only if a fresh, scoped SELECT confirms it.
      const ids = await this.listArchives(ad.pageId, ad.adAccountId);
      if (ids.includes(ad.id) !== archived) throw friendly('archive_unconfirmed');
      return archived;
    }
    store() { try { const storage = this.storage ?? global.localStorage; if (!storage) throw new Error(); return storage; } catch { throw friendly('storage_unavailable'); } }
    simulationKey(pageId, adAccountId) { this.ensure(); uuid(pageId); account(adAccountId); if (!this.verifiedPages.has(pageId)) throw friendly('page_forbidden'); return 'momo-boost-simulations-v1:' + [this.organizationId, this.actorId, pageId, adAccountId].join(':'); }
    listSimulations(pageId, adAccountId) {
      const key = this.simulationKey(pageId, adAccountId); let values;
      try { values = JSON.parse(this.store().getItem(key) ?? '[]'); } catch { throw friendly('storage_unavailable'); }
      if (!Array.isArray(values) || values.length > 1000) throw friendly('storage_unavailable');
      return values.filter(item => uuidPattern.test(item?.id ?? '') && /^[1-9]\d{0,31}$/u.test(item.adId ?? '') && ['improve', 'stop'].includes(item.kind) && item.simulationOnly === true && item.metaStatusUnchanged === true && typeof item.createdAt === 'string').map(item => ({ id: item.id, adId: item.adId, kind: item.kind, createdAt: item.createdAt, simulationOnly: true, metaStatusUnchanged: true,
        ...(item.kind === 'improve' ? { draft: global.MomoBoostModel.validateDraft(item.draft) } : {}) }));
    }
    simulate(ad, kind, draft) {
      this.verifiedAd(ad); if (!['improve', 'stop'].includes(kind)) throw new Error('Туршилтын үйлдэл буруу байна.');
      const checked = kind === 'improve' ? global.MomoBoostModel.validateDraft(draft) : null;
      const key = this.simulationKey(ad.pageId, ad.adAccountId), records = this.listSimulations(ad.pageId, ad.adAccountId);
      if (records.length >= 1000) throw new Error('Туршилтын бүртгэлийн хязгаарт хүрлээ. Хуучин туршилтаа устгана уу.');
      const record = { id: global.crypto.randomUUID(), adId: ad.id, kind, ...(checked ? { draft: checked } : {}), createdAt: new Date().toISOString(), simulationOnly: true, metaStatusUnchanged: true };
      this.ensure(); try { this.store().setItem(key, JSON.stringify([record, ...records])); } catch { throw friendly('storage_unavailable'); }
      return record;
    }
    deleteSimulation(pageId, adAccountId, id) {
      uuid(id); const key = this.simulationKey(pageId, adAccountId), records = this.listSimulations(pageId, adAccountId);
      if (!records.some(record => record.id === id)) throw new Error('Туршилтын бүртгэл олдсонгүй.');
      this.ensure(); try { this.store().setItem(key, JSON.stringify(records.filter(record => record.id !== id))); } catch { throw friendly('storage_unavailable'); }
    }
  }
  global.MomoBoostService = MomoBoostService;
})(window);
