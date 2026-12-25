"""Qwen3-TTS 本地语音合成 HTTP 服务（MoeSekai AI 剧场配套）

接口
  GET  /health                     是否已加载模型、当前设备、克隆音色状态
  POST /tts                        {"text","speaker","language","instruct"} → audio/wav
  POST /release                    卸载模型释放显存
  GET  /speakers                   可用的内置说话人 / 克隆音色

鉴权：请求头 X-TTS-Key，默认 qwen-tts-2f9c7d1a（可用环境变量 TTS_API_KEY 覆盖，留空则关闭鉴权）

两种发声方式（二选一，按 speaker 自动判断）
  1. 内置音色：Qwen3-TTS-12Hz-1.7B-CustomVoice，speaker 例如 "Vivian" / "Serena" / "Ono_Anna" ...
  2. 克隆音色：Qwen3-TTS-12Hz-1.7B-Base + 一段参考音频。speaker 等于 TTS_CLONE_VOICE_ID（默认 "linnea"）时走克隆。

环境变量
  TTS_MODEL_DIR        Base 模型目录（克隆用），默认 ./models/Qwen3-TTS-12Hz-1.7B-Base
  TTS_CUSTOM_MODEL_DIR CustomVoice 模型目录，默认 ./models/Qwen3-TTS-12Hz-1.7B-CustomVoice
  TTS_CLONE_REF        参考音频 wav 路径，默认 ./ref/ref.wav
  TTS_CLONE_REF_TEXT   参考音频对应的文字（不填则退化为 x_vector_only 模式）
  TTS_CLONE_VOICE_ID   克隆音色名，默认 linnea
  TTS_DEVICE           cuda:0 / cpu，默认自动
  TTS_DTYPE            bfloat16 / float16 / float32，默认自动
  TTS_PORT / TTS_HOST  默认 8790 / 127.0.0.1
  HF_ENDPOINT          国内网络可设为 https://hf-mirror.com 或改用 ModelScope（见 SKILL.md）

首次启动若模型目录不存在，会尝试用 modelscope 的 snapshot_download 自动拉取。
"""
from __future__ import annotations

import io
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import List, Optional

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
log = logging.getLogger("qwen-tts")
logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")

MODEL_DIR = Path(os.environ.get("TTS_MODEL_DIR", BASE_DIR / "models" / "Qwen3-TTS-12Hz-1.7B-Base"))
CUSTOM_MODEL_DIR = Path(os.environ.get("TTS_CUSTOM_MODEL_DIR", BASE_DIR / "models" / "Qwen3-TTS-12Hz-1.7B-CustomVoice"))
CLONE_REF = Path(os.environ.get("TTS_CLONE_REF", BASE_DIR / "ref" / "ref.wav"))
CLONE_REF_TEXT = os.environ.get("TTS_CLONE_REF_TEXT", "")
CLONE_VOICE_ID = os.environ.get("TTS_CLONE_VOICE_ID", "linnea")
API_KEY = os.environ.get("TTS_API_KEY", "qwen-tts-2f9c7d1a")
PORT = int(os.environ.get("TTS_PORT", "8790"))
HOST = os.environ.get("TTS_HOST", "127.0.0.1")
DEVICE = os.environ.get("TTS_DEVICE") or ("cuda:0" if torch.cuda.is_available() else "cpu")
DTYPE = os.environ.get("TTS_DTYPE") or ("bfloat16" if str(DEVICE).startswith("cuda") else "float32")
CHUNK_CHARS = int(os.environ.get("TTS_CHUNK_CHARS", "120"))
CHUNK_SILENCE = float(os.environ.get("TTS_CHUNK_SILENCE", "0.18"))
DEFAULT_SPEAKER = os.environ.get("TTS_DEFAULT_SPEAKER", "Vivian")
DEFAULT_LANGUAGE = os.environ.get("TTS_DEFAULT_LANGUAGE", "Chinese")
MAX_TEXT_CHARS = int(os.environ.get("TTS_MAX_TEXT_CHARS", "600"))

SPEAKERS = ["Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ryan", "Aiden", "Ono_Anna", "Sohee"]

app = FastAPI(title="Qwen3-TTS Local Service", version="1.0")

