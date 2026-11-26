import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { documentTypes, fieldTypes } from "@lomi/contracts";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const documents = pgTable(
  "documents",
  {
    id: text().primaryKey(),
    type: text({ enum: documentTypes }).notNull(),
    title: text().notNull(),
    createdAt: createdAt(),
  },
  t => [
    check("documents_type", sql`${t.type} in ('invoice', 'lease', 'market_report')`),
    check("documents_title_nonblank", sql`${t.title} ~ '[^[:space:]]'`),
    index("documents_list_idx").on(t.createdAt.desc(), t.id),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id),
    number: integer().notNull(),
    filename: text().notNull(),
    pdfBytes: bytea("pdf_bytes").notNull(),
    sha256: bytea().notNull(),
    baselineVersionId: uuid("baseline_version_id").references(
      (): AnyPgColumn => documentVersions.id,
    ),
    createdAt: createdAt(),
  },
  t => [
    unique().on(t.documentId, t.number),
    check("version_number_positive", sql`${t.number} > 0`),
    check("version_sha256_length", sql`octet_length(${t.sha256}) = 32`),
  ],
);

export const parsedText = pgTable("parsed_text", {
  versionId: uuid("version_id")
    .primaryKey()
    .references(() => documentVersions.id),
  rawText: text("raw_text").notNull(),
  parserBuild: text("parser_build").notNull(),
  normalizerVersion: text("normalizer_version").notNull(),
  createdAt: createdAt(),
});

export const extractionRuns = pgTable(
  "extraction_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => documentVersions.id),
    runNo: integer("run_no").notNull(),
    status: text().notNull(),
    attempt: integer().notNull().default(0),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  t => [
    unique().on(t.versionId, t.runNo),
    check("run_number_positive", sql`${t.runNo} > 0`),
    check("run_status", sql`${t.status} in ('pending', 'processing', 'succeeded', 'failed')`),
    check(
      "run_attempt_budget",
      sql`${t.attempt} between 0 and 3 and (${t.status} <> 'pending' or ${t.attempt} < 3)`,
    ),
    check("run_lease", sql`(${t.status} = 'processing') = (${t.leaseUntil} is not null)`),
    check(
      "run_finished",
      sql`(${t.status} in ('succeeded', 'failed')) = (${t.finishedAt} is not null)`,
    ),
    check(
      "run_failure_reason",
      sql`${t.status} <> 'failed' or
    (coalesce(${t.errorCode}, '') ~ '[^[:space:]]' and coalesce(${t.errorMessage}, '') ~ '[^[:space:]]')`,
    ),
    uniqueIndex("runs_one_active_idx")
      .on(t.versionId)
      .where(sql`${t.status} in ('pending', 'processing')`),
    uniqueIndex("runs_one_success_idx")
      .on(t.versionId)
      .where(sql`${t.status} = 'succeeded'`),
    index("runs_pending_idx")
      .on(t.id)
      .where(sql`${t.status} = 'pending'`),
    index("runs_processing_idx")
      .on(t.leaseUntil, t.id)
      .where(sql`${t.status} = 'processing'`),
  ],
);

export const llmCalls = pgTable(
  "llm_calls",
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => extractionRuns.id),
    attempt: integer().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    promptVersion: text("prompt_version").notNull(),
    requestBody: text("request_body").notNull(),
    responseBody: text("response_body"),
    httpStatus: integer("http_status"),
    providerRequestId: text("provider_request_id"),
    outcome: text().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    usage: jsonb(),
  },
  t => [unique().on(t.runId, t.attempt), check("llm_attempt_positive", sql`${t.attempt} > 0`)],
);

export const extractedValues = pgTable(
  "extracted_values",
  {
    id: uuid().primaryKey().defaultRandom(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => documentVersions.id),
    runId: uuid("run_id")
      .notNull()
      .references(() => extractionRuns.id),
    fieldKey: text("field_key").notNull(),
    fieldType: text("field_type", { enum: fieldTypes }).notNull(),
    value: text(),
    currency: text(),
    gapCode: text("gap_code"),
    gapReason: text("gap_reason"),
    previousValueId: uuid("previous_value_id").references((): AnyPgColumn => extractedValues.id),
    changeStatus: text("change_status", { enum: ["new", "unchanged", "changed"] }).notNull(),
    changeReason: text("change_reason").notNull(),
    quote: text(),
  },
  t => [
    unique().on(t.versionId, t.fieldKey),
    check("value_change_status", sql`${t.changeStatus} in ('new', 'unchanged', 'changed')`),
    check(
      "value_or_gap",
      sql`(
    ${t.value} is not null and coalesce(${t.quote}, '') ~ '[^[:space:]]'
    and ${t.gapCode} is null and ${t.gapReason} is null
  ) or (
    ${t.value} is null and ${t.quote} is null
    and coalesce(${t.gapCode}, '') ~ '[^[:space:]]' and coalesce(${t.gapReason}, '') ~ '[^[:space:]]'
  )`,
    ),
  ],
);

export const reviews = pgTable(
  "reviews",
  {
    id: uuid().primaryKey().defaultRandom(),
    valueId: uuid("value_id")
      .notNull()
      .references(() => extractedValues.id),
    revision: integer().notNull(),
    action: text({ enum: ["approve", "correct"] }).notNull(),
    correctedValue: text("corrected_value"),
    currency: text(),
    note: text(),
    sourceReviewId: uuid("source_review_id").references((): AnyPgColumn => reviews.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  t => [
    unique().on(t.valueId, t.revision),
    index("reviews_source_idx").on(t.sourceReviewId),
    check("review_revision_positive", sql`${t.revision} > 0`),
    check(
      "review_action_value",
      sql`(${t.action} = 'approve' and ${t.correctedValue} is null)
    or (${t.action} = 'correct' and coalesce(${t.correctedValue}, '') ~ '[^[:space:]]')`,
    ),
  ],
);
