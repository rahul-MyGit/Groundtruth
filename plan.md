# Implementation plan — PDF extraction and review

## 1. Summary

A reviewer uploads a PDF, receives a version ID, and sees its progress while a worker parses the file and asks an LLM for the fields in `fixtures/expected-fields.json`. Every published field has either a value beside a verified source passage or a visible gap with a reason. A human decision is a separate record. Each version stores the original PDF and keeps its parsed text, results and decisions accessible.

The acceptance demo is the Meridian invoice. After uploading v2, **Due date** and **Total amount** should head the review screen. If all five v1 fields were reviewed, three reviews carry and two fields are pending. If nobody reviewed v1, five fields still await their first approval, but only two are marked **changed**. The other three say **unchanged, never reviewed**. A badge must never grant approval.

The API runs on Node.js with TypeScript and Express 5. The repository README governs acceptance. In particular, use automatic database-driven recovery for lost workers, case-sensitive quote matching after documented typography normalization, string values taken from the verified source passage, and SHA-256 deduplication against the current version only. Unverified evidence remains a gap per the README. Pin a compatible dependency set during implementation and record the versions and live model actually tested. This document describes planned tests and expected results.

## 2. Requirements traceability

T1–T16 identify acceptance checks. Section 12 names the automated regression tests. The final rows cover the rest of the user-facing workflow and handoff.

| Behavior | Mechanism | Acceptance test |
|---|---|---|
| T1 · Prompt upload response | Commit PDF, version and pending run together. Return 202. The API never parses, contacts Redis or waits for a model. | Hold the provider response open, then upload a second PDF with Redis disconnected. Both receipts and status reads are available. |
| T2 · Restart during work | Postgres lease, fenced expiry update on worker loss and automatic redispatch with a new attempt number. | Restart Compose mid-call. Separately kill the worker. A healthy subsequent attempt completes without a click. |
| T3 · No duplicate fields | Claim and publication fences, one successful run per version, unique version/field. | Race two deliveries, replay after commit and release a stale writer after a retry. Assert stable IDs and one row per expected field. |
| T4 · Visible retryable failure | Durable error code and message, built-in SDK retries for transient provider errors, Retry on terminal failure. | Exercise a parser error or a final SDK error. Check UI reason, attempt history and successful retry after fixing the cause. |
| T5 · Redis FLUSHALL | Run row is the outbox. Reconciler reconstructs deliveries from Postgres on boot and every five seconds. | Keep a reviewed document, a terminal failure, queued work and an active run. Flush Redis and restart. Assert history and automatic recovery. |
| T6 · Verbatim evidence or a gap | Full-version literal search after normalization, quote boundaries and typed value support. | An invented quote, a case change or a clipped total produces null. A wrapped, correctly typed source value passes. |
| T7 · Missing field is explicit | One published row per catalogue key including omissions, with a gap code and message. | Market report has six rows, including an income gap with a reason even if the provider omitted the key. |
| T8 · Version-specific text | Immutable parsed text and stored quotes by version. | Fetch v1 after v2. Check that the v1 quote matches v1’s normalized text. |
| T9 · Debuggable LLM calls | Per claim, keep the request and the SDK’s final response or error body. | Use a real provider adapter with a malformed HTTP response. Retrieve both bodies for the correct attempt after restart. |
| T10 · Preserve supported reviews | Relocate old passage anywhere in new text, compare values, link inherited review. | Move a passage to another page, vary model quote boundaries and carry a corrected value with its note. |
| T11 · Show changes in context | Persist baseline/previous field and change reason. | Same number with old passage removed becomes pending. Detail shows both passages and the previous effective review. |
| T12 · History survives | Append-only versions, successful values, review revisions and calls. | Read v1 and its review history after v2 publication, a manual review and a flush. |
| T13 · Upload while extracting | The new version becomes current at once. The older run is not fenced: it finishes and publishes as a read-only historical version. The newer run is claimed only after every earlier run is terminal. | Hold v1's model response, upload v2 (202, current, queued), release v1. v1 publishes read-only and v2 then compares against v1. If v1 fails instead, v2 compares with the latest earlier success. |
| T14 · Exactly two invoice fields changed | Field change status is independent of review status. | Run the fixture twice from a clean seed, with and without v1 reviews. Check both count sets in section 8. |
| T15 · Root Compose, seed v1 only | One-shot migration/seed and real extraction via worker. | Root Compose up on a clean volume produces three v1s. Interrupt init, repeat boot and verify no v2 or duplicate work. |
| T16 · Working monorepo | pnpm workspace graph, real Turbo build/test/lint tasks. | From a clean checkout build all apps, run suites and lint. Introduce a failing assertion or lint violation in a disposable test checkout and verify the root task fails. |
| HTTP, progress and review UX | Four current statuses, exclusive review counts, polling, previous values, review preconditions. | Browser walks list → quote → approve/correct → upload revision → history. Race two different decisions from separate tabs. |
| Delivery | Automate failure drills, document decisions and cuts, check submission links. | Follow the final README from a clean checkout and check every submitted link signed out. |

## 3. Monorepo layout

| Workspace | Responsibility and reason for the boundary |
|---|---|
| `apps/api` | Express 5 routes for uploads, reads and reviews, with multer for multipart input and shared Zod schemas for request validation. HTTP can keep serving when the worker, provider or Redis is unavailable. |
| `apps/worker` | BullMQ consumer and reconciler, pinned unpdf parser and a small LLM adapter. All queue access belongs here. Killing this process is a supported recovery test. |
| `apps/web` | Next.js list, detail and history pages. It consumes HTTP contracts and holds no database or provider credentials. |
| `packages/contracts` | Zod wire schemas, inferred TS types and the catalogue built from the single supplied expected-fields JSON. API, web and worker agree on names, units, nulls and status. |
| `packages/core` | Pure functions for value parsing, evidence matching, carry decisions and progress buckets. The API validates corrections with the same rules the worker uses for extracted values. Tests need no services. |
| `packages/db` | Drizzle schema, reviewed SQL migrations, transactions, state transitions and two PDF functions, `writeVersionPdf(tx, version, bytes)` and `readVersionPdf(versionId)`. API, worker and init share ingestion and persistence invariants. |

Contracts have no app dependencies. Core consumes contracts; db can use both. Apps never import another app. Keep provider, queue and parser helpers in their sole caller. Root owns fixtures, Compose, common TS/ESLint settings, pnpm lockfile and Turbo config. Use typed workspace imports. Root `build`, `test`, `lint` invoke Turbo tasks. Build upstream packages first with `^build`, cache emitted JS/declarations and Next's build outputs, and include the catalogue and root config in task inputs. Test runs real unit/adapter suites and lint runs ESLint. Run DB/Redis/Compose suites against isolated services with caching disabled. Migrations and seed are never cached. Use one workspace Docker build with frozen dependencies and named app targets.

## 4. Architecture

```mermaid
flowchart LR
    Web["Next.js web"] -->|Upload, poll, review, retry| API["Express 5 API"]
    subgraph PG["Postgres"]
        Files[("PDF bytes and SHA-256 on version")]
        Rows[("Runs, text, calls, values and reviews")]
    end
    API -->|Save version PDF in upload transaction| Files
    API -->|Commit work intent, read status, save reviews| Rows
    W["Worker and reconciler"] -->|Read PDF by version| Files
    W -->|Claim, log, renew lease and publish| Rows
    W -->|Enqueue run and attempt| Q[("Redis / BullMQ")]
    Q -->|Deliver run and attempt| W
    W -->|Page text and structured schema| L["LLM"]
    L -->|Final SDK response| W
```

The two boxes inside Postgres participate in one upload transaction. Redis coordinates delivery. Every fact a reviewer can see comes from Postgres.

### Upload and extraction

```mermaid
sequenceDiagram
    participant Web as Next.js
    participant API as Express 5
    participant DB as Postgres
    participant W as Worker and reconciler
    participant Q as BullMQ
    participant L as LLM
    Web->>API: POST document with PDF
    API->>DB: TX-Upload commit version, PDF bytes and pending run
    API-->>Web: 202 with version and run IDs
    W->>DB: Indexed scan for eligible runs
    W->>Q: Add job for next attempt
    Q-->>W: Deliver run and attempt
    W->>DB: TX-Claim pending to processing, increment attempt, set lease
    DB-->>W: Claim committed
    W->>W: Load PDF and parse in memory
    Note over W,L: No database transaction spans parsing or the provider call
    W->>L: Call SDK with 60 s deadline and built-in retries
    L-->>W: Raw response or error
    W->>W: Record final SDK response and validate values and quotes
    alt Validated result, including field gaps
        W->>DB: TX-Publish fence, insert text, fields, gaps and reviews, mark succeeded
    else Attempt error
        W->>DB: TX-Fail fence, save final error and mark failed
    end
    Web->>API: Refresh detail for the last observed processing run
    API-->>Web: Published fields and quotes, or run status and failure reason
```

