import { sql } from "drizzle-orm";
import type { DocumentStatus } from "@lomi/contracts";
import { extractionRuns as runs } from "./schema.js";

// A run may be claimed by a worker at most this many times before it fails as interrupted.
export const maxClaims = 3;

// Maps a run's stored state to the status users see. A processing run whose lease has expired
// reads as queued, because the reconciler will hand it to another worker.
export const publicStatus = sql<DocumentStatus>`case
  when ${runs.status} = 'processing' and ${runs.leaseUntil} > now() then 'extracting'
  when ${runs.status} = 'succeeded' then 'extracted'
  when ${runs.status} = 'failed' then 'failed'
  else 'queued'
end`;
