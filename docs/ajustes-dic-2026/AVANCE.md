# Avance de ajustes — diciembre de 2026

Fuente: [prompt completo](./PROMPT.md). Alcance trabajado: fase 1; las fases posteriores no se han iniciado como parte de este trabajo. «Hecho» indica implementación local, no despliegue ni validación manual en producción.

## Fase 1 — Textos e informes

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 1.1 Informes XLSX reales | Hecho | `app/page.tsx`, `lib/export-xlsx.ts`, `package.json`, `pnpm-lock.yaml`, `tests/export-xlsx.test.mjs`. Sin migración. |
| 1.2 Encabezado «No. de documento» | Hecho | `app/page.tsx`. Sin cambio del campo en la base ni migración. |
| 1.3 Tooltip «Guardar comentario» | Hecho | `app/page.tsx`. Sin migración. |
| 1.4 «Área no corresponde» e históricos | Hecho localmente; migración pendiente de aplicar | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `README.md`, `tests/return-category-migration.sql`. Migración `drizzle/postgres/0010_rename_return_category.sql`, registro `drizzle/postgres/meta/_journal.json` y reversión `drizzle/rollback/0010_rename_return_category.sql`. |

Se probaron la generación y lectura de XLSX, lint, tipos y build; la migración y reversión se probaron en un PostgreSQL temporal aislado, sin usar la base configurada en `.env.local`. Falta la comprobación manual de la interfaz y de los históricos tras un eventual despliegue y aplicación autorizada.

## Fase 2 — Radicador

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 2.1 Envío directo a Legalizaciones | Pendiente | Por determinar; sin migración creada. |
| 2.2 Nombre masivo `NIT_FOLIO` | Pendiente | Por determinar; sin migración creada. |
| 2.3 Quitar adjunto de certificado de rechazo del flujo solicitado | Pendiente | Por determinar; sin migración creada. |

## Fase 3 — Multiárea y seguimiento

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 3.1 Multiárea | Pendiente | Por determinar; requiere diseñar migración reversible y pruebas. |
| 3.2 Contabilidad ve pendientes por aprobar | A medias, fuera de la fase 1 | Existe una edición previa sin commit en `app/page.tsx` que añade la pestaña; no se han implementado ni verificado los permisos, consulta y solo lectura necesarios. Sin migración creada. |
| 3.3 Aprobadas con ubicación actual | Pendiente | Por determinar; sin migración creada. |

## Fase 4 — Pagos y tesorería

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 4.1 Vista de pendientes de aprobación de pago | Pendiente | Por determinar; sin migración creada. |
| 4.2 Documento de causación para preparador | Pendiente | Por determinar; sin migración creada. |
| 4.3 Reemplazo de documentos con historial | Pendiente | Por determinar; sin migración creada. |
| 4.4 Devolución al aprobador de pago | Pendiente | Por determinar; sin migración creada. El usuario confirmó que devuelve Tesorería. |
| 4.5 Comprobante por lote | Pendiente | Hay modelos previos en `db/schema.ts` y migraciones `0006`–`0009`; aún no se ha verificado su suficiencia ni implementado este requisito. Sin migración nueva creada. |
| 4.6 Informe de tesorería XLSX | Pendiente | Por determinar; sin migración creada. |

## Fase 5 — Administrador

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 5.1 Mover facturas entre bandejas o áreas | Pendiente | Por determinar; sin migración creada. |

## Fase 6 — Manuales

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| Manuales por rol, comenzando por Aprobador | Pendiente | Por crear en `docs/manuales/`; sin migración creada. |
| 6.1 Descarga de manual PDF por rol activo | Pendiente | Por determinar; sin migración creada. |

## Supuestos y decisiones

- Se convirtieron **ambos** informes existentes, según confirmación del usuario.
- El botón de comentario conserva su icono y muestra «Guardar comentario» con tooltip; no cambia el guardado.
- La migración cambia las categorías estructuradas `returnReasonCategory` y `returnEvents[].category`, no textos libres de comentarios o auditoría. La reversión conserva cambios ajenos y se detiene ante conflictos en eventos migrados.
- El usuario aprobó ampliar la administración con permisos por acción conservando los permisos actuales; aún está pendiente diseñar e implementar esa ampliación para las siguientes fases.
- **Confirmado:** en 4.4 quien devuelve al aprobador de pago es Tesorería.
- **Pendiente de revisión y eventual confirmación:** comprobar si el modelo de lotes existente cubre 4.5 y proponer ajustes si no es suficiente; no se ha supuesto que necesite reemplazarse.
- **Pendiente de propuesta y confirmación:** mecanismo de generación de PDF de manuales desde Markdown para 6.1.
- Antes de cada nueva fase, notificar al usuario y esperar su autorización. La integración en `main` no confirma por sí sola el despliegue.

## Aplicación de la migración

No ejecutar sin autorización, respaldo y verificación previa de la base y del historial de migraciones. `pnpm db:migrate` aplica **todas** las migraciones pendientes, no solo la 0010; el historial puede diferir en bases creadas manualmente. Consultar las instrucciones de aplicación y reversión de la sección «Base de datos» de `README.md`.
