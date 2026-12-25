---
name: doubao-cli-chat-service
description: 把豆包 CLI（@bytedance/doubao-cli）当成一个常驻的 AI 对话服务接入自己的应用。当用户说「豆包 CLI 能不能接入」「怎么用 ACP 协议驱动豆包」「让剧场和豆包共用同一个对话」「流式拿模型输出」时使用。覆盖：安装登录 → ACP 协议握手与调用 → 增量流解析 → 同一会话续聊 → 环境变量/排错 → 与另一段豆包会话互通记忆（可选）。
---

# 豆包 CLI 对话服务（ACP 模式）

MoeSekai AI 剧场没有直接调任何大模型 HTTP API，而是把一个**常驻的豆包 CLI 子进程**当作 LLM 后端。
模型每次输出的不是普通聊天文本，而是「一行一个 JSON 对象」的舞台指令（`stage` / `line` / `choices`），
前端拿到一个就演一个，所以看起来像角色真的在即兴演出。

对应代码：`server/doubaoAcp.mjs`（协议封装 + 流式 JSON 提取）、`server/server.mjs`（会话编排、prompt 拼装、SSE 下发）。

---

## 1. 安装与登录

```powershell
npm install -g @bytedance/doubao-cli

# 验证可执行 & 登录（按 CLI 提示完成一次即可）
doubao --help
# 也可以直接用 Node 调它自带的入口脚本
node "$(npm root -g)\@bytedance\doubao-cli\scripts\run.cjs" --help
```

> 不用记你的全局 npm 路径：`server/doubaoAcp.mjs` 启动时会执行 `npm root -g` 自动探测 `scripts/run.cjs`，
> 也可用 `DOUBAO_RUN_CJS` / `DOUBAO_NODE` / `DOUBAO_CMD` 三个环境变量强制指定。

---

## 2. 它怎么工作：ACP（Agent Client Protocol）

剧场用一个持久子进程：`doubao acp serve --model <model> --effort <effort> -C <workDir> --permission-mode auto`。
父子进程之间走 **换行分隔的 JSON-RPC 2.0**（stdin/stdout，一行一条）。

典型时序：

```
→ {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientInfo":{"name":"...","version":"..."},"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false}}}}
← {"jsonrpc":"2.0","id":1,"result":{"agentCapabilities":{...}}}

→ {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"<workDir>","mcpServers":[]}}
← {"jsonrpc":"2.0","id":2,"result":{"sessionId":"acp-xxxx"}}

→ {"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"acp-xxxx","prompt":[{"type":"text","text":"<整个 prompt>"}]}}
← {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"acp-xxxx","update":{"sessionUpdate":"agent_message_chunk","content":{"text":"{\"t\":\"stage\","}}}}
← {"jsonrpc":"2.0","method":"session/update", ... 更多增量 ...}
← {"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}

# 断线重启后想接回同一个会话：
→ {"jsonrpc":"2.0","id":4,"method":"session/load","params":{"sessionId":"acp-xxxx","cwd":"<workDir>","mcpServers":[]}}
# 玩家点「打断」：
→ {"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"acp-xxxx"}}
```

要点：
- **流式**：`session/update` 里的 `agent_message_chunk.content.text` 是增量文本，拼起来才是完整输出。
- **不要工具调用**：`--permission-mode auto` 下如果模型试图执行工具，服务端反向发来的权限请求一律回复 `{"outcome":{"outcome":"cancelled"}}`；prompt 里也明确禁止它调工具。
- **常驻 + 排队**：一个 `AcpWorker` 管一个子进程；同一 `sessionId` 的 prompt 串行执行，避免并发把剧情打乱。

---

## 3. 增量 JSON 提取（`JsonObjectStreamExtractor`）

模型是逐字流出来的，而剧场要的是一条条完整对象。`doubaoAcp.mjs` 里有一个括号配平扫描器：
- 维护字符串/转义状态，只在 `depth 0→1` 记起点、`1→0` 截出完整 `{...}` 尝试 `JSON.parse`；
- 兼容 JSONL、多行格式化、```json 代码围栏、JSON 数组；
- 解析成功的对象立刻回调给上层 `sanitizeBeat()` 校验（who、bg id、bgm id、se 路径是否在白名单里），再通过 SSE 推给浏览器。

你自己接入时可以直接复用这个类，或照它的思路写一个。

---

## 4. 接进自己的 Node 项目（最小示例）

```js
import { AcpWorker } from "./server/doubaoAcp.mjs";

