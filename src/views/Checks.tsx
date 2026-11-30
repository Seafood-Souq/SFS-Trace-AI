// Checks screen: findings grouped by what they are about, collapsed to one line, with actions:
// request the information, add it yourself (typed or as a file), or accept the point as it is.
import React, { useMemo, useRef, useState } from 'react';
import type { AiReview, CaseMeta, Finding, FindingCat, FindingState, Severity } from '../lib/types';
import { STAGE_LABEL } from '../lib/types';
import type { Model } from '../lib/engine';
import { findingKey } from '../lib/checks';
import { Ext, Sev, type PickedFile } from '../components/ui';

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const rank: Record<Severity, number> = { critical: 0, major: 1, minor: 2, info: 3, ok: 4 };

/** AI findings: document ids replaced by titles, and points the rules already raised left out. */
export function aiFindingsFor(ai: AiReview | undefined, rules: Finding[], m: Model): { list: Finding[]; dup: number } {
  const name = (id: string) => m.docs.get(id)?.extraction?.title ?? m.docs.get(id)?.name ?? 'a document';
  const clean = (s?: string) => (s ?? '').replace(/\s*\((?:doc(?:ument)?\s*(?:id)?:?\s*)?([0-9a-f-]{36})\)/gi, '').replace(UUID, id => name(id));
  const idsOf = (s: string) => new Set((s.toUpperCase().match(/\b[A-Z]{2,}[A-Z0-9/-]*\d{3,}[A-Z0-9]*\b|\b\d{5,}\b/g) ?? []));
  const topics: [string, RegExp][] = [['seal', /seal/i], ['receipt', /receipt|grn|received/i], ['pod', /\bpod\b|proof of delivery/i], ['bbe', /best.?before|bbe|sell.?by|expiry/i],
    ['qty', /quantit|cases|trays|units|disagree|gap|differ/i], ['mixed', /mixed|relabel|label/i], ['vessel', /vessel|ship|carrier/i], ['empty', /empty|0 bytes|missing file/i], ['lot', /lot code|not recorded/i], ['mass', /mass balance/i]];
  const topicOf = (s: string) => new Set(topics.filter(([, r]) => r.test(s)).map(([k]) => k));
  let dup = 0;
  const list: Finding[] = [];
  (ai?.findings ?? []).forEach((f, i) => {
    const text = `${f.title} ${f.detail}`;
    const ids = idsOf(text), tp = topicOf(f.title);
    const same = rules.some(r => {
      const rt = `${r.title} ${r.detail} ${(r.items ?? []).join(' ')}`;
      const rIds = idsOf(rt), rTp = topicOf(r.title);
      const sharedTopic = [...tp].some(x => rTp.has(x));
      return sharedTopic && ([...ids].some(x => rIds.has(x)) || (!ids.size && r.title.toLowerCase().split(' ').filter(w => w.length > 4 && f.title.toLowerCase().includes(w)).length >= 2));
    });
    if (same) { dup++; return; }
    list.push({
      id: 'ai' + i, key: 'ai:' + findingKey(f.title), sev: f.sev, title: clean(f.title), detail: clean(f.detail), impact: f.impact ? clean(f.impact) : undefined,
      docs: (f.docs ?? []).filter(d => m.docs.has(d)), source: 'ai', cat: 'ai',
      ask: f.ask_to && f.ask_question ? { to: f.ask_to, question: clean(f.ask_question) } : undefined,
    });
  });
  return { list, dup };
}

/** First sentence, short. */
const summaryOf = (f: Finding) => {
  const d = f.detail.replace(/\s+/g, ' ').trim();
  let first = d.match(/^(.{20,180}?[.;])\s/)?.[1] ?? d;
  const cut = first.endsWith(';') || first.length < d.length;
  first = first.replace(/[;,]\s*$/, '');
  if (first.length > 180) return first.slice(0, 177) + '…';
  return cut && !first.endsWith('.') ? first + ' …' : first;
};
/** Long "a; b; c" details become a list. */
const listOf = (f: Finding): { lead: string; items: string[] } => {
  if (f.items?.length) return { lead: f.detail, items: f.items };
  const parts = f.detail.split(/;\s+/);
  if (parts.length >= 3) return { lead: '', items: parts.map(p => p.replace(/\.$/, '')) };
  return { lead: f.detail, items: [] };
};

