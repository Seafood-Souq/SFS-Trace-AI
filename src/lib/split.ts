// One upload, several trace exercises: find the separate traces hidden in a set of documents and split them.
// Documents belong together when they share a strong identifier (lot, container, bill of lading, order, catch
// certificate…) or come in the same email. Spreadsheets and trace workbooks can cover many products, so they are
// attached to the group they match best instead of joining groups together. Folders only place documents that
// share no identifier with anything (a stray certificate goes with the rest of its folder).
import type { CaseMeta, Doc, Part } from './types';
import { buildModel, type Model } from './engine';
import { alnum, lotMatches } from './normalize';

export interface SplitGroup { key: string; docIds: string[]; lot?: string; product?: string; label: string; requests: number; folder?: string }

const STRONG = new Set(['container', 'bol', 'po', 'so', 'customer_order', 'delivery_note', 'grn', 'sscc', 'catch_cert', 'invoice', 'packing_list', 'trip', 'seal', 'advice']);
const MULTI = new Set(['warehouse_transactions', 'trace_workbook', 'stock_report', 'trace_report', 'movement_register']);   // can span products

/** Folder of each part (inside a zip: the zip's folder and name first), relative to the folder all uploads share. */
function folderKeys(parts: Part[]): Map<string, string> {
  const byId = new Map(parts.map(p => [p.id, p]));
  const full = (p: Part): string[] => {
    const par = p.parentId ? byId.get(p.parentId) : undefined;
    const own = (p.path ?? '').split('/').filter(Boolean);
    if (!par) return own;
    return par.kind === 'archive' ? [...full(par), par.name.replace(/\.zip$/i, ''), ...own] : full(par);
  };
  const segs = new Map(parts.map(p => [p.id, full(p)]));
  const all = [...segs.values()].filter(s => s.length);
  let common = 0;
  if (all.length > 1) while (all.every(s => s.length > common && s[common] === all[0][common])) common++;
  const out = new Map<string, string>();
  for (const [id, s] of segs) if (s.length > common) out.set(id, s[common]);
  return out;
}

