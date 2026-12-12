// Supplier requests: build them from the Resolve asks, keep them on the server, bring answers back.
import type { CaseMeta, SupplierRequest } from './types';
import { apiFetch } from './auth';

/** The asks of a trace, one group per supplier, merged with what was already created on the server. */
export function requestsFor(c: CaseMeta): SupplierRequest[] {
  const by = new Map<string, SupplierRequest>();
  for (const r of c.requests ?? []) by.set(r.who, { ...r });
  for (const [id, a] of Object.entries(c.asks ?? {})) {
    let r = by.get(a.who);
    if (!r) { r = { who: a.who, items: [], status: 'draft' }; by.set(a.who, r); }
    if (!r.items.some(i => i.id === id)) r.items = [...r.items, { id, question: a.question, sev: a.sev, needsFile: a.needsFile }];
  }
  // an ask that was taken back leaves a draft request
  for (const r of by.values()) if (r.status === 'draft') r.items = r.items.filter(i => c.asks?.[i.id]);
  return [...by.values()].filter(r => r.items.length || r.status !== 'draft');
}

/** Where suppliers open the form. AI Studio's own preview address (ais-dev-…) asks for a Google sign-in, so links use the
 *  published address: Profile and settings, else SFS_PUBLIC_URL on the server, else this page's address. */
const clean = (u: string) => u.trim().replace(/#.*$/, '').replace(/\/?$/, '/');
export const formLink = (token: string, base?: string) => `${base ? clean(base) : location.origin + location.pathname}#form/${token}`;
export const isPrivatePreview = (link: string) => /\/\/ais-dev-[^/]*\.run\.app/i.test(link);
let serverBase: string | null | undefined;
export async function publicBase(): Promise<string | null> {
  if (serverBase === undefined) serverBase = await apiFetch('/api/auth').then(r => r.json()).then(j => j.publicUrl ?? null).catch(() => null);
  return serverBase ?? null;
}
/** Remember the page to return to from a form preview (AI Studio's frame does not keep a usable history). */
export const previewForm = (token: string) => { try { sessionStorage.setItem('sfs.formReturn', location.hash); } catch { /* storage off */ } location.hash = `#form/${token}?preview`; };
export const formReturn = () => { try { return sessionStorage.getItem('sfs.formReturn') || '#traces'; } catch { return '#traces'; } };

export async function sendRequest(c: CaseMeta, r: SupplierRequest, from: string, product?: string): Promise<{ token: string }> {
  const res = await apiFetch('/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: r.token, from, to: r.who, lot: c.lot, product, traceId: c.traceId, replyBy: r.replyBy, message: r.message, items: r.items }) });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error ?? 'Could not create the form');
  return j;
}

export interface ServerRequest {
  token: string; status: 'sent' | 'opened' | 'replied'; openedAt?: string; repliedAt?: string;
  answers: { id: string; text?: string }[]; files: { name: string; size: number; item?: string; index: number }[]; replyName?: string; replyEmail?: string;
}
export async function fetchRequest(token: string): Promise<ServerRequest | null> {
  const r = await apiFetch('/api/requests/' + token);
  return r.ok ? r.json() : null;
}
export async function fetchRequestFile(token: string, i: number, name: string): Promise<File> {
  const r = await apiFetch(`/api/requests/${token}/file/${i}`);
  if (!r.ok) throw new Error('File not available');
  const b = await r.blob();
  return new File([b], name, { type: b.type });
}

/* ---- the supplier's side: no login ---- */
export interface PublicRequest { from: string; to: string; lot: string; product?: string; replyBy?: string; message?: string; items: { id: string; question: string; needsFile?: boolean }[]; status: string; answers: { id: string; text?: string }[]; files: { name: string; size: number; item?: string }[]; replyName?: string }
export async function publicGet(token: string, preview = false): Promise<PublicRequest> {
  const r = await fetch(`/api/public/r/${encodeURIComponent(token)}${preview ? '?preview=1' : ''}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? 'Not found');
  return j;
}
export async function publicUpload(token: string, item: string, f: File) {
  const r = await fetch(`/api/public/r/${encodeURIComponent(token)}/file?item=${encodeURIComponent(item)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'Content-Type': f.type || 'application/octet-stream' } });
  const j = await r.json(); if (!r.ok) throw new Error(j.error ?? 'Upload failed');
}
export async function publicSubmit(token: string, body: { answers: { id: string; text: string }[]; name: string; email: string }) {
  const r = await fetch(`/api/public/r/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error ?? 'Could not send');
}
