import assert from "node:assert/strict"
import test from "node:test"
import { legalizationOrigin } from "../lib/legalization-routing.ts"

test("determina la última bandeja de origen de Legalizaciones", () => {
  const entry = "2026-12-11T00:00:00.000Z"
  for (const role of ["Radicador", "Contabilidad"]) {
    assert.equal(legalizationOrigin([{ role, endedAt: entry }, { role: "Legalizaciones", startedAt: entry }]), role)
  }
  assert.equal(legalizationOrigin([{ role: "Aprobador", endedAt: entry }, { role: "Legalizaciones", startedAt: entry }]), null)
  assert.equal(legalizationOrigin([{ role: "Radicador", endedAt: "otra" }, { role: "Legalizaciones", startedAt: entry }]), null)
  assert.equal(legalizationOrigin([{ role: "Radicador", endedAt: entry }, { role: "Legalizaciones", startedAt: entry, endedAt: entry }]), null)
  assert.equal(legalizationOrigin(null), null)
})
