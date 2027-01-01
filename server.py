#!/usr/bin/env python3
"""Servidor unificado para ProyekMedIA (HTTP + Streaming Range 206 + SQLite3 APIs)."""
from __future__ import annotations

import argparse
import base64
from collections import deque
import ctypes
import datetime
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import app_config
import app_logger
import db_init
import feedback_manager
import media_manager
import outline_importer
import platform_utils
import pptx_renderer
import qr_svg
import song_spellchecker
import tts_engine
import youtube_engine

app_logger.safe_stdio()

SERVER_APP_VERSION = "1.0.4"
SERVER_BUILD_ID = "20261231-2000"
UPDATE_MANIFEST_URL = os.environ.get(
    "PROYEKMEDIA_UPDATE_URL",
    "https://github.com/jonncrack/ProyekMedIA/releases/latest/download/latest.json",
)

STAGE_COND = threading.Condition()
STAGE_STATE = {"_seq": 0}
_STAGE_DEFAULTS_SEEDED = False

SYNC_EVENT_LOG: deque[dict] = deque(maxlen=240)
LETRADOR_CLIENTS: dict[str, float] = {}
VISOR_FULLSCREEN_ACTIVE = False
VISOR_FULLSCREEN_TS = 0.0
HOST_AUDIO_STATE: dict = {
    "commandSeq": 0,
    "lastCommand": None,
    "yt": {"id": "", "title": "", "playing": False, "loop": True, "volume": 0.8, "currentTime": 0, "updatedAt": 0.0},
    "tts": {"speaking": False, "verse": 0, "label": "", "updatedAt": 0.0},
}


def _log_sync_event(kind: str, detail: str, extra: dict | None = None) -> None:
    entry = {
        "ts": datetime.datetime.now().strftime("%H:%M:%S"),
        "kind": str(kind or "INFO"),
        "detail": str(detail or ""),
    }
    if isinstance(extra, dict) and extra:
        entry.update(extra)
    SYNC_EVENT_LOG.append(entry)


def _is_letrador_online(ttl_sec: float = 6.5) -> bool:
    now = time.time()
    stale = [k for k, ts in list(LETRADOR_CLIENTS.items()) if now - ts > ttl_sec]
    for k in stale:
        LETRADOR_CLIENTS.pop(k, None)
    return bool(LETRADOR_CLIENTS)


def _ensure_stage_defaults_unlocked(conn: sqlite3.Connection | None = None) -> None:
    """Sembrado perezoso de estilo por defecto si /mando actúa antes que /."""
    global _STAGE_DEFAULTS_SEEDED
    if _STAGE_DEFAULTS_SEEDED and STAGE_STATE.get("fuente"):
        return
    defaults = {
        "text": "",
        "ref": "",
        "stageKind": "",
        "stageTitle": "",
        "nextText": "",
        "nextRef": "",
        "nextSlideUrl": "",
        "bgUrl": "",
        "bgType": "v",
        "ytId": "",
        "presType": "",
        "presUrl": "",
        "presTitle": "",
        "presZoomScale": 1,
        "presZoomX": 50,
        "presZoomY": 50,
        "ajuste": "fill",
        "iluminacion": "51",
        "tamano": "20",
        "maxtam": "1",
        "fuente": "Inter",
        "anim": "crossfade",
        "animSpeed": "smooth",
        "negrilla": "1",
        "mostrarver": "1",
        "mayus": "0",
        "borrartexto": "0",
        "colorlet": "#FFFFFF",
        "colorsom": "rgba(0,0,0,1)",
        "marg_arr": "1.5",
        "marg_aba": "1.5",
        "marg_izq": "2.5",
        "marg_der": "2.5",
        "anuncio": "",
        "anuncioSpeed": "30",
        "timerMode": "off",
        "timerLabel": "",
        "timerPlacement": "corner",
        "timerCorner": "top-right",
        "timerTarget": "visor",
        "timerClock24h": "0",
        "timerRunning": False,
        "timerTargetTs": 0,
        "timerStartTs": 0,
        "timerPausedMs": 0,
        "timerSizePct": "100",
        "refSizePct": "100",
        "textScalePct": "100",
        "videoMuted": True,
        "appMuted": False,
        "videoCommand": "",
        "blackout": False,
        "savedBgIluminacion": "51",
        "obsConfig": {},
        "hostAudio": dict(HOST_AUDIO_STATE),
        "_focusSeq": 0,
        "_focusMessage": "",
    }
    own_conn = False
    c = conn
    if c is None:
        try:
            c = get_conn()
            own_conn = True
        except Exception:
            c = None
    if c is not None:
        try:
            rows = c.execute("SELECT key, value FROM settings").fetchall()
            cfg = {r["key"]: r["value"] for r in rows}
            for k in (
                "ajuste", "iluminacion", "tamano", "maxtam", "fuente", "anim", "animSpeed",
                "negrilla", "mostrarver", "mayus", "borrartexto", "colorlet",
                "colorsom", "marg_arr", "marg_aba", "marg_izq", "marg_der",
                "refSizePct", "timerSizePct", "textScalePct",
            ):
                if k in cfg and cfg[k] != "":
                    defaults[k] = cfg[k]
            if cfg.get("obs_config"):
                try:
                    parsed_obs = json.loads(cfg["obs_config"])
                    if isinstance(parsed_obs, dict):
                        defaults["obsConfig"] = parsed_obs
                except Exception:
                    pass
            defaults["savedBgIluminacion"] = str(defaults["iluminacion"] or "51")
        except Exception:
            pass
        finally:
            if own_conn:
                c.close()
    for k, v in defaults.items():
        STAGE_STATE.setdefault(k, v)
    STAGE_STATE.setdefault("ctx", {})
    _STAGE_DEFAULTS_SEEDED = True


def _resolve_song_stanzas_and_tags(song_row) -> tuple[list[str], list[str]]:
    lyrics = (song_row["lyrics"] or "").strip()
    stanzas = [s.strip() for s in re.split(r"\n\s*\n", lyrics) if s.strip()]
    raw_meta = song_row["stanza_meta"] if "stanza_meta" in song_row.keys() else ""
    parsed_meta = []
    if raw_meta:
        try:
            tmp = json.loads(raw_meta)
            if isinstance(tmp, list):
                parsed_meta = tmp
        except Exception:
            parsed_meta = []
    tags = []
    for idx in range(len(stanzas)):
        tag = "verse"
        if idx < len(parsed_meta):
            item = parsed_meta[idx]
            if isinstance(item, dict):
                tag = str(item.get("tag") or "verse")
            elif isinstance(item, str) and item:
                tag = item
        tags.append(tag)
    return stanzas, tags


def _step_stage_context(conn: sqlite3.Connection, direction: int) -> tuple[bool, str]:
    """Avanza o retrocede un paso en Biblia, Canción, Diapositiva o Bosquejo."""
    with STAGE_COND:
        _ensure_stage_defaults_unlocked(conn)
        ctx = dict(STAGE_STATE.get("ctx") or {})
        kind = str(ctx.get("kind") or STAGE_STATE.get("stageKind") or "")
        next_patch: dict = {}

        if kind == "bible":
            bible_id = int(ctx.get("bibleId") or 0)
            book_id = int(ctx.get("bookId") or 0)
            chapter = int(ctx.get("chapter") or 0)
            v_idx = int(ctx.get("verseIdx") if ctx.get("verseIdx") is not None else -1)
            if not bible_id or not book_id or not chapter:
                return False, "No hay un capítulo bíblico activo"
            b_row = conn.execute("SELECT name, abbr FROM bibles WHERE id = ?", (bible_id,)).fetchone()
            rows = conn.execute(
                "SELECT book_name, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                (bible_id, book_id, chapter),
            ).fetchall()
            if not rows:
                return False, "Capítulo sin versículos"
            target_idx = v_idx + direction
            if target_idx < 0 and chapter > 1:
                prev_rows = conn.execute(
                    "SELECT book_name, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                    (bible_id, book_id, chapter - 1),
                ).fetchall()
                if prev_rows:
                    chapter -= 1
                    rows = prev_rows
                    target_idx = len(rows) - 1
            elif target_idx >= len(rows):
                next_rows = conn.execute(
                    "SELECT book_name, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                    (bible_id, book_id, chapter + 1),
                ).fetchall()
                if next_rows:
                    chapter += 1
                    rows = next_rows
                    target_idx = 0
            target_idx = max(0, min(len(rows) - 1, target_idx))
            cur = rows[target_idx]
            book_name = str(cur["book_name"] or ctx.get("bookName") or "Biblia")
            abbr = (b_row["abbr"] if b_row and b_row["abbr"] else "")
            ref_str = f"{book_name} {chapter}:{cur['verse']}" + (f" ({abbr})" if abbr else "")
            nxt = rows[target_idx + 1] if (target_idx + 1 < len(rows)) else None
            next_patch = {
                "text": cur["text"],
                "ref": ref_str,
                "stageKind": "bible",
                "stageTitle": f"{book_name} {chapter}",
                "nextText": nxt["text"] if nxt else "",
                "nextRef": f"{book_name} {chapter}:{nxt['verse']}" if nxt else "",
                "nextSlideUrl": "",
                "ytId": "",
                "presType": "",
                "presUrl": "",
                "presTitle": "",
                "ctx": {
                    **ctx,
                    "kind": "bible",
                    "bibleId": bible_id,
                    "bookId": book_id,
                    "bookName": book_name,
                    "chapter": chapter,
                    "verseIdx": target_idx,
                    "verse": cur["verse"],
                    "versesCount": len(rows),
                },
            }

        elif kind == "song":
            song_id = int(ctx.get("songId") or 0)
            s_idx = int(ctx.get("stanzaIdx") if ctx.get("stanzaIdx") is not None else -1)
            if not song_id:
                return False, "No hay una canción seleccionada"
            s_row = conn.execute("SELECT id, title, tone, lyrics, stanza_meta FROM songs WHERE id = ?", (song_id,)).fetchone()
            if not s_row:
                return False, "Canción no encontrada"
            stanzas, tags = _resolve_song_stanzas_and_tags(s_row)
            if not stanzas:
                return False, "Canción sin estrofas"
            cursor = s_idx if s_idx >= 0 else (-1 if direction > 0 else len(stanzas))
            target_idx = -1
            i = cursor + direction
            while 0 <= i < len(stanzas):
                if tags[i] != "hidden":
                    target_idx = i
                    break
                i += direction
            if target_idx < 0:
                if 0 <= s_idx < len(stanzas) and tags[s_idx] != "hidden":
                    target_idx = s_idx
                else:
                    vis = [idx for idx, t in enumerate(tags) if t != "hidden"]
                    target_idx = vis[0] if vis else max(0, min(len(stanzas) - 1, cursor))
            next_idx = -1
            for j in range(target_idx + 1, len(stanzas)):
                if tags[j] != "hidden":
                    next_idx = j
                    break
            tag_map = {"verse": "Estrofa", "chorus": "Coro", "prechorus": "Pre-Coro", "bridge": "Puente", "intro": "Intro", "outro": "Final"}
            tone_str = f" ({s_row['tone']})" if s_row["tone"] else ""
            next_patch = {
                "text": stanzas[target_idx],
                "ref": "",
                "stageKind": "song",
                "stageTitle": f"{s_row['title']}{tone_str}",
                "nextText": stanzas[next_idx] if next_idx >= 0 else "",
                "nextRef": f"{tag_map.get(tags[next_idx], 'Estrofa')} ({next_idx + 1}/{len(stanzas)})" if next_idx >= 0 else "",
                "nextSlideUrl": "",
                "ytId": "",
                "presType": "",
                "presUrl": "",
                "presTitle": "",
                "ctx": {
                    **ctx,
                    "kind": "song",
                    "songId": song_id,
                    "songTitle": s_row["title"],
                    "stanzaIdx": target_idx,
                    "stanzasCount": len(stanzas),
                },
            }

        elif kind == "slide":
            deck_id = str(ctx.get("deckId") or "")
            slide_idx = int(ctx.get("slideIdx") if ctx.get("slideIdx") is not None else -1)
            decks = list_presentations()
            deck = next((d for d in decks if str(d.get("id")) == deck_id), None)
            if not deck or not deck.get("slides"):
                return False, "No hay presentación activa"
            slides = deck["slides"]
            base = 0 if slide_idx < 0 else slide_idx + direction
            target_idx = max(0, min(len(slides) - 1, base))
            title = str(deck.get("title") or "Presentación")
            next_url = slides[target_idx + 1] if (target_idx + 1 < len(slides)) else ""
            if not (STAGE_STATE.get("ytId") or STAGE_STATE.get("presUrl")):
                STAGE_STATE["savedBgIluminacion"] = str(STAGE_STATE.get("iluminacion") or "51")
            next_patch = {
                "text": "",
                "ref": "",
                "ytId": "",
                "presType": "slide",
                "presUrl": slides[target_idx],
                "presTitle": f"{title} ({target_idx + 1}/{len(slides)})",
                "presZoomScale": 1,
                "presZoomX": 50,
                "presZoomY": 50,
                "stageKind": "slide",
                "stageTitle": f"{title} ({target_idx + 1}/{len(slides)})",
                "nextText": "",
                "nextRef": f"Diapositiva {target_idx + 2}/{len(slides)}" if next_url else "",
                "nextSlideUrl": next_url,
                "iluminacion": "100",
                "ctx": {
                    **ctx,
                    "kind": "slide",
                    "deckId": deck_id,
                    "deckTitle": title,
                    "slideIdx": target_idx,
                    "slidesCount": len(slides),
                },
            }

        elif kind == "outline":
            out_id = int(ctx.get("outlineId") or 0)
            p_idx = int(ctx.get("pointIdx") if ctx.get("pointIdx") is not None else -1)
            if not out_id:
                return False, "No hay bosquejo seleccionado"
            o_row = conn.execute("SELECT id, title, content FROM outlines WHERE id = ?", (out_id,)).fetchone()
            if not o_row:
                return False, "Bosquejo no encontrado"
            points = [p.strip() for p in re.split(r"\n\s*\n", (o_row["content"] or "").strip()) if p.strip()]
            if not points:
                return False, "Bosquejo sin puntos"
            target_idx = 0 if p_idx < 0 else max(0, min(len(points) - 1, p_idx + direction))
            nxt_p = points[target_idx + 1] if (target_idx + 1 < len(points)) else ""
            next_patch = {
                "text": points[target_idx],
                "ref": f"{o_row['title']} ({target_idx + 1}/{len(points)})",
                "stageKind": "outline",
                "stageTitle": o_row["title"],
                "nextText": nxt_p,
                "nextRef": f"Punto {target_idx + 2}/{len(points)}" if nxt_p else "",
                "nextSlideUrl": "",
                "ytId": "",
                "presType": "",
                "presUrl": "",
                "presTitle": "",
                "ctx": {
                    **ctx,
                    "kind": "outline",
                    "outlineId": out_id,
                    "outlineTitle": o_row["title"],
                    "pointIdx": target_idx,
                    "pointsCount": len(points),
                },
            }
        else:
            return False, "Selecciona primero un versículo, canto, diapositiva o bosquejo"

        STAGE_STATE.update(next_patch)
        STAGE_STATE["_lastActor"] = "remote"
        STAGE_STATE["_bootId"] = "remote-step"
        STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
        STAGE_COND.notify_all()
        return True, ""
TTS_PREP_MANAGER = tts_engine.ChapterPrepareManager()
MEDIA_CONVERT_MANAGER = media_manager.MediaConvertManager()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
if os.environ.get("PROYEKMEDIA_DB") and not os.environ.get("PROYEKMEDIA_DB_PATH"):
    os.environ["PROYEKMEDIA_DB_PATH"] = os.environ["PROYEKMEDIA_DB"]
_APP_CFG = app_config.load_config()
DB_PATH = app_config.resolve_configured_path("PROYEKMEDIA_DB_PATH", "db_path", "./proyekmedia.db", cfg=_APP_CFG)
MEDIOS_DIR = app_config.resolve_configured_path("PROYEKMEDIA_MEDIOS_DIR", "medios_dir", "./medios_locales", cfg=_APP_CFG)
AUDIO_LOCAL_DIR = app_config.resolve_configured_path("PROYEKMEDIA_AUDIO_LOCAL_DIR", "audio_local_dir", "./audio_local", cfg=_APP_CFG)

for _ext_m, _mime_m in (
    (".mp3", "audio/mpeg"),
    (".wav", "audio/wav"),
    (".m4a", "audio/mp4"),
    (".m4b", "audio/mp4"),
    (".aac", "audio/aac"),
    (".ogg", "audio/ogg"),
    (".oga", "audio/ogg"),
    (".opus", "audio/ogg"),
    (".flac", "audio/flac"),
    (".weba", "audio/webm"),
    (".webmanifest", "application/manifest+json"),
):
    mimetypes.add_type(_mime_m, _ext_m)


def _resolve_library_file(kind: str, fname: str) -> str:
    base = os.path.abspath(db_init.BIBLIAS_LIB_DIR if kind == "bibles" else db_init.CANCIONEROS_LIB_DIR)
    safe = os.path.basename((fname or "").strip())
    if not safe:
        raise ValueError("Nombre de archivo inválido")
    target = os.path.abspath(os.path.join(base, safe))
    if not platform_utils.safe_is_subpath(base, target) or not os.path.isfile(target):
        sub = "biblias" if kind == "bibles" else "cancioneros"
        raise ValueError(f"Archivo no encontrado en biblioteca/{sub}: {safe}")
    return target
FONDOS_DIR = app_config.resolve_configured_path("PROYEKMEDIA_FONDOS_DIR", "fondos_dir", "./fondos", cfg=_APP_CFG)
PRES_DIR = os.path.join(BASE_DIR, "presentaciones")
DEFAULT_PORT = int(_APP_CFG.get("port") or 8888)

os.makedirs(PRES_DIR, exist_ok=True)

VIDEO_EXTS = media_manager.VIDEO_EXTS
IMAGE_EXTS = media_manager.IMAGE_EXTS
PDF_EXTS = {".pdf"}

for _ext, _mime in media_manager.MEDIA_MIME_OVERRIDES.items():
    mimetypes.add_type(_mime, _ext)
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def strip_accents(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", text.lower())
        if unicodedata.category(c) != "Mn"
    )


_CG_LIB = None


class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class _CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class _CGRect(ctypes.Structure):
    _fields_ = [("origin", _CGPoint), ("size", _CGSize)]


def detect_displays():
    """Detecta pantallas activas en macOS, Windows y Linux numeradas (Pantalla 1, 2, 3...)."""
    return platform_utils.detect_displays()


def _load_display_prefs(conn: sqlite3.Connection) -> tuple[str, str]:
    rows = conn.execute(
        "SELECT key, value FROM settings WHERE key IN ('display_console_pref', 'display_visor_pref')"
    ).fetchall()
    mp = {str(r[0]): str(r[1] or "auto").strip().lower() for r in rows}
    return mp.get("display_console_pref", "auto") or "auto", mp.get("display_visor_pref", "auto") or "auto"


def pick_secondary_display(displays, console_x=None, console_y=None, console_pref="auto", visor_pref="auto"):
    """Elige la pantalla destino para el Visor según preferencias o pantalla siguiente/contraria."""
    routing = platform_utils.resolve_display_routing(
        displays,
        console_pref=console_pref,
        visor_pref=visor_pref,
        console_x=console_x,
        console_y=console_y,
    )
    return routing.get("visorDisplay")


def place_chrome_visor_on_display(port: int, target: dict, force_place: bool = False, role: str = "visor") -> bool:
    """Mueve la ventana del Visor o Consola al monitor destino en macOS, Windows o Linux."""
    return platform_utils.place_browser_window_on_display(
        port,
        target,
        role=role,
        force_place=force_place,
        visor_fullscreen_active=VISOR_FULLSCREEN_ACTIVE,
        visor_fullscreen_ts=VISOR_FULLSCREEN_TS,
    )


# Tabla normalizada para búsqueda de citas bíblicas (ej: "jn 3:16", "1co 13:4", "sal 23")
BOOK_ALIASES: list[tuple[str, int]] = []
for bid, bname, _ in db_init.BOOKS:
    norm = strip_accents(bname)
    BOOK_ALIASES.append((norm, bid))
    compact = norm.replace(" ", "")
    if compact != norm:
        BOOK_ALIASES.append((compact, bid))

