import { and, desc, DrizzleQueryError, inArray, notLike } from "drizzle-orm"
import { getDb } from "@/db"
import { requireApiUser } from "@/lib/api-auth"
import { invoiceEvents, invoiceRecords } from "@/db/schema"
import { databaseErrorCode } from "@/lib/db-errors"
import { readDianWorkbook, type DianRow } from "@/lib/dian-xlsx"
import { invoiceEventTypes } from "@/lib/invoice-event-types"
import { isApplicationResponse, isSupportedDianDocument, normalizeNit } from "@/lib/dian-identifiers"

const expectedRecipientNit = "901373083"

function invoiceKey(nit: string, prefix: string, folio: string) {
  return [normalizeNit(nit), prefix.trim().toUpperCase(), folio.trim()].join(":")
}

function rowSummary(row: DianRow) {
  return {
    rowNumber: row.rowNumber,
    documentType: row.documentType,
    cufe: row.cufe,
    prefix: row.prefix,
    folio: row.folio,
    supplierNit: row.supplierNit,
    supplierName: row.supplierName,
    recipientNit: row.recipientNit,
    recipientName: row.recipientName,
    total: row.total,
    issueDate: row.issueDate,
    receivedAt: row.receivedAt,
    state: row.state,
    group: row.group,
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(["Administrador", "Radicador"], request)
  if (user instanceof Response) return user

  try {
    const form = await request.formData()
    const file = form.get("file")
    if (!(file instanceof File)) return Response.json({ error: "Selecciona el archivo Excel descargado de la DIAN." }, { status: 400 })
    if (!/\.xlsx$/i.test(file.name)) return Response.json({ error: "El archivo debe estar en formato .xlsx, como el listado descargado desde la DIAN." }, { status: 400 })

    const parsed = readDianWorkbook(new Uint8Array(await file.arrayBuffer()))
    const db = getDb()
    const reportUploadedAt = new Date()
    const existing = await db.select().from(invoiceRecords)
      .where(and(
        notLike(invoiceRecords.sourceKey, "pdf:%"),
        inArray(invoiceRecords.documentType, [
          "Factura electrónica",
          "Nota crédito",
          "Nota débito",
          "Documento equivalente",
          "Cuenta de cobro",
        ]),
      ))
      .orderBy(desc(invoiceRecords.receivedAt))
    const byCufe = new Map(existing.filter((invoice) => invoice.cufe).map((invoice) => [invoice.cufe!.trim().toLowerCase(), invoice]))
    const bySupplierDocument = new Map(existing.map((invoice) => [invoiceKey(invoice.supplierNit, invoice.prefix, invoice.folio), invoice]))

    const alreadyRadicated: ReturnType<typeof rowSummary>[] = []
    const missingDocuments: ReturnType<typeof rowSummary>[] = []
    const invalidRecipient: ReturnType<typeof rowSummary>[] = []
    const notRadicable: ReturnType<typeof rowSummary>[] = []
    const omittedResponses: ReturnType<typeof rowSummary>[] = []
    const reportEvents: typeof invoiceEvents.$inferInsert[] = []
    const matchedBy = { cufe: 0, supplierDocument: 0 }

    for (const row of parsed.rows) {
      const summary = rowSummary(row)
      if (isApplicationResponse(row.documentType)) {
        omittedResponses.push(summary)
        continue
      }
      if (!isSupportedDianDocument(row.documentType)) {
        notRadicable.push(summary)
        continue
      }
      if (normalizeNit(row.recipientNit) !== expectedRecipientNit) {
        invalidRecipient.push(summary)
        continue
      }
      const cufeMatch = row.cufe ? byCufe.get(row.cufe.trim().toLowerCase()) : undefined
      const documentMatch = bySupplierDocument.get(invoiceKey(row.supplierNit, row.prefix, row.folio))
      const match = cufeMatch ?? documentMatch
      if (match) {
        reportEvents.push({
          invoiceId: match.id,
          eventType: invoiceEventTypes.dianReportLoaded,
          fromStage: match.stage,
          fromRole: match.currentRole,
          toStage: match.stage,
          toRole: match.currentRole,
          area: match.area || null,
          userId: user.email.toLowerCase(),
          role: user.role,
          occurredAt: reportUploadedAt,
          reason: `Se cargó y concilió el reporte DIAN ${file.name}.`,
          origin: user.role === "Administrador" ? "admin" : "aplicativo",
          metadata: {
            actorName: user.name,
            source: "reporte_dian",
            fileName: file.name,
            rowNumber: row.rowNumber,
            matchedBy: cufeMatch ? "cufe" : "nit_prefijo_folio",
          },
        });
      }
      if (cufeMatch) {
        matchedBy.cufe += 1
        alreadyRadicated.push(summary)
      } else if (documentMatch) {
        matchedBy.supplierDocument += 1
        alreadyRadicated.push(summary)
      } else {
        missingDocuments.push(summary)
      }
    }

    if (reportEvents.length > 0) {
      await db.insert(invoiceEvents).values(reportEvents);
    }

    return Response.json({
      fileName: file.name,
      uploadedAt: reportUploadedAt.toISOString(),
      expectedRecipientNit,
      totalRows: parsed.rows.length,
      invoiceRows: alreadyRadicated.length + missingDocuments.length + invalidRecipient.length,
      alreadyRadicated: alreadyRadicated.length,
      missingDocuments: missingDocuments.length,
      invalidRecipient: invalidRecipient.length,
      notRadicable: notRadicable.length,
      omittedResponses,
      matchedBy,
      notes: [
        "El cruce principal se hace por CUFE/CUDE.",
        "Si una factura no tiene CUFE en el registro, se revisa como respaldo por NIT del emisor + prefijo + folio.",
        "El Excel de la DIAN no contiene PDF ni XML. Los faltantes se incorporan al sincronizar el ZIP del buzón o registrar manualmente el PDF recibido.",
      ],
      missing: missingDocuments,
      invalid: invalidRecipient,
      notRadicableRows: notRadicable.slice(0, 50),
    })
  } catch (error) {
    if (error instanceof DrizzleQueryError || databaseErrorCode(error)) {
      console.error("No fue posible conciliar el listado DIAN:", error)
      return Response.json({ error: "No fue posible conciliar el listado DIAN. Inténtalo de nuevo o contacta al administrador." }, { status: 500 })
    }
    const message = error instanceof Error ? error.message : "No fue posible leer el listado DIAN."
    return Response.json({ error: message }, { status: 400 })
  }
}
