// 双向记忆互通（剧场里的莉奈娅 ⇄ 豆包 CLI 的另一段长期会话）
// 这个模块在公开版里是可选的：
//   - 不配置 XIAODOU_CHAT_ID 时，同步功能静默跳过，不影响剧场本身；
//   - 配置 XIAODOU_CHAT_ID 后，会定时用 `doubao-cli --export <会话ID>` 拉取那段对话的问答对，
//     生成「共享记忆桥」Markdown，并在莉奈娅每一轮 prompt 里按关键词检索相关片段注入。
import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";

const XIAODOU_CHAT_ID = process.env.XIAODOU_CHAT_ID || "";
const PLAYER_NAME = process.env.PLAYER_NAME || "玩家";
const DOUBAO_RUN_CJS = resolveRunCjs();
const NODE_EXE = process.env.DOUBAO_NODE || process.execPath;

function resolveRunCjs() {
  if (process.env.DOUBAO_RUN_CJS && fs.existsSync(process.env.DOUBAO_RUN_CJS)) return process.env.DOUBAO_RUN_CJS;
  const candidates = [];
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8", windowsHide: true, timeout: 8000 }).trim();
    if (root) candidates.push(path.join(root, "@bytedance", "doubao-cli", "scripts", "run.cjs"));
  } catch {}
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, "npm", "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"));
  if (process.env.npm_config_prefix) candidates.push(path.join(process.env.npm_config_prefix, "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"));
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch {} }
  return candidates[0] || "";
}

// 过滤极端危机细节，避免剧场舞台把现实里的敏感片段改编进台词
const CRISIS_RE = /(自杀|自残|轻生|跳楼|割腕|过量服药|吞药|遗书写|结束生命|刀扎|割伤|伤害自己)/;

const STATUS_LINE_RE = /^(已发送消息|工具执行完成|搜索工具信息|已获取精确时间|已使用相关工具|搜索\s*\d+\s*个关键词.*|已读取\s*.+|已上传.*|已生成图片.*|正在生成.*)$/;

