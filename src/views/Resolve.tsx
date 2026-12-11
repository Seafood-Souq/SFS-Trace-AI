// Resolve: every issue and every key data element in chain order, with Confirm / Ask [supplier] / Accept / Undo.
// Values typed here are the same decisions the KDE page stored (kdeDecisions + supplier master data);
// "Ask" puts the row on that supplier's request (Requests step); "Accept" keeps the gap and says so in the report.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, Finding, FindingState, Stage } from '../lib/types';
import type { TraceData } from '../lib/traceData';
import { shortCo } from '../lib/traceData';
import { isOpen, type RRow, type RSection } from '../lib/resolve';
import { saveMaster, type Fact } from '../lib/gdst';
import type { KEvent } from '../lib/kevents';
import type { StdChoice } from '../lib/standards';
import { fmtDate } from '../lib/normalize';
import { DropZone, Ext, Modal, Sev, type PickedFile } from '../components/ui';
import { AddEvent, Cell, EditValue, EventDetail, SHORT, STD_NAME, type Act, type Target } from './Kdes';
import { StagePanel } from './CaseView';

type Tab = 'priority' | 'confirm' | 'all';
interface P { c: CaseMeta; d: TraceData; secs: RSection[]; update: (fn: (c: CaseMeta) => CaseMeta) => void; showToast: (s: string) => void; onAddFiles: (f: PickedFile[]) => void }

