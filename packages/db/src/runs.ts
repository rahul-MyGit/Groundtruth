import { and, eq, gt, lt, lte, or, sql } from "drizzle-orm";
import { db } from "./client.js";
import { readCurrentVersion } from "./current-version.js";
import type { Audit } from "./publish.js";
import { maxClaims } from "./run-status.js";
import { documents, extractionRuns as runs, llmCalls } from "./schema.js";

// Postgres is the source of truth for who may work on a run. A worker claims a run with a timed
// lease tied to its attempt number, and every later write checks that claim is still live.

const claimExpired = and(
  eq(runs.status, "processing"),
  lte(runs.leaseUntil, sql`clock_timestamp()`),
);

// Versions of one document are extracted in order: a run waits while an older version's run is
// still pending or processing.
const noEarlierVersionInProgress = sql`not exists (
  select 1
  from extraction_runs earlier
  inner join document_versions older on older.id = earlier.version_id
  inner join document_versions mine on mine.id = ${runs.versionId}
  where older.document_id = mine.document_id
    and older.number < mine.number
    and earlier.status in ('pending', 'processing')
)`;

// The reconciler's view: runs a worker should be sent now. Expired claims are released first,
// or failed when they have used every claim.
export async function pendingAttempts() {
  const eligible = await db
    .select({ id: runs.id, attempt: runs.attempt, status: runs.status })
    .from(runs)
    .where(or(eq(runs.status, "pending"), claimExpired));

  const jobs = [];
  for (const run of eligible) {
    const isReady = run.status === "pending" || (await releaseExpiredClaim(run));
    if (isReady) jobs.push({ runId: run.id, attempt: run.attempt + 1 });
  }
  return jobs;
}

export async function claimRun(runId: string, attempt: number) {
  const [claim] = await db
    .update(runs)
    .set({ status: "processing", attempt: sql`${runs.attempt} + 1`, leaseUntil: nextLease() })
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.status, "pending"),
        eq(runs.attempt, attempt - 1),
        lt(runs.attempt, maxClaims),
        noEarlierVersionInProgress,
      ),
    )
    .returning({ versionId: runs.versionId });
  return claim;
}

export function liveClaim(runId: string, attempt: number) {
  return and(
    eq(runs.id, runId),
    eq(runs.attempt, attempt),
    eq(runs.status, "processing"),
    gt(runs.leaseUntil, sql`clock_timestamp()`),
  );
}

export async function renewLease(runId: string, attempt: number) {
  const renewed = await db
    .update(runs)
    .set({ leaseUntil: nextLease() })
    .where(liveClaim(runId, attempt))
    .returning({ id: runs.id });
  return renewed.length === 1;
}

export function failRun(
  runId: string,
  attempt: number,
  code: string,
  message: string,
  audit?: Audit,
) {
  return db.transaction(async tx => {
    await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).for("update");
    const failed = await tx
      .update(runs)
      .set({
        status: "failed",
        errorCode: code,
        errorMessage: message,
        leaseUntil: null,
        finishedAt: sql`clock_timestamp()`,
      })
      .where(liveClaim(runId, attempt))
      .returning({ id: runs.id });
    if (failed.length && audit) await tx.insert(llmCalls).values(audit);
    return failed.length === 1;
  });
}

// Queues a new run for the current version, but only when its latest run failed.
export function retryRun(documentId: string, version: number) {
  return db.transaction(async tx => {
    const [document] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.id, documentId))
      .for("update");
    if (!document) return { kind: "not_found" } as const;

    const current = await readCurrentVersion(tx, documentId);
    if (!current || current.version !== version || current.runState === "succeeded") {
      return { kind: "conflict" } as const;
    }

    const receipt = {
      documentId,
      version,
      currentVersion: version,
      versionId: current.versionId,
      runId: current.runId,
      status: current.status,
      deduplicated: true,
    };
    if (current.runState !== "failed") return { kind: "existing", receipt } as const;

    const [run] = await tx
      .insert(runs)
      .values({ versionId: current.versionId, status: "pending", runNo: current.runNo + 1 })
      .returning({ id: runs.id });
    return {
      kind: "created",
      receipt: { ...receipt, runId: run.id, status: "queued", deduplicated: false },
    } as const;
  });
}

// Returns true when the run went back to pending and can be dispatched again.
async function releaseExpiredClaim(run: { id: string; attempt: number }) {
  const hasClaimsLeft = run.attempt < maxClaims;
  const released = await db
    .update(runs)
    .set(
      hasClaimsLeft
        ? { status: "pending", leaseUntil: null }
        : {
            status: "failed",
            errorCode: "worker_interrupted",
            errorMessage: "Worker lost its third claim.",
            leaseUntil: null,
            finishedAt: sql`clock_timestamp()`,
          },
    )
    .where(and(eq(runs.id, run.id), eq(runs.attempt, run.attempt), claimExpired))
    .returning({ id: runs.id });
  return hasClaimsLeft && released.length === 1;
}

function nextLease() {
  const seconds = Number(process.env.LEASE_SECONDS ?? 30);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("LEASE_SECONDS must be a positive number");
  }
  return sql`clock_timestamp() + ${seconds} * interval '1 second'`;
}
