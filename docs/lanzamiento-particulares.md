# Lanzamiento de Particulares

Estado: Worker publicado en su [origen independiente](https://clarisa-particulares.mudjkdriver.workers.dev).
La galeria esta bloqueada y las compras permanecen pausadas. No hay claves
Stripe en el Worker publicado ni servicios que sostener en la Mac. Este
documento no contiene credenciales.

## Conectar el panel sin desplegar Escuelas

- Subir solo `job-detail.html`, `js/job-detail.js` y `js/private-gallery-tab.js`
  a la raiz administrativa `~/admin.clarisarojasfoto.com`, conservando las rutas.
  No ejecutar el despliegue general de cPanel ni copiar a `public_html`.
- La propietaria abre Particulares en una ventana separada desde un trabajo
  `PHOTO_SESSION`. La sesion se transmite solo a la ventana y al origen
  esperados. La opcion no aparece para trabajos escolares ni otros roles.
- La galeria usa Hyperdrive con TLS verificado y sin cache, y el bucket privado
  `clarisa-particulares`. El Worker no expone un dominio directo del bucket.
- Despues de conectar el panel, verificar la opcion en Chrome con la propietaria
  y confirmar que la galeria sigue bloqueada mientras no se habilite el piloto.
  La [guia de preproduccion](preproduccion-particulares.md) describe la prueba
  aislada con Stripe de prueba y fotos ficticias.

## Decisiones de negocio pendientes

| Dato | Por confirmar |
| --- | --- |
| Sesion base | Precio en MXN por tipo de sesion, fotos incluidas y abono/saldo en efectivo. |
| Fotos adicionales | Precio final, en MXN, para 1, 5, 10 y 20 fotos. En pruebas se usaron 15, 50, 90 y 160 MXN: no son precios aprobados. |
| Condiciones | Si el precio mostrado incluye impuestos, proceso de facturacion, reglas para reembolsos totales/parciales y vigencia de la descarga. |

Una vez acordados, versionar los importes en el servidor y guardar monto, moneda y
cantidad en cada pedido. No recalcular pedidos pendientes con precios nuevos.

## Antes de abrir a un cliente

1. **Worker Particulares.** Validar la conexion del panel y ensayar con un trabajo
   ficticio autorizado. Publicar solo los artefactos necesarios; excluir demos,
   bases y credenciales. Mantener sin cambios el panel escolar y Muse.
2. **Supabase y base persistente.** Preparar una migracion revisada y reversible,
   roles de minimo privilegio, copias de respaldo y prueba de restauracion. Verificar
   propietario para gestion, cliente para su propio trabajo y revocacion de sesiones
   y descargas. La escritura del pago, reembolso y cupo debe ser atomica e idempotente.
3. **R2 privado.** Usar un bucket dedicado a Particulares, sin acceso publico, con
   credenciales limitadas al bucket y guardadas solo en el servidor. Definir cuotas y
   retencion para originales, pruebas y entregas. Verificar enlaces anteriores y ZIP.
4. **Stripe.** Mantener exclusivamente tarjeta para el primer piloto, sin OXXO.
   Preparar las claves y el secreto de firma en un gestor privado, y un webhook HTTPS
   con eventos de pago y reembolso, version fijada, alertas y conciliacion de pendientes.
   No configurar ni activar el modo real sin autorizacion expresa.
5. **Ensayo de salida.** Repetir compra, reinicio, reenvio, entrega, reembolso y
   apagado en un entorno equivalente al destino. Empezar con un solo trabajo de un
   cliente autorizado; comprobar el pedido inicial y los avisos antes de ampliar.

Referencias: [Lista de salida de Stripe](https://docs.stripe.com/get-started/checklist/go-live),
[webhooks de Stripe](https://docs.stripe.com/webhooks) y
[acceso publico en R2](https://developers.cloudflare.com/r2/buckets/public-buckets/).

## Como pausar o apagar Particulares

El Worker publicado consulta `particulares_worker.controls` y fuerza la pausa
de compras en el servidor. La bandera del navegador solo oculta la entrada y
no es un control de acceso. El piloto local usa los controles siguientes, que
no afectan al Worker publicado.

Configura `CLARISA_LOCAL_GALLERY_CONTROLS_FILE` con una ruta privada fuera del
repositorio y carga la misma variable en el servidor y la terminal de operacion.
Si la ruta configurada no se puede leer o su contenido es invalido, se pausan las
compras y se bloquea el portal. Los siguientes comandos cambian el estado sin
reiniciar el servidor:

```sh
node private-gallery-demo/gallery-controls.mjs status
node private-gallery-demo/gallery-controls.mjs pause-purchases
node private-gallery-demo/gallery-controls.mjs block-gallery
node private-gallery-demo/gallery-controls.mjs unblock-gallery
node private-gallery-demo/gallery-controls.mjs resume-purchases
```

- **Problema de pagos:** bloquear primero nuevas compras en el servidor y ocultar el
  boton. Mantener las entregas autorizadas y el webhook activo para registrar pagos
  o reembolsos en curso. Un formulario de Stripe abierto antes de la pausa puede
  terminar: la pausa no expira ni elimina pedidos pendientes. Si se necesita expirar
  pedidos, revisar su estado en Stripe antes de hacerlo.
- **Problema de privacidad o acceso:** desactivar el portal de Particulares en el
  servidor, incluidos los enlaces existentes, miniaturas, JPG y ZIP. Si el servidor
  no es confiable, bloquear solo sus rutas en el proxy. No modificar el bucket ni las
  rutas compartidas de Escuelas. Mantener el webhook aislado si es seguro, o conciliar
  los eventos retenidos antes de volver a abrir.
- **Recuperacion:** conservar archivos y registros. Comparar pedidos contra Stripe,
  corregir y probar enlaces y permisos. Restaurar primero el acceso autorizado y
  activar compras al final, solo con aprobacion. Los archivos ya descargados por
  un cliente no pueden retirarse; una transferencia que ya empezo puede terminar.
