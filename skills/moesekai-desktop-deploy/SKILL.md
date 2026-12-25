---
name: moesekai-desktop-deploy
description: 在自己的 Windows / Linux 电脑上部署 MoeSekai AI 剧场（AI 驱动的 Galgame 舞台）。当用户说「把这个剧场装到我的电脑上」「按我的显卡配一下本地 ASR/TTS」「显存不够怎么办」「CUDA 还是 Vulkan」「部署到桌面」时使用。覆盖：硬件探测 → 按显存选路线 → 装豆包 CLI → 装 ASR（SenseVoiceSmall）与 TTS（Qwen3-TTS）→ 配置环境变量 → 启动与自启 → 排错。
---

# MoeSekai AI 剧场 · 桌面部署

整套东西由 4 块组成，缺哪块都能降级跑：

| 组件 | 作用 | 必需 | 默认端口 |
|---|---|---|---|
| 剧场本体（Node） | 前端 + 后端编排（`server/server.mjs`） | 必需 | 8780 |
| 豆包 CLI | 提供 LLM 对话/导演能力（ACP 协议） | 必需 | 子进程 |
| TTS 服务（`services/tts`） | 把角色台词合成语音（Qwen3-TTS） | 可选 | 8790 |
| ASR 服务（`services/asr`） | 把玩家的语音转文字（SenseVoiceSmall） | 可选 | 8791 |

TTS 不可用时：如果有 `MINIMAX_API_KEY`，莉奈娅的台词会自动回退到 MiniMax 云端音色；ASR 不可用时：只禁用语音输入，文字照常玩。

---

## 第 0 步：先探测硬件，别上来就装

```powershell
# 1) 显卡与显存
Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM, DriverVersion
nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version --format=csv

# 2) Node 版本（建议 >= 20）
node -v; npm -v

# 3) Python（建议 3.11，两个语音服务各自建 venv）
py -0p        # 或 where.exe python
python -c "import sys;print(sys.version)"
```

再看一遍 `nvidia-smi` 的输出，按 **显存总量** 选路线：

| 显存 | 推荐路线 | 说明 |
|---|---|---|
| ≥ 12 GB（3060 12G / 4070 / 4080 / V100 16G…） | CUDA：TTS + ASR 都本地 | Qwen3-TTS 1.7B（约 4–5 GB）+ SenseVoiceSmall（约 1.5 GB）可同时常驻 |
| 8–10 GB | CUDA：二选一常驻 | 建议先只开 TTS（角色有声音更重要）；ASR 用 `POST /release` 释放后再切，或不开 ASR |
| 6 GB NVIDIA | CUDA：只开 ASR，TTS 用云端回退 | 或者反过来只开 TTS CustomVoice（不加载克隆 Base 模型会更省） |
| 无 NVIDIA / < 6 GB | Vulkan（AMD/Intel/老 N 卡）或纯 CPU | ASR 用 llama.cpp 的 FunASR Vulkan 版；TTS 走 MiniMax 云端回退 |
| 纯 CPU | 只跑剧场 + 豆包 CLI，语音全用云端 | 本地 Qwen3-TTS 在 CPU 上太慢，不推荐 |

记下结论：`ROUTE = cuda_all | cuda_tts | cuda_asr | vulkan_asr | cloud_only`。

---

## 第 1 步：装剧场本体

```powershell
cd <仓库目录>
npm install
npm run build          # 生成 dist/，后端会直接托管 dist/ 和 public/
```

（开发时想热更新用 `npm run dev`，Vite 在 5173，`/api` 代理到 8780。）

---

## 第 2 步：装豆包 CLI（没有它就只有壳，没有 AI）

```powershell
npm install -g @bytedance/doubao-cli
```

首次安装后按 CLI 的提示登录一次。然后验证路径能被解析到：

```powershell
npm root -g
# 确认这个文件存在：
Test-Path "$(npm root -g)\@bytedance\doubao-cli\scripts\run.cjs"
```

剧场默认就会通过 `npm root -g` 自动找它。找不到时用环境变量指定：
`DOUBAO_RUN_CJS=...\run.cjs`、`DOUBAO_NODE=...\node.exe`、`DOUBAO_CMD=...\doubao.cmd`。
更详细的协议与排错见 `skills/doubao-cli-chat-service/SKILL.md`。

