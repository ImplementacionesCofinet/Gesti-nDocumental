import { and, desc, eq, inArray, notLike, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceRecords } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { daysPendingSince, resolveAssignmentDate } from "@/lib/follow-up-views";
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
  const user = await requireApiUser(["Contabilidad", "Preparación de pago"]);
  if (user instanceof Response) return user;

  try {
    const rows = await getDb().select({
      id: invoiceRecords.id,
      number: invoiceRecords.number,
      supplier: invoiceRecords.supplier,
      supplierNit: invoiceRecords.supplierNit,
      area: invoiceRecords.area,
      stage: invoiceRecords.stage,
      currentRole: invoiceRecords.currentRole,
      assignedTo: invoiceRecords.assignedTo,
      createdAt: invoiceRecords.createdAt,
      history: invoiceRecords.history,
      workflowState: invoiceRecords.workflowState,
      assignmentEventAt: sql<Date | null>`(
        SELECT e.fecha_hora
        FROM factura_eventos e
        WHERE e.factura_id = "invoice_records"."id"
          AND e.tipo_evento = ${invoiceEventTypes.assignment}
          AND e.bandeja_destino = 'Aprobador'
        ORDER BY e.fecha_hora DESC
        LIMIT 1
      )`,
    }).from(invoiceRecords).where(and(
      invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
      eq(invoiceRecords.currentRole, "Aprobador"),
      sql`${invoiceRecords.stage} <> 'Archivada'`,
      notLike(invoiceRecords.sourceKey, "pdf:%"),
      inArray(invoiceRecords.documentType, acceptedDocumentTypes),
    )).orderBy(desc(invoiceRecords.receivedAt));

    const invoices = rows.map((row) => {
      const state = row.workflowState;
      const area = typeof state.approverArea === "string" ? state.approverArea : row.area;
      const individual = state.approverAssignmentMode === "individual" || Boolean(row.assignedTo);
      const assignment = individual
        ? row.assignedTo ?? "Sin asignar"
        : area ? `Grupo · ${area}` : "Grupo de aprobadores";
      const resolved = resolveAssignmentDate({
        eventDate: row.assignmentEventAt,
        history: row.history,
        workflowState: state,
        createdAt: row.createdAt,
      });

      return {
        id: row.id,
        number: row.number,
        supplier: row.supplier,
        supplierNit: row.supplierNit,
        area: area || "Sin área",
        assignment,
        assignedAt: resolved.assignedAt,
        assignmentDateEstimated: resolved.estimated,
        daysPending: daysPendingSince(resolved.assignedAt),
        stage: row.stage,
        currentRole: row.currentRole,
      };
    });

    const areas = [...new Set(invoices.map((invoice) => invoice.area))].sort((a, b) => a.localeCompare(b));
    return Response.json({ invoices, areas });
  } catch (error) {
    console.error("No fue posible consultar las facturas pendientes de aprobación:", error);
    return Response.json({ error: "No fue posible consultar las facturas pendientes de aprobación." }, { status: 500 });
  }
}
