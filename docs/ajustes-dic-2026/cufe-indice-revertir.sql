-- Solo para revertir el despliegue, con escritores pausados y previa revisión.
-- Sin este índice no hay garantía ante solicitudes simultáneas.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records IN SHARE ROW EXCLUSIVE MODE;
DROP INDEX uq_invoice_records_cufe_active;
SELECT indexname FROM pg_indexes
WHERE schemaname = current_schema() AND indexname = 'uq_invoice_records_cufe_active';
COMMIT;
