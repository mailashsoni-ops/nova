/**
 * ============================================================================
 * [C1] SECURITY NOTICE — KOVA ADMIN CONTROLLER
 * This module runs inside a static GitHub Pages file (admin.html) and contains
 * ZERO secrets, ZERO client-side admin passwords, and ZERO localStorage auth
 * bypasses. All authorization is strictly enforced on Supabase via:
 *   - Supabase Auth JWT sessions (no public signup flow)
 *   - public.is_admin() SECURITY DEFINER RPC check against public.admin_users
 *   - Postgres Row-Level Security (RLS), Storage policies, and triggers
 * ============================================================================
 */

import { CATEGORIES, ORDER_STATUS_META, SITE_CONFIG, SUPABASE_URL } from './config.js';
import { initAdminV2 } from './admin-v2.js';
import { createSupabaseClient, isSupabaseConfigured } from './supabase-client.js';
import {
  bindImageFallbacks,
  compressImageToWebP,
  createFocusTrap,
  debounce,
  escapeHtml,
  formatDisplayAmount,
  formatMoney,
  formatOrderDate,
  getVariantCompareAtPriceUsd,
  getVariantSavingsPercent,
  isValidEmail,
  lockBodyScroll,
  normalizeEmail,
  resetBodyScrollLock,
  roundMoney,
  safeNumber,
  sanitizeHexColor,
  sanitizeImageUrl,
  unlockBodyScroll,
} from './utils.js';

const adminClient = createSupabaseClient({ persistSession: true });

const ORDER_STATUSES = ['pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded'];

const state = {
  user: null,
  isAdmin: false,
  inRecoveryFlow: false,
  activeTab: 'products',
  products: [],
  orders: [],
  promos: [],
  siteConfig: { ...SITE_CONFIG },
  filters: {
    productSearch: '',
    productMode: 'all',
    orderStatus: 'all',
    orderSearch: '',
  },
  expandedOrderIds: new Set(),
  slugManuallyEdited: false,
  modalVariants: [],
  pendingDeleteProduct: null,
  pendingDeletePromo: null,
  pendingModalImageUpload: null,
  isUploadingImage: false,
  isSavingProduct: false,
  busyIds: new Set(),
};

const modalTraps = {
  product: null,
  deleteProduct: null,
  deletePromo: null,
};
let activeModalKey = null;
let loadedForUserId = null;
let authQueue = Promise.resolve();
let pendingAuthAlert = null;
let adminRealtimeChannel = null;
let adminV2 = null;

// ===========================================================================
// Toast, Spinner & Error Helpers ([C7] & HARD RULE 4)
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
  }, 3200);
}

function setInlineAlert(el, message, tone = 'error') {
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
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
    el.classList.add('bg-emerald-500/10', 'border', 'border-emerald-500/25', 'text-emerald-700', 'dark:text-emerald-300');
  } else {
    el.classList.add('bg-red-500/10', 'border', 'border-red-500/25', 'text-red-700', 'dark:text-red-300');
  }
}

