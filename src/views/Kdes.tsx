// KDEs per Critical Tracking Event, in the layout of the standard that fits the commodity (GDST 1.2 for seafood,
// FSMA 204 otherwise): see what the documents gave, fill the gaps, add events nobody sent.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, KdeEntry, Stage } from '../lib/types';
import { STAGE_LABEL } from '../lib/types';
import type { Model, Trace } from '../lib/engine';
import { USER_DOC } from '../lib/engine';
import { kdeRows, coverage, kdeCsv, otherKdes, missingOf, type Cte, type KdeRow } from '../lib/kde';
import type { Std, StdChoice } from '../lib/standards';
import { download } from '../lib/report';
import { alnum, fmtDate } from '../lib/normalize';
import { Modal } from '../components/ui';

type Form = { mode: 'edit'; row: KdeRow } | { mode: 'add'; cte: Cte; userId?: string; stage?: Stage; entry?: KdeEntry };

const LINK_FIELDS: { key: keyof KdeEntry; label: string; hint?: string }[] = [
  { key: 'container', label: 'Container' }, { key: 'seal', label: 'Seal' }, { key: 'pallet', label: 'Pallet ID(s)', hint: 'comma separated' },
  { key: 'sscc', label: 'SSCC(s)' }, { key: 'po', label: 'Purchase order' }, { key: 'so', label: 'Sales / customer order' },
  { key: 'grn', label: 'GRN / receipt no.' }, { key: 'delivery_note', label: 'Delivery note' }, { key: 'vessel', label: 'Vessel' },
];
const MAX_COLS = 11;