export function Resolve({ c, d, secs, update, showToast, onAddFiles }: P) {
  const [view, setView] = useState<'data' | 'one'>('data');
  const [tab, setTab] = useState<Tab>('priority');
  const [q, setQ] = useState(''); const [who, setWho] = useState('');
  const [edit, setEdit] = useState<Target | null>(null);
  const [add, setAdd] = useState<{ cte: string; stage?: Stage } | null>(null);
  const [info, setInfo] = useState<Finding | null>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [idx, setIdx] = useState(0);
  const g = d.g, t = d.t, std = d.std;
  const by = c.completedBy;
  const now = () => new Date().toISOString();
  const docName = (id?: string) => (id ? d.m.docs.get(id)?.extraction?.title ?? d.m.docs.get(id)?.name ?? id : '');
  const openDoc = (id: string) => { location.hash = `#trace/${c.id}/documents/${encodeURIComponent(id)}`; };

  /* ---- actions (all write to the case; nothing else changes) ---- */
  const setDec = (key: string, value: string, unit?: string) => update(x => ({ ...x, kdeDecisions: { ...(x.kdeDecisions ?? {}), [key]: { value, unit, by, at: now() } } }));
  const delDec = (key: string) => update(x => { const o = { ...(x.kdeDecisions ?? {}) }; delete o[key]; return { ...x, kdeDecisions: o }; });
  const decideFact = (f: Fact, value: string, unit?: string) => { setDec(`m|${f.scope}|${f.key}`, value, unit); saveMaster(f.scope, f.key, value); };
  const setFState = (key: string, st: FindingState | null) => update(x => { const o = { ...(x.findingStates ?? {}) }; if (st) o[key] = { ...st, by: st.by ?? by }; else delete o[key]; return { ...x, findingStates: o }; });
  const ask = (r: RRow) => { update(x => ({ ...x, asks: { ...(x.asks ?? {}), [r.id]: { who: r.who, label: r.label, question: r.question, sev: r.sev, at: now() } } })); showToast(`Added to ${shortCo(r.who)}'s request`); };
  const accept = (r: RRow) => {
    if (r.kind === 'issue') setFState(r.f!.key!, { status: 'accepted', at: now() });
    else update(x => ({ ...x, acceptedMissing: { ...(x.acceptedMissing ?? {}), [r.id]: { by, at: now() } } }));
  };
  const undo = (r: RRow) => update(x => {
    const asks = { ...(x.asks ?? {}) }; delete asks[r.id];
    const am = { ...(x.acceptedMissing ?? {}) }; delete am[r.id];
    const fs = { ...(x.findingStates ?? {}) }; if (r.kind === 'issue' && r.f?.key) delete fs[r.f.key];
    const dec = { ...(x.kdeDecisions ?? {}) }; if (r.user && r.decKey) delete dec[r.decKey];
    return { ...x, asks, acceptedMissing: am, findingStates: fs, kdeDecisions: dec };
  });
  const save = (r: RRow, value: string) => {
    const v = value.trim(); if (!v) return;
    if (r.fact) decideFact(r.fact, v, r.v?.unit); else if (r.decKey) setDec(r.decKey, v, r.v?.unit);
    showToast('Saved. The trace and checks are updated.');
  };
  const addInfo = (f: Finding, text: string, files: PickedFile[]) => {
    const out = [...files];
    if (text) {
      const body = `Information added by ${by || 'the user'} on ${new Date().toLocaleString('en-GB')} for the trace of lot ${c.lot}.\n\nPoint: ${f.title}\n${f.ask?.question ? 'Question: ' + f.ask.question + '\n' : ''}\nAnswer:\n${text}\n`;
      out.unshift({ file: new File([body], `Added info - ${f.title.replace(/[^\w\s-]+/g, '').slice(0, 60).trim()}.txt`, { type: 'text/plain' }), path: 'Added by you' });
    }
    if (out.length) onAddFiles(out);
    setFState(f.key!, { status: 'answered', note: text || undefined, docIds: out.map(x => x.file.name), at: now() });
    showToast(out.length ? 'Added. Reading it now, the checks will update.' : 'Saved');
  };
  const act: Act = { openDoc, docName, edit: setEdit, decideEv: (ev, line, key, value, unit) => setDec(`${ev.id}|${line}|${key}`, value, unit), undoEv: (ev, line, key) => delDec(`${ev.id}|${line}|${key}`) };
  const factEdit = (f: Fact, title: string) => setEdit({ title, sub: f.events.length > 1 ? `Applies to ${f.events.length} events` : undefined, v: f.v, save: (v, u) => decideFact(f, v, u) });

  /* ---- filters ---- */
  const allRows = secs.flatMap(s => s.rows);
  const inTab = (r: RRow, tb: Tab) => tb === 'all' ? true : tb === 'confirm' ? r.v?.status === 'doubt' || /^To confirm/.test(r.detail ?? '') : r.priority && r.status !== 'found';
  const match = (r: RRow) => (!who || r.who === who) && (!q || `${r.label} ${r.sub ?? ''} ${r.value ?? ''} ${r.detail ?? ''} ${r.who}`.toLowerCase().includes(q.toLowerCase()));
  const count = (tb: Tab) => allRows.filter(r => inTab(r, tb) && (tb === 'all' || isOpen(r))).length;
  const issues = allRows.filter(r => r.kind === 'issue' && r.sev !== 'ok');
  const handled = issues.filter(r => !isOpen(r)).length;
  const whos = [...new Set(allRows.filter(r => r.status !== 'found').map(r => r.who))].sort();
  const shownSecs = secs.map(s => ({ ...s, rows: s.rows.filter(r => inTab(r, tab) && match(r)) }));
  const seq = shownSecs.flatMap(s => s.rows.filter(isOpen).map(r => ({ s, r })));
  const nAsk = Object.keys(c.asks ?? {}).length;

  const row = (r: RRow) => <Row key={r.id} r={r} c={c} docName={docName} openDoc={openDoc} onAsk={() => ask(r)} onAccept={() => accept(r)} onUndo={() => undo(r)} onSave={v => save(r, v)}
    onConfirm={value => r.fact ? decideFact(r.fact, value, r.v?.unit) : r.decKey && setDec(r.decKey, value, r.v?.unit)}
    onInfo={r.f ? () => setInfo(r.f!) : undefined} fold={folds[r.id]} onFold={r.ev || r.members ? () => setFolds(f => ({ ...f, [r.id]: !f[r.id] })) : undefined} foldLabel={r.members ? 'each' : 'table'}
    detail={folds[r.id] ? (r.members ? <div style={{ margin: '0 -20px', borderTop: '1px dashed var(--line)', background: '#FBFCFD' }}>{r.members.map(row)}</div> : r.ev ? <EventDetail ev={r.ev} act={act} onRemove={r.ev.added ? () => removeEvent(r.ev!) : undefined} /> : null) : null} />;
  const removeEvent = (ev: KEvent) => update(x => ({ ...x, userEvents: (x.userEvents ?? []).filter(u => !ev.recIds.includes('user:' + u.id)) }));

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="seg"><button className={view === 'data' ? 'on' : ''} onClick={() => setView('data')}>Data view</button><button className={view === 'one' ? 'on' : ''} onClick={() => { setView('one'); setIdx(0); }}>One by one</button></div>
        <div className="row">
          <select className="in" style={{ width: 'auto', color: 'var(--blue-d)', fontWeight: 700 }} value="" onChange={e => e.target.value && setAdd({ cte: e.target.value })}><option value="">+ Add event</option>{std.ctes.map(k => <option key={k} value={k}>{k}</option>)}</select>
          <input className="in" style={{ width: 240 }} placeholder="Search fields, records, lot codes" value={q} onChange={e => setQ(e.target.value)} />
          <select className="in" style={{ width: 'auto' }} value={who} onChange={e => setWho(e.target.value)}><option value="">Action needed from: all</option>{whos.map(w => <option key={w} value={w}>{w}</option>)}</select>
          <span className="small muted">{handled} of {issues.length} issues handled</span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="pad" style={{ paddingBottom: 0 }}>
          <div className="spread">
            <div className="row"><span style={{ fontSize: 20, fontWeight: 700 }}>{g?.pct ?? 0}%</span><span className="sub">of required key data elements found</span><span className="bar" style={{ width: 160 }}><i style={{ width: (g?.pct ?? 0) + '%' }} /></span>
              {g && g.doubts > 0 && <span className="tag amber">{g.doubts} to confirm</span>}</div>
            <label className="row"><span className="lbl">Standard</span><select className="in" style={{ width: 'auto' }} value={c.standard ?? 'auto'} onChange={e => update(x => ({ ...x, standard: e.target.value as StdChoice }))}>
              {(['auto', 'gdst_wild', 'gdst_farm', 'fsma'] as StdChoice[]).map(s => <option key={s} value={s}>{s === 'auto' ? `${std.name} (detected)` : STD_NAME[s]}</option>)}</select></label>
          </div>
          <div className="rtabs" style={{ marginTop: 10 }}>{([['priority', 'Priority'], ['confirm', 'To confirm'], ['all', 'All']] as [Tab, string][]).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setIdx(0); }}>{l} <span className="muted">{count(k)}</span></button>)}</div>
        </div>
        <div className="small muted" style={{ padding: '10px 20px 14px' }}>{tab === 'priority' ? 'Critical and major issues, and required fields that are missing. Type into any field to fill or correct it.' : tab === 'confirm' ? 'Values the documents disagree on, or that do not make sense where they were found. Confirm the right one.' : 'Every issue and key data element, including what was found.'}</div>
      </div>

      {view === 'one' ? (
        <div className="card" style={{ marginTop: 16 }}>
          {seq.length ? (() => { const i = Math.min(idx, seq.length - 1); const { s, r } = seq[i]; return <>
            <div className="sech"><b>{s.title}</b><span className="small muted">{i + 1} of {seq.length} open</span></div>
            {row(r)}
            <div className="pager"><button className="btn ghost sm" disabled={!i} onClick={() => setIdx(i - 1)}>← Previous</button><button className="btn sm" disabled={i >= seq.length - 1} onClick={() => setIdx(i + 1)}>Next →</button></div>
          </>; })() : <div className="pad sub">Nothing open here. {tab !== 'all' && <button className="link" onClick={() => setTab('all')}>See all</button>}</div>}
        </div>
      ) : <>
        {shownSecs.filter(s => s.rows.length || (s.key === 'st:source' && g?.vessels.length && tab === 'all')).map(s => {
          const open = secs.find(x => x.key === s.key)!.rows.filter(isOpen).length;
          return (
            <div key={s.key} className="card rsec">
              <div className="sech">
                <div className="row"><b style={{ fontSize: 15 }}>{s.title}</b>{s.level && <span className={'tag ' + (s.level === 'Lot level' ? 'green' : s.level === 'Container' ? 'amber' : 'blue')}>{s.level}</span>}{s.meta && <span className="secmeta">{s.meta}</span>}</div>
                <div className="row"><span className="small muted">{open} open</span>{s.stage && t && <button className="btn ghost sm" onClick={() => setFolds(f => ({ ...f, [s.key]: !f[s.key] }))}>Records and documents {folds[s.key] ? '▴' : '▾'}</button>}</div>
              </div>
              {s.rows.map(row)}
              {s.key === 'st:source' && g && g.vessels.length > 0 && std.id !== 'fsma' && <VesselsLine g={g} c={c} folded={!!folds.vessels} onFold={() => setFolds(f => ({ ...f, vessels: !f.vessels }))} edit={factEdit} onAsk={() => ask({ id: 'v:all', kind: 'fact', section: s.key, label: 'Vessel data', status: 'missing', required: true, docs: [], who: g.processor ?? 'Supplier', priority: true, sev: 'major',
                question: `Please send the registration, flag and fishing authorisation of each vessel that supplied lot ${c.lot}: ${g.vessels.map(v => v.name).slice(0, 14).join(', ')}.` })} asked={!!c.asks?.['v:all']} />}
              {s.stage && t && folds[s.key] && <div style={{ padding: '0 20px 16px' }}><StagePanel st={s.stage} c={c} m={d.m} t={t} openDoc={openDoc} goKdes={(st, add) => add ? setAdd({ cte: std.cteOfStage(st) ?? std.ctes[0], stage: st }) : undefined} onClose={() => setFolds(f => ({ ...f, [s.key]: false }))} /></div>}
            </div>
          );
        })}
        {g && g.companies.length > 0 && g.companyKeys.length > 0 && tab !== 'confirm' && <Companies g={g} c={c} folded={!!folds.co} onFold={() => setFolds(f => ({ ...f, co: !f.co }))} edit={factEdit}
          onAsk={(name, labels) => ask({ id: 'c:' + name, kind: 'fact', section: 'companies', label: 'Company details', status: 'missing', required: true, docs: [], who: name, priority: true, sev: 'major', question: `Please send your ${labels.join(' and ').toLowerCase()} (certificate number and expiry).` })} />}
        {!shownSecs.some(s => s.rows.length) && <div className="card pad sub" style={{ marginTop: 16 }}>{q || who ? 'Nothing matches the search.' : tab === 'priority' ? 'No critical or major issue and no missing required field. ' : 'Nothing here. '}{tab !== 'all' && <button className="link" onClick={() => setTab('all')}>See all</button>}</div>}
      </>}

      <div className="spread" style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--line)' }}>
        <span className="sub">{nAsk ? `${nAsk} item${nAsk > 1 ? 's' : ''} on ${new Set(Object.values(c.asks ?? {}).map(a => a.who)).size} supplier request${new Set(Object.values(c.asks ?? {}).map(a => a.who)).size > 1 ? 's' : ''}.` : 'No requests yet. Choose "Ask" on a field to add it to that supplier\'s request.'}</span>
        <a className="btn dark" href={`#trace/${c.id}/requests`}>Review requests →</a>
      </div>

      {edit && <EditValue t={edit} onClose={() => setEdit(null)} onSave={(v, u) => { edit.save(v, u); setEdit(null); showToast('Saved'); }} />}
      {add && <AddEvent cte={add.cte} stage={add.stage} c={c} std={std} onClose={() => setAdd(null)} onSave={(stage, entry) => {
        update(x => ({ ...x, userEvents: [...(x.userEvents ?? []), { id: crypto.randomUUID(), stage, cte: add.cte, values: entry, by, at: now() }] }));
        setAdd(null); showToast('Event added. The trace and checks are updated.');
      }} />}
      {info && <InfoModal f={info} onClose={() => setInfo(null)} onSave={(text, files) => { addInfo(info, text, files); setInfo(null); }} />}
    </div>
  );
}

