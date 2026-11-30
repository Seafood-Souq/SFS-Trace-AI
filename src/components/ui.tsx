import React, { useState } from 'react';
import type { Severity } from '../lib/types';

export type PickedFile = { file: File; path: string };

/** Files from a drop, including whole folders (WeTransfer downloads are often folders). */
export async function filesFromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const items = [...(dt.items ?? [])].map(i => (i as any).webkitGetAsEntry?.()).filter(Boolean);
  if (!items.length) return [...dt.files].map(f => ({ file: f, path: '' }));
  const walk = async (entry: any, path: string): Promise<void> => {
    if (entry.isFile) { const f: File = await new Promise((res, rej) => entry.file(res, rej)); out.push({ file: f, path }); return; }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch: any[];
      do { batch = await new Promise((res, rej) => reader.readEntries(res, rej)); for (const e of batch) await walk(e, path ? `${path}/${entry.name}` : entry.name); } while (batch.length);
    }
  };
  for (const e of items) await walk(e, '');
  return out.filter(f => !HIDDEN.test(f.file.name));
}

const HIDDEN = /^(\.|~\$|Thumbs\.db$|desktop\.ini$)/i;
const fromInput = (list: FileList | null): PickedFile[] =>
  [...(list ?? [])].filter(f => !HIDDEN.test(f.name)).map(f => {
    const rel = (f as any).webkitRelativePath as string | undefined;
    return { file: f, path: rel && rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '' };
  });

export function DropZone({ onFiles, compact }: { onFiles: (f: PickedFile[]) => void; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const files = React.useRef<HTMLInputElement>(null);
  const folder = React.useRef<HTMLInputElement>(null);
  return (
    <div className={'drop' + (over ? ' over' : '')} style={compact ? { padding: '18px 16px' } : undefined}
      onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={async e => { e.preventDefault(); setOver(false); onFiles(await filesFromDrop(e.dataTransfer)); }}
      onClick={() => files.current?.click()}>
      {!compact && <div className="icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0E7FB8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12" /><path d="M7 8l5-5 5 5" /><path d="M4 17v3a2 2 0 002 2h12a2 2 0 002-2v-3" /></svg></div>}
      <div className="big" style={compact ? { marginTop: 0, fontSize: 14 } : undefined}>{compact ? 'Add more documents' : 'Drop files or whole folders here'}</div>
      <div className="sub" style={{ marginTop: 6 }}>PDF (scanned or text), photos, Excel/CSV, Word, Outlook .msg / .eml with attachments, and .zip. Sub-folders are included. Any language.</div>
      <div className="row" style={{ justifyContent: 'center', marginTop: compact ? 10 : 14 }}>
        <button type="button" className={'btn' + (compact ? ' sm ghost' : '')} onClick={e => { e.stopPropagation(); files.current?.click(); }}>Choose files</button>
        <button type="button" className={'btn ghost' + (compact ? ' sm' : '')} onClick={e => { e.stopPropagation(); folder.current?.click(); }}>Choose folder</button>
      </div>
      <input ref={files} type="file" multiple hidden onClick={e => e.stopPropagation()} onChange={e => { onFiles(fromInput(e.target.files)); e.target.value = ''; }} />
      <input ref={folder} type="file" multiple hidden onClick={e => e.stopPropagation()} {...({ webkitdirectory: '', directory: '' } as any)} onChange={e => { onFiles(fromInput(e.target.files)); e.target.value = ''; }} />
    </div>
  );
}

export const extOf = (n: string) => (n.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '').slice(0, 4);
export const Ext = ({ name }: { name: string }) => <span className={'ext ' + extOf(name)}>{extOf(name) || 'file'}</span>;

export const Sev = ({ s }: { s: Severity }) => <span className={'sev ' + s}>{s === 'ok' ? 'OK' : s}</span>;

export const size = (b: number) => (b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB');

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet" style={wide ? { maxWidth: 820 } : undefined} onClick={e => e.stopPropagation()}>
        <div className="hd"><h3 style={{ fontSize: 16 }}>{title}</h3><button className="link" onClick={onClose}>Close</button></div>
        <div className="bd">{children}</div>
        {footer && <div className="ft">{footer}</div>}
      </div>
    </div>
  );
}

export function useToast(): [React.ReactNode, (s: string) => void] {
  const [msg, setMsg] = useState('');
  const show = (s: string) => { setMsg(s); setTimeout(() => setMsg(''), 2200); };
  return [msg ? <div className="toast">{msg}</div> : null, show];
}

/** Copy that also works inside sandboxed frames where the clipboard API is blocked. */
export function copyText(text: string) {
  const fallback = () => {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove();
  };
  try { navigator.clipboard?.writeText(text).catch(fallback); if (!navigator.clipboard) fallback(); } catch { fallback(); }
}
