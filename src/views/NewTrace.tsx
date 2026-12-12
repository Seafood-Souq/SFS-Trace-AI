import React, { useState } from 'react';
import type { CaseMeta } from '../lib/types';
import type { Settings } from '../lib/store';
import { DropZone, Ext, size, type PickedFile } from '../components/ui';
import { defaultShipmentName, isInternal } from '../lib/filing';

export interface NewTraceInput { shipment: string; name: string; lot: string; aliases: string[]; bbe: string; direction: CaseMeta['direction']; standard: NonNullable<CaseMeta['standard']>; requestedAt: string; files: PickedFile[] }
/** What the last upload became, for the confirmation note on Uploaded documents. */
export interface FiledNote { id: string; name: string; files: number; docs: number; internal: number; sameFormat: number; copies: number; before?: string }

export function NewTrace({ onCreate, aiReady, settings, setSettings }: {
  onCreate: (i: NewTraceInput, p: (s: string) => void, run: boolean) => Promise<void>; aiReady: boolean;
  settings: Settings; setSettings: (s: Settings) => void;
}) {
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [shipment, setShipment] = useState(''); const [shipTouched, setShipTouched] = useState(false);
  const [name, setName] = useState(''); const [lot, setLot] = useState(''); const [aliases, setAliases] = useState('');
  const [bbe, setBbe] = useState(''); const [direction, setDirection] = useState<CaseMeta['direction']>('both');
  const [standard, setStandard] = useState<NonNullable<CaseMeta['standard']>>(settings.defaultStandard ?? 'auto'); const [requestedAt, setRequestedAt] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const add = (f: PickedFile[]) => setFiles(cur => {
    const next = [...cur, ...f.filter(x => !cur.some(y => y.file.name === x.file.name && y.file.size === x.file.size && y.path === x.path))];
    if (!shipTouched) setShipment(defaultShipmentName(next));
    return next;
  });
  const total = files.reduce((a, f) => a + f.file.size, 0);
  const folders = [...files.reduce((m, f) => (f.path ? m.set(f.path, (m.get(f.path) ?? 0) + 1) : m), new Map<string, number>())].sort((a, b) => a[0].localeCompare(b[0]));
  const internal = files.filter(f => isInternal(f.path)).length;
  const go = async (run: boolean) => {
    setErr(''); setBusy('Starting…');
    try { await onCreate({ shipment: shipment.trim() || defaultShipmentName(files), name: name.trim(), lot, aliases: aliases.split(',').map(s => s.trim()).filter(Boolean), bbe, direction, standard, requestedAt: requestedAt ? new Date(requestedAt).toISOString() : '', files }, setBusy, run); }
    catch (e: any) { setErr(String(e?.message ?? e)); setBusy(''); }
  };
  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="h1">New trace</div>
      <div className="sub" style={{ margin: '4px 0 18px' }}>Drop everything you have for this trace: emails with attachments, packing lists, bills of lading, goods receipts, warehouse exports, PODs, factory records, catch certificates, handwritten scans. Nothing needs to be renamed or reformatted.</div>
      {!aiReady && <div className="note red" style={{ marginBottom: 14 }}><b>SFS AI is not connected.</b> Files can be uploaded and filed now; add <span className="mono">GEMINI_API_KEY</span> in AI Studio → Secrets before you run the trace.</div>}
      <DropZone onFiles={add} />
      {files.length > 0 && (
        <div className="card pad" style={{ marginTop: 14 }}>
          <label style={{ display: 'grid', gap: 5 }}><span className="lbl">Shipment name</span>
            <input className="in" value={shipment} onChange={e => { setShipment(e.target.value); setShipTouched(true); }} placeholder="e.g. MSNU1545659 or the folder name" /></label>
          <div className="small muted" style={{ marginTop: 5 }}>Files are filed under this name in Traces › Uploaded documents. Taken from the folder or file name unless you change it.</div>
          <div className="spread" style={{ marginTop: 14 }}><b>{files.length} file{files.length > 1 ? 's' : ''} · {size(total)}{folders.length > 0 ? ` · ${folders.length} folder${folders.length > 1 ? 's' : ''}` : ''}</b><button className="link" onClick={() => { setFiles([]); if (!shipTouched) setShipment(''); }}>Clear</button></div>
          {internal > 0 && <div className="note amber" style={{ marginTop: 8 }}><b>{internal} file{internal > 1 ? 's' : ''} in a “Do not send” folder.</b> They are read for the trace and tagged Internal: never shared with a supplier or attached to a request.</div>}
          {folders.length > 1 && <div className="chips" style={{ marginTop: 8 }}>{folders.map(([f, n]) => <span key={f} className={'tag' + (isInternal(f) ? ' amber' : '')}>{f} ({n}){isInternal(f) ? ' · internal' : ''} <button className="link" style={{ fontSize: 11 }} onClick={() => setFiles(files.filter(x => x.path !== f && !x.path.startsWith(f + '/')))} title="Leave this folder out">✕</button></span>)}</div>}
          <div className="filelist">
            {files.map((f, i) => (
              <div className="fileitem" key={i}><Ext name={f.file.name} /><div className="grow">{f.path && <span className="muted">{f.path}/</span>}{f.file.name}{isInternal(f.path) && <span className="tag amber" style={{ marginLeft: 6 }}>Internal</span>}</div>
                <span className="muted small">{f.file.size ? size(f.file.size) : <span style={{ color: 'var(--red-d)' }}>0 bytes</span>}</span>
                <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button></div>
            ))}
          </div>
        </div>
      )}
      <div className="card pad" style={{ marginTop: 16 }}>
        <div><b>What to trace</b> <span className="sub">· optional, saved with the documents and used when you run the trace. Left blank, it is read from the documents.</span></div>
        <div className="ngrid">
          <label><span className="lbl">Trace name</span><input className="in" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Mock recall – white sauce LQ166" /></label>
          <label><span className="lbl">Lot / batch code</span><input className="in" value={lot} onChange={e => setLot(e.target.value)} placeholder="e.g. LQ166-19:36I0364L" /></label>
          <label><span className="lbl">Other ways the lot is written</span><input className="in" value={aliases} onChange={e => setAliases(e.target.value)} placeholder="comma separated, e.g. Q166" /><span className="small muted">Factory short codes vs label codes. Usually found automatically.</span></label>
          <label><span className="lbl">Best-before</span><input className="in" value={bbe} onChange={e => setBbe(e.target.value)} placeholder="e.g. JUN 2028" /></label>
          <label><span className="lbl">Direction</span><select className="in" value={direction} onChange={e => setDirection(e.target.value as any)}>
            <option value="both">Both ways (default)</option><option value="backward">Back to the source</option><option value="forward">Forward to customers</option></select></label>
          <label><span className="lbl">Clock start (request received)</span><input className="in" type="datetime-local" value={requestedAt} onChange={e => setRequestedAt(e.target.value)} /><span className="small muted">Taken from the request email if left blank.</span></label>
          <label><span className="lbl">Commodity</span><select className="in" value={standard} onChange={e => setStandard(e.target.value as any)}>
            <option value="auto">Detect from the documents (default)</option><option value="gdst_wild">Seafood, wild-caught (GDST 1.2)</option>
            <option value="gdst_farm">Seafood, farmed (GDST 1.2)</option><option value="fsma">Other food (FSMA 204)</option></select></label>
          <label><span className="lbl">Your name (for the report)</span><input className="in" value={settings.name} onChange={e => setSettings({ ...settings, name: e.target.value })} placeholder="Completed by" /></label>
        </div>
      </div>
      {err && <div className="note red" style={{ marginTop: 12 }}>{err}</div>}
      <div className="spread" style={{ marginTop: 18 }}>
        <div className="sub" style={{ maxWidth: 520 }}>{busy || <><b style={{ color: 'var(--ink)' }}>Upload and file</b> keeps the files under Traces › Uploaded documents, unread, until you run a trace. <b style={{ color: 'var(--ink)' }}>Upload and run trace</b> starts reading straight away.</>}</div>
        <div className="row" style={{ flexWrap: 'nowrap', marginLeft: 'auto' }}>
          {busy ? <span className="btn" aria-busy="true"><span className="spin" style={{ borderColor: 'rgba(255,255,255,.4)', borderTopColor: '#fff' }} />Uploading…</span> : <>
            <button className="btn ghost" disabled={!files.length} onClick={() => go(false)}>Upload and file</button>
            <button className="btn" disabled={!files.length || !aiReady} title={aiReady ? undefined : 'Connect SFS AI first, or upload and file for now'} onClick={() => go(true)}>Upload and run trace →</button></>}
        </div>
      </div>
    </div>
  );
}
