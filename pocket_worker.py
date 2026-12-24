"""
Persistent offline Spanish TTS worker using Kyutai PocketTTS (Python 3.12+ venv).

Communicates via JSON lines over stdin -> original stdout while redirecting any
third-party library output/logs to stderr so the protocol stream stays clean.
"""

from __future__ import annotations

import contextlib
import json
import os
import sys
import time
import warnings
import wave
from pathlib import Path
from typing import Any

# Auto-enable pure offline mode when Spanish ungated weights are cached locally.
_HF_HUB_CACHE = Path(
    os.environ.get("HF_HUB_CACHE")
    or os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub")
)
_UNGATED_REPO_DIR = _HF_HUB_CACHE / "models--kyutai--pocket-tts-without-voice-cloning"


def _has_cached_spanish_weights(repo_dir: Path) -> bool:
    if not repo_dir.is_dir():
        return False
    has_model = any(p.is_file() for p in repo_dir.glob("snapshots/*/languages/spanish*/model.safetensors"))
    has_tok = any(p.is_file() for p in repo_dir.glob("snapshots/*/languages/spanish*/tokenizer.json"))
    return has_model and has_tok


if _has_cached_spanish_weights(_UNGATED_REPO_DIR):
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")

warnings.filterwarnings("ignore", category=UserWarning)

_MODEL: Any = None
_VOICE_STATES: dict[str, Any] = {}


def _ensure_model() -> Any:
    """Lazy-load ungated Spanish PocketTTS weights cleanly on CPU."""
    global _MODEL
    if _MODEL is not None:
        return _MODEL

    from pocket_tts.models.tts_model import (
        DEFAULT_NOISE_CLAMP,
        DEFAULT_SAMPLER_DECODE_STEPS,
        TTSModel,
    )
    from pocket_tts.utils.config import CONFIGS_DIR, load_config

    cfg_path = CONFIGS_DIR / "spanish.yaml"
    cfg = load_config(cfg_path)
    if cfg.weights_path_without_voice_cloning:
        cfg.weights_path = cfg.weights_path_without_voice_cloning

    model = TTSModel._from_pydantic_config_with_weights(
        cfg,
        temp=cfg.default_temperature,
        sampler_decode_steps=DEFAULT_SAMPLER_DECODE_STEPS,
        noise_clamp=DEFAULT_NOISE_CLAMP,
        eos_threshold=cfg.default_eos_threshold,
        origin=cfg_path,
    )
    _MODEL = model
    return model


def _ensure_voice_state(model: Any, voice_path: str) -> Any:
    resolved = str(Path(voice_path).resolve()) if os.path.exists(voice_path) else voice_path
    cached = _VOICE_STATES.get(resolved)
    if cached is not None:
        return cached
    state = model.get_state_for_audio_prompt(resolved)
    _VOICE_STATES[resolved] = state
    return state


def _write_wav_int16(audio_tensor: Any, sample_rate: int, out_path: str) -> int:
    """Write 1D/2D torch audio tensor to mono 16-bit PCM WAV atomically."""
    import torch

    with torch.no_grad():
        pcm = audio_tensor.detach().cpu().float().squeeze()
        if pcm.ndim > 1:
            pcm = pcm[0]
        pcm_int16 = (pcm.clamp(-1.0, 1.0) * 32767.0).to(torch.int16).contiguous()
        raw_bytes = pcm_int16.numpy().tobytes()
        n_samples = int(pcm_int16.numel())

    out_dir = os.path.dirname(os.path.abspath(out_path))
    os.makedirs(out_dir, exist_ok=True)
    tmp_path = f"{out_path}.tmp_{os.getpid()}"
    try:
        with wave.open(tmp_path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(int(sample_rate))
            wf.writeframes(raw_bytes)
        os.replace(tmp_path, out_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
    return n_samples


def _handle_request(req: dict[str, Any]) -> dict[str, Any]:
    req_id = req.get("id")
    cmd = str(req.get("cmd") or "").strip().lower()

    if cmd == "ping":
        return {
            "id": req_id,
            "ok": True,
            "loaded": _MODEL is not None,
            "offline": os.environ.get("HF_HUB_OFFLINE") == "1",
        }

    if cmd == "shutdown":
        return {"id": req_id, "ok": True, "shutdown": True}

    if cmd == "warmup":
        t0 = time.monotonic()
        model = _ensure_model()
        voice_path = str(req.get("voice_path") or "").strip()
        if voice_path:
            _ensure_voice_state(model, voice_path)
        return {
            "id": req_id,
            "ok": True,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
        }

    if cmd == "synth":
        text = str(req.get("text") or "").strip()
        voice_path = str(req.get("voice_path") or "").strip()
        out_path = str(req.get("out_path") or "").strip()
        if not text:
            return {"id": req_id, "ok": False, "error": "Texto vacío para sintetizar."}
        if not voice_path:
            return {"id": req_id, "ok": False, "error": "Falta ruta/referencia de voz."}
        if not out_path:
            return {"id": req_id, "ok": False, "error": "Falta ruta de salida WAV."}

        t0 = time.monotonic()
        model = _ensure_model()
        voice_state = _ensure_voice_state(model, voice_path)
        audio = model.generate_audio(voice_state, text, copy_state=True)
        sr = int(getattr(model, "sample_rate", 24000) or 24000)
        n_samples = _write_wav_int16(audio, sr, out_path)
        dur_ms = int((n_samples / float(sr)) * 1000) if sr > 0 else 0
        return {
            "id": req_id,
            "ok": True,
            "out_path": out_path,
            "sample_rate": sr,
            "samples": n_samples,
            "duration_ms": dur_ms,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
        }

    return {"id": req_id, "ok": False, "error": f"Comando desconocido: {cmd}"}


def main() -> int:
    proto_out = sys.stdout
    # Isolate sys.stdout so any third-party library writes go to stderr instead.
    sys.stdout = sys.stderr

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        should_exit = False
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("La petición debe ser un objeto JSON.")
            req_id = req.get("id")
            with contextlib.redirect_stdout(sys.stderr):
                resp = _handle_request(req)
            should_exit = bool(resp.get("shutdown"))
        except Exception as exc:
            resp = {
                "id": req_id,
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
            }

        proto_out.write(json.dumps(resp, ensure_ascii=False) + "\n")
        proto_out.flush()
        if should_exit:
            break

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
