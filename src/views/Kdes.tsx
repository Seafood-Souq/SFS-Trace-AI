// KDEs per Critical Tracking Event: see what the documents gave, fill the gaps, add events nobody sent.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, KdeEntry, Stage } from '../lib/types';
import { STAGE_LABEL } from '../lib/types';
import type { Model, Trace } from '../lib/engine';
import { USER_DOC } from '../lib/engine';
import { kdeRows, coverage, kdeCsv, seafoodKdes, KDE_COLUMNS, REQUIRED, COL_KEY, CTE_LIST, STAGES_FOR, cteOf, type Cte, type KdeCol, type KdeRow } from '../lib/kde';
import { download } from '../lib/report';
import { alnum, fmtDate } from '../lib/normalize';
import { Modal } from '../components/ui';

type Form = { mode: 'edit'; row: KdeRow } | { mode: 'add'; cte: Cte; userId?: string; stage?: Stage; entry?: KdeEntry };

const LINK_FIELDS: { key: keyof KdeEntry; label: string; hint?: string }[] = [
  { key: 'container', label: 'Container' }, { key: 'seal', label: 'Seal' }, { key: 'pallet', label: 'Pallet ID(s)', hint: 'comma separated' },
  { key: 'sscc', label: 'SSCC(s)' }, { key: 'po', label: 'Purchase order' }, { key: 'so', label: 'Sales / customer order' },
  { key: 'grn', label: 'GRN / receipt no.' }, { key: 'delivery_note', label: 'Delivery note' }, { key: 'vessel', label: 'Vessel' },
];
const KDE_HINT: Partial<Record<KdeCol, string>> = {
  'Traceability lot code': 'e.g. LQ166-19:36I0364L (several: comma separated)', 'Quantity': 'number', 'Unit': 'cases, trays, kg…',
  'Location': 'where it happened (site, warehouse)', 'Ship-from / ship-to': 'the other party', 'Date': 'e.g. 12/11/2026 or 2026-11-12',
  'Reference document': 'e.g. GRN 81234, BOL MEDU…', 'Lot code source': 'who assigned the lot code',
};

