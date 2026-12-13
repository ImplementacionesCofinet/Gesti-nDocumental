# Avance de ajustes — diciembre de 2026

Fuente: [prompt completo](./PROMPT.md). Alcance de esta entrega: Fase 0, Parte A (A1 y A2). Se detiene aquí para revisión; la Parte B y las demás fases no se inician. «Hecho localmente» no implica despliegue ni validación manual en producción.

## Fase 0 — Parte A: código

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| A1. Corte de visibilidad desde 1-dic-2026 | Hecho localmente; sin despliegue | `lib/invoice-visibility.ts`; bandejas y exportaciones en `app/api/invoices/route.ts`; seguimiento 3.2 en `app/api/accounting/pending-approvals/route.ts`; seguimiento 3.3 en `app/api/approver/approved-invoices/route.ts`; vistas de detalle, archivos, descarga, eventos, notificaciones y lotes; conciliación DIAN; sincronización del buzón. |
| A2. PDF obligatorio de causación | Hecho localmente; sin despliegue | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `app/api/invoices/[invoiceId]/files/route.ts`, `app/api/inbox/files/[fileId]/route.ts`, `lib/api-auth.ts`, `lib/app-users.ts`, `app/api/users/route.ts`. Sin migración nueva ni SQL para Neon. |

### A1 — Qué hacía el corte y qué cambió

Antes, `INVOICE_MAILBOX_START_DATE` (por defecto `2026-12-01`) solo limitaba qué mensajes del buzón se procesaban durante la sincronización. No era un filtro global de lectura: las facturas históricas que ya estaban en la base podían aparecer en bandejas, seguimientos, detalles, archivos y eventos, ni se limitaban consistentemente los resultados de DIAN y las notificaciones.

Ahora `lib/invoice-visibility.ts` centraliza la fecha inclusiva y el predicado de consulta. Se usa en la API de facturas (que alimenta las bandejas y sus exportaciones), las vistas 3.2 y 3.3, el acceso a detalles/archivos/eventos, las notificaciones, la creación de lotes y los resultados de conciliación DIAN. La conciliación conserva la búsqueda interna global para detectar coincidencias antiguas, pero no las devuelve ni las modifica. El buzón y la radicación manual también mantienen sus comprobaciones globales de duplicados. Los reportes de Fase 7 deberán reutilizar el helper compartido.

Las facturas recibidas antes del 1-dic-2026 permanecen en la base sin modificación, pero se excluyen de la interfaz, conteos y resultados visibles. Las pruebas PostgreSQL comprueban que una factura pre-corte no se expone ni altera esos datos y que los controles internos siguen detectando duplicados históricos.

### A2 — Documento de causación

Contabilidad carga PDF de máximo 4 MB en «Revisión contable». El servidor verifica extensión y firma del archivo; sustituir el PDF crea un adjunto nuevo, conserva el anterior en el historial y registra `documento_cargado` o `documento_reemplazado`. Enviar a Preparación de pago se rechaza con mensaje explícito si falta el número o el PDF vigente; también se comprueba al preparar un lote. Preparación de pago, Tesorería y Dirección contable pueden consultarlo y descargarlo en solo lectura. La bandeja de Contabilidad muestra el indicador/filtro «Falta PDF de causación».

Se reutilizan `invoice_files.file_kind = 'causation_document'` y `workflow_state.causationDocumentFileId`; no se requiere cambio de esquema ni SQL para el SQL Editor de Neon. Se agregó «Dirección contable» como rol de consulta global, con operaciones de escritura bloqueadas.

Tras el error reportado en producción al guardar la causación, se encontró que el frontend enviaba también `causationDocumentHistory: []`, un campo de presentación que no pertenece a los campos editables de Contabilidad. Se quitó del PATCH; ahora solo envía el número de causación y el movimiento, y la respuesta actualizada repone los datos del PDF desde el servidor. No se amplió la lista de campos permitidos. La integración con PostgreSQL verifica el rechazo del campo de historial, el flujo correcto guardar número → subir PDF → enviar a Preparación, el reemplazo del PDF, el envío a Legalizaciones y la devolución al Aprobador.

