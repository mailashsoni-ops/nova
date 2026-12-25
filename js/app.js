/**
 * KOVA Storefront Application Controller (Phase A)
 *
 * Pure modular frontend with local mock catalog, zero build step,
 * strict XSS-safe rendering, focus-trapped overlays, and centralized currency utilities.
 */

import {
  CANONICAL_HOST,
  CAPTCHA_PROVIDER,
  CAPTCHA_SITE_KEY,
  CATEGORIES,
  COMMON_COUNTRIES,
  DEFAULT_COUNTRY_BY_CURRENCY,
  EXCHANGE_RATE_INR,
  INDIAN_STATES,
  IS_PRODUCTION_MISCONFIGURED,
  ORDER_STATUS_META,
  ORDER_TIMELINE_STEPS,
  PAYMENTS_ONLINE_ENABLED,
  SITE_URL,
  SUPPORT_EMAIL,
  WOOCOMMERCE_STORE_URL,
  getPaymentMethodsForCurrency,
} from './config.js';
import { isSupabaseConfigured, isSupabaseSdkUnavailable, supabase } from './supabase-client.js';
import {
  fetchWooReviews,
  isWooCommerceConfigured,
  isWooCommerceSelected,
  sanitizeWooRedirectUrl,
} from './woocommerce-client.js';
import { initStorefrontV2 } from './features-v2.js';
import {
  MAX_QTY_PER_PRODUCT,
  addAllWishlistToCart,
  addToCart,
  applyPromoCode,
  clearCart,
  clearCartWarnings,
  clearCheckoutCaptchaToken,
  clearCheckoutDraft,
  dismissAnnouncement,
  getActiveProducts,
  getBundleProduct,
  getCartCrossSellProducts,
  getCartTotals,
  getDefaultVariantForProduct,
  getFilteredCatalogProducts,
  getProductById,
  getProductCartQty,
  getProductVariant,
  getRelatedProducts,
  getRemainingStock,
  getRemainingVariantStock,
  getTotalProductStock,
  hasConsumedCaptchaToken,
  isAnnouncementDismissed,
  isOnlineCheckoutEnabledForStore,
  loadActivePromoCodes,
  loadProducts,
  loadSiteConfig,
  lookupOrder,
  moveCartItemToWishlist,
  persistState,
  recordRecentlyViewed,
  refreshPriceCeiling,
  removeCartItem,
  removePromoCode,
  saveCheckoutDraft,
  setCurrency,
  state,
  submitOrder,
  submitRestockRequest,
  subscribeNewsletter,
  subscribeRealtimeUpdates,
  syncCartQuoteFromServer,
  syncStateFromStorageEvent,
  syncStoredPromoWithServer,
  toggleTheme,
  toggleWishlist,
  updateCartQty,
} from './store.js';
import {
  COD_MAX_ORDER_USD,
  bindImageFallbacks,
  computeDeliveryEstimate,
  copyTextToClipboard,
  createFocusTrap,
  debounce,
  escapeHtml,
  formatDisplayAmount,
  formatLineTotal,
  formatMoney,
  formatOrderDate,
  getCompareAtPriceUsd,
  getEffectivePriceUsd,
  getRemainingCountdown,
  getSavingsPercent,
  getSavingsUsd,
  getValidPaymentMethods,
  isIndiaShippingCountry,
  isValidEmail,
  isValidIndianPin,
  isValidPhone,
  lockBodyScroll,
  normalizeEmail,
  normalizePaymentMethod,
  resetBodyScrollLock,
  safeNumber,
  sanitizeHexColor,
  sanitizeImageUrl,
  unlockBodyScroll,
} from './utils.js';

