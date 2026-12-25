/**
 * KOVA Application State Store (Phase A — Local Catalog & Mock Orders)
 *
 * Manages products, cart, wishlist, filters, currency, site config,
 * and Phase A mock order persistence (no currency arithmetic here).
 */

import {
  CAPTCHA_PROVIDER,
  CAPTCHA_SITE_KEY,
  DEFAULT_COUNTRY_BY_CURRENCY,
  IS_PRODUCTION_MISCONFIGURED,
  LOCAL_PROMO_CODES,
  PAYMENTS_ONLINE_ENABLED,
  SITE_CONFIG,
  SUPPORT_EMAIL,
  SUPPORTED_CURRENCIES,
  USD_TO_INR,
  USE_CHECKOUT_EDGE_FUNCTION,
  WOOCOMMERCE_STORE_URL,
} from './config.js';
import {
  COD_MAX_ORDER_USD,
  buildProductSearchText,
  calculateCartTotals,
  computeDynamicPriceCeilingUsd,
  computeExactDisplayTotal,
  escapeRegExp,
  formatDisplayAmount,
  formatMoney,
  getEffectivePriceUsd,
  getSavingsPercent,
  getVariantCompareAtPriceUsd,
  getVariantSavingsUsd,
  isIndiaShippingCountry,
  isProductOnSale,
  isValidEmail,
  isValidPhone,
  normalizeEmail,
  normalizePaymentMethod,
  resolveFxRate,
  roundMoney,
  safeNumber,
  sanitizeImageUrl,
} from './utils.js';
import {
  NORMALIZED_SUPABASE_ANON_KEY,
  NORMALIZED_SUPABASE_URL,
  isSupabaseConfigured,
  isSupabaseSdkUnavailable,
  supabase,
} from './supabase-client.js';
import {
  fetchWooConfig,
  fetchWooProducts,
  isWooCommerceConfigured,
  isWooCommerceSelected,
  lookupWooOrder,
  mapKovaOrderToWooPayload,
  quoteWooCart,
  submitWooOrder,
  submitWooRestock,
  subscribeWooNewsletter,
  validateWooPromo,
} from './woocommerce-client.js';

// Phase A seed — used as fallback when loadProducts() fails or Supabase is unconfigured.
export const INITIAL_PRODUCTS = [
  {
    id: 'kv-el-01',
    sku: 'KV-EL-01',
    slug: 'studio-anc-wireless-headphones',
    title: 'Studio ANC Wireless Headphones',
    category: 'Electronics',
    price_usd: 349.0,
    sale_price_usd: 289.0,
    on_sale: true,
    stock: 18,
    rating: 4.9,
    reviews: 312,
    badge: 'Bestseller',
    image_url: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Obsidian Black', hex: '#18181B' },
      { name: 'Warm Sand', hex: '#D6CFC2' },
      { name: 'Slate Silver', hex: '#94A3B8' },
    ],
    options: ['Standard', 'Studio Pro (+DAC)'],
    description:
      'Precision-tuned 40mm beryllium drivers with adaptive 45dB active noise cancellation and 42-hour battery life.',
    specs: [
      'Adaptive 45dB Hybrid ANC',
      '42-Hour Battery + USB-C Fast Charge',
      'Multipoint Bluetooth 5.3 & Lossless USB',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-el-02',
    sku: 'KV-EL-02',
    slug: 'low-profile-mechanical-keyboard',
    title: 'Low-Profile Mechanical Keyboard',
    category: 'Electronics',
    price_usd: 179.0,
    sale_price_usd: null,
    on_sale: false,
    stock: 14,
    rating: 4.8,
    reviews: 184,
    badge: 'New',
    image_url: 'https://images.unsplash.com/photo-1595225476474-87563907a212?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Anodized Charcoal', hex: '#27272A' },
      { name: 'Chalk White', hex: '#F4F4F0' },
    ],
    options: ['Tactile Brown', 'Linear Red'],
    description:
      'Ultra-slim CNC-machined 75% aluminum chassis with gasket-mounted hot-swappable low-profile switches.',
    specs: [
      'CNC 6063 Aluminum Frame',
      'Tri-Mode: 2.4GHz, BT 5.1, USB-C',
      'Mac & Windows Keycaps Included',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-el-03',
    sku: 'KV-EL-03',
    slug: 'architectural-smart-desk-lamp',
    title: 'Architectural Smart Desk Lamp',
    category: 'Electronics',
    price_usd: 159.0,
    sale_price_usd: 129.0,
    on_sale: true,
    stock: 5,
    rating: 4.7,
    reviews: 96,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1534073828943-f801091bb18c?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Matte Black', hex: '#111111' },
      { name: 'Brushed Brass', hex: '#B89B5E' },
    ],
    options: ['Standard Base', 'Desk Clamp'],
    description:
      'Cantilevered aluminum task lighting with CRI 97+ museum-grade LEDs and seamless rotary dimming.',
    specs: [
      'CRI 97+ Zero-Flicker LED',
      '2700K–6500K Tunable Color Temp',
      'Integrated 15W Qi2 Wireless Pad',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-el-04',
    sku: 'KV-EL-04',
    slug: '100w-gan-usb-c-charger',
    title: '100W GaN USB-C Charger',
    category: 'Electronics',
    price_usd: 68.0,
    sale_price_usd: null,
    on_sale: false,
    stock: 32,
    rating: 4.9,
    reviews: 420,
    badge: 'Bestseller',
    image_url: 'https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Graphite', hex: '#3F3F46' },
      { name: 'Ceramic White', hex: '#EFEFED' },
    ],
    options: ['US/IN Plug', 'Global Travel Kit'],
    description:
      'Pocket-sized 4-port Gallium Nitride power brick capable of fast-charging two laptops simultaneously.',
    specs: [
      '3x USB-C PD 3.1 + 1x USB-A',
      'ThermalShield Real-Time Cooling',
      '45% Smaller Than Stock Bricks',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-ap-01',
    sku: 'KV-AP-01',
    slug: 'heavyweight-merino-hoodie',
    title: 'Heavyweight Merino Hoodie',
    category: 'Apparel',
    price_usd: 175.0,
    sale_price_usd: 145.0,
    on_sale: true,
    stock: 16,
    rating: 4.8,
    reviews: 152,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1556821840-3a63f95609a7?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Heather Ash', hex: '#A1A1AA' },
      { name: 'Deep Ink', hex: '#18181B' },
      { name: 'Moss Olive', hex: '#4B5546' },
    ],
    options: ['S', 'M', 'L', 'XL'],
    description:
      '420gsm Australian merino-cotton double-knit fleece with a structured drop-shoulder silhouette.',
    specs: [
      '420gsm Merino-Cotton Loopback',
      'Naturally Odor & Wrinkle Resistant',
      'Double-Lined Structured Hood',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-ap-02',
    sku: 'KV-AP-02',
    slug: 'weatherproof-technical-shell-jacket',
    title: 'Weatherproof Technical Shell Jacket',
    category: 'Apparel',
    price_usd: 265.0,
    sale_price_usd: null,
    on_sale: false,
    stock: 3,
    rating: 4.9,
    reviews: 88,
    badge: 'Limited',
    image_url: 'https://images.unsplash.com/photo-1591047139829-d91aecb6caea?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Carbon Black', hex: '#141416' },
      { name: 'Storm Slate', hex: '#475569' },
    ],
    options: ['S', 'M', 'L', 'XL'],
    description:
      '3-layer breathable waterproof membrane with taped seams and AquaGuard zippers for urban downpours.',
    specs: [
      '20,000mm Waterproof Rating',
      'YKK AquaGuard Sealed Zippers',
      'Packable Into Internal Chest Pocket',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-ap-03',
    sku: 'KV-AP-03',
    slug: 'minimalist-court-leather-sneakers',
    title: 'Minimalist Court Leather Sneakers',
    category: 'Apparel',
    price_usd: 220.0,
    sale_price_usd: 185.0,
    on_sale: true,
    stock: 11,
    rating: 4.7,
    reviews: 210,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1549298916-b41d501d3772?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Triple White', hex: '#F5F5F4' },
      { name: 'Obsidian', hex: '#1C1917' },
      { name: 'Warm Clay', hex: '#C2A890' },
    ],
    options: ['UK 7', 'UK 8', 'UK 9', 'UK 10'],
    description:
      'Hand-stitched full-grain Italian nappa leather upper resting on a cushioned Margom natural rubber cupsole.',
    specs: [
      'Full-Grain LWG Certified Leather',
      'Ortholite Cushioning Footbed',
      'Waxed Cotton Laces',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-hm-01',
    sku: 'KV-HM-01',
    slug: 'precision-pour-over-coffee-set',
    title: 'Precision Pour-Over Coffee Set',
    category: 'Home',
    price_usd: 94.0,
    sale_price_usd: null,
    on_sale: false,
    stock: 22,
    rating: 4.9,
    reviews: 167,
    badge: 'New',
    image_url: 'https://images.unsplash.com/photo-1517668808822-9ebb02f2a0e6?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Matte Obsidian', hex: '#18181B' },
      { name: 'Porcelain', hex: '#E7E5E4' },
    ],
    options: ['600ml Carafe', '900ml Carafe'],
    description:
      'Double-walled borosilicate glass server paired with a ribbed ceramic dripper for clean, balanced extraction.',
    specs: [
      'Thermal Borosilicate Glass',
      'Ribbed Ceramic Cone Dripper',
      'Includes 40 Unbleached Filters',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-hm-02',
    sku: 'KV-HM-02',
    slug: 'matte-ceramic-aroma-diffuser',
    title: 'Matte Ceramic Aroma Diffuser',
    category: 'Home',
    price_usd: 95.0,
    sale_price_usd: 78.0,
    on_sale: true,
    stock: 0,
    rating: 4.6,
    reviews: 134,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1602928321679-560bb453f190?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Stone White', hex: '#EAE8E3' },
      { name: 'Terracotta', hex: '#C86D51' },
      { name: 'Charcoal', hex: '#292524' },
    ],
    options: ['Diffuser Only', '+ Cedarwood Oil'],
    description:
      'Hand-finished stoneware ultrasonic diffuser that scents up to 500 sq ft with whisper-quiet mist.',
    specs: [
      'Hand-Finished Matte Stoneware',
      '4-Hour Continuous / 8-Hour Intermittent',
      'Auto Shut-Off Safety Sensor',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-hm-03',
    sku: 'KV-HM-03',
    slug: 'hepa-smart-air-purifier',
    title: 'HEPA Smart Air Purifier',
    category: 'Home',
    price_usd: 279.0,
    sale_price_usd: 239.0,
    on_sale: true,
    stock: 9,
    rating: 4.8,
    reviews: 109,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1585771724684-38269d6639fd?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Nordic White', hex: '#F4F4F5' },
      { name: 'Matte Graphite', hex: '#27272A' },
    ],
    options: ['Standard (500 sq ft)', 'Pro (900 sq ft)'],
    description:
      'Cylindrical 360° intake purifier with medical-grade H13 True HEPA and activated carbon filtration.',
    specs: [
      'Captures 99.97% of 0.3µm Particles',
      '21dB Whisper Sleep Mode',
      'Real-Time PM2.5 Laser Sensor',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-cr-01',
    sku: 'KV-CR-01',
    slug: 'ballistic-tech-daypack',
    title: 'Ballistic Tech Daypack',
    category: 'Carry',
    price_usd: 189.0,
    sale_price_usd: null,
    on_sale: false,
    stock: 20,
    rating: 4.9,
    reviews: 276,
    badge: 'Bestseller',
    image_url: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Ballistic Black', hex: '#111111' },
      { name: 'Ranger Olive', hex: '#3F4A3C' },
    ],
    options: ['20L Compact', '26L Travel'],
    description:
      '1680D Cordura ballistic nylon pack with suspended 16" laptop vault, magnetic sternum strap, and luggage pass-through.',
    specs: [
      '1680D Waterproof Cordura Nylon',
      'Suspended 16" Laptop Compartment',
      'Hidden Passport & AirTag Pocket',
    ],
    is_bundle: false,
    active: true,
  },
  {
    id: 'kv-cr-02',
    sku: 'KV-CR-02',
    slug: 'titanium-vacuum-flask',
    title: 'Titanium Vacuum Flask',
    category: 'Carry',
    price_usd: 62.0,
    sale_price_usd: 50.0,
    on_sale: true,
    stock: 27,
    rating: 4.8,
    reviews: 198,
    badge: 'Sale',
    image_url: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Raw Titanium', hex: '#9CA3AF' },
      { name: 'Matte Black', hex: '#18181B' },
      { name: 'Vermilion', hex: '#FF4D1C' },
    ],
    options: ['500ml', '750ml'],
    description:
      'Featherweight Grade-1 titanium vacuum flask that leaves zero metallic aftertaste and keeps drinks cold for 24h.',
    specs: [
      'Pure Grade-1 Titanium Interior',
      '24h Cold / 12h Hot Insulation',
      'Leakproof Silicone-Sealed Cap',
    ],
    is_bundle: false,
    active: true,
  },
  // [A7] Verified bundle product row kept unified with catalog, cart, and server-side checkout
  {
    id: 'kv-bd-01',
    sku: 'KV-BD-01',
    slug: 'work-and-travel-kit',
    title: 'Work & Travel Kit',
    category: 'Carry',
    price_usd: 528.0,
    sale_price_usd: 422.4,
    on_sale: true,
    stock: 8,
    rating: 4.9,
    reviews: 64,
    badge: 'Bundle',
    image_url: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=800&q=80',
    colors: [
      { name: 'Obsidian Set', hex: '#111111' },
      { name: 'Olive & Sand', hex: '#3F4A3C' },
    ],
    options: ['20L Daypack + 500ml Flask', '26L Travel + 750ml Flask'],
    description:
      'Curated deep-work and transit set combining the Studio ANC Wireless Headphones, Ballistic Tech Daypack, and Titanium Vacuum Flask at 20% bundle savings.',
    specs: [
      'Studio ANC Wireless Headphones',
      'Ballistic Tech Daypack',
      'Titanium Vacuum Flask',
    ],
    is_bundle: true,
    active: true,
  },
];

