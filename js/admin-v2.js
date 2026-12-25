/**
 * KOVA Admin Studio v2 Operations Suite
 *
 * Zero-dependency ES module extending js/admin.js with:
 *   - Server-accurate KPIs & status pill counts via get_admin_dashboard_metrics() + 14-day SVG Sparkline
 *   - Server-side Order Pagination (.range() + exact counts) & safe .or() search
 *   - OWASP CWE-1236 CSV exports (Orders, Products, Subscribers)
 *   - Shipment Tracking, private Admin Notes & Printable Packing Slip
 *   - Confirmation guard before irreversible cancelled/refunded transitions
 *   - Inline Quick Stock Steppers (-1/+1/+5) & Clone Product action
 *   - Audience & Restock Demand Tab + Live Announcement Preview
 */

import { SITE_CONFIG } from './config.js';
import {
  createFocusTrap,
  escapeHtml,
  formatMoney,
  formatOrderDate,
  getCompareAtPriceUsd,
  getEffectivePriceUsd,
  isProductOnSale,
  lockBodyScroll,
  safeNumber,
  unlockBodyScroll,
} from './utils.js';
import { downloadCsvFile, sanitizePostgrestSearch } from './features-v2.js';

const ADMIN_PAGE_SIZE = 25;
const TRACKING_CARRIERS = ['DHL Express', 'BlueDart', 'Delhivery', 'FedEx', 'UPS', 'India Post'];

