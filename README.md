# Photo Admin Simple

Aplicación web interna para administrar un negocio de fotografía. Es simple, estática y sin frameworks: HTML5, CSS3, JavaScript puro con ES Modules, Supabase como base de datos y Supabase Auth para el administrador.

## Funciones incluidas

- Login de administrador con Supabase Auth.
- Clientes de sesiones de fotos y graduaciones escolares.
- Perfiles escolares con contacto, maestra, directora, curso, estudiantes y seguimiento anual.
- Catálogo de paquetes.
- Imágenes de paquetes para que la maestra vea qué incluye cada opción.
- Catálogo de diplomas con previews seleccionables.
- Trabajos con estados, paquetes, cantidad, precio, fecha de entrega y token de aprobación.
- Piezas de impresión por trabajo escolar: galería, diploma, carpeta, foto grupal y paquete de fotos.
- Abonos manuales, sin métodos de pago.
- Cálculo de abonado, pendiente y sobreabono.
- Links compartidos de Google Photos.
- Links seguros de Cloudflare R2 para previews de maestra y archivos de imprenta.
- Mensajes de WhatsApp con `wa.me`, sin enviar automáticamente.
- Página pública `approval.html?token=...` para aprobar impresión.
- Página pública `approval.html?item_token=...` para aprobar o pedir cambios por pieza de impresión.
- Seguimiento anual de escuelas.
- Despliegue directo en Netlify.

## Funciones no incluidas

No usa Next.js, React, Vue, Angular, backend Node tradicional, pagos online, WhatsApp Business API, Google Photos API, dashboard de clientes ni cuentas para clientes.

## Autenticación y permisos

La aplicación requiere iniciar sesión (`AUTH_ENABLED = true`). Los roles se guardan en `staff_roles`: los propietarios acceden al panel administrativo y los editores solo a sus tareas asignadas. No habilite políticas de lectura o escritura anónima en las tablas operativas.

## Configurar Supabase

1. Cree un proyecto en Supabase.
2. Abra el SQL Editor.
3. Ejecute `sql/schema.sql`.
4. Ejecute `sql/policies.sql`.
5. Cree en Supabase Auth las cuentas de los propietarios que usarán el panel.
6. Ejecute `sql/staff-roles-rbac.sql` para asignar roles y restringir tablas operativas.
7. Ejecute `sql/security-hardening-admin-only.sql` para retirar cualquier política anterior permisiva y aplicar acceso por rol.
8. Opcionalmente ejecute `sql/seed.sql` para datos demo en un proyecto de pruebas.

No use la service role key en el frontend. Solo use la URL del proyecto y la anon key.

## Mantener Supabase Free activo

Supabase puede pausar proyectos Free con poca actividad después de una semana. El Worker de Cloudflare incluye un cron que se ejecuta cada 8 horas y hace una lectura mínima a la tabla `clients`, sin crear ni modificar datos. Configure el Cron Trigger del Worker como `0 */8 * * *`. El Worker usa su secreto `SUPABASE_SERVICE_ROLE_KEY`, que debe permanecer solo en Cloudflare y nunca en archivos del frontend.

## Configurar la app

Edite `js/config.js`:

```js
export const SUPABASE_URL = "https://su-proyecto.supabase.co";
export const SUPABASE_ANON_KEY = "su-anon-key";
```

En producción cambie `APP_CONFIG.appUrl` por su URL de Netlify, por ejemplo:

```js
appUrl: "https://mi-foto-admin.netlify.app"
```

También puede cambiar:

- `currency`: moneda, por defecto `MXN`.
- `locale`: formato regional, por defecto `es-MX`.
- `defaultCountryCode`: código para WhatsApp, por defecto `52` para México.
- `businessName`: nombre usado en mensajes de seguimiento.
- `facebookUrl` e `instagramUrl`: redes sociales incluidas en mensajes de seguimiento escolar.

## Probar localmente

Abra la carpeta `photo-admin-simple` con Live Server o use un servidor estático:

```bash
python3 -m http.server 5500
```

