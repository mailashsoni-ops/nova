#!/usr/bin/env node
/**
 * KOVA End-to-End Security & RPC Verification Suite (Zero Dependencies)
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_ANON_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/integration/verify-security-rpc.mjs
 *
 * Optional for server-side submit_order verification under Option A (service_role-only RPC):
 *   SUPABASE_SERVICE_ROLE_KEY=...
 *
 * Optional for tests 7b / 8 / 14 when public signup is disabled or requires email confirmation:
 *   CUSTOMER_EMAIL=... CUSTOMER_PASSWORD=...
 *
 * Uses native Node 18+ fetch only (ZERO npm packages).
 */

const REQUIRED_ENV = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];
const missing = REQUIRED_ENV.filter((k) => !process.env[k] || !process.env[k].trim());
if (missing.length > 0) {
  console.error(`Missing required environment variable(s): ${missing.join(', ')}`);
  console.error(
    'Usage: SUPABASE_URL=... SUPABASE_ANON_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node tests/integration/verify-security-rpc.mjs'
  );
  process.exit(1);
}

const SUPABASE_URL = process.env.SUPABASE_URL.trim().replace(/\/+$/, '');
const ANON_KEY = process.env.SUPABASE_ANON_KEY.trim();
const SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const ADMIN_EMAIL = process.env.ADMIN_EMAIL.trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

const results = [];
let adminToken = '';

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

class SkipTestError extends Error {}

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

async function request(path, { method = 'GET', token = ANON_KEY, body = undefined, headers = {} } = {}) {
  const isOpaqueKey = typeof token === 'string' && token.startsWith('sb_');
  const reqHeaders = {
    apikey: isOpaqueKey ? token : ANON_KEY,
    'Content-Type': 'application/json',
    ...headers,
  };
  if (!isOpaqueKey && token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: res.status, ok: res.ok, data: json };
}

