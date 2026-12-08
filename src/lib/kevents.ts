// Key data elements as real events. Documents describe the same event several times, in different words and
// sometimes about a different thing (a catch certificate describes the canned export, a bill of lading the cargo ship).
// This module gathers every candidate value for each KDE with its source, applies rules that know what makes sense
// at each event, picks the best value, and flags what needs a person to confirm. An AI check can refine the picks
// (ai_kde review), but never brings back a value the rules rejected.
import type { CaseMeta, KdeEntry, Rec, Stage } from './types';
import type { Model, Trace } from './engine';
import { USER_DOC } from './engine';
import { alnum, dateOnly, fmtDate, fmtN, isoDate, lotMatches, uomGroup } from './normalize';
import { CARRIES, OBJECT_KEYS, gdstKey, type Std } from './standards';
import { CERT_CODE } from './evidence';

export type KStatus = 'ok' | 'doubt' | 'missing' | 'user' | 'na';
export type Src = 'user' | 'record' | 'doc' | 'linked' | 'issuer' | 'ai' | 'rule' | 'profile';
export interface Cand { value: string; unit?: string; docId?: string; src: Src; score: number; why?: string }
export interface KVal {
  key: string; label: string; required: boolean; status: KStatus;
  value?: string; unit?: string; docId?: string; src?: Src; why?: string;
  alts: Cand[];        // other values the documents give (not used)
  rejected: Cand[];    // values the rules threw out, with the reason
  aiNote?: string;
}
export interface KLine { id: string; label: string; recIds: string[]; docIds: string[]; vals: Record<string, KVal> }
export interface KEvent {
  id: string; cte: string; stage: Stage; group: string; title: string; party?: string; dateFrom?: string; dateTo?: string;
  docIds: string[]; recIds: string[]; level: string; linked: boolean; added: boolean;
  vals: Record<string, KVal>; lineKeys: string[]; lines: KLine[];
  have: number; need: number; doubts: number; aiNote?: string;
}
export interface KDecision { value: string; unit?: string; by?: string; at: string }   // confirmed or chosen by a person
export interface AiKdeItem { event: string; line?: string; key: string; value?: string; status: 'ok' | 'doubt' | 'missing'; why?: string; doc?: string }
export interface AiKdeReview { at: string; model?: string; usage?: any; sig: string; items: AiKdeItem[]; notes?: { event: string; note: string }[]; error?: string }

/* ---------------- what makes sense where ---------------- */
const CATCH = /^(Fishing|Landing|Transshipment|Farm harvest|Hatchery|Feed mill|Harvesting|Cooling)$/;   // raw product, before any processing
const SEA = /^(Fishing|Landing|Transshipment|Farm harvest|Hatchery|Feed mill)$/;                       // seafood catch events only
const PROCESSED = /\bcann(ed)?\b|\btinn?(ed)?\b|\bcans?\b|preserv|prepared|in (brine|oil|olive oil|sunflower oil|water|spring water|sauce)|pouch|retort|cooked|smoked|\bchunks?\b|flake|\bHS\s*16\d{2}|1604\d*|ready.?meal|sauce/i;
const PACK_UNIT = /^(cases?|cartons?|ctns?|pouch(es)?|tins?|cans?|trays?|boxes|packs?|units?|pcs|pieces|jars?|bottles?)$/i;
const AUTHORITY = /ministry|authority|department|government|agency|bureau|customs|inspectorate|council|commission|directorate|certif|registry|regulator|office of|competent/i;
const SEA_AREA = /^\s*(FAO\b|FAO\s*area|area\s*\d|eez|rfmo|ocean|sea\b|subarea|\d{2}(\.\d+)*\s*$)/i;
const SOURCE_DOCS = new Set(['catch_certificate', 'landing_record']);
const VESSEL_KEYS = new Set(['vessel', 'x:vesselReg', 'x:vesselId', 'x:vesselFlag', 'x:vms', 'x:coords', 'x:tripDates', 'x:fishingAuth', 'x:vesselLink']);
const LINE_KEYS = (cte: string): string[] => CATCH.test(cte) ? ['vessel', 'x:vesselReg', 'x:vesselId', 'x:vesselFlag', 'x:fishingAuth', 'x:vms', 'x:coords', 'x:vesselLink', 'lot', 'quantity', 'date', 'x:tripDates']
  : /Processing|Transformation|Initial packing/.test(cte) ? ['lot', 'quantity', 'date', 'x:prodDate']
  : ['lot', 'quantity', 'date', 'counterparty', 'reference'];
const STAGE_GROUP: Partial<Record<Stage, string>> = { transport: 'factory_dispatch', packing: 'production' };

/* GDST master data: facts about the product, the fishery, a vessel or a company, recorded once and shared by every event */
export const PRODUCT_KEYS = new Set(['x:species', 'product', 'x:productForm', 'x:origin']);
export const FISHERY_KEYS = new Set(['x:catchArea', 'x:gear', 'x:prodMethod', 'x:harvestCert', 'x:fip', 'x:farmMethod', 'x:country']);
export const VESSEL_FACTS = ['x:vesselReg', 'x:vesselId', 'x:vesselFlag', 'x:fishingAuth', 'x:vms', 'x:coords', 'x:vesselLink'];
export const COMPANY_KEYS = new Set(['x:coc', 'x:welfare', 'x:license']);
export function scopeOf(key: string, catchEv: boolean, lineId: string, party?: string): string | undefined {
  if (key === 'x:productForm' || key === 'product') return catchEv ? 'product:raw' : 'product';
  if (PRODUCT_KEYS.has(key)) return 'product';
  if (FISHERY_KEYS.has(key)) return 'fishery';
  if (VESSEL_FACTS.includes(key)) return catchEv && lineId ? 'vessel:' + lineId : undefined;
  if (COMPANY_KEYS.has(key)) return catchEv ? 'fishery' : party ? 'co:' + partyKey(party) : undefined;
  return undefined;
}
export const isMaster = (key: string) => PRODUCT_KEYS.has(key) || FISHERY_KEYS.has(key) || VESSEL_FACTS.includes(key) || COMPANY_KEYS.has(key);