Luego entre a:

```text
http://localhost:5500/index.html
```

Configure Supabase Auth Redirect URLs:

- `http://localhost:5500`
- `http://localhost:5500/index.html`
- `https://tu-sitio.netlify.app`
- `https://tu-sitio.netlify.app/index.html`

## Uso básico

1. Inicie sesión en `index.html`.
2. Cree paquetes en `packages.html`.
3. Cree clientes en `clients.html`.
4. Para escuelas, seleccione “Graduación escolar” y complete escuela, contacto, maestra, directora y seguimiento.
5. Cree trabajos en `jobs.html`.
6. Abra el detalle del trabajo.
7. Registre abonos en la sección “Abonos”.
8. Agregue links compartidos de Google Photos en “Galerías”.
9. Genere el mensaje de WhatsApp.
10. Copie o abra WhatsApp y envíe manualmente.
11. Copie el link público de aprobación y compártalo si lo necesita.
12. El cliente abre `approval.html?token=...`, revisa, acepta condiciones y autoriza impresión.

## Aprobación pública

La página pública usa funciones RPC seguras:

- `get_public_approval_by_token(token)`
- `approve_job_by_token(token, approval_name)`

La aprobación guarda:

- `approved_at`
- `approval_name`
- `approval_terms_accepted = true`
- `status = APPROVED_FOR_PRINT`

Texto obligatorio mostrado al cliente:

> Una vez autorizado este trabajo para impresión, cualquier cambio adicional solicitado después de la aprobación tendrá un costo extra.

## Google Photos

No hay integración con Google Photos API. El administrador pega manualmente links compartidos. El frontend valida que el dominio parezca de Google Photos:

- `photos.app.goo.gl`
- `photos.google.com`

## Cloudflare R2

La app puede registrar archivos guardados en un bucket privado de Cloudflare R2 y generar links seguros:

- Preview para maestra: `https://clarisa-r2-share.mudjkdriver.workers.dev/preview?token=...`
- Descarga para imprenta: `https://clarisa-r2-share.mudjkdriver.workers.dev/download?token=...`

Ejecute `sql/r2-storage-links.sql` en Supabase para crear las tablas `job_files` y `file_share_links`.
Ejecute también `sql/print-items-workflow.sql` para las aprobaciones por pieza y `sql/catalog-previews.sql` para los catálogos de paquetes y diplomas. Después de `staff-roles-rbac.sql` y `print-items-workflow.sql`, ejecute `sql/token-link-read-only-locks.sql`: conserva los links de maestras para consulta, bloquea en servidor cambios a selecciones o aprobaciones ya confirmadas y configura una expiración de ocho meses. Los links existentes sin fecha reciben ocho meses desde que se aplica la migración; los que ya tienen una fecha conservan esa fecha. Al generar o reenviar un link vencido, se crea un token nuevo con ocho meses de vigencia.

El frontend nunca guarda llaves secretas de Cloudflare R2. La entrega de archivos se hace con un Cloudflare Worker en `cloudflare/r2-share-worker.js`.

Para publicar las miniaturas del catalogo de paquetes, despliegue primero `clarisa-r2-share` con el binding **Images** llamado `IMAGES` (ver `cloudflare/wrangler.toml.example` o agregarlo en el panel del Worker). El `cloudflare/wrangler.toml` de este repo corresponde a otro Worker, `clarisa-assistant-api`; no lo use para este despliegue. Publique luego el frontend. Las fotos existentes no necesitan volver a subirse: la ruta privada genera WebP desde R2. Si falta el binding o una transformacion falla, el catalogo indica que no hay vista previa y permite abrir el original bajo los permisos existentes.

## Pedidos y finanzas (solo administradores)

Ejecute `sql/admin-purchasing-finance.sql` después de `sql/staff-roles-rbac.sql`, `sql/catalog-previews.sql` y `sql/print-items-workflow.sql`. La página `purchasing.html` está restringida al rol `owner` y sus tablas tienen políticas RLS propias: los editores no pueden consultar ni modificar costos, órdenes o gastos.

