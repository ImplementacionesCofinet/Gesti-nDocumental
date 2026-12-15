-- Revertir UNA factura: sustituir ambos valores con el id y operacion del resultado
-- de ocultación. Pausar escritores; ejecutar TODO en una sesión del SQL Editor.
-- No elimina ni modifica eventos anteriores. Repetir por cada factura autorizada.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE invoice_records IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE venta_propia_reversion ON COMMIT DROP AS
SELECT 'REEMPLAZAR_ID_FACTURA'::text AS factura_id, 'REEMPLAZAR_ID_OPERACION'::text AS operacion;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM venta_propia_reversion r JOIN invoice_records i ON i.id = r.factura_id
    WHERE r.operacion ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND i.workflow_state->'ownCompanyInvoiceExclusion'->>'operationId' = r.operacion
      AND EXISTS (SELECT 1 FROM factura_eventos e WHERE e.factura_id = i.id
        AND e.origen = 'admin' AND e.motivo_comentario = 'Factura de venta propia excluida'
        AND e.metadata->>'exclusionId' = r.operacion)
  ) THEN
    RAISE EXCEPTION 'Factura, operación o evento de ocultación no coinciden; no se revirtió nada.';
  END IF;
END $$;

WITH restauradas AS (
  UPDATE invoice_records i SET
    workflow_state = i.workflow_state - 'ownCompanyInvoiceExclusion',
    updated_at = clock_timestamp()::text
  FROM venta_propia_reversion r
  WHERE i.id = r.factura_id AND i.workflow_state->'ownCompanyInvoiceExclusion'->>'operationId' = r.operacion
  RETURNING i.id, i.stage, i.current_role, i.area, r.operacion
)
INSERT INTO factura_eventos
  (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
   area, rol, motivo_comentario, origen, metadata)
SELECT id, 'actualizacion_factura', stage, "current_role", stage, "current_role",
  NULLIF(area, ''), 'Administrador', 'Reversión de ocultación de factura de venta propia', 'admin',
  jsonb_build_object('actorName', 'Administración (SQL manual)', 'source', 'venta_propia',
    'exclusionId', operacion)
FROM restauradas
RETURNING factura_id, metadata->>'exclusionId' AS operacion, id AS evento_reversion;
COMMIT;
