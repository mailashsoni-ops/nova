/**
 * KOVA Headless WooCommerce Client Adapter
 *
 * SECURITY RULE:
 *   NEVER put WooCommerce Consumer Key (`ck_...`) or Consumer Secret (`cs_...`)
 *   in browser code. All requests go through your server-side proxy
 *   (`woocommerce-proxy/worker.js` or a Supabase Edge Function), which holds the
 *   keys in environment secrets and enforces CORS, validation, and rate limits.
 */

import { COMMERCE_BACKEND, WOOCOMMERCE_PROXY_URL, WOOCOMMERCE_STORE_URL } from './config.js';
import { roundMoney, safeNumber, sanitizeHexColor, sanitizeImageUrl } from './utils.js';

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

const COLOR_HEX_LOOKUP = {
  black: '#18181B',
  obsidian: '#111111',
  'obsidian black': '#18181B',
  'matte black': '#141414',
  charcoal: '#27272A',
  graphite: '#3F3F46',
  white: '#F4F4F5',
  'chalk white': '#F4F4F0',
  ivory: '#FFFFF0',
  silver: '#94A3B8',
  slate: '#64748B',
  grey: '#71717A',
  gray: '#71717A',
  sand: '#D6CFC2',
  'warm sand': '#D6CFC2',
  olive: '#4B5546',
  green: '#15803D',
  blue: '#1D4ED8',
  navy: '#1E3A8A',
  red: '#DC2626',
  vermilion: '#FF4D1C',
  orange: '#EA580C',
  brass: '#B89B5E',
  gold: '#CA8A04',
  brown: '#78350F',
  terracotta: '#C86D51',
};

const WOO_TO_KOVA_STATUS = {
  pending: 'pending',
  'on-hold': 'pending',
  processing: 'paid',
  completed: 'delivered',
  shipped: 'shipped',
  cancelled: 'cancelled',
  refunded: 'refunded',
  failed: 'cancelled',
};

export function normalizeWooProxyUrl(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '');
}

/**
 * Validates that the proxy URL uses HTTPS (or HTTP only on loopback dev hosts)
 * and is not a placeholder string.
 */
