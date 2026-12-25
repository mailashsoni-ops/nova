/**
 * KOVA Supabase Client Initialization (Phase B)
 *
 * Zero-build native ES module loader using dynamic CDN ESM import with timeout.
 * Enforces HTTPS in production, isolates admin vs. customer sessions, and falls
 * back cleanly to Demo Mode when offline, unconfigured, or CDN-unreachable.
 */

import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config.js';

const DEFAULT_SUPABASE_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';
const DEFAULT_CDN_LOAD_TIMEOUT_MS = 3500;
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function stripTrailingSlashes(url) {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '');
}

function isAllowedNetworkUrl(value) {
  const clean = stripTrailingSlashes(value);
  if (!clean || clean.startsWith('REPLACE_ME')) return false;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && LOCAL_DEV_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isValidAnonKey(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return Boolean(trimmed) && !trimmed.startsWith('REPLACE_ME');
}

function isAdminRoute() {
  if (typeof window === 'undefined' || !window.location?.pathname) return false;
  return /(?:^|\/)admin(?:\.html)?$/i.test(window.location.pathname);
}

function resolveSdkCdnUrl() {
  const envUrl =
    typeof globalThis !== 'undefined' &&
    typeof globalThis.__KOVA_ENV__?.SUPABASE_SDK_URL === 'string'
      ? globalThis.__KOVA_ENV__.SUPABASE_SDK_URL.trim()
      : '';

  if (envUrl) {
    if (isAllowedNetworkUrl(envUrl) || envUrl.startsWith('./') || envUrl.startsWith('/')) {
      return envUrl;
    }
    console.warn('[KOVA] Ignored invalid SUPABASE_SDK_URL override; using default CDN.');
  }
  return DEFAULT_SUPABASE_CDN_URL;
}

function resolveTimeoutMs() {
  const raw =
    typeof globalThis !== 'undefined'
      ? Number(globalThis.__KOVA_ENV__?.SUPABASE_CDN_TIMEOUT_MS)
      : NaN;
  if (Number.isFinite(raw) && raw >= 500 && raw <= 15000) return raw;
  return DEFAULT_CDN_LOAD_TIMEOUT_MS;
}

async function importWithTimeout(moduleUrl, timeoutMs) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Browser is offline; skipping Supabase SDK CDN import');
  }

  let timerId = null;
  try {
    return await Promise.race([
      import(moduleUrl),
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error(`Timed out loading Supabase SDK after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

export const NORMALIZED_SUPABASE_URL = stripTrailingSlashes(SUPABASE_URL);
export const NORMALIZED_SUPABASE_ANON_KEY = String(SUPABASE_ANON_KEY || '').trim();

const hasCredentials =
  isAllowedNetworkUrl(NORMALIZED_SUPABASE_URL) &&
  isValidAnonKey(NORMALIZED_SUPABASE_ANON_KEY);

let createClientFn = null;
let sdkUnavailable = false;

if (hasCredentials) {
  try {
    const sdk = await importWithTimeout(resolveSdkCdnUrl(), resolveTimeoutMs());
    if (typeof sdk?.createClient === 'function') {
      createClientFn = sdk.createClient;
    } else {
      sdkUnavailable = true;
      console.warn('[KOVA] Loaded Supabase SDK without createClient export - entering Demo Mode');
    }
  } catch (err) {
    sdkUnavailable = true;
    console.warn('[KOVA] Supabase CDN unreachable - falling back to Demo Mode:', err);
  }
}

export const isSupabaseSdkUnavailable = sdkUnavailable;
export const isSupabaseConfigured = hasCredentials && Boolean(createClientFn);

/**
 * Creates a Supabase client instance when configured and SDK loaded.
 * Storefront & Customer Account persist under `kova_customer_auth`;
 * Admin panel keeps an isolated session under `kova_admin_auth`.
 * @param {{
 *   persistSession?: boolean,
 *   storageKey?: string,
 *   autoRefreshToken?: boolean,
 *   detectSessionInUrl?: boolean
 * }} [options]
 */
export function createSupabaseClient({
  persistSession = false,
  storageKey = 'kova_admin_auth',
  autoRefreshToken = persistSession,
  detectSessionInUrl = persistSession,
} = {}) {
  if (!isSupabaseConfigured || typeof createClientFn !== 'function') return null;

  const authConfig = persistSession
    ? {
        persistSession: true,
        autoRefreshToken: Boolean(autoRefreshToken),
        detectSessionInUrl: Boolean(detectSessionInUrl),
        storageKey,
      }
    : {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      };

  try {
    return createClientFn(NORMALIZED_SUPABASE_URL, NORMALIZED_SUPABASE_ANON_KEY, {
      auth: authConfig,
    });
  } catch (err) {
    console.error('[KOVA] Failed to initialize Supabase client:', err);
    return null;
  }
}

// On admin.html, keep the default export non-persisting so it never intercepts
// admin password-recovery URL tokens intended for `kova_admin_auth`.
const onAdminPage = isAdminRoute();

export const supabase = isSupabaseConfigured
  ? createSupabaseClient({
      persistSession: !onAdminPage,
      autoRefreshToken: !onAdminPage,
      detectSessionInUrl: !onAdminPage,
      storageKey: 'kova_customer_auth',
    })
  : (console.warn(
      sdkUnavailable
        ? '[KOVA] Supabase SDK CDN failed - Demo Mode active'
        : '[KOVA] Supabase not configured - Demo Mode active'
    ),
    null);
