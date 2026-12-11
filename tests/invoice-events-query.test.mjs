import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { neon } from "@neondatabase/serverless"
import { drizzle } from "drizzle-orm/neon-http"
import { eq } from "drizzle-orm"
import { invoiceRecords } from "../db/schema.ts"

const db = drizzle(neon("postgresql://test:test@localhost/test"))
mock.module(new URL("../db/index.ts", import.meta.url), {
  namedExports: { getDb: () => db },
})
const { updateInvoiceWithEventQuery, insertInvoiceWithEventQuery, insertInvoiceFileWithEventQuery } = await import("../lib/invoice-events.ts")

const event = {
  type: "envio_legalizaciones",
  actor: { email: "radicador@example.test", name: "Radicador", role: "Radicador" },
  fromRole: "Radicador",
  toRole: "Legalizaciones",
}

function assertEventSelect(query, source) {
  assert.match(query.sql, /insert into "factura_eventos" \("id", "factura_id", "tipo_evento"/i)
  assert.match(query.sql, new RegExp(`SELECT\\s+gen_random_uuid\\(\\),\\s+"${source}"\\."id"`, "i"))
}

test("la actualización y el evento se generan en una única sentencia con CTE", () => {
  const query = updateInvoiceWithEventQuery({
    set: { currentRole: "Legalizaciones", stage: "En revisión" },
    where: eq(invoiceRecords.id, "factura-prueba"),
    event,
  }).toSQL()
  assert.match(query.sql, /^with "updated_invoice" as \(update "invoice_records"/i)
  assert.match(query.sql, /insert into "factura_eventos"/i)
  assert.match(query.sql, /from "updated_invoice"/i)
  assert.ok(query.params.includes("envio_legalizaciones"))
  assertEventSelect(query, "updated_invoice")
})

test("las inserciones de factura y archivo generan identificador para el evento", () => {
  const invoiceQuery = insertInvoiceWithEventQuery({
    id: "factura-prueba", sourceKey: "fuente", number: "1", folio: "1", supplier: "Proveedor",
    receivedAt: "2026-01-01", recipientName: "Receptor", recipientNit: "123",
    mailbox: "buzon", sourceMessageId: "mensaje", sourceAttachmentId: "adjunto",
  }, event).toSQL()
  assertEventSelect(invoiceQuery, "inserted_invoice")

  const fileQuery = insertInvoiceFileWithEventQuery({
    id: "archivo-prueba", invoiceId: "factura-prueba", filename: "factura.pdf",
    fileKind: "pdf", contentType: "application/pdf", objectKey: "archivo", size: 1,
  }, event).toSQL()
  assert.match(fileQuery.sql, /SELECT\s+gen_random_uuid\(\),\s+"inserted_file"\."invoice_id"/i)
  assert.match(fileQuery.sql, /jsonb_build_object\('fileId', "inserted_file"\."id"\)/i)
})
