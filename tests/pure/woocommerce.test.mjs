import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  fetchWooProducts,
  fetchWooReviews,
  isValidWooProxyUrl,
  lookupWooOrder,
  mapKovaOrderToWooPayload,
  mapWooOrderToKova,
  mapWooProductToKova,
  normalizeWooProxyUrl,
  sanitizeWooRedirectUrl,
  submitWooOrder,
  validateWooPromo,
} from '../../js/woocommerce-client.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('normalizeWooProxyUrl and isValidWooProxyUrl enforce HTTPS except localhost', () => {
  assert.equal(normalizeWooProxyUrl('  https://proxy.example.test/// '), 'https://proxy.example.test');
  assert.equal(isValidWooProxyUrl('https://proxy.example.test'), true);
  assert.equal(isValidWooProxyUrl('http://localhost:8787'), true);
  assert.equal(isValidWooProxyUrl('http://127.0.0.1:8787'), true);
  assert.equal(isValidWooProxyUrl('http://proxy.example.test'), false);
  assert.equal(isValidWooProxyUrl('https://YOUR-SUBDOMAIN.workers.dev'), false);
  assert.equal(isValidWooProxyUrl('https://REPLACE_ME.example.test'), false);
  assert.equal(isValidWooProxyUrl(''), false);
  assert.equal(isValidWooProxyUrl('not-a-url'), false);
});

test('sanitizeWooRedirectUrl requires HTTPS and matching allowedStoreUrl host', () => {
  assert.equal(
    sanitizeWooRedirectUrl('https://shop.example.test/checkout/order-pay/42/?key=wc_abc', 'https://shop.example.test'),
    'https://shop.example.test/checkout/order-pay/42/?key=wc_abc'
  );
  assert.equal(
    sanitizeWooRedirectUrl('http://shop.example.test/checkout/order-pay/42/', 'https://shop.example.test'),
    ''
  );
  assert.equal(
    sanitizeWooRedirectUrl('https://evil.example.test/pay', 'https://shop.example.test'),
    ''
  );
  assert.equal(sanitizeWooRedirectUrl('javascript:alert(1)', 'https://shop.example.test'), '');
});

test('mapWooProductToKova maps simple, variable, stock, HTML stripping, and image sanitization', () => {
  const simple = mapWooProductToKova({
    id: 101,
    sku: 'WC-101',
    slug: 'desk-mat',
    name: 'Wool Desk Mat',
    type: 'simple',
    status: 'publish',
    short_description: '<p>Merino <strong>felt</strong>&nbsp;desk mat.<script>alert(1)</script></p>',
    categories: [{ name: 'Desk' }],
    regular_price: '65.00',
    sale_price: '49.00',
    price: '49.00',
    on_sale: true,
    manage_stock: false,
    stock_status: 'instock',
    images: [{ src: 'javascript:alert(1)' }],
    average_rating: '4.6',
    rating_count: 14,
  });

  assert.equal(simple.id, '101');
  assert.equal(simple.description, 'Merino felt desk mat.');
  assert.equal(simple.image_url, '');
  assert.equal(simple.price_usd, 65);
  assert.equal(simple.sale_price_usd, 49);
  assert.equal(simple.on_sale, true);
  assert.equal(simple.stock, 99);
  assert.equal(simple.rating_avg, 4.6);
  assert.equal(simple.rating_count, 14);
  assert.equal(simple.active, true);

  const variable = mapWooProductToKova(
    {
      id: 202,
      sku: 'WC-202',
      slug: 'anc-headphones',
      name: 'Studio Headphones',
      type: 'variable',
      status: 'publish',
      tags: [{ slug: 'bundle', name: 'Bundle' }],
      images: [{ src: 'https://cdn.example.test/main.jpg' }],
      attributes: [
        { name: 'Color', variation: true, options: ['Black', 'Warm Sand'] },
        { name: 'Edition', variation: true, options: ['Standard', 'Pro'] },
      ],
    },
    [
      {
        id: 3001,
        sku: 'WC-202-BLK-STD',
        regular_price: '299',
        sale_price: '249',
        price: '249',
        manage_stock: true,
        stock_quantity: 5,
        stock_status: 'instock',
        attributes: [
          { name: 'Color', option: 'Black' },
          { name: 'Edition', option: 'Standard' },
        ],
      },
      {
        id: 3002,
        sku: 'WC-202-SND-PRO',
        regular_price: '349',
        sale_price: '',
        price: '349',
        manage_stock: true,
        stock_quantity: 0,
        stock_status: 'outofstock',
        attributes: [
          { name: 'Color', option: 'Warm Sand' },
          { name: 'Edition', option: 'Pro' },
        ],
      },
    ]
  );

  assert.equal(variable.is_bundle, true);
  assert.equal(variable.stock, 5);
  assert.equal(variable.on_sale, true);
  assert.equal(variable.variants.length, 2);
  assert.equal(variable.variants[0].id, '3001');
  assert.equal(variable.variants[0].compare_at_price_usd, 299);
  assert.equal(variable.variants[1].stock, 0);
  assert.equal(variable.colors.find((c) => c.name === 'Warm Sand')?.hex, '#D6CFC2');
});

