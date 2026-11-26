ALTER TABLE "extraction_runs" DROP CONSTRAINT "run_status";
--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "run_status" CHECK ("extraction_runs"."status" in ('pending', 'processing', 'succeeded', 'failed'));
--> statement-breakpoint
ALTER TABLE "extraction_runs" DROP CONSTRAINT "run_finished";
--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD CONSTRAINT "run_finished" CHECK (("extraction_runs"."status" in ('succeeded', 'failed')) = ("extraction_runs"."finished_at" is not null));