export function KdesTab({ m, t, c, std, update, openDoc, showToast, initial }: { m: Model; t: Trace; c: CaseMeta; std: Std; update: (fn: (c: CaseMeta) => CaseMeta) => void; openDoc: (id: string) => void; showToast: (s: string) => void; initial?: { stage: Stage; add: boolean } }) {
  const initCte = initial ? std.cteOfStage(initial.stage) : undefined;
  const rows = useMemo(() => kdeRows(m, t, std), [m, t, std]);
  const cov = coverage(rows.filter(r => r.linked), std);
  const other = useMemo(() => otherKdes(m, t, std), [m, t, std]);
  const [only, setOnly] = useState<Cte | 'all'>(initCte ?? 'all');
  const [gaps, setGaps] = useState(false);
  const [form, setForm] = useState<Form | null>(initCte && initial?.add ? { mode: 'add', cte: initCte, stage: initial.stage } : null);
  const [full, setFull] = useState<Record<string, boolean>>({});
  const [wide, setWide] = useState<Record<string, boolean>>({});
  const ctes = std.ctes.filter(k => only === 'all' || k === only);
  const docName = (d: string) => m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d;

  const save = (f: Form, entry: KdeEntry, stage?: Stage) => {
    const at = new Date().toISOString(), by = c.completedBy;
    if (f.mode === 'edit' && f.row.docId !== USER_DOC) {
      const changed: KdeEntry = {};
      (Object.keys(entry) as (keyof KdeEntry)[]).forEach(k => { const v = (entry[k] ?? '').trim(); if (v !== (f.row.entry[k] ?? '').trim() || (k === 'note' && v)) (changed as any)[k] = v; });
      update(x => {
        const ed = { ...(x.kdeEdits ?? {}) };
        for (const id of f.row.recIds) ed[id] = { ...(ed[id] ?? {}), ...changed, by, at };
        return { ...x, kdeEdits: ed };
      });
    } else {
      const id = f.mode === 'edit' ? f.row.recId.replace(/^user:/, '') : (f.userId ?? crypto.randomUUID());
      const cte = f.mode === 'edit' ? f.row.cte : f.cte;
      const ev = { id, stage: stage ?? (f.mode === 'edit' ? f.row.stage : std.stagesFor[cte][0]), cte, values: entry, by, at };
      update(x => ({ ...x, userEvents: [...(x.userEvents ?? []).filter(u => u.id !== id), ev] }));
    }
    setForm(null); showToast('Saved. The trace and checks are updated.');
  };
  const reset = (row: KdeRow) => {
    if (row.docId === USER_DOC) update(x => ({ ...x, userEvents: (x.userEvents ?? []).filter(u => 'user:' + u.id !== row.recId) }));
    else update(x => { const e = { ...(x.kdeEdits ?? {}) }; row.recIds.forEach(id => delete e[id]); return { ...x, kdeEdits: e }; });
    setForm(null); showToast(row.docId === USER_DOC ? 'Event removed' : 'Back to the document values');
  };
  const choose = (v: StdChoice) => update(x => ({ ...x, standard: v }));

  return (
    <div className="stack">
      <div className="card pad stdbar">
        <div>
          <div className="small muted" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>KDE standard</div>
          <div style={{ fontSize: 16, fontWeight: 800 }}>{std.name}</div>
          <div className="small muted">{std.auto ? `Picked automatically: ${std.why}.` : 'Chosen by you.'} {std.id === 'fsma' ? 'FSMA 204 key data elements per critical tracking event.' : 'GDST Basic Universal List KDEs per critical tracking event. Certification KDEs count as required when the product is sold as certified.'}</div>
        </div>
        <div className="row">
          <select value={c.standard ?? 'auto'} onChange={e => choose(e.target.value as StdChoice)}>
            <option value="auto">Automatic (by commodity)</option>
            <option value="gdst_wild">GDST 1.2, wild-caught seafood</option>
            <option value="gdst_farm">GDST 1.2, farmed seafood</option>
            <option value="fsma">FSMA 204, general food</option>
          </select>
          <button className="btn ghost sm" onClick={() => download(`${alnum(c.name)}_KDEs_${std.short.replace(/\W/g, '')}_${alnum(c.lot)}.csv`, '﻿' + kdeCsv(rows, std), 'text/csv')}>Download (.csv)</button>
        </div>
      </div>
      <div className="sub" style={{ maxWidth: 820 }}>Click a row to correct it or fill what is missing; add an event when a document is missing altogether. What you type joins the trace at once; no AI is used. Values in <i>italics</i> come from another linked document (e.g. species from the catch certificate). Overall coverage <b>{cov.pct}%</b>.</div>
      <div className="spread">
        <div className="chips">
          <button className={'tag click ' + (only === 'all' ? 'dark' : '')} onClick={() => setOnly('all')}>All events {rows.length}</button>
          {std.ctes.filter(k => cov.by.has(k)).map(k => { const v = cov.by.get(k)!; const p = Math.round(v.have / v.need * 100); return <button key={k} className={'tag click ' + (only === k ? 'dark' : p > 80 ? 'green' : p > 50 ? 'amber' : 'red')} onClick={() => setOnly(only === k ? 'all' : k)}>{k} · {p}%</button>; })}
        </div>
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" checked={gaps} onChange={e => setGaps(e.target.checked)} />Only rows with gaps</label>
      </div>

      {ctes.map(cte => {
        const list = rows.filter(r => r.cte === cte && (!gaps || missingOf(r, std).length));
        const v = cov.by.get(cte);
        const req = std.req(cte);
        const allCols = std.cols(cte);
        const cols = wide[cte] ? allCols : allCols.slice(0, MAX_COLS);
        if (!list.length && only === 'all' && !v) return (
          <div key={cte} className="ctehead empty"><b>{cte}</b><span className="muted small">No events found</span><span className="grow" /><button className="btn ghost sm" onClick={() => setForm({ mode: 'add', cte })}>+ Add {cte.toLowerCase()} event</button></div>
        );
        const top = v ? [...v.missing.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => allCols.find(x => x.key === k)?.label ?? k) : [];
        return (
          <div key={cte}>
            <div className="ctehead"><b>{cte}</b><span className="muted small">{list.length} event{list.length !== 1 ? 's' : ''}{v ? ` · ${Math.round(v.have / v.need * 100)}% of ${req.size} required KDEs` : ''}</span><span className="grow" />
              {allCols.length > MAX_COLS && <button className="link small" onClick={() => setWide(x => ({ ...x, [cte]: !x[cte] }))}>{wide[cte] ? 'Fewer columns' : `All ${allCols.length} KDEs`}</button>}
              <button className="btn ghost sm" onClick={() => setForm({ mode: 'add', cte })}>+ Add event</button></div>
            {top.length > 0 && <div className="small muted" style={{ margin: '-2px 0 8px' }}>Most often missing: {top.join(', ')}</div>}
            {list.length > 0 && <div className="card tablewrap">
              <table className="t kdet">
                <thead><tr>{cols.map(k => <th key={k.key}>{k.label}{req.has(k.key) ? '' : ' (opt.)'}</th>)}<th>Links</th><th /></tr></thead>
                <tbody>{list.slice(0, full[cte] ? 500 : 12).map(r => (
                  <tr key={r.recId} className="click" onClick={() => setForm({ mode: 'edit', row: r })}>
                    {cols.map(col => {
                      const k = col.key as string; const val = r.values[k] ?? ''; const need = req.has(k);
                      const mine = r.added || r.userCols.includes(k); const inh = r.from[k];
                      return <td key={k} className={'small' + (!val && need ? ' gap' : '') + (mine && val ? ' mine' : '')} style={inh ? { fontStyle: 'italic', color: '#4A5866' } : undefined}
                        title={mine ? `Entered by ${r.by ?? 'you'}` : inh ? `From ${docName(inh)}` : undefined}>{val ? (k === 'date' ? fmtDate(val) : val) : need ? '+ add' : ''}</td>;
                    })}
                    <td className="small muted">{Object.entries(r.extra).slice(0, 3).map(([k, x]) => `${k} ${x}`).join(' · ')}</td>
                    <td className="small" style={{ whiteSpace: 'nowrap' }}>{r.added ? <span className="tag blue">added by you</span> : r.userCols.length ? <span className="tag blue">edited</span> : null}{!r.linked && <span className="tag amber" title="Give the lot code or a container / order number that appears in the documents">not linked</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
              {list.length > 12 && <div style={{ padding: '10px 14px' }}><button className="link" onClick={() => setFull(x => ({ ...x, [cte]: !x[cte] }))}>{full[cte] ? 'Show fewer' : `Show all ${list.length} events`}</button>{list.length > 500 && full[cte] ? <span className="small muted"> (first 500; the download has all)</span> : null}</div>}
            </div>}
          </div>
        );
      })}

      {other.length > 0 && <div className="card pad"><h3>Other data in the trace documents{std.id !== 'fsma' ? ' (not part of the GDST list)' : ' (species, catch area, gear, certification…)'}</h3>
        <dl className="kv">{other.slice(0, 80).map((k, i) => <React.Fragment key={i}><dt>{k.name}</dt><dd>{k.value} <button className="link" onClick={() => openDoc(k.docId)} style={{ fontWeight: 500 }}>· {docName(k.docId).slice(0, 40)}</button></dd></React.Fragment>)}</dl></div>}

      {form && <KdeForm form={form} c={c} m={m} std={std} onClose={() => setForm(null)} onSave={save} onReset={reset} openDoc={openDoc} />}
    </div>
  );
}

function KdeForm({ form, c, m, std, onClose, onSave, onReset, openDoc }: {
  form: Form; c: CaseMeta; m: Model; std: Std; onClose: () => void; onSave: (f: Form, e: KdeEntry, stage?: Stage) => void; onReset: (r: KdeRow) => void; openDoc: (id: string) => void;
}) {
  const row = form.mode === 'edit' ? form.row : undefined;
  const cte = row ? row.cte : (form as any).cte as Cte;
  const isUser = !row || row.docId === USER_DOC;
  const stages = std.stagesFor[cte] ?? ['source'];
  const [stage, setStage] = useState<Stage>(row?.stage ?? (form as any).stage ?? stages[0]);
  const [e, setE] = useState<KdeEntry>(() => row ? { ...row.entry } : { lot: c.lot, product: '', ...(form as any).entry });
  const set = (k: keyof KdeEntry, v: string) => setE(x => ({ ...x, [k]: v }));
  const docTitle = row && row.docId !== USER_DOC ? (m.docs.get(row.docId)?.extraction?.title ?? m.docs.get(row.docId)?.name) : undefined;
  const cols = std.cols(cte); const req = std.req(cte);
  const links = LINK_FIELDS.filter(f => !cols.some(x => x.key === f.key));
  const linkable = !!((e.lot ?? '').trim() || LINK_FIELDS.some(f => (e[f.key] ?? '').trim()));
  const edited = row && (row.userCols.length > 0 || row.recIds.some(id => c.kdeEdits?.[id]));
  return (
    <Modal wide title={row ? `${cte} event · ${std.short}` : `Add a ${cte.toLowerCase()} event · ${std.short}`} onClose={onClose} footer={<>
      {row && (row.docId === USER_DOC || edited) && <button className="btn ghost sm" style={{ marginRight: 'auto', color: 'var(--red-d)', borderColor: 'var(--red-border)' }} onClick={() => onReset(row)}>{row.docId === USER_DOC ? 'Remove event' : 'Undo my changes'}</button>}
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={isUser && (!linkable || !(e.date ?? '').trim())} onClick={() => onSave(form, e, isUser ? stage : undefined)}>Save</button>
    </>}>
      {docTitle ? <div className="note">{row!.recIds.length > 1 ? <><b>{row!.recIds.length} spreadsheet lines</b> grouped as one event; what you type applies to all of them. </> : null}Read from <button className="link" onClick={() => { onClose(); openDoc(row!.docId); }}>{docTitle}</button>. Change a value or fill a gap; the document stays as it is and your values are marked as yours.</div>
        : <div className="note">For an event with no document (for example a receipt nobody sent). Give the date and at least the lot or a container / order number that appears in the documents, so it links into the trace.</div>}
      {isUser && stages.length > 1 && (
        <div className="field"><label>Step</label><select value={stage} onChange={x => setStage(x.target.value as Stage)}>{stages.map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select></div>
      )}
      <div className="form">
        {cols.map(col => {
          const key = col.key; const need = req.has(key);
          const empty = !(e[key] ?? '').trim();
          const inh = row?.from[key];
          return (
            <div className="field" key={key}>
              <label>{col.label}{need ? ' *' : ''}</label>
              <input value={e[key] ?? ''} onChange={x => set(key, x.target.value)} placeholder={inh ? `${row!.values[key]} (from ${m.docs.get(inh)?.extraction?.title?.slice(0, 30) ?? 'another document'})` : col.hint}
                style={need && empty && !inh ? { borderColor: 'var(--amber-border)', background: 'var(--amber-bg)' } : undefined} />
            </div>
          );
        })}
      </div>
      <div className="small" style={{ fontWeight: 700, marginTop: 4 }}>Linking keys <span className="muted" style={{ fontWeight: 500 }}>· these join the event to the other documents</span></div>
      <div className="form">
        {links.map(f => <div className="field" key={f.key}><label>{f.label}</label><input value={e[f.key] ?? ''} onChange={x => set(f.key, x.target.value)} placeholder={f.hint} /></div>)}
      </div>
      <div className="field"><label>Note / source</label><input value={e.note ?? ''} onChange={x => set('note', x.target.value)} placeholder="e.g. Confirmed by phone with Bretts, 30 Nov" /></div>
    </Modal>
  );
}
