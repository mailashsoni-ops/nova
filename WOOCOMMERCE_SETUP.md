# KOVA × Headless WooCommerce Setup Guide

This storefront supports running in **headless WooCommerce mode**, keeping KOVA's UI while WooCommerce acts as the source of truth for products, variations, stock, coupons, orders, and hosted payments.

> [!CAUTION]
> **Never put WooCommerce REST API keys (`ck_...` / `cs_...`) in `index.html`, `js/config.js`, or any browser-side file.** Always route requests through the server-side proxy in `woocommerce-proxy/worker.js` (or an equivalent Supabase Edge Function / Vercel Function / Node API).

## Architecture

```mermaid
flowchart LR
  Browser["KOVA Storefront (Browser)"] --> Proxy["Serverless Proxy (woocommerce-proxy/worker.js)"]
  Proxy -->|"Basic Auth (server secrets)"| WC["WooCommerce REST API v3"]
  Browser -.->|"HTTPS redirect (payment_url)"| Checkout["WooCommerce Hosted Checkout / Gateways"]
```

- **Browser (`js/woocommerce-client.js` + `js/store.js`)**: Talks only to `WOOCOMMERCE_PROXY_URL` over HTTPS (or HTTP on `localhost`). Never sends client-computed prices, totals, or `set_paid` flags.
- **Proxy (`woocommerce-proxy/worker.js`)**: Holds `WC_CONSUMER_KEY` and `WC_CONSUMER_SECRET` in environment secrets, enforces an exact-origin CORS allowlist, validates stock and coupons live, rejects non-percent coupons cleanly, forces `set_paid: false` on new orders, and validates `payment_url` against `WC_STORE_URL`.
- **Hosted Payments**: Non-COD orders redirect to WooCommerce's signed `payment_url`, where WooCommerce's configured gateways (Stripe, Razorpay, PayPal, etc.) handle payment PCI-safely.

## 1. Create WooCommerce REST API Keys

1. In WordPress Admin, create a dedicated user (or select an API-only role) with **Shop Manager** permissions.
2. Go to **WooCommerce → Settings → Advanced → REST API → Add key**.
3. Set:
   - **Description**: `KOVA Headless Proxy`
   - **Permissions**: `Read/Write`
4. Copy the generated **Consumer key (`ck_...`)** and **Consumer secret (`cs_...`)** into a password manager temporarily — you will save them as Worker secrets in Step 2.
5. Make sure WordPress permalinks are not set to "Plain" (use **Post name**) so `/wp-json/wc/v3/*` resolves properly.

## 2. Deploy the Serverless Proxy

A zero-dependency Cloudflare Worker is included in `woocommerce-proxy/worker.js`.

```bash
cd woocommerce-proxy
cp wrangler.toml.example wrangler.toml
```

1. Edit `wrangler.toml`:
   - Set `ALLOWED_ORIGINS` to your exact storefront origin(s), comma-separated (never `*`).
   - Adjust `USD_TO_INR`, `FREE_SHIPPING_THRESHOLD_USD`, `FLAT_SHIPPING_USD`, `ANNOUNCEMENT`, and `SALE_ENDS_AT` as needed.
   - Optionally bind a KV namespace named `ORDER_IDEMPOTENCY_KV` so retried checkouts never create duplicate WooCommerce orders.
2. Store your secrets securely via Wrangler (never commit them):

```bash
npx wrangler secret put WC_STORE_URL        # e.g. https://shop.YOUR-DOMAIN.com
npx wrangler secret put WC_CONSUMER_KEY     # ck_...
npx wrangler secret put WC_CONSUMER_SECRET  # cs_...

# Optional (recommended in production)
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put NEWSLETTER_WEBHOOK_URL
npx wrangler secret put RESTOCK_WEBHOOK_URL
```

3. Deploy the Worker:

```bash
npx wrangler deploy
```

Note the deployed HTTPS URL (for example, `https://kova-woocommerce-proxy.YOUR-SUBDOMAIN.workers.dev`). Verify it responds with `{"ok":true}` at `GET /health`.

> [!NOTE]
> `woocommerce-proxy/worker.js` uses only standard Web Fetch APIs and can be ported directly to a Supabase Edge Function, Vercel Edge/Serverless Function, or Express/Fastify route if you prefer not to use Cloudflare Workers.

## 3. Switch KOVA to WooCommerce Mode

Inject `window.__KOVA_ENV__` in `index.html` **before** loading `js/app.js` (or update `CONFIG_DEFAULTS` in `js/config.js`):

