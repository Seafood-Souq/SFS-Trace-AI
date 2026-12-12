// One trace in the WWF demo design: header, four steps (Summary, Resolve, Requests, Report), the reading screen
// and the documents library. Every number comes from the existing engine (traceData / resolve), unchanged.
import React, { useEffect, useMemo, useState } from 'react';
import type { CaseMeta, Doc, Profile, Stage } from '../lib/types';
import { STAGE_ORDER, stageLabel } from '../lib/types';
import type { Settings } from '../lib/store';
import { traceData, STATUS_TAG, reviewStale, AUTO_REVIEW_MS, type TraceData } from '../lib/traceData';
import { buildResolve, issueRows } from '../lib/resolve';
import { buildTimeline } from '../lib/timeline';
import { eventsCsv } from '../lib/kevents';
import { proposeSplit, type SplitGroup } from '../lib/split';
import { reviewPayload, download } from '../lib/report';
import { caseCost, fmtUsd } from '../lib/cost';
import { health, type Pace } from '../lib/pipeline';
import { alnum, fmtDate, fmtN } from '../lib/normalize';
import { DropZone, Ext, Modal, useToast, type PickedFile } from '../components/ui';
import { SeaCtx, StagePanel, DocDetail, SplitModal, CostCard } from './CaseView';
import { Resolve } from './Resolve';
import { Requests } from './Requests';
import { ReportStep } from './ReportStep';

export type Step = 'summary' | 'resolve' | 'requests' | 'report' | 'documents' | 'reading';
const goto = (c: CaseMeta, step: Step, doc?: string) => { location.hash = `#trace/${c.id}/${step}${doc ? '/' + encodeURIComponent(doc) : ''}`; };

interface Props {
  c: CaseMeta; step: Step; doc?: string; settings: Settings; profiles: Profile[]; setProfiles: (f: (p: Profile[]) => Profile[]) => void;
  update: (fn: (c: CaseMeta) => CaseMeta) => void; running: boolean;
  onRetry: (ids?: string[], full?: boolean) => void; onSkip: (ids: string[]) => void; onStop: () => void; onResume: () => void; onAddFiles: (f: PickedFile[]) => void;
  onReview: () => void; onDelete: () => void; onSplit: (g: SplitGroup[], keepLoose: boolean) => void;
}

