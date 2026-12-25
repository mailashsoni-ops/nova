/**
 * KOVA v2 Storefront Feature Pack & Shared Sanitization Utilities
 *
 * Includes:
 *   - Shared OWASP CWE-1236 CSV formula-injection sanitizer & exporter
 *   - PostgREST .or() search sanitizer & dynamic announcement promo parser
 *   - Product Comparison (up to 3 products side-by-side)
 *   - Back-in-Stock Notify modal (persists to public.restock_requests)
 *   - Live Header Search Autocomplete with keyboard navigation
 *   - Cross-tab localStorage synchronization
 */

import {
  bindImageFallbacks,
  buildProductSearchText,
  copyTextToClipboard,
  createFocusTrap,
  debounce,
  escapeHtml,
  escapeRegExp,
  formatMoney,
  getCompareAtPriceUsd,
  getEffectivePriceUsd,
  getSavingsPercent,
  getSavingsUsd,
  isValidEmail,
  lockBodyScroll,
  normalizeEmail,
  safeNumber,
  sanitizeHexColor,
  sanitizeImageUrl,
  unlockBodyScroll,
} from './utils.js';

// ===========================================================================
// Shared Pure Helpers (Used by Storefront & Admin v2)
// ===========================================================================
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

/**
 * Escapes a single CSV cell per RFC 4180 + OWASP CWE-1236 formula-injection rules.
 * Neutralizes =, +, -, @, tab, CR, LF, full-width equivalents, and leading-space bypasses.
 */
