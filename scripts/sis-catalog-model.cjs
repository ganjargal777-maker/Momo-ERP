/* SIS workbook validation and identity planning. This module performs no writes. */
(function (global, factory) {
  'use strict';
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  if (global) { global.MomoSISModel = model; global.SisModel = model; }
})(typeof window === 'object' ? window : typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const MAX_CATALOG_ROWS = 5000;
  const MAX_MONEY_CENTS = 99999999999999n;
  // Captured from SIS's downloaded catalog export on 2026-12-15. Unknown
  // columns do not silently acquire another meaning. The product number has
  // not been verified as a barcode and is kept separate by default.
  const CATALOG_HEADERS = Object.freeze({
    '#': 'ordinal', 'Барааны нэр': 'name', 'Дотоод код': 'sku',
    'Ангилал': 'category', 'Тасаг': 'section', 'Үлд': 'stock', 'Үнэ': 'price',
    'Хямдрал үнэ': 'discountPrice', 'Бүтээгдэхүүний дугаар': 'productNumber',
    'Үүсэгсэн огноо': 'createdAt', 'өртөг үнэ': 'cost',
  });
  const REQUIRED_HEADERS = Object.freeze(['Барааны нэр', 'Дотоод код', 'Үлд', 'Үнэ']);
  const ORDER_TEMPLATE_HEADERS = Object.freeze(['№', 'Барааны код', 'Тоо ширхэг', 'Утас 1', 'Утас 2', 'Хот', 'Дүүрэг', 'Хороо', 'Хаяг', 'Тайлбар', 'Захиалгын дугаар', 'Хүргэлт үнэ']);
  const text = value => typeof value === 'string' ? value.normalize('NFC').trim() : null;
  const blank = value => value === null || value === undefined || typeof value === 'string' && !value.trim();
  const error = (row, code, message) => ({ row, code, message });
  function identifier(value) {
    if (blank(value)) return null;
    // A numeric XLSX cell cannot prove that leading zeros or precision were
    // preserved. Do not stringify it and accidentally match a different item.
    if (typeof value !== 'string') return null;
    const result = text(value);
    return result && result.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(result) ? result : null;
  }
  function number(value) {
    if (blank(value)) return null;
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/u.test(value.trim()))) return null;
    const result = Number(value);
    return Number.isFinite(result) && result >= 0 && result <= Number.MAX_SAFE_INTEGER ? result : null;
  }
  function money(value) {
    if (blank(value) || typeof value !== 'string' && typeof value !== 'number') return null;
    // Check decimal digits before conversion. Multiplying floating point money
    // by 100 and using a tolerance can accept hidden fractions of a cent.
    const decimal = typeof value === 'string' ? value.trim() : String(value);
    const match = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(decimal);
    if (!match || match[1].replace(/^0+/u, '').length > 12) return null;
    const cents = BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
    return cents <= MAX_MONEY_CENTS ? Number(cents) / 100 : null;
  }
  function parseCatalogRows(input, options = {}) {
    const result = { rows: [], errors: [], headers: [], counts: { total: 0, accepted: 0, rejected: 0 } };
    if (!Array.isArray(input) || !Array.isArray(input[0])) {
      result.errors.push(error(1, 'missing_header', 'SIS барааны экспортын гарчиг олдсонгүй.'));
      return result;
    }
    result.headers = input[0].map(value => text(value) || '');
    const indices = Object.create(null);
    result.headers.forEach((header, index) => {
      if (!header || !Object.hasOwn(CATALOG_HEADERS, header)) result.errors.push(error(1, 'unknown_header', 'SIS барааны экспортын баганын нэр баталгаатай таарахгүй байна.'));
      else if (indices[CATALOG_HEADERS[header]] !== undefined) result.errors.push(error(1, 'duplicate_header', 'Экспортын баганын нэр давхардсан байна.'));
      else indices[CATALOG_HEADERS[header]] = index;
    });
    for (const header of REQUIRED_HEADERS) if (indices[CATALOG_HEADERS[header]] === undefined) result.errors.push(error(1, 'required_header', 'Барааны нэр, дотоод код, үлдэгдэл, үнийн баганууд шаардлагатай.'));
    const data = input.slice(1).map((cells, index) => ({ cells, row: index + 2 })).filter(item => !Array.isArray(item.cells) || item.cells.some(value => !blank(value)));
    result.counts.total = data.length;
    if (data.length > MAX_CATALOG_ROWS) result.errors.push(error(1, 'row_limit', 'Нэг удаад 5,000 хүртэл бараа шалгана.'));
    if (result.errors.length) { result.counts.rejected = data.length; return result; }
    const candidates = [];
    for (const item of data) {
      const { cells, row } = item;
      if (!Array.isArray(cells) || cells.length > result.headers.length && cells.slice(result.headers.length).some(value => !blank(value))) {
        result.errors.push(error(row, 'row_shape', 'Мөрийн баганын бүтэц экспортын гарчигтай таарахгүй байна.'));
        continue;
      }
      const get = field => indices[field] === undefined ? null : cells[indices[field]];
      const rowErrors = [];
      const sku = identifier(get('sku'));
      if (!sku) rowErrors.push(error(row, 'invalid_sku', 'Дотоод код хоосон эсвэл текст хэлбэрээр баталгаажаагүй байна.'));
      const name = text(get('name'));
      if (!name || name.length > 300 || /[\u0000-\u001f\u007f]/u.test(name)) rowErrors.push(error(row, 'invalid_name', 'Барааны нэр хоосон эсвэл буруу байна.'));
      const productNumber = identifier(get('productNumber'));
      if (!blank(get('productNumber')) && !productNumber) rowErrors.push(error(row, 'invalid_product_number', 'Бүтээгдэхүүний дугаар текст хэлбэрээр баталгаажаагүй байна.'));
      const metadata = {};
      for (const field of ['category', 'section']) {
        metadata[field] = text(get(field)) || null;
        if (!blank(get(field)) && (!metadata[field] || metadata[field].length > 500 || /[\u0000-\u001f\u007f]/u.test(metadata[field]))) {
          rowErrors.push(error(row, 'invalid_' + field, 'Ангилал, тасгийн нэр 500 хүртэл тэмдэгттэй зөв текст байна.'));
        }
      }
      const values = {};
      for (const field of ['stock', 'price', 'cost', 'discountPrice']) {
        values[field] = field === 'stock' ? number(get(field)) : money(get(field));
        if (field === 'price' && values[field] === null || !blank(get(field)) && values[field] === null || field === 'stock' && values[field] !== null && (!Number.isSafeInteger(values[field]) || values[field] > 999999999999.99)) {
          rowErrors.push(error(row, 'invalid_' + field, 'Үнэ, өртөг, хямдрал, үлдэгдлийн тоон утга буруу эсвэл шаардлагатай үнэ дутуу байна.'));
        }
      }
      // No default zero, active flag, image or warehouse allocation is invented
      // for fields this official workbook does not contain.
      const normalized = { rowNumber: row, sku, name, productNumber,
        barcode: options.productNumberIsBarcode === true ? productNumber : null,
        category: metadata.category, section: metadata.section,
        stock: values.stock, price: values.price, discountPrice: values.discountPrice, cost: values.cost,
        image: null, active: null, warehouseStocks: null };
      result.errors.push(...rowErrors);
      // Include invalid candidates in collision checks, so a bad price on one
      // duplicate does not silently approve another row for the same SKU.
      candidates.push({ row: normalized, invalid: rowErrors.length > 0 });
    }
    for (const field of ['sku', 'barcode']) {
      const grouped = new Map();
      for (const candidate of candidates) {
        const value = candidate.row[field];
        if (!value) continue;
        if (!grouped.has(value)) grouped.set(value, []);
        grouped.get(value).push(candidate);
      }
      for (const group of grouped.values()) if (group.length > 1) for (const candidate of group) {
        candidate.invalid = true;
        result.errors.push(error(candidate.row.rowNumber, 'duplicate_' + field, 'Ижил код эсвэл баркодтой бүх мөрийг тусгаарлалаа.'));
      }
    }
    result.rows = candidates.filter(candidate => !candidate.invalid).map(candidate => candidate.row);
    result.counts.accepted = result.rows.length;
    result.counts.rejected = result.counts.total - result.rows.length;
    return result;
  }

  function planCatalogMatches(catalog, products) {
    if (!Array.isArray(catalog) || !Array.isArray(products)) throw new TypeError('Catalog and ERP products must be arrays.');
    const result = { matches: [], unmatched: [], errors: [] };
    const indexes = { sku: new Map(), barcode: new Map() };
    for (const product of products) {
      if (!product || typeof product.id !== 'string' || !product.id) continue;
      for (const field of ['sku', 'barcode']) {
        const value = identifier(product[field]);
        if (!value) continue;
        if (!indexes[field].has(value)) indexes[field].set(value, []);
        indexes[field].get(value).push(product.id);
      }
    }
    const matches = [];
    for (const row of catalog) {
      const rowNumber = row?.rowNumber ?? null;
      const sku = identifier(row?.sku), barcode = identifier(row?.barcode);
      if (!sku) { result.errors.push(error(rowNumber, 'invalid_sku', 'Баталгаатай дотоод код шаардлагатай.')); continue; }
      if (!blank(row?.barcode) && !barcode) { result.errors.push(error(rowNumber, 'invalid_barcode', 'Баркод текст хэлбэрээр баталгаажаагүй байна.')); continue; }
      const candidates = [], matchedBy = [];
      let ambiguous = false;
      for (const field of ['sku', 'barcode']) {
        const value = field === 'sku' ? sku : barcode;
        const found = value ? indexes[field].get(value) || [] : [];
        if (found.length > 1) ambiguous = true;
        if (found.length) { candidates.push(...found); matchedBy.push(field); }
      }
      const ids = [...new Set(candidates)];
      if (ambiguous || ids.length > 1) result.errors.push(error(rowNumber, 'ambiguous_match', 'ERP дэх код, баркодын холбоос давхардсан эсвэл хоорондоо зөрсөн байна.'));
      else if (!ids.length) result.unmatched.push({ row: rowNumber, code: 'unmatched_product', message: 'ERP бараатай баталгаатай таараагүй. Автоматаар шинэ бараа үүсгэхгүй.' });
      else {
        const product = products.find(item => item.id === ids[0]);
        // A matching barcode cannot silently rename an established different
        // ERP SKU; a matching SKU cannot overwrite another nonempty barcode.
        if (identifier(product.sku) && identifier(product.sku) !== sku || barcode && identifier(product.barcode) && identifier(product.barcode) !== barcode) {
          result.errors.push(error(rowNumber, 'identity_conflict', 'Таарсан ERP барааны код эсвэл баркод зөрсөн байна.'));
        } else matches.push({ row: rowNumber, productId: ids[0], matchedBy, catalog: row });
      }
    }
    const byProduct = new Map();
    for (const match of matches) {
      if (!byProduct.has(match.productId)) byProduct.set(match.productId, []);
      byProduct.get(match.productId).push(match);
    }
    for (const group of byProduct.values()) {
      if (group.length === 1) result.matches.push(group[0]);
      else for (const match of group) result.errors.push(error(match.row, 'duplicate_target', 'Нэг ERP бараанд олон SIS мөр таарч байна.'));
    }
    return result;
  }

  // Codes below were observed in SIS's order tab DOM. They are UI identifiers,
  // not a claim about an official API enum or external provider contract.
  const DELIVERY_STATUSES = Object.freeze({
    'Шинэ': Object.freeze({ sisUiCode: 'NEW', status: 'new' }),
    'Хойшилсон': Object.freeze({ sisUiCode: 'POSTPONED', status: 'postponed' }),
    'Хүлээгдэж байна': Object.freeze({ sisUiCode: 'PENDING', status: 'pending' }),
    'Шалгах': Object.freeze({ sisUiCode: 'CHECK', status: 'needs_review' }),
    'Хүргэгдсэн': Object.freeze({ sisUiCode: 'COMPLETED', status: 'delivered' }),
    'Цуцлагдсан': Object.freeze({ sisUiCode: 'CANCELED', status: 'canceled' }),
  });
  function mapDeliveryStatus(label) {
    const key = text(label), status = Object.hasOwn(DELIVERY_STATUSES, key) ? DELIVERY_STATUSES[key] : null;
    return status ? { ...status, quarantined: false } : { sisUiCode: null, status: null, quarantined: true };
  }

  const zoneFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  function instant(value) {
    if (value === null || typeof value === 'boolean') throw new TypeError('Invalid timestamp.');
    if (typeof value === 'string' && !/(?:Z|[+-]\d\d:\d\d)$/u.test(value)) throw new TypeError('Timestamp must include a timezone.');
    const date = value === undefined ? new Date() : new Date(value);
    if (!Number.isFinite(date.getTime())) throw new TypeError('Invalid timestamp.');
    return date;
  }
  function zonedParts(date) {
    const parts = {};
    for (const part of zoneFormatter.formatToParts(date)) if (part.type !== 'literal') parts[part.type] = Number(part.value);
    return parts;
  }
  function localInstant(year, month, day, hour, minute) {
    const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
    const parts = zonedParts(new Date(wall));
    const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - wall;
    return new Date(wall - offset);
  }
  function orderSchedule(now, options = {}) {
    const date = instant(now), time = options.orderTime ?? '21:10';
    if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time)) throw new TypeError('Order time must be HH:mm.');
    const [hour, minute] = time.split(':').map(Number), parts = zonedParts(date);
    return { date, parts, hour, minute, today: localInstant(parts.year, parts.month, parts.day, hour, minute) };
  }
  function scheduleCutoff(now, options = {}) {
    const schedule = orderSchedule(now, options), { date, parts, hour, minute, today } = schedule;
    return (today <= date ? today : localInstant(parts.year, parts.month, parts.day - 1, hour, minute)).toISOString();
  }
  function nextOrderRun(now, options = {}) {
    const schedule = orderSchedule(now, options), { date, parts, hour, minute, today } = schedule;
    return (today > date ? today : localInstant(parts.year, parts.month, parts.day + 1, hour, minute)).toISOString();
  }
  function nextHourly(now) {
    const date = instant(now), parts = zonedParts(date);
    return localInstant(parts.year, parts.month, parts.day, parts.hour + 1, 0).toISOString();
  }
  return Object.freeze({ MAX_CATALOG_ROWS, CATALOG_HEADERS, REQUIRED_HEADERS, ORDER_TEMPLATE_HEADERS,
    DELIVERY_STATUSES, identifier, number, money, parseCatalogRows, planCatalogMatches, mapDeliveryStatus, scheduleCutoff, nextOrderRun, nextHourly });
});
