"""Utilidades multiplataforma (Windows, macOS y Linux) para ProyekMedIA.

Centraliza:
- Ejecución silenciosa de subprocesos en Windows (sin parpadeo de consolas CMD).
- Validación segura de subrutas entre distintas unidades en Windows (C:\\ vs D:\\).
- Descubrimiento de binarios portables incluidos (./bin/<os>/) o del sistema.
- Detección en cascada de navegadores Chromium (Chrome -> Edge -> Brave -> Chromium).
- Enumeración de pantallas físicas (1, 2, 3...), overlay visual "Identificar pantallas"
  y posicionamiento de ventanas para Consola y Visor en Windows, macOS y Linux.
- Selector nativo de carpetas multiplataforma (Finder / Explorer / Zenity / Tkinter).
"""
from __future__ import annotations

import ctypes
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
from typing import Any


def popen_silent_kwargs() -> dict[str, Any]:
    """Evita parpadeos de ventanas cmd.exe al invocar ffmpeg/ffprobe/yt-dlp en Windows."""
    if sys.platform == "win32":
        flag = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        return {"creationflags": flag}
    return {}


def safe_is_subpath(root_abs: str, candidate_abs: str) -> bool:
    """Comprueba si candidate_abs está dentro de root_abs sin lanzar ValueError entre C: y D:."""
    try:
        r_norm = os.path.normcase(os.path.abspath(root_abs))
        c_norm = os.path.normcase(os.path.abspath(candidate_abs))
        return os.path.commonpath([r_norm, c_norm]) == r_norm
    except ValueError:
        return False


def _platform_bin_subdir() -> str:
    if sys.platform == "win32":
        return "win32"
    if sys.platform == "darwin":
        return "darwin"
    return "linux"


def find_bundled_or_system_bin(name: str, base_dir: str | None = None) -> str | None:
    """Prioriza binarios portables en ./bin/<os>/ antes de buscar en el PATH del sistema."""
    clean = str(name or "").strip()
    if not clean:
        return None
    env_key = f"PROYEKMEDIA_{clean.upper().replace('-', '_')}_BIN"
    env_override = (os.environ.get(env_key) or "").strip()
    if env_override and os.path.isfile(env_override):
        return env_override

    root = base_dir or os.path.dirname(os.path.abspath(__file__))
    exe_names = [f"{clean}.exe", clean] if sys.platform == "win32" else [clean]
    plat_sub = _platform_bin_subdir()

    local_candidates: list[str] = []
    for exe in exe_names:
        local_candidates.append(os.path.join(root, "bin", plat_sub, exe))
        local_candidates.append(os.path.join(root, "bin", exe))

    for cand in local_candidates:
        if os.path.isfile(cand):
            if sys.platform == "win32" or os.access(cand, os.X_OK):
                return cand

    for exe in exe_names:
        found = shutil.which(exe)
        if found:
            return found

    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA") or ""
        prog_files = os.environ.get("ProgramFiles") or r"C:\Program Files"
        win_extra = [
            os.path.join(local_app, "Microsoft", "WinGet", "Links", f"{clean}.exe"),
            os.path.join(prog_files, "ffmpeg", "bin", f"{clean}.exe"),
            os.path.join(r"C:\ffmpeg\bin", f"{clean}.exe"),
        ]
        for cand in win_extra:
            if cand and os.path.isfile(cand):
                return cand
    else:
        for prefix in ("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", os.path.expanduser("~/.local/bin")):
            cand = os.path.join(prefix, clean)
            if os.path.isfile(cand) and os.access(cand, os.X_OK):
                return cand
    return None


