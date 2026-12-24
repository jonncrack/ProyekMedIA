"""
Motor offline de lectura bíblica TTS para ProyekMedIA (v1.9.0).

Arquitectura 100% local, sin claves API ni dependencias de nube:
- Sintetiza en español mediante Kyutai PocketTTS (pesos ungated MIT cacheados).
- Ejecuta la inferencia PyTorch en un subproceso persistente perezoso Python 3.12+
  (`.venv_tts/bin/python pocket_worker.py`), preservando compatibilidad del
  servidor principal con Python 3.9 + PyMuPDF (`fitz`).
- Normaliza ortografía bíblica (ej. Jehová -> Jeobá, YHWH -> Yahvé) y
  postprocesa a MP3 24 kHz mono normalizado (-16 LUFS) con soporte de velocidad.
"""

from __future__ import annotations

import asyncio
import atexit
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any

import platform_utils

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

POCKET_MODEL_ID = "pocket-spanish-v1"
TTS_AUDIO_PROFILE = "af4"

POCKET_VOICES: dict[str, dict[str, str]] = {
    "jonn": {
        "id": "jonn",
        "label": "Jonathan · El Salvador (Offline)",
        "gender": "M",
        "engine": "pocket",
        "filename": "jonn_es.safetensors",
    },
    "lola": {
        "id": "lola",
        "label": "Lola · Latinoamérica (Offline)",
        "gender": "F",
        "engine": "pocket",
        "filename": "lola_es.safetensors",
    },
}

EDGE_VOICES: dict[str, dict[str, str]] = {
    "latam_alonso": {
        "id": "latam_alonso",
        "label": "Alonso · Latinoamérica (Recomendada)",
        "voice": "es-US-AlonsoNeural",
        "rate": "-4%",
        "gender": "M",
        "engine": "edge",
        "fallback_pocket": "jonn",
    },
    "sv_rodrigo": {
        "id": "sv_rodrigo",
        "label": "Rodrigo · El Salvador",
        "voice": "es-SV-RodrigoNeural",
        "rate": "-4%",
        "gender": "M",
        "engine": "edge",
        "fallback_pocket": "jonn",
    },
    "sv_lorena": {
        "id": "sv_lorena",
        "label": "Lorena · El Salvador",
        "voice": "es-SV-LorenaNeural",
        "rate": "-4%",
        "gender": "F",
        "engine": "edge",
        "fallback_pocket": "lola",
    },
    "latam_dalia": {
        "id": "latam_dalia",
        "label": "Dalia · Latinoamérica",
        "voice": "es-MX-DaliaNeural",
        "rate": "-4%",
        "gender": "F",
        "engine": "edge",
        "fallback_pocket": "lola",
    },
}


def is_edge_tts_available() -> bool:
    try:
        import edge_tts  # noqa: F401
        return True
    except Exception:
        return False

def personal_voices_enabled() -> bool:
    """Las voces clonadas personales solo se activan bajo bandera explícita de entorno."""
    return (
        os.environ.get("PROYEKMEDIA_ENABLE_PERSONAL_VOICES") == "1"
        or os.environ.get("HF_HUB_OFFLINE") == "1"
    )


DEFAULT_TTS_SETTINGS: dict[str, str] = {
    "tts_enabled": "0",
    "tts_engine": "edge",
    "tts_voice_preset": "latam_alonso",
    "tts_announce_ref": "0",
    "tts_speed": "1.0",
    "tts_volume": "1.0",
}

# Diccionario fonético base validado con PocketTTS español + faster-whisper:
# "Jehová" aislado suele pronunciarse como "que vais"; "Jeobá" genera /xeoˈβa/ fiel.
BASE_BIBLE_PHONETICS: dict[str, str] = {
    "Jehová": "Jeobá",
    "Jehova": "Jeobá",
    "jehová": "jeobá",
    "YHWH": "Yahvé",
    "IHVH": "Yahvé",
    "Sabaot": "Sabaót",
    "Selah": "Selá",
    "Hosanna": "Osana",
    "hosanna": "osana",
    "Maranatha": "Maranata",
    "Marana tha": "Maranata",
    "Abba": "Abá",
    "Isaac": "Isáac",
    "Beelzebú": "Belcebú",
    # Evita que PocketTTS debilite/aspire la 'c' de "Dice" inicial ("Di-ce" -> "Dije").
    "Dice": "Disse",
    # Monosílabos con tilde arcaica RV1960 -> forma RAE actual para usar tokens nativos
    "dí": "di",
    "Dí": "Di",
    "fé": "fe",
    "Fé": "Fe",
    "fué": "fue",
    "Fué": "Fue",
    "vió": "vio",
    "Vió": "Vio",
    "dió": "dio",
    "Dió": "Dio",
    "fuí": "fui",
    "Fuí": "Fui",
    # Evita que adjetivos con diptongo (-ia) se lean como verbo en imperfecto (-ía) y refuerza acento en nombres propios
    "sabia": "sábia",
    "Sabia": "Sábia",
    "sabias": "sábias",
    "Sabias": "Sábias",
    "Arioc": "Arióc",
}

