/**
 * KOVA Customer Accounts & Auth Controller (Phase 3)
 *
 * Zero-build native ES module using supabase-js for customer authentication
 * (signUp, signInWithPassword, signOut), profile & default shipping address
 * management, and authenticated Order History.
 *
 * Security: Uses DOM creation + textContent strictly for all user and order
 * data to prevent XSS.
 */

import {
  COMMON_COUNTRIES,
  INDIAN_STATES,
  ORDER_STATUS_META,
  SITE_CONFIG,
  SUPPORTED_CURRENCIES,
} from './config.js';
import { isSupabaseConfigured, supabase } from './supabase-client.js';
import {
  copyTextToClipboard,
  formatDisplayAmount,
  formatMoney,
  formatOrderDate,
  isIndiaShippingCountry,
  isValidEmail,
  isValidIndianPin,
  isValidPhone,
  normalizeEmail,
  safeNumber,
} from './utils.js';

const MIN_CUSTOMER_PASSWORD_LENGTH = 8;
const REVIEW_ELIGIBLE_ORDER_STATUSES = new Set(['paid', 'processing', 'shipped', 'delivered']);

const accountState = {
  user: null,
  profile: null,
  orders: [],
  guestOrders: [],
  reviews: [],
  reviewsLoading: false,
  writingProductId: null,
  editingReviewId: null,
  confirmDeleteReviewId: null,
  reviewRating: 5,
  reviewDraftComment: '',
  reviewNameMode: 'profile',
  reviewCustomDisplayName: '',
  reviewSubmitting: false,
  reviewDeleting: false,
  emailVerified: false,
  inRecoveryFlow: false,
  claimingGuestOrders: false,
  authTab: 'signin',
  currency: resolveInitialCurrency(),
  theme: resolveInitialTheme(),
};

let authQueue = Promise.resolve();
let loadedForUserId = null;
let pendingUrlRecoveryCheck = false;

// ===========================================================================
// Theme, Currency & Toast Helpers
// ===========================================================================
function resolveInitialTheme() {
  try {
    const saved = localStorage.getItem('kova_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch {
    // Ignore storage errors
  }
  return 'light';
}

function resolveInitialCurrency() {
  try {
    const saved = localStorage.getItem('kova_currency');
    if (SUPPORTED_CURRENCIES.includes(saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  return 'INR';
}

function applyTheme(nextTheme = accountState.theme) {
  accountState.theme = nextTheme === 'dark' ? 'dark' : 'light';
  const isDark = accountState.theme === 'dark';
  try {
    localStorage.setItem('kova_theme', accountState.theme);
  } catch {
    // Ignore storage errors
  }
  document.documentElement.classList.toggle('dark', isDark);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0A0A0C' : '#F7F7F5');
  const btn = document.getElementById('account-theme-btn');
  if (btn) btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
}

function syncCurrencyUI() {
  if (accountState.user) {
    renderOrderHistory();
  }
}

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
  }, 3000);
}

function setInlineAlert(el, message, tone = 'error') {
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = String(message);
  el.classList.remove(
    'hidden',
    'bg-red-500/10',
    'border',
    'border-red-500/25',
    'text-red-700',
    'dark:text-red-300',
    'bg-emerald-500/10',
    'border-emerald-500/25',
    'text-emerald-700',
    'dark:text-emerald-300'
  );
  if (tone === 'success') {
    el.classList.add(
      'bg-emerald-500/10',
      'border',
      'border-emerald-500/25',
      'text-emerald-700',
      'dark:text-emerald-300'
    );
  } else {
    el.classList.add(
      'bg-red-500/10',
      'border',
      'border-red-500/25',
      'text-red-700',
      'dark:text-red-300'
    );
  }
}

function setButtonBusy(btn, busy, busyLabel) {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.origLabel) {
      btn.dataset.origLabel = btn.textContent || '';
    }
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = busyLabel;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.origLabel !== undefined) {
      btn.textContent = btn.dataset.origLabel;
      delete btn.dataset.origLabel;
    }
  }
}

function readAuthErrorFromUrl() {
  try {
    const url = new URL(window.location.href);
    const searchErr = url.searchParams.get('error_description') || url.searchParams.get('error');
    if (searchErr) return searchErr.replace(/\+/g, ' ').trim();
    if (url.hash && url.hash.length > 1) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      const hashErr = hashParams.get('error_description') || hashParams.get('error');
      if (hashErr) return hashErr.replace(/\+/g, ' ').trim();
    }
  } catch {
    // Ignore malformed URLs
  }
  return '';
}

function stripAuthParamsFromUrl() {
  try {
    if (!window.history?.replaceState) return;
    const url = new URL(window.location.href);
    let mutated = false;
    if (url.hash && /access_token=|refresh_token=|error=|type=/i.test(url.hash)) {
      url.hash = '';
      mutated = true;
    }
    ['code', 'error', 'error_code', 'error_description'].forEach((param) => {
      if (url.searchParams.has(param)) {
        url.searchParams.delete(param);
        mutated = true;
      }
    });
    if (mutated) {
      const qs = url.searchParams.toString();
      window.history.replaceState(null, '', `${url.pathname}${qs ? `?${qs}` : ''}${url.hash}`);
    }
  } catch {
    // Ignore restricted URL history environments
  }
}

