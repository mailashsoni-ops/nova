import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, describe, it } from 'node:test';

const execFileAsync = promisify(execFile);

import {
  INITIAL_PRODUCTS,
  MAX_DISTINCT_CART_PRODUCTS,
  MAX_QTY_PER_PRODUCT,
  addToCart,
  applyPromoCode,
  clearCart,
  consumeCheckoutCaptchaToken,
  getCartTotals,
  removeCartItem,
  removePromoCode,
  resetCheckoutAttemptState,
  state,
  submitOrder,
  updateCartQty,
} from '../../js/store.js';

function resetStoreState() {
  clearCart();
  removePromoCode();
  state.currency = 'INR';
  state.siteConfig = {
    usd_to_inr: 84,
    free_shipping_threshold_usd: 100,
    flat_shipping_usd: 12,
  };
  state.products = INITIAL_PRODUCTS.map((p) => structuredClone(p));
  // Ensure deterministic high-stock variants for 100/50 tests
  state.products[0].variants = [
    {
      id: `${state.products[0].id}-v1`,
      product_id: state.products[0].id,
      color: 'Obsidian',
      option: 'Standard',
      price_usd: 60,
      compare_at_price_usd: 75,
      stock: 150,
      sku: 'TEST-P0-V1',
    },
    {
      id: `${state.products[0].id}-v2`,
      product_id: state.products[0].id,
      color: 'Chalk',
      option: 'Standard',
      price_usd: 65,
      compare_at_price_usd: null,
      stock: 150,
      sku: 'TEST-P0-V2',
    },
  ];
  state.products[0].stock = 300;
  resetCheckoutAttemptState();
}

