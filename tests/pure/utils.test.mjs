import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  COD_MAX_ORDER_USD,
  calculateCartTotals,
  computeDeliveryEstimate,
  formatMoney,
  getEffectivePriceUsd,
  getRemainingCountdown,
  getValidPaymentMethods,
  isIndiaShippingCountry,
  isValidIndianPin,
  normalizePaymentMethod,
  sanitizeImageUrl,
} from '../../js/utils.js';

describe('utils.js — pure formatting & pricing utilities', () => {
  it('formatMoney formats USD and INR cleanly with 2 decimal places', () => {
    assert.equal(formatMoney(49, 'USD', 84), '$49.00');
    assert.equal(formatMoney(12.345, 'USD', 84), '$12.35');
    assert.equal(formatMoney(49, 'INR', 84), '₹4,116.00');
    assert.equal(formatMoney(10, 'INR', 85.5), '₹855.00');
    assert.equal(formatMoney(-5, 'USD', 84), '$0.00');
  });

  it('computeDeliveryEstimate handles domestic India/US vs international shipping', () => {
    assert.equal(computeDeliveryEstimate('India'), 'Est. delivery in 2–4 business days');
    assert.equal(computeDeliveryEstimate('  india '), 'Est. delivery in 2–4 business days');
    assert.equal(computeDeliveryEstimate('United States'), 'Est. delivery in 2–4 business days');
    assert.equal(computeDeliveryEstimate('USA'), 'Est. delivery in 2–4 business days');
    assert.equal(computeDeliveryEstimate('us'), 'Est. delivery in 2–4 business days');
    assert.equal(
      computeDeliveryEstimate('United Kingdom'),
      'Est. international delivery in 4–7 business days'
    );
    assert.equal(
      computeDeliveryEstimate(''),
      'Est. international delivery in 4–7 business days'
    );
  });

  it('getRemainingCountdown splits multi-week intervals into days without overflowing hours', () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);
    // 16 days, 3 hours, 4 mins, 5 secs ahead
    const targetMs =
      now + ((16 * 86400 + 3 * 3600 + 4 * 60 + 5) * 1000);
    const countdown = getRemainingCountdown(new Date(targetMs).toISOString(), now);
    assert.deepEqual(countdown, {
      active: true,
      days: '16',
      hours: '03',
      mins: '04',
      secs: '05',
    });

    assert.equal(getRemainingCountdown(null, now).active, false);
    assert.equal(getRemainingCountdown('not-a-date', now).active, false);
    assert.equal(getRemainingCountdown(new Date(now).toISOString(), now).active, false);
    assert.equal(getRemainingCountdown(new Date(now - 1000).toISOString(), now).active, false);
  });

  it('getEffectivePriceUsd resolves variant prices, lowest variant price, and legacy sales', () => {
    const prod = {
      id: 'p1',
      price_usd: 120,
      variants: [
        { color: 'Black', option: 'Standard', price_usd: 95, compare_at_price_usd: 120 },
        { color: 'Silver', option: 'Pro', price_usd: 110, compare_at_price_usd: null },
      ],
    };
    assert.equal(getEffectivePriceUsd(prod), 95);
    assert.equal(getEffectivePriceUsd(prod, prod.variants[1]), 110);

    const legacySale = { id: 'p2', price_usd: 80, on_sale: true, sale_price_usd: 64 };
    assert.equal(getEffectivePriceUsd(legacySale), 64);
    assert.equal(getEffectivePriceUsd(null), 0);
  });

  it('isIndiaShippingCountry accepts IN / India / IND case-insensitively', () => {
    assert.equal(isIndiaShippingCountry('India'), true);
    assert.equal(isIndiaShippingCountry('in'), true);
    assert.equal(isIndiaShippingCountry(' IND '), true);
    assert.equal(isIndiaShippingCountry('United States'), false);
    assert.equal(isIndiaShippingCountry(''), false);
  });

  it('isValidIndianPin validates 6-digit Indian PIN codes', () => {
    assert.equal(isValidIndianPin('400050'), true);
    assert.equal(isValidIndianPin('110 001'), true);
    assert.equal(isValidIndianPin('012345'), false);
    assert.equal(isValidIndianPin('40005'), false);
    assert.equal(isValidIndianPin('97205'), false);
    assert.equal(isValidIndianPin('40005A'), false);
  });

  it('sanitizeImageUrl enforces strict https:// policy and rejects http, relative, and javascript URLs', () => {
    assert.equal(
      sanitizeImageUrl('  https://cdn.example.com/kova/desk-mat.webp?v=2  '),
      'https://cdn.example.com/kova/desk-mat.webp?v=2'
    );
    assert.equal(sanitizeImageUrl('http://cdn.example.com/desk-mat.webp'), '');
    assert.equal(sanitizeImageUrl('./assets/desk-mat.webp'), '');
    assert.equal(sanitizeImageUrl('images/desk-mat.webp'), '');
    assert.equal(sanitizeImageUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeImageUrl('data:image/png;base64,AAAA'), '');
    assert.equal(sanitizeImageUrl('https://'), '');
    assert.equal(sanitizeImageUrl(`https://example.com/${'a'.repeat(2040)}.png`), '');
  });

  it('payment method helpers gate online methods behind onlineEnabled and restrict COD to INR + India', () => {
    assert.equal(COD_MAX_ORDER_USD, 500);
    assert.deepEqual(getValidPaymentMethods('INR', 'United States', { onlineEnabled: false }), []);
    assert.equal(normalizePaymentMethod('razorpay', 'INR', 'United States', { onlineEnabled: false }), '');

    const inrIndiaCod = getValidPaymentMethods('INR', 'India', { onlineEnabled: false });
    assert.deepEqual(
      inrIndiaCod.map((m) => m.id),
      ['cod']
    );
    assert.equal(normalizePaymentMethod('razorpay', 'INR', 'India', { onlineEnabled: false }), 'cod');

    const inrIndiaOnline = getValidPaymentMethods('INR', 'India', { onlineEnabled: true });
    assert.deepEqual(
      inrIndiaOnline.map((m) => m.id),
      ['razorpay', 'cod']
    );

    const inrIntlOnline = getValidPaymentMethods('INR', 'United States', { onlineEnabled: true });
    assert.deepEqual(
      inrIntlOnline.map((m) => m.id),
      ['razorpay']
    );
  });

  it('calculateCartTotals computes post-discount shipping threshold accurately', () => {
    const totals = calculateCartTotals({
      items: [{ effective_price_usd: 110, qty: 1 }],
      promo: { code: 'SAVE20', discount_percent: 20, min_order_usd: 50 },
      currency: 'USD',
      siteConfig: { usd_to_inr: 84, free_shipping_threshold_usd: 100, flat_shipping_usd: 12 },
    });
    assert.equal(totals.subtotalUsd, 110);
    assert.equal(totals.discountUsd, 22);
    assert.equal(totals.afterDiscountUsd, 88);
    assert.equal(totals.shippingUsd, 12);
    assert.equal(totals.totalUsd, 100);
    assert.equal(totals.promoEligible, true);
  });
});
