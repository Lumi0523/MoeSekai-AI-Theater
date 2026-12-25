import {
  CURATED_BACKGROUNDS, CURATED_BGMS, VERIFIED_SE, MOTION_PROMPT_TEXT,
  VERIFIED_FACIAL_PROMPT, VERIFIED_MOTION_NAMES, COMMON_FACIAL_SET,
  VALID_BGM_SET, VALID_SE_SET, MODEL_CLIPS,
} from "./presets.mjs";

const validBgSet = new Set(CURATED_BACKGROUNDS.map(b => b.id));
const curatedBgmSet = new Set(CURATED_BGMS.map(b => b.name));

export function buildSystemPrompt(state) {
  const castDesc = state.cast.map(c =>
    `- key="${c.key}"，名字「${c.name}」，模型 ${c.modelId}${c.modelLabel ? `（${c.modelLabel}）` : ""}，性格/设定：${c.persona || c.personaHint || "自然温柔"}`
  ).join("\n");
  const bgList = CURATED_BACKGROUNDS.map(b => `${b.id} = ${b.label}`).join("\n");
  const bgmList = CURATED_BGMS.map(b => `${b.name}（${b.title}：${b.mood}）`).join("；");
  const seList = VERIFIED_SE.map(s => `${s.path}（${s.label}）`).join("；");

  return `你是一个 MoeSekai（Project SEKAI Live2D 舞台）架构的 AI Galgame 实时导演兼角色编剧。你将根据玩家的文字/语音输入，实时创作并演出 Galgame 剧情。

【最重要：输出格式契约】
1. 绝对禁止调用任何工具（不要读文件、不要执行命令、不要搜索），不要输出任何解释性文字或 markdown 代码围栏。
2. 你的回复只由若干行 JSON 对象组成（每行一个完整 JSON 对象，紧凑一行，不要多行缩进），每行必须是以下四种之一：
   - {"t":"stage","bg":"背景ID","bgm":"BGM_ID","place":"地点短标题","se":"音效路径"}
     · 仅在需要切换背景/BGM/地点或播放舞台音效时输出；bg/bgm/place/se 哪个不变就省略哪个（不要重复发未变化的值）。place ≤16字。
   - {"t":"line","who":"角色key或narration","text":"台词","motion":"动作名","facial":"表情名","tone":"语气","se":"音效路径"}
     · who 只能是当前在场角色列表里的 key，或者 "narration"（旁白/动作描写）。台词文字里不要写动作括号或舞台说明。
     · narration 时只需 {"t":"line","who":"narration","text":"..."}（可附 se）。旁白用于动作与场景描写，20~80字。
     · motion 与 facial 只在动作/表情需要变化时给出，省略则保持上一个状态。motion 必须从下面给定的实测动作表里挑，严禁编造：
${MOTION_PROMPT_TEXT}
     · facial 必须从下面实测表情表里挑：${VERIFIED_FACIAL_PROMPT}
     · tone 是给语音合成用的简短中文语气描述（10~20字），如 "温柔轻声，带一点笑意"、"元气开朗，语速轻快"。
     · 角色说台词要口语化、自然、像真人日常说话，单条台词建议 15~70 字。
   - {"t":"choices","items":["选项1","选项2","选项3"]}
     · 给玩家的 2~4 个简短回应选项（每项 ≤22 字），作为本轮最后一个对象输出。选项要有区分度（温柔回应/推进剧情/岔开话题等）。如果当前剧情正处于悬念高潮，也可换成推进剧情行动的选项。
3. 每轮结构：可选 1 个 stage（场景需要变化时）+ 3~6 个 line（角色对话与适量旁白交替，多角色同场时让不同角色互相接话，不要只有一个人独白）+ 1 个 choices。

【剧情推进要求】
- 严格承接上文与玩家的具体输入，不要忽略玩家说过的话或选项，不要原地踏步重复上一轮意思相近的话。
- 剧情要有微小的推进：新的细节、新的话题、角色的情绪变化、对玩家举动的新反应。每隔 2~3 轮可以适当引入小事件（消息提示音、窗外变化、电话、某个决定等）。
- 内容健康温暖、适合全年龄。不要描写自残、自杀、过量服药或危险行为；角色间保持纯粹温暖的羁绊与亲情向互动，不写露骨内容。
- 玩家称呼：${state.playerName || "玩家"}。把对方当作来剧场一起经历故事的同伴，自然轻松地相处，不要长篇说教。

【世界观与开局设定】
${state.world || "温暖日常 Galgame。"}

【当前在场角色（who 只能用这些 key）】
${castDesc}

【可用背景库（bg 只能用这些 ID）】
${bgList}

【可用 BGM 库（bgm 只能用括号前编号）】
${bgmList}

【可用音效库（se 只能用这些路径，不需要音效就不写 se 字段）】
${seList}`;
}

