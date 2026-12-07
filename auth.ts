import NextAuth from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import { environmentRoleAssignments, environmentUserProfiles, rolesForEmail } from "@/lib/app-users";

export function roleAssignments(): Record<string, string[]> {
  return environmentRoleAssignments();
}

export function userProfiles(): Record<string, { area: string; costCenter: string }> {
  return environmentUserProfiles();
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [MicrosoftEntraID],
  pages: { signIn: "/signin" },
  callbacks: {
    async signIn({ user }) {
      return Boolean(user.email && (await rolesForEmail(user.email)).length);
    },
    async jwt({ token, user, trigger, session: update }) {
      const email = user?.email ?? token.email;
      const roles = typeof email === "string" ? await rolesForEmail(email) : [];
      token.appRoles = roles;
      const requestedRole = (update as { appRole?: unknown } | undefined)?.appRole;
      if (trigger === "update" && typeof requestedRole === "string" && roles.includes(requestedRole)) {
        token.appRole = requestedRole;
      }
      const activeRole = typeof token.appRole === "string" ? token.appRole : "";
      if (!roles.includes(activeRole)) token.appRole = roles[0];
      return token;
    },
    session({ session, token }) {
      if (session.user && typeof token.appRole === "string") session.user.appRole = token.appRole;
      if (session.user) session.user.appRoles = Array.isArray(token.appRoles) ? token.appRoles : [];
      return session;
    },
    authorized({ auth, request }) {
      if (request.nextUrl.pathname === "/signin") return true;
      return Boolean(auth?.user?.email && auth.user.appRole);
    },
  },
});