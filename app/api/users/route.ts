import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { appUserAreas, appUsers } from "@/db/schema";
import { roleAssignments, userProfiles } from "@/auth";
import { requireApiUser } from "@/lib/api-auth";
import { activeManagedUserRoles, appUserColumns, areasForEmail, findManagedUser, fixedAdminEmail, validUserRoles } from "@/lib/app-users";

function isFixedAdmin(email: string) {
  return email.toLowerCase() === fixedAdminEmail();
}

function validEmail(value: unknown): value is string {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

async function storedUsers() {
  try {
    return await getDb().select(appUserColumns).from(appUsers);
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return [];
    throw error;
  }
}

function validAreas(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((area) => typeof area !== "string" || !area.trim() || area.trim().length > 120)) return null;
  const areas = value.map((area: string) => area.trim());
  return new Set(areas.map((area: string) => area.toLowerCase())).size === areas.length ? areas : null;
}

export async function GET() {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  try {
    const assignments = roleAssignments();
    const profiles = userProfiles();
    const databaseUsers = await storedUsers();
    const storedAreas = await getDb().select().from(appUserAreas);
    const areaRoles = user.role === "Administrador"
      ? storedAreas.flatMap(({ userEmail, area }) => {
          const stored = databaseUsers.find((candidate) => candidate.email === userEmail);
          const roles = stored ? activeManagedUserRoles(stored) : [];
          return roles.length ? [{ area, roles }] : [];
        })
      : undefined;
    const usersByEmail = new Map(Object.entries(assignments).map(([email, roles]) => [email, {
      email,
      roles,
      active: true,
      areas: profiles[email]?.area ? [profiles[email].area] : [],
      costCenter: profiles[email]?.costCenter ?? "",
    }]));
    for (const stored of databaseUsers) usersByEmail.set(stored.email, {
      ...stored,
      areas: storedAreas.filter((area) => area.userEmail === stored.email).map((area) => area.area),
    });
    usersByEmail.set(fixedAdminEmail(), {
      email: fixedAdminEmail(),
      roles: ["Administrador"],
      active: true,
      areas: [],
      costCenter: "",
    });

    const currentProfile = await findManagedUser(user.email);
    const profile = currentProfile
      ? { areas: await areasForEmail(user.email), costCenter: currentProfile.costCenter }
      : { areas: profiles[user.email.toLowerCase()]?.area ? [profiles[user.email.toLowerCase()].area] : [], costCenter: profiles[user.email.toLowerCase()]?.costCenter ?? "" };

    if (isFixedAdmin(user.email)) {
      const users = [...usersByEmail.values()].sort((left, right) => left.email.localeCompare(right.email));
      return Response.json({ users, profile, areaRoles, availableRoles: ["Radicador", "Aprobador", "Contabilidad", "Consulta global", "Aprobación de pago", "Preparación de pago", "Rechazos DIAN manuales", "Tesorería", "Legalizaciones", "Dirección contable"] });
    }

    const approvers = user.role === "Administrador" || user.role === "Radicador"
      ? [...usersByEmail.values()]
          .filter((candidate) => candidate.active && candidate.roles.includes("Aprobador"))
          .map(({ email, areas, costCenter }) => ({ email, areas, costCenter }))
          .sort((left, right) => left.email.localeCompare(right.email))
      : [];
    return Response.json({ users: approvers, profile, areaRoles });
  } catch (error) {
    console.error("No fue posible consultar los usuarios:", error);
    return Response.json({ error: "No fue posible consultar los usuarios." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;
  if (!isFixedAdmin(user.email)) return Response.json({ error: "Solo el administrador principal puede gestionar usuarios." }, { status: 403 });

  try {
    const payload = (await request.json()) as { email?: unknown; roles?: unknown; areas?: unknown; costCenter?: unknown };
    if (!validEmail(payload.email)) return Response.json({ error: "Escribe un correo electrónico válido." }, { status: 400 });
    const email = payload.email.trim().toLowerCase();
    if (isFixedAdmin(email)) return Response.json({ error: "La cuenta administradora principal está protegida." }, { status: 400 });
    const roles = validUserRoles(payload.roles);
    if (roles.length === 0) return Response.json({ error: "Asigna al menos un rol operativo." }, { status: 400 });
    const areas = validAreas(payload.areas);
    if (!areas) return Response.json({ error: "Selecciona áreas válidas sin duplicados." }, { status: 400 });

    const db = getDb();
    const [existing] = await db.select({ email: appUsers.email }).from(appUsers).where(eq(appUsers.email, email)).limit(1);
    if (existing) return Response.json({ error: "Ese usuario ya existe; edita su registro." }, { status: 409 });

    const [createdRows] = await db.batch([db.insert(appUsers).values({
      email,
      roles,
      active: true,
      costCenter: typeof payload.costCenter === "string" ? payload.costCenter.trim().slice(0, 120) : "",
    }).returning(appUserColumns), db.execute(sql`
      INSERT INTO ${appUserAreas} (user_email, area)
      SELECT ${email}, value FROM jsonb_array_elements_text(${JSON.stringify(areas)}::jsonb)
    `)]);
    return Response.json({ user: { ...createdRows[0], areas } }, { status: 201 });
  } catch (error) {
    console.error("No fue posible crear el usuario:", error);
    return Response.json({ error: "No fue posible crear el usuario." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await requireApiUser(undefined, request);
  if (user instanceof Response) return user;
  if (!isFixedAdmin(user.email)) return Response.json({ error: "Solo el administrador principal puede gestionar usuarios." }, { status: 403 });

  try {
    const payload = (await request.json()) as { email?: unknown; roles?: unknown; active?: unknown; areas?: unknown; costCenter?: unknown };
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
    const areas = payload.areas === undefined
      ? existing
        ? (await getDb().select({ area: appUserAreas.area }).from(appUserAreas).where(eq(appUserAreas.userEmail, email))).map(({ area }) => area)
        : await areasForEmail(email)
      : validAreas(payload.areas);
    if (!areas) return Response.json({ error: "Selecciona áreas válidas sin duplicados." }, { status: 400 });
    if (active && roles.length === 0) return Response.json({ error: "Un usuario activo debe tener al menos un rol." }, { status: 400 });
    if (roles.some((role) => role === "Administrador")) return Response.json({ error: "No se puede asignar el rol de administrador principal." }, { status: 400 });

    const db = getDb();
    const values = {
      email,
      roles,
      active,
      costCenter: typeof payload.costCenter === "string" ? payload.costCenter.trim().slice(0, 120) : existing?.costCenter ?? profiles[email]?.costCenter ?? "",
      updatedAt: new Date().toISOString(),
    };
    const [updatedRows] = await db.batch([db.insert(appUsers).values(values).onConflictDoUpdate({
      target: appUsers.email,
      set: values,
    }).returning(appUserColumns), db.delete(appUserAreas).where(eq(appUserAreas.userEmail, email)), db.execute(sql`
      INSERT INTO ${appUserAreas} (user_email, area)
      SELECT ${email}, value FROM jsonb_array_elements_text(${JSON.stringify(areas)}::jsonb)
    `)]);
    return Response.json({ user: { ...updatedRows[0], areas } });
  } catch (error) {
    console.error("No fue posible actualizar el usuario:", error);
    return Response.json({ error: "No fue posible actualizar el usuario." }, { status: 500 });
  }
}