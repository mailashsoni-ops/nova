/**
 * KOVA WooCommerce Headless Proxy — Cloudflare Worker
 *
 * Portable zero-dependency serverless proxy that keeps WooCommerce REST API v3
 * credentials (`WC_CONSUMER_KEY` / `WC_CONSUMER_SECRET`) strictly server-side.
 * Can be ported directly to a Supabase Edge Function, Vercel Function, or Node server.
 *
 * Required secrets (set via `wrangler secret put`, NEVER commit values):
 *   - WC_STORE_URL          e.g. https://shop.example.com
 *   - WC_CONSUMER_KEY       e.g. ck_... (dedicated Read/Write WooCommerce API user)
 *   - WC_CONSUMER_SECRET    e.g. cs_...
 *
 * Recommended vars / bindings (see wrangler.toml.example):
 *   - ALLOWED_ORIGINS       Comma-separated exact origins (never "*" in production)
 *   - USD_TO_INR            Optional numeric FX rate (e.g. 84)
 *   - FREE_SHIPPING_THRESHOLD_USD  Optional numeric threshold (default 150)
 *   - FLAT_SHIPPING_USD     Optional numeric flat shipping fee (default 12)
 *   - ANNOUNCEMENT          Optional storefront announcement string
 *   - SALE_ENDS_AT          Optional ISO timestamp for flash sale countdown
 *   - TURNSTILE_SECRET_KEY  Optional secret; if set, POST /orders requires valid Turnstile token
 *   - ORDER_IDEMPOTENCY_KV  Optional Cloudflare KV namespace for strict order idempotency
 *   - NEWSLETTER_WEBHOOK_URL / RESTOCK_WEBHOOK_URL  Optional HTTPS webhook endpoints
 *
 * Production hardening checklist:
 *   1. Attach Cloudflare Rate Limiting rules to POST /orders and POST /orders/lookup.
 *   2. Enable TURNSTILE_SECRET_KEY (or hCaptcha verification) for checkout abuse protection.
 *   3. Bind ORDER_IDEMPOTENCY_KV so duplicate checkout retries never create duplicate WC orders.
 *   4. For catalogs > 100 products or many variable products, cache /products in KV to stay
 *      within Cloudflare Workers' per-request subrequest limit.
 */

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_DISTINCT_PRODUCTS = 50;
const MAX_QTY_PER_PRODUCT = 100;
const WC_TIMEOUT_MS = 10000;
const DEFAULT_USD_TO_INR = 1;
const DEFAULT_FREE_SHIPPING_THRESHOLD_USD = 100;
const DEFAULT_FLAT_SHIPPING_USD = 12;

function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Number(`${Math.round(Number(`${num}e2`))}e-2`);
}

function safeNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
}

function isValidHttpsUrl(rawUrl, { allowLocalHttp = false } = {}) {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!clean || /REPLACE_ME|YOUR[-_]/i.test(clean)) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
    return allowLocalHttp && parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function sanitizeRedirectUrl(rawUrl, storeUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean || !storeUrl) return null;
  try {
    const parsed = new URL(clean);
    const allowed = new URL(storeUrl);
    if (parsed.protocol !== 'https:' || parsed.host.toLowerCase() !== allowed.host.toLowerCase()) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseAllowedOrigins(env) {
  return String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s && s !== '*');
}

function buildCorsHeaders(origin, allowedOrigins) {
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '600',
  };
  if (origin && allowedOrigins.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return { ok: false, status: 413, error: 'Request payload too large.' };
  }
  if (!raw.trim()) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'JSON object payload required.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload.' };
  }
}

function getWcConfig(env) {
  const storeUrl = String(env?.WC_STORE_URL || '').trim().replace(/\/+$/, '');
  const consumerKey = String(env?.WC_CONSUMER_KEY || '').trim();
  const consumerSecret = String(env?.WC_CONSUMER_SECRET || '').trim();
  if (
    !isValidHttpsUrl(storeUrl, { allowLocalHttp: true }) ||
    !consumerKey ||
    !consumerSecret ||
    /REPLACE_ME|YOUR[-_]/i.test(`${consumerKey} ${consumerSecret}`)
  ) {
    return null;
  }
  return {
    storeUrl,
    authHeader: `Basic ${btoa(`${consumerKey}:${consumerSecret}`)}`,
  };
}

function getStorePricingConfig(env) {
  const usdToInr = safeNumber(env?.USD_TO_INR, DEFAULT_USD_TO_INR);
  const freeShip = safeNumber(env?.FREE_SHIPPING_THRESHOLD_USD, DEFAULT_FREE_SHIPPING_THRESHOLD_USD);
  const flatShip = safeNumber(env?.FLAT_SHIPPING_USD, DEFAULT_FLAT_SHIPPING_USD);
  return {
    usd_to_inr: usdToInr > 0 ? usdToInr : DEFAULT_USD_TO_INR,
    free_shipping_threshold_usd: Math.max(0, freeShip),
    flat_shipping_usd: Math.max(0, flatShip),
  };
}