// species named by scientific name, common name or code: compare the distinctive words ("skipjack", "katsuwonus pelamis")
const SP_STOP = /^(tuna|fish|the|and|frozen|fresh|whole|raw|wild|caught|species|common|name|chunks?|loins?|brine|water|oil|msc|asc)$/i;
const species = (s: string) => new Set([...[...s.matchAll(/\b([A-Z][a-z]+ [a-z]{3,})\b/g)].map(x => x[1].toLowerCase()), ...s.toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4 && !SP_STOP.test(w))]);
/** Split a value that lists several items ("BAAKHIRAA, AILA, OIVAALI" / "P6237B-01-10-T; P12798-01-10-T"). */
export function splitList(s?: string): string[] {
  if (!s) return [];
  const parts = s.split(/\s*[,;\n|]\s*|\s+\/\s+|\s+&\s+|\s+and\s+/i).map(x => x.trim()).filter(Boolean);
  return parts.length >= 2 ? parts : [s.trim()];
}
/** Two values say the same thing (case, punctuation, a longer form of the same name, the same scientific name). */
export function same(a: string, b: string, key?: string): boolean {
  if (key === 'x:species') { const x = species(a), y = species(b); if (x.size && y.size) return [...x].some(v => y.has(v)); }
  if (key === 'date') return dateOnly(isoDate(a) ?? a) === dateOnly(isoDate(b) ?? b);
  const x = alnum(a), y = alnum(b);
  if (!x || !y) return x === y;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
}
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
export const partyKey = (s?: string) => alnum((s ?? '').replace(/\b(ltd|limited|nv|bv|plc|inc|llc|gmbh|sa|spa|pvt|private|co|company|pty|s\.a\.)\b\.?/gi, '')).slice(0, 12);

