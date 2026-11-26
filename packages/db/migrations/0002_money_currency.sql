ALTER TABLE "extracted_values" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "currency" text;--> statement-breakpoint
-- Existing money values are USD unless they still carry a currency code after the cents ("523029 JPY").
UPDATE "extracted_values" SET "currency" = coalesce(nullif(split_part("value", ' ', 2), ''), 'USD'), "value" = split_part("value", ' ', 1)
  WHERE "field_type" = 'money' AND "value" IS NOT NULL;--> statement-breakpoint
UPDATE "reviews" SET "currency" = coalesce(nullif(split_part("reviews"."corrected_value", ' ', 2), ''), 'USD'), "corrected_value" = split_part("reviews"."corrected_value", ' ', 1)
  FROM "extracted_values" WHERE "extracted_values"."id" = "reviews"."value_id"
  AND "extracted_values"."field_type" = 'money' AND "reviews"."corrected_value" IS NOT NULL;
