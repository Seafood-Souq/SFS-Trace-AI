// KDEs the GDST way: master data recorded once (product and fishery, vessels, companies), the events as short lines
// with only their own KDEs, and one list of what to ask each company. Underneath: the event model with its rules,
// the AI check and people's decisions (kevents.ts), grouped by gdst.ts.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, KdeEntry, Stage } from '../lib/types';
import { STAGE_LABEL } from '../lib/types';
import type { Model, Trace } from '../lib/engine';
import { USER_DOC } from '../lib/engine';
import type { Std, StdChoice } from '../lib/standards';
import { aiSig, eventsCsv, isMaster, type KEvent, type KVal } from '../lib/kevents';
import { buildGdst, loadMaster, saveMaster, type Fact, type GdstView } from '../lib/gdst';
import { checkKdes } from '../lib/pipeline';
import { download } from '../lib/report';
import { alnum, fmtDate } from '../lib/normalize';
import { Modal, copyText } from '../components/ui';

export type Target = { title: string; sub?: string; v: KVal; save: (value: string, unit?: string) => void };
export type Act = { openDoc: (id: string) => void; docName: (id?: string) => string; edit: (t: Target) => void; decideEv: (ev: KEvent, line: string, key: string, value: string, unit?: string) => void; undoEv: (ev: KEvent, line: string, key: string) => void };

