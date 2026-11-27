// Gemini calls. Runs on the server so GEMINI_API_KEY never reaches the browser.
import { GoogleGenAI, createPartFromUri } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import type { Extraction, Part } from '../src/lib/types';
import { sheetPreview } from '../src/lib/sheets';
import { EXTRACTION_SCHEMA, REVIEW_SCHEMA, extractionPrompt, reviewPrompt } from './prompts';

const key = process.env.GEMINI_API_KEY ?? process.env.API_KEY ?? '';
const ai = key
  ? new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;
const MOCK_DIR = process.env.SFS_MOCK_DIR ?? '';

// Tried in order until one exists for this key. Set GEMINI_MODEL to force one.
const CANDIDATES = [
  process.env.GEMINI_MODEL,
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
].filter(Boolean) as string[];
let working: string | null = null;

export const aiStatus = () => ({ ready: !!ai || !!MOCK_DIR, mock: !ai && !!MOCK_DIR, model: working ?? (MOCK_DIR && !ai ? 'mock' : CANDIDATES[0]) });

const INLINE_LIMIT = 14 * 1024 * 1024;

function isNotFound(e: any) {
  const s = String(e?.status ?? e?.code ?? '') + ' ' + String(e?.message ?? '');
  return /404|NOT_FOUND|not found|is not supported for generateContent|unknown model/i.test(s);
}
export function friendlyError(e: any): string {
  const s = String(e?.message ?? e);
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(s)) return 'Gemini rejected the API key. Check GEMINI_API_KEY in Secrets.';
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(s)) return 'Gemini rate limit or quota reached. Wait a minute and retry.';
  if (/503|UNAVAILABLE|overloaded/i.test(s)) return 'Gemini is busy right now. Retry in a moment.';
  if (/deadline|timeout|ETIMEDOUT/i.test(s)) return 'Gemini took too long on this file. Retry, or split a very long PDF.';
  return s.slice(0, 300);
}

async function generate(contents: any[], schema: any, maxOut = 65536): Promise<{ json: any; model: string }> {
  if (!ai) throw new Error('No Gemini API key. Add GEMINI_API_KEY in AI Studio Secrets.');
  const list = working ? [working, ...CANDIDATES.filter(m => m !== working)] : CANDIDATES;
  let lastErr: any;
  for (const model of list) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const config: Record<string, any> = {
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
          maxOutputTokens: maxOut,
        };
        if (!model.startsWith('gemini-4-')) config.temperature = 0.1;
        const r = await ai.models.generateContent({
          model, contents,
          config,
        });
        working = model;
        const text = r.text ?? '';
        const finish = r.candidates?.[0]?.finishReason;
        const json = parseJson(text);
        if (json === undefined) throw new Error('Gemini returned unreadable JSON' + (finish ? ` (finish: ${finish})` : ''));
        if (finish === 'MAX_TOKENS') json.__truncated = true;
        return { json, model };
      } catch (e: any) {
        lastErr = e;
        if (isNotFound(e)) break;               // try the next model
        const s = String(e?.message ?? e);
        if (/429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|ECONNRESET|fetch failed/i.test(s) && attempt < 2) {
          await new Promise(r => setTimeout(r, 4000 * (attempt + 1))); continue;
        }
        throw e;
      }
    }
  }
  throw lastErr ?? new Error('No Gemini model available');
}

/** Parse JSON, repairing output that was cut off mid-way. */
export function parseJson(text: string): any {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* repair below */ }
  // close open strings/brackets from the last complete value
  for (let cut = t.length; cut > 0 && t.length - cut < 20000; cut--) {
    const ch = t[cut - 1];
    if (ch !== '}' && ch !== ']' && ch !== '"' && !/[0-9a-z]/.test(ch)) continue;
    const s = t.slice(0, cut);
    const stack: string[] = []; let inStr = false, esc = false;
    for (const c of s) {
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') stack.push('}'); else if (c === '[') stack.push(']'); else if (c === '}' || c === ']') stack.pop();
    }
    if (inStr) continue;
    try { return JSON.parse(s.replace(/,\s*$/, '') + stack.reverse().join('')); } catch { /* keep cutting */ }
  }
  return undefined;
}

async function fileParts(part: Part, bytes: Uint8Array): Promise<any[]> {
  if ((part.kind === 'pdf' || part.kind === 'image') && bytes.length > INLINE_LIMIT) {
    const up = await ai!.files.upload({ file: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: part.mime }), config: { mimeType: part.mime, displayName: part.name.slice(0, 100) } });
    let f = up;
    for (let i = 0; i < 90 && f.state === 'PROCESSING'; i++) { await new Promise(r => setTimeout(r, 2000)); f = await ai!.files.get({ name: up.name! }); }
    if (f.state === 'FAILED') throw new Error('Gemini could not process this file');
    return [createPartFromUri(f.uri!, f.mimeType ?? part.mime)];
  }
  if (part.kind === 'pdf' || part.kind === 'image') return [{ inlineData: { mimeType: part.mime, data: Buffer.from(bytes).toString('base64') } }];
  return [];
}

export async function extractPart(part: Part, bytes: Uint8Array, hints?: string): Promise<{ extraction: Extraction; model: string }> {
  if (MOCK_DIR && !ai) return { extraction: mockFor(part), model: 'mock' };
  let body = '', kind = 'document';
  if (part.kind === 'sheet') { kind = 'spreadsheet'; body = 'SPREADSHEET PREVIEW:\n' + sheetPreview(part.sheets ?? []); }
  else if (part.kind === 'email') {
    kind = 'email';
    const e = part.email!;
    body = `EMAIL\nFrom: ${e.from}\nTo: ${e.to}\nDate: ${e.date}\nSubject: ${e.subject}\nAttachments: ${e.attachments.join(', ') || 'none'}\n\n${(part.text ?? '').slice(0, 100000)}`;
  }
  else if (part.kind === 'docx' || part.kind === 'text') { kind = part.kind === 'docx' ? 'Word document' : 'text file'; body = 'DOCUMENT TEXT:\n' + (part.text ?? '').slice(0, 200000); }
  else if (part.kind === 'pdf') kind = `PDF${part.pages ? ', ' + part.pages + ' pages' : ''}`;
  else if (part.kind === 'image') kind = 'image / photo';
  const media = await fileParts(part, bytes);
  const prompt = extractionPrompt({ name: part.name, kind, hints });
  const contents = [{ role: 'user', parts: [...media, { text: prompt + (body ? '\n\n' + body : '') }] }];
  const { json, model } = await generate(contents, EXTRACTION_SCHEMA);
  return { extraction: json as Extraction, model };
}

export async function review(payload: string): Promise<{ review: any; model: string }> {
  if (MOCK_DIR && !ai) {
    const f = path.join(MOCK_DIR, '_review.json');
    return { review: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { narrative: 'Mock review.', findings: [], report_check: [] }, model: 'mock' };
  }
  const { json, model } = await generate([{ role: 'user', parts: [{ text: reviewPrompt(payload) }] }], REVIEW_SCHEMA, 32768);
  return { review: json, model };
}

function mockFor(part: Part): Extraction {
  const f = path.join(MOCK_DIR, part.name.replace(/[^\w.-]+/g, '_') + '.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  return { doc_type: 'other', title: part.name, readable: 'yes', summary: 'Mock: no fixture for this file.' };
}