function getCleanAccountUrl() {
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    url.search = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

// ===========================================================================
// UI View & Tab Switching
// ===========================================================================
function populateCountryDatalist() {
  const list = document.getElementById('profile-country-list');
  if (list) {
    const options = COMMON_COUNTRIES.map((country) => {
      const opt = document.createElement('option');
      opt.value = country;
      return opt;
    });
    list.replaceChildren(...options);
  }
  const stateList = document.getElementById('profile-state-list');
  if (stateList) {
    const stateOptions = INDIAN_STATES.map((stateName) => {
      const opt = document.createElement('option');
      opt.value = stateName;
      return opt;
    });
    stateList.replaceChildren(...stateOptions);
  }
}

function setViewMode(mode) {
  const checkingEl = document.getElementById('account-checking');
  const authEl = document.getElementById('auth-section');
  const dashboardEl = document.getElementById('dashboard-section');
  const headerEmailEl = document.getElementById('header-user-email');
  const headerSignoutBtn = document.getElementById('header-signout-btn');

  checkingEl?.classList.toggle('hidden', mode !== 'checking');
  authEl?.classList.toggle('hidden', mode !== 'auth');
  dashboardEl?.classList.toggle('hidden', mode !== 'dashboard');

  const isSignedIn = mode === 'dashboard' && Boolean(accountState.user);
  if (headerEmailEl) {
    headerEmailEl.textContent = isSignedIn ? (accountState.user.email || '') : '';
  }
  headerSignoutBtn?.classList.toggle('hidden', !isSignedIn);
}

function switchAuthTab(tab) {
  const mode = ['signin', 'signup', 'forgot', 'recovery'].includes(tab) ? tab : 'signin';
  accountState.authTab = mode;
  const isSignin = mode === 'signin';
  const isSignup = mode === 'signup';
  const showTabs = isSignin || isSignup;

  const tabsWrap = document.getElementById('auth-tabs');
  const tabSignin = document.getElementById('tab-signin');
  const tabSignup = document.getElementById('tab-signup');
  const formSignin = document.getElementById('signin-form');
  const formSignup = document.getElementById('signup-form');
  const formForgot = document.getElementById('forgot-form');
  const formRecovery = document.getElementById('recovery-form');

  tabsWrap?.classList.toggle('hidden', !showTabs);

  const activeClasses = ['bg-obsidian', 'dark:bg-white', 'text-white', 'dark:text-obsidian'];
  const inactiveClasses = ['text-obsidian/70', 'dark:text-white/70', 'hover:text-obsidian', 'dark:hover:text-white'];

  if (tabSignin) {
    tabSignin.setAttribute('aria-selected', isSignin ? 'true' : 'false');
    activeClasses.forEach((c) => tabSignin.classList.toggle(c, isSignin));
    inactiveClasses.forEach((c) => tabSignin.classList.toggle(c, !isSignin));
  }
  if (tabSignup) {
    tabSignup.setAttribute('aria-selected', isSignup ? 'true' : 'false');
    activeClasses.forEach((c) => tabSignup.classList.toggle(c, isSignup));
    inactiveClasses.forEach((c) => tabSignup.classList.toggle(c, !isSignup));
  }

  formSignin?.classList.toggle('hidden', mode !== 'signin');
  formSignup?.classList.toggle('hidden', mode !== 'signup');
  formForgot?.classList.toggle('hidden', mode !== 'forgot');
  formRecovery?.classList.toggle('hidden', mode !== 'recovery');
  setInlineAlert(document.getElementById('auth-alert'), '');
}

// ===========================================================================
// Customer Profile & Order History Loading
// ===========================================================================
function populateProfileForm() {
  const user = accountState.user;
  const profile = accountState.profile || {};
  const addr =
    profile.default_address && typeof profile.default_address === 'object'
      ? profile.default_address
      : {};

  const fullName = String(profile.full_name || user?.user_metadata?.full_name || '').trim();
  const firstName = fullName ? fullName.split(/\s+/)[0] : '';

  const greetingEl = document.getElementById('dashboard-heading');
  const emailDisplayEl = document.getElementById('dashboard-user-email');
  if (greetingEl) {
    greetingEl.textContent = firstName ? `Welcome back, ${firstName}` : 'My Account';
  }
  if (emailDisplayEl) {
    emailDisplayEl.textContent = user?.email || '';
  }

  const emailInput = document.getElementById('profile-email');
  const nameInput = document.getElementById('profile-full-name');
  const phoneInput = document.getElementById('profile-phone');
  const addressInput = document.getElementById('profile-address');
  const cityInput = document.getElementById('profile-city');
  const stateInput = document.getElementById('profile-state');
  const postalInput = document.getElementById('profile-postal');
  const countryInput = document.getElementById('profile-country');

  if (emailInput) emailInput.value = user?.email || '';
  if (nameInput) nameInput.value = fullName;
  if (phoneInput) phoneInput.value = profile.phone ? String(profile.phone) : '';
  if (addressInput) addressInput.value = addr.address ? String(addr.address) : '';
  if (cityInput) cityInput.value = addr.city ? String(addr.city) : '';
  if (stateInput) stateInput.value = addr.state ? String(addr.state) : '';
  if (postalInput) postalInput.value = addr.postal ? String(addr.postal) : '';
  if (countryInput) {
    countryInput.value = addr.country ? String(addr.country) : '';
  }
}

async function loadCustomerProfile(user) {
  if (!supabase || !user) return;
  const alertEl = document.getElementById('profile-alert');
  setInlineAlert(alertEl, '');

  try {
    const { data, error } = await supabase
      .from('customer_profiles')
      .select('id, user_id, full_name, phone, default_address, updated_at')
      .eq('user_id', user.id)
      .maybeSingle();

    if (error) {
      console.error('[KOVA Account] loadCustomerProfile error:', error);
      setInlineAlert(alertEl, 'Could not load saved profile. Ensure migration_v3.sql has been applied.');
      accountState.profile = null;
    } else {
      accountState.profile = data || null;
    }
  } catch (err) {
    console.error('[KOVA Account] loadCustomerProfile network error:', err);
    setInlineAlert(alertEl, 'Network error while loading your profile.');
  }

  populateProfileForm();
}

function formatOrderDisplayTotal(order) {
  const orderRate = Number(order?.exchange_rate_snapshot) || SITE_CONFIG.usd_to_inr;
  const rawCurrency = String(order?.display_currency || 'INR').toUpperCase();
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

function createOrderCardElement(order, { isGuest = false } = {}) {
  const orderCurrency = 'INR';
  const orderRate = Number(order.exchange_rate_snapshot) || SITE_CONFIG.usd_to_inr;
  const statusKey = String(order.status || 'pending').toLowerCase();
  const statusMeta = ORDER_STATUS_META[statusKey] || ORDER_STATUS_META.pending;
  const items = Array.isArray(order.items_json) ? order.items_json : [];

  const card = document.createElement('article');
  card.className =
    'p-4 sm:p-5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-3';

  // Top row: Order Number + Date + Total + Status
  const topRow = document.createElement('div');
  topRow.className = 'flex flex-wrap items-start justify-between gap-3';

  const leftCol = document.createElement('div');
  leftCol.className = 'space-y-1 min-w-0';

  const numberRow = document.createElement('div');
  numberRow.className = 'flex flex-wrap items-center gap-2';

  const orderNumEl = document.createElement('span');
  orderNumEl.className = 'font-mono text-sm font-bold text-obsidian dark:text-white select-all';
  orderNumEl.textContent = String(order.order_number || '');

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className =
    'px-2 py-0.5 rounded-full bg-white dark:bg-darkcard border border-black/10 dark:border-white/10 font-mono text-[10px] font-semibold text-obsidian/70 dark:text-white/70 hover:border-vermilion hover:text-vermilion transition-colors';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', async () => {
    const ref = String(order.order_number || '');
    if (!ref) return;
    const copied = await copyTextToClipboard(ref);
    showToast(copied ? `Copied ${ref}` : 'Could not copy order reference', copied ? 'default' : 'error');
  });

  numberRow.append(orderNumEl, copyBtn);

  if (isGuest) {
    const guestTag = document.createElement('span');
    guestTag.className =
      'px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 font-mono text-[10px] font-bold uppercase';
    guestTag.textContent = 'Guest Order • Unlinked';
    numberRow.appendChild(guestTag);
  }

  const metaEl = document.createElement('p');
  metaEl.className = 'text-xs text-obsidian/60 dark:text-white/60';
  const dateStr = formatOrderDate(order.created_at, orderCurrency);
  const methodStr = String(order.payment_method || '').toUpperCase();
  metaEl.textContent = methodStr ? `${dateStr} • ${methodStr} (${orderCurrency})` : dateStr;

  leftCol.append(numberRow, metaEl);

  const rightCol = document.createElement('div');
  rightCol.className = 'flex items-center gap-3 shrink-0';

  const totalWrap = document.createElement('div');
  totalWrap.className = 'text-right';

  const totalLabel = document.createElement('p');
  totalLabel.className = 'font-mono text-[10px] uppercase tracking-wider text-obsidian/60 dark:text-white/60';
  totalLabel.textContent = 'Total';

  const totalValue = document.createElement('p');
  totalValue.className = 'font-mono text-sm font-bold text-obsidian dark:text-white';
  totalValue.textContent = formatOrderDisplayTotal(order);

  totalWrap.append(totalLabel, totalValue);

  const statusBadge = document.createElement('span');
  statusBadge.className = `px-2.5 py-1 rounded-full font-mono text-[11px] font-bold uppercase ${statusMeta.badgeClass}`;
  statusBadge.textContent = statusMeta.label;

  rightCol.append(totalWrap, statusBadge);
  topRow.append(leftCol, rightCol);
  card.appendChild(topRow);

  // Shipment Tracking Strip (Carrier + Tracking Number)
  const trackingCarrier = String(order.tracking_carrier || '').trim();
  const trackingNumber = String(order.tracking_number || '').trim();
  if (trackingNumber || trackingCarrier) {
    const trackingBox = document.createElement('div');
    trackingBox.className =
      'p-3 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-2';

    const trackInfo = document.createElement('div');
    trackInfo.className = 'min-w-0';

    const trackLabel = document.createElement('p');
    trackLabel.className =
      'font-mono text-[10px] uppercase tracking-wider text-obsidian/60 dark:text-white/60';
    trackLabel.textContent = `Shipment Tracking (${trackingCarrier || 'Courier'})`;

    const trackVal = document.createElement('p');
    trackVal.className = 'font-mono text-xs font-bold text-obsidian dark:text-white select-all truncate';
    trackVal.textContent = trackingNumber || 'Tracking number pending';

    trackInfo.append(trackLabel, trackVal);
    trackingBox.appendChild(trackInfo);

    if (trackingNumber) {
      const copyTrackBtn = document.createElement('button');
      copyTrackBtn.type = 'button';
      copyTrackBtn.className =
        'px-2.5 py-1 rounded-full bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/15 font-mono text-[10px] font-semibold hover:border-vermilion hover:text-vermilion transition-colors shrink-0';
      copyTrackBtn.textContent = 'Copy AWB';
      copyTrackBtn.addEventListener('click', async () => {
        const copied = await copyTextToClipboard(trackingNumber);
        showToast(
          copied ? `Copied tracking number: ${trackingNumber}` : 'Could not copy tracking number',
          copied ? 'default' : 'error'
        );
      });
      trackingBox.appendChild(copyTrackBtn);
    }

    card.appendChild(trackingBox);
  }

  // Collapsible Itemized Breakdown
  if (items.length > 0) {
    const details = document.createElement('details');
    details.className = 'pt-2.5 border-t border-black/8 dark:border-white/10 text-xs';

    const summary = document.createElement('summary');
    summary.className =
      'cursor-pointer font-semibold text-obsidian/75 dark:text-white/75 hover:text-vermilion transition-colors select-none';
    const totalUnits = items.reduce((sum, item) => sum + Math.max(1, Math.floor(safeNumber(item?.qty, 1))), 0);
    summary.textContent = `${totalUnits} item${totalUnits === 1 ? '' : 's'} • View breakdown`;
    details.appendChild(summary);

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'mt-2.5 space-y-1.5';

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2 text-[11px]';

      const leftItemWrap = document.createElement('div');
      leftItemWrap.className = 'flex items-center gap-2 min-w-0';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'truncate text-obsidian/80 dark:text-white/80';
      const qty = Math.max(1, Math.floor(safeNumber(item?.qty, 1)));
      const title = String(item?.title || 'Item');
      const variant = item?.variant ? ` (${String(item.variant)})` : '';
      titleSpan.textContent = `${qty}× ${title}${variant}`;
      leftItemWrap.appendChild(titleSpan);

      const itemPid = String(item?.product_id || item?.id || '').trim();
      const canReviewThisOrder =
        itemPid &&
        (!isGuest || accountState.emailVerified) &&
        REVIEW_ELIGIBLE_ORDER_STATUSES.has(String(order.status || '').toLowerCase());

      if (canReviewThisOrder) {
        const existingRev = accountState.reviews.find((r) => r.product_id === itemPid);
        if (existingRev) {
          const revTag = document.createElement('span');
          revTag.className =
            'px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[9px] font-bold uppercase shrink-0';
          revTag.textContent = existingRev.verified_purchase ? 'Verified Purchase' : 'Reviewed';
          leftItemWrap.appendChild(revTag);
        } else {
          const revLink = document.createElement('a');
          revLink.href = `./index.html?product=${encodeURIComponent(itemPid)}`;
          revLink.className = 'font-mono text-[10px] font-semibold text-vermilion hover:underline shrink-0';
          revLink.textContent = 'Review →';
          leftItemWrap.appendChild(revLink);
        }
      }

      const priceSpan = document.createElement('span');
      priceSpan.className = 'font-mono font-semibold shrink-0';
      priceSpan.textContent = formatMoney(item?.line_total_usd || 0, orderCurrency, orderRate);

      row.append(leftItemWrap, priceSpan);
      itemsWrap.appendChild(row);
    }

    const totalsWrap = document.createElement('div');
    totalsWrap.className = 'mt-2 pt-2 border-t border-black/6 dark:border-white/8 space-y-1 text-[11px]';

    const subRow = document.createElement('div');
    subRow.className = 'flex justify-between text-obsidian/65 dark:text-white/65';
    const subL = document.createElement('span');
    subL.textContent = 'Subtotal';
    const subR = document.createElement('span');
    subR.className = 'font-mono';
    subR.textContent = formatMoney(order.subtotal_usd || 0, orderCurrency, orderRate);
    subRow.append(subL, subR);
    totalsWrap.appendChild(subRow);

    if (safeNumber(order.discount_usd, 0) > 0) {
      const discRow = document.createElement('div');
      discRow.className = 'flex justify-between text-emerald-700 dark:text-emerald-400';
      const discL = document.createElement('span');
      discL.textContent = order.promo_code ? `Promo (${String(order.promo_code)})` : 'Discount';
      const discR = document.createElement('span');
      discR.className = 'font-mono';
      discR.textContent = `-${formatMoney(order.discount_usd, orderCurrency, orderRate)}`;
      discRow.append(discL, discR);
      totalsWrap.appendChild(discRow);
    }

    const shipRow = document.createElement('div');
    shipRow.className = 'flex justify-between text-obsidian/65 dark:text-white/65';
    const shipL = document.createElement('span');
    shipL.textContent = 'Shipping';
    const shipR = document.createElement('span');
    shipR.className = 'font-mono';
    shipR.textContent =
      safeNumber(order.shipping_usd, 0) === 0
        ? 'FREE'
        : formatMoney(order.shipping_usd, orderCurrency, orderRate);
    shipRow.append(shipL, shipR);
    totalsWrap.appendChild(shipRow);

    itemsWrap.appendChild(totalsWrap);
    details.appendChild(itemsWrap);
    card.appendChild(details);
  }

  return card;
}

