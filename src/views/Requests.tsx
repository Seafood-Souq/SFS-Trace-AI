// Requests: one smart form per supplier with only the items asked on Resolve. The form lives on this app's
// server (no login for the supplier); answers and files come back here and into the trace.
import React, { useEffect, useState } from 'react';
import type { CaseMeta, Profile, SupplierRequest } from '../lib/types';
import type { Settings } from '../lib/store';
import type { TraceData } from '../lib/traceData';
import { shortCo } from '../lib/traceData';
import type { RSection } from '../lib/resolve';
import { requestsFor, sendRequest, fetchRequest, fetchRequestFile, formLink as rawLink, isPrivatePreview, publicBase, previewForm } from '../lib/requests';
import { fmtDate } from '../lib/normalize';
import { Sev, copyText, type PickedFile } from '../components/ui';

interface P { c: CaseMeta; d: TraceData; secs: RSection[]; update: (fn: (c: CaseMeta) => CaseMeta) => void; settings: Settings; profiles: Profile[]; setProfiles: (f: (p: Profile[]) => Profile[]) => void; showToast: (s: string) => void; onAddFiles: (f: PickedFile[]) => void }
const pkey = (s: string) => s.toLowerCase().replace(/\b(ltd|limited|pvt|private|plc|inc|llc|co|company)\b\.?/g, '').replace(/[^a-z0-9]+/g, '').slice(0, 14);
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

