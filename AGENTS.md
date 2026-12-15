<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
## Reglas del proyecto (obligatorias)
- PROHIBIDO ejecutar `db:migrate`, `db:push`, `drizzle-kit push` o `drizzle-kit migrate`. Producción se modifica solo con SQL manual que entrega el agente y aplica una persona.
- Para pruebas usar solo `EVENTS_TEST_DATABASE_URL` apuntando a PostgreSQL local en Docker. No leer ni usar `.env.local`.
- No ejecutar `npm run build` en el Codespace (se queda sin memoria).
- No borrar archivos ni carpetas sin preguntar.