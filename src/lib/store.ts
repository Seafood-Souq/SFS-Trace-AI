// Browser storage: cases and profiles in localStorage, file bytes in IndexedDB (so the viewer works after a reload).
import type { CaseMeta, Profile } from './types';

const CASES = 'sfs-trace.cases.v1';
const PROFILES = 'sfs-trace.profiles.v1';
const SETTINGS = 'sfs-trace.settings.v1';

const safe = <T,>(fn: () => T, d: T): T => { try { return fn(); } catch { return d; } };

export const loadCases = (): CaseMeta[] => safe(() => JSON.parse(localStorage.getItem(CASES) ?? '[]'), []);
export function saveCases(cs: CaseMeta[]) {
  try { localStorage.setItem(CASES, JSON.stringify(cs)); }
  catch {
    // Too big (sheet rows): drop row data from the oldest cases and retry
    const slim = cs.map((c, i) => (i < cs.length - 1 ? { ...c, parts: c.parts.map(p => ({ ...p, sheets: undefined })) } : c));
    try { localStorage.setItem(CASES, JSON.stringify(slim)); } catch { /* give up quietly */ }
  }
}
export const loadProfiles = (): Profile[] => safe(() => JSON.parse(localStorage.getItem(PROFILES) ?? '[]'), []);
export const saveProfiles = (p: Profile[]) => safe(() => localStorage.setItem(PROFILES, JSON.stringify(p)), undefined);
export interface Settings { name: string; email?: string; company?: string; idPrefix?: string; nextId?: number; defaultStandard?: CaseMeta['standard']; publicUrl?: string; autoReview?: boolean }
export const loadSettings = (): Settings => safe(() => ({ name: '', ...JSON.parse(localStorage.getItem(SETTINGS) ?? '{}') }), { name: '' });
export const saveSettings = (s: Settings) => safe(() => localStorage.setItem(SETTINGS, JSON.stringify(s)), undefined);

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('sfs-trace-files', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
export async function putFile(id: string, blob: Blob) {
  try { const d = await db(); await new Promise((res, rej) => { const tx = d.transaction('files', 'readwrite'); tx.objectStore('files').put(blob, id); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); } catch { /* storage full or blocked */ }
}
export async function getFile(id: string): Promise<Blob | undefined> {
  try { const d = await db(); return await new Promise((res) => { const r = d.transaction('files').objectStore('files').get(id); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); }); } catch { return undefined; }
}
export async function deleteFiles(ids: string[]) {
  try { const d = await db(); const tx = d.transaction('files', 'readwrite'); ids.forEach(i => tx.objectStore('files').delete(i)); } catch { /* ignore */ }
}

/** Demo reset: remove every trace, profile and stored file from this browser. */
export async function clearAll() {
  for (const k of [CASES, PROFILES, 'sfs.master.v1']) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
  try { (await db()).close(); } catch { /* ignore */ }
  dbp = null;
  await new Promise<void>(res => { try { const r = indexedDB.deleteDatabase('sfs-trace-files'); r.onsuccess = r.onerror = r.onblocked = () => res(); } catch { res(); } });
}