---

## 第 3 步：装 TTS（`services/tts`，端口 8790）

CUDA 路线：

```powershell
cd services\tts
python -m venv .venv
.venv\Scripts\python -m pip install -U pip
# 1) 先装匹配 CUDA 的 torch（cu124 只是示例，按你驱动挑 cu121/cu124/cpu）
.venv\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
# 2) 把 transformers 钉在 4.57.x（qwen-tts 0.1.1 对 transformers 5.x 不兼容）
.venv\Scripts\pip install "transformers==4.57.*"
# 3) 其余依赖
.venv\Scripts\pip install qwen-tts fastapi uvicorn soundfile numpy pydantic modelscope
```

Vulkan / 纯 CPU 路线：不跑这个 venv，直接跳过，去配 MiniMax：
在 `data/minimax.local.json` 写

```json
{ "apiKey": "你的 MiniMax Key", "model": "speech-2.8-turbo", "voiceId": "你的音色ID", "baseUrl": "https://api.minimaxi.com/v1" }
```

（或者用环境变量 `MINIMAX_API_KEY` / `MINIMAX_VOICE_ID` / `MINIMAX_TTS_MODEL` / `MINIMAX_BASE_URL`。）

**模型下载**：服务首次收到 `/tts` 会用 ModelScope 自动把缺的模型拉到 `services/tts/models/`：
- `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`（内置音色，省显存）
- `Qwen/Qwen3-TTS-12Hz-1.7B-Base`（克隆音色用，只在 speaker 为克隆名时才加载）

想提前下好：

```powershell
.venv\Scripts\python -c "from modelscope import snapshot_download as d; d('Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', local_dir='models/Qwen3-TTS-12Hz-1.7B-CustomVoice'); d('Qwen/Qwen3-TTS-12Hz-1.7B-Base', local_dir='models/Qwen3-TTS-12Hz-1.7B-Base')"
```

**克隆音色**：准备一段 10~20 秒、干净无背景音的 wav，放到 `services/tts/ref/ref.wav`，把这段话说文字写进环境变量 `TTS_CLONE_REF_TEXT`。speaker 传 `TTS_CLONE_VOICE_ID`（默认 `linnea`）就会走 `generate_voice_clone`。

常用环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `TTS_MODEL_DIR` / `TTS_CUSTOM_MODEL_DIR` | `services/tts/models/...` | 模型目录 |
| `TTS_CLONE_REF` / `TTS_CLONE_REF_TEXT` | `services/tts/ref/ref.wav` / 空 | 克隆参考音频与文字（空则退化为 x_vector_only） |
| `TTS_DEVICE` / `TTS_DTYPE` | 自动 cuda:0 / bf16 | 显存不够可改 `float16` 或 `cpu` |
| `TTS_API_KEY` / `TTS_PORT` / `TTS_HOST` | `qwen-tts-2f9c7d1a` / 8790 / 127.0.0.1 | 与剧场里的 `TTS_KEY` 保持一致 |

启动并验证：

```powershell
.venv\Scripts\python server.py
curl.exe http://127.0.0.1:8790/health
curl.exe -X POST http://127.0.0.1:8790/tts -H "Content-Type: application/json" -H "X-TTS-Key: qwen-tts-2f9c7d1a" -d "{\"text\":\"你好呀\",\"speaker\":\"Vivian\",\"language\":\"Chinese\"}" -o test.wav
```

---

## 第 4 步：装 ASR（`services/asr`，端口 8791）

```powershell
cd services\asr
python -m venv .venv
.venv\Scripts\python -m pip install -U pip
.venv\Scripts\pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu124
.venv\Scripts\pip install funasr fastapi uvicorn python-multipart modelscope
.venv\Scripts\python server.py
```

- 模型懒加载：第一次 `/asr` 才会载入，首次自动从 ModelScope 拉 `iic/SenseVoiceSmall` 到 `services/asr/models/SenseVoiceSmall`。
- 返回 `{ ok, text, tone, emotion, events, raw, elapsed }`，`tone` 是情感/声学事件映射出的中文语气，会一起喂给导演 prompt。
- 环境变量：`ASR_DEVICE`（默认有 CUDA 用 `cuda:0`，否则 `cpu`）、`ASR_PORT`、`ASR_API_KEY`（默认 `sensevoice-local-2f9c7d1a`）、`ASR_EXTRA_SITES`（把别处的 site-packages 加进 sys.path）。

