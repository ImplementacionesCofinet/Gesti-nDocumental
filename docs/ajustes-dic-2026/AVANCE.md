# Avance de ajustes — diciembre de 2026

Fuente: [prompt completo](./PROMPT.md). Alcance trabajado: fases 1, 1B y 2; no se ha iniciado trabajo nuevo de la fase 3 en adelante. «Hecho» indica implementación local, no despliegue ni validación manual en producción.

## Fase 1 — Textos e informes

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 1.1 Informes XLSX reales | Hecho | `app/page.tsx`, `lib/export-xlsx.ts`, `package.json`, `pnpm-lock.yaml`, `tests/export-xlsx.test.mjs`. Sin migración. |
| 1.2 Encabezado «No. de documento» | Hecho | `app/page.tsx`. Sin cambio del campo en la base ni migración. |
| 1.3 Tooltip «Guardar comentario» | Hecho | `app/page.tsx`. Sin migración. |
| 1.4 «Área no corresponde» e históricos | Hecho localmente; estado de migración en producción pendiente de reconciliar | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `README.md`, `tests/return-category-migration.sql`. Migración `drizzle/postgres/0010_rename_return_category.sql`, registro `drizzle/postgres/meta/_journal.json` y reversión `drizzle/rollback/0010_rename_return_category.sql`. |

Se probaron la generación y lectura de XLSX, lint, tipos y build; la migración y reversión se probaron en un PostgreSQL temporal aislado, sin usar la base configurada en `.env.local`. Falta la comprobación manual de la interfaz y de los históricos tras un eventual despliegue y aplicación autorizada.

## Fase 1B — Bitácora de eventos

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| Bitácora append-only y registro transaccional | Hecho localmente; historial de migraciones de producción pendiente de reconciliar | `db/schema.ts`, `lib/invoice-event-types.ts`, `lib/invoice-events.ts`, `app/api/invoices/route.ts`, `app/api/invoices/[invoiceId]/route.ts`, `app/api/invoices/[invoiceId]/files/route.ts`, `app/api/invoices/[invoiceId]/events/route.ts`, `app/api/inbox/sync/route.ts`, `app/api/dian/conciliate/route.ts`, `app/api/payment-batches/route.ts`. Migración `drizzle/postgres/0011_factura_eventos.sql`, snapshot `drizzle/postgres/meta/0011_snapshot.json`, journal `drizzle/postgres/meta/_journal.json`, reversión `drizzle/rollback/0011_factura_eventos.sql`. |
| Backfill de eventos de radicación | Pendiente; se ejecutará después de la limpieza de la Fase 0 | `scripts/backfill-eventos.ts`, comando `pnpm events:backfill`. No se ha ejecutado. |
| Documentación y comando del backfill | Hecho | `README.md`, `package.json`. |

La bitácora usa tipos de evento definidos como constantes TypeScript. Las escrituras de eventos ocurren con la mutación correspondiente mediante CTE; los registros heredados en `history` y `workflow_state` se mantienen porque la interfaz aún depende de ellos. El trigger bloquea `UPDATE` y `DELETE`, salvo mantenimiento autorizado con `SET LOCAL app.mantenimiento_eventos = 'on'`; la aplicación nunca activa esa variable.

La migración 0011 y su reversión se probaron en la branch Neon `prueba-fase-1b`, tras verificar que su host era distinto al de producción. Posteriormente, una consulta de solo lectura a `DATABASE_URL` encontró en producción la tabla de eventos, los tres índices y el trigger habilitado, así como la tabla de respaldo de 0010, pero no encontró `__drizzle_migrations`. La existencia de esos objetos no demuestra por sí sola el estado completo de las migraciones. El agente no ejecutó el backfill.

El backfill es idempotente y `--dry-run` por defecto. Usa `created_at` como `fecha_hora`, interpreta timestamps sin zona como `America/Bogota` y conserva `received_at` en metadata. La ejecución real queda a cargo del usuario durante el fin de semana, después de la limpieza y aplicación de migraciones.

### Advertencia de publicación y aplicación de migraciones

**No volver a ejecutar el migrador en producción sin reconciliar antes el esquema y el historial de migraciones.** La primera actualiza las categorías históricas de rechazo; la segunda crea la tabla consultada y escrita por el código nuevo. Se encontraron objetos de ambas en producción, pero no la tabla de historial; no se ha determinado si todas las sentencias se aplicaron correctamente.

Procedimiento para aplicarlas con el migrador de Drizzle:

