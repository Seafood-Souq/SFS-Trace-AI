// Filing an upload as a shipment, before any AI: three rules applied to the files.
//  1. Internal "Do not send" folders: read for the trace, never shared with a supplier or attached to a request.
//  2. The same document in two formats (report.docx and report.pdf): read once, the other is tagged a duplicate.
//  3. Re-upload detection: the same files were filed or traced before.
import type { CaseMeta, Doc, Part } from './types';

/** Folder names that mean "keep this to ourselves". */
export const INTERNAL = /(^|\/)\s*(do\s*not\s*send|don'?t\s*send|not\s*to\s*(be\s*)?sen[dt]|internal(\s*only)?|confidential|private|not\s*for\s*(the\s*)?(supplier|customer|client)s?|keep\s*internal|dns)\s*(\/|$)/i;
export const isInternal = (path?: string) => !!path && INTERNAL.test(path.replace(/\\/g, '/'));

/** Which format to read when the same document comes twice: typed text first (cheaper and exact). */
const PREF: Record<string, number> = { sheet: 0, docx: 1, email: 2, text: 3, pdf: 4, image: 5 };
const base = (n: string) => n.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/\s*\(\d+\)$/, '').replace(/[\s_-]+(final|signed|copy|scan(ned)?)$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
const extOf = (n: string) => (n.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');

export interface FilingResult { docs: Doc[]; internal: number; sameFormat: number; copies: number }

/** Apply rules 1 and 2 to freshly made docs (docsFor already handles byte-identical copies). */
export function applyFilingRules(docs: Doc[], parts: Part[]): FilingResult {
  const pk = new Map(parts.map(p => [p.id, p]));
  let internal = 0, sameFormat = 0;
  const out = docs.map(d => {
    const p = pk.get(d.id);
    const parentPath = d.parentId ? pk.get(d.parentId)?.path : undefined;
    if (isInternal(d.path) || isInternal(parentPath) || (d.parentId && docs.find(x => x.id === d.parentId)?.internal)) { internal++; return { ...d, internal: true }; }
    return p ? d : d;
  });
  // same base name in the same folder, different format: keep the preferred one
  const groups = new Map<string, Doc[]>();
  for (const d of out) {
    if (d.status !== 'queued' || d.parentId) continue;
    const b = base(d.name); if (b.length < 3) continue;
    const k = (d.path ?? '') + '|' + b;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  for (const g of groups.values()) {
    if (g.length < 2 || new Set(g.map(d => extOf(d.name))).size < 2) continue;
    const keep = [...g].sort((a, b) => (PREF[a.partKind] ?? 9) - (PREF[b.partKind] ?? 9))[0];
    for (const d of g) if (d !== keep && extOf(d.name) !== extOf(keep.name)) {
      const i = out.indexOf(d);
      out[i] = { ...d, status: 'skipped', sameAs: keep.id, note: `Same document as ${keep.name} (.${extOf(keep.name)}), read once. Use "Read anyway" if the two differ.` };
      sameFormat++;
    }
  }
  const copies = out.filter(d => d.status === 'skipped' && /^(Same file as|Another copy of)/.test(d.note ?? '')).length;
  return { docs: out, internal, sameFormat, copies };
}

/** Rule 3: an earlier shipment or trace that holds most of these files (by content). */
export function tracedBefore(parts: Part[], others: CaseMeta[]): CaseMeta | undefined {
  const mine = new Set(parts.filter(p => p.hash && p.size > 0 && !p.parentId).map(p => p.hash!));
  if (!mine.size) return undefined;
  let best: { c: CaseMeta; n: number } | undefined;
  for (const c of others) {
    const theirs = new Set(c.parts.map(p => p.hash).filter(Boolean));
    let n = 0; for (const h of mine) if (theirs.has(h)) n++;
    if (n / mine.size >= 0.6 && (!best || n > best.n)) best = { c, n };
  }
  return best?.c;
}

/** Shipment name when none is typed: the top folder, else the email subject, else the first file name. */
export function defaultShipmentName(files: { file: File; path: string }[]): string {
  if (!files.length) return '';
  const tops = [...new Set(files.map(f => f.path.split('/')[0]).filter(Boolean))];
  if (tops.length === 1) return tops[0];
  const f = files[0].file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').trim();
  return files.length > 1 ? `${f} + ${files.length - 1} more` : f;
}

/** Trace ID like WWF-0142: the company initials and a running number kept in this browser. */
export function nextTraceId(company: string | undefined, n: number): string {
  const ini = (company ?? '').replace(/\(.*?\)/g, '').split(/\s+/).filter(w => /^[A-Za-z]/.test(w)).map(w => w[0].toUpperCase()).join('').slice(0, 4) || 'SFS';
  return `${ini}-${String(n).padStart(4, '0')}`;
}
