import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceFiles, invoiceRecords, paymentBatchItems, paymentBatches } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { updateInvoiceWithEventQuery } from "@/lib/invoice-events";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { databaseErrorCode } from "@/lib/db-errors";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { validNetAmount } from "@/lib/net-payment";

function parseHistory(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function isValidDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

export async function POST(request: Request) {
  const user = await requireApiUser(["Preparación de pago"], request);
  if (user instanceof Response) return user;

  try {
    const payload = (await request.json()) as { invoiceIds?: unknown; paymentDate?: unknown };
    if (
      !Array.isArray(payload.invoiceIds) ||
      payload.invoiceIds.length === 0 ||
      payload.invoiceIds.length > 500 ||
      payload.invoiceIds.some((id) => typeof id !== "string" || !id.trim())
    ) {
      return Response.json({ error: "Selecciona entre 1 y 500 documentos para preparar el pago." }, { status: 400 });
    }
    if (new Set(payload.invoiceIds).size !== payload.invoiceIds.length) {
      return Response.json({ error: "La selección contiene documentos duplicados." }, { status: 400 });
    }
    if (typeof payload.paymentDate !== "string" || !isValidDate(payload.paymentDate)) {
      return Response.json({ error: "Ingresa una fecha de pago válida." }, { status: 400 });
    }

    const invoiceIds = payload.invoiceIds as string[];
    const db = getDb();
    const invoices = await db.select().from(invoiceRecords)
      .where(and(
        inArray(invoiceRecords.id, invoiceIds),
        invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
      ));
    if (invoices.length !== invoiceIds.length) {
      return Response.json({ error: "Uno o más documentos seleccionados ya no están disponibles." }, { status: 409 });
    }
    const causationFileIds = invoices
      .map((invoice) => invoice.workflowState.causationDocumentFileId)
      .filter((id): id is string => typeof id === "string");
    const causationFiles = causationFileIds.length
      ? await db.select({
          id: invoiceFiles.id,
          invoiceId: invoiceFiles.invoiceId,
        }).from(invoiceFiles).where(and(
          inArray(invoiceFiles.id, causationFileIds),
          eq(invoiceFiles.fileKind, "causation_document"),
          eq(invoiceFiles.contentType, "application/pdf"),
        ))
      : [];
    const causationFilesById = new Map(causationFiles.map((file) => [file.id, file.invoiceId]));
    const notReady = invoices.find((invoice) =>
      invoice.currentRole !== "Preparación de pago" ||
      invoice.stage !== "En revisión" ||
      typeof invoice.workflowState.causationDocument !== "string" ||
      !/^[A-Z]{2,5}-\d+(?:-\d+)*$/i.test(invoice.workflowState.causationDocument.trim()) ||
      typeof invoice.workflowState.causationDocumentFileId !== "string" ||
      causationFilesById.get(invoice.workflowState.causationDocumentFileId) !== invoice.id
    );
    if (notReady) {
      return Response.json({ error: "Todos los documentos deben estar en Preparación de pago y tener número y PDF de causación válidos." }, { status: 409 });
    }
    const missingNet = invoices.filter((invoice) => !validNetAmount(invoice.workflowState.netAmount));
    if (missingNet.length) {
      return Response.json({
        error: `Falta valor neto en: ${missingNet.map((invoice) => invoice.number).join(", ")}.`,
        missingNetInvoices: missingNet.map((invoice) => ({ id: invoice.id, number: invoice.number })),
      }, { status: 400 });
    }

    const batchId = crypto.randomUUID();
    const now = new Date().toISOString();
    const updateQueries = invoices.map((invoice) => {
      const previousState = invoice.workflowState;
      const visits = Array.isArray(previousState.workflowVisits)
        ? previousState.workflowVisits.filter((visit): visit is Record<string, unknown> => Boolean(visit) && typeof visit === "object")
        : [];
      const updatedVisits = [...visits];
      let openVisit = updatedVisits[updatedVisits.length - 1];
      if (!openVisit || typeof openVisit.endedAt === "string") {
        openVisit = {
          role: invoice.currentRole,
          user: "Sin asignar",
          startedAt: previousState.stageEnteredAt ?? invoice.receivedAt,
        };
        updatedVisits.push(openVisit);
      }
      if (openVisit && typeof openVisit.endedAt !== "string") {
        const startedAt = typeof openVisit.startedAt === "string" ? new Date(openVisit.startedAt).getTime() : Date.now();
        updatedVisits[updatedVisits.length - 1] = {
          ...openVisit,
          endedAt: now,
          durationSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
        };
      }
      updatedVisits.push({ role: "Aprobación de pago", user: "Sin asignar", startedAt: now });
      const workflowState = {
        ...previousState,
        paymentBatchId: batchId,
        paymentDate: payload.paymentDate as string,
        paymentApprovalStatus: "Pendiente",
        stageEnteredAt: now,
        workflowVisits: updatedVisits,
      };
      const movement = `Incluido en el lote ${batchId} para pago el ${payload.paymentDate}. Enviado a Aprobación de pago.`;
      const history = [
        `${now} · ${user.name} (${user.role}) · ${movement}`,
        ...parseHistory(invoice.history),
      ].slice(0, 2000);

      return updateInvoiceWithEventQuery({
        set: {
          stage: "En revisión",
          currentRole: "Aprobación de pago",
          workflowState,
          history: JSON.stringify(history),
          updatedAt: now,
        },
        where: and(
          eq(invoiceRecords.id, invoice.id),
          eq(invoiceRecords.currentRole, "Preparación de pago"),
          eq(invoiceRecords.updatedAt, invoice.updatedAt),
        ),
        event: {
          type: invoiceEventTypes.paymentBatchCreated,
          actor: { email: user.email, name: user.name, role: user.role },
          fromStage: invoice.stage,
          fromRole: invoice.currentRole,
          toStage: "En revisión",
          toRole: "Aprobación de pago",
          area: invoice.area || null,
          reason: movement,
          occurredAt: new Date(now),
          metadata: { paymentBatchId: batchId, paymentDate: payload.paymentDate },
        },
      });
    });

    const batchQueries = [
      db.insert(paymentBatches).values({
        id: batchId,
        paymentDate: payload.paymentDate,
        createdBy: user.email,
        createdAt: now,
      }),
      ...updateQueries,
      db.insert(paymentBatchItems).values(invoiceIds.map((invoiceId) => ({ batchId, invoiceId, active: true }))),
      db.execute(sql`
        SELECT 1 / CASE
          WHEN (
            SELECT count(*) FROM ${invoiceRecords}
            WHERE ${invoiceRecords.workflowState} ->> 'paymentBatchId' = ${batchId}
          ) = ${invoiceIds.length}
          THEN 1
          ELSE 0
        END
      `),
    ] as const;
    const results = await db.batch(batchQueries);
    const updatedInvoiceCount = results.slice(1, updateQueries.length + 1).reduce(
      (count, result) => count + (Array.isArray(result) ? result.length : 0),
      0,
    );
    if (updatedInvoiceCount !== invoiceIds.length) {
      return Response.json({ error: "Algunos documentos cambiaron de bandeja. Actualiza la lista y vuelve a preparar el lote." }, { status: 409 });
    }

    return Response.json({ batchId, paymentDate: payload.paymentDate, invoiceCount: invoiceIds.length });
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "23503" || code === "23505" || code === "22012") {
      return Response.json({ error: "Uno o más documentos cambiaron de bandeja. Actualiza la lista y vuelve a preparar el lote." }, { status: 409 });
    }
    console.error("No fue posible crear el lote de pago:", error);
    return Response.json({ error: "No fue posible crear el lote de pago. Inténtalo de nuevo o contacta al administrador." }, { status: 500 });
  }
}