const SECTIONS: { cat: FindingCat; title: string; hint: string }[] = [
  { cat: 'break', title: 'Where the trace breaks', hint: 'Lot code lost, mixed pallets, links that do not match' },
  { cat: 'quantity', title: 'Quantities and stock', hint: 'Counts that do not reconcile between documents' },
  { cat: 'documents', title: 'Documents', hint: 'Files missing, empty or hard to read' },
  { cat: 'ai', title: 'Also spotted by the AI review', hint: 'Gemini cross-reading the linked documents' },
];

interface Act {
  onAsk: (a: { to: string; question: string }) => void;
  onAddInfo: (f: Finding, text: string, files: PickedFile[]) => void;
  setState: (key: string, s: FindingState | null) => void;
  openDoc: (id: string) => void;
}

export function ChecksTab({ findings, c, m, onReview, act, focus }: { findings: Finding[]; c: CaseMeta; m: Model; onReview: () => void; act: Act; focus?: string }) {
  const ai = useMemo(() => aiFindingsFor(c.aiReview, findings, m), [c.aiReview, findings, m]);
  const all = [...findings, ...ai.list];
  const states = c.findingStates ?? {};
  const open = all.filter(f => f.sev !== 'ok' && !states[f.key!]);
  const done = all.filter(f => f.sev !== 'ok' && states[f.key!]);
  const passed = all.filter(f => f.sev === 'ok');
  const [sev, setSev] = useState<Severity | 'all'>('all');
  const [showDone, setShowDone] = useState(false);
  const [showPassed, setShowPassed] = useState(false);
  const count = (s: Severity) => open.filter(f => f.sev === s).length;
  const shown = open.filter(f => sev === 'all' || f.sev === sev);
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="spread">
        <div className="chips">
          <button className={'tag click ' + (sev === 'all' ? 'dark' : '')} onClick={() => setSev('all')}>Open {open.length}</button>
          {(['critical', 'major', 'minor', 'info'] as Severity[]).filter(count).map(s => (
            <button key={s} className={'tag click ' + (sev === s ? 'dark' : s === 'critical' ? 'red' : s === 'major' ? 'amber' : '')} onClick={() => setSev(sev === s ? 'all' : s)}>{s[0].toUpperCase() + s.slice(1)} {count(s)}</button>
          ))}
          {done.length > 0 && <button className={'tag click ' + (showDone ? 'dark' : 'green')} onClick={() => setShowDone(!showDone)}>Dealt with {done.length}</button>}
          {passed.length > 0 && <button className={'tag click ' + (showPassed ? 'dark' : 'green')} onClick={() => setShowPassed(!showPassed)}>Passed {passed.length}</button>}
        </div>
        <div className="row">
          {c.aiReview && !c.aiReview.at && !c.aiReview.error ? <span className="small muted"><span className="spin" style={{ display: 'inline-block', verticalAlign: -3, marginRight: 6 }} />AI review running…</span>
            : <button className="btn ghost sm" onClick={onReview}>{c.aiReview?.at ? 'Run AI review again' : 'Run AI review'}</button>}
        </div>
      </div>
      {c.aiReview?.error && <div className="note red">AI review failed: {c.aiReview.error}</div>}

      {SECTIONS.map(sec => {
        const list = shown.filter(f => (f.cat ?? 'break') === sec.cat).sort((a, b) => rank[a.sev] - rank[b.sev]);
        if (!list.length) return null;
        return (
          <div key={sec.cat}>
            <div className="sechead"><b>{sec.title}</b><span className="muted small">{list.length} · {sec.hint}</span></div>
            <div className="card flist">{list.map(f => <FindingRow key={f.id} f={f} m={m} act={act} initiallyOpen={f.key === focus || (f.sev === 'critical' && list.length < 6)} />)}</div>
          </div>
        );
      })}
      {sec0(ai.dup)}
      {!open.length && <div className="card pad sub">{done.length ? 'Every point has been dealt with.' : 'No findings.'}</div>}

      {showDone && done.length > 0 && (
        <div>
          <div className="sechead"><b>Dealt with</b><span className="muted small">{done.length} · answered or accepted. Reopen to bring a point back.</span></div>
          <div className="card flist">{done.map(f => <FindingRow key={f.id} f={f} m={m} act={act} state={states[f.key!]} />)}</div>
        </div>
      )}
      {showPassed && (
        <div>
          <div className="sechead"><b>Passed checks</b></div>
          <div className="card flist">{passed.map(f => <div key={f.id} className="frow"><div className="fhead" style={{ cursor: 'default' }}><span className="sdot ok" /><div className="grow"><div className="ftitle">{f.title}</div>{f.detail && <div className="fsum">{f.detail}</div>}</div></div></div>)}</div>
        </div>
      )}
    </div>
  );
}
const sec0 = (dup: number) => dup ? <div className="small muted">{dup} AI review point{dup > 1 ? 's were' : ' was'} left out because the rule checks already cover {dup > 1 ? 'them' : 'it'}.</div> : null;

