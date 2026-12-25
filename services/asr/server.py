# -*- coding: utf-8 -*-
"""SenseVoiceSmall 本地语音识别服务。

端口：8791
接口：
  GET  /health
  POST /asr       multipart/form-data，字段名 audio（wav/mp3/flac 均可）
  POST /release   卸载模型，释放显存
鉴权：请求头 X-ASR-Key，默认 sensevoice-local-2f9c7d1a

设计要点：
  - 模型懒加载：第一次 /asr 时才载入，平时不占显存。
  - /release 由 App 在退出语音通话时调用；下次通话再懒加载。
  - SenseVoiceSmall 自带语种、情感、声学事件标签，这里把情感标签映射成中文语气。
"""

from __future__ import annotations

import gc
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path
from typing import Any

# 可选：把另一个 Python 环境的 site-packages 加进来（比如 torch 装在别处）
for _extra in filter(None, os.environ.get("ASR_EXTRA_SITES", "").split(os.pathsep)):
    if os.path.isdir(_extra) and _extra not in sys.path:
        sys.path.append(_extra)

import torch
from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel

APP_DIR = Path(__file__).resolve().parent
MODEL_DIR = Path(os.environ.get("ASR_MODEL_DIR", APP_DIR / "models" / "SenseVoiceSmall"))
API_KEY = os.environ.get("ASR_API_KEY", "sensevoice-local-2f9c7d1a")
DEVICE = os.environ.get("ASR_DEVICE", "cuda:0" if torch.cuda.is_available() else "cpu")
PORT = int(os.environ.get("ASR_PORT", "8791"))
HOST = os.environ.get("ASR_HOST", "127.0.0.1")

app = FastAPI(title="SenseVoiceSmall ASR", version="1.0")

_model: Any = None
_model_lock = threading.Lock()
_infer_lock = threading.Lock()
_loaded_at: float | None = None
_last_error: str | None = None

EMOTION_MAP = {
    "HAPPY": "开心",
    "SAD": "难过",
    "ANGRY": "生气",
    "NEUTRAL": "平静",
    "FEARFUL": "害怕",
    "DISGUSTED": "厌恶",
    "SURPRISED": "惊讶",
    "EMO_UNKNOWN": "情绪不明显",
}
EVENT_MAP = {
    "Laughter": "笑声",
    "Cry": "哭声",
    "Crying": "哭声",
    "Sobbing": "哭声",
    "Weeping": "哭声",
    "Applause": "掌声",
    "Cough": "咳嗽",
    "Sneeze": "喷嚏",
    "Music": "音乐",
    "Speech": "说话",
    "Noise": "噪音",
    "Breath": "呼吸",
}
TAG_RE = re.compile(r"<\|([^|]+)\|>")
EMOJI_RE = re.compile(
    "[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]+", flags=re.UNICODE
)


def _find_model_dir() -> Path:
    """兼容 snapshot_download 的几种落盘位置。"""
    candidates = [
        MODEL_DIR,
        APP_DIR / "models" / "iic" / "SenseVoiceSmall",
        APP_DIR / "models" / "SenseVoiceSmall",
    ]
    for p in candidates:
        if p.is_dir() and any(p.iterdir()):
            return p
    # 兜底：在 models 下找任意包含 configuration.json / model.pt 的目录
    models_root = APP_DIR / "models"
    if models_root.is_dir():
        for p in models_root.rglob("configuration.json"):
            if p.parent.is_dir():
                return p.parent
    return MODEL_DIR


def _load_model() -> Any:
    global _model, _loaded_at, _last_error
    with _model_lock:
        if _model is not None:
            return _model
        model_dir = _find_model_dir()
        if not model_dir.is_dir() or not any(model_dir.iterdir()):
            # 首次运行：从 ModelScope 自动拉取 SenseVoiceSmall
            try:
                from modelscope import snapshot_download
                MODEL_DIR.parent.mkdir(parents=True, exist_ok=True)
                snapshot_download("iic/SenseVoiceSmall", local_dir=str(MODEL_DIR))
                model_dir = MODEL_DIR
            except Exception as exc:  # noqa: BLE001
                raise RuntimeError(f"模型目录不存在：{model_dir}，自动下载也失败：{exc}") from exc

        from funasr import AutoModel  # 延迟导入，避免服务启动时就加载 torch 扩展

        device = DEVICE
        if device.startswith("cuda") and not torch.cuda.is_available():
            device = "cpu"

        last: Exception | None = None
        # 先按官方推荐加载；若本机 fsmn-vad 未下载，则退回无 VAD 模式。
        for kwargs in (
            {"vad_model": "fsmn-vad", "vad_kwargs": {"max_single_segment_time": 30000}},
            {},
        ):
            try:
                _model = AutoModel(
                    model=str(model_dir),
                    trust_remote_code=True,
                    device=device,
                    disable_update=True,
                    **kwargs,
                )
                _loaded_at = time.time()
                _last_error = None
                return _model
            except Exception as e:  # noqa: BLE001
                last = e
                _model = None
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
        _last_error = "".join(traceback.format_exception_only(type(last), last)).strip() if last else "未知错误"
        raise RuntimeError(f"载入 SenseVoiceSmall 失败：{_last_error}")


