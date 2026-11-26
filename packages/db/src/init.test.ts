import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { db } from "./client.js";
import { uploadDocument } from "./ingest.js";
import { readVersionPdf } from "./pdf.js";

after(() => db.$client.end());

test("seed resumes after one commit and preserves all v1 and run IDs", async () => {
  const database = await db.$client.query("select current_database() as name");
  assert.match(database.rows[0].name, /^lomi_test_\d+$/);
  const seed = () => execFileSync("pnpm", ["-w", "seed"], { stdio: "pipe" });
  const rows = async () =>
    (
      await db.$client.query(`
    select document_id, number, v.id, r.id as run_id, status, sha256 = sha256(pdf_bytes) as valid_digest
    from document_versions v join extraction_runs r on r.version_id = v.id
    where document_id like 'doc-%' order by document_id`)
    ).rows;
  await db.$client.query(
    "alter table documents add constraint interrupt_seed check (id <> 'doc-lease-001')",
  );
  assert.throws(seed);
  const partial = await rows();
  assert.equal(partial.length, 1);
  await db.$client.query("alter table documents drop constraint interrupt_seed");
  seed();
  const complete = await rows();
  assert.deepEqual(complete[0], partial[0]);
  assert.deepEqual(
    complete.map(row => row.document_id),
    ["doc-invoice-001", "doc-lease-001", "doc-report-001"],
  );
  assert.ok(
    complete.every(row => row.number === 1 && row.status === "pending" && row.valid_digest),
  );
  const invoice = await readFile(
    new URL("../../../fixtures/documents/invoice-001.pdf", import.meta.url),
  );
  assert.deepEqual(await readVersionPdf(complete[0].id), invoice);
  const duplicate = await uploadDocument(
    { type: "invoice", filename: "again.pdf", bytes: invoice },
    "doc-invoice-001",
  );
  assert.equal(duplicate.deduplicated, true);
  assert.equal(duplicate.runId, complete[0].run_id);
  seed();
  assert.deepEqual(await rows(), complete);
});
