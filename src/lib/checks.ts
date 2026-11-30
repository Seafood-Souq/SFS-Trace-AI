// Rule-based checks on the trace. Each rule is generic: it works on whatever the documents contained.
import type { CaseMeta, Finding, Rec, Stage } from './types';
import { STAGE_LABEL, STAGE_ORDER as STAGE_ORDER_ALL } from './types';
import type { Model, Trace, Shipment } from './engine';
import { alnum, fmtDate, fmtN, isContainer, lotMatches, uomGroup, variants, dateOnly } from './normalize';
import { buildTimeline, timelineFindings } from './timeline';
import { stdFor } from './standards';
import { buildEvents, eventCoverage, eventsText } from './kevents';

let n = 0;
export const findingKey = (title: string) => title.toLowerCase().replace(/\d[\d,.]*/g, '#').replace(/\s+/g, ' ').trim();
const catFor = (t: string): Finding['cat'] =>
  /\bfiles?\b|readable|could not be read|written two ways|bill of lading references/i.test(t) ? 'documents'
  : /quantit|disagree|mass balance|still in the warehouse|differ by|off by|units/i.test(t) ? 'quantity' : 'break';
const F = (f: Omit<Finding, 'id' | 'source'>): Finding => ({ cat: catFor(f.title), ...f, id: 'r' + n++, source: 'rule', key: findingKey(f.title) });

const docName = (m: Model, id: string) => m.docs.get(id)?.extraction?.title || m.docs.get(id)?.name || id;
const partyOf = (m: Model, recs: Rec[]) => {
  for (const r of recs) if (r.party && !/^\d/.test(r.party)) return r.party;
  for (const r of recs) { const x = m.docs.get(r.docId)?.extraction; const w = x?.parties?.find(p => p.role === 'warehouse')?.name ?? x?.issuer; if (w) return w; }
  return undefined;
};
const shipName = (s: Shipment) => s.containers[0] ?? s.label;
const month = (d?: string) => (d ? d.slice(0, 7) : '');

