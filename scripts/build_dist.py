#!/usr/bin/env python3
"""Constructor determinista de distribuciones portables limpias de ProyekMedIA (v1.0.0).

Genera en ./dist/ SIN modificar ni borrar ningún archivo local del desarrollador:
  1. Semilla SQLite limpia (proyekmedia.db) con:
     - Reina Valera 1909 (R09, predeterminada) + Versión Biblia Libre (VBL), 66 libros 100% offline + FTS5.
     - 1 cancionero vacío ('Cancionero de mi Iglesia', 0 cantos) listo para importar con el Prompt Maestro de IA.
     - 0 fondos de terceros, 0 favoritos, 0 bosquejos, 0 cachés TTS/miniaturas, 0 rutas privadas.
  2. Tres paquetes portables autónomos listos para distribución pública:
     - dist/ProyekMedIA-v1.0.0-Windows-x64-Portable.zip
       (Incluye Python 3.12.8 embeddable oficial firmado por PSF + librerías preinstaladas en runtime_win/
        + Iniciar_ProyekMedIA.vbs sin ventana negra CMD + Iniciar_ProyekMedIA.bat)
     - dist/ProyekMedIA-v1.0.0-macOS-Portable.zip
       (Incluye 1_Preparar_ProyekMedIA_Mac.command que crea ProyekMedIA.app localmente en la Mac destino
        limpiando cuarentena Gatekeeper sin requerir cuenta Apple de $99/año + ruedas offline macOS)
     - dist/ProyekMedIA-v1.0.0-Linux-x64-Portable.tar.gz
       (Incluye Iniciar_ProyekMedIA.sh con autoinstalación local de venv desde ruedas incluidas +
        Crear_Acceso_Directo_Linux.sh para menú de aplicaciones)
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
BUILD_CACHE = DIST_DIR / ".build_cache"
VERSION = "1.0.4"

CORE_PY_FILES = [
    "app_config.py",
    "app_logger.py",
    "db_init.py",
    "feedback_manager.py",
    "launch_proyekmedia.py",
    "media_manager.py",
    "outline_importer.py",
    "platform_utils.py",
    "pptx_renderer.py",
    "qr_svg.py",
    "server.py",
    "song_spellchecker.py",
    "tts_engine.py",
    "youtube_engine.py",
]

DOC_FILES = [
    "LICENSE",
    "MANUAL_LICENSE.md",
    "THIRD_PARTY_NOTICES.md",
    "requirements.txt",
]

RUNTIME_PACKAGES = [
    "beautifulsoup4==4.15.0",
    "PyMuPDF==1.26.5",
    "pillow==11.3.0",
    "python-pptx==1.0.2",
    "edge-tts",
    "yt-dlp",
]

WIN_EMBED_URL = "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip"


def _download_cached(url: str, filename: str) -> Path:
    BUILD_CACHE.mkdir(parents=True, exist_ok=True)
    dest = BUILD_CACHE / filename
    if dest.exists() and dest.stat().st_size > 10_000:
        return dest
    print(f"[CACHE] Descargando {filename}...")
    req = urllib.request.Request(url, headers={"User-Agent": f"ProyekMedIA-Builder/{VERSION}"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as out:
        shutil.copyfileobj(resp, out)
    return dest


def build_clean_seed_db(seed_dir: Path) -> tuple[Path, Path]:
    """Construye en un subproceso aislado una BD limpia con RV1909 + VBL y 0 datos privados."""
    seed_dir.mkdir(parents=True, exist_ok=True)
    seed_db = seed_dir / "proyekmedia.db"
    seed_lib = seed_dir / "biblioteca"
    seed_cfg = seed_dir / "config.json"
    if seed_db.exists():
        seed_db.unlink()
    shutil.rmtree(seed_lib, ignore_errors=True)
    seed_lib.mkdir(parents=True, exist_ok=True)

    clean_cfg = {
        "data_dir": "./data",
        "medios_dir": "./medios_locales",
        "fondos_dir": "./fondos",
        "audio_local_dir": "./audio_local",
        "chrome_app": "Google Chrome",
        "chrome_profile": "",
        "chrome_user_data_dir": "",
        "host": "127.0.0.1",
        "port": 8888,
        "lan_enabled": False,
        "lan_token": "",
        "letrador_token": "",
        "feedback_webhook_url": "",
        "feedback_token": "",
        "feedback_email_to": "",
        "apibible_api_key": "",
        "yvp_app_key": "",
    }
    seed_cfg.write_text(json.dumps(clean_cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    builder_code = r"""
import os, sqlite3, sys, time
sys.path.insert(0, sys.argv[1])
import db_init

db_path = sys.argv[2]
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
db_init.init_schema(conn)

