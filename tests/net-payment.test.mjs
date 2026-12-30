import assert from "node:assert/strict"
import test from "node:test"
import { parseNetAmountInput } from "../lib/net-payment.ts"

test("convierte pesos enteros con o sin separadores de miles", () => {
  for (const [input, expected] of [
    ["0", 0],
    ["000", 0],
    ["1545340", 1545340],
    ["1.545.340", 1545340],
    ["123.456", 123456],
    ["9.007.199.254.740.991", Number.MAX_SAFE_INTEGER],
  ]) {
    assert.equal(parseNetAmountInput(input), expected, input)
  }
})

test("rechaza formato ambiguo o inválido sin convertirlo", () => {
  for (const input of [
    "", " ", " 100", "100 ", "-1", "+1", "1,000", "1,5", "1.5",
    "12.34", "1234.567", "1.2345", "1..000", ".100", "100.",
    "1e3", "$1.000", "١٠٠", "9007199254740992", "9.007.199.254.740.992",
  ]) {
    assert.equal(parseNetAmountInput(input), null, input)
  }
})
