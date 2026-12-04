"use client"

import { useState } from "react"
import { Save, Upload } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export type EditableInvoice = {
  id: string
  number: string
  prefix: string
  folio: string
  supplier: string
  nit: string
  amount: number
  dueDate: string
  dueSource: string
  recipientName: string
  recipientNit: string
  documentType?: string
  description: string
  paymentTerm?: string
  cufe?: string
  displayName?: string
  received: string
}

export type InvoiceDraft = {
  number: string
  prefix: string
  folio: string
  supplier: string
  supplierNit: string
  amount: string
  dueDate: string
  dueSource: string
  recipientName: string
  recipientNit: string
  documentType: string
  description: string
  paymentTerm: string
  cufe: string
  issueDate: string
}

type Props = {
  mode: "create" | "edit"
  invoice?: EditableInvoice
  initialValues?: Partial<InvoiceDraft>
  onClose: () => void
  onSave: (draft: InvoiceDraft, file?: File) => Promise<void>
}

function initialDraft(invoice?: EditableInvoice, initialValues?: Partial<InvoiceDraft>): InvoiceDraft {
  const filenameDate = invoice?.displayName?.match(/^(\d{4}-\d{2}-\d{2})_/)?.[1]
  const bogotaToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
  return {
    number: invoice?.number ?? "",
    prefix: invoice?.prefix ?? "",
    folio: invoice?.folio ?? "",
    supplier: invoice?.supplier ?? "",
    supplierNit: invoice?.nit ?? "",
    amount: String(invoice?.amount ?? 0),
    dueDate: invoice?.dueDate ?? "",
    dueSource: invoice?.dueSource ?? "",
    recipientName: invoice?.recipientName ?? "INVERSORA ARCILAZA S.A.S.",
    recipientNit: invoice?.recipientNit ?? "901373083",
    documentType: invoice?.documentType ?? "Factura electrónica",
    description: invoice?.description ?? "",
    paymentTerm: invoice?.paymentTerm ?? "",
    cufe: invoice?.cufe ?? "",
    issueDate: filenameDate ?? invoice?.received ?? bogotaToday,
    ...initialValues,
  }
}

function folioFromNumber(number: string, prefix: string) {
  const trimmedNumber = number.trim()
  const trimmedPrefix = prefix.trim()
  if (!trimmedPrefix || !trimmedNumber.toLowerCase().startsWith(trimmedPrefix.toLowerCase())) {
    return trimmedNumber
  }
  return trimmedNumber.slice(trimmedPrefix.length).replace(/^[-\s]/, "") || trimmedNumber
}

const fieldClass = "h-10 rounded-xl border-[#d7e4e4] bg-[#fbfdfd] text-sm shadow-none focus-visible:ring-[#6ed1c2]/40"

