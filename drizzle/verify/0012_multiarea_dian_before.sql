-- Guardar los resultados para compararlos con la verificación posterior.
SELECT to_regclass('public.app_users') AS usuarios,
       to_regclass('public.invoice_records') AS facturas,
       to_regclass('public.factura_eventos') AS eventos,
       to_regclass('public.app_user_areas') AS nueva_relacion,
       to_regclass('public.dian_report_confirmations') AS nuevas_confirmaciones;

SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'area';

SELECT email, area FROM app_users ORDER BY email;

SELECT count(*) AS usuarios,
       count(*) FILTER (WHERE btrim(area) <> '') AS usuarios_con_area
FROM app_users;

SELECT count(*) AS eventos_totales,
       count(*) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS eventos_dian,
       count(DISTINCT factura_id) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS facturas_confirmadas
FROM factura_eventos;

SELECT factura_id, count(*) AS eventos_dian
FROM factura_eventos WHERE tipo_evento = 'reporte_dian_cargado'
GROUP BY factura_id HAVING count(*) > 1 ORDER BY factura_id;
