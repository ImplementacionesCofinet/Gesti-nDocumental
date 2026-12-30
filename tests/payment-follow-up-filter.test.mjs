import assert from "node:assert/strict"
import { test } from "node:test"
import { matchesCausationFilter, matchesPaymentFollowUp } from "../lib/payment-follow-up-filter.ts"

test("seguimiento busca proveedor, factura, lote y causación y filtra lotes propios", () => {
  const invoice = {
    supplier: "Proveedor Norte", number: "FE-123", paymentBatchId: "lote-456",
    causationDocument: "CP-789", paymentBatchCreatedBy: "PAGOS@example.test",
  }
  for (const search of ["proveedor", "fe-123", "LOTE-456", "cp-789", ""]) {
    assert.equal(matchesPaymentFollowUp(invoice, search, false, ""), true)
  }
  assert.equal(matchesPaymentFollowUp(invoice, "no existe", false, ""), false)
  assert.equal(matchesPaymentFollowUp(invoice, "", true, "pagos@example.test"), true)
  assert.equal(matchesPaymentFollowUp(invoice, "", true, "otro@example.test"), false)
  assert.equal(matchesPaymentFollowUp(invoice, "", true, ""), false)
})

test("el filtro de causación distingue valores ausentes, vacíos y presentes", () => {
  for (const value of [undefined, "", "  "]) {
    assert.equal(matchesCausationFilter(value, "all"), true)
    assert.equal(matchesCausationFilter(value, "missing"), true)
    assert.equal(matchesCausationFilter(value, "present"), false)
  }
  assert.equal(matchesCausationFilter("CP-123", "present"), true)
  assert.equal(matchesCausationFilter("CP-123", "missing"), false)
})