async function rpc(fnName, params = {}, token = ANON_KEY) {
  return request(`/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    token,
    body: params,
  });
}

async function signInAdmin() {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });

  const data = await res.json().catch(() => ({}));
  assert(
    res.ok && data?.access_token,
    `Admin sign-in failed (${res.status}): ${data?.error_description || data?.msg || 'check ADMIN_EMAIL/ADMIN_PASSWORD'}`
  );
  adminToken = data.access_token;

  const isAdminRes = await rpc('is_admin', {}, adminToken);
  assert(
    isAdminRes.ok && isAdminRes.data === true,
    `Signed-in user is NOT in public.admin_users (is_admin=${JSON.stringify(isAdminRes.data)}). Run the INSERT INTO public.admin_users SQL from SETUP.md.`
  );
}

// ---------------------------------------------------------------------------
// 1. Anon CANNOT SELECT from orders, promo_codes, subscribers, or admin_users
// ---------------------------------------------------------------------------
await runTest('1. Anon cannot SELECT orders, promo_codes, subscribers, or admin_users', async () => {
  const restrictedTables = ['orders', 'promo_codes', 'subscribers', 'admin_users'];
  for (const table of restrictedTables) {
    const res = await request(`/rest/v1/${table}?select=*&limit=5`);
    assert(
      !res.ok && (res.status === 401 || res.status === 403),
      `Expected 401/403 selecting ${table} as anon, got ${res.status} (${JSON.stringify(res.data)})`
    );
  }

  // Positive control: anon CAN read active products and site_config
  const prodRes = await request('/rest/v1/products?select=id&limit=1');
  assert(prodRes.ok, `Expected anon SELECT on products to succeed, got ${prodRes.status}`);
  const cfgRes = await request('/rest/v1/site_config?select=id&id=eq.1');
  assert(cfgRes.ok && Array.isArray(cfgRes.data) && cfgRes.data.length === 1, 'Expected anon SELECT on site_config id=1 to succeed');
});

// ---------------------------------------------------------------------------
// 2. Anon CANNOT INSERT into admin_users, products, or orders directly
// ---------------------------------------------------------------------------
await runTest('2. Anon cannot INSERT directly into admin_users, products, or orders', async () => {
  const ts = Date.now();
  const attempts = [
    {
      table: 'admin_users',
      body: { user_id: '00000000-0000-0000-0000-000000000000' },
    },
    {
      table: 'products',
      body: {
        id: `kv-anon-${ts}`,
        slug: `anon-hack-${ts}`,
        title: 'Unauthorized Product',
        category: 'Electronics',
        price_usd: 1.0,
        stock: 1,
      },
    },
    {
      table: 'orders',
      body: {
        order_number: 'KOVA-20261214-9999',
        customer_name: 'Anon Attacker',
        customer_email: 'attacker@example.com',
        shipping_address: { address: '123 St', city: 'NYC', postal: '10001', country: 'US' },
        items_json: [{ product_id: 'kv-el-01', title: 'Test', qty: 1, unit_price_usd: 0.01, line_total_usd: 0.01 }],
        payment_method: 'stripe',
        subtotal_usd: 0.01,
        total_usd: 0.01,
        display_currency: 'USD',
        exchange_rate_snapshot: 1,
        display_total: 0.01,
      },
    },
  ];

  for (const attempt of attempts) {
    const res = await request(`/rest/v1/${attempt.table}`, {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: attempt.body,
    });
    assert(
      !res.ok && (res.status === 401 || res.status === 403),
      `Expected 401/403 inserting into ${attempt.table} as anon, got ${res.status} (${JSON.stringify(res.data)})`
    );
  }
});

// Authenticate admin for remaining setup/teardown and admin-only assertions
try {
  await signInAdmin();
} catch (err) {
  console.error(`FAIL  Admin setup authentication\n      -> ${err.message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 3. validate_promo_code rejects inactive/expired codes and accepts valid ones
// ---------------------------------------------------------------------------
await runTest('3. validate_promo_code rejects inactive/expired codes and accepts valid ones', async () => {
  const ts = Date.now();
  const inactiveCode = `V_INACT_${ts}`;
  const expiredCode = `V_EXP_${ts}`;
  const validCode = `V_OK_${ts}`;

  try {
    // Seed temporary test promo codes as Admin
    const createPromos = await request('/rest/v1/promo_codes', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: [
        {
          code: inactiveCode,
          discount_percent: 25,
          min_order_usd: 0,
          active: false,
          expires_at: '2099-01-01T00:00:00Z',
        },
        {
          code: expiredCode,
          discount_percent: 25,
          min_order_usd: 0,
          active: true,
          expires_at: '2020-01-01T00:00:00Z',
        },
        {
          code: validCode,
          discount_percent: 15,
          min_order_usd: 50,
          active: true,
          expires_at: '2099-01-01T00:00:00Z',
        },
      ],
    });
    assert(createPromos.ok, `Admin failed to seed test promos: ${createPromos.status} ${JSON.stringify(createPromos.data)}`);

    const resInactive = await rpc('validate_promo_code', { p_code: inactiveCode, p_subtotal_usd: 100 });
    assert(resInactive.ok && resInactive.data?.valid === false && resInactive.data?.reason === 'PROMO_INVALID', `Expected PROMO_INVALID, got ${JSON.stringify(resInactive.data)}`);

    const resExpired = await rpc('validate_promo_code', { p_code: expiredCode, p_subtotal_usd: 100 });
    assert(resExpired.ok && resExpired.data?.valid === false && resExpired.data?.reason === 'PROMO_EXPIRED', `Expected PROMO_EXPIRED, got ${JSON.stringify(resExpired.data)}`);

    const resTooLow = await rpc('validate_promo_code', { p_code: validCode, p_subtotal_usd: 20 });
    assert(resTooLow.ok && resTooLow.data?.valid === false && resTooLow.data?.reason === 'PROMO_MIN_ORDER', `Expected PROMO_MIN_ORDER, got ${JSON.stringify(resTooLow.data)}`);

    const resValid = await rpc('validate_promo_code', { p_code: validCode.toLowerCase(), p_subtotal_usd: 100 });
    assert(
      resValid.ok &&
        resValid.data?.valid === true &&
        resValid.data?.code === validCode &&
        Number(resValid.data?.discount_percent) === 15 &&
        Number(resValid.data?.discount_usd) === 15,
      `Expected valid promo response, got ${JSON.stringify(resValid.data)}`
    );
  } finally {
    await request(`/rest/v1/promo_codes?code=in.(${inactiveCode},${expiredCode},${validCode})`, {
      method: 'DELETE',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
    });
  }
});

async function submitOrderForVerification(
  payload,
  { callerToken = '', callerUserId = '', clientIp = '' } = {}
) {
  const withIdem = {
    ...payload,
    p_idempotency_key: payload.p_idempotency_key || `verify_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
  };

  if (SERVICE_ROLE_KEY) {
    const extraHeaders = {};
    if (callerUserId) extraHeaders['x-kova-user-id'] = callerUserId;
    if (clientIp) extraHeaders['x-kova-client-ip'] = clientIp;
    return request('/rest/v1/rpc/submit_order', {
      method: 'POST',
      token: SERVICE_ROLE_KEY,
      headers: extraHeaders,
      body: withIdem,
    });
  }

  const edgeHeaders = {
    apikey: ANON_KEY,
    'Content-Type': 'application/json',
  };
  if (callerToken && !String(callerToken).startsWith('sb_')) {
    edgeHeaders.Authorization = `Bearer ${callerToken}`;
  }

  const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/checkout`, {
    method: 'POST',
    headers: edgeHeaders,
    body: JSON.stringify(withIdem),
  });
  const text = await edgeRes.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  const normalized = json && typeof json === 'object'
    ? { ...json, message: json.error || json.message || '' }
    : json;

  if (
    !edgeRes.ok &&
    (edgeRes.status === 404 ||
      ['CAPTCHA_REQUIRED', 'CAPTCHA_FAILED', 'CAPTCHA_NOT_CONFIGURED'].includes(normalized?.hint))
  ) {
    throw new SkipTestError(
      'Direct submit_order RPC is restricted to service_role and checkout Edge Function requires CAPTCHA/deployment; set SUPABASE_SERVICE_ROLE_KEY to run order-creation assertions.'
    );
  }
  return { status: edgeRes.status, ok: edgeRes.ok, data: normalized };
}

// ---------------------------------------------------------------------------
// 4 & 5. submit_order security gate, atomic stock/pricing, lookup_order & immutability
// ---------------------------------------------------------------------------
await runTest('4a. Direct browser RPC calls to submit_order are blocked (anon & authenticated); lookup_order works for anon guests', async () => {
  const anonRpc = await rpc('submit_order', { p_items: [] });
  assert(
    !anonRpc.ok && (anonRpc.status === 401 || anonRpc.status === 403),
    `Expected 401/403 calling submit_order as anon, got ${anonRpc.status} (${JSON.stringify(anonRpc.data)})`
  );

  const authRpc = await rpc('submit_order', { p_items: [] }, adminToken);
  assert(
    !authRpc.ok && (authRpc.status === 401 || authRpc.status === 403),
    `Expected 401/403 calling submit_order as authenticated, got ${authRpc.status} (${JSON.stringify(authRpc.data)})`
  );

  const guestLookup = await rpc('lookup_order', {
    p_order_number: 'KOVA-00000000-000000',
    p_email: 'guest-probe@example.com',
  });
  assert(
    guestLookup.ok && guestLookup.data === null,
    `Expected anon guest lookup_order to execute cleanly and return null for unknown order, got ${guestLookup.status} (${JSON.stringify(guestLookup.data)})`
  );
});

await runTest('4 & 5. submit_order rejects qty>stock, computes totals, decrements stock; Admin reads/updates status & cannot mutate total/items', async () => {
  const ts = Date.now();
  const testProductId = `kv-verify-${ts}`;
  const testPromoCode = `V_ORD_${ts}`;
  const testEmail = `verify-order-${ts}@example.com`;
  let createdOrderNumber = null;

  try {
    // Fetch live site_config so assertions match current shipping/FX settings
    const cfgRes = await request('/rest/v1/site_config?select=*&id=eq.1');
    assert(cfgRes.ok && cfgRes.data?.[0], 'Could not read site_config');
    const cfg = cfgRes.data[0];
    const freeThreshold = Number(cfg.free_shipping_threshold_usd);
    const flatShipping = Number(cfg.flat_shipping_usd);

    // Seed isolated test product (price 50, sale 40, stock 3) and test promo (15% off)
    const prodInsert = await request('/rest/v1/products', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: {
        id: testProductId,
        slug: `verify-product-${ts}`,
        sku: `KV-VER-${ts}`,
        title: `Verify Product ${ts}`,
        category: 'Electronics',
        price_usd: 50.0,
        sale_price_usd: 40.0,
        on_sale: true,
        stock: 3,
        active: true,
      },
    });
    assert(prodInsert.ok, `Admin failed to seed test product: ${prodInsert.status} ${JSON.stringify(prodInsert.data)}`);

    const promoInsert = await request('/rest/v1/promo_codes', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: {
        code: testPromoCode,
        discount_percent: 15,
        min_order_usd: 0,
        active: true,
      },
    });
    assert(promoInsert.ok, `Admin failed to seed test order promo: ${promoInsert.status}`);

    // 4a: Reject qty > stock
    const basePayload = {
      p_items: [{ product_id: testProductId, qty: 5, variant: 'Black / Standard' }],
      p_customer_name: 'Verification Runner',
      p_customer_email: testEmail,
      p_customer_phone: null,
      p_shipping_address: {
        address: '100 Test Ave',
        city: 'Mumbai',
        postal: '400001',
        country: 'India',
      },
      p_payment_method: 'stripe',
      p_promo_code: testPromoCode,
      p_display_currency: 'USD',
    };

    const overStockRes = await submitOrderForVerification(basePayload);
    assert(
      !overStockRes.ok && String(overStockRes.data?.hint || overStockRes.data?.message || '').includes('OUT_OF_STOCK'),
      `Expected OUT_OF_STOCK rejection for qty>stock, got ${overStockRes.status} ${JSON.stringify(overStockRes.data)}`
    );

    // 4b: Valid order (qty 2 * $40 = $80; 15% promo = $12; net = $68)
    const validRes = await submitOrderForVerification({
      ...basePayload,
      p_items: [{ product_id: testProductId, qty: 2, variant: 'Black / Standard' }],
    });
    assert(validRes.ok && validRes.data?.order_number, `submit_order failed: ${validRes.status} ${JSON.stringify(validRes.data)}`);

    createdOrderNumber = validRes.data.order_number;
    const expectedSubtotal = 80;
    const expectedDiscount = 12;
    const afterDiscount = 68;
    const expectedShipping = afterDiscount >= freeThreshold ? 0 : flatShipping;
    const expectedTotal = Math.round((afterDiscount + expectedShipping) * 100) / 100;

    assert(validRes.data.status === 'pending', `Expected status pending, got ${validRes.data.status}`);
    assert(Number(validRes.data.subtotal_usd) === expectedSubtotal, `Expected subtotal ${expectedSubtotal}, got ${validRes.data.subtotal_usd}`);
    assert(Number(validRes.data.discount_usd) === expectedDiscount, `Expected discount ${expectedDiscount}, got ${validRes.data.discount_usd}`);
    assert(Number(validRes.data.shipping_usd) === expectedShipping, `Expected shipping ${expectedShipping}, got ${validRes.data.shipping_usd}`);
    assert(Number(validRes.data.total_usd) === expectedTotal, `Expected total ${expectedTotal}, got ${validRes.data.total_usd}`);

    // 4c: Verify stock decremented from 3 -> 1
    const afterOrderProd = await request(`/rest/v1/products?select=stock&id=eq.${testProductId}`, { token: adminToken });
    assert(afterOrderProd.ok && afterOrderProd.data?.[0]?.stock === 1, `Expected stock=1 after order, got ${JSON.stringify(afterOrderProd.data)}`);

    // 4d: Verify lookup_order works only with matching email
    const lookupOk = await rpc('lookup_order', { p_order_number: createdOrderNumber, p_email: testEmail });
    assert(lookupOk.ok && lookupOk.data?.order_number === createdOrderNumber, 'Expected lookup_order to return matching order');
    const lookupWrong = await rpc('lookup_order', { p_order_number: createdOrderNumber, p_email: 'wrong@example.com' });
    assert(lookupWrong.ok && lookupWrong.data === null, 'Expected lookup_order to return null on email mismatch');

    // 5a: Admin CAN read order
    const adminReadOrder = await request(`/rest/v1/orders?order_number=eq.${createdOrderNumber}&select=*`, {
      token: adminToken,
    });
    assert(adminReadOrder.ok && adminReadOrder.data?.length === 1, `Admin could not read order: ${adminReadOrder.status}`);

    // 5b: Admin CANNOT mutate orders.total_usd or orders.items_json (trigger rejects with 42501)
    const mutateTotal = await request(`/rest/v1/orders?order_number=eq.${createdOrderNumber}`, {
      method: 'PATCH',
      token: adminToken,
      body: { total_usd: 0.01 },
    });
    assert(!mutateTotal.ok, `Expected trigger to reject total_usd mutation, got ${mutateTotal.status}`);

    const mutateItems = await request(`/rest/v1/orders?order_number=eq.${createdOrderNumber}`, {
      method: 'PATCH',
      token: adminToken,
      body: {
        items_json: [{ product_id: testProductId, title: 'Tampered', qty: 1, unit_price_usd: 1, line_total_usd: 1 }],
      },
    });
    assert(!mutateItems.ok, `Expected trigger to reject items_json mutation, got ${mutateItems.status}`);

    // 5c: Admin CAN update status to cancelled, which restores stock back to 3
    const cancelRes = await request(`/rest/v1/orders?order_number=eq.${createdOrderNumber}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=representation' },
      body: { status: 'cancelled' },
    });
    assert(
      cancelRes.ok && cancelRes.data?.[0]?.status === 'cancelled' && cancelRes.data?.[0]?.stock_restored === true,
      `Expected cancelled + stock_restored=true, got ${cancelRes.status} ${JSON.stringify(cancelRes.data)}`
    );

    const restoredProd = await request(`/rest/v1/products?select=stock&id=eq.${testProductId}`, { token: adminToken });
    assert(restoredProd.ok && restoredProd.data?.[0]?.stock === 3, `Expected stock restored to 3, got ${JSON.stringify(restoredProd.data)}`);

    // 5d: Terminal status guard rejects cancelled -> paid without reopening stock-restored order
    const reopenRes = await request(`/rest/v1/orders?order_number=eq.${createdOrderNumber}`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'paid' },
    });
    assert(!reopenRes.ok, `Expected terminal status trigger to reject cancelled -> paid, got ${reopenRes.status}`);
  } finally {
    // Archive synthetic test product (hard DELETE is service_role-only in schema.sql) & delete test promo
    await request(`/rest/v1/products?id=eq.${testProductId}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { active: false, stock: 0 },
    });
    await request(`/rest/v1/promo_codes?code=eq.${testPromoCode}`, {
      method: 'DELETE',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
    });
  }
});