### Verificación y límites

- `pnpm lint`: pasó.
- `pnpm exec tsc --noEmit`: pasó.
- Pruebas contra PostgreSQL 16 local aislado: 19/19 pasaron, incluidas las pruebas del corte, duplicados históricos, causación, reemplazo, bitácora, permisos de solo lectura y las acciones contables revisadas.
- Las pruebas de unidad enfocadas del corte y de eventos también pasaron (4/4).
- No se accedió a producción, no se ejecutó SQL en Neon, no se iniciaron scripts de la Parte B y no se creó commit.

**Punto de pausa:** revisar la Parte A antes de iniciar la Parte B. No continuar a otras fases en esta entrega.

## Fase 1 — Textos e informes

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 1.1 Informes XLSX reales | Hecho | `app/page.tsx`, `lib/export-xlsx.ts`, `package.json`, `pnpm-lock.yaml`, `tests/export-xlsx.test.mjs`. Sin migración. |
| 1.2 Encabezado «No. de documento» | Hecho | `app/page.tsx`. Sin cambio del campo en la base ni migración. |
| 1.3 Tooltip «Guardar comentario» | Hecho | `app/page.tsx`. Sin migración. |
| 1.4 «Área no corresponde» e históricos | Publicado y 0010 aplicada manualmente, según JP | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `README.md`, `tests/return-category-migration.sql`. Migración `drizzle/postgres/0010_rename_return_category.sql`, registro `drizzle/postgres/meta/_journal.json` y reversión `drizzle/rollback/0010_rename_return_category.sql`. |

Se probaron la generación y lectura de XLSX, lint, tipos y build; la migración y reversión se probaron en un PostgreSQL temporal aislado, sin usar la base configurada en `.env.local`. La publicación y aplicación posterior fueron informadas por JP.

## Fase 1B — Bitácora de eventos

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| Bitácora append-only y registro transaccional | Publicado y 0011 aplicada manualmente, según JP; historial Drizzle inexistente | `db/schema.ts`, `lib/invoice-event-types.ts`, `lib/invoice-events.ts`, `app/api/invoices/route.ts`, `app/api/invoices/[invoiceId]/route.ts`, `app/api/invoices/[invoiceId]/files/route.ts`, `app/api/invoices/[invoiceId]/events/route.ts`, `app/api/inbox/sync/route.ts`, `app/api/dian/conciliate/route.ts`, `app/api/payment-batches/route.ts`. Migración `drizzle/postgres/0011_factura_eventos.sql`, snapshot `drizzle/postgres/meta/0011_snapshot.json`, journal `drizzle/postgres/meta/_journal.json`, reversión `drizzle/rollback/0011_factura_eventos.sql`. |
| Backfill de eventos de radicación | Pendiente; se ejecutará después de la limpieza de la Fase 0 | `scripts/backfill-eventos.ts`, comando `pnpm events:backfill`. No se ha ejecutado. |
| Documentación y comando del backfill | Hecho | `README.md`, `package.json`. |

La bitácora usa tipos de evento definidos como constantes TypeScript. Las escrituras de eventos ocurren con la mutación correspondiente mediante CTE; los registros heredados en `history` y `workflow_state` se mantienen porque la interfaz aún depende de ellos. El trigger bloquea `UPDATE` y `DELETE`, salvo mantenimiento autorizado con `SET LOCAL app.mantenimiento_eventos = 'on'`; la aplicación nunca activa esa variable.

La migración 0011 y su reversión se probaron en la branch Neon `prueba-fase-1b`, tras verificar que su host era distinto al de producción. Posteriormente, una consulta de solo lectura a `DATABASE_URL` encontró en producción la tabla de eventos, los tres índices y el trigger habilitado, así como la tabla de respaldo de 0010, pero no encontró `__drizzle_migrations`. La existencia de esos objetos no demuestra por sí sola el estado completo de las migraciones. El agente no ejecutó el backfill.

El backfill es idempotente y `--dry-run` por defecto. Usa `created_at` como `fecha_hora`, interpreta timestamps sin zona como `America/Bogota` y conserva `received_at` en metadata. La ejecución real queda a cargo del usuario durante el fin de semana, después de la limpieza y aplicación de migraciones.