test('mapWooOrderToKova and mapKovaOrderToWooPayload keep prices server-authoritative', () => {
  const payload = mapKovaOrderToWooPayload({
    items: [{ id: '202', variant_id: '3001', qty: 2, effective_price_usd: 0.01 }],
    form: {
      name: 'Ada Lovelace',
      email: 'ADA@EXAMPLE.TEST',
      phone: '+91 9876543210',
      address: '123 Main St',
      city: 'Bengaluru',
      postal: '560001',
      country: 'India',
    },
    promoCode: 'save10',
    paymentMethod: 'RAZORPAY',
    currency: 'inr',
    idempotencyKey: 'kova_test_1',
  });

  assert.equal('total' in payload, false);
  assert.equal('subtotal' in payload, false);
  assert.equal('set_paid' in payload, false);
  assert.equal('price' in payload.line_items[0], false);
  assert.deepEqual(payload.line_items[0], { product_id: 202, variation_id: 3001, quantity: 2 });
  assert.deepEqual(payload.coupon_lines, [{ code: 'SAVE10' }]);
  assert.equal(payload.billing.email, 'ada@example.test');
  assert.equal(payload.billing.first_name, 'Ada');
  assert.equal(payload.billing.last_name, 'Lovelace');

  const mappedOrder = mapWooOrderToKova(
    {
      id: 77,
      number: '10077',
      status: 'processing',
      currency: 'USD',
      discount_total: '24.90',
      shipping_total: '0.00',
      total: '473.10',
      payment_method: 'stripe',
      payment_url: 'https://shop.example.test/checkout/order-pay/77/?key=wc_xyz',
      billing: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.test', city: 'Bengaluru', country: 'IN' },
      coupon_lines: [{ code: 'save10' }],
      line_items: [{ product_id: 202, variation_id: 3001, name: 'Studio Headphones', quantity: 2, price: 249, total: '498.00' }],
      meta_data: [
        { key: '_kova_fx_rate', value: '84' },
        { key: '_tracking_carrier', value: 'DHL' },
        { key: '_tracking_number', value: 'DHL123' },
      ],
      date_created_gmt: '2026-12-19T12:00:00',
    },
    { allowedStoreUrl: 'https://shop.example.test' }
  );

  assert.equal(mappedOrder.order_number, '10077');
  assert.equal(mappedOrder.status, 'paid');
  assert.equal(mappedOrder.promo_code, 'SAVE10');
  assert.equal(mappedOrder.tracking_carrier, 'DHL');
  assert.equal(mappedOrder.tracking_number, 'DHL123');
  assert.equal(mappedOrder.exchange_rate_snapshot, 84);
  assert.equal(mappedOrder.display_currency, 'INR');
  assert.equal(mappedOrder.display_total, 39740.4);
  assert.equal(mappedOrder.payment_url, 'https://shop.example.test/checkout/order-pay/77/?key=wc_xyz');
});

