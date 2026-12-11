BEGIN;
LOCK TABLE invoice_records IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM migration_0010_return_category_backup AS backup
    JOIN invoice_records AS invoice ON invoice.id = backup.invoice_id
    WHERE
      (backup.workflow_state->>'returnReasonCategory' = 'Mala asignación'
        AND invoice.workflow_state->>'returnReasonCategory' IS DISTINCT FROM 'Área no corresponde')
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(backup.workflow_state->'returnEvents') = 'array'
            THEN backup.workflow_state->'returnEvents' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS original(value, ordinality)
        WHERE original.value->>'category' = 'Mala asignación'
          AND invoice.workflow_state->'returnEvents'->((original.ordinality - 1)::int)
              IS DISTINCT FROM jsonb_set(original.value, '{category}', to_jsonb('Área no corresponde'::text))
      )
  ) THEN
    RAISE EXCEPTION 'No se puede revertir la migración: cambió una categoría o evento migrado. Revísalo antes de continuar.';
  END IF;
END $$;
--> statement-breakpoint
UPDATE invoice_records AS invoice
SET workflow_state =
  CASE WHEN backup.workflow_state->>'returnReasonCategory' = 'Mala asignación'
    THEN jsonb_set(invoice.workflow_state, '{returnReasonCategory}', to_jsonb('Mala asignación'::text))
    ELSE invoice.workflow_state END
  ||
  CASE WHEN jsonb_typeof(invoice.workflow_state->'returnEvents') = 'array'
    THEN jsonb_build_object('returnEvents', (
      SELECT COALESCE(jsonb_agg(
        CASE WHEN backup.workflow_state->'returnEvents'->((event.ordinality - 1)::int)->>'category' = 'Mala asignación'
          THEN jsonb_set(event.value, '{category}', to_jsonb('Mala asignación'::text))
          ELSE event.value END
        ORDER BY event.ordinality
      ), '[]'::jsonb)
      FROM jsonb_array_elements(invoice.workflow_state->'returnEvents') WITH ORDINALITY AS event(value, ordinality)
    ))
    ELSE '{}'::jsonb END
FROM migration_0010_return_category_backup AS backup
WHERE backup.invoice_id = invoice.id;
--> statement-breakpoint
DROP TABLE migration_0010_return_category_backup;
COMMIT;