def find_chromium_browser(preferred_app: str = "") -> dict[str, str] | None:
    """Detecta en cascada Chrome -> Edge -> Brave -> Chromium en Windows, macOS y Linux."""
    pref_low = str(preferred_app or "").strip().lower()

    catalog: list[dict[str, Any]] = []
    if sys.platform == "win32":
        pf = os.environ.get("ProgramFiles") or r"C:\Program Files"
        pfx86 = os.environ.get("ProgramFiles(x86)") or r"C:\Program Files (x86)"
        lad = os.environ.get("LOCALAPPDATA") or ""
        catalog = [
            {
                "id": "chrome",
                "name": "Google Chrome",
                "paths": [
                    os.path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
                    os.path.join(pfx86, "Google", "Chrome", "Application", "chrome.exe"),
                    os.path.join(lad, "Google", "Chrome", "Application", "chrome.exe"),
                ],
                "cmds": ["chrome.exe", "chrome"],
            },
            {
                "id": "edge",
                "name": "Microsoft Edge",
                "paths": [
                    os.path.join(pfx86, "Microsoft", "Edge", "Application", "msedge.exe"),
                    os.path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                    os.path.join(lad, "Microsoft", "Edge", "Application", "msedge.exe"),
                ],
                "cmds": ["msedge.exe", "msedge"],
            },
            {
                "id": "brave",
                "name": "Brave Browser",
                "paths": [
                    os.path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                    os.path.join(pfx86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                    os.path.join(lad, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                ],
                "cmds": ["brave.exe", "brave"],
            },
            {
                "id": "chromium",
                "name": "Chromium",
                "paths": [
                    os.path.join(pf, "Chromium", "Application", "chrome.exe"),
                    os.path.join(lad, "Chromium", "Application", "chrome.exe"),
                ],
                "cmds": ["chromium.exe", "chromium"],
            },
        ]
    elif sys.platform == "darwin":
        home_apps = os.path.expanduser("~/Applications")
        catalog = [
            {
                "id": "chrome",
                "name": "Google Chrome",
                "paths": [
                    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                    os.path.join(home_apps, "Google Chrome.app/Contents/MacOS/Google Chrome"),
                ],
                "cmds": ["google-chrome"],
            },
            {
                "id": "edge",
                "name": "Microsoft Edge",
                "paths": [
                    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                    os.path.join(home_apps, "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
                ],
                "cmds": ["microsoft-edge"],
            },
            {
                "id": "brave",
                "name": "Brave Browser",
                "paths": [
                    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
                    os.path.join(home_apps, "Brave Browser.app/Contents/MacOS/Brave Browser"),
                ],
                "cmds": ["brave-browser"],
            },
            {
                "id": "chromium",
                "name": "Chromium",
                "paths": [
                    "/Applications/Chromium.app/Contents/MacOS/Chromium",
                    os.path.join(home_apps, "Chromium.app/Contents/MacOS/Chromium"),
                ],
                "cmds": ["chromium"],
            },
        ]
    else:
        catalog = [
            {
                "id": "chrome",
                "name": "Google Chrome",
                "paths": ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/opt/google/chrome/google-chrome"],
                "cmds": ["google-chrome-stable", "google-chrome"],
            },
            {
                "id": "edge",
                "name": "Microsoft Edge",
                "paths": ["/usr/bin/microsoft-edge-stable", "/usr/bin/microsoft-edge"],
                "cmds": ["microsoft-edge-stable", "microsoft-edge"],
            },
            {
                "id": "brave",
                "name": "Brave Browser",
                "paths": ["/usr/bin/brave-browser", "/snap/bin/brave"],
                "cmds": ["brave-browser", "brave"],
            },
            {
                "id": "chromium",
                "name": "Chromium",
                "paths": ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
                "cmds": ["chromium", "chromium-browser"],
            },
        ]

    if pref_low:
        catalog.sort(key=lambda item: 0 if (item["id"] in pref_low or item["name"].lower() in pref_low) else 1)

    for entry in catalog:
        for p in entry["paths"]:
            if p and os.path.isfile(p):
                return {"id": entry["id"], "name": entry["name"], "bin": p}
        for cmd in entry["cmds"]:
            found = shutil.which(cmd)
            if found:
                return {"id": entry["id"], "name": entry["name"], "bin": found}
    return None


# =====================================================================
# DETECCIÓN Y GESTIÓN MULTI-PANTALLA (1, 2, 3...)
# =====================================================================

class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class _CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class _CGRect(ctypes.Structure):
    _fields_ = [("origin", _CGPoint), ("size", _CGSize)]


_CG_LIB: Any = None


def _get_cg_darwin() -> Any:
    global _CG_LIB
    if _CG_LIB is not None:
        return _CG_LIB if _CG_LIB is not False else None
    if sys.platform != "darwin":
        _CG_LIB = False
        return None
    try:
        cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        cg.CGMainDisplayID.restype = ctypes.c_uint32
        cg.CGGetActiveDisplayList.argtypes = [
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.POINTER(ctypes.c_uint32),
        ]
        cg.CGGetActiveDisplayList.restype = ctypes.c_int32
        cg.CGDisplayBounds.argtypes = [ctypes.c_uint32]
        cg.CGDisplayBounds.restype = _CGRect
        _CG_LIB = cg
        return cg
    except Exception:
        _CG_LIB = False
        return None


def _detect_displays_darwin() -> list[dict[str, Any]]:
    cg = _get_cg_darwin()
    if not cg:
        return []
    try:
        main_id = int(cg.CGMainDisplayID())
        max_d = 16
        ids = (ctypes.c_uint32 * max_d)()
        cnt = ctypes.c_uint32(0)
        if cg.CGGetActiveDisplayList(max_d, ids, ctypes.byref(cnt)) != 0:
            return []
        raw: list[dict[str, Any]] = []
        for i in range(min(cnt.value, max_d)):
            did = int(ids[i])
            b = cg.CGDisplayBounds(did)
            w = int(round(b.size.width))
            h = int(round(b.size.height))
            if w <= 0 or h <= 0:
                continue
            raw.append({
                "id": did,
                "isPrimary": did == main_id,
                "left": int(round(b.origin.x)),
                "top": int(round(b.origin.y)),
                "width": w,
                "height": h,
            })
        return raw
    except Exception:
        return []


def _detect_displays_win32() -> list[dict[str, Any]]:
    if sys.platform != "win32":
        return []
    try:
        user32 = ctypes.windll.user32

        class RECT(ctypes.Structure):
            _fields_ = [
                ("left", ctypes.c_long),
                ("top", ctypes.c_long),
                ("right", ctypes.c_long),
                ("bottom", ctypes.c_long),
            ]

        class MONITORINFOEXW(ctypes.Structure):
            _fields_ = [
                ("cbSize", ctypes.c_ulong),
                ("rcMonitor", RECT),
                ("rcWork", RECT),
                ("dwFlags", ctypes.c_ulong),
                ("szDevice", ctypes.c_wchar * 32),
            ]

        monitors: list[dict[str, Any]] = []
        MonitorEnumProc = ctypes.WINFUNCTYPE(
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.POINTER(RECT),
            ctypes.c_long,
        )

        def _cb(hMonitor, hdcMonitor, lprcMonitor, dwData):
            info = MONITORINFOEXW()
            info.cbSize = ctypes.sizeof(MONITORINFOEXW)
            if user32.GetMonitorInfoW(ctypes.c_void_p(hMonitor), ctypes.byref(info)):
                r = info.rcMonitor
                w = int(r.right - r.left)
                h = int(r.bottom - r.top)
                if w > 0 and h > 0:
                    is_prim = bool(info.dwFlags & 1)  # MONITORINFOF_PRIMARY
                    monitors.append({
                        "id": int(hMonitor or len(monitors) + 1),
                        "isPrimary": is_prim,
                        "left": int(r.left),
                        "top": int(r.top),
                        "width": w,
                        "height": h,
                    })
            return 1

        cb_ref = MonitorEnumProc(_cb)
        user32.EnumDisplayMonitors(0, 0, cb_ref, 0)
        return monitors
    except Exception:
        return []


def _detect_displays_linux() -> list[dict[str, Any]]:
    if sys.platform.startswith("win") or sys.platform == "darwin":
        return []
    xrandr = shutil.which("xrandr")
    if not xrandr:
        return []
    try:
        res = subprocess.run([xrandr, "--query"], capture_output=True, text=True, timeout=1.5)
        if res.returncode != 0:
            return []
        raw: list[dict[str, Any]] = []
        pat = re.compile(r"^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+([+-]?\d+)\+([+-]?\d+)")
        for idx, line in enumerate(res.stdout.splitlines(), 1):
            m = pat.match(line.strip())
            if not m:
                continue
            is_prim = bool(m.group(2))
            w, h, lx, ty = int(m.group(3)), int(m.group(4)), int(m.group(5)), int(m.group(6))
            if w > 0 and h > 0:
                raw.append({
                    "id": idx,
                    "name": m.group(1),
                    "isPrimary": is_prim,
                    "left": lx,
                    "top": ty,
                    "width": w,
                    "height": h,
                })
        return raw
    except Exception:
        return []


def detect_displays() -> list[dict[str, Any]]:
    """Enumera pantallas físicas numeradas de forma determinista (Pantalla 1 = Principal, luego Izq->Der)."""
    if sys.platform == "darwin":
        raw = _detect_displays_darwin()
    elif sys.platform == "win32":
        raw = _detect_displays_win32()
    else:
        raw = _detect_displays_linux()

    if not raw:
        return []

    raw.sort(key=lambda d: (0 if d.get("isPrimary") else 1, int(d.get("left", 0)), int(d.get("top", 0))))
    enriched: list[dict[str, Any]] = []
    for idx, d in enumerate(raw, 1):
        w = int(d["width"])
        h = int(d["height"])
        prim_tag = " · Principal" if d.get("isPrimary") else ""
        enriched.append({
            "num": idx,
            "id": int(d.get("id", idx)),
            "isPrimary": bool(d.get("isPrimary")),
            "left": int(d["left"]),
            "top": int(d["top"]),
            "width": w,
            "height": h,
            "shortLabel": f"Pantalla {idx}",
            "label": f"Pantalla {idx} ({w}×{h}{prim_tag})",
        })
    return enriched


def find_display_containing_point(displays: list[dict[str, Any]], x: Any, y: Any) -> dict[str, Any] | None:
    if not displays or x is None or y is None:
        return None
    try:
        cx = int(float(x)) + 100
        cy = int(float(y)) + 100
        for d in displays:
            if d["left"] <= cx < d["left"] + d["width"] and d["top"] <= cy < d["top"] + d["height"]:
                return d
    except Exception:
        pass
    return None


def resolve_display_routing(
    displays: list[dict[str, Any]],
    console_pref: str = "auto",
    visor_pref: str = "auto",
    console_x: Any = None,
    console_y: Any = None,
) -> dict[str, Any]:
    """Resuelve en qué pantalla (1..N) está/va la Consola y a cuál va el Visor (siguiente/contraria o manual)."""
    if not displays:
        return {
            "displays": [],
            "count": 0,
            "consoleDisplay": None,
            "visorDisplay": None,
            "secondary": None,
            "consolePref": str(console_pref or "auto"),
            "visorPref": str(visor_pref or "auto"),
        }

    by_num = {int(d["num"]): d for d in displays}

    # 1) Determinar pantalla de la Consola
    console_disp = None
    cp_str = str(console_pref or "auto").strip().lower()
    if cp_str.isdigit() and int(cp_str) in by_num:
        console_disp = by_num[int(cp_str)]
    if console_disp is None:
        console_disp = find_display_containing_point(displays, console_x, console_y)
    if console_disp is None:
        console_disp = displays[0]

    # 2) Determinar pantalla del Visor (si hay >= 2 pantallas)
    visor_disp = None
    vp_str = str(visor_pref or "auto").strip().lower()
    if len(displays) >= 2:
        if vp_str.isdigit() and int(vp_str) in by_num:
            visor_disp = by_num[int(vp_str)]
        else:
            # Siguiente o contraria respecto a la pantalla definida de la Consola
            cur_idx = next((i for i, d in enumerate(displays) if d["num"] == console_disp["num"]), 0)
            next_idx = (cur_idx + 1) % len(displays)
            visor_disp = displays[next_idx]
    elif vp_str.isdigit() and int(vp_str) == 1:
        visor_disp = None

    return {
        "displays": displays,
        "count": len(displays),
        "consoleDisplay": console_disp,
        "visorDisplay": visor_disp,
        "secondary": visor_disp,
        "consolePref": cp_str,
        "visorPref": vp_str,
    }


def identify_displays_overlay(displays: list[dict[str, Any]], duration_sec: float = 2.5) -> bool:
    """Muestra números gigantes (1, 2, 3...) sobre cada monitor físico conectado durante 2.5s."""
    if not displays:
        return False
    payload_json = json.dumps(displays, ensure_ascii=False)

    if sys.platform == "win32":
        ps_bin = shutil.which("powershell.exe") or shutil.which("pwsh.exe")
        if ps_bin:
            ps_code = (
                "Add-Type -AssemblyName System.Windows.Forms; "
                "Add-Type -AssemblyName System.Drawing; "
                f"$disps = ConvertFrom-Json '{payload_json.replace(chr(39), chr(39)*2)}'; "
                "$forms = @(); "
                "foreach ($d in $disps) { "
                "  $f = New-Object System.Windows.Forms.Form; "
                "  $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.TopMost = $true; "
                "  $f.ShowInTaskbar = $false; $f.BackColor = [System.Drawing.ColorTranslator]::FromHtml('#093B80'); "
                "  $w = 380; $h = 220; "
                "  $f.Bounds = New-Object System.Drawing.Rectangle(($d.left + [int](($d.width - $w)/2)), ($d.top + [int](($d.height - $h)/2)), $w, $h); "
                "  $l1 = New-Object System.Windows.Forms.Label; $l1.Text = [string]$d.num; "
                "  $l1.ForeColor = [System.Drawing.Color]::White; $l1.Font = New-Object System.Drawing.Font('Segoe UI', 68, [System.Drawing.FontStyle]::Bold); "
                "  $l1.TextAlign = 'MiddleCenter'; $l1.Dock = 'Fill'; $f.Controls.Add($l1); "
                "  $l2 = New-Object System.Windows.Forms.Label; $l2.Text = ('Pantalla ' + $d.num + ' · ' + $d.width + 'x' + $d.height); "
                "  $l2.ForeColor = [System.Drawing.ColorTranslator]::FromHtml('#A7F3D0'); $l2.Font = New-Object System.Drawing.Font('Segoe UI', 13, [System.Drawing.FontStyle]::Bold); "
                "  $l2.TextAlign = 'MiddleCenter'; $l2.Dock = 'Bottom'; $l2.Height = 42; $f.Controls.Add($l2); "
                "  $f.Show(); $forms += $f; "
                "} "
                "[System.Windows.Forms.Application]::DoEvents(); "
                f"Start-Sleep -Milliseconds {int(duration_sec * 1000)}; "
                "foreach ($f in $forms) { $f.Close() }"
            )
            try:
                subprocess.Popen(
                    [ps_bin, "-NoProfile", "-STA", "-Command", ps_code],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                    **popen_silent_kwargs(),
                )
                return True
            except Exception:
                pass

    helper_code = r"""
import json, sys
displays = json.loads(sys.argv[1])
dur_ms = int(float(sys.argv[2]) * 1000)
try:
    import tkinter as tk
except Exception:
    sys.exit(1)

root = tk.Tk()
root.withdraw()
wins = []
for d in displays:
    top = tk.Toplevel(root)
    top.overrideredirect(True)
    try:
        top.attributes("-topmost", True)
        top.attributes("-alpha", 0.94)
    except Exception:
        pass
    top.configure(bg="#093B80")
    box_w, box_h = 380, 220
    cx = int(d["left"] + (d["width"] - box_w) // 2)
    cy = int(d["top"] + (d["height"] - box_h) // 2)
    top.geometry(f"{box_w}x{box_h}+{cx}+{cy}")
    frame = tk.Frame(top, bg="#093B80", highlightbackground="#00CD89", highlightthickness=4)
    frame.pack(fill="both", expand=True)
    lbl_num = tk.Label(frame, text=str(d["num"]), fg="#FFFFFF", bg="#093B80", font=("Helvetica", 84, "bold"))
    lbl_num.pack(pady=(12, 0))
    sub = f"Pantalla {d['num']} · {d['width']}×{d['height']}" + (" (Principal)" if d.get("isPrimary") else "")
    lbl_sub = tk.Label(frame, text=sub, fg="#A7F3D0", bg="#093B80", font=("Helvetica", 15, "bold"))
    lbl_sub.pack(pady=(0, 14))
    wins.append(top)

root.after(dur_ms, root.destroy)
root.mainloop()
"""
    try:
        subprocess.Popen(
            [sys.executable, "-c", helper_code, payload_json, str(duration_sec)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            **popen_silent_kwargs(),
        )
        return True
    except Exception:
        return False


def _macos_url_condition(port_str: str, role: str) -> str:
    if role == "visor":
        return (
            f'(u contains "localhost:{port_str}/visor" or u contains "127.0.0.1:{port_str}/visor" '
            f'or u contains "[::1]:{port_str}/visor")'
        )
    return (
        f'((u contains "localhost:{port_str}" or u contains "127.0.0.1:{port_str}" or u contains "[::1]:{port_str}") '
        f'and (u does not contain "/visor") and (u does not contain "/letrador") and (u does not contain "/obs") '
        f'and (u does not contain "/mando"))'
    )


def _win_find_window_hwnd(role: str):
    user32 = ctypes.windll.user32
    matched_hwnd = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_long)

    def _enum_win(hwnd, lParam):
        if not user32.IsWindowVisible(ctypes.c_void_p(hwnd)):
            return 1
        length = user32.GetWindowTextLengthW(ctypes.c_void_p(hwnd))
        if length <= 0:
            return 1
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(ctypes.c_void_p(hwnd), buf, length + 1)
        title = (buf.value or "").lower()
        if role == "visor":
            if "proyekmedia" in title and "visor" in title:
                matched_hwnd.append(hwnd)
                return 0
        else:
            if "proyekmedia" in title and "visor" not in title:
                matched_hwnd.append(hwnd)
                return 0
        return 1

    cb = WNDENUMPROC(_enum_win)
    user32.EnumWindows(cb, 0)
    return matched_hwnd[0] if matched_hwnd else None


def focus_app_window(port: int, role: str = "console") -> bool:
    """Trae al frente y restaura la ventana existente de la Consola o del Visor."""
    port_str = str(port)
    if sys.platform == "darwin":
        url_cond = _macos_url_condition(port_str, role)
        for app_name in ("Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"):
            script = (
                f'if application "{app_name}" is running then\n'
                f'  tell application "{app_name}"\n'
                '    repeat with w in windows\n'
                '      try\n'
                '        set tabCount to count of tabs of w\n'
                '        repeat with i from 1 to tabCount\n'
                '          set u to URL of tab i of w\n'
                f'          if {url_cond} then\n'
                '            if active tab index of w is not i then set active tab index of w to i\n'
                '            try\n'
                '              if miniaturized of w is true then set miniaturized of w to false\n'
                '            end try\n'
                '            try\n'
                '              set index of w to 1\n'
                '            end try\n'
                '            activate\n'
                '            return "FOCUSED"\n'
                '          end if\n'
                '        end repeat\n'
                '      end try\n'
                '    end repeat\n'
                '  end tell\n'
                'end if\n'
                'return "NONE"\n'
            )
            try:
                res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=2.0)
                if "FOCUSED" in (res.stdout or ""):
                    return True
            except Exception:
                continue
        return False

    if sys.platform == "win32":
        try:
            hwnd_raw = _win_find_window_hwnd(role)
            if hwnd_raw:
                user32 = ctypes.windll.user32
                hwnd = ctypes.c_void_p(hwnd_raw)
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                user32.SetForegroundWindow(hwnd)
                return True
        except Exception:
            pass
        return False

    wmctrl = shutil.which("wmctrl")
    if wmctrl:
        title_match = "ProyekMedIA — Visor" if role == "visor" else "ProyekMedIA"
        try:
            res = subprocess.run([wmctrl, "-a", title_match], capture_output=True, text=True, timeout=1.5)
            return res.returncode == 0
        except Exception:
            pass
    return False


def show_desktop_notice(title: str, message: str) -> None:
    """Muestra una notificación breve no bloqueante del sistema operativo."""
    if sys.platform == "darwin":
        safe_title = str(title or "ProyekMedIA").replace("\\", "\\\\").replace('"', '\\"')
        safe_msg = str(message or "").replace("\\", "\\\\").replace('"', '\\"')
        try:
            subprocess.Popen(
                ["osascript", "-e", f'display notification "{safe_msg}" with title "{safe_title}"'],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except Exception:
            pass
    elif sys.platform.startswith("linux"):
        ns = shutil.which("notify-send")
        if ns:
            try:
                subprocess.Popen([ns, str(title or "ProyekMedIA"), str(message or "")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except Exception:
                pass


def place_browser_window_on_display(
    port: int,
    target: dict[str, Any],
    *,
    role: str = "visor",
    force_place: bool = False,
    visor_fullscreen_active: bool = False,
    visor_fullscreen_ts: float = 0.0,
) -> bool:
    """Mueve la ventana del Visor o de la Consola al monitor destino en macOS, Windows o Linux."""
    if not target:
        return False
    if role == "visor" and not force_place and visor_fullscreen_active and (time.time() - visor_fullscreen_ts) < 8.0:
        return True

    left = int(target["left"])
    top = int(target["top"])
    tw = int(target["width"])
    th = int(target["height"])
    right = left + tw
    bottom = top + th
    port_str = str(port)

    if sys.platform == "darwin":
        url_cond = _macos_url_condition(port_str, role)

        for app_name in ("Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"):
            script = (
                f'if application "{app_name}" is running then\n'
                f'  tell application "{app_name}"\n'
                '    repeat with w in windows\n'
                '      try\n'
                '        set tabCount to count of tabs of w\n'
                '        repeat with i from 1 to tabCount\n'
                '          set u to URL of tab i of w\n'
                f'          if {url_cond} then\n'
                '            if active tab index of w is not i then set active tab index of w to i\n'
                '            set curMode to mode of w\n'
                '            if curMode is not "normal" then\n'
                '              return "ALREADY_FULLSCREEN"\n'
                '            end if\n'
                '            set b to bounds of w\n'
                '            set bw to (item 3 of b) - (item 1 of b)\n'
                '            set bh to (item 4 of b) - (item 2 of b)\n'
                '            set midX to ((item 1 of b) + (item 3 of b)) / 2\n'
                '            set midY to ((item 2 of b) + (item 4 of b)) / 2\n'
                f'            if (midX >= {left} and midX < {right} and midY >= {top} and midY < {bottom} and bw >= ({tw} - 120) and bh >= ({th} - 120)) then\n'
                '              return "ALREADY_PLACED"\n'
                '            end if\n'
                f'            set bounds of w to {{{left}, {top}, {right}, {bottom}}}\n'
                '            return "PLACED"\n'
                '          end if\n'
                '        end repeat\n'
                '      end try\n'
                '    end repeat\n'
                '  end tell\n'
                'end if\n'
                'return "NONE"\n'
            )
            try:
                res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=1.4)
                out = res.stdout or ""
                if ("PLACED" in out) or ("ALREADY_FULLSCREEN" in out) or ("ALREADY_PLACED" in out):
                    return True
            except Exception:
                continue
        return False

    if sys.platform == "win32":
        try:
            hwnd_raw = _win_find_window_hwnd(role)
            if hwnd_raw:
                user32 = ctypes.windll.user32
                hwnd = ctypes.c_void_p(hwnd_raw)
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                user32.SetWindowPos(hwnd, 0, left, top, tw, th, 0x0040)  # SWP_SHOWWINDOW
                return True
        except Exception:
            pass
        return False

    # Linux (X11 wmctrl si está disponible)
    wmctrl = shutil.which("wmctrl")
    if wmctrl:
        title_match = "ProyekMedIA — Visor" if role == "visor" else "ProyekMedIA"
        try:
            res = subprocess.run(
                [wmctrl, "-r", title_match, "-e", f"0,{left},{top},{tw},{th}"],
                capture_output=True,
                text=True,
                timeout=1.5,
            )
            return res.returncode == 0
        except Exception:
            pass
    return False


def pick_folder_cross_platform() -> dict[str, Any]:
    """Abre el selector nativo de carpetas en macOS, Windows y Linux."""
    prompt_txt = "Selecciona la carpeta de tu equipo con videos y fondos para ProyekMedIA"

    if sys.platform == "darwin":
        script = f'POSIX path of (choose folder with prompt "{prompt_txt}")'
        try:
            res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=180)
            if res.returncode == 0 and res.stdout.strip():
                return {"supported": True, "cancelled": False, "path": os.path.abspath(res.stdout.strip())}
            return {"supported": True, "cancelled": True, "path": ""}
        except Exception as exc:
            return {"supported": True, "cancelled": True, "path": "", "error": str(exc)}

    if sys.platform == "win32":
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; "
            f"$dlg.Description = '{prompt_txt}'; "
            "$dlg.ShowNewFolderButton = $true; "
            "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { "
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "Write-Output $dlg.SelectedPath }"
        )
        for ps_bin in ("powershell.exe", "pwsh.exe"):
            found_ps = shutil.which(ps_bin)
            if not found_ps:
                continue
            try:
                res = subprocess.run(
                    [found_ps, "-NoProfile", "-STA", "-Command", ps_script],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=180,
                    **popen_silent_kwargs(),
                )
                chosen = (res.stdout or "").strip()
                if res.returncode == 0 and chosen and os.path.isdir(chosen):
                    return {"supported": True, "cancelled": False, "path": os.path.abspath(chosen)}
                return {"supported": True, "cancelled": True, "path": ""}
            except Exception:
                break

    # Linux (zenity -> kdialog)
    if sys.platform.startswith("linux"):
        zenity = shutil.which("zenity")
        if zenity:
            try:
                res = subprocess.run(
                    [zenity, "--file-selection", "--directory", f"--title={prompt_txt}"],
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                chosen = (res.stdout or "").strip()
                if res.returncode == 0 and chosen:
                    return {"supported": True, "cancelled": False, "path": os.path.abspath(chosen)}
                return {"supported": True, "cancelled": True, "path": ""}
            except Exception:
                pass
        kdialog = shutil.which("kdialog")
        if kdialog:
            try:
                res = subprocess.run(
                    [kdialog, "--getexistingdirectory", os.path.expanduser("~"), "--title", prompt_txt],
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                chosen = (res.stdout or "").strip()
                if res.returncode == 0 and chosen:
                    return {"supported": True, "cancelled": False, "path": os.path.abspath(chosen)}
                return {"supported": True, "cancelled": True, "path": ""}
            except Exception:
                pass

    # Fallback universal con tkinter en subproceso aislado
    tk_code = (
        "import sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "r = tk.Tk(); r.withdraw()\n"
        "try: r.attributes('-topmost', True)\n"
        "except Exception: pass\n"
        f"p = filedialog.askdirectory(title={prompt_txt!r})\n"
        "if p: sys.stdout.write(p)\n"
    )
    try:
        res = subprocess.run(
            [sys.executable, "-c", tk_code],
            capture_output=True,
            text=True,
            timeout=180,
            **popen_silent_kwargs(),
        )
        chosen = (res.stdout or "").strip()
        if res.returncode == 0 and chosen and os.path.isdir(chosen):
            return {"supported": True, "cancelled": False, "path": os.path.abspath(chosen)}
        if res.returncode == 0:
            return {"supported": True, "cancelled": True, "path": ""}
    except Exception:
        pass

    return {"supported": False, "cancelled": True, "path": ""}


def pick_audio_files_cross_platform() -> dict[str, Any]:
    """Abre selector nativo multi-archivo de audio sin usar <input type='file'> del navegador."""
    prompt_txt = "Selecciona uno o más archivos de audio para ProyekMedIA"

    if sys.platform == "darwin":
        script = (
            f'set chosenList to choose file with prompt "{prompt_txt}" with multiple selections allowed\n'
            'set outLines to {}\n'
            'repeat with f in chosenList\n'
            '  set end of outLines to POSIX path of f\n'
            'end repeat\n'
            'set AppleScript\'s text item delimiters to linefeed\n'
            'return outLines as text\n'
        )
        try:
            res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=180)
            if res.returncode == 0 and res.stdout.strip():
                paths = [os.path.abspath(line.strip()) for line in res.stdout.splitlines() if line.strip() and os.path.isfile(line.strip())]
                return {"supported": True, "cancelled": len(paths) == 0, "paths": paths}
            return {"supported": True, "cancelled": True, "paths": []}
        except Exception as exc:
            return {"supported": True, "cancelled": True, "paths": [], "error": str(exc)}

    if sys.platform == "win32":
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$dlg = New-Object System.Windows.Forms.OpenFileDialog; "
            f"$dlg.Title = '{prompt_txt}'; "
            "$dlg.Multiselect = $true; "
            "$dlg.Filter = 'Archivos de audio (*.mp3;*.wav;*.m4a;*.aac;*.ogg;*.flac;*.wma;*.aiff;*.opus;*.mka;*.amr;*.webm)|*.mp3;*.wav;*.m4a;*.aac;*.ogg;*.flac;*.wma;*.aiff;*.opus;*.mka;*.amr;*.webm|Todos los archivos (*.*)|*.*'; "
            "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { "
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "$dlg.FileNames | ForEach-Object { Write-Output $_ } }"
        )
        for ps_bin in ("powershell.exe", "pwsh.exe"):
            found_ps = shutil.which(ps_bin)
            if not found_ps:
                continue
            try:
                res = subprocess.run(
                    [found_ps, "-NoProfile", "-STA", "-Command", ps_script],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=180,
                    **popen_silent_kwargs(),
                )
                paths = [os.path.abspath(l.strip()) for l in (res.stdout or "").splitlines() if l.strip() and os.path.isfile(l.strip())]
                if res.returncode == 0 and paths:
                    return {"supported": True, "cancelled": False, "paths": paths}
                return {"supported": True, "cancelled": True, "paths": []}
            except Exception:
                break

    if sys.platform.startswith("linux"):
        zenity = shutil.which("zenity")
        if zenity:
            try:
                res = subprocess.run(
                    [zenity, "--file-selection", "--multiple", "--separator=\n", f"--title={prompt_txt}"],
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                paths = [os.path.abspath(l.strip()) for l in (res.stdout or "").splitlines() if l.strip() and os.path.isfile(l.strip())]
                if res.returncode == 0 and paths:
                    return {"supported": True, "cancelled": False, "paths": paths}
                return {"supported": True, "cancelled": True, "paths": []}
            except Exception:
                pass
        kdialog = shutil.which("kdialog")
        if kdialog:
            try:
                res = subprocess.run(
                    [kdialog, "--getopenfilename", os.path.expanduser("~"), "--multiple", "--separate-output", "--title", prompt_txt],
                    capture_output=True,
                    text=True,
                    timeout=180,
                )
                paths = [os.path.abspath(l.strip()) for l in (res.stdout or "").splitlines() if l.strip() and os.path.isfile(l.strip())]
                if res.returncode == 0 and paths:
                    return {"supported": True, "cancelled": False, "paths": paths}
                return {"supported": True, "cancelled": True, "paths": []}
            except Exception:
                pass

    return {"supported": False, "cancelled": True, "paths": [], "error": "No hay selector de archivos nativo disponible"}


def find_available_port(preferred: int = 8888, host: str = "127.0.0.1", max_tries: int = 12) -> int:
    """Devuelve el puerto preferido si está libre o busca el siguiente disponible."""
    base = max(1024, int(preferred or 8888))
    for offset in range(max_tries):
        cand = base + offset
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, cand))
                return cand
            except OSError:
                continue
    return base


def _is_isolated_profile_safe(profile_dir: str) -> bool:
    """Garantiza que jamás se cierre un perfil personal del usuario."""
    if not profile_dir:
        return False
    norm = os.path.abspath(profile_dir).lower().replace("\\", "/")
    if "application support/google/chrome" in norm or "/appdata/local/google/chrome/user data" in norm:
        return False
    return "browser_console_profile" in norm or "proyekmedia" in norm


def _pid_matches_isolated_browser(pid: int, abs_prof: str) -> bool:
    """Confirma en macOS/Linux/Windows que un PID pertenece a nuestro navegador aislado."""
    if pid <= 1 or not _is_isolated_profile_safe(abs_prof):
        return False
    needle = f"--user-data-dir={abs_prof}".lower()
    if sys.platform != "win32":
        try:
            cmd = subprocess.check_output(
                ["ps", "-o", "command=", "-p", str(pid)],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1.5,
            ).strip().lower()
            return (
                needle in cmd
                and "--type=" not in cmd
                and any(b in cmd for b in ("google chrome", "microsoft edge", "brave browser", "chromium"))
            )
        except Exception:
            return False
    try:
        ps_q = (
            f"$p = Get-CimInstance Win32_Process -Filter 'ProcessId = {int(pid)}' -ErrorAction SilentlyContinue; "
            "if ($p) { $p.Name + '||' + $p.CommandLine }"
        )
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", ps_q],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.5,
            **popen_silent_kwargs(),
        )
        out = (res.stdout or "").strip().lower()
        return (
            "||" in out
            and abs_prof.lower().replace("/", "\\") in out.replace("/", "\\")
            and "--type=" not in out
            and any(b in out for b in ("chrome.exe", "msedge.exe", "brave.exe", "chromium.exe"))
        )
    except Exception:
        return False


