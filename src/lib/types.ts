// Shared types for the server (Gemini extraction) and the browser (trace engine).

/* ------------------------------------------------------------------ */
/* 1. Files as they arrive and as they are unpacked                    */
/* ------------------------------------------------------------------ */

export type PartKind = 'pdf' | 'image' | 'sheet' | 'docx' | 'email' | 'text' | 'unsupported' | 'empty' | 'archive';

/** One readable unit: an uploaded file, or something unpacked from an email or zip. */
export interface Part {
  id: string;
  name: string;
  kind: PartKind;
  mime: string;
  size: number;
  parentId?: string;           // email or zip this came from
  path?: string;               // folder path inside a zip / upload
  note?: string;               // e.g. "0 bytes: the file arrived empty"
  skipped?: boolean;           // signature images etc.
  email?: EmailMeta;           // for kind=email
  sheets?: SheetData[];        // for kind=sheet (all rows, parsed on the server)
  text?: string;               // for docx/email/text (plain text)
  pages?: number;              // for pdf
  textLayer?: boolean;         // typed PDF (not a scan)
  hash?: string;               // content hash, to spot the same file sent twice
  dupOf?: string;              // set by the browser when this file duplicates another
}

export interface EmailMeta {
  subject: string;
  from: string;
  to: string;
  date: string;                // ISO
  attachments: string[];
}

export interface SheetData {
  name: string;
  rows: (string | number | null)[][];   // cell values, dates as ISO strings
  totalRows: number;                    // before any cap
}

/* ------------------------------------------------------------------ */
/* 2. What Gemini returns per document (the extraction schema)         */
/* ------------------------------------------------------------------ */

export type DocType =
  | 'packing_list' | 'bill_of_lading' | 'goods_receipt' | 'warehouse_transactions' | 'delivery_note_pod'
  | 'invoice' | 'purchase_order' | 'sales_order' | 'catch_certificate' | 'landing_record' | 'raw_material_receipt'
  | 'production_record' | 'trace_workbook' | 'movement_register' | 'mass_balance' | 'qa_record' | 'loading_record'
  | 'certificate' | 'email' | 'trace_report' | 'procedure_form' | 'photo' | 'other';

export type RefKind =
  | 'lot' | 'pallet' | 'sscc' | 'container' | 'seal' | 'po' | 'so' | 'customer_order' | 'invoice' | 'bol'
  | 'grn' | 'delivery_note' | 'packing_list' | 'trip' | 'advice' | 'contract' | 'catch_cert' | 'gtin' | 'other';

export type EventType =
  | 'harvest' | 'landing' | 'receive' | 'transform' | 'pack' | 'ship' | 'store' | 'dispatch' | 'deliver' | 'dispose' | 'sample';

export interface XRef { kind: RefKind; value: string; page?: number | null }
export interface XQty { code?: string | null; quantity?: number | null; uom?: string | null }

export interface XEvent {
  type: EventType;
  date?: string | null;          // ISO yyyy-mm-dd (or with time)
  date_end?: string | null;
  location?: string | null;      // where it happened (facility, port, vessel)
  from_party?: string | null;
  to_party?: string | null;
  product?: string | null;
  lots?: XQty[];                 // lots handled in this event, with quantity if stated
  input_lots?: XQty[];           // transform only: what went in
  quantity?: number | null;      // total for the event
  uom?: string | null;
  container?: string | null;
  seal?: string | null;
  vessel?: string | null;        // fishing vessel for harvest/landing, ship name for ship
  refs?: XRef[];
  page?: number | null;
  evidence?: string | null;      // short quote or description of where on the page
}

export interface XUnit {
  id?: string | null;            // pallet / case / unit id as printed
  sscc?: string | null;
  container?: string | null;
  lots?: XQty[];                 // what is on it
  label_lot?: string | null;     // lot printed on the label, if different from contents
  quantity?: number | null;
  uom?: string | null;
  best_before?: string | null;
  refs?: XRef[];
  note?: string | null;
  page?: number | null;
}

