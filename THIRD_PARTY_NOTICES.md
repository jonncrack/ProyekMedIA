# Avisos de Terceros, Componentes Open-Source y Derechos Bíblicos

Las licencias propias de **ProyekMedIA** (**`GNU GPLv3`** para el código fuente en `LICENSE` y **`CC BY-NC-SA 4.0`** para el manual/marca en `MANUAL_LICENSE.md`) cubren **únicamente** la obra original desarrollada en este proyecto. Todos los componentes externos, tipografías, fondos, motores y textos bíblicos conservan íntegramente los derechos de sus respectivos autores y editoriales.

---

## 1. Traducciones Bíblicas y APIs en Línea

Las versiones de la Santa Biblia disponibles para consulta o importación pertenecen a sus respectivas sociedades bíblicas y casas editoriales:

- **Reina-Valera 1960 (`RV1960` / `RVR95` / `RVC` / `DHH` / `TLA`):** © Sociedades Bíblicas Unidas (SBU).  
  Portal oficial de permisos y guías de uso: <https://ubscopyrights.org/>
- **Nueva Biblia de las Américas (`NBLA`), La Biblia de las Américas (`LBLA`) y Amplificada (`AMP`):** © The Lockman Foundation.  
  Guías de citas y permisos en español: <https://www.lockman.org/espanol/permiso-para-citar/>  
  Información general e impreso/digital: <https://www.lockman.org/permission-to-quote-copyright-trademark-information/>  
  Formulario formal de solicitud: <https://www.lockman.org/permission-to-quote-request-form/>
- **Nueva Versión Internacional (`NVI`, `NIV`) y Nueva Biblia Viva (`NBV`):** © Biblica, Inc.  
  Portal de permisos y lineamientos: <https://www.biblica.com/permissions/>
- **Nueva Traducción Viviente (`NTV` / `NLT`):** © Tyndale House Foundation / Tyndale House Publishers.  
  Portal de permisos: <https://www.tyndale.com/permissions>
- **Referencia pública de licenciamiento API para desarrolladores:** **API.Bible** (American Bible Society): <https://scripture.api.bible/>
- **Proveedores abiertos consultados en la app:** `bible.helloao.org` (HelloAO) y `bolls.life` (ediciones abiertas / dominio público para uso offline) y consulta capítulo por capítulo desde `bible.com` (YouVersion) y `biblegateway.com`.

### Responsabilidad sobre módulos locales (`.bi`, `.json`, `.csv`, `.xml`, `.txt`)
ProyekMedIA **no vende, comercializa ni otorga licencias editoriales** sobre versiones protegidas. Cualquier módulo bíblico importado desde disco o alojado localmente en `biblioteca/biblias/` / `data/biblias/` se utiliza bajo responsabilidad exclusiva de la congregación o del operador local para proyección ministerial sin fines de lucro.

---

## 2. ⚠️ Lista de Verificación Obligatoria Antes de Subir a GitHub Público

Antes de ejecutar `git push` hacia un repositorio público en GitHub o distribuir paquetes públicos:
1. **No subas archivos completos de Biblias protegidas por copyright** (`NBLA`, `LBLA`, `NTV`, `NBV`, `AMP`, `RV1995`, `RVA2015`, `RV1960` en `data/biblias/` o `biblioteca/biblias/`). Solo conserva en el repositorio público textos en dominio público / licencia abierta verificada (por ejemplo `RV1909`, `VBL`, `BLM`) o deja vacía la carpeta para que cada iglesia importe o descargue las ediciones abiertas autorizadas.
2. Verifica que `.gitignore` excluya `config.json`, `*.db`, `backups/`, `biblioteca/tts_audio/` y cualquier copia portátil local privada antes de hacer commit público.
3. No expongas tokens LAN, webhooks privados ni claves personales dentro de archivos versionados.

---

## 3. Motores, Dependencias y Recursos Integrados

- **Python 3 Standard Library + SQLite FTS5:** Python Software Foundation License / Dominio Público (SQLite).
- **BeautifulSoup 4 (`beautifulsoup4`):** Licencia MIT.
- **Pillow:** Licencia HPND (MIT-CMU).
- **`python-pptx`:** Licencia MIT.
- **`PyMuPDF` (`fitz`):** Licencia **GNU AGPLv3** (compatible con la distribución bajo **GNU GPLv3** de ProyekMedIA).
- **Playwright:** Licencia Apache-2.0.
- **`faster-whisper`:** Licencia MIT.
- **Kyutai PocketTTS (`pocket-tts`) + pesos `kyutai/pocket-tts-without-voice-cloning`:** Código y pesos ungated bajo licencia **MIT**; ejecuta localmente sobre **PyTorch** (BSD-3), **Safetensors / HuggingFace Hub / Tokenizers / SentencePiece** (Apache-2.0), **NumPy / SciPy** (BSD-3), **einops / pydantic / PyYAML** (MIT).
- **`edge-tts` / `yt-dlp` / `FFmpeg`:** Invocados como herramientas/subprocesos locales bajo sus respectivas licencias abiertas (LGPL/GPL/Unlicense).
- **Tipografías locales (`static/fonts/`):** `Inter`, `Atkinson Hyperlegible`, `Montserrat`, `Poppins`, `Lato`, `Quicksand` (**SIL Open Font License 1.1**) y `Roboto` (**Apache-2.0**).
- **Fondos bíblicos integrados (`fondos/Biblias/`):** Licencias `CC0` / `CC BY` / `CC BY-SA` detalladas en [`fondos/Biblias/LICENCIAS_ORIGINALES.md`](./fondos/Biblias/LICENCIAS_ORIGINALES.md).
- **Reconocimiento pionero y acervos comunitarios:** Agradecimiento al Pastor y Programador **Jhim Preston** (`labiblia.in`), creador de **Proyektor** (software independiente que inspiró esta obra), y a acervos comunitarios históricos como `miconcordancia.com` (RV1960) e `ipuccastilla.com` (cancionero base).
