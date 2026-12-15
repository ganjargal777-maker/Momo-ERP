/* SIS data stays in the authenticated tenant. Imports require an explicit preview. */
(function (global) {
  'use strict';
  let access = null, active = null;
  const maxFile = 10 * 1024 * 1024, pageSize = 50;
  const labels = { manual_import_ready: 'Excel унших горим бэлэн', not_configured: 'Холболт тохируулаагүй',
    blocked: 'Тохиргоо шаардлагатай', connected: 'Холбогдсон', manual_import: 'Excel импорт', catalog_import: 'Барааны Excel импорт',
    settings_update: 'Хуваарийн тохиргоо', manual_sync: 'Гараар шинэчлэх хүсэлт',
    matched: 'ERP бараатай таарсан', exact_sku: 'Кодоор таарсан', unmatched: 'Шинэ бараа · шалгах',
    staged: 'Шалгах', pending: 'Хүлээгдэж буй', succeeded: 'Амжилттай', success: 'Амжилттай', failed: 'Алдаатай' };
  const rejectionLabels = { duplicate_sku: 'SIS-ийн дотоод код давхардсан. Ижил кодтой бүх мөрийг тусгаарласан.',
    duplicate_barcode: 'Баркод давхардсан. Ижил баркодтой бүх мөрийг тусгаарласан.', invalid_sku: 'Дотоод код хоосон эсвэл текст хэлбэрээр баталгаажаагүй.',
    invalid_name: 'Барааны нэр хоосон эсвэл буруу.', invalid_product_number: 'Бүтээгдэхүүний дугаар текст хэлбэрээр баталгаажаагүй.',
    invalid_stock: 'Үлдэгдэл сөрөг, бутархай эсвэл буруу тоон утгатай.', invalid_price: 'Борлуулах үнэ дутуу эсвэл буруу.',
    invalid_cost: 'Өртөг үнэ буруу.', invalid_discountPrice: 'Хямдралын үнэ буруу.', invalid_category: 'Ангиллын текст буруу.',
    invalid_section: 'Тасгийн текст буруу.', row_shape: 'Мөрийн баганууд экспортын гарчигтай таарахгүй.', identity_conflict: 'SIS код болон ERP барааны холбоос зөрчилтэй.' };
  const rejectionMessage = row => rejectionLabels[row.error_code ?? row.code] ?? row.message ?? 'Шалгах шаардлагатай';
  const node = (tag, attributes = {}, ...children) => {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (key === 'text') element.textContent = value;
      else if (key === 'className') element.className = value;
      else if (value !== false && value != null) element.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) if (child != null) element.append(typeof child === 'string' ? document.createTextNode(child) : child);
    return element;
  };
  const button = (id, text, primary = false) => node('button', { id, type: 'button', className: 'btn ' + (primary ? 'primary' : 'secondary'), text });
  const dateText = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('mn-MN', { timeZone: 'Asia/Ulaanbaatar',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date);
  };
  const money = value => value == null ? '—' : new Intl.NumberFormat('mn-MN', { maximumFractionDigits: 2 }).format(value) + ' ₮';
  const quantity = value => value == null ? '—' : new Intl.NumberFormat('mn-MN', { maximumFractionDigits: 3 }).format(value);
  const identity = context => String(context?.profile?.id ?? '') + '|' + String(context?.profile?.organizationId ?? context?.profile?.organization_id ?? '');
  const permitted = context => context?.employeeAccess === true && context?.settingsAccess === true &&
    context.can?.('settings.system_manage') === true;
  function friendly(error) {
    if (error?.code === '42501') return 'SIS холболтыг удирдах Admin эрх шаардлагатай. Дахин нэвтэрч эрхээ шалгана уу.';
    if (['PGRST202', 'PGRST205', '42883'].includes(error?.code)) return 'SIS серверийн шинэчлэлт хараахан нэвтрээгүй байна.';
    if (error?.code === '22023' || error?.code === '23505') return 'Файл эсвэл тохиргоог сервер хүлээн авсангүй. Өмнөх импорттой зөрчилдөж байгаа эсэхийг шалгана уу.';
    return 'Хүсэлтийн үр дүнг баталгаажуулж чадсангүй. Холболтоо шалгаад дахин оролдоно уу.';
  }
  function setAccess(context, allowed) {
    if (!allowed || !permitted(context) || global.nexerpAuth !== context) {
      access = null; active?.destroy(); return;
    }
    if (active && (active.auth !== context || active.identity !== identity(context))) active.destroy();
    access = { auth: context, identity: identity(context) };
    if (document.querySelector('#settings-sis')?.classList.contains('active')) open();
  }
  function open() {
    const context = access?.auth, root = document.getElementById('settings-sis-content');
    if (!root || global.nexerpAuth !== context || access?.identity !== identity(context) || !permitted(context)) return;
    if (active?.auth === context && active.identity === identity(context)) { active.ensureLoaded(); return; }
    active?.destroy();
    const actor = identity(context), controller = new AbortController();
    let disposed = false, status = null, pending = false, reading = false, loaded = false, generation = 0, catalogGeneration = 0;
    let preview = null, offset = 0, total = 0, preparation = null, prepareRequest = null;
    const current = () => !disposed && global.nexerpAuth === context && identity(context) === actor &&
      access?.auth === context && access.identity === actor && permitted(context);
    const rpc = async (name, payload) => {
      if (!current()) throw Object.assign(new Error('Authorization changed'), { code: '42501' });
      const response = await context.client.rpc(name, payload === undefined ? undefined : { payload });
      if (response.error) throw response.error;
      if (!current()) throw Object.assign(new Error('Authorization changed'), { code: '42501' });
      return response.data;
    };
    const notice = node('p', { id: 'sis-notice', className: 'sis-notice', role: 'status', 'aria-live': 'polite', hidden: true });
    const message = (text, error = false) => { if (!current()) return; notice.textContent = text; notice.hidden = false; notice.classList.toggle('sis-error', error); notice.setAttribute('role', error ? 'alert' : 'status'); };
    const badge = node('span', { id: 'sis-connection-badge', className: 'sis-badge', text: 'Төлөв шалгаж байна…' });
    const refresh = button('sis-refresh', 'Төлөв шинэчлэх');
    const sync = button('sis-sync', 'SIS-ээс шинэчлэх');
    const timings = node('dl', { id: 'sis-timings', className: 'sis-timings' });
    const metrics = node('div', { id: 'sis-metrics', className: 'sis-metrics' });
    const blockers = node('div', { id: 'sis-blockers', className: 'sis-notice' });
    const orderTime = node('input', { id: 'sis-order-time', type: 'time', required: true, value: '21:10' });
    const automatic = node('input', { id: 'sis-auto-enabled', type: 'checkbox', disabled: true });
    const save = button('sis-save-settings', 'Цаг хадгалах', true); save.type = 'submit';
    const settings = node('form', { id: 'sis-settings-form', className: 'sis-settings-form' },
      node('label', { for: 'sis-order-time' }, 'Захиалга дамжуулах цаг · Улаанбаатар', orderTime),
      node('label', { className: 'sis-toggle' }, automatic, 'Автомат шинэчлэлт'),
      node('p', { className: 'sis-help', id: 'sis-auto-help', text: 'Унших шинэчлэлт цаг тутам. API холболт болон нэг захиалгын дамжуулалт баталгаажсаны дараа серверийн хуваарь идэвхжинэ.' }), save);
    automatic.setAttribute('aria-describedby', 'sis-auto-help');
    const fileInput = node('input', { id: 'sis-catalog-file', type: 'file', accept: '.xlsx', 'aria-describedby': 'sis-import-help' });
    const importedAt = node('p', { id: 'sis-file-date', className: 'sis-help', hidden: true });
    const previewStatus = node('p', { id: 'sis-preview-status', className: 'sis-help', role: 'status', text: 'SIS → Бараа → Бараа бүртгэл → Export *.xlsx файлаа сонгоно уу.' });
    const previewHost = node('div', { id: 'sis-import-preview' });
    const apply = button('sis-import-apply', 'Унших санд хадгалах', true); apply.disabled = true;
    const search = node('input', { id: 'sis-catalog-search', type: 'search', maxlength: 120, placeholder: 'SIS код эсвэл барааны нэр', 'aria-label': 'SIS бараа хайх' });
    const searchButton = button('sis-catalog-search-button', 'Хайх'); searchButton.type = 'submit';
    const searchForm = node('form', { id: 'sis-catalog-search-form', className: 'sis-actions' }, search, searchButton);
    const catalogHost = node('div', { id: 'sis-catalog-list', 'aria-live': 'polite' });
    const previous = button('sis-catalog-previous', 'Өмнөх'), next = button('sis-catalog-next', 'Дараах');
    const range = node('span', { id: 'sis-catalog-range', className: 'sis-help' });
    const errorsHost = node('div', { id: 'sis-errors' }), historyHost = node('div', { id: 'sis-history' });
    const preparationHost = node('div', { id: 'sis-preparation-list', 'aria-live': 'polite' });
    const prepareBatch = button('sis-prepare-batch', 'Бэлэн бүртгэлийг багцад хадгалах');
    root.replaceChildren(
      node('header', { className: 'sis-heading' }, node('div', {}, node('p', { className: 'eyebrow', text: 'SIS × MOMO ERP' }),
        node('h2', { text: 'SIS холболт' }), node('p', { className: 'sis-help', text: 'Барааны эх сурвалж: SIS. Бүх цаг Улаанбаатарын цагаар.' })), badge), notice,
      node('section', { className: 'sis-card' }, node('div', { className: 'sis-actions' }, refresh, sync), timings, metrics, blockers),
      node('section', { className: 'sis-card' }, node('h3', { text: 'Автомат ажиллагааны хуваарь' }), settings),
      node('section', { className: 'sis-card' }, node('h3', { text: '21:10 дамжуулалтын бэлтгэл' }),
        node('p', { className: 'sis-help', text: 'Баталгаажсан, SIS-д бэлэн тэмдэглэсэн захиалга болон дугаарыг серверийн cutoff-оор тусдаа багцад хадгална. Бодит илгээлт болон автомат синк унтраалттай.' }), preparationHost, prepareBatch),
      node('section', { className: 'sis-card' }, node('h3', { text: 'SIS барааны Excel файл унших' }),
        node('p', { id: 'sis-import-help', className: 'sis-help', text: '10 MB хүртэлх SIS экспорт. Файлыг эхлээд энэ браузерт шалгана. Баталгаатай кодоор ERP бараатай холбоно; шинэ барааг шалгах жагсаалтад хадгална. Энэ горимд ERP үнэ, нэр, өртөг болон агуулахын үлдэгдэл өөрчлөгдөхгүй.' }),
        node('label', { for: 'sis-catalog-file', className: 'sis-file-label' }, 'SIS-ийн .xlsx экспорт', fileInput), importedAt, previewStatus, previewHost, apply),
      node('section', { className: 'sis-card' }, node('h3', { text: 'SIS барааны унших сан' }),
        node('p', { className: 'sis-help', text: 'Экспортын үнэ, өртөг, үлдэгдэл. ERP-ийн нөөцлөсөн үлдэгдэлтэй нийлүүлж тооцоогүй. Зураг, баркод, идэвхтэй төлөв болон агуулах тус бүрийн үлдэгдэл энэ Excel экспортод байхгүй.' }), searchForm, catalogHost,
        node('div', { className: 'sis-pagination' }, previous, range, next)),
      node('section', { className: 'sis-card' }, node('h3', { text: 'Алдаатай бүртгэл' }), errorsHost),
      node('section', { className: 'sis-card' }, node('h3', { text: 'Холболтын түүх' }), historyHost));
    function controls() {
      const busy = pending || reading || !current();
      refresh.disabled = busy; save.disabled = busy || !status; fileInput.disabled = busy;
      orderTime.disabled = busy || !status;
      // The first release deliberately cannot enable an unverified provider.
      automatic.disabled = true; automatic.checked = status?.settings?.auto_enabled === true;
      sync.disabled = busy || status?.settings?.provider_configured !== true;
      apply.disabled = busy || !preview || preview.result.errors.some(error => error.row === 1) || !preview.rows.length;
      searchButton.disabled = busy; previous.disabled = busy || offset <= 0; next.disabled = busy || offset + pageSize >= total;
      prepareBatch.disabled = busy || !preparation;
      root.setAttribute('aria-busy', String(busy));
    }
    function table(headers, rows) {
      return node('div', { className: 'sis-table-wrap' }, node('table', {}, node('thead', {}, node('tr', {}, headers.map(text => node('th', { text })))),
        node('tbody', {}, rows.map(values => node('tr', {}, values.map(text => node('td', { text: text ?? '—' })))))));
    }
    function renderStatus() {
      const value = status, counts = value.counts ?? {};
      badge.textContent = labels[value.connection_status] ?? 'Холболт шалгах';
      timings.replaceChildren(...[
        ['Сүүлийн амжилттай шинэчлэлт', dateText(value.last_success_at)],
        ['Дараагийн унших шинэчлэлт', value.next_read_at ? dateText(value.next_read_at) : 'Автомат унших горим идэвхгүй'],
        ['Дараагийн захиалга дамжуулалт', value.next_orders_at ? dateText(value.next_orders_at) : 'Автомат дамжуулалт идэвхгүй']
      ].flatMap(([name, text]) => [node('dt', { text: name }), node('dd', { text })]));
      metrics.replaceChildren(...[
        ['Дамжуулсан дугаар', counts.leads_sent ?? 0], ['Дамжуулсан захиалга', counts.orders_sent ?? 0],
        ['Уншсан бараа', value.catalog_total ?? counts.catalog_imported ?? 0], ['ERP-тэй таарсан', counts.products_matched ?? 0],
        ['ERP бараа шинэчилсэн', counts.products_updated ?? 0]
      ].map(([label, value]) => node('div', { className: 'sis-metric' }, node('span', { text: label }), node('strong', { text: quantity(value) }))));
      blockers.replaceChildren(node('strong', { text: 'Одоогийн горим: SIS Excel экспорт унших' }),
        node('p', { text: 'Албан API-ийн холболтын гэрээ, серверийн түлхүүр болон нэг захиалгын туршилт баталгаажаагүй тул цаг тутмын таталт, 21:10 дамжуулалт идэвхгүй байна.' }));
      orderTime.value = /^\d{2}:\d{2}$/u.test(value.settings?.order_time ?? '') ? value.settings.order_time : '21:10';
      const errors = Array.isArray(value.errors) ? value.errors : [];
      errorsHost.replaceChildren();
      if (errors.length) {
        const downloadErrors = button('sis-errors-download', 'Алдааны жагсаалт татах · CSV');
        errorsHost.append(node('p', { className: 'sis-help', text: `Сүүлийн ${errors.length} алдаатай бүртгэл. Эхний ${Math.min(50, errors.length)} мөрийг харуулж байна.` }),
          table(['Excel мөр / SIS код', 'Алдааны код', 'Шалтгаан'], errors.slice(0, 50).map(row =>
            [row.source_row ?? row.product_code ?? '—', row.error_code ?? row.code ?? '—', rejectionMessage(row)])), downloadErrors);
        downloadErrors.addEventListener('click', () => {
          if (!current()) return;
          const safe = value => { const text = String(value ?? ''); return '"' + (/^[=+\-@\t\r]/u.test(text) ? "'" + text : text).replaceAll('"', '""') + '"'; };
          const rows = [['Excel мөр', 'SIS код', 'Алдааны код', 'Шалтгаан'], ...errors.map(row =>
            [row.source_row, row.product_code, row.error_code ?? row.code, rejectionMessage(row)])];
          const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(row => row.map(safe).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
          const anchor = node('a', { href: url, download: 'SIS-алдаатай-мөр.csv' });
          document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        }, { signal: controller.signal });
      } else errorsHost.append(node('p', { className: 'sis-help', text: 'Бүртгэгдсэн алдаа алга.' }));
      const history = Array.isArray(value.history) ? value.history : [];
      historyHost.replaceChildren(history.length ? table(['Огноо', 'Үйлдэл', 'Төлөв', 'Бараа'], history.slice(0, 30).map(row =>
        [dateText(row.created_at ?? row.started_at), labels[row.kind] ?? row.kind ?? row.action ?? 'SIS', labels[row.status] ?? row.status ?? '—', quantity(row.imported ?? row.counts?.imported ?? row.catalog_imported)])) : node('p', { className: 'sis-help', text: 'Холболтын түүх хараахан үүсээгүй байна.' }));
    }
    async function loadCatalog() {
      const token = ++catalogGeneration;
      catalogHost.textContent = 'SIS барааны санг уншиж байна…';
      try {
        const value = await rpc('sis_catalog_list', { limit: pageSize, offset, search: search.value.trim() });
        if (!current() || token !== catalogGeneration) return;
        if (!Array.isArray(value?.rows) || !Number.isInteger(value.total) || value.total < 0) throw new Error('Invalid catalog response');
        total = value.total;
        catalogHost.replaceChildren(value.rows.length ? table(['SIS код', 'Бараа', 'Ангилал', 'Үнэ', 'Өртөг', 'SIS үлдэгдэл', 'ERP холбоос', 'Экспортын огноо'], value.rows.map(row =>
          [row.code, row.name, row.category, money(row.sale_price), money(row.cost_price), quantity(row.total_stock),
            row.erp_product_id ? 'Кодоор таарсан' : labels[row.match_state] ?? 'Шинэ бараа · шалгах', dateText(row.captured_at)])) : node('p', { className: 'sis-help', text: 'Энэ хайлтад SIS бараа алга. Экспортын файлаа уншуулна уу.' }));
        range.textContent = total ? `${offset + 1}–${Math.min(offset + value.rows.length, total)} / ${total} бараа` : '0 бараа';
      } catch (error) { if (current() && token === catalogGeneration) { catalogHost.textContent = friendly(error); range.textContent = ''; } }
      finally { if (current() && token === catalogGeneration) controls(); }
    }
    async function loadPreparation() {
      try {
        const value = await rpc('sis_preparation_dashboard', {});
        if (!current()) return;
        if (value?.dispatch_enabled !== false || !Array.isArray(value.orders) || !Array.isArray(value.leads) || !Array.isArray(value.queue)) throw new Error('Invalid SIS preparation response');
        preparation = value;
        const rows = [...value.orders.map(row => [row.order_number ? 'ORD-' + row.order_number : row.id, 'Захиалга', row.customer_name, row.department, row.sales_channel, money(row.order_total), dateText(row.ready_at), row.queued ? 'Багцад хадгалсан' : row.eligible ? 'Энэ cutoff-д бэлэн' : 'Дараагийн cutoff']),
          ...value.leads.map(row => [row.id, 'Дугаар', row.customer_name, row.department, row.sales_channel, '—', dateText(row.ready_at), row.queued ? 'Багцад хадгалсан' : row.eligible ? 'Энэ cutoff-д бэлэн' : 'Дараагийн cutoff'])];
        preparationHost.replaceChildren(node('p', { className: 'sis-help', text: `Сүүлийн cutoff: ${dateText(value.cutoff_at)} · Дараагийн cutoff: ${dateText(value.next_cutoff_at)}. Бэлтгэсэн: ${value.counts?.prepared ?? 0} · Илгээсэн: ${value.counts?.sent ?? 0}.` }),
          rows.length ? table(['Бүртгэл', 'Төрөл', 'Харилцагч', 'Алба', 'Суваг', 'Нийт', 'Бэлэн болсон', 'Бэлтгэл'], rows) : node('p', { className: 'sis-help', text: 'SIS-д бэлэн тэмдэглэсэн захиалга, дугаар алга.' }),
          node('p', { className: 'sis-help', text: 'Хадгалсан багц: ' + value.queue.length + ' харагдаж байна. Эдгээр нь API холбогдоогүй тул илгээгдээгүй.' }),
          value.queue.length ? table(['Төрөл', 'ERP бүртгэл', 'Төлөв', 'Cutoff'], value.queue.map(row => [row.kind === 'order' ? 'Захиалга' : 'Дугаар', row.erp_id, row.state === 'blocked' ? 'Илгээгээгүй · API идэвхгүй' : row.state, dateText(row.cutoff_at)])) : null);
      } catch (error) { if (current()) { preparation = null; preparationHost.textContent = friendly(error); } }
    }
    async function reload() {
      if (pending || !current()) return;
      pending = true; controls();
      try {
        const value = await rpc('sis_connection_status');
        if (!value || value.version !== 1 || !value.settings || !value.counts) throw new Error('Invalid status response');
        status = value; loaded = true; renderStatus(); await loadCatalog(); await loadPreparation();
      } catch (error) { if (current()) { message(friendly(error), true); badge.textContent = 'Холболт шалгах'; } }
      finally { if (current()) { pending = false; controls(); } }
    }
    const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    const cellValue = cell => {
      const value = cell.value;
      // Cached formulas, hyperlinks and rich text are not reliable source data.
      if (value && typeof value === 'object') {
        if (value instanceof Date) return value.toISOString();
        throw new Error('Томьёо эсвэл холбоостой нүд байна. SIS-ээс татсан эх экспортыг ашиглана уу.');
      }
      return value ?? null;
    };
    function apiRow(row) {
      const mapped = { code: row.sku, name: row.name, sale_price: row.price, total_stock: row.stock };
      for (const [source, target] of [['barcode', 'barcode'], ['category', 'category'], ['section', 'department'], ['cost', 'cost_price'],
        ['discountPrice', 'discount_price'], ['productNumber', 'product_number'], ['sourceCreatedAt', 'source_created_at'],
        ['image', 'image_url'], ['active', 'active'], ['warehouseStocks', 'warehouse_stocks']]) {
        if (row[source] != null) mapped[target] = row[source];
      }
      return mapped;
    }
    function rejectedRows(errors) {
      const distinct = new Map();
      for (const error of errors) if (!distinct.has(error.row)) distinct.set(error.row, { row: error.row, code: error.code, message: error.message });
      return [...distinct.values()];
    }
    function renderPreview() {
      previewHost.replaceChildren();
      if (!preview) return;
      const result = preview.result;
      previewStatus.textContent = `${result.counts?.total ?? result.rows.length} мөр · ${result.rows.length} зөв мөр · ${result.errors.length} алдаа. ERP нэр, үнэ, өртөг, үлдэгдлийн өөрчлөлт: 0.`;
      if (result.errors.length) previewHost.append(node('div', { className: 'sis-error', role: 'alert' }, node('p', { text: `${result.counts.rejected} алдаатай мөр тусгаарлагдана. Эдгээр мөрийн дугаар, шалтгаан холболтын түүхэнд хадгалагдана.` }),
        node('ul', {}, result.errors.slice(0, 50).map(error => node('li', { text: `${error.row ?? '?'}-р мөр: ${error.message}` })))));
      if (result.rows.length) previewHost.append(node('p', { className: 'sis-help', text: `Эхний ${Math.min(20, result.rows.length)} мөр. Нийт ${result.rows.length} мөр шалгасан. Барааны дугаарыг баркод гэж таамаглахгүй.` }),
        table(['SIS код', 'Бараа', 'Үнэ', 'Өртөг', 'SIS үлдэгдэл'], result.rows.slice(0, 20).map(row => [row.sku, row.name, money(row.price), money(row.cost), quantity(row.stock)])));
      apply.textContent = `${result.rows.length} зөв мөрийг хадгалах${result.counts.rejected ? ' · ' + result.counts.rejected + ' мөр тусгаарлах' : ''}`;
      importedAt.textContent = 'Экспортын файл хадгалсан цаг: ' + dateText(preview.payload.captured_at) + '. Барааны эх системд шинэчлэгдсэн цаг экспортод байхгүй.';
      importedAt.hidden = false;
    }
    fileInput.addEventListener('change', async () => {
      if (!current() || pending || reading) return;
      const file = fileInput.files?.[0], token = ++generation;
      preview = null; importedAt.hidden = true; previewHost.replaceChildren(); controls();
      if (!file) return;
      if (!/\.xlsx$/iu.test(file.name) || !file.size || file.size > maxFile) { previewStatus.textContent = '10 MB-аас ихгүй .xlsx файл сонгоно уу.'; return; }
      reading = true; controls(); previewStatus.textContent = 'Экспортын файлыг шалгаж байна…';
      try {
        if (!global.MomoSISModel?.parseCatalogRows || !global.MomoReportExcelImport?.inspect || !global.crypto?.subtle) throw new Error('Импортын сан ачаалагдаагүй байна. Хуудсаа шинэчилнэ үү.');
        const bytes = await file.arrayBuffer(), workbook = await global.MomoReportExcelImport.inspect(bytes);
        if (!current() || token !== generation) return;
        const sheet = workbook.getWorksheet('Барааны хямдрал') ?? (workbook.worksheets.length === 1 ? workbook.worksheets[0] : null);
        if (!sheet) throw new Error('SIS-ийн «Барааны хямдрал» хүснэгттэй экспортыг сонгоно уу.');
        if (sheet.rowCount > 12000 || sheet.columnCount > 100) throw new Error('Экспорт хэт олон мөр, баганатай байна. Хэрэгтэй хүснэгтээ тусдаа файл болгоно уу.');
        const rows = [];
        for (let r = 1; r <= sheet.rowCount; r++) rows.push(Array.from({ length: sheet.columnCount }, (_, c) => cellValue(sheet.getCell(r, c + 1))));
        const result = global.MomoSISModel.parseCatalogRows(rows), sourceHash = hex(await global.crypto.subtle.digest('SHA-256', bytes));
        if (!current() || token !== generation) return;
        const captured = new Date(file.lastModified);
        if (Number.isNaN(captured.getTime()) || captured.getTime() > Date.now() + 60000) throw new Error('Файлын огноо буруу байна. SIS-ээс экспортыг дахин татна уу.');
        preview = { result, rows: result.rows.map(apiRow), payload: { source_file_name: file.name, source_sha256: sourceHash,
          captured_at: captured.toISOString(), rows: result.rows.map(apiRow), source_total: result.counts.total,
          rejected_rows: rejectedRows(result.errors) } };
        renderPreview();
      } catch (error) { if (current() && token === generation) previewStatus.textContent = error.message || 'Файлыг уншиж чадсангүй.'; }
      finally { if (current() && token === generation) { reading = false; controls(); } }
    }, { signal: controller.signal });
    prepareBatch.addEventListener('click', async () => {
      if (pending || reading || !current() || !preparation) return;
      pending = true; controls();
      prepareRequest ??= { request_id: crypto.randomUUID(), expected_cutoff_at: preparation.cutoff_at };
      try {
        const result = await rpc('sis_prepare_batch', prepareRequest);
        if (result?.dispatch_enabled !== false || !Number.isInteger(result.prepared)) throw new Error('Invalid preparation receipt');
        prepareRequest = null; message(`${result.prepared} бүртгэлийг бэлтгэлийн багцад хадгаллаа. SIS рүү илгээгээгүй.`);
        await loadPreparation();
      } catch (error) { if (error?.code) prepareRequest = null; if (current()) message(friendly(error) + ' Ижил багцыг дахин шалгахад давхар бүртгэл үүсэхгүй.', true); }
      finally { if (current()) { pending = false; controls(); } }
    }, { signal: controller.signal });
    apply.addEventListener('click', async () => {
      if (pending || reading || !preview || preview.result.errors.some(error => error.row === 1) || !preview.rows.length || !current()) return;
      const selected = preview; pending = true; controls();
      try {
        const value = await rpc('sis_import_catalog', selected.payload);
        if (!Number.isInteger(value?.imported) || value.imported < 0 || value.updated !== 0) throw new Error('Invalid import response');
        if (!current() || preview !== selected) return;
        message(`${value.imported} SIS бараа унших санд хадгалагдлаа. ${value.matched} ERP бараатай таарсан, ${value.staged} шалгах.${selected.result.counts.rejected ? ' ' + selected.result.counts.rejected + ' алдаатай мөр тусгаарлагдсан.' : ''} ERP үнэ, үлдэгдэл өөрчлөгдөөгүй.${value.replayed ? ' Өмнөх импортыг баталгаажууллаа.' : ''}`);
        preview = null; fileInput.value = ''; previewHost.replaceChildren(); importedAt.hidden = true;
        previewStatus.textContent = 'Импорт хадгалагдсан. Шинэ файл сонгож болно.'; offset = 0;
      } catch (error) {
        if (current()) { message(friendly(error) + ' Ижил файлаар дахин шалгахад өмнөх импорт давхардахгүй.', true); apply.textContent = 'Ижил импортыг дахин шалгах'; }
      } finally { if (current()) { pending = false; controls(); } }
      if (current() && !preview) { apply.textContent = 'Унших санд хадгалах'; await reload(); }
    }, { signal: controller.signal });
    settings.addEventListener('submit', async event => {
      event.preventDefault(); if (pending || reading || !status || !current()) return;
      pending = true; controls();
      try { await rpc('sis_save_settings', { order_time: orderTime.value, auto_enabled: false }); message('Хуваарийн цаг хадгалагдлаа. Автомат синк идэвхгүй хэвээр.'); }
      catch (error) { if (current()) message(friendly(error), true); }
      finally { if (current()) { pending = false; controls(); } }
      if (current()) await reload();
    }, { signal: controller.signal });
    refresh.addEventListener('click', reload, { signal: controller.signal });
    sync.addEventListener('click', async () => {
      if (pending || reading || !current() || status?.settings?.provider_configured !== true) return;
      pending = true; controls();
      try { const value = await rpc('sis_request_sync', { kind: 'read' }); message(value?.status === 'blocked' ? 'SIS-ийн албан API холболтын тохиргоо шаардлагатай. Автомат шинэчлэлт эхлээгүй.' : 'Унших шинэчлэлтийн хүсэлт бүртгэгдлээ. Үр дүнг холболтын түүхээс шалгана.', value?.status === 'blocked'); }
      catch (error) { if (current()) message(friendly(error), true); }
      finally { if (current()) { pending = false; controls(); } }
    }, { signal: controller.signal });
    searchForm.addEventListener('submit', event => { event.preventDefault(); if (!current() || pending || reading) return; offset = 0; loadCatalog(); }, { signal: controller.signal });
    previous.addEventListener('click', () => { if (!current() || pending || reading || offset <= 0) return; offset = Math.max(0, offset - pageSize); loadCatalog(); }, { signal: controller.signal });
    next.addEventListener('click', () => { if (!current() || pending || reading || offset + pageSize >= total) return; offset += pageSize; loadCatalog(); }, { signal: controller.signal });
    const observer = new MutationObserver(() => { if (!current()) destroy(); });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    function destroy() { if (disposed) return; disposed = true; generation++; catalogGeneration++; controller.abort(); observer.disconnect(); preview = null; status = null; root.replaceChildren(); if (active?.auth === context) active = null; }
    active = { auth: context, identity: actor, destroy, ensureLoaded: () => { if (!loaded && !pending) reload(); } };
    controls(); reload();
  }
  global.MomoSISUI = Object.freeze({ setAccess, open });
  global.addEventListener('pagehide', () => { access = null; active?.destroy(); });
  global.addEventListener('focus', () => { if (active && (!permitted(active.auth) || global.nexerpAuth !== active.auth || identity(active.auth) !== active.identity)) { access = null; active.destroy(); } });
})(window);
