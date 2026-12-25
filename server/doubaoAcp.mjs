import { spawn } from "node:child_process";
import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKDIR = path.join(__dirname, "..", "data", "acp-workspace");

// 豆包 CLI 的路径解析：优先用环境变量，其次从 `npm root -g` 推断，最后回落到 PATH 里的 doubao 命令。
import { execFileSync } from "node:child_process";

function resolveDoubaoPaths() {
  const npmRoots = [];
  try {
    const r = execFileSync("npm", ["root", "-g"], { encoding: "utf8", windowsHide: true, timeout: 8000 }).trim();
    if (r) npmRoots.push(r);
  } catch {}
  if (process.env.APPDATA) npmRoots.push(path.join(process.env.APPDATA, "npm", "node_modules"));
  if (process.env.npm_config_prefix) npmRoots.push(path.join(process.env.npm_config_prefix, "node_modules"));
  const runCandidates = [process.env.DOUBAO_RUN_CJS, ...npmRoots.map(r => path.join(r, "@bytedance", "doubao-cli", "scripts", "run.cjs"))].filter(Boolean);
  const cmdCandidates = [process.env.DOUBAO_CMD, ...npmRoots.map(r => path.join(path.dirname(r), "doubao.cmd")), "doubao"].filter(Boolean);
  const pick = (arr, checkExists) => arr.find(p => !checkExists || fs.existsSync(p)) || arr[arr.length - 1];
  const runCjs = pick(runCandidates, true);
  const doubaoCmd = pick(cmdCandidates, true);
  const systemNode = process.env.DOUBAO_NODE || ["C:\\Program Files\\nodejs\\node.exe", "/usr/local/bin/node", "/usr/bin/node"].find(p => fs.existsSync(p)) || process.execPath;
  return { runCjs: runCjs && fs.existsSync(runCjs) ? runCjs : "", doubaoCmd, systemNode };
}
export const { runCjs: RESOLVED_RUN_CJS, doubaoCmd: RESOLVED_DOUBAO_CMD, systemNode: RESOLVED_SYSTEM_NODE } = resolveDoubaoPaths();
const RUN_CJS = RESOLVED_RUN_CJS;
const SYSTEM_NODE = RESOLVED_SYSTEM_NODE;
const DOUBAO_CMD = RESOLVED_DOUBAO_CMD;

export class AcpWorker {
  constructor({ model = "seed-lite-7b", effort = "low" } = {}) {
    this.model = model;
    this.effort = effort;
    this.workDir = process.env.ACP_WORKDIR || DEFAULT_WORKDIR;
    fs.mkdirSync(this.workDir, { recursive: true });
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionHandlers = new Map();
    this.queues = new Map();
    this.startPromise = null;
    this.stderrTail = [];
    this.capabilities = null;
  }

  _spawn() {
    const argsCommon = ["acp", "serve", "--model", this.model, "--effort", this.effort, "-C", this.workDir, "--permission-mode", "auto"];
    let cmd, args, opts = { stdio: ["pipe", "pipe", "pipe"], cwd: this.workDir, env: { ...process.env, NO_COLOR: "1" } };
    if (fs.existsSync(RUN_CJS)) {
      const nodeExe = process.env.DOUBAO_NODE || (fs.existsSync(SYSTEM_NODE) ? SYSTEM_NODE : process.execPath);
      cmd = nodeExe;
      args = [RUN_CJS, ...argsCommon];
    } else {
      cmd = DOUBAO_CMD;
      args = argsCommon;
      opts.shell = true;
    }
    const child = spawn(cmd, args, opts);
    this.proc = child;
    child.stderr.on("data", (d) => {
      const s = d.toString("utf8").trim();
      if (!s) return;
      this.stderrTail.push(s.slice(0, 300));
      if (this.stderrTail.length > 20) this.stderrTail.shift();
    });
    child.on("exit", (code) => {
      if (this.proc !== child) return;
      this.proc = null;
      const err = new Error(`豆包 ACP 进程退出 (code=${code}): ${this.stderrTail.slice(-3).join(" | ")}`);
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.startPromise = null;
    });
    child.on("error", (err) => {
      this.proc = null;
      this.startPromise = null;
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
      this.pending.clear();
    });

    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl.on("line", (line) => this._onLine(line));
  }

  _send(obj) {
    if (!this.proc || !this.proc.stdin.writable) throw new Error("豆包 ACP 进程未在运行");
    this.proc.stdin.write(JSON.stringify(obj) + "\n", "utf8");
  }

