BEGIN;
DROP TRIGGER IF EXISTS "factura_eventos_append_only" ON "factura_eventos";
DROP FUNCTION IF EXISTS impedir_modificacion_factura_eventos();
DROP TABLE IF EXISTS "factura_eventos";
COMMIT;
