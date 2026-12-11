import assert from "node:assert/strict"
import { test } from "node:test"
import { databaseErrorCode, isRolledBackDatabaseError } from "../lib/db-errors.ts"

test("solo elimina archivos cuando PostgreSQL confirma un fallo de la sentencia", () => {
  assert.equal(databaseErrorCode({ cause: { code: "23514" } }), "23514")
  assert.equal(isRolledBackDatabaseError({ cause: { code: "23514" } }), true)
  assert.equal(isRolledBackDatabaseError({ code: "40001" }), true)
  assert.equal(isRolledBackDatabaseError({ code: "40003" }), false)
  assert.equal(isRolledBackDatabaseError({ code: "ECONNRESET" }), false)
})
