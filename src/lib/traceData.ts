// Everything a trace screen shows, computed once per version of the case from the existing engine:
// model, trace, standard, rule findings + AI findings, GDST view, and the trace status for the lists.
import type { CaseMeta, Finding, Severity } from './types';
import { buildModel, runTrace, cleanAliases, type Model, type Trace } from './engine';
import { runChecks } from './checks';
import { stdFor, type Std } from './standards';
import { buildGdst, loadMaster, type GdstView } from './gdst';
import { aiFindingsFor } from '../views/Checks';

export type TraceStatus = 'Filed' | 'Reading' | 'Needs action' | 'Waiting on supplier' | 'Report ready' | 'Closed';
export const STATUS_TAG: Record<TraceStatus, string> = { Filed: '', Reading: 'blue', 'Needs action': 'red', 'Waiting on supplier': 'amber', 'Report ready': 'green', Closed: '' };

export interface TraceData {
  m: Model; t: Trace | null; std: Std; rules: Finding[]; all: Finding[]; open: Finding[]; g: GdstView | null;
  status: TraceStatus; product?: string; supplier?: string; sev: Record<Severity, number>;
}

const cache = new WeakMap<CaseMeta, TraceData>();

export const isOpenFinding = (c: CaseMeta, f: Finding) => f.sev !== 'ok' && !c.findingStates?.[f.key!];

export function traceData(c: CaseMeta): TraceData {
  const hit = cache.get(c); if (hit) return hit;
  const m = buildModel(c);
  const t = c.lot ? runTrace(m, c.lot, [...c.aliases, ...cleanAliases(m, c.aiReview?.lot_aliases ?? [])]) : null;
  const std = stdFor(c, m, t ?? undefined);
  const rules = t ? runChecks(c, m, t) : [];
  const all = [...rules, ...aiFindingsFor(c.aiReview, rules, m).list];
  const open = all.filter(f => isOpenFinding(c, f));
  let g: GdstView | null = null;
  if (t && c.status !== 'filed') { try { g = buildGdst(c, m, t, std, c.kdeAi, loadMaster()); } catch { g = null; } }
  const sev = { critical: 0, major: 0, minor: 0, info: 0, ok: 0 } as Record<Severity, number>;
  for (const f of all) if (f.sev === 'ok' || isOpenFinding(c, f)) sev[f.sev]++;
  const reqs = c.requests ?? [];
  const status: TraceStatus = c.status === 'filed' ? 'Filed' : c.status === 'processing' ? 'Reading' : c.closedAt ? 'Closed'
    : reqs.some(r => r.status === 'sent' || r.status === 'opened') ? 'Waiting on supplier'
    : open.some(f => f.sev === 'critical' || f.sev === 'major') || !c.lot ? 'Needs action' : 'Report ready';
  const product = t?.product ?? c.docs.map(d => d.extraction?.trace_request?.product).find(Boolean) ?? undefined;
  const supplier = g?.processor && g.processor !== 'Supplier' ? g.processor : undefined;
  const out: TraceData = { m, t, std, rules, all, open, g, status, product: product ?? undefined, supplier, sev };
  cache.set(c, out);
  return out;
}

/** "Horizon Fisheries" from "Horizon Fisheries Private Limited": short company name for buttons. */
export const shortCo = (s?: string) => (s ?? '').replace(/\b(private|pvt|limited|ltd|plc|inc|llc|gmbh|nv|bv|spa|company|partnership)\b\.?|(?<![\w-])(co|s\.a)(?![\w-])\.?/gi, '').replace(/[,.]+$/, '').replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' ') || s || '';

/** Everything the AI review reads: documents read, the lot, values typed in, events added, the standard.
 *  When this differs from the signature stored with the review, the review is out of date. */
export function reviewSig(c: CaseMeta): string {
  const src = JSON.stringify([c.lot, c.aliases, c.standard, c.docs.filter(d => d.status === 'done').map(d => d.id).sort(), c.kdeDecisions ?? {}, (c.userEvents ?? []).map(u => [u.id, u.values])]);
  let h = 5381; for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
/** The review ran, finished, and the trace has changed since (reviews from before signatures existed count as current). */
export const reviewStale = (c: CaseMeta) => !!c.aiReview?.at && !c.aiReview.error && !!c.aiReview.sig && c.aiReview.sig !== reviewSig(c);
/** Re-run the AI review this long after the last edit (2 minutes; tests can shorten it with localStorage sfs.autoReviewMs). */
export const AUTO_REVIEW_MS = (() => { try { return Number(localStorage.getItem('sfs.autoReviewMs')) || 120000; } catch { return 120000; } })();