_FFMPEG_BASE_TAIL = "adelay=60|60,apad=pad_dur=0.06,loudnorm=I=-16:TP=-1.5:LRA=11"
_FFMPEG_SILENCE_TRIM_HEAD = (
    "silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.14:window=0.02,"
    "areverse,silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.15:window=0.02,areverse,"
)

_KEY_LOCKS_MUTEX = threading.Lock()
_KEY_LOCKS: dict[str, threading.Lock] = {}
_DB_WRITE_LOCK = threading.Lock()


def _lock_for_key(key: str) -> threading.Lock:
    with _KEY_LOCKS_MUTEX:
        lk = _KEY_LOCKS.get(key)
        if lk is None:
            lk = threading.Lock()
            _KEY_LOCKS[key] = lk
        return lk


def find_ffmpeg_bin(name: str) -> str | None:
    return platform_utils.find_bundled_or_system_bin(name, base_dir=BASE_DIR)


def resolve_worker_python() -> str | None:
    candidates = [
        os.environ.get("PROYEKMEDIA_TTS_PYTHON", ""),
        os.path.join(BASE_DIR, ".venv_tts", "Scripts", "python.exe"),
        os.path.join(BASE_DIR, ".venv_tts", "bin", "python"),
        os.path.join(BASE_DIR, ".venv_tts", "bin", "python3"),
    ]
    for cand in candidates:
        if cand and os.path.isfile(cand) and (sys.platform == "win32" or os.access(cand, os.X_OK)):
            return cand
    return None


def resolve_worker_script() -> str | None:
    override = os.environ.get("PROYEKMEDIA_TTS_WORKER", "")
    if override and os.path.isfile(override):
        return override
    path = os.path.join(BASE_DIR, "pocket_worker.py")
    return path if os.path.isfile(path) else None


def normalize_voice_preset(preset_id: str | None) -> str:
    clean = str(preset_id or "").strip().lower()
    if clean in EDGE_VOICES:
        return clean
    if personal_voices_enabled():
        if clean in POCKET_VOICES:
            return clean
        return "jonn"
    if clean == "lola":
        return "sv_lorena"
    return "latam_alonso"


def normalize_speed(speed_val: str | float | int | None) -> float:
    try:
        sp = float(speed_val if speed_val is not None else 1.0)
    except (TypeError, ValueError):
        sp = 1.0
    return max(0.75, min(1.50, round(sp, 2)))


def resolve_voice_path(preset_id: str | None, audio_dir: str | None = None) -> str:
    clean_id = normalize_voice_preset(preset_id)
    filename = POCKET_VOICES[clean_id]["filename"]
    search_dirs: list[str] = []
    lib_env = os.environ.get("PROYEKMEDIA_LIB_DIR", "").strip()
    if lib_env:
        search_dirs.append(os.path.join(lib_env, "tts_voices"))
    if audio_dir:
        search_dirs.append(os.path.join(os.path.dirname(os.path.abspath(audio_dir)), "tts_voices"))
    search_dirs.append(os.path.join(BASE_DIR, "biblioteca", "tts_voices"))

    seen: set[str] = set()
    for folder in search_dirs:
        norm_dir = os.path.abspath(folder)
        if norm_dir in seen:
            continue
        seen.add(norm_dir)
        cand = os.path.join(norm_dir, filename)
        if os.path.isfile(cand):
            return cand

    raise RuntimeError(f"Archivo de voz offline no encontrado: {filename}")


