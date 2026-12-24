"""Carga centralizada de configuración local para ProyekMedIA (config.json + env)."""
from __future__ import annotations

import json
import os
from typing import Any

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.environ.get("PROYEKMEDIA_CONFIG_PATH") or os.path.join(BASE_DIR, "config.json")

DEFAULT_CONFIG: dict[str, Any] = {
    "data_dir": "./data",
    "medios_dir": "./medios_locales",
    "fondos_dir": "./fondos",
    "audio_local_dir": "./audio_local",
    "chrome_app": "Google Chrome",
    "chrome_profile": "Profile 1",
    "chrome_user_data_dir": "",
    "host": "127.0.0.1",
    "port": 8888,
    "lan_enabled": False,
    "lan_token": "",
    "letrador_token": "",
    "feedback_webhook_url": "",
    "feedback_token": "",
    "feedback_email_to": "",
    "apibible_api_key": "",
    "yvp_app_key": "",
}


def load_config() -> dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    if os.path.isfile(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
                raw = json.load(fh)
            if isinstance(raw, dict):
                for k, v in raw.items():
                    if v is not None:
                        cfg[str(k)] = v
        except Exception:
            pass
    return cfg


def save_config(updates: dict[str, Any]) -> dict[str, Any]:
    cfg = load_config()
    for k, v in updates.items():
        if v is not None:
            cfg[str(k)] = v
    parent = os.path.dirname(os.path.abspath(CONFIG_PATH))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp_path = f"{CONFIG_PATH}.tmp_{os.getpid()}"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    try:
        os.chmod(tmp_path, 0o600)
    except OSError:
        pass
    os.replace(tmp_path, CONFIG_PATH)
    return cfg


def resolve_configured_path(
    env_key: str,
    cfg_key: str,
    default_rel: str,
    cfg: dict[str, Any] | None = None,
) -> str:
    env_val = (os.environ.get(env_key) or "").strip()
    if env_val:
        raw = env_val
    else:
        loaded = cfg if cfg is not None else load_config()
        cfg_val = str(loaded.get(cfg_key) or "").strip()
        raw = cfg_val or default_rel
    expanded = os.path.expanduser(raw)
    if os.path.isabs(expanded):
        return os.path.abspath(expanded)
    return os.path.abspath(os.path.join(BASE_DIR, expanded))
