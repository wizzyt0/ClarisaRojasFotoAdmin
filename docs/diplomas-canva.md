# Diplomas: padrón local y Canva Autofill

Diplomas y Carpetas tienen páginas independientes. El catálogo de cada página
conserva sus permisos y sus miniaturas. El padrón oficial se lee en el navegador
con PDF.js (6.5.438, distribución local en `js/vendor/pdfjs`, licencia Apache 2.0).
No se guarda ni se sube el PDF. No se extraen CURP, claves ni fechas. El formato
compatible es el padrón escolar con tabla numerada y texto seleccionable; no hay OCR.
Antes de generar, compara el número de filas y revisa la escritura, tildes y
puntuación. Para nombres poco comunes, pulsa el original de la fila para conservarlo.
Para el cuarto campo elige el trabajo y el grupo en **Buscar en grupos registrados**.
Si no aparece la maestra o el maestro, escribe o corrige el nombre para este lote.
Esto no modifica el grupo guardado.

La pantalla aplica mayúsculas y minúsculas y una lista local de tildes frecuentes
en español (nombres, apellidos y palabras habituales). No se usa un corrector en
línea. Los nombres fuera de esa lista se dejan como aparecen; revisa siempre el
resultado y corrige el campo si hace falta. Los signos de puntuación se conservan.

## Activar en cPanel

1. Haz commit y push a GitHub. En cPanel, ve a **Git Version Control → Manage →
   Pull or Deploy**, pulsa **Update from Remote** y luego **Deploy HEAD Commit**.
   El `.cpanel.yml` actual publica solo Diplomas y Carpetas. No uses ZIP manuales ni añadas
   archivos de otros módulos a este despliegue sin revisar su alcance.
   Se requiere PHP 8.1+ con cURL y sesiones. No hace falta SQL.
2. En el borrador de ClarisaRojasFoto de Canva, agrega
   `https://DOMINIO-CANÓNICO/diploma-canva.php` como URL de redirección.
   Usa exactamente el dominio que queda en la barra del navegador, con o sin
   `www` según corresponda. Conserva los tres permisos del piloto:
   `design:content:read`, `design:content:write`, `design:meta:read`,
   y habilita `folder:read` y `folder:write` para las carpetas de Diplomas.
   No publiques la app para completar esta prueba.
3. En el directorio padre de `public_html`, crea
   `clarisa-diploma-canva-config.php`. Restringe su lectura a la cuenta que ejecuta
   PHP. No lo guardes en Git ni en la carpeta pública. Ejemplo:

   ```php
   <?php
   return [
       'origin' => 'https://DOMINIO-CANÓNICO',
       'redirect_uri' => 'https://DOMINIO-CANÓNICO/diploma-canva.php',
       'client_id' => 'ID_DE_LA_APP_CANVA',
       'client_secret' => 'SECRETO_DE_LA_APP_CANVA',
       'supabase_url' => 'URL_DEL_PROYECTO',
       'supabase_key' => 'CLAVE_PUBLICABLE_DE_SUPABASE',
   ];
   ```

4. En Diplomas, el selector consulta la carpeta **Plantillas de diplomas** y muestra
   miniaturas. Para Preescolar A, la entrada aprobada apunta al diseño original
   compartido; si no es accesible, no se usa la copia anterior. El
   permiso `design:meta:read` se usa solo para leer título, ID y miniatura. Las URLs
   de miniatura caducan en 15 minutos y no se guardan. La plantilla necesita cuatro
   campos de texto llamados exactamente `Alumno`, `Escuela`, `Director` y `Maestro`.
5. Con una cuenta propietaria y un padrón ficticio, verifica que la revisión inicial
   muestra los cinco nombres más largos y que solo esos cinco quedan incluidos al
   principio. Genera dos diplomas ficticios, comprueba los cuatro campos y que las
   copias queden en **Diplomas generados**. Descarga el PDF y verifica sus dos páginas.

## Plantilla principal y nuevas plantillas

La plantilla principal de Autofill es el diseño original `DAHYZTYuFwU`. La entrada
`DAHca4YEXMQ` en **Plantillas de diplomas** solo acredita que está aprobada: el
selector la resuelve al original y no genera desde esa copia. La plantilla principal
se muestra primero y marcada como **Plantilla principal · Autofill**. No hace falta
crear otra copia para generar lotes.

Para agregar otro diseño de Autofill:

1. En Canva, prepara el diseño con cuatro campos de texto cuyos nombres sean
   exactamente `Alumno`, `Escuela`, `Director` y `Maestro`.
2. Colócalo directamente en **Plantillas de diplomas** para Preescolar / Kinder,
   o en la subcarpeta **Primaria** dentro de esa carpeta para Primaria.
3. En Diplomas, conecta Canva y elige el nivel. La cuadrícula carga las miniaturas
   de Canva automáticamente y solo muestra diseños con los cuatro campos. No hace
   falta registrar fichas en Clarisa ni volver a subir imágenes.

En **Trabajos → Grupos y maestras → Diploma**, la cuenta propietaria ve la misma
galería, filtrada por el nivel de la escuela. Al guardar, el grupo conserva una
referencia al diseño de Canva, sin subir ningún archivo. Las selecciones anteriores
y el catálogo público de la maestra no cambian.

Si la maestra ya eligió una muestra pública, selecciona su equivalente de Canva
y pulsa **Vincular a Autofill**. El vínculo se guarda por muestra y se reutiliza
en otros grupos; no cambia la elección ni la imagen pública. **Generar con la
plantilla vinculada** abre Diplomas con esa plantilla seleccionada si sigue
aprobada para el nivel. **Cambiar elección del grupo** es una acción separada.

Los diseños adicionales siguen disponibles como opciones; la marca de principal
solo identifica y prioriza el original acordado. El PDF del padrón se sigue leyendo
localmente y nunca se manda a Canva.

Solo el rol propietario puede enviar. El asistente puede revisar localmente sin
enviar. Los valores enviados a Canva son los cuatro campos por fila, además del
identificador de plantilla que Autofill necesita. El secreto y el token quedan
en el servidor; la conexión caduca y vuelve a solicitar autorización. Si hay
un resultado incierto, consulta el estado o revisa Canva antes de generar de
nuevo. No se reintentan escrituras automáticamente. La API de Muse no participa.