/* ---- one field or issue ---- */
function Row({ r, c, docName, openDoc, onAsk, onAccept, onUndo, onSave, onConfirm, onInfo, fold, onFold, foldLabel, detail }: {
  r: RRow; c: CaseMeta; docName: (id?: string) => string; openDoc: (id: string) => void; onAsk: () => void; onAccept: () => void; onUndo: () => void; onSave: (v: string) => void; onConfirm: (v: string) => void;
  onInfo?: () => void; fold?: boolean; onFold?: () => void; foldLabel?: string; detail: React.ReactNode;
}) {
  const [val, setVal] = useState(r.value ?? '');
  const editable = (r.kind === 'kde' || r.kind === 'fact') && !!(r.decKey || r.fact);
  const cls = r.status === 'missing' ? 'm' : r.status === 'confirm' ? 'q' : r.status === 'open' ? 'x' : r.status === 'found' ? 'ok' : 'done';
  const internal = r.who === 'Internal review';
  const commit = () => { if (val.trim() && val.trim() !== (r.value ?? '')) onSave(val); };
  const st = r.status === 'asked' ? <span className="stt st-asked">Asked {shortCo(r.who)}</span> : r.status === 'accepted' ? <span className="stt st-acc">Accepted as {r.kind === 'issue' ? 'is' : 'missing'}</span> : r.status === 'answered' ? <span className="stt st-ok">{r.fromSupplier ? 'Answered by supplier' : 'Answered'}</span> : null;
  return (
    <div className={'fr ' + cls}>
      <div className="k">{r.kind === 'issue' ? <span className="ilbl">{r.label}</span> : <span className="lbl">{r.label}</span>}{r.sub && <span className="small muted" style={{ display: 'block' }}>{r.sub}</span>}{r.sev && r.status !== 'found' && <Sev s={r.sev} />}</div>
      <div>
        {r.kind === 'issue' ? <div className="issue">{r.detail}</div>
          : editable ? <input className="fi" value={val} placeholder={r.status === 'missing' ? 'Missing, type to add' : ''} onChange={e => setVal(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { (e.target as HTMLInputElement).blur(); } if (e.key === 'Escape') setVal(r.value ?? ''); }} aria-label={r.label} />
          : <div className="val">{r.value || <span className="muted">–</span>}</div>}
        <div className="src">
          {r.docs.slice(0, 2).map(id => <button key={id} className="dchip" onClick={() => openDoc(id)} title={docName(id)}><Ext name={c.docs.find(x => x.id === id)?.name ?? ''} />{docName(id).slice(0, 44)}</button>)}
          {r.kind !== 'issue' && r.detail && <span>{r.detail}</span>}
          {r.v?.status === 'doubt' && r.v.alts.length > 0 && <span>also stated: {r.v.alts.slice(0, 3).map((a, i) => <button key={i} className="link small" style={{ marginRight: 6 }} onClick={() => onConfirm(a.value)}>{a.value}</button>)}</span>}
          {r.user && <span className="tag blue">entered by you</span>}
          {r.fromSupplier && <span className="tag green" title={r.fromSupplier}>from supplier: {r.fromSupplier.slice(0, 60)}</span>}
          {r.status === 'answered' && !r.fromSupplier && r.f && c.findingStates?.[r.f.key!]?.note && <span>“{c.findingStates[r.f.key!].note!.slice(0, 120)}”</span>}
        </div>
        {fold && foldLabel !== 'each' && detail}
      </div>
      <div className="ac">
        {st}
        {(r.status === 'asked' || r.status === 'accepted' || r.status === 'answered' || r.user) && <button className="btn ghost sm" onClick={onUndo}>Undo</button>}
        {r.status === 'confirm' && editable && <button className="btn sm" onClick={() => onConfirm(r.value ?? '')}>Confirm</button>}
        {isOpen(r) && !internal && <button className="btn ghost sm" onClick={onAsk}>Ask {shortCo(r.who)}</button>}
        {isOpen(r) && r.kind === 'issue' && onInfo && <button className="btn ghost sm" onClick={onInfo} title="Type the answer or attach the document yourself">Add info</button>}
        {isOpen(r) && r.status !== 'confirm' && <button className="btn ghost sm" onClick={onAccept} title={r.kind === 'issue' ? 'Keep it as it is; it is listed in the report' : 'Keep it missing; it is listed in the report'}>Accept</button>}
        {onFold && <button className="btn ghost sm" onClick={onFold}>{foldLabel === 'each' ? (fold ? 'Hide each ▴' : 'Show each ▾') : fold ? 'Close table ▴' : 'Open table ▾'}</button>}
        {r.kind === 'issue' && r.status === 'found' && <span className="stt st-ok">Passed</span>}
      </div>
      {fold && foldLabel === 'each' && <div style={{ gridColumn: '1 / -1' }}>{detail}</div>}
    </div>
  );
}

