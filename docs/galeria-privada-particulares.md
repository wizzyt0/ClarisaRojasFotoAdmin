# Galeria privada de particulares: integracion local

Desde la raiz del panel, inicia el piloto con PostgreSQL local (PGlite):

```sh
CLARISA_LOCAL_GALLERY_DB_DIR="$HOME/.clarisa-gallery-pilot-db" \
  node private-gallery-demo/panel-server.mjs --database-fixtures
```

Abre `http://127.0.0.1:3423/`, ve a **Trabajos > Abrir > Galeria privada**.
La opcion aparece solo para la cuenta propietaria y para trabajos de particulares.
El propietario y los datos son ficticios. El panel lee `jobs`, `clients` y
`deposits` del esquema original en una base local separada. La galeria y los pedidos
referencian `jobs.id`; el acceso del cliente referencia `clients.id`. No se duplican
las fichas ni los abonos. El esquema privado `private_gallery_pilot` guarda los cambios
de galeria, pedidos y accesos en una transaccion. No se instala ese esquema en el
Supabase publicado. La autenticacion del personal en este modo es ficticia.

`--fixtures` conserva la demo sin base de datos. Sin esas opciones se conserva el
flujo anterior de Supabase Auth local, que no usa el almacenamiento de este piloto.

## Supabase Auth local para personal

`--database-auth` usa el mismo almacenamiento PostgreSQL del piloto con un servicio
GoTrue local en `CLARISA_PILOT_GOTRUE_ORIGIN`. Vincula los UUID de las cuentas de
prueba a `private_gallery_pilot.staff_roles` (`owner` o `editor`). El rol se
comprueba en el servidor y solo `owner` puede gestionar una galeria. La clave
administrativa de Auth no se entrega al navegador. Los clientes conservan su acceso
temporal por trabajo y no necesitan una cuenta del personal.

`node private-gallery-demo/test-auth-pilot.mjs --headed` inicia Auth y PostgreSQL
descartables, crea cuentas ficticias y verifica los roles y el aislamiento en Chrome.
Requiere las rutas `CLARISA_PILOT_GOTRUE_BIN`, `CLARISA_PILOT_GOTRUE_MIGRATIONS` y
`CLARISA_PILOT_POSTGRES_BIN`, y opcionalmente `CHROME_PATH`. No usa Stripe ni R2.
Con `--integrated` y las variables privadas de Stripe y R2 de prueba, el mismo
comando escucha webhooks localmente con Stripe CLI. Prueba pago, reinicio, reenvio,
entrega, reembolso y descargas en el mismo panel autenticado. Requiere `stripe`,
AWS CLI y el perfil `clarisa-r2-test`.
Agrega `--controls` junto con `--integrated` para probar los controles de pausa y
bloqueo mientras Stripe sigue entregando avisos de pago y reembolso.

El servidor valida la sesion del personal, el rol propietario y el tipo del trabajo.
El cliente tiene su propia sesion, vinculada al `client_id` del trabajo. Revocar
invalida tanto las credenciales como las sesiones del cliente. Los JPG subidos
se separan en `original`, `thumb`, `preview` y `edited`; el servidor incrusta la
marca en `thumb` y `preview`. El original no tiene una ruta de descarga en el portal.
Una entrega exige un archivo editado por cada foto confirmada.

## Configuracion privada opcional

Crea un archivo de variables fuera del repositorio, legible solo por tu usuario,
y carga variables con `node --env-file=/ruta/privada/clarisa-gallery.env
private-gallery-demo/panel-server.mjs --database-fixtures`. No pongas las claves en el
codigo, el chat, `public_html` ni Git.

| Integracion | Variables y requisitos |
| --- | --- |
| PostgreSQL piloto | `CLARISA_LOCAL_GALLERY_DB_DIR` fuera del repositorio. Un solo proceso por directorio. |
| Supabase local | `CLARISA_LOCAL_SUPABASE_URL` y `CLARISA_LOCAL_SUPABASE_ANON_KEY`. Carga el esquema existente y clientes/trabajos ficticios en la instancia local. |
| R2 de pruebas | AWS CLI, `CLARISA_TEST_R2_ENDPOINT`, `CLARISA_TEST_R2_BUCKET` con nombre `clarisa-*-test` y un `AWS_PROFILE` con acceso de lectura/escritura limitado a ese bucket. Desactiva `r2.dev` y no adjuntes un dominio publico. |
| Stripe Sandbox | `STRIPE_TEST_SECRET_KEY` y `STRIPE_TEST_PUBLISHABLE_KEY`, ambas de la misma sandbox. El servidor rechaza claves live. Los importes de 1, 5, 10 y 20 son ficticios: 15, 50, 90 y 160 MXN. |
| Webhook local | `STRIPE_TEST_WEBHOOK_SECRET` de `stripe listen --events checkout.session.completed,refund.created,refund.updated --forward-to http://127.0.0.1:3423/api/stripe-webhook`. No requiere publicar un endpoint. |

Sin R2 se usa almacenamiento privado local. Sin Stripe se usa un simulador que
solo la administradora puede confirmar. Los registros y el prefijo privado de los
archivos se conservan al reiniciar con el mismo directorio PostgreSQL; las sesiones
web no. El generador local de imagenes requiere Swift/AppKit (macOS). No se modifica
el despliegue de cPanel.

`node private-gallery-demo/test-panel.mjs --database` prueba el panel con una base
descartable. Antes de produccion hay que verificar esta persistencia y los permisos
en el entorno de destino, definir cuotas y reemplazar el
procesador local de imagenes por uno compatible con el servidor de destino.