def is_pocket_tts_ready(audio_dir: str | None = None) -> tuple[bool, str]:
    py_bin = resolve_worker_python()
    if not py_bin:
        return False, "Falta entorno .venv_tts (Python 3.12)"
    worker = resolve_worker_script()
    if not worker:
        return False, "Falta pocket_worker.py"
    try:
        resolve_voice_path("jonn", audio_dir=audio_dir)
    except Exception as exc:
        return False, str(exc)
    return True, "Motor offline listo (sin API Key)"


class _PocketWorkerClient:
    """Cliente persistente hilo-seguro por tubería JSON-lines con el worker PocketTTS."""

    def __init__(self) -> None:
        self._io_lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._next_id = 1
        atexit.register(self.shutdown)

    def _ensure_proc(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        py_bin = resolve_worker_python()
        worker = resolve_worker_script()
        if not py_bin or not worker:
            raise RuntimeError(
                "El motor de voz offline no está disponible (.venv_tts o pocket_worker.py faltante)."
            )
        env = dict(os.environ)
        env["PYTHONUNBUFFERED"] = "1"
        self._proc = subprocess.Popen(
            [py_bin, "-u", worker],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            cwd=BASE_DIR,
            env=env,
        )
        return self._proc

    def shutdown(self) -> None:
        with self._io_lock:
            proc = self._proc
            self._proc = None
        if proc is None:
            return
        try:
            if proc.poll() is None and proc.stdin:
                proc.stdin.write(json.dumps({"id": 0, "cmd": "shutdown"}) + "\n")
                proc.stdin.flush()
                proc.wait(timeout=2.0)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def _call_once(self, payload: dict[str, Any]) -> dict[str, Any]:
        proc = self._ensure_proc()
        if not proc.stdin or not proc.stdout:
            raise RuntimeError("Pipes del worker TTS no disponibles.")
        req_id = self._next_id
        self._next_id += 1
        req = dict(payload, id=req_id)
        proc.stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        raw_line = proc.stdout.readline()
        if not raw_line:
            err_tail = ""
            if proc.stderr:
                try:
                    err_tail = proc.stderr.read()[-400:].strip()
                except Exception:
                    pass
            raise RuntimeError(f"Worker PocketTTS cerró inesperadamente. {err_tail}".strip())
        resp = json.loads(raw_line)
        if not resp.get("ok"):
            raise RuntimeError(resp.get("error") or "Error desconocido en PocketTTS")
        return resp

    def synthesize(self, text: str, voice_path: str, out_wav_path: str) -> dict[str, Any]:
        with self._io_lock:
            last_exc: Exception | None = None
            for attempt in range(2):
                try:
                    return self._call_once(
                        {
                            "cmd": "synth",
                            "text": text,
                            "voice_path": voice_path,
                            "out_path": out_wav_path,
                        }
                    )
                except (BrokenPipeError, OSError, json.JSONDecodeError, RuntimeError) as exc:
                    last_exc = exc
                    proc = self._proc
                    if proc is not None and proc.poll() is not None and attempt == 0:
                        self._proc = None
                        continue
                    if isinstance(exc, BrokenPipeError) and attempt == 0:
                        self._proc = None
                        continue
                    raise
            assert last_exc is not None
            raise last_exc


_WORKER_CLIENT = _PocketWorkerClient()


def shutdown_tts_worker() -> None:
    _WORKER_CLIENT.shutdown()


def load_tts_settings(conn: sqlite3.Connection) -> dict[str, str]:
    rows = conn.execute("SELECT key, value FROM settings WHERE key LIKE 'tts_%'").fetchall()
    cfg = dict(DEFAULT_TTS_SETTINGS)
    for r in rows:
        k = str(r[0])
        if k in DEFAULT_TTS_SETTINGS:
            cfg[k] = "" if r[1] is None else str(r[1])
    cfg["tts_voice_preset"] = normalize_voice_preset(cfg.get("tts_voice_preset"))
    cfg["tts_engine"] = "edge" if cfg["tts_voice_preset"] in EDGE_VOICES else "pocket"
    cfg["tts_speed"] = f"{normalize_speed(cfg.get('tts_speed')):.2f}".rstrip("0").rstrip(".") or "1.0"
    if "." not in cfg["tts_speed"]:
        cfg["tts_speed"] += ".0"
    return cfg


def build_public_tts_config(conn: sqlite3.Connection, audio_dir: str | None = None) -> dict[str, Any]:
    cfg = load_tts_settings(conn)
    pers = personal_voices_enabled()
    ready, status_msg = is_pocket_tts_ready(audio_dir=audio_dir) if pers else (False, "Modo ligero con caché MP3 y respaldo del sistema")
    edge_ok = is_edge_tts_available()
    all_voices = [dict(v) for v in EDGE_VOICES.values()]
    if pers:
        all_voices += [dict(v) for v in POCKET_VOICES.values()]
    cfg["capabilities"] = {
        "offline": True,
        "pocket_ready": ready,
        "edge_ready": edge_ok,
        "browser_fallback": True,
        "status_message": status_msg,
        "ffmpeg": bool(find_ffmpeg_bin("ffmpeg")),
        "ffprobe": bool(find_ffmpeg_bin("ffprobe")),
        "voices": all_voices,
    }
    return cfg


def load_personal_phonetic_dict(audio_dir: str | None) -> dict[str, str]:
    if not audio_dir:
        return {}
    path = os.path.join(audio_dir, "diccionario_personal.json")
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return {str(k).strip(): str(v).strip() for k, v in data.items() if str(k).strip() and str(v).strip()}
    except Exception:
        pass
    return {}


def apply_phonetic_normalizer(
    text: str,
    audio_dir: str | None = None,
    custom_dict: dict[str, str] | None = None,
) -> str:
    merged = dict(BASE_BIBLE_PHONETICS)
    if audio_dir:
        merged.update(load_personal_phonetic_dict(audio_dir))
    if custom_dict:
        merged.update(custom_dict)
    out = text
    for term in sorted(merged.keys(), key=len, reverse=True):
        repl = merged[term]
        pattern = r"\b" + re.escape(term) + r"\b"
        out = re.sub(pattern, repl, out)
    return out


def prepare_bible_tts_text(
    text: str,
    book_name: str = "",
    chapter: int = 0,
    verse: int = 0,
    announce_ref: bool = False,
    audio_dir: str | None = None,
) -> str:
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    if not cleaned:
        return ""
    # Normaliza puntuación final evitando ',,', ',.', ';.' o ':.' al final de versículo.
    cleaned = re.sub(r"[\s]+", " ", cleaned).strip()
    if re.search(r"[,;:]+$", cleaned):
        cleaned = re.sub(r"[,;:]+$", ".", cleaned)
    elif cleaned[-1] not in ".?!…":
        cleaned += "."

    # Prosodia dialogal: convierte ';' interno en pausa suave ',' y ':' interno en pausa clara '.'
    cleaned = re.sub(r"\s*;\s*", ", ", cleaned)
    cleaned = re.sub(r"\s*:\s+", ". ", cleaned)

    # Formas arcaicas RV1960 (llanas sin tilde) -> acento fonético explícito para PocketTTS
    cleaned = re.sub(r"\b([a-záéíóúüñ]{2,})iereis\b", r"\1iéreis", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b([a-záéíóúüñ]{2,})areis\b", r"\1áreis", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b([a-záéíóúüñ]{2,})(?<!i)ereis\b", r"\1éreis", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b([a-záéíóúüñ]{2,})cidme\b", r"\1cídme", cleaned, flags=re.IGNORECASE)

    # Normaliza inicio con "dice/Dice" antes del diccionario para evitar "Dije"
    cleaned = re.sub(r"^([\s¡¿\"'«—\-]*)(?:dice)\b", r"\1Disse", cleaned, flags=re.IGNORECASE)
    cleaned = apply_phonetic_normalizer(cleaned, audio_dir=audio_dir)

    if announce_ref and book_name and chapter and verse:
        clean_book = apply_phonetic_normalizer(str(book_name).strip(), audio_dir=audio_dir)
        return f"{clean_book}, capítulo {int(chapter)}, versículo {int(verse)}. {cleaned}"
    return cleaned


def probe_duration_ms(audio_path: str) -> int:
    ffprobe = find_ffmpeg_bin("ffprobe")
    if not ffprobe or not os.path.isfile(audio_path):
        return 0
    try:
        res = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                audio_path,
            ],
            capture_output=True,
            text=True,
            timeout=10,
            **platform_utils.popen_silent_kwargs(),
        )
        if res.returncode == 0 and res.stdout.strip():
            return max(0, int(float(res.stdout.strip()) * 1000))
    except Exception:
        pass
    return 0


