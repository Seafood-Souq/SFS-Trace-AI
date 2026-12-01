import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Login } from './views/Login';
import { installFetch } from './lib/auth';
import './styles.css';

installFetch();

/** Shows the team password screen when the server asks for one, then the app. */
function Root() {
  const [state, setState] = useState<'checking' | 'login' | 'ok'>('checking');
  const check = () => fetch('/api/auth').then(r => r.json()).then(j => setState(j.required && !j.ok ? 'login' : 'ok')).catch(() => setState('ok'));
  useEffect(() => {
    check();
    const out = () => setState('login');
    window.addEventListener('sfs-signed-out', out);
    return () => window.removeEventListener('sfs-signed-out', out);
  }, []);
  if (state === 'checking') return null;
  if (state === 'login') return <Login onDone={() => setState('ok')} />;
  return <App />;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><Root /></React.StrictMode>);
