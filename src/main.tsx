import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// signed out (team password expired or changed): go to the sign-in page instead of failing silently
const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const r = await realFetch(input, init);
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = new URL(raw, location.href).pathname;
  if (r.status === 401 && path.startsWith('/api/') && !location.pathname.startsWith('/login')) location.href = '/login?next=' + encodeURIComponent(location.pathname);
  return r;
};

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