// Phase B: real orders live in Postgres; mock order demo aligns with Guest Order Lookup helper in Phase A offline mode.
const SEEDED_MOCK_ORDERS = [
  {
    order_number: 'KOVA-20261213-1042',
    customer_name: 'Aarav Mehta',
    customer_email: 'demo@kova.store',
    customer_phone: '+91 98765 43210',
    shipping_address: {
      address: '402 Pali Hill, Bandra West',
      city: 'Mumbai',
      postal: '400050',
      country: 'India',
    },
    payment_method: 'cod',
    display_currency: 'INR',
    exchange_rate_snapshot: USD_TO_INR,
    subtotal_usd: 339.0,
    discount_usd: 50.85,
    shipping_usd: 0.0,
    total_usd: 288.15,
    display_total: roundMoney(288.15 * USD_TO_INR),
    promo_code: 'KOVA15',
    status: 'shipped',
    tracking_carrier: 'Blue Dart Express',
    tracking_number: 'BD802419351IN',
    items_json: [
      {
        product_id: 'kv-el-01',
        sku: 'KV-EL-01',
        title: 'Studio ANC Wireless Headphones',
        variant: 'Obsidian Black / Standard',
        qty: 1,
        unit_price_usd: 289.0,
        line_total_usd: 289.0,
      },
      {
        product_id: 'kv-cr-02',
        sku: 'KV-CR-02',
        title: 'Titanium Vacuum Flask',
        variant: 'Raw Titanium / 500ml',
        qty: 1,
        unit_price_usd: 50.0,
        line_total_usd: 50.0,
      },
    ],
    created_at: '2026-12-13T10:30:00.000Z',
  },
];

