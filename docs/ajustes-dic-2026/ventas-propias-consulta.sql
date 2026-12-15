-- SOLO LECTURA. Sustituir REEMPLAZAR_NIT por el mismo OWN_COMPANY_NIT configurado.
-- Ejecutar antes y después; guardar y comparar los resultados.
WITH configuracion AS (
  SELECT regexp_replace(regexp_replace('REEMPLAZAR_NIT', '[.[:space:]]', '', 'g'), '-[0-9]$', '') AS nit
), candidatos AS (
  SELECT i.*,
    EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active) AS lote_activo,
    NULLIF(btrim(i.workflow_state->>'paymentBatchId'), '') AS lote_workflow
  FROM invoice_records i CROSS JOIN configuracion c
  WHERE c.nit ~ '^[0-9]+$'
    AND regexp_replace(regexp_replace(i.supplier_nit, '[.[:space:]]', '', 'g'), '-[0-9]$', '') = c.nit
)
SELECT i.id, i.number AS numero, i.supplier AS emisor, i.supplier_nit AS nit_emisor,
  i.received_at AS fecha_recepcion, i.stage AS etapa, i.current_role AS bandeja,
  (i.lote_activo OR i.lote_workflow IS NOT NULL) AS en_lote_pago,
  i.lote_workflow,
  (SELECT count(*) FROM invoice_files f WHERE f.invoice_id = i.id) AS archivos,
  CASE WHEN NOT (i.workflow_state ? 'comments') OR i.workflow_state->'comments' = 'null'::jsonb THEN 0
    WHEN jsonb_typeof(i.workflow_state->'comments') = 'array' THEN jsonb_array_length(i.workflow_state->'comments')
    ELSE NULL END AS comentarios,
  i.workflow_state->'ownCompanyInvoiceExclusion' AS ocultacion,
  CASE WHEN i.lote_activo OR i.lote_workflow IS NOT NULL
      OR i.current_role = 'Tesorería' OR i.stage = 'Archivada' THEN 'CONFLICTO'
    WHEN i.workflow_state ? 'ownCompanyInvoiceExclusion' THEN 'YA OCULTA'
    ELSE 'CANDIDATA' END AS clasificacion,
  (SELECT count(*) FROM factura_eventos e WHERE e.factura_id = i.id
    AND e.origen = 'admin' AND e.motivo_comentario = 'Factura de venta propia excluida'
    AND e.metadata->>'exclusionId' = i.workflow_state->'ownCompanyInvoiceExclusion'->>'operationId') AS eventos_ocultacion_actual
FROM candidatos i
ORDER BY clasificacion, i.received_at, i.id;
