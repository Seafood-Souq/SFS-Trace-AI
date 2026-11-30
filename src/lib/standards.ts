// Which KDE standard applies, chosen by commodity: GDST 1.2 for seafood (wild-caught or farmed), FSMA 204 for everything else.
// Each standard gives its own Critical Tracking Events, its own KDE names and which KDEs it requires at each event.
import type { CaseMeta, KdeEntry, Rec, Stage } from './types';
import type { Model, Trace } from './engine';

export type StdId = 'fsma' | 'gdst_wild' | 'gdst_farm';
export type StdChoice = 'auto' | StdId;
export interface Col { key: keyof KdeEntry & string; label: string; hint?: string; cond?: boolean }
export interface Std {
  id: StdId; name: string; short: string; why: string; auto: boolean;
  ctes: string[];
  cols(cte: string): Col[];
  req(cte: string): Set<string>;
  cteOf(r: Pick<Rec, 'stage' | 'event' | 'cte'>): string | undefined;
  cteOfStage(st: Stage): string | undefined;
  stagesFor: Record<string, Stage[]>;
  certified: boolean;
}

/* ---------------- FSMA 204 (general food) ---------------- */
const F = (key: Col['key'], label: string, hint?: string): Col => ({ key, label, hint });
const FSMA_COLS = [
  F('lot', 'Traceability lot code', 'e.g. LQ166-19:36I0364L (several: comma separated)'), F('product', 'Product'), F('quantity', 'Quantity', 'number'),
  F('unit', 'Unit', 'cases, trays, kg…'), F('location', 'Location', 'where it happened (site, warehouse)'), F('counterparty', 'Ship-from / ship-to', 'the other party'),
  F('date', 'Date', 'e.g. 12/11/2026 or 2026-11-12'), F('reference', 'Reference document', 'e.g. GRN 81234, BOL MEDU…'), F('lotSource', 'Lot code source', 'who assigned the lot code'),
];
const FSMA_CTES = ['Harvesting / catch', 'Landing', 'Receiving', 'Transformation', 'Initial packing', 'Shipping', 'Delivery'];
const ALL9 = ['lot', 'product', 'quantity', 'unit', 'location', 'counterparty', 'date', 'reference', 'lotSource'];
const FSMA_REQ: Record<string, string[]> = {
  'Harvesting / catch': ['lot', 'product', 'quantity', 'unit', 'location', 'date', 'reference'],
  'Landing': ['lot', 'product', 'quantity', 'unit', 'location', 'date', 'reference'],
  'Receiving': ALL9, 'Transformation': ['lot', 'product', 'quantity', 'unit', 'location', 'date', 'reference'],
  'Initial packing': ['lot', 'product', 'quantity', 'unit', 'location', 'date', 'reference', 'lotSource'], 'Shipping': ALL9,
  'Delivery': ['lot', 'product', 'quantity', 'unit', 'location', 'counterparty', 'date', 'reference'],
};
const FSMA_OF: Partial<Record<Stage, string>> = {
  source: 'Harvesting / catch', raw_receipt: 'Receiving', production: 'Transformation', packing: 'Initial packing', factory_dispatch: 'Shipping',
  transport: 'Shipping', warehouse_receipt: 'Receiving', warehouse_dispatch: 'Shipping', customer_delivery: 'Delivery',
};

/* ---------------- GDST 1.2 (seafood) ----------------
   Basic Universal List KDEs (Tables W1a wild, Aq1a farmed), mapped to the CTEs where GDST asks for them.
   cond = only required when it applies (e.g. certifications when the product is sold as certified). */
const G = (key: string, label: string, hint?: string, cond?: boolean): Col => ({ key: key as Col['key'], label, hint, cond });
const OBJ = (date: string, loc: string) => [
  G('lot', 'Linking KDE (lot / batch)', 'lot, batch or serial number'), G('product', 'Item / SKU / GTIN', 'product name or code'),
  G('x:species', 'Species', 'e.g. Skipjack tuna, Katsuwonus pelamis (SKJ)'), G('x:productForm', 'Product form', 'e.g. whole, loins, canned chunks'),
  G('quantity', 'Weight or quantity', 'number'), G('unit', 'Unit of measure', 'kg, cases, pouches…'), G('date', date, 'e.g. 12/11/2026'), G('location', loc, 'site, port or vessel'),
];
const VESSEL = [G('vessel', 'Vessel name'), G('x:vesselReg', 'Vessel registration', 'national registration no.'), G('x:vesselId', 'Unique vessel ID', 'IMO number or other UVI'), G('x:vesselFlag', 'Vessel flag', 'flag state')];
const TAIL = [G('x:owner', 'Product owner', 'company that owns the product'), G('reference', 'Reference document', 'e.g. catch cert no., BOL, GRN')];
const COC = G('x:coc', 'Chain of custody certification', 'e.g. MSC-C-51680', true);
const WELFARE = G('x:welfare', 'Human welfare policy', 'policy or standard in place (e.g. amfori BSCI, crew welfare policy)');

