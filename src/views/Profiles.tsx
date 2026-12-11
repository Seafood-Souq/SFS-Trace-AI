// Supplier profiles: created automatically the first time a company's documents are read (updateProfiles, unchanged).
// Quick checks the team can answer in one click; notes are given to the AI on every later upload.
import React, { useMemo, useState } from 'react';
import type { CaseMeta, Profile } from '../lib/types';
import { fmtDate } from '../lib/normalize';

const key = (s: string) => s.toLowerCase().replace(/\b(ltd|limited|nv|bv|plc|inc|llc|gmbh|sa|spa|pvt|private|co|company|complex|partnership)\b\.?/g, '').replace(/[^a-z0-9]+/g, '').slice(0, 14);
const firstWord = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)[0] ?? '';
const ROLE: Record<string, string> = { producer: 'processor', factory: 'factory', supplier: 'supplier', warehouse: 'cold store', carrier: 'carrier', customer: 'customer', brand_owner: 'brand owner', port: 'landing site', vessel: 'vessel' };
const ROLE_TAG: Record<string, string> = { processor: 'green', factory: 'green', 'landing site': 'blue', 'cold store': 'amber', supplier: 'blue' };
const NOT_CO = /\b(manager|director|officer|supervisor|assistant|asst|qa|head of|^male$)\b/i;