function setButtonBusy(btn, busy, busyLabel = 'Working…') {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.origHtml) {
      btn.dataset.origHtml = btn.innerHTML;
    }
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="admin-spinner" aria-hidden="true"></span><span>${escapeHtml(busyLabel)}</span>`;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

function mapSupabaseError(err, fallback = 'Operation failed.') {
  if (!err) return fallback;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  if (code === '23505') {
    if (/slug/i.test(msg)) return 'A product with that slug already exists.';
    if (/product_variants_sku/i.test(msg)) return 'A product variant with that SKU already exists.';
    if (/sku/i.test(msg)) return 'A product with that SKU already exists.';
    if (/promo_codes/i.test(msg) || /code/i.test(msg)) return 'That promo code already exists.';
    return 'A duplicate value already exists.';
  }
  if (code === '23514') {
    if (/image_url/i.test(msg)) {
      return 'Product and variation image URLs must start with https:// (max 2048 characters, no spaces).';
    }
    return 'Input violates a database validation rule (check prices, stock, or dates).';
  }
  if (code === '42501') {
    return msg || 'Permission denied or immutable field modified.';
  }
  return msg || fallback;
}

// ===========================================================================
// Theme Toggle (Shared kova_theme key with Storefront)
// ===========================================================================
function applyTheme(nextTheme = null) {
  let theme = nextTheme;
  if (!theme) {
    try {
      const saved = localStorage.getItem('kova_theme');
      theme = saved === 'dark' || saved === 'light'
        ? saved
        : (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } catch {
      theme = 'light';
    }
  } else {
    try {
      localStorage.setItem('kova_theme', theme);
    } catch {
      // Ignore storage failures
    }
  }

  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0A0A0C' : '#F7F7F5');
  const adminThemeBtn = document.getElementById('admin-theme-btn');
  if (adminThemeBtn) adminThemeBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
}

function toggleTheme() {
  const isDark = document.documentElement.classList.contains('dark');
  applyTheme(isDark ? 'light' : 'dark');
}

// ===========================================================================
// Formatting & Input Conversion Helpers
// ===========================================================================
function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toLocalDateTimeInputValue(isoString) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInputValue(localVal) {
  const trimmed = String(localVal || '').trim();
  if (!trimmed) return null;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString();
}

function extractOwnedProductImagePath(imageUrl) {
  if (!imageUrl || !SUPABASE_URL) return null;
  try {
    const baseOrigin = new URL(SUPABASE_URL).origin;
    const parsed = new URL(imageUrl);
    if (parsed.origin !== baseOrigin) return null;
    const prefix = '/storage/v1/object/public/product-images/';
    if (!parsed.pathname.startsWith(prefix)) return null;
    const path = decodeURIComponent(parsed.pathname.slice(prefix.length));
    return path || null;
  } catch {
    return null;
  }
}

async function removeStoragePathsSafe(paths) {
  if (!adminClient || !Array.isArray(paths) || paths.length === 0) return;
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return;
  try {
    const { error } = await adminClient.storage.from('product-images').remove(unique);
    if (error) {
      console.warn('[KOVA Admin] Failed to clean up old storage object:', error.message || error);
    }
  } catch (err) {
    console.warn('[KOVA Admin] Storage cleanup warning:', err);
  }
}

function formatDateTimeShort(isoString) {
  if (!isoString) return '—';
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '—';
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseColorsText(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line) => {
    const [rawName, rawHex] = line.split('|').map((part) => part.trim());
    return {
      name: rawName || 'Standard',
      hex: sanitizeHexColor(rawHex || '#18181B'),
    };
  });
}

function serializeColorsText(colors) {
  if (!Array.isArray(colors) || colors.length === 0) return '';
  return colors
    .map((c) => `${String(c?.name || 'Standard').trim()} | ${sanitizeHexColor(c?.hex || '#18181B')}`)
    .join('\n');
}

function parseLineList(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

// ===========================================================================
// Auth UI & Session Guard ([C2])
// ===========================================================================
function setAuthViewMode(mode) {
  const loginForm = document.getElementById('login-form');
  const forgotForm = document.getElementById('forgot-form');
  const recoveryForm = document.getElementById('recovery-form');
  const checking = document.getElementById('auth-checking');

  loginForm?.classList.toggle('hidden', mode !== 'login');
  forgotForm?.classList.toggle('hidden', mode !== 'forgot');
  recoveryForm?.classList.toggle('hidden', mode !== 'recovery');
  checking?.classList.toggle('hidden', mode !== 'checking');
}

function showAuthGate(mode = 'login', alertMsg = '', alertTone = 'error') {
  document.getElementById('admin-view')?.classList.add('hidden');
  document.getElementById('auth-view')?.classList.remove('hidden');
  setAuthViewMode(mode);
  setInlineAlert(document.getElementById('auth-alert'), alertMsg, alertTone);
  closeAllModals();
}

function showAdminWorkspace(user) {
  document.getElementById('auth-view')?.classList.add('hidden');
  document.getElementById('admin-view')?.classList.remove('hidden');
  const emailEl = document.getElementById('admin-user-email');
  if (emailEl) emailEl.textContent = user?.email || '';
}

async function checkIsAdminRpc() {
  if (!adminClient) return false;
  try {
    const { data, error } = await adminClient.rpc('is_admin');
    if (error) {
      console.error('[KOVA Admin] is_admin() RPC error:', error.code || error.message);
      return false;
    }
    return data === true;
  } catch (err) {
    console.error('[KOVA Admin] is_admin() network error:', err);
    return false;
  }
}

function stopAdminRealtime() {
  if (adminRealtimeChannel && adminClient && typeof adminClient.removeChannel === 'function') {
    try {
      adminClient.removeChannel(adminRealtimeChannel);
    } catch {
      // Ignore cleanup errors
    }
  }
  adminRealtimeChannel = null;
}

function startAdminRealtime() {
  if (!adminClient || !state.isAdmin || typeof adminClient.channel !== 'function') return;
  stopAdminRealtime();

  const debouncedOrdersSync = debounce(async () => {
    if (!state.isAdmin) return;
    try {
      await Promise.all([loadAdminOrders(), adminV2?.loadServerMetrics?.()]);
      renderKpis();
      renderTabCounts();
      renderOrderStatusPills();
      renderOrdersTable();
    } catch (err) {
      console.warn('[KOVA Admin] Realtime orders sync warning:', err);
    }
  }, 500);

  const debouncedProductsSync = debounce(async () => {
    if (!state.isAdmin) return;
    try {
      await Promise.all([loadAdminProducts(), adminV2?.loadServerMetrics?.()]);
      renderKpis();
      renderTabCounts();
      renderProductsTable();
    } catch (err) {
      console.warn('[KOVA Admin] Realtime products sync warning:', err);
    }
  }, 500);

  try {
    adminRealtimeChannel = adminClient
      .channel('kova-admin-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders' },
        () => debouncedOrdersSync()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'products' },
        () => debouncedProductsSync()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'product_variants' },
        () => debouncedProductsSync()
      )
      .subscribe();
  } catch (err) {
    console.warn('[KOVA Admin] Realtime subscription unavailable:', err);
  }
}

function clearWorkspaceData() {
  stopAdminRealtime();
  state.user = null;
  state.isAdmin = false;
  state.products = [];
  state.orders = [];
  state.promos = [];
  state.expandedOrderIds.clear();
  loadedForUserId = null;
}

function enqueueAuthHandling(session, eventName = '') {
  authQueue = authQueue
    .then(() => handleAuthenticatedSession(session, eventName))
    .catch((err) => {
      console.error('[KOVA Admin] Auth state error:', err);
    });
  return authQueue;
}

async function handleAuthenticatedSession(session, eventName = '') {
  if (!session?.user) {
    clearWorkspaceData();
    state.inRecoveryFlow = false;

    const queuedAlert = pendingAuthAlert;
    pendingAuthAlert = null;
    if (queuedAlert) {
      showAuthGate('login', queuedAlert.message, queuedAlert.tone);
      return;
    }

    // Preserve any active error banner (e.g. non-admin forced sign-out) across SIGNED_OUT
    const authAlertEl = document.getElementById('auth-alert');
    const isErrorVisible =
      authAlertEl &&
      !authAlertEl.classList.contains('hidden') &&
      authAlertEl.classList.contains('text-red-700');
    const preservedMsg = isErrorVisible ? authAlertEl.textContent : '';
    showAuthGate('login', preservedMsg, 'error');
    return;
  }

  if (eventName === 'PASSWORD_RECOVERY') {
    state.inRecoveryFlow = true;
    const isAdmin = await checkIsAdminRpc();
    if (!isAdmin) {
      pendingAuthAlert = { message: 'Access denied: not an admin account.', tone: 'error' };
      await adminClient.auth.signOut();
      clearWorkspaceData();
      state.inRecoveryFlow = false;
      showAuthGate('login', 'Access denied: not an admin account.', 'error');
      return;
    }
    state.user = session.user;
    state.isAdmin = true;
    stripAuthHashFromUrl();
    showAuthGate('recovery', 'Recovery verified. Choose your new admin password.', 'success');
    return;
  }

  if (state.inRecoveryFlow) {
    return;
  }

  if (loadedForUserId === session.user.id && state.isAdmin) {
    showAdminWorkspace(session.user);
    return;
  }

  showAuthGate('checking');
  const isAdmin = await checkIsAdminRpc();
  if (!isAdmin) {
    pendingAuthAlert = { message: 'Access denied: not an admin account.', tone: 'error' };
    await adminClient.auth.signOut();
    clearWorkspaceData();
    showAuthGate('login', 'Access denied: not an admin account.', 'error');
    return;
  }

  pendingAuthAlert = null;
  state.user = session.user;
  state.isAdmin = true;
  loadedForUserId = session.user.id;
  showAdminWorkspace(session.user);
  await refreshAllAdminData();
  startAdminRealtime();
}

function stripAuthHashFromUrl() {
  try {
    if (window.location.hash && window.history?.replaceState) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  } catch {
    // Ignore history restrictions
  }
}

// ===========================================================================
// Data Loading (Products, Orders, Promos, Site Config)
// ===========================================================================
async function loadAdminProducts() {
  let { data, error } = await adminClient
    .from('products')
    .select('*, product_variants(id, product_id, color, option, price_usd, compare_at_price_usd, image_url, stock, sku)')
    .order('sku', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false });

  if (error && /compare_at_price_usd|image_url|42703|PGRST204/i.test(`${error.message || ''} ${error.code || ''}`)) {
    const baseVarRes = await adminClient
      .from('products')
      .select('*, product_variants(id, product_id, color, option, price_usd, stock, sku)')
      .order('sku', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false });
    data = baseVarRes.data;
    error = baseVarRes.error;
  }

  if (error && /product_variants|relationship|PGRST200|42P01/i.test(`${error.message || ''} ${error.code || ''}`)) {
    const fallbackRes = await adminClient
      .from('products')
      .select('*')
      .order('sku', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false });
    data = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) throw error;
  state.products = Array.isArray(data) ? data : [];
}

async function loadAdminOrders() {
  if (adminV2) {
    await adminV2.loadPaginatedOrders();
    return;
  }
  const { data, error } = await adminClient
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  state.orders = Array.isArray(data) ? data : [];
}

async function loadAdminPromos() {
  const { data, error } = await adminClient
    .from('promo_codes')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  state.promos = Array.isArray(data) ? data : [];
}

async function loadAdminSiteConfig() {
  const { data, error } = await adminClient
    .from('site_config')
    .select('*')
    .eq('id', 1)
    .limit(1);
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : null;
  if (row) {
    state.siteConfig = { ...SITE_CONFIG, ...row };
  }
}

async function refreshAllAdminData({ notify = false } = {}) {
  if (!adminClient || !state.isAdmin) return;
  const refreshBtn = document.getElementById('admin-refresh-btn');
  setButtonBusy(refreshBtn, true, 'Syncing…');

  try {
    await Promise.all([
      loadAdminProducts(),
      loadAdminOrders(),
      loadAdminPromos(),
      loadAdminSiteConfig(),
      adminV2?.loadServerMetrics?.(),
      adminV2?.loadAudienceData?.(),
    ]);
    renderAllSections();
    await adminV2?.loadReviews();
    if (notify) showToast('Dashboard data synced');
  } catch (err) {
    console.error('[KOVA Admin] Refresh failed:', err);
    showToast(mapSupabaseError(err, 'Failed to sync dashboard data.'), 'error');
  } finally {
    setButtonBusy(refreshBtn, false);
  }
}

// ===========================================================================
// Renderers: KPIs, Tabs, Products, Orders, Promos, Site Config
// ===========================================================================
function renderAllSections() {
  renderKpis();
  renderTabCounts();
  renderProductsTable();
  renderOrderStatusPills();
  renderOrdersTable();
  renderPromosTable();
  populateSiteConfigForm();
}

function renderKpis() {
  if (adminV2?.applyServerMetricsToUI?.()) return;
  const totalOrders = state.orders.length;
  const pendingOrders = state.orders.filter((o) => o.status === 'pending').length;
  const deliveredOrders = state.orders.filter((o) => o.status === 'delivered').length;
  const revenueUsd = roundMoney(
    state.orders
      .filter((o) => o.status !== 'cancelled' && o.status !== 'refunded')
      .reduce((sum, o) => sum + safeNumber(o.total_usd, 0), 0)
  );
  const lowStockCount = state.products.filter(
    (p) => p.active !== false && safeNumber(p.stock, 0) <= 5
  ).length;

  const totalEl = document.getElementById('kpi-total-orders');
  const subEl = document.getElementById('kpi-orders-sub');
  const pendingEl = document.getElementById('kpi-pending-orders');
  const revEl = document.getElementById('kpi-revenue-usd');
  const lowEl = document.getElementById('kpi-low-stock');

  if (totalEl) totalEl.textContent = String(totalOrders);
  if (subEl) subEl.textContent = `${deliveredOrders} delivered`;
  if (pendingEl) pendingEl.textContent = String(pendingOrders);
  if (revEl) revEl.textContent = formatMoney(revenueUsd, 'INR', state.siteConfig.usd_to_inr);
  if (lowEl) lowEl.textContent = String(lowStockCount);
}

function renderTabCounts() {
  const pEl = document.getElementById('tab-count-products');
  const oEl = document.getElementById('tab-count-orders');
  const prEl = document.getElementById('tab-count-promos');
  if (pEl) pEl.textContent = String(state.products.length);
  if (oEl) oEl.textContent = String(state.orders.length);
  if (prEl) prEl.textContent = String(state.promos.length);
  adminV2?.applyServerMetricsToUI?.();
}

function switchTab(tabKey) {
  state.activeTab = tabKey;
  document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabKey;
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.classList.toggle('bg-obsidian', active);
    btn.classList.toggle('dark:bg-white', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('dark:text-obsidian', active);
    btn.classList.toggle('bg-white', !active);
    btn.classList.toggle('dark:bg-darkcard', !active);
    btn.classList.toggle('border', !active);
    btn.classList.toggle('border-black/10', !active);
    btn.classList.toggle('dark:border-white/10', !active);
    btn.classList.toggle('text-obsidian/70', !active);
    btn.classList.toggle('dark:text-white/70', !active);
  });

  ['products', 'orders', 'promos', 'config', 'reviews', 'audience'].forEach((key) => {
    document.getElementById(`panel-${key}`)?.classList.toggle('hidden', key !== tabKey);
  });
  adminV2?.onTabSwitch(tabKey);
}

function getFilteredProducts() {
  const q = state.filters.productSearch.trim().toLowerCase();
  const mode = state.filters.productMode;

  return state.products.filter((p) => {
    const stock = safeNumber(p.stock, 0);
    if (mode === 'active' && p.active === false) return false;
    if (mode === 'inactive' && p.active !== false) return false;
    if (mode === 'low-stock' && (p.active === false || stock > 5)) return false;
    if (mode === 'out-of-stock' && stock !== 0) return false;

    if (q) {
      const hay = `${p.title || ''} ${p.sku || ''} ${p.slug || ''} ${p.category || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderProductsTable() {
  const tbody = document.getElementById('products-table-body');
  if (!tbody) return;

  const list = getFilteredProducts();
  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="text-center py-12 text-xs text-obsidian/60 dark:text-white/60">
          No products match your current filter.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = list
    .map((p) => {
      const stock = Math.max(0, Math.floor(safeNumber(p.stock, 0)));
      const imgUrl = sanitizeImageUrl(p.image_url);
      const isBusy = state.busyIds.has(`prod:${p.id}`);
      const stockBadge =
        stock === 0
          ? '<span class="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold bg-red-500/15 text-red-700 dark:text-red-300">Out (0)</span>'
          : stock <= 5
            ? `<span class="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300">Low (${stock})</span>`
            : `<span class="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">${stock}</span>`;

      const variants = Array.isArray(p.product_variants) ? p.product_variants : [];
      let priceCellHtml = '';
      let saleCell = '<span class="font-mono text-obsidian/60 dark:text-white/60">—</span>';

      if (variants.length > 0) {
        const prices = variants.map((v) => roundMoney(safeNumber(v.price_usd, 0)));
        const minPrice = Math.min(...prices);
        const maxPrice = Math.max(...prices);
        priceCellHtml =
          maxPrice > minPrice
            ? `${escapeHtml(formatMoney(minPrice, 'INR', state.siteConfig.usd_to_inr))} – ${escapeHtml(formatMoney(maxPrice, 'INR', state.siteConfig.usd_to_inr))}`
            : escapeHtml(formatMoney(minPrice, 'INR', state.siteConfig.usd_to_inr));

        const discounted = variants
          .map((v) => ({
            pct: getVariantSavingsPercent(v),
            compareAt: getVariantCompareAtPriceUsd(v),
          }))
          .filter((x) => x.pct > 0 && x.compareAt !== null);

        if (discounted.length > 0) {
          const maxPct = Math.max(...discounted.map((d) => d.pct));
          const compares = discounted.map((d) => d.compareAt);
          const minCompare = Math.min(...compares);
          const maxCompare = Math.max(...compares);
          const compareText =
            maxCompare > minCompare
              ? `${formatMoney(minCompare, 'INR', state.siteConfig.usd_to_inr)}–${formatMoney(maxCompare, 'INR', state.siteConfig.usd_to_inr)}`
              : formatMoney(minCompare, 'INR', state.siteConfig.usd_to_inr);
          saleCell = `<span class="font-mono font-bold text-vermilion">-${maxPct}%</span> <span class="font-mono text-[10px] line-through text-obsidian/60 dark:text-white/60">${escapeHtml(compareText)}</span>`;
        }
      } else {
        priceCellHtml = escapeHtml(formatMoney(p.price_usd, 'INR', state.siteConfig.usd_to_inr));
        if (p.on_sale && p.sale_price_usd !== null && p.sale_price_usd !== undefined) {
          saleCell = `<span class="font-mono font-bold text-vermilion">${escapeHtml(formatMoney(p.sale_price_usd, 'INR', state.siteConfig.usd_to_inr))}</span>`;
        }
      }

      return `
        <tr class="admin-row ${p.active === false ? 'opacity-60' : ''}">
          <td>
            <div class="flex items-center gap-3 min-w-[220px]">
              <div class="relative w-11 h-11 rounded-xl overflow-hidden img-fallback-bg border border-black/8 dark:border-white/10 shrink-0">
                <img
                  src="${escapeHtml(imgUrl)}"
                  alt="${escapeHtml(p.title)}"
                  loading="lazy"
                  decoding="async"
                  data-fallback="true"
                  data-fallback-label="IMG"
                  class="w-full h-full object-cover"
                />
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="font-bold text-xs truncate max-w-[220px]">${escapeHtml(p.title)}</span>
                  ${p.is_bundle ? '<span class="px-1.5 py-0.5 rounded bg-vermilion/15 text-vermilion font-mono text-[9px] font-bold uppercase">Bundle</span>' : ''}
                </div>
                <p class="font-mono text-[10px] text-obsidian/60 dark:text-white/60 truncate">
                  ${p.sku ? `${escapeHtml(p.sku)} · ` : ''}${escapeHtml(p.slug)}
                </p>
              </div>
            </div>
          </td>
          <td class="text-xs font-medium">${escapeHtml(p.category)}</td>
          <td class="font-mono text-xs font-semibold">${priceCellHtml}</td>
          <td class="text-xs">${saleCell}</td>
          <td>${stockBadge}</td>
          <td>
            <button
              type="button"
              role="switch"
              aria-checked="${p.active !== false ? 'true' : 'false'}"
              aria-label="Toggle active status for ${escapeHtml(p.title)}"
              data-action="toggle-product-active"
              data-product-id="${escapeHtml(p.id)}"
              ${isBusy ? 'disabled' : ''}
              class="admin-switch"
            >
              <span class="admin-switch-thumb"></span>
            </button>
          </td>
          <td class="text-right whitespace-nowrap">
            <div class="inline-flex items-center gap-1.5">
              <button
                type="button"
                data-action="edit-product"
                data-product-id="${escapeHtml(p.id)}"
                class="px-3 py-1 rounded-full text-[11px] font-semibold border border-black/12 dark:border-white/15 hover:border-vermilion hover:text-vermilion transition-colors"
              >Edit</button>
              ${
                p.active === false
                  ? `<button
                      type="button"
                      disabled
                      title="Product is already archived (active = false). Toggle Active to restore."
                      class="px-3 py-1 rounded-full text-[11px] font-mono font-semibold bg-black/5 dark:bg-white/10 text-obsidian/65 dark:text-white/65 cursor-not-allowed"
                    >Archived</button>`
                  : `<button
                      type="button"
                      data-action="delete-product"
                      data-product-id="${escapeHtml(p.id)}"
                      class="px-3 py-1 rounded-full text-[11px] font-semibold text-red-600 dark:text-red-400 border border-red-500/20 hover:bg-red-500/10 transition-colors"
                    >Archive</button>`
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  bindImageFallbacks(tbody);
  adminV2?.decorateProductsTable();
}

function renderOrderStatusPills() {
  const container = document.getElementById('orders-status-pills');
  if (!container) return;

  const statuses = ['all', ...ORDER_STATUSES];
  container.innerHTML = statuses
    .map((s) => {
      const active = state.filters.orderStatus === s;
      const count = s === 'all' ? state.orders.length : state.orders.filter((o) => o.status === s).length;
      const label = s === 'all' ? 'All' : (ORDER_STATUS_META[s]?.label || s);
      return `
        <button
          type="button"
          data-action="filter-order-status"
          data-status="${escapeHtml(s)}"
          aria-pressed="${active ? 'true' : 'false'}"
          class="px-3 py-1.5 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors ${
            active
              ? 'bg-obsidian dark:bg-white text-white dark:text-obsidian'
              : 'bg-white dark:bg-darkcard border border-black/10 dark:border-white/10 text-obsidian/70 dark:text-white/70 hover:text-obsidian dark:hover:text-white'
          }"
        >${escapeHtml(label)} <span class="font-mono opacity-70 ml-0.5">${count}</span></button>
      `;
    })
    .join('');
  adminV2?.syncOrderStatusPillCounts?.();
}

function getFilteredOrders() {
  // When adminV2 is active, orders are already filtered and paginated server-side.
  if (adminV2) return state.orders;
  const q = state.filters.orderSearch.trim().toLowerCase();
  const statusFilter = state.filters.orderStatus;

  return state.orders.filter((o) => {
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    if (q) {
      const hay = `${o.order_number || ''} ${o.customer_email || ''} ${o.customer_name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderOrderDetailsRow(order) {
  const items = Array.isArray(order.items_json) ? order.items_json : [];
  const addr = order.shipping_address || {};
  const isRefBusy = state.busyIds.has(`order-ref:${order.id}`);

  return `
    <tr class="admin-order-detail-row">
      <td colspan="6">
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <!-- Items snapshot -->
          <div class="lg:col-span-7 space-y-2.5">
            <div class="flex items-center justify-between">
              <p class="font-mono text-[10px] uppercase tracking-widest font-bold text-obsidian/60 dark:text-white/60">
                Immutable Line-Item Snapshot
              </p>
              <span class="font-mono text-[10px] text-obsidian/60 dark:text-white/60">
                Currency: INR (₹)
              </span>
            </div>
            <div class="rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 divide-y divide-black/6 dark:divide-white/8">
              ${items
                .map(
                  (item) => `
                <div class="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <p class="font-semibold truncate">${safeNumber(item.qty, 1)}× ${escapeHtml(item.title)}</p>
                    <p class="font-mono text-[10px] text-obsidian/60 dark:text-white/60 truncate">
                      ${escapeHtml(item.sku || '')}${item.variant ? ` · ${escapeHtml(item.variant)}` : ''} @ ${escapeHtml(formatMoney(item.unit_price_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}
                    </p>
                  </div>
                  <span class="font-mono font-bold shrink-0">${escapeHtml(formatMoney(item.line_total_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</span>
                </div>
              `
                )
                .join('')}
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-[11px]">
              <div class="p-2.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10">
                <span class="block text-[10px] opacity-65">Subtotal</span>
                <span class="font-bold">${escapeHtml(formatMoney(order.subtotal_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</span>
              </div>
              <div class="p-2.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10">
                <span class="block text-[10px] opacity-65">Discount ${order.promo_code ? `(${escapeHtml(order.promo_code)})` : ''}</span>
                <span class="font-bold text-emerald-600 dark:text-emerald-400">-${escapeHtml(formatMoney(order.discount_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</span>
              </div>
              <div class="p-2.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10">
                <span class="block text-[10px] opacity-65">Shipping</span>
                <span class="font-bold">${safeNumber(order.shipping_usd, 0) === 0 ? 'FREE' : escapeHtml(formatMoney(order.shipping_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</span>
              </div>
              <div class="p-2.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10">
                <span class="block text-[10px] opacity-65">Grand Total</span>
                <span class="font-bold text-vermilion">${escapeHtml(formatMoney(order.total_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</span>
              </div>
            </div>
          </div>

          <!-- Customer, Address & Payment Ref -->
          <div class="lg:col-span-5 space-y-3">
            <div class="p-3.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 space-y-1.5">
              <p class="font-mono text-[10px] uppercase tracking-widest font-bold text-obsidian/60 dark:text-white/60">Shipping &amp; Contact</p>
              <p class="font-bold">${escapeHtml(order.customer_name)}</p>
              <p class="font-mono text-[11px] text-obsidian/70 dark:text-white/70">${escapeHtml(order.customer_email)}${order.customer_phone ? ` · ${escapeHtml(order.customer_phone)}` : ''}</p>
              <p class="text-obsidian/75 dark:text-white/75 leading-relaxed pt-1">
                ${escapeHtml(addr.address || '')}<br />
                ${escapeHtml(addr.city || '')} ${escapeHtml(addr.postal || '')}<br />
                ${escapeHtml(addr.country || '')}
              </p>
              <p class="font-mono text-[10px] text-obsidian/60 dark:text-white/60 pt-1">
                Placed: ${escapeHtml(formatDateTimeShort(order.created_at))} &bull; Updated: ${escapeHtml(formatDateTimeShort(order.updated_at))}
              </p>
            </div>

            <form data-action="save-payment-ref" data-order-id="${escapeHtml(order.id)}" class="p-3.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 space-y-2">
              <label for="payref-${escapeHtml(order.id)}" class="block font-mono text-[10px] uppercase tracking-widest font-bold text-obsidian/60 dark:text-white/60">
                Payment Reference (Optional)
              </label>
              <div class="flex gap-2">
                <input
                  id="payref-${escapeHtml(order.id)}"
                  name="payment_ref"
                  type="text"
                  value="${escapeHtml(order.payment_ref || '')}"
                  placeholder="pi_... / pay_... / txn ref"
                  class="flex-1 px-3 py-1.5 rounded-xl text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10"
                />
                <button
                  type="submit"
                  ${isRefBusy ? 'disabled' : ''}
                  class="px-3.5 py-1.5 rounded-xl bg-obsidian dark:bg-white text-white dark:text-obsidian text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                >${isRefBusy ? 'Saving…' : 'Save'}</button>
              </div>
            </form>
          </div>
        </div>
      </td>
    </tr>
  `;
}

function renderOrdersTable() {
  const tbody = document.getElementById('orders-table-body');
  if (!tbody) return;

  const list = getFilteredOrders();
  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="text-center py-12 text-xs text-obsidian/60 dark:text-white/60">
          No orders match your current filter.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = list
    .map((order) => {
      const expanded = state.expandedOrderIds.has(order.id);
      const statusMeta = ORDER_STATUS_META[order.status] || ORDER_STATUS_META.pending;
      const isBusy = state.busyIds.has(`order:${order.id}`);
      const isTerminal = order.status === 'cancelled' || order.status === 'refunded';

      const mainRow = `
        <tr class="admin-row">
          <td>
            <div class="font-mono font-bold text-xs">${escapeHtml(order.order_number)}</div>
            <div class="text-[11px] text-obsidian/60 dark:text-white/60">${escapeHtml(formatOrderDate(order.created_at, 'INR'))}</div>
          </td>
          <td>
            <div class="font-semibold text-xs">${escapeHtml(order.customer_name)}</div>
            <div class="font-mono text-[11px] text-obsidian/60 dark:text-white/60">${escapeHtml(order.customer_email)}</div>
          </td>
          <td>
            <span class="px-2 py-0.5 rounded bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 font-mono text-[10px] uppercase font-semibold">
              ${escapeHtml(order.payment_method)}
            </span>
          </td>
          <td>
            <div class="font-mono font-bold text-xs">${escapeHtml(formatMoney(order.total_usd, 'INR', safeNumber(order.exchange_rate_snapshot, state.siteConfig.usd_to_inr)))}</div>
          </td>
          <td>
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase ${statusMeta.badgeClass}">
                ${escapeHtml(statusMeta.label)}
              </span>
              <label for="status-${escapeHtml(order.id)}" class="sr-only">Order status for ${escapeHtml(order.order_number)}</label>
              <select
                id="status-${escapeHtml(order.id)}"
                data-action="change-order-status"
                data-order-id="${escapeHtml(order.id)}"
                title="${isTerminal ? `Terminal status (${escapeHtml(order.status)}) cannot be changed` : 'Update order status'}"
                ${isBusy || isTerminal ? 'disabled' : ''}
                class="px-2.5 py-1 rounded-xl text-[11px] font-semibold bg-offwhite dark:bg-darkbg border border-black/12 dark:border-white/15 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                ${ORDER_STATUSES.map(
                  (s) =>
                    `<option value="${escapeHtml(s)}" ${order.status === s ? 'selected' : ''}>${escapeHtml(
                      ORDER_STATUS_META[s]?.label || s
                    )}</option>`
                ).join('')}
              </select>
              ${isBusy ? '<span class="admin-spinner text-vermilion" aria-hidden="true"></span>' : ''}
            </div>
          </td>
          <td class="text-right">
            <button
              type="button"
              data-action="toggle-order-expand"
              data-order-id="${escapeHtml(order.id)}"
              aria-expanded="${expanded ? 'true' : 'false'}"
              class="px-3 py-1 rounded-full text-[11px] font-semibold border border-black/12 dark:border-white/15 hover:border-vermilion hover:text-vermilion transition-colors"
            >${expanded ? 'Hide' : 'Inspect'}</button>
          </td>
        </tr>
      `;

      return expanded ? mainRow + renderOrderDetailsRow(order) : mainRow;
    })
    .join('');
  adminV2?.decorateOrdersTable();
}

function renderPromosTable() {
  const tbody = document.getElementById('promos-table-body');
  if (!tbody) return;

  if (state.promos.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="text-center py-12 text-xs text-obsidian/60 dark:text-white/60">
          No promo codes configured yet.
        </td>
      </tr>
    `;
    return;
  }

  const now = Date.now();
  tbody.innerHTML = state.promos
    .map((promo) => {
      const isBusy = state.busyIds.has(`promo:${promo.code}`);
      const isExpired = promo.expires_at ? Date.parse(promo.expires_at) <= now : false;
      const usageText = `${safeNumber(promo.current_uses, 0)} / ${
        promo.max_uses !== null && promo.max_uses !== undefined ? safeNumber(promo.max_uses, 0) : '∞'
      }`;

      return `
        <tr class="admin-row">
          <td>
            <span class="font-mono font-bold text-xs">${escapeHtml(promo.code)}</span>
            ${isExpired ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-400 font-mono text-[9px] font-bold uppercase">Expired</span>' : ''}
          </td>
          <td class="font-mono text-xs font-bold text-vermilion">${safeNumber(promo.discount_percent, 0)}%</td>
          <td class="font-mono text-xs">${escapeHtml(formatMoney(promo.min_order_usd, 'INR', state.siteConfig.usd_to_inr))}</td>
          <td class="font-mono text-xs">${escapeHtml(usageText)}</td>
          <td class="text-xs text-obsidian/65 dark:text-white/65">
            ${promo.expires_at ? escapeHtml(formatDateTimeShort(promo.expires_at)) : 'No expiry'}
          </td>
          <td>
            <button
              type="button"
              role="switch"
              aria-checked="${promo.active ? 'true' : 'false'}"
              aria-label="Toggle active status for promo ${escapeHtml(promo.code)}"
              data-action="toggle-promo-active"
              data-promo-code="${escapeHtml(promo.code)}"
              ${isBusy ? 'disabled' : ''}
              class="admin-switch"
            >
              <span class="admin-switch-thumb"></span>
            </button>
          </td>
          <td class="text-right">
            <button
              type="button"
              data-action="delete-promo"
              data-promo-code="${escapeHtml(promo.code)}"
              class="px-3 py-1 rounded-full text-[11px] font-semibold text-red-600 dark:text-red-400 border border-red-500/20 hover:bg-red-500/10 transition-colors"
            >Delete</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

function populateSiteConfigForm() {
  const cfg = state.siteConfig || SITE_CONFIG;
  const annEl = document.getElementById('cfg-announcement');
  const saleEl = document.getElementById('cfg-sale-ends');
  const fxEl = document.getElementById('cfg-fx-rate');
  const freeEl = document.getElementById('cfg-free-ship');
  const flatEl = document.getElementById('cfg-flat-ship');
  const qualEl = document.getElementById('cfg-img-quality');
  const updatedEl = document.getElementById('cfg-updated-at');

  if (annEl) annEl.value = cfg.announcement ?? '';
  if (saleEl) saleEl.value = toLocalDateTimeInputValue(cfg.sale_ends_at);
  if (fxEl) fxEl.value = String(safeNumber(cfg.usd_to_inr, SITE_CONFIG.usd_to_inr));
  if (freeEl) freeEl.value = String(safeNumber(cfg.free_shipping_threshold_usd, SITE_CONFIG.free_shipping_threshold_usd));
  if (flatEl) flatEl.value = String(safeNumber(cfg.flat_shipping_usd, SITE_CONFIG.flat_shipping_usd));
  if (qualEl) qualEl.value = String(safeNumber(cfg.image_upload_quality, SITE_CONFIG.image_upload_quality));
  if (updatedEl) {
    updatedEl.textContent = cfg.updated_at
      ? `Last saved: ${formatDateTimeShort(cfg.updated_at)}`
      : '';
  }
  adminV2?.updateAnnouncementPreview?.();
}

// ===========================================================================
// Modals, Focus Traps & Scroll Lock
// ===========================================================================
function initModalTraps() {
  const map = {
    product: document.getElementById('product-modal'),
    deleteProduct: document.getElementById('delete-product-modal'),
    deletePromo: document.getElementById('delete-promo-modal'),
  };
  for (const [key, el] of Object.entries(map)) {
    if (el) modalTraps[key] = createFocusTrap(el);
  }
}

function openModal(key) {
  const modalMap = {
    product: document.getElementById('product-modal'),
    deleteProduct: document.getElementById('delete-product-modal'),
    deletePromo: document.getElementById('delete-promo-modal'),
  };
  const modalEl = modalMap[key];
  if (!modalEl) return;

  if (activeModalKey && activeModalKey !== key) {
    closeModal(activeModalKey);
  }

  activeModalKey = key;
  lockBodyScroll();
  modalEl.classList.remove('hidden');
  modalEl.classList.add('flex');
  modalEl.setAttribute('aria-hidden', 'false');
  modalTraps[key]?.activate();
}

function closeModal(key) {
  const modalMap = {
    product: document.getElementById('product-modal'),
    deleteProduct: document.getElementById('delete-product-modal'),
    deletePromo: document.getElementById('delete-promo-modal'),
  };
  const modalEl = modalMap[key];
  if (!modalEl || modalEl.classList.contains('hidden')) return;

  if (key === 'product') {
    clearPendingModalImageUpload({ clearStatus: true });
  }

  modalEl.classList.add('hidden');
  modalEl.classList.remove('flex');
  modalEl.setAttribute('aria-hidden', 'true');
  modalTraps[key]?.deactivate();
  unlockBodyScroll();

  if (activeModalKey === key) activeModalKey = null;
}

function closeAllModals() {
  ['product', 'deleteProduct', 'deletePromo'].forEach((k) => closeModal(k));
  adminV2?.closeStatusConfirm?.(false);
}

// ===========================================================================
// Product Modal + WebP Image Upload ([C4])
// ===========================================================================
function clearPendingModalImageUpload({ clearStatus = false } = {}) {
  if (state.pendingModalImageUpload?.objectUrl && typeof URL?.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(state.pendingModalImageUpload.objectUrl);
    } catch {
      // ignore object URL revocation failures
    }
  }
  state.pendingModalImageUpload = null;
  if (clearStatus) {
    const statusEl = document.getElementById('prod-upload-status');
    if (statusEl) statusEl.textContent = '';
  }
}

function updateProductImagePreview(url, { isLocalBlob = false } = {}) {
  const imgEl = document.getElementById('prod-image-preview');
  const emptyEl = document.getElementById('prod-image-empty');
  if (!imgEl || !emptyEl) return;

  const clean = isLocalBlob
    ? typeof url === 'string' && url.trim().startsWith('blob:')
      ? url.trim()
      : ''
    : sanitizeImageUrl(url);
  if (!clean) {
    imgEl.src = '';
    imgEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    return;
  }

  imgEl.onload = () => {
    imgEl.classList.remove('hidden');
    emptyEl.classList.add('hidden');
  };
  imgEl.onerror = () => {
    imgEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
  };
  imgEl.src = clean;
}

function resolveBaseEffectivePriceInput() {
  const basePrice = roundMoney(safeNumber(document.getElementById('prod-price')?.value, 0));
  const saleRaw = document.getElementById('prod-sale-price')?.value?.trim() || '';
  const onSale = Boolean(document.getElementById('prod-on-sale')?.checked);
  if (onSale && saleRaw) {
    const salePrice = roundMoney(safeNumber(saleRaw, NaN));
    if (Number.isFinite(salePrice) && salePrice >= 0 && salePrice < basePrice) {
      return salePrice;
    }
  }
  return Number.isFinite(basePrice) && basePrice >= 0 ? basePrice : 0;
}

function resolveBaseCompareAtPriceInput() {
  const basePrice = roundMoney(safeNumber(document.getElementById('prod-price')?.value, 0));
  const saleRaw = document.getElementById('prod-sale-price')?.value?.trim() || '';
  const onSale = Boolean(document.getElementById('prod-on-sale')?.checked);
  if (onSale && saleRaw) {
    const salePrice = roundMoney(safeNumber(saleRaw, NaN));
    if (Number.isFinite(salePrice) && salePrice >= 0 && salePrice < basePrice) {
      return basePrice;
    }
  }
  return null;
}

function syncMatrixSummaryAndStockField() {
  const summaryEl = document.getElementById('prod-variants-summary');
  const stockInput = document.getElementById('prod-stock');
  const count = state.modalVariants.length;
  const totalStock = state.modalVariants.reduce(
    (sum, v) => sum + Math.max(0, Math.floor(safeNumber(v.stock, 0))),
    0
  );

  if (summaryEl) {
    summaryEl.textContent = `${count} variant${count === 1 ? '' : 's'} · Total stock: ${totalStock}`;
  }
  if (stockInput) {
    const hasMatrix = count > 0;
    if (hasMatrix) {
      stockInput.value = String(totalStock);
    }
    stockInput.readOnly = hasMatrix;
    stockInput.classList.toggle('opacity-70', hasMatrix);
    stockInput.classList.toggle('cursor-not-allowed', hasMatrix);
    stockInput.title = hasMatrix
      ? 'Calculated automatically from the Variation Matrix below'
      : '';
  }
}

function renderProductVariantsMatrix() {
  const tbody = document.getElementById('prod-variants-tbody');
  if (!tbody) return;

  const parsedColors = parseColorsText(document.getElementById('prod-colors')?.value || '');
  const colorHexMap = new Map(
    parsedColors.map((c) => [c.name.toLowerCase(), sanitizeHexColor(c.hex)])
  );

  if (state.modalVariants.length === 0) {
    const emptyTr = document.createElement('tr');
    const emptyTd = document.createElement('td');
    emptyTd.colSpan = 8;
    emptyTd.className = 'text-center py-6 text-xs text-obsidian/60 dark:text-white/60';
    emptyTd.textContent =
      'No variation rows yet. Click "Generate Variations" to build a grid from Colors × Options, or save to use a single default variant.';
    emptyTr.appendChild(emptyTd);
    tbody.replaceChildren(emptyTr);
    syncMatrixSummaryAndStockField();
    return;
  }

  const rows = state.modalVariants.map((variant, idx) => {
    const tr = document.createElement('tr');
    tr.className = 'admin-row';

    // 1. Color
    const colorTd = document.createElement('td');
    const colorWrap = document.createElement('div');
    colorWrap.className = 'flex items-center gap-2';
    const swatch = document.createElement('span');
    swatch.className = 'w-3 h-3 rounded-full border border-black/20 dark:border-white/25 shrink-0';
    swatch.style.backgroundColor = colorHexMap.get(variant.color.toLowerCase()) || '#18181B';
    const colorText = document.createElement('span');
    colorText.className = 'text-xs font-semibold whitespace-nowrap';
    colorText.textContent = variant.color;
    colorWrap.append(swatch, colorText);
    colorTd.appendChild(colorWrap);

    // 2. Option
    const optionTd = document.createElement('td');
    optionTd.className = 'text-xs font-medium whitespace-nowrap';
    optionTd.textContent = variant.option;

    // 3. Price (Base)
    const priceTd = document.createElement('td');
    const priceInput = document.createElement('input');
    priceInput.type = 'number';
    priceInput.step = '0.01';
    priceInput.min = '0';
    priceInput.required = true;
    priceInput.setAttribute('aria-label', `Price (Base) for ${variant.color} / ${variant.option}`);
    priceInput.className =
      'w-24 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10';
    priceInput.value = String(roundMoney(safeNumber(variant.price_usd, 0)));
    priceInput.addEventListener('input', (e) => {
      state.modalVariants[idx].price_usd = e.target.value;
    });
    priceTd.appendChild(priceInput);

    // 4. Compare At (Base)
    const compareTd = document.createElement('td');
    const compareInput = document.createElement('input');
    compareInput.type = 'number';
    compareInput.step = '0.01';
    compareInput.min = '0';
    compareInput.placeholder = 'Optional';
    compareInput.setAttribute('aria-label', `Compare-at price (Base) for ${variant.color} / ${variant.option}`);
    compareInput.className =
      'w-24 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10';
    compareInput.value =
      variant.compare_at_price_usd !== null &&
      variant.compare_at_price_usd !== undefined &&
      variant.compare_at_price_usd !== ''
        ? String(roundMoney(safeNumber(variant.compare_at_price_usd, 0)))
        : '';
    compareInput.addEventListener('input', (e) => {
      state.modalVariants[idx].compare_at_price_usd = e.target.value;
    });
    compareTd.appendChild(compareInput);

    // 5. Stock
    const stockTd = document.createElement('td');
    const stockInput = document.createElement('input');
    stockInput.type = 'number';
    stockInput.step = '1';
    stockInput.min = '0';
    stockInput.required = true;
    stockInput.setAttribute('aria-label', `Stock for ${variant.color} / ${variant.option}`);
    stockInput.className =
      'w-20 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10';
    stockInput.value = String(Math.max(0, Math.floor(safeNumber(variant.stock, 0))));
    stockInput.addEventListener('input', (e) => {
      state.modalVariants[idx].stock = e.target.value;
      syncMatrixSummaryAndStockField();
    });
    stockTd.appendChild(stockInput);

    // 6. SKU
    const skuTd = document.createElement('td');
    const skuInput = document.createElement('input');
    skuInput.type = 'text';
    skuInput.placeholder = 'Optional SKU';
    skuInput.setAttribute('aria-label', `SKU for ${variant.color} / ${variant.option}`);
    skuInput.className =
      'w-28 px-2.5 py-1.5 rounded-lg text-xs font-mono uppercase bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10';
    skuInput.value = variant.sku || '';
    skuInput.addEventListener('input', (e) => {
      state.modalVariants[idx].sku = e.target.value;
    });
    skuTd.appendChild(skuInput);

    // 7. Image URL
    const imgTd = document.createElement('td');
    const imgWrap = document.createElement('div');
    imgWrap.className = 'flex items-center gap-1.5';
    const imgThumb = document.createElement('img');
    imgThumb.alt = '';
    imgThumb.className =
      'w-7 h-7 rounded-md object-cover border border-black/10 dark:border-white/10 shrink-0 bg-offwhite dark:bg-darkbg';
    const syncThumb = (rawUrl) => {
      const clean = sanitizeImageUrl(rawUrl);
      if (clean) {
        imgThumb.src = clean;
        imgThumb.classList.remove('hidden');
      } else {
        imgThumb.removeAttribute('src');
        imgThumb.classList.add('hidden');
      }
    };
    syncThumb(variant.image_url);
    const imgInput = document.createElement('input');
    imgInput.type = 'url';
    imgInput.placeholder = 'https:// (optional)';
    imgInput.setAttribute('aria-label', `Image URL for ${variant.color} / ${variant.option}`);
    imgInput.className =
      'w-40 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10';
    imgInput.value = variant.image_url || '';
    imgInput.addEventListener('input', (e) => {
      state.modalVariants[idx].image_url = e.target.value;
      syncThumb(e.target.value);
    });
    imgWrap.append(imgThumb, imgInput);
    imgTd.appendChild(imgWrap);

    // 8. Remove
    const remTd = document.createElement('td');
    remTd.className = 'text-right';
    const remBtn = document.createElement('button');
    remBtn.type = 'button';
    remBtn.setAttribute('aria-label', `Remove ${variant.color} / ${variant.option}`);
    remBtn.className =
      'px-2.5 py-1 rounded-full text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors';
    remBtn.textContent = '×';
    remBtn.addEventListener('click', () => {
      state.modalVariants.splice(idx, 1);
      renderProductVariantsMatrix();
    });
    remTd.appendChild(remBtn);

    tr.append(colorTd, optionTd, priceTd, compareTd, stockTd, skuTd, imgTd, remTd);
    return tr;
  });

  tbody.replaceChildren(...rows);
  syncMatrixSummaryAndStockField();
}

/**
 * Build a deduplicated Color × Option variant list while distributing stock evenly
 * when starting from an empty matrix (so total variant stock equals baseStock).
 */
function buildProductVariantsMatrix({
  rawColors = [],
  rawOptions = [],
  existingVariants = [],
  basePrice = 0,
  baseCompareAtPrice = null,
  baseStock = 10,
  baseSku = '',
} = {}) {
  const uniqueColors = [];
  const seenColorKeys = new Set();
  for (const c of rawColors.length > 0 ? rawColors : [{ name: 'Default', hex: '#18181B' }]) {
    const clean = String(c?.name ?? c ?? '').trim() || 'Default';
    const key = clean.toLowerCase();
    if (!seenColorKeys.has(key)) {
      seenColorKeys.add(key);
      uniqueColors.push(clean);
    }
  }

  const uniqueOptions = [];
  const seenOptionKeys = new Set();
  for (const o of rawOptions.length > 0 ? rawOptions : ['Standard']) {
    const clean = String(o || '').trim() || 'Standard';
    const key = clean.toLowerCase();
    if (!seenOptionKeys.has(key)) {
      seenOptionKeys.add(key);
      uniqueOptions.push(clean);
    }
  }

  const existingByKey = new Map();
  const usedSkus = new Set();
  for (const v of existingVariants) {
    const ck = `${String(v.color || 'Default').trim().toLowerCase()}::${String(v.option || 'Standard').trim().toLowerCase()}`;
    existingByKey.set(ck, v);
    const existingSku = String(v.sku || '').trim().toUpperCase();
    if (existingSku) usedSkus.add(existingSku);
  }

  const normalizedStock = Math.max(0, Math.floor(safeNumber(baseStock, 0)));
  const normalizedPrice = roundMoney(Math.max(0, safeNumber(basePrice, 0)));
  const rawCompareAt =
    baseCompareAtPrice !== null && baseCompareAtPrice !== undefined && baseCompareAtPrice !== ''
      ? roundMoney(safeNumber(baseCompareAtPrice, NaN))
      : NaN;
  const normalizedCompareAt =
    Number.isFinite(rawCompareAt) && rawCompareAt > normalizedPrice ? rawCompareAt : null;
  const skuPrefix = String(baseSku || '').trim().toUpperCase();
  const hadExistingVariants = existingVariants.length > 0;

  const combos = [];
  for (const color of uniqueColors) {
    for (const option of uniqueOptions) {
      combos.push({ color, option });
    }
  }

  // Distribute parent stock evenly across newly generated variants only when the matrix
  // starts empty (so N combinations sum to baseStock, never N * baseStock). Newly added
  // combinations on an already-populated matrix default to 0 stock to avoid inflating inventory.
  const totalCombos = Math.max(1, combos.length);
  const evenQty = hadExistingVariants ? 0 : Math.floor(normalizedStock / totalCombos);
  const remainder = hadExistingVariants ? 0 : normalizedStock % totalCombos;

  const next = [];
  let seq = 1;
  combos.forEach(({ color, option }, comboIdx) => {
    const k = `${color.toLowerCase()}::${option.toLowerCase()}`;
    const prev = existingByKey.get(k);
    if (prev) {
      next.push({ ...prev, color, option });
      return;
    }

    let suggestedSku = '';
    if (skuPrefix) {
      let candidate = `${skuPrefix}-V${String(seq).padStart(2, '0')}`;
      while (usedSkus.has(candidate)) {
        seq += 1;
        candidate = `${skuPrefix}-V${String(seq).padStart(2, '0')}`;
      }
      usedSkus.add(candidate);
      suggestedSku = candidate;
    }
    seq += 1;
    const initialVariantStock = evenQty + (comboIdx < remainder ? 1 : 0);
    next.push({
      id: null,
      color,
      option,
      price_usd: normalizedPrice,
      compare_at_price_usd: normalizedCompareAt,
      image_url: '',
      stock: initialVariantStock,
      sku: suggestedSku,
    });
  });

  return next;
}

function generateProductVariantsMatrix() {
  const rawColors = parseColorsText(document.getElementById('prod-colors')?.value || '');
  const rawOptions = parseLineList(document.getElementById('prod-options')?.value || '');
  const next = buildProductVariantsMatrix({
    rawColors,
    rawOptions,
    existingVariants: state.modalVariants,
    basePrice: resolveBaseEffectivePriceInput(),
    baseCompareAtPrice: resolveBaseCompareAtPriceInput(),
    baseStock: Math.max(0, Math.floor(safeNumber(document.getElementById('prod-stock')?.value, 10))),
    baseSku: (document.getElementById('prod-sku')?.value || '').trim().toUpperCase(),
  });

  state.modalVariants = next;
  renderProductVariantsMatrix();
  showToast(`Generated ${next.length} variation${next.length === 1 ? '' : 's'}`);
}

function openProductModal(product = null) {
  const isEdit = Boolean(product?.id);
  const isClone = Boolean(product && !isEdit);
  state.slugManuallyEdited = isEdit || Boolean(product?.slug);
  clearPendingModalImageUpload();

  const titleHeading = document.getElementById('product-modal-title');
  if (titleHeading) {
    titleHeading.textContent = isEdit
      ? `Edit: ${product.title}`
      : isClone
        ? `Clone: ${product.title}`
        : 'Add Product';
  }

  document.getElementById('prod-edit-id').value = isEdit ? String(product.id) : '';
  document.getElementById('prod-title').value = product?.title || '';
  document.getElementById('prod-slug').value = product?.slug || '';
  document.getElementById('prod-category').value = product?.category || CATEGORIES[0]?.id || 'Electronics';
  document.getElementById('prod-sku').value = isEdit ? product?.sku || '' : '';
  document.getElementById('prod-badge').value = product?.badge || '';
  document.getElementById('prod-description').value = product?.description || '';
  document.getElementById('prod-price').value = product ? String(safeNumber(product.price_usd, 0)) : '';
  document.getElementById('prod-sale-price').value =
    product?.sale_price_usd !== null && product?.sale_price_usd !== undefined
      ? String(product.sale_price_usd)
      : '';
  document.getElementById('prod-stock').value = product ? String(safeNumber(product.stock, 0)) : '10';
  const ratingReadonlyEl = document.getElementById('prod-rating-readonly');
  if (ratingReadonlyEl) {
    const revCount = Math.max(0, Math.floor(safeNumber(product?.rating_count ?? product?.reviews, 0)));
    const revAvg = Number(product?.rating_avg ?? product?.rating);
    ratingReadonlyEl.textContent =
      isEdit && revCount > 0 && Number.isFinite(revAvg)
        ? `★ ${revAvg.toFixed(1)} (${revCount} review${revCount === 1 ? '' : 's'})`
        : 'No reviews yet';
  }
  document.getElementById('prod-on-sale').checked = Boolean(product?.on_sale);
  document.getElementById('prod-is-bundle').checked = Boolean(product?.is_bundle);
  document.getElementById('prod-active').checked = product ? product.active !== false : true;
  document.getElementById('prod-colors').value = serializeColorsText(product?.colors);
  document.getElementById('prod-options').value = Array.isArray(product?.options) ? product.options.join('\n') : '';
  document.getElementById('prod-specs').value = Array.isArray(product?.specs) ? product.specs.join('\n') : '';
  document.getElementById('prod-image-url').value = product?.image_url || '';
  document.getElementById('prod-image-file').value = '';
  document.getElementById('prod-upload-status').textContent = '';

  setInlineAlert(document.getElementById('prod-form-error'), '');
  updateProductImagePreview(product?.image_url || '');

  const rawVariants = Array.isArray(product?.product_variants) ? product.product_variants : [];
  state.modalVariants = rawVariants.map((v) => ({
    id: isEdit && v?.id ? String(v.id) : null,
    color: String(v?.color || 'Default'),
    option: String(v?.option || 'Standard'),
    price_usd: roundMoney(safeNumber(v?.price_usd, 0)),
    compare_at_price_usd:
      v?.compare_at_price_usd !== null &&
      v?.compare_at_price_usd !== undefined &&
      v?.compare_at_price_usd !== ''
        ? roundMoney(safeNumber(v.compare_at_price_usd, 0))
        : null,
    image_url: v?.image_url ? String(v.image_url) : '',
    stock: Math.max(0, Math.floor(safeNumber(v?.stock, 0))),
    sku: isEdit && v?.sku ? String(v.sku) : '',
  }));
  renderProductVariantsMatrix();
  openModal('product');
}

async function handleProductImageFile(file) {
  if (!file) return;
  const statusEl = document.getElementById('prod-upload-status');
  const errEl = document.getElementById('prod-form-error');
  const submitBtn = document.getElementById('prod-submit-btn');

  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (!allowedTypes.includes(file.type)) {
    setInlineAlert(errEl, 'Only JPEG, PNG, and WebP images are supported.');
    return;
  }

  setInlineAlert(errEl, '');
  state.isUploadingImage = true;
  if (submitBtn) submitBtn.disabled = true;
  if (statusEl) statusEl.textContent = 'Preparing local preview (max 1200px)…';

  try {
    const quality = safeNumber(state.siteConfig?.image_upload_quality, SITE_CONFIG.image_upload_quality);
    const { blob, mimeType, ext } = await compressImageToWebP(file, { maxWidth: 1200, quality });

    if (blob.size > 5 * 1024 * 1024) {
      throw new Error('Compressed image still exceeds the 5 MB bucket limit.');
    }

    clearPendingModalImageUpload();
    const objectUrl = URL.createObjectURL(blob);
    state.pendingModalImageUpload = { blob, mimeType, ext, objectUrl };

    updateProductImagePreview(objectUrl, { isLocalBlob: true });
    if (statusEl) {
      statusEl.textContent = `Ready to upload on Save: ${ext.toUpperCase()} (${(blob.size / 1024).toFixed(1)} KB)`;
    }
    showToast(`Image ready (${ext.toUpperCase()}) — uploads on Save`);
  } catch (err) {
    console.error('[KOVA Admin] Image preparation failed:', err);
    if (statusEl) statusEl.textContent = '';
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to compress image for upload.'));
    showToast('Image preparation failed', 'error');
  } finally {
    state.isUploadingImage = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}

function openDeleteProductModal(productId) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod) return;
  if (prod.active === false) {
    showToast('Product is already archived');
    return;
  }

  state.pendingDeleteProduct = prod;
  document.getElementById('del-prod-target-name').textContent = prod.title;
  document.getElementById('del-prod-confirm-input').value = '';
  document.getElementById('del-prod-submit').disabled = true;
  setInlineAlert(document.getElementById('del-prod-error'), '');
  openModal('deleteProduct');
}

function openDeletePromoModal(promoCode) {
  const promo = state.promos.find((p) => p.code === promoCode);
  if (!promo) return;

  state.pendingDeletePromo = promo;
  document.getElementById('del-promo-code-label').textContent = promo.code;
  setInlineAlert(document.getElementById('del-promo-error'), '');
  openModal('deletePromo');
}

// ===========================================================================
// Mutations (Products, Orders, Promos, Site Config)
// ===========================================================================
async function handleProductSaveSubmit(e) {
  e.preventDefault();
  if (state.isUploadingImage || state.isSavingProduct) {
    showToast('Please wait for the current save or image upload to finish', 'error');
    return;
  }

  const errEl = document.getElementById('prod-form-error');
  const submitBtn = document.getElementById('prod-submit-btn');
  setInlineAlert(errEl, '');

  const editId = document.getElementById('prod-edit-id').value.trim();
  const title = document.getElementById('prod-title').value.trim();
  const slug = slugify(document.getElementById('prod-slug').value || title);
  const category = document.getElementById('prod-category').value.trim();
  const skuRaw = document.getElementById('prod-sku').value.trim().toUpperCase();
  const badgeRaw = document.getElementById('prod-badge').value.trim();
  const description = document.getElementById('prod-description').value.trim();
  const priceUsd = roundMoney(safeNumber(document.getElementById('prod-price').value, NaN));
  const saleRaw = document.getElementById('prod-sale-price').value.trim();
  const onSale = document.getElementById('prod-on-sale').checked;
  const stock = Math.floor(safeNumber(document.getElementById('prod-stock').value, NaN));
  const isBundle = document.getElementById('prod-is-bundle').checked;
  const active = document.getElementById('prod-active').checked;
  const imageUrlRaw = document.getElementById('prod-image-url').value.trim();
  const imageUrl = imageUrlRaw ? sanitizeImageUrl(imageUrlRaw) : null;

  if (!title) {
    setInlineAlert(errEl, 'Product title is required.');
    return;
  }
  if (!slug) {
    setInlineAlert(errEl, 'A valid URL slug (letters, numbers, hyphens) is required.');
    return;
  }
  if (!category) {
    setInlineAlert(errEl, 'Category is required.');
    return;
  }
  if (!Number.isFinite(priceUsd) || priceUsd < 0) {
    setInlineAlert(errEl, 'Price (Base) must be 0 or greater.');
    return;
  }
  if (!state.pendingModalImageUpload && imageUrlRaw && !imageUrl) {
    setInlineAlert(errEl, 'Image URL must be a valid https:// URL (max 2048 characters, no spaces).');
    return;
  }
  if (!Number.isFinite(stock) || stock < 0) {
    setInlineAlert(errEl, 'Stock must be an integer 0 or greater.');
    return;
  }

  let salePriceUsd = null;
  if (onSale && !saleRaw) {
    setInlineAlert(errEl, 'Sale Price is required when "On Sale" is enabled.');
    return;
  }
  if (saleRaw) {
    const parsedSaleNum = safeNumber(saleRaw, NaN);
    const parsedSale = Number.isFinite(parsedSaleNum) ? roundMoney(parsedSaleNum) : NaN;
    if (!Number.isFinite(parsedSale) || parsedSale < 0 || parsedSale >= priceUsd) {
      setInlineAlert(errEl, 'Sale Price must be >= 0 and strictly less than regular Price.');
      return;
    }
    salePriceUsd = parsedSale;
  }

  let parsedColors = parseColorsText(document.getElementById('prod-colors').value);
  let parsedOptions = parseLineList(document.getElementById('prod-options').value);

  const normalizedMatrix = [];
  if (state.modalVariants.length > 0) {
    const seenSkus = new Set();
    for (const v of state.modalVariants) {
      const vPrice = roundMoney(safeNumber(v.price_usd, NaN));
      const rawCompare =
        v.compare_at_price_usd !== null && v.compare_at_price_usd !== undefined
          ? String(v.compare_at_price_usd).trim()
          : '';
      const vCompareAt = rawCompare ? roundMoney(safeNumber(rawCompare, NaN)) : null;
      const vImageRaw = String(v.image_url || '').trim();
      const vImageUrl = vImageRaw ? sanitizeImageUrl(vImageRaw) : null;
      const vStock = Math.floor(safeNumber(v.stock, NaN));
      const vSku = String(v.sku || '').trim().toUpperCase();
      if (!Number.isFinite(vPrice) || vPrice < 0) {
        setInlineAlert(errEl, `Invalid price for variation "${v.color} / ${v.option}".`);
        return;
      }
      if (rawCompare && (!Number.isFinite(vCompareAt) || vCompareAt < 0 || vCompareAt <= vPrice)) {
        setInlineAlert(
          errEl,
          `Compare-at price for variation "${v.color} / ${v.option}" must be greater than variant price (${vPrice}), or leave blank.`
        );
        return;
      }
      if (vImageRaw && !vImageUrl) {
        setInlineAlert(
          errEl,
          `Image URL for variation "${v.color} / ${v.option}" must be a valid https:// URL (max 2048 characters, no spaces).`
        );
        return;
      }
      if (!Number.isFinite(vStock) || vStock < 0) {
        setInlineAlert(errEl, `Invalid stock for variation "${v.color} / ${v.option}".`);
        return;
      }
      if (vSku) {
        if (seenSkus.has(vSku)) {
          setInlineAlert(errEl, `Duplicate variant SKU "${vSku}" in variation matrix.`);
          return;
        }
        seenSkus.add(vSku);
      }
      normalizedMatrix.push({
        color: String(v.color || 'Default').trim() || 'Default',
        option: String(v.option || 'Standard').trim() || 'Standard',
        price_usd: vPrice,
        compare_at_price_usd: vCompareAt,
        image_url: vImageUrl,
        stock: vStock,
        sku: vSku || null,
      });
    }

    // Ensure product.colors and product.options include all colors/options present in matrix
    const existingColorMap = new Map(parsedColors.map((c) => [c.name.toLowerCase(), c]));
    const matrixColors = [];
    const seenColors = new Set();
    for (const m of normalizedMatrix) {
      const ck = m.color.toLowerCase();
      if (!seenColors.has(ck)) {
        seenColors.add(ck);
        matrixColors.push(existingColorMap.get(ck) || { name: m.color, hex: '#18181B' });
      }
    }
    parsedColors = matrixColors;

    const matrixOptions = [];
    const seenOpts = new Set();
    for (const m of normalizedMatrix) {
      const ok = m.option.toLowerCase();
      if (!seenOpts.has(ok)) {
        seenOpts.add(ok);
        matrixOptions.push(m.option);
      }
    }
    parsedOptions = matrixOptions;
  }

  const effectiveStockTotal =
    normalizedMatrix.length > 0
      ? normalizedMatrix.reduce((sum, v) => sum + v.stock, 0)
      : stock;

  const payload = {
    title,
    slug,
    sku: skuRaw || null,
    category,
    badge: badgeRaw || null,
    description,
    price_usd: priceUsd,
    sale_price_usd: salePriceUsd,
    on_sale: onSale,
    stock: effectiveStockTotal,
    is_bundle: isBundle,
    active,
    image_url: imageUrl,
    colors: parsedColors,
    options: parsedOptions,
    specs: parseLineList(document.getElementById('prod-specs').value),
  };

  const previousProduct = editId ? state.products.find((p) => p.id === editId) : null;
  const oldImageUrl = previousProduct?.image_url || '';

  setButtonBusy(submitBtn, true, state.pendingModalImageUpload ? 'Uploading & Saving…' : 'Saving…');
  state.isSavingProduct = true;
  let newlyUploadedStoragePath = null;
  try {
    if (state.pendingModalImageUpload) {
      const staged = state.pendingModalImageUpload;
      const storagePath = `products/${slug || 'item'}-${Date.now()}.${staged.ext}`;
      const { error: uploadError } = await adminClient.storage
        .from('product-images')
        .upload(storagePath, staged.blob, {
          contentType: staged.mimeType,
          cacheControl: '3600',
          upsert: false,
        });
      if (uploadError) throw uploadError;
      newlyUploadedStoragePath = storagePath;

      const { data: pubData } = adminClient.storage
        .from('product-images')
        .getPublicUrl(storagePath);
      const uploadedPublicUrl = sanitizeImageUrl(pubData?.publicUrl || '');
      if (!uploadedPublicUrl) {
        throw new Error('Could not resolve public URL for uploaded product image.');
      }
      payload.image_url = uploadedPublicUrl;
    }

    const hasParentSale = salePriceUsd !== null && onSale && salePriceUsd < priceUsd;
    const defaultPrice = hasParentSale ? salePriceUsd : priceUsd;
    const defaultCompareAt = hasParentSale ? priceUsd : null;
    const variantsToPersist =
      normalizedMatrix.length > 0
        ? normalizedMatrix
        : buildProductVariantsMatrix({
            rawColors: parsedColors,
            rawOptions: parsedOptions,
            existingVariants: [],
            basePrice: defaultPrice,
            baseCompareAtPrice: defaultCompareAt,
            baseStock: effectiveStockTotal,
            baseSku: skuRaw,
          }).map((v) => ({
            color: v.color,
            option: v.option,
            price_usd: v.price_usd,
            compare_at_price_usd: v.compare_at_price_usd,
            image_url: v.image_url || null,
            stock: v.stock,
            sku: v.sku || null,
          }));

    const productPayload = {
      ...payload,
      ...(editId ? { id: editId } : {}),
    };

    const { error: saveError } = await adminClient.rpc('save_product_with_variants', {
      p_product: productPayload,
      p_variants: variantsToPersist,
    });
    if (saveError) {
      if (/save_product_with_variants|PGRST202/i.test(`${saveError.message || ''} ${saveError.code || ''}`)) {
        throw new Error(
          'Atomic product save RPC (save_product_with_variants) is missing — run supabase/migration_v7.sql in Supabase SQL Editor.'
        );
      }
      throw saveError;
    }

    const urlInput = document.getElementById('prod-image-url');
    if (urlInput) urlInput.value = payload.image_url || '';

    showToast(editId ? `Updated ${title}` : `Created ${title}`);

    // Remove previous owned product and variant images if replaced or cleared
    const finalOwnedPath = extractOwnedProductImagePath(payload.image_url);
    const oldCandidateUrls = [
      oldImageUrl,
      ...(Array.isArray(previousProduct?.product_variants)
        ? previousProduct.product_variants.map((v) => v?.image_url || '')
        : []),
    ].filter(Boolean);
    const pathsToRemove = [];
    for (const candidateUrl of new Set(oldCandidateUrls)) {
      if (candidateUrl === payload.image_url) continue;
      const oldOwnedPath = extractOwnedProductImagePath(candidateUrl);
      if (!oldOwnedPath || oldOwnedPath === finalOwnedPath) continue;
      const stillReferencedElsewhere =
        state.products.some(
          (p) =>
            p.id !== editId &&
            (p.image_url === candidateUrl ||
              (Array.isArray(p.product_variants) &&
                p.product_variants.some((v) => v?.image_url === candidateUrl)))
        ) || variantsToPersist.some((v) => v?.image_url === candidateUrl);
      if (!stillReferencedElsewhere) {
        pathsToRemove.push(oldOwnedPath);
      }
    }
    clearPendingModalImageUpload({ clearStatus: true });
    if (pathsToRemove.length > 0) {
      await removeStoragePathsSafe(pathsToRemove);
    }

    await Promise.all([loadAdminProducts(), adminV2?.loadServerMetrics?.()]);
    renderKpis();
    renderTabCounts();
    renderProductsTable();
    closeModal('product');
  } catch (err) {
    if (newlyUploadedStoragePath) {
      await removeStoragePathsSafe([newlyUploadedStoragePath]);
    }
    console.error('[KOVA Admin] Product save failed:', err);
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to save product.'));
    showToast('Could not save product', 'error');
  } finally {
    state.isSavingProduct = false;
    setButtonBusy(submitBtn, false);
  }
}

async function handleToggleProductActive(productId) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod) return;

  const busyKey = `prod:${productId}`;
  if (state.busyIds.has(busyKey)) return;
  state.busyIds.add(busyKey);
  renderProductsTable();

  try {
    const nextActive = prod.active === false;
    const { error } = await adminClient
      .from('products')
      .update({ active: nextActive })
      .eq('id', productId);
    if (error) throw error;

    await Promise.all([loadAdminProducts(), adminV2?.loadServerMetrics?.()]);
    renderKpis();
    renderTabCounts();
    renderProductsTable();
    showToast(`${prod.title} ${nextActive ? 'activated' : 'archived'}`);
  } catch (err) {
    console.error('[KOVA Admin] Toggle active failed:', err);
    showToast(mapSupabaseError(err, 'Could not update product status.'), 'error');
  } finally {
    state.busyIds.delete(busyKey);
    renderProductsTable();
  }
}

async function handleConfirmDeleteProduct(e) {
  e.preventDefault();
  const prod = state.pendingDeleteProduct;
  if (!prod) return;

  const confirmVal = document.getElementById('del-prod-confirm-input').value.trim();
  const errEl = document.getElementById('del-prod-error');
  const submitBtn = document.getElementById('del-prod-submit');
  if (confirmVal !== prod.title.trim()) {
    setInlineAlert(errEl, 'Typed title does not match.');
    return;
  }

  setInlineAlert(errEl, '');
  setButtonBusy(submitBtn, true, 'Archiving…');

  try {
    // Soft-delete (active = false) respects schema.sql grants and preserves order history
    const { error } = await adminClient
      .from('products')
      .update({ active: false })
      .eq('id', prod.id);
    if (error) throw error;

    await Promise.all([loadAdminProducts(), adminV2?.loadServerMetrics?.()]);
    renderKpis();
    renderTabCounts();
    renderProductsTable();
    state.pendingDeleteProduct = null;
    closeModal('deleteProduct');
    showToast(`Archived ${prod.title}`);
  } catch (err) {
    console.error('[KOVA Admin] Product archive failed:', err);
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to archive product.'));
    showToast('Could not archive product', 'error');
  } finally {
    setButtonBusy(submitBtn, false);
  }
}

function mergeUpdatedOrderRow(orderId, data) {
  const idx = state.orders.findIndex((o) => o.id === orderId);
  if (idx === -1 || !data) return;
  state.orders[idx] = {
    ...data,
    admin_notes: data.admin_notes ?? state.orders[idx].admin_notes ?? null,
  };
}

async function handleOrderStatusChange(orderId, nextStatus) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order || order.status === nextStatus) return;
  if (order.status === 'cancelled' || order.status === 'refunded') {
    showToast(`Order ${order.order_number} is in terminal status (${order.status}) and cannot be modified.`, 'error');
    renderOrdersTable();
    return;
  }

  const busyKey = `order:${orderId}`;
  if (state.busyIds.has(busyKey)) return;
  state.busyIds.add(busyKey);
  renderOrdersTable();

  const wasRestorable =
    (order.status === 'pending' || order.status === 'paid') &&
    nextStatus === 'cancelled' &&
    !order.stock_restored;

  try {
    const { data, error } = await adminClient
      .from('orders')
      .update({ status: nextStatus })
      .eq('id', orderId)
      .select('*')
      .single();
    if (error) throw error;

    mergeUpdatedOrderRow(orderId, data);

    if (wasRestorable) {
      await loadAdminProducts();
      renderProductsTable();
    }
    await adminV2?.loadServerMetrics?.();
    renderKpis();
    renderOrderStatusPills();
    renderOrdersTable();
    showToast(
      wasRestorable
        ? `Order ${order.order_number} cancelled & stock restored`
        : `Order ${order.order_number} updated to ${nextStatus}`
    );
  } catch (err) {
    console.error('[KOVA Admin] Order status update failed:', err);
    showToast(mapSupabaseError(err, 'Failed to update order status.'), 'error');
  } finally {
    state.busyIds.delete(busyKey);
    renderOrdersTable();
  }
}

async function handleSavePaymentRef(orderId, paymentRefRaw) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;

  const busyKey = `order-ref:${orderId}`;
  if (state.busyIds.has(busyKey)) return;
  state.busyIds.add(busyKey);
  renderOrdersTable();

  try {
    const nextRef = String(paymentRefRaw || '').trim() || null;
    const { data, error } = await adminClient
      .from('orders')
      .update({ payment_ref: nextRef })
      .eq('id', orderId)
      .select('*')
      .single();
    if (error) throw error;

    mergeUpdatedOrderRow(orderId, data);
    showToast(`Saved payment reference for ${order.order_number}`);
  } catch (err) {
    console.error('[KOVA Admin] Payment ref update failed:', err);
    showToast(mapSupabaseError(err, 'Failed to save payment reference.'), 'error');
  } finally {
    state.busyIds.delete(busyKey);
    renderOrdersTable();
  }
}

async function handleCreatePromoSubmit(e) {
  e.preventDefault();
  const errEl = document.getElementById('promo-form-error');
  const submitBtn = document.getElementById('promo-submit-btn');
  setInlineAlert(errEl, '');

  const code = document.getElementById('promo-code').value.trim().toUpperCase();
  const discountPct = roundMoney(safeNumber(document.getElementById('promo-discount').value, NaN));
  const minOrderUsd = roundMoney(Math.max(0, safeNumber(document.getElementById('promo-min-order').value, 0)));
  const maxUsesRaw = document.getElementById('promo-max-uses').value.trim();
  const expiresRaw = document.getElementById('promo-expires').value.trim();
  const active = document.getElementById('promo-active').checked;

  if (!code || !/^[A-Z0-9_-]{2,32}$/.test(code)) {
    setInlineAlert(errEl, 'Enter a valid code (2–32 chars: A–Z, 0–9, _, -).');
    return;
  }
  if (!Number.isFinite(discountPct) || discountPct <= 0 || discountPct > 100) {
    setInlineAlert(errEl, 'Discount must be greater than 0 and at most 100%.');
    return;
  }

  let maxUses = null;
  if (maxUsesRaw) {
    maxUses = Math.floor(safeNumber(maxUsesRaw, NaN));
    if (!Number.isFinite(maxUses) || maxUses < 1) {
      setInlineAlert(errEl, 'Max Uses must be a positive integer or blank.');
      return;
    }
  }

  const expiresAt = expiresRaw ? fromLocalDateTimeInputValue(expiresRaw) : null;
  if (expiresRaw && !expiresAt) {
    setInlineAlert(errEl, 'Invalid expiration date/time.');
    return;
  }

  setButtonBusy(submitBtn, true, 'Creating…');
  try {
    const { error } = await adminClient.from('promo_codes').insert({
      code,
      discount_percent: discountPct,
      min_order_usd: minOrderUsd,
      max_uses: maxUses,
      expires_at: expiresAt,
      active,
    });
    if (error) throw error;

    e.target.reset();
    document.getElementById('promo-min-order').value = '0';
    document.getElementById('promo-active').checked = true;
    await loadAdminPromos();
    renderTabCounts();
    renderPromosTable();
    showToast(`Promo code ${code} created`);
  } catch (err) {
    console.error('[KOVA Admin] Promo create failed:', err);
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to create promo code.'));
    showToast('Could not create promo code', 'error');
  } finally {
    setButtonBusy(submitBtn, false);
  }
}

async function handleTogglePromoActive(code) {
  const promo = state.promos.find((p) => p.code === code);
  if (!promo) return;

  const busyKey = `promo:${code}`;
  if (state.busyIds.has(busyKey)) return;
  state.busyIds.add(busyKey);
  renderPromosTable();

  try {
    const nextActive = !promo.active;
    const { error } = await adminClient
      .from('promo_codes')
      .update({ active: nextActive })
      .eq('code', code);
    if (error) throw error;

    await loadAdminPromos();
    renderPromosTable();
    showToast(`${code} ${nextActive ? 'enabled' : 'disabled'}`);
  } catch (err) {
    console.error('[KOVA Admin] Promo toggle failed:', err);
    showToast(mapSupabaseError(err, 'Failed to update promo code.'), 'error');
  } finally {
    state.busyIds.delete(busyKey);
    renderPromosTable();
  }
}

async function handleConfirmDeletePromo() {
  const promo = state.pendingDeletePromo;
  if (!promo) return;

  const errEl = document.getElementById('del-promo-error');
  const confirmBtn = document.getElementById('del-promo-confirm');
  setInlineAlert(errEl, '');
  setButtonBusy(confirmBtn, true, 'Deleting…');

  try {
    const { error } = await adminClient.from('promo_codes').delete().eq('code', promo.code);
    if (error) throw error;

    await loadAdminPromos();
    renderTabCounts();
    renderPromosTable();
    state.pendingDeletePromo = null;
    closeModal('deletePromo');
    showToast(`Deleted promo ${promo.code}`);
  } catch (err) {
    console.error('[KOVA Admin] Promo delete failed:', err);
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to delete promo code.'));
    showToast('Could not delete promo code', 'error');
  } finally {
    setButtonBusy(confirmBtn, false);
  }
}

async function handleSiteConfigSubmit(e) {
  e.preventDefault();
  const errEl = document.getElementById('cfg-form-error');
  const submitBtn = document.getElementById('cfg-submit-btn');
  setInlineAlert(errEl, '');

  const announcement = document.getElementById('cfg-announcement').value.trim();
  const saleRaw = document.getElementById('cfg-sale-ends').value.trim();
  const saleEndsAt = saleRaw ? fromLocalDateTimeInputValue(saleRaw) : null;
  const usdToInr = safeNumber(document.getElementById('cfg-fx-rate').value, NaN);
  const freeThreshold = roundMoney(safeNumber(document.getElementById('cfg-free-ship').value, NaN));
  const flatShipping = roundMoney(safeNumber(document.getElementById('cfg-flat-ship').value, NaN));
  const imgQuality = Math.round(safeNumber(document.getElementById('cfg-img-quality').value, NaN));

  if (saleRaw && !saleEndsAt) {
    setInlineAlert(errEl, 'Invalid Flash Sale date/time.');
    return;
  }
  if (!Number.isFinite(usdToInr) || usdToInr < 1) {
    setInlineAlert(errEl, 'INR rate must be 1 or greater.');
    return;
  }
  if (!Number.isFinite(freeThreshold) || freeThreshold < 0) {
    setInlineAlert(errEl, 'Free shipping threshold must be 0 or greater.');
    return;
  }
  if (!Number.isFinite(flatShipping) || flatShipping < 0) {
    setInlineAlert(errEl, 'Flat shipping fee must be 0 or greater.');
    return;
  }
  if (!Number.isFinite(imgQuality) || imgQuality < 50 || imgQuality > 100) {
    setInlineAlert(errEl, 'WebP upload quality must be between 50 and 100.');
    return;
  }

  setButtonBusy(submitBtn, true, 'Saving…');
  try {
    const { data, error } = await adminClient
      .from('site_config')
      .update({
        announcement: announcement || null,
        sale_ends_at: saleEndsAt,
        usd_to_inr: usdToInr,
        free_shipping_threshold_usd: freeThreshold,
        flat_shipping_usd: flatShipping,
        image_upload_quality: imgQuality,
      })
      .eq('id', 1)
      .select('*')
      .single();

    if (error) throw error;
    if (data) state.siteConfig = { ...SITE_CONFIG, ...data };
    populateSiteConfigForm();
    showToast('Site configuration saved & synced live');
  } catch (err) {
    console.error('[KOVA Admin] Site config save failed:', err);
    setInlineAlert(errEl, mapSupabaseError(err, 'Failed to save site configuration.'));
    showToast('Could not save site configuration', 'error');
  } finally {
    setButtonBusy(submitBtn, false);
  }
}

// ===========================================================================
// Event Bindings & Boot Sequence
// ===========================================================================
function bindAdminEvents() {
  document.getElementById('auth-theme-btn')?.addEventListener('click', toggleTheme);
  document.getElementById('admin-theme-btn')?.addEventListener('click', toggleTheme);

  document.getElementById('show-forgot-btn')?.addEventListener('click', () => {
    const loginEmail = document.getElementById('login-email')?.value?.trim() || '';
    const forgotEmail = document.getElementById('forgot-email');
    if (forgotEmail && loginEmail) forgotEmail.value = loginEmail;
    showAuthGate('forgot');
  });

  document.getElementById('back-to-login-btn')?.addEventListener('click', () => {
    showAuthGate('login');
  });

  // Login form (delegates is_admin() + workspace bootstrap strictly to serialized onAuthStateChange)
  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!adminClient) return;
    const alertEl = document.getElementById('auth-alert');
    const submitBtn = document.getElementById('login-submit-btn');
    const email = normalizeEmail(document.getElementById('login-email')?.value || '');
    const password = document.getElementById('login-password')?.value || '';

    if (!isValidEmail(email) || !password) {
      setInlineAlert(alertEl, 'Enter both a valid email address and password.');
      return;
    }

    setInlineAlert(alertEl, '');
    setButtonBusy(submitBtn, true, 'Signing in…');

    try {
      const { error } = await adminClient.auth.signInWithPassword({ email, password });
      if (error) throw error;

      document.getElementById('login-password').value = '';
      await Promise.resolve();
      await authQueue;
    } catch (err) {
      console.error('[KOVA Admin] Login failed:', err);
      setInlineAlert(alertEl, err?.message || 'Sign in failed. Verify your credentials.');
    } finally {
      setButtonBusy(submitBtn, false);
    }
  });

  // Forgot password email request
  document.getElementById('forgot-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!adminClient) return;
    const alertEl = document.getElementById('auth-alert');
    const submitBtn = document.getElementById('forgot-submit-btn');
    const email = normalizeEmail(document.getElementById('forgot-email')?.value || '');

    if (!isValidEmail(email)) {
      setInlineAlert(alertEl, 'Enter a valid admin email address.');
      return;
    }

    setInlineAlert(alertEl, '');
    setButtonBusy(submitBtn, true, 'Sending…');
    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const { error } = await adminClient.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
      setInlineAlert(
        alertEl,
        'If an admin account matches that email, a password reset link has been sent.',
        'success'
      );
    } catch (err) {
      console.error('[KOVA Admin] Reset password request failed:', err);
      setInlineAlert(alertEl, err?.message || 'Unable to send recovery email.');
    } finally {
      setButtonBusy(submitBtn, false);
    }
  });

  // Password recovery completion
  document.getElementById('recovery-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!adminClient) return;
    const alertEl = document.getElementById('auth-alert');
    const submitBtn = document.getElementById('recovery-submit-btn');
    const pw = document.getElementById('recovery-password')?.value || '';
    const pw2 = document.getElementById('recovery-password-confirm')?.value || '';

    if (pw.length < 8) {
      setInlineAlert(alertEl, 'New password must be at least 8 characters.');
      return;
    }
    if (pw !== pw2) {
      setInlineAlert(alertEl, 'Passwords do not match.');
      return;
    }

    setInlineAlert(alertEl, '');
    setButtonBusy(submitBtn, true, 'Updating…');
    try {
      const { data, error } = await adminClient.auth.updateUser({ password: pw });
      if (error) throw error;

      state.inRecoveryFlow = false;
      document.getElementById('recovery-password').value = '';
      document.getElementById('recovery-password-confirm').value = '';

      const isAdmin = await checkIsAdminRpc();
      if (!isAdmin) {
        pendingAuthAlert = { message: 'Access denied: not an admin account.', tone: 'error' };
        await adminClient.auth.signOut();
        clearWorkspaceData();
        showAuthGate('login', 'Access denied: not an admin account.');
        return;
      }

      state.user = data.user;
      state.isAdmin = true;
      loadedForUserId = data.user.id;
      showAdminWorkspace(data.user);
      showToast('Admin password updated');
      await refreshAllAdminData();
      startAdminRealtime();
    } catch (err) {
      console.error('[KOVA Admin] Password update failed:', err);
      setInlineAlert(alertEl, err?.message || 'Could not update password.');
    } finally {
      setButtonBusy(submitBtn, false);
    }
  });

  // Logout & refresh
  document.getElementById('admin-logout-btn')?.addEventListener('click', async () => {
    if (!adminClient) return;
    const btn = document.getElementById('admin-logout-btn');
    setButtonBusy(btn, true, 'Signing out…');
    try {
      pendingAuthAlert = { message: 'Signed out cleanly.', tone: 'success' };
      await adminClient.auth.signOut();
      await Promise.resolve();
      await authQueue;
    } catch (err) {
      pendingAuthAlert = null;
      console.error('[KOVA Admin] Logout error:', err);
      showToast('Failed to sign out', 'error');
    } finally {
      setButtonBusy(btn, false);
    }
  });

  document.getElementById('admin-refresh-btn')?.addEventListener('click', () => {
    refreshAllAdminData({ notify: true });
  });

  // KPI quick-jump cards
  document.getElementById('kpi-pending-card')?.addEventListener('click', () => {
    state.filters.orderStatus = 'pending';
    switchTab('orders');
    if (adminV2) {
      adminV2.onOrderFilterChanged();
    } else {
      renderOrderStatusPills();
      renderOrdersTable();
    }
  });

  document.getElementById('kpi-lowstock-card')?.addEventListener('click', () => {
    state.filters.productMode = 'low-stock';
    const sel = document.getElementById('products-filter');
    if (sel) sel.value = 'low-stock';
    switchTab('products');
    renderProductsTable();
  });

  // Tab navigation
  document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Products filters & search
  const debouncedProdSearch = debounce((val) => {
    state.filters.productSearch = val;
    renderProductsTable();
  }, 200);
  document.getElementById('products-search')?.addEventListener('input', (e) => {
    debouncedProdSearch(e.target.value);
  });
  document.getElementById('products-filter')?.addEventListener('change', (e) => {
    state.filters.productMode = e.target.value;
    renderProductsTable();
  });
  document.getElementById('add-product-btn')?.addEventListener('click', () => openProductModal(null));

  // Orders search
  const debouncedOrderSearch = debounce((val) => {
    state.filters.orderSearch = val;
    if (adminV2) {
      adminV2.onOrderFilterChanged();
    } else {
      renderOrdersTable();
    }
  }, 200);
  document.getElementById('orders-search')?.addEventListener('input', (e) => {
    debouncedOrderSearch(e.target.value);
  });

  // Product modal events
  document.getElementById('prod-title')?.addEventListener('input', (e) => {
    if (!state.slugManuallyEdited) {
      document.getElementById('prod-slug').value = slugify(e.target.value);
    }
  });
  document.getElementById('prod-slug')?.addEventListener('input', () => {
    state.slugManuallyEdited = true;
  });
  document.getElementById('prod-image-url')?.addEventListener('input', (e) => {
    if (state.pendingModalImageUpload) {
      clearPendingModalImageUpload({ clearStatus: true });
    }
    updateProductImagePreview(e.target.value);
  });
  document.getElementById('prod-image-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleProductImageFile(file);
  });

  const uploadZone = document.querySelector('.admin-upload-zone');
  if (uploadZone) {
    uploadZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadZone.classList.add('is-dragover');
    });
    uploadZone.addEventListener('dragleave', () => {
      uploadZone.classList.remove('is-dragover');
    });
    uploadZone.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadZone.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleProductImageFile(file);
    });
  }

  document.getElementById('prod-generate-variants-btn')?.addEventListener('click', generateProductVariantsMatrix);
  document.getElementById('product-form')?.addEventListener('submit', handleProductSaveSubmit);
  document.getElementById('product-modal-close')?.addEventListener('click', () => closeModal('product'));
  document.getElementById('product-cancel-btn')?.addEventListener('click', () => closeModal('product'));

  // Delete product confirm modal
  document.getElementById('del-prod-confirm-input')?.addEventListener('input', (e) => {
    const expected = state.pendingDeleteProduct?.title?.trim() || '';
    const matches = Boolean(expected) && e.target.value.trim() === expected;
    document.getElementById('del-prod-submit').disabled = !matches;
  });
  document.getElementById('delete-product-form')?.addEventListener('submit', handleConfirmDeleteProduct);
  document.getElementById('del-prod-close')?.addEventListener('click', () => closeModal('deleteProduct'));
  document.getElementById('del-prod-cancel')?.addEventListener('click', () => closeModal('deleteProduct'));

  // Delete promo confirm modal
  document.getElementById('del-promo-confirm')?.addEventListener('click', handleConfirmDeletePromo);
  document.getElementById('del-promo-cancel')?.addEventListener('click', () => closeModal('deletePromo'));

  // Modal backdrop clicks & Escape key
  [
    ['product-modal', 'product'],
    ['delete-product-modal', 'deleteProduct'],
    ['delete-promo-modal', 'deletePromo'],
  ].forEach(([domId, key]) => {
    const modal = document.getElementById(domId);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal && !state.isUploadingImage && !state.isSavingProduct) {
        closeModal(key);
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeModalKey && !state.isUploadingImage && !state.isSavingProduct) {
      e.preventDefault();
      closeModal(activeModalKey);
    }
  });

  // Promo create & site config forms
  document.getElementById('promo-create-form')?.addEventListener('submit', handleCreatePromoSubmit);
  document.getElementById('cfg-clear-sale-btn')?.addEventListener('click', () => {
    const saleEl = document.getElementById('cfg-sale-ends');
    if (saleEl) saleEl.value = '';
    showToast('Flash sale end date cleared — save config to apply');
  });
  document.getElementById('site-config-form')?.addEventListener('submit', handleSiteConfigSubmit);

  // Delegated click / change / submit for dynamic tables
  document.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (action === 'edit-product') {
      const prod = state.products.find((p) => p.id === actionEl.dataset.productId);
      if (prod) openProductModal(prod);
      return;
    }
    if (action === 'delete-product') {
      openDeleteProductModal(actionEl.dataset.productId);
      return;
    }
    if (action === 'toggle-product-active') {
      handleToggleProductActive(actionEl.dataset.productId);
      return;
    }
    if (action === 'filter-order-status') {
      state.filters.orderStatus = actionEl.dataset.status || 'all';
      if (adminV2) {
        adminV2.onOrderFilterChanged();
      } else {
        renderOrderStatusPills();
        renderOrdersTable();
      }
      return;
    }
    if (action === 'toggle-order-expand') {
      const id = actionEl.dataset.orderId;
      if (state.expandedOrderIds.has(id)) state.expandedOrderIds.delete(id);
      else state.expandedOrderIds.add(id);
      renderOrdersTable();
      return;
    }
    if (action === 'toggle-promo-active') {
      handleTogglePromoActive(actionEl.dataset.promoCode);
      return;
    }
    if (action === 'delete-promo') {
      openDeletePromoModal(actionEl.dataset.promoCode);
    }
  });

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (target?.dataset?.action === 'change-order-status') {
      if (adminV2) {
        adminV2.requestOrderStatusChange(target.dataset.orderId, target.value);
      } else {
        handleOrderStatusChange(target.dataset.orderId, target.value);
      }
    }
  });

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (form?.dataset?.action === 'save-payment-ref') {
      e.preventDefault();
      const input = form.querySelector('input[name="payment_ref"]');
      handleSavePaymentRef(form.dataset.orderId, input?.value || '');
    }
  });
}

