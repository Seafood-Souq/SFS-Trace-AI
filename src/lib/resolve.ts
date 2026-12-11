// Resolve step: the findings (rule checks + AI review) and the GDST / FSMA KDEs, as one list of rows grouped by
// chain step, each with who to ask. Nothing new is worked out here: it reads the existing findings, the GDST view
// (gdst.ts / kevents.ts) and what people did (findingStates, kdeDecisions, asks, acceptedMissing).
import type { CaseMeta, Finding, Severity, Stage } from './types';
import { STAGE_ORDER, stageLabel } from './types';
import type { TraceData } from './traceData';
import type { Fact } from './gdst';
import type { KEvent, KVal } from './kevents';
import { fmtDate, fmtN, fmtRange, dateOnly } from './normalize';

export type RStatus = 'open' | 'missing' | 'confirm' | 'found' | 'asked' | 'accepted' | 'answered';
export interface RRow {
  id: string; kind: 'issue' | 'kde' | 'group' | 'fact';
  section: string; label: string; sub?: string; sev?: Severity; status: RStatus; required: boolean;
  value?: string; detail?: string; docs: string[]; who: string; question: string; priority: boolean;
  f?: Finding; v?: KVal; decKey?: string; ev?: KEvent; fact?: Fact; user?: boolean; fromSupplier?: string;
  members?: RRow[];   // the same field missing on several events of one step, shown as one row
}
export interface RSection { key: string; title: string; stage?: Stage; level?: string; meta?: string; rows: RRow[] }

const CATCH = /^(Fishing|Landing|Transshipment|Farm harvest|Hatchery|Feed mill|Harvesting|Cooling)$/;
const SEVR: Record<Severity, number> = { critical: 0, major: 1, minor: 2, info: 3, ok: 4 };
const first = (s: string) => { const d = s.replace(/\s+/g, ' ').trim(); const m = d.match(/^(.{20,200}?[.;])\s/); return (m?.[1] ?? d).replace(/[;]$/, '.').slice(0, 220); };
const fmtV = (v: KVal) => (v.value ? (v.key === 'date' ? fmtDate(v.value) : v.value) + (v.unit ? ' ' + v.unit : '') : '');

