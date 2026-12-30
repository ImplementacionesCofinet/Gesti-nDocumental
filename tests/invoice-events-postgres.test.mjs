import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { mock, test } from "node:test"
import pg from "pg"
import { drizzle } from "drizzle-orm/neon-http"
import ExcelJS from "exceljs"
import { strToU8, zipSync } from "fflate"

const connectionString = process.env.EVENTS_TEST_DATABASE_URL

if (!connectionString) {
  test("rutas de eventos con PostgreSQL", { skip: "Configura EVENTS_TEST_DATABASE_URL para una base local vacía invoice_events_test." }, () => {})
} else {
  const url = new URL(connectionString)
  assert.equal(url.hostname, "127.0.0.1", "La prueba solo admite PostgreSQL local aislado.")
  assert.match(url.pathname, /^\/invoice_events_test(?:_[0-9]+)?$/, "La prueba requiere una base dedicada invoice_events_test.")
  const pool = new pg.Pool({ connectionString })
  let beforeBatch
  let beforeMove
  let beforeUpload
  let useRealStorage = false
  let storageNameCollision = false
  let eventConnectionFailure = false
  let actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
  const uploads = []
  const repairFolders = new Set()
  const renameRequests = []
  const deletions = []
  const downloads = []
  const sentEmails = []

  function execute(connection, query) {
    if (eventConnectionFailure && query.text.includes('"updated_invoice"') && query.text.includes('insert into "factura_eventos"')) {
      eventConnectionFailure = false
      return Promise.reject(Object.assign(new Error("conexión de prueba interrumpida"), { code: "ECONNRESET" }))
    }
    const run = () => connection.query({
      text: query.text,
      values: query.values,
      ...(query.options?.arrayMode ? { rowMode: "array" } : {}),
    })
    if (beforeMove && query.text.includes('"updated_invoice"') && query.values.includes("movimiento_administrador")) {
      const hook = beforeMove
      beforeMove = undefined
      return hook().then(run)
    }
    return run()
  }
  const client = {
    query(text, values, options) {
      const query = { text, values, options }
      return {
        ...query,
        then(resolve, reject) { return execute(pool, query).then(resolve, reject) },
      }
    },
    async transaction(queries) {
      if (beforeBatch) {
        const hook = beforeBatch
        beforeBatch = undefined
        await hook()
      }
      const connection = await pool.connect()
      try {
        await connection.query("BEGIN")
        const results = []
        for (const query of queries) results.push(await execute(connection, query))
        await connection.query("COMMIT")
        return results
      } catch (error) {
        await connection.query("ROLLBACK")
        throw error
      } finally {
        connection.release()
      }
    },
  }
  const db = drizzle(client)
  mock.module(new URL("../db/index.ts", import.meta.url), { namedExports: { getDb: () => db } })
  mock.module(new URL("../lib/api-auth.ts", import.meta.url), {
    namedExports: {
      requireApiUser: async (allowedRoles) => allowedRoles && !allowedRoles.includes(actor.role)
        ? Response.json({ error: "No tienes permiso para esta operación." }, { status: 403 })
        : actor,
    },
  })
  mock.module(new URL("../auth.ts", import.meta.url), {
    namedExports: { roleAssignments: () => ({}), userProfiles: () => ({}) },
  })
  mock.module(new URL("../lib/microsoft-graph.ts", import.meta.url), {
    namedExports: { getMicrosoftGraphToken: async () => "test", sendMicrosoftGraphMail: async (message) => { sentEmails.push(message) } },
  })
  const actualStorage = await import("../lib/document-storage.ts")
  mock.module(new URL("../lib/document-storage.ts", import.meta.url), {
    namedExports: {
      DocumentStorageError: actualStorage.DocumentStorageError,
      isDocumentStorageConfigured: () => true,
      createExclusiveInvoiceFolder: async (folder) => {
        if (repairFolders.has(folder)) throw new Error("La carpeta ya existe")
        repairFolders.add(folder)
      },
      uploadDocument: async (key) => {
        uploads.push(key)
        if (beforeUpload) {
          const hook = beforeUpload
          beforeUpload = undefined
          await hook()
        }
      },
      uploadNewDocument: async (key, bytes, contentType, createFolder, fileId) => {
        uploads.push(key)
        if (useRealStorage) return actualStorage.uploadNewDocument(key, bytes, contentType, createFolder, fileId)
        if (beforeUpload) {
          const hook = beforeUpload
          beforeUpload = undefined
          await hook()
        }
        const objectKey = storageNameCollision ? key.replace(/(\.[^.]+)$/, "-collision-test$1") : key
        return { objectKey, filename: objectKey.split("/").at(-1) }
      },
      deleteDocument: async (key) => { deletions.push(key) },
      downloadDocument: async (key) => {
        downloads.push(key)
        return { body: Buffer.from("%PDF-1.4 test") }
      },
      renameInvoiceStorage: async (...args) => { renameRequests.push(args); return [] },
    },
  })
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://test:test@localhost/test",
    INVOICE_MAILBOX_ADDRESS: "buzon@example.test",
    GRAPH_TENANT_ID: "test",
    GRAPH_CLIENT_ID: "test",
    GRAPH_CLIENT_SECRET: "test",
    OWN_COMPANY_NIT: "901373083",
  })
  const { POST: createInvoice } = await import("../app/api/invoices/route.ts")
  const { POST: uploadFile } = await import("../app/api/invoices/[invoiceId]/files/route.ts")
  const { PATCH: updateInvoice } = await import("../app/api/invoices/[invoiceId]/route.ts")
  const { POST: moveInvoice } = await import("../app/api/invoices/[invoiceId]/move/route.ts")
  const { POST: preparePayment } = await import("../app/api/payment-batches/route.ts")
  const { POST: syncInbox } = await import("../app/api/inbox/sync/route.ts")
  const { POST: recoverInbox } = await import("../app/api/admin/inbox-recovery/route.ts")
  const { POST: conciliate } = await import("../app/api/dian/conciliate/route.ts")
  const { GET: listInvoices } = await import("../app/api/invoices/route.ts")
  const { GET: listPendingApprovals } = await import("../app/api/accounting/pending-approvals/route.ts")
  const { GET: listApprovedByMe } = await import("../app/api/approver/approved-invoices/route.ts")
  const { GET: listEvents } = await import("../app/api/invoices/[invoiceId]/events/route.ts")
  const { GET: downloadInvoiceFile } = await import("../app/api/inbox/files/[fileId]/route.ts")
  const { GET: listNotifications } = await import("../app/api/notifications/route.ts")
  const { GET: listUsers, POST: createUser, PATCH: editUser } = await import("../app/api/users/route.ts")
  const { matchesApprovalArea } = await import("../lib/approval-area-filter.ts")

  test.before(async () => {
    const existing = await pool.query(`SELECT count(*)::int AS n FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`)
    assert.equal(existing.rows[0].n, 0, "La base de pruebas debe estar vacía.")
    const dir = new URL("../drizzle/postgres/", import.meta.url)
    // 0008 adds a foreign key before its supporting unique index; 0009 removes both.
    for (const name of (await readdir(dir)).filter((name) => /^\d{4}.*\.sql$/.test(name) && !name.startsWith("0008_")).sort()) {
      if (name.startsWith("0012_")) {
        await pool.query(`INSERT INTO app_users (email, roles, area) VALUES ('migrado@example.test', '["Aprobador"]', ' Datos ')`)
        await pool.query(`INSERT INTO invoice_records
          (id, source_key, number, folio, supplier, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
          VALUES ('historica', 'historica', 'H1', 'H1', 'Proveedor', 'cufe-historica', '2026-12-01', 'Receptor', '901373083', 'test', 'test', 'test')`)
        await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, fecha_hora) VALUES
          ('historica', 'reporte_dian_cargado', '2026-12-05T12:00:00Z'),
          ('historica', 'reporte_dian_cargado', '2026-12-01T10:00:00Z')`)
        await pool.query(await readFile(new URL("../drizzle/verify/0012_multiarea_dian_before.sql", import.meta.url), "utf8"))
      }
      await pool.query(await readFile(new URL(name, dir), "utf8"))
    }
    const verification = await pool.query(await readFile(new URL("../drizzle/verify/0012_multiarea_dian_after.sql", import.meta.url), "utf8"))
    assert.equal(verification[1].rows[0].is_nullable, "YES")
    assert.match(verification[1].rows[0].column_default, /''/)
    assert.equal(verification[2].rowCount, 0)
    assert.deepEqual(verification.at(-1).rows[0], { confirmaciones_faltantes: "0", confirmaciones_extra: "0", fechas_distintas: "0" })
    assert.deepEqual((await pool.query("SELECT area FROM app_user_areas WHERE user_email = 'migrado@example.test'")).rows, [{ area: "Datos" }])
    assert.equal((await pool.query("SELECT area FROM app_users WHERE email = 'migrado@example.test'")).rows[0].area, " Datos ")
    assert.equal((await pool.query("SELECT confirmed_at FROM dian_report_confirmations WHERE invoice_id = 'historica'")).rows[0].confirmed_at.toISOString(), "2026-12-01T10:00:00.000Z")
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations WHERE invoice_id = 'historica'")).rows[0].n, 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'historica'")).rows[0].n, 2)
    await pool.query(`INSERT INTO app_users (email, roles) VALUES
      ('radicador@example.test', '["Radicador"]'),
      ('aprobador@example.test', '["Aprobador"]'),
      ('pagos@example.test', '["Preparación de pago"]'),
      ('contabilidad@example.test', '["Contabilidad"]')`)
    await pool.query(`INSERT INTO app_user_areas (user_email, area) VALUES ('aprobador@example.test', 'Datos')`)
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, prefix, folio, supplier, supplier_nit, received_at, area, recipient_name, recipient_nit,
       stage, "current_role", cufe, history, workflow_state, mailbox, source_message_id, source_attachment_id)
      VALUES ('prelaunch-invoice', 'cufe-prelaunch', 'PRE-1', 'PRE', '1', 'Proveedor histórico', '900123456',
       '2026-11-30T12:00:00-05:00', 'Datos', 'Receptor', '901373083', 'En revisión', 'Aprobador',
       'cufe-prelaunch', '[]',
       '{"approverArea":"Datos","approverAssignmentMode":"group","causationDocument":"CP-OLD","causationDocumentFileId":"prelaunch-causation-pdf"}',
       'test', 'prelaunch-message', 'prelaunch-attachment')`)
    await pool.query(`INSERT INTO invoice_files
      (id, invoice_id, filename, file_kind, content_type, object_key, size)
      VALUES ('prelaunch-causation-pdf', 'prelaunch-invoice', 'CP-OLD.pdf', 'causation_document',
       'application/pdf', 'invoices/prelaunch/causation.pdf', 12)`)
    await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, usuario_id, rol, fecha_hora) VALUES
      ('prelaunch-invoice', 'radicacion', 'radicador@example.test', 'Radicador', '2026-11-30T12:00:00-05:00'),
      ('prelaunch-invoice', 'aprobacion', 'aprobador@example.test', 'Aprobador', '2026-11-30T13:00:00-05:00')`)
    await pool.query(`INSERT INTO dian_report_confirmations (invoice_id, confirmed_at)
      VALUES ('prelaunch-invoice', '2026-11-30T13:00:00-05:00')`)
    await pool.query(`INSERT INTO workflow_notifications (recipient_email, invoice_id, title, message)
      VALUES ('aprobador@example.test', 'prelaunch-invoice', 'Factura antigua', 'Notificación histórica')`)
    await pool.query(`
      CREATE FUNCTION test_fail_document_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.tipo_evento = 'documento_cargado' THEN
          RAISE EXCEPTION 'fallo de prueba' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$;
    `)
  })
  test.after(async () => {
    globalThis.fetch = originalFetch
    process.env = originalEnv
    await pool.end()
  })

  function manualForm(number) {
    const form = new FormData()
    for (const [key, value] of Object.entries({
      number, folio: number, supplier: "Proveedor prueba", supplierNit: "900123456",
      recipientName: "Receptor", recipientNit: "901373083", documentType: "Factura electrónica",
      description: "Prueba", amount: "100", issueDate: "2026-12-01", cufe: `cufe-${number}`,
    })) form.set(key, value)
    form.set("file", new File(["%PDF-1.4 test"], "factura.pdf", { type: "application/pdf" }))
    return form
  }
  async function create(number) {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: manualForm(number) }))
    const payload = await response.json()
    assert.equal(response.status, 201, JSON.stringify(payload))
    return payload.id
  }
  function fileRequest(name = "soporte.pdf") {
    const form = new FormData()
    form.set("kind", "support")
    form.set("file", new File(["%PDF-1.4 soporte"], name, { type: "application/pdf" }))
    return new Request("http://localhost/api/invoices/test/files", { method: "POST", body: form })
  }
  function causationFileRequest(invoiceId, name = "causacion.pdf") {
    const form = new FormData()
    form.set("kind", "causation_document")
    form.set("file", new File(["%PDF-1.4 causacion"], name, { type: "application/pdf" }))
    return new Request(`http://localhost/api/invoices/${invoiceId}/files`, { method: "POST", body: form })
  }
  function replacementRequest(invoiceId, { reason = "PDF incorrecto", contents = "%PDF-1.4 corregido", name = "factura.pdf" } = {}) {
    const form = new FormData()
    form.set("kind", "replace_pdf")
    form.set("reason", reason)
    form.set("file", new File([contents], name, { type: "application/pdf" }))
    return new Request(`http://localhost/api/invoices/${invoiceId}/files`, { method: "POST", body: form })
  }
  async function eventTypes(id) {
    const result = await pool.query("SELECT tipo_evento FROM factura_eventos WHERE factura_id = $1 ORDER BY fecha_hora, id", [id])
    return result.rows.map((row) => row.tipo_evento)
  }
  async function enableEventFailure() {
    await pool.query("CREATE TRIGGER test_fail_event BEFORE INSERT ON factura_eventos FOR EACH ROW EXECUTE FUNCTION test_fail_document_event()")
  }
  async function disableEventFailure() {
    await pool.query("DROP TRIGGER test_fail_event ON factura_eventos")
  }

  test("recuperación administrativa previsualiza, confirma y reanuda sin modificar facturas", async () => {
    const variants = [
      ["good", "1".repeat(96), "2026-12-23 00:00:00"],
      ["partial", "2".repeat(96), "2026-12-23 05:00:00+00"],
      ["mismatch", "3".repeat(96), "2026-12-24T00:00:00Z"],
      ["missing", "4".repeat(96), "2026-12-24T00:00:00Z"],
      ["nocufe", null, "2026-12-24T00:00:00Z"],
      ["old", "5".repeat(96), "2026-12-23 04:59:59+00"],
      ["dberror", "6".repeat(96), "2026-12-24T00:00:00Z"],
      ["denied", "7".repeat(96), "2026-12-24T00:00:00Z"],
      ["noattachment", "8".repeat(96), "2026-12-24T00:00:00Z"],
    ]
    for (const [variant, cufe, created] of variants) {
      const id = `recovery-${variant}`
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, folio, supplier, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id, created_at)
        VALUES ($1, $1, $1, $1, 'Proveedor', $2, '2026-12-23T12:00:00Z', 'Receptor', '901373083', 'buzon@example.test', $3, $4, $5)`,
      [id, cufe, `message-${variant}`, `attachment-${variant}`, created])
      await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, metadata) VALUES ($1, 'radicacion', $2::jsonb)`,
        [id, JSON.stringify({ source: "correo", mailbox: "buzon@example.test", messageId: `message-${variant}`, attachmentId: `attachment-${variant}` })])
    }
    const before = (await pool.query("SELECT * FROM invoice_records WHERE id LIKE 'recovery-%' ORDER BY id")).rows
    const countBefore = (await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id LIKE 'recovery-%'")).rows[0].n
    globalThis.fetch = async (input) => {
      const url = decodeURIComponent(String(input))
      if (url.includes("message-missing")) return Response.json({ error: { code: "ErrorItemNotFound", message: "privado" } }, { status: 404 })
      if (url.includes("message-denied")) return Response.json({ error: { code: "accessDenied", message: "dato privado" } }, { status: 403 })
      if (url.includes("attachment-noattachment")) return Response.json({ error: { code: "ErrorItemNotFound", message: "privado" } }, { status: 404 })
      if (url.includes("/attachments/")) {
        const variant = /attachment-([a-z]+)/.exec(url)?.[1]
        const item = variants.find(([name]) => name === variant)
        const cufe = variant === "mismatch" ? "f".repeat(96) : item?.[1] ?? "a".repeat(96)
        const xml = `<Invoice><UUID>${cufe}</UUID><IssueDate>2026-12-23</IssueDate></Invoice>`
        const zip = zipSync({ "factura.pdf": strToU8("%PDF-1.4"), "factura.xml": strToU8(xml) })
        return Response.json({ name: "factura.zip", contentBytes: Buffer.from(zip).toString("base64") })
      }
      if (url.includes("/messages/")) return Response.json({ id: "message" })
      throw new Error("Graph no previsto")
    }
    const request = (body) => new Request("http://localhost/api/admin/inbox-recovery", { method: "POST", body: JSON.stringify(body) })
    const apply = (ids) => recoverInbox(request({ dryRun: false, confirmacion: "RECUPERAR ARCHIVOS", ids }))
    try {
      actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
      assert.equal((await recoverInbox(request({}))).status, 403)
      actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
      assert.equal((await recoverInbox(request({ dryRun: false, ids: ["recovery-good"] }))).status, 400)
      const preview = await (await recoverInbox(request({ despuesDe: "recovery-" }))).json()
      assert.equal(preview.dryRun, true)
      const results = Object.fromEntries(preview.resultados.map((row) => [row.id, row]))
      assert.equal(results["recovery-good"].estado, "previsualizada")
      assert.equal(results["recovery-good"].archivos.length, 2)
      assert.equal(results["recovery-partial"].estado, "previsualizada")
      assert.match(results["recovery-mismatch"].detalle, /CUFE/)
      assert.equal(results["recovery-missing"].correoEncontrado, false)
      assert.equal(results["recovery-denied"].correoEncontrado, null)
      assert.match(results["recovery-denied"].detalle, /403.*accessDenied/)
      assert.doesNotMatch(results["recovery-denied"].detalle, /dato privado/)
      assert.equal(results["recovery-noattachment"].correoEncontrado, true)
      assert.equal(results["recovery-noattachment"].adjuntoEncontrado, false)
      assert.match(results["recovery-nocufe"].detalle, /CUFE/)
      assert.match(results["recovery-old"].detalle, /antes/)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id LIKE 'recovery-%'")).rows[0].n, 0)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id LIKE 'recovery-%'")).rows[0].n, countBefore)

      const rejected = await (await apply(["recovery-mismatch", "recovery-missing", "recovery-nocufe", "recovery-old", "recovery-denied", "recovery-noattachment"])).json()
      assert.ok(rejected.resultados.every((row) => row.estado === "omitida"))
      const completed = await (await apply(["recovery-good"])).json()
      assert.equal(completed.resultados[0].estado, "recuperada")
      const files = await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = 'recovery-good' ORDER BY file_kind")
      assert.deepEqual(files.rows.map((row) => row.file_kind), ["pdf", "xml"])
      const events = await pool.query("SELECT origen, motivo_comentario, rol, metadata FROM factura_eventos WHERE factura_id = 'recovery-good' AND tipo_evento = 'documento_cargado'")
      assert.equal(events.rowCount, 2)
      assert.ok(events.rows.every((row) => row.origen === "admin" && row.rol === "Administrador" && row.motivo_comentario === "Recuperación de archivos tras falla de carga" && row.metadata.fileId))
      assert.equal((await (await apply(["recovery-good"])).json()).resultados[0].estado, "omitida")

      beforeUpload = async () => { beforeUpload = async () => { throw new Error("fallo simulado") } }
      const partial = await (await apply(["recovery-partial"])).json()
      assert.equal(partial.resultados[0].estado, "interrumpida")
      assert.equal(partial.resultados[0].conciliacion.length, 4)
      assert.deepEqual((await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = 'recovery-partial'")).rows.map((row) => row.file_kind), ["pdf"])
      assert.equal((await (await apply(["recovery-partial"])).json()).resultados[0].estado, "recuperada")
      assert.deepEqual((await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = 'recovery-partial' ORDER BY file_kind")).rows.map((row) => row.file_kind), ["pdf", "xml"])

      await enableEventFailure()
      try {
        const failed = await (await apply(["recovery-dberror"])).json()
        assert.equal(failed.resultados[0].estado, "interrumpida")
        assert.equal(failed.resultados[0].conciliacion.length, 1)
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = 'recovery-dberror'")).rows[0].n, 0)
      } finally { await disableEventFailure() }
      assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id LIKE 'recovery-%' ORDER BY id")).rows, before)
    } finally {
      beforeUpload = undefined
      globalThis.fetch = originalFetch
    }
  })

  test("reparación verifica origen y CUFE, conserva históricos y revierte fallos", async () => {
    const numbers = [
      ["df7e46f8-71ae-40d0-a10b-826d64ad72ae", "FESP-7548959"],
      ["055d4c15-181a-45cd-9a97-5f8caf9737da", "FESP-7548960"],
      ["525a6148-24bc-4c4e-8a0e-10db0ea72f5a", "FESP-7548961"],
      ["20378878-0030-4f25-b39e-72d448af01be", "FESP-7548962"],
      ["d3ca2557-bccb-4987-9656-bad88a47d471", "FESP-7548963"],
      ["639c7a9e-4d3d-4a66-97c0-0c6c0c249b3c", "FESP-7548965"],
      ["4faf141b-2a50-4c9f-87c1-dae3e62a11e2", "FESP-7548966"],
    ]
    const protectedId = "92418ea4-f611-445a-8505-86424b26452e"
    const cufe = "f".repeat(96)
    for (const [id] of [...numbers, [protectedId]]) {
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, prefix, folio, supplier, amount, cufe, received_at, recipient_name, recipient_nit,
         stage, "current_role", assigned_to, workflow_state, mailbox, source_message_id, source_attachment_id)
        VALUES ($1, $1, $2, 'FESP', '1', 'CONTECAR', 4321, $3, '2026-12-05T12:00:00Z', 'Receptor', '901373083',
          'En revisión', 'Contabilidad', 'asignado@example.test', '{"test":"intacto"}', 'buzon@example.test', $4, $5)`,
      [id, id === protectedId ? "FESP-7548964" : "FESP-1", id === protectedId ? "cufe-protegida" : `${cufe.slice(0, 60)}${id.replaceAll("-", "")}`, `message-${id}`, `attachment-${id}`])
      await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, metadata) VALUES ($1, 'radicacion', $2::jsonb)`,
        [id, JSON.stringify({ source: "correo", mailbox: "buzon@example.test", messageId: `message-${id}`, attachmentId: `attachment-${id}` })])
      for (const kind of ["pdf", "xml", "support", "causation_document"]) {
        await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
          VALUES ($1, $2, $3, $4, 'application/octet-stream', $5, 1)`,
        [`${id}-${kind}`, id, `anterior-${kind}`, kind, `invoices/compartida/${kind}`])
      }
    }
    const original = (await pool.query("SELECT * FROM invoice_records WHERE id = $1", [numbers[0][0]])).rows[0]
    const protectedBefore = (await pool.query("SELECT * FROM invoice_records WHERE id = $1", [protectedId])).rows[0]
    const protectedFiles = (await pool.query("SELECT * FROM invoice_files WHERE invoice_id = $1 ORDER BY id", [protectedId])).rows
    const protectedEvents = (await pool.query("SELECT * FROM factura_eventos WHERE factura_id = $1 ORDER BY id", [protectedId])).rows
    const variations = new Map()
    globalThis.fetch = async (input) => {
      const url = decodeURIComponent(String(input))
      const item = numbers.find(([id]) => url.includes(`message-${id}`))
      if (!item) throw new Error("Correo inesperado")
      if (url.includes("/attachments/")) {
        const [id, number] = item
        const currentCufe = `${cufe.slice(0, 60)}${id.replaceAll("-", "")}`
        const variant = variations.get(id)
        const xml = `<Invoice><Extensions><ID>1</ID></Extensions>${variant === "missing-number" ? "" : `<ID>${number}</ID>`}<UUID>${variant === "cufe" ? "a".repeat(96) : currentCufe}</UUID><IssueDate>2026-12-05</IssueDate></Invoice>`
        return Response.json({ name: "factura.zip", contentBytes: Buffer.from(zipSync({ "factura.pdf": strToU8("%PDF-1.4"), "factura.xml": strToU8(xml) })).toString("base64") })
      }
      return Response.json({ id: `message-${item[0]}`, subject: "Factura CONTECAR", receivedDateTime: "2026-12-05T12:00:00Z" })
    }
    const request = (body) => new Request("http://localhost/api/admin/inbox-recovery", { method: "POST", body: JSON.stringify({ modo: "reparar", ...body }) })
    const apply = (id) => recoverInbox(request({ dryRun: false, confirmacion: "REPARAR ARCHIVOS", ids: [id] }))
    try {
      actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
      assert.equal((await recoverInbox(request({ ids: [numbers[0][0]] }))).status, 403)
      actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
      const protectedResult = await (await recoverInbox(request({ ids: [protectedId, numbers[0][0]] }))).json()
      assert.equal(protectedResult.resultados[0].estado, "omitida")
      assert.match(protectedResult.resultados[0].detalle, /excluida/)
      assert.equal(protectedResult.resultados[1].estado, "previsualizada")
      assert.equal((await (await apply(protectedId)).json()).resultados[0].estado, "omitida")
      assert.equal((await recoverInbox(request({}))).status, 400)
      assert.equal((await recoverInbox(request({ ids: [] }))).status, 400)
      assert.equal((await recoverInbox(request({ ids: Array.from({ length: 11 }, (_, i) => `id-${i}`) }))).status, 400)
      const tenIds = [...numbers.map(([id]) => id), protectedId, "no-existe-1", "no-existe-2"]
      const tenResponse = await recoverInbox(request({ ids: tenIds }))
      assert.equal(tenResponse.status, 200)
      assert.equal((await tenResponse.json()).resultados.length, 10)
      assert.equal((await recoverInbox(request({ ids: [numbers[0][0], numbers[0][0]] }))).status, 400)
      assert.equal((await recoverInbox(request({ dryRun: false, ids: [numbers[0][0]] }))).status, 400)
      const uploadCount = uploads.length
      const preview = await (await recoverInbox(request({ ids: numbers.map(([id]) => id) }))).json()
      assert.equal(preview.dryRun, true)
      assert.equal(preview.resultados.length, 7)
      for (const row of preview.resultados) {
        assert.equal(row.estado, "previsualizada")
        assert.equal(row.cufeVerificado, true)
        assert.equal(row.numeroNuevo, numbers.find(([id]) => id === row.id)[1])
        assert.equal(row.archivosSubir.length, 2)
        assert.ok(row.archivosSubir.every((file) => file.ruta.includes(row.id) && file.ruta.includes(row.numeroNuevo)))
        assert.deepEqual(row.archivosReemplazar.map((file) => file.tipo).sort(), ["pdf", "xml"])
      }
      assert.equal(uploads.length, uploadCount)
      assert.equal(repairFolders.size, 0)
      assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = $1", [numbers[0][0]])).rows[0], original)

      variations.set(numbers[1][0], "cufe")
      let failed = (await (await apply(numbers[1][0])).json()).resultados[0]
      assert.equal(failed.estado, "omitida")
      assert.equal(failed.cufeVerificado, false)
      assert.match(failed.detalle, /CUFE/)
      variations.set(numbers[4][0], "missing-number")
      failed = (await (await apply(numbers[4][0])).json()).resultados[0]
      assert.equal(failed.estado, "omitida")
      assert.equal(failed.cufeVerificado, true)
      assert.match(failed.detalle, /número/)

      const success = (await (await apply(numbers[0][0])).json()).resultados[0]
      assert.equal(success.estado, "reparada", JSON.stringify(success))
      const after = (await pool.query("SELECT * FROM invoice_records WHERE id = $1", [numbers[0][0]])).rows[0]
      assert.equal(after.number, numbers[0][1])
      assert.equal(after.prefix, "FESP")
      assert.equal(after.folio, "7548959")
      for (const field of ["stage", "current_role", "assigned_to", "amount", "workflow_state"]) assert.deepEqual(after[field], original[field])
      const files = (await pool.query("SELECT id, file_kind, object_key FROM invoice_files WHERE invoice_id = $1", [numbers[0][0]])).rows
      assert.equal(files.find((file) => file.id === `${numbers[0][0]}-pdf`).file_kind, "replaced_pdf")
      assert.equal(files.find((file) => file.id === `${numbers[0][0]}-xml`).file_kind, "replaced_xml")
      for (const kind of ["support", "causation_document"]) {
        assert.equal(files.find((file) => file.file_kind === kind).object_key, `invoices/compartida/${kind}`)
      }
      assert.ok(files.filter((file) => ["pdf", "xml"].includes(file.file_kind)).every((file) => file.object_key.includes(numbers[0][0])))
      const event = (await pool.query("SELECT * FROM factura_eventos WHERE factura_id = $1 AND origen = 'admin'", [numbers[0][0]])).rows[0]
      assert.equal(event.motivo_comentario, "Reparación: archivos pisados por número mal leído")
      assert.equal(event.metadata.numeroAnterior, "FESP-1")
      assert.equal(event.metadata.numeroNuevo, numbers[0][1])
      assert.equal((await (await apply(numbers[0][0])).json()).resultados[0].estado, "omitida")

      beforeUpload = async () => { beforeUpload = async () => { throw new Error("fallo simulado") } }
      const partialBatch = await (await recoverInbox(request({
        dryRun: false, confirmacion: "REPARAR ARCHIVOS", ids: [numbers[2][0], numbers[6][0]],
      }))).json()
      failed = partialBatch.resultados[0]
      assert.equal(failed.estado, "interrumpida")
      assert.equal(partialBatch.resultados[1].estado, "omitida")
      assert.match(partialBatch.resultados[1].detalle, /Lote detenido/)
      assert.ok(failed.conciliacion.some((path) => path.includes(numbers[2][0])))
      assert.equal((await pool.query("SELECT number FROM invoice_records WHERE id = $1", [numbers[2][0]])).rows[0].number, "FESP-1")
      assert.equal((await (await apply(numbers[2][0])).json()).resultados[0].estado, "interrumpida")

      await pool.query(`CREATE FUNCTION test_fail_repair_event() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.motivo_comentario = 'Reparación: archivos pisados por número mal leído' THEN RAISE EXCEPTION 'fallo reparación'; END IF; RETURN NEW; END $$`)
      await pool.query("CREATE TRIGGER test_fail_repair BEFORE INSERT ON factura_eventos FOR EACH ROW EXECUTE FUNCTION test_fail_repair_event()")
      try {
        failed = (await (await apply(numbers[3][0])).json()).resultados[0]
        assert.equal(failed.estado, "interrumpida")
        const dbFiles = (await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = $1 ORDER BY file_kind", [numbers[3][0]])).rows.map((row) => row.file_kind)
        assert.deepEqual(dbFiles, ["causation_document", "pdf", "support", "xml"])
        assert.equal((await pool.query("SELECT number FROM invoice_records WHERE id = $1", [numbers[3][0]])).rows[0].number, "FESP-1")
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = $1 AND origen = 'admin'", [numbers[3][0]])).rows[0].n, 0)
      } finally { await pool.query("DROP TRIGGER test_fail_repair ON factura_eventos") }

      beforeUpload = async () => { await pool.query("UPDATE invoice_records SET updated_at = 'changed-concurrently' WHERE id = $1", [numbers[5][0]]) }
      failed = (await (await apply(numbers[5][0])).json()).resultados[0]
      assert.equal(failed.estado, "interrumpida")
      assert.equal((await pool.query("SELECT number FROM invoice_records WHERE id = $1", [numbers[5][0]])).rows[0].number, "FESP-1")
      assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = $1", [protectedId])).rows[0], protectedBefore)
      assert.deepEqual((await pool.query("SELECT * FROM invoice_files WHERE invoice_id = $1 ORDER BY id", [protectedId])).rows, protectedFiles)
      assert.deepEqual((await pool.query("SELECT * FROM factura_eventos WHERE factura_id = $1 ORDER BY id", [protectedId])).rows, protectedEvents)
      assert.equal(deletions.length, 0)
    } finally {
      beforeUpload = undefined
      globalThis.fetch = originalFetch
    }
  })

  test("localiza correo sin IDs por CUFE y NIT antes de reparar", async () => {
    const ids = ["busqueda-a", "busqueda-b"]
    const cufes = ["4a".repeat(48), "4b".repeat(48)]
    const fixtures = [
      [ids[0], cufes[0], { messageId: null, attachmentId: null }],
      [ids[1], cufes[1], { messageId: null, attachmentId: null }],
      ["busqueda-conflicto", "4c".repeat(48), { source: "correo", messageId: "distinto" }],
      ["busqueda-origen", "4d".repeat(48), { source: "manual" }],
      ["busqueda-parcial", "4e".repeat(48), { source: "correo", messageId: "registro-antiguo" }],
    ]
    for (const [id, cufe, metadata] of fixtures) {
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, prefix, folio, supplier, supplier_nit, cufe, received_at, recipient_name, recipient_nit,
         stage, "current_role", mailbox, source_message_id, source_attachment_id)
        VALUES ($1, $1, 'FESP-1', 'FESP', '1', 'Proveedor', '900.123-4', $2, '2026-12-05T12:00:00Z',
          'Receptor', '901373083', 'En revisión', 'Contabilidad', 'buzon@example.test', 'registro-antiguo', 'adjunto-antiguo')`,
      [id, cufe])
      await pool.query("INSERT INTO factura_eventos (factura_id, tipo_evento, metadata) VALUES ($1, 'radicacion', $2::jsonb)",
        [id, JSON.stringify(metadata)])
      for (const kind of ["pdf", "xml", "support", "causation_document"]) {
        await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
          VALUES ($1, $2, $3, $4, 'application/octet-stream', $5, 1)`,
        [`${id}-${kind}`, id, `${id}-${kind}`, kind, kind === "pdf" ? "invoices/busqueda/compartido" : `invoices/busqueda/${id}-${kind}`])
      }
    }
    const before = (await pool.query("SELECT * FROM invoice_records WHERE id = 'busqueda-a'")).rows[0]
    const beforeFiles = (await pool.query("SELECT * FROM invoice_files WHERE invoice_id = 'busqueda-a' ORDER BY id")).rows
    const beforeEvents = (await pool.query("SELECT * FROM factura_eventos WHERE factura_id = 'busqueda-a' ORDER BY id")).rows
    let mode = "unique"
    let selectedCufe = cufes[0]
    let searches = 0
    globalThis.fetch = async (value) => {
      const url = new URL(String(value))
      if (url.pathname.endsWith("/messages")) {
        searches += 1
        return Response.json({ value: [{ id: "correo-encontrado", receivedDateTime: "2026-12-05T12:30:00Z", subject: "Factura original", hasAttachments: true }] })
      }
      if (url.pathname.endsWith("/attachments")) {
        const value = [{ id: "adjunto-encontrado", name: "original.zip" }]
        if (mode === "multiple") value.push({ id: "adjunto-duplicado", name: "original.zip" })
        return Response.json({ value })
      }
      if (url.pathname.includes("/attachments/")) {
        const xml = `<Invoice><ID>FESP-7548959</ID><UUID>${mode === "none" ? "c".repeat(96) : selectedCufe}</UUID><IssueDate>2026-12-05</IssueDate><AccountingSupplierParty><Party><CompanyID>900123</CompanyID></Party></AccountingSupplierParty></Invoice>`
        return Response.json({ name: "original.zip", contentBytes: Buffer.from(zipSync({ "factura.pdf": strToU8("%PDF-1.4"), "factura.xml": strToU8(xml) })).toString("base64") })
      }
      throw new Error("Solicitud inesperada")
    }
    const request = (body) => new Request("http://localhost/api/admin/inbox-recovery", {
      method: "POST", body: JSON.stringify({ modo: "reparar", ids: [ids[0]], ...body }),
    })
    try {
      actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
      const uploadCount = uploads.length
      const folderCount = repairFolders.size
      for (const [scenario, detail] of [["none", /No se encontró/], ["multiple", /múltiples/]]) {
        mode = scenario
        const row = (await (await recoverInbox(request({ dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()).resultados[0]
        assert.equal(row.estado, "omitida")
        assert.match(row.detalle, detail)
      }
      mode = "unique"
      const preview = (await (await recoverInbox(request({ ids: [ids[0], "92418ea4-f611-445a-8505-86424b26452e"] }))).json()).resultados
      assert.equal(preview[0].estado, "previsualizada", JSON.stringify(preview[0]))
      assert.equal(preview[0].cufeVerificado, true)
      assert.equal(preview[0].numeroNuevo, "FESP-7548959")
      assert.deepEqual(preview[0].correo, { fecha: "2026-12-05T12:30:00Z", asunto: "Factura original", adjunto: "original.zip" })
      assert.deepEqual(preview[0].archivosReemplazar.map((file) => file.tipo).sort(), ["pdf", "xml"])
      assert.equal(preview[0].archivosSubir.length, 2)
      assert.match(preview[1].detalle, /excluida/)
      assert.equal(uploads.length, uploadCount)
      assert.equal(repairFolders.size, folderCount)
      assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = $1", [ids[0]])).rows[0], before)
      assert.deepEqual((await pool.query("SELECT * FROM invoice_files WHERE invoice_id = $1 ORDER BY id", [ids[0]])).rows, beforeFiles)
      assert.deepEqual((await pool.query("SELECT * FROM factura_eventos WHERE factura_id = $1 ORDER BY id", [ids[0]])).rows, beforeEvents)
      const searchesBeforeConflict = searches
      const conflict = (await (await recoverInbox(request({ ids: ["busqueda-conflicto"] }))).json()).resultados[0]
      assert.equal(conflict.estado, "omitida")
      assert.match(conflict.detalle, /no coinciden/)
      const wrongSource = (await (await recoverInbox(request({ ids: ["busqueda-origen"] }))).json()).resultados[0]
      assert.equal(wrongSource.estado, "omitida")
      assert.match(wrongSource.detalle, /origen de correo/)
      assert.equal(searches, searchesBeforeConflict)
      selectedCufe = "4e".repeat(48)
      const partialConflict = (await (await recoverInbox(request({ ids: ["busqueda-parcial"] }))).json()).resultados[0]
      assert.equal(partialConflict.estado, "omitida")
      assert.match(partialConflict.detalle, /contradice/)
      assert.equal(uploads.length, uploadCount)
      selectedCufe = cufes[0]
      mode = "none"
      const beforeSearches = searches
      const changed = (await (await recoverInbox(request({ dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()).resultados[0]
      assert.equal(changed.estado, "omitida")
      assert.ok(searches > beforeSearches)
      assert.equal(uploads.length, uploadCount)
      mode = "unique"
      const repaired = (await (await recoverInbox(request({ dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()).resultados[0]
      assert.equal(repaired.estado, "reparada", JSON.stringify(repaired))
      const event = (await pool.query("SELECT metadata FROM factura_eventos WHERE factura_id = $1 AND origen = 'admin'", [ids[0]])).rows[0].metadata
      assert.equal(event.messageId, "correo-encontrado")
      assert.equal(event.attachmentId, "adjunto-encontrado")
      assert.equal(event.localizacion, "busqueda_cufe_nit")
      assert.deepEqual(event.correo, preview[0].correo)
      assert.deepEqual((await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = $1 ORDER BY file_kind", [ids[0]])).rows.map((row) => row.file_kind),
        ["causation_document", "pdf", "replaced_pdf", "replaced_xml", "support", "xml"])
      assert.deepEqual((await pool.query('SELECT stage, "current_role", amount FROM invoice_records WHERE id = $1', [ids[0]])).rows[0],
        { stage: before.stage, current_role: before.current_role, amount: before.amount })

      selectedCufe = cufes[1]
      beforeUpload = async () => { beforeUpload = async () => { throw new Error("fallo simulado") } }
      const partial = (await (await recoverInbox(request({ ids: [ids[1]], dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()).resultados[0]
      assert.equal(partial.estado, "interrumpida")
      assert.ok(partial.conciliacion.some((path) => path.includes(ids[1])))
      assert.equal((await pool.query("SELECT number FROM invoice_records WHERE id = $1", [ids[1]])).rows[0].number, "FESP-1")
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = $1 AND origen = 'admin'", [ids[1]])).rows[0].n, 0)
    } finally {
      beforeUpload = undefined
      globalThis.fetch = originalFetch
    }
  })

  test("repara otro proveedor solo si comparte archivo con CUFE diferente", async () => {
    const entries = [
      ["otro-a", "OTRO-10001", "cufe-otro-a"],
      ["otro-b", "OTRO-10002", "cufe-otro-b"],
      ["otro-c", "OTRO-10003", "cufe-otro-c"],
      ["otro-d", "OTRO-10004", "cufe-otro-d"],
      ["sin-compartir", "SOLO-8", "cufe-solo"],
      ["mismo-cufe-a", "MISMO-1", "  mismo-cufe  "],
      ["mismo-cufe-b", "MISMO-2", "MISMO-CUFE"],
      ["sin-cufe-a", "SIN-1", "cufe-sin-otro"],
      ["sin-cufe-b", "SIN-2", null],
      ["historico-a", "HIST-1", "cufe-historico-a"],
      ["historico-b", "HIST-2", "cufe-historico-b"],
      ["vacio-a", "VACIO-1", "cufe-vacio-a"],
      ["vacio-b", "VACIO-2", "cufe-vacio-b"],
    ]
    for (const [id, , cufe] of entries) {
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, prefix, folio, supplier, cufe, received_at, recipient_name, recipient_nit,
         mailbox, source_message_id, source_attachment_id, workflow_state)
        VALUES ($1, $1, 'OTRO-1', 'OTRO', '1', 'Otro proveedor', $2, '2026-12-05', 'Receptor', '901373083',
          'buzon@example.test', $3, $4, $5::jsonb)`,
      [id, cufe, `msg-${id}`, `att-${id}`, id === "mismo-cufe-b" ? '{"invoiceExclusion":{}}' : "{}"])
      await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, metadata) VALUES ($1, 'radicacion', $2::jsonb)`,
        [id, JSON.stringify({ source: "correo", mailbox: "buzon@example.test", messageId: `msg-${id}`, attachmentId: `att-${id}` })])
      for (const kind of ["pdf", "xml"]) {
        let objectKey = `invoices/proveedor/${id}-${kind}`
        if (["otro-a", "otro-b"].includes(id) && kind === "pdf") objectKey = "invoices/proveedor/compartido-pdf"
        if (["otro-c", "otro-d"].includes(id) && kind === "xml") objectKey = "invoices/proveedor/compartido-xml"
        if (["mismo-cufe-a", "mismo-cufe-b"].includes(id) && kind === "pdf") objectKey = "invoices/proveedor/mismo-cufe"
        if (["sin-cufe-a", "sin-cufe-b"].includes(id) && kind === "pdf") objectKey = "invoices/proveedor/sin-cufe"
        if (id === "historico-b" && kind === "pdf") objectKey = "invoices/proveedor/historico"
        if (["vacio-a", "vacio-b"].includes(id) && kind === "pdf") objectKey = ""
        await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
          VALUES ($1, $2, $3, $4, 'application/octet-stream', $5, 1)`,
        [`${id}-${kind}`, id, `${id}-${kind}`, kind, objectKey])
      }
    }
    await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
      VALUES ('historico-a-replaced', 'historico-a', 'historico-a-replaced', 'replaced_pdf',
        'application/pdf', 'invoices/proveedor/historico', 1)`)
    const request = (body) => new Request("http://localhost/api/admin/inbox-recovery", {
      method: "POST", body: JSON.stringify({ modo: "reparar", ...body }),
    })
    globalThis.fetch = async (input) => {
      const url = decodeURIComponent(String(input))
      const item = entries.find(([id]) => url.includes(`msg-${id}`))
      if (!item) throw new Error("Correo inesperado")
      if (!url.includes("/attachments/")) return Response.json({ id: `msg-${item[0]}`, subject: "Factura proveedor", receivedDateTime: "2026-12-05T12:00:00Z" })
      const [, number, cufe] = item
      const xml = `<Invoice><ID>${number}</ID><UUID>${cufe}</UUID><IssueDate>2026-12-05</IssueDate></Invoice>`
      return Response.json({ name: "factura.zip", contentBytes: Buffer.from(zipSync({ "factura.pdf": strToU8("%PDF-1.4"), "factura.xml": strToU8(xml) })).toString("base64") })
    }
    try {
      actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
      const omittedIds = ["sin-compartir", "mismo-cufe-a", "sin-cufe-a", "sin-cufe-b", "historico-a", "vacio-a"]
      const uploadCount = uploads.length
      const preview = await (await recoverInbox(request({ ids: omittedIds }))).json()
      assert.ok(preview.resultados.every((row) => row.estado === "omitida" && /no comparte archivo/i.test(row.detalle)))
      const notApplied = await (await recoverInbox(request({ ids: omittedIds, dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()
      assert.ok(notApplied.resultados.every((row) => row.estado === "omitida" && /no comparte archivo/i.test(row.detalle)))
      assert.equal(uploads.length, uploadCount)

      const result = await (await recoverInbox(request({ ids: ["otro-a", "otro-b"], dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()
      assert.deepEqual(result.resultados.map((row) => row.estado), ["reparada", "reparada"], JSON.stringify(result))
      assert.deepEqual((await pool.query("SELECT number FROM invoice_records WHERE id IN ('otro-a', 'otro-b') ORDER BY id")).rows.map((row) => row.number), ["OTRO-10001", "OTRO-10002"])
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE id IN ('otro-a-pdf', 'otro-b-pdf') AND file_kind = 'replaced_pdf'")).rows[0].n, 2)

      beforeUpload = async () => {
        await pool.query("UPDATE invoice_files SET object_key = 'invoices/proveedor/cambiado' WHERE id = 'otro-d-xml'")
      }
      const race = await (await recoverInbox(request({ ids: ["otro-c"], dryRun: false, confirmacion: "REPARAR ARCHIVOS" }))).json()
      assert.equal(race.resultados[0].estado, "interrumpida")
      assert.ok(race.resultados[0].conciliacion.length > 0)
      assert.equal((await pool.query("SELECT number FROM invoice_records WHERE id = 'otro-c'")).rows[0].number, "OTRO-1")
      assert.deepEqual((await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = 'otro-c' ORDER BY file_kind")).rows.map((row) => row.file_kind), ["pdf", "xml"])
    } finally {
      beforeUpload = undefined
      globalThis.fetch = originalFetch
    }
  })

  test("consulta de solo lectura identifica terminación -1 y repetidos por proveedor", async () => {
    for (const [id, number, nit, supplier] of [
      ["sql-repeated-a", "SQL-202", "800.111-9", "SQL A"],
      ["sql-repeated-b", "SQL-202", "800111", "SQL A"],
      ["sql-other-supplier", "SQL-202", "800222", "SQL B"],
      ["sql-suffix", "SQL-1", "", "SQL C"],
      ["sql-normal", "SQL-2", "", "SQL C"],
    ]) {
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, folio, supplier, supplier_nit, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
        VALUES ($1, $1, $2, $2, $3, $4, '2026-12-05', 'Receptor', '901373083', 'test', $1, $1)`, [id, number, supplier, nit])
    }
    const query = await readFile(new URL("../scripts/consultar-facturas-numero-sospechoso.sql", import.meta.url), "utf8")
    const rows = (await pool.query(query)).rows.filter((row) => row.id.startsWith("sql-"))
    assert.deepEqual(rows.map((row) => row.id).sort(), ["sql-repeated-a", "sql-repeated-b", "sql-suffix"])
    assert.ok(rows.filter((row) => row.id.startsWith("sql-repeated")).every((row) => row.repeticiones === "2"))
  })

  test("radicación manual escribe factura, archivo y ambos eventos en PostgreSQL", async () => {
    const id = await create("101")
    assert.deepEqual((await eventTypes(id)).sort(), ["documento_cargado", "radicacion"])
    const files = await pool.query("SELECT id FROM invoice_files WHERE invoice_id = $1", [id])
    assert.equal(files.rowCount, 1)
  })

  test("reemplazo manual conserva PDF y registra motivo, historial y límite de archivos", async () => {
    const id = await create("replace-success")
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const original = (await pool.query("SELECT * FROM invoice_files WHERE invoice_id = $1", [id])).rows[0]
    const deletedBefore = deletions.length
    const response = await uploadFile(replacementRequest(id), params)
    const replacement = await response.json()
    assert.equal(response.status, 201, JSON.stringify(replacement))
    const files = await pool.query("SELECT id, file_kind, object_key FROM invoice_files WHERE invoice_id = $1", [id])
    assert.equal(files.rows.find((file) => file.id === original.id).file_kind, "replaced_pdf")
    assert.equal(files.rows.find((file) => file.id === original.id).object_key, original.object_key)
    assert.equal(files.rows.find((file) => file.id === replacement.id).file_kind, "pdf")
    assert.equal(deletions.length, deletedBefore)
    const event = (await pool.query("SELECT * FROM factura_eventos WHERE factura_id = $1 AND tipo_evento = 'correccion_archivo'", [id])).rows[0]
    assert.equal(event.motivo_comentario, "PDF incorrecto")
    assert.equal(event.metadata.previousFileId, original.id)
    assert.equal(event.metadata.previousFilename, original.filename)
    assert.equal(event.metadata.fileId, replacement.id)
    assert.equal(event.metadata.filename, replacement.filename)
    const listing = await listInvoices()
    const invoice = (await listing.json()).invoices.find((item) => item.id === id)
    assert.equal(invoice.pdfUrl, `/api/inbox/files/${replacement.id}`)
    assert.deepEqual(invoice.replacedPdfFiles, [{
      id: original.id, filename: original.filename, url: `/api/inbox/files/${original.id}`,
      replacedAt: event.fecha_hora.toISOString(), reason: "PDF incorrecto",
    }])
    assert.equal((await downloadInvoiceFile(new Request(`http://localhost/api/inbox/files/${original.id}`), {
      params: Promise.resolve({ fileId: original.id }),
    })).status, 200)
    for (let i = 0; i < 5; i++) {
      assert.equal((await uploadFile(fileRequest(`soporte-replace-${i}.pdf`), params)).status, 201)
    }
    assert.equal((await uploadFile(fileRequest("soporte-exceso.pdf"), params)).status, 409)
    const second = await uploadFile(replacementRequest(id, { reason: "Segunda corrección" }), params)
    assert.equal(second.status, 201, await second.text())
    const updated = (await (await listInvoices()).json()).invoices.find((item) => item.id === id)
    assert.equal(updated.attachments, 6)
    assert.equal(updated.replacedPdfFiles.length, 2)
    assert.equal(updated.replacedPdfFiles.find((file) => file.id === replacement.id).reason, "Segunda corrección")
  })

  test("reemplazo verifica rol, bandeja, origen manual y ambos indicadores de lote", async () => {
    const id = await create("replace-permissions")
    const params = { params: Promise.resolve({ invoiceId: id }) }
    async function rejected(status) {
      const before = await eventTypes(id)
      const filesBefore = (await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].n
      const response = await uploadFile(replacementRequest(id), params)
      assert.equal(response.status, status, await response.text())
      assert.deepEqual(await eventTypes(id), before)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].n, filesBefore)
    }
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobador', stage = 'En revisión' WHERE id = $1`, [id])
    await rejected(403)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const adminResponse = await uploadFile(replacementRequest(id), params)
    assert.equal(adminResponse.status, 201, await adminResponse.text())
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [id])
    await rejected(409)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Radicador', stage = 'Nueva', source_key = 'correo:replace-permissions' WHERE id = $1`, [id])
    await rejected(409)
    await pool.query(`UPDATE invoice_records SET source_key = $2, workflow_state = workflow_state || '{"paymentBatchId":"batch-json"}'::jsonb WHERE id = $1`, [id, `manual:${id}`])
    await rejected(409)
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    await rejected(409)
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'paymentBatchId' WHERE id = $1`, [id])
    await pool.query(`UPDATE invoice_records SET stage = 'En revisión' WHERE id = $1`, [id])
    await rejected(409)
    await pool.query(`UPDATE invoice_records SET stage = 'Devuelta' WHERE id = $1`, [id])
    await pool.query(`INSERT INTO payment_batches (id, payment_date, created_by) VALUES ('replace-batch', '2026-12-01', 'test')`)
    await pool.query(`INSERT INTO payment_batch_items (batch_id, invoice_id, active) VALUES ('replace-batch', $1, true)`, [id])
    await rejected(409)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    await rejected(409)
    const listed = (await (await listInvoices()).json()).invoices.find((item) => item.id === id)
    assert.equal(listed.hasActivePaymentBatch, true)
    await pool.query(`UPDATE payment_batch_items SET active = false WHERE invoice_id = $1`, [id])
    const inactive = await uploadFile(replacementRequest(id, { contents: "%PDF-" + "x".repeat(4 * 1024 * 1024 - 5) }), params)
    assert.equal(inactive.status, 201, await inactive.text())
  })

  test("reemplazo rechaza datos inválidos y revierte conflictos o fallos de evento", async () => {
    const id = await create("replace-errors")
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const before = await eventTypes(id)
    assert.equal((await uploadFile(replacementRequest(id, { reason: "  " }), params)).status, 400)
    assert.equal((await uploadFile(replacementRequest(id, { contents: "no es PDF" }), params)).status, 415)
    assert.equal((await uploadFile(replacementRequest(id, { contents: "" }), params)).status, 400)
    assert.equal((await uploadFile(replacementRequest(id, { contents: "%PDF-" + "x".repeat(4 * 1024 * 1024) }), params)).status, 400)
    assert.deepEqual(await eventTypes(id), before)
    const original = (await pool.query("SELECT id FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].id
    beforeUpload = () => pool.query("UPDATE invoice_records SET updated_at = 'concurrente' WHERE id = $1", [id])
    const deletedBefore = deletions.length
    assert.equal((await uploadFile(replacementRequest(id), params)).status, 409)
    assert.equal(deletions.length, deletedBefore + 1)
    assert.deepEqual(await eventTypes(id), before)
    await pool.query(`CREATE FUNCTION test_fail_correction_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.tipo_evento = 'correccion_archivo' THEN RAISE EXCEPTION 'fallo' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$`)
    await pool.query("CREATE TRIGGER test_fail_correction BEFORE INSERT ON factura_eventos FOR EACH ROW EXECUTE FUNCTION test_fail_correction_event()")
    try {
      assert.equal((await uploadFile(replacementRequest(id), params)).status, 500)
      assert.equal(deletions.length, deletedBefore + 2)
      assert.deepEqual(await eventTypes(id), before)
      assert.deepEqual((await pool.query("SELECT id, file_kind FROM invoice_files WHERE invoice_id = $1", [id])).rows, [{ id: original, file_kind: "pdf" }])
    } finally {
      await pool.query("DROP TRIGGER test_fail_correction ON factura_eventos")
    }
    beforeUpload = async () => {
      await pool.query(`INSERT INTO payment_batches (id, payment_date, created_by) VALUES ('replace-race', '2026-12-01', 'test')`)
      await pool.query(`INSERT INTO payment_batch_items (batch_id, invoice_id, active) VALUES ('replace-race', $1, true)`, [id])
    }
    assert.equal((await uploadFile(replacementRequest(id), params)).status, 409)
    assert.deepEqual(await eventTypes(id), before)
    assert.deepEqual((await pool.query("SELECT id, file_kind FROM invoice_files WHERE invoice_id = $1", [id])).rows, [{ id: original, file_kind: "pdf" }])
  })

  test("fallo del evento de archivo revierte la radicación manual sin borrar una ruta posiblemente compartida", async () => {
    await enableEventFailure()
    const deletedBefore = deletions.length
    try {
      const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: manualForm("102") }))
      const body = await response.text()
      assert.equal(response.status, 500)
      assert.doesNotMatch(body, /fallo de prueba|INSERT|SQL/i)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE folio = '102'")).rows[0].n, 0)
      assert.equal(deletions.length, deletedBefore)
    } finally {
      await disableEventFailure()
    }
  })

  test("soporte registra archivo, historial y evento; conflictos y errores no dejan filas parciales", async () => {
    const id = await create("103")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobador', stage = 'En revisión', area = 'Datos',
      workflow_state = '{"approverArea":"Datos","approverAssignmentMode":"group"}' WHERE id = $1`, [id])
    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const response = await uploadFile(fileRequest(), params)
    const saved = await response.json()
    assert.equal(response.status, 201, JSON.stringify(saved))
    const result = await pool.query(`SELECT f.id, e.metadata->>'fileId' AS event_file_id
      FROM invoice_files f JOIN factura_eventos e ON e.factura_id = f.invoice_id
      WHERE f.id = $1 AND e.tipo_evento = 'documento_cargado' AND e.metadata->>'fileId' = f.id`, [saved.id])
    assert.equal(result.rowCount, 1)
    assert.equal(result.rows[0].event_file_id, saved.id)

    beforeUpload = () => pool.query("UPDATE invoice_records SET updated_at = 'concurrente' WHERE id = $1", [id])
    const deletedBefore = deletions.length
    const conflict = await uploadFile(fileRequest("conflicto.pdf"), params)
    assert.equal(conflict.status, 409)
    assert.equal(deletions.length, deletedBefore + 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].n, 2)

    await enableEventFailure()
    try {
      const failed = await uploadFile(fileRequest("fallo.pdf"), params)
      const body = await failed.text()
      assert.equal(failed.status, 500)
      assert.doesNotMatch(body, /fallo de prueba|INSERT|factura-evento/i)
      assert.equal(deletions.length, deletedBefore + 2)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].n, 2)
      assert.equal((await pool.query("SELECT updated_at FROM invoice_records WHERE id = $1", [id])).rows[0].updated_at, "concurrente")
    } finally {
      await disableEventFailure()
    }

    eventConnectionFailure = true
    const unknown = await uploadFile(fileRequest("conexion.pdf"), params)
    assert.equal(unknown.status, 500)
    assert.equal(deletions.length, deletedBefore + 2, "Un resultado incierto no debe borrar el archivo.")
  })

  test("PDF de causación es obligatorio, reemplazable, auditable y visible en solo lectura", async () => {
    const id = await create("causacion-001")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [id])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const sendWithoutNumber = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Preparación de pago", stage: "En revisión" } }),
    }), params)
    assert.equal(sendWithoutNumber.status, 400)
    assert.match((await sendWithoutNumber.json()).error, /Falta el número/)
    const sendWithoutPdf = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Preparación de pago", stage: "En revisión", causationDocument: "CP-113" } }),
    }), params)
    assert.equal(sendWithoutPdf.status, 400)
    assert.match((await sendWithoutPdf.json()).error, /Falta el PDF/)

    const firstUpload = await uploadFile(causationFileRequest(id, "primera-causacion.pdf"), params)
    const first = await firstUpload.json()
    assert.equal(firstUpload.status, 201, JSON.stringify(first))
    const replaceUpload = await uploadFile(causationFileRequest(id, "segunda-causacion.pdf"), params)
    const replacement = await replaceUpload.json()
    assert.equal(replaceUpload.status, 201, JSON.stringify(replacement))
    assert.notEqual(first.id, replacement.id)
    assert.deepEqual((await pool.query(`SELECT tipo_evento FROM factura_eventos
      WHERE factura_id = $1 AND metadata->>'fileKind' = 'causation_document'
        AND tipo_evento IN ('documento_cargado', 'documento_reemplazado')
      ORDER BY fecha_hora, id`, [id])).rows.map((row) => row.tipo_evento), ["documento_cargado", "documento_reemplazado"])
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM invoice_files
      WHERE invoice_id = $1 AND file_kind = 'causation_document'`, [id])).rows[0].n, 2)

    const changeNumber = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { causationDocument: "CP-114" } }),
    }), params)
    assert.equal(changeNumber.status, 200, await changeNumber.text())
    assert.equal((await pool.query(`SELECT workflow_state->>'causationDocumentFileId' AS file_id
      FROM invoice_records WHERE id = $1`, [id])).rows[0].file_id, null)
    const sendWithoutCurrentPdf = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Preparación de pago", stage: "En revisión" } }),
    }), params)
    assert.equal(sendWithoutCurrentPdf.status, 400)
    assert.match((await sendWithoutCurrentPdf.json()).error, /Falta el PDF/)

    const finalUpload = await uploadFile(causationFileRequest(id, "causacion-correcta.pdf"), params)
    const currentFile = await finalUpload.json()
    assert.equal(finalUpload.status, 201, JSON.stringify(currentFile))
    const net = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: { netAmount: 100 } }),
    }), params)
    assert.equal(net.status, 200, await net.text())
    const sendWithPdf = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Preparación de pago", stage: "En revisión" } }),
    }), params)
    assert.equal(sendWithPdf.status, 200, await sendWithPdf.text())

    actor = { email: "pagos@example.test", name: "Preparador", role: "Preparación de pago" }
    const paymentList = await listInvoices()
    const paymentBody = await paymentList.json()
    const paymentInvoice = paymentBody.invoices.find((invoice) => invoice.id === id)
    assert.equal(paymentInvoice.causationDocument, "CP-114")
    assert.equal(paymentInvoice.causationDocumentHistory.length, 3)
    assert.equal(paymentInvoice.causationDocumentHistory.filter((file) => file.current).length, 1)
    assert.equal(paymentInvoice.causationDocumentPdfUrl, `/api/inbox/files/${currentFile.id}`)
    const prepDownload = await downloadInvoiceFile(new Request(`http://localhost/api/inbox/files/${currentFile.id}`), {
      params: Promise.resolve({ fileId: currentFile.id }),
    })
    assert.equal(prepDownload.status, 200)

    await pool.query(`UPDATE invoice_records SET "current_role" = 'Tesorería' WHERE id = $1`, [id])
    actor = { email: "tesoreria@example.test", name: "Tesorería", role: "Tesorería" }
    const treasuryDownload = await downloadInvoiceFile(new Request(`http://localhost/api/inbox/files/${currentFile.id}`), {
      params: Promise.resolve({ fileId: currentFile.id }),
    })
    assert.equal(treasuryDownload.status, 200)

    actor = { email: "direccion@example.test", name: "Dirección", role: "Dirección contable" }
    const directionList = await listInvoices()
    const directionBody = await directionList.json()
    const directionInvoice = directionBody.invoices.find((invoice) => invoice.id === id)
    assert.ok(directionInvoice)
    assert.equal(directionBody.invoices.some((invoice) => invoice.id === "prelaunch-invoice"), false)
    const directionDownload = await downloadInvoiceFile(new Request(`http://localhost/api/inbox/files/${currentFile.id}`), {
      params: Promise.resolve({ fileId: currentFile.id }),
    })
    assert.equal(directionDownload.status, 200)
    const readOnlyUpdate = await updateInvoice(new Request(`http://localhost/api/invoices/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { comments: [] } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(readOnlyUpdate.status, 403)
  })

  test("el corte excluye facturas previas de bandejas, seguimientos, archivos, eventos y notificaciones sin alterarlas", async () => {
    actor = { email: "direccion@example.test", name: "Dirección", role: "Dirección contable" }
    const listResponse = await listInvoices()
    const listBody = await listResponse.json()
    assert.equal(listResponse.status, 200)
    assert.equal(listBody.invoices.some((invoice) => invoice.id === "prelaunch-invoice"), false)

    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const pendingResponse = await listPendingApprovals()
    assert.equal((await pendingResponse.json()).invoices.some((invoice) => invoice.id === "prelaunch-invoice"), false)

    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    const approvedResponse = await listApprovedByMe()
    assert.equal((await approvedResponse.json()).invoices.some((invoice) => invoice.id === "prelaunch-invoice"), false)
    const notificationsResponse = await listNotifications()
    assert.deepEqual((await notificationsResponse.json()).notifications, [])

    actor = { email: "direccion@example.test", name: "Dirección", role: "Dirección contable" }
    const eventResponse = await listEvents(new Request("http://localhost/api/invoices/prelaunch-invoice/events"), {
      params: Promise.resolve({ invoiceId: "prelaunch-invoice" }),
    })
    assert.equal(eventResponse.status, 404)
    const downloadsBefore = downloads.length
    const fileResponse = await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/prelaunch-causation-pdf"), {
      params: Promise.resolve({ fileId: "prelaunch-causation-pdf" }),
    })
    assert.equal(fileResponse.status, 404)
    assert.equal(downloads.length, downloadsBefore)

    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE id = 'prelaunch-invoice'")).rows[0].n, 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE id = 'prelaunch-causation-pdf'")).rows[0].n, 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'prelaunch-invoice'")).rows[0].n, 2)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations WHERE invoice_id = 'prelaunch-invoice'")).rows[0].n, 1)
  })

  test("SQL de ventas propias protege conflictos, registra eventos y revierte una factura", async () => {
    const ownNit = "888777666"
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, supplier_nit, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id, stage, "current_role", workflow_state)
      VALUES
      ('vp-normal', 'vp-normal', 'VP-1', '1', 'Propio', '888.777.666-1', '2026-12-10', 'Receptor', '1', 'test', '1', '1', 'Nueva', 'Radicador', '{"comments":[{"text":"nota"}],"dato":"conservar"}'),
      ('vp-lote', 'vp-lote', 'VP-2', '2', 'Propio', '888777666', '2026-12-10', 'Receptor', '1', 'test', '2', '2', 'En revisión', 'Aprobación de pago', '{}'),
      ('vp-workflow', 'vp-workflow', 'VP-3', '3', 'Propio', '888777666', '2026-12-10', 'Receptor', '1', 'test', '3', '3', 'Nueva', 'Radicador', '{"paymentBatchId":"lote"}'),
      ('vp-tesoreria', 'vp-tesoreria', 'VP-4', '4', 'Propio', '888777666', '2026-12-10', 'Receptor', '1', 'test', '4', '4', 'En revisión', 'Tesorería', '{}'),
      ('vp-archivada', 'vp-archivada', 'VP-5', '5', 'Propio', '888777666', '2026-12-10', 'Receptor', '1', 'test', '5', '5', 'Archivada', 'Contabilidad', '{}'),
      ('vp-otro', 'vp-otro', 'VP-6', '6', 'Otro', '888777667', '2026-12-10', 'Receptor', '1', 'test', '6', '6', 'Nueva', 'Radicador', '{}')`)
    await pool.query(`INSERT INTO payment_batches (id, payment_date, created_by) VALUES ('vp-batch', '2026-12-15', 'test')`)
    await pool.query(`INSERT INTO payment_batch_items (batch_id, invoice_id, active) VALUES ('vp-batch', 'vp-lote', true)`)
    await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
      VALUES ('vp-pdf', 'vp-normal', 'factura.pdf', 'pdf', 'application/pdf', 'test/vp.pdf', 12)`)
    const readSql = async (name) => readFile(new URL(`../docs/ajustes-dic-2026/${name}`, import.meta.url), "utf8")
    const query = (await readSql("ventas-propias-consulta.sql")).replaceAll("REEMPLAZAR_NIT", ownNit)
    const hide = (await readSql("ventas-propias-ocultar.sql")).replaceAll("REEMPLAZAR_NIT", ownNit)
    const before = await pool.query(query)
    assert.equal(before.rows.length, 5)
    assert.equal(before.rows.filter((row) => row.clasificacion === "CONFLICTO").length, 4)
    assert.equal(before.rows.find((row) => row.id === "vp-normal").comentarios, 1)
    assert.equal(Number(before.rows.find((row) => row.id === "vp-normal").archivos), 1)
    await pool.query(`CREATE FUNCTION test_fail_own_exclusion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.motivo_comentario = 'Factura de venta propia excluida' THEN RAISE EXCEPTION 'fallo de prueba'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_fail_own_exclusion BEFORE INSERT ON factura_eventos
        FOR EACH ROW EXECUTE FUNCTION test_fail_own_exclusion()`)
    const connection = await pool.connect()
    try {
      await assert.rejects(connection.query(hide), /fallo de prueba/)
      await connection.query("ROLLBACK")
      assert.equal((await pool.query(query)).rows.find((row) => row.id === "vp-normal").clasificacion, "CANDIDATA")
    } finally {
      connection.release()
      await pool.query("DROP TRIGGER test_fail_own_exclusion ON factura_eventos; DROP FUNCTION test_fail_own_exclusion()")
    }
    await pool.query(hide)
    const after = await pool.query(query)
    assert.equal(after.rows.find((row) => row.id === "vp-normal").clasificacion, "YA OCULTA")
    assert.equal(Number(after.rows.find((row) => row.id === "vp-normal").eventos_ocultacion_actual), 1)
    assert.equal(after.rows.filter((row) => row.clasificacion === "CONFLICTO").length, 4)
    await pool.query(hide)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'vp-normal'")).rows[0].n, 1)

    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const list = await listInvoices()
    const ids = (await list.json()).invoices.map((invoice) => invoice.id)
    assert.equal(ids.includes("vp-normal"), false)
    assert.equal(ids.includes("vp-otro"), true)
    const file = await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/vp-pdf"), {
      params: Promise.resolve({ fileId: "vp-pdf" }),
    })
    assert.equal(file.status, 404)
    const duplicate = manualForm("VP-1")
    duplicate.set("folio", "1")
    duplicate.set("supplierNit", ownNit)
    const duplicateResponse = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: duplicate }))
    assert.equal(duplicateResponse.status, 409)

    const operation = after.rows.find((row) => row.id === "vp-normal").ocultacion.operationId
    const reverse = (await readSql("ventas-propias-revertir.sql"))
      .replaceAll("REEMPLAZAR_ID_FACTURA", "vp-normal").replaceAll("REEMPLAZAR_ID_OPERACION", operation)
    await pool.query(reverse)
    const restored = await pool.query(query)
    assert.equal(restored.rows.find((row) => row.id === "vp-normal").clasificacion, "CANDIDATA")
    const state = (await pool.query("SELECT workflow_state FROM invoice_records WHERE id = 'vp-normal'")).rows[0].workflow_state
    assert.equal(state.dato, "conservar")
    assert.equal(state.comments.length, 1)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'vp-normal'")).rows[0].n, 2)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = 'vp-normal'")).rows[0].n, 1)
  })

  test("buzón agrega XML a la factura manual con el mismo CUFE sin duplicarla", async () => {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const cufe = "a".repeat(96)
    const form = manualForm("REG-CUFE-901")
    form.set("cufe", cufe)
    const created = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
    const createdBody = await created.json()
    assert.equal(created.status, 201, JSON.stringify(createdBody))

    const xml = `<Invoice><ID>REG-CUFE-901</ID><IssueDate>2026-12-01</IssueDate><UUID>${cufe}</UUID>
      <AccountingSupplierParty><RegistrationName>Proveedor prueba</RegistrationName><CompanyID>900123456</CompanyID></AccountingSupplierParty>
      <AccountingCustomerParty><RegistrationName>Receptor</RegistrationName><CompanyID>901373083</CompanyID></AccountingCustomerParty>
      <InvoiceLine><Description>Servicio</Description></InvoiceLine></Invoice>`
    const zip = zipSync({ "documento.xml": strToU8(xml), "documento.pdf": strToU8("%PDF-1.4") })
    globalThis.fetch = async (input) => {
      const target = String(input)
      if (target.includes("/mailFolders/inbox/")) return Response.json({ value: [{ id: "correo-cufe-901", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true }] })
      if (target.includes("/mailFolders/junkemail/")) return Response.json({ value: [] })
      if (target.includes("/attachments/adjunto-cufe-901")) return Response.json({ id: "adjunto-cufe-901", name: "archivo.zip", contentBytes: Buffer.from(zip).toString("base64") })
      if (target.includes("/attachments?")) return Response.json({ value: [{ id: "adjunto-cufe-901", name: "archivo.zip" }] })
      throw new Error(`Llamada no prevista: ${target}`)
    }
    try {
      storageNameCollision = true
      const response = await syncInbox(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      assert.deepEqual(body.errors, [])
      const invoices = await pool.query("SELECT id FROM invoice_records WHERE lower(trim(cufe)) = $1", [cufe])
      assert.deepEqual(invoices.rows, [{ id: createdBody.id }])
      const files = await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = $1 ORDER BY file_kind", [createdBody.id])
      assert.deepEqual(files.rows.map((row) => row.file_kind), ["pdf", "xml"])
      const xmlFile = (await pool.query("SELECT filename, object_key FROM invoice_files WHERE invoice_id = $1 AND file_kind = 'xml'", [createdBody.id])).rows[0]
      assert.match(xmlFile.filename, /-collision-test\.xml$/)
      assert.ok(xmlFile.object_key.endsWith(`/${xmlFile.filename}`))
    } finally {
      storageNameCollision = false
      globalThis.fetch = originalFetch
    }
  })

  test("carga masiva reutiliza CUFE existente y adjunta PDF faltante", async () => {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const cufe = "b".repeat(96)
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, supplier_nit, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
      VALUES ('bulk-existing', $1, 'BULK-902', 'BULK-902', 'Proveedor prueba', '900123456', $1,
        '2026-12-10', 'Receptor', '901373083', 'buzon', 'bulk-message', 'bulk-attachment')`, [cufe])
    await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
      VALUES ('bulk-xml', 'bulk-existing', 'factura.xml', 'xml', 'application/xml', 'invoices/bulk-folder/factura.xml', 1)`)
    const form = manualForm("BULK-902")
    form.set("cufe", ` ${cufe.toUpperCase()} `)
    form.set("source", "dian_bulk")
    const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.deepEqual(body, { id: "bulk-existing", reused: true, attached: true })
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE lower(btrim(cufe)) = $1", [cufe])).rows[0].n, 1)
    assert.deepEqual((await pool.query("SELECT file_kind FROM invoice_files WHERE invoice_id = 'bulk-existing' ORDER BY file_kind")).rows.map((row) => row.file_kind), ["pdf", "xml"])
    const manual = manualForm("OTRA-902")
    manual.set("cufe", cufe)
    const rejected = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: manual }))
    assert.equal(rejected.status, 409)
  })

  test("exclusión genérica oculta bandeja y conciliación y bloquea una nueva radicación", async () => {
    const cufe = "c".repeat(96)
    const form = manualForm("HIDDEN-903")
    form.set("cufe", cufe)
    const created = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
    const { id } = await created.json()
    assert.equal(created.status, 201)
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state || '{"invoiceExclusion":{"reason":"DUPLICADO"}}'::jsonb WHERE id = $1`, [id])
    const list = await listInvoices(new Request("http://localhost/api/invoices"))
    const listBody = await list.json()
    assert.equal(list.status, 200)
    assert.ok(!listBody.invoices.some((invoice) => invoice.id === id))
    const duplicate = manualForm("HIDDEN-OTHER-903")
    duplicate.set("cufe", cufe)
    const rejected = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: duplicate }))
    assert.equal(rejected.status, 409)
    assert.match((await rejected.json()).error, /oculta/)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("DIAN")
    sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total", "Fecha Recepción"])
    sheet.addRow(["Factura electrónica", cufe, "HIDDEN-903", "", "900123456", "Proveedor prueba", "901373083", "Receptor", 100, "2026-12-10"])
    const report = new FormData()
    report.set("file", new File([await workbook.xlsx.writeBuffer()], "reporte.xlsx"))
    const conciliation = await conciliate(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: report }))
    const body = await conciliation.json()
    assert.equal(conciliation.status, 200, JSON.stringify(body))
    assert.equal(body.totalRows, 0)
    assert.equal(body.missingDocuments, 0)
    assert.equal(body.alreadyRadicated, 0)

    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, supplier_nit, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
      VALUES ('visible-903', 'visible-903', 'HIDDEN-903', 'HIDDEN-903', 'Proveedor prueba', '900123456', $1,
        '2026-12-10', 'Receptor', '901373083', 'buzon', 'visible-message', 'visible-attachment')`, [cufe])
    const reportAgain = new FormData()
    reportAgain.set("file", new File([await workbook.xlsx.writeBuffer()], "reporte.xlsx"))
    const visibleResponse = await conciliate(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: reportAgain }))
    const visibleBody = await visibleResponse.json()
    assert.equal(visibleResponse.status, 200, JSON.stringify(visibleBody))
    assert.equal(visibleBody.totalRows, 1)
    assert.equal(visibleBody.alreadyRadicated, 1)
  })

  test("radicación simultánea respeta el índice de CUFE y devuelve conflicto claro", async () => {
    await pool.query(await readFile(new URL("../docs/ajustes-dic-2026/cufe-indice.sql", import.meta.url), "utf8"))
    const cufe = "d".repeat(96)
    const form = manualForm("RACE-904")
    form.set("cufe", cufe)
    beforeUpload = async () => {
      await pool.query(`INSERT INTO invoice_records
        (id, source_key, number, folio, supplier, cufe, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id)
        VALUES ('race-winner', 'race-winner', 'RACE-OTHER', 'RACE-OTHER', 'Proveedor', $1,
          '2026-12-10', 'Receptor', '901373083', 'buzon', 'race-message', 'race-attachment')`, [cufe])
    }
    const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
    const body = await response.json()
    assert.equal(response.status, 409, JSON.stringify(body))
    assert.match(body.error, /CUFE/)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE cufe = $1", [cufe])).rows[0].n, 1)
  })

  test("radicación DIAN con y sin CUFE usa PUT directo de Graph y respeta el índice", async () => {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const oldDrive = process.env.SHAREPOINT_DRIVE_ID
    process.env.SHAREPOINT_DRIVE_ID = "test-drive"
    useRealStorage = true
    globalThis.fetch = async (input, options = {}) => {
      const url = String(input)
      if (url.includes("/root:/") && !options.method) return url.endsWith(".pdf") ? new Response(null, { status: 404 }) : Response.json({ id: "folder-id" })
      if (options.method === "PUT" && url.endsWith(":/content")) return Response.json({ name: decodeURIComponent(url.replace(/:\/content$/, "").split("/").at(-1)) }, { status: 201 })
      throw new Error("Llamada de Graph no prevista")
    }
    try {
      for (const [folio, cufe] of [["3241", "f".repeat(96)], ["3242", ""]]) {
        const form = manualForm(`RYG-${folio}`)
        form.set("prefix", "RYG")
        form.set("folio", folio)
        form.set("supplierNit", "800205179")
        form.set("cufe", cufe)
        form.set("source", "dian_bulk")
        form.set("file", new File(["%PDF-1.4 test"], `800205179_RYG_${folio}.pdf`, { type: "application/pdf" }))
        const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
        const body = await response.json()
        assert.equal(response.status, 201, JSON.stringify(body))
        const result = await pool.query("SELECT cufe FROM invoice_records WHERE id = $1", [body.id])
        assert.equal(result.rows[0].cufe, cufe || null)
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [body.id])).rows[0].n, 1)
      }
    } finally {
      useRealStorage = false
      globalThis.fetch = originalFetch
      if (oldDrive === undefined) delete process.env.SHAREPOINT_DRIVE_ID
      else process.env.SHAREPOINT_DRIVE_ID = oldDrive
    }
  })

  test("fallo de Graph en radicación registra código y etapa sin datos sensibles", async (t) => {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const oldDrive = process.env.SHAREPOINT_DRIVE_ID
    process.env.SHAREPOINT_DRIVE_ID = "test-drive"
    useRealStorage = true
    const logs = []
    t.mock.method(console, "error", (...args) => logs.push(args))
    let attempts = 0
    globalThis.fetch = async (input, options = {}) => {
      if (String(input).endsWith(".pdf") && !options.method) {
        attempts += 1
        return Response.json({ error: { code: "accessDenied", message: "dato sensible" } }, { status: 409 })
      }
      if (String(input).includes("/root:/") && !options.method) return Response.json({ id: "folder-id" })
      throw new Error("Llamada de Graph no prevista")
    }
    try {
      const form = manualForm("DATO-PRIVADO")
      form.set("source", "dian_bulk")
      const response = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: form }))
      assert.equal(response.status, 500)
      assert.equal(attempts, 1)
      const diagnostic = logs.find(([message]) => message === "No fue posible registrar la factura manualmente:")?.[1]
      assert.deepEqual(diagnostic, {
        phase: "subir_pdf", category: "sharepoint", operation: "comprobar_archivo",
        httpStatus: 409, graphCode: "accessDenied",
      })
      assert.doesNotMatch(JSON.stringify(logs), /DATO-PRIVADO|dato sensible|900123456/)
    } finally {
      useRealStorage = false
      globalThis.fetch = originalFetch
      if (oldDrive === undefined) delete process.env.SHAREPOINT_DRIVE_ID
      else process.env.SHAREPOINT_DRIVE_ID = oldDrive
    }
  })

  test("edición de CUFE y datos que renombrarían archivos se guarda por separado", async () => {
    const id = await create("EDIT-RACE-905")
    const before = (await pool.query("SELECT object_key FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].object_key
    const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { cufe: "e".repeat(96), supplier: "Otro proveedor" } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(response.status, 409)
    assert.match((await response.json()).error, /por separado/)
    const invoice = (await pool.query("SELECT cufe, supplier FROM invoice_records WHERE id = $1", [id])).rows[0]
    assert.equal(invoice.cufe, "cufe-EDIT-RACE-905")
    assert.equal(invoice.supplier, "Proveedor prueba")
    assert.equal((await pool.query("SELECT object_key FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].object_key, before)
    const cufeOnly = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: {
        cufe: "e".repeat(96), number: "EDIT-RACE-905", prefix: "", folio: "EDIT-RACE-905",
        supplier: "Proveedor prueba", issueDate: "2026-12-01",
      } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(cufeOnly.status, 200, await cufeOnly.text())
    assert.equal((await pool.query("SELECT object_key FROM invoice_files WHERE invoice_id = $1", [id])).rows[0].object_key, before)
  })

  test("editar datos renombra solo primarios activos en sus propias carpetas", async () => {
    const id = await create("EDIT-MULTI-906")
    for (const [kind, folder] of [["xml", "xml-activo"], ["replaced_pdf", "compartida"], ["replaced_xml", "compartida"], ["support", "compartida"], ["causation_document", "compartida"]]) {
      await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
        VALUES ($1, $2, $3, $4, 'application/octet-stream', $5, 1)`,
      [`${id}-${kind}`, id, `multi-${kind}`, kind, `invoices/${folder}/multi-${kind}`])
    }
    renameRequests.length = 0
    const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { supplier: "Proveedor editado" } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(response.status, 200, await response.text())
    assert.equal(renameRequests.length, 2)
    assert.deepEqual(renameRequests.flatMap(([files]) => files.map((file) => file.fileKind)).sort(), ["pdf", "xml"])
    assert.ok(renameRequests.every(([files, , folder]) => files.every((file) => file.objectKey.split("/")[1] === folder)))
    assert.ok(renameRequests.every(([, , folder]) => folder !== "compartida"))
  })

  test("los controles internos de buzón, radicación manual/carga masiva y conciliación detectan duplicados anteriores al corte", async () => {
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    const manual = manualForm("PRE-1")
    manual.set("prefix", "PRE")
    manual.set("folio", "1")
    manual.set("cufe", "cufe-prelaunch")
    const manualResponse = await createInvoice(new Request("http://localhost/api/invoices", { method: "POST", body: manual }))
    assert.equal(manualResponse.status, 409)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE cufe = 'cufe-prelaunch'")).rows[0].n, 1)

    const xml = `<Invoice><ID>PRE-1</ID><IssueDate>2026-11-29</IssueDate><UUID>cufe-prelaunch</UUID>
      <AccountingSupplierParty><RegistrationName>Proveedor histórico</RegistrationName><CompanyID>900123456</CompanyID></AccountingSupplierParty>
      <AccountingCustomerParty><RegistrationName>Receptor</RegistrationName><CompanyID>901373083</CompanyID></AccountingCustomerParty>
      <InvoiceLine><Description>Servicio</Description></InvoiceLine></Invoice>`
    const zip = zipSync({ "documento.xml": strToU8(xml), "documento.pdf": strToU8("%PDF-1.4") })
    globalThis.fetch = async (input) => {
      const target = String(input)
      if (target.includes("/mailFolders/inbox/")) return Response.json({ value: [{ id: "correo-prelaunch-dup", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true }] })
      if (target.includes("/mailFolders/junkemail/")) return Response.json({ value: [] })
      if (target.includes("/attachments/adjunto-prelaunch")) return Response.json({ id: "adjunto-prelaunch", name: "archivo.zip", contentBytes: Buffer.from(zip).toString("base64") })
      if (target.includes("/attachments?")) return Response.json({ value: [{ id: "adjunto-prelaunch", name: "archivo.zip" }] })
      throw new Error(`Llamada no prevista: ${target}`)
    }
    try {
      const syncResponse = await syncInbox(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
      const syncBody = await syncResponse.json()
      assert.equal(syncResponse.status, 200, JSON.stringify(syncBody))
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_records WHERE cufe = 'cufe-prelaunch'")).rows[0].n, 1)
      assert.equal((await pool.query('SELECT stage, "current_role" FROM invoice_records WHERE id = \'prelaunch-invoice\'')).rows[0].current_role, "Aprobador")
    } finally {
      globalThis.fetch = originalFetch
    }

    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("DIAN")
    sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total", "Fecha Recepción"])
    sheet.addRow(["Factura electrónica", "cufe-prelaunch", "1", "PRE", "900123456", "Proveedor histórico", "901373083", "Receptor", 100, "2026-12-02"])
    sheet.addRow(["Factura electrónica", "cufe-old-unmatched", "2", "PRE", "900123456", "Proveedor antiguo", "901373083", "Receptor", 100, "2026-11-30"])
    const form = new FormData()
    form.set("file", new File([await workbook.xlsx.writeBuffer()], "reporte-prelaunch.xlsx"))
    const conciliation = await conciliate(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form }))
    const conciliationBody = await conciliation.json()
    assert.equal(conciliation.status, 200, JSON.stringify(conciliationBody))
    assert.equal(conciliationBody.totalRows, 0)
    assert.equal(conciliationBody.invoiceRows, 0)
    assert.equal(conciliationBody.missingDocuments, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations WHERE invoice_id = 'prelaunch-invoice'")).rows[0].n, 1)
    assert.equal((await eventTypes("prelaunch-invoice")).length, 2)
  })

  test("actualización de factura guarda su evento transaccional", async () => {
    const id = await create("104")
    const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Legalizaciones", stage: "En revisión" } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(response.status, 200, await response.text())
    assert.ok((await eventTypes(id)).includes("envio_legalizaciones"))
  })

  test("envío a preparación tiene tipo distinto aun si incluye causación", async () => {
    const id = await create("110")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [id])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const missingPdf = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Preparación de pago", stage: "En revisión", causationDocument: "CP-123" } }),
    }), params)
    assert.equal(missingPdf.status, 400)
    const rejectedHistoryField = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { causationDocument: "CP-123", causationDocumentHistory: [] } }),
    }), params)
    assert.equal(rejectedHistoryField.status, 400)
    assert.match((await rejectedHistoryField.json()).error, /campos no permitidos/)
    const saveNumber = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        updates: { causationDocument: "CP-123", lastMovement: "Documento de causación guardado: CP-123" },
      }),
    }), params)
    assert.equal(saveNumber.status, 200, await saveNumber.text())
    await uploadFile(causationFileRequest(id), params)
    const net = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: { netAmount: 100 } }),
    }), params)
    assert.equal(net.status, 200, await net.text())
    const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        updates: {
          currentRole: "Preparación de pago",
          stage: "En revisión",
          lastMovement: "Documento causado y enviado a Preparación de pago.",
        },
      }),
    }), params)
    assert.equal(response.status, 200, await response.text())
    assert.ok((await eventTypes(id)).includes("envio_preparacion_pago"))
  })

  test("Contabilidad puede enviar a Legalizaciones y devolver al Aprobador con campos permitidos", async () => {
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }

    const legalizationId = await create("contabilidad-legalizaciones")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [legalizationId])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const sendToLegalizations = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        updates: {
          currentRole: "Legalizaciones",
          stage: "En revisión",
          lastMovement: "Documento enviado a Legalizaciones.",
        },
      }),
    }), { params: Promise.resolve({ invoiceId: legalizationId }) })
    assert.equal(sendToLegalizations.status, 200, await sendToLegalizations.text())
    assert.ok((await eventTypes(legalizationId)).includes("envio_legalizaciones"))

    const returnId = await create("contabilidad-devolver-aprobador")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión',
      workflow_state = '{"approverArea":"Datos","approverAssignmentMode":"group"}'::jsonb WHERE id = $1`, [returnId])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const returnToApprover = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        updates: {
          currentRole: "Aprobador",
          stage: "En revisión",
          accountingReturnReason: "Falta soporte del aprobador.",
          returnReasonCategory: "Falta de documentos o soportes",
          lastMovement: "Factura devuelta al Aprobador por Contabilidad.",
        },
      }),
    }), { params: Promise.resolve({ invoiceId: returnId }) })
    assert.equal(returnToApprover.status, 200, await returnToApprover.text())
    assert.ok((await eventTypes(returnId)).includes("devolucion"))
  })

  async function readyForPayment(id) {
    const causationFileId = `causation-${id}`
    await pool.query(`INSERT INTO invoice_files
      (id, invoice_id, filename, file_kind, content_type, object_key, size)
      VALUES ($1, $2, 'causacion.pdf', 'causation_document', 'application/pdf', $3, 10)`,
    [causationFileId, id, `invoices/${id}/causacion.pdf`])
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Preparación de pago', stage = 'En revisión',
      workflow_state = $2::jsonb WHERE id = $1`, [
      id,
      JSON.stringify({ causationDocument: "CP-123", causationDocumentFileId: causationFileId, netAmount: 100, netAmountRecordedByRole: "Contabilidad" }),
    ])
  }
  function paymentRequest(ids) {
    return new Request("http://localhost/api/payment-batches", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ invoiceIds: ids, paymentDate: "2026-12-20" }),
    })
  }
  test("corrección auditada y rechazo de nota desde Contabilidad", async () => {
    const id = await create("nota-contabilidad")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [id])
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const patch = (updates) => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates }),
    }), params)
    for (const role of ["Radicador", "Aprobador", "Preparación de pago", "Aprobación de pago", "Tesorería", "Legalizaciones", "Rechazos DIAN manuales", "Administrador", "Consulta global", "Dirección contable"]) {
      actor = { email: "otro@example.test", name: "Otro", role }
      assert.equal((await patch({ documentTypeCorrection: "Nota crédito", documentTypeCorrectionReason: "Corrección" })).status, 403, role)
    }
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    assert.equal((await patch({ documentTypeCorrection: "Nota crédito", documentTypeCorrectionReason: "" })).status, 400)
    const correction = await patch({ documentTypeCorrection: "Nota crédito", documentTypeCorrectionReason: "Comprobado en PDF" })
    assert.equal(correction.status, 200, await correction.text())
    const event = await pool.query(`SELECT metadata, motivo_comentario FROM factura_eventos
      WHERE factura_id = $1 AND tipo_evento = 'correccion_tipo_documental'`, [id])
    assert.equal(event.rows[0].metadata.documentTypeBefore, "Factura electrónica")
    assert.equal(event.rows[0].metadata.documentTypeAfter, "Nota crédito")
    assert.equal(event.rows[0].motivo_comentario, "Comprobado en PDF")
    const send = { currentRole: "Rechazos DIAN manuales", stage: "Por rechazar", rejectionReason: "Nota aplicada", returnReasonCategory: "Nota crédito aplicada" }
    assert.equal((await patch(send)).status, 400)
    const accepted = await patch({ ...send, relatedDocumentReference: "FAC-10" })
    assert.equal(accepted.status, 200, await accepted.text())
    actor = { email: "rechazos@example.test", name: "Rechazos", role: "Rechazos DIAN manuales" }
    const archived = await patch({ stage: "Archivada" })
    assert.equal(archived.status, 200, await archived.text())
    const row = (await pool.query("SELECT document_type, related_document_reference, stage FROM invoice_records WHERE id = $1", [id])).rows[0]
    assert.deepEqual(row, { document_type: "Nota crédito", related_document_reference: "FAC-10", stage: "Archivada" })
    const other = await create("factura-no-rechazo")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [other])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const forbidden = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: { ...send, relatedDocumentReference: "FAC-10" } }),
    }), { params: Promise.resolve({ invoiceId: other }) })
    assert.equal(forbidden.status, 403)
  })

  test("rechazo del Aprobador sigue exigiendo nota crédito adjunta", async () => {
    const id = await create("rechazo-aprobador")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobador', stage = 'En revisión',
      assigned_to = 'aprobador@example.test' WHERE id = $1`, [id])
    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const updates = {
      currentRole: "Rechazos DIAN manuales", stage: "Por rechazar", rejectionReason: "Factura incorrecta",
      returnReasonCategory: "Datos incompletos o incorrectos",
    }
    const patch = () => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates }),
    }), params)
    assert.equal((await patch()).status, 400)
    const form = new FormData()
    form.set("kind", "rejection_credit_note")
    form.set("file", new File(["%PDF-1.4 nota"], "nota.pdf", { type: "application/pdf" }))
    const uploaded = await uploadFile(new Request("http://localhost/api/invoices/test/files", { method: "POST", body: form }), params)
    assert.equal(uploaded.status, 201, await uploaded.text())
    const response = await patch()
    assert.equal(response.status, 200, await response.text())
  })

  test("neto exige entero, confirmación y permisos; lote bloquea los faltantes", async () => {
    const id = await create("neto-permisos")
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad', stage = 'En revisión' WHERE id = $1`, [id])
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const patch = (updates) => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates }),
    }), params)
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    for (const netAmount of ["", -1, 0.5, null]) assert.equal((await patch({ netAmount })).status, 400)
    assert.equal((await patch({ netAmount: 101 })).status, 400)
    assert.equal((await patch({ netAmount: 101, netAmountConfirmed: true })).status, 200)
    assert.equal((await patch({ netAmount: 0 })).status, 200)
    const netEvents = await pool.query(`SELECT metadata FROM factura_eventos WHERE factura_id = $1 AND tipo_evento = 'actualizacion_valor_neto' ORDER BY fecha_hora`, [id])
    assert.equal(netEvents.rows[0].metadata.netAmountBefore, null)
    assert.equal(netEvents.rows[1].metadata.netAmountBefore, 101)
    assert.equal(netEvents.rows[1].metadata.netAmountAfter, 0)
    for (const role of ["Radicador", "Aprobador", "Aprobación de pago", "Tesorería", "Legalizaciones", "Rechazos DIAN manuales", "Administrador", "Consulta global", "Dirección contable"]) {
      actor = { email: "otro@example.test", name: "Otro", role }
      assert.equal((await patch({ netAmount: 10 })).status, 403, role)
    }
    await readyForPayment(id)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    assert.equal((await patch({ netAmount: 20 })).status, 403)
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'netAmount' - 'netAmountRecordedByRole' WHERE id = $1`, [id])
    const blocked = await preparePayment(paymentRequest([id]))
    assert.equal(blocked.status, 400)
    assert.deepEqual((await blocked.json()).missingNetInvoices.map((item) => item.number), ["neto-permisos"])
    assert.equal((await patch({ netAmount: 0 })).status, 200)
    assert.equal((await patch({ netAmount: 10 })).status, 200)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Contabilidad' WHERE id = $1`, [id])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    assert.equal((await patch({ netAmount: 20 })).status, 200)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Preparación de pago' WHERE id = $1`, [id])
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    assert.equal((await patch({ netAmount: 30 })).status, 403)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobación de pago' WHERE id = $1`, [id])
    assert.equal((await patch({ netAmount: 20 })).status, 403)
  })

  test("documentos antiguos sin neto continúan en aprobación y Tesorería; al volver a Preparación se completa", async () => {
    const id = await create("historica-sin-neto-aprobacion")
    await readyForPayment(id)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobación de pago',
      workflow_state = workflow_state - 'netAmount' - 'netAmountRecordedByRole' WHERE id = $1`, [id])
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const patch = (updates) => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates }),
    }), params)
    actor = { email: "aprobacion-pago@example.test", name: "Aprobación", role: "Aprobación de pago" }
    const returned = await patch({ currentRole: "Preparación de pago", stage: "En revisión", paymentApprovalStatus: "Pendiente" })
    assert.equal(returned.status, 200, await returned.text())
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    assert.equal((await patch({ netAmount: 0 })).status, 200)

    const paid = await create("historica-sin-neto-tesoreria")
    await readyForPayment(paid)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    assert.equal((await preparePayment(paymentRequest([paid]))).status, 200)
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'netAmount' - 'netAmountRecordedByRole' WHERE id = $1`, [paid])
    const paidParams = { params: Promise.resolve({ invoiceId: paid }) }
    actor = { email: "aprobacion-pago@example.test", name: "Aprobación", role: "Aprobación de pago" }
    const approval = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: { currentRole: "Tesorería", stage: "En pago", paymentApprovalStatus: "Aprobada" } }),
    }), paidParams)
    assert.equal(approval.status, 200, await approval.text())
    actor = { email: "tesoreria@example.test", name: "Tesorería", role: "Tesorería" }
    const treasuryReturn = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: {
        currentRole: "Contabilidad", stage: "En revisión", treasuryReturnReason: "Revisar",
        returnReasonCategory: "Datos incompletos o incorrectos",
      } }),
    }), paidParams)
    assert.equal(treasuryReturn.status, 200, await treasuryReturn.text())
  })

  test("devolución de Preparación es atómica, conserva el lote y notifica al causante activo", async () => {
    const id = await create("devolucion-preparacion")
    await readyForPayment(id)
    await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, usuario_id, rol)
      VALUES ($1, 'causacion', 'contabilidad@example.test', 'Contabilidad')`, [id])
    await pool.query(`INSERT INTO payment_batches (id, payment_date, created_by) VALUES ('lote-devolucion', '2026-12-20', 'pagos@example.test')`)
    await pool.query(`INSERT INTO payment_batch_items (batch_id, invoice_id, active) VALUES ('lote-devolucion', $1, true)`, [id])
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state || '{"paymentBatchId":"lote-devolucion","paymentDate":"2026-12-20"}'::jsonb WHERE id = $1`, [id])
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const updates = { currentRole: "Contabilidad", stage: "En revisión", preparationReturnReason: "Corregir valor", returnReasonCategory: "Datos incompletos o incorrectos" }
    const patch = () => updateInvoice(new Request("http://localhost/api/invoices/test", { method: "PATCH", body: JSON.stringify({ updates }) }), params)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    await pool.query(`CREATE FUNCTION test_fail_return_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'fallo notificación de prueba'; END $$`)
    await pool.query(`CREATE TRIGGER test_fail_return_notification BEFORE INSERT ON workflow_notifications
      FOR EACH ROW EXECUTE FUNCTION test_fail_return_notification()`)
    try {
      assert.equal((await patch()).status, 500)
      assert.equal((await pool.query('SELECT "current_role" FROM invoice_records WHERE id = $1', [id])).rows[0].current_role, "Preparación de pago")
      assert.equal((await pool.query("SELECT active FROM payment_batch_items WHERE invoice_id = $1", [id])).rows[0].active, true)
      assert.ok(!(await eventTypes(id)).includes("devolucion"))
    } finally {
      await pool.query("DROP TRIGGER test_fail_return_notification ON workflow_notifications")
    }
    const returned = await patch()
    assert.equal(returned.status, 200, await returned.text())
    const row = (await pool.query('SELECT "current_role", workflow_state FROM invoice_records WHERE id = $1', [id])).rows[0]
    assert.equal(row.current_role, "Contabilidad")
    assert.equal(row.workflow_state.paymentBatchId, undefined)
    assert.equal(row.workflow_state.causationDocument, "CP-123")
    assert.equal(row.workflow_state.netAmount, 100)
    assert.equal((await pool.query("SELECT active FROM payment_batch_items WHERE invoice_id = $1", [id])).rows[0].active, false)
    assert.equal((await pool.query("SELECT recipient_email FROM workflow_notifications WHERE invoice_id = $1", [id])).rows[0].recipient_email, "contabilidad@example.test")
    assert.ok((await eventTypes(id)).includes("devolucion"))
  })

  test("devolución sin lote usa destinatarios activos si el causante ya no es elegible", async () => {
    const id = await create("devolucion-sin-lote")
    await readyForPayment(id)
    await pool.query(`INSERT INTO app_users (email, roles, active) VALUES
      ('causante-inactivo@example.test', '["Contabilidad"]', false),
      ('segundo-contable@example.test', '["Contabilidad"]', true)`)
    await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, usuario_id, rol)
      VALUES ($1, 'causacion', 'causante-inactivo@example.test', 'Contabilidad')`, [id])
    const params = { params: Promise.resolve({ invoiceId: id }) }
    const send = (reason) => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", body: JSON.stringify({ updates: {
        currentRole: "Contabilidad", stage: "En revisión", preparationReturnReason: reason,
        returnReasonCategory: "Datos incompletos o incorrectos",
      } }),
    }), params)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    assert.equal((await send("")).status, 400)
    const returned = await send("Ajustar causación")
    assert.equal(returned.status, 200, await returned.text())
    const recipients = (await pool.query("SELECT recipient_email FROM workflow_notifications WHERE invoice_id = $1 ORDER BY recipient_email", [id])).rows.map((row) => row.recipient_email)
    assert.ok(recipients.includes("contabilidad@example.test"))
    assert.ok(recipients.includes("segundo-contable@example.test"))
    assert.ok(!recipients.includes("causante-inactivo@example.test"))
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_batch_items WHERE invoice_id = $1", [id])).rows[0].n, 0)
    assert.equal((await listPendingApprovals()).status, 200)
  })
  test("lote registra eventos y ante conflicto revierte lote, movimientos y eventos", async () => {
    const one = await create("105")
    const two = await create("106")
    await readyForPayment(one)
    await readyForPayment(two)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    const ok = await preparePayment(paymentRequest([one, two]))
    assert.equal(ok.status, 200, await ok.text())
    assert.ok((await eventTypes(one)).includes("creacion_lote_pago"))
    assert.ok((await eventTypes(two)).includes("creacion_lote_pago"))

    const three = await create("107")
    const four = await create("108")
    await readyForPayment(three)
    await readyForPayment(four)
    beforeBatch = () => pool.query(`UPDATE invoice_records SET updated_at = 'otro-cambio' WHERE id = $1`, [four])
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    const conflict = await preparePayment(paymentRequest([three, four]))
    assert.equal(conflict.status, 409, await conflict.text())
    const row = await pool.query('SELECT "current_role" FROM invoice_records WHERE id = $1', [three])
    assert.equal(row.rows[0].current_role, "Preparación de pago")
    assert.ok(!(await eventTypes(three)).includes("creacion_lote_pago"))
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_batch_items WHERE invoice_id = ANY($1::text[])", [[three, four]])).rows[0].n, 0)
  })

  test("Preparación consulta lotes pendientes en solo lectura y solo descarga sus archivos elegibles", async () => {
    const pending = await create("seguimiento-pendiente")
    const waiting = await create("seguimiento-espera")
    const otherBatch = await create("seguimiento-otro")
    const unbatched = await create("seguimiento-sin-lote")
    const inPreparation = await create("seguimiento-en-preparacion")
    for (const id of [pending, waiting, otherBatch]) await readyForPayment(id)
    await readyForPayment(inPreparation)
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Aprobación de pago', stage = 'En revisión',
      workflow_state = '{"paymentApprovalStatus":"Pendiente"}'::jsonb WHERE id = $1`, [unbatched])
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    const first = await preparePayment(paymentRequest([pending, waiting]))
    assert.equal(first.status, 200, await first.clone().text())
    const firstBatch = await first.json()
    actor = { email: "otro@example.test", name: "Otro", role: "Preparación de pago" }
    const second = await preparePayment(paymentRequest([otherBatch]))
    assert.equal(second.status, 200, await second.clone().text())
    const secondBatch = await second.json()
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state || '{"paymentApprovalStatus":"En espera"}'::jsonb WHERE id = $1`, [waiting])
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'causationDocument' WHERE id = $1`, [waiting])
    await pool.query(`UPDATE invoice_records SET workflow_state = workflow_state - 'netAmount' WHERE id = $1`, [waiting])

    const request = () => new Request("http://localhost/api/invoices?view=payment-approval")
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    const response = await listInvoices(request())
    assert.equal(response.status, 200, await response.clone().text())
    const rows = (await response.json()).invoices
    const own = rows.find((invoice) => invoice.id === pending)
    const held = rows.find((invoice) => invoice.id === waiting)
    const other = rows.find((invoice) => invoice.id === otherBatch)
    assert.ok(!rows.some((invoice) => invoice.id === unbatched || invoice.id === inPreparation))
    assert.equal(own.paymentBatchId, firstBatch.batchId)
    assert.equal(own.paymentBatchCreatedBy, "pagos@example.test")
    assert.ok(own.paymentBatchCreatedAt)
    assert.equal(own.paymentDate, "2026-12-20")
    assert.equal(own.causationDocument, "CP-123")
    assert.deepEqual(own.paymentBatchTotals, { billed: 200, net: 100, missing: 1 })
    assert.equal(held.paymentApprovalStatus, "En espera")
    assert.equal(held.causationDocument, undefined)
    assert.equal(other.paymentBatchId, secondBatch.batchId)
    assert.equal(other.paymentBatchCreatedBy, "otro@example.test")
    assert.ok(!(await (await listInvoices()).json()).invoices.some((invoice) => invoice.id === pending))

    const params = { params: Promise.resolve({ fileId: `causation-${pending}` }) }
    assert.equal((await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/test"), params)).status, 200)
    const invoiceParams = { params: Promise.resolve({ invoiceId: pending }) }
    const update = (updates) => updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ updates }),
    }), invoiceParams)
    assert.notEqual((await update({ causationDocument: "CP-999" })).status, 200)
    assert.equal((await update({ comments: [] })).status, 403)
    assert.equal((await uploadFile(fileRequest(), invoiceParams)).status, 403)
    assert.notEqual((await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { causationDocument: "CP-999" } }),
    }), { params: Promise.resolve({ invoiceId: inPreparation }) })).status, 200)

    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    assert.equal((await listInvoices(request())).status, 403)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    assert.equal((await listInvoices(request())).status, 403)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    await pool.query(`UPDATE invoice_records SET workflow_state = jsonb_set(workflow_state, '{paymentApprovalStatus}', '"Aprobada"') WHERE id = $1`, [otherBatch])
    assert.ok(!(await (await listInvoices(request())).json()).invoices.some((invoice) => invoice.id === otherBatch))
    assert.equal((await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/test"), {
      params: Promise.resolve({ fileId: `causation-${otherBatch}` }),
    })).status, 403)
    await pool.query(`UPDATE payment_batch_items SET active = false WHERE invoice_id = $1`, [pending])
    assert.equal((await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/test"), params)).status, 403)
    assert.ok(!(await (await listInvoices(request())).json()).invoices.some((invoice) => invoice.id === pending))
    await pool.query(`UPDATE invoice_records SET workflow_state = jsonb_set(workflow_state, '{paymentBatchId}', '"inconsistente"') WHERE id = $1`, [waiting])
    assert.ok(!(await (await listInvoices(request())).json()).invoices.some((invoice) => invoice.id === waiting))
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Tesorería', stage = 'En pago' WHERE id = $1`, [otherBatch])
    assert.ok(!(await (await listInvoices(request())).json()).invoices.some((invoice) => invoice.id === otherBatch))
    assert.equal((await downloadInvoiceFile(new Request("http://localhost/api/inbox/files/test"), {
      params: Promise.resolve({ fileId: `causation-${otherBatch}` }),
    })).status, 403)
  })

  test("buzón registra radicación y eventos de sus archivos", async () => {
    const xml = `<Invoice><ID>FE-900</ID><IssueDate>2026-12-01</IssueDate>
      <UUID>cufe-buzon</UUID><AccountingSupplierParty><RegistrationName>Proveedor</RegistrationName><CompanyID>900123456</CompanyID></AccountingSupplierParty>
      <AccountingCustomerParty><RegistrationName>Receptor</RegistrationName><CompanyID>901373083</CompanyID></AccountingCustomerParty>
      <InvoiceLine><Description>Servicio</Description></InvoiceLine></Invoice>`
    const zip = zipSync({ "documento.xml": strToU8(xml), "documento.pdf": strToU8("%PDF-1.4") })
    globalThis.fetch = async (input) => {
      const target = String(input)
      if (target.includes("/mailFolders/inbox/")) return Response.json({ value: [{ id: "correo-test", receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true }] })
      if (target.includes("/mailFolders/junkemail/")) return Response.json({ value: [] })
      if (target.includes("/attachments/adjunto-test")) return Response.json({ id: "adjunto-test", name: "archivo.zip", contentBytes: Buffer.from(zip).toString("base64") })
      if (target.includes("/attachments?")) return Response.json({ value: [{ id: "adjunto-test", name: "archivo.zip" }] })
      throw new Error(`Llamada no prevista: ${target}`)
    }
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    try {
      const response = await syncInbox(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
      const body = await response.json()
      assert.equal(response.status, 200, JSON.stringify(body))
      assert.equal(body.processed, 1, JSON.stringify(body.errors))
      const result = await pool.query("SELECT invoice_id FROM ingestion_messages WHERE message_id = 'correo-test'")
      const types = await eventTypes(result.rows[0].invoice_id)
      assert.equal(types.filter((type) => type === "documento_cargado").length, 2)
      assert.ok(types.includes("radicacion"))
      await pool.query(`UPDATE invoice_records SET supplier = 'Proveedor no identificado', supplier_nit = '' WHERE id = $1`, [result.rows[0].invoice_id])
      const refresh = await syncInbox(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
      const refreshBody = await refresh.json()
      assert.equal(refreshBody.processed, 1, JSON.stringify(refreshBody.errors))
      assert.ok((await eventTypes(result.rows[0].invoice_id)).includes("actualizacion_metadatos_xml"))
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("buzón registra específicamente la asignación del consecutivo de cuenta de cobro", async () => {
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, received_at, recipient_name, recipient_nit, mailbox, source_message_id, source_attachment_id, document_type)
      VALUES ('cuenta-historica', 'support:cuenta-test:pdf-test', 'anterior', '123', 'Proveedor', '2026-12-11',
        'Receptor', '901373083', 'test', 'cuenta-test', 'pdf-test', 'Cuenta de cobro')`)
    globalThis.fetch = async (input) => {
      const target = String(input)
      if (target.includes("/mailFolders/inbox/")) return Response.json({ value: [{
        id: "cuenta-test", subject: "CUENTA DE COBRO | RECEPTOR_NIT=901373083 | PROVEEDOR_NIT=900123456 | PROVEEDOR=Prueba | REF=123",
        receivedDateTime: "2026-12-11T00:00:00Z", hasAttachments: true,
      }] })
      if (target.includes("/mailFolders/junkemail/")) return Response.json({ value: [] })
      if (target.includes("/attachments/pdf-test")) return Response.json({ id: "pdf-test", name: "cuenta.pdf", contentBytes: Buffer.from("%PDF-1.4").toString("base64") })
      if (target.includes("/attachments?")) return Response.json({ value: [{ id: "pdf-test", name: "cuenta.pdf" }] })
      throw new Error(`Llamada no prevista: ${target}`)
    }
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    try {
      const response = await syncInbox(new Request("http://localhost/api/inbox/sync", { method: "POST" }))
      const result = await response.json()
      assert.equal(result.processed, 1, JSON.stringify(result))
      assert.ok((await eventTypes("cuenta-historica")).includes("asignacion_consecutivo_cuenta_cobro"))
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("conciliación DIAN registra el evento de reporte", async () => {
    const id = await create("109")
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("DIAN")
    sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total"])
    sheet.addRow(["Factura electrónica", "cufe-109", "109", "", "900123456", "Proveedor prueba", "901373083", "Receptor", 100])
    sheet.addRow(["Factura electrónica", "cufe-historica", "H1", "", "900123456", "Proveedor", "901373083", "Receptor", 100])
    sheet.addRow(["Factura electrónica", "cufe-109", "109", "", "900123456", "Proveedor prueba", "901373083", "Receptor", 100])
    const bytes = await workbook.xlsx.writeBuffer()
    function request() {
      const form = new FormData()
      form.set("file", new File([bytes], "reporte.xlsx"))
      return new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form })
    }
    const responses = await Promise.all([conciliate(request()), conciliate(request())])
    for (const response of responses) assert.equal(response.status, 200, await response.text())
    assert.equal((await eventTypes(id)).filter((type) => type === "reporte_dian_cargado").length, 1)
    assert.equal((await pool.query(`SELECT c.confirmed_at = min(e.fecha_hora) AS coincide
      FROM dian_report_confirmations c JOIN factura_eventos e ON e.factura_id = c.invoice_id
      WHERE c.invoice_id = $1 AND e.tipo_evento = 'reporte_dian_cargado'
      GROUP BY c.confirmed_at`, [id])).rows[0].coincide, true)
    assert.equal((await eventTypes("historica")).filter((type) => type === "reporte_dian_cargado").length, 2)
    const repeated = await conciliate(request())
    assert.equal(repeated.status, 200, await repeated.text())
    assert.equal((await eventTypes(id)).filter((type) => type === "reporte_dian_cargado").length, 1)
  })

  test("reconcilia un evento DIAN escrito por el código anterior después de la migración", async () => {
    const id = await create("112")
    await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, fecha_hora)
      VALUES ($1, 'reporte_dian_cargado', '2026-12-06T09:00:00Z')`, [id])
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("DIAN")
    sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total"])
    sheet.addRow(["Factura electrónica", "cufe-112", "112", "", "900123456", "Proveedor", "901373083", "Receptor", 100])
    const form = new FormData()
    form.set("file", new File([await workbook.xlsx.writeBuffer()], "reporte.xlsx"))
    const response = await conciliate(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form }))
    assert.equal(response.status, 200, await response.text())
    assert.equal((await eventTypes(id)).filter((type) => type === "reporte_dian_cargado").length, 1)
    assert.equal((await pool.query("SELECT confirmed_at FROM dian_report_confirmations WHERE invoice_id = $1", [id])).rows[0].confirmed_at.toISOString(), "2026-12-06T09:00:00.000Z")
  })

  test("fallo del evento DIAN revierte la marca de confirmación", async () => {
    const id = await create("111")
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("DIAN")
    sheet.addRow(["Tipo de documento", "CUFE/CUDE", "Folio", "Prefijo", "NIT Emisor", "Nombre Emisor", "NIT Receptor", "Nombre Receptor", "Total"])
    sheet.addRow(["Factura electrónica", "cufe-111", "111", "", "900123456", "Proveedor", "901373083", "Receptor", 100])
    const bytes = await workbook.xlsx.writeBuffer()
    function request() {
      const form = new FormData()
      form.set("file", new File([bytes], "reporte.xlsx"))
      return new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form })
    }
    await pool.query(`CREATE FUNCTION test_fail_dian_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.tipo_evento = 'reporte_dian_cargado' THEN RAISE EXCEPTION 'fallo DIAN'; END IF; RETURN NEW; END $$`)
    await pool.query("CREATE TRIGGER test_fail_dian BEFORE INSERT ON factura_eventos FOR EACH ROW EXECUTE FUNCTION test_fail_dian_event()")
    try {
      assert.equal((await conciliate(request())).status, 500)
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM dian_report_confirmations WHERE invoice_id = $1", [id])).rows[0].n, 0)
    } finally {
      await pool.query("DROP TRIGGER test_fail_dian ON factura_eventos")
      await pool.query("DROP FUNCTION test_fail_dian_event()")
    }
    assert.equal((await conciliate(request())).status, 200)
    assert.equal((await eventTypes(id)).filter((type) => type === "reporte_dian_cargado").length, 1)
  })

  test("usuarios multiárea, bandeja, filtro, notificaciones y permisos conservan eventos", async () => {
    process.env.APP_ADMIN_EMAIL = "admin@example.test"
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const userRequest = (method, body) => new Request("http://localhost/api/users", {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })
    for (const [email, areas] of [
      ["multi@example.test", ["Datos", "Producción"]],
      ["simple@example.test", ["Producción"]],
      ["externo@example.test", ["Otra"]],
    ]) {
      const response = await createUser(userRequest("POST", { email, roles: ["Aprobador"], areas }))
      assert.equal(response.status, 201, await response.text())
    }
    const usersResponse = await listUsers()
    const users = (await usersResponse.json()).users
    assert.deepEqual(users.find((user) => user.email === "multi@example.test").areas.sort(), ["Datos", "Producción"])
    assert.equal(users.find((user) => user.email === "multi@example.test").legacyArea, undefined)
    let response = await editUser(userRequest("PATCH", { email: "migrado@example.test", areas: ["Datos", "Producción"] }))
    assert.equal(response.status, 200, await response.text())
    assert.equal((await pool.query("SELECT area FROM app_users WHERE email = 'migrado@example.test'")).rows[0].area, " Datos ")
    response = await editUser(userRequest("PATCH", { email: "migrado@example.test", areas: ["Datos"] }))
    assert.equal(response.status, 200, await response.text())
    assert.equal((await pool.query("SELECT area FROM app_users WHERE email = 'multi@example.test'")).rows[0].area, "")

    const ids = [await create("201"), await create("202"), await create("203")]
    async function assign(id, area, assignedTo = "") {
      const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ updates: { currentRole: "Aprobador", stage: "En revisión", area, assignedTo } }),
      }), { params: Promise.resolve({ invoiceId: id }) })
      assert.equal(response.status, 200, await response.text())
      assert.ok((await eventTypes(id)).includes("asignacion"))
    }
    await assign(ids[0], "Datos")
    await assign(ids[1], "Producción")
    await assign(ids[2], "Producción", "simple@example.test")
    const notified = await pool.query("SELECT recipient_email FROM workflow_notifications WHERE invoice_id = $1 ORDER BY recipient_email", [ids[1]])
    assert.deepEqual(notified.rows.map((row) => row.recipient_email), ["multi@example.test", "simple@example.test"])

    actor = { email: "multi@example.test", name: "Multi", role: "Aprobador" }
    response = await listInvoices()
    let invoices = (await response.json()).invoices.filter((invoice) => ids.includes(invoice.id))
    assert.deepEqual(invoices.map((invoice) => invoice.id).sort(), ids.slice(0, 2).sort())
    assert.deepEqual(invoices.filter((invoice) => matchesApprovalArea(invoice, "Producción")).map((invoice) => invoice.id), [ids[1]])
    assert.equal((await listEvents(new Request("http://localhost"), { params: Promise.resolve({ invoiceId: ids[2] }) })).status, 403)
    assert.equal((await uploadFile(fileRequest("area.pdf"), { params: Promise.resolve({ invoiceId: ids[1] }) })).status, 201)
    assert.ok((await eventTypes(ids[1])).includes("documento_cargado"))
    const approval = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Contabilidad", stage: "En revisión", comments: [{ text: "Aprobada" }] } }),
    }), { params: Promise.resolve({ invoiceId: ids[0] }) })
    assert.equal(approval.status, 200, await approval.text())
    assert.ok((await eventTypes(ids[0])).includes("aprobacion"))
    assert.equal((await pool.query("SELECT area FROM invoice_records WHERE id = $1", [ids[0]])).rows[0].area, "Datos")

    actor = { email: "simple@example.test", name: "Simple", role: "Aprobador" }
    response = await listInvoices()
    invoices = (await response.json()).invoices.filter((invoice) => ids.includes(invoice.id))
    assert.deepEqual(invoices.map((invoice) => invoice.id).sort(), ids.slice(1).sort())
    actor = { email: "externo@example.test", name: "Externo", role: "Aprobador" }
    assert.equal((await listEvents(new Request("http://localhost"), { params: Promise.resolve({ invoiceId: ids[1] }) })).status, 403)

    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    response = await editUser(userRequest("PATCH", { email: "multi@example.test", areas: ["Datos"] }))
    assert.equal(response.status, 200, await response.text())
    actor = { email: "multi@example.test", name: "Multi", role: "Aprobador" }
    assert.equal((await listEvents(new Request("http://localhost"), { params: Promise.resolve({ invoiceId: ids[1] }) })).status, 403)
  })

  async function seedFollowUpInvoice({
    id,
    currentRole = "Aprobador",
    stage = "En revisión",
    area = "Datos",
    assignedTo = null,
    history = [],
    workflowState = {},
    createdAt = "2026-12-01T10:00:00.000Z",
  }) {
    await pool.query(`INSERT INTO invoice_records
      (id, source_key, number, folio, supplier, supplier_nit, received_at, recipient_name, recipient_nit,
       stage, "current_role", assigned_to, area, history, workflow_state, mailbox, source_message_id,
       source_attachment_id, created_at)
      VALUES ($1, $1, $1, $1, 'Proveedor seguimiento', '900123456', $2, 'Receptor', '901373083',
       $3, $4, $5, $6, $7, $8, 'test', $1, $1, $9)`,
    [id, createdAt, stage, currentRole, assignedTo, area, JSON.stringify(history), JSON.stringify(workflowState), createdAt])
  }

  async function testNotificationExclusions() {
    const previousExclusions = process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS
    const excludedArea = "Operación Especial"
    const otherArea = "Servicios Externos"
    const approver = "notification-approver@example.test"
    const secondApprover = "notification-second@example.test"
    await pool.query(`INSERT INTO app_users (email, roles) VALUES ($1, '["Aprobador"]'), ($2, '["Aprobador"]')`, [approver, secondApprover])
    await pool.query(`INSERT INTO app_user_areas (user_email, area) VALUES ($1, $3), ($2, $3), ($1, $4)`,
      [approver, secondApprover, excludedArea, otherArea])
    async function patch(id, updates, expectedRecipients, expectedEmails) {
      sentEmails.length = 0
      const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ updates }),
      }), { params: Promise.resolve({ invoiceId: id }) })
      assert.equal(response.status, 200, await response.clone().text())
      assert.deepEqual((await response.json()).warnings, [])
      const notifications = await pool.query(
        "SELECT recipient_email FROM workflow_notifications WHERE invoice_id = $1 ORDER BY recipient_email", [id],
      )
      assert.deepEqual(notifications.rows.map((row) => row.recipient_email), expectedRecipients)
      assert.deepEqual(sentEmails.map((email) => email.to).sort(), expectedEmails)
    }
    try {
      process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS = " , Otra área,  OPERACION ESPECIAL  , "
      actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
      await seedFollowUpInvoice({ id: "notification-excluded-group", currentRole: "Radicador", stage: "Nueva" })
      await patch("notification-excluded-group", {
        currentRole: "Aprobador", stage: "En revisión", area: excludedArea,
      }, [approver, secondApprover], [])

      await seedFollowUpInvoice({ id: "notification-excluded-user", currentRole: "Radicador", stage: "Nueva" })
      await patch("notification-excluded-user", {
        currentRole: "Aprobador", stage: "En revisión", area: excludedArea, assignedTo: approver,
      }, [approver], [])

      await seedFollowUpInvoice({ id: "notification-other", currentRole: "Radicador", stage: "Nueva" })
      await patch("notification-other", {
        currentRole: "Aprobador", stage: "En revisión", area: otherArea, assignedTo: approver,
      }, [approver], [approver])

      actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
      await seedFollowUpInvoice({
        id: "notification-reassign", area: excludedArea,
        workflowState: { approverArea: excludedArea, approverAssignmentMode: "group" },
      })
      await patch("notification-reassign", { assignedTo: approver }, [approver], [])

      actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
      await seedFollowUpInvoice({
        id: "notification-return", currentRole: "Contabilidad", area: excludedArea,
        workflowState: { approverAssignmentMode: "individual", workflowVisits: [{ role: "Aprobador", user: approver }] },
      })
      await patch("notification-return", {
        currentRole: "Aprobador", stage: "En revisión", accountingReturnReason: "Falta soporte",
        returnReasonCategory: "Falta de documentos o soportes",
      }, [approver], [])

      actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
      for (const [id, value] of [
        ["notification-unset", undefined], ["notification-empty", ""], ["notification-blank-entries", " ,  , "],
      ]) {
        if (value === undefined) delete process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS
        else process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS = value
        await seedFollowUpInvoice({ id, currentRole: "Radicador", stage: "Nueva" })
        await patch(id, {
          currentRole: "Aprobador", stage: "En revisión", area: excludedArea, assignedTo: approver,
        }, [approver], [approver])
      }
    } finally {
      if (previousExclusions === undefined) delete process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS
      else process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS = previousExclusions
      sentEmails.length = 0
    }
  }

  test("Contabilidad consulta pendientes globales con responsable y fecha estimada de respaldo", async () => {
    await seedFollowUpInvoice({
      id: "pending-event",
      assignedTo: "aprobador@example.test",
      workflowState: { approverArea: "Datos", approverAssignmentMode: "individual" },
    })
    await pool.query(`INSERT INTO factura_eventos
      (factura_id, tipo_evento, fecha_hora, usuario_id, rol, area, bandeja_destino, metadata)
      VALUES ('pending-event', 'asignacion', '2026-12-09T10:00:00Z', 'radicador@example.test', 'Radicador', 'Datos', 'Aprobador', '{}'),
             ('pending-event', 'asignacion', '2026-12-10T11:00:00Z', 'radicador@example.test', 'Radicador', 'Datos', 'Aprobador', '{}')`)
    await seedFollowUpInvoice({
      id: "pending-history",
      history: [
        "2026-12-08T11:00:00.000Z · Radicador · Asignada",
        "2026-12-07T08:00:00.000Z · Radicador · Recibida",
      ],
      workflowState: { approverArea: "Producción", approverAssignmentMode: "group", stageEnteredAt: "2026-12-09T12:00:00.000Z" },
      area: "Producción",
    })
    await seedFollowUpInvoice({
      id: "pending-created",
      history: ["Documento anterior sin fecha de movimiento"],
      workflowState: { approverArea: "Datos", approverAssignmentMode: "group" },
    })

    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    assert.equal((await listPendingApprovals()).status, 403)
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    const response = await listPendingApprovals()
    const payload = await response.json()
    assert.equal(response.status, 200, JSON.stringify(payload))
    const rows = new Map(payload.invoices.map((invoice) => [invoice.id, invoice]))
    assert.equal(rows.get("pending-event").assignedAt, "2026-12-10T11:00:00.000Z")
    assert.equal(rows.get("pending-event").assignmentDateEstimated, false)
    assert.equal(rows.get("pending-event").assignment, "aprobador@example.test")
    assert.equal(rows.get("pending-history").assignedAt, "2026-12-09T12:00:00.000Z")
    assert.equal(rows.get("pending-history").assignmentDateEstimated, true)
    assert.equal(rows.get("pending-history").assignment, "Grupo · Producción")
    assert.equal(rows.get("pending-created").assignedAt, "2026-12-01T10:00:00.000Z")
    assert.equal(rows.get("pending-created").assignmentDateEstimated, true)
    assert.ok(rows.get("pending-created").daysPending >= 0)
    assert.deepEqual(payload.areas, ["Datos", "Producción"])
  })

  test("Aprobador consulta solo sus aprobaciones en varias áreas y la ubicación actual", async () => {
    const fixtures = [
      { id: "approved-contabilidad", currentRole: "Contabilidad", stage: "En revisión", area: "Datos", location: "En Contabilidad" },
      { id: "approved-preparacion", currentRole: "Preparación de pago", stage: "En revisión", area: "Producción", location: "En preparación de pago" },
      { id: "approved-tesoreria", currentRole: "Tesorería", stage: "En pago", area: "Datos", location: "En tesorería" },
      { id: "approved-paid", currentRole: "Tesorería", stage: "Archivada", area: "Producción", location: "Pagada", workflowState: { paymentProof: "payment-proof-id" } },
      { id: "approved-other-user", currentRole: "Contabilidad", stage: "En revisión", area: "Datos", location: "En Contabilidad" },
    ]
    for (const fixture of fixtures) {
      await seedFollowUpInvoice({
        id: fixture.id,
        currentRole: fixture.currentRole,
        stage: fixture.stage,
        area: fixture.area,
        workflowState: fixture.workflowState ?? {},
      })
      await pool.query(`INSERT INTO factura_eventos
        (factura_id, tipo_evento, fecha_hora, usuario_id, rol, area, bandeja_destino)
        VALUES ($1, 'aprobacion', '2026-12-10T10:00:00Z', $2, 'Aprobador', $3, 'Contabilidad')`,
      [fixture.id, fixture.id === "approved-other-user" ? "otro@example.test" : "aprobador@example.test", fixture.area])
    }
    await pool.query(`INSERT INTO factura_eventos
      (factura_id, tipo_evento, fecha_hora, usuario_id, rol, area, bandeja_destino)
      VALUES ('approved-contabilidad', 'aprobacion', '2026-12-11T10:00:00Z', 'aprobador@example.test', 'Aprobador', 'Datos', 'Contabilidad')`)

    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    assert.equal((await listApprovedByMe()).status, 403)

    const previousAreas = (await pool.query(
      "SELECT area FROM app_user_areas WHERE user_email = 'aprobador@example.test'",
    )).rows.map((row) => row.area)
    try {
      await pool.query("DELETE FROM app_user_areas WHERE user_email = 'aprobador@example.test'")
      await pool.query("INSERT INTO app_user_areas (user_email, area) VALUES ('aprobador@example.test', 'Producción')")
      actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
      const response = await listApprovedByMe()
      const payload = await response.json()
      assert.equal(response.status, 200, JSON.stringify(payload))
      const rows = new Map(payload.invoices.map((invoice) => [invoice.id, invoice]))
      for (const fixture of fixtures.slice(0, 4)) assert.equal(rows.get(fixture.id).currentLocation, fixture.location)
      assert.equal(rows.get("approved-contabilidad").approvedAt, "2026-12-11T10:00:00.000Z")
      assert.equal(rows.has("approved-other-user"), false)
      assert.deepEqual(payload.areas, ["Datos", "Producción"])
      assert.ok(rows.has("approved-contabilidad"), "Conserva el seguimiento de Datos aunque el usuario ya no tenga esa área.")
    } finally {
      await pool.query("DELETE FROM app_user_areas WHERE user_email = 'aprobador@example.test'")
      for (const area of previousAreas) {
        await pool.query("INSERT INTO app_user_areas (user_email, area) VALUES ('aprobador@example.test', $1)", [area])
      }
    }
  })

  test("detalle y archivos de seguimiento respetan la vista y no autorizan escrituras", async () => {
    const pending = "follow-up-detail-pending"
    const approved = "follow-up-detail-approved"
    const other = "follow-up-detail-other"
    const returned = "follow-up-detail-returned"
    const hidden = "follow-up-detail-hidden"
    await seedFollowUpInvoice({
      id: pending,
      assignedTo: "otro@example.test",
      history: ["Movimiento registrado"],
      workflowState: { approverAssignmentMode: "individual", netAmount: 75, comments: [{ id: "c", text: "Observación" }], internalReturnReason: "Falta soporte" },
    })
    await seedFollowUpInvoice({ id: approved, currentRole: "Tesorería", workflowState: { netAmount: 80 } })
    await seedFollowUpInvoice({ id: other, currentRole: "Legalizaciones" })
    await seedFollowUpInvoice({
      id: returned, assignedTo: "otro@example.test",
      workflowState: { approverAssignmentMode: "individual" },
    })
    await seedFollowUpInvoice({ id: hidden, workflowState: { invoiceExclusion: { reason: "oculta" } } })
    for (const id of [pending, approved, other, returned, hidden]) {
      await pool.query(`INSERT INTO invoice_files
        (id, invoice_id, filename, file_kind, content_type, object_key, size)
        VALUES ($1, $2, 'factura.pdf', 'pdf', 'application/pdf', $3, 12),
               ($4, $2, 'soporte.pdf', 'support', 'application/pdf', $5, 12)`,
      [`${id}-pdf`, id, `invoices/${id}/factura.pdf`, `${id}-support`, `invoices/${id}/soporte.pdf`])
    }
    for (const [id, email] of [[approved, "aprobador@example.test"], [returned, "aprobador@example.test"], [other, "otro@example.test"], [hidden, "aprobador@example.test"]]) {
      await pool.query(`INSERT INTO factura_eventos (factura_id, tipo_evento, usuario_id, rol, fecha_hora)
        VALUES ($1, 'aprobacion', $2, 'Aprobador', '2026-12-10T10:00:00Z')`, [id, email])
    }
    const detail = async (view, id) => {
      const params = new URLSearchParams({ view, invoiceId: id })
      const response = await listInvoices(new Request(`http://localhost/api/invoices?${params}`))
      assert.equal(response.status, 200)
      return (await response.json()).invoices[0]
    }
    const download = (id, suffix = "pdf", query = "") =>
      downloadInvoiceFile(new Request(`http://localhost/api/inbox/files/${id}-${suffix}${query}`), {
        params: Promise.resolve({ fileId: `${id}-${suffix}` }),
      })
    const assertWritesDenied = async (id) => {
      const before = await pool.query(`SELECT stage, "current_role", workflow_state, history FROM invoice_records WHERE id = $1`, [id])
      const beforeFiles = await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])
      const beforeEvents = await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = $1", [id])
      for (const updates of [
        { stage: "Devuelta", currentRole: "Radicador" },
        { netAmount: 50 },
        { causationDocument: "CP-12345" },
        { comments: [{ id: "otro", text: "edición" }] },
        { documentTypeCorrection: "Nota crédito", documentTypeCorrectionReason: "Corrección" },
      ]) {
        const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
          method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ updates }),
        }), { params: Promise.resolve({ invoiceId: id }) })
        assert.ok(response.status >= 400 && response.status < 500, `${JSON.stringify(updates)}: ${response.status}`)
      }
      for (const kind of ["support", "causation_document", "replace_pdf"]) {
        const form = new FormData()
        form.set("kind", kind)
        form.set("reason", "Corrección")
        form.set("file", new File(["%PDF-1.4 test"], "soporte.pdf", { type: "application/pdf" }))
        const response = await uploadFile(new Request("http://localhost/api/invoices/test/files", {
          method: "POST", body: form,
        }), { params: Promise.resolve({ invoiceId: id }) })
        assert.equal(response.status, 403, kind)
      }
      assert.deepEqual((await pool.query(`SELECT stage, "current_role", workflow_state, history FROM invoice_records WHERE id = $1`, [id])).rows, before.rows)
      assert.deepEqual((await pool.query("SELECT count(*)::int AS n FROM invoice_files WHERE invoice_id = $1", [id])).rows, beforeFiles.rows)
      assert.deepEqual((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = $1", [id])).rows, beforeEvents.rows)
    }

    for (const [role, email] of [["Contabilidad", "contabilidad@example.test"], ["Preparación de pago", "pagos@example.test"]]) {
      actor = { email, name: role, role }
      const listed = await (await listPendingApprovals()).json()
      assert.ok(listed.invoices.some((row) => row.id === pending))
      assert.ok(!listed.invoices.some((row) => row.id === hidden))
      const invoice = await detail("pending-approval-detail", pending)
      assert.equal(invoice.id, pending)
      assert.equal(invoice.netAmount, 75)
      assert.equal(invoice.comments[0].text, "Observación")
      assert.equal(invoice.history[0], "Movimiento registrado")
      assert.equal(invoice.internalReturnReason, "Falta soporte")
      assert.match(invoice.pdfUrl, /follow-up-detail-pending-pdf$/)
      assert.equal(invoice.supportFiles[0], "soporte.pdf")
      assert.equal((await download(pending)).status, 200)
      const support = await download(pending, "support", "?download=1")
      assert.equal(support.status, 200)
      assert.match(support.headers.get("content-disposition"), /^attachment/)
      assert.match(support.headers.get("cache-control"), /no-store/)
      assert.equal(await detail("pending-approval-detail", other), undefined)
      assert.equal(await detail("pending-approval-detail", hidden), undefined)
      assert.equal(await detail("pending-approval-detail", "prelaunch-invoice"), undefined)
      assert.equal((await download(other)).status, 403)
      assert.equal((await download(hidden)).status, 404)
      await assertWritesDenied(pending)
    }

    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    const listed = await (await listApprovedByMe()).json()
    assert.ok(listed.invoices.some((row) => row.id === approved))
    assert.ok(!listed.invoices.some((row) => row.id === other || row.id === hidden))
    const invoice = await detail("approved-detail", approved)
    assert.equal(invoice.id, approved)
    assert.equal(invoice.netAmount, undefined)
    assert.equal((await download(approved)).status, 200)
    assert.equal((await download(approved, "support")).status, 200)
    assert.equal(await detail("approved-detail", other), undefined)
    assert.equal(await detail("approved-detail", hidden), undefined)
    assert.equal(await detail("approved-detail", "prelaunch-invoice"), undefined)
    assert.equal((await download(other)).status, 403)
    assert.equal((await download(hidden)).status, 404)
    assert.equal((await download(returned)).status, 200)
    await assertWritesDenied(approved)
    await assertWritesDenied(returned)

    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    assert.equal((await listInvoices(new Request(`http://localhost/api/invoices?view=pending-approval-detail&invoiceId=${pending}`))).status, 403)
    assert.equal((await listInvoices(new Request(`http://localhost/api/invoices?view=approved-detail&invoiceId=${approved}`))).status, 403)
    assert.equal((await download(pending)).status, 403)

    await pool.query(`UPDATE invoice_records SET stage = 'Archivada' WHERE id = $1`, [pending])
    actor = { email: "contabilidad@example.test", name: "Contabilidad", role: "Contabilidad" }
    assert.equal(await detail("pending-approval-detail", pending), undefined)
    assert.equal((await download(pending)).status, 200, "El permiso previo de archivo global continúa vigente")
    await pool.query(`UPDATE invoice_records SET stage = 'En revisión', source_key = 'pdf:excluded' WHERE id = $1`, [pending])
    assert.equal(await detail("pending-approval-detail", pending), undefined)
    assert.equal((await download(pending)).status, 403)
    await pool.query(`UPDATE invoice_records SET source_key = $1, "current_role" = 'Legalizaciones' WHERE id = $1`, [pending])
    for (const [role, email] of [["Contabilidad", "contabilidad@example.test"], ["Preparación de pago", "pagos@example.test"]]) {
      actor = { email, name: role, role }
      assert.equal(await detail("pending-approval-detail", pending), undefined)
      assert.equal((await download(pending)).status, 403)
    }
    await pool.query(`UPDATE invoice_records SET document_type = 'Otro' WHERE id = $1`, [approved])
    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    assert.equal(await detail("approved-detail", approved), undefined)
    assert.equal((await download(approved)).status, 403)
  })

  function moveRequest(body) {
    return new Request("http://localhost/api/invoices/test/move", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reasonCategory: "Corrección de flujo", ...body }),
    })
  }
  function move(id, body) {
    return moveInvoice(moveRequest(body), { params: Promise.resolve({ invoiceId: id }) })
  }

  async function testMoveNotifications() {
    const previousExclusions = process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    try {
      for (const [id, value] of [["notification-move-excluded", "DATOS"], ["notification-move-empty", ""]]) {
        process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS = value
        await seedFollowUpInvoice({ id, currentRole: "Contabilidad" })
        sentEmails.length = 0
        const response = await move(id, { destType: "user", destArea: "Datos", destValue: "aprobador@example.test" })
        assert.equal(response.status, 200, await response.text())
        assert.deepEqual(sentEmails, [])
        const notifications = await pool.query("SELECT recipient_email FROM workflow_notifications WHERE invoice_id = $1", [id])
        assert.deepEqual(notifications.rows, [{ recipient_email: "aprobador@example.test" }])
      }
    } finally {
      if (previousExclusions === undefined) delete process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS
      else process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS = previousExclusions
      sentEmails.length = 0
    }
  }

  test("movimiento administrativo valida permisos, corte, lote y destinos de pago", async () => {
    await seedFollowUpInvoice({ id: "move-guards" })
    actor = { email: "aprobador@example.test", name: "Aprobador", role: "Aprobador" }
    const role = { destType: "role", destValue: "Radicador" }
    assert.equal((await move("move-guards", role)).status, 403)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    assert.equal((await move("prelaunch-invoice", role)).status, 404)
    await pool.query(`UPDATE invoice_records SET workflow_state = '{"paymentBatchId":"lote-prueba"}' WHERE id = 'move-guards'`)
    const blocked = await move("move-guards", role)
    assert.equal(blocked.status, 400)
    assert.match((await blocked.json()).error, /lote-prueba/)
    await pool.query(`UPDATE invoice_records SET workflow_state = '{}' WHERE id = 'move-guards'`)
    for (const destValue of ["Aprobación de pago", "Tesorería"]) {
      assert.equal((await move("move-guards", { destType: "role", destValue })).status, 400)
    }
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'move-guards'`)).rows[0].n, 0)
  })

  test("movimiento a Preparación exige número de causación y PDF vigente de la factura", async () => {
    await seedFollowUpInvoice({ id: "move-payment", currentRole: "Contabilidad" })
    await seedFollowUpInvoice({ id: "move-other" })
    await pool.query("UPDATE app_users SET area = 'Datos' WHERE email = 'pagos@example.test'")
    await pool.query("INSERT INTO app_user_areas (user_email, area) VALUES ('pagos@example.test', 'Datos')")
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const target = { destType: "role", destValue: "Preparación de pago", destArea: "Datos" }
    let response = await move("move-payment", target)
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /causación/)
    for (const [fileId, invoiceId, fileKind, contentType] of [
      ["move-pdf-other", "move-other", "causation_document", "application/pdf"],
      ["move-pdf-kind", "move-payment", "support", "application/pdf"],
      ["move-pdf-type", "move-payment", "causation_document", "text/plain"],
      ["move-pdf-valid", "move-payment", "causation_document", "application/pdf"],
    ]) {
      await pool.query(`INSERT INTO invoice_files (id, invoice_id, filename, file_kind, content_type, object_key, size)
        VALUES ($1, $2, $1 || '.pdf', $3, $4, $1, 12)`, [fileId, invoiceId, fileKind, contentType])
    }
    await pool.query("UPDATE invoice_records SET workflow_state = $1 WHERE id = 'move-payment'",
      [JSON.stringify({ causationDocument: "inválido", causationDocumentFileId: "move-pdf-valid" })])
    assert.equal((await move("move-payment", target)).status, 400)
    for (const fileId of ["", "move-pdf-missing", "move-pdf-other", "move-pdf-kind", "move-pdf-type"]) {
      await pool.query("UPDATE invoice_records SET workflow_state = $1 WHERE id = 'move-payment'",
        [JSON.stringify({ causationDocument: "CP-123", causationDocumentFileId: fileId })])
      response = await move("move-payment", target)
      assert.equal(response.status, 400, fileId)
      assert.match((await response.json()).error, /PDF/)
    }
    await pool.query("UPDATE invoice_records SET workflow_state = $1 WHERE id = 'move-payment'",
      [JSON.stringify({ causationDocument: "CP-123", causationDocumentFileId: "move-pdf-valid" })])
    response = await move("move-payment", target)
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /neto/)
    await pool.query("UPDATE invoice_records SET workflow_state = workflow_state || '{\"netAmount\":0}'::jsonb WHERE id = 'move-payment'")
    response = await move("move-payment", target)
    assert.equal(response.status, 200, await response.text())
    assert.equal((await pool.query(`SELECT "current_role" FROM invoice_records WHERE id = 'move-payment'`)).rows[0].current_role, "Preparación de pago")
  })

  test("movimiento a usuario valida rol y área y registra factura y evento", async () => {
    await seedFollowUpInvoice({ id: "move-user", currentRole: "Contabilidad", area: "Otra" })
    await pool.query(`INSERT INTO app_users (email, roles, active, area) VALUES
      ('move-no-role@example.test', '["Contabilidad"]', true, 'Datos'),
      ('move-approver@example.test', '["Aprobador"]', true, 'Datos')`)
    await pool.query(`INSERT INTO app_user_areas (user_email, area) VALUES
      ('move-no-role@example.test', 'Datos'), ('move-approver@example.test', 'Datos')`)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const target = { destType: "user", destArea: "Datos" }
    let response = await move("move-user", { ...target, destValue: "move-no-role@example.test" })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /rol Aprobador/)
    response = await move("move-user", { ...target, destArea: "Otra", destValue: "move-approver@example.test" })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /área/)
    response = await move("move-user", { ...target, destValue: "move-approver@example.test" })
    assert.equal(response.status, 200, await response.text())
    const invoice = (await pool.query(`SELECT stage, "current_role", area, assigned_to, workflow_state
      FROM invoice_records WHERE id = 'move-user'`)).rows[0]
    assert.equal(invoice.stage, "En revisión")
    assert.equal(invoice.current_role, "Aprobador")
    assert.equal(invoice.area, "Datos")
    assert.equal(invoice.assigned_to, "move-approver@example.test")
    assert.equal(invoice.workflow_state.approverArea, "Datos")
    assert.equal(invoice.workflow_state.approverAssignmentMode, "individual")
    const event = await pool.query(`SELECT bandeja_origen, bandeja_destino, origen, usuario_id FROM factura_eventos
      WHERE factura_id = 'move-user' AND tipo_evento = 'movimiento_administrador'`)
    assert.deepEqual(event.rows, [{
      bandeja_origen: "Contabilidad", bandeja_destino: "Aprobador",
      origen: "admin", usuario_id: "admin@example.test",
    }])
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM workflow_notifications WHERE invoice_id = 'move-user'`)).rows[0].n, 1)

    await seedFollowUpInvoice({ id: "move-group", currentRole: "Contabilidad", area: "Otra" })
    response = await move("move-group", { destType: "area", destValue: "Datos" })
    assert.equal(response.status, 200, await response.text())
    actor = { email: "move-approver@example.test", name: "Aprobador", role: "Aprobador" }
    const listed = await listInvoices()
    assert.ok((await listed.json()).invoices.some((invoice) => invoice.id === "move-group"))
  })

  test("movimiento por área o bandeja exige área exacta y usuario activo con rol destino", async () => {
    await seedFollowUpInvoice({ id: "move-area-validation", currentRole: "Radicador" })
    await pool.query(`INSERT INTO app_users (email, roles, active, area) VALUES
      ('area-accounting@example.test', '["Contabilidad"]', true, 'Solo Contabilidad'),
      ('area-inactive@example.test', '["Aprobador"]', false, 'Solo Contabilidad'),
      ('area-approver@example.test', '["Aprobador"]', true, 'Solo Aprobador'),
      ('area-inactive-accounting@example.test', '["Contabilidad"]', false, 'Solo Aprobador')`)
    await pool.query(`INSERT INTO app_user_areas (user_email, area)
      SELECT email, area FROM app_users WHERE email IN
        ('area-accounting@example.test', 'area-inactive@example.test', 'area-approver@example.test', 'area-inactive-accounting@example.test')`)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const original = (await pool.query("SELECT * FROM invoice_records WHERE id = 'move-area-validation'")).rows[0]
    for (const body of [
      { destType: "area", destValue: "datos" },
      { destType: "role", destValue: "Contabilidad", destArea: "Contabilida" },
    ]) {
      const response = await move("move-area-validation", body)
      assert.equal(response.status, 400)
      assert.match((await response.json()).error, /no existe/)
    }
    for (const body of [
      { destType: "area", destValue: "Solo Contabilidad" },
      { destType: "role", destValue: "Contabilidad", destArea: "Solo Aprobador" },
    ]) {
      const response = await move("move-area-validation", body)
      assert.equal(response.status, 400)
      assert.match((await response.json()).error, /usuarios activos con el rol/)
    }
    assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = 'move-area-validation'")).rows[0], original)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'move-area-validation'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM workflow_notifications WHERE invoice_id = 'move-area-validation'")).rows[0].n, 0)
    const areas = (await (await listUsers()).json()).areaRoles
    assert.ok(areas.some(({ area, roles }) => area === "Solo Contabilidad" && roles.includes("Contabilidad")))
    assert.ok(!areas.some(({ area, roles }) => area === "Solo Contabilidad" && roles.includes("Aprobador")))
    actor = { email: "otro-admin@example.test", name: "Admin", role: "Administrador" }
    assert.ok((await (await listUsers()).json()).areaRoles.some(({ area }) => area === "Solo Contabilidad"))
    actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
    assert.equal((await (await listUsers()).json()).areaRoles, undefined)
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    let response = await move("move-area-validation", {
      destType: "role", destValue: "Contabilidad", destArea: "Solo Contabilidad",
    })
    assert.equal(response.status, 200, await response.text())
    response = await move("move-area-validation", { destType: "area", destValue: "Solo Aprobador" })
    assert.equal(response.status, 200, await response.text())
    const invoice = (await pool.query(`SELECT area, "current_role" FROM invoice_records WHERE id = 'move-area-validation'`)).rows[0]
    assert.deepEqual(invoice, { area: "Solo Aprobador", current_role: "Aprobador" })
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM factura_eventos
      WHERE factura_id = 'move-area-validation' AND tipo_evento = 'movimiento_administrador'`)).rows[0].n, 2)
  })

  test("fallo del evento revierte el movimiento y actualización sin filas devuelve 409", async () => {
    await seedFollowUpInvoice({ id: "move-failure", currentRole: "Contabilidad" })
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    const target = { destType: "user", destArea: "Datos", destValue: "move-approver@example.test" }
    const original = (await pool.query("SELECT * FROM invoice_records WHERE id = 'move-failure'")).rows[0]
    await pool.query(`CREATE FUNCTION test_fail_admin_move() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.tipo_evento = 'movimiento_administrador' THEN RAISE EXCEPTION 'fallo de prueba'; END IF;
        RETURN NEW;
      END $$`)
    await pool.query("CREATE TRIGGER test_fail_admin_move BEFORE INSERT ON factura_eventos FOR EACH ROW EXECUTE FUNCTION test_fail_admin_move()")
    try {
      assert.equal((await move("move-failure", target)).status, 500)
    } finally {
      await pool.query("DROP TRIGGER test_fail_admin_move ON factura_eventos")
      await pool.query("DROP FUNCTION test_fail_admin_move()")
    }
    assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = 'move-failure'")).rows[0], original)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'move-failure'")).rows[0].n, 0)
    await pool.query(`CREATE FUNCTION test_skip_admin_move() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.id = 'move-failure' THEN RETURN NULL; END IF;
        RETURN NEW;
      END $$`)
    await pool.query("CREATE TRIGGER test_skip_admin_move BEFORE UPDATE ON invoice_records FOR EACH ROW EXECUTE FUNCTION test_skip_admin_move()")
    try {
      assert.equal((await move("move-failure", target)).status, 409)
    } finally {
      await pool.query("DROP TRIGGER test_skip_admin_move ON invoice_records")
      await pool.query("DROP FUNCTION test_skip_admin_move()")
    }
    assert.deepEqual((await pool.query("SELECT * FROM invoice_records WHERE id = 'move-failure'")).rows[0], original)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'move-failure'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM workflow_notifications WHERE invoice_id = 'move-failure'")).rows[0].n, 0)
  })

  test("movimiento no modifica factura incorporada concurrentemente a un lote", async () => {
    await seedFollowUpInvoice({ id: "move-concurrent", currentRole: "Contabilidad" })
    actor = { email: "admin@example.test", name: "Admin", role: "Administrador" }
    beforeMove = () => pool.query(`UPDATE invoice_records SET workflow_state = '{"paymentBatchId":"lote-concurrente"}'
      WHERE id = 'move-concurrent'`)
    const response = await move("move-concurrent", {
      destType: "user", destArea: "Datos", destValue: "move-approver@example.test",
    })
    assert.equal(response.status, 409)
    const invoice = (await pool.query(`SELECT "current_role", workflow_state FROM invoice_records WHERE id = 'move-concurrent'`)).rows[0]
    assert.equal(invoice.current_role, "Contabilidad")
    assert.equal(invoice.workflow_state.paymentBatchId, "lote-concurrente")
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'move-concurrent'")).rows[0].n, 0)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM workflow_notifications WHERE invoice_id = 'move-concurrent'")).rows[0].n, 0)
  })

  test("reversión protege áreas y restaura NOT NULL sin borrar eventos", async () => {
    const rollback = await readFile(new URL("../drizzle/rollback/0012_multiarea_dian.sql", import.meta.url), "utf8")
    const migration = await readFile(new URL("../drizzle/postgres/0012_multiarea_dian.sql", import.meta.url), "utf8")
    const before = await readFile(new URL("../drizzle/verify/0012_multiarea_dian_rollback_before.sql", import.meta.url), "utf8")
    const after = await readFile(new URL("../drizzle/verify/0012_multiarea_dian_rollback_after.sql", import.meta.url), "utf8")
    await pool.query("INSERT INTO app_user_areas (user_email, area) VALUES ('multi@example.test', 'Producción')")
    const connection = await pool.connect()
    try {
      await assert.rejects(connection.query(rollback), /usuarios con varias áreas/)
      await connection.query("ROLLBACK")
      await connection.query("DELETE FROM app_user_areas WHERE user_email = 'multi@example.test' AND area = 'Producción'")
      await assert.rejects(connection.query(rollback), /áreas nuevas distintas/)
      await connection.query("ROLLBACK")
      await connection.query(`UPDATE app_users SET area = CASE email
        WHEN 'multi@example.test' THEN 'Datos'
        WHEN 'simple@example.test' THEN 'Producción'
        WHEN 'externo@example.test' THEN 'Otra'
        WHEN 'aprobador@example.test' THEN 'Datos'
        ELSE area END`)
      await connection.query("UPDATE app_users SET area = NULL WHERE email = 'radicador@example.test'")
      await assert.rejects(connection.query(rollback), /valores NULL/)
      await connection.query("ROLLBACK")
      await connection.query("UPDATE app_users SET area = '' WHERE email = 'radicador@example.test'")
      const beforeResults = await connection.query(before)
      assert.deepEqual(beforeResults.slice(0, 3).map((result) => result.rowCount), [0, 0, 0])
      await connection.query(rollback)
      const verification = await connection.query(after)
      assert.deepEqual(verification.at(-1).rows[0], { relacion: null, confirmaciones: null })
      assert.equal((await connection.query("SELECT area FROM app_users WHERE email = 'multi@example.test'")).rows[0].area, "Datos")
      assert.equal((await connection.query("SELECT area FROM app_users WHERE email = 'migrado@example.test'")).rows[0].area, " Datos ")
      assert.equal((await connection.query(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'app_users' AND column_name = 'area'`)).rows[0].is_nullable, "NO")
      assert.equal((await connection.query("SELECT count(*)::int AS n FROM factura_eventos WHERE factura_id = 'historica'")).rows[0].n, 2)
      await connection.query(migration)
    } finally {
      connection.release()
    }
  })

  test("exclusión de correo conserva notificaciones internas en asignaciones y devoluciones", testNotificationExclusions)
  test("Mover factura conserva las notificaciones internas sin enviar correo", testMoveNotifications)
}