export function Profiles({ profiles, setProfiles, cases }: { profiles: Profile[]; setProfiles: (f: (p: Profile[]) => Profile[]) => void; cases: CaseMeta[] }) {
  const [q, setQ] = useState(''); const [role, setRole] = useState('all'); const [country, setCountry] = useState('');
  const edit = (party: string, p: Partial<Profile>) => setProfiles(ps => ps.map(x => (x.party === party ? { ...x, ...p } : x)));
  const del = (party: string) => setProfiles(ps => ps.filter(x => x.party !== party));
  const merge = (keep: string, drop: string) => setProfiles(ps => {
    const a = ps.find(x => x.party === keep), b = ps.find(x => x.party === drop); if (!a || !b) return ps;
    const u = <T,>(x: T[], y: T[]) => [...new Set([...x, ...y])];
    return ps.filter(x => x.party !== drop).map(x => x.party === keep ? { ...x, roles: u(a.roles, b.roles), docTypes: u(a.docTypes, b.docTypes), lotExamples: u(a.lotExamples, b.lotExamples).slice(0, 10), cases: u(a.cases, b.cases), lotNotes: [a.lotNotes, b.lotNotes].filter(Boolean).join(' ').slice(0, 600), userNotes: [a.userNotes, b.userNotes].filter(Boolean).join('\n'), contact: a.contact ?? b.contact } : x);
  });
  // facts from the documents behind each profile: country, documents, first trace
  const info = useMemo(() => {
    const out = new Map<string, { country?: string; docs: number; first?: CaseMeta; traces: CaseMeta[] }>();
    const sorted = [...cases].sort((a, b) => a.created.localeCompare(b.created));
    for (const p of profiles) {
      const k = key(p.party); let n = 0, ctry: string | undefined; const traces: CaseMeta[] = [];
      for (const c of sorted) {
        let hit = false;
        for (const d of c.docs) { const x = d.extraction; if (!x) continue; if (x.issuer && key(x.issuer) === k) { n++; hit = true; } const pt = x.parties?.find(y => key(y.name) === k && y.country); if (pt && !ctry) ctry = pt.country!; }
        if (hit || p.cases.includes(c.name)) traces.push(c);
      }
      out.set(p.party, { country: ctry, docs: n, first: traces[0], traces });
    }
    return out;
  }, [profiles, cases]);
  const shown = profiles.filter(p => !NOT_CO.test(p.party));
  const hidden = profiles.filter(p => NOT_CO.test(p.party));
  const twin = (p: Profile) => shown.find(o => o.party !== p.party && firstWord(o.party).length > 3 && firstWord(o.party) === firstWord(p.party) && !(p.notMerge ?? []).includes(o.party) && !(o.notMerge ?? []).includes(p.party));
  const check = (p: Profile): 'format' | 'merge' | 'contact' | null => p.lotNotes && p.formatOk === undefined ? 'format' : twin(p) ? 'merge' : !p.contact && p.roles.some(r => r !== 'customer') ? 'contact' : null;
  const roles = [...new Set(shown.flatMap(p => p.roles.map(r => ROLE[r] ?? r)))];
  const countries = [...new Set(shown.map(p => info.get(p.party)?.country).filter(Boolean) as string[])].sort();
  const needs = shown.filter(p => check(p));
  const list = shown.filter(p => (role === 'all' || (role === 'check' ? !!check(p) : p.roles.some(r => (ROLE[r] ?? r) === role)))
    && (!country || info.get(p.party)?.country === country)
    && (!q || `${p.party} ${p.lotExamples.join(' ')} ${p.docTypes.join(' ')}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="page">
      <div className="h1">Supplier profiles</div>
      <div className="sub" style={{ margin: '4px 0 16px', maxWidth: 1000 }}>A profile is created automatically the first time a company's documents arrive, with no setup and no invite. Each one records which documents the company sends and how it writes lot codes. Your notes are given to the AI on every later upload, so a supplier who explains their lot code once is read correctly from then on. Internal only; suppliers never need to register.</div>
      {!profiles.length ? <div className="card pad sub">No profiles yet. They appear after the first trace is read.</div> : <>
        <div className="card pad"><div className="row">
          <input className="in" style={{ width: 260 }} placeholder="Search company, lot or document" value={q} onChange={e => setQ(e.target.value)} />
          <span className="lbl">Role</span>
          <button className={'chip' + (role === 'all' ? ' on' : '')} onClick={() => setRole('all')}>All {shown.length}</button>
          {needs.length > 0 && <button className={'chip' + (role === 'check' ? ' on' : '')} onClick={() => setRole('check')}>Needs a check {needs.length}</button>}
          {roles.map(r => <button key={r} className={'chip' + (role === r ? ' on' : '')} onClick={() => setRole(r)}>{(r.charAt(0).toUpperCase() + r.slice(1)).replace(/y$/, 'ie')}s {shown.filter(p => p.roles.some(x => (ROLE[x] ?? x) === r)).length}</button>)}
          {countries.length > 0 && <select className="in" style={{ width: 'auto', marginLeft: 'auto' }} value={country} onChange={e => setCountry(e.target.value)}><option value="">Any country</option>{countries.map(x => <option key={x}>{x}</option>)}</select>}
        </div></div>
        {needs.length > 0 && <div className="qcheck"><span>{needs.length} quick check{needs.length > 1 ? 's' : ''} <span style={{ fontWeight: 500 }}>· confirming these improves every future trace.</span></span><button className="btn ghost sm" onClick={() => setRole(role === 'check' ? 'all' : 'check')}>{role === 'check' ? 'Show all' : 'Show only these'}</button></div>}
        <div className="stack" style={{ marginTop: 14 }}>
          {list.map(p => { const inf = info.get(p.party)!; const ck = check(p); const tw = twin(p); return (
            <div className="card pad" key={p.party}>
              <div className="pgrid">
                <div>
                  <div className="row"><b style={{ fontSize: 15 }}>{p.party}</b>{[...new Set(p.roles.map(r => ROLE[r] ?? r))].map(r => <span key={r} className={'tag ' + (ROLE_TAG[r] ?? '')}>{r}</span>)}</div>
                  <div className="kvx">
                    <span className="muted">Country</span><span>{inf.country ?? '–'}</span>
                    <span className="muted">Documents sent</span><span>{p.docTypes.map(d => d.replace(/_/g, ' ')).join(', ') || '–'}</span>
                    <span className="muted">Lot examples</span><span className="mono">{p.lotExamples.join(', ') || '–'}</span>
                    <span className="muted">Traces</span><span>{inf.traces.length ? inf.traces.map((c, i) => <React.Fragment key={c.id}>{i > 0 && ', '}<a href={`#trace/${c.id}/summary`}>{c.traceId ?? c.name}</a></React.Fragment>) : p.cases.join(', ')}</span>
                    <span className="muted">Added</span><span><span className="tag blue">Automatically</span> from {inf.first ? `${inf.first.traceId ? 'trace ' + inf.first.traceId : inf.first.name}, ${fmtDate(inf.first.created.slice(0, 10))}` : fmtDate(p.updated.slice(0, 10))}</span>
                    <span className="muted">Documents</span><span>{inf.docs ? `${inf.docs} document${inf.docs > 1 ? 's' : ''}` : '–'}{p.contact && <> · contact <span className="mono">{p.contact}</span></>}</span>
                  </div>
                </div>
                <div>
                  <div className="spread"><span className="lbl">Lot code format <span className="ai">AI</span>{p.formatOk === true && <span className="proto-ok"> · confirmed</span>}</span><button className="btn ghost sm" style={{ color: 'var(--red-d)', borderColor: 'var(--red-border)' }} onClick={() => del(p.party)}>Remove</button></div>
                  <div style={{ marginTop: 6 }}>{p.lotNotes || <span className="muted">Not worked out yet</span>}</div>
                  {ck === 'format' && <div className="qcheck"><span>Is this lot code format right?</span><span className="row"><button className="btn sm" onClick={() => edit(p.party, { formatOk: true })}>Yes</button><button className="btn ghost sm" onClick={() => edit(p.party, { formatOk: false, lotNotes: '' })}>No</button></span></div>}
                  {ck === 'merge' && tw && <div className="qcheck"><span>Same company as {tw.party}?</span><span className="row"><button className="btn sm" onClick={() => merge(tw.party, p.party)}>Yes, merge</button><button className="btn ghost sm" onClick={() => edit(p.party, { notMerge: [...(p.notMerge ?? []), tw.party] })}>No</button></span></div>}
                  {ck === 'contact' && <ContactCheck onSave={email => edit(p.party, { contact: email })} />}
                  <label style={{ display: 'grid', gap: 5, marginTop: 12 }}><span className="lbl">Your notes for this supplier · given to the AI</span>
                    <textarea className="in" rows={2} defaultValue={p.userNotes} onBlur={e => edit(p.party, { userNotes: e.target.value })} placeholder="e.g. Lot = letter for month + Julian day; container number used instead of lot in warehouse" /></label>
                </div>
              </div>
            </div>); })}
          {!list.length && <div className="card pad sub">No profile matches.</div>}
        </div>
        {hidden.length > 0 && <div className="small muted" style={{ marginTop: 10 }}>{hidden.length} entr{hidden.length > 1 ? 'ies' : 'y'} hidden as not companies: {hidden.map(h => `"${h.party}"`).join(', ')}. <button className="link small" onClick={() => setProfiles(ps => ps.filter(x => !NOT_CO.test(x.party)))}>Remove them</button></div>}
      </>}
    </div>
  );
}

function ContactCheck({ onSave }: { onSave: (email: string) => void }) {
  const [v, setV] = useState('');
  return <div className="qcheck"><span>Add a contact for requests</span><span className="row" style={{ flexWrap: 'nowrap' }}><input className="in" type="email" style={{ width: 170, padding: '5px 9px' }} placeholder="email" value={v} onChange={e => setV(e.target.value)} /><button className="btn sm" disabled={!/\S+@\S+\.\S+/.test(v)} onClick={() => onSave(v.trim())}>Save</button></span></div>;
}
