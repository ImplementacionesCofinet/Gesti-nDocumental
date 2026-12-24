-- Revertir UNA ocultación solo tras revisión. No crea dos activos con igual CUFE.
-- Sustituir los tres valores; pausar escritores y ejecutar en una sola sesión.
-- Ante error ejecutar ROLLBACK. Los eventos anteriores no se modifican.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE cufe_reversion ON COMMIT DROP AS
SELECT 'REEMPLAZAR_ID_SOBRANTE'::text AS factura_id,
  'REEMPLAZAR_ID_OPERACION'::text AS operacion, 'REEMPLAZAR_OPERADOR'::text AS operador;
SELECT 'ANTES' AS momento, i.id, i.cufe, i.stage, i.current_role, i.workflow_state->'invoiceExclusion' AS exclusion
FROM invoice_records i JOIN cufe_reversion r ON r.factura_id = i.id;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM cufe_reversion r JOIN invoice_records i ON i.id = r.factura_id
    WHERE r.operador NOT LIKE 'REEMPLAZAR%' AND btrim(r.operador) <> ''
      AND r.operacion ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND i.workflow_state->'invoiceExclusion'->>'operationId' = r.operacion
      AND i.workflow_state->'invoiceExclusion'->>'reason' = 'DUPLICADO'
      AND NOT (i.workflow_state ? 'ownCompanyInvoiceExclusion')
      AND EXISTS (SELECT 1 FROM factura_eventos e WHERE e.factura_id = i.id
        AND e.origen = 'admin' AND e.metadata->>'source' = 'exclusion_duplicado'
        AND e.metadata->>'exclusionId' = r.operacion)
      AND NOT EXISTS (
        SELECT 1 FROM invoice_records otra
        WHERE otra.id <> i.id AND lower(btrim(otra.cufe)) = lower(btrim(i.cufe))
          AND NOT (otra.workflow_state ? 'invoiceExclusion')
          AND NOT (otra.workflow_state ? 'ownCompanyInvoiceExclusion')
      )
  ) THEN
    RAISE EXCEPTION 'No se revirtió: factura u operación inválida, evento ausente o existe otra factura activa con el mismo CUFE.';
  END IF;
END $$;
WITH restauradas AS (
  UPDATE invoice_records i SET workflow_state = i.workflow_state - 'invoiceExclusion',
    updated_at = clock_timestamp()::text
  FROM cufe_reversion r WHERE i.id = r.factura_id
  RETURNING i.id, i.stage, i.current_role, i.area, r.operacion, r.operador
)
INSERT INTO factura_eventos
  (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
   area, usuario_id, rol, motivo_comentario, origen, metadata)
SELECT id, 'actualizacion_factura', stage, current_role, stage, current_role,
  NULLIF(area, ''), operador, 'Administrador', 'Reversión de ocultación de duplicado', 'admin',
  jsonb_build_object('source', 'reversion_exclusion_duplicado', 'exclusionId', operacion, 'actorName', operador)
FROM restauradas
RETURNING factura_id, id AS evento_id, metadata->>'exclusionId' AS operacion;
SELECT 'DESPUES' AS momento, i.id, i.cufe, i.stage, i.current_role, i.workflow_state->'invoiceExclusion' AS exclusion
FROM invoice_records i JOIN cufe_reversion r ON r.factura_id = i.id;
COMMIT;
