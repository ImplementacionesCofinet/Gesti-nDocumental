import { AlertCircle, Check } from "lucide-react"

export function FeedbackToast({ message, type }: { message: string; type: "success" | "error" }) {
  return (
    <div role={type === "error" ? "alert" : "status"} className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-[#0d2833] px-4 py-3 text-sm font-medium text-white shadow-[0_14px_35px_rgb(13_40_51/25%)]">
      {type === "error" ? <AlertCircle className="size-4 text-[#ffaaaa]" /> : <Check className="size-4 text-[#6ed1c2]" />}
      {message}
    </div>
  )
}
