# SFS Trace

Digital traceability prototype. Drop in any set of trace documents: scanned or text PDFs, handwritten forms, photos, Excel/CSV, Word, Outlook `.msg`/`.eml` (attachments are unpacked) and `.zip` or whole folders. You get:

1. **Reading (Gemini):** every file is read with vision, in any language. Gemini pulls out the key data elements (KDEs): lots, pallets/SSCCs, containers, seals, PO/SO/customer orders, GRNs, delivery notes, best-before and production dates, quantities and units, vessels, catch certificates, mass balances, and any trace request or report claims. Each value is tied to its page.
   For spreadsheets, Gemini maps the columns and the code then reads **every row**, so large warehouse exports are never summarised or cut short.
2. **Linking and tracing (rules, no AI):** records are joined by lot, pallet/SSCC, container, seal, PO, trip, packing list and order numbers, so you can follow them forward (where did the lot go) and backward (raw lots, landings, catch). Mistyped references (5N41540A vs SN41540A) are still linked and are flagged. A copy of a document sent twice is counted once.
3. **Checks:** where the lot code stops being recorded, mixed or relabelled pallets, supplier vs receiving quantity gaps, best-before mismatches, seal or container conflicts, POD coverage per order, a cargo ship named as the fishing vessel, unmatched BOL references, dates out of order, mass balance, stock still on hand that includes other lots, and empty or unreadable files.
4. **AI review (Gemini):** cross-reads the linked trace for anything the rules missed, compares a submitted trace report claim by claim, and writes a plain-English summary.
5. **Outputs:** a traceability summary report filled in from the documents (WWFc020 fields; editable, exports to .docx), a KDE spreadsheet per Critical Tracking Event (FSMA 204 layout, .csv), smart-form requests for each gap, and supplier profiles that learn each company's lot-code format and are fed back into later readings.

## Checks: request, add or accept
Each point on the Checks tab is one line, grouped by what it is about: where the trace breaks, quantities and stock, documents, and extra points from the AI review. Click a point to see the detail, the affected items and the evidence. Then:
- **Request from …** drafts a short email asking for exactly what is missing.
- **I have this information** lets you type the answer and/or attach the document. A typed answer is saved as a small text document, read and linked like any other, and the checks run again. Re-sending a file that arrived empty replaces the empty copy.
- **Accept as is** records that the point is known and why.
Answered and accepted points move to **Dealt with**, and the report lists them with your notes.

## KDEs: fill and add events
The KDEs tab lists every event by Critical Tracking Event (harvest, landing, receiving, transformation, packing, shipping, delivery), with the FSMA 204 KDEs. Missing required values show as amber **+ add**. Spreadsheet lines are grouped into one event per document, step, container or order, and day.
- Click a row to correct a value or fill a gap. On a grouped event, the value applies to every line.
- **+ Add event** records an event nobody sent a document for (for example a receipt or a POD), with the KDEs and the linking keys (container, seal, pallet/SSCC, PO, sales order, GRN, delivery note, vessel).
What you type joins the trace at once, with no AI call: links, chain, quantities and checks update. Your values are marked as yours, and the CSV export has an "Entered by user" column. A delivery you confirm counts as proof of delivery. **Undo my changes** and **Remove event** take them back out.

## Demo reset
**Clear all data** (top right) removes every trace, uploaded file, report edit and supplier profile from the browser and from the server's memory.

## Run in Google AI Studio
1. Upload this folder (zip) or import the GitHub repo into **Build**.
2. In **Secrets**, check that `GEMINI_API_KEY` is set.
3. Run. The pill at the top right shows **Gemini connected**.

Model: the server tries `gemini-3.8-flash`, then 3.7 / 3.6 / 3.5 Flash, `gemini-3-flash-preview` and `gemini-2.5-flash`, and keeps the first one your key can use. To force a model, set `GEMINI_MODEL`.

## Credits and speed
- **Thinking set to low.** Gemini bills its hidden reasoning ("thinking") as output tokens, and that was most of the cost. Reading a document needs little of it. Set `SFS_THINKING=off|low|medium|high` (default `low`).
- **Two models.** Typed documents (emails, Word, spreadsheets, typed PDFs) go to the cheaper Flash-Lite model. Scans, handwriting and photos go to Flash. If Flash-Lite comes back empty on a PDF, the file is read once more with Flash. For any document, the **Read again (full model)** button forces Flash. Set `GEMINI_MODEL_LITE` to choose the cheap model; set it to the same name as `GEMINI_MODEL` to turn the cheap tier off.
- **Cached instructions.** The fixed instructions go first as the system instruction, so Gemini's implicit cache bills repeat calls for them at the cached rate.
- **Shorter output.** Repeated log sheets are summarised per lot or per day. Output is capped per document, and quoted email threads are shortened.
- **Fewer calls.** Duplicates (same file, or another copy with the same name and size), email signature images, empty files and procedure, template or photo files are not sent. Use **Read anyway** to read one. You can also **Skip** a waiting file.
- **Paced calls.** The server sends at most 3 Gemini calls at once (`SFS_MAX_CONCURRENT`). On a rate limit it waits as long as Gemini asks, drops to fewer calls at once, and speeds up again after 2 quiet minutes. Files are retried, not failed. If the daily quota or credits run out, reading pauses with a message and a **Resume** button, and a model whose daily quota is used up is skipped in favour of the next one.
- **Token meter.** The trace header shows the tokens used, and each document shows its own count, so you can see what is expensive.