export function KdesTab({ m, t, c, update, openDoc, showToast, initial }: { m: Model; t: Trace; c: CaseMeta; update: (fn: (c: CaseMeta) => CaseMeta) => void; openDoc: (id: string) => void; showToast: (s: string) => void; initial?: { stage: Stage; add: boolean } }) {
  const initCte = initial ? cteOf(initial.stage) : undefined;
  const rows = useMemo(() => kdeRows(m, t), [m, t]);
  const cov = coverage(rows.filter(r => r.linked));
  const sea = useMemo(() => seafoodKdes(m, t), [m, t]);
  const [only, setOnly] = useState<Cte | 'all'>(initCte ?? 'all');
  const [gaps, setGaps] = useState(false);
  const [form, setForm] = useState<Form | null>(initCte && initial?.add ? { mode: 'add', cte: initCte, stage: initial.stage } : null);
  const [full, setFull] = useState<Record<string, boolean>>({});
  const missing = (r: KdeRow) => REQUIRED[r.cte].filter(k => !(r.values[k] ?? '').trim());
  const ctes = CTE_LIST.filter(k => only === 'all' || k === only);

  const save = (f: Form, entry: KdeEntry, stage?: Stage) => {
    const at = new Date().toISOString(), by = c.completedBy;
    if (f.mode === 'edit' && f.row.docId !== USER_DOC) {
      // keep only the values that differ from what the document says
      const changed: KdeEntry = {};
      (Object.keys(entry) as (keyof KdeEntry)[]).forEach(k => { const v = (entry[k] ?? '').trim(); if (v !== (f.row.entry[k] ?? '').trim() || (k === 'note' && v)) changed[k] = v; });
      // a grouped event (several spreadsheet lines) gets the same values on every line
      update(x => {
        const ed = { ...(x.kdeEdits ?? {}) };
        for (const id of f.row.recIds) ed[id] = { ...(ed[id] ?? {}), ...changed, by, at };
        return { ...x, kdeEdits: ed };
      });
    } else {
      const id = f.mode === 'edit' ? f.row.recId.replace(/^user:/, '') : (f.userId ?? crypto.randomUUID());
      const ev = { id, stage: stage ?? (f.mode === 'edit' ? f.row.stage : STAGES_FOR[f.cte][0]), values: entry, by, at };
      update(x => ({ ...x, userEvents: [...(x.userEvents ?? []).filter(u => u.id !== id), ev] }));
    }
    setForm(null); showToast('Saved. The trace and checks are updated.');
  };
  const reset = (row: KdeRow) => {
    if (row.docId === USER_DOC) update(x => ({ ...x, userEvents: (x.userEvents ?? []).filter(u => 'user:' + u.id !== row.recId) }));
    else update(x => { const e = { ...(x.kdeEdits ?? {}) }; row.recIds.forEach(id => delete e[id]); return { ...x, kdeEdits: e }; });
    setForm(null); showToast(row.docId === USER_DOC ? 'Event removed' : 'Back to the document values');
  };

  return (
    <div className="stack">
      <div className="spread">
        <div className="sub" style={{ maxWidth: 780 }}>Key data elements per Critical Tracking Event (FSMA 204 layout). Click a row to correct it or fill what is missing; add an event when a document is missing altogether. What you type joins the trace at once; no AI is used. Overall coverage <b>{cov.pct}%</b>.</div>
        <button className="btn ghost sm" onClick={() => download(`${alnum(c.name)}_KDEs_${alnum(c.lot)}.csv`, '﻿' + kdeCsv(rows), 'text/csv')}>Download spreadsheet (.csv)</button>
      </div>
      <div className="spread">
        <div className="chips">
          <button className={'tag click ' + (only === 'all' ? 'dark' : '')} onClick={() => setOnly('all')}>All events {rows.length}</button>
          {CTE_LIST.filter(k => cov.by.has(k)).map(k => { const v = cov.by.get(k)!; const p = Math.round(v.have / v.need * 100); return <button key={k} className={'tag click ' + (only === k ? 'dark' : p > 80 ? 'green' : p > 50 ? 'amber' : 'red')} onClick={() => setOnly(only === k ? 'all' : k)}>{k} · {p}%</button>; })}
        </div>
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}><input type="checkbox" checked={gaps} onChange={e => setGaps(e.target.checked)} />Only rows with gaps</label>
      </div>

      {ctes.map(cte => {
        const list = rows.filter(r => r.cte === cte && (!gaps || missing(r).length));
        const v = cov.by.get(cte);
        if (!list.length && only === 'all' && !v) return (
          <div key={cte} className="ctehead empty"><b>{cte}</b><span className="muted small">No events found</span><span className="grow" /><button className="btn ghost sm" onClick={() => setForm({ mode: 'add', cte })}>+ Add {cte.toLowerCase()} event</button></div>
        );
        return (
          <div key={cte}>
            <div className="ctehead"><b>{cte}</b><span className="muted small">{list.length} event{list.length !== 1 ? 's' : ''}{v ? ` · ${Math.round(v.have / v.need * 100)}% of required KDEs` : ''}</span><span className="grow" /><button className="btn ghost sm" onClick={() => setForm({ mode: 'add', cte })}>+ Add event</button></div>
            {list.length > 0 && <div className="card tablewrap">
              <table className="t kdet">
                <thead><tr>{KDE_COLUMNS.map(k => <th key={k}>{k}{REQUIRED[cte].includes(k) ? '' : ' (opt.)'}</th>)}<th>Links</th><th /></tr></thead>
                <tbody>{list.slice(0, full[cte] ? 500 : 12).map(r => (
                  <tr key={r.recId} className="click" onClick={() => setForm({ mode: 'edit', row: r })}>
                    {KDE_COLUMNS.map(k => {
                      const val = r.values[k] ?? ''; const need = REQUIRED[cte].includes(k);
                      const mine = r.added || r.userCols.includes(k);
                      return <td key={k} className={'small' + (!val && need ? ' gap' : '') + (mine && val ? ' mine' : '')} title={mine ? `Entered by ${r.by ?? 'you'}` : undefined}>{val ? (k === 'Date' ? fmtDate(val) : val) : need ? '+ add' : ''}</td>;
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

      {sea.length > 0 && <div className="card pad"><h3>Other KDEs in the trace documents (species, catch area, gear, vessel, certification…)</h3>
        <dl className="kv">{sea.slice(0, 80).map((k, i) => <React.Fragment key={i}><dt>{k.name}</dt><dd>{k.value} <button className="link" onClick={() => openDoc(k.docId)} style={{ fontWeight: 500 }}>· {m.docs.get(k.docId)?.extraction?.title?.slice(0, 40)}</button></dd></React.Fragment>)}</dl></div>}

      {form && <KdeForm form={form} c={c} m={m} onClose={() => setForm(null)} onSave={save} onReset={reset} openDoc={openDoc} />}
    </div>
  );
}

function KdeForm({ form, c, m, onClose, onSave, onReset, openDoc }: {
  form: Form; c: CaseMeta; m: Model; onClose: () => void; onSave: (f: Form, e: KdeEntry, stage?: Stage) => void; onReset: (r: KdeRow) => void; openDoc: (id: string) => void;
}) {
  const row = form.mode === 'edit' ? form.row : undefined;
  const cte = row ? row.cte : (form as any).cte as Cte;
  const isUser = !row || row.docId === USER_DOC;
  const [stage, setStage] = useState<Stage>(row?.stage ?? (form as any).stage ?? STAGES_FOR[cte][0]);
  const [e, setE] = useState<KdeEntry>(() => row ? { ...row.entry } : { lot: c.lot, product: '', ...(form as any).entry });
  const set = (k: keyof KdeEntry, v: string) => setE(x => ({ ...x, [k]: v }));
  const docTitle = row && row.docId !== USER_DOC ? (m.docs.get(row.docId)?.extraction?.title ?? m.docs.get(row.docId)?.name) : undefined;
  const linkable = !!((e.lot ?? '').trim() || LINK_FIELDS.some(f => (e[f.key] ?? '').trim()));
  const edited = row && (row.userCols.length > 0 || row.recIds.some(id => c.kdeEdits?.[id]));
  return (
    <Modal wide title={row ? `${cte} event` : `Add a ${cte.toLowerCase()} event`} onClose={onClose} footer={<>
      {row && (row.docId === USER_DOC || edited) && <button className="btn ghost sm" style={{ marginRight: 'auto', color: 'var(--red-d)', borderColor: 'var(--red-border)' }} onClick={() => onReset(row)}>{row.docId === USER_DOC ? 'Remove event' : 'Undo my changes'}</button>}
      <button className="btn ghost sm" onClick={onClose}>Cancel</button>
      <button className="btn sm" disabled={isUser && (!linkable || !(e.date ?? '').trim())} onClick={() => onSave(form, e, isUser ? stage : undefined)}>Save</button>
    </>}>
      {docTitle ? <div className="note">{row!.recIds.length > 1 ? <><b>{row!.recIds.length} spreadsheet lines</b> grouped as one event; what you type applies to all of them. </> : null}Read from <button className="link" onClick={() => { onClose(); openDoc(row!.docId); }}>{docTitle}</button>. Change a value or fill a gap; the document stays as it is and your values are marked as yours.</div>
        : <div className="note">For an event with no document (for example a receipt nobody sent). Give the date and at least the lot or a container / order number that appears in the documents, so it links into the trace.</div>}
      {isUser && STAGES_FOR[cte].length > 1 && (
        <div className="field"><label>Step</label><select value={stage} onChange={x => setStage(x.target.value as Stage)}>{STAGES_FOR[cte].map(s => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}</select></div>
      )}
      <div className="form">
        {KDE_COLUMNS.map(k => {
          const key = COL_KEY[k]; const need = REQUIRED[cte].includes(k);
          const empty = !(e[key] ?? '').trim();
          return (
            <div className="field" key={k}>
              <label>{k}{need ? ' *' : ''}</label>
              <input value={e[key] ?? ''} onChange={x => set(key, x.target.value)} placeholder={KDE_HINT[k]} style={need && empty ? { borderColor: 'var(--amber-border)', background: 'var(--amber-bg)' } : undefined} />
            </div>
          );
        })}
      </div>
      <div className="small" style={{ fontWeight: 700, marginTop: 4 }}>Linking keys <span className="muted" style={{ fontWeight: 500 }}>· these join the event to the other documents</span></div>
      <div className="form">
        {LINK_FIELDS.map(f => <div className="field" key={f.key}><label>{f.label}</label><input value={e[f.key] ?? ''} onChange={x => set(f.key, x.target.value)} placeholder={f.hint} /></div>)}
      </div>
      <div className="field"><label>Note / source</label><input value={e.note ?? ''} onChange={x => set('note', x.target.value)} placeholder="e.g. Confirmed by phone with Bretts, 30 Nov" /></div>
    </Modal>
  );
}
