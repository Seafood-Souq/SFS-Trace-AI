import React, { useEffect, useMemo, useState } from 'react';
import type { CaseMeta, Doc, Finding, Part, Stage } from '../lib/types';
import { STAGE_LABEL, STAGE_ORDER, stageLabel } from '../lib/types';

/** Whether this trace is seafood, for wording (catch / farm vs raw materials). */
export const SeaCtx = React.createContext<boolean | undefined>(undefined);
export const useLabel = () => { const sea = React.useContext(SeaCtx); return (st: Stage) => stageLabel(st, sea); };
import { buildModel, runTrace, cleanAliases, USER_DOC, type Model, type Trace, type Shipment } from '../lib/engine';
import { runChecks } from '../lib/checks';
import { kdeRows, kdeCsv, missingOf, type KdeRow } from '../lib/kde';
import { stdFor } from '../lib/standards';
import { proposeSplit, type SplitGroup } from '../lib/split';
import { caseCost, docCost, fmtUsd, usageCsv, PRICES_AS_OF } from '../lib/cost';
import { buildEvents, eventsCsv } from '../lib/kevents';
import { buildReport, exportDocx, download, reviewPayload } from '../lib/report';
import { getFile } from '../lib/store';
import { apiFetch } from '../lib/auth';
import { health, type Pace } from '../lib/pipeline';
import { alnum, dateOnly, fmtDate, fmtN, fmtRange, variants } from '../lib/normalize';
import { DropZone, Ext, Modal, Sev, size, useToast, copyText, type PickedFile } from '../components/ui';
import { PdfView } from '../components/PdfView';
import { ChecksTab, AttentionList, aiFindingsFor } from './Checks';
import { KdesTab } from './Kdes';
import { TimelineTab } from './TimelineTab';

const fmtK = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));

type Tab = 'overview' | 'trace' | 'timeline' | 'docs' | 'data' | 'checks' | 'report';

interface Props {
  c: CaseMeta; update: (fn: (c: CaseMeta) => CaseMeta) => void; running: boolean;
  onRetry: (ids?: string[], full?: boolean) => void; onSkip: (ids: string[]) => void; onStop: () => void; onAddFiles: (f: PickedFile[]) => void; onReview: () => void; onDelete: () => void; onSplit: (g: SplitGroup[], keepLoose: boolean) => void;
}

