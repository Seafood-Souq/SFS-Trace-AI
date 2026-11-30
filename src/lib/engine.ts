// Trace engine: records -> links -> forward/backward trace -> shipments and stages. Plain code, no AI.
import type { CaseMeta, Doc, Extraction, Ident, Part, Rec, RefKind, Stage, XRef, XSheetTable, EventType, RowField, KdeEntry } from './types';
import { STAGE_ORDER } from './types';
import { alnum, variants, fold, isContainer, lotMatches, isoDate, num, uomGroup, dateOnly } from './normalize';
import { cellText } from './sheets';

const SHIP_KINDS: RefKind[] = ['container', 'seal', 'bol', 'po', 'packing_list', 'trip', 'advice', 'grn'];
const UNIT_KINDS: RefKind[] = ['pallet', 'sscc'];
const ORDER_KINDS: RefKind[] = ['so', 'customer_order', 'delivery_note', 'invoice'];

/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

const ident = (kind: RefKind, value: any): Ident | null => {
  const v = cellText(value);
  if (!v || v.length < 3) return null;
  const n = alnum(v);
  if (n.length < 4 && kind !== 'seal') return null;
  if (/^0+$/.test(n) || !/\d/.test(n)) return null;          // identifiers carry digits ("Pallets", "TOTAL" are not)
  return { kind: kind === 'other' && isContainer(v) ? 'container' : kind, value: v, norm: n };
};

function stageForEvent(t: EventType | undefined, doc: Extraction): Stage {
  const dt = doc.doc_type;
  switch (t) {
    case 'harvest': case 'landing': return 'source';
    case 'receive':
      if (['raw_material_receipt', 'landing_record'].includes(dt)) return 'raw_receipt';
      if (dt === 'delivery_note_pod') return 'customer_delivery';
      if (['goods_receipt', 'warehouse_transactions'].includes(dt)) return 'warehouse_receipt';
      if ((doc.lots ?? []).some(l => l.role === 'raw_material')) return 'raw_receipt';
      return 'warehouse_receipt';
    case 'transform': case 'dispose': case 'sample': return 'production';
    case 'pack': return 'packing';
    case 'ship': return dt === 'bill_of_lading' ? 'transport' : 'factory_dispatch';
    case 'dispatch': return ['warehouse_transactions', 'goods_receipt', 'delivery_note_pod', 'sales_order', 'invoice'].includes(dt) ? 'warehouse_dispatch' : 'factory_dispatch';
    case 'store': return 'warehouse_stock';
    case 'deliver': return 'customer_delivery';
    default: return 'other';
  }
}
function stageForDoc(doc: Extraction): Stage {
  return ({
    packing_list: 'factory_dispatch', bill_of_lading: 'transport', goods_receipt: 'warehouse_receipt', warehouse_transactions: 'warehouse_stock',
    delivery_note_pod: 'customer_delivery', invoice: 'customer_delivery', sales_order: 'warehouse_dispatch', catch_certificate: 'source', landing_record: 'source',
    raw_material_receipt: 'raw_receipt', production_record: 'production', trace_workbook: 'factory_dispatch', movement_register: 'production',
    mass_balance: 'production', loading_record: 'factory_dispatch',
  } as Partial<Record<string, Stage>>)[doc.doc_type] ?? 'other';
}

const refIds = (refs?: XRef[]) => (refs ?? []).map(r => ident(r.kind, r.value)).filter(Boolean) as Ident[];
const lotList = (l?: { code?: string | null; quantity?: number | null; uom?: string | null }[]) =>
  (l ?? []).filter(x => x?.code && alnum(x.code).length >= 2).map(x => ({ code: String(x.code), norm: alnum(x.code!), qty: num(x.quantity), uom: x.uom ?? undefined }));

function dedupeIds(ids: Ident[]): Ident[] {
  const seen = new Set<string>(); const out: Ident[] = [];
  for (const i of ids) { const k = i.kind + ':' + i.norm; if (!seen.has(k)) { seen.add(k); out.push(i); } }
  return out;
}

