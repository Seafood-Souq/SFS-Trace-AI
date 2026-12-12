import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CaseMeta, Doc, Part, Profile } from './lib/types';
import { loadCases, saveCases, loadProfiles, saveProfiles, loadSettings, saveSettings, deleteFiles, clearAll } from './lib/store';
import { Modal } from './components/ui';
import { apiFetch, clearToken } from './lib/auth';
import { proposeSplit, splitCase, type SplitGroup } from './lib/split';
import { checkKdes, docsFor, extractOne, guessLot, health, hintsFor, readOrder, runReview, updateProfiles, uploadFile } from './lib/pipeline';
import { buildModel, runTrace } from './lib/engine';
import { runChecks } from './lib/checks';
import { reviewPayload } from './lib/report';
import { Traces } from './views/Traces';
import { NewTrace, type NewTraceInput, type FiledNote } from './views/NewTrace';
import { TraceView, type Step } from './views/TraceView';
import { Profiles } from './views/Profiles';
import { Settings } from './views/Settings';
import { applyFilingRules, nextTraceId, tracedBefore } from './lib/filing';
import { reviewSig, reviewStale, AUTO_REVIEW_MS } from './lib/traceData';

/** Pages by URL hash, so the browser back button and links work (and AI Studio's frame keeps its place). */
export type Route = { name: 'new' } | { name: 'traces'; tab: 'all' | 'files' } | { name: 'trace'; id: string; step: Step; doc?: string } | { name: 'suppliers' } | { name: 'settings' };
const STEPS: Step[] = ['summary', 'resolve', 'requests', 'report', 'documents', 'reading'];
export function parseRoute(h: string): Route | null {
  const [a, b, c, d] = h.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (a === 'new') return { name: 'new' };
  if (a === 'traces') return { name: 'traces', tab: 'all' };
  if (a === 'files') return { name: 'traces', tab: 'files' };
  if (a === 'suppliers') return { name: 'suppliers' };
  if (a === 'settings') return { name: 'settings' };
  if (a === 'trace' && b) return { name: 'trace', id: b, step: STEPS.includes(c as Step) ? (c as Step) : 'summary', doc: d || undefined };
  return null;
}
export const hrefOf = (r: Route) => r.name === 'traces' ? (r.tab === 'files' ? '#files' : '#traces') : r.name === 'trace' ? `#trace/${r.id}/${r.step}${r.doc ? '/' + encodeURIComponent(r.doc) : ''}` : '#' + r.name;
export const go = (r: Route) => { const h = hrefOf(r); if (location.hash !== h) location.hash = h; };
const CONCURRENCY = 5;

