-- SOLO LECTURA. Incluye todos los miembros si alguno fue recibido desde el
-- 1 de diciembre de 2026 a medianoche de Colombia, incluso históricos y ocultos.
WITH registros AS (
  SELECT i.*, lower(btrim(i.cufe)) AS cufe_normalizado
  FROM invoice_records i
  WHERE nullif(btrim(i.cufe), '') IS NOT NULL
), grupos AS (
  SELECT cufe_normalizado
  FROM registros
  GROUP BY cufe_normalizado
  HAVING count(*) > 1
    AND bool_or(CASE
      WHEN received_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        THEN received_at::date >= DATE '2026-12-01'
      ELSE received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05'
    END)
)
SELECT i.cufe_normalizado, i.cufe, i.id, i.number, i.supplier, i.supplier_nit,
  i.amount, i.received_at, i.stage AS etapa, i.current_role AS bandeja, i.area,
  i.source_key, i.mailbox AS buzon_origen, i.source_subject,
  i.workflow_state->'ownCompanyInvoiceExclusion' AS exclusion_anterior,
  i.workflow_state->'invoiceExclusion' AS exclusion_generica,
  nullif(btrim(i.workflow_state->>'causationDocument'), '') AS numero_causacion,
  i.workflow_state->>'causationDocumentFileId' AS archivo_causacion_id,
  EXISTS (SELECT 1 FROM invoice_files f WHERE f.invoice_id = i.id AND f.file_kind = 'causation_document') AS tiene_archivo_causacion,
  EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active) AS lote_pago_activo,
  i.workflow_state->>'paymentBatchId' AS lote_workflow,
  i.workflow_state->'comments' AS comentarios,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'nombre', f.filename, 'tipo', f.file_kind)
    ORDER BY f.created_at, f.id) FROM invoice_files f WHERE f.invoice_id = i.id), '[]'::jsonb) AS archivos,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id', e.id, 'tipo', e.tipo_evento, 'fecha', e.fecha_hora, 'estado_origen', e.estado_origen,
    'bandeja_origen', e.bandeja_origen, 'estado_destino', e.estado_destino, 'bandeja_destino', e.bandeja_destino,
    'area', e.area, 'usuario', e.usuario_id, 'rol', e.rol, 'motivo', e.motivo_comentario,
    'origen', e.origen, 'metadata', e.metadata) ORDER BY e.fecha_hora, e.id)
    FROM factura_eventos e WHERE e.factura_id = i.id), '[]'::jsonb) AS eventos
FROM registros i JOIN grupos g USING (cufe_normalizado)
ORDER BY i.cufe_normalizado, i.received_at, i.id;