function renderOrderHistory() {
  const listEl = document.getElementById('orders-list');
  const emptyEl = document.getElementById('orders-empty');
  const countBadge = document.getElementById('orders-count-badge');
  const guestSection = document.getElementById('guest-orders-section');
  const guestBannerText = document.getElementById('guest-orders-banner-text');
  const guestListEl = document.getElementById('guest-orders-list');
  const guestUnverifiedEl = document.getElementById('guest-orders-unverified');
  const claimBtn = document.getElementById('claim-guest-orders-btn');
  if (!listEl || !emptyEl) return;

  const orders = Array.isArray(accountState.orders) ? accountState.orders : [];
  const guestOrders = Array.isArray(accountState.guestOrders) ? accountState.guestOrders : [];
  if (countBadge) {
    countBadge.textContent = String(orders.length);
  }

  if (guestUnverifiedEl) {
    guestUnverifiedEl.classList.toggle('hidden', !accountState.user || accountState.emailVerified);
  }

  if (guestSection && guestListEl) {
    if (guestOrders.length > 0 && accountState.emailVerified) {
      guestSection.classList.remove('hidden');
      if (guestBannerText) {
        const count = guestOrders.length;
        const email = accountState.user?.email || 'your email';
        guestBannerText.textContent = `${count} guest order${count === 1 ? '' : 's'} placed with ${email} can be linked once to your account.`;
      }
      if (claimBtn && !accountState.claimingGuestOrders) {
        claimBtn.disabled = false;
        claimBtn.textContent = 'Link to My Account';
      }
      const guestCards = guestOrders.map((order) => createOrderCardElement(order, { isGuest: true }));
      guestListEl.replaceChildren(...guestCards);
    } else {
      guestSection.classList.add('hidden');
      guestListEl.replaceChildren();
    }
  }

  if (orders.length === 0 && guestOrders.length === 0) {
    listEl.replaceChildren();
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  const cards = orders.map((order) => createOrderCardElement(order, { isGuest: false }));
  listEl.replaceChildren(...cards);
}

function getPurchasedReviewCandidates() {
  const byProdId = new Map();
  const eligibleOrders = [
    ...(Array.isArray(accountState.orders) ? accountState.orders : []),
    ...(accountState.emailVerified && Array.isArray(accountState.guestOrders)
      ? accountState.guestOrders
      : []),
  ];

  for (const ord of eligibleOrders) {
    if (!REVIEW_ELIGIBLE_ORDER_STATUSES.has(String(ord?.status || '').toLowerCase())) continue;
    const items = Array.isArray(ord?.items_json) ? ord.items_json : [];
    for (const item of items) {
      const pid = String(item?.product_id || item?.id || '').trim();
      if (!pid || byProdId.has(pid)) continue;
      byProdId.set(pid, {
        product_id: pid,
        title: String(item?.title || pid),
      });
    }
  }
  return Array.from(byProdId.values());
}

function formatStarsText(rating) {
  const safe = Math.min(5, Math.max(0, Math.round(safeNumber(rating, 0))));
  return '★'.repeat(safe) + '☆'.repeat(5 - safe);
}

function renderCustomerReviewForm({ productId, productTitle, isEditing }) {
  const form = document.createElement('form');
  form.id = 'account-review-form';
  form.noValidate = true;
  form.className =
    'p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-3';

  const topRow = document.createElement('div');
  topRow.className = 'flex flex-wrap items-center justify-between gap-2';

  const heading = document.createElement('p');
  heading.className = 'text-xs font-bold';
  heading.textContent = isEditing
    ? `Edit Review — ${productTitle}`
    : `Write a Review — ${productTitle}`;

  const starGroup = document.createElement('div');
  starGroup.className = 'flex items-center gap-1';
  starGroup.setAttribute('role', 'group');
  starGroup.setAttribute('aria-label', 'Select star rating');

  for (let s = 1; s <= 5; s += 1) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `text-lg leading-none px-0.5 transition-transform hover:scale-110 ${
      s <= accountState.reviewRating ? 'text-vermilion' : 'text-obsidian/25 dark:text-white/25'
    }`;
    btn.setAttribute('aria-label', `${s} star${s === 1 ? '' : 's'}`);
    btn.setAttribute('aria-pressed', s === accountState.reviewRating ? 'true' : 'false');
    btn.textContent = '★';
    btn.addEventListener('click', () => {
      accountState.reviewRating = s;
      renderCustomerReviews();
    });
    starGroup.appendChild(btn);
  }

  topRow.append(heading, starGroup);

  const textarea = document.createElement('textarea');
  textarea.id = 'account-review-comment';
  textarea.rows = 3;
  textarea.required = true;
  textarea.maxLength = 2000;
  textarea.placeholder = 'Share how this product performs in daily use…';
  textarea.className =
    'w-full px-3.5 py-2.5 rounded-xl text-xs sm:text-sm bg-white dark:bg-darkcard border border-black/10 dark:border-white/10';
  textarea.value = accountState.reviewDraftComment;
  textarea.addEventListener('input', (e) => {
    accountState.reviewDraftComment = e.target.value;
  });

  const nameFieldset = document.createElement('fieldset');
  nameFieldset.className = 'space-y-2 pt-1';

  const nameLegend = document.createElement('legend');
  nameLegend.className = 'text-[11px] font-semibold text-obsidian/80 dark:text-white/80';
  nameLegend.textContent = 'How should we show your name?';

  const modeGroup = document.createElement('div');
  modeGroup.className = 'flex flex-wrap gap-2';

  const activeMode =
    accountState.reviewNameMode === 'custom' || accountState.reviewNameMode === 'anonymous'
      ? accountState.reviewNameMode
      : 'profile';

  const customNameWrap = document.createElement('div');
  customNameWrap.id = 'account-review-display-name-wrap';
  customNameWrap.className = activeMode === 'custom' ? 'space-y-1' : 'hidden space-y-1';

  const customNameLabel = document.createElement('label');
  customNameLabel.setAttribute('for', 'account-review-display-name');
  customNameLabel.className = 'sr-only';
  customNameLabel.textContent = 'Custom display name';

  const customNameInput = document.createElement('input');
  customNameInput.id = 'account-review-display-name';
  customNameInput.type = 'text';
  customNameInput.maxLength = 60;
  customNameInput.placeholder = 'Enter public display name (max 60 characters)';
  customNameInput.value = accountState.reviewCustomDisplayName || '';
  customNameInput.disabled = activeMode !== 'custom';
  customNameInput.className =
    'w-full px-3.5 py-2 rounded-xl text-xs sm:text-sm bg-white dark:bg-darkcard border border-black/10 dark:border-white/10';
  customNameInput.addEventListener('input', (e) => {
    accountState.reviewCustomDisplayName = e.target.value;
  });

  customNameWrap.append(customNameLabel, customNameInput);

  const pillRefs = [];
  [
    { value: 'profile', label: 'Profile name' },
    { value: 'custom', label: 'Custom display name' },
    { value: 'anonymous', label: 'Anonymous' },
  ].forEach((opt) => {
    const label = document.createElement('label');
    const selected = activeMode === opt.value;
    label.className = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors ${
      selected
        ? 'border-vermilion bg-vermilion/10 text-vermilion'
        : 'border-black/10 dark:border-white/15 bg-white dark:bg-darkcard text-obsidian/80 dark:text-white/80 hover:border-vermilion/60'
    }`;

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'account-review-name-mode';
    radio.value = opt.value;
    radio.checked = selected;
    radio.className = 'accent-vermilion';
    radio.addEventListener('change', () => {
      accountState.reviewNameMode = opt.value;
      pillRefs.forEach((entry) => {
        const isSel = entry.value === opt.value;
        entry.label.className = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors ${
          isSel
            ? 'border-vermilion bg-vermilion/10 text-vermilion'
            : 'border-black/10 dark:border-white/15 bg-white dark:bg-darkcard text-obsidian/80 dark:text-white/80 hover:border-vermilion/60'
        }`;
      });
      const isCustom = opt.value === 'custom';
      customNameWrap.classList.toggle('hidden', !isCustom);
      customNameInput.disabled = !isCustom;
      if (isCustom) customNameInput.focus();
    });

    const textSpan = document.createElement('span');
    textSpan.textContent = opt.label;

    pillRefs.push({ value: opt.value, label });
    label.append(radio, textSpan);
    modeGroup.appendChild(label);
  });

  const privacyNote = document.createElement('p');
  privacyNote.className = 'text-[11px] text-obsidian/60 dark:text-white/60 leading-relaxed';
  privacyNote.textContent =
    'Your name appears publicly on product reviews. You can choose a display name or post anonymously.';

  nameFieldset.append(nameLegend, modeGroup, customNameWrap, privacyNote);

  const btnRow = document.createElement('div');
  btnRow.className = 'flex flex-wrap items-center justify-end gap-2';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.disabled = accountState.reviewSubmitting;
  cancelBtn.className =
    'px-3.5 py-1.5 rounded-full border border-black/12 dark:border-white/15 text-xs font-semibold hover:border-vermilion transition-colors disabled:opacity-50';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => {
    accountState.writingProductId = null;
    accountState.editingReviewId = null;
    accountState.reviewDraftComment = '';
    accountState.reviewNameMode = 'profile';
    accountState.reviewCustomDisplayName = '';
    accountState.reviewRating = 5;
    renderCustomerReviews();
  });

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.disabled = accountState.reviewSubmitting;
  submitBtn.className =
    'px-4 py-1.5 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity';
  submitBtn.textContent = accountState.reviewSubmitting
    ? 'Saving…'
    : isEditing
      ? 'Save Changes'
      : 'Submit Review';

  btnRow.append(cancelBtn, submitBtn);
  form.append(topRow, textarea, nameFieldset, btnRow);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await handleAccountReviewSubmit({ productId, isEditing });
  });

  return form;
}