### Estado de producción y migraciones

Según JP, 0010 y 0011 se aplicaron manualmente en Neon y las fases 1, 1B y 2 ya están publicadas. Producción no tiene `drizzle.__drizzle_migrations`; no se ha reconstruido ni debe suponerse un historial. Los cambios se aplican manualmente desde SQL Editor; nunca ejecutar `pnpm db:migrate` ni `drizzle-kit push` contra producción. El backfill de eventos no se ha ejecutado por este agente y sigue sujeto al procedimiento acordado de limpieza.

## Fase 2 — Radicador

En las pruebas posteriores de producción se detectó que el guard del batch de archivos evaluaba un `CAST` inválido incluso cuando existía el evento. Se sustituyó por una sentencia atómica que actualiza factura, inserta archivo y registra evento; se corrigieron también la verificación de lotes y la radicación manual. El archivo se sube primero a SharePoint: se intenta eliminar si se confirma el rollback o un conflicto, pero un resultado incierto o un fallo de limpieza se registra para revisión manual. La radicación manual conserva el PDF ante un fallo porque su ruta podría estar compartida.

Las rutas de carga, radicación manual, actualización, lote de pago, buzón y conciliación se probaron contra PostgreSQL aislado; Graph y la autenticación se simularon. En una base vacía se observó que `0008` crea una clave foránea antes de su índice único y falla; las pruebas excluyen `0008` porque `0009` elimina ambos objetos. No se modificaron migraciones de producción.

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 2.1 Envío directo y devolución desde Legalizaciones | Hecho localmente; pendiente validación manual | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `lib/legalization-routing.ts`, pruebas de rutas y transiciones. Sin migración nueva. |
| 2.2 Nombre masivo `NIT_FOLIO`, normalización y omisión de respuestas | Hecho localmente; pendiente validación manual | `lib/dian-identifiers.ts`, `lib/dian-xlsx.ts`, `lib/received-document-xml.ts`, API de conciliación, buzón y facturas, `app/page.tsx`, pruebas enfocadas. Sin migración nueva. |
| 2.3 Quitar adjunto de certificado de rechazo del flujo solicitado | Hecho localmente; pendiente validación manual | `app/page.tsx`, API de facturas y archivos. Los certificados históricos se conservan. Sin migración nueva. |

El envío directo utiliza `currentRole = "Legalizaciones"` y `stage = "En revisión"`, iguales al envío desde Contabilidad. La devolución registra categoría, motivo y destino; si no se puede determinar el origen con certeza se solicita elegir entre Radicador y Contabilidad. Los cambios de factura y sus eventos usan el mecanismo transaccional de la fase 1B.

Los identificadores se normalizan sin truncar: se quitan puntos y espacios, y solo se retira el dígito de verificación separado por guion. Los PDF se concilian sin asociar coincidencias ambiguas; cuando corresponde se sugiere el nombre con prefijo. `Application response` se omite y reporta en el reporte y carga masiva, y las respuestas XML independientes también se omiten en el buzón. Una factura `AttachedDocument` que incluya respuesta DIAN se conserva. No se modificó el tratamiento de notas crédito, débito ni documentos equivalentes.

Se ejecutaron pruebas enfocadas, lint, comprobación de tipos y build. Tras un error reportado en producción al asignar al grupo, se corrigió el número de valores del `INSERT` de eventos; una prueba en PostgreSQL aislado verificó el guardado conjunto y la reversión de la actualización si falla el evento. JP informó que la fase 2 está publicada; falta comprobar manualmente la interfaz. El agente no modificó datos históricos, no aplicó migraciones en producción, no ejecutó el backfill y no desplegó.

La revisión de identificadores se efectuó en `DATABASE_URL_PRUEBA`, solo lectura: 487 registros tienen proveedor de nueve dígitos y 1.090 receptor de nueve dígitos; la longitud por sí sola no demuestra truncamiento. No hubo coincidencias por el criterio de igual nombre y otro identificador más largo con los mismos primeros nueve dígitos. Se preparó un CSV de candidatos para contrastar con las fuentes originales; la base de prueba no acredita el estado de producción.

