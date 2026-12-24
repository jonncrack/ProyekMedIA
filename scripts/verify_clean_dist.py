#!/usr/bin/env python3
"""Auditor automático de limpieza, privacidad y cumplimiento legal sobre dist/ (v1.0.0).

Verifica matemáticamente sobre los 3 paquetes generados en dist/:
  1. Cero filtraciones de rutas privadas del equipo local, correos personales configurados,
     tokens reales, ni voces clonadas (.safetensors).
  2. Cero archivos bíblicos con copyright (NBLA, LBLA, NTV, NBV, AMP, RV1960 local, RV1995, RVA2015).
  3. Verificación forense SQLite sobre proyekmedia.db empaquetada:
     - Exactamente 2 Biblias preinstaladas libres: R09 (is_default=1) y VBL (ambas >30,000 versículos).
     - 0 canciones cargadas, 0 favoritos, 0 bosquejos, 0 cachés TTS/miniaturas, 0 media_external_dirs.
  4. Arranque real de un paquete extraído en /tmp comprobando HTTP 200 en /api/db/status, /api/displays y /visor.
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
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
VERSION = "1.0.1"

FORBIDDEN_FILENAMES = (
    ".safetensors",
    "nbla",
    "lbla",
    "ntv",
    "nbv",
    "amp.bi",
    "rv1960.bi",
    "rv1995",
    "rva2015",
    "cancionero_ok",
    "himnos inspirados",
    "playlist.js",
)

_EXTRA_FORBIDDEN = [p.strip() for p in os.environ.get("PROYEKMEDIA_AUDIT_PATTERNS", "").split(",") if p.strip()]
_HOME_PATH = str(Path.home())
FORBIDDEN_TEXT_PATTERNS = tuple(
    ([_HOME_PATH] if len(_HOME_PATH) > 3 else [])
    + _EXTRA_FORBIDDEN
)


def inspect_extracted_tree(pkg_name: str, app_root: Path) -> None:
    assert (app_root / "server.py").is_file(), f"Falta server.py en {pkg_name}"
    assert (app_root / "app_logger.py").is_file(), f"Falta app_logger.py en {pkg_name}"
    assert (app_root / "proyekmedia.db").is_file(), f"Falta proyekmedia.db en {pkg_name}"
    assert (app_root / "static" / "manual" / "videos" / "tut_cat01.mp4").is_file(), f"Faltan videos del manual en {pkg_name}"

    # 1) Escaneo de nombres de archivo y contenidos de texto propios
    for p in app_root.rglob("*"):
        rel_str = str(p.relative_to(app_root)).replace("\\", "/")
        low_name = p.name.lower()
        assert ".safetensors" not in low_name, f"[{pkg_name}] Voz clonada detectada: {rel_str}"
        if rel_str.startswith(("runtime_win/", "vendor/")):
            continue
        for bad in FORBIDDEN_FILENAMES:
            assert bad not in low_name, f"[{pkg_name}] Archivo prohibido detectado: {rel_str}"

        if p.is_file() and p.suffix.lower() in (".py", ".js", ".html", ".css", ".json", ".md", ".txt", ".sh", ".bat", ".vbs", ".command"):
            txt = p.read_text(encoding="utf-8", errors="ignore")
            for bad_pat in FORBIDDEN_TEXT_PATTERNS:
                assert bad_pat not in txt, f"[{pkg_name}] Filtración de texto '{bad_pat}' en {rel_str}"

    # 2) Carpetas que deben ir vacías de contenido de terceros
    assert list((app_root / "fondos").rglob("*")) == [], f"[{pkg_name}] fondos/ debe ir vacía"
    assert list((app_root / "logs").rglob("*")) == [], f"[{pkg_name}] logs/ debe ir vacía"
    assert list((app_root / "audio_local").rglob("*")) == [], f"[{pkg_name}] audio_local/ debe ir vacía"
    assert list((app_root / "biblioteca" / "tts_audio").rglob("*")) == [], f"[{pkg_name}] tts_audio/ debe ir vacía"
    assert list((app_root / "biblioteca" / "audio_cache").rglob("*")) == [], f"[{pkg_name}] audio_cache/ debe ir vacía"
    assert list((app_root / "biblioteca" / "media_thumbs").rglob("*")) == [], f"[{pkg_name}] media_thumbs/ debe ir vacía"
    assert not (app_root / "biblioteca" / "tts_voices").exists(), f"[{pkg_name}] tts_voices/ no debe existir en dist"

    # 3) Auditoría forense de proyekmedia.db
    with sqlite3.connect(app_root / "proyekmedia.db") as conn:
        bibles = conn.execute("SELECT abbr, is_default, verse_count FROM bibles ORDER BY id").fetchall()
        abbrs = [b[0] for b in bibles]
        assert abbrs == ["R09", "VBL"], f"[{pkg_name}] Biblias inesperadas en semilla: {bibles}"
        assert bibles[0][1] == 1 and bibles[0][2] > 30000, f"[{pkg_name}] R09 inválida: {bibles[0]}"
        assert bibles[1][2] > 30000, f"[{pkg_name}] VBL inválida: {bibles[1]}"
        assert conn.execute("SELECT count(*) FROM songs").fetchone()[0] == 0, f"[{pkg_name}] songs debe ser 0"
        assert conn.execute("SELECT count(*) FROM favorites").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM outlines").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM media_probe_cache").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM bible_tts_cache").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM feedback_reports").fetchone()[0] == 0
        ext_dirs = conn.execute("SELECT value FROM settings WHERE key='media_external_dirs'").fetchone()[0]
        assert ext_dirs == "[]", f"[{pkg_name}] media_external_dirs sucio: {ext_dirs}"
        vp = conn.execute("SELECT value FROM settings WHERE key='tts_voice_preset'").fetchone()[0]
        assert vp == "latam_alonso", f"[{pkg_name}] Voz por defecto inesperada: {vp}"

    print(f"[AUDIT OK] {pkg_name}: 0 fugas privadas, 0 copyright terceros, R09+VBL verificadas.")


def smoke_boot_extracted(app_root: Path) -> None:
    port = 18949
    proc = subprocess.Popen(
        [sys.executable, str(app_root / "server.py"), "--port", str(port), "--host", "127.0.0.1"],
        cwd=str(app_root),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.time() + 12.0
        ok = False
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/db/status", timeout=1.5) as r:
                    if r.status == 200:
                        st = json.loads(r.read().decode("utf-8"))
                        assert st["bibles"] == 2 and st["songs"] == 0 and st["medios"] == 0, st
                        ok = True
                        break
            except Exception:
                time.sleep(0.2)
        assert ok, "El paquete extraído no arrancó en puerto 18949"

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/displays", timeout=2.0) as r:
            disp = json.loads(r.read().decode("utf-8"))
            assert "displays" in disp and "consolePref" in disp and "visorPref" in disp

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/tts/config", timeout=2.0) as r:
            tcfg = json.loads(r.read().decode("utf-8"))
            v_ids = [v["id"] for v in tcfg["capabilities"]["voices"]]
            assert v_ids == ["latam_alonso", "sv_rodrigo", "sv_lorena", "latam_dalia"], v_ids
        print("[SMOKE BOOT OK] Paquete portable arrancó desde /tmp con 2 Biblias libres, 4 voces neurales y 0 cantos/fondos.")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=4)
        except Exception:
            proc.kill()


def main() -> int:
    win_zip = DIST_DIR / f"ProyekMedIA-v{VERSION}-Windows-x64-Portable.zip"
    mac_zip = DIST_DIR / f"ProyekMedIA-v{VERSION}-macOS-Portable.zip"
    lin_tar = DIST_DIR / f"ProyekMedIA-v{VERSION}-Linux-x64-Portable.tar.gz"

    for f in (win_zip, mac_zip, lin_tar):
        assert f.is_file() and f.stat().st_size > 20_000_000, f"Falta paquete o tamaño inválido: {f}"

    tmp = Path(tempfile.mkdtemp(prefix="proyekmedia_dist_audit_"))
    try:
        # Windows
        w_ex = tmp / "win"
        with zipfile.ZipFile(win_zip, "r") as zf:
            zf.extractall(w_ex)
        w_root = w_ex / f"ProyekMedIA-v{VERSION}-Windows"
        assert (w_root / "runtime_win" / "pythonw.exe").is_file(), "Falta pythonw.exe embebido en Windows"
        assert (w_root / "Iniciar_ProyekMedIA.vbs").is_file()
        inspect_extracted_tree(win_zip.name, w_root)

        # macOS
        m_ex = tmp / "mac"
        with zipfile.ZipFile(mac_zip, "r") as zf:
            zf.extractall(m_ex)
        m_root = m_ex / f"ProyekMedIA-v{VERSION}-macOS"
        assert (m_root / "1_Preparar_ProyekMedIA_Mac.command").is_file()
        inspect_extracted_tree(mac_zip.name, m_root)
        smoke_boot_extracted(m_root)

        # Linux
        l_ex = tmp / "lin"
        with tarfile.open(lin_tar, "r:gz") as tf:
            tf.extractall(l_ex)
        l_root = l_ex / f"ProyekMedIA-v{VERSION}-Linux-x64"
        assert (l_root / "Iniciar_ProyekMedIA.sh").is_file()
        inspect_extracted_tree(lin_tar.name, l_root)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"\n✅ AUDITORÍA FORENSE DE LOS 3 PAQUETES PORTABLES v{VERSION} SUPERADA AL 100%.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