const WILD: Record<string, Col[]> = {
  'Fishing': [...OBJ('Date(s) of capture', 'Event location'), ...VESSEL, G('x:vesselLink', 'Public vessel registry link', '', true),
    G('x:coords', 'Availability of catch coordinates', 'yes / no'), G('x:vms', 'Satellite vessel tracking authority', 'e.g. VMS by national authority'),
    G('x:catchArea', 'Catch area', 'FAO area / EEZ / RFMO'), G('x:fip', 'Fishery improvement project', '', true), G('x:tripDates', 'Vessel trip dates'),
    G('x:gear', 'Gear type', 'e.g. pole and line'), G('x:prodMethod', 'Production method', 'wild-caught (marine / inland)'),
    G('x:fishingAuth', 'Fishing authorization', 'licence / authorization no.'), G('x:harvestCert', 'Harvest certification', 'e.g. MSC certificate', true), WELFARE, ...TAIL],
  'Transshipment': [...OBJ('Date(s) of transshipment', 'Transshipment location'), G('x:tsVessel', 'Transshipment vessel name'), G('x:tsVesselId', 'Transshipment vessel ID', 'IMO / UVI'),
    G('x:tsVesselFlag', 'Transshipment vessel flag'), G('x:tsVesselReg', 'Transshipment vessel registration'), G('x:tsAuth', 'Transshipment authorization'), WELFARE, COC, ...TAIL],
  'Landing': [...OBJ('Date(s) of landing', 'Landing location'), ...VESSEL, G('x:landingAuth', 'Landing authorization', 'port / landing authorization'), WELFARE, COC, ...TAIL],
  'Processing': [...OBJ('Event date', 'Processing location'), G('x:prodDate', 'Production / expiry date'), G('x:origin', 'Product origin', 'country'), WELFARE, COC, ...TAIL],
  'Shipping': [...OBJ('Ship date', 'Ship-from location'), G('counterparty', 'Ship-to', 'who receives it'), COC, ...TAIL],
  'Receiving': [...OBJ('Receive date', 'Receiving location'), G('counterparty', 'Received from', 'who sent it'), COC, ...TAIL],
};
const AQ_LOC = G('x:country', 'Location country');
const FARM: Record<string, Col[]> = {
  'Feed mill': [...OBJ('Production date', 'Feed mill'), AQ_LOC, G('x:protein', 'Source of protein', 'e.g. fishmeal from…, soy'), ...TAIL],
  'Hatchery': [...OBJ('Harvest date (per tank)', 'Hatchery'), AQ_LOC, G('x:broodstock', 'Source of broodstock'), ...TAIL],
  'Farm harvest': [...OBJ('Date of harvest', 'Farm'), AQ_LOC, G('x:farmMethod', 'Farming method', 'e.g. pond, cage, RAS'), G('x:license', 'License', 'farm licence / permit'),
    G('x:harvestCert', 'Harvest certification', 'e.g. ASC / BAP', true), WELFARE, ...TAIL],
  'Processing': [...OBJ('Production date', 'Processor'), AQ_LOC, G('x:prodDate', 'Production / expiry date'), G('x:origin', 'Product origin', 'country'), G('x:license', 'License'), WELFARE, COC, ...TAIL],
  'Shipping': [...OBJ('Ship date', 'Ship-from location'), AQ_LOC, G('counterparty', 'Ship-to'), COC, ...TAIL],
  'Receiving': [...OBJ('Receive date', 'Receiving location'), AQ_LOC, G('counterparty', 'Received from'), COC, ...TAIL],
};
const OPTIONAL = new Set(['reference', 'x:owner']);

const GDST_OF = (farm: boolean): Partial<Record<Stage, string>> => ({
  source: farm ? 'Farm harvest' : 'Fishing', raw_receipt: 'Receiving', production: 'Processing', packing: 'Processing', factory_dispatch: 'Shipping',
  transport: 'Shipping', warehouse_receipt: 'Receiving', warehouse_dispatch: 'Shipping', customer_delivery: 'Receiving',
});

