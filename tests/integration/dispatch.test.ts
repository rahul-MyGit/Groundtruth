import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { claimRun, db, failRun, listDocuments } from "@lomi/db";
import { Queue } from "bullmq";
import request from "supertest";
import { startWorker } from "../../apps/worker/src/reconcile.js";

test("Test 7: a blocked extraction and a Redis outage do not block uploads or status reads", async t => {
  t.after(() => db.$client.end());
  const database = await db.$client.query("select current_database() as name");
  assert.match(database.rows[0].name, /^lomi_test_\d+$/);
  assert.deepEqual(await listDocuments(), []);

  const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
  const redis = docker("run", "--pull=never", "-d", "-p", "127.0.0.1::6379", "redis:7-alpine");
  try {
    process.env.REDIS_URL = "redis://" + docker("port", redis, "6379/tcp");
    const { createApp } = await import("../../apps/api/src/app.js");
    const api = request(createApp(listDocuments));
    const upload = (type: string, file: string) => api.post("/documents").field("type", type)
      .attach("file", "../../fixtures/documents/" + file).timeout(3000).expect(202);
    const detail = async (id: string) => (await api.get("/documents/" + id).timeout(3000).expect(200)).body;
    const first = (await upload("invoice", "invoice-001.pdf")).body;
    for (const invalid of ["0", "-1", "bad"]) {
      process.env.LEASE_SECONDS = invalid;
      await assert.rejects(claimRun(first.runId, 99), /LEASE_SECONDS/);
    }
    process.env.LEASE_SECONDS = "45";
    process.env.WORKER_CONCURRENCY = "";
    const calls: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const queue = new Queue("extraction", { connection: { url: process.env.REDIS_URL } });
    const close = startWorker(async versionId => {
      calls.push(versionId);
      if (versionId === first.versionId) await held;
      throw new Error("Provider unavailable");
    });
    try {
      await until(async () => calls.includes(first.versionId));
      assert.equal((await detail(first.documentId)).status, "extracting");
      const job = await queue.getJob(`run-${first.runId}-a1`);
      assert.ok(job);
      assert.deepEqual(job.data, { runId: first.runId, attempt: 1 });
      assert.equal(job.opts.attempts, 1);
      assert.equal(await claimRun(first.runId, 1), undefined);
      const ttl = await db.$client.query("select lease_until > now() + interval '30 seconds' as extended from extraction_runs where id = $1", [first.runId]);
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
        assert.equal((await detail(first.documentId)).error.message, "Provider unavailable");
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
    await db.$client.query("truncate documents cascade");
  } finally {
    docker("rm", "-fv", redis);
  }
});

async function until(condition: () => Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (!await condition()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for the worker");
    await delay(50);
  }
}