/* ---------------- build ---------------- */
export function buildEvents(c: CaseMeta, m: Model, t: Trace, std: Std, ai?: AiKdeReview, master?: Record<string, string>): KEvent[] {
  const hit = [...t.hits.keys()].map(k => m.byId.get(k)!).filter(r => r && r.src !== 'lot' && !m.copies.has(r.docId));
  const evKey = new Set(hit.filter(r => r.src === 'event').map(r => r.docId + r.stage));
  // a catch or landing record that names several vessels in one field becomes one record per vessel
  const vesselOrder = new Map<string, string[]>();
  const expand = (r: Rec): Rec[] => {
    if (!r.vessel || !(r.stage === 'source' || r.event === 'harvest' || r.event === 'landing')) return [r];
    const names = splitList(r.vessel);
    if (names.length < 2) return [r];
    if ((vesselOrder.get(r.docId)?.length ?? 0) < names.length) vesselOrder.set(r.docId, names.map(alnum));
    return names.map((n, i) => ({ ...r, id: `${r.id}#${i}`, vessel: n, qty: undefined, uom: undefined }));
  };
  const recs = [...hit, ...m.recs.filter(r => r.docId === USER_DOC && !t.hits.has(r.id))]
    .filter(r => r.src === 'event' || !evKey.has(r.docId + r.stage)).flatMap(expand);
  for (const r of m.recs) if (!t.hits.has(r.id)) expand(r);   // vessel order of every document
  const docOf = (id: string) => m.docs.get(id)?.extraction;
  const docProcessed = new Map<string, boolean>();
  const isProcessedDoc = (d: string) => {
    if (!docProcessed.has(d)) { const x = docOf(d); docProcessed.set(d, !!x && [x.title, ...(x.lots ?? []).map(l => l.product ?? ''), ...(x.kdes ?? []).filter(k => /product|form|description|commodity/i.test(k.name)).map(k => k.value)].some(s => PROCESSED.test(s ?? ''))); }
    return docProcessed.get(d)!;
  };
  // vessels named per document, to tell whether a document-wide vessel value can belong to one vessel
  const vesselsIn = new Map<string, Set<string>>();
  for (const r of m.recs) if (r.vessel && (r.event === 'harvest' || r.event === 'landing' || r.stage === 'source')) { if (!vesselsIn.has(r.docId)) vesselsIn.set(r.docId, new Set()); splitList(r.vessel).forEach(v => vesselsIn.get(r.docId)!.add(alnum(v))); }
  /** A vessel value given as a list on a document that lists its vessels: take the one at this vessel's position. */
  const forVessel = (v: string, d: string, vessel?: string): { value: string; why?: string; score: number } => {
    const parts = splitList(v), order = vesselOrder.get(d), n = vesselsIn.get(d)?.size ?? 0;
    if (parts.length >= 2) {
      const i = vessel && order ? order.indexOf(alnum(vessel)) : -1;
      if (order && i >= 0 && parts.length === order.length) return { value: parts[i], why: 'matched to this vessel by its position in the document\'s vessel list', score: 4 };
      return { value: v, why: `the document lists ${parts.length} values for ${n || 'several'} vessels; not clear which one belongs to this vessel`, score: 1 };
    }
    if (n > 1) return { value: v, why: `stated once for the ${n} vessels on the document`, score: 3 };
    return { value: v, score: 4 };
  };
  const cargo = new Set(t.vessels.filter(v => v.role === 'cargo').map(v => alnum(v.name)));
  const kdeCache = new Map<string, Map<string, string>>();
  const docKdes = (d: string) => {
    if (kdeCache.has(d)) return kdeCache.get(d)!;
    const out = new Map<string, string>(); const x = docOf(d);
    if (x && x.doc_type !== 'trace_report') {
      for (const k of x.kdes ?? []) { const g = gdstKey(k.name); if (g && k.value && !out.has(g)) out.set(g, k.value); const cc = (k.name + ' ' + k.value).match(CERT_CODE)?.[0]; if (cc && !out.has('x:coc')) out.set('x:coc', cc); }
      const origin = x.parties?.find(p => (p.role === 'producer' || p.role === 'factory') && p.country)?.country; if (origin && !out.has('x:origin')) out.set('x:origin', origin);
    }
    kdeCache.set(d, out); return out;
  };
  const linkedDocs = [...new Set(hit.map(r => r.docId))].filter(d => docOf(d)?.doc_type !== 'trace_report');
  const sourceDocs = new Set(linkedDocs.filter(d => SOURCE_DOCS.has(docOf(d)?.doc_type ?? '') || hit.some(r => r.docId === d && r.stage === 'source')));
  const prodDates = (t.prodDate ?? []).sort();
  const tlcSource = m.recs.find(r => (r.stage === 'production' || r.stage === 'packing') && r.party && r.lots.some(l => lotMatches(l.code, t.targets)))?.party;

  /* group records into real events, and each event into lines (vessel, order, day, lot) */
  type G = { cte: string; stage: Stage; group: string; anchor: string; recs: Rec[] };
  const groups = new Map<string, G>();
  for (const r of recs) {
    const cte = std.cteOf(r); if (!cte) continue;
    const g = STAGE_GROUP[r.stage] ?? r.stage;
    const cont = r.ids.find(i => i.kind === 'container')?.norm;
    const anchor = r.docId === USER_DOC && !cont ? 'user:' + r.id
      : CATCH.test(cte) ? 'catch:' + r.docId
      : g === 'production' ? 'prod:' + partyKey(r.party ?? docOf(r.docId)?.issuer ?? '')
      : cont ? 'c:' + cont
      : g === 'warehouse_dispatch' || g === 'customer_delivery' ? 'p:' + partyKey(r.party) + (g === 'customer_delivery' ? '|' + partyKey(r.counterparty) : '')
      : 'd:' + r.docId;
    const k = `${cte}|${g}|${anchor}`;
    if (!groups.has(k)) groups.set(k, { cte, stage: g as Stage, group: g, anchor, recs: [] });
    groups.get(k)!.recs.push(r);
  }

  const events: KEvent[] = [];
  for (const [gk, g] of groups) {
    const id = hash(gk);
    const cte = g.cte, catchEv = CATCH.test(cte), cols = std.cols(cte), req = std.req(cte);
    const lineKeys = LINE_KEYS(cte).filter(k => k === 'quantity' || cols.some(c => c.key === k));
    const lineKeyOf = (r: Rec) => catchEv ? (r.vessel ? alnum(r.vessel) : dateOnly(r.date) ?? '')
      : g.group === 'production' ? r.lots.map(l => l.norm).sort().join('+')
      : g.group === 'warehouse_dispatch' || g.group === 'customer_delivery' ? (r.ids.find(i => ['so', 'customer_order', 'delivery_note'].includes(i.kind))?.norm ?? dateOnly(r.date) ?? '')
      : g.group === 'warehouse_receipt' || g.group === 'raw_receipt' ? (dateOnly(r.date) ?? '')
      : '';
    const lineMap = new Map<string, Rec[]>();
    for (const r of g.recs) { const lk = lineKeyOf(r); if (!lineMap.has(lk)) lineMap.set(lk, []); lineMap.get(lk)!.push(r); }
    // a line with no key of its own (e.g. a summary record) joins the only other line when there is one
    if (lineMap.size === 2 && lineMap.has('')) { const other = [...lineMap.keys()].find(k => k)!; lineMap.get(other)!.push(...lineMap.get('')!); lineMap.delete(''); }

    const party = mostCommon(g.recs.map(r => r.stage === 'customer_delivery' && /Receiving/.test(cte) ? r.counterparty ?? r.party : r.party).filter((p): p is string => !!p && !AUTHORITY.test(p) && !(catchEv && SEA_AREA.test(p))));
    const docIds = [...new Set(g.recs.map(r => r.docId))];

    /* candidates for one key from a set of records */
    const gather = (key: string, rs: Rec[], lineScope: boolean): { cands: Cand[]; rejected: Cand[]; forced?: { status: KStatus; why: string } } => {
      const cands: Cand[] = [], rejected: Cand[] = [];
      let forced: { status: KStatus; why: string } | undefined;
      const add = (cd: Cand) => {
        const why = reject(key, cd, cte, catchEv, cargo, docOf(cd.docId ?? '')?.doc_type);
        if (why) rejected.push({ ...cd, why }); else cands.push(cd);
      };
      // spreadsheet rows and pallets of one document are parts of one movement: add them up into one value per document
      if (key === 'quantity') {
        const parts = new Map<string, Rec[]>();
        for (const r of rs) if ((r.src === 'row' || r.src === 'unit') && r.qty !== undefined && !r.user?.fields.includes('quantity')) { const k = r.docId + '|' + (r.uom ?? ''); if (!parts.has(k)) parts.set(k, []); parts.get(k)!.push(r); }
        for (const [k, list] of parts) if (list.length > 1) { add({ value: fmtN(list.reduce((a, r) => a + (r.qty ?? 0), 0)), unit: list[0].uom, docId: list[0].docId, src: 'record', score: 5, why: `${list.length} lines added up` }); }
        rs = rs.filter(r => !(r.src === 'row' || r.src === 'unit') || r.user?.fields.includes('quantity') || (parts.get(r.docId + '|' + (r.uom ?? ''))?.length ?? 0) <= 1);
      }
      for (const r0 of rs) {
        // a delivery is received by the customer: the customer is where it happened, the sender is "received from"
        const r: Rec = r0.stage === 'customer_delivery' && /Receiving/.test(cte) && r0.counterparty && !r0.user?.fields.includes('location') ? { ...r0, party: r0.counterparty, counterparty: r0.party } : r0;
        const d = r.docId, typed = (k: string) => r.user?.fields.includes(k as keyof KdeEntry);
        const sc = (k: string) => typed(k) ? 100 : r.stage === 'transport' && g.recs.some(x => x.stage !== 'transport') ? 2 : 5;
        const sr = (k: string): Src => typed(k) ? 'user' : 'record';
        if (r.xk?.[key]) { cands.push({ value: r.xk[key], docId: d, src: 'user', score: 100 }); continue; }
        switch (key) {
          case 'lot': if (r.lots.length) add({ value: r.lots.map(l => l.code).join(', '), docId: d, src: sr('lot'), score: sc('lot') }); break;
          case 'product': if (r.product) add({ value: r.product, docId: d, src: sr('product'), score: sc('product') }); break;
          case 'quantity': if (r.qty !== undefined) add({ value: fmtN(r.qty), unit: r.uom, docId: d, src: sr('quantity'), score: sc('quantity') }); break;
          case 'date': if (r.date) add({ value: dateOnly(r.date)!, docId: d, src: sr('date'), score: sc('date') }); break;
          case 'location': if (r.party) add({ value: r.party, docId: d, src: sr('location'), score: sc('location') });
            else if (!catchEv && docOf(d)?.issuer && d !== USER_DOC) add({ value: docOf(d)!.issuer!, docId: d, src: 'issuer', score: 1, why: 'the company that issued the document' }); break;
          case 'counterparty': if (r.counterparty) add({ value: r.counterparty, docId: d, src: sr('counterparty'), score: sc('counterparty') }); break;
          case 'vessel': if (r.vessel && catchEv) add({ value: r.vessel, docId: d, src: sr('vessel'), score: sc('vessel') }); break;
          case 'x:owner': if (!catchEv && (r.party || docOf(d)?.issuer)) add({ value: r.party ?? docOf(d)!.issuer!, docId: d, src: r.party ? 'record' : 'issuer', score: r.party ? 3 : 1 }); break;
          case 'x:prodDate': { const v = [r.prodDate ? 'produced ' + fmtDate(dateOnly(r.prodDate)) : '', r.bbe ? 'best before ' + fmtDate(dateOnly(r.bbe)) : ''].filter(Boolean).join(', '); if (v) add({ value: v, docId: d, src: 'record', score: 5 }); break; }
          case 'reference': { const x = docOf(d); const ids = r.ids.filter(i => ['po', 'so', 'bol', 'grn', 'delivery_note', 'packing_list', 'invoice', 'customer_order', 'catch_cert'].includes(i.kind)).slice(0, 2).map(i => i.value);
            if (d !== USER_DOC) add({ value: [x?.doc_type.replace(/_/g, ' '), ...ids].filter(Boolean).join(' '), docId: d, src: 'record', score: 3 }); break; }
          case 'x:inputLots': if (r.inputLots?.length) add({ value: r.inputLots.map(l => l.code).join(', '), docId: d, src: 'record', score: 5 }); break;
          case 'lotSource': if (r.lotSource) add({ value: r.lotSource, docId: d, src: sr('lotSource'), score: sc('lotSource') }); break;
        }
      }
      // what the documents of this event state for the key
      const isVK = VESSEL_KEYS.has(key);
      if (!['lot', 'quantity', 'date', 'location', 'counterparty', 'reference', 'lotSource'].includes(key)) {
        for (const d of [...new Set(rs.map(r => r.docId))]) {
          const v = d === USER_DOC ? undefined : docKdes(d).get(key); if (!v) continue;
          if (isVK && key !== 'vessel' && lineScope) {
            const f = forVessel(v, d, rs[0]?.vessel);
            // one value stated for several vessels: fine for the flag, unclear for registrations, IDs and licences
            const unclear = (vesselsIn.get(d)?.size ?? 0) > 1 && splitList(v).length < 2 && key !== 'x:vesselFlag';
            add({ value: f.value, docId: d, src: 'doc', score: unclear ? 1 : f.score, why: unclear ? `the document names ${vesselsIn.get(d)!.size} vessels; not clear which one this belongs to` : f.why });
          } else add({ value: v, docId: d, src: 'doc', score: 4 });
        }
      }
      // values from other linked documents: only for what describes the catch or the product, and vessel data only from catch / landing documents
      if (!cands.length && CARRIES.has(key) && (OBJECT_KEYS.has(key) || catchEv)) {
        for (const d of linkedDocs) {
          if (docIds.includes(d)) continue;
          if (isVK && !sourceDocs.has(d)) continue;
          const v = docKdes(d).get(key); if (!v) continue;
          if (isVK && key !== 'vessel' && lineScope) {
            // another document's vessel data only applies to a vessel that document names
            if (!rs[0]?.vessel || !vesselsIn.get(d)?.has(alnum(rs[0].vessel))) continue;
            const f = forVessel(v, d, rs[0]?.vessel);
            const unclear = (vesselsIn.get(d)?.size ?? 0) > 1 && splitList(v).length < 2 && key !== 'x:vesselFlag';
            if (unclear || f.score === 1) { add({ value: f.value, docId: d, src: 'linked', score: 1, why: unclear ? 'the document names several vessels; not clear which one this belongs to' : f.why }); continue; }
            add({ value: f.value, docId: d, src: 'linked', score: 3, why: f.why }); continue;
          }
          add({ value: v, docId: d, src: 'linked', score: sourceDocs.has(d) ? 3 : 2 });
        }
      }
      // FSMA: the traceability lot code source is where the lot code was assigned, i.e. the site that made the lot
      if (key === 'lotSource' && !cands.length && tlcSource && rs.some(r => r.lots.some(l => lotMatches(l.code, t.targets))))
        cands.push({ value: tlcSource, src: 'linked', score: 2, why: 'the site that produced the lot and assigned its code' });
      if (key === 'product' && !cands.length && !catchEv && t.product) cands.push({ value: t.product, src: 'linked', score: 2, why: 'product of the traced lot' });
      if (key === 'x:prodDate' && !cands.length && prodDates.length && rs.some(r => r.lots.some(l => lotMatches(l.code, t.targets))))
        cands.push({ value: 'produced ' + prodDates.map(p => fmtDate(p)).join(', '), src: 'linked', score: 2 });
      // the linking ID at the catch: the catch certificate number when no lot was given
      if (key === 'lot' && catchEv && !cands.length) {
        const cc = rs.flatMap(r => r.ids.filter(i => i.kind === 'catch_cert' || i.kind === 'trip'))[0];
        if (cc) { cands.push({ value: cc.value, docId: rs[0].docId, src: 'rule', score: 1, why: `no lot on this record; the ${cc.kind === 'trip' ? 'trip' : 'catch certificate'} number can serve as the linking ID` }); forced = { status: 'doubt', why: 'No lot or batch code on this record. The certificate / trip number is suggested as the linking ID; confirm it.' }; }
      }
      // weight on a catch certificate for a processed export is usually the export weight
      if (key === 'quantity' && catchEv && cands.some(cd => cd.docId && isProcessedDoc(cd.docId) && docOf(cd.docId)?.doc_type === 'catch_certificate') && !cands.some(cd => cd.src === 'user'))
        forced = { status: 'doubt', why: 'This weight comes from a catch certificate issued for a processed export; it may be the export (product) weight rather than the weight caught or landed.' };
      return { cands, rejected, forced };
    };

    const decide = (key: string, label: string, rs: Rec[], lineScope: boolean, lineId: string): KVal => {
      const required = req.has(key) || (key === 'quantity' && req.has('unit'));
      const { cands, rejected, forced } = gather(key, rs, lineScope);
      const scope = scopeOf(key, catchEv, lineId, party);
      // known from an earlier trace (supplier master data) when this trace's documents say nothing
      const known = scope && master?.[scope + '|' + key];
      if (known && !cands.length) cands.push({ value: known, src: 'profile', score: 3, why: 'from the supplier master data (an earlier trace)' });
      const v: KVal = { key, label, required, status: 'missing', alts: [], rejected: dedupe(rejected, key) };
      const pick = choose(cands, key);
      if (pick) {
        Object.assign(v, { value: pick.best.value, unit: pick.best.unit, docId: pick.best.docId, src: pick.best.src, why: pick.best.why, alts: pick.others });
        v.status = pick.best.src === 'user' ? 'user' : pick.conflict ? 'doubt' : 'ok';
        if (pick.conflict && !v.why) v.why = pick.conflict;
        if (forced && v.status !== 'user') { v.status = forced.status; v.why = forced.why; }
        if (pick.best.why && v.status === 'ok' && /not clear which/.test(pick.best.why)) v.status = 'doubt';
      }
      // dates that cannot be right
      if (key === 'date' && v.value && catchEv && prodDates.length && v.value > prodDates[prodDates.length - 1]) { v.status = v.status === 'user' ? 'user' : 'doubt'; v.why = `After the production date of the lot (${fmtDate(prodDates[prodDates.length - 1])}).`; }
      // a person's decision wins
      const dec = c.kdeDecisions?.[`${id}|${lineId}|${key}`] ?? (scope ? c.kdeDecisions?.[`m|${scope}|${key}`] : undefined);
      if (dec) {
        if (v.value !== undefined && same(dec.value, v.value, key)) v.status = 'user';
        else { if (v.value) v.alts = [{ value: v.value, unit: v.unit, docId: v.docId, src: v.src ?? 'record', score: 0 }, ...v.alts]; Object.assign(v, { value: dec.value, unit: dec.unit ?? v.unit, status: 'user', src: 'user', docId: undefined, why: undefined }); }
        v.alts = v.alts.filter(a => !same(a.value, v.value!, key));
      }
      if (v.status === 'missing' && !required) v.status = 'na';
      return v;
    };

    const lines: KLine[] = [...lineMap.entries()].map(([lk, rs]) => {
      const vals: Record<string, KVal> = {};
      for (const k of lineKeys) vals[k] = decide(k, k === 'quantity' ? labelQty(cols) : cols.find(c => c.key === k)?.label ?? k, rs, true, lk);
      const lab = catchEv ? (rs.find(r => r.vessel)?.vessel ?? fmtDate(dateOnly(rs[0].date)) ?? 'Record')
        : g.group === 'warehouse_dispatch' || g.group === 'customer_delivery' ? (rs.flatMap(r => r.ids).find(i => ['so', 'customer_order', 'delivery_note'].includes(i.kind))?.value ?? fmtDate(dateOnly(rs[0].date)) ?? 'Order')
        : g.group === 'production' ? (rs[0].lots.map(l => l.code).join(', ') || 'Batch') : fmtDate(dateOnly(rs[0].date)) || 'Record';
      return { id: lk, label: lab, recIds: rs.map(r => r.id), docIds: [...new Set(rs.map(r => r.docId))], vals };
    }).sort((a, b) => (a.vals.date?.value ?? '').localeCompare(b.vals.date?.value ?? ''));

    const vals: Record<string, KVal> = {};
    for (const col of cols) if (!lineKeys.includes(col.key) && col.key !== 'unit') vals[col.key] = decide(col.key, col.label, g.recs, false, '');

    // AI check: refine, never resurrect what the rules rejected
    if (ai) for (const it of ai.items.filter(x => x.event === id)) {
      const tgt = it.line !== undefined && it.line !== '' ? lines.find(l => l.id === it.line)?.vals[it.key] : vals[it.key] ?? (lines.length === 1 ? lines[0].vals[it.key] : undefined);
      if (!tgt || tgt.status === 'user') continue;
      applyAi(tgt, it);
    }

    const all = [...Object.values(vals), ...lines.flatMap(l => Object.values(l.vals))];
    const dates = g.recs.map(r => dateOnly(r.date)).filter(Boolean).sort() as string[];
    const added = g.recs.every(r => r.docId === USER_DOC);
    const ev: KEvent = {
      id, cte, stage: g.stage, group: g.group, title: '', party, dateFrom: dates[0], dateTo: dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : undefined,
      docIds, recIds: [...new Set(g.recs.map(r => r.id.split('#')[0]))], level: levelOf(g.recs, t), linked: g.recs.some(r => t.hits.has(r.id.split('#')[0])), added,
      vals, lineKeys, lines, have: all.filter(v => v.required && (v.status === 'ok' || v.status === 'user')).length, need: all.filter(v => v.required).length,
      doubts: all.filter(v => v.status === 'doubt').length, aiNote: ai?.notes?.find(n => n.event === id)?.note,
    };
    ev.title = titleOf(ev, g.recs, m);
    events.push(ev);
  }
  const order = std.ctes;
  return events.sort((a, b) => order.indexOf(a.cte) - order.indexOf(b.cte) || (a.dateFrom ?? '').localeCompare(b.dateFrom ?? ''));
}

