CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" text NOT NULL,
	"number" integer NOT NULL,
	"filename" text NOT NULL,
	"pdf_bytes" "bytea" NOT NULL,
	"sha256" "bytea" NOT NULL,
	"baseline_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_versions_document_id_number_unique" UNIQUE("document_id","number"),
	CONSTRAINT "version_number_positive" CHECK ("document_versions"."number" > 0),
	CONSTRAINT "version_sha256_length" CHECK (octet_length("document_versions"."sha256") = 32)
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_type" CHECK ("documents"."type" in ('invoice', 'lease', 'market_report')),
	CONSTRAINT "documents_title_nonblank" CHECK ("documents"."title" ~ '[^[:space:]]')
);
--> statement-breakpoint
CREATE TABLE "extracted_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"field_key" text NOT NULL,
	"field_type" text NOT NULL,
	"value" text,
	"gap_code" text,
	"gap_reason" text,
	"previous_value_id" uuid,
	"change_status" text NOT NULL,
	"change_reason" text NOT NULL,
	"quote" text,
	CONSTRAINT "extracted_values_version_id_field_key_unique" UNIQUE("version_id","field_key"),
	CONSTRAINT "value_change_status" CHECK ("extracted_values"."change_status" in ('new', 'unchanged', 'changed')),
	CONSTRAINT "value_or_gap" CHECK ((
    "extracted_values"."value" is not null and coalesce("extracted_values"."quote", '') ~ '[^[:space:]]'
    and "extracted_values"."gap_code" is null and "extracted_values"."gap_reason" is null
  ) or (
    "extracted_values"."value" is null and "extracted_values"."quote" is null
    and coalesce("extracted_values"."gap_code", '') ~ '[^[:space:]]' and coalesce("extracted_values"."gap_reason", '') ~ '[^[:space:]]'
  ))
);
--> statement-breakpoint
CREATE TABLE "extraction_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" uuid NOT NULL,
	"run_no" integer NOT NULL,
	"status" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "extraction_runs_version_id_run_no_unique" UNIQUE("version_id","run_no"),
	CONSTRAINT "run_number_positive" CHECK ("extraction_runs"."run_no" > 0),
	CONSTRAINT "run_status" CHECK ("extraction_runs"."status" in ('pending', 'processing', 'succeeded', 'failed', 'superseded')),
	CONSTRAINT "run_attempt_budget" CHECK ("extraction_runs"."attempt" between 0 and 3 and ("extraction_runs"."status" <> 'pending' or "extraction_runs"."attempt" < 3)),
	CONSTRAINT "run_lease" CHECK (("extraction_runs"."status" = 'processing') = ("extraction_runs"."lease_until" is not null)),
	CONSTRAINT "run_finished" CHECK (("extraction_runs"."status" in ('succeeded', 'failed', 'superseded')) = ("extraction_runs"."finished_at" is not null)),
	CONSTRAINT "run_failure_reason" CHECK ("extraction_runs"."status" <> 'failed' or
    (coalesce("extraction_runs"."error_code", '') ~ '[^[:space:]]' and coalesce("extraction_runs"."error_message", '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"request_body" text NOT NULL,
	"response_body" text,
	"http_status" integer,
	"provider_request_id" text,
	"outcome" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"usage" jsonb,
	CONSTRAINT "llm_calls_run_id_attempt_unique" UNIQUE("run_id","attempt"),
	CONSTRAINT "llm_attempt_positive" CHECK ("llm_calls"."attempt" > 0)
);
--> statement-breakpoint
CREATE TABLE "parsed_text" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"raw_text" text NOT NULL,
	"parser_build" text NOT NULL,
	"normalizer_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"value_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"action" text NOT NULL,
	"corrected_value" text,
	"note" text,
	"source_review_id" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviews_value_id_revision_unique" UNIQUE("value_id","revision"),
	CONSTRAINT "review_revision_positive" CHECK ("reviews"."revision" > 0),
	CONSTRAINT "review_action_value" CHECK (("reviews"."action" = 'approve' and "reviews"."corrected_value" is null)
    or ("reviews"."action" = 'correct' and coalesce("reviews"."corrected_value", '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_baseline_version_id_document_versions_id_fk" FOREIGN KEY ("baseline_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_version_id_document_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_run_id_extraction_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."extraction_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_previous_value_id_extracted_values_id_fk" FOREIGN KEY ("previous_value_id") REFERENCES "public"."extracted_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_version_id_document_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_run_id_extraction_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."extraction_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parsed_text" ADD CONSTRAINT "parsed_text_version_id_document_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_value_id_extracted_values_id_fk" FOREIGN KEY ("value_id") REFERENCES "public"."extracted_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_source_review_id_reviews_id_fk" FOREIGN KEY ("source_review_id") REFERENCES "public"."reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_list_idx" ON "documents" USING btree ("created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_active_idx" ON "extraction_runs" USING btree ("version_id") WHERE "extraction_runs"."status" in ('pending', 'processing');--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_success_idx" ON "extraction_runs" USING btree ("version_id") WHERE "extraction_runs"."status" = 'succeeded';--> statement-breakpoint
CREATE INDEX "runs_pending_idx" ON "extraction_runs" USING btree ("id") WHERE "extraction_runs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "runs_processing_idx" ON "extraction_runs" USING btree ("lease_until","id") WHERE "extraction_runs"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "reviews_source_idx" ON "reviews" USING btree ("source_review_id");