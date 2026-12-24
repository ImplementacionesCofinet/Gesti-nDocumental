import { and, sql, type SQLWrapper } from "drizzle-orm";

export const invoiceStartDate = process.env.INVOICE_MAILBOX_START_DATE?.trim() || "2026-12-01";

const startDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(invoiceStartDate);
const startDateValue = startDateMatch
  ? new Date(`${invoiceStartDate}T00:00:00-05:00`)
  : new Date(Number.NaN);

if (
  !startDateMatch ||
  !Number.isFinite(startDateValue.getTime()) ||
  startDateValue.toISOString().slice(0, 10) !== invoiceStartDate
) {
  throw new Error(`INVOICE_MAILBOX_START_DATE tiene un formato inválido: ${invoiceStartDate}. Usa YYYY-MM-DD.`);
}

export const invoiceStartTimestamp = startDateValue.toISOString();

export function invoiceReceivedOnOrAfterStartDate(receivedAt: SQLWrapper) {
  return sql`CASE
    WHEN ${receivedAt} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN ${receivedAt}::date >= ${invoiceStartDate}::date
    ELSE ${receivedAt}::timestamptz >= ${invoiceStartTimestamp}::timestamptz
  END`;
}

export function isInvoiceReceivedOnOrAfterStartDate(receivedAt: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(receivedAt)) {
    const date = new Date(`${receivedAt}T00:00:00Z`);
    return Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === receivedAt &&
      receivedAt >= invoiceStartDate;
  }
  const timestamp = Date.parse(receivedAt);
  return Number.isFinite(timestamp) && timestamp >= startDateValue.getTime();
}

export function invoiceIsVisible(receivedAt: SQLWrapper, workflowState: SQLWrapper) {
  return and(
    invoiceReceivedOnOrAfterStartDate(receivedAt),
    sql`NOT (${workflowState} ? 'ownCompanyInvoiceExclusion')`,
    sql`NOT (${workflowState} ? 'invoiceExclusion')`,
  );
}

export function isInvoiceExcluded(workflowState: Record<string, unknown>) {
  return Object.hasOwn(workflowState, "ownCompanyInvoiceExclusion") ||
    Object.hasOwn(workflowState, "invoiceExclusion");
}

export function isInvoiceVisible(receivedAt: string, workflowState: Record<string, unknown>) {
  return isInvoiceReceivedOnOrAfterStartDate(receivedAt) && !isInvoiceExcluded(workflowState);
}