r1 = db_init.install_online_bible(conn, "helloao:spa_r09")
r2 = db_init.install_online_bible(conn, "helloao:spa_vbl")

conn.execute("UPDATE bibles SET is_default = CASE WHEN abbr = 'R09' THEN 1 ELSE 0 END")

now = int(time.time())
conn.execute(
    "INSERT INTO songbooks (name, filename, created_at, is_visible) VALUES (?, ?, ?, 1)",
    ("Cancionero de mi Iglesia", "mi_iglesia.json", now),
)

clean_settings = [
    ("nota1", ""), ("nota2", ""), ("nota3", ""), ("nota4", ""),
    ("nota5", ""), ("nota6", ""), ("nota7", ""), ("nota8", ""),
    ("anuncio1", ""), ("anuncio2", ""), ("anuncio3", ""), ("anuncio4", ""),
    ("theme", "light"),
    ("uicolor", "#093B80"),
    ("iluminacion", "52"),
    ("tamano", "20"),
    ("fuente", "Inter"),
    ("anim", "crossfade"),
    ("animSpeed", "smooth"),
    ("negrilla", "1"),
    ("autotam", "1"),
    ("maxtam", "1"),
    ("mostrarver", "1"),
    ("refSizePct", "100"),
    ("timerSizePct", "100"),
    ("textScalePct", "100"),
    ("ui_text_scale", "1"),
    ("mayus", "0"),
    ("borrartexto", "0"),
    ("colorlet", "#FFFFFF"),
    ("colorsom", "rgba(0,0,0,1)"),
    ("marg_arr", "1.5"),
    ("marg_aba", "1.5"),
    ("marg_izq", "2.5"),
    ("marg_der", "2.5"),
    ("ajuste", "fill"),
    ("fondo_actual", ""),
    ("fondo_tipo", "v"),
    ("tts_enabled", "0"),
    ("tts_engine", "edge"),
    ("tts_voice_preset", "latam_alonso"),
    ("tts_speed", "1.0"),
    ("tts_volume", "1.0"),
    ("tts_announce_ref", "0"),
    ("media_external_dirs", "[]"),
    ("display_console_pref", "auto"),
    ("display_visor_pref", "auto"),
    ("migration_v17_margins", "1"),
    ("migration_v181_single_voice", "1"),
    ("migration_v190_pocket_offline", "1"),
    ("migration_v224_tts_dan14", "1"),
    ("migration_v211_alonso_default", "1"),
    ("migration_v000_neural_voices", "1"),
]
conn.executemany("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", clean_settings)
conn.commit()
conn.execute("VACUUM")
conn.close()
print(f"[SEED OK] R09={r1['verse_count']} versículos | VBL={r2['verse_count']} versículos")
"""
    env = os.environ.copy()
    env["PROYEKMEDIA_DB_PATH"] = str(seed_db)
    env["PROYEKMEDIA_LIB_DIR"] = str(seed_lib)
    env["PROYEKMEDIA_CONFIG_PATH"] = str(seed_cfg)
    env.pop("HF_HUB_OFFLINE", None)
    env.pop("PROYEKMEDIA_ENABLE_PERSONAL_VOICES", None)

    subprocess.run([sys.executable, "-c", builder_code, str(ROOT), str(seed_db)], env=env, check=True)
    for wal_ext in ("-wal", "-shm", "-journal"):
        wp = Path(str(seed_db) + wal_ext)
        if wp.exists():
            wp.unlink()
    return seed_db, seed_lib


def populate_common_tree(stage_root: Path, seed_db: Path, seed_lib: Path) -> None:
    stage_root.mkdir(parents=True, exist_ok=True)
    for py_name in CORE_PY_FILES:
        shutil.copy2(ROOT / py_name, stage_root / py_name)
    for doc_name in DOC_FILES:
        shutil.copy2(ROOT / doc_name, stage_root / doc_name)

    # Configuración limpia (tokens vacíos -> se autogeneran únicos en cada iglesia al primer arranque)
    clean_cfg = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
    clean_cfg["chrome_profile"] = ""
    clean_cfg["feedback_email_to"] = ""
    (stage_root / "config.example.json").write_text(json.dumps(clean_cfg, indent=2) + "\n", encoding="utf-8")
    (stage_root / "config.json").write_text(json.dumps(clean_cfg, indent=2) + "\n", encoding="utf-8")

    # Copiar static/ completo (excluyendo .DS_Store)
    shutil.copytree(
        ROOT / "static",
        stage_root / "static",
        ignore=shutil.ignore_patterns(".DS_Store", "Thumbs.db", "__pycache__"),
    )

    # Copiar semilla limpia proyekmedia.db y las 2 Biblias libres en biblioteca/biblias/
    shutil.copy2(seed_db, stage_root / "proyekmedia.db")
    for sub in (
        "biblioteca/biblias",
        "biblioteca/cancioneros",
        "biblioteca/tts_audio",
        "biblioteca/media_thumbs",
        "biblioteca/audio_cache",
        "fondos",
        "medios_locales",
        "audio_local",
        "presentaciones",
        "backups",
        "data",
        "logs",
        "scratch",
    ):
        (stage_root / sub).mkdir(parents=True, exist_ok=True)

    for jf in (seed_lib / "biblias").glob("online_*.json"):
        shutil.copy2(jf, stage_root / "biblioteca" / "biblias" / jf.name)


def download_platform_wheels(tag_name: str, pip_args: list[str]) -> Path:
    wdir = BUILD_CACHE / f"wheels_{tag_name}"
    marker = wdir / ".complete_v000"
    if marker.exists() and list(wdir.glob("*.whl")):
        return wdir
    shutil.rmtree(wdir, ignore_errors=True)
    wdir.mkdir(parents=True, exist_ok=True)
    print(f"[WHEELS] Descargando ruedas binarias para {tag_name}...")
    cmd = [
        sys.executable,
        "-m",
        "pip",
        "download",
        "--only-binary=:all:",
        "--dest",
        str(wdir),
        *pip_args,
        *RUNTIME_PACKAGES,
    ]
    subprocess.run(cmd, check=True)
    marker.write_text("ok\n", encoding="utf-8")
    return wdir


def build_windows_portable(seed_db: Path, seed_lib: Path) -> Path:
    print(f"\n=== CONSTRUYENDO PAQUETE PORTABLE WINDOWS x64 (v{VERSION}) ===")
    stage_parent = DIST_DIR / "_stage_win"
    shutil.rmtree(stage_parent, ignore_errors=True)
    app_dir = stage_parent / f"ProyekMedIA-v{VERSION}-Windows"
    populate_common_tree(app_dir, seed_db, seed_lib)

    # 1) Desempaquetar Python 3.12.8 embeddable oficial firmado por PSF
    embed_zip = _download_cached(WIN_EMBED_URL, "python-3.12.8-embed-amd64.zip")
    rt_dir = app_dir / "runtime_win"
    rt_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(embed_zip, "r") as zf:
        zf.extractall(rt_dir)

    site_pkg = rt_dir / "Lib" / "site-packages"
    site_pkg.mkdir(parents=True, exist_ok=True)

    # Habilitar import site, raíz del proyecto y site-packages en python312._pth
    pth_file = rt_dir / "python312._pth"
    pth_file.write_text(
        "python312.zip\n.\n..\nLib\\site-packages\nimport site\n",
        encoding="utf-8",
    )

    # 2) Extraer ruedas binarias de Windows x64 directamente en runtime_win/Lib/site-packages/
    win_wheels = download_platform_wheels(
        "win_amd64_py312",
        ["--platform", "win_amd64", "--python-version", "312", "--implementation", "cp", "--abi", "cp312"],
    )
    for whl in sorted(win_wheels.glob("*.whl")):
        with zipfile.ZipFile(whl, "r") as wz:
            wz.extractall(site_pkg)

    # 3) Lanzadores Windows blindados sin ventana negra (.vbs doble clic + .bat de respaldo)
    #    - 100% ASCII para compatibilidad universal en cualquier configuracion regional de Windows.
    #    - Usa ShortPath (8.3) cuando esta disponible para evitar fallos con tildes (ej. "Canaan") o espacios.
    #    - Verifica existencia de pythonw.exe / python.exe / launch_proyekmedia.py y muestra guia clara en espanol.
    vbs_content = (
        'Option Explicit\r\n'
        'Dim fso, sh, baseDir, runDir, pyw, pyc, pyBin, script, cmd\r\n'
        'Set fso = CreateObject("Scripting.FileSystemObject")\r\n'
        'Set sh = CreateObject("WScript.Shell")\r\n'
        'baseDir = fso.GetParentFolderName(WScript.ScriptFullName)\r\n'
        'runDir = baseDir\r\n'
        'On Error Resume Next\r\n'
        'Dim sp\r\n'
        'sp = fso.GetFolder(baseDir).ShortPath\r\n'
        'If Err.Number = 0 And Len(sp) > 0 Then runDir = sp\r\n'
        'Err.Clear\r\n'
        'On Error GoTo 0\r\n'
        'pyw = fso.BuildPath(fso.BuildPath(runDir, "runtime_win"), "pythonw.exe")\r\n'
        'pyc = fso.BuildPath(fso.BuildPath(runDir, "runtime_win"), "python.exe")\r\n'
        'script = fso.BuildPath(runDir, "launch_proyekmedia.py")\r\n'
        'If Not fso.FileExists(script) Then\r\n'
        '  MsgBox "No se encontro launch_proyekmedia.py en:" & vbCrLf & baseDir & vbCrLf & vbCrLf & _\r\n'
        '    "1) Asegurate de haber EXTRAIDO toda la carpeta del archivo .zip." & vbCrLf & _\r\n'
        '    "2) No abras ProyekMedIA desde adentro del .zip.", 16, "ProyekMedIA"\r\n'
        '  WScript.Quit 1\r\n'
        'End If\r\n'
        'pyBin = ""\r\n'
        'If fso.FileExists(pyw) Then\r\n'
        '  pyBin = pyw\r\n'
        'ElseIf fso.FileExists(pyc) Then\r\n'
        '  pyBin = pyc\r\n'
        'Else\r\n'
        '  MsgBox "Falta runtime_win\\pythonw.exe en esta carpeta:" & vbCrLf & baseDir & vbCrLf & vbCrLf & _\r\n'
        '    "Esto suele ocurrir cuando Windows Defender o el antivirus pone el archivo en cuarentena, o si la extraccion del .zip quedo incompleta." & vbCrLf & vbCrLf & _\r\n'
        '    "Como solucionarlo:" & vbCrLf & _\r\n'
        '    "1) Mueve la carpeta a C:\\ProyekMedIA\\ (sin tildes ni espacios)." & vbCrLf & _\r\n'
        '    "2) Revisa Seguridad de Windows -> Historial de proteccion y restaura/excluye esa carpeta." & vbCrLf & _\r\n'
        '    "3) Vuelve a extraer el archivo .zip completo.", 16, "ProyekMedIA"\r\n'
        '  WScript.Quit 1\r\n'
        'End If\r\n'
        'sh.CurrentDirectory = runDir\r\n'
        'cmd = Chr(34) & pyBin & Chr(34) & " " & Chr(34) & script & Chr(34)\r\n'
        'On Error Resume Next\r\n'
        'sh.Run cmd, 0, False\r\n'
        'If Err.Number <> 0 Then\r\n'
        '  MsgBox "No se pudo iniciar ProyekMedIA (Error " & Hex(Err.Number) & "): " & Err.Description & vbCrLf & vbCrLf & _\r\n'
        '    "Prueba ejecutando Iniciar_ProyekMedIA.bat o moviendo la carpeta a C:\\ProyekMedIA\\.", 16, "ProyekMedIA"\r\n'
        '  WScript.Quit 1\r\n'
        'End If\r\n'
    )
    (app_dir / "Iniciar_ProyekMedIA.vbs").write_bytes(vbs_content.encode("ascii"))

    bat_content = (
        "@echo off\r\n"
        "setlocal\r\n"
        "chcp 65001 >nul\r\n"
        "pushd \"%~dp0\"\r\n"
        "set \"SCRIPT=%CD%\\launch_proyekmedia.py\"\r\n"
        "set \"PYW=%CD%\\runtime_win\\pythonw.exe\"\r\n"
        "set \"PYC=%CD%\\runtime_win\\python.exe\"\r\n"
        "if not exist \"%SCRIPT%\" (\r\n"
        "  echo [ERROR] No se encontro launch_proyekmedia.py. Extrae toda la carpeta del archivo .zip.\r\n"
        "  pause\r\n"
        "  popd\r\n"
        "  exit /b 1\r\n"
        ")\r\n"
        "if exist \"%PYW%\" (\r\n"
        "  start \"\" \"%PYW%\" \"%SCRIPT%\" %*\r\n"
        "  popd\r\n"
        "  exit /b 0\r\n"
        ")\r\n"
        "if exist \"%PYC%\" (\r\n"
        "  start \"\" \"%PYC%\" \"%SCRIPT%\" %*\r\n"
        "  popd\r\n"
        "  exit /b 0\r\n"
        ")\r\n"
        "echo [ERROR] Falta runtime_win\\pythonw.exe (posible cuarentena de Windows Defender/antivirus o extraccion incompleta).\r\n"
        "echo Solucion: mueve la carpeta a C:\\ProyekMedIA\\, agrega esa carpeta a Exclusiones y vuelve a extraer el .zip.\r\n"
        "pause\r\n"
        "popd\r\n"
        "exit /b 1\r\n"
    )
    (app_dir / "Iniciar_ProyekMedIA.bat").write_bytes(bat_content.encode("utf-8"))

    readme_win = (
        f"====================================================================\r\n"
        f"  ProyekMedIA v{VERSION} — Edición Portable para Windows 10 / 11 (64 bits)\r\n"
        f"====================================================================\r\n\r\n"
        f"CÓMO ABRIR (SIN INSTALAR NADA NI PERMISOS DE ADMINISTRADOR):\r\n"
        f"1. Extrae toda esta carpeta en Documentos, Escritorio o en tu memoria USB.\r\n"
        f"2. Haz doble clic en: Iniciar_ProyekMedIA.vbs  (o Iniciar_ProyekMedIA.bat).\r\n"
        f"3. Se abrirá automáticamente la Consola en Chrome o Microsoft Edge.\r\n\r\n"
        f"PRIMEROS PASOS EN TU IGLESIA:\r\n"
        f"- Pantallas (1, 2, 3): En Inicio haz clic en 'Pantalla / Visor' y pulsa\r\n"
        f"  'Identificar pantallas' para elegir tu monitor y proyectar en el siguiente.\r\n"
        f"- Tus Coros con IA: En 'Canciones' haz clic en 'IA Coros' para copiar el\r\n"
        f"  Prompt Maestro y convertir tus cantos de Word/PDF en segundos.\r\n"
        f"- Fondos gratuitos: En 'Fondos' usa 'Bancos MP4 gratis' o 'YouTube Loop'.\r\n"
        f"- Nota opcional sobre conversión de videos AVI/MKV: Si deseas usar el\r\n"
        f"  conversor interno de videos pesados, puedes colocar ffmpeg.exe y\r\n"
        f"  ffprobe.exe dentro de bin\\win32\\ o instalarlo con: winget install Gyan.FFmpeg\r\n"
    )
    (app_dir / "LEEME_INICIO_RAPIDO.txt").write_bytes(readme_win.encode("utf-8"))
    (app_dir / "bin" / "win32").mkdir(parents=True, exist_ok=True)

    out_zip = DIST_DIR / f"ProyekMedIA-v{VERSION}-Windows-x64-Portable.zip"
    if out_zip.exists():
        out_zip.unlink()
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for file_p in sorted(app_dir.rglob("*")):
            if file_p.is_file():
                zf.write(file_p, file_p.relative_to(stage_parent))
    shutil.rmtree(stage_parent, ignore_errors=True)
    print(f"[OK] Windows Portable listo: {out_zip} ({out_zip.stat().st_size / (1024*1024):.1f} MB)")
    return out_zip


def build_macos_portable(seed_db: Path, seed_lib: Path) -> Path:
    print(f"\n=== CONSTRUYENDO PAQUETE PORTABLE macOS (v{VERSION}) ===")
    stage_parent = DIST_DIR / "_stage_mac"
    shutil.rmtree(stage_parent, ignore_errors=True)
    app_dir = stage_parent / f"ProyekMedIA-v{VERSION}-macOS"
    populate_common_tree(app_dir, seed_db, seed_lib)
    (app_dir / "bin" / "darwin").mkdir(parents=True, exist_ok=True)

    # Copiar icono oficial .icns para ensamblar localmente ProyekMedIA.app en la Mac destino
    icns_src = ROOT / "ProyekMedIA.app" / "Contents" / "Resources" / "ProyekMedIA.icns"
    if icns_src.exists():
        (app_dir / "static" / "brand" / "ProyekMedIA.icns").write_bytes(icns_src.read_bytes())

    # Ruedas offline macOS arm64 + universal para instalación local ultrarrápida
    mac_wheels = download_platform_wheels(
        "macos_arm64_py312",
        ["--platform", "macosx_11_0_arm64", "--python-version", "312", "--implementation", "cp", "--abi", "cp312"],
    )
    vendor_dir = app_dir / "vendor" / "wheels_arm64"
    vendor_dir.mkdir(parents=True, exist_ok=True)
    for whl in sorted(mac_wheels.glob("*.whl")):
        shutil.copy2(whl, vendor_dir / whl.name)

    setup_cmd = r"""#!/bin/zsh
