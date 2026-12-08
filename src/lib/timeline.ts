// Sequence of events from the documents: the product's journey (catch to customer) and the trace exercise
// (request, replies, report), with anomalies flagged. Works on any trace; only dated records are used.
import type { CaseMeta, Finding, Rec, Stage } from './types';
import { STAGE_LABEL, STAGE_ORDER } from './types';
import { stdFor } from './standards';
import type { Model, Trace } from './engine';
import { alnum, dateOnly, fmtDate, fmtN, isoDate } from './normalize';

export interface TlFlag { sev: 'major' | 'minor' | 'info'; text: string }
export interface TlEntry {
  id: string; kind: 'journey' | 'exercise'; from: string; to?: string; title: string; detail: string[];
  stage?: Stage; level?: string; docs: string[]; flags: TlFlag[]; gapDays?: number;
}
export interface Timeline { journey: TlEntry[]; exercise: TlEntry[]; durations: { label: string; value: string; flag?: boolean }[]; requestAt?: string }

const DAY = 86400000;
const ms = (d?: string) => (d ? Date.parse(d.length === 7 ? d + '-01' : d.replace(' ', 'T')) : NaN);
const days = (a?: string, b?: string) => { const x = ms(a), y = ms(b); return isNaN(x) || isNaN(y) ? undefined : Math.round((y - x) / DAY); };
const uniq = <T,>(a: T[]) => [...new Set(a.filter(Boolean))] as T[];

const TITLE: Partial<Record<Stage, string>> = {
  source: 'Caught / harvested', raw_receipt: 'Raw material received', production: 'Produced', packing: 'Packed and labelled',
  factory_dispatch: 'Shipped from the supplier', transport: 'In transit', warehouse_receipt: 'Received at the warehouse',
  warehouse_stock: 'In stock', warehouse_dispatch: 'Dispatched from the warehouse', customer_delivery: 'Delivered to the customer',
};

