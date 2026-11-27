// KDE table per Critical Tracking Event (FSMA 204 sortable spreadsheet), plus seafood KDEs (GDST).
import type { Rec, Stage } from './types';
import type { Model, Trace } from './engine';
import { dateOnly, fmtN, lotMatches } from './normalize';

export type Cte = 'Harvesting / catch' | 'Landing' | 'Receiving' | 'Transformation' | 'Initial packing' | 'Shipping' | 'Delivery';

export const KDE_COLUMNS = ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Ship-from / ship-to', 'Date', 'Reference document', 'Lot code source'] as const;
export type KdeCol = typeof KDE_COLUMNS[number];

export interface KdeRow { cte: Cte; stage: Stage; recId: string; docId: string; values: Partial<Record<KdeCol, string>>; extra: Record<string, string>; level: string }

const CTE_OF: Partial<Record<Stage, Cte>> = {
  source: 'Harvesting / catch', raw_receipt: 'Receiving', production: 'Transformation', packing: 'Initial packing', factory_dispatch: 'Shipping',
  transport: 'Shipping', warehouse_receipt: 'Receiving', warehouse_dispatch: 'Shipping', customer_delivery: 'Delivery',
};
// Which columns FSMA 204 expects for each event
export const REQUIRED: Record<Cte, KdeCol[]> = {
  'Harvesting / catch': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Date', 'Reference document'],
  'Landing': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Date', 'Reference document'],
  'Receiving': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Ship-from / ship-to', 'Date', 'Reference document', 'Lot code source'],
  'Transformation': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Date', 'Reference document'],
  'Initial packing': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Date', 'Reference document', 'Lot code source'],
  'Shipping': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Ship-from / ship-to', 'Date', 'Reference document', 'Lot code source'],
  'Delivery': ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Ship-from / ship-to', 'Date', 'Reference document'],
};

export function kdeRows(m: Model, t: Trace): KdeRow[] {
  const rows: KdeRow[] = [];
  // events first; sheet rows / units only for documents without an event at that stage
  const hit = [...t.hits.keys()].map(k => m.byId.get(k)!).filter(r => r.src !== 'lot');
  const evKey = new Set(hit.filter(r => r.src === 'event').map(r => r.docId + r.stage));
  const lotSource = t.prodDate?.length || t.product ? (m.recs.find(r => r.lots.some(l => lotMatches(l.code, t.targets)) && r.stage === 'production')?.party ?? '') : '';
  for (const r of hit) {
    if (r.src !== 'event' && evKey.has(r.docId + r.stage)) continue;
    const cte: Cte | undefined = r.event === 'landing' ? 'Landing' : CTE_OF[r.stage];
    if (!cte) continue;
    const d = m.docs.get(r.docId)!;
    const x = d.extraction!;
    const lot = r.lots.map(l => l.code).join(', ') || (t.hits.get(r.id)?.level === 'shipment' ? '' : '');
    const ref = [x.doc_type.replace(/_/g, ' '), ...r.ids.filter(i => ['po', 'so', 'bol', 'grn', 'delivery_note', 'packing_list', 'invoice', 'customer_order', 'trip', 'catch_cert'].includes(i.kind)).slice(0, 2).map(i => i.value)].join(' ');
    const extra: Record<string, string> = {};
    for (const i of r.ids) if (['container', 'seal', 'pallet', 'sscc'].includes(i.kind) && !extra[i.kind]) extra[i.kind] = i.value;
    if (r.vessel) extra.vessel = r.vessel;
    if (r.bbe) extra['best before'] = dateOnly(r.bbe)!;
    if (r.inputLots?.length) extra['input lots'] = r.inputLots.map(l => l.code).join(', ');
    rows.push({
      cte, stage: r.stage, recId: r.id, docId: r.docId, level: t.hits.get(r.id)?.level ?? '',
      values: {
        'Traceability lot code': lot, 'Product': r.product ?? t.product ?? '', 'Quantity': r.qty !== undefined ? fmtN(r.qty) : '', 'Unit': r.uom ?? '',
        'Location': r.party ?? x.issuer ?? '', 'Ship-from / ship-to': r.counterparty ?? '', 'Date': r.date ?? '', 'Reference document': ref,
        'Lot code source': lot ? (lotSource || x.issuer || '') : '',
      },
      extra,
    });
  }
  // seafood KDEs from any document in the trace
  return rows.sort((a, b) => (a.values.Date ?? '').localeCompare(b.values.Date ?? ''));
}

export function coverage(rows: KdeRow[]) {
  const by = new Map<Cte, { have: number; need: number; rows: number }>();
  for (const r of rows) {
    const req = REQUIRED[r.cte];
    const c = by.get(r.cte) ?? { have: 0, need: 0, rows: 0 };
    c.rows++; c.need += req.length; c.have += req.filter(k => (r.values[k] ?? '').trim()).length;
    by.set(r.cte, c);
  }
  const all = [...by.values()].reduce((a, c) => ({ have: a.have + c.have, need: a.need + c.need }), { have: 0, need: 0 });
  return { by, pct: all.need ? Math.round((all.have / all.need) * 100) : 0 };
}

export function seafoodKdes(m: Model, t: Trace) {
  const docs = new Set([...t.hits.keys()].map(k => m.byId.get(k)!.docId));
  const out: { name: string; value: string; docId: string }[] = [];
  for (const d of m.docs.values()) {
    if (!docs.has(d.id)) continue;
    for (const k of d.extraction?.kdes ?? []) out.push({ name: k.name, value: k.value, docId: d.id });
  }
  return out;
}

export function kdeCsv(rows: KdeRow[]): string {
  const extraKeys = [...new Set(rows.flatMap(r => Object.keys(r.extra)))];
  const head = ['Critical tracking event', ...KDE_COLUMNS, ...extraKeys, 'Link level', 'Source record'];
  const esc = (s: string) => (/[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return [head, ...rows.map(r => [r.cte, ...KDE_COLUMNS.map(k => r.values[k] ?? ''), ...extraKeys.map(k => r.extra[k] ?? ''), r.level, r.recId])]
    .map(l => l.map(x => esc(String(x))).join(',')).join('\r\n');
}

export type { Rec };
