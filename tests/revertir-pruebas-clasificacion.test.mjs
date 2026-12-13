import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyInvoice } from "../scripts/revertir-pruebas-clasificacion.mjs"

const invoice = {
  id: "sintetica", history: "[]", workflow_state: {}, current_role: "Radicador",
  stage: "Nueva", source_attachment_id: "original",
}
const file = (id) => ({ id, filename: `${id}.pdf`, object_key: `${id}.pdf` })

test("ignora eventos automáticos en una factura nueva", () => {
  const events = [
    { tipo_evento: "radicacion", usuario_id: "otro@example.test", metadata: { fileId: "original" } },
    { tipo_evento: "reporte_dian_cargado", metadata: {} },
    { tipo_evento: "documento_cargado", rol: "Sistema", metadata: { filename: "original.pdf", source: "correo" } },
  ]
  assert.equal(classifyInvoice(invoice, events, [file("original")]).classification, "SIN CAMBIOS")
})

test("selecciona todo estado movido o con comentarios sin importar autor", () => {
  assert.equal(classifyInvoice({ ...invoice, current_role: "Contabilidad", stage: "En revisión" }, [], []).classification, "REVERTIR")
  assert.equal(classifyInvoice({ ...invoice, workflow_state: { comments: [{ author: "Otra persona", text: "Prueba" }] } }, [], []).classification, "REVERTIR")
})

test("identifica archivos propios y ajenos, conservando originales", () => {
  const files = [file("original"), file("juan"), file("otro")]
  const events = [
    { tipo_evento: "radicacion", metadata: { fileId: "original" } },
    { tipo_evento: "documento_cargado", usuario_id: "juan.garcia@cofinet.com.au", metadata: { fileId: "juan" } },
    { tipo_evento: "documento_cargado", usuario_id: "otra@example.test", metadata: { fileId: "otro" } },
  ]
  const result = classifyInvoice(invoice, events, files)
  assert.equal(result.classification, "REVERTIR")
  assert.deepEqual(result.ownFiles.map(({ file }) => file.id), ["juan"])
  assert.deepEqual(result.otherFiles.map(({ file }) => file.id), ["otro"])
  assert.equal(classifyInvoice(invoice, [events[2]], [file("otro")]).classification, "REVERTIR")
  const withHistory = { ...invoice, history: JSON.stringify(["2026-12-01T10:00:00Z · Otra Persona (Contabilidad) cargó otro.pdf"]) }
  assert.equal(classifyInvoice(withHistory, [events[2]], [file("otro")]).otherFiles[0].actor, "otra@example.test")
})