export default function App() {
  const [cases, setCases] = useState<CaseMeta[]>(() => loadCases());
  const [profiles, setProfiles] = useState<Profile[]>(() => loadProfiles());
  const [settings, setSettings] = useState(loadSettings);
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash) ?? (loadCases().length ? { name: 'traces', tab: 'all' } : { name: 'new' }));
  useEffect(() => { const f = () => { const r = parseRoute(location.hash); if (r) { setRoute(r); window.scrollTo({ top: 0 }); } }; window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  const setView = (r: Route) => go(r);
  const [filed, setFiled] = useState<FiledNote | null>(null);
  const [ai, setAi] = useState<{ ready: boolean; mock: boolean; model: string; lite?: string; thinking?: string } | null>(null);
  const casesRef = useRef(cases); casesRef.current = cases;
  const profilesRef = useRef(profiles); profilesRef.current = profiles;
  const running = useRef(new Map<string, AbortController>());
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => { const t = setTimeout(() => saveCases(cases), 300); return () => clearTimeout(t); }, [cases]);
  useEffect(() => saveProfiles(profiles), [profiles]);
  useEffect(() => saveSettings(settings), [settings]);
  const [auth, setAuth] = useState(false);
  useEffect(() => { health().then(h => { setAi(h.ai); setAuth(!!h.auth); }); const i = setInterval(() => health().then(h => setAi(h.ai)), 30000); return () => clearInterval(i); }, []);

  const update = useCallback((id: string, fn: (c: CaseMeta) => CaseMeta) => setCases(cs => cs.map(c => (c.id === id ? { ...fn(c), lastChange: new Date().toISOString() } : c))), []);
  const patchDoc = useCallback((cid: string, did: string, p: Partial<Doc>) => update(cid, c => ({ ...c, docs: c.docs.map(d => (d.id === did ? { ...d, ...p } : d)) })), [update]);

  /* ---- AI review after reading ---- */
  const review = useCallback(async (cid: string) => {
    const c = casesRef.current.find(x => x.id === cid); if (!c || !c.lot) return;
    update(cid, x => ({ ...x, aiReview: { ...(x.aiReview ?? { narrative: '', findings: [], report_check: [] }), at: '', error: undefined } as any }));
    try {
      const sig = reviewSig(c);
      const m = buildModel(c); const t = runTrace(m, c.lot, c.aliases); const f = runChecks(c, m, t);
      const r = await runReview(reviewPayload(c, m, t, f));
      update(cid, x => ({ ...x, aiReview: { ...r, sig } }));
      // then make sense of the KDEs per event (uses the lot aliases the review found)
      const c2 = casesRef.current.find(x => x.id === cid);
      if (c2) checkKdes(c2).then(k => update(cid, x => ({ ...x, kdeAi: k })), e => update(cid, x => ({ ...x, kdeAi: { at: new Date().toISOString(), sig: '', items: [], error: String(e?.message ?? e) } })));
    } catch (e: any) {
      update(cid, x => ({ ...x, aiReview: { at: new Date().toISOString(), narrative: '', findings: [], report_check: [], error: String(e?.message ?? e) } }));
    }
  }, [update]);

  /* ---- read every queued document with Gemini ---- */
  const process = useCallback(async (cid: string) => {
    if (running.current.has(cid)) return;
    const ctrl = new AbortController(); running.current.set(cid, ctrl);
    update(cid, c => ({ ...c, status: 'processing', blocked: undefined, readStarted: c.readStarted ?? new Date().toISOString() }));
    const next = () => {
      const c = casesRef.current.find(x => x.id === cid);
      return c?.docs.filter(d => d.status === 'queued').sort((a, b) => readOrder(a) - readOrder(b))[0];
    };
    const worker = async () => {
      for (;;) {
        if (ctrl.signal.aborted) return;
        const d = next(); if (!d) return;
        patchDoc(cid, d.id, { status: 'reading', error: undefined });
        // mark synchronously so another worker does not take it
        casesRef.current = casesRef.current.map(c => (c.id === cid ? { ...c, docs: c.docs.map(x => (x.id === d.id ? { ...x, status: 'reading' } : x)) } : c));
        const c = casesRef.current.find(x => x.id === cid)!;
        const part = c.parts.find(p => p.id === d.id)!;
        try {
          const r = await extractOne(part, hintsFor(c, profilesRef.current), ctrl.signal, !!d.full);
          const prev = c.docs.find(x => x.id === d.id)?.usage;
          const usage = r.usage ? (prev ? { input: prev.input + r.usage.input, cached: prev.cached + r.usage.cached, output: prev.output + r.usage.output, thinking: prev.thinking + r.usage.thinking, calls: prev.calls + r.usage.calls } : r.usage) : prev;
          // usage per model (a re-read may use another model), so cost is priced exactly
          const prevBy = c.docs.find(x => x.id === d.id)?.usageBy ?? {};
          const usageBy = { ...prevBy };
          for (const [mdl, u] of Object.entries((r.usageBy ?? (r.usage ? { [r.model ?? 'unknown']: r.usage } : {})) as Record<string, any>)) {
            const k = mdl.replace(/ \(lite\)$/, ''), p = usageBy[k];
            usageBy[k] = p ? { input: p.input + u.input, cached: p.cached + u.cached, output: p.output + u.output, thinking: p.thinking + u.thinking, calls: p.calls + u.calls } : u;
          }
          patchDoc(cid, d.id, { status: 'done', extraction: r.extraction, model: r.model, ms: r.ms, usage, usageBy, full: false });
          casesRef.current = casesRef.current.map(cc => (cc.id === cid ? { ...cc, docs: cc.docs.map(x => (x.id === d.id ? { ...x, status: 'done', extraction: r.extraction } : x)) } : cc));
          // the lot is often only known once the request email has been read
          const cur = casesRef.current.find(x => x.id === cid)!;
          if (!cur.lot) {
            const g = guessLot(cur);
            if (g.lot && cur.docs.some(x => x.extraction?.trace_request?.lot_code)) update(cid, x => ({ ...x, lot: x.lot || g.lot!, bbe: x.bbe || g.bbe, direction: x.direction === 'both' && g.direction ? g.direction : x.direction, requestedAt: x.requestedAt || g.requestedAt }));
          }
        } catch (e: any) {
          const msg = String(e?.message ?? e);
          if (msg.startsWith('[quota]') || msg.startsWith('[credits]')) {
            // stop calling Gemini for this trace until the user resumes
            patchDoc(cid, d.id, { status: 'queued', error: undefined });
            update(cid, x => ({ ...x, blocked: msg.replace(/^\[\w+\]\s*/, '') }));
            ctrl.abort();
            return;
          }
          if (msg.startsWith('[rate]') && !ctrl.signal.aborted) {
            patchDoc(cid, d.id, { status: 'queued', error: undefined, note: 'Waiting: SFS AI rate limit, will retry.' });
            casesRef.current = casesRef.current.map(cc => (cc.id === cid ? { ...cc, docs: cc.docs.map(x => (x.id === d.id ? { ...x, status: 'queued' } : x)) } : cc));
            await new Promise(r => setTimeout(r, 30000));
            continue;
          }
          patchDoc(cid, d.id, { status: ctrl.signal.aborted ? 'queued' : 'failed', error: msg });
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    running.current.delete(cid);
    if (ctrl.signal.aborted) { update(cid, c => ({ ...c, status: 'ready' })); return; }
    if (casesRef.current.find(x => x.id === cid)?.blocked) return;
    // finish: pick the lot if still unknown, learn supplier profiles, run the AI review
    let c = casesRef.current.find(x => x.id === cid)!;
    const g = guessLot(c);
    const req = c.docs.map(d => d.extraction?.trace_request).find(r => r?.product);
    update(cid, x => {
      const lot = x.lot || g.lot || '';
      const product = req?.product ?? c.docs.flatMap(d => d.extraction?.lots ?? []).find(l => l.product)?.product ?? '';
      return { ...x, status: 'ready', readFinished: new Date().toISOString(), lot, bbe: x.bbe || g.bbe, requestedAt: x.requestedAt || g.requestedAt,
        name: x.autoName ? [product, lot && 'lot ' + lot].filter(Boolean).join(' – ') || x.name : x.name };
    });
    setProfiles(p => updateProfiles(p, casesRef.current.find(x => x.id === cid)!));
    c = casesRef.current.find(x => x.id === cid)!;
    // several trace exercises in one upload: offer to split before spending on the AI review
    const parts = !c.splitDismissed ? proposeSplit(c) : null;
    if (parts && parts.filter(p => p.key !== 'loose').length >= 2) {
      update(cid, x => ({ ...x, name: x.autoName ? `Mixed upload: ${parts.filter(p => p.key !== 'loose').length} traces found` : x.name }));
      return;
    }
    if ((c.lot || g.lot) && c.docs.some(d => d.status === 'done')) setTimeout(() => review(cid), 400);
  }, [update, patchDoc, review]);

  const stop = useCallback((cid: string) => running.current.get(cid)?.abort(), []);
  const skip = useCallback((cid: string, ids: string[]) => {
    const fix = (d: Doc): Doc => (ids.includes(d.id) && d.status === 'queued' ? { ...d, status: 'skipped', note: 'Skipped by you.' } : d);
    update(cid, c => ({ ...c, docs: c.docs.map(fix) }));
    casesRef.current = casesRef.current.map(c => (c.id === cid ? { ...c, docs: c.docs.map(fix) } : c));
  }, [update]);

  /* ---- keep the AI review current: re-run it once edits have stopped for AUTO_REVIEW_MS ---- */
  const autoTimers = useRef(new Map<string, { sig: string; t: ReturnType<typeof setTimeout> }>());
  useEffect(() => {
    if (settings.autoReview === false) { autoTimers.current.forEach(x => clearTimeout(x.t)); autoTimers.current.clear(); return; }
    for (const c of cases) {
      const busy = c.status !== 'ready' || running.current.has(c.id) || c.docs.some(d => d.status === 'reading' || d.status === 'queued');
      const cur = autoTimers.current.get(c.id);
      if (busy || !reviewStale(c)) { if (cur) { clearTimeout(cur.t); autoTimers.current.delete(c.id); } continue; }
      const sig = reviewSig(c);
      if (cur?.sig === sig) continue;          // same edits, timer already running
      if (cur) clearTimeout(cur.t);            // a new edit: start the wait again
      autoTimers.current.set(c.id, { sig, t: setTimeout(() => { autoTimers.current.delete(c.id); const x = casesRef.current.find(y => y.id === c.id); if (x && reviewStale(x)) review(c.id); }, AUTO_REVIEW_MS) });
    }
  }, [cases, settings.autoReview, review]);
  useEffect(() => () => autoTimers.current.forEach(x => clearTimeout(x.t)), []);

  /* ---- upload and file: unpack on the server, apply the filing rules, no AI until Run trace ---- */
  const create = useCallback(async (inp: NewTraceInput, onProgress: (s: string) => void, run = false): Promise<string> => {
    const id = crypto.randomUUID();
    const parts: Part[] = [];
    let i = 0;
    for (const f of inp.files) {
      onProgress(`Uploading and unpacking ${++i} of ${inp.files.length}: ${f.file.name}`);
      try { parts.push(...(await uploadFile(f.file, f.path))); }
      catch (e: any) { parts.push({ id: crypto.randomUUID(), name: f.file.name, kind: 'unsupported', mime: '', size: f.file.size, note: 'Upload failed: ' + (e?.message ?? e) }); }
    }
    const rules = applyFilingRules(docsFor(parts), parts);
    const before = tracedBefore(parts, casesRef.current);
    const now = new Date().toISOString();
    const c: CaseMeta = {
      id, name: inp.name || inp.shipment || 'New shipment', autoName: !inp.name, created: now, uploadedAt: now, shipment: inp.shipment || undefined,
      lot: inp.lot.trim(), aliases: inp.aliases, bbe: inp.bbe || undefined, direction: inp.direction, standard: inp.standard === 'auto' ? undefined : inp.standard, requestedAt: inp.requestedAt || undefined,
      completedBy: settings.name || undefined, parts, docs: rules.docs, status: 'filed',
      tracedBefore: before ? (before.traceId ? `${before.traceId} · ` : '') + before.name : undefined,
    };
    setCases(cs => [c, ...cs]);
    casesRef.current = [c, ...casesRef.current];
    if (!run) {
      setFiled({ id, name: c.shipment ?? c.name, files: rules.docs.filter(d => !d.parentId).length, docs: rules.docs.length, internal: rules.internal, sameFormat: rules.sameFormat, copies: rules.copies, before: c.tracedBefore });
      setView({ name: 'traces', tab: 'files' });
    }
    return id;
  }, [settings.name]);

  /** Run trace on one or more filed shipments: several are traced together as one trace. Reading starts here. */
  const runTraces = useCallback((ids: string[]) => {
    const picked = ids.map(id => casesRef.current.find(c => c.id === id)).filter(Boolean) as CaseMeta[];
    if (!picked.length) return;
    const n = settings.nextId ?? 1;
    const traceId = nextTraceId(settings.company, n);
    setSettings(s => ({ ...s, nextId: n + 1 }));
    let c: CaseMeta;
    if (picked.length === 1) c = picked[0];
    else {
      const seen = new Set<string>();
      const parts = picked.flatMap(p => p.parts).filter(p => (seen.has(p.id) ? false : (seen.add(p.id), true)));
      const internal = new Set(picked.flatMap(p => p.docs.filter(d => d.internal).map(d => d.id)));
      const docs = applyFilingRules(docsFor(parts), parts).docs.map(d => (internal.has(d.id) ? { ...d, internal: true } : d));
      const first = picked[0];
      c = { ...first, name: picked.map(p => p.shipment ?? p.name).join(' + '), shipment: picked.map(p => p.shipment ?? p.name).join(' + '), parts, docs,
        lot: picked.map(p => p.lot).find(Boolean) ?? '', aliases: [...new Set(picked.flatMap(p => p.aliases))], bbe: picked.map(p => p.bbe).find(Boolean), requestedAt: picked.map(p => p.requestedAt).find(Boolean) };
    }
    const now = new Date().toISOString();
    c = { ...c, traceId, tracedAt: now, status: 'processing', completedBy: c.completedBy || settings.name || undefined };
    const rest = casesRef.current.filter(x => !picked.some(p => p.id === x.id));
    casesRef.current = [c, ...rest];
    setCases([c, ...rest]);
    setView({ name: 'trace', id: c.id, step: 'reading' });
    setTimeout(() => process(c.id), 50);
  }, [process, settings]);

  const addFiles = useCallback(async (cid: string, files: { file: File; path: string }[]) => {
    const parts: Part[] = [];
    for (const f of files) { try { parts.push(...(await uploadFile(f.file, f.path))); } catch { /* shown as failed below */ } }
    // a re-sent file replaces the empty (0-byte) copy with the same name
    const names = new Set(parts.filter(p => p.size > 0).map(p => p.name.toLowerCase()));
    const merge = (c: CaseMeta): CaseMeta => ({
      ...c, closedAt: undefined, parts: [...c.parts, ...parts],
      docs: [...c.docs.map(d => (d.status === 'empty' && names.has(d.name.toLowerCase()) ? { ...d, status: 'skipped' as const, note: 'Replaced by a new upload with the same name.' } : d)), ...applyFilingRules(docsFor(parts, c.parts), parts).docs],
    });
    update(cid, merge);
    casesRef.current = casesRef.current.map(c => (c.id === cid ? merge(c) : c));
    if (casesRef.current.find(c => c.id === cid)?.status !== 'filed') setTimeout(() => process(cid), 50);
  }, [update, process]);

  const retry = useCallback((cid: string, docIds?: string[], full = false) => {
    const fix = (d: Doc): Doc => ((docIds ? docIds.includes(d.id) : d.status === 'failed') ? { ...d, status: 'queued', error: undefined, full } : d);
    update(cid, c => ({ ...c, docs: c.docs.map(fix) }));
    casesRef.current = casesRef.current.map(c => (c.id === cid ? { ...c, docs: c.docs.map(fix) } : c));
    setTimeout(() => process(cid), 50);
  }, [update, process]);

  /** Split a mixed upload into one trace per group; every reading is kept, so no new AI cost for reading. */
  const split = useCallback((cid: string, groups: SplitGroup[], keepLoose: boolean) => {
    const c = casesRef.current.find(x => x.id === cid);
    if (!c) return;
    let n0 = settings.nextId ?? 1;
    const made = splitCase(c, groups, keepLoose).map((n, i) => ({ ...n, completedBy: c.completedBy, shipment: c.shipment, tracedAt: c.tracedAt ?? new Date().toISOString(), traceId: i === 0 && c.traceId ? c.traceId : nextTraceId(settings.company, n0++) }));
    setSettings(s => ({ ...s, nextId: n0 }));
    setCases(cs => [...made, ...cs.filter(x => x.id !== cid)]);
    casesRef.current = [...made, ...casesRef.current.filter(x => x.id !== cid)];
    setView({ name: 'traces', tab: 'all' });
    made.forEach((n, i) => { if (n.lot && n.docs.some(d => d.status === 'done')) setTimeout(() => review(n.id), 600 + i * 1500); if (n.docs.some(d => d.status === 'queued')) setTimeout(() => process(n.id), 300); });
  }, [review, process, settings]);

  const remove = useCallback((cid: string) => {
    const c = casesRef.current.find(x => x.id === cid);
    running.current.get(cid)?.abort();
    // files can be shared with traces split from the same upload: only delete those no other trace uses
    const used = new Set(casesRef.current.filter(x => x.id !== cid).flatMap(x => x.parts.map(p => p.id)));
    if (c) deleteFiles(c.parts.map(p => p.id).filter(id => !used.has(id)));
    setCases(cs => cs.filter(x => x.id !== cid)); setView({ name: 'traces', tab: c?.status === 'filed' ? 'files' : 'all' });
  }, []);

  const resetAll = useCallback(async () => {
    setResetting(true);
    for (const c of running.current.values()) c.abort();
    running.current.clear();
    try { await apiFetch('/api/reset', { method: 'POST' }); } catch { /* server may be restarting */ }
    await clearAll();
    casesRef.current = []; setCases([]); setProfiles([]);
    setResetting(false); setResetOpen(false); setView({ name: 'new' });
  }, []);

  // resume reading after a reload
  useEffect(() => {
    for (const c of casesRef.current) {
      const stuck = c.docs.some(d => d.status === 'reading' || d.status === 'queued');
      if (stuck && c.status !== 'filed') { update(c.id, x => ({ ...x, docs: x.docs.map(d => (d.status === 'reading' ? { ...d, status: 'queued' } : d)) })); setTimeout(() => process(c.id), 500); }
    }
  }, []); // eslint-disable-line

  const cur = route.name === 'trace' ? cases.find(c => c.id === route.id) : undefined;
  const initials = (settings.name || 'You').split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase()).join('').slice(0, 2);
  const tab = route.name === 'new' ? 'new' : route.name === 'suppliers' ? 'suppliers' : route.name === 'settings' ? '' : 'traces';

  return (
    <div>
      <div className="nav">
        <img className="logo" src="/sfs-logo.png" alt="SFS Technologies" onClick={() => setView({ name: 'traces', tab: 'all' })} />
        <div className="navlinks">
          <button className={tab === 'new' ? 'on' : ''} onClick={() => setView({ name: 'new' })}>New trace</button>
          <button className={tab === 'traces' ? 'on' : ''} onClick={() => setView({ name: 'traces', tab: 'all' })}>Traces</button>
          <button className={tab === 'suppliers' ? 'on' : ''} onClick={() => setView({ name: 'suppliers' })}>Supplier profiles</button>
        </div>
        <div className="profwrap">
          <button className="prof" onClick={() => setView({ name: 'settings' })} title="Profile and settings">
            <span className="av">{initials}</span><span className="pn"><b>{settings.name || 'Your profile'}</b><small>{settings.company || 'Add your company'}</small></span><span className="muted" style={{ fontSize: 10 }}>▾</span>
          </button>
        </div>
      </div>
      {route.name === 'traces' && <Traces cases={cases} tab={route.tab} filed={filed} onDismissFiled={() => setFiled(null)} onRun={runTraces} onDelete={remove} />}
      {route.name === 'new' && <NewTrace aiReady={!!ai?.ready} onCreate={async (inp, prog, run) => { const id = await create(inp, prog, run); if (run) runTraces([id]); }} settings={settings} setSettings={setSettings} />}
      {route.name === 'suppliers' && <Profiles profiles={profiles} setProfiles={setProfiles} cases={cases} />}
      {route.name === 'settings' && <Settings settings={settings} setSettings={setSettings} ai={ai} auth={auth} cases={cases} onClear={() => setResetOpen(true)}
        onReread={(cid, ids) => retry(cid, ids, true)} onSignOut={() => { clearToken(); window.dispatchEvent(new Event('sfs-signed-out')); }} />}
      {route.name === 'trace' && cur && (
        <TraceView key={cur.id} c={cur} step={route.step} doc={route.doc} settings={settings} profiles={profiles} setProfiles={setProfiles} update={fn => update(cur.id, fn)}
          onRetry={(ids, full) => retry(cur.id, ids, full)} onSkip={ids => skip(cur.id, ids)} onStop={() => stop(cur.id)} onResume={() => { update(cur.id, x => ({ ...x, blocked: undefined })); setTimeout(() => process(cur.id), 50); }}
          onAddFiles={f => addFiles(cur.id, f)} onReview={() => review(cur.id)} onDelete={() => remove(cur.id)} onSplit={(g, k) => split(cur.id, g, k)} running={running.current.has(cur.id)} />
      )}
      {route.name === 'trace' && !cur && <div className="page"><p className="sub">This trace no longer exists. <a href="#traces">Back to traces</a></p></div>}
      {resetOpen && (
        <Modal title="Clear all data?" onClose={() => !resetting && setResetOpen(false)} footer={<>
          <button className="btn ghost sm" disabled={resetting} onClick={() => setResetOpen(false)}>Cancel</button>
          <button className="btn sm" style={{ background: 'var(--red)' }} disabled={resetting} onClick={resetAll}>{resetting ? 'Clearing…' : 'Clear everything'}</button>
        </>}>
          <div className="sub">For demos: removes all {cases.length} trace{cases.length !== 1 ? 's' : ''} and filed shipments, their uploaded files, supplier requests and answers, your report edits and all supplier profiles from this browser and from the app's server. Your original files and your AI settings are not touched. This cannot be undone.</div>
        </Modal>
      )}
    </div>
  );
}
