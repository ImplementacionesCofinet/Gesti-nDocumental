-- Comparar usuarios, áreas y eventos con la verificación previa a la reversión.
SELECT email, area FROM app_users ORDER BY email;

SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'area';

SELECT count(*) AS eventos_totales,
       count(*) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS eventos_dian
FROM factura_eventos;

SELECT to_regclass('public.app_user_areas') AS relacion,
       to_regclass('public.dian_report_confirmations') AS confirmaciones;
-- Ambas tablas deben ser NULL.
