import { claimRun, failRun } from "@lomi/db";
import { z } from "zod";

const delivery = z.object({ runId: z.uuid(), attempt: z.int().min(1).max(3) });
export type Provider = (versionId: string) => Promise<never>;

export async function processRun(data: unknown, provider: Provider) {
  const { runId, attempt } = delivery.parse(data);
  const claim = await claimRun(runId, attempt);
  if (!claim) return;
  try {
    await provider(claim.versionId);
  } catch (error) {
    const message = error instanceof Error && error.message.trim() ? error.message : "Extraction provider failed.";
    await failRun(runId, attempt, "provider_error", message);
  }
}
