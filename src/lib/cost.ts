// What Gemini cost: real token counts per call (recorded per model) at Google's paid list prices.
// Prices in USD per 1M tokens, Gemini Developer API, standard paid tier, as published in December 2026.
// Output includes thinking tokens. Cached input is billed at the cache price. Update here when Google changes them.
import type { CaseMeta, Doc } from './types';

export interface Usage { input: number; cached: number; output: number; thinking: number; calls: number }
export interface Price { in: number; out: number; cached: number }
export const PRICES_AS_OF = 'December 2026';
const PRICES: [RegExp, Price][] = [
  [/^gemini-4-hydrogen/, { in: 1.50, out: 7.50, cached: 0.075 }],
  [/^gemini-3\.5-flash-lite/, { in: 0.30, out: 2.50, cached: 0.03 }],
  [/^gemini-3\.5-flash/, { in: 1.50, out: 9.00, cached: 0.15 }],
  [/^gemini-3\.1-flash-lite/, { in: 0.25, out: 1.50, cached: 0.025 }],
  [/^gemini-3-flash/, { in: 0.50, out: 3.00, cached: 0.05 }],
  [/^gemini-2\.5-flash-lite/, { in: 0.10, out: 0.40, cached: 0.01 }],
  [/^gemini-2\.5-flash/, { in: 0.30, out: 2.50, cached: 0.03 }],
  [/^mock-lite$/, { in: 0.30, out: 2.50, cached: 0.03 }],   // test mode only (priced like the lite and main models)
  [/^mock$/, { in: 1.50, out: 7.50, cached: 0.075 }],
];
export const priceOf = (model?: string): Price | undefined => model ? PRICES.find(([re]) => re.test(model))?.[1] : undefined;

/** Dollars for one model's usage; undefined when the model's price is not known. */
export function dollars(u: Usage, model?: string): number | undefined {
  const p = priceOf(model);
  if (!p) return undefined;
  const fresh = Math.max(0, u.input - (u.cached ?? 0));   // promptTokenCount includes the cached part
  return (fresh * p.in + (u.cached ?? 0) * p.cached + (u.output + (u.thinking ?? 0)) * p.out) / 1e6;
}

const clean = (model?: string) => (model ?? 'unknown').replace(/ \(lite\)$/, '');
const add = (a: Usage, b?: Partial<Usage>): Usage => ({ input: a.input + (b?.input ?? 0), cached: a.cached + (b?.cached ?? 0), output: a.output + (b?.output ?? 0), thinking: a.thinking + (b?.thinking ?? 0), calls: a.calls + (b?.calls ?? 0) });
export const ZERO: Usage = { input: 0, cached: 0, output: 0, thinking: 0, calls: 0 };

/** Usage of a document per model (older reads recorded one total under the final model). */
export function docUsage(d: Doc): Record<string, Usage> {
  if (d.usageBy && Object.keys(d.usageBy).length) return d.usageBy;
  return d.usage ? { [clean(d.model)]: d.usage } : {};
}
export function docCost(d: Doc): { usd: number; unknown: boolean } {
  let usd = 0, unknown = false;
  for (const [model, u] of Object.entries(docUsage(d))) { const x = dollars(u, model); if (x === undefined) unknown = true; else usd += x; }
  return { usd, unknown };
}

export interface CaseCost {
  usd: number; reading: number; review: number; kde: number; unknownModels: string[];
  byModel: { model: string; usage: Usage; usd?: number }[];
  docsRead: number; pages: number; perDoc: number; perPage: number; calls: number;
}
export function caseCost(c: CaseMeta): CaseCost {
  const byModel = new Map<string, Usage>();
  const put = (model: string | undefined, u?: Partial<Usage>) => { if (!u) return; const k = clean(model); byModel.set(k, add(byModel.get(k) ?? ZERO, u)); };
  let reading = 0, docsRead = 0, pages = 0;
  for (const d of c.docs) {
    const by = docUsage(d);
    if (!Object.keys(by).length) continue;
    docsRead++; pages += d.pages ?? 1;
    for (const [model, u] of Object.entries(by)) { put(model, u); reading += dollars(u, model) ?? 0; }
  }
  const review = c.aiReview?.usage ? dollars(c.aiReview.usage as Usage, c.aiReview.model) ?? 0 : 0;
  put(c.aiReview?.model, c.aiReview?.usage);
  const kde = c.kdeAi?.usage ? dollars(c.kdeAi.usage as Usage, c.kdeAi.model) ?? 0 : 0;
  put(c.kdeAi?.model, c.kdeAi?.usage);
  const rows = [...byModel.entries()].map(([model, usage]) => ({ model, usage, usd: dollars(usage, model) }));
  const usd = reading + review + kde;
  return { usd, reading, review, kde, unknownModels: rows.filter(r => r.usd === undefined).map(r => r.model), byModel: rows,
    docsRead, pages, perDoc: docsRead ? reading / docsRead : 0, perPage: pages ? reading / pages : 0, calls: rows.reduce((a, r) => a + r.usage.calls, 0) };
}

export function fmtUsd(x: number): string {
  if (x === 0) return '$0';
  if (x < 0.01) return `${(x * 100).toFixed(2)}¢`;
  if (x < 1) return `${(x * 100).toFixed(1)}¢`;
  return `$${x.toFixed(2)}`;
}

/** One row per Gemini use in the trace, for pricing analysis in a spreadsheet. */
export function usageCsv(c: CaseMeta): string {
  const esc = (s: unknown) => { const v = String(s ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const head = ['Trace', 'Step', 'Document', 'Type', 'Pages', 'Model', 'Calls', 'Input tokens', 'Of which cached', 'Output tokens', 'Thinking tokens', `Cost USD (list price, ${PRICES_AS_OF})`];
  const rows: unknown[][] = [];
  for (const d of c.docs) for (const [model, u] of Object.entries(docUsage(d)))
    rows.push([c.name, 'Reading', d.name, d.extraction?.doc_type ?? '', d.pages ?? '', model, u.calls, u.input, u.cached, u.output, u.thinking, dollars(u, model)?.toFixed(5) ?? 'price unknown']);
  for (const [step, x] of [['AI review', c.aiReview], ['KDE check', c.kdeAi]] as const)
    if (x?.usage) { const u = x.usage as Usage; rows.push([c.name, step, '', '', '', x.model, u.calls, u.input, u.cached, u.output, u.thinking, dollars(u, x.model)?.toFixed(5) ?? 'price unknown']); }
  return [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
}