export interface XLot {
  code: string;
  role?: 'finished' | 'raw_material' | 'ingredient' | 'packaging' | 'unknown' | null;
  product?: string | null;
  product_code?: string | null;
  gtin?: string | null;
  production_date?: string | null;
  best_before?: string | null;
  quantity?: number | null;
  uom?: string | null;
  owner?: string | null;
  page?: number | null;
  note?: string | null;
}

export interface XMassBalance {
  lot?: string | null;
  uom?: string | null;
  produced?: number | null;
  discarded?: number | null;
  samples?: number | null;
  in_stock?: number | null;
  shipped?: number | null;
  other?: { label: string; quantity: number }[];
  note?: string | null;
}

export interface XTraceRequest {
  lot_code?: string | null;
  best_before?: string | null;
  product?: string | null;
  direction?: 'forward' | 'backward' | 'both' | null;
  requested_at?: string | null;   // ISO date-time
  deadline?: string | null;
  requester?: string | null;
  customer?: string | null;
  scenario?: string | null;
}

export interface XClaim { field: string; value: string }

/** Column mapping for one table inside a spreadsheet tab, so every row can be read in code. */
export interface XSheetTable {
  sheet: string;
  header_row: number;             // 1-based row number in the sheet
  stage: Stage;
  party?: string | null;          // who keeps this record (warehouse, factory...)
  default_lot?: string | null;    // lot that applies to all rows when no lot column
  default_uom?: string | null;
  type_values?: { value: string; event: EventType }[];  // e.g. REC -> receive, SALE -> dispatch
  columns: { field: RowField; header: string }[];
}

export type RowField =
  | 'record_type' | 'date' | 'product_code' | 'product' | 'lot' | 'best_before' | 'production_date' | 'pallet_id'
  | 'customer_pallet_id' | 'sscc' | 'container' | 'seal' | 'quantity' | 'uom' | 'order_ref' | 'customer_ref'
  | 'customer' | 'supplier' | 'location' | 'trip' | 'dispatch_note' | 'packing_list' | 'po' | 'note';

export interface Extraction {
  doc_type: DocType;
  title: string;
  issuer?: string | null;
  document_date?: string | null;
  languages?: string[];
  readable: 'yes' | 'partial' | 'no';
  readability_note?: string | null;
  summary: string;
  parties?: { name: string; role: 'producer' | 'factory' | 'supplier' | 'warehouse' | 'carrier' | 'customer' | 'brand_owner' | 'vessel' | 'port' | 'other'; country?: string | null; address?: string | null }[];
  refs?: XRef[];
  lots?: XLot[];
  units?: XUnit[];
  events?: XEvent[];
  mass_balance?: XMassBalance[];
  kdes?: { name: string; value: string; page?: number | null }[];
  trace_request?: XTraceRequest | null;
  report_claims?: XClaim[];
  lot_code_notes?: string | null;   // how this issuer writes lot codes, if it can be told
  sheet_tables?: XSheetTable[];
}

/* ------------------------------------------------------------------ */
/* 3. Normalized model used by the trace engine                        */
/* ------------------------------------------------------------------ */

export type Stage =
  | 'source' | 'raw_receipt' | 'production' | 'packing' | 'factory_dispatch' | 'transport'
  | 'warehouse_receipt' | 'warehouse_dispatch' | 'warehouse_stock' | 'customer_delivery' | 'other';

export const STAGE_ORDER: Stage[] = [
  'source', 'raw_receipt', 'production', 'packing', 'factory_dispatch', 'transport',
  'warehouse_receipt', 'warehouse_stock', 'warehouse_dispatch', 'customer_delivery',
];

