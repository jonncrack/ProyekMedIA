#!/usr/bin/env python3
"""Inicializa, migra e importa/exporta datos limpios hacia SQLite (proyekmedia.db) para ProyekMedIA."""
import csv
import html
import io
import json
import os
import re
import sqlite3
import subprocess
import time
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from bs4 import BeautifulSoup

import app_config

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if os.environ.get("PROYEKMEDIA_DB") and not os.environ.get("PROYEKMEDIA_DB_PATH"):
    os.environ["PROYEKMEDIA_DB_PATH"] = os.environ["PROYEKMEDIA_DB"]
_CFG = app_config.load_config()
DATA_DIR = app_config.resolve_configured_path("PROYEKMEDIA_DATA_DIR", "data_dir", "./data", cfg=_CFG)
DB_PATH = app_config.resolve_configured_path("PROYEKMEDIA_DB_PATH", "db_path", "./proyekmedia.db", cfg=_CFG)
BIBLIOTECA_DIR = app_config.resolve_configured_path("PROYEKMEDIA_LIB_DIR", "lib_dir", "./biblioteca", cfg=_CFG)
BIBLIAS_LIB_DIR = os.path.join(BIBLIOTECA_DIR, "biblias")
CANCIONEROS_LIB_DIR = os.path.join(BIBLIOTECA_DIR, "cancioneros")
TTS_AUDIO_DIR = os.path.join(BIBLIOTECA_DIR, "tts_audio")
TTS_VOICES_DIR = os.path.join(BIBLIOTECA_DIR, "tts_voices")
MEDIA_THUMBS_DIR = os.path.join(BIBLIOTECA_DIR, "media_thumbs")
AUDIO_CACHE_DIR = os.path.join(BIBLIOTECA_DIR, "audio_cache")

BOOKS = [
    (1, "Génesis", "AT"), (2, "Éxodo", "AT"), (3, "Levítico", "AT"), (4, "Números", "AT"),
    (5, "Deuteronomio", "AT"), (6, "Josué", "AT"), (7, "Jueces", "AT"), (8, "Rut", "AT"),
    (9, "1 Samuel", "AT"), (10, "2 Samuel", "AT"), (11, "1 Reyes", "AT"), (12, "2 Reyes", "AT"),
    (13, "1 Crónicas", "AT"), (14, "2 Crónicas", "AT"), (15, "Esdras", "AT"), (16, "Nehemías", "AT"),
    (17, "Ester", "AT"), (18, "Job", "AT"), (19, "Salmos", "AT"), (20, "Proverbios", "AT"),
    (21, "Eclesiastés", "AT"), (22, "Cantares", "AT"), (23, "Isaías", "AT"), (24, "Jeremías", "AT"),
    (25, "Lamentaciones", "AT"), (26, "Ezequiel", "AT"), (27, "Daniel", "AT"), (28, "Oseas", "AT"),
    (29, "Joel", "AT"), (30, "Amós", "AT"), (31, "Abdías", "AT"), (32, "Jonás", "AT"),
    (33, "Miqueas", "AT"), (34, "Nahúm", "AT"), (35, "Habacuc", "AT"), (36, "Sofonías", "AT"),
    (37, "Hageo", "AT"), (38, "Zacarías", "AT"), (39, "Malaquías", "AT"),
    (40, "Mateo", "NT"), (41, "Marcos", "NT"), (42, "Lucas", "NT"), (43, "Juan", "NT"),
    (44, "Hechos", "NT"), (45, "Romanos", "NT"), (46, "1 Corintios", "NT"), (47, "2 Corintios", "NT"),
    (48, "Gálatas", "NT"), (49, "Efesios", "NT"), (50, "Filipenses", "NT"), (51, "Colosenses", "NT"),
    (52, "1 Tesalonicenses", "NT"), (53, "2 Tesalonicenses", "NT"), (54, "1 Timoteo", "NT"), (55, "2 Timoteo", "NT"),
    (56, "Tito", "NT"), (57, "Filemón", "NT"), (58, "Hebreos", "NT"), (59, "Santiago", "NT"),
    (60, "1 Pedro", "NT"), (61, "2 Pedro", "NT"), (62, "1 Juan", "NT"), (63, "2 Juan", "NT"),
    (64, "3 Juan", "NT"), (65, "Judas", "NT"), (66, "Apocalipsis", "NT"),
]
BOOK_MAP = {bid: (name, test) for bid, name, test in BOOKS}

USFM_CODES = [
    "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI",
    "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER",
    "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP",
    "HAG", "ZEC", "MAL", "MAT", "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL",
    "EPH", "PHP", "COL", "1TH", "2TH", "1TI", "2TI", "TIT", "PHM", "HEB", "JAS", "1PE",
    "2PE", "1JN", "2JN", "3JN", "JUD", "REV",
]
USFM_TO_BOOK_ID = {code: idx + 1 for idx, code in enumerate(USFM_CODES)}
BOOK_ID_TO_USFM = {idx + 1: code for idx, code in enumerate(USFM_CODES)}


def normalize_phrase(text: str) -> str:
    """Normaliza texto removiendo tildes, mayúsculas y puntuación para búsqueda por frase exacta."""
    nfd = unicodedata.normalize("NFD", str(text or "").lower())
    no_marks = "".join(c for c in nfd if unicodedata.category(c) != "Mn")
    return re.sub(r"[\W_]+", " ", no_marks, flags=re.UNICODE).strip()


BOOK_NAME_TO_ID: dict[str, int] = {}
for _bid, _bname, _ in BOOKS:
    _norm = normalize_phrase(_bname)
    BOOK_NAME_TO_ID[_norm] = _bid
    BOOK_NAME_TO_ID[_norm.replace(" ", "")] = _bid
for _code, _bid in USFM_TO_BOOK_ID.items():
    BOOK_NAME_TO_ID[_code.lower()] = _bid
BOOK_NAME_TO_ID.update({
    "salmo": 19, "cantar": 22, "cantar de los cantares": 22,
    "hechos de los apostoles": 44, "revelacion": 66, "revelaciones": 66,
    "genesis": 1, "exodo": 2, "levitico": 3, "numeros": 4, "josue": 6,
    "nehemias": 16, "eclesiastes": 21, "isaias": 23, "jeremias": 24,
    "abdias": 31, "jonas": 32, "nahum": 34, "sofonias": 36, "zacarias": 38,
    "malaquias": 39, "galatas": 48, "efesios": 49, "filemon": 57,
})


def resolve_book_id(raw_book) -> int:
    s = str(raw_book or "").strip()
    if not s:
        return 0
    if s.isdigit():
        n = int(s)
        return n if 1 <= n <= 66 else 0
    norm = normalize_phrase(s)
    if norm in BOOK_NAME_TO_ID:
        return BOOK_NAME_TO_ID[norm]
    compact = norm.replace(" ", "")
    if compact in BOOK_NAME_TO_ID:
        return BOOK_NAME_TO_ID[compact]
    for k, v in BOOK_NAME_TO_ID.items():
        if len(norm) >= 3 and k.startswith(norm):
            return v
    return 0


def ensure_library_dirs() -> None:
    os.makedirs(BIBLIAS_LIB_DIR, exist_ok=True)
    os.makedirs(CANCIONEROS_LIB_DIR, exist_ok=True)
    os.makedirs(TTS_AUDIO_DIR, exist_ok=True)
    os.makedirs(MEDIA_THUMBS_DIR, exist_ok=True)
    os.makedirs(AUDIO_CACHE_DIR, exist_ok=True)


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def init_schema(conn: sqlite3.Connection) -> None:
    ensure_library_dirs()
    conn.executescript(
        """
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;

        CREATE TABLE IF NOT EXISTS bibles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            abbr TEXT NOT NULL,
            filename TEXT UNIQUE NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            verse_count INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            is_visible INTEGER NOT NULL DEFAULT 1,
            source_kind TEXT NOT NULL DEFAULT 'local',
            source_ref TEXT NOT NULL DEFAULT '',
            local_file TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS bible_verses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bible_id INTEGER NOT NULL REFERENCES bibles(id) ON DELETE CASCADE,
            book_id INTEGER NOT NULL,
            book_name TEXT NOT NULL,
            testament TEXT NOT NULL,
            chapter INTEGER NOT NULL,
            verse INTEGER NOT NULL,
            text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bv_lookup ON bible_verses(bible_id, book_id, chapter, verse);

        CREATE VIRTUAL TABLE IF NOT EXISTS bible_verses_fts USING fts5(
            text,
            content='bible_verses',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        );

        CREATE TRIGGER IF NOT EXISTS bv_ai AFTER INSERT ON bible_verses BEGIN
            INSERT INTO bible_verses_fts(rowid, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS bv_ad AFTER DELETE ON bible_verses BEGIN
            INSERT INTO bible_verses_fts(bible_verses_fts, rowid, text) VALUES('delete', old.id, old.text);
        END;

        CREATE TABLE IF NOT EXISTS songbooks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            filename TEXT UNIQUE NOT NULL,
            created_at INTEGER NOT NULL,
            is_visible INTEGER NOT NULL DEFAULT 1,
            local_file TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS songs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            songbook_id INTEGER NOT NULL REFERENCES songbooks(id) ON DELETE CASCADE,
            orig_id TEXT,
            title TEXT NOT NULL,
            tone TEXT NOT NULL DEFAULT '',
            style TEXT NOT NULL DEFAULT '0',
            lyrics TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            search_norm TEXT NOT NULL DEFAULT '',
            stanza_meta TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_songs_book ON songs(songbook_id, title);

        CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
            title,
            lyrics,
            content='songs',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        );

        CREATE TRIGGER IF NOT EXISTS songs_ai AFTER INSERT ON songs BEGIN
            INSERT INTO songs_fts(rowid, title, lyrics) VALUES (new.id, new.title, new.lyrics);
        END;
        CREATE TRIGGER IF NOT EXISTS songs_ad AFTER DELETE ON songs BEGIN
            INSERT INTO songs_fts(songs_fts, rowid, title, lyrics) VALUES('delete', old.id, old.title, old.lyrics);
        END;
        CREATE TRIGGER IF NOT EXISTS songs_au AFTER UPDATE ON songs BEGIN
            INSERT INTO songs_fts(songs_fts, rowid, title, lyrics) VALUES('delete', old.id, old.title, old.lyrics);
            INSERT INTO songs_fts(rowid, title, lyrics) VALUES (new.id, new.title, new.lyrics);
        END;

        CREATE TABLE IF NOT EXISTS favorites (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER REFERENCES songs(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            songbook_name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS outlines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            preacher TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS online_bible_cache (
            source_ref TEXT NOT NULL,
            book_id INTEGER NOT NULL,
            chapter INTEGER NOT NULL,
            verses_json TEXT NOT NULL,
            cached_at INTEGER NOT NULL,
            PRIMARY KEY (source_ref, book_id, chapter)
        );
        CREATE TABLE IF NOT EXISTS bible_tts_cache (
            cache_key TEXT PRIMARY KEY,
            source_ref TEXT NOT NULL DEFAULT '',
            book_id INTEGER NOT NULL DEFAULT 0,
            chapter INTEGER NOT NULL DEFAULT 0,
            verse INTEGER NOT NULL DEFAULT 0,
            engine TEXT NOT NULL,
            model TEXT NOT NULL,
            voice_id TEXT NOT NULL,
            normalized_text TEXT NOT NULL,
            file_path TEXT NOT NULL,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bible_tts_chapter ON bible_tts_cache(source_ref, book_id, chapter, verse);
        CREATE TABLE IF NOT EXISTS bible_tts_verse_map (
            source_ref TEXT NOT NULL,
            book_id INTEGER NOT NULL,
            chapter INTEGER NOT NULL,
            verse INTEGER NOT NULL,
            cache_key TEXT NOT NULL,
            PRIMARY KEY (source_ref, book_id, chapter, verse)
        );
        CREATE TABLE IF NOT EXISTS media_probe_cache (
            file_path TEXT PRIMARY KEY,
            mtime_ns INTEGER NOT NULL DEFAULT 0,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            kind TEXT NOT NULL DEFAULT 'video',
            ext TEXT NOT NULL DEFAULT '',
            container TEXT NOT NULL DEFAULT '',
            codec TEXT NOT NULL DEFAULT '',
            pix_fmt TEXT NOT NULL DEFAULT '',
            audio_codec TEXT NOT NULL DEFAULT '',
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            bitrate INTEGER NOT NULL DEFAULT 0,
            faststart INTEGER NOT NULL DEFAULT 0,
            compatible INTEGER NOT NULL DEFAULT 1,
            needs_optimize INTEGER NOT NULL DEFAULT 0,
            reason TEXT NOT NULL DEFAULT '',
            thumb_name TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS feedback_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at INTEGER NOT NULL,
            report_type TEXT NOT NULL DEFAULT 'bug',
            module TEXT NOT NULL DEFAULT 'general',
            severity TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            sender_name TEXT NOT NULL DEFAULT '',
            sender_email TEXT NOT NULL DEFAULT '',
            diagnostics_json TEXT NOT NULL DEFAULT '{}',
            screenshot_name TEXT NOT NULL DEFAULT '',
            screenshot_data_url TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            last_error TEXT NOT NULL DEFAULT '',
            sent_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback_reports(status, created_at DESC);
        CREATE TABLE IF NOT EXISTS yt_bg_links (
            video_id TEXT PRIMARY KEY,
            url TEXT NOT NULL,
            title TEXT NOT NULL,
            channel TEXT NOT NULL DEFAULT '',
            thumb_url TEXT NOT NULL DEFAULT '',
            duration_sec INTEGER NOT NULL DEFAULT 0,
            local_url TEXT NOT NULL DEFAULT '',
            is_muted INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
        );
        """
    )

    # Migraciones idempotentes sobre BDs existentes (v1.0 - v1.5.9 -> v1.6.0)
    bible_cols = _table_columns(conn, "bibles")
    for col, ddl in [
        ("is_visible", "ALTER TABLE bibles ADD COLUMN is_visible INTEGER NOT NULL DEFAULT 1"),
        ("source_kind", "ALTER TABLE bibles ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'local'"),
        ("source_ref", "ALTER TABLE bibles ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''"),
        ("local_file", "ALTER TABLE bibles ADD COLUMN local_file TEXT NOT NULL DEFAULT ''"),
    ]:
        if col not in bible_cols:
            conn.execute(ddl)

    sb_cols = _table_columns(conn, "songbooks")
    for col, ddl in [
        ("is_visible", "ALTER TABLE songbooks ADD COLUMN is_visible INTEGER NOT NULL DEFAULT 1"),
        ("local_file", "ALTER TABLE songbooks ADD COLUMN local_file TEXT NOT NULL DEFAULT ''"),
    ]:
        if col not in sb_cols:
            conn.execute(ddl)

    song_cols = _table_columns(conn, "songs")
    for col, ddl in [
        ("search_norm", "ALTER TABLE songs ADD COLUMN search_norm TEXT NOT NULL DEFAULT ''"),
        ("stanza_meta", "ALTER TABLE songs ADD COLUMN stanza_meta TEXT NOT NULL DEFAULT ''"),
    ]:
        if col not in song_cols:
            conn.execute(ddl)

    missing_norm = conn.execute("SELECT id, title, lyrics FROM songs WHERE search_norm = ''").fetchall()
    if missing_norm:
        conn.executemany(
            "UPDATE songs SET search_norm = ? WHERE id = ?",
            [(normalize_phrase(f"{row[1]} {row[2]}"), row[0]) for row in missing_norm],
        )

    # Migración idempotente v1.7.0: libera el área útil del /visor pasando valores legados (18 y 4/4/6/6%) a (20 y 1.5/1.5/2.5/2.5%)
    migrated_v17 = conn.execute("SELECT value FROM settings WHERE key = 'migration_v17_margins'").fetchone()
    if not migrated_v17:
        for key, old_val, new_val in (
            ("tamano", "18", "20"),
            ("marg_arr", "4", "1.5"),
            ("marg_aba", "4", "1.5"),
            ("marg_izq", "6", "2.5"),
            ("marg_der", "6", "2.5"),
        ):
            conn.execute("UPDATE settings SET value = ? WHERE key = ? AND value = ?", (new_val, key, old_val))
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v17_margins', '1')")

    # Valores iniciales idempotentes v1.8.0 / v1.8.1 para lectura bíblica TTS (inactivo/mudo por defecto)
    from tts_engine import DEFAULT_TTS_SETTINGS
    conn.executemany(
        "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
        list(DEFAULT_TTS_SETTINGS.items()),
    )

    # Migración idempotente v1.8.1: fuerza una sola voz consistente (descarta Edge fallback mixto) y purga MP3s de Edge mezclados
    migrated_v181 = conn.execute("SELECT value FROM settings WHERE key = 'migration_v181_single_voice'").fetchone()
    if not migrated_v181:
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_fallback_edge', '0')")
        edge_rows = conn.execute("SELECT cache_key, file_path FROM bible_tts_cache WHERE engine = 'edge'").fetchall()
        for er in edge_rows:
            rel_p = er[1]
            if rel_p:
                fp = os.path.join(TTS_AUDIO_DIR, rel_p)
                if os.path.isfile(fp):
                    try:
                        os.remove(fp)
                    except OSError:
                        pass
            conn.execute("DELETE FROM bible_tts_verse_map WHERE cache_key = ?", (er[0],))
        conn.execute("DELETE FROM bible_tts_cache WHERE engine = 'edge'")
        # Backfill mapa de versículos con caché vigente
        conn.execute(
            """
            INSERT OR IGNORE INTO bible_tts_verse_map (source_ref, book_id, chapter, verse, cache_key)
            SELECT source_ref, book_id, chapter, verse, cache_key
            FROM bible_tts_cache
            WHERE source_ref != '' AND book_id > 0 AND chapter > 0 AND verse > 0
            """
        )
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v181_single_voice', '1')")

    # Migración idempotente v1.9.0: transición 100% offline a PocketTTS español (sin API Keys ni Edge/Gemini)
    migrated_v190 = conn.execute("SELECT value FROM settings WHERE key = 'migration_v190_pocket_offline'").fetchone()
    if not migrated_v190:
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_engine', 'pocket')")
        cur_vp = conn.execute("SELECT value FROM settings WHERE key = 'tts_voice_preset'").fetchone()
        cur_vp_val = (cur_vp[0] if cur_vp else "").strip().lower()
        if cur_vp_val not in ("jonn", "lola"):
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_voice_preset', 'jonn')")
        conn.execute(
            """
            DELETE FROM settings WHERE key IN (
                'tts_gemini_api_key', 'tts_gemini_model', 'tts_edge_voice',
                'tts_custom_voice_id', 'tts_style_prompt', 'tts_fallback_edge'
            ) OR key LIKE 'tts_designed_voice_%' OR key LIKE 'tts_gemini_%'
            """
        )
        legacy_rows = conn.execute("SELECT cache_key, file_path FROM bible_tts_cache WHERE engine != 'pocket'").fetchall()
        for lr in legacy_rows:
            rel_p = lr[1]
            if rel_p:
                fp = os.path.join(TTS_AUDIO_DIR, rel_p)
                if os.path.isfile(fp):
                    try:
                        os.remove(fp)
                    except OSError:
                        pass
            conn.execute("DELETE FROM bible_tts_verse_map WHERE cache_key = ?", (lr[0],))
        conn.execute("DELETE FROM bible_tts_cache WHERE engine != 'pocket'")
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v190_pocket_offline', '1')")

    # Migración idempotente v2.2.4: purga MP3 cacheados antes del ajuste de acentuación (sabia->sábia, Arioc->Arióc)
    migrated_v224 = conn.execute("SELECT value FROM settings WHERE key = 'migration_v224_tts_dan14'").fetchone()
    if not migrated_v224:
        stale_pocket = conn.execute("SELECT cache_key, file_path FROM bible_tts_cache").fetchall()
        for sr in stale_pocket:
            rel_p = sr[1]
            if rel_p:
                fp = os.path.join(TTS_AUDIO_DIR, rel_p)
                if os.path.isfile(fp):
                    try:
                        os.remove(fp)
                    except OSError:
                        pass
            conn.execute("DELETE FROM bible_tts_verse_map WHERE cache_key = ?", (sr[0],))
        conn.execute("DELETE FROM bible_tts_cache")
        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v224_tts_dan14', '1')")

    # Migración idempotente v2.11.0: establece Alonso (Latinoamérica) como voz recomendada por defecto en uso normal
    if os.environ.get("HF_HUB_OFFLINE") != "1":
        migrated_v211_voice = conn.execute(
            "SELECT value FROM settings WHERE key = 'migration_v211_alonso_default'"
        ).fetchone()
        if not migrated_v211_voice:
            cur_v211 = conn.execute("SELECT value FROM settings WHERE key = 'tts_voice_preset'").fetchone()
            cur_v211_val = (cur_v211[0] if cur_v211 else "").strip().lower()
            if not cur_v211_val or cur_v211_val == "jonn":
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_voice_preset', 'latam_alonso')")
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_engine', 'edge')")
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v211_alonso_default', '1')")

    # Migración idempotente v0.00: asegura solo las 4 voces neurales recomendadas y preferencias de pantallas
    if os.environ.get("HF_HUB_OFFLINE") != "1" and os.environ.get("PROYEKMEDIA_ENABLE_PERSONAL_VOICES") != "1":
        migrated_v000_voices = conn.execute(
            "SELECT value FROM settings WHERE key = 'migration_v000_neural_voices'"
        ).fetchone()
        if not migrated_v000_voices:
            cur_vp0 = conn.execute("SELECT value FROM settings WHERE key = 'tts_voice_preset'").fetchone()
            cur_vp0_val = (cur_vp0[0] if cur_vp0 else "").strip().lower()
            if cur_vp0_val in ("", "jonn", "lola"):
                mapped_vp = "sv_lorena" if cur_vp0_val == "lola" else "latam_alonso"
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_voice_preset', ?)", (mapped_vp,))
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('tts_engine', 'edge')")
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('migration_v000_neural_voices', '1')")

    # Valores iniciales idempotentes v2.0.0 para gestor unificado de fondos/medios y pantallas
    conn.executemany(
        "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
        [
            ("media_external_dirs", "[]"),
            ("display_console_pref", "auto"),
            ("display_visor_pref", "auto"),
            ("media_suggested_dirs_done", "0"),
        ],
    )

    conn.commit()