export function Requests(p: P) {
  const { c, update } = p;
  const [srv, setSrv] = useState<string | null>(null);
  useEffect(() => { publicBase().then(setSrv); }, []);
  const base = p.settings.publicUrl || srv || undefined;
  const formLink = (t: string) => rawLink(t, base);
  const privateLink = isPrivatePreview(location.href);
  const reqs = requestsFor(c);
  const saveReq = (r: SupplierRequest) => update(x => ({ ...x, requests: [...(x.requests ?? []).filter(y => y.who !== r.who), r] }));
  // replies: check the server while a form is out
  const out = reqs.filter(r => r.token && (r.status === 'sent' || r.status === 'opened'));
  useEffect(() => {
    if (!out.length) return;
    let on = true;
    const tick = async () => {
      for (const r of out) {
        const s = await fetchRequest(r.token!).catch(() => null);
        if (!on || !s || s.status === r.status) continue;
        update(x => ({ ...x, requests: (x.requests ?? []).map(y => y.token === r.token ? { ...y, status: s.status, openedAt: s.openedAt, repliedAt: s.repliedAt, answers: s.answers.map(a => ({ id: a.id, text: a.text, files: s.files.filter(f => f.item === a.id).map(f => ({ name: f.name, size: f.size, index: f.index })) })), replyName: s.replyName, replyEmail: s.replyEmail } : y) }));
        if (s.status === 'replied') p.showToast(`${shortCo(r.who)} replied`);
      }
    };
    tick(); const i = setInterval(tick, 15000);
    return () => { on = false; clearInterval(i); };
  }, [out.map(r => r.token + r.status).join()]);

  return (
    <div>
      <div className="sub" style={{ marginBottom: 14 }}>One smart form link per supplier, with only the items you chose. No login, account or cost for them. Answers return to this trace and close the issues. Internal documents are never shared.</div>
      {privateLink && <div className="note amber" style={{ marginBottom: 14 }}><b>Send supplier requests from the published app, not this preview.</b> This is AI Studio's private preview address: anyone else is asked to sign in to Google before the page opens, and forms made here are kept on the preview server. Publish the app in AI Studio (Publish, top right) and work from its public address; the smart form there needs no password or sign-in.</div>}
      {!reqs.length ? (
        <div className="card pad" style={{ textAlign: 'center' }}><h3>No requests yet</h3><p className="sub" style={{ margin: '6px 0 12px' }}>On the Resolve step, choose "Ask" on a field to add it to that supplier's request.</p><a className="btn ghost" href={`#trace/${c.id}/resolve`}>Go to Resolve</a></div>
      ) : <div className="rq">{reqs.map(r => <Card key={r.who} r={r} {...p} save={saveReq} formLink={formLink} />)}</div>}
      <div className="spread" style={{ marginTop: 20 }}>
        <a className="btn ghost" href={`#trace/${c.id}/resolve`}>← Back to Resolve</a>
        <a className="btn" href={`#trace/${c.id}/report`}>Continue to report →</a>
      </div>
    </div>
  );
}

function Card({ r, c, d, secs, update, settings, profiles, setProfiles, showToast, onAddFiles, save, formLink }: P & { r: SupplierRequest; save: (r: SupplierRequest) => void; formLink: (t: string) => string }) {
  const prof = profiles.find(x => pkey(x.party) === pkey(r.who));
  const [to, setTo] = useState(r.contact ?? prof?.contact ?? '');
  const [replyBy, setReplyBy] = useState(r.replyBy ?? plusDays(5));
  const [msg, setMsg] = useState(r.message ?? '');
  const [busy, setBusy] = useState('');
  const draft = r.status === 'draft';
  const from = settings.company || 'Your customer';
  const setQ = (id: string, question: string) => update(x => x.asks?.[id] ? ({ ...x, asks: { ...x.asks, [id]: { ...x.asks[id], question } } }) : x);
  const drop = (id: string) => update(x => { const a = { ...(x.asks ?? {}) }; delete a[id]; return { ...x, asks: a }; });
  const keepContact = (email: string) => { if (!email) return; setProfiles(ps => ps.some(x => pkey(x.party) === pkey(r.who)) ? ps.map(x => pkey(x.party) === pkey(r.who) ? { ...x, contact: email } : x) : [...ps, { party: r.who, roles: [], docTypes: [], lotExamples: [], lotNotes: '', userNotes: '', cases: [c.name], updated: new Date().toISOString(), contact: email }]); };
  const send = async (mode: 'link' | 'email' | 'preview') => {
    setBusy('Creating the form…');
    try {
      const items = r.items.map(i => ({ ...i, question: c.asks?.[i.id]?.question ?? i.question }));
      const res = await sendRequest(c, { ...r, items, replyBy, message: msg }, from, d.product);
      const now = new Date().toISOString();
      const next: SupplierRequest = { ...r, items, token: res.token, contact: to || undefined, replyBy, message: msg || undefined, status: mode === 'preview' && draft ? 'draft' : r.status === 'draft' ? 'sent' : r.status, sentAt: mode === 'preview' ? r.sentAt : r.sentAt ?? now };
      save(next); keepContact(to);
      const link = formLink(res.token);
      if (mode === 'link') { copyText(link); showToast('Link copied. Paste it into your message to ' + shortCo(r.who)); }
      if (mode === 'email') { location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(`Information needed for lot ${c.lot}`)}&body=${encodeURIComponent(`Hello,\n\n${msg ? msg + '\n\n' : ''}For our traceability check on lot ${c.lot}${d.product ? ` (${d.product})` : ''} we need ${items.length} item${items.length > 1 ? 's' : ''} from you. Please answer here, no login needed:\n${link}\n\n${replyBy ? `Please reply by ${fmtDate(replyBy)}.\n\n` : ''}Thank you,\n${settings.name || ''}\n${from}`)}`; }
      if (mode === 'preview') previewForm(res.token);
    } catch (e: any) { showToast(String(e?.message ?? e)); } finally { setBusy(''); }
  };
  // bring the answers into the trace: a text record of the reply, the files, and the asks marked answered
  const apply = async () => {
    setBusy('Adding the answers…');
    try {
      const rows = secs.flatMap(s => s.rows);
      const lines = r.items.map((i, n) => `${n + 1}. ${i.question}\nAnswer: ${r.answers?.find(a => a.id === i.id)?.text || '(no answer typed)'}`);
      const body = `Reply from ${r.who}${r.replyName ? ' (' + r.replyName + (r.replyEmail ? ', ' + r.replyEmail : '') + ')' : ''} received ${new Date(r.repliedAt ?? Date.now()).toLocaleString('en-GB')} through the SFS Trace form, for the trace of lot ${c.lot}.\n\n${lines.join('\n\n')}\n`;
      const files: PickedFile[] = [{ file: new File([body], `Supplier reply - ${shortCo(r.who)}.txt`, { type: 'text/plain' }), path: 'Supplier replies' }];
      for (const a of r.answers ?? []) for (const f of a.files ?? []) files.push({ file: await fetchRequestFile(r.token!, f.index, f.name), path: 'Supplier replies' });
      onAddFiles(files);
      const now = new Date().toISOString();
      update(x => {
        const asks = { ...(x.asks ?? {}) }, fs = { ...(x.findingStates ?? {}) }, dec = { ...(x.kdeDecisions ?? {}) };
        for (const i of r.items) {
          const text = r.answers?.find(a => a.id === i.id)?.text?.trim();
          const nfiles = r.answers?.find(a => a.id === i.id)?.files?.length ?? 0;
          if (!text && !nfiles) continue;
          if (asks[i.id]) asks[i.id] = { ...asks[i.id], answer: text || `${nfiles} file${nfiles > 1 ? 's' : ''} sent`, answeredAt: now };
          const row = rows.find(rw => rw.id === i.id);
          if (row?.kind === 'issue' && row.f?.key) fs[row.f.key] = { status: 'answered', note: text, by: r.replyName ?? r.who, at: now };
          // a short typed value fills the field directly; longer answers are read from the reply document
          if (row && (row.kind === 'kde' || row.kind === 'fact') && row.decKey && text && text.length <= 60 && !/\n/.test(text)) dec[row.decKey] = { value: text, by: `${r.who} (form)`, at: now };
        }
        return { ...x, asks, findingStates: fs, kdeDecisions: dec, requests: (x.requests ?? []).map(y => y.who === r.who ? { ...y, applied: true } : y) };
      });
      showToast('Answers added. The reply is read and the trace updates.');
    } catch (e: any) { showToast(String(e?.message ?? e)); } finally { setBusy(''); }
  };
  const tag = r.status === 'replied' ? <span className="tag green">Replied{r.repliedAt ? ' ' + fmtDate(r.repliedAt.slice(0, 10)) : ''}</span> : r.status === 'opened' ? <span className="tag blue">Opened · waiting</span> : r.status === 'sent' ? <span className="tag amber">Sent · waiting</span> : <span className="tag">{r.items.length} item{r.items.length > 1 ? 's' : ''}</span>;
  return (
    <div className="card pad reqcard">
      <div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ fontSize: 15, margin: 0 }}>{r.who}</h3>{tag}</div>
      {r.items.map(i => {
        const ans = r.answers?.find(a => a.id === i.id);
        return <div key={i.id} className="qi"><Sev s={(i.sev as any) ?? 'minor'} />
          <div style={{ flex: 1 }}>
            {draft ? <textarea className="in" rows={2} style={{ fontSize: 13 }} value={c.asks?.[i.id]?.question ?? i.question} onChange={e => setQ(i.id, e.target.value)} /> : <div className="small">{i.question}</div>}
            {ans && !!(ans.text || ans.files?.length) && <div className="note green" style={{ marginTop: 6 }}>{ans.text && <div style={{ whiteSpace: 'pre-wrap' }}>{ans.text}</div>}{ans.files?.map(f => <div key={f.index} className="small">📎 {f.name}</div>)}</div>}
          </div>
          {draft && <button className="link" aria-label="Remove from the request" onClick={() => drop(i.id)}>×</button>}
        </div>;
      })}
      <div className="fg">
        <label><span className="lbl">Send to</span><input className="in" type="email" value={to} onChange={e => setTo(e.target.value)} onBlur={() => keepContact(to)} placeholder="contact email" /></label>
        <label><span className="lbl">Reply by</span><input className="in" type="date" value={replyBy} onChange={e => setReplyBy(e.target.value)} /></label>
      </div>
      <label style={{ display: 'grid', gap: 5, marginTop: 12 }}><span className="lbl">Message (optional)</span><textarea className="in" rows={2} value={msg} onChange={e => setMsg(e.target.value)} placeholder="A line of context for the supplier" /></label>
      {r.token && <label style={{ display: 'grid', gap: 5, marginTop: 12 }}><span className="lbl">Smart form link</span><div className="row" style={{ flexWrap: 'nowrap' }}><input className="in mono" readOnly value={formLink(r.token)} /><button className="btn ghost sm" onClick={() => { copyText(formLink(r.token!)); showToast('Link copied'); }}>Copy</button></div></label>}
      {r.status === 'replied' && <div className="note green" style={{ marginTop: 12 }}>{r.replyName ? `${r.replyName}${r.replyEmail ? ' (' + r.replyEmail + ')' : ''} answered` : 'Answered'}. {r.applied ? 'The answers are in the trace.' : 'Add the answers to the trace: the reply and its files are read like any document.'}</div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
        {busy && <span className="small muted">{busy}</span>}
        <button className="btn ghost sm" disabled={!!busy} onClick={() => r.token ? previewForm(r.token) : send('preview')}>Preview</button>
        {r.status === 'replied' ? <button className="btn sm" disabled={!!busy || r.applied} onClick={apply}>{r.applied ? 'Added to the trace' : 'Add answers to the trace'}</button> : <>
          <button className="btn ghost sm" disabled={!!busy} onClick={() => send('link')}>{draft ? 'Copy link' : 'Update and copy link'}</button>
          <button className="btn sm" disabled={!!busy} onClick={() => send('email')}>{draft ? 'Send by email' : 'Email again'}</button></>}
      </div>
    </div>
  );
}
