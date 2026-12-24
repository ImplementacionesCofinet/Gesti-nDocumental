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
let messagesByFolder = {
  inbox: [{ id: "message", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true }],
  junkemail: [],
}
const attachmentRequests = []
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
    uploadNewDocument: async (...args) => {
      uploaded.push(args)
      return { objectKey: args[0], filename: args[0].split("/").at(-1) }
    },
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
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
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
  INBOX_EXCLUDED_SENDERS: "auxiliar.contable@cofinet.com.au, segundo@example.test",
  OWN_COMPANY_NIT: "901.373.083-9",
})
globalThis.fetch = async (input) => {
  const url = String(input)
  if (url.includes("/mailFolders/inbox/")) {
    assert.ok(new URL(url).searchParams.get("$select").split(",").includes("from"))
    return Response.json({ value: messagesByFolder.inbox })
  }
  if (url.includes("/mailFolders/junkemail/")) return Response.json({ value: messagesByFolder.junkemail })
  if (url.includes("/attachments")) attachmentRequests.push(url)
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

test("excluye remitentes configurados en ambas carpetas antes de consultar adjuntos", async () => {
  const message = (id, from) => ({
    id, receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true, from,
  })
  messagesByFolder = {
    inbox: [
      message("excluido-entrada", { emailAddress: { address: "  AUXILIAR.CONTABLE@COFINET.COM.AU " } }),
      message("otro", { emailAddress: { address: "otro.auxiliar.contable@cofinet.com.au" } }),
    ],
    junkemail: [
      message("excluido-no-deseado", { emailAddress: { address: "segundo@example.test" } }),
      message("sin-remitente", null),
    ],
  }
  zipBytes = zipSync({ "documento.xml": strToU8(invoiceXml), "documento.pdf": strToU8("%PDF-1.4") })
  invoices.length = 0
  uploaded.length = 0
  ingestions.length = 0
  attachmentRequests.length = 0

  const response = await POST(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
  const result = await response.json()
  assert.equal(response.status, 200)
  assert.deepEqual(result.errors, [])
  assert.equal(result.scannedMessages, 4)
  assert.equal(result.processed, 2)
  assert.equal(result.excludedSenderMessages, 2)
  assert.equal(invoices.length, 2)
  assert.equal(uploaded.length, 4)
  assert.equal(ingestions.length, 2)
  assert.ok(attachmentRequests.some((url) => url.includes("/messages/otro/")))
  assert.ok(attachmentRequests.some((url) => url.includes("/messages/sin-remitente/")))
  assert.ok(attachmentRequests.every((url) => !url.includes("/messages/excluido-")))
})

test("omite el XML de NIT propio antes de crear factura o subir archivos", async () => {
  messagesByFolder = {
    inbox: [{ id: "venta-propia", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true, from: { emailAddress: { address: "otro@example.test" } } }],
    junkemail: [],
  }
  const ownXml = invoiceXml.replace("<CompanyID>1094728686</CompanyID>", "<CompanyID>901.373.083-9</CompanyID>")
  for (const withPdf of [true, false]) {
    zipBytes = zipSync({
      "documento.xml": strToU8(ownXml),
      ...(withPdf ? { "documento.pdf": strToU8("%PDF-1.4") } : {}),
    })
    invoices.length = 0
    uploaded.length = 0
    ingestions.length = 0
    const response = await POST(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
    const result = await response.json()
    assert.equal(response.status, 200)
    assert.equal(result.ownNitAttachments, 1)
    assert.equal(result.processed, 0)
    assert.deepEqual(result.errors, [])
    assert.equal(invoices.length, 0)
    assert.equal(uploaded.length, 0)
    assert.equal(ingestions[0].status, "skipped")
  }
})

test("rechaza la sincronización si falta el NIT propio", async () => {
  const ownNit = process.env.OWN_COMPANY_NIT
  delete process.env.OWN_COMPANY_NIT
  try {
    const response = await POST(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
    assert.equal(response.status, 503)
    assert.match((await response.json()).error, /OWN_COMPANY_NIT/)
  } finally {
    process.env.OWN_COMPANY_NIT = ownNit
  }
})

test.after(() => {
  process.env = oldEnv
})