The first commit acknowledges receipt. The publication commit makes all expected fields available together, so progress never counts half an invoice.

### Revision during work and carry-over

```mermaid
sequenceDiagram
    participant Web as Next.js
    participant API as Express 5
    participant DB as Postgres
    participant Old as Older worker
    participant W as Current worker
    participant Q as BullMQ
    participant L as LLM
    Note over Web,DB: v1 was extracted. An optional intermediate revision is still processing.
    Web->>API: Upload revised PDF
    API->>DB: Lock document and compare SHA-256 with current version
    alt Current digest matches
        API-->>Web: 200 current version and existing run
    else Digest differs from current, including a rollback
        API->>DB: TX-Upload commit version and bytes, create pending run
        API-->>Web: 202 new current version
        opt Older version is still extracting
            Old->>DB: TX-Publish or TX-Fail as read-only history
        end
        W->>DB: Scan pending runs
        W->>Q: Enqueue next attempt
        Q-->>W: Deliver
        W->>DB: TX-Claim once no earlier version has an active run, commit processing lease
        W->>W: Load bytes, parse in memory and log request
        W->>L: Re-extract expected fields
        L-->>W: Fresh values and quotes
        W->>W: Record final SDK response
        W->>W: Validate new fields
        W->>DB: Begin TX-Publish, lock document then run, check fence and read latest earlier successful version
        W->>W: Locate old evidence and compare values under the lock
        W->>DB: Commit TX-Publish with parsed text, results, audit, copied reviews and succeeded status
        Web->>API: Refresh detail for the last observed processing run
        API-->>Web: Changed fields and previous decisions, unchanged fields labeled
    end
```

An older extraction is never fenced by a newer upload. It finishes and publishes as a previous, read-only historical version. It is no longer current. The newer run waits in pending until every earlier run is terminal, so its baseline is chosen once: the older version if it succeeded, otherwise the latest earlier success. A failed intermediate version contributes no published values.

### Crash, FLUSHALL and automatic recovery

```mermaid
sequenceDiagram
    participant Test as Test driver
    participant A as Worker A
    participant DB as Postgres
    participant Q as Redis / BullMQ
    participant B as Restarted worker and reconciler
    A->>DB: TX-Claim attempt 1 with 30-second lease
    Test->>A: Kill during LLM request
    Test->>Q: FLUSHALL in isolated stack
    Test->>B: Restart stack
    B->>DB: One indexed query on boot and every 5 s
    Note over DB,B: Other pending runs can be dispatched immediately
    B->>DB: Fence expired claim 1 and return run to pending
    B->>Q: Add job run-ID-a2 from durable row
    Q-->>B: Deliver attempt 2
    B->>DB: TX-Claim attempt 2, commit lease
    B->>B: Reparse and re-extract outside a transaction
    B->>DB: TX-Publish result for live attempt 2
    opt Paused-worker variant of the same test
        A->>DB: Resume and try to publish attempt 1
        DB-->>A: Zero rows, discard stale result
    end
```

The resumed writer is a companion test with a paused process. A real killed process cannot resume. In either case Redis may forget the entire queue and Postgres still decides which attempt may publish.

## 5. Postgres schema

```mermaid
erDiagram
    DOCUMENTS ||--|{ DOCUMENT_VERSIONS : has
    DOCUMENT_VERSIONS o|--o{ DOCUMENT_VERSIONS : baseline_for
    DOCUMENT_VERSIONS ||--o| PARSED_TEXT : parsed_as
    DOCUMENT_VERSIONS ||--|{ EXTRACTION_RUNS : requests
    EXTRACTION_RUNS ||--o{ LLM_CALLS : audits
    EXTRACTION_RUNS ||--o{ EXTRACTED_VALUES : publishes
    DOCUMENT_VERSIONS ||--o{ EXTRACTED_VALUES : owns
    EXTRACTED_VALUES o|--o{ EXTRACTED_VALUES : previous_for
    EXTRACTED_VALUES ||--o{ REVIEWS : receives
    REVIEWS o|--o| REVIEWS : source_review
    EXTRACTED_VALUES {
        text quote "nullable for a gap"
    }
    EXTRACTION_RUNS {
        int attempt
        timestamptz lease_until
    }
```

Document IDs are text to preserve manifest IDs. Other generated IDs are UUIDs. Use database-generated UTC timestamps (`timestamptz`). Below, `?` means nullable. All FKs restrict deletion. Compute current version from the highest number under the document lock. A second mutable current pointer would need its own consistency checks.

| Table and purpose | Columns, keys and checks | Indexes for the actual reads |
|---|---|---|
| `documents` · stable identity | `id text PK, type text, title text, created_at`. Type is one of the three catalogue types. Title is nonblank. | `(created_at DESC,id)` for list order. |
| `document_versions` · original upload and comparison baseline | `id PK, document_id FK, number int > 0, filename text, pdf_bytes bytea, sha256 bytea, baseline_version_id? self FK, created_at`. Unique `(document_id,number)`. The 32-byte digest may repeat across versions so v3 can restore v1's bytes. Baseline is set on successful publication, belongs to the same document and has a smaller number. | The unique version-number index finds the current row and its digest in descending version order. Read bytes only for parsing. |
| `parsed_text` · immutable source for validation and UI | `version_id PK/FK, raw_text text, parser_build text, normalizer_version text, created_at`. Join pages with one form feed. | PK for all version-text reads. Normalize the full text in memory. |
| `extraction_runs` · outbox, state and loss-recovery claim count | `id PK, version_id FK, run_no int, status text, attempt int default 0, lease_until?, error_code? text, error_message? text, created_at, finished_at?`. Unique `(version_id,run_no)`. Check 0 ≤ attempt ≤ 3 and run_no > 0. Status is pending/processing/succeeded/failed. A pending run must have attempt < 3. Only processing has a lease. Terminal states have a finish time; failed needs a reason. | Partial unique version indexes for one pending/processing run and one succeeded run. Partial indexes on `id` for pending and `(lease_until,id)` for processing. |
| `llm_calls` · outbound call audit saved by TX-Publish/TX-Fail | `id PK, run_id FK, attempt int > 0, provider text, model text, prompt_version text, request_body text, response_body? text, http_status? int, provider_request_id? text, outcome text, started_at, finished_at?, usage? jsonb`. Unique `(run_id,attempt)`. A call may end without a response body. | Unique index serves run/attempt debug reads. |
| `extracted_values` · one machine observation per field/version | `id PK, version_id FK, run_id FK, field_key text, field_type text, value? text, gap_code? text, gap_reason? text, previous_value_id? self FK, change_status text, change_reason text, quote? text`. Exactly one canonical value or a gap with code and nonblank reason. A found value requires a verified quote string. A gap has a null quote. Change status new/unchanged/changed. Unique `(version_id,field_key)`. | Unique key handles detail, previous-field lookup and deduplication. |
| `reviews` · append-only decisions | `id PK, value_id FK, revision int > 0, action text, corrected_value? text, note? text, source_review_id? FK → reviews, decided_at, created_at`. Approve has no correction, correct requires one. Copies preserve original decision time and set `source_review_id` to the baseline review. | Unique `(value_id,revision)` serves latest decision; index on `source_review_id` for provenance. |

One publication function enforces the cross-row rules: the run owns the version, the key set equals the catalogue, previous values match baseline/key, and each normalized quote occurs in that version’s normalized text. Each found value has one verified quote on the value row; a gap has none. The carried card shows the fresh quote on the current value and the prior version's quote through `previous_value_id`. The latest review determines effective value and bucket. Inheritance is recorded with `source_review_id` on copied reviews in the same TX-Publish commit. A human re-review appends another row and retains that chain. Use explicit column lists in query functions to keep PDFs and raw call bodies off summary paths.

## 6. Redis/Postgres consistency

**Four transaction types govern the extraction write path.** TX-Upload through TX-Fail below name database transactions only; T1–T16 in section 2 are acceptance-test IDs. TX-Publish and TX-Fail are alternative outcomes of a claimed attempt. The reconciler’s expiry update and Retry’s new-run insert each change run state with a single statement. Redis carries only `{runId, attempt}`, with job ID `run-<id>-a<attempt>`, BullMQ `attempts: 1` and removal on completion/failure. Postgres owns the status, claim count and lease. Set **`WORKER_CONCURRENCY=2`** on the consumer so at most two provider calls run per worker process; scale out with additional worker containers.

