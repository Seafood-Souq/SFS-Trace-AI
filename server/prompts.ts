// Prompts and JSON schemas for Gemini.

const S = (description?: string) => ({ type: 'string', ...(description ? { description } : {}) });
const N = (description?: string) => ({ type: 'number', ...(description ? { description } : {}) });
const I = { type: 'integer' };
const arr = (items: any, description?: string) => ({ type: 'array', items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object', properties, required });

const REF_KINDS = ['lot', 'pallet', 'sscc', 'container', 'seal', 'po', 'so', 'customer_order', 'invoice', 'bol', 'grn', 'delivery_note', 'packing_list', 'trip', 'advice', 'contract', 'catch_cert', 'gtin', 'other'];
const EVENT_TYPES = ['harvest', 'landing', 'receive', 'transform', 'pack', 'ship', 'store', 'dispatch', 'deliver', 'dispose', 'sample'];
const DOC_TYPES = ['packing_list', 'bill_of_lading', 'goods_receipt', 'warehouse_transactions', 'delivery_note_pod', 'invoice', 'purchase_order', 'sales_order', 'catch_certificate', 'landing_record', 'raw_material_receipt', 'production_record', 'trace_workbook', 'movement_register', 'mass_balance', 'qa_record', 'loading_record', 'certificate', 'email', 'trace_report', 'procedure_form', 'photo', 'other'];
const STAGES = ['source', 'raw_receipt', 'production', 'packing', 'factory_dispatch', 'transport', 'warehouse_receipt', 'warehouse_dispatch', 'warehouse_stock', 'customer_delivery', 'other'];
const ROW_FIELDS = ['record_type', 'date', 'product_code', 'product', 'lot', 'best_before', 'production_date', 'pallet_id', 'customer_pallet_id', 'sscc', 'container', 'seal', 'quantity', 'uom', 'order_ref', 'customer_ref', 'customer', 'supplier', 'location', 'trip', 'dispatch_note', 'packing_list', 'po', 'note'];

const ref = obj({ kind: { type: 'string', enum: REF_KINDS }, value: S(), page: I }, ['kind', 'value']);
const qty = obj({ code: S('lot / batch code exactly as written'), quantity: N(), uom: S() });

export const EXTRACTION_SCHEMA = obj({
  doc_type: { type: 'string', enum: DOC_TYPES },
  title: S('Short human title, e.g. "Packing list 607187, container FMBU0103908"'),
  issuer: S('Company that issued the document'),
  document_date: S('ISO date'),
  languages: arr(S()),
  readable: { type: 'string', enum: ['yes', 'partial', 'no'] },
  readability_note: S('What could not be read and why (handwriting, blur, cut-off, foreign script)'),
  summary: S('1-2 sentences: what this document proves for traceability'),
  parties: arr(obj({ name: S(), role: { type: 'string', enum: ['producer', 'factory', 'supplier', 'warehouse', 'carrier', 'customer', 'brand_owner', 'vessel', 'port', 'other'] }, country: S(), address: S() }, ['name', 'role'])),
  refs: arr(ref, 'Every identifier printed on the document that could link it to another document'),
  lots: arr(obj({ code: S(), role: { type: 'string', enum: ['finished', 'raw_material', 'ingredient', 'packaging', 'unknown'] }, product: S(), product_code: S(), gtin: S(), production_date: S(), best_before: S(), quantity: N(), uom: S(), owner: S(), page: I, note: S() }, ['code'])),
  units: arr(obj({ id: S(), sscc: S(), container: S(), lots: arr(qty), label_lot: S(), quantity: N(), uom: S(), best_before: S(), refs: arr(ref), note: S(), page: I }), 'Pallets / handling units listed individually'),
  events: arr(obj({
    type: { type: 'string', enum: EVENT_TYPES }, date: S(), date_end: S(), location: S(), from_party: S(), to_party: S(), product: S(),
    lots: arr(qty), input_lots: arr(qty), quantity: N(), uom: S(), container: S(), seal: S(), vessel: S(), refs: arr(ref), page: I, evidence: S(),
  }, ['type'])),
  mass_balance: arr(obj({ lot: S(), uom: S(), produced: N(), discarded: N(), samples: N(), in_stock: N(), shipped: N(), other: arr(obj({ label: S(), quantity: N() }, ['label', 'quantity'])), note: S() })),
  kdes: arr(obj({ name: S(), value: S(), page: I }, ['name', 'value']), 'Other key data elements: species, catch area, gear, fishing vessel, flag, farm, catch certificate no., temperatures that matter, certifications'),
  trace_request: obj({ lot_code: S(), best_before: S(), product: S(), direction: { type: 'string', enum: ['forward', 'backward', 'both'] }, requested_at: S('ISO date-time'), deadline: S(), requester: S(), customer: S(), scenario: S() }),
  report_claims: arr(obj({ field: S(), value: S() }, ['field', 'value']), 'Only for a trace summary report: every statement it makes (dates, quantities, stock, lot, vessel, conclusion)'),
  lot_code_notes: S('How this issuer builds lot codes, if the document shows it (e.g. "MJC3CM 0102U: 0102 = day 01 month 02")'),
  sheet_tables: arr(obj({
    sheet: S(), header_row: I, stage: { type: 'string', enum: STAGES }, party: S(), default_lot: S(), default_uom: S(),
    type_values: arr(obj({ value: S(), event: { type: 'string', enum: EVENT_TYPES } }, ['value', 'event'])),
    columns: arr(obj({ field: { type: 'string', enum: ROW_FIELDS }, header: S('header text exactly as in the header row') }, ['field', 'header'])),
  }, ['sheet', 'header_row', 'stage', 'columns']), 'Spreadsheets only: one entry per table of records (header row + rows below it)'),
}, ['doc_type', 'title', 'readable', 'summary']);

export function extractionPrompt(opts: { name: string; kind: string; hints?: string; extra?: string }) {
  return `You are the document-reading step of SFS Trace, a food traceability tool. A trace links documents by lot/batch codes, pallets (IDs, SSCC), containers, seals, purchase/sales orders, delivery notes and dates, from source (catch, farm, raw material) through production, packing, shipping, warehouses and to the customer.

Read the attached document ("${opts.name}", ${opts.kind}) completely, every page, including handwriting, stamps, tables, rotated pages and any language (translate values to English but keep codes exactly as printed). Return JSON that matches the schema.

Rules:
- Never invent values. If something is unreadable, leave it out and say so in readability_note. Mark readable "partial" or "no" when needed.
- Codes exactly as printed (keep letters, digits, spaces and dashes); the tool normalises them. Container numbers like "MSNU 154565-9" are fine.
- Dates in ISO (YYYY-MM-DD, with time if shown). Decide day/month order from context (European documents are usually DD/MM/YY).
- Quantities as numbers with their unit (case, tray, carton, pallet, jar, pouch, can, kg, MT...). Do not convert units.
- refs: list every linking identifier once with its kind (PO, sales order, customer order, invoice, BOL/waybill, GRN, delivery note, packing list no., trip/route, advice note, container, seal, catch certificate...). Put ambiguous ones in "other".
- lots: every lot/batch code with what you know about it (product, production date, best-before, quantity). Raw-material, ingredient and packaging lots count too.
- units: list pallets / handling units individually when the document lists them (ID, SSCC, lots on it, quantity, best-before). If a pallet holds more than one lot, or its label shows a different lot from what is on it, list all lots and set label_lot, and explain in note.
- events: one per traceability step the document records (catch/harvest, landing, raw material receipt, transformation/production with input_lots, packing/labelling, shipping, warehouse receipt, warehouse dispatch/sale, delivery, disposal, sampling). Put the total quantity, date, place, parties, container/seal/vessel and refs on each event. A packing list = a "ship" event; a goods receipt note = "receive"; a POD/delivery note = "deliver"; a production report = "transform" (inputs = raw lots, output = finished lot).
- vessel: for harvest/landing it is the fishing vessel; for ship events it is the cargo ship. Never mix them.
- mass_balance: when the document reconciles quantities (produced, discarded, samples, stock, shipped).
- trace_request: only when the document (usually an email) asks for a trace or mock recall: the lot, best-before, product, when it was asked and by when.
- report_claims: only when the document is a completed trace summary/report: every claim it makes, field by field, word for word.
- Emails: summarise who asks whom for what; capture times; list attachment names in summary. Do not describe the attachments' contents (they are read separately).
${opts.kind === 'spreadsheet' ? `- SPREADSHEET: you see a preview of each tab with row numbers (R1, R2...). Code will read every row using your sheet_tables mapping, so map columns carefully:
  * one sheet_tables entry per table of records (a tab can have several tables, e.g. receipts, then sales, then stock on hand). header_row = the row number of the column headers; headers must be copied exactly.
  * stage = which step the rows record (warehouse_receipt for REC/receipt rows, warehouse_dispatch for SALE/despatch rows, warehouse_stock for stock on hand, factory_dispatch for pallets shipped, production for production scans, packing for labelling runs).
  * If a column holds a record type (e.g. REC / SALE), map it to record_type and fill type_values.
  * If the rows have no lot column but the whole table is about one lot, set default_lot.
  * A warehouse "rotation" / "batch" column often holds a container number or a PO reference rather than a lot: map it to container unless it clearly holds lot codes.
  * Also fill the normal fields (lots, units, events, mass_balance, refs) from summary-style tabs that are not row tables. Do not repeat row-table rows as units or events.` : ''}
${opts.hints ? `\nContext from earlier documents and supplier profiles (use it to read codes correctly, do not copy it into the output unless the document shows it):\n${opts.hints}` : ''}
${opts.extra ?? ''}`;
}

export const REVIEW_SCHEMA = obj({
  narrative: S('Plain-English summary of the trace for a technical manager: what is proven, where the lot code is lost, what is at risk in a recall. 120-200 words.'),
  findings: arr(obj({
    sev: { type: 'string', enum: ['critical', 'major', 'minor', 'info'] }, title: S(), detail: S(), impact: S('what this means in a real recall'),
    docs: arr(S('document id')), ask_to: S('who should be asked to close this gap'), ask_question: S('the exact question to send them, pre-filled with known values'),
  }, ['sev', 'title', 'detail'])),
  report_check: arr(obj({
    field: S(), reported: S(), evidence: S('what the documents show, with document names'),
    status: { type: 'string', enum: ['matches', 'differs', 'not_in_evidence', 'missing_in_report'] }, note: S(),
  }, ['field', 'reported', 'evidence', 'status'])),
  lot_aliases: arr(S(), 'Other codes in the documents that are the same lot as the target (e.g. factory short code vs label code)'),
}, ['narrative', 'findings', 'report_check']);

export function reviewPrompt(payload: string) {
  return `You are the reviewing step of SFS Trace, a food traceability tool. Code has already linked the documents and run rule-based checks. You get a compact JSON of the trace: the request, the documents (with their extracted facts), the chain by stage, the stock positions, the rule findings, and any claims from a trace summary report written by people.

Your job:
1. findings: add ONLY issues the rules did not already raise (do not repeat them). Look for: contradictions between documents (dates, quantities, product, best-before, vessel vs carrier), statements in emails that the documents do not support, missing documents a complete trace pack should have, mass balance that does not add up, units that do not reconcile, and anything that would let affected stock stay on sale. Cite document ids. For each gap that someone could close, give ask_to and ask_question (short, specific, pre-filled with the values you know).
2. report_check: if report claims are present, check each claim against the evidence and say matches / differs / not_in_evidence; also list important facts the report leaves out (missing_in_report). If there are no claims, return an empty list.
3. lot_aliases: codes that are clearly the same lot as the target.
4. narrative: a short plain-English summary.

Be precise and conservative. Use the numbers given; do not invent. British English.

TRACE JSON:
${payload}`;
}