// [A8] Legal & Contact modal content (counsel review before entity launch is documented in SETUP.md)
const LEGAL_DOCUMENTS = {
  contact: {
    title: 'Contact KOVA Studio',
    subtitle: 'Customer Support & Order Assistance',
    sections: [
      {
        heading: 'Customer Support',
        body: `Email ${SUPPORT_EMAIL} for order updates, product sizing, warranty claims, or return authorization. Standard response time is 1 business day (Mon-Fri, 9:00 AM-6:00 PM UTC).`,
      },
      {
        heading: 'Self-Service Order Lookup',
        body: 'Use Track Order in the storefront header with your order reference and email address, or sign in to My Account to view shipment tracking and link past guest orders.',
      },
      {
        heading: 'Returns & Warranty Dispatch',
        body: 'Approved warranty replacements and 30-day returns include step-by-step carrier instructions and the regional return destination on your ticket.',
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    subtitle: 'Effective Date: December 2026',
    sections: [
      {
        heading: 'Information We Collect',
        body: 'We collect only the contact, shipping, and order details necessary to fulfill purchases, verify guest order lookups, maintain customer accounts, and deliver requested newsletter or restock notifications.',
      },
      {
        heading: 'Zero Third-Party Ad Trackers',
        body: 'KOVA does not sell customer data or run third-party behavioral advertising trackers. Browser storage is used strictly for cart state, theme/currency preferences, and authenticated sessions.',
      },
      {
        heading: 'Access & Deletion Requests',
        body: `You may update or clear saved profile defaults at any time in My Account, or email ${SUPPORT_EMAIL} to request access to or deletion of stored order contact records.`,
      },
    ],
  },
  shipping: {
    title: 'Shipping & Returns',
    subtitle: 'Dispatch Windows & 30-Day Return Guarantee',
    sections: [
      {
        heading: 'Shipping Rates & Thresholds',
        body: 'Orders whose post-discount subtotal meets or exceeds the active free-shipping threshold qualify for complimentary standard dispatch; orders below carry a flat shipping fee displayed before payment.',
      },
      {
        heading: 'Tracking & Fulfillment',
        body: 'Orders dispatch after payment confirmation. Once shipped, your carrier details and tracking number (with one-click copy) are available via Track Order in the storefront header and inside My Account. If a tracking number is not listed immediately after dispatch, it will appear once the carrier scans the package.',
      },
      {
        heading: '30-Day Returns',
        body: `Unopened or gently tested items in original packaging may be returned within 30 days of delivery. Contact ${SUPPORT_EMAIL} with your order reference and email to request a return authorization.`,
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    subtitle: 'Storefront Terms & Limited Warranty',
    sections: [
      {
        heading: 'Pricing & Availability',
        body: 'All product prices, promotional codes, shipping totals, and variant inventory quantities are verified server-side at checkout. Unpaid orders remain pending until payment confirmation.',
      },
      {
        heading: '2-Year Limited Warranty',
        body: 'Electronics, lighting, and everyday carry hardware include a limited 2-year manufacturing warranty covering material and workmanship defects under normal intended use.',
      },
      {
        heading: 'Order Inquiries',
        body: `Questions regarding order terms, billing, or warranty eligibility can be directed to ${SUPPORT_EMAIL} with your order number.`,
      },
    ],
  },
};

const pdpState = {
  productId: null,
  colorIdx: 0,
  optionIdx: 0,
  qty: 1,
  stockWarning: '',
};

const bundleUiState = {
  productId: null,
  colorIdx: 0,
  optionIdx: 0,
};

let customerSessionSyncBound = false;
let customerAuthSubscription = null;

const pdpReviewsState = {
  productId: null,
  reviews: [],
  loading: false,
  error: '',
  eligible: null,
  eligibilityLoading: false,
  editingReviewId: null,
  confirmDeleteReviewId: null,
  deleting: false,
  selectedRating: 5,
  draftComment: '',
  nameMode: 'profile',
  customDisplayName: '',
  submitting: false,
};

const overlayRegistry = new Map();
const openOverlayStack = [];
let flashTimerInterval = null;
let lastPromoInlineMsg = '';
let cartClearConfirmPending = false;
let cartClearConfirmTimer = null;
let lastRenderedOrderForPrint = null;
let realtimeUnsubscribe = null;
let lastRenderedCheckoutStep = null;
let initialUrlMaxPriceUsd = null;
let storefrontV2 = null;

const customerAccountState = {
  user: null,
  profile: null,
};

function updateHeaderAccountUI() {
  const link = document.getElementById('header-account-link');
  const dot = document.getElementById('header-account-dot');
  if (!link) return;

  const user = customerAccountState.user;
  const fullName = String(
    customerAccountState.profile?.full_name || user?.user_metadata?.full_name || ''
  ).trim();

  if (user) {
    const identity = fullName || user.email || 'Account';
    link.title = `Signed in as ${identity}`;
    link.setAttribute('aria-label', `My Account (Signed in as ${identity})`);
    dot?.classList.remove('hidden');
  } else {
    link.removeAttribute('title');
    link.setAttribute('aria-label', 'My Account');
    dot?.classList.add('hidden');
  }
}

function prefillCheckoutFromProfile({ force = false } = {}) {
  const user = customerAccountState.user;
  if (!user) return false;

  const profile = customerAccountState.profile || {};
  const addr =
    profile.default_address && typeof profile.default_address === 'object'
      ? profile.default_address
      : {};

  const profileName = String(profile.full_name || user.user_metadata?.full_name || '').trim();
  const profileEmail = normalizeEmail(user.email || '');
  const profilePhone = String(profile.phone || '').trim();
  const profileAddress = String(addr.address || '').trim();
  const profileCity = String(addr.city || '').trim();
  const profileState = String(addr.state || '').trim();
  const profilePostal = String(addr.postal || '').trim();
  const profileCountry = String(addr.country || '').trim();

  const f = state.checkout.form;
  const hadNoAddressDraft =
    !String(f.address || '').trim() &&
    !String(f.city || '').trim() &&
    !String(f.state || '').trim() &&
    !String(f.postal || '').trim();

  let changed = false;

  if ((force || !String(f.name || '').trim()) && profileName) {
    f.name = profileName;
    changed = true;
  }
  if ((force || !String(f.email || '').trim()) && profileEmail) {
    f.email = profileEmail;
    changed = true;
  }
  if ((force || !String(f.phone || '').trim()) && profilePhone) {
    f.phone = profilePhone;
    changed = true;
  }
  if ((force || !String(f.address || '').trim()) && profileAddress) {
    f.address = profileAddress;
    changed = true;
  }
  if ((force || !String(f.city || '').trim()) && profileCity) {
    f.city = profileCity;
    changed = true;
  }
  if ((force || !String(f.state || '').trim()) && profileState) {
    f.state = profileState;
    changed = true;
  }
  if ((force || !String(f.postal || '').trim()) && profilePostal) {
    f.postal = profilePostal;
    changed = true;
  }
  if ((force || !String(f.country || '').trim() || hadNoAddressDraft) && profileCountry) {
    f.country = profileCountry;
    changed = true;
  }

  if (changed) {
    saveCheckoutDraft();
  }
  return changed;
}

async function fetchCustomerProfile(userId) {
  if (!isSupabaseConfigured || !supabase || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('customer_profiles')
      .select('full_name, phone, default_address')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      console.warn('[KOVA] Customer profile lookup skipped:', error.message || error.code);
      return null;
    }
    return data || null;
  } catch (err) {
    console.warn('[KOVA] Customer profile lookup error:', err);
    return null;
  }
}

async function applyCustomerSession(session, { isSignOutEvent = false } = {}) {
  const wasSignedIn = Boolean(customerAccountState.user);

  if (!session?.user) {
    customerAccountState.user = null;
    customerAccountState.profile = null;
    if (isSignOutEvent && wasSignedIn) {
      clearCheckoutDraft();
    }
    updateHeaderAccountUI();
    if (overlayRegistry.get('checkout')?.isOpen && state.checkout.step === 1) {
      preserveFocusWithin(document.getElementById('checkout-body'), () =>
        renderCheckout({ focusHeading: false })
      );
    }
    if (overlayRegistry.get('quickview')?.isOpen && pdpState.productId) {
      pdpReviewsState.eligible = false;
      pdpReviewsState.eligibilityLoading = false;
      pdpReviewsState.editingReviewId = null;
      pdpReviewsState.confirmDeleteReviewId = null;
      renderPdpReviewsSection();
    }
    return;
  }

  customerAccountState.user = session.user;
  customerAccountState.profile = await fetchCustomerProfile(session.user.id);
  updateHeaderAccountUI();
  const prefillChanged = prefillCheckoutFromProfile({ force: false });

  if (prefillChanged && overlayRegistry.get('checkout')?.isOpen && state.checkout.step === 1) {
    preserveFocusWithin(document.getElementById('checkout-body'), () =>
      renderCheckout({ focusHeading: false })
    );
  }
  if (overlayRegistry.get('quickview')?.isOpen && pdpState.productId) {
    await checkPdpReviewEligibility(pdpState.productId);
    renderPdpReviewsSection();
  }
}

const isRemoteBackendLive = () =>
  isWooCommerceSelected()
    ? isWooCommerceConfigured()
    : Boolean(isSupabaseConfigured && supabase);
const isDemoModeActive = () =>
  !isWooCommerceSelected() && (!isSupabaseConfigured || !supabase);

async function initCustomerSessionSync() {
  if (isWooCommerceSelected() || !isSupabaseConfigured || !supabase) {
    updateHeaderAccountUI();
    return;
  }

  try {
    const { data } = await supabase.auth.getSession();
    await applyCustomerSession(data?.session || null);
  } catch (err) {
    console.warn('[KOVA] Customer session init warning:', err);
  }

  if (!customerSessionSyncBound) {
    customerSessionSyncBound = true;
    const { data: authSubData } = supabase.auth.onAuthStateChange((event, session) => {
      applyCustomerSession(session || null, {
        isSignOutEvent: event === 'SIGNED_OUT',
      });
    });
    customerAuthSubscription = authSubData?.subscription || null;

    window.addEventListener('storage', (e) => {
      if (e.key !== 'kova_customer_auth') return;
      supabase.auth
        .getSession()
        .then(({ data }) =>
          applyCustomerSession(data?.session || null, {
            isSignOutEvent: !data?.session,
          })
        )
        .catch(() => {});
    });
  }
}

function formatOrderDisplayTotal(order) {
  const orderRate = Number(order?.exchange_rate_snapshot) || state.siteConfig.usd_to_inr;
  const rawCurrency = String(order?.display_currency || state.currency || 'INR').toUpperCase();
  if (rawCurrency === 'USD') {
    return formatMoney(order?.total_usd || 0, 'INR', orderRate);
  }
  if (
    order &&
    order.display_total !== null &&
    order.display_total !== undefined &&
    Number.isFinite(Number(order.display_total))
  ) {
    return formatDisplayAmount(Number(order.display_total), 'INR');
  }
  return formatMoney(order?.total_usd || 0, 'INR', orderRate);
}

// ===========================================================================
// Focus Preservation & Safe URL Helpers
// ===========================================================================
function preserveFocusWithin(containerEl, renderFn) {
  if (!containerEl) {
    renderFn();
    return;
  }
  const active = document.activeElement;
  let descriptor = null;
  if (active instanceof HTMLElement && containerEl.contains(active)) {
    descriptor = {
      id: active.id || '',
      action: active.dataset?.action || '',
      productId: active.dataset?.productId || '',
      colorIdx: active.dataset?.colorIdx || '',
      optionIdx: active.dataset?.optionIdx || '',
      cartKey: active.dataset?.cartKey || '',
      method: active.dataset?.method || '',
      selectionStart: 'selectionStart' in active ? active.selectionStart : null,
      selectionEnd: 'selectionEnd' in active ? active.selectionEnd : null,
    };
  }

  renderFn();

  if (!descriptor) return;
  let nextEl = null;
  if (descriptor.id) {
    nextEl = containerEl.querySelector(`#${CSS.escape(descriptor.id)}`);
  } else if (descriptor.action) {
    const candidates = Array.from(containerEl.querySelectorAll(`[data-action="${CSS.escape(descriptor.action)}"]`));
    nextEl = candidates.find(
      (el) =>
        (el.dataset.productId || '') === descriptor.productId &&
        (el.dataset.colorIdx || '') === descriptor.colorIdx &&
        (el.dataset.optionIdx || '') === descriptor.optionIdx &&
        (el.dataset.cartKey || '') === descriptor.cartKey &&
        (el.dataset.method || '') === descriptor.method
    );
  }

  if (nextEl && !nextEl.hasAttribute('disabled')) {
    try {
      nextEl.focus({ preventScroll: true });
    } catch {
      nextEl.focus();
    }
    if (
      descriptor.selectionStart !== null &&
      descriptor.selectionEnd !== null &&
      typeof nextEl.setSelectionRange === 'function'
    ) {
      try {
        nextEl.setSelectionRange(descriptor.selectionStart, descriptor.selectionEnd);
      } catch {
        // Ignore input types that reject setSelectionRange
      }
    }
  }
}

function canMutateUrl() {
  try {
    return (
      typeof window !== 'undefined' &&
      window.history &&
      typeof window.history.replaceState === 'function' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

function syncUrlState(activeProductSlug = null) {
  if (!canMutateUrl()) return;
  try {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    if (state.category && state.category !== 'All') params.set('category', state.category);
    else params.delete('category');

    const q = state.search.trim();
    if (q) params.set('q', q);
    else params.delete('q');

    if (state.saleOnly) params.set('sale', '1');
    else params.delete('sale');

    if (state.inStockOnly) params.set('stock', '1');
    else params.delete('stock');

    if (state.sort && state.sort !== 'featured') params.set('sort', state.sort);
    else params.delete('sort');

    if (!state.priceCeiling.isEmpty && state.maxPriceUSD < state.priceCeiling.max) {
      params.set('maxPrice', String(state.maxPriceUSD));
    } else {
      params.delete('maxPrice');
    }

    const pdpSlug =
      activeProductSlug !== null
        ? activeProductSlug
        : overlayRegistry.get('quickview')?.isOpen && pdpState.productId
          ? getProductById(pdpState.productId)?.slug || null
          : null;
    if (pdpSlug) params.set('product', pdpSlug);
    else params.delete('product');

    const queryStr = params.toString();
    const nextUrl = `${url.pathname}${queryStr ? `?${queryStr}` : ''}${url.hash}`;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // Ignore history errors in restricted sandboxes
  }
}

function getInitialUrlProductSlug() {
  try {
    const params = new URLSearchParams(window.location.search);
    const cat = params.get('category');
    if (cat && cat.trim()) {
      state.category = cat.trim();
    }
    const q = params.get('q');
    if (q) {
      state.search = q;
    }
    if (params.get('sale') === '1') {
      state.saleOnly = true;
    }
    if (params.get('stock') === '1') {
      state.inStockOnly = true;
    }
    const sort = params.get('sort');
    if (sort && ['featured', 'popular', 'discount', 'price-asc', 'price-desc', 'rating'].includes(sort)) {
      state.sort = sort;
    }
    const maxPriceRaw = params.get('maxPrice');
    const maxPriceParsed = maxPriceRaw !== null && maxPriceRaw.trim() !== '' ? Number(maxPriceRaw) : NaN;
    if (Number.isFinite(maxPriceParsed) && maxPriceParsed >= 0) {
      initialUrlMaxPriceUsd = maxPriceParsed;
    }
    return params.get('product') || null;
  } catch {
    return null;
  }
}

// ===========================================================================
// Toast System ([A7] aria-live="polite", safe textContent only)
// ===========================================================================
function showToast(message, type = 'default') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  const style =
    type === 'error'
      ? 'bg-red-600 text-white'
      : 'bg-obsidian dark:bg-white text-white dark:text-obsidian';

  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.className = `pointer-events-auto px-4 py-3 rounded-2xl shadow-xl text-xs font-semibold flex items-center gap-2 transform translate-y-4 opacity-0 transition-all duration-300 ${style}`;

  const dot = document.createElement('span');
  dot.className = `w-1.5 h-1.5 rounded-full shrink-0 ${type === 'error' ? 'bg-white' : 'bg-vermilion'}`;
  dot.setAttribute('aria-hidden', 'true');

  const textSpan = document.createElement('span');
  textSpan.textContent = String(message || '');

  toast.append(dot, textSpan);
  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-4', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('translate-y-4', 'opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, 2800);
}

// ===========================================================================
// Overlay, Focus Trap & Scroll-Lock Management ([A6])
// ===========================================================================
function registerOverlay(id, { type, panelEl, backdropEl, closeFn }) {
  const trap = createFocusTrap(panelEl);
  overlayRegistry.set(id, { id, type, panelEl, backdropEl, trap, closeFn, isOpen: false });
}

function openOverlay(id) {
  const entry = overlayRegistry.get(id);
  if (!entry || entry.isOpen) return;

  entry.isOpen = true;
  openOverlayStack.push(id);
  lockBodyScroll();
  entry.panelEl?.removeAttribute('inert');

  if (entry.type === 'modal') {
    entry.panelEl.classList.remove('hidden');
    entry.panelEl.classList.add('flex');
    entry.panelEl.setAttribute('aria-hidden', 'false');
  } else {
    entry.backdropEl?.classList.remove('hidden');
    entry.panelEl.classList.remove('translate-x-full');
    entry.panelEl.setAttribute('aria-hidden', 'false');
  }

  updateMobileCartBar();
  entry.trap.activate();
}

function closeOverlay(id) {
  const entry = overlayRegistry.get(id);
  if (!entry || !entry.isOpen) return;

  entry.isOpen = false;
  const idx = openOverlayStack.lastIndexOf(id);
  if (idx !== -1) openOverlayStack.splice(idx, 1);

  if (entry.type === 'modal') {
    entry.panelEl.classList.add('hidden');
    entry.panelEl.classList.remove('flex');
    entry.panelEl.setAttribute('aria-hidden', 'true');
  } else {
    entry.backdropEl?.classList.add('hidden');
    entry.panelEl.classList.add('translate-x-full');
    entry.panelEl.setAttribute('aria-hidden', 'true');
    entry.panelEl?.setAttribute('inert', '');
  }

  if (id === 'quickview') {
    syncUrlState('');
  } else if (id === 'cart') {
    cartClearConfirmPending = false;
    if (cartClearConfirmTimer) {
      clearTimeout(cartClearConfirmTimer);
      cartClearConfirmTimer = null;
    }
    lastPromoInlineMsg = '';
  } else if (id === 'checkout') {
    lastRenderedCheckoutStep = null;
    teardownCheckoutCaptchaWidget();
    clearCheckoutCaptchaToken();
  }

  entry.trap.deactivate();
  unlockBodyScroll();
  updateMobileCartBar();
}

function closeTopOverlay() {
  if (openOverlayStack.length === 0) return;
  const topId = openOverlayStack[openOverlayStack.length - 1];
  const entry = overlayRegistry.get(topId);
  if (entry) entry.closeFn();
}

function closeAllOverlays() {
  while (openOverlayStack.length > 0) {
    closeTopOverlay();
  }
  resetBodyScrollLock();
}

// ===========================================================================
// Theme, Currency & Announcement Rendering ([A1][A3][A4][A5])
// ===========================================================================
function applyTheme() {
  const isDark = state.theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  const themeBtn = document.getElementById('theme-btn');
  if (themeBtn) {
    themeBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', isDark ? '#0A0A0C' : '#F7F7F5');
  }
}

function formatFxRateLabel(rawRate) {
  const num = Number(rawRate);
  const safe = Number.isFinite(num) && num > 0 ? num : EXCHANGE_RATE_INR;
  return Number.isInteger(safe) ? String(safe) : safe.toFixed(2).replace(/\.?0+$/, '');
}

function syncCanonicalMetadata() {
  if (typeof document === 'undefined') return;
  const fallbackOrigin =
    typeof window !== 'undefined' &&
    window.location &&
    /^https?:$/i.test(window.location.protocol)
      ? `${window.location.origin}${window.location.pathname}`
          .replace(/index\.html$/i, '')
          .replace(/\/+$/, '')
      : '';
  const base = SITE_URL || (CANONICAL_HOST ? `https://${CANONICAL_HOST}` : fallbackOrigin);
  if (!base) return;
  const resolvedUrl = `${base.replace(/\/+$/, '')}/`;

  const canonicalEl =
    document.getElementById('kova-canonical-link') || document.querySelector('link[rel="canonical"]');
  if (canonicalEl) canonicalEl.setAttribute('href', resolvedUrl);

  const ogUrlEl =
    document.getElementById('kova-og-url') || document.querySelector('meta[property="og:url"]');
  if (ogUrlEl) ogUrlEl.setAttribute('content', resolvedUrl);

  const ldEl = document.getElementById('kova-store-jsonld');
  if (ldEl && ldEl.textContent) {
    try {
      const ld = JSON.parse(ldEl.textContent);
      ld.url = resolvedUrl;
      ldEl.textContent = JSON.stringify(ld);
    } catch {
      // Preserve existing JSON-LD if malformed
    }
  }
}

function renderDemoModeBanner() {
  const banner = document.getElementById('demo-mode-banner');
  const textEl = document.getElementById('demo-mode-banner-text');
  const dotEl = banner?.querySelector('span.rounded-full');
  const footerPayNote = document.getElementById('footer-payments-note');
  const useWoo = isWooCommerceSelected();
  const isDemoMode = isDemoModeActive();

  if (footerPayNote) {
    footerPayNote.textContent = IS_PRODUCTION_MISCONFIGURED
      ? `Configuration required — contact ${SUPPORT_EMAIL}`
      : useWoo
        ? isWooCommerceConfigured()
          ? 'Secure checkout via WooCommerce'
          : 'WooCommerce proxy not configured'
        : isDemoMode
          ? 'DEMO — no payment taken'
          : PAYMENTS_ONLINE_ENABLED
            ? ''
            : 'Cash on Delivery (India) available now · Online payment coming soon';
  }

  if (!banner || !textEl) return;

  const setBannerStyle = (isError) => {
    banner.setAttribute('role', isError ? 'alert' : 'status');
    banner.classList.toggle('bg-red-600', isError);
    banner.classList.toggle('text-white', isError);
    banner.classList.toggle('border-red-700', isError);
    banner.classList.toggle('font-semibold', isError);
    banner.classList.toggle('bg-amber-500/15', !isError);
    banner.classList.toggle('text-amber-900', !isError);
    banner.classList.toggle('dark:text-amber-200', !isError);
    banner.classList.toggle('border-amber-500/25', !isError);
    if (dotEl) {
      dotEl.classList.toggle('bg-white', isError);
      dotEl.classList.toggle('bg-amber-500', !isError);
    }
  };

  if (IS_PRODUCTION_MISCONFIGURED) {
    setBannerStyle(true);
    const target = useWoo ? 'the WooCommerce proxy' : 'Supabase';
    textEl.textContent = `Configuration required — contact ${SUPPORT_EMAIL}. Storefront checkout is disabled until ${target} is configured.`;
    banner.classList.remove('hidden');
    return;
  }

  if (useWoo) {
    if (!isWooCommerceConfigured()) {
      setBannerStyle(true);
      textEl.textContent = 'Configuration required — set a valid HTTPS WOOCOMMERCE_PROXY_URL in window.__KOVA_ENV__ or js/config.js.';
      banner.classList.remove('hidden');
      return;
    }
    setBannerStyle(false);
    if (state.catalogSource === 'fallback') {
      textEl.textContent = 'Offline — showing cached catalog; live WooCommerce checkout and order tracking require reconnection.';
      banner.classList.remove('hidden');
      return;
    }
    banner.classList.add('hidden');
    return;
  }

  setBannerStyle(false);

  if (!isSupabaseConfigured) {
    textEl.textContent = isSupabaseSdkUnavailable
      ? 'Demo Mode — Supabase SDK unreachable (running locally with mock catalog · no payment taken)'
      : 'Demo Mode — Connect Supabase in js/config.js (preview checkout: no payment taken)';
    banner.classList.remove('hidden');
    return;
  }

  if (state.catalogSource === 'fallback') {
    textEl.textContent = 'Offline — showing cached catalog; live checkout and order tracking require reconnection.';
    banner.classList.remove('hidden');
    return;
  }

  banner.classList.add('hidden');
}

function renderAnnouncementBar() {
  const bar = document.getElementById('announcement-bar');
  const textEl = document.getElementById('announcement-text');
  if (!bar || !textEl) return;

  const rawTemplate = state.siteConfig.announcement;
  if (isAnnouncementDismissed() || !rawTemplate || !String(rawTemplate).trim()) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');

  const thresholdFormatted = formatMoney(
    state.siteConfig.free_shipping_threshold_usd,
    state.currency,
    state.siteConfig.usd_to_inr
  );

  const makeCopyBtn = (code) => {
    const safeCode = escapeHtml(String(code).toUpperCase());
    return `<button type="button" data-action="copy-announce-promo" data-code="${safeCode}" class="font-mono font-bold underline decoration-vermilion underline-offset-2 hover:text-vermilion transition-colors" title="Click to copy promo code">${safeCode}</button>`;
  };

  // Safely escape announcement template while rendering {THRESHOLD} and any {CODE:...} or "use code <CODE>" promo token
  const parts = String(rawTemplate).split(
    /(\{THRESHOLD\}|\{CODE:[A-Z0-9_-]{2,32}\}|\buse\s+code\s+[A-Z0-9_-]{2,32}\b)/gi
  );
  textEl.innerHTML = parts
    .map((part) => {
      if (/^\{THRESHOLD\}$/i.test(part)) {
        return `<span class="font-mono font-semibold text-vermilion">${escapeHtml(thresholdFormatted)}</span>`;
      }
      const codeTagMatch = part.match(/^\{CODE:([A-Z0-9_-]{2,32})\}$/i);
      if (codeTagMatch) {
        return makeCopyBtn(codeTagMatch[1]);
      }
      const useCodeMatch = part.match(/^(use\s+code\s+)([A-Z0-9_-]{2,32})$/i);
      if (useCodeMatch) {
        return `${escapeHtml(useCodeMatch[1])}${makeCopyBtn(useCodeMatch[2])}`;
      }
      return escapeHtml(part);
    })
    .join('');
}

function renderPriceSliderUI() {
  const slider = document.getElementById('price-slider');
  const valEl = document.getElementById('price-slider-val');
  const boundsEl = document.getElementById('price-range-bounds');
  if (!slider || !valEl) return;

  const { min, max, isEmpty } = state.priceCeiling;
  slider.min = String(min);
  slider.max = String(max);
  slider.step = max <= 100 ? '5' : '10';
  slider.disabled = isEmpty;

  const activeVal = isEmpty ? max : Math.min(max, Math.max(min, state.maxPriceUSD));
  slider.value = String(activeVal);

  const rate = state.siteConfig.usd_to_inr;
  valEl.textContent = formatMoney(activeVal, state.currency, rate);

  if (boundsEl) {
    boundsEl.textContent = `${formatMoney(min, state.currency, rate)} – ${formatMoney(max, state.currency, rate)}`;
  }
}

function renderNewArrivalCard() {
  const card = document.getElementById('new-arrival-card');
  if (!card) return;
  const activeProducts = getActiveProducts();
  if (activeProducts.length === 0) {
    card.classList.add('hidden');
    return;
  }

  const inStockProducts = activeProducts.filter((p) => getTotalProductStock(p) > 0);
  const featured =
    inStockProducts.find((p) => String(p.badge || '').trim().toLowerCase() === 'new' && !p.is_bundle) ||
    inStockProducts.find((p) => String(p.badge || '').trim().toLowerCase() === 'new') ||
    inStockProducts.find((p) => !p.is_bundle) ||
    inStockProducts[0] ||
    null;

  const target = featured || activeProducts.find((p) => !p.is_bundle) || activeProducts[0];
  const isBackSoon = !featured;

  card.classList.remove('hidden');
  card.dataset.productId = target.id;
  card.setAttribute('aria-label', `View details for ${target.title}`);

  const imgEl = document.getElementById('new-arrival-img');
  const badgeEl = document.getElementById('new-arrival-badge');
  const titleEl = document.getElementById('new-arrival-title');
  const priceEl = document.getElementById('new-arrival-price');
  const subEl = document.getElementById('new-arrival-subtitle');

  const defVar = getDefaultVariantForProduct(target);
  const imgUrl = sanitizeImageUrl(defVar?.image_url) || sanitizeImageUrl(target.image_url);
  if (imgEl) {
    imgEl.alt = target.title;
    imgEl.setAttribute('data-fallback-label', target.title);
    imgEl.classList.remove('hidden');
    delete imgEl.dataset.fallbackBound;
    imgEl.parentElement?.querySelector('.img-fallback-placeholder')?.remove();
    if (imgUrl) {
      imgEl.src = imgUrl;
    } else {
      imgEl.removeAttribute('src');
    }
    bindImageFallbacks(card);
  }
  if (badgeEl) {
    badgeEl.textContent = isBackSoon
      ? 'Restocking'
      : target.badge
        ? String(target.badge)
        : 'Featured Drop';
  }
  if (titleEl) titleEl.textContent = target.title;
  if (priceEl) {
    priceEl.textContent = isBackSoon
      ? 'Out of stock'
      : formatMoney(
          getEffectivePriceUsd(target, defVar),
          state.currency,
          state.siteConfig.usd_to_inr
        );
  }
  if (subEl) {
    const specsPreview = Array.isArray(target.specs) && target.specs.length > 0
      ? target.specs[0]
      : target.category;
    subEl.textContent = isBackSoon ? 'Back in stock soon →' : `${specsPreview} →`;
  }
}

function syncCurrencyUI() {
  renderAnnouncementBar();
  renderNewArrivalCard();
  renderPriceSliderUI();
  renderCatalog();
  renderBundleSection();
  renderRecentlyViewed();
  renderWishlist();
  renderCart();
  if (pdpState.productId && overlayRegistry.get('quickview')?.isOpen) {
    renderQuickView();
  }
  if (overlayRegistry.get('checkout')?.isOpen) {
    renderCheckout();
  }
  storefrontV2?.refreshCompare?.();
  if (state.cart.length > 0) {
    void refreshServerCartQuote();
  }
}

function updateFlashTimerTick() {
  const card = document.getElementById('flash-sale-card');
  const bentoStack = document.getElementById('hero-right-bento');
  if (!card) return;

  const remaining = getRemainingCountdown(state.siteConfig.sale_ends_at);
  if (!remaining.active) {
    card.classList.add('hidden');
    if (bentoStack) bentoStack.classList.remove('sm:grid-cols-2');
    if (flashTimerInterval) {
      clearInterval(flashTimerInterval);
      flashTimerInterval = null;
    }
    return;
  }

  card.classList.remove('hidden');
  if (bentoStack) bentoStack.classList.add('sm:grid-cols-2');

  const dEl = document.getElementById('timer-days');
  const hEl = document.getElementById('timer-hours');
  const mEl = document.getElementById('timer-mins');
  const sEl = document.getElementById('timer-secs');
  if (dEl) dEl.textContent = remaining.days;
  if (hEl) hEl.textContent = remaining.hours;
  if (mEl) mEl.textContent = remaining.mins;
  if (sEl) sEl.textContent = remaining.secs;
}

function startFlashTimer() {
  if (flashTimerInterval) {
    clearInterval(flashTimerInterval);
    flashTimerInterval = null;
  }
  updateFlashTimerTick();
  const initial = getRemainingCountdown(state.siteConfig.sale_ends_at);
  if (initial.active) {
    flashTimerInterval = setInterval(updateFlashTimerTick, 1000);
  }
}

// ===========================================================================
// Category Bento & Pills
// ===========================================================================
function renderCategoryBento() {
  const el = document.getElementById('category-bento');
  if (!el) return;
  const activeProducts = getActiveProducts();

  el.innerHTML = CATEGORIES.map((cat) => {
    const count = activeProducts.filter((p) => p.category === cat.id).length;
    const imgUrl = sanitizeImageUrl(cat.img);
    return `
      <button
        type="button"
        data-action="nav-filter"
        data-cat="${escapeHtml(cat.id)}"
        class="relative rounded-2xl overflow-hidden h-36 sm:h-44 text-left p-4 flex flex-col justify-end group img-fallback-bg border border-black/8 dark:border-white/10 shadow-sm hover:shadow-lg transition-all"
      >
        <img
          src="${escapeHtml(imgUrl)}"
          alt="${escapeHtml(cat.title)}"
          loading="lazy"
          decoding="async"
          data-fallback="true"
          data-fallback-label="${escapeHtml(cat.title)}"
          class="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
        />
        <div class="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" aria-hidden="true"></div>
        <div class="relative z-10 text-white">
          <span class="font-mono text-[10px] uppercase tracking-wider text-white/75">${count} Items</span>
          <h3 class="font-bold text-base sm:text-lg leading-tight">${escapeHtml(cat.title)}</h3>
          <p class="text-[11px] text-white/70 hidden sm:block">${escapeHtml(cat.subtitle)}</p>
        </div>
      </button>
    `;
  }).join('');

  bindImageFallbacks(el);
}

function renderCatalogCategoryPills() {
  const defaultCats = CATEGORIES.map((c) => c.id);
  const seen = new Set(defaultCats);
  const extraCats = [];

  for (const p of getActiveProducts()) {
    const cat = String(p?.category || '').trim();
    if (cat && !seen.has(cat)) {
      seen.add(cat);
      extraCats.push(cat);
    }
  }
  if (state.category && state.category !== 'All' && !seen.has(state.category)) {
    seen.add(state.category);
    extraCats.push(state.category);
  }
  extraCats.sort((a, b) => a.localeCompare(b));

  const cats = ['All', ...defaultCats, ...extraCats];

  const renderPillsInto = (container, actionName, compact = false) => {
    if (!container) return;
    container.innerHTML = cats
      .map((c) => {
        const active = state.category === c;
        return `
          <button
            type="button"
            data-action="${actionName}"
            data-cat="${escapeHtml(c)}"
            aria-pressed="${active ? 'true' : 'false'}"
            class="${compact ? 'px-3 py-1 text-[11px]' : 'px-4 py-1.5 text-xs'} rounded-full font-semibold whitespace-nowrap transition-all ${
              active
                ? 'bg-obsidian dark:bg-white text-white dark:text-obsidian'
                : 'bg-offwhite dark:bg-darkbg text-obsidian/70 dark:text-white/70 hover:text-obsidian dark:hover:text-white'
            }"
          >${escapeHtml(c)}</button>
        `;
      })
      .join('');
  };

  renderPillsInto(document.getElementById('catalog-cat-pills'), 'set-category', false);
  renderPillsInto(document.getElementById('mobile-cat-pills'), 'nav-filter', true);

  document.querySelectorAll('.nav-cat-link').forEach((btn) => {
    const isMatch = btn.dataset.cat === state.category;
    btn.classList.toggle('text-obsidian', isMatch);
    btn.classList.toggle('dark:text-white', isMatch);
    btn.classList.toggle('font-bold', isMatch);
  });
}

function renderCatalogStatusBanner() {
  const banner = document.getElementById('catalog-status-banner');
  const textEl = document.getElementById('catalog-status-text');
  if (!banner || !textEl) return;

  if (state.catalogError) {
    textEl.textContent = state.catalogError;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function renderActiveFiltersBar() {
  const bar = document.getElementById('active-filters-bar');
  if (!bar) return;

  const chips = [];
  if (state.category !== 'All') {
    chips.push({ key: 'category', label: `Category: ${state.category}` });
  }
  if (state.search.trim()) {
    chips.push({ key: 'search', label: `Search: "${state.search.trim()}"` });
  }
  if (!state.priceCeiling.isEmpty && state.maxPriceUSD < state.priceCeiling.max) {
    chips.push({
      key: 'price',
      label: `Max: ${formatMoney(state.maxPriceUSD, state.currency, state.siteConfig.usd_to_inr)}`,
    });
  }
  if (state.saleOnly) {
    chips.push({ key: 'sale', label: 'On Sale Only' });
  }
  if (state.inStockOnly) {
    chips.push({ key: 'stock', label: 'In Stock Only' });
  }
  if (state.sort !== 'featured') {
    const sortLabels = {
      popular: 'Most Popular',
      discount: 'Biggest Savings',
      'price-asc': 'Price: Low → High',
      'price-desc': 'Price: High → Low',
      rating: 'Top Rated',
    };
    chips.push({ key: 'sort', label: `Sort: ${sortLabels[state.sort] || state.sort}` });
  }

  if (chips.length === 0) {
    bar.innerHTML = '';
    bar.classList.add('hidden');
    bar.classList.remove('flex');
    return;
  }

  bar.classList.remove('hidden');
  bar.classList.add('flex');
  bar.innerHTML =
    chips
      .map(
        (c) => `
      <button
        type="button"
        data-action="clear-filter"
        data-filter="${escapeHtml(c.key)}"
        class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium bg-white dark:bg-darkcard border border-black/10 dark:border-white/15 hover:border-vermilion hover:text-vermilion transition-colors"
      >
        <span>${escapeHtml(c.label)}</span>
        <span aria-hidden="true" class="font-bold">&times;</span>
      </button>
    `
      )
      .join('') +
    `<button type="button" id="chips-clear-all" data-action="clear-all-filters" class="text-[11px] font-semibold text-vermilion hover:underline ml-1">Clear all</button>`;
}

// ===========================================================================
// Catalog Grid, Skeletons & Empty States ([A2][A3][A6][A7][A9])
// ===========================================================================
function renderSkeletonCards(count = 8) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="rounded-2xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 overflow-hidden flex flex-col" aria-hidden="true">
        <div class="aspect-[4/3] skeleton-shimmer"></div>
        <div class="p-4 space-y-3">
          <div class="flex justify-between">
            <div class="h-3 w-16 rounded skeleton-shimmer"></div>
            <div class="h-3 w-12 rounded skeleton-shimmer"></div>
          </div>
          <div class="h-4 w-3/4 rounded skeleton-shimmer"></div>
          <div class="flex gap-1.5">
            <div class="w-4 h-4 rounded-full skeleton-shimmer"></div>
            <div class="w-4 h-4 rounded-full skeleton-shimmer"></div>
          </div>
          <div class="pt-3 border-t border-black/6 dark:border-white/8 space-y-2.5">
            <div class="h-5 w-20 rounded skeleton-shimmer"></div>
            <div class="grid grid-cols-2 gap-2">
              <div class="h-8 rounded-xl skeleton-shimmer"></div>
              <div class="h-8 rounded-xl skeleton-shimmer"></div>
            </div>
          </div>
        </div>
      </div>
    `
    )
    .join('');
}

function getProductPaletteAndOptions(product) {
  const baseColors = Array.isArray(product?.colors) ? product.colors : [];
  const baseOptions = Array.isArray(product?.options) ? product.options : [];
  const variants = Array.isArray(product?.variants) ? product.variants : [];

  const colorMap = new Map();
  baseColors.forEach((c) => {
    const name = String(c?.name || '').trim();
    if (!name) return;
    colorMap.set(name.toLowerCase(), {
      name,
      hex: sanitizeHexColor(c?.hex || '#18181B'),
    });
  });
  variants.forEach((v) => {
    const name = String(v?.color || '').trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (!colorMap.has(key)) {
      colorMap.set(key, { name, hex: '#18181B' });
    }
  });
  const colors = colorMap.size > 0 ? Array.from(colorMap.values()) : [{ name: 'Standard', hex: '#18181B' }];

  const optionMap = new Map();
  baseOptions.forEach((o) => {
    const name = String(o || '').trim();
    if (name && !optionMap.has(name.toLowerCase())) {
      optionMap.set(name.toLowerCase(), name);
    }
  });
  variants.forEach((v) => {
    const name = String(v?.option || '').trim();
    if (name && !optionMap.has(name.toLowerCase())) {
      optionMap.set(name.toLowerCase(), name);
    }
  });
  const options = optionMap.size > 0 ? Array.from(optionMap.values()) : ['Standard'];

  return { colors, options };
}

function getStockBadgeForCount(stockValue, { showCount = false, unavailable = false } = {}) {
  if (unavailable) {
    return {
      text: 'Unavailable Combination',
      classes: 'bg-zinc-500/20 text-obsidian/70 dark:text-white/70',
      isOut: true,
      isLow: false,
      isUnavailable: true,
    };
  }
  const stock = Math.max(0, Math.floor(safeNumber(stockValue, 0)));
  if (stock === 0) {
    return {
      text: 'Out of Stock',
      classes: 'bg-red-600/90 text-white',
      isOut: true,
      isLow: false,
      isUnavailable: false,
    };
  }
  if (stock <= 5) {
    return {
      text: `Only ${stock} left`,
      classes: 'bg-amber-500/95 text-obsidian',
      isOut: false,
      isLow: true,
      isUnavailable: false,
    };
  }
  return {
    text: showCount ? `In Stock (${stock})` : 'In Stock',
    classes: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    isOut: false,
    isLow: false,
    isUnavailable: false,
  };
}

function getStockStatusBadge(product) {
  return getStockBadgeForCount(product?.stock);
}

function buildCatalogCardPriceHtml(view, currency, rate) {
  return `
    <span class="text-base font-bold">${escapeHtml(formatMoney(view.effPriceUsd, currency, rate))}</span>
    ${
      view.savingsUsd > 0 && view.compareAtUsd !== null
        ? `<span class="text-xs line-through text-obsidian/60 dark:text-white/60">${escapeHtml(formatMoney(view.compareAtUsd, currency, rate))}</span>
           <span class="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">Save ${escapeHtml(formatMoney(view.savingsUsd, currency, rate))}</span>`
        : ''
    }
  `;
}

function getCatalogCardVariantView(prod, colorIdx) {
  const { colors, options } = getProductPaletteAndOptions(prod);
  const safeIdx = Math.min(colors.length - 1, Math.max(0, colorIdx));
  const activeColor = colors[safeIdx];
  const hasMatrix = Array.isArray(prod.variants) && prod.variants.length > 0;
  const defaultVar = getDefaultVariantForProduct(prod, activeColor.name);
  const activeOption = defaultVar?.option || options[0];

  const stockMeta = getStockStatusBadge(prod);
  const variantStock = defaultVar ? defaultVar.stock : (hasMatrix ? 0 : prod.stock);
  const remainingForVariant = getRemainingVariantStock(prod.id, activeColor.name, activeOption);
  const remainingStock = getRemainingStock(prod.id);
  const isVariantOut = stockMeta.isOut || variantStock <= 0;
  const isDisabled = isVariantOut || remainingForVariant <= 0;

  const effPriceUsd = getEffectivePriceUsd(prod, defaultVar);
  const compareAtUsd = getCompareAtPriceUsd(prod, defaultVar);
  const savingsUsd = getSavingsUsd(prod, defaultVar);
  const savingsPct = getSavingsPercent(prod, defaultVar);

  const topBadgeText = isVariantOut
    ? 'Out of Stock'
    : savingsPct > 0
      ? `-${savingsPct}%`
      : prod.badge || '';

  const topBadgeToneClass = isVariantOut
    ? 'bg-red-600 text-white'
    : savingsPct > 0
      ? 'bg-vermilion text-white'
      : 'bg-obsidian/85 dark:bg-white/90 text-white dark:text-obsidian';
  const topBadgeClass = `absolute top-3 left-3 px-2.5 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase ${topBadgeToneClass}${topBadgeText ? '' : ' hidden'}`;

  const imgUrl = sanitizeImageUrl(defaultVar?.image_url) || sanitizeImageUrl(prod.image_url);
  const addBtnLabel = isVariantOut
    ? 'Out of Stock'
    : remainingForVariant <= 0 || remainingStock === 0
      ? 'Max in Cart'
      : 'Add to Cart';

  return {
    colors,
    options,
    safeIdx,
    activeColor,
    hasMatrix,
    defaultVar,
    activeOption,
    stockMeta,
    variantStock,
    remainingForVariant,
    remainingStock,
    isVariantOut,
    isDisabled,
    effPriceUsd,
    compareAtUsd,
    savingsUsd,
    savingsPct,
    topBadgeText,
    topBadgeClass,
    imgUrl,
    addBtnLabel,
  };
}

function updateCardColorSelection(productId, colorIdx) {
  const card = document.querySelector(`[data-product-card="${CSS.escape(productId)}"]`);
  const prod = getProductById(productId);
  if (!card || !prod) {
    renderCatalog();
    return;
  }

  const rate = state.siteConfig.usd_to_inr;
  const view = getCatalogCardVariantView(prod, colorIdx);

  card.querySelectorAll('[data-action="select-color"]').forEach((btn) => {
    const idx = Number(btn.dataset.colorIdx || 0);
    const isSelected = idx === view.safeIdx;
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    btn.classList.toggle('ring-2', isSelected);
    btn.classList.toggle('ring-vermilion', isSelected);
    btn.classList.toggle('ring-offset-2', isSelected);
    btn.classList.toggle('dark:ring-offset-darkcard', isSelected);
    btn.classList.toggle('scale-110', isSelected);
    btn.classList.toggle('opacity-75', !isSelected);
  });

  const labelEl = card.querySelector(`[data-card-color-label="${CSS.escape(productId)}"]`);
  if (labelEl) labelEl.textContent = view.activeColor.name;

  const imgEl = card.querySelector(`[data-card-image="${CSS.escape(productId)}"]`);
  if (imgEl) {
    const currentSrc = imgEl.getAttribute('src') || '';
    if (currentSrc !== view.imgUrl) {
      imgEl.parentElement?.querySelector('.img-fallback-placeholder')?.remove();
      imgEl.classList.remove('hidden');
      delete imgEl.dataset.fallbackBound;
      imgEl.setAttribute('src', view.imgUrl);
      imgEl.alt = view.activeColor?.name ? `${prod.title} — ${view.activeColor.name}` : prod.title;
      if (imgEl.parentElement) {
        bindImageFallbacks(imgEl.parentElement);
      }
    }
  }

  const topBadgeEl = card.querySelector(`[data-card-top-badge="${CSS.escape(productId)}"]`);
  if (topBadgeEl) {
    topBadgeEl.textContent = view.topBadgeText;
    topBadgeEl.className = view.topBadgeClass;
  }

  const priceWrapEl = card.querySelector(`[data-card-price-wrap="${CSS.escape(productId)}"]`);
  if (priceWrapEl) {
    priceWrapEl.innerHTML = buildCatalogCardPriceHtml(view, state.currency, rate);
  }

  const addBtn =
    card.querySelector('[data-card-cta]') ||
    card.querySelector('[data-action="add-to-cart"], [data-v2-action="open-restock"]');
  if (addBtn) {
    delete addBtn.dataset.v2Action;
    delete addBtn.dataset.variantId;
    delete addBtn.dataset.variantLabel;
    addBtn.dataset.action = 'add-to-cart';
    addBtn.dataset.productId = prod.id;
    addBtn.dataset.color = view.activeColor.name;
    addBtn.dataset.option = view.activeOption;
    addBtn.disabled = view.isDisabled;
    addBtn.setAttribute('aria-disabled', view.isDisabled ? 'true' : 'false');
    addBtn.textContent = view.addBtnLabel;
    addBtn.className = `py-2 rounded-xl text-xs font-semibold transition-colors ${
      view.isDisabled
        ? 'bg-black/10 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed'
        : 'bg-obsidian dark:bg-white text-white dark:text-obsidian hover:bg-vermilion dark:hover:bg-vermilion dark:hover:text-white active:scale-95'
    }`;
  }
  storefrontV2?.decorateCatalog(card);
}

function renderCatalog() {
  const grid = document.getElementById('product-grid');
  const empty = document.getElementById('empty-state');
  const emptyTitle = document.getElementById('empty-state-title');
  const emptySub = document.getElementById('empty-state-subtitle');
  const emptyBtn = document.getElementById('empty-reset-btn');
  const countEl = document.getElementById('catalog-count');
  if (!grid || !empty) return;

  renderCatalogStatusBanner();
  renderActiveFiltersBar();

  if (state.catalogLoading) {
    if (countEl) countEl.textContent = 'Loading catalog...';
    empty.classList.add('hidden');
    grid.innerHTML = renderSkeletonCards(8);
    return;
  }

  const activeProducts = getActiveProducts();
  const list = getFilteredCatalogProducts();

  if (countEl) {
    countEl.textContent = `Showing ${list.length} of ${activeProducts.length} items`;
  }

  if (activeProducts.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    if (emptyTitle) emptyTitle.textContent = 'Catalog is currently empty';
    if (emptySub) emptySub.textContent = 'Check back soon for new KOVA releases.';
    if (emptyBtn) emptyBtn.classList.add('hidden');
    return;
  }

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    if (emptyTitle) emptyTitle.textContent = 'No products match your filters';
    if (emptySub) emptySub.textContent = 'Try adjusting your price range or clearing search terms.';
    if (emptyBtn) emptyBtn.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  const rate = state.siteConfig.usd_to_inr;

  grid.innerHTML = list
    .map((p) => {
      const isWished = state.wishlist.includes(p.id);
      const view = getCatalogCardVariantView(p, state.activeColors[p.id] || 0);
      const {
        colors,
        options,
        safeIdx: colorIdx,
        activeColor,
        hasMatrix,
        activeOption: defaultOption,
        stockMeta,
        isDisabled,
        topBadgeText,
        topBadgeClass,
        imgUrl,
        addBtnLabel,
      } = view;
      const inCartQty = getProductCartQty(p.id);
      const revCount = safeNumber(p.rating_count ?? p.reviews, 0);
      const revAvg = Number(p.rating_avg ?? p.rating);
      const ratingText =
        revCount > 0 && Number.isFinite(revAvg)
          ? `★ ${revAvg.toFixed(1)} (${revCount})`
          : 'No reviews';

      return `
        <article data-product-card="${escapeHtml(p.id)}" class="group rounded-2xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 overflow-hidden flex flex-col hover:shadow-xl transition-all duration-300">
          <div class="relative aspect-[4/3] img-fallback-bg overflow-hidden">
            <div
              role="button"
              tabindex="0"
              data-action="open-pdp"
              data-product-id="${escapeHtml(p.id)}"
              aria-label="View details for ${escapeHtml(p.title)}"
              class="absolute inset-0 cursor-pointer"
            >
              <img
                data-card-image="${escapeHtml(p.id)}"
                src="${escapeHtml(imgUrl)}"
                alt="${escapeHtml(activeColor?.name ? `${p.title} — ${activeColor.name}` : p.title)}"
                loading="lazy"
                decoding="async"
                data-fallback="true"
                data-fallback-label="${escapeHtml(p.title)}"
                class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />

              <span data-card-top-badge="${escapeHtml(p.id)}" class="${topBadgeClass}">${escapeHtml(topBadgeText)}</span>

              ${
                stockMeta.isLow
                  ? `<span class="absolute bottom-3 left-3 px-2.5 py-0.5 rounded-full font-mono text-[10px] font-bold ${stockMeta.classes}">${escapeHtml(stockMeta.text)}</span>`
                  : ''
              }

              ${
                inCartQty > 0
                  ? `<span class="absolute bottom-3 right-3 px-2 py-0.5 rounded-full bg-obsidian/85 dark:bg-white/90 text-white dark:text-obsidian font-mono text-[10px] font-bold">${inCartQty} in cart</span>`
                  : ''
              }
            </div>

            <button
              type="button"
              data-action="toggle-wishlist"
              data-product-id="${escapeHtml(p.id)}"
              aria-label="${isWished ? `Remove ${escapeHtml(p.title)} from wishlist` : `Save ${escapeHtml(p.title)} to wishlist`}"
              aria-pressed="${isWished ? 'true' : 'false'}"
              class="absolute top-3 right-3 z-10 w-8 h-8 rounded-full backdrop-blur-md bg-white/85 dark:bg-darkbg/85 flex items-center justify-center shadow-sm hover:scale-110 transition-transform"
            >
              <svg class="w-4 h-4 ${isWished ? 'fill-vermilion text-vermilion' : 'text-obsidian dark:text-white'}" fill="${isWished ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/>
              </svg>
            </button>
          </div>

          <div class="p-4 flex-1 flex flex-col justify-between gap-3">
            <div>
              <div class="flex items-center justify-between text-[11px] font-mono text-obsidian/60 dark:text-white/60">
                <span>${escapeHtml(p.category)}${p.is_bundle ? ' · Bundle' : ''}</span>
                <span>${escapeHtml(ratingText)}</span>
              </div>
              <h3 class="mt-1 leading-snug">
                <button
                  type="button"
                  data-action="open-pdp"
                  data-product-id="${escapeHtml(p.id)}"
                  class="text-left font-bold text-sm sm:text-base hover:text-vermilion transition-colors"
                >${escapeHtml(p.title)}</button>
              </h3>

              <div class="flex items-center gap-1.5 mt-2.5" role="group" aria-label="Color options for ${escapeHtml(p.title)}">
                ${colors
                  .map(
                    (c, idx) => `
                    <button
                      type="button"
                      data-action="select-color"
                      data-product-id="${escapeHtml(p.id)}"
                      data-color-idx="${idx}"
                      aria-label="Color: ${escapeHtml(c.name)}"
                      aria-pressed="${idx === colorIdx ? 'true' : 'false'}"
                      title="${escapeHtml(c.name)}"
                      class="w-4 h-4 rounded-full border border-black/20 dark:border-white/25 transition-transform ${
                        idx === colorIdx
                          ? 'ring-2 ring-vermilion ring-offset-2 dark:ring-offset-darkcard scale-110'
                          : 'opacity-75 hover:opacity-100'
                      }"
                      style="background-color: ${sanitizeHexColor(c.hex)}"
                    ></button>
                  `
                  )
                  .join('')}
                <span data-card-color-label="${escapeHtml(p.id)}" class="text-[10px] text-obsidian/60 dark:text-white/60 ml-1 truncate">${escapeHtml(activeColor.name)}</span>
              </div>
            </div>

            <div class="pt-3 border-t border-black/6 dark:border-white/8 space-y-2.5">
              <div class="flex items-baseline justify-between gap-2 font-mono">
                <div data-card-price-wrap="${escapeHtml(p.id)}" class="flex flex-wrap items-baseline gap-2">
                  ${buildCatalogCardPriceHtml(view, state.currency, rate)}
                </div>
                ${
                  options.length > 1 || hasMatrix
                    ? `<span class="text-[10px] text-obsidian/60 dark:text-white/60 shrink-0">${hasMatrix ? `${p.variants.length} vars` : `${options.length} opts`}</span>`
                    : ''
                }
              </div>

              <div data-card-actions class="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-action="open-pdp"
                  data-product-id="${escapeHtml(p.id)}"
                  class="py-2 rounded-xl text-xs font-semibold border border-black/12 dark:border-white/15 hover:border-obsidian dark:hover:border-white transition-colors"
                >Quick View</button>
                <button
                  type="button"
                  data-card-cta="${escapeHtml(p.id)}"
                  data-action="add-to-cart"
                  data-product-id="${escapeHtml(p.id)}"
                  data-color="${escapeHtml(activeColor.name)}"
                  data-option="${escapeHtml(defaultOption)}"
                  ${isDisabled ? 'disabled aria-disabled="true"' : ''}
                  class="py-2 rounded-xl text-xs font-semibold transition-colors ${
                    isDisabled
                      ? 'bg-black/10 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed'
                      : 'bg-obsidian dark:bg-white text-white dark:text-obsidian hover:bg-vermilion dark:hover:bg-vermilion dark:hover:text-white active:scale-95'
                  }"
                >${escapeHtml(addBtnLabel)}</button>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  bindImageFallbacks(grid);
  storefrontV2?.decorateCatalog(grid);
}

// ===========================================================================
// Featured Bundle Banner ([A3][A7])
// ===========================================================================
function getBundleSelectionState(bundle) {
  const { colors, options } = getProductPaletteAndOptions(bundle);
  const hasMatrix = Array.isArray(bundle.variants) && bundle.variants.length > 0;
  if (bundleUiState.productId !== bundle.id) {
    bundleUiState.productId = bundle.id;
    const defVar = getDefaultVariantForProduct(bundle);
    const defColorIdx = defVar
      ? colors.findIndex((c) => c.name.toLowerCase() === defVar.color.toLowerCase())
      : 0;
    const defOptIdx = defVar
      ? options.findIndex((o) => o.toLowerCase() === defVar.option.toLowerCase())
      : 0;
    bundleUiState.colorIdx = defColorIdx >= 0 ? defColorIdx : 0;
    bundleUiState.optionIdx = defOptIdx >= 0 ? defOptIdx : 0;
  }

  bundleUiState.colorIdx = Math.min(Math.max(0, bundleUiState.colorIdx), Math.max(0, colors.length - 1));
  bundleUiState.optionIdx = Math.min(Math.max(0, bundleUiState.optionIdx), Math.max(0, options.length - 1));

  const activeColor = colors[bundleUiState.colorIdx] || { name: 'Default', hex: '#141414' };
  const activeOption = options[bundleUiState.optionIdx] || 'Standard';
  const selectedVariant = getProductVariant(bundle, activeColor.name, activeOption);
  const variantMissing = hasMatrix && !selectedVariant;

  return {
    colors,
    options,
    colorIdx: bundleUiState.colorIdx,
    optionIdx: bundleUiState.optionIdx,
    activeColor,
    activeOption,
    selectedVariant,
    hasMatrix,
    variantMissing,
  };
}

function formatBundleHeadingTitle(rawTitle) {
  const clean = String(rawTitle || '').trim();
  if (!clean) return '';
  if (/^(a|an)\s+/i.test(clean)) return clean;
  const stripped = clean.replace(/^the\s+/i, '').trim();
  return stripped ? `The ${stripped}` : clean;
}

function renderBundleSection() {
  const section = document.getElementById('bundle-deal');
  const bundle = getBundleProduct();
  if (!section) return;

  if (!bundle) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');

  const rate = state.siteConfig.usd_to_inr;
  const sel = getBundleSelectionState(bundle);
  const effPriceUsd = sel.selectedVariant
    ? getEffectivePriceUsd(bundle, sel.selectedVariant)
    : getEffectivePriceUsd(bundle);
  const compareAtUsd = sel.selectedVariant
    ? getCompareAtPriceUsd(bundle, sel.selectedVariant)
    : getCompareAtPriceUsd(bundle);
  const savingsPct = sel.selectedVariant
    ? getSavingsPercent(bundle, sel.selectedVariant)
    : getSavingsPercent(bundle);
  const savingsUsd = sel.selectedVariant
    ? getSavingsUsd(bundle, sel.selectedVariant)
    : getSavingsUsd(bundle);
  const variantStock = sel.selectedVariant
    ? Math.max(0, Math.floor(safeNumber(sel.selectedVariant.stock, 0)))
    : (sel.hasMatrix ? 0 : Math.max(0, Math.floor(safeNumber(bundle.stock, 0))));
  const remaining = sel.variantMissing
    ? 0
    : getRemainingVariantStock(bundle.id, sel.activeColor.name, sel.activeOption);
  const isOut = sel.variantMissing || variantStock <= 0;
  const isLow = !isOut && variantStock <= 5;

  const titleEl = document.getElementById('bundle-heading');
  const descEl = document.getElementById('bundle-description');
  const saleEl = document.getElementById('bundle-sale-price');
  const origEl = document.getElementById('bundle-orig-price');
  const saveBadgeEl = document.getElementById('bundle-savings-badge');
  const stockBadgeEl = document.getElementById('bundle-stock-badge');
  const selectorsEl = document.getElementById('bundle-variant-selectors');
  const addBtn = document.getElementById('bundle-add-btn');

  if (titleEl && bundle.title) titleEl.textContent = formatBundleHeadingTitle(bundle.title);
  if (descEl && bundle.description) {
    descEl.textContent = bundle.description;
  }
  if (saleEl) saleEl.textContent = formatMoney(effPriceUsd, state.currency, rate);
  if (origEl) {
    origEl.textContent = formatMoney(compareAtUsd ?? effPriceUsd, state.currency, rate);
    origEl.classList.toggle('hidden', savingsUsd <= 0 || compareAtUsd === null);
  }
  if (saveBadgeEl) {
    saveBadgeEl.textContent =
      savingsUsd > 0
        ? `SAVE ${savingsPct}% (${formatMoney(savingsUsd, state.currency, rate)})`
        : 'CURATED KIT';
  }
  if (stockBadgeEl) {
    stockBadgeEl.textContent = sel.variantMissing
      ? 'Combination Unavailable'
      : isOut
        ? 'Out of Stock'
        : isLow
          ? `Only ${variantStock} left`
          : `${variantStock} Kits Available`;
  }

  if (selectorsEl) {
    selectorsEl.innerHTML = `
      ${
        sel.colors.length > 0
          ? `<div class="space-y-1.5">
               <p class="font-mono text-[10px] uppercase tracking-wider text-white/65">
                 Finish: <strong class="text-white">${escapeHtml(sel.activeColor.name)}</strong>
               </p>
               <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Bundle color variants">
                 ${sel.colors
                   .map((c, i) => {
                     const colorHasStock =
                       !sel.hasMatrix ||
                       bundle.variants.some(
                         (v) => v.color.toLowerCase() === c.name.toLowerCase() && v.stock > 0
                       );
                     const pressed = i === sel.colorIdx;
                     return `
                       <button
                         type="button"
                         data-action="bundle-color"
                         data-color-idx="${i}"
                         aria-label="Bundle finish: ${escapeHtml(c.name)}${!colorHasStock ? ' (Out of stock)' : ''}"
                         aria-pressed="${pressed ? 'true' : 'false'}"
                         title="${escapeHtml(c.name)}"
                         class="w-6 h-6 rounded-full border border-white/30 transition-all ${
                           pressed ? 'ring-2 ring-vermilion ring-offset-2 ring-offset-obsidian dark:ring-offset-darkcard scale-110' : ''
                         } ${!colorHasStock && !pressed ? 'opacity-45' : ''}"
                         style="background-color:${sanitizeHexColor(c.hex)}"
                       ></button>
                     `;
                   })
                   .join('')}
               </div>
             </div>`
          : ''
      }
      ${
        sel.options.length > 0
          ? `<div class="space-y-1.5">
               <p class="font-mono text-[10px] uppercase tracking-wider text-white/65">Kit Configuration</p>
               <div class="flex flex-wrap gap-2" role="group" aria-label="Bundle configuration variants">
                 ${sel.options
                   .map((opt, i) => {
                     const comboVar = getProductVariant(bundle, sel.activeColor.name, opt);
                     const optInStock = !sel.hasMatrix || (comboVar && comboVar.stock > 0);
                     const pressed = i === sel.optionIdx;
                     return `
                       <button
                         type="button"
                         data-action="bundle-option"
                         data-option-idx="${i}"
                         aria-pressed="${pressed ? 'true' : 'false'}"
                         class="px-3 py-1 rounded-full font-mono text-[11px] border transition-colors ${
                           pressed
                             ? 'bg-white text-obsidian border-white font-bold'
                             : optInStock
                               ? 'border-white/25 text-white/85 hover:border-vermilion'
                               : 'border-white/15 text-white/60 line-through'
                         }"
                       >${escapeHtml(opt)}</button>
                     `;
                   })
                   .join('')}
               </div>
             </div>`
          : ''
      }
    `;
  }

  if (addBtn) {
    const disabled = sel.variantMissing || isOut || remaining === 0;
    addBtn.disabled = disabled;
    addBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    addBtn.dataset.color = sel.activeColor.name;
    addBtn.dataset.option = sel.activeOption;
    addBtn.textContent = sel.variantMissing
      ? 'Combination Unavailable'
      : isOut
        ? 'Bundle Out of Stock'
        : remaining === 0
          ? 'Max Stock in Cart'
          : 'Add Bundle to Cart →';
  }

  const thumbsEl = document.getElementById('bundle-preview-thumbs');
  if (thumbsEl) {
    const nonBundle = getActiveProducts().filter((p) => !p.is_bundle && p.id !== bundle.id);
    const specText = [
      bundle.description || '',
      ...(Array.isArray(bundle.specs) ? bundle.specs : []),
    ]
      .join(' ')
      .toLowerCase();

    const matched = nonBundle.filter((p) => p.title && specText.includes(p.title.toLowerCase()));
    const seenIds = new Set(matched.map((p) => p.id));
    const fallbackItems = nonBundle.filter((p) => !seenIds.has(p.id));
    const previewItems = [...matched, ...fallbackItems].slice(0, 3);
    if (previewItems.length === 0) previewItems.push(bundle);

    thumbsEl.innerHTML = previewItems
      .map((item) => {
        const imgUrl = sanitizeImageUrl(item.image_url);
        return `
          <button
            type="button"
            data-action="open-pdp"
            data-product-id="${escapeHtml(item.id)}"
            aria-label="Inspect ${escapeHtml(item.title)}"
            class="relative rounded-2xl overflow-hidden aspect-square img-fallback-bg bg-white/5 border border-white/10 p-2 group hover:border-vermilion/60 transition-colors"
          >
            <img
              src="${escapeHtml(imgUrl)}"
              alt="${escapeHtml(item.title)}"
              loading="lazy"
              decoding="async"
              data-fallback="true"
              data-fallback-label="${escapeHtml(item.title)}"
              class="w-full h-full object-cover rounded-xl group-hover:scale-105 transition-transform duration-500"
            />
          </button>
        `;
      })
      .join('');
    bindImageFallbacks(thumbsEl);
  }
}

// ===========================================================================
// Recently Viewed Strip
// ===========================================================================
function renderRecentlyViewed() {
  const section = document.getElementById('recently-viewed-section');
  const grid = document.getElementById('recently-viewed-grid');
  if (!section || !grid) return;

  const items = state.recentlyViewed
    .map((id) => getProductById(id))
    .filter((p) => p && p.active !== false);

  if (items.length === 0) {
    section.classList.add('hidden');
    grid.innerHTML = '';
    return;
  }

  section.classList.remove('hidden');
  const rate = state.siteConfig.usd_to_inr;

  grid.innerHTML = items
    .map((p) => {
      const imgUrl = sanitizeImageUrl(p.image_url);
      const effUsd = getEffectivePriceUsd(p);
      return `
        <button
          type="button"
          data-action="open-pdp"
          data-product-id="${escapeHtml(p.id)}"
          class="group text-left rounded-2xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 overflow-hidden hover:border-vermilion/50 hover:shadow-md transition-all"
        >
          <div class="relative aspect-[4/3] img-fallback-bg overflow-hidden">
            <img
              src="${escapeHtml(imgUrl)}"
              alt="${escapeHtml(p.title)}"
              loading="lazy"
              decoding="async"
              data-fallback="true"
              data-fallback-label="${escapeHtml(p.title)}"
              class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
            />
          </div>
          <div class="p-2.5">
            <p class="text-[11px] font-bold truncate group-hover:text-vermilion transition-colors">${escapeHtml(p.title)}</p>
            <p class="font-mono text-[11px] font-semibold text-obsidian/70 dark:text-white/70 mt-0.5">${escapeHtml(formatMoney(effUsd, state.currency, rate))}</p>
          </div>
        </button>
      `;
    })
    .join('');

  bindImageFallbacks(grid);
}

// ===========================================================================
// Product Detail Modal (PDP) ([A6][A7][A9])
// ===========================================================================
function computeProductReviewStats(reviews) {
  if (!Array.isArray(reviews) || reviews.length === 0) {
    return { average: 0, count: 0 };
  }
  const sum = reviews.reduce(
    (acc, r) => acc + Math.min(5, Math.max(1, Math.round(safeNumber(r?.rating, 0)))),
    0
  );
  return {
    average: Math.round((sum / reviews.length) * 10) / 10,
    count: reviews.length,
  };
}

function formatStarsText(rating) {
  const safe = Math.min(5, Math.max(0, Math.round(safeNumber(rating, 0))));
  return '★'.repeat(safe) + '☆'.repeat(5 - safe);
}

function updatePdpDynamicRatingDisplay() {
  const badgeEl = document.getElementById('pdp-rating-badge');
  if (!badgeEl) return;

  const prod = getProductById(pdpState.productId);
  if (!prod) return;

  const cachedCount = safeNumber(prod.rating_count ?? prod.reviews, 0);
  const cachedAvg = Number(prod.rating_avg ?? prod.rating);

  if (!isRemoteBackendLive()) {
    badgeEl.textContent =
      cachedCount > 0 && Number.isFinite(cachedAvg)
        ? `★ ${cachedAvg.toFixed(1)} (${cachedCount} review${cachedCount === 1 ? '' : 's'})`
        : 'No customer reviews yet';
    return;
  }

  if (pdpReviewsState.loading && pdpReviewsState.productId === prod.id) {
    badgeEl.textContent =
      cachedCount > 0 && Number.isFinite(cachedAvg)
        ? `★ ${cachedAvg.toFixed(1)} · Loading reviews…`
        : 'Loading reviews…';
    return;
  }

  const { average, count } = computeProductReviewStats(pdpReviewsState.reviews);
  badgeEl.textContent =
    count > 0
      ? `★ ${average.toFixed(1)} (${count} review${count === 1 ? '' : 's'})`
      : 'No customer reviews yet';
}

function orderItemsContainProduct(itemsJson, productId) {
  if (!Array.isArray(itemsJson) || !productId) return false;
  return itemsJson.some((item) => (item?.product_id || item?.id) === productId);
}

function buildPdpReviewFormElement({ isEditing = false } = {}) {
  const form = document.createElement('form');
  form.id = 'pdp-review-form';
  form.noValidate = true;
  form.className = 'p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-3';

  const formTop = document.createElement('div');
  formTop.className = 'flex flex-wrap items-center justify-between gap-2';

  const formTitle = document.createElement('p');
  formTitle.className = 'text-xs font-bold';
  formTitle.textContent = isEditing ? 'Edit Your Review' : 'Write a Review';

  const starGroup = document.createElement('div');
  starGroup.className = 'flex items-center gap-1';
  starGroup.setAttribute('role', 'group');
  starGroup.setAttribute('aria-label', 'Select star rating');

  for (let s = 1; s <= 5; s += 1) {
    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.dataset.action = 'pdp-review-star';
    starBtn.dataset.rating = String(s);
    starBtn.setAttribute('aria-label', `${s} star${s === 1 ? '' : 's'}`);
    starBtn.setAttribute('aria-pressed', s === pdpReviewsState.selectedRating ? 'true' : 'false');
    const isFilled = s <= pdpReviewsState.selectedRating;
    starBtn.className = `text-lg leading-none px-0.5 transition-transform hover:scale-110 ${
      isFilled ? 'text-vermilion' : 'text-obsidian/25 dark:text-white/25'
    }`;
    starBtn.textContent = '★';
    starGroup.appendChild(starBtn);
  }

  const starLabel = document.createElement('span');
  starLabel.id = 'pdp-review-star-label';
  starLabel.className = 'ml-1.5 font-mono text-[11px] font-semibold text-obsidian/65 dark:text-white/65';
  starLabel.textContent = `${pdpReviewsState.selectedRating}/5`;
  starGroup.appendChild(starLabel);

  formTop.append(formTitle, starGroup);

  const textareaLabel = document.createElement('label');
  textareaLabel.setAttribute('for', 'pdp-review-comment');
  textareaLabel.className = 'sr-only';
  textareaLabel.textContent = 'Review comment';

  const textarea = document.createElement('textarea');
  textarea.id = 'pdp-review-comment';
  textarea.rows = 3;
  textarea.required = true;
  textarea.maxLength = 2000;
  textarea.placeholder = 'Share your experience with build quality, ergonomics, and daily use…';
  textarea.className = 'w-full px-3.5 py-2.5 rounded-xl text-xs sm:text-sm bg-white dark:bg-darkcard border border-black/10 dark:border-white/10';
  textarea.value = pdpReviewsState.draftComment;

  const nameFieldset = document.createElement('fieldset');
  nameFieldset.className = 'space-y-2 pt-1';

  const nameLegend = document.createElement('legend');
  nameLegend.className = 'text-[11px] font-semibold text-obsidian/80 dark:text-white/80';
  nameLegend.textContent = 'How should we show your name?';

  const modeGroup = document.createElement('div');
  modeGroup.className = 'flex flex-wrap gap-2';

  const activeMode =
    pdpReviewsState.nameMode === 'custom' || pdpReviewsState.nameMode === 'anonymous'
      ? pdpReviewsState.nameMode
      : 'profile';

  [
    { value: 'profile', label: 'Profile name' },
    { value: 'custom', label: 'Custom display name' },
    { value: 'anonymous', label: 'Anonymous' },
  ].forEach((opt) => {
    const label = document.createElement('label');
    const selected = activeMode === opt.value;
    label.dataset.pdpNameOption = opt.value;
    label.className = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors ${
      selected
        ? 'border-vermilion bg-vermilion/10 text-vermilion'
        : 'border-black/10 dark:border-white/15 bg-white dark:bg-darkcard text-obsidian/80 dark:text-white/80 hover:border-vermilion/60'
    }`;

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'pdp-review-name-mode';
    radio.value = opt.value;
    radio.checked = selected;
    radio.className = 'accent-vermilion';

    const textSpan = document.createElement('span');
    textSpan.textContent = opt.label;

    label.append(radio, textSpan);
    modeGroup.appendChild(label);
  });

  const customNameWrap = document.createElement('div');
  customNameWrap.id = 'pdp-review-display-name-wrap';
  customNameWrap.className = activeMode === 'custom' ? 'space-y-1' : 'hidden space-y-1';

  const customNameLabel = document.createElement('label');
  customNameLabel.setAttribute('for', 'pdp-review-display-name');
  customNameLabel.className = 'sr-only';
  customNameLabel.textContent = 'Custom display name';

  const customNameInput = document.createElement('input');
  customNameInput.id = 'pdp-review-display-name';
  customNameInput.type = 'text';
  customNameInput.maxLength = 60;
  customNameInput.placeholder = 'Enter public display name (max 60 characters)';
  customNameInput.value = pdpReviewsState.customDisplayName || '';
  customNameInput.disabled = activeMode !== 'custom';
  customNameInput.className =
    'w-full px-3.5 py-2 rounded-xl text-xs sm:text-sm bg-white dark:bg-darkcard border border-black/10 dark:border-white/10';

  customNameWrap.append(customNameLabel, customNameInput);

  const privacyNote = document.createElement('p');
  privacyNote.className = 'text-[11px] text-obsidian/60 dark:text-white/60 leading-relaxed';
  privacyNote.textContent =
    'Your name appears publicly on product reviews. You can choose a display name or post anonymously.';

  nameFieldset.append(nameLegend, modeGroup, customNameWrap, privacyNote);

  const errEl = document.createElement('p');
  errEl.id = 'pdp-review-error';
  errEl.setAttribute('role', 'alert');
  errEl.className = 'hidden text-xs font-semibold text-red-600 dark:text-red-400';

  const footerRow = document.createElement('div');
  footerRow.className = 'flex flex-wrap items-center justify-between gap-3';

  const helper = document.createElement('span');
  helper.className = 'text-[11px] text-obsidian/60 dark:text-white/60';
  helper.textContent = isEditing
    ? 'Updating your verified product review.'
    : 'Verified buyers can post one review per product.';

  const btnRow = document.createElement('div');
  btnRow.className = 'flex items-center gap-2';

  if (isEditing) {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.dataset.action = 'pdp-review-edit-cancel';
    cancelBtn.disabled = pdpReviewsState.submitting;
    cancelBtn.className = 'px-3.5 py-2 rounded-full border border-black/12 dark:border-white/15 text-xs font-semibold hover:border-vermilion transition-colors disabled:opacity-50';
    cancelBtn.textContent = 'Cancel';
    btnRow.appendChild(cancelBtn);
  }

  const submitBtn = document.createElement('button');
  submitBtn.id = 'pdp-review-submit-btn';
  submitBtn.type = 'submit';
  submitBtn.disabled = pdpReviewsState.submitting;
  submitBtn.className = 'px-5 py-2 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity';
  if (pdpReviewsState.submitting) {
    submitBtn.textContent = isEditing ? 'Saving…' : 'Submitting…';
  } else {
    submitBtn.textContent = isEditing ? 'Save Changes' : 'Submit Review';
  }

  btnRow.appendChild(submitBtn);
  footerRow.append(helper, btnRow);
  form.append(formTop, textareaLabel, textarea, nameFieldset, errEl, footerRow);
  return form;
}

function renderPdpReviewsSection() {
  const host = document.getElementById('pdp-reviews-section');
  if (!host) return;

  const prodId = pdpState.productId;
  const reviews = pdpReviewsState.productId === prodId ? pdpReviewsState.reviews : [];
  const { average, count } = computeProductReviewStats(reviews);

  const wrapper = document.createElement('div');
  wrapper.className = 'space-y-4';

  // Section header + dynamic average rating summary
  const headerRow = document.createElement('div');
  headerRow.className = 'flex flex-wrap items-center justify-between gap-3';

  const titleWrap = document.createElement('div');
  const eyebrow = document.createElement('p');
  eyebrow.className = 'font-mono text-[10px] uppercase tracking-widest text-vermilion font-bold';
  eyebrow.textContent = 'Verified Feedback';

  const heading = document.createElement('h3');
  heading.className = 'text-base font-extrabold tracking-tight';
  heading.textContent = 'Customer Reviews';
  titleWrap.append(eyebrow, heading);

  const summaryWrap = document.createElement('div');
  summaryWrap.id = 'pdp-reviews-summary';
  summaryWrap.className = 'flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10';

  if (pdpReviewsState.loading) {
    const loadTxt = document.createElement('span');
    loadTxt.className = 'font-mono text-xs text-obsidian/60 dark:text-white/60';
    loadTxt.textContent = 'Loading reviews…';
    summaryWrap.appendChild(loadTxt);
  } else {
    const avgEl = document.createElement('span');
    avgEl.className = 'font-mono text-lg font-extrabold text-obsidian dark:text-white';
    avgEl.textContent = count > 0 ? average.toFixed(1) : '0.0';

    const starsEl = document.createElement('span');
    starsEl.className = 'text-sm tracking-tight text-vermilion';
    starsEl.setAttribute('aria-hidden', 'true');
    starsEl.textContent = formatStarsText(count > 0 ? Math.round(average) : 0);

    const countEl = document.createElement('span');
    countEl.className = 'font-mono text-[11px] text-obsidian/60 dark:text-white/60';
    countEl.textContent =
      count > 0 ? `(${count} review${count === 1 ? '' : 's'})` : '(0 reviews)';

    summaryWrap.append(avgEl, starsEl, countEl);
  }

  headerRow.append(titleWrap, summaryWrap);
  wrapper.appendChild(headerRow);

  const ownReview = customerAccountState.user
    ? reviews.find((r) => r.user_id === customerAccountState.user.id) || null
    : null;

  // Review composer / auth state notice
  if (isWooCommerceSelected()) {
    const notice = document.createElement('p');
    notice.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-xs text-obsidian/65 dark:text-white/65';
    notice.textContent = 'Verified product reviews are managed on the WooCommerce store.';
    wrapper.appendChild(notice);
  } else if (!isSupabaseConfigured || !supabase) {
    const notice = document.createElement('p');
    notice.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-xs text-obsidian/65 dark:text-white/65';
    notice.textContent = 'Connect Supabase in js/config.js and run supabase/migration_v4.sql & migration_v4b.sql to submit and view live customer reviews.';
    wrapper.appendChild(notice);
  } else if (!customerAccountState.user) {
    const authBox = document.createElement('div');
    authBox.id = 'pdp-review-auth-prompt';
    authBox.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs';

    const msg = document.createElement('span');
    msg.className = 'text-obsidian/75 dark:text-white/75';
    msg.textContent = 'Sign in to review this product.';

    const link = document.createElement('a');
    link.href = './account.html';
    link.className = 'px-3.5 py-1.5 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian font-semibold text-[11px] hover:opacity-90 transition-opacity';
    link.textContent = 'Sign in to review →';

    authBox.append(msg, link);
    wrapper.appendChild(authBox);
  } else if (ownReview && pdpReviewsState.editingReviewId === ownReview.id) {
    wrapper.appendChild(buildPdpReviewFormElement({ isEditing: true }));
  } else if (ownReview) {
    const alreadyBox = document.createElement('div');
    alreadyBox.className = 'p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300';

    const alreadyText = document.createElement('span');
    alreadyText.textContent = '✓ You have reviewed this product.';

    const actionWrap = document.createElement('div');
    actionWrap.className = 'flex items-center gap-2';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.dataset.action = 'pdp-review-edit';
    editBtn.dataset.reviewId = String(ownReview.id);
    editBtn.className = 'px-3 py-1 rounded-full bg-white/80 dark:bg-darkcard border border-emerald-500/25 text-[11px] font-semibold hover:border-vermilion transition-colors';
    editBtn.textContent = 'Edit Review';
    actionWrap.appendChild(editBtn);

    if (pdpReviewsState.confirmDeleteReviewId === ownReview.id) {
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.dataset.action = 'pdp-review-delete';
      confirmBtn.dataset.reviewId = String(ownReview.id);
      confirmBtn.disabled = pdpReviewsState.deleting;
      confirmBtn.className = 'px-3 py-1 rounded-full bg-red-600 text-white text-[11px] font-semibold disabled:opacity-50';
      confirmBtn.textContent = pdpReviewsState.deleting ? 'Deleting…' : 'Confirm Delete';

      const cancelDelBtn = document.createElement('button');
      cancelDelBtn.type = 'button';
      cancelDelBtn.dataset.action = 'pdp-review-delete-cancel';
      cancelDelBtn.disabled = pdpReviewsState.deleting;
      cancelDelBtn.className = 'px-2.5 py-1 rounded-full border border-black/15 dark:border-white/20 text-[11px] font-semibold';
      cancelDelBtn.textContent = 'Cancel';

      actionWrap.append(confirmBtn, cancelDelBtn);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.dataset.action = 'pdp-review-delete';
      delBtn.dataset.reviewId = String(ownReview.id);
      delBtn.className = 'px-3 py-1 rounded-full border border-red-500/25 text-red-700 dark:text-red-300 text-[11px] font-semibold hover:bg-red-500/10 transition-colors';
      delBtn.textContent = 'Delete';
      actionWrap.appendChild(delBtn);
    }

    alreadyBox.append(alreadyText, actionWrap);
    wrapper.appendChild(alreadyBox);
  } else if (pdpReviewsState.eligibilityLoading) {
    const checkBox = document.createElement('p');
    checkBox.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-xs font-mono text-obsidian/60 dark:text-white/60';
    checkBox.textContent = 'Checking verified purchase status…';
    wrapper.appendChild(checkBox);
  } else if (pdpReviewsState.eligible !== true) {
    const lockedBox = document.createElement('div');
    lockedBox.id = 'pdp-review-purchase-required';
    lockedBox.setAttribute('aria-disabled', 'true');
    lockedBox.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs opacity-80';

    const lockText = document.createElement('span');
    lockText.className = 'text-obsidian/75 dark:text-white/75 font-medium';
    lockText.textContent = 'Purchase required to review this product.';

    const disabledBtn = document.createElement('button');
    disabledBtn.type = 'button';
    disabledBtn.disabled = true;
    disabledBtn.className = 'px-4 py-1.5 rounded-full bg-black/10 dark:bg-white/10 text-obsidian/55 dark:text-white/55 text-[11px] font-semibold cursor-not-allowed';
    disabledBtn.textContent = 'Verified Buyers Only';

    lockedBox.append(lockText, disabledBtn);
    wrapper.appendChild(lockedBox);
  } else {
    wrapper.appendChild(buildPdpReviewFormElement({ isEditing: false }));
  }

  // Reviews list (strictly textContent for all review data)
  if (pdpReviewsState.error) {
    const errBox = document.createElement('p');
    errBox.setAttribute('role', 'alert');
    errBox.className = 'p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 text-xs font-semibold text-red-700 dark:text-red-300';
    errBox.textContent = pdpReviewsState.error;
    wrapper.appendChild(errBox);
  } else if (pdpReviewsState.loading) {
    const loadingBox = document.createElement('p');
    loadingBox.className = 'text-xs font-mono text-obsidian/60 dark:text-white/60 py-2';
    loadingBox.textContent = 'Fetching customer reviews…';
    wrapper.appendChild(loadingBox);
  } else if (reviews.length === 0) {
    const emptyBox = document.createElement('p');
    emptyBox.className = 'text-xs text-obsidian/60 dark:text-white/60 py-2';
    emptyBox.textContent = 'No reviews yet. Be the first verified buyer to review this product.';
    wrapper.appendChild(emptyBox);
  } else {
    const listEl = document.createElement('div');
    listEl.className = 'space-y-2.5 max-h-72 overflow-y-auto kova-scroll pr-1';

    for (const rev of reviews) {
      const card = document.createElement('article');
      card.className = 'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/6 dark:border-white/8 space-y-1.5';

      const metaRow = document.createElement('div');
      metaRow.className = 'flex flex-wrap items-center justify-between gap-2';

      const authorWrap = document.createElement('div');
      authorWrap.className = 'flex flex-wrap items-center gap-2 min-w-0';

      const authorEl = document.createElement('span');
      authorEl.className = 'text-xs font-bold truncate';
      authorEl.textContent = String(rev.reviewer_name || 'KOVA Customer');
      authorWrap.appendChild(authorEl);

      if (rev.verified_purchase === true) {
        const verifiedBadge = document.createElement('span');
        verifiedBadge.className = 'px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[9px] font-bold uppercase';
        verifiedBadge.textContent = 'Verified Purchase';
        authorWrap.appendChild(verifiedBadge);
      }

      const isOwn = Boolean(customerAccountState.user && rev.user_id === customerAccountState.user.id);
      if (isOwn) {
        const youBadge = document.createElement('span');
        youBadge.className = 'px-1.5 py-0.5 rounded bg-vermilion/15 text-vermilion font-mono text-[9px] font-bold uppercase';
        youBadge.textContent = 'You';
        authorWrap.appendChild(youBadge);
      }

      const rightMeta = document.createElement('div');
      rightMeta.className = 'flex items-center gap-2 shrink-0';

      const starsSpan = document.createElement('span');
      starsSpan.className = 'text-xs text-vermilion';
      starsSpan.setAttribute('aria-label', `${safeNumber(rev.rating, 5)} out of 5 stars`);
      starsSpan.textContent = formatStarsText(rev.rating);

      const dateSpan = document.createElement('span');
      dateSpan.className = 'font-mono text-[10px] text-obsidian/60 dark:text-white/60';
      dateSpan.textContent = formatOrderDate(rev.created_at, state.currency);

      rightMeta.append(starsSpan, dateSpan);
      metaRow.append(authorWrap, rightMeta);

      const commentEl = document.createElement('p');
      commentEl.className = 'text-xs text-obsidian/80 dark:text-white/80 leading-relaxed whitespace-pre-wrap break-words';
      commentEl.textContent = String(rev.comment || '');

      card.append(metaRow, commentEl);
      listEl.appendChild(card);
    }

    wrapper.appendChild(listEl);
  }

  host.replaceChildren(wrapper);
}

async function checkPdpReviewEligibility(productId) {
  if (isWooCommerceSelected() || !isSupabaseConfigured || !supabase || !customerAccountState.user || !productId) {
    pdpReviewsState.eligible = false;
    pdpReviewsState.eligibilityLoading = false;
    return false;
  }

  pdpReviewsState.eligibilityLoading = true;
  let eligible = false;

  try {
    const { data, error } = await supabase.rpc('can_review_product', {
      p_product_id: productId,
    });

    if (!error) {
      eligible = Boolean(data);
    } else if (/can_review_product|42883|PGRST202/i.test(`${error.message || ''} ${error.code || ''}`)) {
      // Fallback for pre-v4b databases: check linked orders with paid/processing/shipped/delivered status
      const ordRes = await supabase
        .from('orders')
        .select('items_json')
        .eq('user_id', customerAccountState.user.id)
        .in('status', ['paid', 'processing', 'shipped', 'delivered']);
      if (!ordRes.error && Array.isArray(ordRes.data)) {
        eligible = ordRes.data.some((o) => orderItemsContainProduct(o?.items_json, productId));
      }
    }
  } catch (err) {
    console.warn('[KOVA] checkPdpReviewEligibility warning:', err);
  }

  if (pdpState.productId !== productId) return false;
  pdpReviewsState.eligibilityLoading = false;
  pdpReviewsState.eligible = eligible;
  return eligible;
}

function syncProductReviewStatsLocally(productId) {
  const nextStats = computeProductReviewStats(pdpReviewsState.reviews);
  const targetProd = getProductById(productId);
  if (targetProd) {
    targetProd.rating = nextStats.average;
    targetProd.reviews = nextStats.count;
    targetProd.rating_avg = nextStats.average;
    targetProd.rating_count = nextStats.count;
  }
  renderCatalog();
}

async function loadProductReviews(productId) {
  pdpReviewsState.productId = productId;
  pdpReviewsState.reviews = [];
  pdpReviewsState.error = '';

  if (isWooCommerceSelected()) {
    if (!isWooCommerceConfigured()) {
      pdpReviewsState.loading = false;
      pdpReviewsState.eligible = false;
      pdpReviewsState.eligibilityLoading = false;
      updatePdpDynamicRatingDisplay();
      renderPdpReviewsSection();
      return;
    }
    pdpReviewsState.loading = true;
    pdpReviewsState.eligible = false;
    pdpReviewsState.eligibilityLoading = false;
    updatePdpDynamicRatingDisplay();
    renderPdpReviewsSection();

    try {
      const wooRes = await fetchWooReviews(productId);
      if (pdpState.productId !== productId) return;
      pdpReviewsState.loading = false;
      if (!wooRes.ok) {
        pdpReviewsState.error = wooRes.error?.message || 'Could not load reviews.';
        pdpReviewsState.reviews = [];
      } else {
        pdpReviewsState.reviews = wooRes.reviews;
      }
    } catch (err) {
      if (pdpState.productId !== productId) return;
      console.error('[KOVA] loadProductReviews (WooCommerce) error:', err);
      pdpReviewsState.loading = false;
      pdpReviewsState.error = 'Network error while loading reviews.';
      pdpReviewsState.reviews = [];
    }

    updatePdpDynamicRatingDisplay();
    renderPdpReviewsSection();
    return;
  }

  if (!isSupabaseConfigured || !supabase) {
    pdpReviewsState.loading = false;
    pdpReviewsState.eligible = false;
    pdpReviewsState.eligibilityLoading = false;
    updatePdpDynamicRatingDisplay();
    renderPdpReviewsSection();
    return;
  }

  pdpReviewsState.loading = true;
  if (customerAccountState.user) {
    pdpReviewsState.eligibilityLoading = true;
  }
  updatePdpDynamicRatingDisplay();
  renderPdpReviewsSection();

  try {
    let queryRes = await supabase
      .from('reviews_with_verification')
      .select('id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at, updated_at, verified_purchase')
      .eq('product_id', productId)
      .order('created_at', { ascending: false });

    if (
      queryRes.error &&
      /reviews_with_verification|display_name|anonymous|42P01|42703|PGRST204|PGRST205/i.test(
        `${queryRes.error.message || ''} ${queryRes.error.code || ''}`
      )
    ) {
      queryRes = await supabase
        .from('reviews')
        .select('id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at')
        .eq('product_id', productId)
        .order('created_at', { ascending: false });

      if (
        queryRes.error &&
        /display_name|anonymous|42703|PGRST204/i.test(`${queryRes.error.message || ''} ${queryRes.error.code || ''}`)
      ) {
        queryRes = await supabase
          .from('reviews')
          .select('id, product_id, user_id, reviewer_name, rating, comment, created_at')
          .eq('product_id', productId)
          .order('created_at', { ascending: false });
      }
    }

    if (customerAccountState.user) {
      await checkPdpReviewEligibility(productId);
    }

    if (pdpState.productId !== productId) return;

    pdpReviewsState.loading = false;
    if (queryRes.error) {
      console.error('[KOVA] loadProductReviews error:', queryRes.error);
      pdpReviewsState.error = 'Could not load reviews. Ensure supabase/migration_v4.sql has been applied.';
      pdpReviewsState.reviews = [];
    } else {
      pdpReviewsState.reviews = Array.isArray(queryRes.data) ? queryRes.data : [];
    }
  } catch (err) {
    if (pdpState.productId !== productId) return;
    console.error('[KOVA] loadProductReviews network error:', err);
    pdpReviewsState.loading = false;
    pdpReviewsState.eligibilityLoading = false;
    pdpReviewsState.error = 'Network error while loading reviews.';
    pdpReviewsState.reviews = [];
  }

  updatePdpDynamicRatingDisplay();
  renderPdpReviewsSection();
}

async function handlePdpReviewSubmit() {
  if (isWooCommerceSelected() || !isSupabaseConfigured || !supabase || !customerAccountState.user) return;
  const productId = pdpState.productId;
  if (!productId) return;

  const commentInput = document.getElementById('pdp-review-comment');
  const customNameInput = document.getElementById('pdp-review-display-name');
  const errEl = document.getElementById('pdp-review-error');
  const submitBtn = document.getElementById('pdp-review-submit-btn');

  const comment = String(commentInput?.value || '').trim();
  const rating = Math.min(5, Math.max(1, Math.round(safeNumber(pdpReviewsState.selectedRating, 5))));
  const editingId = pdpReviewsState.editingReviewId;
  const checkedMode = document.querySelector('input[name="pdp-review-name-mode"]:checked')?.value;
  const nameMode =
    checkedMode === 'custom' || checkedMode === 'anonymous' || checkedMode === 'profile'
      ? checkedMode
      : pdpReviewsState.nameMode || 'profile';
  const customDisplayName = String(customNameInput?.value ?? pdpReviewsState.customDisplayName ?? '').trim();

  if (!comment) {
    if (errEl) {
      errEl.textContent = 'Please enter a review comment before submitting.';
      errEl.classList.remove('hidden');
    }
    commentInput?.focus();
    return;
  }

  if (nameMode === 'custom') {
    if (!customDisplayName) {
      if (errEl) {
        errEl.textContent = 'Please enter a display name (or select Profile name / Anonymous).';
        errEl.classList.remove('hidden');
      }
      customNameInput?.focus();
      return;
    }
    if (customDisplayName.length > 60) {
      if (errEl) {
        errEl.textContent = 'Display name must be 60 characters or fewer.';
        errEl.classList.remove('hidden');
      }
      customNameInput?.focus();
      return;
    }
  }

  const isAnonymous = nameMode === 'anonymous';
  const resolvedDisplayName = nameMode === 'custom' ? customDisplayName : null;

  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }

  pdpReviewsState.submitting = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = editingId ? 'Saving…' : 'Submitting…';
  }

  try {
    const fullSelectCols = 'id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at';
    const mutation = editingId
      ? supabase
          .from('reviews')
          .update({
            rating,
            comment,
            anonymous: isAnonymous,
            display_name: resolvedDisplayName,
          })
          .eq('id', editingId)
          .eq('user_id', customerAccountState.user.id)
          .select(fullSelectCols)
          .single()
      : supabase
          .from('reviews')
          .insert({
            product_id: productId,
            user_id: customerAccountState.user.id,
            rating,
            comment,
            anonymous: isAnonymous,
            display_name: resolvedDisplayName,
          })
          .select(fullSelectCols)
          .single();

    let { data, error } = await mutation;

    if (
      error &&
      nameMode === 'profile' &&
      /display_name|anonymous|42703|PGRST204/i.test(`${error.message || ''} ${error.code || ''}`)
    ) {
      const legacySelectCols = 'id, product_id, user_id, reviewer_name, rating, comment, created_at';
      const fallbackRes = editingId
        ? await supabase
            .from('reviews')
            .update({ rating, comment })
            .eq('id', editingId)
            .eq('user_id', customerAccountState.user.id)
            .select(legacySelectCols)
            .single()
        : await supabase
            .from('reviews')
            .insert({
              product_id: productId,
              user_id: customerAccountState.user.id,
              rating,
              comment,
            })
            .select(legacySelectCols)
            .single();
      data = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) {
      if (error.code === '23505') {
        showToast('You have already reviewed this product', 'error');
        await loadProductReviews(productId);
        return;
      }
      const isRlsDeny =
        error.code === '42501' || /row-level security|permission denied/i.test(String(error.message || ''));
      if (errEl) {
        errEl.textContent = isRlsDeny
          ? 'Purchase required to review this product.'
          : (error.message || 'Could not save review.');
        errEl.classList.remove('hidden');
      }
      if (isRlsDeny && !editingId) {
        pdpReviewsState.eligible = false;
      }
      return;
    }

    const existing = editingId ? pdpReviewsState.reviews.find((r) => r.id === editingId) : null;
    pdpReviewsState.draftComment = '';
    pdpReviewsState.selectedRating = 5;
    pdpReviewsState.nameMode = 'profile';
    pdpReviewsState.customDisplayName = '';
    pdpReviewsState.editingReviewId = null;
    pdpReviewsState.confirmDeleteReviewId = null;

    if (data && pdpState.productId === productId) {
      const hydrated = {
        ...data,
        verified_purchase: existing ? existing.verified_purchase : true,
      };
      pdpReviewsState.reviews = [
        hydrated,
        ...pdpReviewsState.reviews.filter((r) => r.id !== data.id),
      ];
      syncProductReviewStatsLocally(productId);
    }
    updatePdpDynamicRatingDisplay();
    renderPdpReviewsSection();
    showToast(editingId ? 'Review updated' : 'Review submitted — thank you!');
  } catch (err) {
    console.error('[KOVA] handlePdpReviewSubmit error:', err);
    if (errEl) {
      errEl.textContent = 'Network error while saving review.';
      errEl.classList.remove('hidden');
    }
  } finally {
    pdpReviewsState.submitting = false;
    const btn = document.getElementById('pdp-review-submit-btn');
    if (btn) {
      btn.disabled = false;
      btn.textContent = pdpReviewsState.editingReviewId ? 'Save Changes' : 'Submit Review';
    }
  }
}

async function handlePdpReviewDelete(reviewId) {
  if (isWooCommerceSelected() || !isSupabaseConfigured || !supabase || !customerAccountState.user || !reviewId) return;
  const productId = pdpState.productId;
  if (!productId || pdpReviewsState.deleting) return;

  pdpReviewsState.deleting = true;
  renderPdpReviewsSection();

  try {
    const { error } = await supabase
      .from('reviews')
      .delete()
      .eq('id', reviewId)
      .eq('user_id', customerAccountState.user.id);

    if (error) {
      showToast(error.message || 'Failed to delete review.', 'error');
      return;
    }

    if (pdpState.productId !== productId) return;
    pdpReviewsState.reviews = pdpReviewsState.reviews.filter((r) => r.id !== reviewId);
    pdpReviewsState.confirmDeleteReviewId = null;
    pdpReviewsState.editingReviewId = null;
    pdpReviewsState.draftComment = '';
    pdpReviewsState.nameMode = 'profile';
    pdpReviewsState.customDisplayName = '';
    pdpReviewsState.selectedRating = 5;
    syncProductReviewStatsLocally(productId);
    await checkPdpReviewEligibility(productId);
    if (pdpState.productId !== productId) return;
    updatePdpDynamicRatingDisplay();
    showToast('Review deleted');
  } catch (err) {
    console.error('[KOVA] handlePdpReviewDelete error:', err);
    showToast('Network error while deleting review.', 'error');
  } finally {
    pdpReviewsState.deleting = false;
    if (pdpState.productId === productId) {
      renderPdpReviewsSection();
    }
  }
}

function openQuickView(productId) {
  const p = getProductById(productId);
  if (!p) return;

  const { colors, options } = getProductPaletteAndOptions(p);
  const preferredColorIdx = Math.min(colors.length - 1, Math.max(0, state.activeColors[productId] || 0));
  const preferredColor = colors[preferredColorIdx]?.name;
  const defVar = getDefaultVariantForProduct(p, preferredColor);
  let nextColorIdx = preferredColorIdx;
  let nextOptionIdx = 0;

  if (defVar) {
    const matchedColorIdx = colors.findIndex(
      (c) => c.name.toLowerCase() === String(defVar.color || '').toLowerCase()
    );
    if (matchedColorIdx >= 0) nextColorIdx = matchedColorIdx;
    const matchedOptIdx = options.findIndex(
      (o) => o.toLowerCase() === String(defVar.option || '').toLowerCase()
    );
    if (matchedOptIdx >= 0) nextOptionIdx = matchedOptIdx;
  }

  pdpState.productId = productId;
  pdpState.colorIdx = nextColorIdx;
  pdpState.optionIdx = nextOptionIdx;
  pdpState.qty = 1;
  pdpState.stockWarning = '';

  pdpReviewsState.productId = productId;
  pdpReviewsState.reviews = [];
  pdpReviewsState.loading = isRemoteBackendLive();
  pdpReviewsState.error = '';
  pdpReviewsState.eligible = null;
  pdpReviewsState.eligibilityLoading = Boolean(
    !isWooCommerceSelected() && isSupabaseConfigured && supabase && customerAccountState.user
  );
  pdpReviewsState.editingReviewId = null;
  pdpReviewsState.confirmDeleteReviewId = null;
  pdpReviewsState.deleting = false;
  pdpReviewsState.selectedRating = 5;
  pdpReviewsState.draftComment = '';
  pdpReviewsState.nameMode = 'profile';
  pdpReviewsState.customDisplayName = '';
  pdpReviewsState.submitting = false;

  recordRecentlyViewed(productId);
  renderRecentlyViewed();
  renderQuickView();
  openOverlay('quickview');
  syncUrlState(p.slug || null);
  loadProductReviews(productId);
}

function renderQuickView() {
  const p = getProductById(pdpState.productId);
  const body = document.getElementById('quickview-body');
  if (!p || !body) return;

  const rate = state.siteConfig.usd_to_inr;
  const isWished = state.wishlist.includes(p.id);
  const { colors, options } = getProductPaletteAndOptions(p);
  pdpState.colorIdx = Math.min(colors.length - 1, Math.max(0, pdpState.colorIdx));
  pdpState.optionIdx = Math.min(options.length - 1, Math.max(0, pdpState.optionIdx));

  const activeColor = colors[pdpState.colorIdx];
  const activeOption = options[pdpState.optionIdx];
  const hasMatrix = Array.isArray(p.variants) && p.variants.length > 0;
  const selectedVariant = getProductVariant(p, activeColor.name, activeOption);
  const variantMissing = hasMatrix && !selectedVariant;

  const effPriceUsd = selectedVariant
    ? getEffectivePriceUsd(p, selectedVariant)
    : getEffectivePriceUsd(p);
  const compareAtUsd = selectedVariant
    ? getCompareAtPriceUsd(p, selectedVariant)
    : getCompareAtPriceUsd(p);
  const savingsUsd = selectedVariant
    ? getSavingsUsd(p, selectedVariant)
    : getSavingsUsd(p);
  const savingsPct = selectedVariant
    ? getSavingsPercent(p, selectedVariant)
    : getSavingsPercent(p);
  const variantStock = selectedVariant
    ? Math.max(0, Math.floor(safeNumber(selectedVariant.stock, 0)))
    : (hasMatrix ? 0 : p.stock);
  const stockMeta = getStockBadgeForCount(variantStock, {
    showCount: true,
    unavailable: variantMissing,
  });
  const remainingStock = variantMissing
    ? 0
    : getRemainingVariantStock(p.id, activeColor.name, activeOption);
  const activeSku = selectedVariant?.sku || p.sku;
  const inCartQty = getProductCartQty(p.id);
  const variantKey = `${p.id}__${activeColor.name}__${activeOption}`;
  const variantInCart = state.cart.find((item) => item.key === variantKey)?.qty || 0;
  const related = getRelatedProducts(p.id, 3);

  if (remainingStock > 0) {
    pdpState.qty = Math.min(remainingStock, Math.max(1, Math.floor(safeNumber(pdpState.qty, 1))));
  } else {
    pdpState.qty = 1;
  }

  const canPurchase = !stockMeta.isOut && remainingStock > 0;
  const imgUrl = sanitizeImageUrl(selectedVariant?.image_url) || sanitizeImageUrl(p.image_url);
  const specs = Array.isArray(p.specs) ? p.specs : [];

  preserveFocusWithin(body, () => {
    body.innerHTML = `
      <button
        type="button"
        data-action="close-pdp"
        aria-label="Close product details"
        class="absolute top-4 right-4 z-10 w-9 h-9 rounded-full bg-white/90 dark:bg-darkbg/90 flex items-center justify-center shadow-md hover:scale-105 transition-transform"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>

      <div class="grid grid-cols-1 md:grid-cols-2">
        <div class="img-fallback-bg aspect-[4/3] md:aspect-auto md:min-h-[460px] relative overflow-hidden">
          <img
            src="${escapeHtml(imgUrl)}"
            alt="${escapeHtml(p.title)}"
            loading="lazy"
            decoding="async"
            data-fallback="true"
            data-fallback-label="${escapeHtml(p.title)}"
            class="w-full h-full object-cover"
          />
          ${
            savingsPct > 0
              ? `<span class="absolute top-4 left-4 px-2.5 py-1 rounded-full bg-vermilion text-white font-mono text-[11px] font-bold">-${savingsPct}% OFF</span>`
              : ''
          }
          <div class="absolute bottom-4 left-4 right-4 flex items-center justify-between gap-2">
            <button
              type="button"
              data-action="copy-sku"
              data-sku="${escapeHtml(activeSku)}"
              title="Copy SKU"
              class="px-3 py-1 rounded-full bg-black/70 text-white font-mono text-[11px] hover:bg-black/85 transition-colors"
            >SKU: ${escapeHtml(activeSku)}</button>
            <button
              type="button"
              data-action="copy-pdp-link"
              data-slug="${escapeHtml(p.slug || p.id)}"
              class="px-3 py-1 rounded-full bg-white/90 dark:bg-darkbg/90 text-obsidian dark:text-white font-mono text-[11px] font-semibold shadow-sm hover:text-vermilion transition-colors"
            >Copy Link</button>
          </div>
        </div>

        <div class="p-6 sm:p-8 flex flex-col justify-between gap-5">
          <div class="space-y-4">
            <div>
              <div class="flex items-center justify-between text-xs font-mono text-obsidian/60 dark:text-white/60 pr-8">
                <span class="uppercase">${escapeHtml(p.category)}</span>
                <span id="pdp-rating-badge">${(() => {
                  const rc = safeNumber(p.rating_count ?? p.reviews, 0);
                  const ra = Number(p.rating_avg ?? p.rating);
                  return rc > 0 && Number.isFinite(ra)
                    ? `★ ${ra.toFixed(1)} (${rc} review${rc === 1 ? '' : 's'})`
                    : 'No customer reviews yet';
                })()}</span>
              </div>
              <h2 id="pdp-title" class="text-2xl font-extrabold tracking-tight mt-1">${escapeHtml(p.title)}</h2>
              <div class="flex flex-wrap items-baseline gap-2.5 font-mono mt-2">
                <span id="pdp-price-value" class="text-2xl font-bold">${escapeHtml(formatMoney(effPriceUsd, state.currency, rate))}</span>
                ${
                  savingsUsd > 0 && compareAtUsd !== null
                    ? `<span class="text-sm line-through text-obsidian/60 dark:text-white/60">${escapeHtml(formatMoney(compareAtUsd, state.currency, rate))}</span>
                       <span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold">Save ${escapeHtml(formatMoney(savingsUsd, state.currency, rate))}</span>`
                    : ''
                }
              </div>
              <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <span id="pdp-stock-badge" class="inline-flex items-center px-2.5 py-0.5 rounded-full font-mono text-[11px] font-bold ${stockMeta.classes}">
                  ${escapeHtml(stockMeta.text)}
                </span>
                ${
                  inCartQty > 0
                    ? `<span class="text-[11px] font-mono text-obsidian/60 dark:text-white/60">(${inCartQty} in cart${variantInCart > 0 ? ` · ${variantInCart} this variant` : ''})</span>`
                    : ''
                }
              </div>
            </div>

            <p class="text-xs sm:text-sm text-obsidian/75 dark:text-white/75 leading-relaxed">${escapeHtml(p.description)}</p>

            <div>
              <p class="text-xs font-semibold mb-2">Color: <span class="font-normal text-obsidian/65 dark:text-white/65">${escapeHtml(activeColor.name)}</span></p>
              <div class="flex items-center gap-2.5" role="group" aria-label="Color selector">
                ${colors
                  .map((c, i) => {
                    const colorHasStock =
                      !hasMatrix ||
                      p.variants.some(
                        (v) => v.color.toLowerCase() === c.name.toLowerCase() && v.stock > 0
                      );
                    return `
                    <button
                      type="button"
                      data-action="pdp-color"
                      data-color-idx="${i}"
                      aria-label="Color: ${escapeHtml(c.name)}${!colorHasStock ? ' (Out of stock)' : ''}"
                      aria-pressed="${i === pdpState.colorIdx ? 'true' : 'false'}"
                      title="${escapeHtml(c.name)}${!colorHasStock ? ' (Out of stock)' : ''}"
                      class="w-6 h-6 rounded-full border border-black/20 dark:border-white/25 transition-all ${
                        i === pdpState.colorIdx ? 'ring-2 ring-vermilion ring-offset-2 dark:ring-offset-darkcard' : ''
                      } ${!colorHasStock && i !== pdpState.colorIdx ? 'opacity-45' : ''}"
                      style="background-color:${sanitizeHexColor(c.hex)}"
                    ></button>
                  `;
                  })
                  .join('')}
              </div>
            </div>

            <div>
              <p class="text-xs font-semibold mb-2">Option / Size: <span class="font-normal text-obsidian/65 dark:text-white/65">${escapeHtml(activeOption)}</span></p>
              <div class="flex flex-wrap gap-2" role="group" aria-label="Option selector">
                ${options
                  .map((opt, i) => {
                    const optVar = hasMatrix ? getProductVariant(p, activeColor.name, opt) : null;
                    const optMissing = hasMatrix && !optVar;
                    const optOut = hasMatrix && (!optVar || optVar.stock <= 0);
                    return `
                    <button
                      type="button"
                      data-action="pdp-option"
                      data-option-idx="${i}"
                      aria-pressed="${i === pdpState.optionIdx ? 'true' : 'false'}"
                      title="${optMissing ? 'Unavailable combination' : optOut ? 'Out of stock' : escapeHtml(opt)}"
                      class="px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                        i === pdpState.optionIdx
                          ? 'bg-obsidian dark:bg-white text-white dark:text-obsidian border-transparent'
                          : optOut
                            ? 'border-dashed border-black/20 dark:border-white/20 text-obsidian/65 dark:text-white/65 hover:border-obsidian'
                            : 'border-black/15 dark:border-white/15 hover:border-obsidian'
                      }"
                    >${escapeHtml(opt)}</button>
                  `;
                  })
                  .join('')}
              </div>
            </div>

            ${
              specs.length > 0
                ? `<ul class="space-y-1.5 pt-2 border-t border-black/8 dark:border-white/10">
                    ${specs
                      .map(
                        (s) =>
                          `<li class="text-xs text-obsidian/75 dark:text-white/75 flex items-center gap-2"><span class="text-vermilion font-bold" aria-hidden="true">✓</span><span>${escapeHtml(s)}</span></li>`
                      )
                      .join('')}
                  </ul>`
                : ''
            }
          </div>

          <div class="space-y-2.5 pt-2">
            ${
              pdpState.stockWarning
                ? `<p role="alert" class="text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/10 px-3 py-1.5 rounded-xl">${escapeHtml(pdpState.stockWarning)}</p>`
                : ''
            }
            <div class="flex items-center gap-3">
              <div class="flex items-center border border-black/15 dark:border-white/15 rounded-full px-2 py-1">
                <button
                  type="button"
                  data-action="pdp-qty-dec"
                  aria-label="Decrease quantity"
                  ${!canPurchase || pdpState.qty <= 1 ? 'disabled' : ''}
                  class="w-7 h-7 rounded-full hover:bg-black/5 dark:hover:bg-white/10 font-bold disabled:opacity-40"
                >−</button>
                <span class="font-mono text-xs font-bold w-8 text-center" aria-live="polite">${pdpState.qty}</span>
                <button
                  type="button"
                  data-action="pdp-qty-inc"
                  aria-label="Increase quantity"
                  ${!canPurchase ? 'disabled' : ''}
                  class="w-7 h-7 rounded-full hover:bg-black/5 dark:hover:bg-white/10 font-bold disabled:opacity-40"
                >+</button>
              </div>

              <button
                type="button"
                data-action="pdp-add"
                ${!canPurchase ? 'disabled aria-disabled="true"' : ''}
                class="flex-1 py-3 rounded-full text-xs font-semibold transition-all ${
                  canPurchase
                    ? 'bg-obsidian dark:bg-white text-white dark:text-obsidian hover:opacity-90 active:scale-95'
                    : 'bg-black/10 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed'
                }"
              >
                ${
                  variantMissing
                    ? 'Unavailable Combination'
                    : stockMeta.isOut
                      ? 'Out of Stock'
                      : remainingStock === 0
                        ? 'Maximum Stock in Cart'
                        : `Add to Cart • ${escapeHtml(formatLineTotal(effPriceUsd, pdpState.qty, state.currency, rate))}`
                }
              </button>

              <button
                type="button"
                data-action="pdp-wishlist"
                aria-label="${isWished ? 'Remove from Wishlist' : 'Save to Wishlist'}"
                aria-pressed="${isWished ? 'true' : 'false'}"
                class="p-3 rounded-full border border-black/15 dark:border-white/15 hover:border-vermilion transition-colors"
              >
                <svg class="w-4 h-4 ${isWished ? 'fill-vermilion text-vermilion' : ''}" fill="${isWished ? 'currentColor' : 'none'}" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>
              </button>
            </div>

            <button
              type="button"
              data-action="pdp-buy-now"
              ${!canPurchase ? 'disabled aria-disabled="true"' : ''}
              class="w-full py-3 rounded-full text-xs font-semibold transition-all ${
                canPurchase
                  ? 'bg-vermilion text-white hover:opacity-95 active:scale-95'
                  : 'bg-black/10 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed'
              }"
            >
              Buy Now — Express Checkout
            </button>
          </div>
        </div>
      </div>

      <div id="pdp-reviews-section" class="px-6 py-6 border-t border-black/8 dark:border-white/10"></div>

      ${
        related.length > 0
          ? `<div class="px-6 pb-6 pt-4 border-t border-black/8 dark:border-white/10 bg-offwhite/60 dark:bg-darkbg/60">
              <p class="font-mono text-[10px] uppercase tracking-widest text-obsidian/60 dark:text-white/60 font-bold mb-3">Pairs Well With</p>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                ${related
                  .map((rel) => {
                    const relImg = sanitizeImageUrl(rel.image_url);
                    const relPrice = formatMoney(getEffectivePriceUsd(rel), state.currency, rate);
                    return `
                      <button
                        type="button"
                        data-action="open-pdp"
                        data-product-id="${escapeHtml(rel.id)}"
                        class="flex items-center gap-2.5 p-2 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 hover:border-vermilion/50 text-left transition-colors"
                      >
                        <div class="w-11 h-11 rounded-lg overflow-hidden img-fallback-bg shrink-0">
                          <img src="${escapeHtml(relImg)}" alt="${escapeHtml(rel.title)}" loading="lazy" decoding="async" data-fallback="true" data-fallback-label="${escapeHtml(rel.title)}" class="w-full h-full object-cover" />
                        </div>
                        <div class="min-w-0">
                          <p class="text-[11px] font-bold truncate">${escapeHtml(rel.title)}</p>
                          <p class="font-mono text-[11px] text-vermilion font-semibold">${escapeHtml(relPrice)}</p>
                        </div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }
    `;
  });

  bindImageFallbacks(body);
  updatePdpDynamicRatingDisplay();
  renderPdpReviewsSection();
  storefrontV2?.decoratePdp(body, p, selectedVariant);
}

// ===========================================================================
// Wishlist Drawer
// ===========================================================================
function renderWishlist() {
  const badge = document.getElementById('wishlist-badge');
  const drawerCount = document.getElementById('wishlist-drawer-count');
  if (badge) {
    badge.textContent = String(state.wishlist.length);
    badge.classList.toggle('hidden', state.wishlist.length === 0);
    badge.classList.toggle('inline-flex', state.wishlist.length > 0);
  }
  if (drawerCount) {
    drawerCount.textContent = String(state.wishlist.length);
  }

  const container = document.getElementById('wishlist-items');
  const footer = document.getElementById('wishlist-footer');
  if (!container) return;

  if (state.wishlist.length === 0) {
    container.innerHTML = `
      <div class="text-center py-16 space-y-2">
        <p class="text-3xl" aria-hidden="true">♡</p>
        <p class="font-bold text-sm">Your wishlist is empty</p>
        <p class="text-xs text-obsidian/60 dark:text-white/60">Tap the heart on any item to save it for later.</p>
      </div>
    `;
    if (footer) {
      footer.innerHTML = '';
      footer.classList.add('hidden');
    }
    return;
  }

  const rate = state.siteConfig.usd_to_inr;
  let availableCount = 0;

  preserveFocusWithin(document.getElementById('wishlist-drawer'), () => {
    container.innerHTML = state.wishlist
      .map((id) => {
        const p = getProductById(id);
        if (!p) return '';
        const effPriceUsd = getEffectivePriceUsd(p);
        const isOut = p.stock <= 0;
        const remaining = getRemainingStock(p.id);
        const disableMove = isOut || remaining <= 0;
        if (!disableMove) availableCount += 1;
        const imgUrl = sanitizeImageUrl(p.image_url);
        return `
          <div class="flex items-center gap-3 p-3 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/6 dark:border-white/8">
            <button
              type="button"
              data-action="open-pdp-from-wishlist"
              data-product-id="${escapeHtml(p.id)}"
              aria-label="Inspect ${escapeHtml(p.title)}"
              class="relative w-16 h-16 rounded-xl overflow-hidden img-fallback-bg shrink-0"
            >
              <img
                src="${escapeHtml(imgUrl)}"
                alt="${escapeHtml(p.title)}"
                loading="lazy"
                decoding="async"
                data-fallback="true"
                data-fallback-label="${escapeHtml(p.title)}"
                class="w-full h-full object-cover"
              />
            </button>
            <div class="flex-1 min-w-0">
              <button
                type="button"
                data-action="open-pdp-from-wishlist"
                data-product-id="${escapeHtml(p.id)}"
                class="font-bold text-xs truncate block text-left w-full hover:text-vermilion transition-colors"
              >${escapeHtml(p.title)}</button>
              <p class="font-mono text-xs font-bold text-vermilion mt-0.5">${escapeHtml(formatMoney(effPriceUsd, state.currency, rate))}</p>
              <div class="flex items-center gap-2 mt-2">
                <button
                  type="button"
                  data-action="move-wishlist-to-cart"
                  data-product-id="${escapeHtml(p.id)}"
                  ${disableMove ? 'disabled' : ''}
                  class="px-3 py-1 rounded-full text-[11px] font-semibold ${
                    disableMove
                      ? 'bg-black/10 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed'
                      : 'bg-obsidian dark:bg-white text-white dark:text-obsidian'
                  }"
                >${isOut ? 'Out of Stock' : remaining <= 0 ? 'Max in Cart' : 'Move to Cart'}</button>
                <button
                  type="button"
                  data-action="toggle-wishlist"
                  data-product-id="${escapeHtml(p.id)}"
                  class="text-[11px] text-obsidian/60 dark:text-white/60 hover:text-vermilion"
                >Remove</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    if (footer) {
      if (availableCount > 0) {
        footer.classList.remove('hidden');
        footer.innerHTML = `
          <button
            type="button"
            data-action="wishlist-add-all"
            class="w-full py-3 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold hover:opacity-90 active:scale-95 transition-all"
          >
            Move All Available (${availableCount}) to Cart
          </button>
        `;
      } else {
        footer.innerHTML = '';
        footer.classList.add('hidden');
      }
    }
  });

  bindImageFallbacks(container);
}

// ===========================================================================
// Smart Cart Drawer & Mobile Quick-Cart Bar ([A3][A6])
// ===========================================================================
function animateCartBadge() {
  const b = document.getElementById('cart-badge');
  if (!b) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  b.classList.add('scale-125');
  setTimeout(() => b.classList.remove('scale-125'), 200);
}

function updateMobileCartBar(count = null, formattedTotal = null) {
  const bar = document.getElementById('mobile-cart-bar');
  const countEl = document.getElementById('mobile-cart-bar-count');
  const totalEl = document.getElementById('mobile-cart-bar-total');
  if (!bar) return;

  const itemCount = count !== null ? count : state.cart.reduce((sum, i) => sum + i.qty, 0);
  if (itemCount === 0 || openOverlayStack.length > 0) {
    bar.classList.add('hidden');
    storefrontV2?.syncCompareBarPosition?.();
    return;
  }

  const totalText = formattedTotal !== null ? formattedTotal : getCartTotals().formatted.total;
  if (countEl) countEl.textContent = String(itemCount);
  if (totalEl) totalEl.textContent = `${totalText} →`;
  bar.classList.remove('hidden');
  storefrontV2?.syncCompareBarPosition?.();
}

let activeQuoteSyncToken = 0;

function computeCheckoutSnapshot() {
  const t = getCartTotals();
  return JSON.stringify({
    items: state.cart.map((i) => [i.key, i.qty, i.effective_price_usd]),
    promo: state.promo?.code || null,
    currency: state.currency,
    subtotalUsd: t.subtotalUsd,
    discountUsd: t.discountUsd,
    shippingUsd: t.shippingUsd,
    totalUsd: t.totalUsd,
  });
}

async function refreshServerCartQuote() {
  const token = ++activeQuoteSyncToken;
  const prevSnap = computeCheckoutSnapshot();
  const res = await syncCartQuoteFromServer();
  if (token !== activeQuoteSyncToken || !res?.ok) return res;

  if (res.promoClearedReason) {
    lastPromoInlineMsg = res.promoClearedReason;
  }

  renderCart();
  renderCatalog();
  renderBundleSection();

  if (Array.isArray(res.warnings) && res.warnings.length > 0) {
    showToast(res.warnings[0], 'error');
  }

  if (overlayRegistry.get('checkout')?.isOpen && state.checkout.step !== 3 && !checkoutSubmitInFlight) {
    if (state.cart.length === 0) {
      closeOverlay('checkout');
    } else {
      const nextSnap = computeCheckoutSnapshot();
      const shouldRebuild = state.checkout.step !== 2 || nextSnap !== prevSnap;
      if (shouldRebuild) {
        preserveFocusWithin(document.getElementById('checkout-body'), () =>
          renderCheckout({ focusHeading: false })
        );
      }
    }
  }
  return res;
}

function renderCartWarningsBanner() {
  const banner = document.getElementById('cart-warnings-banner');
  if (!banner) return;
  const warnings = Array.isArray(state.cartWarnings) ? state.cartWarnings : [];
  if (warnings.length === 0) {
    banner.innerHTML = '';
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div class="flex items-start justify-between gap-2.5">
      <ul class="space-y-1 flex-1">
        ${warnings.map((w) => `<li class="font-medium leading-snug">⚠ ${escapeHtml(w)}</li>`).join('')}
      </ul>
      <button
        type="button"
        data-action="dismiss-cart-warnings"
        aria-label="Dismiss cart notices"
        class="text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:underline shrink-0"
      >Dismiss</button>
    </div>
  `;
}

function renderCart() {
  renderCartWarningsBanner();
  const count = state.cart.reduce((sum, i) => sum + i.qty, 0);
  const badge = document.getElementById('cart-badge');
  const drawerCount = document.getElementById('cart-drawer-count');
  const clearBtn = document.getElementById('cart-clear-btn');
  if (badge) badge.textContent = String(count);
  if (drawerCount) drawerCount.textContent = String(count);

  if (clearBtn) {
    clearBtn.classList.toggle('hidden', state.cart.length === 0);
    clearBtn.textContent = cartClearConfirmPending ? 'Confirm Clear?' : 'Clear';
    clearBtn.classList.toggle('text-red-600', cartClearConfirmPending);
  }

  const totals = getCartTotals();
  updateMobileCartBar(count, totals.formatted.total);

  const bar = document.getElementById('shipping-progress-bar');
  const textEl = document.getElementById('shipping-progress-text');

  if (bar) bar.style.width = `${totals.shippingProgressPct}%`;
  if (textEl) {
    textEl.textContent =
      totals.shippingRemainingUsd === 0 && totals.subtotalUsd > 0
        ? '✓ You unlocked Free Express Shipping!'
        : `Add ${totals.formatted.shippingRemaining} more for Free Express Shipping`;
  }

  const drawer = document.getElementById('cart-drawer');
  const listEl = document.getElementById('cart-items-container');
  const footerEl = document.getElementById('cart-footer');
  if (!listEl || !footerEl) return;

  preserveFocusWithin(drawer, () => {
    if (state.cart.length === 0) {
      listEl.innerHTML = `
        <div class="text-center py-16 space-y-2">
          <p class="text-4xl" aria-hidden="true">🛍️</p>
          <p class="font-bold text-sm">Your cart is empty</p>
          <p class="text-xs text-obsidian/60 dark:text-white/60">Explore our catalog or grab the 20%-off Work &amp; Travel Kit.</p>
        </div>
      `;
      footerEl.innerHTML = `
        <button type="button" data-action="close-cart" class="w-full py-3 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold">
          Continue Shopping
        </button>
      `;
      return;
    }

    const rate = state.siteConfig.usd_to_inr;
    const crossSell = getCartCrossSellProducts(2);

    listEl.innerHTML =
      state.cart
        .map((item) => {
          const prod = getProductById(item.id);
          const hasMatrix = Array.isArray(prod?.variants) && prod.variants.length > 0;
          const itemVariant = prod ? getProductVariant(prod, item.color, item.option) : null;
          const stockLimit = prod
            ? (hasMatrix ? (itemVariant ? itemVariant.stock : 0) : prod.stock)
            : item.qty;
          const totalProductQty = getProductCartQty(item.id);
          const currentQtyForLimit = hasMatrix ? item.qty : totalProductQty;
          const atProductCap = totalProductQty >= MAX_QTY_PER_PRODUCT;
          const atStockLimit = prod ? currentQtyForLimit >= stockLimit : false;
          const disableInc = atProductCap || atStockLimit;
          const limitLabel = atProductCap
            ? `Max ${MAX_QTY_PER_PRODUCT} per product`
            : `Max stock (${stockLimit})`;
          const imgUrl = sanitizeImageUrl(item.image_url);

          return `
            <div class="flex items-start gap-3 p-3 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/6 dark:border-white/8">
              <div class="relative w-16 h-16 rounded-xl overflow-hidden img-fallback-bg shrink-0">
                <img
                  src="${escapeHtml(imgUrl)}"
                  alt="${escapeHtml(item.title)}"
                  loading="lazy"
                  decoding="async"
                  data-fallback="true"
                  data-fallback-label="${escapeHtml(item.title)}"
                  class="w-full h-full object-cover"
                />
              </div>
              <div class="flex-1 min-w-0">
                <div class="flex items-start justify-between gap-2">
                  <h4 class="font-bold text-xs leading-snug truncate">${escapeHtml(item.title)}</h4>
                  <button
                    type="button"
                    data-action="remove-cart-item"
                    data-cart-key="${escapeHtml(item.key)}"
                    aria-label="Remove ${escapeHtml(item.title)} from cart"
                    class="text-obsidian/60 dark:text-white/60 hover:text-vermilion text-xs px-1"
                  >✕</button>
                </div>
                <p class="text-[11px] text-obsidian/60 dark:text-white/60 truncate">${escapeHtml(item.variant)}</p>
                <div class="flex items-center justify-between mt-2">
                  <div class="flex items-center gap-1.5 bg-white dark:bg-darkcard rounded-full px-2 py-0.5 border border-black/10 dark:border-white/10">
                    <button
                      type="button"
                      data-action="cart-qty-dec"
                      data-cart-key="${escapeHtml(item.key)}"
                      aria-label="Decrease quantity for ${escapeHtml(item.title)}"
                      class="w-5 h-5 font-bold text-xs"
                    >−</button>
                    <span class="font-mono text-xs font-bold min-w-[16px] text-center">${item.qty}</span>
                    <button
                      type="button"
                      data-action="cart-qty-inc"
                      data-cart-key="${escapeHtml(item.key)}"
                      aria-label="Increase quantity for ${escapeHtml(item.title)}"
                      ${disableInc ? 'disabled' : ''}
                      class="w-5 h-5 font-bold text-xs disabled:opacity-35"
                    >+</button>
                  </div>
                  <span class="font-mono text-xs font-bold">${escapeHtml(formatLineTotal(item.effective_price_usd, item.qty, state.currency, rate))}</span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-1.5">
                  <button
                    type="button"
                    data-action="save-for-later"
                    data-cart-key="${escapeHtml(item.key)}"
                    class="text-[10px] font-medium text-obsidian/60 dark:text-white/60 hover:text-vermilion transition-colors"
                  >Save for later</button>
                  ${
                    disableInc
                      ? `<span class="text-[10px] font-mono text-amber-700 dark:text-amber-300">${escapeHtml(limitLabel)}</span>`
                      : ''
                  }
                </div>
              </div>
            </div>
          `;
        })
        .join('') +
      (crossSell.length > 0
        ? `<div class="pt-3 border-t border-black/8 dark:border-white/10 space-y-2">
            <p class="font-mono text-[10px] uppercase tracking-widest text-obsidian/60 dark:text-white/60 font-bold">Complete Your Setup</p>
            ${crossSell
              .map((cs) => {
                const csVar = getDefaultVariantForProduct(cs);
                const csImg = sanitizeImageUrl(csVar?.image_url) || sanitizeImageUrl(cs.image_url);
                const csPrice = formatMoney(getEffectivePriceUsd(cs, csVar), state.currency, rate);
                const { colors: csColors, options: csOptions } = getProductPaletteAndOptions(cs);
                const csColor = csVar?.color || csColors[0]?.name || 'Standard';
                const csOption = csVar?.option || csOptions[0] || 'Standard';
                return `
                  <div class="flex items-center gap-2.5 p-2.5 rounded-xl bg-offwhite/70 dark:bg-darkbg/70 border border-black/6 dark:border-white/8">
                    <div class="w-11 h-11 rounded-lg overflow-hidden img-fallback-bg shrink-0">
                      <img src="${escapeHtml(csImg)}" alt="${escapeHtml(cs.title)}" loading="lazy" decoding="async" data-fallback="true" data-fallback-label="${escapeHtml(cs.title)}" class="w-full h-full object-cover" />
                    </div>
                    <div class="flex-1 min-w-0">
                      <p class="text-[11px] font-bold truncate">${escapeHtml(cs.title)}</p>
                      <p class="font-mono text-[11px] text-obsidian/65 dark:text-white/65">${escapeHtml(csPrice)}</p>
                    </div>
                    <button
                      type="button"
                      data-action="add-to-cart"
                      data-product-id="${escapeHtml(cs.id)}"
                      data-color="${escapeHtml(csColor)}"
                      data-option="${escapeHtml(csOption)}"
                      class="px-2.5 py-1.5 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-[10px] font-semibold hover:bg-vermilion dark:hover:bg-vermilion dark:hover:text-white transition-colors shrink-0"
                    >+ Add</button>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : '');

    bindImageFallbacks(listEl);

    footerEl.innerHTML = `
      <div class="space-y-2">
        ${
          state.promo
            ? `<div class="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs">
                <span class="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                  ${escapeHtml(state.promo.code)} (${escapeHtml(state.promo.discount_percent)}% off)
                </span>
                <button type="button" data-action="remove-promo" class="text-xs font-semibold text-vermilion hover:underline">Remove</button>
              </div>`
            : ''
        }
        <form id="cart-promo-form" class="flex gap-2">
          <label for="cart-promo-input" class="sr-only">Promo code</label>
          <input
            id="cart-promo-input"
            type="text"
            placeholder="${(() => {
              if (state.promo) return 'Replace with another code';
              const activePills = (Array.isArray(state.promoCodes) ? state.promoCodes : []).filter(
                (p) => p && p.active && p.code
              );
              return activePills.length > 0
                ? `Promo: ${escapeHtml(activePills.map((p) => p.code).join(' or '))}`
                : 'Enter promo code';
            })()}"
            class="flex-1 px-3 py-2 rounded-xl text-xs bg-white dark:bg-darkcard border border-black/10 dark:border-white/10 font-mono uppercase"
          />
          <button type="submit" class="px-4 py-2 rounded-xl bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold">
            ${state.promo ? 'Switch' : 'Apply'}
          </button>
        </form>
        ${(() => {
          const activePills = (Array.isArray(state.promoCodes) ? state.promoCodes : []).filter(
            (p) => p && p.active && p.code
          );
          if (state.promo || activePills.length === 0) return '';
          return `
            <div class="flex flex-wrap items-center gap-1.5 text-[10px] text-obsidian/60 dark:text-white/60">
              <span>Quick apply:</span>
              ${activePills
                .map((p) => {
                  const pct = Math.round(safeNumber(p.discount_percent, 0));
                  return `<button type="button" data-action="quick-promo" data-code="${escapeHtml(p.code)}" class="px-2 py-0.5 rounded-full bg-white dark:bg-darkcard border border-black/10 dark:border-white/15 font-mono font-semibold hover:border-vermilion hover:text-vermilion transition-colors">${escapeHtml(p.code)} (${pct}% off)</button>`;
                })
                .join('')}
            </div>
          `;
        })()}
        ${
          lastPromoInlineMsg
            ? `<p role="status" class="text-[11px] font-medium text-vermilion">${escapeHtml(lastPromoInlineMsg)}</p>`
            : ''
        }
      </div>

      <div class="space-y-1.5 text-xs pt-1">
        <div class="flex justify-between text-obsidian/65 dark:text-white/65">
          <span>Subtotal</span>
          <span class="font-mono">${escapeHtml(totals.formatted.subtotal)}</span>
        </div>
        ${
          totals.discountUsd > 0
            ? `<div class="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold">
                <span>Promo (${escapeHtml(state.promo.code)})</span>
                <span class="font-mono">-${escapeHtml(totals.formatted.discount)}</span>
              </div>`
            : ''
        }
        <div class="flex justify-between text-obsidian/65 dark:text-white/65">
          <span>Standard Shipping</span>
          <span class="font-mono">${escapeHtml(totals.formatted.shipping)}</span>
        </div>
        <div class="flex justify-between text-sm font-bold pt-2 border-t border-black/10 dark:border-white/10">
          <span>Total</span>
          <span class="font-mono text-base">${escapeHtml(totals.formatted.total)}</span>
        </div>
      </div>

      ${
        IS_PRODUCTION_MISCONFIGURED
          ? `<p role="alert" class="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs font-semibold text-red-700 dark:text-red-300">Configuration required — contact ${escapeHtml(SUPPORT_EMAIL)}.</p>`
          : ''
      }

      <button
        type="button"
        data-action="proceed-to-checkout"
        ${IS_PRODUCTION_MISCONFIGURED ? 'disabled aria-disabled="true"' : ''}
        class="w-full py-3.5 rounded-full bg-vermilion text-white text-xs font-semibold hover:opacity-95 active:scale-95 transition-all shadow-lg shadow-vermilion/20 disabled:opacity-45 disabled:cursor-not-allowed"
      >
        ${IS_PRODUCTION_MISCONFIGURED ? 'Checkout Disabled (Configuration Required)' : 'Proceed to Express Checkout &rarr;'}
      </button>
    `;
  });
}

// ===========================================================================
// Printable Receipt Helper (Zero New Tabs)
// ===========================================================================
function printOrderReceipt(order) {
  const root = document.getElementById('print-receipt-root');
  if (!root || !order) return;

  const orderCurrency = 'INR';
  const orderRate = Number(order.exchange_rate_snapshot) || state.siteConfig.usd_to_inr;
  const items = Array.isArray(order.items_json) ? order.items_json : [];
  const addr = order.shipping_address;
  const dateLabel = formatOrderDate(order.created_at, orderCurrency);

  root.innerHTML = `
    <div style="max-width:680px;margin:0 auto;font-family:system-ui,sans-serif;line-height:1.5;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:16px;margin-bottom:20px;">
        <div>
          <h1 style="font-size:24px;font-weight:800;margin:0;letter-spacing:-0.03em;">KOVA<span style="color:#FF4D1C;">.</span></h1>
          <p style="font-size:12px;color:#555;margin:4px 0 0;">Order Receipt &amp; Summary</p>
        </div>
        <div style="text-align:right;font-size:12px;">
          <div style="font-family:monospace;font-weight:700;font-size:14px;">${escapeHtml(order.order_number)}</div>
          <div style="color:#555;">Date: ${escapeHtml(dateLabel)}</div>
          <div style="color:#555;text-transform:uppercase;">Status: ${escapeHtml(order.status || 'pending')}</div>
        </div>
      </div>

      ${
        order.customer_name || addr
          ? `<div style="margin-bottom:20px;font-size:12px;">
              ${order.customer_name ? `<div><strong>Customer:</strong> ${escapeHtml(order.customer_name)} (${escapeHtml(order.customer_email || '')})</div>` : ''}
              ${addr?.address ? `<div><strong>Ship to:</strong> ${escapeHtml(addr.address)}, ${escapeHtml(addr.city || '')}${addr.state ? `, ${escapeHtml(addr.state)}` : ''} ${escapeHtml(addr.postal || '')}, ${escapeHtml(addr.country || '')}</div>` : ''}
              <div><strong>Payment Method:</strong> ${escapeHtml(String(order.payment_method || '').toUpperCase())} (${escapeHtml(orderCurrency)})</div>
              ${
                String(order.tracking_number || '').trim()
                  ? `<div><strong>Tracking:</strong> ${order.tracking_carrier ? `${escapeHtml(order.tracking_carrier)} — ` : ''}<span style="font-family:monospace;">${escapeHtml(order.tracking_number)}</span></div>`
                  : ''
              }
              ${order.demo_mode || order.payment_handoff_mode === 'demo' || isDemoModeActive() ? '<div><strong>Mode:</strong> DEMO — no payment taken</div>' : ''}
            </div>`
          : ''
      }

      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:20px;">
        <thead>
          <tr style="border-bottom:1px solid #ccc;text-align:left;">
            <th style="padding:8px 0;">Item</th>
            <th style="padding:8px 0;text-align:center;">Qty</th>
            <th style="padding:8px 0;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>
          ${items
            .map(
              (i) => `
            <tr style="border-bottom:1px solid #eee;">
              <td style="padding:8px 0;">
                <strong>${escapeHtml(i.title)}</strong>
                ${i.variant ? `<div style="font-size:11px;color:#666;">${escapeHtml(i.variant)}</div>` : ''}
              </td>
              <td style="padding:8px 0;text-align:center;font-family:monospace;">${safeNumber(i.qty, 1)}</td>
              <td style="padding:8px 0;text-align:right;font-family:monospace;">${escapeHtml(formatMoney(i.line_total_usd, orderCurrency, orderRate))}</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>

      <div style="max-width:260px;margin-left:auto;font-size:12px;">
        <div style="display:flex;justify-content:space-between;padding:4px 0;">
          <span>Subtotal</span>
          <span style="font-family:monospace;">${escapeHtml(formatMoney(order.subtotal_usd, orderCurrency, orderRate))}</span>
        </div>
        ${
          safeNumber(order.discount_usd, 0) > 0
            ? `<div style="display:flex;justify-content:space-between;padding:4px 0;">
                <span>Promo (${escapeHtml(order.promo_code || '')})</span>
                <span style="font-family:monospace;">-${escapeHtml(formatMoney(order.discount_usd, orderCurrency, orderRate))}</span>
              </div>`
            : ''
        }
        <div style="display:flex;justify-content:space-between;padding:4px 0;">
          <span>Shipping</span>
          <span style="font-family:monospace;">${safeNumber(order.shipping_usd, 0) === 0 ? 'FREE' : escapeHtml(formatMoney(order.shipping_usd, orderCurrency, orderRate))}</span>
        </div>
        <div style="display:flex;justify-content:space-between;padding:8px 0;border-top:2px solid #111;font-weight:700;font-size:14px;margin-top:4px;">
          <span>Total</span>
          <span style="font-family:monospace;">${escapeHtml(formatOrderDisplayTotal(order))}</span>
        </div>
      </div>
    </div>
  `;

  document.body.classList.add('printing-receipt');
  const printMql = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  let cleanedUp = false;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    document.body.classList.remove('printing-receipt');
    window.removeEventListener('afterprint', cleanup);
    if (printMql) {
      if (typeof printMql.removeEventListener === 'function') {
        printMql.removeEventListener('change', onPrintMediaChange);
      } else if (typeof printMql.removeListener === 'function') {
        printMql.removeListener(onPrintMediaChange);
      }
    }
  };

  function onPrintMediaChange(e) {
    if (!e.matches) {
      cleanup();
    }
  }

  window.addEventListener('afterprint', cleanup, { once: true });
  if (printMql) {
    if (typeof printMql.addEventListener === 'function') {
      printMql.addEventListener('change', onPrintMediaChange);
    } else if (typeof printMql.addListener === 'function') {
      printMql.addListener(onPrintMediaChange);
    }
  }

  if (typeof window.print === 'function') {
    try {
      window.print();
    } catch {
      cleanup();
      showToast('Unable to open print dialog', 'error');
    }
  } else {
    showToast('Printing is not supported in this preview', 'error');
    cleanup();
  }
}

// ===========================================================================
// Multi-Step PCI-Safe Express Checkout ([A4][A7][B5] & HARD RULE 5)
// ===========================================================================
/**
 * [B5] PCI-safe payment handoff after verified order creation.
 * No card numbers or CVV inputs are ever collected by KOVA client code.
 * Throws if PAYMENTS_ONLINE_ENABLED is false for non-COD live orders.
 */
async function handlePaymentGatewayHandoff(order) {
  if (!order) return { ok: true, mode: 'none', notice: '' };
  const method = String(order.payment_method || '').toLowerCase();
  const isDemoMode = isDemoModeActive();

  if (isWooCommerceSelected()) {
    if (method === 'cod') {
      return {
        ok: true,
        mode: 'cod',
        notice: 'Cash / UPI on Delivery order created in WooCommerce. Order remains pending until dispatch.',
      };
    }
    const redirectUrl = sanitizeWooRedirectUrl(order.payment_url || '', WOOCOMMERCE_STORE_URL);
    if (!redirectUrl) {
      throw new Error(
        'WooCommerce did not return a valid hosted payment URL. Check WOOCOMMERCE_STORE_URL and proxy configuration.'
      );
    }
    return {
      ok: true,
      mode: 'gateway',
      provider: 'woocommerce',
      redirectUrl,
      notice: 'Redirecting to WooCommerce checkout…',
    };
  }

  if (method === 'cod') {
    return {
      ok: true,
      mode: isDemoMode ? 'demo' : 'cod',
      notice: isDemoMode
        ? 'DEMO — no payment taken. Cash / UPI on Delivery preview order created.'
        : 'Cash / UPI on Delivery confirmed. Order remains pending until dispatch.',
    };
  }

  if (isDemoMode) {
    return {
      ok: true,
      mode: 'demo',
      provider: method,
      notice: `DEMO — no payment taken. Preview ${method.toUpperCase()} order created without charging a card or UPI account.`,
    };
  }

  if (!PAYMENTS_ONLINE_ENABLED) {
    throw new Error('Online payments are not yet enabled');
  }

  // Hosted checkout session integration (separate future Edge Functions: create-payment-session + payment-webhook)
  if (typeof supabase?.functions?.invoke !== 'function') {
    throw new Error('Online payment session service is unavailable.');
  }

  const { data, error } = await supabase.functions.invoke('create-payment-session', {
    body: { order_number: order.order_number },
  });
  const redirectRaw = String(data?.url || '').trim();
  let safeRedirectUrl = '';
  try {
    const parsedUrl = new URL(redirectRaw);
    if (parsedUrl.protocol === 'https:') safeRedirectUrl = parsedUrl.toString();
  } catch {
    safeRedirectUrl = '';
  }
  if (error || !safeRedirectUrl) {
    throw new Error(
      error?.message ||
        'Online payment session could not be initialized. Keep PAYMENTS_ONLINE_ENABLED=false until create-payment-session is deployed.'
    );
  }

  return {
    ok: true,
    mode: 'gateway',
    provider: method,
    redirectUrl: safeRedirectUrl,
    notice: `Redirecting to ${method.toUpperCase()} hosted checkout…`,
  };
}

let loadedCaptchaScriptProvider = '';
let captchaScriptLoadPromise = null;
let activeCaptchaWidget = { provider: '', widgetId: null };
let checkoutSubmitInFlight = false;

function teardownCheckoutCaptchaWidget() {
  if (activeCaptchaWidget.widgetId !== null) {
    try {
      if (activeCaptchaWidget.provider === 'turnstile' && globalThis.turnstile?.remove) {
        globalThis.turnstile.remove(activeCaptchaWidget.widgetId);
      } else if (activeCaptchaWidget.provider === 'turnstile' && globalThis.turnstile?.reset) {
        globalThis.turnstile.reset(activeCaptchaWidget.widgetId);
      } else if (activeCaptchaWidget.provider === 'hcaptcha' && globalThis.hcaptcha?.remove) {
        globalThis.hcaptcha.remove(activeCaptchaWidget.widgetId);
      } else if (activeCaptchaWidget.provider === 'hcaptcha' && globalThis.hcaptcha?.reset) {
        globalThis.hcaptcha.reset(activeCaptchaWidget.widgetId);
      }
    } catch {
      // Ignore provider teardown errors when DOM container is replaced
    }
  }
  activeCaptchaWidget = { provider: '', widgetId: null };
}

function resetCheckoutCaptchaWidget() {
  clearCheckoutCaptchaToken();
  const host = document.getElementById('chk-captcha-host');
  if (activeCaptchaWidget.widgetId !== null) {
    try {
      if (activeCaptchaWidget.provider === 'turnstile' && globalThis.turnstile?.reset) {
        globalThis.turnstile.reset(activeCaptchaWidget.widgetId);
        return;
      }
      if (activeCaptchaWidget.provider === 'hcaptcha' && globalThis.hcaptcha?.reset) {
        globalThis.hcaptcha.reset(activeCaptchaWidget.widgetId);
        return;
      }
    } catch {
      // Fall back to tearing down and clearing host container below
    }
    teardownCheckoutCaptchaWidget();
  }
  if (host) {
    host.replaceChildren();
  }
}

function ensureCheckoutCaptchaScript(provider) {
  if (!provider || (provider !== 'turnstile' && provider !== 'hcaptcha')) return Promise.resolve(false);
  if (provider === 'turnstile' && globalThis.turnstile) return Promise.resolve(true);
  if (provider === 'hcaptcha' && globalThis.hcaptcha) return Promise.resolve(true);

  if (loadedCaptchaScriptProvider === provider && captchaScriptLoadPromise) {
    return captchaScriptLoadPromise;
  }

  loadedCaptchaScriptProvider = provider;
  const src =
    provider === 'hcaptcha'
      ? 'https://js.hcaptcha.com/1/api.js?render=explicit'
      : 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

  captchaScriptLoadPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (!ok) {
        loadedCaptchaScriptProvider = '';
        captchaScriptLoadPromise = null;
        script.remove();
      }
      resolve(ok);
    };
    const timeoutId = setTimeout(() => finish(false), 10000);
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const ready = (provider === 'turnstile' && Boolean(globalThis.turnstile)) ||
        (provider === 'hcaptcha' && Boolean(globalThis.hcaptcha));
      finish(ready);
    };
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });
  return captchaScriptLoadPromise;
}