# Asistente de 1 clic para preparar y crear ProyekMedIA.app localmente en esta Mac
# (Al crearse localmente en tu equipo, macOS Gatekeeper NO bloquea la app).
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "=========================================================="
echo "  Preparando ProyekMedIA v__VERSION__ en tu Mac..."
echo "=========================================================="

# 1. Limpiar marcas de cuarentena de descarga en esta carpeta
xattr -cr "$DIR" 2>/dev/null || true

# 2. Localizar Python 3 (Homebrew, Python.org o sistema)
export PATH="/opt/homebrew/bin:/usr/local/bin:/Library/Frameworks/Python.framework/Versions/Current/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH}"
PY_BIN=""
for cand in python3.12 python3.11 python3.13 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    PY_BIN="$(command -v "$cand")"
    break
  fi
done

if [[ -z "$PY_BIN" ]]; then
  osascript -e 'display alert "Falta Python 3" message "Instala Python 3 desde python.org o Homebrew y vuelve a abrir este asistente." as warning'
  exit 1
fi

# 3. Crear entorno virtual aislado local (.venv_app) e instalar dependencias
if [[ ! -x "$DIR/.venv_app/bin/python3" ]]; then
  echo "Creando entorno local aislado (.venv_app)..."
  "$PY_BIN" -m venv "$DIR/.venv_app"
