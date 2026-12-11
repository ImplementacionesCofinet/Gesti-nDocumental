# Gestión documental de facturas

Aplicación interna desplegable en Vercel, con PostgreSQL administrado por Neon, autenticación Microsoft Entra ID y documentos privados en SharePoint mediante Microsoft Graph.

## Requisitos

- Node.js 22 o posterior
- pnpm 11.25.0
- Proyecto Vercel conectado al repositorio
- Base de datos Neon
- Aplicación registrada en Microsoft Entra ID
- Sitio y biblioteca privada de SharePoint

## Configuración

Copia `.env.example` a `.env.local` para desarrollo. En Vercel configura las mismas variables en Project Settings > Environment Variables; no subas `.env.local` ni secretos al repositorio.

- `DATABASE_URL`: cadena pooled de Neon para la aplicación.
- `AUTH_SECRET`: secreto aleatorio de Auth.js; genera uno con `openssl rand -base64 32`.
- `AUTH_MICROSOFT_ENTRA_ID_ID`, `AUTH_MICROSOFT_ENTRA_ID_SECRET`, `AUTH_MICROSOFT_ENTRA_ID_ISSUER`: credenciales y tenant de la aplicación Entra.
- `CRON_SECRET`: secreto aleatorio compartido con Vercel Cron para la sincronización programada.
- `APP_ADMIN_EMAIL`: cuenta administradora principal, fija y protegida. Valor de producción: `automatizaciones.cofinet@cofinet.com.au`.
- `APP_ROLE_ASSIGNMENTS`: asignaciones JSON de respaldo/compatibilidad. Las altas y cambios operativos se administran desde Usuarios y roles; quien tenga varios puede cambiar el rol activo desde la barra superior.
- `APP_USER_PROFILES`: JSON opcional por email con `area` y `costCenter`.
- `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET`: identidad de aplicación usada por Microsoft Graph para correo y SharePoint.
- `INVOICE_MAILBOX_ADDRESS`: buzón compartido de facturas; no hay un valor por defecto.
- `INVOICE_MAILBOX_START_DATE`: fecha mínima para sincronizar correos y mostrar facturas. Valor inicial: `2026-12-01`.
- `SHAREPOINT_SITE_ID`: ID del sitio; la app resuelve la biblioteca predeterminada automáticamente.
- `SHAREPOINT_DRIVE_ID`: opcional; configura un drive específico si el sitio tiene más de una biblioteca.
- `SHAREPOINT_DOCUMENT_FOLDER`: ruta base dentro de la biblioteca, por ejemplo `Facturas recibidas` o `Aprobaciones de facturas 2 (EN DESARROLLO)/Facturas recibidas`. La app crea las carpetas que falten.

En Entra registra la URL de callback `https://<dominio-vercel>/api/auth/callback/microsoft-entra-id`. Concede consentimiento de administrador para Microsoft Graph `Mail.Read` (Application) y `Sites.Selected` (Application). TI debe otorgar a la aplicación acceso `write` solo al sitio documental destinado al aplicativo. Restringe también el permiso de correo a `INVOICE_MAILBOX_ADDRESS` mediante Exchange Application RBAC; no dejes `Mail.Read` con alcance a todos los buzones. No concedas `Sites.ReadWrite.All` si `Sites.Selected` es suficiente.

Crea en SharePoint una biblioteca privada con retención, auditoría y respaldo según la política corporativa. Los archivos se guardan bajo `invoices/<invoice-id>/`; el backend los transmite, no genera enlaces anónimos. Las cargas de soporte, certificados y comprobantes aceptan PDF, PNG o JPEG hasta 4 MiB, límite deliberado bajo el máximo de body de una función Vercel.

## Roles

Ejemplo para `APP_ROLE_ASSIGNMENTS`:

```json
{"radicador@empresa.com":"Radicador","aprobador@empresa.com":"Aprobador","analista.contable@empresa.com":["Contabilidad","Legalizaciones"]}
```

Ejemplo para `APP_USER_PROFILES`:

```json
{"aprobador@empresa.com":{"area":"Compras","costCenter":"Centro de costos 3"}}
```

