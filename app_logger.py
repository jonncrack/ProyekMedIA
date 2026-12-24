"""Sistema de registro persistente y exportación de logs para diagnóstico en Windows/macOS/Linux."""
from __future__ import annotations

import ctypes
import datetime
import faulthandler
import io
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import platform
import re
import sys
import threading
import time
import zipfile
from typing import Any

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

_LOG_LOCK = threading.Lock()
_INITIALIZED_COMPONENT = ""
_SERVER_LOGGER: logging.Logger | None = None
_CRASH_LOGGER: logging.Logger | None = None
_CLIENT_LOGGER: logging.Logger | None = None
_FAULT_FH: Any = None


def get_logs_dir() -> str:
    env_dir = (os.environ.get("PROYEKMEDIA_LOGS_DIR") or "").strip()
    path = os.path.abspath(os.path.expanduser(env_dir)) if env_dir else os.path.join(BASE_DIR, "logs")
    os.makedirs(path, exist_ok=True)
    return path


def redact_sensitive(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"(/Users/|/home/)[^/\s\"']+", r"\1<user>", s)
    s = re.sub(r"([A-Za-z]:\\Users\\)[^\\\s\"']+", r"\1<user>", s)
    s = re.sub(r"(?i)(token|secret|password|apikey|api_key)\s*[=:]\s*[^\s,&;\"']+", r"\1=[REDACTED]", s)
    return s


def safe_stdio() -> None:
    """Evita caídas por sys.stdout/stderr None (pythonw.exe en Windows) o errores cp1252."""
    for attr in ("stdout", "stderr"):
        stream = getattr(sys, attr, None)
        if stream is None:
            try:
                setattr(sys, attr, open(os.devnull, "w", encoding="utf-8", errors="replace"))
            except Exception:
                pass
        else:
            reconf = getattr(stream, "reconfigure", None)
            if callable(reconf):
                try:
                    reconf(encoding="utf-8", errors="replace")
                except Exception:
                    pass


