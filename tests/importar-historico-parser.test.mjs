import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import ExcelJS from "exceljs"
import { groupHistoricalRows, identityKey, parseReferences, readHistoricalWorkbook } from "../scripts/importar-historico-parser.mjs"

test("lee encabezados sin desplazar columnas vacías y conserva filas incompletas y duplicadas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "historico-test-"))
  try {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("REPORTE DIAN DIC")
    sheet.addRow(["Folio", "Fra Abr", "Fecha Emision", "Fecha Recepción", "NIT", "TERCEROS", "Total", "Area", "Nombre aprobador", "ESTADO", "Cbte", "OBSERVACIONES", null, "FORMA DE PAGO"])
    sheet.addRow([12, "AB", new Date("2026-12-01T00:00:00Z"), null, "123456789", "Ejemplo sintético", 100, "Área prueba", "", "APROBADO", "CF 4 OK", "Observación"])
    sheet.addRow([12, "AB", null, null, "123456789", "Ejemplo sintético", 100, "Área prueba", "", "APROBADO", "OE 5", "Otra"])
    sheet.addRow(["", "", null, null, "123456789", "CUENTA DE COBRO SINTÉTICA", 200, "", "", "PENDIENTE"])
    sheet.addRow(["", "", null, null, "", "", "", "", "", ""])
    sheet.addRow([13, "AB", null, null, "123456789", "Ejemplo sintético", 100])
    const path = join(dir, "test.xlsx")
    await workbook.xlsx.writeFile(path)
    const { rows } = await readHistoricalWorkbook(path)
    assert.equal(rows[0].issueDate, "2026-12-01")
    assert.equal(rows[0].key, rows[1].key)
    assert.equal(rows[0].observation, "Observación")
    assert.equal(rows[2].key, "cuenta|123456789|200")
    assert.equal(rows[3].empty, true)
    assert.equal(rows[4].state, "")
    const { groups, incomplete } = groupHistoricalRows(rows)
    const duplicate = groups.find((group) => group.entries.length === 2)
    assert.deepEqual(duplicate.observations, ["Observación", "Otra"])
    assert.equal(duplicate.conflict, false)
    assert.equal(incomplete.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("interpreta referencias combinadas conservando texto original y restos desconocidos", () => {
  assert.deepEqual(parseReferences("cp12 OE 34"), {
    original: "cp12 OE 34",
    references: [{ normalized: "CP-12", kind: "referencia" }, { normalized: "OE-34", kind: "adicional" }],
    unrecognized: "",
  })
  assert.equal(parseReferences("CF 5 ok").references[0].normalized, "CF-5")
  assert.equal(parseReferences("OTRO 123").unrecognized, "OTRO 123")
  assert.equal(identityKey({ nit: "123-4", folio: "", supplier: "CUENTA DE COBRO", total: "0" }), "cuenta|123|0")
})

test("duplicados con decisiones o áreas incompatibles se marcan como conflicto", () => {
  const make = (state, area, observation) => ({
    key: "factura|123|AB|1", nit: "123", state, area, observation, empty: false,
  })
  assert.equal(groupHistoricalRows([make("APROBADO", "A", "A"), make("PENDIENTE", "A", "Detalle")]).groups[0].conflict, true)
  const group = groupHistoricalRows([make("APROBADO", "A", "A"), make("APROBADO", "B", "Detalle")]).groups[0]
  assert.equal(group.conflict, true)
  assert.deepEqual(group.observations, ["Detalle"])
})

test("valida el parser con el Excel real sin copiar datos a fixtures", {
  skip: !process.env.HISTORICO_REAL_PATH && "Configura HISTORICO_REAL_PATH para leer el archivo local.",
}, async () => {
  const { rows } = await readHistoricalWorkbook(process.env.HISTORICO_REAL_PATH)
  const counts = new Map()
  for (const row of rows) if (row.key) counts.set(row.key, (counts.get(row.key) ?? 0) + 1)
  assert.ok(rows.some((row) => row.empty))
  assert.ok(rows.some((row) => !row.empty && !row.state))
  assert.ok([...counts.values()].some((count) => count > 1))
  assert.ok(rows.some((row) => row.key?.startsWith("cuenta|")))
  assert.ok(rows.some((row) => row.references.references.some((reference) => reference.kind === "referencia")))
  assert.ok(rows.some((row) => row.references.references.some((reference) => reference.kind === "adicional")))
  assert.ok(rows.some((row) => row.references.references.length > 1))
  assert.ok(rows.some((row) => row.references.unrecognized))
})
