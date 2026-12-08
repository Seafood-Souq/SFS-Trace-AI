// GDST view of a trace: master data recorded once (product, fishery, vessels, companies) plus the events with only
// their own KDEs. Built on the event model (kevents): same candidates, rules, AI check and decisions underneath.
import type { CaseMeta } from './types';
import type { Model, Trace } from './engine';
import type { Std } from './standards';
import { buildEvents, isMaster, partyKey, same, scopeOf, splitList, VESSEL_FACTS, type AiKdeReview, type KEvent, type KVal } from './kevents';

export interface Fact { scope: string; key: string; label: string; v: KVal; events: string[] }
export interface VesselRow { id: string; name: string; scope: string; facts: Record<string, Fact>; events: string[] }
export interface CompanyRow { id: string; name: string; scope: string; roles: string[]; facts: Record<string, Fact> }
export interface EventLine { ev: KEvent; own: KVal[]; have: number; need: number; missing: string[]; doubts: number; lotLost: boolean }
export interface Ask { company: string; area: string; text: string }
export interface Section { label: string; have: number; need: number }
export interface GdstView {
  std: Std; events: KEvent[]; product: Fact[]; fishery: Fact[]; vessels: VesselRow[]; vesselKeys: { key: string; label: string; required: boolean }[];
  companies: CompanyRow[]; companyKeys: { key: string; label: string; required: boolean }[]; lines: EventLine[];
  sections: Section[]; pct: number; doubts: number; asks: Map<string, Ask[]>; breakAt?: string; processor?: string;
}

const rank: Record<string, number> = { user: 0, ok: 1, doubt: 2, missing: 3, na: 4 };
const CATCH = /^(Fishing|Landing|Transshipment|Farm harvest|Hatchery|Feed mill|Harvesting|Cooling)$/;

/** One value from the same fact seen on several events. */
function merge(vs: KVal[]): KVal {
  const sorted = [...vs].sort((a, b) => rank[a.status] - rank[b.status] || (a.key === 'x:species' ? splitList(a.value).length - splitList(b.value).length : 0));
  const best: KVal = { ...sorted[0], alts: [...sorted[0].alts], rejected: [...sorted[0].rejected] };
  best.required = vs.some(v => v.required);
  for (const v of sorted.slice(1)) {
    if (v.value && best.value && !same(v.value, best.value, v.key) && !best.alts.some(a => same(a.value, v.value!, v.key))) {
      best.alts.push({ value: v.value, unit: v.unit, docId: v.docId, src: v.src ?? 'record', score: 0 });
      // each company names the product its own way: that is not a conflict
      if (best.status === 'ok' && v.status === 'ok' && v.key !== 'product') { best.status = 'doubt'; best.why = 'Different documents give different values.'; }
    }
    for (const a of v.alts) if (best.value && !same(a.value, best.value, v.key) && !best.alts.some(x => same(x.value, a.value, v.key))) best.alts.push(a);
    for (const r of v.rejected) if (!best.rejected.some(x => same(x.value, r.value, v.key))) best.rejected.push(r);
    if (!best.aiNote && v.aiNote) best.aiNote = v.aiNote;
  }
  if (best.status === 'na' && best.required) best.status = 'missing';
  return best;
}

