import assert from "node:assert/strict";
import { workspace, until } from "./workspace.js";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { claimRun, db, failRun } from "@lomi/db";
import { Queue, QueueEvents } from "bullmq";
import { startWorker } from "../../apps/worker/src/reconcile.js";

import { workerProcess } from "./worker-process.js";

after(() => db.$client.end());

test("Test 7: a blocked extraction and a Redis outage do not block uploads or status reads", async t => {
  const { docker, redis, upload, detail } = await workspace(t);
  const first = (await upload("invoice", "invoice-001.pdf")).body;
  for (const invalid of ["0", "-1", "bad"]) {
    process.env.LEASE_SECONDS = invalid;
    await assert.rejects(claimRun(first.runId, 99), /LEASE_SECONDS/);
  }
  process.env.LEASE_SECONDS = "1.5";
  process.env.HEARTBEAT_MS = "100";
  process.env.WORKER_CONCURRENCY = "";
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const queue = new Queue("extraction", { connection: { url: process.env.REDIS_URL } });
  const close = startWorker(async versionId => {
    calls.push(versionId);
    if (versionId === first.versionId) await held;
    return { status: 503, body: { error: "Provider unavailable" } };
  });
  try {
    await until(async () => calls.includes(first.versionId));
    assert.equal((await detail(first.documentId)).status, "extracting");
    const job = await queue.getJob(`run-${first.runId}-a1`);
    assert.ok(job);
    assert.deepEqual(job.data, { runId: first.runId, attempt: 1 });
    assert.equal(job.opts.attempts, 1);
    assert.equal(await claimRun(first.runId, 1), undefined);
    await delay(1750);
    assert.equal((await detail(first.documentId)).status, "extracting");
    const ttl = await db.$client.query(
      "select lease_until > now() + interval '1 second' as extended from extraction_runs where id = $1",
      [first.runId],
    );
    assert.equal(ttl.rows[0].extended, true);
    assert.equal(await failRun(first.runId, 2, "provider_error", "Stale attempt"), false);
    docker("pause", redis);
    let second: { documentId: string; versionId: string };
    try {
      second = (await upload("lease", "lease-excerpt-001.pdf")).body;
      assert.equal((await detail(first.documentId)).status, "extracting");
      assert.equal((await detail(second.documentId)).status, "queued");
      release();
      await until(async () => (await detail(first.documentId)).status === "failed");
      const failed = await detail(first.documentId);
      assert.equal(failed.error.code, "provider_error");
      assert.equal(failed.calls[0].runId, first.runId);
      assert.equal(failed.calls[0].attempt, 1);
      assert.equal(failed.calls[0].responseBody, undefined);
      const audit = await db.$client.query(
        "select response_body from llm_calls where run_id = $1 and attempt = 1",
        [first.runId],
      );
      assert.deepEqual(JSON.parse(audit.rows[0].response_body), { error: "Provider unavailable" });
    } finally {
      docker("unpause", redis);
    }
    await until(async () => (await detail(second.documentId)).status === "failed");
    assert.deepEqual(calls, [first.versionId, second.versionId]);
  } finally {
    release();
    await close();
    await queue.close();
  }
});

test("Test 8: a stale writer cannot publish or fail a recovered run", async t => {
  const { upload, detail } = await workspace(t);
  const { documentId, versionId, runId } = (await upload("invoice", "invoice-001.pdf")).body;
  process.env.LEASE_SECONDS = "2";
  process.env.HEARTBEAT_MS = "10000";
  process.env.WORKER_CONCURRENCY = "2";

  const quote = "Invoice Number: INV-2025-0847";
  const invoiceNumber = { value: "INV-2025-0847", quote, reason: null };
  const errors = t.mock.method(console, "error", () => {});
  let claims = 0;
  let staleReplyReturned = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const close = startWorker(async () => {
    const attempt = ++claims;
    if (attempt === 1) {
      // Simulate a provider that still replies after the worker loses its lease.
      await held;
      staleReplyReturned = true;
    }
    return {
      status: 200,
      body: {
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              invoice_number:
                attempt === 1
                  ? { value: null, quote: null, reason: "Invoice number missing" }
                  : invoiceNumber,
            }),
          },
        ],
      },
    };
  });

  let published;
  try {
    await until(async () => claims >= 1);
    // The short lease is already on claim 1. Give the recovered claim a full lease.
    process.env.LEASE_SECONDS = "30";
    await until(async () => (await detail(documentId)).status === "extracted");
    published = await detail(documentId);
    assert.equal(claims, 2);
    assert.equal(published.calls.length, 1);
    assert.equal(published.calls[0].attempt, 2);
    const number = published.values.find(
      (field: { field: string }) => field.field === "invoice_number",
    );
    assert.ok(number);
    assert.equal(number.value, invoiceNumber.value);
    assert.equal(number.quote, quote);
  } finally {
    release();
    await close();
  }

  assert.ok(staleReplyReturned);
  assert.deepEqual(
    errors.mock.calls.map(call => call.arguments),
    [],
  );
  assert.equal(await failRun(runId, 1, "provider_error", "Late provider failure"), false);
  assert.deepEqual(await detail(documentId), published);
  const runs = await db.$client.query(
    "select id, attempt, status from extraction_runs where version_id = $1",
    [versionId],
  );
  assert.deepEqual(runs.rows, [{ id: runId, attempt: 2, status: "succeeded" }]);
});

