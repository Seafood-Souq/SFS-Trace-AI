import React from 'react';
import type { Profile } from '../lib/types';
import { fmtDate } from '../lib/normalize';

export function Profiles({ profiles, setProfiles }: { profiles: Profile[]; setProfiles: (f: (p: Profile[]) => Profile[]) => void }) {
  const edit = (party: string, userNotes: string) => setProfiles(ps => ps.map(p => (p.party === party ? { ...p, userNotes } : p)));
  const del = (party: string) => setProfiles(ps => ps.filter(p => p.party !== party));
  return (
    <div className="page">
      <div className="h1">Supplier profiles</div>
      <div className="sub" style={{ marginBottom: 18, maxWidth: 820 }}>Built automatically from every trace: which documents each company sends, and how they write lot codes. Notes here are given to Gemini on every later upload, so a supplier who explains their lot code once is read correctly from then on.</div>
      {!profiles.length && <div className="card pad sub">No profiles yet. They appear after the first trace is read.</div>}
      <div className="stack">
        {profiles.map(p => (
          <div className="card pad" key={p.party}>
            <div className="spread"><div><b style={{ fontSize: 15 }}>{p.party}</b> <span className="chips" style={{ display: 'inline-flex', marginLeft: 8 }}>{p.roles.map(r => <span key={r} className="tag blue">{r}</span>)}</span></div>
              <div className="row small muted">Updated {fmtDate(p.updated.slice(0, 10))}<button className="link" onClick={() => del(p.party)}>Remove</button></div></div>
            <div className="facts" style={{ marginTop: 12 }}>
              <dl className="kv">
                <dt>Documents</dt><dd>{p.docTypes.map(d => d.replace(/_/g, ' ')).join(', ')}</dd>
                <dt>Lot examples</dt><dd className="mono">{p.lotExamples.join(', ') || '-'}</dd>
                <dt>Traces</dt><dd>{p.cases.join(', ')}</dd>
              </dl>
              <div>
                <div className="small muted" style={{ fontWeight: 700, marginBottom: 4 }}>LOT CODE FORMAT <span className="ai">AI</span></div>
                <div className="small" style={{ marginBottom: 8 }}>{p.lotNotes || <span className="muted">Not worked out yet.</span>}</div>
                <div className="field"><label>Your notes for this supplier</label>
                  <textarea rows={2} defaultValue={p.userNotes} onBlur={e => edit(p.party, e.target.value)} placeholder="e.g. Lot = letter for month + Julian day; container number used instead of lot in warehouse" /></div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
