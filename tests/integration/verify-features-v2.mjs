#!/usr/bin/env node
/**
 * KOVA v2 Security, Storage RLS & Migration Verification Suite (Zero Dependencies)
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_ANON_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/integration/verify-features-v2.mjs
 *
 * Supports both sb_publishable_... keys and legacy anon JWT keys (Node 18+ native fetch).
 */

const REQUIRED = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];
const missing = REQUIRED.filter((k) => !process.env[k] || !process.env[k].trim());
if (missing.length > 0) {
  console.error(`Missing required environment variable(s): ${missing.join(', ')}`);
  console.error(
    'Usage: SUPABASE_URL=... SUPABASE_ANON_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/integration/verify-features-v2.mjs'
  );
  process.exit(1);
}

const SUPABASE_URL = process.env.SUPABASE_URL.trim().replace(/\/+$/, '');
const ANON_KEY = process.env.SUPABASE_ANON_KEY.trim();
const SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const ADMIN_EMAIL = process.env.ADMIN_EMAIL.trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

let adminToken = '';
const results = [];

class SkipTestError extends Error {}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'PASS' });
    console.log(`PASS  ${name}`);
  } catch (err) {
    if (err instanceof SkipTestError) {
      results.push({ name, status: 'SKIP', reason: err.message });
      console.log(`SKIP  ${name}\n      -> ${err.message}`);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, status: 'FAIL', error: msg });
    console.error(`FAIL  ${name}\n      -> ${msg}`);
  }
}

async function req(urlPath, { method = 'GET', token = ANON_KEY, body, headers = {}, rawBody = false } = {}) {
  const isOpaqueKey = typeof token === 'string' && token.startsWith('sb_');
  const reqHeaders = { apikey: isOpaqueKey ? token : ANON_KEY, ...headers };
  if (!rawBody && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (!isOpaqueKey && token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${SUPABASE_URL}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : rawBody ? body : JSON.stringify(body),
  });

  const text = await res.text();
  let data = null;
  if (text) {
    let createdOrderNumber = null;

    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, ok: res.ok, data };
}

