// Traces: "All traces" (one per lot, with status) and "Uploaded documents" (shipments filed but not traced yet).
import React, { useMemo, useState } from 'react';
import type { CaseMeta, Doc } from '../lib/types';
import type { FiledNote } from './NewTrace';
import { traceData, STATUS_TAG, type TraceStatus } from '../lib/traceData';
import { fmtDate } from '../lib/normalize';
import { Ext, Modal, size } from '../components/ui';

const PAGE = 25;
const day = (iso?: string) => (iso ? fmtDate(iso.slice(0, 10)) : '');

export function Traces({ cases, tab, filed, onDismissFiled, onRun, onDelete }: { cases: CaseMeta[]; tab: 'all' | 'files'; filed: FiledNote | null; onDismissFiled: () => void; onRun: (ids: string[]) => void; onDelete: (id: string) => void }) {
  const traced = cases.filter(c => c.status !== 'filed');
  const shipments = cases.filter(c => c.status === 'filed');
  return (
    <div className="page">
      <div className="h1">Traces</div>
      <div className="ttabs">
        <button className={tab === 'all' ? 'on' : ''} onClick={() => (location.hash = '#traces')}>All traces <span className="cnt">{traced.length}</span></button>
        <button className={tab === 'files' ? 'on' : ''} onClick={() => (location.hash = '#files')}>Uploaded documents <span className="cnt">{shipments.length}</span></button>
      </div>
      {tab === 'all' ? <AllTraces cases={traced} /> : <Uploaded shipments={shipments} filed={filed} onDismiss={onDismissFiled} onRun={onRun} onDelete={onDelete} />}
    </div>
  );
}

