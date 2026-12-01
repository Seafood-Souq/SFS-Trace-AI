// Team password screen, shown inside the app (works in AI Studio's sandboxed preview: no form post, no cookies).
import React, { useState } from 'react';
import { apiFetch, setToken } from '../lib/auth';

export function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!pw || busy) return;
    setBusy(true); setErr('');
    try {
      const r = await apiFetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.token) { setToken(j.token); onDone(); }
      else setErr(j.error ?? 'Sign-in failed. Try again.');
    } catch { setErr('Could not reach the server. Check your connection and try again.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="loginwrap">
      <div className="loginbox" role="form" aria-label="Sign in">
        <h1>SFS <span>Trace</span></h1>
        <p>Enter the team password to continue.</p>
        <label htmlFor="pw">Password</label>
        <input id="pw" type="password" autoFocus autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} onKeyDown={e => e.key === 'Enter' && go()} />
        <button type="button" onClick={go} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  );
}
