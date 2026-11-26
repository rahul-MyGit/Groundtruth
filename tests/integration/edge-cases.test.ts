import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

test("missing resources and invalid version queries return actionable API errors", async t => {
  const { api, upload } = await workspace(t);
  const missing = "doc-does-not-exist";
  for (const path of [`/documents/${missing}`, `/documents/${missing}/progress`]) {
    const { body } = await api.get(path).expect(404);
    assert.equal(body.error.code, "not_found");
  }
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const badVersion = await api
    .get(`/documents/${receipt.documentId}`)
    .query({ version: 0 })
    .expect(400);
  assert.equal(badVersion.body.error.code, "invalid_version");
  await api.get(`/documents/${receipt.documentId}`).query({ version: 99 }).expect(404);
  await api.post(`/values/${randomUUID()}/review`).send({ action: "approve" }).expect(404);
});

test("retry and duplicate uploads stay idempotent while extraction is still queued", async t => {
  const { api, upload } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const retry = (
    await api.post(`/documents/${receipt.documentId}/retry`).send({ version: 1 }).expect(200)
  ).body;
  assert.deepEqual(
    [retry.runId, retry.status, retry.deduplicated],
    [receipt.runId, "queued", true],
  );
  const samePdf = (
    await api
      .post(`/documents/${receipt.documentId}/versions`)
      .attach("file", "../../fixtures/documents/invoice-001.pdf")
      .expect(200)
  ).body;
  assert.deepEqual(
    [samePdf.version, samePdf.versionId, samePdf.runId, samePdf.deduplicated],
    [receipt.version, receipt.versionId, receipt.runId, true],
  );
});

const invoice = {
  invoice_number: { value: "INV-2025-0847", quote: "Invoice Number: INV-2025-0847", reason: null },
  issue_date: { value: "2025-09-14", quote: "Issue Date: 2025-09-14", reason: null },
  due_date: { value: "2025-10-14", quote: "Due Date: 2025-10-14", reason: null },
  vendor_name: {
    value: "MERIDIAN OFFICE SUPPLIES LLC",
    quote: "MERIDIAN OFFICE SUPPLIES LLC",
    reason: null,
  },
  total_amount: { value: "$5,230.29", quote: "Total Due: $5,230.29", reason: null },
};

test("a hallucinated amount is stored as a gap even when its quote is verbatim", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const close = startWorker(async () => ({
    status: 200,
    body: {
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...invoice,
            total_amount: {
              value: "$5,230.28",
              quote: invoice.total_amount.quote,
              reason: null,
            },
          }),
        },
      ],
    },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const total = (await detail(receipt.documentId)).values.find(
      (field: { field: string }) => field.field === "total_amount",
    );
    assert.ok(total);
    assert.equal(total.value, null);
    assert.deepEqual(total.gap, {
      code: "value_not_in_evidence",
      reason: "Value absent from its passage.",
    });
    assert.equal(total.quote, null);
  } finally {
    await close();
  }
});