function safeReadStorage(key, fallback, storageType = 'local') {
  try {
    const store = storageType === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    if (!store) return fallback;
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteStorage(key, value, storageType = 'local') {
  try {
    const store = storageType === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    if (!store) return;
    if (value === null || value === undefined) {
      store.removeItem(key);
      return;
    }
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function safeReadString(key, fallback, storageType = 'local') {
  try {
    const store = storageType === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    if (!store) return fallback;
    const val = store.getItem(key);
    return val !== null ? val : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteString(key, value, storageType = 'local') {
  try {
    const store = storageType === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    if (!store) return;
    store.setItem(key, value);
  } catch {
    // Ignore storage quota errors
  }
}

function resolveInitialTheme() {
  const stored = safeReadString('kova_theme', '');
  if (stored === 'dark' || stored === 'light') return stored;
  try {
    if (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return 'light';
}

const initialCurrencyRaw = safeReadString('kova_currency', 'INR');
const initialCurrency = SUPPORTED_CURRENCIES.includes(initialCurrencyRaw) ? initialCurrencyRaw : 'INR';
const initialTheme = resolveInitialTheme();
const storedDraft = safeReadStorage('kova_checkout_draft', null, 'session');

export function getTotalProductStock(product) {
  if (!product) return 0;
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    return product.variants.reduce(
      (sum, v) => sum + Math.max(0, Math.floor(safeNumber(v?.stock, 0))),
      0
    );
  }
  return Math.max(0, Math.floor(safeNumber(product.stock, 0)));
}

function buildSeededVariantsForProduct(product) {
  const colors = Array.isArray(product?.colors) && product.colors.length > 0
    ? product.colors
    : [{ name: 'Default', hex: '#18181B' }];
  const options = Array.isArray(product?.options) && product.options.length > 0
    ? product.options
    : ['Standard'];

  const uniqueColors = [];
  const seenColor = new Set();
  for (const c of colors) {
    const name = String(c?.name || 'Default').trim() || 'Default';
    const key = name.toLowerCase();
    if (!seenColor.has(key)) {
      seenColor.add(key);
      uniqueColors.push(name);
    }
  }

  const uniqueOptions = [];
  const seenOpt = new Set();
  for (const o of options) {
    const name = String(o || 'Standard').trim() || 'Standard';
    const key = name.toLowerCase();
    if (!seenOpt.has(key)) {
      seenOpt.add(key);
      uniqueOptions.push(name);
    }
  }

  const combos = [];
  for (const color of uniqueColors) {
    for (const option of uniqueOptions) {
      combos.push({ color, option });
    }
  }

  const hasSale =
    Boolean(product?.on_sale) &&
    product?.sale_price_usd !== null &&
    product?.sale_price_usd !== undefined &&
    safeNumber(product.sale_price_usd, NaN) >= 0 &&
    safeNumber(product.sale_price_usd, NaN) < safeNumber(product?.price_usd, 0);
  const unitPrice = hasSale ? roundMoney(product.sale_price_usd) : roundMoney(product?.price_usd || 0);
  const compareAt = hasSale ? roundMoney(product?.price_usd || 0) : null;
  const totalStock = Math.max(0, Math.floor(safeNumber(product?.stock, 0)));
  const count = Math.max(1, combos.length);
  const baseQty = Math.floor(totalStock / count);
  const rem = totalStock % count;
  const skuPref = String(product?.sku || '').trim().toUpperCase();

  return combos.map((combo, idx) => ({
    id: null,
    product_id: String(product?.id || ''),
    color: combo.color,
    option: combo.option,
    price_usd: unitPrice,
    compare_at_price_usd: compareAt,
    image_url: null,
    stock: baseQty + (idx < rem ? 1 : 0),
    sku: skuPref ? `${skuPref}-V${String(idx + 1).padStart(2, '0')}` : '',
  }));
}

function hydrateLocalProduct(product) {
  const variants =
    Array.isArray(product?.variants) && product.variants.length > 0
      ? product.variants.map((v) => normalizeVariantRow(v, String(product.id)))
      : buildSeededVariantsForProduct(product);
  return {
    ...product,
    variants,
    stock: variants.reduce((sum, v) => sum + v.stock, 0),
    on_sale: variants.some((v) => getVariantSavingsUsd(v) > 0),
  };
}

const INITIAL_HYDRATED_PRODUCTS = INITIAL_PRODUCTS.map(hydrateLocalProduct);

export const MAX_DISTINCT_CART_PRODUCTS = 50;
export const MAX_QTY_PER_PRODUCT = 100;

export function isOnlineCheckoutEnabledForStore() {
  if (isWooCommerceSelected()) {
    return isWooCommerceConfigured();
  }
  return !isSupabaseConfigured || !supabase || PAYMENTS_ONLINE_ENABLED;
}

export const state = {
  currency: initialCurrency,
  theme: initialTheme,
  dismissedAnnouncementText: safeReadString('kova_dismissed_announcement', '', 'session'),
  siteConfig: { ...SITE_CONFIG },
  products: INITIAL_HYDRATED_PRODUCTS.map((p) => ({
    ...p,
    variants: p.variants.map((v) => ({ ...v })),
  })),
  catalogLoading: false,
  catalogSource: isWooCommerceConfigured() || isSupabaseConfigured ? 'loading' : 'local',
  catalogError: null,
  category: 'All',
  search: '',
  priceCeiling: computeDynamicPriceCeilingUsd(INITIAL_HYDRATED_PRODUCTS),
  maxPriceUSD: computeDynamicPriceCeilingUsd(INITIAL_HYDRATED_PRODUCTS).max,
  saleOnly: false,
  inStockOnly: false,
  sort: 'featured',
  activeColors: {},
  cart: [],
  wishlist: [],
  recentlyViewed: [],
  promo: null, // [A6] Single promo object or null
  promoCodes: [], // Active quick-apply promo codes discovered from config / validate_promo_code RPC
  serverQuote: null,
  cartWarnings: [],
  checkout: {
    step: 1,
    paymentMethod: normalizePaymentMethod(
      '',
      initialCurrency,
      storedDraft?.country || DEFAULT_COUNTRY_BY_CURRENCY[initialCurrency] || 'India',
      { onlineEnabled: isOnlineCheckoutEnabledForStore() }
    ),
    attemptIdempotencyKey: null,
    captchaToken: '',
    form: {
      name: storedDraft?.name || '',
      email: storedDraft?.email || '',
      phone: storedDraft?.phone || '',
      address: storedDraft?.address || '',
      city: storedDraft?.city || '',
      state: storedDraft?.state || '',
      postal: storedDraft?.postal || '',
      country: storedDraft?.country || DEFAULT_COUNTRY_BY_CURRENCY[initialCurrency] || 'India',
    },
    lastOrder: null,
  },
  mockOrders: [...SEEDED_MOCK_ORDERS],
  recentOrders: safeReadStorage('kova_recent_orders', [], 'session'),
};

function sanitizeStoredPromo(rawPromo) {
  if (!rawPromo || typeof rawPromo !== 'object' || !rawPromo.code) return null;
  const code = String(rawPromo.code).trim().toUpperCase();
  const discountPercent = safeNumber(rawPromo.discount_percent, 0);
  const minOrderUsd = Math.max(0, safeNumber(rawPromo.min_order_usd, 0));
  if (!code || discountPercent <= 0 || discountPercent > 100) return null;
  return {
    code,
    discount_percent: discountPercent,
    min_order_usd: minOrderUsd,
    active: true,
    expires_at: rawPromo.expires_at || null,
  };
}

/**
 * Reconciles cart, wishlist, recently-viewed, and promo state against the currently
 * loaded catalog without prematurely wiping storage before remote products arrive.
 * @param {{ rawCart?: Array, rawWishlist?: Array, rawRecent?: Array, rawPromo?: object|null, persist?: boolean }} [opts]
 * @returns {{ adjustments: string[] }}
 */
export function reconcileCatalogCollections({
  rawCart = state.cart,
  rawWishlist = state.wishlist,
  rawRecent = state.recentlyViewed,
  rawPromo = state.promo,
  persist = true,
} = {}) {
  const adjustments = [];
  state.serverQuote = null;
  const activeIds = new Set(getActiveProducts().map((p) => p.id));

  state.products.forEach((p) => {
    if (!(p.id in state.activeColors)) {
      state.activeColors[p.id] = 0;
    }
  });

  if (Array.isArray(rawWishlist)) {
    const seenWish = new Set();
    state.wishlist = rawWishlist.filter((id) => {
      if (typeof id !== 'string' || !activeIds.has(id) || seenWish.has(id)) return false;
      seenWish.add(id);
      return true;
    });
  }

  if (Array.isArray(rawRecent)) {
    const seenRecent = new Set();
    state.recentlyViewed = rawRecent
      .filter((id) => {
        if (typeof id !== 'string' || !activeIds.has(id) || seenRecent.has(id)) return false;
        seenRecent.add(id);
        return true;
      })
      .slice(0, 6);
  }

  if (Array.isArray(rawCart)) {
    const sanitized = [];
    for (const item of rawCart) {
      if (!item || typeof item !== 'object') continue;
      const prod = getProductById(item.id);
      if (!prod || prod.active === false) {
        if (item.title) adjustments.push(`Removed unavailable item: ${item.title}`);
        continue;
      }
      if (getTotalProductStock(prod) <= 0) {
        adjustments.push(`Removed out-of-stock item: ${prod.title}`);
        continue;
      }

      let parsedColor = item.color ? String(item.color) : '';
      let parsedOption = item.option ? String(item.option) : '';
      if ((!parsedColor || !parsedOption) && item.variant) {
        const str = String(item.variant);
        const sepIdx = str.indexOf(' / ');
        if (sepIdx !== -1) {
          if (!parsedColor) parsedColor = str.slice(0, sepIdx).trim();
          if (!parsedOption) parsedOption = str.slice(sepIdx + 3).trim();
        } else {
          if (!parsedColor) parsedColor = 'Default';
          if (!parsedOption) parsedOption = str.trim() || 'Standard';
        }
      }

      let matchedVariant = null;
      if (Array.isArray(prod.variants) && prod.variants.length > 0) {
        if (item.variant_id) {
          matchedVariant = prod.variants.find((v) => v.id === item.variant_id) || null;
        }
        if (!matchedVariant && parsedColor && parsedOption) {
          matchedVariant = getProductVariant(prod, parsedColor, parsedOption);
        }
        if (!matchedVariant && prod.variants.length === 1) {
          matchedVariant = prod.variants[0];
        }
        if (!matchedVariant) {
          adjustments.push(`Removed unavailable variation of ${prod.title}.`);
          continue;
        }
        if (matchedVariant.stock <= 0) {
          adjustments.push(`Removed out-of-stock variation: ${prod.title} (${matchedVariant.color} / ${matchedVariant.option})`);
          continue;
        }
      } else {
        matchedVariant = getProductVariant(prod, parsedColor, parsedOption);
      }

      const canonicalColor = matchedVariant?.color || parsedColor || 'Default';
      const canonicalOption = matchedVariant?.option || parsedOption || 'Standard';
      // Always regenerate canonical cart key rather than reusing stale item.key values
      const itemKey = `${prod.id}__${canonicalColor}__${canonicalOption}`;

      const distinctProductIds = new Set(sanitized.map((x) => x.id));
      if (!distinctProductIds.has(prod.id) && distinctProductIds.size >= MAX_DISTINCT_CART_PRODUCTS) {
        adjustments.push(`Maximum ${MAX_DISTINCT_CART_PRODUCTS} distinct products allowed per order — skipped ${prod.title}.`);
        continue;
      }

      const prodQtyUsed = sanitized
        .filter((x) => x.id === prod.id)
        .reduce((s, x) => s + x.qty, 0);
      const maxByProductLimit = Math.max(0, MAX_QTY_PER_PRODUCT - prodQtyUsed);

      const usedElsewhere =
        Array.isArray(prod.variants) && prod.variants.length > 0
          ? sanitized
              .filter(
                (x) =>
                  x.id === prod.id &&
                  ((matchedVariant.id && x.variant_id === matchedVariant.id) ||
                    (x.color?.toLowerCase() === canonicalColor.toLowerCase() &&
                      x.option?.toLowerCase() === canonicalOption.toLowerCase()))
              )
              .reduce((s, x) => s + x.qty, 0)
          : prodQtyUsed;

      const stockCap = matchedVariant ? matchedVariant.stock : prod.stock;
      const maxByStock = Math.max(0, stockCap - usedElsewhere);
      const maxAllowed = Math.min(maxByStock, maxByProductLimit);
      const requestedQty = Math.max(1, Math.floor(safeNumber(item.qty, 1)));
      const qty = Math.min(maxAllowed, requestedQty);
      if (qty <= 0) {
        adjustments.push(
          maxByProductLimit <= 0
            ? `Maximum quantity per product is ${MAX_QTY_PER_PRODUCT} — removed extra ${prod.title}.`
            : `Adjusted cart for ${prod.title} due to stock limits.`
        );
        continue;
      }
      if (qty < requestedQty) {
        adjustments.push(
          maxByProductLimit < requestedQty && maxByProductLimit <= maxByStock
            ? `Maximum quantity per product is ${MAX_QTY_PER_PRODUCT} — adjusted ${prod.title}.`
            : `${prod.title} quantity adjusted to available stock (${usedElsewhere + qty}).`
        );
      }

      const existingEntry = sanitized.find((x) => x.key === itemKey);
      const effectivePriceUsd = matchedVariant ? roundMoney(matchedVariant.price_usd) : getEffectivePriceUsd(prod);
      const compareAtUsd = matchedVariant ? getVariantCompareAtPriceUsd(matchedVariant) : null;
      const imageUrl = matchedVariant?.image_url || prod.image_url;

      if (existingEntry) {
        existingEntry.qty += qty;
        existingEntry.variant_id = matchedVariant?.id || null;
        existingEntry.sku = matchedVariant?.sku || prod.sku;
        existingEntry.effective_price_usd = effectivePriceUsd;
        existingEntry.compare_at_price_usd = compareAtUsd;
        existingEntry.image_url = imageUrl;
      } else {
        sanitized.push({
          key: itemKey,
          id: prod.id,
          variant_id: matchedVariant?.id || null,
          color: canonicalColor,
          option: canonicalOption,
          sku: matchedVariant?.sku || prod.sku,
          title: prod.title,
          variant: `${canonicalColor} / ${canonicalOption}`,
          effective_price_usd: effectivePriceUsd,
          compare_at_price_usd: compareAtUsd,
          image_url: imageUrl,
          qty,
        });
      }
    }
    state.cart = sanitized;
  }

  state.promo = sanitizeStoredPromo(rawPromo);
  if (state.promo && !isWooCommerceSelected() && !isSupabaseConfigured) {
    const localDef = LOCAL_PROMO_CODES[state.promo.code];
    if (!localDef || !localDef.active || (localDef.expires_at && Date.parse(localDef.expires_at) <= Date.now())) {
      adjustments.push(`Promo code "${state.promo.code}" is invalid or expired and was removed.`);
      state.promo = null;
    } else {
      state.promo = { ...localDef };
    }
  }
  const promoNotice = revalidateActivePromo();
  if (promoNotice) adjustments.push(promoNotice);
  state.cartWarnings = [...new Set(adjustments)];

  if (persist) {
    persistState();
  }
  return { adjustments };
}

function initStoreCollections() {
  const storedWishlist = safeReadStorage('kova_wishlist', []);
  const storedCart = safeReadStorage('kova_cart', []);
  const storedRecent = safeReadStorage('kova_recently_viewed', []);
  const storedPromo = safeReadStorage('kova_promo', null);

  // When a remote backend (WooCommerce or Supabase) is configured, keep raw storage untouched until loadProducts() resolves
  reconcileCatalogCollections({
    rawCart: storedCart,
    rawWishlist: storedWishlist,
    rawRecent: storedRecent,
    rawPromo: storedPromo,
    persist: !(isWooCommerceConfigured() || isSupabaseConfigured),
  });

  const storedOrders = safeReadStorage('kova_mock_orders', [], 'session');
  if (Array.isArray(storedOrders) && storedOrders.length > 0) {
    const seen = new Set(state.mockOrders.map((o) => o.order_number));
    for (const o of storedOrders) {
      if (o && o.order_number && !seen.has(o.order_number)) {
        state.mockOrders.push(o);
        seen.add(o.order_number);
      }
    }
  }

  if (!Array.isArray(state.recentOrders)) {
    state.recentOrders = [];
  }
}

initStoreCollections();

export function persistState() {
  safeWriteStorage('kova_cart', state.cart);
  safeWriteStorage('kova_wishlist', state.wishlist);
  safeWriteStorage('kova_recently_viewed', state.recentlyViewed);
  safeWriteStorage('kova_promo', state.promo);
  safeWriteString('kova_currency', state.currency);
  safeWriteString('kova_theme', state.theme);
}

function generateCheckoutIdempotencyKey() {
  try {
    if (typeof globalThis?.crypto?.randomUUID === 'function') {
      return `kova_${globalThis.crypto.randomUUID()}`;
    }
    if (typeof globalThis?.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `kova_${hex}`;
    }
  } catch {
    // Fallback below
  }
  return `kova_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

export function getOrCreateCheckoutIdempotencyKey() {
  if (!state.checkout.attemptIdempotencyKey) {
    state.checkout.attemptIdempotencyKey = generateCheckoutIdempotencyKey();
  }
  return state.checkout.attemptIdempotencyKey;
}

const consumedCaptchaTokens = new Set();

export function clearCheckoutCaptchaToken() {
  state.checkout.captchaToken = '';
}

export function hasConsumedCaptchaToken(token) {
  const clean = String(token || '').trim();
  return Boolean(clean && consumedCaptchaTokens.has(clean));
}

export function consumeCheckoutCaptchaToken() {
  const token = String(state.checkout.captchaToken || '').trim();
  state.checkout.captchaToken = '';
  if (!token) return '';
  if (consumedCaptchaTokens.has(token)) {
    console.warn('[KOVA] Blocked attempted reuse of an already-submitted CAPTCHA token.');
    return null;
  }
  consumedCaptchaTokens.add(token);
  if (consumedCaptchaTokens.size > 100) {
    const oldest = consumedCaptchaTokens.values().next().value;
    if (oldest !== undefined) consumedCaptchaTokens.delete(oldest);
  }
  return token;
}

export function resetCheckoutAttemptState() {
  state.checkout.attemptIdempotencyKey = null;
  state.checkout.captchaToken = '';
}

export function saveCheckoutDraft() {
  state.checkout.attemptIdempotencyKey = null;
  safeWriteStorage('kova_checkout_draft', state.checkout.form, 'session');
}

export function clearCheckoutDraft() {
  state.checkout.form = {
    name: '',
    email: '',
    phone: '',
    address: '',
    city: '',
    state: '',
    postal: '',
    country: DEFAULT_COUNTRY_BY_CURRENCY[state.currency] || 'India',
  };
  safeWriteStorage('kova_checkout_draft', null, 'session');
}

export function dismissAnnouncement(rawText = state.siteConfig?.announcement) {
  const clean = String(rawText || '').trim();
  state.dismissedAnnouncementText = clean;
  safeWriteString('kova_dismissed_announcement', clean, 'session');
}

export function isAnnouncementDismissed() {
  const current = String(state.siteConfig?.announcement || '').trim();
  if (!current) return true;
  return Boolean(state.dismissedAnnouncementText) && state.dismissedAnnouncementText === current;
}

export function recordRecentlyViewed(productId) {
  const prod = getProductById(productId);
  if (!prod || prod.active === false) return;
  state.recentlyViewed = [productId, ...state.recentlyViewed.filter((id) => id !== productId)].slice(0, 6);
  persistState();
}

function recordRecentOrder(order) {
  if (!order || !order.order_number) return;
  const entry = {
    order_number: order.order_number,
    customer_email: normalizeEmail(order.customer_email || state.checkout.form.email),
    total_usd: safeNumber(order.total_usd, 0),
    display_currency: order.display_currency || state.currency,
    status: order.status || 'pending',
    created_at: order.created_at || new Date().toISOString(),
  };
  state.recentOrders = [entry, ...state.recentOrders.filter((o) => o.order_number !== entry.order_number)].slice(0, 5);
  safeWriteStorage('kova_recent_orders', state.recentOrders, 'session');
}

function persistMockOrders() {
  safeWriteStorage('kova_mock_orders', state.mockOrders, 'session');
}

export function getActiveProducts() {
  return state.products.filter((p) => p && p.active !== false);
}

export function getProductById(productId) {
  return state.products.find((p) => p.id === productId) || null;
}

export function getBundleProduct() {
  return getActiveProducts().find((p) => p.is_bundle) || null;
}

function normalizeVariantRow(v, fallbackProductId = '') {
  const priceUsd = Number(v?.price_usd);
  const rawCompareAt =
    v?.compare_at_price_usd !== null &&
    v?.compare_at_price_usd !== undefined &&
    v?.compare_at_price_usd !== ''
      ? Number(v.compare_at_price_usd)
      : NaN;
  const compareAtUsd =
    Number.isFinite(rawCompareAt) && rawCompareAt >= 0 ? roundMoney(rawCompareAt) : null;
  const imageUrl = sanitizeImageUrl(v?.image_url);
  const stock = Number(v?.stock);
  return {
    id: v?.id ? String(v.id) : null,
    product_id: String(v?.product_id || fallbackProductId),
    color: String(v?.color || 'Default').trim() || 'Default',
    option: String(v?.option || 'Standard').trim() || 'Standard',
    price_usd: Number.isFinite(priceUsd) ? roundMoney(Math.max(0, priceUsd)) : 0,
    compare_at_price_usd: compareAtUsd,
    image_url: imageUrl || null,
    stock: Number.isFinite(stock) ? Math.max(0, Math.floor(stock)) : 0,
    sku: v?.sku ? String(v.sku).trim() : '',
  };
}

export function getProductVariant(product, colorName, optionName) {
  if (!product) return null;
  const targetColor = String(colorName || product.colors?.[0]?.name || 'Default').trim().toLowerCase();
  const targetOption = String(optionName || product.options?.[0] || 'Standard').trim().toLowerCase();
  const variants = Array.isArray(product.variants) ? product.variants : [];

  if (variants.length > 0) {
    const exact = variants.find(
      (v) => v.color.toLowerCase() === targetColor && v.option.toLowerCase() === targetOption
    );
    if (exact) return exact;
    if (variants.length === 1 && !colorName && !optionName) {
      return variants[0];
    }
    return null;
  }

  const hasLegacySale =
    Boolean(product.on_sale) &&
    product.sale_price_usd !== null &&
    product.sale_price_usd !== undefined &&
    safeNumber(product.sale_price_usd, NaN) >= 0 &&
    safeNumber(product.sale_price_usd, NaN) < safeNumber(product.price_usd, 0);

  return {
    id: null,
    product_id: product.id,
    color: String(colorName || product.colors?.[0]?.name || 'Default').trim() || 'Default',
    option: String(optionName || product.options?.[0] || 'Standard').trim() || 'Standard',
    price_usd: getEffectivePriceUsd(product),
    compare_at_price_usd: hasLegacySale ? roundMoney(product.price_usd) : null,
    image_url: product.image_url || null,
    stock: Math.max(0, Math.floor(safeNumber(product.stock, 0))),
    sku: product.sku || '',
  };
}

export function getDefaultVariantForProduct(product, preferredColorName = null) {
  if (!product) return null;
  const variants = Array.isArray(product.variants) ? product.variants : [];
  if (variants.length > 0) {
    if (preferredColorName) {
      const targetColor = String(preferredColorName).trim().toLowerCase();
      const matchingColor = variants.filter((v) => v.color.toLowerCase() === targetColor);
      if (matchingColor.length > 0) {
        return matchingColor.find((v) => v.stock > 0) || matchingColor[0];
      }
    }
    return variants.find((v) => v.stock > 0) || variants[0];
  }
  return getProductVariant(
    product,
    preferredColorName || product.colors?.[0]?.name || 'Default',
    product.options?.[0] || 'Standard'
  );
}

export function getProductPriceBoundsUsd(product) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  if (variants.length > 0) {
    const prices = variants.map((v) => safeNumber(v.price_usd, 0));
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    return { min: roundMoney(min), max: roundMoney(max), varies: max > min };
  }
  const eff = getEffectivePriceUsd(product);
  return { min: eff, max: eff, varies: false };
}

function normalizeRow(row) {
  const priceUsd = Number(row.price_usd);
  const salePriceUsd =
    row.sale_price_usd !== null && row.sale_price_usd !== undefined
      ? Number(row.sale_price_usd)
      : null;

  const rawVariants = Array.isArray(row.product_variants)
    ? row.product_variants
    : Array.isArray(row.variants)
      ? row.variants
      : [];
  const variants = rawVariants.map((v) => normalizeVariantRow(v, String(row.id)));
  const computedStock =
    variants.length > 0
      ? variants.reduce((sum, v) => sum + v.stock, 0)
      : Number.isFinite(Number(row.stock))
        ? Number(row.stock)
        : 0;
  const computedOnSale =
    variants.length > 0
      ? variants.some((v) => getVariantSavingsUsd(v) > 0)
      : Boolean(row.on_sale);

  const rawCount =
    row.rating_count !== null && row.rating_count !== undefined
      ? row.rating_count
      : row.reviews;
  const ratingCount = Math.max(0, Math.floor(safeNumber(rawCount, 0)));
  const rawAvg =
    row.rating_avg !== null && row.rating_avg !== undefined
      ? row.rating_avg
      : row.rating;
  const ratingAvg =
    rawAvg !== null && rawAvg !== undefined && Number.isFinite(Number(rawAvg))
      ? Number(rawAvg)
      : 0;

  return {
    id: String(row.id),
    sku: row.sku ?? '',
    slug: row.slug ?? '',
    title: row.title ?? '',
    description: row.description ?? '',
    category: row.category ?? '',
    price_usd: Number.isFinite(priceUsd) ? priceUsd : 0,
    sale_price_usd: salePriceUsd !== null && Number.isFinite(salePriceUsd) ? salePriceUsd : null,
    on_sale: computedOnSale,
    stock: computedStock,
    image_url: sanitizeImageUrl(row.image_url),
    rating: ratingAvg,
    reviews: ratingCount,
    rating_avg: ratingAvg,
    rating_count: ratingCount,
    badge: row.badge ?? null,
    colors: Array.isArray(row.colors) ? row.colors : [],
    options: Array.isArray(row.options) ? row.options : [],
    specs: Array.isArray(row.specs) ? row.specs : [],
    variants,
    is_bundle: Boolean(row.is_bundle),
    active: row.active !== false,
  };
}

let hasFinalizedInitialCatalogLoad = !(isWooCommerceConfigured() || isSupabaseConfigured);

/**
 * Loads active product catalog from WooCommerce proxy or Supabase and updates state.products.
 * Keeps existing mock fallback products if unconfigured or if the query fails.
 */
export async function loadProducts() {
  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      state.catalogSource = 'fallback';
      state.catalogError = 'WooCommerce proxy URL is missing or invalid.';
      const res = finalizeCatalogReconciliation();
      return {
        ok: false,
        error: { message: state.catalogError, hint: 'WOOCOMMERCE_MISCONFIGURED' },
        adjustments: res.adjustments,
      };
    }

    const wooRes = await fetchWooProducts();
    if (!wooRes.ok) {
      console.error('[KOVA] loadProducts (WooCommerce) failed:', wooRes.error);
      state.catalogSource = 'fallback';
      state.catalogError = 'Offline — showing cached catalog; live WooCommerce checkout and order tracking require reconnection.';
      const res = finalizeCatalogReconciliation();
      return { ok: false, error: wooRes.error, adjustments: res.adjustments };
    }

    state.products = wooRes.products;
    state.catalogSource = 'woocommerce';
    state.catalogError = null;
    const res = finalizeCatalogReconciliation();
    refreshPriceCeiling(false);
    return { ok: true, count: wooRes.products.length, adjustments: res.adjustments };
  }

  if (!isSupabaseConfigured || !supabase) {
    state.catalogSource = 'local';
    state.catalogError = null;
    hasFinalizedInitialCatalogLoad = true;
    return { ok: false, skipped: true, adjustments: [] };
  }

  try {
    let { data, error } = await supabase
      .from('products')
      .select('*, product_variants(id, product_id, color, option, price_usd, compare_at_price_usd, image_url, stock, sku)')
      .eq('active', true)
      .order('sku');

    if (error && /compare_at_price_usd|image_url|42703|PGRST204/i.test(`${error.message || ''} ${error.code || ''}`)) {
      console.warn('[KOVA] Extended variant columns not found yet; falling back to base product_variants columns.');
      const baseVarRes = await supabase
        .from('products')
        .select('*, product_variants(id, product_id, color, option, price_usd, stock, sku)')
        .eq('active', true)
        .order('sku');
      data = baseVarRes.data;
      error = baseVarRes.error;
    }

    if (error && /product_variants|relationship|PGRST200|42P01/i.test(`${error.message || ''} ${error.code || ''}`)) {
      console.warn('[KOVA] product_variants relation not found yet; falling back to products-only query.');
      const fallbackRes = await supabase
        .from('products')
        .select('*')
        .eq('active', true)
        .order('sku');
      data = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) {
      console.error('[KOVA] loadProducts failed:', error);
      state.catalogSource = 'fallback';
      state.catalogError = 'Offline — showing cached catalog; live checkout and order tracking require reconnection.';
      const res = finalizeCatalogReconciliation();
      return { ok: false, error, adjustments: res.adjustments };
    }

    const rows = Array.isArray(data) ? data : [];
    state.products = rows.map(normalizeRow);
    state.catalogSource = 'supabase';
    state.catalogError = null;
    const res = finalizeCatalogReconciliation();
    refreshPriceCeiling(false);
    return { ok: true, count: rows.length, adjustments: res.adjustments };
  } catch (error) {
    console.error('[KOVA] loadProducts error:', error);
    state.catalogSource = 'fallback';
    state.catalogError = 'Offline — showing cached catalog; live checkout and order tracking require reconnection.';
    const res = finalizeCatalogReconciliation();
    return { ok: false, error, adjustments: res.adjustments };
  }
}

function finalizeCatalogReconciliation() {
  if (!hasFinalizedInitialCatalogLoad) {
    hasFinalizedInitialCatalogLoad = true;
    return reconcileCatalogCollections({
      rawCart: safeReadStorage('kova_cart', state.cart),
      rawWishlist: safeReadStorage('kova_wishlist', state.wishlist),
      rawRecent: safeReadStorage('kova_recently_viewed', state.recentlyViewed),
      rawPromo: safeReadStorage('kova_promo', state.promo),
      persist: true,
    });
  }
  return reconcileCatalogCollections({ persist: true });
}

/**
 * Loads singleton site_config row from WooCommerce proxy or Supabase and merges into state.siteConfig.
 * Preserves SITE_CONFIG defaults if unconfigured or if the query fails.
 */
export async function loadSiteConfig() {
  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      return { ok: false, skipped: true };
    }
    const res = await fetchWooConfig();
    if (!res.ok) {
      if (res.status === 404 || res.status === 501) {
        return { ok: true, config: state.siteConfig };
      }
      console.warn('[KOVA] loadSiteConfig (WooCommerce) failed:', res.error);
      return { ok: false, error: res.error };
    }
    const row = res.data?.config || res.data;
    if (row && typeof row === 'object') {
      const parsedRate = safeNumber(row.usd_to_inr, SITE_CONFIG.usd_to_inr);
      state.siteConfig = {
        ...state.siteConfig,
        usd_to_inr: parsedRate > 0 ? parsedRate : SITE_CONFIG.usd_to_inr,
        free_shipping_threshold_usd: Math.max(
          0,
          safeNumber(row.free_shipping_threshold_usd, SITE_CONFIG.free_shipping_threshold_usd)
        ),
        flat_shipping_usd: Math.max(0, safeNumber(row.flat_shipping_usd, SITE_CONFIG.flat_shipping_usd)),
        sale_ends_at: row.sale_ends_at !== undefined ? row.sale_ends_at : state.siteConfig.sale_ends_at,
        announcement: row.announcement !== undefined ? row.announcement : state.siteConfig.announcement,
        image_upload_quality: safeNumber(row.image_upload_quality, SITE_CONFIG.image_upload_quality),
      };
    }
    return { ok: true, config: state.siteConfig };
  }

  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, skipped: true };
  }

  try {
    const { data, error } = await supabase
      .from('site_config')
      .select('usd_to_inr, free_shipping_threshold_usd, flat_shipping_usd, sale_ends_at, announcement, image_upload_quality')
      .eq('id', 1)
      .limit(1);

    if (error) {
      console.error('[KOVA] loadSiteConfig failed:', error);
      return { ok: false, error };
    }

    const row = Array.isArray(data) ? data[0] : null;
    if (row) {
      const parsedRate = safeNumber(row.usd_to_inr, SITE_CONFIG.usd_to_inr);
      state.siteConfig = {
        ...state.siteConfig,
        usd_to_inr: parsedRate > 0 ? parsedRate : SITE_CONFIG.usd_to_inr,
        free_shipping_threshold_usd: Math.max(
          0,
          safeNumber(row.free_shipping_threshold_usd, SITE_CONFIG.free_shipping_threshold_usd)
        ),
        flat_shipping_usd: Math.max(0, safeNumber(row.flat_shipping_usd, SITE_CONFIG.flat_shipping_usd)),
        sale_ends_at: row.sale_ends_at !== undefined ? row.sale_ends_at : state.siteConfig.sale_ends_at,
        announcement: row.announcement !== undefined ? row.announcement : state.siteConfig.announcement,
        image_upload_quality: safeNumber(row.image_upload_quality, SITE_CONFIG.image_upload_quality),
      };
    }
    return { ok: true, config: state.siteConfig };
  } catch (error) {
    console.error('[KOVA] loadSiteConfig error:', error);
    return { ok: false, error };
  }
}

export function extractPromoCodesFromAnnouncement(rawTemplate = state.siteConfig?.announcement) {
  const found = [];
  const seen = new Set();
  const text = String(rawTemplate || '');
  const regex = /(?:\{CODE:([A-Z0-9_-]{2,32})\}|\buse\s+code\s+([A-Z0-9_-]{2,32})\b)/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const code = String(match[1] || match[2] || '').trim().toUpperCase();
    if (code && !seen.has(code)) {
      seen.add(code);
      found.push(code);
    }
  }
  return found;
}

/**
 * Discovers which featured/announced promo codes are currently active without querying
 * admin-only promo_codes rows directly. In Demo Mode, reads LOCAL_PROMO_CODES.
 */
export async function loadActivePromoCodes() {
  if (isWooCommerceSelected()) {
    return { ok: true, promoCodes: state.promoCodes };
  }

  const candidateSet = new Set([
    ...extractPromoCodesFromAnnouncement(state.siteConfig?.announcement),
    ...Object.keys(LOCAL_PROMO_CODES || {}),
  ]);
  const candidates = Array.from(candidateSet).filter(Boolean);

  if (!isSupabaseConfigured || !supabase) {
    const now = Date.now();
    state.promoCodes = candidates
      .map((code) => LOCAL_PROMO_CODES?.[code] || null)
      .filter(
        (p) =>
          p &&
          p.active !== false &&
          (!p.expires_at || Number.isNaN(Date.parse(p.expires_at)) || Date.parse(p.expires_at) > now)
      )
      .map((p) => ({
        code: String(p.code).toUpperCase(),
        discount_percent: safeNumber(p.discount_percent, 0),
        min_order_usd: Math.max(0, safeNumber(p.min_order_usd, 0)),
        active: true,
      }))
      .filter((p) => p.discount_percent > 0);
    return { ok: true, promoCodes: state.promoCodes };
  }

  try {
    const results = await Promise.all(
      candidates.map(async (code) => {
        const { data, error } = await supabase.rpc('validate_promo_code', {
          p_code: code,
          p_subtotal_usd: 999999,
        });
        if (error || !data || data.valid !== true) return null;
        const pct = safeNumber(data.discount_percent, 0);
        if (pct <= 0) return null;
        return {
          code: String(data.code || code).trim().toUpperCase(),
          discount_percent: pct,
          min_order_usd: Math.max(0, safeNumber(data.min_order_usd, 0)),
          active: true,
        };
      })
    );
    state.promoCodes = results.filter(Boolean);
    return { ok: true, promoCodes: state.promoCodes };
  } catch (err) {
    console.warn('[KOVA] loadActivePromoCodes warning:', err);
    return { ok: false, promoCodes: state.promoCodes };
  }
}

/**
 * [A2] Recomputes dynamic price ceiling when products load or change.
 * Preserves user selection unless it was at the old ceiling or exceeds the new one.
 */
export function refreshPriceCeiling(forceResetToMax = false) {
  const prevCeiling = state.priceCeiling.max;
  const next = computeDynamicPriceCeilingUsd(getActiveProducts());
  state.priceCeiling = next;
  if (next.isEmpty) {
    state.maxPriceUSD = next.max;
    return;
  }
  if (forceResetToMax || state.maxPriceUSD >= prevCeiling || state.maxPriceUSD > next.max) {
    state.maxPriceUSD = next.max;
  }
}

/**
 * [A3][A4] Switches display currency and automatically resets invalid payment methods.
 */
export function setCurrency(nextCurrency) {
  if (!SUPPORTED_CURRENCIES.includes(nextCurrency)) return state.currency;
  state.currency = nextCurrency;
  state.checkout.paymentMethod = normalizePaymentMethod(
    state.checkout.paymentMethod,
    nextCurrency,
    state.checkout.form.country,
    { onlineEnabled: isOnlineCheckoutEnabledForStore() }
  );
  state.checkout.attemptIdempotencyKey = null;
  persistState();
  return state.currency;
}

export function toggleTheme() {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  persistState();
  return state.theme;
}

/**
 * [A6] Returns total quantity in cart across all variants of a product ID.
 */
export function getProductCartQty(productId) {
  return state.cart
    .filter((item) => item.id === productId)
    .reduce((sum, item) => sum + Math.max(0, Math.floor(safeNumber(item.qty, 0))), 0);
}

export function getVariantCartQty(productId, colorName, optionName, variantId = null) {
  const targetColor = String(colorName || '').trim().toLowerCase();
  const targetOption = String(optionName || '').trim().toLowerCase();
  return state.cart
    .filter((item) => {
      if (item.id !== productId) return false;
      if (variantId && item.variant_id) return item.variant_id === variantId;
      return (
        String(item.color || '').trim().toLowerCase() === targetColor &&
        String(item.option || '').trim().toLowerCase() === targetOption
      );
    })
    .reduce((sum, item) => sum + Math.max(0, Math.floor(safeNumber(item.qty, 0))), 0);
}

/**
 * [A6] Computes remaining available stock for a product given current cart contents.
 */
export function getRemainingStock(productId) {
  const prod = getProductById(productId);
  if (!prod || prod.active === false) return 0;
  const stock = Array.isArray(prod.variants) && prod.variants.length > 0
    ? prod.variants.reduce((sum, v) => sum + Math.max(0, Math.floor(safeNumber(v.stock, 0))), 0)
    : Math.max(0, Math.floor(safeNumber(prod.stock, 0)));
  return Math.max(0, stock - getProductCartQty(productId));
}

export function getRemainingVariantStock(productId, colorName, optionName) {
  const prod = getProductById(productId);
  if (!prod || prod.active === false) return 0;
  const variant = getProductVariant(prod, colorName, optionName);
  if (!variant) return 0;
  const variantStock = Math.max(0, Math.floor(safeNumber(variant.stock, 0)));
  const inCart = getVariantCartQty(productId, variant.color, variant.option, variant.id);
  return Math.max(0, variantStock - inCart);
}

function revalidateActivePromo() {
  if (!state.promo) return null;
  if (state.promo.expires_at && Date.parse(state.promo.expires_at) <= Date.now()) {
    const expiredCode = state.promo.code;
    state.promo = null;
    return `Promo code "${expiredCode}" has expired and was removed.`;
  }
  const totals = getCartTotals();
  if (totals.subtotalUsd === 0 || totals.subtotalUsd < safeNumber(state.promo.min_order_usd, 0)) {
    const removedCode = state.promo.code;
    const minUsd = safeNumber(state.promo.min_order_usd, 0);
    state.promo = null;
    if (totals.subtotalUsd > 0 && minUsd > 0) {
      return `${removedCode} removed (requires minimum ${formatMoney(minUsd, state.currency, state.siteConfig.usd_to_inr)})`;
    }
    return null;
  }
  return null;
}

/**
 * [A6] Adds item to cart with strict integer qty validation and stock clamping.
 */
export function addToCart(productId, colorName, optionName, requestedQty = 1) {
  const prod = getProductById(productId);
  if (!prod || prod.active === false) {
    return { ok: false, reason: 'Product is currently unavailable.' };
  }

  const safeColor = colorName || prod.colors?.[0]?.name || 'Default';
  const safeOption = optionName || prod.options?.[0] || 'Standard';
  const variant = getProductVariant(prod, safeColor, safeOption);

  if (!variant) {
    return { ok: false, reason: `Selected variation (${safeColor} / ${safeOption}) is unavailable.` };
  }

  const stock = Math.max(0, Math.floor(safeNumber(variant.stock, 0)));
  if (stock === 0) {
    return {
      ok: false,
      outOfStock: true,
      reason: `${prod.title} (${variant.color} / ${variant.option}) is out of stock.`,
    };
  }

  const cleanQty = Math.max(1, Math.floor(safeNumber(requestedQty, 1)));
  const alreadyHasProduct = state.cart.some((c) => c.id === prod.id);
  if (!alreadyHasProduct) {
    const distinctCount = new Set(state.cart.map((c) => c.id)).size;
    if (distinctCount >= MAX_DISTINCT_CART_PRODUCTS) {
      return {
        ok: false,
        limitExceeded: true,
        reason: `Maximum ${MAX_DISTINCT_CART_PRODUCTS} distinct products allowed per order.`,
      };
    }
  }

  const hasMatrix = Array.isArray(prod.variants) && prod.variants.length > 0;
  const remaining = hasMatrix
    ? getRemainingVariantStock(productId, variant.color, variant.option)
    : getRemainingStock(productId);

  if (remaining <= 0) {
    return {
      ok: false,
      maxedOut: true,
      stock,
      reason: `Maximum available stock (${stock}) for ${prod.title} (${variant.color} / ${variant.option}) is already in your cart.`,
    };
  }

  const remainingProductCap = Math.max(0, MAX_QTY_PER_PRODUCT - getProductCartQty(prod.id));
  if (remainingProductCap <= 0) {
    return {
      ok: false,
      maxedOut: true,
      limitExceeded: true,
      maxPerProduct: MAX_QTY_PER_PRODUCT,
      reason: `Maximum quantity of ${MAX_QTY_PER_PRODUCT} units per product reached for ${prod.title}.`,
    };
  }

  const addQty = Math.min(cleanQty, remaining, remainingProductCap);
  const clampedByProductLimit = addQty < cleanQty && remainingProductCap < remaining;
  const clamped = addQty < cleanQty;

  const key = `${prod.id}__${variant.color}__${variant.option}`;
  const existing = state.cart.find(
    (item) =>
      item.key === key ||
      (item.id === prod.id &&
        ((variant.id && item.variant_id === variant.id) ||
          (String(item.color || '').toLowerCase() === variant.color.toLowerCase() &&
            String(item.option || '').toLowerCase() === variant.option.toLowerCase())))
  );

  if (existing) {
    existing.key = key;
    existing.qty += addQty;
    existing.variant_id = variant.id || null;
    existing.color = variant.color;
    existing.option = variant.option;
    existing.variant = `${variant.color} / ${variant.option}`;
    existing.sku = variant.sku || prod.sku;
    existing.effective_price_usd = roundMoney(variant.price_usd);
    existing.compare_at_price_usd = getVariantCompareAtPriceUsd(variant);
    existing.image_url = variant.image_url || prod.image_url;
  } else {
    state.cart.push({
      key,
      id: prod.id,
      variant_id: variant.id || null,
      color: variant.color,
      option: variant.option,
      sku: variant.sku || prod.sku,
      title: prod.title,
      variant: `${variant.color} / ${variant.option}`,
      effective_price_usd: roundMoney(variant.price_usd),
      compare_at_price_usd: getVariantCompareAtPriceUsd(variant),
      image_url: variant.image_url || prod.image_url,
      qty: addQty,
    });
  }

  state.checkout.attemptIdempotencyKey = null;
  persistState();
  return {
    ok: true,
    product: prod,
    variant,
    addedQty: addQty,
    clamped,
    clampedByProductLimit,
    maxPerProduct: MAX_QTY_PER_PRODUCT,
    stock,
    remainingAfter: Math.min(remaining, remainingProductCap) - addQty,
  };
}

/**
 * [A6] Increments or decrements a cart line item cleanly while enforcing stock and 100/50 caps.
 */
export function updateCartQty(key, delta) {
  const idx = state.cart.findIndex((c) => c.key === key);
  if (idx === -1) return { ok: false };

  const item = state.cart[idx];
  const prod = getProductById(item.id);
  const nextQty = Math.floor(safeNumber(item.qty, 1)) + Math.trunc(safeNumber(delta, 0));

  if (nextQty <= 0) {
    state.cart.splice(idx, 1);
    const promoClearedReason = revalidateActivePromo();
    state.checkout.attemptIdempotencyKey = null;
    persistState();
    return { ok: true, removed: true, promoClearedReason };
  }

  const hasMatrix = Array.isArray(prod?.variants) && prod.variants.length > 0;
  let variant = null;
  if (prod) {
    if (hasMatrix && item.variant_id) {
      variant = prod.variants.find((v) => v.id === item.variant_id) || null;
    }
    if (!variant) {
      variant = getProductVariant(prod, item.color, item.option);
    }
  }
  const stockLimit = hasMatrix ? (variant ? variant.stock : 0) : (prod ? prod.stock : 0);

  if (!prod || (hasMatrix && !variant) || stockLimit <= 0) {
    state.cart.splice(idx, 1);
    const promoClearedReason = revalidateActivePromo();
    state.checkout.attemptIdempotencyKey = null;
    persistState();
    return { ok: false, removed: true, reason: 'Variation is out of stock and was removed.', promoClearedReason };
  }

  const otherProductQty = state.cart
    .filter((c) => c.id === item.id && c.key !== key)
    .reduce((sum, c) => sum + Math.max(0, Math.floor(safeNumber(c.qty, 0))), 0);
  const maxByProductLimit = Math.max(0, MAX_QTY_PER_PRODUCT - otherProductQty);
  const maxByStock = hasMatrix ? stockLimit : Math.max(0, stockLimit - otherProductQty);
  const maxForLine = Math.min(maxByStock, maxByProductLimit);

  if (maxForLine <= 0) {
    state.cart.splice(idx, 1);
    const promoClearedReason = revalidateActivePromo();
    state.checkout.attemptIdempotencyKey = null;
    persistState();
    return {
      ok: false,
      removed: true,
      limitExceeded: maxByProductLimit <= 0,
      reason:
        maxByProductLimit <= 0
          ? `Maximum quantity of ${MAX_QTY_PER_PRODUCT} units per product reached for ${prod.title}.`
          : `Variation is out of stock and was removed.`,
      promoClearedReason,
    };
  }

  if (nextQty > maxForLine) {
    const qtyChanged = item.qty !== maxForLine;
    item.qty = maxForLine;
    if (qtyChanged) {
      state.checkout.attemptIdempotencyKey = null;
    }
    const promoClearedReason = revalidateActivePromo();
    persistState();
    const hitProductLimit = maxByProductLimit <= maxByStock && nextQty > maxByProductLimit;
    return {
      ok: false,
      maxedOut: true,
      limitExceeded: hitProductLimit,
      stock: stockLimit,
      reason: hitProductLimit
        ? `Maximum quantity of ${MAX_QTY_PER_PRODUCT} units per product allowed for ${prod.title}.`
        : `Only ${stockLimit} unit(s) of ${prod.title} (${variant?.color || ''} / ${variant?.option || ''}) available.`,
      promoClearedReason,
    };
  }

  item.qty = nextQty;
  if (variant) {
    item.variant_id = variant.id || null;
    item.color = variant.color;
    item.option = variant.option;
    item.key = `${prod.id}__${variant.color}__${variant.option}`;
    item.variant = `${variant.color} / ${variant.option}`;
    item.sku = variant.sku || prod.sku;
    item.effective_price_usd = roundMoney(variant.price_usd);
    item.compare_at_price_usd = getVariantCompareAtPriceUsd(variant);
    item.image_url = variant.image_url || prod.image_url;
  } else {
    item.effective_price_usd = getEffectivePriceUsd(prod);
    item.compare_at_price_usd = null;
  }
  const promoClearedReason = revalidateActivePromo();
  state.checkout.attemptIdempotencyKey = null;
  persistState();
  return { ok: true, qty: nextQty, maxedOut: nextQty === maxForLine, stock: stockLimit, promoClearedReason };
}

export function clearCartWarnings() {
  state.cartWarnings = [];
}

export function removeCartItem(key) {
  state.cart = state.cart.filter((c) => c.key !== key);
  const promoClearedReason = revalidateActivePromo();
  state.checkout.attemptIdempotencyKey = null;
  persistState();
  return { ok: true, promoClearedReason };
}

export function clearCart() {
  state.cart = [];
  state.promo = null;
  state.serverQuote = null;
  state.cartWarnings = [];
  state.checkout.attemptIdempotencyKey = null;
  persistState();
  return { ok: true };
}

export function moveCartItemToWishlist(key) {
  const item = state.cart.find((c) => c.key === key);
  if (!item) return { ok: false };
  const prod = getProductById(item.id);
  if (prod && !state.wishlist.includes(prod.id)) {
    state.wishlist.push(prod.id);
  }
  state.cart = state.cart.filter((c) => c.key !== key);
  const promoClearedReason = revalidateActivePromo();
  persistState();
  return { ok: true, product: prod, promoClearedReason };
}

export function addAllWishlistToCart() {
  let addedCount = 0;
  let skippedCount = 0;
  const toKeepInWishlist = [];

  for (const pid of state.wishlist) {
    const prod = getProductById(pid);
    if (!prod || prod.active === false || getTotalProductStock(prod) <= 0) {
      skippedCount += 1;
      toKeepInWishlist.push(pid);
      continue;
    }
    const defaultVar = getDefaultVariantForProduct(prod);
    const res = addToCart(
      pid,
      defaultVar?.color || prod.colors?.[0]?.name || 'Default',
      defaultVar?.option || prod.options?.[0] || 'Standard',
      1
    );
    if (res.ok) {
      addedCount += 1;
    } else {
      skippedCount += 1;
      toKeepInWishlist.push(pid);
    }
  }

  state.wishlist = toKeepInWishlist;
  persistState();
  return { addedCount, skippedCount };
}

function computeCartQuoteSignature() {
  const itemsSig = state.cart
    .map((i) => `${i.id}:${i.variant_id || ''}:${i.color || ''}:${i.option || ''}:${i.qty}`)
    .join('|');
  const promoSig = state.promo?.code || '';
  const cfgSig = `${state.currency}:${state.siteConfig?.usd_to_inr}:${state.siteConfig?.free_shipping_threshold_usd}:${state.siteConfig?.flat_shipping_usd}`;
  return `${itemsSig}#${promoSig}#${cfgSig}`;
}

export async function syncCartQuoteFromServer() {
  const useWoo = isWooCommerceSelected();
  if (useWoo) {
    if (!isWooCommerceConfigured() || state.cart.length === 0) {
      state.serverQuote = null;
      return { ok: false, skipped: true };
    }
  } else if (!isSupabaseConfigured || !supabase || state.cart.length === 0) {
    state.serverQuote = null;
    return { ok: false, skipped: true };
  }

  const previousCart = state.cart.map((item) => ({ ...item }));
  const previousPromo = state.promo ? { ...state.promo } : null;
  const reqSignature = computeCartQuoteSignature();
  const normalizedItems = state.cart.map((item) => ({
    product_id: item.id,
    variant_id: item.variant_id || null,
    color: item.color || null,
    option: item.option || null,
    variant: item.variant,
    title: item.title || '',
    qty: item.qty,
  }));
  const payload = {
    p_items: normalizedItems,
    p_promo_code: state.promo?.code || null,
    p_display_currency: state.currency,
  };

  try {
    let data = null;
    let error = null;
    if (useWoo) {
      const wooRes = await quoteWooCart({
        items: normalizedItems,
        promo_code: state.promo?.code || null,
        display_currency: state.currency,
      });
      data = wooRes.ok ? wooRes.data : null;
      error = wooRes.ok ? null : wooRes.error;
    } else {
      const rpcRes = await supabase.rpc('quote_cart', payload);
      data = rpcRes.data;
      error = rpcRes.error;
    }
    if (error || !data || typeof data !== 'object') {
      return { ok: false, error };
    }

    if (computeCartQuoteSignature() !== reqSignature) {
      return { ok: false, stale: true };
    }

    const rate = resolveFxRate(data.usd_to_inr ?? state.siteConfig.usd_to_inr);
    const thresholdUsd = Math.max(0, safeNumber(data.free_shipping_threshold_usd, state.siteConfig.free_shipping_threshold_usd));
    const flatShippingUsd = Math.max(0, safeNumber(data.flat_shipping_usd, state.siteConfig.flat_shipping_usd));
    const subtotalUsd = roundMoney(data.subtotal_usd);
    const discountUsd = roundMoney(data.discount_usd);
    const afterDiscountUsd = roundMoney(Math.max(0, subtotalUsd - discountUsd));
    const shippingUsd = roundMoney(data.shipping_usd);
    const totalUsd = roundMoney(data.total_usd);
    const shippingRemainingUsd = thresholdUsd > 0 ? roundMoney(Math.max(0, thresholdUsd - afterDiscountUsd)) : 0;
    const shippingProgressPct = thresholdUsd > 0 ? Math.min(100, Math.round((afterDiscountUsd / thresholdUsd) * 100)) : 100;

    let removedCount = 0;
    const serverWarnings = Array.isArray(data.warnings)
      ? data.warnings.filter((w) => typeof w === 'string' && w.trim())
      : [];
    const fallbackWarnings = [];

    if (Array.isArray(data.items)) {
      const matchedPrevIndices = new Set();
      const nextCart = [];

      for (const qItem of data.items) {
        let prevIdx = previousCart.findIndex(
          (c, i) =>
            !matchedPrevIndices.has(i) &&
            c.id === qItem.product_id &&
            ((qItem.variant_id && c.variant_id === qItem.variant_id) ||
              (String(c.color || '').toLowerCase() === String(qItem.color || '').toLowerCase() &&
                String(c.option || '').toLowerCase() === String(qItem.option || '').toLowerCase()))
        );
        // Fallback when quote_cart resolved an item via single-variant fallback
        if (prevIdx === -1) {
          prevIdx = previousCart.findIndex((c, i) => !matchedPrevIndices.has(i) && c.id === qItem.product_id);
        }
        if (prevIdx !== -1) matchedPrevIndices.add(prevIdx);
        const prevItem = prevIdx !== -1 ? previousCart[prevIdx] : null;
        const prod = getProductById(qItem.product_id);

        const color = qItem.color || prevItem?.color || 'Default';
        const option = qItem.option || prevItem?.option || 'Standard';
        const canonicalKey = `${qItem.product_id}__${color}__${option}`;
        const qty = Math.max(1, Math.floor(safeNumber(qItem.qty, prevItem?.qty || 1)));
        const compareAtUsd =
          qItem.compare_at_price_usd !== null &&
          qItem.compare_at_price_usd !== undefined &&
          Number(qItem.compare_at_price_usd) > Number(qItem.unit_price_usd)
            ? roundMoney(qItem.compare_at_price_usd)
            : null;
        const unitPriceUsd = roundMoney(qItem.unit_price_usd);
        const imageUrl = qItem.image_url || prevItem?.image_url || prod?.image_url || '';
        const sku = qItem.sku || prevItem?.sku || prod?.sku || '';
        const title = prevItem?.title || prod?.title || qItem.product_id;

        const existingNext = nextCart.find((x) => x.key === canonicalKey);
        if (existingNext) {
          existingNext.qty += qty;
          existingNext.variant_id = qItem.variant_id || existingNext.variant_id || null;
          existingNext.sku = sku;
          existingNext.effective_price_usd = unitPriceUsd;
          existingNext.compare_at_price_usd = compareAtUsd;
          if (imageUrl) existingNext.image_url = imageUrl;
        } else {
          nextCart.push({
            key: canonicalKey,
            id: qItem.product_id,
            variant_id: qItem.variant_id || prevItem?.variant_id || null,
            color,
            option,
            sku,
            title,
            variant: `${color} / ${option}`,
            effective_price_usd: unitPriceUsd,
            compare_at_price_usd: compareAtUsd,
            image_url: imageUrl,
            qty,
          });
        }
      }

      const unmatchedItems = previousCart.filter((_, i) => !matchedPrevIndices.has(i));
      removedCount = unmatchedItems.length;
      if (removedCount > 0 && serverWarnings.length === 0) {
        for (const ghost of unmatchedItems) {
          fallbackWarnings.push(`Removed unavailable item: ${ghost.title || ghost.id}.`);
        }
      }

      state.cart = nextCart;
    }

    let promoClearedReason = null;
    if (previousPromo && (data.promo_rejected === true || data.promo_applied === false)) {
      state.promo = null;
      if (data.promo_reason === 'PROMO_EMPTY_CART') {
        promoClearedReason = `Promo code "${previousPromo.code}" was removed because your cart is empty.`;
      } else if (data.promo_reason) {
        promoClearedReason = mapPromoReasonToMessage(
          { reason: data.promo_reason, min_order_usd: data.promo_min_order_usd },
          previousPromo.code
        );
      } else {
        promoClearedReason = `Promo code "${previousPromo.code}" is invalid or expired and was removed.`;
      }
    }

    const promoWarningCovered =
      !promoClearedReason ||
      !previousPromo ||
      serverWarnings.some((w) => w.toUpperCase().includes(previousPromo.code.toUpperCase()));
    const combinedWarnings = [
      ...new Set([
        ...serverWarnings,
        ...fallbackWarnings,
        ...(promoClearedReason && !promoWarningCovered ? [promoClearedReason] : []),
      ]),
    ];

    state.cartWarnings = combinedWarnings;

    if (state.cart.length === 0) {
      state.serverQuote = null;
      state.checkout.attemptIdempotencyKey = null;
      persistState();
      return {
        ok: true,
        quote: null,
        warnings: combinedWarnings,
        removedCount,
        promoClearedReason,
      };
    }

    persistState();

    const displayTotal =
      data.display_total !== null && data.display_total !== undefined && Number.isFinite(Number(data.display_total))
        ? formatDisplayAmount(Number(data.display_total), state.currency)
        : formatMoney(totalUsd, state.currency, rate);

    state.serverQuote = {
      signature: computeCartQuoteSignature(),
      subtotalUsd,
      discountUsd,
      afterDiscountUsd,
      shippingUsd,
      totalUsd,
      promoEligible: Boolean(data.promo_applied),
      thresholdUsd,
      shippingRemainingUsd,
      shippingProgressPct,
      warnings: combinedWarnings,
      formatted: {
        subtotal: formatMoney(subtotalUsd, state.currency, rate),
        discount: formatMoney(discountUsd, state.currency, rate),
        shipping: shippingUsd === 0 ? 'FREE' : formatMoney(shippingUsd, state.currency, rate),
        total: displayTotal,
        threshold: formatMoney(thresholdUsd, state.currency, rate),
        shippingRemaining: formatMoney(shippingRemainingUsd, state.currency, rate),
        flatShipping: formatMoney(flatShippingUsd, state.currency, rate),
      },
    };

    return {
      ok: true,
      quote: state.serverQuote,
      warnings: combinedWarnings,
      removedCount,
      promoClearedReason,
    };
  } catch {
    return { ok: false };
  }
}

export function getCartTotals() {
  if (state.serverQuote && state.serverQuote.signature === computeCartQuoteSignature()) {
    return state.serverQuote;
  }
  return calculateCartTotals({
    items: state.cart,
    promo: state.promo,
    currency: state.currency,
    siteConfig: state.siteConfig,
  });
}

/**
 * [A6] Validates & applies a single promo code (replaces any existing code, never stacks).
 */
export function applyLocalPromoCode(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    return { ok: false, reason: 'Enter a promo code.' };
  }

  const promo = LOCAL_PROMO_CODES[code];
  if (!promo || !promo.active) {
    return { ok: false, reason: `Code "${code}" is invalid or inactive.` };
  }
  if (promo.expires_at && Date.parse(promo.expires_at) <= Date.now()) {
    return { ok: false, reason: `Code "${code}" has expired.` };
  }

  const { subtotalUsd } = getCartTotals();
  if (subtotalUsd <= 0) {
    return { ok: false, reason: 'Add items to your cart before applying a promo code.' };
  }
  if (subtotalUsd < promo.min_order_usd) {
    return {
      ok: false,
      reason: `${code} requires a subtotal of at least ${formatMoney(
        promo.min_order_usd,
        state.currency,
        state.siteConfig.usd_to_inr
      )}.`,
    };
  }

  const previousCode = state.promo?.code || null;
  state.promo = { ...promo };
  persistState();
  return {
    ok: true,
    promo: state.promo,
    replacedCode: previousCode && previousCode !== code ? previousCode : null,
  };
}

function mapPromoReasonToMessage(data, code) {
  const reason = data?.reason || '';
  switch (reason) {
    case 'EMPTY_CODE':
      return 'Enter a promo code.';
    case 'PROMO_INVALID':
      return `Code "${code}" is invalid or inactive.`;
    case 'PROMO_EXPIRED':
      return `Code "${code}" has expired.`;
    case 'PROMO_MAX_USES':
      return `Code "${code}" has reached its usage limit.`;
    case 'PROMO_UNSUPPORTED_TYPE':
      return `Code "${code}" uses a discount type that is not supported in quick checkout.`;
    case 'PROMO_MIN_ORDER': {
      const minUsd = Number(data?.min_order_usd) || 0;
      return `${code} requires a subtotal of at least ${formatMoney(
        minUsd,
        state.currency,
        state.siteConfig.usd_to_inr
      )}.`;
    }
    default:
      return 'Promo code could not be applied.';
  }
}

/**
 * Validates and applies a promo code via Supabase RPC, falling back to local
 * mock validation when Supabase is unconfigured.
 */
export async function applyPromoCode(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    return { ok: false, code: 'EMPTY_CODE', reason: 'Enter a promo code.' };
  }

  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      return { ok: false, code: 'WOOCOMMERCE_MISCONFIGURED', reason: 'WooCommerce proxy URL is missing or invalid.' };
    }
    const { subtotalUsd } = getCartTotals();
    if (subtotalUsd <= 0) {
      return { ok: false, code: 'EMPTY_CART', reason: 'Add items to your cart before applying a promo code.' };
    }
    const wooRes = await validateWooPromo(code, subtotalUsd);
    const data = wooRes.data;
    if (!wooRes.ok) {
      if (data && data.valid === false) {
        const reasonCode = String(data.reason || 'PROMO_INVALID');
        return { ok: false, code: reasonCode, reason: mapPromoReasonToMessage(data, code) };
      }
      return { ok: false, code: 'NETWORK_ERROR', reason: 'Could not validate promo code. Try again.' };
    }
    if (!data || typeof data !== 'object' || data.valid !== true) {
      const reasonCode = String(data?.reason || 'PROMO_INVALID');
      return { ok: false, code: reasonCode, reason: mapPromoReasonToMessage(data, code) };
    }
    const discountPercent = Number(data.discount_percent);
    const minOrderUsd = Number(data.min_order_usd ?? 0);
    if (!Number.isFinite(discountPercent) || discountPercent <= 0) {
      return { ok: false, code: 'PROMO_INVALID', reason: 'Promo code could not be applied.' };
    }
    const resolvedCode = String(data.code || code).trim().toUpperCase();
    const previousCode = state.promo?.code || null;
    state.promo = {
      code: resolvedCode,
      discount_percent: discountPercent,
      min_order_usd: Number.isFinite(minOrderUsd) && minOrderUsd >= 0 ? minOrderUsd : 0,
      active: true,
    };
    persistState();
    return {
      ok: true,
      promo: state.promo,
      replacedCode: previousCode && previousCode !== resolvedCode ? previousCode : null,
    };
  }

  if (!isSupabaseConfigured || !supabase) {
    return applyLocalPromoCode(rawCode);
  }

  const { subtotalUsd } = getCartTotals();
  if (subtotalUsd <= 0) {
    return { ok: false, code: 'EMPTY_CART', reason: 'Add items to your cart before applying a promo code.' };
  }

  try {
    const { data, error } = await supabase.rpc('validate_promo_code', {
      p_code: code,
      p_subtotal_usd: subtotalUsd,
    });

    if (error || !data || typeof data !== 'object') {
      console.error('[KOVA] validate_promo_code RPC error:', error);
      return { ok: false, code: 'NETWORK_ERROR', reason: 'Could not validate promo code. Try again.' };
    }

    if (data.valid !== true) {
      return { ok: false, code: String(data.reason || 'PROMO_INVALID'), reason: mapPromoReasonToMessage(data, code) };
    }

    const discountPercent = Number(data.discount_percent);
    const minOrderUsd = Number(data.min_order_usd ?? 0);
    if (!Number.isFinite(discountPercent) || discountPercent <= 0) {
      return { ok: false, code: 'PROMO_INVALID', reason: 'Promo code could not be applied.' };
    }

    const resolvedCode = String(data.code || code).trim().toUpperCase();
    const previousCode = state.promo?.code || null;
    state.promo = {
      code: resolvedCode,
      discount_percent: discountPercent,
      min_order_usd: Number.isFinite(minOrderUsd) && minOrderUsd >= 0 ? minOrderUsd : 0,
      active: true,
    };
    persistState();

    return {
      ok: true,
      promo: state.promo,
      replacedCode: previousCode && previousCode !== resolvedCode ? previousCode : null,
    };
  } catch (err) {
    console.error('[KOVA] applyPromoCode network error:', err);
    return { ok: false, code: 'NETWORK_ERROR', reason: 'Could not validate promo code. Try again.' };
  }
}

export function removePromoCode() {
  const prev = state.promo?.code || null;
  state.promo = null;
  persistState();
  return prev;
}

/**
 * Re-verifies a persisted promo code against Supabase RPC when online.
 * Preserves the stored promo across empty carts or transient network/RPC errors.
 */
export async function syncStoredPromoWithServer() {
  const hasRemote = isWooCommerceConfigured() || (isSupabaseConfigured && Boolean(supabase));
  if (!state.promo || !hasRemote) return null;
  const code = state.promo.code;
  const res = await applyPromoCode(code);
  if (!res.ok) {
    if (res.code === 'EMPTY_CART' || res.code === 'NETWORK_ERROR') {
      return null;
    }
    const reason = res.reason || `Promo ${code} is no longer valid and was removed.`;
    state.promo = null;
    if (!state.cartWarnings.includes(reason)) {
      state.cartWarnings.push(reason);
    }
    persistState();
    return reason;
  }
  return null;
}

export function toggleWishlist(productId) {
  const prod = getProductById(productId);
  if (!prod) return { added: false };
  const idx = state.wishlist.indexOf(productId);
  let added = false;
  if (idx > -1) {
    state.wishlist.splice(idx, 1);
  } else {
    state.wishlist.push(productId);
    added = true;
  }
  persistState();
  return { added, product: prod };
}

/**
 * [A6] Filters and stably sorts catalog products with regex-escaped search.
 */
export function getFilteredCatalogProducts() {
  const active = getActiveProducts();
  const q = state.search.trim();
  const searchRegex = q ? new RegExp(escapeRegExp(q), 'i') : null;

  const filtered = active.filter((p) => {
    if (state.category !== 'All' && p.category !== state.category) return false;
    if (getEffectivePriceUsd(p) > state.maxPriceUSD) return false;
    if (state.saleOnly && !isProductOnSale(p)) return false;
    if (state.inStockOnly && getTotalProductStock(p) <= 0) return false;
    if (searchRegex) {
      if (!searchRegex.test(buildProductSearchText(p))) return false;
    }
    return true;
  });

  // Explicit stable sort via original index tie-breaker
  const decorated = filtered.map((product, originalIndex) => ({ product, originalIndex }));
  decorated.sort((a, b) => {
    const pa = a.product;
    const pb = b.product;
    if (state.sort === 'price-asc') {
      const diff = getEffectivePriceUsd(pa) - getEffectivePriceUsd(pb);
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    }
    if (state.sort === 'price-desc') {
      const diff = getEffectivePriceUsd(pb) - getEffectivePriceUsd(pa);
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    }
    if (state.sort === 'rating') {
      const ra = Number.isFinite(Number(pa.rating)) ? Number(pa.rating) : -1;
      const rb = Number.isFinite(Number(pb.rating)) ? Number(pb.rating) : -1;
      const diff = rb - ra;
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    }
    if (state.sort === 'popular') {
      const diff = safeNumber(pb.reviews, 0) - safeNumber(pa.reviews, 0);
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    }
    if (state.sort === 'discount') {
      const diff = getSavingsPercent(pb) - getSavingsPercent(pa);
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    }
    return a.originalIndex - b.originalIndex;
  });

  return decorated.map((d) => d.product);
}

/**
 * Picks complementary in-stock products for PDP recommendations.
 */
export function getRelatedProducts(productId, limit = 3) {
  const current = getProductById(productId);
  const candidates = getActiveProducts().filter(
    (p) => p.id !== productId && getTotalProductStock(p) > 0 && !p.is_bundle
  );
  candidates.sort((a, b) => {
    const sameCatA = current && a.category === current.category ? 1 : 0;
    const sameCatB = current && b.category === current.category ? 1 : 0;
    if (sameCatA !== sameCatB) return sameCatB - sameCatA;
    return safeNumber(b.reviews, 0) - safeNumber(a.reviews, 0);
  });
  return candidates.slice(0, limit);
}

/**
 * Picks up to `limit` in-stock complementary items not already in the cart.
 */
export function getCartCrossSellProducts(limit = 2) {
  const cartIds = new Set(state.cart.map((item) => item.id));
  const candidates = getActiveProducts().filter(
    (p) => !cartIds.has(p.id) && getTotalProductStock(p) > 0 && !p.is_bundle
  );
  candidates.sort((a, b) => {
    const scoreA = (isProductOnSale(a) ? 10 : 0) + safeNumber(a.rating, 0);
    const scoreB = (isProductOnSale(b) ? 10 : 0) + safeNumber(b.rating, 0);
    return scoreB - scoreA;
  });
  return candidates.slice(0, limit);
}

/**
 * [A7] Creates a verified Phase A mock order (mirrors Phase B submit_order snapshot).
 * Reads price and stock strictly from resolved variants.
 */
export function submitMockOrder() {
  if (IS_PRODUCTION_MISCONFIGURED) {
    clearCheckoutCaptchaToken();
    return {
      ok: false,
      reason: `Configuration required — contact ${SUPPORT_EMAIL}. Checkout is disabled until Supabase is configured.`,
    };
  }
  if (consumeCheckoutCaptchaToken() === null) {
    return { ok: false, reason: 'Please complete the CAPTCHA' };
  }
  if (state.cart.length === 0) {
    return { ok: false, reason: 'Your cart is empty.' };
  }

  // Resolve every cart item strictly to a variant and aggregate requested quantities per variant/product
  const resolvedLines = [];
  const variantTotals = new Map();
  const productTotals = new Map();

  for (const item of state.cart) {
    const prod = getProductById(item.id);
    if (!prod || prod.active === false) {
      return { ok: false, reason: 'One or more items in your cart are no longer available.' };
    }

    const hasMatrix = Array.isArray(prod.variants) && prod.variants.length > 0;
    let variant = null;
    if (hasMatrix) {
      if (item.variant_id) {
        variant = prod.variants.find((v) => v.id === item.variant_id) || null;
      }
      if (!variant && item.color && item.option) {
        variant = getProductVariant(prod, item.color, item.option);
      }
      if (!variant && prod.variants.length === 1) {
        variant = prod.variants[0];
      }
      if (!variant) {
        return {
          ok: false,
          reason: `Selected variation for ${prod.title} is no longer available.`,
        };
      }
    } else {
      variant = getProductVariant(prod, item.color, item.option);
    }

    const qty = Math.max(1, Math.floor(safeNumber(item.qty, 1)));
    productTotals.set(prod.id, (productTotals.get(prod.id) || 0) + qty);
    if (productTotals.size > MAX_DISTINCT_CART_PRODUCTS) {
      return {
        ok: false,
        reason: `Maximum ${MAX_DISTINCT_CART_PRODUCTS} distinct products allowed per order.`,
      };
    }
    if (productTotals.get(prod.id) > MAX_QTY_PER_PRODUCT) {
      return {
        ok: false,
        reason: `Maximum ${MAX_QTY_PER_PRODUCT} units per product allowed.`,
      };
    }

    const varKey = hasMatrix
      ? `${prod.id}::${variant.color.toLowerCase()}::${variant.option.toLowerCase()}`
      : prod.id;
    const prevAgg = variantTotals.get(varKey) || { prod, variant, hasMatrix, totalQty: 0 };
    prevAgg.totalQty += qty;
    variantTotals.set(varKey, prevAgg);

    const unitPriceUsd = roundMoney(safeNumber(variant.price_usd, 0));
    const compareAtUsd = getVariantCompareAtPriceUsd(variant);
    resolvedLines.push({
      item,
      prod,
      variant,
      qty,
      unitPriceUsd,
      compareAtUsd,
      lineTotalUsd: roundMoney(unitPriceUsd * qty),
    });
  }

  for (const agg of variantTotals.values()) {
    const availableStock = Math.max(
      0,
      Math.floor(safeNumber(agg.hasMatrix ? agg.variant.stock : agg.prod.stock, 0))
    );
    if (agg.totalQty > availableStock) {
      const label = agg.hasMatrix
        ? `${agg.prod.title} (${agg.variant.color} / ${agg.variant.option})`
        : agg.prod.title;
      return {
        ok: false,
        reason: `Insufficient stock for ${label} (${availableStock} available).`,
      };
    }
  }

  // Re-sync cart item prices strictly from variants before calculating totals
  for (const line of resolvedLines) {
    line.item.effective_price_usd = line.unitPriceUsd;
    line.item.compare_at_price_usd = line.compareAtUsd;
  }
  state.serverQuote = null;
  const totals = calculateCartTotals({
    items: state.cart,
    promo: state.promo,
    currency: state.currency,
    siteConfig: state.siteConfig,
  });

  const now = new Date();
  const yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  const orderNumber = `KOVA-${yyyymmdd}-${rand}`;

  // Deduct stock strictly at variant level and roll up parent product stock
  for (const agg of variantTotals.values()) {
    if (agg.hasMatrix) {
      agg.variant.stock = Math.max(0, Math.floor(safeNumber(agg.variant.stock, 0)) - agg.totalQty);
      agg.prod.stock = getTotalProductStock(agg.prod);
    } else {
      agg.prod.stock = Math.max(0, Math.floor(safeNumber(agg.prod.stock, 0)) - agg.totalQty);
    }
  }

  const rate = resolveFxRate(state.siteConfig.usd_to_inr);
  const displayTotal = computeExactDisplayTotal(totals.totalUsd, state.currency, rate);

  const orderSnapshot = {
    order_number: orderNumber,
    customer_name: state.checkout.form.name,
    customer_email: normalizeEmail(state.checkout.form.email),
    customer_phone: state.checkout.form.phone || '',
    shipping_address: {
      address: state.checkout.form.address,
      city: state.checkout.form.city,
      postal: state.checkout.form.postal,
      country: state.checkout.form.country,
    },
    payment_method: normalizePaymentMethod(
      state.checkout.paymentMethod,
      state.currency,
      state.checkout.form.country,
      { onlineEnabled: true }
    ),
    demo_mode: true,
    display_currency: state.currency,
    exchange_rate_snapshot: rate,
    subtotal_usd: totals.subtotalUsd,
    discount_usd: totals.discountUsd,
    shipping_usd: totals.shippingUsd,
    total_usd: totals.totalUsd,
    display_total: displayTotal,
    promo_code: totals.promoEligible && state.promo ? state.promo.code : null,
    status: 'pending',
    items_json: resolvedLines.map((line) => ({
      product_id: line.prod.id,
      variant_id: line.variant.id || null,
      sku: line.variant.sku || line.prod.sku,
      title: line.prod.title,
      variant: `${line.variant.color} / ${line.variant.option}`,
      qty: line.qty,
      unit_price_usd: line.unitPriceUsd,
      compare_at_price_usd: line.compareAtUsd,
      image_url: line.variant.image_url || line.prod.image_url || null,
      line_total_usd: line.lineTotalUsd,
    })),
    created_at: now.toISOString(),
  };

  state.mockOrders.unshift(orderSnapshot);
  persistMockOrders();
  recordRecentOrder(orderSnapshot);

  state.checkout.lastOrder = orderSnapshot;
  state.cart = [];
  state.promo = null;
  resetCheckoutAttemptState();
  persistState();

  return { ok: true, order: orderSnapshot };
}

function mapOrderErrorToMessage(hint) {
  const code = String(hint || '').trim();
  if (code.startsWith('OUT_OF_STOCK:')) {
    return 'An item in your cart is out of stock. Please adjust quantity and try again.';
  }
  if (code.startsWith('PROMO_MIN_ORDER:')) {
    const minUsd = Number(code.slice('PROMO_MIN_ORDER:'.length));
    return `Promo requires a subtotal of at least ${formatMoney(
      Number.isFinite(minUsd) ? minUsd : 0,
      state.currency,
      state.siteConfig.usd_to_inr
    )}.`;
  }

  switch (code) {
    case 'INVALID_CUSTOMER_NAME':
      return 'Please provide your full name.';
    case 'INVALID_EMAIL':
      return 'Please provide a valid email address.';
    case 'INVALID_SHIPPING_ADDRESS':
      return 'Please complete all shipping address fields.';
    case 'INVALID_CURRENCY':
      return 'Selected currency is not supported.';
    case 'PAYMENT_METHOD_MISMATCH':
      return 'This payment method is not available for the selected currency.';
    case 'COD_COUNTRY_RESTRICTED':
      return 'Cash on Delivery is only available for shipping addresses in India.';
    case 'COD_PHONE_REQUIRED':
      return 'A valid phone number is required for Cash on Delivery.';
    case 'COD_MAX_LIMIT_EXCEEDED':
      return `Cash on Delivery is available only for orders up to ${formatMoney(COD_MAX_ORDER_USD, 'INR', state.siteConfig.usd_to_inr)}.`;
    case 'RATE_LIMIT_EXCEEDED':
      return 'Too many checkout attempts from your network. Please wait a minute and try again.';
    case 'CAPTCHA_REQUIRED':
    case 'CAPTCHA_FAILED':
      return 'Please complete the security CAPTCHA verification and try again.';
    case 'UNAUTHORIZED':
      return 'Your session has expired. Please sign in again and retry checkout.';
    case 'RATE_LIMIT_UNAVAILABLE':
      return 'Security verification service is temporarily unavailable. Please try again shortly.';
    case 'INVALID_IDEMPOTENCY_KEY':
    case 'IDEMPOTENCY_CONFLICT':
      return 'Checkout reference expired or conflicted. Please try placing your order again.';
    case 'EMPTY_CART':
      return 'Your cart is empty.';
    case 'TOO_MANY_ITEMS':
      return 'Too many distinct items in cart.';
    case 'INVALID_ITEM':
      return 'One or more items are no longer available. Please review your cart.';
    case 'INVALID_VARIANT':
      return 'One or more selected product variations are no longer available. Please review your cart.';
    case 'INVALID_QTY':
      return 'Invalid item quantity.';
    case 'MAX_QTY_EXCEEDED':
      return 'Maximum 100 units per product allowed.';
    case 'PROMO_INVALID':
      return 'Promo code is no longer valid. Remove it and try again.';
    case 'PROMO_EXPIRED':
      return 'Promo code has expired. Remove it and try again.';
    case 'PROMO_MAX_USES':
      return 'Promo code has reached its usage limit. Remove it and try again.';
    case 'SITE_CONFIG_MISSING':
      return 'Checkout is temporarily unavailable. Please try again shortly.';
    case 'ORDER_NUMBER_COLLISION':
      return 'Order creation failed. Please try again.';
    default:
      return 'Order could not be placed. Please try again.';
  }
}

function normalizeOrderSummary(data) {
  if (!data || typeof data !== 'object') return null;
  const coerceNum = (val, fallback = 0) => {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    ...data,
    subtotal_usd: coerceNum(data.subtotal_usd, 0),
    discount_usd: coerceNum(data.discount_usd, 0),
    shipping_usd: coerceNum(data.shipping_usd, 0),
    total_usd: coerceNum(data.total_usd, 0),
    display_total: coerceNum(data.display_total, 0),
    exchange_rate_snapshot: coerceNum(data.exchange_rate_snapshot, state.siteConfig.usd_to_inr),
    items_json: Array.isArray(data.items_json)
      ? data.items_json.map((item) => ({
          ...item,
          qty: Math.max(1, Math.floor(coerceNum(item?.qty, 1))),
          unit_price_usd: coerceNum(item?.unit_price_usd, 0),
          line_total_usd: coerceNum(item?.line_total_usd, 0),
        }))
      : [],
  };
}

/**
 * Submits checkout atomically via Supabase submit_order RPC, falling back to
 * submitMockOrder() when Supabase is unconfigured.
 */
export async function submitOrder() {
  if (IS_PRODUCTION_MISCONFIGURED) {
    clearCheckoutCaptchaToken();
    const backendLabel = isWooCommerceSelected() ? 'the WooCommerce proxy' : 'Supabase';
    return {
      ok: false,
      reason: `Configuration required — contact ${SUPPORT_EMAIL}. Checkout is disabled until ${backendLabel} is configured.`,
    };
  }
  const form = state.checkout.form;
  const useWoo = isWooCommerceSelected();
  const demoMode = !useWoo && (!isSupabaseConfigured || !supabase);
  const onlineEnabled = isOnlineCheckoutEnabledForStore();
  const resolvedMethod = normalizePaymentMethod(
    state.checkout.paymentMethod,
    state.currency,
    form.country,
    { onlineEnabled }
  );
  state.checkout.paymentMethod = resolvedMethod;

  if (useWoo && !isWooCommerceConfigured()) {
    clearCheckoutCaptchaToken();
    return {
      ok: false,
      reason: `Configuration required — contact ${SUPPORT_EMAIL}. Checkout is disabled until the WooCommerce proxy is configured.`,
    };
  }

  if (!resolvedMethod || (resolvedMethod !== 'cod' && !onlineEnabled)) {
    clearCheckoutCaptchaToken();
    return {
      ok: false,
      reason: isIndiaShippingCountry(form.country)
        ? 'Online payment coming soon — Cash on Delivery (India) available now.'
        : 'Online payment is temporarily unavailable. We cannot accept orders from your region yet.',
    };
  }

  if (resolvedMethod === 'cod') {
    if (!isIndiaShippingCountry(form.country)) {
      clearCheckoutCaptchaToken();
      return { ok: false, reason: 'Cash on Delivery is only available for shipping addresses in India.' };
    }
    const cleanPhone = String(form.phone || '').trim();
    if (!isValidPhone(cleanPhone)) {
      clearCheckoutCaptchaToken();
      return { ok: false, reason: 'A valid phone number is required for Cash on Delivery.' };
    }
    if (getCartTotals().totalUsd > COD_MAX_ORDER_USD) {
      clearCheckoutCaptchaToken();
      return {
        ok: false,
        reason: `Cash on Delivery is limited to orders up to ${formatMoney(COD_MAX_ORDER_USD, 'INR', state.siteConfig.usd_to_inr)}.`,
      };
    }
  }

  if (demoMode) {
    return submitMockOrder();
  }

  if (state.cart.length === 0) {
    clearCheckoutCaptchaToken();
    return { ok: false, reason: 'Your cart is empty.' };
  }

  const idempotencyKey = getOrCreateCheckoutIdempotencyKey();

  if (useWoo) {
    const submittedCaptchaToken = consumeCheckoutCaptchaToken();
    if (submittedCaptchaToken === null) {
      return { ok: false, reason: 'Please complete the CAPTCHA' };
    }
    if (CAPTCHA_PROVIDER && CAPTCHA_SITE_KEY && !submittedCaptchaToken) {
      return { ok: false, reason: 'Please complete the CAPTCHA' };
    }
    const wooPayload = mapKovaOrderToWooPayload({
      items: state.cart,
      form,
      promoCode: state.promo?.code || null,
      paymentMethod: resolvedMethod,
      currency: state.currency,
      idempotencyKey,
      captchaToken: submittedCaptchaToken,
      captchaProvider: CAPTCHA_PROVIDER || '',
    });
    const wooRes = await submitWooOrder(wooPayload, { allowedStoreUrl: WOOCOMMERCE_STORE_URL });
    if (!wooRes.ok) {
      clearCheckoutCaptchaToken();
      const hint = wooRes.error?.hint || '';
      if (hint === 'IDEMPOTENCY_CONFLICT' || hint === 'INVALID_IDEMPOTENCY_KEY') {
        state.checkout.attemptIdempotencyKey = null;
      }
      if (hint === 'WOOCOMMERCE_MISCONFIGURED') {
        return {
          ok: false,
          reason: `Configuration required — contact ${SUPPORT_EMAIL}. Checkout is disabled until the WooCommerce proxy is configured.`,
        };
      }
      return {
        ok: false,
        reason: hint ? mapOrderErrorToMessage(hint) : 'Order could not be placed. Please try again.',
      };
    }

    const normalized = normalizeOrderSummary(wooRes.order);
    if (!normalized) {
      clearCheckoutCaptchaToken();
      return { ok: false, reason: 'Order could not be placed. Please try again.' };
    }
    const enrichedOrder = {
      ...normalized,
      customer_name: normalized.customer_name || form.name,
      customer_email: normalized.customer_email || normalizeEmail(form.email),
      shipping_address: normalized.shipping_address?.address
        ? normalized.shipping_address
        : {
            address: form.address,
            city: form.city,
            state: form.state || '',
            postal: form.postal,
            country: form.country,
          },
      payment_url: wooRes.order.payment_url || null,
    };

    state.checkout.lastOrder = enrichedOrder;
    recordRecentOrder(enrichedOrder);

    state.cart = [];
    state.promo = null;
    resetCheckoutAttemptState();
    persistState();

    return { ok: true, order: enrichedOrder };
  }
  const payload = {
    p_items: state.cart.map((item) => ({
      product_id: item.id,
      variant_id: item.variant_id || null,
      color: item.color || null,
      option: item.option || null,
      qty: item.qty,
      variant: item.variant,
    })),
    p_customer_name: form.name,
    p_customer_email: normalizeEmail(form.email),
    p_customer_phone: form.phone || null,
    p_shipping_address: {
      address: form.address,
      city: form.city,
      state: form.state || '',
      postal: form.postal,
      country: form.country,
    },
    p_payment_method: resolvedMethod,
    p_promo_code: state.promo?.code || null,
    p_display_currency: state.currency,
    p_idempotency_key: idempotencyKey,
  };

  try {
    let data = null;
    let error = null;

    if (USE_CHECKOUT_EDGE_FUNCTION && NORMALIZED_SUPABASE_URL && NORMALIZED_SUPABASE_ANON_KEY) {
      const submittedCaptchaToken = consumeCheckoutCaptchaToken();
      if (submittedCaptchaToken === null) {
        return { ok: false, reason: 'Please complete the CAPTCHA' };
      }
      if (CAPTCHA_PROVIDER && CAPTCHA_SITE_KEY && !submittedCaptchaToken) {
        return { ok: false, reason: 'Please complete the CAPTCHA' };
      }
      if (typeof supabase?.functions?.invoke === 'function') {
        const { data: edgeData, error: edgeErr } = await supabase.functions.invoke('checkout', {
          body: {
            ...payload,
            captcha_token: submittedCaptchaToken,
            captcha_provider: CAPTCHA_PROVIDER || '',
          },
        });
        if (edgeErr) {
          const status = Number(edgeErr?.context?.status || 0);
          const edgeJson =
            typeof edgeErr?.context?.json === 'function'
              ? await edgeErr.context.json().catch(() => null)
              : null;
          error = {
            hint: edgeJson?.hint || (status === 429 ? 'RATE_LIMIT_EXCEEDED' : ''),
            message:
              edgeJson?.error ||
              edgeErr.message ||
              (status ? `HTTP ${status}` : 'Checkout Edge Function failed'),
          };
        } else {
          data = edgeData;
        }
      } else {
        error = { hint: '', message: 'Supabase Functions client unavailable for checkout.' };
      }
    } else {
      const staleToken = String(state.checkout.captchaToken || '').trim();
      clearCheckoutCaptchaToken();
      if (staleToken && hasConsumedCaptchaToken(staleToken)) {
        console.warn('[KOVA] Blocked attempted reuse of an already-submitted CAPTCHA token.');
        return { ok: false, reason: 'Please complete the CAPTCHA' };
      }
      const rpcRes = await supabase.rpc('submit_order', payload);
      data = rpcRes.data;
      error = rpcRes.error;
    }

    if (error) {
      clearCheckoutCaptchaToken();
      if (error.hint === 'IDEMPOTENCY_CONFLICT' || error.hint === 'INVALID_IDEMPOTENCY_KEY') {
        state.checkout.attemptIdempotencyKey = null;
      }
      if (error.hint) {
        return { ok: false, reason: mapOrderErrorToMessage(error.hint) };
      }
      if (/429|rate limit/i.test(String(error.message || ''))) {
        return { ok: false, reason: mapOrderErrorToMessage('RATE_LIMIT_EXCEEDED') };
      }
      if (/permission denied|42501/i.test(`${error.message || ''} ${error.code || ''}`)) {
        console.error(
          '[KOVA] Direct submit_order RPC is restricted to service_role; set USE_CHECKOUT_EDGE_FUNCTION=true and deploy supabase/functions/checkout (SETUP.md).'
        );
      }
      console.error('[KOVA] submit_order error:', error);
      return { ok: false, reason: 'Order could not be placed. Please try again.' };
    }

    const normalized = normalizeOrderSummary(data);
    if (!normalized) {
      clearCheckoutCaptchaToken();
      return { ok: false, reason: 'Order could not be placed. Please try again.' };
    }

    const enrichedOrder = {
      ...normalized,
      customer_name: form.name,
      customer_email: normalizeEmail(form.email),
      shipping_address: {
        address: form.address,
        city: form.city,
        postal: form.postal,
        country: form.country,
      },
    };

    state.checkout.lastOrder = enrichedOrder;
    recordRecentOrder(enrichedOrder);

    state.cart = [];
    state.promo = null;
    resetCheckoutAttemptState();
    persistState();

    return { ok: true, order: enrichedOrder };
  } catch (err) {
    clearCheckoutCaptchaToken();
    console.error('[KOVA] submitOrder network error:', err);
    return { ok: false, reason: 'Order could not be placed. Please try again.' };
  }
}

/**
 * [A7] Guest order lookup requiring both exact order number and matching email.
 */
export function lookupMockOrder(orderNumber, email) {
  const cleanNum = String(orderNumber || '').trim().toUpperCase();
  const cleanEmail = normalizeEmail(email);
  if (!cleanNum || !cleanEmail) return null;

  return (
    state.mockOrders.find(
      (o) =>
        String(o.order_number).toUpperCase() === cleanNum &&
        normalizeEmail(o.customer_email) === cleanEmail
    ) || null
  );
}

/**
 * Looks up a guest order via Supabase lookup_order RPC, falling back to
 * lookupMockOrder when Supabase is unconfigured.
 */
export async function lookupOrder(orderNumber, email) {
  state.lastLookupError = '';
  const cleanNum = String(orderNumber || '').trim().toUpperCase();
  const cleanEmail = normalizeEmail(email);
  if (!cleanNum || !cleanEmail) return null;

  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      state.lastLookupError = 'WooCommerce proxy URL is missing or invalid.';
      return null;
    }
    const wooRes = await lookupWooOrder(cleanNum, cleanEmail, {
      allowedStoreUrl: WOOCOMMERCE_STORE_URL,
    });
    if (!wooRes.ok) {
      if (wooRes.error?.hint === 'RATE_LIMIT_EXCEEDED' || wooRes.status === 429) {
        state.lastLookupError = 'Too many order lookup attempts. Please wait a minute and try again.';
      }
      return null;
    }
    return wooRes.order ? normalizeOrderSummary(wooRes.order) : null;
  }

  if (!isSupabaseConfigured || !supabase) {
    return lookupMockOrder(orderNumber, email);
  }

  try {
    const { data, error } = await supabase.rpc('lookup_order', {
      p_order_number: cleanNum,
      p_email: cleanEmail,
    });

    if (error) {
      if (error.hint === 'RATE_LIMIT_EXCEEDED' || /rate limit/i.test(String(error.message || ''))) {
        state.lastLookupError = 'Too many order lookup attempts. Please wait a minute and try again.';
      }
      return null;
    }

    return normalizeOrderSummary(data);
  } catch (err) {
    console.error('[KOVA] lookupOrder network error:', err);
    return null;
  }
}

/**
 * Subscribes a normalized email address to the Supabase subscribers table.
 * Maps duplicate unique violations (23505) to success without leaking list membership.
 */
export async function subscribeNewsletter(rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    return { ok: false, reason: 'Please enter a valid email address.' };
  }

  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      return { ok: false, reason: 'Newsletter signup is unavailable until the WooCommerce proxy is configured.' };
    }
    const wooRes = await subscribeWooNewsletter(email);
    if (!wooRes.ok) {
      return {
        ok: false,
        reason: wooRes.error?.message || 'Could not subscribe right now. Please try again.',
      };
    }
    return { ok: true, alreadySubscribed: Boolean(wooRes.data?.alreadySubscribed) };
  }

  if (!isSupabaseConfigured || !supabase) {
    console.info('[KOVA] Newsletter subscribe skipped — Supabase unconfigured');
    return { ok: true, offline: true };
  }

  try {
    const { error } = await supabase.from('subscribers').insert({ email });

    if (error) {
      if (error.code === '23505') {
        return { ok: true, alreadySubscribed: true };
      }
      console.error('[KOVA] subscribeNewsletter failed:', error);
      return { ok: false, reason: 'Could not subscribe right now. Please try again.' };
    }

    return { ok: true };
  } catch (err) {
    console.error('[KOVA] subscribeNewsletter network error:', err);
    return { ok: false, reason: 'Could not subscribe right now. Please try again.' };
  }
}