export function runChecks(c: CaseMeta, m: Model, t: Trace): Finding[] {
  n = 0;
  const out: Finding[] = [];
  const hitRecs = [...t.hits.keys()].map(k => m.byId.get(k)!);
  const realShips = t.shipments.filter(s => !s.key.startsWith('doc:'));
  const lotLabel = c.lot;

  /* --- files that could not be used --- */
  const empty = c.docs.filter(d => d.status === 'empty');
  if (empty.length) out.push(F({ sev: 'major', title: `${empty.length} file${empty.length > 1 ? 's' : ''} arrived empty`, detail: 'These files are 0 bytes, usually cloud (OneDrive / SharePoint) files that were zipped or sent before they downloaded. Ask for them again, or add them here if you have them.', items: empty.map(d => (d.path ? d.path + ' / ' : '') + d.name), docs: [], ask: { to: 'Sender', question: `These ${empty.length} files arrived empty (0 bytes). Please send them again:\n${empty.map(d => '- ' + d.name).join('\n')}` } }));
  const failed = c.docs.filter(d => d.status === 'failed' || d.status === 'unsupported');
  if (failed.length) out.push(F({ sev: 'minor', title: `${failed.length} file${failed.length > 1 ? 's' : ''} could not be read`, detail: 'Retry them from the Documents tab, or convert them (old .doc to .docx, TIFF/GIF to PDF or JPG).', items: failed.map(d => `${d.name}: ${d.error ?? d.note ?? 'not supported'}`), docs: [] }));
  const partial = c.docs.filter(d => d.extraction && d.extraction.readable !== 'yes');
  if (partial.length) out.push(F({ sev: 'minor', title: `${partial.length} document${partial.length > 1 ? 's were' : ' was'} only partly readable`, detail: 'Values from these documents may be incomplete. Check them against the original.', items: partial.map(d => `${docName(m, d.id)}: ${d.extraction!.readability_note ?? d.extraction!.readable}`), docs: partial.map(d => d.id) }));

  /* --- lot found at all --- */
  if (!t.matchedCodes.length) {
    const lots = [...new Set(m.recs.flatMap(r => r.lots.map(l => l.code)))].slice(0, 12);
    out.push(F({ sev: 'critical', title: `Lot ${lotLabel} not found in any document`, detail: lots.length ? `Lot codes found: ${lots.join(', ')}. If one of these is the same lot written differently, add it as an alias.` : 'No lot codes were found in the documents.', docs: [] }));
    return out;
  }

  /* --- where the lot code stops being recorded --- */
  const dropped = realShips.filter(s => s.lotLevel && (['warehouse_receipt', 'warehouse_dispatch', 'warehouse_stock'] as Stage[]).some(st => s.stages[st] && s.stages[st]!.level === 'shipment'));
  if (dropped.length) {
    const wRecs = dropped.flatMap(s => s.recs.map(r => m.byId.get(r)!).filter(r => r.stage.startsWith('warehouse')));
    const who = partyOf(m, wRecs) ?? 'the warehouse';
    const bits = dropped.map(s => {
      const tot = s.received ?? s.stages.factory_dispatch?.qty;
      const unit = s.uom ?? s.stages.factory_dispatch?.uom;
      // the lot quantity stated in the same unit as the container total, from any step before the warehouse
      const lot = (['factory_dispatch', 'transport', 'packing'] as Stage[]).flatMap(st => s.stages[st]?.byDoc ?? [])
        .filter(b => b.lotQty !== undefined && uomGroup(b.lotUom) === uomGroup(unit)).map(b => b.lotQty!).sort((a, b) => b - a)[0];
      const share = lot !== undefined && tot ? ` (${fmtN(lot)} of ${fmtN(tot)} ${unit ?? ''} are this lot` : tot ? ` (${fmtN(tot)} ${unit ?? ''} in the container; the documents do not give this lot's share in ${unit ?? 'that unit'}` : '';
      const others = s.otherLots.length ? `${share ? '; ' : ' ('}also carries ${s.otherLots.slice(0, 4).join(', ')}` : '';
      return `${shipName(s)}${share}${others}${share || others ? ')' : ''}`;
    });
    const mixedC = dropped.filter(s => s.otherLots.length);
    out.push(F({
      sev: mixedC.length ? 'critical' : 'major', stage: 'warehouse_receipt',
      title: `Lot code not recorded at ${who}`,
      detail: `${who} books stock by container/reference, not by lot, for ${dropped.length} shipment${dropped.length > 1 ? 's' : ''}: ${bits.join('; ')}. From here on the trace is container-level: it shows which customers got stock from the container, not from the lot.`,
      impact: mixedC.length ? 'The containers also hold other lots, so a recall by lot code cannot say which pallets to pull. Either the whole container is recalled or affected stock may stay on sale.' : 'A recall would have to pull everything from these containers.',
      docs: [...new Set(wRecs.map(r => r.docId))],
      ask: { to: who, question: dropped.map(s => `Container ${shipName(s)}: which pallet IDs hold lot ${lotLabel}?`).join('\n') },
    }));
  }

  /* --- mixed or relabelled pallets --- */
  const mixed: { r: Rec; label?: string; other: string[] }[] = [];
  const seenUnit = new Set<string>();
  const knownLot = (x: string) => m.recs.some(q => q.lots.some(l => l.norm === alnum(x)));
  for (const r of hitRecs) {
    if (r.src !== 'unit' && r.src !== 'row') continue;
    const note = r.note ?? '';
    const tgt = r.lots.filter(l => lotMatches(l.code, t.targets));
    const others = r.lots.filter(l => !lotMatches(l.code, t.targets)).map(l => l.code);
    const noteLots = (note.match(/\b[A-Z]{1,3}\d{2,4}[A-Z]?\d{0,3}\b/g) ?? []).filter(x => /[A-Z]/.test(x) && knownLot(x));
    const noteOther = noteLots.filter(x => !lotMatches(x, t.targets));
    // label lot: explicit field, or "label(led|s|shows) ... <lot>" in the note
    const lm = note.match(/label(?:led|s)?(?:\s+(?:shows?|as|with))?(?:\s+lot)?\s*:?\s*([A-Z]{1,3}\d{2,4}[A-Z]?\d{0,3})/i);
    const label = r.labelLot ?? (lm && knownLot(lm[1]) ? lm[1] : undefined);
    const labelOther = label && !lotMatches(label, t.targets) ? label : undefined;
    const mixNote = /mix|relabel|labell?ed|rest pallet|merged|lot change|likely contains/i.test(note);
    if ((tgt.length && (others.length || labelOther)) || (mixNote && (noteOther.length || labelOther))) {
      const key = r.ids.find(i => i.kind === 'pallet' || i.kind === 'sscc')?.norm ?? r.id;
      if (seenUnit.has(key)) continue; seenUnit.add(key);
      mixed.push({ r, label: labelOther, other: [...new Set([...others, ...noteOther])] });
    }
  }
  if (mixed.length) {
    const hidden = mixed.filter(x => x.label);
    const desc = mixed.map(x => {
      const p = x.r.ids.find(i => i.kind === 'pallet' || i.kind === 'sscc')?.value ?? 'unit';
      const ship = t.shipments.find(s => s.recs.includes(x.r.id));
      return `pallet ${p}${ship && !ship.key.startsWith('doc:') ? ' on ' + shipName(ship) : ''}: ${x.r.note ?? `lots ${x.r.lots.map(l => l.code).join(' + ')}`}${x.label ? ` (label shows ${x.label})` : ''}`;
    });
    out.push(F({
      sev: hidden.length ? 'critical' : 'major', stage: 'packing',
      title: hidden.length ? `${hidden.length} pallet${hidden.length > 1 ? 's' : ''} hold${hidden.length > 1 ? '' : 's'} this lot under another lot's label${mixed.length > hidden.length ? `, ${mixed.length - hidden.length} more mixed` : ''}` : `${mixed.length} mixed pallet${mixed.length > 1 ? 's' : ''} (this lot and another)`,
      detail: [...mixed.filter(x => x.label), ...mixed.filter(x => !x.label)].map(x => desc[mixed.indexOf(x)]).join('; '),
      impact: hidden.length ? 'A recall searching by lot code will miss these pallets, so affected product stays in circulation.' : 'Mixed pallets need to be traced as both lots.',
      docs: [...new Set(mixed.map(x => x.r.docId))],
      ask: { to: partyOf(m, mixed.map(x => x.r)) ?? 'Factory', question: mixed.map(x => `Where did pallet ${x.r.ids.find(i => i.kind === 'pallet' || i.kind === 'sscc')?.value ?? ''} go, and how many units of lot ${lotLabel} are on it?`).join('\n') },
    }));
  }

  /* --- quantities: factory dispatch vs warehouse receipt, per shipment --- */
  const gaps: string[] = []; let gapA = 0, gapB = 0, gapU = '';
  const gapDocs = new Set<string>();
  for (const s of realShips) {
    const a = s.stages.factory_dispatch ?? s.stages.transport, b = s.stages.warehouse_receipt;
    if (!a || !b) continue;
    const aq = a.lotQty ?? (a.level === 'lot' ? a.qty : undefined), au = a.lotQty !== undefined ? a.lotUom : a.uom;
    // warehouse rarely knows the lot: compare to the lot quantity stated on the UK-side packing list if any
    const bq = b.lotQty ?? undefined, bu = b.lotUom;
    if (aq === undefined || bq === undefined || uomGroup(au) !== uomGroup(bu)) continue;
    if (Math.abs(aq - bq) > 0.5) { gaps.push(`${shipName(s)}: ${fmtN(aq)} dispatched vs ${fmtN(bq)} received`); gapA += aq; gapB += bq; gapU = au ?? ''; [...a.docs, ...b.docs].forEach(d => gapDocs.add(d)); }
  }
  // also across the two sides of the chain (factory total for the lot vs the lot total on receiving-side documents)
  const fd = t.stages.find(s => s.stage === 'factory_dispatch'), wr = t.stages.find(s => s.stage === 'warehouse_receipt');
  const lotByDocType = (types: string[]) => {
    let q = 0, u = '', any = false;
    for (const r of hitRecs) {
      const dt = m.docs.get(r.docId)?.extraction?.doc_type ?? '';
      if (!types.includes(dt) || r.src === 'lot') continue;
      for (const l of r.lots) if (lotMatches(l.code, t.targets) && l.qty !== undefined && r.src === 'event') { q += l.qty; u = u || (l.uom ?? r.uom ?? ''); any = true; }
    }
    return any ? { q, u } : undefined;
  };
  for (const s of realShips) for (const st of ['factory_dispatch', 'transport', 'warehouse_receipt'] as Stage[]) {
    const q = s.stages[st]; if (!q) continue;
    const vals = q.byDoc.filter(b => b.lotQty !== undefined);
    if (vals.length < 2) continue;
    const g0 = uomGroup(vals[0].lotUom);
    const same = vals.filter(v => uomGroup(v.lotUom) === g0);
    const max = Math.max(...same.map(v => v.lotQty!)), min = Math.min(...same.map(v => v.lotQty!));
    if (max - min > 0.5) {
      const hi = same.find(v => v.lotQty === max)!, lo = same.find(v => v.lotQty === min)!;
      gaps.push(`${shipName(s)}: ${docName(m, hi.docId)} ${fmtN(max)} vs ${docName(m, lo.docId)} ${fmtN(min)}`);
      gapA += max; gapB += min; gapU = vals[0].lotUom ?? ''; gapDocs.add(hi.docId); gapDocs.add(lo.docId);
    }
  }
  if (gaps.length) {
    out.push(F({ sev: 'major', stage: 'warehouse_receipt', title: `Supplier and receiving side disagree by ${fmtN(Math.abs(gapA - gapB))} ${gapU}`, detail: `${gaps.join('; ')}. Totals: ${fmtN(gapA)} vs ${fmtN(gapB)}.`, impact: 'Units counted as this lot by the supplier are not counted on the receiving side (or the reverse). Usually a mixed or rest pallet booked under another lot.', docs: [...gapDocs], ask: { to: 'Factory', question: `Please explain the difference for: ${gaps.join('; ')}.` } }));
  } else if (fd?.lotQty !== undefined && wr?.lotQty !== undefined && uomGroup(fd.lotUom) === uomGroup(wr.lotUom) && Math.abs(fd.lotQty - wr.lotQty) > 0.5) {
    out.push(F({ sev: 'major', stage: 'warehouse_receipt', title: `Dispatched and received quantities differ`, detail: `${fmtN(fd.lotQty)} ${fd.lotUom} dispatched as this lot, ${fmtN(wr.lotQty)} ${wr.lotUom} received as this lot.`, docs: [...fd.docs, ...wr.docs] }));
  }

  /* --- best-before consistency --- */
  const lotBbe = new Map<string, string[]>();
  const mixedRec = (r: Rec) => r.lots.length > 1 || !!r.labelLot || /mix|relabel|labell?ed|rest pallet|merged/i.test(r.note ?? '');
  for (const r of m.recs) if (r.bbe && !mixedRec(r) && r.lots.some(l => lotMatches(l.code, t.targets))) {
    const k = month(r.bbe); lotBbe.set(k, [...(lotBbe.get(k) ?? []), r.docId]);
  }
  const lotMonths = [...lotBbe.keys()].filter(Boolean);
  const bbeIssues: string[] = []; const bbeDocs = new Set<string>(); const bbeAsk: string[] = [];
  for (const s of realShips) {
    const wh = s.recs.map(r => m.byId.get(r)!).filter(r => r.stage.startsWith('warehouse') && r.bbe);
    if (!wh.length || !lotMonths.length) continue;
    const whMonths = [...new Set(wh.map(r => month(r.bbe)))];
    // the factory's best-before for this shipment (majority over its lot records)
    const fac = s.recs.map(r => m.byId.get(r)!).filter(r => !r.stage.startsWith('warehouse') && r.bbe && !mixedRec(r) && r.lots.some(l => lotMatches(l.code, t.targets)));
    const facCount = new Map<string, number>(); fac.forEach(r => facCount.set(month(r.bbe), (facCount.get(month(r.bbe)) ?? 0) + 1));
    const facMonth = [...facCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (lotMonths.length === 1 ? lotMonths[0] : undefined);
    if (!facMonth) continue;
    const bad = whMonths.filter(x => x !== facMonth);
    if (bad.length) {
      const perDoc = new Map<string, number>();
      wh.filter(r => month(r.bbe) !== facMonth && r.stage === 'warehouse_receipt').forEach(r => perDoc.set(r.docId, (perDoc.get(r.docId) ?? 0) + (r.qty ?? 0)));
      const q = perDoc.size ? Math.max(...perDoc.values()) : 0;
      bbeIssues.push(`${shipName(s)}: warehouse has ${bad.map(b => fmtDate(wh.find(r => month(r.bbe) === b)!.bbe)).join(', ')}${q ? ` on ${fmtN(q)} ${wh[0].uom ?? ''}` : ''}; lot best-before is ${fmtDate(fac.find(r => month(r.bbe) === facMonth)?.bbe ?? facMonth)}`);
      wh.forEach(r => bbeDocs.add(r.docId)); fac.forEach(r => bbeDocs.add(r.docId));
      bbeAsk.push(`Container ${shipName(s)}: please confirm the best-before. You have ${bad.map(b => fmtDate(wh.find(r => month(r.bbe) === b)!.bbe)).join(', ')}; the supplier shows ${fmtDate(fac.find(r => month(r.bbe) === facMonth)?.bbe ?? facMonth)}.`);
    }
  }
  if (bbeIssues.length) out.push(F({ sev: 'major', stage: 'warehouse_receipt', title: 'Best-before in the warehouse differs from the lot', detail: bbeIssues.join('; ') + '.', impact: 'A stock search by best-before date would miss this stock.', docs: [...bbeDocs], ask: { to: partyOf(m, hitRecs.filter(r => r.stage.startsWith('warehouse'))) ?? 'Warehouse', question: bbeAsk.join('\n') } }));
  if (lotMonths.length > 1 && new Set([...lotBbe.values()].map(d => [...new Set(d)].sort().join())).size > 1) {
    out.push(F({ sev: 'minor', title: 'Documents give different best-before dates for the lot', detail: [...lotBbe.entries()].map(([k, d]) => `${k}: ${[...new Set(d)].map(x => docName(m, x)).join(', ')}`).join('; '), docs: [...new Set([...lotBbe.values()].flat())] }));
  }

  /* --- containers carrying other lots (container-level risk) --- */
  const multi = realShips.filter(s => s.otherLots.length && !dropped.includes(s));
  if (multi.length) out.push(F({ sev: 'info', title: `${multi.length} shipment${multi.length > 1 ? 's' : ''} also carry other lots`, detail: multi.map(s => `${shipName(s)}: ${s.otherLots.slice(0, 6).join(', ')}`).join('; '), docs: [...new Set(multi.flatMap(s => s.docs))] }));

  /* --- seals: a main seal and a customs seal on the same document are one set --- */
  for (const s of realShips) {
    const perDoc = new Map<string, Set<string>>();
    for (const rid of s.recs) { const r = m.byId.get(rid)!; for (const i of r.ids) if (i.kind === 'seal') { if (!perDoc.has(r.docId)) perDoc.set(r.docId, new Set()); perDoc.get(r.docId)!.add(i.norm); } }
    // join seals seen together into groups
    const groups: Set<string>[] = [];
    for (const set of perDoc.values()) {
      const hit = groups.filter(g => [...set].some(x => g.has(x)));
      const merged = new Set<string>([...set, ...hit.flatMap(g => [...g])]);
      for (const h of hit) groups.splice(groups.indexOf(h), 1);
      groups.push(merged);
    }
    if (groups.length > 1) {
      const docsOf = (g: Set<string>) => [...perDoc].filter(([, v]) => [...v].some(x => g.has(x))).map(([d]) => d);
      out.push(F({ sev: 'major', title: `Seal numbers differ for ${shipName(s)}`, detail: 'Documents for the same container give seal numbers that never appear together.', items: groups.map(g => `${[...g].join(' + ')}: ${docsOf(g).map(d => docName(m, d)).join(', ')}`), docs: groups.flatMap(docsOf) }));
    }
    if (s.containers.length > 1) out.push(F({ sev: 'minor', title: `One shipment, ${s.containers.length} container numbers`, detail: `${s.containers.join(', ')} are linked by the same references (${s.refs.map(r => r.value).slice(0, 3).join(', ')}). Check if one is a typo or the shipment was split.`, docs: s.docs }));
  }

  /* --- the same quantity given in different units (1,584 pouches vs 1,584 cases) --- */
  const unitClash: string[] = []; const unitDocs = new Set<string>();
  for (const st of STAGE_ORDER_ALL) {
    const by = t.shipments.flatMap(s => s.stages[st]?.byDoc ?? []);
    const seen = new Map<number, Map<string, Set<string>>>();
    for (const b of by) for (const [q, u] of [[b.qty, b.uom], [b.lotQty, b.lotUom]] as [number | undefined, string | undefined][]) {
      if (q === undefined || !u || q < 10) continue;
      if (!seen.has(q)) seen.set(q, new Map());
      const g = uomGroup(u); const mm = seen.get(q)!;
      if (!mm.has(g)) mm.set(g, new Set()); mm.get(g)!.add(b.docId);
    }
    for (const [q, mm] of seen) if (mm.size > 1) {
      unitClash.push(`${STAGE_LABEL[st]}: ${fmtN(q)} given as ${[...mm].map(([u, d]) => `${u} (${[...d].map(x => docName(m, x)).join(', ')})`).join(' and as ')}`);
      [...mm.values()].forEach(d => d.forEach(x => unitDocs.add(x)));
    }
  }
  if (unitClash.length) out.push(F({ sev: 'minor', title: 'Same quantity given in different units', detail: 'Documents state the same number with different units, so it is unclear whether it counts cases or single units. Check the original documents.', items: unitClash, docs: [...unitDocs], ask: { to: 'Supplier', question: `Please confirm the unit for: ${unitClash.join('; ')}.` } }));

  /* --- mistyped references --- */
  const traceTokens = new Set(hitRecs.flatMap(r => r.ids.flatMap(i => variants(i.value))));
  const ty = m.typos.filter(x => traceTokens.has(x.a) || traceTokens.has(x.b));
  if (ty.length) out.push(F({ sev: 'minor', title: `${ty.length} reference${ty.length > 1 ? 's' : ''} written two ways`, detail: ty.map(x => `${x.b} vs ${x.a}`).join('; ') + '. Treated as the same reference so the trace continues, but a search on one spelling misses the other.', docs: [...new Set([...ty.flatMap(x => x.recsB), ...ty.flatMap(x => x.recsA)].map(r => m.byId.get(r)!.docId))] }));

  /* --- warehouse keys inconsistent (container no. vs PO ref) --- */
  const whRows = hitRecs.filter(r => r.src === 'row' && r.stage === 'warehouse_receipt');
  if (whRows.length) {
    const vals = new Map<string, boolean>();
    for (const r of whRows) for (const i of r.ids) if (i.kind === 'container') vals.set(alnum(i.value), isContainer(i.value));
    const yes = [...vals].filter(v => v[1]).map(v => v[0]), no = [...vals].filter(v => !v[1]).map(v => v[0]);
    if (yes.length && no.length) out.push(F({ sev: 'minor', stage: 'warehouse_receipt', title: 'Warehouse uses different keys for the same kind of record', detail: `Booked under container number: ${yes.join(', ')}. Booked under an order/PO reference instead: ${no.join(', ')}.`, impact: 'Searching the warehouse system by container misses the ones booked by reference.', docs: [...new Set(whRows.map(r => r.docId))] }));
  }

  /* --- pallet IDs not carried between factory and warehouse --- */
  const facUnits = hitRecs.filter(r => (r.src === 'unit' || r.src === 'row') && ['factory_dispatch', 'packing', 'transport'].includes(r.stage) && r.ids.some(i => i.kind === 'sscc' || i.kind === 'pallet'));
  const whUnits = hitRecs.filter(r => r.stage.startsWith('warehouse') && r.ids.some(i => i.kind === 'pallet' || i.kind === 'sscc'));
  if (facUnits.length && whUnits.length) {
    const ft = new Set(facUnits.flatMap(r => r.ids.filter(i => i.kind === 'sscc' || i.kind === 'pallet').flatMap(i => variants(i.value))));
    const shared = whUnits.some(r => r.ids.some(i => variants(i.value).some(v => ft.has(v)) || [...ft].some(f => f.length >= 12 && i.norm.length >= 6 && f.includes(i.norm))));
    const nPal = new Set(facUnits.map(r => r.ids.find(i => i.kind === 'pallet' || i.kind === 'sscc')!.norm)).size;
    if (!shared) out.push(F({ sev: 'minor', title: 'Pallet IDs / SSCCs are not carried into the warehouse system', detail: `The supplier identifies ${nPal} pallets (IDs/SSCCs); the warehouse gives them its own pallet numbers. Pallets can only be matched by count and container.`, impact: 'A pallet-level recall is not possible from the warehouse records alone.', docs: [...new Set([...facUnits, ...whUnits].map(r => r.docId))] }));
  }

  /* --- proof of delivery coverage --- */
  const orders = realShips.flatMap(s => s.orders);
  const uniqOrders = new Map<string, typeof orders[number]>();
  orders.forEach(o => { const k = variants(o.order).slice(-1)[0]; const cur = uniqOrders.get(k); if (!cur) uniqOrders.set(k, { ...o }); else { cur.qty = (cur.qty ?? 0) + (o.qty ?? 0); cur.pod = cur.pod || o.pod; } });
  if (uniqOrders.size) {
    const all = [...uniqOrders.values()], withPod = all.filter(o => o.pod);
    if (withPod.length < all.length) {
      const missing = all.filter(o => !o.pod);
      const custs = [...new Set(all.map(o => o.customer).filter(Boolean))];
      out.push(F({ sev: withPod.length === 0 ? 'major' : 'major', stage: 'customer_delivery', title: `${withPod.length} of ${all.length} sales orders have proof of delivery`, detail: `No POD for: ${missing.slice(0, 12).map(o => `${o.order}${o.qty ? ` (${fmtN(o.qty)})` : ''}${o.date ? ' ' + fmtDate(dateOnly(o.date)) : ''}`).join(', ')}${missing.length > 12 ? ` and ${missing.length - 12} more` : ''}.${custs.length === 1 && /web|order|cash|misc/i.test(custs[0]!) ? ` Every sale is booked to the generic customer code "${custs[0]}", so the end customer is not named.` : ''}`, impact: 'Without delivery proof, "all stock located" rests on the warehouse system only.', docs: [...new Set(realShips.flatMap(s => s.recs.map(r => m.byId.get(r)!)).filter(r => r.stage === 'warehouse_dispatch').map(r => r.docId))], ask: { to: partyOf(m, hitRecs.filter(r => r.stage === 'warehouse_dispatch')) ?? 'Warehouse / haulier', question: `Please upload the POD for orders: ${missing.map(o => o.order).join(', ')}.` } }));
    } else out.push(F({ sev: 'ok', title: `All ${all.length} sales orders have proof of delivery`, detail: '', docs: [] }));
  }

  /* --- vessel named as both fishing vessel and cargo ship --- */
  const nv = (s: string) => alnum(s.replace(/\b(MSC|MV|M\/V|MAERSK|CMA CGM|FV|F\/V)\b/gi, ''));
  const fishing = t.vessels.filter(v => v.role === 'fishing'), cargo = t.vessels.filter(v => v.role === 'cargo');
  const clash = fishing.filter(f => nv(f.name).length >= 4 && cargo.some(c2 => nv(c2.name) === nv(f.name)));
  if (clash.length) {
    const names = [...new Set(clash.map(x => x.name))];
    out.push(F({ sev: 'major', stage: 'source', title: `"${names.join('", "')}" is named as a fishing vessel but is the cargo ship`, detail: `Named as the catch vessel in ${[...new Set(clash.map(x => docName(m, x.docId)))].join(', ')}; it is the carrier on ${[...new Set(cargo.filter(c2 => names.some(nm => nv(nm) === nv(c2.name))).map(x => docName(m, x.docId)))].join(', ')}.`, impact: 'The source of the fish is mis-stated; IUU and MSC claims rest on the real catching vessels.', docs: [...new Set([...clash, ...cargo].map(x => x.docId))], ask: { to: 'Technical', question: 'Confirm the catching vessels from the catch certificate.' } }));
  }

  /* --- transport document references that match nothing --- */
  const bols = new Map<string, Set<string>>();
  for (const r of hitRecs) for (const i of r.ids) if (i.kind === 'bol') { const k = alnum(i.value); if (!bols.has(k)) bols.set(k, new Set()); bols.get(k)!.add(r.docId); }
  const orphan = [...bols].filter(([k, d]) => d.size === 1 && ![...bols.keys()].some(o => o !== k && (o.includes(k) || k.includes(o))));
  if (orphan.length > 1 || (orphan.length === 1 && bols.size > 1)) out.push(F({ sev: 'minor', title: 'Bill of lading references do not match', detail: orphan.map(([k, d]) => `${k} (${docName(m, [...d][0])})`).join('; ') + ' appear in one document only.', docs: [...new Set(orphan.flatMap(([, d]) => [...d]))] }));

  /* --- date order along each shipment --- */
  const dateIssues: string[] = []; const dateDocs = new Set<string>();
  const order: Stage[] = ['production', 'packing', 'factory_dispatch', 'transport', 'warehouse_receipt', 'warehouse_dispatch', 'customer_delivery'];
  const prod = t.prodDate?.[0];
  for (const s of realShips) {
    let prev: { st: Stage; d: string } | undefined;
    if (prod) prev = { st: 'production', d: prod };
    for (const st of order) {
      const q = s.stages[st]; if (!q?.dateFrom) continue;
      const d = dateOnly(q.dateFrom)!;
      if (prev && d < dateOnly(prev.d)! && st !== 'transport') { dateIssues.push(`${shipName(s)}: ${STAGE_LABEL[st]} ${fmtDate(d)} is before ${STAGE_LABEL[prev.st]} ${fmtDate(dateOnly(prev.d))}`); q.docs.forEach(x => dateDocs.add(x)); }
      prev = { st, d };
    }
  }
  if (dateIssues.length) out.push(F({ sev: 'major', title: 'Dates out of order', detail: dateIssues.slice(0, 8).join('; ') + '.', docs: [...dateDocs] }));

  /* --- mass balance --- */
  for (const d of c.docs) if (!m.copies.has(d.id)) for (const mb of d.extraction?.mass_balance ?? []) {
    if (mb.produced === undefined || mb.produced === null) continue;
    if (mb.lot && !lotMatches(mb.lot, t.targets)) continue;
    const parts = [mb.discarded, mb.samples, mb.in_stock, mb.shipped, ...(mb.other ?? []).map(o => o.quantity)].filter(v => typeof v === 'number') as number[];
    if (parts.length < 2) continue;
    const sum = parts.reduce((a, b) => a + b, 0);
    const label = `produced ${fmtN(mb.produced)}${mb.discarded ? `, discarded ${fmtN(mb.discarded)}` : ''}${mb.samples ? `, samples ${fmtN(mb.samples)}` : ''}${mb.in_stock ? `, in stock ${fmtN(mb.in_stock)}` : ''}${mb.shipped ? `, shipped ${fmtN(mb.shipped)}` : ''}${(mb.other ?? []).map(o => `, ${o.label} ${fmtN(o.quantity)}`).join('')} ${mb.uom ?? ''}`;
    if (Math.abs(sum - mb.produced) <= Math.max(1, mb.produced * 0.001)) out.push(F({ sev: 'ok', title: `Mass balance reconciles (${docName(m, d.id)})`, detail: label, docs: [d.id] }));
    else out.push(F({ sev: Math.abs(sum - mb.produced) / mb.produced > 0.02 ? 'major' : 'minor', title: `Mass balance off by ${fmtN(Math.abs(mb.produced - sum))} ${mb.uom ?? ''}`, detail: `${docName(m, d.id)}: ${label}. Accounted for ${fmtN(sum)}.${mb.note ? ' ' + mb.note : ''}`, docs: [d.id], ask: { to: d.extraction?.issuer ?? 'Supplier', question: `The mass balance for lot ${lotLabel} leaves ${fmtN(mb.produced - sum)} ${mb.uom ?? ''} unaccounted for. Where did they go?` } }));
  }

  /* --- warehouse in/out reconcile, stock still on hand --- */
  const whShips = realShips.filter(s => s.received !== undefined);
  if (whShips.length) {
    const rec = whShips.reduce((a, s) => a + (s.received ?? 0), 0), dis = whShips.reduce((a, s) => a + (s.dispatched ?? 0), 0), oh = whShips.reduce((a, s) => a + (s.onHand ?? 0), 0);
    const u = whShips[0].uom ?? '';
    const withOther = whShips.filter(s => s.otherLots.length && (s.onHand ?? 0) > 0);
    const onHandShips = whShips.filter(s => (s.onHand ?? 0) > 0);
    out.push(F({
      sev: withOther.length ? 'major' : 'info', stage: 'warehouse_stock',
      title: `${fmtN(oh)} ${u} still in the warehouse${withOther.length ? ', not all of it this lot' : ''}`,
      detail: `Received ${fmtN(rec)}, dispatched ${fmtN(dis)}, on hand ${fmtN(oh)} ${u} across ${whShips.length} shipment${whShips.length > 1 ? 's' : ''}${onHandShips.length ? ` (${onHandShips.map(s => `${shipName(s)} ${fmtN(s.onHand)}`).join(', ')})` : ''}.${withOther.length ? ` ${withOther.map(shipName).join(', ')} also carr${withOther.length > 1 ? 'y' : 'ies'} ${[...new Set(withOther.flatMap(s => s.otherLots))].slice(0, 5).join(', ')}, so the stock figure is for the container, not the lot.` : ''}`,
      docs: [...new Set(whShips.flatMap(s => [...(s.stages.warehouse_receipt?.docs ?? []), ...(s.stages.warehouse_stock?.docs ?? [])]))],
    }));
  }

  /* --- missing links in the chain --- */
  const hasStage = (st: Stage) => t.stages.some(x => x.stage === st && x.recs.length);
  const noReceipt = realShips.filter(s => (s.stages.factory_dispatch || s.stages.transport) && !s.stages.warehouse_receipt && !s.stages.customer_delivery && !s.stages.warehouse_dispatch);
  if (noReceipt.length) {
    const all = c.direction !== 'backward' && !hasStage('warehouse_receipt') && !hasStage('customer_delivery');
    out.push(F({
      sev: 'major', stage: 'warehouse_receipt',
      title: all ? 'Trace stops at dispatch: no receiving documents' : `No receipt found for ${noReceipt.length} shipment${noReceipt.length > 1 ? 's' : ''}`,
      detail: all ? 'Nothing from the receiving side (goods receipt, warehouse records, delivery notes) links to the shipped lot.' : 'These shipments were dispatched, but no goods receipt or warehouse record mentions them.',
      items: noReceipt.map(s => `${shipName(s)}: ${s.docs.map(d => docName(m, d)).slice(0, 3).join(', ')}`),
      impact: 'The trail stops at dispatch: it cannot show where this stock went.',
      docs: [...new Set(noReceipt.flatMap(s => s.docs))],
      ask: { to: 'Supply chain / warehouse', question: `Please send the goods receipt note and warehouse transactions for: ${noReceipt.map(shipName).join(', ')}.` },
    }));
  }
  if (c.direction !== 'forward' && !hasStage('source') && !hasStage('raw_receipt') && !t.upstreamLots.length)
    out.push(F({ sev: 'minor', title: 'No source or raw-material evidence', detail: 'Nothing links the lot back to raw-material lots, a catch certificate or a farm.', docs: [] }));

  /* --- consistent container + seal across documents --- */
  const goodShips = realShips.filter(s => s.docs.length >= 3 && s.containers.length === 1 && !out.some(f => f.title.includes(s.containers[0])));
  if (goodShips.length) out.push(F({ sev: 'ok', title: `Container and seal agree across documents for ${goodShips.length} shipment${goodShips.length > 1 ? 's' : ''}`, detail: goodShips.map(s => `${shipName(s)} (${s.docs.length} documents)`).join(', '), docs: [] }));

  /* --- key data elements against the standard for this commodity --- */
  try {
    const sd = stdFor(c, m, t);
    const cov = eventCoverage(buildEvents(c, m, t, sd, c.kdeAi), sd);
    const weak = cov.order.map(k => ({ k, v: cov.by.get(k)! })).filter(x => x.v.missing.size || x.v.doubts);
    if (weak.length) out.push(F({ sev: cov.pct < 50 ? 'major' : 'minor', title: `${sd.short} KDEs: ${cov.pct}% of required data found${cov.doubts ? `, ${cov.doubts} values to confirm` : ''}`,
      detail: `Checked against ${sd.name}${sd.auto ? ` (${sd.why})` : ''}. Confirm or fill them on the KDEs tab, or use "Request missing data" there to ask each supplier.`,
      items: weak.map(({ k, v }) => { const miss = [...v.missing.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l); return `${k} (${v.need ? Math.round(v.have / v.need * 100) : 0}%${v.doubts ? `, ${v.doubts} to confirm` : ''})${miss.length ? ': ' + miss.slice(0, 8).join(', ') + (miss.length > 8 ? '…' : '') : ''}`; }), docs: [], cat: 'documents' }));
  } catch { /* best effort */ }

  /* --- the sequence of events --- */
  try { for (const f of timelineFindings(buildTimeline(c, m, t))) out.push(F(f)); } catch { /* timeline is best effort */ }

  const rank = { critical: 0, major: 1, minor: 2, info: 3, ok: 4 } as const;
  return out.sort((a, b) => rank[a.sev] - rank[b.sev]);
}