fi

echo "Instalando librerías necesarias..."
if ! "$DIR/.venv_app/bin/pip" install --quiet --no-index --find-links="$DIR/vendor/wheels_arm64" beautifulsoup4 PyMuPDF pillow python-pptx edge-tts yt-dlp 2>/dev/null; then
  "$DIR/.venv_app/bin/pip" install --quiet --upgrade pip
  "$DIR/.venv_app/bin/pip" install --quiet -r "$DIR/requirements.txt" edge-tts yt-dlp
fi

# 4. Ensamblar localmente ProyekMedIA.app en esta carpeta (libre de cuarentena Gatekeeper)
APP_BUNDLE="$DIR/ProyekMedIA.app"
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

if [[ -f "$DIR/static/brand/ProyekMedIA.icns" ]]; then
  cp "$DIR/static/brand/ProyekMedIA.icns" "$APP_BUNDLE/Contents/Resources/ProyekMedIA.icns"
fi

cat > "$APP_BUNDLE/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>ProyekMedIA</string>
  <key>CFBundleIdentifier</key>
  <string>org.proyekmedia.portable</string>
  <key>CFBundleName</key>
  <string>ProyekMedIA</string>
  <key>CFBundleDisplayName</key>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>__VERSION__</string>
  <key>CFBundleVersion</key>
  <string>__VERSION__</string>
  <key>CFBundleIconFile</key>
  <string>ProyekMedIA</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$APP_BUNDLE/Contents/MacOS/ProyekMedIA" << 'LAUNCHER'