// ---------------------------------------------------------------------------
// 6. Duplicate subscriber insert returns Postgres 23505
// ---------------------------------------------------------------------------
await runTest('6. Duplicate subscriber insert returns SQLSTATE 23505', async () => {
  const ts = Date.now();
  const mixedEmail = `Verify.Sub+${ts}@Example.COM`;
  const lowerEmail = mixedEmail.toLowerCase();

  try {
    const first = await request('/rest/v1/subscribers', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: { email: mixedEmail },
    });
    assert(first.ok, `Expected first subscriber insert to succeed, got ${first.status} ${JSON.stringify(first.data)}`);

    const dup = await request('/rest/v1/subscribers', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: { email: lowerEmail },
    });
    assert(
      !dup.ok && dup.data?.code === '23505',
      `Expected 23505 on duplicate subscriber insert, got ${dup.status} ${JSON.stringify(dup.data)}`
    );
  } finally {
    await request(`/rest/v1/subscribers?email=eq.${encodeURIComponent(lowerEmail)}`, {
      method: 'DELETE',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
    });
  }
});

// ---------------------------------------------------------------------------
// 7. order_admin_notes isolation & signed-in customer REST privacy
// ---------------------------------------------------------------------------
async function acquireCustomerSession(ts) {
  const envEmail = process.env.CUSTOMER_EMAIL?.trim();
  const envPassword = process.env.CUSTOMER_PASSWORD;

  if (envEmail && envPassword) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: envEmail, password: envPassword }),
    });
    const data = await res.json().catch(() => ({}));
    assert(
      res.ok && data?.access_token,
      `Customer sign-in failed (${res.status}): ${data?.error_description || data?.msg || 'check CUSTOMER_EMAIL/CUSTOMER_PASSWORD'}`
    );
    return {
      token: data.access_token,
      userId: data.user?.id || '',
      email: envEmail,
    };
  }

  const syntheticEmail = `verify-cust-${ts}@example.com`;
  const syntheticPassword = `KovaVerify!${ts}Aa`;
  const signupRes = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: syntheticEmail,
      password: syntheticPassword,
      data: { full_name: 'Verify Customer' },
    }),
  });
  const signupData = await signupRes.json().catch(() => ({}));
  if (signupRes.ok && signupData?.access_token) {
    return {
      token: signupData.access_token,
      userId: signupData.user?.id || '',
      email: syntheticEmail,
    };
  }

  return {
    token: null,
    email: null,
    reason:
      signupData?.error_description ||
      signupData?.msg ||
      `signup returned HTTP ${signupRes.status} without access_token (set CUSTOMER_EMAIL & CUSTOMER_PASSWORD)`,
  };
}

await runTest('7a. orders drops admin_notes column and order_admin_notes blocks anon access', async () => {
  const directColRes = await request('/rest/v1/orders?select=admin_notes&limit=1', {
    token: adminToken,
  });
  assert(
    !directColRes.ok,
    `Expected orders.admin_notes to be removed (migration_v6.sql), got HTTP ${directColRes.status}`
  );

  const anonNotesRes = await request('/rest/v1/order_admin_notes?select=*&limit=1');
  assert(
    !anonNotesRes.ok && (anonNotesRes.status === 401 || anonNotesRes.status === 403),
    `Expected 401/403 selecting order_admin_notes as anon, got ${anonNotesRes.status} (${JSON.stringify(anonNotesRes.data)})`
  );
});

