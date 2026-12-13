import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { test } from "node:test"
import ExcelJS from "exceljs"
import pg from "pg"

const connectionString = process.env.PHASE0_TEST_DATABASE_URL
const execute = promisify(execFile)

test("importación exige mapeo, respeta conflictos y es idempotente", {
  skip: !connectionString && "Configura PHASE0_TEST_DATABASE_URL para PostgreSQL local aislado.",
}, async () => {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1")
  assert.equal(url.pathname, "/phase0_scripts_test")
  const schema = `phase0_import_${process.pid}`
  const pool = new pg.Pool({ connectionString })
  const dir = await mkdtemp(join(tmpdir(), "phase0-import-"))
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`)
    await pool.query(`SET search_path TO "${schema}"`)
    await pool.query(`
      CREATE TABLE invoice_records (
        id text PRIMARY KEY, number text, prefix text, folio text, supplier_nit text, document_type text,
        amount bigint, received_at text, "current_role" text, stage text, assigned_to text, area text,
        workflow_state jsonb, history text, updated_at text
      );
      CREATE TABLE factura_eventos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), factura_id text, tipo_evento text, usuario_id text,
        fecha_hora timestamptz, estado_origen text, bandeja_origen text, estado_destino text,
        bandeja_destino text, area text, rol text, motivo_comentario text, origen text, metadata jsonb
      );
      CREATE TABLE invoice_files (id text, invoice_id text, filename text);
      CREATE TABLE app_users (email text, active boolean, roles jsonb);
      CREATE TABLE app_user_areas (user_email text, area text);
      INSERT INTO app_users VALUES ('aprobador@example.test', true, '["Aprobador"]');
      INSERT INTO app_user_areas VALUES ('aprobador@example.test', 'Sistemas');
      INSERT INTO invoice_records
      SELECT n::text, n::text, 'AB', n::text, '123', 'Factura electrónica', 100,
        CASE WHEN n=5 THEN '2026-11-30' ELSE '2026-12-01' END,
        CASE WHEN n=6 THEN 'Tesorería' ELSE 'Radicador' END,
        CASE WHEN n=6 THEN 'En revisión' ELSE 'Nueva' END,
        NULL, '', '{}', '[]', '2026-12-01'
      FROM generate_series(1,6) n;
      INSERT INTO factura_eventos (factura_id, tipo_evento, usuario_id, fecha_hora, bandeja_origen, bandeja_destino, origen, metadata)
      VALUES ('6','aprobacion','otra@example.test','2026-12-02','Aprobador','Tesorería','aplicativo','{}');
    `)
    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("REPORTE DIAN DIC")
    sheet.addRow(["Folio", "Fra Abr", "Fecha Emision", "Fecha Recepción", "NIT", "TERCEROS", "Total", "Area", "Nombre aprobador", "ESTADO", "Cbte", "OBSERVACIONES"])
    const add = (n, state, observation, reference = "") => sheet.addRow([
      n, "AB", "2026-12-01", "2026-12-02", "123", "Proveedor sintético", 100, "SISTEMAS", "", state, reference, observation,
    ])
    add(1, "APROBADO", "Observación", "CF 948 ok")
    add(1, "APROBADO", "Otra", "OE 1234")
    add(2, "PENDIENTE", "")
    add(3, "PENDIENTE", "Devolver")
    add(4, "RECHAZADO", "Motivo")
    add(5, "APROBADO", "Anterior")
    add(6, "APROBADO", "Conflicto")
    sheet.addRow([7, "AB", "2026-12-01", "2026-02-31", "123", "Proveedor sintético", 100, "SISTEMAS", "", "APROBADO", "", "Observación"])
    const sourcePath = join(dir, "fuente.xlsx")
    await source.xlsx.writeFile(sourcePath)
    const script = new URL("../scripts/importar-historico-excel.mjs", import.meta.url).pathname
    const env = { ...process.env, DATABASE_URL: connectionString, PGOPTIONS: `-c search_path=${schema}` }
    const run = (args, extra = {}) => execute(process.execPath, [script, ...args], { cwd: dir, env: { ...env, ...extra } })
    await run(["--dry-run", sourcePath])
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos")).rows[0].n, 1)
    const report = join(dir, "datos", (await readdir(join(dir, "datos")))[0])
    await assert.rejects(run(["--apply", sourcePath, "--revision", report]), /CONFIRMAR_PRODUCCION/)
    await assert.rejects(run(["--apply", sourcePath, "--revision", report], { CONFIRMAR_PRODUCCION: "si" }), /sin confirmar/)
    const reviewed = new ExcelJS.Workbook()
    await reviewed.xlsx.readFile(report)
    assert.equal(reviewed.getWorksheet("Cruzadas").rowCount, 5)
    assert.equal(reviewed.getWorksheet("Duplicadas").rowCount, 2)
    assert.ok(reviewed.getWorksheet("Conflictos").getColumn(2).values.includes("No hay fecha válida en todas las filas"))
    reviewed.getWorksheet("Mapeo áreas").getCell("C2").value = "SI"
    await reviewed.xlsx.writeFile(report)
    await pool.query("UPDATE invoice_records SET stage='Devuelta' WHERE id='1'")
    await assert.rejects(run(["--apply", sourcePath, "--revision", report], { CONFIRMAR_PRODUCCION: "si" }), /cambió desde el dry-run/)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE origen='migracion_excel'")).rows[0].n, 0)
    await pool.query("UPDATE invoice_records SET stage='Nueva' WHERE id='1'")
    await run(["--apply", sourcePath, "--revision", report], { CONFIRMAR_PRODUCCION: "si" })
    await run(["--apply", sourcePath, "--revision", report], { CONFIRMAR_PRODUCCION: "si" })
    const invoices = (await pool.query(`SELECT id, "current_role", stage, workflow_state FROM invoice_records ORDER BY id`)).rows
    assert.deepEqual(invoices.map((row) => row.current_role), ["Contabilidad", "Aprobador", "Radicador", "Rechazos DIAN manuales", "Radicador", "Tesorería"])
    assert.equal(invoices[2].stage, "Devuelta")
    assert.equal(invoices[3].stage, "Por rechazar")
    assert.equal(invoices[1].workflow_state.approverArea, "Sistemas")
    assert.equal(invoices[0].workflow_state.causationDocument, "")
    assert.equal(invoices[0].workflow_state.comments.length, 4)
    assert.match(invoices[0].workflow_state.comments[2].text, /CF-948/)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE origen='migracion_excel'")).rows[0].n, 4)
    await pool.query(`
      INSERT INTO invoice_records VALUES
        ('ca','ca','','interno-a','456','Cuenta de cobro',200,'2026-12-01','Radicador','Nueva',NULL,'','{}','[]','2026-12-01'),
        ('cb','cb','','interno-b','456','Cuenta de cobro',201,'2026-12-01','Radicador','Nueva',NULL,'','{}','[]','2026-12-01'),
        ('cc','cc','','interno-c','456','Cuenta de cobro',201,'2026-12-01','Radicador','Nueva',NULL,'','{}','[]','2026-12-01');
    `)
    const accounts = new ExcelJS.Workbook()
    const accountSheet = accounts.addWorksheet("REPORTE DIAN DIC")
    accountSheet.addRow(["Folio", "Fra Abr", "Fecha Emision", "Fecha Recepción", "NIT", "TERCEROS", "Total", "Area", "Nombre aprobador", "ESTADO", "Cbte", "OBSERVACIONES"])
    for (const amount of [200, 201]) accountSheet.addRow(["", "", "2026-12-01", "2026-12-02", "456", "CUENTA DE COBRO SINTÉTICA", amount, "SISTEMAS", "", "APROBADO", "", "Observación"])
    const accountsPath = join(dir, "cuentas.xlsx")
    await accounts.xlsx.writeFile(accountsPath)
    await run(["--dry-run", accountsPath])
    const reports = await readdir(join(dir, "datos"))
    const accountsReport = join(dir, "datos", reports.find((name) => name !== report.split("/").at(-1)))
    const accountsBook = new ExcelJS.Workbook()
    await accountsBook.xlsx.readFile(accountsReport)
    assert.equal(accountsBook.getWorksheet("Cruzadas").rowCount, 2)
    assert.match(accountsBook.getWorksheet("Conflictos").getCell("B2").value, /fecha de emisión no disponible/)
    if (process.env.HISTORICO_REAL_PATH) {
      await run(["--dry-run", process.env.HISTORICO_REAL_PATH])
      assert.equal((await readdir(join(dir, "datos"))).length, 3)
    }
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await pool.end()
    await rm(dir, { recursive: true, force: true })
  }
})
