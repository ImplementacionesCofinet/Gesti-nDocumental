import { and, DrizzleQueryError, eq, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { requireApiUser } from "@/lib/api-auth";
import { approverEmailsForArea, areasForEmail, environmentRoleAssignments, fixedAdminEmail, isAssignedToApproverGroup, rolesForEmail } from "@/lib/app-users";
import type { AppRole } from "@/lib/api-auth";
import { appUsers, invoiceEvents, invoiceFiles, invoiceRecords, paymentBatchItems, workflowNotifications } from "@/db/schema";
import { updateInvoiceWithEvent } from "@/lib/invoice-events";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { normalizeNit } from "@/lib/dian-identifiers";
import { legalizationOrigin } from "@/lib/legalization-routing";
import { invoiceFilenameBase } from "@/lib/document-naming.js";
import { renameInvoiceStorage } from "@/lib/document-storage";
import { sendMicrosoftGraphMail } from "@/lib/microsoft-graph";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { cufeConflictMessage, findInvoiceByCufe } from "@/lib/invoice-identity";
import { databaseConstraint, databaseErrorCode } from "@/lib/db-errors";
import { validNetAmount } from "@/lib/net-payment";

const workflowFieldsByRole: Record<AppRole, Set<string>> = {
  Administrador: new Set([
    "stage", "currentRole", "assignedTo", "area", "costCenter", "relatedDocumentReference",
    "documentReason", "documentType", "sourceSubject", "documentReference", "routingHint",
    "description", "paymentTerm", "internalReturnReason", "accountingReturnReason",
    "treasuryReturnReason", "rejectionReason", "legalizationDocument", "causationDocument",
    "returnReasonCategory", "comments", "lastMovement",
  ]),
  Radicador: new Set([
    "stage", "currentRole", "assignedTo", "area", "internalReturnReason", "returnReasonCategory", "comments",
    "lastMovement",
  ]),
  Aprobador: new Set([
    "stage", "currentRole", "area", "relatedDocumentReference",
    "documentReason", "internalReturnReason", "rejectionReason", "returnReasonCategory", "comments",
    "lastMovement",
  ]),
  Contabilidad: new Set([
    "stage", "currentRole", "relatedDocumentReference", "documentReason",
    "accountingReturnReason", "rejectionReason", "causationDocument", "returnReasonCategory", "comments",
    "lastMovement",
  ]),
  "Consulta global": new Set(["stage", "currentRole", "paymentApprovalStatus", "lastMovement"]),
  "Aprobación de pago": new Set([
    "stage", "currentRole", "paymentApprovalStatus", "comments", "lastMovement",
  ]),
  "Preparación de pago": new Set(["comments", "lastMovement"]),
  Tesorería: new Set([
    "stage", "currentRole", "treasuryReturnReason", "returnReasonCategory", "comments", "lastMovement",
  ]),
  Legalizaciones: new Set([
    "stage", "currentRole", "assignedTo", "legalizationDocument", "legalizationReturnReason", "returnReasonCategory", "comments", "lastMovement",
  ]),
  "Dirección contable": new Set(),
  "Rechazos DIAN manuales": new Set([
    "stage", "comments", "lastMovement",
  ]),
};

const validRoles = new Set<AppRole>([
  "Administrador", "Radicador", "Aprobador", "Contabilidad", "Aprobación de pago",
  "Preparación de pago", "Rechazos DIAN manuales", "Tesorería", "Legalizaciones",
]);
const validStages = new Set(["Nueva", "En revisión", "Devuelta", "Por rechazar", "En pago", "Archivada"]);
const editableInvoiceFields = new Set([
  "number", "prefix", "folio", "supplier", "supplierNit", "amount", "dueDate", "dueSource",
  "recipientName", "recipientNit", "documentType", "description", "paymentTerm", "cufe", "issueDate",
]);
const editableDocumentTypes = new Set([
  "Factura electrónica", "Nota crédito", "Nota débito", "Documento equivalente",
]);
const validReturnCategories = new Set([
  "Falta de documentos o soportes", "Área no corresponde", "Datos incompletos o incorrectos",
  "Centro de costos o área", "Corrección solicitada al proveedor", "Diferencia de valor o concepto", "Otro",
]);
const causationDocumentPattern = /^[A-Z]{2,5}-\d+(?:-\d+)*$/;
const allowedTransitions: Record<AppRole, Set<AppRole>> = {
  Administrador: new Set(validRoles),
  Radicador: new Set(["Aprobador", "Legalizaciones"]),
  Aprobador: new Set(["Radicador", "Contabilidad", "Rechazos DIAN manuales"]),
  Contabilidad: new Set(["Aprobador", "Preparación de pago", "Legalizaciones", "Rechazos DIAN manuales"]),
  "Consulta global": new Set(["Preparación de pago", "Tesorería"]),
  "Aprobación de pago": new Set(["Preparación de pago", "Tesorería"]),
  "Preparación de pago": new Set(),
  Tesorería: new Set(["Contabilidad"]),
  Legalizaciones: new Set(["Radicador", "Contabilidad"]),
  "Dirección contable": new Set(),
  "Rechazos DIAN manuales": new Set(),
};
const stagesByRole: Record<AppRole, Set<string>> = {
  Administrador: validStages,
  Radicador: new Set(["Nueva", "Devuelta"]),
  Aprobador: new Set(["En revisión"]),
  Contabilidad: new Set(["En revisión"]),
  "Consulta global": new Set(),
  "Aprobación de pago": new Set(["En revisión"]),
  "Preparación de pago": new Set(["En revisión"]),
  Tesorería: new Set(["En pago", "Archivada"]),
  Legalizaciones: new Set(["En revisión", "Archivada"]),
  "Dirección contable": new Set(),
  "Rechazos DIAN manuales": new Set(["Por rechazar", "Archivada"]),
};

function parseHistory(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function excludesAssignmentEmail(area: string): boolean {
  const normalize = (value: string) =>
    value.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const normalizedArea = normalize(area);
  return Boolean(normalizedArea) && (process.env.NOTIFICATION_EMAIL_EXCLUDED_AREAS ?? "")
    .split(",")
    .some((excludedArea) => normalize(excludedArea) === normalizedArea);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;

  try {
    const { invoiceId } = await params;
    const payload = (await request.json()) as { updates?: Record<string, unknown> };
    const updates = payload.updates;
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      return Response.json({ error: "Actualización inválida." }, { status: 400 });
    }

    const db = getDb();
    const [invoice] = await db.select().from(invoiceRecords).where(and(
      eq(invoiceRecords.id, invoiceId),
      invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
    )).limit(1);
    if (!invoice) return Response.json({ error: "Factura no encontrada." }, { status: 404 });
    if ("netAmount" in updates || "netAmountConfirmed" in updates) {
      const state = invoice.workflowState;
      const accounting = user.role === "Contabilidad" && invoice.currentRole === "Contabilidad";
      const preparation = user.role === "Preparación de pago" && invoice.currentRole === "Preparación de pago" &&
        (!validNetAmount(state.netAmount) || state.netAmountRecordedByRole === "Preparación de pago");
      if (invoice.stage !== "En revisión" || (!accounting && !preparation)) {
        return Response.json({ error: "No tienes permiso para modificar el valor neto en esta bandeja." }, { status: 403 });
      }
      const amount = updates.netAmount;
      if (Object.keys(updates).some((field) => !["netAmount", "netAmountConfirmed"].includes(field)) ||
          !validNetAmount(amount)) {
        return Response.json({ error: "El valor neto debe ser un número entero igual o mayor que cero." }, { status: 400 });
      }
      if (amount > invoice.amount && updates.netAmountConfirmed !== true) {
        return Response.json({ error: "Confirma que el valor neto supera el valor de la factura." }, { status: 400 });
      }
      if (amount === state.netAmount) return Response.json({ id: invoiceId, workflowState: state });
      const now = new Date();
      const workflowState = {
        ...state,
        netAmount: amount,
        netAmountRecordedByRole: user.role,
        netAmountRecordedByEmail: user.email.toLowerCase(),
        netAmountRecordedAt: now.toISOString(),
      };
      const [updated] = await updateInvoiceWithEvent({
        set: { workflowState, updatedAt: now.toISOString() },
        where: and(eq(invoiceRecords.id, invoiceId), eq(invoiceRecords.updatedAt, invoice.updatedAt)),
        event: {
          type: invoiceEventTypes.netAmountUpdated,
          actor: { email: user.email, name: user.name, role: user.role },
          fromStage: invoice.stage, fromRole: invoice.currentRole,
          toStage: invoice.stage, toRole: invoice.currentRole,
          area: invoice.area || null, occurredAt: now,
          reason: "Valor neto a pagar actualizado.",
          metadata: { netAmountBefore: validNetAmount(state.netAmount) ? state.netAmount : null, netAmountAfter: amount },
        },
      });
      if (!updated) return Response.json({ error: "El expediente cambió; actualiza e inténtalo de nuevo." }, { status: 409 });
      return Response.json({ id: invoiceId, workflowState });
    }
    if ("documentTypeCorrection" in updates || "documentTypeCorrectionReason" in updates) {
      if (user.role !== "Contabilidad" || invoice.currentRole !== "Contabilidad" || invoice.stage !== "En revisión") {
        return Response.json({ error: "Solo Contabilidad puede corregir el tipo de documentos en revisión de su bandeja." }, { status: 403 });
      }
      const types = ["Factura electrónica", "Nota crédito"];
      const newType = updates.documentTypeCorrection;
      const reason = typeof updates.documentTypeCorrectionReason === "string" ? updates.documentTypeCorrectionReason.trim() : "";
      if (Object.keys(updates).some((field) => !["documentTypeCorrection", "documentTypeCorrectionReason"].includes(field)) ||
          !types.includes(invoice.documentType) || typeof newType !== "string" || !types.includes(newType) ||
          newType === invoice.documentType || !reason || reason.length > 5000) {
        return Response.json({ error: "Selecciona un tipo distinto entre factura y nota crédito e indica el motivo." }, { status: 400 });
      }
      const now = new Date();
      const [updated] = await updateInvoiceWithEvent({
        set: { documentType: newType, updatedAt: now.toISOString() },
        where: and(eq(invoiceRecords.id, invoiceId), eq(invoiceRecords.updatedAt, invoice.updatedAt)),
        event: {
          type: invoiceEventTypes.documentTypeCorrected,
          actor: { email: user.email, name: user.name, role: user.role },
          fromStage: invoice.stage, fromRole: invoice.currentRole,
          toStage: invoice.stage, toRole: invoice.currentRole,
          area: invoice.area || null, reason, occurredAt: now,
          metadata: { documentTypeBefore: invoice.documentType, documentTypeAfter: newType },
        },
      });
      if (!updated) return Response.json({ error: "El expediente cambió; actualiza e inténtalo de nuevo." }, { status: 409 });
      return Response.json({ id: invoiceId });
    }
    if (user.role === "Preparación de pago" && updates.currentRole === "Contabilidad") {
      const category = typeof updates.returnReasonCategory === "string" ? updates.returnReasonCategory.trim() : "";
      const reason = typeof updates.preparationReturnReason === "string" ? updates.preparationReturnReason.trim() : "";
      if (invoice.currentRole !== "Preparación de pago" || invoice.stage !== "En revisión" || updates.stage !== "En revisión") {
        return Response.json({ error: "Solo puedes devolver documentos en revisión de tu bandeja." }, { status: 403 });
      }
      if (!validReturnCategories.has(category) || !reason || reason.length > 5000 ||
          Object.keys(updates).some((field) => !["currentRole", "stage", "returnReasonCategory", "preparationReturnReason", "lastMovement"].includes(field))) {
        return Response.json({ error: "La devolución requiere categoría y motivo válidos." }, { status: 400 });
      }
      const now = new Date().toISOString();
      const previousState = invoice.workflowState;
      const visits = Array.isArray(previousState.workflowVisits)
        ? previousState.workflowVisits.filter((visit): visit is Record<string, unknown> => Boolean(visit) && typeof visit === "object")
        : [];
      const updatedVisits = [...visits];
      let lastVisit = updatedVisits.at(-1);
      if (!lastVisit || typeof lastVisit.endedAt === "string") {
        lastVisit = {
          role: invoice.currentRole,
          user: invoice.assignedTo ?? "Sin asignar",
          startedAt: previousState.stageEnteredAt ?? invoice.receivedAt,
        };
        updatedVisits.push(lastVisit);
      }
      if (lastVisit && typeof lastVisit.endedAt !== "string") {
        const start = typeof lastVisit.startedAt === "string" ? Date.parse(lastVisit.startedAt) : NaN;
        updatedVisits[updatedVisits.length - 1] = {
          ...lastVisit, endedAt: now,
          durationSeconds: Number.isFinite(start) ? Math.max(0, Math.floor((Date.parse(now) - start) / 1000)) : 0,
        };
      }
      updatedVisits.push({ role: "Contabilidad", user: "Sin asignar", startedAt: now });
      const returnEvents = Array.isArray(previousState.returnEvents) ? previousState.returnEvents : [];
      const priorBatchId = previousState.paymentBatchId;
      const remainingState = { ...previousState };
      delete remainingState.paymentBatchId;
      delete remainingState.paymentDate;
      const movement = `Documento devuelto a Contabilidad por Preparación de pago. Motivo: ${reason}`;
      const workflowState = {
        ...remainingState,
        paymentApprovalStatus: "Pendiente",
        preparationReturnReason: reason,
        returnEvents: [...returnEvents, { category, detail: reason, route: "Contabilidad", at: now, user: user.email, role: user.role }].slice(-500),
        workflowVisits: updatedVisits,
        stageEnteredAt: now,
        lastMovement: movement,
      };
      const history = JSON.stringify([`${now} · ${user.name} (${user.role}) · ${movement}`, ...parseHistory(invoice.history)].slice(0, 2000));
      const environmentAccounting = Object.entries(environmentRoleAssignments())
        .filter(([email, roles]) => email !== fixedAdminEmail() && roles.includes("Contabilidad"))
        .map(([email]) => email);
      const result = await db.execute(sql`
        WITH updated AS (
          UPDATE ${invoiceRecords}
          SET "current_role" = 'Contabilidad', stage = 'En revisión', assigned_to = NULL,
              workflow_state = ${JSON.stringify(workflowState)}::jsonb, history = ${history}, updated_at = ${now}
          WHERE id = ${invoiceId} AND updated_at = ${invoice.updatedAt}
            AND "current_role" = 'Preparación de pago' AND stage = 'En revisión'
          RETURNING id
        ), removed AS (
          UPDATE ${paymentBatchItems} SET active = false
          WHERE invoice_id IN (SELECT id FROM updated) AND active = true
          RETURNING batch_id
        ), causation_actor AS (
          SELECT usuario_id FROM ${invoiceEvents}
          WHERE factura_id = ${invoiceId} AND tipo_evento = ${invoiceEventTypes.causation}
            AND rol = 'Contabilidad' AND usuario_id IS NOT NULL
          ORDER BY fecha_hora DESC, id DESC LIMIT 1
        ), eligible AS (
          SELECT email FROM ${appUsers}
          WHERE active = true AND roles @> '["Contabilidad"]'::jsonb AND lower(email) <> ${fixedAdminEmail()}
          UNION
          SELECT email FROM jsonb_array_elements_text(${JSON.stringify(environmentAccounting)}::jsonb) AS env(email)
          WHERE NOT EXISTS (SELECT 1 FROM ${appUsers} stored WHERE lower(stored.email) = lower(env.email))
        ), recipients AS (
          SELECT email FROM eligible
          WHERE lower(email) = lower((SELECT usuario_id FROM causation_actor))
             OR NOT EXISTS (SELECT 1 FROM eligible WHERE lower(email) = lower((SELECT usuario_id FROM causation_actor)))
        ), inserted_event AS (
          INSERT INTO ${invoiceEvents}
            (factura_id, tipo_evento, estado_origen, bandeja_origen, estado_destino, bandeja_destino,
             area, usuario_id, rol, fecha_hora, motivo_comentario, origen, metadata)
          SELECT id, ${invoiceEventTypes.return}, ${invoice.stage}, ${invoice.currentRole}, 'En revisión', 'Contabilidad',
                 ${invoice.area || null}, ${user.email.toLowerCase()}, ${user.role}, ${now}::timestamptz, ${reason}, 'aplicativo',
                 jsonb_build_object('actorName', ${user.name}::text, 'returnReasonCategory', ${category}::text,
                   'paymentBatchIdBefore', ${typeof priorBatchId === "string" ? priorBatchId : null}::text,
                   'removedBatchIds', (SELECT coalesce(jsonb_agg(batch_id), '[]'::jsonb) FROM removed))
          FROM updated RETURNING factura_id
        ), notifications AS (
          INSERT INTO ${workflowNotifications} (recipient_email, invoice_id, title, message, created_at)
          SELECT recipients.email, updated.id, 'Documento devuelto a Contabilidad', ${movement}, ${now}
          FROM recipients CROSS JOIN updated RETURNING id
        )
        SELECT (SELECT count(*)::int FROM updated) AS updated_count,
          1 / CASE WHEN (SELECT count(*) FROM updated) = 0 OR
            ((SELECT count(*) FROM inserted_event) = 1 AND (SELECT count(*) FROM notifications) > 0)
            THEN 1 ELSE 0 END AS checked
      `);
      if (Number(result.rows[0]?.updated_count) !== 1) {
        return Response.json({ error: "El expediente cambió; actualiza e inténtalo de nuevo." }, { status: 409 });
      }
      return Response.json({ id: invoiceId, workflowState, history });
    }
    if (user.role === "Dirección contable") {
      return Response.json({ error: "Dirección contable es un rol de solo lectura." }, { status: 403 });
    }
    const hasPaymentBatch = typeof invoice.workflowState.paymentBatchId === "string" &&
      Boolean(invoice.workflowState.paymentBatchId.trim());
    if (invoice.stage === "Archivada" && user.role !== "Administrador") {
      return Response.json({ error: "Las facturas archivadas son de solo lectura." }, { status: 403 });
    }
    const isGlobalPaymentApproval = user.role === "Consulta global" &&
      invoice.currentRole === "Aprobación de pago" &&
      Object.keys(updates).every((field) =>
        ["currentRole", "stage", "paymentApprovalStatus", "lastMovement"].includes(field)
      ) &&
      (
        (
          updates.currentRole === "Tesorería" &&
          updates.stage === "En pago" &&
          updates.paymentApprovalStatus === "Aprobada" &&
          hasPaymentBatch
        ) ||
        (
          updates.currentRole === "Preparación de pago" &&
          updates.stage === invoice.stage &&
          updates.paymentApprovalStatus === "Pendiente" &&
          !hasPaymentBatch
        )
      );
    if (user.role === "Consulta global" && !isGlobalPaymentApproval) {
      return Response.json({ error: "Consulta global solo puede aprobar pagos desde esa bandeja." }, { status: 403 });
    }
    const canEditInvoice = user.role === "Radicador" &&
      invoice.currentRole === "Radicador" &&
      invoice.stage !== "Archivada" &&
      !/cuenta de cobro|documento soporte/i.test(invoice.documentType);
    const requestedInvoiceFields = Object.keys(updates).filter((field) => editableInvoiceFields.has(field));
    if (requestedInvoiceFields.length > 0 && !canEditInvoice) {
      return Response.json({ error: "Solo puedes editar los datos mientras la factura está en la bandeja del Radicador." }, { status: 403 });
    }
    if (Object.keys(updates).some((field) =>
      !workflowFieldsByRole[user.role].has(field) && !(canEditInvoice && editableInvoiceFields.has(field))
    )) {
      return Response.json({ error: "La actualización incluye campos no permitidos." }, { status: 400 });
    }
    if (user.role !== "Administrador" && invoice.currentRole !== user.role && !isGlobalPaymentApproval) {
      return Response.json({ error: "Esta factura no está en tu bandeja." }, { status: 403 });
    }
    const approverArea = user.role === "Aprobador" ? await areasForEmail(user.email) : [];
    if (
      user.role === "Aprobador" &&
      invoice.assignedTo?.toLowerCase() !== user.email.toLowerCase() &&
      !isAssignedToApproverGroup(invoice.workflowState, approverArea)
    ) {
      return Response.json({ error: "Esta factura está asignada a otro aprobador." }, { status: 403 });
    }
    if (user.role === "Aprobador" && updates.area !== undefined &&
      (typeof updates.area !== "string" || updates.area.trim().toLowerCase() !== invoice.area.trim().toLowerCase())) {
      return Response.json({ error: "El aprobador no puede cambiar el área asignada." }, { status: 403 });
    }

    const documentUpdates: {
      number?: string;
      prefix?: string;
      folio?: string;
      supplier?: string;
      supplierNit?: string;
      amount?: number;
      dueDate?: string | null;
      dueSource?: string;
      recipientName?: string;
      recipientNit?: string;
      documentType?: string;
      description?: string;
      paymentTerm?: string | null;
      cufe?: string | null;
    } = {};
    for (const field of requestedInvoiceFields) {
      const value = updates[field];
      if (["number", "prefix", "folio", "supplier", "supplierNit", "dueSource", "recipientName", "recipientNit", "documentType", "description", "paymentTerm", "cufe", "issueDate"].includes(field) && typeof value !== "string") {
        return Response.json({ error: `El campo ${field} debe ser texto.` }, { status: 400 });
      }
      if (typeof value === "string" && value.length > (field === "description" ? 5000 : 500)) {
        return Response.json({ error: `El campo ${field} excede la longitud permitida.` }, { status: 400 });
      }
      if (field === "amount" && (!Number.isSafeInteger(value) || Number(value) < 0)) {
        return Response.json({ error: "El valor debe ser un número entero igual o mayor que cero." }, { status: 400 });
      }
      if ((field === "dueDate" || field === "issueDate") && typeof value === "string" && value) {
        const date = new Date(`${value}T00:00:00.000Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
          return Response.json({ error: "Ingresa una fecha válida." }, { status: 400 });
        }
      }
      if (field === "documentType" && typeof value === "string" && !editableDocumentTypes.has(value)) {
        return Response.json({ error: "El tipo documental seleccionado no es válido." }, { status: 400 });
      }
      if (typeof value === "string") {
        const cleaned = value.trim();
        if (field === "number") documentUpdates.number = cleaned;
        if (field === "prefix") documentUpdates.prefix = cleaned;
        if (field === "folio") documentUpdates.folio = cleaned;
        if (field === "supplier") documentUpdates.supplier = cleaned;
        if (field === "supplierNit") documentUpdates.supplierNit = normalizeNit(cleaned);
        if (field === "dueSource") documentUpdates.dueSource = cleaned;
        if (field === "recipientName") documentUpdates.recipientName = cleaned;
        if (field === "recipientNit") documentUpdates.recipientNit = normalizeNit(cleaned);
        if (field === "documentType") documentUpdates.documentType = cleaned;
        if (field === "description") documentUpdates.description = cleaned;
        if (field === "paymentTerm") documentUpdates.paymentTerm = cleaned || null;
        if (field === "cufe") documentUpdates.cufe = cleaned || null;
      }
      if (field === "amount") documentUpdates.amount = Number(value);
      if (field === "dueDate") documentUpdates.dueDate = typeof value === "string" && value ? value : null;
    }
    for (const field of ["number", "folio", "supplier", "supplierNit", "recipientName", "recipientNit"] as const) {
      if (documentUpdates[field] !== undefined && !documentUpdates[field]) {
        return Response.json({ error: "Número, folio, proveedor y datos del destinatario son obligatorios." }, { status: 400 });
      }
    }
    const identityChanged =
      normalizeNit(documentUpdates.supplierNit ?? invoice.supplierNit) !== normalizeNit(invoice.supplierNit) ||
      (documentUpdates.prefix ?? invoice.prefix).toLowerCase() !== invoice.prefix.toLowerCase() ||
      (documentUpdates.folio ?? invoice.folio).toLowerCase() !== invoice.folio.toLowerCase() ||
      (documentUpdates.cufe ?? invoice.cufe ?? "").toLowerCase() !== (invoice.cufe ?? "").toLowerCase();
    if (canEditInvoice && identityChanged) {
      const supplierNit = normalizeNit(documentUpdates.supplierNit ?? invoice.supplierNit);
      const prefix = documentUpdates.prefix ?? invoice.prefix;
      const folio = documentUpdates.folio ?? invoice.folio;
      const cufe = documentUpdates.cufe ?? invoice.cufe ?? "";
      if (cufe) {
        const cufeMatch = await findInvoiceByCufe(cufe);
        if (cufeMatch.kind === "hidden" || cufeMatch.kind === "ambiguous") {
          return Response.json({ error: cufeConflictMessage(cufeMatch.kind) }, { status: 409 });
        }
        if (cufeMatch.kind === "active" && cufeMatch.invoice.id !== invoiceId) {
          return Response.json({ error: "Ya existe otro documento con ese CUFE." }, { status: 409 });
        }
      }
      const duplicateConditions = [
        sql`(
          regexp_replace(regexp_replace(${invoiceRecords.supplierNit}, '[.[:space:]]', '', 'g'), '-[0-9]$', '') = ${supplierNit}
          AND lower(${invoiceRecords.prefix}) = ${prefix.toLowerCase()}
          AND lower(${invoiceRecords.folio}) = ${folio.toLowerCase()}
        )`,
      ];
      if (cufe) duplicateConditions.push(sql`lower(btrim(${invoiceRecords.cufe})) = ${cufe.toLowerCase()}`);
      const [duplicate] = await db.select({ id: invoiceRecords.id }).from(invoiceRecords)
        .where(and(sql`${invoiceRecords.id} <> ${invoiceId}`, or(...duplicateConditions)))
        .limit(1);
      if (duplicate) {
        return Response.json({ error: "Ya existe otro documento con ese CUFE o con el mismo NIT, prefijo y folio." }, { status: 409 });
      }
    }

    const targetRole = typeof updates.currentRole === "string" ? updates.currentRole : invoice.currentRole;
    const targetStage = typeof updates.stage === "string" ? updates.stage : invoice.stage;
    if (!validRoles.has(targetRole as AppRole) || !validStages.has(targetStage)) {
      return Response.json({ error: "La bandeja o el estado solicitado no es válido." }, { status: 400 });
    }
    if (targetRole !== invoice.currentRole && !allowedTransitions[user.role].has(targetRole as AppRole)) {
      return Response.json({ error: "La transición entre bandejas no está permitida para tu rol." }, { status: 403 });
    }
    if (!stagesByRole[targetRole as AppRole].has(targetStage)) {
      return Response.json({ error: "El estado no corresponde a la bandeja seleccionada." }, { status: 400 });
    }
    if (user.role === "Contabilidad" && targetRole === "Rechazos DIAN manuales") {
      if (invoice.currentRole !== "Contabilidad" || invoice.stage !== "En revisión" ||
          invoice.documentType !== "Nota crédito" || targetStage !== "Por rechazar") {
        return Response.json({ error: "Solo puedes enviar notas crédito en revisión de Contabilidad a rechazo manual." }, { status: 403 });
      }
      const reference = typeof updates.relatedDocumentReference === "string"
        ? updates.relatedDocumentReference.trim()
        : invoice.relatedDocumentReference?.trim() ?? "";
      if (!reference || typeof updates.rejectionReason !== "string" || !updates.rejectionReason.trim() ||
          updates.returnReasonCategory !== "Nota crédito aplicada") {
        return Response.json({ error: "Indica la factura relacionada y el motivo de la nota crédito." }, { status: 400 });
      }
      updates.relatedDocumentReference = reference;
    }
    if ((user.role === "Radicador" && targetRole === "Legalizaciones" && invoice.currentRole === "Radicador") ||
        (user.role === "Legalizaciones" && targetRole !== "Legalizaciones" && invoice.currentRole === "Legalizaciones")) {
      if (!(await rolesForEmail(user.email)).includes(user.role)) {
        return Response.json({ error: "No tienes el rol necesario para esta operación." }, { status: 403 });
      }
    }
    if (user.role === "Radicador" && invoice.currentRole === "Radicador" &&
        targetRole === "Legalizaciones" && targetStage !== "En revisión") {
      return Response.json({ error: "El envío a Legalizaciones debe quedar en revisión." }, { status: 400 });
    }
    if (user.role === "Legalizaciones" && invoice.currentRole === "Legalizaciones" && targetRole !== "Legalizaciones") {
      const origin = legalizationOrigin(invoice.workflowState.workflowVisits);
      if ((origin && targetRole !== origin) ||
          (targetRole === "Radicador" && targetStage !== "Devuelta") ||
          (targetRole === "Contabilidad" && targetStage !== "En revisión")) {
        return Response.json({ error: "La devolución debe dirigirse a la bandeja de origen con el estado correspondiente." }, { status: 400 });
      }
    }
    if (
      targetRole === "Preparación de pago" &&
      (invoice.currentRole === "Contabilidad" || invoice.currentRole === "Aprobación de pago")
    ) {
      const causationDocument = String(
        updates.causationDocument ?? invoice.workflowState.causationDocument ?? "",
      ).trim().toUpperCase();
      if (!causationDocumentPattern.test(causationDocument)) {
        return Response.json({ error: "Falta el número del documento de causación. Regístralo antes de enviar a Preparación de pago." }, { status: 400 });
      }
      const existingCausationDocument = String(invoice.workflowState.causationDocument ?? "").trim().toUpperCase();
      const causationFileId = typeof invoice.workflowState.causationDocumentFileId === "string"
        ? invoice.workflowState.causationDocumentFileId
        : "";
      const [causationFile] = causationDocument === existingCausationDocument && causationFileId
        ? await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
            eq(invoiceFiles.id, causationFileId),
            eq(invoiceFiles.invoiceId, invoice.id),
            eq(invoiceFiles.fileKind, "causation_document"),
            eq(invoiceFiles.contentType, "application/pdf"),
          )).limit(1)
        : [];
      if (!causationFile) {
        return Response.json({ error: "Falta el PDF del documento de causación. Adjunta y guarda el PDF antes de enviar a Preparación de pago." }, { status: 400 });
      }
      if (invoice.currentRole === "Contabilidad" && !validNetAmount(invoice.workflowState.netAmount)) {
        return Response.json({ error: "Registra el valor neto a pagar antes de enviar a Preparación de pago." }, { status: 400 });
      }
    }
    if (
      user.role === "Aprobación de pago" &&
      invoice.currentRole === "Aprobación de pago" &&
      targetRole === "Preparación de pago" &&
      hasPaymentBatch
    ) {
      return Response.json({ error: "Este documento ya fue preparado. Aprueba el lote para enviarlo a Tesorería." }, { status: 400 });
    }
    if (
      (user.role === "Aprobación de pago" || user.role === "Consulta global") &&
      targetRole === "Tesorería" &&
      (updates.paymentApprovalStatus !== "Aprobada" || !hasPaymentBatch)
    ) {
      return Response.json({ error: "Solo puedes enviar a Tesorería un pago aprobado que ya tenga un lote de preparación." }, { status: 400 });
    }
    if (
      (user.role === "Aprobación de pago" || user.role === "Consulta global") &&
      updates.paymentApprovalStatus !== undefined &&
      updates.paymentApprovalStatus !== "Aprobada" &&
      updates.paymentApprovalStatus !== "En espera" &&
      updates.paymentApprovalStatus !== "Pendiente"
    ) {
      return Response.json({ error: "El estado de aprobación de pago no es válido." }, { status: 400 });
    }
    if (user.role === "Aprobador" && invoice.currentRole === "Aprobador" && targetRole === "Contabilidad") {
      const hasObservation = Array.isArray(updates.comments) &&
        updates.comments.some((comment) =>
          Boolean(comment) &&
          typeof comment === "object" &&
          "text" in comment &&
          typeof comment.text === "string" &&
          comment.text.trim().length > 0
        );
      if (!hasObservation) {
        return Response.json({ error: "Escribe una observación antes de enviar a Contabilidad." }, { status: 400 });
      }
    }
    if (user.role === "Aprobador" && invoice.currentRole === "Aprobador" && targetRole === "Rechazos DIAN manuales") {
      const creditNoteId = invoice.workflowState.rejectionCreditNote;
      const [creditNote] = typeof creditNoteId === "string"
        ? await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
            eq(invoiceFiles.id, creditNoteId),
            eq(invoiceFiles.invoiceId, invoice.id),
            eq(invoiceFiles.fileKind, "rejection_credit_note"),
          )).limit(1)
        : [];
      if (!creditNote) {
        return Response.json({ error: "Adjunta la nota crédito en PDF antes de enviar el expediente a rechazo manual." }, { status: 400 });
      }
    }

    const now = new Date().toISOString();
    const workflowUpdates = Object.fromEntries(
      Object.entries(updates).filter(([field]) => !editableInvoiceFields.has(field)),
    );
    const {
      comments: requestedComments,
      lastMovement: requestedMovement,
      returnReasonCategory: requestedReturnCategory,
      ...stateUpdates
    } = workflowUpdates;
    if (stateUpdates.causationDocument !== undefined) {
      if (typeof stateUpdates.causationDocument !== "string") {
        return Response.json({ error: "El documento de causación debe ser texto." }, { status: 400 });
      }
      const causationDocument = stateUpdates.causationDocument.trim().toUpperCase();
      if (!causationDocumentPattern.test(causationDocument)) {
        return Response.json({ error: "Usa el formato prefijo-número, por ejemplo CP-12345, FP-12345 o CF-12345." }, { status: 400 });
      }
      stateUpdates.causationDocument = causationDocument;
    }
    const requestedAssignee = typeof updates.assignedTo === "string" ? updates.assignedTo.trim().toLowerCase() : "";
    const requestedApproverArea = typeof updates.area === "string" ? updates.area.trim() : "";
    const existingApproverArea = typeof invoice.workflowState.approverArea === "string"
      ? invoice.workflowState.approverArea
      : "";
    const existingApproverMode = invoice.workflowState.approverAssignmentMode === "individual"
      ? "individual"
      : existingApproverArea ? "group" : "";
    let targetApproverArea = "";
    let targetApproverMode: "group" | "individual" | "" = "";
    let targetAreaApprovers: string[] = [];
    const priorVisits = Array.isArray(invoice.workflowState.workflowVisits)
      ? invoice.workflowState.workflowVisits.filter((visit): visit is Record<string, unknown> => Boolean(visit) && typeof visit === "object")
      : [];
    const previousApprover = [...priorVisits].reverse().find((visit) => visit.role === "Aprobador");
    const previousApproverEmail = typeof previousApprover?.user === "string" ? previousApprover.user.toLowerCase() : "";
    let assignedTo = invoice.assignedTo;
    if (targetRole !== invoice.currentRole) {
      assignedTo = null;
      if (targetRole === "Aprobador") {
        const useAreaRouting = user.role === "Radicador" ||
          Boolean(requestedApproverArea) ||
          Boolean(existingApproverArea);
        if (useAreaRouting) {
          targetApproverArea = requestedApproverArea || existingApproverArea;
          targetAreaApprovers = await approverEmailsForArea(targetApproverArea);
          if (targetAreaApprovers.length === 0) {
            return Response.json({ error: "El área seleccionada no tiene aprobadores activos asignados." }, { status: 400 });
          }
          const returningToIndividualApprover = user.role !== "Radicador" &&
            !requestedApproverArea &&
            existingApproverMode === "individual";
          const individualEmail = requestedAssignee || (returningToIndividualApprover ? previousApproverEmail : "");
          if (individualEmail) {
            if (!targetAreaApprovers.includes(individualEmail)) {
              return Response.json({ error: "El aprobador seleccionado no pertenece al área asignada." }, { status: 400 });
            }
            assignedTo = individualEmail;
            targetApproverMode = "individual";
          } else {
            targetApproverMode = "group";
          }
        } else {
          const approverEmail = requestedAssignee || previousApproverEmail;
          if (!(await rolesForEmail(approverEmail)).includes("Aprobador")) {
            return Response.json({ error: "Selecciona un aprobador corporativo configurado." }, { status: 400 });
          }
          assignedTo = approverEmail;
          targetApproverMode = "individual";
        }
      }
    }
    if (targetRole === "Aprobador" && requestedAssignee) {
      if (targetApproverArea) {
        if (!targetAreaApprovers.includes(requestedAssignee)) {
          return Response.json({ error: "El aprobador seleccionado no pertenece al área asignada." }, { status: 400 });
        }
      } else if (!(await rolesForEmail(requestedAssignee)).includes("Aprobador")) {
        return Response.json({ error: "La asignación debe corresponder a un aprobador configurado." }, { status: 400 });
      }
      assignedTo = requestedAssignee;
      targetApproverMode = "individual";
    }
    if (updates.assignedTo !== undefined && targetRole !== "Aprobador" && targetRole === invoice.currentRole) {
      return Response.json({ error: "La asignación solo puede cambiar al asignar un Aprobador." }, { status: 400 });
    }
    if (user.role === "Radicador" && targetRole === "Aprobador" && !requestedApproverArea) {
      return Response.json({ error: "Selecciona el área responsable para asignar la factura a sus aprobadores." }, { status: 400 });
    }
    if (user.role === "Radicador" && updates.area !== undefined && targetRole !== "Aprobador") {
      return Response.json({ error: "Solo puedes definir el área al asignar la factura a Aprobación." }, { status: 400 });
    }
    const targetRecipientNit = documentUpdates.recipientNit ?? invoice.recipientNit;
    if (invoice.currentRole === "Radicador" && (targetRole === "Aprobador" || targetRole === "Legalizaciones") && normalizeNit(targetRecipientNit) !== "901373083") {
      return Response.json({ error: "No se puede radicar: el NIT destinatario no coincide." }, { status: 400 });
    }

    const previousState = invoice.workflowState;
    const workflowState = { ...previousState, ...stateUpdates };
    if (
      typeof stateUpdates.causationDocument === "string" &&
      stateUpdates.causationDocument !== String(previousState.causationDocument ?? "")
    ) {
      workflowState.causationDocumentFileId = null;
    }
    if (targetApproverArea) {
      workflowState.approverArea = targetApproverArea;
      workflowState.approverAssignmentMode = targetApproverMode || "group";
    } else if (targetApproverMode) {
      workflowState.approverAssignmentMode = targetApproverMode;
    }
    if (user.role === "Aprobador" && invoice.currentRole === "Aprobador" && targetRole === "Contabilidad") {
      workflowState.paymentApprovedByEmail = user.email.toLowerCase();
    }
    if (invoice.currentRole === "Contabilidad" && targetRole === "Preparación de pago") {
      workflowState.paymentApprovalStatus = "Pendiente";
    }
    if (invoice.currentRole === "Aprobación de pago" && targetRole === "Preparación de pago") {
      workflowState.paymentApprovalStatus = "Pendiente";
    }
    if ((user.role === "Aprobación de pago" || user.role === "Consulta global") &&
      targetRole === "Tesorería") {
      workflowState.paymentApprovalStatus = "Aprobada";
    }
    const movement = typeof requestedMovement === "string" ? requestedMovement.trim().slice(0, 1000) : "Actualización del expediente";
    const moved = targetRole !== invoice.currentRole || targetStage !== invoice.stage;
    const assignmentOrAreaChanged = assignedTo !== invoice.assignedTo ||
      Boolean(targetApproverArea && targetApproverArea.toLowerCase() !== existingApproverArea.toLowerCase()) ||
      (typeof updates.area === "string" && updates.area.trim().toLowerCase() !== invoice.area.toLowerCase());
    const adminMoved = user.role === "Administrador" && (moved || assignmentOrAreaChanged);
    const existingVisits = priorVisits;
    let workflowVisits = existingVisits;
    if (moved) {
      const visits = [...existingVisits];
      let openVisit = visits[visits.length - 1];
      if (!openVisit || typeof openVisit.endedAt === "string") {
        openVisit = {
          role: invoice.currentRole,
          user: invoice.assignedTo ?? "Sin asignar",
          startedAt: previousState.stageEnteredAt ?? invoice.receivedAt,
        };
        visits.push(openVisit);
      }
      if (openVisit && typeof openVisit.endedAt !== "string") {
        const startedAt = typeof openVisit.startedAt === "string" ? new Date(openVisit.startedAt).getTime() : Date.now();
        visits[visits.length - 1] = {
          ...openVisit,
          endedAt: now,
          durationSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        };
      }
      if (targetStage !== "Archivada") {
        visits.push({
          role: targetRole,
          user: targetRole === "Aprobador"
            ? targetApproverMode === "group" && targetApproverArea
              ? `Área: ${targetApproverArea}`
              : assignedTo ?? "Sin asignar"
            : "Sin asignar",
          startedAt: now,
        });
      }
      workflowVisits = visits;
    }
    const currentComments = Array.isArray(previousState.comments)
      ? previousState.comments.filter((comment): comment is Record<string, unknown> => Boolean(comment) && typeof comment === "object")
      : [];
    const existingCommentIds = new Set(currentComments.map((comment) => comment.id));
    const newComments = Array.isArray(requestedComments)
      ? requestedComments
          .filter((comment): comment is Record<string, unknown> => Boolean(comment) && typeof comment === "object")
          .filter((comment) => !existingCommentIds.has(comment.id) && typeof comment.text === "string" && comment.text.trim())
          .slice(0, 20)
          .map((comment) => ({
            id: crypto.randomUUID(),
            author: user.name,
            role: user.role,
            text: (comment.text as string).trim().slice(0, 5000),
            date: now,
          }))
      : [];
    const comments = [...newComments, ...currentComments].slice(0, 500);
    const history = [
      `${now} · ${user.name} (${user.role}) · ${movement}`,
      ...parseHistory(invoice.history),
    ].slice(0, 2000);
    Object.assign(workflowState, {
      comments,
      workflowVisits,
      lastMovement: movement,
      ...(moved ? { stageEnteredAt: now } : {}),
    });

    const returnRoute =
      (invoice.currentRole === "Aprobador" && (targetRole === "Radicador" || targetRole === "Rechazos DIAN manuales")) ||
      (user.role === "Contabilidad" && invoice.currentRole === "Contabilidad" && targetRole === "Rechazos DIAN manuales") ||
      (invoice.currentRole === "Contabilidad" && targetRole === "Aprobador") ||
      (user.role === "Legalizaciones" && invoice.currentRole === "Legalizaciones" && (targetRole === "Radicador" || targetRole === "Contabilidad")) ||
      (invoice.currentRole === "Tesorería" && targetRole === "Contabilidad");
    if (returnRoute) {
      const category = typeof requestedReturnCategory === "string" ? requestedReturnCategory.trim() : "";
      const detail = String(
        stateUpdates.internalReturnReason ?? stateUpdates.accountingReturnReason ??
        stateUpdates.treasuryReturnReason ?? stateUpdates.legalizationReturnReason ?? stateUpdates.rejectionReason ?? "",
      ).trim();
      if (!(validReturnCategories.has(category) || (user.role === "Contabilidad" && targetRole === "Rechazos DIAN manuales" && category === "Nota crédito aplicada")) || !detail) {
        return Response.json({ error: "La devolución requiere categoría y motivo." }, { status: 400 });
      }
      const returnEvents = Array.isArray(previousState.returnEvents)
        ? previousState.returnEvents.filter((event): event is Record<string, unknown> => Boolean(event) && typeof event === "object")
        : [];
      workflowState.returnEvents = [
        ...returnEvents,
        { category, detail: detail.slice(0, 5000), route: targetRole, at: now, user: user.email, role: user.role },
      ].slice(-500);
    }

    if (targetRole === "Tesorería" && !causationDocumentPattern.test(String(workflowState.causationDocument ?? "").trim().toUpperCase())) {
      return Response.json({ error: "Registra la causación con formato prefijo-número antes de enviar a Tesorería." }, { status: 400 });
    }
    if (targetStage === "Archivada" && targetRole === "Tesorería") {
      const proofId = workflowState.paymentProof;
      const [proof] = typeof proofId === "string"
        ? await db.select().from(invoiceFiles).where(eq(invoiceFiles.id, proofId)).limit(1)
        : [];
      if (!proof || proof.invoiceId !== invoice.id || proof.fileKind !== "payment_proof") {
        return Response.json({ error: "Adjunta el comprobante de pago antes de archivar." }, { status: 400 });
      }
    }
    if (targetStage === "Archivada" && targetRole === "Legalizaciones" && !String(workflowState.legalizationDocument ?? "").trim()) {
      return Response.json({ error: "Registra el documento de legalización antes de archivar." }, { status: 400 });
    }

    const renamedFiles: Awaited<ReturnType<typeof renameInvoiceStorage>> = [];
    const changesFilename = ["number", "prefix", "folio", "supplier", "issueDate"]
      .some((field) => requestedInvoiceFields.includes(field));
    if (canEditInvoice && changesFilename) {
      const files = await db.select({
        id: invoiceFiles.id,
        filename: invoiceFiles.filename,
        fileKind: invoiceFiles.fileKind,
        objectKey: invoiceFiles.objectKey,
      }).from(invoiceFiles).where(eq(invoiceFiles.invoiceId, invoiceId));
      const pdf = files.find((file) => file.fileKind === "pdf");
      const currentDate = pdf?.filename.match(/^(\d{4}-\d{2}-\d{2})_/)?.[1] || invoice.receivedAt.slice(0, 10);
      const issueDate = typeof updates.issueDate === "string" && updates.issueDate ? updates.issueDate : currentDate;
      const namingChanged = (["number", "prefix", "folio", "supplier"] as const)
        .some((field) => documentUpdates[field] !== undefined && documentUpdates[field] !== invoice[field]) ||
        issueDate !== currentDate;
      const targetBaseName = invoiceFilenameBase({
        issueDate,
        receivedAt: invoice.receivedAt,
        prefix: documentUpdates.prefix ?? invoice.prefix,
        folio: documentUpdates.folio ?? invoice.folio,
        number: documentUpdates.number ?? invoice.number,
        supplier: documentUpdates.supplier ?? invoice.supplier,
      });
      const activeFiles = files.filter((file) => file.fileKind === "pdf" || file.fileKind === "xml");
      if (activeFiles.some((file) => {
        const parts = file.objectKey.split("/");
        return parts.length !== 3 || parts[0] !== "invoices" || !parts[1] || !parts[2];
      })) {
        return Response.json({ error: "No se pudo identificar la carpeta de archivos activos." }, { status: 409 });
      }
      const cufeChanged = documentUpdates.cufe !== undefined &&
        (documentUpdates.cufe ?? "").trim().toLowerCase() !== (invoice.cufe ?? "").trim().toLowerCase();
      const storageWouldChange = activeFiles.some((file) => {
        const parts = file.objectKey.split("/");
        return parts[2] !== `${targetBaseName}.${file.fileKind}`;
      });
      if (cufeChanged && namingChanged && storageWouldChange) {
        return Response.json({ error: "Guarda el cambio de CUFE por separado antes de cambiar datos que renombren archivos." }, { status: 409 });
      }
      if (namingChanged) {
        for (const folder of new Set(activeFiles.map((file) => file.objectKey.split("/")[1]))) {
          const inFolder = activeFiles.filter((file) => file.objectKey.split("/")[1] === folder);
          renamedFiles.push(...await renameInvoiceStorage(inFolder, targetBaseName, folder));
        }
      }
    }

    const [updated] = await updateInvoiceWithEvent({
      set: {
        ...documentUpdates,
        stage: targetStage,
        currentRole: targetRole,
        assignedTo,
        area: targetApproverArea || (typeof updates.area === "string" ? updates.area : invoice.area),
        costCenter: typeof updates.costCenter === "string" ? updates.costCenter : invoice.costCenter,
        relatedDocumentReference: typeof updates.relatedDocumentReference === "string" ? updates.relatedDocumentReference : invoice.relatedDocumentReference,
        documentReason: typeof updates.documentReason === "string" ? updates.documentReason : invoice.documentReason,
        workflowState,
        history: JSON.stringify(history),
        updatedAt: now,
      },
      where: and(eq(invoiceRecords.id, invoiceId), eq(invoiceRecords.updatedAt, invoice.updatedAt)),
      event: {
        type: adminMoved
          ? invoiceEventTypes.adminMove
          : targetRole === "Rechazos DIAN manuales" && moved
            ? invoiceEventTypes.rejection
            : invoice.currentRole === "Tesorería" && targetRole === "Aprobación de pago" && moved
              ? invoiceEventTypes.paymentApprovalReturn
              : returnRoute
                ? invoiceEventTypes.return
                : invoice.currentRole === "Radicador" && targetRole === "Aprobador" &&
                  (moved || assignmentOrAreaChanged)
                  ? invoiceEventTypes.assignment
                  : targetRole === "Preparación de pago" && moved
                    ? invoiceEventTypes.sentToPaymentPreparation
                  : stateUpdates.causationDocument !== undefined
                        ? invoiceEventTypes.causation
                        : stateUpdates.legalizationDocument !== undefined
                      ? invoiceEventTypes.legalization
                      : invoice.currentRole === "Aprobador" && targetRole === "Contabilidad" && moved
                        ? invoiceEventTypes.approval
                        : targetRole === "Legalizaciones" && moved
                          ? invoiceEventTypes.sentToLegalizations
                          : targetRole === "Tesorería" && moved
                              ? invoiceEventTypes.paymentApproval
                              : targetStage === "Archivada" && invoice.currentRole === "Tesorería"
                                ? invoiceEventTypes.payment
                                : stateUpdates.paymentApprovalStatus !== undefined
                                  ? invoiceEventTypes.paymentApproval
                                  : newComments.length > 0
                                    ? invoiceEventTypes.comment
                                    : invoiceEventTypes.invoiceUpdated,
        actor: { email: user.email, name: user.name, role: user.role },
        fromStage: invoice.stage,
        fromRole: invoice.currentRole,
        toStage: targetStage,
        toRole: targetRole,
        area: targetApproverArea ||
          (typeof updates.area === "string" ? updates.area.trim() : invoice.area) ||
          null,
        reason: returnRoute
          ? String(
              stateUpdates.internalReturnReason ?? stateUpdates.accountingReturnReason ??
              stateUpdates.treasuryReturnReason ?? stateUpdates.legalizationReturnReason ?? stateUpdates.rejectionReason ?? "",
            ).trim() || movement
          : newComments[0]?.text ?? movement,
        origin: user.role === "Administrador" ? "admin" : "aplicativo",
        occurredAt: new Date(now),
        metadata: {
          movement,
          changedFields: Object.keys(updates),
          assignedToBefore: invoice.assignedTo,
          assignedToAfter: assignedTo,
          areaBefore: invoice.area,
          areaAfter: targetApproverArea ||
            (typeof updates.area === "string" ? updates.area.trim() : invoice.area),
          returnReasonCategory: requestedReturnCategory ?? null,
          comments: newComments.map((comment) => comment.text),
          renamedFiles: renamedFiles.map((file) => ({
            filename: file.filename,
            objectKey: file.objectKey,
          })),
        },
      },
    });

    if (!updated) return Response.json({ error: "El expediente cambió en otra sesión. Actualiza la bandeja e inténtalo de nuevo." }, { status: 409 });
    if (invoice.currentRole === "Tesorería" && targetRole === "Contabilidad" && typeof previousState.paymentBatchId === "string") {
      await db.update(paymentBatchItems)
        .set({ active: false })
        .where(and(
          eq(paymentBatchItems.invoiceId, invoice.id),
          eq(paymentBatchItems.batchId, previousState.paymentBatchId),
          eq(paymentBatchItems.active, true),
        ));
    }
    for (const file of renamedFiles) {
      await db.update(invoiceFiles)
        .set({ filename: file.filename, objectKey: file.objectKey })
        .where(eq(invoiceFiles.id, file.id));
    }

    const assignmentChanged =
      targetRole === "Aprobador" &&
      (invoice.currentRole !== "Aprobador" ||
        invoice.assignedTo?.toLowerCase() !== assignedTo?.toLowerCase() ||
      (targetApproverArea && targetApproverArea.toLowerCase() !== existingApproverArea.toLowerCase()) ||
      (targetApproverMode && targetApproverMode !== existingApproverMode));
    const warnings: string[] = [];
    if (assignmentChanged) {
      const recipients = targetApproverMode === "individual" && assignedTo
        ? [assignedTo]
        : targetApproverArea
        ? targetAreaApprovers
        : assignedTo ? [assignedTo] : [];
      try {
        await db.insert(workflowNotifications).values(recipients.map((recipientEmail) => ({
          recipientEmail,
          invoiceId: invoice.id,
          title: "Factura asignada para aprobación",
          message: targetApproverArea
            ? `La factura ${invoice.number} fue asignada al área ${targetApproverArea} por ${user.name}.`
            : `La factura ${invoice.number} fue asignada a tu bandeja por ${user.name}.`,
          createdAt: now,
        })));
      } catch (notificationError) {
        console.error("No fue posible guardar la notificación interna:", notificationError);
        warnings.push("La factura se asignó, pero no se pudieron guardar todas las notificaciones internas.");
      }
      const assignmentArea = targetApproverArea || (typeof updates.area === "string" ? updates.area : invoice.area);
      if (!excludesAssignmentEmail(assignmentArea)) {
        const emailResults = await Promise.allSettled(recipients.map((recipientEmail) =>
          sendMicrosoftGraphMail({
            to: recipientEmail,
            subject: `Factura ${invoice.number} asignada para aprobación`,
            htmlBody: `
              <p>Hola,</p>
              <p>La factura <strong>${escapeHtml(invoice.number)}</strong> fue asignada ${targetApproverArea ? `al área <strong>${escapeHtml(targetApproverArea)}</strong>` : "a tu bandeja"} para aprobación.</p>
              <p>Asignó: ${escapeHtml(user.name)} (${escapeHtml(user.role)}).</p>
              <p>Ingresa al sistema de Gestión Documental para revisarla.</p>
            `,
          }),
        ));
        if (emailResults.some((result) => result.status === "rejected")) {
          emailResults.forEach((result) => {
            if (result.status === "rejected") console.error("No fue posible enviar la notificación por correo:", result.reason);
          });
          warnings.push("La factura se asignó, pero no se pudo enviar el correo a todos los aprobadores.");
        }
      }
    }
    if (invoice.currentRole === "Aprobador" && targetRole !== "Aprobador") {
      try {
        await db.update(workflowNotifications)
          .set({ read: true })
          .where(eq(workflowNotifications.invoiceId, invoice.id));
      } catch (notificationError) {
        console.error("No fue posible cerrar las notificaciones del grupo aprobador:", notificationError);
        warnings.push("La factura salió de la bandeja del área, pero alguna notificación puede continuar como no leída.");
      }
    }

    return Response.json({ id: updated.invoiceId, workflowState, history, warnings });
  } catch (error) {
    if (databaseErrorCode(error) === "23505" && databaseConstraint(error) === "uq_invoice_records_cufe_active") {
      return Response.json({ error: "Ya existe otro documento con ese CUFE." }, { status: 409 });
    }
    if (error instanceof DrizzleQueryError) {
      console.error("No fue posible actualizar la factura en la base de datos:", error.cause ?? error);
      return Response.json({ error: "No fue posible actualizar la factura. Inténtalo de nuevo o contacta al administrador." }, { status: 500 });
    }
    const message = error instanceof Error ? error.message : "No fue posible actualizar la factura.";
    return Response.json({ error: message }, { status: 400 });
  }
}