| Transaction | What commits together |
|---|---|
| **TX-Upload** | Lock the document. Compare the upload to the **current** digest. A match returns 200 and the existing run. Otherwise insert the version with its bytes and SHA-256 and insert a **pending** run with attempt 0. Earlier runs are left to finish. Create the document here on first upload. Commit before returning 202. Restoring older bytes creates the next current version. |
| **TX-Claim** | One conditional UPDATE requires the run ID, pending status, `attempt = message.attempt - 1`, `attempt < 3` and no pending/processing run on an earlier version of the same document. Set status to **processing**, increment attempt and set lease_until to database time + 30 s. Commit immediately. Zero rows means stale or duplicate delivery, or an earlier version still running; the run stays pending and the reconciler redispatches it. Parse and call the provider after commit with no transaction or checked-out transaction connection held. |
| **TX-Publish** | Lock document then run. Fence the row with `WHERE id = :runId AND attempt = :attempt AND status = 'processing'` and a live lease. Using that locked version, write `parsed_text`, one `extracted_values` row per expected field (including null gaps with reasons), verified quotes on value rows, baseline/previous references, copied reviews with `source_review_id` and the call audit. Mark succeeded and clear the lease as the final guarded update. Check actual DB time after lock waits. Any failed fence or insert rolls **everything** back. |
| **TX-Fail** | Under the live attempt/status fence, record the error and any final SDK response or error body, set failed and finished_at, and clear the lease. Parsing errors, invalid output and errors returned by the SDK all follow this path. Only a lost worker can trigger automatic redispatch, as described below. |

Redis hands each run to exactly one of N workers and caps how many provider calls run at once. It holds only `{runId, attempt}` tokens. If it loses them, the reconciler reissues them from Postgres within one **5 s** tick. Postgres decides what should run; Redis decides which worker runs it and how many at once.

**Redis is used for / not used for**

| Use | What it buys | After `FLUSHALL` | Why Postgres still decides |
|---|---|---|---|
| BullMQ queue delivering `{runId, attempt}` | Each run goes to exactly one of N workers by push, so workers do not each poll and race on Postgres. | Waiting jobs vanish; the reconciler reissues them from `pending` rows within one **5 s** tick. | The run row is the work order. A job is only a hint to try TX-Claim. |
| Deterministic job ID `run-<id>-a<attempt>` | The **5 s** reconciler can re-add the same job every tick without piling up duplicates. | Dedup memory is gone, so a duplicate delivery is possible. | TX-Claim matches zero rows for the duplicate, so it is a no-op. |
| Worker `concurrency` | Caps simultaneous provider calls per worker process. | Nothing is stored, so nothing is lost. | The cap is not truth. |

**Not used for:** job state or results on status reads; BullMQ retries or backoff as the retry owner; BullMQ stalled-job recovery as the crash mechanism; Redis leases or heartbeats; Redis locks for per-document ordering; cache of list, detail or progress; progress counters with `INCR`; pub/sub or SSE for live status; API-side enqueue or wake-up publish; reconciler as a BullMQ repeatable job; upload rate limiting or idempotency keys. Keep payloads to IDs only; validate job shape and let TX-Claim decide; do not publish the Redis port to the host.

**Between TX-Claim and TX-Publish/TX-Fail.** Parse and validate in memory. Make one logical SDK call per claim, with its built-in retries for transient transport/provider failures and a 60 s deadline covering the call. The heartbeat interval and lease duration are configurable for tests and default to 10 s and 30 s respectively. Each heartbeat uses a fenced UPDATE to extend the live lease from DB time. If renewal errors, retry on the next heartbeat tick, and abort the attempt only if renewal affects zero rows. Any extraction error that reaches the worker ends the run in TX-Fail with a visible Retry. A field with bad evidence is a gap in TX-Publish.

**Reconciliation and delivery.** On boot and every **5 s**, one indexed query selects pending runs and expired processing leases. Dispatch pending runs as `attempt + 1`. For a lost worker, conditionally update the exact run ID and attempt only while its processing lease is still expired. Below three claims, clear the lease, set pending and dispatch the next claim. At three, clear the lease and mark failed with an interruption reason and finish time. Concurrent sweeps and duplicate jobs are safe because TX-Claim and the expiry update both check the fence. Redis loss leaves the Postgres work order intact. If TX-Claim matches zero rows, the BullMQ processor returns immediately. For a claimed job it returns only after TX-Publish or TX-Fail commits.

**Shutdown and terminal behavior.** On SIGTERM the Express API drains its HTTP server before closing its DB pool. The worker stops claiming and allows active work to drain. If it exits before finishing, the lost-worker rule applies. Allow 20 s Compose grace. On SIGKILL the first sweep after the 30 s lease expires can detect the loss, normally within 35 s of the last renewal once services are available. An expired processing lease reads as queued while awaiting recovery. Failed runs are never reclaimed. An explicit Retry on a failed current version creates a **new** pending run with its own claim count under the document lock. Concurrent clicks reuse that active run. A successful version cannot be republished.

If Redis alone is flushed, an active worker may still commit under its Postgres lease. If Postgres disappears, reads/writes requiring it return 500, the worker abandons work it cannot fence, and the reconciler resumes when the DB returns. If commit confirmation was lost, re-read durable state before acting. Exactly-once publication is achievable here. Exactly-once billing at the external provider is not.

## 7. Extraction flow and evidence validation

1. After TX-Claim commits, read the version's PDF and parse it in worker memory with pinned unpdf and its bundled PDF.js. Build one raw string, parser build and normalization version in memory. TX-Publish saves that snapshot with its extraction results. If the worker dies first, the next attempt reparses the immutable PDF. Preserve parser line breaks and apply limits of 10 MiB per upload, 25 pages and 80,000 UTF-16 units per version. A blank/image-only PDF takes TX-Fail with `no_text_layer` before any provider call. A short page containing a real value is valid input.
2. Build one native structured-output request for all expected fields of this document type. Use the Anthropic SDK behind one worker adapter, with the SDK’s built-in retries for transient errors. Pin a supported model as the Compose default after a live fixture smoke test, and allow `LLM_MODEL` override. The system prompt requests only explicitly stated values, copied with their printed spelling, along with the **shortest identifying line or clause that includes the full value**, preferably its label. Clearly delimit each numbered page as untrusted source data. A missing field is a valid answer. Avoid using the document title or any seeded answer as evidence.
3. Generate a structured-output object from the document type’s catalogue, with one required property named for each field and no additional properties. Each property contains `value: string|null`, `quote: string|null` and `reason: string|null`. Ask for the printed value (for example, `March 1, 2025`) and its supporting quote. Defensively make any missing expected key a `missing_from_response` gap. A malformed envelope, refusal or unusable response fails the run. A valid object may contain only gaps.
4. Store the JSON request object sent through the SDK and only the final response JSON or error body the SDK returns for that claim, keyed by run ID and attempt in worker logs. Include model, prompt version, status, request ID and provider-reported token usage when available. Hold the same audit data in memory for one `llm_calls` insert inside TX-Publish or TX-Fail; logging needs no separate Postgres commit. Keep the final error body when the SDK supplies it. A killed worker may leave only its emitted logs; the recovery record identifies the interrupted attempt, and a body never received is unavailable.
5. Validate each field against the immutable text of the run's version. A null value becomes `not_found` with a nonblank model reason or a clear default. A missing/blank quote gives `evidence_missing`; no matching source gives `evidence_not_found`; an unparseable typed value gives `invalid_value`; an unsupported value gives `value_not_in_evidence`. Store a null value, a null quote and the gap reason on failure. Other fields still publish. Keep the rejected candidate only in the call log. There is no quote-repair call.

**The exact text normalizer (version 1).** Apply the following in order to the raw version and the candidate quote. Use the same text rules on string values. A small explicit mapping keeps the transformation reproducible and avoids accidentally changing quantities through broad compatibility folding.

1. Map U+2018–U+201B to ASCII apostrophe and U+201C–U+201F to ASCII double quote. Map U+2010–U+2015 and U+2212 to the ordinary hyphen-minus. Preserve other code points, including accents, case, digits and punctuation. Ligature glyphs and other unmapped characters stay as-is.
2. Replace each maximal run of characters with Unicode property `White_Space` by a single U+0020. This includes NBSP, tabs, CR/LF and our page separator U+000C. Trim outer spaces. Preserve a visible hyphen at a line break. Use the same pinned runtime for normalization and tests.
3. Search the full normalized version text for the normalized quote, case-sensitively, using the boundary rule below. One qualifying match suffices, even if the passage occurs several times or crosses a line or page break. Store the verified quote string on the value row.

