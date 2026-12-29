-- Solo lectura. Sin NIT, agrupa por nombre normalizado y debe revisarse manualmente.
WITH facturas AS (
  SELECT id, number, prefix, folio, supplier, supplier_nit, cufe, received_at,
         stage, "current_role",
         CASE
           WHEN regexp_replace(supplier_nit, '[.[:space:]]', '', 'g') <> ''
             THEN 'nit:' || regexp_replace(regexp_replace(supplier_nit, '[.[:space:]]', '', 'g'), '-[0-9]$', '')
           ELSE 'nombre:' || lower(btrim(supplier))
         END AS proveedor,
         lower(btrim(number)) AS numero
  FROM invoice_records
),
contadas AS (
  SELECT *, count(*) OVER (PARTITION BY proveedor, numero) AS repeticiones
  FROM facturas
)
SELECT id, number, prefix, folio, supplier, supplier_nit, cufe, received_at,
       stage, "current_role", repeticiones
FROM contadas
WHERE numero ~ '-1$' OR (numero <> '' AND repeticiones > 1)
ORDER BY supplier, number, received_at, id;
