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
  areas: string[];
  costCenter: string;
};

function toggleRole(current: string[], role: string) {
  return current.includes(role) ? current.filter((value) => value !== role) : [...current, role];
}

function AreaSelector({ selected, options, onChange, disabled = false }: {
  selected: string[]; options: string[]; onChange: (areas: string[]) => void; disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  function addArea() {
    const area = draft.trim();
    if (area && !selected.some((item) => item.toLowerCase() === area.toLowerCase())) {
      onChange([...selected, area]);
    }
    setDraft("");
  }
  const available = [...new Set([...options, ...selected])].sort((a, b) => a.localeCompare(b));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3">
        {available.map((area) => (
          <label key={area} className="flex items-center gap-1 text-sm text-[#36525a]">
            <input type="checkbox" checked={selected.includes(area)} disabled={disabled}
              onChange={() => onChange(selected.includes(area) ? selected.filter((item) => item !== area) : [...selected, area])} />
            {area}
          </label>
        ))}
      </div>
      {!disabled && <div className="flex gap-2">
        <Input value={draft} maxLength={120} onChange={(event) => setDraft(event.target.value)} placeholder="Nueva área" aria-label="Nueva área" className="h-9" />
        <Button type="button" variant="outline" onClick={addArea} disabled={!draft.trim()}>Agregar área</Button>
      </div>}
    </div>
  );
}

export function AdminUserManagement() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string[]>>({});
  const [areaDrafts, setAreaDrafts] = useState<Record<string, string[]>>({});
  const [newEmail, setNewEmail] = useState("");
  const [newRoles, setNewRoles] = useState<string[]>([]);
  const [newAreas, setNewAreas] = useState<string[]>([]);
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
      setAreaDrafts(Object.fromEntries(loaded.map((user) => [user.email, user.areas])));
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
        body: JSON.stringify({ email: newEmail, roles: newRoles, areas: newAreas }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "No fue posible crear el usuario.");
      setNewEmail("");
      setNewRoles([]);
      setNewAreas([]);
      setFeedback("Usuario agregado.");
      await loadUsers();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "No fue posible crear el usuario.");
    } finally {
      setSaving("");
    }
  }

  async function updateUser(user: ManagedUser, changes: { roles?: string[]; active?: boolean; areas?: string[] }) {
    if (saving || user.email === "automatizaciones.cofinet@cofinet.com.au") return;
    setSaving(user.email);
    try {
      const response = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: user.email,
          roles: roleDrafts[user.email] ?? user.roles,
          areas: areaDrafts[user.email] ?? user.areas,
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

  const areaOptions = [...new Set(users.flatMap((user) => user.areas))];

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
          <p className="mb-4 text-sm leading-5 text-[#71858a]">Asigna las áreas a cada Aprobador. Los documentos enviados al grupo de un área aparecerán a todos sus aprobadores activos.</p>
          <form onSubmit={addUser} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(240px,1fr)_minmax(200px,0.7fr)_auto]">
              <Input type="email" required value={newEmail} onChange={(event) => setNewEmail(event.target.value)} placeholder="nombre@cofinet.com.au" aria-label="Correo del usuario" className="h-10 rounded-lg border-[#cbdada] bg-white" />
              <AreaSelector selected={newAreas} options={areaOptions} onChange={setNewAreas} />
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
                      <p className="mb-1.5 block text-xs font-semibold text-[#557079]">Áreas del usuario</p>
                      <AreaSelector selected={areaDrafts[user.email] ?? user.areas} options={areaOptions} disabled={protectedUser}
                        onChange={(areas) => setAreaDrafts((current) => ({ ...current, [user.email]: areas }))} />
                    </div>
                    <div className="flex flex-wrap gap-2 lg:justify-end">
                      {!protectedUser && (
                        <>
                          <Button type="button" variant="outline" disabled={Boolean(saving)} onClick={() => void updateUser(user, { roles: draft, areas: areaDrafts[user.email] ?? user.areas })} className="h-9 rounded-lg border-[#cbdada] text-xs text-[#36525a]">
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