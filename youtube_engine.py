"""Motor de YouTube sin anuncios y Fondos de Video en Loop por enlace (ProyekMedIA).

Extrae flujos directos MP4/M4A mediante yt-dlp (con Node JS runtime si está disponible)
y los sirve mediante un proxy local con soporte de HTTP Range (206 Partial Content) para
reproducirse en <video> HTML5 nativo con:
  - 0 anuncios previos o intermedios.
  - Bucle infinito (loop) fluido en fondos de video heredando iluminación/brillo.
  - Descarga opcional a MP4 local en fondos/YouTube/ para uso 100% offline.
  - Respaldo automático transparente al iframe estándar en transmisiones en vivo.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import platform_utils

_CACHE_LOCK = threading.Lock()
_STREAM_CACHE: dict[str, dict[str, Any]] = {}
_STREAM_TTL_SEC = 40 * 60

_DL_LOCK = threading.Lock()
_DL_JOBS: dict[str, dict[str, Any]] = {}


def parse_youtube_id(raw: str) -> str:
    """Extrae el ID de 11 caracteres desde URL o ID directo de YouTube."""
    s = str(raw or "").strip()
    if not s:
        return ""
    m = re.search(r"(?:v=|youtu\.be/|/embed/|/shorts/|/live/)([a-zA-Z0-9_-]{6,20})", s)
    if m:
        return m.group(1)
    if re.fullmatch(r"[a-zA-Z0-9_-]{11}", s):
        return s
    return ""


def _find_ytdlp_cmd() -> list[str]:
    """Localiza el ejecutable yt-dlp empaquetado/sistema o cae al módulo Python."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    found = platform_utils.find_bundled_or_system_bin("yt-dlp", base_dir=base_dir)
    if found:
        return [found]
    return [sys.executable, "-m", "yt_dlp"]


