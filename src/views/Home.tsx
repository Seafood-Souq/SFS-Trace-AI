import React, { useMemo, useState } from 'react';
import type { CaseMeta } from '../lib/types';
import { buildModel, runTrace } from '../lib/engine';
import { runChecks } from '../lib/checks';
import { fmtDate } from '../lib/normalize';
import { stdFor } from '../lib/standards';
import { caseCost, fmtUsd } from '../lib/cost';

export function Home({ cases, open, onNew }: { cases: CaseMeta[]; open: (id: string) => void; onNew: () => void }) {
  const [q, setQ] = useState('');
  const rows = useMemo(() => cases.map(c => {
    let crit = 0, maj = 0, product = '', commodity = '';
    if (c.lot && c.docs.some(d => d.status === 'done')) {
      try { const m = buildModel(c); const t = runTrace(m, c.lot, c.aliases); const f = runChecks(c, m, t); crit = f.filter(x => x.sev === 'critical').length; maj = f.filter(x => x.sev === 'major').length; product = t.product ?? ''; const sd = stdFor(c, m, t); commodity = sd.id === 'fsma' ? 'Other food' : sd.id === 'gdst_farm' ? 'Seafood, farmed' : 'Seafood'; } catch { /* ignore */ }
    }
    const cost = caseCost(c);
    const done = c.docs.filter(d => d.status === 'done').length, total = c.docs.filter(d => !['skipped'].includes(d.status)).length;
    return { c, crit, maj, product, commodity, cost, done, total };
  }), [cases]);
  const shown = rows.filter(r => !q || (r.c.name + ' ' + r.c.lot + ' ' + r.product).toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="spread" style={{ marginBottom: 16 }}>
        <div><div className="h1">Traces</div><div className="sub">Each trace is a set of documents read by AI and linked by lot, pallet, container and order.{(() => { const n = rows.filter(r => r.cost.calls); if (!n.length) return null; const tot = n.reduce((a, r) => a + r.cost.usd, 0); return <> AI cost so far: <b>{fmtUsd(tot)}</b> for {n.length} trace{n.length > 1 ? 's' : ''} (average {fmtUsd(tot / n.length)}).</>; })()}</div></div>
        <div className="row"><input className="searchbox" placeholder="Search name, lot or product" value={q} onChange={e => setQ(e.target.value)} /><button className="btn" onClick={onNew}>New trace</button></div>
      </div>
      <div className="card tablewrap">
        <table className="t">
          <thead><tr><th>Trace</th><th>Lot</th><th>Product</th><th>Documents</th><th>Checks</th><th className="num" title="Gemini at list price">AI cost</th><th>Created</th><th /></tr></thead>
          <tbody>
            {shown.map(({ c, crit, maj, product, commodity, cost, done, total }) => (
              <tr key={c.id} className="click" onClick={() => open(c.id)}>
                <td><b>{c.name}</b>{c.status === 'processing' && <div className="small muted">Reading documents…</div>}</td>
                <td className="mono">{c.lot || <span className="muted">not set</span>}</td>
                <td>{product}{commodity && <div><span className={'tag ' + (commodity.startsWith('Seafood') ? 'blue' : '')} style={{ fontSize: 10.5 }}>{commodity}</span></div>}</td>
                <td>{done} of {total} read</td>
                <td><div className="chips">{crit > 0 && <span className="tag red">{crit} critical</span>}{maj > 0 && <span className="tag amber">{maj} major</span>}{!crit && !maj && done > 0 && <span className="tag green">no major issues</span>}</div></td>
                <td className="num">{cost.calls ? fmtUsd(cost.usd) : <span className="muted">–</span>}</td>
                <td className="muted">{fmtDate(c.created.slice(0, 10))}</td>
                <td><span className="link">Open →</span></td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="muted" style={{ padding: 28, textAlign: 'center' }}>No traces yet. Start one with your documents.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
