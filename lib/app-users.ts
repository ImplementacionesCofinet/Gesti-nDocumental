import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appUsers } from "@/db/schema";

export const appRoles = [
  "Administrador",
  "Radicador",
  "Aprobador",
  "Contabilidad",
  "Consulta global",
  "Aprobación de pago",
  "Preparación de pago",
  "Rechazos DIAN manuales",
  "Tesorería",
  "Legalizaciones",
] as const;

export type AppRoleName = (typeof appRoles)[number];
export type ManagedAppUser = typeof appUsers.$inferSelect;

export function fixedAdminEmail() {
  return (process.env.APP_ADMIN_EMAIL?.trim() || "automatizaciones.cofinet@cofinet.com.au").toLowerCase();
}

export function environmentRoleAssignments(): Record<string, string[]> {
  try {
    const value = JSON.parse(process.env.APP_ROLE_ASSIGNMENTS ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const assignments: Record<string, string[]> = {};
    for (const [email, assigned] of Object.entries(value as Record<string, unknown>)) {
      const roles = (Array.isArray(assigned) ? assigned : [assigned])
        .filter((role): role is string => typeof role === "string" && appRoles.includes(role as AppRoleName));
      if (email.includes("@") && roles.length > 0) assignments[email.trim().toLowerCase()] = [...new Set(roles)];
    }
    return assignments;
  } catch {
    return {};
  }
}

export function validUserRoles(value: unknown, allowAdministrator = false): AppRoleName[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((role): role is AppRoleName =>
    typeof role === "string" && appRoles.includes(role as AppRoleName) && (allowAdministrator || role !== "Administrador"),
  ))];
}

export async function findManagedUser(email: string): Promise<ManagedAppUser | undefined> {
  try {
    const [user] = await getDb().select().from(appUsers).where(eq(appUsers.email, email.toLowerCase())).limit(1);
    return user;
  } catch {
    return undefined;
  }
}

export async function rolesForEmail(email: string): Promise<string[]> {
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail === fixedAdminEmail()) return ["Administrador"];
  const user = await findManagedUser(normalizedEmail);
  if (user) return user.active ? validUserRoles(user.roles, true) : [];
  return environmentRoleAssignments()[normalizedEmail] ?? [];
}