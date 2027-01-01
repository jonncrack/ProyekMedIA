# ProyekMedIA (`v1.0.4`)

Plataforma multimedia y de proyección litúrgica portable y gratuita para iglesias (**Windows, macOS y Linux**): Biblia con búsqueda FTS5 y 4 voces neurales estilo YouVersion (*Alonso, Rodrigo, Lorena y Dalia* con caché MP3 permanente + respaldo automático del sistema sin internet), Biblias en Línea por licencia (traducciones libres offline en 1 clic, capítulos completos con resalte de cita y caché temporal de 14 días, y conectores oficiales BYOK **YouVersion Platform** para `NVI`/`NBLA`/`LBLA`/`AMP` + **API.Bible Starter** para `NTV`), Cancioneros con **Asistente de Prompt Maestro de IA** para importar tus propios coros en lote, Lista del Culto reordenable y Corrector ES LatAm/EN + Divinidad, Fondos y Medios HD con YouTube Loop y placa `EN VIVO`, Audio YouTube/Local persistente solo en consola (`🎧 Música / Audio`), Presentaciones PDF/PPTX/Slides/Canva con Lupa `1×–3×`, Bosquejos importables, Reloj / Cuenta atrás / Cronómetro con enrutamiento exclusivo al **Monitor de Púlpito** o **Pantalla Principal** (diálogo de 2 opciones, 4 esquinas con zona segura y escala `60%–170%`), Notas y Anuncios progresivos, Pantalla Negra sincronizada, Cintillo OBS dedicado `/obs`, Monitor de Púlpito `/letrador`, Control Remoto Celular `/mando` por QR offline, Manual Interactivo (24 capítulos, 20 capturas `.webp` y **8 videotutoriales `16:9` a `60 fps`**) y módulo de Feedback.

> Creado por **jOnNcRaCk** · Desarrollado con Google Antigravity.  
> **ProyekMedIA es 100% gratuito y NO está a la venta.**

---

## 1. Descargas Oficiales (`v1.0.4`)

