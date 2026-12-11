CREATE TABLE "migration_0010_return_category_backup" (
  "invoice_id" text PRIMARY KEY,
  "workflow_state" jsonb NOT NULL
);
--> statement-breakpoint
INSERT INTO "migration_0010_return_category_backup" ("invoice_id", "workflow_state")
SELECT id, workflow_state
FROM invoice_records
WHERE workflow_state->>'returnReasonCategory' = 'Mala asignación'
   OR EXISTS (
     SELECT 1
     FROM jsonb_array_elements(
       CASE WHEN jsonb_typeof(workflow_state->'returnEvents') = 'array'
         THEN workflow_state->'returnEvents' ELSE '[]'::jsonb END
     ) AS event
     WHERE event->>'category' = 'Mala asignación'
   );
--> statement-breakpoint
UPDATE invoice_records AS invoice
SET workflow_state =
  CASE WHEN invoice.workflow_state->>'returnReasonCategory' = 'Mala asignación'
    THEN jsonb_set(invoice.workflow_state, '{returnReasonCategory}', to_jsonb('Área no corresponde'::text))
    ELSE invoice.workflow_state END
  ||
  CASE WHEN jsonb_typeof(invoice.workflow_state->'returnEvents') = 'array'
    THEN jsonb_build_object('returnEvents', (
      SELECT COALESCE(jsonb_agg(
        CASE WHEN event.value->>'category' = 'Mala asignación'
          THEN jsonb_set(event.value, '{category}', to_jsonb('Área no corresponde'::text))
          ELSE event.value END
        ORDER BY event.ordinality
      ), '[]'::jsonb)
      FROM jsonb_array_elements(invoice.workflow_state->'returnEvents') WITH ORDINALITY AS event(value, ordinality)
    ))
    ELSE '{}'::jsonb END
WHERE EXISTS (
  SELECT 1 FROM "migration_0010_return_category_backup" AS backup WHERE backup.invoice_id = invoice.id
);