#!/bin/zsh
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH}"
APP_CONTENTS="$(cd "$(dirname "$0")/.." && pwd)"
ROOT_DIR="$(cd "$APP_CONTENTS/../.." && pwd)"
cd "$ROOT_DIR" || exit 1
exec "$ROOT_DIR/.venv_app/bin/python3" "$ROOT_DIR/launch_proyekmedia.py"
LAUNCHER

chmod +x "$APP_BUNDLE/Contents/MacOS/ProyekMedIA"

# 4b. Helper inmutable dentro de Contents/Helpers para visibilidad en Cmd+Tab / Dock sin modificar .app en runtime
HELPERS_DIR="$APP_BUNDLE/Contents/Helpers"
SWITCHER_APP="$HELPERS_DIR/ProyekMedIA_Switcher.app"
mkdir -p "$HELPERS_DIR"
TMP_SCPT="$(mktemp /tmp/pm_switcher_XXXXXX.applescript)"
cat > "$TMP_SCPT" << 'APPLESCRIPT'
property tickCount : 0
on _loadPort()
  try
    set meDir to POSIX path of (path to me)
    set pFile to do shell script "/usr/bin/python3 -c 'import os,sys; print(os.path.join(os.path.abspath(os.path.join(sys.argv[1], \"../../../..\")), \"scratch\", \"switcher_port.txt\"))' " & quoted form of meDir
    set rawTxt to do shell script "cat " & quoted form of pFile & " 2>/dev/null || echo 8888"
    return (rawTxt as integer)
  on error
    return 8888
  end try