def _find_isolated_browser_pids(profile_dir: str) -> list[int]:
    """Localiza únicamente los PIDs del navegador lanzados con --user-data-dir=<profile_dir>."""
    if not _is_isolated_profile_safe(profile_dir):
        return []
    abs_prof = os.path.abspath(profile_dir)
    pids: list[int] = []
    # 0) Vía rápida: PID exacto guardado por launch_proyekmedia.py (instantáneo en Windows/macOS/Linux)
    pid_file = os.path.join(os.path.dirname(abs_prof), "browser_console_pid.txt")
    if os.path.isfile(pid_file):
        try:
            raw_pid = open(pid_file, encoding="utf-8").read().strip()
            if raw_pid.isdigit():
                cand = int(raw_pid)
                if cand > 1 and _pid_matches_isolated_browser(cand, abs_prof):
                    pids.append(cand)
        except Exception:
            pass
    # 1) Revisar SingletonLock (macOS/Linux) verificando el comando real del proceso
    if sys.platform != "win32":
        lock_path = os.path.join(abs_prof, "SingletonLock")
        if os.path.islink(lock_path):
            try:
                target = os.readlink(lock_path)
                if "-" in target:
                    cand_pid = int(target.rsplit("-", 1)[-1])
                    if cand_pid > 1 and cand_pid not in pids and _pid_matches_isolated_browser(cand_pid, abs_prof):
                        pids.append(cand_pid)
            except Exception:
                pass
        # 2) Respaldo ps ax por si SingletonLock ya no apunta al padre exacto
        try:
            out = subprocess.check_output(
                ["ps", "-ax", "-o", "pid=,command="],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=2.0,
            )
            needle = f"--user-data-dir={abs_prof}".lower()
            for line in out.splitlines():
                parts = line.strip().split(None, 1)
                if len(parts) != 2:
                    continue
                pid_s, cmd = parts
                cmd_low = cmd.lower()
                if (
                    needle in cmd_low
                    and "--type=" not in cmd_low
                    and any(b in cmd_low for b in ("google chrome", "microsoft edge", "brave browser", "chromium"))
                ):
                    try:
                        p = int(pid_s)
                        if p > 1 and p != os.getpid() and p != os.getppid() and p not in pids:
                            pids.append(p)
                    except ValueError:
                        pass
        except Exception:
            pass
    elif not pids:
        try:
            # Escape seguro para rutas con apóstrofes, espacios o corchetes en Windows
            prof_win = abs_prof.replace("/", "\\").replace("'", "''")
            ps_q = (
                f"$needle = '{prof_win}'; "
                "Get-CimInstance Win32_Process | Where-Object { "
                "$_.Name -in @('chrome.exe','msedge.exe','brave.exe','chromium.exe') -and "
                "$_.CommandLine -and "
                "$_.CommandLine.IndexOf('--type=', [System.StringComparison]::OrdinalIgnoreCase) -lt 0 -and "
                "$_.CommandLine.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 "
                "} | Select-Object -ExpandProperty ProcessId"
            )
            res = subprocess.run(
                ["powershell.exe", "-NoProfile", "-Command", ps_q],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=3.5,
                **popen_silent_kwargs(),
            )
            for line in (res.stdout or "").splitlines():
                line = line.strip()
                if line.isdigit():
                    p = int(line)
                    if p > 1 and p not in pids:
                        pids.append(p)
        except Exception:
            pass
    return pids


