import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { InvoiceEventType } from "@/lib/invoice-event-types";

export const paymentBatches = pgTable("payment_batches", {
  id: text("id").primaryKey(),
  paymentDate: text("payment_date").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const invoiceRecords = pgTable(
  "invoice_records",
  {
    id: text("id").primaryKey(),
    sourceKey: text("source_key").notNull(),
    number: text("number").notNull(),
    prefix: text("prefix").notNull().default(""),
    folio: text("folio").notNull(),
    supplier: text("supplier").notNull(),
    supplierNit: text("supplier_nit").notNull().default(""),
    amount: bigint("amount", { mode: "number" }).notNull().default(0),
    dueDate: text("due_date"),
    dueSource: text("due_source").notNull().default("No registrada"),
    receivedAt: text("received_at").notNull(),
    area: text("area").notNull().default(""),
    costCenter: text("cost_center").notNull().default(""),
    recipientName: text("recipient_name").notNull(),
    recipientNit: text("recipient_nit").notNull(),
    stage: text("stage").notNull().default("Nueva"),
    currentRole: text("current_role").notNull().default("Radicador"),
    assignedTo: text("assigned_to"),
    internalNumber: text("internal_number"),
    paymentTerm: text("payment_term"),
    documentType: text("document_type").notNull().default("Factura electrónica"),
    sourceSubject: text("source_subject").notNull().default(""),
    documentReference: text("document_reference"),
    routingHint: text("routing_hint").notNull().default("CXP"),
    relatedDocumentReference: text("related_document_reference"),
    documentReason: text("document_reason"),
    description: text("description").notNull().default(""),
    cufe: text("cufe"),
    history: text("history").notNull().default("[]"),
    workflowState: jsonb("workflow_state").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    mailbox: text("mailbox").notNull(),
    sourceMessageId: text("source_message_id").notNull(),
    sourceAttachmentId: text("source_attachment_id").notNull(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => ({
    sourceKeyUnique: uniqueIndex("uq_invoice_records_source_key").on(table.sourceKey),
    cufeActiveUnique: uniqueIndex("uq_invoice_records_cufe_active")
      .on(sql`lower(btrim(${table.cufe}))`)
      .where(sql`${table.cufe} IS NOT NULL AND btrim(${table.cufe}) <> '' AND NOT (${table.workflowState} ? 'invoiceExclusion') AND NOT (${table.workflowState} ? 'ownCompanyInvoiceExclusion')`),
    currentRoleIndex: index("idx_invoice_records_current_role").on(table.currentRole),
    dueDateIndex: index("idx_invoice_records_due_date").on(table.dueDate),
  }),
);

export const invoiceEvents = pgTable(
  "factura_eventos",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    invoiceId: text("factura_id")
      .notNull()
      .references(() => invoiceRecords.id, { onDelete: "restrict" }),
    eventType: text("tipo_evento").$type<InvoiceEventType>().notNull(),
    fromStage: text("estado_origen"),
    fromRole: text("bandeja_origen"),
    toStage: text("estado_destino"),
    toRole: text("bandeja_destino"),
    area: text("area"),
    userId: text("usuario_id"),
    role: text("rol"),
    occurredAt: timestamp("fecha_hora", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    reason: text("motivo_comentario"),
    origin: text("origen", {
      enum: ["aplicativo", "migracion_excel", "admin", "backfill"],
    }).notNull().default("aplicativo"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  },
  (table) => ({
    invoiceDateIndex: index("idx_factura_eventos_factura_fecha").on(table.invoiceId, table.occurredAt),
    typeDateIndex: index("idx_factura_eventos_tipo_fecha").on(table.eventType, table.occurredAt),
    backfillRadicationUnique: uniqueIndex("uq_factura_eventos_backfill_radicacion")
      .on(table.invoiceId)
      .where(sql`${table.eventType} = 'radicacion' AND ${table.origin} = 'backfill'`),
  }),
);

export const invoiceFiles = pgTable(
  "invoice_files",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoiceRecords.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    fileKind: text("file_kind").notNull(),
    contentType: text("content_type").notNull(),
    objectKey: text("object_key").notNull(),
    size: integer("size").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => ({
    invoiceFilenameUnique: uniqueIndex("uq_invoice_files_invoice_filename").on(table.invoiceId, table.filename),
    invoiceIndex: index("idx_invoice_files_invoice_id").on(table.invoiceId),
  }),
);

export const ingestionMessages = pgTable(
  "ingestion_messages",
  {
    id: serial("id").primaryKey(),
    messageId: text("message_id").notNull(),
    attachmentId: text("attachment_id").notNull(),
    mailbox: text("mailbox").notNull(),
    subject: text("subject").notNull().default(""),
    receivedAt: text("received_at").notNull(),
    attachmentName: text("attachment_name").notNull(),
    status: text("status").notNull().default("processing"),
    errorMessage: text("error_message"),
    invoiceId: text("invoice_id"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => ({
    messageAttachmentUnique: uniqueIndex("uq_ingestion_messages_message_attachment").on(table.messageId, table.attachmentId),
    statusIndex: index("idx_ingestion_messages_status").on(table.status),
  }),
);

export const appUsers = pgTable("app_users", {
  email: text("email").primaryKey(),
  roles: jsonb("roles").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  active: boolean("active").notNull().default(true),
  legacyArea: text("area").default(""),
  costCenter: text("cost_center").notNull().default(""),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const appUserAreas = pgTable("app_user_areas", {
  userEmail: text("user_email").notNull().references(() => appUsers.email, { onDelete: "cascade" }),
  area: text("area").notNull(),
}, (table) => ({
  primaryKey: primaryKey({ columns: [table.userEmail, table.area] }),
  validArea: check("app_user_areas_area_check", sql`${table.area} = btrim(${table.area}) AND ${table.area} <> ''`),
  normalizedUnique: uniqueIndex("uq_app_user_areas_normalized").on(table.userEmail, sql`lower(${table.area})`),
  areaIndex: index("idx_app_user_areas_area").on(sql`lower(${table.area})`),
}));

export const dianReportConfirmations = pgTable("dian_report_confirmations", {
  invoiceId: text("invoice_id").primaryKey().references(() => invoiceRecords.id, { onDelete: "restrict" }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const workflowNotifications = pgTable(
  "workflow_notifications",
  {
    id: serial("id").primaryKey(),
    recipientEmail: text("recipient_email").notNull(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoiceRecords.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    message: text("message").notNull(),
    read: boolean("read").notNull().default(false),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => ({
    recipientIndex: index("idx_workflow_notifications_recipient").on(table.recipientEmail),
  }),
);

export const documentCounters = pgTable("document_counters", {
  key: text("key").primaryKey(),
  value: integer("value").notNull().default(0),
});

export const paymentBatchItems = pgTable(
  "payment_batch_items",
  {
    batchId: text("batch_id")
      .notNull()
      .references(() => paymentBatches.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoiceRecords.id, { onDelete: "cascade" }),
    active: boolean("active").notNull().default(true),
  },
  (table) => ({
    primaryKey: primaryKey({ columns: [table.batchId, table.invoiceId] }),
    activeInvoiceUnique: uniqueIndex("uq_payment_batch_items_active_invoice").on(table.invoiceId).where(sql`active`),
  }),
);
