import { desc, eq } from "drizzle-orm";
import type { Transaction } from "./client.js";
import { publicStatus } from "./run-status.js";
import { documentVersions as versions, extractionRuns as runs } from "./schema.js";

// The document's newest version together with that version's newest run, or undefined when the
// document has no versions yet.
export async function readCurrentVersion(tx: Transaction, documentId: string) {
  const [current] = await tx
    .select({
      version: versions.number,
      versionId: versions.id,
      sha256: versions.sha256,
      runId: runs.id,
      runNo: runs.runNo,
      runState: runs.status,
      status: publicStatus,
    })
    .from(versions)
    .innerJoin(runs, eq(runs.versionId, versions.id))
    .where(eq(versions.documentId, documentId))
    .orderBy(desc(versions.number), desc(runs.runNo))
    .limit(1);
  return current;
}