/** Turn one document's extraction (plus its sheet rows) into records. */
export function docRecords(doc: Doc, part?: Part): Rec[] {
  const x = doc.extraction;
  if (!x) return [];
  const recs: Rec[] = [];
  let k = 0;
  const id = () => `${doc.id}:${k++}`;
  const docIds = refIds(x.refs);
  const docContainers = new Set(docIds.filter(i => i.kind === 'container').map(i => i.norm));
  // Doc-level shipment refs apply to every record only when the document covers one shipment
  const inherit = docContainers.size <= 1 ? docIds.filter(i => SHIP_KINDS.includes(i.kind) || ORDER_KINDS.includes(i.kind)) : [];
  const issuer = x.issuer ?? undefined;

  for (const e of x.events ?? []) {
    const ids = [...refIds(e.refs), ...inherit];
    const c = ident('container', e.container); if (c) ids.push(c);
    const s = ident('seal', e.seal); if (s) ids.push(s);
    recs.push({
      id: id(), docId: doc.id, src: 'event', stage: stageForEvent(e.type, x), event: e.type,
      date: isoDate(e.date), dateEnd: isoDate(e.date_end), party: e.location ?? e.from_party ?? issuer, counterparty: e.to_party ?? undefined,
      product: e.product ?? undefined, lots: lotList(e.lots), inputLots: lotList(e.input_lots), qty: num(e.quantity), uom: e.uom ?? undefined,
      ids: dedupeIds(ids), vessel: e.vessel ?? undefined, page: e.page ?? undefined, evidence: e.evidence ?? undefined,
    });
  }
  const docStage = stageForDoc(x);
  const evStage = recs.find(r => r.src === 'event' && r.stage !== 'other')?.stage;
  for (const u of x.units ?? []) {
    const ids = [...refIds(u.refs), ...inherit];
    const p = ident('pallet', u.id); if (p) ids.push(p);
    const ss = ident('sscc', u.sscc); if (ss) ids.push(ss);
    const c = ident('container', u.container); if (c) ids.push(c);
    let lots = lotList(u.lots);
    recs.push({
      id: id(), docId: doc.id, src: 'unit', stage: docStage !== 'other' ? docStage : (evStage ?? 'other'), lots, labelLot: u.label_lot ?? undefined,
      qty: num(u.quantity), uom: u.uom ?? undefined, bbe: isoDate(u.best_before), ids: dedupeIds(ids), note: u.note ?? undefined, page: u.page ?? undefined,
      party: issuer,
    });
  }
  for (const l of x.lots ?? []) {
    recs.push({
      id: id(), docId: doc.id, src: 'lot', stage: l.role === 'raw_material' ? 'raw_receipt' : 'other',
      lots: lotList([{ code: l.code, quantity: l.quantity, uom: l.uom }]), product: l.product ?? undefined, productCode: l.product_code ?? undefined,
      bbe: isoDate(l.best_before), prodDate: isoDate(l.production_date), qty: num(l.quantity), uom: l.uom ?? undefined,
      ids: dedupeIds([...(l.gtin ? [ident('gtin', l.gtin)!] : []), ...inherit].filter(Boolean)), page: l.page ?? undefined, note: l.note ?? undefined, party: l.owner ?? issuer,
    });
  }
  if (part?.sheets && x.sheet_tables?.length) recs.push(...sheetRecords(doc, part, x.sheet_tables, id));
  return recs;
}

/** Record type written in a row: SALE / DESP / ISSUE -> dispatch, REC / GRN / RECEIPT -> receive, IN STOCK / ON HAND -> stock. */
function rowEvent(v: string): EventType | undefined {
  const s = v.toLowerCase().trim();
  if (!s || s.length > 24) return undefined;
  if (/^(sale|sales|so|desp|despatch|dispatch|dispatched|issue|issued|out|outbound|ship|shipped|pick|picked|delivery|del)\b/.test(s)) return 'dispatch';
  if (/^(rec|recd|receipt|received|receiving|grn|in|inbound|putaway|put away|arrival)\b/.test(s) && !/^in stock/.test(s)) return 'receive';
  if (/^(in stock|on hand|stock|balance|soh|inventory)\b/.test(s)) return 'store';
  return undefined;
}

const FIELD_KIND: Partial<Record<RowField, RefKind>> = {
  pallet_id: 'pallet', customer_pallet_id: 'pallet', sscc: 'sscc', container: 'container', seal: 'seal', order_ref: 'so',
  customer_ref: 'customer_order', trip: 'trip', dispatch_note: 'delivery_note', packing_list: 'packing_list', po: 'po',
};

