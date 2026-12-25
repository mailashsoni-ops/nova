/**
 * Lightweight browser mock of @supabase/supabase-js for local Playwright tests.
 * Routes PostgREST, RPC, Edge Functions, and Auth calls to the test harness HTTP server.
 */

class QueryBuilder {
  constructor(baseUrl, table, defaultHeaders) {
    this.baseUrl = baseUrl;
    this.table = table;
    this.defaultHeaders = defaultHeaders;
    this.params = new URLSearchParams();
  }

  select(columns = '*') {
    this.params.set('select', columns);
    return this;
  }

  eq(column, value) {
    this.params.append(column, `eq.${value}`);
    return this;
  }

  neq(column, value) {
    this.params.append(column, `neq.${value}`);
    return this;
  }

  in(column, values) {
    const joined = Array.isArray(values) ? values.join(',') : '';
    this.params.append(column, `in.(${joined})`);
    return this;
  }

  order(column, { ascending = true } = {}) {
    this.params.set('order', `${column}.${ascending ? 'asc' : 'desc'}`);
    return this;
  }

  limit(n) {
    this.params.set('limit', String(n));
    return this;
  }

  single() {
    this._single = true;
    return this;
  }

  maybeSingle() {
    this._maybeSingle = true;
    return this;
  }

  async _execute() {
    const qs = this.params.toString();
    const url = `${this.baseUrl}/rest/v1/${encodeURIComponent(this.table)}${qs ? `?${qs}` : ''}`;
    const res = await fetch(url, { headers: this.defaultHeaders });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      return { data: null, error: payload || { message: `HTTP ${res.status}` } };
    }
    if (this._single || this._maybeSingle) {
      const row = Array.isArray(payload) ? payload[0] ?? null : payload;
      return { data: row, error: null };
    }
    return { data: payload, error: null };
  }

  then(resolve, reject) {
    return this._execute().then(resolve, reject);
  }
}

export function createClient(supabaseUrl, supabaseKey) {
  const baseUrl = String(supabaseUrl || '').replace(/\/+$/, '');
  const defaultHeaders = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json',
  };

  return {
    from(table) {
      return new QueryBuilder(baseUrl, table, defaultHeaders);
    },

    async rpc(fnName, args = {}) {
      const res = await fetch(`${baseUrl}/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
        method: 'POST',
        headers: defaultHeaders,
        body: JSON.stringify(args),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        return { data: null, error: payload || { message: `RPC ${fnName} HTTP ${res.status}` } };
      }
      return { data: payload, error: null };
    },

    functions: {
      async invoke(fnName, { body = {} } = {}) {
        const res = await fetch(`${baseUrl}/functions/v1/${encodeURIComponent(fnName)}`, {
          method: 'POST',
          headers: defaultHeaders,
          body: JSON.stringify(body),
        });
        const cloned = res.clone();
        const payload = await res.json().catch(() => null);
        if (!res.ok) {
          const err = new Error(payload?.error || `Edge Function ${fnName} failed (${res.status})`);
          err.context = cloned;
          return { data: null, error: err };
        }
        return { data: payload, error: null };
      },
    },

    auth: {
      async getSession() {
        return { data: { session: null }, error: null };
      },
      async getUser() {
        return { data: { user: null }, error: null };
      },
      onAuthStateChange(callback) {
        if (typeof callback === 'function') {
          setTimeout(() => callback('INITIAL_SESSION', null), 0);
        }
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async resetPasswordForEmail(email, options = {}) {
        const res = await fetch(`${baseUrl}/auth/v1/recover`, {
          method: 'POST',
          headers: defaultHeaders,
          body: JSON.stringify({ email, options }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { data: null, error: { message: payload?.error || 'Recovery failed' } };
        }
        return { data: payload, error: null };
      },
      async signInWithPassword() {
        return { data: null, error: { message: 'Mock sign-in not enabled in fixture' } };
      },
      async signUp() {
        return { data: null, error: { message: 'Mock sign-up not enabled in fixture' } };
      },
      async signOut() {
        return { error: null };
      },
      async updateUser() {
        return { data: null, error: { message: 'Not authenticated' } };
      },
    },

    channel() {
      return {
        on() {
          return this;
        },
        subscribe() {
          return this;
        },
      };
    },
    removeChannel() {},
  };
}
