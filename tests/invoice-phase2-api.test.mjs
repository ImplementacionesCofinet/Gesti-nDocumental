import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { DrizzleQueryError } from "drizzle-orm"

let actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
let assignedRoles = ["Radicador"]
let invoice
let saved
let failEvent = false

mock.module(new URL("../lib/api-auth.ts", import.meta.url), {
  namedExports: { requireApiUser: async () => actor },
})
mock.module(new URL("../lib/app-users.ts", import.meta.url), {
  namedExports: {
    rolesForEmail: async () => assignedRoles,
    areasForEmail: async () => [],
    approverEmailsForArea: async () => [],
    environmentRoleAssignments: () => ({}),
    fixedAdminEmail: () => "admin@example.test",
    isAssignedToApproverGroup: () => false,
  },
})
mock.module(new URL("../db/index.ts", import.meta.url), {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [invoice] }) }) }),
    }),
  },
})
mock.module(new URL("../lib/invoice-events.ts", import.meta.url), {
  namedExports: {
    updateInvoiceWithEvent: async (change) => {
      if (failEvent instanceof Error) throw failEvent
      if (failEvent) throw new Error("Falló la bitácora")
      saved = change
      return [{ invoiceId: invoice.id }]
    },
  },
})

const { PATCH } = await import("../app/api/invoices/[invoiceId]/route.ts")

function reset(role = "Radicador") {
  actor = { email: "usuario@example.test", name: "Usuario", role }
  assignedRoles = [role]
  saved = null
  failEvent = false
  invoice = {
    id: "factura-prueba", stage: "Nueva", currentRole: role, assignedTo: null,
    area: "", costCenter: "", recipientNit: "901373083", documentType: "Factura electrónica",
    supplierNit: "900123456", prefix: "", folio: "123", cufe: null,
    workflowState: {}, history: "[]", updatedAt: "2026-01-01", receivedAt: "2026-01-01",
  }
}

async function patch(updates) {
  return PATCH(new Request("http://localhost/api/invoices/factura-prueba", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ updates }),
  }), { params: Promise.resolve({ invoiceId: invoice.id }) })
}

test("Radicador envía a la bandeja de Legalizaciones con evento transaccional", async () => {
  reset()
  const response = await patch({ currentRole: "Legalizaciones", stage: "En revisión", lastMovement: "Enviada" })
  assert.equal(response.status, 200)
  assert.equal(saved.set.currentRole, "Legalizaciones")
  assert.equal(saved.set.stage, "En revisión")
  assert.equal(saved.event.type, "envio_legalizaciones")
  assert.equal(saved.event.fromRole, "Radicador")
  assert.equal(saved.event.toRole, "Legalizaciones")
})

test("el backend rechaza rol revocado, NIT incorrecto y estado incorrecto", async () => {
  reset()
  assignedRoles = []
  assert.equal((await patch({ currentRole: "Legalizaciones", stage: "En revisión" })).status, 403)
  assert.equal(saved, null)
  assignedRoles = ["Radicador"]
  invoice.recipientNit = "9013730839"
  assert.equal((await patch({ currentRole: "Legalizaciones", stage: "En revisión" })).status, 400)
  invoice.recipientNit = "901373083"
  assert.equal((await patch({ currentRole: "Legalizaciones", stage: "Archivada" })).status, 400)
  assert.equal(saved, null)
})

test("Legalizaciones devuelve al origen y registra motivo y evento", async () => {
  for (const [origin, stage] of [["Radicador", "Devuelta"], ["Contabilidad", "En revisión"]]) {
    reset("Legalizaciones")
    invoice.stage = "En revisión"
    const time = "2026-12-11T00:00:00.000Z"
    invoice.workflowState.workflowVisits = [{ role: origin, endedAt: time }, { role: "Legalizaciones", startedAt: time }]
    const response = await patch({ currentRole: origin, stage, legalizationReturnReason: "Falta soporte", returnReasonCategory: "Otro" })
    assert.equal(response.status, 200)
    assert.equal(saved.event.type, "devolucion")
    assert.equal(saved.event.fromRole, "Legalizaciones")
    assert.equal(saved.event.toRole, origin)
    assert.equal(saved.event.reason, "Falta soporte")
    assert.equal(saved.set.workflowState.returnEvents.at(-1).route, origin)
    saved = null
    const wrong = origin === "Radicador" ? "Contabilidad" : "Radicador"
    assert.equal((await patch({ currentRole: wrong, stage: wrong === "Radicador" ? "Devuelta" : "En revisión", legalizationReturnReason: "Falta soporte", returnReasonCategory: "Otro" })).status, 400)
    assert.equal(saved, null)
  }
})

test("origen desconocido admite elegir destino, exige motivo y respeta error de bitácora", async () => {
  reset("Legalizaciones")
  invoice.stage = "En revisión"
  assert.equal((await patch({ currentRole: "Radicador", stage: "Devuelta" })).status, 400)
  assert.equal(saved, null)
  failEvent = true
  const updates = { currentRole: "Contabilidad", stage: "En revisión", legalizationReturnReason: "Revisar", returnReasonCategory: "Otro" }
  assert.equal((await patch(updates)).status, 400)
  assert.equal(saved, null)
  failEvent = false
  assert.equal((await patch(updates)).status, 200)
  assert.equal(saved.event.type, "devolucion")
})

test("rechazo manual puede archivarse sin certificado", async () => {
  reset("Rechazos DIAN manuales")
  invoice.stage = "Por rechazar"
  assert.equal((await patch({ stage: "Archivada" })).status, 200)
  assert.equal(saved.set.stage, "Archivada")
  assert.ok(saved.event.type)
})

test("errores de consulta no exponen SQL ni parámetros al usuario", async () => {
  reset()
  failEvent = new DrizzleQueryError("SQL privado", ["dato privado"], new Error("falló la consulta"))
  const response = await patch({ currentRole: "Legalizaciones", stage: "En revisión" })
  assert.equal(response.status, 500)
  const body = await response.text()
  assert.doesNotMatch(body, /SQL privado|dato privado|falló la consulta/)
})
