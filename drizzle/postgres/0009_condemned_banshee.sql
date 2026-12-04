ALTER TABLE "invoice_records" DROP CONSTRAINT IF EXISTS "invoice_records_payment_batch_id_payment_batches_id_fk";
--> statement-breakpoint
ALTER TABLE "payment_batch_items" DROP CONSTRAINT IF EXISTS "fk_payment_batch_items_invoice_batch";
--> statement-breakpoint
DROP INDEX IF EXISTS "uq_invoice_records_id_payment_batch";--> statement-breakpoint
DROP INDEX IF EXISTS "uq_payment_batch_items_invoice_id";--> statement-breakpoint
ALTER TABLE "payment_batch_items" ADD COLUMN IF NOT EXISTS "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "uq_payment_batch_items_active_invoice";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_payment_batch_items_active_invoice" ON "payment_batch_items" USING btree ("invoice_id") WHERE active;--> statement-breakpoint
ALTER TABLE "invoice_records" DROP COLUMN IF EXISTS "payment_batch_id";