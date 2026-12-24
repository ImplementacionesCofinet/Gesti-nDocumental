-- SQL MANUAL: desplegar primero el código que reconoce invoiceExclusion.
-- Escritores y programadores pausados; respaldar y revisar el diagnóstico.
-- Sustituir operador y CADA pareja por IDs explícitamente aprobados. Agregar
-- filas para otros sobrantes. El conservado debe ser del buzón y tener XML.
-- Ejecutar TODO en una sesión; ante cualquier error ejecutar ROLLBACK.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records, payment_batch_items, invoice_files IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE cufe_ocultacion_config ON COMMIT DROP AS
SELECT 'REEMPLAZAR_OPERADOR'::text AS operador, gen_random_uuid()::text AS operacion;
CREATE TEMP TABLE cufe_ocultacion_lista (
  sobrante text PRIMARY KEY,
  conservada text NOT NULL
) ON COMMIT DROP;
INSERT INTO cufe_ocultacion_lista (sobrante, conservada) VALUES
  ('REEMPLAZAR_ID_SOBRANTE', 'REEMPLAZAR_ID_BUZON');

-- Antes: revisar todas las filas y señales de pago antes de confirmar.
SELECT 'ANTES' AS momento, l.sobrante, l.conservada, i.id, i.number, i.supplier,
  i.cufe, i.source_key, i.mailbox, i.stage, i.current_role, i.workflow_state,
  EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active) AS lote_activo,
  (SELECT jsonb_agg(jsonb_build_object('id', f.id, 'tipo', f.file_kind, 'nombre', f.filename))
   FROM invoice_files f WHERE f.invoice_id = i.id) AS archivos
FROM cufe_ocultacion_lista l JOIN invoice_records i ON i.id IN (l.sobrante, l.conservada)
ORDER BY l.sobrante, i.id;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cufe_ocultacion_lista)
    OR EXISTS (SELECT 1 FROM cufe_ocultacion_config WHERE btrim(operador) = '' OR operador LIKE 'REEMPLAZAR%')
    OR EXISTS (
      SELECT 1 FROM cufe_ocultacion_lista l
      LEFT JOIN invoice_records s ON s.id = l.sobrante
      LEFT JOIN invoice_records c ON c.id = l.conservada
      WHERE l.sobrante LIKE 'REEMPLAZAR%' OR l.conservada LIKE 'REEMPLAZAR%'
        OR s.id IS NULL OR c.id IS NULL OR s.id = c.id
        OR NULLIF(btrim(s.cufe), '') IS NULL OR NULLIF(btrim(c.cufe), '') IS NULL
        OR lower(btrim(s.cufe)) <> lower(btrim(c.cufe))
        OR s.workflow_state ? 'invoiceExclusion' OR s.workflow_state ? 'ownCompanyInvoiceExclusion'
        OR c.workflow_state ? 'invoiceExclusion' OR c.workflow_state ? 'ownCompanyInvoiceExclusion'
        OR lower(btrim(c.source_key)) <> lower(btrim(c.cufe))
        OR NOT EXISTS (SELECT 1 FROM invoice_files f WHERE f.invoice_id = c.id AND f.file_kind = 'xml')
        OR EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = s.id AND p.active)
        OR (s.number = '1' AND s.supplier ~* '(CONTECAR|VALSA)')
        OR EXISTS (SELECT 1 FROM cufe_ocultacion_lista otro WHERE otro.sobrante = c.id)
    )
    OR EXISTS (
      SELECT 1 FROM cufe_ocultacion_lista l
      JOIN invoice_records s ON s.id = l.sobrante
      GROUP BY lower(btrim(s.cufe))
      HAVING count(DISTINCT l.conservada) > 1
    )
  THEN
    RAISE EXCEPTION 'Lista inválida o conflicto: revisar IDs, CUFE, XML del buzón, exclusiones y lotes activos; no se ocultó ninguna factura.';
  END IF;
END $$;

WITH ocultadas AS (
  UPDATE invoice_records i
  SET workflow_state = i.workflow_state || jsonb_build_object('invoiceExclusion',
        jsonb_build_object('operationId', cfg.operacion, 'reason', 'DUPLICADO',
          'keptInvoiceId', l.conservada, 'hiddenAt', clock_timestamp(), 'actor', cfg.operador)),
      updated_at = clock_timestamp()::text
  FROM cufe_ocultacion_lista l CROSS JOIN cufe_ocultacion_config cfg
  WHERE i.id = l.sobrante
  RETURNING i.id, i.stage, i.current_role, i.area, l.conservada, cfg.operacion, cfg.operador
)
INSERT INTO factura_eventos
  (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
   area, usuario_id, rol, motivo_comentario, origen, metadata)
SELECT id, 'actualizacion_factura', stage, current_role, stage, current_role,
  NULLIF(area, ''), operador, 'Administrador', 'DUPLICADO', 'admin',
  jsonb_build_object('source', 'exclusion_duplicado', 'exclusionId', operacion,
    'keptInvoiceId', conservada, 'actorName', operador)
FROM ocultadas
RETURNING factura_id, id AS evento_id, metadata->>'exclusionId' AS operacion;

-- Después: guardar los IDs y la operación para una eventual reversión.
SELECT 'DESPUES' AS momento, l.sobrante, l.conservada, i.id, i.stage, i.current_role,
  i.cufe, i.workflow_state->'invoiceExclusion' AS exclusion,
  EXISTS (SELECT 1 FROM payment_batch_items p WHERE p.invoice_id = i.id AND p.active) AS lote_activo
FROM cufe_ocultacion_lista l JOIN invoice_records i ON i.id IN (l.sobrante, l.conservada)
ORDER BY l.sobrante, i.id;
COMMIT;
