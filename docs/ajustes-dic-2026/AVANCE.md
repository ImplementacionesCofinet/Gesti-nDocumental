# Avance de ajustes — diciembre de 2026

Fuente: [prompt completo](./PROMPT.md). Parte A validada en producción por JP; Parte B en preparación. «Hecho localmente» no implica despliegue ni ejecución contra producción.

## Pendientes identificados en el flujo de pagos

- Implementado localmente: detalle de solo lectura con PDF y soportes en Pendientes por aprobar (Contabilidad y Preparación) y Aprobadas por mí (Aprobador). Las condiciones de cada vista también autorizan la lectura de archivos, sin modificar permisos de escritura ni requerir cambios de esquema.
- Implementado localmente: corrección auditada del tipo en Contabilidad; envío de notas crédito a Rechazos; consulta de pendientes y seguimiento GF en Preparación; devolución atómica a Contabilidad; neto en COP con trazabilidad, validación de lotes y totales separados en pantalla y Excel. No requiere cambios de esquema.
- La detección del tipo por XML, incluido `AttachedDocument`, y la normalización del tipo en la carga masiva DIAN quedan para un cambio separado. La corrección manual auditada en Contabilidad no reclasifica documentos automáticamente.
- La devolución existente de Tesorería a Contabilidad no es atómica: actualiza la factura antes de desactivar el elemento del lote y conserva el identificador de lote en `workflowState`. No se modifica en este cambio.

## Fase 0 — Parte B: avance parcial

- B4: `scripts/reporte-informativo.ts` genera un XLSX de solo lectura con recepción por mes y candidatos NIT desde el 1-dic, incluyendo el NIT del XML en SharePoint cuando está disponible. Si no puede leer o interpretar un XML existente, informa el error y no da el reporte por completo. Comando: `pnpm reports:phase0`. Los conteos de producción quedan pendientes de la ejecución por JP.
- B3: `scripts/backfill-eventos.ts` omite las facturas pre-corte y cualquiera con evento de radicación, independientemente de su origen; por defecto es dry-run, y exige `--apply` y `CONFIRMAR_PRODUCCION=si` para escribir. Incluye XLSX en `datos/` y conteos. Aún no debe ejecutarse en producción: primero deben completarse B1 y B2 en el orden B5.
- B1: `scripts/revertir-pruebas-dry-run.mjs` genera el nuevo XLSX y aplica una revisión explícita en PostgreSQL. Por instrucción actual de JP, el destino es Radicador / Nueva independientemente de quién probó y ya no se bloquean acciones ajenas posteriores. Conserva radicación, confirmaciones DIAN y archivos originales identificados; los archivos de Juan identificados se desvinculan y los de otros solo si se marcan. Los archivos sin autor fiable se enumeran aparte y requieren revisión manual. El script no accede a SharePoint y genera `datos/limpieza-sharepoint-2026-12-13.xlsx`; preserva eventos documentales y automáticos, pero elimina los de flujo seleccionados. Los libros anteriores al formato `B1-v2` deben regenerarse.
- B2: `scripts/importar-historico-excel.mjs` cruza el Excel sin crear facturas, exige el mapeo de áreas confirmado y detecta cambios desde el dry-run. Informa duplicados, conflictos, filas incompletas y cuentas de cobro ambiguas. Como la base no almacena la fecha de emisión de la cuenta de cobro de forma fiable, no se usa el nombre del archivo (puede contener fecha de recepción) para desempatar: esos casos quedan para revisión manual.
- B5: [checklist ejecutable](./CHECKLIST-FASE-0.md) y [verificaciones SQL](./verificaciones-fase-0.sql), en el orden acordado. Revisar código y resultados antes de ejecutar en producción.
- Se probó con PostgreSQL local aislado, datos sintéticos, el esquema y trigger reales (omitiendo 0008 como se documenta abajo) y el Excel real leído directamente de `datos/`. JP generó y revisó un dry-run B1 de 320 facturas; el agente no ejecutó scripts contra producción ni ha importado datos. No se ha iniciado otra fase.

### B5 — Checklist completo de salida

**Antes de aplicar:** confirmar los respaldos y pausar la aplicación, la sincronización del buzón y cualquier otro proceso que escriba facturas durante todo el procedimiento. Ejecutar los comandos desde la raíz del proyecto con `DATABASE_URL` de producción ya exportada; no mostrar ni pegar su valor. Los XLSX contienen información sensible.

