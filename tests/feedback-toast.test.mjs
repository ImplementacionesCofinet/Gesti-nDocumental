import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { FeedbackToast } from "../components/feedback-toast.tsx"

test("los errores muestran una alerta, no el icono de éxito", () => {
  const error = renderToStaticMarkup(createElement(FeedbackToast, { type: "error", message: "No fue posible guardar el soporte." }))
  const success = renderToStaticMarkup(createElement(FeedbackToast, { type: "success", message: "Soporte guardado." }))
  assert.match(error, /role="alert"/)
  assert.match(error, /lucide-circle-alert/)
  assert.doesNotMatch(error, /lucide-check/)
  assert.match(success, /role="status"/)
  assert.match(success, /lucide-check/)
})
