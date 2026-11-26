import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import manifest from "../../../fixtures/documents.json" with { type: "json" };
import { uploadFields } from "@lomi/contracts";
import { db } from "./client.js";
import { seedDocument } from "./ingest.js";

const fixtures = new URL("../../../fixtures/", import.meta.url);
try {
  for (const doc of manifest) {
    const first = doc.versions.find(v => v.version === 1);
    if (!first) throw new Error(`Missing v1 for ${doc.id}`);
    const bytes = await readFile(new URL(first.file, fixtures));
    await seedDocument(
      { ...uploadFields.parse(doc), filename: basename(first.file), bytes },
      doc.id,
    );
  }
} finally {
  await db.$client.end();
}