Los roles permitidos son `Administrador`, `Radicador`, `Aprobador`, `Contabilidad`, `Consulta global`, `Aprobación de pago`, `Preparación de pago`, `Rechazos DIAN manuales`, `Tesorería` y `Legalizaciones`. El Radicador asigna cada factura a un área y puede elegir opcionalmente a un Aprobador de esa área. Si no elige uno, todos los Aprobadores activos configurados para el área reciben notificación interna y correo, y comparten la tarea. La primera decisión válida mueve la factura una sola vez y la retira de la bandeja del grupo. Configura el área de cada Aprobador desde **Usuarios y roles**. Consulta global puede ver documentos en todas las bandejas y abrir sus soportes; su única acción de workflow es aprobar pagos preparados desde Aprobación de pago. Contabilidad, Aprobación de pago, Preparación de pago y Tesorería tienen acceso de solo lectura al archivo global; cada Aprobador puede consultar las facturas archivadas que aprobó y fueron pagadas, y descargar su comprobante. Después de la causación, Contabilidad envía el documento a Preparación de pago. Preparación de pago selecciona documentos, registra el lote y la fecha, y los envía a Aprobación de pago. Allí se aprueba el pago o se deja en espera; solo los pagos aprobados pasan a Tesorería, que conserva el cierre con comprobante y archivo. Para enviar una factura a rechazo manual, el Aprobador debe adjuntar la nota crédito en PDF; el rol de Rechazos DIAN manuales adjunta luego el certificado de rechazo para archivar. Los gastos enviados a Legalizaciones siguen por fuera del circuito de pagos. Los usuarios, roles múltiples y estado activo/inactivo se guardan en PostgreSQL y se administran desde **Usuarios y roles**, opción disponible solo para la cuenta administradora fija. La migración `0003_curvy_cargill.sql` crea la tabla y deja inicializados a `automatizaciones.cofinet@cofinet.com.au` como administrador y a `juan.garcia@cofinet.com.au` con Contabilidad y Legalizaciones. Las API verifican la sesión y la asignación del rol activo.

## Base de datos

La migración PostgreSQL inicial y el cambio incremental se encuentran en `drizzle/postgres/`. Tras crear Neon, configura `DATABASE_URL` y aplica las migraciones una sola vez:

```sh
pnpm install --frozen-lockfile
pnpm db:migrate
```

En la base de producción existente, cuyo esquema inicial se creó manualmente, no ejecutes de nuevo las migraciones `0000` a `0002`. Aplica únicamente `drizzle/postgres/0003_curvy_cargill.sql` desde Neon SQL Editor antes de desplegar esta versión; crea `app_users` e inicializa las cuentas administradoras/operativas acordadas.

Para una base que ya tiene aplicadas las migraciones hasta `0005_vengeful_midnight.sql`, aplica en orden las migraciones `0006_last_vengeance.sql` a `0009_condemned_banshee.sql` desde Neon SQL Editor. Estas crean el registro persistente de lotes y sus documentos asociados.

La migración `0010_rename_return_category.sql` actualiza el motivo histórico «Mala asignación» a «Área no corresponde» y guarda los estados originales afectados en `migration_0010_return_category_backup`. Antes de aplicarla, respalda la base y pausa las escrituras; si se ejecuta manualmente, ejecuta el archivo completo en una sola transacción. No la ejecutes por segunda vez sobre una base ya migrada.

Para revertirla, pausa la aplicación y ejecuta completo `drizzle/rollback/0010_rename_return_category.sql` como una sola sesión. La reversión conserva otros cambios y eventos añadidos, pero se detiene si alguno de los eventos o categorías migrados fue modificado o desplazado; en ese caso, revisa el conflicto y el respaldo antes de proceder. Si la migración se aplicó mediante Drizzle, también debe ajustarse el registro de migraciones de Drizzle de forma controlada antes de volver a aplicarla; el SQL de reversión no lo modifica.

No ejecutes migraciones automáticamente en cada build de Vercel. El esquema actual persiste las facturas, referencias a archivos, idempotencia de ingesta e información de workflow. No hay un proceso automático de importación desde una base D1 anterior; antes del corte, valida si existen datos que deban migrarse.

## Desarrollo y despliegue

```sh
pnpm install --frozen-lockfile
pnpm dev
```

En Vercel configura Node.js 22, usa `pnpm install --frozen-lockfile` como instalación y `pnpm build` como build. Revisión de despliegue: 2026-12-01. Ejecuta antes de publicar:

```sh
pnpm exec tsc --noEmit
pnpm run lint
pnpm build
```

El proyecto no se ha publicado desde este workspace: faltan la cuenta/proyecto de Vercel, Neon, el tenant Entra, el sitio SharePoint y sus secretos. `.env.example` contiene solo nombres y valores de muestra, nunca credenciales reales.

## Límites funcionales conocidos

- La conciliación del Excel DIAN está disponible. La consulta oficial de XML por CUFE y la radicación automática DIAN permanecen deshabilitadas hasta contar con integración y autorización oficial; no se simulan en producción.
- Las trazas principales de movimiento se generan en servidor. El modelo corporativo completo descrito en `../Modelo_Datos_TI.md` todavía requiere tablas normalizadas para visitas/eventos, comentarios, pagos, causaciones y retención de auditoría.
- Configura backups de Neon y retención/versionado de SharePoint desde los servicios administrados; no se crean automáticamente con el despliegue.
