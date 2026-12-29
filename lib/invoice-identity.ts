import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceFiles, invoiceRecords } from "@/db/schema";
import { isInvoiceExcluded } from "@/lib/invoice-visibility";

export function normalizeCufe(cufe: string) {
  return cufe.trim().toLowerCase();
}

export function sharedPrimaryFilePredicate(invoiceId: string, cufe: string) {
  const normalized = normalizeCufe(cufe);
  return sql`exists (
    select 1 from ${invoiceFiles} as active_file
    join ${invoiceFiles} as other_file on other_file.object_key = active_file.object_key
      and other_file.invoice_id <> active_file.invoice_id
    join ${invoiceRecords} as other_invoice on other_invoice.id = other_file.invoice_id
    where active_file.invoice_id = ${invoiceId}
      and active_file.file_kind in ('pdf', 'xml')
      and btrim(active_file.object_key) <> ''
      and ${normalized} <> ''
      and btrim(coalesce(other_invoice.cufe, '')) <> ''
      and lower(btrim(other_invoice.cufe)) <> ${normalized}
  )`;
}

export async function findInvoiceByCufe(cufe: string) {
  const normalized = normalizeCufe(cufe);
  if (!normalized) return { kind: "none" as const };
  const rows = await getDb().select().from(invoiceRecords)
    .where(sql`lower(btrim(${invoiceRecords.cufe})) = ${normalized}`);
  const active = rows.filter((row) => !isInvoiceExcluded(row.workflowState));
  if (active.length > 1) return { kind: "ambiguous" as const };
  if (active.length === 1) return { kind: "active" as const, invoice: active[0] };
  return rows.length ? { kind: "hidden" as const } : { kind: "none" as const };
}

export async function findInvoiceBySourceKey(sourceKey: string) {
  const [invoice] = await getDb().select().from(invoiceRecords)
    .where(eq(invoiceRecords.sourceKey, sourceKey)).limit(1);
  return invoice;
}

export function cufeConflictMessage(kind: "hidden" | "ambiguous") {
  return kind === "hidden"
    ? "Existe una factura oculta con ese CUFE. Solicita revisión a un administrador."
    : "Hay varias facturas activas con ese CUFE. Solicita revisión antes de continuar.";
}
