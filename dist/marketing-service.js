/* Current ERP identity and server permissions guard isolated marketing metadata. */
(function (global) {
  'use strict';
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const uuid = value => typeof value === 'string' && uuidPattern.test(value);
  const messages = Object.freeze({
    '42501': 'Маркетингийн цэсэнд хандах эрх байхгүй эсвэл нэвтрэлт өөрчлөгдсөн.',
    '40001': 'Энэ бүртгэлийг өөр хэрэглэгч шинэчилсэн байна. Жагсаалтаа шинэчлээд дахин хадгална уу.',
    P0002: 'Бараа олдсонгүй эсвэл энэ байгууллагад хамаарахгүй байна.',
    '22023': 'Контентын мэдээлэл буруу байна. Оруулсан утгаа шалгана уу.',
    PGRST202: 'Маркетингийн backend шинэчлэлт хараахан нэвтрээгүй байна.',
    PGRST205: 'Маркетингийн backend шинэчлэлт хараахан нэвтрээгүй байна.',
    '42P01': 'Маркетингийн backend шинэчлэлт хараахан нэвтрээгүй байна.',
    invalid_response: 'Маркетингийн мэдээллийн хариу дутуу эсвэл буруу байна. Дахин шинэчилнэ үү.',
    limit_reached: 'Барааны тоо 50,000-аас хэтэрсэн тул бүрэн жагсаалтыг уншиж чадсангүй.',
    request_failed: 'Маркетингийн мэдээллийг уншиж эсвэл хадгалж чадсангүй. Холболтоо шалгаад дахин оролдоно уу.',
  });
  const friendly = code => Object.assign(new Error(messages[code] ?? messages.request_failed), { code: Object.prototype.hasOwnProperty.call(messages, code) ? code : 'request_failed' });
  class MomoMarketingService {
    constructor(auth) {
      const organizationId = auth?.profile?.organizationId ?? auth?.profile?.organization_id;
      if (!auth?.client || typeof auth.client.rpc !== 'function' || !uuid(auth.profile?.id) || !uuid(organizationId) || !global.MomoMarketingModel) throw friendly('42501');
      this.contextValue = null; this.auth = auth; this.client = auth.client; this.actorId = auth.profile.id; this.organizationId = organizationId;
    }
    current() {
      return global.nexerpAuth === this.auth && this.auth.client === this.client && this.auth.profile?.id === this.actorId && (this.auth.profile?.organizationId ?? this.auth.profile?.organization_id) === this.organizationId;
    }
    canRead() { try { return this.current() && this.auth.can?.('marketing.read') === true; } catch { return false; } }
    canManage(assigneeId = this.actorId) { try { return this.canRead() && this.auth.can?.('marketing.manage') === true && (!this.contextValue || this.contextValue.can_manage === true) && (assigneeId === this.actorId || this.contextValue?.can_edit_all === true); } catch { return false; } }
    ensure(manage = false) { if (!(manage ? this.canManage() : this.canRead())) throw friendly('42501'); }
    async request(name, parameters, manage = false) {
      this.ensure(manage); let result;
      try { result = await this.client.rpc(name, parameters); }
      catch { this.ensure(manage); throw friendly('request_failed'); }
      this.ensure(manage);
      if (result?.error) throw friendly(result.error.code);
      if (!result || !Object.prototype.hasOwnProperty.call(result, 'data')) throw friendly('invalid_response');
      return result.data;
    }
    async context() {
      const value = await this.request('marketing_content_context', {});
      if (!value || value.actor?.id !== this.actorId || value.actor?.organization_id !== this.organizationId || !['own','team','organization'].includes(value.scope) || typeof value.can_manage !== 'boolean' || typeof value.can_edit_all !== 'boolean' || !Array.isArray(value.members) || value.members.length > 50000 || value.default_assignee_id !== this.actorId) throw friendly('invalid_response');
      const members = value.members.map(member => { if (!uuid(member.id) || typeof member.name !== 'string' || typeof member.department !== 'string') throw friendly('invalid_response'); return {id:member.id,name:member.name,department:member.department}; });
      if (new Set(members.map(member => member.id)).size !== members.length || !members.some(member => member.id === this.actorId)) throw friendly('invalid_response');
      this.contextValue = {actor:{id:this.actorId,organization_id:this.organizationId,name:String(value.actor.name ?? ''),department:String(value.actor.department ?? '')},scope:value.scope,can_manage:value.can_manage,can_edit_all:value.can_edit_all,default_assignee_id:this.actorId,members};
      return this.contextValue;
    }
    async summary({from_date,to_date,assignee_id=null}={}) {
      this.ensure(); const model=global.MomoMarketingModel;
      if (!model.calendarDate(from_date) || !model.calendarDate(to_date) || from_date > to_date || assignee_id !== null && !uuid(assignee_id)) throw friendly('22023');
      const value=await this.request('marketing_content_summary',{from_date,to_date,assignee_id});
      const totals = raw => { if (!raw || typeof raw !== 'object') throw friendly('invalid_response'); const checked={}; for (const key of ['records','done','in_progress','review','planned','video','voice','boost','repost','pending','overdue','completed_in_period','updated_in_period']) { if (!Number.isSafeInteger(raw[key]) || raw[key]<0) throw friendly('invalid_response'); checked[key]=raw[key]; } return checked; };
      if (!value || value.from_date !== from_date || value.to_date !== to_date || !['own','team','organization'].includes(value.scope) || !Array.isArray(value.members)) throw friendly('invalid_response');
      const members=value.members.map(member=>{if(!uuid(member.id)||typeof member.name!=='string'||typeof member.department!=='string')throw friendly('invalid_response');if(assignee_id!==null&&member.id!==assignee_id)throw friendly('invalid_response');return{id:member.id,name:member.name,department:member.department,totals:totals(member.totals)};});
      return {from_date,to_date,scope:value.scope,totals:totals(value.totals),members};
    }
    metadata(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !uuid(raw.id) && raw.id !== null || raw.updated_at !== null && (typeof raw.updated_at !== 'string' || !Number.isFinite(Date.parse(raw.updated_at)))) throw friendly('invalid_response');
      const input = { product_id: raw.product_id, assignee_id: raw.assignee_id, version: raw.version };
      for (const field of global.MomoMarketingModel.metadataFields) input[field] = raw[field];
      let checked; try { checked = global.MomoMarketingModel.validate(input); } catch { throw friendly('invalid_response'); }
      if (raw.id === null && checked.version !== 0 || raw.id !== null && checked.version < 1) throw friendly('invalid_response');
      if (raw.completed_at != null && (typeof raw.completed_at !== 'string' || !Number.isFinite(Date.parse(raw.completed_at))) || raw.completed_by != null && !uuid(raw.completed_by)) throw friendly('invalid_response');
      return { ...checked, id: raw.id === null ? null : raw.id.toLowerCase(), updated_at: raw.updated_at, completed_at: raw.completed_at ?? null, completed_by: raw.completed_by ?? null };
    }
    row(raw) {
      if (!raw || typeof raw.sku !== 'string' || typeof raw.name !== 'string' || !raw.name.trim() || typeof raw.category !== 'string' || raw.sale_price !== null && (typeof raw.sale_price !== 'number' || !Number.isFinite(raw.sale_price) || raw.sale_price < 0) || raw.stock !== null && (typeof raw.stock !== 'number' || !Number.isFinite(raw.stock))) throw friendly('invalid_response');
      return { ...this.metadata(raw), sku: raw.sku, name: raw.name, category: raw.category, sale_price: raw.sale_price, stock: raw.stock, assignee_name: raw.assignee_name ?? '', department: raw.department ?? '', can_edit: raw.can_edit === true, completed_at: raw.completed_at ?? null };
    }
    async list({assignee_id = this.actorId} = {}) {
      this.ensure(); if (!uuid(assignee_id)) throw friendly('22023'); const items = []; let cursor = null;
      while (true) {
        const envelope = await this.request('marketing_content_list', { after_id: cursor, page_size: 200, assignee_id });
        if (!envelope || !Array.isArray(envelope.items) || envelope.items.length > 200 || envelope.next_cursor !== null && !uuid(envelope.next_cursor)) throw friendly('invalid_response');
        let previous = cursor;
        const page = envelope.items.map(raw => {
          const row = this.row(raw);
          if (row.assignee_id !== assignee_id) throw friendly('invalid_response');
          if (previous !== null && row.product_id <= previous) throw friendly('invalid_response');
          previous = row.product_id; return row;
        });
        const next = envelope.next_cursor === null ? null : envelope.next_cursor.toLowerCase();
        if (next !== null && (!page.length || next !== previous || cursor !== null && next <= cursor)) throw friendly('invalid_response');
        if (items.length + page.length > 50000) throw friendly('limit_reached');
        items.push(...page);
        this.ensure();
        if (next === null) return items;
        if (items.length >= 50000) throw friendly('limit_reached');
        cursor = next;
      }
    }
    async create(payload) {
      this.ensure(true);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key=>!['title','sku','request_id'].includes(key)) || typeof payload.title !== 'string' || !payload.title.trim() || payload.title.trim().length > 500 || typeof payload.sku !== 'string' || payload.sku.trim().length > 100 || Array.from(payload.title+payload.sku).some(character=>character.charCodeAt(0)<32||character.charCodeAt(0)===127) || !uuid(payload.request_id)) throw friendly('22023');
      const data=await this.request('marketing_content_create',{payload:{title:payload.title.trim(),sku:payload.sku.trim(),request_id:payload.request_id}},true);
      const saved=this.metadata(data);
      if (saved.assignee_id!==this.actorId || saved.id===null || saved.version<1) throw friendly('invalid_response');
      return saved;
    }
    async save(payload) {
      this.ensure(true);
      const checked = global.MomoMarketingModel.validate(payload);
      if (!this.canManage(checked.assignee_id)) throw friendly('42501');
      const data = await this.request('marketing_content_save', { payload: checked }, true);
      if (!data || !uuid(data.id) || !uuid(data.product_id) || !Number.isSafeInteger(data.version)) throw friendly('invalid_response');
      const saved = this.metadata({ ...checked, updated_at: null, ...data });
      if (saved.assignee_id !== checked.assignee_id || saved.product_id !== checked.product_id || saved.id === null || saved.version !== checked.version + 1) throw friendly('invalid_response');
      this.ensure(true); return saved;
    }
  }
  global.MomoMarketingService = MomoMarketingService;
})(window);