function FindingRow({ f, m, act, state, initiallyOpen }: { f: Finding; m: Model; act: Act; state?: FindingState; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(!!initiallyOpen);
  const [mode, setMode] = useState<'none' | 'add' | 'accept'>('none');
  const [all, setAll] = useState(false);
  const { lead, items } = listOf(f);
  const docName = (d: string) => (m.docs.get(d)?.extraction?.title ?? m.docs.get(d)?.name ?? d);
  return (
    <div className={'frow' + (open ? ' open' : '')}>
      <div className="fhead" onClick={() => setOpen(!open)}>
        <span className={'sdot ' + (state ? 'ok' : f.sev)} />
        <div className="grow">
          <div className="ftitle">{f.title}{f.source === 'ai' && <span className="ai" style={{ marginLeft: 8 }}>AI</span>}</div>
          {!open && <div className="fsum">{state ? <span style={{ color: 'var(--green-d)' }}>{state.status === 'answered' ? 'Information added' : 'Accepted'}{state.note ? ': ' + state.note.slice(0, 120) : ''}</span> : summaryOf(f)}</div>}
        </div>
        <div className="fmeta">
          {state ? <span className="tag green">{state.status === 'answered' ? 'Answered' : 'Accepted'}</span> : <Sev s={f.sev} />}
          {f.stage && <span className="tag hide-sm">{STAGE_LABEL[f.stage]}</span>}
          <span className="chev">{open ? '▴' : '▾'}</span>
        </div>
      </div>
      {open && (
        <div className="fbody">
          {lead && <p className="fd">{lead}</p>}
          {items.length > 0 && <ul className="flist-items">{(all ? items : items.slice(0, 6)).map((x, i) => <li key={i}>{x}</li>)}
            {items.length > 6 && <li className="more"><button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button></li>}</ul>}
          {f.impact && <div className="fi"><b>In a recall:</b> {f.impact}</div>}
          {f.docs.length > 0 && <div className="chips" style={{ marginTop: 10 }}><span className="small muted" style={{ fontWeight: 700 }}>Evidence:</span>{f.docs.slice(0, 5).map(d => <span key={d} className="tag click" onClick={() => act.openDoc(d)} title={docName(d)}>{docName(d).slice(0, 40)}</span>)}{f.docs.length > 5 && <span className="tag">+{f.docs.length - 5}</span>}</div>}
          {state && (
            <div className="note" style={{ marginTop: 12, background: 'var(--green-bg)', borderColor: 'var(--green-border)' }}>
              <b>{state.status === 'answered' ? 'Information added' : 'Accepted as it is'}</b>{state.by ? ` by ${state.by}` : ''} · {new Date(state.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              {state.note && <div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{state.note}</div>}
              {state.docIds?.length ? <div className="small muted" style={{ marginTop: 4 }}>Files added: {state.docIds.join(', ')}</div> : null}
            </div>
          )}
          {mode === 'add' && <AddInfo f={f} onCancel={() => setMode('none')} onSave={(text, files) => { act.onAddInfo(f, text, files); setMode('none'); }} />}
          {mode === 'accept' && <AcceptBox onCancel={() => setMode('none')} onSave={note => { act.setState(f.key!, { status: 'accepted', note, at: new Date().toISOString() }); setMode('none'); }} />}
          {mode === 'none' && (
            <div className="factions">
              {state ? <button className="btn ghost sm" onClick={() => act.setState(f.key!, null)}>Reopen</button> : <>
                <button className="btn sm" onClick={() => setMode('add')}>I have this information</button>
                {f.ask && <button className="btn ghost sm" onClick={() => act.onAsk(f.ask!)}>Request from {f.ask.to.length > 28 ? f.ask.to.slice(0, 26) + '…' : f.ask.to}</button>}
                <button className="btn ghost sm" onClick={() => setMode('accept')}>Accept as is</button>
              </>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AddInfo({ f, onCancel, onSave }: { f: Finding; onCancel: () => void; onSave: (text: string, files: PickedFile[]) => void }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="addinfo">
      <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>Add what you know</div>
      <div className="small muted" style={{ marginBottom: 8 }}>{f.ask?.question ? <>Asked: <i>{f.ask.question.split('\n')[0].slice(0, 200)}</i>. </> : null}Type it in your own words (quantities, pallet IDs, dates, where the stock went) and/or attach the document. It is read like any other document, linked into the trace, and the checks run again.</div>
      <textarea rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="e.g. Container CORU2436367 was received at Bretts on 12/11 under GRN 81234, 1,200 cases, seal FJ92121254." />
      <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
        <button className="btn ghost sm" onClick={() => input.current?.click()}>Attach files</button>
        {files.map((x, i) => <span key={i} className="tag"><Ext name={x.file.name} /> {x.file.name} <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button></span>)}
        <input ref={input} type="file" multiple hidden onChange={e => { setFiles([...files, ...[...(e.target.files ?? [])].map(file => ({ file, path: 'Added by you' }))]); e.target.value = ''; }} />
        <span className="grow" />
        <button className="btn ghost sm" onClick={onCancel}>Cancel</button>
        <button className="btn sm" disabled={!text.trim() && !files.length} onClick={() => onSave(text.trim(), files)}>Add to the trace</button>
      </div>
    </div>
  );
}

function AcceptBox({ onCancel, onSave }: { onCancel: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = useState('');
  return (
    <div className="addinfo">
      <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Accept this point as it is</div>
      <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Why (optional), e.g. Seal replaced by customs at Laem Chabang, re-seal note on file." />
      <div className="row" style={{ marginTop: 8, justifyContent: 'flex-end' }}>
        <button className="btn ghost sm" onClick={onCancel}>Cancel</button>
        <button className="btn sm" onClick={() => onSave(note.trim())}>Accept</button>
      </div>
    </div>
  );
}

/** Short list for the overview: one line per point, click to open it in Checks. */
export function AttentionList({ findings, states, onOpen }: { findings: Finding[]; states: Record<string, FindingState>; onOpen: (key: string) => void }) {
  const top = findings.filter(f => (f.sev === 'critical' || f.sev === 'major') && !states[f.key!]).sort((a, b) => rank[a.sev] - rank[b.sev]).slice(0, 6);
  if (!top.length) return <div className="sub">No critical or major points open.</div>;
  return (
    <div className="flist" style={{ border: 'none' }}>
      {top.map(f => (
        <div key={f.id} className="frow"><div className="fhead" onClick={() => onOpen(f.key!)} style={{ padding: '9px 4px' }}>
          <span className={'sdot ' + f.sev} />
          <div className="grow"><div className="ftitle">{f.title}{f.source === 'ai' && <span className="ai" style={{ marginLeft: 8 }}>AI</span>}</div><div className="fsum">{summaryOf(f)}</div></div>
          <span className="chev">›</span>
        </div></div>
      ))}
    </div>
  );
}
