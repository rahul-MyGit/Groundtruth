import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

test("an uploaded invoice publishes its verified number, gaps and audited call", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const quote = "Invoice Number: INV-2025-0847";
  const close = startWorker(async () => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify({ invoice_number: { value: "INV-2025-0847", quote, reason: null },
        vendor_name: { value: "Imaginary", quote: "Imaginary vendor", reason: null } }),
    }] },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const doc = await detail(receipt.documentId);
    assert.equal(doc.values.length, 5);
    assert.equal(doc.progress.pending, 5);
    assert.ok(doc.values.every((f: { value: string | null; gap: { reason: string } | null }) => f.value || f.gap?.reason));
    assert.deepEqual(doc.values.filter((f: { value: string | null }) => f.value).map(
      (f: { value: string; quote: string }) => [f.value, f.quote]), [["INV-2025-0847", quote]]);
    assert.equal(doc.calls[0].runId, receipt.runId);
    assert.equal(doc.calls[0].attempt, 1);
    const schema = JSON.parse(doc.calls[0].requestBody).output_config.format.schema;
    assert.deepEqual(schema.required.sort(), ["due_date", "invoice_number", "issue_date", "total_amount", "vendor_name"]);
    assert.equal(schema.additionalProperties, false);
    assert.ok(doc.calls[0].responseBody.includes(quote));
  } finally {
    await close();
  }
});
