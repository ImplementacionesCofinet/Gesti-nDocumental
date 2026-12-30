import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { requireApiUser } from "@/lib/api-auth";
import { downloadDocument } from "@/lib/document-storage";
import { getPaymentApproverEmail } from "@/lib/invoice-workflow";
import { areasForEmail, isAssignedToApproverGroup } from "@/lib/app-users";
import { invoiceFiles, invoiceRecords } from "@/db/schema";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { paymentApprovalFollowUpCondition } from "@/lib/payment-approval-follow-up";
import { approvedByUserCondition, pendingApprovalCondition } from "@/lib/invoice-follow-up-conditions";

const globalArchiveRoles = new Set(["Contabilidad", "Aprobación de pago", "Preparación de pago", "Tesorería"]);
const globalReadRoles = new Set(["Administrador", "Consulta global", "Dirección contable"]);

function safeHeaderFilename(filename: string) {
  return filename.replace(/[\r\n"\\]/g, "_");
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ fileId: string }> },
) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  const { fileId } = await params;

  try {
    const db = getDb();
    const [file] = await db.select().from(invoiceFiles).where(eq(invoiceFiles.id, fileId)).limit(1);
    if (!file) return Response.json({ error: "Archivo no encontrado." }, { status: 404 });
    const [invoice] = await db.select().from(invoiceRecords).where(and(
      eq(invoiceRecords.id, file.invoiceId),
      invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
    )).limit(1);
    if (!invoice) return Response.json({ error: "Factura no encontrada." }, { status: 404 });
    const canViewGlobalArchive = globalArchiveRoles.has(user.role) && invoice.stage === "Archivada";
    const approverArea = user.role === "Aprobador" ? await areasForEmail(user.email) : [];
    const isCurrentAreaApprover = user.role === "Aprobador" &&
      isAssignedToApproverGroup(invoice.workflowState, approverArea);
    const paymentProofId = invoice.workflowState.paymentProof;
    const [paymentProof] = user.role === "Aprobador" && invoice.stage === "Archivada" && typeof paymentProofId === "string"
      ? await db.select({ id: invoiceFiles.id })
          .from(invoiceFiles)
          .where(and(
            eq(invoiceFiles.id, paymentProofId),
            eq(invoiceFiles.invoiceId, invoice.id),
            eq(invoiceFiles.fileKind, "payment_proof"),
          ))
          .limit(1)
      : [];
    const canViewOwnPaidInvoice = user.role === "Aprobador" &&
      invoice.stage === "Archivada" &&
      getPaymentApproverEmail(invoice.workflowState) === user.email.toLowerCase() &&
      paymentProof?.id === paymentProofId;
    const [paymentFollowUpInvoice] = user.role === "Preparación de pago" && invoice.currentRole !== user.role
      ? await db.select({ id: invoiceRecords.id }).from(invoiceRecords).where(and(
          eq(invoiceRecords.id, invoice.id),
          paymentApprovalFollowUpCondition(),
        )).limit(1)
      : [];
    const [consultationInvoice] = ["Contabilidad", "Preparación de pago", "Aprobador"].includes(user.role)
      ? await db.select({ id: invoiceRecords.id }).from(invoiceRecords).where(and(
          eq(invoiceRecords.id, invoice.id),
          user.role === "Aprobador" ? approvedByUserCondition(user.email) : pendingApprovalCondition(),
        )).limit(1)
      : [];
    if (
      !globalReadRoles.has(user.role) &&
      invoice.currentRole !== user.role &&
      !canViewGlobalArchive &&
      !paymentFollowUpInvoice &&
      !consultationInvoice &&
      !isCurrentAreaApprover &&
      !canViewOwnPaidInvoice
    ) {
      return Response.json({ error: "Esta factura no está en tu bandeja." }, { status: 403 });
    }
    if (
      user.role === "Aprobador" &&
      invoice.currentRole === "Aprobador" &&
      invoice.assignedTo?.toLowerCase() !== user.email.toLowerCase() &&
      !isCurrentAreaApprover &&
      !canViewOwnPaidInvoice &&
      !consultationInvoice
    ) {
      return Response.json({ error: "Esta factura está asignada a otro aprobador." }, { status: 403 });
    }
    if (user.role === "Aprobador" && invoice.currentRole !== user.role && !canViewOwnPaidInvoice && !consultationInvoice) {
      return Response.json({ error: "Solo puedes consultar las facturas archivadas que aprobaste y fueron pagadas." }, { status: 403 });
    }

    const object = await downloadDocument(file.objectKey);

    const download = new URL(request.url).searchParams.get("download") === "1";
    return new Response(object.body, {
      headers: {
        "Content-Type": file.contentType,
        "Content-Length": String(file.size),
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${safeHeaderFilename(file.filename)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No fue posible leer el archivo.";
    return Response.json({ error: message }, { status: 500 });
  }
}
