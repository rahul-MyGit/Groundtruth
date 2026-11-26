import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "./documents.js";
import { extractionRuns as runs } from "./schema.js";

export function pendingAttempts() {
  return db.select({ runId: runs.id, attempt: sql<number>`${runs.attempt} + 1` })
    .from(runs).where(eq(runs.status, "pending"));
}

export async function claimRun(runId: string, attempt: number): Promise<{ versionId: string } | undefined> {
  const [claim] = await db.update(runs).set({
    status: "processing",
    attempt: sql`${runs.attempt} + 1`,
    leaseUntil: sql`clock_timestamp() + interval '30 seconds'`,
  }).where(and(
    eq(runs.id, runId), eq(runs.status, "pending"),
    eq(runs.attempt, attempt - 1), lt(runs.attempt, 3),
  )).returning({ versionId: runs.versionId });
  return claim;
}

export function failRun(runId: string, attempt: number, message: string) {
  return db.transaction(async tx => {
    await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for("update");
    await tx.update(runs).set({
      status: "failed", errorCode: "provider_error", errorMessage: message,
      leaseUntil: null, finishedAt: sql`clock_timestamp()`,
    }).where(and(
      eq(runs.id, runId), eq(runs.attempt, attempt), eq(runs.status, "processing"),
      gt(runs.leaseUntil, sql`clock_timestamp()`),
    ));
  });
}
