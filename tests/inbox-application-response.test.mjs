import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { strToU8, zipSync } from "fflate"
import { inspectReceivedDocument } from "../lib/received-document-xml.ts"

const invoiceXml = `<Invoice><ID>FE-123</ID><IssueDate>2026-12-01</IssueDate>
  <AccountingSupplierParty><RegistrationName>Proveedor</RegistrationName><CompanyID>1094728686</CompanyID></AccountingSupplierParty>
  <AccountingCustomerParty><RegistrationName>Receptor</RegistrationName><CompanyID>901373083</CompanyID></AccountingCustomerParty>
  <InvoiceLine><Description>Servicio</Description></InvoiceLine></Invoice>`
const responseXml = `<ApplicationResponse><ID>acuse-1</ID></ApplicationResponse>`
const attachedXml = `<AttachedDocument><Description><![CDATA[${invoiceXml}]]></Description><Description><![CDATA[${responseXml}]]></Description></AttachedDocument>`

test("distingue raíz y documentos embebidos sin omitir facturas válidas", () => {
  assert.equal(inspectReceivedDocument(responseXml).kind, "applicationResponse")
  assert.equal(inspectReceivedDocument(`<AttachedDocument><Description><![CDATA[${responseXml}]]></Description></AttachedDocument>`).kind, "applicationResponse")
  assert.equal(inspectReceivedDocument(attachedXml).kind, "invoice")
  const escaped = invoiceXml.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  const result = inspectReceivedDocument(`<AttachedDocument><Description>${escaped}</Description><Description><![CDATA[${responseXml}]]></Description></AttachedDocument>`)
  assert.equal(result.kind, "invoice")
  assert.equal(result.invoiceXml, invoiceXml)
  assert.equal(inspectReceivedDocument(`<Invoice><Description>ApplicationResponse</Description></Invoice>`).kind, "invoice")
})

let zipBytes
const invoices = []
const uploaded = []
const ingestions = []
mock.module(new URL("../lib/api-auth.ts", import.meta.url), {
  namedExports: { requireApiUser: async () => ({ email: "radicador@example.test", name: "Radicador", role: "Radicador" }) },
})
mock.module(new URL("../lib/document-storage.ts", import.meta.url), {
  namedExports: {
    isDocumentStorageConfigured: () => true,
    uploadDocument: async (...args) => uploaded.push(args),
  },
})
mock.module(new URL("../lib/microsoft-graph.ts", import.meta.url), {
  namedExports: { getMicrosoftGraphToken: async () => "token-prueba" },
})
mock.module(new URL("../lib/invoice-events.ts", import.meta.url), {
  namedExports: {
    insertInvoiceWithEventQuery: async (values, event) => invoices.push({ values, event }),
    insertInvoiceFileWithEventQuery: async () => [],
    updateInvoiceWithEvent: async () => [],
  },
})
mock.module(new URL("../db/index.ts", import.meta.url), {
  namedExports: {
    getDb: () => ({
      select: () => ({
        from: () => ({
          where: () => {
            const result = Promise.resolve([])
            result.limit = async () => []
            return result
          },
        }),
      }),
      insert: () => ({ values: async (values) => ingestions.push(values) }),
    }),
  },
})

const oldEnv = { ...process.env }
Object.assign(process.env, {
  INVOICE_MAILBOX_ADDRESS: "buzon@example.test",
  GRAPH_TENANT_ID: "test",
  GRAPH_CLIENT_ID: "test",
  GRAPH_CLIENT_SECRET: "test",
  DATABASE_URL: "postgresql://test:test@localhost/test",
})
globalThis.fetch = async (input) => {
  const url = String(input)
  if (url.includes("/mailFolders/inbox/")) return Response.json({ value: [{ id: "message", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true }] })
  if (url.includes("/mailFolders/junkemail/")) return Response.json({ value: [] })
  if (url.includes("/attachments/attachment")) return Response.json({ id: "attachment", name: "archivo.zip", contentBytes: Buffer.from(zipBytes).toString("base64") })
  if (url.includes("/attachments?")) return Response.json({ value: [{ id: "attachment", name: "archivo.zip" }] })
  throw new Error(`Llamada de prueba inesperada: ${url}`)
}

const { POST } = await import("../app/api/inbox/sync/route.ts")

test("el buzón radica AttachedDocument con factura y validación DIAN, pero omite acuses", async () => {
  for (const [xml, expected] of [[attachedXml, "processed"], [responseXml, "skipped"]]) {
    zipBytes = zipSync({ "documento.xml": strToU8(xml), "documento.pdf": strToU8("%PDF-1.4") })
    invoices.length = 0
    uploaded.length = 0
    ingestions.length = 0
    const response = await POST(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
    const result = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(result.errors, [])
    assert.equal(result.processed, expected === "processed" ? 1 : 0)
    assert.equal(result.omittedApplicationResponses, expected === "skipped" ? 1 : 0)
    assert.equal(invoices.length, expected === "processed" ? 1 : 0)
    assert.equal(uploaded.length, expected === "processed" ? 2 : 0)
    assert.equal(ingestions.at(-1).status, expected)
    if (expected === "processed") {
      assert.equal(invoices[0].values.documentType, "Factura electrónica")
      assert.equal(invoices[0].values.supplierNit, "1094728686")
      assert.equal(invoices[0].event.type, "radicacion")
    }
  }
})

test.after(() => {
  process.env = oldEnv
})