def _release_model() -> None:
    global _model, _loaded_at
    with _model_lock:
        if _model is None:
            return
        _model = None
        _loaded_at = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def _check_key(key: str | None) -> None:
    if API_KEY and key != API_KEY:
        raise HTTPException(status_code=401, detail="X-ASR-Key 不正确")


def _extract_rich(raw: str) -> tuple[str, str | None, list[str]]:
    tags = [t.strip() for t in TAG_RE.findall(raw or "")]
    emotions = [EMOTION_MAP[t] for t in tags if t in EMOTION_MAP]
    events = list(dict.fromkeys(EVENT_MAP[t] for t in tags if t in EVENT_MAP))
    text = TAG_RE.sub("", raw or "")
    text = EMOJI_RE.sub("", text)
    text = re.sub(r"[ \t]+", " ", text).strip()
    tone = "、".join(dict.fromkeys(emotions)) if emotions else None
    if events:
        tone = (tone + "；" if tone else "") + "听到" + "、".join(dict.fromkeys(events))
    return text, tone, events


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "model": "iic/SenseVoiceSmall",
        "model_dir": str(_find_model_dir()),
        "loaded": _model is not None,
        "loaded_at": _loaded_at,
        "device": DEVICE,
        "cuda_available": torch.cuda.is_available(),
        "last_error": _last_error,
    }


@app.post("/release")
def release(x_asr_key: str | None = Header(default=None, alias="X-ASR-Key")) -> dict[str, Any]:
    _check_key(x_asr_key)
    _release_model()
    return {"ok": True, "loaded": False}


@app.post("/asr")
async def asr(
    audio: UploadFile = File(...),
    language: str = "auto",
    x_asr_key: str | None = Header(default=None, alias="X-ASR-Key"),
) -> JSONResponse:
    _check_key(x_asr_key)
    suffix = Path(audio.filename or "audio.wav").suffix.lower()
    if suffix not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".webm"}:
        suffix = ".wav"

    fd, tmp_name = tempfile.mkstemp(prefix="asr-", suffix=suffix, dir=str(APP_DIR / "tmp"))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        with tmp_path.open("wb") as f:
            shutil.copyfileobj(audio.file, f)
        if tmp_path.stat().st_size == 0:
            raise HTTPException(status_code=400, detail="空音频")
        if tmp_path.stat().st_size > 30 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="音频超过 30MB")

        model = _load_model()
        t0 = time.time()
        with _infer_lock:
            res = model.generate(
                input=str(tmp_path),
                cache={},
                language=language or "auto",
                use_itn=True,
                batch_size_s=60,
                merge_vad=True,
                merge_length_s=15,
            )
        elapsed = round(time.time() - t0, 3)
        raw = ""
        if isinstance(res, list) and res:
            raw = str(res[0].get("text", ""))
        elif isinstance(res, dict):
            raw = str(res.get("text", ""))

        # rich_transcription_postprocess 会把标签变成表情；先保留原始标签再做映射，
        # 这样语气和文本都稳定。
        text, tone, events = _extract_rich(raw)
        return JSONResponse(
            {
                "ok": True,
                "text": text,
                "tone": tone,
                "emotion": tone.split("；")[0] if tone else None,
                "events": events,
                "raw": raw,
                "elapsed": elapsed,
            }
        )
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass


if __name__ == "__main__":
    import uvicorn

    (APP_DIR / "tmp").mkdir(parents=True, exist_ok=True)
    uvicorn.run("server:app", host=HOST, port=PORT, log_level="info")
