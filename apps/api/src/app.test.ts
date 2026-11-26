import assert from "node:assert/strict";
import { db, listDocuments, readVersionPdf } from "@lomi/db";
import { after, test } from "node:test";
import request from "supertest";
import { createApp } from "./app.js";

after(() => db.$client.end());

test("GET /documents reads the list and returns an empty items array", async () => {
  const listDocuments = test.mock.fn(async () => []);
  await request(createApp(listDocuments)).get("/documents").expect(200, { items: [] });
  assert.equal(listDocuments.mock.callCount(), 1);
});

test("GET /documents returns a server error when the database read fails", async () => {
  const app = createApp(async () => {
    throw new Error("read failed");
  });
  await request(app)
    .get("/documents")
    .expect(500, {
      error: { code: "internal_error", message: "Document request failed." },
    });
});

const api = request(createApp(listDocuments));
const pdf = Buffer.from("%PDF-1.7\n");
const post = () => api.post("/documents");

test("invalid uploads return 400 without creating documents", async () => {
  const database = await db.$client.query("select current_database() as name");
  assert.match(database.rows[0].name, /^lomi_test_\d+$/);
  const invalid = [
    post().field("type", "invoice"),
    post().attach("file", pdf, "a.pdf"),
    post().field("type", "other").attach("file", pdf, "a.pdf"),
    post().field("type", "invoice").attach("file", Buffer.from("text"), "a.pdf"),
    post()
      .field("type", "invoice")
      .attach("file", Buffer.concat([pdf, Buffer.alloc(10 * 1024 ** 2)]), "a.pdf"),
    post().field("type", "invoice").attach("file", pdf, "a.pdf").attach("file", pdf, "b.pdf"),
  ];
  for (const upload of invalid) {
    const { body } = await upload.expect(400);
    assert.ok(body.error.code && body.error.message);
  }
  await api.get("/documents").expect(200, { items: [] });
});

test("a committed upload is queued in list and detail", async () => {
  const database = await db.$client.query("select current_database() as name");
  assert.match(database.rows[0].name, /^lomi_test_\d+$/);
  const upload = () => post().field("type", "lease").attach("file", pdf, "sample.txt").expect(202);
  const first = await upload();
  const { body, headers } = await upload();
  assert.notEqual(body.documentId, first.body.documentId);
  assert.equal(headers.location, `/documents/${body.documentId}`);
  assert.ok(body.runId && body.versionId);
  assert.deepEqual(
    [body.version, body.currentVersion, body.status, body.deduplicated],
    [1, 1, "queued", false],
  );
  const { items } = (await api.get("/documents").expect(200)).body;
  assert.equal(items[0].documentId, body.documentId);
  const detail = (await api.get(headers.location).expect(200)).body;
  assert.equal(detail.versionId, body.versionId);
  assert.deepEqual(await readVersionPdf(body.versionId), pdf);
  assert.deepEqual(detail.values, []);
  for (const view of [items[0], detail]) {
    assert.deepEqual([view.title, view.status, view.currentVersion], ["sample.txt", "queued", 1]);
    assert.deepEqual(view.progress, {
      version: 1,
      pending: 0,
      approved: 0,
      corrected: 0,
      carriedOver: 0,
      changedPending: 0,
      unchangedUnreviewed: 0,
    });
  }
});
