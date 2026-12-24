import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceRecords } from "@/db/schema";
import { isInvoiceExcluded } from "@/lib/invoice-visibility";

export function normalizeCufe(cufe: string) {
  return cufe.trim().toLowerCase();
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
