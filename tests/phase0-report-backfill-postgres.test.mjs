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

test("backfill y reporte: corte, radicación existente, guardas e idempotencia", {
  skip: !connectionString && "Configura PHASE0_TEST_DATABASE_URL para PostgreSQL local aislado.",
}, async () => {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1")
  assert.equal(url.pathname, "/phase0_scripts_test")
  const schema = `phase0_test_${process.pid}`
  const pool = new pg.Pool({ connectionString })
  const dir = await mkdtemp(join(tmpdir(), "phase0-test-"))
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`)
    await pool.query(`SET search_path TO "${schema}"`)
    await pool.query(`
      CREATE TABLE invoice_records (id text PRIMARY KEY, number text, supplier text, supplier_nit text, received_at text, created_at text);
      CREATE TABLE factura_eventos (factura_id text, tipo_evento text, estado_destino text, bandeja_destino text, fecha_hora timestamptz, origen text, metadata jsonb);
      CREATE TABLE invoice_files (id text PRIMARY KEY, invoice_id text, file_kind text, object_key text);
      INSERT INTO invoice_records VALUES
        ('old', 'OLD', 'Sintético', '123456789', '2026-11-30', '2026-11-30'),
        ('before', 'BEFORE', 'Sintético', '', '2026-12-01T04:59:59Z', '2026-11-30'),
        ('edge', 'EDGE', 'Sintético', '123.456.789-0', '2026-12-01', '2026-12-01'),
        ('new', 'NEW', 'Sintético', '', '2026-12-01T05:00:00Z', '2026-12-01'),
        ('skip', 'SKIP', 'Sintético', '', '2026-12-02', '2026-12-02');
      INSERT INTO factura_eventos (factura_id, tipo_evento, origen) VALUES ('skip', 'radicacion', 'aplicativo');
    `)
    const env = {
      ...process.env,
      DATABASE_URL: connectionString,
      PGOPTIONS: `-c search_path=${schema}`,
      TSX_TSCONFIG_PATH: new URL("../tsconfig.json", import.meta.url).pathname,
    }
    delete env.CONFIRMAR_PRODUCCION
    const script = new URL("../scripts/backfill-eventos.ts", import.meta.url).pathname
    const run = (args, extraEnv = {}) => execute(process.execPath, ["--experimental-strip-types", script, ...args], { cwd: dir, env: { ...env, ...extraEnv } })
    await assert.rejects(run(["--apply"]), /CONFIRMAR_PRODUCCION=si/)
    await run(["--dry-run"])
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos")).rows[0].n, 1)
    await run(["--apply"], { CONFIRMAR_PRODUCCION: "si" })
    await run(["--apply"], { CONFIRMAR_PRODUCCION: "si" })
    const events = await pool.query("SELECT factura_id, origen FROM factura_eventos ORDER BY factura_id")
    assert.deepEqual(events.rows, [
      { factura_id: "edge", origen: "backfill" },
      { factura_id: "new", origen: "backfill" },
      { factura_id: "skip", origen: "aplicativo" },
    ])
    const reports = await readdir(join(dir, "datos"))
    assert.equal(reports.length, 3)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(join(dir, "datos", reports[0]))
    assert.ok(workbook.getWorksheet("Conteos"))
    assert.ok(workbook.getWorksheet("Candidatas"))

    const reportScript = new URL("../scripts/reporte-informativo.ts", import.meta.url).pathname
    await execute(process.execPath, ["--import", import.meta.resolve("tsx"), reportScript], { cwd: dir, env })
    const output = (await readdir(join(dir, "datos"))).find((name) => name.startsWith("reporte-informativo-"))
    assert.ok(output)
    const report = new ExcelJS.Workbook()
    await report.xlsx.readFile(join(dir, "datos", output))
    const months = report.getWorksheet("Recepción por mes")
    assert.deepEqual(months.getRows(2, 2).map((row) => [row.getCell(1).value, row.getCell(2).value]), [
      ["2026-11", 2], ["2026-12", 3],
    ])
    const candidates = report.getWorksheet("NIT por verificar")
    assert.equal(candidates.rowCount, 2)
    assert.equal(candidates.getRow(2).getCell(1).value, "edge")
    assert.equal(candidates.getRow(2).getCell(8).value, "Sin XML")
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await pool.end()
    await rm(dir, { recursive: true, force: true })
  }
})