async function mountCheckoutCaptchaWidget() {
  const host = document.getElementById('chk-captcha-host');
  if (!host || !CAPTCHA_PROVIDER || !CAPTCHA_SITE_KEY) return;
  const ok = await ensureCheckoutCaptchaScript(CAPTCHA_PROVIDER);
  if (!host.isConnected || state.checkout.step !== 2) return;
  if (!ok) {
    teardownCheckoutCaptchaWidget();
    clearCheckoutCaptchaToken();
    const note = document.createElement('p');
    note.className = 'text-[11px] font-medium text-red-600 dark:text-red-400 text-center';
    note.textContent = 'Could not load CAPTCHA challenge. Disable script blockers or refresh to retry.';
    host.replaceChildren(note);
    return;
  }

  teardownCheckoutCaptchaWidget();
  clearCheckoutCaptchaToken();
  host.replaceChildren();
  const widgetDiv = document.createElement('div');
  host.appendChild(widgetDiv);

  const onSuccess = (token) => {
    const clean = String(token || '').trim();
    if (!clean) {
      clearCheckoutCaptchaToken();
      return;
    }
    if (hasConsumedCaptchaToken(clean)) {
      console.warn('[KOVA] Detected duplicate/stale CAPTCHA token from widget; resetting challenge.');
      resetCheckoutCaptchaWidget();
      return;
    }
    state.checkout.captchaToken = clean;
  };
  const onExpired = () => {
    clearCheckoutCaptchaToken();
  };

  let widgetId = null;
  if (CAPTCHA_PROVIDER === 'turnstile' && globalThis.turnstile?.render) {
    widgetId = globalThis.turnstile.render(widgetDiv, {
      sitekey: CAPTCHA_SITE_KEY,
      callback: onSuccess,
      'expired-callback': onExpired,
      'error-callback': onExpired,
    });
  } else if (CAPTCHA_PROVIDER === 'hcaptcha' && globalThis.hcaptcha?.render) {
    widgetId = globalThis.hcaptcha.render(widgetDiv, {
      sitekey: CAPTCHA_SITE_KEY,
      callback: onSuccess,
      'expired-callback': onExpired,
      'error-callback': onExpired,
    });
  }
  activeCaptchaWidget = {
    provider: CAPTCHA_PROVIDER,
    widgetId: widgetId !== undefined && widgetId !== null ? widgetId : null,
  };
}