**Prove the value occurs in the passage.** For strings, find the model's normalized value inside the verified normalized quote **case-insensitively** with the boundary rule below, then store the matching substring from the **document's own spelling** as the canonical value. The quote itself must still match verbatim and case-sensitively. For dates, money, numbers and percentages, compare complete typed tokens in canonical form. This makes the normalized value a member of the normalized quote's typed tokens: the full printed `$5,230.29` contains the integer-cent value `523029`; `March 1, 2025` contains the calendar value `2025-03-01`. Use checked calendar parsing for ISO and English month dates, integer-cent arithmetic for amounts, and exact decimal arithmetic for percentages. Money is US dollars printed with zero or two decimals (`$1,985`, `$2,350.00`); it is parsed from the string into integer cents with no floating point (`$5,230.29` → `523029`, `$1,985` → `198500`). Matching is exact to every decimal: `$5,230.29` does not match `5230.3` or a rounded `5230.290`, and a model value of `5230.28` against a printed `5,230.29` fails. Percentage values are percentage points (`4.2` means 4.2%). Reject unsupported currencies, ambiguous dates and conversions requiring a guess. Keep the verified quote for display.

**Stored form.** Typed values are stored normalized: money as integer cents, dates as ISO, numbers and percentages parsed, and strings as printed in the document. The value must match a whole token in the verified quote.

**Check the quote boundary.** In the normalized document, reject a match if its start or end touches a letter or digit, touches a period or comma that is followed by a digit, or touches a hyphen that is next to a letter or digit. For example, the quote `Total Due: $5,230` ends immediately before `.29` in `Total Due: $5,230.29`, so it cannot support 5230. Apply the same boundary rule when looking for the value within the verified quote. Continue to compare amounts and dates by their typed values.

| Source value in the fixture | Field type | Stored value | What must appear within the matched raw passage |
|---|---|---|---|
| `$5,230.29` | money | `523029` | The complete amount including cents, stored as integer cents (value × 100). The typed parser handles grouping and the dollar sign. |
| `$1,985` | money | `198500` | A whole-dollar print form; storage is integer cents (value × 100). |
| `March 1, 2025` | date | `2025-03-01` | A complete date denoting that day. The lease's end date represents a different day. |
| `(24) months` | number | `24` | A complete numeric token for 24. The model need not derive a number from alphabetic words. |
| `4.2%` | percent | `4.2` | The complete percentage. Keep the unit so it cannot be confused with the fraction 0.042. |
| `INV-2025-0847` | string | `INV-2025-0847` | The full case-preserving identifier, as printed in the verified quote. |

## 8. Carry-over

**Choose the baseline once.** Because a run is claimed only after every earlier version's run is terminal, at publication, under the document lock, find the latest *earlier version of the same document with a successful run*. Record its ID on the version and each same-key predecessor on the new field. Failed revisions remain in the history selector. They never erase the last successful comparison. A successful predecessor's reviews froze when a newer version became current. For a first version with no baseline, mark every field new and pending. For a rollback, use the ordinary extraction and baseline rules. If v1 and v2 both succeeded, restoring v1's bytes creates v3 and shows what changed since v2. The carry-over baseline for that rollback remains v2.

**Compare only validated results.** Let P be the previous machine value, R its latest review, N the new machine value. For a found previous field, take the quote stored on P's value row (the passage the human saw or the model quote if never reviewed). Search for that old normalized passage, case-sensitively, anywhere in the new version with the same boundary rule. Presence anywhere is sufficient. A newly validated quote may have different boundaries.

For two found fields, equal means N equals P's canonical machine value. Compare numbers/dates by the exact typed form. Compare all strings exactly after normalization, using the spelling stored from each document. A quote that cannot be verified in the source is a gap.

| Previous and new observations | Change marker / reason | What to publish |
|---|---|---|
| No earlier successful field | new / no_baseline | New result or gap, pending. |
| Both found, same value, old passage still present | unchanged / evidence_and_value_unchanged | Keep fresh machine evidence on the value row. If R exists, copy its action, correction, note and original decision time with `source_review_id` → R. Prior passage appears on the previous snapshot. Without R, show “unchanged, never reviewed” and keep pending. |
| Canonical values differ, even if old text occurs elsewhere | changed / value_changed | Pending with previous machine value, effective value, quote and review if any. |
| Same value, old passage gone | changed / evidence_changed | Pending with both versions' evidence. Numerical equality alone is insufficient. |
| One gap and one found value | changed / now_missing or now_found | Pending with the previous decision shown. An old gap correction alone cannot authorize a newly extracted field. |
| Both gaps | changed / gap_on_either_side | Pending with the previous effective value, review and gap reason when present. Confirmed-missing on v1 must be re-confirmed on each new version. |

The current value row holds one verified quote. The previous snapshot supplies the prior version's quote for changed and carried cards. Label the old quote as the basis of the inherited decision through `source_review_id` and the previous snapshot. A manual re-review shows the fresh source and records a human decision.

| Invoice field | Fixture change | After a fully reviewed v1 |
|---|---|---|
| `invoice_number` | `INV-2025-0847`, same passage after shifted heading | Carry. |
| `issue_date` | `2025-09-14`, also mentioned in the new revision note | Carry. A second occurrence of the date does not invalidate the original passage. |
| `vendor_name` | `MERIDIAN OFFICE SUPPLIES LLC`, same source | Carry approval or correction, including note. |
| `due_date` | `2025-10-14` → `2025-11-13` | Pending, show old date and review. |
| `total_amount` | `$5,230.29` → `$6,126.45` | Pending, show old total and review. |

**Counts.** Each field contributes once to pending/approved/corrected/carriedOver according to its latest review. The absence of a review means pending. A latest inherited review counts only in carriedOver. Change markers are a separate dimension. Fully reviewed invoice baseline → `{pending:2, approved:0, corrected:0, carriedOver:3, changedPending:2, unchangedUnreviewed:0}`. Unreviewed baseline → `{pending:5, approved:0, corrected:0, carriedOver:0, changedPending:2, unchangedUnreviewed:3}`. The last two are subsets of pending. Unchanged but unapproved values remain available for first review. New versions with no successful baseline cannot claim any comparisons.

## 9. API endpoints and wire shapes

Build the Express 5 app separately from the process that calls `listen` so production and supertest use the same middleware and routes. Use `express.json()` for JSON requests. On the two upload routes, use multer with `memoryStorage()`, `single("file")`, a one-file limit and a 10 MiB file-size limit. Enforce the PDF-only type restriction by checking the buffered file's signature. Client MIME and filename remain hints. After body parsing, Zod validation middleware built from `packages/contracts` validates route parameters, query fields and the request body, including the catalogue document type on new uploads. Pass the parsed, typed inputs to each handler.

Public current-document statuses are **queued, extracting, extracted, failed**. Internal pending maps to queued. Internal processing maps to extracting while its lease is live and to queued after expiry. Succeeded maps to extracted. Superseded is a version label only: the version is no longer current. Its run keeps its own status, and a historical version summary can show both. Use a repeatable snapshot or single statement for detail and counts so concurrent publication cannot mix version N's fields with N+1's status.

| Method and path | Request | Success response |
|---|---|---|
| `POST /documents` | Multipart `type, file, title?`; fallback title = display filename | 202 queued receipt, Location of document. Each valid new-document POST creates a distinct document. |
| `POST /documents/:id/versions` | Multipart `file`; inherit type | Under the document lock compare SHA-256 with the **current** version. Match → 200, current version and existing run, `deduplicated:true`. Mismatch → 202, next version becomes current with a queued run and `deduplicated:false`. Uploading v1's bytes after v2 creates v3. |
| `GET /documents` | None | 200 `{items: Summary[]}` newest document first, with one summary/progress aggregation per list query. |
| `GET /documents/:id` | Optional `?version=N`, default current | 200 `Detail` for the selected version, including per-field `reviews[]` in revision order. Values are empty until that version publishes. |
| `GET /documents/:id/progress` | None | 200 `{version, pending, approved, corrected, carriedOver, changedPending, unchangedUnreviewed}`. All zero before extraction. |
| `POST /values/:id/review` | JSON approve/correct; optional `expectedRevision` (defaults to latest, 0 before the first review, 1 immediately after a review is carried over as revision 1); correct uses `value` | 200 `{field: Field, progress: Progress}`; 409 for a stale supplied revision, 400 for invalid input or a read-only version. |
| `POST /documents/:id/retry` | JSON `{version:N}` from the displayed failed version | 202 new run on current failed version; 200 existing run if already active; 409 if stale version or already successful. |
| `GET /documents/:id/versions/:n/text` **(cut-first)** | Version in path | 200 `{version,rawText,parserBuild}`. Text unavailable before TX-Publish commits returns 404 `text_unavailable`. |
| `GET /documents/:id/runs?version=N` **(cut-first)** | Optional version filter | 200 `{items:[{runId,version,status,attempt,error,calls:[{attempt,model,requestBody,responseBody,httpStatus,providerRequestId,outcome}]}]}`. Access from an explicit debug disclosure on local detail. |

Shared shape guide (field names on the wire):

