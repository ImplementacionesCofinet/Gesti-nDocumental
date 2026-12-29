import { and, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core/query-builders/update";
import { getDb } from "@/db";
import { invoiceEvents, invoiceFiles, invoiceRecords } from "@/db/schema";
import type { InvoiceEventType } from "@/lib/invoice-event-types";
import { sharedPrimaryFilePredicate } from "@/lib/invoice-identity";

type InvoiceEventOrigin = "aplicativo" | "migracion_excel" | "admin" | "backfill";

export type InvoiceEventInput = {
  type: InvoiceEventType;
  actor: { email: string | null; name: string; role: string };
  fromStage?: string | null;
  fromRole?: string | null;
  toStage?: string | null;
  toRole?: string | null;
  area?: string | null;
  reason?: string | null;
  origin?: InvoiceEventOrigin;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
};

type InvoiceUpdateEventInput = {
  set: PgUpdateSetSource<typeof invoiceRecords>;
  where: SQL | undefined;
  event: InvoiceEventInput;
};

function eventMetadata(event: InvoiceEventInput) {
  return {
    ...event.metadata,
    actorName: event.actor.name,
  };
}

function eventSelect(
  event: InvoiceEventInput,
  invoiceId: SQLWrapper,
  source: SQLWrapper,
  additionalMetadata: SQL = sql`'{}'::jsonb`,
) {
  return sql`
    SELECT
      gen_random_uuid(),
      ${invoiceId},
      ${event.type}::text,
      ${event.fromStage ?? null}::text,
      ${event.fromRole ?? null}::text,
      ${event.toStage ?? null}::text,
      ${event.toRole ?? null}::text,
      ${event.area ?? null}::text,
      ${event.actor.email?.toLowerCase() ?? null}::text,
      ${event.actor.role}::text,
      ${event.occurredAt ?? new Date()}::timestamptz,
      ${event.reason ?? null}::text,
      ${event.origin ?? "aplicativo"}::text,
      (${JSON.stringify(eventMetadata(event))}::jsonb || ${additionalMetadata})
    FROM ${source}
  `;
}

export function updateInvoiceWithEventQuery({ set, where, event }: InvoiceUpdateEventInput) {
  const db = getDb();
  const updatedInvoice = db.$with("updated_invoice").as(
    db.update(invoiceRecords)
      .set(set)
      .where(where)
      .returning({ id: invoiceRecords.id }),
  );

  return db.with(updatedInvoice)
    .insert(invoiceEvents)
    .select(eventSelect(event, updatedInvoice.id, updatedInvoice))
    .returning({ invoiceId: invoiceEvents.invoiceId });
}

export function insertInvoiceWithEventQuery(
  values: typeof invoiceRecords.$inferInsert,
  event: InvoiceEventInput,
) {
  const db = getDb();
  const insertedInvoice = db.$with("inserted_invoice").as(
    db.insert(invoiceRecords)
      .values(values)
      .returning({ id: invoiceRecords.id }),
  );

  return db.with(insertedInvoice)
    .insert(invoiceEvents)
    .select(eventSelect(event, insertedInvoice.id, insertedInvoice))
    .returning({ invoiceId: invoiceEvents.invoiceId });
}

export function insertInvoiceFileWithEventQuery(
  values: typeof invoiceFiles.$inferInsert,
  event: InvoiceEventInput,
) {
  const db = getDb();
  const insertedFile = db.$with("inserted_file").as(
    db.insert(invoiceFiles)
      .values(values)
      .returning({ id: invoiceFiles.id, invoiceId: invoiceFiles.invoiceId }),
  );

  return db.with(insertedFile)
    .insert(invoiceEvents)
    .select(eventSelect(
      event,
      insertedFile.invoiceId,
      insertedFile,
      sql`jsonb_build_object('fileId', ${insertedFile.id})`,
    ))
    .returning({ invoiceId: invoiceEvents.invoiceId });
}

export function insertInvoiceFileWithUpdateEventQuery(
  values: typeof invoiceFiles.$inferInsert,
  update: InvoiceUpdateEventInput,
) {
  const db = getDb();
  const updatedInvoice = db.$with("updated_invoice").as(
    db.update(invoiceRecords)
      .set(update.set)
      .where(and(eq(invoiceRecords.id, values.invoiceId), update.where))
      .returning({ id: invoiceRecords.id }),
  );
  const insertedFile = db.$with("inserted_file").as(
    db.insert(invoiceFiles).select(sql`
      SELECT ${values.id}, ${updatedInvoice.id}, ${values.filename}, ${values.fileKind},
        ${values.contentType}, ${values.objectKey}, ${values.size ?? 0}, CURRENT_TIMESTAMP::text
      FROM ${updatedInvoice}
    `).returning({ id: invoiceFiles.id, invoiceId: invoiceFiles.invoiceId }),
  );
  return db.with(updatedInvoice, insertedFile)
    .insert(invoiceEvents)
    .select(eventSelect(
      update.event,
      insertedFile.invoiceId,
      insertedFile,
      sql`jsonb_build_object('fileId', ${insertedFile.id})`,
    ))
    .returning({ invoiceId: invoiceEvents.invoiceId });
}

export function replaceInvoiceFileWithUpdateEventQuery(
  values: typeof invoiceFiles.$inferInsert,
  previousFileId: string,
  update: InvoiceUpdateEventInput,
) {
  const db = getDb();
  const updatedInvoice = db.$with("updated_invoice").as(
    db.update(invoiceRecords)
      .set(update.set)
      .where(and(
        eq(invoiceRecords.id, values.invoiceId),
        update.where,
        sql`exists (select 1 from ${invoiceFiles} where ${invoiceFiles.id} = ${previousFileId}
          and ${invoiceFiles.invoiceId} = ${invoiceRecords.id} and ${invoiceFiles.fileKind} = 'pdf')`,
      ))
      .returning({ id: invoiceRecords.id }),
  );
  const replacedFile = db.$with("replaced_file").as(
    db.update(invoiceFiles)
      .set({ fileKind: "replaced_pdf" })
      .where(and(
        eq(invoiceFiles.id, previousFileId),
        eq(invoiceFiles.invoiceId, values.invoiceId),
        eq(invoiceFiles.fileKind, "pdf"),
        sql`exists (select 1 from ${updatedInvoice})`,
      ))
      .returning({ invoiceId: invoiceFiles.invoiceId }),
  );
  const insertedFile = db.$with("inserted_file").as(
    db.insert(invoiceFiles).select(sql`
      SELECT ${values.id}, ${replacedFile.invoiceId}, ${values.filename}, ${values.fileKind},
        ${values.contentType}, ${values.objectKey}, ${values.size ?? 0}, CURRENT_TIMESTAMP::text
      FROM ${replacedFile}
    `).returning({ id: invoiceFiles.id, invoiceId: invoiceFiles.invoiceId }),
  );
  return db.with(updatedInvoice, replacedFile, insertedFile)
    .insert(invoiceEvents)
    .select(eventSelect(update.event, insertedFile.invoiceId, insertedFile))
    .returning({ invoiceId: invoiceEvents.invoiceId });
}

export function repairInvoiceFilesWithEventQuery(input: {
  invoice: typeof invoiceRecords.$inferSelect;
  previousPdf: typeof invoiceFiles.$inferSelect;
  previousXml: typeof invoiceFiles.$inferSelect;
  pdf: typeof invoiceFiles.$inferInsert;
  xml: typeof invoiceFiles.$inferInsert;
  number: string;
  prefix: string;
  folio: string;
  event: InvoiceEventInput;
}) {
  const { invoice, previousPdf, previousXml, pdf, xml, event } = input;
  return getDb().execute(sql`
    WITH updated_invoice AS (
      UPDATE ${invoiceRecords}
      SET number = ${input.number}, prefix = ${input.prefix}, folio = ${input.folio},
          updated_at = ${new Date().toISOString()}
      WHERE id = ${invoice.id} AND updated_at = ${invoice.updatedAt}
        AND number = ${invoice.number} AND cufe = ${invoice.cufe}
        AND ${sharedPrimaryFilePredicate(invoice.id, invoice.cufe ?? "")}
        AND (SELECT count(*) FROM ${invoiceFiles}
             WHERE invoice_id = ${invoice.id} AND file_kind IN ('pdf', 'xml')) = 2
        AND EXISTS (SELECT 1 FROM ${invoiceFiles} WHERE id = ${previousPdf.id}
                    AND invoice_id = ${invoice.id} AND file_kind = 'pdf' AND object_key = ${previousPdf.objectKey})
        AND EXISTS (SELECT 1 FROM ${invoiceFiles} WHERE id = ${previousXml.id}
                    AND invoice_id = ${invoice.id} AND file_kind = 'xml' AND object_key = ${previousXml.objectKey})
      RETURNING id
    ), replaced_files AS (
      UPDATE ${invoiceFiles}
      SET file_kind = CASE WHEN file_kind = 'pdf' THEN 'replaced_pdf' ELSE 'replaced_xml' END
      WHERE invoice_id = ${invoice.id}
        AND ((id = ${previousPdf.id} AND file_kind = 'pdf' AND object_key = ${previousPdf.objectKey})
          OR (id = ${previousXml.id} AND file_kind = 'xml' AND object_key = ${previousXml.objectKey}))
        AND EXISTS (SELECT 1 FROM updated_invoice)
      RETURNING id
    ), inserted_files AS (
      INSERT INTO ${invoiceFiles} (id, invoice_id, filename, file_kind, content_type, object_key, size, created_at)
      SELECT f.id, updated_invoice.id, f.filename, f.file_kind, f.content_type, f.object_key, f.size, CURRENT_TIMESTAMP::text
      FROM updated_invoice
      CROSS JOIN (SELECT count(*) AS n FROM replaced_files) replaced
      CROSS JOIN (VALUES
        (${pdf.id}::text, ${pdf.filename}::text, 'pdf'::text, ${pdf.contentType}::text, ${pdf.objectKey}::text, ${pdf.size ?? 0}::integer),
        (${xml.id}::text, ${xml.filename}::text, 'xml'::text, ${xml.contentType}::text, ${xml.objectKey}::text, ${xml.size ?? 0}::integer)
      ) AS f(id, filename, file_kind, content_type, object_key, size)
      WHERE replaced.n = 2
      RETURNING id
    )
    INSERT INTO ${invoiceEvents}
      (id, factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
       area, usuario_id, rol, fecha_hora, motivo_comentario, origen, metadata)
    SELECT gen_random_uuid(), updated_invoice.id, ${event.type}, ${event.fromStage ?? null}, ${event.fromRole ?? null},
      ${event.toStage ?? null}, ${event.toRole ?? null}, ${event.area ?? null}, ${event.actor.email?.toLowerCase() ?? null},
      ${event.actor.role}, ${event.occurredAt ?? new Date()}::timestamptz, ${event.reason ?? null}, ${event.origin ?? "aplicativo"},
      ${JSON.stringify(eventMetadata(event))}::jsonb || jsonb_build_object('archivosReemplazados',
        CASE WHEN replaced.n = 2 AND inserted.n = 2 THEN 2
             ELSE ('reparacion_incompleta_' || replaced.n || '_' || inserted.n)::integer END)
    FROM updated_invoice
    CROSS JOIN (SELECT count(*) AS n FROM replaced_files) replaced
    CROSS JOIN (SELECT count(*) AS n FROM inserted_files) inserted
    RETURNING factura_id
  `);
}

export async function updateInvoiceWithEvent(input: InvoiceUpdateEventInput) {
  return updateInvoiceWithEventQuery(input);
}
