import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AcpWorker, JsonObjectStreamExtractor, RESOLVED_RUN_CJS } from "./doubaoAcp.mjs";
import { SCENARIO_PRESETS, CAST_POOL, CURATED_BACKGROUNDS, CURATED_BGMS, ASSET_SITE } from "./presets.mjs";
import { buildSystemPrompt, buildUserTurnPrompt, sanitizeBeat } from "./prompt.mjs";
import { buildMskFromSession } from "./mskExport.mjs";
import { InteropBridge, cleanResponseText } from "./interop.mjs";
import { execFile, spawn } from "node:child_process";
import os from "node:os";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");
const PUB_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const TTS_CACHE_DIR = path.join(DATA_DIR, "tts-cache");
fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });

const PLAYER_NAME = process.env.PLAYER_NAME || "玩家";
const PORT = Number(process.env.PORT || 8780);
const HOST = process.env.HOST || "0.0.0.0";
const TTS_URL = process.env.TTS_URL || "http://127.0.0.1:8790/tts";
const TTS_HEALTH = process.env.TTS_HEALTH || "http://127.0.0.1:8790/health";
const TTS_KEY = process.env.TTS_KEY || "qwen-tts-2f9c7d1a";
const ASR_URL = process.env.ASR_URL || "http://127.0.0.1:8791/asr";
const ASR_HEALTH = process.env.ASR_HEALTH || "http://127.0.0.1:8791/health";
const ASR_KEY = process.env.ASR_KEY || "sensevoice-local-2f9c7d1a";
const DEFAULT_TTS_SPEAKER = process.env.TTS_SPEAKER || "linnea";

const modelsCache = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "models.json"), "utf8")); }
  catch { return []; }
})();
const modelById = new Map(modelsCache.map(m => [m.id, m]));

// ==================== TTS 合成与缓存（Qwen 优先，莉奈娅离线自动回退 MiniMax） ====================
const ttsJobs = new Map();
const qwenTtsState = { ok: false, checkedAt: 0 };
const minimaxState = { lastOkAt: 0, lastError: null, synthCount: 0 };

const MINIMAX_CFG = (() => {
  let local = {};
  try { local = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "minimax.local.json"), "utf8")); } catch {}
  return {
    apiKey: process.env.MINIMAX_API_KEY || local.apiKey || "",
    baseUrl: String(process.env.MINIMAX_BASE_URL || local.baseUrl || "https://api.minimaxi.com/v1").replace(/\/+$/, ""),
    model: process.env.MINIMAX_TTS_MODEL || local.model || "speech-2.8-turbo",
    voiceId: process.env.MINIMAX_VOICE_ID || local.voiceId || "",
    speed: Number(process.env.MINIMAX_SPEED || local.speed || 1.0) || 1.0,
  };
})();

function isLinneaSpeaker(member, speakerName) {
  if (member && (member.key === "linnea" || /linnea/i.test(String(member.key || "")) || /莉奈娅|林星落/.test(member.name || ""))) return true;
  return /莉奈娅|林星落/.test(speakerName || "");
}