## Fase 3 — Multiárea y seguimiento

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 3.1 Multiárea | Hecho localmente; SQL y despliegue pendientes | `app_user_areas`, administración de usuarios, bandeja y filtro, rutas de facturas/archivos/eventos y notificaciones. Aplicación `drizzle/postgres/0012_multiarea_dian.sql`, reversión `drizzle/rollback/0012_multiarea_dian.sql` y verificaciones `drizzle/verify/0012_multiarea_dian_before.sql` y `drizzle/verify/0012_multiarea_dian_after.sql`. |
| 3.2 Contabilidad ve pendientes por aprobar | Hecho localmente; pendiente validación manual | Vista de solo lectura y filtro por área en `app/page.tsx`; endpoint con autorización de Contabilidad en `app/api/accounting/pending-approvals/route.ts`; respaldo de fecha estimada en `lib/follow-up-views.ts`. Sin migración ni SQL de Neon. |
| 3.3 Aprobadas con ubicación actual | Hecho localmente; pendiente validación manual | Vista de solo lectura para Aprobador en `app/page.tsx`; consulta por actor de bitácora y ubicación actual en `app/api/approver/approved-invoices/route.ts`; etiquetas compartidas en `lib/follow-up-views.ts`. Incluye todas las áreas donde aprobó, aunque hoy ya no esté asignado a ellas. Sin migración ni SQL de Neon. |

Pasaron 33 pruebas, incluidas rutas y SQL en PostgreSQL local real aislado: migración, reversión, permisos, notificaciones, una y varias áreas, filtro, eventos DIAN existentes y concurrencia. También pasaron lint, tipos y build. La autenticación y Graph se simulan; falta la validación manual de la interfaz.

Al probar el evento de consecutivo se corrigieron expresiones regulares del asunto que impedían reconocer una cuenta de cobro normal del buzón; la prueba cubre el consecutivo y su evento.

Para 3.2 y 3.3, las consultas están limitadas por rol activo en el backend y las tablas no abren el detalle editable ni exponen acciones de workflow. La fecha real de asignación usa el último evento `asignacion` cuyo destino es Aprobador. Si falta, se usa la marca más reciente disponible entre timestamps de `history` y `workflow_state.stageEnteredAt`; si tampoco existe, `created_at`. Cualquier respaldo se etiqueta como estimado y los días pendiente se calculan desde esa fecha. La tabla de aprobadas identifica al usuario por `usuario_id` y `rol` del evento `aprobacion`, muestra la bandeja/etapa actual y representa una factura archivada con comprobante como «Pagada». La suite de rutas pasó 15/15 en PostgreSQL 16 aislado, incluidos permisos de rol, asignación individual/de grupo, fechas estimadas, consulta de aprobaciones por varias áreas y ubicación actual. No se requieren cambios de esquema ni SQL para Neon.

Prueba manual después de aplicar SQL y publicar: como administrador asignar una y luego dos áreas a usuarios de prueba; como radicador asignar facturas a ambos grupos y una individual; comprobar notificaciones. Como aprobador multiárea verificar ambas en la bandeja, filtrar por cada área, abrir archivos y aprobar una; comprobar que no ve la individual ajena ni conserva acceso al quitarle un área. Cargar el mismo reporte DIAN dos veces y comprobar que la bitácora registra como máximo una confirmación por factura.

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
- El usuario confirmó que se utilizan los roles existentes configurados por usuario, sin crear permisos por acción; el backend valida el rol activo.
- La asignación individual sigue siendo exclusiva; las facturas asignadas al grupo son visibles para los aprobadores activos del área. El área guardada en la factura no se sustituye por otra área del aprobador.
- **Confirmado:** en 4.4 quien devuelve al aprobador de pago es Tesorería.
- **Pendiente de revisión y eventual confirmación:** comprobar si el modelo de lotes existente cubre 4.5 y proponer ajustes si no es suficiente; no se ha supuesto que necesite reemplazarse.
- **Pendiente de propuesta y confirmación:** mecanismo de generación de PDF de manuales desde Markdown para 6.1.
- Antes de cada nueva fase, notificar al usuario y esperar su autorización. La integración en `main` no confirma por sí sola el despliegue.