/**
 * Subscribes to Supabase Realtime updates on products and site_config (when configured).
 * Returns an unsubscribe cleanup callback.
 * @param {{ onProductsChange?: () => void, onSiteConfigChange?: () => void }} handlers
 * @returns {() => void}
 */
export function subscribeRealtimeUpdates({ onProductsChange, onSiteConfigChange } = {}) {
  if (isWooCommerceSelected() || !isSupabaseConfigured || !supabase || typeof supabase.channel !== 'function') {
    return () => {};
  }

  try {
    const channel = supabase
      .channel('kova-storefront-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'products' },
        () => {
          if (typeof onProductsChange === 'function') onProductsChange();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'product_variants' },
        () => {
          if (typeof onProductsChange === 'function') onProductsChange();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'site_config' },
        () => {
          if (typeof onSiteConfigChange === 'function') onSiteConfigChange();
        }
      )
      .subscribe();

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch {
        // Ignore cleanup errors
      }
    };
  } catch (err) {
    console.warn('[KOVA] Realtime subscription unavailable:', err);
    return () => {};
  }
}

/**
 * Records a back-in-stock alert subscription for an out-of-stock product or variant.
 * Supports Demo Mode offline persistence in sessionStorage when Supabase is unconfigured.
 */
export async function submitRestockRequest(productId, rawEmail, variantId = null) {
  const email = normalizeEmail(rawEmail);
  const prod = getProductById(productId);
  if (!prod || prod.active === false) {
    return { ok: false, reason: 'Product is not available for restock alerts.' };
  }
  if (!isValidEmail(email)) {
    return { ok: false, reason: 'Please enter a valid email address.' };
  }

  const rawVarId = variantId ? String(variantId).trim() : '';
  const matchedVariant = rawVarId && Array.isArray(prod.variants)
    ? prod.variants.find((v) => v.id === rawVarId) || null
    : null;
  const resolvedVariantId = matchedVariant?.id || rawVarId || null;

  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      return { ok: false, reason: 'Restock alerts are unavailable until the WooCommerce proxy is configured.' };
    }
    const wooRes = await submitWooRestock(productId, email, resolvedVariantId);
    if (!wooRes.ok) {
      return {
        ok: false,
        reason: wooRes.error?.message || 'Could not save restock alert. Please try again.',
      };
    }
    return { ok: true, alreadyRequested: Boolean(wooRes.data?.alreadyRequested) };
  }

  if (!isSupabaseConfigured || !supabase) {
    const key = 'kova_demo_restock_requests';
    const existing = safeReadStorage(key, [], 'session');
    const list = Array.isArray(existing) ? existing : [];
    const dup = list.some(
      (r) =>
        r.product_id === productId &&
        (r.variant_id || null) === resolvedVariantId &&
        r.email === email
    );
    if (!dup) {
      list.push({
        product_id: productId,
        variant_id: resolvedVariantId,
        email,
        created_at: new Date().toISOString(),
      });
      safeWriteStorage(key, list, 'session');
    }
    return { ok: true, alreadyRequested: dup, offline: true };
  }

  try {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const dbVariantId = resolvedVariantId && uuidRe.test(resolvedVariantId) ? resolvedVariantId : null;
    const { error } = await supabase.from('restock_requests').insert({
      product_id: productId,
      variant_id: dbVariantId,
      email,
    });
    if (error) {
      if (error.code === '23505') {
        return { ok: true, alreadyRequested: true };
      }
      return { ok: false, reason: 'Could not save restock alert. Please try again.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Network error while saving restock alert.' };
  }
}

