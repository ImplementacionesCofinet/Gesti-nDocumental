import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceEvents, invoiceRecords } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { areasForEmail, isAssignedToApproverGroup } from "@/lib/app-users";
import { invoiceReceivedOnOrAfterStartDate } from "@/lib/invoice-visibility";

const archiveRoles = new Set([
  "Contabilidad",
  "Aprobación de pago",
  "Preparación de pago",
  "Tesorería",
]);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const { invoiceId } = await params;
    const db = getDb();
    const [invoice] = await db.select().from(invoiceRecords)
      .where(and(
        eq(invoiceRecords.id, invoiceId),
        invoiceReceivedOnOrAfterStartDate(invoiceRecords.receivedAt),
      ))
      .limit(1);
    if (!invoice) return Response.json({ error: "Factura no encontrada." }, { status: 404 });

    let canRead = user.role === "Administrador" || user.role === "Consulta global" || user.role === "Dirección contable";
    if (!canRead && invoice.currentRole === user.role) {
      canRead = true;
      if (user.role === "Aprobador") {
        const approverArea = await areasForEmail(user.email);
        canRead = invoice.assignedTo?.toLowerCase() === user.email.toLowerCase() ||
          isAssignedToApproverGroup(invoice.workflowState, approverArea);
      }
    }
    if (!canRead && invoice.stage === "Archivada" && archiveRoles.has(user.role)) {
      canRead = true;
    }
    if (!canRead && user.role === "Aprobador" && invoice.stage === "Archivada") {
      canRead =
        invoice.workflowState.paymentApprovedByEmail === user.email.toLowerCase() ||
        (Array.isArray(invoice.workflowState.workflowVisits) &&
          invoice.workflowState.workflowVisits.some((visit) =>
            visit && typeof visit === "object" &&
            "role" in visit && visit.role === "Aprobador" &&
            "user" in visit && typeof visit.user === "string" &&
            visit.user.toLowerCase() === user.email.toLowerCase()
          ));
    }
    if (!canRead) return Response.json({ error: "No tienes permiso para consultar la bitácora de esta factura." }, { status: 403 });

    const events = await db.select().from(invoiceEvents)
      .where(eq(invoiceEvents.invoiceId, invoiceId))
      .orderBy(desc(invoiceEvents.occurredAt), desc(invoiceEvents.id));

    return Response.json({ events });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No fue posible consultar la bitácora.";
    return Response.json({ error: message }, { status: 500 });
  }
}