- En “Costos y materiales”, registre los costos de bastidores 8x12 y 8x10, impresiones, fotos infantiles, carpetas y opalinas. Para una carpeta, relacione el costo con su diseño del catálogo. Configure cuántas unidades de consumo rinde cada unidad de compra; por ejemplo, diplomas por hoja de opalina.
- Configure las recetas de materiales por paquete, usando unidades de consumo. El cálculo multiplica la receta por la cantidad de paquetes de cada grupo y descuenta las existencias capturadas.
- En cada trabajo escolar, prepare un borrador de carpetas. Agrupa por diseño elegido, muestra el desglose de maestra/grupo y permite ajustar la cantidad de cada grupo antes de marcar el pedido enviado. El cálculo inicial asume una carpeta por paquete, para que usted lo revise y ajuste.
- Marque los pedidos como enviados y recibidos. Registre el importe efectivamente pagado desde el pedido para vincularlo al historial de gastos.
- “Gastos reales” muestra venta, abonos, saldo por cobrar, gastos y venta menos gastos por trabajo. Las estimaciones no se contabilizan como gastos hasta registrar el pago real.

No se precargan costos, inventario ni rendimiento de opalina: esos valores dependen de sus proveedores y deben configurarse antes de confiar en las cantidades sugeridas.

Desde el detalle de un trabajo puede arrastrar archivos al panel para subirlos directamente a R2. La subida pasa por el Worker y requiere sesión de administrador.

## Flujo de impresión escolar

1. En `packages.html`, cree los paquetes y suba imágenes de preview para cada paquete.
2. En `diplomas.html`, suba los diseños de diploma disponibles y marque su nivel: Preescolar/Kinder, Primaria o Secundaria.
3. En un trabajo escolar, abra el detalle y revise “Piezas de impresión”.
4. Para “Diploma”, use el botón “WhatsApp” para mandar el catálogo correspondiente al nivel de la escuela. Si la escuela es primaria, verá diplomas de primaria; si es preescolar/kinder, verá diplomas de kinder.
5. Para “Paquete de fotos”, use el botón “WhatsApp” para mandar el catálogo de paquetes disponibles.
6. La maestra selecciona la opción que le gusta, indica cuántos paquetes necesita y puede dejar observaciones.
7. El trabajo queda marcado como “Catálogo seleccionado”, muestra la selección en el detalle y actualiza paquete, cantidad y precio total automáticamente.
8. Con esa selección, prepare el archivo personalizado para la escuela y súbalo como preview de la pieza.
9. Use otra vez “WhatsApp” en esa pieza para mandar el preview final y pedir autorización de impresión.
10. Si aprueba, la pieza cambia a “Aprobada para imprimir”. Si pide cambios, aparece “Cambios solicitados” con sus observaciones.

Los archivos del catálogo se guardan separados en R2:

- `catalog/packages/...`
- `catalog/diplomas/...`

Los archivos de cada trabajo se guardan separados por pieza:

- `trabajos/{jobId}/{printItemId}/preview/...`
- `trabajos/{jobId}/{printItemId}/print/...`

Guía completa: `docs/r2-cloudflare-setup.md`.

## WhatsApp

No hay integración con WhatsApp Business API. La app genera un link `wa.me` con mensaje prellenado. El administrador revisa y envía manualmente desde WhatsApp. Cada mensaje generado se guarda en `message_logs`.

## Abonos

No existen métodos de pago. Use solo:

- Abono
- Monto abonado
- Fecha del abono
- Nota

El saldo pendiente no se guarda manualmente. Se calcula con el precio del trabajo menos la suma de abonos.

## Desplegar en Netlify

Opción 1:

1. Entre a Netlify.
2. Arrastre la carpeta `photo-admin-simple`.
3. Configure `APP_CONFIG.appUrl` con la URL final.

Opción 2:

1. Suba el proyecto a GitHub.
2. Conecte el repositorio en Netlify.
3. No necesita build command.
4. El publish directory es `.`.