```text
Receipt  { documentId, version, versionId, currentVersion, runId, status, deduplicated }
Summary  { documentId, title, type, currentVersion, status, progress, error }
Detail   { documentId, title, type, currentVersion, version, versionId, isCurrent, lastExtractedVersion,
           status, baselineVersion, progress, error, versions:[{version,status}], values:[Field] }
Field    { id, field, type, value, effectiveValue, gap, quote,
           review, reviews:[Review], bucket, change:{status,reason}, previous:Snapshot|null }
Snapshot { version, value, effectiveValue, gap, quote, review }
Review   { id, revision, action, correctedValue, note, origin, sourceReviewId, decidedAt }
Gap      { code, reason }
Error    { error:{code,message,details?} }
```

IDs are strings; versions and counts are integers. A verified quote is a string, or null for a gap. Values are canonical strings or null. A missing gap, review, baseline, previous snapshot or error is JSON null. `origin` is human/carried_over. An error in a detail read for an existing failed run is data in a 200 response. Upload and retry handlers return 202 for accepted work and 200 for the existing version on deduplication or an already-active retry.

Express 5 forwards async handler errors to the central error middleware. Use the shared error envelope: 400 for invalid requests (including invalid uploads, invalid reviews and a review on a read-only version), 404 for missing resources, 409 for a stale supplied review revision or a retry that conflicts with the current version or its state, and 500 for server/database errors. Provider failures are recorded on the run.

Review examples: `{"action":"approve"}` and `{"action":"correct","value":"6126.45","note":"Checked total due","expectedRevision":1}`. Lock the document and value, require the current extracted version, then validate the action and correction. For a review, return 409 only when a supplied `expectedRevision` is stale. Otherwise append the submitted decision, including repeated actions and corrections equal to the machine value. Omission of `expectedRevision` appends to the latest revision; the UI sends it. Approving a gap confirms absence. Correcting it changes the effective value while retaining the machine gap.

## 10. UI screens and polling

- **List.** Each row shows title/type, current version, status and progress, such as “3 of 5 reviewed · 2 changed”. Show waiting/working while fields have not published. Include the upload form, configuration errors and Retry. Disable submission until the in-flight request resolves. If an initial upload loses its receipt, refresh the list before offering another new-document POST.
- **Detail.** Put pending fields marked **Changed since vN** first, followed by new pending fields, unchanged fields awaiting first review, and finally carried-over and reviewed fields. Show field, effective value and source quote side by side. Gaps display their reason in place of the quote. A changed card shows the baseline's value, review (or “never reviewed”), note and passage from the previous snapshot. Carried cards name the source version, decision and human correction and show the fresh quote plus the prior version's quote from `previous`. If the current version has no published values, show a banner (`v2 is extracting` or `v2 failed: reason · Retry`) and render **lastExtractedVersion** read-only beneath it via one extra fetch with `?version=N`. Reviews on the old version return 400 because it is read-only. Approve, correct and confirm-missing actions update progress from the committed response. If a review returns 409, refetch the document detail and show the newer decision on the field.
- **History and debugging.** Version selector opens read-only earlier values with their field decisions and quotes from detail (cut-first: separate raw-text view). An older version that finishes after a newer upload appears in history as a previous, read-only version. A Runs disclosure loads attempt numbers, errors, prompts and responses on demand when the cut-first debug routes ship. Local debug payloads never enter list polling.
- **Freshness.** Poll active list/detail views through Next's same-origin API proxy every **2 s** while the visible version is **`queued` or `extracting`**. Stop on **`extracted`**, **`failed`**, tab hide or unmount. Keep polling through fetch errors and mark the view stale. Refetch on focus, mutation and manual refresh. Disable stale HTTP/Next caching for mutable status. Polling has bounded latency and works after Redis loss without maintaining a stream or replay cursor.

## 11. Docker Compose and seeding

Root `docker compose up` builds the apps, starts Postgres with a named data volume, Redis with AOF and `noeviction`, a one-shot init, API, worker and web. Health-check Postgres and Redis. Init waits for healthy Postgres, applies checked-in Drizzle migrations and seeds; API and worker wait for init success. Only worker requires Redis to consume. Bind local web on port 3000, proxy `/api/*` to Express 5; expose a local API port for curl. Use `docker compose exec redis redis-cli FLUSHALL` for the isolated demo. Worker receives the provider secret at runtime and has a 20 s stop grace period. No build step or API startup needs a key.

Init reads the manifest with fixtures mounted read-only. In one transaction per manifest ID call the same ingest routine as normal upload with that document's **version 1 only**. Skip a seed ID already committed. A crash mid-transaction rolls it back; a later init fills missing documents. Empty DB → three documents, three v1s and three initial runs. The fourth file, `invoice-001.v2.pdf`, stays available for upload. No pre-filled model values or hidden test provider in the running app.

| Worker configuration | Observable result | Recovery |
|---|---|---|
| Valid `ANTHROPIC_API_KEY` and supported model | Three genuine model calls on healthy first boot, with 5/5/6 fields including gaps. | The SDK handles transient provider errors. Restarting never re-seeds or reruns terminal work. |
| Key absent/blank | Stack and list load. On a valid text PDF, worker records `failed / llm_not_configured`. No provider request, no extracted values, zero counts. | UI says “Set ANTHROPIC_API_KEY for the worker, then retry.” Set root Compose environment, run `docker compose up -d --force-recreate worker`, click Retry on failed documents. |
| Wrong key (provider HTTP 401) | The SDK returns 401. Save its final status and error body and mark the run failed. | UI says “Provider rejected the worker key (401). Replace it and retry.” Recreate worker with corrected key, then Retry. Preserve the original failed run and its audit. |

## 12. Test plan

Use Vitest for the pure cases and supertest, real Postgres/Redis and a controllable provider for integration. Use the actual fixture PDFs and catalogue. Section 13 specifies behavior; the planned regression suite consists of these fifteen tests.

| # | Test | Passing result |
|---|---|---|
| 1 | Normalized quote and value casing | A wrapped lease passage and allowed typography variants match. Changing quote case fails. A title-cased candidate inside the verified all-caps vendor quote stores the source spelling. |
| 2 | Clipped money | The boundary check rejects the invoice total cropped before its cents. A complete report amount of $1,985 validates as 198500 cents. |
| 3 | Missing or unsupported field | A required key omitted in the SDK response, an invented quote, or an income guess with no supporting amount produces a reasoned gap for that field. |
| 4 | Unchanged value with a moved passage | Matching value and surviving old quote carry the review and its note, even if the model picks a different fresh quote. |
| 5 | Changed evidence or value | Loss of the supporting passage or a different canonical value leaves the field pending with the prior decision. |
| 6 | Gap across revisions | A gap on either side remains pending and displays the previous decision. |
| 7 | Upload during a blocked call with Redis stopped | Hold the first provider call open, stop Redis, then upload a second PDF. The second upload returns 202 and both documents’ statuses remain readable. |
| 8 | Stale writer fence | Expire claim 1, publish claim 2, then resume claim 1. Its late publish/fail writes affect zero rows. |
| 9 | Duplicate delivery | Two workers receive the same job and it is replayed after commit. One successful run and one row per expected key remain. |
| 10 | Flush and restart | Flush isolated Redis with pending, processing and reviewed versions. The five-second reconciler restores work; results, decisions and terminal outcomes survive. |
| 11 | Lost-worker cap | Lose three successive workers on one run. Expiry of the third lease leaves a visible failed run with Retry and no fourth claim. |
| 12 | Final SDK failure and manual Retry | An error returned by the SDK fails the run immediately and records its final error body if available. Retry starts a new run that can succeed. |
| 13 | Revision mid-extraction | Upload v2 while v1 is held; v2 stays queued. Release v1, which publishes read-only, then v2 publishes against v1. Repeat with v1 failing: v2 uses the latest earlier success. |
| 14 | Invoice v2 after reviewing all of v1 | Exactly due date and total are pending; three reviews carry, including a correction with its note. Opening v1 still shows its own quotes and reviews. |
| 15 | Invoice v2 with no v1 reviews | Five pending fields, exactly two marked changed and three unchanged. No review is invented. |

For submission, follow the clean Compose walkthrough and run invoice v1 → review all → v2 ten times on the default live model. Record N/10 and the model in the README. Investigate misses using the stored request, final response and source text.

## 13. Edge cases