def _safe_slug(name: str, fallback: str = "archivo") -> str:
    slug = re.sub(r"[^a-zA-Z0-9_\-]", "_", str(name or "").strip()).strip("_")
    return slug[:80] or fallback


def _decode_text(raw_bytes: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _strip_html(raw: str) -> str:
    txt = re.sub(r"<br\s*/?>", " ", str(raw or ""), flags=re.I)
    txt = re.sub(r"<[^>]+>", "", txt)
    return html.unescape(re.sub(r"\s+", " ", txt)).strip()


def parse_bi_bytes(raw_bytes: bytes, filename: str) -> tuple[str, str, list[tuple]]:
    base = os.path.splitext(os.path.basename(filename))[0]
    if " - " in base:
        name, abbr = [p.strip() for p in base.rsplit(" - ", 1)]
    else:
        name, abbr = base, base[:8].upper()

    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        txt_name = next((n for n in zf.namelist() if not n.startswith("__MACOSX") and not n.endswith("/")), zf.namelist()[0])
        content = zf.read(txt_name).decode("utf-8", errors="replace")

    verses = []
    for line in content.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split("|", 3)
        if len(parts) != 4:
            continue
        try:
            bid = int(parts[0])
            chap = int(parts[1])
            ver = int(parts[2])
        except ValueError:
            continue
        bname, testament = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
        verses.append((bid, bname, testament, chap, ver, parts[3].strip()))
    return name, abbr, verses


def _parse_helloao_verse_content(content_items) -> str:
    parts: list[str] = []
    for item in (content_items or []):
        if isinstance(item, str):
            parts.append(item)
        elif isinstance(item, dict) and isinstance(item.get("text"), str):
            parts.append(item["text"])
        elif isinstance(item, dict) and item.get("lineBreak"):
            parts.append(" ")
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def parse_bible_upload(raw_bytes: bytes, filename: str, override_name: str = "", override_abbr: str = "") -> dict:
    """Analiza Biblias en formatos .bi (ZIP), .csv/.tsv, .json o .xml (Zefania/OSIS)."""
    fname = os.path.basename(filename or "biblia.json")
    base = os.path.splitext(fname)[0]
    ext = os.path.splitext(fname)[1].lower()
    if " - " in base:
        def_name, def_abbr = [p.strip() for p in base.rsplit(" - ", 1)]
    else:
        def_name, def_abbr = base, re.sub(r"[^A-Z0-9]", "", base.upper())[:8] or "BIB"

    name = (override_name or def_name).strip() or "Biblia Importada"
    abbr = (override_abbr or def_abbr).strip().upper()[:12] or "BIB"
    verses: list[tuple] = []
    skipped = 0
    warnings: list[str] = []

    if ext in (".bi", ".zip"):
        b_name, b_abbr, verses = parse_bi_bytes(raw_bytes, fname)
        if not override_name:
            name = b_name
        if not override_abbr:
            abbr = b_abbr
    elif ext in (".csv", ".tsv", ".txt"):
        txt = _decode_text(raw_bytes)
        lines = [ln for ln in txt.splitlines() if ln.strip()]
        if ext == ".txt" and lines and "|" in lines[0] and lines[0].count("|") >= 3:
            for idx, line in enumerate(lines, start=1):
                parts = line.split("|", 3)
                if len(parts) != 4:
                    skipped += 1
                    continue
                bid = resolve_book_id(parts[0])
                try:
                    ch, vr = int(parts[1]), int(parts[2])
                except ValueError:
                    skipped += 1
                    continue
                vtxt = parts[3].strip()
                if not bid or ch <= 0 or vr <= 0 or not vtxt:
                    skipped += 1
                    continue
                bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
                verses.append((bid, bname, test, ch, vr, vtxt))
        else:
            sample = "\n".join(lines[:5])
            try:
                dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
            except Exception:
                dialect = csv.excel
                if "\t" in sample and "," not in sample:
                    dialect = csv.excel_tab
            reader = csv.reader(io.StringIO(txt), dialect)
            rows = list(reader)
            start_idx = 0
            col_map = {"book": 0, "chapter": 1, "verse": 2, "text": 3}
            if rows:
                hdr = [normalize_phrase(c) for c in rows[0]]
                if any(h in ("libro", "book", "book id", "id libro", "capitulo", "chapter", "versiculo", "verse", "texto", "text") for h in hdr):
                    start_idx = 1
                    for ci, h in enumerate(hdr):
                        if h in ("libro", "book", "book id", "id libro", "id"):
                            col_map["book"] = ci
                        elif h in ("capitulo", "cap", "chapter"):
                            col_map["chapter"] = ci
                        elif h in ("versiculo", "ver", "verse"):
                            col_map["verse"] = ci
                        elif h in ("texto", "text", "contenido"):
                            col_map["text"] = ci
            for r_idx, row in enumerate(rows[start_idx:], start=start_idx + 1):
                if not row or not any(str(c).strip() for c in row):
                    continue
                if len(row) <= max(col_map.values()):
                    skipped += 1
                    if len(warnings) < 8:
                        warnings.append(f"Fila {r_idx}: faltan columnas (se esperan libro, capitulo, versiculo, texto)")
                    continue
                bid = resolve_book_id(row[col_map["book"]])
                try:
                    ch = int(str(row[col_map["chapter"]]).strip())
                    vr = int(str(row[col_map["verse"]]).strip())
                except ValueError:
                    skipped += 1
                    if len(warnings) < 8:
                        warnings.append(f"Fila {r_idx}: capítulo o versículo no numérico")
                    continue
                vtxt = str(row[col_map["text"]]).strip()
                if not bid or ch <= 0 or vr <= 0 or not vtxt:
                    skipped += 1
                    if len(warnings) < 8:
                        warnings.append(f"Fila {r_idx}: libro o texto inválido")
                    continue
                bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
                verses.append((bid, bname, test, ch, vr, vtxt))
    elif ext == ".json":
        data = json.loads(_decode_text(raw_bytes))
        if isinstance(data, dict) and "verses" in data:
            if not override_name and data.get("name"):
                name = str(data["name"]).strip()
            if not override_abbr and data.get("abbr"):
                abbr = str(data["abbr"]).strip().upper()[:12]
            raw_list = data.get("verses") or []
        elif isinstance(data, dict) and "books" in data and "translation" in data:
            tr = data["translation"]
            if not override_name and tr.get("name"):
                name = str(tr["name"]).strip()
            if not override_abbr and tr.get("shortName"):
                abbr = str(tr["shortName"]).strip().upper()[:12]
            raw_list = []
            for bk in data.get("books") or []:
                bid = int(bk.get("order") or resolve_book_id(bk.get("id")) or 0)
                if not bid:
                    continue
                for ch_wrap in bk.get("chapters") or []:
                    ch_obj = ch_wrap.get("chapter") or ch_wrap
                    cnum = int(ch_obj.get("number") or 0)
                    for item in ch_obj.get("content") or []:
                        if isinstance(item, dict) and item.get("type") == "verse":
                            vnum = int(item.get("number") or 0)
                            vtxt = _parse_helloao_verse_content(item.get("content"))
                            if vnum and vtxt:
                                raw_list.append({"book": bid, "chapter": cnum, "verse": vnum, "text": vtxt})
        elif isinstance(data, list):
            raw_list = data
        else:
            raw_list = []
        for idx, item in enumerate(raw_list, start=1):
            if not isinstance(item, dict):
                skipped += 1
                continue
            bid = resolve_book_id(item.get("book_id") or item.get("book") or item.get("libro"))
            try:
                ch = int(item.get("chapter") or item.get("capitulo") or 0)
                vr = int(item.get("verse") or item.get("versiculo") or 0)
            except (TypeError, ValueError):
                skipped += 1
                continue
            vtxt = _strip_html(item.get("text") or item.get("texto") or "")
            if not bid or ch <= 0 or vr <= 0 or not vtxt:
                skipped += 1
                continue
            bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
            verses.append((bid, bname, test, ch, vr, vtxt))
    elif ext == ".xml":
        root = ET.fromstring(_decode_text(raw_bytes))
        tag_low = root.tag.lower()
        if not override_name:
            info_name = root.attrib.get("biblename") or root.findtext(".//title")
            if info_name:
                name = info_name.strip()
        if "xmlbible" in tag_low or root.findall(".//BIBLEBOOK"):
            for bk in root.findall(".//BIBLEBOOK"):
                bid = resolve_book_id(bk.attrib.get("bnumber") or bk.attrib.get("bname"))
                if not bid:
                    continue
                bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
                for ch_el in bk.findall("./CHAPTER"):
                    ch = int(ch_el.attrib.get("cnumber") or 0)
                    for v_el in ch_el.findall("./VERS"):
                        vr = int(v_el.attrib.get("vnumber") or 0)
                        vtxt = "".join(v_el.itertext()).strip()
                        if ch > 0 and vr > 0 and vtxt:
                            verses.append((bid, bname, test, ch, vr, vtxt))
        else:
            for v_el in root.findall(".//{*}verse"):
                osis_id = v_el.attrib.get("osisID") or ""
                parts = osis_id.split(".")
                if len(parts) == 3:
                    bid = resolve_book_id(parts[0])
                    try:
                        ch, vr = int(parts[1]), int(parts[2])
                    except ValueError:
                        continue
                    vtxt = "".join(v_el.itertext()).strip()
                    if bid and ch > 0 and vr > 0 and vtxt:
                        bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
                        verses.append((bid, bname, test, ch, vr, vtxt))
    else:
        raise ValueError(f"Formato no soportado ({ext}). Usa .csv, .txt, .json, .xml o .bi")

    books_count = len({v[0] for v in verses})
    return {
        "name": name,
        "abbr": abbr,
        "filename": fname,
        "verses": verses,
        "verse_count": len(verses),
        "books_count": books_count,
        "skipped_rows": skipped,
        "warnings": warnings,
    }


def save_bible_library_backup(conn: sqlite3.Connection, bible_id: int) -> str:
    ensure_library_dirs()
    row = conn.execute("SELECT id, name, abbr FROM bibles WHERE id = ?", (bible_id,)).fetchone()
    if not row:
        return ""
    verses = conn.execute(
        "SELECT book_id, chapter, verse, text FROM bible_verses WHERE bible_id = ? ORDER BY book_id, chapter, verse",
        (bible_id,),
    ).fetchall()
    payload = {
        "name": row[1],
        "abbr": row[2],
        "verses": [{"book_id": r[0], "chapter": r[1], "verse": r[2], "text": r[3]} for r in verses],
    }
    fname = f"{_safe_slug(row[1], 'Biblia')}_-__{_safe_slug(row[2], 'BIB')}.json".replace("_-__", "_-_")
    out_path = os.path.join(BIBLIAS_LIB_DIR, fname)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    rel_path = os.path.relpath(out_path, BASE_DIR)
    conn.execute("UPDATE bibles SET local_file = ? WHERE id = ?", (rel_path, bible_id))
    conn.commit()
    return rel_path


def import_bible_parsed(
    conn: sqlite3.Connection,
    parsed: dict,
    filename: str,
    is_default: bool = False,
    source_kind: str = "local",
    source_ref: str = "",
    save_library_copy: bool = True,
) -> dict:
    verses = parsed.get("verses") or []
    if not verses:
        raise ValueError(f"El archivo {filename} no contiene versículos válidos")
    name = parsed["name"]
    abbr = parsed["abbr"]
    now = int(time.time())
    cur = conn.cursor()
    existing = cur.execute("SELECT id FROM bibles WHERE filename = ? OR (abbr = ? AND name = ?)", (filename, abbr, name)).fetchone()
    if existing:
        cur.execute("DELETE FROM bibles WHERE id = ?", (existing[0],))
    if is_default:
        cur.execute("UPDATE bibles SET is_default = 0")
    cur.execute(
        "INSERT INTO bibles(name, abbr, filename, is_default, verse_count, created_at, is_visible, source_kind, source_ref) "
        "VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
        (name, abbr, filename, 1 if is_default else 0, len(verses), now, source_kind, source_ref),
    )
    bible_id = cur.lastrowid
    cur.executemany(
        "INSERT INTO bible_verses(bible_id, book_id, book_name, testament, chapter, verse, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [(bible_id, bid, bname, test, ch, vr, tx) for (bid, bname, test, ch, vr, tx) in verses],
    )
    conn.commit()
    local_file = save_bible_library_backup(conn, bible_id) if save_library_copy else ""
    return {
        "id": bible_id,
        "name": name,
        "abbr": abbr,
        "verse_count": len(verses),
        "books_count": parsed.get("books_count", len({v[0] for v in verses})),
        "local_file": local_file,
    }


def import_bible_bytes(conn: sqlite3.Connection, raw_bytes: bytes, filename: str, is_default: bool = False, save_library_copy: bool = True) -> dict:
    parsed = parse_bible_upload(raw_bytes, filename)
    return import_bible_parsed(conn, parsed, filename, is_default=is_default, save_library_copy=save_library_copy)


def export_bible_bytes(conn: sqlite3.Connection, bible_id: int, fmt: str = "json") -> tuple[bytes, str, str]:
    row = conn.execute("SELECT id, name, abbr FROM bibles WHERE id = ?", (bible_id,)).fetchone()
    if not row:
        raise ValueError("Biblia no encontrada")
    verses = conn.execute(
        "SELECT book_id, book_name, chapter, verse, text FROM bible_verses WHERE bible_id = ? ORDER BY book_id, chapter, verse",
        (bible_id,),
    ).fetchall()
    slug = _safe_slug(f"{row[1]}_{row[2]}", "biblia")
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["libro", "capitulo", "versiculo", "texto"])
        for bid, bname, ch, vr, tx in verses:
            w.writerow([bname, ch, vr, tx])
        return buf.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8", f"{slug}.csv"
    payload = {
        "name": row[1],
        "abbr": row[2],
        "verses": [{"book_id": r[0], "chapter": r[2], "verse": r[3], "text": r[4]} for r in verses],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"), "application/json; charset=utf-8", f"{slug}.json"


def parse_songbook_js(path: str) -> list[dict]:
    with open(path, "rb") as f:
        return parse_songbook_js_bytes(f.read())


def parse_songbook_js_bytes(raw_bytes: bytes) -> list[dict]:
    txt = _decode_text(raw_bytes)
    try:
        out = subprocess.check_output(
            [
                "node",
                "-e",
                "const vm=require('vm');const fs=require('fs');const code=fs.readFileSync(0,'utf8');const c={};vm.runInNewContext(code,c);process.stdout.write(JSON.stringify(c.jscanciones||[]));",
            ],
            input=txt,
            text=True,
            timeout=15,
        )
        return json.loads(out)
    except Exception:
        m = re.search(r"(\[\s*\{.*\}\s*,?\s*\])", txt, flags=re.S)
        if m:
            raw_arr = re.sub(r",\s*([\]\}])", r"\1", m.group(1))
            raw_arr = re.sub(
                r"\\(.)",
                lambda mm: mm.group(0) if mm.group(1) in '"\\/bfnrtu' else mm.group(1),
                raw_arr,
            )
            data = json.loads(raw_arr)
            if isinstance(data, list):
                return data
        raise ValueError("No se pudo interpretar el archivo .js de cancionero")


def _clean_lyrics_block(raw: str) -> str:
    txt = str(raw or "").replace("\r\n", "\n").replace("||", "\n\n")
    return re.sub(r"\n{3,}", "\n\n", txt).strip()


def parse_songbook_upload(raw_bytes: bytes, filename: str) -> dict:
    """Analiza cancioneros/coros en formatos .csv, .json, .txt o .js legado."""
    fname = os.path.basename(filename or "cancionero.csv")
    suggested_name = os.path.splitext(fname)[0].replace("_ok", "").strip() or "Cancionero Importado"
    ext = os.path.splitext(fname)[1].lower()
    songs: list[dict] = []
    warnings: list[str] = []

    if ext in (".csv", ".tsv"):
        txt = _decode_text(raw_bytes)
        sample = "\n".join(txt.splitlines()[:6])
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
        except Exception:
            dialect = csv.excel
        rows = list(csv.reader(io.StringIO(txt), dialect))
        if not rows:
            raise ValueError("El archivo CSV está vacío")
        hdr = [normalize_phrase(c) for c in rows[0]]
        title_idx = next((i for i, h in enumerate(hdr) if h in ("titulo", "title", "nombre", "ti", "cancion")), -1)
        lyrics_idx = next((i for i, h in enumerate(hdr) if h in ("letra", "lyrics", "le", "contenido", "texto")), -1)
        start_row = 1 if (title_idx >= 0 and lyrics_idx >= 0) else 0
        if title_idx < 0:
            title_idx = 0
        if lyrics_idx < 0:
            lyrics_idx = 1 if len(rows[0]) == 2 else (3 if len(rows[0]) >= 4 else 1)
        for r_idx, row in enumerate(rows[start_row:], start=start_row + 1):
            if not row or not any(str(c).strip() for c in row):
                continue
            if len(row) <= max(title_idx, lyrics_idx):
                if len(warnings) < 8:
                    warnings.append(f"Fila {r_idx}: faltan columnas obligatorias (titulo, letra)")
                continue
            title = str(row[title_idx]).strip()
            lyrics = _clean_lyrics_block(row[lyrics_idx])
            if not title or not lyrics:
                if len(warnings) < 8:
                    warnings.append(f"Fila {r_idx}: título o letra vacíos")
                continue
            songs.append({"title": title, "lyrics": lyrics, "tone": "", "style": "0"})
    elif ext == ".json":
        data = json.loads(_decode_text(raw_bytes))
        if isinstance(data, dict):
            if data.get("name"):
                suggested_name = str(data["name"]).strip()
            raw_list = data.get("songs") or data.get("canciones") or []
        elif isinstance(data, list):
            raw_list = data
        else:
            raw_list = []
        for idx, item in enumerate(raw_list, start=1):
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or item.get("ti") or item.get("nombre") or "").strip()
            lyrics = _clean_lyrics_block(item.get("lyrics") or item.get("le") or item.get("letra") or "")
            if not title or not lyrics:
                if len(warnings) < 8:
                    warnings.append(f"Registro {idx}: falta título o letra")
                continue
            songs.append({
                "title": title,
                "lyrics": lyrics,
                "tone": str(item.get("tone") or item.get("tono") or ""),
                "style": str(item.get("style") or item.get("estilo") or "0"),
            })
    elif ext == ".txt":
        txt = _decode_text(raw_bytes).replace("\r\n", "\n")
        # Soporta bloques con === Título ===, # Título o --- Título ---
        chunks = re.split(r"(?m)^(?:===\s*(.+?)\s*===|#\s+(.+?))\s*$", txt)
        if len(chunks) >= 3:
            i = 1
            while i < len(chunks):
                t1, t2 = chunks[i], chunks[i + 1]
                body = chunks[i + 2] if i + 2 < len(chunks) else ""
                title = (t1 or t2 or "").strip()
                lyrics = _clean_lyrics_block(body)
                if title and lyrics:
                    songs.append({"title": title, "lyrics": lyrics, "tone": "", "style": "0"})
                elif title or lyrics:
                    if len(warnings) < 8:
                        warnings.append(f'Bloque "{title or "sin título"}": incompleto')
                i += 3
        else:
            blocks = re.split(r"\n\s*---+\s*\n", txt)
            for idx, blk in enumerate(blocks, start=1):
                lines = [ln.rstrip() for ln in blk.strip().splitlines()]
                if not lines:
                    continue
                first = lines[0].strip()
                if first.lower().startswith(("titulo:", "título:")):
                    title = first.split(":", 1)[1].strip()
                    body = "\n".join(lines[1:])
                else:
                    title = first
                    body = "\n".join(lines[1:])
                lyrics = _clean_lyrics_block(body)
                if title and lyrics:
                    songs.append({"title": title, "lyrics": lyrics, "tone": "", "style": "0"})
                elif len(warnings) < 8:
                    warnings.append(f"Bloque {idx}: necesita primera línea de título y estrofas abajo")
    elif ext == ".js":
        raw_list = parse_songbook_js_bytes(raw_bytes)
        for idx, item in enumerate(raw_list, start=1):
            title = str(item.get("ti") or item.get("title") or "").strip()
            lyrics = _clean_lyrics_block(item.get("le") or item.get("lyrics") or "")
            if title and lyrics:
                songs.append({
                    "title": title,
                    "lyrics": lyrics,
                    "tone": str(item.get("tono") or ""),
                    "style": str(item.get("estilo") or "0"),
                })
    else:
        raise ValueError(f"Formato no soportado ({ext}). Usa .csv, .txt, .json o .js")

    return {
        "suggested_name": suggested_name,
        "filename": fname,
        "songs": songs,
        "total_parsed": len(songs),
        "warnings": warnings,
    }


