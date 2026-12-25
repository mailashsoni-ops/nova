# KOVA Storefront — Production Setup, Security & Deployment Guide

This guide walks through deploying KOVA's zero-build storefront (`index.html`), protected Admin Studio (`admin.html`), and Supabase backend (`supabase/*.sql`) on **GitHub Pages + Supabase**.

---

## Architecture & Security Model

- **Zero-Runtime-Build Deployment:** Native browser ES modules (`type="module"`) + precompiled static Tailwind CSS (`css/tailwind.css`) + pinned Supabase ESM CDN (`https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm`). Run `pnpm run build:css` after editing HTML/JS utility classes or Tailwind theme tokens.
- **No Secrets in Client Code:** Only `SUPABASE_URL` and your public key (`sb_publishable_...` or legacy `anon` JWT) live in `js/config.js`.
  > **WARNING — NEVER COMMIT SECRETS:** Never place your Supabase `sb_secret_...` key, `service_role` key, database password, Stripe secret key (`sk_live_...`), or Razorpay key secret anywhere in this repository or client JS. All privileged writes and secrets belong strictly inside Postgres (`SECURITY DEFINER` RPCs) or Supabase Edge Function environment secrets.
- **Server-Validated Pricing & Stock:** Checkout calls `public.submit_order(...)`, which locks product rows (`FOR UPDATE`), computes line/promo/shipping/FX totals from Postgres tables, deducts stock atomically, and writes an immutable snapshot into `public.orders`.
- **Admin Authorization:** `admin.html` is intentionally public on GitHub Pages. Data access is enforced server-side by Supabase Auth JWTs, `public.is_admin()`, Postgres Row-Level Security (RLS), Storage bucket policies, and immutability triggers.

---

## Step 1: Create Your Supabase Project

