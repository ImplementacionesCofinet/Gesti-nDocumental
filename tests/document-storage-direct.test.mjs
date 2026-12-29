import assert from "node:assert/strict"
import { mock, test } from "node:test"

mock.module(new URL("../lib/microsoft-graph.ts", import.meta.url), {
  namedExports: { getMicrosoftGraphToken: async () => "test-token" },
})
process.env.SHAREPOINT_DRIVE_ID = "test-drive"
const { uploadNewDocument, renameInvoiceStorage, createExclusiveInvoiceFolder } = await import("../lib/document-storage.ts")

test("consulta nombres y usa PUT directo con el id del archivo al existir una colisión", async (context) => {
  const originalFetch = globalThis.fetch
  context.after(() => { globalThis.fetch = originalFetch })
  const files = new Map([["factura.pdf", "original"]])
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    const name = decodeURIComponent(url.replace(/:\/content$/, "").split("/").at(-1))
    assert.equal(options.headers.Authorization, "Bearer test-token")
    if (!options.method) return files.has(name) ? Response.json({ name }) : new Response(null, { status: 404 })
    assert.equal(options.method, "PUT")
    assert.ok(url.endsWith(":/content"))
    files.set(name, await options.body.text())
    return Response.json({ name }, { status: 201 })
  }
  const result = await uploadNewDocument("invoices/carpeta/factura.pdf", new TextEncoder().encode("nuevo"), "application/pdf", false, "archivo-id")
  assert.equal(result.filename, "factura-archivo-id.pdf")
  assert.equal(result.objectKey, "invoices/carpeta/factura-archivo-id.pdf")
  assert.equal(files.get("factura.pdf"), "original")
  assert.equal(files.get(result.filename), "nuevo")
})

test("no sube ante errores de consulta y sanitiza el código Graph", async (context) => {
  const originalFetch = globalThis.fetch
  context.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async () => Response.json({ error: { code: "accessDenied", message: "dato sensible" } }, { status: 403 })
  await assert.rejects(uploadNewDocument("invoices/carpeta/factura.pdf", new Uint8Array([1]), "application/pdf", false),
    (error) => error.operation === "comprobar_archivo" && error.graphCode === "accessDenied" && !error.message.includes("dato sensible"))
})

test("errores de PUT solo registran códigos Graph seguros", async (context) => {
  const originalFetch = globalThis.fetch
  context.after(() => { globalThis.fetch = originalFetch })
  const logs = []
  context.mock.method(console, "error", (...args) => logs.push(args))
  globalThis.fetch = async (input, options = {}) => !options.method
    ? new Response(null, { status: 404 })
    : Response.json({ error: { code: "token secreto\n", message: "dato sensible" } }, { status: 500 })
  await assert.rejects(uploadNewDocument("invoices/carpeta/factura.pdf", new Uint8Array([1]), "application/pdf", false),
    (error) => error.operation === "subir_archivo" && error.graphCode === undefined)
  assert.doesNotMatch(JSON.stringify(logs), /token secreto|dato sensible/)
  assert.match(JSON.stringify(logs), /no_disponible/)
})

test("renombra archivos activos sin mover la carpeta cuando se conserva su identidad", async (context) => {
  const originalFetch = globalThis.fetch
  context.after(() => { globalThis.fetch = originalFetch })
  const requests = []
  globalThis.fetch = async (input, options = {}) => {
    requests.push({ url: String(input), method: options.method, body: options.body })
    if (!options.method && String(input).includes("anterior.pdf")) return Response.json({ id: "pdf" })
    if (options.method === "PATCH") return Response.json({ id: "pdf" })
    throw new Error("Operación inesperada")
  }
  const result = await renameInvoiceStorage(
    [{ id: "pdf", filename: "anterior.pdf", fileKind: "pdf", objectKey: "invoices/nueva-id/anterior.pdf" }],
    "corregido",
    "nueva-id",
  )
  assert.deepEqual(result, [{ id: "pdf", filename: "corregido.pdf", objectKey: "invoices/nueva-id/corregido.pdf" }])
  assert.equal(requests.filter((request) => request.method === "PATCH").length, 1)
  assert.ok(requests.every((request) => request.url.includes("nueva-id")))
})

test("reserva una carpeta nueva y detiene un reintento si ya existe", async (context) => {
  const originalFetch = globalThis.fetch
  const originalFolder = process.env.SHAREPOINT_DOCUMENT_FOLDER
  process.env.SHAREPOINT_DOCUMENT_FOLDER = "base-prueba"
  context.after(() => {
    globalThis.fetch = originalFetch
    if (originalFolder === undefined) delete process.env.SHAREPOINT_DOCUMENT_FOLDER
    else process.env.SHAREPOINT_DOCUMENT_FOLDER = originalFolder
  })
  let created = false
  globalThis.fetch = async (input, options = {}) => {
    if (!options.method && String(input).includes("base-prueba")) return Response.json({ id: "padre" })
    if (options.method === "POST") {
      const body = JSON.parse(options.body)
      assert.equal(body["@microsoft.graph.conflictBehavior"], "fail")
      assert.equal(body.name, "reparacion-id")
      if (created) return Response.json({ error: { code: "nameAlreadyExists" } }, { status: 409 })
      created = true
      return Response.json({ id: "carpeta", name: body.name }, { status: 201 })
    }
    throw new Error("Operación inesperada")
  }
  await createExclusiveInvoiceFolder("reparacion-id")
  await assert.rejects(createExclusiveInvoiceFolder("reparacion-id"), (error) => error.status === 409)
})