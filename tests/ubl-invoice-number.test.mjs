import assert from "node:assert/strict"
import { test } from "node:test"
import { parseUblInvoiceNumber } from "../lib/ubl-invoice-number.ts"
import { existingInvoiceFolder, invoiceStorageFolder } from "../lib/document-naming.js"

test("lee el ID directo de la factura, no los ID anidados anteriores", () => {
  for (const [raw, number, prefix, folio] of [
    ["FESP7548959", "FESP-7548959", "FESP", "7548959"],
    ["V-00123", "V-00123", "V", "00123"],
    ["FEDS123", "FEDS-123", "FEDS", "123"],
    ["EHPL-456", "EHPL-456", "EHPL", "456"],
  ]) {
    const xml = `<Invoice xmlns:ext="urn:ext" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><ext:UBLExtensions><cbc:ID>1</cbc:ID></ext:UBLExtensions><cbc:ID>${raw}</cbc:ID><InvoiceLine><cbc:ID>2</cbc:ID></InvoiceLine></Invoice>`
    assert.deepEqual(parseUblInvoiceNumber(xml), { number, prefix, folio })
  }
})

test("rechaza números directos ausentes o ambiguos", () => {
  assert.throws(() => parseUblInvoiceNumber("<Invoice><Line><ID>1</ID></Line></Invoice>"), /único/)
  assert.throws(() => parseUblInvoiceNumber("<Invoice><ID>A1</ID><ID>A2</ID></Invoice>"), /único/)
  assert.throws(() => parseUblInvoiceNumber('<Invoice xmlns:other="urn:other"><other:ID>A1</other:ID></Invoice>'), /único/)
  assert.throws(() => parseUblInvoiceNumber("<Invoice><ID>A1<Other>2</Other></ID></Invoice>"), /anidados/)
})

test("dos facturas con el mismo nombre reciben carpetas distintas", () => {
  const first = invoiceStorageFolder("2026-12-05_FESP-1_PROVEEDOR", "id-1")
  const second = invoiceStorageFolder("2026-12-05_FESP-1_PROVEEDOR", "id-2")
  assert.notEqual(first, second)
  assert.ok(first.endsWith("_id-1"))
  assert.ok(second.endsWith("_id-2"))
})

test("elige la carpeta activa antes que las rutas históricas", () => {
  const files = [
    { fileKind: "replaced_pdf", objectKey: "invoices/antigua/anterior.pdf" },
    { fileKind: "support", objectKey: "invoices/antigua/soporte.pdf" },
    { fileKind: "pdf", objectKey: "invoices/nueva/factura.pdf" },
  ]
  assert.equal(existingInvoiceFolder(files), "nueva")
})