  _onLine(line) {
    const s = line.trim();
    if (!s || s[0] !== "{") return;
    let msg;
    try { msg = JSON.parse(s); } catch { return; }
    if (msg.id !== undefined && ("result" in msg || "error" in msg)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          p.reject(new Error(`ACP ${p.method} 错误: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          p.resolve(msg.result);
        }
      }
      return;
    }
    if (msg.method === "session/update") {
      const sid = msg.params?.sessionId;
      const h = sid && this.sessionHandlers.get(sid);
      if (h) {
        try { h(msg.params.update); } catch {}
      }
      return;
    }
    if (msg.method && msg.id !== undefined) {
      // 服务端反向请求（权限确认等）：一律取消，保证 AI 只输出剧本台词、不执行工具
      try {
        this._send({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } });
      } catch {}
    }
  }

  _request(method, params, timeoutMs = 90000) {
    if (!this.proc) this._spawn();
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`ACP ${method} 超时 (${timeoutMs}ms)`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this._send({ jsonrpc: "2.0", id, method, params }); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  async ensureStarted() {
    if (this.startPromise && this.proc) return this.startPromise;
    this._spawn();
    this.startPromise = this._request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "moesekai-ai-galgame", version: "0.1.0" },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    }).then((res) => { this.capabilities = res?.agentCapabilities || null; return res; }).catch((e) => {
      this.startPromise = null;
      throw e;
    });
    await this.startPromise;
  }

  async createSession() {
    await this.ensureStarted();
    const res = await this._request("session/new", { cwd: this.workDir, mcpServers: [] }, 45000);
    return res.sessionId;
  }

  async loadSession(sessionId) {
    await this.ensureStarted();
    const res = await this._request("session/load", { sessionId, cwd: this.workDir, mcpServers: [] }, 60000);
    return res?.sessionId || sessionId;
  }

  cancelSession(sessionId) {
    try { this._send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }); } catch {}
    // 立即释放本地 session/prompt 队列，避免下一句被卡住
    for (const [id, p] of [...this.pending.entries()]) {
      if (p.method === "session/prompt") {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error("SESSION_CANCELLED"));
      }
    }
    return true;
  }

  prompt(sessionId, text, onDelta, timeoutMs = 180000) {
    const prev = this.queues.get(sessionId) || Promise.resolve();
    const run = prev.then(() => this._doPrompt(sessionId, text, onDelta, timeoutMs));
    this.queues.set(sessionId, run.catch(() => {}));
    return run;
  }

  async _doPrompt(sessionId, text, onDelta, timeoutMs) {
    if (!this.proc) {
      // 进程掉线后自动重启并新建会话（由外层 catch 决定是否重放历史）
      await this.ensureStarted();
      throw Object.assign(new Error("ACP_SESSION_RESTARTED"), { code: "ACP_SESSION_RESTARTED" });
    }
    let acc = "";
    this.sessionHandlers.set(sessionId, (update) => {
      if (update?.sessionUpdate === "agent_message_chunk") {
        const t = update.content?.text;
        if (typeof t === "string" && t) {
          acc += t;
          try { onDelta(t); } catch {}
        }
      }
    });
    try {
      const result = await this._request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }, timeoutMs);
      return { text: acc, stopReason: result?.stopReason };
    } finally {
      this.sessionHandlers.delete(sessionId);
    }
  }

  dispose() {
    try { if (this.rl) this.rl.close(); } catch {}
    try {
      if (this.proc) {
        const pid = this.proc.pid;
        this.proc.kill();
        // 确保子进程彻底回收
        if (pid) {
          import("node:child_process").then(({ exec }) => {
            exec(`taskkill /PID ${pid} /T /F`, () => {});
          });
        }
      }
    } catch {}
    this.proc = null;
    this.startPromise = null;
  }
}

/** 增量提取完整 JSON 对象：兼容 JSONL、多行格式化 JSON、markdown 代码围栏或 JSON 数组 */
export class JsonObjectStreamExtractor {
  constructor() { this.buf = ""; }
  push(text) {
    this.buf += text;
    const out = [];
    let depth = 0, inStr = false, esc = false, start = -1;
    for (let i = 0; i < this.buf.length; i++) {
      const ch = this.buf[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === "{") {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === "}") {
        if (depth > 0) {
          depth--;
          if (depth === 0 && start >= 0) {
            const slice = this.buf.slice(start, i + 1);
            try {
              const obj = JSON.parse(slice);
              if (obj && typeof obj === "object") out.push(obj);
            } catch {}
            this.buf = this.buf.slice(i + 1);
            // 已消费前面的内容，重置索引从头继续扫剩余部分
            return out.concat(this.push(""));
          }
        }
      }
    }
    // 清掉第一个 { 之前的废话，防止缓冲区无限增长
    const firstBrace = this.buf.indexOf("{");
    if (firstBrace > 200) this.buf = this.buf.slice(firstBrace);
    return out;
  }
  flush() {
    // 流结束时处理残留（一般不完整则丢弃）
    const rest = this.buf; this.buf = "";
    return [];
  }
}
