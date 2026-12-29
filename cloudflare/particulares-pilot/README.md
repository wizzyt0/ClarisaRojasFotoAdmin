# Piloto de archivos de Particulares

Worker de prueba independiente del Worker escolar. No tiene configuracion de
despliegue, no usa Supabase ni Stripe y no debe exponerse publicamente. El token
local es desechable y este piloto no sustituye la autorizacion por cliente.

```sh
node cloudflare/particulares-pilot/test-worker.mjs
```

El programa arranca el entorno oficial de Workers en localhost y lo cierra al
terminar, incluso si una comprobacion falla. Usa una vinculacion R2 emulada y
un sustituto local de la operacion de marca de agua, ya que el simulador de
Cloudflare Images no reproduce `draw`. El modo real carga `worker.mjs`
directamente, sin el sustituto.

Para comprobar tambien archivos en R2 real, usa `--r2-test` con las variables R2
de prueba cargadas de forma privada y el perfil `clarisa-r2-test`. Solo se admite
`clarisa-fotos-test`. La prueba usa un prefijo unico, vuelve a leer y compara sus
bytes y borra ese prefijo al terminar. No crea objetos publicos ni toca el bucket
escolar. `CLARISA_WORKER_PILOT_ARTIFACT` puede indicar una ruta local nueva para
conservar el ZIP ficticio sin sobrescribir archivos.

Para ejecutar Images real, confirma primero la cuota incluida de Images y R2.
Autentica Wrangler en la cuenta del bucket de pruebas y define
`CLOUDFLARE_ACCOUNT_ID`, `CLARISA_WRANGLER_MODULE` (ruta al modulo de Wrangler)
y `CLARISA_IMAGES_QUOTA_VERIFIED=yes`. Ejecuta la misma prueba con
`--r2-test --images-real`. Solo Images usa una conexion remota temporal de
Wrangler; el Worker corre en localhost y obtiene las muestras de R2 privado
por lectura autenticada. No configura dominio publico ni despliega el Worker.

Se comprueba por pixeles que la marca quede incrustada en ambas tallas y se
verifica la integridad y el contenido exacto del ZIP. La descarga usa un flujo
de datos y contiene solo los JPG editados, no originales ni pruebas.

## Panel y pagos de prueba

`integration-worker.mjs` agrega la validacion de sesion del personal contra
Supabase Auth, el procesado de miniaturas y vistas previas con Images, y la entrada
del webhook de Stripe de prueba. Las rutas internas no se entregan al navegador.
El Worker verifica la firma sobre el cuerpo original. El servidor del piloto
vuelve a verificarla y consulta la sesion en Stripe antes de persistir cambios.

`sh private-gallery-demo/test-https-staging.sh --worker` prueba el panel existente
en Chrome con Supabase Auth y PostgreSQL locales, R2 privado e Images reales, y
Stripe Sandbox por CLI. Usa los binarios y variables del piloto HTTPS existente,
la sesion de Wrangler y la cuota verificada descritas arriba.

Ese modo anterior aun usa el servidor Node para sesiones, pedidos y ZIP.

## Particulares sin el servidor del piloto

`gallery-worker.mjs` procesa peticiones del panel y de la galeria, consulta
Supabase Auth para abrir la sesion del personal, verifica eventos y objetos de
Stripe y descarga los JPG o transmite un ZIP desde el R2 privado. El archivo
`sql/particulares-worker-preview.sql` contiene la RPC restringida y las tablas
de la galeria, del acceso y de las sesiones. Los pedidos se guardan junto a la
revision de la galeria para que un pago o reembolso y su efecto sobre las
selecciones se escriban juntos. PostgreSQL guarda hashes de sesiones y bcrypt
de las contrasenas. No copia clientes, trabajos, roles ni abonos.

`sh private-gallery-demo/test-https-staging.sh --worker-native` usa HTTPS local,
GoTrue y PostgreSQL aislados, el Worker en workerd, Images y R2 reales, y Stripe
Sandbox. El servidor de la prueba sirve el panel y reenvia solicitudes; no
decide permisos de la galeria, saldos, estados ni ZIP. El adaptador de Supabase
local solo ejecuta la misma RPC SQL. No se crean rutas publicas ni se migran
datos de produccion para la prueba.

## Produccion compartida con Escuelas

Usar `gallery-production.mjs` y la configuracion de ejemplo contigua. En
Supabase, revisar primero que existan las tablas compartidas y que `pgcrypto`
este en `extensions`. Aplicar `particulares-worker-preview.sql` para crear el
esquema privado y `particulares-worker-runtime-role.sql` para conceder solo
ejecucion a la identidad de Particulares. El segundo archivo falla si la
identidad puede acceder directamente a tablas o si los roles de la API pueden
llamar la funcion nueva. Ninguna migracion cambia tablas ni politicas de
Escuelas. No conceder acceso al rol de Muse ni a `service_role`.

Configurar el acceso PostgreSQL de la identidad dedicada con una contrasena
privada y un Hyperdrive exclusivo **sin cache**. El Worker usa Supabase Auth
con la clave publica y nunca necesita `SUPABASE_SERVICE_ROLE_KEY`. Crear el
directorio de assets con solo `index.html`, `app.js` y `styles.css`; sembrar
`<MEDIA_PREFIX>/marca.png` en un bucket privado exclusivo de Particulares.
Verificar el limite de CPU y las descargas ZIP de galeria grande en Cloudflare.

`node cloudflare/particulares-pilot/test-hosted-lock.mjs` comprueba en Chrome que
el Worker puede leer los controles de Supabase mediante el Hyperdrive indicado
en `CLARISA_HYPERDRIVE_ID`. Requiere el ID de cuenta de Cloudflare, la ruta a
Wrangler en `CLARISA_WRANGLER_MODULE` y `CHROME_PATH`. No publica el Worker,
no abre las compras y solo hace una lectura. La prueba completa de clientes
se mantiene en la base aislada para no insertar pedidos ficticios en produccion.

Los dos controles empiezan bloqueados en SQL; no bloquean el webhook. Mantener
`privateGalleryEnabled` apagado hasta validar acceso, revocacion y descarga
en el destino. El origen HTTPS de la galeria debe compartir sitio con el panel
para no depender de cookies de terceros. Si se prueba Stripe, hacerlo solo con
claves y webhook de prueba en una vista restringida a personal; dejar las
compras bloqueadas para clientes. No migrar registros ficticios del piloto.

Muse no cambia de conector ni de credenciales. Si hace falta verificar que
sigue operativo, usar su ruta de lectura existente; no autorizarlo para
pedidos, credenciales, sesiones ni descargas de Particulares.
