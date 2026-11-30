// KDE table per Critical Tracking Event (FSMA 204 sortable spreadsheet), plus seafood KDEs (GDST).
import type { KdeEntry, Rec, Stage } from './types';
import type { Model, Trace } from './engine';
import { USER_DOC } from './engine';
import { dateOnly, fmtN, lotMatches } from './normalize';

export type Cte = 'Harvesting / catch' | 'Landing' | 'Receiving' | 'Transformation' | 'Initial packing' | 'Shipping' | 'Delivery';

export const KDE_COLUMNS = ['Traceability lot code', 'Product', 'Quantity', 'Unit', 'Location', 'Ship-from / ship-to', 'Date', 'Reference document', 'Lot code source'] as const;
export type KdeCol = typeof KDE_COLUMNS[number];

export interface KdeRow {
  cte: Cte; stage: Stage; recId: string; recIds: string[]; docId: string; values: Partial<Record<KdeCol, string>>; extra: Record<string, string>; level: string;
  entry: KdeEntry;                       // current values, for the edit form
  userCols: KdeCol[];                    // columns typed by the user
  added?: boolean;                       // whole event added by the user
  linked: boolean;                       // part of the trace
  by?: string; at?: string;
}
export const COL_KEY: Record<KdeCol, keyof KdeEntry> = {
  'Traceability lot code': 'lot', 'Product': 'product', 'Quantity': 'quantity', 'Unit': 'unit', 'Location': 'location',
  'Ship-from / ship-to': 'counterparty', 'Date': 'date', 'Reference document': 'reference', 'Lot code source': 'lotSource',
};
export const CTE_LIST: Cte[] = ['Harvesting / catch', 'Landing', 'Receiving', 'Transformation', 'Initial packing', 'Shipping', 'Delivery'];
/** Default step for an event the user adds under a CTE. */
export const STAGES_FOR: Record<Cte, Stage[]> = {
  'Harvesting / catch': ['source'], 'Landing': ['source'], 'Receiving': ['warehouse_receipt', 'raw_receipt'], 'Transformation': ['production'],
  'Initial packing': ['packing'], 'Shipping': ['factory_dispatch', 'transport', 'warehouse_dispatch'], 'Delivery': ['customer_delivery'],
};
export const cteOf = (stage: Stage, landing = false): Cte | undefined => (landing ? 'Landing' : CTE_OF[stage]);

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
  // events the user added that do not link to the trace yet are still listed, so they can be fixed
  const unlinked = m.recs.filter(r => r.docId === USER_DOC && !t.hits.has(r.id));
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
    const cte = cteOf(r.stage, r.event === 'landing');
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
    if (r.vessel) extra.vessel = r.vessel;
    if (r.bbe) extra['best before'] = dateOnly(r.bbe)!;
    if (r.inputLots?.length) extra['input lots'] = r.inputLots.map(l => l.code).join(', ');
    const values: Partial<Record<KdeCol, string>> = {
      'Traceability lot code': lot, 'Product': r.product ?? t.product ?? '', 'Quantity': r.qty !== undefined ? fmtN(r.qty) : '', 'Unit': r.uom ?? '',
      'Location': r.party ?? x.issuer ?? '', 'Ship-from / ship-to': r.counterparty ?? '', 'Date': r.date ?? '', 'Reference document': ref,
      'Lot code source': r.lotSource ?? (lot ? (lotSource || x.issuer || '') : ''),
    };
    const userCols = (Object.keys(COL_KEY) as KdeCol[]).filter(k => r.user?.fields.includes(COL_KEY[k]));
    rows.push({
      cte, stage: r.stage, recId: r.id, recIds: members.map(x => x.id), docId: r.docId, level: t.hits.get(r.id)?.level ?? '', values, extra, userCols,
      added: !!r.user?.added, linked: t.hits.has(r.id), by: r.user?.by, at: r.user?.at,
      entry: {
        lot, product: r.product ?? '', quantity: r.qty !== undefined ? String(r.qty) : '', unit: r.uom ?? '', location: r.party ?? '', counterparty: r.counterparty ?? '',
        date: r.date ?? '', reference: r.user?.fields.includes('reference') ? idOf('other') : '', lotSource: r.lotSource ?? '',
        container: idOf('container'), seal: idOf('seal'), pallet: idOf('pallet'), sscc: idOf('sscc'), po: idOf('po'), so: idOf('so') || idOf('customer_order'),
        grn: idOf('grn'), delivery_note: idOf('delivery_note'), vessel: r.vessel ?? '', note: '',
      },
    });
  }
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
  const head = ['Critical tracking event', ...KDE_COLUMNS, ...extraKeys, 'Link level', 'Entered by user', 'Source record'];
  const esc = (s: string) => (/[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return [head, ...rows.map(r => [r.cte, ...KDE_COLUMNS.map(k => r.values[k] ?? ''), ...extraKeys.map(k => r.extra[k] ?? ''), r.level || 'not linked',
    r.added ? `whole event (${r.by ?? 'user'}, ${r.at?.slice(0, 16).replace('T', ' ') ?? ''})` : r.userCols.length ? `${r.userCols.join('; ')} (${r.by ?? 'user'})` : '', r.recId])]
    .map(l => l.map(x => esc(String(x))).join(',')).join('\r\n');
}

export type { Rec };
