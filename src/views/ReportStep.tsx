// Report: the supplier's own report checked claim by claim against the documents, then the WWF summary report
// (filled from the documents, editable) and the download, which closes the trace.
import React, { useState } from 'react';
import type { CaseMeta } from '../lib/types';
import type { TraceData } from '../lib/traceData';
import { buildReport, exportDocx, download } from '../lib/report';
import { eventsCsv } from '../lib/kevents';
import { alnum, fmtDate } from '../lib/normalize';

type F = 'attention' | 'differs' | 'notin' | 'missing' | 'matches' | 'all';
const LABEL: Record<string, [string, string]> = { matches: ['Matches', 'green'], differs: ['Differs', 'red'], not_in_evidence: ['Not in documents', 'amber'], missing_in_report: ['Not reported', 'red'] };

export function ReportStep({ c, d, update, showToast }: { c: CaseMeta; d: TraceData; update: (fn: (c: CaseMeta) => CaseMeta) => void; showToast: (s: string) => void }) {
  const [f, setF] = useState<F>('attention');
  const [q, setQ] = useState('');
  if (!d.t) return <div className="card pad sub">The report is filled once the lot is traced.</div>;
  const t = d.t, m = d.m;
  const fields = buildReport(c, m, t, d.rules, c.aiReview);
  const claims = c.docs.filter(x => x.extraction?.report_claims?.length);
  const rc = c.aiReview?.report_check ?? [];
  const set = (k: string, v: string) => update(x => ({ ...x, reportEdits: { ...(x.reportEdits ?? {}), [k]: v } }));
  const n = (s: string) => rc.filter(r => r.status === s).length;
  const chips: [F, string, number][] = [['attention', 'Needs attention', rc.filter(r => r.status !== 'matches').length], ['differs', 'Differs', n('differs')], ['notin', 'Not in documents', n('not_in_evidence')], ['missing', 'Not reported', n('missing_in_report')], ['matches', 'Matches', n('matches')], ['all', 'All', rc.length]];
  const shown = rc.filter(r => (f === 'all' || (f === 'attention' ? r.status !== 'matches' : f === 'differs' ? r.status === 'differs' : f === 'notin' ? r.status === 'not_in_evidence' : f === 'missing' ? r.status === 'missing_in_report' : r.status === 'matches'))
    && (!q || `${r.field} ${r.reported} ${r.evidence}`.toLowerCase().includes(q.toLowerCase())));
  const docx = async () => {
    const b = await exportDocx(`${c.name} · lot ${c.lot}`, fields, d.rules, c.aiReview);
    download(`Traceability summary report – ${c.lot.replace(/[^\w-]+/g, '_')}.docx`, b);
    update(x => ({ ...x, closedAt: x.closedAt ?? new Date().toISOString() }));
    showToast('Report downloaded. The trace is closed; it reopens if new documents arrive.');
  };
  const open = d.open.filter(x => x.sev !== 'info');
  return (
    <div className="stack">
      <div className="card">
        <div className="pad" style={{ paddingBottom: 10 }}>
          <div className="spread" style={{ alignItems: 'flex-start' }}>
            <div><h3 style={{ margin: 0 }}>Supplier's report compared with the documents</h3>
              <div className="sub">{claims.length ? `Each claim in ${claims.map(x => `${x.extraction!.issuer ? x.extraction!.issuer + "'s " : ''}${x.extraction!.title}${x.extraction!.document_date ? ' (' + fmtDate(x.extraction!.document_date) + ')' : ''}`).join(', ')}, checked against the ${c.docs.filter(x => x.status === 'done').length} documents.` : 'No traceability report from the supplier was found among the documents. The WWF report below is filled from the documents alone.'}</div></div>
            {rc.length > 0 && <input className="in" style={{ width: 200 }} placeholder="Search claims" value={q} onChange={e => setQ(e.target.value)} />}
          </div>
          {rc.length > 0 && <div className="claimtabs">{chips.filter(([k, , x]) => x || k === 'all' || k === 'attention').map(([k, l, x]) => <button key={k} className={'chip' + (f === k ? ' on' : '')} onClick={() => setF(k)}>{l} {x}</button>)}</div>}
        </div>
        {claims.length > 0 && (rc.length ? <div className="tablewrap"><table className="t">
          <thead><tr><th>Claim</th><th>Report states</th><th>Documents show</th><th>Result</th></tr></thead>
          <tbody>{shown.map((r, i) => <tr key={i}><td><b>{r.field}</b></td><td className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.reported || <span className="muted">Not stated</span>}</td>
            <td className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.evidence}{r.note && <div className="muted">{r.note}</div>}</td><td><span className={'tag ' + (LABEL[r.status]?.[1] ?? '')}>{LABEL[r.status]?.[0] ?? r.status}</span></td></tr>)}
            {!shown.length && <tr><td colSpan={4} className="muted" style={{ textAlign: 'center', padding: 20 }}>Nothing here.</td></tr>}</tbody>
        </table></div> : <div className="pad sub" style={{ paddingTop: 0 }}>{c.aiReview && !c.aiReview.at ? 'Checking the report against the documents…' : 'Run the AI review on the Summary step to compare each claim with the evidence.'}</div>)}
      </div>

      <div className="card pad report">
        <div className="spread"><div><b>Traceability summary report</b> <span className="sub">· WWF format, filled from the documents, editable</span></div>
          <div className="row">{c.reportEdits && Object.keys(c.reportEdits).length > 0 && <button className="link" onClick={() => update(x => ({ ...x, reportEdits: {} }))}>Reset to document values</button>}
            <span className="tag" title={open.map(x => x.title).join('\n')}>{open.length ? `${open.length} open issue${open.length > 1 ? 's' : ''} listed in the report` : 'No open issues'}</span></div></div>
        <div className="rgrid" style={{ marginTop: 12 }}>
          {fields.map(x => <React.Fragment key={x.key}>
            <div className="lab">{x.label}</div>
            <div className="field"><textarea rows={x.long ? Math.min(10, Math.max(2, x.value.split('\n').length + 1)) : 1} value={x.value} onChange={e => set(x.key, e.target.value)} /></div>
          </React.Fragment>)}
        </div>
      </div>

      <div className="card pad spread">
        <div><b>{c.closedAt ? 'Report downloaded' : 'Ready to download'}</b><div className="sub">{c.closedAt ? `Closed ${new Date(c.closedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. ` : ''}Download the report to send it. The trace is marked as closed and can be reopened if new documents arrive.</div></div>
        <div className="row">
          {c.closedAt && <button className="link" onClick={() => update(x => ({ ...x, closedAt: undefined }))}>Reopen</button>}
          <button className="btn ghost" onClick={() => window.print()}>Print / PDF</button>
          <button className="btn ghost" onClick={() => d.g && download(`${alnum(c.name)}_KDEs.csv`, '﻿' + eventsCsv(d.g.events, d.std, id => m.docs.get(id)?.extraction?.title ?? id), 'text/csv')}>KDE data (.csv)</button>
          <button className="btn" onClick={docx}>Download report (.docx)</button>
        </div>
      </div>
    </div>
  );
}
