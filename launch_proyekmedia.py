#!/usr/bin/env python3
"""Lanzador universal para ProyekMedIA (Windows, macOS y Linux).

- Evita instancias duplicadas y jamás reinicia un servidor vivo por error.
- Inicia server.py en segundo plano si aún no está corriendo.
- Abre la Consola en modo aplicación (--app) con perfil aislado (sin contaminar el perfil personal).
- En macOS mantiene un helper ligero (ProyekMedIA_Switcher.app) para que Cmd+Tab y el Dock
  muestren el ícono oficial y traigan la ventana de Consola al frente al instante.
"""
from __future__ import annotations

import json
import os
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

import app_config
import app_logger
import platform_utils


def _is_proyekmedia_alive(port: int) -> bool:
    try:
        req = urllib.request.urlopen(f"http://127.0.0.1:{port}/api/db/status", timeout=1.0)
        if req.status != 200:
            return False
        data = json.loads(req.read().decode("utf-8", errors="ignore") or "{}")
        return isinstance(data, dict) and ("bibles" in data or "verses" in data or "ok" in data)
    except Exception:
        return False


def _is_port_busy(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.35):
            return True
    except OSError:
        return False


def _notify_ui_focus(port: int, message: str = "", focus_window: bool = True) -> bool:
    try:
        body = json.dumps({
            "role": "console",
            "message": message,
            "focus_window": bool(focus_window),
        }).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/ui/focus",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore") or "{}")
            return bool(data.get("focused"))
    except Exception:
        return False


def _read_console_display_pref(db_path: str) -> str:
    if not os.path.isfile(db_path):
        return "auto"
    try:
        conn = sqlite3.connect(db_path, timeout=1.5)
        try:
            row = conn.execute("SELECT value FROM settings WHERE key='display_console_pref'").fetchone()
            return (row[0] or "auto").strip().lower() if row else "auto"
        finally:
            conn.close()
    except Exception:
        return "auto"


def _resolve_browser_profile_dir(cfg: dict) -> str:
    raw = str(os.environ.get("PROYEKMEDIA_CHROME_USER_DATA_DIR") or cfg.get("chrome_user_data_dir") or "").strip()
    if raw:
        return os.path.abspath(os.path.expanduser(raw))
    return os.path.join(BASE_DIR, "scratch", "browser_console_profile")