function rpc(fnName, params = {}, token = ANON_KEY) {
  return req(`/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    token,
    body: params,
  });
}

// Sign in as admin and confirm admin_users membership
{
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });

  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d?.access_token) {
    console.error(`FAIL  Admin sign-in (${res.status}): ${d?.error_description || d?.msg || 'check credentials'}`);
    process.exit(1);
  }
  adminToken = d.access_token;

  const isAdminRes = await rpc('is_admin', {}, adminToken);
  if (!isAdminRes.ok || isAdminRes.data !== true) {
    console.error(`FAIL  Admin check failed (is_admin=${JSON.stringify(isAdminRes.data)})`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// 1. Storage RLS blocks anonymous uploads to product-images bucket
// ---------------------------------------------------------------------------
await runTest('1. Storage RLS blocks anonymous uploads to product-images bucket', async () => {
  const res = await req(`/storage/v1/object/product-images/products/anon-probe-${Date.now()}.webp`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/webp' },
    body: new Uint8Array([82, 73, 70, 70]),
    rawBody: true,
  });
  assert(
    !res.ok && [400, 401, 403].includes(res.status),
    `Expected 400/401/403 on anon Storage upload, got ${res.status} (${JSON.stringify(res.data)})`
  );
});

// ---------------------------------------------------------------------------
// 2. DB CHECK constraint rejects javascript: image_url on products
// ---------------------------------------------------------------------------
await runTest('2. DB CHECK constraint rejects javascript: image_url on products', async () => {
  const ts = Date.now();
  const res = await req('/rest/v1/products', {
    method: 'POST',
    token: adminToken,
    headers: { Prefer: 'return=minimal' },
    body: {
      id: `kv-xss-${ts}`,
      slug: `xss-probe-${ts}`,
      title: 'XSS Probe',
      category: 'Electronics',
      price_usd: 10.0,
      stock: 1,
      image_url: 'javascript:alert(1)',
    },
  });
  assert(
    !res.ok && res.data?.code === '23514',
    `Expected SQLSTATE 23514 CHECK violation, got ${res.status} (${JSON.stringify(res.data)})`
  );
});

// ---------------------------------------------------------------------------
// 3. Cancel restores stock + promo uses; lookup_order exposes tracking only
// ---------------------------------------------------------------------------
await runTest(
  '3. Multi-variant stock does not multiply; cancel restores variant stock once & shipped cancel does not restore',
  async () => {
    const ts = Date.now();
    const pid = `kv-v2-${ts}`;
    const code = `V2PR_${ts}`;
    const email = `v2-buyer-${ts}@example.com`;

    let createdOrderNumber = null;
    let shippedOrderNumber = null;

    try {
      const prodRes = await rpc(
        'save_product_with_variants',
        {
          p_product: {
            id: pid,
            slug: `v2-prod-${ts}`,
            sku: `KV-V2-${ts}`,
            title: `V2 Prod ${ts}`,
            category: 'Carry',
            price_usd: 50.0,
            stock: 8,
            active: true,
          },
          p_variants: [
            { color: 'Black', option: 'Standard', price_usd: 50.0, stock: 3 },
            { color: 'Sand', option: 'Pro', price_usd: 60.0, stock: 5 },
          ],
        },
        adminToken
      );
      assert(
        prodRes.ok && Number(prodRes.data?.product?.stock) === 8,
        `Expected multi-variant stock rollup === 8 (not multiplied), got ${prodRes.status} ${JSON.stringify(prodRes.data)}`
      );

      const promoRes = await req('/rest/v1/promo_codes', {
        method: 'POST',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: {
          code,
          discount_percent: 10,
          min_order_usd: 0,
          max_uses: 5,
          active: true,
        },
      });
      assert(promoRes.ok, `Seed promo failed: ${promoRes.status} ${JSON.stringify(promoRes.data)}`);

      const orderPayload = {
        p_items: [{ product_id: pid, qty: 2, variant: 'Black / Standard' }],
        p_customer_name: 'V2 Tester',
        p_customer_email: email,
        p_customer_phone: null,
        p_shipping_address: {
          address: '12 Main St',
          city: 'Mumbai',
          postal: '400001',
          country: 'India',
        },
        p_payment_method: 'stripe',
        p_promo_code: code,
        p_display_currency: 'USD',
        p_idempotency_key: `verify_v2_${ts}_${Math.random().toString(36).slice(2, 10)}`,
      };

      const submitOrder = async (payload, clientIpSuffix = 10) => {
        if (SERVICE_ROLE_KEY) {
          return request_with_ip(payload, clientIpSuffix);
        }
        const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/checkout`, {
          method: 'POST',
          headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const edgeData = await edgeRes.json().catch(() => null);
        if (
          !edgeRes.ok &&
          (edgeRes.status === 404 ||
            ['CAPTCHA_REQUIRED', 'CAPTCHA_FAILED', 'CAPTCHA_NOT_CONFIGURED'].includes(edgeData?.hint))
        ) {
          throw new SkipTestError(
            'submit_order is restricted to service_role and checkout Edge Function requires CAPTCHA/deployment; pass SUPABASE_SERVICE_ROLE_KEY to run Test 3.'
          );
        }
        return { status: edgeRes.status, ok: edgeRes.ok, data: edgeData };
      };

      async function request_with_ip(payload, suffix) {
        return req('/rest/v1/rpc/submit_order', {
          method: 'POST',
          token: SERVICE_ROLE_KEY,
          headers: { 'x-kova-client-ip': `198.51.100.${((ts + suffix) % 200) + 1}` },
          body: payload,
        });
      }

      const ord = await submitOrder(orderPayload, 10);
      assert(ord.ok && ord.data?.order_number, `submit_order failed: ${ord.status} ${JSON.stringify(ord.data)}`);
      const orderNo = ord.data.order_number;
      createdOrderNumber = orderNo;

      const pUsed = await req(`/rest/v1/promo_codes?code=eq.${code}&select=current_uses`, {
        token: adminToken,
      });
      assert(
        pUsed.ok && pUsed.data?.[0]?.current_uses === 1,
        `Expected promo current_uses=1 after order, got ${JSON.stringify(pUsed.data)}`
      );

      const upd = await req(`/rest/v1/orders?order_number=eq.${orderNo}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: {
          tracking_carrier: 'DHL Express',
          tracking_number: 'DHL-998877',
        },
      });
      assert(upd.ok, `Tracking update failed: ${upd.status} ${JSON.stringify(upd.data)}`);

      const noteUpd = await req('/rest/v1/order_admin_notes', {
        method: 'POST',
        token: adminToken,
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: {
          order_number: orderNo,
          admin_notes: 'SECRET_INTERNAL_NOTE',
        },
      });
      if (!noteUpd.ok && (noteUpd.status === 404 || noteUpd.data?.code === 'PGRST205')) {
        const legacyNoteUpd = await req(`/rest/v1/orders?order_number=eq.${orderNo}`, {
          method: 'PATCH',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
          body: { admin_notes: 'SECRET_INTERNAL_NOTE' },
        });
        assert(
          legacyNoteUpd.ok,
          `Legacy admin_notes update failed: ${legacyNoteUpd.status} ${JSON.stringify(legacyNoteUpd.data)}`
        );
      } else {
        assert(
          noteUpd.ok,
          `order_admin_notes upsert failed: ${noteUpd.status} ${JSON.stringify(noteUpd.data)}`
        );
        const anonNoteSel = await req(
          `/rest/v1/order_admin_notes?order_number=eq.${encodeURIComponent(orderNo)}&select=*`
        );
        assert(
          !anonNoteSel.ok && [401, 403].includes(anonNoteSel.status),
          `SECURITY FAILURE: anon could query order_admin_notes (${anonNoteSel.status})`
        );
      }

      const lookup = await rpc('lookup_order', { p_order_number: orderNo, p_email: email });
      assert(
        lookup.ok &&
          lookup.data?.tracking_carrier === 'DHL Express' &&
          lookup.data?.tracking_number === 'DHL-998877',
        `Expected tracking_carrier & tracking_number in lookup_order, got ${JSON.stringify(lookup.data)}`
      );
      assert(
        !('admin_notes' in (lookup.data || {})),
        'SECURITY FAILURE: admin_notes was exposed in lookup_order!'
      );

      const cancel = await req(`/rest/v1/orders?order_number=eq.${orderNo}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=representation' },
        body: { status: 'cancelled' },
      });
      assert(
        cancel.ok && cancel.data?.[0]?.status === 'cancelled' && cancel.data?.[0]?.stock_restored === true,
        `Cancel failed: ${cancel.status} ${JSON.stringify(cancel.data)}`
      );

      // Re-patching already-cancelled order must NOT double-restore stock or promo
      await req(`/rest/v1/orders?order_number=eq.${orderNo}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'cancelled' },
      });

      const stockAfter = await req(`/rest/v1/products?id=eq.${pid}&select=stock`, { token: adminToken });
      assert(
        stockAfter.ok && stockAfter.data?.[0]?.stock === 8,
        `Expected product stock restored once to 8, got ${JSON.stringify(stockAfter.data)}`
      );

      const pAfter = await req(`/rest/v1/promo_codes?code=eq.${code}&select=current_uses`, {
        token: adminToken,
      });
      assert(
        pAfter.ok && pAfter.data?.[0]?.current_uses === 0,
        `Expected promo current_uses restored to 0, got ${JSON.stringify(pAfter.data)}`
      );

      // Shipped order cancelled afterward does NOT restore stock
      const shippedOrd = await submitOrder(
        {
          ...orderPayload,
          p_promo_code: null,
          p_items: [{ product_id: pid, qty: 1, variant: 'Sand / Pro' }],
          p_idempotency_key: `verify_v2_ship_${ts}_${Math.random().toString(36).slice(2, 10)}`,
        },
        15
      );
      assert(shippedOrd.ok && shippedOrd.data?.order_number, 'Second order creation failed');
      shippedOrderNumber = shippedOrd.data.order_number;

      const shipPatch = await req(`/rest/v1/orders?order_number=eq.${shippedOrderNumber}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'shipped' },
      });
      assert(shipPatch.ok, `Marking order shipped failed: ${shipPatch.status}`);

      const cancelShipped = await req(`/rest/v1/orders?order_number=eq.${shippedOrderNumber}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=representation' },
        body: { status: 'cancelled' },
      });
      assert(
        cancelShipped.ok && cancelShipped.data?.[0]?.stock_restored === false,
        `Expected shipped cancellation NOT to restore stock, got ${JSON.stringify(cancelShipped.data)}`
      );
      const stockAfterShipCancel = await req(`/rest/v1/products?id=eq.${pid}&select=stock`, { token: adminToken });
      assert(
        stockAfterShipCancel.ok && stockAfterShipCancel.data?.[0]?.stock === 7,
        `Expected stock to stay at 7 after cancelling shipped order, got ${JSON.stringify(stockAfterShipCancel.data)}`
      );
    } finally {
      for (const ordNo of [createdOrderNumber, shippedOrderNumber].filter(Boolean)) {
        await req(`/rest/v1/order_admin_notes?order_number=eq.${encodeURIComponent(ordNo)}`, {
          method: 'DELETE',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
        });
      }
      await req(`/rest/v1/products?id=eq.${pid}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { active: false, stock: 0 },
      });
      await req(`/rest/v1/promo_codes?code=eq.${code}`, {
        method: 'DELETE',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 4. restock_requests: anon INSERT allowed, anon SELECT blocked, unique email
// ---------------------------------------------------------------------------
await runTest(
  '4. restock_requests allows anon INSERT, blocks anon SELECT, enforces unique (product_id, email)',
  async () => {
    const prodList = await req('/rest/v1/products?select=id&active=eq.true&limit=1');
    const targetPid = prodList.ok && prodList.data?.[0]?.id ? prodList.data[0].id : 'kv-hm-02';
    const email = `restock-${Date.now()}@example.com`;

    let createdOrderNumber = null;

    try {
      const ins1 = await req('/rest/v1/restock_requests', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: { product_id: targetPid, email },
      });
      assert(ins1.ok, `Anon restock insert failed: ${ins1.status} ${JSON.stringify(ins1.data)}`);

      const ins2 = await req('/rest/v1/restock_requests', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: { product_id: targetPid, email: email.toUpperCase() },
      });
      assert(
        !ins2.ok && ins2.data?.code === '23505',
        `Expected 23505 duplicate on case-insensitive email, got ${ins2.status} (${JSON.stringify(ins2.data)})`
      );

      const anonSel = await req('/rest/v1/restock_requests?select=*&limit=1');
      assert(
        !anonSel.ok && [401, 403].includes(anonSel.status),
        `Expected 401/403 on anon SELECT restock_requests, got ${anonSel.status}`
      );
    } finally {
      await req(
        `/rest/v1/restock_requests?product_id=eq.${encodeURIComponent(targetPid)}&email=eq.${encodeURIComponent(email)}`,
        {
          method: 'DELETE',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
        }
      );
    }
  }
);