export function initAdminV2(ctx) {
  const {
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
    commitOrderStatusChange,
  } = ctx;

  const v2 = {
    metrics: null,
    orderPage: 1,
    orderTotalCount: 0,
    subscribers: [],
    subscribersError: '',
    subscribersTruncated: false,
    restockRequests: [],
    restockError: '',
    restockTruncated: false,
    audienceSearch: '',
    reviews: [],
    reviewsTruncated: false,
    reviewsSearch: '',
    reviewsRating: 'all',
    pendingStatusConfirm: null,
    pendingConfirmKey: '',
    pendingConfirmTimer: null,
    restockPicker: null,
    restockNotifyOffer: null,
    restockSendingKey: '',
  };

  function consumeInlineConfirm(key, triggerEl, confirmLabel) {
    if (v2.pendingConfirmKey === key) {
      v2.pendingConfirmKey = '';
      if (v2.pendingConfirmTimer) {
        clearTimeout(v2.pendingConfirmTimer);
        v2.pendingConfirmTimer = null;
      }
      return true;
    }
    v2.pendingConfirmKey = key;
    if (v2.pendingConfirmTimer) clearTimeout(v2.pendingConfirmTimer);
    if (triggerEl) {
      const orig = triggerEl.dataset.origConfirmLabel || triggerEl.textContent || '';
      triggerEl.dataset.origConfirmLabel = orig;
      triggerEl.textContent = confirmLabel;
      triggerEl.classList.add('bg-red-600', 'text-white');
    }
    v2.pendingConfirmTimer = setTimeout(() => {
      v2.pendingConfirmKey = '';
      v2.pendingConfirmTimer = null;
      if (triggerEl?.isConnected && triggerEl.dataset.origConfirmLabel !== undefined) {
        triggerEl.textContent = triggerEl.dataset.origConfirmLabel;
        delete triggerEl.dataset.origConfirmLabel;
        triggerEl.classList.remove('bg-red-600', 'text-white');
      }
    }, 3500);
    return false;
  }

  const confirmModal = document.getElementById('confirm-order-status-modal');
  const confirmTrap = confirmModal ? createFocusTrap(confirmModal) : null;
  let confirmOpen = false;

  // -------------------------------------------------------------------------
  // 1. Server-Accurate KPIs, Status Pill Counts + 14-Day SVG Revenue Sparkline
  // -------------------------------------------------------------------------
  async function loadServerMetrics() {
    if (!adminClient || !state.isAdmin) return null;
    try {
      const { data, error } = await adminClient.rpc('get_admin_dashboard_metrics');
      if (error || !data) return null;
      v2.metrics = data;
      applyServerMetricsToUI();
      return data;
    } catch {
      return null;
    }
  }

  function syncOrderStatusPillCounts() {
    const m = v2.metrics;
    const container = document.getElementById('orders-status-pills');
    if (!m || !container) return;

    const countMap = {
      all: safeNumber(m.total_orders, 0),
      pending: safeNumber(m.pending_orders, 0),
      paid: safeNumber(m.paid_orders, 0),
      shipped: safeNumber(m.shipped_orders, 0),
      delivered: safeNumber(m.delivered_orders, 0),
      cancelled: safeNumber(m.cancelled_orders, 0),
      refunded: safeNumber(m.refunded_orders, 0),
    };

    container.querySelectorAll('[data-action="filter-order-status"]').forEach((btn) => {
      const status = btn.dataset.status;
      const badge = btn.querySelector('span');
      if (badge && status in countMap) {
        badge.textContent = String(countMap[status]);
      }
    });
  }

  function applyServerMetricsToUI() {
    const m = v2.metrics;
    if (!m) return false;

    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    set('kpi-total-orders', String(safeNumber(m.total_orders, 0)));
    set('kpi-orders-sub', `${safeNumber(m.delivered_orders, 0)} delivered · AOV ${formatMoney(m.aov_usd, 'INR', state.siteConfig?.usd_to_inr)}`);
    set('kpi-pending-orders', String(safeNumber(m.pending_orders, 0)));
    set('kpi-revenue-usd', formatMoney(m.revenue_usd, 'INR', state.siteConfig?.usd_to_inr));
    set('kpi-low-stock', String(safeNumber(m.low_stock_count, 0)));
    set('tab-count-orders', String(safeNumber(m.total_orders, 0)));
    set(
      'tab-count-audience',
      String(safeNumber(m.subscribers_count, 0) + safeNumber(m.restock_requests_count, 0))
    );

    syncOrderStatusPillCounts();
    renderRevenueSparkline(Array.isArray(m.daily_revenue_14d) ? m.daily_revenue_14d : []);
    return true;
  }

  function renderRevenueSparkline(series) {
    const host = document.getElementById('admin-analytics-strip');
    const svgHost = document.getElementById('admin-revenue-sparkline');
    const summaryEl = document.getElementById('admin-sparkline-summary');
    if (!host || !svgHost || series.length === 0) return;

    host.classList.remove('hidden');
    const maxRev = Math.max(1, ...series.map((d) => safeNumber(d.revenue_usd, 0)));
    const sum14d = series.reduce((s, d) => s + safeNumber(d.revenue_usd, 0), 0);
    const ord14d = series.reduce((s, d) => s + safeNumber(d.orders, 0), 0);

    if (summaryEl) {
      summaryEl.textContent = `14-Day Revenue: ${formatMoney(sum14d, 'INR', state.siteConfig?.usd_to_inr)} (${ord14d} order${ord14d === 1 ? '' : 's'}) · ${safeNumber(v2.metrics?.subscribers_count, 0)} subscribers · ${safeNumber(v2.metrics?.restock_requests_count, 0)} restock alerts`;
    }

    const width = 420;
    const height = 68;
    const gap = 6;
    const barW = Math.floor((width - gap * (series.length - 1)) / series.length);

    const bars = series
      .map((d, i) => {
        const rev = safeNumber(d.revenue_usd, 0);
        const h = rev > 0 ? Math.max(6, Math.round((rev / maxRev) * (height - 10))) : 3;
        const x = i * (barW + gap);
        const y = height - h;
        const label = `${d.day}: ${formatMoney(rev, 'INR', state.siteConfig?.usd_to_inr)} (${safeNumber(d.orders, 0)} orders)`;
        return `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" tabindex="0" role="img" aria-label="${escapeHtml(label)}" data-sparkline-label="${escapeHtml(label)}" class="admin-sparkline-bar ${rev === 0 ? 'is-zero' : ''}"><title>${escapeHtml(label)}</title></rect>`;
      })
      .join('');

    svgHost.innerHTML = `<svg viewBox="0 0 ${width} ${height}" class="w-full h-16" role="img" aria-label="14-day revenue bar chart">${bars}</svg><p id="admin-sparkline-detail" aria-live="polite" class="mt-1.5 text-[11px] font-mono text-obsidian/65 dark:text-white/65 min-h-[1rem]">Hover, tap, or focus a bar for daily totals</p>`;
    if (!svgHost.dataset.sparklineBound) {
      svgHost.dataset.sparklineBound = '1';
      const showLabel = (evt) => {
        const bar = evt.target?.closest?.('[data-sparkline-label]');
        const detailEl = svgHost.querySelector('#admin-sparkline-detail');
        if (bar && detailEl) detailEl.textContent = bar.dataset.sparklineLabel;
      };
      svgHost.addEventListener('mouseover', showLabel);
      svgHost.addEventListener('focusin', showLabel);
      svgHost.addEventListener('click', showLabel);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Server-Side Paginated Orders Query, Private Notes & Pagination Bar
  // -------------------------------------------------------------------------
  function isMissingAdminNotesTableError(err) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || '');
    return (
      code === '42P01' ||
      code === 'PGRST205' ||
      (/order_admin_notes/i.test(msg) && /does not exist|schema cache|not find the table/i.test(msg))
    );
  }

  async function attachOrderAdminNotes(orders) {
    if (!Array.isArray(orders) || orders.length === 0) return [];
    const orderNumbers = [...new Set(orders.map((o) => o?.order_number).filter(Boolean))];
    if (orderNumbers.length === 0) return orders;

    const { data, error } = await adminClient
      .from('order_admin_notes')
      .select('order_number, admin_notes')
      .in('order_number', orderNumbers);

    if (error) {
      if (isMissingAdminNotesTableError(error)) {
        return orders;
      }
      throw error;
    }

    const notesByOrderNumber = new Map(
      (Array.isArray(data) ? data : []).map((row) => [row.order_number, row.admin_notes ?? null])
    );

    return orders.map((order) => ({
      ...order,
      admin_notes: notesByOrderNumber.has(order.order_number)
        ? notesByOrderNumber.get(order.order_number)
        : (order.admin_notes ?? null),
    }));
  }

  async function saveOrderAdminNote(orderNumber, notes) {
    if (!orderNumber) return;
    if (notes) {
      const { error } = await adminClient
        .from('order_admin_notes')
        .upsert(
          { order_number: orderNumber, admin_notes: notes },
          { onConflict: 'order_number' }
        );
      if (error) throw error;
      return;
    }

    const { error } = await adminClient
      .from('order_admin_notes')
      .delete()
      .eq('order_number', orderNumber);
    if (error) throw error;
  }

  async function loadPaginatedOrders(page = v2.orderPage) {
    if (!adminClient || !state.isAdmin) return false;
    const safePage = Math.max(1, Math.floor(safeNumber(page, 1)));
    const from = (safePage - 1) * ADMIN_PAGE_SIZE;
    const to = from + ADMIN_PAGE_SIZE - 1;

    let query = adminClient
      .from('orders')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false });

    if (state.filters.orderStatus && state.filters.orderStatus !== 'all') {
      query = query.eq('status', state.filters.orderStatus);
    }

    const q = sanitizePostgrestSearch(state.filters.orderSearch);
    if (q) {
      query = query.or(`order_number.ilike.*${q}*,customer_email.ilike.*${q}*,customer_name.ilike.*${q}*`);
    }

    const { data, count, error } = await query.range(from, to);
    if (error) throw error;

    const orders = await attachOrderAdminNotes(Array.isArray(data) ? data : []);
    const totalCount = safeNumber(count, orders.length);
    const totalPages = Math.max(1, Math.ceil(totalCount / ADMIN_PAGE_SIZE));
    if (safePage > totalPages && orders.length === 0 && totalCount > 0) {
      return loadPaginatedOrders(totalPages);
    }
    v2.orderPage = safePage;
    v2.orderTotalCount = totalCount;
    state.orders = orders;
    renderOrdersPagination();
    return true;
  }

  function renderOrdersPagination() {
    const bar = document.getElementById('orders-pagination');
    if (!bar) return;
    const totalPages = Math.max(1, Math.ceil(v2.orderTotalCount / ADMIN_PAGE_SIZE));
    if (v2.orderTotalCount <= ADMIN_PAGE_SIZE) {
      bar.innerHTML = `<span class="text-[11px] font-mono text-obsidian/60 dark:text-white/60">Showing ${state.orders.length} of ${v2.orderTotalCount} orders</span>`;
      return;
    }

    bar.innerHTML = `
      <span class="text-[11px] font-mono text-obsidian/60 dark:text-white/60">
        Page ${v2.orderPage} of ${totalPages} (${v2.orderTotalCount} matching orders)
      </span>
      <div class="flex items-center gap-2">
        <button type="button" data-admin-v2="orders-prev" ${v2.orderPage <= 1 ? 'disabled' : ''} class="px-3 py-1 rounded-full text-xs font-semibold border border-black/12 dark:border-white/15 disabled:opacity-40">&larr; Prev</button>
        <button type="button" data-admin-v2="orders-next" ${v2.orderPage >= totalPages ? 'disabled' : ''} class="px-3 py-1 rounded-full text-xs font-semibold border border-black/12 dark:border-white/15 disabled:opacity-40">Next &rarr;</button>
      </div>
    `;
  }

  // -------------------------------------------------------------------------
  // 3. Audience (Subscribers) & Restock Demand Tab
  // -------------------------------------------------------------------------
  async function loadAudienceData({ render = true } = {}) {
    if (!adminClient || !state.isAdmin) return;
    try {
      const [subsRes, restockRes] = await Promise.all([
        adminClient.from('subscribers').select('*').order('created_at', { ascending: false }).limit(500),
        adminClient
          .from('restock_requests')
          .select('id, product_id, variant_id, email, created_at, notified_at')
          .order('created_at', { ascending: false })
          .limit(500),
      ]);
      if (subsRes.error) {
        console.error('[KOVA Admin v2] Subscribers load error:', subsRes.error);
        v2.subscribersError = mapSupabaseError(subsRes.error, 'Could not load newsletter subscribers.');
      } else if (Array.isArray(subsRes.data)) {
        v2.subscribersError = '';
        v2.subscribers = subsRes.data;
        v2.subscribersTruncated = subsRes.data.length >= 500;
      }
      if (restockRes.error) {
        console.error('[KOVA Admin v2] Restock requests load error:', restockRes.error);
        v2.restockError = mapSupabaseError(restockRes.error, 'Could not load restock demand queue.');
      } else if (Array.isArray(restockRes.data)) {
        v2.restockError = '';
        v2.restockRequests = restockRes.data;
        v2.restockTruncated = restockRes.data.length >= 500;
      }
      if (render) {
        renderAudiencePanel();
      }
      const countEl = document.getElementById('tab-count-audience');
      if (countEl && !v2.metrics) {
        countEl.textContent = String(v2.subscribers.length + v2.restockRequests.length);
      }
    } catch (err) {
      console.warn('[KOVA Admin v2] Audience load warning:', err);
    }
  }

  async function applyStockIncrement(prod, targetVariantId, delta) {
    const pid = prod.id;
    const variants = Array.isArray(prod.product_variants) ? prod.product_variants : [];
    if (targetVariantId) {
      const { data, error } = await adminClient.rpc('increment_variant_stock', {
        p_variant_id: targetVariantId,
        p_delta: delta,
      });
      if (error) {
        if (/increment_variant_stock|PGRST202/i.test(`${error.message || ''} ${error.code || ''}`)) {
          const updatedVariants = variants.map((v) => ({
            color: v.color || 'Default',
            option: v.option || 'Standard',
            price_usd: safeNumber(v.price_usd, 0),
            compare_at_price_usd:
              v.compare_at_price_usd !== null && v.compare_at_price_usd !== undefined
                ? safeNumber(v.compare_at_price_usd, null)
                : null,
            image_url: v.image_url || null,
            stock:
              v.id === targetVariantId
                ? Math.max(0, Math.floor(safeNumber(v.stock, 0)) + delta)
                : Math.max(0, Math.floor(safeNumber(v.stock, 0))),
            sku: v.sku || null,
          }));
          const { error: fallbackErr } = await adminClient.rpc('save_product_variants', {
            p_product_id: pid,
            p_variants: updatedVariants,
          });
          if (fallbackErr) throw fallbackErr;
          const target = variants.find((v) => v.id === targetVariantId);
          return {
            stock: Math.max(0, Math.floor(safeNumber(target?.stock, 0)) + delta),
            variantLabel: target ? `${target.color} / ${target.option}` : '',
          };
        }
        throw error;
      }
      return {
        stock: safeNumber(data?.stock, 0),
        variantLabel: data?.color && data?.option ? `${data.color} / ${data.option}` : '',
      };
    }

    const nextStock = Math.max(0, Math.floor(safeNumber(prod.stock, 0)) + delta);
    const { error } = await adminClient.from('products').update({ stock: nextStock }).eq('id', pid);
    if (error) throw error;
    return { stock: nextStock, variantLabel: '' };
  }

  async function handleRestockTarget(prod, targetVariantId, delta, triggerBtn = null) {
    if (!prod || !Number.isFinite(delta) || delta === 0) return;
    if (triggerBtn) setButtonBusy(triggerBtn, true, 'Updating…');
    try {
      const res = await applyStockIncrement(prod, targetVariantId, delta);
      await Promise.all([
        loadAdminProducts(),
        loadServerMetrics(),
        loadAudienceData({ render: false }),
      ]);
      renderProductsTable();

      const freshProd = state.products.find((p) => p.id === prod.id) || prod;
      const freshVars = Array.isArray(freshProd.product_variants) ? freshProd.product_variants : [];
      const targetVar = targetVariantId ? freshVars.find((v) => v.id === targetVariantId) || null : null;
      const includeProductWide = !targetVariantId || freshVars.length <= 1;

      const waitingMatches = v2.restockRequests.filter((r) => {
        if (r.product_id !== prod.id || r.notified_at) return false;
        if (targetVariantId) {
          return r.variant_id === targetVariantId || (includeProductWide && !r.variant_id);
        }
        return !r.variant_id;
      });

      const label = targetVar
        ? `${freshProd.title} (${targetVar.color} / ${targetVar.option})`
        : res.variantLabel
          ? `${freshProd.title} (${res.variantLabel})`
          : freshProd.title;

      v2.restockPicker = null;
      if (delta > 0 && res.stock > 0 && waitingMatches.length > 0) {
        v2.restockNotifyOffer = {
          productId: prod.id,
          variantId: targetVariantId || null,
          includeProductWide,
          label,
          pendingCount: waitingMatches.length,
        };
      } else if (v2.restockNotifyOffer?.productId === prod.id) {
        v2.restockNotifyOffer = null;
      }

      renderAudiencePanel();
      showToast(`${label}: stock updated to ${res.stock}`);
    } catch (err) {
      showToast(mapSupabaseError(err, 'Stock update failed.'), 'error');
    } finally {
      if (triggerBtn?.isConnected) setButtonBusy(triggerBtn, false);
    }
  }

  async function sendRestockNotifications({
    productId,
    variantId = null,
    includeProductWide = false,
    triggerEl = null,
  }) {
    if (!adminClient || !state.isAdmin || !productId || v2.restockSendingKey) return;
    v2.restockSendingKey = `${productId}::${variantId || '__product__'}`;
    if (triggerEl) setButtonBusy(triggerEl, true, 'Sending…');

    try {
      const { data, error } = await adminClient.functions.invoke('send-restock-notification', {
        body: {
          product_id: productId,
          variant_id: variantId || null,
          include_product_wide: Boolean(includeProductWide),
        },
      });
      if (error) {
        let detail = error.message || '';
        if (typeof error?.context?.json === 'function') {
          const errJson = await error.context.json().catch(() => null);
          if (errJson?.error) detail = errJson.error;
        }
        throw new Error(detail || 'Failed to invoke send-restock-notification Edge Function.');
      }

      const sentCount = safeNumber(data?.notified_count, 0);
      const failedCount = safeNumber(data?.failed_count, 0);
      v2.restockNotifyOffer = null;
      await Promise.all([loadAudienceData(), loadServerMetrics()]);

      if (sentCount === 0 && failedCount === 0) {
        showToast(data?.message || 'All waiting customers have already been notified.');
      } else if (failedCount > 0) {
        showToast(`Notified ${sentCount} waiting customer(s); ${failedCount} failed.`, 'error');
      } else {
        showToast(`Sent back-in-stock email to ${sentCount} waiting customer${sentCount === 1 ? '' : 's'}`);
      }
    } catch (err) {
      showToast(mapSupabaseError(err, 'Could not send restock notification emails.'), 'error');
    } finally {
      v2.restockSendingKey = '';
      if (triggerEl?.isConnected) setButtonBusy(triggerEl, false);
      renderAudiencePanel();
    }
  }

  function renderAudiencePanel() {
    const subsTbody = document.getElementById('subscribers-table-body');
    const restockBody = document.getElementById('restock-demand-body');
    const q = v2.audienceSearch.trim().toLowerCase();

    if (subsTbody) {
      if (v2.subscribersError) {
        subsTbody.innerHTML = `<tr><td colspan="3" class="text-center py-8 text-xs font-semibold text-red-600 dark:text-red-400">${escapeHtml(v2.subscribersError)}</td></tr>`;
      } else {
        const filtered = q
          ? v2.subscribers.filter((s) => String(s.email || '').toLowerCase().includes(q))
          : v2.subscribers;
        const capNotice = v2.subscribersTruncated
          ? `<tr><td colspan="3" class="px-4 py-2 text-[11px] font-mono text-amber-800 dark:text-amber-300 bg-amber-500/10">Showing latest 500 subscribers. Older records are omitted.</td></tr>`
          : '';
        subsTbody.innerHTML =
          filtered.length === 0
            ? `<tr><td colspan="3" class="text-center py-8 text-xs text-obsidian/60 dark:text-white/60">No subscribers match.</td></tr>`
            : capNotice +
              filtered
                .map(
                  (s) => `
              <tr class="admin-row">
                <td class="font-mono text-xs font-semibold">${escapeHtml(s.email)}</td>
                <td class="text-xs text-obsidian/65 dark:text-white/65">${escapeHtml(formatOrderDate(s.created_at, 'INR'))}</td>
                <td class="text-right">
                  <button type="button" data-admin-v2="delete-subscriber" data-sub-id="${escapeHtml(s.id)}" class="px-3 py-1 rounded-full text-[11px] font-semibold text-red-600 dark:text-red-400 border border-red-500/20 hover:bg-red-500/10">Remove</button>
                </td>
              </tr>
            `
                )
                .join('');
      }
    }

    if (restockBody) {
      if (v2.restockError) {
        restockBody.innerHTML = `<p role="alert" class="text-xs font-semibold text-red-600 dark:text-red-400 py-6 text-center">${escapeHtml(v2.restockError)}</p>`;
        return;
      }
      const byProduct = new Map();
      for (const req of v2.restockRequests) {
        if (!req?.product_id) continue;
        if (!byProduct.has(req.product_id)) byProduct.set(req.product_id, []);
        byProduct.get(req.product_id).push(req);
      }

      if (byProduct.size === 0) {
        restockBody.innerHTML = `<p class="text-xs text-obsidian/60 dark:text-white/60 py-6 text-center">No customer restock alerts queued.</p>`;
        return;
      }

      const restockCapNotice = v2.restockTruncated
        ? `<p class="px-3 py-2 rounded-xl text-[11px] font-mono text-amber-800 dark:text-amber-300 bg-amber-500/10">Showing latest 500 restock requests. Older records are omitted.</p>`
        : '';

      restockBody.innerHTML = restockCapNotice + Array.from(byProduct.entries())
        .map(([pid, prodReqs]) => {
          const prod = state.products.find((p) => p.id === pid);
          const title = prod?.title || pid;
          const stock = safeNumber(prod?.stock, 0);
          const variants = Array.isArray(prod?.product_variants) ? prod.product_variants : [];
          const variantById = new Map(variants.filter((v) => v?.id).map((v) => [v.id, v]));

          const totalReqs = prodReqs.length;
          const notifiedTotal = prodReqs.filter((r) => Boolean(r.notified_at)).length;
          const pendingTotal = totalReqs - notifiedTotal;

          const byVariant = new Map();
          for (const r of prodReqs) {
            const vKey = r.variant_id || '__product__';
            if (!byVariant.has(vKey)) byVariant.set(vKey, []);
            byVariant.get(vKey).push(r);
          }

          // Inline [Color] [Option] [qty] picker for multi-variant products
          let pickerHtml = '';
          if (v2.restockPicker?.productId === pid && variants.length > 1) {
            const uniqueColors = [...new Set(variants.map((v) => String(v.color || 'Default')))];
            const activeColor = uniqueColors.includes(v2.restockPicker.color)
              ? v2.restockPicker.color
              : uniqueColors[0];
            const optionsForColor = variants.filter((v) => String(v.color || 'Default') === activeColor);
            const activeOption = optionsForColor.some(
              (v) => String(v.option || 'Standard') === v2.restockPicker.option
            )
              ? v2.restockPicker.option
              : String(optionsForColor[0]?.option || 'Standard');
            const deltaVal = Math.max(1, Math.floor(safeNumber(v2.restockPicker.delta, 10)));

            pickerHtml = `
              <form data-admin-v2="restock-picker-form" data-product-id="${escapeHtml(pid)}" class="p-3 rounded-xl bg-white dark:bg-darkcard border border-vermilion/30 flex flex-wrap items-end gap-2.5">
                <div>
                  <label class="block font-mono text-[10px] uppercase text-obsidian/60 dark:text-white/60 mb-1">Color</label>
                  <select data-restock-field="color" data-product-id="${escapeHtml(pid)}" class="px-2.5 py-1.5 rounded-lg text-xs bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10">
                    ${uniqueColors
                      .map(
                        (c) =>
                          `<option value="${escapeHtml(c)}" ${c === activeColor ? 'selected' : ''}>${escapeHtml(c)}</option>`
                      )
                      .join('')}
                  </select>
                </div>
                <div>
                  <label class="block font-mono text-[10px] uppercase text-obsidian/60 dark:text-white/60 mb-1">Option</label>
                  <select data-restock-field="option" data-product-id="${escapeHtml(pid)}" class="px-2.5 py-1.5 rounded-lg text-xs bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10">
                    ${optionsForColor
                      .map((v) => {
                        const opt = String(v.option || 'Standard');
                        return `<option value="${escapeHtml(opt)}" ${opt === activeOption ? 'selected' : ''}>${escapeHtml(opt)} (Stock: ${safeNumber(v.stock, 0)})</option>`;
                      })
                      .join('')}
                  </select>
                </div>
                <div>
                  <label class="block font-mono text-[10px] uppercase text-obsidian/60 dark:text-white/60 mb-1">Qty</label>
                  <input type="number" min="1" max="10000" step="1" required value="${deltaVal}" data-restock-field="qty" data-product-id="${escapeHtml(pid)}" class="w-20 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
                </div>
                <button type="submit" class="px-3.5 py-1.5 rounded-full bg-vermilion text-white text-[11px] font-semibold hover:opacity-95">
                  Apply Restock
                </button>
                <button type="button" data-admin-v2="close-restock-picker" class="px-3 py-1.5 rounded-full border border-black/15 dark:border-white/15 text-[11px] font-semibold">
                  Cancel
                </button>
              </form>
            `;
          }

          // Post-restock notification prompt banner
          let notifyOfferHtml = '';
          const offer = v2.restockNotifyOffer;
          if (offer && offer.productId === pid) {
            const liveWaiting = prodReqs.filter((r) => {
              if (r.notified_at) return false;
              if (offer.variantId) {
                return r.variant_id === offer.variantId || (offer.includeProductWide && !r.variant_id);
              }
              return !r.variant_id;
            });
            if (liveWaiting.length > 0) {
              notifyOfferHtml = `
                <div class="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2.5">
                  <p class="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                    Notify ${liveWaiting.length} waiting customer${liveWaiting.length === 1 ? '' : 's'} for ${escapeHtml(offer.label)}?
                  </p>
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      data-admin-v2="send-restock-notify"
                      data-product-id="${escapeHtml(pid)}"
                      data-variant-id="${escapeHtml(offer.variantId || '')}"
                      data-include-product-wide="${offer.includeProductWide ? 'true' : 'false'}"
                      ${v2.restockSendingKey ? 'disabled' : ''}
                      class="px-3.5 py-1.5 rounded-full bg-emerald-600 text-white text-[11px] font-semibold hover:opacity-90 disabled:opacity-50"
                    >Notify ${liveWaiting.length} Waiting</button>
                    <button type="button" data-admin-v2="dismiss-restock-notify" class="px-2.5 py-1 rounded-full border border-black/15 dark:border-white/15 text-[11px] font-semibold">Dismiss</button>
                  </div>
                </div>
              `;
            }
          }

          const variantRowsHtml = Array.from(byVariant.entries())
            .map(([vKey, varReqs]) => {
              const explicitVar = vKey !== '__product__' ? variantById.get(vKey) || null : null;
              const targetVar = explicitVar || (variants.length === 1 ? variants[0] : null);
              const variantLabel = explicitVar
                ? `${explicitVar.color} / ${explicitVar.option}`
                : vKey !== '__product__'
                  ? 'Archived Variation'
                  : targetVar
                    ? `${targetVar.color} / ${targetVar.option}`
                    : variants.length > 1
                      ? 'Any Variation'
                      : 'Standard';
              const varStock = targetVar ? safeNumber(targetVar.stock, 0) : stock;
              const subTotal = varReqs.length;
              const subNotified = varReqs.filter((r) => Boolean(r.notified_at)).length;
              const subPending = subTotal - subNotified;
              const canNotify = subPending > 0 && varStock > 0 && !v2.restockSendingKey;
              const includeProductWide = variants.length <= 1 || !targetVar;

              return `
                <div class="p-3 rounded-xl bg-white dark:bg-darkcard border border-black/6 dark:border-white/8 space-y-2">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p class="text-xs font-semibold">
                        ${escapeHtml(title)} — ${escapeHtml(variantLabel)}:
                        <span class="font-mono font-bold text-vermilion">${subTotal} request${subTotal === 1 ? '' : 's'}</span>
                      </p>
                      <p class="font-mono text-[10px] text-obsidian/60 dark:text-white/60">
                        Notified ${subNotified} of ${subTotal} waiting · Stock:
                        <strong class="${varStock === 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}">${varStock}</strong>
                      </p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                      ${
                        targetVar?.id
                          ? `<button type="button" data-admin-v2="restock-variant-10" data-product-id="${escapeHtml(pid)}" data-variant-id="${escapeHtml(targetVar.id)}" data-delta="10" class="px-2.5 py-1 rounded-full bg-offwhite dark:bg-darkbg border border-black/12 dark:border-white/15 text-[11px] font-semibold hover:border-vermilion">+10 Stock</button>`
                          : ''
                      }
                      ${
                        subPending > 0
                          ? `<button
                              type="button"
                              data-admin-v2="send-restock-notify"
                              data-product-id="${escapeHtml(pid)}"
                              data-variant-id="${escapeHtml(targetVar?.id || '')}"
                              data-include-product-wide="${includeProductWide ? 'true' : 'false'}"
                              ${canNotify ? '' : 'disabled'}
                              title="${varStock <= 0 ? 'Restock above 0 before sending emails' : 'Send back-in-stock email to unnotified customers'}"
                              class="px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[11px] font-semibold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
                            >Notify ${subPending}</button>`
                          : `<span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[10px] font-bold">All Notified</span>`
                      }
                    </div>
                  </div>
                  <div class="flex flex-wrap gap-1.5">
                    ${varReqs
                      .map((r) => {
                        const isSent = Boolean(r.notified_at);
                        return `
                          <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 font-mono text-[10px]">
                            <span>${escapeHtml(r.email)}</span>
                            <span class="${isSent ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-obsidian/55 dark:text-white/55'}" ${isSent ? `title="Notified ${escapeHtml(formatOrderDate(r.notified_at, 'INR'))}"` : ''}>
                              ${isSent ? 'Notified' : 'Waiting'}
                            </span>
                          </span>
                        `;
                      })
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('');

          return `
            <div class="p-4 rounded-2xl bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p class="font-bold text-xs">${escapeHtml(title)}</p>
                  <p class="font-mono text-[10px] text-obsidian/60 dark:text-white/60">
                    Total: ${totalReqs} request${totalReqs === 1 ? '' : 's'} · ${pendingTotal} unnotified · Notified ${notifiedTotal} of ${totalReqs} waiting · Total stock: <strong class="${stock === 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}">${stock}</strong>
                  </p>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button type="button" data-admin-v2="restock-open-or-apply" data-product-id="${escapeHtml(pid)}" data-delta="10" class="px-3 py-1 rounded-full bg-obsidian dark:bg-white text-white dark:text-obsidian text-[11px] font-semibold">Restock +10</button>
                  <button type="button" data-admin-v2="clear-restock" data-product-id="${escapeHtml(pid)}" class="px-3 py-1 rounded-full border border-black/15 dark:border-white/15 text-[11px] font-semibold hover:border-red-500 hover:text-red-600">Clear Queue</button>
                </div>
              </div>
              ${pickerHtml}
              ${notifyOfferHtml}
              <div class="space-y-2">${variantRowsHtml}</div>
            </div>
          `;
        })
        .join('');
    }
  }

  // -------------------------------------------------------------------------
  // 3B. Customer Product Reviews Moderation (Phase 4 — Strict XSS textContent)
  // -------------------------------------------------------------------------
  function getFilteredReviews() {
    const q = v2.reviewsSearch.trim().toLowerCase();
    const ratingFilter = v2.reviewsRating;

    return v2.reviews.filter((rev) => {
      if (ratingFilter !== 'all' && Number(rev.rating) !== Number(ratingFilter)) {
        return false;
      }
      if (q) {
        const prod = state.products.find((p) => p.id === rev.product_id);
        const hay = [
          prod?.title || '',
          rev.product_id || '',
          rev.reviewer_name || '',
          rev.comment || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderReviewsTable() {
    const countEl = document.getElementById('tab-count-reviews');
    if (countEl) {
      countEl.textContent = String(v2.reviews.length);
    }

    const tbody = document.getElementById('reviews-table-body');
    if (!tbody) return;

    const list = getFilteredReviews();
    if (list.length === 0) {
      const emptyTr = document.createElement('tr');
      const emptyTd = document.createElement('td');
      emptyTd.colSpan = 6;
      emptyTd.className = 'text-center py-12 text-xs text-obsidian/60 dark:text-white/60';
      emptyTd.textContent =
        v2.reviews.length === 0
          ? 'No customer reviews submitted yet.'
          : 'No reviews match your current search or rating filter.';
      emptyTr.appendChild(emptyTd);
      tbody.replaceChildren(emptyTr);
      return;
    }

    const rows = list.map((rev) => {
      const tr = document.createElement('tr');
      tr.className = 'admin-row';

      // 1. Product
      const prodTd = document.createElement('td');
      const prod = state.products.find((p) => p.id === rev.product_id);
      const prodTitle = document.createElement('div');
      prodTitle.className = 'font-bold text-xs max-w-[200px] truncate';
      prodTitle.textContent = prod?.title || String(rev.product_id || 'Unknown Product');
      const prodIdSub = document.createElement('div');
      prodIdSub.className = 'font-mono text-[10px] text-obsidian/60 dark:text-white/60';
      prodIdSub.textContent = String(rev.product_id || '');
      prodTd.append(prodTitle, prodIdSub);

      // 2. Reviewer
      const userTd = document.createElement('td');
      const authorRow = document.createElement('div');
      authorRow.className = 'flex flex-wrap items-center gap-1.5';
      const authorEl = document.createElement('div');
      authorEl.className = 'font-semibold text-xs';
      authorEl.textContent = String(rev.reviewer_name || 'KOVA Customer');
      authorRow.appendChild(authorEl);
      if (rev.verified_purchase === true) {
        const verifiedBadge = document.createElement('span');
        verifiedBadge.className =
          'px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[9px] font-bold uppercase';
        verifiedBadge.textContent = 'Verified Purchase';
        authorRow.appendChild(verifiedBadge);
      }
      const uidEl = document.createElement('div');
      uidEl.className = 'font-mono text-[10px] text-obsidian/60 dark:text-white/60';
      uidEl.textContent = rev.user_id ? `uid:${String(rev.user_id).slice(0, 8)}…` : '';
      userTd.append(authorRow, uidEl);

      // 3. Rating
      const ratingTd = document.createElement('td');
      const ratingNum = Math.min(5, Math.max(1, Math.round(safeNumber(rev.rating, 5))));
      const ratingPill = document.createElement('span');
      ratingPill.className =
        'inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-vermilion/10 text-vermilion font-mono text-[11px] font-bold whitespace-nowrap';
      ratingPill.textContent = `${'★'.repeat(ratingNum)}${'☆'.repeat(5 - ratingNum)} ${ratingNum}/5`;
      ratingTd.appendChild(ratingPill);

      // 4. Comment (strictly textContent — never innerHTML)
      const commentTd = document.createElement('td');
      const commentP = document.createElement('p');
      commentP.className = 'text-xs text-obsidian/85 dark:text-white/85 whitespace-pre-wrap break-words max-w-md leading-relaxed';
      commentP.textContent = String(rev.comment || '');
      commentTd.appendChild(commentP);

      // 5. Date
      const dateTd = document.createElement('td');
      dateTd.className = 'font-mono text-[11px] text-obsidian/65 dark:text-white/65 whitespace-nowrap';
      dateTd.textContent = formatOrderDate(rev.created_at, 'INR');

      // 6. Delete Action
      const actionTd = document.createElement('td');
      actionTd.className = 'text-right whitespace-nowrap';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.dataset.adminV2 = 'delete-review';
      delBtn.dataset.reviewId = String(rev.id || '');
      delBtn.className =
        'px-3 py-1 rounded-full text-[11px] font-semibold text-red-600 dark:text-red-400 border border-red-500/20 hover:bg-red-500/10 transition-colors disabled:opacity-50';
      delBtn.textContent = 'Delete';
      actionTd.appendChild(delBtn);

      tr.append(prodTd, userTd, ratingTd, commentTd, dateTd, actionTd);
      return tr;
    });

    tbody.replaceChildren(...rows);
  }

  async function loadReviews() {
    if (!adminClient || !state.isAdmin) return [];
    const errEl = document.getElementById('reviews-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }

    try {
      let revRes = await adminClient
        .from('reviews_with_verification')
        .select('id, product_id, user_id, reviewer_name, rating, comment, created_at, verified_purchase')
        .order('created_at', { ascending: false })
        .limit(500);

      if (
        revRes.error &&
        /reviews_with_verification|42P01|PGRST205/i.test(`${revRes.error.message || ''} ${revRes.error.code || ''}`)
      ) {
        revRes = await adminClient
          .from('reviews')
          .select('id, product_id, user_id, reviewer_name, rating, comment, created_at')
          .order('created_at', { ascending: false })
          .limit(500);
      }

      const { data, error } = revRes;

      if (error) {
        console.error('[KOVA Admin] loadReviews error:', error);
        if (errEl) {
          errEl.textContent = mapSupabaseError(
            error,
            'Could not load reviews. Ensure supabase/migration_v4.sql has been applied.'
          );
          errEl.classList.remove('hidden');
        }
        return v2.reviews;
      }

      v2.reviews = Array.isArray(data) ? data : [];
      v2.reviewsTruncated = v2.reviews.length >= 500;
      renderReviewsTable();
      if (v2.reviewsTruncated && errEl) {
        errEl.textContent = 'Showing latest 500 reviews. Older reviews are omitted.';
        errEl.classList.remove('hidden');
      }
      return v2.reviews;
    } catch (err) {
      console.error('[KOVA Admin] loadReviews network error:', err);
      if (errEl) {
        errEl.textContent = 'Network error while loading reviews.';
        errEl.classList.remove('hidden');
      }
      return v2.reviews;
    }
  }

  // -------------------------------------------------------------------------
  // 4. Decorate Products Table (Inline Stock Stepper & Clone Product)
  // -------------------------------------------------------------------------
  function decorateProductsTable() {
    const tbody = document.getElementById('products-table-body');
    if (!tbody) return;
    tbody.querySelectorAll('tr.admin-row').forEach((row) => {
      const editBtn = row.querySelector('[data-action="edit-product"]');
      if (!editBtn) return;
      const pid = editBtn.dataset.productId;
      const prod = state.products.find((p) => p.id === pid);
      if (!prod) return;

      const stockCell = row.children[4];
      if (stockCell && !stockCell.querySelector('.admin-stock-stepper')) {
        const stock = Math.max(0, Math.floor(safeNumber(prod.stock, 0)));
        const isStockBusy = state.busyIds.has(`quick-stock:${pid}`);
        stockCell.innerHTML = `
          <div class="admin-stock-stepper">
            <button type="button" class="admin-stock-step-btn" data-admin-v2="quick-stock" data-product-id="${escapeHtml(pid)}" data-delta="-1" aria-label="Decrease stock for ${escapeHtml(prod.title)}" ${stock <= 0 || isStockBusy ? 'disabled' : ''}>−</button>
            <span class="px-1.5 font-mono text-[11px] font-bold ${stock === 0 ? 'text-red-600 dark:text-red-400' : stock <= 5 ? 'text-amber-700 dark:text-amber-300' : ''}">${stock}</span>
            <button type="button" class="admin-stock-step-btn" data-admin-v2="quick-stock" data-product-id="${escapeHtml(pid)}" data-delta="1" aria-label="Increase stock for ${escapeHtml(prod.title)}" ${isStockBusy ? 'disabled' : ''}>+</button>
            <button type="button" class="admin-stock-step-btn" data-admin-v2="quick-stock" data-product-id="${escapeHtml(pid)}" data-delta="5" title="Add 5 units" aria-label="Add 5 stock for ${escapeHtml(prod.title)}" ${isStockBusy ? 'disabled' : ''}>+5</button>
          </div>
        `;
      }

      if (!row.querySelector('[data-admin-v2="duplicate-product"]')) {
        const dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.dataset.adminV2 = 'duplicate-product';
        dupBtn.dataset.productId = pid;
        dupBtn.textContent = 'Clone';
        dupBtn.className =
          'px-3 py-1 rounded-full text-[11px] font-semibold border border-black/12 dark:border-white/15 hover:border-vermilion hover:text-vermilion transition-colors';
        editBtn.insertAdjacentElement('afterend', dupBtn);
      }
    });
  }

  // -------------------------------------------------------------------------
  // 5. Decorate Expanded Orders (Tracking, Private Notes & Packing Slip)
  // -------------------------------------------------------------------------
  function decorateOrdersTable() {
    syncOrderStatusPillCounts();
    const tbody = document.getElementById('orders-table-body');
    if (!tbody) return;

    tbody.querySelectorAll('form[data-action="save-payment-ref"]').forEach((payForm) => {
      const orderId = payForm.dataset.orderId;
      const order = state.orders.find((o) => o.id === orderId);
      if (!order || payForm.parentElement?.querySelector('[data-admin-v2="order-fulfillment-form"]')) return;

      const wrap = document.createElement('div');
      wrap.className = 'space-y-3';
      wrap.innerHTML = `
        <form data-admin-v2="order-fulfillment-form" data-order-id="${escapeHtml(order.id)}" class="p-3.5 rounded-xl bg-white dark:bg-darkcard border border-black/8 dark:border-white/10 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <p class="font-mono text-[10px] uppercase tracking-widest font-bold text-obsidian/60 dark:text-white/60">Shipment Tracking &amp; Internal Notes</p>
            <button type="button" data-admin-v2="print-packing-slip" data-order-id="${escapeHtml(order.id)}" class="text-[11px] font-mono font-semibold text-vermilion hover:underline">Print Packing Slip</button>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select name="tracking_carrier" class="px-3 py-1.5 rounded-xl text-xs bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10">
              <option value="">Select Carrier…</option>
              ${(() => {
                const currentCarrier = String(order.tracking_carrier || '').trim();
                const carriers = currentCarrier && !TRACKING_CARRIERS.includes(currentCarrier)
                  ? [currentCarrier, ...TRACKING_CARRIERS]
                  : TRACKING_CARRIERS;
                return carriers
                  .map((c) => `<option value="${escapeHtml(c)}" ${currentCarrier === c ? 'selected' : ''}>${escapeHtml(c)}</option>`)
                  .join('');
              })()}
            </select>
            <input name="tracking_number" type="text" maxlength="100" value="${escapeHtml(order.tracking_number || '')}" placeholder="AWB / Tracking #" class="px-3 py-1.5 rounded-xl text-xs font-mono bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10" />
          </div>
          <textarea name="admin_notes" rows="2" maxlength="2000" placeholder="Private internal notes (never exposed to customers)…" class="w-full px-3 py-1.5 rounded-xl text-xs bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/10">${escapeHtml(order.admin_notes || '')}</textarea>
          <button type="submit" class="px-4 py-1.5 rounded-xl bg-vermilion text-white text-[11px] font-semibold hover:opacity-95">Save Tracking &amp; Notes</button>
        </form>
      `;
      payForm.insertAdjacentElement('afterend', wrap);
    });
  }

  function printPackingSlip(order) {
    const root = document.getElementById('admin-print-root');
    if (!root || !order) return;
    const addr = order.shipping_address || {};
    const items = Array.isArray(order.items_json) ? order.items_json : [];

    root.innerHTML = `
      <div style="max-width:700px;margin:0 auto;font-family:system-ui,sans-serif;line-height:1.5;">
        <div style="display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:12px;margin-bottom:18px;">
          <div>
            <h1 style="font-size:22px;font-weight:800;margin:0;">KOVA<span style="color:#FF4D1C;">.</span> PACKING SLIP</h1>
            <p style="font-size:12px;color:#555;margin:2px 0 0;">Warehouse Fulfillment Checklist</p>
          </div>
          <div style="text-align:right;font-size:12px;font-family:monospace;">
            <div style="font-weight:700;font-size:14px;">${escapeHtml(order.order_number)}</div>
            <div>Date: ${escapeHtml(formatOrderDate(order.created_at, 'INR'))}</div>
            ${order.tracking_number ? `<div>${escapeHtml(order.tracking_carrier || 'Carrier')}: ${escapeHtml(order.tracking_number)}</div>` : ''}
          </div>
        </div>
        <div style="margin-bottom:18px;font-size:12px;padding:12px;border:1px solid #ddd;border-radius:8px;">
          <strong>SHIP TO:</strong><br/>
          ${escapeHtml(order.customer_name)}<br/>
          ${escapeHtml(addr.address || '')}<br/>
          ${escapeHtml(addr.city || '')} ${escapeHtml(addr.postal || '')}, ${escapeHtml(addr.country || '')}<br/>
          ${escapeHtml(order.customer_email)}${order.customer_phone ? ` · ${escapeHtml(order.customer_phone)}` : ''}
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr style="border-bottom:1.5px solid #111;text-align:left;">
              <th style="padding:8px 0;">Packed</th>
              <th style="padding:8px 0;">SKU</th>
              <th style="padding:8px 0;">Item &amp; Variant</th>
              <th style="padding:8px 0;text-align:right;">Qty</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (i) => `
              <tr style="border-bottom:1px solid #e5e5e5;">
                <td style="padding:8px 0;font-size:15px;">☐</td>
                <td style="padding:8px 0;font-family:monospace;">${escapeHtml(i.sku || '')}</td>
                <td style="padding:8px 0;"><strong>${escapeHtml(i.title)}</strong><div style="font-size:11px;color:#555;">${escapeHtml(i.variant || 'Standard')}</div></td>
                <td style="padding:8px 0;text-align:right;font-family:monospace;font-weight:700;">${safeNumber(i.qty, 1)}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    document.body.classList.add('printing-packing-slip');
    const mediaQueryList = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    let cleaned = false;
    const onMediaChange = (evt) => {
      if (!evt.matches) cleanup();
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.body.classList.remove('printing-packing-slip');
      window.removeEventListener('afterprint', cleanup);
      if (mediaQueryList) {
        if (typeof mediaQueryList.removeEventListener === 'function') {
          mediaQueryList.removeEventListener('change', onMediaChange);
        } else if (typeof mediaQueryList.removeListener === 'function') {
          mediaQueryList.removeListener(onMediaChange);
        }
      }
    };
    window.addEventListener('afterprint', cleanup, { once: true });
    if (mediaQueryList) {
      if (typeof mediaQueryList.addEventListener === 'function') {
        mediaQueryList.addEventListener('change', onMediaChange);
      } else if (typeof mediaQueryList.addListener === 'function') {
        mediaQueryList.addListener(onMediaChange);
      }
    }
    if (typeof window.print === 'function') {
      try {
        window.print();
      } catch (err) {
        cleanup();
        throw err;
      }
    } else {
      cleanup();
    }
  }

  // -------------------------------------------------------------------------
  // 6. Terminal Order Status Confirmation Guard
  // -------------------------------------------------------------------------
  function requestOrderStatusChange(orderId, nextStatus) {
    const order = state.orders.find((o) => o.id === orderId);
    const oldStatus = String(order?.status || '').trim().toLowerCase();
    if (!order || oldStatus === nextStatus) return;

    if (nextStatus !== 'cancelled' && nextStatus !== 'refunded') {
      commitOrderStatusChange(orderId, nextStatus).then(() => loadServerMetrics());
      return;
    }

    v2.pendingStatusConfirm = { orderId, nextStatus, orderNumber: order.order_number };
    const titleEl = document.getElementById('confirm-order-status-title');
    const descEl = document.getElementById('confirm-order-status-desc');
    if (titleEl) titleEl.textContent = `Mark ${order.order_number} as ${nextStatus.toUpperCase()}?`;
    if (descEl) {
      if (nextStatus === 'cancelled') {
        if ((oldStatus === 'pending' || oldStatus === 'paid') && !order.stock_restored) {
          descEl.textContent =
            'This status is permanent and cannot be reopened. Stock and promo will be restored.';
        } else if (oldStatus === 'pending' || oldStatus === 'paid') {
          descEl.textContent =
            'This status is permanent and cannot be reopened. Stock was already restored for this order.';
        } else {
          descEl.textContent =
            'Stock will NOT be restored (already shipped). This is a terminal state.';
        }
      } else {
        descEl.textContent =
          'This status is permanent and cannot be changed afterward. Ensure your payment gateway refund has been issued.';
      }
    }

    if (confirmModal && !confirmOpen) {
      confirmOpen = true;
      lockBodyScroll();
      confirmModal.classList.remove('hidden');
      confirmModal.classList.add('flex');
      confirmModal.setAttribute('aria-hidden', 'false');
      confirmTrap?.activate();
    }
  }

  function closeStatusConfirm(revertTable = true) {
    if (!confirmModal || !confirmOpen) return;
    confirmOpen = false;
    v2.pendingStatusConfirm = null;
    confirmModal.classList.add('hidden');
    confirmModal.classList.remove('flex');
    confirmModal.setAttribute('aria-hidden', 'true');
    confirmTrap?.deactivate();
    unlockBodyScroll();
    if (revertTable) renderOrdersTable();
  }

  // -------------------------------------------------------------------------
  // 7. Live Announcement Preview in Site Config
  // -------------------------------------------------------------------------
  function updateAnnouncementPreview() {
    const previewEl = document.getElementById('cfg-announcement-preview');
    const annEl = document.getElementById('cfg-announcement');
    const threshEl = document.getElementById('cfg-free-ship');
    if (!previewEl || !annEl) return;

    const raw = annEl.value.trim();
    if (!raw) {
      previewEl.textContent = 'Announcement bar will be hidden on the storefront.';
      return;
    }
    const thresh = formatMoney(safeNumber(threshEl?.value, SITE_CONFIG.free_shipping_threshold_usd), 'INR', state.siteConfig?.usd_to_inr);
    const parts = raw.split(/(\{THRESHOLD\}|\{CODE:[A-Z0-9_-]{2,32}\}|\buse\s+code\s+[A-Z0-9_-]{2,32}\b)/gi);
    previewEl.innerHTML = parts
      .map((part) => {
        if (/^\{THRESHOLD\}$/i.test(part)) {
          return `<span class="font-mono font-bold text-vermilion">${escapeHtml(thresh)}</span>`;
        }
        const tag = part.match(/^\{CODE:([A-Z0-9_-]{2,32})\}$/i);
        if (tag) return `<span class="font-mono font-bold underline decoration-vermilion">${escapeHtml(tag[1].toUpperCase())}</span>`;
        const phrase = part.match(/^(use\s+code\s+)([A-Z0-9_-]{2,32})$/i);
        if (phrase) return `${escapeHtml(phrase[1])}<span class="font-mono font-bold underline decoration-vermilion">${escapeHtml(phrase[2].toUpperCase())}</span>`;
        return escapeHtml(part);
      })
      .join('');
  }

  // -------------------------------------------------------------------------
  // 8. Event Wiring (CSV Exports, Inline Stock, Clone, Tracking, Cleanup)
  // -------------------------------------------------------------------------
  document.getElementById('cfg-announcement')?.addEventListener('input', updateAnnouncementPreview);
  document.getElementById('cfg-free-ship')?.addEventListener('input', updateAnnouncementPreview);
  document.getElementById('audience-search')?.addEventListener('input', (e) => {
    v2.audienceSearch = e.target.value;
    renderAudiencePanel();
  });
  document.getElementById('reviews-search')?.addEventListener('input', (e) => {
    v2.reviewsSearch = e.target.value;
    renderReviewsTable();
  });
  document.getElementById('reviews-rating-filter')?.addEventListener('change', (e) => {
    v2.reviewsRating = e.target.value;
    renderReviewsTable();
  });
  document.getElementById('reviews-refresh-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('reviews-refresh-btn');
    setButtonBusy(btn, true, 'Refreshing…');
    try {
      await loadReviews();
      showToast('Reviews refreshed');
    } finally {
      setButtonBusy(btn, false);
    }
  });

  document.getElementById('confirm-order-status-cancel')?.addEventListener('click', () => closeStatusConfirm(true));
  confirmModal?.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeStatusConfirm(true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && confirmOpen) {
      e.preventDefault();
      closeStatusConfirm(true);
    }
  });
  document.getElementById('confirm-order-status-ok')?.addEventListener('click', async () => {
    const pending = v2.pendingStatusConfirm;
    closeStatusConfirm(false);
    if (pending) {
      await commitOrderStatusChange(pending.orderId, pending.nextStatus);
      await loadServerMetrics();
    }
  });

  document.getElementById('export-products-csv-btn')?.addEventListener('click', () => {
    const exportRows = state.products.map((p) => {
      const variants =
        Array.isArray(p?.variants) && p.variants.length
          ? p.variants
          : Array.isArray(p?.product_variants)
            ? p.product_variants
            : [];
      const variantAwareProduct =
        variants.length && !Array.isArray(p?.variants) ? { ...p, variants } : p;
      const compareAt = getCompareAtPriceUsd(variantAwareProduct);
      const stock = variants.length
        ? variants.reduce((sum, v) => sum + Math.max(0, Math.floor(safeNumber(v?.stock, 0))), 0)
        : Math.max(0, Math.floor(safeNumber(p?.stock, 0)));
      return {
        ...p,
        price_usd: getEffectivePriceUsd(variantAwareProduct),
        compare_at_price_usd: compareAt ?? '',
        on_sale: isProductOnSale(variantAwareProduct),
        stock,
      };
    });
    downloadCsvFile(
      `kova-products-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'id', label: 'ID' },
        { key: 'sku', label: 'SKU' },
        { key: 'slug', label: 'Slug' },
        { key: 'title', label: 'Title' },
        { key: 'category', label: 'Category' },
        { key: 'price_usd', label: 'Price (Base)', numeric: true },
        { key: 'compare_at_price_usd', label: 'Compare At (Base)', numeric: true },
        { key: 'on_sale', label: 'On Sale' },
        { key: 'stock', label: 'Stock', numeric: true },
        { key: 'active', label: 'Active' },
        { key: 'is_bundle', label: 'Bundle' },
      ],
      exportRows
    );
    showToast(`Exported ${exportRows.length} products (OWASP-sanitized CSV)`);
  });

  document.getElementById('export-orders-csv-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('export-orders-csv-btn');
    setButtonBusy(btn, true, 'Exporting…');
    try {
      const { data, error } = await adminClient
        .from('orders')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(5000);
      if (error) throw error;
      const rows = Array.isArray(data) ? data : state.orders;
      downloadCsvFile(
        `kova-orders-${new Date().toISOString().slice(0, 10)}.csv`,
        [
          { key: 'order_number', label: 'Order Number' },
          { key: 'created_at', label: 'Created At' },
          { key: 'status', label: 'Status' },
          { key: 'customer_name', label: 'Customer Name' },
          { key: 'customer_email', label: 'Customer Email' },
          { key: 'payment_method', label: 'Payment Method' },
          { key: 'subtotal_usd', label: 'Subtotal (Base)', numeric: true },
          { key: 'discount_usd', label: 'Discount (Base)', numeric: true },
          { key: 'shipping_usd', label: 'Shipping (Base)', numeric: true },
          { key: 'total_usd', label: 'Total (Base)', numeric: true },
          { key: 'display_currency', label: 'Display Currency' },
          { key: 'display_total', label: 'Display Total', numeric: true },
          { key: 'promo_code', label: 'Promo Code' },
          { key: 'tracking_carrier', label: 'Carrier' },
          { key: 'tracking_number', label: 'Tracking Number' },
          { key: 'payment_ref', label: 'Payment Ref' },
        ],
        rows
      );
      showToast(
        rows.length >= 5000
          ? `Exported latest 5,000 orders (cap reached — older orders omitted)`
          : `Exported ${rows.length} orders (OWASP-sanitized CSV)`
      );
    } catch (err) {
      showToast(mapSupabaseError(err, 'Order export failed.'), 'error');
    } finally {
      setButtonBusy(btn, false);
    }
  });

  document.getElementById('export-subscribers-csv-btn')?.addEventListener('click', () => {
    downloadCsvFile(
      `kova-subscribers-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        { key: 'email', label: 'Email' },
        { key: 'created_at', label: 'Subscribed At' },
      ],
      v2.subscribers
    );
    showToast(
      v2.subscribersTruncated
        ? `Exported latest ${v2.subscribers.length} subscribers (cap reached — older records omitted)`
        : `Exported ${v2.subscribers.length} subscribers`
    );
  });

  document.getElementById('cleanup-stale-orders-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('cleanup-stale-orders-btn');
    setButtonBusy(btn, true, 'Checking…');
    try {
      const { data, error } = await adminClient.rpc('cancel_stale_pending_orders', { p_older_than_minutes: 60 });
      if (error) throw error;
      const count = safeNumber(data?.cancelled_count, 0);
      await Promise.all([loadPaginatedOrders(1), loadAdminProducts(), loadServerMetrics()]);
      renderProductsTable();
      renderOrderStatusPills();
      renderOrdersTable();
      showToast(count > 0 ? `Cancelled ${count} stale unpaid order(s) & restored stock` : 'No stale unpaid online orders (>60m) found');
    } catch (err) {
      showToast(mapSupabaseError(err, 'Run supabase/migration_v2.sql to enable stale order cleanup.'), 'error');
    } finally {
      setButtonBusy(btn, false);
    }
  });

  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-admin-v2]');
    if (!el) return;
    const action = el.dataset.adminV2;

    if (action === 'orders-prev' && v2.orderPage > 1) {
      el.disabled = true;
      try {
        await loadPaginatedOrders(v2.orderPage - 1);
        renderOrdersTable();
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to load orders.'), 'error');
      } finally {
        if (el.isConnected) el.disabled = v2.orderPage <= 1;
      }
      return;
    }
    if (action === 'orders-next') {
      const totalPages = Math.max(1, Math.ceil(v2.orderTotalCount / ADMIN_PAGE_SIZE));
      if (v2.orderPage >= totalPages) return;
      el.disabled = true;
      try {
        await loadPaginatedOrders(v2.orderPage + 1);
        renderOrdersTable();
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to load orders.'), 'error');
      } finally {
        if (el.isConnected) el.disabled = v2.orderPage >= Math.max(1, Math.ceil(v2.orderTotalCount / ADMIN_PAGE_SIZE));
      }
      return;
    }
    if (action === 'quick-stock') {
      const pid = el.dataset.productId;
      const delta = Math.trunc(safeNumber(el.dataset.delta, 0));
      const prod = state.products.find((p) => p.id === pid);
      if (!prod || !delta) return;
      const variants = Array.isArray(prod.product_variants) ? prod.product_variants : [];
      if (variants.length > 1) {
        openProductModal(prod);
        showToast('Edit individual variation stock in the Variation Matrix');
        return;
      }
      const busyKey = `quick-stock:${pid}`;
      if (state.busyIds.has(busyKey)) return;
      state.busyIds.add(busyKey);
      renderProductsTable();
      try {
        await handleRestockTarget(prod, variants[0]?.id || null, delta, null);
      } finally {
        state.busyIds.delete(busyKey);
        renderProductsTable();
      }
      return;
    }
    if (action === 'restock-open-or-apply') {
      const pid = el.dataset.productId;
      const delta = Math.max(1, Math.trunc(safeNumber(el.dataset.delta, 10)));
      const prod = state.products.find((p) => p.id === pid);
      if (!prod) return;
      const variants = Array.isArray(prod.product_variants) ? prod.product_variants : [];
      if (variants.length > 1) {
        if (v2.restockPicker?.productId === pid) {
          v2.restockPicker = null;
        } else {
          const requestedVarIds = new Set(
            v2.restockRequests
              .filter((r) => r.product_id === pid && r.variant_id && !r.notified_at)
              .map((r) => r.variant_id)
          );
          const preferredVar =
            variants.find((v) => requestedVarIds.has(v.id)) ||
            variants.find((v) => safeNumber(v.stock, 0) === 0) ||
            variants[0];
          v2.restockPicker = {
            productId: pid,
            color: String(preferredVar?.color || 'Default'),
            option: String(preferredVar?.option || 'Standard'),
            delta,
          };
        }
        renderAudiencePanel();
        return;
      }
      await handleRestockTarget(prod, variants[0]?.id || null, delta, el);
      return;
    }
    if (action === 'restock-variant-10') {
      const pid = el.dataset.productId;
      const vid = el.dataset.variantId || null;
      const delta = Math.max(1, Math.trunc(safeNumber(el.dataset.delta, 10)));
      const prod = state.products.find((p) => p.id === pid);
      if (!prod) return;
      await handleRestockTarget(prod, vid, delta, el);
      return;
    }
    if (action === 'close-restock-picker') {
      v2.restockPicker = null;
      renderAudiencePanel();
      return;
    }
    if (action === 'send-restock-notify') {
      await sendRestockNotifications({
        productId: el.dataset.productId || '',
        variantId: el.dataset.variantId || null,
        includeProductWide: el.dataset.includeProductWide === 'true',
        triggerEl: el,
      });
      return;
    }
    if (action === 'dismiss-restock-notify') {
      v2.restockNotifyOffer = null;
      renderAudiencePanel();
      return;
    }
    if (action === 'duplicate-product') {
      const prod = state.products.find((p) => p.id === el.dataset.productId);
      if (!prod) return;
      openProductModal({
        ...prod,
        id: '',
        title: `${prod.title} (Copy)`,
        slug: `${prod.slug}-copy-${Date.now().toString().slice(-4)}`,
        sku: '',
      });
      document.getElementById('prod-edit-id').value = '';
      document.getElementById('product-modal-title').textContent = `Clone: ${prod.title}`;
      return;
    }
    if (action === 'print-packing-slip') {
      const order = state.orders.find((o) => o.id === el.dataset.orderId);
      if (order) printPackingSlip(order);
      return;
    }
    if (action === 'delete-subscriber') {
      const subId = el.dataset.subId;
      if (!consumeInlineConfirm(`del-sub:${subId}`, el, 'Confirm?')) return;
      try {
        const { error } = await adminClient.from('subscribers').delete().eq('id', subId);
        if (error) throw error;
        await Promise.all([loadAudienceData(), loadServerMetrics()]);
        showToast('Subscriber removed');
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to remove subscriber.'), 'error');
      }
      return;
    }
    if (action === 'clear-restock') {
      const pid = el.dataset.productId;
      if (!consumeInlineConfirm(`clear-restock:${pid}`, el, 'Confirm Clear?')) return;
      try {
        const { error } = await adminClient.from('restock_requests').delete().eq('product_id', pid);
        if (error) throw error;
        if (v2.restockPicker?.productId === pid) v2.restockPicker = null;
        if (v2.restockNotifyOffer?.productId === pid) v2.restockNotifyOffer = null;
        await Promise.all([loadAudienceData(), loadServerMetrics()]);
        showToast('Restock alert queue cleared');
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to clear restock queue.'), 'error');
      }
      return;
    }
    if (action === 'delete-review') {
      const reviewId = el.dataset.reviewId;
      if (!reviewId) return;
      if (!consumeInlineConfirm(`del-rev:${reviewId}`, el, 'Confirm?')) return;
      setButtonBusy(el, true, 'Deleting…');
      try {
        const { error } = await adminClient.from('reviews').delete().eq('id', reviewId);
        if (error) throw error;
        v2.reviews = v2.reviews.filter((r) => r.id !== reviewId);
        renderReviewsTable();
        showToast('Review deleted');
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to delete review.'), 'error');
      } finally {
        if (el.isConnected) setButtonBusy(el, false);
      }
    }
  });

  document.addEventListener('change', (e) => {
    const field = e.target?.dataset?.restockField;
    if (!field || !v2.restockPicker) return;
    const pid = e.target.dataset.productId;
    if (v2.restockPicker.productId !== pid) return;
    if (field === 'color') {
      v2.restockPicker.color = e.target.value;
      const prod = state.products.find((p) => p.id === pid);
      const variants = Array.isArray(prod?.product_variants) ? prod.product_variants : [];
      const matching = variants.filter((v) => String(v.color || 'Default') === v2.restockPicker.color);
      v2.restockPicker.option = String(matching[0]?.option || 'Standard');
      renderAudiencePanel();
    } else if (field === 'option') {
      v2.restockPicker.option = e.target.value;
    } else if (field === 'qty') {
      v2.restockPicker.delta = Math.max(1, Math.floor(safeNumber(e.target.value, 10)));
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (form?.dataset?.adminV2 === 'restock-picker-form') {
      e.preventDefault();
      const pid = form.dataset.productId;
      const prod = state.products.find((p) => p.id === pid);
      if (!prod) return;
      const color = form.querySelector('[data-restock-field="color"]')?.value || '';
      const option = form.querySelector('[data-restock-field="option"]')?.value || '';
      const qty = Math.max(
        1,
        Math.floor(safeNumber(form.querySelector('[data-restock-field="qty"]')?.value, 10))
      );
      const variants = Array.isArray(prod.product_variants) ? prod.product_variants : [];
      const matched = variants.find(
        (v) =>
          String(v.color || 'Default').toLowerCase() === color.toLowerCase() &&
          String(v.option || 'Standard').toLowerCase() === option.toLowerCase()
      );
      if (!matched?.id) {
        showToast('Could not match selected product variation.', 'error');
        return;
      }
      const btn = form.querySelector('button[type="submit"]');
      await handleRestockTarget(prod, matched.id, qty, btn);
      return;
    }

    if (form?.dataset?.adminV2 !== 'order-fulfillment-form') return;
    e.preventDefault();
    const orderId = form.dataset.orderId;
    const existingOrder = state.orders.find((o) => o.id === orderId);
    const carrier = form.querySelector('[name="tracking_carrier"]')?.value?.trim() || null;
    const tracking = form.querySelector('[name="tracking_number"]')?.value?.trim() || null;
    const notes = form.querySelector('[name="admin_notes"]')?.value?.trim() || null;
    const btn = form.querySelector('button[type="submit"]');
    setButtonBusy(btn, true, 'Saving…');

    let trackingSaved = false;
    try {
      const { data, error } = await adminClient
        .from('orders')
        .update({ tracking_carrier: carrier, tracking_number: tracking })
        .eq('id', orderId)
        .select('*')
        .single();
      if (error) throw error;
      trackingSaved = true;

      const idx = state.orders.findIndex((o) => o.id === orderId);
      if (idx !== -1 && data) {
        state.orders[idx] = { ...data, admin_notes: existingOrder?.admin_notes ?? null };
      }

      const orderNumber = data?.order_number || existingOrder?.order_number;
      let mergedOrder = { ...(data || existingOrder || {}), admin_notes: notes };
      try {
        await saveOrderAdminNote(orderNumber, notes);
      } catch (noteErr) {
        if (!isMissingAdminNotesTableError(noteErr)) throw noteErr;
        const legacyRes = await adminClient
          .from('orders')
          .update({ admin_notes: notes })
          .eq('id', orderId)
          .select('*')
          .single();
        if (legacyRes.error) throw legacyRes.error;
        if (legacyRes.data) mergedOrder = legacyRes.data;
      }

      if (idx !== -1) state.orders[idx] = mergedOrder;
      renderOrdersTable();
      showToast('Tracking & internal notes saved');
    } catch (err) {
      if (trackingSaved) {
        renderOrdersTable();
        showToast(
          `Tracking saved, but internal notes failed: ${mapSupabaseError(err, 'please retry saving notes.')}`,
          'error'
        );
      } else {
        showToast(
          mapSupabaseError(err, 'Failed to save tracking & notes.'),
          'error'
        );
      }
    } finally {
      setButtonBusy(btn, false);
    }
  });

  return {
    loadServerMetrics,
    applyServerMetricsToUI,
    syncOrderStatusPillCounts,
    loadPaginatedOrders,
    loadAudienceData,
    loadReviews,
    renderReviewsTable,
    decorateProductsTable,
    decorateOrdersTable,
    requestOrderStatusChange,
    closeStatusConfirm,
    updateAnnouncementPreview,
    onTabSwitch(tabKey) {
      if (tabKey === 'audience') loadAudienceData();
      if (tabKey === 'reviews') loadReviews();
      if (tabKey === 'config') updateAnnouncementPreview();
    },
    async onOrderFilterChanged() {
      try {
        await loadPaginatedOrders(1);
        renderOrderStatusPills();
        renderOrdersTable();
        renderTabCounts();
        applyServerMetricsToUI();
      } catch (err) {
        showToast(mapSupabaseError(err, 'Failed to load orders.'), 'error');
      }
    },
  };
}