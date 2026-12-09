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

## Team password

Set **`SFS_PASSWORD`** in AI Studio's Secrets (or the server's environment) before you publish. The app then opens on a password screen. Every data, file and AI call needs the sign-in token the server gives after the right password. One shared password covers the whole team. Sign-in happens inside the app, so it also works in AI Studio's sandboxed preview, which blocks form posts. No cookies are used: the token is kept in the browser.

- People stay signed in for 30 days (`SFS_SESSION_DAYS` changes this). "Sign out" is in the top bar.
- Changing the password signs everyone out.
- After 10 wrong attempts from one address, sign-in is blocked for 15 minutes.
- Without `SFS_PASSWORD` the app is open to anyone with the link, and the server log warns about it.

Traces, files and supplier master data are stored in each person's browser. Teammates using the same link each see their own traces, not each other's. Use "Download raw data" to hand a trace to someone else.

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
## Several traces in one upload

You can drop several trace exercises at once (for example a zip with one folder per case). After reading, SFS Trace checks whether the documents form separate groups. If they do, it skips the AI review and shows **"These documents look like N separate traces"** with **Review and split**. How documents are grouped:

1. An email and its attachments stay together.
2. Documents that share a strong identifier (lot, container, bill of lading, PO/SO, delivery note, GRN, SSCC, catch certificate, invoice, packing list) go together. Identifiers printed on most documents are ignored.
3. Spreadsheets and trace workbooks can cover many products. They join the group they share most identifiers with, so one stock sheet cannot glue two cases together.
4. A document with no identifier goes with its folder's group. Without folders, it goes with the group whose companies it names.
5. Groups tracing the same lot written differently (LQ166 / LQ166-19:36I0364L) are merged.
6. A folder whose documents could not be read or linked becomes a group of its own.

The review screen shows each group with its product, lot (editable), document count and trace requests. Documents linked to no group can be kept as their own trace or left out. Splitting keeps every reading, so documents are not read or paid for twice. Each new trace then gets its own AI review. "Keep as one trace" hides the suggestion. A normal single-case upload is never split. Duplicate copies (a re-sent zip) and empty 0-byte files are left out.

`node test/split.cjs <folder with several cases> <screenshots>` tests this end to end in mock mode.

## Seafood or other food

Every trace is either **seafood** or **other food**. Choose it on the New trace screen or change it in the trace header; by default it is detected from the documents (species, catch certificates, landing records, vessels, fish or shellfish products).

- **Seafood, wild-caught or farmed:** GDST 1.2. Fishing, transshipment, landing (or feed mill, hatchery, farm harvest), processing, shipping and receiving, with species, vessels, catch area, gear and certification.
- **Other food:** FSMA 204, using the rule's own Critical Tracking Events and the KDEs it lists for each: Harvesting, Cooling, Initial packing, Transformation (new lot code, input lot codes, date completed), Shipping and Receiving (ship-from / ship-to, traceability lot code source, reference document type and number). There are no fishing, landing or vessel events or fields. The traceability lot code source is filled from the site that produced the lot.

The choice also sets the wording across the app (catch / farm vs raw materials), the timeline, the checks and a hint to Gemini when reading.

## What it costs (AI)

Every Gemini call returns its token counts. The app keeps them per document and per model, and prices them at Google's paid list prices (table and date in `src/lib/cost.ts`):

- **Trace header:** "AI cost" for the trace; hover for reading vs AI review vs KDE check.
- **Documents tab:** the cost of each document, and a summary card with cost per document, per page and per model. "Download usage per document (.csv)" gives one row per document and model with token counts and cost, ready for pricing analysis.
- **Home:** the cost of each trace and the running total and average.

Re-reads, the AI review and the KDE check are included. A model with no known price is shown with a "+" and listed. Your Google Cloud bill is the final word; update `src/lib/cost.ts` when Google changes prices.

## KDEs, the GDST way

The KDEs tab follows GDST's own shape: master data recorded once, plus events.

- **Readiness:** one score for the trace, with four sections: product and fishery, vessels, companies and events. It also flags where the lot code is lost (for example "Lot code lost at Bretts").
- **Product and fishery:** species, item, product form as caught and after processing, origin, catch area, gear, production method, harvest certification. Each is asked for once, however many events use it.
- **Vessels:** one row per vessel with registration, IMO/UVI, flag, authorization, tracking and catch coordinates. These are shared by fishing, landing and transshipment.
- **Companies:** each company that handled the product, with its chain-of-custody code and welfare policy where GDST asks for them.
- **Events:** one line per event (fishing, landing, processing, shipping, receiving) with ✓, "to confirm", the missing event-specific KDEs, or "lot not recorded". Click a line to see only that event's own KDEs (date, place, lot, quantity, references, landing or transshipment authorization).
- **Request missing data:** one message per company, each item asked once. Vessel gaps are grouped ("Registration: all 3 vessels").

Vessel and company values you enter are saved as supplier master data in this browser and reused in later traces ("from the supplier master data"). "Clear all data" removes them too.

Underneath, nothing changed. Every value still comes from the event model: candidates with sources, the rules that know each event (raw product at catch, no authority as a place, fishing vessel vs cargo ship, export weight on catch certificates…), the AI check, and your decisions. A decision on a product, vessel or company fact applies to every event that uses it. The CSV export still has one row per event and line in the standard's layout.

The trace header shows the lot code and the other spellings found in the documents ("Also found as"), with "+ other spelling" to add one by hand. Traces always run both ways.

## Timeline, claims and QA

The **Timeline** tab rebuilds the sequence of events from the dates in the documents: the product's journey (source, production, dispatch, transit, warehouse, customer) and the trace exercise itself (request, reply emails, the dates a submitted report gives). It flags steps out of order, documents dated before the event they record, report dates that come before the request, and replies after the deadline, and shows durations (time at sea, time in the warehouse, request to last reply against a 4-hour target). The report's "Timeline of events" is filled from it.

The report also checks each product claim (MSC, ASC, organic, pole & line and similar) against the trace: verified when a certificate code and a linked source document are found, partly verified when only one is, otherwise not verified. QA and food-safety records found among the documents are listed with their key results.

## Testing

`SFS_MOCK_DIR=test/fixtures/gyp npm run dev` replaces Gemini with stored answers for the GYP white-sauce pack, matched by file name. `node test/e2e.cjs "<folder with the GYP documents>" test/shots` runs the whole journey in headless Chrome. A second fixture set for the Horizon tuna pack is in `test/fixtures/horizon`.

## Limits
- This is a prototype: no logins and no shared database. Each browser keeps its own traces.
- The tool cannot add data that was never recorded. When a warehouse books by container, the trace beyond that point is container-level, and the tool says so.
- Very long scanned PDFs (50+ pages of handwriting) can take a few minutes, and may be read only in part. The document view shows when that happened.