function openCheckout() {
  if (IS_PRODUCTION_MISCONFIGURED) {
    showToast(`Configuration required — contact ${SUPPORT_EMAIL}`, 'error');
    return;
  }
  if (state.cart.length === 0) {
    showToast('Add an item to your cart first', 'error');
    return;
  }
  state.checkout.step = 1;
  resetCheckoutCaptchaWidget();
  prefillCheckoutFromProfile({ force: false });
  state.checkout.paymentMethod = normalizePaymentMethod(
    state.checkout.paymentMethod,
    state.currency,
    state.checkout.form.country,
    { onlineEnabled: isOnlineCheckoutEnabledForStore() }
  );
  lastRenderedCheckoutStep = null;
  renderCheckout({ focusHeading: false });
  openOverlay('checkout');
  requestAnimationFrame(() => {
    document.getElementById('checkout-heading')?.focus({ preventScroll: true });
  });

  if (state.cart.length > 0) {
    void refreshServerCartQuote();
  }

  if (customerAccountState.user) {
    fetchCustomerProfile(customerAccountState.user.id).then((freshProfile) => {
      if (!freshProfile) return;
      customerAccountState.profile = freshProfile;
      updateHeaderAccountUI();
      if (
        prefillCheckoutFromProfile({ force: false }) &&
        overlayRegistry.get('checkout')?.isOpen &&
        state.checkout.step === 1
      ) {
        preserveFocusWithin(document.getElementById('checkout-body'), () =>
          renderCheckout({ focusHeading: false })
        );
      }
    });
  }
}