1. **Backup Neon y documentos.** Crear en Neon una branch desde la branch de producción en el instante actual; comprobar que terminó de crearse y se puede consultar, y conservar su identificador y hora. Verificar el procedimiento de recuperación y la retención del respaldo. Respaldar también la biblioteca privada de SharePoint, incluida `invoices/`, según la política de TI. Comprobar que existen `factura_eventos`, `app_user_areas`, `dian_report_confirmations` y el trigger de eventos; si falta algo, detenerse y revisar las migraciones aplicadas, sin ejecutar Drizzle contra producción.
2. **Verificación inicial.** Mostrar el SQL siguiente y ejecutarlo completo en el SQL Editor de Neon; guardar sus resultados antes de cualquier cambio. Registrar también los conteos de facturas, archivos, eventos, confirmaciones y lotes. La primera consulta contiene huellas de las facturas anteriores al corte y sus dependencias, para compararlas al final.

   ```sh
   cat docs/ajustes-dic-2026/verificaciones-fase-0.sql
   ```

3. **B4, informe informativo.** Configurar el acceso de solo lectura necesario para los XML de SharePoint. Revisar el XLSX y detenerse si hay errores al leer archivos.

   ```sh
   pnpm reports:phase0
   ```

4. **B1, dry-run.** Si es necesario actualizar la revisión, generar un nuevo Excel:

   ```sh
   node scripts/revertir-pruebas-dry-run.mjs --dry-run
   ```

5. **B1, revisión.** En `Clasificación`, confirmar o cambiar `REVERTIR`, `REVISAR` o `SIN CAMBIOS`. Revisar `Comentarios` y los archivos propios propuestos. En `Archivos de otros usuarios`, escribir `DESVINCULAR` únicamente para los aprobados y marcar también `REVERTIR` en su factura. Los archivos sin autor fiable aparecen aparte y no se desvinculan automáticamente; revisar los originales antes de cualquier limpieza manual. Si se genera un dry-run nuevo, trasladar y volver a revisar las decisiones: no usar el libro anterior.
6. **B1, aplicar el libro revisado indicado por JP.** La escritura en PostgreSQL usa una sola transacción; no mueve ni borra nada en SharePoint. Antes de escribir, compara las huellas de las facturas marcadas `REVERTIR`, sus eventos, archivos e información de lotes; no compara las huellas de todas las facturas no seleccionadas. También verifica la lista de facturas y de archivos ajenos. El reporte fijo no se sobrescribe; si ya existe, conservarlo y renombrarlo antes de otra operación.

   ```sh
   CONFIRMAR_PRODUCCION=si node scripts/revertir-pruebas-dry-run.mjs --apply datos/reversion-pruebas-dry-run-1797182125285.xlsx
   ```

   Al terminar correctamente imprime `Revertidas: <cantidad>; archivos desvinculados: <cantidad>. Reporte: datos/limpieza-sharepoint-2026-12-13.xlsx`. La cantidad de archivos incluye los propios y los ajenos marcados. Guardar el reporte y comparar sus rutas y comentarios con lo aprobado. Los lotes compartidos con facturas no seleccionadas se conservan; solo se eliminan sus ítems seleccionados. Si se pierde la conexión al confirmar el `COMMIT`, el resultado puede ser incierto: **no repetir** sin verificar la base y el reporte.
7. **B2, dry-run del histórico.**

   ```sh
   FUENTE='datos/Reporte_Facturacion_DIAN_DICIEMBRE_2026.xlsx'
   node scripts/importar-historico-excel.mjs --dry-run "$FUENTE"
   ```

8. **B2, revisión.** Revisar `Cruzadas`, `Sin factura`, `Duplicadas`, `Conflictos` e `Incompletas`. En `Mapeo áreas`, completar el área exacta de un aprobador activo y escribir `SI` para **cada** fila; no se aplica con áreas pendientes. Las cuentas de cobro con más de una coincidencia quedan en conflicto: la fecha de emisión no está guardada de forma fiable en la base y el nombre del archivo puede usar la fecha de recepción. Resolverlas manualmente sin asociarlas por suposición. Guardar el XLSX y definir su ruta:

   ```sh
   B2_REVISION='datos/REEMPLAZAR-CON-EL-XLSX-REVISADO.xlsx'
   ```

9. **B2, aplicar.** Si cambió una factura cruzada o el Excel fuente desde el dry-run, se detiene: generar otro reporte y revisarlo.

   ```sh
   CONFIRMAR_PRODUCCION=si node scripts/importar-historico-excel.mjs --apply "$FUENTE" --revision "$B2_REVISION"
   ```

