/* ==========================================================================
   PROYEKMEDIA — MANUAL INTERACTIVO DE USO PROFUNDO (v1.0.0)
   8 Categorías · 24 Capítulos guiados "Desde Cero" (Windows / macOS / Linux · 100% Portable)
   ========================================================================== */
window.PROYEKMEDIA_MANUAL_DATA = {
  version: "1.0.0",
  contextScreenMap: {
    bien: "mapa-general",
    marco: "biblia-busqueda",
    canciones: "canciones-proyectar",
    fondos: "fondos-gestor",
    videoplayer: "presentar-youtube",
    not: "notas-anuncios",
    crearfondos: "crear-ia",
    updates: "gestor-bd",
    info: "mapa-general",
    ayuda: "mapa-general",
  },
  categories: [
    {
      id: "primeros-pasos",
      num: 1,
      title: "Primeros Pasos (Desde Cero)",
      chapters: [
        {
          id: "mapa-general",
          code: "1.1",
          title: "Bienvenida y mapa completo de la interfaz",
          level: "Desde cero",
          levelClass: "basic",
          moduleKey: "bien",
          summary:
            "Aprende qué hace cada barra y cada icono de ProyekMedIA para operar un culto con confianza desde el primer día, tanto en macOS como en Windows.",
          shotKey: "01_mapa_general",
          shotCaption: "Mapa completo del controlador principal en Modo Claro",
          layout: "desktop",
          keywords: ["inicio", "interfaz", "barra", "menu", "iconos", "arrancar", "nuevo", "mapa", "windows", "macos"],
          steps: [
            {
              spotId: "rail_nav",
              title: "Barra lateral izquierda: módulos, acciones espejo y sistema",
              desc: "Está dividida en 3 bloques claros (todos con etiquetas accesibles):<br/>• <strong>Arriba (7 módulos):</strong> <em>Inicio</em>, <em>Leer la Biblia</em>, <em>Canciones</em>, <em>Biblioteca y Carpetas de Fondos</em> (preparación y conversor), <em>Presentar</em> (YouTube, PDF/PPTX, Slides/Canva, Bosquejos), <em>Notas y Anuncios</em> (incluye Reloj y Temporizadores) y <em>Crear IA</em>.<br/>• <strong>Centro (4 acciones rápidas espejo):</strong> <em>Abrir Visor</em>, <em>Borrar Texto</em>, <em>Borrar Anuncios</em> y <em>Configuración</em> (idénticas a las del pie de página).<br/>• <strong>Abajo (sistema):</strong> <strong>Botón rojo de apagado</strong> (<em>Cerrar ProyekMedIA</em>: abre diálogo de confirmación de alto contraste para apagar servidor, Visor y Letrador limpiamente), <em>Recursos y Base de Datos</em> (⬇), este <em>Manual de Uso y Feedback (F1)</em> (icono <strong>?</strong>) e <em>Información</em> (icono <strong>i</strong>: créditos, licencias GPLv3 / CC BY-NC-SA 4.0, tarjeta GitHub y QR offline de donaciones voluntarias).",
            },
            {
              spotId: "topnav_controls",
              title: "Barra superior: Red LAN, Apariencia, Pantalla completa y Feedback",
              desc: "A la izquierda tienes <strong>📡 LAN: Off / On</strong> (gris al estar apagada y verde con LED activo al encenderla; ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"lan-activar-qr\">6.1 Activar Red LAN</button>) y <strong>Apariencia ▾</strong> (<em>Modo Claro / Oscuro</em> y los 12 colores sin afectar al Visor). Si abres la consola desde otro equipo en red, aparece aquí el selector <strong>Audio: Principal / Aquí</strong>. A la derecha están <strong>Pantalla completa</strong> y el botón de alto contraste <strong>Feedback</strong>, junto a los avisos compactos de una sola línea.",
            },
            {
              spotId: "medios_dock",
              title: "Selector rápido Fondos (en vivo), Música / Audio y Silencio total",
              desc: "Siempre visible sin importar en qué módulo estés: el botón dorado <strong>Fondos</strong> (o atajo <code>Alt/Option+Shift+F</code>) despliega el <em>Selector rápido: Fondos (en vivo)</em> sobre tu pantalla (con buscador destacado de <strong>Fondos locales</strong> arriba y <strong>YouTube Loop</strong> separado abajo; presiona <code>Esc</code> o repite el atajo para cerrarlo sin salir de Pantalla completa); al lado ves el fondo activo, <strong>🎧 Música / Audio</strong> (pistas locales en cualquier formato + YouTube con botón para limpiar historial), <strong>↩ Volver a fondo</strong> y <strong>🔇 Silenciar todo</strong> (cambia a dorado <em>Todo silenciado</em>).",
            },
            {
              spotId: "home_actions",
              title: "Inicio guiado en 3 pasos, selector visual de Pantallas (1, 2, 3), estado en vivo y accesos",
              desc: "Te guía en orden desde el primer minuto (<em>1. Abrir Pantalla del Proyector → 2. Elegir un Fondo → 3. Proyectar Biblia o Cantos</em>), incluye la tarjeta interactiva <strong>Pantalla / Visor · ⚙ Elegir pantalla</strong> (para identificar monitores <code>1, 2, 3</code>, fijar tu Consola y enviar el Visor a la pantalla siguiente o contraria), muestra la red WiFi y tu biblioteca, confirma la gratuidad permanente (<em>GNU GPLv3 · CC BY-NC-SA 4.0</em>) y ofrece accesos rápidos a <strong>Manual y Ayuda</strong>, <strong>Abrir Visor</strong>, <strong>Biblias y Cancioneros</strong>, <strong>Configuración</strong> y el <strong>Historial de cambios</strong>.",
            },
            {
              spotId: "footer_controls",
              title: "Barra inferior dedicada 100% a operación en vivo",
              desc: "Controla en vivo la <strong>Iluminación</strong> del fondo (10%–100%, ideal 45%–60% detrás de letras blancas) y el <strong>Tamaño texto</strong> (40%–100% del máximo posible, siempre centrado, sin desbordarse y sin partir palabras por la mitad) junto a las 5 acciones de cabina de mayor frecuencia: <strong>Pantalla Negra</strong> (<code>Alt/Option+Shift+N</code>), <strong>Abrir Visor</strong> (cambia a verde <em>Visor Activo</em> cuando está abierto), <strong>Borrar Texto</strong> (<code>Alt/Option+Shift+X</code>) y <strong>Borrar Anuncios</strong> (<code>Alt/Option+Shift+A</code>, ambos con botón <em>Deshacer</em> por 5 s) y <strong>Configuración</strong>.",
            },
          ],
          sections: [
            {
              heading: "¿Cómo funciona la arquitectura de pantallas?",
              cards: [
                {
                  title: "Consola del Operador (esta ventana)",
                  tag: "Solo cabina",
                  body: "Es tu tablero privado donde buscas citas, editas canciones, preparas audios y ves la vista previa en el <strong>Monitor en vivo 16:9 integrado al pie de la Columna 1</strong> en todos los módulos operativos, con indicador claro <strong>Modo ensayo · Visor cerrado</strong> cuando ensayas y <strong>● En vivo</strong> cuando el proyector ya está abierto. La congregación nunca ve esta consola.",
                },
                {
                  title: "Visor Público (/visor) y Pantallas en Red",
                  tag: "Público / Altar",
                  body: "Todo lo que proyectas sale limpio y sin menús por <code>/visor</code> (por HDMI/USB-C o por red LAN). Adicionalmente puedes enviar letra + anticipo al púlpito (<code>/letrador</code>) y operar desde un teléfono (<code>/mando</code>) o desde otra computadora con selección de salida de audio.",
                },
              ],
            },
          ],
          tips: [
            "Pulsa la tecla <strong>F1</strong> desde cualquier pantalla de ProyekMedIA para abrir el Manual directamente en el capítulo correspondiente a esa sección.",
            "El Monitor en vivo 16:9 se ubica al pie de la Columna 1 en Biblia, Canciones, Fondos, Presentar y Notas y Anuncios (debajo de Reloj y Temporizadores), y se oculta en Inicio, Gestor BD, Crear IA, Ayuda e Información.",
          ],
          related: ["conectar-proyector-visor", "primer-culto-5-min", "lan-activar-qr"],
        },
        {
          id: "conectar-proyector-visor",
          code: "1.2",
          title: "Conectar el proyector (HDMI/USB-C) y abrir el Visor",
          level: "Desde cero",
          levelClass: "basic",
          moduleKey: "visor",
          summary:
            "Configura correctamente tu segunda pantalla en macOS o Windows para proyectar en pantalla completa sin exponer tu consola, o abre el Visor en otro dispositivo por red.",
          shotKey: "02_visor_proyeccion",
          shotCaption: "Visor público /visor proyectando texto de alto contraste con cita en esquina inferior derecha",
          layout: "desktop",
          keywords: ["visor", "proyector", "segundo monitor", "pantalla completa", "hdmi", "espejo", "duplicar", "windows", "macos", "ipad", "tablet"],
          steps: [
            {
              spotId: "visor_text_area",
              title: "Modo Pantalla Extendida, botón 🔍 Identificar pantallas (1, 2, 3) y apertura automática",
              desc: "Conecta el proyector o televisor por HDMI/USB-C y usa <strong>Pantalla Extendida</strong> (NO duplicar/espejo):<br/>• <strong>En Windows:</strong> pulsa <code>Win + P</code> y elige <strong>Ampliar</strong>.<br/>• <strong>En macOS:</strong> <em>Ajustes del Sistema → Pantallas → Usar como: Pantalla extendida</em>.<br/>• <strong>En Linux:</strong> <em>Pantallas → Unir pantallas (Join Displays)</em>.<br/>Desde la tarjeta <strong>Pantalla / Visor</strong> en <em>Inicio</em> puedes pulsar <strong>🔍 Identificar pantallas</strong> para ver los números gigantes <code>1, 2, 3</code> en cada monitor, elegir dónde mostrar la Consola y hacer que <strong>Abrir Visor</strong> proyecte siempre en la pantalla siguiente o contraria.",
            },
            {
              spotId: "visor_ref_badge",
              title: "Auto-ajuste máximo, cita optimizada y Pantalla Completa inteligente",
              desc: "El Visor aprovecha el escenario 16:9 al máximo tamaño legible con márgenes mínimos (1.5% vertical / 2.5% lateral) y ubica la cita bíblica abajo a la derecha sin quitar altura al versículo. Al abrir el Visor verás el botón central <strong>Pantalla completa</strong> (permanece visible mientras el Visor está en reposo sin contenido y se oculta automáticamente a los <code>10 s</code> al proyectar un texto o video, o al activar la pantalla completa).",
            },
          ],
          sections: [
            {
              heading: "Dos formas de llevar /visor a tu pantalla o proyector",
              cards: [
                {
                  title: "Opción 1: Cable directo HDMI / USB-C",
                  tag: "Máxima fluidez",
                  body: "Conectas el proyector a la computadora principal en modo Pantalla Extendida y pulsas <strong>Abrir Visor</strong>. Si ya está abierto en pantalla completa y vuelves a pulsar el botón, ProyekMedIA lo protege para no sacarlo de pantalla completa.",
                },
                {
                  title: "Opción 2: Sin cable HDMI (vía Red LAN)",
                  tag: "iPad · Tablet · TV · Otra PC",
                  body: "Enciende <code>📡 LAN: On</code> y abre <code>http://&lt;IP&gt;:8888/visor</code> en <strong>cualquier navegador moderno</strong> (Chrome, Safari, Edge, Firefox) desde un iPad, tablet Android, otra laptop o Smart TV. El texto se autoajusta al entrar y salir de pantalla completa. Ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"lan-pantallas-sin-hdmi\">6.2 Proyectar por LAN sin HDMI ni AirPlay</button>.",
                },
              ],
            },
          ],
          tips: [
            "Si alguna vez actualizas ProyekMedIA mientras el Visor viejo sigue abierto en otra ventana, el controlador detecta la diferencia de versión y lo sincroniza automáticamente.",
            "Usa el deslizador de <strong>Iluminación</strong> entre 45% y 55% sobre fondos animados brillantes para garantizar lectura nítida desde las últimas filas.",
          ],
          warnings: [
            "Si tu navegador bloquea ventanas emergentes (pop-ups) en <code>localhost:8888</code>, haz clic en el icono de ventana bloqueada en la barra de direcciones y elige <em>Permitir siempre</em>.",
          ],
          related: ["primer-culto-5-min", "lan-pantallas-sin-hdmi", "configuracion-estilo"],
        },
        {
          id: "primer-culto-5-min",
          code: "1.3",
          title: "Tu primer servicio paso a paso (Checklist de 5 minutos)",
          level: "Desde cero",
          levelClass: "basic",
          moduleKey: "bien",
          summary:
            "Rutina completa y probada antes, durante y después de la reunión para que nada falle frente a la congregación.",
          shotKey: null,
          keywords: ["checklist", "servicio", "culto", "pasos", "empezar", "cero", "rutina", "operacion"],
          steps: [
            {
              title: "1. Enciende el Visor y verifica Pantalla Completa (minuto 1)",
              desc: "Presiona <strong>Abrir Visor</strong> en el pie de página, comprueba que apareció en el proyector (o abre <code>/visor</code> en tu pantalla LAN) y pulsa el botón central <strong>Pantalla completa</strong>.",
            },
            {
              title: "2. Coloca un fondo de bienvenida con brillo equilibrado (minuto 2)",
              desc: "Haz clic en el botón dorado <strong>Fondos</strong> en la barra superior y selecciona un fondo de video o imagen. Ajusta <strong>Iluminación</strong> abajo a la izquierda alrededor de <code>50%</code> y verifica <code>🔇 Silenciar todo</code> si el video de fondo tiene audio no deseado.",
            },
            {
              title: "3. Arma tu repertorio en la Lista del Culto (minuto 3)",
              desc: "Entra a <strong>Canciones</strong>, busca cada canto del servicio y pulsa la estrella <code>★</code> para añadirlo a la <strong>Lista del Culto</strong> (puedes reordenarlos con <code>↑ / ↓</code>). Revisa que los encabezados como <code>CORO:</code> estén marcados como <em>Ocultar</em> para no proyectarlos por error.",
            },
            {
              title: "4. Prepara las citas bíblicas, Más Biblias y la Voz Offline (minuto 4)",
              desc: "Entra a <strong>Biblia</strong> y prueba el pasaje principal (o pulsa <strong>🌐 Más Biblias</strong> si necesitas otra traducción). Si leerás un capítulo con la <strong>Voz Bíblica Offline</strong>, enciende <code>🔊 Voz: On</code> y pulsa <strong>Preparar audio</strong> (o activa <code>⚡ Antifonal</code> si es lectura alternada) para dejar los audios listos en caché antes de iniciar.",
            },
            {
              title: "5. Verifica Notas, Anuncios, Presentaciones y Dispositivos LAN (minuto 5)",
              desc: "Deja escritos tus avisos en <strong>Notas y Anuncios</strong>, sube el PDF/PPTX o bosquejo en <strong>Presentar</strong>, y si usarás celular (<code>/mando</code>) o iPad/tablet Android de púlpito (<code>/letrador</code>), confirma que <code>📡 LAN: On</code> esté activo. Finalmente pulsa <strong>Borrar Texto</strong> para dejar solo el fondo limpio.",
            },
            {
              title: "6. Cierre ordenado al terminar el culto",
              desc: "Cuando termine la reunión, usa el <strong>botón rojo de encendido (Cerrar ProyekMedIA)</strong> abajo a la izquierda de la barra lateral y confirma en <strong>Sí, cerrar todo</strong>: cerrará el Visor, el Letrador y detendrá el servidor guardando la base SQLite sin corrupción (evita dejar procesos activos al cerrar solo con la <code>✕</code> superior de la ventana del navegador).",
            },
          ],
          tips: [
            "Durante todo el servicio puedes navegar sin soltar el teclado usando las flechas <code>↓ / → / PageDown</code> (siguiente) y <code>↑ / ← / PageUp</code> (anterior).",
            "Si necesitas limpiar la pantalla para orar, pulsa <strong>Borrar Texto</strong>: el texto desaparece con transición suave mientras el fondo sigue reproduciéndose.",
          ],
          related: ["biblia-busqueda", "biblia-tts", "canciones-proyectar", "lan-activar-qr"],
        },
      ],
    },
    {
      id: "biblia-voz",
      num: 2,
      title: "Biblia y Voz Offline",
      chapters: [
        {
          id: "biblia-busqueda",
          code: "2.1",
          title: "Buscar citas, frases exactas, historial y acceso a lectura en audio",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "marco",
          summary:
            "Guía completa del lector bíblico en 3 columnas: cómo encontrar cualquier cita en 2 segundos, buscar frases exactas, usar el historial cronológico y activar la lectura en voz alta.",
          shotKey: "03_biblia_busqueda",
          shotCaption: "Módulo Biblia en 3 columnas: Buscador/Libros, Capítulos/Historial y Lectura con barra de Voz",
          layout: "desktop",
          keywords: ["biblia", "citas", "versiculos", "buscar", "frase exacta", "rv1960", "historial", "testamento", "audio", "voz", "leer"],
          steps: [
            {
              spotId: "bible_search",
              title: "Buscador inteligente: citas directas o frases exactas contiguas",
              desc: "• <strong>Por cita directa:</strong> escribe <code>Juan 3:16</code>, <code>Sal 23</code>, <code>1 Cor 13:4</code> o <code>Apoc 21:4</code> y presiona <strong>Enter</strong> (acepta abreviaturas y sin tildes).<br/>• <strong>Por frase exacta:</strong> si el predicador dice una frase y no dio la cita (ej. <em>la tierra y su plenitud</em>), escríbela tal cual: ProyekMedIA busca únicamente los versículos que contengan esa frase exacta en ese orden.<br/>• <strong>Por una sola palabra:</strong> prioriza coincidencia exacta de palabra antes que palabras derivadas. Usa <code>✕</code> dentro del campo para limpiar la búsqueda.",
            },
            {
              spotId: "bible_scope",
              title: "Filtros por Testamento (Toda / A.T. / N.T.)",
              desc: "Cambia entre <strong>Toda</strong>, <strong>A.T.</strong> (Antiguo Testamento) o <strong>N.T.</strong> (Nuevo Testamento). Si ya tienes una búsqueda escrita arriba, cambiar el filtro re-filtra automáticamente los resultados al instante.",
            },
            {
              spotId: "bible_version",
              title: "Cambiar de versión, botón directo 🌐 Más Biblias y gestión (⚙)",
              desc: "Por defecto arrancas con <code>Reina Valera 1960 (RV1960)</code> lista sin internet. Cambia entre tus versiones instaladas desde el desplegable, pulsa el botón visible <strong>🌐 Más Biblias</strong> justo al lado para descargar traducciones libres en 1 clic o conectar <em>YouVersion Platform / API.Bible</em> (ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"biblia-online\">2.2 Biblias en línea</button>), o usa <code>⚙</code> para abrir directo el Gestor BD.",
            },
            {
              spotId: "bible_chapters",
              title: "Columna central: Capítulos, Resultados e Historial cronológico",
              desc: "• <strong>Al elegir un libro:</strong> muestra la cuadrícula de capítulos arriba (sin arrastrar el número marcado del libro anterior) y debajo el <strong>Historial por libro</strong> en orden cronológico ascendente (el primer versículo que proyectaste aparece primero y el historial conserva sus tarjetas colapsadas mientras buscas o proyectas).<br/>• <strong>Al buscar texto:</strong> aquí aparecen los versículos coincidentes; la columna derecha no se sobrescribe hasta que hagas clic en un resultado, cargando el capítulo completo con tu término resaltado.",
            },
            {
              spotId: "bible_reader",
              title: "Columna derecha: Proyectar versículos y activar el audio de lectura",
              desc: "Haz clic en cualquier tarjeta de versículo para proyectarlo al instante (verás su vista previa en el Monitor 16:9 con indicador <em>Modo ensayo · Visor cerrado</em> o <em>● En vivo</em>) y avanza con <code>↑ Anterior</code> / <code>↓ Siguiente</code> o las flechas del teclado.<br/><strong>¿Quieres que ProyekMedIA lea el versículo en voz alta?</strong> Justo debajo del título del capítulo está la barra de <strong>Voz Bíblica Offline</strong> (<code>🔇 Voz: Off</code>, <code>⚡ Antifonal</code>, <code>Preparar audio</code> y <code>⚙ Voz</code>): haz clic en <code>🔇 Voz: Off</code> para encenderla (<code>🔊 Voz: On</code>) y revisa la guía paso a paso en <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"biblia-tts\">2.3 Voz Bíblica Offline y Modo Antifonal</button>.",
            },
          ],
          tips: [
            "Usa la casilla <strong>Filtrar libro...</strong> en la columna 1 para ubicar libros rápido con 2 o 3 letras (ej. <code>hab</code> para Habacuc o <code>fil</code> para Filipenses/Filemón).",
            "Al cambiar de libro o capítulo, el desplazamiento regresa siempre al versículo 1 automáticamente para que no pierdas orientación en vivo.",
          ],
          related: ["biblia-tts", "biblia-online", "gestor-bd"],
        },
        {
          id: "biblia-online",
          code: "2.2",
          title: "Biblias en línea (Libres offline, YouVersion Oficial y API.Bible)",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "marco",
          summary:
            "Instala en 1 clic traducciones de libre distribución sin internet, conecta gratis YouVersion Platform (NVI, NBLA, LBLA, AMP con búsqueda por palabra) o API.Bible Starter (NTV), y proyecta capítulos completos con resalte automático.",
          shotKey: "04_biblia_online",
          shotCaption: "Consulta de Biblias en Línea: pestañas por disponibilidad, YouVersion/API.Bible y capítulo completo",
          layout: "desktop",
          keywords: ["biblia online", "youversion", "platform", "nvi", "nbla", "ntv", "lbla", "amp", "api.bible", "apibible", "derechos", "cache", "14 dias", "offline", "libre distribucion"],
          steps: [
            {
              spotId: "online_traditions",
              title: "Abrir con 🌐 Más Biblias, elegir disponibilidad o conectar YouVersion / API.Bible",
              desc: "Haz clic directo en <strong>🌐 Más Biblias</strong> en la columna de Libros (o desde el selector de versión). Verás las traducciones de <strong>libre distribución (🟢 Offline 1-clic)</strong> listas para instalar sin crear cuentas, la pestaña <strong>Mis Llaves (YVP / API.Bible)</strong>, <strong>Todas (Libres + © En Línea)</strong> y el botón <strong>🔑 Conectar Biblias gratis</strong>.",
            },
            {
              spotId: "online_query",
              title: "Buscar por sigla o cita (y búsqueda por palabra en YouVersion)",
              desc: "1) Filtra por sigla (<code>NVI</code>, <code>NBLA</code>, <code>LBLA</code>, <code>AMP</code>, <code>RVR1977</code>, <code>RV1909</code>) o pega un enlace de <code>bible.com</code>.<br/>2) Selecciona la versión (muestra aviso claro de carga mientras consulta el catálogo).<br/>3) Escribe una cita (<code>Juan 3:16</code>) —o si usas una Biblia conectada de <strong>YouVersion Platform</strong>, también puedes escribir palabras como <code>de tal manera amó</code> para localizar versículos al instante.",
            },
            {
              spotId: "online_install",
              title: "Descarga offline 1-clic sin registro vs. Licencias gratuitas ($0)",
              desc: "Si prefieres no registrar llaves externas, las versiones <strong>Libres</strong> instalan los 66 libros completos en 1 clic sin internet. Las ediciones con derechos reservados (<em>NVI, NBLA, LBLA, NTV, RVR1977</em>) funcionan por capítulo con <strong>caché temporal de 14 días</strong> y atribución legal, o conectando gratis en 3 pasos tu llave de <strong>YouVersion Platform</strong> (Fast-Track de Biblica y Lockman) o <strong>API.Bible Starter</strong>.",
            },
            {
              spotId: "online_results",
              title: "Capítulo completo resaltando tu cita, caché de 14 días y Voz Offline",
              desc: "Al buscar <code>Juan 3:16</code> se muestra el <strong>capítulo completo</strong> resaltando el versículo buscado (<em>Cita buscada</em>). Haz clic en cualquier versículo para proyectarlo (y con <code>🔊 Voz: On</code> también se narra). Tus consultas recientes quedan arriba en <strong>Caché temporal (14 días)</strong>.",
            },
          ],
          tips: [
            "Si aceptas las licencias gratuitas <strong>Biblica</strong> y <strong>Lockman</strong> en <code>platform.youversion.com</code>, tendrás acceso oficial y legal a <strong>NVI, NBLA, LBLA y AMP</strong> sin scraping y con búsqueda por palabras.",
          ],
          related: ["biblia-busqueda", "biblia-tts", "gestor-bd"],
        },
        {
          id: "biblia-tts",
          code: "2.3",
          title: "Voz Bíblica Offline (TTS): activar audio, estilos YouVersion y Modo Antifonal",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "tts",
          summary:
            "Guía paso a paso para activar la lectura bíblica en voz alta con las 4 voces neurales estilo YouVersion (Alonso, Rodrigo, Lorena y Dalia con caché MP3 offline automática y respaldo de voz del equipo sin internet), pre-carga y lectura antifonal.",
          shotKey: "05_biblia_tts",
          shotCaption: "Controles detallados de la barra de Voz Bíblica Offline en la columna Lectura",
          layout: "desktop",
          keywords: ["voz", "tts", "audio", "leer", "activar audio", "antifonal", "alonso", "rodrigo", "lorena", "dalia", "offline", "prep", "velocidad", "silenciar"],
          steps: [
            {
              spotId: "tts_toggle",
              title: "Paso 1 — Activar el audio de lectura (🔇 Voz: Off → 🔊 Voz: On) y botón ⏹ Detener",
              desc: "Por seguridad de cabina, ProyekMedIA <strong>siempre arranca en mudo</strong> (<code>🔇 Voz: Off</code>) para evitar audios accidentales.<br/>• Haz clic en <strong>🔇 Voz: Off</strong> para cambiarlo a <strong>🔊 Voz: On</strong>.<br/>• <strong>Cómo funciona:</strong> la app NO avanza versículos sola; únicamente lee en voz alta el versículo en el que tú haces clic (o seleccionas con flechas).<br/>• <strong>Pre-caché automático inteligente:</strong> en cuanto enciendes <code>Voz: On</code> o abres un capítulo nuevo, ProyekMedIA pre-genera en silencio el <strong>versículo 1</strong> (sin reproducirlo). Y cada vez que lees un versículo <code>N</code>, prepara automáticamente el siguiente (<code>N+1</code>) en segundo plano para respuesta inmediata.<br/>• Usa <strong>⏹</strong> (o <code>Borrar Texto</code> / <code>🔇 Silenciar</code> arriba) para cortar la voz en cualquier instante.",
            },
            {
              spotId: "tts_cache",
              title: "Paso 2 — Entender el contador de listos, la marca ♪ listo y el ecualizador",
              desc: "El chip <code>X/Y listos</code> indica cuántos versículos del capítulo abierto ya tienen su audio preparado en disco (MP3 normalizado a <code>-16 LUFS</code>). Los versículos listos muestran la marca <code>♪ listo</code> en su tarjeta y suenan al instante (0 ms de espera). Si un versículo todavía se está generando, verás el <strong>ecualizador animado</strong> en la barra TTS indicando el progreso.",
            },
            {
              spotId: "tts_antifonal",
              title: "Paso 3 — Usar el Modo ⚡ Antifonal (lectura alternada en el culto)",
              desc: "Diseñado para la lectura bíblica alternada entre el dirigente y la congregación:<br/>1) Abre el capítulo y haz clic en <strong>⚡ Antifonal</strong> (se marcará encendido).<br/>2) ProyekMedIA prepara y reproduce <strong>únicamente los versículos pares (2, 4, 6...) y el último versículo del capítulo</strong>.<br/>3) <strong>Silencio automático de impares:</strong> cuando haces clic en los versículos impares (1, 3, 5...) para proyectarlos mientras lee el dirigente, el audio se mantiene en silencio automáticamente (incluso si todo el capítulo ya estaba en caché), y solo habla en los pares y el final.<br/>4) Al apagar <code>⚡ Antifonal</code>, vuelve al modo normal y pre-renderiza el siguiente versículo inmediato (<code>N+1</code>).",
            },
            {
              spotId: "tts_prepare",
              title: "Paso 4 — Preparar capítulo completo antes del servicio (Preparar audio)",
              desc: "Si conoces el pasaje antes de iniciar el culto (por ejemplo Salmos 23 o Juan 3), pulsa <strong>Preparar audio</strong>: sintetizará todos los versículos del capítulo en segundo plano (o solo pares + último si Antifonal está activo). Puedes cancelar en cualquier momento si cambias de capítulo.",
            },
            {
              spotId: "tts_settings",
              title: "Paso 5 — Elegir entre las 4 voces neurales, respaldo offline, velocidades y cita (⚙ Voz)",
              desc: "Pulsa <strong>⚙ Voz</strong> para abrir el bloque de <em>Voz Bíblica (Caché Offline)</em> en Configuración:<br/>• <strong>4 Voces Naturales (con caché MP3 permanente):</strong> <em>Alonso · Latinoamérica (Recomendada)</em>, <em>Rodrigo · El Salvador</em>, <em>Lorena · El Salvador</em> y <em>Dalia · Latinoamérica</em>. Cada versículo preparado o reproducido queda guardado en disco para sonar luego 100% sin Internet.<br/>• <strong>Respaldo automático sin internet:</strong> si abres un versículo nuevo que aún no estaba en caché cuando no tienes WiFi, ProyekMedIA lee automáticamente con la voz en español instalada en tu sistema operativo.<br/>• <strong>Velocidad rápida y Cita:</strong> elige con 1 clic entre <strong>Lenta</strong>, <strong>Normal</strong> o <strong>Ágil</strong> (o ajusta el número fino <code>0.75–1.50</code>), activa <em>Anunciar cita bíblica</em> y usa <em>Probar voz / Limpiar caché / Guardar</em>. Si <code>🔇 Silenciar todo</code> estaba activo, un aviso ofrece el botón <strong>Activar sonido</strong>.",
            },
          ],
          sections: [
            {
              heading: "Escenarios prácticos con la Voz Bíblica Offline",
              cards: [
                {
                  title: "Lectura normal de un pasaje",
                  tag: "Voz: On · Antifonal: Off",
                  body: "Abre el capítulo → activa <code>🔊 Voz: On</code> (pre-carga el v.1 automáticamente) → haz clic en el v.1 para leerlo mientras se pre-genera el v.2 → continúa versículo a versículo sin pausas.",
                },
                {
                  title: "Lectura antifonal (Dirigente + Congregación)",
                  tag: "Voz: On · ⚡ Antifonal: On",
                  body: "Abre el capítulo → activa <code>⚡ Antifonal</code> y <code>🔊 Voz: On</code> → proyecta el v.1 (queda en silencio mientras lee el pastor) → proyecta el v.2 (suena la voz guiando a la congregación) → sigue alternando hasta el versículo final.",
                },
                {
                  title: "Lectura desde el celular (/mando)",
                  tag: "Control remoto",
                  body: "En la pestaña <strong>Biblia</strong> de <code>/mando</code> también tienes los botones <code>🔊 Voz</code>, <code>⏹</code> y <code>⚡ Antif.</code> para controlar la lectura a distancia, eligiendo si el audio sale por la <strong>Computadora Principal</strong> (recomendado para la consola del templo) o en <strong>Este dispositivo</strong>.",
                },
                {
                  title: "Pronunciación bíblica cuidada (RV1960)",
                  tag: "100% local",
                  body: "Incluye diccionario fonético automático para nombres propios y giros arcaicos de RV1960 (como <em>Jehová</em>, <em>Decídme</em>, <em>mostráreis</em>, <em>sábia</em>, <em>Arióc</em>) y funciona igual sobre consultas de Biblias en línea.",
                },
              ],
            },
          ],
          warnings: [
            "En cabina el audio sale por la computadora principal conectada a tu consola de sonido. Si manejas la app por red desde otro equipo o desde <code>/mando</code>, puedes elegir si la Voz Bíblica suena en la <strong>Computadora Principal</strong> o localmente en ese dispositivo.",
          ],
          related: ["biblia-busqueda", "configuracion-estilo", "mando-control-celular"],
        },
      ],
    },
    {
      id: "canciones-alabanza",
      num: 3,
      title: "Canciones y Alabanza",
      chapters: [
        {
          id: "canciones-proyectar",
          code: "3.1",
          title: "Buscar cantos, etiquetar estrofas (Estrofa/Coro/Ocultar) y armar la Lista del Culto",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "canciones",
          summary:
            "Organiza y reordena el repertorio del servicio en minutos, encuentra un canto aunque solo recuerdes una frase y evita proyectar etiquetas como 'CORO:' por accidente.",
          shotKey: "06_canciones_principal",
          shotCaption: "Módulo Canciones: Lista y buscador, Tarjetas de estrofas con botones ↑/↓ y Lista del Culto reordenable",
          layout: "desktop",
          keywords: ["canciones", "alabanza", "coros", "estrofas", "favoritos", "lista del culto", "reordenar", "ocultar", "himnos", "cancionero", "etiquetas", "salto"],
          steps: [
            {
              spotId: "song_book",
              title: "Cambiar de cancionero, asistente ✨ IA Coros y gestión (⚙)",
              desc: "Selecciona cualquier cancionero activo de tu iglesia. Pulsa <strong>✨ IA Coros</strong> para copiar en 1 clic el <em>Prompt Maestro</em> con el que Google Gemini o ChatGPT convierten tus documentos Word/PDF de alabanzas al formato exacto de importación masiva, o usa <code>⚙</code> para ir directo a <em>Gestor BD → Cancioneros</em>.",
            },
            {
              spotId: "song_search",
              title: "Búsqueda por frase exacta en título o letra y botón + Nueva",
              desc: "Escribe el título o cualquier frase recordada dentro de la letra (ej. <em>vamos escalando</em>): ProyekMedIA ignora tildes, mayúsculas y comas para encontrar la frase exacta contigua y ordena los títulos limpiamente. Usa <code>✕</code> para limpiar o pulsa <strong>+ Nueva</strong> para añadir una canción nueva.",
            },
            {
              spotId: "song_stanzas",
              title: "Proyectar tarjetas, botones ↑ Anterior / ↓ Siguiente y etiquetas",
              desc: "Al seleccionar un canto aparecen sus bloques en tarjetas y en la cabecera los botones <strong>↑ Anterior</strong> / <strong>↓ Siguiente</strong> (además de flechas de teclado):<br/>• <strong>Un clic:</strong> proyecta esa tarjeta en el Visor y envía automáticamente la siguiente tarjeta visible al Monitor de Púlpito (<code>/letrador</code>).<br/>• <strong>Etiquetas por tarjeta:</strong> en cada bloque puedes elegir <strong>Estrofa</strong>, <strong>Coro</strong> u <strong>Ocultar</strong>.<br/>• <strong>Protección estricta de 'Ocultar':</strong> ProyekMedIA detecta automáticamente encabezados sueltos (como <code>CORO:</code>, <code>PUENTE</code>, <code>2</code>, <code>x2</code>) y los marca como <em>Ocultar</em> para saltarlos con teclado y evitar proyectarlos por accidente.",
            },
            {
              spotId: "song_favorites",
              title: "Lista del Culto (reordenable con ↑/↓ y Vaciar lista reversible)",
              desc: "En la cabecera de la canción activa tienes <strong>★</strong> (añadir a la Lista del Culto), <strong>Editar</strong> (editor paralelo en vivo) y <strong>✕</strong> (eliminar con confirmación). En la columna derecha puedes ordenar tus cantos del día con <strong>↑</strong> y <strong>↓</strong> y limpiar todo al finalizar el servicio con <strong>Vaciar lista</strong> (con botón <em>Deshacer</em> por 6 s).",
            },
          ],
          tips: [
            "Si el director de alabanza repite el Coro inesperadamente, haz clic directo sobre la tarjeta etiquetada como <strong>Coro</strong> y luego continúa el orden natural con las flechas.",
            "Todas las etiquetas (Estrofa / Coro / Ocultar) se guardan en SQLite automáticamente: solo tienes que ajustar una canción la primera vez.",
          ],
          related: ["canciones-editar", "letrador-ipad-obs", "gestor-bd"],
        },
        {
          id: "canciones-editar",
          code: "3.2",
          title: "Crear cantos, editar en vivo sin detener la proyección e importar letras online",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "canciones",
          summary:
            "Agrega alabanzas nuevas desde letras.com en segundos o corrige errores de ortografía en plena adoración gracias al editor paralelo en 2 columnas.",
          shotKey: "07_canciones_editor",
          shotCaption: "Modal Editor en 2 columnas: edición a la izquierda y proyección en vivo a la derecha",
          layout: "desktop",
          keywords: ["editar cancion", "nueva cancion", "letras.com", "importar letra", "paralelo", "corregir", "estrofas"],
          steps: [
            {
              spotId: "song_meta",
              title: "Título de la canción y cancionero destino",
              desc: "Escribe el nombre del canto (con el formato claro que usa tu iglesia) y elige en qué cancionero quedará almacenado en SQLite.",
            },
            {
              spotId: "song_online_fetch",
              title: "Importar letra limpia desde Internet (título, fragmento o enlace)",
              desc: "Escribe el título (y si ayuda, el autor o grupo), un fragmento de la letra o pega directamente un enlace de <code>letras.com</code>, y presiona <strong>Buscar letra en línea</strong>. Aparecerá una lista de coincidencias debajo: haz clic en el resultado correcto y ProyekMedIA importará las estrofas limpias directo al editor.",
            },
            {
              spotId: "song_spellcheck",
              title: "Corrector Ortográfico ES LatAm / EN y Mayúsculas Reverenciales",
              desc: "Pulsa <strong>✓ Ortografía y Mayúsculas</strong> (disponible únicamente en Cantos) para revisar al instante 100% offline:<br/>• <strong>Divinidad y títulos:</strong> detecta nombres y atributos de Dios (<code>jesus</code> → <code>Jesús</code>, <code>dios</code> → <code>Dios</code>, <code>espiritu santo</code> → <code>Espíritu Santo</code>, <code>rey de reyes</code> → <code>Rey de Reyes</code>, <code>su gloria</code> → <code>Su gloria</code>, <code>en tu presencia</code> → <code>en Tu presencia</code>, <code>a él</code> → <code>a Él</code>, <code>his glory</code> → <code>His glory</code>).<br/>• <strong>Ortografía y tildes:</strong> sugiere correcciones en español latinoamericano e inglés (<code>corazon</code> → <code>corazón</code>, <code>uncion</code> → <code>unción</code>). Marca o desmarca cada casilla y pulsa <strong>Aplicar seleccionadas</strong>.",
            },
            {
              spotId: "song_textarea",
              title: "Regla de separación por estrofas y guardado permanente",
              desc: "Cada bloque separado por <strong>una línea completamente en blanco (doble Enter)</strong> se convierte en una tarjeta independiente de proyección (recomendado: 2 a 4 líneas cortas por tarjeta para tamaño de letra gigante). Usa <strong>Limpiar espacios dobles</strong> para normalizar saltos irregulares antes de pulsar <strong>Guardar Canción</strong>.",
            },
            {
              spotId: "song_live_preview",
              title: "Columna derecha: Proyectar en vivo mientras editas",
              desc: "¿Detectaste una falta de ortografía o falta una estrofa mientras la iglesia está cantando? Abre <strong>Editar</strong> sin miedo: la columna derecha mantiene la lista viva de fragmentos con botones <code>↑</code> y <code>↓</code> para que sigas cambiando la pantalla pública en tiempo real sin cerrar tu edición ni perder lo que estás escribiendo.",
            },
          ],
          tips: [
            "Evita tarjetas con 8 o 10 líneas juntas: dividirlas en bloques de 3–4 líneas hace que el auto-ajuste del Visor proyecte letras mucho más grandes y legibles.",
          ],
          related: ["canciones-proyectar", "gestor-bd"],
        },
      ],
    },
    {
      id: "fondos-medios",
      num: 4,
      title: "Fondos, Videos y Medios",
      chapters: [
        {
          id: "fondos-dock",
          code: "4.1",
          title: "Dock rápido 'Fondos': cambiar fondos, silenciar y volver al fondo",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "fondos",
          summary:
            "Domina el panel flotante/anclable de fondos accesible desde la barra superior para cambiar de ambiente visual en 1 clic sin abandonar Biblia ni Canciones.",
          shotKey: "08_fondos_dock",
          shotCaption: "Ventana rápida Fondos desplegada desde el dock superior",
          layout: "desktop",
          keywords: ["fondos", "fondos de video", "panel flotante", "anclar", "silenciar", "volver a fondo", "escape", "brillo", "youtube loop", "buscar fondos", "sunday screens"],
          steps: [
            {
              spotId: "dock_trigger",
              title: "Selector rápido: Fondos (en vivo) bajo demanda y estado activo",
              desc: "Al iniciar la aplicación el <strong>Selector rápido: Fondos (en vivo)</strong> permanece cerrado para despejar la consola, diferenciándose de la <em>Biblioteca y Carpetas de Fondos</em> del menú izquierdo (pensada para preparar carpetas y convertir archivos antes del culto). El botón dorado <strong>Fondos</strong> lo despliega sobre cualquier módulo (vuelve a pulsarlo o presiona <code>Esc</code> para cerrarlo), y el indicador contiguo muestra el nombre limpio del fondo proyectado.",
            },
            {
              spotId: "yt_audio_top",
              title: "🎧 Música / Audio: YouTube (predeterminado) y Audio Local en espera",
              desc: "Reproduce música ambiental o instrumentales <strong>sin quitar las letras ni el fondo del Visor</strong> (sale por la Computadora Principal; en consolas/celulares por red puedes dirigirlo allí o escucharlo localmente).<br/>• <strong>▶ YouTube (pestaña izquierda predeterminada):</strong> enlace directo, buscador con <strong>Últimas búsquedas</strong>, botón <strong>🗑 Limpiar búsquedas</strong> y <strong>🗑 Limpiar</strong> pistas recientes.<br/>• <strong>📁 Audio Local (pestaña derecha):</strong> agrega pistas en cualquier formato (<code>MP3, WAV, M4A, FLAC, WMA, OGG, AIFF…</code>) sin iniciar la reproducción automáticamente — quedan en lista esperando tu clic en <strong>▶ Audio</strong> cuando lo indique el programa del culto — con buscador instantáneo, <code>✕</code> individual y <strong>🗑 Limpiar agregados</strong>.",
            },
            {
              spotId: "dock_mute",
              title: "🔇 Silenciar todo / Todo silenciado y ↩ Volver a fondo",
              desc: "• <strong>🔇 Silenciar todo:</strong> silencia instantáneamente videos de fondo, YouTube, Música / Audio y voz (cambia a dorado <strong>Todo silenciado</strong> cuando está activo).<br/>• <strong>↩ Volver a fondo:</strong> aparece cuando proyectas YouTube o diapositivas; al pulsarlo cierra esa presentación, <strong>regresa a tu fondo con su brillo anterior y restaura cualquier versículo o canto previo</strong>.",
            },
            {
              spotId: "dock_pin",
              title: "📌 Fijar arriba vs. Ventana libre arrastrable (cabecera de Fondos)",
              desc: "Dentro de la propia ventana flotante, la cabecera muestra el atajo visible (<code>⌥⇧F · Esc</code> en macOS / <code>Alt+Shift+F · Esc</code> en Windows) para cerrarla con el teclado, y el botón <strong>📌</strong> la alinea debajo de la barra superior o la suelta para arrastrarla libremente por su título y minimizarla con <code>_</code>.",
            },
            {
              spotId: "medios_filters",
              title: "Buscador destacado de Fondos locales, filtros y 🌐 YouTube Loop (en línea)",
              desc: "• En la fila superior destaca claramente la caja <strong>📁 Fondos locales</strong> (búsqueda amplia de alto contraste tanto en modo Claro como Oscuro con botón <code>✕</code> para limpiar) junto a filtros por carpeta/tipo y <strong>🎲 Al azar</strong>.<br/>• Separada debajo está la franja <strong>🌐 YouTube Loop (en línea)</strong> para buscar fondos en internet combinando palabras clave como <code>loop</code>, <code>background</code>, <code>fondo</code> o <code>worship</code>. Para cerrarlo presiona <code>Esc</code> (cierra la ventana sin salir de Pantalla completa).",
            },
            {
              spotId: "medios_grid",
              title: "Selección en 1 clic y botón Mute (🔇/🔊) en la esquina",
              desc: "Haz clic en cualquier miniatura para proyectarla con transición suave. Cada tarjeta de video (local o YouTube Loop) inicia silenciada por defecto e incluye en su <strong>esquina inferior derecha</strong> su propio botón <code>🔇 / 🔊</code> para activar o silenciar ese video sin detenerlo.",
            },
          ],
          related: ["fondos-gestor", "presentar-youtube"],
        },
        {
          id: "fondos-gestor",
          code: "4.2",
          title: "Gestor de Fondos: vincular carpetas, imágenes de Internet y conversor MP4 1-clic",
          level: "Gestión y medios",
          levelClass: "basic",
          moduleKey: "fondos",
          summary:
            "Organiza cientos de videos e imágenes sin duplicar gigabytes, busca fotos bíblicas libres en Internet y optimiza videos incompatibles a MP4 H.264 automáticamente.",
          shotKey: "09_fondos_gestor",
          shotCaption: "Sección Cambiar Fondo: acciones rápidas, orígenes externos, carpetas y conversor offline",
          layout: "desktop",
          keywords: ["subir video", "vincular carpeta", "imagen internet", "convertir mp4", "h264", "ajuste", "estirado", "contener", "mkv", "avi", "mov", "heic", "bancos mp4", "story loop", "youtube loop", "buscar"],
          steps: [
            {
              spotId: "fondos_actions",
              title: "6 botones clave de administración de fondos + 🌐 Bancos MP4 gratis",
              desc: "• <strong>Subir Video / Img:</strong> copia archivos nuevos a la biblioteca interna de ProyekMedIA.<br/>• <strong>Vincular Carpeta:</strong> conecta una carpeta ya existente en tu computadora o disco externo <strong>sin duplicar gigabytes</strong>.<br/>• <strong>Imagen Internet:</strong> abre el buscador integrado de fotos libres (Wikimedia Commons con chips rápidos como <em>Atardecer</em>, <em>Cruz</em>, <em>Biblia</em>) o te permite pegar una URL directa de imagen.<br/>• <strong>🌐 Bancos MP4 gratis:</strong> (arriba a la derecha) muestra 5 portales gratuitos para descargar loops <code>.mp4</code> sin marca de agua (<em>Story Loop, Church Media Drop, CMG Freebies, Motion Worship, Visual Revival</em>) junto al buscador <strong>♾ YouTube Loop</strong> (usa palabras clave como <code>loop</code>, <code>background</code>, <code>fondo</code>).<br/>• <strong>Ajuste / Abrir Visor / Actualizar:</strong> alterna entre llenar el 16:9 o respetar proporción, abre el Visor o re-escanea archivos. Al proyectar video local aparece la barra contextual verde y la placa <strong>● EN VIVO</strong>.",
            },
            {
              spotId: "fondos_sources",
              title: "Orígenes en tu equipo (sin duplicar almacenamiento)",
              desc: "Lista tus fuentes activas (biblioteca interna + carpetas vinculadas). Pulsa <strong>+</strong> para pegar una ruta manualmente o abrir el selector nativo de carpetas; puedes desvincular una carpeta externa en cualquier momento sin borrar tus archivos del disco.",
            },
            {
              spotId: "fondos_dirs",
              title: "Carpetas temáticas, Sugeridas y botón Aa",
              desc: "Crea carpetas propias con <strong>+ Carpeta</strong> o genera en 1 clic la estructura recomendada para iglesia con <strong>Sugeridas</strong> (Adoración, Prédica, Anuncios, Bienvenida, etc.). El botón <strong>Aa</strong> oculta o muestra los nombres de archivo debajo de cada miniatura. Desde cada miniatura también puedes mover archivos entre carpetas o eliminarlos.",
            },
            {
              spotId: "fondos_toolbar",
              title: "Detección FFprobe y conversión 1-clic a MP4 H.264 +faststart",
              desc: "ProyekMedIA analiza automáticamente formatos amplios (<code>MKV</code>, <code>AVI</code>, <code>WMV</code>, <code>MOV</code>, <code>HEIC</code>, <code>TIFF</code>, <code>AVIF</code>, <code>SVG</code>). Si un archivo no es compatible con navegadores web, aparece etiquetado y al filtrar por <strong>Requieren conversión</strong> se habilita el botón naranja <strong>Convertir incompatibles</strong> (o individualmente en la tarjeta). Al optimizar, puedes elegir si <strong>eliminar el original</strong> para ahorrar espacio o <strong>conservar ambos archivos</strong>.",
            },
          ],
          tips: [
            "Si subes un archivo <code>.mov</code> o <code>.mkv</code> grande, el diálogo de optimización te informa su códec real y te ofrece convertirlo a <code>MP4 H.264 +faststart</code> en segundo plano para streaming instantáneo sin trabas.",
          ],
          related: ["fondos-dock", "crear-ia", "solucion-problemas-faq"],
        },
      ],
    },
    {
      id: "presentar-notas",
      num: 5,
      title: "Presentar, Notas y Anuncios",
      chapters: [
        {
          id: "presentar-youtube",
          code: "5.1",
          title: "Proyectar YouTube sin anuncios y superponer texto en vivo",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "videoplayer",
          summary:
            "Busca y proyecta videos de YouTube sin comerciales con brillo automático al 100%, envía solo audio a tu consola o aprende a superponer citas bíblicas encima sin cerrar el video.",
          shotKey: "10_presentar_youtube",
          shotCaption: "Sección Presentar — Pestaña YouTube por enlace, buscador integrado y botón único Quitar presentación",
          layout: "desktop",
          keywords: ["youtube", "video", "reproductor", "pausa", "buscar youtube", "en vivo", "superponer", "quitar presentacion", "live"],
          steps: [
            {
              spotId: "pres_tabs",
              title: "Navegador de las 4 fuentes de Presentar",
              desc: "Alterna sin cortes entre <strong>YouTube</strong> (video web sin anuncios), <strong>PDF / PPTX</strong> (diapositivas locales), <strong>Slides / Canva</strong> (presentaciones públicas en la nube) y <strong>Bosquejo</strong> (puntos de prédica guardados). Los controles de video de fondo local aparecen ahora automáticamente en <em>Fondos</em> solo cuando hay un video activo.",
            },
            {
              spotId: "yt_direct",
              title: "Proyectar YouTube sin anuncios o enviar 🎧 Solo Audio",
              desc: "Pega cualquier URL de YouTube (<code>youtube.com/watch?v=...</code>, <code>youtu.be/...</code> o directos <code>youtube.com/live/...</code>). Al pulsar <strong>Proyectar en Visor</strong>, ProyekMedIA reproduce el flujo directo sin cortes publicitarios (con respaldo automático en vivos). Si prefieres solo música ambiental mientras proyectas letras, usa <strong>🎧 Solo Audio</strong> para enviarlo únicamente a la consola principal.",
            },
            {
              spotId: "yt_clear_global",
              title: "Botón único Quitar presentación (conserva tu versículo o canto previo)",
              desc: "En la esquina superior derecha tienes un único botón rojo <strong>Quitar presentación</strong> que detiene cualquier YouTube, diapositiva, Canva o punto de bosquejo activo, regresa al fondo anterior con su brillo guardado y <strong>restaura automáticamente el versículo o texto que estabas proyectando antes de lanzar la presentación</strong>.",
            },
            {
              spotId: "yt_search",
              title: "Buscador integrado con botón Limpiar, Proyectar, 🎧 Audio o ♾ Fondo Loop",
              desc: "Escribe palabras clave y pulsa <strong>Buscar</strong> o <strong>Enter</strong> (usa <strong>Limpiar</strong> justo al lado para vaciar búsqueda y resultados de inmediato). En cada resultado puedes elegir <strong>Proyectar</strong> (en Visor sin anuncios), <strong>Previsualizar</strong>, <strong>🎧 Audio</strong> (solo música) o <strong>♾ Fondo Loop</strong> (loop silenciado heredando iluminación).",
            },
          ],
          tips: [
            "<strong>Texto superpuesto:</strong> mientras un video de YouTube o una diapositiva están proyectándose, si envías un versículo, estrofa o nota, el texto aparece legible encima (con atenuación suave) sin cerrar ni reiniciar el video.",
            "Para controlar un video local de fondo (<em>Pausar, Reanudar, Reiniciar o adelantar</em>), usa la barra contextual verde en <strong>Cambiar Fondo</strong> o el botón rápido <em>⏸ Pausar</em> en el panel superior de <em>Fondos</em>.",
          ],
          related: ["presentar-files", "fondos-dock", "mando-control-celular"],
        },
        {
          id: "presentar-files",
          code: "5.2",
          title: "Presentar PDF, PowerPoint (.pptx gratis sin Office), Google Slides y Canva",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "videoplayer",
          summary:
            "Sube archivos .pdf y .pptx convirtiéndolos gratis a diapositivas HD sin Microsoft Office, o proyecta presentaciones públicas de Google Slides y Canva directamente en el Visor.",
          shotKey: "11_presentar_files",
          shotCaption: "Pestaña PDF / PPTX: carga por arrastre sin salir de pantalla completa y cuadrícula de diapositivas",
          layout: "desktop",
          keywords: ["pdf", "pptx", "powerpoint", "slides", "google slides", "canva", "diapositivas", "sin office", "url"],
          steps: [
            {
              spotId: "pres_tabs_files",
              title: "Cuándo usar PDF / PPTX vs. Slides / Canva (y editar rápido)",
              desc: "• <strong>PDF / PPTX (100% offline):</strong> convierte cada diapositiva en imagen HD local.<br/>• <strong>Slides / Canva (en línea):</strong> usa un enlace público de diseño <strong>ya terminado</strong> (Canva bloquea su editor <code>/edit</code> dentro de visores externos). Si debes corregir un texto de último minuto en Canva, pulsa <strong>✎ Abrir en Canva</strong> para editarlo afuera y luego <strong>↻ Recargar vista</strong> en vivo.",
            },
            {
              spotId: "pres_dropzone",
              title: "Arrastra y suelta tu .pdf o .pptx (gratis y sin Office)",
              desc: "Arrastra el archivo directo a esta zona (no interrumpe la pantalla completa del Visor) o pulsa <strong>Seleccionar archivo PDF / PPTX</strong>. Los archivos PowerPoint <code>.pptx</code> se renderizan en segundo plano con motor local gratuito conservando colores, tablas, formas e imágenes.",
            },
            {
              spotId: "pres_deck_select",
              title: "Cambiar entre presentaciones cargadas o eliminarlas",
              desc: "Puedes subir varias presentaciones antes del culto (ej. <em>Anuncios.pdf</em> y <em>Sermón.pptx</em>) y alternar entre ellas desde este desplegable sin volver a convertirlas.",
            },
            {
              spotId: "pres_slide_nav",
              title: "Cuadrícula de miniaturas, navegación y 🔎 Lupa / Zoom en vivo",
              desc: "Antes de proyectar una presentación verás el aviso guía de la Lupa, y en cuanto actives un <strong>PDF, PPTX, Google Slides o Canva</strong> se habilita la barra interactiva <strong>🔎 Lupa / Zoom en vivo</strong>: amplía textos pequeños de <code>1.5×</code> a <code>3×</code> haciendo clic o arrastrando sobre la vista previa 16:9 o tocando cualquiera de los <strong>9 cuadrantes rápidos</strong>; al pasar de diapositiva con <code>← Anterior</code> / <code>Siguiente →</code> regresa automáticamente a <code>1×</code>. Además, <code>/letrador</code> muestra la miniatura de la siguiente lámina.",
            },
          ],
          tips: [
            "Si tu diseño en Canva o PowerPoint usa fuentes descargadas muy específicas, expórtalo como <strong>.pdf</strong> antes de subirlo: obtendrás fidelidad tipográfica 100% idéntica y velocidad instantánea offline.",
          ],
          warnings: [
            "En la pestaña <em>Slides / Canva</em>, el enlace debe tener permisos de lectura pública (<em>Cualquier persona con el enlace puede ver</em>); otros sitios web genéricos suelen bloquear incrustación por políticas de seguridad.",
          ],
          related: ["presentar-bosquejo", "letrador-ipad-obs", "mando-control-celular"],
        },
        {
          id: "presentar-bosquejo",
          code: "5.3",
          title: "Bosquejos y puntos de prédica (incluso pegados desde Gemini)",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "videoplayer",
          summary:
            "Convierte las notas o puntos principales de un sermón en tarjetas proyectables en segundos, guárdalas en SQLite y proyecta punto por punto sobre tu fondo.",
          shotKey: "12_presentar_bosquejo",
          shotCaption: "Pestaña Bosquejo: biblioteca de prédicas a la izquierda y puntos proyectables a la derecha",
          layout: "desktop",
          keywords: ["bosquejo", "predica", "sermon", "puntos", "gemini", "predicador", "tarjetas"],
          steps: [
            {
              spotId: "outline_new",
              title: "Crear bosquejo (+), importar archivo (PDF/Word/PPTX/TXT) o buscar",
              desc: "• <strong>📄 Importar archivo:</strong> sube un <code>.pdf</code>, <code>.docx</code> (Word), <code>.pptx</code> (PowerPoint), <code>.txt</code> o <code>.rtf</code>; ProyekMedIA extrae el texto, detecta citas bíblicas y muestra la <strong>Propuesta de Bosquejo editable</strong> para dividir o unir tarjetas antes de guardar.<br/>• <strong>Manual (+) / Gemini:</strong> pulsa <strong>+</strong> para escribir o pegar puntos separados por una línea en blanco.",
            },
            {
              spotId: "outline_list",
              title: "Biblioteca persistente de bosquejos en SQLite",
              desc: "Cada bosquejo queda guardado en tu base local con accesos rápidos de <strong>Editar</strong> (lápiz) y <strong>Eliminar</strong> (con confirmación segura) junto a cada título.",
            },
            {
              spotId: "outline_nav",
              title: "Avanzar puntos y agregar puntos en vivo (+ Agregar punto)",
              desc: "Usa <code>← Anterior</code> / <code>Siguiente →</code> o las flechas del teclado. ¿El predicador agregó una frase clave de último momento? Pulsa <strong>+ Agregar punto</strong> para añadir una nueva tarjeta al instante sin reconstruir todo el bosquejo.",
            },
            {
              spotId: "outline_points",
              title: "Tarjetas clicables sincronizadas con Visor y Púlpito",
              desc: "Un clic proyecta el punto en tamaño máximo legible sobre tu fondo visual, y simultáneamente anticipa el <strong>punto siguiente</strong> en <code>/letrador</code> y en <code>/mando</code>.",
            },
          ],
          related: ["crear-ia", "letrador-ipad-obs", "mando-control-celular"],
        },
        {
          id: "notas-anuncios",
          code: "5.4",
          title: "Reloj/Temporizadores, Notas en pantalla y Anuncios (botón dual rojo Quitar del Visor)",
          level: "Operación en vivo",
          levelClass: "live",
          moduleKey: "not",
          summary:
            "Organiza el tiempo con Reloj, Cuenta atrás o Cronómetro, proyecta Notas grandes al centro o Anuncios en cintillo inferior: cada botón de Proyectar cambia automáticamente a rojo «Quitar del Visor» cuando está al aire.",
          shotKey: "13_notas_anuncios",
          shotCaption: "Sección Notas y Anuncios en 3 columnas: Reloj/Temporizadores + Monitor 16:9 | Notas | Anuncios",
          layout: "desktop",
          keywords: ["reloj", "temporizador", "cuenta regresiva", "cuenta atras", "cronometro", "notas", "anuncios", "cintillo", "velocidad", "avisos", "quitar del visor", "rojo", "deshacer", "vaciar"],
          steps: [
            {
              spotId: "timer_col",
              title: "Columna 1: Reloj, Cuenta atrás y Cronómetro con botón dual rojo Quitar del Visor / Letrador",
              desc: "Proyecta <strong>🕒 Reloj</strong> (12h/24h), <strong>⏳ Cuenta atrás</strong> (preajustes <code>3 / 5 / 10 / 15 min</code> o tiempo manual) o <strong>⏱ Cronómetro</strong> con etiqueta opcional en pantalla.<br/>• Al proyectar, eliges entre <strong>📖 Solo al Letrador (Púlpito)</strong> o <strong>🖥️ Pantalla Principal (Visor)</strong>; una vez activo, el mismo botón principal cambia a rojo sólido <strong>Quitar del Visor</strong> (o <em>Quitar del Letrador</em>) para retirarlo con un solo clic, mientras <strong>⏸ Pausar / ▶ Reanudar</strong> detiene o continúa la marcha.<br/>• En <strong>↗ Esquina discreta</strong> elige cualquiera de las <strong>4 esquinas (↖ Sup. Izq. / ↗ Sup. Der. / ↙ Inf. Izq. / ↘ Inf. Der.)</strong> con <strong>zona segura automática</strong> en Visor y Letrador; en <strong>⊞ Centro grande</strong> sustituye temporalmente el texto principal del Visor sin superponerse.",
            },
            {
              spotId: "notas_col",
              title: "Columna 2: Notas en pantalla (mismo botón alterna a rojo Quitar del Visor)",
              desc: "Reemplazan el texto central del Visor en tipografía gigante sobre tu fondo actual (ideal para portadas de bienvenida, título de prédica, ofrenda o avisos urgentes).<br/>• Al pulsar <strong>Proyectar</strong> en una nota, su propio botón se ilumina en <strong>rojo intenso («Quitar del Visor»)</strong> para saber al instante cuál está en vivo y retirarla desde el mismo lugar (con aviso <em>Deshacer</em>).",
            },
            {
              spotId: "anuncios_col",
              title: "Columna 3: Anuncios en movimiento (cinta inferior) con botón dual rojo",
              desc: "Aparecen como una <strong>franja animada en la parte inferior del Visor SIN quitar</strong> el versículo, la alabanza ni el fondo activo.<br/>• Usa <strong>Proyectar</strong>: en cuanto sale al aire, el botón pasa de azul a <strong>rojo sólido («Quitar del Visor»)</strong> para ocultarlo en el acto conservando tu texto; debajo tienes <strong>Borrar texto</strong> (con aviso <em>Deshacer</em> por 5 s).",
            },
            {
              spotId: "anuncios_speed",
              title: "Velocidad del recorrido (10–90 s) y Vaciar cuadros con Deshacer",
              desc: "Ajusta cuántos segundos tarda el anuncio en cruzar la pantalla completa (<strong>30–45 s</strong> es óptimo para avisos medianos). Arriba de Notas y Anuncios, <strong>Vaciar cuadros</strong> limpia los campos de texto con botón <strong>Deshacer</strong> reversible.",
            },
          ],
          tips: [
            "Puedes tener proyectando una <strong>Nota</strong> (o versículo/canto) al centro, un <strong>Reloj / Cuenta atrás</strong> en esquina y un <strong>Anuncio</strong> en la franja inferior simultáneamente.",
            "Todos tus anuncios, notas y el módulo <strong>🕒 Reloj / Temporizadores</strong> también están disponibles desde el celular en <code>/mando → Avisos</code>.",
          ],
          related: ["mando-control-celular", "mapa-general"],
        },
      ],
    },
    {
      id: "lan-celular-pulpito",
      num: 6,
      title: "Red Local (LAN), Pantallas, Celular y Púlpito",
      chapters: [
        {
          id: "lan-activar-qr",
          code: "6.1",
          title: "Activar Red LAN: seguridad, código QR offline y las 5 funciones que habilita",
          level: "Red y pantallas",
          levelClass: "live",
          moduleKey: "mando",
          summary:
            "Descubre todo lo que se desbloquea al encender 📡 LAN: On —control desde celular, monitor en iPad/tablet Android, pantallas extra por red, consola remota y cintillo OBS— con seguridad por Token y PIN.",
          shotKey: "14_lan_qr",
          shotCaption: "Modal Acceso en Red Local con QR SVG 100% offline y enlaces de red (IP/Token ilustrativos)",
          layout: "desktop",
          keywords: ["lan", "wifi", "qr", "codigo qr", "token", "seguridad", "red local", "conectar", "funcionalidades", "ipad", "tablet", "android", "obs"],
          steps: [
            {
              spotId: "lan_toggle_top",
              title: "Encender o apagar la red LAN en caliente (detección dinámica WiFi / Hotspot)",
              desc: "Haz clic en <code>📡 LAN</code> arriba (gris en Off, verde con LED al estar en On) para abrir este modal y alternar <strong>Activar Red LAN / Desactivar</strong> sin reiniciar:<br/>• Detecta automáticamente tu interfaz activa (priorizando redes locales <code>192.168.*</code> / <code>10.*</code> e ignorando enlaces <code>169.254.*</code>) con chips de selección rápida y botón <strong>↻ Detectar red</strong>.<br/>• <strong>Modo Off (127.0.0.1):</strong> blindaje total. <strong>Modo On (0.0.0.0):</strong> habilita el puerto <code>8888</code> y guarda tu preferencia en <code>config.json</code>.",
            },
            {
              spotId: "lan_qr_box",
              title: "Código QR generado 100% sin Internet",
              desc: "ProyekMedIA dibuja el QR localmente en Python (sin librerías externas ni Internet). Apunta la cámara de un teléfono Android/iPhone o una tablet/iPad conectada al mismo WiFi para abrir directamente la vista elegida sin teclear direcciones IP.",
            },
            {
              spotId: "lan_qr_tabs",
              title: "Cambiar el destino del QR al instante (3 modos)",
              desc: "• <strong>📱 Mando Celular:</strong> abre <code>/mando</code> con el Token LAN incluido en el enlace (autorización automática en 1 toque).<br/>• <strong>🖥️ Visor:</strong> abre <code>/visor</code> en solo lectura (ideal para proyectores, TVs, iPads o tablets Android en red).<br/>• <strong>🎤 Púlpito:</strong> abre <code>/letrador</code> solicitando el PIN de 4 dígitos en la Computadora Principal.",
            },
            {
              spotId: "lan_urls_box",
              title: "Enlaces listos para copiar y Token LAN de operador",
              desc: "Copia con 1 clic las URLs para abrir en otro equipo (<code>/mando</code>, <code>/letrador</code>, <code>/visor</code>, <code>/obs</code> para transmisión en vivo o la <strong>Consola Completa Escritorio</strong> desde otra laptop con Token LAN) o copia el Token manualmente.",
            },
            {
              spotId: "lan_rotate_ipad",
              title: "Desvincular iPads / tablets (rotar código de seguridad)",
              desc: "Si prestaste un iPad o tablet Android en el púlpito y deseas revocar todos los permisos anteriores de <code>/letrador</code>, pulsa este botón: invalida las sesiones previas y exige un nuevo PIN de 4 dígitos la próxima vez.",
            },
          ],
          sections: [
            {
              heading: "¿Qué 5 funcionalidades reales se desbloquean al activar LAN: On?",
              intro: "Puedes usar una sola o las cinco al mismo tiempo durante el mismo servicio:",
              cards: [
                {
                  title: "1. Control Remoto desde Celular (/mando)",
                  tag: "Android · iPhone · Cualquier navegador",
                  body: "Opera Biblia (con Voz TTS), Cantos, Fondos, Presentaciones y Avisos con una sola mano desde el pasillo o el altar, sincronizado en vivo con la consola. Ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"mando-control-celular\">6.3 Control Remoto /mando</button>.",
                },
                {
                  title: "2. Monitor de Púlpito (/letrador)",
                  tag: "iPad · Tablet Android · Laptop",
                  body: "Coloca uno o varios iPads o tablets Android en el altar con reloj, texto gigante actual y vista previa <strong>Siguiente</strong>, protegido con PIN de 4 dígitos estilo Apple TV. Ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"letrador-ipad-obs\">6.4 Monitor /letrador y OBS</button>.",
                },
                {
                  title: "3. Pantallas / Proyectores por Red (/visor)",
                  tag: "Sin cable HDMI ni AirPlay",
                  body: "Envía la proyección limpia a otra computadora, Smart TV con navegador, iPad o tablet Android conectada al proyector, salón anexo o lobby de la iglesia. Ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"lan-pantallas-sin-hdmi\">6.2 Proyectar por LAN sin HDMI</button>.",
                },
                {
                  title: "4. Consola Completa desde otra computadora",
                  tag: "Token LAN · Audio y Pantalla Completa",
                  body: "Abre <code>http://&lt;IP&gt;:8888/?token=...</code> en cualquier navegador desde otra laptop/iPad en cabina. Al conectar, protege el video/resolución actual del Visor, incluye botón <strong>Pantalla completa</strong> arriba a la derecha (y scroll completo si no está maximizada) y pregunta si el audio (<em>Música / Audio</em> y <em>Voz Bíblica</em>) sonará en la <strong>Computadora Principal</strong> o en ese equipo.",
                },
                {
                  title: "5. Cintillo Dedicado Transparente / Croma para Transmisión (/obs)",
                  tag: "OBS Studio · Zoom · Teams · Meet",
                  body: "Agrega <code>http://&lt;IP&gt;:8888/obs</code> como Fuente de Navegador (1920×1080) en OBS Studio para sobreponer versículos y cantos con 6 plantillas en vivo (incluyendo <em>Reunión / Ponente</em> y <em>Modo Espejo</em>) sin escribir CSS. Ver <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"obs-cintillo-vivo\">6.5 Cintillo Dedicado /obs</button>.",
                },
              ],
            },
          ],
          warnings: [
            "En modo LAN, toda acción que modifica datos o proyecciones exige el <strong>Token LAN</strong>; <code>/visor</code> es estrictamente de solo lectura y <code>/letrador</code> requiere aprobar el PIN de 4 dígitos en la computadora principal.",
          ],
          related: ["lan-pantallas-sin-hdmi", "mando-control-celular", "letrador-ipad-obs"],
        },
        {
          id: "lan-pantallas-sin-hdmi",
          code: "6.2",
          title: "Proyectar en pantallas por LAN (sin HDMI ni AirPlay): requisitos, VLAN y alternativas",
          level: "Red y pantallas",
          levelClass: "live",
          moduleKey: "visor",
          summary:
            "Guía técnica completa para enviar /visor a proyectores o televisores lejanos usando tu red local o VLAN —qué requisitos técnicos necesitas y todas las formas reales de conectar una pantalla.",
          shotKey: null,
          keywords: ["lan", "vlan", "sin hdmi", "sin airplay", "smart tv", "apple tv", "vlc", "ndi", "obs", "kiosco", "mini pc", "raspberry", "chromecast", "android tv", "fire tv", "ipad", "tablet", "navegador", "puerto 8888"],
          steps: [
            {
              title: "Requisito 1 — Red local accesible en puerto TCP 8888 (y reglas si usas VLANs)",
              desc: "La computadora donde corre ProyekMedIA y el dispositivo conectado a la pantalla deben poder comunicarse por red hacia <code>http://&lt;IP-SERVIDOR&gt;:8888/visor</code>:<br/>• <strong>Misma red WiFi / Ethernet:</strong> ambos deben estar en la misma subred <strong>sin aislamiento de clientes</strong> (desactivar <em>Client Isolation / Guest Policy</em>).<br/>• <strong>Si usas VLANs separadas (ej. VLAN Producción y VLAN Pantallas en UniFi/MikroTik):</strong> crea una regla de firewall inter-VLAN permitiendo tráfico <strong>TCP al puerto 8888</strong> desde la VLAN de las pantallas hacia la IP del servidor (y asigna <strong>IP fija o reserva DHCP</strong> al servidor para que el marcador en las pantallas nunca cambie).<br/>• <strong>Firewall del equipo servidor:</strong> permite conexiones entrantes a Python en el puerto <code>8888</code> en el firewall de macOS o Windows.",
            },
            {
              title: "Requisito 2 — Navegador web moderno HTML5 (no solo reproductor de video)",
              desc: "A diferencia de un flujo UDP/RTSP puro de VLC, <code>/visor</code> es una <strong>aplicación web HTML5 en tiempo real</strong> que recibe cambios instantáneos por SSE (<code>/api/stage/stream</code>) y reproduce fondos en streaming HTTP Range (MP4 H.264). Por eso la pantalla receptora requiere un <strong>navegador web moderno actualizado</strong> (Chrome, Safari, Edge, Firefox, Silk, TV Bro, etc.) con soporte de video H.264.",
            },
            {
              title: "Requisito 3 — Estabilidad de red para videos HD",
              desc: "Para texto e imágenes fijas basta cualquier WiFi estándar. Si proyectas <strong>videos de fondo animados 1080p</strong> en varias pantallas por LAN a la vez, prioriza <strong>cable Ethernet</strong> o una red WiFi 5 GHz exclusiva de cabina (separada del WiFi público de la congregación).",
            },
          ],
          sections: [
            {
              heading: "Todas las alternativas prácticas para conectar una pantalla por LAN (sin HDMI largo ni AirPlay)",
              cards: [
                {
                  title: "1. Otra computadora conectada a la pantalla (Laptop, Mini PC, Mac Mini o Raspberry Pi)",
                  tag: "★ Más estable y recomendada",
                  body: "Conecta una laptop antigua, Mini PC Windows/Linux o Raspberry Pi directo por HDMI corto al proyector/TV y conéctala por Ethernet o WiFi a tu LAN/VLAN. Abre <code>http://&lt;IP&gt;:8888/visor</code> en <strong>cualquier navegador</strong> (Chrome/Edge incluso permiten modo pantalla completa automático con <code>--kiosk</code>). Soporta 100% videos HD, fuentes offline, YouTube y PDF/PPTX sin limitaciones.",
                },
                {
                  title: "2. Tablet Android o iPad conectada al proyector/TV (o como pantalla directa)",
                  tag: "Muy práctica · Cualquier navegador",
                  body: "Abre <code>http://&lt;IP&gt;:8888/visor</code> en <strong>Chrome, Safari, Edge o Firefox</strong> desde un iPad o tablet Android (conectada al proyector con adaptador USB-C/Lightning a HDMI, o instalada directamente en salones pequeños/guardería) y toca Pantalla Completa. ProyekMedIA autoajusta el texto a cualquier proporción de tablet.",
                },
                {
                  title: "3. Smart TV, Android TV, Google TV o Fire TV Stick con app de navegador",
                  tag: "Sin PC extra · Bajo costo",
                  body: "Instala un navegador moderno en el televisor o stick (por ejemplo <strong>TV Bro</strong>, <strong>BrowseHere</strong> o <strong>Amazon Silk</strong> en Fire TV) y guarda <code>http://&lt;IP&gt;:8888/visor</code> como favorito de inicio. <em>Nota:</em> en Smart TVs antiguos de gama básica, el navegador de fábrica puede ir lento con videos 1080p; si ocurre, usa fondos de imagen estática o un stick Android TV/Mini PC.",
                },
                {
                  title: "4. Pantalla conectada a un Apple TV",
                  tag: "Consideración clave de tvOS",
                  body: "Apple TV (tvOS) <strong>no trae Safari nativo instalado</strong>. Tienes dos caminos reales: <strong>(a)</strong> instalar una app navegador de terceros en tvOS y abrir <code>http://&lt;IP&gt;:8888/visor</code> por LAN/VLAN, o <strong>(b)</strong> abrir <code>/visor</code> en un iPad/iPhone y enviarlo al Apple TV (manteniendo la computadora principal totalmente libre). Si buscas cero intervención manual y arranque automático por LAN pura, un Mini PC o Android TV Box suele ser más directo que tvOS.",
                },
                {
                  title: "5. Flujo tipo VLC / VLAN Audiovisual (OBS → NDI / SRT / RTSP → VLC)",
                  tag: "Estilo VLC Media Player",
                  body: "Si ya operas señalización digital por VLAN con <strong>VLC Media Player</strong> o decodificadores de video que NO tienen navegador web: abre <code>http://localhost:8888/visor</code> como <strong>Fuente de Navegador en OBS Studio</strong> (en la computadora principal) y transmite esa escena en tu VLAN usando <strong>SRT, RTSP o NDI</strong>. Así cualquier pantalla con VLC, Apple TV (app VLC/NDI) o decodificador IP recibe el video en tiempo real exacto.",
                },
              ],
            },
          ],
          tips: [
            "Puedes combinar libremente métodos en un mismo edificio: por ejemplo, proyector principal del santuario por HDMI directo + televisor del lobby por Mini PC en LAN (<code>/visor</code>) + iPad o tablet Android en el púlpito (<code>/letrador</code>) + transmisión en OBS.",
          ],
          related: ["lan-activar-qr", "conectar-proyector-visor", "letrador-ipad-obs"],
        },
        {
          id: "mando-control-celular",
          code: "6.3",
          title: "Control Remoto Celular (/mando) con una sola mano",
          level: "Red y pantallas",
          levelClass: "live",
          moduleKey: "mando",
          summary:
            "Dirige toda la proyección desde cualquier teléfono Android o iPhone (en cualquier navegador moderno), sincronizado en doble vía con la computadora principal y el Visor.",
          shotKey: "15_mando_movil",
          shotCaption: "Interfaz táctil /mando en celular mostrando el botón rojo ✖ Quitar video/diap y controles en vivo",
          layout: "mobile",
          keywords: ["mando", "celular", "telefono", "control remoto", "android", "iphone", "movil", "sincronizacion", "quitar video", "diap", "negro"],
          steps: [
            {
              spotId: "mando_header",
              title: "Cabecera en vivo, ✖ Quitar (Quitar video/diap), Audio y 🎛️ Ajustes",
              desc: "• <strong>Indicador verde + título:</strong> muestra la conexión activa y el contenido actual con vista previa de texto y referencia.<br/>• <strong>✖ Quitar (Quitar video/diap):</strong> aparece en rojo cuando hay YouTube o diapositivas activas para quitarlos en un toque y volver a tu fondo (restaurando tu texto previo).<br/>• <strong>🖥️ Principal / 📱 Aquí:</strong> en red pregunta y permite cambiar en cualquier momento si el audio sale por la Computadora Principal o el dispositivo.<br/>• <strong>🎛️ Ajustes:</strong> despliega <em>Iluminación</em>, <em>Transición y Velocidad</em>, <em>Mostrar versión</em>, <em>Tamaño versión (Visor externo)</em>, <em>Voz Bíblica y velocidad</em>, <em>Auto Máx / Fondo</em> y accesos a <strong>🎤 Púlpito</strong> y <strong>🖥️ Visor</strong>.",
            },
            {
              spotId: "mando_live_bar",
              title: "Botones táctiles rápidos de operación y emergencia",
              desc: "Siempre fijos en la parte superior para usar con el pulgar:<br/>• <strong>⏮ Anterior / ⏭ Siguiente:</strong> avanza o retrocede el versículo, estrofa visible, diapositiva o punto de bosquejo activo.<br/>• <strong>🧹 Sin texto:</strong> limpia el texto principal del Visor dejando el fondo.<br/>• <strong>📢 Sin aviso:</strong> retira el anuncio en cinta inferior.<br/>• <strong>⬛ Negro:</strong> pone la pantalla pública completamente en negro al instante.<br/>• <strong>🔊 Audio:</strong> silencia/activa el audio global (cambia a dorado al silenciar).",
            },
            {
              spotId: "mando_tabs",
              title: "5 pestañas completas y adaptativas en tu bolsillo",
              desc: "• <strong>📖 Biblia:</strong> filtros <code>Toda / A.T. / N.T.</code>, historial reciente en chips, lectura por clic con <code>🔊 Voz</code>, <code>⏹</code> detener y <code>⚡ Antif.</code><br/>• <strong>🎵 Cantos:</strong> todos los cantos, filtro rápido <strong>⭐ Lista del Culto</strong> y botón <code>⭐</code>.<br/>• <strong>🖼️ Fondos:</strong> botón <strong>🎲 Al azar</strong>, pegado de enlace <strong>♾ Loop</strong> YouTube y Play/Pausa/Reiniciar.<br/>• <strong>🎬 Presentar:</strong> cuadrícula táctil adaptable con YouTube (botón <strong>Limpiar</strong>), <strong>🎧 Audio</strong>, Diapositivas con <strong>🔎 Zoom (1×–3× y 9 cuadrantes)</strong> y Bosquejo.<br/>• <strong>📢 Avisos:</strong> <em>📜 Anuncios</em>, <em>📺 Notas</em> y <em>🕒 Reloj / Cuenta atrás / Cronómetro</em> con diálogo exclusivo (<em>Solo al Letrador</em> o <em>Pantalla Principal</em>), selector de <strong>4 esquinas</strong> y escala de tamaño.",
            },
            {
              spotId: "mando_content",
              title: "Sincronización bidireccional Computadora ↔ Celular ↔ Visor",
              desc: "Puedes empezar proyectando desde la computadora y continuar pasando versículos o controlando Solo Audio YT desde el celular (o viceversa): ambos se sincronizan al instante y reconectan automáticamente si bloqueas la pantalla.",
            },
          ],
          tips: [
            "Puedes abrir <code>/mando</code> tanto en Chrome, Safari, Firefox, Edge o Samsung Internet, e incluso añadirlo a la pantalla de inicio del teléfono para abrirlo como app táctil.",
          ],
          related: ["lan-activar-qr", "biblia-tts", "notas-anuncios"],
        },
        {
          id: "letrador-ipad-obs",
          code: "6.4",
          title: "Monitor de Púlpito (/letrador en iPad o tablet Android) y Cintillo OBS",
          level: "Red y pantallas",
          levelClass: "live",
          moduleKey: "letrador",
          summary:
            "Configura un monitor profesional de púlpito en cualquier iPad, tablet Android o laptop (en cualquier navegador moderno) con emparejamiento por PIN seguro y modo Cintillo para transmisiones.",
          shotKey: "16_letrador_ipad",
          shotCaption: "Stage Monitor /letrador en vista tablet mostrando texto actual, reloj y franja 'Siguiente'",
          layout: "ipad",
          keywords: ["letrador", "pulpito", "stage monitor", "ipad", "tablet", "android", "navegador", "pin", "apple tv", "obs", "vmix", "cintillo", "streaming"],
          steps: [
            {
              spotId: "letrador_head",
              title: "Emparejamiento por PIN de 4 dígitos (estilo Apple TV) y cabecera",
              desc: "Abre <code>http://&lt;IP&gt;:8888/letrador</code> (o escanea el QR de <em>Letrador</em>) desde un <strong>iPad, tablet Android o laptop en cualquier navegador moderno</strong> (Chrome, Safari, Edge, Firefox):<br/>1) La primera vez en LAN, la pantalla de la computadora principal muestra automáticamente un <strong>código PIN de 4 dígitos</strong> válido por 90 s (con opción <em>Rechazar</em> si es un dispositivo desconocido).<br/>2) Ingresas el PIN en la tablet y queda vinculada de forma persistente.<br/>3) En la cabecera superior muestra el tipo de contenido (Biblia / Canto / Bosquejo), la cita o título y el <strong>reloj en vivo</strong>.",
            },
            {
              spotId: "letrador_main",
              title: "Texto de alto contraste sin recortes y Temporizador exclusivo de Púlpito",
              desc: "Muestra el versículo, estrofa, punto de bosquejo o diapositiva activa auto-ajustado con zona segura sobre fondo oscuro para no encandilar al predicador ni a los músicos. Además recibe en exclusiva los <strong>Relojes, Cuentas atrás y Cronómetros</strong> enviados en modo <em>📖 Solo al Letrador</em> (en cualquiera de las 4 esquinas o en <em>Centro grande</em> sin tapar el texto).",
            },
            {
              spotId: "letrador_next",
              title: "Franja 'Siguiente' (anticipo automático)",
              desc: "Muestra siempre lo que viene a continuación —el siguiente versículo, la siguiente estrofa visible (saltando automáticamente las marcadas como <em>Ocultar</em>), el próximo punto de bosquejo o la miniatura de la siguiente diapositiva— para que alabanza y predicador nunca pierdan el hilo.",
            },
            {
              spotId: "letrador_strip_btn",
              title: "Vista Cintillo en tablet y ruta dedicada /obs para transmisión",
              desc: "• Pulsa <strong>Cintillo</strong> para alternar en la tablet al formato compacto de tercio inferior y usa <strong>↩ Monitor Púlpito</strong> para regresar.<br/>• <strong>Integración profesional con OBS Studio / vMix / Zoom:</strong> usa la ruta dedicada <code>http://&lt;IP&gt;:8888/obs</code> (configurable en vivo desde <strong>Configuración → 🎬 Cintillo OBS</strong>, ver capítulo 6.5) con fondo transparente directo sobre tus cámaras, Chroma Verde o plantilla <em>Reunión / Ponente</em>.",
            },
          ],
          tips: [
            "Puedes tener conectados simultáneamente un iPad en el púlpito para el pastor, una tablet Android para el equipo de alabanza y la fuente de Cintillo en OBS.",
          ],
          related: ["lan-activar-qr", "lan-pantallas-sin-hdmi", "mando-control-celular", "obs-cintillo-vivo"],
        },
        {
          id: "obs-cintillo-vivo",
          code: "6.5",
          title: "Cintillo Dedicado para OBS Studio (/obs) y Configurador Visual",
          level: "Red y pantallas",
          levelClass: "live",
          moduleKey: "obs",
          summary:
            "Agrega una única Fuente de Navegador /obs en OBS Studio y controla plantillas, tipografía, posición, colores y transparencia en vivo desde ProyekMedIA sin escribir CSS en OBS.",
          shotKey: "20_obs_config",
          shotCaption: "Configurador visual de Cintillo en Vivo para OBS Studio (/obs) con vista previa transparente",
          layout: "desktop",
          keywords: ["obs", "cintillo", "lower third", "streaming", "youtube live", "transparencia", "chroma", "browser source", "plantillas", "zoom", "teams", "google meet", "espejo", "camara virtual"],
          steps: [
            {
              spotId: "obs_url_copy",
              title: "Pegar una sola vez la ruta /obs en OBS Studio (y usar en Zoom, Teams o Meet)",
              desc: "En OBS Studio crea una <strong>Fuente de Navegador (Browser Source)</strong> en <code>1920×1080</code> con esta URL (<code>http://&lt;IP&gt;:8888/obs</code>) y deja el CSS vacío. Para enviar cintillos sobre tu cámara en <strong>Zoom, Microsoft Teams o Google Meet</strong>, activa <em>Iniciar Cámara Virtual</em> en OBS y selecciona <strong>OBS Virtual Camera</strong> como cámara en tu videollamada.",
            },
            {
              spotId: "obs_preview_presets",
              title: "Vista previa en vivo y 6 plantillas rápidas (incluye Reunión / Ponente)",
              desc: "Observa cómo aparecerá la transparencia encima de tu cámara y cambia al instante entre <em>Cintillo Oscuro</em>, <em>Cobalto Iglesia</em>, <em>Solo Texto Sombra</em>, <em>Caja Compacta</em>, <em>Chroma Verde</em> o <strong>Reunión / Ponente</strong> (esquina inferior izquierda para no tapar el rostro).",
            },
            {
              spotId: "obs_style_controls",
              title: "Ajustar fuente, posición, opacidad, Modo Espejo y cambios en vivo",
              desc: "Configura en tiempo real fuente, tamaño en px, posición, alineación, opacidad (<code>0%–100%</code>) y activa <strong>⇄ Modo Espejo horizontal</strong> únicamente si una cámara virtual o teleprompter envía el texto al revés a los asistentes (recuerda que Zoom/Teams/Meet invierten solo tu vista previa local). Activar o desactivar <em>Mostrar versión de la Biblia</em> o borrar texto se refleja <strong>en vivo sin recargar</strong> la fuente de OBS.",
            },
          ],
          related: ["letrador-ipad-obs", "configuracion-estilo"],
        },
      ],
    },
    {
      id: "config-ia-bd",
      num: 7,
      title: "Configuración, IA y Base de Datos",
      chapters: [
        {
          id: "configuracion-estilo",
          code: "7.1",
          title: "Configuración de proyección, tipografías offline, márgenes y voz",
          level: "Configuración",
          levelClass: "basic",
          moduleKey: "config",
          summary:
            "Ajusta la apariencia visual del Visor y de tu consola (fuentes sin Internet, colores, sombras, animaciones, márgenes, LAN y parámetros de Voz Offline).",
          shotKey: "17_configuracion",
          shotCaption: "Panel Configuración de Proyección con 4 bloques temáticos",
          layout: "desktop",
          keywords: ["configuracion", "fuente", "tipografia", "margenes", "animacion", "color", "sombra", "mayusculas", "negrilla", "voz"],
          steps: [
            {
              spotId: "cfg_style",
              title: "Opciones de Estilo, Tamaño de Interfaz, Púlpito Activo y Cintillo OBS",
              desc: "• <strong>Efectos y Borrar Texto al Cambiar Fondo:</strong> controla las transiciones y velocidades entre versículos.<br/>• <strong>Tamaño de texto de interfaz (<code>100%–124%</code>):</strong> ajusta la legibilidad de textos, botones y pestañas de tu consola sin recargar (cada consola en red guarda su propia escala).<br/>• <strong>Monitor de Púlpito (<code>Púlpito Activo</code>) y 🎬 Cintillo OBS:</strong> abre o sincroniza el monitor de púlpito <code>/letrador</code> o el configurador visual <code>/obs</code>.<br/>• <em>Tip:</em> Puedes cerrar Configuración haciendo clic fuera de la ventana, pulsando <code>Esc</code> o con <em>Cerrar</em>.",
            },
            {
              spotId: "cfg_text",
              title: "Tipografías offline, Tamaño del texto, Versión bíblica y contraste",
              desc: "Incluye 7 tipografías sans-serif legibles sin Internet (<em>Inter</em> predeterminada, <em>Atkinson Hyperlegible</em>, <em>Montserrat</em>, <em>Poppins</em>, <em>Lato</em>, <em>Roboto</em>, <em>Quicksand</em>) con vista previa en vivo. Ajusta en vivo el deslizador <strong>Tamaño del texto proyectado (40%–100%, centrado)</strong> sincronizado con la barra inferior y el botón <strong>Máx.</strong> / <strong>Tamaño Máximo Auto</strong> (sin desbordar ni el Visor ni el monitor interno), además de <strong>Negrilla</strong>, <strong>Mostrar versión de la Biblia</strong> con su deslizador <strong>Tamaño versión (solo Visor externo, 80%–200%)</strong>, <strong>Siempre Mayúsculas</strong>, <strong>Color Letra</strong> y <strong>Color Sombra</strong>. Para cambiar el color de tu consola usa <em>Apariencia ▾</em> en la barra superior.",
            },
            {
              spotId: "cfg_margins_lan",
              title: "Márgenes del Visor (anti-recorte) y acceso a Red LAN",
              desc: "Si tu televisor o proyector recorta los bordes (overscan), sube gradualmente los márgenes superior, inferior, izquierdo o derecho (0%–20%). El botón <strong>Márgenes mínimos (1.5%)</strong> restaura el máximo aprovechamiento de pantalla. Debajo tienes acceso directo para activar LAN o ver enlaces.",
            },
            {
              spotId: "cfg_tts",
              title: "Bloque de Voz Bíblica (Caché Offline), velocidades rápidas y respaldo automático",
              desc: "Selecciona entre las 4 voces neurales estilo YouVersion (<em>Alonso Latinoamérica predeterminada</em>, <em>Rodrigo · El Salvador</em>, <em>Lorena · El Salvador</em> y <em>Dalia · Latinoamérica</em> con caché MP3 permanente y respaldo automático a la voz en español de tu equipo si no hay internet), elige al instante la velocidad <strong>Lenta · Normal · Ágil</strong> (o ajuste fino <code>0.75</code>–<code>1.50</code>), prueba con <strong>Probar voz</strong> y guarda.",
            },
          ],
          related: ["biblia-tts", "conectar-proyector-visor"],
        },
        {
          id: "crear-ia",
          code: "7.2",
          title: "Crear IA: diseñar fondos HD, música ambiental y bosquejos propios",
          level: "Herramientas",
          levelClass: "basic",
          moduleKey: "crearfondos",
          summary:
            "Aprovecha 5 herramientas de inteligencia artificial de Google para producir tus propios fondos de video, imágenes sin marcas de agua, música y bosquejos, e importarlos directo a ProyekMedIA.",
          shotKey: "18_crear_ia",
          shotCaption: "Sección Crear IA con 5 herramientas guiadas y zona de importación directa",
          layout: "desktop",
          keywords: ["ia", "inteligencia artificial", "google flow", "vids", "pics", "flow music", "gemini", "crear fondos", "musica"],
          steps: [
            {
              spotId: "ia_list",
              title: "5 herramientas organizadas por objetivo creativo",
              desc: "• <strong>Google Flow:</strong> crea fondos animados cinematográficos 16:9 en movimiento suave.<br/>• <strong>Google Vids:</strong> intros, videos de anuncios semanales y cortinillas de bienvenida.<br/>• <strong>Google Pics:</strong> imágenes HD personalizadas para series de prédica sin marcas de agua.<br/>• <strong>Flow Music:</strong> pistas instrumentales y ambientales para momentos de oración o bienvenida.<br/>• <strong>Google Gemini:</strong> redacción de bosquejos estructurados listos para copiar y pegar en <em>Presentar → Bosquejo</em>, o ideas de anuncios.",
            },
            {
              spotId: "ia_guide",
              title: "Guía práctica de prompts y apertura directa en navegador",
              desc: "Al seleccionar cada herramienta verás qué puedes crear con ella, consejos de flujo de trabajo, el enlace directo copiable y el botón para abrirla en una ventana externa con tu cuenta Google.",
            },
            {
              spotId: "ia_upload",
              title: "Traer el fondo descargado directo a tu biblioteca",
              desc: "Sin abrir carpetas manualmente: elige si quieres guardarlo en <strong>Fondos de video</strong> o en <strong>Galería de Fondos</strong> y arrastra o selecciona tu archivo <code>.mp4</code>, <code>.png</code> o <code>.jpg</code> recién descargado. Quedará listo al instante para proyectar.",
            },
          ],
          related: ["fondos-gestor", "presentar-bosquejo"],
        },
        {
          id: "gestor-bd",
          code: "7.3",
          title: "Gestor BD: importar Biblias/Cancioneros, plantillas y respaldos .db",
          level: "Avanzado",
          levelClass: "basic",
          moduleKey: "updates",
          summary:
            "Mantén tus datos seguros y portables: oculta versiones sin borrarlas, importa Biblias y cancioneros desde Excel/CSV/JSON/XML/TXT/.bi y genera respaldos verificados en caliente.",
          shotKey: "19_gestor_bd",
          shotCaption: "Recursos y Base de Datos: 4 pestañas de administración, importador con vista previa y respaldo .db",
          layout: "desktop",
          keywords: ["base de datos", "gestor bd", "importar", "exportar", "csv", "json", "xml", "txt", "bi", "respaldo", "backup", "sqlite", "plantillas"],
          steps: [
            {
              spotId: "db_tabs",
              title: "Las 4 pestañas del Gestor de Base de Datos y ✨ Preparar con IA",
              desc: "• <strong>Biblias locales:</strong> ver instaladas, elegir principal, ocultar/mostrar, exportar o importar.<br/>• <strong>Biblias en línea (Offline 1-clic):</strong> traducciones libres listas para 1 clic offline, búsqueda de ediciones © y asistente gratuito para <strong>YouVersion Platform</strong> (NVI/NBLA/LBLA/AMP) y <strong>API.Bible Starter</strong> (NTV).<br/>• <strong>Cancioneros e Importación:</strong> crear cancioneros propios, usar el asistente <strong>✨ Preparar con IA</strong> (Prompt Maestro para Gemini/ChatGPT) e importar lotes masivos en TXT, CSV o JSON.<br/>• <strong>Plantillas y Parámetros:</strong> descarga directa de plantillas de ejemplo listas en CSV, JSON, XML y TXT.",
            },
            {
              spotId: "db_backup",
              title: "Respaldo seguro en caliente (.db) y copias en biblioteca/",
              desc: "• <strong>Descargar Respaldo .db:</strong> genera una copia consistente (WAL-safe vía <code>sqlite3 backup</code>) de toda tu base de datos lista para guardar en USB o Google Drive.<br/>• <strong>Respaldar en biblioteca/:</strong> exporta copias portátiles legibles de tus Biblias y cancioneros a la carpeta <code>biblioteca/</code>.<br/>• Desde terminal también dispones del script <code>./backup_db.sh</code> (verifica integridad y rota automáticamente las últimas 10 copias).",
            },
            {
              spotId: "db_installed",
              title: "Ocultar sin perder datos, caché temporal (14 días) y guía rápida",
              desc: "En la columna izquierda puedes ocultar Biblias del menú sin borrar versículos, definir la Biblia principal (<code>RV1960</code> se mantiene protegida como base) y administrar la lista <strong>Capítulos guardados offline (Caché de Biblias en Línea)</strong> con fecha de expiración transparente (<strong>máximo 14 días</strong> en ediciones con copyright) y botón <strong>Abrir / Proyectar</strong> en 1 clic.",
            },
            {
              spotId: "db_import",
              title: "Alternativa limpia y legal: módulos propios, YouVersion Platform o API.Bible",
              desc: "Si tu congregación posee o adquiere módulos bíblicos en formato <code>.csv</code>, <code>.txt</code> (<code>libro|cap|ver|texto</code>), <code>.json</code>, <code>.xml</code> o <code>.bi</code>, puedes subirlos aquí con vista previa (o colocarlos en <code>biblioteca/biblias/</code> para instalarlos al instante bajo responsabilidad ministerial de tu iglesia). Y si prefieres no mantener archivos externos de traducciones protegidas, entra a <strong>Biblias en línea → 🔑 Conectar Biblias gratis</strong> para enlazar tus llaves gratuitas de <strong>YouVersion Platform</strong> (<em>NVI, NBLA, LBLA, AMP</em>) o <strong>API.Bible Starter</strong> (<em>NTV</em>). Al importar canciones hacia un cancionero existente, <strong>omite automáticamente duplicados</strong> comparando títulos normalizados.",
            },
          ],
          tips: [
            "Si llevas el archivo <code>proyekmedia.db</code> (obtenido con <em>Descargar Respaldo .db</em>) a otra computadora con ProyekMedIA, migrarás en segundos tus Biblias, cancioneros, Lista del Culto, Bosquejos y ajustes.",
          ],
          related: ["biblia-online", "canciones-proyectar"],
        },
      ],
    },
    {
      id: "atajos-soporte",
      num: 8,
      title: "Atajos y Solución de Problemas",
      chapters: [
        {
          id: "atajos-teclado",
          code: "8.1",
          title: "Guía rápida de atajos de teclado",
          level: "Referencia rápida",
          levelClass: "basic",
          moduleKey: "general",
          summary:
            "Controla la proyección con rapidez y precisión sin levantar las manos del teclado.",
          shotKey: null,
          keywords: ["atajos", "teclado", "flechas", "escape", "f1", "shortcuts", "enter", "windows", "macos", "fondos", "pantalla negra", "borrar texto", "alt", "option", "shift"],
          shortcuts: [
            { keys: "Option + Shift + F (macOS) / Alt + Shift + F (Windows)", where: "Consola principal (en cualquier pantalla)", action: "Mostrar u ocultar la ventana flotante de Fondos sin interrumpir la proyección." },
            { keys: "Option + Shift + N (macOS) / Alt + Shift + N (Windows)", where: "Consola principal (fuera de buscadores o modales)", action: "Activar o desactivar Pantalla Negra al instante sin perder el texto ni el fondo seleccionado." },
            { keys: "Option + Shift + X (macOS) / Alt + Shift + X (Windows)", where: "Consola principal (fuera de buscadores o modales)", action: "Borrar / ocultar el texto proyectado (mantiene el fondo activo y ofrece Deshacer por 5 s)." },
            { keys: "Option + Shift + A (macOS) / Alt + Shift + A (Windows)", where: "Consola principal (fuera de buscadores o modales)", action: "Borrar / ocultar la cinta inferior de anuncios (con botón Deshacer por 5 s)." },
            { keys: "↓ · → · PageDown", where: "Biblia / Canciones / Presentar (PDF, PPTX, Bosquejo)", action: "Proyectar el siguiente versículo, estrofa visible (salta Ocultar), diapositiva o punto de bosquejo." },
            { keys: "↑ · ← · PageUp", where: "Biblia / Canciones / Presentar", action: "Retroceder al versículo, estrofa visible, diapositiva o punto anterior." },
            { keys: "Enter", where: "Buscadores (Biblia, YouTube, Imágenes, Biblias Online)", action: "Ejecutar búsqueda o saltar directo a la cita bíblica escrita (ej. Juan 3:16)." },
            { keys: "Esc", where: "Ventana flotante Fondos, Música / Audio o cualquier diálogo modal", action: "Cerrar la ventana flotante o diálogo abierto sin salir de Pantalla completa." },
            { keys: "F1", where: "Cualquier pantalla de la consola principal", action: "Abrir este Manual directamente en el capítulo de la pantalla donde estás trabajando." },
            { keys: "Cmd + V (macOS) / Ctrl + V (Windows)", where: "Ayuda → Pestaña Feedback", action: "Pegar una captura de pantalla desde el portapapeles directamente como adjunto del reporte." },
            { keys: "Win + P", where: "Escritorio Windows", action: "Cambiar rápidamente el proyector al modo 'Ampliar' (Pantalla Extendida)." },
          ],
          tips: [
            "Cuando estás escribiendo dentro de un buscador o cuadro de texto, las flechas del teclado mueven el cursor de escritura normalmente sin cambiar la proyección accidentalmente.",
          ],
          related: ["primer-culto-5-min", "solucion-problemas-faq"],
        },
        {
          id: "solucion-problemas-faq",
          code: "8.2",
          title: "Solución rápida de problemas frecuentes (FAQ)",
          level: "Soporte",
          levelClass: "basic",
          moduleKey: "general",
          summary:
            "Diagnóstico directo para resolver en segundos los incidentes más comunes antes o durante un servicio (macOS, Windows, iPad, tablet Android y red LAN).",
          shotKey: null,
          keywords: ["problemas", "faq", "ayuda", "error", "video negro", "no conecta", "visor", "proyector", "wifi", "vlan", "audio", "voz", "windows", "macos", "android", "ipad"],
          faqs: [
            {
              q: "Al pulsar Abrir Visor aparece en mi misma pantalla y no en el proyector",
              a: "Verifica que la pantalla secundaria esté en modo <strong>Pantalla Extendida</strong> (no duplicar/espejo): en macOS entra a <em>Ajustes del Sistema → Pantallas → Usar como: Pantalla extendida</em>; en Windows pulsa <code>Win + P</code> y elige <strong>Ampliar</strong>. Revisa también que tu navegador permita ventanas emergentes (pop-ups) para <code>localhost:8888</code>.",
            },
            {
              q: "Un video de fondo se ve negro o no muestra miniatura en Chrome / Edge / Arc",
              a: "Comprueba dos puntos: <strong>1)</strong> En la configuración de tu navegador (<code>chrome://settings/system</code> o <code>edge://settings/system</code>), asegúrate de tener <strong>ACTIVADA</strong> la aceleración por hardware / gráficos. <strong>2)</strong> Entra a <strong>Cambiar Fondo</strong>, filtra por <em>Requieren conversión</em> y usa el conversor 1-clic a <code>MP4 H.264 +faststart</code>.",
            },
            {
              q: "El celular, iPad, tablet Android u otra PC no logran abrir /mando, /letrador o /visor",
              a: "Verifica estos 4 pasos: <strong>1)</strong> Arriba debe decir <code>📡 LAN: On</code>. <strong>2)</strong> Ambos dispositivos deben estar en la misma red WiFi/Ethernet (sin <em>Client Isolation / Red de invitados</em>), o si usas VLANs separadas, debe existir una regla permitiendo <strong>TCP puerto 8888</strong> hacia el equipo servidor. <strong>3)</strong> Permite Python en el firewall de macOS o Windows. <strong>4)</strong> Abre el enlace en cualquier navegador moderno actualizado (Chrome, Safari, Edge, Firefox).",
            },
            {
              q: "¿Puedo proyectar /visor en una pantalla lejana sin cable HDMI ni AirPlay?",
              a: "Sí. Conecta a esa pantalla una computadora auxiliar (laptop/Mini PC/Raspberry Pi), un iPad o tablet Android, o un Smart TV/Android TV/Fire TV con app de navegador y abre <code>http://&lt;IP&gt;:8888/visor</code>. Si tu instalación usa flujos tipo VLC por VLAN, puedes abrir <code>/visor</code> en OBS Studio y reenviarlo por NDI/SRT/RTSP. Mira el detalle completo en <button type=\"button\" class=\"manual-inline-link\" data-nav-chapter=\"lan-pantallas-sin-hdmi\">6.2 Proyectar en pantallas por LAN</button>.",
            },
            {
              q: "Después de proyectar YouTube o diapositivas el fondo quedó muy brillante u oscuro (o quiero quitarlos desde el celular)",
              a: "En la computadora pulsa <strong>↩ Volver a fondo</strong> en la barra superior; desde el celular en <code>/mando</code> pulsa el botón rojo <strong>✖ Quitar</strong> arriba a la derecha. Ambos quitan la presentación y restauran tu fondo normal con su brillo y texto anterior.",
            },
            {
              q: "Al operar desde la Consola en Red o desde el celular (/mando), ¿por qué bocinas suena el audio o no veo los botones de abajo?",
              a: "Al abrir la consola completa o <code>/mando</code> por red WiFi, ProyekMedIA te pregunta si <strong>Música / Audio</strong> y la <strong>Voz Bíblica</strong> deben reproducirse en la <strong>Computadora Principal</strong> (recomendado para cabina) o en <strong>Este dispositivo</strong>; puedes cambiarlo cuando quieras arriba (<code>Audio: Principal / Aquí</code>). Si usas la Consola en Red en una pantalla baja o tablet y no caben los botones inferiores, pulsa <strong>Pantalla completa</strong> arriba a la derecha o desliza hacia abajo (la vista activa scroll automático en red).",
            },
            {
              q: "La Voz Bíblica Offline no suena al hacer clic en un versículo",
              a: "Comprueba que: <strong>1)</strong> La barra sobre la lectura muestre <strong>🔊 Voz: On</strong> (arranca en <em>Off</em> por seguridad). <strong>2)</strong> El botón global <strong>🔇 Silenciar todo</strong> en la barra superior no esté activo (si lo está, ProyekMedIA te mostrará un aviso con el botón directo <strong>Activar sonido</strong>). <strong>3)</strong> Si <strong>⚡ Antifonal</strong> está encendido, recuerda que los versículos impares se silencian intencionalmente y solo suenan los pares y el último. <strong>4)</strong> Verifica si tu dispositivo remoto está configurado en <em>Principal</em> o <em>Aquí</em> y sube el volumen correspondiente.",
            },
            {
              q: "Quiero reportar un fallo nuevo o proponer una mejora para la siguiente versión",
              a: "Haz clic directo en el botón <strong>Feedback</strong> en la esquina superior derecha de la consola (o entra al icono <strong>?</strong> de <em>Ayuda → Feedback</em>). Describe lo sucedido, pega una captura con <code>Cmd+V</code> (macOS) o <code>Ctrl+V</code> (Windows) y envíalo: llega por correo con el diagnóstico técnico sanitizado y, si no tienes Internet en ese momento, queda guardado en la cola local para reenviarlo luego.",
            },
            {
              q: "¿Cómo cierro ProyekMedIA por completo para no dejar el Visor ni el servidor abiertos?",
              a: "Haz clic en el <strong>botón rojo de encendido</strong> (<code>Cerrar ProyekMedIA</code>) ubicado abajo a la izquierda en la barra lateral y presiona <strong>Sí, cerrar todo</strong> en la ventana de confirmación. Cerrar únicamente con la <code>✕</code> o círculo rojo superior de la ventana del navegador cierra la vista de la consola, mientras que el botón rojo interno apaga limpiamente el Visor, el Letrador y el servidor local.",
            },
          ],
          related: ["lan-pantallas-sin-hdmi", "biblia-tts", "atajos-teclado"],
        },
      ],
    },
  ],
};

