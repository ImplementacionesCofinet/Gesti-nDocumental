import assert from "node:assert/strict"
import { test } from "node:test"
import { strToU8, zipSync } from "fflate"
import { extractRecoveryArchive, matchesRecoveryArchive } from "../lib/inbox-recovery-archive.ts"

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

test("busca CUFE completo y NIT emisor sin confundir el NIT del receptor", () => {
  const invoice = `<Invoice><UUID>${cufe}</UUID><AccountingSupplierParty><Party><PartyTaxScheme><CompanyID>900.123-4</CompanyID></PartyTaxScheme></Party></AccountingSupplierParty><AccountingCustomerParty><Party><CompanyID>999999</CompanyID></Party></AccountingCustomerParty></Invoice>`
  const candidate = archive({ "factura.xml": strToU8(invoice) })
  assert.equal(matchesRecoveryArchive(candidate, cufe.toUpperCase(), "900123"), true)
  const attached = `<AttachedDocument><Description><![CDATA[${invoice}]]></Description></AttachedDocument>`
  assert.equal(matchesRecoveryArchive(archive({ "factura.xml": strToU8(attached) }), cufe, "900123"), true)
  assert.equal(matchesRecoveryArchive(candidate, cufe, "999999"), false)
  assert.equal(matchesRecoveryArchive(candidate, "b".repeat(96), "900123"), false)
  assert.throws(() => matchesRecoveryArchive(archive(), cufe, "900123"), /NIT/)
  const ambiguous = invoice.replace("</PartyTaxScheme>", "<CompanyID>800000</CompanyID></PartyTaxScheme>")
  assert.throws(() => matchesRecoveryArchive(archive({ "factura.xml": strToU8(ambiguous) }), cufe, "900123"), /inequívoco/)
})