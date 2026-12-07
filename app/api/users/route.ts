import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appUsers } from "@/db/schema";
import { roleAssignments, userProfiles } from "@/auth";
import { requireApiUser } from "@/lib/api-auth";
import { findManagedUser, fixedAdminEmail, validUserRoles } from "@/lib/app-users";

function isFixedAdmin(email: string) {
  return email.toLowerCase() === fixedAdminEmail();
}

function validEmail(value: unknown): value is string {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

async function storedUsers() {
  try {
    return await getDb().select().from(appUsers);
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return [];
    throw error;
  }
}

export async function GET() {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const assignments = roleAssignments();
    const profiles = userProfiles();
    const databaseUsers = await storedUsers();
    const usersByEmail = new Map(Object.entries(assignments).map(([email, roles]) => [email, {
      email,
      roles,
      active: true,
      area: profiles[email]?.area ?? "",
      costCenter: profiles[email]?.costCenter ?? "",
    }]));
    for (const stored of databaseUsers) usersByEmail.set(stored.email, stored);
    usersByEmail.set(fixedAdminEmail(), {
      email: fixedAdminEmail(),
      roles: ["Administrador"],
      active: true,
      area: "",
      costCenter: "",
    });

    const currentProfile = await findManagedUser(user.email);
    const profile = currentProfile
      ? { area: currentProfile.area, costCenter: currentProfile.costCenter }
      : profiles[user.email.toLowerCase()] ?? { area: "", costCenter: "" };

    if (isFixedAdmin(user.email)) {
      const users = [...usersByEmail.values()].sort((left, right) => left.email.localeCompare(right.email));
      return Response.json({ users, profile, availableRoles: ["Radicador", "Aprobador", "Contabilidad", "Consulta global", "Aprobación de pago", "Preparación de pago", "Rechazos DIAN manuales", "Tesorería", "Legalizaciones"] });
    }

    const approvers = user.role === "Administrador" || user.role === "Radicador"
      ? [...usersByEmail.values()]
          .filter((candidate) => candidate.active && candidate.roles.includes("Aprobador"))
          .map(({ email, area, costCenter }) => ({ email, area, costCenter }))
          .sort((left, right) => left.email.localeCompare(right.email))
      : [];
    return Response.json({ users: approvers, profile });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No fue posible consultar los usuarios.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;
  if (!isFixedAdmin(user.email)) return Response.json({ error: "Solo el administrador principal puede gestionar usuarios." }, { status: 403 });

  try {
    const payload = (await request.json()) as { email?: unknown; roles?: unknown; area?: unknown; costCenter?: unknown };
    if (!validEmail(payload.email)) return Response.json({ error: "Escribe un correo electrónico válido." }, { status: 400 });
    const email = payload.email.trim().toLowerCase();
    if (isFixedAdmin(email)) return Response.json({ error: "La cuenta administradora principal está protegida." }, { status: 400 });
    const roles = validUserRoles(payload.roles);
    if (roles.length === 0) return Response.json({ error: "Asigna al menos un rol operativo." }, { status: 400 });

    const db = getDb();
    const [existing] = await db.select({ email: appUsers.email }).from(appUsers).where(eq(appUsers.email, email)).limit(1);
    if (existing) return Response.json({ error: "Ese usuario ya existe; edita su registro." }, { status: 409 });

    const [created] = await db.insert(appUsers).values({
      email,
      roles,
      active: true,
      area: typeof payload.area === "string" ? payload.area.trim().slice(0, 120) : "",
      costCenter: typeof payload.costCenter === "string" ? payload.costCenter.trim().slice(0, 120) : "",
    }).returning();
    return Response.json({ user: created }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No fue posible crear el usuario.";
    return Response.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;
  if (!isFixedAdmin(user.email)) return Response.json({ error: "Solo el administrador principal puede gestionar usuarios." }, { status: 403 });

  try {
    const payload = (await request.json()) as { email?: unknown; roles?: unknown; active?: unknown; area?: unknown; costCenter?: unknown };
    if (!validEmail(payload.email)) return Response.json({ error: "Correo electrónico inválido." }, { status: 400 });
    const email = payload.email.trim().toLowerCase();
    if (isFixedAdmin(email)) return Response.json({ error: "La cuenta administradora principal no se puede modificar ni inactivar." }, { status: 400 });

    const existing = await findManagedUser(email);
    const assignments = roleAssignments();
    const profiles = userProfiles();
    const roles = payload.roles === undefined
      ? existing?.roles ?? assignments[email] ?? []
      : validUserRoles(payload.roles);
    const active = typeof payload.active === "boolean" ? payload.active : existing?.active ?? true;
    if (active && roles.length === 0) return Response.json({ error: "Un usuario activo debe tener al menos un rol." }, { status: 400 });
    if (roles.some((role) => role === "Administrador")) return Response.json({ error: "No se puede asignar el rol de administrador principal." }, { status: 400 });

    const db = getDb();
    const values = {
      email,
      roles,
      active,
      area: typeof payload.area === "string" ? payload.area.trim().slice(0, 120) : existing?.area ?? profiles[email]?.area ?? "",
      costCenter: typeof payload.costCenter === "string" ? payload.costCenter.trim().slice(0, 120) : existing?.costCenter ?? profiles[email]?.costCenter ?? "",
      updatedAt: new Date().toISOString(),
    };
    const [updated] = await db.insert(appUsers).values(values).onConflictDoUpdate({
      target: appUsers.email,
      set: values,
    }).returning();
    return Response.json({ user: updated });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No fue posible actualizar el usuario.";
    return Response.json({ error: message }, { status: 500 });
  }
}