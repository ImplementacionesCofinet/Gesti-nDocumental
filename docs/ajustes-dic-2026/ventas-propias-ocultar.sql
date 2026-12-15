-- Pausar aplicación, sincronizaciones y demás escritores. Respaldar y revisar primero
-- ventas-propias-consulta.sql. Sustituir REEMPLAZAR_NIT por OWN_COMPANY_NIT.
-- Ejecutar TODO en una sola sesión del SQL Editor; guardar conflictos y resultados.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records, payment_batch_items IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE venta_propia_config ON COMMIT DROP AS
SELECT regexp_replace(regexp_replace('REEMPLAZAR_NIT', '[.[:space:]]', '', 'g'), '-[0-9]$', '') AS nit,
  gen_random_uuid()::text AS operacion;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM venta_propia_config WHERE nit ~ '^[0-9]+$') THEN
    RAISE EXCEPTION 'Sustituye REEMPLAZAR_NIT por un OWN_COMPANY_NIT válido.';
  END IF;
END $$;

-- Conflictos: no se modifican, incluso si ya estaban marcados como ocultos.
SELECT i.id, i.number, i.supplier, i.supplier_nit, i.received_at, i.stage, i.current_role,
  i.workflow_state->>'paymentBatchId' AS lote_workflow,
  EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active) AS lote_activo
FROM invoice_records i CROSS JOIN venta_propia_config c
WHERE regexp_replace(regexp_replace(i.supplier_nit, '[.[:space:]]', '', 'g'), '-[0-9]$', '') = c.nit
  AND (i.current_role = 'Tesorería' OR i.stage = 'Archivada'
    OR NULLIF(btrim(i.workflow_state->>'paymentBatchId'), '') IS NOT NULL
    OR EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active))
ORDER BY i.id;

WITH ocultadas AS (
  UPDATE invoice_records i SET
    workflow_state = i.workflow_state || jsonb_build_object('ownCompanyInvoiceExclusion',
      jsonb_build_object('operationId', c.operacion, 'supplierNit', c.nit, 'hiddenAt', clock_timestamp())),
    updated_at = clock_timestamp()::text
  FROM venta_propia_config c
  WHERE regexp_replace(regexp_replace(i.supplier_nit, '[.[:space:]]', '', 'g'), '-[0-9]$', '') = c.nit
    AND i.current_role <> 'Tesorería' AND i.stage <> 'Archivada'
    AND NULLIF(btrim(i.workflow_state->>'paymentBatchId'), '') IS NULL
    AND NOT EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active)
    AND NOT (i.workflow_state ? 'ownCompanyInvoiceExclusion')
  RETURNING i.id, i.stage, i.current_role, i.area, c.operacion, c.nit
)
INSERT INTO factura_eventos
  (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
   area, rol, motivo_comentario, origen, metadata)
SELECT id, 'actualizacion_factura', stage, "current_role", stage, "current_role",
  NULLIF(area, ''), 'Administrador', 'Factura de venta propia excluida', 'admin',
  jsonb_build_object('actorName', 'Administración (SQL manual)', 'source', 'venta_propia',
    'exclusionId', operacion, 'supplierNit', nit)
FROM ocultadas
RETURNING factura_id, metadata->>'exclusionId' AS operacion, id AS evento_id;
COMMIT;