1. Sign in at [supabase.com](https://supabase.com) and create a new project.
2. Wait for the Postgres database and Auth service to finish provisioning.

---

## Step 2: Run the SQL Migrations (In Exact Order)

Open **Supabase Dashboard → SQL Editor → New Query** and execute the migrations from `supabase/` in this exact order:

```text
schema.sql → migration_v2.sql → migration_v3.sql → migration_v4.sql → migration_v4b.sql → migration_v5.sql → migration_v6.sql → migration_v7.sql → migration_v8.sql
```

1. **`supabase/schema.sql`** — Creates core tables (`products`, `promo_codes`, `orders`, `subscribers`, `admin_users`, `site_config`), `public.is_admin()`, strict RLS policies, immutability trigger (`enforce_order_immutability`), base `public.lookup_order(...)`, the `product-images` Storage bucket + policies, and adds `products`, `site_config`, and `orders` to `supabase_realtime`.
2. **`supabase/migration_v2.sql`** — Adds `tracking_carrier`, `tracking_number`, and legacy `admin_notes` to `public.orders` (exposing tracking—never internal notes—in `lookup_order`), creates `public.restock_requests` with RLS, adds the `image_url` HTTPS `CHECK` constraint on `products`, creates `get_admin_dashboard_metrics()`, creates promo-usage restore helper, and adds `cancel_stale_pending_orders(p_older_than_minutes)`.
3. **`supabase/migration_v3.sql`** — Adds `customer_profiles` (2000-byte address limit, own-profile or admin read, own-profile update), signup provisioning trigger, `orders.user_id` column, and verified-email one-time guest order linking (`claim_guest_orders`).
4. **`supabase/migration_v4.sql`** — Adds the `reviews` table (1–5 stars, one review per product per authenticated user, indexed by `reviews(user_id)`), strict RLS, `products.rating_avg` / `products.rating_count` columns, the `trg_reviews_sync_product_rating` (`AFTER INSERT OR UPDATE OR DELETE`) rating sync trigger, and rating backfill. Ratings and review counts are calculated from `public.reviews` and cannot be manually edited.
5. **`supabase/migration_v4b.sql`** — Restricts review submission to verified purchasers (`status IN ('paid','processing','shipped','delivered')` via `user_id` or confirmed email match), allows users to edit/delete their own reviews (`reviewer_name` trigger preserved on `UPDATE`), and adds `review_is_verified_purchase()` + `reviews_with_verification` view (`verified_purchase`).
6. **`supabase/migration_v5.sql`** — Adds the `product_variants` variation matrix (`color`, `option`, `price_usd`, `stock`, `sku`), `save_product_variants` RPC, `quote_cart` RPC, the **single canonical `public.submit_order(...)`** checkout RPC, and the consolidated cancellation restore trigger (`handle_order_cancellation_restore`).
7. **`supabase/migration_v6.sql`** — Moves internal `admin_notes` off `public.orders` into admin-only `public.order_admin_notes` (`is_admin()` RLS on SELECT/INSERT/UPDATE/DELETE), backfills any existing notes, drops `public.orders.admin_notes` so signed-in customers reading own orders via REST cannot see internal notes, refreshes `lookup_order(...)`, hardens `extract_request_client_ip()` against spoofable `x-forwarded-for`, and enforces `submit_order(...)` execution for `service_role` only (`anon`/`authenticated` revoked so browsers cannot bypass `checkout` CAPTCHA).
8. **`supabase/migration_v7.sql`** — Adds `public.save_product_with_variants(p_product, p_variants)` so Admin product + variant matrix saves run in a single atomic transaction (failures such as duplicate variant SKUs roll back the entire save with no orphaned product row), and aligns `product_variants_image_url_chk` with `products_image_url_chk` (`https://`-only).
9. **`supabase/migration_v8.sql`** — Adds the `restock_requests_unnotified_idx` partial index and the admin-only `public.increment_variant_stock(p_variant_id, p_delta)` RPC for atomic variant restocking in Admin Studio.

Then run the supporting RPC/seed scripts (and optional one-time cleanup if upgrading from an older partial-save state):

10. **`supabase/validate_promo_code.sql`** — Creates the lock-free `public.validate_promo_code(...)` RPC.
11. **`supabase/seed.sql`** — Upserts the 13 initial KOVA products (`kv-el-01` .. `kv-bd-01`, including the `Work & Travel Kit` bundle) starting at `0.0` rating / `0` reviews, initial promo codes (`KOVA15`, `SAVE20`), and distributed initial variant inventory. Safe to re-run without resetting live stock, review stats, or promo usage counts. A fresh setup shows zero reviews until real customer reviews are submitted.
12. **`supabase/cleanup_orphaned_images.sql`** *(one-time maintenance, if needed)* — Finds any `products` or `product_variants` rows whose `image_url` references a missing `product-images` Storage object and clears or restores them from a valid variant image.

---

## Step 3: Configure `js/config.js`

1. In Supabase Dashboard, go to **Project Settings → API Keys** (or **Data API**).
2. Copy your **Project URL** (`https://<project-ref>.supabase.co`, with no trailing slash) and your public client key (**Publishable key** `sb_publishable_...` on newer Supabase projects, or legacy **anon public** JWT key `eyJ...`). Both work identically with `@supabase/supabase-js@2.120.0` and the `tests/integration/` scripts.
3. Open `js/config.js` (or inject `window.__KOVA_ENV__` before your module scripts in HTML): `runtimeEnv` (`window.__KOVA_ENV__`) takes precedence cleanly and trailing slashes are stripped automatically from `SUPABASE_URL`:

```html
<script>
  window.__KOVA_ENV__ = {
    SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
    SUPABASE_ANON_KEY: 'YOUR_PUBLISHABLE_OR_LEGACY_ANON_KEY',
    SUPPORT_EMAIL: 'support@yourdomain.com',
    SITE_URL: 'https://YOUR-USERNAME.github.io/YOUR-REPO',
    CANONICAL_HOST: 'YOUR-USERNAME.github.io',
    EXCHANGE_RATE_INR: 84,
    KOVA_PROD: true, // or NODE_ENV: 'production' — refuses silent Demo Mode if SUPABASE_URL is blank
    // Optional: 'turnstile' | 'hcaptcha'
    CAPTCHA_PROVIDER: '',
    CAPTCHA_SITE_KEY: '',
    // Required = true in production: submit_order() is restricted to service_role and must go through supabase/functions/checkout
    USE_CHECKOUT_EDGE_FUNCTION: true,
    // Keep false until create-payment-session and payment-webhook Edge Functions are built and deployed
    PAYMENTS_ONLINE_ENABLED: false,
  };
</script>
```

> **BOLD REMINDER:** **NEVER paste your `sb_secret_...` or `service_role` key into `js/config.js` or commit live project credentials to a public repo if deploying via runtime injection.** Only public keys belong in client code.

If `SUPABASE_URL` / `SUPABASE_ANON_KEY` are left blank or if the jsDelivr SDK CDN is unreachable, the storefront automatically stays in **Demo Mode** without breaking page load.

---

## Step 4: Create Your First Admin Account Safely

1. In Supabase Dashboard, go to **Authentication → Users → Add User → Create new user**.
2. Enter your admin email and strong password (check **Auto Confirm User**).
3. *(Recommended)* Go to **Authentication → Sign In / Providers → Email** (or **Auth Settings**) and disable **Allow new users to sign up** if you do not want public user self-registration on this project. Even if self-signup remains enabled, non-admins are blocked by `public.admin_users`, RLS, and `admin.js`.
4. Grant admin privileges in **SQL Editor**:

```sql
INSERT INTO public.admin_users (user_id)
SELECT id
FROM auth.users
WHERE email = 'your-email@example.com';
```

5. Verify in **Authentication → URL Configuration**:
   - Set **Site URL** to your deployed `SITE_URL` (for example `https://YOUR-USERNAME.github.io/YOUR-REPO/`). Notice `<link rel="canonical">`, `og:url`, and JSON-LD in `index.html` resolve dynamically from `SITE_URL` / `CANONICAL_HOST` (or set the fallback `https://example.com/` tags in `index.html` to match your `SITE_URL` before deploying for social crawlers that do not execute inline `<script>`).
   - Add **Redirect URLs** for password recovery:
     - `https://YOUR-USERNAME.github.io/YOUR-REPO/admin.html`
     - `http://localhost:8000/admin.html` (if testing locally)

---

## Step 5: Verify Storage, Realtime & GitHub Pages Deployment

1. **Storage Bucket & HTTPS Image Policy:**
   - Open **Storage → Buckets** and confirm `product-images` exists, is marked **Public**, has a **5 MB** file size limit, and allows `image/jpeg`, `image/png`, `image/webp`.
   - All product and variant images must be `https://` URLs (`<= 2048` characters, no whitespace); Supabase Storage public URLs are always `https://`. `http://` and relative paths are rejected both in Admin UI validation and Postgres `CHECK` constraints (`products_image_url_chk`, `product_variants_image_url_chk`).
   - Upload an image from `admin.html → Products → + Add Product` and confirm it compresses to `.webp` and loads on `index.html`.
2. **Realtime:**
   - Open **Database → Replication / Publications** (or run `SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime';`) and verify `products`, `site_config`, and `orders` are present.
   - Open `index.html` and `admin.html` side by side; edit a product price/stock or `site_config.announcement` in Admin and confirm `index.html` updates within ~1 second without reloading (and new storefront orders appear live in Admin).
3. **GitHub Pages Deployment:**
   - If you modified Tailwind classes in HTML or `js/`, rebuild the static CSS bundle first (`pnpm run build:css`) so `css/tailwind.css` stays up to date.
   - Commit and push all static assets (`*.html`, `css/`, `js/`, `supabase/`); no Node server or runtime build step is required on GitHub Pages.
   - In GitHub repository **Settings → Pages**, set **Source** to **Deploy from a branch** (`main`, `/ (root)`).
   - Visit `https://<username>.github.io/<repo>/` for the storefront and `https://<username>.github.io/<repo>/admin.html` for the Admin Studio.

### Pre-Launch Checklist

Verify every configuration value before switching DNS or announcing launch:

| Variable (`window.__KOVA_ENV__` / `js/config.js`) | Requirement before Launch |
| :--- | :--- |
| **`SUPABASE_URL`** | Project HTTPS URL (`https://<ref>.supabase.co`), no trailing slash. |
| **`SUPABASE_ANON_KEY`** | Project publishable key (`sb_publishable_...`) or legacy `anon` JWT. |
| **`SUPPORT_EMAIL`** | Real monitored support address (replaces `support@kova.store`). |
| **`SITE_URL`** | Full deployed HTTPS base URL matching Supabase Auth Site URL and `index.html` canonical/`og:url`. |
| **`CANONICAL_HOST`** | Deployed host/domain (for example `shop.yourdomain.com` or `username.github.io`). |
| **`EXCHANGE_RATE_INR`** | Initial USD → INR rate (fallback `84` until Admin updates `public.site_config.usd_to_inr`). |
| **`PAYMENTS_ONLINE_ENABLED`** | Leave `false` until `create-payment-session` and `payment-webhook` Edge Functions are built and live. |
| **`KOVA_PROD` / `NODE_ENV`** | Set `KOVA_PROD: true` (or `NODE_ENV: 'production'`) so blank `SUPABASE_URL` raises a loud error banner and refuses Demo Mode checkout. |
| **`USE_CHECKOUT_EDGE_FUNCTION`** | Set `true` (with `CAPTCHA_PROVIDER` + `CAPTCHA_SITE_KEY` if enabled). |

Also review storefront legal copy in `js/app.js` (`LEGAL_DOCUMENTS`: `contact`, `privacy`, `shipping`, `terms`) with counsel and confirm `public.site_config.sale_ends_at` is set (or cleared to `NULL` if no flash sale is running).

---

## Step 6: Run the 3-Tier Test Suite (`pure`, `browser`, `integration`)

KOVA organizes automated checks across three tiers (Node 18+ required):

1. **Tier 1 — Pure Unit Tests (`npm run test:pure`)** — Runs `node --test tests/pure/*.test.mjs` with **zero** network or Supabase dependencies (tests `js/utils.js`, `js/store.js`, and `js/features-v2.js` formatting, countdown rollover, CSV/PostgREST sanitization, cart keys, `100`/`50` quantity limits, promo math, payment method gating, CAPTCHA token single-use, and tracking-copy handlers).
2. **Tier 2 — Headless Browser E2E Tests (`npm run test:browser`)** — Runs `node --test tests/browser/*.test.mjs` using Playwright against a local HTTP server with mocked `@supabase/supabase-js` responses (covers swatch switching, cart `quote_cart` warnings, promo badge auto-clear on rejection, checkout CAPTCHA reset after failure, `/account.html` forgot-password recovery, and guest order tracking lookup).
   - Default `npm test` runs both **Tier 1 (`test:pure`) + Tier 2 (`test:browser`)** locally with no Supabase credentials required.
   - If Playwright Chromium is not installed globally on Linux/CI, install it once via `npx playwright install chromium` (on macOS, local Chrome is also detected automatically).
3. **Tier 3 — Live Supabase Integration Verification (`npm run test:integration`)** — Runs `tests/integration/run.mjs` (`tests/integration/verify-security-rpc.mjs` + `tests/integration/verify-features-v2.mjs`) against your deployed Supabase project (supports both `sb_publishable_...` and legacy `anon` JWT keys):

```bash
SUPABASE_URL="https://YOUR-PROJECT-REF.supabase.co" \
SUPABASE_ANON_KEY="YOUR_PUBLISHABLE_OR_ANON_KEY" \
SUPABASE_SERVICE_ROLE_KEY="YOUR_SERVICE_ROLE_OR_SECRET_KEY" \
ADMIN_EMAIL="your-admin@example.com" \
ADMIN_PASSWORD="your-admin-password" \
npm run test:integration
```

*(Integration requires `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Pass `SUPABASE_SERVICE_ROLE_KEY` in server-side test runs so the suite can invoke `service_role`-only `submit_order` even when CAPTCHA is active on `checkout` and exercise the 50-product `quote_cart` boundary; optionally pass `CUSTOMER_EMAIL` and `CUSTOMER_PASSWORD` if public signup is disabled or requires email confirmation.)*

Confirm every check prints `PASS` (or expected `SKIP` only for optional credentials/undeployed functions) and the process exits with code `0`.

---

## Step 7: Production Edge Checkout, `PAYMENTS_ONLINE_ENABLED`, & Payment Gateway Integration

> **Production Requirement (`USE_CHECKOUT_EDGE_FUNCTION=true`):** `public.submit_order(...)` execution is revoked from `anon` and `authenticated` and restricted strictly to `service_role`. Browsers **cannot** invoke `/rest/v1/rpc/submit_order` directly or bypass CAPTCHA verification. In production, you **must** deploy `supabase/functions/checkout` (`supabase functions deploy checkout --no-verify-jwt`) and set `USE_CHECKOUT_EDGE_FUNCTION: true` in `window.__KOVA_ENV__` (or `js/config.js`). Guest order tracking via `public.lookup_order(...)` remains enabled for `anon` and `authenticated` directly.

> **Important (`PAYMENTS_ONLINE_ENABLED`, default `false`):** Keep `PAYMENTS_ONLINE_ENABLED: false` in `js/config.js` / `window.__KOVA_ENV__` until both `create-payment-session` and `payment-webhook` Edge Functions are built, deployed, and tested end-to-end (those payment-gateway Edge Functions are separate future work). While `PAYMENTS_ONLINE_ENABLED` is `false` on a live Supabase storefront:
> - Stripe, PayPal, and Razorpay options are disabled in checkout (`handlePaymentGatewayHandoff()` also throws `"Online payments are not yet enabled"` as a hard guard so no unpaid online order can show as confirmed).
> - Only **Cash on Delivery (India, INR)** is available for live orders; non-India shipping destinations see an unavailability notice with ordering blocked.
> - In unconfigured **Demo Mode** (no Supabase keys), interactive preview checkout continues to work across methods and is clearly labeled **`DEMO — no payment taken`**.

KOVA's checkout (`js/app.js` → `handlePaymentGatewayHandoff()`) intentionally collects **zero card numbers or CVV inputs**.

To enable live online payments (`PAYMENTS_ONLINE_ENABLED: true`) later:

1. **Create a Checkout Session Edge Function** (e.g., `supabase/functions/create-payment-session/index.ts`):
   - Receive `{ order_number }` from `handlePaymentGatewayHandoff(order)` in `js/app.js`.
   - Look up `orders` on the server using `SUPABASE_SERVICE_ROLE_KEY` (stored as a Supabase Edge Function secret) and read the authoritative `total_usd` / `display_total` and `display_currency` from Postgres — **never trust amounts sent by the browser**.
   - Create a Stripe Checkout Session, PayPal Order, or Razorpay Order using gateway secret keys stored in Supabase Secrets (`supabase secrets set STRIPE_SECRET_KEY=...`).
   - Return only the hosted redirect URL (Stripe/PayPal) or public `order_id` + public `key_id` (Razorpay) to the client.
2. **Create a Payment Webhook Edge Function** (e.g., `supabase/functions/payment-webhook/index.ts`):
   - Verify the Stripe (`Stripe-Signature`) or Razorpay (`X-Razorpay-Signature`) HMAC signature using your webhook signing secret in Supabase Secrets.
   - On `checkout.session.completed` / `payment.captured`, update `public.orders`:
     ```sql
     UPDATE public.orders
     SET status = 'paid', payment_ref = <gateway_payment_id>
     WHERE order_number = <order_number> AND status = 'pending';
     ```
   - On expired/failed checkout sessions, update `status = 'cancelled'` so `handle_order_cancellation_restore()` automatically restores reserved variant stock and promo uses.

---

## Step 8: Real Email Receipts (Resend + Edge Function + Database Webhook)

KOVA includes `supabase/functions/send-receipt/index.ts`, a zero-dependency Deno Edge Function that receives a Supabase Database Webhook whenever a new row is inserted into `public.orders`, formats an HTML + plain-text order receipt (using the order's server-validated items, SKU/variant breakdown, promo discount, shipping, and currency snapshot), and sends confirmation emails to both the **customer** and optional **admin notification recipients** via the Resend API.

### 8.1 Get a Free Resend API Key

1. Sign up for a free account at [resend.com](https://resend.com) (the free tier includes 3,000 emails/month and 100 emails/day).
2. In the Resend dashboard, open **API Keys → Create API Key**:
   - Give it a name such as `kova-supabase-prod`.
   - Set **Permission** to **Sending access** (optionally scoped to your domain).
   - Copy the generated key (`re_...`) immediately — Resend only shows it once.
3. *(Recommended for production)* Open **Domains → Add Domain** and add the DNS records (`SPF` / `DKIM`) for your sending domain (for example `orders@yourdomain.com`).
   > **Sandbox Testing Note:** Before verifying a custom domain, you can test using Resend's sandbox sender `onboarding@resend.dev`, **but Resend restricts sandbox emails to the email address of your own Resend account**. Verify a domain before going live with real customer emails.

### 8.2 Set Supabase Edge Function Secrets (Never Hardcode Keys)

Never put your `RESEND_API_KEY` or webhook secrets in `index.ts` or client JS. `supabase/functions/send-receipt/index.ts` reads every secret at runtime with `Deno.env.get(...)`.

1. Log in and link your local directory to your Supabase project (replace `YOUR_PROJECT_REF` with the project ID from `https://<project-ref>.supabase.co`):
   ```bash
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```
2. Set the required Resend secret and recommended configuration secrets:
   ```bash
   # Required: your Resend API key
   supabase secrets set RESEND_API_KEY="re_your_actual_resend_api_key"

   # Required in production: verified custom sender (refuses @resend.dev when NODE_ENV=production or deployed;
   # falls back to onboarding@resend.dev only in local non-production testing)
   supabase secrets set RESEND_FROM_EMAIL="KOVA Studio <orders@yourdomain.com>"
   supabase secrets set NODE_ENV="production"

   # Recommended: receive a New Order Alert copy (supports comma-separated addresses)
   supabase secrets set ADMIN_NOTIFICATION_EMAIL="admin@yourdomain.com"

   # Required: shared secret verified against x-kova-webhook-secret header (fail-closed if unset)
   supabase secrets set WEBHOOK_SECRET="$(openssl rand -hex 32)"

   # Optional: Turnstile / hCaptcha secrets for supabase/functions/checkout
   supabase secrets set TURNSTILE_SECRET_KEY="your_turnstile_secret_key"
   # Or: supabase secrets set HCAPTCHA_SECRET_KEY="your_hcaptcha_secret_key"
   supabase secrets set CAPTCHA_REQUIRED="true"

   # Recommended in production: lock client IP extraction for checkout to the single header
   # guaranteed to be overwritten by your host (cf-connecting-ip on Supabase Edge / Cloudflare,
   # x-vercel-forwarded-for on Vercel, x-real-ip on Nginx). Unconfigured x-forwarded-for is ignored.
   supabase secrets set TRUSTED_IP_HEADER="cf-connecting-ip"

   # Optional: adds "View Order History" / "Open KOVA Admin Studio" CTA buttons + reply-to
   supabase secrets set STOREFRONT_URL="https://YOUR-USERNAME.github.io/YOUR-REPO"
   supabase secrets set REPLY_TO_EMAIL="support@yourdomain.com"
   ```
3. Confirm your secrets are registered:
   ```bash
   supabase secrets list
   ```

### 8.3 Deploy the Edge Function (`send-receipt`)

Deploy `supabase/functions/send-receipt/index.ts` using the Supabase CLI:

```bash
supabase functions deploy send-receipt --no-verify-jwt
supabase functions deploy send-restock-notification --no-verify-jwt
```

**Required in production:** Deploy the `checkout` Edge Function (`--no-verify-jwt`) and set `USE_CHECKOUT_EDGE_FUNCTION=true` so all storefront orders pass CAPTCHA verification and persistent Postgres IP rate limiting (`public.enforce_rpc_rate_limit('checkout', 8, 60)`) before calling `service_role`-only `submit_order`:

```bash
supabase functions deploy checkout --no-verify-jwt
```

> **Checkout Env, Auth Keys & Trusted IP Header Policy:**
> - **Fail-Closed Secrets:** `checkout` requires `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (injected automatically by Supabase Edge Runtime), and `WEBHOOK_SECRET` (`supabase secrets set WEBHOOK_SECRET=...`), returning HTTP `500` on every request if any are missing.
> - **Key Compatibility:** Supports both `sb_publishable_...` / `sb_secret_...` opaque keys (sent via `apikey` only, forwarding caller JWT `Authorization` only when signed in) and legacy JWT keys.
> - **Trusted Client IP Header (`TRUSTED_IP_HEADER`):** On Supabase Edge Functions (Cloudflare-fronted), **`cf-connecting-ip`** is set/overwritten by Cloudflare and is trusted first, followed by `x-vercel-forwarded-for` (Vercel) and `x-real-ip`. Spoofable `x-forwarded-for` headers are refused unless explicitly enabled (`TRUST_X_FORWARDED_FOR=true` or `TRUSTED_IP_HEADER=x-forwarded-for`). Set `TRUSTED_IP_HEADER` (e.g. `cf-connecting-ip`) to refuse all other IP headers.

> **Why `--no-verify-jwt`?** Supabase Database Webhooks invoke your Edge Function asynchronously via `pg_net` without a user JWT session. Using `--no-verify-jwt` alongside the `WEBHOOK_SECRET` set above (`x-kova-webhook-secret` header checked inside `index.ts` via constant-time comparison) allows the Database Webhook to authenticate cleanly on both publishable (`sb_publishable_`) and legacy projects without putting your Supabase `service_role` key inside webhook settings.
>
> *(Alternative)* If you prefer keeping gateway JWT verification enabled (`supabase functions deploy send-receipt`), you must include `Authorization: Bearer <YOUR_LEGACY_SERVICE_ROLE_JWT>` in the webhook's HTTP headers.

### 8.4 Set Up the Supabase Database Webhook (`orders` → `INSERT`)

1. Open **Supabase Dashboard → Database → Webhooks** (click **Enable Webhooks** if this is your first webhook on the project).
2. Click **Create a new hook** and fill in these exact settings:
   - **Name:** `send_order_receipt`
   - **Table:** Select **`orders`** (`public.orders`)
   - **Events:** Check **`Insert`** only *(leave `Update` and `Delete` unchecked so status changes do not resend order confirmation emails)*
   - **Type:** **Supabase Edge Functions**
   - **Edge Function:** Select **`send-receipt`**
   - **Method:** `POST`
   - **Timeout (ms):** `5000`
   - **HTTP Headers:**
     - Header 1: `Content-Type` → `application/json`
     - Header 2 *(if `WEBHOOK_SECRET` is set)*: `x-kova-webhook-secret` → `<exact value of your WEBHOOK_SECRET>`
3. Click **Create webhook**.

### 8.5 Verify Live Email Delivery

1. Place a test order from `index.html` using an email address allowed by your Resend setup (your Resend account email if still on `onboarding@resend.dev`, or any email once your domain is verified).
2. Inspect Edge Function logs in **Supabase Dashboard → Edge Functions → send-receipt → Logs**, or run:
   ```bash
   supabase functions logs send-receipt
   ```
3. Confirm the response returns `{ "ok": true, "order_number": "KOVA-...", "customer_email_id": "..." }` and both the customer receipt and admin alert arrive cleanly.

### 8.6 Variant Restock & Customer Notification Workflow (`send-restock-notification`)

1. Customers joining an out-of-stock alert on a product or specific variant write to `public.restock_requests(product_id, variant_id, email)` (`notified_at` starts `NULL`).
2. In **Admin Studio → Audience → Restock Demand**, alerts are grouped by product total and `(product_id, variant_id)` subgroup (`"Product — Color / Option: N requests"`), showing `"Notified X of Y waiting"` and individual email statuses (`Waiting` vs `Notified`).
3. Clicking **Restock +10** on a multi-variant product opens an inline `[Color] [Option] [Qty]` picker (single-variant products increment immediately), calling `public.increment_variant_stock(p_variant_id, p_delta)` (with fallback to `save_product_variants`).
4. After restocking above `0`, Admin Studio offers **"Notify N waiting customers?"** -> clicking invokes `supabase/functions/send-restock-notification` using the signed-in Admin JWT (`verifyCallerUserId` + `public.admin_users`).
5. `send-restock-notification` filters strictly to `notified_at IS NULL`, sends one email per waiting recipient via Resend (`Idempotency-Key: kova-restock-<row_id>`), and stamps `notified_at = now()` so no customer is notified twice for the same restock. *(Requires `RESEND_API_KEY`, verified `RESEND_FROM_EMAIL` in production, and optional `STOREFRONT_URL` / `REPLY_TO_EMAIL`.)*

---

## Troubleshooting

- **Email receipts return `500` ("missing WEBHOOK_SECRET secret") or `401 Unauthorized webhook request`:**
  - `send-receipt` fails closed whenever `WEBHOOK_SECRET` is unset (`500`). Run `supabase secrets set WEBHOOK_SECRET=...` and confirm the Database Webhook sends `x-kova-webhook-secret` with the exact same value, and that you deployed with `supabase functions deploy send-receipt --no-verify-jwt`.
- **Email receipts return `500 Missing RESEND_API_KEY secret` or `502` from Resend:**
  - Run `supabase secrets set RESEND_API_KEY="re_..."` and check `supabase functions logs send-receipt`.
  - If Resend replies *"You can only send testing emails to your own email address"*, verify your sending domain in Resend and set `RESEND_FROM_EMAIL="KOVA Studio <orders@yourdomain.com>"`.

- **RLS `403` / `42501` ("Access denied: not an admin account") on `admin.html`:**
  - Confirm the user's UUID exists in `public.admin_users`. Run:
    `INSERT INTO public.admin_users (user_id) SELECT id FROM auth.users WHERE email = 'your-email@example.com' ON CONFLICT DO NOTHING;`
- **RLS `401`/`403` on newsletter signup (`subscribers`):**
  - Ensure client calls `supabase.from('subscribers').insert({ email })` **without** `.select()`, because `anon` only has `INSERT` permission on `subscribers` (never `SELECT`).
- **Password Reset email link opens `index.html` or fails with redirect error:**
  - Add your exact `https://<domain>/.../admin.html` URL to **Supabase → Authentication → URL Configuration → Redirect URLs**.
- **Realtime updates not showing on storefront:**
  - Verify `supabase_realtime` publication includes `public.products`, `public.site_config`, and `public.orders`, and confirm `js/config.js` contains valid `SUPABASE_URL` and `SUPABASE_ANON_KEY` (no Demo Mode banner).
- **Order update throws `Order financial totals, items, and customer snapshots are immutable` or terminal status error:**
  - Expected security behavior from `trg_orders_immutability`. Only `status`, `payment_ref`, and `updated_at` may be modified on `public.orders`, and `cancelled` / `refunded` are terminal states.