function renderCustomerReviews() {
  const host = document.getElementById('customer-reviews-content');
  const countBadge = document.getElementById('customer-reviews-count-badge');
  if (!host) return;

  const reviews = Array.isArray(accountState.reviews) ? accountState.reviews : [];
  if (countBadge) {
    countBadge.textContent = String(reviews.length);
  }

  if (!accountState.user) {
    const authPrompt = document.createElement('p');
    authPrompt.className =
      'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-xs text-obsidian/70 dark:text-white/70';
    authPrompt.textContent = 'Sign in to review';
    host.replaceChildren(authPrompt);
    return;
  }

  if (accountState.reviewsLoading) {
    const loadP = document.createElement('p');
    loadP.className = 'py-6 text-center text-xs font-mono text-obsidian/60 dark:text-white/60';
    loadP.textContent = 'Loading your reviews…';
    host.replaceChildren(loadP);
    return;
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'space-y-4';

  const purchased = getPurchasedReviewCandidates();
  const titleByPid = new Map(purchased.map((p) => [p.product_id, p.title]));
  const reviewedPids = new Set(reviews.map((r) => r.product_id));
  const unreviewedEligible = purchased.filter((p) => !reviewedPids.has(p.product_id));

  if (accountState.writingProductId && !accountState.editingReviewId) {
    const pid = accountState.writingProductId;
    wrapper.appendChild(
      renderCustomerReviewForm({
        productId: pid,
        productTitle: titleByPid.get(pid) || pid,
        isEditing: false,
      })
    );
  } else if (accountState.editingReviewId) {
    const targetRev = reviews.find((r) => r.id === accountState.editingReviewId);
    if (targetRev) {
      wrapper.appendChild(
        renderCustomerReviewForm({
          productId: targetRev.product_id,
          productTitle: titleByPid.get(targetRev.product_id) || targetRev.product_id,
          isEditing: true,
        })
      );
    }
  }

  if (unreviewedEligible.length > 0) {
    const readyBox = document.createElement('div');
    readyBox.className =
      'p-3.5 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-2.5';

    const readyTitle = document.createElement('p');
    readyTitle.className =
      'font-mono text-[10px] uppercase tracking-wider font-bold text-obsidian/65 dark:text-white/65';
    readyTitle.textContent = 'Purchased Items Ready to Review';
    readyBox.appendChild(readyTitle);

    const pillWrap = document.createElement('div');
    pillWrap.className = 'flex flex-wrap gap-2';

    for (const item of unreviewedEligible) {
      const writeBtn = document.createElement('button');
      writeBtn.type = 'button';
      writeBtn.className =
        'px-3 py-1.5 rounded-full bg-white dark:bg-darkcard border border-black/10 dark:border-white/12 text-xs font-semibold hover:border-vermilion hover:text-vermilion transition-colors';
      writeBtn.textContent = `Review ${item.title}`;
      writeBtn.addEventListener('click', () => {
        accountState.editingReviewId = null;
        accountState.confirmDeleteReviewId = null;
        accountState.writingProductId = item.product_id;
        accountState.reviewRating = 5;
        accountState.reviewDraftComment = '';
        accountState.reviewNameMode = 'profile';
        accountState.reviewCustomDisplayName = '';
        renderCustomerReviews();
        document.getElementById('account-review-comment')?.focus();
      });
      pillWrap.appendChild(writeBtn);
    }

    readyBox.appendChild(pillWrap);
    wrapper.appendChild(readyBox);
  } else if (reviews.length === 0) {
    const lockedBox = document.createElement('div');
    lockedBox.setAttribute('aria-disabled', 'true');
    lockedBox.className =
      'p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs opacity-80';

    const lockMsg = document.createElement('span');
    lockMsg.className = 'text-obsidian/75 dark:text-white/75 font-medium';
    lockMsg.textContent = 'Purchase required to review this product.';

    const disabledBtn = document.createElement('button');
    disabledBtn.type = 'button';
    disabledBtn.disabled = true;
    disabledBtn.className =
      'px-3.5 py-1.5 rounded-full bg-black/10 dark:bg-white/10 text-obsidian/55 dark:text-white/55 text-[11px] font-semibold cursor-not-allowed';
    disabledBtn.textContent = 'Verified Buyers Only';

    lockedBox.append(lockMsg, disabledBtn);
    wrapper.appendChild(lockedBox);
  }

  for (const rev of reviews) {
    const card = document.createElement('article');
    card.className =
      'p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-2';

    const header = document.createElement('div');
    header.className = 'flex flex-wrap items-center justify-between gap-2';

    const leftMeta = document.createElement('div');
    leftMeta.className = 'flex flex-wrap items-center gap-2 min-w-0';

    const prodLink = document.createElement('a');
    prodLink.href = `./index.html?product=${encodeURIComponent(rev.product_id)}`;
    prodLink.className = 'text-xs font-bold hover:text-vermilion transition-colors truncate';
    prodLink.textContent = titleByPid.get(rev.product_id) || String(rev.product_id || 'Product');
    leftMeta.appendChild(prodLink);

    if (rev.verified_purchase === true) {
      const verifiedBadge = document.createElement('span');
      verifiedBadge.className =
        'px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[9px] font-bold uppercase';
      verifiedBadge.textContent = 'Verified Purchase';
      leftMeta.appendChild(verifiedBadge);
    }

    const rightMeta = document.createElement('div');
    rightMeta.className = 'flex items-center gap-2 shrink-0';

    const starsSpan = document.createElement('span');
    starsSpan.className = 'text-xs text-vermilion';
    starsSpan.setAttribute('aria-label', `${safeNumber(rev.rating, 5)} out of 5 stars`);
    starsSpan.textContent = formatStarsText(rev.rating);

    const dateSpan = document.createElement('span');
    dateSpan.className = 'font-mono text-[10px] text-obsidian/60 dark:text-white/60';
    dateSpan.textContent = formatOrderDate(rev.created_at, accountState.currency);

    rightMeta.append(starsSpan, dateSpan);
    header.append(leftMeta, rightMeta);

    const commentP = document.createElement('p');
    commentP.className =
      'text-xs text-obsidian/80 dark:text-white/80 leading-relaxed whitespace-pre-wrap break-words';
    commentP.textContent = String(rev.comment || '');

    const bottomRow = document.createElement('div');
    bottomRow.className = 'flex flex-wrap items-center justify-between gap-2 pt-1';

    const shownAs = document.createElement('span');
    shownAs.className = 'text-[11px] text-obsidian/55 dark:text-white/55';
    shownAs.textContent = `Shown publicly as: ${String(rev.reviewer_name || 'KOVA Customer')}`;

    const actions = document.createElement('div');
    actions.className = 'flex flex-wrap items-center justify-end gap-2';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className =
      'px-3 py-1 rounded-full bg-white dark:bg-darkcard border border-black/10 dark:border-white/12 text-[11px] font-semibold hover:border-vermilion transition-colors';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      accountState.writingProductId = null;
      accountState.confirmDeleteReviewId = null;
      accountState.editingReviewId = rev.id;
      accountState.reviewRating = Math.min(5, Math.max(1, Math.round(safeNumber(rev.rating, 5))));
      accountState.reviewDraftComment = String(rev.comment || '');
      accountState.reviewNameMode = rev.anonymous
        ? 'anonymous'
        : rev.display_name
          ? 'custom'
          : 'profile';
      accountState.reviewCustomDisplayName = rev.display_name ? String(rev.display_name) : '';
      renderCustomerReviews();
      document.getElementById('account-review-comment')?.focus();
    });
    actions.appendChild(editBtn);

    if (accountState.confirmDeleteReviewId === rev.id) {
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.disabled = accountState.reviewDeleting;
      confirmBtn.className =
        'px-3 py-1 rounded-full bg-red-600 text-white text-[11px] font-semibold disabled:opacity-50';
      confirmBtn.textContent = accountState.reviewDeleting ? 'Deleting…' : 'Confirm Delete';
      confirmBtn.addEventListener('click', () => handleAccountReviewDelete(rev.id));

      const cancelDelBtn = document.createElement('button');
      cancelDelBtn.type = 'button';
      cancelDelBtn.disabled = accountState.reviewDeleting;
      cancelDelBtn.className =
        'px-2.5 py-1 rounded-full border border-black/12 dark:border-white/15 text-[11px] font-semibold';
      cancelDelBtn.textContent = 'Cancel';
      cancelDelBtn.addEventListener('click', () => {
        accountState.confirmDeleteReviewId = null;
        renderCustomerReviews();
      });
      actions.append(confirmBtn, cancelDelBtn);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className =
        'px-3 py-1 rounded-full border border-red-500/25 text-red-700 dark:text-red-300 text-[11px] font-semibold hover:bg-red-500/10 transition-colors';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => {
        accountState.confirmDeleteReviewId = rev.id;
        renderCustomerReviews();
      });
      actions.appendChild(delBtn);
    }

    bottomRow.append(shownAs, actions);
    card.append(header, commentP, bottomRow);
    wrapper.appendChild(card);
  }

  host.replaceChildren(wrapper);
}