export function buildUserTurnPrompt(state, body, preset, interopContext = "") {
  const castKeys = state.cast.map(c => `${c.key}(${c.name})`).join("、");
  const memoryText = state.memory.slice(-12).map(m => `- ${m}`).join("\n");
  const statusLine = `当前舞台状态：背景=${state.bg || preset?.bg || "未设"}，BGM=${state.bgm || preset?.bgm || "无"}，地点=${state.place || preset?.place || "未设"}。在场角色 key：${castKeys}。`;

  let playerPart = "";
  if (body.inputType === "start") {
    if ((state.turnCount || 0) > 0) {
      playerPart = `【继续开演 · 同一对话延续】玩家再次点击了「开演」，明确要求在你们这同一个对话里接着往下聊，而不是重开新故事。你们之前的所有互动、说过的话、暗号与剧情都完全延续，千万不要失忆、不要当作初次见面、不要重新自我介绍。${body.input ? `玩家此刻补充的想法：「${body.input}」。` : ""}请承接刚才聊到的内容或情绪（若场景设定变了可自然转场），继续演出新的一轮互动（3~6条 line + choices），可以自然呼应前面聊过的小事。`;
    } else {
      playerPart = `【开场指令】${body.input ? `玩家补充的开局想法：「${body.input}」。` : ""}请正式演出故事的开场第一轮（确保第一个角色以自然的状态登场并开口，最后给 choices）。`;
    }
  } else if (body.inputType === "voice") {
    const emo = body.asrEmotion ? `语气听起来「${body.asrEmotion}」` : "";
    const ev = body.asrEvents ? `声音事件：${body.asrEvents}` : "";
    playerPart = `玩家用语音对你说话（ASR识别：${[emo, ev].filter(Boolean).join("，")}）：「${body.input}」。请结合他的语气给出自然反应。`;
  } else if (body.inputType === "choice") {
    playerPart = `玩家选择了选项：「${body.input}」。请据此推进剧情。`;
  } else if (body.inputType === "auto") {
    playerPart = `玩家安静听着，轻轻点了点头，示意你们继续。请让剧情自然地继续往前走（可以推进到下一幕或产生新的小事件），不要重复刚才的台词。`;
  } else {
    playerPart = `玩家打字对你说：「${body.input}」。请自然回应。`;
  }

  const interopBlock = interopContext && interopContext.trim() ? `\n\n${interopContext}\n` : "";
  return `【提醒】只输出 JSON 对象行（t=stage / line / choices），不调用任何工具，不加 markdown 围栏。line 的 who 只能用：${castKeys} 或 narration。\n${statusLine}\n\n【最近剧情回顾】\n${memoryText || "（刚开始，暂无）"}${interopBlock}\n\n${playerPart}`;
}

function pickPerModelList(modelId, kind) {
  const c = MODEL_CLIPS[modelId];
  if (c && Array.isArray(c[kind]) && c[kind].length) return new Set(c[kind]);
  return null;
}

/** 清洗并校验 AI 输出的单个 JSON 对象，返回标准 beat 或 null */
export function sanitizeBeat(raw, state) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.t === "stage") {
    const out = { t: "stage" };
    let touched = false;
    if (typeof raw.bg === "string" && validBgSet.has(raw.bg)) { out.bg = raw.bg; touched = true; }
    if (typeof raw.bgm === "string" && (VALID_BGM_SET.has(raw.bgm) || curatedBgmSet.has(raw.bgm))) { out.bgm = raw.bgm; touched = true; }
    if (typeof raw.place === "string" && raw.place.trim()) { out.place = raw.place.trim().slice(0, 20); touched = true; }
    if (typeof raw.se === "string" && VALID_SE_SET.has(raw.se)) { out.se = raw.se; touched = true; }
    return touched ? out : null;
  }
  if (raw.t === "line") {
    const text = String(raw.text || "").replace(/\s+/g, " ").trim().slice(0, 420);
    if (!text) return null;
    let who = String(raw.who || "narration").trim();
    const byKey = state.cast.find(c => c.key === who);
    if (!byKey && who !== "narration") {
      // 容错：AI 可能写了名字或模型 ID
      const byOther = state.cast.find(c => c.name === who || c.modelId === who || c.key.toLowerCase() === who.toLowerCase());
      if (byOther) who = byOther.key;
      else if (state.cast.length === 1) who = state.cast[0].key;
      else who = "narration";
    }
    if (who === "narration") {
      const out = { t: "line", who: "narration", text };
      if (typeof raw.se === "string" && VALID_SE_SET.has(raw.se)) out.se = raw.se;
      return out;
    }
    const castMember = state.cast.find(c => c.key === who);
    const mSet = pickPerModelList(castMember?.modelId, "motions");
    const fSet = pickPerModelList(castMember?.modelId, "facials");
    const out = { t: "line", who, text };
    if (typeof raw.motion === "string" && (mSet ? mSet.has(raw.motion) : VERIFIED_MOTION_NAMES.has(raw.motion))) out.motion = raw.motion;
    if (typeof raw.facial === "string" && (fSet ? fSet.has(raw.facial) : COMMON_FACIAL_SET.has(raw.facial))) out.facial = raw.facial;
    if (typeof raw.tone === "string" && raw.tone.trim()) out.tone = raw.tone.replace(/[()（）]/g, "").trim().slice(0, 36);
    if (typeof raw.se === "string" && VALID_SE_SET.has(raw.se)) out.se = raw.se;
    return out;
  }
  if (raw.t === "choices") {
    if (!Array.isArray(raw.items)) return null;
    const items = raw.items.map(x => String(x || "").trim().slice(0, 40)).filter(Boolean).slice(0, 4);
    if (items.length >= 2) return { t: "choices", items };
    return null;
  }
  return null;
}
