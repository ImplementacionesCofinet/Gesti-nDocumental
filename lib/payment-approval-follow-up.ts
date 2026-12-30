import { and, eq, inArray, notLike, sql } from "drizzle-orm";
import { invoiceRecords, paymentBatchItems, paymentBatches } from "@/db/schema";
import { invoiceIsVisible } from "@/lib/invoice-visibility";

export function paymentApprovalFollowUpCondition() {
  return and(
    invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
    eq(invoiceRecords.currentRole, "Aprobación de pago"),
    eq(invoiceRecords.stage, "En revisión"),
    notLike(invoiceRecords.sourceKey, "pdf:%"),
    inArray(invoiceRecords.documentType, [
      "Factura electrónica", "Nota crédito", "Nota débito", "Documento equivalente", "Cuenta de cobro",
    ]),
    sql`coalesce(nullif(${invoiceRecords.workflowState}->>'paymentApprovalStatus', ''), 'Pendiente') IN ('Pendiente', 'En espera')`,
    sql`exists (
      select 1 from ${paymentBatchItems}
      inner join ${paymentBatches} on ${paymentBatchItems.batchId} = ${paymentBatches.id}
      where ${paymentBatchItems.invoiceId} = ${invoiceRecords.id}
        and ${paymentBatchItems.active} = true
        and ${paymentBatchItems.batchId} = ${invoiceRecords.workflowState}->>'paymentBatchId'
    )`,
  );
}