export function TraceView(p: Props) {
  const { c, step, update } = p;
  const d = useMemo(() => traceData(c), [c]);
  const secs = useMemo(() => buildResolve(c, d), [c, d]);
  const [toast, showToast] = useToast();
  const [confirmDel, setConfirmDel] = useState(false);
  const [adding, setAdding] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const busy = c.status === 'processing' || p.running;
  const reading = busy || c.docs.some(x => x.status === 'reading');
  if (step === 'reading' || (reading && step === 'summary' && !c.docs.some(x => x.status === 'done'))) return <SeaCtx.Provider value={d.std.id !== 'fsma'}><Reading {...p} d={d} /></SeaCtx.Provider>;

  const issues = issueRows(secs);
  const openIssues = issues.filter(r => r.status === 'open');
  const reqs = c.requests ?? [];
  const asked = Object.keys(c.asks ?? {}).length;
  const splitGroups = !c.splitDismissed && c.status !== 'processing' ? proposeSplit(c, d.m) : null;
  const reqDoc = c.docs.find(x => x.extraction?.trace_request);
  const reqBy = reqDoc?.extraction?.issuer;
  const reqAt = c.requestedAt ?? reqDoc?.extraction?.trace_request?.requested_at ?? undefined;
  const country = d.g?.companies.length ? [...d.m.docs.values()].flatMap(x => x.extraction?.parties ?? []).find(x => x.name === d.supplier && x.country)?.country : undefined;
  const stepState = {
    summary: 'Trace status',
    resolve: openIssues.length ? `${openIssues.length} open issue${openIssues.length > 1 ? 's' : ''}` : issues.length ? 'All issues handled' : 'Nothing to resolve',
    requests: reqs.some(r => r.status === 'replied') ? `${reqs.filter(r => r.status === 'replied').length} replied` : reqs.some(r => r.sentAt) ? `${reqs.filter(r => r.sentAt).length} sent` : asked ? `${asked} item${asked > 1 ? 's' : ''} to send` : 'None yet',
    report: c.closedAt ? 'Downloaded' : 'Draft',
  };
  const STEPS: [Step, string][] = [['summary', 'Summary'], ['resolve', 'Resolve'], ['requests', 'Requests'], ['report', 'Report']];
  const idx = STEPS.findIndex(s => s[0] === step);
  const docsCount = c.docs.filter(x => x.partKind !== 'archive').length;
  const docName = (id: string) => d.m.docs.get(id)?.extraction?.title ?? d.m.docs.get(id)?.name ?? id;
  const cost = caseCost(c);

  return (
    <SeaCtx.Provider value={d.std.id !== 'fsma'}>
      <div className="page">
        <div className="th">
          <div>
            <a className="back" href={step === 'documents' ? `#trace/${c.id}/summary` : '#traces'}>← {step === 'documents' ? 'Back to trace' : 'Traces'}</a>
            <div className="h1" style={{ marginTop: 6 }}>{step === 'documents' ? `Documents · ${docsCount}` : [d.product ?? c.name, c.lot && `lot ${c.lot}`].filter(Boolean).join(' · ')}</div>
            {step !== 'documents' && <>
              <div className="sub" style={{ marginTop: 4 }}>{[d.supplier && [d.supplier, country].filter(Boolean).join(', '), reqBy && `requested by ${reqBy}${reqAt ? ' on ' + fmtDate(reqAt.slice(0, 10)) : ''}`].filter(Boolean).join(' · ')}{(d.supplier || reqBy) ? ' · ' : ''}<span className={'tag ' + STATUS_TAG[d.status]}>{d.status}</span></div>
              <div className="small muted" style={{ marginTop: 3 }}>{[c.traceId && `Trace ${c.traceId}`, `created ${new Date(c.tracedAt ?? c.created).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}${c.completedBy ? ' by ' + c.completedBy : ''}`, d.std.name, c.lastChange && `last change ${new Date(c.lastChange).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`, cost.calls ? `AI cost ${fmtUsd(cost.usd)}` : ''].filter(Boolean).join(' · ')}</div>
            </>}
          </div>
          <div className="row" style={{ position: 'relative' }}>
            {step === 'documents' ? <button className="btn ghost" onClick={() => setAdding(true)}>+ Add documents</button>
              : <button className="btn ghost" onClick={() => goto(c, 'documents')}>Documents <span className="cnt">{docsCount}</span></button>}
            <More items={[
              { label: 'Download raw data (.json)', on: () => d.t && download(`${alnum(c.name)}_trace.json`, JSON.stringify({ case: { ...c, parts: c.parts.map(x => ({ ...x, sheets: undefined })) }, trace: { ...d.t, hits: Object.fromEntries(d.t.hits) }, findings: d.rules, payload: reviewPayload(c, d.m, d.t, d.rules) }, null, 2), 'application/json') },
              { label: 'Export KDEs (.csv)', on: () => d.g && download(`${alnum(c.name)}_KDEs.csv`, '﻿' + eventsCsv(d.g.events, d.std, docName), 'text/csv') },
              { label: 'Add documents', on: () => setAdding(true) },
              { label: 'Read all again', on: () => p.onRetry(c.docs.filter(x => x.status === 'done' || x.status === 'failed').map(x => x.id)) },
              { label: 'Delete trace', danger: true, on: () => setConfirmDel(true) },
            ]} />
          </div>
        </div>

        {c.blocked && !p.running && <div className="note red" style={{ marginTop: 12 }}><b>Reading paused.</b> {c.blocked} <button className="link" onClick={p.onResume}>Resume</button></div>}
        {reading && <div className="note" style={{ marginTop: 12 }}><span className="spin" style={{ width: 12, height: 12, marginRight: 8, verticalAlign: -2 }} />Still reading: {c.docs.filter(x => x.status === 'done').length} of {c.docs.filter(x => !['skipped', 'empty', 'unsupported'].includes(x.status)).length} documents. <a href={`#trace/${c.id}/reading`}>Watch the chain build</a></div>}
        {!reading && c.docs.some(x => x.status === 'failed') && <div className="note amber" style={{ marginTop: 12 }}><b>{c.docs.filter(x => x.status === 'failed').length} document(s) could not be read.</b> <button className="link" onClick={() => p.onRetry()}>Retry</button> or open Documents to see why.</div>}
        {splitGroups && step !== 'documents' && (
          <div className="splitbanner" style={{ marginTop: 12 }}>
            <div className="grow"><b>These documents look like {splitGroups.filter(g => g.key !== 'loose').length} separate traces.</b> <span className="muted">{splitGroups.filter(g => g.key !== 'loose').slice(0, 4).map(g => g.label).join(' · ')}</span>
              <div className="small muted">They share no lot, container, order or bill of lading. Split them so each trace follows one product; every reading is kept.</div></div>
            <button className="btn sm" onClick={() => setSplitOpen(true)}>Review and split</button>
            <button className="btn ghost sm" onClick={() => update(x => ({ ...x, splitDismissed: true }))}>Keep as one trace</button>
          </div>
        )}
        {!c.lot && step !== 'documents' && <div className="note amber" style={{ marginTop: 12 }}>No lot code found in the documents. <LotInput c={c} update={update} /></div>}

        {step !== 'documents' && <div className="steps">{STEPS.map(([k, l], i) => (
          <a key={k} href={`#trace/${c.id}/${k}`} className={(k === step ? 'on' : '') + (i < idx ? ' done' : '')}><i>{i < idx ? '✓' : i + 1}</i><span>{l}<small>{stepState[k as keyof typeof stepState]}</small></span></a>
        ))}</div>}

        {(step === 'summary' || step === 'resolve') && reviewStale(c) && <StaleNote c={c} auto={p.settings.autoReview !== false} onReview={p.onReview} />}
        {step === 'summary' && <Summary c={c} d={d} secs={secs} onReview={p.onReview} update={update} />}
        {step === 'resolve' && <Resolve c={c} d={d} secs={secs} update={update} showToast={showToast} onAddFiles={p.onAddFiles} />}
        {step === 'requests' && <Requests c={c} d={d} secs={secs} update={update} settings={p.settings} profiles={p.profiles} setProfiles={p.setProfiles} showToast={showToast} onAddFiles={p.onAddFiles} />}
        {step === 'report' && <ReportStep c={c} d={d} update={update} showToast={showToast} />}
        {step === 'documents' && <Documents c={c} d={d} sel={p.doc} onRetry={p.onRetry} onSkip={p.onSkip} />}

        {adding && <Modal title="Add documents" onClose={() => setAdding(false)}><DropZone onFiles={f => { setAdding(false); p.onAddFiles(f); showToast(`Adding ${f.length} file${f.length > 1 ? 's' : ''}. They are read and the trace updates.`); }} /></Modal>}
        {splitOpen && splitGroups && <SplitModal c={c} groups={splitGroups} onClose={() => setSplitOpen(false)} onSplit={(g, k) => { setSplitOpen(false); p.onSplit(g, k); }} />}
        {confirmDel && <Modal title="Delete this trace?" onClose={() => setConfirmDel(false)} footer={<>
          <button className="btn ghost sm" onClick={() => setConfirmDel(false)}>Cancel</button>
          <button className="btn sm" style={{ background: 'var(--red)' }} onClick={() => { setConfirmDel(false); p.onDelete(); }}>Delete trace</button></>}>
          <div className="sub">“{c.name}” and its {c.docs.length} documents will be removed from this browser. This cannot be undone. Your original files are not affected.</div></Modal>}
        {toast}
      </div>
    </SeaCtx.Provider>
  );
}

