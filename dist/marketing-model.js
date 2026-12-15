/* Marketing metadata never changes product identity, prices or inventory. */
(function (global) {
  'use strict';
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const dateFields = Object.freeze(['voice_date', 'video_date', 'boost_date', 'repost_date', 'due_date']);
  const enums = Object.freeze({ change_type: ['', 'video', 'voice', 'repost', 'new'], work_status: ['planned', 'in_progress', 'review', 'done'], product_status: ['active', 'seasonal', 'archived'], boost_status: ['none', 'active', 'paused'] });
  const metadataFields = Object.freeze(['change_type', 'work_status', 'product_status', 'description', 'page_names', ...dateFields, 'boost_status']);
  const fields = new Set(['product_id', 'assignee_id', 'version', ...metadataFields]);
  const fail = message => { throw new Error(message); };
  const uuid = value => typeof value === 'string' && uuidPattern.test(value) ? value.toLowerCase() : fail('Барааны дугаар буруу байна.');
  function calendarDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.slice(0, 4) === '0000') return false;
    try { return new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value; } catch { return false; }
  }
  function defaults(productId, assigneeId) {
    return { product_id: uuid(productId), assignee_id: uuid(assigneeId), version: 0, change_type: '', work_status: 'planned', product_status: 'active', description: '', page_names: [], voice_date: null, video_date: null, boost_date: null, repost_date: null, due_date: null, boost_status: 'none' };
  }
  function validate(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Контентын мэдээллийн бүтэц буруу байна.');
    for (const key of Object.keys(raw)) if (!fields.has(key)) fail('Контентын мэдээлэлд зөвшөөрөөгүй талбар байна.');
    for (const key of fields) if (!Object.prototype.hasOwnProperty.call(raw, key)) fail('Контентын мэдээлэл дутуу байна.');
    const checked = { product_id: uuid(raw.product_id), assignee_id: uuid(raw.assignee_id), version: raw.version };
    if (!Number.isSafeInteger(raw.version) || raw.version < 0) fail('Бүртгэлийн хувилбар буруу байна. Мэдээллээ шинэчилнэ үү.');
    for (const [key, values] of Object.entries(enums)) {
      if (!values.includes(raw[key])) fail('Контентын төлөвийн сонголт буруу байна.');
      checked[key] = raw[key];
    }
    if (typeof raw.description !== 'string' || raw.description.length > 12000) fail('Тайлбарыг 12,000 тэмдэгтэд багтаана уу.');
    checked.description = raw.description.trim();
    if (!Array.isArray(raw.page_names) || raw.page_names.length > 20) fail('20 хүртэл Page сонгоно уу.');
    checked.page_names = raw.page_names.map(value => {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f\u007f]/u.test(value)) fail('Page нэрийг хяналтын тэмдэгтгүй, 1–100 тэмдэгтэд багтаана уу.');
      return value.trim();
    });
    if (new Set(checked.page_names).size !== checked.page_names.length) fail('Page нэр давхардсан байна.');
    for (const key of dateFields) {
      if (raw[key] !== null && !calendarDate(raw[key])) fail('Огноог зөв сонгоно уу.');
      checked[key] = raw[key];
    }
    return checked;
  }
  function today(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const part = kind => parts.find(value => value.type === kind)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  const day = value => new Date(value + 'T00:00:00.000Z');
  const key = value => value.toISOString().slice(0, 10);
  function range(mode, chosen = today(), from, to) {
    if (mode === 'range') {
      if (!calendarDate(from) || !calendarDate(to)) fail('Эхлэх, дуусах өдрөө сонгоно уу.');
      return from <= to ? { from, to } : { from: to, to: from };
    }
    if (!calendarDate(chosen)) fail('Огноо сонгоно уу.');
    if (mode === 'day') return { from: chosen, to: chosen };
    const start = day(chosen), end = day(chosen);
    if (mode === 'week') {
      start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
      end.setTime(start.getTime()); end.setUTCDate(end.getUTCDate() + 6);
    } else if (mode === 'month') {
      start.setUTCDate(1); end.setUTCMonth(end.getUTCMonth() + 1, 0);
    } else fail('Тайлангийн хугацааны сонголт буруу байна.');
    return { from: key(start), to: key(end) };
  }
  function summary(rows, period) {
    if (!Array.isArray(rows) || !calendarDate(period?.from) || !calendarDate(period?.to) || period.from > period.to) fail('Тайлангийн хугацаа буруу байна.');
    const current = today(), counts = { total: rows.length, pending: 0, overdue: 0, video: 0, voice: 0, boost: 0, repost: 0 };
    for (const row of rows) {
      if (row.work_status !== 'done' && (row.change_type || row.due_date !== null && row.due_date !== undefined)) {
        counts.pending++;
        if (calendarDate(row.due_date) && row.due_date < current) counts.overdue++;
      }
      for (const kind of ['video', 'voice', 'boost', 'repost']) if (calendarDate(row[kind + '_date']) && row[kind + '_date'] >= period.from && row[kind + '_date'] <= period.to) counts[kind]++;
    }
    return counts;
  }
  function age(row, reference = today()) {
    if (!calendarDate(reference)) fail('Лавлах огноо буруу байна.');
    const latest = [row?.video_date, row?.repost_date].filter(calendarDate).sort().at(-1);
    return latest ? Math.max(0, Math.floor((day(reference).getTime() - day(latest).getTime()) / 86400000)) : null;
  }
  function csvCell(value) {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\s]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }
  global.MomoMarketingModel = Object.freeze({ defaults, validate, today, range, summary, age, csvCell, calendarDate, metadataFields });
})(window);