## Aplicación de la migración

JP aplica 0012 manualmente en Neon, después de un respaldo y de ejecutar y guardar los resultados de la verificación previa. Deben existir las tres tablas anteriores y no existir las dos nuevas. Comparar después las listas de usuarios y áreas y los conteos de eventos; las áreas de la nueva relación se normalizan quitando espacios al principio y al final, sin modificar los valores anteriores. Las tres cantidades de diferencias de confirmación deben ser cero.

`app_users.area` permanece para el código anterior, ahora nullable y con valor por defecto vacío. Está obsoleta: el código nuevo no la consulta ni la actualiza y su eliminación queda pendiente para una fase posterior. Un rollback de Vercel no necesita cambiar el esquema, pero el código anterior solo verá el valor heredado, no las nuevas áreas ni los cambios realizados con el código nuevo. Además, el código anterior puede volver a producir eventos DIAN repetidos y no mantiene las nuevas confirmaciones.

Mantener pausadas las escrituras y sincronizaciones durante el SQL, la verificación y el cambio de versión evita que ambas versiones desincronicen las áreas o los eventos DIAN. Tras una ejecución del código anterior, revisar y conciliar las áreas antes de volver al nuevo; la nueva conciliación DIAN reconoce eventos anteriores sin marca al volver a procesar esa factura, pero no evita carreras simultáneas con el código anterior. Las cuentas configuradas mediante variables de entorno conservan su área única de perfil.

La reversión SQL elimina ambas tablas nuevas y restaura `NOT NULL` en la columna heredada. Se detiene si hay valores nulos, varias áreas o diferencias entre la relación y la columna heredada; respaldar y conciliar explícitamente esos casos antes de revertir. No se borran ni reescriben eventos.

### Eventos y reportes futuros

- `envio_preparacion_pago`: movimiento hacia Preparación de pago; `creacion_lote_pago`: inclusión de cada factura en un lote y envío a Aprobación de pago.
- `actualizacion_metadatos_xml`: metadatos de proveedor y receptor recuperados del XML; `asignacion_consecutivo_cuenta_cobro`: asignación automática de consecutivo desde el buzón. `actualizacion_factura` sigue como categoría general para otras actualizaciones humanas que no encajan en las acciones específicas.
- La conciliación DIAN registra solo la primera confirmación por factura, también con cargas concurrentes del código nuevo. `dian_report_confirmations.confirmed_at` guarda la fecha de esa primera confirmación; al migrar se toma `min(fecha_hora)` de los eventos existentes, sin eliminar duplicados históricos.
- Para reportes, distinguir el antiguo `preparacion_pago`: Contabilidad → Preparación de pago es envío, y Preparación de pago → Aprobación de pago con `metadata.paymentBatchId` es creación/inclusión en lote; otros casos deben quedar sin clasificación automática. Los antiguos `actualizacion_factura` de Sistema con origen `metadata.source = correo` se identifican por los motivos exactos «Metadatos del documento actualizados desde el XML recibido.» y «Consecutivo de cuenta de cobro actualizado desde el buzón.»; dejar los ambiguos sin clasificar. Para confirmaciones DIAN antiguas, usar la primera por factura; conservar la lista completa para auditoría. No inferir duraciones faltantes y excluir `origen = migracion_excel` de métricas de tiempo.

### Deuda técnica

- La migración 0008 falla en una base vacía porque declara una clave foránea antes del índice único que necesita; las pruebas aisladas la omiten porque 0009 elimina ambos objetos. No se modificaron migraciones históricas.
- Producción no tiene historial de migraciones Drizzle. Debe diseñarse una reconciliación separada antes de utilizar herramientas que dependan de ese historial; no insertar marcas manualmente a ciegas.
- `app_users.area` permanece obsoleta para compatibilidad con el código anterior; eliminarla en una fase posterior acordada. La limpieza de fase 0 debe eliminar las confirmaciones de las facturas de prueba antes de borrarlas por la clave foránea `ON DELETE RESTRICT`.
