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

export function environmentUserProfiles(): Record<string, { area: string; costCenter: string }> {
  try {
    const value = JSON.parse(process.env.APP_USER_PROFILES ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const profiles: Record<string, { area: string; costCenter: string }> = {};
    for (const [email, profile] of Object.entries(value as Record<string, unknown>)) {
      if (!email.includes("@") || !profile || typeof profile !== "object" || Array.isArray(profile)) continue;
      const fields = profile as Record<string, unknown>;
      profiles[email.trim().toLowerCase()] = {
        area: typeof fields.area === "string" ? fields.area.trim().slice(0, 120) : "",
        costCenter: typeof fields.costCenter === "string" ? fields.costCenter.trim().slice(0, 120) : "",
      };
    }
    return profiles;
  } catch {
    return {};
  }
}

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

export async function areaForEmail(email: string): Promise<string> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await findManagedUser(normalizedEmail);
  if (user) return user.active ? user.area.trim() : "";
  return environmentUserProfiles()[normalizedEmail]?.area ?? "";
}

export async function approverEmailsForArea(area: string): Promise<string[]> {
  const normalizedArea = area.trim().toLowerCase();
  if (!normalizedArea) return [];

  const profiles = environmentUserProfiles();
  const users = new Map(Object.entries(environmentRoleAssignments()).map(([email, roles]) => [email, {
    email,
    roles,
    active: true,
    area: profiles[email]?.area ?? "",
  }]));
  try {
    const storedUsers = await getDb().select({
      email: appUsers.email,
      roles: appUsers.roles,
      active: appUsers.active,
      area: appUsers.area,
    }).from(appUsers);
    for (const user of storedUsers) users.set(user.email.toLowerCase(), user);
  } catch (error) {
    if ((error as { code?: string })?.code !== "42P01") throw error;
  }

  return [...users.values()]
    .filter((user) =>
      user.active &&
      user.roles.includes("Aprobador") &&
      user.area.trim().toLowerCase() === normalizedArea,
    )
    .map((user) => user.email)
    .sort((left, right) => left.localeCompare(right));
}

export function isAssignedToApproverGroup(
  workflowState: Record<string, unknown>,
  approverArea: string,
) {
  const assignedArea = typeof workflowState.approverArea === "string"
    ? workflowState.approverArea.trim().toLowerCase()
    : "";
  return workflowState.approverAssignmentMode !== "individual" &&
    Boolean(assignedArea && approverArea.trim().toLowerCase() === assignedArea);
}