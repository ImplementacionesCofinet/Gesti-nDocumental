import assert from "node:assert/strict"
import { mock, test } from "node:test"

mock.module(new URL("../lib/microsoft-graph.ts", import.meta.url), {
  namedExports: { getMicrosoftGraphToken: async () => "test-token" },
})

const originalFetch = globalThis.fetch
const originalDrive = process.env.SHAREPOINT_DRIVE_ID
process.env.SHAREPOINT_DRIVE_ID = "test-drive"
const { uploadNewDocument } = await import("../lib/document-storage.ts")

test("una colisión en SharePoint conserva el archivo y registra un nombre único", async () => {
  const files = new Map([["factura.xml", "original"]])
  const sessions = new Map()
  let sessionId = 0
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    if (url.includes("/root:/") && !options.method) return Response.json({ id: "folder-id" })
    if (url.endsWith(":/createUploadSession")) {
      const body = JSON.parse(options.body)
      assert.equal(body.item["@microsoft.graph.conflictBehavior"], "fail")
      const id = String(++sessionId)
      sessions.set(id, body.item.name)
      return Response.json({ uploadUrl: `https://upload.example.test/${id}` })
    }
    if (url.startsWith("https://upload.example.test/")) {
      assert.equal(options.headers.Authorization, undefined)
      const name = sessions.get(url.split("/").at(-1))
      if (files.has(name)) return Response.json({ error: { code: "nameAlreadyExists" } }, { status: 409 })
      files.set(name, await options.body.text())
      return Response.json({ name }, { status: 201 })
    }
    throw new Error(`Llamada no prevista: ${url}`)
  }
  try {
    const stored = await uploadNewDocument("invoices/carpeta/factura.xml", new TextEncoder().encode("nuevo"), "application/xml", false)
    assert.equal(files.get("factura.xml"), "original")
    assert.match(stored.filename, /^factura-[0-9a-f-]+\.xml$/)
    assert.equal(stored.objectKey, `invoices/carpeta/${stored.filename}`)
    assert.equal(files.get(stored.filename), "nuevo")
    const [first, second] = await Promise.all([
      uploadNewDocument("invoices/carpeta/factura.xml", new TextEncoder().encode("primero"), "application/xml", false),
      uploadNewDocument("invoices/carpeta/factura.xml", new TextEncoder().encode("segundo"), "application/xml", false),
    ])
    assert.notEqual(first.filename, second.filename)
    assert.equal(files.get(first.filename), "primero")
    assert.equal(files.get(second.filename), "segundo")
    assert.equal(files.get("factura.xml"), "original")
  } finally {
    globalThis.fetch = originalFetch
    if (originalDrive === undefined) delete process.env.SHAREPOINT_DRIVE_ID
    else process.env.SHAREPOINT_DRIVE_ID = originalDrive
  }
})
