// Timeline tab: the product's journey and the trace exercise, in date order, each line linked to its documents.
import React, { useMemo } from 'react';
import type { CaseMeta } from '../lib/types';
import type { Model, Trace } from '../lib/engine';
import { buildTimeline, fmtStamp, type TlEntry } from '../lib/timeline';
import { dateOnly, fmtDate } from '../lib/normalize';

export function TimelineTab({ c, m, t, openDoc }: { c: CaseMeta; m: Model; t: Trace; openDoc: (id: string) => void }) {
  const tl = useMemo(() => buildTimeline(c, m, t), [c, m, t]);
  const docName = (d: string) => m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d;
  const Entry = ({ e, stamp }: { e: TlEntry; stamp: (x: TlEntry) => string }) => (
    <div className={'tl-row ' + (e.level ?? 'ex')}>
      <div className="tl-when">{stamp(e)}{e.gapDays !== undefined && e.gapDays > 0 && <div className="tl-gap">+{e.gapDays} day{e.gapDays > 1 ? 's' : ''}</div>}</div>
      <div className="tl-dot" />
      <div className="tl-body">
        <div className="tl-title">{e.title}{e.level === 'shipment' && <span className="tag amber" style={{ marginLeft: 8 }}>container level</span>}{e.level === 'lot' && <span className="tag green" style={{ marginLeft: 8 }}>lot level</span>}</div>
        {e.detail.length > 0 && <div className="tl-detail">{e.detail.map((d, i) => <div key={i}>{d}</div>)}</div>}
        {e.flags.map((f, i) => <div key={i} className={'tl-flag ' + f.sev}>{f.sev === 'major' ? '⚠ ' : f.sev === 'minor' ? '• ' : ''}{f.text}</div>)}
        {e.docs.length > 0 && <div className="chips" style={{ marginTop: 6 }}>{e.docs.filter((d, i, a) => a.findIndex(x => docName(x) === docName(d)) === i).slice(0, 4).map(d => <span key={d} className="tag click" onClick={() => openDoc(d)} title={docName(d)}>{docName(d).slice(0, 38)}</span>)}{e.docs.length > 4 && <span className="tag">+{e.docs.length - 4}</span>}</div>}
      </div>
    </div>
  );
  const flagCount = [...tl.journey, ...tl.exercise].reduce((a, e) => a + e.flags.filter(f => f.sev !== 'info').length, 0);
  return (
    <div className="stack">
      <div className="sub" style={{ maxWidth: 820 }}>Built from the dates in the documents. Steps in the wrong order, documents dated before the event they record, and report dates before the request are flagged{flagCount ? <> (<b>{flagCount}</b> here)</> : ''}. Missing or unreadable dates show as gaps, not guesses.</div>
      {tl.durations.length > 0 && <div className="kpis" style={{ gridTemplateColumns: `repeat(${Math.min(5, tl.durations.length)}, 1fr)` }}>
        {tl.durations.map(d => <div key={d.label} className="kpi"><div className="v" style={d.flag ? { color: 'var(--amber)' } : undefined}>{d.value}</div><div className="l">{d.label}{d.flag && d.label.startsWith('Request') ? ' (target 4 hours)' : ''}</div></div>)}
      </div>}
      <div className="grid2" style={{ gridTemplateColumns: '1.2fr 1fr' }}>
        <div className="card pad">
          <h3>The product <span className="muted small" style={{ fontWeight: 600 }}>· from source to customer, lot {c.lot}</span></h3>
          {tl.journey.length ? <div className="tl">{tl.journey.map(e => <Entry key={e.id} e={e} stamp={x => fmtDate(dateOnly(x.from)) + (x.to ? ' – ' + fmtDate(dateOnly(x.to)) : '')} />)}</div>
            : <div className="sub">No dated records linked to the lot yet.</div>}
        </div>
        <div className="card pad">
          <h3>The trace exercise <span className="muted small" style={{ fontWeight: 600 }}>· request, replies, report</span></h3>
          {tl.exercise.length ? <div className="tl">{tl.exercise.map(e => <Entry key={e.id} e={e} stamp={x => fmtStamp(x.from)} />)}</div>
            : <div className="sub">Upload the request and reply emails (.msg / .eml) to see who asked for what and when, and how long the trace took.</div>}
        </div>
      </div>
    </div>
  );
}
