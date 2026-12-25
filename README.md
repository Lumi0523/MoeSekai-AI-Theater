# MoeSekai AI 剧场

一个跑在自己电脑上的 **AI 驱动 Galgame 舞台**：没有预设剧本，你打一句话（或者对着麦克风说），
莉奈娅和同场的角色就现场演一段——换背景、切 BGM、播音效、做动作表情、说出来（TTS），还会给你 2~4 个回应选项。
舞台渲染沿用 [MoeSekai（pjsk.moe）](https://pjsk.moe/) 的 Project SEKAI Live2D 资产体系，并额外叠加了一层自己做的莉奈娅 Live2D 立绘。

- 演示音频：[`examples/linnea_sample.wav`](examples/linnea_sample.wav)（「你好呀，我是莉奈娅。欢迎来到剧场，今天的故事，想从哪里开始呢？」）
- 配套给豆包读的技能：`skills/moesekai-desktop-deploy/SKILL.md`（装到桌面）、`skills/doubao-cli-chat-service/SKILL.md`（豆包 CLI 对话服务）

> **二创声明（先写在前面）**
> 莉奈娅（Linnea）版权归 © miHoYo 所有；Project SEKAI / 初音未来等相关名称与角色归 © SEGA / Colorful Palette / Crypton Future Media 等原权利方所有。
> 本项目是非商业的同人二创 / 技术演示，与上述公司没有任何关联；仓库里不包含任何官方游戏资源文件（背景、BGM、Live2D 模型从社区公共资源站按需加载）。
> 如果权利方有异议，请联系删除。

---

## 一、先把它跑起来（桌面部署）

完整版（含显存分档、CUDA / Vulkan 选择、开机自启、排错表）见 **`skills/moesekai-desktop-deploy/SKILL.md`**，这里是最短路径。

### 0. 你需要

| 软件 | 说明 |
|---|---|
| Node.js ≥ 20 | 跑剧场后端和 Vite 构建 |
| Python 3.11 | 跑可选的本地 TTS / ASR 服务 |
| 豆包 CLI | `npm install -g @bytedance/doubao-cli`，登录一次。剧场的「大脑」就是它，走 ACP 协议常驻调用 |

### 1. 安装依赖并构建前端

```powershell
npm install
npm run build
```

### 2. 启动语音服务（可选，但推荐）

```powershell
# TTS：Qwen3-TTS-12Hz-1.7B（8790）——有 N 卡且显存 ≥ 8G 建议开；没条件就跳过，配 MINIMAX_API_KEY 走云端回退
cd services\tts
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python server.py

# ASR：SenseVoiceSmall（8791）——想用麦克风语音输入就需要
cd services\asr
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python server.py
```

两个服务第一次处理请求时都会自动从 ModelScope 拉模型；国内网络无需额外配置。

### 3. 启动剧场

```powershell
node server/server.mjs
# 打开 http://127.0.0.1:8780
```

环境变量（全部可选，带默认值）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8780` / `0.0.0.0` | 剧场监听 |
| `PLAYER_NAME` | `玩家` | 角色的称呼 |
| `TTS_URL` / `TTS_HEALTH` / `TTS_KEY` | `http://127.0.0.1:8790/tts`、`.../health`、`qwen-tts-2f9c7d1a` | 本地 Qwen3-TTS |
| `ASR_URL` / `ASR_HEALTH` / `ASR_KEY` | `http://127.0.0.1:8791/asr`、`.../health`、`sensevoice-local-2f9c7d1a` | 本地 SenseVoiceSmall |
| `MINIMAX_API_KEY` / `MINIMAX_VOICE_ID` / `MINIMAX_TTS_MODEL` | 空 / 空 / `speech-2.8-turbo` | 云端 TTS 回退（也可以写在 `data/minimax.local.json`） |
| `DOUBAO_RUN_CJS` / `DOUBAO_NODE` / `DOUBAO_CMD` | 自动探测 | 豆包 CLI 入口 |
| `XIAODOU_CHAT_ID` | 空 | 可选：与另一段豆包会话互通记忆（空 = 不启用） |

验收：`curl http://127.0.0.1:8780/api/health`，TTS/ASR 都显示 ok 后打开网页，选一个预设开演即可。

---

## 二、它是怎么实现的

### 总览

```
┌──────────────────────── 浏览器（React + Vite，src/）────────────────────────┐
│  App.tsx         舞台：背景 / BGM / 立绘 / 对话流 / 选项 / 设置面板           │
│  LinneaRigLayer  莉奈娅分层立绘（public/linnea-rig：底图 + 左右手臂 + 4 表情）│
│  sekaiPresets.ts 世界计划模式的剧本 & 动作表情                                │
└───────────────▲───────────────────────────────────────────┬────────────────┘
                │ SSE: meta / beat / done                   │ POST /api/turn、/api/asr
┌───────────────┴────────────── server/server.mjs ───────────▼────────────────┐
│ 1. 拼 prompt：buildSystemPrompt（导演规则+格式契约+可用背景/BGM/音效白名单）  │
│               buildUserTurnPrompt（玩家输入+舞台状态+近几轮记忆+互通上下文）   │
│ 2. 调模型：AcpWorker → 常驻子进程 `doubao acp serve`（JSON-RPC over stdio）   │
│ 3. 流式解析：JsonObjectStreamExtractor 从增量文本里抠出一个个完整 JSON 对象   │
│ 4. 校验：sanitizeBeat 过滤非法 who / bg / bgm / se，只放行白名单里的值        │
│ 5. 下发：每个 beat 立刻 SSE 推给前端 → 换景、出声、打字机、选项              │
│ 6. 语音：getTtsJob 后台预合成并缓存（Qwen 不可用且是莉奈娅 → MiniMax 回退）    │
│ 7. 落盘：data/continuous_sessions.json 保存 acpSessionId & uiLog             │
└──────┬───────────────────────┬──────────────────────┬───────────────────────┘
       │ HTTP                  │ HTTP                 │ 可选
  services/tts (Qwen3-TTS) services/asr (SenseVoice)  server/interop.mjs
  CustomVoice / 克隆音色     文字 + 情感 + 声学事件     豆包 CLI `--export` 拉聊天记录
```

### 1）模型输出的是「舞台指令」，不是聊天

`server/prompt.mjs` 里把输出格式写死成 JSON Lines，每行四种对象之一：

```json
{"t":"stage","bg":"bg_e000101","bgm":"bgm00169","place":"天台","se":"se_xxx"}
{"t":"line","who":"linnea","text":"……","motion":"w-normal15-nod","facial":"face_smile_01","tone":"温柔轻声","se":"..."}
{"t":"line","who":"narration","text":"（傍晚的风把窗帘吹起来一角）"}
{"t":"choices","items":["接过水杯","问她今天怎么了","先不说话"]}
```

- 可用背景 `CURATED_BACKGROUNDS`、BGM `CURATED_BGMS`、音效 `VERIFIED_SE`、动作/表情实测表都在 `server/presets.mjs` + `data/*.json` 里，prompt 会把白名单直接贴给模型，`sanitizeBeat` 再兜底校验一次，所以模型「编」不出不存在的资源 ID。
- 前端 `src/audioUtils.ts` 做 BGM 的淡入淡出和交叉切换，`LinneaRigLayer.tsx` 用 CSS/Canvas 把手臂、眼睛表情分层动起来。

### 2）常驻豆包 CLI 子进程（ACP）

`server/doubaoAcp.mjs` 把 `@bytedance/doubao-cli` 的 `acp serve` 当成本地 LLM 服务：
`initialize` → `session/new`（或 `session/load` 续接） → `session/prompt` 流式 `session/update`。
好处是不用自己管 API Key 和计费（直接复用 CLI 登录态），而且天然有会话上下文。
细节和协议样例都写在 `skills/doubao-cli-chat-service/SKILL.md`。

**永远在同一条对话里**：`sessionId` 一建出来就写进 `data/continuous_sessions.json`；下次先 `session/load` 接回，失败才新建并回放 `uiLog`。同一场里切换预设也不换会话，只在 prompt 开头加一句「导演设定更新」。

### 3）语音：边演边合成

- `getTtsJob(text, instruct, allowMinimaxFallback)` 按文本 + 语气 + 音色做 SHA 哈希缓存（`data/tts-cache/`），同一句话不重复合成。
- 收到 `line` 的同一瞬间就发起合成，前端拿到 `ttsId` 后请求 `/api/tts/<hash>.wav`。
- `/health` 探活失败时：其他角色直接用默认音色；**莉奈娅**如果配了 MiniMax（`MINIMAX_API_KEY`，音色用 `MINIMAX_VOICE_ID` 克隆音色），自动切云端 `speech-2.8-turbo` 合成，声音不断档。
- 麦克风输入走浏览器录音 → `POST /api/asr` → SenseVoiceSmall 返回 `{text, tone, emotion, events}`，语气标签一起塞进 prompt，让角色「听得出情绪」。

### 4）双向记忆互通（可选）

`server/interop.mjs` 用豆包 CLI 的 `--export <会话ID>` 定时拉取你另一段长期会话的问答对，做 bigram 相似度检索，把最相关的 4 条历史 + 最近 4 条近况注入莉奈娅的 prompt；反过来把剧场最近的 70 条对话写成 Markdown 共享记忆文件，并支持一个「留言板」文件让你从那边给剧场的角色捎话。不配 `XIAODOU_CHAT_ID` 时整个模块静默跳过。

### 5）其他能力

- **世界计划模式**：`src/sekaiPresets.ts` 里用一套简单的脚本语法（`talk miku "..." motion=... facial=...`）写好的剧本，可在界面里一键从 AI 剧场切过去；模型换成舞台 Live2D 角色。
- **导出 MoeSekai 剧本**：`server/mskExport.mjs` 把当前一场的 `recordedBeats` 反向写成 `.msk` 剧本（`GET /api/export-msk?sid=...`）。
- **莉奈娅立绘**：`public/linnea-rig/` 是拆好层的图（`armlessBase.webp` + `armL_layer.webp` + `armR_layer.webp` + `closed/happy/surprise/trouble.webp`）配 `linnea-rig.js`，靠 `LinneaRigLayer.tsx` 做呼吸、点头、说话时抬手臂、眨眼换表情。

---

## 三、目录结构

```
server/            后端：server.mjs（HTTP/SSE 主入口）、doubaoAcp.mjs（ACP 封装）、prompt.mjs、presets.mjs、interop.mjs、mskExport.mjs
src/               前端：App.tsx、LinneaRigLayer.tsx、sekaiPresets.ts、audioUtils.ts、styles.css
public/            静态资源：fonts/（标题字体）、linnea-rig/（莉奈娅分层立绘）、live2d-viewer/（MoeSekai 舞台渲染器）
data/              元数据：backgrounds.json、bgms.json、common_clips.json、models.json、wanted_models.json（运行时生成：数据/缓存）
services/tts/      Qwen3-TTS 本地语音合成服务（FastAPI）
services/asr/      SenseVoiceSmall 本地语音识别服务（FastAPI）
skills/            给豆包读的两份技能：moesekai-desktop-deploy、doubao-cli-chat-service
examples/          示例音频
```

## 四、主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/turn` | 推进一轮（SSE 流：`meta` / `beat` / `done` / `error`）；body：`sid`、`presetId`、`input`、`inputType`、`voice`、`model`、`effort`… |
| POST | `/api/stop` | 打断当前轮（`session/cancel`） |
| POST | `/api/asr` | 语音转文字（转发到 ASR 服务） |
| POST | `/api/tts-preview` | 试听一句台词语音 |
| GET | `/api/health` | 剧场 + TTS + ASR 状态 |
| GET | `/api/models`、`/api/catalog` | 可用模型与资源目录 |
| GET | `/api/session-state?sid=` | 恢复某场会话的舞台与对话记录 |
| POST | `/api/hard-reset` | 清空某场会话 |
| GET | `/api/export-msk?sid=` | 导出 `.msk` 剧本 |
| GET/POST | `/api/interop/*` | 共享记忆状态 / 同步 / 设置 / 留言（可选） |

## 五、版权与致谢

- **莉奈娅（Linnea）**：角色版权 © miHoYo，本项目的立绘与台词是玩家自制同人内容，**非官方、非商业**。
- **Project SEKAI / 初音未来 / 宵崎奏 / 其他 SEKAI 角色**：© SEGA、Colorful Palette、Crypton Future Media 及其各自权利方；`public/live2d-viewer/` 与舞台资源来自 [MoeSekai](https://pjsk.moe/) 开源生态，请遵守其附带 LICENSE。
- **背景 / BGM / 音效**：仅在 `data/*.json` 中保存资源编号与元数据，实际文件由社区公共资源站（`storage.exmeaning.com`）提供，仓库不转存。
- **字体**：`public/fonts/youSheTitleHei.ttf`（优设标题黑）版权归优设网所有，按其免费商用授权使用。
- **Live2D Cubism Core**：`public/live2d-viewer/live2dcubismcore.min.js` 版权归 Live2D Inc.，使用需遵守 Live2D 的授权条款。
- **语音**：`services/tts` 使用 `qwen-tts`（Qwen3-TTS，通义千问团队）；`services/asr` 使用 FunASR 的 SenseVoiceSmall（阿里达摩院）；`examples/linnea_sample.wav` 为 MiniMax 克隆音色合成的示例，仅供试听。
- **推理**：对话由本机安装的豆包 CLI 提供；本项目与字节跳动无隶属关系。

## License

代码部分以 MIT 许可发布（见 `LICENSE`）；上述第三方角色、字体、库、模型仍适用其原始许可。