def _build_ffmpeg_filters(speed: float) -> tuple[str, str]:
    atempo = f"atempo={speed:.3f}," if abs(speed - 1.0) >= 0.01 else ""
    trim_filter = f"{atempo}{_FFMPEG_SILENCE_TRIM_HEAD}{_FFMPEG_BASE_TAIL}"
    safe_filter = f"{atempo}{_FFMPEG_BASE_TAIL}"
    return trim_filter, safe_filter


def postprocess_audio_file(in_wav_path: str, out_mp3_path: str, speed: float = 1.0) -> int:
    os.makedirs(os.path.dirname(out_mp3_path), exist_ok=True)
    ffmpeg = find_ffmpeg_bin("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg es necesario para normalizar y codificar audio MP3 offline.")

    tmp_out = os.path.join(
        os.path.dirname(out_mp3_path),
        f".tmp_{threading.get_ident()}_{os.path.basename(out_mp3_path)}",
    )
    trim_filter, safe_filter = _build_ffmpeg_filters(normalize_speed(speed))
    try:
        for idx, af_filter in enumerate((trim_filter, safe_filter)):
            res = subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-i",
                    in_wav_path,
                    "-af",
                    af_filter,
                    "-f",
                    "mp3",
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "4",
                    "-ar",
                    "24000",
                    "-ac",
                    "1",
                    tmp_out,
                ],
                capture_output=True,
                timeout=30,
                **platform_utils.popen_silent_kwargs(),
            )
            if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 256:
                dur = probe_duration_ms(tmp_out)
                # Evitar silencios excesivamente recortados en versículos cortos
                if idx == 0 and dur > 0 and dur < 220 and probe_duration_ms(in_wav_path) >= 400:
                    continue
                os.replace(tmp_out, out_mp3_path)
                return dur
        raise RuntimeError("No se pudo normalizar el audio generado con ffmpeg.")
    finally:
        if os.path.isfile(tmp_out):
            try:
                os.remove(tmp_out)
            except OSError:
                pass