function VesselsLine({ g, c, folded, onFold, edit, onAsk, asked }: { g: NonNullable<TraceData['g']>; c: CaseMeta; folded: boolean; onFold: () => void; edit: (f: Fact, title: string) => void; onAsk: () => void; asked: boolean }) {
  const reg = g.vessels.filter(v => { const f = v.facts['x:vesselReg'] ?? v.facts['x:vesselId']; return f && (f.v.status === 'ok' || f.v.status === 'user'); }).length;
  const doubt = g.vessels.reduce((a, v) => a + Object.values(v.facts).filter(f => f.v.status === 'doubt').length, 0);
  return <div className="fr" style={{ gridTemplateColumns: '1fr auto' }}>
    <div><b>Vessels and landings</b> <span className="small muted">· {g.vessels.length} vessel{g.vessels.length > 1 ? 's' : ''} · registration {reg} of {g.vessels.length}{doubt ? ` · ${doubt} to confirm` : ''}</span>
      {folded && <div className="tablewrap" style={{ marginTop: 10 }}><table className="t mini">
        <thead><tr><th>Vessel</th>{g.vesselKeys.map(k => <th key={k.key}>{SHORT[k.key] ?? k.label}</th>)}</tr></thead>
        <tbody>{g.vessels.map(r => <tr key={r.id}><td><b>{r.name}</b></td>{g.vesselKeys.map(k => { const f = r.facts[k.key]; return <td key={k.key}>{f ? <Cell v={f.v} onClick={() => edit(f, `${f.label} · ${r.name}`)} /> : null}</td>; })}</tr>)}</tbody>
      </table><div className="small muted" style={{ marginTop: 6 }}>Click a cell to add or confirm. What you enter is kept for these vessels in later traces.</div></div>}
    </div>
    <div className="ac">{asked ? <span className="stt st-asked">Asked {shortCo(g.processor)}</span> : <button className="btn ghost sm" onClick={onAsk}>Ask {shortCo(g.processor)}</button>}<button className="btn ghost sm" onClick={onFold}>{folded ? 'Close table ▴' : 'Open table ▾'}</button></div>
  </div>;
}

