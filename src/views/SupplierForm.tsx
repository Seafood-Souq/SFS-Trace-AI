// The supplier's form: opened from the link in the request, no account or login. Answers and files go to the
// app's server and come back into the trace (Requests step).
import React, { useEffect, useRef, useState } from 'react';
import { publicGet, publicSubmit, publicUpload, type PublicRequest } from '../lib/requests';
import { fmtDate } from '../lib/normalize';

export function SupplierForm({ token, preview, onBack }: { token: string; preview: boolean; onBack?: () => void }) {
  const [r, setR] = useState<PublicRequest | null>(null);
  const [err, setErr] = useState('');
  const [ans, setAns] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(''); const [done, setDone] = useState(false);
  useEffect(() => { publicGet(token, preview).then(x => { setR(x); setAns(Object.fromEntries(x.answers.map(a => [a.id, a.text ?? '']))); setName(x.replyName ?? ''); }).catch(e => setErr(String(e?.message ?? e))); }, [token]);
  const send = async () => {
    if (!r) return;
    setErr('');
    try {
      const all = Object.entries(files).flatMap(([item, fs]) => fs.map(f => ({ item, f })));
      let i = 0;
      for (const { item, f } of all) { setBusy(`Sending file ${++i} of ${all.length}…`); await publicUpload(token, item, f); }
      setBusy('Sending answers…');
      await publicSubmit(token, { answers: r.items.map(q => ({ id: q.id, text: ans[q.id] ?? '' })), name, email });
      setDone(true);
    } catch (e: any) { setErr(String(e?.message ?? e)); } finally { setBusy(''); }
  };
  const any = r && (r.items.some(q => (ans[q.id] ?? '').trim()) || Object.values(files).some(f => f.length));
  return (
    <div>
      <div className="nav"><img className="logo" src="/sfs-logo.png" alt="SFS Technologies" /></div>
      <div className="formwrap">
        {onBack && <div className="small" style={{ marginBottom: 10 }}><a href="#" onClick={e => { e.preventDefault(); onBack(); }}>← Back to SFS Trace</a> <span className="muted">· previewing the supplier's view{preview ? ' (opening it here does not mark it as opened)' : ''}</span></div>}
        {err && !r && <div className="card pad"><h3>This link does not work</h3><p className="sub" style={{ marginTop: 6 }}>{err} Ask the sender for a new link.</p></div>}
        {r && done && <div className="card pad" style={{ textAlign: 'center' }}><h3 style={{ fontSize: 17 }}>Thank you</h3><p className="sub" style={{ marginTop: 6 }}>Your answers were sent to {r.from}. You can close this page.</p></div>}
        {r && !done && <>
          <div className="card pad">
            <div className="sub">Request from <b style={{ color: 'var(--ink)' }}>{r.from}</b> via SFS Trace</div>
            <div className="h1" style={{ marginTop: 4 }}>Information needed for lot {r.lot}</div>
            <div className="sub">{[r.product, r.replyBy && `please reply by ${fmtDate(r.replyBy)}`, 'no account or login needed'].filter(Boolean).join(' · ')}</div>
            {r.message && <p className="sub" style={{ marginTop: 10, color: 'var(--ink)', whiteSpace: 'pre-wrap' }}>{r.message}</p>}
            {r.status === 'replied' && <div className="note green" style={{ marginTop: 10 }}>You already replied{r.replyName ? ` as ${r.replyName}` : ''}. Sending again replaces your answers; files are added.</div>}
          </div>
          {r.items.map((q, n) => <Item key={q.id} n={n + 1} q={q} text={ans[q.id] ?? ''} setText={v => setAns(a => ({ ...a, [q.id]: v }))} files={files[q.id] ?? []} setFiles={f => setFiles(x => ({ ...x, [q.id]: f }))} />)}
          <div className="card pad" style={{ marginTop: 12 }}>
            <div className="fg" style={{ marginTop: 0 }}>
              <label><span className="lbl">Your name</span><input className="in" value={name} onChange={e => setName(e.target.value)} /></label>
              <label><span className="lbl">Email</span><input className="in" type="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
            </div>
            {err && <div className="note red" style={{ marginTop: 10 }}>{err}</div>}
            <button className="btn" style={{ width: '100%', marginTop: 14 }} disabled={!any || !!busy} onClick={send}>{busy || `Send to ${r.from}`}</button>
          </div>
        </>}
      </div>
    </div>
  );
}

function Item({ n, q, text, setText, files, setFiles }: { n: number; q: { id: string; question: string }; text: string; setText: (v: string) => void; files: File[]; setFiles: (f: File[]) => void }) {
  const inp = useRef<HTMLInputElement>(null);
  return (
    <div className="card pad" style={{ marginTop: 12 }}>
      <div className="formq"><span className="n">{n}</span>
        <div style={{ flex: 1 }}><b>{q.question}</b>
          <textarea className="in" rows={2} placeholder="Type your answer" style={{ marginTop: 10 }} value={text} onChange={e => setText(e.target.value)} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn ghost sm" onClick={() => inp.current?.click()}>Attach a file</button>
            {files.map((f, i) => <span key={i} className="tag">{f.name} <button className="x" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button></span>)}
          </div>
          <input ref={inp} type="file" multiple hidden onChange={e => { setFiles([...files, ...[...(e.target.files ?? [])]]); e.target.value = ''; }} />
        </div>
      </div>
    </div>
  );
}