await runTest('7b. Signed-in customer raw REST SELECT of own order does NOT return admin_notes', async () => {
  const ts = Date.now();
  const customer = await acquireCustomerSession(ts);
  if (!customer.token) {
    throw new SkipTestError(
      `Customer auth unavailable: ${customer.reason}. Provide CUSTOMER_EMAIL and CUSTOMER_PASSWORD to run.`
    );
  }

  const custIsAdmin = await rpc('is_admin', {}, customer.token);
  assert(
    custIsAdmin.ok && custIsAdmin.data === false,
    `Expected non-admin customer token, got is_admin=${JSON.stringify(custIsAdmin.data)}`
  );

  const testProductId = `kv-custpriv-${ts}`;
  let custOrderNumber = null;

  try {
    const prodInsert = await request('/rest/v1/products', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: {
        id: testProductId,
        slug: `verify-custpriv-${ts}`,
        sku: `KV-CP-${ts}`,
        title: `Verify Privacy ${ts}`,
        category: 'Electronics',
        price_usd: 25.0,
        stock: 2,
        active: true,
      },
    });
    assert(prodInsert.ok, `Admin failed to seed privacy test product: ${prodInsert.status}`);

    const orderRes = await submitOrderForVerification(
      {
        p_items: [{ product_id: testProductId, qty: 1, variant: 'Default / Standard' }],
        p_customer_name: 'Verify Customer',
        p_customer_email: customer.email,
        p_customer_phone: null,
        p_shipping_address: {
          address: '200 Privacy Way',
          city: 'Austin',
          postal: '78701',
          country: 'United States',
        },
        p_payment_method: 'stripe',
        p_promo_code: null,
        p_display_currency: 'USD',
      },
      { callerToken: customer.token, callerUserId: customer.userId }
    );
    assert(
      orderRes.ok && orderRes.data?.order_number,
      `Customer submit_order failed: ${orderRes.status} ${JSON.stringify(orderRes.data)}`
    );
    custOrderNumber = orderRes.data.order_number;

    const noteInsert = await request('/rest/v1/order_admin_notes', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: {
        order_number: custOrderNumber,
        admin_notes: 'SECRET_STAFF_ONLY_NOTE',
      },
    });
    assert(
      noteInsert.ok,
      `Admin failed to insert order_admin_notes row: ${noteInsert.status} ${JSON.stringify(noteInsert.data)}`
    );

    // Raw REST select on own order as signed-in customer must return the order WITHOUT admin_notes
    const custOrderRes = await request(
      `/rest/v1/orders?order_number=eq.${encodeURIComponent(custOrderNumber)}&select=*`,
      { token: customer.token }
    );
    assert(
      custOrderRes.ok && Array.isArray(custOrderRes.data) && custOrderRes.data.length === 1,
      `Expected signed-in customer to read own order, got ${custOrderRes.status} ${JSON.stringify(custOrderRes.data)}`
    );
    assert(
      !('admin_notes' in custOrderRes.data[0]),
      'SECURITY FAILURE: admin_notes was returned in customer raw REST select on orders!'
    );

    // Customer cannot read or write order_admin_notes directly
    const custNotesRead = await request(
      `/rest/v1/order_admin_notes?order_number=eq.${encodeURIComponent(custOrderNumber)}&select=*`,
      { token: customer.token }
    );
    assert(
      (!custNotesRead.ok && (custNotesRead.status === 401 || custNotesRead.status === 403)) ||
        (custNotesRead.ok && Array.isArray(custNotesRead.data) && custNotesRead.data.length === 0),
      `SECURITY FAILURE: customer could read order_admin_notes (${custNotesRead.status} ${JSON.stringify(custNotesRead.data)})`
    );

    const custNotesWrite = await request('/rest/v1/order_admin_notes', {
      method: 'POST',
      token: customer.token,
      headers: { Prefer: 'return=minimal' },
      body: { order_number: custOrderNumber, admin_notes: 'TAMPERED' },
    });
    assert(
      !custNotesWrite.ok && (custNotesWrite.status === 401 || custNotesWrite.status === 403),
      `Expected 401/403 writing order_admin_notes as customer, got ${custNotesWrite.status}`
    );
  } finally {
    if (custOrderNumber) {
      await request(`/rest/v1/order_admin_notes?order_number=eq.${encodeURIComponent(custOrderNumber)}`, {
        method: 'DELETE',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
      });
      await request(`/rest/v1/orders?order_number=eq.${encodeURIComponent(custOrderNumber)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'cancelled' },
      });
    }
    await request(`/rest/v1/products?id=eq.${testProductId}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { active: false, stock: 0 },
    });
  }
});

