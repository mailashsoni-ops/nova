/**
 * KOVA Public Storefront Configuration (Phase B)
 *
 * HARD RULE 1 & 2: Zero build step. Only public non-secret configuration belongs here.
 * Paste your Supabase Project URL and anon key below (or via window.__KOVA_ENV__).
 */

const runtimeEnv = typeof globalThis !== 'undefined' ? globalThis.__KOVA_ENV__ : null;

export const CONFIG_DEFAULTS = {
  SUPABASE_URL: 'https://hnzxexkokgzyljoxevor.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhuenhleGtva2d6eWxqb3hldm9yIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwNzY1MzMsImV4cCI6MjExMjY1MjUzM30.eWNzho7EoaA3_veC4D_wfdg2qMvXMIRtO9TEJvnm77Y',
  SUPPORT_EMAIL: 'support@kova.store',
  SITE_URL: '',
  CANONICAL_HOST: '',
  EXCHANGE_RATE_INR: 84,
  FREE_SHIPPING_THRESHOLD_USD: 100,
  FLAT_SHIPPING_USD: 12,
  IMAGE_UPLOAD_QUALITY: 85,
  PAYMENTS_ONLINE_ENABLED: false,
  KOVA_PROD: false,
  // Backend mode: 'supabase' (default) | 'woocommerce' (headless proxy — never put WC consumer keys in client JS)
  COMMERCE_BACKEND: 'supabase',
  WOOCOMMERCE_PROXY_URL: '',
  WOOCOMMERCE_STORE_URL: '',
};

/**
 * Resolves runtime configuration with strict precedence:
 * window.__KOVA_ENV__[key] -> fallback -> CONFIG_DEFAULTS[key].
 * @param {string} key
 * @param {unknown} [fallback]
 * @returns {string}
 */
export function getRuntimeConfig(key, fallback = undefined) {
  const defaultVal = fallback !== undefined ? fallback : CONFIG_DEFAULTS[key] ?? '';
  const value =
    runtimeEnv && typeof runtimeEnv[key] === 'string' ? runtimeEnv[key].trim() : '';
  return value || String(defaultVal ?? '');
}

function readRuntimeEnv(key, fallback = '') {
  return getRuntimeConfig(key, fallback);
}

function readPositiveNumberEnv(key, fallback) {
  const raw = runtimeEnv?.[key];
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readBooleanEnv(key, fallback = false) {
  const raw = runtimeEnv?.[key];
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'true' || clean === '1') return true;
    if (clean === 'false' || clean === '0') return false;
  }
  return fallback;
}

function buildFutureIsoTimestamp(daysFromNow) {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000).toISOString();
}