async function initAdminApp() {
  applyTheme();
  initModalTraps();
  bindAdminEvents();
  adminV2 = initAdminV2({
    adminClient,
    state,
    showToast,
    mapSupabaseError,
    loadAdminProducts,
    renderProductsTable,
    renderOrdersTable,
    renderOrderStatusPills,
    renderTabCounts,
    openProductModal,
    setButtonBusy,
    commitOrderStatusChange: handleOrderStatusChange,
  });

  if (!isSupabaseConfigured || !adminClient) {
    document.getElementById('auth-config-warning')?.classList.remove('hidden');
    document.getElementById('login-submit-btn').disabled = true;
    document.getElementById('show-forgot-btn').disabled = true;
    showAuthGate('login');
    return;
  }

  showAuthGate('checking');
  let initialAuthResolved = false;
  adminClient.auth.onAuthStateChange((event, session) => {
    initialAuthResolved = true;
    enqueueAuthHandling(session, event);
  });
  try {
    const { data } = await adminClient.auth.getSession();
    if (!initialAuthResolved) {
      initialAuthResolved = true;
      await enqueueAuthHandling(data?.session || null);
    }
  } catch (err) {
    console.error('[KOVA Admin] getSession fallback error:', err);
    if (!initialAuthResolved) {
      showAuthGate('login', 'Unable to verify session. Please sign in again.');
    }
  }
}

const bootAdminApp = () => {
  resetBodyScrollLock();
  initAdminApp();
};

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', bootAdminApp);
} else {
  bootAdminApp();
}
