// ==============================================================================
// sadiApiClient.js — Cliente HTTP nativo del Núcleo SADI (PostgreSQL 17 en VPS)
// Reemplaza por completo a cliente heredado (cero credenciales de BD SADI).
// ==============================================================================

const DEFAULT_SADI_API_URL = 'https://openvox.apropiatic.com.co/sadi-api';
const SESSION_STORAGE_KEY = 'sadi_core_session_v1';

export function getSadiApiUrl() {
  const raw = String(import.meta.env?.VITE_SADI_API_URL || DEFAULT_SADI_API_URL).trim();
  return (raw || DEFAULT_SADI_API_URL).replace(/\/$/, '');
}

function readStoredSession() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.access_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredSession(session) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage quota errors
  }
}

function parseRecoveryHashSession() {
  try {
    if (typeof window === 'undefined' || !window.location?.hash) return null;
    const hash = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(hash);
    const accessToken = params.get('access_token');
    const type = params.get('type');
    if (accessToken && type === 'recovery') {
      return {
        access_token: accessToken,
        refresh_token: params.get('refresh_token') || '',
        token_type: 'bearer',
        isRecovery: true,
        user: null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const upstream = options?.signal;
  if (upstream) {
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener('abort', () => controller.abort(), { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getAuthHeaders(extra = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  const session = readStoredSession();
  if (session?.access_token && !headers.Authorization) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

class SadiTableQueryBuilder {
  constructor(apiBase, table) {
    this._apiBase = apiBase;
    this._spec = {
      table,
      action: 'select',
      filters: [],
      orders: [],
    };
    this._promise = null;
  }

  select(columns = '*', opts = {}) {
    if (this._spec.action === 'select') {
      this._spec.columns = columns;
      if (opts?.count) this._spec.count = opts.count;
      if (opts?.head) this._spec.head = opts.head;
    } else {
      this._spec.returning = true;
      this._spec.columns = columns;
    }
    return this;
  }

  insert(values) {
    this._spec.action = 'insert';
    this._spec.values = values;
    return this;
  }

  update(values) {
    this._spec.action = 'update';
    this._spec.values = values;
    return this;
  }

  upsert(values, opts = {}) {
    this._spec.action = 'upsert';
    this._spec.values = values;
    this._spec.onConflict = opts?.onConflict || null;
    this._spec.ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
    return this;
  }

  delete() {
    this._spec.action = 'delete';
    return this;
  }

  _push(filter) {
    this._spec.filters.push(filter);
    return this;
  }

  eq(column, value) { return this._push({ op: 'eq', column, value }); }
  neq(column, value) { return this._push({ op: 'neq', column, value }); }
  gt(column, value) { return this._push({ op: 'gt', column, value }); }
  gte(column, value) { return this._push({ op: 'gte', column, value }); }
  lt(column, value) { return this._push({ op: 'lt', column, value }); }
  lte(column, value) { return this._push({ op: 'lte', column, value }); }
  like(column, value) { return this._push({ op: 'like', column, value }); }
  ilike(column, value) { return this._push({ op: 'ilike', column, value }); }
  is(column, value) { return this._push({ op: 'is', column, value }); }
  in(column, values) { return this._push({ op: 'in', column, value: values }); }
  contains(column, value) { return this._push({ op: 'contains', column, value }); }
  not(column, negOp, value) { return this._push({ op: 'not', column, negOp, value }); }
  or(raw) { return this._push({ op: 'or', raw }); }

  match(queryObj = {}) {
    for (const [k, v] of Object.entries(queryObj || {})) {
      this.eq(k, v);
    }
    return this;
  }

  filter(column, op, value) {
    const norm = String(op || 'eq').toLowerCase();
    if (norm.startsWith('not.')) {
      return this.not(column, norm.slice(4), value);
    }
    return this._push({ op: norm, column, value });
  }

  order(column, opts = {}) {
    this._spec.orders.push({
      column,
      ascending: opts?.ascending !== false,
      nullsFirst: opts?.nullsFirst,
    });
    return this;
  }

  limit(n) {
    this._spec.limit = n;
    return this;
  }

  range(from, to) {
    this._spec.rangeFrom = from;
    this._spec.rangeTo = to;
    return this;
  }

  single() {
    this._spec.single = true;
    return this;
  }

  maybeSingle() {
    this._spec.maybeSingle = true;
    return this;
  }

  _exec() {
    if (!this._promise) {
      this._promise = (async () => {
        try {
          const url = `${this._apiBase}/rest/${encodeURIComponent(this._spec.table)}`;
          const res = await fetchWithTimeout(
            url,
            {
              method: 'POST',
              headers: getAuthHeaders(),
              body: JSON.stringify(this._spec),
            },
            25000
          );
          const payload = await res.json().catch(() => null);
          if (!payload) {
            return {
              data: null,
              error: { message: `Respuesta inválida del Núcleo SADI (HTTP ${res.status})`, status: res.status },
              count: null,
            };
          }
          return payload;
        } catch (err) {
          return {
            data: null,
            error: { message: err?.message || 'Error de conexión con el Núcleo SADI', status: 0 },
            count: null,
          };
        }
      })();
    }
    return this._promise;
  }

  then(onFulfilled, onRejected) {
    return this._exec().then(onFulfilled, onRejected);
  }

  catch(onRejected) {
    return this._exec().catch(onRejected);
  }

  finally(onFinally) {
    return this._exec().finally(onFinally);
  }
}

export function createSadiApiClient(apiUrl = getSadiApiUrl()) {
  const apiBase = String(apiUrl || DEFAULT_SADI_API_URL).replace(/\/$/, '');
  const authListeners = new Set();

  const notifyAuth = (event, session) => {
    for (const cb of authListeners) {
      try {
        cb(event, session);
      } catch {
        // ignore listener errors
      }
    }
  };

  // Detect recovery token in URL hash on load
  const initialRecovery = parseRecoveryHashSession();
  if (initialRecovery) {
    writeStoredSession(initialRecovery);
  }

  const auth = {
    async signInWithPassword({ email, password }) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const payload = await res.json().catch(() => ({ data: { user: null, session: null }, error: { message: `HTTP ${res.status}` } }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('SIGNED_IN', payload.data.session);
        }
        return payload;
      } catch (err) {
        return { data: { user: null, session: null }, error: { message: err?.message || 'Error conectando con Núcleo SADI' } };
      }
    },

    async signInDoctor({ email, password }) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/doctor-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const payload = await res.json().catch(() => ({
          data: { user: null, session: null, staff: null },
          error: { message: `HTTP ${res.status}` },
        }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('SIGNED_IN', payload.data.session);
        }
        return payload;
      } catch (err) {
        return {
          data: { user: null, session: null, staff: null },
          error: { message: err?.message || 'Error conectando con Núcleo SADI' },
        };
      }
    },

    async signInPatient({ identifier, password }) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/patient-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier, password }),
        });
        const payload = await res.json().catch(() => ({
          data: { user: null, session: null, patient: null },
          error: { message: `HTTP ${res.status}` },
        }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('SIGNED_IN', payload.data.session);
        }
        return payload;
      } catch (err) {
        return {
          data: { user: null, session: null, patient: null },
          error: { message: err?.message || 'Error conectando con Núcleo SADI' },
        };
      }
    },

    async signUp({ email, password, options }) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, options }),
        });
        const payload = await res.json().catch(() => ({ data: { user: null, session: null }, error: { message: `HTTP ${res.status}` } }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('SIGNED_IN', payload.data.session);
        }
        return payload;
      } catch (err) {
        return { data: { user: null, session: null }, error: { message: err?.message || 'Error registrando usuario' } };
      }
    },

    async registerHospital(hospitalPayload) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/register-hospital`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(hospitalPayload || {}),
        });
        const payload = await res.json().catch(() => ({
          data: { user: null, session: null, hospital: null },
          error: { message: `HTTP ${res.status}` },
        }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('SIGNED_IN', payload.data.session);
        }
        return payload;
      } catch (err) {
        return {
          data: { user: null, session: null, hospital: null },
          error: { message: err?.message || 'Error registrando hospital en Núcleo SADI' },
        };
      }
    },

    async getSession() {
      const recovery = parseRecoveryHashSession();
      if (recovery) {
        writeStoredSession(recovery);
        return { data: { session: recovery }, error: null };
      }
      const session = readStoredSession();
      return { data: { session }, error: null };
    },

    async getUser() {
      const session = readStoredSession();
      if (!session?.access_token) {
        return { data: { user: null }, error: null };
      }
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/user`, {
          method: 'GET',
          headers: getAuthHeaders(),
        });
        const payload = await res.json().catch(() => ({ data: { user: null }, error: { message: `HTTP ${res.status}` } }));
        if (payload?.data?.user) {
          writeStoredSession({ ...session, user: payload.data.user });
        }
        return payload;
      } catch (err) {
        return { data: { user: session.user || null }, error: { message: err?.message || 'Error validando usuario' } };
      }
    },

    async refreshSession() {
      const session = readStoredSession();
      if (!session?.refresh_token) {
        return { data: { session: null, user: null }, error: { message: 'No refresh token' } };
      }
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: session.refresh_token }),
        });
        const payload = await res.json().catch(() => ({ data: { session: null, user: null }, error: { message: `HTTP ${res.status}` } }));
        if (!payload.error && payload.data?.session) {
          writeStoredSession(payload.data.session);
          notifyAuth('TOKEN_REFRESHED', payload.data.session);
        }
        return payload;
      } catch (err) {
        return { data: { session: null, user: null }, error: { message: err?.message || 'Error renovando sesión' } };
      }
    },

    async updateUser({ password, data }) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/update-user`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({ password, data }),
        });
        const payload = await res.json().catch(() => ({ data: { user: null }, error: { message: `HTTP ${res.status}` } }));
        if (!payload.error && payload.data?.user) {
          const cur = readStoredSession();
          if (cur) {
            const updated = { ...cur, user: payload.data.user };
            writeStoredSession(updated);
            notifyAuth('USER_UPDATED', updated);
          }
        }
        return payload;
      } catch (err) {
        return { data: { user: null }, error: { message: err?.message || 'Error actualizando usuario' } };
      }
    },

    async resetPasswordForEmail(email, opts = {}) {
      try {
        const res = await fetchWithTimeout(`${apiBase}/auth/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, redirectTo: opts?.redirectTo }),
        });
        return await res.json().catch(() => ({ data: {}, error: null }));
      } catch (err) {
        return { data: null, error: { message: err?.message || 'Error enviando correo de recuperación' } };
      }
    },

    async signOut() {
      const prevSession = readStoredSession();
      const logoutHeaders = { 'Content-Type': 'application/json' };
      if (prevSession?.access_token) {
        logoutHeaders.Authorization = `Bearer ${prevSession.access_token}`;
      }
      writeStoredSession(null);
      try {
        await fetchWithTimeout(`${apiBase}/auth/logout`, {
          method: 'POST',
          headers: logoutHeaders,
          body: JSON.stringify({ refresh_token: prevSession?.refresh_token || null }),
        }, 5000).catch(() => null);
      } catch {
        // ignore
      }
      notifyAuth('SIGNED_OUT', null);
      return { error: null };
    },

    onAuthStateChange(callback) {
      if (typeof callback === 'function') {
        authListeners.add(callback);
        setTimeout(() => {
          const recovery = parseRecoveryHashSession();
          if (recovery) {
            callback('PASSWORD_RECOVERY', recovery);
          } else {
            callback('INITIAL_SESSION', readStoredSession());
          }
        }, 0);
      }
      return {
        data: {
          subscription: {
            unsubscribe: () => authListeners.delete(callback),
          },
        },
      };
    },

    admin: {
      async deleteUser() {
        return { data: null, error: { message: 'Operación administrativa solo disponible en backend' } };
      },
    },
  };

  const functions = {
    async invoke(fnName, options = {}) {
      try {
        const method = String(options?.method || 'POST').toUpperCase();
        const url = `${apiBase}/functions/${encodeURIComponent(fnName)}`;
        const res = await fetchWithTimeout(
          url,
          {
            method,
            headers: getAuthHeaders(options?.headers || {}),
            body: method !== 'GET' && method !== 'HEAD' ? JSON.stringify(options?.body ?? {}) : undefined,
          },
          60000
        );

        const clone = typeof res.clone === 'function' ? res.clone() : null;
        let parsed = null;
        try {
          parsed = await res.json();
        } catch {
          parsed = null;
        }

        if (!res.ok) {
          const errMsg =
            parsed?.error ||
            parsed?.message ||
            (Array.isArray(parsed?.data?.message) ? parsed.data.message.join('; ') : parsed?.data?.message) ||
            `Edge Function ${fnName} respondió HTTP ${res.status}`;
          const err = new Error(String(errMsg));
          err.name = 'FunctionsHttpError';
          err.status = res.status;
          err.context = clone || res;
          return { data: null, error: err };
        }

        return { data: parsed, error: null };
      } catch (err) {
        const wrapped = new Error(err?.message || `Failed to send a request to ${fnName}`);
        wrapped.name = 'FunctionsFetchError';
        return { data: null, error: wrapped };
      }
    },
  };

  const channel = (name) => {
    const handlers = [];
    let es = null;
    let closed = false;
    const ch = {
      name,
      on(type, filter, cb) {
        handlers.push({ type, filter, cb });
        return ch;
      },
      subscribe() {
        try {
          if (typeof EventSource === 'undefined') return ch;
          const session = readStoredSession();
          if (!session?.access_token) return ch;
          const table = handlers.find((h) => h.filter?.table)?.filter?.table || '';

          // BAC-004: Solicitar ticket SSE efímero autenticado (60s, un solo uso) antes de abrir EventSource
          fetchWithTimeout(
            `${apiBase}/auth/realtime-ticket`,
            {
              method: 'POST',
              headers: getAuthHeaders(),
            },
            8000
          )
            .then((r) => (r.ok ? r.json() : null))
            .then((ticketPayload) => {
              if (closed || !ticketPayload?.ticket) return;
              const params = new URLSearchParams({ ticket: ticketPayload.ticket });
              if (table) params.set('table', table);
              es = new EventSource(`${apiBase}/realtime?${params.toString()}`);
              es.addEventListener('db_change', (e) => {
                try {
                  const payload = JSON.parse(e.data);
                  for (const h of handlers) {
                    if (h.type === 'postgres_changes' && (!h.filter?.table || h.filter.table === payload.table)) {
                      h.cb(payload);
                    }
                  }
                } catch {
                  // ignore malformed sse event
                }
              });
            })
            .catch(() => null);
        } catch {
          // ignore sse connection errors
        }
        return ch;
      },
      _close() {
        closed = true;
        try {
          es?.close();
        } catch {
          // ignore
        }
        es = null;
      },
    };
    return ch;
  };

  const removeChannel = async (ch) => {
    try {
      ch?._close?.();
    } catch {
      // ignore
    }
    return 'ok';
  };

  return {
    apiUrl: apiBase,
    auth,
    functions,
    channel,
    removeChannel,
    from: (table) => new SadiTableQueryBuilder(apiBase, table),
    rpc: async (fnName, params = {}) => {
      try {
        const res = await fetchWithTimeout(
          `${apiBase}/rpc/${encodeURIComponent(fnName)}`,
          {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(params || {}),
          },
          45000
        );
        const payload = await res.json().catch(() => null);
        if (!payload) {
          return { data: null, error: { message: `RPC ${fnName} devolvió HTTP ${res.status}`, status: res.status } };
        }
        return payload;
      } catch (err) {
        return { data: null, error: { message: err?.message || `Error ejecutando RPC ${fnName}`, status: 0 } };
      }
    },
  };
}
