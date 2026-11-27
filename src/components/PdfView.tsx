// PDF pages drawn with pdf.js on a canvas. Chrome blocks its own PDF viewer inside sandboxed frames
// (such as the Google AI Studio preview), so the app never relies on it.
import React, { useEffect, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export function PdfView({ blob, page: jump }: { blob: Blob; page?: number }) {
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [err, setErr] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true, d: pdfjs.PDFDocumentProxy | null = null;
    setDoc(null); setErr(''); setPage(1);
    blob.arrayBuffer().then(buf => pdfjs.getDocument({ data: new Uint8Array(buf) }).promise)
      .then(x => { d = x; if (alive) setDoc(x); else x.destroy(); })
      .catch(e => alive && setErr(String(e?.message ?? e)));
    return () => { alive = false; d?.destroy(); };
  }, [blob]);
  useEffect(() => { if (jump && doc) setPage(Math.min(Math.max(1, jump), doc.numPages)); }, [jump, doc]);

  useEffect(() => {
    if (!doc || !canvas.current) return;
    let task: any, cancelled = false;
    doc.getPage(page).then(p => {
      if (cancelled || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      const width = Math.max(320, (wrap.current?.clientWidth ?? 800) - 24);
      const scale = (width / base.width) * zoom;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = p.getViewport({ scale: scale * dpr });
      const c = canvas.current;
      c.width = vp.width; c.height = vp.height;
      c.style.width = vp.width / dpr + 'px'; c.style.height = vp.height / dpr + 'px';
      task = p.render({ canvasContext: c.getContext('2d')!, viewport: vp, canvas: c } as any);
      task.promise.catch(() => { /* cancelled */ });
    });
    return () => { cancelled = true; task?.cancel?.(); };
  }, [doc, page, zoom]);

  if (err) return <div className="empty">Could not display this PDF ({err}). It was still read for the trace.</div>;
  if (!doc) return <div className="empty">Loading…</div>;
  const n = doc.numPages;
  return (
    <div>
      <div className="pdfbar">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Prev</button>
        <span>Page <input value={page} onChange={e => { const v = parseInt(e.target.value, 10); if (v >= 1 && v <= n) setPage(v); }} /> of {n}</span>
        <button disabled={page >= n} onClick={() => setPage(page + 1)}>Next ›</button>
        <span className="grow" />
        <button onClick={() => setZoom(z => Math.max(0.5, +(z - 0.25).toFixed(2)))}>−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom(z => Math.min(3, +(z + 0.25).toFixed(2)))}>+</button>
      </div>
      <div className="pdfpage" ref={wrap}><canvas ref={canvas} /></div>
    </div>
  );
}