end _loadPort
on _focusConsole()
  set p to my _loadPort()
  try
    do shell script "curl -s -X POST -H 'Content-Type: application/json' -d '{\"role\":\"console\",\"focus_window\":true}' http://127.0.0.1:" & p & "/api/ui/focus >/dev/null 2>&1"
  end try
end _focusConsole
on run
  set tickCount to 0
end run
on reopen
  my _focusConsole()
end reopen
on idle
  set tickCount to tickCount + 1
  try
    set frontInfo to do shell script "lsappinfo info -only bundleID \"$(lsappinfo front)\" 2>/dev/null || true"
    if frontInfo contains "org.proyekmedia.switcher" then
      my _focusConsole()
    end if
  end try
  if (tickCount mod 4) is 0 then
    set p to my _loadPort()
    try
      do shell script "curl -sf --max-time 1 http://127.0.0.1:" & p & "/api/db/status >/dev/null 2>&1"
    on error
      quit
      return 2
    end try
  end if
  return 1
end idle
APPLESCRIPT
if command -v osacompile >/dev/null 2>&1; then
  osacompile -s -o "$SWITCHER_APP" "$TMP_SCPT" 2>/dev/null || true
  if [[ -f "$DIR/static/brand/ProyekMedIA.icns" && -d "$SWITCHER_APP/Contents/Resources" ]]; then
    cp "$DIR/static/brand/ProyekMedIA.icns" "$SWITCHER_APP/Contents/Resources/ProyekMedIA.icns"
    cp "$DIR/static/brand/ProyekMedIA.icns" "$SWITCHER_APP/Contents/Resources/applet.icns"
  fi
  if [[ -f "$SWITCHER_APP/Contents/Info.plist" ]]; then
    /usr/bin/python3 -c '