export const STAGE_LABEL: Record<Stage, string> = {
  source: 'Source / origin', raw_receipt: 'Raw material in', production: 'Production', packing: 'Packing & labelling',
  factory_dispatch: 'Factory dispatch', transport: 'Shipping', warehouse_receipt: 'Warehouse in',
  warehouse_stock: 'Warehouse stock', warehouse_dispatch: 'Warehouse out', customer_delivery: 'Customer', other: 'Other',
};

/** Stage name in the trace's own terms: seafood starts at the catch or farm, other food at its raw materials. */
export function stageLabel(st: Stage, seafood?: boolean): string {
  if (st === 'source' && seafood !== undefined) return seafood ? 'Catch / farm' : 'Raw materials';
  return STAGE_LABEL[st];
}

export interface Ident { kind: RefKind; value: string; norm: string }

/** One fact in the model: an event, a pallet, a sheet row or a lot record, tied to its document. */
export interface Rec {
  id: string;
  docId: string;
  src: 'event' | 'unit' | 'row' | 'lot';
  stage: Stage;
  event?: EventType;
  date?: string;
  dateEnd?: string;
  party?: string;              // who did it / where
  counterparty?: string;       // shipped to / received from
  product?: string;
  productCode?: string;
  lots: { code: string; norm: string; qty?: number; uom?: string }[];
  inputLots?: { code: string; norm: string; qty?: number; uom?: string }[];
  labelLot?: string;
  qty?: number;
  uom?: string;
  bbe?: string;
  prodDate?: string;
  ids: Ident[];
  vessel?: string;
  note?: string;
  page?: number;
  evidence?: string;
  sheetRow?: string;           // "Tab!12" for sheet rows
  lotSource?: string;
  user?: { by?: string; at: string; fields: (keyof KdeEntry)[]; added?: boolean };   // values typed by the user
  cte?: string;                 // event type chosen by the user (e.g. Transshipment)
  xk?: Record<string, string>;  // standard-specific KDEs typed by the user
}

/** KDE values typed by the user: corrections to a record read from a document, or a whole event nobody sent. */
export interface KdeEntry {
  lot?: string; product?: string; quantity?: string; unit?: string; location?: string; counterparty?: string; date?: string;
  reference?: string; lotSource?: string; container?: string; seal?: string; pallet?: string; sscc?: string; po?: string; so?: string;
  grn?: string; delivery_note?: string; vessel?: string; note?: string;
  [std: `x:${string}`]: string | undefined;   // standard-specific KDEs (GDST: species, catch area, gear…)
}
export interface UserEvent { id: string; stage: Stage; cte?: string; values: KdeEntry; by?: string; at: string }

export interface Doc {
  id: string;                  // = part id
  name: string;
  partKind: PartKind;
  parentId?: string;
  path?: string;
  internal?: boolean;          // from a "Do not send" folder: read for the trace, never shared
  sameAs?: string;             // the same document in another format (read once)
  status: 'queued' | 'reading' | 'done' | 'failed' | 'empty' | 'skipped' | 'unsupported';
  error?: string;
  note?: string;
  extraction?: Extraction;
  email?: EmailMeta;
  size: number;
  mime: string;
  pages?: number;
  model?: string;
  ms?: number;
  usage?: { input: number; cached: number; output: number; thinking: number; calls: number };
  usageBy?: Record<string, { input: number; cached: number; output: number; thinking: number; calls: number }>;   // per model, for exact cost
  full?: boolean;              // read with the full model on the next run
}

export type Severity = 'critical' | 'major' | 'minor' | 'info' | 'ok';

export interface Finding {
  id: string;
  sev: Severity;
  title: string;
  detail: string;
  impact?: string;             // what it means in a recall
  stage?: Stage;
  docs: string[];
  source: 'rule' | 'ai';
  ask?: { to: string; question: string };   // smart-form request
  cat?: FindingCat;
  items?: string[];            // affected files / shipments / pallets, shown as a list
  key?: string;                // stable across re-runs, to remember what the user did with it
}