export function isValidWooProxyUrl(rawUrl) {
  const clean = normalizeWooProxyUrl(rawUrl);
  if (!clean || /REPLACE_ME|YOUR[-_]/i.test(clean)) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
    return parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isWooCommerceConfigured() {
  return COMMERCE_BACKEND === 'woocommerce' && isValidWooProxyUrl(WOOCOMMERCE_PROXY_URL);
}

export function isWooCommerceSelected() {
  return COMMERCE_BACKEND === 'woocommerce';
}

/**
 * Validates a hosted WooCommerce checkout/payment redirect URL.
 * Requires HTTPS and, when `allowedStoreUrl` is supplied, matches its host.
 */
export function sanitizeWooRedirectUrl(rawUrl, allowedStoreUrl = WOOCOMMERCE_STORE_URL) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
    if (allowedStoreUrl) {
      const allowedHost = new URL(allowedStoreUrl).host.toLowerCase();
      if (parsed.host.toLowerCase() !== allowedHost) return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function stripHtmlPlainText(rawHtml) {
  return String(rawHtml || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveColorHex(colorName, explicitHex = '') {
  if (explicitHex) {
    const sanitized = sanitizeHexColor(explicitHex, '');
    if (sanitized) return sanitized;
  }
  const key = String(colorName || '').trim().toLowerCase();
  return COLOR_HEX_LOOKUP[key] || '#18181B';
}

function parsePositivePrice(value, fallback = NaN) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? roundMoney(num) : fallback;
}

function resolveStockCount(entity) {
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

function findAttributeValue(attributes, predicate) {
  if (!Array.isArray(attributes)) return '';
  const match = attributes.find((attr) => predicate(String(attr?.name || attr?.slug || '').toLowerCase()));
  return String(match?.option || '').trim();
}

function isColorAttributeName(name) {
  return /(^|[-_\s])(color|colour|finish)([-_\s]|$)/i.test(String(name || ''));
}

function mapWooVariationToKova(variation, productId, fallbackImageUrl = '') {
  const attrs = Array.isArray(variation?.attributes) ? variation.attributes : [];
  const color = findAttributeValue(attrs, isColorAttributeName) || 'Default';
  const option = findAttributeValue(attrs, (n) => !isColorAttributeName(n)) || 'Standard';

  const regularPrice = parsePositivePrice(variation?.regular_price, NaN);
  const salePrice = parsePositivePrice(variation?.sale_price, NaN);
  const currentPrice = parsePositivePrice(variation?.price, NaN);

  let priceUsd = Number.isFinite(currentPrice)
    ? currentPrice
    : Number.isFinite(salePrice)
      ? salePrice
      : Number.isFinite(regularPrice)
        ? regularPrice
        : 0;
  let compareAtUsd = null;
  if (Number.isFinite(regularPrice) && regularPrice > priceUsd) {
    compareAtUsd = regularPrice;
  } else if (Number.isFinite(salePrice) && Number.isFinite(regularPrice) && salePrice < regularPrice) {
    priceUsd = salePrice;
    compareAtUsd = regularPrice;
  }

  const rawVarImg =
    variation?.image?.src ||
    (typeof variation?.image === 'string' ? variation.image : '') ||
    fallbackImageUrl;

  return {
    id: variation?.id !== undefined && variation?.id !== null ? String(variation.id) : null,
    woo_variation_id: Number.isFinite(Number(variation?.id)) ? Number(variation.id) : null,
    product_id: String(productId),
    color,
    option,
    price_usd: roundMoney(priceUsd),
    compare_at_price_usd: compareAtUsd,
    image_url: sanitizeImageUrl(rawVarImg) || null,
    stock: resolveStockCount(variation),
    sku: String(variation?.sku || '').trim(),
  };
}

/**
 * Converts a WooCommerce REST API v3 product (+ optional variations array)
 * into KOVA's canonical product model.
 */
export function mapWooProductToKova(wooProduct, wooVariations = []) {
  if (!wooProduct || typeof wooProduct !== 'object') return null;

  const id = String(wooProduct.id ?? '');
  if (!id) return null;

  const rawImages = Array.isArray(wooProduct.images) ? wooProduct.images : [];
  const primaryImage = sanitizeImageUrl(rawImages[0]?.src || wooProduct.image_url || '');

  const rawVariations =
    Array.isArray(wooVariations) && wooVariations.length > 0
      ? wooVariations
      : Array.isArray(wooProduct.variations_data)
        ? wooProduct.variations_data
        : Array.isArray(wooProduct.variants)
          ? wooProduct.variants
          : [];

  const isAlreadyKovaVariant = (v) =>
    v && typeof v === 'object' && 'price_usd' in v && 'stock' in v;

  const variants = rawVariations
    .map((v) =>
      isAlreadyKovaVariant(v)
        ? {
            id: v.id ? String(v.id) : null,
            woo_variation_id: Number.isFinite(Number(v.id)) ? Number(v.id) : null,
            product_id: id,
            color: String(v.color || 'Default').trim() || 'Default',
            option: String(v.option || 'Standard').trim() || 'Standard',
            price_usd: roundMoney(Math.max(0, safeNumber(v.price_usd, 0))),
            compare_at_price_usd: parsePositivePrice(v.compare_at_price_usd, null),
            image_url: sanitizeImageUrl(v.image_url) || null,
            stock: Math.max(0, Math.floor(safeNumber(v.stock, 0))),
            sku: String(v.sku || '').trim(),
          }
        : mapWooVariationToKova(v, id, primaryImage)
    )
    .filter(Boolean);

  const regularPrice = parsePositivePrice(wooProduct.regular_price, NaN);
  const salePrice = parsePositivePrice(wooProduct.sale_price, NaN);
  const currentPrice = parsePositivePrice(wooProduct.price, NaN);
  const basePrice = Number.isFinite(regularPrice)
    ? regularPrice
    : Number.isFinite(currentPrice)
      ? currentPrice
      : 0;
  const resolvedSalePrice =
    Number.isFinite(salePrice) && salePrice >= 0 && salePrice < basePrice ? salePrice : null;

  // Derive color swatches and options from WooCommerce attributes or mapped variations
  const attrs = Array.isArray(wooProduct.attributes) ? wooProduct.attributes : [];
  const colorAttr = attrs.find((a) => isColorAttributeName(a?.name || a?.slug));
  const optionAttr = attrs.find((a) => !isColorAttributeName(a?.name || a?.slug) && a?.variation !== false);

  const colorMap = new Map();
  if (Array.isArray(colorAttr?.options)) {
    for (const c of colorAttr.options) {
      const name = String(c || '').trim();
      if (name && !colorMap.has(name.toLowerCase())) {
        colorMap.set(name.toLowerCase(), { name, hex: resolveColorHex(name) });
      }
    }
  }
  for (const v of variants) {
    const key = v.color.toLowerCase();
    if (v.color && v.color !== 'Default' && !colorMap.has(key)) {
      colorMap.set(key, { name: v.color, hex: resolveColorHex(v.color) });
    }
  }
  const colors = colorMap.size > 0 ? Array.from(colorMap.values()) : [];

  const optionMap = new Map();
  if (Array.isArray(optionAttr?.options)) {
    for (const o of optionAttr.options) {
      const name = String(o || '').trim();
      if (name && !optionMap.has(name.toLowerCase())) {
        optionMap.set(name.toLowerCase(), name);
      }
    }
  }
  for (const v of variants) {
    const key = v.option.toLowerCase();
    if (v.option && v.option !== 'Standard' && !optionMap.has(key)) {
      optionMap.set(key, v.option);
    }
  }
  const options = optionMap.size > 0 ? Array.from(optionMap.values()) : [];

  const totalStock =
    variants.length > 0
      ? variants.reduce((sum, v) => sum + v.stock, 0)
      : resolveStockCount(wooProduct);

  const onSale =
    variants.length > 0
      ? variants.some((v) => v.compare_at_price_usd !== null && v.compare_at_price_usd > v.price_usd)
      : Boolean(wooProduct.on_sale || resolvedSalePrice !== null);

  const categories = Array.isArray(wooProduct.categories) ? wooProduct.categories : [];
  const tags = Array.isArray(wooProduct.tags) ? wooProduct.tags : [];
  const metaData = Array.isArray(wooProduct.meta_data) ? wooProduct.meta_data : [];
  const getMeta = (key) => metaData.find((m) => m?.key === key)?.value;

  const ratingAvg = Math.max(0, Math.min(5, safeNumber(wooProduct.average_rating, 0)));
  const ratingCount = Math.max(0, Math.floor(safeNumber(wooProduct.rating_count, 0)));

  const rawSpecs = getMeta('_kova_specs');
  const specs = Array.isArray(rawSpecs)
    ? rawSpecs.map((s) => String(s || '').trim()).filter(Boolean)
    : typeof rawSpecs === 'string'
      ? rawSpecs.split('\n').map((s) => s.trim()).filter(Boolean)
      : [];

  const isBundle =
    wooProduct.type === 'grouped' ||
    tags.some((t) => String(t?.slug || t?.name || '').toLowerCase() === 'bundle');

  return {
    id,
    woo_product_id: Number.isFinite(Number(wooProduct.id)) ? Number(wooProduct.id) : null,
    sku: String(wooProduct.sku || '').trim(),
    slug: String(wooProduct.slug || id).trim(),
    title: String(wooProduct.name || wooProduct.title || '').trim(),
    description: stripHtmlPlainText(wooProduct.short_description || wooProduct.description || ''),
    category: String(categories[0]?.name || wooProduct.category || 'Uncategorized').trim(),
    price_usd: roundMoney(basePrice),
    sale_price_usd: resolvedSalePrice,
    on_sale: onSale,
    stock: totalStock,
    image_url: primaryImage,
    rating: ratingAvg,
    reviews: ratingCount,
    rating_avg: ratingAvg,
    rating_count: ratingCount,
    badge: wooProduct.featured ? 'Featured' : onSale ? 'Sale' : isBundle ? 'Bundle' : null,
    colors,
    options,
    specs,
    variants,
    is_bundle: isBundle,
    active: !wooProduct.status || wooProduct.status === 'publish',
  };
}

/**
 * Converts a WooCommerce order payload into KOVA's canonical order summary shape.
 */
export function mapWooOrderToKova(wooOrder, { allowedStoreUrl = WOOCOMMERCE_STORE_URL } = {}) {
  if (!wooOrder || typeof wooOrder !== 'object') return null;

  const metaData = Array.isArray(wooOrder.meta_data) ? wooOrder.meta_data : [];
  const getMeta = (key) => metaData.find((m) => m?.key === key)?.value;

  const rawStatus = String(wooOrder.status || 'pending').toLowerCase();
  const status = WOO_TO_KOVA_STATUS[rawStatus] || 'pending';

  const billing = wooOrder.billing && typeof wooOrder.billing === 'object' ? wooOrder.billing : {};
  const shipping = wooOrder.shipping && typeof wooOrder.shipping === 'object' ? wooOrder.shipping : {};

  const lineItems = Array.isArray(wooOrder.line_items) ? wooOrder.line_items : [];
  const itemsJson = lineItems.map((item) => {
    const qty = Math.max(1, Math.floor(safeNumber(item?.quantity, 1)));
    const lineTotal = roundMoney(safeNumber(item?.total, 0));
    const unitPrice = roundMoney(
      item?.price !== undefined && item?.price !== null && Number.isFinite(Number(item.price))
        ? Number(item.price)
        : qty > 0
          ? lineTotal / qty
          : 0
    );
    const metaLabel = Array.isArray(item?.meta_data)
      ? item.meta_data
          .filter((m) => m?.key && !String(m.key).startsWith('_'))
          .map((m) => m.display_value || m.value)
          .filter(Boolean)
          .join(' / ')
      : '';
    return {
      product_id: String(item?.product_id ?? ''),
      variant_id: item?.variation_id ? String(item.variation_id) : null,
      sku: String(item?.sku || '').trim(),
      title: String(item?.name || 'Item').trim(),
      variant: metaLabel || 'Standard',
      qty,
      unit_price_usd: unitPrice,
      line_total_usd: lineTotal,
    };
  });

  const discountUsd = roundMoney(safeNumber(wooOrder.discount_total, 0));
  const shippingUsd = roundMoney(safeNumber(wooOrder.shipping_total, 0));
  const totalUsd = roundMoney(safeNumber(wooOrder.total, 0));
  const subtotalUsd = roundMoney(
    itemsJson.reduce((sum, i) => sum + i.line_total_usd, 0) || Math.max(0, totalUsd - shippingUsd + discountUsd)
  );
  const fxRate = safeNumber(getMeta('_kova_fx_rate'), 1) || 1;
  const sourceCurrency = String(wooOrder.currency || 'INR').toUpperCase();
  const displayTotal = sourceCurrency === 'INR' ? totalUsd : roundMoney(totalUsd * fxRate);
  const couponLines = Array.isArray(wooOrder.coupon_lines) ? wooOrder.coupon_lines : [];

  const customerName = [shipping.first_name || billing.first_name, shipping.last_name || billing.last_name]
    .filter(Boolean)
    .join(' ')
    .trim();

  return {
    order_number: String(wooOrder.number || wooOrder.order_number || wooOrder.id || ''),
    customer_name: customerName || String(wooOrder.customer_name || '').trim(),
    customer_email: String(billing.email || wooOrder.customer_email || '').trim().toLowerCase(),
    customer_phone: String(billing.phone || shipping.phone || '').trim(),
    shipping_address: {
      address: [shipping.address_1 || billing.address_1, shipping.address_2 || billing.address_2]
        .filter(Boolean)
        .join(', ')
        .trim(),
      city: String(shipping.city || billing.city || '').trim(),
      state: String(shipping.state || billing.state || '').trim(),
      postal: String(shipping.postcode || billing.postcode || '').trim(),
      country: String(shipping.country || billing.country || '').trim(),
    },
    payment_method: String(wooOrder.payment_method || 'woocommerce').toLowerCase(),
    display_currency: 'INR',
    exchange_rate_snapshot: sourceCurrency === 'INR' ? 1 : fxRate,
    subtotal_usd: subtotalUsd,
    discount_usd: discountUsd,
    shipping_usd: shippingUsd,
    total_usd: totalUsd,
    display_total: displayTotal,
    promo_code: couponLines[0]?.code ? String(couponLines[0].code).toUpperCase() : null,
    status,
    tracking_carrier: String(getMeta('_tracking_carrier') || wooOrder.tracking_carrier || '').trim() || null,
    tracking_number: String(getMeta('_tracking_number') || wooOrder.tracking_number || '').trim() || null,
    payment_url: sanitizeWooRedirectUrl(wooOrder.payment_url || '', allowedStoreUrl) || null,
    items_json: itemsJson,
    created_at: wooOrder.date_created_gmt
      ? `${String(wooOrder.date_created_gmt).replace(/Z?$/, 'Z')}`
      : wooOrder.date_created || new Date().toISOString(),
  };
}

/**
 * Builds a minimal checkout payload for the WooCommerce proxy.
 * Never includes client-computed prices, totals, or payment confirmation flags.
 */
export function mapKovaOrderToWooPayload({
  items = [],
  form = {},
  promoCode = null,
  paymentMethod = '',
  currency = 'INR',
  idempotencyKey = null,
  captchaToken = '',
  captchaProvider = '',
}) {
  const fullName = String(form.name || '').trim();
  const [firstName, ...rest] = fullName.split(/\s+/);
  const lastName = rest.join(' ');
  const email = String(form.email || '').trim().toLowerCase();
  const phone = String(form.phone || '').trim();
  const address = String(form.address || '').trim();
  const city = String(form.city || '').trim();
  const stateName = String(form.state || '').trim();
  const postcode = String(form.postal || '').trim();
  const country = String(form.country || '').trim();

  const addressBlock = {
    first_name: firstName || fullName,
    last_name: lastName,
    address_1: address,
    city,
    state: stateName,
    postcode,
    country,
  };

  return {
    payment_method: String(paymentMethod || '').toLowerCase(),
    currency: 'INR',
    idempotency_key: idempotencyKey || null,
    captcha_token: captchaToken || '',
    captcha_provider: captchaProvider || '',
    billing: {
      ...addressBlock,
      email,
      phone,
    },
    shipping: addressBlock,
    line_items: items.map((item) => ({
      product_id: Number(item.id),
      variation_id: item.variant_id && Number.isFinite(Number(item.variant_id)) ? Number(item.variant_id) : 0,
      quantity: Math.max(1, Math.floor(safeNumber(item.qty, 1))),
    })),
    coupon_lines: promoCode ? [{ code: String(promoCode).trim().toUpperCase() }] : [],
  };
}

async function requestWooProxy(
  path,
  {
    proxyUrl = WOOCOMMERCE_PROXY_URL,
    method = 'GET',
    body = undefined,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  } = {}
) {
  const base = normalizeWooProxyUrl(proxyUrl);
  if (!isValidWooProxyUrl(base)) {
    return {
      ok: false,
      status: 0,
      error: { message: 'WooCommerce proxy URL is missing or invalid.', hint: 'WOOCOMMERCE_MISCONFIGURED' },
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      status: 0,
      error: { message: 'Fetch API is unavailable in this environment.' },
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data,
        error: {
          message: data?.error || data?.message || `HTTP ${res.status}`,
          hint: data?.hint || (res.status === 429 ? 'RATE_LIMIT_EXCEEDED' : ''),
          code: data?.code || '',
        },
      };
    }

    return { ok: true, status: res.status, data };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      error: {
        message: isAbort ? 'WooCommerce proxy request timed out.' : err?.message || 'Network error',
        hint: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      },
    };
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

export async function fetchWooProducts(opts = {}) {
  const res = await requestWooProxy('/products', { ...opts, method: 'GET' });
  if (!res.ok) return res;

  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data?.products)
      ? res.data.products
      : [];
  const variationsByProduct =
    res.data?.variations_by_product && typeof res.data.variations_by_product === 'object'
      ? res.data.variations_by_product
      : {};

  const products = rawList
    .map((p) => mapWooProductToKova(p, variationsByProduct[String(p?.id)] || []))
    .filter((p) => p && p.active !== false);

  return { ok: true, products };
}

export async function fetchWooConfig(opts = {}) {
  return requestWooProxy('/config', { ...opts, method: 'GET' });
}

export async function fetchWooReviews(productId, opts = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  if (!safeId) return { ok: false, error: { message: 'Product ID is required.' } };
  const res = await requestWooProxy(`/products/${safeId}/reviews`, { ...opts, method: 'GET' });
  if (!res.ok) return res;
  const raw = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.reviews) ? res.data.reviews : [];
  const reviews = raw.map((r) => ({
    id: String(r.id ?? ''),
    product_id: String(r.product_id ?? productId),
    user_id: null,
    reviewer_name: String(r.reviewer || r.reviewer_name || 'Customer').trim(),
    rating: Math.min(5, Math.max(1, Math.round(safeNumber(r.rating, 5)))),
    comment: stripHtmlPlainText(r.review || r.comment || ''),
    created_at: r.date_created_gmt
      ? `${String(r.date_created_gmt).replace(/Z?$/, 'Z')}`
      : r.date_created || r.created_at || new Date().toISOString(),
    verified_purchase: Boolean(r.verified ?? r.verified_purchase),
  }));
  return { ok: true, reviews };
}

export async function validateWooPromo(code, subtotalUsd, opts = {}) {
  return requestWooProxy('/promo/validate', {
    ...opts,
    method: 'POST',
    body: { code: String(code || '').trim().toUpperCase(), subtotal_usd: roundMoney(subtotalUsd) },
  });
}

export async function quoteWooCart(payload, opts = {}) {
  return requestWooProxy('/cart/quote', {
    ...opts,
    method: 'POST',
    body: payload,
  });
}

export async function submitWooOrder(payload, opts = {}) {
  const res = await requestWooProxy('/orders', {
    ...opts,
    method: 'POST',
    body: payload,
  });
  if (!res.ok) return res;
  const rawOrder = res.data?.order || res.data;
  const order = mapWooOrderToKova(rawOrder, { allowedStoreUrl: opts.allowedStoreUrl });
  if (!order) {
    return { ok: false, error: { message: 'Invalid order response from WooCommerce proxy.' } };
  }
  const paymentUrl =
    sanitizeWooRedirectUrl(res.data?.payment_url || order.payment_url || '', opts.allowedStoreUrl) || null;
  return {
    ok: true,
    order: { ...order, payment_url: paymentUrl },
  };
}

export async function lookupWooOrder(orderNumber, email, opts = {}) {
  const res = await requestWooProxy('/orders/lookup', {
    ...opts,
    method: 'POST',
    body: {
      order_number: String(orderNumber || '').trim().toUpperCase(),
      email: String(email || '').trim().toLowerCase(),
    },
  });
  if (!res.ok) return res;
  if (!res.data || (!res.data.order && !res.data.id && !res.data.number)) {
    return { ok: true, order: null };
  }
  const order = mapWooOrderToKova(res.data.order || res.data, { allowedStoreUrl: opts.allowedStoreUrl });
  return { ok: true, order };
}

export async function subscribeWooNewsletter(email, opts = {}) {
  return requestWooProxy('/newsletter', {
    ...opts,
    method: 'POST',
    body: { email: String(email || '').trim().toLowerCase() },
  });
}

export async function submitWooRestock(productId, email, variantId = null, opts = {}) {
  return requestWooProxy('/restock', {
    ...opts,
    method: 'POST',
    body: {
      product_id: String(productId || ''),
      variant_id: variantId ? String(variantId) : null,
      email: String(email || '').trim().toLowerCase(),
    },
  });
}
