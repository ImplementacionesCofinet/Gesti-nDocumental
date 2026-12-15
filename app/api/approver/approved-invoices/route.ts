import { desc, inArray, notLike, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceEvents, invoiceRecords } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { invoiceCurrentLocation } from "@/lib/follow-up-views";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { invoiceIsVisible } from "@/lib/invoice-visibility";

const acceptedDocumentTypes = [
  "Factura electrónica",
  "Nota crédito",
  "Nota débito",
  "Documento equivalente",
  "Cuenta de cobro",
];

export async function GET() {
  const user = await requireApiUser(["Aprobador"]);
  if (user instanceof Response) return user;

  try {
    const approvalEvents = await getDb().select({
      invoiceId: invoiceEvents.invoiceId,
      approvedAt: invoiceEvents.occurredAt,
    }).from(invoiceEvents).where(sql`
      ${invoiceEvents.eventType} = ${invoiceEventTypes.approval}
      AND ${invoiceEvents.role} = 'Aprobador'
      AND lower(${invoiceEvents.userId}) = ${user.email.toLowerCase()}
      AND EXISTS (
        SELECT 1 FROM ${invoiceRecords}
        WHERE ${invoiceRecords.id} = ${invoiceEvents.invoiceId}
          AND ${invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState)}
      )
    `).orderBy(desc(invoiceEvents.occurredAt));

    const latestApprovalByInvoice = new Map<string, Date>();
    for (const event of approvalEvents) {
      if (!latestApprovalByInvoice.has(event.invoiceId)) {
        latestApprovalByInvoice.set(event.invoiceId, event.approvedAt);
      }
    }
    const invoiceIds = [...latestApprovalByInvoice.keys()];
    if (invoiceIds.length === 0) return Response.json({ invoices: [] });

    const rows = await getDb().select({
      id: invoiceRecords.id,
      number: invoiceRecords.number,
      supplier: invoiceRecords.supplier,
      supplierNit: invoiceRecords.supplierNit,
      area: invoiceRecords.area,
      stage: invoiceRecords.stage,
      currentRole: invoiceRecords.currentRole,
      workflowState: invoiceRecords.workflowState,
    }).from(invoiceRecords).where(sql`
      ${inArray(invoiceRecords.id, invoiceIds)}
      AND ${invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState)}
      AND ${notLike(invoiceRecords.sourceKey, "pdf:%")}
      AND ${inArray(invoiceRecords.documentType, acceptedDocumentTypes)}
    `);

    const invoices = rows.map((row) => ({
      id: row.id,
      number: row.number,
      supplier: row.supplier,
      supplierNit: row.supplierNit,
      area: row.area || "Sin área",
      approvedAt: latestApprovalByInvoice.get(row.id)?.toISOString() ?? null,
      currentStage: row.stage,
      currentRole: row.currentRole,
      currentLocation: invoiceCurrentLocation(row.currentRole, row.stage, row.workflowState),
    })).sort((left, right) => (right.approvedAt ?? "").localeCompare(left.approvedAt ?? ""));

    const areas = [...new Set(invoices.map((invoice) => invoice.area))].sort((a, b) => a.localeCompare(b));
    return Response.json({ invoices, areas });
  } catch (error) {
    console.error("No fue posible consultar las facturas aprobadas por el usuario:", error);
    return Response.json({ error: "No fue posible consultar las facturas aprobadas." }, { status: 500 });
  }
}
