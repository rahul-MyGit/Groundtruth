import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { claimRun, db, ingest } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

async function versionRuns(documentId: string) {
  const { rows } = await db.$client.query(
    `select v.number, r.id, r.status
     from extraction_runs r
     join document_versions v on v.id = r.version_id
     where v.document_id = $1
     order by v.number, r.run_no`,
    [documentId],
  );
  return rows as { number: number; id: string; status: string }[];
}

test("an older run finishes as history and a newer run waits to be claimed", async t => {
  const { upload } = await workspace(t);
  const first = (await upload("invoice", "invoice-001.pdf")).body;
  const quote = "Invoice Number: INV-2025-0847";
  const reply = {
    status: 200,
    body: { stop_reason: "end_turn", content: [{
      type: "text",
      text: JSON.stringify({ invoice_number: { value: "INV-2025-0847", quote, reason: null } }),
    }] },
  };
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  const close = startWorker(async versionId => {
    seen.push(versionId);
    if (versionId === first.versionId) await held;
    return reply;
  });
  try {
    await until(async () => seen.includes(first.versionId));
    const second = await ingest({
      type: "invoice",
      filename: "invoice-001.v2.pdf",
      bytes: await readFile(new URL("../../fixtures/documents/invoice-001.v2.pdf", import.meta.url)),
    }, first.documentId);
    assert.equal(second.version, 2);
    assert.equal(second.status, "queued");
    const afterUpload = await versionRuns(first.documentId);
    assert.equal(afterUpload[0].status, "processing");
    assert.equal(afterUpload[1].status, "pending");
    assert.equal(await claimRun(second.runId, 1), undefined);
    await delay(300);
    assert.deepEqual(seen, [first.versionId]);
    release();
    await until(async () => (await versionRuns(first.documentId))[0].status === "succeeded");
    const published = await db.$client.query(
      `select ev.value, ev.quote
       from extracted_values ev
       join document_versions v on v.id = ev.version_id
       where v.document_id = $1 and v.number = 1 and ev.field_key = 'invoice_number'`,
      [first.documentId],
    );
    assert.equal(published.rows[0].value, "INV-2025-0847");
    assert.equal(published.rows[0].quote, quote);
    await until(async () => (await versionRuns(first.documentId))[1].status === "succeeded");
    assert.deepEqual(seen, [first.versionId, second.versionId]);
  } finally {
    release();
    await close();
  }
});
