import { neon } from "@neondatabase/serverless";
import { invoiceEventTypes } from "../lib/invoice-event-types.ts";

const args = new Set(process.argv.slice(2).filter((arg) => arg !== "--"));
const unknownArgs = [...args].filter((arg) => arg !== "--dry-run" && arg !== "--apply");
if (unknownArgs.length > 0 || (args.has("--dry-run") && args.has("--apply"))) {
  throw new Error("Uso: pnpm events:backfill [--dry-run | --apply]");
}

const apply = args.has("--apply");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL no está configurada.");

const sql = neon(connectionString);
const columns = await sql`
  SELECT column_name, data_type
  FROM information_schema.columns
  WHERE table_schema = current_schema()
    AND table_name = 'invoice_records'
    AND column_name IN ('created_at', 'received_at')
`;
const columnTypes = new Map(columns.map((column) => [column.column_name, column.data_type]));
for (const name of ["created_at", "received_at"]) {
  if (!columnTypes.has(name)) {
    throw new Error(`No se encontró invoice_records.${name}; no se puede ejecutar el backfill.`);
  }
}

console.log(`Tipos detectados: created_at=${columnTypes.get("created_at")}, received_at=${columnTypes.get("received_at")}.`);
console.log("Los timestamps sin zona se interpretan como America/Bogota; los que tienen zona conservan su instante.");

const [pending] = await sql`
  SELECT count(*)::integer AS count
  FROM invoice_records AS invoice
  WHERE NOT EXISTS (
    SELECT 1
    FROM factura_eventos AS event
    WHERE event.factura_id = invoice.id
      AND event.tipo_evento = ${invoiceEventTypes.radication}
      AND event.origen = 'backfill'
  )
`;
console.log(`Eventos de radicación que se agregarían: ${pending.count}.`);

if (!apply) {
  console.log("Dry-run: no se insertó ningún evento. Usa --apply para ejecutar el backfill.");
  process.exit(0);
}

const inserted = await sql`
  INSERT INTO factura_eventos (
    factura_id,
    tipo_evento,
    estado_destino,
    bandeja_destino,
    fecha_hora,
    origen,
    metadata
  )
  SELECT
    invoice.id,
    ${invoiceEventTypes.radication},
    'Nueva',
    'Radicador',
    CASE
      WHEN invoice.created_at::text ~ '[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([zZ]|[+-][0-9]{2}(:?[0-9]{2})?)$'
        THEN invoice.created_at::text::timestamptz
      ELSE invoice.created_at::text::timestamp without time zone
        AT TIME ZONE 'America/Bogota'
    END,
    'backfill',
    jsonb_build_object(
      'created_at', invoice.created_at::text,
      'received_at', invoice.received_at::text,
      'actorName', 'No disponible en los datos históricos',
      'backfill_script', 'scripts/backfill-eventos.ts'
    )
  FROM invoice_records AS invoice
  WHERE NOT EXISTS (
    SELECT 1
    FROM factura_eventos AS event
    WHERE event.factura_id = invoice.id
      AND event.tipo_evento = ${invoiceEventTypes.radication}
      AND event.origen = 'backfill'
  )
  ON CONFLICT DO NOTHING
  RETURNING factura_id
`;
console.log(`Eventos de radicación insertados: ${inserted.length}.`);
