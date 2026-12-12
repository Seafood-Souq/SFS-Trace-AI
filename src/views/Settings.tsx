import React from 'react';
import type { CaseMeta } from '../lib/types';
import type { Settings as S } from '../lib/store';
import { caseCost, fmtUsd } from '../lib/cost';
import { download } from '../lib/report';
import { fmtN } from '../lib/normalize';

export function Settings({ settings, setSettings, ai, auth, cases, onClear, onReread, onSignOut }: {
  settings: S; setSettings: (s: S) => void; ai: { ready: boolean; mock: boolean; model: string; lite?: string; thinking?: string } | null; auth: boolean; cases: CaseMeta[];
  onClear: () => void; onReread: (cid: string, ids: string[]) => void; onSignOut: () => void;
}) {
  const last = [...cases].filter(c => c.readStarted).sort((a, b) => (b.readStarted ?? '').localeCompare(a.readStarted ?? ''))[0];
  const k = last ? caseCost(last) : null;
  const mins = last?.readStarted && last.readFinished ? Math.max(1, Math.round((Date.parse(last.readFinished) - Date.parse(last.readStarted)) / 60000)) : null;
  const tokIn = last ? last.docs.reduce((a, d) => a + (d.usage?.input ?? 0), 0) : 0, tokOut = last ? last.docs.reduce((a, d) => a + (d.usage ? d.usage.output + d.usage.thinking : 0), 0) : 0;
  const flagged = last ? last.docs.filter(d => d.status === 'done' && d.extraction?.readable !== 'yes' && /lite/.test(d.model ?? '')) : [];
  const allCost = cases.reduce((a, c) => a + caseCost(c).usd, 0);
  const k2 = (n: number) => (n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <div className="h1">Profile and settings</div>
      <div className="card pad" style={{ marginTop: 16 }}>
        <b>Your profile</b>
        <div className="setgrid">
          <label><span className="lbl">Name</span><input className="in" value={settings.name} onChange={e => setSettings({ ...settings, name: e.target.value })} placeholder="Shown on reports as Completed by" /></label>
          <label><span className="lbl">Email</span><input className="in" type="email" value={settings.email ?? ''} onChange={e => setSettings({ ...settings, email: e.target.value })} /></label>
          <label><span className="lbl">Organisation</span><input className="in" value={settings.company ?? ''} onChange={e => setSettings({ ...settings, company: e.target.value })} placeholder="Shown to suppliers on request forms" /></label>
        </div>
        <div className="setgrid">
          <label><span className="lbl">Default commodity for new uploads</span><select className="in" value={settings.defaultStandard ?? 'auto'} onChange={e => setSettings({ ...settings, defaultStandard: e.target.value as any })}>
            <option value="auto">Detect from the documents</option><option value="gdst_wild">Seafood, wild-caught (GDST 1.2)</option><option value="gdst_farm">Seafood, farmed (GDST 1.2)</option><option value="fsma">Other food (FSMA 204)</option></select></label>
          <label><span className="lbl">Next trace number</span><input className="in" type="number" min={1} value={settings.nextId ?? 1} onChange={e => setSettings({ ...settings, nextId: Math.max(1, Number(e.target.value) || 1) })} /></label>
        </div>
        <label style={{ display: 'grid', gap: 5, marginTop: 12 }}><span className="lbl">Public address for supplier links (optional)</span>
          <input className="in mono" value={settings.publicUrl ?? ''} onChange={e => setSettings({ ...settings, publicUrl: e.target.value.trim() || undefined })} placeholder="e.g. https://sfs-trace.ai.studio" /></label>
        <div className="small muted" style={{ marginTop: 4 }}>Only needed when the published app has a second address (e.g. a custom ai.studio name) that you want in the links. It must point to this same app. Leave empty to use the address you are on.{/ais-dev-/.test(location.host) ? ' You are on AI Studio\'s private preview address now: send supplier requests from the published app.' : ''}</div>
        <div className="small muted" style={{ marginTop: 8 }}>Kept in this browser. Trace IDs use your organisation's initials, e.g. {((settings.company ?? '').replace(/\(.*?\)/g, '').split(/\s+/).filter(w => /^[A-Za-z]/.test(w)).map(w => w[0].toUpperCase()).join('').slice(0, 4) || 'SFS')}-{String(settings.nextId ?? 1).padStart(4, '0')}.</div>
        {auth && <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}><button className="btn ghost sm" onClick={onSignOut}>Sign out</button></div>}
      </div>
      <div className="card pad" style={{ marginTop: 14 }}>
        <b>Processing details</b>
        <div className="sub" style={{ marginTop: 6 }}>
          {!ai ? 'Checking SFS AI…' : !ai.ready ? <span style={{ color: 'var(--red-d)' }}>SFS AI key missing: add GEMINI_API_KEY in AI Studio Secrets.</span> : ai.mock ? 'SFS AI in test mode (stored answers)' : 'SFS AI connected: scans and handwriting with the full model, typed documents with the fast model.'}
        </div>
        {last && <div className="sub" style={{ marginTop: 4 }}>Last trace{last.traceId ? ` (${last.traceId})` : ''}: {mins ? `read in ${mins} min · ` : ''}{k2(tokIn)} in / {k2(tokOut)} out tokens{k && k.calls ? ` · ${fmtUsd(k.usd)} at list price` : ''}. All traces: {fmtUsd(allCost)}.</div>}
        <label className="row" style={{ marginTop: 10, alignItems: 'flex-start', flexWrap: 'nowrap' }}><input type="checkbox" style={{ marginTop: 3 }} checked={settings.autoReview !== false} onChange={e => setSettings({ ...settings, autoReview: e.target.checked })} />
          <span className="small"><b>Re-run the AI review automatically after edits</b><br /><span className="muted">When values are typed in or events added, the AI review and KDE check run again 2 minutes after the last edit (about $0.06–0.13 per re-run at list price). Off: a "Run again" button shows instead.</span></span></label>
        {last && <button className="btn ghost sm" style={{ marginTop: 10 }} disabled={!flagged.length} onClick={() => onReread(last.id, flagged.map(d => d.id))}>Re-read flagged documents (full model){flagged.length ? ` · ${flagged.length}` : ''}</button>}
      </div>
      <div className="card pad" style={{ marginTop: 14 }}>
        <b>Data</b>
        <div className="sub" style={{ marginTop: 4 }}>{cases.filter(c => c.status !== 'filed').length} traces and {cases.filter(c => c.status === 'filed').length} filed shipments, {fmtN(cases.reduce((a, c) => a + c.docs.length, 0))} documents, kept in this browser.</div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn ghost sm" disabled={!cases.length} onClick={() => download(`SFS_Trace_all_data_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(cases.map(c => ({ ...c, parts: c.parts.map(p => ({ ...p, sheets: undefined })) })), null, 2), 'application/json')}>Download raw data</button>
          <button className="btn ghost sm" style={{ color: 'var(--red-d)', borderColor: 'var(--red-border)' }} onClick={onClear}>Clear all data</button>
        </div>
      </div>
    </div>
  );
}
