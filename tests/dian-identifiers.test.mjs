import assert from "node:assert/strict"
import test from "node:test"
import { isApplicationResponse, isSupportedDianDocument, matchDianFilename, normalizeNit, parseDianFilename } from "../lib/dian-identifiers.ts"

const row = (supplierNit, prefix, folio, cufe = "") => ({ supplierNit, prefix, folio, cufe })

test("normaliza NIT y cédulas sin truncar dígitos consecutivos", () => {
  for (const [input, expected] of [
    ["900123456", "900123456"], ["900.123.456-1", "900123456"],
    ["12.345.678", "12345678"], ["1094728686", "1094728686"],
    ["1004826679", "1004826679"], ["1023014689", "1023014689"],
  ]) assert.equal(normalizeNit(input), expected)
})

test("interpreta CUFE y formatos por segmentos, incluido SIN_PREFIJO", () => {
  assert.deepEqual(parseDianFilename("AbC123.PDF"), { kind: "cufe", cufe: "ABC123" })
  assert.deepEqual(parseDianFilename("900.123.456-1_1234.pdf"), {
    kind: "document", nit: "900123456", folio: "1234", prefix: "", withoutPrefix: true,
  })
  assert.deepEqual(parseDianFilename("900123456_fe_1234.PDF"), {
    kind: "document", nit: "900123456", prefix: "FE", folio: "1234", withoutPrefix: false,
  })
  assert.deepEqual(parseDianFilename("900123456_sin_prefijo_1234.pdf"), {
    kind: "document", nit: "900123456", prefix: "", folio: "1234", withoutPrefix: true,
  })
  assert.equal(parseDianFilename("900123456__1234.pdf"), null)
  assert.equal(parseDianFilename("900123456_FE_123_456.pdf"), null)
})

test("resuelve coincidencias únicas sin mezclar cédulas de diez dígitos", () => {
  const rows = [row("1094728686", "", "123", "abcDEF"), row("109472868", "", "123", "other")]
  assert.equal(matchDianFilename("abcdef.pdf", rows, []).row, rows[0])
  assert.equal(matchDianFilename("1094728686_123.pdf", rows, []).row, rows[0])
  assert.equal(matchDianFilename("109472868_123.pdf", rows, []).row, rows[1])
  assert.equal(matchDianFilename("1094728686_SIN_PREFIJO_123.pdf", rows, []).row, rows[0])
  const prefixed = row("900123456", "FE", "1234")
  assert.equal(matchDianFilename("900.123.456-1_FE_1234.pdf", [prefixed], []).row, prefixed)
  assert.equal(matchDianFilename("900123456-FE-1234.pdf", [prefixed], []).row, prefixed)
})

test("rechaza coincidencias ambiguas y sugiere prefijo solo si existe uno", () => {
  const prefixed = row("900123456", "FE", "1234")
  assert.match(matchDianFilename("900123456_1234.pdf", [prefixed], []).message, /¿Quisiste decir 900123456_FE_1234\?/)
  assert.doesNotMatch(matchDianFilename("900123456_1234.pdf", [prefixed, row("900123456", "FV", "1234")], []).message, /Quisiste/)
  assert.match(matchDianFilename("900123456_1234.pdf", [row("900123456", "", "1234"), row("900123456", "", "1234")], []).message, /más de un faltante/)
  assert.equal(matchDianFilename("otro.pdf", [prefixed], []).kind, "error")
})

test("omite Application response sin alterar notas y documentos equivalentes", () => {
  for (const type of ["Application response", "APPLICATION RESPONSE", "ApplicationResponse"]) {
    assert.equal(isApplicationResponse(type), true)
  }
  for (const type of ["Nota crédito", "Nota débito", "Documento equivalente", "Factura electrónica"]) {
    assert.equal(isApplicationResponse(type), false)
    assert.equal(isSupportedDianDocument(type), true)
  }
  const response = row("900123456", "FE", "1234", "abcd")
  assert.equal(matchDianFilename("abcd.pdf", [], [response]).kind, "omitted")
  assert.equal(matchDianFilename("900123456_FE_1234.pdf", [], [response]).kind, "omitted")
  assert.match(matchDianFilename("900123456_FE_1234.pdf", [response], [response]).message, /factura y un Application response/)
})
