import React, { useState } from 'react';
import type { CaseMeta } from '../lib/types';
import { DropZone, Ext, size, type PickedFile } from '../components/ui';

export interface NewTraceInput { name: string; lot: string; aliases: string[]; bbe: string; direction: CaseMeta['direction']; standard: NonNullable<CaseMeta['standard']>; requestedAt: string; files: PickedFile[] }

export function NewTrace({ onCreate, aiReady, settings, setSettings }: {
  onCreate: (i: NewTraceInput, p: (s: string) => void) => Promise<void>; aiReady: boolean;
  settings: { name: string }; setSettings: (s: { name: string }) => void;
}) {
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [name, setName] = useState(''); const [lot, setLot] = useState(''); const [aliases, setAliases] = useState('');
  const [bbe, setBbe] = useState(''); const direction: CaseMeta['direction'] = 'both'; const [standard, setStandard] = useState<NonNullable<CaseMeta['standard']>>('auto'); const [requestedAt, setRequestedAt] = useState('');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const add = (f: PickedFile[]) => setFiles(cur => [...cur, ...f.filter(x => !cur.some(y => y.file.name === x.file.name && y.file.size === x.file.size && y.path === x.path))]);
  const total = files.reduce((a, f) => a + f.file.size, 0);
  const folders = [...files.reduce((m, f) => (f.path ? m.set(f.path, (m.get(f.path) ?? 0) + 1) : m), new Map<string, number>())].sort((a, b) => a[0].localeCompare(b[0]));
  const go = async () => {
    setErr(''); setBusy('Starting…');
    try { await onCreate({ name, lot, aliases: aliases.split(',').map(s => s.trim()).filter(Boolean), bbe, direction, standard, requestedAt: requestedAt ? new Date(requestedAt).toISOString() : '', files }, setBusy); }
    catch (e: any) { setErr(String(e?.message ?? e)); setBusy(''); }
  };
  return (
    <div className="page" style={{ maxWidth: 880 }}>
      <div className="h1" style={{ marginBottom: 4 }}>New trace</div>
      <div className="sub" style={{ marginBottom: 18 }}>Drop everything you have for this trace: emails with attachments, packing lists, bills of lading, goods receipts, warehouse exports, PODs, factory records, catch certificates, handwritten scans. Nothing needs to be renamed or reformatted.</div>
      {!aiReady && <div className="note red" style={{ marginBottom: 14 }}><b>Gemini is not connected.</b> Add <span className="mono">GEMINI_API_KEY</span> in AI Studio → Secrets, then reload. Documents cannot be read without it.</div>}
      <DropZone onFiles={add} />
      {files.length > 0 && (
        <>
          <div className="spread" style={{ marginTop: 14 }}><b>{files.length} file{files.length > 1 ? 's' : ''} · {size(total)}{folders.length > 0 ? ` · ${folders.length} folder${folders.length > 1 ? 's' : ''}` : ''}</b><button className="link" onClick={() => setFiles([])}>Clear</button></div>
          {folders.length > 1 && <div className="chips" style={{ marginTop: 8 }}>{folders.map(([f, n]) => <span key={f} className="tag">{f} ({n}) <button className="link" style={{ fontSize: 11 }} onClick={() => setFiles(files.filter(x => x.path !== f && !x.path.startsWith(f + '/')))} title="Leave this folder out">✕</button></span>)}</div>}
          <div className="filelist">
            {files.map((f, i) => (
              <div className="fileitem" key={i}><Ext name={f.file.name} /><div className="grow">{f.path && <span className="muted">{f.path}/</span>}{f.file.name}</div>
                <span className="muted small">{f.file.size ? size(f.file.size) : <span style={{ color: 'var(--red-d)' }}>0 bytes</span>}</span>
                <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button></div>
            ))}
          </div>
        </>
      )}
      <div className="card pad" style={{ marginTop: 18 }}>
        <h3>What to trace <span className="muted small" style={{ fontWeight: 600 }}>· optional: left blank, it is read from the request email or the documents</span></h3>
        <div className="form">
          <div className="field"><label>Trace name</label><input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Mock recall – white sauce LQ166" /></div>
          <div className="field"><label>Lot / batch code</label><input value={lot} onChange={e => setLot(e.target.value)} placeholder="e.g. LQ166-19:36I0364L" /></div>
          <div className="field"><label>Other ways the lot is written</label><input value={aliases} onChange={e => setAliases(e.target.value)} placeholder="comma separated, e.g. Q166" /><span className="hint">Factory short codes vs label codes. Usually found automatically.</span></div>
          <div className="field"><label>Best-before</label><input value={bbe} onChange={e => setBbe(e.target.value)} placeholder="e.g. JUN 2028" /></div>
          <div className="field"><label>Commodity</label>
            <select value={standard} onChange={e => setStandard(e.target.value as any)}>
              <option value="auto">Detect from the documents (default)</option>
              <option value="gdst_wild">Seafood, wild-caught (GDST 1.2)</option>
              <option value="gdst_farm">Seafood, farmed (GDST 1.2)</option>
              <option value="fsma">Other food (FSMA 204)</option>
            </select><span className="hint">Seafood traces have catch, landing and vessel data; other food does not.</span></div>
          <div className="field"><label>Clock start (request received)</label><input type="datetime-local" value={requestedAt} onChange={e => setRequestedAt(e.target.value)} /><span className="hint">Taken from the request email if left blank.</span></div>
          <div className="field"><label>Your name (for the report)</label><input value={settings.name} onChange={e => setSettings({ name: e.target.value })} placeholder="Completed by" /></div>
        </div>
      </div>
      {err && <div className="note red" style={{ marginTop: 12 }}>{err}</div>}
      <div className="spread" style={{ marginTop: 18 }}>
        <div className="sub">{busy || 'Files go to this app\'s server and to Gemini for reading. Nothing is sent anywhere else.'}</div>
        <button className="btn" disabled={!files.length || !!busy} onClick={go}>{busy ? <><span className="spin" style={{ borderColor: 'rgba(255,255,255,.4)', borderTopColor: '#fff' }} />Working…</> : 'Read and trace →'}</button>
      </div>
    </div>
  );
}
