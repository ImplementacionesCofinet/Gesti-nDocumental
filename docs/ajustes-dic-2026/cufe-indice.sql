-- Ejecutar solo después del despliegue, ocultación y verificación; escritores pausados.
-- Todo debe ejecutarse en una sola sesión. Ante cualquier error, ejecutar ROLLBACK.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM invoice_records
    WHERE cufe IS NOT NULL AND btrim(cufe) <> ''
      AND NOT (workflow_state ? 'invoiceExclusion')
      AND NOT (workflow_state ? 'ownCompanyInvoiceExclusion')
    GROUP BY lower(btrim(cufe)) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'No se creó el índice: existen CUFE activos duplicados. Revisar cufe-verificar-activos.sql.';
  END IF;
END $$;
CREATE UNIQUE INDEX uq_invoice_records_cufe_active
  ON invoice_records (lower(btrim(cufe)))
  WHERE cufe IS NOT NULL AND btrim(cufe) <> ''
    AND NOT (workflow_state ? 'invoiceExclusion')
    AND NOT (workflow_state ? 'ownCompanyInvoiceExclusion');
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = current_schema() AND indexname = 'uq_invoice_records_cufe_active';
COMMIT;
