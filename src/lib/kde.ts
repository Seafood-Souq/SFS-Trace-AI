// KDE table per Critical Tracking Event, in the layout of the standard that fits the commodity
// (GDST 1.2 for seafood, FSMA 204 otherwise; see standards.ts).
import type { KdeEntry, Rec, Stage } from './types';
import type { Model, Trace } from './engine';
import { USER_DOC } from './engine';
import { dateOnly, fmtDate, fmtN, lotMatches } from './normalize';
import { CARRIES, OBJECT_KEYS, gdstKey, type Std } from './standards';
import { CERT_CODE } from './evidence';

export type Cte = string;
export type KdeCol = string;

export interface KdeRow {
  cte: Cte; stage: Stage; recId: string; recIds: string[]; docId: string;
  values: Record<string, string>;        // by column key
  from: Record<string, string>;          // column key -> doc id, when the value comes from another linked document
  extra: Record<string, string>; level: string;
  entry: KdeEntry;                       // current values, for the edit form
  userCols: string[];                    // columns typed by the user
  added?: boolean; linked: boolean; by?: string; at?: string;
}

/** Values of standard-specific KDEs found in one document. */
function docKdes(m: Model, docId: string): Map<string, string> {
  const out = new Map<string, string>();
  const x = m.docs.get(docId)?.extraction;
  if (!x || x.doc_type === 'trace_report') return out;   // a submitted report is checked against the evidence, not used as evidence
  for (const k of x.kdes ?? []) {
    const key = gdstKey(k.name);
    if (key && k.value && !out.has(key)) out.set(key, k.value);
    const cc = (k.name + ' ' + k.value).match(CERT_CODE)?.[0];
    if (cc && !out.has('x:coc')) out.set('x:coc', cc);
  }
  const origin = x.parties?.find(p => (p.role === 'producer' || p.role === 'factory') && p.country)?.country;
  if (origin && !out.has('x:origin')) out.set('x:origin', origin);
  return out;
}

