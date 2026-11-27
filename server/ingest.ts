// Unpacks whatever is uploaded into readable parts: emails (with attachments), zips, Word, Excel, PDF, images.
import MsgReaderMod from '@kenjiuno/msgreader';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { randomUUID, createHash } from 'node:crypto';
import type { Part, PartKind, SheetData } from '../src/lib/types';

const MsgReader: any = (MsgReaderMod as any).default ?? MsgReaderMod;

export interface Stored { part: Part; bytes: Uint8Array }
export const store = new Map<string, Stored>();

const MAX_SHEET_ROWS = 20000;

const ext = (n: string) => (n.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');

export function mimeFor(name: string): string {
  const e = ext(name);
  return ({
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
    gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', xls: 'application/vnd.ms-excel',
    csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain', json: 'application/json', html: 'text/html', htm: 'text/html', xml: 'text/xml', eml: 'message/rfc822',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
    msg: 'application/vnd.ms-outlook', zip: 'application/zip',
  } as Record<string, string>)[e] ?? 'application/octet-stream';
}

function kindFor(name: string, bytes: Uint8Array): PartKind {
  if (!bytes.length) return 'empty';
  const e = ext(name);
  if (e === 'pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) return 'pdf';
  if (['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif'].includes(e)) return 'image';
  if (['xlsx', 'xlsm', 'xls', 'csv', 'tsv', 'ods'].includes(e)) return 'sheet';
  if (e === 'docx') return 'docx';
  if (e === 'msg' || e === 'eml') return 'email';
  if (e === 'zip') return 'archive';
  if (['txt', 'json', 'xml', 'html', 'htm', 'md'].includes(e)) return 'text';
  return 'unsupported';
}

const isSignatureImage = (name: string, size: number) =>
  /^(image\d{3}|outlook-|~wrd|oledata)/i.test(name) || (/\.(gif|png|jpe?g)$/i.test(name) && size < 12_000);

function cleanDate(v: any): string | number | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    // Excel serials come back a few seconds off (23:59:48); round to the minute
    const ms = Math.round((v.getTime() - v.getTimezoneOffset() * 60000) / 60000) * 60000;
    const iso = new Date(ms).toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

export function readSheets(bytes: Uint8Array, name: string): SheetData[] {
  const isText = /\.(csv|tsv)$/i.test(name);
  const wb = isText
    ? XLSX.read(new TextDecoder().decode(bytes), { type: 'string', cellDates: true, raw: false, FS: /\.tsv$/i.test(name) ? '\t' : undefined } as any)
    : XLSX.read(bytes, { type: 'array', cellDates: true, dense: false });
  return wb.SheetNames.map(sn => {
    const ws = wb.Sheets[sn];
    // Real extent from the cells present (formatting can claim a million rows)
    let maxR = 0, maxC = 0;
    for (const k of Object.keys(ws)) {
      if (k[0] === '!') continue;
      const a = XLSX.utils.decode_cell(k);
      const c = ws[k];
      if (c && c.v !== undefined && c.v !== null && c.v !== '') { if (a.r > maxR) maxR = a.r; if (a.c > maxC) maxC = a.c; }
    }
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: Math.min(maxC, 60) } });
    const rows = (XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true }) as any[][])
      .map(r => r.map(cleanDate));
    return { name: sn, rows: rows.slice(0, MAX_SHEET_ROWS), totalRows: rows.length };
  });
}

