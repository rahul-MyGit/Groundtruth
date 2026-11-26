import { DocumentTooLarge, parsePdf, parserBuild } from "./parse.js";
import { buildRequest, decode, type Provider } from "./extract.js";
import { catalogue } from "@lomi/contracts";
import { validateEvidence } from "@lomi/core";
import {
  claimRun,
  extractionInput,
  failRun,
  maxClaims,
  publish,
  renewLease,
  type Audit,
} from "@lomi/db";
import { z } from "zod";

const delivery = z.object({ runId: z.uuid(), attempt: z.int().min(1).max(maxClaims) });
const providerEnvelope = z.object({ stop_reason: z.string() });
const providerUsage = z.looseObject({ usage: z.unknown().optional() });
const providerTimeoutMs = 60_000;

class ExtractionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export async function processRun(
  data: unknown,
  provider: Provider | undefined,
  heartbeatMs: number,
) {
  const { runId, attempt } = delivery.parse(data);
  const claim = await claimRun(runId, attempt);
  if (!claim) return;

  const lease = keepLeaseAlive(runId, attempt, heartbeatMs);
  let audit: Audit | undefined;
  try {
    const input = await loadInput(claim.versionId);
    const text = await readText(input.bytes);
    if (!provider) {
      throw new ExtractionError(
        "llm_not_configured",
        "Set ANTHROPIC_API_KEY for the worker, then retry.",
      );
    }
    const fields = catalogue[input.type];
    const request = buildRequest(fields, text);
    audit = startAudit(runId, attempt, request);
    const body = await callProvider(provider, claim.versionId, request, lease.signal, audit);
    const candidates = decode(body);
    const values = fields.map(({ field, type }) => ({
      fieldKey: field,
      fieldType: type,
      ...validateEvidence(text, type, candidates[field]),
    }));
    audit.outcome = "success";
    await savePublication(input.documentId, claim.versionId, text, values, audit);
  } catch (error) {
    await recordFailure(runId, attempt, error, audit);
  } finally {
    await lease.stop();
  }
}

function keepLeaseAlive(runId: string, attempt: number, heartbeatMs: number) {
  const controller = new AbortController();
  let renewal: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (renewal || controller.signal.aborted) return;
    renewal = renewLease(runId, attempt)
      .then(isStillOwned => {
        if (!isStillOwned) controller.abort();
      })
      .catch(() => console.error("Lease renewal failed."))
      .finally(() => {
        renewal = undefined;
      });
  }, heartbeatMs);

  return {
    signal: controller.signal,
    async stop() {
      clearInterval(timer);
      await renewal;
    },
  };
}

async function loadInput(versionId: string) {
  const input = await extractionInput(versionId).catch(() => undefined);
  if (!input)
    throw new ExtractionError("extraction_input_error", "Extraction could not load the PDF.");
  return input;
}

async function readText(bytes: Buffer) {
  let text: string;
  try {
    text = await parsePdf(bytes);
  } catch (error) {
    if (error instanceof DocumentTooLarge)
      throw new ExtractionError("document_too_large", error.message);
    throw new ExtractionError(
      "parse_error",
      "The PDF could not be parsed. Check that it is readable and unlocked.",
      { cause: error },
    );
  }
  if (!text.trim()) throw new ExtractionError("no_text_layer", "PDF has no text layer.");
  return text;
}

function startAudit(
  runId: string,
  attempt: number,
  request: ReturnType<typeof buildRequest>,
): Audit {
  const audit = {
    runId,
    attempt,
    provider: "anthropic",
    model: request.model,
    promptVersion: "1",
    requestBody: redact(JSON.stringify(request)),
    startedAt: new Date(),
    outcome: "error",
  };
  const { model, promptVersion, requestBody } = audit;
  console.log(JSON.stringify({ runId, attempt, model, promptVersion, requestBody }));
  return audit;
}

// Records the reply on `audit` before checking it, so failed calls stay debuggable.
async function callProvider(
  provider: Provider,
  versionId: string,
  request: ReturnType<typeof buildRequest>,
  leaseSignal: AbortSignal,
  audit: Audit,
) {
  const signal = AbortSignal.any([leaseSignal, AbortSignal.timeout(providerTimeoutMs)]);
  const reply = await provider(versionId, signal, request);
  audit.responseBody = redact(JSON.stringify(reply.body));
  audit.httpStatus = reply.status;
  audit.providerRequestId = reply.requestId ? redact(reply.requestId) : reply.requestId;
  audit.finishedAt = new Date();
  const body: unknown = JSON.parse(audit.responseBody);
  audit.usage = providerUsage.safeParse(body).data?.usage;
  console.log(
    JSON.stringify({
      runId: audit.runId,
      attempt: audit.attempt,
      responseBody: audit.responseBody,
      httpStatus: reply.status,
      requestId: audit.providerRequestId,
      usage: audit.usage,
    }),
  );
  checkReply(reply.status, body);
  return body;
}

function checkReply(status: number | undefined, body: unknown) {
  if (status === 401) {
    throw new ExtractionError(
      "llm_auth_error",
      "Provider rejected the worker key (401). Replace it and retry.",
    );
  }
  if (status !== 200) {
    throw new ExtractionError(
      "provider_error",
      `Provider request failed (status ${status ?? "unknown"}).`,
    );
  }
  const { stop_reason: stopReason } = providerEnvelope.parse(body);
  if (stopReason === "max_tokens") {
    throw new ExtractionError("max_tokens", "Provider reached its output token limit.");
  }
  if (stopReason === "refusal") {
    throw new ExtractionError("refusal", "Provider refused to extract this document.");
  }
  if (stopReason !== "end_turn") {
    throw new ExtractionError("provider_error", "Provider did not finish extraction.");
  }
}

async function savePublication(
  documentId: string,
  versionId: string,
  text: string,
  values: Parameters<typeof publish>[3],
  audit: Audit,
) {
  try {
    await publish(documentId, versionId, text, values, audit, parserBuild);
  } catch (error) {
    throw new ExtractionError("publish_error", "Publication failed.", { cause: error });
  }
}

async function recordFailure(runId: string, attempt: number, error: unknown, audit?: Audit) {
  const { code, message } = describeFailure(error);
  if (audit) {
    audit.outcome = "error";
    audit.finishedAt ??= new Date();
  }
  console.error(JSON.stringify({ runId, attempt, error: message, cause: causeMessage(error) }));
  await failRun(runId, attempt, code, message, audit);
}

function describeFailure(error: unknown) {
  if (error instanceof ExtractionError) return { code: error.code, message: redact(error.message) };
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return { code: "provider_error", message: "Provider returned malformed extraction output." };
  }
  return { code: "provider_error", message: causeMessage(error) };
}

function causeMessage(error: unknown) {
  const root = error instanceof ExtractionError && error.cause !== undefined ? error.cause : error;
  return redact(root instanceof Error && root.message.trim() ? root.message : "Extraction failed.");
}

function redact(text: string) {
  for (const credential of [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN]) {
    const secret = credential?.trim();
    if (secret) text = text.replaceAll(secret, "[redacted]");
  }
  return text;
}