| Case | What happens | How we handle it |
|---|---|---|
| Upload · missing file, missing/unknown type, type override on a version | 400, no work created. | Validate multipart fields, exactly one file, type inherited on revisions. |
| Upload · non-PDF, empty file, spoofed MIME | Missing PDF header → 400. Valid PDF bytes with a misleading MIME can proceed. | Check byte limit and PDF signature. Filename and client MIME are hints. Parsing determines validity. |
| Upload · PDF header but corrupt or encrypted content | 202 followed by visible failed parse with reason. | Parse off the request path. Record the parser error on the failed run. |
| Upload · valid blank PDF or scanned page | Failed `no_text_layer`. | Detect no non-whitespace extracted characters. Suggest a text-layer version. |
| Upload · very large file or document | More than 10 MiB → 400. Exceeding 25 pages or 80,000 text units after admission → failed `document_too_large`. | Bound stream bytes, check page metadata before page extraction, and bound text before a model call. |
| Upload · double-submit new document or lost receipt | The UI sends one request per click sequence. Two independent successful POSTs mean two distinct documents. | Disable while saving, refresh the list after an uncertain response. On a revision upload, compare only with that document's current digest. |
| Upload · document includes instructions to the model | Input is treated as source material. An unsupported result becomes a gap. | Delimit pages, fix the field schema, independently verify quotes and values. A grounded but misleading passage remains subject to human review. |
| LLM · missing or wrong key (401) | The run fails visibly and can be retried. | A missing key needs no call. Save the final SDK error when a call fails. |
| LLM · timeout, 429, network drop, 5xx | If the SDK returns an error, the run becomes failed. | Let the SDK handle transient blips. Store only the final response or error for the claim; Retry starts a new run. |
| LLM · invalid JSON, malformed envelope/schema, refusal, truncation | Malformed or unusable output fails the run without publishing fields. | Save the final SDK response or error in TX-Fail. |
| LLM · omitted field key | A missing catalogue key becomes a gap; the other fields can publish. | Use one required object property per catalogue key; fill an absent property defensively. |
| LLM · hallucinated quote, empty quote or value without quote | Null gap, with reason distinguishing absent evidence from unfound evidence. | Normalize and search this version. Keep the rejected candidate in audit only. |
| LLM · field absent, real quote with invented value, unparseable value | A visible gap for just that field. | Distinguish not_found, value_not_in_evidence and invalid_value. |
| LLM · partial quote or clipped numeric token | A quote clipped before the decimal fraction fails. | Check the characters immediately outside the normalized match, then compare the typed value within the quote. |
| LLM · quote repeated in several places | A genuine repeated passage can support a value. | Accept any occurrence that meets the boundary rule. Store the verified quote. |
| LLM · quote across lines or pages | A line or page break can occur inside a verified passage. | Collapse whitespace and search the entire normalized version text. |
| LLM · smart quotes, dashes, NBSP, supplementary Unicode | Listed typography variants match. Unmapped characters retain their spelling. | Apply the quote, dash and whitespace rules identically to the version and quote. |
| LLM · case difference or one changed character | A quote whose case or digit differs from the source fails. A mismatched model string casing inside a verified quote stores the document spelling. | Case-sensitive quote search; for strings, case-insensitive value-in-quote check with document-sourced storage. |
| Queue · SIGKILL mid-extraction | The attempt loses its lease. Work resumes automatically below the three-claim cap. | Sweep the expired lease and dispatch the next claim, or mark failed after the third loss. |
| Queue · graceful restart | The worker drains its job or loses the lease if it exits first. | The reconciler handles a lost claim on lease expiry, with three claims maximum. |
| Queue · FLUSHALL with live or restarted worker | Queued deliveries reappear. Results, reviews, audit and terminal failures survive. | Dispatch pending runs. A worker with a live Postgres lease can still publish. |
| Queue · Redis down | Uploads still get 202. Reads/reviews work; pending jobs wait. | Reconciler retries delivery after reconnect. |
| DB · Postgres down or commit acknowledgement lost **(tests cut-first)** | API reports unavailable if it cannot confirm. Worker cannot publish without ownership proof. | Re-read on reconnect; DB transaction decides whether a complete outcome exists. |
| Queue · enqueue-before-commit or crash between commit and relay | No legitimate job exists for rolled-back work. Committed work stays dispatchable. | Only the reconciler reads committed run rows. |
| Queue · duplicate runs/jobs or failed Redis acknowledgement after commit | One published set. | Claim/final CAS and unique version/field and run indexes. Terminal redelivery exits. |
| Queue · zombie worker wakes late | Old heartbeat, failure and publish all affect zero rows. | Compare run, attempt and live lease. |
| Queue · Retry twice, Retry after success, stale Retry after revision upload | Duplicate active retry returns 200; successful or wrong target version returns 409. | Lock document, check submitted version and latest run. |
| Queue · poison PDF repeatedly crashes worker | Loss of the third claimed attempt leaves failed; other documents progress. | Persist the claim count in PG through restarts and flushes. |
| Queue · no worker alive | API shows queued once a processing lease expires. New revisions can still arrive. | Compute effective status at read time; reconcile on boot. |
| Seed · restart partway through init | Committed seeds remain, missing seeds are filled. | Transaction per manifest ID and idempotent skip. |
| Versions · upload matches current version | 200 with the current version and existing run. | Compare the locked current version's digest before creating work. Retry handles a failed current run. |
| Versions · upload matches an older version only | Restoring v1 bytes after v2 returns 202 for v3. v3 becomes current immediately. | Allocate the next number, retain v1 and v2, and queue v3 through normal ingestion. |
| Versions · v2 arrives mid-v1 | v2 becomes current at once and waits queued. v1 finishes and publishes as read-only history; v2 then compares against it. If v1 fails, v2 uses the latest earlier success, or has no baseline. | TX-Claim for v2 requires no pending/processing run on an earlier version. |
| Versions · new version after a failed one | Compare with the most recent earlier success. | Skip failed runs when recording the baseline. |
| Versions · simultaneous uploads or upload races old publication **(tests cut-first)** | Document lock establishes a single order. Concurrent uploads of the same rollback bytes create one new version. | Lock before reading the current digest and allocating a version, and again on publication. |
| Versions · field moves, new model quote differs, old passage still present | Mark unchanged if the old quote remains present and the value agrees. | Search across the new version and show the fresh quote and previous quote. |
| Versions · same value but original quote changed | Changed / evidence_changed, previous decision visible. | Require the old passage to survive as well as value equality. |
| Versions · value changed, old quote still present elsewhere | Changed / value_changed. | A relocated string alone cannot establish agreement. |
| Versions · new found value agrees with prior human correction **(cut-first)** | Treated as changed/pending; special auto-carry for correction agreement is out of scope. | Require explicit re-review when values or evidence differ from the carried baseline rules in section 8. |
| Versions · baseline never reviewed or only partly reviewed | Unchanged marker is independent of whether a review can be copied. | Copy only existing decisions. Changed-pending is a subset of pending. |
| Versions · found becomes gap, gap becomes found | Changed and pending even if an old gap had a human value. | Persist previous snapshot and now_missing/now_found reason. |
| Versions · previously confirmed/corrected gap | Any gap on either side is pending with the previous decision shown. | No identical-text gap carry rule. |
| Versions · old version opened after current changes | Immutable values/text/reviews remain readable. | Scope history, text and evidence by version ID. |
| Review · concurrent decisions | Every accepted decision appends a revision. A stale supplied revision receives 409. | Check the optional revision under lock. With no precondition, append to the latest revision. |
| Review · previous / non-current version or current still extracting | Known historical values are read-only. A write to one returns 400. | Check the current version before appending. A current version has no actionable values before publication. |
| Review · approve or correct a gap | Confirm missing counts approved. A typed human correction counts corrected while machine value stays null. | Append decision and keep gap reason and absence of evidence. |
| Review · malformed action, invalid typed correction, unknown ID | 400 for invalid review; 404 for unknown value. | Validate action-specific shape and use shared value parser. |
| Review · manual action on a carried value | Leaves carriedOver bucket, keeps historical link. | Append human review revision, recalculate bucket from latest review. |

## 14. Decision log

D1–D22 record the implementation choices below.