/** The trace changed after the AI review ran (typed values, added events, new documents). */
function StaleNote({ c, auto, onReview }: { c: CaseMeta; auto: boolean; onReview: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => { if (!auto) return; const i = setInterval(() => tick(n => n + 1), 15000); return () => clearInterval(i); }, [auto]);
  const at = c.lastChange ? Date.parse(c.lastChange) : Date.now();
  const left = Math.max(0, Math.ceil((at + AUTO_REVIEW_MS - Date.now()) / 60000));
  return <div className="note amber spread" style={{ marginTop: 12, flexWrap: 'nowrap' }}>
    <span><b>Changed since the last AI review</b> ({new Date(c.aiReview!.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}). Chain, checks and KDEs are up to date; the AI review is not.
      {auto ? ` They run again automatically ${left ? `in about ${left} min` : 'shortly'} once you stop editing.` : ' Automatic re-runs are off (Profile and settings).'}</span>
    <button className="btn sm" style={{ flex: 'none' }} onClick={onReview}>Run again now</button>
  </div>;
}

function LotInput({ c, update }: { c: CaseMeta; update: Props['update'] }) {
  const [v, setV] = useState('');
  return <span className="row" style={{ display: 'inline-flex', marginLeft: 6 }}><input className="in" style={{ width: 220, padding: '5px 9px' }} placeholder="Type the lot to trace" value={v} onChange={e => setV(e.target.value)} onKeyDown={e => e.key === 'Enter' && v.trim() && update(x => ({ ...x, lot: v.trim() }))} /><button className="btn sm" disabled={!v.trim()} onClick={() => update(x => ({ ...x, lot: v.trim() }))}>Trace</button></span>;
}

export function More({ items }: { items: { label: string; on: () => void; danger?: boolean }[] }) {
  const [o, setO] = useState(false);
  return <div style={{ position: 'relative' }}>
    <button className="btn ghost" onClick={() => setO(!o)} aria-label="More actions" aria-expanded={o}>⋯</button>
    {o && <><div style={{ position: 'fixed', inset: 0, zIndex: 30 }} onClick={() => setO(false)} />
      <div className="menu">{items.map(i => <button key={i.label} style={i.danger ? { color: 'var(--red-d)' } : undefined} onClick={() => { setO(false); i.on(); }}>{i.label}</button>)}</div></>}
  </div>;
}

/* ================================================================== */
/* The chain: steps grouped in phases                                  */
/* ================================================================== */
const PHASES: { n: string; st: Stage[] }[] = [
  { n: 'Source', st: ['source', 'raw_receipt'] }, { n: 'Processing', st: ['production', 'packing', 'factory_dispatch'] }, { n: 'Logistics', st: ['transport'] },
  { n: 'Warehouse', st: ['warehouse_receipt', 'warehouse_stock', 'warehouse_dispatch'] }, { n: 'Distribution', st: ['customer_delivery'] },
];
const CORE: Stage[] = ['source', 'raw_receipt', 'production', 'factory_dispatch', 'transport', 'warehouse_receipt', 'warehouse_dispatch', 'customer_delivery'];
interface Box { st: Stage; name: string; cls: string; lvl: string; q?: string; u?: string; iss: number; present: boolean; brk: boolean }

function boxes(d: TraceData, sea: boolean): Box[] {
  const t = d.t;
  const present = new Set((t?.stages ?? []).filter(s => s.recs.length).map(s => s.stage));
  const want = STAGE_ORDER.filter(s => present.has(s) || CORE.includes(s));
  return want.map(st => {
    const s = t?.stages.find(x => x.stage === st && x.recs.length);
    const iss = d.open.filter(f => f.stage === st && f.sev !== 'info').length;
    if (!s) return { st, name: stageLabel(st, sea), cls: 'none', lvl: 'Missing', iss, present: false, brk: false };
    const q = s.lotQty ?? s.qty, u = s.lotQty !== undefined ? s.lotUom : s.uom;
    const cls = s.level === 'lot' ? 'lotl' : s.level === 'shipment' ? 'ship' : 'src';
    return { st, name: stageLabel(st, sea), cls, lvl: s.level === 'lot' ? 'Lot level' : s.level === 'shipment' ? 'Container' : 'Source', q: q !== undefined ? fmtN(q) : '–', u: u ?? '', iss, present: true, brk: t?.breakAt === st };
  });
}

function StageBox({ b, sel, wait, onClick }: { b: Box; sel?: boolean; wait?: boolean; onClick?: () => void }) {
  return <button className={`stage ${wait ? 'wait' : b.cls}${b.brk && !wait ? ' brk' : ''}${sel ? ' sel' : ''}`} disabled={wait} onClick={onClick} aria-expanded={sel}>
    {!wait && b.iss > 0 && <span className="bd" title={`${b.iss} open issue${b.iss > 1 ? 's' : ''}`}>{b.iss}</span>}
    <span className="lvl">{wait ? (b.present ? b.lvl : '') : b.lvl}</span><span className="nm">{b.name}</span>
    <span className="qq">{wait ? '…' : b.present ? b.q : <span className="d">no document</span>} <span className="u">{wait || !b.present ? '' : b.u}</span></span>
  </button>;
}

function PhaseChain({ d, sel, onSel, open, setOpen }: { d: TraceData; sel?: Stage; onSel: (s?: Stage) => void; open: number[]; setOpen: (o: number[]) => void }) {
  const sea = React.useContext(SeaCtx) !== false;
  const bx = boxes(d, sea);
  const phases = PHASES.map(p => ({ ...p, b: bx.filter(x => p.st.includes(x.st)) })).filter(p => p.b.length);
  const toggle = (i: number) => setOpen(open.includes(i) ? open.filter(x => x !== i) : [...open, i].slice(-2));
  return <div className="chain">
    {phases.map((p, i) => {
      const iss = p.b.reduce((a, x) => a + x.iss, 0), brk = p.b.some(x => x.brk), missing = p.b.some(x => !x.present);
      const arr = i ? <span className="arrow" aria-hidden="true">→</span> : null;
      if (open.includes(i)) return <React.Fragment key={p.n}>{arr}<div className="phg" style={{ flex: `${p.b.length + 0.5} 1 0` }}>
        <button className="phh" onClick={() => toggle(i)} aria-expanded="true"><span>{p.n} · {p.b.length} step{p.b.length > 1 ? 's' : ''}</span><span aria-hidden="true">✕</span></button>
        <div className="phs">{p.b.map((b, k) => <React.Fragment key={b.st}>{k > 0 && <span className="arrow" aria-hidden="true">→</span>}<StageBox b={b} sel={sel === b.st} onClick={() => onSel(sel === b.st ? undefined : b.st)} /></React.Fragment>)}</div></div></React.Fragment>;
      if (!iss && !brk && !missing) return <React.Fragment key={p.n}>{arr}<button className="phf" onClick={() => toggle(i)} aria-expanded="false" title="No issues"><span style={{ color: 'var(--green)', fontWeight: 800 }}>✓</span><b>{p.n}</b><span className="sub">{p.b.length} step{p.b.length > 1 ? 's' : ''}</span></button></React.Fragment>;
      const cls = p.b.find(x => x.present)?.cls ?? 'none';
      return <React.Fragment key={p.n}>{arr}<button className={`stage ${cls}${brk ? ' brk' : ''}`} style={{ flex: '2 1 0' }} onClick={() => toggle(i)} aria-expanded="false">
        {iss > 0 && <span className="bd">{iss}</span>}<span className="lvl">{p.b.length} step{p.b.length > 1 ? 's' : ''}{missing ? ' · gap' : ''}</span><span className="nm" style={{ fontSize: 13.5 }}>{p.n}</span>
        <span className="d">{p.b.map(x => x.name).join(' → ')}</span><span className="more">Expand ›</span></button></React.Fragment>;
    })}
  </div>;
}

const Legend = () => <div className="legend"><span><i style={{ background: 'var(--blue)' }} />source</span><span><i style={{ background: 'var(--green)' }} />lot recorded</span><span><i style={{ background: '#E0A030' }} />container / order only</span><span><i style={{ background: 'var(--red)' }} />issues</span></div>;

/* ================================================================== */
/* Reading                                                             */
/* ================================================================== */
function Reading(p: Props & { d: TraceData }) {
  const { c, d } = p;
  const sea = d.std.id !== 'fsma';
  const [pace, setPace] = useState<Pace | null>(null);
  const busy = c.status === 'processing' || p.running;
  useEffect(() => {
    if (!busy) { setPace(null); return; }
    let on = true; const tick = () => health().then(h => on && setPace(h.pace ?? null));
    tick(); const i = setInterval(tick, 4000); return () => { on = false; clearInterval(i); };
  }, [busy]);
  const toRead = c.docs.filter(x => !['skipped', 'empty', 'unsupported'].includes(x.status) && x.partKind !== 'archive');
  const done = toRead.filter(x => ['done', 'failed'].includes(x.status)).length;
  const reading = c.docs.find(x => x.status === 'reading');
  const bx = boxes(d, sea);
  const found = bx.filter(b => b.present).length;
  const lots = new Set(c.docs.flatMap(x => x.extraction?.lots ?? []).map(l => alnum(l.code))).size;
  const companies = new Set(c.docs.flatMap(x => x.extraction?.parties ?? []).filter(x => !['vessel', 'port', 'other'].includes(x.role)).map(x => x.name.toLowerCase().split(/\s+/).slice(0, 2).join(' '))).size;
  const paused = !busy && c.docs.some(x => x.status === 'queued');
  const ready = !busy && !paused;
  const kp: [string, string][] = [[`${done} / ${toRead.length}`, 'documents read'], [String(lots), 'lots found'], [`${found} / ${bx.length}`, 'chain steps found'], [String(companies), 'companies'], [String(d.open.filter(f => f.sev !== 'info').length), 'issues found']];
  const skipped = c.docs.filter(x => x.status === 'skipped' && x.partKind !== 'archive').length;
  return (
    <div className="page">
      <a className="back" href="#traces">← Traces</a>
      <div className="h1" style={{ marginTop: 6 }}>{ready ? 'Trace ready' : 'Reading documents'}</div>
      <div className="sub">{ready ? `${found} of ${bx.length} chain steps found. ${d.open.filter(f => f.sev !== 'info').length} issues${d.open.some(f => f.cat === 'break') ? `, including ${d.open.filter(f => f.cat === 'break').length} break${d.open.filter(f => f.cat === 'break').length > 1 ? 's' : ''} in the chain` : ''}.` : 'The chain builds as each step is linked. You can leave this page.'}{c.traceId ? ` · Trace ${c.traceId}` : ''}</div>
      <div className="card pad" style={{ marginTop: 16 }}>
        <div className="readline">
          <span className="small muted">{ready ? (c.aiReview && !c.aiReview.at ? 'Reviewing the linked documents with SFS AI…' : 'Done') : paused ? 'Paused' : reading ? `Reading ${reading.extraction?.title ?? reading.name}…` : 'Linking records…'}</span>
          <div className="row"><span className="small muted">{done} of {toRead.length} documents read{skipped ? ` · ${skipped} not sent (copies, templates, empty)` : ''}</span>
            {busy && <button className="btn ghost sm" onClick={p.onStop}>Pause</button>}
            {paused && <button className="btn ghost sm" onClick={p.onResume}>Resume</button>}
            {ready && <a className="btn sm" href={`#trace/${c.id}/summary`}>See summary →</a>}</div>
        </div>
        <div className="bar"><i style={{ width: (toRead.length ? Math.round(done / toRead.length * 100) : 100) + '%' }} /></div>
        {pace && pace.pausedForMs > 0 && <div className="small" style={{ marginTop: 8, color: 'var(--amber)', fontWeight: 600 }}>SFS AI asked us to slow down (rate limit). Waiting {Math.ceil(pace.pausedForMs / 1000)}s, then reading {pace.limit} at a time. Nothing is lost.</div>}
        {c.blocked && <div className="note red" style={{ marginTop: 10 }}><b>Reading paused.</b> {c.blocked}</div>}
        <div className="chain" style={{ marginTop: 6 }}>{bx.map((b, i) => <React.Fragment key={b.st}>{i > 0 && <span className="arrow" aria-hidden="true">→</span>}<StageBox b={b} wait={!b.present && !ready} onClick={() => ready && (location.hash = `#trace/${c.id}/summary`)} /></React.Fragment>)}</div>
        <div className="kpis" style={{ marginTop: 12 }}>{kp.map(([v, l]) => <div key={l} className="kpi" style={{ boxShadow: 'none' }}><div className="v" style={{ fontSize: 19 }}>{v}</div><div className="l">{l}</div></div>)}</div>
      </div>
    </div>
  );
}

/* ================================================================== */
/* Summary                                                             */
/* ================================================================== */
function Summary({ c, d, secs, onReview, update }: { c: CaseMeta; d: TraceData; secs: ReturnType<typeof buildResolve>; onReview: () => void; update: Props['update'] }) {
  const t = d.t;
  const [sel, setSel] = useState<Stage | undefined>();
  const [open, setOpen] = useState<number[]>([]);
  const [passed, setPassed] = useState(false);
  if (!t) return <div className="card pad sub">{c.docs.some(x => x.status === 'done') ? 'Type the lot to trace above to build the chain.' : 'Nothing read yet.'}</div>;
  const ships = t.shipments.filter(s => !s.key.startsWith('doc:'));
  const orders = new Map<string, boolean>(); ships.forEach(s => s.orders.forEach(o => orders.set(alnum(o.order), (orders.get(alnum(o.order)) ?? false) || o.pod)));
  const onHand = ships.reduce((a, s) => a + (s.onHand ?? 0), 0);
  const cm = d.open.filter(f => f.sev === 'critical' || f.sev === 'major').length;
  const tl = buildTimeline(c, d.m, t);
  const sea = d.std.id !== 'fsma';
  const openStage = (st: Stage) => { const i = PHASES.filter(p => boxes(d, sea).some(b => p.st.includes(b.st))).findIndex(p => p.st.includes(st)); if (i >= 0 && !open.includes(i)) setOpen([...open, i].slice(-2)); setSel(st); };
  const kpis: { v: string; l: string; red?: boolean; on: () => void }[] = [
    { v: String(c.docs.filter(x => x.status === 'done').length), l: 'documents read', on: () => goto(c, 'documents') },
    { v: String(ships.length), l: `container${ships.length !== 1 ? 's' : ''}${ships[0]?.containers[0] ? ' · ' + ships.map(s => s.containers[0]).filter(Boolean).slice(0, 2).join(', ') : ''}`, on: () => openStage('transport') },
    { v: orders.size ? `${[...orders.values()].filter(Boolean).length}/${orders.size}` : '–', l: 'orders with proof of delivery', on: () => openStage('customer_delivery') },
    { v: ships.some(s => s.received !== undefined) ? fmtN(onHand) : '–', l: `${ships[0]?.uom ?? 'units'} still in warehouse`, on: () => openStage('warehouse_receipt') },
    { v: String(cm), l: 'open critical / major issues', red: cm > 0, on: () => goto(c, 'resolve') },
  ];
  const issues = issueRows(secs);
  const openRows = issues.filter(r => r.status === 'open');
  const by = [...openRows.reduce((m, r) => m.set(r.who, (m.get(r.who) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const ok = d.all.filter(f => f.sev === 'ok');
  const verified = (d.g?.lines ?? []).filter(l => l.need > 0 && l.have === l.need && !l.lotLost).slice(0, 5);
  const breaks = d.open.filter(f => f.cat === 'break' || (f.sev === 'critical' && f.stage)).slice(0, 5);
  const ai = c.aiReview;
  return (
    <div>
      <div className="kpis" style={{ marginTop: 0 }}>{kpis.map(k => <button key={k.l} className="kpi" onClick={k.on}><div className="v" style={k.red ? { color: 'var(--red)' } : undefined}>{k.v}</div><div className="l">{k.l}</div></button>)}</div>
      <div className="card pad" style={{ marginTop: 16 }}>
        <div className="spread"><h3 style={{ margin: 0 }}>Chain for lot {c.lot} <span className="tip" tabIndex={0}>i<span className="tipb">Each step is a group of documents linked to the lot. Green: the lot code is on the documents. Amber: only the container or order links them.</span></span>
          {t.matchedCodes.length > 1 && <span className="muted small" style={{ fontWeight: 600 }}> · found as {[...new Set(t.matchedCodes)].slice(0, 4).join(', ')}</span>}</h3><Legend /></div>
        {!t.matchedCodes.length && <div className="note red" style={{ marginTop: 10 }}><b>Lot {c.lot} was not found in the documents.</b> Check the spelling on the Resolve step or add the way it is written in the documents.</div>}
        <PhaseChain d={d} sel={sel} onSel={setSel} open={open} setOpen={o => { setOpen(o); if (sel && !PHASES.some((p, i) => o.includes(i) && p.st.includes(sel))) setSel(undefined); }} />
        {sel ? <StagePanel st={sel} c={c} m={d.m} t={t} openDoc={id => goto(c, 'documents', id)} goKdes={() => goto(c, 'resolve')} onClose={() => setSel(undefined)} />
          : <div className="spread" style={{ marginTop: 10 }}>
            <span className="small muted">{tl.durations.length ? tl.durations.slice(0, 3).map((x, i) => <React.Fragment key={x.label}>{i > 0 && ' · '}{x.label.toLowerCase()}: <b style={{ color: x.flag ? 'var(--amber)' : 'var(--ink)' }}>{x.value}</b></React.Fragment>) : 'Click a phase to expand it, then a step to see its records and documents.'}</span>
            <div className="row"><button className="btn ghost sm" disabled={!open.length} onClick={() => { setOpen([]); setSel(undefined); }}>Collapse all</button><button className="btn ghost sm" onClick={() => setOpen([0, 1, 2, 3, 4].slice(-2))}>Expand all</button></div>
          </div>}
        {t.breakAt && <div className="note amber" style={{ marginTop: 10 }}>From <b>{stageLabel(t.breakAt, sea)}</b> onwards no document records the lot code. The trace continues through container, pallet and order numbers, so it shows which customers got stock <i>from the container</i>, not necessarily from this lot.</div>}
      </div>
      <div className="sgrid">
        <div className="card pad">
          <div className="spread"><h3 style={{ margin: 0 }}>AI review <span className="ai">SFS AI</span></h3>
            <div className="row"><span className="small muted">{ai?.at ? 'Checked ' + new Date(ai.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</span><button className="btn ghost sm" onClick={onReview} disabled={!!ai && !ai.at && !ai.error}>{ai?.at ? 'Run again' : 'Run review'}</button></div></div>
          {ai && !ai.at && !ai.error ? <div className="proc" style={{ marginTop: 12 }}><span className="spin" /><span className="sub">Reviewing the linked documents…</span></div>
            : ai?.error ? <div className="note red" style={{ marginTop: 10 }}>{ai.error}</div> : null}
          <div className="aig">
            <div><div className="lbl" style={{ color: 'var(--green-d)' }}>Verified events ({sea ? 'CTEs' : 'FSMA CTEs'})</div><div className="small muted">Linked to the lot with every required KDE found</div>
              <ul>{verified.map(l => <li key={l.ev.id}><b style={{ color: 'var(--green)' }}>✓</b><span><b>{l.ev.cte}</b> · {l.ev.title}</span></li>)}
                {!verified.length && <li className="muted">No event has every required KDE yet.</li>}</ul></div>
            <div><div className="lbl" style={{ color: 'var(--red-d)' }}>Breaks in the chain</div><div className="small muted">Where the lot cannot be linked to the next or previous event</div>
              <ul>{breaks.map(f => <li key={f.key}><b style={{ color: 'var(--red)' }}>✕</b><span><b>{f.stage ? stageLabel(f.stage, sea) : 'Chain'}</b> · {f.title}</span></li>)}
                {!breaks.length && <li className="muted">No break found.</li>}</ul></div>
          </div>
          {ai?.narrative && <details className="fold" style={{ marginTop: 12 }}><summary className="small">SFS AI summary</summary><p className="sub" style={{ marginTop: 6, color: 'var(--ink)', whiteSpace: 'pre-wrap' }}>{ai.narrative}</p></details>}
        </div>
        <div className="card pad">
          <h3>Issues to resolve</h3>
          {(['critical', 'major', 'minor', 'info'] as const).map(s => <div key={s} className="sevrow"><span className={'sev ' + s}>{s}</span><b>{d.sev[s]}</b></div>)}
          <div className="sevrow" style={{ cursor: 'pointer' }} onClick={() => setPassed(!passed)}><span className="sev" style={{ background: 'var(--green)' }}>passed</span><b>{ok.length} {passed ? '▴' : '▾'}</b></div>
          {passed && <ul className="small" style={{ margin: '6px 0', paddingLeft: 18 }}>{ok.map(f => <li key={f.key}>{f.title}</li>)}</ul>}
          {by.length > 0 && <><div className="lbl" style={{ marginTop: 16 }}>Action needed from</div>
            {by.slice(0, 6).map(([w, n]) => <div key={w} className="sevrow"><span>{w}</span><b>{n}</b></div>)}</>}
          <a className="btn" style={{ width: '100%', marginTop: 16 }} href={`#trace/${c.id}/resolve`}>{openRows.length ? `Resolve ${openRows.length} issue${openRows.length > 1 ? 's' : ''} →` : 'Review the KDEs →'}</a>
        </div>
      </div>
    </div>
  );
}

/* ================================================================== */
/* Documents library                                                   */
/* ================================================================== */
function Documents({ c, d, sel, onRetry, onSkip }: { c: CaseMeta; d: TraceData; sel?: string; onRetry: Props['onRetry']; onSkip: Props['onSkip'] }) {
  const [q, setQ] = useState(''); const [group, setGroup] = useState<'step' | 'type' | 'company'>('step');
  const [st, setSt] = useState('any'); const [iss, setIss] = useState('any'); const [shut, setShut] = useState<Record<string, boolean>>({ 'Not read': true });
  const sea = d.std.id !== 'fsma';
  const t = d.t, m = d.m;
  const stageOf = useMemo(() => {
    const map = new Map<string, Stage>();
    for (const r of m.recs) { const cur = map.get(r.docId); if (!cur || STAGE_ORDER.indexOf(r.stage) < STAGE_ORDER.indexOf(cur)) map.set(r.docId, r.stage); }
    return map;
  }, [m]);
  const issuesOf = useMemo(() => { const n = new Map<string, number>(); d.open.forEach(f => f.docs.forEach(x => n.set(x, (n.get(x) ?? 0) + 1))); return n; }, [d]);
  const inTrace = useMemo(() => new Set(t ? [...t.hits.keys()].map(k => m.byId.get(k)!.docId) : []), [t, m]);
  const docs = c.docs.filter(x => x.partKind !== 'archive');
  const title = (x: Doc) => x.extraction?.title || x.name;
  const stat = (x: Doc) => x.status === 'done' ? (x.extraction?.readable === 'partial' ? 'partly read' : x.extraction?.readable === 'no' ? 'unreadable' : 'read') : x.status === 'skipped' ? (x.sameAs || /^(Same file|Another copy)/.test(x.note ?? '') ? 'duplicate' : 'skipped') : x.status;
  const list = docs.filter(x => (!q || `${title(x)} ${x.name} ${x.extraction?.issuer ?? ''} ${x.extraction?.doc_type ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    && (st === 'any' || (st === 'read' ? x.status === 'done' : st === 'problem' ? ['failed', 'empty', 'unsupported'].includes(x.status) || x.extraction?.readable === 'no' : st === 'skipped' ? x.status === 'skipped' : st === 'internal' ? x.internal : true))
    && (iss === 'any' || (iss === 'yes' ? issuesOf.has(x.id) : !issuesOf.has(x.id))));
  const keyOf = (x: Doc) => group === 'type' ? (x.extraction?.doc_type?.replace(/_/g, ' ') ?? (x.status === 'done' ? 'other' : 'not read')) : group === 'company' ? (x.extraction?.issuer ?? 'Not known') : (x.extraction?.trace_request ? 'Trace request' : stageOf.get(x.id) ? stageLabel(stageOf.get(x.id)!, sea) : x.status === 'done' ? 'Not linked to a step' : 'Not read');
  const order = (k: string) => group === 'step' ? (k === 'Trace request' ? -1 : (() => { const i = STAGE_ORDER.findIndex(s => stageLabel(s, sea) === k); return i >= 0 ? i : 50 + (k === 'Not read' ? 1 : 0); })()) : 0;
  const groups = [...list.reduce((mm, x) => mm.set(keyOf(x), [...(mm.get(keyOf(x)) ?? []), x]), new Map<string, Doc[]>())].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0]));
  const cur = docs.find(x => x.id === sel) ?? list.find(x => x.status === 'done') ?? list[0];
  return (
    <>
      <div className="card pad" style={{ marginTop: 14 }}>
        <div className="row">
          <input className="in" style={{ flex: '1 1 220px', width: 'auto' }} placeholder="Search documents" value={q} onChange={e => setQ(e.target.value)} />
          <span className="lbl">Group by</span>
          <div className="seg">{([['step', 'Chain step'], ['type', 'Type'], ['company', 'Company']] as const).map(([k, l]) => <button key={k} className={group === k ? 'on' : ''} onClick={() => setGroup(k)}>{l}</button>)}</div>
          <select className="in" style={{ width: 'auto' }} value={st} onChange={e => setSt(e.target.value)}><option value="any">Any status</option><option value="read">Read</option><option value="problem">Could not be read</option><option value="skipped">Not read (duplicates, templates)</option><option value="internal">Internal only</option></select>
          <select className="in" style={{ width: 'auto' }} value={iss} onChange={e => setIss(e.target.value)}><option value="any">With or without issues</option><option value="yes">With issues</option><option value="no">Without issues</option></select>
        </div>
      </div>
      <div className="dlib">
        <div className="card" style={{ overflow: 'hidden', alignSelf: 'start' }}>
          {groups.map(([k, xs]) => <React.Fragment key={k}><button className="dg" style={{ width: '100%' }} onClick={() => setShut(o => ({ ...o, [k]: !o[k] }))}><span>{shut[k] ? '▸' : '▾'} {k}</span><span>{xs.length}</span></button>
            {!shut[k] && xs.map(x => <button key={x.id} className={'di' + (cur?.id === x.id ? ' on' : '')} onClick={() => goto(c, 'documents', x.id)}>
              <Ext name={x.name} /><span className="grow"><span style={{ fontWeight: 600, display: 'block' }}>{title(x)}</span><span className="small muted">{[x.extraction?.doc_type?.replace(/_/g, ' '), x.extraction?.issuer].filter(Boolean).join(' · ') || x.name}</span></span>
              <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>{x.internal && <span className="tag amber">internal</span>}{issuesOf.has(x.id) && <span className="tag red">issue</span>}{x.status !== 'done' && <span className="tag">{stat(x)}</span>}{x.status === 'done' && !inTrace.has(x.id) && <span className="tag" title="Read, but no record in it links to this lot">not linked</span>}</span>
            </button>)}</React.Fragment>)}
          {!groups.length && <div className="pad sub">No document matches.</div>}
        </div>
        <div className="stack" style={{ gap: 14 }}>
          {cur ? <>
            {cur.internal && <div className="note amber"><b>Internal.</b> From a “Do not send” folder: used for the trace, never shared with suppliers or attached to a request.</div>}
            {issuesOf.has(cur.id) && <div className="note red">Linked to: {d.open.filter(f => f.docs.includes(cur.id)).slice(0, 3).map(f => <a key={f.key} href={`#trace/${c.id}/resolve`} style={{ marginRight: 8 }}>{f.title}</a>)}</div>}
            <DocDetail d={cur} part={c.parts.find(x => x.id === cur.id)} m={m} onRetry={onRetry} onSkip={onSkip} c={c} />
          </> : <div className="card pad sub">No documents.</div>}
          <CostCard c={c} />
        </div>
      </div>
    </>
  );
}
