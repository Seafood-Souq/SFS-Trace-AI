// KDEs as event cards along the chain. Each card is one real event (a landing, a shipment, a delivery), with its key
// data elements worked out from all documents: found (with the source), to confirm (with why), or missing.
// Values that make no sense at that event are shown as "not used" with the reason. People confirm, choose or type values;
// what is still missing can be requested from each supplier in one message.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, KdeEntry, Stage } from '../lib/types';
import { STAGE_LABEL } from '../lib/types';
import type { Model, Trace } from '../lib/engine';
import { USER_DOC } from '../lib/engine';
import type { Std, StdChoice } from '../lib/standards';
import { buildEvents, eventCoverage, eventsCsv, aiSig, type KEvent, type KVal } from '../lib/kevents';
import { checkKdes } from '../lib/pipeline';
import { download } from '../lib/report';
import { alnum, fmtDate } from '../lib/normalize';
import { Modal, copyText } from '../components/ui';

type Target = { ev: KEvent; line: string; v: KVal; lineLabel?: string };

export function KdesTab({ m, t, c, std, update, openDoc, showToast, initial }: { m: Model; t: Trace; c: CaseMeta; std: Std; update: (fn: (c: CaseMeta) => CaseMeta) => void; openDoc: (id: string) => void; showToast: (s: string) => void; initial?: { stage: Stage; add: boolean } }) {
  const evs = useMemo(() => buildEvents(c, m, t, std, c.kdeAi), [m, t, std, c.kdeAi, c.kdeDecisions]);
  const cov = eventCoverage(evs, std);
  const initCte = initial ? std.cteOfStage(initial.stage) : undefined;
  const [only, setOnly] = useState<string>(initCte ?? 'all');
  const [attention, setAttention] = useState(false);
  const [edit, setEdit] = useState<Target | null>(null);
  const [add, setAdd] = useState<{ cte: string; stage?: Stage } | null>(initCte && initial?.add ? { cte: initCte, stage: initial.stage } : null);
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  const docName = (d?: string) => (d ? m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d : '');
  const stale = c.kdeAi?.at && !c.kdeAi.error && c.kdeAi.sig && c.kdeAi.sig !== aiSig(evs);
  const by = c.completedBy;

  const decide = (ev: KEvent, line: string, key: string, value: string, unit?: string) =>
    update(x => ({ ...x, kdeDecisions: { ...(x.kdeDecisions ?? {}), [`${ev.id}|${line}|${key}`]: { value, unit, by, at: new Date().toISOString() } } }));
  const undo = (ev: KEvent, line: string, key: string) => update(x => { const d = { ...(x.kdeDecisions ?? {}) }; delete d[`${ev.id}|${line}|${key}`]; return { ...x, kdeDecisions: d }; });
  const runCheck = async () => {
    setChecking(true);
    try { const k = await checkKdes(c); update(x => ({ ...x, kdeAi: k })); showToast('KDEs checked'); }
    catch (e: any) { showToast('AI check failed: ' + String(e?.message ?? e).slice(0, 120)); }
    finally { setChecking(false); }
  };
  const act = { openDoc, docName, setEdit, decide, undo };
  const shown = evs.filter(e => (only === 'all' || e.cte === only) && (!attention || e.doubts || e.have < e.need));
  const empty = std.ctes.filter(k => !evs.some(e => e.cte === k) && (only === 'all' || only === k));

  return (
    <div className="stack">
      <div className="card pad stdbar">
        <div style={{ minWidth: 260, flex: 1 }}>
          <div className="small muted" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>Key data elements · {std.name}</div>
          <div className="kpibar">
            <span><b>{cov.pct}%</b> of required KDEs found</span>
            {cov.doubts > 0 && <span className="tag amber">{cov.doubts} to confirm</span>}
            <span className="muted small">{std.auto ? `Standard picked automatically: ${std.why}.` : 'Standard chosen by you.'}</span>
          </div>
          <div className="small" style={{ marginTop: 4 }}>
            {checking ? <span className="muted">AI is checking the KDEs…</span>
              : c.kdeAi?.error ? <span style={{ color: 'var(--red-d)' }}>AI check failed: {c.kdeAi.error.slice(0, 120)}</span>
              : c.kdeAi?.at ? <span className="muted">Checked by AI {new Date(c.kdeAi.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{stale ? ' · documents or events changed since' : ''}</span>
              : <span className="muted">Rules applied. The AI check has not run yet.</span>}
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button className={'btn sm' + (c.kdeAi?.at && !stale ? ' ghost' : '')} disabled={checking} onClick={runCheck}>{c.kdeAi?.at ? 'Check again with AI' : 'Check with AI'}</button>
          <button className="btn ghost sm" onClick={() => setAsking(true)}>Request missing data</button>
          <select value={c.standard ?? 'auto'} onChange={e => update(x => ({ ...x, standard: e.target.value as StdChoice }))} title="KDE standard">
            <option value="auto">Standard: automatic</option>
            <option value="gdst_wild">GDST 1.2, wild-caught</option>
            <option value="gdst_farm">GDST 1.2, farmed</option>
            <option value="fsma">FSMA 204, general food</option>
          </select>
          <button className="btn ghost sm" onClick={() => download(`${alnum(c.name)}_KDEs_${std.short.replace(/\W/g, '')}_${alnum(c.lot)}.csv`, '﻿' + eventsCsv(evs, std, docName), 'text/csv')}>Download (.csv)</button>
        </div>
      </div>

      <div className="spread">
        <div className="chips">
          <button className={'tag click ' + (only === 'all' ? 'dark' : '')} onClick={() => setOnly('all')}>All events {evs.length}</button>
          {std.ctes.map(k => { const v = cov.by.get(k); const p = v && v.need ? Math.round(v.have / v.need * 100) : 0;
            return <button key={k} className={'tag click ' + (only === k ? 'dark' : !v ? '' : p > 80 ? 'green' : p > 50 ? 'amber' : 'red')} onClick={() => setOnly(only === k ? 'all' : k)}>{k}{v ? ` · ${p}%` : ' · none'}{v?.doubts ? ` · ${v.doubts}?` : ''}</button>; })}
        </div>
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" checked={attention} onChange={e => setAttention(e.target.checked)} />Only events that need attention</label>
      </div>

      {shown.map(ev => <EventCard key={ev.id} ev={ev} std={std} act={act} onRemove={ev.added ? () => update(x => ({ ...x, userEvents: (x.userEvents ?? []).filter(u => !ev.recIds.includes('user:' + u.id)) })) : undefined} />)}
      {empty.map(k => (
        <div key={k} className="ctehead empty"><b>{k}</b><span className="muted small">No {k.toLowerCase()} event in the documents</span><span className="grow" /><button className="btn ghost sm" onClick={() => setAdd({ cte: k })}>+ Add {k.toLowerCase()} event</button></div>
      ))}
      {only !== 'all' && !empty.length && <div><button className="btn ghost sm" onClick={() => setAdd({ cte: only })}>+ Add another {only.toLowerCase()} event</button></div>}

      {edit && <EditValue t={edit} onClose={() => setEdit(null)} onSave={(v, u) => { decide(edit.ev, edit.line, edit.v.key, v, u); setEdit(null); showToast('Saved'); }} />}
      {add && <AddEvent cte={add.cte} stage={add.stage} c={c} std={std} onClose={() => setAdd(null)} onSave={(stage, entry) => {
        update(x => ({ ...x, userEvents: [...(x.userEvents ?? []), { id: crypto.randomUUID(), stage, cte: add.cte, values: entry, by, at: new Date().toISOString() }] }));
        setAdd(null); showToast('Event added. The trace and checks are updated.');
      }} />}
      {asking && <SupplierRequests evs={evs} c={c} m={m} t={t} std={std} onClose={() => setAsking(false)} showToast={showToast} />}
    </div>
  );
}

type Act = { openDoc: (id: string) => void; docName: (id?: string) => string; setEdit: (t: Target) => void; decide: (ev: KEvent, line: string, key: string, value: string, unit?: string) => void; undo: (ev: KEvent, line: string, key: string) => void };

function EventCard({ ev, std, act, onRemove }: { ev: KEvent; std: Std; act: Act; onRemove?: () => void }) {
  const [open, setOpen] = useState(ev.doubts > 0 || ev.have < ev.need);
  const [optional, setOptional] = useState(false);
  const [allLines, setAllLines] = useState(false);
  const vals = Object.values(ev.vals).filter(v => optional || v.required || v.status !== 'na');
  const order = (v: KVal) => ({ doubt: 0, missing: 1, ok: 2, user: 2, na: 3 }[v.status]);
  const sorted = [...vals].sort((a, b) => order(a) - order(b));
  // the row label already names the vessel / order; do not repeat it as a column when it is settled
  const lineKeys = ev.lineKeys.filter(k => ev.lines.some(l => l.vals[k] && l.vals[k].status !== 'na'))
    .filter(k => !(k === 'vessel' && ev.lines.every(l => l.vals.vessel?.value === l.label && l.vals.vessel.status !== 'doubt')));
  const pct = ev.need ? Math.round(ev.have / ev.need * 100) : 100;
  const lines = allLines ? ev.lines : ev.lines.slice(0, 8);
  return (
    <div className="card evcard">
      <div className="evhead" onClick={() => setOpen(!open)}>
        <span className="cte">{ev.cte}</span>
        <div className="grow">
          <div className="evtitle">{ev.title}{ev.added && <span className="tag blue" style={{ marginLeft: 8 }}>Added by you</span>}</div>
          <div className="small muted">{ev.level === 'lot' ? 'Lot recorded on the documents' : ev.level === 'shipment' ? 'Linked by container / order, not by lot' : ev.level === 'upstream' ? 'Raw material / catch linked to the lot' : ev.added ? 'Added by you' : 'Not linked to the lot yet'} · {ev.docIds.filter(d => d !== USER_DOC).length} document{ev.docIds.length !== 1 ? 's' : ''}</div>
        </div>
        <div className="evscore">
          <div className="bar"><i style={{ width: pct + '%', background: pct > 80 ? 'var(--green)' : pct > 50 ? 'var(--amber)' : 'var(--red)' }} /></div>
          <div className="small"><b>{ev.have}</b> of {ev.need} required{ev.doubts ? <span className="tag amber" style={{ marginLeft: 6 }}>{ev.doubts} to confirm</span> : null}</div>
        </div>
        <span className="chev">{open ? '▾' : '▸'}</span>
      </div>
      {open && <div className="evbody">
        {ev.aiNote && <div className="note" style={{ marginBottom: 10 }}>{ev.aiNote}</div>}
        <div className="kdegrid">{sorted.filter(v => v.status !== 'missing' && v.status !== 'na').map(v => <KdeItem key={v.key} v={v} ev={ev} line="" act={act} />)}</div>
        {sorted.some(v => v.status === 'missing' || (v.status === 'na' && optional)) && <div className="missrow">
          <span className="small" style={{ fontWeight: 700 }}>Missing</span>
          {sorted.filter(v => v.status === 'missing' || (v.status === 'na' && optional)).map(v => (
            <button key={v.key} className={'mchip' + (v.required ? '' : ' opt')} title={[v.aiNote, v.rejected.length ? 'Not used: ' + v.rejected.map(r => `${r.value} (${r.why})`).join('; ') : ''].filter(Boolean).join('\n') || 'Click to add'} onClick={() => act.setEdit({ ev, line: '', v })}>
              + {v.label}{v.rejected.length ? ' ⓘ' : ''}{v.aiNote ? ' 💬' : ''}
            </button>))}
        </div>}
        {sorted.some(v => v.status === 'missing' && v.rejected.length) && <div className="small muted" style={{ marginTop: 6 }}>ⓘ = the documents give a value that does not fit this event (hover to see it and why).</div>}
        {lineKeys.length > 0 && <>
          <div className="small muted" style={{ fontWeight: 700, margin: '14px 0 6px', textTransform: 'uppercase', letterSpacing: '.04em' }}>{/Fishing|Landing|Transshipment/.test(ev.cte) ? 'Per vessel' : /dispatch|delivery/.test(ev.group) ? 'Per order' : /Processing/.test(ev.cte) ? 'Per batch' : 'Per record'} · {ev.lines.length}</div>
          <div className="tablewrap"><table className="t lines">
            <thead><tr><th></th>{lineKeys.map(k => { const v = ev.lines.find(l => l.vals[k])!.vals[k]; return <th key={k}>{v.label}{v.required ? '' : ' (opt.)'}</th>; })}</tr></thead>
            <tbody>{lines.map(l => (
              <tr key={l.id}><td className="small"><b>{l.label}</b></td>
                {lineKeys.map(k => { const v = l.vals[k]; return <td key={k}>{v ? <LineCell v={v} onClick={() => act.setEdit({ ev, line: l.id, v, lineLabel: l.label })} docName={act.docName} /> : null}</td>; })}
              </tr>))}</tbody>
          </table></div>
          {ev.lines.length > 8 && <button className="link small" onClick={() => setAllLines(!allLines)}>{allLines ? 'Show fewer' : `Show all ${ev.lines.length}`}</button>}
          {ev.lines.some(l => Object.values(l.vals).some(v => v.status === 'doubt' || v.rejected.length)) && <div className="small muted" style={{ marginTop: 6 }}>Amber cells need confirming; click a cell to see the sources, confirm or change it.</div>}
        </>}
        <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
          <div className="chips">{ev.docIds.filter(d => d !== USER_DOC).slice(0, 6).map(d => <span key={d} className="tag click" onClick={() => act.openDoc(d)} title={act.docName(d)}>{act.docName(d).slice(0, 40)}</span>)}</div>
          <div className="row">
            {Object.values(ev.vals).some(v => !v.required && v.status === 'na') && <button className="link small" onClick={() => setOptional(!optional)}>{optional ? 'Hide optional KDEs' : 'Show optional KDEs'}</button>}
            {onRemove && <button className="link small" style={{ color: 'var(--red-d)' }} onClick={onRemove}>Remove event</button>}
          </div>
        </div>
      </div>}
    </div>
  );
}

const ICON: Record<string, string> = { ok: '✓', user: '✓', doubt: '?', missing: '–', na: '' };
function fmtVal(v: KVal) { if (!v.value) return ''; const s = v.key === 'date' ? fmtDate(v.value) : v.value; return v.unit ? `${s} ${v.unit}` : s; }

function KdeItem({ v, ev, line, act }: { v: KVal; ev: KEvent; line: string; act: Act }) {
  const [more, setMore] = useState(false);
  const tgt = { ev, line, v };
  return (
    <div className={'kitem ' + v.status}>
      <div className="klabel">{v.label}{v.required ? '' : <span className="muted"> (optional)</span>}</div>
      <div className="kvalue">
        <span className={'kicon ' + v.status}>{ICON[v.status]}</span>
        {v.value ? <span className="kv">{fmtVal(v)}</span> : <span className="muted">{v.status === 'na' ? 'Not applicable / not given' : 'Missing'}</span>}
        <span className="grow" />
        <button className="link small" onClick={() => act.setEdit(tgt)}>{v.value ? 'Change' : 'Add'}</button>
      </div>
      {(v.status === 'ok' || v.status === 'doubt') && v.value && <div className="ksrc">{v.src === 'ai' ? 'Worked out by AI' : v.docId ? <>From <button className="link" onClick={() => act.openDoc(v.docId!)}>{act.docName(v.docId).slice(0, 50)}</button></> : v.why ?? ''}{v.src === 'linked' && v.docId ? ' (another document in the trace)' : ''}{v.src === 'issuer' ? ' (document issuer)' : ''}</div>}
      {v.status === 'user' && <div className="ksrc">Confirmed / entered by you · <button className="link" onClick={() => act.undo(ev, line, v.key)}>undo</button></div>}
      {v.status === 'doubt' && <div className="kwhy">{v.why ?? v.aiNote}{v.why && v.aiNote ? <div>AI: {v.aiNote}</div> : null}
        <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
          <button className="btn sm" onClick={() => act.decide(ev, line, v.key, v.value!, v.unit)}>Confirm</button>
          {v.alts.slice(0, 3).map((a, i) => <button key={i} className="btn ghost sm" title={a.docId ? 'From ' + act.docName(a.docId) : undefined} onClick={() => act.decide(ev, line, v.key, a.value, a.unit)}>Use “{a.value}{a.unit ? ' ' + a.unit : ''}”</button>)}
        </div></div>}
      {v.status === 'missing' && v.aiNote && <div className="kwhy muted">{v.aiNote}</div>}
      {v.status === 'ok' && v.aiNote && <div className="ksrc">AI: {v.aiNote}</div>}
      {v.status !== 'doubt' && v.alts.length > 0 && <div className="ksrc">Also stated: {v.alts.slice(0, 2).map(a => `${a.value}${a.unit ? ' ' + a.unit : ''}`).join('; ')}</div>}
      {v.rejected.length > 0 && <div className="krej">
        <button className="link small" onClick={() => setMore(!more)}>{more ? '▾' : '▸'} {v.rejected.length} value{v.rejected.length > 1 ? 's' : ''} not used</button>
        {more && v.rejected.map((r, i) => <div key={i} className="small"><s>{r.value}</s> <span className="muted">· {r.why}{r.docId ? ` (${act.docName(r.docId).slice(0, 40)})` : ''}</span></div>)}
      </div>}
    </div>
  );
}

function LineCell({ v, onClick, docName }: { v: KVal; onClick: () => void; docName: (id?: string) => string }) {
  const tip = [v.why, v.aiNote, v.docId ? 'From ' + docName(v.docId) : '', v.alts.length ? 'Also: ' + v.alts.map(a => a.value + (a.unit ? ' ' + a.unit : '')).join('; ') : '', v.rejected.length ? 'Not used: ' + v.rejected.map(r => `${r.value} (${r.why})`).join('; ') : ''].filter(Boolean).join('\n');
  return <button className={'lcell ' + v.status} onClick={onClick} title={tip}>{v.value ? fmtVal(v) : v.status === 'na' ? '' : '+ add'}{v.status === 'doubt' ? ' ?' : ''}{v.status === 'user' ? ' ✓' : ''}</button>;
}

function EditValue({ t, onClose, onSave }: { t: Target; onClose: () => void; onSave: (v: string, unit?: string) => void }) {
  const { v } = t;
  const [val, setVal] = useState(v.value ?? '');
  const [unit, setUnit] = useState(v.unit ?? '');
  const qty = v.key === 'quantity';
  return (
    <Modal title={`${v.label}${t.lineLabel ? ' · ' + t.lineLabel : ''}`} onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={!val.trim()} onClick={() => onSave(val.trim(), qty ? unit.trim() || undefined : undefined)}>Save</button>
    </>}>
      <div className="small muted" style={{ marginBottom: 8 }}>{t.ev.cte} · {t.ev.title}</div>
      {(v.why || v.aiNote) && <div className="note" style={{ marginBottom: 10 }}>{v.why}{v.why && v.aiNote ? ' ' : ''}{v.aiNote}</div>}
      {[...(v.value ? [{ value: v.value, unit: v.unit, label: 'Current' }] : []), ...v.alts.map(a => ({ value: a.value, unit: a.unit, label: 'Also stated' }))].length > 1 && (
        <div className="chips" style={{ marginBottom: 10 }}>{[...(v.value ? [{ value: v.value, unit: v.unit }] : []), ...v.alts].map((a, i) => <button key={i} className="tag click" onClick={() => { setVal(a.value); setUnit(a.unit ?? ''); }}>{a.value}{a.unit ? ' ' + a.unit : ''}</button>)}</div>
      )}
      <div className="form">
        <div className="field"><label>{qty ? 'Quantity' : v.label}</label><input autoFocus value={val} onChange={e => setVal(e.target.value)} placeholder={v.key === 'date' ? 'e.g. 12/11/2026' : ''} /></div>
        {qty && <div className="field"><label>Unit</label><input value={unit} onChange={e => setUnit(e.target.value)} placeholder="kg, cases…" /></div>}
      </div>
      {v.rejected.length > 0 && <div className="small muted" style={{ marginTop: 8 }}>Not used: {v.rejected.map(r => `“${r.value}” (${r.why})`).join('; ')}</div>}
    </Modal>
  );
}

/** An event no document covers (e.g. a receipt nobody sent): enough to link it into the trace. */
function AddEvent({ cte, stage, c, std, onClose, onSave }: { cte: string; stage?: Stage; c: CaseMeta; std: Std; onClose: () => void; onSave: (stage: Stage, e: KdeEntry) => void }) {
  const stages = std.stagesFor[cte] ?? ['source'];
  const [st, setSt] = useState<Stage>(stage && stages.includes(stage) ? stage : stages[0]);
  const [e, setE] = useState<KdeEntry>({ lot: c.lot });
  const cols = std.cols(cte).filter(x => x.key !== 'reference');
  const link: { key: keyof KdeEntry; label: string }[] = [{ key: 'container', label: 'Container' }, { key: 'po', label: 'Purchase order' }, { key: 'so', label: 'Sales / customer order' }, { key: 'grn', label: 'GRN / receipt no.' }, { key: 'delivery_note', label: 'Delivery note' }, { key: 'sscc', label: 'SSCC(s)' }];
  const linkable = !!((e.lot ?? '').trim() || link.some(f => (e[f.key] ?? '').trim()));
  return (
    <Modal wide title={`Add a ${cte.toLowerCase()} event`} onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={!linkable || !(e.date ?? '').trim()} onClick={() => onSave(st, e)}>Add event</button>
    </>}>
      <div className="note">For an event no document covers. Give the date and at least the lot or a container / order number that appears in the documents, so it links into the trace. Leave blank what you do not know.</div>
      {stages.length > 1 && <div className="field"><label>Step</label><select value={st} onChange={x => setSt(x.target.value as Stage)}>{stages.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select></div>}
      <div className="form">{cols.map(col => <div className="field" key={col.key}><label>{col.label}{std.req(cte).has(col.key) ? ' *' : ''}</label><input value={e[col.key] ?? ''} onChange={x => setE(p => ({ ...p, [col.key]: x.target.value }))} placeholder={col.hint} /></div>)}</div>
      <div className="small" style={{ fontWeight: 700, marginTop: 4 }}>Linking keys</div>
      <div className="form">{link.map(f => <div className="field" key={f.key}><label>{f.label}</label><input value={e[f.key] ?? ''} onChange={x => setE(p => ({ ...p, [f.key]: x.target.value }))} /></div>)}</div>
      <div className="field"><label>Note / source</label><input value={e.note ?? ''} onChange={x => setE(p => ({ ...p, note: x.target.value }))} placeholder="e.g. Confirmed by phone with Bretts, 30 Nov" /></div>
    </Modal>
  );
}

/* ---------------- supplier requests ---------------- */
const AUTH = /ministry|authority|department|government|agency|customs|certif/i;
function SupplierRequests({ evs, c, m, t, std, onClose, showToast }: { evs: KEvent[]; c: CaseMeta; m: Model; t: Trace; std: Std; onClose: () => void; showToast: (s: string) => void }) {
  // who to ask: the company handling the event; catch and landing data comes from the processor that bought the fish
  const processor = evs.find(e => /Processing|Transformation/.test(e.cte))?.party
    ?? [...m.docs.values()].flatMap(d => d.extraction?.parties ?? []).find(p => p.role === 'producer' || p.role === 'factory')?.name;
  const owner = (e: KEvent) => /Fishing|Landing|Transshipment|Farm|Hatchery|Feed|Harvest/.test(e.cte) ? processor ?? e.party ?? 'Supplier'
    : e.party && !AUTH.test(e.party) ? e.party : m.docs.get(e.docIds[0])?.extraction?.issuer ?? 'Supplier';
  const groups = new Map<string, { ev: KEvent; items: string[] }[]>();
  for (const e of evs.filter(x => x.linked || x.added)) {
    const items: string[] = [];
    const say = (v: KVal, line?: string) => {
      if (!v.required || (v.status !== 'missing' && v.status !== 'doubt')) return;
      items.push(v.status === 'missing' ? `${v.label}${line ? ` (${line})` : ''}` : `${v.label}${line ? ` (${line})` : ''}: please confirm "${fmtVal(v)}"${v.why ? ` (${v.why.replace(/\.$/, '')})` : ''}`);
    };
    Object.values(e.vals).forEach(v => say(v));
    e.lines.forEach(l => Object.values(l.vals).forEach(v => say(v, e.lines.length > 1 ? l.label : undefined)));
    if (!items.length) continue;
    const k = owner(e); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push({ ev: e, items });
  }
  const parties = [...groups.keys()];
  const [sel, setSel] = useState(parties[0] ?? '');
  const text = (p: string) => {
    const list = groups.get(p) ?? [];
    return [`Hello ${p},`, '', `For our traceability exercise on lot ${c.lot}${t.product ? ` (${t.product})` : ''} we need the key data elements below (${std.name}). Please reply with the values, or send the documents that show them.`, '',
      ...list.flatMap(({ ev, items }) => [`${ev.cte}: ${ev.title}`, ...items.slice(0, 30).map(i => `  • ${i}`), '']),
      'Thank you,', c.completedBy ?? ''].join('\n');
  };
  const subject = `Traceability data needed: lot ${c.lot}`;
  return (
    <Modal wide title="Request missing data from suppliers" onClose={onClose} footer={<button className="btn ghost sm" onClick={onClose}>Close</button>}>
      {!parties.length ? <p className="sub">Nothing to request: every required KDE is found or confirmed.</p> : <>
        <div className="chips" style={{ marginBottom: 10 }}>{parties.map(p => <button key={p} className={'tag click ' + (sel === p ? 'dark' : '')} onClick={() => setSel(p)}>{p} · {groups.get(p)!.reduce((a, g) => a + g.items.length, 0)}</button>)}</div>
        <div className="small muted" style={{ marginBottom: 6 }}>Missing and to-confirm KDEs for the events this company handled. Edit before sending if needed; replies can be uploaded to the trace and are read like any document.</div>
        <textarea className="mailtext" value={text(sel)} readOnly rows={16} />
        <div className="row" style={{ marginTop: 8, gap: 8 }}>
          <button className="btn sm" onClick={() => { copyText(`${subject}\n\n${text(sel)}`); showToast('Copied'); }}>Copy</button>
          <a className="btn ghost sm" href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text(sel).slice(0, 1800))}`}>Open in email</a>
        </div>
      </>}
    </Modal>
  );
}
