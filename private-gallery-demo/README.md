# Prueba local de galerias de particulares

Ejecuta `node private-gallery-demo/server.mjs` desde la raiz del panel y abre
`http://127.0.0.1:3417/` (o el `PORT` configurado). Requiere Node y `zip`. Solo
escucha en loopback. No se conecta a Supabase, Canva ni WhatsApp. Sin claves de
prueba no contacta Stripe. Sin archivo de estado los cambios se pierden al reiniciar.
No incluir en el despliegue: la entrada de administradora es solo para la demo.

1. Entra como administradora, selecciona el primer trabajo, elige cuantas fotos incluye
   y crea la galeria. Luego genera un acceso temporal.
   Copia el usuario y la contrasena mostrados, cierra sesion y entra como cliente.
   La clave temporal se usa una vez, vence en 24 horas y exige cambio antes de abrir
   la galeria. Emitir otro acceso conserva el usuario y revoca la clave y la sesion previa.
2. Selecciona una foto mas de las incluidas. La galeria sugiere un paquete extra y
   conserva las fotos seleccionadas al pedirlo o cancelarlo. Un pago pendiente no
   aumenta el cupo. Cancelar un paquete pendiente lo retira de la lista visible.
3. Cambia a administradora y simula la confirmacion. Vuelve al cliente y confirma
   tres fotos. La seleccion queda bloqueada hasta que el administrador la reabra.
4. Como administradora, publica la entrega ficticia. Como cliente, descarga una
   foto o el ZIP. Las pruebas ya no aparecen y su ruta rechaza el acceso del cliente.
5. Genera un acceso para el segundo trabajo. Con esa cuenta, abre `/?job=familiar`:
   el primer trabajo no abre.

`node private-gallery-demo/test.mjs` prueba los permisos HTTP, los cobros simulados,
el cupo, el retiro de pruebas y el ZIP. Las fotos de prueba son JPEG con la marca ya
incrustada. Las fotos finales son muestras sinteticas sin marca, no una edicion real.

## Stripe de prueba

Inicia la demo con `STRIPE_TEST_PUBLISHABLE_KEY` y `STRIPE_TEST_SECRET_KEY` cargadas
en el entorno local desde una fuente privada. Solo admite claves `pk_test_` y
`sk_test_` o `rk_test_`; nunca pegues claves privadas en Git ni en el navegador.
Los paquetes de 5, 10 y 20 tienen importes ficticios (50, 90 y 160 MXN). Usa solo
los datos de prueba del proveedor. Tras completar el formulario, la demo consulta
directamente a Stripe por la sesion asociada y valida estado, pedido, importe y
moneda antes de ampliar el cupo. No requiere publicar ni abrir un tunel.

Para el webhook local, ejecuta `stripe listen --events checkout.session.completed,refund.created,refund.updated
--forward-to http://127.0.0.1:3417/api/stripe-webhook` con Stripe en modo de prueba
(usa el puerto 3423 para el panel). Carga el secreto que muestra esa escucha como
`STRIPE_TEST_WEBHOOK_SECRET` en el servidor, sin registrarlo en Git ni en el navegador.
Para conservar trabajos, accesos y pagos al reiniciar, configura
`CLARISA_LOCAL_GALLERY_STATE_FILE` con una ruta privada fuera del repositorio y
usa la misma ruta al reiniciar. Las sesiones web caducan al detener el proceso;
el cliente vuelve a entrar con su contrasena vigente. Usa un solo proceso por archivo.
No utilices este archivo de prueba como base de datos de produccion.
Un reembolso total confirmado retira solo el cupo y las fotos del paquete
reembolsado, incluso si ya se hizo la entrega. Se bloquean los enlaces anteriores y
el ZIP nuevo omite esas fotos, sin mover la seleccion original ni las fotos de
otros paquetes. Las copias descargadas con anterioridad no se pueden retirar.
Los reembolsos parciales no ajustan el cupo en este piloto.

`node private-gallery-demo/test-stripe.mjs` prueba los tres paquetes contra un
doble de Stripe, incluyendo rechazo de claves live, montos alterados y duplicados.
El cliente puede comprar extras incluso tras confirmar la seleccion original. Si el
pago se confirma, puede registrar nuevas fotos por separado. Tras publicar la
entrega, quedan cerradas tanto la compra como la galeria de pruebas.

## Archivos de prueba

La galeria local sirve `fixtures/proof-*.jpg` por rutas autenticadas. Las versiones
`fixtures/final-*.jpg` son archivos distintos y solo se sirven tras la entrega.
Para probar almacenamiento remoto, subir unicamente `proof-*.jpg` a un prefijo
aislado en un bucket R2 sin acceso publico. La demo no cambia su origen de archivos
por el hecho de subir una copia a R2.

## Para produccion

- Reutilizar Clientes, Trabajos, abonos y el almacenamiento privado R2. Agregar un
  portal separado para clientes y comprobar la propiedad del trabajo en cada solicitud.
- Sustituir cuentas y archivos ficticios por invitaciones de un uso, recuperacion,
  carga de archivos privados y generacion de derivados con marca en el servidor.
- Configurar precios y moneda, proveedor de pagos y confirmaciones firmadas, guardar
  los cambios de cupo de forma atomica e idempotente y definir cancelaciones y reembolsos.
- Definir cuando se permite publicar y por cuanto tiempo se conserva la entrega.
  Las rutas escolares actuales no se reutilizan para autorizar archivos de particulares.
