import assert from "node:assert/strict";
import { test } from "node:test";
import request from "supertest";
import { createApp } from "./app.js";

test("GET /documents reads the list and returns an empty items array", async () => {
  const listDocuments = test.mock.fn(async () => []);
  await request(createApp(listDocuments)).get("/documents").expect(200, { items: [] });
  assert.equal(listDocuments.mock.callCount(), 1);
});

test("GET /documents returns a server error when the database read fails", async () => {
  const app = createApp(async () => {
    throw new Error("read failed");
  });
  await request(app).get("/documents").expect(500, {
    error: { code: "internal_error", message: "Could not load documents." },
  });
});