function Companies({ g, c, folded, onFold, edit, onAsk }: { g: NonNullable<TraceData['g']>; c: CaseMeta; folded: boolean; onFold: () => void; edit: (f: Fact, title: string) => void; onAsk: (name: string, labels: string[]) => void }) {
  const gaps = (r: typeof g.companies[0]) => Object.values(r.facts).filter(f => f.v.required && (f.v.status === 'missing' || f.v.status === 'doubt'));
  const open = g.companies.filter(r => gaps(r).length && !c.asks?.['c:' + r.name]).length;
  return (
    <div className="card rsec">
      <div className="sech"><div className="row"><b style={{ fontSize: 15 }}>Companies in this chain</b><span className="secmeta">{g.companies.length} companies · certificates and policies</span></div>
        <div className="row"><span className="small muted">{open} open</span><button className="btn ghost sm" onClick={onFold}>{folded ? 'Show ▾' : 'Hide ▴'}</button></div></div>
      {!folded && <><div className="tablewrap"><table className="t">
        <thead><tr><th>Company</th><th>Role</th>{g.companyKeys.map(k => <th key={k.key}>{k.label}</th>)}<th /></tr></thead>
        <tbody>{g.companies.map(r => <tr key={r.id}><td><b>{r.name}</b></td><td className="small">{r.roles.join(', ')}</td>
          {g.companyKeys.map(k => { const f = r.facts[k.key]; return <td key={k.key}>{f ? <Cell v={f.v} onClick={() => edit(f, `${f.label} · ${r.name}`)} /> : <span className="muted small">not needed</span>}</td>; })}
          <td style={{ textAlign: 'right' }}>{gaps(r).length > 0 && (c.asks?.['c:' + r.name] ? <span className="stt st-asked">Asked</span> : <button className="btn ghost sm" onClick={() => onAsk(r.name, [...new Set(gaps(r).map(f => f.label))])}>Ask {shortCo(r.name)}</button>)}</td></tr>)}</tbody>
      </table></div>
      <div className="small muted" style={{ padding: '10px 20px 14px' }}>Amber: found, confirm it belongs to this company. Company details are kept for later traces.</div></>}
    </div>
  );
}

