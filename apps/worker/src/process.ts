import { claimRun, failRun, renewLease } from "@lomi/db";
import { z } from "zod";

const delivery = z.object({ runId: z.uuid(), attempt: z.int().min(1).max(3) });
export type Provider = (versionId: string, signal: AbortSignal) => Promise<never>;

export async function processRun(data: unknown, provider: Provider, heartbeatMs: number) {
  const { runId, attempt } = delivery.parse(data);
  const claim = await claimRun(runId, attempt);
  if (!claim) return;
  const controller = new AbortController();
  let heartbeat: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (heartbeat || controller.signal.aborted) return;
    heartbeat = renewLease(runId, attempt).then(owned => {
      if (!owned) controller.abort();
    }).catch(() => console.error("Lease renewal failed."))
      .finally(() => { heartbeat = undefined; });
  }, heartbeatMs);
  try {
    await provider(claim.versionId, controller.signal);
  } catch (error) {
    const message = error instanceof Error && error.message.trim() ? error.message : "Extraction provider failed.";
    await failRun(runId, attempt, "provider_error", message);
  } finally {
    clearInterval(timer);
    await heartbeat;
  }
}