export function CaseView({ c, update, running, onRetry, onSkip, onStop, onAddFiles, onReview, onDelete, onSplit }: Props) {
  const [splitOpen, setSplitOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [docSel, setDocSel] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ to: string; question: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [pace, setPace] = useState<Pace | null>(null);
  const busy = c.status === 'processing' || running;
  useEffect(() => {
    if (!busy) { setPace(null); return; }
    let on = true;
    const tick = () => health().then(h => on && setPace(h.pace ?? null));
    tick(); const i = setInterval(tick, 4000);
    return () => { on = false; clearInterval(i); };
  }, [busy]);
  const [toast, showToast] = useToast();

  const m = useMemo(() => buildModel(c), [c.docs, c.parts, c.kdeEdits, c.userEvents, c.completedBy]);
  const t = useMemo(() => (c.lot ? runTrace(m, c.lot, [...c.aliases, ...cleanAliases(m, c.aiReview?.lot_aliases ?? [])]) : null), [m, c.lot, c.aliases, c.aiReview?.lot_aliases]);
  const std = useMemo(() => stdFor(c, m, t ?? undefined), [m, t, c.standard]);
  const splitGroups = useMemo(() => (c.splitDismissed || c.status === 'processing' ? null : proposeSplit(c, m)), [m, c.splitDismissed, c.status]);
  const findings = useMemo(() => (t ? runChecks(c, m, t) : []), [m, t, c.docs]);
  const aiFindings: Finding[] = useMemo(() => aiFindingsFor(c.aiReview, findings, m).list, [c.aiReview, findings, m]);
  const allF = [...findings, ...aiFindings];
  const states = c.findingStates ?? {};
  const [focus, setFocus] = useState<string | undefined>();
  const [kdeInit, setKdeInit] = useState<{ stage: Stage; add: boolean; n: number } | undefined>();

  const counts = { total: c.docs.filter(d => d.status !== 'skipped').length, done: c.docs.filter(d => d.status === 'done').length, reading: c.docs.filter(d => d.status === 'reading').length, queued: c.docs.filter(d => d.status === 'queued').length, failed: c.docs.filter(d => d.status === 'failed').length };
  const pct = counts.total ? Math.round(((counts.done + c.docs.filter(d => ['failed', 'empty', 'unsupported'].includes(d.status)).length) / counts.total) * 100) : 0;
  const openDoc = (id: string) => { setDocSel(id); setTab('docs'); window.scrollTo({ top: 0 }); };
  const openF = allF.filter(f => !states[f.key!]);
  const crit = openF.filter(f => f.sev === 'critical').length, maj = openF.filter(f => f.sev === 'major').length;
  const setState = (key: string, st: import('../lib/types').FindingState | null) => update(x => {
    const fs = { ...(x.findingStates ?? {}) };
    if (st) fs[key] = { ...st, by: st.by ?? x.completedBy }; else delete fs[key];
    return { ...x, findingStates: fs };
  });
  const addInfo = (f: Finding, text: string, files: PickedFile[]) => {
    const out = [...files];
    if (text) {
      const who = c.completedBy || 'the user';
      const body = `Information added by ${who} on ${new Date().toLocaleString('en-GB')} for the trace of lot ${c.lot}.\n\nPoint: ${f.title}\n${f.ask?.question ? 'Question: ' + f.ask.question + '\n' : ''}\nAnswer:\n${text}\n`;
      const nm = `Added info - ${f.title.replace(/[^\w\s-]+/g, '').slice(0, 60).trim()}.txt`;
      out.unshift({ file: new File([body], nm, { type: 'text/plain' }), path: 'Added by you' });
    }
    onAddFiles(out);
    setState(f.key!, { status: 'answered', note: text || undefined, docIds: out.map(x => x.file.name), at: new Date().toISOString() });
    showToast(out.length ? 'Added. Reading it now, the checks will update.' : 'Saved');
  };

  const [lotDraft, setLotDraft] = useState(c.lot); const [aliasDraft, setAliasDraft] = useState(''); const [addingAlias, setAddingAlias] = useState(false);
  useEffect(() => { setLotDraft(c.lot); setAliasDraft(c.aliases.join(', ')); }, [c.lot, c.aliases.join(',')]);
  const applyLot = () => update(x => ({ ...x, lot: lotDraft.trim() }));

  const tok = c.docs.reduce((a, d) => (d.usage ? { input: a.input + d.usage.input, cached: a.cached + d.usage.cached, output: a.output + d.usage.output, thinking: a.thinking + d.usage.thinking, calls: a.calls + d.usage.calls } : a), { input: 0, cached: 0, output: 0, thinking: 0, calls: 0 });
  if (c.aiReview?.usage) { tok.input += c.aiReview.usage.input; tok.output += c.aiReview.usage.output; tok.thinking += c.aiReview.usage.thinking; tok.calls += c.aiReview.usage.calls; }
  const elapsed = c.readStarted && c.readFinished ? Math.max(1, Math.round((Date.parse(c.readFinished) - Date.parse(c.readStarted)) / 60000)) : null;

  return (
    <SeaCtx.Provider value={std.id !== 'fsma'}>
    <div className="page">
      <div className="casehead">
        <div>
          <div className="h1">{c.name}</div>
          <div className="sub">{t?.product ? t.product + ' · ' : ''}{counts.done} of {counts.total} documents read{elapsed ? ` in ${elapsed} min` : ''}{c.requestedAt ? ` · request received ${new Date(c.requestedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
            {tok.calls > 0 && (() => { const k = caseCost(c); return <span title={`SFS AI at list price (${PRICES_AS_OF}): reading ${fmtUsd(k.reading)}, AI review ${fmtUsd(k.review)}, KDE check ${fmtUsd(k.kde)} · ${k.calls} calls · ${fmtN(tok.input)} tokens in, ${fmtN(tok.output + tok.thinking)} out${k.unknownModels.length ? ` · no price for ${k.unknownModels.join(', ')}` : ''}`}> · AI cost <b>{fmtUsd(k.usd)}</b>{k.unknownModels.length ? '+' : ''}</span>; })()}
            {' · '}<select className="commsel" value={c.standard ?? 'auto'} onChange={e => update(x => ({ ...x, standard: e.target.value as any }))} title="Commodity: decides the standard, events and KDEs">
              <option value="auto">{std.id === 'fsma' ? 'Other food' : std.id === 'gdst_farm' ? 'Seafood, farmed' : 'Seafood, wild-caught'} (detected)</option>
              <option value="gdst_wild">Seafood, wild-caught</option><option value="gdst_farm">Seafood, farmed</option><option value="fsma">Other food</option>
            </select></div>
        </div>
        <div className="lotbox2">
          <div className="lotbox">
            <span className="small muted" style={{ fontWeight: 700 }}>LOT</span>
            <input value={lotDraft} onChange={e => setLotDraft(e.target.value)} placeholder="lot code" onKeyDown={e => e.key === 'Enter' && applyLot()} />
            {lotDraft !== c.lot && <button className="btn sm" onClick={applyLot}>Trace</button>}
          </div>
          {(() => {
            const ai = cleanAliases(m, c.aiReview?.lot_aliases ?? []).filter(a => !c.aliases.includes(a));
            return <div className="aliasline">
              {(ai.length > 0 || c.aliases.length > 0) && <span className="muted">Also found as</span>}
              {ai.map(a => <span key={a} className="tag" title="Found by the AI review in the documents">{a}</span>)}
              {c.aliases.map(a => <span key={a} className="tag blue" title="Added by you">{a} <button className="x" aria-label={`Remove ${a}`} onClick={() => update(x => ({ ...x, aliases: x.aliases.filter(y => y !== a) }))}>×</button></span>)}
              {addingAlias ? <input autoFocus className="aliasin" value={aliasDraft} onChange={e => setAliasDraft(e.target.value)} placeholder="another spelling"
                onKeyDown={e => { if (e.key === 'Enter' && aliasDraft.trim()) { update(x => ({ ...x, aliases: [...new Set([...x.aliases, aliasDraft.trim()])] })); setAliasDraft(''); setAddingAlias(false); } if (e.key === 'Escape') setAddingAlias(false); }}
                onBlur={() => setAddingAlias(false)} />
                : <button className="link small" onClick={() => setAddingAlias(true)} title="If the lot appears under another code in some documents">+ other spelling</button>}
            </div>;
          })()}
        </div>
      </div>

      {(c.status === 'processing' || running || counts.queued > 0 || counts.reading > 0) && (
        <div className="card pad" style={{ marginTop: 12 }}>
          <div className="proc"><span className="spin" /><div className="grow"><b>Reading documents with SFS AI</b> <span className="muted small">· {counts.done} done, {counts.reading} reading, {counts.queued} waiting{c.docs.filter(d => d.status === 'skipped' && d.note?.startsWith('Looks like')).length ? `, ${c.docs.filter(d => d.status === 'skipped' && d.note?.startsWith('Looks like')).length} templates/photos not sent` : ''}{counts.failed ? `, ${counts.failed} failed` : ''}. Scans and handwriting take longer. You can look around while it works.</span>
            <div className="progress" style={{ marginTop: 8 }}><span style={{ width: pct + '%' }} /></div>
            {pace && pace.pausedForMs > 0 && <div className="small" style={{ marginTop: 8, color: 'var(--amber)', fontWeight: 600 }}>SFS AI asked us to slow down (rate limit). Waiting {Math.ceil(pace.pausedForMs / 1000)}s, then reading {pace.limit} at a time. Nothing is lost; files are retried automatically.</div>}
            {pace && !pace.pausedForMs && pace.limit < pace.max && <div className="small muted" style={{ marginTop: 8 }}>Reading {pace.limit} at a time (slowed down after a rate limit; speeds up again after 2 quiet minutes).</div>}</div>
            <button className="btn ghost sm" onClick={onStop}>Pause</button></div>
        </div>
      )}
      {c.blocked && !running && <div className="note red" style={{ marginTop: 12 }}><b>Reading paused.</b> {c.blocked} {counts.queued} document{counts.queued !== 1 ? 's' : ''} still to read. <button className="link" onClick={() => { update(x => ({ ...x, blocked: undefined })); onRetry([]); }}>Resume</button></div>}
      {!running && counts.failed > 0 && <div className="note amber" style={{ marginTop: 12 }}><b>{counts.failed} document{counts.failed > 1 ? 's' : ''} could not be read.</b> <button className="link" onClick={() => onRetry()}>Retry</button> or open Documents to see why.</div>}
      {!running && !c.blocked && counts.queued > 0 && c.status === 'ready' && <div className="note" style={{ marginTop: 12 }}>Reading is paused. <button className="link" onClick={() => onRetry([])}>Resume</button></div>}

      {splitGroups && !c.splitDismissed && c.status !== 'processing' && (
        <div className="splitbanner">
          <div className="grow"><b>These documents look like {splitGroups.filter(g => g.key !== 'loose').length} separate traces.</b> <span className="muted">{splitGroups.filter(g => g.key !== 'loose').slice(0, 4).map(g => g.label).join(' · ')}</span>
            <div className="small muted">They share no lot, container, order or bill of lading. Split them so each trace follows one product; every reading is kept.</div></div>
          <button className="btn sm" onClick={() => setSplitOpen(true)}>Review and split</button>
          <button className="btn ghost sm" onClick={() => update(x => ({ ...x, splitDismissed: true }))}>Keep as one trace</button>
        </div>
      )}
      {splitOpen && splitGroups && <SplitModal c={c} groups={splitGroups} onClose={() => setSplitOpen(false)} onSplit={(g, k) => { setSplitOpen(false); onSplit(g, k); }} />}
      <div className="tabs">
        {([['overview', 'Overview'], ['trace', 'Trace'], ['timeline', 'Timeline'], ['docs', 'Documents', counts.total], ['data', 'KDEs'], ['checks', 'Checks', crit + maj], ['report', 'Report']] as [Tab, string, number?][]).map(([k, l, n]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n !== undefined && n > 0 && <span className={'count' + (k === 'checks' ? (crit ? ' red' : ' amber') : '')}>{n}</span>}</button>
        ))}
        <div style={{ marginLeft: 'auto' }} />
      </div>

      {!c.lot && tab !== 'docs' && <div className="note amber" style={{ marginBottom: 16 }}>{counts.done ? 'No lot code found yet. Type the lot to trace in the box above.' : 'The lot to trace will be picked up from the request email or the documents once they are read, or type it above.'}</div>}

      {tab === 'overview' && t && <Overview c={c} m={m} t={t} findings={allF} openDoc={openDoc} goChecks={(k?: string) => { setFocus(k); setTab('checks'); window.scrollTo({ top: 0 }); }} goKdes={(st, add) => { setKdeInit({ stage: st, add, n: Date.now() }); setTab('data'); window.scrollTo({ top: 0 }); }} onReview={onReview} />}
      {tab === 'timeline' && t && <TimelineTab c={c} m={m} t={t} openDoc={openDoc} />}
      {tab === 'trace' && t && <TraceTab m={m} t={t} openDoc={openDoc} c={c} />}
      {tab === 'docs' && <DocsTab c={c} m={m} t={t} sel={docSel} setSel={setDocSel} onRetry={onRetry} onSkip={onSkip} onAddFiles={onAddFiles} />}
      {tab === 'data' && t && <KdesTab key={(kdeInit?.n ?? 0) + std.id} initial={kdeInit} m={m} t={t} c={c} std={std} update={update} openDoc={openDoc} showToast={showToast} />}
      {tab === 'checks' && t && <ChecksTab findings={findings} c={c} m={m} onReview={onReview} focus={focus} act={{ onAsk: setAsk, onAddInfo: addInfo, setState, openDoc }} />}
      {tab === 'report' && t && <ReportTab c={c} m={m} t={t} findings={findings} update={update} showToast={showToast} />}
      {tab !== 'docs' && !t && c.lot === '' && null}

      <div className="spread" style={{ marginTop: 40 }}>
        <span className="small muted">AI reads the documents; linking, quantities and checks are done by rules you can inspect. Check flagged items against the originals.</span>
        <div className="row">
          {t && <button className="link" onClick={() => download(`${alnum(c.name)}_trace.json`, JSON.stringify({ case: { ...c, parts: c.parts.map(p => ({ ...p, sheets: undefined })) }, trace: { ...t, hits: Object.fromEntries(t.hits) }, findings, payload: reviewPayload(c, m, t, findings) }, null, 2), 'application/json')}>Download raw data</button>}
          <button className="link" style={{ color: 'var(--red-d)' }} onClick={() => setConfirmDel(true)}>Delete trace</button>
        </div>
      </div>
      {confirmDel && (
        <Modal title="Delete this trace?" onClose={() => setConfirmDel(false)} footer={<>
          <button className="btn ghost sm" onClick={() => setConfirmDel(false)}>Cancel</button>
          <button className="btn sm" style={{ background: 'var(--red)' }} onClick={() => { setConfirmDel(false); onDelete(); }}>Delete trace</button>
        </>}>
          <div className="sub">“{c.name}” and its {c.docs.length} documents will be removed from this browser. This cannot be undone. Your original files are not affected.</div>
        </Modal>
      )}
      {ask && <AskModal ask={ask} lot={c.lot} onClose={() => setAsk(null)} showToast={showToast} />}
      {toast}
    </div>
    </SeaCtx.Provider>
  );
}

/* ================================================================== */
/* Overview                                                            */
/* ================================================================== */

const CORE_DOWN: Stage[] = ['production', 'factory_dispatch', 'warehouse_receipt', 'warehouse_dispatch', 'customer_delivery'];
const CORE_UP: Stage[] = ['source', 'raw_receipt'];

function Chain({ t, dir, sel, onSel }: { t: Trace; dir: CaseMeta['direction']; sel?: Stage; onSel: (s?: Stage) => void }) {
  const L = useLabel();
  const present = t.stages.filter(s => s.recs.length);
  if (!present.length) return <div className="sub">No stage of the chain links to this lot yet.</div>;
  // steps a complete trace should have but no document covers: shown dashed, click to add one
  const want = [...(dir !== 'forward' ? CORE_UP : []), ...(dir !== 'backward' ? CORE_DOWN : [])];
  const missing = want.filter(st => !present.some(p => p.stage === st) && !(st === 'raw_receipt' && present.some(p => p.stage === 'source')));
  const all = [...present.map(p => ({ st: p.stage, p })), ...missing.map(st => ({ st, p: undefined }))].sort((a, b) => STAGE_ORDER.indexOf(a.st) - STAGE_ORDER.indexOf(b.st));
  return (
    <div className="chain">
      {all.map(({ st, p: s }, i) => {
        const on = sel === st;
        if (!s) return (
          <React.Fragment key={st}>
            {i > 0 && <div className="arrow">→</div>}
            <button className={'stage none click' + (on ? ' sel' : '')} onClick={() => onSel(on ? undefined : st)} title="No document covers this step. Click to add it.">
              <div className="lvl" style={{ color: 'var(--muted)' }}>Missing</div>
              <div className="nm">{L(st)}</div>
              <div className="d">No document covers this step</div>
              <div className="d" style={{ color: 'var(--blue-d)', fontWeight: 700 }}>+ Add</div>
            </button>
          </React.Fragment>
        );
        const q = s.lotQty ?? s.qty, u = s.lotQty !== undefined ? s.lotUom : s.uom;
        return (
          <React.Fragment key={st}>
            {i > 0 && <div className="arrow">→</div>}
            <button className={`stage click ${s.level ?? 'none'}${t.breakAt === st ? ' break' : ''}${on ? ' sel' : ''}`} onClick={() => onSel(on ? undefined : st)}>
              <div className="lvl">{s.level === 'lot' ? 'Lot level' : s.level === 'shipment' ? 'Container level' : s.level === 'upstream' ? 'Source' : '—'}</div>
              <div className="nm">{L(st)}</div>
              <div><span className="q">{q !== undefined ? fmtN(q) : '–'}</span> <span className="u">{u ?? ''}</span></div>
              {s.lotQty !== undefined && s.qty !== undefined && s.qty !== s.lotQty && <div className="d">of {fmtN(s.qty)} {s.uom} in total</div>}
              <div className="d">{s.dateFrom ? fmtRange(dateOnly(s.dateFrom), dateOnly(s.dateTo)) : ''}</div>
              <div className="d">{s.docs.length} doc{s.docs.length !== 1 ? 's' : ''}{s.shipments > 1 && STAGE_ORDER.indexOf(st) >= STAGE_ORDER.indexOf('factory_dispatch') ? ` · ${s.shipments} shipments` : ''}</div>
              <div className="more">{on ? 'Hide details ▴' : 'Details ▾'}</div>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
}

/** Events at a step, grouped as on the KDEs tab (one per receipt / order / shipment, not per pallet line). */
export function StageEvents({ rows, recs, m, t, openDoc }: { rows: KdeRow[]; recs: string[]; m: Model; t: Trace; openDoc: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const [raw, setRaw] = useState(false);
  const docName = (d: string) => m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d;
  if (!rows.length) return <><div className="small muted" style={{ fontWeight: 700, margin: '14px 0 6px' }}>RECORDS AT THIS STEP</div><RecTable recs={recs} m={m} t={t} openDoc={openDoc} /></>;
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <>
      <div className="spread" style={{ margin: '14px 0 6px' }}><span className="small muted" style={{ fontWeight: 700 }}>{rows.length} EVENT{rows.length > 1 ? 'S' : ''} AT THIS STEP</span><button className="link" onClick={() => setRaw(!raw)}>{raw ? 'Show grouped events' : `Show all ${recs.length} source lines`}</button></div>
      {raw ? <RecTable recs={recs} m={m} t={t} openDoc={openDoc} /> : (
        <div className="tablewrap" style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 10 }}>
          <table className="t">
            <thead><tr><th>Date</th><th>Lot</th><th className="num">Qty</th><th>Where → to / from</th><th>Keys</th><th>Document</th></tr></thead>
            <tbody>{shown.map(r => (
              <tr key={r.recId}>
                <td className="small">{fmtDate(r.values.date)}</td>
                <td className="small mono">{r.values.lot || <span className="muted">not recorded</span>}</td>
                <td className="num">{r.values.quantity} <span className="muted small">{r.values.unit}</span></td>
                <td className="small">{r.values.location}{r.values.counterparty ? ' → ' + r.values.counterparty : ''}</td>
                <td className="small muted">{[r.values.reference, ...Object.entries(r.extra).map(([k, v]) => `${k} ${v}`)].filter(Boolean).join(' · ')}</td>
                <td className="small">{r.docId === USER_DOC ? <span className="tag blue">added by you</span> : <button className="link" onClick={() => openDoc(r.docId)}>{docName(r.docId).slice(0, 40)}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
          {rows.length > 8 && <div style={{ padding: '8px 14px' }}><button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length} events`}</button></div>}
        </div>
      )}
    </>
  );
}

