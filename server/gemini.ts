// Gemini calls. Runs on the server so GEMINI_API_KEY never reaches the browser.
import { GoogleGenAI, createPartFromUri } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import type { Extraction, Part } from '../src/lib/types';
import { sheetPreview } from '../src/lib/sheets';
import { backOff, paced, rateInfo } from './limiter';
import { EXTRACTION_SCHEMA, EXTRACTION_SYSTEM, KDE_SCHEMA, REVIEW_SCHEMA, extractionPrompt, kdePrompt, reviewPrompt } from './prompts';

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
// Main model (scans, handwriting, photos), as set by AI Studio. GEMINI_MODEL forces one.
const CANDIDATES = [
  process.env.GEMINI_MODEL,
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
].filter(Boolean) as string[];
// Cheaper, faster model for typed documents (emails, Word, spreadsheets, text PDFs). GEMINI_MODEL_LITE to force one;
// set it to the main model name to switch the cheap tier off.
const LITE = [process.env.GEMINI_MODEL_LITE, 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'].filter(Boolean) as string[];
// Thinking tokens are billed as output. Reading a document needs little of it. SFS_THINKING=off|low|medium|high
const THINKING = (process.env.SFS_THINKING ?? 'low').toLowerCase();
const working: Record<string, string | null> = { main: null, lite: null };
const noThinking = new Set<string>();   // models that rejected the thinking setting
const exhausted = new Map<string, number>(); // model -> time its daily quota ran out

export interface Usage { input: number; cached: number; output: number; thinking: number; calls: number }
const totals: Usage = { input: 0, cached: 0, output: 0, thinking: 0, calls: 0 };
export const usageTotals = () => ({ ...totals });

export const aiStatus = () => ({ ready: !!ai || !!MOCK_DIR, mock: !ai && !!MOCK_DIR, model: working.main ?? (MOCK_DIR && !ai ? 'mock' : CANDIDATES[0]), lite: working.lite ?? LITE[0], thinking: THINKING });

const INLINE_LIMIT = 14 * 1024 * 1024;

function isNotFound(e: any) {
  const s = String(e?.status ?? e?.code ?? '') + ' ' + String(e?.message ?? '');
  return /404|NOT_FOUND|not found|is not supported for generateContent|unknown model/i.test(s);
}
export function friendlyError(e: any): string {
  const s = String(e?.message ?? e);
  if (s.startsWith('[quota]') || s.startsWith('[credits]') || s.startsWith('[rate]')) return s;
  if (/API key not valid|API_KEY_INVALID|401/i.test(s)) return 'SFS AI could not start: the API key was rejected. Check GEMINI_API_KEY in Secrets.';
  const ri = rateInfo(e);
  if (ri.kind === 'credits') return '[credits] SFS AI: Google says the project is out of credits or billing is not set up. Top up in Google AI Studio → Billing, then press Resume.';
  if (ri.kind === 'day') return `[quota] Daily SFS AI quota used up${ri.quota ? ` (${ri.quota})` : ''}. Reading resumes tomorrow, or raise the quota / switch model in AI Studio.`;
  if (ri.kind === 'minute') return '[rate] SFS AI rate limit: too many requests per minute. The file will be retried automatically.';
  if (/PERMISSION_DENIED|403/i.test(s)) return 'SFS AI was refused (permission denied). Check the API key and the model access.';
  if (ri.kind === 'busy') return 'SFS AI is busy right now. Retry in a moment.';
  if (/deadline|timeout|ETIMEDOUT/i.test(s)) return 'SFS AI took too long on this file. Retry, or split a very long PDF.';
  return s.slice(0, 300);
}

function thinkingFor(model: string): any {
  if (noThinking.has(model)) return undefined;
  if (/^gemini-2\.5/.test(model)) return { thinkingBudget: THINKING === 'off' ? (/pro/.test(model) ? 128 : 0) : THINKING === 'low' ? 512 : THINKING === 'medium' ? 2048 : -1 };
  return { thinkingLevel: THINKING === 'off' ? 'MINIMAL' : THINKING.toUpperCase() };
}

async function generate(contents: any[], schema: any, opts: { tier?: 'main' | 'lite'; maxOut?: number; system?: string } = {}): Promise<{ json: any; model: string; usage: Usage }> {
  if (!ai) throw new Error('No AI key. Add GEMINI_API_KEY in AI Studio Secrets.');
  const tier = opts.tier ?? 'main';
  const base = tier === 'lite' ? [...LITE, ...CANDIDATES] : CANDIDATES;
  const w = working[tier];
  const fresh = (m: string) => !exhausted.has(m) || Date.now() - exhausted.get(m)! > 6 * 3600_000;
  const list = (w ? [w, ...base.filter(m => m !== w)] : base).filter(fresh);
  if (!list.length) throw new Error('[quota] Daily SFS AI quota used up on every available model. Reading resumes tomorrow, or raise the quota in AI Studio.');
  let lastErr: any;
  for (const model of list) {
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const thinkingConfig = thinkingFor(model);
        const config: Record<string, any> = {
          ...(opts.system ? { systemInstruction: opts.system } : {}),
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
          maxOutputTokens: opts.maxOut ?? 16384,
          ...(thinkingConfig ? { thinkingConfig } : {}),
        };
        if (!model.startsWith('gemini-4-')) config.temperature = 0.1;   // Gemini 4 models take their default
        const r = await paced(() => ai.models.generateContent({ model, contents, config }));
        working[tier] = model;
        const u = r.usageMetadata ?? {};
        const usage: Usage = { input: u.promptTokenCount ?? 0, cached: u.cachedContentTokenCount ?? 0, output: u.candidatesTokenCount ?? 0, thinking: u.thoughtsTokenCount ?? 0, calls: 1 };
        totals.input += usage.input; totals.cached += usage.cached; totals.output += usage.output; totals.thinking += usage.thinking; totals.calls++;
        const text = r.text ?? '';
        const finish = r.candidates?.[0]?.finishReason;
        const json = parseJson(text);
        if (json === undefined) throw new Error('SFS AI returned an unreadable answer' + (finish ? ` (finish: ${finish})` : ''));
        if (finish === 'MAX_TOKENS') json.__truncated = true;
        return { json, model, usage };
      } catch (e: any) {
        lastErr = e;
        const s = String(e?.message ?? e);
        if (isNotFound(e)) break;               // try the next model
        if (/thinking/i.test(s) && /400|INVALID_ARGUMENT|not supported|unsupported/i.test(s) && !noThinking.has(model)) { noThinking.add(model); attempt--; continue; }
        const ri = rateInfo(e);
        if (ri.kind === 'credits') throw new Error(friendlyError(e));
        if (ri.kind === 'day') { exhausted.set(model, Date.now()); if (working[tier] === model) working[tier] = null; console.warn('[gemini] daily quota used up on', model, ri.quota ?? ''); break; }
        if (ri.kind === 'minute' && attempt < 7) {
          const wait = Math.min(90_000, Math.max(ri.retryMs, 8_000 * 2 ** Math.min(attempt, 3)));
          console.warn(`[gemini] rate limit on ${model}, pausing ${Math.round(wait / 1000)}s`);
          backOff(wait); continue;
        }
        if (ri.kind === 'busy' && attempt < 4) { await new Promise(r => setTimeout(r, Math.max(ri.retryMs, 4000 * (attempt + 1)))); continue; }
        throw e;
      }
    }
  }
  if (lastErr && rateInfo(lastErr).kind === 'day') throw new Error(friendlyError(lastErr));
  throw lastErr ?? new Error('No SFS AI model available');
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
    const up = await paced(() => ai!.files.upload({ file: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: part.mime }), config: { mimeType: part.mime, displayName: part.name.slice(0, 100) } }));
    let f = up;
    for (let i = 0; i < 90 && f.state === 'PROCESSING'; i++) { await new Promise(r => setTimeout(r, 2000)); f = await ai!.files.get({ name: up.name! }); }
    if (f.state === 'FAILED') throw new Error('SFS AI could not process this file');
    return [createPartFromUri(f.uri!, f.mimeType ?? part.mime)];
  }
  if (part.kind === 'pdf' || part.kind === 'image') return [{ inlineData: { mimeType: part.mime, data: Buffer.from(bytes).toString('base64') } }];
  return [];
}