// ---------------------------------------------------------------------------
// 8. Verified-purchase reviews, Verified Purchase view & user edit/delete
// ---------------------------------------------------------------------------
await runTest('8. Verified-purchase reviews reject non-buyers, allow paid buyers, expose verified_purchase, and allow own edit/delete', async () => {
  const ts = Date.now();

  // Anon cannot insert a review
  const anonIns = await request('/rest/v1/reviews', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: {
      product_id: 'kv-el-01',
      rating: 5,
      comment: 'Anon spam review',
    },
  });
  assert(
    !anonIns.ok && (anonIns.status === 401 || anonIns.status === 403),
    `Expected 401/403 on anon review insert, got ${anonIns.status} (${JSON.stringify(anonIns.data)})`
  );

  const customer = await acquireCustomerSession(ts);
  if (!customer.token) {
    throw new SkipTestError(
      `Customer auth unavailable: ${customer.reason}. Provide CUSTOMER_EMAIL and CUSTOMER_PASSWORD to run.`
    );
  }

  let customerUserId = customer.userId;
  if (!customerUserId) {
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${customer.token}` },
    });
    const userData = await userRes.json().catch(() => ({}));
    customerUserId = userData?.id || '';
  }
  assert(Boolean(customerUserId), 'Could not resolve customer user id for review test');

  const testProductId = `kv-rev-${ts}`;
  let revOrderNumber = null;
  let createdReviewId = null;

  try {
    const prodInsert = await request('/rest/v1/products', {
      method: 'POST',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: {
        id: testProductId,
        slug: `verify-review-${ts}`,
        sku: `KV-REV-${ts}`,
        title: `Verify Review ${ts}`,
        category: 'Electronics',
        price_usd: 30.0,
        stock: 3,
        active: true,
      },
    });
    assert(prodInsert.ok, `Admin failed to seed review test product: ${prodInsert.status}`);

    // Non-buyer insert must be rejected
    const nonBuyerEligible = await rpc('can_review_product', { p_product_id: testProductId }, customer.token);
    assert(
      nonBuyerEligible.ok && nonBuyerEligible.data === false,
      `Expected can_review_product=false for non-buyer, got ${JSON.stringify(nonBuyerEligible.data)}`
    );

    const nonBuyerIns = await request('/rest/v1/reviews', {
      method: 'POST',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: {
        product_id: testProductId,
        user_id: customerUserId,
        rating: 5,
        comment: 'Never bought this product',
      },
    });
    assert(
      !nonBuyerIns.ok && (nonBuyerIns.status === 401 || nonBuyerIns.status === 403 || nonBuyerIns.data?.code === '42501'),
      `SECURITY FAILURE: non-buyer insert should be rejected, got ${nonBuyerIns.status} (${JSON.stringify(nonBuyerIns.data)})`
    );

    // Create a pending order — review must still be rejected before status is paid/processing/shipped/delivered
    const orderRes = await submitOrderForVerification(
      {
        p_items: [{ product_id: testProductId, qty: 1, variant: 'Default / Standard' }],
        p_customer_name: 'Verify Reviewer',
        p_customer_email: customer.email,
        p_customer_phone: null,
        p_shipping_address: {
          address: '300 Review Blvd',
          city: 'Seattle',
          postal: '98101',
          country: 'United States',
        },
        p_payment_method: 'stripe',
        p_promo_code: null,
        p_display_currency: 'USD',
      },
      { callerToken: customer.token, callerUserId: customerUserId }
    );
    assert(
      orderRes.ok && orderRes.data?.order_number,
      `Review test submit_order failed: ${orderRes.status} ${JSON.stringify(orderRes.data)}`
    );
    revOrderNumber = orderRes.data.order_number;

    const pendingIns = await request('/rest/v1/reviews', {
      method: 'POST',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: {
        product_id: testProductId,
        user_id: customerUserId,
        rating: 5,
        comment: 'Pending order review attempt',
      },
    });
    assert(
      !pendingIns.ok && (pendingIns.status === 401 || pendingIns.status === 403 || pendingIns.data?.code === '42501'),
      `Expected pending-order buyer review to be rejected, got ${pendingIns.status} (${JSON.stringify(pendingIns.data)})`
    );

    // Admin marks order paid -> buyer becomes eligible and insert succeeds
    const markPaid = await request(`/rest/v1/orders?order_number=eq.${encodeURIComponent(revOrderNumber)}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { status: 'paid' },
    });
    assert(markPaid.ok, `Admin failed to mark order paid: ${markPaid.status} ${JSON.stringify(markPaid.data)}`);

    const buyerEligible = await rpc('can_review_product', { p_product_id: testProductId }, customer.token);
    assert(
      buyerEligible.ok && buyerEligible.data === true,
      `Expected can_review_product=true for paid buyer, got ${JSON.stringify(buyerEligible.data)}`
    );

    const buyerIns = await request('/rest/v1/reviews', {
      method: 'POST',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: {
        product_id: testProductId,
        user_id: customerUserId,
        reviewer_name: 'SPOOFED_AUTHOR',
        rating: 5,
        comment: 'Verified buyer initial review',
      },
    });
    assert(
      buyerIns.ok && buyerIns.data?.[0]?.id,
      `Expected paid buyer review insert to succeed, got ${buyerIns.status} (${JSON.stringify(buyerIns.data)})`
    );
    createdReviewId = buyerIns.data[0].id;
    assert(
      buyerIns.data[0].reviewer_name !== 'SPOOFED_AUTHOR',
      'Expected trigger to override spoofed reviewer_name on insert'
    );

    // View & RPC report verified_purchase=true
    const viewRes = await request(`/rest/v1/reviews_with_verification?id=eq.${createdReviewId}&select=*`);
    assert(
      viewRes.ok && viewRes.data?.[0]?.verified_purchase === true,
      `Expected verified_purchase=true in reviews_with_verification, got ${viewRes.status} (${JSON.stringify(viewRes.data)})`
    );

    const fnRes = await rpc('review_is_verified_purchase', { p_review_id: createdReviewId });
    assert(
      fnRes.ok && fnRes.data === true,
      `Expected review_is_verified_purchase=true, got ${JSON.stringify(fnRes.data)}`
    );

    // User can UPDATE own review while trigger protects reviewer_name & syncs rating
    const updRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'PATCH',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: {
        rating: 4,
        comment: 'Updated verified review',
        reviewer_name: 'SPOOFED_EDIT_NAME',
      },
    });
    assert(
      updRes.ok &&
        updRes.data?.[0]?.rating === 4 &&
        updRes.data?.[0]?.comment === 'Updated verified review' &&
        updRes.data?.[0]?.reviewer_name !== 'SPOOFED_EDIT_NAME',
      `Expected user review update to succeed with trigger protection, got ${updRes.status} (${JSON.stringify(updRes.data)})`
    );

    const prodStatsAfterEdit = await request(`/rest/v1/products?id=eq.${testProductId}&select=rating_avg,rating_count`, {
      token: adminToken,
    });
    assert(
      prodStatsAfterEdit.ok &&
        Number(prodStatsAfterEdit.data?.[0]?.rating_avg) === 4 &&
        Number(prodStatsAfterEdit.data?.[0]?.rating_count) === 1,
      `Expected rating_avg=4, rating_count=1 after edit, got ${JSON.stringify(prodStatsAfterEdit.data)}`
    );

    // Reject empty/whitespace display_name and >60-char display_name (reviews_display_name_chk)
    const emptyDisplayRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'PATCH',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: { display_name: '   ', anonymous: false },
    });
    assert(
      !emptyDisplayRes.ok && (emptyDisplayRes.status === 400 || emptyDisplayRes.data?.code === '23514'),
      `Expected empty display_name to fail check constraint, got ${emptyDisplayRes.status} (${JSON.stringify(emptyDisplayRes.data)})`
    );

    const longDisplayRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'PATCH',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: { display_name: 'A'.repeat(61), anonymous: false },
    });
    assert(
      !longDisplayRes.ok && (longDisplayRes.status === 400 || longDisplayRes.data?.code === '23514'),
      `Expected >60 char display_name to fail check constraint, got ${longDisplayRes.status} (${JSON.stringify(longDisplayRes.data)})`
    );

    // Valid custom display_name overrides reviewer_name (trimmed)
    const customDisplayRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'PATCH',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: { display_name: '  Desk Tactician  ', anonymous: false },
    });
    assert(
      customDisplayRes.ok &&
        customDisplayRes.data?.[0]?.display_name === 'Desk Tactician' &&
        customDisplayRes.data?.[0]?.reviewer_name === 'Desk Tactician' &&
        customDisplayRes.data?.[0]?.anonymous === false,
      `Expected custom display_name to populate reviewer_name, got ${customDisplayRes.status} (${JSON.stringify(customDisplayRes.data)})`
    );

    // Anonymous review forces reviewer_name='Anonymous' and clears display_name
    const anonRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'PATCH',
      token: customer.token,
      headers: { Prefer: 'return=representation' },
      body: { anonymous: true },
    });
    assert(
      anonRes.ok &&
        anonRes.data?.[0]?.reviewer_name === 'Anonymous' &&
        anonRes.data?.[0]?.anonymous === true &&
        anonRes.data?.[0]?.display_name === null,
      `Expected anonymous=true to resolve reviewer_name=Anonymous, got ${anonRes.status} (${JSON.stringify(anonRes.data)})`
    );

    const anonViewRes = await request(
      `/rest/v1/reviews_with_verification?id=eq.${createdReviewId}&select=reviewer_name,display_name,anonymous,verified_purchase`
    );
    assert(
      anonViewRes.ok &&
        anonViewRes.data?.[0]?.reviewer_name === 'Anonymous' &&
        anonViewRes.data?.[0]?.anonymous === true &&
        anonViewRes.data?.[0]?.verified_purchase === true,
      `Expected reviews_with_verification to expose anonymous fields, got ${anonViewRes.status} (${JSON.stringify(anonViewRes.data)})`
    );

    // User can DELETE own review & rating sync resets to 0
    const delRes = await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
      method: 'DELETE',
      token: customer.token,
      headers: { Prefer: 'return=minimal' },
    });
    assert(delRes.ok, `Expected user review delete to succeed, got ${delRes.status} (${JSON.stringify(delRes.data)})`);
    createdReviewId = null;

    const prodStatsAfterDel = await request(`/rest/v1/products?id=eq.${testProductId}&select=rating_count`, {
      token: adminToken,
    });
    assert(
      prodStatsAfterDel.ok && Number(prodStatsAfterDel.data?.[0]?.rating_count) === 0,
      `Expected rating_count=0 after review delete, got ${JSON.stringify(prodStatsAfterDel.data)}`
    );
  } finally {
    if (createdReviewId) {
      await request(`/rest/v1/reviews?id=eq.${createdReviewId}`, {
        method: 'DELETE',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
      });
    }
    if (revOrderNumber) {
      await request(`/rest/v1/orders?order_number=eq.${encodeURIComponent(revOrderNumber)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'cancelled' },
      });
    }
    await request(`/rest/v1/products?id=eq.${testProductId}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { active: false, stock: 0 },
    });
  }
});