function renderCheckout({ focusHeading = true } = {}) {
  const step = state.checkout.step;
  const stepChanged = focusHeading && lastRenderedCheckoutStep !== step;
  lastRenderedCheckoutStep = step;
  const stepsEl = document.getElementById('checkout-steps-indicator');
  const body = document.getElementById('checkout-body');
  if (!stepsEl || !body) return;

  stepsEl.innerHTML = ['1. Shipping', '2. Payment', '3. Confirmed']
    .map(
      (label, i) => `
      <span class="${
        i + 1 === step
          ? 'text-vermilion font-bold'
          : i + 1 < step
            ? 'text-emerald-600 dark:text-emerald-400'
            : 'opacity-60'
      }">${escapeHtml(label)}</span>
      ${i < 2 ? '<span class="opacity-60" aria-hidden="true">/</span>' : ''}
    `
    )
    .join('');

  const totals = getCartTotals();

  if (step === 1) {
    teardownCheckoutCaptchaWidget();
    clearCheckoutCaptchaToken();
    const f = state.checkout.form;
    const hasDraftValues = Boolean(f.name || f.email || f.phone || f.address || f.city || f.state || f.postal);
    const etaText = computeDeliveryEstimate(f.country);
    const isSignedIn = Boolean(customerAccountState.user);
    const onlineEnabled = isOnlineCheckoutEnabledForStore();
    const isIndiaCountry = isIndiaShippingCountry(f.country);

    body.innerHTML = `
      <form id="checkout-shipping-form" novalidate class="space-y-4">
        <div class="flex items-center justify-between gap-2">
          <h3 id="checkout-heading" tabindex="-1" class="text-lg font-bold focus:outline-none">Shipping Information</h3>
          ${
            hasDraftValues
              ? `<button type="button" data-action="clear-checkout-draft" class="text-[11px] font-semibold text-obsidian/60 dark:text-white/60 hover:text-vermilion transition-colors">Clear saved details</button>`
              : ''
          }
        </div>

        ${
          !onlineEnabled
            ? `<div role="status" class="px-3.5 py-2.5 rounded-2xl bg-amber-500/12 border border-amber-500/30 text-xs text-amber-900 dark:text-amber-200">
                <strong>India delivery only:</strong> Online payments are coming soon — only Cash on Delivery (India) is currently available.
              </div>`
            : ''
        }

        ${
          isSignedIn
            ? `<div class="px-3.5 py-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span id="chk-account-banner-text" class="font-medium text-emerald-800 dark:text-emerald-300"></span>
                <button type="button" data-action="prefill-from-profile" class="text-[11px] font-semibold text-vermilion hover:underline">Fill from saved profile</button>
              </div>`
            : `<div class="px-3.5 py-2.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span class="text-obsidian/70 dark:text-white/70">Have a KOVA account?</span>
                <a href="./account.html" class="font-semibold text-vermilion hover:underline">Sign in to pre-fill &rarr;</a>
              </div>`
        }

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label for="chk-name" class="block text-xs font-semibold mb-1">Full Name</label>
            <input id="chk-name" type="text" required autocomplete="name" placeholder="Aarav Mehta" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <p id="chk-err-name" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
          <div>
            <label for="chk-email" class="block text-xs font-semibold mb-1">Email Address</label>
            <input id="chk-email" type="email" required autocomplete="email" placeholder="aarav@domain.com" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <p id="chk-err-email" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label for="chk-phone" class="block text-xs font-semibold mb-1">Phone (Optional)</label>
            <input id="chk-phone" type="tel" autocomplete="tel" placeholder="+91 98765 43210" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <p id="chk-err-phone" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
          <div>
            <label for="chk-country" class="block text-xs font-semibold mb-1">Country</label>
            <input id="chk-country" type="text" required list="chk-country-list" autocomplete="country-name" placeholder="India" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <datalist id="chk-country-list">
              ${COMMON_COUNTRIES.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}
            </datalist>
            <p id="chk-err-country" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
        </div>

        <div>
          <label for="chk-address" class="block text-xs font-semibold mb-1">Street Address</label>
          <input id="chk-address" type="text" required autocomplete="street-address" placeholder="402 Pali Hill, Bandra West" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
          <p id="chk-err-address" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label for="chk-city" class="block text-xs font-semibold mb-1">City</label>
            <input id="chk-city" type="text" required autocomplete="address-level2" placeholder="Mumbai" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <p id="chk-err-city" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
          <div>
            <label for="chk-state" class="block text-xs font-semibold mb-1">State${isIndiaCountry ? ' *' : ''}</label>
            <input id="chk-state" type="text" list="chk-state-list" ${isIndiaCountry ? 'required' : ''} autocomplete="address-level1" placeholder="Maharashtra" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <datalist id="chk-state-list">
              ${INDIAN_STATES.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('')}
            </datalist>
            <p id="chk-err-state" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
          <div>
            <label for="chk-postal" class="block text-xs font-semibold mb-1">${isIndiaCountry ? 'PIN Code *' : 'Postal Code'}</label>
            <input id="chk-postal" type="text" required autocomplete="postal-code" placeholder="400050" class="w-full px-3.5 py-2.5 rounded-xl text-sm bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
            <p id="chk-err-postal" role="alert" class="hidden text-[11px] text-red-600 font-medium mt-1"></p>
          </div>
        </div>

        <div class="p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 flex items-center justify-between text-xs">
          <div>
            <p class="font-bold">Tracked Standard Dispatch</p>
            <p class="text-[11px] text-obsidian/60 dark:text-white/60">${escapeHtml(etaText)} &bull; Free over ${escapeHtml(totals.formatted.threshold)} post-discount</p>
          </div>
          <span class="font-mono font-bold">${escapeHtml(totals.formatted.shipping)}</span>
        </div>

        <p id="chk-step1-err" role="alert" class="hidden text-xs font-semibold text-red-600"></p>

        <button type="submit" class="w-full py-3.5 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold hover:opacity-90 active:scale-95 transition-all">
          Continue to Payment &rarr;
        </button>
      </form>
    `;

    const fieldMap = {
      'chk-name': f.name || '',
      'chk-email': f.email || '',
      'chk-phone': f.phone || '',
      'chk-country': f.country || '',
      'chk-address': f.address || '',
      'chk-city': f.city || '',
      'chk-state': f.state || '',
      'chk-postal': f.postal || '',
    };
    Object.entries(fieldMap).forEach(([id, val]) => {
      const inputEl = document.getElementById(id);
      if (inputEl) inputEl.value = val;
    });

    const bannerTextEl = document.getElementById('chk-account-banner-text');
    if (bannerTextEl && customerAccountState.user) {
      const displayIdentity = String(
        customerAccountState.profile?.full_name || customerAccountState.user.email || ''
      ).trim();
      bannerTextEl.textContent = displayIdentity
        ? `Signed in as ${displayIdentity}`
        : 'Signed in to your KOVA account';
    }

    if (stepChanged) {
      requestAnimationFrame(() => {
        document.getElementById('checkout-heading')?.focus({ preventScroll: true });
      });
    }
    return;
  }

  if (step === 2) {
    const rate = state.siteConfig.usd_to_inr;
    const f = state.checkout.form;
    const isIndiaShipping = isIndiaShippingCountry(f.country);
    const isDemoMode = isDemoModeActive();
    const onlineEnabled = isOnlineCheckoutEnabledForStore();
    const validMethods = getValidPaymentMethods(state.currency, f.country, { onlineEnabled });
    const displayMethods = getPaymentMethodsForCurrency(state.currency).filter(
      (m) => m.id !== 'cod' || (state.currency === 'INR' && isIndiaShipping)
    );
    state.checkout.paymentMethod = normalizePaymentMethod(
      state.checkout.paymentMethod,
      state.currency,
      f.country,
      { onlineEnabled }
    );
    const activePm =
      validMethods.find((m) => m.id === state.checkout.paymentMethod) || validMethods[0] || null;
    const totalQty = state.cart.reduce((s, i) => s + i.qty, 0);
    const codExceedsLimit = activePm?.id === 'cod' && totals.totalUsd > COD_MAX_ORDER_USD;
    const codNeedsPhone =
      activePm?.id === 'cod' && !isValidPhone(f.phone);
    const regionBlocked = !onlineEnabled && !isIndiaShipping;
    const needsInrSwitchForCod = !onlineEnabled && isIndiaShipping && state.currency !== 'INR';
    const cannotPlaceOrder = !activePm || codExceedsLimit || regionBlocked;
    const captchaConfigured = Boolean(
      (CAPTCHA_PROVIDER === 'turnstile' || CAPTCHA_PROVIDER === 'hcaptcha') && CAPTCHA_SITE_KEY
    );

    // Rebuilding Step 2 HTML mounts a fresh unsolved CAPTCHA widget; never keep a stale token
    teardownCheckoutCaptchaWidget();
    clearCheckoutCaptchaToken();

    preserveFocusWithin(body, () => {
      body.innerHTML = `
        <form id="checkout-payment-form" class="space-y-4">
          <div class="flex items-center justify-between">
            <h3 id="checkout-heading" tabindex="-1" class="text-lg font-bold focus:outline-none">Select Payment (${escapeHtml(state.currency)})</h3>
            <button type="button" data-action="checkout-back-step1" class="text-xs font-semibold text-vermilion hover:underline">&larr; Edit Shipping</button>
          </div>

          ${
            isDemoMode
              ? `<div class="px-3.5 py-2.5 rounded-2xl bg-amber-500/12 border border-amber-500/30 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                  <span class="font-mono font-bold uppercase tracking-wider text-[11px]">DEMO — no payment taken</span>
                  <span class="text-[11px] opacity-85">Simulated checkout preview</span>
                </div>`
              : ''
          }

          <div class="px-3.5 py-2.5 rounded-2xl bg-offwhite/80 dark:bg-darkbg/80 border border-black/8 dark:border-white/10 text-[11px] text-obsidian/70 dark:text-white/70 flex flex-wrap items-center justify-between gap-2">
            <span>Ship to: <strong class="text-obsidian dark:text-white">${escapeHtml(f.name)}</strong> &bull; ${escapeHtml(f.address)}, ${escapeHtml(f.city)}${f.state ? `, ${escapeHtml(f.state)}` : ''} ${escapeHtml(f.postal)}, ${escapeHtml(f.country)}</span>
          </div>

          ${
            !onlineEnabled
              ? regionBlocked
                ? `<div role="alert" class="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs font-semibold text-red-700 dark:text-red-300">
                    Online payment is temporarily unavailable. We cannot accept orders from your region yet.
                  </div>`
                : `<div class="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2.5">
                    <span class="font-medium">Online payment coming soon — Cash on Delivery (India) available now.</span>
                    ${
                      needsInrSwitchForCod
                        ? `<button type="button" data-action="switch-checkout-inr-cod" class="px-3 py-1.5 rounded-full bg-vermilion text-white text-[11px] font-semibold hover:opacity-95">Switch to INR (₹) for COD</button>`
                        : ''
                    }
                  </div>`
              : ''
          }

          <!-- [A4] Currency- and country-aware PCI-safe payment selector -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Payment methods for ${escapeHtml(state.currency)}">
            ${displayMethods
              .map((method) => {
                const isMethodEnabled = validMethods.some((m) => m.id === method.id);
                const selected = Boolean(activePm && method.id === activePm.id);
                return `
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${selected ? 'true' : 'false'}"
                    ${isMethodEnabled ? `data-action="select-payment-method" data-method="${escapeHtml(method.id)}"` : 'disabled aria-disabled="true"'}
                    class="p-4 rounded-2xl border-2 text-left transition-all ${
                      !isMethodEnabled
                        ? 'border-black/8 dark:border-white/8 opacity-55 cursor-not-allowed bg-black/[0.02] dark:bg-white/[0.02]'
                        : selected
                          ? 'border-vermilion bg-vermilion/5'
                          : 'border-black/10 dark:border-white/10 hover:border-obsidian/40 dark:hover:border-white/30'
                    }"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-bold text-xs">${escapeHtml(method.label)}</span>
                      ${
                        !isMethodEnabled
                          ? `<span class="font-mono text-[10px] px-2 py-0.5 rounded bg-black/10 dark:bg-white/10 uppercase">Coming Soon</span>`
                          : `<span class="font-mono text-[10px] px-2 py-0.5 rounded bg-black/5 dark:bg-white/10">${escapeHtml(state.currency)}</span>`
                      }
                    </div>
                    <p class="text-[11px] text-obsidian/65 dark:text-white/65 mt-1.5 leading-relaxed">${escapeHtml(
                      isMethodEnabled
                        ? method.description
                        : 'Online card & wallet payments are coming soon.'
                    )}</p>
                  </button>
                `;
              })
              .join('')}
          </div>

          ${
            onlineEnabled && state.currency === 'INR' && !isIndiaShipping
              ? `<p class="text-[11px] text-obsidian/60 dark:text-white/60 px-1">Note: Cash on Delivery (COD) is available exclusively for shipping addresses in India.</p>`
              : ''
          }

          ${
            activePm
              ? `<div class="p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-xs text-obsidian/70 dark:text-white/70 space-y-2.5">
                  ${
                    activePm.id === 'cod'
                      ? `<p>Pay with cash or UPI upon delivery to <strong>${escapeHtml(f.address)}, ${escapeHtml(f.city)}</strong> (orders up to ${escapeHtml(formatMoney(COD_MAX_ORDER_USD, state.currency, rate))}).</p>
                         ${
                           codNeedsPhone
                             ? `<div>
                                  <label for="chk-cod-phone" class="block text-[11px] font-semibold text-obsidian dark:text-white mb-1">Delivery Phone Number (Required for COD)</label>
                                  <input id="chk-cod-phone" type="tel" required autocomplete="tel" placeholder="+91 98765 43210" class="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-darkcard border border-black/15 dark:border-white/15" />
                                </div>`
                             : ''
                         }
                         ${
                           codExceedsLimit
                             ? `<p class="text-[11px] font-semibold text-red-600">Order total exceeds the ${escapeHtml(formatMoney(COD_MAX_ORDER_USD, state.currency, rate))} Cash on Delivery limit.${onlineEnabled ? ' Choose Razorpay above to proceed.' : ''}</p>`
                             : ''
                         }`
                      : isDemoMode
                        ? 'DEMO — no payment taken. Placing this order records a local demo preview without contacting a payment processor.'
                        : 'No card details are collected on this page. Placing your order redirects to the hosted payment session.'
                  }
                </div>`
              : ''
          }

          ${
            captchaConfigured
              ? `<div id="chk-captcha-host" class="flex justify-center py-1"></div>`
              : ''
          }

          <p id="chk-step2-err" role="alert" class="hidden text-xs font-semibold text-red-600"></p>

          <details class="rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 p-4" open>
            <summary class="text-xs font-bold cursor-pointer flex justify-between items-center">
              <span>Order Summary (${totalQty} items)</span>
              <span class="font-mono text-vermilion">${escapeHtml(totals.formatted.total)}</span>
            </summary>
            <div class="mt-3 pt-3 border-t border-black/8 dark:border-white/10 space-y-1.5 text-xs">
              ${state.cart
                .map(
                  (item) => `
                <div class="flex justify-between gap-2 text-[11px] text-obsidian/75 dark:text-white/75">
                  <span class="truncate">${item.qty}× ${escapeHtml(item.title)} <span class="opacity-60">(${escapeHtml(item.variant)})</span></span>
                  <span class="font-mono shrink-0">${escapeHtml(formatLineTotal(item.effective_price_usd, item.qty, state.currency, rate))}</span>
                </div>
              `
                )
                .join('')}
              <div class="flex justify-between opacity-75 pt-1.5 border-t border-black/6 dark:border-white/8"><span>Subtotal</span><span class="font-mono">${escapeHtml(totals.formatted.subtotal)}</span></div>
              ${
                totals.discountUsd > 0
                  ? `<div class="flex justify-between text-emerald-600 dark:text-emerald-400"><span>Promo (${escapeHtml(state.promo.code)})</span><span class="font-mono">-${escapeHtml(totals.formatted.discount)}</span></div>`
                  : ''
              }
              <div class="flex justify-between opacity-75"><span>Shipping</span><span class="font-mono">${escapeHtml(totals.formatted.shipping)}</span></div>
              <div class="flex justify-between font-bold pt-1.5 border-t border-black/8 dark:border-white/10"><span>Total</span><span class="font-mono">${escapeHtml(totals.formatted.total)}</span></div>
            </div>
          </details>

          <button type="submit" ${cannotPlaceOrder ? 'disabled' : ''} class="w-full py-3.5 rounded-full bg-vermilion text-white text-xs font-semibold hover:opacity-95 active:scale-95 transition-all shadow-lg shadow-vermilion/25 disabled:opacity-45 disabled:cursor-not-allowed">
            ${
              activePm
                ? `${isDemoMode ? 'Place Demo Order' : 'Place Order'} (${escapeHtml(activePm.label)}) &bull; ${escapeHtml(totals.formatted.total)}`
                : needsInrSwitchForCod
                  ? 'Switch to INR (₹) for Cash on Delivery'
                  : 'Online Payments Temporarily Unavailable'
            }
          </button>
        </form>
      `;
    });
    const codPhoneEl = document.getElementById('chk-cod-phone');
    if (codPhoneEl) {
      codPhoneEl.value = f.phone || '';
    }
    if (captchaConfigured) {
      void mountCheckoutCaptchaWidget();
    }
    if (stepChanged) {
      requestAnimationFrame(() => {
        document.getElementById('checkout-heading')?.focus({ preventScroll: true });
      });
    }
    return;
  }

  // STEP 3: ORDER CONFIRMATION ([A7])
  teardownCheckoutCaptchaWidget();
  clearCheckoutCaptchaToken();
  const order = state.checkout.lastOrder;
  if (!order) return;
  lastRenderedOrderForPrint = order;

  const firstName = String(order.customer_name || state.checkout.form.name || 'Customer').split(' ')[0];
  const orderCurrency = 'INR';
  const orderRate = Number(order.exchange_rate_snapshot) || state.siteConfig.usd_to_inr;
  const statusMeta = ORDER_STATUS_META[order.status] || ORDER_STATUS_META.pending;
  const items = Array.isArray(order.items_json) ? order.items_json : [];
  const addr = order.shipping_address;

  body.innerHTML = `
    <div class="text-center py-3 space-y-5">
      <div class="w-16 h-16 mx-auto rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-3xl animate-pop" aria-hidden="true">✓</div>
      <div>
        <div class="inline-flex items-center gap-2">
          <span class="font-mono text-xs text-vermilion font-bold uppercase tracking-wider">Order Reference Created</span>
          <span class="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase ${statusMeta.badgeClass}">${escapeHtml(statusMeta.label)}</span>
        </div>
        <h3 id="checkout-heading" tabindex="-1" class="text-2xl font-extrabold mt-1 focus:outline-none">Thank you, ${escapeHtml(firstName)}!</h3>
        <div class="flex flex-wrap items-center justify-center gap-2 text-xs text-obsidian/65 dark:text-white/65 mt-1.5">
          <span>Order <strong class="font-mono select-all text-obsidian dark:text-white">${escapeHtml(order.order_number)}</strong></span>
          <button type="button" data-action="copy-order-ref" data-order-number="${escapeHtml(order.order_number)}" class="px-2 py-0.5 rounded-full bg-black/5 dark:bg-white/10 font-mono text-[10px] font-semibold hover:text-vermilion transition-colors">Copy</button>
          <span>&bull; Payment: <strong class="uppercase font-mono">${escapeHtml(order.payment_method)}</strong></span>
        </div>
        ${
          addr?.address
            ? `<p class="text-[11px] text-obsidian/60 dark:text-white/60 mt-1">Shipping to ${escapeHtml(addr.address)}, ${escapeHtml(addr.city || '')}${addr.state ? `, ${escapeHtml(addr.state)}` : ''}, ${escapeHtml(addr.country || '')}</p>`
            : ''
        }
        ${
          order.demo_mode || order.payment_handoff_mode === 'demo' || isDemoModeActive()
            ? `<p class="mt-2 px-3 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/30 font-mono text-[11px] font-bold text-amber-900 dark:text-amber-200">DEMO — no payment taken</p>`
            : ''
        }
        ${
          order.payment_handoff_notice
            ? order.payment_handoff_mode === 'error'
              ? `<p role="alert" class="mt-2 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-[11px] font-semibold text-red-700 dark:text-red-300">${escapeHtml(order.payment_handoff_notice)} Your order was saved as pending — save your order reference above and contact ${escapeHtml(SUPPORT_EMAIL)} to complete payment.</p>`
              : `<p class="mt-2 px-3 py-1.5 rounded-xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-[11px] text-obsidian/70 dark:text-white/70">${escapeHtml(order.payment_handoff_notice)}</p>`
            : ''
        }
      </div>

      <div class="text-left p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-2 text-xs">
        <div class="flex items-center justify-between">
          <p class="font-bold uppercase font-mono text-[10px] opacity-60">Itemized Summary</p>
          <button type="button" data-action="print-order" class="text-[11px] font-mono font-semibold text-vermilion hover:underline">Print Receipt</button>
        </div>
        ${items
          .map(
            (i) => `
          <div class="flex justify-between gap-3">
            <span class="truncate">${safeNumber(i.qty, 1)}× ${escapeHtml(i.title)} <span class="opacity-65">(${escapeHtml(i.variant || 'Standard')})</span></span>
            <span class="font-mono font-semibold shrink-0">${escapeHtml(formatMoney(i.line_total_usd, orderCurrency, orderRate))}</span>
          </div>
        `
          )
          .join('')}
        ${
          safeNumber(order.discount_usd, 0) > 0
            ? `<div class="flex justify-between text-emerald-600 dark:text-emerald-400 pt-1"><span>Promo (${escapeHtml(order.promo_code)})</span><span class="font-mono">-${escapeHtml(formatMoney(order.discount_usd, orderCurrency, orderRate))}</span></div>`
            : ''
        }
        <div class="flex justify-between opacity-70">
          <span>Shipping</span>
          <span class="font-mono">${safeNumber(order.shipping_usd, 0) === 0 ? 'FREE' : escapeHtml(formatMoney(order.shipping_usd, orderCurrency, orderRate))}</span>
        </div>
        <div class="flex justify-between font-bold text-sm pt-2 border-t border-black/10 dark:border-white/10">
          <span>Order Total</span>
          <span class="font-mono">${escapeHtml(formatOrderDisplayTotal(order))}</span>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          data-action="track-placed-order"
          data-order-number="${escapeHtml(order.order_number)}"
          data-email="${escapeHtml(order.customer_email || '')}"
          class="w-full py-3 rounded-full border border-black/15 dark:border-white/15 text-xs font-semibold hover:border-obsidian dark:hover:border-white transition-colors"
        >Track Order Status</button>
        <button
          type="button"
          data-action="close-checkout"
          class="w-full py-3 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold hover:opacity-90"
        >Continue Shopping</button>
      </div>
    </div>
  `;
  if (stepChanged) {
    requestAnimationFrame(() => {
      document.getElementById('checkout-heading')?.focus({ preventScroll: true });
    });
  }
}

