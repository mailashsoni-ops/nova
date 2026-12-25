import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

function resolveChromeExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    chromium.executablePath(),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Ignore unreachable paths
    }
  }
  return undefined;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// Use https:// CDN URLs intercepted by page.route so sanitizeImageUrl preserves them cleanly.
function buildMockProducts() {
  return [
    {
      id: 'kv-test-watch',
      sku: 'KV-WT-01',
      title: 'KOVA Chrono Watch',
      category: 'Electronics',
      badge: 'New',
      price_usd: 100,
      sale_price_usd: null,
      on_sale: false,
      stock: 10,
      active: true,
      rating: 4.8,
      rating_avg: 4.8,
      reviews: 12,
      rating_count: 12,
      image_url: 'https://cdn.kova.test/watch-obsidian.png',
      description: 'Precision field watch for browser test fixture.',
      colors: [
        { name: 'Obsidian', hex: '#18181B' },
        { name: 'Titanium', hex: '#71717A' },
      ],
      options: ['Standard'],
      product_variants: [
        {
          id: 'var-watch-obs',
          product_id: 'kv-test-watch',
          color: 'Obsidian',
          option: 'Standard',
          price_usd: 100,
          compare_at_price_usd: null,
          image_url: 'https://cdn.kova.test/watch-obsidian.png',
          stock: 6,
          sku: 'KV-WT-01-OBS',
        },
        {
          id: 'var-watch-tit',
          product_id: 'kv-test-watch',
          color: 'Titanium',
          option: 'Standard',
          price_usd: 80,
          compare_at_price_usd: 100,
          image_url: 'https://cdn.kova.test/watch-titanium.png',
          stock: 4,
          sku: 'KV-WT-01-TIT',
        },
      ],
    },
  ];
}

