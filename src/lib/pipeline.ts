// Upload -> unpack -> read each document with Gemini -> profiles. Runs in the browser, calls the server.
import type { AiReview, CaseMeta, Doc, Extraction, Part, Profile } from './types';
import type { AiKdeReview } from './kevents';
import { getFile, putFile } from './store';
import { alnum } from './normalize';
import { apiFetch } from './auth';

export interface Pace { limit: number; max: number; running: number; queued: number; pausedForMs: number }
export async function health(): Promise<{ ok: boolean; auth?: boolean; ai: { ready: boolean; mock: boolean; model: string; lite?: string; thinking?: string }; pace?: Pace }> {
  try { const r = await apiFetch('/api/health'); return await r.json(); } catch { return { ok: false, ai: { ready: false, mock: false, model: '' } }; }
}

export async function uploadFile(file: File, path = ''): Promise<Part[]> {
  const r = await apiFetch(`/api/upload?name=${encodeURIComponent(file.name)}&path=${encodeURIComponent(path)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? 'Upload failed');
  const parts: Part[] = j.parts;
  await putFile(parts[0].id, file);
  // keep unpacked attachments locally too, so documents can be viewed after a reload
  for (const p of parts.slice(1)) if (p.size && !p.skipped) {
    try { const b = await (await apiFetch('/api/file/' + p.id)).blob(); await putFile(p.id, b); } catch { /* viewer will say unavailable */ }
  }
  return parts;
}

/** File names that are almost never trace evidence: not read unless asked (saves Gemini credits). */
export const NOT_EVIDENCE = /(procedure|policy|decision tree|classification matrix|incident classification|template|work instruction|specification|spec sheet|\bSOP\b|record sheet|\bphotos?\b|signature|logo)/i;

export function docsFor(parts: Part[], existing: Part[] = []): Doc[] {
  const seen = new Map<string, Part>();
  const byName = new Map<string, Part>();
  const nk = (p: Part) => p.name.toLowerCase().replace(/\s*\(\d+\)(?=\.[a-z0-9]+$)/, '');
  for (const p of existing) { if (p.hash) seen.set(p.hash, p); if (p.size) byName.set(nk(p), p); }
  const sameCopy = (p: Part) => { const o = byName.get(nk(p)); return o && o.id !== p.id && Math.abs(o.size - p.size) <= Math.max(2048, o.size * 0.03) ? o : undefined; };
  return parts.map(p => {
    const d: Doc = { id: p.id, name: p.name, partKind: p.kind, parentId: p.parentId, path: p.path, status: 'queued', size: p.size, mime: p.mime, pages: p.pages, note: p.note, email: p.email };
    if (p.kind === 'empty') d.status = 'empty';
    else if (p.skipped) d.status = 'skipped';
    else if (p.kind === 'unsupported') d.status = 'unsupported';
    else if (p.kind === 'archive') { d.status = 'skipped'; d.note = p.note ?? 'Archive unpacked'; }
    else if (NOT_EVIDENCE.test(p.name)) { d.status = 'skipped'; d.note = 'Looks like a procedure, form template or photo set rather than trace evidence, so it was not sent to SFS AI. Use "Read anyway" if it matters.'; }
    else if (p.hash && seen.has(p.hash)) { d.status = 'skipped'; p.dupOf = seen.get(p.hash)!.id; d.note = `Same file as ${seen.get(p.hash)!.name}${seen.get(p.hash)!.path ? ' in ' + seen.get(p.hash)!.path : ''}, read once.`; }
    else if (['pdf', 'sheet', 'docx', 'image'].includes(p.kind) && sameCopy(p)) { const o = sameCopy(p)!; d.status = 'skipped'; p.dupOf = o.id; d.note = `Another copy of ${o.name} (same name and size), read once. Use "Read again" if it is a different version.`; }
    if (p.hash && !seen.has(p.hash) && d.status === 'queued') seen.set(p.hash, p);
    if (p.size && d.status === 'queued' && !byName.has(nk(p))) byName.set(nk(p), p);
    return d;
  });
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function poll(jobId: string, signal?: AbortSignal): Promise<{ result: any; model?: string; ms?: number; usage?: any; usageBy?: any }> {
  for (;;) {
    if (signal?.aborted) throw new Error('Stopped');
    await sleep(1500);
    const r = await apiFetch('/api/job/' + jobId);
    if (r.status === 404) throw new Error('The server restarted while reading. Retry.');
    const j = await r.json();
    if (j.status === 'done') return j;
    if (j.status === 'failed') throw new Error(j.error ?? 'Failed');
  }
}

async function ensureOnServer(p: Part) {
  const r = await apiFetch('/api/file/' + p.id, { method: 'HEAD' });
  if (r.ok) return;
  const blob = await getFile(p.id);
  if (!blob) throw new Error('The original file is no longer available. Upload it again.');
  const q = new URLSearchParams({ id: p.id, name: p.name, path: p.path ?? '', parent: p.parentId ?? '' });
  const rr = await apiFetch('/api/restore?' + q, { method: 'POST', body: blob });
  if (!rr.ok) throw new Error('Could not restore the file on the server.');
}

export async function extractOne(p: Part, hints: string, signal?: AbortSignal, full = false): Promise<{ extraction: Extraction; model?: string; ms?: number; usage?: any; usageBy?: Record<string, any> }> {
  await ensureOnServer(p);
  const r = await apiFetch('/api/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ partId: p.id, hints, full }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? 'Could not start reading');
  const done = await poll(j.jobId, signal);
  return { extraction: done.result, model: done.model, ms: done.ms, usage: done.usage, usageBy: done.usageBy };
}

export async function runReview(payload: any): Promise<AiReview> {
  const r = await apiFetch('/api/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? 'Review failed');
  const done = await poll(j.jobId);
  return { ...done.result, at: new Date().toISOString(), model: done.model, usage: done.usage };
}

/** AI check of the KDE events: works out what each event's KDEs should be. The result is kept on the case. */
export async function checkKdes(c: CaseMeta): Promise<AiKdeReview> {
  const { buildModel, runTrace, cleanAliases } = await import('./engine');
  const { stdFor } = await import('./standards');
  const { buildEvents, aiKdePayload, aiSig } = await import('./kevents');
  const m = buildModel(c); const t = runTrace(m, c.lot, [...c.aliases, ...cleanAliases(m, c.aiReview?.lot_aliases ?? [])]);
  const std = stdFor(c, m, t); const evs = buildEvents(c, m, t, std);
  const r = await apiFetch('/api/kde-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(aiKdePayload(c, m, t, std, evs)) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? 'KDE check failed');
  const done = await poll(j.jobId);
  return { at: new Date().toISOString(), model: done.model, usage: done.usage, sig: aiSig(evs), items: done.result?.items ?? [], notes: done.result?.notes ?? [] };
}

/** Context passed to Gemini with each document: the lot being traced, codes seen so far, supplier profiles. */
export function hintsFor(c: CaseMeta, profiles: Profile[]): string {
  const lines: string[] = [];
  if (c.lot) lines.push(`Lot being traced: ${c.lot}${c.aliases.length ? ` (also written ${c.aliases.join(', ')})` : ''}${c.bbe ? `, best-before ${c.bbe}` : ''}.`);
  const lots = new Set<string>(), conts = new Set<string>();
  for (const d of c.docs) for (const l of d.extraction?.lots ?? []) lots.add(l.code);
  for (const d of c.docs) for (const r of d.extraction?.refs ?? []) if (r.kind === 'container') conts.add(r.value);
  if (lots.size) lines.push(`Lot codes already seen: ${[...lots].slice(0, 15).join(', ')}.`);
  if (conts.size) lines.push(`Containers already seen: ${[...conts].slice(0, 10).join(', ')}.`);
  if (c.standard === 'fsma') lines.push('Commodity: not seafood. There are no fishing vessels, catch areas or landings; record raw materials, ingredient lots and suppliers instead.');
  else if (c.standard === 'gdst_wild' || c.standard === 'gdst_farm') lines.push(`Commodity: ${c.standard === 'gdst_farm' ? 'farmed' : 'wild-caught'} seafood. Record species, ${c.standard === 'gdst_farm' ? 'farm, licence' : 'vessels, catch area, gear'} and certificates where documents state them.`);
  for (const p of profiles.filter(p => p.lotNotes || p.userNotes).slice(0, 12)) lines.push(`Supplier profile "${p.party}": ${[p.lotNotes, p.userNotes].filter(Boolean).join(' ')}${p.lotExamples.length ? ` Example codes: ${p.lotExamples.slice(0, 4).join(', ')}.` : ''}`);
  return lines.join('\n').slice(0, 1500);
}

/** Order: emails first (they say what is being traced), then spreadsheets and Word, then PDFs and images. */
export const readOrder = (d: Doc) => ({ email: 0, text: 1, docx: 1, sheet: 2, pdf: 3, image: 4 } as Record<string, number>)[d.partKind] ?? 5;

export function updateProfiles(profiles: Profile[], c: CaseMeta): Profile[] {
  const out = profiles.map(p => ({ ...p }));
  const key = (s: string) => alnum(s.replace(/\b(ltd|limited|nv|bv|plc|inc|llc|gmbh|sa|spa|pvt|private|co|company)\b\.?/gi, '')).slice(0, 14);
  for (const d of c.docs) {
    const x = d.extraction; if (!x?.issuer || x.doc_type === 'email') continue;
    let p = out.find(q => key(q.party) === key(x.issuer!));
    if (!p) { p = { party: x.issuer, roles: [], docTypes: [], lotExamples: [], lotNotes: '', userNotes: '', cases: [], updated: '' }; out.push(p); }
    const role = x.parties?.find(q => key(q.name) === key(x.issuer!))?.role; if (role && !p.roles.includes(role)) p.roles.push(role);
    if (!p.docTypes.includes(x.doc_type)) p.docTypes.push(x.doc_type);
    for (const l of x.lots ?? []) if (!p.lotExamples.includes(l.code) && p.lotExamples.length < 8) p.lotExamples.push(l.code);
    if (x.lot_code_notes && !p.lotNotes.includes(x.lot_code_notes)) p.lotNotes = [p.lotNotes, x.lot_code_notes].filter(Boolean).join(' ').slice(0, 600);
    if (!p.cases.includes(c.name)) p.cases.push(c.name);
    p.updated = new Date().toISOString();
  }
  return out;
}

/** Lot to trace when the user did not type one: the email's trace request, else the most common finished lot. */
export function guessLot(c: CaseMeta): { lot?: string; bbe?: string; direction?: CaseMeta['direction']; requestedAt?: string } {
  const reqs = c.docs.map(d => d.extraction?.trace_request).filter(r => r?.lot_code) as NonNullable<Extraction['trace_request']>[];
  if (reqs.length) {
    const r = reqs[0];
    const requestedAt = reqs.map(x => x.requested_at).filter(Boolean).sort()[0] ?? undefined;
    return { lot: r.lot_code!, bbe: r.best_before ?? undefined, direction: (r.direction as any) ?? undefined, requestedAt: requestedAt ?? undefined };
  }
  const count = new Map<string, number>();
  for (const d of c.docs) for (const l of d.extraction?.lots ?? []) if (l.role !== 'raw_material' && l.role !== 'packaging' && l.role !== 'ingredient') count.set(l.code, (count.get(l.code) ?? 0) + 1);
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return { lot: best?.[0] };
}
