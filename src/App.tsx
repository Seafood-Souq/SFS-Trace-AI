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
import { Home } from './views/Home';
import { NewTrace, type NewTraceInput } from './views/NewTrace';
import { CaseView } from './views/CaseView';
import { Profiles } from './views/Profiles';

export type View = { name: 'home' } | { name: 'new' } | { name: 'case'; id: string } | { name: 'profiles' };
const CONCURRENCY = 5;

export default function App() {
  const [cases, setCases] = useState<CaseMeta[]>(() => loadCases());
  const [profiles, setProfiles] = useState<Profile[]>(() => loadProfiles());
  const [settings, setSettings] = useState(loadSettings);
  const [view, setView] = useState<View>(() => (loadCases().length ? { name: 'home' } : { name: 'new' }));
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

  const update = useCallback((id: string, fn: (c: CaseMeta) => CaseMeta) => setCases(cs => cs.map(c => (c.id === id ? fn(c) : c))), []);
  const patchDoc = useCallback((cid: string, did: string, p: Partial<Doc>) => update(cid, c => ({ ...c, docs: c.docs.map(d => (d.id === did ? { ...d, ...p } : d)) })), [update]);

  /* ---- AI review after reading ---- */
  const review = useCallback(async (cid: string) => {
    const c = casesRef.current.find(x => x.id === cid); if (!c || !c.lot) return;
    update(cid, x => ({ ...x, aiReview: { ...(x.aiReview ?? { narrative: '', findings: [], report_check: [] }), at: '', error: undefined } as any }));
    try {
      const m = buildModel(c); const t = runTrace(m, c.lot, c.aliases); const f = runChecks(c, m, t);
      const r = await runReview(reviewPayload(c, m, t, f));
      update(cid, x => ({ ...x, aiReview: r }));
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
            patchDoc(cid, d.id, { status: 'queued', error: undefined, note: 'Waiting: Gemini rate limit, will retry.' });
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

  /* ---- new trace: upload, unpack, queue ---- */
  const create = useCallback(async (inp: NewTraceInput, onProgress: (s: string) => void) => {
    const id = crypto.randomUUID();
    const parts: Part[] = [];
    let i = 0;
    for (const f of inp.files) {
      onProgress(`Uploading and unpacking ${++i} of ${inp.files.length}: ${f.file.name}`);
      try { parts.push(...(await uploadFile(f.file, f.path))); }
      catch (e: any) { parts.push({ id: crypto.randomUUID(), name: f.file.name, kind: 'unsupported', mime: '', size: f.file.size, note: 'Upload failed: ' + (e?.message ?? e) }); }
    }
    const c: CaseMeta = {
      id, name: inp.name || 'New trace', autoName: !inp.name, created: new Date().toISOString(),
      lot: inp.lot.trim(), aliases: inp.aliases, bbe: inp.bbe || undefined, direction: inp.direction, standard: inp.standard === 'auto' ? undefined : inp.standard, requestedAt: inp.requestedAt || undefined,
      completedBy: settings.name || undefined, parts, docs: docsFor(parts), status: 'processing',
    };
    setCases(cs => [c, ...cs]);
    casesRef.current = [c, ...casesRef.current];
    setView({ name: 'case', id });
    setTimeout(() => process(id), 50);
  }, [process, settings.name]);

  const addFiles = useCallback(async (cid: string, files: { file: File; path: string }[]) => {
    const parts: Part[] = [];
    for (const f of files) { try { parts.push(...(await uploadFile(f.file, f.path))); } catch { /* shown as failed below */ } }
    // a re-sent file replaces the empty (0-byte) copy with the same name
    const names = new Set(parts.filter(p => p.size > 0).map(p => p.name.toLowerCase()));
    const merge = (c: CaseMeta): CaseMeta => ({
      ...c, parts: [...c.parts, ...parts],
      docs: [...c.docs.map(d => (d.status === 'empty' && names.has(d.name.toLowerCase()) ? { ...d, status: 'skipped' as const, note: 'Replaced by a new upload with the same name.' } : d)), ...docsFor(parts, c.parts)],
    });
    update(cid, merge);
    casesRef.current = casesRef.current.map(c => (c.id === cid ? merge(c) : c));
    setTimeout(() => process(cid), 50);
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
    const made = splitCase(c, groups, keepLoose).map(n => ({ ...n, completedBy: c.completedBy }));
    setCases(cs => [...made, ...cs.filter(x => x.id !== cid)]);
    casesRef.current = [...made, ...casesRef.current.filter(x => x.id !== cid)];
    setView({ name: 'home' });
    made.forEach((n, i) => { if (n.lot && n.docs.some(d => d.status === 'done')) setTimeout(() => review(n.id), 600 + i * 1500); if (n.docs.some(d => d.status === 'queued')) setTimeout(() => process(n.id), 300); });
  }, [review, process]);

  const remove = useCallback((cid: string) => {
    const c = casesRef.current.find(x => x.id === cid);
    running.current.get(cid)?.abort();
    // files can be shared with traces split from the same upload: only delete those no other trace uses
    const used = new Set(casesRef.current.filter(x => x.id !== cid).flatMap(x => x.parts.map(p => p.id)));
    if (c) deleteFiles(c.parts.map(p => p.id).filter(id => !used.has(id)));
    setCases(cs => cs.filter(x => x.id !== cid)); setView({ name: 'home' });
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
      if (stuck) { update(c.id, x => ({ ...x, docs: x.docs.map(d => (d.status === 'reading' ? { ...d, status: 'queued' } : d)) })); setTimeout(() => process(c.id), 500); }
    }
  }, []); // eslint-disable-line

  const cur = view.name === 'case' ? cases.find(c => c.id === view.id) : undefined;
  const aiPill = useMemo(() => {
    if (!ai) return <span className="pill"><span className="dot" />Checking Gemini…</span>;
    if (!ai.ready) return <span className="pill bad" title="Add GEMINI_API_KEY in AI Studio Secrets"><span className="dot" />Gemini key missing</span>;
    return <span className="pill ok" title={`Scans: ${ai.model} · typed documents: ${ai.lite ?? ai.model} · thinking: ${ai.thinking ?? 'default'}`}><span className="dot" />{ai.mock ? 'Mock AI (test mode)' : 'Gemini connected'}</span>;
  }, [ai]);

  return (
    <div>
      <div className="nav">
        <img className="logo" src="/sfs-logo.png" alt="SFS Technologies" onClick={() => setView({ name: 'home' })} />
        <div className="product">SFS <span>Trace</span></div>
        <div className="links">
          <button className={view.name === 'home' || view.name === 'case' ? 'on' : ''} onClick={() => setView({ name: 'home' })}>Traces</button>
          <button className={view.name === 'new' ? 'on' : ''} onClick={() => setView({ name: 'new' })}>New trace</button>
          <button className={view.name === 'profiles' ? 'on' : ''} onClick={() => setView({ name: 'profiles' })}>Supplier profiles</button>
        </div>
        <div className="right">{aiPill}<button className="pill" onClick={() => setResetOpen(true)} title="Remove all traces, files and supplier profiles">Clear all data</button>{auth && <button className="pill" onClick={() => { clearToken(); window.dispatchEvent(new Event('sfs-signed-out')); }} title="Sign out of SFS Trace">Sign out</button>}</div>
      </div>
      {view.name === 'home' && <Home cases={cases} open={id => setView({ name: 'case', id })} onNew={() => setView({ name: 'new' })} />}
      {view.name === 'new' && <NewTrace aiReady={!!ai?.ready} onCreate={create} settings={settings} setSettings={setSettings} />}
      {view.name === 'profiles' && <Profiles profiles={profiles} setProfiles={setProfiles} />}
      {view.name === 'case' && cur && (
        <CaseView key={cur.id} c={cur} update={fn => update(cur.id, fn)} onRetry={(ids, full) => retry(cur.id, ids, full)} onSkip={ids => skip(cur.id, ids)} onStop={() => stop(cur.id)}
          onAddFiles={f => addFiles(cur.id, f)} onReview={() => review(cur.id)} onDelete={() => remove(cur.id)} onSplit={(g, k) => split(cur.id, g, k)} running={running.current.has(cur.id)} />
      )}
      {view.name === 'case' && !cur && <div className="page"><p className="sub">This trace no longer exists.</p></div>}
      {resetOpen && (
        <Modal title="Clear all data?" onClose={() => !resetting && setResetOpen(false)} footer={<>
          <button className="btn ghost sm" disabled={resetting} onClick={() => setResetOpen(false)}>Cancel</button>
          <button className="btn sm" style={{ background: 'var(--red)' }} disabled={resetting} onClick={resetAll}>{resetting ? 'Clearing…' : 'Clear everything'}</button>
        </>}>
          <div className="sub">For demos: removes all {cases.length} trace{cases.length !== 1 ? 's' : ''}, their uploaded files, your report edits and all supplier profiles from this browser and from the app's server. Your original files and your Gemini settings are not touched. This cannot be undone.</div>
        </Modal>
      )}
    </div>
  );
}