// ---------------------------------------------------------------------------
// 5. get_admin_dashboard_metrics blocks anon and returns 14-day trend to admin
// ---------------------------------------------------------------------------
await runTest('5. get_admin_dashboard_metrics blocks anon and returns 14-day series to admin', async () => {
  const anonRes = await rpc('get_admin_dashboard_metrics');
  assert(
    !anonRes.ok && [401, 403, 404].includes(anonRes.status),
    `Expected anon blocked on get_admin_dashboard_metrics, got ${anonRes.status}`
  );

  const admRes = await rpc('get_admin_dashboard_metrics', {}, adminToken);
  assert(
    admRes.ok &&
      typeof admRes.data?.total_orders === 'number' &&
      Array.isArray(admRes.data?.daily_revenue_14d) &&
      admRes.data.daily_revenue_14d.length === 14,
    `Expected metrics payload with 14-day revenue array, got ${admRes.status} (${JSON.stringify(admRes.data)})`
  );
});

// ---------------------------------------------------------------------------
// 6. cancel_stale_pending_orders blocks anon and runs cleanly for admin
// ---------------------------------------------------------------------------
await runTest('6. cancel_stale_pending_orders blocks anon and runs cleanly for admin', async () => {
  const anonRes = await rpc('cancel_stale_pending_orders', { p_older_than_minutes: 60 });
  assert(
    !anonRes.ok && [401, 403, 404].includes(anonRes.status),
    `Expected anon blocked on cancel_stale_pending_orders, got ${anonRes.status}`
  );

  const admRes = await rpc('cancel_stale_pending_orders', { p_older_than_minutes: 10080 }, adminToken);
  assert(
    admRes.ok &&
      typeof admRes.data?.cancelled_count === 'number' &&
      Array.isArray(admRes.data?.order_numbers),
    `Unexpected cancel_stale_pending_orders response: ${admRes.status} (${JSON.stringify(admRes.data)})`
  );
});

