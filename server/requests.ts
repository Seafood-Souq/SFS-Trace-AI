// Supplier requests: one no-login form per supplier. The team creates it (signed in); the supplier opens
// /#form/<token>, answers and attaches files through /api/public/*. Kept on this server (a JSON file plus the
// uploaded bytes in memory and on disk); a fresh deploy may start empty, which is fine for the demo.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

export interface ReqItem { id: string; question: string; sev?: string; needsFile?: boolean }
export interface ReqFile { name: string; size: number; mime: string; item?: string; at: string; file: string }
export interface StoredRequest {
  token: string; created: string; updated: string;
  from: string; to: string; lot: string; product?: string; traceId?: string; replyBy?: string; message?: string;
  items: ReqItem[];
  status: 'sent' | 'opened' | 'replied'; openedAt?: string; repliedAt?: string;
  answers: { id: string; text?: string }[]; files: ReqFile[]; replyName?: string; replyEmail?: string;
}

const DIR = process.env.SFS_DATA_DIR || path.join(os.tmpdir(), 'sfs-trace-requests');
const DB = path.join(DIR, 'requests.json');
const MAX_FILES = 25, MAX_BYTES = 40 * 1024 * 1024;
let reqs = new Map<string, StoredRequest>();
try { fs.mkdirSync(DIR, { recursive: true }); reqs = new Map(Object.entries(JSON.parse(fs.readFileSync(DB, 'utf8')))); } catch { /* first run */ }
let saving: NodeJS.Timeout | null = null;
const save = () => { if (saving) return; saving = setTimeout(() => { saving = null; try { fs.writeFileSync(DB, JSON.stringify(Object.fromEntries(reqs))); } catch (e) { console.warn('[requests] could not save', e); } }, 200); };

const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);
const newToken = () => crypto.randomBytes(18).toString('base64url');

/** What the supplier sees: only the questions, never the trace or other suppliers. */
const publicView = (r: StoredRequest) => ({ from: r.from, to: r.to, lot: r.lot, product: r.product, replyBy: r.replyBy, message: r.message, items: r.items.map(i => ({ id: i.id, question: i.question, needsFile: i.needsFile })), status: r.status, answers: r.answers, files: r.files.map(f => ({ name: f.name, size: f.size, item: f.item })), replyName: r.replyName });

// slow down guessing tokens and spamming the public form
const hits = new Map<string, { n: number; until: number }>();
function limited(ip: string, max: number) {
  const now = Date.now(), h = hits.get(ip);
  if (!h || h.until < now) { hits.set(ip, { n: 1, until: now + 10 * 60000 }); return false; }
  return ++h.n > max;
}

/** Routes anyone with the link can use. Install before the team-password check. */
export function installPublicRequests(app: express.Express) {
  const ipOf = (req: express.Request) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  app.get('/api/public/r/:token', (req, res) => {
    if (limited(ipOf(req), 300)) return res.status(429).json({ error: 'Too many requests. Try again in a few minutes.' });
    const r = reqs.get(req.params.token);
    if (!r) return res.status(404).json({ error: 'This link is not valid or the request was withdrawn.' });
    if (r.status === 'sent' && req.query.preview !== '1') { r.status = 'opened'; r.openedAt = new Date().toISOString(); save(); }
    res.json(publicView(r));
  });
  app.post('/api/public/r/:token/file', express.raw({ type: () => true, limit: MAX_BYTES }), (req, res) => {
    if (limited(ipOf(req), 300)) return res.status(429).json({ error: 'Too many requests.' });
    const r = reqs.get(req.params.token);
    if (!r) return res.status(404).json({ error: 'Not found' });
    if (r.files.length >= MAX_FILES) return res.status(400).json({ error: `At most ${MAX_FILES} files per request.` });
    const body = req.body as Buffer;
    if (!body?.length) return res.status(400).json({ error: 'Empty file' });
    const name = clip(req.query.name, 180).replace(/[\\/:*?"<>|]+/g, '_') || 'file';
    const file = crypto.randomUUID();
    fs.writeFileSync(path.join(DIR, file), body);
    r.files.push({ name, size: body.length, mime: clip(req.headers['content-type'], 100) || 'application/octet-stream', item: clip(req.query.item, 40) || undefined, at: new Date().toISOString(), file });
    r.updated = new Date().toISOString(); save();
    res.json({ ok: true, files: r.files.length });
  });
  app.post('/api/public/r/:token', express.json({ limit: '200kb' }), (req, res) => {
    if (limited(ipOf(req), 300)) return res.status(429).json({ error: 'Too many requests.' });
    const r = reqs.get(req.params.token);
    if (!r) return res.status(404).json({ error: 'Not found' });
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    r.answers = r.items.map(i => ({ id: i.id, text: clip(answers.find((a: any) => a?.id === i.id)?.text, 5000) || undefined }));
    r.replyName = clip(req.body?.name, 120) || undefined; r.replyEmail = clip(req.body?.email, 160) || undefined;
    r.status = 'replied'; r.repliedAt = r.updated = new Date().toISOString(); save();
    res.json({ ok: true });
  });
}

/** Routes for the team (behind the password). */
export function installRequests(app: express.Express) {
  app.post('/api/requests', express.json({ limit: '200kb' }), (req, res) => {
    const b = req.body ?? {};
    const items: ReqItem[] = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map((i: any) => ({ id: clip(i?.id, 200), question: clip(i?.question, 1200), sev: clip(i?.sev, 12) || undefined, needsFile: !!i?.needsFile })).filter((i: ReqItem) => i.id && i.question);
    if (!items.length) return res.status(400).json({ error: 'Nothing to ask.' });
    const now = new Date().toISOString();
    const old = b.token ? reqs.get(String(b.token)) : undefined;
    const r: StoredRequest = old ? { ...old, items, to: clip(b.to, 200), replyBy: clip(b.replyBy, 20) || undefined, message: clip(b.message, 3000) || undefined, updated: now }
      : { token: newToken(), created: now, updated: now, from: clip(b.from, 200) || 'Your customer', to: clip(b.to, 200), lot: clip(b.lot, 120), product: clip(b.product, 200) || undefined, traceId: clip(b.traceId, 40) || undefined,
        replyBy: clip(b.replyBy, 20) || undefined, message: clip(b.message, 3000) || undefined, items, status: 'sent', answers: [], files: [] };
    reqs.set(r.token, r); save();
    res.json({ token: r.token, status: r.status });
  });
  app.get('/api/requests/:token', (req, res) => {
    const r = reqs.get(req.params.token);
    if (!r) return res.status(404).json({ error: 'gone' });
    res.json({ ...r, files: r.files.map((f, index) => ({ name: f.name, size: f.size, item: f.item, index })) });
  });
  app.get('/api/requests/:token/file/:i', (req, res) => {
    const r = reqs.get(req.params.token); const f = r?.files[Number(req.params.i)];
    if (!f) return res.status(404).json({ error: 'gone' });
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.name)}"`);
    fs.createReadStream(path.join(DIR, f.file)).on('error', () => res.status(404).end()).pipe(res);
  });
  app.delete('/api/requests/:token', (req, res) => { const r = reqs.get(req.params.token); if (r) { r.files.forEach(f => { try { fs.unlinkSync(path.join(DIR, f.file)); } catch { /* gone */ } }); reqs.delete(req.params.token); save(); } res.json({ ok: true }); });
}

export function resetRequests() { for (const r of reqs.values()) r.files.forEach(f => { try { fs.unlinkSync(path.join(DIR, f.file)); } catch { /* gone */ } }); reqs.clear(); save(); }