/** Scans and photos need the full model; typed documents are read well by the cheaper one. */
function tierFor(part: Part): 'main' | 'lite' {
  if (part.kind === 'image') return 'main';
  if (part.kind === 'pdf') return part.textLayer ? 'lite' : 'main';
  return 'lite';
}

export async function extractPart(part: Part, bytes: Uint8Array, hints?: string, opts: { forceMain?: boolean } = {}): Promise<{ extraction: Extraction; model: string; usage?: Usage; usageBy?: Record<string, Usage>; tier: string }> {
  if (MOCK_DIR && !ai) {   // test mode: plausible token counts so the cost displays can be checked
    const u: Usage = { input: 3400 + (part.pages ?? 1) * 560, cached: 0, output: 700 + (part.pages ?? 1) * 250, thinking: 800, calls: 1 };
    const model = tierFor(part) === 'lite' ? 'mock-lite' : 'mock';
    return { extraction: mockFor(part), model, usage: u, usageBy: { [model]: u }, tier: tierFor(part) };
  }
  let body = '', kind = 'document';
  if (part.kind === 'sheet') { kind = 'spreadsheet'; body = 'SPREADSHEET PREVIEW:\n' + sheetPreview(part.sheets ?? []); }
  else if (part.kind === 'email') {
    kind = 'email';
    const e = part.email!;
    body = `EMAIL\nFrom: ${e.from}\nTo: ${e.to}\nDate: ${e.date}\nSubject: ${e.subject}\nAttachments: ${e.attachments.join(', ') || 'none'}\n\n${stripQuoted(part.text ?? '').slice(0, 40000)}`;
  }
  else if (part.kind === 'docx' || part.kind === 'text') { kind = part.kind === 'docx' ? 'Word document' : 'text file'; body = 'DOCUMENT TEXT:\n' + (part.text ?? '').slice(0, 120000); }
  else if (part.kind === 'pdf') kind = `PDF${part.pages ? ', ' + part.pages + ' pages' : ''}${part.textLayer ? ', typed' : ', scanned'}`;
  else if (part.kind === 'image') kind = 'image / photo';
  const media = await fileParts(part, bytes);
  const tier = opts.forceMain ? 'main' : tierFor(part);
  const contents = [{ role: 'user', parts: [...media, ...(body ? [{ text: body }] : []), { text: extractionPrompt({ name: part.name, kind, hints }) }] }];
  const maxOut = part.kind === 'pdf' && (part.pages ?? 1) > 10 ? 32768 : part.kind === 'sheet' ? 12288 : 16384;
  let { json, model, usage } = await generate(contents, EXTRACTION_SCHEMA, { tier, maxOut, system: EXTRACTION_SYSTEM });
  // The cheap model came back empty-handed on a PDF: read it once more with the full model
  const x = json as Extraction;
  if (tier === 'lite' && part.kind === 'pdf' && (x.readable === 'no' || (!x.refs?.length && !x.lots?.length && !x.events?.length && !x.units?.length))) {
    const again = await generate(contents, EXTRACTION_SCHEMA, { tier: 'main', maxOut, system: EXTRACTION_SYSTEM });
    const usageBy: Record<string, Usage> = { [model]: usage };
    const prev = usageBy[again.model];
    usageBy[again.model] = prev ? { input: prev.input + again.usage.input, cached: prev.cached + again.usage.cached, output: prev.output + again.usage.output, thinking: prev.thinking + again.usage.thinking, calls: prev.calls + 1 } : again.usage;
    usage = { input: usage.input + again.usage.input, cached: usage.cached + again.usage.cached, output: usage.output + again.usage.output, thinking: usage.thinking + again.usage.thinking, calls: 2 };
    return { extraction: again.json, model: again.model, usage, usageBy, tier: 'main' };
  }
  return { extraction: x, model, usage, usageBy: { [model]: usage }, tier };
}

