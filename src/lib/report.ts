// Trace summary report (WWFc020-style fields), the compact payload for the AI review, and exports.
import type { AiReview, CaseMeta, Finding } from './types';
import { STAGE_LABEL } from './types';
import type { Model, Trace } from './engine';
import { dateOnly, fmtDate, fmtN, fmtRange, lotMatches } from './normalize';
import { claimChecks, claimText, qaRecords, qaText } from './evidence';
import { buildTimeline, timelineText } from './timeline';
import { stdFor } from './standards';
import { buildEvents, eventCoverage, eventsText } from './kevents';

export interface ReportField { key: string; label: string; value: string; long?: boolean }

const docName = (m: Model, id: string) => m.docs.get(id)?.extraction?.title || m.docs.get(id)?.name || id;

export function buildReport(c: CaseMeta, m: Model, t: Trace, findings: Finding[], ai?: AiReview): ReportField[] {
  const producer = [...m.docs.values()].flatMap(d => d.extraction?.parties ?? []).find(p => p.role === 'producer' || p.role === 'factory')?.name
    ?? m.recs.find(r => r.stage === 'production' && t.hits.get(r.id)?.level === 'lot')?.party ?? '';
  const req = [...m.docs.values()].map(d => d.extraction?.trace_request).find(Boolean);
  // timeline: request, emails, documents, this trace
  const tl: { at: string; text: string }[] = [];
  for (const d of c.docs) if (d.email?.date) tl.push({ at: d.email.date, text: `${d.email.from.replace(/<.*>/, '').trim() || 'Email'}: ${d.email.subject}${d.email.attachments.length ? ` (${d.email.attachments.filter(a => !/^image\d/i.test(a)).length} attachments)` : ''}` });
  tl.sort((a, b) => a.at.localeCompare(b.at));
  const tlText = tl.map(x => `${fmtTime(x.at)}  ${x.text}`).join('\n');

  const prodStage = t.stages.find(s => s.stage === 'production');
  const ships = t.shipments.filter(s => !s.key.startsWith('doc:'));
  const stockLines = ships.filter(s => s.received !== undefined || s.stages.factory_dispatch).map(s => {
    const lotq = s.stages.factory_dispatch?.lotQty ?? s.stages.warehouse_receipt?.lotQty;
    return `${s.containers[0] ?? s.label}: ${s.received !== undefined ? `received ${fmtN(s.received)}, out ${fmtN(s.dispatched ?? 0)}, on hand ${fmtN(s.onHand ?? 0)} ${s.uom ?? ''}` : 'no warehouse record'}${lotq !== undefined ? ` (lot quantity ${fmtN(lotq)})` : ''}${s.otherLots.length ? `; container also holds ${s.otherLots.slice(0, 4).join(', ')}` : ''}`;
  });
  const onHand = ships.reduce((a, s) => a + (s.onHand ?? 0), 0);
  const orderMap = new Map<string, boolean>();
  ships.flatMap(s => s.orders).forEach(o => { const k = o.order.toUpperCase().replace(/[^A-Z0-9]/g, ''); orderMap.set(k, (orderMap.get(k) ?? false) || o.pod); });
  const dispatched = ships.reduce((a, s) => a + (s.dispatched ?? 0), 0);

  const mbs = c.docs.filter(d => !m.copies.has(d.id)).flatMap(d => (d.extraction?.mass_balance ?? []).filter(mb => !mb.lot || lotMatches(mb.lot, t.targets)).map(mb => ({ mb, d })));
  const mbText = mbs.map(({ mb, d }) => [
    mb.produced !== undefined && mb.produced !== null ? `Quantity produced: ${fmtN(mb.produced)} ${mb.uom ?? ''}` : '',
    mb.discarded ? `Discarded / waste: ${fmtN(mb.discarded)}` : '', mb.samples ? `Samples: ${fmtN(mb.samples)}` : '',
    mb.in_stock !== undefined && mb.in_stock !== null ? `Stock on site: ${fmtN(mb.in_stock)}` : '', mb.shipped ? `Shipped: ${fmtN(mb.shipped)}` : '',
    ...(mb.other ?? []).map(o => `${o.label}: ${fmtN(o.quantity)}`), `(source: ${docName(m, d.id)})`,
  ].filter(Boolean).join('\n')).join('\n\n');

  const chain = t.stages.filter(s => s.recs.length).map(s => `${STAGE_LABEL[s.stage]}: ${s.lotQty !== undefined ? fmtN(s.lotQty) + ' ' + (s.lotUom ?? '') + ' of the lot' : s.qty !== undefined ? fmtN(s.qty) + ' ' + (s.uom ?? '') : '-'}${s.level === 'shipment' ? ' [container level only]' : ''}${s.dateFrom ? ', ' + fmtRange(dateOnly(s.dateFrom), dateOnly(s.dateTo)) : ''}`).join('\n');

  const st = c.findingStates ?? {};
  const crit = findings.filter(f => f.sev === 'critical' && !st[f.key!]), maj = findings.filter(f => f.sev === 'major' && !st[f.key!]);
  const aiCrit = (ai?.findings ?? []).filter(f => (f.sev === 'critical' || f.sev === 'major') && !st['ai:' + f.title.toLowerCase().replace(/\d[\d,.]*/g, '#').replace(/\s+/g, ' ').trim()]);
  const dealt = [...findings, ...(ai?.findings ?? []).map(f => ({ ...f, key: 'ai:' + f.title.toLowerCase().replace(/\d[\d,.]*/g, '#').replace(/\s+/g, ' ').trim() }))]
    .filter(f => f.sev !== 'ok' && st[(f as any).key]).map(f => { const x = st[(f as any).key]; return `${x.status === 'accepted' ? 'Accepted' : 'Information added'}: ${f.title}${x.note ? ' (' + x.note.replace(/\s+/g, ' ').slice(0, 200) + ')' : ''}`; });
  const ok = !crit.length && !t.breakAt;
  const summary = [
    t.breakAt ? `Lot traced at lot level up to ${STAGE_LABEL[t.breakAt].toLowerCase()}, where the lot code is no longer recorded; from there the trace is container-level.` : 'Lot traced at lot level through every stage found in the documents.',
    ...crit.map(f => `CRITICAL: ${f.title}.`), ...maj.map(f => `${f.title}.`), ...aiCrit.map(f => `${f.title} (AI review).`),
    ...(dealt.length ? ['', 'Points dealt with:', ...dealt] : []),
  ].join('\n');

  const fields: ReportField[] = [
    { key: 'date', label: 'Date', value: fmtDate(new Date().toISOString().slice(0, 10)) },
    { key: 'by', label: 'Completed by', value: c.completedBy ?? '' },
    { key: 'site', label: 'Site & product', value: [producer, t.product].filter(Boolean).join(' – ') },
    { key: 'lot', label: 'Batch code and BBE selected', value: `Lot code: ${c.lot}${t.matchedCodes.length ? ` (found as ${[...new Set(t.matchedCodes)].slice(0, 5).join(', ')})` : ''}\nBBE: ${(t.bbe ?? []).map(fmtDate).join(', ') || req?.best_before || '-'}`, long: true },
    { key: 'prod', label: 'Production date', value: (t.prodDate ?? []).map(fmtDate).join(', ') || (prodStage?.dateFrom ? fmtRange(dateOnly(prodStage.dateFrom), dateOnly(prodStage.dateTo)) : '') },
    { key: 'timeline', label: 'Timeline of events', value: timelineText(buildTimeline(c, m, t)), long: true },
    { key: 'stock', label: 'Location of quantity and stock', value: [...stockLines, ships.some(s => s.received !== undefined) ? `Total on hand: ${fmtN(onHand)}; dispatched ${fmtN(dispatched)} on ${orderMap.size} orders (${[...orderMap.values()].filter(Boolean).length} with POD)` : ''].filter(Boolean).join('\n'), long: true },
    { key: 'mass', label: 'Mass balance', value: mbText || 'No mass balance in the documents.', long: true },
    { key: 'chain', label: 'Chain (from the documents)', value: chain, long: true },
    { key: 'spec', label: 'Product spec reviewed (file location)', value: '' },
    { key: 'claim', label: 'Product claim, and verified through the trace?', value: claimText(claimChecks(m, t)), long: true },
    (() => { const sd = stdFor(c, m, t); return { key: 'kdes', label: `Key data elements (${sd.name})`, value: eventsText(buildEvents(c, m, t, sd, c.kdeAi), sd), long: true }; })(),
    { key: 'qa', label: 'QA and safety records reviewed', value: qaText(qaRecords(m, t)), long: true },
    { key: 'summary', label: 'Summary of traceability and points for improvement', value: summary, long: true },
    { key: 'result', label: 'Successful trace', value: ok ? 'Yes' : 'No – see points above' },
  ];
  return fields.map(f => ({ ...f, value: c.reportEdits?.[f.key] ?? f.value }));
}