**Vulkan 路线（无 NVIDIA 的机器）**：不要装 PyTorch 版，改下 llama.cpp 的 FunASR runtime
`funasr-llamacpp-windows-x64-vulkan.zip`，用它自带的 `llama-funasr-sensevoice` 并加 `--backend vulkan` 起一个兼容 `/asr` 的 HTTP 包装（或者直接只给剧场传 `ASR_URL` 指向你的包装服务）。Vulkan 目标显存占用约 1 GB，速度和 CUDA 接近。

---

## 第 5 步：配置并启动剧场

把下面存成 `start-theater.ps1`（放仓库根目录）再运行：

```powershell
$env:PORT = "8780"
$env:PLAYER_NAME = "玩家"                 # 可改成你想要的称呼
$env:TTS_URL = "http://127.0.0.1:8790/tts"
$env:TTS_HEALTH = "http://127.0.0.1:8790/health"
$env:TTS_KEY = "qwen-tts-2f9c7d1a"
$env:ASR_URL = "http://127.0.0.1:8791/asr"
$env:ASR_HEALTH = "http://127.0.0.1:8791/health"
$env:ASR_KEY = "sensevoice-local-2f9c7d1a"
# 可选：云端 TTS 回退
# $env:MINIMAX_API_KEY = "..."
# 可选：和另一段豆包会话互通记忆（不填就只是不启用这个功能）
# $env:XIAODOU_CHAT_ID = "..."
node server/server.mjs
```

然后打开 `http://127.0.0.1:8780`，点右上角 / 设置里看状态：
- `GET http://127.0.0.1:8780/api/health` 会同时返回 TTS、ASR 是否在线。
- 语音服务连不上时，界面会给出提示，只是禁用语音输入/合成，不影响文字游玩。

**开机自启**（Windows 计划任务）：

```powershell
$act = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -File C:\path\to\start-theater.ps1"
Register-ScheduledTask -TaskName "MoeSekaiTheater" -Action $act -Trigger (New-ScheduledTaskTrigger -AtLogOn) -RunLevel Highest -Force
```

TTS / ASR 同理各建一个启动脚本 + 计划任务（或在 `start-theater.ps1` 里用 `Start-Process` 一起拉起，注意等 `/health` 通了再开剧场）。

---

## 第 6 步：验收清单

1. `curl http://127.0.0.1:8790/health` → `loaded` 最终为 true，`last_error` 为 null。
2. `curl http://127.0.0.1:8791/health` → `ok: true`。
3. `curl http://127.0.0.1:8780/api/health` → 三个服务都 ok。
4. 浏览器开剧场 → 选一个预设开演 → 莉奈娅说话并播放语音 → 麦克风按钮可用。

---

## 排错速查

| 现象 | 原因与处理 |
|---|---|
| `/tts` 返回 503「模型目录不存在」 | 模型没下完或网络不通。手动执行上面 ModelScope 下载，或设 `HF_ENDPOINT=https://hf-mirror.com` |
| TTS 报 `transformers` 相关 ImportError / 参数错误 | 把 transformers 钉回 `4.57.*`（qwen-tts 0.1.1 的问题） |
| CUDA out of memory | 8G 卡别同时常驻两套；TTS 用 `TTS_DTYPE=float16`；先停掉别的占显存程序（ComfyUI 等） |
| 语音合成很慢（>10s/句） | 确认 `torch.cuda.is_available()` 为 True；`TTS_DEVICE` 没落到 cpu；CPU 路线请改云端回退 |
| 语音输入一直转圈 | 看 8791 `/health` 的 `loaded` 和 `last_error`；首次推理要加载模型，多等几秒 |
| 剧场提示连不上豆包 CLI | 见 `skills/doubao-cli-chat-service/SKILL.md` 的排错节：多半是 run.cjs 路径或未登录 |
| 页面能开但没立绘/没背景音乐 | 背景、BGM、Live2D 资源来自社区资源站（`storage.exmeaning.com`），检查网络或代理 |
| `npm run build` 报 Node 版本错误 | 升级到 Node 20+（Vite 8 要求） |