import plistlib, sys
p = sys.argv[1]
with open(p, "rb") as f: d = plistlib.load(f)
d["CFBundleName"] = "ProyekMedIA"
d["CFBundleDisplayName"] = "ProyekMedIA"
d["CFBundleIdentifier"] = "org.proyekmedia.switcher"
d["CFBundleIconFile"] = "ProyekMedIA.icns"
d["LSUIElement"] = False
d["NSHighResolutionCapable"] = True
with open(p, "wb") as f: plistlib.dump(d, f)
' "$SWITCHER_APP/Contents/Info.plist"
  fi
fi
rm -f "$TMP_SCPT"

xattr -cr "$APP_BUNDLE" 2>/dev/null || true
codesign --force --deep --sign - "$APP_BUNDLE" 2>/dev/null || true

echo ""
echo "✅ ¡Listo! ProyekMedIA.app fue creada en tu Mac sin bloqueos."
echo "Abriendo ProyekMedIA por primera vez (ya puedes usar ProyekMedIA.app siempre)..."
open "$APP_BUNDLE"
"""
    # Corregir par clave/valor CFBundleDisplayName en Info.plist embebido
    setup_cmd = setup_cmd.replace("__VERSION__", VERSION).replace(
        "<key>CFBundleDisplayName</key>\n  <key>CFBundlePackageType</key>",
        "<key>CFBundleDisplayName</key>\n  <string>ProyekMedIA</string>\n  <key>CFBundlePackageType</key>",
    )
    cmd_path = app_dir / "1_Preparar_ProyekMedIA_Mac.command"
    cmd_path.write_text(setup_cmd, encoding="utf-8")
    cmd_path.chmod(cmd_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    readme_mac = (
        f"====================================================================\n"
        f"  ProyekMedIA v{VERSION} — Edición Portable para macOS (Apple Silicon / Intel)\n"
        f"====================================================================\n\n"
        f"PASO ÚNICO LA PRIMERA VEZ (CERO BLOQUEOS DE MAC):\n"
        f"1. Mueve esta carpeta a Aplicaciones o Documentos.\n"
        f"2. Haz clic derecho (o Control + clic) sobre:\n"
        f"     1_Preparar_ProyekMedIA_Mac.command  ->  elige 'Abrir'.\n"
        f"   (Si macOS pregunta confirmar abrir el asistente, pulsa 'Abrir').\n"
        f"3. El asistente creará el icono 'ProyekMedIA.app' directamente en tu Mac.\n"
        f"   ¡A partir de ese momento abre siempre 'ProyekMedIA.app' con doble clic!\n"
    )
    (app_dir / "LEEME_INICIO_RAPIDO.txt").write_text(readme_mac, encoding="utf-8")

    out_zip = DIST_DIR / f"ProyekMedIA-v{VERSION}-macOS-Portable.zip"
    if out_zip.exists():
        out_zip.unlink()
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for file_p in sorted(app_dir.rglob("*")):
            if file_p.is_file():
                zi = zipfile.ZipInfo(str(file_p.relative_to(stage_parent)))
                zi.date_time = time.localtime(file_p.stat().st_mtime)[:6]
                zi.compress_type = zipfile.ZIP_DEFLATED
                mode = file_p.stat().st_mode
                zi.external_attr = (mode & 0xFFFF) << 16
                zf.writestr(zi, file_p.read_bytes())
    shutil.rmtree(stage_parent, ignore_errors=True)
    print(f"[OK] macOS Portable listo: {out_zip} ({out_zip.stat().st_size / (1024*1024):.1f} MB)")
    return out_zip


def build_linux_portable(seed_db: Path, seed_lib: Path) -> Path:
    print(f"\n=== CONSTRUYENDO PAQUETE PORTABLE LINUX x64 (v{VERSION}) ===")
    stage_parent = DIST_DIR / "_stage_linux"
    shutil.rmtree(stage_parent, ignore_errors=True)
    app_dir = stage_parent / f"ProyekMedIA-v{VERSION}-Linux-x64"
    populate_common_tree(app_dir, seed_db, seed_lib)
    (app_dir / "bin" / "linux").mkdir(parents=True, exist_ok=True)

    linux_wheels = download_platform_wheels(
        "linux_x86_64_py312",
        ["--platform", "manylinux_2_28_x86_64", "--python-version", "312", "--implementation", "cp", "--abi", "cp312"],
    )
    vendor_dir = app_dir / "vendor" / "wheels_linux_x64"
    vendor_dir.mkdir(parents=True, exist_ok=True)
    for whl in sorted(linux_wheels.glob("*.whl")):
        shutil.copy2(whl, vendor_dir / whl.name)

    start_sh = """#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if [[ ! -x "$DIR/.venv_app/bin/python3" ]]; then
  echo "Preparando entorno local de ProyekMedIA por primera vez..."
  python3 -m venv "$DIR/.venv_app"
  if ! "$DIR/.venv_app/bin/pip" install --quiet --no-index --find-links="$DIR/vendor/wheels_linux_x64" beautifulsoup4 PyMuPDF pillow python-pptx edge-tts yt-dlp 2>/dev/null; then
    "$DIR/.venv_app/bin/pip" install --quiet -r "$DIR/requirements.txt" edge-tts yt-dlp
  fi