// ===========================================================================
// Guest Order Lookup Modal ([A7])
// ===========================================================================
function renderLookupHelpers() {
  const demoHint = document.getElementById('lookup-demo-hint');
  if (demoHint) {
    demoHint.classList.toggle('hidden', isWooCommerceSelected() || isSupabaseConfigured);
  }

  const recentEl = document.getElementById('lookup-recent-orders');
  if (!recentEl) return;

  if (!Array.isArray(state.recentOrders) || state.recentOrders.length === 0) {
    recentEl.innerHTML = '';
    recentEl.classList.add('hidden');
    return;
  }

  recentEl.classList.remove('hidden');
  recentEl.innerHTML = `
    <p class="text-[10px] font-mono uppercase tracking-wider text-obsidian/60 dark:text-white/60 font-bold">Recent Orders This Session</p>
    <div class="flex flex-wrap gap-1.5">
      ${state.recentOrders
        .map(
          (o) => `
        <button
          type="button"
          data-action="fill-lookup-order"
          data-order-number="${escapeHtml(o.order_number)}"
          data-email="${escapeHtml(o.customer_email)}"
          class="px-2.5 py-1 rounded-full bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/15 text-[11px] font-mono hover:border-vermilion hover:text-vermilion transition-colors"
        >${escapeHtml(o.order_number)}</button>
      `
        )
        .join('')}
    </div>
  `;
}