10. **B3, backfill.** Ejecutar el dry-run, revisar el XLSX y los conteos y solo después aplicar:

    ```sh
    node --experimental-strip-types scripts/backfill-eventos.ts --dry-run
    CONFIRMAR_PRODUCCION=si node --experimental-strip-types scripts/backfill-eventos.ts --apply
    ```

11. **Verificaciones SQL.** Ejecutar nuevamente el SQL del paso 2. Las huellas de anteriores al corte deben coincidir exactamente con las iniciales; no debe haber duplicados de migración ni facturas visibles sin radicación tras B3. Comparar los conteos por bandeja con los XLSX y revisar los conflictos y archivos sin autor. Ante una diferencia, detener el arranque y conservar reportes y respaldo para investigar; no ejecutar una reversión masiva a ciegas.
12. **Pruebas de humo y arranque.** Con cada rol, comprobar acceso y bandeja: Radicador, Aprobador, Contabilidad, Legalizaciones, Preparación y Aprobación de pago, Tesorería, Rechazos DIAN y Administrador. Verificar búsqueda y apertura de documentos, observación importada y PDF de causación obligatorio. Hacer acciones de escritura solo sobre trabajo real autorizado, no sobre facturas reales como pruebas descartables. Reanudar sincronización y acceso después de aprobar las verificaciones.

## Fase 0 — Parte A: código

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| A1. Corte de visibilidad desde 1-dic-2026 | Hecho localmente; sin despliegue | `lib/invoice-visibility.ts`; bandejas y exportaciones en `app/api/invoices/route.ts`; seguimiento 3.2 en `app/api/accounting/pending-approvals/route.ts`; seguimiento 3.3 en `app/api/approver/approved-invoices/route.ts`; vistas de detalle, archivos, descarga, eventos, notificaciones y lotes; conciliación DIAN; sincronización del buzón. |
| A2. PDF obligatorio de causación | Hecho localmente; sin despliegue | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `app/api/invoices/[invoiceId]/files/route.ts`, `app/api/inbox/files/[fileId]/route.ts`, `lib/api-auth.ts`, `lib/app-users.ts`, `app/api/users/route.ts`. Sin migración nueva ni SQL para Neon. |

### A1 — Qué hacía el corte y qué cambió

Antes, `INVOICE_MAILBOX_START_DATE` (por defecto `2026-12-01`) solo limitaba qué mensajes del buzón se procesaban durante la sincronización. No era un filtro global de lectura: las facturas históricas que ya estaban en la base podían aparecer en bandejas, seguimientos, detalles, archivos y eventos, ni se limitaban consistentemente los resultados de DIAN y las notificaciones.

Ahora `lib/invoice-visibility.ts` centraliza la fecha inclusiva y el predicado de consulta. Se usa en la API de facturas (que alimenta las bandejas y sus exportaciones), las vistas 3.2 y 3.3, el acceso a detalles/archivos/eventos, las notificaciones, la creación de lotes y los resultados de conciliación DIAN. La conciliación conserva la búsqueda interna global para detectar coincidencias antiguas, pero no las devuelve ni las modifica. El buzón y la radicación manual también mantienen sus comprobaciones globales de duplicados. Los reportes de Fase 7 deberán reutilizar el helper compartido.

Las facturas recibidas antes del 1-dic-2026 permanecen en la base sin modificación, pero se excluyen de la interfaz, conteos y resultados visibles. Las pruebas PostgreSQL comprueban que una factura pre-corte no se expone ni altera esos datos y que los controles internos siguen detectando duplicados históricos.

### Exclusión de facturas de venta propias — pendiente de despliegue y ejecución

La sincronización omite los remitentes de `INBOX_EXCLUDED_SENDERS` (separados por comas; si no se configura, `auxiliar.contable@cofinet.com.au`) y los ZIP cuyo XML tenga como emisor `OWN_COMPANY_NIT`. El NIT es obligatorio; sin él no se sincroniza. Se normalizan puntos, espacios y dígito de verificación separado por guion. El resultado y el log informan correos omitidos por remitente y adjuntos omitidos por NIT; son unidades distintas. No se usa Graph para identificar facturas ya registradas.