def _find_node_bin() -> str:
    """Localiza Node.js para resolver desafíos JS de YouTube cuando sea necesario."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    found = platform_utils.find_bundled_or_system_bin("node", base_dir=base_dir)
    if found:
        return found
    for cand in (
        r"C:\Program Files\nodejs\node.exe",
        r"C:\Program Files (x86)\nodejs\node.exe",
    ):
        if os.path.isfile(cand):
            return cand
    return ""


def _run_ytdlp_json(video_id: str, client_args: str = "") -> dict[str, Any]:
    """Ejecuta yt-dlp -J con manejo de timeout y runtime JS."""
    cmd = _find_ytdlp_cmd() + [
        "--no-warnings",
        "--no-update",
        "--skip-download",
        "--no-playlist",
        "-J",
    ]
    node_bin = _find_node_bin()
    if node_bin:
        cmd += ["--js-runtimes", f"node:{node_bin}"]
    if client_args:
        cmd += ["--extractor-args", client_args]
    url = f"https://www.youtube.com/watch?v={urllib.parse.quote(video_id)}"
    cmd.append(url)
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25, **platform_utils.popen_silent_kwargs())
    if proc.returncode != 0 or not proc.stdout.strip():
        err_msg = (proc.stderr or "").strip() or f"yt-dlp salió con código {proc.returncode}"
        raise RuntimeError(err_msg)
    return json.loads(proc.stdout)


def _audio_pref_score(fmt: dict[str, Any]) -> tuple[int, int, float]:
    """Prioriza audio M4A original/español sobre pistas dobladas automáticamente."""
    lang = str(fmt.get("language") or "").lower()
    note = str(fmt.get("format_note") or "").lower()
    is_dub = ("dubbed" in note) or ("doblado" in note)
    orig_rank = 0 if is_dub else 1
    lang_rank = 2 if lang.startswith("es") else (1 if not lang else 0)
    if "original" in note or "default" in note:
        lang_rank += 2
    abr = float(fmt.get("abr") or fmt.get("tbr") or 0)
    return (orig_rank, lang_rank, abr)


def _select_best_html5_streams(info: dict[str, Any]) -> dict[str, Any]:
    """Selecciona flujos MP4/M4A H.264 compatibles con HTML5 Range sin anuncios."""
    formats = info.get("formats") or []
    is_live = bool(info.get("is_live"))
    if is_live:
        return {"mode": "iframe", "reason": "live", "is_live": True}

    https_fmts = [
        f for f in formats
        if f.get("url") and str(f.get("protocol") or "").startswith("https")
    ]

    muxed_h264 = [
        f for f in https_fmts
        if f.get("ext") == "mp4"
        and str(f.get("vcodec") or "").startswith("avc1")
        and str(f.get("acodec") or "none") != "none"
    ]
    hd_muxed = [f for f in muxed_h264 if int(f.get("height") or 0) >= 720]
    if hd_muxed:
        best_m = max(hd_muxed, key=lambda f: (int(f.get("height") or 0), float(f.get("tbr") or 0)))
        return {
            "mode": "direct",
            "muxed": True,
            "video_fmt": best_m,
            "audio_fmt": None,
            "width": int(best_m.get("width") or 0),
            "height": int(best_m.get("height") or 0),
            "has_audio": True,
        }

    video_only_h264 = [
        f for f in https_fmts
        if f.get("ext") == "mp4"
        and str(f.get("vcodec") or "").startswith("avc1")
        and str(f.get("acodec") or "none") == "none"
        and int(f.get("height") or 0) <= 1080
    ]
    audio_m4a = [
        f for f in https_fmts
        if f.get("ext") == "m4a"
        and str(f.get("vcodec") or "none") == "none"
        and str(f.get("acodec") or "none") != "none"
    ]
    if video_only_h264:
        best_v = max(video_only_h264, key=lambda f: (int(f.get("height") or 0), float(f.get("tbr") or 0)))
        best_a = max(audio_m4a, key=_audio_pref_score) if audio_m4a else None
        return {
            "mode": "direct",
            "muxed": best_a is None,
            "video_fmt": best_v,
            "audio_fmt": best_a,
            "width": int(best_v.get("width") or 0),
            "height": int(best_v.get("height") or 0),
            "has_audio": best_a is not None,
        }

    if muxed_h264:
        best_m = max(muxed_h264, key=lambda f: (int(f.get("height") or 0), float(f.get("tbr") or 0)))
        return {
            "mode": "direct",
            "muxed": True,
            "video_fmt": best_m,
            "audio_fmt": None,
            "width": int(best_m.get("width") or 0),
            "height": int(best_m.get("height") or 0),
            "has_audio": True,
        }

    return {"mode": "iframe", "reason": "no_compatible_mp4", "is_live": False}


def invalidate_cache(video_id: str) -> None:
    vid = parse_youtube_id(video_id)
    if not vid:
        return
    with _CACHE_LOCK:
        _STREAM_CACHE.pop(vid, None)


def resolve_youtube_stream(raw_or_id: str, force_refresh: bool = False) -> dict[str, Any]:
    """Resuelve un ID/URL de YouTube a metadatos + proxy HTML5 sin anuncios o respaldo iframe."""
    vid = parse_youtube_id(raw_or_id)
    if not vid:
        raise ValueError("URL o ID de YouTube no válido")

    now = time.time()
    if not force_refresh:
        with _CACHE_LOCK:
            cached = _STREAM_CACHE.get(vid)
            if cached and (now - cached.get("cached_at", 0)) < _STREAM_TTL_SEC:
                return dict(cached["public"])

    info = None
    last_err = ""
    for client_args in ("", "youtube:player_client=android,web"):
        try:
            info = _run_ytdlp_json(vid, client_args=client_args)
            if info:
                sel = _select_best_html5_streams(info)
                if sel.get("mode") == "direct" or sel.get("is_live"):
                    break
        except Exception as exc:
            last_err = str(exc)

    if not info:
        fallback = {
            "ok": True,
            "id": vid,
            "url": f"https://www.youtube.com/watch?v={vid}",
            "title": vid,
            "channel": "",
            "duration_sec": 0,
            "is_live": False,
            "mode": "iframe",
            "reason": last_err or "fallback",
            "width": 0,
            "height": 0,
            "has_audio": True,
            "video_proxy_url": "",
            "audio_proxy_url": "",
            "thumb_url": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        }
        return fallback

    sel = _select_best_html5_streams(info)
    has_audio = bool(sel.get("has_audio"))
    public = {
        "ok": True,
        "id": vid,
        "url": f"https://www.youtube.com/watch?v={vid}",
        "title": str(info.get("title") or vid),
        "channel": str(info.get("uploader") or info.get("channel") or ""),
        "duration_sec": int(info.get("duration") or 0),
        "is_live": bool(sel.get("is_live")),
        "mode": sel.get("mode", "iframe"),
        "reason": sel.get("reason", ""),
        "muxed": bool(sel.get("muxed")),
        "width": int(sel.get("width") or 0),
        "height": int(sel.get("height") or 0),
        "has_audio": has_audio,
        "video_proxy_url": f"/api/youtube/stream?v={vid}&kind=video" if sel.get("mode") == "direct" else "",
        "audio_proxy_url": (
            f"/api/youtube/stream?v={vid}&kind=audio"
            if sel.get("mode") == "direct" and sel.get("audio_fmt")
            else ""
        ),
        "thumb_url": str(info.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
    }

    with _CACHE_LOCK:
        _STREAM_CACHE[vid] = {
            "cached_at": now,
            "public": public,
            "video_fmt": sel.get("video_fmt"),
            "audio_fmt": sel.get("audio_fmt"),
        }
    return dict(public)


def _get_cached_format(vid: str, kind: str) -> dict[str, Any] | None:
    with _CACHE_LOCK:
        entry = _STREAM_CACHE.get(vid)
    if not entry or (time.time() - entry.get("cached_at", 0)) >= _STREAM_TTL_SEC:
        resolve_youtube_stream(vid, force_refresh=True)
        with _CACHE_LOCK:
            entry = _STREAM_CACHE.get(vid)
    if not entry:
        return None
    return entry.get("audio_fmt") if kind == "audio" else entry.get("video_fmt")


def proxy_youtube_stream(handler: Any, vid: str, kind: str = "video") -> None:
    """Retransmite video/audio directo desde YouTube soportando Range bytes para <video>/<audio>."""
    clean_vid = parse_youtube_id(vid)
    if not clean_vid:
        handler.send_error(400, "Invalid YouTube ID")
        return

    kind_norm = "audio" if kind == "audio" else "video"
    range_hdr = handler.headers.get("Range")

    for attempt in range(2):
        fmt = _get_cached_format(clean_vid, kind_norm)
        if not fmt or not fmt.get("url"):
            handler.send_error(404, "Direct HTML5 stream unavailable")
            return
        target_url = fmt["url"]
        up_headers = dict(fmt.get("http_headers") or {})
        up_headers.setdefault(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        )
        if range_hdr:
            m = re.match(r"bytes=(\d+)-(\d*)", str(range_hdr).strip(), re.I)
            if m:
                start = int(m.group(1))
                max_span = 1536 * 1024  # 1.5 MB por petición para no saturar sockets HTTP/1.1 del navegador
                if m.group(2):
                    end = min(int(m.group(2)), start + max_span - 1)
                else:
                    end = start + max_span - 1
                fsize = int(fmt.get("filesize") or 0)
                if fsize > 0:
                    end = min(end, fsize - 1)
                if start <= end:
                    up_headers["Range"] = f"bytes={start}-{end}"
                else:
                    up_headers["Range"] = range_hdr
            else:
                up_headers["Range"] = range_hdr

        req = urllib.request.Request(target_url, headers=up_headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                status = getattr(resp, "status", 200) or 200
                ctype = resp.headers.get("Content-Type") or ("audio/mp4" if kind_norm == "audio" else "video/mp4")
                clen = resp.headers.get("Content-Length")
                crange = resp.headers.get("Content-Range")
                handler.send_response(status)
                handler.send_header("Content-Type", ctype)
                handler.send_header("Accept-Ranges", "bytes")
                handler.send_header("Cache-Control", "no-store")
                if crange:
                    handler.send_header("Content-Range", crange)
                if clen:
                    handler.send_header("Content-Length", clen)
                handler.end_headers()
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    handler.wfile.write(chunk)
                return
        except urllib.error.HTTPError as http_err:
            if http_err.code in (403, 410) and attempt == 0:
                invalidate_cache(clean_vid)
                continue
            handler.send_error(http_err.code, "Upstream media error")
            return
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            if attempt == 0:
                invalidate_cache(clean_vid)
                continue
            handler.send_error(502, f"Proxy stream error: {exc}")
            return


def get_download_job(video_id: str) -> dict[str, Any] | None:
    vid = parse_youtube_id(video_id)
    with _DL_LOCK:
        job = _DL_JOBS.get(vid)
        return dict(job) if job else None


def download_youtube_to_fondos(
    raw_or_id: str,
    fondos_dir: str,
    title_hint: str = "",
) -> dict[str, Any]:
    """Descarga el video de YouTube en MP4 H.264+AAC (<=1080p) dentro de fondos/YouTube/."""
    vid = parse_youtube_id(raw_or_id)
    if not vid:
        raise ValueError("URL o ID de YouTube no válido")

    yt_dir = os.path.join(fondos_dir, "YouTube")
    os.makedirs(yt_dir, exist_ok=True)

    # Verificar si ya existe descargado para ese ID
    for existing in os.listdir(yt_dir):
        if f"[{vid}]" in existing and existing.lower().endswith(".mp4"):
            rel = f"YouTube/{existing}"
            return {
                "ok": True,
                "id": vid,
                "filename": existing,
                "folder": "YouTube",
                "local_url": "/fondos/" + urllib.parse.quote(rel),
                "already_exists": True,
            }

    safe_title = re.sub(r"[^\w\s\-]", "", title_hint or "").strip()
    safe_title = re.sub(r"\s+", "_", safe_title)[:48] or f"yt_{vid}"
    out_name = f"{safe_title}_[{vid}].mp4"
    out_path = os.path.join(yt_dir, out_name)

    with _DL_LOCK:
        _DL_JOBS[vid] = {"id": vid, "status": "downloading", "pct": 5, "error": "", "local_url": ""}

    cmd = _find_ytdlp_cmd() + [
        "--no-warnings",
        "--no-update",
        "--no-playlist",
        "-f",
        "bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
        "best[ext=mp4]/best",
        "--merge-output-format",
        "mp4",
        "-o",
        out_path,
    ]
    node_bin = _find_node_bin()
    if node_bin:
        cmd += ["--js-runtimes", f"node:{node_bin}"]
    cmd.append(f"https://www.youtube.com/watch?v={urllib.parse.quote(vid)}")

    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300, **platform_utils.popen_silent_kwargs())
    if proc.returncode != 0 or not os.path.isfile(out_path):
        err = (proc.stderr or "").strip() or "No se pudo descargar el video a MP4"
        with _DL_LOCK:
            _DL_JOBS[vid] = {"id": vid, "status": "error", "pct": 0, "error": err, "local_url": ""}
        raise RuntimeError(err)

    local_url = "/fondos/" + urllib.parse.quote(f"YouTube/{out_name}")
    with _DL_LOCK:
        _DL_JOBS[vid] = {"id": vid, "status": "done", "pct": 100, "error": "", "local_url": local_url}

    return {
        "ok": True,
        "id": vid,
        "filename": out_name,
        "folder": "YouTube",
        "local_url": local_url,
        "already_exists": False,
    }
