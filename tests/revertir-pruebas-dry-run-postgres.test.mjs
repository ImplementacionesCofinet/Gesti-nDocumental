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

test("B1: revisión, protección de originales, lotes compartidos e idempotencia", {
  skip: !connectionString && "Configura PHASE0_TEST_DATABASE_URL para PostgreSQL local aislado.",
}, async () => {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1")
  assert.equal(url.pathname, "/phase0_scripts_test")
  const schema = `phase0_b1_${process.pid}`
  const pool = new pg.Pool({ connectionString })
  const dir = await mkdtemp(join(tmpdir(), "phase0-b1-"))
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`)
    await pool.query(`SET search_path TO "${schema}"`)
    await pool.query(`
      CREATE TABLE invoice_records (
        id text PRIMARY KEY, supplier_nit text, supplier text, number text, stage text,
        "current_role" text, assigned_to text, area text, cost_center text, source_attachment_id text,
        history text, workflow_state jsonb, received_at text, created_at text, updated_at text
      );
      CREATE TABLE factura_eventos (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), factura_id text, tipo_evento text, usuario_id text,
        rol text, fecha_hora timestamptz, metadata jsonb
      );
      CREATE TABLE invoice_files (id text PRIMARY KEY, invoice_id text, filename text, object_key text);
      CREATE TABLE payment_batches (id text PRIMARY KEY, created_by text);
      CREATE TABLE payment_batch_items (batch_id text, invoice_id text, active boolean);
      CREATE TABLE dian_report_confirmations (invoice_id text PRIMARY KEY);
      INSERT INTO invoice_records VALUES
        ('old','1','Sintético','1','En revisión','Contabilidad',NULL,'Área','CC','oldfile','[]','{}','2026-11-30','2026-11-30','2026-11-30'),
        ('new','2','Sintético','2','En revisión','Contabilidad','otro@example.test','Área','CC','original','[]',
          '{"causationDocument":"CP-1","paymentBatchId":"batch","comments":[{"author":"Otro","text":"Prueba","date":"2026-12-02"}]}',
          '2026-12-01','2026-12-01','2026-12-01'),
        ('idle','3','Sintético','3','Nueva','Radicador',NULL,'','','idlefile','[]','{}','2026-12-01','2026-12-01','2026-12-01');
      INSERT INTO factura_eventos (factura_id,tipo_evento,usuario_id,rol,fecha_hora,metadata) VALUES
        ('new','radicacion','radicador@example.test','Radicador','2026-12-01','{"fileId":"original"}'),
        ('new','reporte_dian_cargado',NULL,'Sistema','2026-12-02','{}'),
        ('new','documento_cargado','juan.garcia@cofinet.com.au','Contabilidad','2026-12-03','{"fileId":"juan"}'),
        ('new','documento_cargado','otro@example.test','Contabilidad','2026-12-03','{"fileId":"other"}'),
        ('new','documento_cargado','otro@example.test','Contabilidad','2026-12-03','{"fileId":"keep"}'),
        ('new','comprobante_pago','otro@example.test','Contabilidad','2026-12-03','{"fileId":"keep"}'),
        ('new','aprobacion','otro@example.test','Aprobador','2026-12-04','{}'),
        ('idle','documento_cargado',NULL,'Sistema','2026-12-01','{"source":"correo","filename":"idle.pdf"}');
      INSERT INTO invoice_files VALUES
        ('original','new','original.pdf','invoices/original.pdf'),
        ('juan','new','juan.pdf','invoices/juan.pdf'),
        ('other','new','other.pdf','invoices/other.pdf'),
        ('keep','new','keep.pdf','invoices/keep.pdf'),
        ('idlefile','idle','idle.pdf','invoices/idle.pdf');
      INSERT INTO payment_batches VALUES ('batch','test@example.test');
      INSERT INTO payment_batch_items VALUES ('batch','new',true),('batch','old',true);
      INSERT INTO dian_report_confirmations VALUES ('new');
    `)
    const script = new URL("../scripts/revertir-pruebas-dry-run.mjs", import.meta.url).pathname
    const env = { ...process.env, DATABASE_URL: connectionString, PGOPTIONS: `-c search_path=${schema}` }
    const run = (args, extra = {}) => execute(process.execPath, [script, ...args], { cwd: dir, env: { ...env, ...extra } })
    await run(["--dry-run"])
    const report = join(dir, "datos", (await readdir(join(dir, "datos")))[0])
    const book = new ExcelJS.Workbook()
    await book.xlsx.readFile(report)
    const rows = book.getWorksheet("Clasificación").getRows(2, 2)
    assert.deepEqual(rows.map((row) => [row.getCell(2).value, row.getCell(1).value]), [["idle", "SIN CAMBIOS"], ["new", "REVERTIR"]])
    assert.equal(book.getWorksheet("Comentarios").rowCount, 2)
    const otherSheet = book.getWorksheet("Archivos de otros usuarios")
    otherSheet.eachRow((row, number) => { if (number > 1 && row.getCell(7).value === "other") row.getCell(6).value = "DESVINCULAR" })
    await book.xlsx.writeFile(report)
    await assert.rejects(run(["--apply", report]), /CONFIRMAR_PRODUCCION/)
    await pool.query(`
      CREATE FUNCTION reject_test_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fallo sintético'; END $$;
      CREATE TRIGGER reject_test_delete BEFORE DELETE ON factura_eventos
      FOR EACH ROW EXECUTE FUNCTION reject_test_delete();
    `)
    await assert.rejects(run(["--apply", report], { CONFIRMAR_PRODUCCION: "si" }), /fallo sintético/)
    assert.equal((await pool.query(`SELECT "current_role" FROM invoice_records WHERE id='new'`)).rows[0].current_role, "Contabilidad")
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files")).rows[0].n, 5)
    await pool.query("DROP TRIGGER reject_test_delete ON factura_eventos")
    await run(["--apply", report], { CONFIRMAR_PRODUCCION: "si" })
    await run(["--apply", report], { CONFIRMAR_PRODUCCION: "si" })
    const invoices = (await pool.query(`SELECT id, "current_role", stage, area, workflow_state FROM invoice_records ORDER BY id`)).rows
    const changed = invoices.find((row) => row.id === "new")
    assert.equal(changed.current_role, "Radicador")
    assert.equal(changed.stage, "Nueva")
    assert.equal(changed.area, "")
    assert.equal(changed.workflow_state.causationDocument, undefined)
    assert.deepEqual(changed.workflow_state.comments, [])
    assert.equal(invoices.find((row) => row.id === "old").current_role, "Contabilidad")
    assert.deepEqual((await pool.query("SELECT id FROM invoice_files ORDER BY id")).rows.map((row) => row.id), ["idlefile", "keep", "original"])
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE tipo_evento='aprobacion'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE tipo_evento='comprobante_pago'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE tipo_evento IN ('radicacion','reporte_dian_cargado')")).rows[0].n, 2)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations")).rows[0].n, 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_batches")).rows[0].n, 1)
    assert.deepEqual((await pool.query("SELECT invoice_id FROM payment_batch_items")).rows, [{ invoice_id: "old" }])
    const cleanup = new ExcelJS.Workbook()
    await cleanup.xlsx.readFile(join(dir, "datos", "limpieza-sharepoint-2026-12-13.xlsx"))
    assert.equal(cleanup.getWorksheet("Rutas desvinculadas").rowCount, 3)
    assert.equal(cleanup.getWorksheet("Comentarios retirados").getCell("F2").value, "Prueba")
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await pool.end()
    await rm(dir, { recursive: true, force: true })
  }
})
