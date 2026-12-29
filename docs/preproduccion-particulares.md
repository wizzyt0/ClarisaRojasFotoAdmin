# Preproduccion aislada de Particulares

Este perfil funciona en localhost y no se copia con el despliegue actual de cPanel.
No admite pagos reales, la base o el bucket de produccion ni el panel escolar.

## Repetir la prueba completa

1. Instala Node 24, PostgreSQL 17, GoTrue, Chrome, `zip`/`unzip`, AWS CLI y Stripe CLI.
   Usa `npm ci` con el archivo de versiones fijadas. No hace falta Swift/AppKit en
   este perfil. El SDK de Supabase se empaqueta y se sirve desde el mismo panel.
2. Guarda `CLARISA_PILOT_GOTRUE_BIN`, `CLARISA_PILOT_GOTRUE_MIGRATIONS`,
   `CLARISA_PILOT_POSTGRES_BIN` y, si corresponde, `CHROME_PATH` en un archivo
   privado. Prepara `CLARISA_TEST_R2_ENDPOINT`, `CLARISA_TEST_R2_BUCKET=clarisa-fotos-test`,
   `AWS_PROFILE=clarisa-r2-test` y las dos claves de Stripe de prueba. No pongas
   credenciales de AWS globales en ese proceso. No reutilices las de produccion.
3. Desde la raiz, ejecuta con las variables privadas ya cargadas:

   ```sh
   node private-gallery-demo/test-auth-pilot.mjs --headed --integrated --controls --staging
   ```

La prueba arranca instancias temporales de GoTrue y PostgreSQL, crea cuentas y
trabajos ficticios y usa Stripe CLI para reenviar los webhooks solo a localhost.
Prueba el editor y dos clientes, compra, reinicio, reenvio, entrega, bloqueo,
reembolso, revocacion y restauracion de un respaldo. La base temporal se elimina
al terminar; los archivos ficticios quedan bajo un prefijo separado en R2.

## Variante HTTPS local y monitoreo

Con las mismas variables (y OpenSSL disponible), ejecuta:

```sh
sh private-gallery-demo/test-https-staging.sh --headed
```

Genera un certificado de prueba solo para `127.0.0.1`; Chrome confia unicamente en
la clave publica de ese certificado para esta prueba. La llave temporal se elimina,
no se instala una autoridad en el sistema y no se abre un tunel publico. Para
operar `staging-server.mjs` con HTTPS local, configura `CLARISA_STAGING_TLS_CERT` y
`CLARISA_STAGING_TLS_KEY` como rutas privadas absolutas.

- `GET /health/live`: el proceso responde; no requiere sesion.
- `GET /health/ready`: comprueba PostgreSQL y Auth. La pausa de compras y el
  bloqueo de galeria aparecen como estados separados; no simulan una caida del webhook.
- Los avisos de Stripe registran tipo permitido, fecha y estado HTTP, incluso
  firmas invalidas. No registran credenciales, cuerpos, identificadores ni datos
  de clientes. En el alojamiento de pruebas hay que conectar estos registros a
  alertas externas y revisar entregas fallidas tambien en Stripe.

## Operar un piloto local temporal

El servidor `private-gallery-demo/staging-server.mjs` exige una base PostgreSQL
local llamada `clarisa_particulares_staging`, preparada con el esquema base y
`sql/private-gallery-pilot.sql`. La cuenta de ejecucion solo debe leer las vistas
`particular_*` y los roles, y escribir las tablas privadas de galeria, pedidos y
accesos. Usa una identidad separada para migraciones. El servidor toma un bloqueo
de PostgreSQL para impedir dos procesos escritores sobre la misma base.

Configura `CLARISA_STAGING_POSTGRES_URL`, `CLARISA_STAGING_DATA_DIR`,
`CLARISA_PILOT_GOTRUE_ORIGIN`, `CLARISA_LOCAL_GALLERY_CONTROLS_FILE` y
`STRIPE_TEST_WEBHOOK_SECRET`, ademas de R2 y Stripe de prueba. Las rutas de datos y
controles deben ser absolutas y privadas. Conserva el mismo directorio de datos
despues de un reinicio para conservar el prefijo de R2. Si el archivo de controles
falta o es invalido, el portal y las compras quedan cerrados y los webhooks siguen
habilitados. Usa el [plan de apagado](lanzamiento-particulares.md).

## Puertas antes de produccion

| Area | Verificado localmente | Pendiente antes de publicar |
| --- | --- | --- |
| Entorno | PostgreSQL real, migracion separada y restauracion de respaldo. | Proveer alojamiento de pruebas y un proyecto Supabase aislado. Verificar red, TLS, restricciones de acceso a la base y restauracion en el destino. |
| Auth | GoTrue real local; solo `owner` gestiona; clientes aislados; sesiones expiran y se revocan. | Validar Supabase gestionado, MFA para el personal, cookies `Secure` bajo HTTPS, limites de intentos y alertas. No exponer el servidor local como si fuera el de produccion. |
| Datos y descargas | Motor de imagenes portable, R2 de prueba privado y enlaces retirados al bloquear o reembolsar. | Crear bucket propio de Particulares para produccion, controlar cuotas, expiracion, respaldos y acceso anonimo en el destino, y medir descargas grandes. |
| Pagos | Stripe test con firma, importes de prueba, reenvios y reembolsos totales. | Aprobar precios reales y politicas. Revisar Stripe live y configurar un webhook nuevo separado; este perfil rechaza claves live. Probar alertas y conciliacion. |
| Operacion | Controles de pausa y bloqueo sin cortar webhooks; una sola instancia escritora. | Ensayar el cambio de configuracion, monitoreo, rotacion y retorno a la version anterior en el alojamiento real. No habilitar varias instancias con el modelo actual. |

Una auditoria de npm no cubre todo el entorno: repetirla en CI y revisar versiones
de Node, PostgreSQL, GoTrue, AWS CLI, el sistema y las bibliotecas nativas de
Sharp para la plataforma final. No modificar el despliegue escolar ni Muse para
integrar esta preproduccion.
