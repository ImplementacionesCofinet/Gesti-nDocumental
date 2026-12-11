# Avance de ajustes — diciembre de 2026

Fuente: [prompt completo](./PROMPT.md). Alcance trabajado: fases 1 y 1B; las fases 2 en adelante no se han iniciado como parte de este trabajo. «Hecho» indica implementación local, no despliegue ni validación manual en producción.

## Fase 1 — Textos e informes

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| 1.1 Informes XLSX reales | Hecho | `app/page.tsx`, `lib/export-xlsx.ts`, `package.json`, `pnpm-lock.yaml`, `tests/export-xlsx.test.mjs`. Sin migración. |
| 1.2 Encabezado «No. de documento» | Hecho | `app/page.tsx`. Sin cambio del campo en la base ni migración. |
| 1.3 Tooltip «Guardar comentario» | Hecho | `app/page.tsx`. Sin migración. |
| 1.4 «Área no corresponde» e históricos | Hecho localmente; migración pendiente de aplicar | `app/page.tsx`, `app/api/invoices/[invoiceId]/route.ts`, `README.md`, `tests/return-category-migration.sql`. Migración `drizzle/postgres/0010_rename_return_category.sql`, registro `drizzle/postgres/meta/_journal.json` y reversión `drizzle/rollback/0010_rename_return_category.sql`. |

Se probaron la generación y lectura de XLSX, lint, tipos y build; la migración y reversión se probaron en un PostgreSQL temporal aislado, sin usar la base configurada en `.env.local`. Falta la comprobación manual de la interfaz y de los históricos tras un eventual despliegue y aplicación autorizada.

## Fase 1B — Bitácora de eventos

| Requisito | Estado | Archivos y migraciones |
|---|---|---|
| Bitácora append-only y registro transaccional | Hecho localmente; migración 0011 probada y revertida en branch Neon, no aplicada en producción | `db/schema.ts`, `lib/invoice-event-types.ts`, `lib/invoice-events.ts`, `app/api/invoices/route.ts`, `app/api/invoices/[invoiceId]/route.ts`, `app/api/invoices/[invoiceId]/files/route.ts`, `app/api/invoices/[invoiceId]/events/route.ts`, `app/api/inbox/sync/route.ts`, `app/api/dian/conciliate/route.ts`, `app/api/payment-batches/route.ts`. Migración `drizzle/postgres/0011_factura_eventos.sql`, snapshot `drizzle/postgres/meta/0011_snapshot.json`, journal `drizzle/postgres/meta/_journal.json`, reversión `drizzle/rollback/0011_factura_eventos.sql`. |
| Backfill de eventos de radicación | Pendiente; se ejecutará después de la limpieza de la Fase 0 | `scripts/backfill-eventos.ts`, comando `pnpm events:backfill`. No se ha ejecutado. |
| Documentación y comando del backfill | Hecho | `README.md`, `package.json`. |

La bitácora usa tipos de evento definidos como constantes TypeScript. Las escrituras de eventos ocurren con la mutación correspondiente mediante CTE; los registros heredados en `history` y `workflow_state` se mantienen porque la interfaz aún depende de ellos. El trigger bloquea `UPDATE` y `DELETE`, salvo mantenimiento autorizado con `SET LOCAL app.mantenimiento_eventos = 'on'`; la aplicación nunca activa esa variable.

La migración 0011 y su reversión se aplicaron y probaron exclusivamente en la branch Neon `prueba-fase-1b`, tras verificar que su host era distinto al de producción. Se verificaron tabla, índice y trigger; la prueba temporal de mantenimiento dejó cero eventos y el rollback eliminó la tabla sin afectar las facturas. **La migración no está aplicada en producción.** No se ejecutó el backfill en ninguna base.

El backfill es idempotente y `--dry-run` por defecto. Usa `created_at` como `fecha_hora`, interpreta timestamps sin zona como `America/Bogota` y conserva `received_at` en metadata. La ejecución real queda a cargo del usuario durante el fin de semana, después de la limpieza y aplicación de migraciones.

### Advertencia de publicación y aplicación de migraciones

**No se puede publicar el código de la Fase 1B hasta aplicar en producción tanto la migración 0010 como la 0011.** La primera actualiza las categorías históricas de rechazo; la segunda crea la tabla consultada y escrita por el código nuevo. Ninguna de las dos se ha aplicado en producción.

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
- El botón de comentario conserva su icono y agrega tooltip y etiqueta accesible; no cambia el guardado.
- La migración cambia las categorías estructuradas `returnReasonCategory` y `returnEvents[].category`, no textos libres de comentarios o auditoría. La reversión conserva cambios ajenos y se detiene ante conflictos en eventos migrados.
- El usuario aprobó ampliar la administración con permisos por acción conservando los permisos actuales; aún está pendiente diseñar e implementar esa ampliación para las siguientes fases.
- **Confirmado:** en 4.4 quien devuelve al aprobador de pago es Tesorería.
- **Pendiente de revisión y eventual confirmación:** comprobar si el modelo de lotes existente cubre 4.5 y proponer ajustes si no es suficiente; no se ha supuesto que necesite reemplazarse.
- **Pendiente de propuesta y confirmación:** mecanismo de generación de PDF de manuales desde Markdown para 6.1.
- Antes de cada nueva fase, notificar al usuario y esperar su autorización. No se ha hecho push ni despliegue de esta fase.

## Aplicación de la migración

No ejecutar sin autorización, respaldo y verificación previa de la base y del historial de migraciones. `pnpm db:migrate` aplica **todas** las migraciones pendientes, no solo la 0010; el historial puede diferir en bases creadas manualmente. Consultar las instrucciones de aplicación y reversión de la sección «Base de datos» de `README.md`.