def compute_cache_key(
    engine: str,
    model: str,
    voice_id: str,
    speed_str: str,
    normalized_text: str,
) -> str:
    payload = "|".join([engine, model, voice_id, speed_str, TTS_AUDIO_PROFILE, normalized_text])
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def _record_verse_cache_map(
    conn: sqlite3.Connection,
    source_ref: str,
    book_id: int,
    chapter: int,
    verse: int,
    cache_key: str,
) -> None:
    if not source_ref or book_id <= 0 or chapter <= 0 or verse <= 0:
        return
    conn.execute(
        """
        INSERT OR REPLACE INTO bible_tts_verse_map (source_ref, book_id, chapter, verse, cache_key)
        VALUES (?, ?, ?, ?, ?)
        """,
        (source_ref, int(book_id), int(chapter), int(verse), cache_key),
    )


def _prepare_neural_bible_text(
    text: str,
    book_name: str = "",
    chapter: int = 0,
    verse: int = 0,
    announce_ref: bool = False,
) -> str:
    raw = str(text or "").strip()
    if not raw:
        return ""
    raw = raw.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    raw = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", raw)
    raw = re.sub(r"\s+", " ", raw).strip()
    if announce_ref and book_name and chapter > 0 and verse > 0:
        raw = f"{book_name}, capítulo {chapter}, versículo {verse}. {raw}"
    return raw


def _synthesize_edge_to_file(text: str, voice_id: str, out_raw_mp3: str, rate: str = "-4%") -> None:
    import edge_tts

    async def _run() -> None:
        comm = edge_tts.Communicate(text, voice_id, rate=rate)
        await asyncio.wait_for(comm.save(out_raw_mp3), timeout=20.0)

    asyncio.run(_run())


