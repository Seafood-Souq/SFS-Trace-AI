// Team password in front of the data, the files and the AI. Set SFS_PASSWORD to turn it on.
// Sign-in happens inside the app (AI Studio shows apps in a sandboxed frame that blocks form posts and may block
// cookies), so the server hands out a signed token that the app sends with every API call (header x-sfs-token).
// The page and its scripts load without the token; they hold no data.
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';

const PASSWORD = process.env.SFS_PASSWORD?.trim() ?? '';
const SECRET = process.env.SFS_SESSION_SECRET || crypto.createHash('sha256').update('sfs-trace:' + PASSWORD).digest('hex');
const DAYS = Number(process.env.SFS_SESSION_DAYS ?? 30);
export const authEnabled = () => PASSWORD.length > 0;

const sign = (v: string) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function token() { const exp = String(Date.now() + DAYS * 86400000); return `${exp}.${sign(exp)}`; }
export function validToken(tok?: string) {
  if (!tok) return false;
  const [exp, sig] = tok.split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function same(a: string, b: string) {
  const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}
const tokenOf = (req: Request) => (req.headers['x-sfs-token'] as string | undefined) ?? (typeof req.query.t === 'string' ? req.query.t : undefined);

// slow down guessing: 10 wrong tries per address in 15 minutes
const tries = new Map<string, { n: number; until: number }>();
const ipOf = (req: Request) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();

export function installAuth(app: express.Express) {
  // whether a password is needed, and whether the token the app holds is still good
  app.get('/api/auth', (req, res) => res.json({ required: authEnabled(), ok: !authEnabled() || validToken(tokenOf(req)), publicUrl: process.env.SFS_PUBLIC_URL || null }));
  if (!authEnabled()) { console.warn('SFS_PASSWORD is not set: the app is open to anyone with the link.'); return; }
  app.post('/api/login', express.json({ limit: '10kb' }), (req, res) => {
    const ip = ipOf(req), now = Date.now(), t = tries.get(ip);
    if (t && t.n >= 10 && t.until > now) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    if (!same(String(req.body?.password ?? ''), PASSWORD)) {
      if (!t || t.until < now) tries.set(ip, { n: 1, until: now + 15 * 60000 }); else t.n++;
      return res.status(401).json({ error: 'That password is not right.' });
    }
    tries.delete(ip);
    res.json({ token: token(), days: DAYS });
  });
  // every other API call needs the token
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health' || validToken(tokenOf(req))) return next();
    res.status(401).json({ error: 'Signed out. Sign in again.', auth: true });
  });
}