/* === PROYEKMEDIA_MANUAL_VIDEOS_START === */
window.PROYEKMEDIA_MANUAL_VIDEOS = {
  "categories": {
    "1": {
      "cat_id": "cat01",
      "cat_num": 1,
      "title": "1. Primeros Pasos (Desde Cero)",
      "web_video": "/static/manual/videos/tut_cat01.mp4",
      "total_dur_s": 34.504,
      "segments": [
        {
          "code": "1.1",
          "title": "1.1 Mapa general de la interfaz",
          "start_sec": 0.0,
          "end_sec": 12.32
        },
        {
          "code": "1.2",
          "title": "1.2 Conectar el proyector y abrir el Visor",
          "start_sec": 12.32,
          "end_sec": 23.48
        },
        {
          "code": "1.3",
          "title": "1.3 Checklist de tu primer servicio en 5 minutos",
          "start_sec": 23.48,
          "end_sec": 34.5
        }
      ]
    },
    "2": {
      "cat_id": "cat02",
      "cat_num": 2,
      "title": "2. Biblia y Voz Offline",
      "web_video": "/static/manual/videos/tut_cat02.mp4",
      "total_dur_s": 33.018,
      "segments": [
        {
          "code": "2.1",
          "title": "2.1 Buscar citas rápidas, frases exactas e historial",
          "start_sec": 0.0,
          "end_sec": 10.82
        },
        {
          "code": "2.2",
          "title": "2.2 Más Biblias en línea, YouVersion y API.Bible",
          "start_sec": 10.82,
          "end_sec": 21.54
        },
        {
          "code": "2.3",
          "title": "2.3 Lectura por Voz Offline, estilos YouVersion y Modo Antifonal",
          "start_sec": 21.54,
          "end_sec": 33.02
        }
      ]
    },
    "3": {
      "cat_id": "cat03",
      "cat_num": 3,
      "title": "3. Canciones y Alabanza",
      "web_video": "/static/manual/videos/tut_cat03.mp4",
      "total_dur_s": 19.669,
      "segments": [
        {
          "code": "3.1",
          "title": "3.1 Buscar cantos, proyectar estrofas y armar la Lista del Culto",
          "start_sec": 0.0,
          "end_sec": 9.56
        },
        {
          "code": "3.2",
          "title": "3.2 Editor paralelo en vivo y Corrector Ortográfico",
          "start_sec": 9.56,
          "end_sec": 19.67
        }
      ]
    },
    "4": {
      "cat_id": "cat04",
      "cat_num": 4,
      "title": "4. Fondos, Videos y Medios",
      "web_video": "/static/manual/videos/tut_cat04.mp4",
      "total_dur_s": 22.6,
      "segments": [
        {
          "code": "4.1",
          "title": "4.1 Selector rápido Fondos (en vivo) y YouTube Loop",
          "start_sec": 0.0,
          "end_sec": 11.05
        },
        {
          "code": "4.2",
          "title": "4.2 Música y Audio Local, Bancos MP4 gratis y Conversor",
          "start_sec": 11.05,
          "end_sec": 22.6
        }
      ]
    },
    "5": {
      "cat_id": "cat05",
      "cat_num": 5,
      "title": "5. Presentar, Notas y Anuncios",
      "web_video": "/static/manual/videos/tut_cat05.mp4",
      "total_dur_s": 41.861,
      "segments": [
        {
          "code": "5.1",
          "title": "5.1 Proyectar YouTube sin anuncios y conservar texto previo",
          "start_sec": 0.0,
          "end_sec": 10.27
        },
        {
          "code": "5.2",
          "title": "5.2 Presentar PDF, PowerPoint, Slides, Canva y Lupa en vivo",
          "start_sec": 10.27,
          "end_sec": 20.85
        },
        {
          "code": "5.3",
          "title": "5.3 Creador de Bosquejos e importador de documentos",
          "start_sec": 20.85,
          "end_sec": 30.06
        },
        {
          "code": "5.4",
          "title": "5.4 Reloj, Notas y Anuncios con botón dual rojo Quitar del Visor",
          "start_sec": 30.06,
          "end_sec": 41.86
        }
      ]
    },
    "6": {
      "cat_id": "cat06",
      "cat_num": 6,
      "title": "6. Red Local (LAN), Pantallas, Celular y Púlpito",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "total_dur_s": 59.119,
      "segments": [
        {
          "code": "6.1",
          "title": "6.1 Activar Red Local LAN y códigos QR sin internet",
          "start_sec": 0.0,
          "end_sec": 13.32
        },
        {
          "code": "6.2",
          "title": "6.2 Proyectar en pantallas o TVs por Red Local sin HDMI",
          "start_sec": 13.32,
          "end_sec": 26.38
        },
        {
          "code": "6.3",
          "title": "6.3 Control Remoto desde el Celular",
          "start_sec": 26.38,
          "end_sec": 36.73
        },
        {
          "code": "6.4",
          "title": "6.4 Monitor de Púlpito en iPad o Tablet con PIN",
          "start_sec": 36.73,
          "end_sec": 47.57
        },
        {
          "code": "6.5",
          "title": "6.5 Cintillo dedicado para OBS Studio y Reuniones",
          "start_sec": 47.57,
          "end_sec": 59.12
        }
      ]
    },
    "7": {
      "cat_id": "cat07",
      "cat_num": 7,
      "title": "7. Configuración, IA y Base de Datos",
      "web_video": "/static/manual/videos/tut_cat07.mp4",
      "total_dur_s": 36.238,
      "segments": [
        {
          "code": "7.1",
          "title": "7.1 Configuración, escala, márgenes y velocidades de Voz",
          "start_sec": 0.0,
          "end_sec": 12.15
        },
        {
          "code": "7.2",
          "title": "7.2 Crear medios con Inteligencia Artificial (Crear IA)",
          "start_sec": 12.15,
          "end_sec": 23.82
        },
        {
          "code": "7.3",
          "title": "7.3 Gestor BD, Biblias libres, YouVersion y Respaldos",
          "start_sec": 23.82,
          "end_sec": 36.24
        }
      ]
    },
    "8": {
      "cat_id": "cat08",
      "cat_num": 8,
      "title": "8. Atajos, Solución de Problemas y Feedback",
      "web_video": "/static/manual/videos/tut_cat08.mp4",
      "total_dur_s": 21.089,
      "segments": [
        {
          "code": "8.1",
          "title": "8.1 Atajos de teclado y videotutorial por capítulo",
          "start_sec": 0.0,
          "end_sec": 11.21
        },
        {
          "code": "8.2",
          "title": "8.2 Preguntas frecuentes, Información y Feedback",
          "start_sec": 11.21,
          "end_sec": 21.09
        }
      ]
    }
  },
  "chapters": {
    "1.1": {
      "cat_id": "cat01",
      "web_video": "/static/manual/videos/tut_cat01.mp4",
      "start_sec": 0.0,
      "end_sec": 12.32,
      "voice_dur_s": 11.517,
      "scene_dur_s": 12.317,
      "chapter_title": "1.1 Mapa general de la interfaz",
      "display_text": "Bienvenido a ProyekMedIA. A la izquierda tienes los módulos, Ayuda, Información y el botón para cerrar; arriba Apariencia, Fondos, Música y Audio, Pantalla completa y Feedback."
    },
    "1.2": {
      "cat_id": "cat01",
      "web_video": "/static/manual/videos/tut_cat01.mp4",
      "start_sec": 12.32,
      "end_sec": 23.48,
      "voice_dur_s": 10.412,
      "scene_dur_s": 11.162,
      "chapter_title": "1.2 Conectar el proyector y abrir el Visor",
      "display_text": "Para salir al aire pulsa Abrir Visor. Abajo ajustas Iluminación y Tamaño texto siempre centrado, o usas Borrar Texto, Borrar Anuncios y Pantalla Negra."
    },
    "1.3": {
      "cat_id": "cat01",
      "web_video": "/static/manual/videos/tut_cat01.mp4",
      "start_sec": 23.48,
      "end_sec": 34.5,
      "voice_dur_s": 10.225,
      "scene_dur_s": 11.025,
      "chapter_title": "1.3 Checklist de tu primer servicio en 5 minutos",
      "display_text": "En la pantalla de Inicio tienes tu guía rápida en tres pasos: abre el Visor, elige un fondo visual y proyecta tus citas bíblicas o la Lista del Culto."
    },
    "2.1": {
      "cat_id": "cat02",
      "web_video": "/static/manual/videos/tut_cat02.mp4",
      "start_sec": 0.0,
      "end_sec": 10.82,
      "voice_dur_s": 10.022,
      "scene_dur_s": 10.822,
      "chapter_title": "2.1 Buscar citas rápidas, frases exactas e historial",
      "display_text": "En Biblia, busca una cita directa o selecciona un libro del Antiguo o Nuevo Testamento, haz clic en el capítulo y luego en el versículo para proyectarlo."
    },
    "2.2": {
      "cat_id": "cat02",
      "web_video": "/static/manual/videos/tut_cat02.mp4",
      "start_sec": 10.82,
      "end_sec": 21.54,
      "voice_dur_s": 9.965,
      "scene_dur_s": 10.715,
      "chapter_title": "2.2 Más Biblias en línea, YouVersion y API.Bible",
      "display_text": "Pulsa Más Biblias para instalar versiones libres en un clic sin internet, conectar gratis YouVersion o API.Bible y proyectar capítulos completos con resalte."
    },
    "2.3": {
      "cat_id": "cat02",
      "web_video": "/static/manual/videos/tut_cat02.mp4",
      "start_sec": 21.54,
      "end_sec": 33.02,
      "voice_dur_s": 10.681,
      "scene_dur_s": 11.481,
      "chapter_title": "2.3 Lectura por Voz Offline, estilos YouVersion y Modo Antifonal",
      "display_text": "En la barra de Voz Bíblica activa Voz On para narrar cada versículo sin internet, usa Preparar audio anticipadamente o alterna con la congregación en modo Antifonal."
    },
    "3.1": {
      "cat_id": "cat03",
      "web_video": "/static/manual/videos/tut_cat03.mp4",
      "start_sec": 0.0,
      "end_sec": 9.56,
      "voice_dur_s": 8.761,
      "scene_dur_s": 9.561,
      "chapter_title": "3.1 Buscar cantos, proyectar estrofas y armar la Lista del Culto",
      "display_text": "En Canciones, busca el coro o canto que necesitas, muéstralo en pantalla dando clic en cada letra o estrofa, y agrégalo a la Lista del Culto."
    },
    "3.2": {
      "cat_id": "cat03",
      "web_video": "/static/manual/videos/tut_cat03.mp4",
      "start_sec": 9.56,
      "end_sec": 19.67,
      "voice_dur_s": 9.308,
      "scene_dur_s": 10.108,
      "chapter_title": "3.2 Editor paralelo en vivo y Corrector Ortográfico",
      "display_text": "Al crear o editar un canto en paralelo, importa la letra desde internet y pulsa Ortografía y Mayúsculas para corregir tildes y nombres divinos al instante."
    },
    "4.1": {
      "cat_id": "cat04",
      "web_video": "/static/manual/videos/tut_cat04.mp4",
      "start_sec": 0.0,
      "end_sec": 11.05,
      "voice_dur_s": 10.246,
      "scene_dur_s": 11.046,
      "chapter_title": "4.1 Selector rápido Fondos (en vivo) y YouTube Loop",
      "display_text": "En Fondos destaca arriba el buscador de Fondos locales separado de YouTube Loop; elige visuales al azar o pulsa Escape para cerrarlo sin salir de pantalla completa."
    },
    "4.2": {
      "cat_id": "cat04",
      "web_video": "/static/manual/videos/tut_cat04.mp4",
      "start_sec": 11.05,
      "end_sec": 22.6,
      "voice_dur_s": 10.754,
      "scene_dur_s": 11.554,
      "chapter_title": "4.2 Música y Audio Local, Bancos MP4 gratis y Conversor",
      "display_text": "Arriba en Música y Audio reproduce pistas locales en cualquier formato o música de YouTube, limpia búsquedas recientes y vincula carpetas o Bancos MP4 gratis."
    },
    "5.1": {
      "cat_id": "cat05",
      "web_video": "/static/manual/videos/tut_cat05.mp4",
      "start_sec": 0.0,
      "end_sec": 10.27,
      "voice_dur_s": 9.517,
      "scene_dur_s": 10.267,
      "chapter_title": "5.1 Proyectar YouTube sin anuncios y conservar texto previo",
      "display_text": "En Presentar proyecta YouTube sin anuncios, limpia búsquedas al instante, o usa Quitar presentación para volver a tu fondo conservando tu versículo previo."
    },
    "5.2": {
      "cat_id": "cat05",
      "web_video": "/static/manual/videos/tut_cat05.mp4",
      "start_sec": 10.27,
      "end_sec": 20.85,
      "voice_dur_s": 9.882,
      "scene_dur_s": 10.582,
      "chapter_title": "5.2 Presentar PDF, PowerPoint, Slides, Canva y Lupa en vivo",
      "display_text": "En PDF, PowerPoint, Google Slides o Canva proyecta tus diapositivas sin Office instalado y amplía detalles en vivo con la Lupa y sus nueve cuadrantes."
    },
    "5.3": {
      "cat_id": "cat05",
      "web_video": "/static/manual/videos/tut_cat05.mp4",
      "start_sec": 20.85,
      "end_sec": 30.06,
      "voice_dur_s": 8.512,
      "scene_dur_s": 9.212,
      "chapter_title": "5.3 Creador de Bosquejos e importador de documentos",
      "display_text": "El creador de Bosquejos convierte tus notas o archivos Word y PDF en láminas listas para proyectar punto por punto durante el mensaje."
    },
    "5.4": {
      "cat_id": "cat05",
      "web_video": "/static/manual/videos/tut_cat05.mp4",
      "start_sec": 30.06,
      "end_sec": 41.86,
      "voice_dur_s": 11.0,
      "scene_dur_s": 11.8,
      "chapter_title": "5.4 Reloj, Notas y Anuncios con botón dual rojo Quitar del Visor",
      "display_text": "En Notas y Anuncios proyecta Reloj, Cuenta atrás, Cronómetro, Notas o Cintillos; al estar al aire, su mismo botón cambia a rojo Quitar del Visor para retirarlo al instante."
    },
    "6.1": {
      "cat_id": "cat06",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "start_sec": 0.0,
      "end_sec": 13.32,
      "voice_dur_s": 12.567,
      "scene_dur_s": 13.317,
      "chapter_title": "6.1 Activar Red Local LAN y códigos QR sin internet",
      "display_text": "Al pulsar Red Local LAN en la barra superior, ProyekMedIA habilita el acceso por Wi-Fi y genera códigos QR sin internet para conectar celulares, tablets y pantallas."
    },
    "6.2": {
      "cat_id": "cat06",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "start_sec": 13.32,
      "end_sec": 26.38,
      "voice_dur_s": 12.358,
      "scene_dur_s": 13.058,
      "chapter_title": "6.2 Proyectar en pantallas o TVs por Red Local sin HDMI",
      "display_text": "Cualquier Smart TV, Apple TV, iPad, tablet Android o computadora en la misma red puede abrir el enlace del Visor en su navegador para proyectar sin cables HDMI."
    },
    "6.3": {
      "cat_id": "cat06",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "start_sec": 26.38,
      "end_sec": 36.73,
      "voice_dur_s": 9.658,
      "scene_dur_s": 10.358,
      "chapter_title": "6.3 Control Remoto desde el Celular",
      "display_text": "Desde el Control Remoto en tu celular maneja Biblia, Antifonal, Lista del Culto, Fondos al azar, Lupa y Temporizadores, sonando en la Computadora Principal."
    },
    "6.4": {
      "cat_id": "cat06",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "start_sec": 36.73,
      "end_sec": 47.57,
      "voice_dur_s": 10.133,
      "scene_dur_s": 10.833,
      "chapter_title": "6.4 Monitor de Púlpito en iPad o Tablet con PIN",
      "display_text": "El Monitor de Púlpito en iPad o tablet muestra al predicador el texto sin recortes, cuenta atrás exclusiva y el anticipo de la siguiente estrofa con PIN."
    },
    "6.5": {
      "cat_id": "cat06",
      "web_video": "/static/manual/videos/tut_cat06.mp4",
      "start_sec": 47.57,
      "end_sec": 59.12,
      "voice_dur_s": 10.753,
      "scene_dur_s": 11.553,
      "chapter_title": "6.5 Cintillo dedicado para OBS Studio y Reuniones",
      "display_text": "Con el configurador visual para OBS Studio personaliza en vivo tu cintillo transparente, la plantilla Reunión o Ponente y copia su enlace para transmitir."
    },
    "7.1": {
      "cat_id": "cat07",
      "web_video": "/static/manual/videos/tut_cat07.mp4",
      "start_sec": 0.0,
      "end_sec": 12.15,
      "voice_dur_s": 11.348,
      "scene_dur_s": 12.148,
      "chapter_title": "7.1 Configuración, escala, márgenes y velocidades de Voz",
      "display_text": "En Configuración ajustas tamaño de interfaz, tipografías sin internet, tamaño del texto proyectado, escala de cita bíblica, márgenes y la Voz Bíblica con sus tres velocidades."
    },
    "7.2": {
      "cat_id": "cat07",
      "web_video": "/static/manual/videos/tut_cat07.mp4",
      "start_sec": 12.15,
      "end_sec": 23.82,
      "voice_dur_s": 10.921,
      "scene_dur_s": 11.671,
      "chapter_title": "7.2 Crear medios con Inteligencia Artificial (Crear IA)",
      "display_text": "El módulo Crear IA reúne accesos directos a Google Flow, Vids, Pics, Flow Music y Gemini junto con una zona rápida para importar tus creaciones al fondo."
    },
    "7.3": {
      "cat_id": "cat07",
      "web_video": "/static/manual/videos/tut_cat07.mp4",
      "start_sec": 23.82,
      "end_sec": 36.24,
      "voice_dur_s": 11.619,
      "scene_dur_s": 12.419,
      "chapter_title": "7.3 Gestor BD, Biblias libres, YouVersion y Respaldos",
      "display_text": "En Gestor BD instala Biblias libres en un clic, conecta gratis YouVersion o API.Bible, importa cancioneros y descarga respaldos completos de tu base de datos."
    },
    "8.1": {
      "cat_id": "cat08",
      "web_video": "/static/manual/videos/tut_cat08.mp4",
      "start_sec": 0.0,
      "end_sec": 11.21,
      "voice_dur_s": 10.409,
      "scene_dur_s": 11.209,
      "chapter_title": "8.1 Atajos de teclado y videotutorial por capítulo",
      "display_text": "Abre Ayuda con F1, usa Alt o Option más Shift con F para Fondos, N para Pantalla Negra, X para Borrar Texto y las flechas para avanzar."
    },
    "8.2": {
      "cat_id": "cat08",
      "web_video": "/static/manual/videos/tut_cat08.mp4",
      "start_sec": 11.21,
      "end_sec": 21.09,
      "voice_dur_s": 9.08,
      "scene_dur_s": 9.88,
      "chapter_title": "8.2 Preguntas frecuentes, Información y Feedback",
      "display_text": "Si tienes dudas consulta las preguntas frecuentes, revisa Licencias y Donaciones en Información, o pulsa Feedback arriba a la derecha para enviarnos tu reporte."
    }
  }
};