def terminate_isolated_browser(profile_dir: str, timeout: float = 2.0) -> bool:
    """Cierra limpiamente SOLO la instancia aislada del navegador y borra bloqueos Singleton."""
    if not _is_isolated_profile_safe(profile_dir):
        return False
    import signal

    abs_prof = os.path.abspath(profile_dir)
    pids = _find_isolated_browser_pids(abs_prof)
    killed_any = False

    if pids:
        if sys.platform != "win32":
            for pid in pids:
                try:
                    os.kill(pid, signal.SIGTERM)
                    killed_any = True
                except OSError:
                    pass
            deadline = time.time() + max(0.3, timeout)
            while time.time() < deadline:
                alive = []
                for pid in pids:
                    try:
                        os.kill(pid, 0)
                        alive.append(pid)
                    except OSError:
                        pass
                if not alive:
                    break
                time.sleep(0.08)
            else:
                for pid in alive:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass
        else:
            for pid in pids:
                try:
                    subprocess.run(
                        ["taskkill", "/PID", str(pid), "/T", "/F"],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=3.0,
                        **popen_silent_kwargs(),
                    )
                    killed_any = True
                except Exception:
                    pass

    # Limpiar locks Singleton y archivo PID obsoletos para arranque instantáneo
    for lock_path in (
        os.path.join(abs_prof, "SingletonLock"),
        os.path.join(abs_prof, "SingletonCookie"),
        os.path.join(abs_prof, "SingletonSocket"),
        os.path.join(os.path.dirname(abs_prof), "browser_console_pid.txt"),
    ):
        try:
            if os.path.islink(lock_path) or os.path.exists(lock_path):
                os.unlink(lock_path)
        except OSError:
            pass
    return killed_any