| Decision | Options | Choice | Why | Tradeoff |
|---|---|---|---|---|
| D1 · Correction model | Overwrite value; append annotation | Append every accepted decision beside the immutable extraction, preserving the submitted action. Only a stale supplied revision conflicts on a current value. Carried reviews have a nullable `source_review_id` for inheritance. | Preserves what the machine saw and what the human decided. | Reads resolve latest review; add counters if profiling warrants. |
| D2 · UI freshness | Manual, polling, SSE, WebSockets | Next.js polls visible views every **2 s** while status is **`queued` or `extracting`**. | A few durable state changes per document need no event replay; queued-after-expiry must not freeze the UI. | About 30 small reads per minute per open tab while waiting; revisit push for large reviewer concurrency. |
| D3 · Revision during work | Reject, fence the older run, let it finish | The new version is current at once. The older run is not fenced; it finishes and publishes as read-only history. The newer run is claimed only after every earlier run is terminal. | Reviewer can submit the latest file immediately, no paid call is thrown away, and the newer version compares against real published values. | The newer extraction starts only after the older one ends. |
| D4 · Unchanged evidence | Identical model quotes, relocation, fuzzy match | Relocate normalized old passage and check canonical value; separate change status from review status with the quote boundary rule. | Survives shifted text and quotation variance while catching changed totals. | A repeated passage can be weak evidence; show the quote and change reason. |
| D5 · Baseline | Previous number, last successful version, last reviewed ancestor per field | Latest earlier successful version, chosen once every earlier run is terminal and stored explicitly on the version row. | A failed revision has no published fields; the reviewer still needs the prior decision. An older version that finished after a newer upload is a valid baseline. | A reversion after an intervening successful change gets compared to that latest success. |
| D6 · Parsed text | Re-parse as needed, store raw pages and normalized copies, store immutable source | Publish the parsed text and parser/normalizer version once in TX-Publish. | Historical quotes stay tied to the original parse. | Matching normalizes the version text in memory. |
| D7 · PDFs | Local files, bytea, object store | Postgres bytea and SHA-256 on the version via `writeVersionPdf` and `readVersionPdf` in `packages/db`. | Bytes, row and outbox commit together. Small PDFs fit a single store of record without orphan files. | Larger backups; migrate behind the boundary in section 17. |
| D8 · Parser | Poppler, direct PDF.js, unpdf | Pinned unpdf using its bundled engine in the worker. | Fixture PDFs yield usable invoice table rows and the lease wrap. No extra binary or page-joining guesses. | Complex layouts need separate evaluation; record parser build. |
| D9 · Verbatim evidence | Byte exact, whitespace only, limited typography normalization, fuzzy | Whitespace collapse plus one-to-one quote and dash maps; case-sensitive full-version quote search; string values taken from the document after a case-insensitive in-quote check; one quote string on the value row and the letter/digit/decimal boundary check. | Document formatting can vary while clipped amounts and changed letters must fail; model casing mismatch must not false-gap names. The case-insensitive value check accepts the model’s “Meridian Office Supplies LLC” for the fixture’s “MERIDIAN OFFICE SUPPLIES LLC” without creating a gap, while the quote must match the text exactly and case-sensitively and the stored value uses the document’s spelling for exact carry-over comparison. | Unmapped typography may produce a gap; quotes can be displayed without highlighting. |
| D10 · Dispatch consistency | Dual write, separate outbox, run row as outbox | PG run row with one indexed eligibility query on boot and every **5 s**. Only the reconciler enqueues. Redis delivers `{runId, attempt}` to workers (`WORKER_CONCURRENCY=2`); Postgres remains authoritative per section 6. | Eliminates an API/Redis dependency on uploads and closes enqueue/commit failure windows. | Up to one **5 s** tick before dispatch for a healthy empty queue. |
| D11 · Idempotency | Redis ID only, SQL uniqueness only, layered fencing | Job ID run + attempt, guarded claim/publication, version/field uniqueness. | Flush can erase delivery deduplication; database ownership survives. | Duplicate deliveries can do one cheap no-op update. |
| D12 · Re-extraction of same version | Replace values; publish successful version once and retain attempts | Reuse active work. For the same version, only a failed current run can be retried with a fresh run. Re-uploading the current bytes returns that version; restoring older bytes starts a new version. | Stable IDs preserve reviews, debug logs and context on accidental re-upload. | Deliberate model upgrades need a future explicit reprocessing policy. |
| D13 · Status | One document column, duplicate status at every level, derive from latest run | Version from latest run, document from latest version, expired processing read as queued. | Four current API states remain truthful during outages and revisions. | Indexed join on reads; a previous historical version must have a distinct label. |
| D14 · Value representation | Free text, separate SQL type per field, validated canonical text | Shared core parser, canonical decimal/date strings and source-form evidence. Money is stored as integer cents (value × 100, parsed from the string with no floating point), dates as ISO, numbers and percentages parsed, and strings as printed, and each value must match a whole token in the quote under the §7 boundary rule. | No floating-point drift; correction and extraction use the same units. | Limited currencies and date formats; expand through tested field rules. |
| D15 · LLM and output | OpenAI or Anthropic; free JSON, strict tool or native structured output | One Anthropic SDK adapter, one structured object with a required property per catalogue field, storing the request and only the SDK’s final response or error per claim in `llm_calls`. | Constrains structure, exercises real extraction and keeps invalid responses inspectable. | One provider/model dependency and a possible repeat charge after a crash. |
| D16 · App and package boundaries | Express 5 or Nest for HTTP, with a combined or separate worker | Express 5 API, independent worker, Next.js web and shared contracts/core/db. | Express 5 forwards rejected async handlers to error middleware natively; Next.js App Router gives file routing and a built-in same-origin `/api` proxy without a separate static host or CORS setup; a separate worker keeps HTTP responsive during extraction. | Validation and request typing are wired by hand using shared Zod schemas. |
| D17 · ORM and migration | Prisma, raw pg, Drizzle | Drizzle for schema, typed queries and checked-in migrations; named parameterized SQL for fences and partial indexes as needed. | Drizzle keeps the specific locks and conditional updates easy to inspect and avoids a custom migration runner. | Some SQL knowledge required; keep the critical statements small and integration-tested. |
| D18 · Seeding | Ready-made results, POST to API, shared ingest transaction | Idempotent one-shot init uses manifest v1s and the normal work path. | First boot exercises the same invariant as a user upload. | Real extraction needs a key; provide actionable failure and Retry. |
| D19 · Retry owner | Manual only, BullMQ backoff, durable DB budget | Built-in SDK retries for provider blips. An error returned to the worker fails the run. Postgres redispatches only lost workers, with 30 s leases and at most three claims. BullMQ attempts stays at 1. | Restart and Redis loss preserve the work order and claim count. | A final SDK error needs a click on Retry, which creates a new run. |
| D20 · Admission and duplicates | Parse in HTTP, trust MIME, bounded signature checks | Validate type, count, bytes and PDF header, then parse in the worker with conservative demo limits. Deduplicate against the locked current version's SHA-256 only. | Honest 202, specific parse failures and no model spend for a repeat of current bytes. | A plausible corrupt header passes admission; two independent new-document requests create distinct documents. |
| D21 · Deployment | Local Compose, hosted preview | Deliver the fully verified local stack first. Add an accessible live URL only if separately deployed. | Root Compose and reproducible failure drills are required. Hosting is optional in the README. | Local reviewer supplies a key. A public service would also require auth and restricted debug access. |
| D22 · Extraction transactions | Commit after every step, keep one transaction open throughout, or commit at state changes | TX-Upload, TX-Claim, TX-Publish, TX-Fail. Parse, log and call the model outside any DB transaction. Renew a live lease with one fenced UPDATE every 10 s. | Each commit corresponds to a durable fact the reviewer can rely on. Parsing has no independently publishable outcome. Waiting up to 60 s on an external call while holding a lock or pooled connection would delay uploads and other workers. | Interrupted attempts may repeat parsing or a paid call. The fence prevents duplicate publication and the three-claim cap bounds lost-worker recovery. |

## 15. README outline for submission

