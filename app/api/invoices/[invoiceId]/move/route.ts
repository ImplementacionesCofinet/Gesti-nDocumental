import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { requireApiUser } from "@/lib/api-auth";
import type { AppRole } from "@/lib/api-auth";
import {
  appUserAreas,
  appUsers,
  invoiceFiles,
  invoiceRecords,
  workflowNotifications,
} from "@/db/schema";
import { invoiceEventTypes } from "@/lib/invoice-event-types";
import { invoiceIsVisible } from "@/lib/invoice-visibility";
import { updateInvoiceWithEvent } from "@/lib/invoice-events";
import { activeManagedUserRoles, rolesForEmail } from "@/lib/app-users";
import { validNetAmount } from "@/lib/net-payment";

const validRoles = new Set<AppRole>([
  "Administrador",
  "Radicador",
  "Aprobador",
  "Contabilidad",
  "Preparación de pago",
  "Rechazos DIAN manuales",
  "Legalizaciones",
]);

const stagesByRole: Record<AppRole, string> = {
  Administrador: "Nueva",
  Radicador: "Devuelta",
  Aprobador: "En revisión",
  Contabilidad: "En revisión",
  "Consulta global": "En revisión",
  "Aprobación de pago": "En revisión",
  "Preparación de pago": "En revisión",
  Tesorería: "En pago",
  Legalizaciones: "En revisión",
  "Dirección contable": "En revisión",
  "Rechazos DIAN manuales": "Por rechazar",
};