// ---------------------------------------------------------------------------
// 9. Atomic save_product_with_variants transaction rollback (migration_v7.sql)
// ---------------------------------------------------------------------------
await runTest('9. Atomic save_product_with_variants rolls back parent product when variant save fails', async () => {
  const ts = Date.now();
  const dupSku = `KV-ATOMIC-SKU-${ts}`;
  const slugA = `verify-atomic-a-${ts}`;
  const slugB = `verify-atomic-b-${ts}`;
  let prodAId = null;

  try {
    // Anon cannot invoke save_product_with_variants
    const anonCall = await rpc('save_product_with_variants', {
      p_product: { title: 'Anon Fail', slug: `anon-${ts}`, category: 'Electronics', price_usd: 10 },
      p_variants: [{ color: 'Black', option: 'Standard', price_usd: 10, stock: 1 }],
    });
    assert(
      !anonCall.ok && (anonCall.status === 401 || anonCall.status === 403 || anonCall.data?.code === '42501'),
      `Expected anon save_product_with_variants call to fail, got ${anonCall.status} (${JSON.stringify(anonCall.data)})`
    );

    // Create product A + variant cleanly via single atomic RPC
    const createA = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Atomic Base ${ts}`,
          slug: slugA,
          category: 'Electronics',
          price_usd: 45,
          stock: 2,
          active: true,
        },
        p_variants: [
          {
            color: 'Obsidian',
            option: 'Standard',
            price_usd: 45,
            stock: 2,
            sku: dupSku,
          },
        ],
      },
      adminToken
    );
    assert(
      createA.ok && createA.data?.product?.id,
      `Expected atomic create A to succeed, got ${createA.status} (${JSON.stringify(createA.data)})`
    );
    prodAId = createA.data.product.id;

    // Attempt to create product B with duplicate variant SKU -> entire transaction must roll back
    const failCreateB = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Atomic Orphan ${ts}`,
          slug: slugB,
          category: 'Electronics',
          price_usd: 55,
          image_url: `https://example.com/should-rollback-${ts}.webp`,
          stock: 1,
          active: true,
        },
        p_variants: [
          {
            color: 'Silver',
            option: 'Standard',
            price_usd: 55,
            stock: 1,
            sku: dupSku,
          },
        ],
      },
      adminToken
    );
    assert(
      !failCreateB.ok && (failCreateB.status === 409 || failCreateB.data?.code === '23505'),
      `Expected duplicate variant SKU to reject save_product_with_variants, got ${failCreateB.status} (${JSON.stringify(failCreateB.data)})`
    );

    const checkOrphanB = await request(`/rest/v1/products?slug=eq.${encodeURIComponent(slugB)}&select=id`, {
      token: adminToken,
    });
    assert(
      checkOrphanB.ok && Array.isArray(checkOrphanB.data) && checkOrphanB.data.length === 0,
      `ATOMIC FAILURE: Orphaned product B row persisted after variant failure: ${JSON.stringify(checkOrphanB.data)}`
    );

    // Failed variant save during UPDATE must also preserve existing product fields & image_url
    const failUpdA = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          id: prodAId,
          title: `SHOULD_ROLLBACK_${ts}`,
          slug: slugA,
          category: 'Electronics',
          price_usd: 45,
          image_url: `https://example.com/broken-update-${ts}.webp`,
          stock: 2,
          active: true,
        },
        p_variants: [
          {
            color: 'Obsidian',
            option: 'Standard',
            price_usd: -10,
            stock: 2,
          },
        ],
      },
      adminToken
    );
    assert(!failUpdA.ok, `Expected negative variant price update to fail, got ${failUpdA.status}`);

    const checkProdA = await request(`/rest/v1/products?id=eq.${encodeURIComponent(prodAId)}&select=title,image_url`, {
      token: adminToken,
    });
    assert(
      checkProdA.ok &&
        checkProdA.data?.[0]?.title === `Atomic Base ${ts}` &&
        checkProdA.data?.[0]?.image_url === null,
      `ATOMIC FAILURE: Product A partially updated on failed variant save: ${JSON.stringify(checkProdA.data)}`
    );
  } finally {
    if (prodAId) {
      await request(`/rest/v1/product_variants?product_id=eq.${encodeURIComponent(prodAId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { sku: null, stock: 0 },
      });
      await request(`/rest/v1/products?id=eq.${encodeURIComponent(prodAId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { active: false, stock: 0 },
      });
    }
    await request(`/rest/v1/products?slug=eq.${encodeURIComponent(slugB)}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { active: false, stock: 0 },
    });
  }
});

// ---------------------------------------------------------------------------
// 10. HTTPS-only image_url CHECK constraints (products & product_variants)
// ---------------------------------------------------------------------------
await runTest('10. DB CHECK constraints reject http:// and relative image_url on products & variants', async () => {
  const ts = Date.now();
  const slug = `verify-img-https-${ts}`;
  let createdId = null;

  try {
    const createRes = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Verify HTTPS Image ${ts}`,
          slug,
          category: 'Electronics',
          price_usd: 29,
          image_url: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80',
          stock: 1,
          active: true,
        },
        p_variants: [
          {
            color: 'Obsidian',
            option: 'Standard',
            price_usd: 29,
            stock: 1,
          },
        ],
      },
      adminToken
    );
    assert(createRes.ok && createRes.data?.product?.id, `Failed to create HTTPS image test product: ${createRes.status}`);
    createdId = createRes.data.product.id;

    for (const badUrl of [
      'http://example.com/insecure.jpg',
      './images/local.png',
      'images/local.png',
      'https://example.com/has space.jpg',
      'javascript:alert(1)',
    ]) {
      const prodReject = await request(`/rest/v1/products?id=eq.${encodeURIComponent(createdId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { image_url: badUrl },
      });
      assert(
        !prodReject.ok && (prodReject.status === 400 || prodReject.data?.code === '23514'),
        `Expected products_image_url_chk to reject "${badUrl}", got ${prodReject.status} (${JSON.stringify(prodReject.data)})`
      );

      const varReject = await request(`/rest/v1/product_variants?product_id=eq.${encodeURIComponent(createdId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { image_url: badUrl },
      });
      assert(
        !varReject.ok && (varReject.status === 400 || varReject.data?.code === '23514'),
        `Expected product_variants_image_url_chk to reject "${badUrl}", got ${varReject.status} (${JSON.stringify(varReject.data)})`
      );
    }

    const varAccept = await request(`/rest/v1/product_variants?product_id=eq.${encodeURIComponent(createdId)}`, {
      method: 'PATCH',
      token: adminToken,
      headers: { Prefer: 'return=minimal' },
      body: { image_url: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80' },
    });
    assert(varAccept.ok, `Expected valid https:// variant image_url to succeed, got ${varAccept.status}`);
  } finally {
    if (createdId) {
      await request(`/rest/v1/products?id=eq.${encodeURIComponent(createdId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { active: false, stock: 0 },
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 11. submit_order security: non-India COD block, idempotency replay, rate limit
// ---------------------------------------------------------------------------
await runTest('11a. submit_order rejects non-India Cash on Delivery (COD_COUNTRY_RESTRICTED)', async () => {
  const ts = Date.now();
  const res = await submitOrderForVerification(
    {
      p_items: [{ product_id: 'kv-verify-unused', qty: 1 }],
      p_customer_name: 'COD Probe',
      p_customer_email: `cod-probe-${ts}@example.com`,
      p_customer_phone: '+1 555 010 2020',
      p_shipping_address: {
        address: '100 Main St',
        city: 'Austin',
        postal: '78701',
        country: 'United States',
      },
      p_payment_method: 'cod',
      p_promo_code: null,
      p_display_currency: 'INR',
      p_idempotency_key: `verify_cod_${ts}_us_blocked`,
    },
    { clientIp: `198.51.100.${(ts % 200) + 1}` }
  );

  assert(!res.ok, `Expected non-India COD to be rejected, got ${res.status} (${JSON.stringify(res.data)})`);
  assert(
    res.data?.hint === 'COD_COUNTRY_RESTRICTED' || /india/i.test(String(res.data?.message || '')),
    `Expected COD_COUNTRY_RESTRICTED hint, got ${JSON.stringify(res.data)}`
  );
});

await runTest('11b. submit_order honors p_idempotency_key (replay skips stock decrement; mismatch errors)', async () => {
  const ts = Date.now();
  const slug = `verify-idem-${ts}`;
  const idemKey = `verify_idem_${ts}_${Math.random().toString(36).slice(2, 10)}`;
  let productId = null;
  let orderNo = null;

  try {
    const created = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Verify Idempotency ${ts}`,
          slug,
          category: 'Electronics',
          price_usd: 45,
          stock: 10,
          active: true,
        },
        p_variants: [
          { color: 'Obsidian', option: 'Standard', price_usd: 45, stock: 10 },
        ],
      },
      adminToken
    );
    assert(created.ok && created.data?.product?.id, `Failed seeding idempotency product: ${created.status}`);
    productId = created.data.product.id;

    const basePayload = {
      p_items: [{ product_id: productId, qty: 2, variant: 'Obsidian / Standard' }],
      p_customer_name: 'Idem Tester',
      p_customer_email: `idem-${ts}@example.com`,
      p_customer_phone: null,
      p_shipping_address: { address: '1 Studio Way', city: 'Seattle', postal: '98101', country: 'United States' },
      p_payment_method: 'stripe',
      p_promo_code: null,
      p_display_currency: 'USD',
      p_idempotency_key: idemKey,
    };

    const first = await submitOrderForVerification(basePayload, {
      clientIp: `198.51.100.${((ts + 11) % 200) + 1}`,
    });
    assert(first.ok && first.data?.order_number, `First order submit failed: ${first.status} (${JSON.stringify(first.data)})`);
    orderNo = first.data.order_number;

    const replay = await submitOrderForVerification(basePayload, {
      clientIp: `198.51.100.${((ts + 12) % 200) + 1}`,
    });
    assert(
      replay.ok && replay.data?.order_number === orderNo && replay.data?.idempotent_replay === true,
      `Expected idempotent replay for ${orderNo}, got ${replay.status} (${JSON.stringify(replay.data)})`
    );

    const stockRes = await request(`/rest/v1/products?id=eq.${encodeURIComponent(productId)}&select=stock`, {
      token: adminToken,
    });
    assert(
      stockRes.ok && Number(stockRes.data?.[0]?.stock) === 8,
      `Expected stock decremented once to 8 after replay, got ${JSON.stringify(stockRes.data)}`
    );

    const conflict = await submitOrderForVerification(
      { ...basePayload, p_customer_email: `other-${ts}@example.com` },
      { clientIp: `198.51.100.${((ts + 13) % 200) + 1}` }
    );
    assert(
      !conflict.ok && (conflict.data?.hint === 'IDEMPOTENCY_CONFLICT' || /conflict|another checkout/i.test(String(conflict.data?.message || ''))),
      `Expected IDEMPOTENCY_CONFLICT on mismatched payload, got ${conflict.status} (${JSON.stringify(conflict.data)})`
    );
  } finally {
    if (orderNo) {
      await request(`/rest/v1/orders?order_number=eq.${encodeURIComponent(orderNo)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'cancelled' },
      });
    }
    if (productId) {
      await request(`/rest/v1/products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { active: false, stock: 0 },
      });
    }
  }
});