describe('store.js — cart keys, 100/50 limits, discount math, promo lifecycle & CAPTCHA single-use', () => {
  beforeEach(() => {
    resetStoreState();
  });

  it('normalizes cart keys as productId__Color__Option and merges duplicate additions', () => {
    const pid = state.products[0].id;
    const res1 = addToCart(pid, 'Obsidian', 'Standard', 2);
    assert.equal(res1.ok, true);
    assert.equal(state.cart.length, 1);
    assert.equal(state.cart[0].key, `${pid}__Obsidian__Standard`);
    assert.equal(state.cart[0].qty, 2);

    // Case-insensitive match merges into canonical key instead of creating duplicate row
    const res2 = addToCart(pid, 'obsidian', 'standard', 3);
    assert.equal(res2.ok, true);
    assert.equal(state.cart.length, 1);
    assert.equal(state.cart[0].key, `${pid}__Obsidian__Standard`);
    assert.equal(state.cart[0].qty, 5);

    removeCartItem(`${pid}__Obsidian__Standard`);
    assert.equal(state.cart.length, 0);
  });

  it('enforces MAX_QTY_PER_PRODUCT (100) across multiple variants of the same product', () => {
    assert.equal(MAX_QTY_PER_PRODUCT, 100);
    const pid = state.products[0].id;

    const r1 = addToCart(pid, 'Obsidian', 'Standard', 70);
    assert.equal(r1.ok, true);
    assert.equal(r1.addedQty, 70);

    // Adding 40 of a second variant should clamp to 30 (70 + 30 = 100)
    const r2 = addToCart(pid, 'Chalk', 'Standard', 40);
    assert.equal(r2.ok, true);
    assert.equal(r2.addedQty, 30);
    assert.equal(r2.clampedByProductLimit, true);

    // Further increment or add must be rejected at product cap
    const r3 = addToCart(pid, 'Chalk', 'Standard', 1);
    assert.equal(r3.ok, false);
    assert.equal(r3.limitExceeded, true);

    const r4 = updateCartQty(`${pid}__Obsidian__Standard`, 1);
    assert.equal(r4.ok, false);
    assert.equal(r4.limitExceeded, true);
  });

  it('enforces MAX_DISTINCT_CART_PRODUCTS (50) per order', () => {
    assert.equal(MAX_DISTINCT_CART_PRODUCTS, 50);
    state.products = Array.from({ length: 51 }, (_, idx) => ({
      id: `syn-${idx + 1}`,
      title: `Synthetic Product ${idx + 1}`,
      sku: `SYN-${idx + 1}`,
      price_usd: 25,
      stock: 10,
      active: true,
      variants: [
        {
          id: `syn-v-${idx + 1}`,
          product_id: `syn-${idx + 1}`,
          color: 'Black',
          option: 'Standard',
          price_usd: 25,
          compare_at_price_usd: null,
          stock: 10,
          sku: `SYN-${idx + 1}-V1`,
        },
      ],
    }));

    for (let i = 0; i < 50; i++) {
      const added = addToCart(`syn-${i + 1}`, 'Black', 'Standard', 1);
      assert.equal(added.ok, true);
    }
    const overLimit = addToCart('syn-51', 'Black', 'Standard', 1);
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.limitExceeded, true);
    assert.match(overLimit.reason, /50 distinct products/i);
  });

  it('applies, replaces, auto-clears on qty drop, and computes discount/shipping math accurately', async () => {
    const pid = state.products[0].id;
    // Price is $60 -> qty 2 => $120 subtotal (qualifies for KOVA15 min $0, below SAVE20 min $150)
    addToCart(pid, 'Obsidian', 'Standard', 2);

    const emptyAttempt = await applyPromoCode('');
    assert.equal(emptyAttempt.ok, false);

    const tooLowForSave20 = await applyPromoCode('SAVE20');
    assert.equal(tooLowForSave20.ok, false);
    assert.match(tooLowForSave20.reason, /SAVE20/i);

    const applied = await applyPromoCode('kova15');
    assert.equal(applied.ok, true);
    assert.equal(applied.promo.code, 'KOVA15');

    // Subtotal $120 - 15% ($18) = $102 >= $100 free shipping threshold -> shipping $0
    let totals = getCartTotals();
    assert.equal(totals.subtotalUsd, 120);
    assert.equal(totals.discountUsd, 18);
    assert.equal(totals.shippingUsd, 0);
    assert.equal(totals.totalUsd, 102);

    // Increase to qty 3 ($180 subtotal >= $150) -> replace with SAVE20 (20% off, never stacks)
    addToCart(pid, 'Obsidian', 'Standard', 1);
    const replaced = await applyPromoCode('SAVE20');
    assert.equal(replaced.ok, true);
    assert.equal(replaced.replacedCode, 'KOVA15');
    totals = getCartTotals();
    // $180 - 20% ($36) = $144 >= $100 threshold -> shipping $0
    assert.equal(totals.subtotalUsd, 180);
    assert.equal(totals.discountUsd, 36);
    assert.equal(totals.shippingUsd, 0);
    assert.equal(totals.totalUsd, 144);

    // Dropping qty from 3 ($180) to 2 ($120) violates SAVE20 min_order_usd ($150) and auto-clears promo
    const decRes = updateCartQty(`${pid}__Obsidian__Standard`, -1);
    assert.equal(decRes.ok, true);
    assert.match(decRes.promoClearedReason || '', /SAVE20/i);
    assert.equal(state.promo, null);
  });

  it('consumeCheckoutCaptchaToken prevents token reuse and clears state immediately', () => {
    state.checkout.captchaToken = 'tok-fresh-123';
    assert.equal(consumeCheckoutCaptchaToken(), 'tok-fresh-123');
    assert.equal(state.checkout.captchaToken, '');

    // Subsequent attempt even if state were repopulated with same token must return null
    state.checkout.captchaToken = 'tok-fresh-123';
    const warnMessages = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnMessages.push(args.join(' '));
    try {
      assert.equal(consumeCheckoutCaptchaToken(), null);
      assert.equal(state.checkout.captchaToken, '');
      assert.ok(warnMessages.some((m) => /reuse/i.test(m)));
    } finally {
      console.warn = origWarn;
    }
  });

  it('submitOrder refuses checkout when NODE_ENV=production and Supabase credentials are missing', async () => {
    const script = [
      "globalThis.__KOVA_ENV__ = { SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co', SUPABASE_ANON_KEY: 'REPLACE_ME', KOVA_PROD: true };",
      "const { INITIAL_PRODUCTS, addToCart, submitOrder } = await import('./js/store.js');",
      "addToCart(INITIAL_PRODUCTS[0].id, null, null, 1);",
      'const res = await submitOrder();',
      'console.log(JSON.stringify(res));',
    ].join(' ');
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: new URL('../..', import.meta.url),
        env: { ...process.env, NODE_ENV: 'production' },
      }
    );
    const lines = stdout.trim().split('\n');
    const result = JSON.parse(lines[lines.length - 1]);
    assert.equal(result.ok, false);
    assert.match(result.reason, /Configuration required/i);
  });
});
