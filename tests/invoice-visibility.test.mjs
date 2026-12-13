import assert from "node:assert/strict"
import { test } from "node:test"

const { invoiceStartDate, isInvoiceReceivedOnOrAfterStartDate } = await import("../lib/invoice-visibility.ts")

test("el inicio es inclusivo para fechas locales y respeta el corte de medianoche de Colombia", () => {
  assert.equal(invoiceStartDate, "2026-12-01")
  assert.equal(isInvoiceReceivedOnOrAfterStartDate("2026-12-01"), true)
  assert.equal(isInvoiceReceivedOnOrAfterStartDate("2026-11-30"), false)
  assert.equal(isInvoiceReceivedOnOrAfterStartDate("2026-12-01T04:59:59Z"), false)
  assert.equal(isInvoiceReceivedOnOrAfterStartDate("2026-12-01T05:00:00Z"), true)
})

test("fechas de recepción inválidas no se muestran", () => {
  assert.equal(isInvoiceReceivedOnOrAfterStartDate("fecha inválida"), false)
})
