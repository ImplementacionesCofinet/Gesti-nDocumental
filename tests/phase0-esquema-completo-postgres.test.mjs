import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { test } from "node:test"
import ExcelJS from "exceljs"
import pg from "pg"

const connectionString = process.env.PHASE0_SCHEMA_TEST_DATABASE_URL
const execute = promisify(execFile)

test("B1 y B2 funcionan con migraciones y trigger reales", {
  skip: !connectionString && "Configura PHASE0_SCHEMA_TEST_DATABASE_URL para una base local vacía.",
}, async () => {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1")
  assert.equal(url.pathname, "/phase0_real_schema_test")
  const pool = new pg.Pool({ connectionString })
  const dir = await mkdtemp(join(tmpdir(), "phase0-schema-"))
  try {
    const count = await pool.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')`)
    assert.equal(count.rows[0].n, 0)
    const migrations = new URL("../drizzle/postgres/", import.meta.url)
    const names = (await readdir(migrations)).filter((name) => /^\d{4}.*\.sql$/.test(name) && !name.startsWith("0008_")).sort()
    for (const name of names) await pool.query(await readFile(new URL(name, migrations), "utf8"))
    await pool.query(`
      INSERT INTO app_users (email, roles, active) VALUES ('aprobador@example.test','["Aprobador"]',true);
      INSERT INTO app_user_areas (user_email,area) VALUES ('aprobador@example.test','Sistemas');
      INSERT INTO invoice_records
        (id,source_key,number,prefix,folio,supplier,supplier_nit,amount,received_at,recipient_name,recipient_nit,
         mailbox,source_message_id,source_attachment_id,area,stage,"current_role",workflow_state)
      VALUES ('invoice','synthetic','AB1','AB','1','Sintético','123',100,'2026-12-01',
        'Sintético','123','test','message','original','Sistemas','En revisión','Contabilidad',
        '{"comments":[{"author":"Otro","text":"Prueba","date":"2026-12-02"}]}');
      INSERT INTO factura_eventos (factura_id,tipo_evento,usuario_id,rol,fecha_hora,metadata)
      VALUES ('invoice','radicacion','radicador@example.test','Radicador','2026-12-01','{}'),
        ('invoice','aprobacion','otro@example.test','Aprobador','2026-12-02','{}');
      INSERT INTO dian_report_confirmations (invoice_id) VALUES ('invoice');
    `)
    const b1 = new URL("../scripts/revertir-pruebas-dry-run.mjs", import.meta.url).pathname
    const b2 = new URL("../scripts/importar-historico-excel.mjs", import.meta.url).pathname
    const env = { ...process.env, DATABASE_URL: connectionString, CONFIRMAR_PRODUCCION: "si" }
    delete env.PGOPTIONS
    const run = (script, args) => execute(process.execPath, [script, ...args], { cwd: dir, env })
    await run(b1, ["--dry-run"])
    const firstReport = join(dir, "datos", (await readdir(join(dir, "datos"))).find((name) => name.startsWith("reversion-")))
    await run(b1, ["--apply", firstReport])
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE tipo_evento='aprobacion'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations")).rows[0].n, 1)

    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("REPORTE DIAN DIC")
    sheet.addRow(["Folio", "Fra Abr", "Fecha Emision", "Fecha Recepción", "NIT", "TERCEROS", "Total", "Area", "Nombre aprobador", "ESTADO", "Cbte", "OBSERVACIONES"])
    sheet.addRow([1, "AB", "2026-12-01", "2026-12-01", "123", "Sintético", 100, "SISTEMAS", "", "APROBADO", "CP1", "Comentario"])
    const sourcePath = join(dir, "sintetico.xlsx")
    await source.xlsx.writeFile(sourcePath)
    await run(b2, ["--dry-run", sourcePath])
    const secondReport = join(dir, "datos", (await readdir(join(dir, "datos"))).find((name) => name.startsWith("importacion-")))
    const review = new ExcelJS.Workbook()
    await review.xlsx.readFile(secondReport)
    review.getWorksheet("Mapeo áreas").getCell("C2").value = "SI"
    await review.xlsx.writeFile(secondReport)
    await run(b2, ["--apply", sourcePath, "--revision", secondReport])
    const result = await pool.query(`SELECT "current_role", workflow_state FROM invoice_records WHERE id='invoice'`)
    assert.equal(result.rows[0].current_role, "Contabilidad")
    assert.equal(result.rows[0].workflow_state.causationDocument, "")
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE origen='migracion_excel'")).rows[0].n, 1)
    await pool.query(await readFile(new URL("../docs/ajustes-dic-2026/verificaciones-fase-0.sql", import.meta.url), "utf8"))
  } finally {
    await pool.end()
    await rm(dir, { recursive: true, force: true })
  }
})
