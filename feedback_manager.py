"""Gestor local y remoto de reportes de feedback para ProyekMedIA (SQLite + Webhook Apps Script)."""
from __future__ import annotations

import json
import os
import platform
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

import app_config
import app_logger

VALID_REPORT_TYPES = {"bug", "improvement", "question"}
VALID_SEVERITIES = {"", "minor", "annoying", "blocking"}
VALID_MODULES = {
    "bien",
    "marco",
    "canciones",
    "fondos",
    "videoplayer",
    "not",
    "crearfondos",
    "updates",
    "ayuda",
    "visor",
    "letrador",
    "mando",
    "tts",
    "config",
    "general",
}

DEFAULT_EMAIL_TO = ""
DEFAULT_FEEDBACK_WEBHOOK_URL = (
    "https://script.google.com/macros/s/AKfycbyU2l93BgLLRq0M35XATVyfTvBEW6kOQjp8qFABabpbe-Erduw4KlYhBDC6OFLvk_7s/exec"
)
CLIENT_SIG_VALUE = "proyekmedia-client-v0"
MAX_SCREENSHOT_BYTES = 1_200_000  # ~900 KB binarios en base64
RATE_LIMIT_MAX = 8
RATE_LIMIT_WINDOW_SEC = 600

_RATE_LOCK = threading.Lock()
_RATE_TIMESTAMPS: list[float] = []


def _get_feedback_settings() -> dict[str, str]:
    cfg = app_config.load_config()
    cfg_url = str(cfg.get("feedback_webhook_url") or "").strip()
    if cfg_url:
        webhook = cfg_url
    elif "PROYEKMEDIA_FEEDBACK_WEBHOOK_URL" in os.environ:
        webhook = (os.environ.get("PROYEKMEDIA_FEEDBACK_WEBHOOK_URL") or "").strip()
    else:
        webhook = DEFAULT_FEEDBACK_WEBHOOK_URL
    token = (
        os.environ.get("PROYEKMEDIA_FEEDBACK_TOKEN")
        or str(cfg.get("feedback_token") or "")
    ).strip()
    email_to = (
        os.environ.get("PROYEKMEDIA_FEEDBACK_EMAIL_TO")
        or str(cfg.get("feedback_email_to") or DEFAULT_EMAIL_TO)
    ).strip() or DEFAULT_EMAIL_TO
    return {
        "webhook_url": webhook,
        "token": token,
        "email_to": email_to,
    }


def is_valid_webhook_url(url: str) -> bool:
    raw = (url or "").strip()
    if not raw:
        return True
    try:
        parsed = urllib.parse.urlparse(raw)
    except Exception:
        return False
    if parsed.scheme == "https" and bool(parsed.netloc):
        return True
    # Permitir loopback exclusivamente para pruebas automatizadas locales
    if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost"):
        return True
    return False


def save_feedback_settings(webhook_url: str, token: str | None = None, email_to: str | None = None) -> dict[str, Any]:
    clean_url = (webhook_url or "").strip()
    if not is_valid_webhook_url(clean_url):
        raise ValueError("La URL del webhook debe comenzar con https:// (ej. https://script.google.com/macros/s/.../exec)")
    updates: dict[str, Any] = {"feedback_webhook_url": clean_url}
    if token is not None:
        updates["feedback_token"] = str(token).strip()
    if email_to is not None:
        clean_email = str(email_to).strip()
        if clean_email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", clean_email):
            raise ValueError("El correo de respaldo no tiene un formato válido")
        updates["feedback_email_to"] = clean_email
    app_config.save_config(updates)
    return _get_feedback_settings()


def _redact_string(val: str) -> str:
    s = str(val or "")
    s = re.sub(r"(/Users/|/home/|C:\\\\Users\\\\)[^/\\\\\s\"']+", r"\1<user>", s)
    s = re.sub(r"(?i)(token|secret|password|apikey|api_key)\s*[=:]\s*[^\s,&;\"']+", r"\1=[REDACTED]", s)
    return s[:1500]


