import { mkdir } from "node:fs/promises";
import pg from "pg";
import ExcelJS from "exceljs";
import { downloadDocument } from "../lib/document-storage";
import { supplierNitFromXml } from "./reporte-informativo-xml";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.some((arg) => arg !== "--dry-run")) throw new Error("Uso: pnpm exec tsx scripts/reporte-informativo.ts [--dry-run]. Es de solo lectura.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL no está configurada.");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
let months;
let candidates;
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  months = (await client.query(`
    SELECT to_char(CASE WHEN received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
      THEN received_at::date::timestamp
      ELSE received_at::timestamptz AT TIME ZONE 'America/Bogota' END, 'YYYY-MM') AS mes, count(*)::int AS cantidad
    FROM invoice_records GROUP BY mes ORDER BY mes
  `)).rows;
  candidates = (await client.query(`
    SELECT i.id, i.number, i.supplier, i.supplier_nit, i.received_at,
      f.id AS file_id, f.object_key
    FROM invoice_records i
    LEFT JOIN invoice_files f ON f.invoice_id = i.id AND f.file_kind = 'xml'
    WHERE regexp_replace(regexp_replace(i.supplier_nit, '[.[:space:]]', '', 'g'), '-[0-9]$', '') ~ '^1[0-9]{8}$'
      AND CASE WHEN i.received_at ~ '^\\d{4}-\\d{2}-\\d{2}$'
        THEN i.received_at::date >= DATE '2026-12-01'
        ELSE i.received_at::timestamptz >= TIMESTAMPTZ '2026-12-01 00:00:00-05' END
    ORDER BY i.id, f.id
  `)).rows;
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}

const workbook = new ExcelJS.Workbook();
const monthly = workbook.addWorksheet("Recepción por mes");
monthly.addRow(["Mes Colombia", "Facturas"]);
for (const row of months) monthly.addRow([row.mes, row.cantidad]);
const nits = workbook.addWorksheet("NIT por verificar");
nits.addRow(["ID", "Número", "Proveedor", "NIT en aplicativo", "Recepción", "ID XML", "NIT en XML", "Resultado"]);
for (const row of candidates) {
  const xmlNit = row.object_key ? supplierNitFromXml(await (await downloadDocument(row.object_key)).text()) : "";
  nits.addRow([row.id, row.number, row.supplier, row.supplier_nit, row.received_at, row.file_id ?? "", xmlNit, row.object_key ? "XML leído" : "Sin XML"]);
}
await mkdir("datos", { recursive: true });
const path = `datos/reporte-informativo-${Date.now()}.xlsx`;
await workbook.xlsx.writeFile(path);
console.log(`Reporte: ${path}. Meses: ${months.length}; filas candidatas: ${candidates.length}. Solo lectura; no se modificó la base.`);