export function KdesTab({ m, t, c, std, update, openDoc, showToast, initial }: { m: Model; t: Trace; c: CaseMeta; std: Std; update: (fn: (c: CaseMeta) => CaseMeta) => void; openDoc: (id: string) => void; showToast: (s: string) => void; initial?: { stage: Stage; add: boolean } }) {
  const [master, setMaster] = useState(loadMaster);
  const g = useMemo(() => buildGdst(c, m, t, std, c.kdeAi, master), [m, t, std, c.kdeAi, c.kdeDecisions, master]);
  const initCte = initial ? std.cteOfStage(initial.stage) : undefined;
  const [open, setOpen] = useState<string | null>(initCte ? g.lines.find(l => l.ev.cte === initCte)?.ev.id ?? null : null);
  const [edit, setEdit] = useState<Target | null>(null);
  const [add, setAdd] = useState<{ cte: string; stage?: Stage } | null>(initCte && initial?.add ? { cte: initCte, stage: initial.stage } : null);
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  const docName = (d?: string) => (d ? m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d : '');
  const stale = c.kdeAi?.at && !c.kdeAi.error && c.kdeAi.sig && c.kdeAi.sig !== aiSig(g.events);
  const by = c.completedBy;
  const setDec = (key: string, value: string, unit?: string) => update(x => ({ ...x, kdeDecisions: { ...(x.kdeDecisions ?? {}), [key]: { value, unit, by, at: new Date().toISOString() } } }));
  const delDec = (key: string) => update(x => { const d = { ...(x.kdeDecisions ?? {}) }; delete d[key]; return { ...x, kdeDecisions: d }; });
  const decideFact = (f: Fact, value: string, unit?: string) => { setDec(`m|${f.scope}|${f.key}`, value, unit); saveMaster(f.scope, f.key, value); setMaster(loadMaster()); };
  const act: Act = { openDoc, docName, edit: setEdit, decideEv: (ev, line, key, value, unit) => setDec(`${ev.id}|${line}|${key}`, value, unit), undoEv: (ev, line, key) => delDec(`${ev.id}|${line}|${key}`) };
  const factAct = (f: Fact, title: string) => ({
    confirm: (value: string, unit?: string) => decideFact(f, value, unit),
    edit: () => setEdit({ title, sub: f.events.length > 1 ? `Applies to ${f.events.length} events` : undefined, v: f.v, save: (v, u) => decideFact(f, v, u) }),
    undo: () => delDec(`m|${f.scope}|${f.key}`),
  });
  const runCheck = async () => {
    setChecking(true);
    try { const k = await checkKdes(c); update(x => ({ ...x, kdeAi: k })); showToast('KDEs checked'); }
    catch (e: any) { showToast('AI check failed: ' + String(e?.message ?? e).slice(0, 120)); }
    finally { setChecking(false); }
  };
  const lost = g.lines.find(l => l.lotLost);
  const nAsk = [...g.asks.values()].reduce((a, x) => a + x.length, 0);

  return (
    <div className="stack">
      <div className="card pad">
        <div className="spread" style={{ alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div className="row" style={{ gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}><span className="bignum">{g.pct}%</span><span style={{ fontWeight: 700 }}>{std.name} ready</span>
              {g.doubts > 0 && <span className="tag amber">{g.doubts} to confirm</span>}{lost && <span className="tag red">Lot code lost at {lost.ev.party ?? 'the warehouse'}</span>}</div>
            <div className="small muted" style={{ marginTop: 2 }}>{std.auto ? `Standard picked from the documents: ${std.why}.` : 'Standard chosen by you.'} {checking ? 'AI is checking…' : c.kdeAi?.error ? `AI check failed: ${c.kdeAi.error.slice(0, 80)}` : c.kdeAi?.at ? `Checked by AI ${new Date(c.kdeAi.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${stale ? ' (documents changed since)' : ''}.` : 'Not checked by AI yet.'}</div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button className="btn sm" onClick={() => setAsking(true)} disabled={!nAsk}>Request missing data{nAsk ? ` (${nAsk})` : ''}</button>
            <button className="btn ghost sm" disabled={checking} onClick={runCheck}>{c.kdeAi?.at ? 'Check again with AI' : 'Check with AI'}</button>
            <Menu items={[
              ...(['auto', 'gdst_wild', 'gdst_farm', 'fsma'] as StdChoice[]).map(s => ({ label: ((c.standard ?? 'auto') === s ? '✓ ' : '') + STD_NAME[s], on: () => update(x => ({ ...x, standard: s })) })),
              { label: 'Download all KDEs (.csv)', on: () => download(`${alnum(c.name)}_KDEs_${std.short.replace(/\W/g, '')}_${alnum(c.lot)}.csv`, '﻿' + eventsCsv(g.events, std, docName), 'text/csv') },
            ]} />
          </div>
        </div>
        <div className="secgrid">{g.sections.map(s => { const p = s.need ? Math.round(s.have / s.need * 100) : 100; return (
          <div key={s.label} className="sec"><div className="small muted">{s.label}</div><div><b>{s.have}</b> <span className="muted">of {s.need}</span></div>
            <div className="bar"><i style={{ width: p + '%', background: p > 80 ? 'var(--green)' : p > 40 ? 'var(--amber)' : 'var(--red)' }} /></div></div>); })}</div>
      </div>

      {(g.product.length > 0 || g.vessels.length > 0) && <div className="grid2" style={{ gridTemplateColumns: g.vessels.length && g.vessels.length <= 4 ? 'minmax(320px, 1fr) minmax(0, 1.25fr)' : 'minmax(0, 1fr)' }}>
        <div className="card pad">
          <h3>Product{g.fishery.length ? ' and fishery' : ''}</h3>
          {[...g.product, ...g.fishery].filter(f => f.v.status !== 'na').map(f => <FactRow key={f.scope + f.key} f={f} docName={docName} openDoc={openDoc} {...factAct(f, f.label)} />)}
        </div>
        {g.vessels.length > 0 && <div className="card pad">
          <h3>Vessels <span className="muted small" style={{ fontWeight: 600 }}>· recorded once, reused in later traces</span></h3>
          <div className="tablewrap"><table className="t mini">
            <thead><tr><th>Vessel</th>{g.vesselKeys.map(k => <th key={k.key}>{SHORT[k.key] ?? k.label}</th>)}</tr></thead>
            <tbody>{g.vessels.map(r => <tr key={r.id}><td><b>{r.name}</b></td>{g.vesselKeys.map(k => { const f = r.facts[k.key]; return <td key={k.key}>{f ? <Cell v={f.v} onClick={() => factAct(f, `${f.label} · ${r.name}`).edit()} /> : null}</td>; })}</tr>)}</tbody>
          </table></div>
          <div className="small muted" style={{ marginTop: 6 }}>Click a cell to add or confirm. What you enter is kept for these vessels in future traces.</div>
        </div>}
      </div>}

      {g.companies.length > 0 && g.companyKeys.length > 0 && <div className="card pad">
        <h3>Companies</h3>
        <div className="tablewrap"><table className="t mini">
          <thead><tr><th>Company</th><th>Role in this trace</th>{g.companyKeys.map(k => <th key={k.key}>{k.label}</th>)}</tr></thead>
          <tbody>{g.companies.map(r => <tr key={r.id}><td><b>{r.name}</b></td><td className="small muted">{r.roles.join(', ')}</td>
            {g.companyKeys.map(k => { const f = r.facts[k.key]; return <td key={k.key}>{f ? <Cell v={f.v} onClick={() => factAct(f, `${f.label} · ${r.name}`).edit()} /> : <span className="muted small">not needed</span>}</td>; })}</tr>)}</tbody>
        </table></div>
      </div>}

      <div className="card pad">
        <div className="spread"><h3 style={{ margin: 0 }}>Events</h3>
          <select className="addsel" value="" onChange={e => e.target.value && setAdd({ cte: e.target.value })}><option value="">+ Add an event</option>{std.ctes.map(k => <option key={k} value={k}>{k}</option>)}</select></div>
        <div className="small muted" style={{ margin: '4px 0 8px' }}>Only the KDEs that belong to each event; {std.id === 'fsma' ? 'product data is' : 'product, vessel and company data is'} above. Click an event for its details.</div>
        {g.lines.map(l => {
          const isOpen = open === l.ev.id;
          return (
            <div key={l.ev.id} className={'evline' + (isOpen ? ' open' : '')}>
              <div className="evrow" onClick={() => setOpen(isOpen ? null : l.ev.id)}>
                <span className="cte">{l.ev.cte}</span>
                <span className="grow">{l.ev.title}{l.ev.added && <span className="tag blue" style={{ marginLeft: 6 }}>Added by you</span>}</span>
                {l.lotLost && <span className="tag red">lot not recorded</span>}
                {l.doubts > 0 && <span className="tag amber">{l.doubts} to confirm</span>}
                {l.missing.slice(0, 3).map(x => <span key={x} className="mchip sm">{x}</span>)}{l.missing.length > 3 && <span className="muted small">+{l.missing.length - 3}</span>}
                {!l.lotLost && !l.doubts && !l.missing.length && <span className="okmark">✓</span>}
                <span className="chev">{isOpen ? '▾' : '▸'}</span>
              </div>
              {isOpen && <EventDetail ev={l.ev} act={act} onRemove={l.ev.added ? () => update(x => ({ ...x, userEvents: (x.userEvents ?? []).filter(u => !l.ev.recIds.includes('user:' + u.id)) })) : undefined} />}
            </div>
          );
        })}
        {!g.lines.length && <div className="sub">No events linked to the lot yet.</div>}
      </div>

      {edit && <EditValue t={edit} onClose={() => setEdit(null)} onSave={(v, u) => { edit.save(v, u); setEdit(null); showToast('Saved'); }} />}
      {add && <AddEvent cte={add.cte} stage={add.stage} c={c} std={std} onClose={() => setAdd(null)} onSave={(stage, entry) => {
        update(x => ({ ...x, userEvents: [...(x.userEvents ?? []), { id: crypto.randomUUID(), stage, cte: add.cte, values: entry, by, at: new Date().toISOString() }] }));
        setAdd(null); showToast('Event added. The trace and checks are updated.');
      }} />}
      {asking && <SupplierRequests g={g} c={c} t={t} onClose={() => setAsking(false)} showToast={showToast} />}
    </div>
  );
}

export const STD_NAME: Record<StdChoice, string> = { auto: 'Standard: automatic', gdst_wild: 'GDST 1.2, wild-caught seafood', gdst_farm: 'GDST 1.2, farmed seafood', fsma: 'FSMA 204, general food' };
export const SHORT: Record<string, string> = { 'x:vesselReg': 'Registration', 'x:vesselId': 'IMO / UVI', 'x:vesselFlag': 'Flag', 'x:fishingAuth': 'Authorization', 'x:vms': 'Tracking (VMS)', 'x:coords': 'Catch coordinates', 'x:vesselLink': 'Registry link' };

export function Menu({ items }: { items: { label: string; on: () => void }[] }) {
  const [o, setO] = useState(false);
  return <div style={{ position: 'relative' }}>
    <button className="btn ghost sm" onClick={() => setO(!o)} aria-label="More options">⋯</button>
    {o && <div className="menu" onMouseLeave={() => setO(false)}>{items.map(i => <button key={i.label} onClick={() => { i.on(); setO(false); }}>{i.label}</button>)}</div>}
  </div>;
}

const ICON: Record<string, string> = { ok: '✓', user: '✓', doubt: '?', missing: '–', na: '' };
export function fmtVal(v: KVal) { if (!v.value) return ''; const s = v.key === 'date' ? fmtDate(v.value) : v.value; return v.unit ? `${s} ${v.unit}` : s; }

export function FactRow({ f, docName, openDoc, confirm, edit, undo }: { f: Fact; docName: (id?: string) => string; openDoc: (id: string) => void; confirm: (v: string, u?: string) => void; edit: () => void; undo: () => void }) {
  const v = f.v;
  return (
    <div className={'frow ' + v.status}>
      <div className="flabel">{f.label}{v.required ? '' : <span className="muted"> (if applicable)</span>}</div>
      <div className="fval">
        <span className={'kicon ' + v.status}>{ICON[v.status]}</span>
        {v.value ? <span className="kv">{fmtVal(v)}</span> : <span className="muted">Missing</span>}
        <span className="grow" />
        {v.status === 'doubt' && <button className="btn sm" onClick={() => confirm(v.value!, v.unit)}>Confirm</button>}
        <button className="link small" onClick={edit}>{v.value ? 'Change' : 'Add'}</button>
        {v.status === 'user' && <button className="link small" onClick={undo}>Undo</button>}
      </div>
      {v.status === 'doubt' && <div className="kwhy">{v.why ?? v.aiNote}{v.alts.length > 0 && <> · also stated: {v.alts.slice(0, 2).map((a, i) => <button key={i} className="link small" onClick={() => confirm(a.value, a.unit)}>{a.value}</button>)}</>}</div>}
      {v.status === 'missing' && v.aiNote && <div className="kwhy muted">{v.aiNote}</div>}
      {v.status === 'missing' && v.rejected.length > 0 && <div className="small muted">Not used: {v.rejected.slice(0, 2).map(r => `“${r.value.slice(0, 40)}” (${r.why})`).join('; ')}</div>}
      {v.src === 'profile' && v.status !== 'user' && <div className="small muted">From the supplier master data (an earlier trace)</div>}
      {v.docId && v.status === 'ok' && v.src !== 'profile' && <div className="small muted">From <button className="link small" onClick={() => openDoc(v.docId!)}>{docName(v.docId).slice(0, 50)}</button></div>}
    </div>
  );
}

export function Cell({ v, onClick }: { v: KVal; onClick: () => void }) {
  const tip = [v.why, v.aiNote, v.alts.length ? 'Also: ' + v.alts.map(a => a.value).join('; ') : '', v.rejected.length ? 'Not used: ' + v.rejected.map(r => `${r.value} (${r.why})`).join('; ') : '', v.src === 'profile' ? 'From the supplier master data' : ''].filter(Boolean).join('\n');
  return <button className={'lcell ' + v.status} onClick={onClick} title={tip}>{v.value ? fmtVal(v) : v.status === 'na' ? '' : '+ add'}{v.status === 'doubt' ? ' ?' : ''}{v.status === 'user' ? ' ✓' : ''}</button>;
}

/** One event opened: only its own KDEs (date, place, lot, quantity, references, event-specific authorizations). */
export function EventDetail({ ev, act, onRemove }: { ev: KEvent; act: Act; onRemove?: () => void }) {
  const own = Object.values(ev.vals).filter(v => !isMaster(v.key) && v.status !== 'na');
  const lineKeys = ev.lineKeys.filter(k => !isMaster(k) && ev.lines.some(l => l.vals[k] && l.vals[k].status !== 'na'))
    .filter(k => !(k === 'vessel' && ev.lines.every(l => l.vals.vessel?.value === l.label && l.vals.vessel.status !== 'doubt')));
  const [all, setAll] = useState(false);
  const lines = all ? ev.lines : ev.lines.slice(0, 8);
  const editEv = (line: string, lineLabel: string | undefined, v: KVal) => act.edit({ title: `${v.label}${lineLabel ? ' · ' + lineLabel : ''}`, sub: `${ev.cte} · ${ev.title}`, v, save: (x, u) => act.decideEv(ev, line, v.key, x, u) });
  return (
    <div className="evdetail">
      {ev.aiNote && <div className="note" style={{ marginBottom: 8 }}>{ev.aiNote}</div>}
      {own.length > 0 && <div className="kdegrid">{own.map(v => (
        <div key={v.key} className={'kitem ' + v.status}>
          <div className="klabel">{v.label}</div>
          <div className="kvalue"><span className={'kicon ' + v.status}>{ICON[v.status]}</span>{v.value ? <span className="kv">{fmtVal(v)}</span> : <span className="muted">Missing</span>}<span className="grow" />
            {v.status === 'doubt' && <button className="btn sm" onClick={() => act.decideEv(ev, '', v.key, v.value!, v.unit)}>Confirm</button>}
            <button className="link small" onClick={() => editEv('', undefined, v)}>{v.value ? 'Change' : 'Add'}</button>
            {v.status === 'user' && <button className="link small" onClick={() => act.undoEv(ev, '', v.key)}>Undo</button>}</div>
          {v.status === 'doubt' && <div className="kwhy">{v.why ?? v.aiNote}</div>}
          {v.status === 'missing' && v.aiNote && <div className="kwhy muted">{v.aiNote}</div>}
        </div>))}</div>}
      {lineKeys.length > 0 && <div className="tablewrap" style={{ marginTop: 10 }}><table className="t lines">
        <thead><tr><th>{/Fishing|Landing|Transshipment/.test(ev.cte) ? 'Vessel' : /dispatch|delivery/.test(ev.group) ? 'Order' : /Processing/.test(ev.cte) ? 'Batch' : 'Record'}</th>{lineKeys.map(k => { const v = ev.lines.find(l => l.vals[k])!.vals[k]; return <th key={k}>{v.label}</th>; })}</tr></thead>
        <tbody>{lines.map(l => <tr key={l.id}><td className="small"><b>{l.label}</b></td>{lineKeys.map(k => { const v = l.vals[k]; return <td key={k}>{v ? <Cell v={v} onClick={() => editEv(l.id, l.label, v)} /> : null}</td>; })}</tr>)}</tbody>
      </table></div>}
      {ev.lines.length > 8 && <button className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${ev.lines.length}`}</button>}
      <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
        <div className="chips">{ev.docIds.filter(d => d !== USER_DOC).slice(0, 6).map(d => <span key={d} className="tag click" onClick={() => act.openDoc(d)} title={act.docName(d)}>{act.docName(d).slice(0, 40)}</span>)}</div>
        {onRemove && <button className="link small" style={{ color: 'var(--red-d)' }} onClick={onRemove}>Remove event</button>}
      </div>
    </div>
  );
}

export function EditValue({ t, onClose, onSave }: { t: Target; onClose: () => void; onSave: (v: string, unit?: string) => void }) {
  const { v } = t;
  const [val, setVal] = useState(v.value ?? '');
  const [unit, setUnit] = useState(v.unit ?? '');
  const qty = v.key === 'quantity';
  const opts = [...(v.value ? [{ value: v.value, unit: v.unit }] : []), ...v.alts];
  return (
    <Modal title={t.title} onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={!val.trim()} onClick={() => onSave(val.trim(), qty ? unit.trim() || undefined : undefined)}>Save</button>
    </>}>
      {t.sub && <div className="small muted" style={{ marginBottom: 8 }}>{t.sub}</div>}
      {(v.why || v.aiNote) && <div className="note" style={{ marginBottom: 10 }}>{v.why}{v.why && v.aiNote ? ' ' : ''}{v.aiNote}</div>}
      {opts.length > 1 && <div className="chips" style={{ marginBottom: 10 }}>{opts.map((a, i) => <button key={i} className="tag click" onClick={() => { setVal(a.value); setUnit(a.unit ?? ''); }}>{a.value}{a.unit ? ' ' + a.unit : ''}</button>)}</div>}
      <div className="form">
        <div className="field"><label>{qty ? 'Quantity' : v.label}</label><input autoFocus value={val} onChange={e => setVal(e.target.value)} placeholder={v.key === 'date' ? '12/11/2026' : ''} /></div>
        {qty && <div className="field"><label>Unit</label><input value={unit} onChange={e => setUnit(e.target.value)} placeholder="kg, cases…" /></div>}
      </div>
      {v.rejected.length > 0 && <div className="small muted" style={{ marginTop: 8 }}>Not used: {v.rejected.map(r => `“${r.value}” (${r.why})`).join('; ')}</div>}
    </Modal>
  );
}

/** An event no document covers (e.g. a receipt nobody sent): enough to link it into the trace. */
export function AddEvent({ cte, stage, c, std, onClose, onSave }: { cte: string; stage?: Stage; c: CaseMeta; std: Std; onClose: () => void; onSave: (stage: Stage, e: KdeEntry) => void }) {
  const stages = std.stagesFor[cte] ?? ['source'];
  const [st, setSt] = useState<Stage>(stage && stages.includes(stage) ? stage : stages[0]);
  const [e, setE] = useState<KdeEntry>({ lot: c.lot });
  const cols = std.cols(cte).filter(x => x.key !== 'reference' && !isMaster(x.key));
  const link: { key: keyof KdeEntry; label: string }[] = [{ key: 'container', label: 'Container' }, { key: 'po', label: 'Purchase order' }, { key: 'so', label: 'Sales / customer order' }, { key: 'grn', label: 'GRN / receipt no.' }, { key: 'delivery_note', label: 'Delivery note' }, { key: 'sscc', label: 'SSCC(s)' }];
  const linkable = !!((e.lot ?? '').trim() || link.some(f => (e[f.key] ?? '').trim()));
  return (
    <Modal wide title={`Add a ${cte.toLowerCase()} event`} onClose={onClose} footer={<>
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={!linkable || !(e.date ?? '').trim()} onClick={() => onSave(st, e)}>Add event</button>
    </>}>
      <div className="note">For an event no document covers. Give the date and the lot or a container / order number that appears in the documents, so it links into the trace.{std.id !== 'fsma' ? ' Product, vessel and company data is entered on the KDEs page, not here.' : ''}</div>
      {stages.length > 1 && <div className="field"><label>Step</label><select value={st} onChange={x => setSt(x.target.value as Stage)}>{stages.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select></div>}
      <div className="form">{cols.map(col => <div className="field" key={col.key}><label>{col.label}{std.req(cte).has(col.key) ? ' *' : ''}</label><input value={e[col.key] ?? ''} onChange={x => setE(p => ({ ...p, [col.key]: x.target.value }))} placeholder={col.hint?.replace(/^e\.g\. /, '')} /></div>)}</div>
      <div className="small" style={{ fontWeight: 700, marginTop: 4 }}>Linking keys</div>
      <div className="form">{link.map(f => <div className="field" key={f.key}><label>{f.label}</label><input value={e[f.key] ?? ''} onChange={x => setE(p => ({ ...p, [f.key]: x.target.value }))} /></div>)}</div>
      <div className="field"><label>Note / source</label><input value={e.note ?? ''} onChange={x => setE(p => ({ ...p, note: x.target.value }))} placeholder="Confirmed by phone with Bretts, 30 Nov" /></div>
    </Modal>
  );
}

/* ---------------- supplier requests: one message per company ---------------- */
function SupplierRequests({ g, c, t, onClose, showToast }: { g: GdstView; c: CaseMeta; t: Trace; onClose: () => void; showToast: (s: string) => void }) {
  const parties = [...g.asks.keys()];
  const [sel, setSel] = useState(parties[0] ?? '');
  const text = (p: string) => {
    const list = g.asks.get(p) ?? [];
    const areas = [...new Set(list.map(a => a.area))];
    return [`Hello ${p},`, '', `For our traceability exercise on lot ${c.lot}${t.product ? ` (${t.product})` : ''} we need the key data elements below (${g.std.name}). Please reply with the values, or send the documents that show them.`, '',
      ...areas.flatMap(a => [a, ...list.filter(x => x.area === a).map(x => `  • ${x.text}`), '']),
      'Thank you,', c.completedBy ?? ''].join('\n');
  };
  const subject = `Traceability data needed: lot ${c.lot}`;
  return (
    <Modal wide title="Request missing data" onClose={onClose} footer={<button className="btn ghost sm" onClick={onClose}>Close</button>}>
      {!parties.length ? <p className="sub">Nothing to request: every required KDE is found or confirmed.</p> : <>
        <div className="chips" style={{ marginBottom: 10 }}>{parties.map(p => <button key={p} className={'tag click ' + (sel === p ? 'dark' : '')} onClick={() => setSel(p)}>{p} · {g.asks.get(p)!.length}</button>)}</div>
        <div className="small muted" style={{ marginBottom: 6 }}>Each item is asked once.{g.std.id !== 'fsma' ? ' Vessel and company data you enter is reused in later traces.' : ''} Replies can be uploaded to the trace and are read like any document.</div>
        <textarea className="mailtext" value={text(sel)} readOnly rows={16} />
        <div className="row" style={{ marginTop: 8, gap: 8 }}>
          <button className="btn sm" onClick={() => { copyText(`${subject}\n\n${text(sel)}`); showToast('Copied'); }}>Copy</button>
          <a className="btn ghost sm" href={`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text(sel).slice(0, 1800))}`}>Open in email</a>
        </div>
      </>}
    </Modal>
  );
}
