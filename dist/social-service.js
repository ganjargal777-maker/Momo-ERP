(() => {
  const fail = (label, error) => {
    if (!error) return;
    const message = error.message || error.details || String(error);
    throw new Error(`${label}: ${message}`);
  };
  const one = (result, label) => { fail(label, result.error); return result.data; };

  class SocialSupabaseService {
    constructor(auth) {
      this.auth = auth;
      this.client = auth.client;
      this.organizationId = auth.profile.organizationId;
      this.userId = auth.profile.id;
      this.phase9OperationIds = new Map();
    }

    async invokeSocial(body) {
      const config = window.__NEXERP_CONFIG__;
      if (config?.uiMode === 'ai-social' && config?.phase9Messaging !== true && body?.action === 'send') {
        throw Object.assign(new Error('Бодит илгээлт идэвхгүй байна.'), { code: 'send_disabled', status: 503, outcomeUnknown: false });
      }
      if (config?.phase9Messaging === true) return this.invokePhase9(body);
      // Use the authenticated SDK directly: the older auth helper flattens
      // structured upstream failures into "[object Object]".
      const { data, error } = await this.client.functions.invoke('social-integration', { body });
      let envelope = data;
      if (error?.context && typeof error.context.clone === 'function') {
        try { envelope = await error.context.clone().json(); } catch { /* Generic transport error below. */ }
      }
      if (error || !envelope || envelope.ok !== true) {
        const detail = envelope?.error;
        const failure = new Error(typeof detail === 'object' && typeof detail?.message === 'string'
          ? detail.message : typeof detail === 'string' ? detail : 'Сошиал үйлчилгээтэй холбогдож чадсангүй.');
        failure.code = detail?.code || 'social_request_failed';
        failure.status = error?.context?.status || detail?.upstreamStatus || 0;
        failure.requestId = detail?.requestId || envelope?.requestId || null;
        failure.retryAfter = detail?.retryAfter;
        failure.upstreamStatus = detail?.upstreamStatus;
        failure.outcomeUnknown = detail?.outcomeUnknown === true;
        failure.operationId = detail?.operationId || null;
        throw failure;
      }
      return envelope;
    }

    // Reuse the reviewed preview adapter: the same Inbox/session contract maps
    // to the existing JWT/RLS Phase9 Edge Function. Legacy remains the fallback.
    async invokePhase9(body) {
      const config = window.__NEXERP_CONFIG__;
      let origin;
      try {
        const endpoint = new URL(this.client.supabaseUrl);
        origin = endpoint.origin;
        if (config?.phase9Messaging !== true || config.url !== origin ||
            !['https://mmvmvweitrhlgqtjadaz.supabase.co', 'https://lxjkkqypiwnnrjmnpick.supabase.co'].includes(origin) ||
            endpoint.pathname !== '/' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error();
      } catch {
        throw Object.assign(new Error('Phase9 тохиргооны төсөл эсвэл review горим зөрсөн байна.'), { code: 'phase9_configuration', status: 503 });
      }
      if (!body || !uuid.test(body.pageId || '') || !['messenger', 'comment'].includes(body.resource || 'messenger')) {
        throw Object.assign(new Error('Page сонголт буруу.'), { code: 'page_required', status: 400 });
      }
      const channel = body.resource || 'messenger';
      let operation, args = {}, unwrap = null;
      switch (body.action) {
        case 'capabilities': operation = 'status'; break;
        case 'list': operation = 'list'; args = { ...(body.filters || {}), channel }; break;
        case 'detail': operation = 'conversation'; args = { conversationId: body.id }; unwrap = 'conversation'; break;
        case 'history': operation = 'messages'; args = { ...(body.filters || {}), conversationId: body.id }; break;
        case 'reply': operation = 'reply'; args = { replyId: body.id }; unwrap = 'reply'; break;
        case 'settings': operation = 'settings'; break;
        case 'suggest': operation = 'suggest'; args = { conversationId: body.id, ...(body.basisId ? { basisId: body.basisId } : {}) }; unwrap = 'reply'; break;
        case 'edit': operation = 'edit'; args = { replyId: body.reply?.id, expectedVersion: body.reply?.version, text: body.reply?.text }; unwrap = 'reply'; break;
        case 'approve': operation = 'approve'; args = { replyId: body.reply?.id, expectedVersion: body.reply?.version }; unwrap = 'reply'; break;
        case 'update': operation = 'update_context'; args = { ...body.patch, conversationId: body.id }; unwrap = 'conversation'; break;
        case 'send': {
          // The signed-in user's fresh server capability is the only enablement.
          // Comments require a separate server contract and stay disabled here.
          const capabilities=await this.invokePhase9({pageId:body.pageId,resource:channel,action:'capabilities'});
          if(channel!=='messenger'||capabilities.data.sending!==true)throw Object.assign(new Error('Энэ Page-д гараар илгээх зөвшөөрөл идэвхгүй байна.'),{code:'send_disabled',status:403,outcomeUnknown:false});
          if(!uuid.test(body.reply?.id||'')||!Number.isSafeInteger(body.reply?.version)||body.reply.version<1||typeof body.idempotencyKey!=='string'||!/^[A-Za-z0-9_-]{8,128}$/u.test(body.idempotencyKey))throw Object.assign(new Error('Илгээлтийн хариу, хувилбар эсвэл тогтвортой түлхүүр буруу байна.'),{code:'invalid_send_request',status:400,outcomeUnknown:false});
          operation='queue_send';args={operationId:body.idempotencyKey,replyId:body.reply.id,expectedVersion:body.reply.version};break;
        }
        default: throw Object.assign(new Error('Энэ үйлдэл Phase9-д зөвшөөрөгдөөгүй.'), { code: 'unsupported_action', status: 400 });
      }
      if (['suggest', 'edit', 'approve', 'update_context'].includes(operation)) {
        const key = JSON.stringify([body.pageId, operation, args, body.idempotencyKey || null]);
        if (!this.phase9OperationIds.has(key)) {
          if (this.phase9OperationIds.size >= 512) this.phase9OperationIds.delete(this.phase9OperationIds.keys().next().value);
          this.phase9OperationIds.set(key, crypto.randomUUID());
        }
        args = { ...args, operationId: this.phase9OperationIds.get(key) };
      }
      // SDK supplies only the signed-in employee's JWT. Backend credentials,
      // subject/namespace choices and Meta tokens never originate in this UI.
      let result;
      try{result=await this.client.functions.invoke('social-integration-phase9',{body:{pageId:body.pageId,operation,args}});}
      catch{throw Object.assign(new Error('Сошиал холболтын үр дүн тодорхойгүй. Төлөвийг шалгана уу.'),{code:'phase9_transport_failed',outcomeUnknown:body.action==='send',operationId:args.operationId||null});}
      let envelope = result.data;
      if (result.error?.context && typeof result.error.context.clone === 'function') {
        try { envelope = await result.error.context.clone().json(); } catch { /* Generic failure below. */ }
      }
      if (result.error || envelope?.ok !== true) {
        throw Object.assign(new Error('Сошиал үйлдлийг гүйцэтгэж чадсангүй. Эрх, холболтоо шалгана уу.'), {
          code: envelope?.error?.code || 'phase9_request_failed', status: result.error?.context?.status || 0,
          requestId: envelope?.requestId || null, outcomeUnknown: envelope?.error?.outcomeUnknown === true || (body.action==='send'&&!envelope?.error), operationId:args.operationId||null
        });
      }
      if (envelope.binding?.erpPageId !== body.pageId || !/^[1-9]\d{0,31}$/u.test(envelope.binding?.pageId || '')) {
        throw Object.assign(new Error('Хариуны Page сонголт таарахгүй.'), { code: 'page_mapping_mismatch', outcomeUnknown: body.action==='send', operationId:args.operationId||null });
      }
      let data = unwrap ? envelope.data?.[unwrap] : envelope.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error('Phase9 response бүтэц буруу байна.'),{outcomeUnknown:body.action==='send',operationId:args.operationId||null});
      const replyState=state=>({pending:'queued',retry_wait:'queued',leased:'sending',dispatching:'sending'}[state]||state);
      if(body.action==='send'){
        const job=data.job;
        if(!job||job.replyId!==body.reply.id||job.version!==body.reply.version||!uuid.test(job.id||'')||!['pending','retry_wait','leased','dispatching','sent','simulated','uncertain','revoked','dead_letter'].includes(job.state))throw Object.assign(new Error('Илгээлтийн үр дүнг баталгаажуулж чадсангүй. Төлөвийг шалгана уу.'),{code:'phase9_send_result_invalid',outcomeUnknown:true,operationId:args.operationId});
        data={...job,jobId:job.id,id:job.replyId,state:replyState(job.state),operationId:args.operationId,replayed:data.replayed===true};
      }else if(body.action==='reply')data={...data,state:replyState(data.state)};
      const sandbox = origin === 'https://mmvmvweitrhlgqtjadaz.supabase.co';
      if(body.action==='capabilities'){
        const sending=data.staffSend===true&&data.active===true&&data.restoreOnly===false&&data.autoSendEnabled===false;
        data={...data,sending,commentSending:false,reviewOnly:!sending,sandbox};
      }
      return { ok: true, data, meta: { ...envelope.meta, mode: envelope.meta?.mode || data.mode || (sandbox ? 'sandbox' : 'review'),
        pageId: body.pageId, externalPageId: envelope.binding.pageId, requestId: envelope.requestId,
        ...(typeof data.simulationOnly === 'boolean' ? { simulationOnly: data.simulationOnly } : {}) } };
    }

    async loadWorkspace() {
      const canListPages = this.auth.can('pages.read') || this.auth.can('social_inbox.read');
      const [pages, teams, members, pageTeams, access, presence, profiles, conversations, replies, knowledge, flags] = await Promise.all([
        canListPages ? this.client.rpc('list_social_page_registry') : Promise.resolve({ data: [], error: null }),
        this.client.from('social_teams').select('*').order('name'),
        this.client.from('social_team_members').select('*'),
        this.client.from('social_page_teams').select('*').order('priority'),
        this.client.from('social_page_user_access').select('*'),
        this.client.from('social_agent_presence').select('*'),
        this.client.from('profiles').select('id,first_name,last_name,email,status').eq('status', 'active').order('first_name'),
        this.client.from('social_conversation_assignments').select('*').order('last_activity_at', { ascending: false }),
        this.client.from('social_saved_replies').select('*').order('updated_at', { ascending: false }),
        this.client.from('social_knowledge_entries').select('*').eq('is_active', true).order('updated_at', { ascending: false }),
        this.client.from('feature_flags').select('key,enabled').eq('organization_id', this.organizationId).in('key', ['momo_ai_ui', 'social_inbox_ui'])
      ]);
      for (const [label, result] of Object.entries({ pages, teams, members, pageTeams, access, presence, profiles, conversations, replies, knowledge, flags })) fail(label, result.error);
      const profileMap = new Map(profiles.data.map(p => [p.id, p]));
      const displayName = id => { const p = profileMap.get(id); return p ? [p.last_name, p.first_name].filter(Boolean).join(' ') || p.email : ''; };
      return {
        pages: pages.data.map(p => ({ ...p,
          primary: pageTeams.data.find(x => x.page_id === p.id && x.assignment_type === 'primary')?.team_id || null,
          backup: pageTeams.data.find(x => x.page_id === p.id && x.assignment_type === 'backup')?.team_id || null,
          teamLinks: pageTeams.data.filter(x => x.page_id === p.id).map(x => ({ team_id: x.team_id, assignment_type: x.assignment_type, priority: x.priority })),
          teamIds: [...new Set(pageTeams.data.filter(x => x.page_id === p.id).map(x => x.team_id))],
          access: access.data.filter(x => x.page_id === p.id)
        })),
        teams: teams.data.map(t => ({ ...t, leader: displayName(t.leader_id), members: members.data.filter(x => x.team_id === t.id && x.is_active).map(x => x.user_id) })),
        profiles: profiles.data,
        agents: presence.data.map(x => ({ id: x.user_id, name: displayName(x.user_id), status: x.status, load: x.active_conversations })),
        conversations: conversations.data,
        saved: replies.data,
        knowledge: knowledge.data.filter(entry=>!String(entry.source_reply_id||'').startsWith('momo-agent:')),
        flags: Object.fromEntries(flags.data.map(flag => [flag.key, flag.enabled]))
      };
    }

    async savePage(input) {
      return one(await this.client.rpc('manage_social_page', {
        target_id: input.id || null, target_name: input.name, target_external_id: input.externalPageId || null,
        target_active: input.isActive !== false, target_connection_status: input.connectionStatus || 'disconnected',
        target_primary_team: input.primaryTeam || null, target_backup_team: input.backupTeam || null
      }), 'Page хадгалах');
    }

    async updatePresence(status) {
      if (!['online', 'offline', 'away', 'leave'].includes(status)) throw new Error('Ажилтны төлөв буруу.');
      // Workload is maintained by atomic assignment RPCs, never by the browser.
      return one(await this.client.from('social_agent_presence').upsert({
        user_id: this.userId, organization_id: this.organizationId,
        status, updated_at: new Date().toISOString()
      }, { onConflict: 'user_id' }).select().single(), 'Ажилтны төлөв шинэчлэх');
    }

    async saveTeam(input) {
      return one(await this.client.rpc('manage_social_team', {
        target_id: input.id || null, target_name: input.name, target_leader: input.leaderId || null,
        target_capacity: input.capacity || null, target_active: input.isActive !== false,
        target_members: input.memberIds || []
      }), 'Баг хадгалах');
    }

    async savePageAccess(pageId, userId, permissions) {
      return one(await this.client.rpc('set_social_page_user_access', {
        target_page: pageId, target_user: userId, target_read: !!permissions.read,
        target_reply: !!permissions.reply, target_assign: !!permissions.assign
      }), 'Page эрх хадгалах');
    }

    async smartAssign(pageId, externalId) {
      return one(await this.client.rpc('smart_assign_social_conversation', { target_page: pageId, target_external_id: externalId }), 'Smart assignment');
    }

    async updateConversation(conversation, action, teamId = null, assigneeId = null) {
      return one(await this.client.rpc('update_social_conversation', {
        target_assignment: conversation.id, expected_version: conversation.version,
        target_action: action, target_team: teamId, target_assignee: assigneeId
      }), 'Харилцаа шинэчлэх');
    }

    async createThread(title = 'Шинэ чат') {
      return one(await this.client.from('ai_threads').insert({ organization_id: this.organizationId, owner_id: this.userId, title }).select().single(), 'AI thread үүсгэх');
    }

    async listThreads() {
      return one(await this.client.from('ai_threads').select('*').order('updated_at', { ascending: false }), 'AI thread унших');
    }

    async listMessages(threadId) {
      return one(await this.client.from('ai_messages').select('*').eq('thread_id', threadId).order('created_at'), 'AI history унших');
    }

    async appendMessage(threadId, role, content, sources = []) {
      const message = one(await this.client.from('ai_messages').insert({ organization_id: this.organizationId, thread_id: threadId, role, content, sources, created_by: this.userId }).select().single(), 'AI message хадгалах');
      one(await this.client.from('ai_threads').update({ updated_at: new Date().toISOString() }).eq('id', threadId), 'AI thread шинэчлэх');
      return message;
    }

    async searchCatalog(query) {
      const q = String(query || '').trim();
      if (q.length < 2) return [];
      // ai_assistant.erp_read is a legacy permission label, not a product or
      // inventory RLS grant. Reuse the existing catalog contract without
      // broadening database permissions or treating hidden stock as zero.
      if (this.auth.can?.('ai_assistant.use') !== true) {
        throw Object.assign(new Error('AI туслах ашиглах эрх байхгүй.'), { code: '42501' });
      }
      const core = new window.MomoCoreService(this.auth);
      const products = (await core.searchProducts(q)).slice(0, 8);
      if (!products.length) return [];
      const stock = await core.loadProductStock(products);
      return products.map(product => ({ ...product, verifiedQuantity: Object.hasOwn(stock, product.id) ? stock[product.id] : null }));
    }

    async saveReply(input) {
      const payload = { organization_id: this.organizationId, owner_id: this.userId, page_id: input.pageId || null, title: input.title, content: input.content, is_shared: !!input.shared };
      if (input.id) return one(await this.client.from('social_saved_replies').update(payload).eq('id', input.id).select().single(), 'Бэлэн хариулт шинэчлэх');
      return one(await this.client.from('social_saved_replies').insert(payload).select().single(), 'Бэлэн хариулт хадгалах');
    }

    async deleteReply(id) {
      one(await this.client.from('social_saved_replies').delete().eq('id', id), 'Бэлэн хариулт устгах');
    }

    async addKnowledge(input) {
      return one(await this.client.from('social_knowledge_entries').insert({
        organization_id: this.organizationId, page_id: input.pageId || null, title: input.title,
        answer: input.answer, source_reply_id: input.sourceReplyId || null, approved_by: this.userId
      }).select().single(), 'Knowledge base хадгалах');
    }
  }

  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const selectionError = () => Object.assign(new Error('Page сонголт өөрчлөгдсөн.'), { code: 'selection_changed' });
  const aiDraftConflict = () => Object.assign(new Error('Чат эсвэл ноорог шинэчлэгдсэн байна. Харилцааг дахин нээгээд AI ноорог бэлтгэнэ үү.'), { code: 'ai_draft_conflict' });
  const currentDraft = context => (context.replies || []).filter(reply => reply.basisId === context.basisId).at(-1) || null;
  const draftBasis = reply => reply ? JSON.stringify([reply.id, reply.basisId, reply.version, reply.state, reply.text]) : null;
  function aiCustomerMessage(context, channel) {
    // The bot's basis is the newest customer event timestamp, while messages
    // may include a later-inserted, older webhook. Never choose by array/seq order.
    const customer = channel === 'comment' ? { text: context.text } : (context.messages || []).find(message => message.direction === 'in' && message.id === context.basisId);
    if (typeof customer?.text !== 'string' || !customer.text.trim() || customer.text.length > 6000) {
      throw Object.assign(new Error('AI ноорог бэлтгэх үйлчлүүлэгчийн текст олдсонгүй.'), { code: 'ai_message_required' });
    }
    return customer;
  }
  function aiContextBasis(context, channel) {
    if (!context || typeof context.id !== 'string' || !Number.isSafeInteger(context.version) || context.version < 1 ||
        typeof context.basisId !== 'string' || !context.basisId || context.channel !== channel || context.deleted || context.paused || context.status === 'done') throw aiDraftConflict();
    const customer = aiCustomerMessage(context, channel);
    return JSON.stringify([context.id, context.pageId, channel, context.version, context.basisId, context.status,
      context.paused, context.replyAllowed, customer.id || null, customer.seq || null, customer.text]);
  }

  class SocialInboxSession {
    constructor({ invoke, storage, storageKey = 'momo-social-send-v1', randomUUID = () => crypto.randomUUID() }) {
      if (typeof invoke !== 'function') throw new Error('Social transport шаардлагатай.');
      this.invoke = invoke; this.storage = storage; this.storageKey = storageKey; this.randomUUID = randomUUID;
      this.pageId = null; this.resource = 'messenger'; this.generation = 0; this.inFlight = new Map();
    }

    selectPage(pageId, resource = 'messenger') {
      if (pageId !== null && !uuid.test(pageId)) throw new Error('ERP Page UUID сонгоно уу.');
      if (!['messenger', 'comment'].includes(resource)) throw new Error('Харилцааны төрөл буруу.');
      this.pageId = pageId; this.resource = resource; this.generation++;
    }

    async request(action, payload = {}) {
      if (!this.pageId) throw Object.assign(new Error('Эхлээд Page сонгоно уу.'), { code: 'page_required' });
      const generation = this.generation;
      try {
        const result = await this.invoke({ ...payload, action, pageId: this.pageId, resource: this.resource });
        if (generation !== this.generation) throw selectionError();
        if (result?.meta?.pageId && result.meta.pageId !== this.pageId) {
          throw Object.assign(new Error('Хариуны Page сонголт таарахгүй.'), { code: 'page_mapping_mismatch' });
        }
        return result;
      } catch (error) {
        if (generation !== this.generation) throw selectionError();
        throw error;
      }
    }

    // Agent preview never saves or sends a customer reply. Keep the existing
    // authenticated Inbox draft/edit API as the only persistence path, including
    // its atomic reply-version and current-message-basis checks.
    async createAiDraft(context, { preview, isCurrent = () => true } = {}) {
      if (typeof preview !== 'function') throw new Error('AI ноорог бэлтгэх үйлчилгээ бэлэн биш байна.');
      if (!this.pageId) throw Object.assign(new Error('Эхлээд Page сонгоно уу.'), { code: 'page_required' });
      const generation = this.generation, pageId = this.pageId, channel = this.resource;
      const current = () => { if (generation !== this.generation || !isCurrent()) throw selectionError(); };
      const basis = aiContextBasis(context, channel), originalDraft = currentDraft(context), originalReply = draftBasis(originalDraft);
      if (originalDraft && originalDraft.state !== 'draft') throw aiDraftConflict();
      const verify = value => {
        if (value?.basisId !== context.basisId || value?.version !== context.version) throw aiDraftConflict();
        if (aiContextBasis(value, channel) !== basis || draftBasis(currentDraft(value)) !== originalReply) throw aiDraftConflict();
      };
      current();
      const initial = await this.request('detail', { id: context.id }); current(); verify(initial.data);
      const message = aiCustomerMessage(initial.data, channel).text;
      const generated = await preview(pageId, { channel, message }); current();
      if (typeof generated?.text !== 'string' || !generated.text.trim() || generated.text.length > 2000) {
        throw Object.assign(new Error('AI хариуны бүтэц буруу байна.'), { code: 'invalid_ai_draft' });
      }
      const latest = await this.request('detail', { id: context.id }); current(); verify(latest.data);
      let draft = currentDraft(latest.data);
      if (!draft) {
        const created = await this.request('suggest', { id: context.id,
          ...(window.__NEXERP_CONFIG__?.phase9Messaging === true ? { basisId: context.basisId } : {}) }); current();
        draft = created.data;
        // suggest can return an existing reply idempotently. Only an untouched
        // rules draft may be used here; never replace another employee's edit,
        // approval or a concurrently generated AI response.
        if (!draft || draft.conversationId !== context.id || draft.basisId !== context.basisId || draft.state !== 'draft' ||
            draft.version !== 1 || !/(?:^|[-:])rules-v1$/u.test(draft.source || '') || draft.model != null) throw aiDraftConflict();
        const recheck = await this.request('detail', { id: context.id }); current();
        if (aiContextBasis(recheck.data, channel) !== basis || draftBasis(currentDraft(recheck.data)) !== draftBasis(draft)) throw aiDraftConflict();
      }
      const saved = await this.request('edit', { reply: { id: draft.id, version: draft.version, text: generated.text.trim() } }); current();
      return { ...saved, preview: { source: generated.source, model: generated.model, needsReview: generated.needsReview === true } };
    }

    canSendReply({reply,editorText,context,capabilities,capabilitiesCheckedAt,canSend,canReply,now=Date.now(),mock=false}={}) {
      if(window.__NEXERP_CONFIG__?.uiMode==='ai-social'&&window.__NEXERP_CONFIG__?.phase9Messaging!==true)return false;
      if(canSend!==true||canReply!==true||reply?.state!=='approved'||editorText!==reply.text||!context||context.paused||context.deleted||context.status==='done'||(reply.basisId&&reply.basisId!==context.basisId))return false;
      if(mock)return true;
      if(!Number.isFinite(capabilitiesCheckedAt)||now<capabilitiesCheckedAt||now-capabilitiesCheckedAt>=60000||capabilities?.sending!==true)return false;
      if(this.resource==='comment')return capabilities.commentSending===true;
      const stamp=typeof context.lastCustomerAt==='number'?context.lastCustomerAt:Date.parse(context.lastCustomerAt);
      return context.replyAllowed===true&&Number.isFinite(stamp)&&stamp>now-24*3600000&&stamp<=now+5*60000;
    }

    sendReply(reply) {
      if(window.__NEXERP_CONFIG__?.uiMode==='ai-social'&&window.__NEXERP_CONFIG__?.phase9Messaging!==true)return Promise.reject(Object.assign(new Error('Энэ хувилбарт илгээлт идэвхгүй.'),{code:'send_disabled'}));
      if (!this.pageId) return Promise.reject(Object.assign(new Error('Эхлээд Page сонгоно уу.'), { code: 'page_required' }));
      if (!reply || typeof reply.id !== 'string' || !Number.isSafeInteger(reply.version) || reply.version < 1) {
        return Promise.reject(new Error('Баталсан хариуны ID/хувилбар шаардлагатай.'));
      }
      const operation = JSON.stringify([this.pageId, this.resource, reply.id, reply.version]);
      if (this.inFlight.has(operation)) return this.inFlight.get(operation);
      let records, key;
      try {
        records = JSON.parse(this.storage?.getItem(this.storageKey) || '{}');
        if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error();
        key = records[operation];
        if (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(key))) throw new Error();
        if (!key) {
          key = 'ui-' + this.randomUUID();
          records[operation] = key;
          if (!this.storage || typeof this.storage.setItem !== 'function') throw new Error();
          this.storage.setItem(this.storageKey, JSON.stringify(records));
        }
      } catch {
        return Promise.reject(Object.assign(new Error('Илгээлтийн тогтвортой түлхүүрийг хадгалж чадсангүй. Browser storage-ийг шалгана уу.'), { code: 'send_storage_unavailable' }));
      }
      const pending = this.request('send', { reply: { id: reply.id, version: reply.version }, idempotencyKey: key });
      this.inFlight.set(operation, pending);
      pending.finally(() => { if (this.inFlight.get(operation) === pending) this.inFlight.delete(operation); }).catch(() => {});
      return pending;
    }

    async pollReply(id, { attempts = 6, delayMs = 1000, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onUpdate = () => {} } = {}) {
      const generation = this.generation;
      let latest = null;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (generation !== this.generation) throw selectionError();
        const response = await this.request('reply', { id });
        latest = response.data;
        onUpdate(latest, response.meta || {});
        if (!['queued', 'sending'].includes(latest?.state)) return latest;
        if (attempt < attempts - 1) await wait(delayMs);
      }
      return latest;
    }
  }

  window.MomoSocialService = SocialSupabaseService;
  window.MomoSocialInboxSession = SocialInboxSession;
})();
