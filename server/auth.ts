// Team password in front of the whole app (pages, API, files). Set SFS_PASSWORD to turn it on.
// A signed cookie keeps people signed in for 30 days; changing the password signs everyone out.
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';

const PASSWORD = process.env.SFS_PASSWORD?.trim() ?? '';
const SECRET = process.env.SFS_SESSION_SECRET || crypto.createHash('sha256').update('sfs-trace:' + PASSWORD).digest('hex');
const COOKIE = 'sfs_auth';
const DAYS = Number(process.env.SFS_SESSION_DAYS ?? 30);
export const authEnabled = () => PASSWORD.length > 0;

const sign = (v: string) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function token() { const exp = String(Date.now() + DAYS * 86400000); return `${exp}.${sign(exp)}`; }
function valid(tok?: string) {
  if (!tok) return false;
  const [exp, sig] = tok.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function cookieOf(req: Request) {
  const m = (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : undefined;
}
function setCookie(req: Request, res: Response, value: string, maxAge: number) {
  // inside AI Studio's preview the app runs in a cross-site frame: the cookie then needs SameSite=None; Secure
  const https = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Max-Age=${maxAge}; ${https ? 'SameSite=None; Secure' : 'SameSite=Lax'}`);
}
function same(a: string, b: string) {
  const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

// slow down guessing: 10 wrong tries per address in 15 minutes
const tries = new Map<string, { n: number; until: number }>();
function blocked(ip: string) { const t = tries.get(ip); return !!t && t.n >= 10 && t.until > Date.now(); }
function fail(ip: string) { const t = tries.get(ip); const now = Date.now(); if (!t || t.until < now) tries.set(ip, { n: 1, until: now + 15 * 60000 }); else t.n++; }

const page = (msg = '', next = '/') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SFS Trace · Sign in</title><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F4F6F8;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1B2733}
form{background:#fff;border:1px solid #E3E8EE;border-radius:14px;padding:32px 32px 28px;width:320px;box-shadow:0 8px 30px rgba(20,40,60,.06)}
h1{font-size:20px;margin:0 0 4px}h1 span{color:#1E9BD7}p{margin:0 0 20px;color:#6B7886;font-size:13.5px}
label{display:block;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#6B7886;margin-bottom:6px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #D5DCE3;border-radius:8px;font:inherit;font-size:14px}
input:focus{outline:2px solid #1E9BD7;outline-offset:-1px;border-color:transparent}
button{margin-top:16px;width:100%;padding:10px;border:0;border-radius:8px;background:#1E9BD7;color:#fff;font:inherit;font-weight:700;font-size:14px;cursor:pointer}
.err{color:#B42318;font-size:13px;margin-top:12px}
</style></head><body><form method="post" action="/login">
<h1>SFS <span>Trace</span></h1><p>Enter the team password to continue.</p>
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
<input type="hidden" name="next" value="${next.replace(/[^\w\/\-?=&.%]/g, '')}">
<button type="submit">Sign in</button>${msg ? `<div class="err">${msg}</div>` : ''}
</form></body></html>`;

export function installAuth(app: express.Express) {
  if (!authEnabled()) { console.warn('SFS_PASSWORD is not set: the app is open to anyone with the link.'); return; }
  app.get('/login', (req, res) => { if (valid(cookieOf(req))) return res.redirect('/'); res.type('html').send(page('', String(req.query.next ?? '/'))); });
  app.post('/login', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
    const next = /^\/(?!\/)/.test(String(req.body?.next ?? '')) ? String(req.body.next) : '/';
    if (blocked(ip)) return res.status(429).type('html').send(page('Too many attempts. Try again in 15 minutes.', next));
    if (!same(String(req.body?.password ?? ''), PASSWORD)) { fail(ip); return res.status(401).type('html').send(page('That password is not right.', next)); }
    tries.delete(ip);
    setCookie(req, res, token(), DAYS * 86400);
    res.redirect(303, next);
  });
  app.post('/logout', (req, res) => { setCookie(req, res, '', 0); res.redirect(303, '/login'); });
  app.get('/logout', (req, res) => { setCookie(req, res, '', 0); res.redirect(303, '/login'); });
  // everything else needs the cookie
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (valid(cookieOf(req))) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Signed out. Reload the page and sign in.', auth: true });
    if (req.method !== 'GET') return res.status(401).end();
    res.redirect(302, '/login?next=' + encodeURIComponent(req.originalUrl));
  });
}