export type FindingCat = 'break' | 'quantity' | 'documents' | 'ai';
export interface FindingState { status: 'answered' | 'accepted'; note?: string; by?: string; at: string; docIds?: string[] }

export interface Profile {
  party: string;
  contact?: string;            // email for requests
  country?: string;
  formatOk?: boolean;          // the person confirmed (true) or rejected (false) the lot code format
  notMerge?: string[];         // companies the person said are different
  firstTrace?: { name: string; at: string };
  roles: string[];
  docTypes: string[];
  lotExamples: string[];
  lotNotes: string;
  userNotes: string;
  cases: string[];
  updated: string;
}

export interface CaseMeta {
  id: string;
  name: string;
  created: string;
  lot: string;                 // target lot
  aliases: string[];
  bbe?: string;
  direction: 'forward' | 'backward' | 'both';
  requestedAt?: string;        // clock start
  completedBy?: string;
  docs: Doc[];
  parts: Part[];
  aiReview?: AiReview;
  reportEdits?: Record<string, string>;
  autoName?: boolean;
  findingStates?: Record<string, FindingState>;
  kdeEdits?: Record<string, KdeEntry & { by?: string; at: string }>;   // record id -> corrected values
  userEvents?: UserEvent[];
  kdeDecisions?: Record<string, { value: string; unit?: string; by?: string; at: string }>;   // event|line|key -> value a person confirmed or chose
  kdeAi?: import('./kevents').AiKdeReview;                         // AI check of the KDE events
  splitFrom?: string;          // name of the upload this trace was split from
  splitDismissed?: boolean;    // the person chose to keep the documents as one trace
  standard?: 'auto' | 'fsma' | 'gdst_wild' | 'gdst_farm';   // KDE standard; auto = by commodity
  blocked?: string;            // reading paused: daily quota or credits ran out
  readStarted?: string;
  readFinished?: string;
  status: 'filed' | 'processing' | 'ready';   // filed = uploaded, waiting for Run trace (no AI yet)
  shipment?: string;           // shipment name given at upload (or the folder / file name)
  uploadedAt?: string;
  tracedBefore?: string;       // name / ID of an earlier trace with the same files
  traceId?: string;            // e.g. WWF-0142, given when the trace is run
  tracedAt?: string;
  lastChange?: string;
  closedAt?: string;           // report downloaded: trace closed
  asks?: Record<string, Ask>;  // Resolve rows sent to a supplier (row id -> ask)
  acceptedMissing?: Record<string, { by?: string; at: string }>;   // Resolve rows accepted as missing
  requests?: SupplierRequest[];
}

/** A Resolve item put on a supplier's request. */
export interface Ask { who: string; label: string; question: string; sev?: Severity; at: string; needsFile?: boolean; answer?: string; answeredAt?: string; files?: string[] }
/** One no-login form per supplier, stored on the server (token in the link). */
export interface SupplierRequest {
  token?: string;              // set once created on the server
  who: string; contact?: string; replyBy?: string; message?: string;
  items: { id: string; question: string; sev?: Severity; needsFile?: boolean }[];
  status: 'draft' | 'sent' | 'opened' | 'replied';
  sentAt?: string; openedAt?: string; repliedAt?: string;
  answers?: { id: string; text?: string; files?: { name: string; size: number; index: number }[] }[];
  applied?: boolean;           // answers copied into Resolve and files added to the trace
  replyName?: string; replyEmail?: string;
}

export interface AiReview {
  at: string;
  model?: string;
  usage?: { input: number; cached: number; output: number; thinking: number; calls: number };
  narrative: string;
  findings: { sev: Severity; title: string; detail: string; impact?: string; docs?: string[]; ask_to?: string; ask_question?: string }[];
  report_check: { field: string; reported: string; evidence: string; status: 'matches' | 'differs' | 'not_in_evidence' | 'missing_in_report'; note?: string }[];
  lot_aliases?: string[];
  error?: string;
  sig?: string;        // what the trace looked like when reviewed (reviewSig)
}