test('WooCommerce proxy client handles success, HTTP errors, and timeouts', async () => {
  const okFetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url.endsWith('/products')) {
        return {
          products: [{ id: 10, name: 'Lamp', price: '120', regular_price: '120', stock_status: 'instock', status: 'publish' }],
          variations_by_product: {},
        };
      }
      if (url.endsWith('/products/10/reviews')) {
        return {
          reviews: [{ id: 5, product_id: 10, reviewer: 'Sam', rating: 5, review: '<p>Great!</p>', verified: true }],
        };
      }
      if (url.endsWith('/promo/validate')) {
        return { valid: true, code: 'SAVE10', discount_percent: 10, min_order_usd: 50 };
      }
      if (url.endsWith('/orders')) {
        return {
          order: { id: 88, number: '10088', status: 'pending', total: '120.00', billing: { email: 'a@b.co' } },
          payment_url: 'https://shop.example.test/checkout/order-pay/88/',
        };
      }
      return { order: { id: 88, number: '10088', status: 'pending', total: '120.00', billing: { email: 'a@b.co' } } };
    },
  });

  const prodRes = await fetchWooProducts({ proxyUrl: 'https://proxy.example.test', fetchImpl: okFetch });
  assert.equal(prodRes.ok, true);
  assert.equal(prodRes.products.length, 1);

  const revRes = await fetchWooReviews('10', { proxyUrl: 'https://proxy.example.test', fetchImpl: okFetch });
  assert.equal(revRes.ok, true);
  assert.equal(revRes.reviews[0].comment, 'Great!');
  assert.equal(revRes.reviews[0].verified_purchase, true);

  const promoRes = await validateWooPromo('save10', 120, { proxyUrl: 'https://proxy.example.test', fetchImpl: okFetch });
  assert.equal(promoRes.ok, true);
  assert.equal(promoRes.data.discount_percent, 10);

  const orderRes = await submitWooOrder(
    { line_items: [{ product_id: 10, quantity: 1 }] },
    { proxyUrl: 'https://proxy.example.test', allowedStoreUrl: 'https://shop.example.test', fetchImpl: okFetch }
  );
  assert.equal(orderRes.ok, true);
  assert.equal(orderRes.order.payment_url, 'https://shop.example.test/checkout/order-pay/88/');

  const lookupRes = await lookupWooOrder('10088', 'a@b.co', {
    proxyUrl: 'https://proxy.example.test',
    allowedStoreUrl: 'https://shop.example.test',
    fetchImpl: okFetch,
  });
  assert.equal(lookupRes.ok, true);
  assert.equal(lookupRes.order.order_number, '10088');

  const errRes = await fetchWooProducts({
    proxyUrl: 'https://proxy.example.test',
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: 'Rate limit exceeded' }),
    }),
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error.hint, 'RATE_LIMIT_EXCEEDED');

  const abortRes = await fetchWooProducts({
    proxyUrl: 'https://proxy.example.test',
    timeoutMs: 10,
    fetchImpl: (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }),
  });
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.error.hint, 'TIMEOUT');
});

