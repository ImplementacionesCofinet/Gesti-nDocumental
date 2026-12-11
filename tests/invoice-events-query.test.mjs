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
const { updateInvoiceWithEventQuery } = await import("../lib/invoice-events.ts")

test("la actualización y el evento se generan en una única sentencia con CTE", () => {
  const query = updateInvoiceWithEventQuery({
    set: { currentRole: "Legalizaciones", stage: "En revisión" },
    where: eq(invoiceRecords.id, "factura-prueba"),
    event: {
      type: "envio_legalizaciones",
      actor: { email: "radicador@example.test", name: "Radicador", role: "Radicador" },
      fromRole: "Radicador",
      toRole: "Legalizaciones",
    },
  }).toSQL()
  assert.match(query.sql, /^with "updated_invoice" as \(update "invoice_records"/i)
  assert.match(query.sql, /insert into "factura_eventos"/i)
  assert.match(query.sql, /from "updated_invoice"/i)
  assert.ok(query.params.includes("envio_legalizaciones"))
})
