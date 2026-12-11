// SFS Trace server: serves the app, unpacks uploads and runs every Gemini call (the key stays on the server).
import express from 'express';
import { authEnabled, installAuth, validToken } from './server/auth';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ingest, store } from './server/ingest';
import { aiStatus, extractPart, friendlyError, kdeCheck, review, usageTotals } from './server/gemini';
import { limiterStatus } from './server/limiter';
import { installPublicRequests, installRequests, resetRequests } from './server/requests';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', true);
installPublicRequests(app);   // supplier form: no login, the link's token is the key
installAuth(app);   // team password (SFS_PASSWORD) before every other route
installRequests(app);
app.use('/api/review', express.json({ limit: '20mb' }));
app.use('/api/kde-check', express.json({ limit: '20mb' }));
app.use('/api/extract', express.json({ limit: '2mb' }));

/* ---- background jobs: Gemini on a long scan can take minutes, so the browser polls ---- */
type Job = { status: 'running' | 'done' | 'failed'; result?: any; error?: string; model?: string; ms?: number; usage?: any; usageBy?: any; started: number };
const jobs = new Map<string, Job>();
function runJob(fn: () => Promise<{ result: any; model?: string; usage?: any; usageBy?: any }>) {
  const id = randomUUID(), started = Date.now();
  const job: Job = { status: 'running', started };
  jobs.set(id, job);
  fn().then(r => { job.status = 'done'; job.result = r.result; job.model = r.model; job.usage = r.usage; job.usageBy = r.usageBy; job.ms = Date.now() - started; })
    .catch(e => { job.status = 'failed'; job.error = friendlyError(e); job.ms = Date.now() - started; console.error('[job]', e?.message ?? e); });
  return id;
}
setInterval(() => { const cut = Date.now() - 60 * 60 * 1000; for (const [k, j] of jobs) if (j.started < cut) jobs.delete(k); }, 10 * 60 * 1000).unref();

app.get('/api/health', (req, res) => authEnabled() && !validToken(req.headers['x-sfs-token'] as string) ? res.json({ ok: true, auth: true }) : res.json({ ok: true, auth: authEnabled(), ai: aiStatus(), usage: usageTotals(), pace: limiterStatus() }));

// Upload one file (raw bytes). Returns the file and everything unpacked from it.
app.post('/api/upload', express.raw({ type: () => true, limit: '300mb' }), async (req, res) => {
  try {
    const name = String(req.query.name ?? 'file');
    const p = String(req.query.path ?? '');
    const bytes = new Uint8Array(req.body as Buffer);
    const parts = await ingest(name, bytes, p);
    res.json({ parts });
  } catch (e: any) { res.status(400).json({ error: String(e?.message ?? e) }); }
});

// Put a single part back after a server restart (no unpacking), keeping its id.
app.post('/api/restore', express.raw({ type: () => true, limit: '300mb' }), async (req, res) => {
  try {
    const id = String(req.query.id), name = String(req.query.name ?? 'file');
    const [p] = await ingest(name, new Uint8Array(req.body as Buffer), String(req.query.path ?? ''), String(req.query.parent ?? '') || undefined, 99);
    store.delete(p.id); p.id = id; store.set(id, { part: p, bytes: new Uint8Array(req.body as Buffer) });
    res.json({ part: p });
  } catch (e: any) { res.status(400).json({ error: String(e?.message ?? e) }); }
});

// Demo reset: forget every uploaded file and job held in server memory.
app.post('/api/reset', (_req, res) => {
  const files = store.size;
  store.clear(); jobs.clear(); resetRequests();
  res.json({ ok: true, files });
});

app.get('/api/file/:id', (req, res) => {
  const s = store.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'gone' });
  res.setHeader('Content-Type', s.part.mime);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(s.part.name)}"`);
  res.end(Buffer.from(s.bytes));
});

app.post('/api/extract', (req, res) => {
  const { partId, hints, full } = req.body ?? {};
  const s = store.get(partId);
  if (!s) return res.status(404).json({ error: 'gone' });
  if (!aiStatus().ready) return res.status(400).json({ error: 'No Gemini API key. Add GEMINI_API_KEY in AI Studio Secrets.' });
  const jobId = runJob(async () => { const r = await extractPart(s.part, s.bytes, hints, { forceMain: !!full }); return { result: r.extraction, model: r.model + (r.tier === 'lite' ? ' (lite)' : ''), usage: r.usage, usageBy: r.usageBy }; });
  res.json({ jobId });
});

app.post('/api/review', (req, res) => {
  if (!aiStatus().ready) return res.status(400).json({ error: 'No Gemini API key.' });
  const payload = JSON.stringify(req.body ?? {});
  const jobId = runJob(async () => { const r = await review(payload); return { result: r.review, model: r.model, usage: r.usage }; });
  res.json({ jobId });
});

app.post('/api/kde-check', (req, res) => {
  if (!aiStatus().ready) return res.status(400).json({ error: 'No Gemini API key.' });
  const payload = JSON.stringify(req.body ?? {});
  const jobId = runJob(async () => { const r = await kdeCheck(payload); return { result: r.result, model: r.model, usage: r.usage }; });
  res.json({ jobId });
});

app.get('/api/job/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.status(404).json({ error: 'gone' });
  res.json({ status: j.status, result: j.result, error: j.error, model: j.model, usage: j.usage, usageBy: j.usageBy, ms: j.ms ?? Date.now() - j.started });
});

async function start() {
  if (!PROD) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true, allowedHosts: true, hmr: process.env.DISABLE_HMR === 'true' ? false : undefined },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(__dirname, 'dist');
    app.use(express.static(dist));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`SFS Trace on http://localhost:${PORT} · Gemini: ${JSON.stringify(aiStatus())}`));
}
start();