const LEVEL_TEXT: Record<string, string> = {
  lot: 'The documents at this step name the lot, so these quantities are for the lot itself.',
  shipment: 'The documents at this step do not name the lot. They are linked through the container, pallet or order numbers, so quantities may include other lots in the same container.',
  upstream: 'Raw material, landing or catch records linked to the lot through its input lots or catch certificate.',
};

export function StagePanel({ st, c, m, t, openDoc, goKdes, onClose }: { st: Stage; c: CaseMeta; m: Model; t: Trace; openDoc: (id: string) => void; goKdes: (st: Stage, add: boolean) => void; onClose: () => void }) {
  const L = useLabel();
  const s = t.stages.find(x => x.stage === st && x.recs.length);
  const ships = t.shipments.filter(x => x.stages[st]);
  const std = useMemo(() => stdFor(c, m, t), [m, t, c.standard]);
  const cte = std.cteOfStage(st);
  const rows = useMemo(() => kdeRows(m, t, std).filter(r => r.stage === st), [m, t, st, std]);
  const evs = useMemo(() => buildEvents(c, m, t, std, c.kdeAi).filter(e => e.stage === st || (st === 'transport' && e.stage === 'factory_dispatch') || (st === 'packing' && e.stage === 'production')), [m, t, std, st, c.kdeAi, c.kdeDecisions]);
  const gaps = evs.reduce((a, e) => a + (e.need - e.have), 0);
  const docName = (d: string) => m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d;
  return (
    <div className="stagepanel">
      <div className="spread">
        <div><b style={{ fontSize: 15 }}>{L(st)}</b>{cte && <span className="muted small"> · {cte} event{rows.length !== 1 ? 's' : ''}</span>}</div>
        <div className="row">
          {cte && s && <button className="btn ghost sm" onClick={() => goKdes(st, false)}>{gaps ? `Fill ${gaps} missing KDE${gaps > 1 ? 's' : ''}` : 'See KDEs'}</button>}
          {cte && <button className={'btn sm' + (s ? ' ghost' : '')} onClick={() => goKdes(st, true)}>+ Add {L(st).toLowerCase()} event</button>}
          <button className="link" onClick={onClose}>Close</button>
        </div>
      </div>
      {!s ? (
        <p className="sub" style={{ marginTop: 8 }}>No document in this trace covers this step for lot {c.lot}. If you know what happened (for example the receipt or delivery), add it as an event with its date and container or order number; it links into the trace and the checks update. Or ask for the document from the Checks tab.</p>
      ) : (
        <>
          <p className="sub" style={{ marginTop: 6 }}>{LEVEL_TEXT[s.level ?? 'lot']}</p>
          {ships.length > 0 && st !== 'source' && st !== 'raw_receipt' && (
            <div className="tablewrap" style={{ marginTop: 10, background: '#fff', border: '1px solid var(--line)', borderRadius: 10 }}>
              <table className="t">
                <thead><tr><th>{ships.every(x => x.key.startsWith('doc:')) ? 'Site' : 'Shipment'}</th><th className="num">This lot</th><th className="num">Total</th><th>Dates</th><th>Link</th><th>Documents</th></tr></thead>
                <tbody>{ships.map(x => { const q = x.stages[st]!; return (
                  <tr key={x.key}>
                    <td><b className="mono">{x.containers[0] ?? x.label}</b>{x.otherLots.length > 0 && <div className="small muted">also {x.otherLots.slice(0, 3).join(', ')}</div>}</td>
                    <td className="num">{q.lotQty !== undefined ? `${fmtN(q.lotQty)} ${q.lotUom ?? ''}` : '–'}</td>
                    <td className="num">{q.qty !== undefined ? `${fmtN(q.qty)} ${q.uom ?? ''}` : '–'}</td>
                    <td className="small">{q.dateFrom ? fmtRange(dateOnly(q.dateFrom), dateOnly(q.dateTo)) : ''}</td>
                    <td>{q.level === 'lot' ? <span className="tag green">lot</span> : <span className="tag amber">container</span>}</td>
                    <td><div className="chips">{q.docs.slice(0, 3).map(d => <span key={d} className="tag click" onClick={() => openDoc(d)} title={docName(d)}>{docName(d).slice(0, 34)}</span>)}{q.docs.length > 3 && <span className="tag">+{q.docs.length - 3}</span>}</div></td>
                  </tr>); })}</tbody>
              </table>
            </div>
          )}
          <StageEvents rows={rows} recs={s.recs} m={m} t={t} openDoc={openDoc} />
        </>
      )}
    </div>
  );
}

