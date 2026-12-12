-- Guardar los resultados; la primera consulta debe devolver cero filas.
SELECT user_email, array_agg(area ORDER BY area) AS areas
FROM app_user_areas GROUP BY user_email HAVING count(*) > 1 ORDER BY user_email;

-- También deben devolver cero filas antes de revertir.
SELECT email FROM app_users WHERE area IS NULL ORDER BY email;

SELECT u.email, u.area AS area_heredada, a.area AS area_actual
FROM app_users u LEFT JOIN app_user_areas a ON a.user_email = u.email
WHERE coalesce(a.area, '') <> btrim(coalesce(u.area, ''))
ORDER BY u.email;

SELECT u.email, coalesce(string_agg(a.area, ', ' ORDER BY a.area), '') AS areas
FROM app_users u LEFT JOIN app_user_areas a ON a.user_email = u.email
GROUP BY u.email ORDER BY u.email;

SELECT count(*) AS eventos_totales,
       count(*) FILTER (WHERE tipo_evento = 'reporte_dian_cargado') AS eventos_dian
FROM factura_eventos;