export function buildTimeline(c: CaseMeta, m: Model, t: Trace): Timeline {
  const journey: TlEntry[] = [];
  const sea = stdFor(c, m, t).id !== 'fsma';
  const recsOf = (ids: string[]) => ids.map(i => m.byId.get(i)!).filter(r => r && r.src !== 'lot');
  for (const st of STAGE_ORDER) {
    const s = t.stages.find(x => x.stage === st && x.recs.length);
    if (!s || !s.dateFrom) continue;
    const recs = recsOf(s.recs);
    const ids = (k: string) => { const seen = new Map<string, string>(); for (const r of recs) for (const i of r.ids) if (i.kind === k && !seen.has(alnum(i.value))) seen.set(alnum(i.value), i.value); return [...seen.values()]; };
    const parties = uniq(recs.map(r => r.party).filter(p => p && !/^\d/.test(p!)) as string[]);
    const to = uniq(recs.map(r => r.counterparty).filter(p => p && !/^\d{4}-/.test(p!)) as string[]);
    const qty = s.lotQty !== undefined ? `${fmtN(s.lotQty)} ${s.lotUom ?? ''} of the lot${s.qty !== undefined && s.qty !== s.lotQty ? ` (${fmtN(s.qty)} ${s.uom ?? ''} in total)` : ''}` : s.qty !== undefined ? `${fmtN(s.qty)} ${s.uom ?? ''}` : '';
    const d: string[] = [];
    if (qty) d.push(qty.trim());
    if (st === 'source') {
      // vessels from the evidence only: a trace report's own statement is checked, not used
      const v = uniq(t.vessels.filter(x => x.role === 'fishing' && m.docs.get(x.docId)?.extraction?.doc_type !== 'trace_report').map(x => x.name)); if (v.length) d.push(`Vessels: ${v.slice(0, 8).join(', ')}${v.length > 8 ? ` +${v.length - 8}` : ''}`);
      const lots = uniq(recs.flatMap(r => r.lots.map(l => l.code))); if (lots.length) d.push(`Raw lots: ${lots.slice(0, 8).join(', ')}`);
    }
    if (st === 'production' || st === 'raw_receipt') { const inp = uniq(recs.flatMap(r => (r.inputLots ?? []).map(l => l.code))); if (inp.length) d.push(`From raw lots: ${inp.slice(0, 8).join(', ')}`); }
    if (parties.length && !['transport'].includes(st)) d.push(`At: ${parties.slice(0, 3).join(', ')}`);
    if (to.length && ['factory_dispatch', 'warehouse_dispatch', 'customer_delivery'].includes(st)) d.push(`To: ${to.slice(0, 4).join(', ')}${to.length > 4 ? ` +${to.length - 4}` : ''}`);
    const conts = ids('container'); if (conts.length && ['factory_dispatch', 'transport', 'warehouse_receipt'].includes(st)) d.push(`Container${conts.length > 1 ? 's' : ''}: ${conts.slice(0, 6).join(', ')}`);
    const cargo = uniq(recs.filter(r => r.stage === 'transport').map(r => r.vessel ?? '')); if (cargo.length) d.push(`Ship: ${cargo.join(', ')}`);
    const refs = [...ids('bol').map(v => 'BOL ' + v), ...ids('grn').map(v => 'GRN ' + v)]; if (refs.length) d.push(refs.slice(0, 4).join(', '));
    if (st === 'warehouse_dispatch' || st === 'customer_delivery') {
      const ord = uniq(t.shipments.flatMap(x => x.orders.map(o => o.order))); const pod = uniq(t.shipments.flatMap(x => x.orders.filter(o => o.pod).map(o => o.order)));
      if (ord.length) d.push(`${ord.length} order${ord.length > 1 ? 's' : ''}, ${pod.length} with proof of delivery`);
    }
    if (st === 'warehouse_stock') { const oh = t.shipments.reduce((a, x) => a + (x.onHand ?? 0), 0); if (oh) d.push(`On hand: ${fmtN(oh)} ${t.shipments.find(x => x.uom)?.uom ?? ''}`); }
    const flags: TlFlag[] = [];
    if (t.breakAt === st) flags.push({ sev: 'major', text: 'From here the documents no longer record the lot code.' });
    // documents dated before the event they record (receipts, PODs, landings)
    for (const r of recs) {
      const doc = m.docs.get(r.docId)?.extraction;
      if (!doc?.document_date || !r.date || !['goods_receipt', 'delivery_note_pod', 'landing_record'].includes(doc.doc_type)) continue;
      const g = days(isoDate(doc.document_date), r.date);
      if (g !== undefined && g > 1) { flags.push({ sev: 'minor', text: `${doc.title} is dated ${fmtDate(isoDate(doc.document_date))}, ${g} days before the event it records (${fmtDate(dateOnly(r.date))}).` }); break; }
    }
    journey.push({ id: 'j-' + st, kind: 'journey', from: s.dateFrom, to: s.dateTo && dateOnly(s.dateTo) !== dateOnly(s.dateFrom) ? s.dateTo : undefined, title: st === 'source' && !sea ? 'Raw materials sourced' : st === 'raw_receipt' && !sea ? 'Raw materials received' : TITLE[st] ?? STAGE_LABEL[st], detail: d, stage: st, level: s.level, docs: s.docs, flags });
  }
  // order and gaps between consecutive steps
  for (let i = 1; i < journey.length; i++) {
    const prev = journey[i - 1], cur = journey[i];
    const g = days(dateOnly(prev.from), dateOnly(cur.from));
    if (g === undefined) continue;
    cur.gapDays = g;
    if (g < -1 && cur.stage !== 'warehouse_stock') cur.flags.push({ sev: 'major', text: `Starts ${-g} days before the previous step (${prev.title}, ${fmtDate(dateOnly(prev.from))}). Check the dates.` });
    else if (g > 120 && cur.stage !== 'warehouse_stock') cur.flags.push({ sev: 'info', text: `${g} days after the previous step.` });
  }

  /* ---- the trace exercise ---- */
  const exercise: TlEntry[] = [];
  const reqs = [...m.docs.values()].map(d => ({ d, r: d.extraction?.trace_request })).filter(x => x.r);
  const requestAt = c.requestedAt ?? reqs.map(x => x.r!.requested_at).filter(Boolean).sort()[0] ?? undefined;
  const deadline = reqs.map(x => x.r!.deadline).filter(Boolean).sort()[0] ?? undefined;
  if (requestAt) exercise.push({ id: 'x-req', kind: 'exercise', from: requestAt, title: 'Trace requested', detail: uniq([reqs[0]?.r?.requester ? `By ${reqs[0].r!.requester}` : '', reqs[0]?.r?.scenario ?? '', deadline ? `Due ${fmtStamp(deadline)}` : '']), docs: reqs.map(x => x.d.id).slice(0, 3), flags: [] });
  for (const d of c.docs) {
    if (!d.email?.date || m.copies.has(d.id)) continue;
    const atts = d.email.attachments.filter(a => !/^image\d+\./i.test(a));
    exercise.push({ id: 'x-' + d.id, kind: 'exercise', from: d.email.date, title: d.email.subject || 'Email', detail: uniq([`From ${d.email.from.replace(/<.*>/, '').trim()}`, atts.length ? `${atts.length} attachment${atts.length > 1 ? 's' : ''}` : '', d.extraction?.summary ?? '']), docs: [d.id], flags: [] });
  }
  // dates a submitted trace report gives for the exercise: one entry per sentence that carries a date
  for (const d of m.docs.values()) {
    if (d.extraction?.doc_type !== 'trace_report') continue;
    for (const cl of d.extraction.report_claims ?? []) {
      const sentences = cl.value.split(/(?<=[.;])\s+|\n+|(?=\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b)/).map(x => x.trim()).filter(Boolean);
      for (const sen of sentences) {
        const raw = sen.match(/\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}(?:\s+\d{1,2}:\d{2})?|\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?/)?.[0];
        const iso = raw && isoDate(raw);
        if (!iso || !/request|sent|initiat|complet|receiv|start|confirm|trace|devann/i.test(sen)) continue;
        const id = `x-r-${d.id}-${iso}-${sen.slice(0, 20)}`;
        if (exercise.some(e => e.id === id)) continue;
        exercise.push({ id, kind: 'exercise', from: iso, title: `Report says (${cl.field})`, detail: [sen.slice(0, 220)], docs: [d.id], flags: [] });
      }
    }
  }
  if (c.readStarted) exercise.push({ id: 'x-sfs', kind: 'exercise', from: c.readStarted, to: c.readFinished, title: 'Documents read and linked by SFS Trace', detail: [`${c.docs.filter(x => x.status === 'done').length} documents`], docs: [], flags: [] });
  exercise.sort((a, b) => ms(a.from) - ms(b.from));
  if (requestAt) for (const e of exercise) {
    if (e.id === 'x-req' || e.id === 'x-sfs') continue;
    const g = (ms(e.from) - ms(requestAt)) / DAY;
    if (g < -1 && e.title.startsWith('Report says')) e.flags.push({ sev: 'major', text: `Dated ${Math.round(-g)} days before the trace was requested (${fmtStamp(requestAt)}).` });
    if (deadline && ms(e.from) > ms(deadline) && /re:|reply|sent|complet/i.test(e.title + e.detail.join(' '))) e.flags.push({ sev: 'minor', text: `After the deadline (${fmtStamp(deadline)}).` });
  }

  /* ---- durations ---- */
  const at = (st: Stage, end = false) => { const s = t.stages.find(x => x.stage === st && x.recs.length); return end ? (s?.dateTo ?? s?.dateFrom) : s?.dateFrom; };
  const durations: Timeline['durations'] = [];
  const push = (label: string, a?: string, b?: string, warn?: number) => { const g = days(a && dateOnly(a), b && dateOnly(b)); if (g !== undefined && g >= 0) durations.push({ label, value: `${g} day${g !== 1 ? 's' : ''}`, flag: warn !== undefined && g > warn }); };
  push('Production to first dispatch', at('production'), at('factory_dispatch'));
  push('Supplier to warehouse', at('factory_dispatch'), at('warehouse_receipt'));
  push('Time in the warehouse', at('warehouse_receipt'), at('warehouse_dispatch', true));
  push('Production to first customer', at('production'), at('customer_delivery') ?? at('warehouse_dispatch'));
  if (requestAt) {
    const replies = exercise.filter(e => e.id.startsWith('x-') && !['x-req', 'x-sfs'].includes(e.id) && !e.title.startsWith('Report') && ms(e.from) >= ms(requestAt));
    const last = replies.map(e => e.from).sort().pop();
    if (last) { const h = (ms(last) - ms(requestAt)) / 3600000; durations.push({ label: 'Request to last reply', value: h < 48 ? `${h.toFixed(1)} hours` : `${Math.round(h / 24)} days`, flag: h > 4 }); }
  }
  return { journey, exercise, durations, requestAt };
}

