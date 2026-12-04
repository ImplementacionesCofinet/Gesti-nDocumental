DROP INDEX "idx_payment_batch_items_invoice_id";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_payment_batch_items_invoice_id" ON "payment_batch_items" USING btree ("invoice_id");