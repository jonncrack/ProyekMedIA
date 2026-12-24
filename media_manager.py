"""
Gestor unificado de medios, carpetas externas, sondeo ffprobe, miniaturas
cacheadas y conversión optimizada offline a MP4/JPG para ProyekMedIA (v2.0.0).

Compatible con Python 3.9+.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import platform_utils
import app_logger

VIDEO_EXTS: set[str] = {
    ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi",
    ".wmv", ".flv", ".mpg", ".mpeg", ".ts", ".3gp", ".ogv",
}

IMAGE_EXTS: set[str] = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif",
    ".bmp", ".tif", ".tiff", ".heic", ".heif", ".svg",
}

DIRECT_WEB_IMAGE_EXTS: set[str] = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".svg",
}

CONVERT_IMAGE_EXTS: set[str] = {".heic", ".heif", ".tif", ".tiff"}

COMPAT_VIDEO_EXTS: set[str] = {".mp4", ".m4v", ".webm", ".mov"}
UNSUPPORTED_VIDEO_CONTAINERS: set[str] = {
    ".avi", ".wmv", ".flv", ".mkv", ".mpg", ".mpeg", ".ts", ".3gp", ".ogv",
}

WEB_SAFE_PIX_FMTS: set[str] = {"yuv420p", "yuvj420p", ""}
HEAVY_BITRATE_THRESHOLD = 14_000_000  # 14 Mbps

RECOMMENDED_FOLDERS: list[str] = [
    "01_Adoracion",
    "02_Biblia_y_Predica",
    "03_Santa_Cena",
    "04_Eventos_y_Celebraciones",
    "05_Naturaleza",
    "06_Abstractos",
]

MEDIA_MIME_OVERRIDES: dict[str, str] = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".wmv": "video/x-ms-wmv",
    ".flv": "video/x-flv",
    ".mpg": "video/mpeg",
    ".mpeg": "video/mpeg",
    ".ts": "video/mp2t",
    ".3gp": "video/3gpp",
    ".ogv": "video/ogg",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".svg": "image/svg+xml",
}

_IS_CONSTRAINED_HW = app_logger.is_constrained_hardware()
_THUMB_SEM = threading.Semaphore(1 if (_IS_CONSTRAINED_HW or sys.platform == "win32") else 2)
_THUMB_LOCKS_MUTEX = threading.Lock()
_THUMB_LOCKS: dict[str, threading.Lock] = {}
_PROBE_DB_LOCK = threading.Lock()


def _lock_for_thumb(key: str) -> threading.Lock:
    with _THUMB_LOCKS_MUTEX:
        lk = _THUMB_LOCKS.get(key)
        if lk is None:
            lk = threading.Lock()
            _THUMB_LOCKS[key] = lk
        return lk


def find_bin(name: str) -> str | None:
    base_dir = os.path.dirname(os.path.abspath(__file__))
    return platform_utils.find_bundled_or_system_bin(name, base_dir=base_dir)


def classify_extension(filename: str) -> tuple[str, str]:
    ext = os.path.splitext(str(filename or ""))[1].lower()
    if ext in VIDEO_EXTS:
        return "video", ext
    if ext in IMAGE_EXTS:
        return "img", ext
    return "", ext


def _mp4_has_faststart(abs_path: str) -> bool:
    """Comprueba en <1 ms si el átomo 'moov' precede a 'mdat' en contenedores MP4/MOV."""
    try:
        file_size = os.path.getsize(abs_path)
        if file_size < 16:
            return False
        offset = 0
        with open(abs_path, "rb") as fh:
            for _ in range(64):
                if offset >= file_size:
                    break
                fh.seek(offset)
                hdr = fh.read(8)
                if len(hdr) < 8:
                    break
                atom_size, atom_type = struct.unpack(">I4s", hdr)
                if atom_type == b"moov":
                    return True
                if atom_type == b"mdat":
                    return False
                if atom_size == 1:
                    ext_hdr = fh.read(8)
                    if len(ext_hdr) < 8:
                        break
                    atom_size = struct.unpack(">Q", ext_hdr)[0]
                elif atom_size == 0:
                    break
                if atom_size < 8:
                    break
                offset += atom_size
    except Exception:
        pass
    return False


def get_external_dirs(conn: sqlite3.Connection) -> list[str]:
    row = conn.execute("SELECT value FROM settings WHERE key = 'media_external_dirs'").fetchone()
    raw = row[0] if row else "[]"
    try:
        data = json.loads(raw or "[]")
        if not isinstance(data, list):
            return []
    except Exception:
        return []
    seen_real: set[str] = set()
    clean: list[str] = []
    for item in data:
        p = os.path.abspath(os.path.expanduser(str(item or "").strip()))
        if not p or not os.path.isdir(p):
            continue
        rp = os.path.realpath(p)
        if rp in seen_real:
            continue
        seen_real.add(rp)
        clean.append(p)
    return clean


def _save_external_dirs(conn: sqlite3.Connection, dirs: list[str]) -> list[str]:
    seen_real: set[str] = set()
    clean: list[str] = []
    for item in dirs:
        p = os.path.abspath(os.path.expanduser(str(item or "").strip()))
        if not p or not os.path.isdir(p):
            continue
        rp = os.path.realpath(p)
        if rp in seen_real:
            continue
        seen_real.add(rp)
        clean.append(p)
    with _PROBE_DB_LOCK:
        conn.execute(
            "INSERT OR REPLACE INTO settings(key, value) VALUES ('media_external_dirs', ?)",
            (json.dumps(clean, ensure_ascii=False),),
        )
        conn.commit()
    return clean


def add_external_dir(conn: sqlite3.Connection, folder_path: str) -> dict[str, Any]:
    raw = os.path.abspath(os.path.expanduser(str(folder_path or "").strip()))
    if not raw or not os.path.isdir(raw):
        raise ValueError(f"La carpeta no existe: {folder_path}")
    dirs = get_external_dirs(conn)
    updated = _save_external_dirs(conn, dirs + [raw])
    return {"dirs": updated, "added": raw}


def remove_external_dir(conn: sqlite3.Connection, folder_path: str) -> dict[str, Any]:
    target = os.path.realpath(os.path.abspath(os.path.expanduser(str(folder_path or "").strip())))
    dirs = get_external_dirs(conn)
    kept = [d for d in dirs if os.path.realpath(d) != target]
    updated = _save_external_dirs(conn, kept)
    return {"dirs": updated}


def resolve_sources(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
) -> list[dict[str, Any]]:
    sources: list[dict[str, Any]] = []
    seen_real: set[str] = set()

    for ext_path in get_external_dirs(conn):
        rp = os.path.realpath(ext_path)
        seen_real.add(rp)
        sid = "ext_" + hashlib.sha1(rp.encode("utf-8")).hexdigest()[:8]
        sources.append(
            {
                "id": sid,
                "label": os.path.basename(ext_path.rstrip(os.sep)) or ext_path,
                "root": ext_path,
                "kind": "external",
                "removable": True,
                "writable": True,
            }
        )

    if medios_dir and os.path.isdir(medios_dir):
        rp_m = os.path.realpath(medios_dir)
        if rp_m not in seen_real:
            seen_real.add(rp_m)
            sources.append(
                {
                    "id": "medios",
                    "label": "Videos y Medios",
                    "root": os.path.abspath(medios_dir),
                    "kind": "medios",
                    "removable": False,
                    "writable": True,
                }
            )

    if fondos_dir and os.path.isdir(fondos_dir):
        rp_f = os.path.realpath(fondos_dir)
        if rp_f not in seen_real:
            seen_real.add(rp_f)
            sources.append(
                {
                    "id": "fondos",
                    "label": "Fondos Base",
                    "root": os.path.abspath(fondos_dir),
                    "kind": "fondos",
                    "removable": False,
                    "writable": True,
                }
            )

    return sources


def get_primary_writable_source(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
    preferred_source_id: str = "",
) -> dict[str, Any]:
    sources = resolve_sources(conn, medios_dir, fondos_dir)
    if preferred_source_id:
        for s in sources:
            if s["id"] == preferred_source_id:
                return s
    for s in sources:
        if s["kind"] == "external":
            return s
    for s in sources:
        if s["kind"] == "medios":
            return s
    if os.path.isdir(fondos_dir) and preferred_source_id == "fondos":
        return {"id": "fondos", "label": "Fondos Base", "root": os.path.abspath(fondos_dir), "kind": "fondos", "removable": False, "writable": True}
    # Si medios_locales no existe aún al empezar desde cero, crearla limpia
    os.makedirs(medios_dir, exist_ok=True)
    return {
        "id": "medios",
        "label": "Videos y Medios",
        "root": os.path.abspath(medios_dir),
        "kind": "medios",
        "removable": False,
        "writable": True,
    }


def resolve_safe_path(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
    source_id: str,
    rel_path: str,
) -> tuple[dict[str, Any], str, str]:
    sources = resolve_sources(conn, medios_dir, fondos_dir)
    src = next((s for s in sources if s["id"] == source_id), None)
    if not src:
        raise ValueError(f"Origen multimedia no encontrado: {source_id}")
    root_abs = os.path.abspath(src["root"])
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    norm_rel = os.path.normpath(clean_rel)
    if norm_rel in ("", ".") or norm_rel.startswith(".."):
        raise ValueError("Ruta de archivo inválida")
    target_abs = os.path.abspath(os.path.join(root_abs, norm_rel))
    if not platform_utils.safe_is_subpath(root_abs, target_abs):
        raise ValueError("Acceso fuera del directorio autorizado")
    return src, norm_rel.replace(os.sep, "/"), target_abs


def _heuristic_probe(abs_path: str, mtime_ns: int, size_bytes: int) -> dict[str, Any]:
    kind, ext = classify_extension(abs_path)
    if kind == "img":
        if ext in DIRECT_WEB_IMAGE_EXTS:
            return {
                "file_path": abs_path,
                "mtime_ns": mtime_ns,
                "size_bytes": size_bytes,
                "kind": "img",
                "ext": ext,
                "container": ext.lstrip("."),
                "codec": ext.lstrip("."),
                "pix_fmt": "",
                "audio_codec": "",
                "width": 0,
                "height": 0,
                "duration_ms": 0,
                "bitrate": 0,
                "faststart": 1,
                "compatible": 1,
                "needs_optimize": 0,
                "reason": "",
                "probed": False,
            }
        return {
            "file_path": abs_path,
            "mtime_ns": mtime_ns,
            "size_bytes": size_bytes,
            "kind": "img",
            "ext": ext,
            "container": ext.lstrip("."),
            "codec": ext.lstrip("."),
            "pix_fmt": "",
            "audio_codec": "",
            "width": 0,
            "height": 0,
            "duration_ms": 0,
            "bitrate": 0,
            "faststart": 0,
            "compatible": 0,
            "needs_optimize": 1,
            "reason": f"Formato {ext.upper()[1:]} no compatible con visor web — convertir a JPG",
            "probed": False,
        }

    # Video heurística preliminar antes de ffprobe
    if ext in UNSUPPORTED_VIDEO_CONTAINERS:
        return {
            "file_path": abs_path,
            "mtime_ns": mtime_ns,
            "size_bytes": size_bytes,
            "kind": "video",
            "ext": ext,
            "container": ext.lstrip("."),
            "codec": "",
            "pix_fmt": "",
            "audio_codec": "",
            "width": 0,
            "height": 0,
            "duration_ms": 0,
            "bitrate": 0,
            "faststart": 0,
            "compatible": 0,
            "needs_optimize": 1,
            "reason": f"Formato {ext.upper()[1:]} no compatible directo — convertir a MP4",
            "probed": False,
        }

    return {
        "file_path": abs_path,
        "mtime_ns": mtime_ns,
        "size_bytes": size_bytes,
        "kind": "video",
        "ext": ext,
        "container": ext.lstrip("."),
        "codec": "",
        "pix_fmt": "",
        "audio_codec": "",
        "width": 0,
        "height": 0,
        "duration_ms": 0,
        "bitrate": 0,
        "faststart": 1,
        "compatible": 1,
        "needs_optimize": 1 if ext == ".mov" else 0,
        "reason": "Contenedor MOV (recomendado optimizar a MP4)" if ext == ".mov" else "",
        "probed": False,
    }


def probe_media_details_sync(abs_path: str) -> dict[str, Any]:
    """Inspecciona el archivo real en disco con ffprobe / sips sin depender de extensión."""
    st = os.stat(abs_path)
    mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)))
    size_bytes = int(st.st_size)
    kind, ext = classify_extension(abs_path)

    if kind == "img":
        w, h = 0, 0
        if ext != ".svg":
            sips_bin = find_bin("sips") if sys.platform == "darwin" else None
            if sips_bin:
                try:
                    res = subprocess.run(
                        [sips_bin, "-g", "pixelWidth", "-g", "pixelHeight", abs_path],
                        capture_output=True,
                        text=True,
                        timeout=6,
                    )
                    mw = re.search(r"pixelWidth:\s*(\d+)", res.stdout)
                    mh = re.search(r"pixelHeight:\s*(\d+)", res.stdout)
                    if mw:
                        w = int(mw.group(1))
                    if mh:
                        h = int(mh.group(1))
                except Exception:
                    pass
            if w == 0 or h == 0:
                ffp = find_bin("ffprobe")
                if ffp:
                    try:
                        res = subprocess.run(
                            [ffp, "-v", "quiet", "-print_format", "json", "-show_streams", abs_path],
                            capture_output=True,
                            text=True,
                            timeout=6,
                            **platform_utils.popen_silent_kwargs(),
                        )
                        data = json.loads(res.stdout or "{}")
                        for s in data.get("streams") or []:
                            if s.get("width"):
                                w = int(s.get("width") or 0)
                                h = int(s.get("height") or 0)
                                break
                    except Exception:
                        pass
        compat = 1 if ext in DIRECT_WEB_IMAGE_EXTS else 0
        needs_opt = 0 if compat else 1
        reason = ""
        if ext in CONVERT_IMAGE_EXTS:
            reason = f"Formato {ext.upper()[1:]} no compatible con visor web — convertir a JPG"
        elif size_bytes > 8 * 1024 * 1024 and ext != ".svg":
            needs_opt = 1
            reason = f"Imagen pesada ({size_bytes // (1024 * 1024)} MB) — se recomienda optimizar a JPG/WebP"
        return {
            "file_path": abs_path,
            "mtime_ns": mtime_ns,
            "size_bytes": size_bytes,
            "kind": "img",
            "ext": ext,
            "container": ext.lstrip("."),
            "codec": ext.lstrip("."),
            "pix_fmt": "",
            "audio_codec": "",
            "width": w,
            "height": h,
            "duration_ms": 0,
            "bitrate": 0,
            "faststart": 1 if compat else 0,
            "compatible": compat,
            "needs_optimize": needs_opt,
            "reason": reason,
            "probed": True,
        }

    # Video probing
    ffp = find_bin("ffprobe")
    if not ffp:
        info = _heuristic_probe(abs_path, mtime_ns, size_bytes)
        info["probed"] = True
        return info

    codec = ""
    pix_fmt = ""
    audio_codec = ""
    width = 0
    height = 0
    duration_ms = 0
    bitrate = 0
    container = ext.lstrip(".")
    try:
        res = subprocess.run(
            [ffp, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", abs_path],
            capture_output=True,
            text=True,
            timeout=10,
            **platform_utils.popen_silent_kwargs(),
        )
        data = json.loads(res.stdout or "{}")
        fmt = data.get("format") or {}
        if fmt.get("format_name"):
            container = str(fmt.get("format_name")).split(",")[0].strip()
        if fmt.get("duration"):
            duration_ms = max(0, int(float(fmt["duration"]) * 1000))
        if fmt.get("bit_rate"):
            bitrate = max(0, int(float(fmt["bit_rate"])))
        for st_item in data.get("streams") or []:
            stype = st_item.get("codec_type")
            if stype == "video" and not codec:
                codec = str(st_item.get("codec_name") or "").lower()
                pix_fmt = str(st_item.get("pix_fmt") or "").lower()
                width = int(st_item.get("width") or 0)
                height = int(st_item.get("height") or 0)
                if not duration_ms and st_item.get("duration"):
                    duration_ms = max(0, int(float(st_item["duration"]) * 1000))
                if not bitrate and st_item.get("bit_rate"):
                    bitrate = max(0, int(float(st_item["bit_rate"])))
            elif stype == "audio" and not audio_codec:
                audio_codec = str(st_item.get("codec_name") or "").lower()
    except Exception:
        pass

    faststart = 1
    if ext in (".mp4", ".m4v", ".mov"):
        faststart = 1 if _mp4_has_faststart(abs_path) else 0

    compatible = 1
    needs_opt = 0
    reason = ""

    if not codec or width <= 0 or height <= 0:
        compatible = 0
        needs_opt = 1
        reason = "No se detectó flujo de video válido — intentar convertir a MP4"
    elif ext in UNSUPPORTED_VIDEO_CONTAINERS:
        compatible = 0
        needs_opt = 1
        reason = f"Contenedor {ext.upper()[1:]} ({codec.upper()}) incompatible directo — convertir a MP4"
    elif ext in (".mp4", ".m4v", ".mov"):
        if codec not in ("h264", "avc1"):
            compatible = 0
            needs_opt = 1
            reason = f"Códec {codec.upper()} no compatible directo — convertir a MP4 H.264"
        elif pix_fmt and pix_fmt not in WEB_SAFE_PIX_FMTS:
            compatible = 0
            needs_opt = 1
            reason = f"Perfil de color {pix_fmt} incompatible — convertir a yuv420p"
        elif ext == ".mov":
            compatible = 1
            needs_opt = 1
            reason = "Contenedor MOV — se recomienda optimizar a MP4 estándar"
        elif not faststart:
            compatible = 1
            needs_opt = 1
            reason = "MP4 sin faststart (+moov al final) — se recomienda optimizar carga instantánea"
        elif bitrate > HEAVY_BITRATE_THRESHOLD or size_bytes > 80 * 1024 * 1024:
            compatible = 1
            needs_opt = 1
            mb = max(1, size_bytes // (1024 * 1024))
            reason = f"Archivo pesado ({mb} MB) — se recomienda optimizar tamaño"
    elif ext == ".webm":
        if codec not in ("vp8", "vp9", "av1"):
            compatible = 0
            needs_opt = 1
            reason = f"WebM con códec {codec.upper()} no soportado — convertir a MP4"

    return {
        "file_path": abs_path,
        "mtime_ns": mtime_ns,
        "size_bytes": size_bytes,
        "kind": "video",
        "ext": ext,
        "container": container,
        "codec": codec,
        "pix_fmt": pix_fmt,
        "audio_codec": audio_codec,
        "width": width,
        "height": height,
        "duration_ms": duration_ms,
        "bitrate": bitrate,
        "faststart": faststart,
        "compatible": compatible,
        "needs_optimize": needs_opt,
        "reason": reason,
        "probed": True,
    }


def upsert_probe_cache(conn: sqlite3.Connection, info: dict[str, Any], thumb_name: str = "") -> None:
    with _PROBE_DB_LOCK:
        conn.execute(
            """
            INSERT OR REPLACE INTO media_probe_cache (
                file_path, mtime_ns, size_bytes, kind, ext, container, codec, pix_fmt,
                audio_codec, width, height, duration_ms, bitrate, faststart,
                compatible, needs_optimize, reason, thumb_name, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                info["file_path"],
                int(info["mtime_ns"]),
                int(info["size_bytes"]),
                info["kind"],
                info["ext"],
                info["container"],
                info["codec"],
                info["pix_fmt"],
                info["audio_codec"],
                int(info["width"]),
                int(info["height"]),
                int(info["duration_ms"]),
                int(info["bitrate"]),
                int(info["faststart"]),
                int(info["compatible"]),
                int(info["needs_optimize"]),
                info["reason"],
                thumb_name,
                int(time.time()),
            ),
        )
        conn.commit()