/** Which company a finding or field should be asked of. */
function whoFor(d: TraceData, stage?: Stage, hint?: string): string {
  const g = d.g; const proc = g?.processor && g.processor !== 'Supplier' ? g.processor : undefined;
  const parties = [...new Set((g?.events ?? []).filter(e => e.stage === stage && e.party).map(e => e.party!))];
  if (hint && /\b(team|department|technical|quality|internal|compliance|qa|us|we)\b/i.test(hint) && !/\b(ltd|limited|fisheries|foods?|storage|shipping)\b/i.test(hint)) return 'Internal review';
  if (hint) {
    const h = hint.toLowerCase();
    const all = [...new Set([...(g?.events ?? []).map(e => e.party).filter(Boolean) as string[], ...(g?.companies ?? []).map(c => c.name)])];
    const hit = all.find(p => h.includes(p.toLowerCase().split(/\s+/)[0]) || p.toLowerCase().includes(h.split(/[\s(,]/)[0]));
    if (hit) return hit;
    if (!/^(the )?(supplier|warehouse|customer|carrier|factory|processor|unknown|n\/?a)$/i.test(hint.trim())) return hint.trim();
  }
  if (stage && (stage === 'source' || stage === 'raw_receipt')) return proc ?? parties[0] ?? 'Internal review';
  return parties[0] ?? proc ?? 'Internal review';
}

export function buildResolve(c: CaseMeta, d: TraceData): RSection[] {
  const sea = d.std.id !== 'fsma';
  const g = d.g, t = d.t;
  const asks = c.asks ?? {}, acc = c.acceptedMissing ?? {}, fs = c.findingStates ?? {}, dec = c.kdeDecisions ?? {};
  const sections = new Map<string, RSection>();
  const sec = (key: string, title: string, stage?: Stage): RSection => {
    if (!sections.has(key)) sections.set(key, { key, title, stage, rows: [] });
    return sections.get(key)!;
  };
  const state = (id: string, base: RStatus): RStatus => asks[id]?.answer ? 'answered' : asks[id] ? 'asked' : acc[id] ? 'accepted' : base;

  /* product and fishery facts */
  if (g) {
    for (const f of [...g.product, ...g.fishery]) {
      if (f.v.status === 'na') continue;
      const id = `k:m|${f.scope}|${f.key}`;
      const base: RStatus = f.v.status === 'missing' ? 'missing' : f.v.status === 'doubt' ? 'confirm' : 'found';
      sec('product', sea ? 'Product and fishery' : 'Product').rows.push({
        id, kind: 'fact', section: 'product', label: f.label, status: base === 'found' ? 'found' : state(id, base), required: f.v.required, value: fmtV(f.v),
        detail: f.v.status === 'doubt' ? f.v.why ?? f.v.aiNote : f.v.status === 'missing' ? f.v.aiNote : f.v.src === 'profile' ? 'From the supplier master data (an earlier trace)' : undefined,
        docs: f.v.docId ? [f.v.docId] : [], who: whoFor(d, 'production'), sev: f.v.required ? 'major' : 'minor',
        question: f.v.status === 'doubt' ? `Please confirm the ${f.label.toLowerCase()}: "${fmtV(f.v)}".` : `Please provide the ${f.label.toLowerCase()} for lot ${c.lot}.`,
        priority: f.v.required && f.v.status === 'missing', v: f.v, fact: f, decKey: `m|${f.scope}|${f.key}`, user: f.v.status === 'user',
        fromSupplier: asks[id]?.answer,
      });
    }
  }

  /* findings, in the section of their chain step */
  for (const f of d.all) {
    const id = 'f:' + f.key;
    const st = fs[f.key!];
    const base: RStatus = f.sev === 'ok' ? 'found' : st?.status === 'accepted' ? 'accepted' : st?.status === 'answered' ? 'answered' : 'open';
    const stage = f.stage;
    const s = stage ? sec('st:' + stage, stageLabel(stage, sea), stage) : sec('general', 'Across the chain');
    s.rows.push({
      id, kind: 'issue', section: s.key, label: f.title, sev: f.sev, status: base === 'open' ? state(id, 'open') : base, required: true,
      detail: f.sev === 'ok' ? f.detail : first(f.detail), docs: f.docs, who: whoFor(d, stage, f.ask?.to),
      question: f.ask?.question ?? `${f.title}. ${first(f.detail)} Please explain or send the record that shows it.`,
      priority: f.sev === 'critical' || f.sev === 'major', f, fromSupplier: asks[id]?.answer,
    });
  }

  /* KDEs of each event: only what is missing or doubtful is a row; found values show under "All" */
  if (g) for (const l of g.lines) {
    const ev = l.ev;
    const s = sec('st:' + ev.stage, stageLabel(ev.stage, sea), ev.stage);
    const who = CATCH.test(ev.cte) ? whoFor(d, 'source') : ev.party ?? whoFor(d, ev.stage);
    const sub = `${ev.cte} · ${ev.title}`;
    for (const v of l.own) {
      if (v.status === 'na') continue;
      // event-level value, or a line value of an event with a single line
      const lines = ev.lines.filter(x => x.vals[v.key] === v);
      if (ev.lines.length > 1 && lines.length) continue;   // handled as a group below
      const line = lines[0]?.id ?? '';
      const decKey = `${ev.id}|${line}|${v.key}`, id = 'k:' + decKey;
      const base: RStatus = v.status === 'missing' ? 'missing' : v.status === 'doubt' ? 'confirm' : 'found';
      if (l.lotLost && v.key === 'lot') continue;
      s.rows.push({
        id, kind: 'kde', section: s.key, label: v.label, sub, status: base === 'found' ? 'found' : state(id, base), required: v.required, value: fmtV(v),
        detail: v.status === 'doubt' ? v.why ?? v.aiNote : v.status === 'missing' ? v.aiNote : undefined, docs: v.docId ? [v.docId] : ev.docIds.slice(0, 1),
        who, sev: v.required ? (v.key === 'lot' ? 'critical' : 'major') : 'minor',
        question: v.status === 'doubt' ? `Please confirm the ${v.label.toLowerCase()} for ${ev.title}: "${fmtV(v)}"${v.why ? ` (${v.why.replace(/\.$/, '')})` : ''}.` : `Please provide the ${v.label.toLowerCase()} for ${ev.title} (lot ${c.lot}).`,
        priority: v.required && v.status === 'missing', v, ev, decKey, user: v.status === 'user', fromSupplier: asks[id]?.answer,
      });
    }
    // values per order / pallet / vessel: one row per KDE
    if (ev.lines.length > 1) {
      const keys = [...new Set(ev.lines.flatMap(x => Object.keys(x.vals)))];
      for (const k of keys) {
        const vs = ev.lines.map(x => ({ line: x, v: x.vals[k] })).filter(x => x.v && x.v.status !== 'na');
        if (!vs.length || (CATCH.test(ev.cte) && k !== 'quantity' && k !== 'date')) continue;   // vessel data is in the vessels table
        const label = vs[0].v.label, req = vs.some(x => x.v.required);
        const miss = vs.filter(x => x.v.status === 'missing'), doubt = vs.filter(x => x.v.status === 'doubt');
        const have = vs.filter(x => x.v.status === 'ok' || x.v.status === 'user').length;
        const unit = /dispatch|delivery/.test(ev.group) ? 'orders' : /Fishing|Landing/.test(ev.cte) ? 'vessels' : 'lines';
        const id = `g:${ev.id}|${k}`;
        const lost = l.lotLost && k === 'lot';
        const base: RStatus = miss.length || lost ? 'missing' : doubt.length ? 'confirm' : 'found';
        const names = (xs: typeof vs) => xs.map(x => x.line.label).slice(0, 5).join(', ') + (xs.length > 5 ? ` and ${xs.length - 5} more` : '');
        s.rows.push({
          id, kind: 'group', section: s.key, label: lost ? 'Lot code recorded' : label, sub, status: base === 'found' ? 'found' : state(id, base), required: req,
          value: `${have} of ${vs.length} ${unit}`, detail: lost ? `Booked by container or order only, not by lot (${vs.length} ${unit}).` : miss.length ? `Missing for ${names(miss)}` : doubt.length ? `To confirm for ${names(doubt)}` : undefined,
          docs: ev.docIds.slice(0, 1), who, sev: lost ? 'critical' : req ? 'major' : 'minor',
          question: lost ? `Please send the lot / batch code for each of the ${vs.length} ${unit} in ${ev.title}; your records show the container only.` : `Please provide the ${label.toLowerCase()} for ${names(miss.length ? miss : doubt)} (${ev.title}, lot ${c.lot}).`,
          priority: req && (miss.length > 0 || lost), ev, fromSupplier: asks[id]?.answer,
        });
      }
    }
  }

  /* stage meta: level, quantity and dates, as on the chain */
  for (const s of sections.values()) if (s.stage && t) {
    const st = t.stages.find(x => x.stage === s.stage && x.recs.length);
    if (st) {
      s.level = st.level === 'lot' ? 'Lot level' : st.level === 'shipment' ? 'Container' : st.level === 'upstream' ? 'Source' : undefined;
      const q = st.lotQty ?? st.qty, u = st.lotQty !== undefined ? st.lotUom : st.uom;
      s.meta = [q !== undefined ? `${fmtN(q)} ${u ?? ''}`.trim() : '', st.dateFrom ? fmtRange(dateOnly(st.dateFrom), dateOnly(st.dateTo)) : ''].filter(Boolean).join(' · ');
    }
  }
  // the same field missing on 3+ events of one step: one row ("8 receipts"), each one still reachable
  for (const s of sections.values()) {
    const byLabel = new Map<string, RRow[]>();
    for (const r of s.rows) if ((r.kind === 'kde' || (r.kind === 'group' && !r.members)) && r.status === 'missing') byLabel.set(r.label, [...(byLabel.get(r.label) ?? []), r]);
    for (const [label, ms] of byLabel) {
      if (ms.length < 3) continue;
      const id = `m:${s.key}|${label}`;
      const nm = (m: RRow) => (m.ev?.title ?? '').replace(new RegExp('^' + (m.ev?.party ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*·\\s*'), '');
      const unit = /Receiv/.test(ms[0].ev?.cte ?? '') ? 'receipts' : /Ship/.test(ms[0].ev?.cte ?? '') ? 'shipments' : 'events';
      const whos = [...new Set(ms.map(m => m.who))];
      const row: RRow = {
        id, kind: 'group', section: s.key, label, sub: `${ms.length} ${unit}`, sev: ms[0].sev, status: state(id, 'missing'), required: true,
        value: ms[0].kind === 'group' ? `${ms.length} ${unit} not recorded at lot level` : `0 of ${ms.length} ${unit}`,
        detail: `Missing for ${ms.map(nm).filter(Boolean).slice(0, 4).join('; ')}${ms.length > 4 ? ` and ${ms.length - 4} more` : ''}${ms[0].ev?.party ? ` (${ms[0].ev.party})` : ''}`,
        docs: [...new Set(ms.flatMap(m => m.docs))].slice(0, 2), who: whos[0], priority: ms.some(m => m.priority),
        question: ms[0].kind === 'group' ? `Please send the lot / batch code for each order in these ${ms.length} ${unit} of lot ${c.lot}: ${ms.map(nm).filter(Boolean).join('; ')}. Your records show the container only.` : `Please provide the ${label.toLowerCase()} for each of these ${ms.length} ${unit} of lot ${c.lot}: ${ms.map(nm).filter(Boolean).join('; ')}.`,
        members: ms, fromSupplier: asks[id]?.answer,
      };
      s.rows = [...s.rows.filter(r => !ms.includes(r)), row];
    }
  }
  // issues first by severity, then fields
  for (const s of sections.values()) s.rows.sort((a, b) => (a.kind === 'issue' ? 0 : 1) - (b.kind === 'issue' ? 0 : 1) || SEVR[a.sev ?? 'ok'] - SEVR[b.sev ?? 'ok']);
  const order = (k: string) => k === 'product' ? -2 : k === 'general' ? 99 : STAGE_ORDER.indexOf(k.slice(3) as Stage);
  return [...sections.values()].sort((a, b) => order(a.key) - order(b.key));
}

export const isOpen = (r: RRow) => r.status === 'open' || r.status === 'missing' || r.status === 'confirm';
/** Issues for the Summary and the step bar: open findings that are not "passed". */
export const issueRows = (secs: RSection[]) => secs.flatMap(s => s.rows).filter(r => r.kind === 'issue' && r.sev !== 'ok');