const labelQty = (cols: { key: string; label: string }[]) => `${cols.find(c => c.key === 'quantity')?.label ?? 'Quantity'}${cols.some(c => c.key === 'unit') ? ' (unit)' : ''}`;
function mostCommon(a: string[]) { const n = new Map<string, number>(); a.forEach(x => n.set(x, (n.get(x) ?? 0) + 1)); return [...n.entries()].sort((x, y) => y[1] - x[1])[0]?.[0]; }
function dedupe(cs: Cand[], key: string) { const out: Cand[] = []; for (const c of cs) if (!out.some(o => same(o.value, c.value, key))) out.push(c); return out; }
function levelOf(rs: Rec[], t: Trace) { const l = rs.map(r => t.hits.get(r.id.split('#')[0])?.level).filter(Boolean); return l.includes('lot') ? 'lot' : l[0] ?? ''; }

/** Why a candidate makes no sense at this event (undefined = keep it). */
function reject(key: string, cd: Cand, cte: string, catchEv: boolean, cargo: Set<string>, docType?: string): string | undefined {
  const v = cd.value;
  if (cd.src === 'user') return;
  if (catchEv && (key === 'product' || key === 'x:productForm') && PROCESSED.test(v)) return SEA.test(cte) ? `Describes the processed product; at ${cte.toLowerCase()} the fish is still raw (e.g. whole, gutted, frozen).` : `Describes the processed product; at ${cte.toLowerCase()} the commodity is still raw.`;
  if (SEA.test(cte) && key === 'quantity' && cd.unit && PACK_UNIT.test(cd.unit.trim())) return `Counted in ${cd.unit}; at ${cte.toLowerCase()} the catch is weighed, not packed.`;
  if ((key === 'location' || key === 'x:owner') && AUTHORITY.test(v)) return 'An authority, not a place or company handling the product.';
  if (key === 'location' && /Landing|Transshipment/.test(cte) && SEA_AREA.test(v)) return 'A catch area, not a landing place.';
  if (SEA.test(cte) && VESSEL_KEYS.has(key)) {
    if (docType && ['bill_of_lading', 'packing_list', 'invoice', 'loading_record', 'warehouse_transactions', 'goods_receipt', 'delivery_note_pod'].includes(docType)) return 'From a shipping document: it describes the cargo ship, not the fishing vessel.';
    if (key === 'vessel' && cargo.has(alnum(v))) return 'This is the cargo ship that carried the container, not a fishing vessel.';
  }
  return;
}