async function loadCustomerReviews(user) {
  if (!supabase || !user) return;
  const errEl = document.getElementById('customer-reviews-error');
  setInlineAlert(errEl, '');
  accountState.reviewsLoading = true;
  renderCustomerReviews();

  try {
    let res = await supabase
      .from('reviews_with_verification')
      .select('id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at, updated_at, verified_purchase')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (
      res.error &&
      /reviews_with_verification|display_name|anonymous|42P01|42703|PGRST204|PGRST205/i.test(
        `${res.error.message || ''} ${res.error.code || ''}`
      )
    ) {
      res = await supabase
        .from('reviews')
        .select('id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (
        res.error &&
        /display_name|anonymous|42703|PGRST204/i.test(`${res.error.message || ''} ${res.error.code || ''}`)
      ) {
        res = await supabase
          .from('reviews')
          .select('id, product_id, user_id, reviewer_name, rating, comment, created_at')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });
      }
    }

    accountState.reviewsLoading = false;
    if (res.error) {
      setInlineAlert(errEl, 'Unable to load reviews. Ensure supabase/migration_v4.sql & migration_v4b.sql are applied.');
      accountState.reviews = [];
    } else {
      accountState.reviews = Array.isArray(res.data) ? res.data : [];
    }
  } catch (err) {
    console.error('[KOVA Account] loadCustomerReviews error:', err);
    accountState.reviewsLoading = false;
    setInlineAlert(errEl, 'Network error while loading reviews.');
  }

  renderCustomerReviews();
  renderOrderHistory();
}