function sheetRecords(doc: Doc, part: Part, tables: XSheetTable[], id: () => string): Rec[] {
  const out: Rec[] = [];
  const norm = (s: any) => cellText(s).toLowerCase().replace(/\s+/g, ' ');
  for (const sheet of part.sheets ?? []) {
    const ts = tables.filter(t => norm(t.sheet) === norm(sheet.name));
    if (!ts.length) continue;
    // header signature per table, so repeated header rows switch to the right mapping
    const sigs = ts.map(t => {
      const hr = sheet.rows[t.header_row - 1] ?? [];
      const col: Partial<Record<RowField, number>> = {};
      for (const c of t.columns) {
        const h = norm(c.header);
        let i = hr.findIndex(v => norm(v) === h);
        if (i < 0) i = hr.findIndex(v => norm(v) && (norm(v).includes(h) || h.includes(norm(v))));
        if (i >= 0 && col[c.field] === undefined) col[c.field] = i;
      }
      return { t, col, sig: hr.map(norm).filter(Boolean).join('|') };
    }).filter(s => Object.keys(s.col).length >= 2);
    if (!sigs.length) continue;
    let active: typeof sigs[number] | null = null;
    sheet.rows.forEach((row, ri) => {
      const sig = row.map(norm).filter(Boolean).join('|');
      // a header row: the table declared at this row, else the table with the same headers declared nearest above
      // (warehouse exports often repeat identical headers for receipts, sales and stock)
      const same = sigs.filter(s => s.sig && s.sig === sig);
      const hit = sigs.find(s => s.t.header_row - 1 === ri)
        ?? same.filter(s => s.t.header_row - 1 <= ri).sort((a, b) => b.t.header_row - a.t.header_row)[0]
        ?? (same.length && active && same.includes(active) ? active : same[0]);
      if (hit) { active = hit; return; }
      if (!row.some(v => v !== null && v !== '')) return;
      // a header row that belongs to no mapped table ends the current table (its rows have other columns)
      const filled = row.filter(v => v !== null && v !== '');
      if (filled.length >= 4 && filled.every(v => typeof v === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(v) && !/^\d+([.,]\d+)?$/.test(v.trim()))) { active = null; return; }
      if (!active) return;
      const { t, col } = active;
      const get = (f: RowField) => (col[f] !== undefined ? row[col[f]!] : null);
      const qty = num(get('quantity'));
      const ids = (Object.keys(FIELD_KIND) as RowField[]).map(f => ident(FIELD_KIND[f]!, get(f))).filter(Boolean) as Ident[];
      const lotCell = cellText(get('lot'));
      if (!ids.length && qty === undefined && !lotCell) return;             // notes
      if (!ids.length && !lotCell && !cellText(get('date')) && !cellText(get('product')) && !cellText(get('product_code'))) return;   // a total under a column
      const firstText = cellText(row.find(v => v !== null && v !== '') ?? '');
      if (row.some(v => /^(sub)?totals?:?$|^grand total/i.test(cellText(v)))) return;   // totals rows
      if (!ids.length && /total|^\d+\s+(in|out)\b/i.test(firstText)) return;
      let event: EventType | undefined, stage: Stage = t.stage;
      const rt = norm(get('record_type'));
      const tv = rt && t.type_values?.length ? t.type_values.find(v => rt === norm(v.value) || rt.startsWith(norm(v.value))) : undefined;
      // record type from the mapping, else read from the row itself (a type column or the first text cell)
      event = tv?.event ?? rowEvent(rt || norm(row.find(v => typeof v === 'string' && v.trim()) ?? ''));
      if (!event && qty !== undefined && qty < 0 && ['warehouse_receipt', 'warehouse_stock'].includes(t.stage)) event = 'dispatch';
      if (event) {
        stage = event === 'receive' ? (t.stage === 'raw_receipt' ? 'raw_receipt' : 'warehouse_receipt')
          : (event === 'dispatch' || event === 'ship') ? (t.stage === 'factory_dispatch' ? 'factory_dispatch' : 'warehouse_dispatch')
          : event === 'store' ? 'warehouse_stock' : event === 'deliver' ? 'customer_delivery' : t.stage;
        if (t.stage === 'factory_dispatch' && event === 'receive') stage = t.stage;
      }
      const lotCode = lotCell || t.default_lot || '';
      const noteCell = cellText(get('note'));
      out.push({
        id: id(), docId: doc.id, src: 'row', stage, event,
        date: isoDate(get('date')), product: cellText(get('product')) || undefined, productCode: cellText(get('product_code')) || undefined,
        lots: lotCode ? [{ code: lotCode, norm: alnum(lotCode), qty, uom: cellText(get('uom')) || t.default_uom || undefined }] : [],
        qty: qty !== undefined && event === 'dispatch' ? Math.abs(qty) : qty, uom: cellText(get('uom')) || t.default_uom || undefined, bbe: isoDate(get('best_before')), prodDate: isoDate(get('production_date')),
        ids: dedupeIds(ids), party: t.party ?? undefined, counterparty: cellText(get('customer')) || cellText(get('supplier')) || undefined,
        note: noteCell || undefined, sheetRow: `${sheet.name}!${ri + 1}`,
      });
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Values typed by the user                                            */
/* ------------------------------------------------------------------ */

export const USER_DOC = 'user-entered';
const EVENT_OF: Partial<Record<Stage, EventType>> = {
  source: 'harvest', raw_receipt: 'receive', production: 'transform', packing: 'pack', factory_dispatch: 'ship', transport: 'ship',
  warehouse_receipt: 'receive', warehouse_stock: 'store', warehouse_dispatch: 'dispatch', customer_delivery: 'deliver',
};
const ENTRY_KIND: Partial<Record<keyof KdeEntry, RefKind>> = {
  container: 'container', seal: 'seal', pallet: 'pallet', sscc: 'sscc', po: 'po', so: 'so', grn: 'grn', delivery_note: 'delivery_note', reference: 'other',
};

/** Put typed values onto a record. Only fields the user filled change; the rest stay as read from the document. */
export function applyEntry(r: Rec, e: KdeEntry, meta: { by?: string; at: string; added?: boolean }) {
  const fields: (keyof KdeEntry)[] = [];
  const has = (k: keyof KdeEntry) => { const v = (e[k] ?? '').trim(); if (v) fields.push(k); return v; };
  const lot = has('lot');
  if (lot) r.lots = lot.split(/[,;]+/).map(x => x.trim()).filter(Boolean).map(code => ({ code, norm: alnum(code), qty: num(e.quantity), uom: e.unit || r.uom }));
  const v = (k: keyof KdeEntry) => has(k) || undefined;
  r.product = v('product') ?? r.product;
  const q = v('quantity'); if (q !== undefined && num(q) !== undefined) r.qty = num(q);
  r.uom = v('unit') ?? r.uom;
  r.party = v('location') ?? r.party;
  r.counterparty = v('counterparty') ?? r.counterparty;
  const d = v('date'); if (d) r.date = isoDate(d) ?? d;
  r.lotSource = v('lotSource') ?? r.lotSource;
  r.vessel = v('vessel') ?? r.vessel;
  for (const k of Object.keys(e) as (keyof KdeEntry)[]) if (k.startsWith('x:')) { const val = has(k); if (val) r.xk = { ...(r.xk ?? {}), [k]: val }; }
  const note = v('note'); if (note) r.note = [r.note, note].filter(Boolean).join(' · ');
  for (const [k, kind] of Object.entries(ENTRY_KIND) as [keyof KdeEntry, RefKind][]) {
    const val = has(k);
    if (!val) continue;
    // a typed value replaces the read value of the same kind
    r.ids = r.ids.filter(i => i.kind !== kind);
    for (const part of val.split(/[,;]+/).map(x => x.trim()).filter(Boolean)) { const id = ident(kind, part); if (id) r.ids.push(id); }
  }
  r.ids = dedupeIds(r.ids);
  if (fields.length || meta.added) r.user = { by: meta.by, at: meta.at, fields: [...new Set(fields)], added: meta.added };
}

/* ------------------------------------------------------------------ */
/* Model: records + indexes                                            */
/* ------------------------------------------------------------------ */

export interface Model {
  recs: Rec[];
  byId: Map<string, Rec>;
  tokenIndex: Map<string, Set<string>>;      // token -> rec ids
  typos: { a: string; b: string; recsA: string[]; recsB: string[] }[];
  docs: Map<string, Doc>;
  copies: Map<string, string>;               // documents counted once: copy id -> original id
}

export function buildModel(c: CaseMeta): Model {
  const docs = new Map(c.docs.map(d => [d.id, d]));
  const parts = new Map(c.parts.map(p => [p.id, p]));
  const recs: Rec[] = [];
  const copies = new Map<string, string>();        // doc id -> doc it duplicates
  const sig = new Map<string, string>();
  const nk = (d: Doc) => d.name.toLowerCase().replace(/\s*\(\d+\)(?=\.[a-z0-9]+$)/, '');
  for (const d of c.docs) {
    if (d.status !== 'done' || !d.extraction) continue;
    const k = nk(d) + '|' + d.extraction.doc_type + '|' + alnum(d.extraction.issuer ?? '');
    if (sig.has(k)) { copies.set(d.id, sig.get(k)!); continue; }
    sig.set(k, d.id);
    recs.push(...docRecords(d, parts.get(d.id)));
  }
  // values the user typed: corrections first, then whole events nobody sent a document for
  for (const r of recs) { const e = c.kdeEdits?.[r.id]; if (e) applyEntry(r, e, { by: e.by, at: e.at }); }
  if (c.userEvents?.length) {
    docs.set(USER_DOC, { id: USER_DOC, name: 'Entered by you', partKind: 'text', status: 'done', size: 0, mime: 'text/plain',
      extraction: { doc_type: 'other', title: 'Entered by you', issuer: c.completedBy, readable: 'yes', summary: 'Key data elements typed in SFS Trace.' } });
    for (const u of c.userEvents) {
      const r: Rec = { id: 'user:' + u.id, docId: USER_DOC, src: 'event', stage: u.stage, event: EVENT_OF[u.stage], cte: u.cte, lots: [], ids: [] };
      applyEntry(r, u.values, { by: u.by, at: u.at, added: true });
      recs.push(r);
    }
  }
  const byId = new Map(recs.map(r => [r.id, r]));
  const tokenIndex = new Map<string, Set<string>>();
  for (const r of recs) for (const i of r.ids) for (const v of variants(i.value)) {
    if (!tokenIndex.has(v)) tokenIndex.set(v, new Set());
    tokenIndex.get(v)!.add(r.id);
  }
  // Mistyped references: same token once confusable characters are folded (5N41540A vs SN41540A)
  const folded = new Map<string, Set<string>>();
  for (const t of tokenIndex.keys()) {
    if (t.length < 6 || !/[A-Z]/.test(t) || !/\d/.test(t)) continue;
    const f = fold(t);
    if (!folded.has(f)) folded.set(f, new Set());
    folded.get(f)!.add(t);
  }
  const typos: Model['typos'] = [];
  for (const set of folded.values()) {
    if (set.size < 2) continue;
    const [a, b] = [...set].sort((x, y) => (tokenIndex.get(y)!.size - tokenIndex.get(x)!.size));
    typos.push({ a, b, recsA: [...tokenIndex.get(a)!], recsB: [...tokenIndex.get(b)!] });
    // link them so the trace does not break on a typo
    for (const r of tokenIndex.get(b)!) tokenIndex.get(a)!.add(r);
    for (const r of tokenIndex.get(a)!) tokenIndex.get(b)!.add(r);
  }
  return { recs, byId, tokenIndex, typos, docs, copies };
}

/* ------------------------------------------------------------------ */
/* Trace                                                               */
/* ------------------------------------------------------------------ */

export type Level = 'lot' | 'shipment' | 'upstream';
export interface Hit { level: Level; via?: string; from?: string }

export interface Shipment {
  key: string;
  label: string;
  tokens: string[];
  containers: string[];
  seals: string[];
  refs: { kind: RefKind; value: string }[];
  recs: string[];
  docs: string[];
  stages: Partial<Record<Stage, StageQty>>;
  otherLots: string[];          // other lots that travelled in the same shipment
  lotLevel: boolean;            // some record in it names the lot
  bbes: { value: string; docId: string }[];
  orders: { order: string; qty?: number; uom?: string; date?: string; customer?: string; pod: boolean; podDocs: string[] }[];
  received?: number; dispatched?: number; onHand?: number; uom?: string;
}
export interface StageQty { qty?: number; lotQty?: number; uom?: string; lotUom?: string; docs: string[]; dateFrom?: string; dateTo?: string; level: Level; recs: string[]; byDoc: { docId: string; qty?: number; uom?: string; lotQty?: number; lotUom?: string }[] }

export interface Trace {
  targets: string[];            // lot codes (as written) treated as the lot
  matchedCodes: string[];       // codes as printed that matched
  derivedLots: string[];        // finished lots made from the target (when target is raw)
  upstreamLots: string[];
  hits: Map<string, Hit>;
  shipments: Shipment[];
  stages: { stage: Stage; qty?: number; lotQty?: number; uom?: string; lotUom?: string; level?: Level; docs: string[]; dateFrom?: string; dateTo?: string; shipments: number; recs: string[] }[];
  breakAt?: Stage;
  product?: string; productCode?: string; bbe?: string[]; prodDate?: string[];
  vessels: { name: string; docId: string; role: 'fishing' | 'cargo' }[];
}

/** Aliases suggested by the AI review: keep only codes used as lot codes, never product codes or GTINs. */
export function cleanAliases(m: Model, aliases: string[]): string[] {
  const productCodes = new Set<string>(), lotCodes = new Set<string>();
  for (const r of m.recs) { if (r.productCode) productCodes.add(alnum(r.productCode)); r.ids.filter(i => i.kind === 'gtin').forEach(i => productCodes.add(i.norm)); r.lots.forEach(l => lotCodes.add(l.norm)); }
  for (const d of m.docs.values()) for (const l of d.extraction?.lots ?? []) { if (l.product_code) productCodes.add(alnum(l.product_code)); if (l.gtin) productCodes.add(alnum(l.gtin)); }
  return aliases.filter(a => { const n = alnum(a); return n.length >= 3 && !productCodes.has(n) && lotCodes.has(n); });
}

export function runTrace(m: Model, lot: string, aliases: string[] = []): Trace {
  const targets = [...new Set([lot, ...aliases].map(s => String(s ?? '').trim()).filter(s => alnum(s).length >= 2))];
  const targetNorms = targets.map(alnum);
  const hits = new Map<string, Hit>();
  const matched = new Set<string>();
  const isTarget = (code: string) => lotMatches(code, targets);
  const derived = new Set<string>();

  // Seeds: records naming the lot. Transformations that consume it add the lots they make.
  for (const r of m.recs) {
    if (r.lots.some(l => isTarget(l.code))) { hits.set(r.id, { level: 'lot' }); r.lots.forEach(l => isTarget(l.code) && matched.add(l.code)); }
    if (r.inputLots?.some(l => isTarget(l.code))) for (const o of r.lots) if (!isTarget(o.code)) derived.add(o.norm);
  }
  if (derived.size) for (const r of m.recs) if (r.lots.some(l => derived.has(l.norm))) hits.set(r.id, { level: 'lot', via: 'made from the lot' });

  // Upstream: inputs of transformations that made the lot, up to 3 steps back
  const upstream = new Set<string>();
  let frontier = new Set(targets);
  for (let depth = 0; depth < 3 && frontier.size; depth++) {
    const next = new Set<string>();
    for (const r of m.recs) {
      if (!r.inputLots?.length) continue;
      if (r.lots.some(l => lotMatches(l.code, [...frontier]))) for (const i of r.inputLots) if (!upstream.has(i.norm) && !targetNorms.includes(i.norm)) { upstream.add(i.norm); next.add(i.norm); }
    }
    frontier = next;
  }
  // also raw lots listed next to the lot as raw_material in the same document (trace summaries)
  for (const r of m.recs) if (r.src === 'lot' && r.stage === 'raw_receipt' && [...hits.keys()].some(h => m.byId.get(h)?.docId === r.docId)) r.lots.forEach(l => upstream.add(l.norm));
  for (const r of m.recs) {
    if (hits.has(r.id)) continue;
    if (r.lots.some(l => upstream.has(l.norm))) hits.set(r.id, { level: 'upstream' });
  }
  // catch certificates referenced by upstream / lot records
  const certs = new Set<string>();
  for (const [rid] of hits) for (const i of m.byId.get(rid)!.ids) if (i.kind === 'catch_cert') certs.add(i.norm);
  for (const c of certs) for (const rid of m.tokenIndex.get(c) ?? []) if (!hits.has(rid)) hits.set(rid, { level: 'upstream', via: c });

  // Downstream: follow pallets, shipments and orders
  const queue = [...hits.keys()].filter(k => hits.get(k)!.level === 'lot');
  const otherLot = (r: Rec) => r.lots.length > 0 && !r.lots.some(l => isTarget(l.code) || derived.has(l.norm));
  while (queue.length) {
    const rid = queue.shift()!;
    const r = m.byId.get(rid)!, h = hits.get(rid)!;
    for (const i of r.ids) {
      const linkType = UNIT_KINDS.includes(i.kind) ? 'unit' : SHIP_KINDS.includes(i.kind) ? 'ship' : ORDER_KINDS.includes(i.kind) ? 'order' : null;
      if (!linkType) continue;
      for (const v of variants(i.value)) for (const oid of m.tokenIndex.get(v) ?? []) {
        if (hits.has(oid)) continue;
        const o = m.byId.get(oid)!;
        if (o.src === 'lot') continue;
        if (linkType === 'unit') {
          // same pallet: carries what the pallet carries (a different lot on it = mixed / relabelled pallet)
          hits.set(oid, { level: h.level, via: i.value, from: rid }); queue.push(oid);
        } else if (linkType === 'ship') {
          if (otherLot(o)) continue;                       // another lot in the same shipment
          hits.set(oid, { level: o.lots.length ? 'lot' : 'shipment', via: i.value, from: rid }); queue.push(oid);
        } else {
          // orders: only towards dispatch / delivery / invoices
          const late = ['warehouse_dispatch', 'customer_delivery'].includes(o.stage) || ['delivery_note_pod', 'invoice', 'sales_order'].includes(m.docs.get(o.docId)?.extraction?.doc_type ?? '');
          if (!late || otherLot(o)) continue;
          hits.set(oid, { level: h.level === 'lot' && o.lots.length ? 'lot' : 'shipment', via: i.value, from: rid }); queue.push(oid);
        }
      }
    }
  }

  const shipments = buildShipments(m, hits, isTarget, derived);
  const stages = buildStages(m, hits, shipments, isTarget, derived);
  const lotStages = stages.filter(s => s.recs.length);
  let breakAt: Stage | undefined;
  const firstLot = lotStages.findIndex(s => s.level === 'lot');
  if (firstLot >= 0) {
    const rest = lotStages.slice(firstLot);
    const i = rest.findIndex((s, k) => s.level === 'shipment' && !rest.slice(k + 1).some(x => x.level === 'lot'));
    if (i > 0) breakAt = rest[i].stage;
  }

  const mixedRec = (r: Rec) => r.lots.length > 1 || !!r.labelLot || /mix|relabel|labell?ed|rest pallet|merged/i.test(r.note ?? '');
  const lotRecs = [...hits].filter(([, h]) => h.level === 'lot').map(([k]) => m.byId.get(k)!).filter(r => !mixedRec(r) && r.lots.some(l => isTarget(l.code)));
  const pick = (f: (r: Rec) => string | undefined) => {
    const c = new Map<string, number>(); lotRecs.forEach(r => { const v = f(r); if (v) c.set(v, (c.get(v) ?? 0) + 1); });
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
  };
  const vessels: Trace['vessels'] = [];
  for (const r of m.recs) if (r.vessel) vessels.push({ name: r.vessel, docId: r.docId, role: r.event === 'harvest' || r.event === 'landing' ? 'fishing' : 'cargo' });
  for (const d of m.docs.values()) for (const kd of d.extraction?.kdes ?? []) if (/vessel|ship/i.test(kd.name) && kd.value) vessels.push({ name: kd.value, docId: d.id, role: /carrier|cargo|ship\b|voyage|mv\b/i.test(kd.name) ? 'cargo' : 'fishing' });

  return {
    targets, matchedCodes: [...matched], derivedLots: [...derived], upstreamLots: [...upstream], hits, shipments, stages, breakAt,
    product: pick(r => r.product)[0], productCode: pick(r => r.productCode)[0],
    bbe: pick(r => dateOnly(r.bbe)), prodDate: pick(r => dateOnly(r.prodDate)), vessels,
  };
}

/* ---- shipments: records joined by container / seal / PO / packing list / trip ---- */
function buildShipments(m: Model, hits: Map<string, Hit>, isTarget: (c: string) => boolean, derived: Set<string>): Shipment[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let p = parent.get(x) ?? x; if (p !== x) { p = find(p); parent.set(x, p); } return p; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  const inTrace = [...hits.keys()].map(k => m.byId.get(k)!).filter(r => hits.get(r.id)!.level !== 'upstream');
  const shipTok = (r: Rec) => r.ids.filter(i => SHIP_KINDS.includes(i.kind)).flatMap(i => variants(i.value).slice(0, 2));
  // typo pairs count as one token
  const canon = new Map<string, string>(); for (const t of m.typos) canon.set(t.b, t.a);
  const c = (t: string) => canon.get(t) ?? t;
  for (const r of inTrace) { const ts = shipTok(r).map(c); for (let i = 1; i < ts.length; i++) union(ts[0], ts[i]); }
  // pallets seen in more than one record bind their records' shipments too
  const groups = new Map<string, Rec[]>();
  for (const r of inTrace) {
    const ts = shipTok(r).map(c);
    let g: string;
    if (ts.length) g = find(ts[0]);
    else {
      const via = hits.get(r.id)?.from ? m.byId.get(hits.get(r.id)!.from!) : undefined;
      const vt = via ? shipTok(via).map(c) : [];
      const site = alnum(r.party ?? m.docs.get(r.docId)?.extraction?.issuer ?? '').slice(0, 12);
      g = vt.length ? find(vt[0]) : 'doc:' + (site || r.docId);
    }
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(r);
  }
  const productCodes = new Set<string>();
  for (const r of m.recs) { if (r.productCode) productCodes.add(alnum(r.productCode)); r.ids.filter(i => i.kind === 'gtin').forEach(i => productCodes.add(i.norm)); }
  for (const d of m.docs.values()) for (const l of d.extraction?.lots ?? []) { if (l.product_code) productCodes.add(alnum(l.product_code)); if (l.gtin) productCodes.add(alnum(l.gtin)); }
  const out: Shipment[] = [];
  for (const [key, recs] of groups) {
    const ids = recs.flatMap(r => r.ids);
    const containers = [...new Set(ids.filter(i => i.kind === 'container' && isContainer(i.value)).map(i => alnum(i.value)))];
    const seals = [...new Set(ids.filter(i => i.kind === 'seal').map(i => alnum(i.value)))];
    const refMap = new Map<string, { kind: RefKind; value: string }>();
    ids.filter(i => SHIP_KINDS.includes(i.kind) && i.kind !== 'container' && i.kind !== 'seal').forEach(i => refMap.set(i.kind + i.norm, { kind: i.kind, value: i.value }));
    const s: Shipment = {
      key, label: containers[0] ?? [...refMap.values()][0]?.value ?? (key.startsWith('doc:') ? (recs[0].party ?? m.docs.get(recs[0].docId)?.extraction?.issuer ?? 'Site records') : key),
      tokens: [], containers, seals, refs: [...refMap.values()], recs: recs.map(r => r.id), docs: [...new Set(recs.map(r => r.docId))], stages: {},
      otherLots: [], lotLevel: recs.some(r => hits.get(r.id)!.level === 'lot'), bbes: [], orders: [],
    };
    for (const r of recs) if (r.bbe && r.src !== 'lot') s.bbes.push({ value: dateOnly(r.bbe)!, docId: r.docId });
    // other lots travelling with it (same shipment tokens, not in trace)
    const toks = new Set(recs.flatMap(shipTok).map(c));
    for (const r of m.recs) {
      if (hits.has(r.id) || !r.lots.length) continue;
      if (!shipTok(r).map(c).some(t => toks.has(t))) continue;
      for (const l of r.lots) if (!isTarget(l.code) && !derived.has(l.norm)) s.otherLots.push(l.code);
    }
    // mixed units inside the trace also count
    for (const r of recs) for (const l of r.lots) if (!isTarget(l.code) && !derived.has(l.norm)) s.otherLots.push(l.code);
    s.otherLots = [...new Set(s.otherLots.map(x => x.trim()))]
      .filter(x => { const n = alnum(x); return n.length >= 3 && /[A-Z]/.test(n) && /\d/.test(n) && !/[,;]/.test(x) && !productCodes.has(n); })
      .filter((x, _, all) => !all.some(y => y !== x && lotMatches(y, [alnum(x)]) && y.length > x.length));
    for (const st of STAGE_ORDER) {
      const q = stageQty(m, recs.filter(r => r.stage === st), hits, isTarget, derived);
      if (q) s.stages[st] = q;
    }
    // warehouse position + orders
    const rec = s.stages.warehouse_receipt, dis = s.stages.warehouse_dispatch, stock = s.stages.warehouse_stock;
    s.uom = rec?.uom ?? dis?.uom;
    s.received = rec?.qty; s.dispatched = dis?.qty;
    s.onHand = stock && stock.uom === s.uom ? stock.qty : (s.received !== undefined ? s.received - (s.dispatched ?? 0) : undefined);
    const orders = new Map<string, Shipment['orders'][number] & { perDoc: Map<string, number> }>();
    for (const r of recs.filter(r => r.stage === 'warehouse_dispatch' || r.stage === 'customer_delivery')) {
      const o = r.ids.find(i => i.kind === 'so' || i.kind === 'customer_order' || i.kind === 'delivery_note');
      if (!o) continue;
      const k = variants(o.value).slice(-1)[0];
      const cur = orders.get(k) ?? { order: o.value, qty: 0, uom: r.uom, date: r.date, customer: r.counterparty, pod: false, podDocs: [], perDoc: new Map() };
      // the same order in two copies of an export must not add up: sum per document, keep the largest
      if (r.stage === 'warehouse_dispatch') { cur.perDoc.set(r.docId, (cur.perDoc.get(r.docId) ?? 0) + (r.qty ?? 0)); cur.qty = Math.max(...cur.perDoc.values()); }
      if (!cur.date || (r.date && r.date < cur.date)) cur.date = r.date;
      if (!cur.customer && r.counterparty) cur.customer = r.counterparty;
      orders.set(k, cur);
    }
    for (const [k, o] of orders) {
      const toks = new Set<string>([k, ...variants(o.order)]);
      for (const r of m.recs) {
        const dt = m.docs.get(r.docId)?.extraction?.doc_type;
        if (dt !== 'delivery_note_pod' && r.stage !== 'customer_delivery') continue;
        // a delivery the user confirmed counts as proof of delivery (marked as theirs)
        if (r.ids.some(i => variants(i.value).some(v => toks.has(v)))) { o.pod = o.pod || dt === 'delivery_note_pod' || (!!r.user?.added && r.stage === 'customer_delivery'); if (!o.podDocs.includes(r.docId)) o.podDocs.push(r.docId); }
      }
    }
    s.orders = [...orders.values()].map(({ perDoc, ...o }) => o).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    out.push(s);
  }
  return out.sort((a, b) => (firstDate(m, a) ?? '').localeCompare(firstDate(m, b) ?? ''));
}
const firstDate = (m: Model, s: Shipment) => s.recs.map(r => m.byId.get(r)!.date).filter(Boolean).sort()[0];

function stageQty(m: Model, recs: Rec[], hits: Map<string, Hit>, isTarget: (c: string) => boolean, derived: Set<string>): StageQty | undefined {
  if (!recs.length) return undefined;
  const isT = (code: string, norm: string) => isTarget(code) || derived.has(norm);
  const perDoc = new Map<string, { qty?: number; uom?: string; lotQty?: number; lotUom?: string }>();
  for (const docId of new Set(recs.map(r => r.docId))) {
    const dr = recs.filter(r => r.docId === docId && r.src !== 'lot');
    const ev = dr.filter(r => r.src === 'event' && r.qty !== undefined);
    const base = ev.length ? ev : dr.filter(r => r.qty !== undefined);
    let qty: number | undefined, uom: string | undefined, lotQty: number | undefined, lotUom: string | undefined;
    for (const r of base) { if (r.qty === undefined) continue; if (uom && uomGroup(r.uom) !== uomGroup(uom)) continue; qty = (qty ?? 0) + r.qty; uom = uom ?? r.uom; }
    for (const r of (ev.length ? ev : dr)) {
      for (const l of r.lots) if (isT(l.code, l.norm)) {
        const q = l.qty ?? (r.lots.length === 1 ? r.qty : undefined);
        const u = l.uom ?? r.uom;
        if (q === undefined || (lotUom && uomGroup(u) !== uomGroup(lotUom))) continue;
        lotQty = (lotQty ?? 0) + q; lotUom = lotUom ?? u;
      }
    }
    perDoc.set(docId, { qty, uom, lotQty, lotUom });
  }
  // same shipment described by several documents: take the largest, do not add
  let best: { qty?: number; uom?: string } = {}, bestLot: { lotQty?: number; lotUom?: string } = {};
  // from dispatch onwards trade units (cases) are the common language; at production / packing use the unit most documents give
  const early = ['source', 'raw_receipt', 'production', 'packing'].includes(recs[0].stage);
  const unitVotes = new Map<string, number>();
  for (const v of perDoc.values()) if (v.qty !== undefined) unitVotes.set(uomGroup(v.uom), (unitVotes.get(uomGroup(v.uom)) ?? 0) + 1);
  const topUnit = [...unitVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  for (const v of perDoc.values()) {
    if (v.qty === undefined) continue;
    const better = best.qty === undefined
      || (uomGroup(v.uom) === uomGroup(best.uom) && v.qty > best.qty)
      || (early ? (uomGroup(v.uom) === topUnit && uomGroup(best.uom) !== topUnit) : (uomGroup(best.uom) !== 'cases' && uomGroup(v.uom) === 'cases'));
    if (better) best = { qty: v.qty, uom: v.uom };
  }
  // lot quantity: same unit as the stage total wins (389 cases on the packing list beats 1,556 pouches in a register)
  const lots = [...perDoc.values()].filter(v => v.lotQty !== undefined);
  const sameUnit = lots.filter(v => best.uom && uomGroup(v.lotUom) === uomGroup(best.uom));
  for (const v of (sameUnit.length ? sameUnit : lots)) if (bestLot.lotQty === undefined || v.lotQty! > bestLot.lotQty) bestLot = { lotQty: v.lotQty, lotUom: v.lotUom };
  const dates = recs.map(r => r.date).filter(Boolean).sort() as string[];
  return {
    qty: best.qty, uom: best.uom, lotQty: bestLot.lotQty, lotUom: bestLot.lotUom, docs: [...perDoc.keys()], byDoc: [...perDoc].map(([docId, v]) => ({ docId, ...v })),
    dateFrom: dates[0], dateTo: dates[dates.length - 1], level: recs.some(r => hits.get(r.id)?.level === 'lot') ? 'lot' : 'shipment', recs: recs.map(r => r.id),
  };
}

function buildStages(m: Model, hits: Map<string, Hit>, ships: Shipment[], isTarget: (c: string) => boolean, derived: Set<string>): Trace['stages'] {
  const out: Trace['stages'] = [];
  const upstreamRecs = [...hits].filter(([, h]) => h.level === 'upstream').map(([k]) => m.byId.get(k)!);
  for (const st of STAGE_ORDER) {
    const shipQ = ships.map(s => s.stages[st]).filter(Boolean) as StageQty[];
    const siteQ = ships.filter(s => s.key.startsWith('doc:')).map(s => s.stages[st]).filter(Boolean) as StageQty[];
    let recs = shipQ.flatMap(q => q.recs);
    let docs = [...new Set(shipQ.flatMap(q => q.docs))];
    let qty: number | undefined, uom: string | undefined, lotQty: number | undefined, lotUom: string | undefined;
    for (const q of shipQ) {
      const site = siteQ.includes(q);
      if (q.qty !== undefined && (!uom || uomGroup(q.uom) === uomGroup(uom))) { qty = site ? Math.max(qty ?? 0, q.qty) : (qty ?? 0) + q.qty; uom = uom ?? q.uom; }
      if (q.lotQty !== undefined && (!lotUom || uomGroup(q.lotUom) === uomGroup(lotUom))) { lotQty = site ? Math.max(lotQty ?? 0, q.lotQty) : (lotQty ?? 0) + q.lotQty; lotUom = lotUom ?? q.lotUom; }
    }
    if (lotQty !== undefined && qty !== undefined && uomGroup(lotUom) === uomGroup(uom) && lotQty > qty) qty = lotQty;
    let level: Level | undefined = shipQ.length ? (shipQ.some(q => q.level === 'lot') ? 'lot' : 'shipment') : undefined;
    // upstream stages (source, raw receipt) come from upstream records
    const up = upstreamRecs.filter(r => r.stage === st && r.src !== 'lot');
    if (up.length) { recs = [...recs, ...up.map(r => r.id)]; docs = [...new Set([...docs, ...up.map(r => r.docId)])]; level = level ?? 'upstream'; }
    const dates = recs.map(r => m.byId.get(r)!.date).filter(Boolean).sort() as string[];
    out.push({ stage: st, qty, uom, lotQty, lotUom, level, docs, dateFrom: dates[0], dateTo: dates[dates.length - 1], shipments: shipQ.length, recs });
  }
  return out;
}