/**
 * Synchronizes in-memory store state when localStorage changes in another browser tab.
 * Returns true if store state was updated for the given key.
 */
export function syncStateFromStorageEvent(storageKey) {
  let updated = false;

  if (storageKey === 'kova_theme' || storageKey === null) {
    const nextTheme = storageKey === null ? resolveInitialTheme() : safeReadString('kova_theme', state.theme);
    if (nextTheme === 'dark' || nextTheme === 'light') {
      state.theme = nextTheme;
      updated = true;
    }
  }

  if (storageKey === 'kova_currency' || storageKey === null) {
    const nextCurrency = safeReadString('kova_currency', 'INR');
    const resolved = SUPPORTED_CURRENCIES.includes(nextCurrency) ? nextCurrency : 'INR';
    if (storageKey === 'kova_currency' || state.currency !== resolved) {
      state.currency = resolved;
      state.serverQuote = null;
      state.checkout.paymentMethod = normalizePaymentMethod(
        state.checkout.paymentMethod,
        resolved,
        state.checkout.form?.country,
        { onlineEnabled: isOnlineCheckoutEnabledForStore() }
      );
      updated = true;
    }
  }

  if (
    storageKey === null ||
    ['kova_cart', 'kova_wishlist', 'kova_promo', 'kova_recently_viewed'].includes(storageKey)
  ) {
    const storedCart = safeReadStorage('kova_cart', []);
    const storedWishlist = safeReadStorage('kova_wishlist', []);
    const storedRecent = safeReadStorage('kova_recently_viewed', []);
    const storedPromo = safeReadStorage('kova_promo', null);
    reconcileCatalogCollections({
      rawCart: Array.isArray(storedCart) ? storedCart : [],
      rawWishlist: Array.isArray(storedWishlist) ? storedWishlist : [],
      rawRecent: Array.isArray(storedRecent) ? storedRecent : [],
      rawPromo: storedPromo,
      persist: false,
    });
    if (storageKey === null || storageKey === 'kova_cart' || storageKey === 'kova_promo') {
      state.checkout.attemptIdempotencyKey = null;
    }
    updated = true;
  }

  if (storageKey === 'kova_checkout_draft' || storageKey === null) {
    const draft = safeReadStorage('kova_checkout_draft', null, 'session');
    if (draft && typeof draft === 'object') {
      state.checkout.form = {
        name: String(draft.name || ''),
        email: String(draft.email || ''),
        phone: String(draft.phone || ''),
        address: String(draft.address || ''),
        city: String(draft.city || ''),
        state: String(draft.state || ''),
        postal: String(draft.postal || ''),
        country: String(draft.country || DEFAULT_COUNTRY_BY_CURRENCY[state.currency] || 'India'),
      };
      updated = true;
    }
  }

  return updated;
}