function InfoModal({ f, onClose, onSave }: { f: Finding; onClose: () => void; onSave: (text: string, files: PickedFile[]) => void }) {
  const [text, setText] = useState(''); const [files, setFiles] = useState<PickedFile[]>([]);
  return <Modal title="Add the information yourself" onClose={onClose} footer={<><button className="btn ghost sm" onClick={onClose}>Cancel</button><button className="btn sm" disabled={!text.trim() && !files.length} onClick={() => onSave(text.trim(), files)}>Add to the trace</button></>}>
    <div className="small" style={{ marginBottom: 8 }}><b>{f.title}</b><div className="muted">{f.detail.slice(0, 300)}</div></div>
    <div className="field"><label>Answer (it is saved as a note and read like a document)</label><textarea rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="e.g. Confirmed by phone with the warehouse on 30 Nov: all 389 cases were booked under lot MJC3CM 0102U" /></div>
    <DropZone compact onFiles={f => setFiles(x => [...x, ...f])} />
    {files.length > 0 && <div className="chips" style={{ marginTop: 8 }}>{files.map((x, i) => <span key={i} className="tag">{x.file.name}</span>)}</div>}
    <div className="small muted" style={{ marginTop: 8 }}>{fmtDate(new Date().toISOString().slice(0, 10))}</div>
  </Modal>;
}