def save_songbook_library_backup(conn: sqlite3.Connection, songbook_id: int) -> str:
    ensure_library_dirs()
    row = conn.execute("SELECT id, name FROM songbooks WHERE id = ?", (songbook_id,)).fetchone()
    if not row:
        return ""
    songs = conn.execute(
        "SELECT title, lyrics, tone, style FROM songs WHERE songbook_id = ? ORDER BY id ASC",
        (songbook_id,),
    ).fetchall()
    payload = {
        "name": row[1],
        "songs": [{"title": s[0], "lyrics": s[1], "tone": s[2], "style": s[3]} for s in songs],
    }
    fname = f"{_safe_slug(row[1], 'cancionero')}.json"
    out_path = os.path.join(CANCIONEROS_LIB_DIR, fname)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    rel_path = os.path.relpath(out_path, BASE_DIR)
    conn.execute("UPDATE songbooks SET local_file = ? WHERE id = ?", (rel_path, songbook_id))
    conn.commit()
    return rel_path


def import_songbook_parsed(
    conn: sqlite3.Connection,
    parsed: dict,
    target_mode: str = "new",
    target_songbook_id: int = 0,
    new_name: str = "",
) -> dict:
    songs = parsed.get("songs") or []
    if not songs:
        raise ValueError("No se detectaron canciones válidas con título y letra")
    now = int(time.time())
    cur = conn.cursor()

    if target_mode == "existing" and target_songbook_id:
        sb_row = cur.execute("SELECT id, name FROM songbooks WHERE id = ?", (target_songbook_id,)).fetchone()
        if not sb_row:
            raise ValueError("El cancionero destino no existe")
        sb_id, sb_name = sb_row[0], sb_row[1]
    else:
        sb_name = (new_name or parsed.get("suggested_name") or "Cancionero Importado").strip()
        existing_names = {r[0] for r in cur.execute("SELECT name FROM songbooks").fetchall()}
        candidate = sb_name
        suffix = 2
        while candidate in existing_names:
            candidate = f"{sb_name} ({suffix})"
            suffix += 1
        sb_name = candidate
        slug = _safe_slug(sb_name, "cancionero") + f"_{now % 10000}.json"
        cur.execute("INSERT INTO songbooks(name, filename, created_at, is_visible) VALUES (?, ?, ?, 1)", (sb_name, slug, now))
        sb_id = cur.lastrowid

    existing_titles = {
        normalize_phrase(r[0])
        for r in cur.execute("SELECT title FROM songs WHERE songbook_id = ?", (sb_id,)).fetchall()
    }
    to_insert = []
    skipped_dupes = 0
    for s in songs:
        nt = normalize_phrase(s["title"])
        if not nt or nt in existing_titles:
            skipped_dupes += 1
            continue
        existing_titles.add(nt)
        snorm = normalize_phrase(f"{s['title']} {s['lyrics']}")
        to_insert.append((sb_id, "", s["title"], s.get("tone", ""), s.get("style", "0"), s["lyrics"], now, snorm, ""))

    if to_insert:
        cur.executemany(
            "INSERT INTO songs(songbook_id, orig_id, title, tone, style, lyrics, updated_at, search_norm, stanza_meta) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            to_insert,
        )
    conn.commit()
    local_file = save_songbook_library_backup(conn, sb_id)
    return {
        "songbook_id": sb_id,
        "songbook_name": sb_name,
        "added": len(to_insert),
        "skipped_duplicates": skipped_dupes,
        "total_parsed": len(songs),
        "local_file": local_file,
    }