describe('Playwright E2E — storefront & account flows (mocked Supabase)', () => {
  let server;
  let baseUrl;
  let browser;
  let mockBehavior;

  function resetMockBehavior() {
    mockBehavior = {
      quoteCalls: 0,
      checkoutInvocations: [],
      recoverRequests: [],
      lookupRequests: [],
      nextQuoteResponse: null,
      checkoutResponse: { status: 500, body: { error: 'Simulated Edge Function failure' } },
      lookupOrders: {
        'KOVA-9001|buyer@example.com': {
          found: true,
          order_number: 'KOVA-9001',
          customer_name: 'Buyer One',
          status: 'shipped',
          display_currency: 'USD',
          display_total: 100,
          exchange_rate_snapshot: 84,
          subtotal_usd: 100,
          discount_usd: 0,
          shipping_usd: 0,
          total_usd: 100,
          payment_method: 'stripe',
          tracking_carrier: 'DHL Express',
          tracking_number: 'DHL-445566',
          created_at: new Date().toISOString(),
          items_json: [
            {
              product_id: 'kv-test-watch',
              title: 'KOVA Chrono Watch',
              variant: 'Obsidian / Standard',
              qty: 1,
              unit_price_usd: 100,
              line_total_usd: 100,
            },
          ],
        },
        'KOVA-9002|buyer@example.com': {
          found: true,
          order_number: 'KOVA-9002',
          customer_name: 'Buyer One',
          status: 'pending',
          display_currency: 'USD',
          display_total: 80,
          exchange_rate_snapshot: 84,
          subtotal_usd: 80,
          discount_usd: 0,
          shipping_usd: 0,
          total_usd: 80,
          payment_method: 'cod',
          tracking_carrier: null,
          tracking_number: null,
          created_at: new Date().toISOString(),
          items_json: [
            {
              product_id: 'kv-test-watch',
              title: 'KOVA Chrono Watch',
              variant: 'Titanium / Standard',
              qty: 1,
              unit_price_usd: 80,
              line_total_usd: 80,
            },
          ],
        },
      },
    };
  }

  before(async () => {
    resetMockBehavior();

    server = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/__mock__/supabase-sdk.mjs') {
        const sdkPath = path.join(__dirname, 'mock-supabase-sdk.mjs');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        fs.createReadStream(sdkPath).pipe(res);
        return;
      }

      if (pathname === '/rest/v1/products') {
        return sendJson(res, 200, buildMockProducts());
      }

      if (pathname === '/rest/v1/site_config') {
        return sendJson(res, 200, [
          {
            usd_to_inr: 84,
            free_shipping_threshold_usd: 100,
            flat_shipping_usd: 12,
            sale_ends_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
            announcement: 'Free Express Shipping over {THRESHOLD} | Use code KOVA15 for 15% off',
            image_upload_quality: 85,
          },
        ]);
      }

      if (pathname === '/rest/v1/rpc/validate_promo_code') {
        const body = await readJsonBody(req);
        const code = String(body?.p_code || '').toUpperCase();
        if (code === 'KOVA15') {
          return sendJson(res, 200, {
            valid: true,
            code: 'KOVA15',
            discount_percent: 15,
            min_order_usd: 0,
          });
        }
        return sendJson(res, 200, { valid: false, reason: 'PROMO_INVALID' });
      }

      if (pathname === '/rest/v1/rpc/quote_cart') {
        mockBehavior.quoteCalls += 1;
        const body = await readJsonBody(req);
        if (typeof mockBehavior.nextQuoteResponse === 'function') {
          return sendJson(res, 200, mockBehavior.nextQuoteResponse(body, mockBehavior.quoteCalls));
        }
        const items = (body?.p_items || []).map((item) => ({
          product_id: item.product_id,
          variant_id: item.variant_id || 'var-watch-obs',
          color: item.color || 'Obsidian',
          option: item.option || 'Standard',
          sku: 'KV-WT-01-OBS',
          image_url: 'https://cdn.kova.test/watch-obsidian.png',
          unit_price_usd: 100,
          compare_at_price_usd: null,
          qty: Number(item.qty || 1),
        }));
        const subtotal = items.reduce((s, x) => s + x.unit_price_usd * x.qty, 0);
        const hasPromo = String(body?.p_promo_code || '').toUpperCase() === 'KOVA15';
        const discount = hasPromo ? Math.round(subtotal * 0.15 * 100) / 100 : 0;
        const shipping = subtotal - discount >= 100 ? 0 : 12;
        const total = Math.round((subtotal - discount + shipping) * 100) / 100;
        return sendJson(res, 200, {
          items,
          subtotal_usd: subtotal,
          discount_usd: discount,
          shipping_usd: shipping,
          total_usd: total,
          display_total: Math.round(total * 84 * 100) / 100,
          usd_to_inr: 84,
          free_shipping_threshold_usd: 100,
          flat_shipping_usd: 12,
          promo_applied: hasPromo,
          promo_rejected: false,
          warnings: [],
          removed: [],
        });
      }

      if (pathname === '/rest/v1/rpc/lookup_order') {
        const body = await readJsonBody(req);
        mockBehavior.lookupRequests.push(body);
        const key = `${String(body?.p_order_number || '').toUpperCase()}|${String(body?.p_email || '').toLowerCase()}`;
        return sendJson(res, 200, mockBehavior.lookupOrders[key] || null);
      }

      if (pathname === '/functions/v1/checkout') {
        const body = await readJsonBody(req);
        mockBehavior.checkoutInvocations.push(body);
        return sendJson(res, mockBehavior.checkoutResponse.status, mockBehavior.checkoutResponse.body);
      }

      if (pathname === '/auth/v1/recover') {
        const body = await readJsonBody(req);
        mockBehavior.recoverRequests.push(body);
        return sendJson(res, 200, {});
      }

      // Static files from project root (inject runtime mock config into HTML)
      const relPath = pathname === '/' ? '/index.html' : pathname;
      const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(ROOT_DIR, safeRel);
      if (!filePath.startsWith(ROOT_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.html') {
        const rawHtml = fs.readFileSync(filePath, 'utf8');
        const runtimeScript = `
          <script>
            window.__KOVA_ENV__ = {
              SUPABASE_URL: ${JSON.stringify(baseUrl)},
              SUPABASE_ANON_KEY: "sb_publishable_test_mock_key",
              SUPABASE_SDK_URL: ${JSON.stringify(`${baseUrl}/__mock__/supabase-sdk.mjs`)},
              SITE_URL: ${JSON.stringify(baseUrl)},
              CAPTCHA_PROVIDER: "turnstile",
              CAPTCHA_SITE_KEY: "mock-turnstile-site-key",
              USE_CHECKOUT_EDGE_FUNCTION: true,
              PAYMENTS_ONLINE_ENABLED: true
            };
          </script>
        `;
        const injected = rawHtml.replace('<head>', `<head>\n${runtimeScript}`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(injected);
        return;
      }

      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const executablePath = resolveChromeExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox'],
    });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  beforeEach(() => {
    resetMockBehavior();
  });

  async function createIsolatedPage({ withTurnstileMock = true, clipboardLog = null } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);

    // Stub all external network origins cleanly so offline CI runs never stall on CDNs/images
    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith(baseUrl)) {
        return route.continue();
      }
      if (/\.png($|\?)|watch-/i.test(reqUrl)) {
        return route.fulfill({ status: 200, contentType: 'image/png', body: ONE_BY_ONE_PNG });
      }
      return route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
    });

    await page.addInitScript(
      ({ enableTurnstile, hasClipboardHook }) => {
        if (enableTurnstile) {
          const mock = { renders: 0, resets: 0, removes: 0, lastCallback: null };
          window.__turnstileMock = mock;
          window.turnstile = {
            render(_el, opts) {
              mock.renders += 1;
              mock.lastCallback = opts?.callback || null;
              return `mock-widget-${mock.renders}`;
            },
            reset() {
              mock.resets += 1;
            },
            remove() {
              mock.removes += 1;
            },
          };
          window.__triggerTurnstile = (token) => {
            if (typeof mock.lastCallback === 'function') {
              mock.lastCallback(token);
            }
          };
        }
        if (hasClipboardHook) {
          window.__copiedText = [];
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText: async (text) => {
                window.__copiedText.push(text);
              },
            },
          });
        }
      },
      { enableTurnstile: withTurnstileMock, hasClipboardHook: Boolean(clipboardLog) }
    );

    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    return { context, page, errors };
  }

  it('catalog swatch selection updates price, image, and discount badge', async () => {
    const { context, page, errors } = await createIsolatedPage();
    try {
      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('[data-product-card="kv-test-watch"]');
      await card.waitFor({ state: 'visible' });

      await assert.doesNotReject(async () => {
        const imgSrcBefore = await page.getAttribute('[data-card-image="kv-test-watch"]', 'src');
        assert.match(imgSrcBefore || '', /watch-obsidian\.png/);
        const priceBefore = await page.textContent('[data-card-price-wrap="kv-test-watch"]');
        assert.match(priceBefore || '', /₹8,400\.00/);
      });

      await page.click('[data-action="select-color"][data-product-id="kv-test-watch"][data-color-idx="1"]');

      const imgSrcAfter = await page.getAttribute('[data-card-image="kv-test-watch"]', 'src');
      assert.match(imgSrcAfter || '', /watch-titanium\.png/);
      const priceAfter = await page.textContent('[data-card-price-wrap="kv-test-watch"]');
      assert.match(priceAfter || '', /₹6,720\.00/);
      assert.match(priceAfter || '', /₹8,400\.00/);
      const badgeAfter = await page.textContent('[data-card-top-badge="kv-test-watch"]');
      assert.match(badgeAfter || '', /-20%/);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('add to cart, apply promo, and surface quote_cart warnings in banner', async () => {
    const { context, page, errors } = await createIsolatedPage();
    try {
      mockBehavior.nextQuoteResponse = (body) => {
        const hasPromo = String(body?.p_promo_code || '').toUpperCase() === 'KOVA15';
        return {
          items: [
            {
              product_id: 'kv-test-watch',
              variant_id: 'var-watch-obs',
              color: 'Obsidian',
              option: 'Standard',
              sku: 'KV-WT-01-OBS',
              image_url: 'https://cdn.kova.test/watch-obsidian.png',
              unit_price_usd: 100,
              compare_at_price_usd: null,
              qty: 1,
            },
          ],
          subtotal_usd: 100,
          discount_usd: hasPromo ? 15 : 0,
          shipping_usd: 12,
          total_usd: hasPromo ? 97 : 112,
          display_total: hasPromo ? Math.round(97 * 84 * 100) / 100 : Math.round(112 * 84 * 100) / 100,
          usd_to_inr: 84,
          free_shipping_threshold_usd: 100,
          flat_shipping_usd: 12,
          promo_applied: hasPromo,
          promo_rejected: false,
          warnings: hasPromo ? ['Adjusted stock warning: last unit reserved in cart.'] : [],
          removed: [],
        };
      };

      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-card-cta="kv-test-watch"]').waitFor({ state: 'visible' });
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('[data-card-cta="kv-test-watch"]'),
      ]);
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('#cart-open-btn'),
      ]);
      await page.locator('#cart-drawer:not([inert])').waitFor({ state: 'visible' });
      await page.locator('#cart-promo-input').waitFor({ state: 'visible' });
      await page.fill('#cart-promo-input', 'KOVA15');
      await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().includes('/rest/v1/rpc/quote_cart') &&
            (r.request().postData() || '').includes('KOVA15')
        ),
        page.click('#cart-promo-form button[type="submit"]'),
      ]);

      await page.locator('[data-action="remove-promo"]').waitFor({ state: 'visible' });
      await page.locator('#cart-warnings-banner').waitFor({ state: 'visible' });
      const bannerText = await page.textContent('#cart-warnings-banner');
      assert.match(bannerText || '', /Adjusted stock warning/i);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('clears active promo badge when server quote rejects promo', async () => {
    const { context, page, errors } = await createIsolatedPage();
    try {
      let rejectPromo = false;
      mockBehavior.nextQuoteResponse = (body) => {
        const requestedPromo = String(body?.p_promo_code || '').toUpperCase() === 'KOVA15';
        const qty = Number(body?.p_items?.[0]?.qty || 1);
        const subtotal = 100 * qty;
        if (rejectPromo && requestedPromo) {
          return {
            items: [
              {
                product_id: 'kv-test-watch',
                variant_id: 'var-watch-obs',
                color: 'Obsidian',
                option: 'Standard',
                sku: 'KV-WT-01-OBS',
                image_url: 'https://cdn.kova.test/watch-obsidian.png',
                unit_price_usd: 100,
                compare_at_price_usd: null,
                qty,
              },
            ],
            subtotal_usd: subtotal,
            discount_usd: 0,
            shipping_usd: 0,
            total_usd: subtotal,
            display_total: Math.round(subtotal * 84 * 100) / 100,
            usd_to_inr: 84,
            free_shipping_threshold_usd: 100,
            flat_shipping_usd: 12,
            promo_applied: false,
            promo_rejected: true,
            promo_reason: 'PROMO_EXPIRED',
            warnings: ['Promo code KOVA15 expired and was removed.'],
            removed: [],
          };
        }
        return {
          items: [
            {
              product_id: 'kv-test-watch',
              variant_id: 'var-watch-obs',
              color: 'Obsidian',
              option: 'Standard',
              sku: 'KV-WT-01-OBS',
              image_url: 'https://cdn.kova.test/watch-obsidian.png',
              unit_price_usd: 100,
              compare_at_price_usd: null,
              qty,
            },
          ],
          subtotal_usd: subtotal,
          discount_usd: requestedPromo ? subtotal * 0.15 : 0,
          shipping_usd: 0,
          total_usd: requestedPromo ? subtotal * 0.85 : subtotal,
          display_total: Math.round((requestedPromo ? subtotal * 0.85 : subtotal) * 84 * 100) / 100,
          usd_to_inr: 84,
          free_shipping_threshold_usd: 100,
          flat_shipping_usd: 12,
          promo_applied: requestedPromo,
          promo_rejected: false,
          warnings: [],
          removed: [],
        };
      };

      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-card-cta="kv-test-watch"]').waitFor({ state: 'visible' });
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('[data-card-cta="kv-test-watch"]'),
      ]);
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('#cart-open-btn'),
      ]);
      await page.locator('#cart-drawer:not([inert])').waitFor({ state: 'visible' });
      await page.fill('#cart-promo-input', 'KOVA15');
      await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().includes('/rest/v1/rpc/quote_cart') &&
            (r.request().postData() || '').includes('KOVA15')
        ),
        page.click('#cart-promo-form button[type="submit"]'),
      ]);
      await page.locator('[data-action="remove-promo"]').waitFor({ state: 'visible' });

      // Trigger server re-quote on qty increment with promo rejection active
      rejectPromo = true;
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('[data-action="cart-qty-inc"]'),
      ]);

      await page.locator('[data-action="remove-promo"]').waitFor({ state: 'hidden' });
      await page.locator('#cart-warnings-banner').waitFor({ state: 'visible' });
      const warningText = await page.textContent('#cart-warnings-banner');
      assert.match(warningText || '', /KOVA15.*expired/i);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('checkout modal resets CAPTCHA widget and refuses stale retry after simulated failure', async () => {
    const { context, page, errors } = await createIsolatedPage({ withTurnstileMock: true });
    try {
      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-card-cta="kv-test-watch"]').waitFor({ state: 'visible' });
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('[data-card-cta="kv-test-watch"]'),
      ]);
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/rest/v1/rpc/quote_cart')),
        page.click('#cart-open-btn'),
      ]);
      await page.locator('#cart-drawer:not([inert])').waitFor({ state: 'visible' });
      await page.click('[data-action="proceed-to-checkout"]');

      await page.fill('#chk-name', 'Test Buyer');
      await page.fill('#chk-email', 'buyer@example.com');
      await page.fill('#chk-phone', '+91 9876543210');
      await page.fill('#chk-country', 'India');
      await page.fill('#chk-address', '123 Studio Way');
      await page.fill('#chk-city', 'Mumbai');
      await page.fill('#chk-state', 'Maharashtra');
      await page.fill('#chk-postal', '400050');
      await page.click('#checkout-shipping-form button[type="submit"]');

      await page.locator('#chk-captcha-host').waitFor({ state: 'visible' });
      await page.waitForFunction(() => window.__turnstileMock?.renders >= 1);

      // First submit with solved CAPTCHA hits mocked 500 failure
      await page.evaluate(() => window.__triggerTurnstile('fresh-captcha-token-1'));
      await page.click('#checkout-payment-form button[type="submit"]');

      await page.locator('#chk-step2-err').waitFor({ state: 'visible' });
      assert.equal(mockBehavior.checkoutInvocations.length, 1);
      const resetCount = await page.evaluate(() => window.__turnstileMock?.resets || 0);
      assert.ok(resetCount >= 1, 'Expected turnstile.reset() after checkout failure');

      // Retrying without re-solving must stop client-side and ask for CAPTCHA (never reuse token)
      await page.click('#checkout-payment-form button[type="submit"]');
      const errText = await page.textContent('#chk-step2-err');
      assert.match(errText || '', /complete the CAPTCHA/i);
      assert.equal(mockBehavior.checkoutInvocations.length, 1);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('account recovery flow reveals forgot password form and dispatches reset request', async () => {
    const { context, page, errors } = await createIsolatedPage({ withTurnstileMock: false });
    try {
      await page.goto(`${baseUrl}/account.html`, { waitUntil: 'domcontentloaded' });
      await page.locator('#show-forgot-btn').waitFor({ state: 'visible' });
      await page.click('#show-forgot-btn');

      await page.locator('#forgot-form').waitFor({ state: 'visible' });
      await page.fill('#forgot-email', 'alice@example.com');
      await page.click('#forgot-submit-btn');

      await page.locator('#auth-alert').waitFor({ state: 'visible' });
      const alertText = await page.textContent('#auth-alert');
      assert.match(alertText || '', /password reset link has been sent/i);
      assert.equal(mockBehavior.recoverRequests.length, 1);
      assert.equal(mockBehavior.recoverRequests[0].email, 'alice@example.com');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('guest order lookup shows tracking carrier/copy for shipped and empty notice for pending', async () => {
    const { context, page, errors } = await createIsolatedPage({ clipboardLog: true });
    try {
      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.click('#header-track-order-btn');
      await page.locator('#order-lookup-form').waitFor({ state: 'visible' });

      // Shipped order with carrier + copyable tracking number
      await page.fill('#lookup-order-number', 'KOVA-9001');
      await page.fill('#lookup-email', 'buyer@example.com');
      await page.click('#order-lookup-form button[type="submit"]');

      await page.locator('#order-lookup-tracking').waitFor({ state: 'visible' });
      const shippedText = await page.textContent('#order-lookup-tracking');
      assert.match(shippedText || '', /DHL Express/);
      assert.match(shippedText || '', /DHL-445566/);

      await page.click('[data-v2-action="copy-tracking"]');
      const copied = await page.evaluate(() => window.__copiedText);
      assert.deepEqual(copied, ['DHL-445566']);

      // Pending order hides tracking until shipped
      await page.fill('#lookup-order-number', 'KOVA-9002');
      await page.click('#order-lookup-form button[type="submit"]');
      await page.waitForFunction(() => {
        const el = document.getElementById('order-lookup-tracking');
        return el && /Tracking not yet available/i.test(el.textContent || '');
      });
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
});
