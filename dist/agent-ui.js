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
    let loading = false, writing = false, settingsDirty = false, sourceDirty = false, generation = 0;
    let editingId = null, editingVersion = null, settingsVersion = null, archiveArmed = null;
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
    const enabled = toggle('agent-enabled', 'AI хариуны санал бэлтгэхийг идэвхжүүлэх');
    const messenger = toggle('agent-messenger', 'Messenger чат');
    const comments = toggle('agent-comments', 'Нийтийн сэтгэгдэл');
    const settingsState = node('span', { id: 'agent-settings-state', className: 'agent-help', text: 'Хадгалсан заавар дараагийн саналд хэрэглэгдэнэ.' });
    const settingsSave = button('agent-settings-save', 'Заавар хадгалах', true); settingsSave.type = 'submit';
    const settingsForm = node('form', { id: 'agent-settings-form', className: 'agent-form' }, field('Agent-ийн нэр', name),
      field('AI юу гэж хариулах вэ?', instructions, 'Харилцах өнгө аяс, үнэ, хүргэлт, тодруулах асуулт болон ажилтанд шилжүүлэх нөхцөлөө бичээрэй.'),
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
    const previewResult = node('div', { id: 'agent-preview-result', className: 'agent-preview-result', hidden: true },
      node('div', { className: 'agent-result-heading' }, node('strong', { text: 'Хариуны санал' }), previewProvider), previewText, previewReview, previewMatched);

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
    const sourceSave = button('agent-source-save', 'Мэдээлэл хадгалах', true); sourceSave.type = 'submit';
    const sourceForm = node('form', { id: 'agent-source-form', className: 'agent-form' }, field('Төрөл', sourceKind), field('Гарчиг / барааны нэр', sourceTitle),
      field('Эх сурвалжийн холбоос · заавал биш', sourceUrl), field('Баталгаатай мэдээлэл', sourceText), sourceEnabled,
      node('div', { className: 'agent-form-footer' }, sourceVersion, sourceSave));

    view.replaceChildren(node('div', { className: 'page-heading agent-page-heading' },
      node('div', {}, node('p', { className: 'eyebrow', text: 'AI AGENT УДИРДЛАГА' }), node('h1', { text: 'Мэдээлэл заа. Хариуг чиглүүл.' }),
        node('p', { text: 'Бараа, Facebook пост, бичлэгийн мэдээллийг шинэчилж, чат болон сэтгэгдэлд юу гэж хариулахыг заана.' }))),
      node('div', { className: 'panel agent-toolbar' }, field('Facebook Page', pageSelect), node('div', { className: 'agent-toolbar-copy' }, scope, permissionsNote), reload),
      status, error, feedback,
      node('div', { className: 'agent-layout' }, card('agent-settings-heading', '01', 'AI хэрхэн хариулах вэ?', 'Заавар болон сувгийн тохиргоо сонгосон Page-д хадгалагдана.', settingsForm),
        card('agent-preview-heading', '02', 'Үйлчлүүлэгчид юу гэж хэлэх вэ?', 'Хадгалсан заавар, мэдээллээр хариуны санал бэлтгэнэ.', previewForm, previewResult)),
      card('agent-knowledge-heading', '03', 'AI-ийн ашиглах мэдээлэл', 'Үнэ, үлдэгдэл, нөхцөл өөрчлөгдөхөд энд шинэчилнэ. Ашиглахгүй мэдээллийг идэвхгүй болгож эсвэл архивлана.',
        importForm, node('div', { className: 'agent-knowledge-layout' },
          node('div', { className: 'agent-source-browser' }, node('div', { className: 'agent-source-toolbar' }, field('Мэдээллийн төрөл', sourceFilter), sourceCount), sourceList),
          node('div', { className: 'agent-source-editor' }, node('div', { className: 'agent-editor-heading' }, sourceHeading, newSource), sourceForm))));

    const message = (element, value) => { element.textContent = value || ''; element.hidden = !value; };
    const clearMessages = () => { message(error, ''); message(feedback, ''); };
    function clearPreview() {
      previewResult.hidden = true; previewText.textContent = ''; previewProvider.textContent = ''; previewMatched.textContent = ''; previewReview.hidden = true;
    }
    function hasDirty() { return settingsDirty || sourceDirty; }
    function discardDirty(text) { return !hasDirty() || global.confirm(text); }
    function resetSource() {
      editingId = null; editingVersion = null; archiveArmed = null; sourceDirty = false; sourceForm.reset();
      sourceHeading.textContent = 'Мэдээлэл нэмэх'; sourceVersion.textContent = 'Шинэ мэдээлэл';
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
        const channelEnabled = previewChannel.value === 'comment' ? settings.commentsEnabled : settings.messengerEnabled;
        previewSubmit.disabled = unavailable || !capabilities.aiConfigured || !settings.enabled || !channelEnabled || hasDirty();
        importSubmit.disabled = unavailable || !capabilities.facebookConfigured;
        previewHint.textContent = !writable() ? 'Танд зөвхөн харах эрх байна.' : hasDirty() ? 'Өөрчлөлтөө эхлээд хадгалаарай.' : !capabilities.aiConfigured ? 'AI түлхүүрийн тохиргоо хүлээгдэж байна.' :
          !settings.enabled || !channelEnabled ? 'Энэ сувгийн санал бэлтгэх тохиргоог идэвхжүүлж хадгална уу.' : 'Хадгалсан зааврыг ашиглана.';
      } else previewHint.textContent = pageId ? 'Page-ийн тохиргоог ачаална уу.' : 'Page сонгоно уу.';
      permissionsNote.textContent = writable() ? 'Заавар, барааны мэдээлэл засах эрхтэй.' : 'Танд зөвхөн мэдээлэл харах эрх байна.';
    }
    function renderCapabilities() {
      if (!model) return;
      const capabilities = model.capabilities || {};
      status.classList.toggle('pending', capabilities.aiConfigured !== true);
      status.textContent = capabilities.aiConfigured
        ? `AI түлхүүр тохируулсан · ${capabilities.model || 'OpenAI'}. Хариу туршиж хандалтыг шалгана. Хадгалсан тохиргоо Facebook рүү шууд хариу илгээхгүй.`
        : 'AI түлхүүрийн тохиргоо дуусаагүй байна. Заавар болон барааны мэдээллээ хадгалж болно. AI хариу үүсгэх холболт хүлээгдэж байна.';
      importHint.textContent = capabilities.facebookConfigured
        ? 'Сонгосон Page-ийн пост, бичлэгийн тайлбарыг авна. Бичлэгт хэлсэн нэмэлт мэдээллийг доор текстээр оруулна уу.'
        : 'Facebook-ээс унших холболт бэлэн биш байна. Пост, бичлэгийн текст болон барааны мэдээллийг гараар нэмж болно.';
    }
    function renderSettings() {
      if (!model || settingsDirty) return;
      const settings = model.settings;
      settingsVersion = settings.version;
      name.value = settings.name || ''; instructions.value = settings.instructions || '';
      enabled.querySelector('input').checked = settings.enabled === true;
      messenger.querySelector('input').checked = settings.messengerEnabled === true;
      comments.querySelector('input').checked = settings.commentsEnabled === true;
      settingsState.textContent = settings.version ? `Хадгалсан заавар · хувилбар ${settings.version}` : 'Анхны заавраа хадгалаарай.';
    }
    function renderSourceOptions() {
      const previous = previewSource.value;
      previewSource.replaceChildren(node('option', { value: '', text: 'Тохирох мэдээллийг сонгох' }));
      for (const source of model?.sources || []) if (source.enabled) previewSource.append(node('option', { value: source.id, text: `${kinds[source.kind] || source.kind} · ${source.title}` }));
      if ([...previewSource.options].some(option => option.value === previous)) previewSource.value = previous;
    }
    function editSource(source) {
      if (!writable() || writing || loading) return;
      if (sourceDirty && !global.confirm('Хадгалаагүй мэдээллээ орхиод өөр эх сурвалж засах уу?')) return;
      editingId = source.id; editingVersion = source.version; sourceDirty = false; archiveArmed = null;
      sourceHeading.textContent = 'Мэдээлэл шинэчлэх'; sourceKind.value = source.kind; sourceTitle.value = source.title;
      sourceUrl.value = source.url || ''; sourceText.value = source.text; sourceEnabled.querySelector('input').checked = source.enabled === true;
      sourceVersion.textContent = `Хувилбар ${source.version} · ${dateText(source.updatedAt)}`;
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
        row.append(node('div', { className: 'agent-source-meta' }, node('span', { className: 'agent-tag', text: kinds[source.kind] || source.kind }),
          node('span', { className: source.enabled ? 'agent-source-active' : 'agent-source-inactive', text: source.enabled ? 'Ашиглаж байгаа' : 'Идэвхгүй' })),
        node('h3', { text: source.title }), node('p', { className: 'agent-source-excerpt', text: source.text.length > 190 ? source.text.slice(0, 190) + '…' : source.text }));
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
      model = snapshot; clearPreview(); renderSettings(); renderCapabilities(); renderSources(); renderSourceOptions(); updateControls();
    }
    async function loadPage() {
      if (!current() || !pageId || writing) return;
      const epoch = ++generation, capturedPage = pageId;
      loading = true; clearMessages(); clearPreview(); updateControls();
      status.textContent = 'Хадгалсан заавар, мэдээллийг ачаалж байна…';
      try {
        const next = await service.load(capturedPage);
        if (!current() || epoch !== generation || capturedPage !== pageId) return;
        adopt(next);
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
      pageId = pageSelect.value; generation++; model = null; settingsDirty = false; settingsVersion = null; resetSource(); settingsForm.reset(); clearPreview(); clearMessages();
      updateScope(); renderSources(); renderSourceOptions(); updateControls();
      if (pageId) loadPage(); else status.textContent = 'Page сонгоод хадгалсан мэдээлэл, заавраа удирдана.';
    });
    reload.addEventListener('click', () => {
      if (!discardDirty('Хадгалаагүй өөрчлөлтөө орхиод хадгалсан мэдээллийг дахин ачаалах уу?')) return;
      settingsDirty = false; resetSource();
      if (!pagesLoaded || !pageId) { pagesLoaded = false; ensurePages(); } else loadPage();
    });
    sourceFilter.addEventListener('change', renderSources);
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
          enabled: enabled.querySelector('input').checked, messengerEnabled: messenger.querySelector('input').checked, commentsEnabled: comments.querySelector('input').checked });
        if (!guard()) return;
        settingsDirty = false; adopt(next); message(feedback, 'Хариулах заавар хадгалагдлаа. Дараагийн саналд ашиглана.');
      });
    });
    sourceForm.addEventListener('submit', event => {
      event.preventDefault();
      perform(async (capturedPage, guard) => {
        const next = await service.saveSource(capturedPage, { ...(editingId ? { id: editingId, expectedVersion: editingVersion } : {}), kind: sourceKind.value,
          title: sourceTitle.value.trim(), text: sourceText.value.trim(), url: sourceUrl.value.trim(), enabled: sourceEnabled.querySelector('input').checked });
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
        const result = await service.preview(capturedPage, { channel: previewChannel.value, message: previewMessage.value.trim(), ...(previewSource.value ? { sourceId: previewSource.value } : {}) });
        if (!guard()) return;
        if (typeof result?.text !== 'string') throw new Error('AI хариуны бүтэц буруу байна.');
        previewText.textContent = result.text; previewProvider.textContent = result.model || (result.source === 'knowledge-fallback' ? 'Ажилтан шалгана' : 'Хариуны санал');
        previewReview.hidden = result.needsReview !== true;
        previewMatched.textContent = Array.isArray(result.matchedSources) && result.matchedSources.length ? 'Ашигласан мэдээлэл: ' + result.matchedSources.map(source => source.title).join(', ') : 'Тохирох мэдээлэл тодорхойгүй.';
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