await runTest('11c. submit_order enforces rate limits (8/60s per client IP)', async () => {
  if (!SERVICE_ROLE_KEY) {
    throw new SkipTestError('SUPABASE_SERVICE_ROLE_KEY required to isolate rate-limit probe via x-kova-client-ip.');
  }
  const ts = Date.now();
  const isolatedIp = `198.51.100.${((ts % 190) + 20)}`;

  let ninthRes = null;
  for (let i = 1; i <= 9; i++) {
    const res = await submitOrderForVerification(
      {
        p_items: [],
        p_customer_name: '',
        p_customer_email: `rate-${ts}-${i}@example.com`,
        p_shipping_address: {},
        p_payment_method: 'stripe',
        p_display_currency: 'USD',
        p_idempotency_key: `verify_rl_${ts}_${i}_probe`,
      },
      { clientIp: isolatedIp }
    );
    if (i <= 8) {
      assert(
        res.data?.hint !== 'RATE_LIMIT_EXCEEDED',
        `Request ${i}/8 tripped rate limit early: ${JSON.stringify(res.data)}`
      );
    } else {
      ninthRes = res;
    }
  }

  assert(
    ninthRes &&
      !ninthRes.ok &&
      (ninthRes.status === 429 ||
        ninthRes.data?.hint === 'RATE_LIMIT_EXCEEDED' ||
        /rate limit/i.test(String(ninthRes.data?.message || ''))),
    `Expected 9th request to fail with RATE_LIMIT_EXCEEDED, got ${ninthRes?.status} (${JSON.stringify(ninthRes?.data)})`
  );
});