```html
<script>
  window.__KOVA_ENV__ = {
    COMMERCE_BACKEND: 'woocommerce',
    WOOCOMMERCE_PROXY_URL: 'https://kova-woocommerce-proxy.YOUR-SUBDOMAIN.workers.dev',
    WOOCOMMERCE_STORE_URL: 'https://shop.YOUR-DOMAIN.com',
    // Optional: match proxy TURNSTILE_SECRET_KEY
    CAPTCHA_PROVIDER: 'turnstile',
    CAPTCHA_SITE_KEY: 'YOUR_TURNSTILE_SITE_KEY',
  };
</script>
```

Keep `COMMERCE_BACKEND: 'supabase'` (the default) whenever you want to run the original Supabase / Demo Mode backend.

## 4. Currency & Pricing Alignment (INR Only)

The storefront is locked to **Indian Rupees (`INR` / `₹`)**.

- **If your WooCommerce store currency is INR (recommended)**: keep `USD_TO_INR = "1"` in `wrangler.toml` so WooCommerce prices like `₹1,499` display directly as `₹1,499.00`, and set `FREE_SHIPPING_THRESHOLD_USD` / `FLAT_SHIPPING_USD` to your rupee values (e.g. `"4999"` and `"99"`).
- **If your WooCommerce store currency is USD**: set `USD_TO_INR` to your INR conversion rate (e.g. `"84"`).

## 5. Proxy Endpoints

| Route | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Liveness check (`{ ok: true }`) |
| `/products` | `GET` | Published products + variations (`Cache-Control: public, max-age=60`) |
| `/config` | `GET` | Public FX, shipping threshold, announcement, and sale countdown config |
| `/products/:id/reviews` | `GET` | Approved public product reviews |
| `/promo/validate` | `POST` | Validates percentage WooCommerce coupons (`PROMO_UNSUPPORTED_TYPE` for fixed/cart coupons) |
| `/cart/quote` | `POST` | Server-authoritative cart pricing, stock clamp, coupon, and shipping calculation |
| `/orders` | `POST` | Re-checks live stock, creates `pending` unpaid WooCommerce order (`set_paid: false`), returns validated `payment_url` |
| `/orders/lookup` | `POST` | Requires exact `order_number` **and** matching `billing.email` |
| `/newsletter` | `POST` | Forwards to `NEWSLETTER_WEBHOOK_URL` (returns `501` if unset) |
| `/restock` | `POST` | Forwards to `RESTOCK_WEBHOOK_URL` (returns `501` if unset) |

## 6. What Remains Managed in WordPress / WooCommerce

- **`admin.html` and `account.html`** remain Supabase-specific. In WooCommerce mode, manage products, inventory, coupons, orders, refunds, and customer accounts directly in **WordPress / WooCommerce Admin**.
- **Product reviews** on the PDP are displayed read-only from WooCommerce approved reviews; customers submit new reviews on the WooCommerce product page.
- **Newsletter & restock alerts** return `501` until you set `NEWSLETTER_WEBHOOK_URL` / `RESTOCK_WEBHOOK_URL` in the Worker (e.g., Mailchimp, Brevo, Klaviyo, or a custom webhook).

## 7. Pre-Launch Security Checklist

- [ ] `ALLOWED_ORIGINS` contains only your exact production HTTPS origin(s) (no `*`, remove `http://localhost:8000` in prod).
- [ ] `WOOCOMMERCE_STORE_URL` is set so `sanitizeWooRedirectUrl()` locks `payment_url` redirects to your WooCommerce host over HTTPS.
- [ ] Rate limiting is enabled at the edge on `POST /orders` and `POST /orders/lookup`.
- [ ] `TURNSTILE_SECRET_KEY` (Worker) and `CAPTCHA_PROVIDER: 'turnstile'` + `CAPTCHA_SITE_KEY` (frontend) are enabled.
- [ ] `ORDER_IDEMPOTENCY_KV` is bound to prevent duplicate orders on network retries.
- [ ] Payment gateways (Stripe/Razorpay/etc.) and **Cash on Delivery** (if offering COD for India) are enabled and tested in WooCommerce sandbox mode.
- [ ] For catalogs larger than 100 products or 35 variable products, add KV caching to `GET /products` to stay within Cloudflare Workers' per-request subrequest limits.
- [ ] Confirm `ck_...` and `cs_...` never appear in browser DevTools, network requests, or Git history.
