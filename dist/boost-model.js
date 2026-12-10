/* Boost metrics are observations: missing and failed requests never become 0. */
(function (global) {
  'use strict';
  const number = value => {
    if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null;
    const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const safeUrl = value => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || !/^(?:www\.|m\.)?facebook\.com$/iu.test(url.hostname) || [...url.searchParams.keys()].some(key => /token|secret|credential|authorization/iu.test(key))) return null;
      url.hash = ''; return url.href;
    }
    catch { return null; }
  };
  function normalizeAd(raw, context = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !/^[1-9]\d{0,31}$/u.test(raw.id)) throw new Error('Зарын мэдээллийн бүтэц буруу байна.');
    const spend = number(raw.spend), parsedConversations = number(raw.conversations);
    const conversations = Number.isSafeInteger(parsedConversations) ? parsedConversations : null;
    const metricsState = raw.metricsState === 'error' ? 'error' : raw.metricsState === 'missing' || spend === null || conversations === null ? 'missing' : raw.metricsState === 'ok' ? 'ok' : 'missing';
    const durationDays = number(raw.durationDays);
    return {
      id: raw.id, name: String(raw.name ?? '').slice(0, 500) || 'Нэргүй зар',
      pageId: context.pageId ?? raw.pageId, externalPageId: context.externalPageId ?? raw.externalPageId,
      pageName: String(context.pageName ?? raw.pageName ?? 'Page нэр тодорхойгүй').slice(0, 500),
      adAccountId: context.adAccountId ?? raw.adAccountId, currency: context.currency ?? raw.currency ?? null,
      period: context.period ?? raw.period ?? null, metaStatus: String(raw.metaStatus ?? 'UNKNOWN').slice(0, 80),
      spend, conversations, metricsState,
      metricsError: metricsState === 'error' ? 'Meta API-аас үзүүлэлт уншиж чадсангүй.' : null,
      costPerConversation: metricsState === 'ok' && spend !== null && conversations > 0 ? spend / conversations : null,
      originalPost: { id: typeof raw.originalPost?.id === 'string' ? raw.originalPost.id.slice(0, 100) : null,
        text: typeof raw.originalPost?.text === 'string' ? raw.originalPost.text.slice(0, 12000) : null,
        url: safeUrl(raw.originalPost?.url) },
      budget: number(raw.budget), budgetBasis: ['daily', 'lifetime'].includes(raw.budgetBasis) ? raw.budgetBasis : null,
      budgetCurrency: /^[A-Z]{3}$/u.test(raw.budgetCurrency ?? '') ? raw.budgetCurrency : context.currency ?? raw.currency ?? null,
      durationDays: Number.isSafeInteger(durationDays) && durationDays > 0 ? durationDays : null,
    };
  }
  function assess(ad, { minSpend, maxCost } = {}) {
    const minimum = number(minSpend), maximum = number(maxCost);
    if (ad.metricsState === 'error') return { poor: false, state: 'error', reasons: ['Meta API алдаа: үр дүнг дүгнэх боломжгүй.'] };
    const spend = number(ad.spend), conversations = number(ad.conversations);
    if (ad.metricsState !== 'ok' || spend === null || !Number.isSafeInteger(conversations)) return { poor: false, state: 'missing', reasons: ['Өгөгдөл дутуу: үр дүнг дүгнэх боломжгүй.'] };
    if (minimum === null || minimum <= 0 || conversations > 0 && (maximum === null || maximum <= 0)) return { poor: false, state: 'insufficient', reasons: ['Шүүлтийн босго тохируулаагүй.'] };
    if (spend < minimum) return { poor: false, state: 'insufficient', reasons: ['Зарцуулалт сонгосон босгод хүрээгүй.'] };
    const reasons = conversations === 0 ? ['Зарцуулалт босгод хүрсэн боловч мессежийн яриа 0 байна.'] : spend / conversations > maximum ? ['Нэг ярианы өртөг сонгосон босгоос өндөр байна.'] : [];
    return { poor: reasons.length > 0, state: reasons.length ? 'poor' : 'healthy', reasons };
  }
  function validateDraft(value) {
    const offer = typeof value?.offer === 'string' ? value.offer.trim() : '';
    if (!offer || offer.length > 4000) throw new Error('Саналыг 1–4000 тэмдэгтэд багтаана уу.');
    const budget = number(value?.budget), durationDays = number(value?.durationDays);
    if (budget === null || budget <= 0 || budget > 1e8) throw new Error('Төсөв 0-ээс их, 100,000,000-аас хэтрэхгүй байна.');
    if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 90) throw new Error('Хугацааг 1–90 бүтэн хоногоор оруулна уу.');
    return { offer, budget, durationDays };
  }
  global.MomoBoostModel = Object.freeze({ number, normalizeAd, assess, validateDraft });
})(window);