function fmtTime(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** Compact JSON for the AI review: facts per document, chain, shipments, rule findings, report claims. */
export function reviewPayload(c: CaseMeta, m: Model, t: Trace, findings: Finding[]) {
  const docs = c.docs.filter(d => d.extraction).map(d => {
    const x = d.extraction!;
    return {
      id: d.id, name: d.name, type: x.doc_type, title: x.title, issuer: x.issuer, date: x.document_date, readable: x.readable, summary: x.summary,
      email: d.email ? { from: d.email.from, date: d.email.date, subject: d.email.subject } : undefined,
      refs: (x.refs ?? []).slice(0, 25).map(r => `${r.kind}:${r.value}`),
      lots: (x.lots ?? []).slice(0, 15).map(l => [l.code, l.role, l.product, l.production_date && 'prod ' + l.production_date, l.best_before && 'bbe ' + l.best_before, l.quantity !== undefined && l.quantity !== null ? l.quantity + ' ' + (l.uom ?? '') : ''].filter(Boolean).join(' | ')),
      events: (x.events ?? []).slice(0, 20).map(e => [e.type, e.date, e.location, e.to_party && '-> ' + e.to_party, e.quantity !== undefined && e.quantity !== null ? e.quantity + ' ' + (e.uom ?? '') : '', (e.lots ?? []).map(l => `${l.code}${l.quantity ? ' ' + l.quantity : ''}`).join(','), e.container, e.seal, e.vessel && 'vessel ' + e.vessel].filter(Boolean).join(' | ')),
      units: x.units?.length ? `${x.units.length} units listed` : undefined,
      notes: (x.units ?? []).filter(u => u.note || u.label_lot).slice(0, 10).map(u => `${u.id ?? u.sscc}: ${u.note ?? ''} label ${u.label_lot ?? ''}`),
      mass_balance: x.mass_balance, kdes: (x.kdes ?? []).slice(0, 20).map(k => `${k.name}: ${k.value}`),
      trace_request: x.trace_request ?? undefined, report_claims: x.report_claims?.length ? x.report_claims : undefined,
    };
  });
  return {
    request: { lot: c.lot, aliases: c.aliases, bbe: c.bbe, direction: c.direction, requested_at: c.requestedAt },
    matched_lot_codes: t.matchedCodes, upstream_lots: t.upstreamLots, product: t.product, best_before: t.bbe, production_dates: t.prodDate,
    chain: t.stages.filter(s => s.recs.length).map(s => ({ stage: s.stage, qty: s.qty, uom: s.uom, lot_qty: s.lotQty, lot_uom: s.lotUom, level: s.level, from: s.dateFrom, to: s.dateTo, docs: s.docs })),
    lot_code_lost_at: t.breakAt,
    shipments: t.shipments.filter(s => !s.key.startsWith('doc:')).map(s => ({ label: s.label, containers: s.containers, seals: s.seals, refs: s.refs.map(r => `${r.kind}:${r.value}`), other_lots: s.otherLots, received: s.received, dispatched: s.dispatched, on_hand: s.onHand, uom: s.uom, bbe: [...new Set(s.bbes.map(b => b.value))], orders: s.orders.map(o => `${o.order} ${o.qty ?? ''} ${o.date ?? ''} POD:${o.pod ? 'yes' : 'no'}`), docs: s.docs })),
    rule_findings: findings.filter(f => f.sev !== 'ok').map(f => ({ sev: f.sev, title: f.title, detail: f.detail })),
    documents: docs,
    not_read: c.docs.filter(d => d.status !== 'done' && d.status !== 'skipped').map(d => `${d.name}: ${d.status} ${d.error ?? d.note ?? ''}`),
  };
}

export async function exportDocx(title: string, fields: ReportField[], findings: Finding[], ai?: AiReview) {
  const { Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun, WidthType, HeadingLevel, ShadingType } = await import('docx');
  const cell = (text: string, bold = false, shade = false) => new TableCell({
    width: { size: bold ? 30 : 70, type: WidthType.PERCENTAGE },
    shading: shade ? { type: ShadingType.CLEAR, color: 'auto', fill: 'EEF3F7' } : undefined,
    children: text.split('\n').map(l => new Paragraph({ children: [new TextRun({ text: l, bold, size: 20, font: 'Arial' })] })),
  });
  const table = new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: fields.map(f => new TableRow({ children: [cell(f.label, true, true), cell(f.value || ' ')] })) });
  const fl = [...findings.filter(f => f.sev !== 'ok'), ...(ai?.findings ?? []).map(f => ({ ...f, source: 'ai' as const }))]
    .map(f => ({ ...f, detail: f.detail + ((f as any).items?.length ? ' ' + (f as any).items.slice(0, 20).join('; ') + '.' : '') }));
  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: 'Traceability Summary Report', font: 'Arial' })] }),
        new Paragraph({ children: [new TextRun({ text: title, font: 'Arial', size: 22, color: '67747F' })] }),
        new Paragraph({ text: '' }), table, new Paragraph({ text: '' }),
        new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: 'Checks', font: 'Arial' })] }),
        ...fl.map(f => new Paragraph({ children: [new TextRun({ text: `[${f.sev.toUpperCase()}${(f as any).source === 'ai' ? ' · AI' : ''}] ${f.title}. `, bold: true, size: 20, font: 'Arial' }), new TextRun({ text: f.detail, size: 20, font: 'Arial' })] })),
        ...(ai?.narrative ? [new Paragraph({ text: '' }), new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: 'AI review', font: 'Arial' })] }), new Paragraph({ children: [new TextRun({ text: ai.narrative, size: 20, font: 'Arial' })] })] : []),
        new Paragraph({ text: '' }),
        new Paragraph({ children: [new TextRun({ text: 'Generated by SFS Trace from the uploaded documents. Values are extracted by AI and linked by rules; check flagged items against the originals.', italics: true, size: 16, font: 'Arial', color: '67747F' })] }),
      ],
    }],
  });
  return Packer.toBlob(doc);
}

export function download(name: string, data: Blob | string, type = 'text/plain') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
