import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { db, listDocuments } from "@lomi/db";
import request from "supertest";

export async function workspace(t: TestContext) {
  const database = await db.$client.query("select current_database() as name");
  assert.match(database.rows[0].name, /^lomi_test_\d+$/);
  assert.deepEqual(await listDocuments(), []);

  const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
  const redis = docker("run", "--pull=never", "-d", "-p", "127.0.0.1::6379", "redis:7-alpine");
  t.after(async () => {
    docker("rm", "-fv", redis);
    await db.$client.query("truncate documents cascade");
  });
  process.env.REDIS_URL = "redis://" + docker("port", redis, "6379/tcp");
  const { createApp } = await import("../../apps/api/src/app.js");
  const api = request(createApp(listDocuments));
  const upload = (type: string, file: string) =>
    api
      .post("/documents")
      .field("type", type)
      .attach("file", "../../fixtures/documents/" + file)
      .timeout(3000)
      .expect(202);
  const revision = (id: string, file: string) =>
    api
      .post(`/documents/${id}/versions`)
      .attach("file", "../../fixtures/documents/" + file)
      .timeout(3000);
  const detail = async (id: string, version?: number) =>
    (
      await api
        .get("/documents/" + id)
        .query(version === undefined ? {} : { version })
        .timeout(3000)
        .expect(200)
    ).body;
  return { docker, redis, api, upload, revision, detail };
}

export async function until(condition: () => Promise<boolean>) {
  const deadline = Date.now() + 22_000;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, "Timed out waiting for the worker");
    await delay(50);
  }
}
