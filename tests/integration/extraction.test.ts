import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

const invoice = {
  invoice_number: { value: "INV-2025-0847", quote: "Invoice Number: INV-2025-0847", reason: null },
  issue_date: { value: "2025-09-14", quote: "Issue Date: 2025-09-14", reason: null },
  due_date: { value: "2025-10-14", quote: "Due Date: 2025-10-14", reason: null },
  vendor_name: { value: "MERIDIAN OFFICE SUPPLIES LLC", quote: "MERIDIAN OFFICE SUPPLIES LLC", reason: null },
  total_amount: { value: "$5,230.29", quote: "Total Due: $5,230.29", reason: null },
};

test("an uploaded invoice publishes its verified number, dates, amount and audited call", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const close = startWorker(async () => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify(invoice),
    }] },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const doc = await detail(receipt.documentId);
    assert.equal(doc.values.length, 5);
    assert.equal(doc.progress.pending, 5);
    assert.ok(doc.values.every((f: { value: string | null; gap: unknown }) => f.value && !f.gap));
    assert.deepEqual(Object.fromEntries(doc.values.map((f: { field: string; value: string; quote: string }) => [f.field, [f.value, f.quote]])),
      Object.fromEntries(Object.entries(invoice).map(([field, { value, quote }]) => [field, [value, quote]])));
    assert.equal(doc.calls[0].runId, receipt.runId);
    assert.equal(doc.calls[0].attempt, 1);
    assert.equal(doc.calls[0].requestBody, undefined);
    assert.equal(doc.calls[0].responseBody, undefined);
    const audit = await db.$client.query(
      "select request_body, response_body from llm_calls where run_id = $1 and attempt = 1",
      [receipt.runId],
    );
    const schema = JSON.parse(audit.rows[0].request_body).output_config.format.schema;
    assert.deepEqual(schema.required.sort(), ["due_date", "invoice_number", "issue_date", "total_amount", "vendor_name"]);
    assert.equal(schema.additionalProperties, false);
    assert.ok(audit.rows[0].response_body.includes(invoice.invoice_number.quote));
  } finally {
    await close();
  }
});
