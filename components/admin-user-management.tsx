"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, LoaderCircle, UserPlus, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const roles = ["Radicador", "Aprobador", "Contabilidad", "Consulta global", "Aprobación de pago", "Preparación de pago", "Rechazos DIAN manuales", "Tesorería", "Legalizaciones"];

type ManagedUser = {
  email: string;
  roles: string[];
  active: boolean;
  area: string;
  costCenter: string;
};

function toggleRole(current: string[], role: string) {
  return current.includes(role) ? current.filter((value) => value !== role) : [...current, role];
}

export function AdminUserManagement() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string[]>>({});
  const [areaDrafts, setAreaDrafts] = useState<Record<string, string>>({});
  const [newEmail, setNewEmail] = useState("");
  const [newRoles, setNewRoles] = useState<string[]>([]);
  const [newArea, setNewArea] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const [feedback, setFeedback] = useState("");

  async function loadUsers() {
    setLoading(true);
    try {
      const response = await fetch("/api/users", { cache: "no-store" });
      const payload = (await response.json()) as { users?: ManagedUser[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "No fue posible consultar los usuarios.");
      const loaded = payload.users ?? [];
      setUsers(loaded);
      setRoleDrafts(Object.fromEntries(loaded.map((user) => [user.email, user.roles])));
      setAreaDrafts(Object.fromEntries(loaded.map((user) => [user.email, user.area])));
      setFeedback("");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "No fue posible consultar los usuarios.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void loadUsers(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function addUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newEmail.trim() || newRoles.length === 0 || saving) return;
    setSaving("new");
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: newEmail, roles: newRoles, area: newArea }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No fue posible crear el usuario.");
      setNewEmail("");
      setNewRoles([]);
      setNewArea("");
      setFeedback("Usuario agregado.");
      await loadUsers();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "No fue posible crear el usuario.");
    } finally {
      setSaving("");
    }
  }

  async function updateUser(user: ManagedUser, changes: { roles?: string[]; active?: boolean; area?: string }) {
    if (saving || user.email === "automatizaciones.cofinet@cofinet.com.au") return;
    setSaving(user.email);
    try {
      const response = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: user.email,
          roles: roleDrafts[user.email] ?? user.roles,
          area: areaDrafts[user.email] ?? user.area,
          ...changes,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No fue posible actualizar el usuario.");
      setFeedback(changes.active === undefined ? "Usuario actualizado." : changes.active ? "Usuario activado." : "Usuario inactivado.");
      await loadUsers();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "No fue posible actualizar el usuario.");
    } finally {
      setSaving("");
    }
  }

  function roleOptions(selected: string[], onChange: (roles: string[]) => void, disabled = false) {
    return (
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {roles.map((role) => (
          <label key={role} className="flex items-center gap-2 text-sm text-[#36525a]">
            <input
              type="checkbox"
              checked={selected.includes(role)}
              disabled={disabled}
              onChange={() => onChange(toggleRole(selected, role))}
              className="size-4 accent-[#147c70]"
            />
            <span>{role}</span>
          </label>
        ))}
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-[#f4f7f7] px-4 py-6 text-[#10242e] sm:px-8 sm:py-9">
      <div className="mx-auto max-w-6xl">
        <Link href="/" className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-[#557079] hover:text-[#147c70]">
          <ArrowLeft className="size-4" /> Volver a Gestión de facturas
        </Link>
        <header className="mb-7 flex items-center gap-3 border-b border-[#dce7e7] pb-5">
          <div className="flex size-11 items-center justify-center rounded-xl bg-[#dff4ef] text-[#147c70]"><UsersRound className="size-5" /></div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#147c70]">Administración</p>
            <h1 className="text-2xl font-semibold text-[#10242e]">Usuarios y roles</h1>
          </div>
        </header>

        <section className="mb-7 border-b border-[#dce7e7] pb-7" aria-labelledby="add-user-heading">
          <h2 id="add-user-heading" className="mb-4 text-base font-semibold text-[#21414b]">Agregar usuario</h2>
          <p className="mb-4 text-sm leading-5 text-[#71858a]">Asigna el área a cada Aprobador. Los documentos enviados a un área aparecerán a todos sus aprobadores activos.</p>
          <form onSubmit={addUser} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(240px,1fr)_minmax(200px,0.7fr)_auto]">
              <Input type="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="nombre@cofinet.com.au" aria-label="Correo del usuario" className="h-10 rounded-lg border-[#cbdada] bg-white" />
              <Input value={newArea} onChange={(event) => setNewArea(event.target.value)} placeholder="Área (ej. Comercio exterior)" aria-label="Área del usuario" className="h-10 rounded-lg border-[#cbdada] bg-white" />
              <Button type="submit" disabled={saving === "new" || newRoles.length === 0} className="h-10 rounded-lg bg-[#147c70] text-white hover:bg-[#10685f] disabled:opacity-50">
                {saving === "new" ? <LoaderCircle className="size-4 animate-spin" /> : <UserPlus className="size-4" />} Agregar usuario
              </Button>
            </div>
            {roleOptions(newRoles, setNewRoles)}
          </form>
        </section>

        <section aria-labelledby="users-heading">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 id="users-heading" className="text-base font-semibold text-[#21414b]">Usuarios registrados</h2>
            <span className="text-xs text-[#71858a]">{users.filter((user) => user.active).length} activos</span>
          </div>
          {feedback && <p role="status" className="mb-4 rounded-lg border border-[#cce7e1] bg-[#f0faf7] px-3 py-2 text-sm text-[#1b625b]">{feedback}</p>}
          {loading ? <p className="py-8 text-sm text-[#71858a]">Cargando usuarios…</p> : users.length === 0 ? <p className="py-8 text-sm text-[#71858a]">No hay usuarios registrados.</p> : (
            <div className="divide-y divide-[#e3ebeb] border-y border-[#dce7e7]">
              {users.map((user) => {
                const protectedUser = user.email === "automatizaciones.cofinet@cofinet.com.au";
                const draft = roleDrafts[user.email] ?? user.roles;
                return (
                  <article key={user.email} className={(user.active ? "" : "opacity-65") + " grid gap-4 py-5 lg:grid-cols-[minmax(190px,0.8fr)_minmax(320px,1.3fr)_minmax(220px,0.8fr)_auto] lg:items-center"}>
                    <div className="min-w-0">
                      <p className="break-all text-sm font-semibold text-[#21414b]">{user.email}</p>
                      <p className="mt-1 text-xs text-[#71858a]">{protectedUser ? "Administrador principal protegido" : user.active ? "Activo" : "Inactivo"}</p>
                    </div>
                    <div>{protectedUser ? <span className="text-sm font-medium text-[#147c70]">Administrador</span> : roleOptions(draft, (next) => setRoleDrafts((current) => ({ ...current, [user.email]: next })))}</div>
                    <div>
                      <label htmlFor={`area-${user.email}`} className="mb-1.5 block text-xs font-semibold text-[#557079]">Área del usuario</label>
                      <Input
                        id={`area-${user.email}`}
                        value={areaDrafts[user.email] ?? user.area}
                        onChange={(event) => setAreaDrafts((current) => ({ ...current, [user.email]: event.target.value }))}
                        disabled={protectedUser}
                        placeholder="Ej. Comercio exterior"
                        className="h-9 rounded-lg border-[#cbdada] bg-white text-sm"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2 lg:justify-end">
                      {!protectedUser && (
                        <>
                          <Button type="button" variant="outline" disabled={Boolean(saving)} onClick={() => void updateUser(user, { roles: draft, area: areaDrafts[user.email] ?? user.area })} className="h-9 rounded-lg border-[#cbdada] text-xs text-[#36525a]">
                            {saving === user.email ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />} Guardar cambios
                          </Button>
                          <Button type="button" variant="outline" disabled={Boolean(saving)} onClick={() => void updateUser(user, { active: !user.active })} className="h-9 rounded-lg border-[#cbdada] text-xs text-[#36525a]">
                            {user.active ? "Inactivar" : "Activar"}
                          </Button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}