async function handleAccountReviewSubmit({ productId, isEditing }) {
  if (!supabase || !accountState.user || accountState.reviewSubmitting) return;
  const errEl = document.getElementById('customer-reviews-error');
  const comment = String(accountState.reviewDraftComment || '').trim();
  const rating = Math.min(5, Math.max(1, Math.round(safeNumber(accountState.reviewRating, 5))));
  const checkedMode = document.querySelector('input[name="account-review-name-mode"]:checked')?.value;
  const nameMode =
    checkedMode === 'custom' || checkedMode === 'anonymous' || checkedMode === 'profile'
      ? checkedMode
      : accountState.reviewNameMode || 'profile';
  const customDisplayName = String(
    document.getElementById('account-review-display-name')?.value ?? accountState.reviewCustomDisplayName ?? ''
  ).trim();

  if (!comment) {
    setInlineAlert(errEl, 'Please enter a review comment.');
    document.getElementById('account-review-comment')?.focus();
    return;
  }

  if (nameMode === 'custom') {
    if (!customDisplayName) {
      setInlineAlert(errEl, 'Please enter a display name (or select Profile name / Anonymous).');
      document.getElementById('account-review-display-name')?.focus();
      return;
    }
    if (customDisplayName.length > 60) {
      setInlineAlert(errEl, 'Display name must be 60 characters or fewer.');
      document.getElementById('account-review-display-name')?.focus();
      return;
    }
  }

  const isAnonymous = nameMode === 'anonymous';
  const resolvedDisplayName = nameMode === 'custom' ? customDisplayName : null;

  setInlineAlert(errEl, '');
  accountState.reviewSubmitting = true;
  renderCustomerReviews();

  try {
    const fullSelectCols = 'id, product_id, user_id, reviewer_name, display_name, anonymous, rating, comment, created_at';
    const mutation = isEditing && accountState.editingReviewId
      ? supabase
          .from('reviews')
          .update({
            rating,
            comment,
            anonymous: isAnonymous,
            display_name: resolvedDisplayName,
          })
          .eq('id', accountState.editingReviewId)
          .eq('user_id', accountState.user.id)
          .select(fullSelectCols)
          .single()
      : supabase
          .from('reviews')
          .insert({
            product_id: productId,
            user_id: accountState.user.id,
            rating,
            comment,
            anonymous: isAnonymous,
            display_name: resolvedDisplayName,
          })
          .select(fullSelectCols)
          .single();

    let { error } = await mutation;

    if (
      error &&
      nameMode === 'profile' &&
      /display_name|anonymous|42703|PGRST204/i.test(`${error.message || ''} ${error.code || ''}`)
    ) {
      const legacySelectCols = 'id, product_id, user_id, reviewer_name, rating, comment, created_at';
      const fallbackRes = isEditing && accountState.editingReviewId
        ? await supabase
            .from('reviews')
            .update({ rating, comment })
            .eq('id', accountState.editingReviewId)
            .eq('user_id', accountState.user.id)
            .select(legacySelectCols)
            .single()
        : await supabase
            .from('reviews')
            .insert({
              product_id: productId,
              user_id: accountState.user.id,
              rating,
              comment,
            })
            .select(legacySelectCols)
            .single();
      error = fallbackRes.error;
    }

    if (error) {
      const isRlsDeny =
        error.code === '42501' || /row-level security|permission denied/i.test(String(error.message || ''));
      setInlineAlert(
        errEl,
        isRlsDeny
          ? 'Purchase required to review this product.'
          : (error.message || 'Could not save review.')
      );
      return;
    }

    accountState.writingProductId = null;
    accountState.editingReviewId = null;
    accountState.reviewDraftComment = '';
    accountState.reviewNameMode = 'profile';
    accountState.reviewCustomDisplayName = '';
    accountState.reviewRating = 5;
    showToast(isEditing ? 'Review updated' : 'Review submitted — thank you!');
    await loadCustomerReviews(accountState.user);
  } catch (err) {
    console.error('[KOVA Account] handleAccountReviewSubmit error:', err);
    setInlineAlert(errEl, 'Network error while saving review.');
  } finally {
    accountState.reviewSubmitting = false;
    renderCustomerReviews();
  }
}

async function handleAccountReviewDelete(reviewId) {
  if (!supabase || !accountState.user || !reviewId || accountState.reviewDeleting) return;
  const errEl = document.getElementById('customer-reviews-error');
  setInlineAlert(errEl, '');
  accountState.reviewDeleting = true;
  renderCustomerReviews();

  try {
    const { error } = await supabase
      .from('reviews')
      .delete()
      .eq('id', reviewId)
      .eq('user_id', accountState.user.id);
    if (error) {
      setInlineAlert(errEl, error.message || 'Failed to delete review.');
      return;
    }
    accountState.confirmDeleteReviewId = null;
    accountState.editingReviewId = null;
    showToast('Review deleted');
    await loadCustomerReviews(accountState.user);
  } catch (err) {
    console.error('[KOVA Account] handleAccountReviewDelete error:', err);
    setInlineAlert(errEl, 'Network error while deleting review.');
  } finally {
    accountState.reviewDeleting = false;
    renderCustomerReviews();
  }
}

async function loadOrderHistory(user) {
  if (!supabase || !user) return;
  const loadingEl = document.getElementById('orders-loading');
  const errorEl = document.getElementById('orders-error');
  const emptyEl = document.getElementById('orders-empty');
  const listEl = document.getElementById('orders-list');
  const guestSection = document.getElementById('guest-orders-section');

  setInlineAlert(errorEl, '');
  emptyEl?.classList.add('hidden');
  guestSection?.classList.add('hidden');
  loadingEl?.classList.remove('hidden');
  listEl?.replaceChildren();

  try {
    let { data, error } = await supabase
      .from('orders')
      .select(
        'order_number, created_at, total_usd, display_total, display_currency, exchange_rate_snapshot, status, payment_method, promo_code, subtotal_usd, discount_usd, shipping_usd, tracking_carrier, tracking_number, items_json'
      )
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error && /tracking_carrier|tracking_number|42703|PGRST204/i.test(`${error.message || ''} ${error.code || ''}`)) {
      const baseRes = await supabase
        .from('orders')
        .select(
          'order_number, created_at, total_usd, display_total, display_currency, exchange_rate_snapshot, status, payment_method, promo_code, subtotal_usd, discount_usd, shipping_usd, items_json'
        )
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });
      data = baseRes.data;
      error = baseRes.error;
    }

    loadingEl?.classList.add('hidden');

    if (error) {
      console.error('[KOVA Account] loadOrderHistory error:', error);
      setInlineAlert(
        errorEl,
        'Unable to load order history. Ensure supabase/migration_v3.sql has been applied.'
      );
      accountState.orders = [];
      accountState.guestOrders = [];
      renderOrderHistory();
      return;
    }

    accountState.orders = Array.isArray(data) ? data : [];

    // Fetch unlinked guest orders matching the verified email address (migration_v3.sql RPC)
    const isLocallyVerified = Boolean(user.email_confirmed_at || user.confirmed_at);
    accountState.emailVerified = isLocallyVerified;
    accountState.guestOrders = [];

    try {
      const { data: guestRes, error: guestErr } = await supabase.rpc('get_claimable_guest_orders');
      if (!guestErr && guestRes && typeof guestRes === 'object') {
        accountState.emailVerified = Boolean(guestRes.email_verified);
        const rawGuest = Array.isArray(guestRes.orders) ? guestRes.orders : [];
        const linkedNums = new Set(
          accountState.orders.map((o) => String(o.order_number || '').toUpperCase())
        );
        accountState.guestOrders = rawGuest.filter(
          (o) => !linkedNums.has(String(o?.order_number || '').toUpperCase())
        );
      }
    } catch {
      // Gracefully omit preview if get_claimable_guest_orders RPC is not installed yet
    }

    renderOrderHistory();
  } catch (err) {
    loadingEl?.classList.add('hidden');
    console.error('[KOVA Account] loadOrderHistory network error:', err);
    setInlineAlert(errorEl, 'Network error while fetching your orders.');
    accountState.orders = [];
    accountState.guestOrders = [];
    renderOrderHistory();
  }
}

async function handleClaimGuestOrders() {
  if (
    !supabase ||
    !accountState.user ||
    accountState.claimingGuestOrders ||
    !accountState.emailVerified ||
    accountState.guestOrders.length === 0
  ) {
    return;
  }

  const claimBtn = document.getElementById('claim-guest-orders-btn');
  const errorEl = document.getElementById('orders-error');
  accountState.claimingGuestOrders = true;
  setInlineAlert(errorEl, '');
  setButtonBusy(claimBtn, true, 'Linking orders…');

  try {
    const { data, error } = await supabase.rpc('claim_guest_orders');
    if (error) {
      setInlineAlert(errorEl, error.message || 'Could not link guest orders to your account.');
      showToast(error.message || 'Could not link guest orders', 'error');
      return;
    }

    const claimedCount = Math.max(0, Math.floor(safeNumber(data?.claimed_count, 0)));
    accountState.guestOrders = [];
    await loadOrderHistory(accountState.user);
    await loadCustomerReviews(accountState.user);
    showToast(
      claimedCount > 0
        ? `Linked ${claimedCount} guest order${claimedCount === 1 ? '' : 's'} to your account`
        : 'Matching guest orders are already linked'
    );
  } catch (err) {
    console.error('[KOVA Account] claim_guest_orders error:', err);
    setInlineAlert(errorEl, 'Network error while linking guest orders.');
  } finally {
    accountState.claimingGuestOrders = false;
    setButtonBusy(claimBtn, false, 'Link to My Account');
  }
}

// ===========================================================================
// Auth Session Handler
// ===========================================================================
function enqueueAuthState(session, eventName = '') {
  authQueue = authQueue
    .then(() => handleSessionChange(session, eventName))
    .catch((err) => {
      console.error('[KOVA Account] Auth state error:', err);
    });
  return authQueue;
}