test("Test 9: duplicate BullMQ deliveries and replay leave the committed fields intact", async t => {
  const { upload, detail } = await workspace(t);
  const { documentId, runId, versionId } = (await upload("invoice", "invoice-001.pdf")).body;
  process.env.LEASE_SECONDS = "30";
  process.env.WORKER_CONCURRENCY = "1";
  const connection = { url: process.env.REDIS_URL };
  const queue = new Queue("extraction", { connection });
  const events = new QueueEvents("extraction", { connection });
  await events.waitUntilReady();
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let claims = 0;
  const provider = async () => {
    claims++;
    await held;
    return {
      status: 200,
      body: { stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] },
    };
  };
  const close = [startWorker(provider), startWorker(provider)];
  const data = { runId, attempt: 1 };
  try {
    await until(async () => claims === 1);
    // A second transport delivery carries the same durable job identity.
    const duplicate = await queue.add("extract", data, { jobId: "duplicate" });
    await duplicate.waitUntilFinished(events, 3000);
    assert.equal((await detail(documentId)).status, "extracting");
    release();
    await until(async () => (await detail(documentId)).status === "extracted");
    const published = await detail(documentId);
    const replay = await queue.add("extract", data, { jobId: "replay" });
    await replay.waitUntilFinished(events, 3000);
    assert.equal(claims, 1);
    assert.deepEqual(await detail(documentId), published);
    assert.deepEqual(published.values.map((field: { field: string }) => field.field).sort(), [
      "due_date",
      "invoice_number",
      "issue_date",
      "total_amount",
      "vendor_name",
    ]);
    const { rows } = await db.$client.query(
      "select id, status, attempt from extraction_runs where version_id = $1",
      [versionId],
    );
    assert.deepEqual(rows, [{ id: runId, status: "succeeded", attempt: 1 }]);
  } finally {
    release();
    await Promise.all(close.map(stop => stop()));
    await Promise.all([queue.close(), events.close()]);
  }
});

test("Test 11: three killed workers exhaust the run and expired processing reads as queued", async t => {
  const { upload, detail } = await workspace(t);
  const { documentId, runId } = (await upload("invoice", "invoice-001.pdf")).body;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const worker = workerProcess(t, { LEASE_SECONDS: "2", HEARTBEAT_MS: "100" });
    await until(async () => worker.calls.length === 1);
    assert.equal((await detail(documentId)).status, "extracting");
    assert.deepEqual(await worker.stop("SIGKILL"), [null, "SIGKILL"]);
    await until(async () => (await detail(documentId)).status === "queued");
    const { rows } = await db.$client.query(
      "select status, attempt from extraction_runs where id = $1",
      [runId],
    );
    assert.deepEqual(rows, [{ status: "processing", attempt }]);
  }
  const fourth = workerProcess(t);
  await until(async () => (await detail(documentId)).status === "failed");
  assert.equal((await detail(documentId)).error.code, "worker_interrupted");
  await delay(5100);
  assert.deepEqual(fourth.calls, []);
  const { rows } = await db.$client.query(
    "select status, attempt from extraction_runs where id = $1",
    [runId],
  );
  assert.deepEqual(rows, [{ status: "failed", attempt: 3 }]);
  await fourth.stop("SIGTERM");
});
