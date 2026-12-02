# Maqueta — grabador de ideas musicales (PWA)

App web instalable para Android: grabación multipista en capas, marcadores de sección,
letra/acordes/notas por idea, recorte, metrónomo con cuenta previa y exportación a WAV.
Todo queda guardado en el teléfono (IndexedDB), funciona sin internet una vez instalada.

## Cómo instalarla en el celular
El micrófono solo funciona en una página servida por **HTTPS** (o localhost).

**Opción A — GitHub Pages (la más simple)**
1. Creá un repo (ej. `maqueta`) y subí todos estos archivos a la raíz.
2. Settings → Pages → Branch `main` / root → Save.
3. Abrí `https://TU_USUARIO.github.io/maqueta/` en Chrome del celular.
4. Menú ⋮ → **Instalar app** (o "Agregar a pantalla principal").

**Opción B — tu servidor casero**
Servila con Caddy (HTTPS automático) o detrás de un proxy con certificado:
    caddy file-server --root /ruta/a/maqueta --domain maqueta.tudominio

**Opción C — prueba rápida por USB sin certificado**
    python3 -m http.server 8080          # en la PC, dentro de esta carpeta
    adb reverse tcp:8080 tcp:8080        # con el celular conectado
y en el celular abrí `http://localhost:8080`.

## Uso rápido
- Botón rojo de la biblioteca: crea una idea y empieza a grabar al instante.
- Dentro de una idea, cada grabación se suma como capa nueva escuchando las anteriores.
  Con auriculares el click y las otras pistas no se cuelan en la toma.
- Metrónomo: el click puede sonar siempre, solo al reproducir o nunca; el pulso visual (luces, regla
  que destella y cuenta grande) sigue el tempo sin que nada se cuele en la grabación.
- Importar audio: flecha de la pantalla principal (idea nueva) o ⋮ de la idea (pista nueva en el cursor).
  WAV, MP3, OGG, M4A, FLAC, WebM; el estéreo se conserva. Con la app instalada, también desde
  "Compartir → Maqueta" en otras apps (ritmOS, WhatsApp, grabadora…).
- Bandera: agrega un marcador (Intro, Estrofa, Estribillo…). Arrastrá su etiqueta en la regla para
  moverlo; tocala (o mantené apretado su botón de arriba) para renombrar, mover o borrar.
- Flechas circulares: repite la sección donde está el cursor.
- Tocá un fragmento para seleccionarlo: arrastralo para moverlo (también a otra pista),
  arrastrá sus bordes blancos para recortarlo, y usá Dividir / Duplicar / Borrar de la barra.
  "⋮" del fragmento: recorte y movimiento fino, imán a los tiempos, pasar a pista nueva, exportar.
- Flecha de deshacer (arriba a la derecha) revierte cualquier edición.
- Tocá el nombre de una pista: volumen, color, exportar, duplicar o borrar la pista.
- M / S en cada pista: silenciar / solo.
- Pellizcá la línea de tiempo (o usá − / +) para hacer zoom.
- Afinador (diapasón arriba): guitarra, drop D, medio tono abajo, bajo o cromático; La de referencia
  ajustable. Verde y rayas quietas = afinada. Tocá un círculo para fijar una cuerda.
- Parlante (arriba en cada idea): volumen de escucha hasta ×4 con limitador y nivelación de tomas
  bajas. No modifica las grabaciones.
- Micrófono (Ajustes): "Del teléfono" evita el micrófono de auriculares Bluetooth. Si Android no
  deja elegir, desactivá "Llamadas telefónicas" en los ajustes Bluetooth de los auriculares.
- Mezcla (botón de deslizadores sobre la línea de tiempo): volumen y paneo de cada pista; la mezcla
  exportada sale en estéreo.
- Latencia: Ajustes → Calibrar automáticamente (mide el retraso con 10 clicks). Después de grabar,
  "Alinear" en el aviso, o en el ⋮ del fragmento: "Al tempo" o "Con otra pista…".

## Rendimiento
- Ajustes → Modo de audio: "Estable" (sin cortes con muchas pistas, recomendado) o "Baja latencia".
  Al cambiarlo, cerrar y abrir la app y volver a calibrar la latencia.
- La carpeta del teléfono se reconecta sola con el primer toque al abrir la app.

## Archivos
index.html · app.js · rec-worklet.js (captura del micrófono) · sw.js (modo sin conexión)
manifest.webmanifest · íconos. Si cambiás algo, subí `VERSION` en sw.js.

## Guardar en una carpeta del teléfono (recomendado)
Ajustes → Carpeta en el teléfono → Elegir carpeta… y creá una nueva (ej. Música/Maqueta).
Cada idea queda en su subcarpeta con las tomas en WAV e idea.json. Si borrás los datos del
navegador o reinstalás la app, elegí la misma carpeta y se recupera todo automáticamente.
Requiere Chrome 132 o más nuevo en Android.
