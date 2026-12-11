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
  let beforeUpload
  let eventConnectionFailure = false
  let actor = { email: "radicador@example.test", name: "Radicador", role: "Radicador" }
  const uploads = []
  const deletions = []

  function execute(connection, query) {
    if (eventConnectionFailure && query.text.includes('"updated_invoice"') && query.text.includes('insert into "factura_eventos"')) {
      eventConnectionFailure = false
      return Promise.reject(Object.assign(new Error("conexión de prueba interrumpida"), { code: "ECONNRESET" }))
    }
    return connection.query({
      text: query.text,
      values: query.values,
      ...(query.options?.arrayMode ? { rowMode: "array" } : {}),
    })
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
  mock.module(new URL("../lib/api-auth.ts", import.meta.url), { namedExports: { requireApiUser: async () => actor } })
  mock.module(new URL("../lib/app-users.ts", import.meta.url), {
    namedExports: {
      rolesForEmail: async () => [actor.role],
      areaForEmail: async () => "Datos",
      approverEmailsForArea: async () => [],
      isAssignedToApproverGroup: () => true,
    },
  })
  mock.module(new URL("../lib/document-storage.ts", import.meta.url), {
    namedExports: {
      isDocumentStorageConfigured: () => true,
      uploadDocument: async (key) => {
        uploads.push(key)
        if (beforeUpload) {
          const hook = beforeUpload
          beforeUpload = undefined
          await hook()
        }
      },
      deleteDocument: async (key) => { deletions.push(key) },
      renameInvoiceStorage: async () => [],
    },
  })
  mock.module(new URL("../lib/microsoft-graph.ts", import.meta.url), {
    namedExports: { getMicrosoftGraphToken: async () => "test", sendMicrosoftGraphMail: async () => {} },
  })

  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://test:test@localhost/test",
    INVOICE_MAILBOX_ADDRESS: "buzon@example.test",
    GRAPH_TENANT_ID: "test",
    GRAPH_CLIENT_ID: "test",
    GRAPH_CLIENT_SECRET: "test",
  })
  const { POST: createInvoice } = await import("../app/api/invoices/route.ts")
  const { POST: uploadFile } = await import("../app/api/invoices/[invoiceId]/files/route.ts")
  const { PATCH: updateInvoice } = await import("../app/api/invoices/[invoiceId]/route.ts")
  const { POST: preparePayment } = await import("../app/api/payment-batches/route.ts")
  const { POST: syncInbox } = await import("../app/api/inbox/sync/route.ts")
  const { POST: conciliate } = await import("../app/api/dian/conciliate/route.ts")

  test.before(async () => {
    const existing = await pool.query(`SELECT count(*)::int AS n FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`)
    assert.equal(existing.rows[0].n, 0, "La base de pruebas debe estar vacía.")
    const dir = new URL("../drizzle/postgres/", import.meta.url)
    // 0008 adds a foreign key before its supporting unique index; 0009 removes both.
    for (const name of (await readdir(dir)).filter((name) => /^\d{4}.*\.sql$/.test(name) && !name.startsWith("0008_")).sort()) {
      await pool.query(await readFile(new URL(name, dir), "utf8"))
    }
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

  test("radicación manual escribe factura, archivo y ambos eventos en PostgreSQL", async () => {
    const id = await create("101")
    assert.deepEqual((await eventTypes(id)).sort(), ["documento_cargado", "radicacion"])
    const files = await pool.query("SELECT id FROM invoice_files WHERE invoice_id = $1", [id])
    assert.equal(files.rowCount, 1)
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

  test("actualización de factura guarda su evento transaccional", async () => {
    const id = await create("104")
    const response = await updateInvoice(new Request("http://localhost/api/invoices/test", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { currentRole: "Legalizaciones", stage: "En revisión" } }),
    }), { params: Promise.resolve({ invoiceId: id }) })
    assert.equal(response.status, 200, await response.text())
    assert.ok((await eventTypes(id)).includes("envio_legalizaciones"))
  })

  async function readyForPayment(id) {
    await pool.query(`UPDATE invoice_records SET "current_role" = 'Preparación de pago', stage = 'En revisión',
      workflow_state = '{"causationDocument":"CP-123"}' WHERE id = $1`, [id])
  }
  function paymentRequest(ids) {
    return new Request("http://localhost/api/payment-batches", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ invoiceIds: ids, paymentDate: "2026-12-20" }),
    })
  }
  test("lote registra eventos y ante conflicto revierte lote, movimientos y eventos", async () => {
    const one = await create("105")
    const two = await create("106")
    await readyForPayment(one)
    await readyForPayment(two)
    actor = { email: "pagos@example.test", name: "Pagos", role: "Preparación de pago" }
    const ok = await preparePayment(paymentRequest([one, two]))
    assert.equal(ok.status, 200, await ok.text())
    assert.ok((await eventTypes(one)).includes("preparacion_pago"))
    assert.ok((await eventTypes(two)).includes("preparacion_pago"))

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
    assert.ok(!(await eventTypes(three)).includes("preparacion_pago"))
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM payment_batch_items WHERE invoice_id = ANY($1::text[])", [[three, four]])).rows[0].n, 0)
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
      assert.ok((await eventTypes(result.rows[0].invoice_id)).includes("actualizacion_factura"))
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
    const form = new FormData()
    form.set("file", new File([await workbook.xlsx.writeBuffer()], "reporte.xlsx"))
    const response = await conciliate(new Request("http://localhost/api/dian/conciliate", { method: "POST", body: form }))
    assert.equal(response.status, 200, await response.text())
    assert.ok((await eventTypes(id)).includes("reporte_dian_cargado"))
  })
}
