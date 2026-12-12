-- Comparar usuarios, áreas y conteos de eventos con los resultados previos.
SELECT to_regclass('public.app_user_areas') AS relacion,
       to_regclass('public.dian_report_confirmations') AS confirmaciones;

SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'area';

-- Inmediatamente después de migrar, no debe devolver filas.
SELECT u.email, u.area AS area_heredada, a.area AS area_migrada
FROM app_users u LEFT JOIN app_user_areas a ON a.user_email = u.email
WHERE coalesce(a.area, '') <> btrim(coalesce(u.area, ''));

SELECT u.email, coalesce(string_agg(a.area, ', ' ORDER BY a.area), '') AS areas
FROM app_users u LEFT JOIN app_user_areas a ON a.user_email = u.email
GROUP BY u.email ORDER BY u.email;

SELECT (SELECT count(*) FROM app_users) AS usuarios,
       (SELECT count(DISTINCT user_email) FROM app_user_areas) AS usuarios_con_area;

SELECT count(*) AS eventos_totales,
       count(*) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS eventos_dian,
       count(DISTINCT factura_id) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS facturas_confirmadas
FROM factura_eventos;

-- Las tres cantidades deben ser cero.
SELECT
  (SELECT count(*) FROM (
    SELECT DISTINCT factura_id FROM factura_eventos WHERE tipo_evento = 'reporte_dian_cargado'
    EXCEPT SELECT invoice_id FROM dian_report_confirmations
  ) faltantes) AS confirmaciones_faltantes,
  (SELECT count(*) FROM (
    SELECT invoice_id FROM dian_report_confirmations
    EXCEPT SELECT DISTINCT factura_id FROM factura_eventos WHERE tipo_evento = 'reporte_dian_cargado'
  ) extras) AS confirmaciones_extra,
  (SELECT count(*) FROM dian_report_confirmations c
    JOIN (SELECT factura_id, min(fecha_hora) AS primera
          FROM factura_eventos WHERE tipo_evento = 'reporte_dian_cargado'
          GROUP BY factura_id) e ON e.factura_id = c.invoice_id
    WHERE c.confirmed_at IS DISTINCT FROM e.primera) AS fechas_distintas;