def export_songbook_bytes(conn: sqlite3.Connection, songbook_id: int, fmt: str = "csv") -> tuple[bytes, str, str]:
    row = conn.execute("SELECT id, name FROM songbooks WHERE id = ?", (songbook_id,)).fetchone()
    if not row:
        raise ValueError("Cancionero no encontrado")
    songs = conn.execute(
        "SELECT title, lyrics, tone, style FROM songs WHERE songbook_id = ? ORDER BY title COLLATE NOCASE ASC",
        (songbook_id,),
    ).fetchall()
    slug = _safe_slug(row[1], "cancionero")
    if fmt == "json":
        payload = {
            "name": row[1],
            "songs": [{"title": s[0], "lyrics": s[1]} for s in songs],
        }
        return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"), "application/json; charset=utf-8", f"{slug}.json"
    if fmt == "txt":
        blocks = [f"=== {s[0]} ===\n{s[1].strip()}" for s in songs]
        return ("\n\n".join(blocks) + "\n").encode("utf-8"), "text/plain; charset=utf-8", f"{slug}.txt"
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["titulo", "letra"])
    for s in songs:
        w.writerow([s[0], s[1]])
    return buf.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8", f"{slug}.csv"


def get_template_payload(kind: str) -> tuple[bytes, str, str]:
    kind = (kind or "").strip().lower().replace("_", ".")
    if kind == "songbook.csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["titulo", "letra"])
        w.writerow(["Cuan Grande Es Dios", "El esplendor de un Rey vestido en majestad\nLa tierra alegre está\n\nCuán grande es Dios\nCántale cuán grande es Dios"])
        w.writerow(["Alabare", "Alabaré, alabaré, alabaré a mi Señor\n\nJuan vio el número de los redimidos\nY todos alababan al Señor"])
        return buf.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8", "Plantilla_Cancionero.csv"
    if kind == "songbook.txt":
        txt = (
            "=== Cuán Grande Es Dios ===\n"
            "El esplendor de un Rey vestido en majestad,\n"
            "La tierra alegre está.\n\n"
            "Cuán grande es Dios,\n"
            "Cántale cuán grande es Dios.\n\n"
            "=== Alabaré ===\n"
            "Alabaré, alabaré, alabaré a mi Señor.\n\n"
            "Juan vio el número de los redimidos,\n"
            "Y todos alababan al Señor.\n"
        )
        return txt.encode("utf-8"), "text/plain; charset=utf-8", "Plantilla_Cancionero.txt"
    if kind == "songbook.json":
        payload = {
            "name": "Mi Cancionero de Ejemplo",
            "songs": [
                {
                    "title": "Cuán Grande Es Dios",
                    "lyrics": "El esplendor de un Rey vestido en majestad\nLa tierra alegre está\n\nCuán grande es Dios\nCántale cuán grande es Dios",
                }
            ],
        }
        return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"), "application/json; charset=utf-8", "Plantilla_Cancionero.json"
    if kind == "bible.csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["libro", "capitulo", "versiculo", "texto"])
        w.writerow(["Génesis", 1, 1, "En el principio creó Dios los cielos y la tierra."])
        w.writerow(["Juan", 3, 16, "Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito..."])
        return buf.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8", "Plantilla_Biblia.csv"
    if kind == "bible.json":
        payload = {
            "name": "Mi Versión Bíblica",
            "abbr": "MVB",
            "verses": [
                {"book": "Génesis", "chapter": 1, "verse": 1, "text": "En el principio creó Dios los cielos y la tierra."},
                {"book": 43, "chapter": 3, "verse": 16, "text": "Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito..."},
            ],
        }
        return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"), "application/json; charset=utf-8", "Plantilla_Biblia.json"
    if kind == "bible.xml":
        xml_sample = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<bible name="Mi Versión Bíblica" abbr="MVB">\n'
            '  <b n="Génesis">\n'
            '    <c n="1">\n'
            '      <v n="1">En el principio creó Dios los cielos y la tierra.</v>\n'
            '      <v n="2">Y la tierra estaba desordenada y vacía.</v>\n'
            '    </c>\n'
            '  </b>\n'
            '  <b n="Juan">\n'
            '    <c n="3">\n'
            '      <v n="16">Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito...</v>\n'
            '    </c>\n'
            '  </b>\n'
            '</bible>\n'
        )
        return xml_sample.encode("utf-8"), "application/xml; charset=utf-8", "Plantilla_Biblia.xml"
    raise ValueError("Plantilla no encontrada")


BOOK_ID_TO_BG = {
    1: "Genesis", 2: "Exodus", 3: "Leviticus", 4: "Numbers", 5: "Deuteronomy",
    6: "Joshua", 7: "Judges", 8: "Ruth", 9: "1 Samuel", 10: "2 Samuel",
    11: "1 Kings", 12: "2 Kings", 13: "1 Chronicles", 14: "2 Chronicles", 15: "Ezra",
    16: "Nehemiah", 17: "Esther", 18: "Job", 19: "Psalms", 20: "Proverbs",
    21: "Ecclesiastes", 22: "Song of Solomon", 23: "Isaiah", 24: "Jeremiah",
    25: "Lamentations", 26: "Ezekiel", 27: "Daniel", 28: "Hosea", 29: "Joel",
    30: "Amos", 31: "Obadiah", 32: "Jonah", 33: "Micah", 34: "Nahum",
    35: "Habakkuk", 36: "Zephaniah", 37: "Haggai", 38: "Zechariah", 39: "Malachi",
    40: "Matthew", 41: "Mark", 42: "Luke", 43: "John", 44: "Acts",
    45: "Romans", 46: "1 Corinthians", 47: "2 Corinthians", 48: "Galatians",
    49: "Ephesians", 50: "Philippians", 51: "Colossians", 52: "1 Thessalonians",
    53: "2 Thessalonians", 54: "1 Timothy", 55: "2 Timothy", 56: "Titus",
    57: "Philemon", 58: "Hebrews", 59: "James", 60: "1 Peter", 61: "2 Peter",
    62: "1 John", 63: "2 John", 64: "3 John", 65: "Jude", 66: "Revelation",
}

ONLINE_CACHE_TTL_DAYS = 14
ONLINE_CACHE_TTL_SECONDS = ONLINE_CACHE_TTL_DAYS * 86400