/* ---------------- All traces ---------------- */
function AllTraces({ cases }: { cases: CaseMeta[] }) {
  const [q, setQ] = useState('');
  const [by, setBy] = useState<'lot' | 'product' | 'supplier'>('lot');
  const rows = useMemo(() => cases.map(c => {
    const d = (() => { try { return traceData(c); } catch { return null; } })();
    return { c, status: (d?.status ?? 'Reading') as TraceStatus, product: d?.product ?? '', supplier: d?.supplier ?? '', crit: d?.sev.critical ?? 0, maj: d?.sev.major ?? 0, minor: d?.sev.minor ?? 0, pct: d?.g?.pct, sent: (c.requests ?? []).find(r => r.sentAt)?.sentAt };
  }), [cases]);
  const shown = rows.filter(r => !q || `${r.c.name} ${r.c.lot} ${r.product} ${r.supplier} ${r.c.traceId ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.c.lastChange ?? b.c.created).localeCompare(a.c.lastChange ?? a.c.created));
  const n = (s: TraceStatus) => rows.filter(r => r.status === s).length;
  const pcts = rows.map(r => r.pct).filter((x): x is number => x !== undefined);
  const groups = by === 'lot' ? [{ key: '', rows: shown }] : [...shown.reduce((m, r) => { const k = (by === 'product' ? r.product : r.supplier) || 'Not known yet'; return m.set(k, [...(m.get(k) ?? []), r]); }, new Map<string, typeof shown>())].map(([key, rows]) => ({ key, rows }));
  const issues = (r: typeof rows[0]) => r.status === 'Reading' ? 'Reading documents…' : r.status === 'Closed' ? 'Report sent' : r.status === 'Waiting on supplier' ? `Form sent ${r.sent ? ago(r.sent) : ''}` : [r.crit && `${r.crit} critical`, r.maj && `${r.maj} major`, !r.crit && !r.maj && r.minor && `${r.minor} minor`].filter(Boolean).join(' · ') || 'None';
  return (
    <>
      <div className="spread" style={{ marginTop: 16 }}>
        <div className="sub">One trace per lot. Start with the ones that need action.</div>
        <div className="row"><input className="in" style={{ width: 260 }} placeholder="Search lot, product or supplier" value={q} onChange={e => setQ(e.target.value)} />
          <div className="seg">{(['lot', 'product', 'supplier'] as const).map(k => <button key={k} className={by === k ? 'on' : ''} onClick={() => setBy(k)}>By {k}</button>)}</div></div>
      </div>
      <div className="card strip" style={{ padding: '4px 0' }}>
        <div><b>{rows.length}</b><span className="small muted">lots</span></div>
        <div><b style={{ color: 'var(--red-d)' }}>{n('Needs action')}</b><span className="small muted">need action</span></div>
        <div><b style={{ color: 'var(--amber)' }}>{n('Waiting on supplier')}</b><span className="small muted">waiting on supplier</span></div>
        <div><b style={{ color: 'var(--green-d)' }}>{n('Report ready')}</b><span className="small muted">report ready</span></div>
        <div><b>{n('Closed')}</b><span className="small muted">closed</span></div>
        <div><b>{pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) + '%' : '–'}</b><span className="small muted">average data found</span></div>
      </div>
      <div className="card tablewrap">
        <table className="t">
          <thead><tr><th>Product</th><th>Lot</th><th>Supplier</th><th>Status</th><th>Open issues</th><th>Data found</th><th>Updated</th></tr></thead>
          <tbody>
            {groups.map(gr => <React.Fragment key={gr.key}>
              {gr.key && <tr><td colSpan={7} style={{ background: 'var(--bg)', fontWeight: 700, fontSize: 12 }}>{gr.key} <span className="muted">· {gr.rows.length}</span></td></tr>}
              {gr.rows.map(r => (
                <tr key={r.c.id} className="click" onClick={() => (location.hash = `#trace/${r.c.id}/${r.status === 'Reading' ? 'reading' : 'summary'}`)}>
                  <td><b>{r.product || r.c.name}</b>{r.product && r.c.name !== r.product && <div className="small muted">{r.c.traceId ? r.c.traceId + ' · ' : ''}{r.c.shipment ?? ''}</div>}{!r.product && r.c.traceId && <div className="small muted">{r.c.traceId}</div>}</td>
                  <td className="mono">{r.c.lot || <span className="muted">–</span>}</td>
                  <td>{r.supplier || <span className="muted">–</span>}</td>
                  <td><span className={'tag ' + STATUS_TAG[r.status]}>{r.status}</span></td>
                  <td className="small">{issues(r)}</td>
                  <td className="small">{r.pct !== undefined ? <><span className="lotbar"><i style={{ width: r.pct + '%' }} /></span>{r.pct}%</> : <span className="muted">–</span>}</td>
                  <td className="small muted">{day(r.c.lastChange ?? r.c.created)}</td>
                </tr>))}
            </React.Fragment>)}
            {!shown.length && <tr><td colSpan={7} className="muted" style={{ padding: 28, textAlign: 'center' }}>{rows.length ? 'No trace matches.' : <>No traces yet. Upload documents on <a href="#new">New trace</a>, then tick the shipment under Uploaded documents and press Run trace.</>}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
function ago(iso: string) { const d = Math.round((Date.now() - Date.parse(iso)) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; }

/* ---------------- Uploaded documents ---------------- */
const supplierOf = (c: CaseMeta) => {
  const from = c.parts.map(p => p.email?.from).find(Boolean) ?? '';
  const nm = from.replace(/<.*>/, '').replace(/["']/g, '').trim();
  if (nm && !/@/.test(nm) && /\b(ltd|limited|fisheries|foods?|seafood|group|plc|inc|llc|gmbh|company|co\.?)\b/i.test(nm)) return nm;
  const dom = from.match(/@([\w-]+)\.[\w.]+/)?.[1];
  if (dom && !/^(gmail|outlook|hotmail|yahoo|icloud|live|aol|proton(mail)?)$/i.test(dom)) return dom.charAt(0).toUpperCase() + dom.slice(1);
  return nm && !/@/.test(nm) ? nm : '';
};
type SortKey = 'shipment' | 'product' | 'supplier' | 'docs' | 'uploaded';

function Uploaded({ shipments, filed, onDismiss, onRun, onDelete }: { shipments: CaseMeta[]; filed: FiledNote | null; onDismiss: () => void; onRun: (ids: string[]) => void; onDelete: (id: string) => void }) {
  const [q, setQ] = useState(''); const [sup, setSup] = useState(''); const [prod, setProd] = useState(''); const [when, setWhen] = useState('any');
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean }>({ k: 'uploaded', desc: true });
  const [sel, setSel] = useState<string[]>(filed ? [filed.id] : []);
  const [open, setOpen] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [del, setDel] = useState<CaseMeta | null>(null);
  const rows = useMemo(() => shipments.map(c => ({ c, ship: c.shipment ?? c.name, product: c.autoName ? '' : c.name, lot: c.lot, supplier: supplierOf(c), docs: c.docs.filter(d => !d.parentId || c.docs.find(x => x.id === d.parentId)?.partKind !== 'archive').length, up: c.uploadedAt ?? c.created })), [shipments]);
  const suppliers = [...new Set(rows.map(r => r.supplier).filter(Boolean))].sort();
  const products = [...new Set(rows.map(r => r.product).filter(Boolean))].sort();
  const cut = when === 'today' ? Date.now() - 86400000 : when === 'week' ? Date.now() - 7 * 86400000 : when === 'month' ? Date.now() - 30 * 86400000 : 0;
  const ql = q.toLowerCase();
  const list = rows.filter(r => (!q || `${r.ship} ${r.product} ${r.lot} ${r.supplier} ${r.c.parts.map(p => p.name).join(' ')}`.toLowerCase().includes(ql)) && (!sup || r.supplier === sup) && (!prod || r.product === prod) && Date.parse(r.up) >= cut)
    .sort((a, b) => { const v = (r: typeof a) => sort.k === 'shipment' ? r.ship : sort.k === 'product' ? r.product + r.lot : sort.k === 'supplier' ? r.supplier : sort.k === 'docs' ? String(r.docs).padStart(6, '0') : r.up; return (sort.desc ? -1 : 1) * v(a).localeCompare(v(b)); });
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const shown = list.slice(page * PAGE, page * PAGE + PAGE);
  const Th = ({ k, children }: { k: SortKey; children: React.ReactNode }) => <th><button className={'sth' + (sort.k === k ? ' on' : '')} onClick={() => setSort(s => ({ k, desc: s.k === k ? !s.desc : k === 'uploaded' }))}>{children}<span>{sort.k === k ? (sort.desc ? '↓' : '↑') : '↕'}</span></button></th>;
  const toggle = (id: string) => setSel(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  return (
    <>
      <div className="sub" style={{ margin: '16px 0 12px' }}>Documents you have uploaded, filed by shipment and not traced yet. Find the shipment you need, tick it and press Run trace.</div>
      {filed && shipments.some(c => c.id === filed.id) && (
        <div className="note green" style={{ marginBottom: 12 }}>
          <div className="spread"><div><b>Filed “{filed.name}”.</b> {filed.files} file{filed.files !== 1 ? 's' : ''} uploaded{filed.docs > filed.files ? ` (${filed.docs} documents after unpacking emails and zips)` : ''}. Nothing has been read by the AI yet.</div>
            <div className="row"><button className="btn sm" onClick={() => { onDismiss(); onRun([filed.id]); }}>Run trace now →</button><button className="link" onClick={onDismiss}>Dismiss</button></div></div>
          {(filed.internal > 0 || filed.sameFormat > 0 || filed.copies > 0 || filed.before) && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {filed.internal > 0 && <li>{filed.internal} internal file{filed.internal > 1 ? 's' : ''} from a “Do not send” folder: read for the trace, never shared with suppliers.</li>}
            {filed.sameFormat > 0 && <li>{filed.sameFormat} document{filed.sameFormat > 1 ? 's' : ''} came in two formats (e.g. .docx and .pdf): read once.</li>}
            {filed.copies > 0 && <li>{filed.copies} duplicate cop{filed.copies > 1 ? 'ies' : 'y'} of the same file: read once.</li>}
            {filed.before && <li><b>Traced before</b> as {filed.before}: most of these files were uploaded already.</li>}
          </ul>}
        </div>
      )}
      <div className="card">
        <div className="pad" style={{ paddingBottom: 8 }}>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input className="in" placeholder="Search shipment, container, lot or file name" value={q} onChange={e => { setQ(e.target.value); setPage(0); }} style={{ flex: 2 }} />
            <select className="in" value={sup} onChange={e => { setSup(e.target.value); setPage(0); }} style={{ flex: 1 }}><option value="">All suppliers</option>{suppliers.map(s => <option key={s}>{s}</option>)}</select>
            <select className="in" value={prod} onChange={e => { setProd(e.target.value); setPage(0); }} style={{ flex: 1 }}><option value="">All products</option>{products.map(s => <option key={s}>{s}</option>)}</select>
            <select className="in" value={when} onChange={e => { setWhen(e.target.value); setPage(0); }} style={{ flex: 1 }}><option value="any">Uploaded: any time</option><option value="today">Uploaded: today</option><option value="week">Uploaded: last 7 days</option><option value="month">Uploaded: last 30 days</option></select>
          </div>
          <div className="small muted" style={{ marginTop: 10 }}>{list.length} shipment{list.length !== 1 ? 's' : ''} not traced yet{sel.length ? ` · ${sel.length} ticked` : ''}</div>
        </div>
        <div className="tablewrap">
          <table className="t">
            <thead><tr><th style={{ width: 36 }}><input type="checkbox" aria-label="Tick all on this page" checked={shown.length > 0 && shown.every(r => sel.includes(r.c.id))} onChange={e => setSel(s => e.target.checked ? [...new Set([...s, ...shown.map(r => r.c.id)])] : s.filter(x => !shown.some(r => r.c.id === x)))} /></th>
              <Th k="shipment">Shipment</Th><Th k="product">Product · lot</Th><Th k="supplier">Supplier</Th><Th k="docs">Documents</Th><Th k="uploaded">Uploaded</Th><th /></tr></thead>
            <tbody>
              {shown.map(r => <React.Fragment key={r.c.id}>
                <tr className={sel.includes(r.c.id) ? 'sel' : ''}>
                  <td><input type="checkbox" aria-label={`Tick ${r.ship}`} checked={sel.includes(r.c.id)} onChange={() => toggle(r.c.id)} /></td>
                  <td className="mono" style={{ cursor: 'pointer' }} onClick={() => toggle(r.c.id)}>{r.ship}{r.c.tracedBefore && <div><span className="tag amber" title={`Most files were uploaded before, in ${r.c.tracedBefore}`}>traced before</span></div>}</td>
                  <td>{r.product || <span className="muted">–</span>}{r.lot && <div className="small muted">lot {r.lot}</div>}</td>
                  <td>{r.supplier || <span className="muted">–</span>}</td>
                  <td>{r.docs}{r.c.docs.some(d => d.internal) && <span className="tag amber" style={{ marginLeft: 6 }}>{r.c.docs.filter(d => d.internal).length} internal</span>}</td>
                  <td className="small">{day(r.up)}</td>
                  <td style={{ textAlign: 'right' }}><button className="btn ghost sm" onClick={() => setOpen(open === r.c.id ? null : r.c.id)}>{open === r.c.id ? 'Hide' : 'Files'}</button></td>
                </tr>
                {open === r.c.id && <tr><td colSpan={7} style={{ padding: 0 }}><Files c={r.c} onDelete={() => setDel(r.c)} /></td></tr>}
              </React.Fragment>)}
              {!shown.length && <tr><td colSpan={7} className="muted" style={{ padding: 28, textAlign: 'center' }}>{rows.length ? 'No shipment matches.' : <>Nothing waiting. Upload documents on <a href="#new">New trace</a>.</>}</td></tr>}
            </tbody>
          </table>
        </div>
        {pages > 1 && <div className="pager"><span className="small muted">Showing {page * PAGE + 1}–{Math.min(list.length, page * PAGE + PAGE)} of {list.length} · page {page + 1} of {pages}</span>
          <div className="row"><button className="btn ghost sm" disabled={!page} onClick={() => setPage(page - 1)}>← Previous</button><button className="btn ghost sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next →</button></div></div>}
        <div className={'fbar' + (sel.length ? ' has' : '')}>
          <span className="small">{sel.length > 1 ? `${sel.length} shipments ticked: they are traced together as one trace.` : 'Tick the shipment you want to trace. Tick more than one to trace them together.'}</span>
          <button className="btn" disabled={!sel.length} onClick={() => { onDismiss(); onRun(sel); }}>Run trace →</button>
        </div>
      </div>
      {del && <Modal title="Delete this shipment?" onClose={() => setDel(null)} footer={<><button className="btn ghost sm" onClick={() => setDel(null)}>Cancel</button><button className="btn sm" style={{ background: 'var(--red)' }} onClick={() => { onDelete(del.id); setSel(s => s.filter(x => x !== del.id)); setDel(null); }}>Delete</button></>}>
        <div className="sub">“{del.shipment ?? del.name}” and its {del.docs.length} documents are removed from this browser. Your original files are not affected.</div></Modal>}
    </>
  );
}

function Files({ c, onDelete }: { c: CaseMeta; onDelete: () => void }) {
  const tagOf = (d: Doc) => d.internal ? <span className="tag amber">Internal</span>
    : d.sameAs ? <span className="tag" title={d.note}>same as {c.docs.find(x => x.id === d.sameAs)?.name.match(/\.(\w+)$/)?.[1] ?? 'other'} copy</span>
    : d.status === 'empty' ? <span className="tag red">0 bytes</span>
    : d.status === 'skipped' && /^(Same file|Another copy)/.test(d.note ?? '') ? <span className="tag" title={d.note}>duplicate</span>
    : d.status === 'skipped' && d.partKind !== 'archive' ? <span className="tag" title={d.note}>not read</span>
    : d.status === 'unsupported' ? <span className="tag">not supported</span> : null;
  return (
    <div className="rowfiles">
      {c.docs.map(d => <div key={d.id} className="fl" style={{ paddingLeft: d.parentId ? 18 : 0 }}><Ext name={d.name} /><span className="grow">{d.path && <span className="muted">{d.path}/</span>}{d.name}</span>{tagOf(d)}<span className="small muted">{size(d.size)}</span></div>)}
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
        <span className="small muted">{c.tracedBefore ? `Most of these files were uploaded before, in ${c.tracedBefore}.` : `Filed ${new Date(c.uploadedAt ?? c.created).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${c.completedBy ? ' by ' + c.completedBy : ''}.`}</span>
        <button className="link" style={{ color: 'var(--red-d)' }} onClick={onDelete}>Delete shipment</button>
      </div>
    </div>
  );
}