1. Después de la limpieza autorizada de la Fase 0, hacer/verificar el respaldo y pausar las escrituras. Confirmar en la base de producción el estado del registro de migraciones:

   ```sql
   SELECT id, created_at, hash
   FROM drizzle.__drizzle_migrations
   ORDER BY created_at DESC
   LIMIT 5;
   ```

   Para que el siguiente comando aplique **solo** 0010 y 0011, el registro debe tener como última migración `0009_condemned_banshee`, con `created_at = 1796420146423`. Confirmar también que no existan esas marcas:

   ```sql
   SELECT created_at
   FROM drizzle.__drizzle_migrations
   WHERE created_at IN (1796949770000, 1796953367803)
   ORDER BY created_at;
   ```

   Esta segunda consulta debe devolver cero filas. Si la tabla no existe, la última marca es distinta o el historial no coincide, detenerse y reconciliarlo antes de usar el migrador; no insertar marcas manualmente ni continuar a ciegas.

2. En un entorno seguro, configurar `DATABASE_URL` para que apunte a producción y ejecutar:

   ```sh
   pnpm db:migrate
   ```

   El migrador ejecuta todas las migraciones posteriores a la última marca registrada, en orden. Con el preflight anterior, ejecutará 0010 y luego 0011. No ejecutar el comando desde builds ni despliegues automáticos. Si falla, no repetirlo sin revisar el esquema y el registro: Neon HTTP puede dejar cambios parciales de una migración.

3. Confirmar que el registro contiene ambas migraciones:

   ```sql
   SELECT id, created_at, hash
   FROM drizzle.__drizzle_migrations
   WHERE created_at IN (1796949770000, 1796953367803)
   ORDER BY created_at;
   ```

   Deben aparecer dos filas. Verificar además `migration_0010_return_category_backup`, las categorías transformadas y los objetos de 0011:

   ```sql
   SELECT to_regclass('public.factura_eventos') AS factura_eventos,
          to_regclass('public.idx_factura_eventos_factura_fecha') AS indice_factura_fecha,
          to_regclass('public.idx_factura_eventos_tipo_fecha') AS indice_tipo_fecha;

   SELECT tgname
   FROM pg_trigger
   WHERE tgrelid = 'public.factura_eventos'::regclass
     AND NOT tgisinternal;
   ```

   Deben existir la tabla, los dos índices y el trigger `factura_eventos_append_only`. Solo después se puede desplegar el código de la Fase 1B.

4. Después de la limpieza y de aplicar las migraciones, revisar primero el dry-run del backfill:

   ```sh
   pnpm events:backfill
   ```

   La ejecución real (`pnpm events:backfill -- --apply`) la realiza el usuario durante el fin de semana, no este agente.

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

Se ejecutaron pruebas enfocadas, lint, comprobación de tipos y build. Tras un error reportado en producción al asignar al grupo, se corrigió localmente el número de valores del `INSERT` de eventos; una prueba en PostgreSQL aislado verificó el guardado conjunto y la reversión de la actualización si falla el evento. Falta desplegar la corrección y probar manualmente la interfaz. El agente no modificó datos históricos, no aplicó migraciones, no ejecutó el backfill y no desplegó. La advertencia anterior sobre la reconciliación de migraciones sigue vigente.

La revisión de identificadores se efectuó en `DATABASE_URL_PRUEBA`, solo lectura: 487 registros tienen proveedor de nueve dígitos y 1.090 receptor de nueve dígitos; la longitud por sí sola no demuestra truncamiento. No hubo coincidencias por el criterio de igual nombre y otro identificador más largo con los mismos primeros nueve dígitos. Se preparó un CSV de candidatos para contrastar con las fuentes originales; la base de prueba no acredita el estado de producción.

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
- El usuario confirmó que se utilizan los roles existentes configurados por usuario, sin crear permisos por acción; el backend valida el rol activo.
- **Confirmado:** en 4.4 quien devuelve al aprobador de pago es Tesorería.
- **Pendiente de revisión y eventual confirmación:** comprobar si el modelo de lotes existente cubre 4.5 y proponer ajustes si no es suficiente; no se ha supuesto que necesite reemplazarse.
- **Pendiente de propuesta y confirmación:** mecanismo de generación de PDF de manuales desde Markdown para 6.1.
- Antes de cada nueva fase, notificar al usuario y esperar su autorización. La integración en `main` no confirma por sí sola el despliegue.

## Aplicación de la migración

No ejecutar sin autorización, respaldo y verificación previa de la base y del historial de migraciones. `pnpm db:migrate` aplica **todas** las migraciones pendientes, no solo la 0010; el historial puede diferir en bases creadas manualmente. Consultar las instrucciones de aplicación y reversión de la sección «Base de datos» de `README.md`.
