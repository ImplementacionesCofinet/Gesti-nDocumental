import assert from "node:assert/strict"
import { test } from "node:test"
import { strToU8, zipSync } from "fflate"
import { searchRecoveryMail } from "../lib/inbox-repair-search.ts"

const cufe = "a".repeat(96)
const input = { mailbox: "buzon@example.test", receivedAt: Date.parse("2026-12-05T12:00:00Z"), cufe, supplierNit: "900.123-4", token: "test" }
const message = (id, receivedDateTime = "2026-12-05T12:00:00Z") => ({ id, receivedDateTime, subject: `asunto ${id}`, hasAttachments: true })
const zip = (uuid = cufe, nit = "900123") => Buffer.from(zipSync({
  "factura.xml": strToU8(`<Invoice><ID>FESP-123</ID><UUID>${uuid}</UUID><AccountingSupplierParty><Party><CompanyID>${nit}</CompanyID></Party></AccountingSupplierParty></Invoice>`),
  "factura.pdf": strToU8("%PDF-1.4"),
})).toString("base64")

test("busca todas las páginas y comprueba fecha, CUFE y NIT", async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (value) => {
    const url = new URL(String(value))
    calls.push(url)
    if (url.pathname.endsWith("/messages")) {
      if (url.searchParams.has("pagina")) return Response.json({ value: [message("dentro")] })
      url.searchParams.set("pagina", "2")
      return Response.json({ value: [message("fuera", "2026-12-08T12:00:01Z")], "@odata.nextLink": url.href })
    }
    if (url.pathname.endsWith("/attachments")) {
      if (url.searchParams.has("pagina")) return Response.json({ value: [{ id: "bueno", name: "bueno.zip" }] })
      url.searchParams.set("pagina", "2")
      return Response.json({ value: [{ id: "otro", name: "otro.zip" }], "@odata.nextLink": url.href })
    }
    if (url.pathname.endsWith("/otro")) return Response.json({ name: "otro.zip", contentBytes: zip(cufe, "900999") })
    if (url.pathname.endsWith("/bueno")) return Response.json({ name: "bueno.zip", contentBytes: zip() })
    throw new Error("Solicitud inesperada")
  }
  try {
    const found = await searchRecoveryMail(input)
    assert.deepEqual({ messageId: found.messageId, attachmentId: found.attachmentId, fecha: found.fecha, asunto: found.asunto, adjunto: found.adjunto },
      { messageId: "dentro", attachmentId: "bueno", fecha: "2026-12-05T12:00:00Z", asunto: "asunto dentro", adjunto: "bueno.zip" })
    assert.ok(!calls.some((url) => url.pathname.includes("/fuera/")))
    assert.match(calls[0].searchParams.get("$filter"), /2026-12-03T12:00:00.000Z.*2026-12-07T12:00:00.000Z/)
  } finally { globalThis.fetch = original }
})

test("omite cero coincidencias, coincidencias múltiples y búsquedas incompletas", async () => {
  const original = globalThis.fetch
  let mode = "none"
  globalThis.fetch = async (value) => {
    const url = new URL(String(value))
    if (url.pathname.endsWith("/messages")) {
      if (mode === "unsafe") return Response.json({ value: [], "@odata.nextLink": "https://otro.example/messages" })
      if (mode === "loop") return Response.json({ value: [], "@odata.nextLink": url.href })
      if (mode === "incomplete") return Response.json({ value: [], "@odata.nextLink": "" })
      return Response.json({ value: [message("m")] })
    }
    if (url.pathname.endsWith("/attachments")) {
      if (mode === "large") return Response.json({ value: [{ id: "a", name: "a.zip", size: 30 * 1024 * 1024 }] })
      return Response.json({ value: mode === "multiple" ? [{ id: "a", name: "a.zip" }, { id: "b", name: "b.zip" }] : [{ id: "a", name: "a.zip" }] })
    }
    const name = url.pathname.endsWith("/b") ? "b.zip" : "a.zip"
    return Response.json({ name, contentBytes: mode === "broken" ? Buffer.from("no es zip").toString("base64") : zip(mode === "none" ? "b".repeat(96) : cufe) })
  }
  try {
    for (const [scenario, error] of [["none", /No se encontró/], ["multiple", /múltiples/], ["unsafe", /paginación inválido/], ["loop", /paginación inválido/], ["incomplete", /incompleta/], ["large", /límite/], ["broken", /./]]) {
      mode = scenario
      await assert.rejects(searchRecoveryMail(input), error)
    }
    await assert.rejects(searchRecoveryMail({ ...input, supplierNit: "" }), /NIT/)
  } finally { globalThis.fetch = original }
})