## Run locally
```
npm install
GEMINI_API_KEY=... npm run dev        # http://localhost:3000
```
Production: `npm run build && npm start`.

## How it is built
- `server.ts`: Express server. It serves the app, takes uploads and runs every Gemini call, so the key never reaches the browser. Long scans run as background jobs that the browser polls.
- `server/ingest.ts`: unpacks emails (with attachments, including nested emails), zips, Word, Excel/CSV, PDF and images. It flags 0-byte files (for example OneDrive placeholders) and skips email signature images.
- `server/prompts.ts`: the extraction and review prompts and their JSON schemas.
- `src/lib/engine.ts`: the records, links, trace, shipments and stages.
- `src/lib/checks.ts`: the rule checks.
- `src/lib/kde.ts`, `src/lib/report.ts`: the KDE table, the report and the exports.
- `src/views/*`: the screens. Traces, profiles and file copies are kept in the browser (localStorage + IndexedDB).

## Testing without a key
## KDEs: events that make sense

The KDEs tab shows one card per real event: a catch, a landing, a production batch, a shipment, a receipt, a delivery. It doesn't show one row per document. Each KDE on a card is worked out from every document that mentions it:

- **Candidates with sources.** Every value the documents give is collected with the document it came from. Equal values written differently count as the same: "Skipjack tuna" and "Skipjack (Katsuwonus pelamis)" are one species, and spreadsheet lines of one order are added up.
- **Rules that know the events.** At fishing and landing the fish is raw, so canned or "prepared, preserved" product names and forms are not used, and nor are quantities in cases or pouches. A ministry or authority is never a location or owner, and a catch area is not a landing place. Vessel data comes only from catch and landing documents, never from a bill of lading, because that describes the cargo ship. A weight on a catch certificate issued for a processed export is flagged as possibly the export weight. A catch date after production is flagged. A delivery's receiving location is the customer. Rejected values stay visible as "not used", with the reason.
- **AI check.** After reading, Gemini gets the events with their candidates and rejected values and decides what each KDE should be, with a short reason. It can work out values the documents imply, such as product form "whole round, frozen" from a landing log. Those values are always marked "to confirm". It never brings back a value the rules rejected. It runs automatically after the review, or with "Check with AI" (about 1 to 3 cents).
- **People decide.** Doubtful values show why, with "Confirm" or "Use …" buttons. Any value can be changed. Missing KDEs are chips you click to fill in. Decisions are kept per event and override the documents. They are marked as yours in the CSV.
- **Request missing data.** For each supplier, this writes one message listing the KDEs still missing or to confirm for the events that supplier handled, ready to copy or open in email. Replies can be uploaded to the trace like any document.

The standard follows the commodity. Seafood uses **GDST 1.2**, with the wild-caught events (Fishing, Transshipment, Landing, Processing, Shipping, Receiving) or the farmed ones (Feed mill, Hatchery, Farm harvest, Processing, Shipping, Receiving) and the Basic Universal List KDEs. Everything else uses **FSMA 204**. The choice can be overridden on the tab. Certification KDEs count as required only when the product is sold as certified.

## Timeline, claims and QA

The **Timeline** tab rebuilds the sequence of events from the dates in the documents: the product's journey (source, production, dispatch, transit, warehouse, customer) and the trace exercise itself (request, reply emails, the dates a submitted report gives). It flags steps out of order, documents dated before the event they record, report dates that come before the request, and replies after the deadline, and shows durations (time at sea, time in the warehouse, request to last reply against a 4-hour target). The report's "Timeline of events" is filled from it.

The report also checks each product claim (MSC, ASC, organic, pole & line and similar) against the trace: verified when a certificate code and a linked source document are found, partly verified when only one is, otherwise not verified. QA and food-safety records found among the documents are listed with their key results.

## Testing

`SFS_MOCK_DIR=test/fixtures/gyp npm run dev` replaces Gemini with stored answers for the GYP white-sauce pack, matched by file name. `node test/e2e.cjs "<folder with the GYP documents>" test/shots` runs the whole journey in headless Chrome. A second fixture set for the Horizon tuna pack is in `test/fixtures/horizon`.

## Limits
- This is a prototype: no logins and no shared database. Each browser keeps its own traces.
- The tool cannot add data that was never recorded. When a warehouse books by container, the trace beyond that point is container-level, and the tool says so.
- Very long scanned PDFs (50+ pages of handwriting) can take a few minutes, and may be read only in part. The document view shows when that happened.