function choose(cands: Cand[], key: string): { best: Cand; others: Cand[]; conflict?: string } | undefined {
  if (!cands.length) return;
  if (cands.some(c => c.src === 'user')) { const best = cands.filter(c => c.src === 'user').pop()!; return { best, others: dedupe(cands.filter(c => c !== best && !same(c.value, best.value, key)), key) }; }
  // group equal values; quantities only compare within the same kind of unit
  const groups: { rep: Cand; score: number; members: Cand[] }[] = [];
  for (const c of cands) {
    const g = groups.find(x => same(x.rep.value, c.value, key) && (key !== 'quantity' || uomGroup(x.rep.unit) === uomGroup(c.unit)));
    if (g) {
      g.score += c.score; g.members.push(c);
      // the fuller wording wins, but for species the more specific one (one species rather than a list) does
      const better = key === 'x:species' ? (splitList(c.value).length < splitList(g.rep.value).length || (splitList(c.value).length === splitList(g.rep.value).length && c.value.length > g.rep.value.length))
        : key !== 'quantity' && c.value.length > g.rep.value.length;
      if (better) g.rep = { ...c, score: g.rep.score };
    }
    else groups.push({ rep: c, score: c.score, members: [c] });
  }
  groups.sort((a, b) => b.score - a.score);
  const best = groups[0].rep, others = groups.slice(1).map(g => ({ ...g.rep, score: g.score }));
  let conflict: string | undefined;
  const rivals = groups.slice(1).filter(g => g.score >= groups[0].score * 0.4 && (key !== 'quantity' || uomGroup(g.rep.unit) === uomGroup(best.unit)) && !(key === 'reference' || key === 'x:owner' || key === 'product'));
  if (key === 'date' && rivals.length) { const d = (x: string) => Date.parse(x); if (rivals.every(r => Math.abs(d(r.rep.value) - d(best.value)) <= 86400000)) rivals.length = 0; }
  if (rivals.length) conflict = `The documents disagree: ${[best, ...rivals.map(r => r.rep)].slice(0, 3).map(x => `"${x.value}${x.unit ? ' ' + x.unit : ''}"`).join(' vs ')}.`;
  return { best, others, conflict };
}