/* ---------------- commodity detection ---------------- */
const FISH = /\b(fish|seafood|tuna|skipjack|yellowfin|albacore|bonito|salmon|trout|cod|haddock|pollock|pollack|hake|saithe|plaice|sole|mackerel|sardine|anchov|herring|sprat|shrimp|prawn|crab|lobster|langoustine|squid|octopus|cuttlefish|mussel|oyster|clam|scallop|tilapia|pangasius|basa|seabass|sea bass|sea bream|barramundi|swordfish|mahi|snapper|grouper|catfish|surimi|krill|caviar|roe)\b/i;
const SEA_KDE = /species|catch area|fao|gear|fishing|vessel flag|imo|landing|harvest cert|asfis|eez|rfmo|msc|asc|aquaculture|farm/i;
const FARMED = /aquacult|farmed|farming method|hatcher|broodstock|\bpond\b|\bcage\b|\bRAS\b|\bASC\b|\bBAP\b|feed ?mill/i;
const WILDSIG = /wild|catch area|fishing vessel|gear|landing|\bMSC\b|pole|longline|purse seine|trawl/i;

export function detectCommodity(m: Model): { id: StdId; why: string } {
  let sea = 0, farm = 0, wild = 0; const why: string[] = [];
  for (const d of m.docs.values()) {
    const x = d.extraction; if (!x) continue;
    if (x.doc_type === 'catch_certificate' || x.doc_type === 'landing_record') { sea += 3; wild += 2; why.push(x.doc_type === 'catch_certificate' ? 'catch certificate' : 'landing records'); }
    for (const k of x.kdes ?? []) {
      const s = `${k.name}: ${k.value}`;
      if (SEA_KDE.test(k.name) || FISH.test(k.value)) sea++;
      if (FARMED.test(s)) farm++;
      if (WILDSIG.test(s)) wild++;
    }
    for (const l of x.lots ?? []) if (l.product && FISH.test(l.product)) { sea += 2; why.push(`product "${l.product.slice(0, 40)}"`); }
    if (FISH.test(x.title) || FISH.test(x.summary ?? '')) sea++;
  }
  for (const r of m.recs) if (r.event === 'harvest' || r.event === 'landing') { if (r.vessel) { sea++; wild++; } }
  if (sea < 3) return { id: 'fsma', why: 'no seafood found in the documents' };
  const reasons = [...new Set(why)].slice(0, 2).join(', ') || 'species, vessel and catch data';
  return farm > wild ? { id: 'gdst_farm', why: `farmed seafood (${reasons})` } : { id: 'gdst_wild', why: `wild-caught seafood (${reasons})` };
}

export function stdFor(c: Pick<CaseMeta, 'standard'>, m: Model, t?: Trace): Std {
  const det = detectCommodity(m);
  const id: StdId = c.standard && c.standard !== 'auto' ? c.standard : det.id;
  const certified = [...m.docs.values()].some(d => (d.extraction?.kdes ?? []).some(k => /\b(MSC|ASC|BAP)\b|certif/i.test(k.name + ' ' + k.value))) ||
    (!!t && [...m.docs.values()].some(d => /\b(MSC|ASC)\b/.test(d.extraction?.title ?? '')));
  const auto = !c.standard || c.standard === 'auto';
  if (id === 'fsma') {
    return {
      id, name: 'FSMA 204', short: 'FSMA 204', why: auto ? det.why : 'chosen by you', auto, ctes: FSMA_CTES, certified,
      cols: () => FSMA_COLS, req: cte => new Set(FSMA_REQ[cte] ?? []),
      cteOf: r => r.cte ?? (r.event === 'landing' ? 'Landing' : FSMA_OF[r.stage]), cteOfStage: st => FSMA_OF[st],
      stagesFor: { 'Harvesting / catch': ['source'], 'Landing': ['source'], 'Receiving': ['warehouse_receipt', 'raw_receipt'], 'Transformation': ['production'],
        'Initial packing': ['packing'], 'Shipping': ['factory_dispatch', 'transport', 'warehouse_dispatch'], 'Delivery': ['customer_delivery'] },
    };
  }
  const farm = id === 'gdst_farm';
  const table = farm ? FARM : WILD;
  const of = GDST_OF(farm);
  return {
    id, name: farm ? 'GDST 1.2 (farmed seafood)' : 'GDST 1.2 (wild-caught seafood)', short: 'GDST 1.2', why: auto ? det.why : 'chosen by you', auto, certified,
    ctes: Object.keys(table),
    cols: cte => table[cte] ?? [],
    req: cte => new Set((table[cte] ?? []).filter(c => !OPTIONAL.has(c.key) && (!c.cond || (certified && /coc|harvestCert/.test(c.key)))).map(c => c.key)),
    cteOf: r => r.cte ?? (!farm && r.event === 'landing' ? 'Landing' : of[r.stage]), cteOfStage: st => of[st],
    stagesFor: farm
      ? { 'Feed mill': ['source'], 'Hatchery': ['source'], 'Farm harvest': ['source'], 'Processing': ['production', 'packing'], 'Shipping': ['factory_dispatch', 'transport', 'warehouse_dispatch'], 'Receiving': ['raw_receipt', 'warehouse_receipt', 'customer_delivery'] }
      : { 'Fishing': ['source'], 'Transshipment': ['source'], 'Landing': ['source'], 'Processing': ['production', 'packing'], 'Shipping': ['factory_dispatch', 'transport', 'warehouse_dispatch'], 'Receiving': ['raw_receipt', 'warehouse_receipt', 'customer_delivery'] },
  };
}