export function kdeRows(m: Model, t: Trace, std: Std): KdeRow[] {
  const rows: KdeRow[] = [];
  const hit = [...t.hits.keys()].map(k => m.byId.get(k)!).filter(r => r.src !== 'lot');
  const evKey = new Set(hit.filter(r => r.src === 'event').map(r => r.docId + r.stage));
  const lotSource = t.prodDate?.length || t.product ? (m.recs.find(r => r.lots.some(l => lotMatches(l.code, t.targets)) && r.stage === 'production')?.party ?? '') : '';
  const unlinked = m.recs.filter(r => r.docId === USER_DOC && !t.hits.has(r.id));
  // values documented anywhere in the trace, for fields that describe the catch or the product
  const linkedDocs = [...new Set(hit.map(r => r.docId))];
  const carried = new Map<string, { value: string; docId: string; source: boolean }>();
  const kdeCache = new Map<string, Map<string, string>>();
  const kdesOf = (d: string) => { if (!kdeCache.has(d)) kdeCache.set(d, docKdes(m, d)); return kdeCache.get(d)!; };
  for (const d of linkedDocs) {
    const isSource = hit.some(r => r.docId === d && r.stage === 'source');
    for (const [k, v] of kdesOf(d)) if (CARRIES.has(k) && (!carried.has(k) || (isSource && !carried.get(k)!.source))) carried.set(k, { value: v, docId: d, source: isSource });
  }
  const fishing = t.vessels.filter(v => v.role === 'fishing' && m.docs.get(v.docId)?.extraction?.doc_type !== 'trace_report');

  // spreadsheet rows (one per pallet line) are grouped into one event per document, step, container or order, and day
  const groups = new Map<string, Rec[]>();
  const order: Rec[] = [];
  for (const r of [...hit, ...unlinked]) {
    if (r.src !== 'event' && evKey.has(r.docId + r.stage)) continue;
    if (r.src !== 'row' && r.src !== 'unit') { order.push(r); continue; }
    const key = r.ids.find(i => (r.stage === 'warehouse_dispatch' || r.stage === 'customer_delivery') ? ['so', 'customer_order', 'delivery_note'].includes(i.kind) : ['container', 'trip', 'po', 'advice', 'packing_list'].includes(i.kind))?.norm ?? '';
    const g = [r.docId, r.stage, key, dateOnly(r.date) ?? '', r.lots.map(l => l.norm).join('+')].join('|');
    if (!groups.has(g)) { groups.set(g, []); order.push(r); }
    groups.get(g)!.push(r);
  }
  const membersOf = (r: Rec) => { for (const list of groups.values()) if (list[0] === r) return list; return [r]; };
  for (const r0 of order) {
    const members = membersOf(r0);
    const r: Rec = members.length === 1 ? r0 : {
      ...r0, qty: members.every(x => x.qty === undefined) ? undefined : members.reduce((a, x) => a + (x.qty ?? 0), 0),
      ids: [...new Map(members.flatMap(x => x.ids).map(i => [i.kind + i.norm, i])).values()],
      user: members.some(x => x.user) ? { ...(members.find(x => x.user)!.user!), fields: [...new Set(members.flatMap(x => x.user?.fields ?? []))] } : undefined,
    };
    const cte = std.cteOf(r);
    if (!cte) continue;
    const d = m.docs.get(r.docId)!;
    const x = d.extraction!;
    const lot = r.lots.map(l => l.code).join(', ');
    const idOf = (k: string) => { const v = r.ids.filter(i => i.kind === k).map(i => i.value); return v.length > 6 ? '' : v.join(', '); };
    const refIds = r.ids.filter(i => ['po', 'so', 'bol', 'grn', 'delivery_note', 'packing_list', 'invoice', 'customer_order', 'trip', 'catch_cert', 'other'].includes(i.kind));
    const ref = r.user?.fields.includes('reference') ? idOf('other') : [r.docId === USER_DOC ? '' : x.doc_type.replace(/_/g, ' '), ...refIds.slice(0, 2).map(i => i.value)].filter(Boolean).join(' ');
    const extra: Record<string, string> = {};
    for (const i of r.ids) if (['container', 'seal', 'pallet', 'sscc'].includes(i.kind) && !extra[i.kind]) extra[i.kind] = i.value;
    if (members.length > 1) { const pals = new Set(r.ids.filter(i => i.kind === 'pallet' || i.kind === 'sscc').map(i => i.norm)).size; delete extra.pallet; delete extra.sscc; extra.lines = `${members.length} lines${pals ? `, ${pals} pallets` : ''}`; }
    if (r.bbe) extra['best before'] = dateOnly(r.bbe)!;
    if (r.inputLots?.length) extra['input lots'] = r.inputLots.map(l => l.code).join(', ');

    const cols = std.cols(cte);
    const own = r.docId === USER_DOC ? new Map<string, string>() : kdesOf(r.docId);
    const isCatch = /Fishing|Landing|Transshipment|Farm harvest|Hatchery|Feed mill/.test(cte);
    const vessel = r.vessel ?? own.get('vessel') ?? (isCatch ? [...new Set(fishing.filter(v => v.docId === r.docId).map(v => v.name))].slice(0, 6).join(', ') : '');
    const core: Record<string, string> = {
      lot, product: r.product ?? t.product ?? '', quantity: r.qty !== undefined ? fmtN(r.qty) : '', unit: r.uom ?? '', location: r.party ?? x.issuer ?? '',
      counterparty: r.counterparty ?? '', date: r.date ?? '', reference: ref, lotSource: r.lotSource ?? (lot ? (lotSource || x.issuer || '') : ''), vessel,
      // the catch "location" is often a fishing area or port, not a company: no owner guessed there
      'x:owner': isCatch ? (own.get('x:owner') ?? '') : (r.party ?? (r.docId === USER_DOC ? '' : x.issuer ?? '')),
      'x:prodDate': [r.prodDate ? 'produced ' + fmtDate(dateOnly(r.prodDate)) : '', r.bbe ? 'best before ' + fmtDate(dateOnly(r.bbe)) : ''].filter(Boolean).join(', '),
    };
    if (!isCatch) delete extra.vessel; else if (r.vessel) extra.vessel = r.vessel;
    const values: Record<string, string> = {}, from: Record<string, string> = {};
    for (const c of cols) {
      const k = c.key as string;
      let v = r.xk?.[k] ?? core[k] ?? own.get(k) ?? '';
      if (!v && k === 'x:prodDate' && t.prodDate?.length && r.lots.some(l => lotMatches(l.code, t.targets))) v = 'produced ' + t.prodDate.map(p => fmtDate(p)).join(', ');
      if (!v && CARRIES.has(k) && (OBJECT_KEYS.has(k) || isCatch)) { const cv = carried.get(k); if (cv && cv.docId !== r.docId) { v = cv.value; from[k] = cv.docId; } }
      if (v) values[k] = v;
    }
    const userCols = cols.map(c => c.key as string).filter(k => r.user?.fields.includes(k as keyof KdeEntry));
    const entry: KdeEntry = {
      lot, product: r.product ?? '', quantity: r.qty !== undefined ? String(r.qty) : '', unit: r.uom ?? '', location: r.party ?? '', counterparty: r.counterparty ?? '',
      date: r.date ?? '', reference: r.user?.fields.includes('reference') ? idOf('other') : '', lotSource: r.lotSource ?? '',
      container: idOf('container'), seal: idOf('seal'), pallet: idOf('pallet'), sscc: idOf('sscc'), po: idOf('po'), so: idOf('so') || idOf('customer_order'),
      grn: idOf('grn'), delivery_note: idOf('delivery_note'), vessel: r.vessel ?? '', note: '',
    };
    // standard fields start from what the document says (not inherited values), so an untouched form saves nothing
    for (const c of cols) if ((c.key as string).startsWith('x:')) entry[c.key as `x:${string}`] = r.xk?.[c.key] ?? own.get(c.key) ?? (c.key === 'x:owner' || c.key === 'x:prodDate' ? core[c.key] : '');
    rows.push({ cte, stage: r.stage, recId: r.id, recIds: members.map(x => x.id), docId: r.docId, level: t.hits.get(r.id)?.level ?? '', values, from, extra, userCols,
      added: !!r.user?.added, linked: t.hits.has(r.id), by: r.user?.by, at: r.user?.at, entry });
  }
  return rows.sort((a, b) => (a.values.date ?? '').localeCompare(b.values.date ?? ''));
}

