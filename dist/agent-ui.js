/* Page-scoped AI instructions and knowledge use the current authenticated ERP session. */
(function (global) {
  'use strict';
  const kinds = { product: 'Барааны мэдээлэл', post: 'Facebook пост', video: 'Facebook бичлэг' };
  let active = null;
  function node(tag, attributes = {}, ...children) {
    const result = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name === 'className') result.className = value;
      else if (name === 'text') result.textContent = value;
      else if (value !== false && value != null) result.setAttribute(name, value === true ? '' : String(value));
    }
    for (const child of children.flat()) if (child != null) result.append(typeof child === 'string' ? document.createTextNode(child) : child);
    return result;
  }
  const button = (id, label, primary = false) => node('button', { id, type: 'button', className: 'btn ' + (primary ? 'primary' : 'secondary'), text: label });
  const help = text => node('p', { className: 'agent-help', text });
  function field(label, control, hint) {
    return node('div', { className: 'agent-field' }, node('label', { for: control.id, text: label }), control, hint ? help(hint) : null);
  }
  const input = (id, attributes = {}) => node('input', { id, ...attributes });
  const textarea = (id, attributes = {}) => node('textarea', { id, rows: 6, ...attributes });
  function select(id, options) {
    return node('select', { id }, options.map(([value, label]) => node('option', { value, text: label })));
  }
  const toggle = (id, text, checked = false) => node('label', { className: 'agent-toggle' }, input(id, { type: 'checkbox', checked }), node('span', { text }));
  const card = (id, number, title, description, ...children) => node('section', { className: 'panel agent-card', 'aria-labelledby': id },
    node('div', { className: 'agent-card-heading' }, node('span', { className: 'agent-step', text: number }), node('div', {}, node('h2', { id, text: title }), help(description))), children);
  const dateText = value => {
    const valueDate = new Date(value);
    return Number.isNaN(valueDate.getTime()) ? '' : new Intl.DateTimeFormat('mn-MN', { timeZone: 'Asia/Ulaanbaatar', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(valueDate);
  };

  function mount() {
    const view = document.getElementById('view-ai-agent'), auth = global.nexerpAuth;
    if (active && (active.auth !== auth || auth?.can?.('ai_assistant.use') !== true)) active.destroy();
    if (!view || auth?.can?.('ai_assistant.use') !== true || typeof global.MomoAgentService !== 'function') return;
    if (active?.view === view && active.auth === auth) return;
    active?.destroy();
    const service = new global.MomoAgentService(auth);
    const actorId = auth.profile?.id, organizationId = auth.profile?.organizationId ?? auth.profile?.organization_id;
    let disposed = false, pagesLoaded = false, pagesLoading = false, pages = [], pageId = '', model = null;
    let loading = false, writing = false, settingsDirty = false, sourceDirty = false, generation = 0, catalogLoading = false, catalogRequest = 0;
    let usageLoading = false, usageRequest = 0;
    let editingId = null, editingVersion = null, editingErpProductId = null, settingsVersion = null, archiveArmed = null, catalogRows = [];
    const current = () => !disposed && global.nexerpAuth === auth && auth.profile?.id === actorId &&
      (auth.profile?.organizationId ?? auth.profile?.organization_id) === organizationId && auth.can?.('ai_assistant.use') === true;
    const writable = () => current() && auth.can?.('ai_suggestions.create') === true;

    const pageSelect = select('agent-page', [['', 'Page сонгоно уу']]);
    const reload = button('agent-reload', 'Дахин ачаалах');
    const status = node('div', { id: 'agent-status', className: 'agent-status', role: 'status', 'aria-live': 'polite', text: 'Page сонгоод хадгалсан мэдээлэл, хариулах заавраа удирдана.' });
    const error = node('p', { id: 'agent-error', className: 'agent-notice error', role: 'alert', hidden: true });
    const feedback = node('p', { id: 'agent-feedback', className: 'agent-notice', role: 'status', 'aria-live': 'polite', hidden: true });
    const scope = node('p', { id: 'agent-page-scope', className: 'agent-help' });
    const permissionsNote = node('p', { className: 'agent-help', id: 'agent-permission-note' });

    const name = input('agent-name', { type: 'text', maxlength: 120, required: true, placeholder: 'MomoShop туслах' });
    const instructions = textarea('agent-instructions', { rows: 8, maxlength: 8000, required: true,
      placeholder: 'Монголоор, товч бөгөөд эелдэг хариул. Үнэ, үлдэгдлийг зөвхөн хадгалсан мэдээллээс хэл. Мэдээлэл дутуу бол ажилтан шалгана гэж хэл.' });
    const deliveryConditions = textarea('agent-delivery-conditions', { rows: 3, maxlength: 4000, placeholder: 'Жишээ: Хүргэлтийн бүс, төлбөр, хүргэх хугацаа, авах цэгийн нөхцөл…' });
    const enabled = toggle('agent-enabled', 'AI хариуны санал бэлтгэхийг идэвхжүүлэх');
    const messenger = toggle('agent-messenger', 'Messenger чат');
    const comments = toggle('agent-comments', 'Нийтийн сэтгэгдэл');
    const settingsState = node('span', { id: 'agent-settings-state', className: 'agent-help', text: 'Хадгалсан заавар дараагийн саналд хэрэглэгдэнэ.' });
    const settingsSave = button('agent-settings-save', 'Заавар хадгалах', true); settingsSave.type = 'submit';
    const settingsForm = node('form', { id: 'agent-settings-form', className: 'agent-form' }, field('Agent-ийн нэр', name),
      field('AI юу гэж хариулах вэ?', instructions, 'Харилцах өнгө аяс, үнэ, хүргэлт, тодруулах асуулт болон ажилтанд шилжүүлэх нөхцөлөө бичээрэй.'),
      field('Энэ Page-ийн хүргэлтийн нөхцөл', deliveryConditions, 'Зөвхөн энэ Page-ийн хариунд ашиглана. Тодорхойгүй нөхцөлийг хоосон үлдээж болно.'),
      node('fieldset', { className: 'agent-options' }, node('legend', { text: 'Хариулах суваг' }), enabled,
        node('div', { className: 'agent-channels' }, messenger, comments)),
      node('div', { className: 'agent-form-footer' }, settingsState, settingsSave));

    const previewChannel = select('agent-preview-channel', [['messenger', 'Messenger чат'], ['comment', 'Нийтийн сэтгэгдэл']]);
    const previewSource = select('agent-preview-source', [['', 'Тохирох мэдээллийг сонгох']]);
    const previewMessage = textarea('agent-preview-message', { rows: 4, maxlength: 6000, required: true, placeholder: 'Энэ бараа хэд вэ? Хүргэлттэй юу?' });
    const previewHint = node('span', { id: 'agent-preview-hint', className: 'agent-help' });
    const previewSubmit = button('agent-preview-submit', 'Хариу турших', true); previewSubmit.type = 'submit';
    const previewForm = node('form', { id: 'agent-preview-form', className: 'agent-form' },
      node('div', { className: 'agent-fields-row' }, field('Суваг', previewChannel), field('Холбогдох мэдээлэл', previewSource)),
      field('Үйлчлүүлэгчийн асуулт', previewMessage, 'Туршилтад зохиомол асуулт ашиглаарай. Эндээс Facebook рүү хариу илгээхгүй.'),
      node('div', { className: 'agent-form-footer' }, previewHint, previewSubmit));
    const previewText = node('p', { id: 'agent-preview-text', className: 'agent-response' });
    const previewProvider = node('span', { id: 'agent-preview-provider', className: 'agent-tag' });
    const previewReview = node('p', { id: 'agent-preview-review', className: 'agent-review', text: 'Мэдээлэл дутуу байна. Хариуг ажилтан нягтална.', hidden: true });
    const previewMatched = node('p', { id: 'agent-preview-matched', className: 'agent-help' });
    const previewUsageWarning = node('p', { id: 'agent-preview-usage-warning', className: 'agent-review', hidden: true });
    const previewResult = node('div', { id: 'agent-preview-result', className: 'agent-preview-result', hidden: true },
      node('div', { className: 'agent-result-heading' }, node('strong', { text: 'Хариуны санал' }), previewProvider), previewText, previewReview, previewMatched, previewUsageWarning);

    const usagePeriod = select('agent-usage-period', [['month', 'Энэ сар'], ['day', 'Өнөөдөр']]);
    const usageRefresh = button('agent-usage-refresh', 'Хэрэглээ шинэчлэх');
    const usageRange = node('p', { id: 'agent-usage-range', className: 'agent-help' });
    const usageStatus = node('p', { id: 'agent-usage-status', className: 'agent-help', role: 'status', 'aria-live': 'polite', text: 'Page сонгоод бүртгэгдсэн хэрэглээг харна.' });
    const usageValues = {};
    const usageMetrics = node('div', { className: 'agent-usage-metrics' });
    for (const [key, label] of [['calls', 'Бүртгэгдсэн AI дуудлага'], ['inputTokens', 'Оролтын токен'], ['cachedInputTokens', 'Кэштэй оролтын токен'], ['outputTokens', 'Гаралтын токен'], ['costUsdEstimate', 'Зардлын тооцоо · USD']]) {
      const id = { calls: 'agent-usage-calls', inputTokens: 'agent-usage-input-tokens', cachedInputTokens: 'agent-usage-cached-tokens', outputTokens: 'agent-usage-output-tokens', costUsdEstimate: 'agent-usage-cost' }[key];
      const value = node('strong', { id, text: '—' }); usageValues[key] = value;
      usageMetrics.append(node('article', {}, node('span', { text: label }), value));
    }
    const usageBody = node('div', { className: 'agent-usage-body' },
      node('div', { className: 'agent-usage-toolbar' }, field('Хугацаа · Улаанбаатарын цагаар', usagePeriod), usageRefresh), usageRange, usageMetrics, usageStatus,
      help('Зөвхөн энэ функц идэвхжсэнээс хойш бүртгэлд орсон дуудлагын дүн. Өмнөх OpenAI дансны хэрэглээ, төлбөрийг нөхөж тооцохгүй. USD дүн нь тооцоолол; нэхэмжлэх биш.'));
    const usageCard = card('agent-usage-heading', '03', 'AI хэрэглээ ба зардал', 'Сонгосон Page-ийн бүртгэгдсэн дуудлага, токен болон USD тооцоог харуулна.', usageBody);

    const catalogQuery = input('agent-catalog-query', { type: 'search', maxlength: 120, placeholder: 'ERP барааны нэр эсвэл SKU' });
    const catalogSearch = button('agent-catalog-search', 'Бараа хайх'); catalogSearch.type = 'submit';
    const catalogStatus = node('p', { id: 'agent-catalog-status', className: 'agent-help', role: 'status', text: 'ERP-ийн барааг хайж сонгосон Page-тай холбоно. Үнэ, үлдэгдэл ERP-ээс уншигдана.' });
    const catalogResults = node('div', { id: 'agent-catalog-results', className: 'agent-catalog-results' });
    const catalogForm = node('form', { id: 'agent-catalog-form', className: 'agent-catalog' }, node('label', { for: 'agent-catalog-query', text: 'ERP бараатай холбох' }),
      node('div', { className: 'agent-catalog-search-row' }, catalogQuery, catalogSearch), catalogStatus, catalogResults);

    const importKind = select('agent-import-kind', [['post', 'Пост'], ['video', 'Бичлэг']]);
    const importReference = input('agent-import-reference', { type: 'text', maxlength: 2048, required: true, placeholder: 'Facebook шууд холбоос эсвэл тоон ID' });
    const importSubmit = button('agent-import-submit', 'Мэдээлэл авах'); importSubmit.type = 'submit';
    const importHint = node('p', { id: 'agent-import-hint', className: 'agent-help' });
    const importForm = node('form', { id: 'agent-import-form', className: 'agent-import' },
      node('label', { for: 'agent-import-reference', text: 'Facebook-ээс мэдээлэл авах' }),
      node('div', { className: 'agent-import-row' }, importKind, importReference, importSubmit), importHint);
    importKind.setAttribute('aria-label', 'Facebook мэдээллийн төрөл');

    const sourceFilter = select('agent-source-filter', [['all', 'Бүх мэдээлэл'], ['product', 'Бараа'], ['post', 'Пост'], ['video', 'Бичлэг']]);
    const sourceCount = node('span', { id: 'agent-source-count', className: 'agent-tag', text: '0 мэдээлэл' });
    const sourceList = node('div', { id: 'agent-source-list', className: 'agent-source-list' });
    const newSource = button('agent-source-new', 'Шинээр нэмэх');
    const sourceHeading = node('h3', { id: 'agent-source-heading', text: 'Мэдээлэл нэмэх' });
    const sourceKind = select('agent-source-kind', Object.entries(kinds));
    const sourceTitle = input('agent-source-title', { type: 'text', maxlength: 200, required: true, placeholder: 'Жишээ: Гутал хадгалах хайрцаг' });
    const sourceUrl = input('agent-source-url', { type: 'url', maxlength: 2048, placeholder: 'https://www.facebook.com/…' });
    const sourceText = textarea('agent-source-text', { rows: 8, maxlength: 12000, required: true, placeholder: 'Одоогийн үнэ, хэмжээ, сонголт, үлдэгдэл, хүргэлтийн нөхцөл, постын текст эсвэл бичлэгт хэлсэн мэдээллээ бичнэ үү.' });
    const sourceEnabled = toggle('agent-source-enabled', 'AI хариулахдаа ашиглана', true);
    const sourceVersion = node('span', { id: 'agent-source-version', className: 'agent-help', text: 'Шинэ мэдээлэл' });
    const sourceLinkedNote = node('p', { id: 'agent-source-linked-note', className: 'agent-linked-note', hidden: true,
      text: 'ERP-тэй холбоотой барааны нэр, үнэ, үлдэгдлийг ERP-ийн «Бараа» хэсэгт засна. Энд зөвхөн энэ Page-д ашиглах эсэхийг тохируулна.' });
    const sourceSave = button('agent-source-save', 'Мэдээлэл хадгалах', true); sourceSave.type = 'submit';
    const sourceForm = node('form', { id: 'agent-source-form', className: 'agent-form' }, sourceLinkedNote, field('Төрөл', sourceKind), field('Гарчиг / барааны нэр', sourceTitle),
      field('Эх сурвалжийн холбоос · заавал биш', sourceUrl), field('Баталгаатай мэдээлэл', sourceText), sourceEnabled,
      node('div', { className: 'agent-form-footer' }, sourceVersion, sourceSave));

    view.replaceChildren(node('div', { className: 'page-heading agent-page-heading' },
      node('div', {}, node('p', { className: 'eyebrow', text: 'AI AGENT УДИРДЛАГА' }), node('h1', { text: 'Мэдээлэл заа. Хариуг чиглүүл.' }),
        node('p', { text: 'Бараа, Facebook пост, бичлэгийн мэдээллийг шинэчилж, чат болон сэтгэгдэлд юу гэж хариулахыг заана.' }))),
      node('div', { className: 'panel agent-toolbar' }, field('Facebook Page', pageSelect), node('div', { className: 'agent-toolbar-copy' }, scope, permissionsNote), reload),
      status, error, feedback,
      node('div', { className: 'agent-layout' }, card('agent-settings-heading', '01', 'AI хэрхэн хариулах вэ?', 'Заавар болон сувгийн тохиргоо сонгосон Page-д хадгалагдана.', settingsForm),
        card('agent-preview-heading', '02', 'Туршилтын чат', 'Messenger холбохгүйгээр асуултаа бичиж, хадгалсан мэдээллээр хариуг туршина.', previewForm, previewResult)),
      usageCard,
      card('agent-knowledge-heading', '04', 'AI-ийн ашиглах мэдээлэл', 'Үнэ, үлдэгдэл, нөхцөл өөрчлөгдөхөд энд шинэчилнэ. Ашиглахгүй мэдээллийг идэвхгүй болгож эсвэл архивлана.',
        catalogForm, importForm, node('div', { className: 'agent-knowledge-layout' },
          node('div', { className: 'agent-source-browser' }, node('div', { className: 'agent-source-toolbar' }, field('Мэдээллийн төрөл', sourceFilter), sourceCount), sourceList),
          node('div', { className: 'agent-source-editor' }, node('div', { className: 'agent-editor-heading' }, sourceHeading, newSource), sourceForm))));

    const message = (element, value) => { element.textContent = value || ''; element.hidden = !value; };
    const clearMessages = () => { message(error, ''); message(feedback, ''); };
    function clearPreview() {
      previewResult.hidden = true; previewText.textContent = ''; previewProvider.textContent = ''; previewMatched.textContent = ''; previewReview.hidden = true; previewUsageWarning.hidden = true; previewUsageWarning.textContent = '';
    }
    function clearUsage() {
      usageRequest++; usageLoading = false; usageRange.textContent = '';
      for (const value of Object.values(usageValues)) value.textContent = '—';
      usageStatus.classList.remove('error'); usageStatus.textContent = pageId ? 'Бүртгэгдсэн хэрэглээг уншиж байна…' : 'Page сонгоод бүртгэгдсэн хэрэглээг харна.';
    }
    function hasDirty() { return settingsDirty || sourceDirty; }
    function discardDirty(text) { return !hasDirty() || global.confirm(text); }
    function resetSource() {
      editingId = null; editingVersion = null; editingErpProductId = null; archiveArmed = null; sourceDirty = false; sourceForm.reset(); sourceLinkedNote.hidden = true;
      sourceHeading.textContent = 'Мэдээлэл нэмэх'; sourceVersion.textContent = 'Шинэ мэдээлэл';
      sourceSave.textContent = 'Мэдээлэл хадгалах';
    }
    function updateControls() {
      const unavailable = !model || loading || writing || !writable();
      for (const form of [settingsForm, sourceForm, previewForm, importForm]) {
        form.setAttribute('aria-busy', String(loading || writing));
        for (const control of form.querySelectorAll('input,textarea,select,button')) control.disabled = unavailable;
      }
      pageSelect.disabled = pagesLoading || writing;
      reload.disabled = pagesLoading || loading || writing;
      newSource.disabled = unavailable;
      sourceFilter.disabled = !model || loading || writing;
      view.setAttribute('aria-busy', String(pagesLoading || loading || writing));
      if (model) {
        const settings = model.settings, capabilities = model.capabilities || {};
        previewSubmit.disabled = unavailable || hasDirty();
        importSubmit.disabled = unavailable || !capabilities.facebookConfigured;
        previewHint.textContent = !writable() ? 'Танд зөвхөн харах эрх байна.' : hasDirty() ? 'Өөрчлөлтөө эхлээд хадгалаарай.' :
          capabilities.aiConfigured && settings.enabled ? 'Хадгалсан заавар, баталгаатай ERP мэдээллийг ашиглана.' : 'ERP-ийн баталгаатай мэдээллээр хариу бэлтгэнэ. AI загварын холболт шаардахгүй.';
      } else previewHint.textContent = pageId ? 'Page-ийн тохиргоог ачаална уу.' : 'Page сонгоно уу.';
      if (editingErpProductId) for (const control of [sourceKind, sourceTitle, sourceUrl, sourceText]) control.disabled = true;
      catalogQuery.disabled = catalogSearch.disabled = !model || loading || writing || catalogLoading;
      usagePeriod.disabled = usageRefresh.disabled = !model || !pageId || loading || usageLoading;
      usageCard.setAttribute('aria-busy', String(usageLoading));
      for (const control of catalogResults.querySelectorAll('[data-agent-link-product]')) {
        control.disabled = !model || loading || writing || catalogLoading || !writable() || model.sources.some(source => source.erpProductId === control.dataset.agentLinkProduct);
      }
      permissionsNote.textContent = writable() ? 'Заавар, барааны мэдээлэл засах эрхтэй.' : 'Танд зөвхөн мэдээлэл харах эрх байна.';
    }
    function renderCapabilities() {
      if (!model) return;
      const capabilities = model.capabilities || {};
      status.classList.toggle('pending', capabilities.aiConfigured !== true);
      const backend = capabilities.aiBackend === 'render' ? 'Render AI сервер' : 'AI сервер';
      status.textContent = capabilities.aiConfigured
        ? `${backend}т түлхүүр тохируулсан · ${capabilities.model || 'OpenAI'}. Энэ нь серверийн бэлэн байдлын төлөв; бодит API хандалтыг хариу туршиж шалгана. Facebook рүү шууд хариу илгээхгүй.`
        : `${capabilities.gatewayConfigured ? 'Render AI серверийн холболт тохируулсан. ' : ''}AI түлхүүр хүлээгдэж байна. ERP-ийн баталгаатай мэдээллээр туршилтын хариу одоо бэлтгэнэ. Энэ нь AI загварын хариу биш; Facebook рүү илгээхгүй.`;
      importHint.textContent = capabilities.facebookConfigured
        ? 'Сонгосон Page-ийн пост, бичлэгийн тайлбарыг авна. Бичлэгт хэлсэн нэмэлт мэдээллийг доор текстээр оруулна уу.'
        : 'Facebook-ээс унших холболт бэлэн биш байна. Пост, бичлэгийн текст болон барааны мэдээллийг гараар нэмж болно.';
    }
    function renderSettings() {
      if (!model || settingsDirty) return;
      const settings = model.settings;
      settingsVersion = settings.version;
      name.value = settings.name || ''; instructions.value = settings.instructions || ''; deliveryConditions.value = settings.deliveryConditions || '';
      enabled.querySelector('input').checked = settings.enabled === true;
      messenger.querySelector('input').checked = settings.messengerEnabled === true;
      comments.querySelector('input').checked = settings.commentsEnabled === true;
      settingsState.textContent = settings.version ? `Хадгалсан заавар · хувилбар ${settings.version}` : 'Анхны заавраа хадгалаарай.';
    }
    function renderUsage(usage) {
      const numeric = value => Number.isSafeInteger(value) && value >= 0;
      const count = value => numeric(value) ? (usage.partial ? '≥ ' : '') + new Intl.NumberFormat('mn-MN').format(value) : 'Тодорхойгүй';
      const usd = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 6, maximumFractionDigits: 6 }).format(value) : 'Тодорхойгүй';
      for (const key of ['calls', 'inputTokens', 'cachedInputTokens', 'outputTokens']) usageValues[key].textContent = count(usage[key]);
      usageValues.costUsdEstimate.textContent = usd(usage.costUsdEstimate);
      const notes = [usage.calls === 0 ? 'Энэ хугацаанд бүртгэгдсэн AI дуудлага 0 байна.' : 'Энэ Page-ийн бүртгэлд орсон AI дуудлагын дүн.'];
      if (usage.partial) notes.push(`${Number.isSafeInteger(usage.limit) ? usage.limit + ' хүртэлх' : 'Хязгаартай'} бичлэгийн дүн; тухайн хугацааны бүтэн хэрэглээ биш.`);
      if (numeric(usage.unknownTokenCalls) && usage.unknownTokenCalls > 0) notes.push(`${usage.unknownTokenCalls} дуудлагын токены мэдээлэл дутуу.`);
      if (numeric(usage.uncostedCalls) && usage.uncostedCalls > 0) notes.push(`${usage.uncostedCalls} дуудлагын зардлыг тооцох мэдээлэл дутуу.`);
      if (usage.costUsdEstimate === null && typeof usage.knownCostUsdEstimate === 'number' && usage.knownCostUsdEstimate > 0) notes.push(`Тооцоолох боломжтой хэсэг: ${usd(usage.knownCostUsdEstimate)}. Энэ нь нийт зардал биш.`);
      usageStatus.textContent = notes.join(' '); usageStatus.classList.remove('error');
      const usageDate = value => {
        const date = new Date(value);
        return value && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat('mn-MN', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date) : '';
      };
      const start = usageDate(usage.periodStart), end = usageDate(usage.periodEnd);
      usageRange.textContent = start && end ? `Бүртгэлийн хугацаа: ${start} — ${end} · Улаанбаатарын цагаар` : 'Бүртгэлийн хугацааны хил тодорхойгүй.';
    }
    async function refreshUsage() {
      if (!current() || !model || !pageId) return;
      const epoch = generation, requestId = ++usageRequest, capturedPage = pageId, period = usagePeriod.value;
      usageLoading = true; usageStatus.classList.remove('error'); usageStatus.textContent = 'AI хэрэглээний бүртгэлийг уншиж байна…';
      for (const value of Object.values(usageValues)) value.textContent = '—';
      usageRange.textContent = ''; updateControls();
      try {
        const result = await service.usage(capturedPage, { period });
        if (!current() || epoch !== generation || capturedPage !== pageId || requestId !== usageRequest || period !== usagePeriod.value) return;
        renderUsage(result);
      } catch (issue) {
        if (current() && epoch === generation && requestId === usageRequest) {
          usageStatus.classList.add('error'); usageStatus.textContent = (issue.message || 'AI хэрэглээний бүртгэлийг уншиж чадсангүй.') + ' Туршилтын чат болон мэдээлэл хадгалах хэсгийг ашиглаж болно.';
        }
      } finally { if (current() && epoch === generation && requestId === usageRequest) { usageLoading = false; updateControls(); } }
    }
    function renderSourceOptions() {
      const previous = previewSource.value;
      previewSource.replaceChildren(node('option', { value: '', text: 'Тохирох мэдээллийг сонгох' }));
      for (const source of model?.sources || []) if (source.enabled) previewSource.append(node('option', { value: source.id, text: `${kinds[source.kind] || source.kind} · ${source.title}` }));
      if ([...previewSource.options].some(option => option.value === previous)) previewSource.value = previous;
    }
    function amount(value, suffix = '') {
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? new Intl.NumberFormat('mn-MN', { maximumFractionDigits: 2 }).format(value) + suffix : 'Тодорхойгүй';
    }
    function factsList(product) {
      const result = node('dl', { className: 'agent-product-facts' });
      const values = [['Үнэ', amount(product.price, ' ₮')], ['Үлдэгдэл', product.stockKnown === false ? 'Тодорхойгүй' : amount(product.stock)]];
      if(product.barcode)values.push(['Баркод',product.barcode]);
      if(product.category)values.push(['Ангилал',product.category]);
      if(product.verifiedAt)values.push(['ERP-ээс шалгасан',dateText(product.verifiedAt)]);
      if (typeof product.salePrice === 'number' && product.salePrice !== product.price) values.splice(1, 0, ['Үндсэн үнэ', amount(product.salePrice, ' ₮')]);
      for (const [label, value] of values) result.append(node('div', {}, node('dt', { text: label }), node('dd', { text: value })));
      return result;
    }
    function renderCatalog() {
      catalogResults.replaceChildren();
      for (const product of catalogRows) {
        const linked = model?.sources.some(source => source.erpProductId === product.id);
        const row = node('article', { className: 'agent-catalog-card', 'data-agent-catalog-product': product.id },
          node('div', { className: 'agent-catalog-heading' }, node('strong', { text: product.name || 'ERP бараа' }), node('span', { className: 'agent-tag', text: product.sku || 'SKU байхгүй' })), factsList(product));
        if(typeof product.imageUrl==='string')try{const image=new URL(product.imageUrl);if(image.protocol==='https:'&&!image.username&&!image.password){const element=node('img',{src:image.href,alt:product.name||'ERP бараа',loading:'lazy',referrerpolicy:'no-referrer'});element.style.cssText='width:100%;height:130px;object-fit:contain';row.prepend(element);}}catch{}
        if (typeof product.instructions === 'string' && product.instructions) row.append(help(product.instructions));
        const footer = node('div', { className: 'agent-catalog-footer' }, help(product.updatedAt ? 'ERP шинэчлэлт · ' + dateText(product.updatedAt) : 'Сүүлийн шинэчлэлтийн цаг тодорхойгүй'));
        if (writable()) {
          const link = button('', linked ? 'Энэ Page-д холбогдсон' : 'Энэ Page-д холбох', !linked);
          link.removeAttribute('id'); link.dataset.agentLinkProduct = product.id; link.disabled = linked || loading || writing || catalogLoading;
          link.addEventListener('click', () => perform(async (capturedPage, guard) => {
            const next = await service.linkProduct(capturedPage, { productId: product.id });
            if (!guard()) return;
            adopt(next); renderCatalog(); message(feedback, 'ERP бараа энэ Page-д холбогдлоо. Үнэ, үлдэгдлийг хариу бэлтгэх бүрд ERP-ээс авна.');
          }));
          footer.append(link);
        }
        row.append(footer); catalogResults.append(row);
      }
    }
    function editSource(source) {
      if (!writable() || writing || loading) return;
      if (sourceDirty && !global.confirm('Хадгалаагүй мэдээллээ орхиод өөр эх сурвалж засах уу?')) return;
      editingId = source.id; editingVersion = source.version; editingErpProductId = source.erpProductId || null; sourceDirty = false; archiveArmed = null;
      sourceHeading.textContent = 'Мэдээлэл шинэчлэх'; sourceKind.value = source.kind; sourceTitle.value = source.title;
      sourceUrl.value = source.url || ''; sourceText.value = source.text; sourceEnabled.querySelector('input').checked = source.enabled === true;
      sourceVersion.textContent = `Хувилбар ${source.version} · ${dateText(source.updatedAt)}`;
      sourceLinkedNote.hidden = !editingErpProductId;
      sourceSave.textContent = editingErpProductId ? 'Ашиглах тохиргоо хадгалах' : 'Мэдээлэл хадгалах';
      renderSources(); updateControls(); sourceTitle.focus();
    }
    function renderSources() {
      sourceList.replaceChildren();
      const sources = model?.sources || [], visible = sources.filter(source => sourceFilter.value === 'all' || source.kind === sourceFilter.value);
      sourceCount.textContent = `${sources.length} мэдээлэл`;
      if (!visible.length) {
        sourceList.append(node('div', { className: 'agent-empty' }, node('strong', { text: sources.length ? 'Энэ төрлийн мэдээлэл алга' : 'Мэдээллээ нэмж эхлээрэй' }), help('Барааны одоогийн үнэ, нөхцөл болон пост, бичлэгийн мэдээллээ оруулна уу.')));
        return;
      }
      for (const source of visible) {
        const row = node('article', { className: 'agent-source-card' + (source.id === editingId ? ' selected' : ''), 'data-agent-source': source.id });
        row.append(node('div', { className: 'agent-source-meta' }, node('span', { className: 'agent-tag', text: source.erpProductId ? 'ERP бараа' : kinds[source.kind] || source.kind }),
          node('span', { className: source.enabled ? 'agent-source-active' : 'agent-source-inactive', text: source.enabled ? 'Ашиглаж байгаа' : 'Идэвхгүй' })),
        node('h3', { text: source.title }), node('p', { className: 'agent-source-excerpt', text: source.text.length > 190 ? source.text.slice(0, 190) + '…' : source.text }));
        if (source.erpProductId) {
          if (source.facts && typeof source.facts === 'object') row.append(factsList(source.facts));
          row.append(help('Үнэ, үлдэгдлийг хариу бэлтгэх бүрд ERP-ээс шинэчилж авна.'));
        }
        if (source.url) {
          try {
            const url = new URL(source.url);
            if (url.protocol === 'https:' && !url.username && !url.password) row.append(node('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', className: 'agent-source-link', text: 'Эх сурвалжийг нээх ↗' }));
          } catch { /* Source links remain optional. */ }
        }
        const actions = node('div', { className: 'agent-source-actions' }, node('span', { className: 'agent-help', text: dateText(source.updatedAt) }));
        if (writable()) {
          const edit = button('', 'Засах'), archive = button('', archiveArmed === source.id ? 'Архивлахыг батлах' : 'Архивлах');
          edit.removeAttribute('id'); archive.removeAttribute('id');
          edit.setAttribute('aria-label', `${source.title} мэдээллийг засах`); archive.setAttribute('aria-label', `${source.title} мэдээллийг архивлах`);
          edit.disabled = archive.disabled = writing || loading;
          edit.addEventListener('click', () => editSource(source));
          archive.addEventListener('click', () => {
            if (writing || loading || !writable()) return;
            if (archiveArmed !== source.id) { archiveArmed = source.id; renderSources(); message(feedback, 'Архивласан мэдээлэл дараагийн AI саналд ашиглагдахгүй. Батлах бол «Архивлахыг батлах» товчийг дарна уу.'); return; }
            if (editingId === source.id && sourceDirty && !global.confirm('Хадгалаагүй засварыг орхиод мэдээллийг архивлах уу?')) return;
            perform(async (capturedPage, guard) => {
              const next = await service.archiveSource(capturedPage, source.id, source.version);
              if (!guard()) return;
              if (editingId === source.id) resetSource();
              adopt(next); message(feedback, 'Мэдээлэл архивлагдлаа. Дараагийн саналд ашиглахгүй.');
            });
          });
          actions.append(node('div', {}, edit, archive));
        }
        row.append(actions); sourceList.append(row);
      }
    }
    function adopt(snapshot) {
      if (!snapshot?.settings || !Array.isArray(snapshot.sources)) throw new Error('Agent-ийн мэдээллийн бүтэц буруу байна. Дахин ачаална уу.');
      model = snapshot; clearPreview(); renderSettings(); renderCapabilities(); renderSources(); renderSourceOptions(); renderCatalog(); updateControls();
    }
    async function loadPage() {
      if (!current() || !pageId || writing) return;
      const epoch = ++generation, capturedPage = pageId;
      loading = true; clearMessages(); clearPreview(); clearUsage(); updateControls();
      status.textContent = 'Хадгалсан заавар, мэдээллийг ачаалж байна…';
      try {
        const next = await service.load(capturedPage);
        if (!current() || epoch !== generation || capturedPage !== pageId) return;
        adopt(next); void refreshUsage();
      } catch (issue) {
        if (current() && epoch === generation) { message(error, issue.message || 'Мэдээлэл ачаалсангүй.'); status.textContent = 'Agent-ийн мэдээллийг ачаалж чадсангүй. «Дахин ачаалах» товчоор дахин оролдоно уу.'; }
      } finally { if (current() && epoch === generation) { loading = false; updateControls(); renderSources(); } }
    }
    async function ensurePages() {
      if (!current() || pagesLoaded || pagesLoading || !view.classList.contains('active')) return;
      const epoch = generation; pagesLoading = true; updateControls(); clearMessages();
      try {
        const values = await service.pages();
        if (!current() || epoch !== generation) return;
        if (!Array.isArray(values)) throw new Error('Page-ийн мэдээлэл ачаалсангүй.');
        pages = values; pagesLoaded = true;
        pageSelect.replaceChildren(node('option', { value: '', text: values.length ? 'Page сонгоно уу' : 'Хандах эрхтэй Page алга' }));
        for (const page of pages) pageSelect.append(node('option', { value: page.id, text: page.name }));
        if (values.length) { pageId = values[0].id; pageSelect.value = pageId; updateScope(); await loadPage(); }
        else { status.textContent = 'Хандах эрхтэй Facebook Page олдсонгүй. Page-ийн эрхээ админаар шалгуулна уу.'; scope.textContent = ''; }
      } catch (issue) {
        if (current()) { message(error, issue.message || 'Page-ийн жагсаалт ачаалсангүй.'); status.textContent = 'Page-ийн жагсаалт ачаалсангүй.'; }
      } finally { if (current()) { pagesLoading = false; updateControls(); } }
    }
    function updateScope() {
      const page = pages.find(value => value.id === pageId);
      scope.textContent = page ? `${page.name}${page.external_page_id ? ' · Page ID ' + page.external_page_id : ''}` : 'Page сонгоно уу.';
    }
    async function perform(work) {
      if (!current() || !writable() || !model || loading || writing || !pageId) return;
      const epoch = generation, capturedPage = pageId;
      writing = true; clearMessages(); updateControls(); renderSources();
      try {
        // Each work callback must test this guard after its awaited service call.
        const guard = () => current() && epoch === generation && pageId === capturedPage;
        await work(capturedPage, guard);
      } catch (issue) { if (current() && epoch === generation) message(error, issue.message || 'Үйлдлийг гүйцэтгэж чадсангүй.'); }
      finally { if (current() && epoch === generation) { writing = false; updateControls(); renderSources(); } }
    }

    pageSelect.addEventListener('change', () => {
      if (writing) { pageSelect.value = pageId; return; }
      if (!discardDirty('Хадгалаагүй өөрчлөлтөө орхиод өөр Page сонгох уу?')) { pageSelect.value = pageId; return; }
      pageId = pageSelect.value; generation++; catalogRequest++; catalogLoading = false; catalogRows = []; catalogResults.replaceChildren(); catalogQuery.value = '';
      catalogStatus.textContent = 'ERP-ийн барааг хайж сонгосон Page-тай холбоно. Үнэ, үлдэгдэл ERP-ээс уншигдана.';
      model = null; settingsDirty = false; settingsVersion = null; resetSource(); settingsForm.reset(); clearPreview(); clearMessages(); clearUsage();
      updateScope(); renderSources(); renderSourceOptions(); updateControls();
      if (pageId) loadPage(); else status.textContent = 'Page сонгоод хадгалсан мэдээлэл, заавраа удирдана.';
    });
    reload.addEventListener('click', () => {
      if (!discardDirty('Хадгалаагүй өөрчлөлтөө орхиод хадгалсан мэдээллийг дахин ачаалах уу?')) return;
      settingsDirty = false; resetSource();
      if (!pagesLoaded || !pageId) { pagesLoaded = false; ensurePages(); } else loadPage();
    });
    sourceFilter.addEventListener('change', renderSources);
    usagePeriod.addEventListener('change', refreshUsage);
    usageRefresh.addEventListener('click', refreshUsage);
    catalogForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!current() || !model || !pageId || loading || writing || catalogLoading) return;
      const epoch = generation, requestId = ++catalogRequest, capturedPage = pageId;
      catalogLoading = true; catalogStatus.classList.remove('error'); catalogStatus.textContent = 'ERP барааг хайж байна…'; updateControls();
      try {
        const result = await service.catalog(capturedPage, catalogQuery.value.trim());
        if (!current() || epoch !== generation || capturedPage !== pageId || requestId !== catalogRequest) return;
        catalogRows = result.products;
        catalogStatus.textContent = catalogRows.length ? `${catalogRows.length} ERP бараа олдлоо. Холбох бараагаа сонгоно уу.` : 'Тохирох ERP бараа олдсонгүй. Нэр эсвэл SKU-г өөрчилж хайна уу.';
        renderCatalog();
      } catch (issue) {
        if (current() && epoch === generation && requestId === catalogRequest) {
          catalogRows = []; catalogResults.replaceChildren(); catalogStatus.classList.add('error');
          catalogStatus.textContent = issue.message || 'ERP каталогийг уншиж чадсангүй. Бусад мэдээллээ хадгалж болно.';
        }
      } finally { if (current() && epoch === generation && requestId === catalogRequest) { catalogLoading = false; updateControls(); } }
    });
    settingsForm.addEventListener('input', () => { settingsDirty = true; settingsState.textContent = 'Хадгалаагүй өөрчлөлт байна'; clearPreview(); updateControls(); });
    sourceForm.addEventListener('input', () => { sourceDirty = true; sourceVersion.textContent = 'Хадгалаагүй өөрчлөлт байна'; clearPreview(); updateControls(); });
    for (const eventName of ['input', 'change']) previewForm.addEventListener(eventName, () => { clearPreview(); updateControls(); });
    newSource.addEventListener('click', () => {
      if (sourceDirty && !global.confirm('Хадгалаагүй өөрчлөлтөө орхиод шинэ мэдээлэл нэмэх үү?')) return;
      resetSource(); renderSources(); clearPreview(); updateControls(); sourceTitle.focus();
    });
    settingsForm.addEventListener('submit', event => {
      event.preventDefault();
      perform(async (capturedPage, guard) => {
        const next = await service.saveSettings(capturedPage, { expectedVersion: settingsVersion, name: name.value.trim(), instructions: instructions.value.trim(),
          deliveryConditions: deliveryConditions.value.trim(),
          enabled: enabled.querySelector('input').checked, messengerEnabled: messenger.querySelector('input').checked, commentsEnabled: comments.querySelector('input').checked });
        if (!guard()) return;
        settingsDirty = false; adopt(next); message(feedback, 'Хариулах заавар хадгалагдлаа. Дараагийн саналд ашиглана.');
      });
    });
    sourceForm.addEventListener('submit', event => {
      event.preventDefault();
      perform(async (capturedPage, guard) => {
        const next = await service.saveSource(capturedPage, { ...(editingId ? { id: editingId, expectedVersion: editingVersion } : {}), kind: sourceKind.value,
          title: sourceTitle.value.trim(), text: sourceText.value.trim(), url: sourceUrl.value.trim(), enabled: sourceEnabled.querySelector('input').checked,
          ...(editingErpProductId ? { erpProductId: editingErpProductId } : {}) });
        if (!guard()) return;
        resetSource(); adopt(next); message(feedback, 'Мэдээлэл хадгалагдлаа. Дараагийн AI саналд шинэ мэдээлэл ашиглана.');
      });
    });
    importForm.addEventListener('submit', event => {
      event.preventDefault();
      perform(async (capturedPage, guard) => {
        const next = await service.importSource(capturedPage, { kind: importKind.value, reference: importReference.value.trim() });
        if (!guard()) return;
        adopt(next); importReference.value = ''; message(feedback, 'Facebook-ийн текст импортлогдлоо. Үнэ, нөхцөлөө шалгаад шаардлагатай бол засна уу.');
      });
    });
    previewForm.addEventListener('submit', event => {
      event.preventDefault();
      if (hasDirty()) { message(error, 'Туршихын өмнө заавар, мэдээллийн өөрчлөлтөө хадгална уу.'); return; }
      perform(async (capturedPage, guard) => {
        let result;
        try { result = await service.preview(capturedPage, { channel: previewChannel.value, message: previewMessage.value.trim(), ...(previewSource.value ? { sourceId: previewSource.value } : {}) }); }
        finally { if (guard()) void refreshUsage(); }
        if (!guard()) return;
        if (typeof result?.text !== 'string') throw new Error('AI хариуны бүтэц буруу байна.');
        previewText.textContent = result.text; previewProvider.textContent = result.source === 'verified-data-draft' ? 'ERP баримтаар · AI загвар биш' : result.model || (result.source === 'knowledge-fallback' ? 'Ажилтан шалгана' : 'Хариуны санал');
        previewReview.hidden = result.needsReview !== true;
        previewMatched.textContent = Array.isArray(result.matchedSources) && result.matchedSources.length ? 'Ашигласан мэдээлэл: ' + result.matchedSources.map(source => source.title).join(', ') : 'Тохирох мэдээлэл тодорхойгүй.';
        if (result.usageWarning || (result.model && result.usageRecorded === false)) {
          previewUsageWarning.textContent = typeof result.usageWarning === 'string' ? result.usageWarning.slice(0, 500) : 'Энэ AI дуудлагын хэрэглээний бүртгэл хадгалагдаагүй. Дүн дутуу байж болно.';
          previewUsageWarning.hidden = false;
        } else { previewUsageWarning.hidden = true; previewUsageWarning.textContent = ''; }
        previewResult.hidden = false; message(feedback, 'Туршилтын хариу бэлэн боллоо. Facebook рүү илгээгээгүй.');
      });
    });
    const observer = new MutationObserver(() => { if (!current()) destroy(); else ensurePages(); });
    observer.observe(view, { attributes: true, attributeFilter: ['class'] });
    function destroy() { disposed = true; generation++; observer.disconnect(); view.replaceChildren(); if (active?.view === view) active = null; }
    active = { auth, view, destroy };
    updateControls();
    ensurePages();
  }
  global.MomoAgentUI = { mount };
  global.addEventListener('momo:core-ready', mount);
  global.addEventListener('pagehide', () => active?.destroy());
  global.addEventListener('pageshow', mount);
  global.addEventListener('focus', mount);
  if (document.readyState !== 'loading') mount();
})(window);