function Overview({ c, m, t, findings, openDoc, goChecks, goKdes, onReview }: { c: CaseMeta; m: Model; t: Trace; findings: Finding[]; openDoc: (id: string) => void; goChecks: (key?: string) => void; goKdes: (st: Stage, add: boolean) => void; onReview: () => void }) {
  const L = useLabel();
  const [sel, setSel] = useState<Stage | undefined>();
  const ships = t.shipments.filter(s => !s.key.startsWith('doc:'));
  const orders = new Map<string, boolean>(); ships.forEach(s => s.orders.forEach(o => orders.set(alnum(o.order), (orders.get(alnum(o.order)) ?? false) || o.pod)));
  const onHand = ships.reduce((a, s) => a + (s.onHand ?? 0), 0);
  const ai = c.aiReview;
  return (
    <div className="stack">
      {!t.matchedCodes.length && <div className="note red"><b>Lot {c.lot} was not found in the documents.</b> Check the spelling or add the way it is written in the documents as an alias.</div>}
      <div className="card pad">
        <div className="spread" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>Chain for lot {c.lot}{t.matchedCodes.length > 1 ? <span className="muted small" style={{ fontWeight: 600 }}> · found as {[...new Set(t.matchedCodes)].slice(0, 4).join(', ')}</span> : null}</h3>
          <div className="legend"><span><i style={{ background: 'var(--green)' }} />lot recorded</span><span><i style={{ background: 'var(--amber)' }} />only container / order recorded</span><span><i style={{ background: 'var(--blue)' }} />source</span></div></div>
        <Chain t={t} dir="both" sel={sel} onSel={setSel} />
        {sel ? <StagePanel st={sel} c={c} m={m} t={t} openDoc={openDoc} goKdes={goKdes} onClose={() => setSel(undefined)} />
          : <div className="small muted" style={{ marginTop: 4 }}>Click a step to see the records, quantities and documents behind it.</div>}
        {t.breakAt && <div className="note amber" style={{ marginTop: 10 }}>From <b>{L(t.breakAt)}</b> onwards no document records the lot code. The trace continues through container, pallet and order numbers, so it shows which customers got stock <i>from the container</i>, not necessarily from this lot.</div>}
      </div>
      <div className="kpis">
        <div className="kpi"><div className="v">{c.docs.filter(d => d.status === 'done').length}</div><div className="l">documents read</div></div>
        <div className="kpi"><div className="v">{ships.length}</div><div className="l">shipments / containers</div></div>
        <div className="kpi"><div className="v">{orders.size ? `${[...orders.values()].filter(Boolean).length}/${orders.size}` : '–'}</div><div className="l">orders with proof of delivery</div></div>
        <div className="kpi"><div className="v">{ships.some(s => s.received !== undefined) ? fmtN(onHand) : '–'}</div><div className="l">still in warehouse {ships[0]?.uom ? `(${ships[0].uom})` : ''}</div></div>
        <div className="kpi"><div className="v" style={{ color: findings.some(f => f.sev === 'critical' && !c.findingStates?.[f.key!]) ? 'var(--red)' : 'inherit' }}>{findings.filter(f => f.sev === 'critical' && !c.findingStates?.[f.key!]).length} / {findings.filter(f => f.sev === 'major' && !c.findingStates?.[f.key!]).length}</div><div className="l">open critical / major points</div></div>
      </div>
      <div className="grid2">
        <div className="card pad">
          <div className="spread"><h3 style={{ margin: 0 }}>What needs attention</h3><button className="link" onClick={() => goChecks()}>All checks →</button></div>
          <div style={{ marginTop: 8 }}><AttentionList findings={findings} states={c.findingStates ?? {}} onOpen={k => goChecks(k)} /></div>
        </div>
        <div className="stack">
          <div className="card pad">
            <div className="spread"><h3 style={{ margin: 0 }}>AI review <span className="ai">SFS AI</span></h3><button className="link" onClick={onReview}>{ai?.at ? 'Run again' : ai ? '' : 'Run review'}</button></div>
            {ai && !ai.at && !ai.error ? <div className="proc" style={{ marginTop: 12 }}><span className="spin" /><span className="sub">Reviewing the linked documents…</span></div>
              : ai?.error ? <div className="note red" style={{ marginTop: 10 }}>{ai.error}</div>
              : ai?.narrative ? <p className="sub" style={{ marginTop: 10, color: 'var(--ink)', whiteSpace: 'pre-wrap' }}>{ai.narrative}</p>
              : <p className="sub" style={{ marginTop: 10 }}>Runs automatically once all documents are read: cross-checks the documents against each other and against any trace report.</p>}
          </div>
          <div className="card pad">
            <h3>Upstream / source</h3>
            {t.upstreamLots.length || t.vessels.some(v => v.role === 'fishing') ? (
              <dl className="kv">
                {t.upstreamLots.length > 0 && <><dt>Input lots</dt><dd className="mono">{t.upstreamLots.slice(0, 20).join(', ')}{t.upstreamLots.length > 20 ? ` +${t.upstreamLots.length - 20}` : ''}</dd></>}
                {t.vessels.some(v => v.role === 'fishing') && <><dt>Vessels named</dt><dd>{[...new Set(t.vessels.filter(v => v.role === 'fishing').map(v => v.name))].slice(0, 12).join(', ')}</dd></>}
                {t.prodDate?.length ? <><dt>Production</dt><dd>{t.prodDate.map(fmtDate).join(', ')}</dd></> : null}
                {t.bbe?.length ? <><dt>Best-before</dt><dd>{t.bbe.map(fmtDate).join(', ')}</dd></> : null}
              </dl>
            ) : <div className="sub">No raw-material or source documents link to this lot.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ================================================================== */
/* Trace                                                               */
/* ================================================================== */

export function TraceTab({ m, t, openDoc, c }: { m: Model; t: Trace; openDoc: (id: string) => void; c: CaseMeta }) {
  const sea = React.useContext(SeaCtx);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const ships = t.shipments.filter(s => !s.key.startsWith('doc:'));
  const sites = t.shipments.filter(s => s.key.startsWith('doc:'));
  const docName = (id: string) => m.docs.get(id)?.extraction?.title ?? m.docs.get(id)?.name ?? id;
  const search = useMemo(() => {
    const qq = alnum(q); if (qq.length < 3) return null;
    const recs = m.recs.filter(r => r.ids.some(i => variants(i.value).some(v => v.includes(qq))) || r.lots.some(l => l.norm.includes(qq)) || alnum(r.vessel ?? '').includes(qq));
    return recs.slice(0, 200);
  }, [q, m]);
  return (
    <div className="stack">
      <div className="spread">
        <div className="sub">Every shipment that carries lot <b>{c.lot}</b>, from the factory to the customer. Click a row for the records behind it.</div>
        <input className="searchbox" placeholder={sea === false ? "Find any pallet, SSCC, container, order or lot…" : "Find any pallet, SSCC, container, order, lot, vessel…"} value={q} onChange={e => setQ(e.target.value)} />
      </div>
      {search && (
        <div className="card pad">
          <h3>{search.length} record{search.length !== 1 ? 's' : ''} mention “{q}”</h3>
          <RecTable recs={search.map(r => r.id)} m={m} t={t} openDoc={openDoc} />
        </div>
      )}
      <div className="card tablewrap">
        <table className="t">
          <thead><tr><th>Shipment</th><th>Refs</th><th>Dispatched</th><th className="num">Lot qty</th><th className="num">Received</th><th className="num">Out</th><th className="num">On hand</th><th>Best-before</th><th>Orders (POD)</th><th>Link</th></tr></thead>
          <tbody>
            {ships.map(s => {
              const disp = s.stages.factory_dispatch ?? s.stages.transport;
              const lotq = disp?.lotQty ?? s.stages.warehouse_receipt?.lotQty;
              return (
                <React.Fragment key={s.key}>
                  <tr className="click" onClick={() => setOpen(open === s.key ? null : s.key)}>
                    <td><b className="mono">{s.containers[0] ?? s.label}</b>{s.containers.length > 1 && <div className="small muted">+ {s.containers.slice(1).join(', ')}</div>}{s.seals.length > 0 && <div className="small muted">seal {s.seals.join(', ')}</div>}</td>
                    <td className="small">{s.refs.slice(0, 3).map(r => r.value).join(', ')}</td>
                    <td className="small">{disp?.dateFrom ? fmtDate(dateOnly(disp.dateFrom)) : '–'}</td>
                    <td className="num">{lotq !== undefined ? fmtN(lotq) : '–'}{s.otherLots.length > 0 && <div><span className="tag amber" title={s.otherLots.join(', ')}>+{s.otherLots.length} other lot{s.otherLots.length > 1 ? 's' : ''}</span></div>}</td>
                    <td className="num">{s.received !== undefined ? fmtN(s.received) : '–'}</td>
                    <td className="num">{s.dispatched !== undefined ? fmtN(s.dispatched) : '–'}</td>
                    <td className="num">{s.onHand !== undefined ? fmtN(s.onHand) : '–'}</td>
                    <td className="small">{[...new Set(s.bbes.map(b => b.value.slice(0, 7)))].map(b => fmtDate(b)).join(', ')}</td>
                    <td><div className="chips">{s.orders.slice(0, 6).map(o => <span key={o.order} className={'tag ' + (o.pod ? 'green' : '')} title={`${fmtN(o.qty)} ${o.uom ?? ''} ${o.date ?? ''} ${o.customer ?? ''}`}>{o.order}{o.pod ? ' ✓' : ''}</span>)}{s.orders.length > 6 && <span className="tag">+{s.orders.length - 6}</span>}</div></td>
                    <td>{s.lotLevel && Object.values(s.stages).some(x => x?.level === 'shipment') ? <span className="tag amber">lot lost in warehouse</span> : s.lotLevel ? <span className="tag green">lot level</span> : <span className="tag amber">container level</span>}</td>
                  </tr>
                  {open === s.key && <tr><td colSpan={10} style={{ background: 'var(--bg)' }}><ShipmentDetail s={s} m={m} t={t} openDoc={openDoc} /></td></tr>}
                </React.Fragment>
              );
            })}
            {!ships.length && <tr><td colSpan={10} className="muted" style={{ padding: 24, textAlign: 'center' }}>No shipments link to this lot.</td></tr>}
          </tbody>
        </table>
      </div>
      {sites.length > 0 && (
        <div className="card pad">
          <h3>Factory and source records for the lot</h3>
          <RecTable recs={sites.flatMap(s => s.recs)} m={m} t={t} openDoc={openDoc} />
        </div>
      )}
      {[...t.hits].some(([, h]) => h.level === 'upstream') && (
        <div className="card pad">
          <h3>{sea === false ? 'Upstream: raw materials and ingredients' : 'Upstream: raw material, landing and catch'}</h3>
          <RecTable recs={[...t.hits].filter(([, h]) => h.level === 'upstream').map(([k]) => k)} m={m} t={t} openDoc={openDoc} />
        </div>
      )}
      <div className="small muted">Documents in this trace: {[...new Set([...t.hits.keys()].map(k => m.byId.get(k)!.docId))].map(d => docName(d)).join(' · ')}</div>
    </div>
  );
}

function ShipmentDetail({ s, m, t, openDoc }: { s: Shipment; m: Model; t: Trace; openDoc: (id: string) => void }) {
  const L = useLabel();
  return (
    <div className="stack" style={{ gap: 10, padding: '6px 2px' }}>
      <div className="chips">{STAGE_ORDER.filter(st => s.stages[st]).map(st => { const q = s.stages[st]!; return <span key={st} className={'tag ' + (q.level === 'lot' ? 'green' : 'amber')}>{L(st)}: {q.lotQty !== undefined ? fmtN(q.lotQty) + ' lot / ' : ''}{q.qty !== undefined ? fmtN(q.qty) + ' ' + (q.uom ?? '') : '–'}</span>; })}</div>
      {s.orders.length > 0 && <div className="small"><b>Orders:</b> {s.orders.map(o => `${o.order} (${fmtN(o.qty)} ${o.uom ?? ''}${o.date ? ', ' + fmtDate(dateOnly(o.date)) : ''}${o.customer ? ', ' + o.customer : ''}${o.pod ? ', POD ✓' : ', no POD'})`).join(' · ')}</div>}
      <RecTable recs={s.recs} m={m} t={t} openDoc={openDoc} />
    </div>
  );
}

export function RecTable({ recs, m, t, openDoc }: { recs: string[]; m: Model; t: Trace; openDoc: (id: string) => void }) {
  const L = useLabel();
  const [all, setAll] = useState(false);
  const rows = recs.map(r => m.byId.get(r)!).filter(r => r && r.src !== 'lot')
    .sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) || (a.date ?? '').localeCompare(b.date ?? ''));
  const shown = all ? rows : rows.slice(0, 40);
  return (
    <div className="tablewrap" style={{ background: '#fff', borderRadius: 10, border: '1px solid var(--line)' }}>
      <table className="t">
        <thead><tr><th>Stage</th><th>Date</th><th>Lot</th><th className="num">Qty</th><th>Identifiers</th><th>Where / who</th><th>Document</th></tr></thead>
        <tbody>
          {shown.map(r => (
            <tr key={r.id}>
              <td className="small"><b>{L(r.stage)}</b>{r.event && <div className="muted">{r.event}</div>}</td>
              <td className="small">{fmtDate(r.date)}</td>
              <td className="small mono">{r.lots.map(l => l.code).join(', ') || <span className="muted">not recorded</span>}{r.labelLot && <div className="muted">label: {r.labelLot}</div>}</td>
              <td className="num">{r.qty !== undefined ? fmtN(r.qty) : ''} <span className="muted small">{r.uom ?? ''}</span></td>
              <td className="small"><div className="chips">{r.ids.slice(0, 6).map((i, k) => <span key={k} className="tag" title={i.kind}>{i.kind}: {i.value}</span>)}</div>{r.note && <div className="muted" style={{ marginTop: 3 }}>{r.note}</div>}</td>
              <td className="small">{r.party}{r.counterparty ? ' → ' + r.counterparty : ''}{r.vessel ? ` · vessel ${r.vessel}` : ''}</td>
              <td className="small"><button className="link" onClick={() => openDoc(r.docId)}>{(m.docs.get(r.docId)?.extraction?.title ?? m.docs.get(r.docId)?.name ?? '').slice(0, 50)}</button>{r.page ? <span className="muted"> p.{r.page}</span> : r.sheetRow ? <span className="muted"> {r.sheetRow}</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 40 && !all && <div style={{ padding: 10 }}><button className="link" onClick={() => setAll(true)}>Show all {rows.length} records</button></div>}
    </div>
  );
}

/* ================================================================== */
/* Documents                                                           */
/* ================================================================== */

function DocsTab({ c, m, t, sel, setSel, onRetry, onSkip, onAddFiles }: { c: CaseMeta; m: Model; t: Trace | null; sel: string | null; setSel: (s: string) => void; onRetry: (ids?: string[], full?: boolean) => void; onSkip: (ids: string[]) => void; onAddFiles: (f: PickedFile[]) => void }) {
  const roots = c.docs.filter(d => !d.parentId || !c.docs.some(x => x.id === d.parentId));
  const kids = (id: string) => c.docs.filter(d => d.parentId === id);
  const cur = c.docs.find(d => d.id === sel) ?? c.docs.find(d => d.status === 'done') ?? c.docs[0];
  const inTrace = useMemo(() => new Set(t ? [...t.hits.keys()].map(k => m.byId.get(k)!.docId) : []), [t, m]);
  const Item = ({ d, depth }: { d: Doc; depth: number }) => (
    <>
      <div className={'docitem' + (cur?.id === d.id ? ' on' : '')} style={{ marginLeft: depth * 16 }} onClick={() => setSel(d.id)}>
        <Ext name={d.name} />
        <div className="grow">
          <div className="nm">{d.extraction?.title || d.name}</div>
          <div className="meta">{d.extraction ? d.extraction.doc_type.replace(/_/g, ' ') + ' · ' : ''}{d.path ? d.path + ' · ' : ''}{size(d.size)}{d.usage ? ' · ' + fmtUsd(docCost(d).usd) : ''}{inTrace.has(d.id) && <span className="tag green" style={{ marginLeft: 6, fontSize: 9.5, padding: '0 5px' }}>in trace</span>}</div>
        </div>
        <span className={'st ' + d.status}>{d.status === 'reading' ? <span className="spin" style={{ width: 12, height: 12 }} /> : d.status === 'done' ? (d.extraction?.readable === 'yes' ? 'read' : d.extraction?.readable === 'partial' ? 'partly' : 'unreadable') : d.status}</span>
      </div>
      {kids(d.id).map(k => <Item key={k.id} d={k} depth={depth + 1} />)}
    </>
  );
  return (
    <div className="docs">
      <div className="stack" style={{ gap: 12 }}>
        <div className="card doclist">{roots.map(d => <Item key={d.id} d={d} depth={0} />)}</div>
        <DropZone compact onFiles={onAddFiles} />
        <CostCard c={c} />
      </div>
      {cur ? <DocDetail d={cur} part={c.parts.find(p => p.id === cur.id)} m={m} onRetry={onRetry} onSkip={onSkip} c={c} /> : <div className="card pad sub">No documents.</div>}
    </div>
  );
}

export function DocDetail({ d, part, m, onRetry, onSkip, c }: { d: Doc; part?: Part; m: Model; onRetry: (ids?: string[], full?: boolean) => void; onSkip: (ids: string[]) => void; c: CaseMeta }) {
  const x = d.extraction;
  const recs = m.recs.filter(r => r.docId === d.id);
  const [page, setPage] = useState<number | undefined>(undefined);
  useEffect(() => setPage(undefined), [d.id]);
  const parent = d.parentId ? c.docs.find(p => p.id === d.parentId) : undefined;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="card pad">
        <div className="spread">
          <div className="grow"><div style={{ fontWeight: 700, fontSize: 15 }}>{x?.title || d.name}</div>
            <div className="sub">{d.name}{parent ? ` · from ${parent.name}` : ''}{d.pages ? ` · ${d.pages} pages` : ''}{d.model ? ` · read by ${d.model}${d.ms ? ` in ${Math.round(d.ms / 1000)}s` : ''}` : ''}{d.usage ? ` · ${fmtK(d.usage.input)} in / ${fmtK(d.usage.output + d.usage.thinking)} out tokens · ${(() => { const k = docCost(d); return fmtUsd(k.usd) + (k.unknown ? '+' : ''); })()}` : ''}</div></div>
          {d.status === 'failed' && <button className="btn ghost sm" onClick={() => onRetry([d.id])}>Retry</button>}
          {d.status === 'done' && /lite/.test(d.model ?? '') && <button className="btn ghost sm" onClick={() => onRetry([d.id], true)} title="Uses the full model: better on poor scans, costs more">Read again (full model)</button>}
          {d.status === 'done' && !/lite/.test(d.model ?? '') && <button className="btn ghost sm" onClick={() => onRetry([d.id])}>Read again</button>}
          {d.status === 'queued' && <button className="btn ghost sm" onClick={() => onSkip([d.id])}>Skip this file</button>}
          {d.status === 'skipped' && ['pdf', 'image', 'sheet', 'docx', 'email', 'text'].includes(d.partKind) && <button className="btn ghost sm" onClick={() => onRetry([d.id])}>Read anyway</button>}
          {m.copies.has(d.id) && <span className="tag amber">copy of another document, counted once</span>}
        </div>
        {d.error && <div className="note red" style={{ marginTop: 10 }}>{d.error}</div>}
        {d.note && <div className="note amber" style={{ marginTop: 10 }}>{d.note}</div>}
        {x && <>
          <p style={{ marginTop: 10, fontSize: 13, lineHeight: 1.5 }}>{x.summary}</p>
          {x.readable !== 'yes' && <div className="note amber" style={{ marginTop: 8 }}>{x.readable === 'no' ? 'Not readable' : 'Partly readable'}{x.readability_note ? ': ' + x.readability_note : ''}</div>}
          <div className="facts" style={{ marginTop: 12 }}>
            <dl className="kv">
              <dt>Type</dt><dd>{x.doc_type.replace(/_/g, ' ')}</dd>
              {x.issuer && <><dt>Issuer</dt><dd>{x.issuer}</dd></>}
              {x.document_date && <><dt>Date</dt><dd>{fmtDate(x.document_date)}</dd></>}
              {x.languages?.length ? <><dt>Language</dt><dd>{x.languages.join(', ')}</dd></> : null}
              {x.lot_code_notes && <><dt>Lot code</dt><dd>{x.lot_code_notes}</dd></>}
              {x.trace_request?.lot_code && <><dt>Trace request</dt><dd>{[x.trace_request.lot_code, x.trace_request.best_before, x.trace_request.product, x.trace_request.requested_at && 'at ' + x.trace_request.requested_at, x.trace_request.deadline && 'due ' + x.trace_request.deadline].filter(Boolean).join(' · ')}</dd></>}
            </dl>
            <div>
              {x.refs?.length ? <div className="chips">{x.refs.slice(0, 30).map((r, i) => <span key={i} className="tag" title={r.kind}><b>{r.kind}</b> {r.value}</span>)}</div> : null}
              {x.lots?.length ? <div className="chips" style={{ marginTop: 6 }}>{x.lots.slice(0, 30).map((l, i) => <span key={i} className="tag blue" title={[l.product, l.best_before].filter(Boolean).join(' ')}>lot {l.code}{l.quantity ? ` · ${fmtN(l.quantity)} ${l.uom ?? ''}` : ''}</span>)}</div> : null}
            </div>
          </div>
          <div className="small muted" style={{ marginTop: 10 }}>{x.events?.length ?? 0} events · {x.units?.length ?? 0} pallets/units · {recs.filter(r => r.src === 'row').length} spreadsheet rows read · {x.kdes?.length ?? 0} other KDEs{x.report_claims?.length ? ` · ${x.report_claims.length} report claims` : ''}{(x as any).__truncated ? ' · output was cut short (very long document)' : ''}</div>
          {x.events?.length ? (
            <div className="tablewrap" style={{ marginTop: 10, border: '1px solid var(--line)', borderRadius: 10 }}>
              <table className="t"><thead><tr><th>Event</th><th>Date</th><th>Lots</th><th className="num">Qty</th><th>Container / seal / vessel</th><th>Page</th></tr></thead>
                <tbody>{x.events.slice(0, 60).map((e, i) => (
                  <tr key={i}><td className="small"><b>{e.type}</b><div className="muted">{[e.location, e.to_party && '→ ' + e.to_party].filter(Boolean).join(' ')}</div></td><td className="small">{fmtDate(isoish(e.date))}</td>
                    <td className="small mono">{(e.lots ?? []).map(l => l.code + (l.quantity ? ` (${fmtN(l.quantity)})` : '')).join(', ')}{e.input_lots?.length ? <div className="muted">from {e.input_lots.map(l => l.code).join(', ')}</div> : null}</td>
                    <td className="num">{e.quantity ? fmtN(e.quantity) : ''} <span className="muted small">{e.uom ?? ''}</span></td>
                    <td className="small">{[e.container, e.seal && 'seal ' + e.seal, e.vessel && 'vessel ' + e.vessel].filter(Boolean).join(' · ')}</td>
                    <td className="small">{e.page ? <button className="link" onClick={() => setPage(e.page!)}>p.{e.page}</button> : ''}</td></tr>
                ))}</tbody></table></div>
          ) : null}
          {x.kdes?.length ? <dl className="kv" style={{ marginTop: 10 }}>{x.kdes.slice(0, 30).map((k, i) => <React.Fragment key={i}><dt>{k.name}</dt><dd>{k.value}</dd></React.Fragment>)}</dl> : null}
          {x.report_claims?.length ? <div style={{ marginTop: 10 }}><div className="small muted" style={{ fontWeight: 700 }}>CLAIMS IN THIS REPORT</div><dl className="kv" style={{ marginTop: 4 }}>{x.report_claims.map((k, i) => <React.Fragment key={i}><dt>{k.field}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{k.value}</dd></React.Fragment>)}</dl></div> : null}
        </>}
      </div>
      <Viewer d={d} part={part} page={page} />
    </div>
  );
}
const isoish = (s?: string | null) => (s ? s.slice(0, 16).replace('T', ' ') : undefined);

export function Viewer({ d, part, page }: { d: Doc; part?: Part; page?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [pdf, setPdf] = useState<Blob | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState(0);
  useEffect(() => {
    let u: string | null = null; setUrl(null); setPdf(null); setMissing(false); setTab(0);
    if (d.partKind === 'pdf' || d.partKind === 'image') {
      (async () => {
        let blob = await getFile(d.id);
        if (!blob) { const r = await apiFetch('/api/file/' + d.id); if (r.ok) blob = await r.blob(); }
        if (!blob) { setMissing(true); return; }
        if (d.partKind === 'pdf') { setPdf(blob); return; }
        u = URL.createObjectURL(new Blob([blob], { type: d.mime })); setUrl(u);
      })();
    }
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [d.id]);
  if (d.status === 'empty') return <div className="viewer"><div className="empty">This file is empty (0 bytes).</div></div>;
  if (d.partKind === 'pdf') return <div className="viewer">{pdf ? <PdfView blob={pdf} page={page} /> : <div className="empty">{missing ? 'The original file is not stored in this browser. Upload it again to view it.' : 'Loading…'}</div>}</div>;
  if (d.partKind === 'image') return <div className="viewer">{url ? <img src={url} alt={d.name} /> : <div className="empty">{missing ? 'Image not available.' : 'Loading…'}</div>}</div>;
  if (d.partKind === 'sheet' && part?.sheets) {
    const s = part.sheets[tab];
    return (
      <div className="viewer">
        <div className="sheettabs">{part.sheets.map((x, i) => <button key={i} className={i === tab ? 'on' : ''} onClick={() => setTab(i)}>{x.name} <span className="muted">({x.totalRows})</span></button>)}</div>
        <div className="sheetv"><table><tbody>{s?.rows.slice(0, 400).map((r, i) => r.some(v => v !== null && v !== '') ? <tr key={i}><td className="rn">{i + 1}</td>{r.slice(0, 30).map((v, j) => <td key={j} title={v === null ? '' : String(v)}>{v === null ? '' : String(v)}</td>)}</tr> : null)}</tbody></table>
          {s && s.rows.length > 400 && <div className="small muted" style={{ padding: 10 }}>Showing 400 of {s.rows.length} rows. All rows are used in the trace.</div>}</div>
      </div>
    );
  }
  if (d.partKind === 'email' && part) return <div className="viewer"><pre><b>From:</b> {part.email?.from}{'\n'}<b>To:</b> {part.email?.to}{'\n'}<b>Date:</b> {part.email?.date ? new Date(part.email.date).toLocaleString('en-GB') : ''}{'\n'}<b>Subject:</b> {part.email?.subject}{'\n'}<b>Attachments:</b> {part.email?.attachments.join(', ')}{'\n\n'}{part.text}</pre></div>;
  if ((d.partKind === 'docx' || d.partKind === 'text') && part?.text) return <div className="viewer"><pre>{part.text}</pre></div>;
  return <div className="viewer"><div className="empty">No preview for this file.</div></div>;
}

/* ================================================================== */
/* KDE data                                                            */
/* ================================================================== */

/* ================================================================== */
/* Checks                                                              */
/* ================================================================== */

export function AskModal({ ask, lot, onClose, showToast }: { ask: { to: string; question: string }; lot: string; onClose: () => void; showToast: (s: string) => void }) {
  const [to, setTo] = useState(ask.to); const [q, setQ] = useState(ask.question);
  const text = `Hello,\n\nWe are completing a traceability check on lot ${lot}. Please could you confirm the following:\n\n${q}\n\nThank you.`;
  return (
    <Modal title="Request missing information" onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={() => { copyText(text); showToast('Copied'); }}>Copy text</button>
      <a className="btn sm" href={`mailto:?subject=${encodeURIComponent('Traceability check – lot ' + lot)}&body=${encodeURIComponent(text)}`} onClick={onClose}>Open in email</a>
    </>}>
      <div className="sub">A short, pre-filled request for just this gap. Edit before sending.</div>
      <div className="field"><label>To</label><input value={to} onChange={e => setTo(e.target.value)} /></div>
      <div className="field"><label>Question</label><textarea rows={5} value={q} onChange={e => setQ(e.target.value)} /></div>
      <div className="field"><label>Message</label><textarea rows={8} value={text} readOnly /></div>
    </Modal>
  );
}

/* ================================================================== */
/* Report                                                              */
/* ================================================================== */

function ReportTab({ c, m, t, findings, update, showToast }: { c: CaseMeta; m: Model; t: Trace; findings: Finding[]; update: (fn: (c: CaseMeta) => CaseMeta) => void; showToast: (s: string) => void }) {
  const fields = buildReport(c, m, t, findings, c.aiReview);
  const claims = c.docs.filter(d => d.extraction?.report_claims?.length);
  const rc = c.aiReview?.report_check ?? [];
  const set = (k: string, v: string) => update(x => ({ ...x, reportEdits: { ...(x.reportEdits ?? {}), [k]: v } }));
  return (
    <div className="stack">
      <div className="spread">
        <div className="sub">Filled in from the documents. Edit anything before exporting; your edits are kept.</div>
        <div className="row">
          {c.reportEdits && Object.keys(c.reportEdits).length > 0 && <button className="link" onClick={() => update(x => ({ ...x, reportEdits: {} }))}>Reset to document values</button>}
          <button className="btn ghost sm" onClick={() => { const sd = stdFor(c, m, t); download(`${alnum(c.name)}_KDEs.csv`, '\ufeff' + eventsCsv(buildEvents(c, m, t, sd, c.kdeAi), sd, id => m.docs.get(id)?.extraction?.title ?? id), 'text/csv'); }}>KDE spreadsheet (.csv)</button>
          <button className="btn sm" onClick={async () => { const b = await exportDocx(`${c.name} · lot ${c.lot}`, fields, findings, c.aiReview); download(`Traceability summary report – ${c.lot.replace(/[^\w-]+/g, '_')}.docx`, b); showToast('Report downloaded'); }}>Download report (.docx)</button>
        </div>
      </div>
      {claims.length > 0 && (
        <div className="card pad">
          <h3>Compared with the submitted report <span className="muted small" style={{ fontWeight: 600 }}>· {claims.map(d => d.extraction!.title).join(', ')}</span></h3>
          {rc.length ? (
            <div className="tablewrap"><table className="t"><thead><tr><th>Field</th><th>Report says</th><th>Documents show</th><th>Status</th></tr></thead>
              <tbody>{rc.map((r, i) => (
                <tr key={i}><td className="small"><b>{r.field}</b></td><td className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.reported}</td><td className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.evidence}{r.note ? <div className="muted">{r.note}</div> : null}</td>
                  <td><span className={'tag ' + (r.status === 'matches' ? 'green' : r.status === 'differs' ? 'red' : 'amber')}>{r.status.replace(/_/g, ' ')}</span></td></tr>
              ))}</tbody></table></div>
          ) : <div className="sub">{c.aiReview && !c.aiReview.at ? 'Checking the report against the documents…' : 'Run the AI review (Checks tab) to compare each claim with the evidence.'}</div>}
        </div>
      )}
      <div className="card pad report">
        <h3>Traceability summary report</h3>
        <div className="rgrid">
          {fields.map(f => (
            <React.Fragment key={f.key}>
              <div className="lab">{f.label}</div>
              <div className="field"><textarea rows={f.long ? Math.min(10, Math.max(2, f.value.split('\n').length + 1)) : 1} value={f.value} onChange={e => set(f.key, e.target.value)} /></div>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/** What Gemini cost for this trace, at Google's list prices, from the token counts recorded on every call. */
export function CostCard({ c }: { c: CaseMeta }) {
  const k = caseCost(c);
  if (!k.calls) return null;
  return (
    <div className="card pad costcard">
      <div className="spread"><b>AI cost of this trace</b><span className="bignum2">{fmtUsd(k.usd)}{k.unknownModels.length ? '+' : ''}</span></div>
      <dl className="kv small" style={{ marginTop: 6 }}>
        <dt>Reading {k.docsRead} documents</dt><dd>{fmtUsd(k.reading)} <span className="muted">· {fmtUsd(k.perDoc)} per document · {fmtUsd(k.perPage)} per page</span></dd>
        {k.review > 0 && <><dt>AI review</dt><dd>{fmtUsd(k.review)}</dd></>}
        {k.kde > 0 && <><dt>KDE check</dt><dd>{fmtUsd(k.kde)}</dd></>}
        {k.byModel.map(r => <React.Fragment key={r.model}><dt className="muted">{r.model}</dt><dd className="muted">{r.usage.calls} calls · {fmtK(r.usage.input)} in · {fmtK(r.usage.output + r.usage.thinking)} out{r.usd !== undefined ? ' · ' + fmtUsd(r.usd) : ' · price not known'}</dd></React.Fragment>)}
      </dl>
      <div className="small muted" style={{ marginTop: 6 }}>AI cost at list prices ({PRICES_AS_OF}), from the token counts recorded on each call. Your Google Cloud bill is the final word.</div>
      <button className="link small" style={{ marginTop: 4 }} onClick={() => download(`${alnum(c.name)}_AI_usage.csv`, '\ufeff' + usageCsv(c), 'text/csv')}>Download usage per document (.csv)</button>
    </div>
  );
}

/** Review the traces found in a mixed upload before splitting it. */
export function SplitModal({ c, groups, onClose, onSplit }: { c: CaseMeta; groups: SplitGroup[]; onClose: () => void; onSplit: (g: SplitGroup[], keepLoose: boolean) => void }) {
  const [gs, setGs] = useState(groups.map(g => ({ ...g })));
  const [keepLoose, setKeepLoose] = useState(false);
  const docName = (id: string) => { const d = c.docs.find(x => x.id === id); return d?.extraction?.title ?? d?.name ?? id; };
  const main = gs.filter(g => g.key !== 'loose'), loose = gs.find(g => g.key === 'loose');
  return (
    <Modal wide title={`Split into ${main.length + (keepLoose && loose ? 1 : 0)} traces`} onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" onClick={() => onSplit(gs, keepLoose)}>Split into {main.length + (keepLoose && loose ? 1 : 0)} traces</button>
    </>}>
      <div className="note">Each group becomes its own trace with its documents and their readings, so no reading is paid for twice. The lot to trace is taken from the trace request or the documents; correct it here if needed. The AI review then runs for each new trace.</div>
      {main.map((g, i) => (
        <div key={g.key} className="splitgrp">
          <div className="spread"><b>{g.product ?? g.folder ?? `Group ${i + 1}`}</b><span className="muted small">{g.docIds.length} documents{g.requests ? ` · ${g.requests} trace request${g.requests > 1 ? 's' : ''}` : ''}{g.folder ? ` · folder ${g.folder}` : ''}</span></div>
          <div className="row" style={{ gap: 8, marginTop: 6 }}><label className="small muted" style={{ fontWeight: 700 }}>LOT</label>
            <input value={g.lot ?? ''} placeholder="lot code (or leave empty to pick after)" onChange={e => setGs(x => x.map(y => (y.key === g.key ? { ...y, lot: e.target.value, label: [y.product, e.target.value && 'lot ' + e.target.value].filter(Boolean).join(' – ') || y.label } : y)))} style={{ flex: 1 }} /></div>
          <div className="small muted" style={{ marginTop: 6 }}>{g.docIds.slice(0, 6).map(docName).join(' · ')}{g.docIds.length > 6 ? ` · +${g.docIds.length - 6} more` : ''}</div>
        </div>
      ))}
      {loose && <label className="row small" style={{ gap: 8, marginTop: 10, cursor: 'pointer' }}><input type="checkbox" checked={keepLoose} onChange={e => setKeepLoose(e.target.checked)} />
        Also keep the {loose.docIds.length} documents not linked to any group as a separate trace <span className="muted">({loose.docIds.slice(0, 3).map(docName).join(', ')}{loose.docIds.length > 3 ? '…' : ''})</span></label>}
    </Modal>
  );
}