function applyAi(v: KVal, it: AiKdeItem) {
  const why = it.why?.trim().replace(/\.+$/, '');
  if (it.value && v.rejected.some(r => same(r.value, it.value!, v.key))) { v.aiNote = why ? `AI suggested a value the rules rejected: ${why}` : undefined; return; }
  if (it.status === 'missing') { if (v.value && v.status === 'ok') { v.status = 'doubt'; v.aiNote = why ?? 'AI could not confirm this value.'; } return; }
  if (!it.value) { if (why) v.aiNote = why; if (it.status === 'doubt' && v.status === 'ok') v.status = 'doubt'; return; }
  const known = [v.value ? { value: v.value, unit: v.unit, docId: v.docId, src: v.src } : undefined, ...v.alts].filter(Boolean) as Cand[];
  const match = known.find(k => same(k.value, it.value!, v.key));
  if (match) {
    if (v.value !== undefined && !same(v.value, match.value, v.key)) { v.alts = [{ value: v.value, unit: v.unit, docId: v.docId, src: v.src ?? 'record', score: 0 }, ...v.alts.filter(a => a !== match)]; Object.assign(v, { value: match.value, unit: match.unit, docId: match.docId, src: match.src }); }
    v.status = it.status === 'doubt' ? 'doubt' : 'ok';
    v.aiNote = why; if (v.status === 'ok') v.why = undefined;
  } else {
    // a value the AI worked out (not written as such in the documents): always to be confirmed
    if (v.value) v.alts = [{ value: v.value, unit: v.unit, docId: v.docId, src: v.src ?? 'record', score: 0 }, ...v.alts];
    Object.assign(v, { value: it.value, docId: it.doc, src: 'ai' as Src, status: 'doubt' as KStatus, why: undefined });
    v.aiNote = `${why ? why + '. ' : ''}Please confirm.`;
  }
}