export function csvEscapeCell(value, { isNumeric = false } = {}) {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  const isSafeNumber = isNumeric && typeof value === 'number' && Number.isFinite(value);
  if (!isSafeNumber) {
    const trimmedLeft = text.replace(/^ +/, '');
    if (CSV_FORMULA_PREFIX_RE.test(text) || CSV_FORMULA_PREFIX_RE.test(trimmedLeft)) {
      text = `'${text}`;
    }
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Generates and downloads an OWASP-sanitized UTF-8 CSV file (with Excel BOM).
 * @param {string} filename
 * @param {Array<{ key: string, label: string, numeric?: boolean }>} columns
 * @param {Array<Record<string, unknown>>} rows
 */
export function downloadCsvFile(filename, columns, rows) {
  const headerLine = columns.map((c) => csvEscapeCell(c.label)).join(',');
  const bodyLines = rows.map((row) =>
    columns
      .map((c) => csvEscapeCell(row[c.key], { isNumeric: Boolean(c.numeric) }))
      .join(',')
  );
  const csvContent = '\uFEFF' + [headerLine, ...bodyLines].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Strips PostgREST filter syntax delimiters from user search strings before .or() ilike queries.
 */
export function sanitizePostgrestSearch(rawQuery) {
  return String(rawQuery || '')
    .replace(/[(),*"\\%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Extracts an advertised promo code from site_config.announcement ({CODE:...} or "use code ...").
 */
export function extractPromoCodeFromText(template) {
  if (!template) return null;
  const str = String(template);
  const tagMatch = str.match(/\{CODE:([A-Z0-9_-]{2,32})\}/i);
  if (tagMatch) return tagMatch[1].toUpperCase();
  const phraseMatch = str.match(/\buse\s+code\s+([A-Z0-9_-]{2,32})\b/i);
  if (phraseMatch) return phraseMatch[1].toUpperCase();
  return null;
}

/**
 * Formats bundle section heading without double-prefixing "The ".
 */
export function formatBundleHeading(title) {
  const clean = String(title || '').trim();
  if (!clean) return 'Curated Kit';
  return /^the\s+/i.test(clean) ? clean : `The ${clean}`;
}

// ===========================================================================
// Storefront v2 Controller
// ===========================================================================
export function initStorefrontV2(ctx) {
  const {
    state,
    getActiveProducts,
    getProductById,
    getDefaultVariantForProduct,
    getProductVariant,
    openQuickView,
    handleAddToCartAction,
    submitRestockRequest,
    syncStateFromStorageEvent,
    onStorageSync,
    syncCurrencyUI,
    applyTheme,
    showToast,
    registerOverlay,
    openOverlay,
    closeOverlay,
    isOverlayOpen,
  } = ctx;

  const MAX_COMPARE = 3;
  let compareIds = readCompareStorage();
  let compareOpen = false;
  let restockOpen = false;
  let restockProductId = null;
  let restockVariantId = null;

  const compareModal = document.getElementById('compare-modal');
  const restockModal = document.getElementById('restock-modal');
  const hasOverlayManager =
    typeof registerOverlay === 'function' &&
    typeof openOverlay === 'function' &&
    typeof closeOverlay === 'function' &&
    typeof isOverlayOpen === 'function';
  const compareTrap = !hasOverlayManager && compareModal ? createFocusTrap(compareModal) : null;
  const restockTrap = !hasOverlayManager && restockModal ? createFocusTrap(restockModal) : null;

  function resolveInStockVariant(prod) {
    if (!prod) return null;
    if (typeof getDefaultVariantForProduct === 'function') {
      return getDefaultVariantForProduct(prod);
    }
    const variants = Array.isArray(prod.variants)
      ? prod.variants
      : Array.isArray(prod.product_variants)
        ? prod.product_variants
        : [];
    if (variants.length === 0) return null;
    return variants.find((v) => safeNumber(v?.stock, 0) > 0) || variants[0];
  }

  function resolveVariantBySelection(prod, colorName, optionName) {
    if (!prod) return null;
    if (typeof getProductVariant === 'function' && colorName && optionName) {
      return getProductVariant(prod, colorName, optionName);
    }
    const variants = Array.isArray(prod.variants)
      ? prod.variants
      : Array.isArray(prod.product_variants)
        ? prod.product_variants
        : [];
    if (variants.length === 0) return null;
    const cLower = String(colorName || '').trim().toLowerCase();
    const oLower = String(optionName || '').trim().toLowerCase();
    if (cLower && oLower) {
      const exact = variants.find(
        (v) =>
          String(v.color || '').trim().toLowerCase() === cLower &&
          String(v.option || '').trim().toLowerCase() === oLower
      );
      if (exact) return exact;
    }
    return variants.length === 1 ? variants[0] : null;
  }

  function getProductTotalStock(prod) {
    if (!prod) return 0;
    const variants = Array.isArray(prod.variants)
      ? prod.variants
      : Array.isArray(prod.product_variants)
        ? prod.product_variants
        : [];
    if (variants.length > 0) {
      return variants.reduce((sum, v) => sum + Math.max(0, Math.floor(safeNumber(v?.stock, 0))), 0);
    }
    return Math.max(0, Math.floor(safeNumber(prod.stock, 0)));
  }

  function isCompareModalOpen() {
    return hasOverlayManager ? Boolean(isOverlayOpen('compare')) : compareOpen;
  }

  function isRestockModalOpen() {
    return hasOverlayManager ? Boolean(isOverlayOpen('restock')) : restockOpen;
  }

  if (hasOverlayManager) {
    if (compareModal) {
      registerOverlay('compare', {
        type: 'modal',
        panelEl: compareModal,
        closeFn: closeCompareModal,
      });
    }
    if (restockModal) {
      registerOverlay('restock', {
        type: 'modal',
        panelEl: restockModal,
        closeFn: closeRestockModal,
      });
    }
  }

  function readCompareStorage() {
    try {
      const raw = sessionStorage.getItem('kova_compare');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string').slice(0, MAX_COMPARE) : [];
    } catch {
      return [];
    }
  }

  function writeCompareStorage() {
    try {
      sessionStorage.setItem('kova_compare', JSON.stringify(compareIds));
    } catch {
      // Ignore storage quota restrictions
    }
  }

  function pruneCompareIds() {
    const activeSet = new Set(getActiveProducts().map((p) => p.id));
    compareIds = compareIds.filter((id) => activeSet.has(id)).slice(0, MAX_COMPARE);
    writeCompareStorage();
  }

  function syncCompareBarPosition() {
    const bar = document.getElementById('compare-bar');
    if (!bar) return;
    const mobileCartBar = document.getElementById('mobile-cart-bar');
    const mobileCartVisible = Boolean(mobileCartBar && !mobileCartBar.classList.contains('hidden'));
    bar.classList.toggle('has-mobile-cart-bar', mobileCartVisible);
    bar.classList.toggle('bottom-20', mobileCartVisible);
    bar.classList.toggle('sm:bottom-4', mobileCartVisible);
    bar.classList.toggle('bottom-4', !mobileCartVisible);
  }

  // -------------------------------------------------------------------------
  // 1. Compare Dock & Side-by-Side Comparison Modal
  // -------------------------------------------------------------------------
  function renderCompareBar() {
    pruneCompareIds();
    const bar = document.getElementById('compare-bar');
    const slots = document.getElementById('compare-bar-items');
    const openBtn = document.getElementById('compare-open-btn');
    if (!bar || !slots || !openBtn) return;

    if (compareIds.length === 0) {
      bar.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    syncCompareBarPosition();
    openBtn.textContent = `Compare (${compareIds.length}/${MAX_COMPARE})`;
    openBtn.disabled = compareIds.length < 2;

    slots.innerHTML = compareIds
      .map((id) => {
        const p = getProductById(id);
        if (!p) return '';
        const repVar = resolveInStockVariant(p);
        const imgUrl = sanitizeImageUrl(repVar?.image_url || p.image_url);
        return `
          <div class="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-full bg-offwhite dark:bg-darkbg border border-black/10 dark:border-white/15">
            ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="" class="w-6 h-6 rounded-full object-cover img-fallback-bg shrink-0" />` : `<span class="w-6 h-6 rounded-full img-fallback-bg shrink-0" aria-hidden="true"></span>`}
            <span class="text-[11px] font-semibold max-w-[110px] truncate">${escapeHtml(p.title)}</span>
            <button type="button" data-v2-action="toggle-compare" data-product-id="${escapeHtml(p.id)}" aria-label="Remove ${escapeHtml(p.title)} from comparison" class="text-xs opacity-60 hover:text-vermilion">&times;</button>
          </div>
        `;
      })
      .join('');
  }

  function openCompareModal() {
    pruneCompareIds();
    if (compareIds.length < 2) {
      showToast('Select at least 2 products to compare', 'error');
      return;
    }
    renderCompareModalBody();
    if (!compareModal || isCompareModalOpen()) return;
    if (hasOverlayManager) {
      openOverlay('compare');
      return;
    }
    compareOpen = true;
    lockBodyScroll();
    compareModal.classList.remove('hidden');
    compareModal.classList.add('flex');
    compareModal.setAttribute('aria-hidden', 'false');
    compareTrap?.activate();
  }

  function closeCompareModal() {
    if (!compareModal || !isCompareModalOpen()) return;
    if (hasOverlayManager) {
      closeOverlay('compare');
      return;
    }
    compareOpen = false;
    compareModal.classList.add('hidden');
    compareModal.classList.remove('flex');
    compareModal.setAttribute('aria-hidden', 'true');
    compareTrap?.deactivate();
    unlockBodyScroll();
  }

  function renderCompareModalBody() {
    const body = document.getElementById('compare-modal-body');
    if (!body) return;
    const products = compareIds.map((id) => getProductById(id)).filter(Boolean);
    if (products.length < 2) {
      closeCompareModal();
      return;
    }

    const rate = state.siteConfig.usd_to_inr;
    const entries = products.map((p) => {
      const repVar = resolveInStockVariant(p);
      return {
        p,
        repVar,
        effPrice: getEffectivePriceUsd(p, repVar),
      };
    });
    const minPrice = Math.min(...entries.map((e) => e.effPrice));

    body.innerHTML = `
      <div class="overflow-x-auto kova-scroll">
        <table class="w-full text-left border-collapse text-xs">
          <thead>
            <tr class="border-b border-black/10 dark:border-white/10">
              <th class="py-3 pr-4 font-mono text-[10px] uppercase tracking-wider text-obsidian/60 dark:text-white/60 w-32">Specification</th>
              ${entries
                .map(({ p, repVar }) => {
                  const imgUrl = sanitizeImageUrl(repVar?.image_url || p.image_url);
                  return `
                    <th class="py-3 px-3 min-w-[190px] align-top">
                      <div class="relative aspect-[4/3] rounded-xl overflow-hidden img-fallback-bg mb-2.5 border border-black/8 dark:border-white/10">
                        <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.title)}" data-fallback="true" data-fallback-label="${escapeHtml(p.title)}" class="w-full h-full object-cover" />
                        <button type="button" data-v2-action="toggle-compare" data-product-id="${escapeHtml(p.id)}" aria-label="Remove ${escapeHtml(p.title)}" class="absolute top-2 right-2 w-6 h-6 rounded-full bg-white/90 dark:bg-darkbg/90 text-xs font-bold shadow">&times;</button>
                      </div>
                      <p class="font-mono text-[10px] text-vermilion uppercase">${escapeHtml(p.category)}</p>
                      <p class="font-bold text-sm leading-snug mt-0.5">${escapeHtml(p.title)}</p>
                    </th>
                  `;
                })
                .join('')}
            </tr>
          </thead>
          <tbody class="divide-y divide-black/8 dark:divide-white/10">
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Price</td>
              ${entries
                .map(({ p, repVar, effPrice }) => {
                  const compareAt = getCompareAtPriceUsd(p, repVar);
                  const sav = getSavingsUsd(p, repVar);
                  const pct = getSavingsPercent(p, repVar);
                  const isBest = effPrice === minPrice && entries.length > 1;
                  return `
                    <td class="py-3 px-3 font-mono ${isBest ? 'compare-best-price rounded-lg' : ''}">
                      <div class="font-bold text-sm">${escapeHtml(formatMoney(effPrice, state.currency, rate))}</div>
                      ${sav > 0 && compareAt !== null ? `<div class="text-[10px] line-through opacity-60">${escapeHtml(formatMoney(compareAt, state.currency, rate))} (-${pct}%)</div>` : ''}
                      ${repVar ? `<div class="text-[10px] opacity-65 mt-0.5">${escapeHtml(repVar.color)} / ${escapeHtml(repVar.option)}</div>` : ''}
                      ${isBest ? `<span class="inline-block mt-0.5 text-[9px] font-bold uppercase tracking-wider">Lowest Price</span>` : ''}
                    </td>
                  `;
                })
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Rating</td>
              ${entries
                .map(({ p }) => {
                  const cnt = safeNumber(p.rating_count ?? p.reviews, 0);
                  const avg = Number(p.rating_avg ?? p.rating);
                  const label = cnt > 0 && Number.isFinite(avg) ? `★ ${avg.toFixed(1)}` : 'No reviews';
                  return `<td class="py-3 px-3 font-mono">${label} <span class="opacity-60">(${cnt})</span></td>`;
                })
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Availability</td>
              ${entries
                .map(({ p, repVar }) => {
                  const s = getProductTotalStock(p);
                  const varStock = repVar ? Math.max(0, Math.floor(safeNumber(repVar.stock, 0))) : s;
                  const cls = s === 0 ? 'text-red-600 dark:text-red-400' : varStock <= 5 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400';
                  const statusLabel = s === 0 ? 'Out of Stock' : s <= 5 ? `Low (${s} left)` : `In Stock (${s})`;
                  return `<td class="py-3 px-3 font-mono font-semibold ${cls}">${statusLabel}</td>`;
                })
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Colors</td>
              ${entries
                .map(({ p }) => {
                  const cols = Array.isArray(p.colors) ? p.colors : [];
                  return `
                    <td class="py-3 px-3">
                      <div class="flex flex-wrap gap-1.5">
                        ${cols
                          .map(
                            (c) =>
                              `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-offwhite dark:bg-darkbg border border-black/8 dark:border-white/10 text-[10px]"><span class="w-2.5 h-2.5 rounded-full border border-black/20" style="background:${sanitizeHexColor(c.hex)}"></span>${escapeHtml(c.name)}</span>`
                          )
                          .join('')}
                      </div>
                    </td>
                  `;
                })
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Options</td>
              ${entries
                .map(({ p }) => `<td class="py-3 px-3">${escapeHtml((p.options || ['Standard']).join(', '))}</td>`)
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65 align-top">Key Specs</td>
              ${entries
                .map(
                  ({ p }) => `
                    <td class="py-3 px-3 align-top">
                      <ul class="space-y-1">
                        ${(p.specs || []).map((sp) => `<li class="flex gap-1.5"><span class="text-vermilion font-bold">✓</span><span>${escapeHtml(sp)}</span></li>`).join('')}
                      </ul>
                    </td>
                  `
                )
                .join('')}
            </tr>
            <tr>
              <td class="py-3 pr-4 font-semibold text-obsidian/65 dark:text-white/65">Actions</td>
              ${entries
                .map(({ p, repVar }) => {
                  const repStock = repVar ? safeNumber(repVar.stock, 0) : getProductTotalStock(p);
                  const isOut = repStock <= 0;
                  const targetColor = repVar?.color || p.colors?.[0]?.name || 'Default';
                  const targetOption = repVar?.option || p.options?.[0] || 'Standard';
                  const variantLabel = repVar ? `${repVar.color} / ${repVar.option}` : '';
                  return `
                    <td class="py-3 px-3 space-y-1.5">
                      ${
                        isOut
                          ? `<button type="button" data-v2-action="open-restock" data-product-id="${escapeHtml(p.id)}" data-variant-id="${escapeHtml(repVar?.id || '')}" data-variant-label="${escapeHtml(variantLabel)}" class="w-full py-2 rounded-xl border border-vermilion text-vermilion font-semibold hover:bg-vermilion hover:text-white transition-colors">Notify Me</button>`
                          : `<button type="button" data-v2-action="compare-add-cart" data-product-id="${escapeHtml(p.id)}" data-color="${escapeHtml(targetColor)}" data-option="${escapeHtml(targetOption)}" class="w-full py-2 rounded-xl bg-obsidian dark:bg-white text-white dark:text-obsidian font-semibold hover:bg-vermilion dark:hover:bg-vermilion dark:hover:text-white transition-colors">Add to Cart</button>`
                      }
                      <button type="button" data-v2-action="compare-inspect" data-product-id="${escapeHtml(p.id)}" class="w-full py-1.5 rounded-xl border border-black/12 dark:border-white/15 font-semibold hover:border-vermilion">Inspect Details</button>
                    </td>
                  `;
                })
                .join('')}
            </tr>
          </tbody>
        </table>
      </div>
    `;
    bindImageFallbacks(body);
  }

  function toggleCompare(productId) {
    const idx = compareIds.indexOf(productId);
    if (idx !== -1) {
      compareIds.splice(idx, 1);
      writeCompareStorage();
      renderCompareBar();
      decorateCatalog(document.getElementById('product-grid'));
      if (isCompareModalOpen()) renderCompareModalBody();
      return;
    }
    if (compareIds.length >= MAX_COMPARE) {
      showToast(`Compare up to ${MAX_COMPARE} products at a time`, 'error');
      return;
    }
    compareIds.push(productId);
    writeCompareStorage();
    renderCompareBar();
    decorateCatalog(document.getElementById('product-grid'));
    const p = getProductById(productId);
    if (p) showToast(`Added ${p.title} to comparison (${compareIds.length}/${MAX_COMPARE})`);
  }

  // -------------------------------------------------------------------------
  // 2. Back-in-Stock Notify Modal (public.restock_requests)
  // -------------------------------------------------------------------------
  function openRestockModal(productId, { variantId = null, variantLabel = '' } = {}) {
    const prod = getProductById(productId);
    if (!prod || !restockModal) return;
    restockProductId = productId;
    const matchedVar = variantId && Array.isArray(prod.variants)
      ? prod.variants.find((v) => v.id === variantId) || null
      : null;
    restockVariantId = matchedVar?.id || variantId || null;

    const prodLabel = document.getElementById('restock-product-name');
    const emailInput = document.getElementById('restock-email');
    const errEl = document.getElementById('restock-error');
    const resolvedVarLabel = variantLabel || (matchedVar ? `${matchedVar.color} / ${matchedVar.option}` : '');
    const resolvedSku = matchedVar?.sku || prod.sku || '';
    if (prodLabel) {
      prodLabel.textContent = `${prod.title}${resolvedVarLabel ? ` — ${resolvedVarLabel}` : ''}${resolvedSku ? ` (${resolvedSku})` : ''}`;
    }
    if (emailInput && !emailInput.value && state.checkout?.form?.email) {
      emailInput.value = state.checkout.form.email;
    }
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }

    if (isRestockModalOpen()) return;
    if (hasOverlayManager) {
      openOverlay('restock');
      return;
    }
    restockOpen = true;
    lockBodyScroll();
    restockModal.classList.remove('hidden');
    restockModal.classList.add('flex');
    restockModal.setAttribute('aria-hidden', 'false');
    restockTrap?.activate();
  }

  function closeRestockModal() {
    if (!restockModal || !isRestockModalOpen()) {
      restockProductId = null;
      restockVariantId = null;
      return;
    }
    restockProductId = null;
    restockVariantId = null;
    if (hasOverlayManager) {
      closeOverlay('restock');
      return;
    }
    restockOpen = false;
    restockModal.classList.add('hidden');
    restockModal.classList.remove('flex');
    restockModal.setAttribute('aria-hidden', 'true');
    restockTrap?.deactivate();
    unlockBodyScroll();
  }

  // -------------------------------------------------------------------------
  // 3. Decorate Catalog Cards & PDP (Compare Toggle + Variant Restock CTA)
  // -------------------------------------------------------------------------
  function decorateCatalogCard(card) {
    if (!card) return;
    const pid = card.getAttribute('data-product-card');
    const prod = getProductById(pid);
    if (!prod) return;

    let cmpBtn = card.querySelector('[data-v2-action="toggle-compare"]');
    const isCompared = compareIds.includes(pid);
    if (!cmpBtn) {
      const footerBox = card.querySelector('[data-card-actions]') || card.querySelector('.grid.grid-cols-2.gap-2');
      if (footerBox) {
        cmpBtn = document.createElement('button');
        cmpBtn.type = 'button';
        cmpBtn.dataset.v2Action = 'toggle-compare';
        cmpBtn.dataset.productId = pid;
        footerBox.insertAdjacentElement('afterend', cmpBtn);
      }
    }
    if (cmpBtn) {
      cmpBtn.setAttribute('aria-pressed', isCompared ? 'true' : 'false');
      cmpBtn.textContent = isCompared ? '✓ Comparing' : '+ Compare';
      cmpBtn.className = `w-full mt-1.5 py-1.5 rounded-xl text-[11px] font-mono font-semibold border transition-colors ${
        isCompared
          ? 'border-vermilion bg-vermilion/10 text-vermilion'
          : 'border-black/10 dark:border-white/12 text-obsidian/65 dark:text-white/65 hover:border-vermilion hover:text-vermilion'
      }`;
    }

    // Upgrade any out-of-stock selected variant (or whole out-of-stock product) CTA to Notify Me
    const ctaBtn =
      card.querySelector('[data-card-cta]') ||
      card.querySelector('[data-action="add-to-cart"], [data-v2-action="open-restock"]');
    if (!ctaBtn) return;

    const variants = Array.isArray(prod.variants) ? prod.variants : [];
    const hasMatrix = variants.length > 0;
    const selectedVar = hasMatrix
      ? resolveVariantBySelection(prod, ctaBtn.dataset.color, ctaBtn.dataset.option)
      : null;
    const isSelectedVarOut = hasMatrix
      ? (selectedVar ? safeNumber(selectedVar.stock, 0) <= 0 : false)
      : getProductTotalStock(prod) <= 0;

    if (isSelectedVarOut) {
      ctaBtn.disabled = false;
      ctaBtn.removeAttribute('aria-disabled');
      ctaBtn.removeAttribute('data-action');
      ctaBtn.dataset.v2Action = 'open-restock';
      ctaBtn.dataset.productId = pid;
      if (selectedVar) {
        ctaBtn.dataset.variantId = selectedVar.id || '';
        ctaBtn.dataset.variantLabel = `${selectedVar.color} / ${selectedVar.option}`;
      } else {
        delete ctaBtn.dataset.variantId;
        delete ctaBtn.dataset.variantLabel;
      }
      ctaBtn.textContent = 'Notify Me';
      ctaBtn.className =
        'py-2 rounded-xl text-xs font-semibold border border-vermilion text-vermilion hover:bg-vermilion hover:text-white transition-colors';
    }
  }

  function decorateCatalog(rootEl) {
    if (!rootEl) return;
    if (rootEl.matches?.('[data-product-card]')) {
      decorateCatalogCard(rootEl);
      return;
    }
    rootEl.querySelectorAll('[data-product-card]').forEach(decorateCatalogCard);
  }

  function decoratePdp(bodyEl, prod, selectedVariant = null) {
    if (!bodyEl || !prod) return;
    const variants = Array.isArray(prod.variants) ? prod.variants : [];
    const hasMatrix = variants.length > 0;
    const targetVar = selectedVariant || (hasMatrix ? resolveInStockVariant(prod) : null);
    const isTargetOut = hasMatrix
      ? (targetVar ? safeNumber(targetVar.stock, 0) <= 0 : false)
      : getProductTotalStock(prod) <= 0;
    if (!isTargetOut) return;

    const buyBtn = bodyEl.querySelector('[data-action="pdp-buy-now"]');
    if (buyBtn) {
      buyBtn.disabled = false;
      buyBtn.removeAttribute('aria-disabled');
      buyBtn.removeAttribute('data-action');
      buyBtn.dataset.v2Action = 'open-restock';
      buyBtn.dataset.productId = prod.id;
      if (targetVar) {
        buyBtn.dataset.variantId = targetVar.id || '';
        buyBtn.dataset.variantLabel = `${targetVar.color} / ${targetVar.option}`;
      } else {
        delete buyBtn.dataset.variantId;
        delete buyBtn.dataset.variantLabel;
      }
      buyBtn.textContent = 'Notify Me When Back in Stock';
      buyBtn.className =
        'w-full py-3 rounded-full text-xs font-semibold border-2 border-vermilion text-vermilion hover:bg-vermilion hover:text-white transition-all';
    }
  }

  // -------------------------------------------------------------------------
  // 4. Live Search Autocomplete (Desktop & Mobile)
  // -------------------------------------------------------------------------
  const autocompleteBindings = [];

  function updateAutocompleteActiveOption(entry) {
    const items = entry.boxEl.querySelectorAll('.ac-item');
    items.forEach((el, i) => {
      const active = i === entry.activeIdx;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const activeEl = entry.activeIdx >= 0 ? items[entry.activeIdx] : null;
    entry.inputEl.setAttribute('aria-activedescendant', activeEl?.id || '');
  }

  function closeAllAutocompletes() {
    for (const entry of autocompleteBindings) {
      entry.matches = [];
      entry.activeIdx = -1;
      entry.boxEl.innerHTML = '';
      entry.boxEl.classList.add('hidden');
      entry.inputEl.setAttribute('aria-expanded', 'false');
      entry.inputEl.setAttribute('aria-activedescendant', '');
    }
  }

  function renderAutocompleteBox(entry, query) {
    const clean = String(query || '').trim();
    if (clean.length < 2) {
      entry.matches = [];
      entry.activeIdx = -1;
      entry.boxEl.innerHTML = '';
      entry.boxEl.classList.add('hidden');
      entry.inputEl.setAttribute('aria-expanded', 'false');
      entry.inputEl.setAttribute('aria-activedescendant', '');
      return;
    }

    const re = new RegExp(escapeRegExp(clean), 'i');
    entry.matches = getActiveProducts()
      .filter((p) => re.test(buildProductSearchText(p)))
      .slice(0, 5);

    if (entry.matches.length === 0) {
      entry.boxEl.innerHTML = `<div class="px-4 py-3 text-xs text-obsidian/60 dark:text-white/60">No instant matches for "${escapeHtml(clean)}"</div>`;
      entry.boxEl.classList.remove('hidden');
      entry.inputEl.setAttribute('aria-expanded', 'true');
      entry.inputEl.setAttribute('aria-activedescendant', '');
      return;
    }

    const rate = state.siteConfig.usd_to_inr;
    entry.activeIdx = -1;
    entry.boxEl.innerHTML = entry.matches
      .map((p, idx) => {
        const repVar = resolveInStockVariant(p);
        const imgUrl = sanitizeImageUrl(repVar?.image_url || p.image_url);
        const price = formatMoney(getEffectivePriceUsd(p, repVar), state.currency, rate);
        const totalStock = getProductTotalStock(p);
        return `
          <button
            type="button"
            id="${escapeHtml(entry.boxEl.id)}-opt-${idx}"
            role="option"
            aria-selected="false"
            data-v2-action="ac-select"
            data-product-id="${escapeHtml(p.id)}"
            data-ac-idx="${idx}"
            class="ac-item w-full px-3.5 py-2.5 flex items-center gap-3 text-left border-b last:border-b-0 border-black/6 dark:border-white/8"
          >
            ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" alt="" class="w-10 h-10 rounded-lg object-cover img-fallback-bg shrink-0" />` : `<span class="w-10 h-10 rounded-lg img-fallback-bg shrink-0" aria-hidden="true"></span>`}
            <div class="flex-1 min-w-0">
              <p class="text-xs font-bold truncate">${escapeHtml(p.title)}</p>
              <p class="text-[10px] font-mono text-obsidian/60 dark:text-white/60">${escapeHtml(p.category)}${totalStock === 0 ? ' · Out of Stock' : ''}</p>
            </div>
            <span class="font-mono text-xs font-bold text-vermilion shrink-0">${escapeHtml(price)}</span>
          </button>
        `;
      })
      .join('');
    entry.boxEl.classList.remove('hidden');
    entry.inputEl.setAttribute('aria-expanded', 'true');
    entry.inputEl.setAttribute('aria-activedescendant', '');
  }

  function bindSearchAutocomplete(inputId, boxId) {
    const inputEl = document.getElementById(inputId);
    const boxEl = document.getElementById(boxId);
    if (!inputEl || !boxEl) return;

    inputEl.setAttribute('role', 'combobox');
    inputEl.setAttribute('aria-autocomplete', 'list');
    inputEl.setAttribute('aria-expanded', 'false');
    inputEl.setAttribute('aria-controls', boxId);
    inputEl.setAttribute('aria-activedescendant', '');

    const entry = { inputEl, boxEl, matches: [], activeIdx: -1 };
    autocompleteBindings.push(entry);

    const debouncedAc = debounce((val) => renderAutocompleteBox(entry, val), 120);
    inputEl.addEventListener('input', (e) => debouncedAc(e.target.value));
    inputEl.addEventListener('focus', (e) => {
      if (e.target.value.trim().length >= 2) renderAutocompleteBox(entry, e.target.value);
    });
    inputEl.addEventListener('keydown', (e) => {
      if (boxEl.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAllAutocompletes();
        return;
      }
      if (entry.matches.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        entry.activeIdx = (entry.activeIdx + 1) % entry.matches.length;
        updateAutocompleteActiveOption(entry);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        entry.activeIdx = (entry.activeIdx - 1 + entry.matches.length) % entry.matches.length;
        updateAutocompleteActiveOption(entry);
      } else if (e.key === 'Enter' && entry.activeIdx >= 0 && entry.matches[entry.activeIdx]) {
        e.preventDefault();
        const picked = entry.matches[entry.activeIdx];
        closeAllAutocompletes();
        openQuickView(picked.id);
      }
    });
  }

  bindSearchAutocomplete('desktop-search', 'search-autocomplete');
  bindSearchAutocomplete('mobile-search', 'mobile-search-autocomplete');

  // -------------------------------------------------------------------------
  // 5. Event Listeners & Cross-Tab Synchronization
  // -------------------------------------------------------------------------
  document.addEventListener('click', async (e) => {
    const clickedInsideAutocomplete = autocompleteBindings.some(
      ({ inputEl, boxEl }) =>
        e.target === inputEl ||
        (e.target?.closest && (e.target.closest(`#${boxEl.id}`) || e.target.closest(`#${inputEl.id}`)))
    );
    if (!clickedInsideAutocomplete) {
      closeAllAutocompletes();
    }

    const el = e.target.closest('[data-v2-action]');
    if (!el) return;
    const action = el.dataset.v2Action;

    if (action === 'toggle-compare') {
      toggleCompare(el.dataset.productId);
      return;
    }
    if (action === 'open-compare') {
      openCompareModal();
      return;
    }
    if (action === 'clear-compare') {
      compareIds = [];
      writeCompareStorage();
      renderCompareBar();
      decorateCatalog(document.getElementById('product-grid'));
      closeCompareModal();
      return;
    }
    if (action === 'close-compare') {
      closeCompareModal();
      return;
    }
    if (action === 'compare-add-cart') {
      const res = handleAddToCartAction(el.dataset.productId, el.dataset.color, el.dataset.option, 1);
      if (res?.ok) closeCompareModal();
      return;
    }
    if (action === 'compare-inspect') {
      const pid = el.dataset.productId;
      closeCompareModal();
      openQuickView(pid);
      return;
    }
    if (action === 'open-restock') {
      if (isCompareModalOpen()) closeCompareModal();
      openRestockModal(el.dataset.productId, {
        variantId: el.dataset.variantId || null,
        variantLabel: el.dataset.variantLabel || '',
      });
      return;
    }
    if (action === 'close-restock') {
      closeRestockModal();
      return;
    }
    if (action === 'copy-tracking') {
      const num = el.dataset.tracking || '';
      if (num) {
        const copied = await copyTextToClipboard(num);
        showToast(
          copied ? `Copied tracking number: ${num}` : 'Could not copy tracking number',
          copied ? 'default' : 'error'
        );
      }
      return;
    }
    if (action === 'ac-select') {
      closeAllAutocompletes();
      openQuickView(el.dataset.productId);
    }
  });

  compareModal?.addEventListener('click', (e) => {
    if (e.target === compareModal) closeCompareModal();
  });
  restockModal?.addEventListener('click', (e) => {
    if (e.target === restockModal) closeRestockModal();
  });

  if (!hasOverlayManager) {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (restockOpen) {
          e.preventDefault();
          closeRestockModal();
        } else if (compareOpen) {
          e.preventDefault();
          closeCompareModal();
        }
      }
    });
  }

  document.getElementById('restock-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const hp = document.getElementById('restock-hp');
    if (hp && hp.value.trim() !== '') {
      closeRestockModal();
      return;
    }
    const emailInput = document.getElementById('restock-email');
    const errEl = document.getElementById('restock-error');
    const submitBtn = document.getElementById('restock-submit-btn');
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
    const orig = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving alert…';
    }
    let res;
    try {
      res = await submitRestockRequest(restockProductId, email, restockVariantId);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = orig;
      }
    }

    if (!res?.ok) {
      if (errEl) {
        errEl.textContent = res?.reason || 'Could not save restock alert.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    closeRestockModal();
    showToast(
      res.alreadyRequested
        ? 'You are already on the restock list for this item.'
        : 'Restock alert saved! We will notify you when back in stock.'
    );
  });

  // Cross-tab cart, wishlist, promo, recently-viewed, currency, and theme sync
  window.addEventListener('storage', (e) => {
    if (e.key !== null && (!e.key || !e.key.startsWith('kova_'))) return;
    if (typeof syncStateFromStorageEvent === 'function') {
      const changed = syncStateFromStorageEvent(e.key);
      if (changed) {
        if (typeof onStorageSync === 'function') {
          onStorageSync(e.key);
        } else {
          applyTheme();
          syncCurrencyUI();
        }
        renderCompareBar();
        if (isCompareModalOpen()) renderCompareModalBody();
      }
    }
  });

  renderCompareBar();

  return {
    decorateCatalog,
    decoratePdp,
    syncCompareBarPosition,
    refreshCompare() {
      renderCompareBar();
      if (isCompareModalOpen()) renderCompareModalBody();
    },
  };
}