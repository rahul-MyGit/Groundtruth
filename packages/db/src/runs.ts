import { and, eq, gt, lt, lte, or, sql } from "drizzle-orm";
import { db } from "./documents.js";
import type { Audit } from "./publish.js";
import { extractionRuns as runs, llmCalls } from "./schema.js";

export async function pendingAttempts() {
  const expired = and(eq(runs.status, "processing"), lte(runs.leaseUntil, sql`clock_timestamp()`));
  const eligible = await db.select({ id: runs.id, attempt: runs.attempt, status: runs.status })
    .from(runs).where(or(eq(runs.status, "pending"), expired));
  const jobs = [];
  for (const row of eligible) {
    if (row.status === "processing") {
      const exhausted = row.attempt >= 3;
      const changed = await db.update(runs).set(exhausted ? {
        status: "failed", errorCode: "worker_interrupted", errorMessage: "Worker lost its third claim.",
        leaseUntil: null, finishedAt: sql`clock_timestamp()`,
      } : { status: "pending", leaseUntil: null })
        .where(and(eq(runs.id, row.id), eq(runs.attempt, row.attempt), expired)).returning({ id: runs.id });
      if (exhausted || !changed.length) continue;
    }
    jobs.push({ runId: row.id, attempt: row.attempt + 1 });
  }
  return jobs;
}

function nextLease() {
  const seconds = Number(process.env.LEASE_SECONDS ?? 30);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("LEASE_SECONDS must be a positive number");
  return sql`clock_timestamp() + ${seconds} * interval '1 second'`;
}

export async function claimRun(runId: string, attempt: number): Promise<{ versionId: string } | undefined> {
  const [claim] = await db.update(runs).set({
    status: "processing",
    attempt: sql`${runs.attempt} + 1`,
    leaseUntil: nextLease(),
  }).where(and(
    eq(runs.id, runId), eq(runs.status, "pending"),
    eq(runs.attempt, attempt - 1), lt(runs.attempt, 3),
    sql`not exists (
      select 1
      from extraction_runs earlier
      inner join document_versions older on older.id = earlier.version_id
      inner join document_versions mine on mine.id = ${runs.versionId}
      where older.document_id = mine.document_id
        and older.number < mine.number
        and earlier.status in ('pending', 'processing')
    )`,
  )).returning({ versionId: runs.versionId });
  return claim;
}

export function liveClaim(runId: string, attempt: number) {
  return and(eq(runs.id, runId), eq(runs.attempt, attempt), eq(runs.status, "processing"),
    gt(runs.leaseUntil, sql`clock_timestamp()`));
}

export async function renewLease(runId: string, attempt: number) {
  const changed = await db.update(runs).set({ leaseUntil: nextLease() })
    .where(liveClaim(runId, attempt)).returning({ id: runs.id });
  return changed.length === 1;
}

export function failRun(runId: string, attempt: number, code: string, message: string, audit?: Audit) {
  return db.transaction(async tx => {
    await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for("update");
    const changed = await tx.update(runs).set({
      status: "failed", errorCode: code, errorMessage: message,
      leaseUntil: null, finishedAt: sql`clock_timestamp()`,
    }).where(liveClaim(runId, attempt)).returning({ id: runs.id });
    if (changed.length && audit) await tx.insert(llmCalls).values(audit);
    return changed.length === 1;
  });
}