async function openOrderLookup(prefillOrderNumber = '', prefillEmail = '') {
  const numInput = document.getElementById('lookup-order-number');
  const emailInput = document.getElementById('lookup-email');
  const resultEl = document.getElementById('order-lookup-result');

  if (numInput && prefillOrderNumber) numInput.value = prefillOrderNumber;
  if (emailInput) {
    if (prefillEmail) {
      emailInput.value = prefillEmail;
    } else if (!emailInput.value && customerAccountState.user?.email) {
      emailInput.value = customerAccountState.user.email;
    }
  }

  renderLookupHelpers();

  const shouldAutoLookup = Boolean(resultEl && prefillOrderNumber && prefillEmail);
  if (resultEl) {
    resultEl.innerHTML = shouldAutoLookup
      ? '<div class="text-xs opacity-60">Looking up order…</div>'
      : '';
  }

  openOverlay('order-lookup');

  if (shouldAutoLookup) {
    await renderOrderLookupResult(prefillOrderNumber, prefillEmail);
  }
}

function renderOrderTimeline(status) {
  if (status === 'cancelled' || status === 'refunded') {
    const label = status === 'cancelled' ? 'Order Cancelled' : 'Order Refunded';
    return `
      <div class="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-[11px] font-semibold text-red-700 dark:text-red-300">
        ${label} — Contact ${escapeHtml(SUPPORT_EMAIL)} if you need assistance.
      </div>
    `;
  }

  const activeIdx = Math.max(0, ORDER_TIMELINE_STEPS.findIndex((s) => s.id === status));
  return `
    <div class="grid grid-cols-4 gap-1.5 pt-1" aria-label="Order fulfillment progress">
      ${ORDER_TIMELINE_STEPS.map((step, i) => {
        const done = i <= activeIdx;
        return `
          <div class="space-y-1">
            <div class="h-1.5 rounded-full ${done ? 'bg-vermilion' : 'bg-black/10 dark:bg-white/10'}"></div>
            <p class="text-[10px] font-mono truncate ${done ? 'font-bold text-obsidian dark:text-white' : 'text-obsidian/60 dark:text-white/60'}">${escapeHtml(step.label)}</p>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function buildOrderLookupTrackingHtml(order) {
  const status = String(order?.status || 'pending').trim().toLowerCase();
  const carrier = String(order?.tracking_carrier || '').trim();
  const trackingNumber = String(order?.tracking_number || '').trim();

  const renderTrackingValueRow = () => `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0 space-y-0.5">
        ${
          carrier
            ? `<p class="text-[11px] text-obsidian/70 dark:text-white/70">Carrier: <strong class="text-obsidian dark:text-white">${escapeHtml(carrier)}</strong></p>`
            : ''
        }
        <p class="font-mono text-xs font-bold text-obsidian dark:text-white select-all break-all">${escapeHtml(trackingNumber)}</p>
      </div>
      <button
        type="button"
        data-v2-action="copy-tracking"
        data-tracking="${escapeHtml(trackingNumber)}"
        class="px-3 py-1 rounded-full bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/15 font-mono text-[11px] font-semibold hover:border-vermilion hover:text-vermilion transition-colors shrink-0"
      >Copy</button>
    </div>
  `;

  let bodyHtml = '';
  if (status === 'shipped' || status === 'delivered') {
    if (trackingNumber) {
      bodyHtml = renderTrackingValueRow();
    } else {
      bodyHtml = `
        ${
          carrier
            ? `<p class="text-[11px] text-obsidian/70 dark:text-white/70 mb-1">Carrier: <strong class="text-obsidian dark:text-white">${escapeHtml(carrier)}</strong></p>`
            : ''
        }
        <p class="text-[11px] text-obsidian/65 dark:text-white/65">Tracking number will appear once the carrier scans the package.</p>
      `;
    }
  } else if (status === 'pending' || status === 'paid') {
    bodyHtml = `<p class="text-[11px] text-obsidian/65 dark:text-white/65">Tracking not yet available</p>`;
  } else if (trackingNumber) {
    bodyHtml = renderTrackingValueRow();
  } else {
    bodyHtml = `<p class="text-[11px] text-obsidian/65 dark:text-white/65">Tracking not available for this order.</p>`;
  }

  return `
    <div id="order-lookup-tracking" class="p-3 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 space-y-1.5">
      <p class="font-mono text-[10px] uppercase tracking-wider text-obsidian/60 dark:text-white/60 font-bold">Tracking</p>
      ${bodyHtml}
    </div>
  `;
}

async function renderOrderLookupResult(orderNumber, email) {
  const resultEl = document.getElementById('order-lookup-result');
  if (!resultEl) return;

  const order = await lookupOrder(orderNumber, email);
  if (!order) {
    const errText =
      state.lastLookupError ||
      'No matching order found. Verify both your exact Order Reference and Email Address.';
    resultEl.innerHTML = `
      <div role="alert" class="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-xs text-red-700 dark:text-red-300 font-medium">
        ${escapeHtml(errText)}
      </div>
    `;
    return;
  }

  lastRenderedOrderForPrint = order;
  const orderCurrency = 'INR';
  const orderRate = Number(order.exchange_rate_snapshot) || state.siteConfig.usd_to_inr;
  const statusMeta = ORDER_STATUS_META[order.status] || ORDER_STATUS_META.pending;
  const dateLabel = formatOrderDate(order.created_at, orderCurrency);
  const items = Array.isArray(order.items_json) ? order.items_json : [];

  resultEl.innerHTML = `
    <div class="p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10 space-y-3 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-mono font-bold text-sm">${escapeHtml(order.order_number)}</p>
          <p class="text-[11px] text-obsidian/60 dark:text-white/60">Placed ${escapeHtml(dateLabel)} &bull; Method: <span class="uppercase font-mono">${escapeHtml(order.payment_method)}</span></p>
        </div>
        <span class="px-2.5 py-1 rounded-full font-mono text-[11px] font-bold uppercase ${statusMeta.badgeClass}">${escapeHtml(statusMeta.label)}</span>
      </div>

      ${renderOrderTimeline(order.status)}

      ${buildOrderLookupTrackingHtml(order)}

      <div class="pt-2 border-t border-black/8 dark:border-white/10 space-y-1.5">
        ${items
          .map(
            (i) => `
          <div class="flex justify-between gap-2">
            <span class="truncate">${safeNumber(i.qty, 1)}× ${escapeHtml(i.title)} ${i.variant ? `<span class="opacity-65">(${escapeHtml(i.variant)})</span>` : ''}</span>
            <span class="font-mono font-semibold shrink-0">${escapeHtml(formatMoney(i.line_total_usd, orderCurrency, orderRate))}</span>
          </div>
        `
          )
          .join('')}
      </div>

      <div class="pt-2 border-t border-black/8 dark:border-white/10 space-y-1 text-[11px]">
        <div class="flex justify-between opacity-70">
          <span>Subtotal</span>
          <span class="font-mono">${escapeHtml(formatMoney(order.subtotal_usd, orderCurrency, orderRate))}</span>
        </div>
        ${
          safeNumber(order.discount_usd, 0) > 0
            ? `<div class="flex justify-between text-emerald-600 dark:text-emerald-400">
                <span>Promo (${escapeHtml(order.promo_code || '')})</span>
                <span class="font-mono">-${escapeHtml(formatMoney(order.discount_usd, orderCurrency, orderRate))}</span>
              </div>`
            : ''
        }
        <div class="flex justify-between opacity-70">
          <span>Shipping</span>
          <span class="font-mono">${safeNumber(order.shipping_usd, 0) === 0 ? 'FREE' : escapeHtml(formatMoney(order.shipping_usd, orderCurrency, orderRate))}</span>
        </div>
      </div>

      <div class="pt-2 border-t border-black/10 dark:border-white/10 flex items-center justify-between font-bold text-sm">
        <span>Total</span>
        <div class="flex items-center gap-3">
          <button type="button" data-action="print-order" class="text-[11px] font-mono font-semibold text-vermilion hover:underline">Print Receipt</button>
          <span class="font-mono">${escapeHtml(formatOrderDisplayTotal(order))}</span>
        </div>
      </div>
    </div>
  `;
}

// ===========================================================================
// Legal Modals ([A8])
// ===========================================================================
function formatLegalBodyHtml(body) {
  const escaped = escapeHtml(body);
  const cleanEmail = String(SUPPORT_EMAIL || '').trim();
  if (!/^[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+$/.test(cleanEmail)) {
    return escaped;
  }
  const escapedEmail = escapeHtml(cleanEmail);
  return escaped.replaceAll(
    escapedEmail,
    `<a href="mailto:${escapedEmail}" class="font-mono font-semibold text-vermilion underline underline-offset-2 hover:opacity-80">${escapedEmail}</a>`
  );
}

function openLegalModal(docKey) {
  const doc = LEGAL_DOCUMENTS[docKey];
  if (!doc) return;

  const titleEl = document.getElementById('legal-title');
  const bodyEl = document.getElementById('legal-body');
  if (!titleEl || !bodyEl) return;

  titleEl.textContent = doc.title;
  bodyEl.innerHTML = `
    ${
      doc.subtitle
        ? `<p class="font-mono text-[11px] uppercase tracking-wider text-obsidian/65 dark:text-white/65 border-b border-black/8 dark:border-white/10 pb-2">${escapeHtml(doc.subtitle)}</p>`
        : ''
    }
    ${doc.sections
      .map(
        (s) => `
      <div class="space-y-1">
        <h3 class="text-sm font-bold">${escapeHtml(s.heading)}</h3>
        <p class="text-xs text-obsidian/75 dark:text-white/75 leading-relaxed">${formatLegalBodyHtml(s.body)}</p>
      </div>
    `
      )
      .join('')}
  `;

  openOverlay('legal');
}

// ===========================================================================
// Filter Actions
// ===========================================================================
function setCategory(cat) {
  state.category = cat;
  renderCatalogCategoryPills();
  renderCatalog();
  syncUrlState();
}

function syncFilterControlsUI() {
  const desk = document.getElementById('desktop-search');
  const mob = document.getElementById('mobile-search');
  const saleToggle = document.getElementById('sale-toggle');
  const stockToggle = document.getElementById('in-stock-toggle');
  const sortSelect = document.getElementById('sort-select');
  if (desk) desk.value = state.search;
  if (mob) mob.value = state.search;
  if (saleToggle) saleToggle.checked = state.saleOnly;
  if (stockToggle) stockToggle.checked = state.inStockOnly;
  if (sortSelect) sortSelect.value = state.sort;
}

function resetAllFilters() {
  state.category = 'All';
  state.search = '';
  state.saleOnly = false;
  state.inStockOnly = false;
  state.sort = 'featured';
  refreshPriceCeiling(true);

  syncFilterControlsUI();
  renderPriceSliderUI();
  renderCatalogCategoryPills();
  renderCatalog();
  syncUrlState();
}

function handleAddToCartAction(productId, color, option, qty = 1, { openDrawer = false, silent = false } = {}) {
  const result = addToCart(productId, color, option, qty);
  if (!result.ok) {
    showToast(result.reason || 'Unable to add item', 'error');
    return result;
  }

  renderCart();
  renderCatalog();
  renderBundleSection();
  animateCartBadge();

  if (!silent) {
    if (result.clamped) {
      showToast(
        result.clampedByProductLimit
          ? `Added ${result.addedQty} (capped at ${result.maxPerProduct} units per product)`
          : `Added ${result.addedQty} (clamped to remaining stock of ${result.stock})`
      );
    } else {
      showToast(`Added ${result.product.title} to cart`);
    }
  }
  if (openDrawer) {
    openOverlay('cart');
  }
  void refreshServerCartQuote();
  return result;
}

// ===========================================================================
// Event Wiring & Initialization
// ===========================================================================
function initOverlays() {
  registerOverlay('quickview', {
    type: 'modal',
    panelEl: document.getElementById('quickview-modal'),
    closeFn: () => closeOverlay('quickview'),
  });
  registerOverlay('wishlist', {
    type: 'drawer',
    panelEl: document.getElementById('wishlist-drawer'),
    backdropEl: document.getElementById('wishlist-backdrop'),
    closeFn: () => closeOverlay('wishlist'),
  });
  registerOverlay('cart', {
    type: 'drawer',
    panelEl: document.getElementById('cart-drawer'),
    backdropEl: document.getElementById('cart-backdrop'),
    closeFn: () => closeOverlay('cart'),
  });
  registerOverlay('checkout', {
    type: 'modal',
    panelEl: document.getElementById('checkout-modal'),
    closeFn: () => closeOverlay('checkout'),
  });
  registerOverlay('order-lookup', {
    type: 'modal',
    panelEl: document.getElementById('order-lookup-modal'),
    closeFn: () => closeOverlay('order-lookup'),
  });
  registerOverlay('legal', {
    type: 'modal',
    panelEl: document.getElementById('legal-modal'),
    closeFn: () => closeOverlay('legal'),
  });
}

function bindGlobalEvents() {
  // Search with 200ms debounce ([A6])
  const debouncedSearch = debounce((value) => {
    state.search = value;
    renderCatalog();
    syncUrlState();
  }, 200);

  ['desktop-search', 'mobile-search'].forEach((id) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener('input', (e) => {
      const value = e.target.value;
      const otherId = id === 'desktop-search' ? 'mobile-search' : 'desktop-search';
      const otherEl = document.getElementById(otherId);
      if (otherEl && otherEl.value !== value) otherEl.value = value;
      debouncedSearch(value);
    });
  });

  // Static header, filter, and modal controls
  document.getElementById('brand-home-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    resetAllFilters();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('dismiss-announcement')?.addEventListener('click', () => {
    dismissAnnouncement(state.siteConfig.announcement);
    renderAnnouncementBar();
  });

  document.getElementById('theme-btn')?.addEventListener('click', () => {
    const next = toggleTheme();
    applyTheme();
    showToast(`${next === 'dark' ? 'Dark' : 'Light'} mode enabled`);
  });

  document.getElementById('wishlist-open-btn')?.addEventListener('click', () => {
    renderWishlist();
    openOverlay('wishlist');
  });

  document.getElementById('wishlist-close-btn')?.addEventListener('click', () => closeOverlay('wishlist'));
  document.getElementById('wishlist-backdrop')?.addEventListener('click', () => closeOverlay('wishlist'));

  document.getElementById('cart-open-btn')?.addEventListener('click', () => {
    renderCart();
    openOverlay('cart');
    if (state.cart.length > 0) void refreshServerCartQuote();
  });

  document.getElementById('mobile-cart-bar-btn')?.addEventListener('click', () => {
    renderCart();
    openOverlay('cart');
    if (state.cart.length > 0) void refreshServerCartQuote();
  });

  document.getElementById('cart-clear-btn')?.addEventListener('click', () => {
    if (!cartClearConfirmPending) {
      cartClearConfirmPending = true;
      renderCart();
      if (cartClearConfirmTimer) clearTimeout(cartClearConfirmTimer);
      cartClearConfirmTimer = setTimeout(() => {
        cartClearConfirmPending = false;
        renderCart();
      }, 3500);
      return;
    }
    cartClearConfirmPending = false;
    if (cartClearConfirmTimer) {
      clearTimeout(cartClearConfirmTimer);
      cartClearConfirmTimer = null;
    }
    clearCart();
    lastPromoInlineMsg = '';
    renderCart();
    renderCatalog();
    renderBundleSection();
    showToast('Cart cleared');
  });

  document.getElementById('cart-close-btn')?.addEventListener('click', () => closeOverlay('cart'));
  document.getElementById('cart-backdrop')?.addEventListener('click', () => closeOverlay('cart'));

  document.getElementById('checkout-close-btn')?.addEventListener('click', () => closeOverlay('checkout'));
  document.getElementById('lookup-close-btn')?.addEventListener('click', () => closeOverlay('order-lookup'));
  document.getElementById('legal-close-btn')?.addEventListener('click', () => closeOverlay('legal'));

  // Backdrop clicks for modals
  ['quickview-modal', 'checkout-modal', 'order-lookup-modal', 'legal-modal'].forEach((modalId) => {
    const modal = document.getElementById(modalId);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) {
        const key = modalId === 'quickview-modal'
          ? 'quickview'
          : modalId === 'checkout-modal'
            ? 'checkout'
            : modalId === 'order-lookup-modal'
              ? 'order-lookup'
              : 'legal';
        closeOverlay(key);
      }
    });
  });

  document.getElementById('hero-deals-btn')?.addEventListener('click', () => {
    state.saleOnly = true;
    const toggle = document.getElementById('sale-toggle');
    if (toggle) toggle.checked = true;
    renderCatalog();
    syncUrlState();
    document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
  });

  const openHeroArrival = () => {
    const card = document.getElementById('new-arrival-card');
    const active = getActiveProducts();
    const fallbackProd = active.find((p) => getTotalProductStock(p) > 0) || active[0];
    const pid = card?.dataset?.productId || fallbackProd?.id || '';
    if (pid) openQuickView(pid);
  };
  document.getElementById('new-arrival-card')?.addEventListener('click', openHeroArrival);
  document.getElementById('new-arrival-card')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openHeroArrival();
    }
  });

  document.getElementById('sort-select')?.addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderCatalog();
    syncUrlState();
  });

  const debouncedPriceFilter = debounce(() => {
    renderCatalog();
    syncUrlState();
  }, 60);

  document.getElementById('price-slider')?.addEventListener('input', (e) => {
    state.maxPriceUSD = safeNumber(e.target.value, state.priceCeiling.max);
    const valEl = document.getElementById('price-slider-val');
    if (valEl) {
      valEl.textContent = formatMoney(state.maxPriceUSD, state.currency, state.siteConfig.usd_to_inr);
    }
    debouncedPriceFilter();
  });

  document.getElementById('sale-toggle')?.addEventListener('change', (e) => {
    state.saleOnly = Boolean(e.target.checked);
    renderCatalog();
    syncUrlState();
  });

  document.getElementById('in-stock-toggle')?.addEventListener('change', (e) => {
    state.inStockOnly = Boolean(e.target.checked);
    renderCatalog();
    syncUrlState();
  });

  document.getElementById('reset-filters-btn')?.addEventListener('click', resetAllFilters);
  document.getElementById('empty-reset-btn')?.addEventListener('click', resetAllFilters);

  document.getElementById('clear-recent-btn')?.addEventListener('click', () => {
    state.recentlyViewed = [];
    persistState();
    renderRecentlyViewed();
    showToast('Cleared recently viewed items');
  });

  document.getElementById('retry-catalog-btn')?.addEventListener('click', async () => {
    state.catalogLoading = true;
    renderCatalog();
    const [, prodRes] = await Promise.all([
      loadSiteConfig().then(() => loadActivePromoCodes()),
      loadProducts(),
    ]);
    state.catalogLoading = false;
    renderDemoModeBanner();
    refreshPriceCeiling(false);
    renderNewArrivalCard();
    renderCategoryBento();
    renderCatalogCategoryPills();
    renderPriceSliderUI();
    renderCatalog();
    renderBundleSection();
    renderRecentlyViewed();
    renderCart();
    renderWishlist();
    storefrontV2?.refreshCompare?.();
    if (prodRes.ok) {
      if (state.promo && isRemoteBackendLive()) {
        const promoError = await syncStoredPromoWithServer();
        if (promoError) {
          lastPromoInlineMsg = promoError;
          renderCart();
          showToast(promoError, 'error');
        }
      }
      if (state.cart.length > 0) {
        await refreshServerCartQuote();
      }
      showToast('Live catalog synced');
    } else {
      showToast('Offline — showing cached catalog', 'error');
    }
  });

  document.getElementById('bundle-add-btn')?.addEventListener('click', () => {
    const bundle = getBundleProduct();
    if (!bundle) return;
    const sel = getBundleSelectionState(bundle);
    handleAddToCartAction(bundle.id, sel.activeColor.name, sel.activeOption, 1, { openDrawer: true });
  });

  document.getElementById('bundle-quickview-btn')?.addEventListener('click', () => {
    const bundle = getBundleProduct();
    if (bundle) openQuickView(bundle.id);
  });

  document.getElementById('fill-demo-lookup-btn')?.addEventListener('click', () => {
    const numInput = document.getElementById('lookup-order-number');
    const emailInput = document.getElementById('lookup-email');
    if (numInput) numInput.value = 'KOVA-20261213-1042';
    if (emailInput) emailInput.value = 'demo@kova.store';
    renderOrderLookupResult('KOVA-20261213-1042', 'demo@kova.store');
  });

  // Persist checkout shipping draft & PDP review draft live while typing
  document.addEventListener('input', (e) => {
    if (e.target?.id === 'pdp-review-comment') {
      pdpReviewsState.draftComment = e.target.value;
      const revErr = document.getElementById('pdp-review-error');
      if (revErr) revErr.classList.add('hidden');
      return;
    }
    if (e.target?.id === 'pdp-review-display-name') {
      pdpReviewsState.customDisplayName = e.target.value;
      const revErr = document.getElementById('pdp-review-error');
      if (revErr) revErr.classList.add('hidden');
      return;
    }
    if (e.target?.id === 'chk-cod-phone') {
      state.checkout.form.phone = e.target.value;
      saveCheckoutDraft();
      const step2Err = document.getElementById('chk-step2-err');
      if (step2Err) step2Err.classList.add('hidden');
      return;
    }
    if (!e.target?.closest?.('#checkout-shipping-form')) return;
    const idMap = {
      'chk-name': 'name',
      'chk-email': 'email',
      'chk-phone': 'phone',
      'chk-address': 'address',
      'chk-city': 'city',
      'chk-postal': 'postal',
      'chk-country': 'country',
    };
    const field = idMap[e.target.id];
    if (!field) return;
    state.checkout.form[field] = e.target.value;
    saveCheckoutDraft();
    e.target.removeAttribute('aria-invalid');
    const errEl = document.getElementById(`chk-err-${field}`);
    if (errEl) errEl.classList.add('hidden');
  });

  document.addEventListener('change', (e) => {
    if (e.target?.name !== 'pdp-review-name-mode') return;
    const nextMode = e.target.value;
    pdpReviewsState.nameMode =
      nextMode === 'custom' || nextMode === 'anonymous' ? nextMode : 'profile';
    const section = document.getElementById('pdp-reviews-section');
    if (section) {
      section.querySelectorAll('[data-pdp-name-option]').forEach((pill) => {
        const selected = pill.dataset.pdpNameOption === pdpReviewsState.nameMode;
        pill.className = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors ${
          selected
            ? 'border-vermilion bg-vermilion/10 text-vermilion'
            : 'border-black/10 dark:border-white/15 bg-white dark:bg-darkcard text-obsidian/80 dark:text-white/80 hover:border-vermilion/60'
        }`;
      });
    }
    const wrap = document.getElementById('pdp-review-display-name-wrap');
    const nameInput = document.getElementById('pdp-review-display-name');
    const isCustom = pdpReviewsState.nameMode === 'custom';
    if (wrap) wrap.classList.toggle('hidden', !isCustom);
    if (nameInput) {
      nameInput.disabled = !isCustom;
      if (isCustom) nameInput.focus();
    }
    const revErr = document.getElementById('pdp-review-error');
    if (revErr) revErr.classList.add('hidden');
  });

  // Newsletter with email normalization, validation, honeypot check & Supabase persistence
  document.getElementById('newsletter-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const hpInput = document.getElementById('newsletter-hp');
    const emailInput = document.getElementById('newsletter-email');
    const errEl = document.getElementById('newsletter-error');

    if (hpInput && hpInput.value.trim() !== '') {
      // Bot caught by honeypot: silently ignore
      e.target.reset();
      return;
    }

    const email = normalizeEmail(emailInput?.value || '');
    if (!isValidEmail(email)) {
      if (errEl) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.classList.remove('hidden');
      }
      emailInput?.focus();
      return;
    }

    if (errEl) errEl.classList.add('hidden');

    const submitBtn = e.target.querySelector('button[type="submit"]');
    const originalLabel = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Subscribing…';
    }

    let res;
    try {
      res = await subscribeNewsletter(email);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalLabel;
      }
    }

    if (!res.ok) {
      if (errEl) {
        errEl.textContent = res.reason || 'Could not subscribe right now. Please try again.';
        errEl.classList.remove('hidden');
      }
      return;
    }

    if (emailInput) emailInput.value = '';
    showToast(
      res.alreadySubscribed
        ? "You're already subscribed."
        : 'Subscribed to KOVA Dispatch!'
    );
  });

  // Order Lookup form submit
  document.getElementById('order-lookup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const orderNum = document.getElementById('lookup-order-number')?.value || '';
    const email = document.getElementById('lookup-email')?.value || '';
    const resultEl = document.getElementById('order-lookup-result');
    if (resultEl) {
      resultEl.innerHTML = '<div class="text-xs opacity-60">Looking up order…</div>';
    }
    await renderOrderLookupResult(orderNum, email);
  });

  // Delegated click handler across document for dynamic UI elements (XSS-safe, zero inline onclick)
  document.addEventListener('click', async (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;

    if (action === 'copy-announce-promo') {
      const code = String(actionEl.dataset.code || '').trim().toUpperCase();
      if (code) {
        const copied = await copyTextToClipboard(code);
        showToast(
          copied ? `Promo code ${code} copied!` : `Could not copy promo code ${code}`,
          copied ? 'default' : 'error'
        );
      }
      return;
    }

    if (action === 'nav-filter') {
      const cat = actionEl.dataset.cat || 'All';
      setCategory(cat);
      document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (action === 'set-category') {
      setCategory(actionEl.dataset.cat || 'All');
      return;
    }
    if (action === 'clear-filter') {
      const filterKey = actionEl.dataset.filter;
      if (filterKey === 'category') state.category = 'All';
      else if (filterKey === 'search') state.search = '';
      else if (filterKey === 'price') state.maxPriceUSD = state.priceCeiling.max;
      else if (filterKey === 'sale') state.saleOnly = false;
      else if (filterKey === 'stock') state.inStockOnly = false;
      else if (filterKey === 'sort') state.sort = 'featured';
      syncFilterControlsUI();
      renderPriceSliderUI();
      renderCatalogCategoryPills();
      renderCatalog();
      syncUrlState();
      return;
    }
    if (action === 'clear-all-filters') {
      resetAllFilters();
      return;
    }
    if (action === 'open-pdp') {
      openQuickView(actionEl.dataset.productId);
      return;
    }
    if (action === 'open-pdp-from-wishlist') {
      closeOverlay('wishlist');
      openQuickView(actionEl.dataset.productId);
      return;
    }
    if (action === 'close-pdp') {
      closeOverlay('quickview');
      return;
    }
    if (action === 'copy-sku') {
      const sku = actionEl.dataset.sku || '';
      const copied = await copyTextToClipboard(sku);
      showToast(copied ? `Copied SKU: ${sku}` : 'Could not copy SKU', copied ? 'default' : 'error');
      return;
    }
    if (action === 'copy-pdp-link') {
      const slug = actionEl.dataset.slug || '';
      let shareUrl = slug;
      if (canMutateUrl()) {
        const url = new URL(window.location.href);
        url.searchParams.set('product', slug);
        shareUrl = url.toString();
      }
      const copied = await copyTextToClipboard(shareUrl);
      showToast(copied ? 'Product link copied' : 'Could not copy product link', copied ? 'default' : 'error');
      return;
    }
    if (action === 'select-color') {
      const pid = actionEl.dataset.productId;
      const idx = Number(actionEl.dataset.colorIdx || 0);
      state.activeColors[pid] = idx;
      updateCardColorSelection(pid, idx);
      return;
    }
    if (action === 'toggle-wishlist') {
      const pid = actionEl.dataset.productId;
      const res = toggleWishlist(pid);
      showToast(res.added ? 'Saved to Wishlist' : 'Removed from Wishlist');
      renderCatalog();
      renderWishlist();
      if (pdpState.productId === pid && overlayRegistry.get('quickview')?.isOpen) {
        renderQuickView();
      }
      return;
    }
    if (action === 'wishlist-add-all') {
      const res = addAllWishlistToCart();
      renderCart();
      renderCatalog();
      renderBundleSection();
      renderWishlist();
      if (res.addedCount > 0) {
        animateCartBadge();
        showToast(
          res.skippedCount > 0
            ? `Moved ${res.addedCount} item(s) to cart (${res.skippedCount} unavailable)`
            : `Moved ${res.addedCount} item(s) to cart`
        );
      } else {
        showToast('No available wishlist items to move', 'error');
      }
      return;
    }
    if (action === 'move-wishlist-to-cart') {
      const pid = actionEl.dataset.productId;
      const prod = getProductById(pid);
      if (!prod) return;
      const defVar = getDefaultVariantForProduct(prod);
      const { colors, options } = getProductPaletteAndOptions(prod);
      const res = handleAddToCartAction(
        pid,
        defVar?.color || colors[0]?.name || 'Standard',
        defVar?.option || options[0] || 'Standard',
        1
      );
      if (res.ok) {
        toggleWishlist(pid);
        renderCatalog();
        renderWishlist();
      }
      return;
    }
    if (action === 'add-to-cart') {
      handleAddToCartAction(
        actionEl.dataset.productId,
        actionEl.dataset.color,
        actionEl.dataset.option,
        1
      );
      return;
    }
    if (action === 'pdp-color') {
      pdpState.colorIdx = Number(actionEl.dataset.colorIdx || 0);
      pdpState.stockWarning = '';
      renderQuickView();
      return;
    }
    if (action === 'pdp-option') {
      pdpState.optionIdx = Number(actionEl.dataset.optionIdx || 0);
      pdpState.stockWarning = '';
      renderQuickView();
      return;
    }
    if (action === 'pdp-review-star') {
      const nextRating = Math.min(5, Math.max(1, Math.round(safeNumber(actionEl.dataset.rating, 5))));
      pdpReviewsState.selectedRating = nextRating;
      const section = document.getElementById('pdp-reviews-section');
      if (section) {
        section.querySelectorAll('[data-action="pdp-review-star"]').forEach((btn) => {
          const val = Number(btn.dataset.rating || 0);
          const filled = val <= nextRating;
          btn.setAttribute('aria-pressed', val === nextRating ? 'true' : 'false');
          btn.classList.toggle('text-vermilion', filled);
          btn.classList.toggle('text-obsidian/25', !filled);
          btn.classList.toggle('dark:text-white/25', !filled);
        });
        const label = document.getElementById('pdp-review-star-label');
        if (label) label.textContent = `${nextRating}/5`;
      }
      return;
    }
    if (action === 'pdp-review-edit') {
      const reviewId = actionEl.dataset.reviewId;
      const targetRev = pdpReviewsState.reviews.find(
        (r) => String(r.id) === String(reviewId) && r.user_id === customerAccountState.user?.id
      );
      if (!targetRev) return;
      pdpReviewsState.editingReviewId = targetRev.id;
      pdpReviewsState.confirmDeleteReviewId = null;
      pdpReviewsState.selectedRating = Math.min(5, Math.max(1, Math.round(safeNumber(targetRev.rating, 5))));
      pdpReviewsState.draftComment = String(targetRev.comment || '');
      pdpReviewsState.nameMode = targetRev.anonymous
        ? 'anonymous'
        : targetRev.display_name
          ? 'custom'
          : 'profile';
      pdpReviewsState.customDisplayName = targetRev.display_name ? String(targetRev.display_name) : '';
      renderPdpReviewsSection();
      document.getElementById('pdp-review-comment')?.focus();
      return;
    }
    if (action === 'pdp-review-edit-cancel') {
      pdpReviewsState.editingReviewId = null;
      pdpReviewsState.selectedRating = 5;
      pdpReviewsState.draftComment = '';
      pdpReviewsState.nameMode = 'profile';
      pdpReviewsState.customDisplayName = '';
      renderPdpReviewsSection();
      return;
    }
    if (action === 'pdp-review-delete') {
      const reviewId = actionEl.dataset.reviewId;
      if (!reviewId) return;
      if (pdpReviewsState.confirmDeleteReviewId !== reviewId) {
        pdpReviewsState.confirmDeleteReviewId = reviewId;
        renderPdpReviewsSection();
      } else {
        await handlePdpReviewDelete(reviewId);
      }
      return;
    }
    if (action === 'pdp-review-delete-cancel') {
      pdpReviewsState.confirmDeleteReviewId = null;
      renderPdpReviewsSection();
      return;
    }
    if (action === 'pdp-qty-dec') {
      pdpState.qty = Math.max(1, pdpState.qty - 1);
      pdpState.stockWarning = '';
      renderQuickView();
      return;
    }
    if (action === 'pdp-qty-inc') {
      const p = getProductById(pdpState.productId);
      if (!p) return;
      const { colors, options } = getProductPaletteAndOptions(p);
      const activeColor = colors[Math.min(colors.length - 1, Math.max(0, pdpState.colorIdx))]?.name;
      const activeOption = options[Math.min(options.length - 1, Math.max(0, pdpState.optionIdx))];
      const remaining = getRemainingVariantStock(p.id, activeColor, activeOption);
      if (pdpState.qty >= remaining) {
        pdpState.stockWarning = `Maximum available stock (${remaining} remaining) reached.`;
      } else {
        pdpState.qty += 1;
        pdpState.stockWarning = '';
      }
      renderQuickView();
      return;
    }
    if (action === 'pdp-add') {
      const p = getProductById(pdpState.productId);
      if (!p) return;
      const { colors, options } = getProductPaletteAndOptions(p);
      const color = colors[Math.min(colors.length - 1, Math.max(0, pdpState.colorIdx))]?.name || 'Standard';
      const option = options[Math.min(options.length - 1, Math.max(0, pdpState.optionIdx))] || 'Standard';
      const res = handleAddToCartAction(p.id, color, option, pdpState.qty);
      if (res.ok) {
        closeOverlay('quickview');
      } else {
        pdpState.stockWarning = res.reason || '';
        renderQuickView();
      }
      return;
    }
    if (action === 'pdp-wishlist') {
      const pid = pdpState.productId;
      const res = toggleWishlist(pid);
      showToast(res.added ? 'Saved to Wishlist' : 'Removed from Wishlist');
      renderCatalog();
      renderWishlist();
      renderQuickView();
      return;
    }
    if (action === 'pdp-buy-now') {
      const p = getProductById(pdpState.productId);
      if (!p) return;
      const { colors, options } = getProductPaletteAndOptions(p);
      const color = colors[Math.min(colors.length - 1, Math.max(0, pdpState.colorIdx))]?.name || 'Standard';
      const option = options[Math.min(options.length - 1, Math.max(0, pdpState.optionIdx))] || 'Standard';
      const res = handleAddToCartAction(p.id, color, option, pdpState.qty, { silent: true });
      if (res.ok) {
        closeOverlay('quickview');
        openCheckout();
      } else {
        pdpState.stockWarning = res.reason || '';
        renderQuickView();
      }
      return;
    }
    if (action === 'bundle-color') {
      bundleUiState.colorIdx = Number(actionEl.dataset.colorIdx || 0);
      renderBundleSection();
      return;
    }
    if (action === 'bundle-option') {
      bundleUiState.optionIdx = Number(actionEl.dataset.optionIdx || 0);
      renderBundleSection();
      return;
    }
    if (action === 'dismiss-cart-warnings') {
      clearCartWarnings();
      lastPromoInlineMsg = '';
      renderCart();
      return;
    }
    if (action === 'close-cart') {
      closeOverlay('cart');
      return;
    }
    if (action === 'cart-qty-dec' || action === 'cart-qty-inc') {
      const delta = action === 'cart-qty-inc' ? 1 : -1;
      const res = updateCartQty(actionEl.dataset.cartKey, delta);
      if (!res.ok && res.reason) {
        showToast(res.reason, 'error');
      } else if (res.promoClearedReason) {
        lastPromoInlineMsg = res.promoClearedReason;
        showToast(res.promoClearedReason, 'error');
      } else {
        lastPromoInlineMsg = '';
      }
      renderCart();
      renderCatalog();
      renderBundleSection();
      if (state.cart.length > 0) void refreshServerCartQuote();
      return;
    }
    if (action === 'remove-cart-item') {
      const res = removeCartItem(actionEl.dataset.cartKey);
      if (res.promoClearedReason) {
        lastPromoInlineMsg = res.promoClearedReason;
        showToast(res.promoClearedReason, 'error');
      } else {
        lastPromoInlineMsg = '';
      }
      renderCart();
      renderCatalog();
      renderBundleSection();
      if (state.cart.length > 0) void refreshServerCartQuote();
      return;
    }
    if (action === 'save-for-later') {
      const res = moveCartItemToWishlist(actionEl.dataset.cartKey);
      if (res.ok) {
        showToast(
          res.product ? `Saved ${res.product.title} to Wishlist` : 'Saved for later'
        );
        if (res.promoClearedReason) {
          lastPromoInlineMsg = res.promoClearedReason;
          showToast(res.promoClearedReason, 'error');
        }
        renderCart();
        renderWishlist();
        renderCatalog();
        renderBundleSection();
        if (state.cart.length > 0) void refreshServerCartQuote();
      }
      return;
    }
    if (action === 'quick-promo') {
      const code = actionEl.dataset.code || '';
      const res = await applyPromoCode(code);
      if (!res.ok) {
        lastPromoInlineMsg = res.reason;
        renderCart();
        showToast(res.reason, 'error');
        return;
      }
      lastPromoInlineMsg = '';
      renderCart();
      if (state.cart.length > 0) void refreshServerCartQuote();
      showToast(`${res.promo.code} applied — ${res.promo.discount_percent}% off!`);
      return;
    }
    if (action === 'remove-promo') {
      removePromoCode();
      lastPromoInlineMsg = '';
      renderCart();
      if (state.cart.length > 0) void refreshServerCartQuote();
      showToast('Promo code removed');
      return;
    }
    if (action === 'proceed-to-checkout') {
      closeOverlay('cart');
      openCheckout();
      return;
    }
    if (action === 'clear-checkout-draft') {
      clearCheckoutDraft();
      renderCheckout();
      showToast('Cleared saved shipping details');
      return;
    }
    if (action === 'prefill-from-profile') {
      if (customerAccountState.user) {
        prefillCheckoutFromProfile({ force: true });
        renderCheckout({ focusHeading: false });
        showToast('Filled shipping details from your saved profile');
      }
      return;
    }
    if (action === 'checkout-back-step1') {
      resetCheckoutCaptchaWidget();
      state.checkout.step = 1;
      renderCheckout();
      return;
    }
    if (action === 'select-payment-method') {
      state.checkout.paymentMethod = normalizePaymentMethod(
        actionEl.dataset.method,
        state.currency,
        state.checkout.form.country,
        { onlineEnabled: isOnlineCheckoutEnabledForStore() }
      );
      renderCheckout();
      return;
    }
    if (action === 'switch-checkout-inr-cod') {
      setCurrency('INR');
      state.checkout.paymentMethod = normalizePaymentMethod(
        'cod',
        'INR',
        state.checkout.form.country,
        { onlineEnabled: isOnlineCheckoutEnabledForStore() }
      );
      syncCurrencyUI();
      showToast('Switched to INR (₹) for Cash on Delivery');
      return;
    }
    if (action === 'copy-order-ref') {
      const orderNum = actionEl.dataset.orderNumber || '';
      const copied = await copyTextToClipboard(orderNum);
      showToast(
        copied ? `Copied order reference ${orderNum}` : 'Could not copy order reference',
        copied ? 'default' : 'error'
      );
      return;
    }
    if (action === 'print-order') {
      if (lastRenderedOrderForPrint) {
        printOrderReceipt(lastRenderedOrderForPrint);
      }
      return;
    }
    if (action === 'close-checkout') {
      closeOverlay('checkout');
      return;
    }
    if (action === 'open-order-lookup') {
      openOrderLookup();
      return;
    }
    if (action === 'fill-lookup-order') {
      const orderNum = actionEl.dataset.orderNumber || '';
      const email = actionEl.dataset.email || '';
      const numInput = document.getElementById('lookup-order-number');
      const emailInput = document.getElementById('lookup-email');
      if (numInput) numInput.value = orderNum;
      if (emailInput) emailInput.value = email;
      await renderOrderLookupResult(orderNum, email);
      return;
    }
    if (action === 'track-placed-order') {
      const orderNum = actionEl.dataset.orderNumber || '';
      const email = actionEl.dataset.email || '';
      closeOverlay('checkout');
      openOrderLookup(orderNum, email);
      return;
    }
    if (action === 'open-legal') {
      openLegalModal(actionEl.dataset.legal);
    }
  });

  // Delegated keyboard activation on [role="button"][data-action] cards
  document.addEventListener('keydown', (e) => {
    if (
      (e.key === 'Enter' || e.key === ' ') &&
      e.target instanceof Element &&
      e.target.getAttribute('role') === 'button' &&
      e.target.dataset.action
    ) {
      e.preventDefault();
      e.target.click();
    }

    // [A6] '/' or Cmd/Ctrl+K focuses search ONLY when not typing inside form fields or overlays
    const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
    if (e.key === '/' || isCmdK) {
      const active = document.activeElement;
      const isInputFocused =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable);
      if ((!isInputFocused || isCmdK) && openOverlayStack.length === 0) {
        e.preventDefault();
        const desktop = document.getElementById('desktop-search');
        const mobile = document.getElementById('mobile-search');
        if (desktop && desktop.offsetParent !== null) {
          desktop.focus();
        } else if (mobile) {
          mobile.focus();
        }
      }
    }

    if (e.key === 'Escape' && openOverlayStack.length > 0) {
      e.preventDefault();
      closeTopOverlay();
    }
  });

  // Delegated dynamic form submissions inside cart, PDP reviews & checkout
  document.addEventListener('submit', async (e) => {
    if (e.target.id === 'pdp-review-form') {
      e.preventDefault();
      await handlePdpReviewSubmit();
      return;
    }
    if (e.target.id === 'cart-promo-form') {
      e.preventDefault();
      const input = document.getElementById('cart-promo-input');
      const submitBtn = e.target.querySelector('button[type="submit"]');
      const originalLabel = submitBtn ? submitBtn.textContent : '';

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Checking…';
      }

      let res;
      try {
        res = await applyPromoCode(input?.value || '');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalLabel;
        }
      }

      if (!res.ok) {
        lastPromoInlineMsg = res.reason;
        renderCart();
        showToast(res.reason, 'error');
        return;
      }
      lastPromoInlineMsg = '';
      renderCart();
      if (state.cart.length > 0) void refreshServerCartQuote();
      if (res.replacedCode) {
        showToast(`Replaced ${res.replacedCode} with ${res.promo.code} (${res.promo.discount_percent}% off)`);
      } else {
        showToast(`${res.promo.code} applied — ${res.promo.discount_percent}% off!`);
      }
      return;
    }

    if (e.target.id === 'checkout-shipping-form') {
      e.preventDefault();
      const name = (document.getElementById('chk-name')?.value || '').trim();
      const email = normalizeEmail(document.getElementById('chk-email')?.value || '');
      const phone = (document.getElementById('chk-phone')?.value || '').trim();
      const address = (document.getElementById('chk-address')?.value || '').trim();
      const city = (document.getElementById('chk-city')?.value || '').trim();
      const stateName = (document.getElementById('chk-state')?.value || '').trim();
      const postal = (document.getElementById('chk-postal')?.value || '').trim();
      const country = (document.getElementById('chk-country')?.value || '').trim();
      const errEl = document.getElementById('chk-step1-err');

      const setFieldError = (field, msg) => {
        const el = document.getElementById(`chk-err-${field}`);
        const inputEl = document.getElementById(`chk-${field}`);
        if (inputEl) {
          if (msg) {
            inputEl.setAttribute('aria-invalid', 'true');
            inputEl.setAttribute('aria-describedby', `chk-err-${field}`);
          } else {
            inputEl.removeAttribute('aria-invalid');
            inputEl.removeAttribute('aria-describedby');
          }
        }
        if (!el) return;
        if (msg) {
          el.textContent = msg;
          el.classList.remove('hidden');
        } else {
          el.textContent = '';
          el.classList.add('hidden');
        }
      };

      const isIndia = isIndiaShippingCountry(country);
      const onlineEnabled = isOnlineCheckoutEnabledForStore();
      const fieldErrors = {
        name: name ? '' : 'Full name is required.',
        email: isValidEmail(email) ? '' : 'Enter a valid email address.',
        phone: phone && !isValidPhone(phone) ? 'Enter a valid phone number or leave blank.' : '',
        country: !country
          ? 'Country is required.'
          : !onlineEnabled && !isIndia
            ? 'Delivery is currently available in India only (Cash on Delivery).'
            : '',
        address: address ? '' : 'Street address is required.',
        city: city ? '' : 'City is required.',
        state: isIndia && !stateName ? 'State is required for delivery in India.' : '',
        postal: !postal
          ? isIndia
            ? '6-digit PIN code is required.'
            : 'Postal code is required.'
          : isIndia && !isValidIndianPin(postal)
            ? 'Enter a valid 6-digit Indian PIN code (e.g., 400050).'
            : '',
      };

      let firstInvalidId = null;
      for (const [field, msg] of Object.entries(fieldErrors)) {
        setFieldError(field, msg);
        if (msg && !firstInvalidId) firstInvalidId = `chk-${field}`;
      }

      if (firstInvalidId) {
        if (errEl) {
          errEl.textContent = 'Please review the highlighted shipping fields.';
          errEl.classList.remove('hidden');
        }
        document.getElementById(firstInvalidId)?.focus();
        return;
      }

      if (errEl) errEl.classList.add('hidden');
      state.checkout.form = { name, email, phone, address, city, state: stateName, postal, country };
      state.checkout.paymentMethod = normalizePaymentMethod(
        state.checkout.paymentMethod,
        state.currency,
        country,
        { onlineEnabled: isOnlineCheckoutEnabledForStore() }
      );
      resetCheckoutCaptchaWidget();
      saveCheckoutDraft();
      state.checkout.step = 2;
      renderCheckout();
      return;
    }

    if (e.target.id === 'checkout-payment-form') {
      e.preventDefault();
      if (checkoutSubmitInFlight) return;
      const errEl = document.getElementById('chk-step2-err');
      if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }

      if (IS_PRODUCTION_MISCONFIGURED) {
        const cfgMsg = `Configuration required — contact ${SUPPORT_EMAIL}`;
        if (errEl) {
          errEl.textContent = cfgMsg;
          errEl.classList.remove('hidden');
        }
        showToast(cfgMsg, 'error');
        return;
      }

      const onlineEnabled = isOnlineCheckoutEnabledForStore();
      const resolvedMethod = normalizePaymentMethod(
        state.checkout.paymentMethod,
        state.currency,
        state.checkout.form.country,
        { onlineEnabled }
      );
      if (!resolvedMethod || (resolvedMethod !== 'cod' && !onlineEnabled)) {
        const availMsg = isIndiaShippingCountry(state.checkout.form.country)
          ? 'Online payment coming soon — Cash on Delivery (India) available now.'
          : 'Online payment is temporarily unavailable. We cannot accept orders from your region yet.';
        if (errEl) {
          errEl.textContent = availMsg;
          errEl.classList.remove('hidden');
        }
        return;
      }
      state.checkout.paymentMethod = resolvedMethod;

      const codPhoneInput = document.getElementById('chk-cod-phone');
      if (codPhoneInput && state.checkout.paymentMethod === 'cod') {
        const codPhone = String(codPhoneInput.value || '').trim();
        if (!isValidPhone(codPhone)) {
          if (errEl) {
            errEl.textContent = 'Enter a valid delivery phone number for Cash on Delivery.';
            errEl.classList.remove('hidden');
          }
          codPhoneInput.focus();
          return;
        }
        state.checkout.form.phone = codPhone;
        saveCheckoutDraft();
      }

      const cleanCaptchaToken = String(state.checkout.captchaToken || '').trim();
      if (cleanCaptchaToken && hasConsumedCaptchaToken(cleanCaptchaToken)) {
        console.warn('[KOVA] Blocked reuse of an already-submitted CAPTCHA token; resetting widget.');
        resetCheckoutCaptchaWidget();
        if (errEl) {
          errEl.textContent = 'Please complete the CAPTCHA';
          errEl.classList.remove('hidden');
        }
        return;
      }

      if (
        (CAPTCHA_PROVIDER === 'turnstile' || CAPTCHA_PROVIDER === 'hcaptcha') &&
        CAPTCHA_SITE_KEY &&
        !cleanCaptchaToken
      ) {
        if (errEl) {
          errEl.textContent = 'Please complete the CAPTCHA';
          errEl.classList.remove('hidden');
        }
        return;
      }

      const submitBtn = e.target.querySelector('button[type="submit"]');
      const originalLabel = submitBtn ? submitBtn.textContent : '';

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Placing order…';
      }

      checkoutSubmitInFlight = true;
      try {
        let res;
        try {
          res = await submitOrder();
        } catch (submitErr) {
          console.error('[KOVA] Checkout submission failed unexpectedly:', submitErr);
          res = { ok: false, reason: 'Order could not be placed. Please try again.' };
        }

        if (!res?.ok) {
          resetCheckoutCaptchaWidget();
          const msg = res?.reason || 'Order could not be placed';
          showToast(msg, 'error');
          await loadProducts();
          if (state.cart.length > 0) {
            await syncCartQuoteFromServer();
          }
          refreshPriceCeiling(false);
          renderCatalog();
          renderBundleSection();
          renderCart();
          if (overlayRegistry.get('checkout')?.isOpen) {
            if (state.cart.length === 0) {
              closeOverlay('checkout');
              state.checkout.step = 1;
              renderCart();
              openOverlay('cart');
            } else {
              preserveFocusWithin(document.getElementById('checkout-body'), () =>
                renderCheckout({ focusHeading: false })
              );
              const freshErrEl =
                document.getElementById('chk-step2-err') || document.getElementById('chk-step1-err');
              if (freshErrEl) {
                freshErrEl.textContent = msg;
                freshErrEl.classList.remove('hidden');
              }
            }
          }
          return;
        }

        let handoff;
        try {
          handoff = await handlePaymentGatewayHandoff(res.order);
        } catch (handoffErr) {
          resetCheckoutCaptchaWidget();
          const msg =
            handoffErr instanceof Error && handoffErr.message
              ? handoffErr.message
              : 'Online payments are not yet enabled';
          showToast(msg, 'error');
          state.checkout.lastOrder = {
            ...res.order,
            payment_handoff_mode: 'error',
            payment_handoff_notice: msg,
          };
          await loadProducts();
          refreshPriceCeiling(false);
          renderCart();
          renderCatalog();
          renderBundleSection();
          renderNewArrivalCard();
          state.checkout.step = 3;
          renderCheckout();
          return;
        }

        state.checkout.lastOrder = {
          ...res.order,
          payment_handoff_mode: handoff?.mode || '',
          payment_handoff_notice: handoff?.notice || '',
        };

        await loadProducts();
        refreshPriceCeiling(false);
        renderCart();
        renderCatalog();
        renderBundleSection();
        renderNewArrivalCard();
        if (handoff?.redirectUrl) {
          window.location.assign(handoff.redirectUrl);
          return;
        }
        state.checkout.step = 3;
        renderCheckout();
        showToast(`Order ${res.order.order_number} created`);
      } finally {
        checkoutSubmitInFlight = false;
        if (submitBtn && submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalLabel;
        }
      }
    }
  });
}

// ===========================================================================
// Boot Sequence
// ===========================================================================
async function initApp() {
  const initialProductSlug = getInitialUrlProductSlug();
  syncCanonicalMetadata();
  applyTheme();
  initOverlays();
  bindGlobalEvents();
  bindImageFallbacks(document);
  syncFilterControlsUI();

  state.catalogLoading = true;
  renderDemoModeBanner();
  renderCatalog();  // renders skeletons immediately

  const [, prodRes] = await Promise.all([
    loadSiteConfig().then(() => loadActivePromoCodes()),
    loadProducts(),
    initCustomerSessionSync(),
  ]);
  renderDemoModeBanner();
  refreshPriceCeiling(true);
  if (initialUrlMaxPriceUsd !== null && !state.priceCeiling.isEmpty) {
    state.maxPriceUSD = Math.min(
      state.priceCeiling.max,
      Math.max(state.priceCeiling.min, initialUrlMaxPriceUsd)
    );
    initialUrlMaxPriceUsd = null;
  }

  if (state.promo && isRemoteBackendLive()) {
    const promoError = await syncStoredPromoWithServer();
    if (promoError) {
      lastPromoInlineMsg = promoError;
      showToast(promoError, 'error');
    }
  }

  storefrontV2 = initStorefrontV2({
    state,
    getActiveProducts,
    getProductById,
    getDefaultVariantForProduct,
    getProductVariant,
    openQuickView,
    handleAddToCartAction,
    submitRestockRequest,
    syncStateFromStorageEvent,
    onStorageSync(storageKey) {
      applyTheme();
      syncCurrencyUI();
      if (['kova_cart', 'kova_promo'].includes(storageKey) && state.cart.length > 0 && isRemoteBackendLive()) {
        void refreshServerCartQuote();
      }
      if (overlayRegistry.get('quickview')?.isOpen && pdpState.productId) {
        renderQuickView();
      }
      if (overlayRegistry.get('checkout')?.isOpen && state.checkout.step !== 3) {
        if (state.cart.length === 0) closeOverlay('checkout');
        else renderCheckout({ focusHeading: false });
      }
    },
    syncCurrencyUI,
    applyTheme,
    showToast,
    registerOverlay,
    openOverlay,
    closeOverlay,
    isOverlayOpen: (id) => Boolean(overlayRegistry.get(id)?.isOpen),
  });

  state.catalogLoading = false;
  renderCategoryBento();
  renderCatalogCategoryPills();
  syncCurrencyUI();
  renderPriceSliderUI();
  startFlashTimer();

  if (state.cart.length > 0 && prodRes?.ok) {
    await refreshServerCartQuote();
  }

  if (Array.isArray(prodRes?.adjustments) && prodRes.adjustments.length > 0) {
    showToast(prodRes.adjustments[0]);
  }

  if (initialProductSlug) {
    const match = getActiveProducts().find(
      (p) => p.slug === initialProductSlug || p.id === initialProductSlug
    );
    if (match) {
      openQuickView(match.id);
    }
  }

  const debouncedRealtimeProductSync = debounce(async () => {
    const prevSnap = computeCheckoutSnapshot();
    await loadProducts();
    if (state.cart.length > 0) {
      await syncCartQuoteFromServer();
    }
    renderDemoModeBanner();
    refreshPriceCeiling(false);
    renderCategoryBento();
    renderCatalogCategoryPills();
    renderNewArrivalCard();
    renderPriceSliderUI();
    renderCatalog();
    renderBundleSection();
    renderRecentlyViewed();
    renderCart();
    renderWishlist();
    storefrontV2?.refreshCompare?.();
    if (pdpState.productId && overlayRegistry.get('quickview')?.isOpen) {
      if (getProductById(pdpState.productId)) renderQuickView();
      else closeOverlay('quickview');
    }
    if (overlayRegistry.get('checkout')?.isOpen && state.checkout.step !== 3 && !checkoutSubmitInFlight) {
      if (state.cart.length === 0) {
        closeOverlay('checkout');
      } else {
        const nextSnap = computeCheckoutSnapshot();
        const skipStep2Rebuild = state.checkout.step === 2 && nextSnap === prevSnap;
        if (!skipStep2Rebuild) {
          preserveFocusWithin(document.getElementById('checkout-body'), () =>
            renderCheckout({ focusHeading: false })
          );
        }
      }
    }
  }, 500);

  const debouncedRealtimeConfigSync = debounce(async () => {
    await loadSiteConfig();
    await loadActivePromoCodes();
    syncCurrencyUI();
    startFlashTimer();
  }, 500);

  if (realtimeUnsubscribe) realtimeUnsubscribe();
  realtimeUnsubscribe = subscribeRealtimeUpdates({
    onProductsChange: debouncedRealtimeProductSync,
    onSiteConfigChange: debouncedRealtimeConfigSync,
  });
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initApp);
} else {
  void initApp();
}