// ---------------------------------------------------------------------------
// 12. quote_cart warnings / removed items and 100 qty / 50 distinct limits
// ---------------------------------------------------------------------------
await runTest('12. quote_cart returns warnings/removed and enforces 100 qty & 50 distinct product caps', async () => {
  const ts = Date.now();
  const createdIds = [];

  try {
    const baseProd = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Quote Limit Test ${ts}`,
          slug: `verify-quote-${ts}`,
          category: 'Electronics',
          price_usd: 20,
          stock: 150,
          active: true,
        },
        p_variants: [
          { color: 'Obsidian', option: 'Standard', price_usd: 20, stock: 75 },
          { color: 'Chalk', option: 'Standard', price_usd: 20, stock: 75 },
        ],
      },
      adminToken
    );
    assert(
      baseProd.ok && baseProd.data?.product?.id && Array.isArray(baseProd.data?.variants),
      `Failed seeding quote_cart product: ${baseProd.status}`
    );
    const pid = baseProd.data.product.id;
    createdIds.push(pid);
    const [v1, v2] = baseProd.data.variants;

    // 1) Unknown item produces removed[] + warnings[]; >100 across two variants clamps to 100
    const q100 = await rpc('quote_cart', {
      p_items: [
        { product_id: 'kv-nonexistent-999', qty: 1, title: 'Ghost Item' },
        { product_id: pid, variant_id: v1.id, color: v1.color, option: v1.option, qty: 70 },
        { product_id: pid, variant_id: v2.id, color: v2.color, option: v2.option, qty: 45 },
      ],
      p_promo_code: null,
      p_display_currency: 'USD',
    });

    assert(q100.ok && q100.data, `quote_cart failed: ${q100.status} (${JSON.stringify(q100.data)})`);
    assert(
      Array.isArray(q100.data.removed) && q100.data.removed.some((r) => r.reason === 'ITEM_UNAVAILABLE'),
      `Expected missing item in quote_cart.removed, got ${JSON.stringify(q100.data.removed)}`
    );
    assert(
      Array.isArray(q100.data.warnings) && q100.data.warnings.length >= 2,
      `Expected warnings for missing item + 100 cap, got ${JSON.stringify(q100.data.warnings)}`
    );
    const totalQuotedQty = (q100.data.items || []).reduce((s, item) => s + Number(item.qty || 0), 0);
    assert(
      totalQuotedQty === 100,
      `Expected product quantity clamped to 100 across variants, got ${totalQuotedQty}`
    );

    // 2) Exercise 50-distinct-product limit cleanly via service_role bulk seed + hard delete cleanup
    if (SERVICE_ROLE_KEY) {
      const bulkProds = [];
      for (let i = 0; i < 51; i++) {
        const sid = `kv-q50-${ts}-${i}`;
        createdIds.push(sid);
        bulkProds.push({
          id: sid,
          slug: `q50-${ts}-${i}`,
          title: `Q50 ${i}`,
          category: 'Carry',
          price_usd: 10,
          stock: 2,
          active: true,
        });
      }
      const pIns = await request('/rest/v1/products', {
        method: 'POST',
        token: SERVICE_ROLE_KEY,
        headers: { Prefer: 'return=minimal' },
        body: bulkProds,
      });
      assert(pIns.ok, `Bulk products seed failed: ${pIns.status} (${JSON.stringify(pIns.data)})`);

      const vIns = await request('/rest/v1/product_variants', {
        method: 'POST',
        token: SERVICE_ROLE_KEY,
        headers: { Prefer: 'return=minimal' },
        body: bulkProds.map((p) => ({
          product_id: p.id,
          color: 'Black',
          option: 'Standard',
          price_usd: 10,
          stock: 2,
        })),
      });
      assert(vIns.ok, `Bulk variants seed failed: ${vIns.status} (${JSON.stringify(vIns.data)})`);

      const q50 = await rpc('quote_cart', {
        p_items: bulkProds.map((p) => ({
          product_id: p.id,
          color: 'Black',
          option: 'Standard',
          qty: 1,
        })),
        p_promo_code: null,
        p_display_currency: 'USD',
      });
      assert(q50.ok && q50.data, `quote_cart 50-limit check failed: ${q50.status}`);
      assert(
        Array.isArray(q50.data.items) && q50.data.items.length === 50,
        `Expected 50 distinct products accepted, got ${q50.data.items?.length}`
      );
      assert(
        Array.isArray(q50.data.removed) && q50.data.removed.some((r) => r.reason === 'TOO_MANY_ITEMS'),
        `Expected 51st distinct item removed with TOO_MANY_ITEMS, got ${JSON.stringify(q50.data.removed)}`
      );
    }
  } finally {
    if (createdIds.length > 0) {
      const idFilter = createdIds.map((id) => encodeURIComponent(id)).join(',');
      if (SERVICE_ROLE_KEY) {
        await request(`/rest/v1/products?id=in.(${idFilter})`, {
          method: 'DELETE',
          token: SERVICE_ROLE_KEY,
          headers: { Prefer: 'return=minimal' },
        });
      } else {
        await request(`/rest/v1/products?id=in.(${idFilter})`, {
          method: 'PATCH',
          token: adminToken,
          headers: { Prefer: 'return=minimal' },
          body: { active: false, stock: 0 },
        });
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 13. send-receipt fails closed without valid WEBHOOK_SECRET
// ---------------------------------------------------------------------------
await runTest('13. send-receipt Edge Function fails closed without WEBHOOK_SECRET', async () => {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-receipt`, {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      'Content-Type': 'application/json',
      'x-kova-webhook-secret': 'invalid-untrusted-secret',
    },
    body: JSON.stringify({
      table: 'orders',
      type: 'INSERT',
      record: { id: '00000000-0000-0000-0000-000000000000', customer_email: 'probe@example.com' },
    }),
  });
  if (res.status === 404) {
    throw new SkipTestError('send-receipt Edge Function not deployed on this project.');
  }
  assert(
    !res.ok && [401, 403, 500].includes(res.status),
    `Expected fail-closed 401/403/500 from send-receipt, got ${res.status}`
  );
});

// ---------------------------------------------------------------------------
// 14. Guest order claim works once for matching verified customer
// ---------------------------------------------------------------------------
await runTest('14. claim_guest_orders links matching guest order to verified customer once', async () => {
  const ts = Date.now();
  const customer = await acquireCustomerSession(ts);
  if (!customer.token) {
    throw new SkipTestError(
      `Customer auth unavailable: ${customer.reason}. Provide CUSTOMER_EMAIL and CUSTOMER_PASSWORD to run.`
    );
  }

  let productId = null;
  let orderNo = null;
  try {
    const prod = await rpc(
      'save_product_with_variants',
      {
        p_product: {
          title: `Verify Claim Guest ${ts}`,
          slug: `verify-claim-${ts}`,
          category: 'Carry',
          price_usd: 35,
          stock: 3,
          active: true,
        },
        p_variants: [
          { color: 'Obsidian', option: 'Standard', price_usd: 35, stock: 3 },
        ],
      },
      adminToken
    );
    assert(prod.ok && prod.data?.product?.id, `Failed creating claim-test product: ${prod.status}`);
    productId = prod.data.product.id;

    // Create a guest order matching the verified customer email with no user_id attached
    const ord = await submitOrderForVerification(
      {
        p_items: [{ product_id: productId, qty: 1, variant: 'Obsidian / Standard' }],
        p_customer_name: 'Guest Claimant',
        p_customer_email: customer.email,
        p_customer_phone: null,
        p_shipping_address: { address: '42 Harbor Rd', city: 'Chicago', postal: '60601', country: 'United States' },
        p_payment_method: 'stripe',
        p_promo_code: null,
        p_display_currency: 'USD',
      },
      { clientIp: `198.51.100.${((ts + 31) % 200) + 1}` }
    );
    assert(ord.ok && ord.data?.order_number, `Guest order creation failed: ${ord.status} (${JSON.stringify(ord.data)})`);
    orderNo = ord.data.order_number;

    const claim1 = await rpc('claim_guest_orders', {}, customer.token);
    if (!claim1.ok && /verified email/i.test(String(claim1.data?.message || ''))) {
      throw new SkipTestError('Customer email is not confirmed on this auth project; skipping claim_guest_orders.');
    }
    assert(
      claim1.ok && Number(claim1.data?.claimed_count) >= 1,
      `Expected claimed_count >= 1 on first claim, got ${claim1.status} (${JSON.stringify(claim1.data)})`
    );

    const claim2 = await rpc('claim_guest_orders', {}, customer.token);
    assert(
      claim2.ok && Number(claim2.data?.claimed_count) === 0,
      `Expected claimed_count === 0 on second claim, got ${claim2.status} (${JSON.stringify(claim2.data)})`
    );
  } finally {
    if (orderNo) {
      await request(`/rest/v1/orders?order_number=eq.${encodeURIComponent(orderNo)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { status: 'cancelled' },
      });
    }
    if (productId) {
      await request(`/rest/v1/products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'PATCH',
        token: adminToken,
        headers: { Prefer: 'return=minimal' },
        body: { active: false, stock: 0 },
      });
    }
  }
});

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
