import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { fixedAdminEmail } from "@/lib/app-users";
import { AdminUserManagement } from "@/components/admin-user-management";

export default async function AdminUsersPage() {
  const session = await auth();
  if (session?.user?.email?.toLowerCase() !== fixedAdminEmail()) redirect("/");
  return <AdminUserManagement />;
}