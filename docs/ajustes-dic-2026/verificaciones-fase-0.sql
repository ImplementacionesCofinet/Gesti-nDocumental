-- Ejecutar antes y después; guardar y comparar las huellas anteriores al corte.
SET TIME ZONE 'UTC';

WITH anteriores AS (
  SELECT * FROM invoice_records
  WHERE CASE WHEN received_at ~ '^\d{4}-\d{2}-\d{2}$'
    THEN received_at::date < DATE '2026-12-01'
    ELSE received_at::timestamptz < TIMESTAMPTZ '2026-12-01 00:00:00-05' END
), valores AS (
  SELECT 'facturas' AS tabla, i.id AS clave, to_jsonb(i)::text AS valor FROM anteriores i
  UNION ALL
  SELECT 'archivos', f.id, to_jsonb(f)::text FROM invoice_files f JOIN anteriores i ON i.id=f.invoice_id
  UNION ALL
  SELECT 'eventos', e.id::text, to_jsonb(e)::text FROM factura_eventos e JOIN anteriores i ON i.id=e.factura_id
  UNION ALL
  SELECT 'confirmaciones', d.invoice_id, to_jsonb(d)::text FROM dian_report_confirmations d JOIN anteriores i ON i.id=d.invoice_id
  UNION ALL
  SELECT 'items_lote', p.batch_id || ':' || p.invoice_id, to_jsonb(p)::text FROM payment_batch_items p JOIN anteriores i ON i.id=p.invoice_id
)
SELECT tabla, count(*) AS filas, md5(string_agg(valor, '|' ORDER BY clave)) AS huella
FROM valores GROUP BY tabla ORDER BY tabla;

-- Conteos del conjunto visible; comparar con los reportes aprobados.
SELECT "current_role", stage, count(*) AS facturas
FROM invoice_records
WHERE CASE WHEN received_at ~ '^\d{4}-\d{2}-\d{2}$'
  THEN received_at::date >= DATE '2026-12-01'
  ELSE received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
GROUP BY "current_role", stage ORDER BY "current_role", stage;

-- Tras B3 debe ser cero.
SELECT count(*) AS visibles_sin_radicacion
FROM invoice_records i
WHERE CASE WHEN i.received_at ~ '^\d{4}-\d{2}-\d{2}$'
  THEN i.received_at::date >= DATE '2026-12-01'
  ELSE i.received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
  AND NOT EXISTS (SELECT 1 FROM factura_eventos e WHERE e.factura_id=i.id AND e.tipo_evento='radicacion');

-- No debe devolver filas.
SELECT factura_id, count(*) AS eventos_migracion
FROM factura_eventos WHERE origen='migracion_excel'
GROUP BY factura_id HAVING count(*) > 1;