// ---------------------------------------------------------------------------
// 7. increment_variant_stock & variant-scoped restock_requests notified_at
// ---------------------------------------------------------------------------
await runTest(
  '7. increment_variant_stock blocks anon and atomically restocks variant + variant restock_requests notified_at',
  async () => {
    const anonInc = await rpc('increment_variant_stock', {
      p_variant_id: '00000000-0000-0000-0000-000000000000',
      p_delta: 10,
    });
    assert(
      !anonInc.ok && [401, 403, 404].includes(anonInc.status),
      `Expected anon blocked on increment_variant_stock, got ${anonInc.status}`
    );

    const ts = Date.now();
    const email = `var-restock-${ts}@example.com`;
    let prodId = null;
    let varId = null;

    try {
      const created = await rpc(
        'save_product_with_variants',
        {
          p_product: {
            title: `Restock Variant Test ${ts}`,
            slug: `verify-restock-var-${ts}`,
            category: 'Electronics',
            price_usd: 49,
            stock: 0,
            active: true,
          },
          p_variants: [
            { color: 'Obsidian', option: 'Standard', price_usd: 49, stock: 0 },
            { color: 'Sand', option: 'Pro', price_usd: 59, stock: 2 },
          ],
        },
        adminToken
      );
      assert(
        created.ok && created.data?.product?.id && Array.isArray(created.data?.variants),
        `Failed to create multi-variant restock test product: ${created.status} (${JSON.stringify(created.data)})`
      );
      prodId = created.data.product.id;
      const oosVar = created.data.variants.find((v) => v.color === 'Obsidian');
      varId = oosVar?.id || null;
      assert(Boolean(varId), 'Missing target variant id for restock test');

      // Anon subscribes to variant-specific restock alert
      const ins = await req('/rest/v1/restock_requests', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: { product_id: prodId, variant_id: varId, email },
      });
      assert(ins.ok, `Variant restock insert failed: ${ins.status} (${JSON.stringify(ins.data)})`);

      // Admin increments that exact variant by +10 atomically
      const incRes = await rpc('increment_variant_stock', { p_variant_id: varId, p_delta: 10 }, adminToken);
      assert(
        incRes.ok &&
          Number(incRes.data?.stock) === 10 &&
          Number(incRes.data?.product_stock) === 12,
        `Expected variant stock=10 & rolled-up product_stock=12, got ${incRes.status} (${JSON.stringify(incRes.data)})`
      );

      // Admin reads variant_id & sets notified_at
      const qRes = await req(
        `/rest/v1/restock_requests?product_id=eq.${encodeURIComponent(prodId)}&variant_id=eq.${encodeURIComponent(varId)}&select=id,variant_id,notified_at`,
        { token: adminToken }
      );
      assert(
        qRes.ok && qRes.data?.[0]?.variant_id === varId && qRes.data?.[0]?.notified_at === null,
        `Expected unnotified variant restock row, got ${JSON.stringify(qRes.data)}`
      );

      const markRes = await req(`/rest/v1/restock_requests?id=eq.${encodeURIComponent(qRes.data[0].id)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=representation' },
        body: { notified_at: new Date().toISOString() },
      });
      assert(
        markRes.ok && Boolean(markRes.data?.[0]?.notified_at),
        `Expected admin notified_at stamp to succeed, got ${markRes.status}`
      );
    } finally {
      if (prodId) {
        await req(`/rest/v1/restock_requests?product_id=eq.${encodeURIComponent(prodId)}`, {
          method: 'DELETE',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
        });
        await req(`/rest/v1/products?id=eq.${encodeURIComponent(prodId)}`, {
          method: 'PATCH',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
          body: { active: false, stock: 0 },
        });
      }
    }
  }
);

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const passed = results.filter((r) => r.status === 'PASS').length;
const skipped = results.filter((r) => r.status === 'SKIP').length;
const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(`\nSummary: ${passed} passed, ${skipped} skipped, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}