function stripStageDirections(text) {
  return String(text || "")
    .replace(/（[^）]*）/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[*#_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function checkQwenTtsHealth(force = false) {
  const now = Date.now();
  if (!force && now - qwenTtsState.checkedAt < 5000) return qwenTtsState.ok;
  try {
    const r = await fetch(TTS_HEALTH, { headers: { "X-TTS-Key": TTS_KEY }, signal: AbortSignal.timeout(2500) });
    qwenTtsState.ok = r.ok;
  } catch {
    qwenTtsState.ok = false;
  }
  qwenTtsState.checkedAt = Date.now();
  return qwenTtsState.ok;
}
// 后台每 8 秒轻量探活一次，保证开演时拿到即时状态
setInterval(() => { checkQwenTtsHealth(true).catch(() => {}); }, 8000).unref?.();

async function synthQwenTts(text, cleanInstruct) {
  const speaker = DEFAULT_TTS_SPEAKER;
  const body = JSON.stringify({
    text,
    speaker,
    language: /[ぁ-んァ-ヶ]/.test(text) && !/[一-龥]/.test(text) ? "Japanese" : "Chinese",
    instruct: cleanInstruct,
  });
  const res = await fetch(TTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", "X-TTS-Key": TTS_KEY },
    body: Buffer.from(body, "utf8"),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    throw new Error(`TTS 服务返回 ${res.status}: ${errTxt.slice(0, 120)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 64) throw new Error("Qwen TTS 返回空音频");
  return buf;
}

async function synthMinimaxTts(text) {
  if (!MINIMAX_CFG.apiKey) throw new Error("未配置 MiniMax API Key");
  const clean = stripStageDirections(text);
  if (!clean) throw new Error("台词清理后为空");
  let url = `${MINIMAX_CFG.baseUrl}/t2a_v2`;
  const body = JSON.stringify({
    model: MINIMAX_CFG.model,
    text: clean.slice(0, 1000),
    stream: false,
    voice_setting: { voice_id: MINIMAX_CFG.voiceId, speed: MINIMAX_CFG.speed, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: "wav", channel: 1 },
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: "Bearer " + MINIMAX_CFG.apiKey },
    body: Buffer.from(body, "utf8"),
    signal: AbortSignal.timeout(60000),
  });
  const rawTxt = await res.text();
  if (!res.ok) {
    minimaxState.lastError = `HTTP ${res.status}: ${rawTxt.slice(0, 160)}`;
    throw new Error("MiniMax TTS " + minimaxState.lastError);
  }
  let j;
  try { j = JSON.parse(rawTxt); } catch { throw new Error("MiniMax 返回非 JSON"); }
  if (j.base_resp && j.base_resp.status_code !== 0) {
    minimaxState.lastError = JSON.stringify(j.base_resp).slice(0, 200);
    throw new Error("MiniMax: " + minimaxState.lastError);
  }
  const hex = j.data && j.data.audio;
  if (!hex || typeof hex !== "string") {
    minimaxState.lastError = "返回缺少 audio 字段";
    throw new Error("MiniMax: no audio");
  }
  const buf = Buffer.from(hex, "hex");
  minimaxState.lastOkAt = Date.now();
  minimaxState.lastError = null;
  minimaxState.synthCount += 1;
  console.log(`[TTS] MiniMax 兜底合成成功 model=${MINIMAX_CFG.model} voice=${MINIMAX_CFG.voiceId} bytes=${buf.length} (第 ${minimaxState.synthCount} 次)`);
  return buf;
}

// allowMinimaxFallback：仅莉奈娅的台词传 true，Qwen 不可用时转 MiniMax 云端（voiceId 由 MINIMAX_VOICE_ID 或 data/minimax.local.json 配置）
function getTtsJob(text, instruct, allowMinimaxFallback = false) {
  const speaker = DEFAULT_TTS_SPEAKER;
  const cleanInstruct = (instruct || "温柔自然").slice(0, 90);
  const engineHint = qwenTtsState.ok ? "qwen" : (allowMinimaxFallback && MINIMAX_CFG.apiKey ? "mm28" : "qwen");
  const hash = crypto.createHash("sha1").update(`${engineHint}|${speaker}|${cleanInstruct}|${text}`).digest("hex").slice(0, 24);
  const filePath = path.join(TTS_CACHE_DIR, `${hash}.wav`);
  if (ttsJobs.has(hash)) return { hash, promise: ttsJobs.get(hash) };

  const promise = (async () => {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath);
    const qwenOk = await checkQwenTtsHealth();
    let qwenErr = null;
    if (qwenOk) {
      try {
        const buf = await synthQwenTts(text, cleanInstruct);
        await fs.promises.writeFile(filePath, buf).catch(() => {});
        return buf;
      } catch (e) {
        qwenErr = e;
        qwenTtsState.ok = false;
        qwenTtsState.checkedAt = Date.now();
        console.warn("[TTS] Qwen-TTS 合成失败：", e.message || String(e));
      }
    }
    if (allowMinimaxFallback) {
      const buf = await synthMinimaxTts(text);
      await fs.promises.writeFile(filePath, buf).catch(() => {});
      return buf;
    }
    throw qwenErr || new Error("本地 Qwen-TTS 服务不可用");
  })();
  ttsJobs.set(hash, promise);
  // 失败的 promise 不留缓存，方便下次重试；成功的保留复用并做简单 LRU
  promise.then(
    () => {
      if (ttsJobs.size > 400) {
        const oldest = ttsJobs.keys().next().value;
        ttsJobs.delete(oldest);
      }
    },
    () => { if (ttsJobs.get(hash) === promise) ttsJobs.delete(hash); }
  );
  return { hash, promise };
}
// ==================== 会话管理 ====================
const sessions = new Map(); // sid -> session
const MAIN_SID = "moesekai_main_dialog";
const SESSION_STORE_FILE = path.join(DATA_DIR, "continuous_sessions.json");

function serializeSession(s) {
  return {
    sid: s.sid, presetId: s.presetId, presetTitle: s.presetTitle, title: s.title,
    model: s.model, effort: s.effort, cast: s.cast, world: s.world,
    bg: s.bg, bgm: s.bgm, place: s.place,
    acpSessionId: s.acpSessionId, initialized: s.initialized,
    memory: s.memory || [], recordedBeats: (s.recordedBeats || []).slice(-120),
    uiLog: (s.uiLog || []).slice(-140),
    choices: s.choices || [], turnCount: s.turnCount || 0,
    promptContextSig: s.promptContextSig || null,
    updatedAt: Date.now(),
  };
}
let persistTimer = null;
function schedulePersistSessions() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      const obj = {};
      for (const [k, s] of sessions.entries()) {
        if (!s.acpSessionId && !(s.turnCount > 0)) continue;
        obj[k] = serializeSession(s);
      }
      const tmp = SESSION_STORE_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
      fs.renameSync(tmp, SESSION_STORE_FILE);
    } catch (e) { console.warn("persist sessions failed:", e.message); }
  }, 500);
}
// 启动时恢复持久化的豆包会话记录（重连同一 acpSessionId）
try {
  if (fs.existsSync(SESSION_STORE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SESSION_STORE_FILE, "utf8"));
    for (const [k, v] of Object.entries(saved)) {
      sessions.set(k, {
        ...v, worker: null, loadedWorker: null, busy: false,
        memory: v.memory || [], recordedBeats: v.recordedBeats || [], uiLog: v.uiLog || [],
      });
    }
    console.log("[session-store] 已恢复历史会话:", Object.keys(saved).join(", "));
  }
} catch (e) { console.warn("[session-store] 读取失败:", e.message); }

// ==================== 双向记忆互通（剧场莉奈娅 ⇄ 小豆会话） ====================
const interop = new InteropBridge({
  dataDir: DATA_DIR,
  acpWorkDir: path.join(DATA_DIR, "acp-workspace"),
  mainSid: MAIN_SID,
});
try { interop.backfillTheaterFromSession(SESSION_STORE_FILE); } catch (e) { console.warn("[interop] backfill err:", e.message); }
const _interopTimer = setInterval(() => {
  if (interop.settings.autoSync) interop.syncXiaodou().catch(() => {});
}, Math.max(60, interop.settings.intervalSec || 180) * 1000);
if (_interopTimer.unref) _interopTimer.unref();
setTimeout(() => { interop.syncXiaodou().catch(() => {}); }, 2000).unref?.();

function interopExecFile(args, timeoutMs = 90000, stdinText = null) {
  const RUN_CJS = process.env.DOUBAO_RUN_CJS || RESOLVED_RUN_CJS;
  if (!RUN_CJS) return Promise.reject(new Error("未找到 doubao-cli 的 run.cjs，请设置 DOUBAO_RUN_CJS"));
  return new Promise((resolve, reject) => {
    const home = os.homedir();
    const child = spawn(process.execPath, [RUN_CJS, ...args], {
      cwd: home,
      env: { ...process.env, NO_COLOR: "1" },
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      reject(new Error("豆包 CLI 调用超时"));
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString("utf8"); });
    child.stderr.on("data", (d) => { err += d.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error("CLI exit " + code + " | " + (err || out).slice(-300)));
    });
    if (stdinText != null) {
      child.stdin.write(stdinText, "utf8");
      child.stdin.end();
    } else {
      child.stdin.end();
    }
  });
}
function normalizeCast(list, preset) {
  const src = Array.isArray(list) && list.length ? list : (preset?.cast || []);
  const seen = new Set();
  const out = [];
  for (const raw of src) {
    const modelId = String(raw.modelId || "v2_21miku_night");
    const mInfo = modelById.get(modelId);
    let key = String(raw.key || `c${out.length + 1}`).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 24) || `c${out.length}`;
    if (seen.has(key)) key = `${key}_${out.length}`;
    seen.add(key);
    const name = String(raw.name || mInfo?.name || "角色").slice(0, 20);
    out.push({
      key,
      modelId,
      name,
      charId: Number(raw.charId ?? mInfo?.characterId ?? 0) || 0,
      label: raw.label || "",
      modelLabel: raw.modelLabel || "",
      persona: raw.persona || raw.personaHint || "",
      voiceInstruct: raw.voiceInstruct || "自然温柔，像日常说话一样",
      useMizukiStandIn: !!raw.useMizukiStandIn,
    });
    if (out.length >= 5) break;
  }
  if (out.length === 0) {
    out.push({ key: "miku", modelId: "v2_21miku_idol", name: "初音未来", charId: 21, persona: "", voiceInstruct: "元气温柔少女音" });
  }
  return out;
}

function getSession(body, preset) {
  const sid = String(body.sid || "default").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "default";
  let s = sessions.get(sid);
  if (!s || body.hardReset) {
    if (s?.worker) s.worker.dispose();
    const initialBg = body.bg || preset?.bg || "bg_e000101";
    const initialBgm = body.bgm || preset?.bgm || "bgm00169";
    const initialPlace = body.place || preset?.place || "SEKAI";
    s = {
      sid,
      presetId: preset?.id || "custom",
      presetTitle: preset?.title || "自由剧场",
      title: preset?.title || "AI Galgame",
      model: body.model || "seed-lite-7b",
      effort: body.effort || "low",
      cast: normalizeCast(body.cast || preset?.cast, preset),
      world: typeof body.setting === "string" && body.setting.trim() ? body.setting.trim() : (preset?.world || ""),
      bg: initialBg,
      bgm: initialBgm,
      place: initialPlace,
      bgExplicit: true,
      bgmExplicit: true,
      stageHistory: { bg: initialBg, bgm: initialBgm, place: initialPlace },
      worker: null,
      acpSessionId: null,
      initialized: false,
      turnCount: 0,
      uiLog: [],
      loadedWorker: null,
      promptContextSig: null,
      memory: [],
      recordedBeats: [],
      stageHistory: { bg: initialBg, bgm: initialBgm, place: initialPlace },
      choices: [],
      busy: false,
    };
    sessions.set(sid, s);
  } else {
    // 更新模型/推理力度变化 -> 重建 worker 但保留记忆
    if ((body.model && body.model !== s.model) || (body.effort && body.effort !== s.effort)) {
      if (s.worker) s.worker.dispose();
      s.worker = null;
      s.loadedWorker = null;
      s.promptContextSig = null;
      s.model = body.model || s.model;
      s.effort = body.effort || s.effort;
    }
    if (Array.isArray(body.cast) && body.cast.length) s.cast = normalizeCast(body.cast, preset);
    if (typeof body.setting === "string" && body.setting.trim()) s.world = body.setting.trim();
    s.presetId = preset?.id || s.presetId;
    s.presetTitle = preset?.title || s.presetTitle;
    s.bg = body.bg || s.bg;
  }
  // LRU 清理长时间闲置会话，最多 8 个 worker 进程
  if (sessions.size > 8) {
    const keys = [...sessions.keys()];
    for (const k of keys) {
      if (sessions.size <= 8) break;
      if (k !== sid) {
        const old = sessions.get(k);
        if (old?.worker) old.worker.dispose();
        sessions.delete(k);
      }
    }
  }
  return s;
}

async function ensureAcpSessionReady(s) {
  const worker = ensureWorker(s);
  if (!s.acpSessionId) {
    s.acpSessionId = await worker.createSession();
    s.loadedWorker = worker;
  } else if (s.loadedWorker !== worker) {
    try {
      await worker.loadSession(s.acpSessionId);
      s.loadedWorker = worker;
      console.log(`[session-store] 已通过 session/load 接回原豆包会话: ${s.acpSessionId}`);
    } catch (e) {
      console.warn(`[session-store] 原豆包会话恢复失败，将新建并继承记忆:`, e.message);
      s.acpSessionId = await worker.createSession();
      s.loadedWorker = worker;
      s.initialized = false;
      s.promptContextSig = null;
    }
  }
  return worker;
}

function ensureWorker(s) {
  if (!s.worker) s.worker = new AcpWorker({ model: s.model, effort: s.effort });
  return s.worker;
}

function sseSend(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {}
}

async function handleTurn(req, res) {
  let body = {};
  try {
    const raw = await readBody(req, 4 * 1024 * 1024);
    body = JSON.parse(raw.toString("utf8") || "{}");
  } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "请求体不是合法 JSON" }));
    return;
  }

  const preset = SCENARIO_PRESETS.find(p => p.id === body.presetId) || SCENARIO_PRESETS.find(p => p.id === "custom");
  const s = getSession(body, preset);
  if (body.bgOverride) s.bg = body.bgOverride;
  if (typeof body.bgmOverride === 'string') s.bgm = body.bgmOverride;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const heartbeat = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 15000);

  if (s.busy) {
    sseSend(res, "error", { message: "这一段还在生成中，请稍等或先点「打断」哦" });
    clearInterval(heartbeat);
    res.end();
    return;
  }
  s.uiLog = s.uiLog || [];
  if (["text", "voice", "choice"].includes(body.inputType) && body.input) {
    s.uiLog.push({ kind: "player", name: PLAYER_NAME, text: String(body.input).slice(0, 500) });
    interop.appendTheater({ kind: "player", name: PLAYER_NAME, text: String(body.input).slice(0, 600) });
  }
  s.busy = true;

  try {
    sseSend(res, "meta", { sid: s.sid, model: s.model, stage: { bg: s.bg, bgm: s.bgm, place: s.place } });

    // 同步会话舞台上的角色当前造型（前端换装后 modelId 会变）
    const emitBeat = (beat) => {
      if (beat.t === "stage") {
        if (beat.bg !== undefined) s.bg = beat.bg;
        if (beat.bgm !== undefined) s.bgm = beat.bgm;
        if (beat.place !== undefined) s.place = beat.place;
      } else if (beat.t === "line") {
        const speakerName = beat.who === "narration" ? "旁白" : (s.cast.find(c => c.key === beat.who)?.name || beat.who);
        s.memory.push(`${speakerName}：${beat.text.slice(0, 120)}`);
        s.uiLog = s.uiLog || [];
        s.uiLog.push({ kind: beat.who === "narration" ? "narration" : "char", name: speakerName, text: beat.text });
        interop.appendTheater({ kind: beat.who === "narration" ? "narration" : "char", name: speakerName, text: beat.text });
        if (s.uiLog.length > 140) s.uiLog.splice(0, s.uiLog.length - 140);
        if (s.memory.length > 24) s.memory.shift();
        // 预启动语音合成：莉奈娅的台词在本地 Qwen-TTS 不可用时自动回退 MiniMax 云端音色
        const member = s.cast.find(c => c.key === beat.who);
        if (body.voice !== false && beat.who !== "narration") {
          const instruct = [member?.voiceInstruct, beat.tone].filter(Boolean).join("；");
          const linneaLine = isLinneaSpeaker(member, speakerName);
          if (linneaLine || qwenTtsState.ok) {
            const { hash } = getTtsJob(beat.text, instruct, linneaLine);
            beat.ttsId = hash;
            beat.ttsEngine = qwenTtsState.ok ? "qwen" : (linneaLine ? "minimax" : "qwen");
          }
        } else if (body.readNarration && beat.who === "narration" && qwenTtsState.ok) {
          const { hash } = getTtsJob(beat.text, "温柔清晰的旁白女声，语速自然", false);
          beat.ttsId = hash;
        }
      } else if (beat.t === "choices") {
        s.choices = beat.items;
      }
      if (beat.t !== "choices") s.recordedBeats.push(beat);
      sseSend(res, "beat", { beat });
    };

    const contextSig = JSON.stringify({ presetId: s.presetId, world: s.world, cast: s.cast.map(c => [c.key, c.name, c.modelId]) });
    const runOnce = async () => {
      const worker = await ensureAcpSessionReady(s);
      const needSys = !s.initialized || s.promptContextSig !== contextSig;
      const sysHead = s.initialized
        ? "[导演设定更新：以下为当前最新一幕的设定与在场角色列表。请遵守新设定，但故事发生在你们原有的同一个对话与关系里，之前的回忆和说过的话全部有效，不要失忆]\n"
        : "[以下是本剧的导演设定与规则，请牢记并在后续所有轮次严格遵守]\n";
      const sysPrefix = needSys ? sysHead + buildSystemPrompt(s) + "\n\n========================================\n\n" : "";
      const lastPlayerLine = (s.uiLog || []).filter(x => x.kind === "player").pop()?.text || "";
      const interopCtx = interop.buildLinneaInteropContext(body.input || lastPlayerLine);
      const promptText = sysPrefix + buildUserTurnPrompt(s, body, preset, interopCtx);
      const extractor = new JsonObjectStreamExtractor();
      let gotBeats = 0;
      await worker.prompt(s.acpSessionId, promptText, (delta) => {
        const objs = extractor.push(delta);
        for (const o of objs) {
          const clean = sanitizeBeat(o, s);
          if (clean) {
            gotBeats++;
            emitBeat(clean);
          }
        }
      });
      return gotBeats;
    };

    try {
      await runOnce();
      s.initialized = true;
      s.promptContextSig = contextSig;
      s.turnCount = (s.turnCount || 0) + 1;
      schedulePersistSessions();
    } catch (firstErr) {
      if (firstErr?.message === "SESSION_CANCELLED" || body.signal?.aborted || res.destroyed) {
        console.log(`[turn ${s.sid}] 本轮被玩家取消/打断`);
        clearInterval(heartbeat);
        s.busy = false;
        try { res.end(); } catch {}
        return;
      }
      console.warn(`[turn ${s.sid}] 首次调用异常，尝试恢复原会话重试一次:`, firstErr.message);
      try {
        if (s.worker) { s.worker.dispose(); s.worker = null; }
        s.loadedWorker = null;
        // 优先 session/load 找回同一个豆包会话，失败时 ensureAcpSessionReady 内部才会新建
        await runOnce();
        s.initialized = true;
        s.promptContextSig = contextSig;
        s.turnCount = (s.turnCount || 0) + 1;
        schedulePersistSessions();
      } catch (secondErr) {
        sseSend(res, "error", { message: `豆包 CLI 调用失败：${secondErr.message}` });
        clearInterval(heartbeat);
        s.busy = false;
        res.end();
        return;
      }
    }

    if (s.choices.length < 2) {
      const fallback = ["嗯，继续说下去吧", "（轻轻点头，示意继续）", "我想和你聊点别的"];
      s.choices = fallback;
      sseSend(res, "beat", { beat: { t: "choices", items: fallback } });
    }
    sseSend(res, "done", { ok: true, choices: s.choices, bg: s.bg, bgm: s.bgm, place: s.place });
  } catch (err) {
    sseSend(res, "error", { message: err?.message || String(err) });
  } finally {
    s.busy = false;
    clearInterval(heartbeat);
    try { res.end(); } catch {}
  }
}

function readBody(req, maxBytes = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size > maxBytes) { reject(new Error("请求体过大")); req.destroy(); return; }
      chunks.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const b = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": b.length });
  res.end(b);
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".apk": "application/vnd.android.package-archive", ".json": "application/json; charset=utf-8", ".wasm": "application/wasm",
  ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".txt": "text/plain; charset=utf-8",
};

function serveStatic(req, res, urlPath) {
  const cleanPath = decodeURIComponent(urlPath.split("?")[0]);
  const tryDirs = [DIST_DIR, PUB_DIR];
  for (const base of tryDirs) {
    const full = path.normalize(path.join(base, cleanPath));
    if (!full.startsWith(base)) continue;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": full.includes("live2d-viewer") || ext === ".js" || ext === ".css" ? "public, max-age=3600" : "no-cache",
      });
      fs.createReadStream(full).pipe(res);
      return true;
    }
  }
  if (req.method === "GET" && !cleanPath.startsWith("/api/")) {
    const indexFile = path.join(DIST_DIR, "index.html");
    if (fs.existsSync(indexFile)) {
      res.writeHead(200, { "Content-Type": MIME[".html"], "Cache-Control": "no-cache" });
      fs.createReadStream(indexFile).pipe(res);
      return true;
    }
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const p = u.pathname;

  // CORS（本机/局域网前端都能访问）
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-ASR-Key, X-TTS-Key");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  try {
    if (p === "/api/client-error" && req.method === "POST") {
      let raw = "";
      req.on("data", c => { raw += c; if (raw.length > 16000) req.destroy(); });
      req.on("end", () => {
        try {
          fs.appendFileSync(path.join(DATA_DIR, "client_errors.log"), JSON.stringify({ time: new Date().toISOString(), ...JSON.parse(raw || "{}") }) + "\n");
        } catch {}
        sendJson(res, 200, { ok: true });
      });
      return;
    }
    if (p === "/api/health") {
      const [ttsR, asrR] = await Promise.allSettled([
        fetch(TTS_HEALTH, { headers: { "X-TTS-Key": TTS_KEY }, signal: AbortSignal.timeout(6000) }).then(r => r.json()),
        fetch(ASR_HEALTH, { headers: { "X-ASR-Key": ASR_KEY }, signal: AbortSignal.timeout(6000) }).then(r => r.json()),
      ]);
      const ttsObj = ttsR.status === "fulfilled" ? ttsR.value : { ok: false, error: String(ttsR.reason) };
      const localTtsOk = Boolean(ttsObj && ttsObj.ok);
      qwenTtsState.ok = localTtsOk;
      qwenTtsState.checkedAt = Date.now();
      return sendJson(res, 200, {
        ok: true,
        tts: ttsObj,
        asr: asrR.status === "fulfilled" ? asrR.value : { ok: false, error: String(asrR.reason) },
        minimax: {
          ok: Boolean(MINIMAX_CFG.apiKey),
          model: MINIMAX_CFG.model,
          voiceId: MINIMAX_CFG.voiceId,
          lastOkAt: minimaxState.lastOkAt || null,
          lastError: minimaxState.lastError,
          synthCount: minimaxState.synthCount,
        },
        minimaxFallbackActive: !localTtsOk && Boolean(MINIMAX_CFG.apiKey),
        sessions: sessions.size,
        assetSite: ASSET_SITE,
      });
    }

    if (p === "/api/models") {
      return sendJson(res, 200, modelsCache);
    }

    if (p === "/api/catalog") {
      return sendJson(res, 200, {
        presets: SCENARIO_PRESETS,
        castPool: CAST_POOL,
        backgrounds: CURATED_BACKGROUNDS,
        bgms: CURATED_BGMS,
        assetSite: ASSET_SITE,
      });
    }

    if (p === "/api/session-state") {
      const sid = String(u.searchParams.get("sid") || MAIN_SID).replace(/[^A-Za-z0-9_-]/g, "") || MAIN_SID;
      const s = sessions.get(sid);
      return sendJson(res, 200, {
        sid,
        exists: Boolean(s),
        uiLog: s?.uiLog || [],
        choices: s?.choices || [],
        bg: s?.bg, bgm: s?.bgm, place: s?.place,
        turnCount: s?.turnCount || 0,
        acpSessionId: s?.acpSessionId || null,
        presetId: s?.presetId || null,
      });
    }

    if (p === "/api/hard-reset" && req.method === "POST") {
      const raw = await readBody(req, 1024 * 1024);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const sid = String(body.sid || MAIN_SID).replace(/[^A-Za-z0-9_-]/g, "") || MAIN_SID;
      const s = sessions.get(sid);
      if (s) {
        if (s.worker) s.worker.dispose();
        sessions.delete(sid);
      }
      schedulePersistSessions();
      return sendJson(res, 200, { ok: true, sid });
    }

    if (p === "/api/interop/status" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, ...interop.getStatusSummary() });
    }

    if (p === "/bridge.md" || p === "/api/interop/bridge.md") {
      const md = Buffer.from(interop.getBridgeMarkdown(), "utf8");
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", "Content-Length": md.length });
      return res.end(md);
    }

    if (p === "/api/interop/sync" && req.method === "POST") {
      const r = await interop.syncXiaodou({ manual: true });
      return sendJson(res, r.ok ? 200 : 502, r);
    }

    if (p === "/api/interop/settings" && req.method === "POST") {
      const raw = await readBody(req, 1024 * 1024);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const settings = interop.updateSettings(body);
      return sendJson(res, 200, { ok: true, settings });
    }

    if (p === "/api/interop/import-notes" && req.method === "POST") {
      const raw = await readBody(req, 8 * 1024 * 1024);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      if (typeof body.markdown === "string" && body.markdown.trim()) {
        fs.writeFileSync(interop.notesMdFile, body.markdown, "utf8");
      }
      return sendJson(res, 200, { ok: true });
    }

    // 由用户在「互通」面板主动点击：往小豆会话发一条共享桥接说明（会触发小豆回复一次）
    if (p === "/api/interop/push-note-to-xiaodou" && req.method === "POST") {
      const st = interop.getStatusSummary();
      if (!st.xiaodouChatId) return sendJson(res, 400, { ok: false, error: "未配置 XIAODOU_CHAT_ID（互通为可选项）" });
      const bridgePath = st.bridgeFilePath;
      const inboxPath = st.inboxFilePath;
      const lanLine = st.bridgeLanUrl ? `（或者在局域网内读取 ${st.bridgeLanUrl}）` : "";
      const noteText = [
        "【共享记忆桥已接通】我把这个窗口和 MoeSekai 剧场里的莉奈娅打通了：",
        "1）剧场里的莉奈娅现在每轮会自动参考咱们在这边聊的内容；",
        `2）你这边如果想参考我和剧场里莉奈娅的对话，可以读取这个实时更新的文件：${bridgePath}${lanLine}。`,
        `3）注意：上面这个共享记忆文件会被剧场自动重写，想给剧场里的莉奈娅捎话/留言时，请写到同目录下的 ${inboxPath} 末尾，她下一轮一定能看到。`,
        "以后我跟你说起剧场里发生的事时，你可以先读一下它，再自然地接话，不用让我复述一遍。",
      ].join("\n");
      try {
        const out = await interopExecFile(["--resume", st.xiaodouChatId, "-p", "-", "--dangerously-bypass-approvals-and-sandbox"], 180000, noteText);
        return sendJson(res, 200, { ok: true, reply: cleanResponseText(out).slice(0, 1500), rawTail: out.slice(-800) });
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: e.message || String(e) });
      }
    }
    if (p === "/api/turn" && req.method === "POST") {
      return await handleTurn(req, res);
    }

    if (p === "/api/stop" && req.method === "POST") {
      const raw = await readBody(req, 1024 * 1024);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const s = sessions.get(String(body.sid || ""));
      if (s) {
        if (s.worker && s.acpSessionId) {
          try { s.worker.cancelSession(s.acpSessionId); } catch {}
        }
        s.busy = false;
      }
      return sendJson(res, 200, { ok: true });
    }

    if (p === "/api/tts-preview" && req.method === "POST") {
      const raw = await readBody(req, 1024 * 1024);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const text = String(body.text || "你好呀，欢迎来到剧场。").slice(0, 200);
      const instruct = String(body.instruct || "温柔亲近的姐姐感，轻声带笑").slice(0, 90);
      const { promise } = getTtsJob(text, instruct, true);
      const wav = await promise;
      res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
      return res.end(wav);
    }

    if (p.startsWith("/api/tts/") && p.endsWith(".wav")) {
      const hash = p.slice("/api/tts/".length, -4);
      if (!/^[a-f0-9]{16,40}$/.test(hash)) return sendJson(res, 400, { error: "bad hash" });
      const filePath = path.join(TTS_CACHE_DIR, `${hash}.wav`);
      try {
        let buf;
        if (ttsJobs.has(hash)) buf = await ttsJobs.get(hash);
        else if (fs.existsSync(filePath)) buf = fs.readFileSync(filePath);
        else return sendJson(res, 404, { error: "not found" });
        res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": buf.length, "Cache-Control": "public, max-age=86400" });
        return res.end(buf);
      } catch (e) {
        return sendJson(res, 502, { error: e.message || "TTS failed" });
      }
    }

    if (p === "/api/asr" && req.method === "POST") {
      const buf = await readBody(req, 25 * 1024 * 1024);
      if (!buf.length) return sendJson(res, 400, { error: "empty audio" });
      const ct = String(req.headers["content-type"] || "");
      const lang = u.searchParams.get("language") || "auto";
      let body; const headers = { "X-ASR-Key": ASR_KEY };
      if (ct.toLowerCase().includes("multipart/form-data")) {
        body = new Uint8Array(buf);
        headers["Content-Type"] = ct;
      } else {
        const fd = new FormData();
        fd.append("audio", new Blob([new Uint8Array(buf)], { type: ct || "audio/wav" }), "voice.wav");
        body = fd;
      }
      const upstream = await fetch(`${ASR_URL}?language=${encodeURIComponent(lang)}`, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(60000),
      });
      const rawText = await upstream.text();
      let data; try { data = JSON.parse(rawText); } catch { data = { error: rawText.slice(0, 300) }; }
      return sendJson(res, upstream.status, data);
    }

    if (p === "/api/export-msk") {
      const sid = String(u.searchParams.get("sid") || "");
      const s = sessions.get(sid);
      if (!s) return sendJson(res, 404, { error: "会话不存在" });
      const msk = buildMskFromSession(s, s.presetTitle);
      const buf = Buffer.from(msk, "utf8");
      const fname = `ai_galgame_${sid.slice(0, 8)}.msk`;
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fname}"`,
        "Content-Length": buf.length,
      });
      return res.end(buf);
    }

    if (serveStatic(req, res, p)) return;
    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error("Server error on", p, err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message || String(err) });
    else try { res.end(); } catch {}
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MoeSekai AI Theater 服务已启动: http://127.0.0.1:${PORT}（监听 ${HOST}:${PORT}）`);
});

process.on("SIGINT", () => {
  for (const s of sessions.values()) if (s.worker) s.worker.dispose();
  process.exit(0);
});
process.on("SIGTERM", () => {
  for (const s of sessions.values()) if (s.worker) s.worker.dispose();
  process.exit(0);
});

