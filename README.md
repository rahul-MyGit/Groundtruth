# Lomi Labs PDF review

## Run locally

Install Docker with Compose. Supply `ANTHROPIC_API_KEY` through your shell environment or local Compose env file. Then start the stack.

```sh
docker compose up
```

Open [the web app](http://localhost:3000). The API is on [port 3001](http://localhost:3001/documents). Postgres and Redis are on the Compose network. The init service waits for Postgres and applies the checked-in migrations. It then uses the same ingest routine as uploads to add version 1 of the invoice, lease and market report. Each document gets its own transaction and a queued job for the worker. Init can resume after a partial seed and preserves existing IDs on later starts.

1. Open the Meridian invoice. Each value appears beside its source quote or the reason it is missing.
2. Approve each v1 field or save a correction. Try correcting the vendor name and adding a note.
3. Upload `fixtures/documents/invoice-001.v2.pdf` as a revision. After extraction, due date and total appear first. With all five v1 fields reviewed, two are pending and three reviews carry. With no v1 reviews, all five remain pending and exactly two are marked changed.
4. Open v1 from the history links to see its original values, quotes and review history. During a new extraction, the last extracted version is available read-only.

A missing key produces an actionable `llm_not_configured` failure. If the provider returns 401, replace the key. In both cases, apply the updated worker environment with `docker compose up -d --force-recreate worker`, then click **Retry**. The worker defaults to `claude-sonnet-5-5`. Set `LLM_MODEL` to select another structured-output model.

## Architecture

| Workspace | Responsibility |
| --- | --- |
| `apps/api` | Express upload, status, progress and review endpoints |
| `apps/worker` | BullMQ consumer, Postgres recovery loop, unpdf and Anthropic SDK adapter |
| `apps/web` | Next.js review UI with a same-origin API proxy |
| `packages/contracts` | Zod request and response schemas and the fixture field catalogue |
| `packages/core` | Evidence matching, typed values, carry-over and progress rules |
| `packages/db` | Drizzle schema, migrations, reads and transactions |

One workspace Dockerfile builds the API, worker, web and init targets from the frozen pnpm lockfile.

Postgres stores the document in `documents` and each PDF version in `document_versions`. The worker saves the extracted text in `parsed_text`, the results or gaps in `extracted_values`, and the provider request and final response in `llm_calls` when available. `extraction_runs` tracks work and failures. `reviews` keeps each decision and links copied decisions back to the original review.

The API saves the PDF and queues its extraction in Postgres before replying. Every five seconds the worker checks Postgres for work to send through Redis. A worker gets 30 seconds to work on a job and renews that timer every 10 seconds. If the time runs out, the job shows as queued again and another worker can take it. Only the worker that still owns the job can save its result or failure. After three interrupted attempts, the job shows a failure. **Retry** starts a new job and keeps the earlier failure in history.

If Redis is flushed, the worker rebuilds the queue from Postgres. Delivering the same job twice still produces one result. A crash can repeat a provider call and its cost. Compose gives the worker 20 seconds to finish active work during shutdown. Visible pages refresh every two seconds while an extraction is queued or running.

## Evidence and revisions

A verbatim quote matches the same PDF version exactly, including case, after the app collapses whitespace and standardizes curly quotes and dashes. A quote can span lines or pages. The app checks the whole value, so `Total Due: $5,230` cannot support an amount printed as `Total Due: $5,230.29`. Text values use the spelling in the PDF. Dates use ISO format, and the app checks counts and percentages as numbers.

Amounts can be in any currency: a symbol ($, €, £, ¥, ₹) or a 3-letter ISO code (USD, EUR, JPY, CHF, ...) right before or after the number sets the currency, and an amount with neither is USD. Numbers use optional thousands separators and 0, 1 or 2 decimal places. Currency words ("50.00 pounds"), signs and other letters next to the amount are rejected. The app stores amounts as integer cents (x100) in `value` and the ISO code in its own `currency` column ("JPY 5,230.29" → value "523029", currency "JPY"). Non-money fields have a null currency. The API returns `currency` and `effectiveCurrency` on each value, and `currency` on each review next to `correctedValue`. Anything outside these formats becomes a gap with a reason.

A new upload becomes the current version immediately. The older job finishes and stays available in read-only history. The new job compares its results with the most recent earlier version that finished successfully. A review carries forward if the extracted value is the same and the previous quote still appears in the new PDF. Otherwise the reviewer sees the old value and decision next to the new one. Uploading the current PDF again reuses that version. Uploading an older PDF creates a new version.

Corrections are stored alongside the original extraction. Approving a gap confirms that the value is missing. Every decision is kept in history, and the latest one counts toward progress. If someone else has already reviewed the field since you opened it, the API returns 409 and the page shows the updated decision.

## Tests and recovery drills

Use Node 22.13 or newer, pnpm 10.23.0, Docker, the Postgres client tools, and a local Postgres admin connection at `postgres://postgres:postgres@localhost:5432/lomi`. Start a dedicated test server if you have no local Postgres.

```sh
docker run --rm -d --name lomi-test-postgres -p 127.0.0.1:5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=lomi postgres:17-alpine
```

```sh
pnpm install --frozen-lockfile
docker pull redis:7-alpine
unset DATABASE_URL
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm test:compose
```

`pnpm test` migrates disposable `lomi_test_*` databases and uses a fresh Redis container per integration case. Tests upload the supplied PDFs and run the worker with controlled provider responses. They cover evidence, worker timeouts, duplicate deliveries, provider failures, Retry, revisions and review conflicts.

`pnpm test:compose` builds a separate Compose project, uses disposable volumes and random loopback ports, and points the real SDK at a local fixture provider. It verifies seed idempotency, graceful shutdown, Redis outage, a killed worker followed by `FLUSHALL` and restart, and a paused worker returning after a replacement has published. It checks stable field and review IDs, version history and the stored request and final error after restart.

## Tradeoffs and handoff

The app stores PDFs and provider audit bodies in Postgres for a simple atomic upload and reproducible evidence. The demo handles text-layer PDFs up to 10 MiB, 25 pages and 80,000 characters of extracted text as measured by JavaScript’s string length. OCR, authentication, hosted deployment, live push, broad currency and date inference, and a separate raw audit UI are outside this local demo.

At 10,000 documents, measure queue age, provider usage, database size and read plans first. Move PDF bytes and older audit bodies to object storage behind their current storage boundary. Page document lists, batch pending work scans, and tune worker concurrency against provider rate limits and the database connection budget.

The default model is configured in Compose. The planning estimate is 1–2k input tokens and about 0.5k output tokens per fixture call, usually one attempt per extraction. The deterministic suite covers both invoice review scenarios. The ten-cycle live-model result and provider token measurements are unmeasured.

Submit the accessible repository link and a public Gist with one credential-scrubbed file per coding-agent session. Check access signed out before submitting by 28 November 2026 at 23:59 UTC. [Lomi Labs submission portal](https://submit.lomilabs.ai)