def sanitize_diagnostics(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    clean: dict[str, Any] = {}
    blocked_keys = ("token", "secret", "password", "pass", "auth", "pin", "cookie")
    for k, v in raw.items():
        ks = str(k)[:60]
        if any(bk in ks.lower() for bk in blocked_keys):
            continue
        if isinstance(v, (bool, int, float)):
            clean[ks] = v
        elif isinstance(v, str):
            clean[ks] = _redact_string(v)
        elif isinstance(v, list):
            clean[ks] = [_redact_string(x) if isinstance(x, str) else x for x in v[:15]]
        elif isinstance(v, dict):
            nested = {}
            for nk, nv in list(v.items())[:20]:
                nks = str(nk)[:60]
                if any(bk in nks.lower() for bk in blocked_keys):
                    continue
                nested[nks] = _redact_string(nv) if isinstance(nv, str) else nv
            clean[ks] = nested
    return clean


def build_server_diagnostics(
    conn: sqlite3.Connection,
    *,
    app_version: str,
    lan_enabled: bool,
    tts_available: bool,
) -> dict[str, Any]:
    try:
        bibles_count = int(conn.execute("SELECT COUNT(*) FROM bibles WHERE COALESCE(is_visible, 1) = 1").fetchone()[0])
        songs_count = int(conn.execute("SELECT COUNT(*) FROM songs").fetchone()[0])
        outlines_count = int(conn.execute("SELECT COUNT(*) FROM outlines").fetchone()[0])
        pending_feedback = int(conn.execute("SELECT COUNT(*) FROM feedback_reports WHERE status != 'sent'").fetchone()[0])
    except Exception:
        bibles_count = songs_count = outlines_count = pending_feedback = 0

    summary = app_logger.get_recent_summary(max_lines=12)
    return {
        "app_version": app_version,
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "cpu_count": summary.get("hardware", {}).get("cpu_count"),
        "ram_gb": summary.get("hardware", {}).get("ram_gb"),
        "lan_enabled": bool(lan_enabled),
        "tts_available": bool(tts_available),
        "bibles_count": bibles_count,
        "songs_count": songs_count,
        "outlines_count": outlines_count,
        "pending_feedback": pending_feedback,
        "crash_log_tail": summary.get("crash_tail", [])[-6:],
        "server_log_tail": summary.get("server_tail", [])[-10:],
    }


def get_public_config(
    conn: sqlite3.Connection,
    *,
    app_version: str,
    lan_enabled: bool,
    tts_available: bool,
    is_loopback: bool,
) -> dict[str, Any]:
    settings = _get_feedback_settings()
    diag = build_server_diagnostics(
        conn,
        app_version=app_version,
        lan_enabled=lan_enabled,
        tts_available=tts_available,
    )
    return {
        "ok": True,
        "webhook_configured": bool(settings["webhook_url"]),
        "is_loopback": bool(is_loopback),
        "pending_count": diag["pending_feedback"],
        "server_diagnostics": diag,
    }


def _check_rate_limit() -> None:
    now = time.monotonic()
    with _RATE_LOCK:
        _RATE_TIMESTAMPS[:] = [ts for ts in _RATE_TIMESTAMPS if (now - ts) < RATE_LIMIT_WINDOW_SEC]
        if len(_RATE_TIMESTAMPS) >= RATE_LIMIT_MAX:
            raise ValueError("Has enviado varios reportes seguidos. Espera unos minutos antes de enviar otro.")
        _RATE_TIMESTAMPS.append(now)


def _post_to_webhook(webhook_url: str, body: dict[str, Any], timeout: float = 14.0) -> tuple[bool, str]:
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        webhook_url,
        data=raw,
        method="POST",
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "application/json",
            "User-Agent": "ProyekMedIA-Feedback/2.11.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = getattr(resp, "status", 200)
            resp_text = resp.read(16384).decode("utf-8", errors="replace").strip()
            if 200 <= status_code < 300:
                if resp_text:
                    try:
                        parsed = json.loads(resp_text)
                        if isinstance(parsed, dict) and parsed.get("ok") is False:
                            return False, str(parsed.get("error") or "El webhook rechazó el reporte")
                    except json.JSONDecodeError:
                        # Algunos endpoints devuelven texto plano OK
                        pass
                return True, ""
            return False, f"HTTP {status_code}: {resp_text[:180]}"
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read(512).decode("utf-8", errors="replace").strip()
        except Exception:
            pass
        return False, f"HTTP {exc.code}{(': ' + detail[:160]) if detail else ''}"
    except urllib.error.URLError as exc:
        return False, f"Sin conexión o servidor inaccesible ({exc.reason})"
    except Exception as exc:
        return False, f"Error de envío: {exc}"


def _build_webhook_payload(row: dict[str, Any], token: str, email_to: str) -> dict[str, Any]:
    try:
        diag = json.loads(row.get("diagnostics_json") or "{}")
    except Exception:
        diag = {}
    return {
        "token": token,
        "email_to": email_to,
        "client_sig": CLIENT_SIG_VALUE,
        "report_id": row["id"],
        "created_at": row["created_at"],
        "report_type": row["report_type"],
        "module": row["module"],
        "severity": row["severity"],
        "title": row["title"],
        "description": row["description"],
        "sender_name": row["sender_name"],
        "sender_email": row["sender_email"],
        "diagnostics": diag,
        "screenshot_name": row["screenshot_name"],
        "screenshot_data_url": row["screenshot_data_url"],
    }


def _row_to_public(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    d = dict(row)
    has_shot = bool(d.get("screenshot_data_url"))
    d.pop("screenshot_data_url", None)
    d["has_screenshot"] = has_shot
    try:
        d["diagnostics"] = json.loads(d.get("diagnostics_json") or "{}")
    except Exception:
        d["diagnostics"] = {}
    d.pop("diagnostics_json", None)
    return d


def create_and_send_report(
    conn: sqlite3.Connection,
    payload: dict[str, Any],
    *,
    app_version: str,
    lan_enabled: bool,
    tts_available: bool,
) -> dict[str, Any]:
    # Honeypot anti-bots: si un bot automatizado rellena el campo oculto website_hp, rechazar en seco
    if str(payload.get("website_hp") or "").strip():
        raise ValueError("Solicitud rechazada por filtro anti-spam")

    _check_rate_limit()

    report_type = str(payload.get("report_type") or "bug").strip().lower()
    if report_type not in VALID_REPORT_TYPES:
        raise ValueError("Tipo de reporte inválido")

    module = str(payload.get("module") or "general").strip().lower()
    if module not in VALID_MODULES:
        module = "general"

    severity = str(payload.get("severity") or "").strip().lower()
    if report_type != "bug":
        severity = ""
    elif severity not in VALID_SEVERITIES:
        severity = "minor"

    title = str(payload.get("title") or "").strip()
    description = str(payload.get("description") or "").strip()
    if len(title) < 4:
        raise ValueError("Escribe un asunto de al menos 4 caracteres")
    if len(title) > 160:
        title = title[:160]
    if len(description) < 10:
        raise ValueError("Describe con un poco más de detalle lo sucedido (mínimo 10 caracteres)")
    if len(description) > 5000:
        description = description[:5000]

    sender_name = str(payload.get("sender_name") or "").strip()[:100]
    sender_email = str(payload.get("sender_email") or "").strip()[:140]
    if sender_email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", sender_email):
        raise ValueError("El correo electrónico de contacto no tiene un formato válido")

    screenshot_name = re.sub(r"[^a-zA-Z0-9._\-]", "_", str(payload.get("screenshot_name") or "").strip())[:80]
    screenshot_data_url = str(payload.get("screenshot_data_url") or "").strip()
    if screenshot_data_url:
        if not re.match(r"^data:image/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$", screenshot_data_url):
            raise ValueError("La captura adjunta debe ser una imagen PNG, JPG o WebP válida")
        if len(screenshot_data_url) > MAX_SCREENSHOT_BYTES:
            raise ValueError("La captura adjunta excede el tamaño máximo permitido (aprox. 900 KB)")

    include_diag = bool(payload.get("include_diagnostics", True))
    diagnostics: dict[str, Any] = {}
    if include_diag:
        server_diag = build_server_diagnostics(
            conn,
            app_version=app_version,
            lan_enabled=lan_enabled,
            tts_available=tts_available,
        )
        client_diag = sanitize_diagnostics(payload.get("client_diagnostics"))
        diagnostics = {**server_diag, **client_diag}

    now_ts = int(time.time())
    cur = conn.execute(
        """
        INSERT INTO feedback_reports (
            created_at, report_type, module, severity, title, description,
            sender_name, sender_email, diagnostics_json,
            screenshot_name, screenshot_data_url, status, last_error, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', 0)
        """,
        (
            now_ts,
            report_type,
            module,
            severity,
            title,
            description,
            sender_name,
            sender_email,
            json.dumps(diagnostics, ensure_ascii=False),
            screenshot_name,
            screenshot_data_url,
        ),
    )
    report_id = int(cur.lastrowid)
    conn.commit()

    return _attempt_delivery(conn, report_id)


def _attempt_delivery(conn: sqlite3.Connection, report_id: int) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM feedback_reports WHERE id = ?", (report_id,)).fetchone()
    if not row:
        raise ValueError("Reporte no encontrado")
    row_dict = dict(row)
    settings = _get_feedback_settings()
    webhook_url = settings["webhook_url"]

    if not webhook_url:
        msg = "Sin conexión al servicio de soporte por ahora. Guardado localmente en cola."
        conn.execute(
            "UPDATE feedback_reports SET status = 'pending', last_error = ? WHERE id = ?",
            (msg, report_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM feedback_reports WHERE id = ?", (report_id,)).fetchone()
        return {
            "ok": True,
            "delivered": False,
            "queued": True,
            "webhook_configured": False,
            "message": msg,
            "report": _row_to_public(updated),
        }

    body = _build_webhook_payload(row_dict, settings["token"], settings["email_to"])
    sent_ok, err_msg = _post_to_webhook(webhook_url, body)
    if sent_ok:
        sent_ts = int(time.time())
        conn.execute(
            "UPDATE feedback_reports SET status = 'sent', last_error = '', sent_at = ? WHERE id = ?",
            (sent_ts, report_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM feedback_reports WHERE id = ?", (report_id,)).fetchone()
        return {
            "ok": True,
            "delivered": True,
            "queued": False,
            "webhook_configured": True,
            "message": f"Reporte #{report_id} enviado correctamente por correo.",
            "report": _row_to_public(updated),
        }

    conn.execute(
        "UPDATE feedback_reports SET status = 'pending', last_error = ? WHERE id = ?",
        (err_msg[:300], report_id),
    )
    conn.commit()
    updated = conn.execute("SELECT * FROM feedback_reports WHERE id = ?", (report_id,)).fetchone()
    return {
        "ok": True,
        "delivered": False,
        "queued": True,
        "webhook_configured": True,
        "message": f"Guardado localmente (#{report_id}). No se pudo enviar ahora: {err_msg}",
        "report": _row_to_public(updated),
    }


def retry_reports(conn: sqlite3.Connection, report_id: int | None = None) -> dict[str, Any]:
    if report_id:
        res = _attempt_delivery(conn, int(report_id))
        return {
            "ok": True,
            "attempted": 1,
            "sent": 1 if res["delivered"] else 0,
            "pending": 0 if res["delivered"] else 1,
            "message": res["message"],
            "results": [res],
        }

    rows = conn.execute(
        "SELECT id FROM feedback_reports WHERE status != 'sent' ORDER BY created_at ASC LIMIT 20"
    ).fetchall()
    if not rows:
        return {"ok": True, "attempted": 0, "sent": 0, "pending": 0, "message": "No hay reportes pendientes."}

    sent = 0
    results = []
    for r in rows:
        res = _attempt_delivery(conn, int(r["id"]))
        results.append(res)
        if res["delivered"]:
            sent += 1
        elif not res["webhook_configured"]:
            break
    pending = len(rows) - sent
    return {
        "ok": True,
        "attempted": len(results),
        "sent": sent,
        "pending": pending,
        "message": f"Enviados: {sent} · Pendientes: {pending}",
        "results": results,
    }


def list_reports(conn: sqlite3.Connection, limit: int = 30) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT id, created_at, report_type, module, severity, title, description,
               sender_name, sender_email, diagnostics_json, screenshot_name,
               CASE WHEN LENGTH(COALESCE(screenshot_data_url, '')) > 0 THEN '1' ELSE '' END AS screenshot_data_url,
               status, last_error, sent_at
        FROM feedback_reports
        ORDER BY created_at DESC, id DESC
        LIMIT ?
        """,
        (max(1, min(100, int(limit))),),
    ).fetchall()
    return [_row_to_public(r) for r in rows]


def delete_report(conn: sqlite3.Connection, report_id: int) -> bool:
    cur = conn.execute("DELETE FROM feedback_reports WHERE id = ?", (int(report_id),))
    conn.commit()
    return cur.rowcount > 0