/** Drop the quoted thread below a reply: the earlier emails are usually uploaded too. */
function stripQuoted(t: string): string {
  const m = t.search(/\n\s*(From:\s.+\n\s*Sent:|Van:\s.+\n\s*Verzonden:|-----Original Message-----|On .{5,80} wrote:)/i);
  return m > 400 ? t.slice(0, m) + '\n[earlier messages in the thread, shortened]\n' + t.slice(m, m + 4000) : t;
}

export async function review(payload: string): Promise<{ review: any; model: string; usage?: Usage }> {
  if (MOCK_DIR && !ai) {
    const f = path.join(MOCK_DIR, '_review.json');
    return { review: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { narrative: 'Mock review.', findings: [], report_check: [] }, model: 'mock' };
  }
  const { json, model, usage } = await generate([{ role: 'user', parts: [{ text: reviewPrompt(payload) }] }], REVIEW_SCHEMA, { maxOut: 16384 });
  return { review: json, model, usage };
}

export async function kdeCheck(payload: string): Promise<{ result: any; model: string; usage?: Usage }> {
  if (MOCK_DIR && !ai) {
    const f = path.join(MOCK_DIR, '_kdes.json');
    return { result: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { items: [] }, model: 'mock' };
  }
  const { json, model, usage } = await generate([{ role: 'user', parts: [{ text: kdePrompt(payload) }] }], KDE_SCHEMA, { maxOut: 16384 });
  return { result: json, model, usage };
}

function mockFor(part: Part): Extraction {
  const f = path.join(MOCK_DIR, part.name.replace(/[^\w.-]+/g, '_') + '.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  return { doc_type: 'other', title: part.name, readable: 'yes', summary: 'Mock: no fixture for this file.' };
}