def get_hardware_snapshot() -> dict[str, Any]:
    info: dict[str, Any] = {
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "cpu_count": os.cpu_count() or 2,
        "ram_gb": None,
    }
    try:
        if sys.platform == "win32":
            class _MemStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = _MemStatusEx()
            stat.dwLength = ctypes.sizeof(_MemStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                info["ram_gb"] = round(stat.ullTotalPhys / (1024 ** 3), 2)
                info["ram_avail_gb"] = round(stat.ullAvailPhys / (1024 ** 3), 2)
                info["ram_load_pct"] = int(stat.dwMemoryLoad)
        elif hasattr(os, "sysconf"):
            pages = os.sysconf("SC_PHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            if isinstance(pages, int) and isinstance(page_size, int) and pages > 0:
                info["ram_gb"] = round((pages * page_size) / (1024 ** 3), 2)
    except Exception:
        pass
    return info


def is_constrained_hardware(hw: dict[str, Any] | None = None) -> bool:
    snap = hw or get_hardware_snapshot()
    cpus = int(snap.get("cpu_count") or 4)
    ram = snap.get("ram_gb")
    if cpus <= 4:
        return True
    if isinstance(ram, (int, float)) and ram <= 8.5:
        return True
    return False


def _make_rotating_logger(name: str, filepath: str, *, max_bytes: int = 1_500_000, backups: int = 3, raw: bool = False) -> logging.Logger:
    logger = logging.getLogger(name)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    for h in list(logger.handlers):
        logger.removeHandler(h)
        try:
            h.close()
        except Exception:
            pass
    handler = RotatingFileHandler(
        filepath,
        maxBytes=max_bytes,
        backupCount=backups,
        encoding="utf-8",
        delay=True,
    )
    if raw:
        handler.setFormatter(logging.Formatter("%(message)s"))
    else:
        handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", "%Y-%m-%d %H:%M:%S"))
    logger.addHandler(handler)
    return logger


def init_logging(component: str = "server") -> str:
    """Inicializa logs rotativos persistentes, hooks de excepciones no capturadas y faulthandler."""
    global _INITIALIZED_COMPONENT, _SERVER_LOGGER, _CRASH_LOGGER, _CLIENT_LOGGER, _FAULT_FH
    safe_stdio()
    logs_dir = get_logs_dir()
    with _LOG_LOCK:
        if _INITIALIZED_COMPONENT == component and _SERVER_LOGGER is not None:
            return logs_dir
        _SERVER_LOGGER = _make_rotating_logger(
            f"proyekmedia.server.{component}",
            os.path.join(logs_dir, "proyekmedia_server.log"),
        )
        _CRASH_LOGGER = _make_rotating_logger(
            f"proyekmedia.crash.{component}",
            os.path.join(logs_dir, "proyekmedia_crash.log"),
            max_bytes=1_000_000,
            backups=3,
        )
        _CLIENT_LOGGER = _make_rotating_logger(
            f"proyekmedia.client.{component}",
            os.path.join(logs_dir, "proyekmedia_client.jsonl"),
            max_bytes=1_500_000,
            backups=3,
            raw=True,
        )

        # Habilitar volcado nativo de bloqueos/segfaults C (útil con pythonw.exe en Windows)
        try:
            fault_path = os.path.join(logs_dir, "proyekmedia_native_fault.log")
            if os.path.isfile(fault_path) and os.path.getsize(fault_path) > 512_000:
                try:
                    os.replace(fault_path, fault_path + ".1")
                except OSError:
                    pass
            if _FAULT_FH is None or _FAULT_FH.closed:
                _FAULT_FH = open(fault_path, "a", encoding="utf-8", errors="replace")
            faulthandler.enable(file=_FAULT_FH, all_threads=True)
        except Exception:
            pass

        def _sys_hook(exc_type, exc_value, exc_tb):
            if issubclass(exc_type, KeyboardInterrupt):
                sys.__excepthook__(exc_type, exc_value, exc_tb)
                return
            import traceback
            tb_txt = "".join(traceback.format_exception(exc_type, exc_value, exc_tb))
            log_crash(f"[{component}] Excepción no capturada en hilo principal:\n{tb_txt}")
            try:
                sys.__excepthook__(exc_type, exc_value, exc_tb)
            except Exception:
                pass

        sys.excepthook = _sys_hook

        if hasattr(threading, "excepthook"):
            def _thread_hook(args):
                import traceback
                tb_txt = "".join(traceback.format_exception(args.exc_type, args.exc_value, args.exc_traceback))
                tname = getattr(args.thread, "name", "thread")
                log_crash(f"[{component}] Excepción no capturada en hilo ({tname}):\n{tb_txt}")

            threading.excepthook = _thread_hook

        _INITIALIZED_COMPONENT = component

    hw = get_hardware_snapshot()
    log_info(
        component,
        f"Inicio ({component}) | OS={hw.get('os')} | CPU={hw.get('cpu_count')} | RAM_GB={hw.get('ram_gb')} | LowSpec={is_constrained_hardware(hw)}",
    )
    return logs_dir


def _ensure_ready() -> None:
    if _SERVER_LOGGER is None:
        init_logging("server")


def log_info(component: str, message: str) -> None:
    _ensure_ready()
    clean = redact_sensitive(message)
    if _SERVER_LOGGER is not None:
        _SERVER_LOGGER.info(f"[{component}] {clean}")


def log_warn(component: str, message: str) -> None:
    _ensure_ready()
    clean = redact_sensitive(message)
    if _SERVER_LOGGER is not None:
        _SERVER_LOGGER.warning(f"[{component}] {clean}")


def log_error(component: str, message: str, exc: BaseException | None = None) -> None:
    _ensure_ready()
    clean = redact_sensitive(message)
    if exc is not None:
        import traceback
        tb = redact_sensitive("".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))
        clean = f"{clean}\n{tb.rstrip()}"
    if _SERVER_LOGGER is not None:
        _SERVER_LOGGER.error(f"[{component}] {clean}")


def log_crash(message: str) -> None:
    _ensure_ready()
    clean = redact_sensitive(message)
    if _CRASH_LOGGER is not None:
        _CRASH_LOGGER.critical(clean)
    if _SERVER_LOGGER is not None:
        _SERVER_LOGGER.critical(clean)


def append_client_events(events: list[dict[str, Any]], *, client_ip: str = "", meta: dict[str, Any] | None = None) -> int:
    """Guarda eventos de diagnóstico del navegador (errores JS, congelamientos/longtasks, caídas)."""
    _ensure_ready()
    if _CLIENT_LOGGER is None or not isinstance(events, list):
        return 0
    safe_meta = {}
    if isinstance(meta, dict):
        for k in ("app_version", "page", "theme", "low_spec", "screen", "device_memory", "hw_concurrency"):
            if k in meta and meta[k] is not None:
                val = meta[k]
                safe_meta[k] = redact_sensitive(val)[:120] if isinstance(val, str) else val
    written = 0
    now_iso = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with _LOG_LOCK:
        for ev in events[:30]:
            if not isinstance(ev, dict):
                continue
            entry = {
                "ts": now_iso,
                "at": redact_sensitive(str(ev.get("at") or ""))[:32],
                "kind": redact_sensitive(str(ev.get("kind") or "info"))[:40],
                "msg": redact_sensitive(str(ev.get("msg") or ""))[:500],
                "page": redact_sensitive(str(ev.get("page") or safe_meta.get("page") or ""))[:40],
            }
            if ev.get("duration_ms") is not None:
                try:
                    entry["duration_ms"] = int(ev.get("duration_ms") or 0)
                except (TypeError, ValueError):
                    pass
            if safe_meta:
                entry["meta"] = safe_meta
            _CLIENT_LOGGER.info(json.dumps(entry, ensure_ascii=False))
            written += 1
    return written


def read_tail_lines(filepath: str, max_lines: int = 45) -> list[str]:
    if not os.path.isfile(filepath):
        return []
    try:
        size = os.path.getsize(filepath)
        read_bytes = min(size, 64_000)
        with open(filepath, "rb") as fh:
            if size > read_bytes:
                fh.seek(size - read_bytes)
            raw = fh.read().decode("utf-8", errors="replace")
        lines = [redact_sensitive(ln) for ln in raw.splitlines() if ln.strip()]
        return lines[-max_lines:]
    except Exception:
        return []


def get_recent_summary(max_lines: int = 25) -> dict[str, Any]:
    logs_dir = get_logs_dir()
    srv_tail = read_tail_lines(os.path.join(logs_dir, "proyekmedia_server.log"), max_lines=max_lines)
    crash_tail = read_tail_lines(os.path.join(logs_dir, "proyekmedia_crash.log"), max_lines=15)
    client_tail_raw = read_tail_lines(os.path.join(logs_dir, "proyekmedia_client.jsonl"), max_lines=15)
    client_tail: list[Any] = []
    for ln in client_tail_raw:
        try:
            client_tail.append(json.loads(ln))
        except Exception:
            client_tail.append(ln)
    files_meta = []
    for fname in sorted(os.listdir(logs_dir)):
        fp = os.path.join(logs_dir, fname)
        if os.path.isfile(fp):
            files_meta.append({"name": fname, "bytes": os.path.getsize(fp)})
    return {
        "logs_dir_name": "logs/",
        "hardware": get_hardware_snapshot(),
        "files": files_meta,
        "server_tail": srv_tail,
        "crash_tail": crash_tail,
        "client_tail": client_tail,
    }


def build_logs_bundle_zip(extra_summary: dict[str, Any] | None = None) -> tuple[bytes, str]:
    """Empaqueta logs del servidor, cliente, fallos nativos y navegador en un ZIP sanitizado."""
    logs_dir = get_logs_dir()
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"proyekmedia_logs_{stamp}.zip"
    buf = io.BytesIO()
    summary = {
        "generated_at": datetime.datetime.now().isoformat(timespec="seconds"),
        "hardware": get_hardware_snapshot(),
    }
    if isinstance(extra_summary, dict):
        summary["app"] = extra_summary

    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "diagnostics_summary.json",
            redact_sensitive(json.dumps(summary, ensure_ascii=False, indent=2)),
        )
        for fname in sorted(os.listdir(logs_dir)):
            fp = os.path.join(logs_dir, fname)
            if not os.path.isfile(fp) or os.path.getsize(fp) == 0:
                continue
            try:
                with open(fp, "r", encoding="utf-8", errors="replace") as fh:
                    txt = redact_sensitive(fh.read())
                zf.writestr(f"logs/{fname}", txt.encode("utf-8"))
            except Exception:
                pass

        # Incluir si existe el log heredado del lanzador y el debug log de Chrome (acotado al final)
        extra_candidates = [
            ("launcher_server.log", os.path.join(BASE_DIR, "scratch", "server.log")),
            ("chrome_debug.log", os.path.join(BASE_DIR, "scratch", "browser_console_profile", "chrome_debug.log")),
        ]
        for arc_name, cand in extra_candidates:
            if os.path.isfile(cand) and os.path.getsize(cand) > 0:
                tail = "\n".join(read_tail_lines(cand, max_lines=400))
                if tail:
                    zf.writestr(f"extra/{arc_name}", tail.encode("utf-8"))

    return buf.getvalue(), filename