ONLINE_BIBLE_CATALOG = [
    # 1. Traducciones en español de libre distribución (100% abiertas / dominio abierto vía HelloAO · eBible.org)
    {"ref_id": "helloao:spa_r09", "provider": "helloao", "code": "spa_r09", "abbr": "R09", "name": "Reina Valera 1909", "lang": "Español", "tradition": "pentecostal", "license_tier": "open", "copyright_holder": "Dominio abierto (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Clásica tradicional completa (66 libros 100% offline)."},
    {"ref_id": "helloao:spa_onbv", "provider": "helloao", "code": "spa_onbv", "abbr": "ONBV", "name": "Biblia® Open Nueva Biblia Viva 2008", "lang": "Español", "tradition": "pentecostal", "license_tier": "open", "copyright_holder": "Biblica Open (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Lenguaje contemporáneo claro (66 libros 100% offline)."},
    {"ref_id": "helloao:spa_rvg", "provider": "helloao", "code": "spa_rvg", "abbr": "RVG", "name": "Reina Valera Gómez", "lang": "Español", "tradition": "bautista", "license_tier": "open", "copyright_holder": "Libre distribución (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Muy usada en congregaciones hispanas (66 libros offline)."},
    {"ref_id": "helloao:spa_pdt", "provider": "helloao", "code": "spa_pdt", "abbr": "PDT", "name": "Palabra de Dios para ti", "lang": "Español", "tradition": "pentecostal", "license_tier": "open", "copyright_holder": "Libre distribución (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Lectura clara y sencilla (66 libros 100% offline)."},
    {"ref_id": "helloao:spa_vbl", "provider": "helloao", "code": "spa_vbl", "abbr": "VBL", "name": "Versión Biblia Libre", "lang": "Español", "tradition": "pentecostal", "license_tier": "open", "copyright_holder": "Licencia abierta CC (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Traducción moderna abierta (66 libros offline)."},
    {"ref_id": "helloao:spa_bes", "provider": "helloao", "code": "spa_bes", "abbr": "BES", "name": "La Biblia en Español Sencillo 2026", "lang": "Español", "tradition": "pentecostal", "license_tier": "open", "copyright_holder": "Libre distribución (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Lectura fácil y devocional (66 libros offline)."},
    {"ref_id": "helloao:spa_v2p", "provider": "helloao", "code": "spa_v2p", "abbr": "V2P", "name": "Valera 1602 Purificada", "lang": "Español", "tradition": "bautista", "license_tier": "open", "copyright_holder": "Libre distribución (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Revisión histórica purificada (66 libros offline)."},
    {"ref_id": "helloao:spa_blm", "provider": "helloao", "code": "spa_blm", "abbr": "BLM", "name": "Biblia Libre para el Mundo", "lang": "Español", "tradition": "catolica", "license_tier": "open", "copyright_holder": "Licencia abierta CC (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Edición abierta amplia (66 libros offline)."},
    {"ref_id": "helloao:spa_bll", "provider": "helloao", "code": "spa_bll", "abbr": "BLL", "name": "Santa Biblia Libre Latinoamericano", "lang": "Español", "tradition": "catolica", "license_tier": "open", "copyright_holder": "Licencia abierta CC (eBible.org)", "featured": True, "full_download": True, "notes": "Libre distribución · Enfoque latinoamericano abierto (66 libros offline)."},

    # 2. Ediciones editoriales con © Derechos de Autor — Lectura temporal por capítulo (caché máx. 14 días)
    {"ref_id": "youversion:128:NVI", "provider": "youversion", "code": "128:NVI", "abbr": "NVI", "name": "Nueva Versión Internacional (NVI)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Biblica, Inc.", "full_download": False, "notes": "© Biblica, Inc. · Lectura temporal por capítulo (no permite descarga completa)."},
    {"ref_id": "youversion:103:NBLA", "provider": "youversion", "code": "103:NBLA", "abbr": "NBLA", "name": "Nueva Biblia de las Américas", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© The Lockman Foundation", "full_download": False, "notes": "© The Lockman Foundation · Lectura por capítulo (o usa tu clave gratis API.Bible)."},
    {"ref_id": "youversion:89:LBLA", "provider": "youversion", "code": "89:LBLA", "abbr": "LBLA-Y", "name": "La Biblia de las Américas (LBLA)", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© The Lockman Foundation", "full_download": False, "notes": "© The Lockman Foundation · Lectura por capítulo (o usa tu clave gratis API.Bible)."},
    {"ref_id": "youversion:127:NTV", "provider": "youversion", "code": "127:NTV", "abbr": "NTV-Y", "name": "Nueva Traducción Viviente (NTV)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Tyndale House Foundation", "full_download": False, "notes": "© Tyndale House · Lectura por capítulo (o usa tu clave gratis API.Bible)."},
    {"ref_id": "youversion:3425:RV2020", "provider": "youversion", "code": "3425:RV2020", "abbr": "RV2020", "name": "Reina-Valera 2020", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo."},
    {"ref_id": "youversion:149:RVR1960", "provider": "youversion", "code": "149:RVR1960", "abbr": "RVR60-Y", "name": "Reina-Valera 1960 (En Línea)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo."},
    {"ref_id": "youversion:150:RVR95", "provider": "youversion", "code": "150:RVR95", "abbr": "RVR95", "name": "Reina-Valera 1995", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo."},
    {"ref_id": "youversion:146:RVC", "provider": "youversion", "code": "146:RVC", "abbr": "RVC", "name": "Reina Valera Contemporánea", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo."},
    {"ref_id": "youversion:1782:RVA2015", "provider": "youversion", "code": "1782:RVA2015", "abbr": "RVA15", "name": "Reina Valera Actualizada 2015", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© Casa Bautista de Publicaciones", "full_download": False, "notes": "© Casa Bautista de Publicaciones · Lectura temporal por capítulo."},
    {"ref_id": "youversion:2664:NVIs", "provider": "youversion", "code": "2664:NVIs", "abbr": "NVIs", "name": "Nueva Versión Internacional Simplificada", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Biblica, Inc.", "full_download": False, "notes": "© Biblica, Inc. · Lectura temporal por capítulo."},
    {"ref_id": "youversion:753:NBV", "provider": "youversion", "code": "753:NBV", "abbr": "NBV", "name": "Nueva Biblia Viva", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Biblica, Inc.", "full_download": False, "notes": "© Biblica, Inc. · Lectura temporal por capítulo."},
    {"ref_id": "youversion:176:TLA", "provider": "youversion", "code": "176:TLA", "abbr": "TLA", "name": "Traducción en Lenguaje Actual", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo."},
    {"ref_id": "youversion:52:DHH94I", "provider": "youversion", "code": "52:DHH94I", "abbr": "DHH94I", "name": "Dios Habla Hoy (Edición Imprimátur)", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Con Imprimátur · Caché temporal por capítulo."},
    {"ref_id": "youversion:1845:DHHDK", "provider": "youversion", "code": "1845:DHHDK", "abbr": "DHHDK", "name": "Dios Habla Hoy DK (c/ Deuterocanónicos)", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Incluye deuterocanónicos · Caché temporal."},
    {"ref_id": "youversion:411:DHH94PC", "provider": "youversion", "code": "411:DHH94PC", "abbr": "DHH94PC", "name": "Dios Habla Hoy Pastoral", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Edición pastoral · Caché temporal."},
    {"ref_id": "youversion:178:TLAI", "provider": "youversion", "code": "178:TLAI", "abbr": "TLAI", "name": "Traducción en Lenguaje Actual Interconfesional", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Edición interconfesional · Caché temporal."},
    {"ref_id": "youversion:222:BHTI", "provider": "youversion", "code": "222:BHTI", "abbr": "BHTI", "name": "Biblia Hispanoamericana Interconfesional", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Edición ecuménica · Caché temporal."},
    {"ref_id": "youversion:4069:BLB", "provider": "youversion", "code": "4069:BLB", "abbr": "BLB", "name": "La Palabra (Edición España)", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedad Bíblica de España", "full_download": False, "notes": "© Sociedad Bíblica de España · Caché temporal por capítulo."},
    {"ref_id": "youversion:28:BLPH", "provider": "youversion", "code": "28:BLPH", "abbr": "BLPH", "name": "La Palabra (Hispanoamérica)", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedad Bíblica de España", "full_download": False, "notes": "© Sociedad Bíblica de España · Caché temporal por capítulo."},
    {"ref_id": "youversion:1076:JBS", "provider": "youversion", "code": "1076:JBS", "abbr": "JBS", "name": "Biblia del Jubileo", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© Russell Stendal / Bible.com", "full_download": False, "notes": "Edición basada en Oso/Textus Receptus · Caché temporal por capítulo."},
    {"ref_id": "youversion:1715:BDO1573", "provider": "youversion", "code": "1715:BDO1573", "abbr": "BDO1573", "name": "Biblia del Oso 1573 (Casiodoro de Reina)", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "Edición histórica (bible.com)", "full_download": False, "notes": "Texto histórico 1573 · Lectura temporal por capítulo."},
    {"ref_id": "youversion:3539:NTBIZ", "provider": "youversion", "code": "3539:NTBIZ", "abbr": "NTBIZ", "name": "Nuevo Testamento Texto Bizantino", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "Edición textual (bible.com)", "full_download": False, "notes": "Edición textual del NT · Lectura temporal por capítulo."},
    {"ref_id": "bolls:BTX3", "provider": "bolls", "code": "BTX3", "abbr": "BTX3", "name": "La Biblia Textual 3ra Edición", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© Sociedad Bíblica Iberoamericana", "full_download": False, "notes": "© Sociedad Bíblica Iberoamericana · Lectura temporal por capítulo."},

    # 3. Respaldo BibleGateway — Consulta temporal por capítulo
    {"ref_id": "bg:RVR1977", "provider": "biblegateway", "code": "RVR1977", "abbr": "RVR1977", "name": "Reina Valera 1977 (CLIE)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Editorial CLIE", "full_download": False, "notes": "© Editorial CLIE · Lectura temporal por capítulo (BibleGateway)."},
    {"ref_id": "bg:NVI", "provider": "biblegateway", "code": "NVI", "abbr": "NVI-BG", "name": "Nueva Versión Internacional (BibleGateway)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Biblica, Inc.", "full_download": False, "notes": "© Biblica, Inc. · Lectura temporal por capítulo (BibleGateway)."},
    {"ref_id": "bg:NBLA", "provider": "biblegateway", "code": "NBLA", "abbr": "NBLA-BG", "name": "Nueva Biblia de las Américas (BibleGateway)", "lang": "Español", "tradition": "bautista", "license_tier": "copyright_temp", "copyright_holder": "© The Lockman Foundation", "full_download": False, "notes": "© The Lockman Foundation · Lectura temporal por capítulo (BibleGateway)."},
    {"ref_id": "bg:DHH", "provider": "biblegateway", "code": "DHH", "abbr": "DHH-BG", "name": "Dios Habla Hoy (BibleGateway)", "lang": "Español", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo (BibleGateway)."},
    {"ref_id": "bg:TLA", "provider": "biblegateway", "code": "TLA", "abbr": "TLA-BG", "name": "Traducción en Lenguaje Actual (BibleGateway)", "lang": "Español", "tradition": "pentecostal", "license_tier": "copyright_temp", "copyright_holder": "© Sociedades Bíblicas Unidas", "full_download": False, "notes": "© Sociedades Bíblicas Unidas · Lectura temporal por capítulo (BibleGateway)."},
    {"ref_id": "bg:VULGATE", "provider": "biblegateway", "code": "VULGATE", "abbr": "VULGATE", "name": "Biblia Sacra Vulgata (Latín)", "lang": "Latín", "tradition": "catolica", "license_tier": "copyright_temp", "copyright_holder": "Dominio / Texto litúrgico latino", "full_download": False, "notes": "Texto litúrgico latino clásico · Lectura por capítulo (BibleGateway)."},
]

_YV_LIVE_VERSIONS_CACHE = {"ts": 0.0, "items": []}
_APIBIBLE_CACHE = {"key": "", "ts": 0.0, "items": []}
_YVP_PLATFORM_CACHE = {"key": "", "ts": 0.0, "items": []}
_YVP_META_CACHE: dict[str, dict] = {}
_YVP_ALLOWED_EN_ABBRS = {"AMP", "NIV", "NIRV", "NIVUK", "NASB1995", "NASB2020", "BSB"}


def _apibible_base_url() -> str:
    return (os.environ.get("PROYEKMEDIA_APIBIBLE_BASE_URL") or "https://rest.api.bible/v1").strip().rstrip("/")


def _apibible_key() -> str:
    env_k = (os.environ.get("PROYEKMEDIA_APIBIBLE_API_KEY") or "").strip()
    if env_k:
        return env_k
    return str(app_config.load_config().get("apibible_api_key") or "").strip()


def _yvp_base_url() -> str:
    return (os.environ.get("PROYEKMEDIA_YVP_BASE_URL") or "https://api.youversion.com/v1").strip().rstrip("/")


def _yvp_key() -> str:
    env_k = (os.environ.get("PROYEKMEDIA_YVP_APP_KEY") or "").strip()
    if env_k:
        return env_k
    return str(app_config.load_config().get("yvp_app_key") or "").strip()


def _resolve_copyright_holder(abbr: str, title: str, provider: str) -> str:
    low = f"{abbr} {title}".lower()
    if any(k in low for k in ("nbla", "lbla", "nasb", "amplified", "amp")):
        return "© The Lockman Foundation"
    if any(k in low for k in ("nvi", "niv", "nbv", "nirv")):
        return "© Biblica, Inc."
    if any(k in low for k in ("ntv", "nlt")):
        return "© Tyndale House Foundation"
    if any(k in low for k in ("rvr1960", "rv1960", "rvr60", "rv1995", "rvr95", "rv2020", "rvc", "dhh", "tla", "bhti")):
        return "© Sociedades Bíblicas Unidas"
    if "1977" in low:
        return "© Editorial CLIE"
    if "rva2015" in low or "rva15" in low or "mundo hispano" in low:
        return "© Casa Bautista de Publicaciones"
    if provider == "helloao":
        return "Libre distribución (eBible.org / Dominio abierto)"
    if provider == "yvp":
        return "Licencia oficial YouVersion Platform"
    if provider == "apibible":
        return "Licencia oficial API.Bible"
    return "© Derechos de autor editoriales"


def _apibible_get_json(url: str, api_key: str, timeout: int = 10) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "api-key": api_key,
            "Accept": "application/json",
            "User-Agent": "ProyekMedIA/2.13.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise ValueError("La API Key de API.Bible fue rechazada (401/403). Verifica que la copiaste completa y que la app esté activa.")
        if exc.code == 404:
            raise ValueError("Recurso o traducción no habilitada en tu clave actual de API.Bible.")
        if exc.code == 429:
            raise ValueError("Se alcanzó el límite temporal de peticiones en API.Bible. Intenta en unos momentos.")
        raise ValueError(f"Error HTTP {exc.code} consultando API.Bible")


def fetch_apibible_catalog(api_key: str = "", force: bool = False) -> list[dict]:
    key = (api_key or _apibible_key()).strip()
    if not key:
        return []
    now = time.time()
    if not force and _APIBIBLE_CACHE["key"] == key and (now - _APIBIBLE_CACHE["ts"] < 600) and _APIBIBLE_CACHE["items"]:
        return _APIBIBLE_CACHE["items"]
    data = _apibible_get_json(f"{_apibible_base_url()}/bibles", key, timeout=10)
    raw_bibles = data.get("data") or []
    items: list[dict] = []
    for b in raw_bibles:
        bid = str(b.get("id") or "").strip()
        if not bid:
            continue
        abbr = (b.get("abbreviationLocal") or b.get("abbreviation") or bid[:8]).strip()
        name = (b.get("nameLocal") or b.get("name") or abbr).strip()
        lang_obj = b.get("language") or {}
        lang_id = str(lang_obj.get("id") or "").lower()
        lang_name = str(lang_obj.get("name") or "").strip()
        c_notice = re.sub(r"\s+", " ", str(b.get("copyright") or "")).strip()
        holder = c_notice or _resolve_copyright_holder(abbr, name, "apibible")
        items.append({
            "ref_id": f"apibible:{bid}:{abbr}",
            "provider": "apibible",
            "code": f"{bid}:{abbr}",
            "abbr": abbr[:14],
            "name": f"{name} (API.Bible)",
            "lang": lang_name or ("Español" if lang_id in ("spa", "es") else "Multi"),
            "lang_id": lang_id,
            "tradition": _infer_tradition(abbr, name),
            "license_tier": "apibible",
            "copyright_holder": holder[:140],
            "featured": lang_id in ("spa", "es") or abbr.upper() in ("NBLA", "LBLA", "NTV", "AMP", "NASB", "NASB20"),
            "full_download": False,
            "notes": f"🔑 Conectada con tu API.Bible · Caché temporal máx. {ONLINE_CACHE_TTL_DAYS} días.",
        })
    items.sort(key=lambda x: (0 if x.get("lang_id") in ("spa", "es") else 1, 0 if x["abbr"].upper() in ("NBLA", "LBLA", "NTV", "AMP") else 1, x["name"].lower()))
    _APIBIBLE_CACHE["key"] = key
    _APIBIBLE_CACHE["ts"] = now
    _APIBIBLE_CACHE["items"] = items
    return items


def get_apibible_status(refresh: bool = False) -> dict:
    key = _apibible_key()
    if not key:
        return {"configured": False, "key_hint": "", "bibles": [], "error": ""}
    hint = f"••••{key[-4:]}" if len(key) >= 4 else "••••"
    err = ""
    bibles: list[dict] = []
    try:
        bibles = fetch_apibible_catalog(key, force=refresh)
    except Exception as exc:
        err = str(exc)
    return {"configured": True, "key_hint": hint, "bibles": bibles, "error": err}


def configure_apibible_key(api_key: str = "", clear: bool = False) -> dict:
    if clear:
        app_config.save_config({"apibible_api_key": ""})
        _APIBIBLE_CACHE["key"] = ""
        _APIBIBLE_CACHE["ts"] = 0.0
        _APIBIBLE_CACHE["items"] = []
        return {"configured": False, "key_hint": "", "bibles": [], "error": ""}
    clean = (api_key or "").strip()
    if len(clean) < 12:
        raise ValueError("Pega una API Key válida de API.Bible.")
    bibles = fetch_apibible_catalog(clean, force=True)
    app_config.save_config({"apibible_api_key": clean})
    return {"configured": True, "key_hint": f"••••{clean[-4:]}", "bibles": bibles, "error": ""}


def _yvp_get_json(url: str, app_key: str, timeout: int = 12) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "X-YVP-App-Key": app_key,
            "Accept": "application/json",
            "User-Agent": "ProyekMedIA/2.14.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise ValueError("La App Key de YouVersion Platform fue rechazada o no tiene licencia para esa Biblia (401/403).")
        if exc.code == 412:
            raise ValueError("La aplicación asociada a tu App Key fue archivada en platform.youversion.com (412).")
        if exc.code == 404:
            raise ValueError("Traducción o pasaje no encontrado en YouVersion Platform (404).")
        if exc.code == 429:
            raise ValueError("Límite temporal de peticiones alcanzado en YouVersion Platform (429). Intenta de nuevo en unos momentos.")
        raise ValueError(f"Error HTTP {exc.code} consultando YouVersion Platform")


def _yvp_fetch_lang_bibles(lang: str, app_key: str) -> list[dict]:
    out: list[dict] = []
    tok: str | None = None
    while True:
        qs: list[tuple[str, str]] = [("language_ranges[]", lang), ("page_size", "99")]
        if tok:
            qs.append(("page_token", tok))
        res = _yvp_get_json(f"{_yvp_base_url()}/bibles?{urllib.parse.urlencode(qs)}", app_key, timeout=12)
        out.extend(res.get("data") or [])
        tok = res.get("next_page_token")
        if not tok or len(out) > 400:
            break
    return out


def fetch_yvp_catalog(app_key: str = "", force: bool = False) -> list[dict]:
    key = (app_key or _yvp_key()).strip()
    if not key:
        return []
    now = time.time()
    if not force and _YVP_PLATFORM_CACHE["key"] == key and (now - _YVP_PLATFORM_CACHE["ts"] < 600) and _YVP_PLATFORM_CACHE["items"]:
        return _YVP_PLATFORM_CACHE["items"]

    es_raw = _yvp_fetch_lang_bibles("es", key)
    en_raw: list[dict] = []
    try:
        en_raw = _yvp_fetch_lang_bibles("en", key)
    except Exception:
        en_raw = []

    items: list[dict] = []
    seen_ids: set[str] = set()
    for lang_code, raw_list in (("es", es_raw), ("en", en_raw)):
        for b in raw_list:
            bid = str(b.get("id") or "").strip()
            if not bid or bid in seen_ids:
                continue
            abbr = (b.get("localized_abbreviation") or b.get("abbreviation") or f"YV{bid}").strip()
            if lang_code == "en" and abbr.upper() not in _YVP_ALLOWED_EN_ABBRS:
                continue
            seen_ids.add(bid)
            title = (b.get("localized_title") or b.get("title") or abbr).strip()
            pub_name = str(b.get("publisher_name") or "").strip()
            c_notice = re.sub(r"\s+", " ", str(b.get("copyright") or "")).strip()
            holder = pub_name or _resolve_copyright_holder(abbr, title, "yvp")
            if holder and not holder.startswith("©") and pub_name and "free" not in pub_name.lower() and "open" not in pub_name.lower():
                holder = f"© {pub_name}"
            notes_cp = c_notice[:110] if c_notice else holder
            items.append({
                "ref_id": f"yvp:{bid}:{abbr}",
                "provider": "yvp",
                "code": f"{bid}:{abbr}",
                "abbr": abbr[:14],
                "name": f"{title} (YouVersion Oficial)",
                "lang": "Español" if lang_code == "es" else "Inglés",
                "lang_id": lang_code,
                "tradition": _infer_tradition(abbr, title),
                "license_tier": "yvp",
                "copyright_holder": (holder or "© YouVersion Platform")[:140],
                "featured": lang_code == "es" or abbr.upper() in ("AMP", "NIV", "NASB1995", "NASB2020"),
                "full_download": False,
                "notes": f"🟢 YouVersion Platform · {notes_cp} · Caché máx. {ONLINE_CACHE_TTL_DAYS} días.",
            })

    priority = {"NVI": 0, "NBLA": 1, "LBLA": 2, "NVIS": 3, "PDDPT": 4, "VBL": 5, "RVES": 6, "AMP": 7, "NIV": 8}
    items.sort(key=lambda x: (0 if x.get("lang_id") == "es" else 1, priority.get(x["abbr"].upper(), 50), x["name"].lower()))
    _YVP_PLATFORM_CACHE["key"] = key
    _YVP_PLATFORM_CACHE["ts"] = now
    _YVP_PLATFORM_CACHE["items"] = items
    return items


def get_yvp_status(refresh: bool = False) -> dict:
    key = _yvp_key()
    if not key:
        return {"configured": False, "key_hint": "", "bibles": [], "error": ""}
    hint = f"••••{key[-4:]}" if len(key) >= 4 else "••••"
    err = ""
    bibles: list[dict] = []
    try:
        bibles = fetch_yvp_catalog(key, force=refresh)
    except Exception as exc:
        err = str(exc)
    return {"configured": True, "key_hint": hint, "bibles": bibles, "error": err}


def configure_yvp_key(app_key: str = "", clear: bool = False) -> dict:
    if clear:
        app_config.save_config({"yvp_app_key": ""})
        _YVP_PLATFORM_CACHE["key"] = ""
        _YVP_PLATFORM_CACHE["ts"] = 0.0
        _YVP_PLATFORM_CACHE["items"] = []
        _YVP_META_CACHE.clear()
        return {"configured": False, "key_hint": "", "bibles": [], "error": ""}
    clean = (app_key or "").strip()
    if len(clean) < 16:
        raise ValueError("Pega una App Key válida de YouVersion Platform.")
    bibles = fetch_yvp_catalog(clean, force=True)
    app_config.save_config({"yvp_app_key": clean})
    return {"configured": True, "key_hint": f"••••{clean[-4:]}", "bibles": bibles, "error": ""}


def _fetch_yvp_bible_meta(bible_id: str, app_key: str) -> dict:
    meta = _yvp_get_json(f"{_yvp_base_url()}/bibles/{urllib.parse.quote(str(bible_id))}", app_key, timeout=10)
    if isinstance(meta, dict):
        _YVP_META_CACHE[str(bible_id)] = {"ts": time.time(), "meta": meta}
    return meta if isinstance(meta, dict) else {}


def purge_expired_online_cache(conn: sqlite3.Connection) -> int:
    cutoff = int(time.time()) - ONLINE_CACHE_TTL_SECONDS
    cur = conn.execute("DELETE FROM online_bible_cache WHERE cached_at < ?", (cutoff,))
    if cur.rowcount:
        conn.commit()
    return int(cur.rowcount or 0)


def _infer_tradition(abbr: str, title: str) -> str:
    low = f"{abbr} {title}".lower()
    if any(k in low for k in ("dhh94i", "dhhdk", "dhh94pc", "tlai", "bhti", "blp", "catol", "interconfes", "hispanoamericana", "vulgat", "jerusal")):
        return "catolica"
    if any(k in low for k in ("lbla", "nbla", "jbs", "bdo", "rva", "btx", "rvg", "bizant", "textual", "oso")):
        return "bautista"
    return "pentecostal"


def _online_catalog_item(ref_id: str) -> dict:
    raw = str(ref_id or "").strip()
    for item in ONLINE_BIBLE_CATALOG:
        if item["ref_id"] == raw:
            return item

    for item in (_YVP_PLATFORM_CACHE.get("items") or []):
        if item["ref_id"] == raw:
            return item

    for item in (_APIBIBLE_CACHE.get("items") or []):
        if item["ref_id"] == raw:
            return item

    m_yvp = re.match(r"^yvp:(\d+)(?::([A-Za-z0-9\-_]+))?$", raw, re.I)
    if m_yvp:
        yvid = m_yvp.group(1)
        abbr = (m_yvp.group(2) or f"YV{yvid}").strip()
        return {
            "ref_id": f"yvp:{yvid}:{abbr}",
            "provider": "yvp",
            "code": f"{yvid}:{abbr}",
            "abbr": abbr[:14],
            "name": f"{abbr} (YouVersion Oficial)",
            "lang": "Español",
            "tradition": _infer_tradition(abbr, abbr),
            "license_tier": "yvp",
            "copyright_holder": _resolve_copyright_holder(abbr, abbr, "yvp"),
            "full_download": False,
            "notes": f"🟢 YouVersion Platform · Caché temporal máx. {ONLINE_CACHE_TTL_DAYS} días.",
        }

    m_api = re.match(r"^apibible:([A-Za-z0-9\-_]+)(?::([A-Za-z0-9\-_]+))?$", raw, re.I)
    if m_api:
        bid = m_api.group(1)
        abbr = (m_api.group(2) or bid[:8]).strip()
        return {
            "ref_id": f"apibible:{bid}:{abbr}",
            "provider": "apibible",
            "code": f"{bid}:{abbr}",
            "abbr": abbr[:14],
            "name": f"{abbr} (API.Bible)",
            "lang": "Español",
            "tradition": _infer_tradition(abbr, abbr),
            "license_tier": "apibible",
            "copyright_holder": _resolve_copyright_holder(abbr, abbr, "apibible"),
            "full_download": False,
            "notes": f"🔑 Tu cuenta API.Bible · Caché temporal máx. {ONLINE_CACHE_TTL_DAYS} días.",
        }

    # Permite pegar directamente un enlace de bible.com (ej. https://www.bible.com/es/bible/149/JHN.1.RVR1960)
    m_url = re.search(r"bible\.com/(?:[a-z\-]+/)?bible/(\d+)(?:/[A-Z0-9]+\.\d+\.([A-Za-z0-9\-]+))?", raw, re.I)
    if m_url:
        yvid = m_url.group(1)
        abbr = (m_url.group(2) or f"YV{yvid}").upper()
        for item in ONLINE_BIBLE_CATALOG:
            if item["provider"] == "youversion" and item["code"].startswith(f"{yvid}:"):
                return item
        return {
            "ref_id": f"youversion:{yvid}:{abbr}",
            "provider": "youversion",
            "code": f"{yvid}:{abbr}",
            "abbr": abbr[:14],
            "name": f"{abbr} (YouVersion #{yvid})",
            "lang": "Español",
            "tradition": _infer_tradition(abbr, abbr),
            "license_tier": "copyright_temp",
            "copyright_holder": _resolve_copyright_holder(abbr, abbr, "youversion"),
            "full_download": False,
            "notes": "Enlace directo de bible.com · Lectura temporal por capítulo.",
        }

    m_yv = re.match(r"^youversion:(\d+)(?::([A-Za-z0-9\-_]+))?$", raw, re.I)
    if m_yv:
        yvid = m_yv.group(1)
        abbr = (m_yv.group(2) or f"YV{yvid}").strip()
        return {
            "ref_id": f"youversion:{yvid}:{abbr}",
            "provider": "youversion",
            "code": f"{yvid}:{abbr}",
            "abbr": abbr[:14],
            "name": f"{abbr} (YouVersion bible.com)",
            "lang": "Español",
            "tradition": _infer_tradition(abbr, abbr),
            "license_tier": "copyright_temp",
            "copyright_holder": _resolve_copyright_holder(abbr, abbr, "youversion"),
            "full_download": False,
            "notes": "Edición en línea de bible.com · Lectura temporal por capítulo.",
        }

    m_bg = re.match(r"^bg:([A-Za-z0-9\-_]+)$", raw, re.I)
    if m_bg:
        code = m_bg.group(1).upper()
        return {
            "ref_id": f"bg:{code}",
            "provider": "biblegateway",
            "code": code,
            "abbr": code[:14],
            "name": f"{code} (BibleGateway)",
            "lang": "Español",
            "tradition": _infer_tradition(code, code),
            "full_download": False,
            "notes": "Consulta directa en BibleGateway con caché local por capítulo.",
        }
    raise ValueError("Versión bíblica en línea no reconocida")


def _http_get_text(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "es-419,es;q=0.9,en;q=0.6",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _http_get_json(url: str, timeout: int = 12):
    return json.loads(_http_get_text(url, timeout=timeout))


def search_online_bible_catalog(conn: sqlite3.Connection, q: str = "", tradition: str = "") -> dict:
    """Combina traducciones abiertas, YouVersion Platform, API.Bible, catálogo curado y bible.com."""
    installed = {}
    for r in conn.execute("SELECT id, abbr, source_ref, is_visible FROM bibles WHERE COALESCE(source_ref, '') != ''"):
        installed[r[2]] = {"id": r[0], "abbr": r[1], "is_visible": bool(r[3])}

    merged: list[dict] = []
    seen_refs: set[str] = set()
    seen_yv_ids: set[str] = set()

    # 0A. Si el usuario conectó YouVersion Platform (X-YVP-App-Key), anteponer sus versiones oficiales licenciadas
    yvp_key = _yvp_key()
    yvp_bibles: list[dict] = []
    if yvp_key:
        try:
            yvp_bibles = fetch_yvp_catalog(yvp_key, force=False)
        except Exception:
            yvp_bibles = []
    for entry in yvp_bibles:
        merged.append({**entry, "installed": False, "installed_id": None})
        seen_refs.add(entry["ref_id"])
        seen_yv_ids.add(entry["code"].split(":", 1)[0])

    # 0B. Si el usuario conectó su clave gratuita de API.Bible Starter, incluir también sus versiones licenciadas
    api_key = _apibible_key()
    api_bibles: list[dict] = []
    if api_key:
        try:
            api_bibles = fetch_apibible_catalog(api_key, force=False)
        except Exception:
            api_bibles = []
    for entry in api_bibles:
        merged.append({**entry, "installed": False, "installed_id": None})
        seen_refs.add(entry["ref_id"])

    for entry in ONLINE_BIBLE_CATALOG:
        # Evitar tarjeta duplicada de scraping si la misma traducción YouVersion ya viene oficial vía X-YVP-App-Key
        if entry["provider"] == "youversion" and entry["code"].split(":", 1)[0] in seen_yv_ids:
            continue
        inst = installed.get(entry["ref_id"])
        item = {**entry, "installed": bool(inst), "installed_id": inst["id"] if inst else None}
        merged.append(item)
        seen_refs.add(entry["ref_id"])
        if entry["provider"] == "youversion":
            seen_yv_ids.add(entry["code"].split(":", 1)[0])

    # Amplía con todas las versiones en español expuestas en bible.com/api/bible/versions
    live_loaded = False
    now = time.time()
    if now - _YV_LIVE_VERSIONS_CACHE["ts"] > 600 or not _YV_LIVE_VERSIONS_CACHE["items"]:
        try:
            data = _http_get_json("https://www.bible.com/api/bible/versions?language_tag=spa&type=all", timeout=6)
            versions = (data.get("response") or {}).get("data", {}).get("versions") or []
            parsed_live = []
            for v in versions:
                vid = str(v.get("id") or "").strip()
                abbr = (v.get("local_abbreviation") or v.get("abbreviation") or f"YV{vid}").strip()
                title = (v.get("local_title") or v.get("title") or abbr).strip()
                if not vid or not v.get("text", True):
                    continue
                ref_id = f"youversion:{vid}:{abbr}"
                holder = _resolve_copyright_holder(abbr, title, "youversion")
                parsed_live.append({
                    "ref_id": ref_id,
                    "provider": "youversion",
                    "code": f"{vid}:{abbr}",
                    "abbr": abbr,
                    "name": f"{title} (bible.com)",
                    "lang": "Español",
                    "tradition": _infer_tradition(abbr, title),
                    "license_tier": "copyright_temp",
                    "copyright_holder": holder,
                    "full_download": False,
                    "notes": f"{holder} · Lectura temporal por capítulo (bible.com ID {vid}).",
                })
            if parsed_live:
                _YV_LIVE_VERSIONS_CACHE["items"] = parsed_live
                _YV_LIVE_VERSIONS_CACHE["ts"] = now
        except Exception:
            pass

    if _YV_LIVE_VERSIONS_CACHE["items"]:
        live_loaded = True
        for entry in _YV_LIVE_VERSIONS_CACHE["items"]:
            vid = entry["code"].split(":", 1)[0]
            if entry["ref_id"] in seen_refs or vid in seen_yv_ids:
                continue
            inst = installed.get(entry["ref_id"])
            merged.append({**entry, "installed": bool(inst), "installed_id": inst["id"] if inst else None})
            seen_refs.add(entry["ref_id"])
            seen_yv_ids.add(vid)

    # Si el usuario pegó una URL de bible.com o un código bg:..., youversion:..., yvp:...
    q_clean = (q or "").strip()
    if q_clean and ("bible.com/" in q_clean.lower() or q_clean.lower().startswith(("bg:", "youversion:", "yvp:"))):
        try:
            direct = _online_catalog_item(q_clean)
            if direct["ref_id"] not in seen_refs:
                inst = installed.get(direct["ref_id"])
                merged.insert(0, {**direct, "installed": bool(inst), "installed_id": inst["id"] if inst else None})
            q_clean = direct["abbr"]
        except Exception:
            pass

    mode = (tradition or "").strip().lower()
    nq = normalize_phrase(q_clean)
    filtered = []
    for item in merged:
        if mode in ("open", "offline"):
            if not item.get("full_download") and item.get("license_tier") != "open":
                continue
        elif mode == "yvp":
            if item.get("provider") != "yvp":
                continue
        elif mode in ("apibible", "connected", "keys"):
            if item.get("provider") not in ("apibible", "yvp"):
                continue
        elif mode == "copyright":
            if item.get("license_tier") != "copyright_temp":
                continue
        elif mode and mode not in ("all", "todas"):
            if item.get("tradition") != mode:
                continue

        if nq:
            hay = normalize_phrase(
                f"{item['name']} {item['abbr']} {item['code']} {item.get('notes', '')} "
                f"{item.get('copyright_holder', '')} {item['provider']}"
            )
            if not all(tok in hay for tok in nq.split()):
                continue
        filtered.append(item)

    copyright_note = ""
    if nq and any(w in nq for w in ("latinoamericana", "jerusalen", "navarra", "nacar", "colunga", "peregrino", "alberto")):
        copyright_note = (
            "⚖️ Aviso de derechos de autor: ediciones como Biblia Latinoamericana o Biblia de Jerusalén están protegidas por copyright "
            "y no permiten descarga pública por API. Puedes importar tu módulo local autorizado en Recursos → Biblias locales (.xml/.json/.csv/.txt/.bi)."
        )
    elif nq and any(item.get("license_tier") == "copyright_temp" for item in filtered):
        copyright_note = (
            f"⚖️ Derechos de autor: las versiones con sello © pertenecen a sus editoriales y solo se leen capítulo por capítulo "
            f"(caché temporal de {ONLINE_CACHE_TTL_DAYS} días; sin descarga masiva)."
        )

    return {
        "items": filtered,
        "total": len(merged),
        "live_catalog_synced": live_loaded,
        "yvp_configured": bool(yvp_key),
        "yvp_count": len(yvp_bibles),
        "apibible_configured": bool(api_key),
        "apibible_count": len(api_bibles),
        "notice": copyright_note,
    }


def _fetch_youversion_chapter(code: str, book_id: int, chapter: int, bname: str) -> list[dict]:
    usfm = BOOK_ID_TO_USFM.get(book_id)
    if not usfm:
        raise ValueError("Libro inválido")
    yvid, yvabbr = (code.split(":", 1) + [""])[:2]
    suffix = f".{yvabbr}" if yvabbr else ""
    url = f"https://www.bible.com/es/bible/{yvid}/{usfm}.{chapter}{suffix}"
    raw_html = _http_get_text(url, timeout=12)
    soup = BeautifulSoup(raw_html, "html.parser")
    verses_map: dict[int, str] = {}
    for el in soup.select("[data-usfm]"):
        usfm_attr = el.get("data-usfm", "")
        matches = re.findall(rf"{re.escape(usfm)}\.{chapter}\.(\d+)\b", usfm_attr)
        if not matches:
            continue
        vnum = int(matches[0])
        clone = BeautifulSoup(str(el), "html.parser")
        for bad in clone.select("[class*='label'], [class*='note'], [class*='heading'], .note, .label"):
            bad.decompose()
        txt = re.sub(r"\s+", " ", clone.get_text(" ")).strip()
        txt = re.sub(r"\s+([,.;:!?»”\)])", r"\1", txt)
        if txt:
            verses_map[vnum] = (verses_map.get(vnum, "") + " " + txt).strip()
    return [
        {"book_id": book_id, "book_name": bname, "chapter": chapter, "verse": vr, "text": verses_map[vr]}
        for vr in sorted(verses_map.keys())
    ]


def _fetch_biblegateway_chapter(code: str, book_id: int, chapter: int, bname: str) -> list[dict]:
    bg_book = BOOK_ID_TO_BG.get(book_id)
    if not bg_book:
        raise ValueError("Libro inválido")
    url = "https://www.biblegateway.com/passage/?" + urllib.parse.urlencode({"search": f"{bg_book} {chapter}", "version": code})
    raw_html = _http_get_text(url, timeout=12)
    soup = BeautifulSoup(raw_html, "html.parser")
    pbox = soup.select_one(".passage-text")
    if not pbox:
        return []
    for bad in pbox.select(".footnotes, .crossrefs, h1, h2, h3, h4, .chapternum, .footnote, .crossreference, sup.crossreference, sup.footnote"):
        bad.decompose()
    verses_map: dict[int, str] = {}
    for vspan in pbox.select("span.text[class*='-']"):
        cls = " ".join(vspan.get("class", []))
        m = re.search(rf"-{chapter}-(\d+)\b", cls)
        if not m:
            continue
        vnum = int(m.group(1))
        for vn in vspan.select("sup.versenum"):
            vn.decompose()
        txt = re.sub(r"\s+", " ", vspan.get_text(" ")).strip()
        txt = re.sub(r"\s+([,.;:!?»”\)])", r"\1", txt)
        if txt:
            verses_map[vnum] = (verses_map.get(vnum, "") + " " + txt).strip()
    return [
        {"book_id": book_id, "book_name": bname, "chapter": chapter, "verse": vr, "text": verses_map[vr]}
        for vr in sorted(verses_map.keys())
    ]


def _parse_apibible_content_nodes(content, book_id: int, bname: str, chapter: int) -> list[dict]:
    verses_map: dict[int, list[str]] = {}
    if isinstance(content, str):
        soup = BeautifulSoup(content, "html.parser")
        cur_v = 0
        for el in soup.find_all(True):
            if el.name == "span" and ("v" in (el.get("class") or []) or el.get("data-number")):
                num_s = str(el.get("data-number") or el.get_text(strip=True))
                m_num = re.match(r"(\d+)", num_s)
                if m_num:
                    cur_v = int(m_num.group(1))
                    el.decompose()
                    continue
        if not soup.select("[data-verse-id], [data-sid]"):
            # Fallback simple por etiquetas span.v antes de descomponer
            soup2 = BeautifulSoup(content, "html.parser")
            cur = 0
            for node in soup2.descendants:
                if getattr(node, "name", None) in ("span", "verse"):
                    cls = node.get("class") or []
                    sid = node.get("data-number") or node.get("data-sid") or node.get("sid") or ""
                    if "v" in cls or node.name == "verse" or node.get("data-number"):
                        m = re.search(r"(\d+)$", str(sid or node.get_text(strip=True)))
                        if m:
                            cur = int(m.group(1))
                        continue
                if isinstance(node, str) and cur > 0:
                    parent = node.parent
                    if parent and parent.name in ("span", "verse") and ("v" in (parent.get("class") or []) or parent.get("data-number")):
                        continue
                    txt_part = str(node)
                    if txt_part.strip():
                        verses_map.setdefault(cur, []).append(txt_part)
        return [
            {
                "book_id": book_id,
                "book_name": bname,
                "chapter": chapter,
                "verse": vr,
                "text": re.sub(r"\s+([,.;:!?»”\)])", r"\1", re.sub(r"\s+", " ", " ".join(verses_map[vr]))).strip(),
            }
            for vr in sorted(verses_map.keys())
            if verses_map[vr]
        ]

    cur_v = [0]

    def walk(node, skip_text: bool = False) -> None:
        if isinstance(node, list):
            for ch in node:
                walk(ch, skip_text=skip_text)
            return
        if not isinstance(node, dict):
            return
        ntype = node.get("type")
        if ntype == "text":
            if not skip_text and cur_v[0] > 0:
                val = str(node.get("text") or "")
                if val:
                    verses_map.setdefault(cur_v[0], []).append(val)
            return
        name = str(node.get("name") or "").lower()
        attrs = node.get("attrs") or {}
        is_marker = False
        if ntype == "tag" and (name == "verse" or attrs.get("style") == "v" or "v" in str(attrs.get("class") or "").split()):
            sid = str(attrs.get("number") or attrs.get("sid") or attrs.get("id") or "")
            m = re.search(r"(\d+)$", sid)
            if m:
                cur_v[0] = int(m.group(1))
            is_marker = True
        for sub in node.get("items") or []:
            walk(sub, skip_text=skip_text or is_marker)
        if name in ("p", "q", "q1", "q2", "q3", "li", "para") and cur_v[0] > 0:
            verses_map.setdefault(cur_v[0], []).append(" ")

    walk(content)
    return [
        {
            "book_id": book_id,
            "book_name": bname,
            "chapter": chapter,
            "verse": vr,
            "text": re.sub(r"\s+([,.;:!?»”\)])", r"\1", re.sub(r"\s+", " ", "".join(verses_map[vr]))).strip(),
        }
        for vr in sorted(verses_map.keys())
        if "".join(verses_map[vr]).strip()
    ]


def _parse_yvp_chapter_html(html_str: str, book_id: int, bname: str, chapter: int) -> list[dict]:
    soup = BeautifulSoup(html_str or "", "html.parser")
    for bad in soup.select(".yv-h, .yv-n, .note, .ft, .f"):
        bad.decompose()
    verses_map: dict[int, list[str]] = {}
    cur_v = 0
    for node in soup.descendants:
        name = getattr(node, "name", None)
        if name == "span":
            cls = node.get("class") or []
            if "yv-v" in cls and node.get("v"):
                try:
                    cur_v = int(str(node.get("v")).strip())
                except Exception:
                    pass
                continue
        if isinstance(node, str) and cur_v > 0:
            p = node.parent
            if p and "yv-vlbl" in (p.get("class") or []):
                continue
            verses_map.setdefault(cur_v, []).append(str(node))
        elif name in ("div", "p", "br") and cur_v > 0:
            cls = node.get("class") or []
            if any(c in ("p", "q", "q1", "q2", "li", "m") for c in cls) or name in ("p", "br"):
                verses_map.setdefault(cur_v, []).append(" ")
    out = []
    for vr in sorted(verses_map.keys()):
        txt = re.sub(r"\s+", " ", "".join(verses_map[vr])).strip()
        txt = re.sub(r"\s+([,.;:!?»”\)])", r"\1", txt)
        if txt:
            out.append({"book_id": book_id, "book_name": bname, "chapter": chapter, "verse": vr, "text": txt})
    return out


def _yvp_copyright_from_meta(meta: dict, fallback: str = "") -> str:
    cp = re.sub(r"\s+", " ", str(meta.get("copyright") or "")).strip()
    if cp:
        return cp
    promo = re.sub(r"\s+", " ", str(meta.get("promotional_content") or "")).strip()
    if promo:
        return promo
    pub = re.sub(r"\s+", " ", str(meta.get("publisher_name") or "")).strip()
    if pub:
        return f"© {pub}"
    return fallback


def _fetch_yvp_chapter(code: str, book_id: int, chapter: int, bname: str) -> tuple[list[dict], str]:
    app_key = _yvp_key()
    if not app_key:
        raise ValueError("Conecta tu App Key gratuita de YouVersion Platform para consultar esta versión.")
    usfm = BOOK_ID_TO_USFM.get(book_id)
    if not usfm:
        raise ValueError("Libro inválido")
    bible_id = code.split(":", 1)[0].strip()
    meta = _fetch_yvp_bible_meta(bible_id, app_key)
    cp_txt = _yvp_copyright_from_meta(meta, fallback="YouVersion Platform · Dominio Público / Licenciada")
    qs = urllib.parse.urlencode({
        "format": "html",
        "include_headings": "false",
        "include_notes": "false",
    })
    url = f"{_yvp_base_url()}/bibles/{urllib.parse.quote(bible_id)}/passages/{usfm}.{chapter}?{qs}"
    payload = _yvp_get_json(url, app_key, timeout=12)
    verses = _parse_yvp_chapter_html(str(payload.get("content") or ""), book_id, bname, chapter)
    return verses, cp_txt


def search_yvp_verses(ref_id: str, query: str, limit: int = 15) -> dict:
    app_key = _yvp_key()
    if not app_key:
        raise ValueError("Conecta tu App Key de YouVersion Platform para buscar por palabras en esta Biblia.")
    item = _online_catalog_item(ref_id)
    bible_id = str(item.get("code") or "").split(":", 1)[0].strip()
    if not bible_id.isdigit():
        raise ValueError("Versión incompatible con búsqueda en línea de YouVersion Platform.")
    qs = urllib.parse.urlencode({"bible_id": bible_id, "query": query.strip(), "page_size": max(1, min(limit, 30))})
    payload = _yvp_get_json(f"{_yvp_base_url()}/search-verses?{qs}", app_key, timeout=12)
    matches: list[dict] = []
    for row in payload.get("verses") or []:
        ref = str(row.get("reference") or "").strip().upper()
        parts = ref.split(".")
        if len(parts) < 3:
            continue
        usfm_code = parts[0]
        bid = USFM_TO_BOOK_ID.get(usfm_code)
        if not bid:
            continue
        try:
            chap = int(re.match(r"(\d+)", parts[1]).group(1))
            vr = int(re.match(r"(\d+)", parts[2]).group(1))
        except Exception:
            continue
        bname, _ = BOOK_MAP.get(bid, (usfm_code, "AT"))
        matches.append({
            "usfm": ref,
            "book_id": bid,
            "book_name": bname,
            "chapter": chap,
            "verse": vr,
            "label": f"{bname} {chap}:{vr}",
            "query": f"{bname} {chap}:{vr}",
        })
    return {
        "mode": "search_refs",
        "source_ref": item["ref_id"],
        "abbr": item["abbr"],
        "name": item["name"],
        "provider": item["provider"],
        "copyright_holder": item.get("copyright_holder") or "",
        "matches": matches,
    }


def _fetch_apibible_chapter(code: str, book_id: int, chapter: int, bname: str) -> tuple[list[dict], str, dict]:
    api_key = _apibible_key()
    if not api_key:
        raise ValueError("Conecta tu API Key gratuita de API.Bible primero para consultar esta traducción.")
    usfm = BOOK_ID_TO_USFM.get(book_id)
    if not usfm:
        raise ValueError("Libro inválido")
    bible_id = code.split(":", 1)[0].strip()
    qs = urllib.parse.urlencode({
        "content-type": "json",
        "include-verse-numbers": "true",
        "include-notes": "false",
        "include-titles": "false",
        "include-chapter-numbers": "false",
        "include-verse-spans": "false",
    })
    url = f"{_apibible_base_url()}/bibles/{urllib.parse.quote(bible_id)}/chapters/{usfm}.{chapter}?{qs}"
    payload = _apibible_get_json(url, api_key, timeout=12)
    data = payload.get("data") or {}
    meta = payload.get("meta") or {}
    verses = _parse_apibible_content_nodes(data.get("content"), book_id, bname, chapter)
    copyright_txt = re.sub(r"\s+", " ", str(data.get("copyright") or "")).strip()
    fums_info = {
        "fumsId": str(meta.get("fumsId") or ""),
        "fumsJsInclude": str(meta.get("fumsJsInclude") or ""),
        "fumsJs": str(meta.get("fumsJs") or ""),
    }
    return verses, copyright_txt, fums_info


def fetch_or_cache_online_chapter(conn: sqlite3.Connection, ref_id: str, book_id: int, chapter: int) -> dict:
    purge_expired_online_cache(conn)
    item = _online_catalog_item(ref_id)
    canonical_ref = item["ref_id"]
    bname, _ = BOOK_MAP.get(book_id, (f"Libro {book_id}", "AT"))

    # Las consultas oficiales de API.Bible / YouVersion Platform cachean capítulos temporalmente hasta 14 días
    cached = conn.execute(
        "SELECT verses_json, cached_at FROM online_bible_cache WHERE source_ref = ? AND book_id = ? AND chapter = ?",
        (canonical_ref, book_id, chapter),
    ).fetchone()
    if cached and int(time.time()) - int(cached[1] or 0) <= ONLINE_CACHE_TTL_SECONDS:
        days_left = max(1, (int(cached[1] or 0) + ONLINE_CACHE_TTL_SECONDS - int(time.time()) + 86399) // 86400)
        cached_cp = item.get("copyright_holder") or ""
        if item.get("provider") == "yvp" and _yvp_key():
            yvid = item["code"].split(":", 1)[0].strip()
            meta_entry = _YVP_META_CACHE.get(yvid)
            if meta_entry and (time.time() - float(meta_entry.get("ts") or 0) < 3600):
                cached_cp = _yvp_copyright_from_meta(meta_entry.get("meta") or {}, fallback=cached_cp)
            else:
                try:
                    cached_cp = _yvp_copyright_from_meta(_fetch_yvp_bible_meta(yvid, _yvp_key()), fallback=cached_cp)
                except Exception:
                    pass
        return {
            "source_ref": canonical_ref,
            "abbr": item["abbr"],
            "name": item["name"],
            "provider": item["provider"],
            "license_tier": item.get("license_tier", "copyright_temp"),
            "copyright_holder": item.get("copyright_holder") or _resolve_copyright_holder(item["abbr"], item["name"], item["provider"]),
            "copyright": cached_cp,
            "book_id": book_id,
            "book_name": bname,
            "chapter": chapter,
            "cached": True,
            "from_cache": True,
            "expires_in_days": days_left,
            "full_download": bool(item.get("full_download")),
            "verses": json.loads(cached[0]),
        }

    verses_out: list[dict] = []
    copyright_txt = item.get("copyright_holder") or ""
    fums_info: dict = {}
    if item["provider"] == "helloao":
        usfm = BOOK_ID_TO_USFM.get(book_id)
        if not usfm:
            raise ValueError("Libro inválido")
        data = _http_get_json(f"https://bible.helloao.org/api/{item['code']}/{usfm}/{chapter}.json", timeout=8)
        for elem in (data.get("chapter") or {}).get("content") or []:
            if isinstance(elem, dict) and elem.get("type") == "verse":
                vnum = int(elem.get("number") or 0)
                vtxt = _parse_helloao_verse_content(elem.get("content"))
                if vnum and vtxt:
                    verses_out.append({"book_id": book_id, "book_name": bname, "chapter": chapter, "verse": vnum, "text": vtxt})
    elif item["provider"] == "yvp":
        verses_out, c_yvp = _fetch_yvp_chapter(item["code"], book_id, chapter, bname)
        if c_yvp:
            copyright_txt = c_yvp
    elif item["provider"] == "apibible":
        verses_out, c_api, fums_info = _fetch_apibible_chapter(item["code"], book_id, chapter, bname)
        if c_api:
            copyright_txt = c_api
    elif item["provider"] == "youversion":
        used_yvp = False
        if _yvp_key():
            try:
                yvid = item["code"].split(":", 1)[0].strip()
                active_ids = {x["code"].split(":", 1)[0] for x in fetch_yvp_catalog(_yvp_key(), force=False)}
                if yvid in active_ids:
                    verses_out, c_yvp = _fetch_yvp_chapter(item["code"], book_id, chapter, bname)
                    if c_yvp:
                        copyright_txt = c_yvp
                    used_yvp = bool(verses_out)
            except Exception:
                used_yvp = False
        if not used_yvp:
            verses_out = _fetch_youversion_chapter(item["code"], book_id, chapter, bname)
    elif item["provider"] == "biblegateway":
        verses_out = _fetch_biblegateway_chapter(item["code"], book_id, chapter, bname)
    else:
        data = _http_get_json(f"https://bolls.life/get-chapter/{item['code']}/{book_id}/{chapter}/", timeout=8)
        for elem in (data if isinstance(data, list) else []):
            vnum = int(elem.get("verse") or 0)
            vtxt = _strip_html(elem.get("text") or "")
            if vnum and vtxt and "prohibi" not in vtxt.lower()[:45]:
                verses_out.append({"book_id": book_id, "book_name": bname, "chapter": chapter, "verse": vnum, "text": vtxt})

    if not verses_out:
        raise ValueError(f"No se encontraron versículos para {bname} {chapter} en {item['abbr']}")

    # Respeto de límite <500 versículos consecutivos en caché temporal para fuentes licenciadas
    if len(verses_out) < 500:
        conn.execute(
            "INSERT OR REPLACE INTO online_bible_cache(source_ref, book_id, chapter, verses_json, cached_at) VALUES (?, ?, ?, ?, ?)",
            (canonical_ref, book_id, chapter, json.dumps(verses_out, ensure_ascii=False), int(time.time())),
        )
        conn.commit()
    return {
        "source_ref": canonical_ref,
        "abbr": item["abbr"],
        "name": item["name"],
        "provider": item["provider"],
        "license_tier": item.get("license_tier", "copyright_temp"),
        "copyright_holder": item.get("copyright_holder") or _resolve_copyright_holder(item["abbr"], item["name"], item["provider"]),
        "copyright": copyright_txt,
        "fums": fums_info,
        "book_id": book_id,
        "book_name": bname,
        "chapter": chapter,
        "cached": False,
        "from_cache": False,
        "expires_in_days": ONLINE_CACHE_TTL_DAYS,
        "full_download": bool(item.get("full_download")),
        "verses": verses_out,
    }


def list_online_bible_cache(conn: sqlite3.Connection) -> list[dict]:
    """Devuelve los capítulos vigentes en online_bible_cache enriquecidos con expiración (máx. 14 días)."""
    purge_expired_online_cache(conn)
    now = int(time.time())
    rows = conn.execute(
        "SELECT source_ref, book_id, chapter, verses_json, cached_at FROM online_bible_cache ORDER BY cached_at DESC, source_ref ASC, book_id ASC, chapter ASC"
    ).fetchall()
    out: list[dict] = []
    for r in rows:
        source_ref, book_id, chapter, verses_json, cached_at = r[0], int(r[1]), int(r[2]), r[3], int(r[4] or 0)
        try:
            item = _online_catalog_item(source_ref)
            abbr = item.get("abbr") or source_ref
            name = item.get("name") or source_ref
            provider = item.get("provider") or "online"
            full_dl = bool(item.get("full_download"))
            holder = item.get("copyright_holder") or _resolve_copyright_holder(abbr, name, provider)
        except Exception:
            parts = str(source_ref).split(":")
            provider = parts[0] if parts else "online"
            abbr = parts[-1] if parts else source_ref
            name = source_ref
            full_dl = False
            holder = _resolve_copyright_holder(abbr, name, provider)
        bname, _ = BOOK_MAP.get(book_id, (f"Libro {book_id}", "AT"))
        try:
            vcount = len(json.loads(verses_json))
        except Exception:
            vcount = 0
        days_left = max(1, (cached_at + ONLINE_CACHE_TTL_SECONDS - now + 86399) // 86400)
        out.append({
            "source_ref": source_ref,
            "abbr": abbr,
            "name": name,
            "provider": provider,
            "copyright_holder": holder,
            "full_download": full_dl,
            "book_id": book_id,
            "book_name": bname,
            "chapter": chapter,
            "verse_count": vcount,
            "cached_at": cached_at,
            "expires_in_days": days_left,
        })
    return out


def delete_online_bible_cache(
    conn: sqlite3.Connection,
    source_ref: str = "",
    book_id: int = 0,
    chapter: int = 0,
    delete_all: bool = False,
) -> int:
    """Elimina uno o todos los capítulos almacenados en online_bible_cache."""
    if delete_all:
        cur = conn.execute("DELETE FROM online_bible_cache")
    elif source_ref and book_id and chapter:
        cur = conn.execute(
            "DELETE FROM online_bible_cache WHERE source_ref = ? AND book_id = ? AND chapter = ?",
            (source_ref, int(book_id), int(chapter)),
        )
    elif source_ref:
        cur = conn.execute("DELETE FROM online_bible_cache WHERE source_ref = ?", (source_ref,))
    else:
        return 0
    conn.commit()
    return int(cur.rowcount or 0)


def install_online_bible(conn: sqlite3.Connection, ref_id: str) -> dict:
    item = _online_catalog_item(ref_id)
    if not item.get("full_download", item["provider"] in ("helloao", "bolls")):
        raise ValueError(
            f"{item['name']} ({item['abbr']}) solo permite consulta en línea por capítulo debido a restricciones "
            f"editoriales de descarga masiva. Consúltala en 'Biblia → Buscar en Biblias En Línea' y cada capítulo quedará guardado offline."
        )
    verses: list[tuple] = []
    if item["provider"] == "helloao":
        data = _http_get_json(f"https://bible.helloao.org/api/{item['code']}/complete.json", timeout=45)
        for bk in data.get("books") or []:
            bid = int(bk.get("order") or resolve_book_id(bk.get("id")) or 0)
            if not bid:
                continue
            bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
            for ch_wrap in bk.get("chapters") or []:
                ch_obj = ch_wrap.get("chapter") or ch_wrap
                ch = int(ch_obj.get("number") or 0)
                for elem in ch_obj.get("content") or []:
                    if isinstance(elem, dict) and elem.get("type") == "verse":
                        vr = int(elem.get("number") or 0)
                        vtxt = _parse_helloao_verse_content(elem.get("content"))
                        if ch > 0 and vr > 0 and vtxt:
                            verses.append((bid, bname, test, ch, vr, vtxt))
    else:
        data = _http_get_json(f"https://bolls.life/static/translations/{item['code']}.json", timeout=45)
        for elem in (data if isinstance(data, list) else []):
            bid = int(elem.get("book") or 0)
            ch = int(elem.get("chapter") or 0)
            vr = int(elem.get("verse") or 0)
            vtxt = _strip_html(elem.get("text") or "")
            if bid and ch > 0 and vr > 0 and vtxt and "prohibi" not in vtxt.lower()[:45]:
                bname, test = BOOK_MAP.get(bid, (f"Libro {bid}", "AT"))
                verses.append((bid, bname, test, ch, vr, vtxt))

    if len(verses) < 1000:
        raise ValueError(f"La descarga de {item['abbr']} resultó incompleta ({len(verses)} versículos)")

    parsed = {
        "name": item["name"],
        "abbr": item["abbr"],
        "verses": verses,
        "books_count": len({v[0] for v in verses}),
    }
    fname = f"online_{item['code']}_{item['abbr']}.json"
    return import_bible_parsed(conn, parsed, fname, is_default=False, source_kind="online-full", source_ref=ref_id, save_library_copy=True)


def count_stanzas(lyrics: str) -> int:
    clean = (lyrics or "").strip()
    if not clean:
        return 0
    return len([s.strip() for s in re.split(r"\n\s*\n", clean) if s.strip()])


def migrate() -> None:
    if os.path.exists(DB_PATH):
        os.remove(DB_PATH)

    conn = sqlite3.connect(DB_PATH)
    init_schema(conn)

    # 1. Biblias aprobadas (EXCLUYE AMP, NBLA, NBV)
    approved_bibles = [
        ("Reina Valera 1960 - RV1960.bi", True),
        ("Reina Valera 1995 - RV1995.bi", False),
        ("Reina Valera Actualizada (2015) - RVA2015.bi", False),
    ]
    for fname, is_def in approved_bibles:
        fpath = os.path.join(DATA_DIR, "biblias", fname)
        if os.path.exists(fpath):
            res = import_bible_bytes(conn, open(fpath, "rb").read(), fname, is_default=is_def)
            print(f"[Biblia] {res['name']} ({res['abbr']}): {res['verse_count']} versículos")

    # 2. Cancioneros aprobados (EXCLUYE Himnario de Suprema Alabanza a Jesus.js)
    approved_songbooks = [
        ("Cancionero General", "Cancionero_ok.js", True),
        ("Himnos Inspirados - Asambleas de Dios", "Himnos Inspirados - Asambleas de Dios_ok.js", False),
        ("Playlist", "playlist.js", False),
    ]
    now = int(time.time())
    cur = conn.cursor()

    for sb_name, fname, filter_single_stanza in approved_songbooks:
        fpath = os.path.join(DATA_DIR, "cancioneros", fname)
        if not os.path.exists(fpath):
            continue
        raw_songs = parse_songbook_js(fpath)
        cur.execute("INSERT INTO songbooks(name, filename, created_at, is_visible) VALUES (?, ?, ?, 1)", (sb_name, fname, now))
        sb_id = cur.lastrowid

        valid_rows = []
        excluded = []
        for s in raw_songs:
            lyrics = (s.get("le") or "").strip()
            title = (s.get("ti") or "").strip() or "Sin título"
            stanzas = count_stanzas(lyrics)
            if filter_single_stanza and stanzas <= 1:
                excluded.append({
                    "id": s.get("id"),
                    "title": title,
                    "tone": s.get("tono") or "",
                    "stanzas": stanzas,
                    "lyrics": lyrics,
                })
                continue
            if not lyrics:
                continue
            style_val = str(s.get("estilo", "0")).strip() or "0"
            snorm = normalize_phrase(f"{title} {lyrics}")
            valid_rows.append((sb_id, str(s.get("id", "")), title, str(s.get("tono") or ""), style_val, lyrics, now, snorm, ""))

        cur.executemany(
            "INSERT INTO songs(songbook_id, orig_id, title, tone, style, lyrics, updated_at, search_norm, stanza_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            valid_rows,
        )
        print(f"[Cancionero] {sb_name}: {len(valid_rows)} importadas, {len(excluded)} excluidas (<=1 estrofa)")

        if excluded:
            excl_json = os.path.join(BASE_DIR, "scratch", "cancionero_excluidos.json")
            with open(excl_json, "w", encoding="utf-8") as ef:
                json.dump(excluded, ef, ensure_ascii=False, indent=2)

    # 3. Notas, anuncios, configuración y favoritos desde neko/db
    neko_db_path = os.path.join(DATA_DIR, "neko", "db")
    defaults = {
        "nota1": "", "nota2": "", "nota3": "", "nota4": "",
        "nota5": "", "nota6": "", "nota7": "", "nota8": "",
        "anuncio1": "", "anuncio2": "", "anuncio3": "", "anuncio4": "",
        "theme": "light",
        "uicolor": "#880e4f",
        "iluminacion": "51",
        "tamano": "20",
        "textScalePct": "100",
        "fuente": "Inter",
        "anim": "fadeIn",
        "negrilla": "1",
        "autotam": "1",
        "maxtam": "1",
        "mostrarver": "1",
        "mayus": "0",
        "borrartexto": "0",
        "colorlet": "#FFFFFF",
        "colorsom": "rgba(0,0,0,1)",
        "marg_arr": "1.5",
        "marg_aba": "1.5",
        "marg_izq": "2.5",
        "marg_der": "2.5",
        "migration_v17_margins": "1",
        "ajuste": "fill",
        "fondo_actual": "",
        "fondo_tipo": "v",
    }

    if os.path.exists(neko_db_path):
        try:
            old_db = json.loads(open(neko_db_path, encoding="utf-8").read())
            for k in ("nota1", "nota2", "nota3", "nota4", "nota5", "nota6", "nota7", "nota8", "anuncio1", "anuncio2", "anuncio3", "anuncio4"):
                if k in old_db:
                    defaults[k] = old_db[k]
            if "taffy_settings" in old_db:
                ts = json.loads(old_db["taffy_settings"])[0]
                if "opa" in ts and ts["opa"]:
                    defaults["iluminacion"] = str(int(float(ts["opa"][0]) * 100))
                if "colorlet" in ts:
                    defaults["colorlet"] = ts["colorlet"]
                if "colorsom" in ts:
                    defaults["colorsom"] = ts["colorsom"]
                if "fondo" in ts and ts["fondo"]:
                    furl = ts["fondo"].replace("http://localhost:7780", "").replace("http://localhost:7777", "")
                    defaults["fondo_actual"] = furl
                    defaults["fondo_tipo"] = ts.get("fondot", "v")
            if "taffy_favor" in old_db:
                favs = json.loads(old_db["taffy_favor"])
                for idx, fv in enumerate(favs):
                    t_title = (fv.get("ti") or "").strip()
                    sb_fn = fv.get("cancionero") or ""
                    row = cur.execute(
                        "SELECT s.id, sb.name FROM songs s JOIN songbooks sb ON s.songbook_id = sb.id WHERE s.title = ? OR (sb.filename = ? AND s.orig_id = ?) LIMIT 1",
                        (t_title, sb_fn, str(fv.get("id", ""))),
                    ).fetchone()
                    if row:
                        cur.execute(
                            "INSERT INTO favorites(song_id, title, songbook_name, sort_order) VALUES (?, ?, ?, ?)",
                            (row[0], t_title, row[1], idx),
                        )
        except Exception as exc:
            print("Aviso al leer neko/db:", exc)

    cur.executemany(
        "INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)",
        list(defaults.items()),
    )
    conn.commit()
    conn.close()
    print(f"Base de datos SQLite generada en: {DB_PATH}")


if __name__ == "__main__":
    migrate()