function titleOf(e: KEvent, rs: Rec[], m: Model): string {
  const when = e.dateFrom ? (e.dateTo ? `${fmtDate(e.dateFrom)} – ${fmtDate(e.dateTo)}` : fmtDate(e.dateFrom)) : 'date unknown';
  const where = e.vals.location?.value ?? e.lines[0]?.vals.location?.value ?? e.party;
  const cont = rs.flatMap(r => r.ids).find(i => i.kind === 'container')?.value;
  const n = e.lines.length;
  const vessels = e.lines.filter(l => l.vals.vessel?.value).length;
  const what = vessels ? (vessels > 1 ? `${vessels} vessels` : e.lines[0]?.label) : cont ? `container ${cont}` : n > 1 ? `${n} ${/dispatch|delivery/.test(e.group) ? 'orders' : 'records'}` : '';
  return [where, what, when].filter(Boolean).join(' · ');
}

/* ---------------- summaries ---------------- */
export function eventCoverage(events: KEvent[], std: Std) {
  const by = new Map<string, { have: number; need: number; doubts: number; events: number; missing: Map<string, number> }>();
  for (const e of events.filter(x => x.linked || x.added)) {
    const c = by.get(e.cte) ?? { have: 0, need: 0, doubts: 0, events: 0, missing: new Map() };
    c.have += e.have; c.need += e.need; c.doubts += e.doubts; c.events++;
    for (const v of [...Object.values(e.vals), ...e.lines.flatMap(l => Object.values(l.vals))]) if (v.required && v.status === 'missing') c.missing.set(v.label, (c.missing.get(v.label) ?? 0) + 1);
    by.set(e.cte, c);
  }
  const all = [...by.values()].reduce((a, c) => ({ have: a.have + c.have, need: a.need + c.need, doubts: a.doubts + c.doubts }), { have: 0, need: 0, doubts: 0 });
  return { by, pct: all.need ? Math.round(all.have / all.need * 100) : 0, doubts: all.doubts, order: std.ctes.filter(k => by.has(k)) };
}