async function docxText(bytes: Uint8Array): Promise<string> {
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
  return value
    .replace(/<\/(td|th)>/g, ' | ').replace(/<\/tr>/g, '\n').replace(/<\/(p|h\d|li)>/g, '\n').replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function emlParse(bytes: Uint8Array) {
  // Minimal .eml reader: headers + text body (attachments not unpacked)
  const s = new TextDecoder().decode(bytes);
  const [head, ...rest] = s.split(/\r?\n\r?\n/);
  const h = (k: string) => head.match(new RegExp('^' + k + ':\\s*(.*)$', 'mi'))?.[1]?.trim() ?? '';
  return { subject: h('Subject'), from: h('From'), to: h('To'), date: h('Date'), body: rest.join('\n\n').slice(0, 100000) };
}

/** Unpack one uploaded file into parts (the file itself first, then anything inside it). */
export async function ingest(name: string, bytes: Uint8Array, path = '', parentId?: string, depth = 0): Promise<Part[]> {
  const id = randomUUID();
  const kind = kindFor(name, bytes);
  const part: Part = { id, name, kind, mime: mimeFor(name), size: bytes.length, parentId, path, hash: bytes.length ? createHash('sha1').update(bytes).digest('hex') : undefined };
  const out: Part[] = [part];
  store.set(id, { part, bytes });

  try {
    if (kind === 'empty') part.note = 'The file is 0 bytes. It probably did not download before it was zipped or sent (for example a OneDrive online-only file).';
    else if (kind === 'unsupported') {
      part.note = ext(name) === 'doc' ? 'Old Word format (.doc). Save it as .docx and upload again.'
        : /\.(gif|tiff?|bmp)$/i.test(name) ? 'Image format not read by the AI. Convert to PNG or JPG.'
        : 'File type not supported.';
      if (isSignatureImage(name, bytes.length)) { part.skipped = true; part.note = 'Email signature image, skipped.'; }
    }
    else if (kind === 'image' && parentId && isSignatureImage(name, bytes.length)) { part.skipped = true; part.note = 'Email signature image, skipped.'; }
    else if (kind === 'sheet') part.sheets = readSheets(bytes, name);
    else if (kind === 'docx') part.text = await docxText(bytes);
    else if (kind === 'text') part.text = new TextDecoder().decode(bytes).slice(0, 300000);
    else if (kind === 'pdf') {
      const s = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 8_000_000))).toString('latin1');
      const m = s.match(/\/Type\s*\/Pages[^>]*?\/Count\s+(\d+)/) ?? s.match(/\/Count\s+(\d+)/);
      if (m) part.pages = Number(m[1]);
      // Typed PDF (has fonts, few page images) -> the cheaper model reads it well
      const fonts = (s.match(/\/Font\b/g) ?? []).length, images = (s.match(/\/Subtype\s*\/Image/g) ?? []).length;
      part.textLayer = fonts > 0 && images < Math.max(2, part.pages ?? 1);
    }
    else if (kind === 'email' && /\.eml$/i.test(name)) {
      const e = emlParse(bytes);
      part.email = { subject: e.subject, from: e.from, to: e.to, date: toIso(e.date), attachments: [] };
      part.text = e.body;
    }
    else if (kind === 'email') {
      const r = new MsgReader(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const d = r.getFileData();
      if (d.error) throw new Error(d.error);
      const atts: any[] = d.attachments ?? [];
      const date = d.messageDeliveryTime || d.clientSubmitTime || d.creationTime || '';
      part.email = {
        subject: d.subject ?? '', from: [d.senderName, d.senderSmtpAddress || d.senderEmail].filter(Boolean).join(' <') + (d.senderSmtpAddress || d.senderEmail ? '>' : ''),
        to: (d.recipients ?? []).map((x: any) => x.name || x.email).filter(Boolean).join('; '),
        date: toIso(date), attachments: atts.map(a => a.fileName || a.name || 'attachment'),
      };
      part.text = String(d.body ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').slice(0, 120000);
      if (depth < 3) {
        for (const a of atts) {
          try {
            if (a.innerMsgContent) {
              const inner = r.getAttachment(a);
              const nm = (a.name || inner.fileName || 'attached email') + '.msg';
              // Nested emails: re-read through the same path
              out.push(...(await ingest(nm, new Uint8Array(inner.content), path, id, depth + 1)));
              continue;
            }
            const f = r.getAttachment(a);
            const nm = f.fileName || a.fileName || 'attachment';
            out.push(...(await ingest(nm, new Uint8Array(f.content), path, id, depth + 1)));
          } catch (e: any) {
            const cid = randomUUID();
            const p: Part = { id: cid, name: a.fileName || 'attachment', kind: 'unsupported', mime: 'application/octet-stream', size: 0, parentId: id, path, note: 'Could not unpack this attachment: ' + (e?.message ?? e) };
            store.set(cid, { part: p, bytes: new Uint8Array() }); out.push(p);
          }
        }
      }
    }
    else if (kind === 'archive') {
      const zip = await JSZip.loadAsync(bytes);
      const entries = Object.values(zip.files).filter(f => !f.dir && !/(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)/.test(f.name));
      part.note = `${entries.length} files inside`;
      if (depth < 4) for (const f of entries) {
        const b = await f.async('uint8array');
        const segs = f.name.split('/');
        const nm = segs.pop()!;
        out.push(...(await ingest(nm, b, [path, ...segs].filter(Boolean).join('/'), id, depth + 1)));
      }
    }
  } catch (e: any) {
    part.note = 'Could not open this file: ' + (e?.message ?? String(e));
    if (kind !== 'pdf' && kind !== 'image') part.kind = 'unsupported';
  }
  return out;
}

function toIso(s: string): string {
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d.getTime()) ? s : d.toISOString();
}