def prune_isolated_browser_cache(profile_dir: str) -> None:
    """Elimina cachés/modelos pesados que inflan el perfil aislado y frenan Chrome offline."""
    if not _is_isolated_profile_safe(profile_dir) or not os.path.isdir(profile_dir):
        return
    bloat_items = (
        "component_crx_cache",
        "optimization_guide_model_store",
        "WasmTtsEngine",
        "Safe Browsing",
        "OnDeviceHeadSuggestModel",
        "CertificateRevocation",
        "ActorSafetyLists",
        "OptimizationHints",
        "PKIMetadata",
        "OptGuidePredictionModels",
        "OptimizationGuideModelsManifest",
        "BrowserMetrics-spare.pma",
        "chrome_debug.log",
    )
    for name in bloat_items:
        target = os.path.join(profile_dir, name)
        try:
            if os.path.isdir(target):
                shutil.rmtree(target, ignore_errors=True)
            elif os.path.isfile(target) or os.path.islink(target):
                os.unlink(target)
        except OSError:
            pass


def terminate_macos_switcher() -> None:
    """Cierra de inmediato ProyekMedIA_Switcher.app en macOS para no dejar procesos en segundo plano."""
    if sys.platform != "darwin":
        return
    import signal

    my_pid = os.getpid()
    parent_pid = os.getppid()
    try:
        out = subprocess.check_output(
            ["ps", "-ax", "-o", "pid=,command="],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.5,
        )
        for line in out.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) != 2:
                continue
            pid_s, cmd = parts
            if "Helpers/ProyekMedIA_Switcher.app/Contents/MacOS/" in cmd:
                try:
                    pid = int(pid_s)
                    if pid > 1 and pid not in (my_pid, parent_pid):
                        os.kill(pid, signal.SIGTERM)
                except (ValueError, OSError):
                    pass
    except Exception:
        pass