export function cleanResponseText(raw) {
  if (!raw) return "";
  let s = String(raw);
  s = s.replace(/<seed:tool_call[\s\S]*?<\/seed:tool_call>/g, " ");
  s = s.replace(/<\/?seed:tool_call[^>]*>/g, " ");
  s = s.replace(/\[([^\]]*)\]\(https?:\/\/[^)]+\)/g, "$1");
  s = s.replace(/https?:\/\/[^\s)]+/g, "").replace(/\*\*/g, "").replace(/[ \t]{2,}/g, " ");
  const lines = s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const kept = [];
  for (const l of lines) {
    if (STATUS_LINE_RE.test(l)) continue;
    if (/^https?:\/\/\S+$/.test(l)) continue;
    kept.push(l);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function bigrams(str) {
  const s = String(str || "").replace(/[^一-龥a-zA-Z0-9]/g, "");
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  if (s.length === 1) set.add(s);
  return set;
}

export class InteropBridge {
  constructor({ dataDir, acpWorkDir, mainSid = "moesekai_main_dialog" }) {
    this.dir = path.join(dataDir, "interop");
    this.dataDir = dataDir;
    this.acpWorkDir = acpWorkDir;
    this.mainSid = mainSid;
    fs.mkdirSync(this.dir, { recursive: true });
    this.pairsFile = path.join(this.dir, "xiaodou_pairs.json");
    this.recentMdFile = path.join(this.dir, "xiaodou_recent.md");
    this.notesMdFile = path.join(this.dir, "xiaodou_archive_notes.md");
    this.theaterLogFile = path.join(this.dir, "linnea_theater_log.jsonl");
    this.bridgeMdFile = path.join(this.dir, "莉奈娅剧场共享记忆.md");
    this.inboxMdFile = path.join(this.dir, "小豆给莉奈娅的留言.md");
    if (!fs.existsSync(this.inboxMdFile)) {
      fs.writeFileSync(this.inboxMdFile, "# 来自另一段会话、给剧场里的莉奈娅的留言\n\n把想带给剧场里莉奈娅的话写在这里，她下一轮就能看到。\n", "utf8");
    }
    this.settingsFile = path.join(this.dir, "settings.json");
    this.metaFile = path.join(this.dir, "meta.json");

    this.settings = { enabledForLinnea: true, autoSync: Boolean(XIAODOU_CHAT_ID), intervalSec: 180 };
    try { Object.assign(this.settings, JSON.parse(fs.readFileSync(this.settingsFile, "utf8"))); } catch {}
    this.meta = { lastSyncAt: null, pairCount: 0, latestQuery: "", lastError: null, syncing: false };
    try {
      const m = JSON.parse(fs.readFileSync(this.metaFile, "utf8"));
      this.meta = { ...this.meta, ...m, syncing: false };
    } catch {}

    this.pairs = [];
    try { this.pairs = JSON.parse(fs.readFileSync(this.pairsFile, "utf8")); } catch {}
    this.theaterLog = [];
    try {
      if (fs.existsSync(this.theaterLogFile)) {
        this.theaterLog = fs.readFileSync(this.theaterLogFile, "utf8")
          .split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      }
    } catch {}
    this.syncing = false;
    this.lastManualSyncAt = 0;
    this.bridgeWriteTimer = null;
    this._saveSettings();
    this._saveMeta();
  }

  _saveSettings() {
    try { fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2), "utf8"); } catch {}
  }
  _saveMeta() {
    try { fs.writeFileSync(this.metaFile, JSON.stringify(this.meta, null, 2), "utf8"); } catch {}
  }

  updateSettings(patch) {
    if (typeof patch.enabledForLinnea === "boolean") this.settings.enabledForLinnea = patch.enabledForLinnea;
    if (typeof patch.autoSync === "boolean") this.settings.autoSync = patch.autoSync;
    if (typeof patch.intervalSec === "number" && patch.intervalSec >= 60) this.settings.intervalSec = Math.min(3600, Math.round(patch.intervalSec));
    this._saveSettings();
    return this.settings;
  }

  backfillTheaterFromSession(storeFile) {
    try {
      if (this.theaterLog.length > 0) return;
      const obj = JSON.parse(fs.readFileSync(storeFile, "utf8"));
      const uiLog = obj?.[this.mainSid]?.uiLog || [];
      const baseTs = obj?.[this.mainSid]?.updatedAt || Date.now();
      this.theaterLog = uiLog.map((x, i) => ({
        ts: baseTs - (uiLog.length - i) * 60000,
        kind: x.kind || "char",
        name: x.name || (x.kind === "player" ? PLAYER_NAME : x.kind === "narration" ? "旁白" : "莉奈娅"),
        text: String(x.text || "").slice(0, 600),
      })).filter(x => x.text.trim());
      this._flushTheaterLog();
    } catch (e) { console.warn("[interop] backfill theater log failed:", e.message); }
  }

  appendTheater(entry) {
    const text = String(entry.text || "").trim();
    if (!text) return;
    const item = {
      ts: Date.now(),
      kind: entry.kind || "char",
      name: String(entry.name || (entry.kind === "player" ? PLAYER_NAME : "莉奈娅")).slice(0, 24),
      text: text.slice(0, 800),
    };
    this.theaterLog.push(item);
    if (this.theaterLog.length > 1500) this.theaterLog = this.theaterLog.slice(-1200);
    try { fs.appendFileSync(this.theaterLogFile, JSON.stringify(item) + "\n", "utf8"); } catch {}
    this.scheduleBridgeWrite();
  }

  _flushTheaterLog() {
    try {
      const content = this.theaterLog.map(x => JSON.stringify(x)).join("\n") + "\n";
      const tmp = this.theaterLogFile + ".tmp";
      fs.writeFileSync(tmp, content, "utf8");
      fs.renameSync(tmp, this.theaterLogFile);
    } catch {}
    this.scheduleBridgeWrite();
  }

  scheduleBridgeWrite() {
    if (this.bridgeWriteTimer) clearTimeout(this.bridgeWriteTimer);
    this.bridgeWriteTimer = setTimeout(() => {
      this.bridgeWriteTimer = null;
      try { fs.writeFileSync(this.bridgeMdFile, this.getBridgeMarkdown(), "utf8"); } catch {}
    }, 600);
    if (this.bridgeWriteTimer.unref) this.bridgeWriteTimer.unref();
  }

  getBridgeMarkdown() {
    const recent = this.theaterLog.slice(-70);
    const lines = recent.map(e => {
      const who = e.kind === "player" ? `${PLAYER_NAME}（玩家）` : e.kind === "narration" ? "舞台旁白" : e.name;
      return `- ${who}：${e.text.replace(/\s+/g, " ")}`;
    });
    const updated = new Date().toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
    return [
      "# 莉奈娅剧场 ↔ 小豆（豆包 CLI 会话）共享记忆桥",
      "",
      `> 本文件由 MoeSekai AI 剧场后端实时更新（最近更新时间：${updated}）。`,
      "> 双向说明：剧场里的莉奈娅每轮会参考「小豆」那边同步来的聊天节选；另一段会话里的助手读到本文件，就知道玩家刚才和剧场里的莉奈娅聊了什么。",
      "",
      "## 阅读提示",
      "- 剧场记录格式：玩家（玩家）= 玩家说的话或选的选项；莉奈娅 = 剧场里角色台词；舞台旁白 = 剧情动作与场景描写。",
      "- 对方提到「剧场里」「莉奈娅刚才」「那边聊过」「剧场剧情」时，可参考下面的剧场对话自然接话，不必复述清单。",
      "",
      "## 剧场里最近与莉奈娅的对话（按时间正序）",
      "",
      lines.length ? lines.join("\n") : "（剧场还没有新的对话记录）",
      "",
    ].join("\n");
  }

  async syncXiaodou({ manual = false } = {}) {
    if (!XIAODOU_CHAT_ID) {
      this.meta.lastError = "未配置 XIAODOU_CHAT_ID（互通为可选项）";
      return { ok: false, error: this.meta.lastError, ...this.getStatusSummary() };
    }
    if (!DOUBAO_RUN_CJS || !fs.existsSync(DOUBAO_RUN_CJS)) {
      this.meta.lastError = "未找到 doubao-cli 的 run.cjs，可用 DOUBAO_RUN_CJS 环境变量指定";
      return { ok: false, error: this.meta.lastError, ...this.getStatusSummary() };
    }
    if (this.syncing) return { ok: false, alreadySyncing: true, ...this.getStatusSummary() };
    if (manual && Date.now() - this.lastManualSyncAt < 12000) {
      return { ok: true, debounced: true, ...this.getStatusSummary() };
    }
    if (manual) this.lastManualSyncAt = Date.now();
    this.syncing = true;
    this.meta.syncing = true;
    this._saveMeta();
    try {
      const raw = await new Promise((resolve, reject) => {
        const env = { ...process.env, NO_COLOR: "1" };
        execFile(NODE_EXE, [DOUBAO_RUN_CJS, "--export", XIAODOU_CHAT_ID, "-C", this.acpWorkDir], {
          cwd: this.acpWorkDir, env, maxBuffer: 32 * 1024 * 1024, timeout: 90000, windowsHide: true, encoding: "utf8",
        }, (err, stdout, stderr) => {
          if (err) {
            err.stderrTail = String(stderr || "").slice(-300);
            reject(err);
          } else resolve(String(stdout || ""));
        });
      });
      const start = raw.indexOf("[");
      const end = raw.lastIndexOf("]");
      if (start < 0 || end <= start) throw new Error("导出输出中未找到 JSON 数组: " + raw.slice(0, 160));
      const arr = JSON.parse(raw.slice(start, end + 1));
      const cleaned = [];
      for (const item of arr) {
        const q = String(item.query || "").replace(/\s+/g, " ").trim();
        const a = cleanResponseText(item.response);
        if (!q || !a) continue;
        cleaned.push({ q: q.slice(0, 500), a: a.slice(0, 1200) });
      }
      this.pairs = cleaned;
      fs.writeFileSync(this.pairsFile + ".tmp", JSON.stringify(cleaned, null, 2), "utf8");
      fs.renameSync(this.pairsFile + ".tmp", this.pairsFile);

      const recentPairs = cleaned.slice(-80);
      const md = [
        "# 另一段会话（小豆）最近聊天记录（自动同步）",
        "",
        ...recentPairs.map(p => `- ${PLAYER_NAME}：${p.q.replace(/\s+/g, " ")}\n  助手：${p.a.replace(/\s+/g, " ")}`),
        "",
      ].join("\n");
      fs.writeFileSync(this.recentMdFile, md, "utf8");

      this.meta = {
        ...this.meta,
        syncing: false,
        lastSyncAt: Date.now(),
        pairCount: cleaned.length,
        latestQuery: cleaned.length ? cleaned[cleaned.length - 1].q.slice(0, 80) : "",
        lastError: null,
      };
      this._saveMeta();
      console.log(`[interop] 小豆聊天记录同步完成：${cleaned.length} 条问答`);
      return { ok: true, ...this.getStatusSummary() };
    } catch (e) {
      this.meta = { ...this.meta, syncing: false, lastError: String(e.message || e).slice(0, 300) };
      this._saveMeta();
      console.warn("[interop] 小豆同步失败：", this.meta.lastError);
      return { ok: false, error: this.meta.lastError, ...this.getStatusSummary() };
    } finally {
      this.syncing = false;
    }
  }

  buildLinneaInteropContext(inputText = "") {
    if (!this.settings.enabledForLinnea) return "";
    const parts = [];
    const recent = this.pairs.slice(-4).filter(p => !CRISIS_RE.test(p.q) && !CRISIS_RE.test(p.a));

    let relevant = [];
    const qBi = bigrams(inputText);
    if (qBi.size >= 2) {
      const scored = [];
      for (let i = 0; i < this.pairs.length; i++) {
        const p = this.pairs[i];
        if (CRISIS_RE.test(p.q) || CRISIS_RE.test(p.a)) continue;
        const pBi = bigrams(p.q + " " + p.a.slice(0, 200));
        let hit = 0;
        for (const g of qBi) if (pBi.has(g)) hit++;
        if (hit >= 4) scored.push({ p, score: hit, idx: i });
      }
      scored.sort((a, b) => b.score - a.score || b.idx - a.idx);
      const recentIdx = new Set(recent.map(p => this.pairs.indexOf(p)));
      for (const s of scored) {
        if (relevant.length >= 4) break;
        if (recentIdx.has(s.idx) || relevant.some(r => r.p === s.p)) continue;
        relevant.push({ p: s.p, idx: s.idx });
      }
    }
    let inboxText = "";
    try {
      const rawInbox = fs.readFileSync(this.inboxMdFile, "utf8");
      const lines = rawInbox.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("# ") && !l.startsWith("在这里写下") && !l.startsWith("把想带给"));
      inboxText = lines.join("\n").slice(-700);
    } catch {}
    if (inboxText) parts.unshift("【另一段会话特意留给剧场里你的话（可直接提起）】\n" + inboxText);

    const fmt = (p) => {
      const q = p.q.replace(/\s+/g, " ").slice(0, 140);
      const a = p.a.replace(/\s+/g, " ").slice(0, 210);
      return `- ${PLAYER_NAME}在那边问/说：「${q}」 → 那边答：「${a}」`;
    };
    if (relevant.length) parts.push("与当前话题相关的历史片段：\n" + relevant.map(r => fmt(r.p)).join("\n"));
    if (recent.length) parts.push("那边最近的近况：\n" + recent.map(fmt).join("\n"));

    if (!parts.length) return "";
    return [
      "【跨端共享记忆 · 玩家在另一段会话里的真实聊天（仅供你参考接话）】",
      "说明：玩家除了在剧场里和你说话，还会在「小豆」窗口和另一位助手聊天。下面是从那边定时同步来的聊天节选，两边互通。",
      "用法：当玩家提到「小豆那边」「那边说过」「另一个窗口」或话题恰好相关时，自然接一句；话题不相关时不要硬扯、不要生硬背诵记录。",
      ...parts,
    ].join("\n").slice(0, 2600);
  }

  getStatusSummary() {
    return {
      settings: this.settings,
      xiaodou: {
        syncing: this.syncing,
        pairCount: this.pairs.length,
        lastSyncAt: this.meta.lastSyncAt,
        latestQuery: this.meta.latestQuery,
        lastError: this.meta.lastError,
        recent: this.pairs.slice(-6),
      },
      theater: {
        entryCount: this.theaterLog.length,
        recent: this.theaterLog.slice(-8),
      },
      bridgeFilePath: this.bridgeMdFile,
      inboxFilePath: this.inboxMdFile,
      bridgeLanUrl: process.env.BRIDGE_LAN_URL || "",
      xiaodouChatId: XIAODOU_CHAT_ID,
    };
  }
}