EXTRA_ALIASES = {
    "gn": 1, "gen": 1, "ex": 2, "lv": 3, "lev": 3, "nm": 4, "num": 4, "dt": 5, "deut": 5,
    "jos": 6, "jue": 7, "rt": 8, "1s": 9, "1sam": 9, "2s": 10, "2sam": 10, "1r": 11, "2r": 12,
    "1cr": 13, "2cr": 14, "esd": 15, "neh": 16, "est": 17, "sal": 19, "sl": 19, "pr": 20, "prov": 20,
    "ec": 21, "ecl": 21, "cnt": 22, "is": 23, "isa": 23, "jr": 24, "jer": 24, "lm": 25, "lam": 25,
    "ez": 26, "dn": 27, "dan": 27, "os": 28, "jl": 29, "am": 30, "abd": 31, "jon": 32, "miq": 33,
    "nah": 34, "hab": 35, "sof": 36, "hag": 37, "zac": 38, "mal": 39,
    "mt": 40, "mat": 40, "mr": 41, "mc": 41, "mar": 41, "lc": 42, "luc": 42, "jn": 43, "jua": 43,
    "hch": 44, "hec": 44, "rm": 45, "ro": 45, "rom": 45, "1co": 46, "1cor": 46, "2co": 47, "2cor": 47,
    "ga": 48, "gal": 48, "ef": 49, "flp": 50, "fil": 50, "col": 51, "1ts": 52, "2ts": 53,
    "1ti": 54, "1tim": 54, "2ti": 55, "2tim": 55, "tit": 56, "flm": 57, "heb": 58, "stg": 59,
    "sant": 59, "1p": 60, "1pe": 60, "2p": 61, "2pe": 61, "1jn": 62, "2jn": 63, "3jn": 64,
    "jud": 65, "ap": 66, "apoc": 66,
}
for alias, bid in EXTRA_ALIASES.items():
    BOOK_ALIASES.append((alias, bid))
BOOK_ALIASES.sort(key=lambda x: len(x[0]), reverse=True)


def parse_bible_citation(query: str):
    q = strip_accents(query).strip()
    m = re.match(r"^([1-3]?\s*[a-z]+)\s+(\d+)(?:[:.,\s]+(\d+)(?:\s*-\s*(\d+))?)?$", q)
    if not m:
        return None
    raw_book = re.sub(r"\s+", " ", m.group(1)).strip()
    compact_book = raw_book.replace(" ", "")
    book_id = None
    for alias, bid in BOOK_ALIASES:
        if alias == raw_book or alias == compact_book:
            book_id = bid
            break
    if not book_id:
        for alias, bid in BOOK_ALIASES:
            if len(raw_book) >= 3 and alias.startswith(raw_book):
                book_id = bid
                break
    if not book_id:
        return None
    chap = int(m.group(2))
    v_start = int(m.group(3)) if m.group(3) else None
    v_end = int(m.group(4)) if m.group(4) else v_start
    return book_id, chap, v_start, v_end


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=20.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=15000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA cache_size=-16000")
    return conn


def ensure_lan_token(cfg: dict | None = None) -> str:
    env_tok = (os.environ.get("PROYEKMEDIA_LAN_TOKEN") or "").strip()
    if env_tok:
        return env_tok
    loaded = cfg if cfg is not None else app_config.load_config()
    tok = str(loaded.get("lan_token") or "").strip()
    if not tok:
        tok = secrets.token_hex(16)
        app_config.save_config({"lan_token": tok})
    return tok


def ensure_letrador_token(cfg: dict | None = None) -> str:
    env_tok = (os.environ.get("PROYEKMEDIA_LETRADOR_TOKEN") or "").strip()
    if env_tok:
        return env_tok
    loaded = cfg if cfg is not None else app_config.load_config()
    tok = str(loaded.get("letrador_token") or "").strip()
    if not tok:
        tok = secrets.token_hex(16)
        app_config.save_config({"letrador_token": tok})
    return tok


class PinPairingManager:
    """Emparejamiento temporal estilo Apple TV con PIN de 4 dígitos para /letrador en LAN."""

    TTL_SEC = 90
    MAX_ATTEMPTS = 5

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._requests: dict[str, dict] = {}

    def _purge_unlocked(self, now: float | None = None) -> None:
        t = now if now is not None else time.time()
        expired = [pid for pid, item in self._requests.items() if item["expires_at"] <= t or item["status"] != "pending"]
        for pid in expired:
            if self._requests[pid]["expires_at"] <= t or (t - self._requests[pid].get("closed_at", t)) > 15:
                del self._requests[pid]

    @staticmethod
    def _device_label(ua: str) -> str:
        low = (ua or "").lower()
        if "ipad" in low:
            return "iPad (Safari)" if "safari" in low else "iPad"
        if "iphone" in low:
            return "iPhone"
        if "android" in low:
            return "Tablet / Android"
        if "macintosh" in low or "mac os" in low:
            return "Mac"
        if "windows" in low:
            return "Windows"
        return "Dispositivo en red"

    def create_request(self, client_ip: str, user_agent: str) -> dict:
        now = time.time()
        with self._lock:
            self._purge_unlocked(now)
            # Reemplaza solicitudes pendientes previas de la misma IP
            for pid in list(self._requests.keys()):
                if self._requests[pid]["client_ip"] == client_ip and self._requests[pid]["status"] == "pending":
                    del self._requests[pid]
            if len(self._requests) >= 12:
                oldest = min(self._requests.items(), key=lambda kv: kv[1]["created_at"])[0]
                del self._requests[oldest]
            pair_id = secrets.token_hex(8)
            pin = f"{secrets.randbelow(10000):04d}"
            self._requests[pair_id] = {
                "pair_id": pair_id,
                "pin": pin,
                "client_ip": client_ip,
                "device_label": self._device_label(user_agent),
                "created_at": now,
                "expires_at": now + self.TTL_SEC,
                "attempts": 0,
                "status": "pending",
            }
            return {"pair_id": pair_id, "expires_in": self.TTL_SEC}

    def list_pending(self) -> list[dict]:
        now = time.time()
        with self._lock:
            self._purge_unlocked(now)
            out = []
            for item in self._requests.values():
                if item["status"] == "pending" and item["expires_at"] > now:
                    out.append({
                        "pair_id": item["pair_id"],
                        "pin": item["pin"],
                        "client_ip": item["client_ip"],
                        "device_label": item["device_label"],
                        "remaining_sec": max(1, int(item["expires_at"] - now)),
                    })
            out.sort(key=lambda x: x["remaining_sec"], reverse=True)
            return out

    def reject(self, pair_id: str) -> bool:
        now = time.time()
        with self._lock:
            item = self._requests.get(pair_id)
            if not item:
                return False
            item["status"] = "rejected"
            item["closed_at"] = now
            return True

    def verify(self, pair_id: str, pin_input: str, client_ip: str) -> tuple[bool, str, int]:
        now = time.time()
        clean_pin = re.sub(r"\D+", "", str(pin_input or ""))
        with self._lock:
            self._purge_unlocked(now)
            item = self._requests.get(pair_id)
            if not item or item["expires_at"] <= now:
                return False, "El código expiró. Solicita uno nuevo.", 410
            if item["status"] == "rejected":
                return False, "Conexión rechazada desde la Computadora Principal.", 403
            if item["status"] != "pending":
                return False, "Solicitud ya procesada.", 400
            if item["client_ip"] != client_ip:
                return False, "La IP del dispositivo no coincide con la solicitud.", 403
            if len(clean_pin) != 4:
                return False, "Ingresa los 4 dígitos del código.", 400
            item["attempts"] += 1
            if hmac.compare_digest(clean_pin, item["pin"]):
                del self._requests[pair_id]
                return True, "ok", 200
            if item["attempts"] >= self.MAX_ATTEMPTS:
                del self._requests[pair_id]
                return False, "Demasiados intentos incorrectos. Solicita un código nuevo.", 429
            rem = self.MAX_ATTEMPTS - item["attempts"]
            return False, f"Código incorrecto (quedan {rem} intentos).", 401


PAIR_MANAGER = PinPairingManager()


def _ip_priority(ip: str) -> tuple[int, str]:
    """Prioriza redes WiFi/Ethernet locales (192.168.*, 10.*) sobre tethering iPhone USB (172.20.10.*)."""
    if ip.startswith("192.168."):
        return (0, ip)
    if ip.startswith("10."):
        return (1, ip)
    if ip.startswith("172.20.10."):
        return (4, ip)
    parts = ip.split(".")
    if len(parts) == 4 and parts[0] == "172" and parts[1].isdigit() and 16 <= int(parts[1]) <= 31:
        return (2, ip)
    return (3, ip)


def _is_valid_lan_ip(ip: str) -> bool:
    if not ip or ip.startswith("127.") or ip.startswith("169.254.") or ip == "0.0.0.0":
        return False
    return bool(re.match(r"^\d{1,3}(?:\.\d{1,3}){3}$", ip))


def get_lan_ips() -> list[str]:
    ips: list[str] = []

    def add_ip(candidate: str) -> None:
        c = (candidate or "").strip()
        if _is_valid_lan_ip(c) and c not in ips:
            ips.append(c)

    # 1) Leer todas las interfaces activas (detecta WiFi/LAN real incluso sin salida a Internet y sin caché previa)
    try:
        if sys.platform == "win32":
            out = subprocess.check_output(
                ["ipconfig"],
                text=True,
                errors="ignore",
                timeout=2,
                **platform_utils.popen_silent_kwargs(),
            )
            for m in re.findall(r"(?:IPv4[^:]*|Direcci[oó]n IPv4[^:]*):\s*(\d+\.\d+\.\d+\.\d+)", out):
                add_ip(m)
        else:
            out = subprocess.check_output(["ifconfig"], text=True, errors="ignore", timeout=2)
            for m in re.findall(r"\binet\s+(\d+\.\d+\.\d+\.\d+)\b", out):
                add_ip(m)
    except Exception:
        pass

    # 2) Respaldo multiplataforma SOLO si ipconfig/ifconfig no devolvió IPs (evita bloqueo mDNS .local de 30s en macOS)
    if not ips:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                add_ip(info[4][0])
        except Exception:
            pass
    if not ips:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.5)
            try:
                s.connect(("8.8.8.8", 80))
                add_ip(s.getsockname()[0])
            finally:
                s.close()
        except Exception:
            pass

    ips.sort(key=_ip_priority)
    return ips


class PayloadTooLargeError(ValueError):
    pass


_MEDIOS_CACHE_LOCK = threading.Lock()
_MEDIOS_CACHE_VAL: tuple[float, dict[str, int], tuple[str, str, str]] = (0.0, {"medios": 0, "videos": 0, "images": 0, "yt_links": 0}, ("", "", ""))


def _cached_media_stats(conn: sqlite3.Connection | None = None, ttl_sec: float = 15.0) -> dict[str, int]:
    """Cuenta real de videos/imágenes en el catálogo unificado (incluye fondos y carpetas vinculadas)."""
    global _MEDIOS_CACHE_VAL
    cache_key = (DB_PATH, MEDIOS_DIR, FONDOS_DIR)
    now = time.monotonic()
    with _MEDIOS_CACHE_LOCK:
        ts, stats, key = _MEDIOS_CACHE_VAL
        if key == cache_key and (now - ts) < ttl_sec:
            return dict(stats)
    vids = 0
    imgs = 0
    total = 0
    yt_links = 0
    own_conn = None
    try:
        db_conn = conn
        if db_conn is None:
            own_conn = get_conn()
            db_conn = own_conn
        cat = media_manager.scan_unified_catalog(
            db_conn,
            DB_PATH,
            MEDIOS_DIR,
            FONDOS_DIR,
            trigger_bg_probe=False,
        )
        items = cat.get("items", []) if isinstance(cat, dict) else []
        total = len(items)
        for it in items:
            kind = str(it.get("kind") or it.get("type") or "").lower()
            if kind.startswith("v"):
                vids += 1
            elif kind.startswith("i"):
                imgs += 1
        try:
            yt_row = db_conn.execute("SELECT COUNT(*) FROM yt_bg_links").fetchone()
            yt_links = int(yt_row[0] or 0) if yt_row else 0
        except Exception:
            yt_links = 0
    except Exception:
        total = len(scan_medios_payload()["items"])
        vids = total
    finally:
        if own_conn is not None:
            try:
                own_conn.close()
            except Exception:
                pass
    fresh = {"medios": total, "videos": vids, "images": imgs, "yt_links": yt_links}
    with _MEDIOS_CACHE_LOCK:
        _MEDIOS_CACHE_VAL = (time.monotonic(), dict(fresh), cache_key)
    return fresh


def _cached_medios_count(ttl_sec: float = 15.0) -> int:
    return int(_cached_media_stats(None, ttl_sec=ttl_sec)["medios"])


def scan_medios_payload() -> dict:
    if not os.path.exists(MEDIOS_DIR):
        return {"source": MEDIOS_DIR, "categories": [], "items": []}
    items = []
    categories = set()
    for root, dirs, files in os.walk(MEDIOS_DIR, followlinks=True):
        dirs.sort()
        files.sort()
        rel_dir = os.path.relpath(root, MEDIOS_DIR)
        category = "General" if rel_dir == "." else rel_dir.replace(os.sep, " / ")
        for fname in files:
            if fname.startswith("."):
                continue
            ext = os.path.splitext(fname)[1].lower()
            if ext in VIDEO_EXTS:
                mtype = "video"
            elif ext in IMAGE_EXTS:
                mtype = "img"
            elif ext in PDF_EXTS:
                mtype = "pdf"
            else:
                continue
            rel_path = os.path.relpath(os.path.join(root, fname), MEDIOS_DIR)
            url = "/medios_locales/" + urllib.parse.quote(rel_path.replace(os.sep, "/"))
            categories.add(category)
            items.append({
                "name": fname,
                "category": category,
                "type": mtype,
                "url": url,
            })
    return {"source": MEDIOS_DIR, "categories": sorted(categories), "items": items}


def scan_fondos_dirs() -> list[dict]:
    if not os.path.exists(FONDOS_DIR):
        return []
    result = []
    for name in sorted(os.listdir(FONDOS_DIR)):
        full = os.path.join(FONDOS_DIR, name)
        if os.path.isdir(full) and not name.startswith("."):
            count = sum(1 for f in os.listdir(full) if not f.startswith(".") and os.path.splitext(f)[1].lower() in IMAGE_EXTS | VIDEO_EXTS)
            result.append({"name": name, "count": count})
    return result


def scan_fondos_files(folder: str) -> list[dict]:
    safe_folder = os.path.basename(folder)
    target = os.path.join(FONDOS_DIR, safe_folder)
    if not os.path.isdir(target):
        return []
    items = []
    for fname in sorted(os.listdir(target)):
        if fname.startswith("."):
            continue
        ext = os.path.splitext(fname)[1].lower()
        if ext in IMAGE_EXTS:
            mtype = "img"
        elif ext in VIDEO_EXTS:
            mtype = "video"
        else:
            continue
        url = "/fondos/" + urllib.parse.quote(f"{safe_folder}/{fname}")
        items.append({"name": fname, "type": mtype, "url": url})
    return items