function normalizeSiteUrl(rawUrl, fallbackHost = '') {
  const cleanUrl = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (cleanUrl) return cleanUrl;
  const cleanHost = String(fallbackHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return cleanHost ? `https://${cleanHost}` : '';
}

function resolveCanonicalHost(siteUrl, explicitHost) {
  const cleanHost = String(explicitHost || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (cleanHost) return cleanHost;
  if (!siteUrl) return '';
  try {
    return new URL(siteUrl).host || '';
  } catch {
    return '';
  }
}

// [A3] Centralized FX rate & shipping thresholds (overridable via window.__KOVA_ENV__ or DB site_config)
const rawExchangeRateInr = readPositiveNumberEnv('EXCHANGE_RATE_INR', NaN);
export const EXCHANGE_RATE_INR = Number.isFinite(rawExchangeRateInr)
  ? rawExchangeRateInr
  : readPositiveNumberEnv('USD_TO_INR', CONFIG_DEFAULTS.EXCHANGE_RATE_INR);
export const USD_TO_INR = EXCHANGE_RATE_INR; // Fallback until live site_config loads
export const FREE_SHIPPING_THRESHOLD_USD = readPositiveNumberEnv(
  'FREE_SHIPPING_THRESHOLD_USD',
  CONFIG_DEFAULTS.FREE_SHIPPING_THRESHOLD_USD
);
export const FLAT_SHIPPING_USD = readPositiveNumberEnv(
  'FLAT_SHIPPING_USD',
  CONFIG_DEFAULTS.FLAT_SHIPPING_USD
);
export const SUPPORTED_CURRENCIES = ['INR'];

// [A5] Default site configuration (DB-driven via site_config in Phase B)
// Rolling fallback timestamp keeps Demo Mode active after 2026; set SALE_ENDS_AT to 'null' to disable.
const rawSaleEndsAt = runtimeEnv?.SALE_ENDS_AT;
const defaultSaleEndsAt =
  rawSaleEndsAt === null || rawSaleEndsAt === 'null'
    ? null
    : typeof rawSaleEndsAt === 'string' && rawSaleEndsAt.trim()
      ? rawSaleEndsAt.trim()
      : buildFutureIsoTimestamp(7);

export const SITE_CONFIG = {
  sale_ends_at: defaultSaleEndsAt,
  announcement: 'Free Express Shipping over {THRESHOLD} | Use code KOVA15 for 15% off',
  usd_to_inr: USD_TO_INR,
  free_shipping_threshold_usd: FREE_SHIPPING_THRESHOLD_USD,
  flat_shipping_usd: FLAT_SHIPPING_USD,
  image_upload_quality: 85,
};

/**
 * Converts admin WebP quality setting (50-100 integer or 0.5-1.0 float)
 * into a safe 0.5-1.0 decimal for HTMLCanvasElement.toBlob().
 * @param {number} value
 * @returns {number}
 */
export function normalizeImageUploadQuality(value = SITE_CONFIG.image_upload_quality) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.85;
  const normalized = num > 1 ? num / 100 : num;
  return Math.min(1, Math.max(0.5, normalized));
}

// [A4] INR-only payment methods (PCI-safe: hosted handoff or COD only)
export const PAYMENT_METHODS_BY_CURRENCY = {
  INR: [
    {
      id: 'razorpay',
      label: 'Razorpay (UPI / Card)',
      badge: 'Razorpay UPI & Card',
      description:
        'Pay via UPI, Card, or NetBanking in Razorpay Checkout after order verification.',
    },
    {
      id: 'cod',
      label: 'Cash on Delivery (COD)',
      badge: 'Cash / UPI on Delivery',
      description: 'Pay via cash or UPI when your order arrives at your shipping address.',
    },
  ],
};

/**
 * Returns supported payment methods (INR only).
 * @param {string} [_currency]
 */
export function getPaymentMethodsForCurrency(_currency) {
  return PAYMENT_METHODS_BY_CURRENCY.INR;
}

// [A6] Phase A local mock promo definitions (replaced by validate_promo_code RPC in Phase B)
const demoPromoExpiry = buildFutureIsoTimestamp(180);

export const LOCAL_PROMO_CODES = {
  KOVA15: {
    code: 'KOVA15',
    discount_percent: 15,
    min_order_usd: 0,
    active: true,
    expires_at: demoPromoExpiry,
  },
  SAVE20: {
    code: 'SAVE20',
    discount_percent: 20,
    min_order_usd: 150,
    active: true,
    expires_at: demoPromoExpiry,
  },
};

export const CATEGORIES = [
  {
    id: 'Electronics',
    title: 'Electronics',
    subtitle: 'Audio, desk & power',
    img: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80',
  },
  {
    id: 'Apparel',
    title: 'Apparel',
    subtitle: 'Merino, shells & footwear',
    img: 'https://images.unsplash.com/photo-1556821840-3a63f95609a7?auto=format&fit=crop&w=600&q=80',
  },
  {
    id: 'Home',
    title: 'Home & Living',
    subtitle: 'Coffee, air & ambiance',
    img: 'https://images.unsplash.com/photo-1517668808822-9ebb02f2a0e6?auto=format&fit=crop&w=600&q=80',
  },
  {
    id: 'Carry',
    title: 'Everyday Carry',
    subtitle: 'Packs & titanium gear',
    img: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=600&q=80',
  },
];

export const ORDER_STATUS_META = {
  pending: { label: 'Pending', badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  paid: { label: 'Paid', badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  shipped: { label: 'Shipped', badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300' },
  delivered: {
    label: 'Delivered',
    badgeClass: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
  },
  cancelled: { label: 'Cancelled', badgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300' },
  refunded: { label: 'Refunded', badgeClass: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300' },
};

export const ORDER_TIMELINE_STEPS = [
  { id: 'pending', label: 'Order Placed' },
  { id: 'paid', label: 'Confirmed' },
  { id: 'shipped', label: 'Dispatched' },
  { id: 'delivered', label: 'Delivered' },
];

export const COMMON_COUNTRIES = [
  'India',
  'United States',
  'United Kingdom',
  'Canada',
  'Singapore',
  'Japan',
  'Germany',
  'Australia',
  'United Arab Emirates',
  'France',
];

export const INDIAN_STATES = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
];

export const DEFAULT_COUNTRY_BY_CURRENCY = {
  INR: 'India',
};

// Phase B: Public Supabase configuration (HARD RULE 1 & 2 - static deployment; runtimeEnv takes precedence).
// Supply values via window.__KOVA_ENV__ (before module scripts) or leave blank for Demo Mode.
// NEVER commit service_role keys, database passwords, or payment/webhook secrets here.
export const SUPABASE_URL = readRuntimeEnv('SUPABASE_URL', CONFIG_DEFAULTS.SUPABASE_URL).replace(/\/+$/, '');
export const SUPABASE_ANON_KEY = readRuntimeEnv('SUPABASE_ANON_KEY', CONFIG_DEFAULTS.SUPABASE_ANON_KEY);
export const SUPPORT_EMAIL = readRuntimeEnv('SUPPORT_EMAIL', CONFIG_DEFAULTS.SUPPORT_EMAIL);

const rawCanonicalHost = readRuntimeEnv('CANONICAL_HOST', CONFIG_DEFAULTS.CANONICAL_HOST);
export const SITE_URL = normalizeSiteUrl(
  readRuntimeEnv('SITE_URL', CONFIG_DEFAULTS.SITE_URL),
  rawCanonicalHost
);
export const CANONICAL_HOST = resolveCanonicalHost(SITE_URL, rawCanonicalHost);

const rawRuntimeNodeEnv = String(
  runtimeEnv?.NODE_ENV ??
    (typeof globalThis !== 'undefined' ? globalThis.process?.env?.NODE_ENV : '') ??
    ''
)
  .trim()
  .toLowerCase();

export const COMMERCE_BACKEND = (() => {
  const raw = readRuntimeEnv('COMMERCE_BACKEND', CONFIG_DEFAULTS.COMMERCE_BACKEND).toLowerCase();
  return raw === 'woocommerce' ? 'woocommerce' : 'supabase';
})();
export const WOOCOMMERCE_PROXY_URL = readRuntimeEnv(
  'WOOCOMMERCE_PROXY_URL',
  CONFIG_DEFAULTS.WOOCOMMERCE_PROXY_URL
).replace(/\/+$/, '');
export const WOOCOMMERCE_STORE_URL = readRuntimeEnv(
  'WOOCOMMERCE_STORE_URL',
  CONFIG_DEFAULTS.WOOCOMMERCE_STORE_URL
).replace(/\/+$/, '');

export const IS_PRODUCTION_ENV =
  rawRuntimeNodeEnv === 'production' || readBooleanEnv('KOVA_PROD', CONFIG_DEFAULTS.KOVA_PROD);

export const IS_PRODUCTION_MISCONFIGURED = Boolean(
  IS_PRODUCTION_ENV &&
    (COMMERCE_BACKEND === 'woocommerce'
      ? !WOOCOMMERCE_PROXY_URL || /REPLACE_ME|YOUR[-_]/i.test(WOOCOMMERCE_PROXY_URL)
      : !SUPABASE_URL ||
        !SUPABASE_ANON_KEY ||
        /REPLACE_ME|YOUR[-_]PROJECT/i.test(SUPABASE_URL) ||
        /REPLACE_ME|YOUR[-_]/i.test(SUPABASE_ANON_KEY))
);

// Optional bot-protection & Edge checkout settings (configured via window.__KOVA_ENV__)
const SUPPORTED_CAPTCHA_PROVIDERS = new Set(['turnstile', 'hcaptcha']);
const rawCaptchaProvider = readRuntimeEnv('CAPTCHA_PROVIDER', '').toLowerCase();

export const CAPTCHA_PROVIDER = SUPPORTED_CAPTCHA_PROVIDERS.has(rawCaptchaProvider)
  ? rawCaptchaProvider
  : '';

export const CAPTCHA_SITE_KEY =
  readRuntimeEnv('CAPTCHA_SITE_KEY', '') ||
  readRuntimeEnv('TURNSTILE_SITE_KEY', '') ||
  readRuntimeEnv('HCAPTCHA_SITE_KEY', '');

const hasConfiguredSupabase = Boolean(
  COMMERCE_BACKEND !== 'woocommerce' &&
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    !/REPLACE_ME|YOUR[-_]PROJECT/i.test(SUPABASE_URL) &&
    !/REPLACE_ME|YOUR[-_]/i.test(SUPABASE_ANON_KEY)
);

export const USE_CHECKOUT_EDGE_FUNCTION = readBooleanEnv(
  'USE_CHECKOUT_EDGE_FUNCTION',
  hasConfiguredSupabase
);

// Keep false until create-payment-session and payment-webhook Edge Functions are built & deployed (SETUP.md Step 7).
export const PAYMENTS_ONLINE_ENABLED = readBooleanEnv(
  'PAYMENTS_ONLINE_ENABLED',
  CONFIG_DEFAULTS.PAYMENTS_ONLINE_ENABLED
);