def _open_console_window(url: str, cfg: dict, displays: list, target_disp: dict | None, port: int) -> bool:
    browser_info = platform_utils.find_chromium_browser(preferred_app=str(cfg.get("chrome_app") or "Google Chrome"))
    browser_bin = browser_info.get("bin", "") if isinstance(browser_info, dict) else (str(browser_info) if browser_info else "")
    profile_dir = _resolve_browser_profile_dir(cfg)
    os.makedirs(profile_dir, exist_ok=True)
    # Limpiar cachés/modelos pesados que ralentizan el arranque offline de Chrome
    platform_utils.prune_isolated_browser_cache(profile_dir)
    if browser_bin:
        args = [
            browser_bin,
            f"--app={url}",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-default-apps",
            "--disable-domain-reliability",
            "--disable-client-side-phishing-detection",
            "--safebrowsing-disable-auto-update",
            "--metrics-recording-only",
            "--no-service-autorun",
            "--password-store=basic",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
            "--disable-features=CalculateNativeWinOcclusion,Translate,OptimizationHints,MediaRouter",
            "--no-pings",
        ]
        chrome_profile = str(os.environ.get("PROYEKMEDIA_CHROME_PROFILE") or cfg.get("chrome_profile") or "").strip()
        if chrome_profile and str(cfg.get("chrome_user_data_dir") or "").strip():
            prof_sub = os.path.join(profile_dir, chrome_profile)
            if os.path.isdir(prof_sub):
                args.append(f"--profile-directory={chrome_profile}")
        if sys.platform.startswith("linux"):
            args.extend(["--class=ProyekMedIA", "--name=ProyekMedIA"])
        if target_disp and len(displays) > 1:
            win_w = min(int(target_disp["width"]), 1440)
            win_h = min(int(target_disp["height"]), 900)
            pad_x = max(0, (int(target_disp["width"]) - win_w) // 2)
            pad_y = max(0, (int(target_disp["height"]) - win_h) // 2)
            args.append(f"--window-position={int(target_disp['left']) + pad_x},{int(target_disp['top']) + pad_y}")
            args.append(f"--window-size={win_w},{win_h}")
        try:
            proc = subprocess.Popen(
                args,
                cwd=BASE_DIR,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **platform_utils.popen_silent_kwargs(),
            )
            try:
                pid_file = os.path.join(os.path.dirname(os.path.abspath(profile_dir)), "browser_console_pid.txt")
                with open(pid_file, "w", encoding="utf-8") as pfh:
                    pfh.write(f"{int(proc.pid)}\n")
            except OSError:
                pass
            if target_disp and len(displays) > 1:
                for delay in (0.6, 1.3):
                    time.sleep(delay)
                    if platform_utils.place_browser_window_on_display(port, target_disp, force_place=True, role="console"):
                        break
            return True
        except Exception as exc:
            app_logger.log_error("launcher", f"Error abriendo ventana Chromium ({browser_bin})", exc=exc)
    try:
        import webbrowser
        webbrowser.open(url)
        return True
    except Exception:
        return False


def _ensure_macos_switcher(port: int) -> None:
    """Inicia el helper nativo inmutable empaquetado en ProyekMedIA.app para visibilidad en Cmd+Tab y Dock."""
    if sys.platform != "darwin":
        return

    scratch_dir = os.path.join(BASE_DIR, "scratch")
    os.makedirs(scratch_dir, exist_ok=True)
    try:
        with open(os.path.join(scratch_dir, "switcher_port.txt"), "w", encoding="utf-8") as pfh:
            pfh.write(f"{int(port)}\n")
    except OSError:
        pass

    switcher_app = os.path.join(
        BASE_DIR, "ProyekMedIA.app", "Contents", "Helpers", "ProyekMedIA_Switcher.app"
    )
    if not os.path.isdir(switcher_app):
        return

    try:
        chk = subprocess.run(
            ["pgrep", "-f", "ProyekMedIA_Switcher.app"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if chk.returncode != 0:
            subprocess.Popen(
                ["open", "-g", "-a", switcher_app],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    except Exception:
        pass


def main() -> int:
    app_logger.init_logging("launcher")
    cfg = app_config.load_config()
    port = int(os.environ.get("PROYEKMEDIA_PORT") or cfg.get("port") or 8888)
    for i, arg in enumerate(sys.argv):
        if arg == "--port" and i + 1 < len(sys.argv):
            try:
                port = int(sys.argv[i + 1])
            except ValueError:
                pass

    db_path = app_config.resolve_configured_path("PROYEKMEDIA_DB_PATH", "db_path", "./proyekmedia.db", cfg=cfg)

    displays = platform_utils.detect_displays()
    cpref = _read_console_display_pref(db_path)
    routing = platform_utils.resolve_display_routing(displays, console_pref=cpref, visor_pref="auto")
    target_disp = routing.get("consoleDisplay")

    already_alive = _is_proyekmedia_alive(port)
    url = f"http://localhost:{port}/#"

    if already_alive:
        focused = platform_utils.focus_app_window(port, role="console")
        api_focused = _notify_ui_focus(
            port,
            message="ProyekMedIA ya está abierto: ventana traída al frente.",
            focus_window=not focused,
        )
        _ensure_macos_switcher(port)
        if not focused and not api_focused:
            _open_console_window(url, cfg, displays, target_disp, port)
        return 0

    if _is_port_busy(port):
        platform_utils.show_desktop_notice(
            "ProyekMedIA",
            f"El puerto {port} está ocupado por otro servicio.",
        )
        return 1

    # Si server.py no estaba activo, cerrar cualquier Chrome aislado huérfano que bloquee SingletonLock
    profile_dir = _resolve_browser_profile_dir(cfg)
    platform_utils.terminate_isolated_browser(profile_dir, timeout=1.5)

    log_dir = os.path.join(BASE_DIR, "scratch")
    os.makedirs(log_dir, exist_ok=True)
    log_path = os.path.join(log_dir, "server.log")
    server_cmd = [sys.executable, os.path.join(BASE_DIR, "server.py"), "--port", str(port)]
    if "--lan" in sys.argv:
        server_cmd.append("--lan")
    log_fh = open(log_path, "a", encoding="utf-8", errors="replace")
    subprocess.Popen(
        server_cmd,
        cwd=BASE_DIR,
        stdout=log_fh,
        stderr=log_fh,
        **platform_utils.popen_silent_kwargs(),
    )
    ready = False
    for _ in range(120):
        if _is_proyekmedia_alive(port):
            ready = True
            break
        time.sleep(0.08)
    if not ready:
        app_logger.log_error("launcher", f"El servidor local no respondió a tiempo en puerto {port}.")
        platform_utils.show_desktop_notice("ProyekMedIA", f"El servidor local no respondió en el puerto {port}.")
        return 1

    _open_console_window(url, cfg, displays, target_disp, port)
    _ensure_macos_switcher(port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