export function eventsText(events: KEvent[], std: Std): string {
  const cov = eventCoverage(events, std);
  return [`${std.name}: ${cov.pct}% of required KDEs confirmed or found across ${events.length} events${cov.doubts ? `; ${cov.doubts} values to confirm` : ''}.`,
    ...cov.order.map(k => { const v = cov.by.get(k)!; const miss = [...v.missing.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l); return `${k}: ${v.need ? Math.round(v.have / v.need * 100) : 0}%${v.doubts ? `, ${v.doubts} to confirm` : ''}${miss.length ? `; missing ${miss.slice(0, 8).join(', ')}${miss.length > 8 ? '…' : ''}` : ''}`; })].join('\n');
}

export function eventsCsv(events: KEvent[], std: Std, docName: (id: string) => string): string {
  const keys: { key: string; label: string }[] = [];
  for (const cte of std.ctes) for (const c of std.cols(cte)) if (!keys.some(k => k.key === c.key)) keys.push({ key: c.key, label: c.label });
  const esc = (s: string) => (/[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  const head = ['Standard', 'Critical tracking event', 'Event', 'Line', ...keys.map(k => k.label), 'To confirm', 'Missing (required)', 'Entered or confirmed by user', 'Sources'];
  const out: string[][] = [head];
  for (const e of events) for (const l of e.lines.length ? e.lines : [{ id: '', label: '', recIds: [], docIds: [], vals: {} } as KLine]) {
    const val = (k: string) => { if (k === 'unit') return (l.vals.quantity ?? e.vals.quantity)?.unit ?? ''; const v = l.vals[k] ?? e.vals[k]; if (!v) return std.cols(e.cte).some(c => c.key === k) ? '' : 'n/a'; return v.value ?? ''; };
    const vs = [...Object.values(e.vals), ...Object.values(l.vals)];
    out.push([std.name, e.cte, e.title, l.label, ...keys.map(k => val(k.key)), vs.filter(v => v.status === 'doubt').map(v => `${v.label}${v.why ? ` (${v.why})` : ''}`).join('; '),
      vs.filter(v => v.required && v.status === 'missing').map(v => v.label).join('; '), vs.filter(v => v.status === 'user').map(v => v.label).join('; '), [...new Set([...e.docIds, ...l.docIds])].map(docName).join('; ')]);
  }
  return out.map(r => r.map(x => esc(String(x ?? ''))).join(',')).join('\r\n');
}

/** Compact input for the AI check. */
export function aiKdePayload(c: CaseMeta, m: Model, t: Trace, std: Std, events: KEvent[]) {
  const docName = (id?: string) => (id ? m.docs.get(id)?.extraction?.title ?? id : undefined);
  const brief = (v: KVal) => ({
    key: v.key, label: v.label, required: v.required, value: v.value ? v.value + (v.unit ? ' ' + v.unit : '') : undefined, status: v.status, from: docName(v.docId), why: v.why,
    other_values: v.alts.slice(0, 3).map(a => `${a.value}${a.unit ? ' ' + a.unit : ''} (${docName(a.docId) ?? a.src})`),
    rejected: v.rejected.slice(0, 3).map(r => `${r.value} (${r.why})`),
  });
  const docs = [...new Set(events.flatMap(e => e.docIds))].map(id => { const x = m.docs.get(id)?.extraction; return x ? { title: x.title, type: x.doc_type, issuer: x.issuer, date: x.document_date, summary: x.summary?.slice(0, 220), kdes: (x.kdes ?? []).slice(0, 25).map(k => `${k.name}: ${k.value}`) } : undefined; }).filter(Boolean);
  return {
    standard: std.name, lot: c.lot, product: t.product,
    events: events.slice(0, 40).map(e => ({ id: e.id, cte: e.cte, title: e.title, documents: e.docIds.map(docName),
      kdes: Object.values(e.vals).filter(v => v.status !== 'user').map(brief),
      lines: e.lines.slice(0, 10).map(l => ({ line: l.id, label: l.label, kdes: Object.values(l.vals).filter(v => v.status !== 'user').map(brief) })) })),
    documents: docs,
  };
}
export const aiSig = (events: KEvent[]) => hash(events.map(e => e.id + ':' + e.lines.map(l => l.id).join(',')).join('|'));
