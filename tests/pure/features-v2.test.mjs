import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  csvEscapeCell,
  extractPromoCodeFromText,
  formatBundleHeading,
  initStorefrontV2,
  sanitizePostgrestSearch,
} from '../../js/features-v2.js';
import { getRemainingCountdown } from '../../js/utils.js';

describe('features-v2.js — sanitizers, formatters, countdown & copy-tracking handler', () => {
  it('csvEscapeCell neutralizes OWASP CWE-1236 formula prefixes while allowing safe numbers', () => {
    assert.equal(csvEscapeCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
    assert.equal(csvEscapeCell('+1+1'), '"\'+1+1"');
    assert.equal(csvEscapeCell('-100'), '"\'-100"');
    assert.equal(csvEscapeCell('@SUM(A1)'), '"\'@SUM(A1)"');
    assert.equal(csvEscapeCell('\t=1'), '"\'\t=1"');
    assert.equal(csvEscapeCell('   =HYPERLINK("http://x")'), '"\'   =HYPERLINK(""http://x"")"');
    assert.equal(csvEscapeCell('\uFF1D1+1'), '"\'\uFF1D1+1"');
    assert.equal(csvEscapeCell(-42.5, { isNumeric: true }), '"-42.5"');
    assert.equal(csvEscapeCell(null), '""');
    assert.equal(csvEscapeCell('Normal "Text"'), '"Normal ""Text"""');
  });

  it('sanitizePostgrestSearch strips filter injection characters and bounds length', () => {
    assert.equal(
      sanitizePostgrestSearch('desk,mat),id.eq.(1)*"foo"%bar\\baz'),
      'desk mat id.eq. 1 foo bar baz'
    );
    const longInput = 'x'.repeat(200);
    assert.equal(sanitizePostgrestSearch(longInput).length, 120);
    assert.equal(sanitizePostgrestSearch(''), '');
  });

  it('extractPromoCodeFromText extracts {CODE:...} tags and "use code ..." phrases', () => {
    assert.equal(
      extractPromoCodeFromText('Flash Sale {CODE:kova15} — ends tonight'),
      'KOVA15'
    );
    assert.equal(
      extractPromoCodeFromText('Free shipping & 20% off — Use code save_20 at checkout'),
      'SAVE_20'
    );
    assert.equal(extractPromoCodeFromText('Free shipping over $100'), null);
  });

  it('formatBundleHeading prevents double "The The" prefix', () => {
    assert.equal(formatBundleHeading('The Work & Travel Kit'), 'The Work & Travel Kit');
    assert.equal(formatBundleHeading('the desk studio bundle'), 'the desk studio bundle');
    assert.equal(formatBundleHeading('Work & Travel Kit'), 'The Work & Travel Kit');
    assert.equal(formatBundleHeading('   '), 'Curated Kit');
  });

  it('getRemainingCountdown rolls past midnight across day boundaries consistently', () => {
    const start = Date.UTC(2026, 5, 1, 12, 0, 0);
    const endIso = new Date(start + 2 * 86400_000 + 30_000).toISOString();
    assert.deepEqual(getRemainingCountdown(endIso, start), {
      active: true,
      days: '02',
      hours: '00',
      mins: '00',
      secs: '30',
    });
    assert.deepEqual(getRemainingCountdown(endIso, start + 86400_000 + 31_000), {
      active: true,
      days: '00',
      hours: '23',
      mins: '59',
      secs: '59',
    });
  });

  it('initStorefrontV2 copy-tracking action copies tracking number and notifies via toast', async () => {
    const clickListeners = [];
    const windowListeners = {};
    const copiedValues = [];
    const toasts = [];

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevStorage = globalThis.localStorage;
    const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    const storageMap = new Map();
    globalThis.localStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    };

    const mockBtn = {
      dataset: { v2Action: 'copy-tracking', tracking: 'BLUEDART-987654321' },
      closest: (sel) => (sel === '[data-v2-action]' ? mockBtn : null),
    };

    globalThis.document = {
      body: {
        dataset: {},
        appendChild: () => {},
        classList: { add: () => {}, remove: () => {} },
      },
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: (type, fn) => {
        if (type === 'click') clickListeners.push(fn);
      },
      createElement: () => ({
        style: {},
        classList: { add: () => {}, remove: () => {} },
        setAttribute: () => {},
        remove: () => {},
      }),
    };
    globalThis.window = {
      addEventListener: (type, fn) => {
        windowListeners[type] = fn;
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text) => {
            copiedValues.push(text);
          },
        },
      },
    });

    try {
      initStorefrontV2({
        state: { products: [], cart: [], wishlist: [], promo: null, currency: 'USD', filters: {} },
        getActiveProducts: () => [],
        getProductById: () => null,
        getDefaultVariantForProduct: () => null,
        getProductVariant: () => null,
        openQuickView: () => {},
        handleAddToCartAction: () => ({ ok: false }),
        submitRestockRequest: async () => ({ ok: false }),
        syncStateFromStorageEvent: () => ({ changed: false }),
        onStorageSync: () => {},
        syncCurrencyUI: () => {},
        applyTheme: () => {},
        showToast: (msg) => toasts.push(msg),
      });

      assert.ok(clickListeners.length >= 1, 'Expected delegated click listener to register');
      for (const fn of clickListeners) {
        await fn({ target: mockBtn });
      }

      assert.deepEqual(copiedValues, ['BLUEDART-987654321']);
      assert.deepEqual(toasts, ['Copied tracking number: BLUEDART-987654321']);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.localStorage = prevStorage;
      if (navDescriptor) {
        Object.defineProperty(globalThis, 'navigator', navDescriptor);
      } else {
        delete globalThis.navigator;
      }
    }
  });
});