def probe_media_file(conn: sqlite3.Connection, abs_path: str, force: bool = False) -> dict[str, Any]:
    st = os.stat(abs_path)
    mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)))
    size_bytes = int(st.st_size)
    if not force:
        row = conn.execute("SELECT * FROM media_probe_cache WHERE file_path = ?", (abs_path,)).fetchone()
        if row and int(row["mtime_ns"]) == mtime_ns and int(row["size_bytes"]) == size_bytes:
            d = dict(row)
            d["probed"] = True
            return d
    info = probe_media_details_sync(abs_path)
    upsert_probe_cache(conn, info)
    return info


def _load_probe_map(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    rows = conn.execute("SELECT * FROM media_probe_cache").fetchall()
    return {str(r["file_path"]): dict(r) for r in rows}


def _thumb_filename(abs_path: str, mtime_ns: int) -> str:
    h = hashlib.sha1(f"{abs_path}:{mtime_ns}".encode("utf-8")).hexdigest()[:20]
    return f"{h}.jpg"


def ensure_thumbnail(abs_path: str, thumbs_dir: str) -> str:
    """Genera o retorna miniatura JPEG 360px cacheada; para SVG retorna el archivo original."""
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(abs_path)
    kind, ext = classify_extension(abs_path)
    if ext == ".svg":
        return abs_path

    os.makedirs(thumbs_dir, exist_ok=True)
    st = os.stat(abs_path)
    mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)))
    tname = _thumb_filename(abs_path, mtime_ns)
    out_jpg = os.path.join(thumbs_dir, tname)
    if os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 256:
        return out_jpg

    lk = _lock_for_thumb(tname)
    with lk:
        if os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 256:
            return out_jpg
        tmp_out = os.path.join(thumbs_dir, f".tmp_{threading.get_ident()}_{tname}")
        with _THUMB_SEM:
            try:
                ffmpeg = find_bin("ffmpeg")
                if kind == "img":
                    # Si es web compatible ligera (< 350 KB) y JPG/PNG/WebP, usar sips rápido o ffmpeg
                    if ext in (".heic", ".heif", ".tif", ".tiff", ".jpg", ".jpeg", ".png", ".bmp") and sys.platform == "darwin":
                        sips = find_bin("sips")
                        if sips:
                            res = subprocess.run(
                                [sips, "-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", "360", abs_path, "--out", tmp_out],
                                capture_output=True,
                                timeout=12,
                            )
                            if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 200:
                                os.replace(tmp_out, out_jpg)
                                return out_jpg
                    if ffmpeg:
                        res = subprocess.run(
                            [ffmpeg, "-y", "-v", "error", "-i", abs_path, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", tmp_out],
                            capture_output=True,
                            timeout=12,
                            **platform_utils.popen_silent_kwargs(),
                        )
                        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 200:
                            os.replace(tmp_out, out_jpg)
                            return out_jpg
                elif kind == "video" and ffmpeg:
                    for seek_args in (["-ss", "0.5"], []):
                        res = subprocess.run(
                            [ffmpeg, "-y", "-v", "error", *seek_args, "-i", abs_path, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", tmp_out],
                            capture_output=True,
                            timeout=15,
                            **platform_utils.popen_silent_kwargs(),
                        )
                        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 200:
                            os.replace(tmp_out, out_jpg)
                            return out_jpg
            finally:
                if os.path.isfile(tmp_out):
                    try:
                        os.remove(tmp_out)
                    except OSError:
                        pass

    if ext in DIRECT_WEB_IMAGE_EXTS:
        return abs_path
    raise RuntimeError("No se pudo generar vista previa")


class BackgroundProbeWorker:
    """Sondea en segundo plano los medios nuevos con ffprobe sin bloquear el catálogo."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._pending: set[str] = set()
        self._executor = ThreadPoolExecutor(
            max_workers=1 if (_IS_CONSTRAINED_HW or sys.platform == "win32") else 3,
            thread_name_prefix="media-probe",
        )
        self._running = False

    def is_probing(self) -> bool:
        with self._lock:
            return len(self._pending) > 0

    def enqueue_paths(self, db_path: str, paths: list[str]) -> None:
        if not paths:
            return
        to_submit: list[str] = []
        with self._lock:
            for p in paths:
                if p not in self._pending:
                    self._pending.add(p)
                    to_submit.append(p)
        if not to_submit:
            return

        def _probe_one(abs_p: str) -> None:
            conn = sqlite3.connect(db_path, timeout=20.0)
            conn.row_factory = sqlite3.Row
            try:
                if os.path.isfile(abs_p):
                    probe_media_file(conn, abs_p, force=True)
            except Exception:
                pass
            finally:
                conn.close()
                with self._lock:
                    self._pending.discard(abs_p)

        for p in to_submit:
            self._executor.submit(_probe_one, p)


_PROBE_WORKER = BackgroundProbeWorker()


def build_media_url(source_id: str, rel_path: str) -> str:
    quoted = urllib.parse.quote(rel_path.replace(os.sep, "/"))
    if source_id == "medios":
        return f"/medios_locales/{quoted}"
    if source_id == "fondos":
        return f"/fondos/{quoted}"
    return f"/media_file/{urllib.parse.quote(source_id)}/{quoted}"


def scan_unified_catalog(
    conn: sqlite3.Connection,
    db_path: str,
    medios_dir: str,
    fondos_dir: str,
    trigger_bg_probe: bool = True,
) -> dict[str, Any]:
    sources = resolve_sources(conn, medios_dir, fondos_dir)
    probe_map = _load_probe_map(conn)

    items: list[dict[str, Any]] = []
    folders_meta: list[dict[str, Any]] = []
    categories_seen: set[str] = set()
    unprobed_paths: list[str] = []

    video_count = 0
    user_video_count = 0
    image_count = 0
    incompatible_count = 0
    ext_sources_count = sum(1 for s in sources if s["kind"] == "external")

    for src in sources:
        sid = src["id"]
        sroot = src["root"]
        skind = src["kind"]
        visited_real_dirs: set[str] = set()

        for root, dirs, files in os.walk(sroot, followlinks=True):
            real_here = os.path.realpath(root)
            if real_here in visited_real_dirs:
                dirs[:] = []
                continue
            visited_real_dirs.add(real_here)
            dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in ("__MACOSX", "@eaDir"))
            files.sort()

            rel_dir = os.path.relpath(root, sroot)
            rel_folder = "" if rel_dir == "." else rel_dir.replace(os.sep, "/")

            if skind == "fondos":
                category = "Fondos" if not rel_folder else f"Fondos / {rel_folder.replace('/', ' / ')}"
            elif skind == "external":
                prefix = src["label"]
                category = prefix if not rel_folder else f"{prefix} / {rel_folder.replace('/', ' / ')}"
            else:
                category = "General" if not rel_folder else rel_folder.replace("/", " / ")

            dir_media_count = 0
            for fname in files:
                if fname.startswith("."):
                    continue
                kind, ext = classify_extension(fname)
                if not kind:
                    continue
                abs_file = os.path.abspath(os.path.join(root, fname))
                try:
                    st = os.stat(abs_file)
                except OSError:
                    continue
                mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)))
                size_bytes = int(st.st_size)
                rel_path = os.path.relpath(abs_file, sroot).replace(os.sep, "/")

                cached = probe_map.get(abs_file)
                if cached and int(cached["mtime_ns"]) == mtime_ns and int(cached["size_bytes"]) == size_bytes:
                    meta = dict(cached)
                    meta["probed"] = True
                else:
                    meta = _heuristic_probe(abs_file, mtime_ns, size_bytes)
                    unprobed_paths.append(abs_file)

                url = build_media_url(sid, rel_path)
                thumb_url = (
                    url
                    if ext == ".svg"
                    else f"/api/media/thumb?source={urllib.parse.quote(sid)}&rel={urllib.parse.quote(rel_path)}&v={mtime_ns}"
                )

                compat_bool = bool(int(meta.get("compatible", 1)))
                needs_opt_bool = bool(int(meta.get("needs_optimize", 0)))
                if kind == "video":
                    video_count += 1
                    if skind != "fondos":
                        user_video_count += 1
                else:
                    image_count += 1
                if not compat_bool:
                    incompatible_count += 1
                dir_media_count += 1
                categories_seen.add(category)

                item_id = hashlib.sha1(f"{sid}:{rel_path}".encode("utf-8")).hexdigest()[:16]
                items.append(
                    {
                        "id": item_id,
                        "source_id": sid,
                        "source_label": src["label"],
                        "source_kind": skind,
                        "rel_path": rel_path,
                        "folder": rel_folder or "General",
                        "category": category,
                        "name": fname,
                        "type": kind,
                        "ext": ext,
                        "size_bytes": size_bytes,
                        "mtime_ns": mtime_ns,
                        "url": url,
                        "thumb_url": thumb_url,
                        "codec": meta.get("codec") or "",
                        "pix_fmt": meta.get("pix_fmt") or "",
                        "width": int(meta.get("width") or 0),
                        "height": int(meta.get("height") or 0),
                        "duration_ms": int(meta.get("duration_ms") or 0),
                        "bitrate": int(meta.get("bitrate") or 0),
                        "faststart": bool(int(meta.get("faststart", 1))),
                        "compatible": compat_bool,
                        "needs_optimize": needs_opt_bool,
                        "reason": meta.get("reason") or "",
                        "probed": bool(meta.get("probed")),
                    }
                )

            # Incluir carpetas vacías visibles en orígenes de usuario para poder mover archivos ahí
            if rel_folder or skind != "fondos":
                categories_seen.add(category)
                folders_meta.append(
                    {
                        "source_id": sid,
                        "source_label": src["label"],
                        "source_kind": skind,
                        "folder": rel_folder,
                        "category": category,
                        "count": dir_media_count,
                    }
                )

    if trigger_bg_probe and unprobed_paths and db_path:
        _PROBE_WORKER.enqueue_paths(db_path, unprobed_paths)

    needs_onboarding = user_video_count == 0 and ext_sources_count == 0
    return {
        "sources": sources,
        "categories": sorted(categories_seen),
        "folders": folders_meta,
        "items": items,
        "recommended_folders": RECOMMENDED_FOLDERS,
        "probing": _PROBE_WORKER.is_probing() or bool(unprobed_paths),
        "stats": {
            "total": len(items),
            "videos": video_count,
            "user_videos": user_video_count,
            "images": image_count,
            "incompatible": incompatible_count,
            "external_sources": ext_sources_count,
            "needs_onboarding": needs_onboarding,
        },
    }


def sanitize_folder_name(raw_name: str) -> str:
    clean = re.sub(r'[<>:"\\|?*\x00-\x1f]+', "_", str(raw_name or "").strip())
    clean = re.sub(r"\.\.+", ".", clean).strip(" ./")
    if not clean or clean in (".", ".."):
        raise ValueError("Nombre de carpeta inválido")
    return clean[:80]


def sanitize_filename(raw_name: str) -> str:
    base = os.path.basename(str(raw_name or "").replace("\\", "/")).strip()
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", base).strip()
    if not clean or clean in (".", ".."):
        raise ValueError("Nombre de archivo inválido")
    return clean[:180]


def create_folder(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
    source_id: str,
    folder_name: str,
) -> dict[str, Any]:
    src = get_primary_writable_source(conn, medios_dir, fondos_dir, preferred_source_id=source_id)
    parts = [sanitize_folder_name(p) for p in folder_name.replace("\\", "/").split("/") if p.strip()]
    if not parts:
        raise ValueError("Nombre de carpeta requerido")
    root_abs = os.path.abspath(src["root"])
    dest_abs = os.path.abspath(os.path.join(root_abs, *parts))
    if not platform_utils.safe_is_subpath(root_abs, dest_abs):
        raise ValueError("Ruta de carpeta no permitida")
    os.makedirs(dest_abs, exist_ok=True)
    return {"ok": True, "source_id": src["id"], "folder": "/".join(parts)}


def create_recommended_folders(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
    source_id: str = "",
) -> dict[str, Any]:
    src = get_primary_writable_source(conn, medios_dir, fondos_dir, preferred_source_id=source_id)
    root_abs = os.path.abspath(src["root"])
    created: list[str] = []
    for folder in RECOMMENDED_FOLDERS:
        target = os.path.abspath(os.path.join(root_abs, folder))
        if platform_utils.safe_is_subpath(root_abs, target):
            if not os.path.exists(target):
                os.makedirs(target, exist_ok=True)
                created.append(folder)
    with _PROBE_DB_LOCK:
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('media_suggested_dirs_done', '1')")
        conn.commit()
    return {"ok": True, "source_id": src["id"], "created": created, "folders": RECOMMENDED_FOLDERS}


def _unique_dest_path(dest_dir: str, filename: str) -> str:
    stem, ext = os.path.splitext(filename)
    cand = os.path.join(dest_dir, filename)
    idx = 2
    while os.path.exists(cand):
        cand = os.path.join(dest_dir, f"{stem}_{idx}{ext}")
        idx += 1
    return cand


def move_media_items(
    conn: sqlite3.Connection,
    medios_dir: str,
    fondos_dir: str,
    items_spec: list[dict[str, str]],
    dest_source_id: str,
    dest_folder: str,
) -> dict[str, Any]:
    dest_src = get_primary_writable_source(conn, medios_dir, fondos_dir, preferred_source_id=dest_source_id)
    dest_root = os.path.abspath(dest_src["root"])
    clean_parts = [sanitize_folder_name(p) for p in str(dest_folder or "").replace("\\", "/").split("/") if p.strip()]
    if clean_parts == ["General"]:
        clean_parts = []
    dest_dir = os.path.abspath(os.path.join(dest_root, *clean_parts)) if clean_parts else dest_root
    if not platform_utils.safe_is_subpath(dest_root, dest_dir):
        raise ValueError("Carpeta destino inválida")
    os.makedirs(dest_dir, exist_ok=True)

    moved: list[dict[str, str]] = []
    for item in items_spec:
        sid = str(item.get("source_id") or "").strip()
        rel = str(item.get("rel_path") or "").strip()
        if not sid or not rel:
            continue
        _, _, src_abs = resolve_safe_path(conn, medios_dir, fondos_dir, sid, rel)
        if not os.path.isfile(src_abs):
            continue
        if os.path.dirname(src_abs) == dest_dir:
            continue
        dst_abs = _unique_dest_path(dest_dir, os.path.basename(src_abs))
        shutil.move(src_abs, dst_abs)
        with _PROBE_DB_LOCK:
            conn.execute("DELETE FROM media_probe_cache WHERE file_path = ?", (src_abs,))
            conn.commit()
        new_rel = os.path.relpath(dst_abs, dest_root).replace(os.sep, "/")
        moved.append({"from": src_abs, "to": dst_abs, "url": build_media_url(dest_src["id"], new_rel)})
    return {"ok": True, "moved": moved, "count": len(moved)}


def pick_folder_native() -> dict[str, Any]:
    """Abre el selector nativo de carpetas en macOS, Windows y Linux."""
    return platform_utils.pick_folder_cross_platform()


def _convert_single_media(
    src_abs: str,
    keep_original: bool,
    progress_cb: Any = None,
) -> dict[str, Any]:
    """
    Convierte un video o imagen incompatible al estándar compatible (MP4 H.264 +faststart o JPG),
    valida el resultado antes de aplicarlo y reemplaza/elimina el original si keep_original=False.
    """
    if not os.path.isfile(src_abs):
        raise FileNotFoundError(f"Archivo no encontrado: {src_abs}")

    orig_info = probe_media_details_sync(src_abs)
    kind = orig_info["kind"]
    orig_dir = os.path.dirname(src_abs)
    stem, ext = os.path.splitext(os.path.basename(src_abs))
    orig_size = int(orig_info["size_bytes"])

    if kind == "img":
        dest_jpg = os.path.join(orig_dir, f"{stem}.jpg")
        if keep_original and os.path.abspath(dest_jpg) == os.path.abspath(src_abs):
            dest_jpg = os.path.join(orig_dir, f"{stem}_optimizado.jpg")
        elif keep_original and os.path.exists(dest_jpg) and os.path.abspath(dest_jpg) != os.path.abspath(src_abs):
            dest_jpg = _unique_dest_path(orig_dir, f"{stem}_optimizado.jpg")
        tmp_out = os.path.join(orig_dir, f".tmp_conv_{os.getpid()}_{threading.get_ident()}.jpg")
        try:
            ok_conv = False
            sips = find_bin("sips") if sys.platform == "darwin" else None
            if sips and ext in (".heic", ".heif", ".tif", ".tiff", ".png", ".bmp", ".jpg", ".jpeg"):
                res = subprocess.run(
                    [sips, "-s", "format", "jpeg", "-s", "formatOptions", "90", src_abs, "--out", tmp_out],
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                ok_conv = res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 1024
            if not ok_conv:
                ffmpeg = find_bin("ffmpeg")
                if not ffmpeg:
                    raise RuntimeError("Se requiere ffmpeg o sips para convertir la imagen.")
                res = subprocess.run(
                    [ffmpeg, "-y", "-v", "error", "-i", src_abs, "-frames:v", "1", "-qscale:v", "2", tmp_out],
                    capture_output=True,
                    text=True,
                    timeout=45,
                    **platform_utils.popen_silent_kwargs(),
                )
                if res.returncode != 0 or not os.path.isfile(tmp_out) or os.path.getsize(tmp_out) < 1024:
                    raise RuntimeError(res.stderr.strip() or "No se pudo convertir la imagen a JPG.")

            check = probe_media_details_sync(tmp_out)
            if check["width"] <= 0 or check["height"] <= 0:
                raise RuntimeError("La imagen convertida resultó inválida.")
            os.replace(tmp_out, dest_jpg)
            if not keep_original and os.path.abspath(src_abs) != os.path.abspath(dest_jpg):
                try:
                    os.remove(src_abs)
                except OSError:
                    pass
            if progress_cb:
                progress_cb(100)
            return {
                "src_abs": src_abs,
                "dest_abs": dest_jpg,
                "orig_size": orig_size,
                "new_size": os.path.getsize(dest_jpg),
                "keep_original": keep_original,
            }
        finally:
            if os.path.isfile(tmp_out):
                try:
                    os.remove(tmp_out)
                except OSError:
                    pass

    # Conversión de Video con skill video-compression-optimizer (libx264 + high 4.0 + yuv420p +faststart)
    ffmpeg = find_bin("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg no está instalado en el sistema para convertir videos.")

    dest_mp4 = os.path.join(orig_dir, f"{stem}.mp4")
    if keep_original and os.path.exists(dest_mp4):
        dest_mp4 = _unique_dest_path(orig_dir, f"{stem}_optimizado.mp4")

    tmp_out = os.path.join(orig_dir, f".tmp_conv_{os.getpid()}_{threading.get_ident()}.mp4")
    has_audio = bool(orig_info.get("audio_codec"))
    duration_ms = max(0, int(orig_info.get("duration_ms") or 0))

    cmd = [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-i",
        src_abs,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-profile:v",
        "high",
        "-level",
        "4.0",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
    ]
    if has_audio:
        cmd.extend(["-c:a", "aac", "-b:a", "128k"])
    else:
        cmd.append("-an")
    cmd.extend(["-progress", "pipe:1", "-nostats", tmp_out])

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            **platform_utils.popen_silent_kwargs(),
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    val_us = int(line.split("=", 1)[1])
                    if duration_ms > 0 and progress_cb:
                        pct = min(99, max(1, int((val_us / 1000.0) / float(duration_ms) * 100)))
                        progress_cb(pct)
                except ValueError:
                    pass
        _, err_out = proc.communicate(timeout=300)
        if proc.returncode != 0:
            raise RuntimeError((err_out or "").strip() or "FFmpeg falló al convertir el video.")
        if not os.path.isfile(tmp_out) or os.path.getsize(tmp_out) < 1024:
            raise RuntimeError("El MP4 convertido quedó vacío o corrupto.")

        validated = probe_media_details_sync(tmp_out)
        if not validated["compatible"] or validated["codec"] != "h264" or validated["width"] <= 0 or validated["duration_ms"] <= 0:
            raise RuntimeError("La validación post-conversión falló: el archivo generado no cumple H.264 compatible.")

        os.replace(tmp_out, dest_mp4)
        if not keep_original and os.path.abspath(src_abs) != os.path.abspath(dest_mp4):
            try:
                os.remove(src_abs)
            except OSError:
                pass
        if progress_cb:
            progress_cb(100)
        return {
            "src_abs": src_abs,
            "dest_abs": dest_mp4,
            "orig_size": orig_size,
            "new_size": os.path.getsize(dest_mp4),
            "keep_original": keep_original,
        }
    finally:
        if os.path.isfile(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass


class MediaConvertManager:
    """Cola en segundo plano para convertir/optimizar videos e imágenes sin congelar la UI."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._cancel_event: threading.Event | None = None
        self._state: dict[str, Any] = {
            "job_id": "",
            "status": "idle",
            "total": 0,
            "completed": 0,
            "failed": 0,
            "current_name": "",
            "current_pct": 0,
            "last_error": "",
            "results": [],
        }

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def start(
        self,
        db_path: str,
        medios_dir: str,
        fondos_dir: str,
        items_spec: list[dict[str, Any]],
        keep_original: bool = False,
    ) -> dict[str, Any]:
        if not items_spec:
            raise ValueError("No hay archivos seleccionados para convertir.")

        with self._lock:
            if self._state["status"] == "running" and self._thread and self._thread.is_alive():
                raise RuntimeError("Ya hay una conversión en curso. Espera a que termine.")

        cancel_ev = threading.Event()
        job_id = f"conv_{int(time.time() * 1000)}"
        with self._lock:
            self._cancel_event = cancel_ev
            self._state = {
                "job_id": job_id,
                "status": "running",
                "total": len(items_spec),
                "completed": 0,
                "failed": 0,
                "current_name": "",
                "current_pct": 0,
                "last_error": "",
                "results": [],
            }

        def _worker() -> None:
            conn = sqlite3.connect(db_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            try:
                for spec in items_spec:
                    if cancel_ev.is_set():
                        break
                    sid = str(spec.get("source_id") or "").strip()
                    rel = str(spec.get("rel_path") or "").strip()
                    keep = bool(spec.get("keep_original", keep_original))
                    with self._lock:
                        self._state["current_name"] = os.path.basename(rel)
                        self._state["current_pct"] = 2
                    try:
                        src_meta, _, src_abs = resolve_safe_path(conn, medios_dir, fondos_dir, sid, rel)

                        def _on_pct(pct: int) -> None:
                            with self._lock:
                                self._state["current_pct"] = pct

                        conv_res = _convert_single_media(src_abs, keep_original=keep, progress_cb=_on_pct)
                        # Actualizar caché probe del destino y limpiar registro previo si se eliminó
                        if not keep and os.path.abspath(conv_res["src_abs"]) != os.path.abspath(conv_res["dest_abs"]):
                            with _PROBE_DB_LOCK:
                                conn.execute("DELETE FROM media_probe_cache WHERE file_path = ?", (conv_res["src_abs"],))
                                conn.commit()
                        probe_media_file(conn, conv_res["dest_abs"], force=True)
                        new_rel = os.path.relpath(conv_res["dest_abs"], src_meta["root"]).replace(os.sep, "/")
                        conv_res["new_rel_path"] = new_rel
                        conv_res["new_url"] = build_media_url(src_meta["id"], new_rel)
                        conv_res["new_name"] = os.path.basename(conv_res["dest_abs"])
                        with self._lock:
                            self._state["completed"] += 1
                            self._state["current_pct"] = 100
                            self._state["results"].append(conv_res)
                    except Exception as exc:
                        with self._lock:
                            self._state["completed"] += 1
                            self._state["failed"] += 1
                            self._state["last_error"] = str(exc)[:240]
            finally:
                conn.close()
                with self._lock:
                    if self._state.get("job_id") == job_id:
                        if cancel_ev.is_set():
                            self._state["status"] = "cancelled"
                        elif self._state["failed"] > 0 and len(self._state["results"]) == 0:
                            self._state["status"] = "error"
                        else:
                            self._state["status"] = "done"

        th = threading.Thread(target=_worker, daemon=True, name="media-convert-worker")
        with self._lock:
            self._thread = th
        th.start()
        return self.get_status()


# ============================================================
# GESTOR DE AUDIO LOCAL (TODOS LOS FORMATOS + CACHÉ FFmpeg)
# ============================================================
AUDIO_DIRECT_EXTS: set[str] = {
    ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus",
    ".flac", ".weba", ".webm", ".m4b", ".m4p", ".spx",
}
AUDIO_CONVERT_EXTS: set[str] = {
    ".wma", ".aiff", ".aif", ".aifc", ".alac", ".ape", ".amr",
    ".ac3", ".eac3", ".dts", ".mka", ".wv", ".mp2", ".mpa",
    ".3ga", ".3gp", ".caf", ".au", ".snd", ".ra", ".rm",
    ".mod", ".xm", ".it", ".s3m", ".mid", ".midi",
    ".mp4", ".mov", ".mkv", ".avi",
}
AUDIO_ALL_EXTS: set[str] = AUDIO_DIRECT_EXTS | AUDIO_CONVERT_EXTS


def get_audio_external_dirs(conn: sqlite3.Connection) -> list[str]:
    row = conn.execute("SELECT value FROM settings WHERE key='audio_external_dirs'").fetchone()
    if not row or not row[0]:
        return []
    try:
        parsed = json.loads(row[0])
    except Exception:
        return []
    if not isinstance(parsed, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for p in parsed:
        if not isinstance(p, str) or not p.strip():
            continue
        norm = os.path.abspath(os.path.expanduser(p.strip()))
        if norm not in seen and os.path.isdir(norm):
            seen.add(norm)
            out.append(norm)
    return out


def _save_audio_external_dirs(conn: sqlite3.Connection, dirs: list[str]) -> list[str]:
    clean: list[str] = []
    seen: set[str] = set()
    for d in dirs:
        norm = os.path.abspath(os.path.expanduser(str(d or "").strip()))
        if norm and norm not in seen and os.path.isdir(norm):
            seen.add(norm)
            clean.append(norm)
    conn.execute(
        "INSERT OR REPLACE INTO settings(key, value) VALUES ('audio_external_dirs', ?)",
        (json.dumps(clean, ensure_ascii=False),),
    )
    conn.commit()
    return clean


def add_audio_external_dir(conn: sqlite3.Connection, folder_path: str) -> dict[str, Any]:
    norm = os.path.abspath(os.path.expanduser(str(folder_path or "").strip()))
    if not norm or not os.path.isdir(norm):
        raise ValueError("La carpeta de audio indicada no existe o no es accesible.")
    cur = get_audio_external_dirs(conn)
    if norm not in cur:
        cur.append(norm)
    saved = _save_audio_external_dirs(conn, cur)
    return {"dirs": saved, "added": norm}


def remove_audio_external_dir(conn: sqlite3.Connection, folder_path: str) -> dict[str, Any]:
    norm = os.path.abspath(os.path.expanduser(str(folder_path or "").strip()))
    cur = [d for d in get_audio_external_dirs(conn) if os.path.abspath(d) != norm]
    saved = _save_audio_external_dirs(conn, cur)
    return {"dirs": saved}


def resolve_audio_sources(conn: sqlite3.Connection, audio_local_dir: str) -> list[dict[str, Any]]:
    os.makedirs(audio_local_dir, exist_ok=True)
    sources: list[dict[str, Any]] = [
        {
            "id": "audio_local",
            "label": "audio_local (Mi Equipo)",
            "root": os.path.abspath(audio_local_dir),
            "removable": False,
        }
    ]
    seen_roots = {os.path.abspath(audio_local_dir)}
    for idx, d in enumerate(get_audio_external_dirs(conn), start=1):
        root_abs = os.path.abspath(d)
        if root_abs in seen_roots or not os.path.isdir(root_abs):
            continue
        seen_roots.add(root_abs)
        sources.append(
            {
                "id": f"audext_{idx}",
                "label": os.path.basename(root_abs) or root_abs,
                "root": root_abs,
                "removable": True,
            }
        )
    return sources


def build_audio_url(source_id: str, rel_path: str) -> str:
    parts = [urllib.parse.quote(p, safe="") for p in rel_path.replace("\\", "/").split("/") if p]
    return f"/audio_local_file/{urllib.parse.quote(source_id, safe='')}/" + "/".join(parts)


def resolve_safe_audio_path(
    conn: sqlite3.Connection,
    audio_local_dir: str,
    source_id: str,
    rel_path: str,
) -> tuple[dict[str, Any], str, str]:
    sources = {s["id"]: s for s in resolve_audio_sources(conn, audio_local_dir)}
    src = sources.get(source_id)
    if not src:
        raise ValueError("Origen de audio desconocido")
    clean_rel = os.path.normpath(rel_path.lstrip("/").replace("/", os.sep))
    if clean_rel in (".", "") or clean_rel.startswith(".."):
        raise ValueError("Ruta de audio inválida")
    root_abs = os.path.abspath(src["root"])
    target_abs = os.path.abspath(os.path.join(root_abs, clean_rel))
    if not platform_utils.safe_is_subpath(root_abs, target_abs):
        raise ValueError("Acceso denegado fuera de la carpeta de audio")
    return src, clean_rel.replace(os.sep, "/"), target_abs


def _fold_text(txt: str) -> str:
    norm = unicodedata.normalize("NFD", str(txt or "").lower())
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")


def scan_local_audio_catalog(
    conn: sqlite3.Connection,
    audio_local_dir: str,
    query: str = "",
) -> dict[str, Any]:
    sources = resolve_audio_sources(conn, audio_local_dir)
    q_fold = _fold_text(query.strip())
    items: list[dict[str, Any]] = []
    for src in sources:
        root_abs = src["root"]
        if not os.path.isdir(root_abs):
            continue
        for cur_dir, dirnames, filenames in os.walk(root_abs):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                ext = os.path.splitext(fname)[1].lower()
                if ext not in AUDIO_ALL_EXTS:
                    continue
                abs_path = os.path.join(cur_dir, fname)
                rel = os.path.relpath(abs_path, root_abs).replace(os.sep, "/")
                folder = os.path.dirname(rel) or "General"
                title = os.path.splitext(fname)[0]
                if q_fold:
                    hay = _fold_text(f"{fname} {folder} {src['label']} {ext}")
                    if q_fold not in hay:
                        continue
                try:
                    st = os.stat(abs_path)
                    size_bytes = int(st.st_size)
                    mtime_ns = int(st.st_mtime_ns)
                except OSError:
                    continue
                direct_play = ext in AUDIO_DIRECT_EXTS
                items.append(
                    {
                        "key": f"{src['id']}:{rel}",
                        "source_id": src["id"],
                        "source_label": src["label"],
                        "rel_path": rel,
                        "folder": folder,
                        "name": fname,
                        "title": title,
                        "ext": ext.lstrip(".").upper(),
                        "size_bytes": size_bytes,
                        "mtime_ns": mtime_ns,
                        "direct_play": direct_play,
                        "needs_convert": not direct_play,
                        "url": build_audio_url(src["id"], rel),
                    }
                )
    return {
        "sources": sources,
        "items": items,
        "total": len(items),
        "supported_exts": sorted(AUDIO_ALL_EXTS),
    }


def prepare_local_audio_playback(
    conn: sqlite3.Connection,
    audio_local_dir: str,
    audio_cache_dir: str,
    source_id: str,
    rel_path: str,
) -> dict[str, Any]:
    src, rel_norm, abs_path = resolve_safe_audio_path(conn, audio_local_dir, source_id, rel_path)
    if not os.path.isfile(abs_path):
        raise ValueError("El archivo de audio ya no existe en el disco.")
    ext = os.path.splitext(abs_path)[1].lower()
    if ext not in AUDIO_ALL_EXTS:
        raise ValueError(f"Formato de audio no reconocido: {ext or 'sin extensión'}")
    stem = os.path.splitext(os.path.basename(abs_path))[0]
    if ext in AUDIO_DIRECT_EXTS:
        return {
            "ok": True,
            "key": f"{src['id']}:{rel_norm}",
            "title": stem,
            "ext": ext.lstrip(".").upper(),
            "url": build_audio_url(src["id"], rel_norm),
            "converted": False,
        }

    st = os.stat(abs_path)
    sig = f"{abs_path}|{st.st_mtime_ns}|{st.st_size}".encode("utf-8", errors="ignore")
    digest = hashlib.sha1(sig).hexdigest()[:20]
    os.makedirs(audio_cache_dir, exist_ok=True)
    cache_mp3 = os.path.join(audio_cache_dir, f"{digest}.mp3")
    if os.path.isfile(cache_mp3) and os.path.getsize(cache_mp3) >= 256:
        return {
            "ok": True,
            "key": f"{src['id']}:{rel_norm}",
            "title": stem,
            "ext": ext.lstrip(".").upper(),
            "url": f"/audio_cache/{digest}.mp3",
            "converted": True,
            "cached": True,
        }

    ffmpeg = find_bin("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            f"El formato {ext.upper()} requiere ffmpeg para reproducirse en consola. Instala ffmpeg o convierte a MP3/WAV/M4A."
        )
    tmp_mp3 = os.path.join(audio_cache_dir, f".tmp_aud_{digest}_{os.getpid()}.mp3")
    try:
        res = subprocess.run(
            [ffmpeg, "-y", "-v", "error", "-i", abs_path, "-vn", "-acodec", "libmp3lame", "-ab", "192k", "-ar", "44100", tmp_mp3],
            capture_output=True,
            text=True,
            timeout=180,
            **platform_utils.popen_silent_kwargs(),
        )
        if res.returncode != 0 or not os.path.isfile(tmp_mp3) or os.path.getsize(tmp_mp3) < 256:
            raise RuntimeError(res.stderr.strip() or f"No se pudo preparar {os.path.basename(abs_path)}")
        os.replace(tmp_mp3, cache_mp3)
    finally:
        if os.path.isfile(tmp_mp3):
            try:
                os.remove(tmp_mp3)
            except OSError:
                pass

    return {
        "ok": True,
        "key": f"{src['id']}:{rel_norm}",
        "title": stem,
        "ext": ext.lstrip(".").upper(),
        "url": f"/audio_cache/{digest}.mp3",
        "converted": True,
        "cached": False,
    }


def pick_audio_files_native() -> dict[str, Any]:
    return platform_utils.pick_audio_files_cross_platform()


def import_audio_files_into_local(audio_local_dir: str, file_paths: list[str]) -> list[dict[str, Any]]:
    os.makedirs(audio_local_dir, exist_ok=True)
    root_abs = os.path.abspath(audio_local_dir)
    imported: list[dict[str, Any]] = []
    for raw_p in file_paths:
        src_abs = os.path.abspath(str(raw_p or "").strip())
        if not src_abs or not os.path.isfile(src_abs):
            continue
        clean_fname = sanitize_filename(os.path.basename(src_abs))
        ext = os.path.splitext(clean_fname)[1].lower()
        if ext not in AUDIO_ALL_EXTS:
            continue
        if platform_utils.safe_is_subpath(root_abs, src_abs):
            dest_abs = src_abs
        else:
            dest_abs = _unique_dest_path(root_abs, clean_fname)
            shutil.copy2(src_abs, dest_abs)
        rel_path = os.path.relpath(dest_abs, root_abs).replace(os.sep, "/")
        imported.append(
            {
                "key": f"audio_local:{rel_path}",
                "source_id": "audio_local",
                "source_label": "audio_local (Mi Equipo)",
                "rel_path": rel_path,
                "folder": os.path.dirname(rel_path) or "General",
                "name": os.path.basename(dest_abs),
                "title": os.path.splitext(os.path.basename(dest_abs))[0],
                "ext": ext.lstrip(".").upper(),
                "size_bytes": os.path.getsize(dest_abs),
                "direct_play": ext in AUDIO_DIRECT_EXTS,
                "needs_convert": ext not in AUDIO_DIRECT_EXTS,
                "url": build_audio_url("audio_local", rel_path),
            }
        )
    return imported


def delete_local_audio_item(
    conn: sqlite3.Connection,
    audio_local_dir: str,
    source_id: str,
    rel_path: str,
) -> dict[str, Any]:
    if source_id != "audio_local":
        raise ValueError("Solo puedes eliminar archivos agregados en audio_local; las carpetas externas se desvinculan.")
    _, _, target_abs = resolve_safe_audio_path(conn, audio_local_dir, source_id, rel_path)
    removed = False
    if os.path.isfile(target_abs):
        os.remove(target_abs)
        removed = True
    return {"ok": True, "removed": removed}


def clear_added_local_audio(audio_local_dir: str, audio_cache_dir: str) -> dict[str, Any]:
    removed = 0
    root_abs = os.path.abspath(audio_local_dir)
    if os.path.isdir(root_abs):
        for name in os.listdir(root_abs):
            p = os.path.join(root_abs, name)
            try:
                if os.path.isdir(p):
                    shutil.rmtree(p, ignore_errors=True)
                    removed += 1
                elif os.path.isfile(p):
                    os.remove(p)
                    removed += 1
            except OSError:
                pass
    cache_abs = os.path.abspath(audio_cache_dir)
    if os.path.isdir(cache_abs):
        for name in os.listdir(cache_abs):
            p = os.path.join(cache_abs, name)
            if os.path.isfile(p) and name.endswith(".mp3"):
                try:
                    os.remove(p)
                except OSError:
                    pass
    return {"ok": True, "removed": removed}
