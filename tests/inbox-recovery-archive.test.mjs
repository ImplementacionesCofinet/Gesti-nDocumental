import assert from "node:assert/strict"
import { test } from "node:test"
import { strToU8, zipSync } from "fflate"
import { extractRecoveryArchive } from "../lib/inbox-recovery-archive.ts"

const cufe = "a".repeat(96)
const xml = `<Invoice><UUID>${cufe}</UUID><IssueDate>2026-12-23</IssueDate></Invoice>`
const archive = (contents = {}) => zipSync({ "factura.pdf": strToU8("%PDF-1.4"), "factura.xml": strToU8(xml), ...contents })

test("extrae factura y PDF coincidentes e ignora acuses", () => {
  const result = extractRecoveryArchive(archive({ "acuse.xml": strToU8("<ApplicationResponse/>") }), cufe.toUpperCase())
  assert.equal(result.pdf.name, "factura.pdf")
  assert.equal(result.xml.name, "factura.xml")
  assert.equal(result.issueDate, "2026-12-23")
})

test("omite CUFE ausente o distinto y archivos ambiguos", () => {
  assert.throws(() => extractRecoveryArchive(archive(), null), /CUFE/)
  assert.throws(() => extractRecoveryArchive(archive(), "b".repeat(96)), /CUFE/)
  assert.throws(() => extractRecoveryArchive(archive({ "otro.pdf": strToU8("%PDF-") }), cufe), /PDF/)
  assert.throws(() => extractRecoveryArchive(archive({ "otro.xml": strToU8(xml) }), cufe), /exactamente una/)
  assert.throws(() => extractRecoveryArchive(strToU8("no es ZIP"), cufe))
})

test("rechaza archivos XML no reconocidos, PDF inválidos y ZIP con demasiadas entradas", () => {
  assert.throws(() => extractRecoveryArchive(archive({ "desconocido.xml": strToU8("<Desconocido/>") }), cufe), /XML/)
  assert.throws(() => extractRecoveryArchive(archive({ "factura.pdf": strToU8("no es PDF") }), cufe), /PDF/)
  const many = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`archivo-${index}.txt`, strToU8("x")]))
  assert.throws(() => extractRecoveryArchive(archive(many), cufe), /límites/)
})

test("recupera AttachedDocument con factura embebida", () => {
  const attached = `<AttachedDocument><Description><![CDATA[${xml}]]></Description></AttachedDocument>`
  assert.equal(extractRecoveryArchive(archive({ "factura.xml": strToU8(attached) }), cufe).issueDate, "2026-12-23")
})