export function proposeSplit(c: CaseMeta, m: Model = buildModel(c)): SplitGroup[] | null {
  const done = c.docs.filter(d => d.status === 'done' && d.extraction);
  if (done.length < 6) return null;
  const parent = new Map<string, string>(); const find = (x: string): string => { while (parent.get(x) !== x) { const p = parent.get(parent.get(x)!)!; parent.set(x, p); x = p; } return x; };
  const union = (a: string, b: string) => { const x = find(a), y = find(b); if (x !== y) parent.set(x, y); };
  for (const d of c.docs) parent.set(d.id, d.id);
  const docOf = new Map(c.docs.map(d => [d.id, d]));
  const partOf = new Map(c.parts.map(p => [p.id, p]));
  const multi = (d?: Doc) => !!d && (d.partKind === 'sheet' || MULTI.has(d.extraction?.doc_type ?? ''));

  // identifiers per document (lots, containers, orders…), ignoring product codes and very common tokens
  const productCodes = new Set<string>();
  for (const d of done) for (const l of d.extraction?.lots ?? []) { if (l.product_code) productCodes.add(alnum(l.product_code)); if (l.gtin) productCodes.add(alnum(l.gtin)); }
  const tokens = new Map<string, Set<string>>();   // doc -> tokens
  const add = (doc: string, t: string) => { if (t.length < 4 || productCodes.has(t)) return; if (!tokens.has(doc)) tokens.set(doc, new Set()); tokens.get(doc)!.add(t); };
  for (const r of m.recs) {
    for (const l of r.lots) add(r.docId, 'L' + l.norm);
    for (const l of r.inputLots ?? []) add(r.docId, 'L' + alnum(l.code));
    for (const i of r.ids) if (STRONG.has(i.kind)) add(r.docId, i.kind[0] + i.norm);
  }
  for (const d of done) { const tr = d.extraction?.trace_request?.lot_code; if (tr) add(d.id, 'L' + alnum(tr)); }
  const df = new Map<string, number>();
  for (const s of tokens.values()) for (const t of s) df.set(t, (df.get(t) ?? 0) + 1);
  const common = (t: string) => (df.get(t) ?? 0) >= Math.max(10, done.length * 0.6);   // e.g. a code printed on most documents

  // 1. emails and their attachments belong together
  for (const d of c.docs) {
    let p = d.parentId;
    while (p && partOf.get(p)) { if (partOf.get(p)!.kind === 'email') { union(d.id, p); break; } p = partOf.get(p)!.parentId; }
  }
  // 2. single-purpose documents sharing an identifier belong together
  const owner = new Map<string, string>();
  for (const [doc, ts] of tokens) {
    if (multi(docOf.get(doc))) continue;
    for (const t of ts) { if (common(t)) continue; const o = owner.get(t); if (o) union(doc, o); else owner.set(t, doc); }
  }
  // 3. spreadsheets and workbooks join the group they share most identifiers with
  for (const [doc, ts] of tokens) {
    if (!multi(docOf.get(doc))) continue;
    const score = new Map<string, number>();
    for (const t of ts) { const o = owner.get(t); if (o && !common(t)) score.set(find(o), (score.get(find(o)) ?? 0) + 1); }
    const best = [...score.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) union(doc, best[0]);
  }
  // 4. documents with no identifier in common: with the group most of their folder went to
  const folders = folderKeys(c.parts);
  const folderOf = (d: Doc) => { let id: string | undefined = d.id; while (id) { const f = folders.get(id); if (f) return f; id = partOf.get(id)?.parentId; } return undefined; };
  const groups = () => { const g = new Map<string, string[]>(); for (const d of c.docs) { const r = find(d.id); if (!g.has(r)) g.set(r, []); g.get(r)!.push(d.id); } return g; };
  const sizeOf = (ids: string[]) => ids.filter(i => docOf.get(i)?.status === 'done').length;
  let g = groups();
  const big = [...g.entries()].filter(([, ids]) => sizeOf(ids) >= 3);
  for (const [root, ids] of g) {
    if (sizeOf(ids) >= 3) continue;
    const f = folderOf(docOf.get(ids[0])!);
    const vote = new Map<string, number>();
    if (f) for (const [r2, ids2] of big) vote.set(r2, ids2.filter(i => folderOf(docOf.get(i)!) === f).length);
    const best = [...vote.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0];
    if (best) union(root, best[0]);
  }
  // 4b. still unplaced (no folder information): with the group whose companies it names, if only one group names them
  g = groups();
  const pk = (x?: string | null) => alnum((x ?? '').replace(/\b(ltd|limited|pvt|private|plc|inc|llc|gmbh|nv|bv|sa|spa|co|company|group|the)\b\.?/gi, '')).slice(0, 14);
  const partiesOf = (d?: Doc) => new Set([d?.extraction?.issuer, ...(d?.extraction?.parties ?? []).map(p => p.name)].map(pk).filter(x => x.length >= 5));
  const big2 = [...g.entries()].filter(([, ids]) => sizeOf(ids) >= 3);
  const groupParties = new Map(big2.map(([r, ids]) => [r, new Set(ids.flatMap(i => [...partiesOf(docOf.get(i))]))]));
  const shared = new Map<string, number>(); for (const ps of groupParties.values()) for (const x of ps) shared.set(x, (shared.get(x) ?? 0) + 1);
  for (const [root, ids] of g) {
    if (sizeOf(ids) >= 3 || !ids.some(i => docOf.get(i)?.status === 'done')) continue;
    const mine = new Set(ids.flatMap(i => [...partiesOf(docOf.get(i))]).filter(x => shared.get(x) === 1));
    const vote = big2.map(([r]) => [r, [...mine].filter(x => groupParties.get(r)!.has(x)).length] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    if (vote.length && (vote.length === 1 || vote[0][1] > vote[1][1])) union(root, vote[0][0]);
  }
  // 5. groups tracing the same lot (written differently: LQ166 / LQ166-19:36I0364L) are one trace
  const lotOf = (ids: string[]) => {
    const docs = ids.map(i => docOf.get(i)!).filter(Boolean);
    const req = docs.map(d => d.extraction?.trace_request?.lot_code).find(Boolean);
    if (req) return req;
    const count = new Map<string, number>();
    for (const d of docs) for (const l of d.extraction?.lots ?? []) if (l.role !== 'raw_material' && l.role !== 'packaging' && l.role !== 'ingredient') count.set(l.code, (count.get(l.code) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  g = groups();
  const linked = [...g.entries()].filter(([, ids]) => sizeOf(ids) >= 3);
  for (let i = 0; i < linked.length; i++) for (let j = i + 1; j < linked.length; j++) {
    const a = lotOf(linked[i][1]), b = lotOf(linked[j][1]);
    if (a && b && (lotMatches(a, [b]) || lotMatches(b, [a]))) union(linked[i][0], linked[j][0]);
  }
  // 6. a folder whose documents share no identifier with any group is a trace of its own (e.g. not read yet)
  g = groups();
  const placed = new Set([...g.values()].filter(ids => sizeOf(ids) >= 3 && ids.some(i => tokens.has(i))).flat());
  const byFolder = new Map<string, string[]>();
  // only documents that count: skipped copies of files already in the upload are left out
  for (const d of c.docs) if (!placed.has(d.id) && d.status !== 'skipped' && d.status !== 'unsupported' && d.status !== 'empty') { const f = folderOf(d); if (f) { if (!byFolder.has(f)) byFolder.set(f, []); byFolder.get(f)!.push(d.id); } }
  for (const ids of byFolder.values()) if (ids.length >= 3) ids.slice(1).forEach(i => union(ids[0], i));
  g = groups();
  const counts = (ids: string[]) => ids.filter(i => !['skipped', 'unsupported', 'empty'].includes(docOf.get(i)?.status ?? '')).length;
  const real = [...g.values()].filter(ids => (sizeOf(ids) >= 3 && ids.some(i => tokens.has(i))) || (counts(ids) >= 3 && ids.some(i => byFolder.has(folderOf(docOf.get(i)!) ?? ''))));
  if (real.length < 2) return null;
  const inReal = new Set(real.flat());
  const loose = c.docs.filter(d => !inReal.has(d.id) && (d.status === 'done' || d.status === 'queued' || d.status === 'failed')).map(d => d.id);

  const out: SplitGroup[] = real.map((ids, n) => {
    const docs = ids.map(i => docOf.get(i)!).filter(Boolean);
    const req = docs.map(d => d.extraction?.trace_request).find(r => r?.lot_code);
    const count = new Map<string, number>();
    for (const d of docs) for (const l of d.extraction?.lots ?? []) if (l.role !== 'raw_material' && l.role !== 'packaging' && l.role !== 'ingredient') count.set(l.code, (count.get(l.code) ?? 0) + 1);
    const lot = req?.lot_code ?? [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const product: string | undefined = req?.product ?? docs.flatMap(d => d.extraction?.lots ?? []).find(l => l.product && (!lot || alnum(l.code) === alnum(lot)))?.product
      ?? docs.flatMap(d => d.extraction?.lots ?? []).find(l => l.product)?.product ?? undefined;
    const fv = new Map<string, number>(); for (const d of docs) { const f = folderOf(d); if (f) fv.set(f, (fv.get(f) ?? 0) + 1); }
    const folder = [...fv.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    return { key: 'g' + n, docIds: ids, lot, product, folder, requests: docs.filter(d => d.extraction?.trace_request).length,
      label: [product, lot && 'lot ' + lot].filter(Boolean).join(' – ') || folder || `Group ${n + 1}` };
  }).sort((a, b) => b.docIds.length - a.docIds.length);
  if (loose.length) out.push({ key: 'loose', docIds: loose, label: 'Documents not linked to any group', requests: 0 });
  return out;
}

/** New traces from the groups, keeping every reading (no new AI cost). Parts are taken with their emails and zips. */
export function splitCase(c: CaseMeta, groups: SplitGroup[], keepLoose: boolean): CaseMeta[] {
  const partOf = new Map(c.parts.map(p => [p.id, p]));
  const now = new Date().toISOString();
  return groups.filter(g => g.key !== 'loose' || keepLoose).map(g => {
    const ids = new Set(g.docIds);
    // bring along the containers (email, zip) of each document, and every attachment of an email in the group
    for (const id of [...ids]) { let p = partOf.get(id)?.parentId; while (p) { ids.add(p); p = partOf.get(p)?.parentId; } }
    for (const p of c.parts) if (p.parentId && ids.has(p.parentId) && partOf.get(p.parentId)?.kind === 'email') ids.add(p.id);
    const docs = c.docs.filter(d => ids.has(d.id));
    return {
      ...c, id: crypto.randomUUID(), created: now,
      name: g.key === 'loose' ? `${c.name} – unlinked documents` : g.label, autoName: g.key !== 'loose',
      lot: g.lot ?? '', aliases: [], bbe: undefined, requestedAt: undefined,
      parts: c.parts.filter(p => ids.has(p.id)), docs, status: 'ready',
      aiReview: undefined, kdeAi: undefined, findingStates: undefined, kdeEdits: undefined, userEvents: undefined, kdeDecisions: undefined, reportEdits: undefined,
      splitFrom: c.name, splitDismissed: true,
    } as CaseMeta;
  });
}
