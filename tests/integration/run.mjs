#!/usr/bin/env node
/**
 * Unified KOVA live Supabase integration test runner.
 * Requires SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL, ADMIN_PASSWORD.
 * Pass SUPABASE_SERVICE_ROLE_KEY for full server-side RPC coverage (submit_order, quote_cart 50-item test).
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REQUIRED = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'];
const missing = REQUIRED.filter((k) => !process.env[k] || !process.env[k].trim());
if (missing.length > 0) {
  console.error(`Missing required environment variable(s): ${missing.join(', ')}`);
  console.error(
    'Usage: SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:integration'
  );
  process.exit(1);
}

const suites = [
  'verify-security-rpc.mjs',
  'verify-features-v2.mjs',
];

let failed = false;
for (const file of suites) {
  const scriptPath = path.join(__dirname, file);
  console.log(`\n=== Running tests/integration/${file} ===`);
  const res = spawnSync(process.execPath, [scriptPath], {
    stdio: 'inherit',
    env: process.env,
  });
  if (res.status !== 0) {
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
