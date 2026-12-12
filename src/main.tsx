import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Login } from './views/Login';
import { SupplierForm } from './views/SupplierForm';
import { apiFetch } from './lib/auth';
import { formReturn } from './lib/requests';
import './styles.css';

const formOf = () => { const m = location.hash.match(/^#form\/([\w-]+)(\?preview)?/); return m ? { token: m[1], preview: !!m[2] } : null; };

/** The supplier form needs no login; everything else shows the team password screen when the server asks for one. */
function Root() {
  const [state, setState] = useState<'checking' | 'login' | 'ok'>('checking');
  const [form, setForm] = useState(formOf);
  const check = () => apiFetch('/api/auth').then(r => r.json()).then(j => setState(j.required && !j.ok ? 'login' : 'ok')).catch(() => setState('ok'));
  useEffect(() => {
    check();
    const out = () => setState('login');
    const hc = () => setForm(formOf());
    window.addEventListener('sfs-signed-out', out);
    window.addEventListener('hashchange', hc);
    return () => { window.removeEventListener('sfs-signed-out', out); window.removeEventListener('hashchange', hc); };
  }, []);
  if (form) return <SupplierForm key={form.token} token={form.token} preview={form.preview} onBack={state === 'ok' && form.preview ? () => { location.hash = formReturn(); } : undefined} />;
  if (state === 'checking') return null;
  if (state === 'login') return <Login onDone={() => setState('ok')} />;
  return <App />;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><Root /></React.StrictMode>);