export const missingOf = (r: KdeRow, std: Std) => [...std.req(r.cte)].filter(k => !(r.values[k] ?? '').trim());

export function coverage(rows: KdeRow[], std: Std) {
  const by = new Map<Cte, { have: number; need: number; rows: number; missing: Map<string, number> }>();
  for (const r of rows) {
    const req = [...std.req(r.cte)];
    const c = by.get(r.cte) ?? { have: 0, need: 0, rows: 0, missing: new Map() };
    c.rows++; c.need += req.length;
    for (const k of req) if ((r.values[k] ?? '').trim()) c.have++; else c.missing.set(k, (c.missing.get(k) ?? 0) + 1);
    by.set(r.cte, c);
  }
  const all = [...by.values()].reduce((a, c) => ({ have: a.have + c.have, need: a.need + c.need }), { have: 0, need: 0 });
  return { by, pct: all.need ? Math.round((all.have / all.need) * 100) : 0 };
}
export const labelOf = (std: Std, cte: string, key: string) => std.cols(cte).find(c => c.key === key)?.label ?? key;

/** KDEs in the trace documents that the standard has no column for (temperatures, certificates…). */
export function otherKdes(m: Model, t: Trace, std: Std) {
  const docs = new Set([...t.hits.keys()].map(k => m.byId.get(k)!.docId));
  const known = new Set(std.ctes.flatMap(c => std.cols(c).map(x => x.key as string)));
  const out: { name: string; value: string; docId: string }[] = [];
  for (const d of m.docs.values()) {
    if (!docs.has(d.id)) continue;
    for (const k of d.extraction?.kdes ?? []) { const g = gdstKey(k.name); if (std.id !== 'fsma' && g && known.has(g)) continue; out.push({ name: k.name, value: k.value, docId: d.id }); }
  }
  return out;
}

export function kdeCsv(rows: KdeRow[], std: Std): string {
  const keys: { key: string; label: string }[] = [];
  for (const cte of std.ctes) for (const c of std.cols(cte)) if (!keys.some(k => k.key === c.key)) keys.push({ key: c.key, label: c.label });
  const extraKeys = [...new Set(rows.flatMap(r => Object.keys(r.extra)))];
  const head = ['Standard', 'Critical tracking event', ...keys.map(k => k.label), ...extraKeys, 'Missing required KDEs', 'Link level', 'Entered by user', 'Values from other documents', 'Source record'];
  const esc = (s: string) => (/[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return [head, ...rows.map(r => [std.name, r.cte, ...keys.map(k => std.cols(r.cte).some(c => c.key === k.key) ? r.values[k.key] ?? '' : 'n/a'), ...extraKeys.map(k => r.extra[k] ?? ''),
    missingOf(r, std).map(k => labelOf(std, r.cte, k)).join('; '), r.level || 'not linked',
    r.added ? `whole event (${r.by ?? 'user'}, ${r.at?.slice(0, 16).replace('T', ' ') ?? ''})` : r.userCols.length ? `${r.userCols.map(k => labelOf(std, r.cte, k)).join('; ')} (${r.by ?? 'user'})` : '',
    Object.keys(r.from).map(k => labelOf(std, r.cte, k)).join('; '), r.recId])]
    .map(l => l.map(x => esc(String(x))).join(',')).join('\r\n');
}

export type { Rec };

/** One line per event type: coverage and the required KDEs most often missing. */
export function kdeSummary(m: Model, t: Trace, std: Std): { text: string; gaps: { cte: string; pct: number; missing: string[] }[]; pct: number } {
  const rows = kdeRows(m, t, std).filter(r => r.linked);
  const cov = coverage(rows, std);
  const gaps = std.ctes.filter(k => cov.by.has(k)).map(cte => {
    const v = cov.by.get(cte)!;
    return { cte, pct: Math.round(v.have / v.need * 100), missing: [...v.missing.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => labelOf(std, cte, k)) };
  });
  const none = std.ctes.filter(k => !cov.by.has(k) && !/Transshipment|Hatchery|Feed mill|Landing/.test(k));
  const text = [`${std.name}: ${cov.pct}% of required KDEs found across ${rows.length} events.`,
    ...gaps.map(g => `${g.cte}: ${g.pct}%${g.missing.length ? `; missing ${g.missing.slice(0, 8).join(', ')}${g.missing.length > 8 ? '…' : ''}` : ''}`),
    ...(none.length ? [`No ${none.join(', ').toLowerCase()} event in the documents.`] : [])].join('\n');
  return { text, gaps, pct: cov.pct };
}