1. Antes de escribir, respaldar, pausar la aplicación, la sincronización y todos los escritores y confirmar el valor de `OWN_COMPANY_NIT`. En [la consulta de solo lectura](./ventas-propias-consulta.sql), sustituir `REEMPLAZAR_NIT` por ese valor. Ejecutarla en Neon y guardar candidatos, conflictos, archivos y comentarios. Una marca `CONFLICTO` incluye lote activo, `paymentBatchId` no vacío, Tesorería o Archivada. Los comentarios malformados figuran como `NULL`, no como cero.
2. Revisar los resultados y ejecutar completo, en una sola sesión del SQL Editor, [el SQL de ocultación](./ventas-propias-ocultar.sql), con el mismo NIT. Muestra conflictos sin modificarlos y registra un evento `admin` por cada factura marcada. Guardar la lista devuelta con el `id` de factura, `operacion` y `evento_id`. El script no elimina archivos ni altera lotes, pagos o historial y es idempotente para marcas existentes. No reanudar escritores mientras se verifica.
3. Ejecutar nuevamente la consulta de solo lectura y comparar: las candidatas autorizadas deben quedar `YA OCULTA` con un evento de ocultación actual; los conflictos y sus datos deben seguir intactos. Verificar los conteos de archivos y comentarios y guardar los resultados. El código de visibilidad debe estar desplegado antes de esperar que las marcas oculten datos en la interfaz.
4. **Revertir una factura:** con escritores pausados, ejecutar completo [el SQL de reversión individual](./ventas-propias-revertir.sql), sustituyendo `REEMPLAZAR_ID_FACTURA` y `REEMPLAZAR_ID_OPERACION` por los valores guardados. La operación debe coincidir con la marca y el evento; de lo contrario se detiene. La reversión elimina solo la marca, agrega un evento administrativo y conserva los eventos previos. Volver a ejecutar la consulta y comprobar que la marca desapareció. La fecha de corte y los permisos habituales siguen aplicando; una factura pre-corte seguirá sin mostrarse.

Si se pierde la conexión al confirmar cualquier `COMMIT`, verificar el estado y los eventos antes de repetir. La ocultación no anula pagos ni modifica trámites. No se ejecutó SQL contra producción.

### A2 — Documento de causación

Contabilidad carga PDF de máximo 4 MB en «Revisión contable». El servidor verifica extensión y firma del archivo; sustituir el PDF crea un adjunto nuevo, conserva el anterior en el historial y registra `documento_cargado` o `documento_reemplazado`. Enviar a Preparación de pago se rechaza con mensaje explícito si falta el número o el PDF vigente; también se comprueba al preparar un lote. Preparación de pago, Tesorería y Dirección contable pueden consultarlo y descargarlo en solo lectura. La bandeja de Contabilidad muestra el indicador/filtro «Falta PDF de causación».

Se reutilizan `invoice_files.file_kind = 'causation_document'` y `workflow_state.causationDocumentFileId`; no se requiere cambio de esquema ni SQL para el SQL Editor de Neon. Se agregó «Dirección contable» como rol de consulta global, con operaciones de escritura bloqueadas.

Tras el error reportado en producción al guardar la causación, se encontró que el frontend enviaba también `causationDocumentHistory: []`, un campo de presentación que no pertenece a los campos editables de Contabilidad. Se quitó del PATCH; ahora solo envía el número de causación y el movimiento, y la respuesta actualizada repone los datos del PDF desde el servidor. No se amplió la lista de campos permitidos. La integración con PostgreSQL verifica el rechazo del campo de historial, el flujo correcto guardar número → subir PDF → enviar a Preparación, el reemplazo del PDF, el envío a Legalizaciones y la devolución al Aprobador.

## Fase 5.1: Movimiento de facturas por Administrador — estado actual

### Resumen

La Fase 5.1 permite al Administrador mover una factura a otra bandeja, área o usuario sin esperar a su devolución. Se exige motivo. Preparación de pago requiere número y PDF de causación vigentes; Aprobación de pago y Tesorería se alcanzan exclusivamente mediante el flujo de lotes. Una factura ya incluida en un lote no se puede mover hasta retirarla de él.

### Implementación completada