async function wcFetch(wc, apiPath, { method = 'GET', body = undefined } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WC_TIMEOUT_MS);
  try {
    const url = `${wc.storeUrl}/wp-json/wc/v3${apiPath}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: wc.authHeader,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.message || `WooCommerce HTTP ${res.status}`,
        code: data?.code || '',
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: err?.name === 'AbortError' ? 504 : 502,
      error: err?.name === 'AbortError' ? 'WooCommerce upstream timed out.' : 'WooCommerce upstream unreachable.',
    };
  } finally {
    clearTimeout(timer);
  }
}

function resolveEntityPrice(entity) {
  const sale = entity?.sale_price !== '' && entity?.sale_price !== null && entity?.sale_price !== undefined
    ? Number(entity.sale_price)
    : NaN;
  const regular = entity?.regular_price !== '' && entity?.regular_price !== null && entity?.regular_price !== undefined
    ? Number(entity.regular_price)
    : NaN;
  const current = entity?.price !== '' && entity?.price !== null && entity?.price !== undefined
    ? Number(entity.price)
    : NaN;
  const unit = Number.isFinite(current) && current >= 0
    ? current
    : Number.isFinite(sale) && sale >= 0
      ? sale
      : Number.isFinite(regular) && regular >= 0
        ? regular
        : 0;
  const compareAt = Number.isFinite(regular) && regular > unit ? roundMoney(regular) : null;
  return { unitPrice: roundMoney(unit), compareAtPrice: compareAt };
}

function resolveEntityStock(entity) {
  const status = String(entity?.stock_status || '').toLowerCase();
  if (status === 'outofstock') return 0;
  if (entity?.manage_stock === true) {
    const qty = Number(entity.stock_quantity);
    return Number.isFinite(qty) ? Math.max(0, Math.floor(qty)) : 0;
  }
  const rawQty = entity?.stock_quantity;
  if (rawQty !== null && rawQty !== undefined && rawQty !== '' && Number.isFinite(Number(rawQty))) {
    return Math.max(0, Math.floor(Number(rawQty)));
  }
  return status === 'instock' || status === 'onbackorder' || !status ? 99 : 0;
}

function isColorAttribute(name) {
  return /(^|[-_\s])(color|colour|finish)([-_\s]|$)/i.test(String(name || ''));
}

function evaluateCouponObject(coupon, rawCode, subtotalUsd) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!coupon) return { valid: false, reason: 'PROMO_INVALID' };
  if (coupon.status && coupon.status !== 'publish') return { valid: false, reason: 'PROMO_INVALID' };
  if (coupon.date_expires_gmt) {
    const expiryMs = Date.parse(`${String(coupon.date_expires_gmt).replace(/Z?$/, 'Z')}`);
    if (Number.isFinite(expiryMs) && expiryMs <= Date.now()) {
      return { valid: false, reason: 'PROMO_EXPIRED' };
    }
  }
  const usageLimit = Number(coupon.usage_limit);
  const usageCount = Number(coupon.usage_count || 0);
  if (Number.isFinite(usageLimit) && usageLimit > 0 && usageCount >= usageLimit) {
    return { valid: false, reason: 'PROMO_MAX_USES' };
  }
  if (String(coupon.discount_type || '').toLowerCase() !== 'percent') {
    return { valid: false, reason: 'PROMO_UNSUPPORTED_TYPE' };
  }
  const discountPercent = Number(coupon.amount);
  if (!Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 100) {
    return { valid: false, reason: 'PROMO_INVALID' };
  }
  const minOrderUsd = Math.max(0, roundMoney(safeNumber(coupon.minimum_amount, 0)));
  if (subtotalUsd < minOrderUsd) {
    return { valid: false, reason: 'PROMO_MIN_ORDER', min_order_usd: minOrderUsd };
  }
  return {
    valid: true,
    code: String(coupon.code || code).trim().toUpperCase(),
    discount_percent: discountPercent,
    min_order_usd: minOrderUsd,
  };
}

async function lookupCoupon(wc, rawCode, subtotalUsd) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { ok: true, result: { valid: false, reason: 'EMPTY_CODE' } };
  const res = await wcFetch(wc, `/coupons?code=${encodeURIComponent(code)}&per_page=10`);
  if (!res.ok) return { ok: false, status: res.status, error: res.error };
  const list = Array.isArray(res.data) ? res.data : [];
  const exact = list.find((c) => String(c?.code || '').trim().toUpperCase() === code) || null;
  return { ok: true, result: evaluateCouponObject(exact, code, subtotalUsd) };
}

async function handleGetProducts(wc, corsHeaders) {
  const productsRes = await wcFetch(wc, '/products?status=publish&per_page=100');
  if (!productsRes.ok) {
    return jsonResponse({ error: productsRes.error }, productsRes.status, corsHeaders);
  }
  const products = Array.isArray(productsRes.data) ? productsRes.data : [];
  const variableProducts = products.filter((p) => p?.type === 'variable' && Number.isFinite(Number(p.id)));
  const variationsByProduct = {};

  // Cap variation fetches per request to respect Workers subrequest limits (use KV cache for larger catalogs)
  await Promise.all(
    variableProducts.slice(0, 35).map(async (prod) => {
      const varRes = await wcFetch(wc, `/products/${Number(prod.id)}/variations?per_page=100`);
      if (varRes.ok && Array.isArray(varRes.data)) {
        variationsByProduct[String(prod.id)] = varRes.data.filter(
          (v) => !v?.status || v.status === 'publish'
        );
      }
    })
  );

  return jsonResponse(
    { products, variations_by_product: variationsByProduct },
    200,
    { ...corsHeaders, 'Cache-Control': 'public, max-age=60' }
  );
}

async function handleGetConfig(env, corsHeaders) {
  const config = {};
  if (env?.USD_TO_INR !== undefined && env.USD_TO_INR !== '') {
    const rate = safeNumber(env.USD_TO_INR, 0);
    if (rate > 0) config.usd_to_inr = rate;
  }
  if (env?.FREE_SHIPPING_THRESHOLD_USD !== undefined && env.FREE_SHIPPING_THRESHOLD_USD !== '') {
    config.free_shipping_threshold_usd = Math.max(0, safeNumber(env.FREE_SHIPPING_THRESHOLD_USD, DEFAULT_FREE_SHIPPING_THRESHOLD_USD));
  }
  if (env?.FLAT_SHIPPING_USD !== undefined && env.FLAT_SHIPPING_USD !== '') {
    config.flat_shipping_usd = Math.max(0, safeNumber(env.FLAT_SHIPPING_USD, DEFAULT_FLAT_SHIPPING_USD));
  }
  if (env?.ANNOUNCEMENT !== undefined) config.announcement = String(env.ANNOUNCEMENT);
  if (env?.SALE_ENDS_AT !== undefined) config.sale_ends_at = env.SALE_ENDS_AT || null;
  return jsonResponse({ config }, 200, { ...corsHeaders, 'Cache-Control': 'public, max-age=60' });
}

async function handleGetReviews(wc, productId, corsHeaders) {
  const res = await wcFetch(
    wc,
    `/products/reviews?product=${encodeURIComponent(productId)}&status=approved&per_page=50`
  );
  if (!res.ok) return jsonResponse({ error: res.error }, res.status, corsHeaders);
  const reviews = Array.isArray(res.data) ? res.data : [];
  return jsonResponse({ reviews }, 200, { ...corsHeaders, 'Cache-Control': 'public, max-age=60' });
}

async function handlePromoValidate(wc, request, corsHeaders) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  const code = String(parsed.data.code || '').trim().toUpperCase();
  const subtotalUsd = Math.max(0, roundMoney(safeNumber(parsed.data.subtotal_usd, 0)));
  const res = await lookupCoupon(wc, code, subtotalUsd);
  if (!res.ok) return jsonResponse({ error: res.error }, res.status, corsHeaders);
  return jsonResponse(res.result, 200, corsHeaders);
}

async function fetchProductsByIds(wc, ids) {
  const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  const map = new Map();
  if (uniqueIds.length === 0) return map;
  const res = await wcFetch(
    wc,
    `/products?include=${encodeURIComponent(uniqueIds.join(','))}&per_page=${Math.min(100, uniqueIds.length)}`
  );
  if (res.ok && Array.isArray(res.data)) {
    for (const p of res.data) {
      if (p && Number.isFinite(Number(p.id))) {
        map.set(Number(p.id), p);
      }
    }
  }
  return map;
}

function isIndiaCountry(country) {
  const clean = String(country || '').trim().toLowerCase();
  return clean === 'in' || clean === 'india' || clean === 'ind';
}

function isValidPhone(phone) {
  const clean = String(phone || '').trim();
  if (!/^[+\d\s().-]{6,20}$/.test(clean)) return false;
  const digits = clean.match(/\d/g);
  return Boolean(digits && digits.length >= 6);
}

function sanitizeOrderForLookup(order) {
  if (!order || typeof order !== 'object') return null;
  const safeMetaKeys = new Set(['_tracking_carrier', '_tracking_number', '_kova_fx_rate']);
  const metaData = Array.isArray(order.meta_data)
    ? order.meta_data
        .filter((m) => m && safeMetaKeys.has(String(m.key || '')))
        .map((m) => ({ key: String(m.key), value: m.value }))
    : [];
  const lineItems = Array.isArray(order.line_items)
    ? order.line_items.map((item) => ({
        product_id: item?.product_id,
        variation_id: item?.variation_id || 0,
        sku: String(item?.sku || ''),
        name: String(item?.name || 'Item'),
        quantity: item?.quantity,
        price: item?.price,
        total: item?.total,
        meta_data: Array.isArray(item?.meta_data)
          ? item.meta_data
              .filter((m) => m?.key && !String(m.key).startsWith('_'))
              .map((m) => ({
                key: String(m.key),
                value: m.value,
                display_value: m.display_value,
              }))
          : [],
      }))
    : [];
  const couponLines = Array.isArray(order.coupon_lines)
    ? order.coupon_lines.map((c) => ({ code: String(c?.code || '') })).filter((c) => c.code)
    : [];
  return {
    id: order.id,
    number: String(order.number || order.id || ''),
    status: String(order.status || 'pending'),
    currency: String(order.currency || 'INR'),
    date_created_gmt: order.date_created_gmt || order.date_created || null,
    payment_method: String(order.payment_method || 'woocommerce'),
    discount_total: order.discount_total ?? '0',
    shipping_total: order.shipping_total ?? '0',
    total: order.total ?? '0',
    coupon_lines: couponLines,
    line_items: lineItems,
    meta_data: metaData,
    shipping: {
      city: String(order.shipping?.city || order.billing?.city || ''),
      state: String(order.shipping?.state || order.billing?.state || ''),
      country: String(order.shipping?.country || order.billing?.country || ''),
    },
  };
}

async function handleCartQuote(wc, env, request, corsHeaders) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);

  const rawItems = Array.isArray(parsed.data.items) ? parsed.data.items : [];
  const promoCode = String(parsed.data.promo_code || '').trim().toUpperCase() || null;
  const currency = 'INR';
  const pricing = getStorePricingConfig(env);

  const warnings = [];
  const quotedItems = [];
  const qtyByProduct = new Map();
  const qtyByVariant = new Map();
  const distinctProductIds = new Set();

  const validProductIds = rawItems
    .map((r) => Number(r?.product_id))
    .filter((id) => Number.isInteger(id) && id > 0);
  const productsMap = await fetchProductsByIds(wc, validProductIds);
  const variationCache = new Map();

  for (const raw of rawItems) {
    const pidNum = Number(raw?.product_id);
    if (!Number.isInteger(pidNum) || pidNum <= 0) {
      warnings.push(`Removed invalid item: ${raw?.title || raw?.product_id || 'Unknown'}.`);
      continue;
    }
    const pid = String(pidNum);
    if (!distinctProductIds.has(pid) && distinctProductIds.size >= MAX_DISTINCT_PRODUCTS) {
      warnings.push(`Maximum ${MAX_DISTINCT_PRODUCTS} distinct products allowed per order.`);
      continue;
    }
    const reqQty = Math.max(1, Math.floor(safeNumber(raw?.qty, 1)));
    const product = productsMap.get(pidNum);
    if (!product || (product.status && product.status !== 'publish')) {
      warnings.push(`Removed unavailable item: ${raw?.title || pid}.`);
      continue;
    }
    let entity = product;
    let variantId = null;
    let color = String(raw?.color || 'Default').trim() || 'Default';
    let option = String(raw?.option || 'Standard').trim() || 'Standard';

    const varNum = Number(raw?.variant_id);
    if (product.type === 'variable' && Number.isInteger(varNum) && varNum > 0) {
      const cacheKey = `${pidNum}:${varNum}`;
      let varData = variationCache.get(cacheKey);
      if (varData === undefined) {
        const varRes = await wcFetch(wc, `/products/${pidNum}/variations/${varNum}`);
        varData = varRes.ok && varRes.data ? varRes.data : null;
        variationCache.set(cacheKey, varData);
      }
      if (!varData || (varData.status && varData.status !== 'publish')) {
        warnings.push(`Removed unavailable variation of ${product.name || pid}.`);
        continue;
      }
      entity = varData;
      variantId = String(varData.id);
      const attrs = Array.isArray(entity.attributes) ? entity.attributes : [];
      const colorAttr = attrs.find((a) => isColorAttribute(a?.name || a?.slug));
      const optionAttr = attrs.find((a) => !isColorAttribute(a?.name || a?.slug));
      if (colorAttr?.option) color = String(colorAttr.option).trim();
      if (optionAttr?.option) option = String(optionAttr.option).trim();
    }

    const stock = resolveEntityStock(entity);
    if (stock <= 0) {
      warnings.push(`Removed out-of-stock item: ${product.name || pid}.`);
      continue;
    }

    const varKey = `${pid}:${variantId || 0}`;
    const usedForProd = qtyByProduct.get(pid) || 0;
    const usedForVar = qtyByVariant.get(varKey) || 0;
    const allowedQty = Math.min(
      reqQty,
      Math.max(0, stock - usedForVar),
      Math.max(0, MAX_QTY_PER_PRODUCT - usedForProd)
    );
    if (allowedQty <= 0) {
      warnings.push(
        MAX_QTY_PER_PRODUCT - usedForProd <= 0
          ? `Maximum ${MAX_QTY_PER_PRODUCT} units per product reached for ${product.name || pid}.`
          : `${product.name || pid} stock limit reached (${stock}).`
      );
      continue;
    }
    if (allowedQty < reqQty) {
      warnings.push(`${product.name || pid} quantity adjusted to available stock (${usedForVar + allowedQty}).`);
    }
    distinctProductIds.add(pid);
    qtyByProduct.set(pid, usedForProd + allowedQty);
    qtyByVariant.set(varKey, usedForVar + allowedQty);

    const { unitPrice, compareAtPrice } = resolveEntityPrice(entity);
    const imageUrl = entity?.image?.src || product?.images?.[0]?.src || '';
    quotedItems.push({
      product_id: pid,
      variant_id: variantId,
      color,
      option,
      sku: String(entity?.sku || product?.sku || '').trim(),
      image_url: imageUrl,
      qty: allowedQty,
      unit_price_usd: unitPrice,
      compare_at_price_usd: compareAtPrice,
      line_total_usd: roundMoney(unitPrice * allowedQty),
    });
  }

  const subtotalUsd = roundMoney(quotedItems.reduce((sum, i) => sum + i.line_total_usd, 0));
  let discountUsd = 0;
  let promoApplied = false;
  let promoRejected = false;
  let promoReason = null;
  let promoMinOrderUsd = 0;

  if (promoCode) {
    if (subtotalUsd <= 0) {
      promoRejected = true;
      promoReason = 'PROMO_EMPTY_CART';
    } else {
      const couponRes = await lookupCoupon(wc, promoCode, subtotalUsd);
      if (couponRes.ok && couponRes.result.valid) {
        promoApplied = true;
        discountUsd = roundMoney((subtotalUsd * couponRes.result.discount_percent) / 100);
      } else if (couponRes.ok) {
        promoRejected = true;
        promoReason = couponRes.result.reason || 'PROMO_INVALID';
        promoMinOrderUsd = safeNumber(couponRes.result.min_order_usd, 0);
      }
    }
  }

  const afterDiscountUsd = roundMoney(Math.max(0, subtotalUsd - discountUsd));
  const shippingUsd =
    subtotalUsd <= 0 || afterDiscountUsd >= pricing.free_shipping_threshold_usd
      ? 0
      : roundMoney(pricing.flat_shipping_usd);
  const totalUsd = roundMoney(afterDiscountUsd + shippingUsd);
  const displayTotal = currency === 'INR' ? roundMoney(totalUsd * pricing.usd_to_inr) : totalUsd;

  return jsonResponse(
    {
      usd_to_inr: pricing.usd_to_inr,
      free_shipping_threshold_usd: pricing.free_shipping_threshold_usd,
      flat_shipping_usd: pricing.flat_shipping_usd,
      subtotal_usd: subtotalUsd,
      discount_usd: discountUsd,
      shipping_usd: shippingUsd,
      total_usd: totalUsd,
      display_total: displayTotal,
      promo_applied: promoApplied,
      promo_rejected: promoRejected,
      promo_reason: promoReason,
      promo_min_order_usd: promoMinOrderUsd,
      items: quotedItems,
      warnings,
    },
    200,
    corsHeaders
  );
}

async function verifyTurnstileToken(secret, token) {
  if (!token) return false;
  try {
    const form = new URLSearchParams({ secret, response: token });
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const data = await res.json().catch(() => null);
    return Boolean(res.ok && data?.success === true);
  } catch {
    return false;
  }
}

async function handleCreateOrder(wc, env, request, corsHeaders) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  const body = parsed.data;

  // Optional Turnstile verification when TURNSTILE_SECRET_KEY is configured
  if (env?.TURNSTILE_SECRET_KEY) {
    const ok = await verifyTurnstileToken(env.TURNSTILE_SECRET_KEY, String(body.captcha_token || '').trim());
    if (!ok) {
      return jsonResponse({ error: 'CAPTCHA verification failed.', hint: 'CAPTCHA_FAILED' }, 403, corsHeaders);
    }
  }

  const billing = body.billing && typeof body.billing === 'object' ? body.billing : {};
  const shipping = body.shipping && typeof body.shipping === 'object' ? body.shipping : billing;
  const email = normalizeEmail(billing.email);
  const fullName = `${String(billing.first_name || '').trim()} ${String(billing.last_name || '').trim()}`.trim();

  if (!fullName) {
    return jsonResponse({ error: 'Customer name is required.', hint: 'INVALID_CUSTOMER_NAME' }, 400, corsHeaders);
  }
  if (!isValidEmail(email)) {
    return jsonResponse({ error: 'Valid email is required.', hint: 'INVALID_EMAIL' }, 400, corsHeaders);
  }
  if (!String(shipping.address_1 || '').trim() || !String(shipping.city || '').trim() || !String(shipping.country || '').trim()) {
    return jsonResponse({ error: 'Complete shipping address is required.', hint: 'INVALID_SHIPPING_ADDRESS' }, 400, corsHeaders);
  }

  const rawItems = Array.isArray(body.line_items) ? body.line_items : [];
  if (rawItems.length === 0) {
    return jsonResponse({ error: 'Cart is empty.', hint: 'EMPTY_CART' }, 400, corsHeaders);
  }

  const idempotencyKey = String(body.idempotency_key || '').trim().slice(0, 128);
  if (idempotencyKey && env?.ORDER_IDEMPOTENCY_KV) {
    const cached = await env.ORDER_IDEMPOTENCY_KV.get(`idem:${idempotencyKey}`, 'json');
    if (cached?.order) {
      return jsonResponse(cached, 200, corsHeaders);
    }
  }

  // Aggregate duplicate (product_id, variation_id) lines before checking stock and building WC payload
  const lineMap = new Map();
  const productQtyMap = new Map();
  const distinctIds = new Set();

  for (const item of rawItems) {
    const productId = Number(item?.product_id);
    const variationId = Number(item?.variation_id || 0);
    const qty = Math.floor(safeNumber(item?.quantity, 0));
    if (!Number.isInteger(productId) || productId <= 0) {
      return jsonResponse({ error: 'Invalid product ID.', hint: 'INVALID_ITEM' }, 400, corsHeaders);
    }
    if (!Number.isInteger(variationId) || variationId < 0) {
      return jsonResponse({ error: 'Invalid variation ID.', hint: 'INVALID_VARIANT' }, 400, corsHeaders);
    }
    if (qty <= 0) {
      return jsonResponse({ error: 'Invalid item quantity.', hint: 'INVALID_QTY' }, 400, corsHeaders);
    }
    distinctIds.add(productId);
    if (distinctIds.size > MAX_DISTINCT_PRODUCTS) {
      return jsonResponse({ error: 'Too many distinct items.', hint: 'TOO_MANY_ITEMS' }, 400, corsHeaders);
    }
    const nextProdQty = (productQtyMap.get(productId) || 0) + qty;
    if (nextProdQty > MAX_QTY_PER_PRODUCT) {
      return jsonResponse({ error: 'Maximum quantity exceeded.', hint: 'MAX_QTY_EXCEEDED' }, 400, corsHeaders);
    }
    productQtyMap.set(productId, nextProdQty);

    const key = `${productId}:${variationId}`;
    const existing = lineMap.get(key);
    if (existing) {
      existing.quantity += qty;
    } else {
      lineMap.set(key, { product_id: productId, variation_id: variationId, quantity: qty });
    }
  }

  const productsMap = await fetchProductsByIds(wc, [...distinctIds]);
  const cleanLineItems = [];
  let subtotalBase = 0;

  for (const agg of lineMap.values()) {
    const product = productsMap.get(agg.product_id);
    if (!product || (product.status && product.status !== 'publish')) {
      return jsonResponse({ error: 'Item unavailable.', hint: 'INVALID_ITEM' }, 409, corsHeaders);
    }
    let entity = product;
    if (agg.variation_id > 0) {
      const varRes = await wcFetch(wc, `/products/${agg.product_id}/variations/${agg.variation_id}`);
      if (!varRes.ok || !varRes.data || (varRes.data.status && varRes.data.status !== 'publish')) {
        return jsonResponse({ error: 'Variant unavailable.', hint: 'INVALID_VARIANT' }, 409, corsHeaders);
      }
      entity = varRes.data;
    }
    if (resolveEntityStock(entity) < agg.quantity) {
      return jsonResponse(
        { error: 'Insufficient stock.', hint: `OUT_OF_STOCK:${agg.product_id}` },
        409,
        corsHeaders
      );
    }
    const { unitPrice } = resolveEntityPrice(entity);
    subtotalBase = roundMoney(subtotalBase + unitPrice * agg.quantity);

    cleanLineItems.push({
      product_id: agg.product_id,
      ...(agg.variation_id > 0 ? { variation_id: agg.variation_id } : {}),
      quantity: agg.quantity,
    });
  }

  const rawCoupons = Array.isArray(body.coupon_lines) ? body.coupon_lines : [];
  const requestedCouponCode = rawCoupons
    .map((c) => String(c?.code || '').trim().toUpperCase())
    .filter(Boolean)[0] || '';
  const pricing = getStorePricingConfig(env);
  let cleanCoupons = [];
  let discountBase = 0;

  if (requestedCouponCode) {
    const couponRes = await lookupCoupon(wc, requestedCouponCode, subtotalBase);
    if (!couponRes.ok) {
      return jsonResponse({ error: 'Could not validate coupon.', hint: 'PROMO_INVALID' }, 502, corsHeaders);
    }
    if (!couponRes.result.valid) {
      const hint =
        couponRes.result.reason === 'PROMO_MIN_ORDER'
          ? `PROMO_MIN_ORDER:${couponRes.result.min_order_usd || 0}`
          : couponRes.result.reason || 'PROMO_INVALID';
      return jsonResponse({ error: 'Coupon is not valid for this order.', hint }, 400, corsHeaders);
    }
    discountBase = roundMoney((subtotalBase * couponRes.result.discount_percent) / 100);
    cleanCoupons = [{ code: couponRes.result.code }];
  }

  const afterDiscountBase = roundMoney(Math.max(0, subtotalBase - discountBase));
  const shippingBase =
    subtotalBase <= 0 || afterDiscountBase >= pricing.free_shipping_threshold_usd
      ? 0
      : roundMoney(pricing.flat_shipping_usd);
  const totalBase = roundMoney(afterDiscountBase + shippingBase);

  const method = String(body.payment_method || '').toLowerCase();
  const isCod = method === 'cod';
  if (isCod) {
    if (!isIndiaCountry(shipping.country || billing.country)) {
      return jsonResponse({ error: 'COD is only available in India.', hint: 'COD_COUNTRY_RESTRICTED' }, 400, corsHeaders);
    }
    if (!isValidPhone(billing.phone)) {
      return jsonResponse({ error: 'Valid phone required for COD.', hint: 'COD_PHONE_REQUIRED' }, 400, corsHeaders);
    }
    const maxCodBase = safeNumber(env?.COD_MAX_ORDER_BASE, pricing.usd_to_inr === 1 ? 42000 : 500);
    if (totalBase > maxCodBase) {
      return jsonResponse({ error: 'Order exceeds COD limit.', hint: 'COD_MAX_LIMIT_EXCEEDED' }, 400, corsHeaders);
    }
  }

  const wcOrderPayload = {
    status: 'pending',
    set_paid: false,
    ...(isCod ? { payment_method: 'cod', payment_method_title: 'Cash on Delivery' } : {}),
    billing: {
      first_name: String(billing.first_name || '').trim(),
      last_name: String(billing.last_name || '').trim(),
      address_1: String(billing.address_1 || '').trim(),
      city: String(billing.city || '').trim(),
      state: String(billing.state || '').trim(),
      postcode: String(billing.postcode || '').trim(),
      country: String(billing.country || '').trim(),
      email,
      phone: String(billing.phone || '').trim(),
    },
    shipping: {
      first_name: String(shipping.first_name || billing.first_name || '').trim(),
      last_name: String(shipping.last_name || billing.last_name || '').trim(),
      address_1: String(shipping.address_1 || billing.address_1 || '').trim(),
      city: String(shipping.city || billing.city || '').trim(),
      state: String(shipping.state || billing.state || '').trim(),
      postcode: String(shipping.postcode || billing.postcode || '').trim(),
      country: String(shipping.country || billing.country || '').trim(),
    },
    line_items: cleanLineItems,
    coupon_lines: cleanCoupons,
    shipping_lines: [
      {
        method_id: shippingBase === 0 ? 'free_shipping' : 'flat_rate',
        method_title: shippingBase === 0 ? 'Free Express Shipping' : 'Standard Shipping',
        total: String(shippingBase),
      },
    ],
    meta_data: [
      ...(idempotencyKey ? [{ key: '_kova_idempotency_key', value: idempotencyKey }] : []),
      { key: '_kova_fx_rate', value: String(pricing.usd_to_inr) },
    ],
  };

  const createRes = await wcFetch(wc, '/orders', { method: 'POST', body: wcOrderPayload });
  if (!createRes.ok || !createRes.data) {
    return jsonResponse({ error: createRes.error || 'Could not create order.' }, createRes.status || 502, corsHeaders);
  }

  const order = createRes.data;
  const paymentUrl = sanitizeRedirectUrl(order.payment_url || '', wc.storeUrl);
  const responseBody = { order, payment_url: paymentUrl };

  if (idempotencyKey && env?.ORDER_IDEMPOTENCY_KV) {
    await env.ORDER_IDEMPOTENCY_KV.put(`idem:${idempotencyKey}`, JSON.stringify(responseBody), {
      expirationTtl: 86400,
    });
  }

  return jsonResponse(responseBody, 201, corsHeaders);
}

async function handleLookupOrder(wc, request, corsHeaders) {
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
  const orderNumber = String(parsed.data.order_number || '').trim().toUpperCase();
  const email = normalizeEmail(parsed.data.email);
  if (!orderNumber || !isValidEmail(email)) {
    return jsonResponse({ order: null }, 200, corsHeaders);
  }

  const candidates = [];
  if (/^\d+$/.test(orderNumber)) {
    const directRes = await wcFetch(wc, `/orders/${orderNumber}`);
    if (directRes.ok && directRes.data) candidates.push(directRes.data);
  }
  const searchRes = await wcFetch(wc, `/orders?search=${encodeURIComponent(orderNumber)}&per_page=20`);
  if (searchRes.ok && Array.isArray(searchRes.data)) {
    candidates.push(...searchRes.data);
  }

  // Strict exact order_number + billing email verification to prevent enumeration
  const match =
    candidates.find(
      (o) =>
        o &&
        String(o.number || o.id || '').trim().toUpperCase() === orderNumber &&
        normalizeEmail(o.billing?.email) === email
    ) || null;

  return jsonResponse({ order: sanitizeOrderForLookup(match) }, 200, corsHeaders);
}

async function handleWebhookForward(webhookUrl, payload, notConfiguredMsg, corsHeaders) {
  if (!isValidHttpsUrl(webhookUrl)) {
    return jsonResponse({ error: notConfiguredMsg, code: 'NOT_CONFIGURED' }, 501, corsHeaders);
  }
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return jsonResponse({ error: 'Upstream subscription service rejected the request.' }, 502, corsHeaders);
    }
    return jsonResponse({ ok: true }, 200, corsHeaders);
  } catch {
    return jsonResponse({ error: 'Could not reach subscription service.' }, 502, corsHeaders);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
    const allowedOrigins = parseAllowedOrigins(env);
    const corsHeaders = buildCorsHeaders(origin, allowedOrigins);

    if (origin && !allowedOrigins.includes(origin)) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, { Vary: 'Origin' });
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (path === '/health' && request.method === 'GET') {
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    const wc = getWcConfig(env);
    if (!wc) {
      return jsonResponse(
        { error: 'WooCommerce proxy credentials are not configured.', hint: 'WOOCOMMERCE_MISCONFIGURED' },
        500,
        corsHeaders
      );
    }

    if (path === '/products' && request.method === 'GET') {
      return handleGetProducts(wc, corsHeaders);
    }
    if (path === '/config' && request.method === 'GET') {
      return handleGetConfig(env, corsHeaders);
    }
    const reviewMatch = path.match(/^\/products\/(\d+)\/reviews$/);
    if (reviewMatch && request.method === 'GET') {
      return handleGetReviews(wc, reviewMatch[1], corsHeaders);
    }
    if (path === '/promo/validate' && request.method === 'POST') {
      return handlePromoValidate(wc, request, corsHeaders);
    }
    if (path === '/cart/quote' && request.method === 'POST') {
      return handleCartQuote(wc, env, request, corsHeaders);
    }
    if (path === '/orders' && request.method === 'POST') {
      return handleCreateOrder(wc, env, request, corsHeaders);
    }
    if (path === '/orders/lookup' && request.method === 'POST') {
      return handleLookupOrder(wc, request, corsHeaders);
    }
    if (path === '/newsletter' && request.method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
      const email = normalizeEmail(parsed.data.email);
      if (!isValidEmail(email)) {
        return jsonResponse({ error: 'Please enter a valid email address.' }, 400, corsHeaders);
      }
      return handleWebhookForward(
        env?.NEWSLETTER_WEBHOOK_URL,
        { email, source: 'kova-storefront' },
        'Newsletter signup webhook is not configured on the WooCommerce proxy.',
        corsHeaders
      );
    }
    if (path === '/restock' && request.method === 'POST') {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status, corsHeaders);
      const email = normalizeEmail(parsed.data.email);
      const productId = String(parsed.data.product_id || '').trim();
      const variantId = parsed.data.variant_id ? String(parsed.data.variant_id).trim() : null;
      if (!isValidEmail(email) || !productId) {
        return jsonResponse({ error: 'Valid email and product_id are required.' }, 400, corsHeaders);
      }
      return handleWebhookForward(
        env?.RESTOCK_WEBHOOK_URL,
        { email, product_id: productId, variant_id: variantId, source: 'kova-storefront' },
        'Restock alert webhook is not configured on the WooCommerce proxy.',
        corsHeaders
      );
    }

    return jsonResponse({ error: 'Not found.' }, 404, corsHeaders);
  },
};