async function handleSessionChange(session, eventName = '') {
  if (!session?.user) {
    accountState.user = null;
    accountState.profile = null;
    accountState.orders = [];
    accountState.guestOrders = [];
    accountState.reviews = [];
    accountState.writingProductId = null;
    accountState.editingReviewId = null;
    accountState.confirmDeleteReviewId = null;
    accountState.emailVerified = false;
    accountState.inRecoveryFlow = false;
    pendingUrlRecoveryCheck = false;
    loadedForUserId = null;
    renderCustomerReviews();
    setViewMode('auth');
    if (accountState.authTab === 'recovery') {
      switchAuthTab('signin');
    }
    const urlErrorMsg = readAuthErrorFromUrl();
    if (urlErrorMsg) {
      stripAuthParamsFromUrl();
      setInlineAlert(document.getElementById('auth-alert'), urlErrorMsg, 'error');
    }
    return;
  }

  if (eventName === 'PASSWORD_RECOVERY' || pendingUrlRecoveryCheck) {
    pendingUrlRecoveryCheck = false;
    accountState.inRecoveryFlow = true;
    accountState.user = session.user;
    stripAuthParamsFromUrl();
    setViewMode('auth');
    switchAuthTab('recovery');
    setInlineAlert(
      document.getElementById('auth-alert'),
      'Recovery link verified. Enter a new password (minimum 8 characters).',
      'success'
    );
    document.getElementById('recovery-password')?.focus();
    return;
  }

  if (accountState.inRecoveryFlow) {
    return;
  }

  accountState.user = session.user;
  stripAuthParamsFromUrl();
  setViewMode('dashboard');

  if (loadedForUserId === session.user.id) {
    return;
  }

  loadedForUserId = session.user.id;
  populateProfileForm();
  await Promise.all([loadCustomerProfile(session.user), loadOrderHistory(session.user)]);
  await loadCustomerReviews(session.user);
}

// ===========================================================================
// Form & Button Event Handlers
// ===========================================================================
async function handleSignInSubmit(e) {
  e.preventDefault();
  if (!isSupabaseConfigured || !supabase) {
    showToast('Configure Supabase in js/config.js first', 'error');
    return;
  }

  const alertEl = document.getElementById('auth-alert');
  const emailInput = document.getElementById('signin-email');
  const passwordInput = document.getElementById('signin-password');
  const submitBtn = document.getElementById('signin-submit-btn');

  const email = normalizeEmail(emailInput?.value || '');
  const password = passwordInput?.value || '';

  if (!isValidEmail(email)) {
    setInlineAlert(alertEl, 'Please enter a valid email address.');
    emailInput?.focus();
    return;
  }
  if (!password) {
    setInlineAlert(alertEl, 'Please enter your password.');
    passwordInput?.focus();
    return;
  }

  setInlineAlert(alertEl, '');
  setButtonBusy(submitBtn, true, 'Signing in…');

  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setInlineAlert(alertEl, error.message || 'Invalid email or password.');
      return;
    }

    if (passwordInput) passwordInput.value = '';
    showToast('Signed in to your KOVA account');
    await enqueueAuthState(data?.session || null);
  } catch (err) {
    console.error('[KOVA Account] signInWithPassword error:', err);
    setInlineAlert(alertEl, 'Network error while signing in. Please try again.');
  } finally {
    setButtonBusy(submitBtn, false, 'Sign In');
  }
}

async function handleSignUpSubmit(e) {
  e.preventDefault();
  if (!isSupabaseConfigured || !supabase) {
    showToast('Configure Supabase in js/config.js first', 'error');
    return;
  }

  const alertEl = document.getElementById('auth-alert');
  const nameInput = document.getElementById('signup-name');
  const emailInput = document.getElementById('signup-email');
  const passwordInput = document.getElementById('signup-password');
  const confirmInput = document.getElementById('signup-password-confirm');
  const submitBtn = document.getElementById('signup-submit-btn');

  const fullName = String(nameInput?.value || '').trim();
  const email = normalizeEmail(emailInput?.value || '');
  const password = passwordInput?.value || '';
  const confirmPassword = confirmInput?.value || '';

  if (!fullName) {
    setInlineAlert(alertEl, 'Please enter your full name.');
    nameInput?.focus();
    return;
  }
  if (!isValidEmail(email)) {
    setInlineAlert(alertEl, 'Please enter a valid email address.');
    emailInput?.focus();
    return;
  }
  if (password.length < MIN_CUSTOMER_PASSWORD_LENGTH) {
    setInlineAlert(alertEl, `Password must be at least ${MIN_CUSTOMER_PASSWORD_LENGTH} characters.`);
    passwordInput?.focus();
    return;
  }
  if (password !== confirmPassword) {
    setInlineAlert(alertEl, 'Passwords do not match.');
    confirmInput?.focus();
    return;
  }

  setInlineAlert(alertEl, '');
  setButtonBusy(submitBtn, true, 'Creating account…');

  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: getCleanAccountUrl(),
      },
    });

    if (error) {
      setInlineAlert(alertEl, error.message || 'Could not create account.');
      return;
    }

    if (passwordInput) passwordInput.value = '';
    if (confirmInput) confirmInput.value = '';

    // Supabase returns empty identities when email already exists and confirmation is enabled
    if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) {
      setInlineAlert(alertEl, 'An account with this email already exists. Try signing in instead.');
      return;
    }

    if (data?.session) {
      showToast('Account created and signed in!');
      await enqueueAuthState(data.session);
      return;
    }

    setInlineAlert(
      alertEl,
      'Account created! Check your email inbox to confirm your address before signing in.',
      'success'
    );
    showToast('Verification email sent');
  } catch (err) {
    console.error('[KOVA Account] signUp error:', err);
    setInlineAlert(alertEl, 'Network error while creating account. Please try again.');
  } finally {
    setButtonBusy(submitBtn, false, 'Create Account');
  }
}

async function handleForgotSubmit(e) {
  e.preventDefault();
  if (!isSupabaseConfigured || !supabase) {
    showToast('Configure Supabase in js/config.js first', 'error');
    return;
  }

  const alertEl = document.getElementById('auth-alert');
  const emailInput = document.getElementById('forgot-email');
  const submitBtn = document.getElementById('forgot-submit-btn');
  const email = normalizeEmail(emailInput?.value || '');

  if (!isValidEmail(email)) {
    setInlineAlert(alertEl, 'Please enter a valid email address.');
    emailInput?.focus();
    return;
  }

  setInlineAlert(alertEl, '');
  setButtonBusy(submitBtn, true, 'Sending…');

  try {
    const redirectTo = getCleanAccountUrl();
    const { error } = await supabase.auth.resetPasswordForEmail(
      email,
      redirectTo ? { redirectTo } : undefined
    );
    if (error) {
      setInlineAlert(alertEl, error.message || 'Unable to send password recovery email.');
      return;
    }

    setInlineAlert(
      alertEl,
      'If an account matches that email address, a password reset link has been sent.',
      'success'
    );
    showToast('Password reset link sent');
  } catch (err) {
    console.error('[KOVA Account] resetPasswordForEmail error:', err);
    setInlineAlert(alertEl, 'Network error while sending reset email. Please try again.');
  } finally {
    setButtonBusy(submitBtn, false, 'Send Recovery Link');
  }
}

async function handleRecoverySubmit(e) {
  e.preventDefault();
  if (!isSupabaseConfigured || !supabase) {
    showToast('Configure Supabase in js/config.js first', 'error');
    return;
  }

  const alertEl = document.getElementById('auth-alert');
  const pwInput = document.getElementById('recovery-password');
  const confirmInput = document.getElementById('recovery-password-confirm');
  const submitBtn = document.getElementById('recovery-submit-btn');

  const password = pwInput?.value || '';
  const confirmPassword = confirmInput?.value || '';

  if (password.length < MIN_CUSTOMER_PASSWORD_LENGTH) {
    setInlineAlert(
      alertEl,
      `New password must be at least ${MIN_CUSTOMER_PASSWORD_LENGTH} characters.`
    );
    pwInput?.focus();
    return;
  }
  if (password !== confirmPassword) {
    setInlineAlert(alertEl, 'Passwords do not match.');
    confirmInput?.focus();
    return;
  }

  setInlineAlert(alertEl, '');
  setButtonBusy(submitBtn, true, 'Updating password…');

  try {
    const { data, error } = await supabase.auth.updateUser({ password });
    if (error) {
      setInlineAlert(alertEl, error.message || 'Could not update password.');
      return;
    }

    if (pwInput) pwInput.value = '';
    if (confirmInput) confirmInput.value = '';
    accountState.inRecoveryFlow = false;
    pendingUrlRecoveryCheck = false;
    loadedForUserId = null;

    showToast('Password updated successfully');
    const nextUser = data?.user || accountState.user;
    await enqueueAuthState(nextUser ? { user: nextUser } : null, 'USER_UPDATED');
  } catch (err) {
    console.error('[KOVA Account] updateUser password error:', err);
    setInlineAlert(alertEl, 'Network error while updating password. Please try again.');
  } finally {
    setButtonBusy(submitBtn, false, 'Update Password & Continue');
  }
}