def synthesize_or_get_cached_verse(
    conn: sqlite3.Connection,
    audio_dir: str,
    text: str,
    source_ref: str = "",
    book_id: int = 0,
    book_name: str = "",
    chapter: int = 0,
    verse: int = 0,
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    os.makedirs(audio_dir, exist_ok=True)
    cfg = load_tts_settings(conn)
    if overrides:
        for k, v in overrides.items():
            if v is not None:
                cfg[str(k)] = str(v).strip()

    voice_preset = normalize_voice_preset(cfg.get("tts_voice_preset"))
    speed = normalize_speed(cfg.get("tts_speed"))
    speed_str = f"{speed:.2f}"
    announce_ref = cfg.get("tts_announce_ref", "0") == "1"

    is_edge_voice = voice_preset in EDGE_VOICES
    if is_edge_voice:
        edge_meta = EDGE_VOICES[voice_preset]
        normalized_text = _prepare_neural_bible_text(
            text=text,
            book_name=book_name,
            chapter=chapter,
            verse=verse,
            announce_ref=announce_ref,
        )
        engine_name = "edge"
        model_id = edge_meta["voice"]
    else:
        normalized_text = prepare_bible_tts_text(
            text=text,
            book_name=book_name,
            chapter=chapter,
            verse=verse,
            announce_ref=announce_ref,
            audio_dir=audio_dir,
        )
        engine_name = "pocket"
        model_id = POCKET_MODEL_ID

    if not normalized_text:
        raise ValueError("Texto bíblico vacío para sintetizar")

    ck = compute_cache_key(engine_name, model_id, voice_preset, speed_str, normalized_text)
    filename = f"{ck}.mp3"
    out_path = os.path.join(audio_dir, filename)

    lk = _lock_for_key(ck)
    with lk:
        row = conn.execute(
            "SELECT file_path, duration_ms FROM bible_tts_cache WHERE cache_key = ?",
            (ck,),
        ).fetchone()
        if row and os.path.isfile(out_path):
            dur = int(row["duration_ms"] if isinstance(row, sqlite3.Row) else row[1])
            with _DB_WRITE_LOCK:
                _record_verse_cache_map(conn, source_ref, book_id, chapter, verse, ck)
                conn.commit()
            return {
                "cache_key": ck,
                "audio_url": f"/tts_audio/{filename}",
                "file_path": out_path,
                "duration_ms": dur,
                "cached": True,
                "engine_used": engine_name,
                "model_used": model_id,
                "voice_used": voice_preset,
                "normalized_text": normalized_text,
            }

        if is_edge_voice:
            fd, tmp_raw = tempfile.mkstemp(prefix="edge_raw_", suffix=".mp3", dir=audio_dir)
            os.close(fd)
            try:
                _synthesize_edge_to_file(normalized_text, model_id, tmp_raw, rate=EDGE_VOICES[voice_preset].get("rate", "-4%"))
                dur_ms = postprocess_audio_file(tmp_raw, out_path, speed=speed)
            except Exception:
                if os.path.isfile(tmp_raw):
                    try:
                        os.remove(tmp_raw)
                    except OSError:
                        pass
                if personal_voices_enabled() and is_pocket_tts_ready(audio_dir=audio_dir)[0]:
                    fallback_preset = EDGE_VOICES[voice_preset].get("fallback_pocket", "jonn")
                    fb_ov = dict(overrides or {})
                    fb_ov["tts_voice_preset"] = fallback_preset
                    return synthesize_or_get_cached_verse(
                        conn=conn,
                        audio_dir=audio_dir,
                        text=text,
                        source_ref=source_ref,
                        book_id=book_id,
                        book_name=book_name,
                        chapter=chapter,
                        verse=verse,
                        overrides=fb_ov,
                    )
                return {
                    "cache_key": ck,
                    "audio_url": "",
                    "file_path": "",
                    "duration_ms": 0,
                    "cached": False,
                    "fallback_browser_tts": True,
                    "spoken_text": normalized_text,
                    "engine_used": "browser_fallback",
                    "model_used": "speechSynthesis",
                    "voice_used": "system_es",
                    "normalized_text": normalized_text,
                }
            finally:
                if os.path.isfile(tmp_raw):
                    try:
                        os.remove(tmp_raw)
                    except OSError:
                        pass
        else:
            voice_path = resolve_voice_path(voice_preset, audio_dir=audio_dir)
            fd, tmp_wav = tempfile.mkstemp(prefix="pocket_raw_", suffix=".wav", dir=audio_dir)
            os.close(fd)
            try:
                _WORKER_CLIENT.synthesize(normalized_text, voice_path, tmp_wav)
                dur_ms = postprocess_audio_file(tmp_wav, out_path, speed=speed)
            finally:
                if os.path.isfile(tmp_wav):
                    try:
                        os.remove(tmp_wav)
                    except OSError:
                        pass

        now_ts = int(time.time())
        with _DB_WRITE_LOCK:
            conn.execute(
                """
                INSERT OR REPLACE INTO bible_tts_cache (
                    cache_key, source_ref, book_id, chapter, verse,
                    engine, model, voice_id, normalized_text, file_path, duration_ms, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ck,
                    source_ref,
                    int(book_id),
                    int(chapter),
                    int(verse),
                    engine_name,
                    model_id,
                    voice_preset,
                    normalized_text,
                    filename,
                    int(dur_ms),
                    now_ts,
                ),
            )
            _record_verse_cache_map(conn, source_ref, book_id, chapter, verse, ck)
            conn.commit()

        return {
            "cache_key": ck,
            "audio_url": f"/tts_audio/{filename}",
            "file_path": out_path,
            "duration_ms": int(dur_ms),
            "cached": False,
            "engine_used": engine_name,
            "model_used": model_id,
            "voice_used": voice_preset,
            "normalized_text": normalized_text,
        }


def count_chapter_cached_verses(
    conn: sqlite3.Connection,
    audio_dir: str,
    source_ref: str,
    book_id: int,
    chapter: int,
    total_verses: int = 0,
) -> dict[str, Any]:
    rows = conn.execute(
        """
        SELECT DISTINCT m.verse, c.file_path
        FROM bible_tts_verse_map m
        JOIN bible_tts_cache c ON c.cache_key = m.cache_key
        WHERE m.source_ref = ? AND m.book_id = ? AND m.chapter = ? AND m.verse > 0
        UNION
        SELECT DISTINCT verse, file_path
        FROM bible_tts_cache
        WHERE source_ref = ? AND book_id = ? AND chapter = ? AND verse > 0
        """,
        (source_ref, int(book_id), int(chapter), source_ref, int(book_id), int(chapter)),
    ).fetchall()
    cached_verses: set[int] = set()
    for r in rows:
        verse_num = int(r[0])
        rel = str(r[1])
        if rel and os.path.isfile(os.path.join(audio_dir, rel)):
            cached_verses.add(verse_num)
    tot = int(total_verses or len(cached_verses))
    antifonal_targets = {v for v in range(1, tot + 1) if v % 2 == 0 or v == tot} if tot > 0 else set()
    antifonal_ready = len(cached_verses & antifonal_targets) if antifonal_targets else 0
    return {
        "cached_verses": len(cached_verses),
        "total_verses": tot,
        "verse_numbers": sorted(cached_verses),
        "antifonal_ready": antifonal_ready,
        "antifonal_total": len(antifonal_targets),
    }


def clear_tts_cache(
    conn: sqlite3.Connection,
    audio_dir: str,
    source_ref: str = "",
    book_id: int = 0,
    chapter: int = 0,
) -> int:
    with _DB_WRITE_LOCK:
        if source_ref and book_id and chapter:
            rows = conn.execute(
                """
                SELECT DISTINCT c.cache_key, c.file_path
                FROM bible_tts_cache c
                WHERE c.source_ref = ? AND c.book_id = ? AND c.chapter = ?
                UNION
                SELECT DISTINCT c.cache_key, c.file_path
                FROM bible_tts_verse_map m
                JOIN bible_tts_cache c ON c.cache_key = m.cache_key
                WHERE m.source_ref = ? AND m.book_id = ? AND m.chapter = ?
                """,
                (source_ref, int(book_id), int(chapter), source_ref, int(book_id), int(chapter)),
            ).fetchall()
            conn.execute(
                "DELETE FROM bible_tts_verse_map WHERE source_ref = ? AND book_id = ? AND chapter = ?",
                (source_ref, int(book_id), int(chapter)),
            )
            conn.execute(
                "DELETE FROM bible_tts_cache WHERE source_ref = ? AND book_id = ? AND chapter = ?",
                (source_ref, int(book_id), int(chapter)),
            )
        else:
            rows = conn.execute("SELECT cache_key, file_path FROM bible_tts_cache").fetchall()
            conn.execute("DELETE FROM bible_tts_verse_map")
            conn.execute("DELETE FROM bible_tts_cache")
        conn.commit()

    removed = 0
    for r in rows:
        rel = str(r[1])
        if rel:
            fp = os.path.join(audio_dir, rel)
            if os.path.isfile(fp):
                try:
                    os.remove(fp)
                    removed += 1
                except OSError:
                    pass
    return removed


def select_verses_for_mode(verses: list[dict[str, Any]], mode: str = "all") -> list[dict[str, Any]]:
    if (mode or "all").strip().lower() != "antifonal":
        return list(verses)
    out: list[dict[str, Any]] = []
    last_idx = len(verses) - 1
    for i, item in enumerate(verses):
        try:
            vnum = int(item.get("verse") or 0)
        except (TypeError, ValueError):
            vnum = 0
        if vnum > 0 and (vnum % 2 == 0 or i == last_idx):
            out.append(item)
    return out


class ChapterPrepareManager:
    """Gestor serial en segundo plano para pre-generación por capítulo / lectura antifonal."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._cancel_event: threading.Event | None = None
        self._state: dict[str, Any] = {
            "job_id": "",
            "status": "idle",
            "mode": "all",
            "source_ref": "",
            "book_id": 0,
            "book_name": "",
            "chapter": 0,
            "total": 0,
            "done": 0,
            "completed": 0,
            "cached_hits": 0,
            "synthesized": 0,
            "failed": 0,
            "last_error": "",
            "current_verse": 0,
        }

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def cancel(self) -> dict[str, Any]:
        with self._lock:
            if self._cancel_event:
                self._cancel_event.set()
            if self._state["status"] == "running":
                self._state["status"] = "cancelled"
            return dict(self._state)

    def start(
        self,
        db_path: str,
        audio_dir: str,
        source_ref: str,
        book_id: int,
        book_name: str,
        chapter: int,
        verses: list[dict[str, Any]],
        mode: str = "all",
    ) -> dict[str, Any]:
        clean_mode = "antifonal" if (mode or "").strip().lower() == "antifonal" else "all"
        queue_list = select_verses_for_mode(verses, clean_mode)

        with self._lock:
            if self._cancel_event:
                self._cancel_event.set()
            old_thread = self._thread
        if old_thread and old_thread.is_alive():
            old_thread.join(timeout=2.5)

        cancel_ev = threading.Event()
        job_id = f"{source_ref}:{book_id}:{chapter}:{clean_mode}:{int(time.time() * 1000)}"
        with self._lock:
            self._cancel_event = cancel_ev
            self._state = {
                "job_id": job_id,
                "status": "running",
                "mode": clean_mode,
                "source_ref": source_ref,
                "book_id": int(book_id),
                "book_name": book_name,
                "chapter": int(chapter),
                "total": len(queue_list),
                "done": 0,
                "completed": 0,
                "cached_hits": 0,
                "synthesized": 0,
                "failed": 0,
                "last_error": "",
                "current_verse": 0,
            }

        def _worker_run() -> None:
            conn = sqlite3.connect(db_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            try:
                for item in queue_list:
                    if cancel_ev.is_set():
                        break
                    vnum = int(item.get("verse") or 0)
                    vtxt = str(item.get("text") or "").strip()
                    with self._lock:
                        self._state["current_verse"] = vnum
                    if not vtxt:
                        with self._lock:
                            self._state["done"] += 1
                            self._state["completed"] = self._state["done"]
                        continue
                    try:
                        res = synthesize_or_get_cached_verse(
                            conn=conn,
                            audio_dir=audio_dir,
                            text=vtxt,
                            source_ref=source_ref,
                            book_id=int(book_id),
                            book_name=str(item.get("book_name") or book_name),
                            chapter=int(chapter),
                            verse=vnum,
                        )
                        with self._lock:
                            self._state["done"] += 1
                            self._state["completed"] = self._state["done"]
                            if res.get("cached"):
                                self._state["cached_hits"] += 1
                            else:
                                self._state["synthesized"] += 1
                    except Exception as exc:
                        with self._lock:
                            self._state["done"] += 1
                            self._state["completed"] = self._state["done"]
                            self._state["failed"] += 1
                            self._state["last_error"] = str(exc)[:220]
            finally:
                conn.close()
                with self._lock:
                    if self._state.get("job_id") == job_id:
                        if cancel_ev.is_set():
                            self._state["status"] = "cancelled"
                        elif self._state["failed"] > 0 and self._state["completed"] == self._state["failed"]:
                            self._state["status"] = "error"
                        else:
                            self._state["status"] = "done"

        th = threading.Thread(target=_worker_run, daemon=True, name="tts-chapter-prep")
        with self._lock:
            self._thread = th
        th.start()
        return self.get_status()
