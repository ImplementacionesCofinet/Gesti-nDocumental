import { mkdir } from "node:fs/promises";
import pg from "pg";
import ExcelJS from "exceljs";

const args = new Set(process.argv.slice(2).filter((arg) => arg !== "--"));
if ([...args].some((arg) => arg !== "--dry-run" && arg !== "--apply") ||
    (args.has("--dry-run") && args.has("--apply"))) {
  throw new Error("Uso: pnpm events:backfill [--dry-run | --apply]");
}
const apply = args.has("--apply");
if (apply && process.env.CONFIRMAR_PRODUCCION !== "si") {
  throw new Error("Para aplicar se requiere CONFIRMAR_PRODUCCION=si.");
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL no está configurada.");

const pool = new pg.Pool({ connectionString });
const client = await pool.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  const pending = await client.query(`
    SELECT i.id, i.number, i.supplier, i.received_at, i.created_at
    FROM invoice_records i
    WHERE CASE WHEN i.received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
      THEN i.received_at::date >= DATE '2026-12-01'
      ELSE i.received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
      AND NOT EXISTS (
        SELECT 1 FROM factura_eventos e WHERE e.factura_id = i.id AND e.tipo_evento = 'radicacion'
      )
    ORDER BY i.id FOR UPDATE OF i
  `);
  const before = Number((await client.query("SELECT count(*) AS n FROM factura_eventos WHERE tipo_evento = 'radicacion'")).rows[0].n);
  let inserted = 0;
  if (apply && pending.rowCount) {
    const result = await client.query(`
      INSERT INTO factura_eventos (factura_id, tipo_evento, estado_destino, bandeja_destino, fecha_hora, origen, metadata)
      SELECT i.id, 'radicacion', 'Nueva', 'Radicador',
        CASE WHEN i.created_at::text ~ '[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([zZ]|[+-][0-9]{2}(:?[0-9]{2})?)$'
          THEN i.created_at::text::timestamptz
          ELSE i.created_at::text::timestamp AT TIME ZONE 'America/Bogota' END,
        'backfill',
        jsonb_build_object('created_at', i.created_at, 'received_at', i.received_at,
          'actorName', 'No disponible en los datos históricos', 'backfill_script', 'scripts/backfill-eventos.ts')
      FROM invoice_records i
      WHERE i.id = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM factura_eventos e WHERE e.factura_id = i.id AND e.tipo_evento = 'radicacion')
      RETURNING factura_id
    `, [pending.rows.map((row) => row.id)]);
    inserted = result.rowCount ?? 0;
    if (inserted !== pending.rowCount) throw new Error("Las radicaciones cambiaron durante la operación; se aborta.");
  }
  const after = Number((await client.query("SELECT count(*) AS n FROM factura_eventos WHERE tipo_evento = 'radicacion'")).rows[0].n);
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Conteos");
  summary.addRows([["Modo", apply ? "apply" : "dry-run"], ["Radicaciones antes", before], ["Candidatas", pending.rowCount], ["Insertadas", inserted], ["Radicaciones después", after]]);
  const sheet = workbook.addWorksheet("Candidatas");
  sheet.addRow(["ID", "Número", "Proveedor", "Recepción", "Creación"]);
  for (const row of pending.rows) sheet.addRow([row.id, row.number, row.supplier, row.received_at, row.created_at]);
  await mkdir("datos", { recursive: true });
  const path = `datos/backfill-eventos-${Date.now()}.xlsx`;
  await workbook.xlsx.writeFile(path);
  if (apply) await client.query("COMMIT");
  else await client.query("ROLLBACK");
  console.log(`Radicaciones antes: ${before}; candidatas: ${pending.rowCount}; insertadas: ${inserted}; después: ${after}. Reporte: ${path}`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
