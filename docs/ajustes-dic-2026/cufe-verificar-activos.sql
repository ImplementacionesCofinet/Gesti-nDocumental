-- SOLO LECTURA. Debe devolver cero filas antes y después de crear el índice.
SELECT lower(btrim(cufe)) AS cufe_normalizado, count(*) AS cantidad,
  array_agg(id ORDER BY id) AS ids
FROM invoice_records
WHERE cufe IS NOT NULL AND btrim(cufe) <> ''
  AND NOT (workflow_state ? 'invoiceExclusion')
  AND NOT (workflow_state ? 'ownCompanyInvoiceExclusion')
GROUP BY lower(btrim(cufe))
HAVING count(*) > 1
ORDER BY cufe_normalizado;
