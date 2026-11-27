/* global AbortSignal, fetch, FormData */
import assert from "node:assert/strict";
import { Blob } from "node:buffer";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const project = `lomi-drill-${process.pid}`;
const database = `lomi_test_${process.pid}`;
const env = {
  ...process.env,
  DRILL_DATABASE: database,
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
};
const docker = (...args) =>
  execFileSync("docker", args, { env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).trim();
const compose = (...args) =>
  docker(
    "compose",
    "--env-file",
    "/dev/null",
    "-p",
    project,
    "-f",
    "compose.yaml",
    "-f",
    "tests/compose/compose.yaml",
    ...args,
  );
const sql = query =>
  JSON.parse(
    compose("exec", "-T", "postgres", "psql", "-U", "postgres", "-d", database, "-XAtqc", query),
  );
const seedRows = () =>
  sql(`select json_agg(seed order by seed.document_id) from (
  select document_id, number, v.id, r.id as run_id, r.run_no
  from document_versions v join extraction_runs r on r.version_id = v.id where document_id like 'doc-%'
) seed`);

async function waitFor(label, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function request(origin, path, options = {}, expectedStatus = 200) {
  const response = await fetch(origin + path, { ...options, signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, expectedStatus, path);
  return response.json();
}

async function uploadPdf(origin, path, file, type) {
  const form = new FormData();
  if (type) form.set("type", type);
  form.set(
    "file",
    new Blob([await readFile(`fixtures/documents/${file}`)], { type: "application/pdf" }),
    file,
  );
  return request(origin, path, { method: "POST", body: form }, 202);
}

test("isolated Compose startup and recovery drills", { timeout: 900_000 }, async t => {
  let pausedWorker;
  let paused = false;
  t.after(() => {
    if (paused) docker("unpause", pausedWorker);
    if (pausedWorker) docker("rm", "-f", pausedWorker);
    compose("down", "-v", "--remove-orphans");
  });

  compose("up", "-d", "--build", "api", "web", "redis", "provider");
  let origin = "http://" + compose("port", "web", "3000");
  let apiOrigin = "http://" + compose("port", "api", "3001");
  const provider = "http://" + compose("port", "provider", "4100");
  const detail = (id, version) =>
    request(origin, `/api/documents/${id}${version ? `?version=${version}` : ""}`);
  const upload = (type, file) => uploadPdf(apiOrigin, "/documents", file, type);
  const control = path => request(provider, path, { method: "POST" });
  const held = () =>
    waitFor("held provider request", async () => (await request(provider, "/state")).held.at(-1));
  const status = (id, desired) =>
    waitFor(`${id} to be ${desired}`, async () => {
      const doc = await detail(id);
      return doc.status === desired && doc;
    });

  const waitForWeb = () =>
    waitFor("web proxy", async () => {
      try {
        return (await fetch(origin + "/api/documents", { signal: AbortSignal.timeout(2000) })).ok;
      } catch {
        return false;
      }
    });

  await t.test("startup migrates and seeds v1 once through ingestion", async () => {
    await waitForWeb();
    assert.equal(sql("select to_json(current_database())"), database);
    const { items } = await request(origin, "/api/documents");
    assert.equal(items.length, 3);
    const page = await fetch(origin, { signal: AbortSignal.timeout(5000) });
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes(items[0].title));
    assert.ok(items.every(doc => doc.status === "queued" && doc.currentVersion === 1));
    assert.equal(sql("select to_json(count(*)) from extracted_values"), 0);
    const before = seedRows();
    assert.equal(before.length, 3);
    assert.ok(before.every(row => row.number === 1 && row.run_no === 1));
    compose("run", "-T", "--rm", "--no-deps", "init");
    assert.deepEqual(seedRows(), before);
  });
  const originalSeeds = seedRows();
  assert.equal(originalSeeds.length, 3);
  compose("up", "-d", "--build", "worker");
  for (const seed of originalSeeds) {
    const doc = await status(seed.document_id, "extracted");
    assert.equal(doc.runs[0].attempt, 1);
  }

  const reviewed = await upload("invoice", "invoice-001.pdf");
  const first = await status(reviewed.documentId, "extracted");
  const invoicePage = await fetch(origin + `/documents/${reviewed.documentId}`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(invoicePage.status, 200);
  const invoiceHtml = await invoicePage.text();
  assert.match(invoiceHtml, /\$5,230\.29/);
  assert.match(invoiceHtml, /Total Due: \$5,230\.29/);
  const vendor = first.values.find(field => field.field === "vendor_name");
  await request(origin, `/api/values/${vendor.id}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "correct",
      value: "Meridian Office Supplies, LLC",
      note: "Verified spelling",
      expectedRevision: 0,
    }),
  });
  const original = await detail(reviewed.documentId, 1);
  await uploadPdf(origin, `/api/documents/${reviewed.documentId}/versions`, "invoice-001.v2.pdf");
  const revised = await status(reviewed.documentId, "extracted");
  const history = await detail(reviewed.documentId, 1);
  assert.equal(history.isCurrent, false);
  assert.deepEqual(history.values, original.values);
  assert.equal(
    revised.values.find(field => field.field === "vendor_name").review.sourceReviewId,
    history.values.find(field => field.field === "vendor_name").review.id,
  );

  await control("/reject");
  const failed = await upload("market_report", "market-report-excerpt-001.pdf");
  const failure = await status(failed.documentId, "failed");
  assert.equal(failure.error.code, "llm_auth_error");
  const audit = () =>
    sql(`select json_build_object('request', request_body::json, 'response', response_body::json, 'status', http_status)
    from llm_calls where run_id = '${failed.runId}' and attempt = 1`);
  const failedCall = audit();
  assert.equal(failedCall.status, 401);
  assert.equal(failedCall.response.error.message, "Fixture rejected");
  assert.match(failedCall.request.messages[0].content, /Q3 2025/);

  await t.test("SIGTERM drains an active extraction", async () => {
    await control("/hold");
    const run = await upload("invoice", "invoice-001.pdf");
    await held();
    assert.equal((await detail(run.documentId)).status, "extracting");
    const workerId = compose("ps", "-q", "worker");
    compose("kill", "-s", "SIGTERM", "worker");
    await control("/release");
    await waitFor(
      "graceful worker exit",
      async () => docker("inspect", "-f", "{{.State.Status}}", workerId) === "exited",
    );
    assert.equal(docker("inspect", "-f", "{{.State.ExitCode}}", workerId), "0");
    assert.equal((await status(run.documentId, "extracted")).runs[0].attempt, 1);
    compose("up", "-d", "worker");
  });

  await t.test(
    "Test 10: Redis outage, SIGKILL, FLUSHALL and restart preserve durable work",
    async () => {
      await control("/hold");
      const interrupted = await upload("invoice", "invoice-001.pdf");
      await held();
      assert.equal((await detail(interrupted.documentId)).status, "extracting");

      compose("stop", "redis");
      const queued = await upload("lease", "lease-excerpt-001.pdf");
      assert.equal((await detail(queued.documentId)).status, "queued");
      assert.deepEqual(await detail(reviewed.documentId, 1), history);
      compose("kill", "-s", "SIGKILL", "worker");
      await status(interrupted.documentId, "queued");
      await control("/release");

      compose("up", "-d", "--wait", "redis");
      assert.equal(compose("exec", "-T", "redis", "redis-cli", "FLUSHALL"), "OK");
      assert.equal(compose("exec", "-T", "redis", "redis-cli", "DBSIZE"), "0");
      compose("restart", "postgres", "redis", "api", "web");
      compose("up", "-d", "--wait", "worker", "web");
      origin = "http://" + compose("port", "web", "3000");
      apiOrigin = "http://" + compose("port", "api", "3001");
      await waitForWeb();
      const recovered = await status(interrupted.documentId, "extracted");
      assert.deepEqual(
        recovered.calls.map(call => call.attempt),
        [2],
      );
      assert.equal(recovered.runs[0].attempt, 2);
      assert.equal((await status(queued.documentId, "extracted")).runs[0].attempt, 1);
      assert.deepEqual(await detail(reviewed.documentId, 1), history);
      assert.deepEqual(await detail(reviewed.documentId), revised);
      assert.deepEqual(await detail(failed.documentId), failure);
      assert.deepEqual(audit(), failedCall);
      assert.deepEqual(seedRows(), originalSeeds);
    },
  );

  await t.test("a paused worker cannot overwrite a recovered extraction", async () => {
    compose("stop", "worker");
    // Let the stale response reach publication before a heartbeat can abort it.
    pausedWorker = compose("run", "-d", "--no-deps", "-e", "HEARTBEAT_MS=60000", "worker");
    await control("/hold");
    const run = await upload("invoice", "invoice-001.pdf");
    const heldCall = await held();
    docker("pause", pausedWorker);
    paused = true;
    await status(run.documentId, "queued");
    compose("up", "-d", "worker");
    const committed = await status(run.documentId, "extracted");
    assert.deepEqual(
      committed.calls.map(call => call.attempt),
      [2],
    );

    docker("unpause", pausedWorker);
    paused = false;
    await control("/release");
    await waitFor("stale worker response", async () =>
      docker("logs", pausedWorker).includes(heldCall),
    );
    docker("stop", "-t", "10", pausedWorker);
    assert.equal(docker("inspect", "-f", "{{.State.ExitCode}}", pausedWorker), "0");
    assert.deepEqual(await detail(run.documentId), committed);
  });
});
