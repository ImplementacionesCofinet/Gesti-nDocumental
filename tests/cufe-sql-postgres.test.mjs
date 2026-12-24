import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { test } from "node:test"
import pg from "pg"

const connectionString = process.env.EVENTS_TEST_DATABASE_URL

if (!connectionString) {
  test("SQL manual de duplicados", { skip: "Configura EVENTS_TEST_DATABASE_URL para PostgreSQL Docker local vacío." }, () => {})
} else {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1")
  assert.match(url.pathname, /^\/invoice_events_test(?:_[0-9]+)?$/)
  const pool = new pg.Pool({ connectionString })
  const sqlDir = new URL("../docs/ajustes-dic-2026/", import.meta.url)
  const sqlFile = (name) => readFile(new URL(name, sqlDir), "utf8")

  test.before(async () => {
    const tables = await pool.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`)
    assert.equal(tables.rows[0].n, 0, "La base de pruebas debe estar vacía.")
    const dir = new URL("../drizzle/postgres/", import.meta.url)
    for (const name of (await readdir(dir)).filter((name) => /^\d{4}.*\.sql$/.test(name) && !name.startsWith("0008_")).sort()) {
      await pool.query(await readFile(new URL(name, dir), "utf8"))
    }
    const cufe = "f".repeat(96)
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id, stage, "current_role")
      VALUES ('sobrante', 'manual:sobrante', 'FE-1', '1', 'Proveedor', $1, '2026-12-10', 'Receptor', '901373083', 'manual', 'm', 'a', 'Archivada', 'Radicador'),
        ('buzon', $1, 'FE-1', '1', 'Proveedor', $1, '2026-12-10', 'Receptor', '901373083', 'buzon', 'm2', 'a2', 'En revisión', 'Contabilidad')`, [cufe])
    await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key)
      VALUES ('xml', 'buzon', 'factura.xml', 'xml', 'application/xml', 'invoices/carpeta/factura.xml')`)
    await pool.query(`INSERT INTO payment_batches (id, payment_date, created_by) VALUES ('lote', '2026-12-20', 'operador');
      INSERT INTO payment_batch_items (batch_id, invoice_id, active) VALUES ('lote', 'sobrante', true)`)
  })
  test.after(async () => { await pool.end() })

  test("ocultación e índice son atómicos, respetan lotes y permiten reversión auditada", async () => {
    const connection = await pool.connect()
    try {
      const diagnosis = await connection.query(await sqlFile("cufe-duplicados-consulta.sql"))
      assert.deepEqual(diagnosis.rows.map((row) => row.id).sort(), ["buzon", "sobrante"])
      assert.ok(diagnosis.rows.every((row) => Array.isArray(row.eventos)))
      const indexSql = await sqlFile("cufe-indice.sql")
      await assert.rejects(connection.query(indexSql), /existen CUFE activos duplicados/)
      await connection.query("ROLLBACK")
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'uq_invoice_records_cufe_active'")).rows[0].n, 0)

      const hideSql = (await sqlFile("cufe-ocultar.sql"))
        .replaceAll("REEMPLAZAR_OPERADOR", "operador-prueba")
        .replaceAll("REEMPLAZAR_ID_SOBRANTE", "sobrante")
        .replaceAll("REEMPLAZAR_ID_BUZON", "buzon")
      await assert.rejects(connection.query(hideSql), /lotes activos/)
      await connection.query("ROLLBACK")
      assert.equal((await connection.query("SELECT workflow_state ? 'invoiceExclusion' AS hidden FROM invoice_records WHERE id = 'sobrante'")).rows[0].hidden, false)
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'sobrante'")).rows[0].n, 0)

      await connection.query("UPDATE payment_batch_items SET active = false WHERE invoice_id = 'sobrante'")
      await connection.query(hideSql)
      const hidden = (await connection.query("SELECT workflow_state->'invoiceExclusion' AS exclusion FROM invoice_records WHERE id = 'sobrante'")).rows[0].exclusion
      assert.equal(hidden.reason, "DUPLICADO")
      assert.equal(hidden.keptInvoiceId, "buzon")
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'sobrante' AND motivo_comentario = 'DUPLICADO'")).rows[0].n, 1)
      const verified = await connection.query(await sqlFile("cufe-verificar-activos.sql"))
      assert.equal(verified.rowCount, 0)
      await connection.query(indexSql)
      const concurrentCufe = "e".repeat(96)
      const attempts = await Promise.allSettled(["race-1", "race-2"].map((id, index) =>
        pool.query(`INSERT INTO invoice_records
          (id, source_key, number, folio, supplier, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
          VALUES ($1, $1, $1, $1, 'Proveedor', $2, '2026-12-10', 'Receptor', '901373083', 'prueba', $1, $1)`,
        [id, index === 0 ? concurrentCufe : ` ${concurrentCufe.toUpperCase()} `])))
      assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1)
      assert.equal(attempts.filter((attempt) => attempt.status === "rejected" && attempt.reason.code === "23505").length, 1)
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM invoice_records WHERE lower(btrim(cufe)) = $1", [concurrentCufe])).rows[0].n, 1)
      await assert.rejects(
        connection.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'invoiceExclusion' WHERE id = 'sobrante'`),
        (error) => error.code === "23505" && error.constraint === "uq_invoice_records_cufe_active",
      )
      const restoreSql = (await sqlFile("cufe-ocultar-revertir.sql"))
        .replaceAll("REEMPLAZAR_ID_SOBRANTE", "sobrante")
        .replaceAll("REEMPLAZAR_ID_OPERACION", hidden.operationId)
        .replaceAll("REEMPLAZAR_OPERADOR", "operador-prueba")
      await assert.rejects(connection.query(restoreSql), /existe otra factura activa/)
      await connection.query("ROLLBACK")
      await connection.query(`UPDATE invoice_records SET workflow_state = workflow_state || '{"invoiceExclusion":{"reason":"prueba"}}'::jsonb WHERE id = 'buzon'`)
      await connection.query(restoreSql)
      assert.equal((await connection.query("SELECT workflow_state ? 'invoiceExclusion' AS hidden FROM invoice_records WHERE id = 'sobrante'")).rows[0].hidden, false)
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'sobrante'")).rows[0].n, 2)
      await connection.query(await sqlFile("cufe-indice-revertir.sql"))
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'uq_invoice_records_cufe_active'")).rows[0].n, 0)
    } finally {
      connection.release()
    }
  })
}
