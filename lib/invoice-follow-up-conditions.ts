import { and, eq, inArray, notLike, sql } from "drizzle-orm";
import { invoiceEvents, invoiceRecords } from "@/db/schema";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { invoiceIsVisible } from "@/lib/invoice-visibility";

const acceptedDocumentTypes = [
  "Factura electrónica",
  "Nota crédito",
  "Nota débito",
  "Documento equivalente",
  "Cuenta de cobro",
];

function eligibleFollowUpInvoice() {
  return and(
    invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
    notLike(invoiceRecords.sourceKey, "pdf:%"),
    inArray(invoiceRecords.documentType, acceptedDocumentTypes),
  );
}

export function pendingApprovalCondition() {
  return and(
    eligibleFollowUpInvoice(),
    eq(invoiceRecords.currentRole, "Aprobador"),
    sql`${invoiceRecords.stage} <> 'Archivada'`,
  );
}

export function approvalEventByUserCondition(email: string) {
  return and(
    eq(invoiceEvents.eventType, invoiceEventTypes.approval),
    eq(invoiceEvents.role, "Aprobador"),
    sql`lower(${invoiceEvents.userId}) = ${email.toLowerCase()}`,
  );
}

export function approvedByUserCondition(email: string) {
  return and(
    eligibleFollowUpInvoice(),
    sql`exists (
      select 1 from ${invoiceEvents}
      where ${invoiceEvents.invoiceId} = ${invoiceRecords.id}
        and ${approvalEventByUserCondition(email)}
    )`,
  );
}