def search_youtube(query: str, limit: int = 16) -> list[dict]:
    """Busca videos en YouTube sin requerir API Key parseando ytInitialData."""
    q = urllib.parse.quote(query.strip())
    req = urllib.request.Request(
        f"https://www.youtube.com/results?search_query={q}",
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept-Language": "es-ES,es;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        html = resp.read().decode("utf-8", errors="ignore")
    marker = "var ytInitialData = "
    idx = html.find(marker)
    if idx == -1:
        marker = 'window["ytInitialData"] = '
        idx = html.find(marker)
    if idx == -1:
        return []
    brace_pos = html.find("{", idx + len(marker))
    if brace_pos == -1:
        return []
    data, _ = json.JSONDecoder().raw_decode(html, brace_pos)
    sections = (
        data.get("contents", {})
        .get("twoColumnSearchResultsRenderer", {})
        .get("primaryContents", {})
        .get("sectionListRenderer", {})
        .get("contents", [])
    )
    videos = []
    for sec in sections:
        for it in sec.get("itemSectionRenderer", {}).get("contents", []):
            vr = it.get("videoRenderer")
            if not vr or not vr.get("videoId"):
                continue
            vid = vr["videoId"]
            title = "".join(r.get("text", "") for r in vr.get("title", {}).get("runs", [])).strip()
            channel = "".join(r.get("text", "") for r in vr.get("ownerText", {}).get("runs", [])).strip()
            duration = vr.get("lengthText", {}).get("simpleText", "").strip()
            videos.append({
                "id": vid,
                "title": title or vid,
                "channel": channel,
                "duration": duration,
                "thumb": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                "url": f"https://www.youtube.com/watch?v={vid}",
            })
            if len(videos) >= limit:
                return videos
    return videos


def _render_pdf_slides(pdf_path: str, deck_dir: str, deck_id: str) -> list[str]:
    """Renderiza todas las páginas de un PDF local en imágenes PNG HD 16:9."""
    import fitz

    slides = []
    doc = fitz.open(pdf_path)
    try:
        for i, page in enumerate(doc, start=1):
            w = max(1.0, float(page.rect.width))
            scale = min(2.4, max(1.25, 1600.0 / w))
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            fname = f"slide_{i:03d}.png"
            pix.save(os.path.join(deck_dir, fname))
            slides.append(f"/presentaciones/{urllib.parse.quote(deck_id)}/{fname}")
    finally:
        doc.close()
    return slides


def _render_pptx_fallback(pptx_path: str, deck_dir: str, deck_id: str) -> list[str]:
    """Respaldo offline con python-pptx + Pillow si LibreOffice/PowerPoint no exportaron PDF."""
    import io
    from PIL import Image, ImageDraw, ImageFont
    from pptx import Presentation

    prs = Presentation(pptx_path)
    w_px, h_px = 1600, 900
    font_paths = [
        os.path.join(STATIC_DIR, "fonts", "inter-700.woff2"),
        "/System/Library/Fonts/Helvetica.ttc",
    ]
    title_font = body_font = ImageFont.load_default()
    for fp in font_paths:
        if fp.endswith(".ttc") and os.path.exists(fp):
            title_font = ImageFont.truetype(fp, 54)
            body_font = ImageFont.truetype(fp, 34)
            break

    slides = []
    for idx, slide in enumerate(prs.slides, start=1):
        canvas = Image.new("RGB", (w_px, h_px), (15, 23, 42))
        draw = ImageDraw.Draw(canvas)
        for shape in slide.shapes:
            if shape.shape_type == 13 and hasattr(shape, "image"):
                try:
                    img = Image.open(io.BytesIO(shape.image.blob)).convert("RGB")
                    img.thumbnail((w_px - 160, h_px - 160))
                    canvas.paste(img, ((w_px - img.width) // 2, (h_px - img.height) // 2))
                except Exception:
                    pass
        y = 90
        first_block = True
        for shape in slide.shapes:
            if not getattr(shape, "has_text_frame", False):
                continue
            txt = "\n".join(p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip())
            if not txt:
                continue
            fnt = title_font if first_block else body_font
            col = (248, 250, 252) if first_block else (203, 213, 225)
            draw.multiline_text((96, y), txt[:700], fill=col, font=fnt, spacing=10)
            y += 120 + txt.count("\n") * 44
            first_block = False
            if y > h_px - 100:
                break
        fname = f"slide_{idx:03d}.png"
        canvas.save(os.path.join(deck_dir, fname), "PNG")
        slides.append(f"/presentaciones/{urllib.parse.quote(deck_id)}/{fname}")
    return slides


def _convert_pptx_to_pdf(pptx_path: str, pdf_path: str) -> str:
    """Convierte .ppt legacy a PDF gratis únicamente si LibreOffice headless está instalado."""
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if soffice:
        out_dir = os.path.dirname(pdf_path)
        res = subprocess.run(
            [soffice, "--headless", "--convert-to", "pdf", "--outdir", out_dir, pptx_path],
            capture_output=True,
            text=True,
            timeout=60,
        )
        produced = os.path.join(out_dir, os.path.splitext(os.path.basename(pptx_path))[0] + ".pdf")
        if res.returncode == 0 and os.path.exists(produced):
            if produced != pdf_path:
                os.replace(produced, pdf_path)
            return "libreoffice"

    return ""


def process_presentation_upload(filename: str, raw_bytes: bytes) -> dict:
    """Guarda un PDF o PowerPoint subido y genera sus diapositivas HD listas para proyectar."""
    clean_name = os.path.basename(filename or "presentacion.pdf")
    ext = os.path.splitext(clean_name)[1].lower()
    if ext not in {".pdf", ".pptx", ".ppt"}:
        raise ValueError("Solo se admiten archivos .pdf, .pptx o .ppt")

    slug = re.sub(r"[^a-zA-Z0-9_\-]", "_", os.path.splitext(clean_name)[0]).strip("_")[:48] or "deck"
    deck_id = f"{int(time.time() * 1000)}_{slug}"
    deck_dir = os.path.join(PRES_DIR, deck_id)
    os.makedirs(deck_dir, exist_ok=True)

    src_path = os.path.join(deck_dir, f"source{ext}")
    with open(src_path, "wb") as f:
        f.write(raw_bytes)

    renderer = "pymupdf"
    if ext == ".pdf":
        slides = _render_pdf_slides(src_path, deck_dir, deck_id)
    elif ext == ".pptx":
        soffice = shutil.which("soffice") or shutil.which("libreoffice")
        if soffice:
            pdf_path = os.path.join(deck_dir, "deck.pdf")
            res = subprocess.run(
                [soffice, "--headless", "--convert-to", "pdf", "--outdir", deck_dir, src_path],
                capture_output=True,
                text=True,
                timeout=90,
            )
            produced = os.path.join(deck_dir, "source.pdf")
            if res.returncode == 0 and os.path.exists(produced):
                os.replace(produced, pdf_path)
                renderer = "libreoffice-free"
                slides = _render_pdf_slides(pdf_path, deck_dir, deck_id)
            else:
                slides, renderer = pptx_renderer.render_pptx_free(
                    src_path, deck_dir, deck_id, _render_pdf_slides, _render_pptx_fallback
                )
        else:
            slides, renderer = pptx_renderer.render_pptx_free(
                src_path, deck_dir, deck_id, _render_pdf_slides, _render_pptx_fallback
            )
    else:
        pdf_path = os.path.join(deck_dir, "deck.pdf")
        used = _convert_pptx_to_pdf(src_path, pdf_path)
        if used and os.path.exists(pdf_path):
            renderer = used
            slides = _render_pdf_slides(pdf_path, deck_dir, deck_id)
        else:
            raise RuntimeError("El formato .ppt antiguo requiere Office/LibreOffice; guárdalo gratis como .pptx o .pdf desde Google Slides, Canva o LibreOffice")

    if not slides:
        raise RuntimeError("El archivo no contiene diapositivas ni páginas renderizables")

    meta = {
        "id": deck_id,
        "title": os.path.splitext(clean_name)[0],
        "filename": clean_name,
        "ext": ext.lstrip("."),
        "renderer": renderer,
        "slide_count": len(slides),
        "slides": slides,
        "created_at": int(time.time()),
    }
    with open(os.path.join(deck_dir, "meta.json"), "w", encoding="utf-8") as mf:
        json.dump(meta, mf, ensure_ascii=False, indent=2)
    return meta


def list_presentations() -> list[dict]:
    if not os.path.exists(PRES_DIR):
        return []
    decks = []
    for entry in os.listdir(PRES_DIR):
        meta_path = os.path.join(PRES_DIR, entry, "meta.json")
        if os.path.isfile(meta_path):
            try:
                decks.append(json.loads(open(meta_path, encoding="utf-8").read()))
            except Exception:
                pass
    decks.sort(key=lambda d: d.get("created_at", 0), reverse=True)
    return decks


class ProyekMediaHandler(SimpleHTTPRequestHandler):
    server_port = DEFAULT_PORT
    lan_mode = False
    lan_token = ""
    letrador_token = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def _is_loopback_client(self) -> bool:
        addr = (self.client_address[0] if self.client_address else "") or ""
        return addr in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def _extract_token(self) -> str:
        tok = (self.headers.get("X-ProyekMedia-Token") or "").strip()
        if tok:
            return tok
        auth = (self.headers.get("Authorization") or "").strip()
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        return (qs.get("token", [""])[0] or "").strip()

    def _require_lan_auth(self) -> bool:
        is_lan_sock = bool(getattr(self.server, "is_lan_listener", False))
        if not (self.lan_mode or is_lan_sock or not self._is_loopback_client()):
            return True
        provided = self._extract_token()
        if provided and self.lan_token and hmac.compare_digest(provided, self.lan_token):
            return True
        client_ip = (self.client_address[0] if self.client_address else "") or "unknown"
        _log_sync_event(
            "AUTH_401",
            f"Rechazado {self.command} {self.path.split('?', 1)[0]} desde {client_ip}",
            {"lan_mode": bool(self.lan_mode), "is_lan_sock": is_lan_sock, "has_token": bool(provided)},
        )
        self._send_json(
            {"error": "Token LAN requerido o inválido", "auth_required": True},
            status=401,
        )
        return False

    def _enrich_lan_status(self, st: dict, can_see_token: bool, selected_ip: str = "") -> dict:
        out = dict(st)
        tok = self.lan_token if (out.get("enabled") and can_see_token) else ""
        out["token"] = tok
        ips = list(out.get("ips") or [])
        chosen_ip = selected_ip if (selected_ip and selected_ip in ips) else (ips[0] if ips else "")
        out["selected_ip"] = chosen_ip
        if out.get("enabled") and can_see_token and chosen_ip:
            port = int(out.get("port") or 8888)
            mando_base = f"http://{chosen_ip}:{port}/mando"
            visor_base = f"http://{chosen_ip}:{port}/visor"
            letr_base = f"http://{chosen_ip}:{port}/letrador"
            mando_url = f"{mando_base}?token={urllib.parse.quote(tok)}" if tok else mando_base
            qrs = {}
            for key, u in (("mando", mando_url), ("visor", visor_base), ("letrador", letr_base)):
                if u:
                    try:
                        qrs[key] = qr_svg.make_qr_svg(u, box_px=172)
                    except Exception:
                        qrs[key] = ""
            out["qr_svgs"] = qrs
            out["mando_qr_url"] = mando_url
        else:
            out["qr_svgs"] = {}
            out["mando_qr_url"] = ""
        return out

    def _get_allowed_origin(self) -> str:
        host_hdr = (self.headers.get("Host") or f"127.0.0.1:{self.server_port}").strip()
        own_origin = f"http://{host_hdr}"
        req_origin = (self.headers.get("Origin") or "").strip()
        allowed = {
            f"http://localhost:{self.server_port}",
            f"http://127.0.0.1:{self.server_port}",
            own_origin,
        }
        if self.lan_mode and req_origin:
            parsed_o = urllib.parse.urlparse(req_origin)
            host_only = host_hdr.split(":", 1)[0]
            if parsed_o.scheme == "http" and parsed_o.hostname == host_only and (parsed_o.port or 80) == self.server_port:
                allowed.add(req_origin)
        return req_origin if req_origin in allowed else own_origin

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", self._get_allowed_origin())
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Range, X-ProyekMedia-Token, Authorization")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def _send_json(self, data, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self, max_bytes: int = 100 * 1024 * 1024) -> dict:
        raw_len = self.headers.get("Content-Length") or "0"
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Content-Length inválido") from exc
        if length < 0:
            raise ValueError("Content-Length inválido")
        if length > max_bytes:
            raise PayloadTooLargeError("La petición excede el límite máximo permitido (100 MB)")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("El cuerpo JSON debe ser un objeto")
        return data

    def _safe_read_json(self) -> dict | None:
        try:
            return self._read_json()
        except PayloadTooLargeError as exc:
            self._send_json({"error": str(exc)}, 413)
            return None
        except Exception:
            self._send_json({"error": "JSON inválido"}, 400)
            return None

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def translate_path(self, path):
        clean_path = urllib.parse.unquote(path.split("?", 1)[0])
        if clean_path in ("/", "/index.html"):
            return os.path.join(STATIC_DIR, "index.html")
        if clean_path in ("/visor", "/visor.html"):
            return os.path.join(STATIC_DIR, "visor.html")
        if clean_path in ("/letrador", "/letrador.html"):
            return os.path.join(STATIC_DIR, "letrador.html")
        if clean_path in ("/obs", "/obs.html", "/cintillo"):
            return os.path.join(STATIC_DIR, "obs.html")
        if clean_path in ("/mando", "/mando.html", "/remote"):
            return os.path.join(STATIC_DIR, "mando.html")
        if clean_path.startswith("/static/"):
            rel = os.path.normpath(clean_path[len("/static/"):]).lstrip(os.sep)
            return os.path.join(STATIC_DIR, rel)
        if clean_path.startswith("/medios_locales/"):
            rel = os.path.normpath(clean_path[len("/medios_locales/"):]).lstrip(os.sep)
            base_m = os.path.abspath(MEDIOS_DIR)
            cand = os.path.abspath(os.path.join(base_m, rel))
            return cand if platform_utils.safe_is_subpath(base_m, cand) else os.path.join(base_m, "__invalid__")
        if clean_path.startswith("/fondos/"):
            rel = os.path.normpath(clean_path[len("/fondos/"):]).lstrip(os.sep)
            base_f = os.path.abspath(FONDOS_DIR)
            cand = os.path.abspath(os.path.join(base_f, rel))
            return cand if platform_utils.safe_is_subpath(base_f, cand) else os.path.join(base_f, "__invalid__")
        if clean_path.startswith("/media_file/"):
            rest = clean_path[len("/media_file/"):].lstrip("/")
            if "/" in rest:
                sid, rel = rest.split("/", 1)
                c_tmp = get_conn()
                try:
                    _, _, target_abs = media_manager.resolve_safe_path(c_tmp, MEDIOS_DIR, FONDOS_DIR, sid, rel)
                    return target_abs
                except Exception:
                    pass
                finally:
                    c_tmp.close()
            return os.path.join(BASE_DIR, "__invalid__")
        if clean_path.startswith("/presentaciones/"):
            rel = clean_path[len("/presentaciones/"):].lstrip("/")
            cand = os.path.abspath(os.path.join(PRES_DIR, rel))
            if platform_utils.safe_is_subpath(PRES_DIR, cand):
                return cand
            return os.path.join(PRES_DIR, "__invalid__")
        if clean_path.startswith("/tts_audio/"):
            rel = clean_path[len("/tts_audio/"):].lstrip("/")
            audio_root = os.path.abspath(db_init.TTS_AUDIO_DIR)
            cand = os.path.abspath(os.path.join(audio_root, rel))
            if platform_utils.safe_is_subpath(audio_root, cand):
                return cand
            return os.path.join(audio_root, "__invalid__")
        if clean_path.startswith("/audio_local_file/"):
            rest = clean_path[len("/audio_local_file/"):].lstrip("/")
            if "/" in rest:
                sid, rel = rest.split("/", 1)
                c_tmp = get_conn()
                try:
                    _, _, target_abs = media_manager.resolve_safe_audio_path(c_tmp, AUDIO_LOCAL_DIR, sid, rel)
                    return target_abs
                except Exception:
                    pass
                finally:
                    c_tmp.close()
            return os.path.join(BASE_DIR, "__invalid__")
        if clean_path.startswith("/audio_cache/"):
            rel = os.path.basename(clean_path[len("/audio_cache/"):].lstrip("/"))
            cache_root = os.path.abspath(db_init.AUDIO_CACHE_DIR)
            cand = os.path.abspath(os.path.join(cache_root, rel))
            if platform_utils.safe_is_subpath(cache_root, cand):
                return cand
            return os.path.join(cache_root, "__invalid__")
        return os.path.join(STATIC_DIR, clean_path.lstrip("/"))

    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            self.send_error(403, "Forbidden")
            return None
        if not os.path.exists(path):
            self.send_error(404, "File not found")
            return None

        ctype = self.guess_type(path)
        f = open(path, "rb")
        try:
            fs = os.fstat(f.fileno())
            size = fs[6]
            range_header = self.headers.get("Range")
            if range_header:
                m = re.match(r"bytes=(\d+)-(\d*)", range_header)
                if m:
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                    end = min(end, size - 1)
                    if start <= end < size:
                        self.send_response(206)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                        self.send_header("Content-Length", str(end - start + 1))
                        self.send_header("Last-Modified", self.date_time_string(fs.st_mtime))
                        self.end_headers()
                        f.seek(start)
                        self._range_remaining = end - start + 1
                        return f

            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(size))
            self.send_header("Last-Modified", self.date_time_string(fs.st_mtime))
            ext_low = os.path.splitext(path)[1].lower()
            if ext_low in (".html", ".js", ".css") or (
                platform_utils.safe_is_subpath(STATIC_DIR, path)
                and ext_low in (".webp", ".png", ".jpg", ".jpeg", ".svg")
            ):
                self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self._range_remaining = None
            return f
        except Exception:
            f.close()
            raise

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_range_remaining", None)
        try:
            if remaining is None:
                return super().copyfile(source, outputfile)
            bufsize = 64 * 1024
            while remaining > 0:
                chunk = source.read(min(bufsize, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if not path.startswith("/api/"):
            return super().do_GET()

        if path == "/api/auth/status":
            provided = self._extract_token()
            lan_active = bool(self.lan_mode or LAN_MANAGER.is_enabled() or getattr(self.server, "is_lan_listener", False))
            authenticated = (not lan_active) or bool(
                provided and self.lan_token and hmac.compare_digest(provided, self.lan_token)
            )
            return self._send_json({
                "lan_mode": lan_active,
                "requires_token": lan_active,
                "authenticated": authenticated,
                "is_local": self._is_loopback_client(),
            })

        if path == "/api/auth/bootstrap":
            if not self._is_loopback_client():
                return self._send_json({"error": "Solo disponible desde el equipo local"}, 403)
            lan_active = bool(self.lan_mode or LAN_MANAGER.is_enabled())
            return self._send_json({
                "lan_mode": lan_active,
                "token": self.lan_token if lan_active else "",
            })

        if path == "/api/auth/letrador-status":
            is_local = self._is_loopback_client()
            lan_active = bool(self.lan_mode or LAN_MANAGER.is_enabled() or getattr(self.server, "is_lan_listener", False))
            provided = self._extract_token()
            valid_tok = bool(
                provided
                and (
                    (self.letrador_token and hmac.compare_digest(provided, self.letrador_token))
                    or (self.lan_token and hmac.compare_digest(provided, self.lan_token))
                )
            )
            requires_pin = bool(lan_active and not is_local)
            return self._send_json({
                "lan_mode": lan_active,
                "is_local": is_local,
                "requires_pin": requires_pin,
                "authorized": (not requires_pin) or valid_tok,
            })

        if path == "/api/auth/pair/pending":
            if not self._is_loopback_client():
                return self._send_json({"error": "Solo disponible desde la Computadora Principal"}, 403)
            return self._send_json({"ok": True, "pending": PAIR_MANAGER.list_pending()})

        if path == "/api/network/lan":
            st = LAN_MANAGER.status(self.server_port)
            provided = self._extract_token()
            sel_ip = (qs.get("ip", [""])[0] or "").strip()
            can_see_token = self._is_loopback_client() or bool(
                provided and self.lan_token and hmac.compare_digest(provided, self.lan_token)
            )
            return self._send_json({"ok": True, **self._enrich_lan_status(st, can_see_token, selected_ip=sel_ip)})

        if path == "/api/youtube/stream":
            vid = (qs.get("v", [""])[0] or "").strip()
            kind = (qs.get("kind", ["video"])[0] or "video").strip()
            youtube_engine.proxy_youtube_stream(self, vid, kind)
            return

        if path == "/api/youtube/resolve":
            raw_u = (qs.get("url", [""])[0] or qs.get("v", [""])[0] or "").strip()
            refresh = qs.get("refresh", ["0"])[0] == "1"
            try:
                return self._send_json(youtube_engine.resolve_youtube_stream(raw_u, force_refresh=refresh))
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 400)

        conn = get_conn()
        try:
            if path == "/api/bibles":
                include_hidden = qs.get("include_hidden", ["0"])[0] == "1"
                sql = (
                    "SELECT id, name, abbr, filename, is_default, verse_count, created_at, "
                    "COALESCE(is_visible, 1) AS is_visible, COALESCE(source_kind, 'local') AS source_kind, "
                    "COALESCE(source_ref, '') AS source_ref, COALESCE(local_file, '') AS local_file "
                    "FROM bibles "
                )
                if not include_hidden:
                    sql += "WHERE COALESCE(is_visible, 1) = 1 "
                sql += "ORDER BY is_default DESC, id ASC"
                rows = [dict(r) for r in conn.execute(sql)]
                return self._send_json(rows)

            if re.match(r"^/api/bibles/\d+/export$", path):
                bid = int(path.split("/")[3])
                fmt = (qs.get("format", [None])[0] or qs.get("fmt", ["json"])[0] or "json").lower()
                try:
                    data, ctype, out_name = db_init.export_bible_bytes(conn, bid, fmt)
                    db_init.save_bible_library_backup(conn, bid)
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 404)
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Disposition", f'attachment; filename="{out_name}"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/bibles/online/catalog":
                installed = {}
                for r in conn.execute("SELECT id, abbr, source_ref, is_visible FROM bibles WHERE COALESCE(source_ref, '') != ''"):
                    installed[r["source_ref"]] = {"id": r["id"], "abbr": r["abbr"], "is_visible": bool(r["is_visible"])}
                items = []
                for entry in db_init.ONLINE_BIBLE_CATALOG:
                    inst = installed.get(entry["ref_id"])
                    items.append({**entry, "installed": bool(inst), "installed_id": inst["id"] if inst else None})
                return self._send_json(items)

            if path == "/api/bibles/online/search":
                q_str = (qs.get("q", [""])[0] or "").strip()
                trad = (qs.get("mode", [None])[0] or qs.get("tradition", [""])[0] or "").strip()
                res = db_init.search_online_bible_catalog(conn, q=q_str, tradition=trad)
                return self._send_json(res)

            if path == "/api/bibles/apibible/status":
                refresh = qs.get("refresh", ["0"])[0] in ("1", "true")
                return self._send_json(db_init.get_apibible_status(refresh=refresh))

            if path == "/api/bibles/yvp/status":
                refresh = qs.get("refresh", ["0"])[0] in ("1", "true")
                return self._send_json(db_init.get_yvp_status(refresh=refresh))

            if path == "/api/bibles/online/cached":
                return self._send_json({"items": db_init.list_online_bible_cache(conn)})

            if path == "/api/bibles/online/lookup":
                ref_id = (qs.get("ref_id", [""])[0] or qs.get("ref", [""])[0] or "").strip()
                q = (qs.get("q", [""])[0] or "").strip()
                bid = int(qs.get("book_id", ["0"])[0] or 0)
                chap = int(qs.get("chapter", ["0"])[0] or 0)
                v_start = None
                v_end = None
                if q:
                    cit = parse_bible_citation(q)
                    if not cit:
                        can_yvp_search = ref_id.startswith("yvp:") or (ref_id.startswith("youversion:") and bool(db_init._yvp_key()))
                        if ref_id and can_yvp_search and len(q) >= 2:
                            try:
                                sres = db_init.search_yvp_verses(ref_id, q, limit=15)
                                return self._send_json(sres)
                            except urllib.error.URLError:
                                return self._send_json({"offline": True, "error": "Sin conexión a internet para buscar en línea."}, 503)
                            except Exception as exc:
                                return self._send_json({"error": str(exc)}, 400)
                        return self._send_json({"error": "Escribe una cita válida (ej. Juan 3:16 o Salmos 23)"}, 400)
                    bid, chap, v_start, v_end = cit
                if not ref_id or not bid or not chap:
                    return self._send_json({"error": "Indica versión en línea y libro/capítulo o cita"}, 400)
                try:
                    res = db_init.fetch_or_cache_online_chapter(conn, ref_id, bid, chap)
                    # Devolvemos siempre el capítulo completo (junto con el versículo enfocado) para lectura continua en vivo
                    res["focus_start"] = v_start
                    res["focus_end"] = v_end or v_start
                    return self._send_json(res)
                except urllib.error.URLError:
                    return self._send_json({"offline": True, "error": "Sin conexión a internet para consultar esta versión. Usa tus Biblias locales."}, 503)
                except Exception as exc:
                    msg = str(exc)
                    is_net = any(k in msg.lower() for k in ("timed out", "urlopen", "name or service", "nodename", "network"))
                    return self._send_json({"offline": is_net, "error": "Sin conexión a internet." if is_net else msg}, 503 if is_net else 400)

            if path == "/api/bibles/books":
                bible_id = int(qs.get("bible_id", [0])[0] or 0)
                if not bible_id:
                    row = conn.execute("SELECT id FROM bibles WHERE COALESCE(is_visible, 1) = 1 ORDER BY is_default DESC, id ASC LIMIT 1").fetchone()
                    if not row:
                        row = conn.execute("SELECT id FROM bibles ORDER BY is_default DESC, id ASC LIMIT 1").fetchone()
                    bible_id = row["id"] if row else 0
                testament = (qs.get("testament", ["0"])[0] or "0").upper()
                sql = "SELECT book_id, book_name, testament, MAX(chapter) AS chapters FROM bible_verses WHERE bible_id = ?"
                params = [bible_id]
                if testament in ("AT", "NT"):
                    sql += " AND testament = ?"
                    params.append(testament)
                sql += " GROUP BY book_id ORDER BY book_id ASC"
                rows = [dict(r) for r in conn.execute(sql, params)]
                return self._send_json({"bible_id": bible_id, "books": rows})

            if path == "/api/bibles/chapter":
                bible_id = int(qs.get("bible_id", [1])[0])
                book_id = int(qs.get("book_id", [1])[0])
                chapter = int(qs.get("chapter", [1])[0])
                rows = [dict(r) for r in conn.execute(
                    "SELECT book_id, book_name, chapter, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                    (bible_id, book_id, chapter),
                )]
                return self._send_json(rows)

            if path == "/api/bibles/search":
                bible_id = int(qs.get("bible_id", [1])[0])
                q = (qs.get("q", [""])[0] or "").strip()
                testament = (qs.get("testament", ["0"])[0] or "0").upper()
                if not q:
                    return self._send_json([])

                citation = parse_bible_citation(q)
                if citation:
                    bid, chap, v_start, v_end = citation
                    if v_start is not None:
                        rows = [dict(r) for r in conn.execute(
                            "SELECT book_id, book_name, chapter, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? AND verse BETWEEN ? AND ? ORDER BY verse ASC",
                            (bible_id, bid, chap, v_start, v_end),
                        )]
                    else:
                        rows = [dict(r) for r in conn.execute(
                            "SELECT book_id, book_name, chapter, verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                            (bible_id, bid, chap),
                        )]
                    return self._send_json(rows)

                nq = db_init.normalize_phrase(q)
                tokens = [t for t in nq.split() if t]
                if not tokens:
                    return self._send_json([])

                base_sql = (
                    "SELECT bv.book_id, bv.book_name, bv.chapter, bv.verse, bv.text "
                    "FROM bible_verses_fts f JOIN bible_verses bv ON bv.id = f.rowid "
                    "WHERE bible_verses_fts MATCH ? AND bv.bible_id = ?"
                )
                extra_where = ""
                extra_params: list = []
                if testament in ("AT", "NT"):
                    extra_where = " AND bv.testament = ?"
                    extra_params.append(testament)
                order_tail = " ORDER BY bv.book_id ASC, bv.chapter ASC, bv.verse ASC LIMIT ?"

                if len(tokens) == 1:
                    tok = tokens[0]
                    if len(tok) < 2:
                        return self._send_json([])
                    rows = [dict(r) for r in conn.execute(
                        base_sql + extra_where + order_tail,
                        [f'"{tok}"', bible_id, *extra_params, 80],
                    )]
                    if len(rows) < 80:
                        seen = {(r["book_id"], r["chapter"], r["verse"]) for r in rows}
                        pref_rows = [dict(r) for r in conn.execute(
                            base_sql + extra_where + order_tail,
                            [f'"{tok}"*', bible_id, *extra_params, 80],
                        )]
                        for pr in pref_rows:
                            key = (pr["book_id"], pr["chapter"], pr["verse"])
                            if key not in seen:
                                seen.add(key)
                                rows.append(pr)
                                if len(rows) >= 80:
                                    break
                    return self._send_json(rows)

                # Frase exacta anidada (>=2 palabras): adyacencia estricta en orden FTS5 + verificación normalizada
                fts_query = " + ".join(
                    (f'"{t}"*' if i == len(tokens) - 1 else f'"{t}"')
                    for i, t in enumerate(tokens)
                )
                cand_rows = [dict(r) for r in conn.execute(
                    base_sql + extra_where + order_tail,
                    [fts_query, bible_id, *extra_params, 200],
                )]
                phrase_pat = re.compile(r"(?:^|\s)" + re.escape(nq))
                rows = [r for r in cand_rows if phrase_pat.search(db_init.normalize_phrase(r["text"]))][:80]
                return self._send_json(rows)

            if path == "/api/songbooks":
                include_hidden = qs.get("include_hidden", ["0"])[0] == "1"
                where_sb = "" if include_hidden else "WHERE COALESCE(sb.is_visible, 1) = 1 "
                rows = [dict(r) for r in conn.execute(
                    "SELECT sb.id, sb.name, sb.filename, COALESCE(sb.is_visible, 1) AS is_visible, "
                    "COALESCE(sb.local_file, '') AS local_file, COUNT(s.id) AS song_count "
                    f"FROM songbooks sb LEFT JOIN songs s ON s.songbook_id = sb.id {where_sb}"
                    "GROUP BY sb.id ORDER BY sb.id ASC"
                )]
                return self._send_json(rows)

            if re.match(r"^/api/songbooks/\d+/export$", path):
                sb_id = int(path.split("/")[3])
                fmt = (qs.get("format", [None])[0] or qs.get("fmt", ["csv"])[0] or "csv").lower()
                try:
                    data, ctype, out_name = db_init.export_songbook_bytes(conn, sb_id, fmt)
                    db_init.save_songbook_library_backup(conn, sb_id)
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 404)
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Disposition", f'attachment; filename="{out_name}"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/songs":
                songbook_id = qs.get("songbook_id", [""])[0]
                q = (qs.get("q", [""])[0] or "").strip()
                tone = (qs.get("tone", [""])[0] or "").strip()
                style = (qs.get("style", [""])[0] or "").strip()
                limit = min(int(qs.get("limit", ["350"])[0] or 350), 2000)

                where = ["COALESCE(sb.is_visible, 1) = 1"]
                params = []
                if songbook_id and songbook_id != "all":
                    where.append("s.songbook_id = ?")
                    params.append(int(songbook_id))
                if tone:
                    where.append("s.tone = ?")
                    params.append(tone)
                if style != "":
                    where.append("s.style = ?")
                    params.append(style)

                if q:
                    nq = db_init.normalize_phrase(q)
                    if nq:
                        where.append("s.search_norm LIKE ?")
                        params.append(f"%{nq}%")
                        sql = (
                            "SELECT s.id, s.songbook_id, sb.name AS songbook_name, s.title, s.tone, s.style, s.lyrics, "
                            "COALESCE(s.stanza_meta, '') AS stanza_meta "
                            f"FROM songs s JOIN songbooks sb ON sb.id = s.songbook_id WHERE {' AND '.join(where)} "
                            "ORDER BY s.title COLLATE NOCASE ASC LIMIT ?"
                        )
                        rows = [dict(r) for r in conn.execute(sql, [*params, limit])]
                        rows.sort(key=lambda r: (0 if nq in db_init.normalize_phrase(r["title"]) else 1, r["title"].lower()))
                        return self._send_json(rows)

                sql = (
                    "SELECT s.id, s.songbook_id, sb.name AS songbook_name, s.title, s.tone, s.style, s.lyrics, "
                    "COALESCE(s.stanza_meta, '') AS stanza_meta "
                    f"FROM songs s JOIN songbooks sb ON sb.id = s.songbook_id WHERE {' AND '.join(where)} "
                    "ORDER BY s.title COLLATE NOCASE ASC LIMIT ?"
                )
                rows = [dict(r) for r in conn.execute(sql, [*params, limit])]
                return self._send_json(rows)

            if path == "/api/outlines":
                q = (qs.get("q", [""])[0] or "").strip()
                if q:
                    like = f"%{q}%"
                    rows = [dict(r) for r in conn.execute(
                        "SELECT id, title, preacher, content, updated_at FROM outlines "
                        "WHERE title LIKE ? OR preacher LIKE ? OR content LIKE ? "
                        "ORDER BY updated_at DESC, id DESC LIMIT 200",
                        (like, like, like),
                    )]
                else:
                    rows = [dict(r) for r in conn.execute(
                        "SELECT id, title, preacher, content, updated_at FROM outlines "
                        "ORDER BY updated_at DESC, id DESC LIMIT 200"
                    )]
                return self._send_json(rows)

            if re.match(r"^/api/outlines/\d+$", path):
                oid = int(path.rsplit("/", 1)[1])
                row = conn.execute(
                    "SELECT id, title, preacher, content, updated_at FROM outlines WHERE id = ?",
                    (oid,),
                ).fetchone()
                if not row:
                    return self._send_json({"error": "Bosquejo no encontrado"}, 404)
                return self._send_json(dict(row))

            if path == "/api/songs/tones":
                songbook_id = qs.get("songbook_id", [""])[0]
                if songbook_id and songbook_id != "all":
                    rows = conn.execute("SELECT DISTINCT tone FROM songs WHERE songbook_id = ? AND tone != '' ORDER BY tone", (int(songbook_id),)).fetchall()
                else:
                    rows = conn.execute("SELECT DISTINCT tone FROM songs WHERE tone != '' ORDER BY tone").fetchall()
                return self._send_json([r[0] for r in rows])

            if path == "/api/songs/lyrics-online":
                q = (qs.get("q", [""])[0] or "").strip()
                if not q:
                    return self._send_json({"results": []})
                try:
                    results = []
                    seen = set()
                    skip_roots = {
                        "mais-acessadas", "estilos", "blog", "playlists", "contribuicoes",
                        "para-voce", "top-albuns", "academy", "traducoes", "significados",
                        "letra", "user", "perfil", "artists", "songs", "albums", "planos",
                    }
                    skip_subs = (
                        "/mais-acessadas", "/estilos", "/blog", "/traduc", "/significado",
                        "/planos", "/para-voce", "/top-albuns", "/playlists", "/contribuic",
                        "/academy", "/politica", "/termos", "/privacidad", "/contato",
                        "/anuncie", "/@", ".html",
                    )

                    # 0) Si el usuario pegó directamente una URL de letras.com
                    if re.match(r"^https?://(?:www\.)?letras\.com/", q, re.I):
                        clean_u = q.split("#")[0].split("?")[0]
                        parsed_u = urllib.parse.urlparse(clean_u)
                        segs = [seg for seg in parsed_u.path.split("/") if seg]
                        if len(segs) >= 2 and segs[0].lower() not in skip_roots:
                            canonical_u = f"https://www.letras.com/{segs[0]}/{segs[1]}/"
                            slug_title = segs[1].replace("-", " ").title()
                            slug_artist = segs[0].replace("-", " ").title()
                            results.append({
                                "title": f"{slug_title} — {slug_artist}",
                                "url": canonical_u,
                                "source": "letras.com",
                            })
                            return self._send_json({"results": results})

                    # 1) Motor principal rápido (título/artista): LRCLIB API JSON
                    try:
                        lrc_url = "https://lrclib.net/api/search?q=" + urllib.parse.quote(q)
                        lrc_req = urllib.request.Request(lrc_url, headers={"User-Agent": "ProyekMedIA/1.0"})
                        with urllib.request.urlopen(lrc_req, timeout=7) as lrc_resp:
                            lrc_data = json.loads(lrc_resp.read().decode("utf-8", errors="replace") or "[]")
                        if isinstance(lrc_data, list):
                            for item in lrc_data:
                                plain = (item.get("plainLyrics") or "").strip()
                                if not plain:
                                    continue
                                track = re.sub(r"\s+", " ", str(item.get("trackName") or item.get("name") or "")).strip()
                                artist = re.sub(r"\s+", " ", str(item.get("artistName") or "")).strip()
                                if not track:
                                    continue
                                dedup_key = f"{track.lower()}::{artist.lower()}"
                                if dedup_key in seen:
                                    continue
                                seen.add(dedup_key)
                                display_title = f"{track} — {artist}" if artist else track
                                results.append({
                                    "title": display_title,
                                    "track": track,
                                    "lyrics": plain,
                                    "source": "lrclib",
                                })
                                if len(results) >= 8:
                                    break
                    except Exception:
                        pass

                    # 2) Fallback (fragmentos de letra o cantos no indexados en LRCLIB): DuckDuckGo site:letras.com vía r.jina.ai
                    if not results:
                        ddg_q = f'site:letras.com "{q}"' if " " in q else f"site:letras.com {q}"
                        search_url = "https://r.jina.ai/https://html.duckduckgo.com/html/?q=" + urllib.parse.quote(ddg_q)
                        req = urllib.request.Request(search_url, headers={"User-Agent": "Mozilla/5.0"})
                        with urllib.request.urlopen(req, timeout=10) as resp:
                            text = resp.read().decode("utf-8", errors="replace")
                        decoded_text = urllib.parse.unquote(text)
                        matches = re.findall(r"\[([^\]]+)\]\((https?://(?:www\.)?letras\.com/[^)\s]+)\)", decoded_text)
                        for title_raw, url in matches:
                            clean_u = url.split("#")[0].split("?")[0]
                            low_u = clean_u.lower()
                            if any(skip in low_u for skip in skip_subs):
                                continue
                            parsed_u = urllib.parse.urlparse(clean_u)
                            segs = [seg for seg in parsed_u.path.split("/") if seg]
                            if len(segs) != 2 or segs[0].lower() in skip_roots:
                                continue
                            clean_title = re.sub(r"\s*-\s*LETRAS\.COM\s*$", "", title_raw.replace("**", "").strip(), flags=re.I)
                            clean_title = re.sub(r"\s+", " ", clean_title).strip()
                            if not clean_title or "duckduckgo" in clean_title.lower():
                                clean_title = f"{segs[1].replace('-', ' ').title()} — {segs[0].replace('-', ' ').title()}"
                            canonical_u = f"https://www.letras.com/{segs[0]}/{segs[1]}/"
                            if canonical_u not in seen:
                                seen.add(canonical_u)
                                results.append({
                                    "title": clean_title,
                                    "url": canonical_u,
                                    "source": "letras.com",
                                })
                            if len(results) >= 8:
                                break

                        # Respaldo extra si solo aparecieron URLs sueltas o sin esquema en DuckDuckGo
                        if not results:
                            raw_urls = re.findall(r"(?:https?://)?(?:www\.)?letras\.com/([a-z0-9-]+)/([a-z0-9-]+)/?", decoded_text, re.I)
                            for art_seg, song_seg in raw_urls:
                                if art_seg.lower() in skip_roots:
                                    continue
                                canonical_u = f"https://www.letras.com/{art_seg}/{song_seg}/"
                                if canonical_u in seen:
                                    continue
                                seen.add(canonical_u)
                                results.append({
                                    "title": f"{song_seg.replace('-', ' ').title()} — {art_seg.replace('-', ' ').title()}",
                                    "url": canonical_u,
                                    "source": "letras.com",
                                })
                                if len(results) >= 8:
                                    break

                    return self._send_json({"results": results})
                except Exception as exc:
                    return self._send_json({"results": [], "error": str(exc)})

            if path == "/api/songs/fetch-lyrics":
                url = (qs.get("url", [""])[0] or "").strip()
                if not url.startswith("https://www.letras.com/") and not url.startswith("http://www.letras.com/"):
                    return self._send_json({"error": "URL de letras.com no válida"}, 400)
                try:
                    jina_url = "https://r.jina.ai/" + url
                    req = urllib.request.Request(jina_url, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        md = resp.read().decode("utf-8", errors="replace")

                    m = re.search(r"Markdown Content:\s*", md, re.I)
                    content = md[m.end():] if m else md

                    # Layout A: full letras.com page includes the [**Lyrics**][**Translation**] tab bar right before lyrics.
                    tab_match = re.search(
                        r"^[^\n]*\[\*\*(?:Lyrics|Letra|Letras)\*\*\]\([^)]+\)[^\n]*$",
                        content,
                        re.M | re.I,
                    )
                    if tab_match:
                        content = content[tab_match.end():]
                    else:
                        # Fallback if navigation chrome exists without exact tab line: jump past main `# SongTitle` heading.
                        low_c = content.lower()
                        has_chrome = any(tok in low_c for tok in ("## menu", "[subscribe](", "lyrics views", "exibições", "visualizaciones"))
                        if has_chrome:
                            title_m = re.search(r"^#\s+(?!#).+$", content, re.M)
                            if title_m:
                                content = content[title_m.end():]

                    stop_phrases = (
                        "add to favorites", "add to playlist",
                        "añadir a favoritos", "añadir a favoritas", "añadir a playlist",
                        "agregar a favoritos", "agregar a favoritas", "agregar a playlist",
                        "adicionar aos favoritos", "adicionar à playlist",
                        "font size", "tamaño de fuente", "tamanho da fonte",
                        "auto-scroll", "autoscroll", "cifraclub", "cifra club",
                        "sent by", "enviada por", "enviado por",
                        "written by", "composición", "compositor",
                        "did you see an error", "¿viste algún error", "viu algum erro",
                        "correct the lyrics", "corregir la letra", "corrigir a letra",
                        "meaning of the song", "significado de la canción",
                        "related playlists", "más de ", "more from ",
                    )
                    skip_pre_words = {"search", "log in", "account", "menu", "close", "options", "listen", "escuchar", "ouvir", "share", "compartir"}
                    lines = []
                    started = False
                    non_empty_count = 0

                    for raw_line in content.splitlines():
                        s = raw_line.strip()
                        low = s.lower()

                        if not started:
                            if (
                                not s
                                or s.startswith("#")
                                or s.startswith("![")
                                or s.startswith("*")
                                or low in skip_pre_words
                                or low.startswith("lyrics views")
                                or re.match(r"^(?:\[[^\]]*\]\([^)]*\)\s*)+$", s)
                            ):
                                continue
                            started = True

                        if not s:
                            if lines and lines[-1] != "":
                                lines.append("")
                            continue

                        if s.startswith("*") and any(w in low for w in ("playlist", "favorite", "favorito", "favorita", "imprimir", "cifra", "acorde")):
                            break
                        if any(phrase in low for phrase in stop_phrases):
                            break
                        if non_empty_count >= 2 and (s in ("---", "***", "* * *", "___") or s.startswith("##")):
                            break
                        # Skip stray inline ad/link/image widgets inside body
                        if s.startswith("![") or re.match(r"^\[!\[", s) or re.match(r"^\[[^\]]+\]\(https?://[^)]+\)$", s):
                            continue

                        lines.append(s)
                        non_empty_count += 1

                    lyrics = "\n".join(lines).strip()
                    return self._send_json({"lyrics": lyrics})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 502)

            if re.match(r"^/api/songs/\d+$", path):
                sid = int(path.rsplit("/", 1)[1])
                row = conn.execute(
                    "SELECT s.*, COALESCE(s.stanza_meta, '') AS stanza_meta, sb.name AS songbook_name "
                    "FROM songs s JOIN songbooks sb ON sb.id = s.songbook_id WHERE s.id = ?",
                    (sid,),
                ).fetchone()
                if not row:
                    return self._send_json({"error": "Canción no encontrada"}, 404)
                return self._send_json(dict(row))

            if path == "/api/favorites":
                rows = [dict(r) for r in conn.execute(
                    "SELECT f.id, f.song_id, f.title, f.songbook_name, s.tone, s.style, s.lyrics, "
                    "s.songbook_id, COALESCE(s.stanza_meta, '') AS stanza_meta "
                    "FROM favorites f LEFT JOIN songs s ON s.id = f.song_id "
                    "LEFT JOIN songbooks sb ON sb.id = s.songbook_id "
                    "WHERE s.id IS NULL OR COALESCE(sb.is_visible, 1) = 1 "
                    "ORDER BY f.sort_order ASC, f.id ASC"
                )]
                return self._send_json(rows)

            if path.startswith("/api/templates/"):
                kind = path[len("/api/templates/"):]
                try:
                    data, ctype, out_name = db_init.get_template_payload(kind)
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 404)
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Disposition", f'attachment; filename="{out_name}"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/library/files":
                db_init.ensure_library_dirs()
                inst_rows = conn.execute("SELECT abbr, filename, local_file FROM bibles").fetchall()
                inst_abbrs = {str(r["abbr"] or "").strip().upper() for r in inst_rows if r["abbr"]}
                inst_files = {os.path.basename(str(r[k] or "")) for r in inst_rows for k in ("filename", "local_file") if r[k]}
                b_files = []
                for fn in sorted(os.listdir(db_init.BIBLIAS_LIB_DIR)):
                    fpath = os.path.join(db_init.BIBLIAS_LIB_DIR, fn)
                    if fn.startswith(".") or not os.path.isfile(fpath):
                        continue
                    stem = os.path.splitext(fn)[0]
                    abbr = ""
                    if " - " in stem:
                        abbr = stem.rsplit(" - ", 1)[1].strip().upper()
                    elif "_-_" in stem:
                        abbr = stem.rsplit("_-_", 1)[1].strip().upper()
                    b_files.append({
                        "name": fn,
                        "abbr": abbr,
                        "size_kb": round(os.path.getsize(fpath) / 1024, 1),
                        "installed": (fn in inst_files) or (bool(abbr) and abbr in inst_abbrs),
                    })
                s_files = [
                    {
                        "name": fn,
                        "size_kb": round(os.path.getsize(os.path.join(db_init.CANCIONEROS_LIB_DIR, fn)) / 1024, 1),
                    }
                    for fn in sorted(os.listdir(db_init.CANCIONEROS_LIB_DIR))
                    if not fn.startswith(".") and os.path.isfile(os.path.join(db_init.CANCIONEROS_LIB_DIR, fn))
                ]
                return self._send_json({"bibles": b_files, "songbooks": s_files})

            if path == "/api/youtube/search":
                q = (qs.get("q", [""])[0] or "").strip()
                if not q:
                    return self._send_json({"results": []})
                try:
                    return self._send_json({"results": search_youtube(q)})
                except Exception as exc:
                    return self._send_json({"results": [], "error": str(exc)}, 502)

            if path == "/api/youtube/bg-links":
                rows = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT video_id, url, title, channel, thumb_url, duration_sec, local_url, is_muted, created_at "
                        "FROM yt_bg_links ORDER BY created_at DESC"
                    )
                ]
                return self._send_json({"items": rows})

            if path == "/api/media/catalog":
                return self._send_json(
                    media_manager.scan_unified_catalog(conn, DB_PATH, MEDIOS_DIR, FONDOS_DIR, trigger_bg_probe=True)
                )

            if path == "/api/media/thumb":
                sid = (qs.get("source", [""])[0] or "").strip()
                rel = (qs.get("rel", [""])[0] or "").strip()
                if not sid or not rel:
                    return self._send_json({"error": "Parámetros inválidos"}, 400)
                try:
                    _, _, abs_p = media_manager.resolve_safe_path(conn, MEDIOS_DIR, FONDOS_DIR, sid, rel)
                    thumb_path = media_manager.ensure_thumbnail(abs_p, db_init.MEDIA_THUMBS_DIR)
                    ctype = "image/svg+xml" if thumb_path.lower().endswith(".svg") else "image/jpeg"
                    with open(thumb_path, "rb") as tf:
                        raw = tf.read()
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(raw)))
                    self.send_header("Cache-Control", "public, max-age=86400")
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                except FileNotFoundError:
                    return self._send_json({"error": "Archivo no encontrado"}, 404)
                except Exception as exc:
                    app_logger.log_warn("media-thumb", f"Error generando miniatura ({sid}/{rel}): {exc}")
                    return self._send_json({"error": str(exc)}, 422)

            if path == "/api/media/probe":
                sid = (qs.get("source", [""])[0] or "").strip()
                rel = (qs.get("rel", [""])[0] or "").strip()
                try:
                    _, _, abs_p = media_manager.resolve_safe_path(conn, MEDIOS_DIR, FONDOS_DIR, sid, rel)
                    info = media_manager.probe_media_file(conn, abs_p, force=True)
                    return self._send_json({"ok": True, "probe": info})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/media/convert/status":
                return self._send_json({"job": MEDIA_CONVERT_MANAGER.get_status()})

            if path == "/api/medios":
                cat = media_manager.scan_unified_catalog(conn, DB_PATH, MEDIOS_DIR, FONDOS_DIR, trigger_bg_probe=True)
                cat["source"] = MEDIOS_DIR
                return self._send_json(cat)

            if path == "/api/fondos/dirs":
                return self._send_json(scan_fondos_dirs())

            if path == "/api/fondos/list":
                folder = qs.get("dir", ["Biblias"])[0]
                return self._send_json(scan_fondos_files(folder))

            if path == "/api/fondos/search-internet":
                q = (qs.get("q", [""])[0] or "").strip()
                if not q:
                    return self._send_json({"results": []})
                try:
                    api_url = (
                        "https://commons.wikimedia.org/w/api.php?action=query&generator=search"
                        f"&gsrnamespace=6&gsrsearch={urllib.parse.quote(q + ' filetype:bitmap')}"
                        "&gsrlimit=18&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=1280&format=json"
                    )
                    req = urllib.request.Request(api_url, headers={"User-Agent": "ProyekMedIA/2.4.1 (local church projection tool)"})
                    with urllib.request.urlopen(req, timeout=8) as resp:
                        data = json.loads(resp.read().decode("utf-8", errors="replace"))
                    pages = list((data.get("query") or {}).get("pages", {}).values())
                    items = []
                    for p in pages:
                        ii = (p.get("imageinfo") or [{}])[0]
                        mime = (ii.get("mime") or "").lower()
                        w = int(ii.get("width") or 0)
                        h = int(ii.get("height") or 0)
                        if mime not in ("image/jpeg", "image/png", "image/webp") or w < 640 or h < 360:
                            continue
                        thumb = ii.get("thumburl") or ii.get("url") or ""
                        proj = ii.get("thumburl") or ii.get("url") or ""
                        if not proj:
                            continue
                        clean_title = re.sub(r"^File:", "", p.get("title") or "").rsplit(".", 1)[0].replace("_", " ")
                        items.append({
                            "title": clean_title[:90] or "Imagen libre de uso",
                            "thumb": thumb,
                            "url": proj,
                            "full_url": ii.get("url") or proj,
                            "width": w,
                            "height": h,
                        })
                        if len(items) >= 12:
                            break
                    return self._send_json({"results": items})
                except Exception as exc:
                    return self._send_json({"results": [], "error": str(exc)}, 502)

            if path == "/api/live_state":
                role = (qs.get("role", [""])[0] or "").strip().lower()
                if role == "letrador":
                    cip = (self.client_address[0] if self.client_address else "") or "local"
                    LETRADOR_CLIENTS[cip] = time.time()
                elif role == "letrador_bye":
                    cip = (self.client_address[0] if self.client_address else "") or "local"
                    LETRADOR_CLIENTS.pop(cip, None)
                elif role == "visor" and self._is_loopback_client():
                    global VISOR_FULLSCREEN_ACTIVE, VISOR_FULLSCREEN_TS
                    fs_flag = (qs.get("fs", [""])[0] or "").strip()
                    if fs_flag in ("0", "1"):
                        VISOR_FULLSCREEN_ACTIVE = fs_flag == "1"
                        VISOR_FULLSCREEN_TS = time.time()
                with STAGE_COND:
                    _ensure_stage_defaults_unlocked(conn)
                    snap = dict(STAGE_STATE)
                    snap["hostAudio"] = dict(HOST_AUDIO_STATE)
                return self._send_json(snap)

            if path == "/api/app/update-check":
                def _ver_tuple(v_str):
                    nums = [int(x) for x in re.findall(r"\d+", str(v_str or "0"))]
                    return tuple(nums) if nums else (0,)

                url = (UPDATE_MANIFEST_URL or "").strip()
                base_info = {
                    "available": False,
                    "local_version": SERVER_APP_VERSION,
                    "local_build": SERVER_BUILD_ID,
                }
                if not url or url.lower() in ("off", "none", "disabled"):
                    return self._send_json({**base_info, "offline": True})
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": "ProyekMedIA/1.0"})
                    with urllib.request.urlopen(req, timeout=3.5) as resp:
                        raw = resp.read(65536).decode("utf-8", errors="replace")
                    data = json.loads(raw)
                    r_ver = str(data.get("version") or SERVER_APP_VERSION).strip()
                    r_build = str(data.get("build") or "").strip()
                    is_newer = _ver_tuple(r_ver) > _ver_tuple(SERVER_APP_VERSION)
                    if not is_newer and _ver_tuple(r_ver) == _ver_tuple(SERVER_APP_VERSION) and r_build:
                        is_newer = r_build > SERVER_BUILD_ID
                    return self._send_json({
                        **base_info,
                        "available": bool(is_newer),
                        "remote_version": r_ver,
                        "remote_build": r_build,
                        "date": str(data.get("date") or ""),
                        "notes": str(data.get("notes") or ""),
                        "download_url": str(data.get("download_url") or "https://github.com/jonncrack/ProyekMedIA/releases/latest"),
                        "readme_name": str(data.get("readme_name") or ""),
                    })
                except Exception:
                    return self._send_json({**base_info, "offline": True})

            if path == "/api/diagnostics/logs/summary":
                if not self._is_loopback_client() and not self._require_lan_auth():
                    return
                return self._send_json({"ok": True, **app_logger.get_recent_summary()})

            if path == "/api/diagnostics/logs/export":
                if not self._is_loopback_client() and not self._require_lan_auth():
                    return
                zip_bytes, zip_name = app_logger.build_logs_bundle_zip({
                    "app_version": SERVER_APP_VERSION,
                    "lan_enabled": bool(self.lan_mode or LAN_MANAGER.is_enabled()),
                    "port": self.server_port,
                    "recent_sync_events": list(SYNC_EVENT_LOG)[-40:],
                })
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", f'attachment; filename="{zip_name}"')
                self.send_header("Content-Length", str(len(zip_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(zip_bytes)
                return

            if path == "/api/diagnostics/sync":
                with STAGE_COND:
                    _ensure_stage_defaults_unlocked(conn)
                    snap = dict(STAGE_STATE)
                return self._send_json({
                    "ok": True,
                    "server_version": SERVER_APP_VERSION,
                    "seq": snap.get("_seq", 0),
                    "bootId": snap.get("_bootId", ""),
                    "lastActor": snap.get("_lastActor", ""),
                    "ref": snap.get("ref", ""),
                    "timerMode": snap.get("timerMode", "off"),
                    "obsPreset": (snap.get("obsConfig") or {}).get("preset", ""),
                    "letrador_online": _is_letrador_online(),
                    "letrador_clients": len(LETRADOR_CLIENTS),
                    "lan_enabled": bool(self.lan_mode or LAN_MANAGER.is_enabled()),
                    "events": list(SYNC_EVENT_LOG)[-80:],
                })

            if path == "/api/displays":
                displays = detect_displays()
                cx = qs.get("cx", [None])[0]
                cy = qs.get("cy", [None])[0]
                cpref, vpref = _load_display_prefs(conn)
                routing = platform_utils.resolve_display_routing(
                    displays,
                    console_pref=cpref,
                    visor_pref=vpref,
                    console_x=cx,
                    console_y=cy,
                )
                return self._send_json(routing)

            if path == "/api/stage/stream":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                last_token = None
                try:
                    while True:
                        with STAGE_COND:
                            cur_token = (
                                STAGE_STATE.get("_bootId"),
                                STAGE_STATE.get("_seq", 0),
                                bool(STAGE_STATE.get("_shutdown")),
                            )
                            if cur_token == last_token:
                                STAGE_COND.wait(timeout=4.0)
                            cur_token = (
                                STAGE_STATE.get("_bootId"),
                                STAGE_STATE.get("_seq", 0),
                                bool(STAGE_STATE.get("_shutdown")),
                            )
                            is_shutdown = bool(STAGE_STATE.get("_shutdown"))
                            snap_json = json.dumps(STAGE_STATE, ensure_ascii=False)
                        if cur_token != last_token:
                            msg = f"data: {snap_json}\n\n".encode("utf-8")
                            last_token = cur_token
                        else:
                            msg = b": keepalive\n\n"
                        self.wfile.write(msg)
                        self.wfile.flush()
                        if is_shutdown:
                            break
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                return

            if path == "/api/presentaciones":
                return self._send_json(list_presentations())

            if path == "/api/settings":
                rows = conn.execute("SELECT key, value FROM settings").fetchall()
                data = {r["key"]: r["value"] for r in rows}
                return self._send_json(data)

            if path == "/api/db/status":
                bibles_cnt = conn.execute("SELECT COUNT(*) FROM bibles").fetchone()[0]
                vis_bibles_cnt = conn.execute("SELECT COUNT(*) FROM bibles WHERE is_visible = 1").fetchone()[0]
                verses_cnt = conn.execute("SELECT COUNT(*) FROM bible_verses").fetchone()[0]
                sb_cnt = conn.execute("SELECT COUNT(*) FROM songbooks").fetchone()[0]
                vis_sb_cnt = conn.execute("SELECT COUNT(*) FROM songbooks WHERE is_visible = 1").fetchone()[0]
                songs_cnt = conn.execute("SELECT COUNT(*) FROM songs").fetchone()[0]
                fav_cnt = conn.execute("SELECT COUNT(*) FROM favorites").fetchone()[0]
                media_stats = _cached_media_stats(conn)
                db_bytes = os.path.getsize(DB_PATH) if os.path.exists(DB_PATH) else 0
                return self._send_json({
                    "bibles": bibles_cnt,
                    "visible_bibles": vis_bibles_cnt,
                    "verses": verses_cnt,
                    "songbooks": sb_cnt,
                    "visible_songbooks": vis_sb_cnt,
                    "songs": songs_cnt,
                    "favorites": fav_cnt,
                    "medios": media_stats["medios"],
                    "videos": media_stats["videos"],
                    "images": media_stats["images"],
                    "yt_links": media_stats["yt_links"],
                    "db_size_mb": round(db_bytes / (1024 * 1024), 2),
                })

            if path == "/api/db/excluded":
                excl_path = os.path.join(BASE_DIR, "scratch", "cancionero_excluidos.json")
                if not os.path.exists(excl_path):
                    return self._send_json([])
                return self._send_json(json.loads(open(excl_path, encoding="utf-8").read()))

            if path == "/api/db/backup":
                if not self._require_lan_auth():
                    return
                stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
                fd, tmp_bak = tempfile.mkstemp(prefix="proyekmedia_bak_", suffix=".db")
                os.close(fd)
                try:
                    dst_conn = sqlite3.connect(tmp_bak)
                    try:
                        conn.backup(dst_conn)
                    finally:
                        dst_conn.close()
                    with open(tmp_bak, "rb") as bf:
                        data = bf.read()
                finally:
                    for p_clean in (tmp_bak, tmp_bak + "-shm", tmp_bak + "-wal"):
                        if os.path.exists(p_clean):
                            try:
                                os.remove(p_clean)
                            except OSError:
                                pass
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", f'attachment; filename="proyekmedia_backup_{stamp}.db"')
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/audio/local/list":
                q = (qs.get("q", [""])[0] or "").strip()
                return self._send_json(media_manager.scan_local_audio_catalog(conn, AUDIO_LOCAL_DIR, query=q))

            if path == "/api/tts/config":
                return self._send_json(tts_engine.build_public_tts_config(conn, audio_dir=db_init.TTS_AUDIO_DIR))

            if path == "/api/tts/chapter/status":
                source_ref = (qs.get("source_ref", [""])[0] or "").strip()
                try:
                    book_id = int(qs.get("book_id", ["0"])[0] or 0)
                    chapter = int(qs.get("chapter", ["0"])[0] or 0)
                    total_verses = int(qs.get("total_verses", ["0"])[0] or 0)
                except ValueError:
                    book_id, chapter, total_verses = 0, 0, 0
                cache_info = (
                    tts_engine.count_chapter_cached_verses(
                        conn, db_init.TTS_AUDIO_DIR, source_ref, book_id, chapter, total_verses
                    )
                    if source_ref and book_id and chapter
                    else {"cached_verses": 0, "total_verses": total_verses, "verse_numbers": []}
                )
                return self._send_json({"job": TTS_PREP_MANAGER.get_status(), "cache": cache_info})

            if path == "/api/feedback/config":
                lan_active = bool(self.lan_mode or LAN_MANAGER.is_enabled())
                tts_ready = bool(
                    tts_engine.build_public_tts_config(conn).get("capabilities", {}).get("pocket_ready", False)
                )
                return self._send_json(
                    feedback_manager.get_public_config(
                        conn,
                        app_version=SERVER_APP_VERSION,
                        lan_enabled=lan_active,
                        tts_available=tts_ready,
                        is_loopback=self._is_loopback_client(),
                    )
                )

            if path == "/api/feedback/reports":
                if not self._require_lan_auth():
                    return
                return self._send_json({"ok": True, "reports": feedback_manager.list_reports(conn)})

            return self._send_json({"error": "Ruta no encontrada"}, 404)
        finally:
            conn.close()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path in ("/api/auth/pair/start", "/api/auth/pair/verify"):
            payload = self._safe_read_json()
            if payload is None:
                return
            client_ip = (self.client_address[0] if self.client_address else "") or "0.0.0.0"
            if path == "/api/auth/pair/start":
                ua = self.headers.get("User-Agent") or ""
                req_info = PAIR_MANAGER.create_request(client_ip, ua)
                return self._send_json({"ok": True, **req_info})
            pair_id = str(payload.get("pair_id") or "").strip()
            pin_val = str(payload.get("pin") or "").strip()
            ok, msg, code = PAIR_MANAGER.verify(pair_id, pin_val, client_ip)
            if not ok:
                return self._send_json({"ok": False, "error": msg}, code)
            return self._send_json({"ok": True, "token": self.letrador_token})

        if not self._require_lan_auth():
            return
        if path == "/api/displays/identify":
            payload = self._safe_read_json() or {}
            if not self._is_loopback_client():
                return self._send_json({"ok": False, "reason": "remote_client"}, 403)
            displays = detect_displays()
            launched = platform_utils.identify_displays_overlay(displays, duration_sec=2.5)
            return self._send_json({"ok": True, "launched": bool(launched), "displays": displays, "count": len(displays)})

        if path == "/api/displays/config":
            payload = self._safe_read_json()
            if payload is None:
                return
            if not self._is_loopback_client():
                return self._send_json({"ok": False, "reason": "remote_client"}, 403)
            conn = get_conn()
            try:
                cpref, vpref = _load_display_prefs(conn)
                if "consolePref" in payload:
                    raw_c = str(payload.get("consolePref") or "auto").strip().lower()
                    cpref = raw_c if (raw_c == "auto" or raw_c.isdigit()) else "auto"
                    conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('display_console_pref', ?)", (cpref,))
                if "visorPref" in payload:
                    raw_v = str(payload.get("visorPref") or "auto").strip().lower()
                    vpref = raw_v if (raw_v == "auto" or raw_v.isdigit()) else "auto"
                    conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('display_visor_pref', ?)", (vpref,))
                conn.commit()
                displays = detect_displays()
                routing = platform_utils.resolve_display_routing(
                    displays,
                    console_pref=cpref,
                    visor_pref=vpref,
                    console_x=payload.get("consoleX"),
                    console_y=payload.get("consoleY"),
                )
                console_moved = False
                if payload.get("moveConsole") and routing.get("consoleDisplay"):
                    console_moved = place_chrome_visor_on_display(
                        self.server_port,
                        routing["consoleDisplay"],
                        force_place=True,
                        role="console",
                    )
                visor_moved = False
                if payload.get("moveVisor") and routing.get("visorDisplay"):
                    visor_moved = place_chrome_visor_on_display(
                        self.server_port,
                        routing["visorDisplay"],
                        force_place=True,
                        role="visor",
                    )
                return self._send_json({
                    "ok": True,
                    "consoleMoved": bool(console_moved),
                    "visorMoved": bool(visor_moved),
                    **routing,
                })
            finally:
                conn.close()

        if path == "/api/visor/place":
            payload = self._safe_read_json()
            if payload is None:
                return
            if not self._is_loopback_client():
                return self._send_json({"ok": True, "placed": False, "reason": "remote_client", "displaysCount": 0, "display": None})
            conn = get_conn()
            try:
                force_place = bool(payload.get("forcePlace"))
                if force_place:
                    global VISOR_FULLSCREEN_ACTIVE, VISOR_FULLSCREEN_TS
                    VISOR_FULLSCREEN_ACTIVE = False
                    VISOR_FULLSCREEN_TS = 0.0
                cpref, vpref = _load_display_prefs(conn)
                if payload.get("targetDisplayNum"):
                    vpref = str(payload.get("targetDisplayNum")).strip()
                displays = detect_displays()
                routing = platform_utils.resolve_display_routing(
                    displays,
                    console_pref=cpref,
                    visor_pref=vpref,
                    console_x=payload.get("consoleX"),
                    console_y=payload.get("consoleY"),
                )
                sec = routing.get("visorDisplay")
                if not sec:
                    return self._send_json({
                        "ok": True,
                        "placed": False,
                        "reason": "single_display",
                        "displaysCount": len(displays),
                        "display": None,
                        "consoleDisplay": routing.get("consoleDisplay"),
                    })
                placed = place_chrome_visor_on_display(self.server_port, sec, force_place=force_place, role="visor")
                if not placed:
                    time.sleep(0.22)
                    placed = place_chrome_visor_on_display(self.server_port, sec, force_place=force_place, role="visor")
                return self._send_json({
                    "ok": True,
                    "placed": bool(placed),
                    "reason": "placed" if placed else "window_not_moved",
                    "displaysCount": len(displays),
                    "display": sec,
                    "consoleDisplay": routing.get("consoleDisplay"),
                })
            except Exception as exc:
                return self._send_json({"ok": True, "placed": False, "reason": str(exc), "displaysCount": 0, "display": None})
            finally:
                conn.close()

        if path == "/api/diagnostics/client-log":
            if not self._is_loopback_client() and not self._require_lan_auth():
                return
            payload = self._safe_read_json() or {}
            events = payload.get("events")
            if not isinstance(events, list):
                return self._send_json({"error": "Lista events requerida"}, 400)
            written = app_logger.append_client_events(
                events,
                client_ip=self.client_address[0] if self.client_address else "",
                meta=payload.get("meta") if isinstance(payload.get("meta"), dict) else None,
            )
            return self._send_json({"ok": True, "written": written})

        if path == "/api/ui/focus":
            if not self._is_loopback_client() and not self._require_lan_auth():
                return
            payload = self._safe_read_json() or {}
            role = str(payload.get("role") or "console").strip().lower()
            if role not in ("console", "visor"):
                role = "console"
            focus_win = bool(payload.get("focus_window", True))
            focused = platform_utils.focus_app_window(self.server_port, role=role) if focus_win else False
            msg = str(payload.get("message") or "").strip()
            with STAGE_COND:
                STAGE_STATE["_focusSeq"] = int(STAGE_STATE.get("_focusSeq", 0)) + 1
                STAGE_STATE["_focusMessage"] = msg
                STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                STAGE_COND.notify_all()
            return self._send_json({"ok": True, "focused": bool(focused), "role": role})

        if path == "/api/shutdown":
            TTS_PREP_MANAGER.cancel()
            tts_engine.shutdown_tts_worker()
            LAN_MANAGER.shutdown_quiet()
            with STAGE_COND:
                STAGE_STATE["_shutdown"] = True
                STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                STAGE_COND.notify_all()
            self._send_json({"ok": True})
            port_str = str(self.server_port)

            def _cleanup():
                time.sleep(0.35)
                try:
                    raw_prof = str(os.environ.get("PROYEKMEDIA_CHROME_USER_DATA_DIR") or app_config.load_config().get("chrome_user_data_dir") or "").strip()
                    profile_dir = os.path.abspath(os.path.expanduser(raw_prof)) if raw_prof else os.path.join(BASE_DIR, "scratch", "browser_console_profile")
                    closed_iso = platform_utils.terminate_isolated_browser(profile_dir, timeout=2.0)
                    platform_utils.terminate_macos_switcher()
                    # Fallback solo si la consola no estaba en la instancia aislada
                    if not closed_iso and sys.platform == "darwin":
                        script = (
                            'if application "Google Chrome" is running then\n'
                            '  tell application "Google Chrome"\n'
                            f'    close (every tab of every window whose URL contains "localhost:{port_str}" or URL contains "127.0.0.1:{port_str}")\n'
                            '  end tell\n'
                            'end if'
                        )
                        subprocess.run(
                            ["osascript", "-e", script],
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=1.5,
                        )
                except Exception:
                    pass
                os._exit(0)

            threading.Thread(target=_cleanup, daemon=True).start()
            return

        if path == "/api/media/upload":
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            sid = (qs.get("source", [""])[0] or "").strip()
            raw_folder = (qs.get("folder", ["General"])[0] or "General").strip()
            raw_fname = (qs.get("filename", [""])[0] or "").strip()
            try:
                clen = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                clen = 0
            if clen <= 0 or clen > 2 * 1024 * 1024 * 1024:
                return self._send_json({"error": "Tamaño de archivo inválido o vacío"}, 400)
            conn = get_conn()
            tmp_upload = ""
            try:
                clean_fname = media_manager.sanitize_filename(raw_fname or f"media_{int(time.time())}.mp4")
                kind, _ext = media_manager.classify_extension(clean_fname)
                if not kind:
                    return self._send_json({"error": f"Extensión no reconocida: {_ext or clean_fname}"}, 400)
                src = media_manager.get_primary_writable_source(conn, MEDIOS_DIR, FONDOS_DIR, preferred_source_id=sid)
                root_abs = os.path.abspath(src["root"])
                parts = [media_manager.sanitize_folder_name(p) for p in raw_folder.replace("\\", "/").split("/") if p.strip()]
                if parts == ["General"]:
                    parts = []
                dest_dir = os.path.abspath(os.path.join(root_abs, *parts)) if parts else root_abs
                if not platform_utils.safe_is_subpath(root_abs, dest_dir):
                    return self._send_json({"error": "Carpeta destino no permitida"}, 400)
                os.makedirs(dest_dir, exist_ok=True)
                final_abs = media_manager._unique_dest_path(dest_dir, clean_fname)
                tmp_upload = os.path.join(dest_dir, f".tmp_up_{os.getpid()}_{threading.get_ident()}")
                remaining = clen
                with open(tmp_upload, "wb") as out_fh:
                    while remaining > 0:
                        chunk = self.rfile.read(min(64 * 1024, remaining))
                        if not chunk:
                            break
                        out_fh.write(chunk)
                        remaining -= len(chunk)
                if remaining > 0:
                    raise RuntimeError("Subida incompleta antes de terminar el archivo.")
                os.replace(tmp_upload, final_abs)
                tmp_upload = ""
                probe = media_manager.probe_media_file(conn, final_abs, force=True)
                rel_path = os.path.relpath(final_abs, root_abs).replace(os.sep, "/")
                url = media_manager.build_media_url(src["id"], rel_path)
                return self._send_json({
                    "ok": True,
                    "item": {
                        "source_id": src["id"],
                        "source_label": src["label"],
                        "rel_path": rel_path,
                        "folder": "/".join(parts) or "General",
                        "name": os.path.basename(final_abs),
                        "url": url,
                        "thumb_url": f"/api/media/thumb?source={urllib.parse.quote(src['id'])}&rel={urllib.parse.quote(rel_path)}",
                        "type": probe["kind"],
                        "ext": probe["ext"],
                        "size_bytes": probe["size_bytes"],
                        "codec": probe["codec"],
                        "pix_fmt": probe["pix_fmt"],
                        "width": probe["width"],
                        "height": probe["height"],
                        "duration_ms": probe["duration_ms"],
                        "bitrate": probe["bitrate"],
                        "faststart": bool(probe["faststart"]),
                        "compatible": bool(probe["compatible"]),
                        "needs_optimize": bool(probe["needs_optimize"]),
                        "reason": probe["reason"],
                    },
                })
            except Exception as exc:
                return self._send_json({"error": str(exc)}, 400)
            finally:
                if tmp_upload and os.path.isfile(tmp_upload):
                    try:
                        os.remove(tmp_upload)
                    except OSError:
                        pass
                conn.close()

        if path == "/api/audio/local/upload":
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            raw_fname = (qs.get("filename", [""])[0] or "").strip()
            try:
                clen = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                clen = 0
            if clen <= 0 or clen > 512 * 1024 * 1024:
                return self._send_json({"error": "Tamaño de audio inválido o vacío (máx. 512 MB)"}, 400)
            clean_fname = media_manager.sanitize_filename(raw_fname or f"audio_{int(time.time())}.mp3")
            ext = os.path.splitext(clean_fname)[1].lower()
            if ext not in media_manager.AUDIO_ALL_EXTS:
                return self._send_json({"error": f"Extensión de audio no reconocida: {ext or clean_fname}"}, 400)
            os.makedirs(AUDIO_LOCAL_DIR, exist_ok=True)
            final_abs = media_manager._unique_dest_path(AUDIO_LOCAL_DIR, clean_fname)
            tmp_up = os.path.join(AUDIO_LOCAL_DIR, f".tmp_aud_{os.getpid()}_{threading.get_ident()}")
            remaining = clen
            conn = get_conn()
            try:
                with open(tmp_up, "wb") as out_fh:
                    while remaining > 0:
                        chunk = self.rfile.read(min(64 * 1024, remaining))
                        if not chunk:
                            break
                        out_fh.write(chunk)
                        remaining -= len(chunk)
                if remaining > 0:
                    raise RuntimeError("Subida de audio incompleta.")
                os.replace(tmp_up, final_abs)
                tmp_up = ""
                rel_path = os.path.relpath(final_abs, os.path.abspath(AUDIO_LOCAL_DIR)).replace(os.sep, "/")
                return self._send_json({
                    "ok": True,
                    "item": {
                        "key": f"audio_local:{rel_path}",
                        "source_id": "audio_local",
                        "source_label": "audio_local (Mi Equipo)",
                        "rel_path": rel_path,
                        "folder": "General",
                        "name": os.path.basename(final_abs),
                        "title": os.path.splitext(os.path.basename(final_abs))[0],
                        "ext": ext.lstrip(".").upper(),
                        "size_bytes": os.path.getsize(final_abs),
                        "direct_play": ext in media_manager.AUDIO_DIRECT_EXTS,
                        "needs_convert": ext not in media_manager.AUDIO_DIRECT_EXTS,
                        "url": media_manager.build_audio_url("audio_local", rel_path),
                    },
                })
            except Exception as exc:
                return self._send_json({"error": str(exc)}, 400)
            finally:
                if tmp_up and os.path.isfile(tmp_up):
                    try:
                        os.remove(tmp_up)
                    except OSError:
                        pass
                conn.close()

        payload = self._safe_read_json()
        if payload is None:
            return
        conn = get_conn()
        try:
            if path == "/api/bibles/default":
                bid = int(payload["id"])
                conn.execute("UPDATE bibles SET is_default = 0")
                conn.execute("UPDATE bibles SET is_default = 1, is_visible = 1 WHERE id = ?", (bid,))
                conn.commit()
                return self._send_json({"ok": True})

            if re.match(r"^/api/bibles/\d+/visibility$", path):
                bid = int(path.split("/")[3])
                vis = 1 if bool(payload.get("is_visible")) else 0
                if vis == 0:
                    rem_vis = conn.execute("SELECT COUNT(*) FROM bibles WHERE is_visible = 1 AND id != ?", (bid,)).fetchone()[0]
                    if rem_vis < 1:
                        return self._send_json({"error": "Debe permanecer al menos una Biblia visible en la app"}, 400)
                conn.execute("UPDATE bibles SET is_visible = ? WHERE id = ?", (vis, bid))
                if vis == 0:
                    row_def = conn.execute("SELECT is_default FROM bibles WHERE id = ?", (bid,)).fetchone()
                    if row_def and row_def[0]:
                        next_b = conn.execute("SELECT id FROM bibles WHERE is_visible = 1 ORDER BY id ASC LIMIT 1").fetchone()
                        if next_b:
                            conn.execute("UPDATE bibles SET is_default = 0")
                            conn.execute("UPDATE bibles SET is_default = 1 WHERE id = ?", (next_b[0],))
                conn.commit()
                return self._send_json({"ok": True, "is_visible": vis})

            if path == "/api/bibles/import":
                try:
                    if payload.get("library_file"):
                        lib_path = _resolve_library_file("bibles", payload["library_file"])
                        filename = os.path.basename(lib_path)
                        with open(lib_path, "rb") as f:
                            raw_bytes = f.read()
                    else:
                        filename = os.path.basename(payload["filename"])
                        raw_bytes = base64.b64decode(payload["content_b64"])
                    parsed = db_init.parse_bible_upload(
                        raw_bytes,
                        filename,
                        override_name=(payload.get("name") or "").strip(),
                        override_abbr=(payload.get("abbr") or "").strip(),
                    )
                    if payload.get("dry_run"):
                        sample = [f"{v[1]} {v[3]}:{v[4]} — {v[5][:90]}" for v in parsed["verses"][:4]]
                        return self._send_json({
                            "ok": True,
                            "preview": {
                                "name": parsed["name"],
                                "abbr": parsed["abbr"],
                                "filename": parsed["filename"],
                                "verse_count": parsed["verse_count"],
                                "books_count": parsed["books_count"],
                                "skipped_rows": parsed["skipped_rows"],
                                "warnings": parsed["warnings"],
                                "sample": sample,
                            },
                        })
                    from_lib = bool(payload.get("library_file"))
                    res = db_init.import_bible_parsed(
                        conn,
                        parsed,
                        filename,
                        is_default=bool(payload.get("is_default")),
                        save_library_copy=not from_lib,
                    )
                    if from_lib:
                        rel_lib = os.path.join("biblioteca", "biblias", filename)
                        conn.execute("UPDATE bibles SET local_file = ? WHERE id = ?", (rel_lib, res["id"]))
                        conn.commit()
                        res["local_file"] = rel_lib
                    return self._send_json({"ok": True, "bible": res})
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 400)
                except Exception as exc:
                    return self._send_json({"error": f"No se pudo importar la Biblia: {exc}"}, 400)

            if path == "/api/bibles/apibible/config":
                try:
                    res = db_init.configure_apibible_key(
                        api_key=str(payload.get("api_key") or ""),
                        clear=bool(payload.get("clear")),
                    )
                    return self._send_json({"ok": True, **res})
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 400)
                except (urllib.error.URLError, TimeoutError, OSError):
                    return self._send_json({"error": "No se pudo conectar con API.Bible para validar tu clave."}, 503)
                except Exception as exc:
                    return self._send_json({"error": f"Error configurando API.Bible: {exc}"}, 500)

            if path == "/api/bibles/yvp/config":
                try:
                    res = db_init.configure_yvp_key(
                        app_key=str(payload.get("app_key") or payload.get("api_key") or ""),
                        clear=bool(payload.get("clear")),
                    )
                    return self._send_json({"ok": True, **res})
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 400)
                except (urllib.error.URLError, TimeoutError, OSError):
                    return self._send_json({"error": "No se pudo conectar con YouVersion Platform para validar tu App Key."}, 503)
                except Exception as exc:
                    return self._send_json({"error": f"Error configurando YouVersion Platform: {exc}"}, 500)

            if path == "/api/bibles/online/install":
                ref_id = (payload.get("ref_id") or "").strip()
                if not ref_id:
                    return self._send_json({"error": "Falta ref_id"}, 400)
                try:
                    res = db_init.install_online_bible(conn, ref_id)
                    return self._send_json({"ok": True, "bible": res})
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 400)
                except (urllib.error.URLError, TimeoutError, OSError):
                    return self._send_json(
                        {"error": "Sin conexión a internet o el proveedor bíblico no respondió a tiempo."},
                        503,
                    )
                except Exception as exc:
                    return self._send_json({"error": f"Error instalando Biblia en línea: {exc}"}, 500)

            if path == "/api/songbooks":
                name = (payload.get("name") or "").strip()
                if not name:
                    return self._send_json({"error": "Nombre requerido"}, 400)
                slug = re.sub(r"[^a-zA-Z0-9_\-]", "_", name) + ".json"
                cur = conn.execute(
                    "INSERT INTO songbooks(name, filename, created_at, is_visible) VALUES (?, ?, ?, 1)",
                    (name, slug, int(time.time())),
                )
                conn.commit()
                sid_new = cur.lastrowid
                return self._send_json({
                    "ok": True,
                    "id": sid_new,
                    "songbook": {"id": sid_new, "name": name, "is_visible": 1, "song_count": 0},
                })

            if re.match(r"^/api/songbooks/\d+/visibility$", path):
                sbid = int(path.split("/")[3])
                vis = 1 if bool(payload.get("is_visible")) else 0
                if vis == 0:
                    rem_vis = conn.execute("SELECT COUNT(*) FROM songbooks WHERE is_visible = 1 AND id != ?", (sbid,)).fetchone()[0]
                    if rem_vis < 1:
                        return self._send_json({"error": "Debe permanecer al menos un cancionero visible en la app"}, 400)
                conn.execute("UPDATE songbooks SET is_visible = ? WHERE id = ?", (vis, sbid))
                conn.commit()
                return self._send_json({"ok": True, "is_visible": vis})

            if path == "/api/songbooks/import":
                try:
                    if payload.get("library_file"):
                        lib_path = _resolve_library_file("songbooks", payload["library_file"])
                        filename = os.path.basename(lib_path)
                        with open(lib_path, "rb") as f:
                            raw_bytes = f.read()
                    else:
                        filename = os.path.basename(payload["filename"])
                        raw_bytes = base64.b64decode(payload["content_b64"])
                    parsed = db_init.parse_songbook_upload(raw_bytes, filename)
                    if payload.get("dry_run"):
                        return self._send_json({
                            "ok": True,
                            "preview": {
                                "suggested_name": parsed["suggested_name"],
                                "filename": parsed["filename"],
                                "total_parsed": parsed["total_parsed"],
                                "warnings": parsed["warnings"],
                                "sample": [s["title"] for s in parsed["songs"][:6]],
                            },
                        })
                    res = db_init.import_songbook_parsed(
                        conn,
                        parsed,
                        target_mode=(payload.get("target_mode") or "new").strip(),
                        target_songbook_id=int(payload.get("target_songbook_id") or 0),
                        new_name=(payload.get("new_name") or "").strip(),
                    )
                    return self._send_json({"ok": True, "result": res})
                except ValueError as exc:
                    return self._send_json({"error": str(exc)}, 400)
                except Exception as exc:
                    return self._send_json({"error": f"No se pudo importar el cancionero: {exc}"}, 400)

            if path == "/api/library/sync":
                bibles_rows = conn.execute("SELECT id FROM bibles ORDER BY id ASC").fetchall()
                sb_rows = conn.execute("SELECT id FROM songbooks ORDER BY id ASC").fetchall()
                b_saved = 0
                for r in bibles_rows:
                    if db_init.save_bible_library_backup(conn, r[0]):
                        b_saved += 1
                s_saved = 0
                for r in sb_rows:
                    if db_init.save_songbook_library_backup(conn, r[0]):
                        s_saved += 1
                return self._send_json({"ok": True, "bibles_synced": b_saved, "songbooks_synced": s_saved})

            if path == "/api/songs":
                sb_id = int(payload["songbook_id"])
                title = (payload.get("title") or "").strip()
                lyrics = (payload.get("lyrics") or "").strip()
                if not title or not lyrics:
                    return self._send_json({"error": "Título y letra son obligatorios"}, 400)
                tone = (payload.get("tone") or "").strip()
                style = str(payload.get("style") or "0")
                snorm = db_init.normalize_phrase(f"{title} {lyrics}")
                raw_meta = payload.get("stanza_meta")
                if raw_meta is None:
                    meta_str = ""
                elif isinstance(raw_meta, str):
                    meta_str = raw_meta
                else:
                    meta_str = json.dumps(raw_meta, ensure_ascii=False)
                cur = conn.execute(
                    "INSERT INTO songs(songbook_id, orig_id, title, tone, style, lyrics, updated_at, search_norm, stanza_meta) "
                    "VALUES (?, '', ?, ?, ?, ?, ?, ?, ?)",
                    (sb_id, title, tone, style, lyrics, int(time.time()), snorm, meta_str),
                )
                conn.commit()
                return self._send_json({"ok": True, "id": cur.lastrowid})

            if path == "/api/songs/spellcheck":
                title_val = str(payload.get("title") or "")
                lyrics_val = str(payload.get("lyrics") or "")
                return self._send_json(
                    song_spellchecker.analyze_song_spelling(title_val, lyrics_val, db_path=DB_PATH)
                )

            if path == "/api/outlines":
                title = (payload.get("title") or "").strip()
                preacher = (payload.get("preacher") or "").strip()
                content = (payload.get("content") or "").strip()
                if not title or not content:
                    return self._send_json({"error": "Título y contenido/puntos son obligatorios"}, 400)
                now_ts = int(time.time())
                cur = conn.execute(
                    "INSERT INTO outlines(title, preacher, content, updated_at) VALUES (?, ?, ?, ?)",
                    (title, preacher, content, now_ts),
                )
                conn.commit()
                oid = cur.lastrowid
                return self._send_json({
                    "ok": True,
                    "id": oid,
                    "outline": {"id": oid, "title": title, "preacher": preacher, "content": content, "updated_at": now_ts},
                })

            if path == "/api/outlines/parse":
                fname = os.path.basename(payload.get("filename") or "bosquejo.txt")
                b64 = payload.get("content_b64") or ""
                if not b64:
                    return self._send_json({"error": "Archivo vacío o inválido"}, 400)
                raw_bytes = base64.b64decode(b64)
                try:
                    proposal = outline_importer.parse_outline_document(fname, raw_bytes)
                    return self._send_json(proposal)
                except Exception as exc:
                    return self._send_json({"ok": False, "error": str(exc)}, 422)

            if path == "/api/favorites":
                song_id = int(payload["song_id"])
                row = conn.execute(
                    "SELECT s.title, sb.name FROM songs s JOIN songbooks sb ON sb.id = s.songbook_id WHERE s.id = ?",
                    (song_id,),
                ).fetchone()
                if not row:
                    return self._send_json({"error": "Canción no existe"}, 404)
                exists = conn.execute("SELECT id FROM favorites WHERE song_id = ?", (song_id,)).fetchone()
                if not exists:
                    max_ord = conn.execute("SELECT COALESCE(MAX(sort_order), 0) FROM favorites").fetchone()[0]
                    conn.execute(
                        "INSERT INTO favorites(song_id, title, songbook_name, sort_order) VALUES (?, ?, ?, ?)",
                        (song_id, row["title"], row["name"], int(max_ord) + 1),
                    )
                    conn.commit()
                return self._send_json({"ok": True})

            if path == "/api/favorites/reorder":
                ids = payload.get("ids") or []
                if not isinstance(ids, list):
                    return self._send_json({"error": "Lista de IDs inválida"}, 400)
                for idx, raw_fid in enumerate(ids, start=1):
                    try:
                        fid = int(raw_fid)
                    except (TypeError, ValueError):
                        continue
                    conn.execute("UPDATE favorites SET sort_order = ? WHERE id = ?", (idx, fid))
                conn.commit()
                return self._send_json({"ok": True, "count": len(ids)})

            if path == "/api/favorites/restore":
                song_ids = payload.get("song_ids") or []
                if not isinstance(song_ids, list):
                    return self._send_json({"error": "Lista de canciones inválida"}, 400)
                restored = 0
                for idx, raw_sid in enumerate(song_ids, start=1):
                    try:
                        sid = int(raw_sid)
                    except (TypeError, ValueError):
                        continue
                    row = conn.execute(
                        "SELECT s.title, sb.name FROM songs s JOIN songbooks sb ON sb.id = s.songbook_id WHERE s.id = ?",
                        (sid,),
                    ).fetchone()
                    if not row:
                        continue
                    exists = conn.execute("SELECT id FROM favorites WHERE song_id = ?", (sid,)).fetchone()
                    if not exists:
                        conn.execute(
                            "INSERT INTO favorites(song_id, title, songbook_name, sort_order) VALUES (?, ?, ?, ?)",
                            (sid, row["title"], row["name"], idx),
                        )
                        restored += 1
                conn.commit()
                return self._send_json({"ok": True, "restored": restored})

            if path == "/api/fondos/upload":
                target_kind = payload.get("target", "fondos")
                folder = os.path.basename(payload.get("folder") or "Favoritos")
                fname = os.path.basename(payload["filename"])
                data = base64.b64decode(payload["content_b64"])
                base_target = MEDIOS_DIR if target_kind == "medios" else FONDOS_DIR
                dest_dir = os.path.join(base_target, folder) if folder and folder != "General" else base_target
                os.makedirs(dest_dir, exist_ok=True)
                with open(os.path.join(dest_dir, fname), "wb") as f:
                    f.write(data)
                return self._send_json({"ok": True, "filename": fname})

            if path == "/api/fondos/save-url":
                img_url = (payload.get("url") or "").strip()
                if not re.match(r"^https?://", img_url, re.I):
                    return self._send_json({"error": "URL de imagen inválida"}, 400)
                title_hint = (payload.get("title") or "fondo_web").strip()
                slug = re.sub(r"[^a-zA-Z0-9_\-]", "_", title_hint).strip("_")[:42] or "fondo_web"
                req = urllib.request.Request(img_url, headers={"User-Agent": "ProyekMedIA/2.4.1 (local church projection tool)"})
                with urllib.request.urlopen(req, timeout=12) as resp:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    raw = resp.read()
                if len(raw) < 100 or not ctype.startswith("image/"):
                    return self._send_json({"error": "La URL no devolvió una imagen válida"}, 400)
                ext = ".png" if "png" in ctype else (".webp" if "webp" in ctype else ".jpg")
                fname = f"{slug}_{int(time.time()) % 100000}{ext}"
                dest_dir = os.path.join(FONDOS_DIR, "Internet")
                os.makedirs(dest_dir, exist_ok=True)
                with open(os.path.join(dest_dir, fname), "wb") as f:
                    f.write(raw)
                return self._send_json({"ok": True, "folder": "Internet", "filename": fname, "localUrl": f"/fondos/Internet/{urllib.parse.quote(fname)}"})

            if path == "/api/youtube/bg-links":
                raw_u = (payload.get("url") or payload.get("video_id") or "").strip()
                if not raw_u:
                    return self._send_json({"error": "Pega un enlace válido de YouTube"}, 400)
                stream_info = youtube_engine.resolve_youtube_stream(raw_u)
                vid = stream_info["id"]
                now_ts = int(time.time())
                existing = conn.execute("SELECT is_muted, local_url FROM yt_bg_links WHERE video_id = ?", (vid,)).fetchone()
                is_muted = int(existing["is_muted"]) if existing else 1
                if "is_muted" in payload:
                    is_muted = 1 if payload.get("is_muted") else 0
                local_url = str(existing["local_url"]) if existing else ""
                conn.execute(
                    """
                    INSERT INTO yt_bg_links(video_id, url, title, channel, thumb_url, duration_sec, local_url, is_muted, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(video_id) DO UPDATE SET
                        url = excluded.url,
                        title = excluded.title,
                        channel = excluded.channel,
                        thumb_url = excluded.thumb_url,
                        duration_sec = excluded.duration_sec,
                        is_muted = excluded.is_muted,
                        created_at = excluded.created_at
                    """,
                    (
                        vid,
                        stream_info["url"],
                        str(payload.get("title") or stream_info.get("title") or vid),
                        str(stream_info.get("channel") or ""),
                        str(stream_info.get("thumb_url") or ""),
                        int(stream_info.get("duration_sec") or 0),
                        local_url,
                        is_muted,
                        now_ts,
                    ),
                )
                conn.commit()
                row = dict(conn.execute("SELECT * FROM yt_bg_links WHERE video_id = ?", (vid,)).fetchone())
                return self._send_json({"ok": True, "item": row, "stream": stream_info})

            if path == "/api/youtube/bg-links/mute":
                vid = youtube_engine.parse_youtube_id(payload.get("video_id") or payload.get("url") or "")
                if not vid:
                    return self._send_json({"error": "ID de YouTube inválido"}, 400)
                is_muted = 1 if payload.get("is_muted", True) else 0
                conn.execute("UPDATE yt_bg_links SET is_muted = ? WHERE video_id = ?", (is_muted, vid))
                conn.commit()
                return self._send_json({"ok": True, "video_id": vid, "is_muted": bool(is_muted)})

            if path == "/api/youtube/save-bg":
                raw_u = (payload.get("url") or payload.get("video_id") or "").strip()
                title_hint = (payload.get("title") or "").strip()
                res = youtube_engine.download_youtube_to_fondos(raw_u, FONDOS_DIR, title_hint=title_hint)
                conn.execute("UPDATE yt_bg_links SET local_url = ? WHERE video_id = ?", (res["local_url"], res["id"]))
                conn.commit()
                media_manager.scan_unified_catalog(conn, DB_PATH, MEDIOS_DIR, FONDOS_DIR, trigger_bg_probe=False)
                return self._send_json(res)

            if path == "/api/presentaciones/upload":
                fname = os.path.basename(payload.get("filename") or "presentacion.pdf")
                raw_bytes = base64.b64decode(payload["content_b64"])
                deck = process_presentation_upload(fname, raw_bytes)
                return self._send_json({"ok": True, "deck": deck})

            if path == "/api/audio/host":
                if not isinstance(payload, dict):
                    return self._send_json({"error": "JSON inválido"}, 400)
                act = str(payload.get("action") or "").strip()
                if not act:
                    return self._send_json({"error": "Acción de audio requerida"}, 400)
                with STAGE_COND:
                    _ensure_stage_defaults_unlocked(conn)
                    HOST_AUDIO_STATE["commandSeq"] = int(HOST_AUDIO_STATE.get("commandSeq", 0)) + 1
                    cmd_seq = HOST_AUDIO_STATE["commandSeq"]
                    cmd_obj = {k: v for k, v in payload.items() if k != "token"}
                    cmd_obj["seq"] = cmd_seq
                    cmd_obj["action"] = act
                    cmd_obj["ts"] = time.time()
                    HOST_AUDIO_STATE["lastCommand"] = cmd_obj
                    STAGE_STATE["hostAudio"] = dict(HOST_AUDIO_STATE)
                    STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                    STAGE_COND.notify_all()
                cip = (self.client_address[0] if self.client_address else "") or "local"
                _log_sync_event("HOST_AUDIO", f"seq={cmd_seq} action={act}", {"ip": cip})
                return self._send_json({"ok": True, "commandSeq": cmd_seq, "hostAudio": dict(HOST_AUDIO_STATE)})

            if path == "/api/audio/host_report":
                if not self._is_loopback_client():
                    return self._send_json({"error": "Solo consola principal"}, 403)
                if not isinstance(payload, dict):
                    return self._send_json({"error": "JSON inválido"}, 400)
                with STAGE_COND:
                    _ensure_stage_defaults_unlocked(conn)
                    prev_yt = dict(HOST_AUDIO_STATE.get("yt") or {})
                    prev_tts = dict(HOST_AUDIO_STATE.get("tts") or {})
                    if isinstance(payload.get("yt"), dict):
                        HOST_AUDIO_STATE["yt"] = {**prev_yt, **payload["yt"], "updatedAt": time.time()}
                    if isinstance(payload.get("tts"), dict):
                        HOST_AUDIO_STATE["tts"] = {**prev_tts, **payload["tts"], "updatedAt": time.time()}
                    STAGE_STATE["hostAudio"] = dict(HOST_AUDIO_STATE)
                    sig_changed = (
                        prev_yt.get("id") != HOST_AUDIO_STATE["yt"].get("id")
                        or prev_yt.get("playing") != HOST_AUDIO_STATE["yt"].get("playing")
                        or prev_yt.get("loop") != HOST_AUDIO_STATE["yt"].get("loop")
                        or prev_tts.get("speaking") != HOST_AUDIO_STATE["tts"].get("speaking")
                        or prev_tts.get("verse") != HOST_AUDIO_STATE["tts"].get("verse")
                    )
                    if sig_changed:
                        STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                        STAGE_COND.notify_all()
                return self._send_json({"ok": True, "hostAudio": dict(HOST_AUDIO_STATE)})

            if path == "/api/live_state":
                with STAGE_COND:
                    prev_seq = int(STAGE_STATE.get("_seq", 0))
                    prev_ctx = STAGE_STATE.get("ctx")
                    STAGE_STATE.clear()
                    if isinstance(payload, dict):
                        STAGE_STATE.update(payload)
                    if "ctx" not in STAGE_STATE and isinstance(prev_ctx, dict):
                        STAGE_STATE["ctx"] = prev_ctx
                    STAGE_STATE["hostAudio"] = dict(HOST_AUDIO_STATE)
                    STAGE_STATE.setdefault("_lastActor", "desktop")
                    req_seq = int(STAGE_STATE.get("_seq") or 0)
                    STAGE_STATE["_seq"] = max(prev_seq + 1, req_seq)
                    STAGE_COND.notify_all()
                    seq = STAGE_STATE["_seq"]
                    ref_s = str(STAGE_STATE.get("ref") or "")[:40]
                    t_mode = str(STAGE_STATE.get("timerMode") or "off")
                    t_target = str(STAGE_STATE.get("timerTarget") or "visor")
                    obs_p = str((STAGE_STATE.get("obsConfig") or {}).get("preset") or "")
                cip = (self.client_address[0] if self.client_address else "") or "local"
                _log_sync_event(
                    "SYNC",
                    f"seq={seq} actor={STAGE_STATE.get('_lastActor')} ref={ref_s or '-'} timer={t_mode} target={t_target} obs={obs_p}",
                    {"ip": cip},
                )
                return self._send_json({"ok": True, "_seq": seq})

            if path == "/api/live_state/patch":
                if not isinstance(payload, dict):
                    return self._send_json({"error": "JSON inválido"}, 400)
                with STAGE_COND:
                    _ensure_stage_defaults_unlocked(conn)
                    patch_ctx = payload.get("ctx")
                    merged = {k: v for k, v in payload.items() if k not in ("ctx", "_seq")}
                    STAGE_STATE.update(merged)
                    if isinstance(patch_ctx, dict):
                        cur_ctx = dict(STAGE_STATE.get("ctx") or {})
                        cur_ctx.update(patch_ctx)
                        STAGE_STATE["ctx"] = cur_ctx
                    STAGE_STATE["_lastActor"] = str(payload.get("_lastActor") or "remote")
                    if "_bootId" not in payload:
                        STAGE_STATE["_bootId"] = STAGE_STATE["_lastActor"]
                    STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                    STAGE_COND.notify_all()
                    seq = STAGE_STATE["_seq"]
                    snap = dict(STAGE_STATE)
                return self._send_json({"ok": True, "_seq": seq, "state": snap})

            if path == "/api/remote/step":
                direction = int(payload.get("dir") or 0)
                if direction not in (-1, 1):
                    return self._send_json({"error": "dir debe ser -1 o 1"}, 400)
                ok, err_msg = _step_stage_context(conn, direction)
                if not ok:
                    return self._send_json({"ok": False, "error": err_msg}, 400)
                with STAGE_COND:
                    snap = dict(STAGE_STATE)
                return self._send_json({"ok": True, "_seq": snap.get("_seq", 0), "state": snap})

            if path == "/api/tts/config":
                allowed_keys = {
                    "tts_enabled",
                    "tts_voice_preset",
                    "tts_announce_ref",
                    "tts_speed",
                    "tts_volume",
                }
                items = []
                for k, v in payload.items():
                    ks = str(k)
                    if ks not in allowed_keys:
                        continue
                    vs = "" if v is None else str(v).strip()
                    items.append((ks, vs))
                if items:
                    conn.executemany("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", items)
                    conn.commit()
                return self._send_json(tts_engine.build_public_tts_config(conn, audio_dir=db_init.TTS_AUDIO_DIR))

            if path == "/api/tts/sample":
                sample_text = (payload.get("text") or "En el principio era el Verbo, y el Verbo era con Dios.").strip()
                overrides = {
                    k: payload.get(k)
                    for k in ("tts_voice_preset", "tts_speed", "tts_volume")
                    if k in payload
                }
                overrides["tts_announce_ref"] = "0"
                try:
                    res = tts_engine.synthesize_or_get_cached_verse(
                        conn=conn,
                        audio_dir=db_init.TTS_AUDIO_DIR,
                        text=sample_text,
                        source_ref="sample",
                        book_id=0,
                        book_name="Juan",
                        chapter=1,
                        verse=1,
                        overrides=overrides,
                    )
                    return self._send_json({"ok": True, **res})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 502)

            if path in ("/api/tts/verse", "/api/tts/prefetch"):
                text = (payload.get("text") or "").strip()
                if not text:
                    return self._send_json({"error": "Texto del versículo requerido"}, 400)
                source_ref = (payload.get("source_ref") or "").strip()
                book_name = (payload.get("book_name") or "").strip()
                try:
                    book_id = int(payload.get("book_id") or 0)
                    chapter = int(payload.get("chapter") or 0)
                    verse = int(payload.get("verse") or 0)
                except ValueError:
                    return self._send_json({"error": "Parámetros de cita inválidos"}, 400)
                overrides = {}
                if "announce_ref" in payload:
                    overrides["tts_announce_ref"] = "1" if payload["announce_ref"] else "0"
                try:
                    res = tts_engine.synthesize_or_get_cached_verse(
                        conn=conn,
                        audio_dir=db_init.TTS_AUDIO_DIR,
                        text=text,
                        source_ref=source_ref,
                        book_id=book_id,
                        book_name=book_name,
                        chapter=chapter,
                        verse=verse,
                        overrides=overrides or None,
                    )
                    return self._send_json({"ok": True, **res})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 502)

            if path == "/api/tts/chapter/prepare":
                source_ref = (payload.get("source_ref") or "").strip()
                book_name = (payload.get("book_name") or "").strip()
                try:
                    book_id = int(payload.get("book_id") or 0)
                    chapter = int(payload.get("chapter") or 0)
                except ValueError:
                    return self._send_json({"error": "Libro y capítulo inválidos"}, 400)
                if not book_id or not chapter:
                    return self._send_json({"error": "Libro y capítulo requeridos"}, 400)
                verses = payload.get("verses")
                if not isinstance(verses, list) or not verses:
                    if source_ref.startswith("local:"):
                        try:
                            bid_local = int(source_ref.split(":", 1)[1])
                        except ValueError:
                            bid_local = 0
                        if bid_local:
                            rows = conn.execute(
                                "SELECT verse, text FROM bible_verses WHERE bible_id = ? AND book_id = ? AND chapter = ? ORDER BY verse ASC",
                                (bid_local, book_id, chapter),
                            ).fetchall()
                            verses = [{"verse": r["verse"], "text": r["text"]} for r in rows]
                    elif source_ref:
                        row = conn.execute(
                            "SELECT verses_json FROM online_bible_cache WHERE source_ref = ? AND book_id = ? AND chapter = ?",
                            (source_ref.replace("online:", "", 1), book_id, chapter),
                        ).fetchone()
                        if row:
                            try:
                                verses = json.loads(row["verses_json"])
                            except Exception:
                                verses = []
                if not isinstance(verses, list) or not verses:
                    return self._send_json({"error": "No hay versículos disponibles para preparar este capítulo"}, 400)
                if not source_ref:
                    source_ref = "unknown"
                mode = str(payload.get("mode") or "all").strip().lower()
                job = TTS_PREP_MANAGER.start(
                    db_path=DB_PATH,
                    audio_dir=db_init.TTS_AUDIO_DIR,
                    source_ref=source_ref,
                    book_id=book_id,
                    book_name=book_name,
                    chapter=chapter,
                    verses=verses,
                    mode=mode,
                )
                return self._send_json({"ok": True, "job": job})

            if path == "/api/tts/chapter/cancel":
                return self._send_json({"ok": True, "job": TTS_PREP_MANAGER.cancel()})

            if path == "/api/media/pick-folder":
                res = media_manager.pick_folder_native()
                if res.get("path") and not res.get("cancelled") and payload.get("auto_add", True):
                    added = media_manager.add_external_dir(conn, res["path"])
                    res["dirs"] = added["dirs"]
                try:
                    platform_utils.focus_app_window(self.server_port, role="console")
                except Exception:
                    pass
                return self._send_json(res)

            if path == "/api/audio/local/pick-folder":
                res = media_manager.pick_folder_native()
                if res.get("path") and not res.get("cancelled") and payload.get("auto_add", True):
                    added = media_manager.add_audio_external_dir(conn, res["path"])
                    res["dirs"] = added["dirs"]
                try:
                    platform_utils.focus_app_window(self.server_port, role="console")
                except Exception:
                    pass
                return self._send_json(res)

            if path == "/api/audio/local/pick-files":
                res = media_manager.pick_audio_files_native()
                imported: list = []
                if res.get("paths") and not res.get("cancelled"):
                    imported = media_manager.import_audio_files_into_local(AUDIO_LOCAL_DIR, res["paths"])
                res["imported"] = imported
                res["imported_count"] = len(imported)
                try:
                    platform_utils.focus_app_window(self.server_port, role="console")
                except Exception:
                    pass
                return self._send_json(res)

            if path == "/api/audio/local/source":
                try:
                    added = media_manager.add_audio_external_dir(conn, payload.get("path") or "")
                    return self._send_json({"ok": True, **added})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/audio/local/prepare":
                try:
                    sid = str(payload.get("source_id") or "").strip()
                    rel = str(payload.get("rel_path") or "").strip()
                    prep = media_manager.prepare_local_audio_playback(
                        conn,
                        AUDIO_LOCAL_DIR,
                        db_init.AUDIO_CACHE_DIR,
                        sid,
                        rel,
                    )
                    return self._send_json(prep)
                except RuntimeError as exc:
                    return self._send_json({"error": str(exc)}, 422)
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/media/source":
                try:
                    added = media_manager.add_external_dir(conn, payload.get("path") or "")
                    return self._send_json({"ok": True, **added})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/media/folder":
                try:
                    sid = (payload.get("source_id") or "").strip()
                    if payload.get("preset") == "recommended":
                        res = media_manager.create_recommended_folders(conn, MEDIOS_DIR, FONDOS_DIR, source_id=sid)
                    else:
                        res = media_manager.create_folder(conn, MEDIOS_DIR, FONDOS_DIR, sid, payload.get("folder") or "")
                    return self._send_json(res)
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/media/move":
                try:
                    res = media_manager.move_media_items(
                        conn,
                        MEDIOS_DIR,
                        FONDOS_DIR,
                        payload.get("items") or [],
                        payload.get("dest_source_id") or "",
                        payload.get("dest_folder") or "",
                    )
                    return self._send_json(res)
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/media/convert":
                try:
                    job = MEDIA_CONVERT_MANAGER.start(
                        DB_PATH,
                        MEDIOS_DIR,
                        FONDOS_DIR,
                        payload.get("items") or [],
                        keep_original=bool(payload.get("keep_original", False)),
                    )
                    return self._send_json({"ok": True, "job": job})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/auth/pair/reject":
                if not self._is_loopback_client():
                    return self._send_json({"error": "Solo disponible desde la Computadora Principal"}, 403)
                PAIR_MANAGER.reject(str(payload.get("pair_id") or "").strip())
                return self._send_json({"ok": True})

            if path == "/api/auth/letrador/rotate":
                if not self._is_loopback_client():
                    return self._send_json({"error": "Solo disponible desde la Computadora Principal"}, 403)
                new_tok = secrets.token_hex(16)
                app_config.save_config({"letrador_token": new_tok})
                ProyekMediaHandler.letrador_token = new_tok
                return self._send_json({"ok": True})

            if path == "/api/network/lan":
                if not self._is_loopback_client():
                    return self._send_json({"error": "Solo el operador en la Computadora Principal puede cambiar el modo LAN"}, 403)
                want_on = bool(payload.get("enabled"))
                try:
                    if want_on:
                        st = LAN_MANAGER.start(self.server_port, persist=True)
                    else:
                        st = LAN_MANAGER.stop(self.server_port, persist=True)
                    return self._send_json({"ok": True, **self._enrich_lan_status(st, True)})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/feedback":
                lan_active = bool(self.lan_mode or LAN_MANAGER.is_enabled())
                tts_ready = bool(
                    tts_engine.build_public_tts_config(conn).get("capabilities", {}).get("pocket_ready", False)
                )
                try:
                    res = feedback_manager.create_and_send_report(
                        conn,
                        payload,
                        app_version=SERVER_APP_VERSION,
                        lan_enabled=lan_active,
                        tts_available=tts_ready,
                    )
                    return self._send_json(res)
                except ValueError as exc:
                    return self._send_json({"ok": False, "error": str(exc)}, 400)
                except Exception as exc:
                    app_logger.log_error("feedback", "Error procesando reporte de feedback", exc=exc)
                    return self._send_json({"ok": False, "error": str(exc)}, 500)

            if path == "/api/feedback/retry":
                try:
                    rid = payload.get("id")
                    res = feedback_manager.retry_reports(conn, int(rid) if rid else None)
                    return self._send_json(res)
                except ValueError as exc:
                    return self._send_json({"ok": False, "error": str(exc)}, 400)

            if path == "/api/feedback/config":
                if not self._is_loopback_client():
                    return self._send_json({"error": "Solo disponible desde el equipo local"}, 403)
                try:
                    saved = feedback_manager.save_feedback_settings(
                        webhook_url=str(payload.get("webhook_url") or ""),
                        token=str(payload.get("token")) if "token" in payload else None,
                        email_to=str(payload.get("email_to")) if "email_to" in payload else None,
                    )
                    return self._send_json({
                        "ok": True,
                        "webhook_configured": bool(saved["webhook_url"]),
                    })
                except ValueError as exc:
                    return self._send_json({"ok": False, "error": str(exc)}, 400)

            return self._send_json({"error": "Ruta POST no encontrada"}, 404)
        finally:
            conn.close()

    def do_PUT(self):
        if not self._require_lan_auth():
            return
        path = self.path.split("?", 1)[0]
        payload = self._safe_read_json()
        if payload is None:
            return
        conn = get_conn()
        try:
            if re.match(r"^/api/songs/\d+/meta$", path):
                sid = int(path.split("/")[3])
                raw_meta = payload.get("stanza_meta")
                if raw_meta is None:
                    meta_str = ""
                elif isinstance(raw_meta, str):
                    meta_str = raw_meta
                else:
                    meta_str = json.dumps(raw_meta, ensure_ascii=False)
                conn.execute("UPDATE songs SET stanza_meta = ?, updated_at = ? WHERE id = ?", (meta_str, int(time.time()), sid))
                conn.commit()
                return self._send_json({"ok": True, "stanza_meta": meta_str})

            if re.match(r"^/api/songs/\d+$", path):
                sid = int(path.rsplit("/", 1)[1])
                title = (payload.get("title") or "").strip()
                lyrics = (payload.get("lyrics") or "").strip()
                if not title or not lyrics:
                    return self._send_json({"error": "Título y letra requeridos"}, 400)
                tone = (payload.get("tone") or "").strip()
                style = str(payload.get("style") or "0")
                sb_id = payload.get("songbook_id")
                snorm = db_init.normalize_phrase(f"{title} {lyrics}")
                has_meta = "stanza_meta" in payload
                raw_meta = payload.get("stanza_meta") if has_meta else None
                meta_str = ("" if raw_meta is None else (raw_meta if isinstance(raw_meta, str) else json.dumps(raw_meta, ensure_ascii=False))) if has_meta else None
                if sb_id and has_meta:
                    conn.execute(
                        "UPDATE songs SET songbook_id=?, title=?, tone=?, style=?, lyrics=?, search_norm=?, stanza_meta=?, updated_at=? WHERE id=?",
                        (int(sb_id), title, tone, style, lyrics, snorm, meta_str, int(time.time()), sid),
                    )
                elif sb_id:
                    conn.execute(
                        "UPDATE songs SET songbook_id=?, title=?, tone=?, style=?, lyrics=?, search_norm=?, updated_at=? WHERE id=?",
                        (int(sb_id), title, tone, style, lyrics, snorm, int(time.time()), sid),
                    )
                elif has_meta:
                    conn.execute(
                        "UPDATE songs SET title=?, tone=?, style=?, lyrics=?, search_norm=?, stanza_meta=?, updated_at=? WHERE id=?",
                        (title, tone, style, lyrics, snorm, meta_str, int(time.time()), sid),
                    )
                else:
                    conn.execute(
                        "UPDATE songs SET title=?, tone=?, style=?, lyrics=?, search_norm=?, updated_at=? WHERE id=?",
                        (title, tone, style, lyrics, snorm, int(time.time()), sid),
                    )
                conn.commit()
                return self._send_json({"ok": True})

            if path == "/api/settings":
                ignored_keys = {
                    "tts_gemini_api_key",
                    "tts_gemini_key_configured",
                    "tts_gemini_key_source",
                    "tts_gemini_key_hint",
                    "tts_gemini_model",
                    "tts_edge_voice",
                    "tts_custom_voice_id",
                    "tts_style_prompt",
                    "tts_fallback_edge",
                }
                items = []
                for k, v in payload.items():
                    ks = str(k)
                    if ks in ignored_keys:
                        continue
                    vs = "" if v is None else str(v)
                    items.append((ks, vs))
                if items:
                    conn.executemany("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", items)
                    conn.commit()
                if "obs_config" in payload and payload["obs_config"]:
                    try:
                        parsed_obs = json.loads(str(payload["obs_config"]))
                        if isinstance(parsed_obs, dict):
                            with STAGE_COND:
                                STAGE_STATE["obsConfig"] = parsed_obs
                                STAGE_STATE["_seq"] = int(STAGE_STATE.get("_seq", 0)) + 1
                                STAGE_COND.notify_all()
                            _log_sync_event("OBS", f"obs_config guardado (preset={parsed_obs.get('preset')}, mirror={parsed_obs.get('mirror')})")
                    except Exception:
                        pass
                return self._send_json({"ok": True})

            if re.match(r"^/api/outlines/\d+$", path):
                oid = int(path.rsplit("/", 1)[1])
                title = (payload.get("title") or "").strip()
                preacher = (payload.get("preacher") or "").strip()
                content = (payload.get("content") or "").strip()
                if not title or not content:
                    return self._send_json({"error": "Título y contenido/puntos son obligatorios"}, 400)
                now_ts = int(time.time())
                conn.execute(
                    "UPDATE outlines SET title=?, preacher=?, content=?, updated_at=? WHERE id=?",
                    (title, preacher, content, now_ts, oid),
                )
                conn.commit()
                return self._send_json({
                    "ok": True,
                    "outline": {"id": oid, "title": title, "preacher": preacher, "content": content, "updated_at": now_ts},
                })

            return self._send_json({"error": "Ruta PUT no encontrada"}, 404)
        finally:
            conn.close()

    def do_DELETE(self):
        if not self._require_lan_auth():
            return
        path = self.path.split("?", 1)[0]
        conn = get_conn()
        try:
            if re.match(r"^/api/songs/\d+$", path):
                sid = int(path.rsplit("/", 1)[1])
                conn.execute("DELETE FROM favorites WHERE song_id = ?", (sid,))
                conn.execute("DELETE FROM songs WHERE id = ?", (sid,))
                conn.commit()
                return self._send_json({"ok": True})

            if re.match(r"^/api/outlines/\d+$", path):
                oid = int(path.rsplit("/", 1)[1])
                conn.execute("DELETE FROM outlines WHERE id = ?", (oid,))
                conn.commit()
                return self._send_json({"ok": True})

            if path == "/api/favorites":
                prev_rows = conn.execute(
                    "SELECT song_id FROM favorites ORDER BY sort_order ASC, id ASC"
                ).fetchall()
                removed_song_ids = [int(r["song_id"]) for r in prev_rows if r["song_id"] is not None]
                conn.execute("DELETE FROM favorites")
                conn.commit()
                return self._send_json({"ok": True, "removed_song_ids": removed_song_ids})

            if re.match(r"^/api/favorites/\d+$", path):
                fid = int(path.rsplit("/", 1)[1])
                conn.execute("DELETE FROM favorites WHERE id = ?", (fid,))
                conn.commit()
                return self._send_json({"ok": True})

            if re.match(r"^/api/presentaciones/[a-zA-Z0-9_\-]+$", path):
                did = path.rsplit("/", 1)[1]
                target = os.path.abspath(os.path.join(PRES_DIR, did))
                if platform_utils.safe_is_subpath(PRES_DIR, target) and os.path.isdir(target):
                    shutil.rmtree(target)
                return self._send_json({"ok": True})

            if re.match(r"^/api/bibles/\d+$", path):
                bid = int(path.rsplit("/", 1)[1])
                total = conn.execute("SELECT COUNT(*) FROM bibles WHERE id != ?", (bid,)).fetchone()[0]
                if total < 1:
                    return self._send_json({"error": "Debe permanecer al menos una Biblia en la base de datos"}, 400)
                vis_rem = conn.execute("SELECT COUNT(*) FROM bibles WHERE is_visible = 1 AND id != ?", (bid,)).fetchone()[0]
                if vis_rem < 1:
                    return self._send_json({"error": "Debe permanecer al menos una Biblia visible activa"}, 400)
                db_init.save_bible_library_backup(conn, bid)
                conn.execute("DELETE FROM bibles WHERE id = ?", (bid,))
                has_def = conn.execute("SELECT COUNT(*) FROM bibles WHERE is_default = 1 AND is_visible = 1").fetchone()[0]
                if not has_def:
                    first = conn.execute("SELECT id FROM bibles WHERE is_visible = 1 ORDER BY id ASC LIMIT 1").fetchone()
                    if first:
                        conn.execute("UPDATE bibles SET is_default = 0")
                        conn.execute("UPDATE bibles SET is_default = 1 WHERE id = ?", (first[0],))
                conn.commit()
                return self._send_json({"ok": True})

            if path == "/api/bibles/online/cached":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                del_all = qs.get("all", ["0"])[0] in ("1", "true")
                source_ref = (qs.get("source_ref", [""])[0] or "").strip()
                try:
                    book_id = int(qs.get("book_id", ["0"])[0] or 0)
                    chapter = int(qs.get("chapter", ["0"])[0] or 0)
                except ValueError:
                    book_id, chapter = 0, 0
                deleted = db_init.delete_online_bible_cache(
                    conn,
                    source_ref=source_ref,
                    book_id=book_id,
                    chapter=chapter,
                    delete_all=del_all,
                )
                return self._send_json({"ok": True, "deleted": deleted})

            if re.match(r"^/api/songbooks/\d+$", path):
                sbid = int(path.rsplit("/", 1)[1])
                total = conn.execute("SELECT COUNT(*) FROM songbooks WHERE id != ?", (sbid,)).fetchone()[0]
                if total < 1:
                    return self._send_json({"error": "Debe permanecer al menos un cancionero en la base de datos"}, 400)
                vis_rem = conn.execute("SELECT COUNT(*) FROM songbooks WHERE is_visible = 1 AND id != ?", (sbid,)).fetchone()[0]
                if vis_rem < 1:
                    return self._send_json({"error": "Debe permanecer al menos un cancionero visible activo"}, 400)
                db_init.save_songbook_library_backup(conn, sbid)
                conn.execute("DELETE FROM songs WHERE songbook_id = ?", (sbid,))
                conn.execute("DELETE FROM favorites WHERE song_id NOT IN (SELECT id FROM songs)")
                conn.execute("DELETE FROM songbooks WHERE id = ?", (sbid,))
                conn.commit()
                return self._send_json({"ok": True})

            if path == "/api/tts/cache":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                source_ref = (qs.get("source_ref", [""])[0] or "").strip()
                try:
                    book_id = int(qs.get("book_id", ["0"])[0] or 0)
                    chapter = int(qs.get("chapter", ["0"])[0] or 0)
                except ValueError:
                    book_id, chapter = 0, 0
                removed = tts_engine.clear_tts_cache(conn, db_init.TTS_AUDIO_DIR, source_ref, book_id, chapter)
                return self._send_json({"ok": True, "removed": removed})

            if path == "/api/media/source":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                target_path = (qs.get("path", [""])[0] or "").strip()
                res = media_manager.remove_external_dir(conn, target_path)
                return self._send_json({"ok": True, **res})

            if path == "/api/audio/local/source":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                target_path = (qs.get("path", [""])[0] or "").strip()
                res = media_manager.remove_audio_external_dir(conn, target_path)
                return self._send_json({"ok": True, **res})

            if path == "/api/audio/local/item":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                sid = (qs.get("source", ["audio_local"])[0] or "audio_local").strip()
                rel = (qs.get("rel", [""])[0] or "").strip()
                try:
                    res = media_manager.delete_local_audio_item(conn, AUDIO_LOCAL_DIR, sid, rel)
                    return self._send_json(res)
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if path == "/api/audio/local/clear":
                res = media_manager.clear_added_local_audio(AUDIO_LOCAL_DIR, db_init.AUDIO_CACHE_DIR)
                return self._send_json(res)

            if path == "/api/media/item":
                qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                sid = (qs.get("source", [""])[0] or "").strip()
                rel = (qs.get("rel", [""])[0] or "").strip()
                try:
                    _, _, abs_p = media_manager.resolve_safe_path(conn, MEDIOS_DIR, FONDOS_DIR, sid, rel)
                    if os.path.isfile(abs_p):
                        os.remove(abs_p)
                        conn.execute("DELETE FROM media_probe_cache WHERE file_path = ?", (abs_p,))
                        conn.commit()
                    return self._send_json({"ok": True})
                except Exception as exc:
                    return self._send_json({"error": str(exc)}, 400)

            if re.match(r"^/api/feedback/reports/\d+$", path):
                rid = int(path.rsplit("/", 1)[1])
                deleted = feedback_manager.delete_report(conn, rid)
                return self._send_json({"ok": True, "deleted": deleted})

            if path.startswith("/api/youtube/bg-links/"):
                vid = youtube_engine.parse_youtube_id(path.rsplit("/", 1)[1])
                if not vid:
                    return self._send_json({"error": "ID inválido"}, 400)
                conn.execute("DELETE FROM yt_bg_links WHERE video_id = ?", (vid,))
                conn.commit()
                return self._send_json({"ok": True, "deleted": vid})

            return self._send_json({"error": "Ruta DELETE no encontrada"}, 404)
        finally:
            conn.close()

    def log_message(self, format, *args):
        pass


class ProyekMediaHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128
    allow_reuse_address = True
    daemon_threads = True
    is_lan_listener = False

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, BrokenPipeError, TimeoutError)):
            return
        app_logger.log_error("http", f"Error HTTP atendiendo {client_address}", exc=exc)
        super().handle_error(request, client_address)


class LanNetworkManager:
    """Administra en vivo los sockets HTTP en la red local (LAN) sin reiniciar localhost."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._servers: list[tuple[ProyekMediaHTTPServer, threading.Thread]] = []
        self._ips: list[str] = []
        self.cli_forced = False
        self.enabled = False

    def is_enabled(self) -> bool:
        with self._lock:
            return bool(self.enabled or self.cli_forced)

    def _sync_listeners_unlocked(self, port: int) -> None:
        """Sincroniza en vivo los sockets HTTP con las IPs actuales (maneja cambios de WiFi / iPhone USB sin reiniciar)."""
        current_ips = get_lan_ips()
        if self.cli_forced:
            self._ips = current_ips
            return
        existing: dict[str, tuple[ProyekMediaHTTPServer, threading.Thread]] = {}
        for idx, ip in enumerate(self._ips):
            if idx < len(self._servers):
                existing[ip] = self._servers[idx]

        # Cerrar sockets cuyas IPs ya no existen
        for old_ip, (srv, _) in list(existing.items()):
            if old_ip not in current_ips:
                try:
                    srv.shutdown()
                    srv.server_close()
                except Exception:
                    pass
                existing.pop(old_ip, None)

        new_servers: list[tuple[ProyekMediaHTTPServer, threading.Thread]] = []
        new_ips: list[str] = []
        for ip in current_ips:
            if ip in existing:
                new_servers.append(existing[ip])
                new_ips.append(ip)
            else:
                try:
                    srv = ProyekMediaHTTPServer((ip, port), ProyekMediaHandler)
                    srv.is_lan_listener = True
                    th = threading.Thread(target=srv.serve_forever, daemon=True, name=f"lan-http-{ip}")
                    th.start()
                    new_servers.append((srv, th))
                    new_ips.append(ip)
                except OSError:
                    pass
        if new_servers:
            self._servers = new_servers
            self._ips = new_ips

    def start(self, port: int, persist: bool = True) -> dict:
        with self._lock:
            if self.cli_forced:
                self.enabled = True
                self._ips = get_lan_ips()
                return self._status_unlocked(port)
            if self.enabled and self._servers:
                self._sync_listeners_unlocked(port)
                return self._status_unlocked(port)
            ips = get_lan_ips()
            if not ips:
                raise RuntimeError("No se detectó una red WiFi o Ethernet activa en este equipo.")
            started: list[tuple[ProyekMediaHTTPServer, threading.Thread]] = []
            bound_ips: list[str] = []
            last_err: Exception | None = None
            for ip in ips:
                try:
                    srv = ProyekMediaHTTPServer((ip, port), ProyekMediaHandler)
                    srv.is_lan_listener = True
                    th = threading.Thread(target=srv.serve_forever, daemon=True, name=f"lan-http-{ip}")
                    th.start()
                    started.append((srv, th))
                    bound_ips.append(ip)
                except OSError as exc:
                    last_err = exc
            if not started:
                raise RuntimeError(f"No se pudo abrir el puerto {port} en la red local: {last_err}")
            self._servers = started
            self._ips = bound_ips
            self.enabled = True
            if persist:
                app_config.save_config({"lan_enabled": True})
            return self._status_unlocked(port)

    def stop(self, port: int, persist: bool = True) -> dict:
        with self._lock:
            if self.cli_forced:
                raise RuntimeError("El modo LAN se inició desde consola (--lan). Reinicia normal para desactivarlo.")
            for srv, _ in self._servers:
                try:
                    srv.shutdown()
                    srv.server_close()
                except Exception:
                    pass
            self._servers = []
            self._ips = []
            self.enabled = False
            if persist:
                app_config.save_config({"lan_enabled": False})
            return self._status_unlocked(port)

    def shutdown_quiet(self) -> None:
        with self._lock:
            for srv, _ in self._servers:
                try:
                    srv.shutdown()
                    srv.server_close()
                except Exception:
                    pass
            self._servers = []
            self.enabled = False

    def _status_unlocked(self, port: int) -> dict:
        if self.enabled:
            self._sync_listeners_unlocked(port)
        ips = list(self._ips) if (self.enabled and self._ips) else get_lan_ips()
        return {
            "enabled": bool(self.enabled or self.cli_forced),
            "cli_forced": bool(self.cli_forced),
            "port": int(port),
            "ips": ips,
            "urls": {
                "mando": [f"http://{ip}:{port}/mando" for ip in ips],
                "letrador": [f"http://{ip}:{port}/letrador" for ip in ips],
                "obs": [f"http://{ip}:{port}/obs" for ip in ips],
                "visor": [f"http://{ip}:{port}/visor" for ip in ips],
                "controller": [f"http://{ip}:{port}/#" for ip in ips],
            },
        }

    def status(self, port: int) -> dict:
        with self._lock:
            return self._status_unlocked(port)


LAN_MANAGER = LanNetworkManager()


if __name__ == "__main__":
    app_logger.init_logging("server")
    parser = argparse.ArgumentParser(description="Servidor unificado ProyekMedIA")
    parser.add_argument("legacy_port", nargs="?", type=int, help="Puerto opcional (compatibilidad posicional)")
    parser.add_argument("--port", type=int, default=None, help="Puerto HTTP (por defecto 8888 o config.json)")
    parser.add_argument("--host", type=str, default=None, help="Host de enlace (por defecto 127.0.0.1)")
    parser.add_argument("--lan", action="store_true", help="Expone el servidor en toda la red local (0.0.0.0) exigiendo token en mutaciones")
    parser.add_argument("--auto-port", action="store_true", help="Si el puerto preferido está ocupado, elige automáticamente el siguiente libre")
    args = parser.parse_args()

    if not os.path.exists(DB_PATH):
        db_init.migrate()
    else:
        _c = get_conn()
        try:
            db_init.init_schema(_c)
            _c.commit()
        finally:
            _c.close()

    # Seguro de arranque silencioso en cabina: Voz bíblica TTS inicia apagada salvo override explícito
    if os.environ.get("PROYEKMEDIA_KEEP_TTS_ON_BOOT") != "1":
        _c_tts = get_conn()
        try:
            _c_tts.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_enabled', '0')")
            _c_tts.commit()
        finally:
            _c_tts.close()

    port = args.port or args.legacy_port or int(os.environ.get("PROYEKMEDIA_PORT") or DEFAULT_PORT)
    lan_mode = bool(args.lan or os.environ.get("PROYEKMEDIA_LAN") == "1" or str(_APP_CFG.get("host") or "").strip() == "0.0.0.0")
    bind_host = "0.0.0.0" if lan_mode else (args.host or str(_APP_CFG.get("host") or "127.0.0.1"))
    if args.auto_port or os.environ.get("PROYEKMEDIA_AUTO_PORT") == "1":
        port = platform_utils.find_available_port(port, host=bind_host)
    lan_token = ensure_lan_token(_APP_CFG)
    letrador_token = ensure_letrador_token(_APP_CFG)

    ProyekMediaHandler.server_port = port
    ProyekMediaHandler.lan_mode = lan_mode
    ProyekMediaHandler.lan_token = lan_token
    ProyekMediaHandler.letrador_token = letrador_token

    if lan_mode:
        LAN_MANAGER.cli_forced = True
        LAN_MANAGER.enabled = True
        LAN_MANAGER._ips = get_lan_ips()

    server = ProyekMediaHTTPServer((bind_host, port), ProyekMediaHandler)
    print(f"ProyekMedIA corriendo en http://localhost:{port}/# (bind={bind_host})", flush=True)

    if not lan_mode and bool(_APP_CFG.get("lan_enabled")) and not os.environ.get("PROYEKMEDIA_DB_PATH"):
        def _start_lan_bg() -> None:
            try:
                st_auto = LAN_MANAGER.start(port, persist=False)
                for ip in st_auto["ips"]:
                    print(f"  [LAN activo desde config] Letrador: http://{ip}:{port}/letrador | Token: {lan_token}", flush=True)
            except Exception as exc:
                print(f"  [LAN aviso] No se pudo activar automáticamente al arrancar: {exc}", flush=True)
        threading.Thread(target=_start_lan_bg, daemon=True).start()

    if lan_mode:
        ips = get_lan_ips()
        for ip in ips:
            print(f"  [LAN] Controlador: http://{ip}:{port}/#", flush=True)
            print(f"  [LAN] Visor:       http://{ip}:{port}/visor", flush=True)
            print(f"  [LAN] Letrador:    http://{ip}:{port}/letrador", flush=True)
        print(f"  [LAN] Token requerido para cambios remotos: {lan_token}", flush=True)
    server.serve_forever()