_state_lock = threading.Lock()
_infer_lock = threading.Lock()
_model = None            # 当前加载的模型（CustomVoice 或 Base）
_clone_prompt = None
_loaded_mode: Optional[str] = None   # "custom" | "clone"
_loaded_at: Optional[float] = None
_last_error: Optional[str] = None
_sample_rate = 24000


def _dtype():
    return {"bfloat16": torch.bfloat16, "float16": torch.float16, "float32": torch.float32}[DTYPE]


def _auto_download(target: Path, repo_id: str) -> None:
    """模型目录不存在时，尝试从 ModelScope 下载一份。"""
    if target.is_dir() and any(target.iterdir()):
        return
    try:
        from modelscope import snapshot_download
        log.info("模型不存在，从 ModelScope 下载 %s → %s", repo_id, target)
        target.parent.mkdir(parents=True, exist_ok=True)
        snapshot_download(repo_id, local_dir=str(target))
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"模型目录不存在：{target}，自动下载也失败：{exc}") from exc


def _load(mode: str):
    global _model, _clone_prompt, _loaded_mode, _loaded_at, _last_error
    with _state_lock:
        if _model is not None and _loaded_mode == mode:
            return
        try:
            from qwen_tts import Qwen3TTSModel
            if mode == "clone":
                _auto_download(MODEL_DIR, "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
                if not CLONE_REF.is_file():
                    raise RuntimeError(f"克隆参考音频不存在：{CLONE_REF}")
                m = Qwen3TTSModel.from_pretrained(str(MODEL_DIR), device_map=DEVICE, dtype=_dtype(), attn_implementation="sdpa")
                if CLONE_REF_TEXT.strip():
                    prompt = m.create_voice_clone_prompt(ref_audio=str(CLONE_REF), ref_text=CLONE_REF_TEXT, x_vector_only_mode=False)
                else:
                    prompt = m.create_voice_clone_prompt(ref_audio=str(CLONE_REF), x_vector_only_mode=True)
                _model, _clone_prompt = m, prompt
            else:
                _auto_download(CUSTOM_MODEL_DIR, "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice")
                _model = Qwen3TTSModel.from_pretrained(str(CUSTOM_MODEL_DIR), device_map=DEVICE, dtype=_dtype(), attn_implementation="sdpa")
                _clone_prompt = None
            _loaded_mode = mode
            _loaded_at = time.time()
            _last_error = None
            log.info("模型加载完成：mode=%s device=%s dtype=%s", mode, DEVICE, DTYPE)
        except Exception as exc:  # noqa: BLE001
            _model = None
            _clone_prompt = None
            _loaded_mode = None
            _last_error = f"{type(exc).__name__}: {exc}"
            log.exception("模型加载失败")
            raise


def _release():
    global _model, _clone_prompt, _loaded_mode, _loaded_at
    with _state_lock:
        _model = None
        _clone_prompt = None
        _loaded_mode = None
        _loaded_at = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def _split_text(text: str) -> List[str]:
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= CHUNK_CHARS:
        return [text]
    parts = re.split(r"(?<=[。！？!?；;，,、\n])", text)
    chunks, cur = [], ""
    for part in parts:
        part = part.strip()
        if not part:
            continue
        if len(cur) + len(part) <= CHUNK_CHARS:
            cur += part
        else:
            if cur:
                chunks.append(cur)
            while len(part) > CHUNK_CHARS:
                chunks.append(part[:CHUNK_CHARS])
                part = part[CHUNK_CHARS:]
            cur = part
    if cur:
        chunks.append(cur)
    return chunks or [text[:CHUNK_CHARS]]


class TTSRequest(BaseModel):
    text: str = Field(..., description="要合成的文本")
    speaker: Optional[str] = Field(default=None, description="内置说话人名，或克隆音色名（默认 linnea）")
    language: Optional[str] = Field(default=None, description="Chinese / English / Japanese / Auto ...")
    instruct: Optional[str] = Field(default=None, description="语气/风格指令，仅内置音色生效")
    max_new_tokens: Optional[int] = Field(default=None, ge=64, le=8192)
    seed: Optional[int] = None
    do_sample: bool = True
    top_k: int = Field(default=20, ge=0, le=500)
    top_p: float = Field(default=0.8, ge=0.0, le=1.0)
    temperature: float = Field(default=1.0, ge=0.01, le=2.0)
    repetition_penalty: float = Field(default=1.05, ge=0.5, le=5.0)


def _require_key(key: Optional[str]) -> None:
    if API_KEY and (key or "") != API_KEY:
        raise HTTPException(401, "X-TTS-Key 不正确")


@app.get("/health")
def health() -> dict:
    return {
        "ok": _model is not None or _last_error is None,
        "loaded": _model is not None,
        "mode": _loaded_mode,
        "device": DEVICE,
        "dtype": DTYPE,
        "cuda_available": torch.cuda.is_available(),
        "model_dir": str(MODEL_DIR),
        "custom_model_dir": str(CUSTOM_MODEL_DIR),
        "clone_voice": CLONE_VOICE_ID,
        "clone_ref_exists": CLONE_REF.is_file(),
        "loaded_at": _loaded_at,
        "last_error": _last_error,
    }


@app.get("/speakers")
def speakers() -> dict:
    return {"clone_voice_id": CLONE_VOICE_ID, "speakers": SPEAKERS}


@app.post("/release")
def release(x_tts_key: Optional[str] = Header(default=None, alias="X-TTS-Key")) -> dict:
    _require_key(x_tts_key)
    _release()
    return {"ok": True, "loaded": False}


@app.post("/tts")
def tts(req: TTSRequest, x_tts_key: Optional[str] = Header(default=None, alias="X-TTS-Key")) -> Response:
    global _sample_rate
    _require_key(x_tts_key)
    text = (req.text or "").strip()[:MAX_TEXT_CHARS]
    if not text:
        raise HTTPException(400, "text 为空")
    speaker = (req.speaker or DEFAULT_SPEAKER).strip()
    language = req.language or DEFAULT_LANGUAGE
    is_clone = speaker.lower() == CLONE_VOICE_ID.lower()
    try:
        _load("clone" if is_clone else "custom")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(503, str(exc)) from exc
    instruct = (req.instruct or "").strip() or None
    max_new_tokens = int(req.max_new_tokens or 2048)
    t0 = time.time()
    pieces: List[np.ndarray] = []
    with _infer_lock:
        for idx, chunk in enumerate(_split_text(text)):
            if req.seed is not None:
                torch.manual_seed(int(req.seed) + idx)
            with torch.inference_mode():
                if is_clone:
                    if _clone_prompt is not None:
                        wavs, sr = _model.generate_voice_clone(
                            text=chunk, language=language, voice_clone_prompt=_clone_prompt,
                            do_sample=req.do_sample, top_k=req.top_k, top_p=req.top_p,
                            temperature=req.temperature, repetition_penalty=req.repetition_penalty,
                            max_new_tokens=max_new_tokens,
                        )
                    else:
                        wavs, sr = _model.generate_voice_clone(
                            text=chunk, language=language, ref_audio=str(CLONE_REF), x_vector_only_mode=True,
                            do_sample=req.do_sample, top_k=req.top_k, top_p=req.top_p,
                            temperature=req.temperature, repetition_penalty=req.repetition_penalty,
                            max_new_tokens=max_new_tokens,
                        )
                else:
                    wavs, sr = _model.generate_custom_voice(
                        text=chunk, speaker=speaker, language=language, instruct=instruct,
                        do_sample=req.do_sample, top_k=req.top_k, top_p=req.top_p,
                        temperature=req.temperature, repetition_penalty=req.repetition_penalty,
                        max_new_tokens=max_new_tokens,
                    )
            _sample_rate = int(sr)
            pieces.append(np.asarray(wavs[0], dtype=np.float32))
            if idx != len(_split_text(text)) - 1 and CHUNK_SILENCE > 0:
                pieces.append(np.zeros(int(_sample_rate * CHUNK_SILENCE), dtype=np.float32))
    full = np.clip(np.concatenate(pieces) if len(pieces) > 1 else pieces[0], -1.0, 1.0)
    buf = io.BytesIO()
    sf.write(buf, full, _sample_rate, format="WAV", subtype="PCM_16")
    log.info("TTS ok: %d 字, speaker=%s, %.2fs", len(text), speaker, time.time() - t0)
    return Response(content=buf.getvalue(), media_type="audio/wav")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")