1. **Backend — ruta API:** `app/api/invoices/[invoiceId]/move/route.ts`
   - POST que recibe `{ destType, destValue, destArea, reasonCategory, reasonText }`
   - Valida rol Administrador (bloqueado en servidor)
   - Valida que el destino sea uno de: área (grupo), usuario específico, o bandeja/etapa
   - Valida que si se elige usuario, el área es obligatoria, el usuario pertenece a `app_user_areas` y tiene el rol de la etapa destino
   - Al indicar un área para una bandeja o grupo, exige coincidencia exacta y al menos un usuario activo del área con el rol destino
   - Para Preparación de pago valida el número y el PDF vigente asociado a la factura; no admite Aprobación de pago ni Tesorería como destinos
   - Valida que si la factura está en un lote, se rechaza con «La factura está en el lote X; retírela del lote primero»
   - Valida factura pre-corte (1-dic-2026) → 404 (como en Fase 0A)
   - Usa `updateInvoiceWithEvent` para cambiar la factura y crear `movimiento_administrador` en una única operación; si no se actualizó ninguna fila responde 409 sin notificar
   - Respeta conservación de causación, comentarios y adjuntos al mover hacia atrás

2. **UI — diálogo modal:** `app/page.tsx`
   - Visible solo para rol Administrador
   - Formulario con campos: tipo destino (bandeja/área/usuario), destino (selectable según tipo), área (si se elige usuario), categoría motivo (dropdown), texto libre motivo
   - Comprueba los campos obligatorios y muestra los errores de validación devueltos por el servidor
   - El área se selecciona de una lista filtrada por usuarios activos con el rol de destino

3. **Categorías de motivo:** "Área no corresponde", "Usuario no disponible (vacaciones/ausencia)", "Error de radicación", "Corrección de flujo", "Otro" (si se elige «Otro», texto libre es obligatorio)

4. **Evento en bitácora:** `movimiento_administrador`, con origen `admin`, bandejas y estados de origen y destino, área, actor y motivo. Se crea atómicamente con el movimiento.

### Pruebas de aceptación

El arnés `tests/invoice-events-postgres.test.mjs` invoca el POST con autenticación simulada y esquema PostgreSQL real: cubre permisos, corte, lote, causación y PDF, usuario y área (existencia exacta y rol activo), destinos reservados, movimiento y evento, conflicto 409 y reversión de la factura al fallar la inserción del evento.

### Cambios de código

| Archivo | Tipo | Descripción |
|---|---|---|
| `app/api/invoices/[invoiceId]/move/route.ts` | Nuevo | Endpoint POST para mover factura |
| `app/page.tsx` | Modificado | Botón y diálogo de movimiento |
| `app/api/users/route.ts`, `lib/app-users.ts` | Modificados | Áreas y roles activos para el selector administrativo |
| `tests/invoice-events-postgres.test.mjs` | Modificado | Pruebas de integración con PostgreSQL |

### Cambios de base de datos

Ninguno. Se reutilizan campos existentes:
- `invoice_records.current_role`, `stage`, `area`, `assigned_to` y `workflow_state`
- `factura_eventos` con tipo de evento `movimiento_administrador`

### Limitaciones y trabajo futuro

Las notificaciones se intentan después de confirmar el movimiento; sus errores se registran y no revierten la factura. No se verificó aquí la falla de notificación.

### Verificación

- Pruebas PostgreSQL: 25/25 pasaron en Docker aislado con el arnés existente, que omite 0008 al preparar el esquema de prueba.

### Verificación y límites

- `pnpm lint`: pasó.
- `pnpm exec tsc --noEmit`: pasó.
- Pruebas contra PostgreSQL 16 local aislado: 19/19 pasaron, incluidas las pruebas del corte, duplicados históricos, causación, reemplazo, bitácora, permisos de solo lectura y las acciones contables revisadas.
- Las pruebas de unidad enfocadas del corte y de eventos también pasaron (4/4).
- No se accedió a producción, no se ejecutó SQL en Neon, no se iniciaron scripts de la Parte B y no se creó commit.

JP confirmó la validación en producción de guardar causación, PDF obligatorio, envío a Preparación y corte del 1-dic. La Parte B está autorizada; no continuar a otras fases.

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
| 4.1 Vista de pendientes de aprobación de pago | **Implementado localmente; pendiente de prueba manual** | `app/page.tsx`, `app/api/invoices/route.ts`, `app/api/inbox/files/[fileId]/route.ts`, `lib/payment-approval-follow-up.ts` y `lib/payment-follow-up-filter.ts`. Sin migración ni SQL de producción. |
| 4.2 Documento de causación para preparador | **Implementado localmente; pendiente de prueba manual** | `app/page.tsx` y `lib/payment-follow-up-filter.ts`; reutiliza `workflow_state.causationDocument` y el PDF existentes. Sin migración ni SQL de producción. |
| 4.3 Reemplazo de documentos con historial | Pendiente | Por determinar; sin migración creada. |
| 4.4 Devolución al aprobador de pago | Pendiente | Por determinar; sin migración creada. El usuario confirmó que devuelve Tesorería. |
| 4.5 Comprobante por lote | Pendiente | Hay modelos previos en `db/schema.ts` y migraciones `0006`–`0009`; aún no se ha verificado su suficiencia ni implementado este requisito. Sin migración nueva creada. |
| 4.6 Informe de tesorería XLSX | Pendiente | Por determinar; sin migración creada. |