export function buildGdst(c: CaseMeta, m: Model, t: Trace, std: Std, ai?: AiKdeReview, master?: Record<string, string>): GdstView {
  const events = buildEvents(c, m, t, std, ai, master);
  const pool = new Map<string, { scope: string; key: string; label: string; vs: KVal[]; events: Set<string> }>();
  const put = (scope: string, v: KVal, evId: string) => {
    const k = scope + '|' + v.key;
    if (!pool.has(k)) pool.set(k, { scope, key: v.key, label: v.label, vs: [], events: new Set() });
    const p = pool.get(k)!; p.vs.push(v); p.events.add(evId);
  };
  const lines: EventLine[] = [];
  for (const ev of events) {
    const catchEv = CATCH.test(ev.cte);
    const own: KVal[] = [];
    for (const v of Object.values(ev.vals)) { const sc = scopeOf(v.key, catchEv, '', ev.party); if (sc && isMaster(v.key)) put(sc, v, ev.id); else own.push(v); }
    for (const l of ev.lines) for (const v of Object.values(l.vals)) {
      const sc = scopeOf(v.key, catchEv, l.id, ev.party);
      if (sc && isMaster(v.key)) put(sc, v, ev.id);
      else if (v.key === 'vessel' && catchEv) put('vessel:' + l.id, v, ev.id);
      else own.push(v);
    }
    const req = own.filter(v => v.required);
    const lotLost = !catchEv && ev.level === 'shipment' && ev.lines.some(l => l.vals.lot && !l.vals.lot.value);
    lines.push({ ev, own, have: req.filter(v => v.status === 'ok' || v.status === 'user').length, need: req.length,
      missing: [...new Set(req.filter(v => v.status === 'missing' && !(lotLost && v.key === 'lot')).map(v => v.label))], doubts: own.filter(v => v.status === 'doubt').length, lotLost });
  }
  const fact = (p: { scope: string; key: string; label: string; vs: KVal[]; events: Set<string> }, label?: string): Fact =>
    ({ scope: p.scope, key: p.key, label: label ?? p.label, v: merge(p.vs), events: [...p.events] });
  const all = [...pool.values()];

  // product: species and item once; product form as caught and after processing
  const product: Fact[] = [];
  const pf = (k: string, scope: string, label: string) => { const p = all.find(x => x.scope === scope && x.key === k); if (p) product.push(fact(p, label)); };
  if (std.id === 'fsma') {
    pf('product', 'product', 'Product description');
    pf('product', 'product:raw', 'Commodity as harvested');
  } else {
    pf('x:species', 'product', 'Species');
    pf('product', 'product', 'Item / SKU / GTIN');
    pf('x:productForm', 'product:raw', 'Product form as caught / landed');
    pf('x:productForm', 'product', 'Product form after processing');
    pf('x:origin', 'product', 'Product origin');
  }
  const fishery = all.filter(p => p.scope === 'fishery').map(p => fact(p));

  // vessels: one row per vessel across fishing, landing and transshipment
  const vessels: VesselRow[] = [];
  for (const p of all.filter(x => x.scope.startsWith('vessel:'))) {
    const id = p.scope.slice(7);
    let row = vessels.find(v => v.id === id);
    if (!row) { row = { id, name: '', scope: p.scope, facts: {}, events: [] }; vessels.push(row); }
    if (p.key === 'vessel') { row.name = merge(p.vs).value ?? id; row.events = [...new Set([...row.events, ...p.events])]; }
    else row.facts[p.key] = fact(p);
  }
  vessels.forEach(v => { if (!v.name) v.name = v.id; });
  const vesselKeys = VESSEL_FACTS.filter(k => vessels.some(v => v.facts[k])).map(k => { const f = vessels.find(v => v.facts[k])!.facts[k]; return { key: k, label: f.label, required: vessels.some(v => v.facts[k]?.v.required) }; })
    .filter(k => k.required || vessels.some(v => v.facts[k.key]?.v.value));

  // companies: who handled the product after the catch, with their own certifications and policies
  const companies: CompanyRow[] = [];
  for (const ev of events.filter(e => !CATCH.test(e.cte) && e.party)) {
    const id = partyKey(ev.party);
    let row = companies.find(x => x.id === id);
    if (!row) { row = { id, name: ev.party!, scope: 'co:' + id, roles: [], facts: {} }; companies.push(row); }
    if (!row.roles.includes(ev.cte)) row.roles.push(ev.cte);
  }
  for (const p of all.filter(x => x.scope.startsWith('co:'))) { const row = companies.find(r => r.scope === p.scope); if (row) row.facts[p.key] = fact(p); }
  const companyKeys = ['x:coc', 'x:welfare', 'x:license'].filter(k => companies.some(r => r.facts[k])).map(k => { const f = companies.find(r => r.facts[k])!.facts[k]; return { key: k, label: f.label, required: companies.some(r => r.facts[k]?.v.required) }; });

  // scores
  const count = (vs: KVal[]) => ({ have: vs.filter(v => v.required && (v.status === 'ok' || v.status === 'user')).length, need: vs.filter(v => v.required).length });
  const pv = count([...product, ...fishery].map(f => f.v));
  const vv = count(vessels.flatMap(r => Object.values(r.facts).map(f => f.v)));
  const cv = count(companies.flatMap(r => Object.values(r.facts).map(f => f.v)));
  const ev = lines.reduce((a, l) => ({ have: a.have + l.have, need: a.need + l.need }), { have: 0, need: 0 });
  const sections: Section[] = [
    { label: std.id === 'fsma' ? 'Product' : 'Product and fishery', ...pv }, { label: `Vessels (${vessels.length})`, ...vv }, { label: `Companies (${companies.length})`, ...cv }, { label: `Events (${lines.length})`, ...ev },
  ].filter(s => s.need);
  const tot = sections.reduce((a, s) => ({ have: a.have + s.have, need: a.need + s.need }), { have: 0, need: 0 });
  const doubts = [...product, ...fishery, ...vessels.flatMap(r => Object.values(r.facts)), ...companies.flatMap(r => Object.values(r.facts))].filter(f => f.v.status === 'doubt').length + lines.reduce((a, l) => a + l.doubts, 0);

  // who to ask: catch, vessel and product data comes from the processor that bought the fish
  const processor = events.find(e => /Processing|Transformation/.test(e.cte))?.party
    ?? [...m.docs.values()].flatMap(d => d.extraction?.parties ?? []).find(p => p.role === 'producer' || p.role === 'factory')?.name ?? 'Supplier';
  const asks = new Map<string, Ask[]>();
  const ask = (company: string, area: string, v: KVal, label = v.label) => {
    if (!v.required || (v.status !== 'missing' && v.status !== 'doubt')) return;
    const text = v.status === 'missing' ? label : `${label}: please confirm "${v.value}${v.unit ? ' ' + v.unit : ''}"${v.why ? ` (${v.why.replace(/\.$/, '')})` : ''}`;
    if (!asks.has(company)) asks.set(company, []);
    asks.get(company)!.push({ company, area, text });
  };
  for (const f of [...product, ...fishery]) ask(processor, 'Product and fishery', f.v, f.label);
  // vessel data: one line per KDE, listing the vessels it is missing for
  const byKey = new Map<string, string[]>();
  for (const r of vessels) for (const f of Object.values(r.facts)) {
    if (!f.v.required) continue;
    if (f.v.status === 'missing') { const l = byKey.get(f.label) ?? []; l.push(r.name); byKey.set(f.label, l); }
    else ask(processor, `Vessel ${r.name}`, f.v);
  }
  for (const [label, names] of byKey) { if (!asks.has(processor)) asks.set(processor, []); asks.get(processor)!.push({ company: processor, area: 'Vessels', text: `${label}: ${names.length === vessels.length && names.length > 1 ? 'all ' + names.length + ' vessels (' + names.join(', ') + ')' : names.join(', ')}` }); }
  for (const r of companies) for (const f of Object.values(r.facts)) ask(r.name, 'Your company', f.v);
  for (const l of lines) {
    const who = CATCH.test(l.ev.cte) ? processor : l.ev.party ?? processor;
    const area = `${l.ev.cte}: ${l.ev.title}`;
    if (l.lotLost) { if (!asks.has(who)) asks.set(who, []); asks.get(who)!.push({ company: who, area, text: `Lot / batch code for each ${/dispatch|delivery/.test(l.ev.group) ? 'order' : 'movement'} (your records show the container only)` }); }
    for (const v of l.own) if (!(l.lotLost && v.key === 'lot')) ask(who, area, v);
  }
  // one line per question: the same KDE asked for several orders of one event becomes one ask
  for (const [k, list] of asks) { const seen = new Set<string>(); asks.set(k, list.filter(a => { const key = a.area + a.text; if (seen.has(key)) return false; seen.add(key); return true; })); }

  return { std, events, product, fishery, vessels, vesselKeys, companies, companyKeys, lines, sections, pct: tot.need ? Math.round(tot.have / tot.need * 100) : 0, doubts, asks, breakAt: t.breakAt, processor };
}

