import assert from "node:assert/strict";
import { after, test } from "node:test";
import { claimRun, db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

const v1 = "invoice-001.pdf";
const v2 = "invoice-001.v2.pdf";
const quote = "Invoice Number: INV-2025-0847";
const reply = {
  status: 200,
  body: {
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({ invoice_number: { value: "INV-2025-0847", quote, reason: null } }),
      },
    ],
  },
};

for (const predecessor of ["success", "failure", "failure after success"]) {
  test(`Test 13: a revision waits for its older run (${predecessor})`, async t => {
    const { api, upload, revision, detail } = await workspace(t);
    const first = (await upload("invoice", v1)).body;
    const id = first.documentId;
    let older = first;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const seen: string[] = [];
    const close = startWorker(async versionId => {
      seen.push(versionId);
      const isHeld =
        older.versionId === versionId &&
        (predecessor !== "failure after success" || older.version === 2);
      if (!isHeld) return reply;
      await held;
      return predecessor === "success"
        ? reply
        : { status: 422, body: { error: "Fixture rejected" } };
    });
    try {
      const hasEarlierSuccess = predecessor === "failure after success";
      if (hasEarlierSuccess) {
        await until(async () => (await detail(id)).status === "extracted");
        older = (await revision(id, v2).expect(202)).body;
      }
      await until(async () => seen.includes(older.versionId));
      const file = hasEarlierSuccess ? v1 : v2;
      const newer = (await revision(id, file).expect(202)).body;
      assert.equal(newer.version, older.version + 1);
      assert.equal(newer.status, "queued");
      const duplicate = (await revision(id, file).expect(200)).body;
      assert.deepEqual(duplicate, { ...newer, deduplicated: true });
      assert.equal((await detail(id)).version, newer.version);
      assert.equal((await detail(id)).lastExtractedVersion, hasEarlierSuccess ? 1 : null);
      assert.equal((await detail(id, older.version)).isCurrent, false);
      assert.equal((await detail(id, older.version)).status, "extracting");
      assert.equal(await claimRun(newer.runId, 1), undefined);
      await api.post(`/documents/${id}/retry`).send({ version: older.version }).expect(409);
      release();
      await until(async () => (await detail(id)).status === "extracted");
      assert.equal(seen.length, newer.version);
      const historical = await detail(id, older.version);
      assert.equal(historical.isCurrent, false);
      assert.equal(historical.status, predecessor === "success" ? "extracted" : "failed");
      assert.equal((await detail(id)).baselineVersion, predecessor === "failure" ? null : 1);
      if (predecessor === "success") {
        assert.equal(
          historical.values.find((field: { field: string }) => field.field === "invoice_number")
            .quote,
          quote,
        );
        const rollback = (await revision(id, v1).expect(202)).body;
        assert.equal(rollback.version, 3);
        assert.equal((await detail(id)).lastExtractedVersion, 2);
        await until(async () => (await detail(id)).status === "extracted");
        assert.equal((await detail(id)).baselineVersion, 2);
      }
    } finally {
      release();
      await close();
    }
  });
}

test("revision uploads inherit type and require an existing document", async t => {
  const { api, upload, revision } = await workspace(t);
  const first = (await upload("invoice", v1)).body;
  await api
    .post(`/documents/${first.documentId}/versions`)
    .field("type", "lease")
    .attach("file", "../../fixtures/documents/" + v2)
    .expect(400);
  await revision("missing", v2).expect(404);
  await api.get(`/documents/${first.documentId}?version=2`).expect(404);
});