export function fmtStamp(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return fmtDate(iso);
  const hasTime = /T\d|\s\d{1,2}:\d{2}/.test(iso);
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(hasTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}

/** Timeline problems as findings, so they also show on the Checks tab. */
export function timelineFindings(tl: Timeline): Omit<Finding, 'id' | 'source'>[] {
  const out: Omit<Finding, 'id' | 'source'>[] = [];
  const rep = tl.exercise.filter(e => e.flags.some(f => f.sev === 'major'));
  if (rep.length) out.push({ sev: 'major', title: 'Report dates the trace before it was requested', detail: 'The submitted report gives dates for the trace exercise that come before the request. Usually a typing error, but it undermines the report as evidence.', items: rep.map(e => `${fmtStamp(e.from)}: ${e.detail[0]?.slice(0, 140) ?? e.title}`), docs: [...new Set(rep.flatMap(e => e.docs))], cat: 'documents' });
  const late = tl.exercise.filter(e => e.flags.some(f => /deadline/.test(f.text)));
  if (late.length) out.push({ sev: 'minor', title: 'Replies came after the deadline', detail: '', items: late.map(e => `${fmtStamp(e.from)}: ${e.title}`), docs: [...new Set(late.flatMap(e => e.docs))], cat: 'documents' });
  const docBefore = tl.journey.flatMap(e => e.flags.filter(f => /days before the event/.test(f.text)).map(f => f.text));
  if (docBefore.length) out.push({ sev: 'minor', title: 'Documents dated before the event they record', detail: '', items: docBefore, docs: [], cat: 'documents' });
  return out;
}

export function timelineText(tl: Timeline): string {
  const ex = tl.exercise.map(e => `${fmtStamp(e.from)}  ${e.title.startsWith('Report says') ? 'Report says: ' + (e.detail[0] ?? '') : e.title + (e.detail[0] ? ' (' + e.detail[0] + ')' : '')}${e.flags.length ? '  [' + e.flags.map(f => f.text).join(' ') + ']' : ''}`);
  const jo = tl.journey.map(e => `${fmtDate(dateOnly(e.from))}${e.to ? ' to ' + fmtDate(dateOnly(e.to)) : ''}  ${e.title}${e.detail.length ? ': ' + e.detail.slice(0, 2).join('; ') : ''}${e.flags.length ? '  [' + e.flags.map(f => f.text).join(' ') + ']' : ''}`);
  return [...(ex.length ? ['The trace exercise:', ...ex, ''] : []), 'The product:', ...jo].join('\n');
}

export type { Rec };