async function handleSignOut(triggerBtn) {
  if (!supabase) return;
  setButtonBusy(triggerBtn, true, 'Signing out…');
  try {
    const { error } = await supabase.auth.signOut();
    if (error) {
      showToast(error.message || 'Could not sign out', 'error');
      return;
    }
    await enqueueAuthState(null);
    switchAuthTab('signin');
    showToast('Signed out');
  } catch (err) {
    console.error('[KOVA Account] signOut error:', err);
    showToast('Network error while signing out', 'error');
  } finally {
    setButtonBusy(triggerBtn, false, 'Sign Out');
  }
}

async function handleProfileSave(e) {
  e.preventDefault();
  if (!supabase || !accountState.user) return;

  const alertEl = document.getElementById('profile-alert');
  const nameInput = document.getElementById('profile-full-name');
  const phoneInput = document.getElementById('profile-phone');
  const addressInput = document.getElementById('profile-address');
  const cityInput = document.getElementById('profile-city');
  const stateInput = document.getElementById('profile-state');
  const postalInput = document.getElementById('profile-postal');
  const countryInput = document.getElementById('profile-country');
  const submitBtn = document.getElementById('profile-submit-btn');

  const fullName = String(nameInput?.value || '').trim();
  const phone = String(phoneInput?.value || '').trim();
  const address = String(addressInput?.value || '').trim();
  const city = String(cityInput?.value || '').trim();
  const stateName = String(stateInput?.value || '').trim();
  const postal = String(postalInput?.value || '').trim();
  const country = String(countryInput?.value || '').trim();

  if (!fullName) {
    setInlineAlert(alertEl, 'Full name is required.');
    nameInput?.focus();
    return;
  }
  if (phone && !isValidPhone(phone)) {
    setInlineAlert(alertEl, 'Enter a valid phone number or leave it blank.');
    phoneInput?.focus();
    return;
  }

  const isIndia = isIndiaShippingCountry(country);
  const addressFields = [
    { label: 'street address', value: address, input: addressInput },
    { label: 'city', value: city, input: cityInput },
    ...(isIndia ? [{ label: 'state', value: stateName, input: stateInput }] : []),
    { label: isIndia ? 'PIN code' : 'postal code', value: postal, input: postalInput },
    { label: 'country', value: country, input: countryInput },
  ];
  const filledAddressFields = [
    ...addressFields,
    ...(!isIndia ? [{ label: 'state', value: stateName, input: stateInput }] : []),
  ].filter((f) => f.value.length > 0);
  const missingAddressFields = addressFields.filter((f) => f.value.length === 0);

  if (filledAddressFields.length > 0 && missingAddressFields.length > 0) {
    const missingNames = missingAddressFields.map((f) => f.label).join(', ');
    setInlineAlert(
      alertEl,
      `Please enter a complete shipping address (${missingNames} required), or clear all address fields.`
    );
    missingAddressFields[0].input?.focus();
    return;
  }

  if (filledAddressFields.length > 0 && isIndia && !isValidIndianPin(postal)) {
    setInlineAlert(alertEl, 'Enter a valid 6-digit Indian PIN code (e.g., 400050).');
    postalInput?.focus();
    return;
  }

  const defaultAddress =
    filledAddressFields.length === 0 ? {} : { address, city, state: stateName, postal, country };
  setInlineAlert(alertEl, '');
  setButtonBusy(submitBtn, true, 'Saving…');

  try {
    const { data, error } = await supabase
      .from('customer_profiles')
      .update({
        full_name: fullName,
        phone: phone || null,
        default_address: defaultAddress,
      })
      .eq('user_id', accountState.user.id)
      .select('id, user_id, full_name, phone, default_address, updated_at')
      .single();

    if (error) {
      console.error('[KOVA Account] profile update error:', error);
      setInlineAlert(alertEl, error.message || 'Could not update profile.');
      return;
    }

    accountState.profile = data;
    populateProfileForm();
    setInlineAlert(alertEl, 'Profile and default shipping address saved.', 'success');
    showToast('Profile saved');
  } catch (err) {
    console.error('[KOVA Account] profile update network error:', err);
    setInlineAlert(alertEl, 'Network error while saving profile.');
  } finally {
    setButtonBusy(submitBtn, false, 'Save Profile & Address');
  }
}

function bindEvents() {
  document.getElementById('account-theme-btn')?.addEventListener('click', () => {
    const next = accountState.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    showToast(`${next === 'dark' ? 'Dark' : 'Light'} mode enabled`);
  });

  document.getElementById('tab-signin')?.addEventListener('click', () => switchAuthTab('signin'));
  document.getElementById('tab-signup')?.addEventListener('click', () => switchAuthTab('signup'));
  document.getElementById('show-forgot-btn')?.addEventListener('click', () => {
    const signinEmail = normalizeEmail(document.getElementById('signin-email')?.value || '');
    const forgotEmailInput = document.getElementById('forgot-email');
    if (forgotEmailInput && signinEmail && !forgotEmailInput.value) {
      forgotEmailInput.value = signinEmail;
    }
    switchAuthTab('forgot');
    forgotEmailInput?.focus();
  });
  document.getElementById('back-to-signin-btn')?.addEventListener('click', () => switchAuthTab('signin'));
  document.getElementById('recovery-cancel-btn')?.addEventListener('click', async () => {
    accountState.inRecoveryFlow = false;
    pendingUrlRecoveryCheck = false;
    if (supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Proceed back to Sign In
      }
    }
    switchAuthTab('signin');
  });

  document.getElementById('signin-form')?.addEventListener('submit', handleSignInSubmit);
  document.getElementById('signup-form')?.addEventListener('submit', handleSignUpSubmit);
  document.getElementById('forgot-form')?.addEventListener('submit', handleForgotSubmit);
  document.getElementById('recovery-form')?.addEventListener('submit', handleRecoverySubmit);
  document.getElementById('profile-form')?.addEventListener('submit', handleProfileSave);
  document.getElementById('claim-guest-orders-btn')?.addEventListener('click', handleClaimGuestOrders);

  const headerSignoutBtn = document.getElementById('header-signout-btn');
  const dashboardSignoutBtn = document.getElementById('dashboard-signout-btn');
  headerSignoutBtn?.addEventListener('click', () => handleSignOut(headerSignoutBtn));
  dashboardSignoutBtn?.addEventListener('click', () => handleSignOut(dashboardSignoutBtn));

  document.getElementById('refresh-orders-btn')?.addEventListener('click', async () => {
    if (!accountState.user) return;
    const btn = document.getElementById('refresh-orders-btn');
    setButtonBusy(btn, true, 'Refreshing…');
    try {
      await loadOrderHistory(accountState.user);
      await loadCustomerReviews(accountState.user);
      showToast('Order history updated');
    } finally {
      setButtonBusy(btn, false, 'Refresh');
    }
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'kova_theme') {
      applyTheme(resolveInitialTheme());
    } else if (e.key === 'kova_currency') {
      accountState.currency = resolveInitialCurrency();
      syncCurrencyUI();
    }
  });
}

// ===========================================================================
// Boot Sequence
// ===========================================================================
function hasRecoveryUrlHint() {
  try {
    const hash = String(window.location.hash || '');
    const typeParam = new URLSearchParams(window.location.search || '').get('type') || '';
    return /type=recovery/i.test(hash) || typeParam.toLowerCase() === 'recovery';
  } catch {
    return false;
  }
}

async function initAccountPage() {
  applyTheme(accountState.theme);
  syncCurrencyUI();
  populateCountryDatalist();
  bindEvents();

  if (!isSupabaseConfigured || !supabase) {
    document.getElementById('account-config-warning')?.classList.remove('hidden');
    ['signin-submit-btn', 'signup-submit-btn', 'forgot-submit-btn', 'recovery-submit-btn'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = true;
    });
    setViewMode('auth');
    return;
  }

  pendingUrlRecoveryCheck = hasRecoveryUrlHint();
  setViewMode('checking');

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      enqueueAuthState(null, event);
      return;
    }
    enqueueAuthState(session || null, event);
  });

  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      console.error('[KOVA Account] getSession error:', error);
    }
    await enqueueAuthState(data?.session || null);
  } catch (err) {
    console.error('[KOVA Account] init session error:', err);
    setViewMode('auth');
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initAccountPage);
} else {
  void initAccountPage();
}
