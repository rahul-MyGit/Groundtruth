import { DocumentTooLarge, parsePdf, parserBuild } from "./parse.js";
import { buildRequest, decode, type Provider } from "./extract.js";
import { catalogue } from "@lomi/contracts";
import { ground } from "@lomi/core";
import { claimRun, failRun, renewLease, extractionInput, publish, type Audit } from "@lomi/db";
import { z } from "zod";

const delivery = z.object({ runId: z.uuid(), attempt: z.int().min(1).max(3) });
const providerEnvelope = z.object({ stop_reason: z.string() });

function redact(text: string) {
  for (const credential of [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN]) {
    const secret = credential?.trim();
    if (secret) text = text.replaceAll(secret, "[redacted]");
  }
  return text;
}

export async function processRun(data: unknown, provider: Provider | undefined, heartbeatMs: number) {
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
  let code = "extraction_input_error";
  let audit: Audit | undefined;
  try {
    const input = await extractionInput(claim.versionId);
    code = "parse_error";
    const text = await parsePdf(input.bytes);
    if (!text.trim()) {
      code = "no_text_layer";
      throw new Error("PDF has no text layer.");
    }
    if (!provider) {
      code = "llm_not_configured";
      throw new Error("Set ANTHROPIC_API_KEY for the worker, then retry.");
    }
    code = "provider_error";
    const fields = catalogue[input.type];
    const request = buildRequest(fields, text);
    audit = { runId, attempt, provider: "anthropic", model: request.model, promptVersion: "1",
      requestBody: redact(JSON.stringify(request)), startedAt: new Date(), outcome: "error" };
    console.log(JSON.stringify({ runId, attempt, model: audit.model, promptVersion: audit.promptVersion, requestBody: audit.requestBody }));
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
    const reply = await provider(claim.versionId, signal, request);
    audit.responseBody = redact(JSON.stringify(reply.body));
    audit.httpStatus = reply.status;
    audit.providerRequestId = reply.requestId ? redact(reply.requestId) : reply.requestId;
    audit.finishedAt = new Date();
    const body = JSON.parse(audit.responseBody);
    audit.usage = z.looseObject({ usage: z.unknown().optional() }).safeParse(body).data?.usage;
    console.log(JSON.stringify({ runId, attempt, responseBody: audit.responseBody, httpStatus: reply.status, requestId: audit.providerRequestId, usage: audit.usage }));
    if (reply.status === 401) {
      code = "llm_auth_error";
      throw new Error("Provider rejected the worker key (401). Replace it and retry.");
    }
    if (reply.status !== 200) throw new Error(`Provider request failed (status ${reply.status ?? "unknown"}).`);
    const { stop_reason: stopReason } = providerEnvelope.parse(body);
    if (stopReason === "max_tokens") {
      code = stopReason;
      throw new Error("Provider reached its output token limit.");
    }
    if (stopReason === "refusal") {
      code = stopReason;
      throw new Error("Provider refused to extract this document.");
    }
    if (stopReason !== "end_turn") throw new Error("Provider did not finish extraction.");
    const candidates = decode(body);
    const values = fields.map(({ field, type }) => ({ fieldKey: field, fieldType: type,
      ...ground(text, type, candidates[field]) }));
    audit.outcome = "success";
    try {
      await publish(input.documentId, claim.versionId, text, values, audit, parserBuild);
    } catch (error) {
      audit.outcome = "error";
      code = "publish_error";
      throw error;
    }
  } catch (error) {
    const cause = redact(error instanceof Error && error.message.trim() ? error.message : "Extraction failed.");
    if (audit && !audit.finishedAt) audit.finishedAt = new Date();
    if (error instanceof DocumentTooLarge) code = "document_too_large";
    const message = code === "publish_error" ? "Publication failed." :
      code === "parse_error" ? "The PDF could not be parsed. Check that it is readable and unlocked." :
      code === "extraction_input_error" ? "Extraction could not load the PDF." :
      error instanceof z.ZodError || error instanceof SyntaxError ? "Provider returned malformed extraction output." : cause;
    console.error(JSON.stringify({ runId, attempt, error: message, cause }));
    await failRun(runId, attempt, code, message, audit);
  } finally {
    clearInterval(timer);
    await heartbeat;
  }
}