fi

exec "$DIR/.venv_app/bin/python3" "$DIR/launch_proyekmedia.py" "$@"
"""
    sh_path = app_dir / "Iniciar_ProyekMedIA.sh"
    sh_path.write_text(start_sh, encoding="utf-8")
    sh_path.chmod(0o755)

    desktop_sh = """#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APPS_DIR="${HOME}/.local/share/applications"
mkdir -p "$APPS_DIR"
cat > "$APPS_DIR/proyekmedia.desktop" << EOF
[Desktop Entry]
Type=Application
Name=ProyekMedIA
Comment=Consola de proyección en vivo para iglesias
Exec="${DIR}/Iniciar_ProyekMedIA.sh"
Icon=${DIR}/static/brand/proyekmedia-icon-light.svg
Terminal=false
Categories=AudioVideo;Presentation;
EOF
chmod +x "$APPS_DIR/proyekmedia.desktop"
echo "✅ Acceso directo 'ProyekMedIA' creado en tu menú de aplicaciones."
"""
    d_path = app_dir / "Crear_Acceso_Directo_Linux.sh"
    d_path.write_text(desktop_sh, encoding="utf-8")
    d_path.chmod(0o755)

    readme_lin = (
        f"====================================================================\n"
        f"  ProyekMedIA v{VERSION} — Edición Portable para Linux (64 bits)\n"
        f"====================================================================\n\n"
        f"CÓMO USAR:\n"
        f"1. Extrae esta carpeta en tu carpeta personal.\n"
        f"2. Ejecuta ./Iniciar_ProyekMedIA.sh (o usa ./Crear_Acceso_Directo_Linux.sh\n"
        f"   para añadir el icono 'ProyekMedIA' a tu menú de aplicaciones).\n"
        f"3. Requisitos de sistema habituales en Ubuntu/Debian/Mint:\n"
        f"   sudo apt install python3-venv python3-tk ffmpeg chromium\n"
    )
    (app_dir / "LEEME_INICIO_RAPIDO.txt").write_text(readme_lin, encoding="utf-8")

    out_tar = DIST_DIR / f"ProyekMedIA-v{VERSION}-Linux-x64-Portable.tar.gz"
    if out_tar.exists():
        out_tar.unlink()
    with tarfile.open(out_tar, "w:gz") as tf:
        tf.add(app_dir, arcname=app_dir.name)
    shutil.rmtree(stage_parent, ignore_errors=True)
    print(f"[OK] Linux Portable listo: {out_tar} ({out_tar.stat().st_size / (1024*1024):.1f} MB)")
    return out_tar


def main() -> int:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    seed_work = DIST_DIR / "_seed_work"
    shutil.rmtree(seed_work, ignore_errors=True)
    try:
        print("=== 1. GENERANDO BASE DE DATOS SEMILLA LIMPIA (RV1909 + VBL, 0 TERCEROS) ===")
        seed_db, seed_lib = build_clean_seed_db(seed_work)
        win_pkg = build_windows_portable(seed_db, seed_lib)
        mac_pkg = build_macos_portable(seed_db, seed_lib)
        lin_pkg = build_linux_portable(seed_db, seed_lib)
        print(f"\n✅ DISTRIBUCIONES PORTABLES v{VERSION} GENERADAS CON ÉXITO EN dist/:")
        for p in (win_pkg, mac_pkg, lin_pkg):
            print(f"  - {p.name}: {p.stat().st_size / (1024 * 1024):.2f} MB")
    finally:
        shutil.rmtree(seed_work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