Descarga el paquete correspondiente a tu sistema operativo desde **[GitHub Releases](https://github.com/jonncrack/ProyekMedIA/releases/latest)** *(o desde el [espejo en Google Drive](https://drive.google.com/drive/folders/1w9qzHNeGvT-G8vtlcL9qhrlwC54MzVtr) si tu red tiene restricciones hacia GitHub)*:

| Sistema Operativo | Archivo Portable | Cómo iniciar |
|---|---|---|
| **Windows 10 / 11 (64 bits)** | `ProyekMedIA-v1.0.4-Windows-x64-Portable.zip` | Extrae la carpeta completa (ideal en `C:\ProyekMedIA\`) y haz doble clic en **`Iniciar_ProyekMedIA.vbs`** *(no requiere instalar Python ni permisos de administrador)*. |
| **macOS (Apple Silicon / Intel)** | `ProyekMedIA-v1.0.4-macOS-Portable.zip` | Mueve la carpeta a *Aplicaciones* o *Documentos*, haz clic derecho en **`1_Preparar_ProyekMedIA_Mac.command`** → **Abrir** (solo la primera vez). Luego usa siempre **`ProyekMedIA.app`**. |
| **Linux (64 bits)** | `ProyekMedIA-v1.0.4-Linux-x64-Portable.tar.gz` | Extrae la carpeta y ejecuta **`./Iniciar_ProyekMedIA.sh`** *(opcional: `./Crear_Acceso_Directo_Linux.sh` para añadirla al menú de aplicaciones)*. |

> **Nota sobre Biblias incluidas en los paquetes públicos:** Los paquetes portables incluyen de fábrica dos traducciones de libre distribución 100% offline: **Reina Valera 1909 (`R09`)** y **Versión Biblia Libre (`VBL`)**, además de un cancionero vacío listo para tus propios cantos. No se redistribuyen Biblias con derechos reservados. Puedes conectar gratuitamente tus propias credenciales **YouVersion Platform** o **API.Bible Starter** desde *Más Biblias*, o importar tus módulos locales autorizados en *Gestor BD*.

---

## 2. Videotutoriales de Instalación

Cada guía paso a paso (`1920×1080 @ 60 fps`) también está disponible para descarga directa en los archivos adjuntos de **[GitHub Releases](https://github.com/jonncrack/ProyekMedIA/releases/tag/v1.0.0)**:

| Sistema | Videotutorial en YouTube | Descarga MP4 directa |
|---|---|---|
| **Windows 10 / 11** | [![Instalar ProyekMedIA en Windows](https://img.youtube.com/vi/A-6QEySkLh0/hqdefault.jpg)](https://youtu.be/A-6QEySkLh0)<br/>[▶ Ver en YouTube](https://youtu.be/A-6QEySkLh0) | [`01_Instalar_ProyekMedIA_Windows.mp4`](https://github.com/jonncrack/ProyekMedIA/releases/download/v1.0.0/01_Instalar_ProyekMedIA_Windows.mp4) |
| **macOS** | [![Instalar ProyekMedIA en macOS](https://img.youtube.com/vi/RtPpo6v4IRc/hqdefault.jpg)](https://youtu.be/RtPpo6v4IRc)<br/>[▶ Ver en YouTube](https://youtu.be/RtPpo6v4IRc) | [`02_Instalar_ProyekMedIA_macOS.mp4`](https://github.com/jonncrack/ProyekMedIA/releases/download/v1.0.0/02_Instalar_ProyekMedIA_macOS.mp4) |
| **Linux (64 bits)** | [![Instalar ProyekMedIA en Linux](https://img.youtube.com/vi/5_R12sJTg9M/hqdefault.jpg)](https://youtu.be/5_R12sJTg9M)<br/>[▶ Ver en YouTube](https://youtu.be/5_R12sJTg9M) | [`03_Instalar_ProyekMedIA_Linux.mp4`](https://github.com/jonncrack/ProyekMedIA/releases/download/v1.0.0/03_Instalar_ProyekMedIA_Linux.mp4) |

---

## 3. Cómo Actualizar sin Perder tus Datos

1. Cierra por completo ProyekMedIA (botón rojo de apagado en la barra lateral).
2. Descomprime la nueva versión en una carpeta nueva.
3. De tu carpeta anterior, copia y pega hacia la nueva (aceptando reemplazar):
   - `proyekmedia.db` *(Biblias, Cantos, Lista del Culto, Bosquejos y Notas)*
   - `config.json` *(Preferencias y claves propias YouVersion / API.Bible)*
   - `fondos/` *(Imágenes y videos de fondo propios)*
   - `biblioteca/biblias/` *(Si importaste módulos `.bi` adicionales)*
4. Abre ProyekMedIA desde la carpeta nueva.

---

## 4. Distribución, No Comercialización y Licencias (3 Capas)

- **Código fuente ([`LICENSE`](./LICENSE)):** **GNU General Public License v3.0 (`GNU GPLv3`)**. Garantiza que cualquier modificación o redistribución permanezca libre y de código abierto.
- **Manual Interactivo, capturas, videotutoriales y marca ([`MANUAL_LICENSE.md`](./MANUAL_LICENSE.md)):** **Creative Commons `CC BY-NC-SA 4.0`** (Atribución – No Comercial – CompartirIgual).
- **Componentes de terceros y derechos bíblicos ([`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)):** Detalle completo de motores open-source (`PyMuPDF`, `PocketTTS`, `FFmpeg`, `edge-tts`, `yt-dlp`) y portales oficiales de permisos editoriales bíblicos.

---

## 5. Requisitos para Ejecutar desde Código Fuente

- **Python 3.9+** para el servidor principal (`server.py`, `db_init.py`, `media_manager.py`, `pptx_renderer.py`, `tts_engine.py`).
- **FFmpeg / FFprobe** *(opcional, recomendado)* para miniaturas, transcodificación MP4 H.264 `+faststart` y normalización de audio TTS (`-16 LUFS`).
- **Google Chrome, Microsoft Edge, Brave o Chromium** para modo App y renderizado de archivos `.pptx`.
- **Node.js** *(opcional)* para mejor compatibilidad con `yt-dlp` y scripts heredados.