/* ---------------- supplier master data, kept across traces ---------------- */
const MKEY = 'sfs.master.v1';
export function loadMaster(): Record<string, string> { try { return JSON.parse(localStorage.getItem(MKEY) ?? '{}'); } catch { return {}; } }
export function saveMaster(scope: string, key: string, value: string) {
  if (!scope.startsWith('vessel:') && !scope.startsWith('co:')) return;
  try { const m = loadMaster(); m[scope + '|' + key] = value; localStorage.setItem(MKEY, JSON.stringify(m)); } catch { /* storage not available */ }
}
export function clearMaster() { try { localStorage.removeItem(MKEY); } catch { /* ignore */ } }

export function gdstText(g: GdstView): string {
  const s = g.sections.map(x => `${x.label}: ${x.have} of ${x.need}`).join('; ');
  const asks = [...g.asks.entries()].map(([k, a]) => `${k}: ${a.length} item${a.length > 1 ? 's' : ''}`).join('; ');
  return [`${g.std.name}: ${g.pct}% of required KDEs found${g.doubts ? `, ${g.doubts} to confirm` : ''}. ${s}.`,
    g.lines.some(l => l.lotLost) ? `The lot code is not recorded from ${g.lines.find(l => l.lotLost)!.ev.party ?? 'the warehouse'} onwards (container level only).` : '',
    asks ? `Still to request: ${asks}.` : ''].filter(Boolean).join('\n');
}