export function InvoiceEditorDialog({ mode, invoice, initialValues, onClose, onSave }: Props) {
  const [draft, setDraft] = useState(() => initialDraft(invoice, initialValues))
  const [file, setFile] = useState<File>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  function update<K extends keyof InvoiceDraft>(field: K, value: InvoiceDraft[K]) {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode === "create" && !file) {
      setError("Adjunta el PDF de la factura para guardarla.")
      return
    }
    setSaving(true)
    setError("")
    try {
      const folio = folioFromNumber(draft.number, draft.prefix)
      const number = draft.prefix && !draft.number.trim().toLowerCase().startsWith(draft.prefix.trim().toLowerCase())
        ? `${draft.prefix.trim()}-${folio}`
        : draft.number.trim()
      await onSave({ ...draft, number, folio }, file)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "No fue posible guardar la factura.")
    } finally {
      setSaving(false)
    }
  }

  const label = (text: string, required = false) => (
    <span className="mb-1.5 block text-xs font-semibold text-[#557079]">
      {text}{required && <span className="text-[#b54d4d]"> *</span>}
    </span>
  )

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto rounded-2xl border-[#dce7e7] bg-white p-5 sm:p-7">
        <DialogHeader>
          <DialogTitle className="text-xl text-[#21414b]">
            {mode === "create" ? "Registrar factura manualmente" : "Editar información de la factura"}
          </DialogTitle>
          <DialogDescription className="text-sm leading-5 text-[#84959a]">
            {mode === "create"
              ? "Ingresa los datos del documento y adjunta su PDF. Quedará en la bandeja del Radicador."
              : "Los cambios al número, proveedor o fecha también actualizan el nombre del archivo y su carpeta en SharePoint."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label>{label("Número de factura", true)}<Input required maxLength={200} value={draft.number} onChange={(event) => {
              const number = event.target.value
              setDraft((current) => ({ ...current, number, folio: folioFromNumber(number, current.prefix) }))
            }} className={fieldClass} /></label>
            <label>{label("Tipo de documento", true)}<select required value={draft.documentType} onChange={(event) => update("documentType", event.target.value)} className={"w-full " + fieldClass}><option>Factura electrónica</option><option>Nota crédito</option><option>Nota débito</option><option>Documento equivalente</option></select></label>
            <label>{label("Prefijo")}<Input maxLength={80} value={draft.prefix} onChange={(event) => {
              const prefix = event.target.value
              setDraft((current) => {
                const folio = folioFromNumber(current.number, prefix)
                return {
                  ...current,
                  prefix,
                  folio,
                  number: prefix && folio ? `${prefix}-${folio}` : folio,
                }
              })
            }} className={fieldClass} /></label>
            <label>{label("Fecha de emisión", true)}<Input required type="date" value={draft.issueDate} onChange={(event) => update("issueDate", event.target.value)} className={fieldClass} /></label>
            <label>{label("Valor total (COP)", true)}<Input required type="number" min="0" step="1" value={draft.amount} onChange={(event) => update("amount", event.target.value)} className={fieldClass} /></label>
            <label>{label("Proveedor", true)}<Input required maxLength={300} value={draft.supplier} onChange={(event) => update("supplier", event.target.value)} className={fieldClass} /></label>
            <label>{label("NIT del proveedor", true)}<Input required maxLength={40} value={draft.supplierNit} onChange={(event) => update("supplierNit", event.target.value)} className={fieldClass} /></label>
            <label>{label("Fecha de vencimiento")}<Input type="date" value={draft.dueDate} onChange={(event) => update("dueDate", event.target.value)} className={fieldClass} /></label>
            <label>{label("Plazo de pago")}<Input maxLength={200} value={draft.paymentTerm} onChange={(event) => update("paymentTerm", event.target.value)} className={fieldClass} placeholder="Ej. 30 días" /></label>
            <label>{label("Nombre del destinatario", true)}<Input required maxLength={300} value={draft.recipientName} onChange={(event) => update("recipientName", event.target.value)} className={fieldClass} /></label>
            <label>{label("NIT del destinatario", true)}<Input required maxLength={40} value={draft.recipientNit} onChange={(event) => update("recipientNit", event.target.value)} className={fieldClass} /></label>
            <label className="sm:col-span-2">{label("CUFE/CUDE")}<Input maxLength={500} value={draft.cufe} onChange={(event) => update("cufe", event.target.value)} className={fieldClass} /></label>
            <label className="sm:col-span-2">{label("Descripción", true)}<Textarea required maxLength={5000} value={draft.description} onChange={(event) => update("description", event.target.value)} className="min-h-20 rounded-xl border-[#d7e4e4] bg-[#fbfdfd] text-sm shadow-none focus-visible:ring-[#6ed1c2]/40" /></label>
          </div>

          {mode === "create" && (
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[#c6d9d8] bg-[#f7fcfa] px-4 py-3 text-sm text-[#36525a]">
              <Upload className="size-4 shrink-0 text-[#147c70]" />
              <span className="min-w-0 flex-1 truncate">{file?.name ?? "Adjuntar PDF de la factura (máximo 4 MB)"}</span>
              <span className="text-xs font-semibold text-[#147c70]">Examinar</span>
              <input type="file" accept=".pdf,application/pdf" className="sr-only" onChange={(event) => setFile(event.target.files?.[0])} />
            </label>
          )}

          {error && <p role="alert" className="rounded-lg bg-[#fff1f1] px-3 py-2 text-sm text-[#b54d4d]">{error}</p>}
          <DialogFooter className="pt-1">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose} className="rounded-xl border-[#d7e4e4] text-[#557079]">Cancelar</Button>
            <Button type="submit" disabled={saving} className="rounded-xl bg-[#147c70] text-white hover:bg-[#10685f]">
              <Save className="size-4" />{saving ? "Guardando…" : mode === "create" ? "Registrar factura" : "Guardar cambios"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
