# Lomi Labs PDF review

## Run locally

Install Docker with Compose. Supply `ANTHROPIC_API_KEY` through your shell environment or local Compose env file. Then start the stack.

```sh
docker compose up
```

Open [the web app](http://localhost:3000). The API is on [port 3001](http://localhost:3001/documents). Postgres and Redis are on the Compose network. The init service waits for Postgres, applies checked-in migrations, and ingests version 1 of the invoice, lease and market report through the same database transaction used for uploads. Each seed creates a queued run for the real worker. Init can resume after a partial seed and preserves existing IDs on later starts.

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

Postgres owns seven tables. `documents` holds the stable identity and `document_versions` stores the PDF, digest and comparison baseline. `parsed_text` stores each successful version’s source text. `extraction_runs` holds queue intent, claim count and outcomes. `llm_calls` records the request and final SDK response or error per claim when available. `extracted_values` stores one observation per expected field. `reviews` adds decisions beside that observation and links carried decisions to their source review.

Upload commits the PDF and a pending run before responding. A five-second worker scan sends pending work to BullMQ. A job carries the run ID and claim number. Postgres grants a 30-second lease that the worker renews every 10 seconds while it parses and calls the provider. The worker publishes the text, values, carried reviews and call audit together, or records the failure. Both writes require the current claim and a live lease. An expired lease reads as queued. The worker recovers up to three claims per run, then records an interruption. Retry starts a fresh run and keeps the earlier failure available. A crash can lead to a repeated provider call and charge.

Redis distributes deliveries across workers. After a flush, Postgres still contains every work order, result and review, and the scan rebuilds deliveries. A duplicate delivery returns without making a provider call when its claim is rejected. Graceful shutdown lets active work finish. Compose gives the worker 20 seconds to drain. Page views poll every two seconds while visible and active, and refresh on focus, manual refresh or a mutation.

## Evidence and revisions

“Verbatim” means an exact, case-sensitive passage in the parsed text of that PDF version after collapsing Unicode whitespace and folding the documented curly-quote and dash variants. A quote may span lines or pages. A whole-token check rejects clipped evidence such as `Total Due: $5,230` inside `Total Due: $5,230.29`. A string candidate can match case-insensitively inside its verified quote and is stored with the source spelling. Dates are ISO, counts and percentages are parsed, and unsigned dollar amounts are stored as integer cents. Money accepts a bare amount or a dollar sign. A missing value, invalid value or unsupported quote yields a gap with a reason.

A revision is current as soon as it is accepted. Earlier work finishes as read-only history, then the new extraction can claim work. The baseline is the latest earlier success. The same canonical machine value and a surviving original quote anywhere in the new source are required for carry-over. A new quote may have different boundaries. A changed value, changed evidence or gap goes back to pending with the previous value and decision alongside it. Identical current PDF bytes reuse the current version. Restoring earlier bytes creates a new version.

Corrections preserve the machine value and its quote or gap. Approving a gap confirms it is missing. Each accepted decision appends a review, and a stale expected revision returns 409. The latest review determines the field’s progress bucket, so a carried decision counts once.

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

`pnpm test` migrates disposable `lomi_test_*` databases and uses a fresh Redis container per integration case. Tests upload the supplied PDFs and run the worker with controlled provider responses. They cover evidence, lease expiry, duplicate deliveries, provider failures, Retry, revisions and review conflicts.

`pnpm test:compose` builds a separate Compose project, uses disposable volumes and random loopback ports, and points the real SDK at a local fixture provider. It verifies seed idempotency, graceful shutdown, Redis outage, a killed worker followed by `FLUSHALL` and restart, and a paused worker returning after a replacement has published. It checks stable field and review IDs, version history and the stored request and final error after restart.

## Tradeoffs and handoff

The app stores PDFs and provider audit bodies in Postgres for a simple atomic upload and reproducible evidence. The demo handles text-layer PDFs up to 10 MiB, 25 pages and 80,000 text units. OCR, authentication, hosted deployment, live push, broad currency and date inference, and a separate raw audit UI are outside this local demo.

At 10,000 documents, measure queue age, provider usage, database size and read plans first. Move PDF bytes and older audit bodies to object storage behind their current storage boundary. Page document lists, batch pending work scans, and tune worker concurrency against provider rate limits and the database connection budget.

The default model is configured in Compose. The planning estimate is 1–2k input tokens and about 0.5k output tokens per fixture call, generally one claim per healthy extraction. The deterministic suite covers both invoice review scenarios. The ten-cycle live-model result and provider token measurements are unmeasured.

Submit the accessible repository link and a public Gist with one credential-scrubbed file per coding-agent session. Check access signed out before submitting by 28 November 2026 at 23:59 UTC. [Lomi Labs submission portal](https://submit.lomilabs.ai)