El archivo `netlify.toml` ya contiene:

```toml
[build]
  publish = "."
```

## Dominio propio

En Netlify, abra Domain management, agregue el dominio y siga las instrucciones DNS. Después agregue las nuevas URLs como Redirect URLs en Supabase Auth y actualice `APP_CONFIG.appUrl`.

## Backup de Supabase

Use las copias automáticas del panel de Supabase si su plan las incluye. También puede exportar datos desde Table Editor o usar `pg_dump` si trabaja con la conexión PostgreSQL.

## Datos demo

`sql/seed.sql` crea:

- Juan Pérez, cliente de sesión.
- Colegio Santa María, cliente escolar.
- Perfil escolar con Ana Rodríguez, Laura Gómez y Marta Fernández.
- Paquetes básicos y premium.
- Trabajos demo.
- Galerías demo.
- Abonos demo.

## Problemas comunes

### Vista de trabajo por grupos

El detalle del trabajo muestra un resumen financiero unico y un desplegable por maestra.
Dentro de cada grupo estan sus piezas, observaciones, archivos, asignaciones de editor y
acciones de WhatsApp. Navidad conserva solo su paquete y galerias por grupo.
Los abonos se pueden registrar desde el grupo (preseleccionado) o desde el historial de abonos
para movimientos generales. Las herramientas generales, enlaces antiguos y archivos sin
grupo siguen disponibles al final, cerrados por defecto. No se elimina ningun dato.

Este cambio de presentacion no requiere SQL nuevo ni cambios al Worker. Publique
`job-detail.html`, `js/job-detail.js` y `css/job-workflow.css` juntos mediante el despliegue
habitual de cPanel. La migracion previa de paquetes/historial sigue siendo necesaria si
aun no la aplico.

Prueba de interfaz con datos ficticios: `npm ci`, `npx playwright-core install chromium`,
`npm run test:ui`. Tambien puede usar Chrome instalado indicando `CHROME_PATH`.
No utiliza credenciales ni modifica Supabase. Las capturas de prueba se generan en `/tmp`.

### Paquetes por nivel e historial de actividad

Para activar la separacion de paquetes de graduacion por nivel escolar y el historial privado,
siga [la guia de actualizacion](docs/paquetes-niveles-actividad.md). Esta actualizacion requiere
ejecutar `sql/package-levels-activity.sql` antes de publicar los archivos del panel.
Los paquetes antiguos quedan sin nivel hasta clasificarlos; no se cambian automaticamente
las selecciones existentes. No vuelva a ejecutar los SQL antiguos de roles o catalogos.

Las pruebas se ejecutan con Node 22: `npm ci`, `npm run verify` y `npm test`.
Utilizan una base PostgreSQL temporal, nunca la base de Supabase en produccion.

Para que la maestra vea dos precios y luego elija entre las presentaciones con sus imágenes,
aplique `sql/school-package-presentation-options.sql` después de las migraciones anteriores y siga
[la guía de selección de paquetes](docs/seleccion-paquete-formato.md). Graduación y fotografía de
recuerdo usan este flujo en todos los grupos escolares; Navidad conserva el paquete único.

Para mostrar diplomas y carpetas en una sola página pública por grupo, filtrados al nivel escolar,
aplique después `sql/combined-school-catalog.sql`. El enlace enviado desde cualquiera de esas dos
piezas abre el mismo catálogo y registra cada selección en su pieza correspondiente.

- “Debe iniciar sesión”: no hay sesión activa de Supabase Auth.
- “No se pudo cargar la información”: revise `SUPABASE_URL`, `SUPABASE_ANON_KEY`, RLS y que las tablas existan.
- “El link de aprobación no existe o expiró”: token incorrecto, revocado o expirado.
- WhatsApp no abre: revise que el teléfono tenga dígitos y código de país correcto.
- Google Photos no se guarda: el link debe usar `photos.app.goo.gl` o `photos.google.com`.
- La aprobación pública falla: confirme que ejecutó `sql/policies.sql` y que las funciones RPC tienen permisos para `anon`.
