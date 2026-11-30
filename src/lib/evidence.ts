// Product claims (MSC, organic, pole & line...) with a verdict, and QA / safety records, from any trace.
import type { Model, Trace } from './engine';
import { alnum, fmtDate, lotMatches } from './normalize';

const CLAIMS: [string, RegExp][] = [
  ['MSC', /\bMSC\b|marine stewardship/i], ['ASC', /\bASC\b|aquaculture stewardship/i], ['Organic', /\borganic\b|\bbio\b/i],
  ['BAP', /\bBAP\b|best aquaculture/i], ['Fairtrade', /fair ?trade/i], ['Rainforest Alliance', /rainforest alliance/i], ['RSPO', /\bRSPO\b/i],
  ['Pole & line', /pole[\s&-]*(and[\s-]*)?line|\bP&L\b/i], ['Line caught', /line[\s-]caught/i], ['Dolphin safe', /dolphin[\s-]safe/i],
  ['Free range', /free[\s-]range/i], ['Halal', /\bhalal\b/i], ['Kosher', /\bkosher\b/i], ['Gluten free', /gluten[\s-]free/i], ['Non-GMO', /non[\s-]?gmo/i],
];
// documents or values that can back each claim
export const CERT_CODE = /\b(MSC|ASC)-C-\d{3,}\b|\b(BAP|RSPO|FLO|GGN)[\s:#-]*\d{4,}\b|organic[^.]{0,40}(cert|code)[^.]{0,20}\d|\bEU-ORG-\d+|\b[A-Z]{2}-(BIO|ÖKO|ORG)-\d{2,3}\b/i;

export interface ClaimCheck { claim: string; where: string[]; certs: { value: string; doc: string }[]; source: string[]; verdict: 'supported' | 'partly' | 'not_verified'; note: string }

export function claimChecks(m: Model, t: Trace): ClaimCheck[] {
  const traceDocs = new Set([...t.hits.keys()].map(k => m.byId.get(k)!.docId));
  const title = (id: string) => m.docs.get(id)?.extraction?.title ?? m.docs.get(id)?.name ?? id;
  const texts: { text: string; doc: string }[] = [];
  for (const d of m.docs.values()) {
    const x = d.extraction; if (!x) continue;
    if (x.doc_type === 'trace_report') continue;            // a report's own claim is what we check, not evidence
    const parts = [x.title, ...(x.lots ?? []).map(l => l.product ?? ''), ...(x.events ?? []).map(e => e.product ?? ''), ...(x.kdes ?? []).map(k => `${k.name}: ${k.value}`), x.trace_request?.product ?? ''];
    for (const p of parts) if (p) texts.push({ text: p, doc: d.id });
  }
  for (const r of m.recs) if (r.product) texts.push({ text: r.product, doc: r.docId });
  const out: ClaimCheck[] = [];
  for (const [claim, re] of CLAIMS) {
    const hits = texts.filter(x => re.test(x.text));
    if (!hits.length) continue;
    const where = [...new Set(hits.map(h => h.doc))];
    const certs = new Map<string, { value: string; docs: Set<string> }>();
    for (const x of texts) {
      const mm = x.text.match(CERT_CODE);
      if (!mm || !(re.test(x.text) || re.test(mm[0]))) continue;
      const k = alnum(mm[0]); if (!certs.has(k)) certs.set(k, { value: mm[0], docs: new Set() }); certs.get(k)!.docs.add(x.doc);
    }
    // source evidence: catch certificates / certificates linked to the lot
    const source = [...m.docs.values()].filter(d => ['catch_certificate', 'certificate'].includes(d.extraction?.doc_type ?? '') && traceDocs.has(d.id)).map(d => d.id);
    const certList = [...certs.values()].flatMap(v => [...v.docs].map(doc => ({ value: v.value, doc })));
    const seafood = ['MSC', 'ASC', 'Pole & line', 'Line caught', 'Dolphin safe', 'BAP'].includes(claim);
    let verdict: ClaimCheck['verdict'], note: string;
    if (certList.length && (!seafood || source.length)) { verdict = 'supported'; note = `Certificate code ${[...new Set(certList.map(c => c.value))].join(', ')} on ${[...new Set(certList.map(c => title(c.doc)))].join(', ')}${source.length ? `; source document linked to the lot: ${source.map(title).join(', ')}` : ''}.`; }
    else if (certList.length || source.length) { verdict = 'partly'; note = certList.length ? `Certificate code ${[...new Set(certList.map(c => c.value))].join(', ')} on the documents, but no catch certificate or source document is linked to this lot.` : `Source document linked (${source.map(title).join(', ')}), but no certificate code for the claim appears in the documents.`; }
    else { verdict = 'not_verified'; note = 'The claim appears on the product or documents, but no certificate code or source document backs it.'; }
    out.push({ claim, where, certs: certList, source, verdict, note });
  }
  return out;
}

export interface QaRecord { doc: string; title: string; date?: string; summary: string; facts: string[]; linked: boolean }

const QA_KDE = /histamine|metal|temperature|temp\b|retort|steril|f0|incubat|micro|salmonella|listeria|e\.? ?coli|allergen|clean|cip|swab|seal|x-?ray|foreign|organoleptic|ph\b|aw\b|water activity|weight|grade|pass|fail|cook|chill|core/i;

export function qaRecords(m: Model, t: Trace): QaRecord[] {
  const traceDocs = new Set([...t.hits.keys()].map(k => m.byId.get(k)!.docId));
  const out: QaRecord[] = [];
  for (const d of m.docs.values()) {
    const x = d.extraction; if (!x || m.copies.has(d.id)) continue;
    const qaKdes = (x.kdes ?? []).filter(k => QA_KDE.test(k.name) || QA_KDE.test(k.value));
    const isQa = x.doc_type === 'qa_record' || (x.doc_type === 'certificate' && !/catch/i.test(x.title)) || qaKdes.length >= 2;
    if (!isQa) continue;
    const mentionsLot = (x.lots ?? []).some(l => lotMatches(l.code, t.targets)) || t.targets.some(tg => (x.title + ' ' + x.summary).toUpperCase().includes(String(tg).toUpperCase()));
    out.push({
      doc: d.id, title: x.title, date: x.document_date ?? undefined, summary: x.summary,
      facts: [...new Map(qaKdes.map(k => [k.name.toLowerCase() + k.value, `${k.name}: ${k.value}`])).values()].slice(0, 5),
      linked: traceDocs.has(d.id) || mentionsLot,
    });
  }
  return out.sort((a, b) => Number(b.linked) - Number(a.linked) || (a.date ?? '').localeCompare(b.date ?? ''));
}

export const claimText = (cs: ClaimCheck[]) => cs.length
  ? cs.map(c => `${c.claim}: ${c.verdict === 'supported' ? 'Yes, verified' : c.verdict === 'partly' ? 'Partly verified' : 'Not verified'}. ${c.note}`).join('\n')
  : 'No product claim found in the documents.';

export const qaText = (qs: QaRecord[]) => qs.length
  ? qs.map(q => `${q.title}${q.date ? ' (' + fmtDate(q.date) + ')' : ''}${q.linked ? '' : ' [not linked to the lot]'}: ${q.summary}${q.facts.length ? ' ' + q.facts.join('; ') + '.' : ''}`).join('\n')
  : 'No QA or safety records among the documents.';