/* ---------------- reading GDST values from what the documents said ----------------
   Document KDEs come back as free-form name/value pairs; these patterns map them to GDST fields. Order matters. */
export const MATCH: [string, RegExp, RegExp?][] = [
  ['x:tsVesselId', /transs?hip.*(imo|id|uvi|number)/i], ['x:tsVesselFlag', /transs?hip.*flag/i], ['x:tsVesselReg', /transs?hip.*regist/i],
  ['x:tsAuth', /transs?hip.*(auth|permit|licen)/i], ['x:tsVessel', /transs?hip.*(vessel|carrier)/i],
  ['x:vesselLink', /registry (link|url|hyperlink)|vessel.*(url|link)/i], ['x:vesselFlag', /flag/i], ['x:vesselId', /\bimo\b|\buvi\b|unique vessel|\bmmsi\b|call ?sign|ircs/i],
  ['x:vesselReg', /(vessel|boat).*(regist|reg\.?\s*no|number)|registration (no|number)/i],
  ['x:vms', /\bvms\b|satellite|vessel (tracking|monitoring)|\bais\b/i], ['x:coords', /coordinat|lat(itude)?\b|position/i],
  ['x:catchArea', /catch area|fishing area|fao (major )?(fishing )?area|\bfao\b|\beez\b|rfmo|ocean|zone of catch|area of catch/i],
  ['x:fip', /\bfip\b|improvement project/i], ['x:tripDates', /trip/i], ['x:gear', /gear|fishing method|(catch|capture|harvest) method|method of (catch|capture)/i],
  ['x:prodMethod', /production method|wild.?caught|method of production|origin type/i],
  ['x:fishingAuth', /fishing (auth|licen|permit)|(licen[cs]e|permit).*fish/i], ['x:landingAuth', /landing (auth|permit|declar)/i],
  ['x:coc', /chain of custody|\bcoc\b|register code|certificate code/i],
  ['x:harvestCert', /harvest cert|fishery cert|\bmsc\b(?!.*(coc|chain))|\basc\b(?!.*(coc|chain))|\bbap\b|certification$|certified/i],
  ['x:welfare', /welfare|social (compliance|audit)|labou?r|crew|\bbsci\b|amfori|\bsmeta\b|ethical/i],
  ['x:farmMethod', /farming method|culture (system|method)|\bpond\b|\bcage\b|aquaculture method/i], ['x:license', /licen[cs]e|permit/i],
  ['x:broodstock', /brood/i], ['x:protein', /protein|feed (ingredient|source)|fishmeal/i],
  ['x:species', /species|scientific name|asfis|latin name/i], ['x:productForm', /product form|presentation|product type|form of product|^form$/i],
  ['x:origin', /origin|country of (catch|harvest|production)/i], ['x:country', /^country$|location country/i],
  ['vessel', /vessel|boat/i],
];
export function gdstKey(name: string): string | undefined {
  for (const [k, re] of MATCH) if (re.test(name)) return k;
  return undefined;
}
/** Fields that describe the catch or the product itself: they may come from another linked document (the catch certificate, the packing list). */
export const CARRIES = new Set(['x:species', 'x:productForm', 'x:catchArea', 'x:gear', 'x:prodMethod', 'x:vesselFlag', 'x:vesselReg', 'x:vesselId', 'x:fishingAuth', 'x:harvestCert',
  'x:coords', 'x:vms', 'x:tripDates', 'x:fip', 'x:origin', 'x:farmMethod', 'x:country']);
/** Of those, the ones that belong to every event (the rest only to the catch / harvest events). */
export const OBJECT_KEYS = new Set(['x:species', 'x:productForm', 'x:origin', 'x:country']);