const validReasonCategories = new Set([
  "Área no corresponde",
  "Usuario no disponible (vacaciones/ausencia)",
  "Error de radicación",
  "Corrección de flujo",
  "Otro",
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
): Promise<Response> {
  try {
    const { invoiceId } = await params;

    const auth = await requireApiUser(["Administrador"], request);
    if (auth instanceof Response) return auth;

    const authUser = auth as { email: string; name: string; role: AppRole };
    if (authUser.role !== "Administrador") {
      return Response.json(
        { error: "Solo Administrador puede mover facturas." },
        { status: 403 },
      );
    }

    const body = (await request.json()) as Record<string, unknown>;
    const destType = body.destType as string | undefined;
    const destValue = body.destValue as string | undefined;
    const destArea = body.destArea as string | undefined;
    const reasonCategory = body.reasonCategory as string | undefined;
    const reasonText = body.reasonText as string | undefined;

    if (!destType || !["area", "user", "role"].includes(destType)) {
      return Response.json({ error: "destType inválido" }, { status: 400 });
    }
    if (!destValue || typeof destValue !== "string") {
      return Response.json({ error: "destValue requerido" }, { status: 400 });
    }
    if (destArea !== undefined && typeof destArea !== "string") {
      return Response.json({ error: "Área destino inválida" }, { status: 400 });
    }
    if (!reasonCategory || typeof reasonCategory !== "string" || !validReasonCategories.has(reasonCategory)) {
      return Response.json({ error: "reasonCategory inválida" }, { status: 400 });
    }

    if (reasonCategory === "Otro" && !reasonText?.trim()) {
      return Response.json({ error: "Se requiere texto para 'Otro'" }, { status: 400 });
    }

    const db = getDb();
    const [invoice] = await db
      .select()
      .from(invoiceRecords)
      .where(and(
        eq(invoiceRecords.id, invoiceId),
        invoiceIsVisible(invoiceRecords.receivedAt, invoiceRecords.workflowState),
      ))
      .limit(1);

    if (!invoice) {
      return Response.json(
        { error: "Factura no encontrada o anterior al 1-dic-2026" },
        { status: 404 },
      );
    }

    const workflowState = (invoice.workflowState as Record<string, unknown> | null) || {};
    const paymentBatchId = workflowState.paymentBatchId as string | undefined;

    if (paymentBatchId) {
      return Response.json(
        { error: `La factura está en el lote ${paymentBatchId}; retírela primero` },
        { status: 400 },
      );
    }

    let destRole: AppRole | null = null;
    let destUserEmail: string | null = null;
    let destAreaName: string | null = null;

    if (destType === "role") {
      if (!validRoles.has(destValue as AppRole)) {
        return Response.json({ error: "Rol destino inválido" }, { status: 400 });
      }
      destRole = destValue as AppRole;

      if (["Aprobador", "Contabilidad", "Preparación de pago"].includes(destRole)) {
        if (!destArea?.trim()) {
          return Response.json({ error: `Se requiere área para ${destRole}` }, { status: 400 });
        }
      }
      if (destArea) destAreaName = destArea;
    } else if (destType === "area") {
      if (!destValue.trim()) {
        return Response.json({ error: "Área requerida" }, { status: 400 });
      }

      destAreaName = destValue;
      destRole = "Aprobador";
    } else if (destType === "user") {
      if (!destValue.includes("@")) {
        return Response.json({ error: "Email inválido" }, { status: 400 });
      }

      if (!destArea?.trim()) {
        return Response.json({ error: "Área requerida para usuario" }, { status: 400 });
      }

      const userAreas = await db
        .select()
        .from(appUserAreas)
        .where(eq(appUserAreas.userEmail, destValue.toLowerCase()));

      if (!userAreas.some((ua) => ua.area === destArea)) {
        return Response.json({ error: `Usuario no existe en área ${destArea}` }, { status: 400 });
      }

      destUserEmail = destValue.toLowerCase();
      destAreaName = destArea;
      destRole = "Aprobador";
      if (!(await rolesForEmail(destUserEmail)).includes(destRole)) {
        return Response.json({ error: `Usuario no tiene el rol ${destRole}` }, { status: 400 });
      }
    }

    if ((destType === "role" || destType === "area") && destAreaName && destRole) {
      const areaUsers = await db
        .select({ email: appUsers.email, roles: appUsers.roles, active: appUsers.active })
        .from(appUserAreas)
        .innerJoin(appUsers, eq(appUserAreas.userEmail, appUsers.email))
        .where(eq(appUserAreas.area, destAreaName));
      if (areaUsers.length === 0) {
        return Response.json({ error: `El área "${destAreaName}" no existe.` }, { status: 400 });
      }
      if (!areaUsers.some((user) => activeManagedUserRoles(user).includes(destRole))) {
        return Response.json({ error: `El área "${destAreaName}" no tiene usuarios activos con el rol ${destRole}.` }, { status: 400 });
      }
    }

    const newStage = stagesByRole[destRole || "Radicador"];

    if (destRole === "Preparación de pago") {
      const causationDocument = typeof workflowState.causationDocument === "string"
        ? workflowState.causationDocument.trim()
        : "";
      const causationDocumentFileId = typeof workflowState.causationDocumentFileId === "string"
        ? workflowState.causationDocumentFileId
        : "";
      if (!/^[A-Z]{2,5}-\d+(?:-\d+)*$/i.test(causationDocument)) {
        return Response.json({ error: "Falta documento de causación" }, { status: 400 });
      }
      const [causationFile] = causationDocumentFileId
        ? await db.select({ id: invoiceFiles.id }).from(invoiceFiles).where(and(
            eq(invoiceFiles.id, causationDocumentFileId),
            eq(invoiceFiles.invoiceId, invoice.id),
            eq(invoiceFiles.fileKind, "causation_document"),
            eq(invoiceFiles.contentType, "application/pdf"),
          )).limit(1)
        : [];
      if (!causationFile) {
        return Response.json({ error: "Falta PDF de causación" }, { status: 400 });
      }
      if (invoice.currentRole === "Contabilidad" && !validNetAmount(workflowState.netAmount)) {
        return Response.json({ error: "Falta el valor neto a pagar" }, { status: 400 });
      }
    }

    const finalReasonText = reasonCategory === "Otro"
      ? `Otro: ${reasonText || ""}`
      : reasonCategory;

    // Update in atomic transaction using CTE (updateInvoiceWithEvent)
    const updated = await updateInvoiceWithEvent({
      set: {
        stage: newStage,
        currentRole: destRole || "Radicador",
        area: destAreaName || invoice.area,
        assignedTo: destUserEmail || null,
        ...(destRole === "Aprobador" && destAreaName ? {
          workflowState: {
            ...workflowState,
            approverArea: destAreaName,
            approverAssignmentMode: destUserEmail ? "individual" : "group",
          },
        } : {}),
        updatedAt: new Date().toISOString(),
      },
      where: and(
        eq(invoiceRecords.id, invoiceId),
        eq(invoiceRecords.updatedAt, invoice.updatedAt),
        sql`coalesce(${invoiceRecords.workflowState}->>'paymentBatchId', '') = ''`,
      ),
      event: {
        type: invoiceEventTypes.adminMove,
        actor: { email: authUser.email, name: authUser.name, role: authUser.role },
        fromStage: invoice.stage,
        fromRole: invoice.currentRole as AppRole,
        toStage: newStage,
        toRole: destRole || "Radicador",
        area: destAreaName || invoice.area,
        reason: finalReasonText,
        origin: "admin",
        metadata: {
          reason: finalReasonText,
          adminEmail: authUser.email,
          adminName: authUser.name,
        },
      },
    });

    if (updated.length === 0) {
      return Response.json({ error: "La factura cambió; actualiza e inténtalo de nuevo." }, { status: 409 });
    }

    // If update succeeded, send notifications (non-blocking, failures don't roll back the transaction)
    try {
      if (destUserEmail) {
        await db.insert(workflowNotifications).values({
          recipientEmail: destUserEmail,
          invoiceId,
          title: "Factura reasignada",
          message: `Factura ${invoice.number} reasignada. Motivo: ${finalReasonText}`,
        });
      } else if (destAreaName) {
        const areaUsers = await db
          .select()
          .from(appUserAreas)
          .where(eq(appUserAreas.area, destAreaName));

        for (const au of areaUsers) {
          await db.insert(workflowNotifications).values({
            recipientEmail: au.userEmail,
            invoiceId,
            title: "Factura movida a tu área",
            message: `Factura ${invoice.number} movida a tu área. Motivo: ${finalReasonText}`,
          });
        }
      }
    } catch (notificationError) {
      console.error("Error sending notifications (non-blocking):", notificationError);
      // Don't fail the response; notifications are fire-and-forget
    }

    return Response.json({ success: true, invoiceId });
  } catch (error) {
    console.error("Error moving invoice:", error);
    return Response.json(
      { error: "Error interno del servidor" },
      { status: 500 },
    );
  }
}