```bash
# 1) Instalar dependencias principales
python3 -m pip install -r requirements.txt

# 2) Configuración local opcional (nunca subir config.json a Git)
cp config.example.json config.json

# 3) Arrancar en modo local seguro (127.0.0.1:8888)
python3 launch_proyekmedia.py
# o en servidor headless:
python3 server.py
# o en red local LAN (--lan) para /mando y /letrador:
python3 server.py --lan
```

### Rutas locales principales
- **Consola Principal:** `http://localhost:8888/#`
- **Visor (Pantalla Pública / Proyector):** `http://localhost:8888/visor`
- **Monitor de Púlpito (iPad / Tablet):** `http://localhost:8888/letrador`
- **Cintillo OBS Studio:** `http://localhost:8888/obs`
- **Control Remoto Móvil (QR offline):** `http://localhost:8888/mando`

---

## 6. Variables de Entorno y Configuración (`config.json`)

Prioridad: `Variable de entorno` → `config.json` → `valor relativo por defecto`.

| Clave en `config.json` | Variable de entorno | Valor por defecto | Descripción |
|---|---|---|---|
| `data_dir` | `PROYEKMEDIA_DATA_DIR` | `./data` | Fuentes semilla locales |
| `medios_dir` | `PROYEKMEDIA_MEDIOS_DIR` | `./medios_locales` | Carpeta principal de videos/medios |
| `fondos_dir` | `PROYEKMEDIA_FONDOS_DIR` | `./fondos` | Carpeta de fondos base |
| `db_path` | `PROYEKMEDIA_DB_PATH` | `./proyekmedia.db` | Base de datos SQLite/FTS5 |
| `lib_dir` | `PROYEKMEDIA_LIB_DIR` | `./biblioteca` | Copias JSON, `tts_audio`, miniaturas |
| `chrome_app` | `PROYEKMEDIA_CHROME_APP` | `Google Chrome` | Navegador para modo App |
| `host` | — | `127.0.0.1` | Host de enlace (`0.0.0.0` equivale a `--lan`) |
| `port` | `PROYEKMEDIA_PORT` | `8888` | Puerto HTTP |
| `lan_token` | `PROYEKMEDIA_LAN_TOKEN` | *(autogenerado)* | Token secreto para escritura en `--lan` |
| `yvp_app_key` | `PROYEKMEDIA_YVP_APP_KEY` | `""` | Clave propia opcional de YouVersion Platform (BYOK) |
| `apibible_api_key` | `PROYEKMEDIA_APIBIBLE_API_KEY` | `""` | Clave propia opcional de API.Bible Starter (BYOK) |
| `feedback_webhook_url` | `PROYEKMEDIA_FEEDBACK_WEBHOOK_URL` | *(integrado por defecto)* | Webhook opcional propio para reportes de feedback |
| `feedback_token` | `PROYEKMEDIA_FEEDBACK_TOKEN` | `""` | Clave secreta opcional anti-spam compartida con Apps Script |
| `feedback_email_to` | `PROYEKMEDIA_FEEDBACK_EMAIL_TO` | `""` | Correo destino de respaldo para tu propia instancia |

---

## 7. Construir Paquetes Portables y Respaldar Datos

```bash
# Construir los 3 paquetes portables limpios en dist/ (Windows, macOS, Linux)
python3 scripts/build_dist.py

# Auditoría forense de privacidad, licencias bíblicas y arranque real
python3 scripts/verify_clean_dist.py

# Respaldo seguro en caliente de SQLite (WAL) con rotación de 10 copias
./backup_db.sh
```

## 8. Reportar Errores o Sugerencias

Usa el módulo **Ayuda → Feedback** dentro de la aplicación (permite adjuntar capturas y descargar tus logs diagnósticos `.zip`) o abre un ticket en **[GitHub Issues](https://github.com/jonncrack/ProyekMedIA/issues)**.

## 9. Agradecimientos

Gracias al Pastor y Programador **Jhim Preston** (`labiblia.in`), creador de *Proyektor*, cuya obra independiente inspiró el nacimiento de ProyekMedIA, y a **Charlie** por su apoyo en pruebas y validación.