En 4.1, Preparación consulta los lotes de todos los preparadores por defecto y puede elegir «Solo mis lotes». La vista incluye facturas pendientes y en espera, vinculadas al ítem activo del lote correspondiente, con detalle y soportes en solo lectura. El acceso a los soportes vuelve a validar la condición en el backend. La acción actual de espera no registra un motivo específico, por lo que se muestra «Sin motivo registrado» sin atribuir comentarios ajenos a dicha acción.

En 4.2, la bandeja permite buscar por causación y filtrar por presencia del documento; el detalle y la tabla advierten «Sin documento de causación» cuando falta. El rol Preparación sigue sin permiso para modificarlo. No existe actualmente un manual específico de Preparación de pago.

Validación local: 45/45 pruebas de API con PostgreSQL 16 en un contenedor nuevo y desechable `--rm`; 2/2 pruebas de filtros; lint y `tsc --noEmit` satisfactorios. No se ejecutó el build. Prueba manual pendiente: como Preparación, crear lotes con dos usuarios; comprobar ambos estados, la búsqueda, «Solo mis lotes», detalle y descarga de soportes; aprobar una factura y verificar que deja de aparecer y que sus soportes dejan de ser accesibles desde esta vista. En la bandeja propia, comprobar columna, búsqueda, filtro y aviso de causación ausente con datos de prueba históricos, y verificar que no se puede editar.

## Fase 5 — Administrador

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 5.1 Mover facturas entre bandejas o áreas | **Implementado localmente, pendiente de prueba y revisión** | Backend: `app/api/invoices/[invoiceId]/move/route.ts` con validaciones completas (destino coherente, bloqueo de lote, prerequisitos de movimiento forward). Frontend: botón "Mover factura" en sección Admin, modal con tipos de destino (área/usuario/rol), categorías de motivo, y confirmación. No requiere migración de BD. Compilación exitosa; pruebas contra PostgreSQL aislado pendientes. |

## Fase 6 — Manuales

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| Manuales por rol, comenzando por Aprobador | Hecho (Markdown; PDF excluido) | `docs/manuales/Manual_Aprobador.md`, `docs/manuales/Manual_Radicador.md`, `docs/manuales/Manual_Contabilidad.md` y `docs/manuales/Manual_Administrador.md`. Sin migración. |
| 6.1 Descarga de manual PDF por rol activo | Pendiente | Por determinar; sin migración creada. |

### Hallazgos pendientes de seguimiento

- La vista **Devueltas** del Aprobador existe en el menú, pero las facturas devueltas por ese rol pasan a Radicador y dejan de estar en su lista; normalmente la vista queda vacía.
- Radicador tiene una vista **Archivo**, pero su lista se limita a documentos de su propia bandeja y no consulta el archivo global; normalmente no verá allí los expedientes archivados en otras etapas.
- El menú lateral dice **Archivo**, mientras que la pestaña interna equivalente se llama **Archivadas**.
- La tabla **Aprobadas** del Aprobador rotula una columna como área aprobada, pero muestra el área actual de la factura; si se mueve después de la aprobación, puede no corresponder al área que tenía al aprobarse.
- Para una nota crédito, la interfaz permite al Radicador elegir un área, pero no la determina ni valida contra la factura original relacionada. El procedimiento documentado indica seleccionar el área de esa factura.
- La pantalla **Usuarios y roles** no ofrece **Dirección contable**, aunque ese rol sí existe en la aplicación.
- La pantalla **Mover factura** no ofrece **Administrador** como destino, aunque la validación del servidor lo acepta. El manual describe únicamente las opciones que aparecen en la interfaz.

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
- `app_users.area` permanece obsoleta para compatibilidad con el código anterior; eliminarla en una fase posterior acordada. La limpieza de fase 0 conserva todas las facturas y confirmaciones DIAN.
