import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { invoiceRecords, workflowNotifications } from "@/db/schema";
import { requireApiUser } from "@/lib/api-auth";
import { invoiceReceivedOnOrAfterStartDate } from "@/lib/invoice-visibility";

export async function GET() {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const db = getDb();
    const notifications = await db
      .select()
      .from(workflowNotifications)
      .where(and(
        eq(workflowNotifications.recipientEmail, user.email.toLowerCase()),
        sql`EXISTS (
          SELECT 1 FROM ${invoiceRecords}
          WHERE ${invoiceRecords.id} = ${workflowNotifications.invoiceId}
            AND ${invoiceReceivedOnOrAfterStartDate(invoiceRecords.receivedAt)}
        )`,
      ))
      .orderBy(desc(workflowNotifications.createdAt))
      .limit(50);

    return Response.json({
      notifications,
      unreadCount: notifications.filter((notification) => !notification.read).length,
    });
  } catch (error) {
    return Response.json({
      error: error instanceof Error ? error.message : "No fue posible cargar las notificaciones.",
      notifications: [],
      unreadCount: 0,
    }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const payload = (await request.json()) as { id?: number; all?: boolean };
    const db = getDb();
    if (payload.all) {
      await db.update(workflowNotifications)
        .set({ read: true })
        .where(eq(workflowNotifications.recipientEmail, user.email.toLowerCase()));
    } else if (typeof payload.id === "number") {
      await db.update(workflowNotifications)
        .set({ read: true })
        .where(and(
          eq(workflowNotifications.id, payload.id),
          eq(workflowNotifications.recipientEmail, user.email.toLowerCase()),
        ));
    } else {
      return Response.json({ error: "Indica la notificación que deseas marcar." }, { status: 400 });
    }
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({
      error: error instanceof Error ? error.message : "No fue posible actualizar la notificación.",
    }, { status: 400 });
  }
}