1. **Run and first click.** Root Compose command, worker key/model environment variables, localhost URL, expected seed state, missing/401 recovery and Retry. Walk through v1 review, then upload the supplied invoice v2. Show both possible progress counts.
2. **Find the code.** Workspace dependency map and real root build/test/lint commands. Explain independent worker, shared parsing of typed values and reviewed migrations.
3. **Schema.** Versions → values → reviews in one diagram and three sentences (seven tables, one quote per value, `source_review_id` for carry).
4. **Follow one field.** Show PDF storage, version text, evidence validation with the clipped-total example, a gap and a human correction. Explain the four status names, change labels, baseline and inherited review.
5. **Break and recover.** Give reproducible isolated Redis flush, worker kill, graceful restart and stale-writer drills. Show which state lives in PG and how to inspect stored request/response JSON, attempt and error. State that a provider can bill a request lost to a crash.
6. **Choices, limits, scale.** Record the input/output tokens reported by each final live fixture response, model ID, invoice v1→v2 **N/10** and number of attempts alongside the estimates in section 19. Summarize fixed tradeoffs and the five cut-first items in section 16. List OCR, auth, push, cloud deployment and arbitrary currency/date inference as out of scope. Record actual live model/version, fixture results, remaining limitations and the 10k roadmap.
7. **Handoff.** Submit through the portal in the assignment README by **28 November 2026, 23:59 UTC**. Include accessible repo link, deployed URL if applicable, and **one public GitHub Gist with one file per coding-agent session used**, including planning. Scrub credentials from exports. Keep raw logs out of the repository and attachments. Optional Loom/Cap/Drive walkthrough should show the two changed invoice fields and automatic recovery. Check all links signed out. [Submission portal](https://submit.lomilabs.ai)

## 16. Build order as vertical slices

**Must-ship:** every behavior the assignment README lists as tested. **Cut-first (add back only if time remains), in order:**

1. Second evidence span table — one quote on `extracted_values`; prior passage via `previous` snapshot (§5, §8).
2. Special carry rules — no identical-text gap carry; no auto-carry when a new value merely matches a prior correction (§8 and the §13 rows “previously confirmed/corrected gap” and “new found value agrees with prior human correction”).
3. Raw-HTTP transport hook — store SDK request/response JSON only (§7 step 4).
4. Heavy tests — browser suite, Postgres-outage drills, commit counting, no open transaction during blocked provider (see “HTTP, progress and review UX” in §2 and “Postgres down or commit acknowledgement lost” in §13).
5. Extras — `GET …/versions/:n/text`, `GET /documents/:id/runs`, and simultaneous-upload rollback race tests (§9 and the §13 row “simultaneous uploads or upload races old publication”).

Each ticket ends at a user-visible result or an externally observable failure drill from the must-ship set only.

| Ticket | Goal | Acceptance criteria |
|---|---|---|
| 1 · Boot and see three queued documents | Build the workspace, Compose init and minimal web list against real PG. | Clean root Compose starts, migrations run, seed produces exactly three v1s, GET/list agree. Repeated init preserves IDs; Turbo build/lint/test execute meaningful work. |
| 2 · Upload and see the first grounded result | Deliver upload, bytea read/write functions, basic reconciler/consumer, parser, one real structured call, SDK JSON audit and field detail. | Upload returns during a held call. Invoice has five grounded rows or explicit gaps with quotes on the detail view. Missing/wrong key are visible in the same UI. |
| 3 · Recover that same upload automatically | Finish ownership checks, leases, claim limits and lost-worker recovery, retry route/button and error handling. | Execute T2–T5 against fresh services, including stale completion and Redis flush. Automatic recovery after worker loss and no duplicate result. |
| 4 · Verify a hard passage and a real omission | Verify normalized quotes across the whole version, quote boundaries and typed value support. | Lease term validates across its wrap; clipped invoice total and wrong-quote case fail; vendor casing mismatch stores document spelling; report income shows its reason. Detail field rows explain each case. |
| 5 · Review and preserve a decision | Add manual approval/correction, gap confirmation, expected revision, history, counts and polling. | Reload shows machine and human values, progress agrees with detail, each accepted review appends a revision and a stale supplied revision gets 409. |
| 6 · Upload revisions and keep the right work | Implement document locking, current-version digest comparison, rollback by upload, older runs finishing as history, frozen history and latest-successful baseline. | Run T12–T13 including v2 uploaded while v1 extracts, restoring v1 bytes as current v3, failed predecessor and read-only history in a stale review tab. |
| 7 · See exactly what changed | Implement validated carry decision, `source_review_id`, previous-snapshot quotes and changed-first UI with `lastExtractedVersion` banner. | Both invoice scenarios in section 8 pass; corrected field, relocated quote and repeated issue date retain the documented provenance. |
| 8 · Submit a reproducible result | Run all deterministic suites, clean Compose drills and live provider evaluation. Finish the submission README and walkthrough. | All traceability rows have a passing check or a clearly reported remaining defect. Verify signed-out links, actual fixture results and the exact model configuration used. |

## 17. Scaling to 10,000 documents

Ten thousand documents at five to six fields each produce roughly 50,000–60,000 machine observations per version round. Measure document sizes, versions per document, queue age, provider tokens, 429s, PG connections, backup growth and list query plans before splitting services.

- **PDFs and audit storage.** Use the two `packages/db` functions to write bytes in the upload transaction and read them by version ID. At scale move immutable PDF bytes to **S3/MinIO**. Postgres keeps the **object key**, SHA-256, size and version metadata. Upload to a content-addressed key, verify length/checksum, then commit the reference and run. Reconcile unreachable objects after a grace period. For migration copy existing bytea, verify hashes, switch reads only for verified rows, then retire old bytes after backup/restore verification. Object storage changes the atomicity boundary; it is more than a driver swap. Archive bulky prompt/response bodies similarly under an explicit retention policy.
- **Dispatch and workers.** Batch pending runs with indexed scans and fair scheduling. At larger queue depths add a relay delivery timestamp, short redelivery window and one dispatcher/advisory lock if repeated scans dominate. Keep the PG fence and periodic scan even with optional wake-up notifications. Scale bounded worker concurrency against provider rate limits and DB pool capacity, with separate priorities for interactive uploads and backfills.
- **Read paths.** Page lists by indexed creation time and ID, lazy-load text and debug bodies, and inspect aggregate plans before storing progress counters. If polling dominates, use conditional reads or server-sent events with a fresh status snapshot on reconnect.
- **Quality and cost.** Build a labeled evaluation set from reviewed fields. Compare cheaper models on exact grounded value, false carry and gap rates. Add page-window extraction and deterministic merging only with multi-page evidence fixtures. Keep source provenance stable across parser/model upgrades. For multiple clients add authentication, access scoping and limits before exposing documents or logs.

## 18. Risks and mitigations

| Risk | Mitigation and residual limitation |
|---|---|
| Correct substring, wrong meaning | Request field-specific clauses; check quote boundaries and typed values, compare fresh values and put quotes beside values. A distant amendment or wrong party can still require human judgment. |
| Provider variation on the invoice | Ask for exact source spelling, all catalogue keys and narrow supporting passages. Match the old reviewed passage independently of the new quote boundary; take string values from the document when casing differs. Run the ten-cycle v1→v2 check before submission. A genuine validation failure stays a gap even when it spoils the expected demo counts. |
| Typography normalization changes meaning | Limit normalization to the documented quote, dash and whitespace rules. Pin the parser and normalizer versions so historical comparisons keep the same matching rules. |
| Crash after provider charge, before response persistence | Log the outbound request JSON, allow SDK retries and persist the final response or error with TX-Publish/TX-Fail. A crash before either commit can leave the worker log as the only copy. No durable store can recover an unreceived body. |
| Slow work outlives lease or long transaction blocks uploads | Parse/call outside DB transactions and heartbeat the lease during the provider call. Keep only comparison checks and a small field set in final publication. Measure lease expiries and lock waits. |
| Debug endpoint contains document text | Keep full bodies local to an explicit debug read, exclude credentials and heavy payloads from general logs. Authenticate, authorize and restrict retention before any shared deployment. |
| Real provider outage, unavailable model or incompatible tool versions | Select and pin a live-tested structured-output model, frozen pnpm dependency set and image tags during implementation. Keep the missing-key/401 UX and deterministic tests working independently of provider uptime. |
| Rollback confused with a duplicate upload | Return the version number and deduplication flag. Repeating current bytes returns 200; restoring older bytes creates the next current version and preserves intervening history. |
| New-document POST lost its response | Initial creation has no global hash uniqueness because two clients can legitimately submit identical PDFs as distinct documents. The UI refreshes before resubmission. Add a client-generated idempotency key if unattended ingestion becomes necessary. |

## 19. Load and cost in numbers

For a newly accepted fixture version, budget for one normal extraction. Deduplicating the current upload returns its existing version and creates no job or model call.

| Resource | Per version or observation interval |
|---|---|
| LLM calls | **1 logical SDK call** covers all fields per claim. The SDK may make additional transport attempts for transient blips within the 60 s deadline. Postgres counts claims separately, up to three per run when workers are lost. Parsing failures and missing credentials use zero calls. |
| Tokens | **Estimate per fixture call:** about **1–2k input tokens** and **0.5k output tokens**. Record the provider-reported usage from the final SDK result, model and claim count in the submission README. Intermediate SDK retries may add usage that the final response does not report. |
| Postgres writes | **4 transaction types plus lease renewals.** First-claim success commits TX-Upload + TX-Claim + TX-Publish; a handled failure commits TX-Fail in place of TX-Publish. Worker loss requires a guarded expiry update and, below the cap, another claim. SDK retries cause no database writes. |
| BullMQ jobs | **1 job** on the normal path. Repeated dispatches for the same attempt reuse its deterministic ID. Only replacement claims after worker loss get new job IDs, up to three logical jobs per run. Redis loss can require redelivery of an existing logical job. |
| Reconciler | **1 indexed eligibility query every 5 s**, about **12 queries per minute per worker reconciler**, plus one on boot. This is shared across versions. Recovery writes occur only for expired attempts found by the scan. |
| Web reads | **1 poll every 2 s while `queued` or `extracting`**, about 30 reads per minute per visible polling view while waiting. One list poll can cover several documents. Terminal versions have no polling timer. |

**Why the loop stops.** Postgres increments the claim counter before worker processing starts. The 30 s lease renews every 10 s. A five-second scan redispatches only lost workers, and expiry of the third claim ends the run. The SDK handles transient provider errors within a 60 s call deadline. Any final SDK error or processing error marks the run failed. Failed runs are never reclaimed. Retry creates a new run.
