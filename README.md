# Lomi Labs — PDF field review

Upload PDFs → async LLM extraction → human review with **exact source quotes**. Revisions keep prior review work when values and evidence still match.

**Stack:** pnpm + Turborepo · Next.js · Express · BullMQ worker · Postgres · Redis · Docker Compose.

---

## Run it

**Needs:** Docker Compose.

For LLM extraction, provide `ANTHROPIC_API_KEY` — either export it in your shell **or** copy the example env file (Compose reads `.env` in this directory automatically):

```sh
cp .env.example .env
# edit .env — at minimum set ANTHROPIC_API_KEY
docker compose up -d
```

Without a key, the stack still starts and the UI works; extractions fail with `llm_not_configured` until the key is set and the worker is recreated.

| Service | URL |
| --- | --- |
| Web | http://localhost:3000 |
| API | http://localhost:3001/documents |

`init` migrates Postgres and seeds three fixture documents (invoice, lease, market report). Same ingest path as real uploads.

---

## Quick demo (≈2 min)

1. Open the Meridian invoice — each field shows a quote or a gap reason.
2. Approve or correct a field (e.g. vendor name + note).
3. Upload `fixtures/documents/invoice-001.v2.pdf` as a revision — carry-over vs full re-review depends on v1 review state (see below).
4. Switch to **v1** in history — older version stays readable while v2 extracts.

**LLM errors:** Missing key → `llm_not_configured`. After fixing the key: `docker compose up -d --force-recreate worker`, then **Retry**. Default model: `claude-sonnet-5-5` (`LLM_MODEL`).

---

## Flow

**Rule of thumb:** Postgres holds truth (documents, runs, fields, reviews). Redis only moves work to the worker. The browser never talks to Redis or the worker directly.

### 1. Upload (synchronous — API)

1. **Web** sends the PDF to **API** (`POST /documents` or revision on an existing id).
2. **API** runs one **Postgres transaction**: save PDF bytes, create or bump `document_versions`, insert `extraction_runs` with status `pending`.
3. **API** responds **202** with document id, version, and run id — extraction has not run yet.
4. **Web** polls **API** every ~2s until the run is `complete`, `failed`, or still `pending`/`running`.

### 2. Extraction (asynchronous — worker)

1. **Worker** loop (every **5s**): read pending runs from **Postgres** → push a BullMQ job to **Redis** (job id includes run + attempt).
2. **Worker** picks up the job → **`claimRun`** in Postgres (row lease, ~30s, renewed every ~10s). If another worker already owns it, this delivery no-ops.
3. Load PDF from Postgres → **unpdf** text → **Anthropic** structured JSON for the document type’s field catalogue.
4. **Core** validates each value: quote must appear verbatim in the text (or mark a **gap**).
5. **`publish`** in one transaction: store parsed text, extracted values, optional LLM audit row, mark run **complete**. On failure, mark run **failed** (with code); history kept.
6. If **Redis is empty**, step 1 still works — pending runs are rediscovered from Postgres.

### 3. Review (synchronous — API)

1. **Web** loads snapshot from **API** (fields, quotes, review state, progress).
2. Reviewer **approves**, **rejects**, or **corrects** a field → **API** writes `reviews` in Postgres.
3. If the field was updated since the page loaded → **409**; UI refreshes.

### 4. Revision PDF (new version)

1. Same as upload, but tied to an existing document → new `document_versions` row + new `pending` run.
2. After publish, **carry-over** copies prior reviews when the extracted value is unchanged **and** the old quote still exists in the new PDF text; otherwise the field is pending again (changed fields flagged when comparing to the last successful version).

### Request path (who calls whom)

| Step | Path |
| --- | --- |
| Browser UI | `Web` → same-origin `/api/*` → **Express** (Next rewrite) |
| Upload / review | **API** ↔ **Postgres** only |
| Dispatch | **Worker** reads **Postgres** → enqueues **Redis** |
| Extract | **Worker** ↔ **Postgres** (claim, PDF, publish) + **Anthropic** |
| Status in UI | **Web** → **API** → **Postgres** (not Redis) |

---

## Decisions worth highlighting

| Topic | Choice |
| --- | --- |
| **Upload path** | Single transaction: store PDF, bump version, insert `pending` run — API returns **202** before extraction finishes |
| **Dispatch** | Worker polls Postgres every **5s** (`pendingAttempts`) and enqueues — survives Redis flush without losing work |
| **Concurrency** | **Row lease** on `extraction_runs` (claim / renew / heartbeat) — not “one worker owns the queue” |
| **Idempotency** | Duplicate BullMQ deliveries cannot double-publish; failed runs keep history; **Retry** starts a new run |
| **Revisions** | New PDF = new version; carry-over when value unchanged **and** prior quote still appears verbatim in new text |
| **Evidence** | Normalized whitespace/quotes; money as integer cents + ISO currency; strict date/number rules — else **gap** with reason |
| **Review conflicts** | Optimistic: **409** if someone else reviewed the field since load |

---

## Monorepo layout

| Path | Responsibility |
| --- | --- |
| `apps/api` | HTTP: upload, documents, progress, review, retry |
| `apps/worker` | Reconcile, BullMQ consumer, unpdf + Anthropic adapter |
| `apps/web` | App Router UI; `next.config` rewrites `/api` → API |
| `packages/contracts` | Zod API shapes + field catalogue |
| `packages/core` | Pure rules: evidence, money, carry-over, progress |
| `packages/db` | Drizzle schema, migrations, ingest, runs, publish |

One root `Dockerfile` — targets: `init`, `api`, `worker`, `web`.

---

## Tests

```sh
pnpm install --frozen-lockfile
pnpm test          # unit + integration (Postgres + ephemeral Redis)
pnpm test:compose  # recovery drills in Docker Compose
pnpm typecheck && pnpm lint && pnpm build
```

Integration covers evidence edge cases, lease timeout, duplicate queue delivery, provider failure, retry, revisions, review conflicts.

Compose drills cover seed idempotency, graceful shutdown, Redis outage, worker kill + `FLUSHALL`, and pending work recovery.

---

## Scope (this build)

**In:** Text-layer PDFs (≤10 MiB, 25 pages), async extraction, grounded values/gaps, version history, review carry-over, failure recovery.

**Out:** OCR, auth, hosted deploy, live push (SSE/WebSockets), rich PDF viewer, broad locale inference.

**Scale note:** PDFs and LLM audit bodies live in Postgres for a simple atomic upload; at higher volume, move blobs/audit to object storage and tune reconcile batching + worker concurrency against DB and provider limits.

---

## Local dev (without Compose apps)

```sh
pnpm install --frozen-lockfile
pnpm migrate    # DATABASE_URL required
pnpm seed
pnpm dev
```

Requires Postgres (and Redis for the worker) reachable via env vars — see `.env.example`.