const w = new AcpWorker({ model: "seed-lite-7b", effort: "low" });
const sid = await w.createSession();
await w.prompt(sid, "用一行 JSON 打个招呼：{\"t\":\"line\",\"who\":\"linnea\",\"text\":\"...\"}", (delta) => process.stdout.write(delta));
w.dispose();
```

环境变量：

| 变量 | 作用 |
|---|---|
| `DOUBAO_RUN_CJS` | `.../@bytedance/doubao-cli/scripts/run.cjs` 的绝对路径 |
| `DOUBAO_NODE` | 跑 run.cjs 的 node 可执行文件（默认系统 node） |
| `DOUBAO_CMD` | 找不到 run.cjs 时退而使用的 `doubao.cmd` |
| `ACP_WORKDIR` | CLI 的工作目录（默认 `data/acp-workspace`） |

在剧场本体里，模型/effort 不是写死的：`POST /api/turn` 的请求体里可以带 `model`、`effort`（默认 `seed-lite-7b` / `low`，`effort` 越高越慢越贵）；会话中途修改会重建 worker，但 `session/load` 保留同一段记忆。

---

## 5. 「每次开演都在同一个对话里」

很多 AI Galgame 每次刷新都从零开始，角色会失忆。这里的做法：
1. `session/new` 拿到 `sessionId` 后立刻写进 `data/continuous_sessions.json`（落盘防重启丢失）。
2. 下次同一个 sid 启动时，先 `session/load` 接回原会话；失败才 `session/new` 兜底，并把 `uiLog` / `recordedBeats` 回放成剧情回顾。
3. 同一场里改变预设/角色时**不换会话**，只在 prompt 开头加一段「导演设定更新」——所以角色记得之前说过的话。
4. 网页端 `sid` 固定存在 localStorage，关掉浏览器再开还是同一段故事。

---

## 6. 可选：和另一段豆包会话互通记忆

`server/interop.mjs` 是可选模块（不配就静默跳过）：
- 设 `XIAODOU_CHAT_ID=<某段豆包会话的 id>`，后端会每隔 `intervalSec`（默认 180 秒）执行
  `node run.cjs --export <会话ID> -C <workDir>` 拿到那段对话的 `[{query,response}]`；
- 清洗后保存为 `data/interop/xiaodou_pairs.json`，并对最近/关键词相关的问答（bigram 重叠打分）注入到莉奈娅 prompt；
- 同时把剧场最近的对话写成 Markdown（`data/interop/莉奈娅剧场共享记忆.md`），并把 `data/interop/小豆给莉奈娅的留言.md` 的内容带给角色；
- 面板里的「直接发一条说明」会用 `run.cjs --resume <会话ID> -p -` 往那段会话发一条说明文字。

这块完全依赖你自己的豆包 CLI 登录态和会话，公开仓库里不带任何人的真实聊天记录。

---

## 7. 排错速查

| 现象 | 处理 |
|---|---|
| `豆包 ACP 进程退出 (code=1)` | 先手动跑 `doubao --help` 看是否未登录 / 路径不对；看 `/api/session` 返回里的 stderr 尾巴 |
| `未找到 doubao-cli 的 run.cjs` | 执行 `npm root -g` 看 `@bytedance/doubao-cli` 是否真的全局装了；或设 `DOUBAO_RUN_CJS` |
| `ACP initialize 超时` | 首次启动或网络慢，重试即可；确保没有另一个进程占着同一账号的登录态 |
| 模型回了一堆解释文字而不是 JSON | 该模型/effort 不听话：提高 prompt 里的格式约束、换 `model`，或降/升 `effort` 试；前端 `JsonObjectStreamExtractor` 会自动跳过非 JSON 段落 |
| 输出到一半停住 | `session/prompt` 有 180s 超时；`/api/stop` 会发 `session/cancel` 立即释放队列 |
| 重启后角色失忆 | 检查 `data/continuous_sessions.json` 是否存在可写；日志里应有 `已通过 session/load 接回原豆包会话` |
| `--export` 输出解析失败 | 手动执行一次 `node run.cjs --export <会话ID>` 看原始输出；会话 ID 错了或该会话已删除 |