test('store.js operates end-to-end in WooCommerce mode with mocked proxy fetch', () => {
  const script = `
    import assert from 'node:assert/strict';

    globalThis.__KOVA_ENV__ = {
      COMMERCE_BACKEND: 'woocommerce',
      WOOCOMMERCE_PROXY_URL: 'https://proxy.example.test',
      WOOCOMMERCE_STORE_URL: 'https://shop.example.test',
    };

    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      const u = String(url);
      if (u.endsWith('/products')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            products: [{
              id: 501,
              sku: 'WC-501',
              slug: 'test-lamp',
              name: 'Test Lamp',
              type: 'simple',
              status: 'publish',
              regular_price: '200.00',
              price: '200.00',
              manage_stock: true,
              stock_quantity: 5,
              stock_status: 'instock',
              images: [{ src: 'https://cdn.example.test/lamp.jpg' }],
              categories: [{ name: 'Lighting' }],
            }],
            variations_by_product: {},
          }),
        };
      }
      if (u.endsWith('/config')) {
        return { ok: true, status: 200, json: async () => ({ config: { usd_to_inr: 1, free_shipping_threshold_usd: 150, flat_shipping_usd: 10 } }) };
      }
      if (u.endsWith('/promo/validate')) {
        return { ok: true, status: 200, json: async () => ({ valid: true, code: 'WOO10', discount_percent: 10, min_order_usd: 100 }) };
      }
      if (u.endsWith('/cart/quote')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            usd_to_inr: 1,
            free_shipping_threshold_usd: 150,
            flat_shipping_usd: 10,
            subtotal_usd: 200,
            discount_usd: 20,
            shipping_usd: 0,
            total_usd: 180,
            display_total: 180,
            promo_applied: true,
            items: [{
              product_id: '501',
              variant_id: null,
              color: 'Default',
              option: 'Standard',
              sku: 'WC-501',
              image_url: 'https://cdn.example.test/lamp.jpg',
              qty: 1,
              unit_price_usd: 200,
              compare_at_price_usd: null,
            }],
            warnings: [],
          }),
        };
      }
      if (u.endsWith('/orders')) {
        const sent = JSON.parse(init.body);
        assert.equal('total' in sent, false);
        assert.equal('set_paid' in sent, false);
        assert.equal(sent.line_items[0].product_id, 501);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            order: {
              id: 901,
              number: '10901',
              status: 'pending',
              currency: 'USD',
              subtotal_usd: 200,
              discount_total: '20.00',
              shipping_total: '0.00',
              total: '180.00',
              payment_method: 'card',
              billing: { first_name: 'Ada', last_name: 'L', email: 'ada@example.test' },
              line_items: [{ product_id: 501, name: 'Test Lamp', quantity: 1, price: 200, total: '200.00' }],
            },
            payment_url: 'https://shop.example.test/checkout/order-pay/901/?key=wc_ok',
          }),
        };
      }
      if (u.endsWith('/orders/lookup')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            order: {
              id: 901,
              number: '10901',
              status: 'processing',
              currency: 'USD',
              total: '180.00',
              billing: { first_name: 'Ada', last_name: 'L', email: 'ada@example.test' },
              line_items: [],
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
    };

    const store = await import('./js/store.js');
    assert.equal(store.isOnlineCheckoutEnabledForStore(), true);

    const cfgRes = await store.loadSiteConfig();
    assert.equal(cfgRes.ok, true);
    assert.equal(store.state.siteConfig.usd_to_inr, 1);

    const prodRes = await store.loadProducts();
    assert.equal(prodRes.ok, true);
    assert.equal(store.state.catalogSource, 'woocommerce');
    assert.equal(store.state.products[0].id, '501');

    const addRes = store.addToCart('501', 'Default', 'Standard', 1);
    assert.equal(addRes.ok, true);

    const promoRes = await store.applyPromoCode('woo10');
    assert.equal(promoRes.ok, true);
    assert.equal(store.state.promo.code, 'WOO10');

    const quoteRes = await store.syncCartQuoteFromServer();
    assert.equal(quoteRes.ok, true);
    assert.equal(store.getCartTotals().totalUsd, 180);

    store.state.checkout.form = {
      name: 'Ada L',
      email: 'ada@example.test',
      phone: '+1 555 0100',
      address: '1 Main St',
      city: 'NY',
      postal: '10001',
      country: 'United States',
    };
    store.state.currency = 'INR';
    store.state.checkout.paymentMethod = 'razorpay';
    assert.equal(store.setCurrency('USD'), 'INR');

    const orderRes = await store.submitOrder();
    assert.equal(orderRes.ok, true);
    assert.equal(orderRes.order.order_number, '10901');
    assert.equal(orderRes.order.payment_url, 'https://shop.example.test/checkout/order-pay/901/?key=wc_ok');
    assert.equal(store.state.cart.length, 0);

    const lookupRes = await store.lookupOrder('10901', 'ada@example.test');
    assert.equal(lookupRes.status, 'paid');
    assert.equal(calls.length, 6);
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT_DIR,
    stdio: 'pipe',
  });
});
