# GroundTruth

Upload PDFs → async LLM extraction → human review with **exact source quotes**. Revisions keep prior review work when values and evidence still match.

**Stack:** pnpm + Turborepo · Next.js · Express · BullMQ worker · Postgres · Redis · Docker Compose.

---

## Hosted demo

[Open GroundTruth](https://64-227-175-196.sslip.io)

| Demo login | Value |
| --- | --- |
| Username | `reviewer` |
| Password | `Tx0VO5G_Si_-sscCfGek_9PO` |

Open the [Meridian invoice](https://64-227-175-196.sslip.io/documents/doc-invoice-001) to see three carried-over reviews and two fields awaiting re-review. Select **v1** to see the original evidence and review history.

---

## Run it

**Needs:** Docker Compose.

For LLM extraction, provide `ANTHROPIC_API_KEY` — either export it in your shell **or** copy the example env file (Compose reads `.env` in this directory automatically):

```sh
cp .env.example .env
# edit .env — at minimum set ANTHROPIC_API_KEY
docker compose up -d
```

Without a key, the stack still starts and the UI works; extractions fail with `llm_not_configured` until the key is set and the worker is recreated (`docker compose up -d --force-recreate worker`, then **Retry**). Default model: `claude-sonnet-5-5` (`LLM_MODEL`).

| Service | URL |
| --- | --- |
| Web | http://localhost:3000 |
| API | http://localhost:3001/documents |

`init` migrates Postgres and seeds version 1 of the three fixture documents (invoice, lease, market report) through the same ingest path as a real upload. Re-running it changes nothing.

### What to click first (≈2 min)

1. Open the Meridian invoice — each field shows its value beside the source quote, or a gap with its reason.
2. Approve the five fields (correct one if you like, e.g. vendor name with a note).
3. Upload `fixtures/documents/invoice-001.v2.pdf` as a revision. Three fields come back **Carried over from v1**; `due_date` and `total_amount` are **Changed since v1**, pending, with the v1 value and its review shown beside them. (If you skip step 2, the three unchanged fields read **Unchanged, never reviewed** instead — there was no review to carry.)
4. Click **v1** in the version bar — the older version and its reviews stay readable, read-only.
5. Open the market report — `median_household_income` is a gap: the excerpt never states it.

---

## Monorepo layout

| Path | Responsibility | Depends on |
| --- | --- | --- |
| `packages/contracts` | Zod request/response shapes and the field catalogue | — |
| `packages/core` | Pure rules: evidence matching, typed values, carry-over, progress | — |
| `packages/db` | Drizzle schema, migrations, and every transaction (ingest, claim, publish, review) | contracts, core |
| `apps/api` | Express HTTP: upload, documents, progress, review, retry | contracts, db |
| `apps/worker` | Reconciler, BullMQ consumer, unpdf + Anthropic adapter | contracts, core, db |
| `apps/web` | Next.js review UI; rewrites `/api/*` to the API | contracts, core |
| `tests/integration` | API + real worker process + Postgres + Redis | everything |

Why these boundaries:

- **`core` has no I/O.** The two rules most likely to be wrong — "is this quote really in the text" and "is this field unchanged" — are plain functions with fast unit tests, and the web app reuses the same money formatting the server stores.
- **`contracts` is the only thing the browser and the API share**, so a response shape change fails typecheck on both sides.
- **`db` owns every write.** The API and the worker never build their own SQL, so the invariants (one live claim, one result per version, append-only reviews) live in one place.
- **API and worker are separate apps** because they fail separately: the API never imports BullMQ or the LLM SDK and keeps working when Redis or the provider is down.

Turborepo runs `build`, `typecheck`, `lint` and `test` in dependency order (`^build` first; `test` also needs the built worker, which the integration suite spawns). One root `Dockerfile` builds the `init`, `api`, `worker` and `web` targets from the frozen lockfile.

---

## Schema

```
documents ──< document_versions ──< extraction_runs ──< llm_calls
                    │    │
                    │    └── parsed_text            (one per version)
                    └──< extracted_values ──< reviews
```

| Table | Holds | Why it is shaped this way |
| --- | --- | --- |
| `documents` | id, type, title | Stable identity across revisions. |
| `document_versions` | PDF bytes, sha256, version number, `baseline_version_id` | One row per uploaded PDF, never updated. `baseline_version_id` records which earlier version this one was compared against. |
| `parsed_text` | The parsed text of that version, parser build | Stored once at publish, so evidence for version N is always checked and shown against version N's text, whatever arrives later. |
| `extraction_runs` | status, attempt, `lease_until`, error code/message | Work is separate from the version: a retry is a new row, so failures stay in history. |
| `llm_calls` | Full request and response body, model, prompt version, HTTP status, usage | One row per provider call, for debugging. |
| `extracted_values` | One row per (version, field): value + quote, **or** gap code + reason | A `CHECK` makes "value with a quote" and "gap with a reason" the only two legal rows. `previous_value_id` points at the same field in the baseline version; `change_status` (`new` / `unchanged` / `changed`) and its reason are fixed at publish. |
| `reviews` | action (`approve` / `correct`), corrected value, note, `revision`, `source_review_id` | Append-only. The highest `revision` is the current decision. |

How versions, values and reviews relate:

- **Values belong to a version, not to a document.** A new version gets its own full set of rows; nothing from the old version is updated or deleted, so `GET /documents/:id?version=1` keeps working forever.
- **Reviews belong to a value.** A carried-over review is a _new_ row on the new version's value with `source_review_id` pointing at the original. That keeps v1's review history untouched and makes "carried over" (has a source) distinguishable from "a human approved this version" (no source).
- **The database enforces the idempotency rule.** `unique (version_id, field_key)`, a partial unique index allowing one succeeded run per version, and another allowing one active run per version mean that extracting the same version twice cannot produce duplicate values, whatever the application does.

---

## How extraction is coordinated

**Postgres holds everything a user can see. Redis only carries "go look at run X".**

1. **Upload** (`POST /documents`, `POST /documents/:id/versions`): one Postgres transaction stores the PDF, creates the version and inserts an `extraction_runs` row with status `pending`. The API replies **202** and never talks to Redis or the LLM.
2. **Dispatch:** every 5 s the worker reads pending runs from Postgres and adds a BullMQ job with id `run-<id>-a<attempt>`.
3. **Claim:** the worker that receives the job claims the run with one conditional `UPDATE` (pending → processing, attempt + 1, 30 s lease). It renews the lease every 10 s.
4. **Extract:** load the PDF from Postgres → unpdf text → Anthropic structured output → `core` validates every value against the text.
5. **Publish:** one transaction stores the parsed text, the values, the carried reviews and the LLM call, and marks the run succeeded — but only if this worker still holds a live claim. A failure marks the run `failed` with a code and message instead.

Redis is written _from_ Postgres state, never the other way round, so there is no dual write to keep in sync.

| What fails | What happens |
| --- | --- |
| Redis is flushed or down | Uploads, reads and reviews are unaffected. Pending runs are re-enqueued from Postgres on the next sweep. A worker already extracting holds its claim in Postgres and still publishes. |
| Worker is killed mid-extraction | The lease expires within 30 s, the run reads as `queued` again and is redelivered as the next attempt. After three lost claims it becomes `failed` (`worker_interrupted`) and shows **Retry**. |
| Same job delivered twice | Only one claim `UPDATE` matches; the other delivery does nothing. |
| A slow worker returns after another took over | Its publish finds no live claim for its attempt and writes nothing. |
| LLM or PDF parsing fails | The run is `failed` with a code and message, the request/response is kept in `llm_calls`, and **Retry** starts a new run. |
| Postgres is down | Nothing is acknowledged: uploads and reviews return 500. The worker can neither renew its lease nor publish, so the lease lapses and the run is redelivered once Postgres returns. |

Known cost: a crash between the provider call and publish repeats the call (and its price) on the next attempt. It cannot duplicate values.

---

## Open decisions

| Decision | Choice | Why |
| --- | --- | --- |
| **What "unchanged" means** | The canonical value (and currency) is the same **and** the previous version's quote still appears verbatim, on token boundaries, anywhere in the new version's text. | Comparing against the whole new text, not a position and not the new quote, survives text shifting around and the model choosing different quote boundaries on each run. Requiring both means a moved-but-identical passage carries over, while a changed number in the same sentence does not. Anything uncertain — including a gap on either side — goes back to pending: a wasted re-review is cheaper than a wrongly carried approval. |
| **New version while the previous one is extracting** | **Queue, in order.** The new upload becomes the current version immediately (202). The older run is left to finish and is kept as read-only history; the new run waits for it, then compares against the most recent earlier version that extracted successfully. | Rejecting pushes a retry loop onto the client; cancelling the older run throws away a paid extraction and the baseline the reviewer needs to see what changed. If the older run fails, the newer one simply compares against the last good version. |
| **Which versions can be reviewed** | Only the current one. Older versions are read-only from the moment a newer PDF is uploaded. | A review written on v1 after v2 took its carry-over snapshot would be silently lost. Publish and review both lock the document row, so the snapshot is consistent. |
| **Corrections** | A correction lives **beside** the extracted value. `reviews` is append-only; the API returns both `value` (what the model extracted) and `effectiveValue` (after the latest correction), and the UI shows both. | The original extraction and its quote are the evidence; overwriting them would destroy the audit trail and make extraction quality unmeasurable. Approving a gap means "confirmed missing". |
| **Stale reviews** | Optimistic: the client sends `expectedRevision`; a mismatch returns **409** and the UI reloads. | Two reviewers cannot overwrite each other without seeing the other's decision. |
| **Parsed text** | Stored per version at publish. | Re-parsing on demand would tie old evidence to whatever parser version is installed today. |
| **Evidence rule** | A value is kept only if its quote is in the version's text **and** the quote itself contains that value (dates, numbers, percents and money compared in canonical form). Otherwise it is a gap with a reason. | A real quote attached to an invented value is still a hallucination. Text is compared after collapsing whitespace and unifying curly quotes and dashes, so a quote may span a line break. |
| **UI updates** | Poll every 2 s, only while something is queued or extracting and the tab is visible; refresh on focus. | Status lives in Postgres and changes a few times per document. Polling is one cheap read and survives restarts with no extra moving part; push would need a second channel that carries user-visible state, which is exactly what Redis is not allowed to do here. |
| **Queue vs. database** | Postgres leases decide who may work; BullMQ only delivers. | See the table above — it is what makes `FLUSHALL` a non-event. |
| **Identical re-upload** | Uploading the current version's exact PDF again returns the existing version (`deduplicated: true`). | An impatient double upload should not create a version with nothing to review. |

Stored value forms: dates as `YYYY-MM-DD`, counts as digits, percents without `%`, money as integer cents plus an ISO currency code (a symbol or code next to the amount sets it; a bare amount is USD).

---

## Tests

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm build
pnpm test          # unit + integration
pnpm test:compose  # recovery drills in an isolated Compose project
```

`pnpm test` needs Docker, the Postgres client tools (`createdb`, `dropdb`), the `redis:7-alpine` image already pulled, and a Postgres admin connection. Compose does not publish its Postgres port, so start one for tests:

```sh
docker pull redis:7-alpine
docker run --rm -d --name lomi-test-postgres -p 127.0.0.1:5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=lomi postgres:17-alpine
# or point DATABASE_URL at any Postgres you can create databases on
```

Each run creates and drops its own `lomi_test_*` database and a fresh Redis container; your data is not touched.

What is covered, chosen by what is most likely to break:

- **Unit (`packages/core`):** evidence matching (wrapped quotes, partial amounts, case changes, signs and currencies) and carry-over (relocated passages, changed values, gaps).
- **Integration:** the real worker process against scripted provider replies — lease expiry and recovery, duplicate delivery, a stale writer after a recovered claim, provider failures and malformed output, Retry, a revision arriving mid-extraction, carry-over on the fixture invoices, review conflicts.
- **Compose drills (`pnpm test:compose`):** the built images with a local stand-in provider — seed idempotency, SIGTERM during extraction, Redis outage, worker `SIGKILL` + `FLUSHALL` + restart, and a paused worker returning after its run was recovered.

---

## Scope

**In:** text-layer PDFs (≤ 10 MiB, 25 pages, 80,000 characters), async extraction, grounded values and gaps, version history, review carry-over, failure recovery.

**Cut for time:** OCR, per-reviewer accounts, highlighting the quote inside the page text, automatic backoff-and-retry for transient provider errors (a failed run waits for **Retry**), list pagination.

**What I'd do next:**

1. Enqueue from the API right after the upload commits, keeping the 5 s sweep as the safety net — removes the start delay without adding a dual write that matters.
2. Retry rate-limit and 5xx provider errors automatically with backoff before surfacing `failed`.
3. Serve the stored parsed text and highlight each quote in context.
4. Record who reviewed, once there is auth.
5. Carry a "confirmed missing" decision forward when a field is a gap in both versions and the surrounding text is unchanged — today every gap is re-reviewed.

**At 10,000 documents:**

- Page `GET /documents` and stop computing progress per row on every list read (keep counters per version, updated in the review and publish transactions).
- Bound the reconciler: claim batches with `LIMIT … FOR UPDATE SKIP LOCKED` instead of reading every pending run each sweep.
- Move PDF bytes and LLM request/response bodies to object storage, keeping the hash and a pointer in Postgres; add retention for old audit rows.
- Size worker concurrency against the provider's rate limits and the Postgres connection pool, and watch queue age (oldest pending run) as the main health signal.
- Polling stays fine for a handful of reviewers; with many open tabs, switch the list to conditional requests or server-sent events fed from Postgres.

---

## Local dev (without Compose apps)

```sh
pnpm install --frozen-lockfile
pnpm migrate    # DATABASE_URL required
pnpm seed
pnpm dev
```

Requires Postgres (and Redis for the worker) reachable via env vars — see `.env.example`.
