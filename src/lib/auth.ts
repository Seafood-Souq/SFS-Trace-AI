// Sign-in token for the team password (see server/auth.ts). Kept in this browser; sent with every API call.
const KEY = 'sfs.token';
let mem: string | null = null;
export function getToken(): string | null { try { return localStorage.getItem(KEY) ?? mem; } catch { return mem; } }
export function setToken(t: string) { mem = t; try { localStorage.setItem(KEY, t); } catch { /* storage blocked: keep it for this visit */ } }
export function clearToken() { mem = null; try { localStorage.removeItem(KEY); } catch { /* ignore */ } }

/** Adds the token to API calls; tells the app when the server says it is signed out. */
export function installFetch() {
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, location.href);
    const api = url.origin === location.origin && url.pathname.startsWith('/api/');
    const tok = api ? getToken() : null;
    if (tok) {
      const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      h.set('x-sfs-token', tok);
      init = { ...init, headers: h };
    }
    const r = await real(input, init);
    if (api && r.status === 401 && !url.pathname.startsWith('/api/login')) {
      try { const j = await r.clone().json(); if (j?.auth) { clearToken(); window.dispatchEvent(new Event('sfs-signed-out')); } } catch { /* not JSON */ }
    }
    return r;
  };
}
