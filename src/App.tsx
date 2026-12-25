import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StoryStudioProvider, useStoryStage, StoryStageView } from "@moesekai/story-editor";
import { storyBackgroundUrl, storyBgmUrl, storySeUrl, SLOT_X, parseStoryScript, serializeStoryScript, compileStoryGraph, createInitialRuntime, advanceRuntime, createStarterStoryFromScript, downloadStoryScript } from "@moesekai/story-core";
import type { StoryRuntimeFrame } from "@moesekai/story-core";
import { EXTRA_SEKAI_PRESETS } from "./sekaiPresets";
import type { StoryStageState, StoryStageActorState, StoryCastMember, StoryDocument } from "@moesekai/story-core";
import { encodeWav16k } from "./audioUtils";
import LinneaRigLayer from "./LinneaRigLayer";
import { ErrorBoundary } from "./ErrorBoundary";

const MAIN_SID = "moesekai_main_dialog";
const ASSET_SITE = "https://storage.exmeaning.com";
const ASSET_LINE = "backup" as const;

const CHAR_NAMES: Record<number, string> = {
  1: "星乃一歌", 2: "天马咲希", 3: "望月穗波", 4: "日野森志步", 5: "花里实乃理", 6: "桐谷遥", 7: "桃井爱莉", 8: "日野森雫",
  9: "小豆泽心羽", 10: "白石杏", 11: "东云彰人", 12: "青柳冬弥", 13: "天马司", 14: "凤笑梦", 15: "草薙宁宁", 16: "神代类",
  17: "宵崎奏", 18: "朝比奈真冬", 19: "东云绘名", 20: "晓山瑞希", 21: "初音未来", 22: "镜音铃", 23: "镜音连",
  24: "巡音流歌", 25: "MEIKO", 26: "KAITO",
};
function isLinneaRigCast(c: { key: string; useMizukiStandIn?: boolean }) {
  return c.key === "linnea" || c.useMizukiStandIn === true;
}
function toOfficialStageState(st: StoryStageState, cast: CastItem[]): StoryStageState {
  const ok = new Set(cast.filter(c => !isLinneaRigCast(c)).map(c => c.key));
  return {
    ...st,
    actors: st.actors.filter(a => ok.has(a.cast)),
    speaking: st.speaking && ok.has(st.speaking) ? st.speaking : null,
  };
}

const SLOTS_ARR = ["farLeft", "left", "center", "right", "farRight"] as const;
const SLOT_SET_BY_COUNT: Record<number, readonly string[]> = {
  1: ["center"], 2: ["left", "right"], 3: ["left", "center", "right"],
  4: ["farLeft", "left", "right", "farRight"], 5: SLOTS_ARR,
};

type CastItem = {
  key: string; modelId: string; name: string; charId: number;
  voiceInstruct: string; persona: string; modelLabel?: string; useMizukiStandIn?: boolean;
};
type PresetItem = {
  id: string; title: string; tag: string; description: string;
  bg: string; bgm: string; place: string; cast: CastItem[]; world: string;
};
type Catalog = {
  presets: PresetItem[]; castPool: any[];
  backgrounds: { id: string; label: string }[];
  bgms: { name: string; title: string; mood: string }[];
};
type Beat = {
  t: "stage" | "line" | "choices";
  bg?: string; bgm?: string; place?: string; se?: string;
  who?: string; text?: string; motion?: string; facial?: string; tone?: string; ttsId?: string;
  items?: string[];
};
type LogItem = { id: number; kind: "player" | "char" | "narration" | "sys"; name?: string; text: string };

function modelLabel(id: string, models: any[]) {
  const m = models.find(x => x.id === id);
  const cn = m?.characterId ? CHAR_NAMES[m.characterId] || `角色${m.characterId}` : "模型";
  const suffix = id.replace(/^v2_\d+[a-z]+_/, "");
  return `${cn} · ${suffix}`;
}

function buildActors(cast: CastItem[], prevActors: StoryStageActorState[] = []): StoryStageActorState[] {
  const slots = SLOT_SET_BY_COUNT[Math.min(5, Math.max(1, cast.length))] || SLOTS_ARR;
  return cast.map((c, i) => {
    const prev = prevActors.find(a => a.cast === c.key);
    const slot = (slots[i] || "center") as any;
    return {
      cast: c.key,
      slot,
      x: prev ? prev.x : (SLOT_X as any)[slot] ?? 0,
      y: 0,
      scale: 1,
      mirror: false,
      motion: prev?.motion ?? null,
      facial: prev?.facial ?? null,
    };
  });
}

export default function App() {


  const coreUrl = useMemo(() => `${window.location.origin}/live2d-viewer/live2dcubismcore.min.js`, []);
  const sourcesFn = useCallback((region: string) => ({ site: ASSET_SITE, region: region as any }), []);
  return (
    <StoryStudioProvider
      locale="zh-CN"
      themeMode="dark"
      assetLine={ASSET_LINE}
      assetSource="backup"
      defaultRegion="jp"
      live2dScriptBase="/live2d-viewer/"
      live2dCoreUrl={coreUrl}
      live2dSources={sourcesFn as any}
      coreConfig={{
        defaultAssetLine: "backup",
        assetDomainMain: ASSET_SITE,
        assetDomainBackup: ASSET_SITE,
        live2dSite: ASSET_SITE,
        masterDataDomainMain: "https://metadata.exmeaning.com",
        masterDataDomainBackup: "https://metadata.exmeaning.com",
        sseWebSite: ASSET_SITE + "/",
      }}
    >
      <Theatre />
    </StoryStudioProvider>
  );
}

function Theatre() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [models, setModels] = useState<any[]>([]);
  const [health, setHealth] = useState<{ ttsOk: boolean; asrOk: boolean; minimaxOk: boolean }>({ ttsOk: false, asrOk: false, minimaxOk: false });
  const ttsServiceOk = health.ttsOk || health.minimaxOk;
  const asrServiceOk = health.asrOk;
  const ttsServiceOkRef = useRef(false);
  const asrServiceOkRef = useRef(false);
  const prevTtsOfflineRef = useRef(false);
  const prevMinimaxFallbackRef = useRef(false);
  const prevAsrOfflineRef = useRef(false);
  const handleTtsPlayErrorRef = useRef<() => void>(() => {});

  const [started, setStarted] = useState(false);
  const [preset, setPreset] = useState<PresetItem | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState("linnea_home");
  const [customPrompt, setCustomPrompt] = useState("");
  const [llmModel, setLlmModel] = useState("seed-lite-7b");

  const [sid, setSid] = useState(MAIN_SID);
  const sidRef = useRef(sid);
  const presetRef = useRef<PresetItem | null>(preset);
  presetRef.current = preset;
  const [cast, setCast] = useState<CastItem[]>([]);
  const castRef = useRef<CastItem[]>(cast);
  castRef.current = cast;

  const [stageState, setStageState] = useState<StoryStageState>({
    background: "bg_e000601", place: "家 · 暖灯客厅", actors: [],
    bgm: { name: "bgm00006", volume: 0.45 },
    dialogue: null, narration: null, telop: null,
    screen: { color: "black", covered: false }, speaking: null,
  });
  const stageRef = useRef(stageState);
  stageRef.current = stageState;

  const [dialogueText, setDialogueText] = useState("");
  const [narrationText, setNarrationText] = useState("");
  const [talkingSpeaker, setTalkingSpeaker] = useState<string | null>(null);
  const [showEndSign, setShowEndSign] = useState(false);

  const [choices, setChoices] = useState<string[]>([]);
  const [turnLoading, setTurnLoading] = useState(false);
  const [isPlayingBeat, setIsPlayingBeat] = useState(false);
  const [statusText, setStatusText] = useState("准备就绪");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<LogItem[]>([]);

  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [readNarration, setReadNarration] = useState(false);
  const [bgmVolume, setBgmVolume] = useState(0.42);
  const [autoAdvance, setAutoAdvance] = useState(false);

  const [inputText, setInputText] = useState("");
  const [micState, setMicState] = useState<"idle" | "recording" | "asr">("idle");
  const [lastHeard, setLastHeard] = useState("");

  const [panel, setPanel] = useState<null | "presets" | "wardrobe" | "history" | "interop">(null);
  const [interopInfo, setInteropInfo] = useState<any>(null);
  const [interopBusy, setInteropBusy] = useState<string>("");
  const [interopMsg, setInteropMsg] = useState<string>("");
  useEffect(() => {
    if (panel !== "interop") return;
    let alive = true;
    const load = () => fetch("/api/interop/status").then(r => r.json()).then(d => { if (alive) setInteropInfo(d); }).catch(() => {});
    load();
    const t = setInterval(load, 10000);
    return () => { alive = false; clearInterval(t); };
  }, [panel]);
  const [modelSearch, setModelSearch] = useState<Record<string, string>>({});

  const beatQueueRef = useRef<Beat[]>([]);
  const playbackGenRef = useRef(0);
  const playbackLoopRunningRef = useRef(false);
  const turnLoadingRef = useRef(false);
  const turnDoneRef = useRef(true);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const skipTypeRef = useRef(false);
  const advanceNowRef = useRef(false);
  const stepIdRef = useRef(0);
  const logIdRef = useRef(1);
  const autoTimerRef = useRef<number | null>(null);

  const voiceRef = useRef(voiceEnabled); voiceRef.current = voiceEnabled;
  ttsServiceOkRef.current = ttsServiceOk; asrServiceOkRef.current = asrServiceOk;
  const readNarrationRef = useRef(readNarration); readNarrationRef.current = readNarration;
  const autoAdvanceRef = useRef(autoAdvance); autoAdvanceRef.current = autoAdvance;
  const bgmVolRef = useRef(bgmVolume); bgmVolRef.current = bgmVolume;
  const llmModelRef = useRef(llmModel); llmModelRef.current = llmModel;
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAudioElRef = useRef<HTMLAudioElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(prev => prev === msg ? "" : prev), 6500);
  }, []);

  const [sekaiMode, setSekaiMode] = useState(false);
  const [sekaiDoc, setSekaiDoc] = useState<StoryDocument>(() => createStarterStoryFromScript("jp", "zh-CN"));
  const [sekaiBgmName, setSekaiBgmName] = useState("");
  const sekaiEnterRef = useRef<(auto?: boolean) => void>(() => {});

  const live2dSources = useMemo(() => ({ site: ASSET_SITE, region: "jp" as const }), []);
  const stage = useStoryStage({
    sources: live2dSources,
    cast: useMemo<StoryCastMember[]>(() => (sekaiMode ? sekaiDoc.cast : cast.filter(c => !isLinneaRigCast(c))).map(c => ({ key: c.key, name: c.name, modelId: c.modelId, characterId: c.characterId || undefined })), [cast, sekaiMode, sekaiDoc]),
    models,
  });

  // 舞台参数变化时应用给 MoeSekai 舞台控制器
  useEffect(() => {
    if (sekaiMode) return;
    stage.apply(toOfficialStageState(stageState, cast), { instant: false }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageState.actors, stageState.background, stageState.bgm.name, stageState.speaking, stage.apply, sekaiMode]);

  // 应用深色主题属性到 md3 容器
  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
  }, []);

  const updateBgmAudio = useCallback(() => {
    const audio = bgmAudioRef.current;
    if (!audio) return;
    const duck = currentAudioRef.current && !currentAudioRef.current.paused ? 0.42 : 1;
    audio.volume = Math.min(1, Math.max(0, bgmVolRef.current * duck));
  }, []);

  // BGM 播放
  useEffect(() => {
    const name = sekaiMode ? sekaiBgmName : stageState.bgm.name;
    const a = bgmAudioRef.current;
    if (!a) return;
    if (!name) { a.pause(); a.removeAttribute("src"); return; }
    const targetSrc = storyBgmUrl(name, "jp", ASSET_LINE);
    if (a.getAttribute("src") !== targetSrc) {
      a.src = targetSrc;
      a.loop = true;
    }
    updateBgmAudio();
    a.play().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageState.bgm.name, sekaiMode, sekaiBgmName]);

  useEffect(() => { updateBgmAudio(); }, [bgmVolume, updateBgmAudio]);

  const playSe = useCallback((se?: string) => {
    if (!se) return;
    try {
      const s = new Audio(storySeUrl(se, "jp", ASSET_LINE));
      s.volume = 0.65;
      s.play().catch(() => {});
    } catch {}
  }, []);

  // 拉取目录、模型和健康检查
  useEffect(() => {
    fetch("/api/session-state?sid=" + encodeURIComponent(MAIN_SID)).then(r => r.json()).then(d => {
      if (Array.isArray(d.uiLog) && d.uiLog.length) {
        setHistory(d.uiLog.slice(-140).map((x: any, i: number) => ({ id: i + 1, kind: x.kind || "char", name: x.name, text: x.text || "" })));
        logIdRef.current = Math.min(999999, d.uiLog.length + 10);
      }
    }).catch(() => {});
    fetch("/api/catalog").then(r => r.json()).then(setCatalog).catch(e => flashNotice("目录加载失败：" + e.message));
    fetch("/api/models").then(r => r.json()).then(setModels).catch(e => flashNotice("模型列表加载失败：" + e.message));
    const checkHealth = () => {
      fetch("/api/health", { signal: AbortSignal.timeout(8500) }).then(r => {
        if (!r.ok) throw new Error("health http " + r.status);
        return r.json();
      }).then(h => {
        setHealth({ ttsOk: Boolean(h?.tts?.ok), asrOk: Boolean(h?.asr?.ok), minimaxOk: Boolean(h?.minimax?.ok) });
      }).catch(() => setHealth({ ttsOk: false, asrOk: false, minimaxOk: false }));
    };
    checkHealth();
    const id = window.setInterval(checkHealth, 15000);
    return () => window.clearInterval(id);
  }, [flashNotice]);

  const pushLog = (item: Omit<LogItem, "id">) => {
    setHistory(prev => [...prev.slice(-399), { ...item, id: logIdRef.current++ }]);
  };

  const stopTtsNow = useCallback(() => {
    const a = currentAudioRef.current;
    if (a) {
      try { a.pause(); } catch {}
      currentAudioRef.current = null;
    }
    setTalkingSpeaker(null);
    stage.setTalking(null);
    updateBgmAudio();
  }, [stage, updateBgmAudio]);

  const stopAllLocal = useCallback(() => {
    playbackGenRef.current++;
    beatQueueRef.current = [];
    skipTypeRef.current = true;
    advanceNowRef.current = true;
    try { abortRef.current?.abort(); } catch {}
    abortRef.current = null;
    turnLoadingRef.current = false;
    turnDoneRef.current = true;
    setTurnLoading(false);
    stopTtsNow();
    setIsPlayingBeat(false);
    setShowEndSign(false);
    if (autoTimerRef.current) { window.clearTimeout(autoTimerRef.current); autoTimerRef.current = null; }
  }, [stopTtsNow]);

  // 供循环内部调用的发送函数引用
  const sendInputRef = useRef<(inputType: string, input: string, extra?: any) => Promise<void>>(async () => {});
  // 配音服务健康联动：Qwen-TTS 离线时莉奈娅自动走 MiniMax 云端兜底；两者都不可用才暂停配音
  useEffect(() => {
    if (ttsServiceOk) {
      if (prevTtsOfflineRef.current) {
        prevTtsOfflineRef.current = false;
        flashNotice("配音服务已恢复，可以继续听角色说话了");
      }
      if (!health.ttsOk && health.minimaxOk) {
        if (!prevMinimaxFallbackRef.current) {
          prevMinimaxFallbackRef.current = true;
          flashNotice("本地 Qwen-TTS 连不上（可能在跑模型），莉奈娅已自动切到 MiniMax 2.8 Turbo 云端配音（Lily 音色）");
        }
        setStatusText("本地 TTS 离线 · 莉奈娅云端配音中（MiniMax Lily）");
      } else if (health.ttsOk && prevMinimaxFallbackRef.current) {
        prevMinimaxFallbackRef.current = false;
        flashNotice("本地 Qwen-TTS 已恢复，莉奈娅已切回原声通道");
      }
      return;
    }
    prevMinimaxFallbackRef.current = false;
    try {
      const cur = currentAudioRef.current;
      if (cur) { try { cur.pause(); } catch {} currentAudioRef.current = null; }
      ttsAudioElRef.current?.pause();
      setTalkingSpeaker(null);
      stage.setTalking(null);
    } catch {}

    if (!prevTtsOfflineRef.current) {
      prevTtsOfflineRef.current = true;
      flashNotice("配音服务暂时连不上（本地 TTS 离线且云端兜底不可用），已暂停语音合成，文字剧情照常");
      setStatusText("配音服务离线 · 纯文字模式（可打字或点选项推进）");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsServiceOk, health.ttsOk, health.minimaxOk]);

  // ASR（语音输入）独立提示：只影响麦克风，不影响配音播放
  useEffect(() => {
    if (asrServiceOk) {
      if (prevAsrOfflineRef.current) {
        prevAsrOfflineRef.current = false;
        flashNotice("语音识别已恢复，麦克风说话可以继续用了");
      }
      return;
    }
    if (!prevAsrOfflineRef.current) {
      prevAsrOfflineRef.current = true;
      flashNotice("语音识别服务暂时连不上（可能在跑模型），语音输入暂不可用；打字推进和角色配音照常");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asrServiceOk]);

  const sleepCancellable = (ms: number, gen: number) =>
    new Promise<void>((resolve) => {
      const start = Date.now();
      const tick = () => {
        if (playbackGenRef.current !== gen || advanceNowRef.current) { resolve(); return; }
        if (Date.now() - start >= ms) { resolve(); return; }
        window.setTimeout(tick, 40);
      };
      tick();
    });

  const playAudioBeat = useCallback((audioUrl: string, who: string | null, gen: number) => {
    return new Promise<void>((resolve) => {
      const audio = ttsAudioElRef.current || (ttsAudioElRef.current = new Audio());
      audio.src = audioUrl;
      currentAudioRef.current = audio;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try { audio.onplaying = null; audio.onended = null; audio.onerror = null; audio.onpause = null; } catch {}
        if (currentAudioRef.current === audio) currentAudioRef.current = null;
        stage.setTalking(null);
        setTalkingSpeaker(null);
        updateBgmAudio();
        resolve();
      };
      audio.onplaying = () => {
        if (playbackGenRef.current !== gen) { try { audio.pause(); } catch {} return; }
        if (who) { stage.setTalking(who && castRef.current.some(c => c.key === who && !isLinneaRigCast(c)) ? who : null); setTalkingSpeaker(who); }
        updateBgmAudio();
      };
      audio.onended = () => finish();
      audio.onerror = () => { handleTtsPlayErrorRef.current(); finish(); };
      audio.onpause = () => { stage.setTalking(null); };
      audio.play().catch(() => {
        // 浏览器首次自动播放策略拦截时，静默降级为文字节奏
        setStatusText("浏览器暂缓自动播放，已转为文字节奏"); finish();
      });
      const checkCancel = () => {
        if (settled) return;
        if (playbackGenRef.current !== gen || advanceNowRef.current) {
          try { audio.pause(); } catch {}
          finish();
          return;
        }
        window.setTimeout(checkCancel, 120);
      };
      window.setTimeout(checkCancel, 150);
    });
  }, [stage, updateBgmAudio]);

  const playBeat = useCallback(async (beat: Beat, gen: number) => {
    if (beat.se) playSe(beat.se);
    if (beat.t === "stage") {
      setStatusText("场景转换中…");
      setStageState(prev => ({
        ...prev,
        background: beat.bg !== undefined ? beat.bg : prev.background,
        place: beat.place !== undefined ? beat.place : prev.place,
        bgm: beat.bgm ? { name: beat.bgm, volume: prev.bgm.volume } : prev.bgm,
      }));
      await sleepCancellable(350, gen);
      return;
    }
    if (beat.t !== "line" || !beat.text) return;

    setIsPlayingBeat(true);
    advanceNowRef.current = false;
    skipTypeRef.current = false;
    const text = beat.text;
    const isNarr = beat.who === "narration";
    const member = castRef.current.find(c => c.key === beat.who);
    stepIdRef.current += 1;
    const stepId = "st_" + stepIdRef.current;

    if (isNarr) {
      setStageState(prev => ({ ...prev, dialogue: null, narration: { stepId, body: "" }, speaking: null }));
      setDialogueText("");
      setNarrationText("");
      pushLog({ kind: "narration", text });
    } else {
      setNarrationText("");
      setStageState(prev => {
        const actors = prev.actors.map(a => {
          if (a.cast !== beat.who) return a;
          return {
            ...a,
            motion: beat.motion || a.motion,
            facial: beat.facial || a.facial,
          };
        });
        return {
          ...prev,
          actors,
          narration: null,
          speaking: beat.who || null,
          dialogue: { stepId, cast: beat.who || null, speaker: member?.name || beat.who || "", body: text },
        };
      });
      setDialogueText("");
      pushLog({ kind: "char", name: member?.name || beat.who, text });
    }

    const useAudio = voiceRef.current && ttsServiceOkRef.current && Boolean(beat.ttsId) && (!isNarr || readNarrationRef.current);
    const perTickMs = isNarr ? 24 : 24;
    const charsPerTick = 2;

    // 打字机 + 音频并发
    let typeIdx = 0;
    const typePromise = new Promise<void>((resolve) => {
      const step = () => {
        if (playbackGenRef.current !== gen) { resolve(); return; }
        if (skipTypeRef.current) {
          if (isNarr) setNarrationText(text); else setDialogueText(text);
          resolve();
          return;
        }
        typeIdx = Math.min(text.length, typeIdx + charsPerTick);
        if (isNarr) setNarrationText(text.slice(0, typeIdx)); else setDialogueText(text.slice(0, typeIdx));
        if (typeIdx >= text.length) { setShowEndSign(!useAudio); resolve(); return; }
        window.setTimeout(step, perTickMs);
      };
      window.setTimeout(step, 60);
    });

    if (useAudio && beat.ttsId) {
      setStatusText("语音准备中…");
      const audioPromise = playAudioBeat(`/api/tts/${beat.ttsId}.wav`, isNarr ? null : (beat.who || null), gen);
      // 状态提示在语音真正开始播放后由音频时长接管
      const statusTimer = window.setTimeout(() => {
        if (playbackGenRef.current === gen) setStatusText(isNarr ? "旁白播放中…" : `${member?.name || "角色"} 说话中…`);
      }, 1800);
      await Promise.all([typePromise, audioPromise]);
      window.clearTimeout(statusTimer);
    } else {
      await typePromise;
      if (playbackGenRef.current === gen) {
        setShowEndSign(true);
        setStatusText("点击舞台继续…");
        const holdMs = Math.min(9000, Math.max(900, text.length * 85));
        await sleepCancellable(holdMs, gen);
      }
    }
    if (playbackGenRef.current === gen) {
      setShowEndSign(false);
      setIsPlayingBeat(false);
      setTalkingSpeaker(null);
      stage.setTalking(null);
      setStageState(prev => ({ ...prev, speaking: null }));
    }
  }, [playAudioBeat, playSe, stage]);

  const ensurePlaybackLoop = useCallback(() => {
    if (playbackLoopRunningRef.current) return;
    playbackLoopRunningRef.current = true;
    const gen = playbackGenRef.current;
    (async () => {
      try {
        while (playbackGenRef.current === gen) {
          const next = beatQueueRef.current.shift();
          if (!next) break;
          await playBeat(next, gen);
        }
      } finally {
        playbackLoopRunningRef.current = false;
        if (playbackGenRef.current === gen) {
          setIsPlayingBeat(false);
          setShowEndSign(false);
          if (!turnLoadingRef.current) setStatusText("轮到你了：点选项、打字或按麦克风说话");
          if (!turnLoadingRef.current && turnDoneRef.current && autoAdvanceRef.current) {
            autoTimerRef.current = window.setTimeout(() => {
              if (autoAdvanceRef.current && !turnLoadingRef.current && beatQueueRef.current.length === 0) {
                sendInputRef.current("auto", "");
              }
            }, 900);
          }
        }
      }
    })();
  }, [playBeat]);

  // 当流式请求结束但播放队列还没空时，播完后自动收尾
  useEffect(() => {
    if (!turnLoading && beatQueueRef.current.length === 0 && !playbackLoopRunningRef.current && autoAdvanceRef.current && started) {
      // 已在 ensurePlaybackLoop finally 处理，此处兜底空闲态
    }
  }, [turnLoading, started]);

  const sendPlayerInput = useCallback(async (inputType: string, input: string, extra: any = {}) => {
    const curPreset = presetRef.current;
    const curSid = sidRef.current;
    if (!curPreset) return;
    if (micState === "recording") return;

    // 打断当前本地播放与服务器生成
    stopAllLocal();
    try {
      await fetch("/api/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sid: curSid }),
      });
    } catch {}

    if (inputType !== "start" && inputType !== "auto" && input) {
      pushLog({ kind: "player", name: "玩家", text: input });
    }
    setChoices([]);
    setTurnLoading(true);
    turnLoadingRef.current = true;
    turnDoneRef.current = false;
    setStatusText("豆包正在构思剧情…");
    advanceNowRef.current = false;

    const controller = new AbortController();
    abortRef.current = controller;
    const gen = playbackGenRef.current;

    try {
      const resp = await fetch("/api/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sid: curSid,
          presetId: curPreset.id,
          model: llmModelRef.current,
          effort: "low",
          cast: extra.overrideCast || castRef.current,
          setting: curPreset.id === "custom" ? customPrompt : undefined,
          bgOverride: stageRef.current.background,
          bgmOverride: stageRef.current.bgm.name,
          inputType,
          input,
          asrEmotion: extra.asrEmotion,
          asrEvents: extra.asrEvents,
          voice: voiceRef.current && ttsServiceOkRef.current,
          readNarration: readNarrationRef.current && ttsServiceOkRef.current,
          reset: false,
          hardReset: Boolean(extra.hardReset),
        }),
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`后端返回 ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (playbackGenRef.current !== gen) { try { reader.cancel(); } catch {} break; }
        buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let sep: number;
        while ((sep = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          const lines = block.split("\n");
          let ev = "message", dataStr = "";
          for (const l of lines) {
            if (l.startsWith("event:")) ev = l.slice(6).trim();
            else if (l.startsWith("data:")) dataStr += l.slice(5).trim();
          }
          if (!dataStr) continue;
          let data: any;
          try { data = JSON.parse(dataStr); } catch { continue; }
          if (ev === "beat" && data.beat) {
            const b: Beat = data.beat;
            if (b.t === "choices" && Array.isArray(b.items)) {
              setChoices(b.items);
            } else {
              beatQueueRef.current.push(b);
              ensurePlaybackLoop();
            }
          } else if (ev === "done") {
            turnDoneRef.current = true;
            if (Array.isArray(data.choices) && data.choices.length) setChoices(data.choices);
          } else if (ev === "error") {
            flashNotice(data.message || "生成出错");
            setStatusText("出错了，可以再试一次");
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== "AbortError" && playbackGenRef.current === gen) {
        flashNotice("请求异常：" + (err?.message || String(err)));
        setStatusText("网络或服务异常");
      }
    } finally {
      if (playbackGenRef.current === gen) {
        turnLoadingRef.current = false;
        turnDoneRef.current = true;
        setTurnLoading(false);
        if (beatQueueRef.current.length === 0 && !playbackLoopRunningRef.current) {
          setStatusText("轮到你了：点选项、打字或按麦克风说话");
          if (autoAdvanceRef.current) {
            autoTimerRef.current = window.setTimeout(() => {
              if (autoAdvanceRef.current && !turnLoadingRef.current && beatQueueRef.current.length === 0) {
                sendInputRef.current("auto", "");
              }
            }, 900);
          }
        }
      }
    }
  }, [preset, sid, micState, customPrompt, stopAllLocal, ensurePlaybackLoop, flashNotice]);
  sendInputRef.current = sendPlayerInput;

  const startPreset = (p: PresetItem) => {
    stopAllLocal();
    const nextCast = p.cast.map(c => ({ ...c }));
    presetRef.current = p;
    setPreset(p);
    setCast(nextCast);
    const bg = p.bg, bgm = p.bgm;
    setStageState(prev => ({
      ...prev,
      background: bg, place: p.place, bgm: { name: bgm, volume: prev.bgm.volume },
      actors: buildActors(nextCast, []), dialogue: null, narration: null, speaking: null,
    }));
    setChoices([]);
    // 每次开演都在同一个对话里接着聊：保留历史记录，仅加一条分隔提示
    pushLog({ kind: "sys", name: "", text: `—— 继续开演「${p.title}」 · 同一对话接着聊 ——` });
    setDialogueText("");
    setNarrationText("");
    const sameSid = sidRef.current || MAIN_SID;
    sidRef.current = sameSid;
    setSid(sameSid);
    setStarted(true);
    setPanel(null);
    window.setTimeout(() => {
      castRef.current = nextCast;
      sendInputRef.current("start", customPrompt || "", { overrideCast: nextCast });
    }, 80);
  };

  // 修正 sendInput 里 castRef 同步问题：确保每次调用使用最新 cast
  // （castRef.current 已在渲染时同步，上面 setTimeout 里显式赋值保证立即生效）

  // 语音录制（16k WAV -> /api/asr）
  const micChunksRef = useRef<Float32Array[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);

  // 音频服务掉线时强制停止并丢弃当前录音，不发送到 ASR
  useEffect(() => {
    if (asrServiceOk || micState === "idle") return;
    try { processorRef.current?.disconnect(); } catch {}
    try { streamRef.current?.getTracks().forEach(t => t.stop()); } catch {}
    try { audioCtxRef.current?.close(); } catch {}
    processorRef.current = null; streamRef.current = null; audioCtxRef.current = null;
    setMicState("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asrServiceOk, micState]);

  const startMic = async () => {
    if (micState !== "idle") return;
    if (!asrServiceOkRef.current) {
      flashNotice("语音识别服务还没连上，语音输入暂时不可用，可以直接打字或点选项哦");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      micChunksRef.current = [];
      proc.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        micChunksRef.current.push(new Float32Array(data));
      };
      src.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);
      streamRef.current = stream;
      audioCtxRef.current = ctx;
      processorRef.current = proc;
      setMicState("recording");
      setStatusText("正在听你说…说完点「结束并发送」");
    } catch (e: any) {
      flashNotice("无法打开麦克风：" + (e?.message || String(e)) + "（请确认浏览器允许麦克风权限）");
    }
  };

  const stopMic = async () => {
    if (micState !== "recording") return;
    const ctx = audioCtxRef.current;
    const rate = ctx?.sampleRate || 48000;
    const chunks = micChunksRef.current;
    try { processorRef.current?.disconnect(); } catch {}
    try { streamRef.current?.getTracks().forEach(t => t.stop()); } catch {}
    try { await ctx?.close(); } catch {}
    processorRef.current = null; streamRef.current = null; audioCtxRef.current = null;

    setMicState("asr");
    setStatusText("SenseVoice 正在识别…");
    try {
      if (!asrServiceOkRef.current) {
        flashNotice("语音识别服务已断开，本次语音未发送，可直接打字");
        setStatusText("音频服务离线 · 可打字输入");
        return;
      }
      const blob = encodeWav16k(chunks, rate);
      const r = await fetch("/api/asr", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: blob });
      if (!r.ok) throw new Error("ASR HTTP " + r.status);
      const data = await r.json();
      const text = String(data.text || "").trim();
      if (!text) {
        flashNotice("没听清你说什么，靠近麦克风再试一次吧");
        setStatusText("没听清，可以打字或重说一次");
      } else {
        const emo = data.emotion && data.emotion !== "平静" ? `（语气：${data.emotion}）` : "";
        setLastHeard(text + emo);
        setInputText("");
        setStatusText(`听到你说：${text}`);
        await sendPlayerInput("voice", text, { asrEmotion: data.emotion, asrEvents: (data.events || []).join("/") });
      }
    } catch (e: any) {
      flashNotice("语音识别失败：" + (e?.message || String(e)));
      setStatusText("ASR 异常，可打字输入");
    } finally {
      setMicState("idle");
    }
  };

  const handleStageClick = () => {
    if (sekaiMode) { sekaiNext(); return; }
    if (isPlayingBeat) {
      if (!skipTypeRef.current) {
        skipTypeRef.current = true;
      } else {
        advanceNowRef.current = true;
        stopTtsNow();
      }
    }
  };

  // ================= 世界计划模式（MoeSekai story-core 官方 .msk VM） =================
  const [sekaiProgram, setSekaiProgram] = useState(() => compileStoryGraph(sekaiDoc));
  const [sekaiFrame, setSekaiFrame] = useState<StoryRuntimeFrame | null>(null);
  const [sekaiStack, setSekaiStack] = useState<StoryRuntimeFrame[]>([]);
  const [sekaiAuto, setSekaiAuto] = useState(true);
  const [sekaiSpeed, setSekaiSpeed] = useState(1);
  const [sekaiPanel, setSekaiPanel] = useState<null | "scripts" | "source">(null);
  const [sekaiImportBusy, setSekaiImportBusy] = useState(false);

  const sekaiMskSource = useMemo(() => {
    try { return serializeStoryScript(sekaiDoc); } catch { return "// 无法序列化当前剧本"; }
  }, [sekaiDoc]);

  useEffect(() => {
    if (!sekaiMode || !sekaiFrame) return;
    setSekaiBgmName(sekaiFrame.stage.bgm?.name || "");
    const castKeys = new Set(sekaiDoc.cast.map(c => c.key));
    const filtered: StoryStageState = {
      ...sekaiFrame.stage,
      actors: sekaiFrame.stage.actors.filter(a => castKeys.has(a.cast)),
      speaking: sekaiFrame.stage.speaking && castKeys.has(sekaiFrame.stage.speaking) ? sekaiFrame.stage.speaking : null,
    };
    stage.apply(filtered, { instant: false }).catch(() => {});
  }, [sekaiMode, sekaiFrame, sekaiDoc, stage.apply]);

  function sekaiNext(choiceId?: string) {
    if (!sekaiFrame) return;
    if (sekaiFrame.stoppedReason === "end" || sekaiFrame.stoppedReason === "loop" || sekaiFrame.stoppedReason === "disconnected") return;
    if (sekaiFrame.stoppedReason === "choice" && !choiceId) return;
    const nf = advanceRuntime(sekaiProgram, sekaiFrame, choiceId);
    setSekaiStack(prev => [...prev.slice(-199), sekaiFrame]);
    setSekaiFrame(nf);
    const node: any = (sekaiDoc.nodes as any)[nf.nodeId || ""];
    const beat: any = node?.beats?.find((b: any) => b.id === nf.beatId);
    if (beat?.se) playSe(beat.se);
  }

  function sekaiPrev() {
    if (!sekaiStack.length) return;
    const prev = sekaiStack[sekaiStack.length - 1];
    setSekaiStack(s => s.slice(0, -1));
    setSekaiFrame(prev);
  }

  function enterSekaiMode(auto = true, docOverride?: StoryDocument) {
    const doc = docOverride || sekaiDoc;
    const prog = compileStoryGraph(doc);
    stopAllLocal();
    try { fetch("/api/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid }) }); } catch {}
    setPanel(null);
    setSekaiDoc(doc);
    setSekaiProgram(prog);
    setSekaiStack([]);
    setSekaiFrame(createInitialRuntime(prog));
    setSekaiAuto(auto);
    setSekaiMode(true);
    setSekaiPanel(null);
    setStatusText("世界计划模式 · 标准 .msk 剧本虚拟机演出中");
  }

  function exitSekaiMode() {
    setSekaiAuto(false);
    setSekaiMode(false);
    setSekaiPanel(null);
    setStatusText("已返回 AI 自由剧场，之前的对话与上下文还在");
    flashNotice("已切回 AI 自由剧场，随时可以再进世界计划");
  }

  sekaiEnterRef.current = (auto = true) => enterSekaiMode(auto);

  useEffect(() => {
    const qs = new URLSearchParams(window.location.search);
    if (qs.get("mode") === "sekai") {
      window.setTimeout(() => sekaiEnterRef.current(qs.get("autoplay") !== "0"), 300);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!sekaiMode || !sekaiAuto || !sekaiFrame) return;
    if (sekaiFrame.stoppedReason !== "blocking") return;
    const txt = sekaiFrame.stage.dialogue?.body || sekaiFrame.stage.narration?.body || sekaiFrame.stage.telop?.body || "";
    const ms = Math.min(6800, Math.max(2500, txt.length * 100)) / sekaiSpeed;
    const t = window.setTimeout(() => sekaiNext(), ms);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sekaiMode, sekaiAuto, sekaiFrame, sekaiSpeed]);

  function loadSekaiPresetById(id: string) {
    const item = EXTRA_SEKAI_PRESETS.find(x => x.id === id);
    if (!item) return;
    let d: StoryDocument | null = null;
    if (item.starter) {
      d = createStarterStoryFromScript("jp", "zh-CN");
    } else if (item.msk) {
      const pr = parseStoryScript(item.msk);
      if (!pr.ok || !pr.doc) { flashNotice("该剧本解析失败，未载入"); return; }
      d = pr.doc;
    }
    if (d) {
      enterSekaiMode(true, d);
      flashNotice("已载入剧本《" + d.meta.title + "》");
    }
  }

  async function importAiSessionToSekai() {
    setSekaiImportBusy(true);
    try {
      const r = await fetch("/api/export-msk?sid=" + encodeURIComponent(sid));
      const txt = await r.text();
      if (!r.ok) throw new Error("当前 AI 会话还没有可导出的剧本内容");
      const pr = parseStoryScript(txt);
      if (!pr.ok || !pr.doc) throw new Error("导出的 .msk 解析未通过");
      enterSekaiMode(true, pr.doc);
      flashNotice("已把当前 AI 自由对话转成标准 .msk，在世界计划模式回放！");
    } catch (e: any) {
      flashNotice(e?.message || String(e));
    } finally {
      setSekaiImportBusy(false);
    }
  }

  const sekaiCurNode: any = sekaiFrame?.nodeId ? (sekaiDoc.nodes as any)[sekaiFrame.nodeId] : null;


  const interrupt = async () => {
    stopAllLocal();
    try { await fetch("/api/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid }) }); } catch {}
    setStatusText("已打断，你可以接着说话或选选项");
  };

  const exportMsk = () => {
    window.open(`/api/export-msk?sid=${encodeURIComponent(sid)}`, "_blank");
  };

  const docForStage = useMemo<StoryDocument>(() => {
    if (sekaiMode) return sekaiDoc;
    return {
    schema: "moesekai-story/2",
    id: "ai-live-stage",
    region: "jp",
    meta: { title: preset?.title || "AI Galgame", summary: "", author: "MoeSekai AI Galgame" },
    cast: cast.filter(c => !isLinneaRigCast(c)).map(c => ({ key: c.key, name: c.name, modelId: c.modelId, characterId: c.charId || undefined })),
    variables: [],
    startNodeId: "start",
    nodes: {},
    edges: [],
    };
  }, [preset, cast, sekaiMode, sekaiDoc]);

  const displayStageState = useMemo<StoryStageState>(() => {
    if (sekaiMode && sekaiFrame) return { ...sekaiFrame.stage };
    const off = toOfficialStageState(stageState, cast);
    return {
      ...off,
      narration: off.narration ? { ...off.narration, body: narrationText } : null,
      speaking: (talkingSpeaker && off.actors.some(a => a.cast === talkingSpeaker)) ? talkingSpeaker : off.speaking,
    };
  }, [stageState, cast, narrationText, talkingSpeaker, sekaiMode, sekaiFrame]);

  const updateCastMember = (key: string, patch: Partial<CastItem>) => {
    setCast(prev => {
      const next = prev.map(c => c.key === key ? { ...c, ...patch } : c);
      setStageState(st => ({ ...st, actors: buildActors(next, st.actors) }));
      return next;
    });
  };

  const addCastFromPool = (poolKey: string) => {
    if (!catalog || cast.length >= 5) return;
    const p = catalog.castPool.find((x: any) => x.key === poolKey);
    if (!p) return;
    const baseKey = `c_${p.key}_${Math.floor(Math.random() * 999)}`;
    const item: CastItem = {
      key: baseKey, modelId: p.modelId, name: p.name, charId: p.charId || 0,
      voiceInstruct: p.voiceInstruct || "", persona: p.persona || "",
    };
    setCast(prev => {
      const next = [...prev, item];
      setStageState(st => ({ ...st, actors: buildActors(next, st.actors) }));
      return next;
    });
  };

  const removeCast = (key: string) => {
    if (cast.length <= 1) { flashNotice("舞台上至少要留一位角色哦"); return; }
    setCast(prev => {
      const next = prev.filter(c => c.key !== key);
      setStageState(st => ({ ...st, actors: buildActors(next, st.actors) }));
      return next;
    });
  };

  const filteredModelsFor = (key: string) => {
    const q = (modelSearch[key] || "").trim().toLowerCase();
    if (!q) return models.slice(0, 60);
    const matched = models.filter(m =>
      m.id.toLowerCase().includes(q) ||
      (CHAR_NAMES[m.characterId] || "").includes(q)
    );
    return matched.slice(0, 80);
  };

  const linneaCastItem = cast.find(isLinneaRigCast) || null;
  const linneaActor = linneaCastItem ? stageState.actors.find(a => a.cast === linneaCastItem.key) : null;
  const linneaTalking = Boolean(linneaCastItem && (talkingSpeaker === linneaCastItem.key || (stageState.speaking === linneaCastItem.key && isPlayingBeat)));
  const officialLiveCount = cast.filter(c => !isLinneaRigCast(c)).length;
  const underlayBgUrl = useMemo(() => {
    try {
      const bg = stageState.background;
      return bg && typeof bg === "string" ? storyBackgroundUrl(bg, "jp", ASSET_LINE) : null;
    } catch { return null; }
  }, [stageState.background]);

  const canShowChoices = started && choices.length > 0 && panel === null && !startedChoiceHidden();

  function startedChoiceHidden() {
    // 剧场弹窗打开时不遮挡
    return panel !== null;
  }

  return (
    <div className="sf-app fixed inset-0 w-screen h-screen overflow-hidden select-none">
      {/* 顶栏 */}
      <header className="sf-top-hud fixed top-3.5 left-4 right-4 z-30 flex items-start justify-between gap-3 pointer-events-none">
        <div className="sf-float-bar pointer-events-auto flex items-center gap-3 min-w-0 rounded-full pl-2 pr-5 py-1.5">
          <div className="sf-logo-badge w-10 h-10 rounded-full flex items-center justify-center text-white text-lg shrink-0">✦</div>
          <div className="min-w-0">
            <div className="sf-brand-title text-sm tracking-wide flex items-center gap-2">
              MoeSekai · {sekaiMode ? "世界计划" : "浮空剧场"}
              {(sekaiMode ? sekaiDoc.meta.title : preset?.title) && <span className="sf-brand-sub text-xs hidden sm:inline">「{sekaiMode ? sekaiDoc.meta.title : preset?.title}」</span>}
            </div>
            <div className="sf-brand-desc text-[11px] truncate">
              MoeSekai story-core + Live2D WebGPU · 豆包 CLI (ACP) 实时编剧 · ASR/TTS 语音链路
            </div>
          </div>
        </div>

        <div className="sf-float-bar pointer-events-auto flex items-center gap-2 flex-wrap justify-end rounded-full px-3 py-1.5">
          <span className={`px-2 py-1 rounded-full text-[11px] border ${health.asrOk ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" : "border-amber-500/40 bg-amber-500/10 text-amber-200"}`}>
            ASR {health.asrOk ? "在线" : "离线"}
          </span>
          <span
            title={!health.ttsOk && health.minimaxOk ? "本地 Qwen-TTS 离线，莉奈娅自动使用 MiniMax speech-2.8-turbo（Lily 音色）" : undefined}
            className={`px-2 py-1 rounded-full text-[11px] border ${health.ttsOk ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" : (health.minimaxOk ? "border-sky-400/50 bg-sky-500/15 text-sky-200" : "border-amber-500/40 bg-amber-500/10 text-amber-200")}`}
          >
            {health.ttsOk ? "TTS 在线" : (health.minimaxOk ? "TTS 莉奈娅云端兜底" : "TTS 离线")}
          </span>
          <span
            title={stage.phase.kind === "unavailable" ? stage.phase.message : stage.problems && Object.keys(stage.problems).length ? JSON.stringify(stage.problems) : undefined}
            className={`sf-chip-live2d px-2 py-1 rounded-full text-[11px] border ${stage.phase.kind === "ready" ? "border-cyan-400/40 bg-cyan-400/10 text-cyan-200" : "border-slate-500/40 bg-slate-500/10 text-slate-300"}`}
          >
            Live2D {stage.phase.kind === "ready" ? (stage.loadingActors > 0 ? `模型加载中(${stage.loadingActors})` : "WebGPU 就绪") : ({ idle: "待机", loading: "舞台加载中", unavailable: "WebGPU 不可用", recovering: "恢复中" } as Record<string, string>)[stage.phase.kind] || stage.phase.kind}
          </span>

          <button
            onClick={() => sekaiMode ? exitSekaiMode() : enterSekaiMode(true)}
            data-testid="sekai-mode-toggle"
            className={`px-4 py-1.5 text-xs rounded-full font-bold border transition shadow-lg ${sekaiMode ? "bg-cyan-400/25 border-cyan-300/70 text-cyan-50 hover:bg-cyan-400/35" : "bg-gradient-to-r from-pink-500 to-cyan-300 border-white/60 text-slate-950 hover:brightness-110"}`}
            title="在 AI 自由剧场与世界计划标准 .msk 剧本演出模式之间一键切换"
          >
            {sekaiMode ? "↩ 返回 AI 剧场" : "✦ 切换到世界计划"}
          </button>
          {!sekaiMode && (<>
          <button className="sf-pill-btn px-3.5 py-1.5 text-xs" onClick={() => setPanel(panel === "presets" ? null : "presets")}>换剧场</button>
          <button className="sf-pill-btn px-3.5 py-1.5 text-xs" onClick={() => setPanel(panel === "wardrobe" ? null : "wardrobe")}>换装 / 布景</button>
          <button className="sf-pill-btn px-3.5 py-1.5 text-xs" onClick={() => setPanel(panel === "history" ? null : "history")}>记录</button>
          <button className="sf-pill-btn px-3.5 py-1.5 text-xs" onClick={() => setPanel(panel === "interop" ? null : "interop")} title="与小豆会话双向共享记忆">互通</button>
          <button className="sf-pill-btn px-3.5 py-1.5 text-xs" onClick={exportMsk} title="导出为标准 MoeSekai .msk 剧本">导出 .msk</button>
          </>)}
        </div>
      </header>

      {/* 舞台区 */}
      <main className="sf-stage-main fixed inset-0 w-screen h-screen overflow-hidden">
        <div className="sf-stage-shell relative w-full h-full">
          <div className="sf-stage-inner relative w-full h-full overflow-hidden cursor-pointer bg-[#162338]" onClick={() => { if (sekaiMode) sekaiNext(); else handleStageClick(); }}>
            {/* 常驻兜底背景：切背景淡入淡出或新背景加载失败时托底，绝不留空屏 */}
            {underlayBgUrl && (
              <img
                src={underlayBgUrl}
                alt=""
                draggable={false}
                className="pointer-events-none absolute inset-0 z-0 w-full h-full object-cover"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
              />
            )}
            <ErrorBoundary scope="stage" key={"stage-eb-" + String(stageState.background || "none")}>
            <StoryStageView
              doc={docForStage}
              state={displayStageState}
              line={ASSET_LINE}
              hostRef={stage.hostRef}
              phase={stage.phase}
              problems={stage.problems}
              loadingActors={stage.loadingActors}
              loadProgress={stage.loadProgress}
              onRetry={stage.retry}
              uiKit={null}
              uiHidden={false}
              dialogueText={sekaiMode ? (sekaiFrame?.stage?.dialogue?.body ?? "") : (stageState.narration ? undefined : String(dialogueText ?? ""))}
              autoPlay={!sekaiMode && autoAdvance}
              showEndSign={sekaiMode ? false : (showEndSign && !stageState.narration)}
              choice={null}
              choiceInteractive={false}
              showMenuButton={false}
              compactStatus
            />
            </ErrorBoundary>

            {linneaCastItem && started && !sekaiMode && (
              <LinneaRigLayer
                key={linneaCastItem.key}
                facial={linneaActor?.facial}
                motion={linneaActor?.motion}
                talking={linneaTalking}
                audioGetter={() => ttsAudioElRef.current}
                centerX={officialLiveCount === 0 ? 0.5 : 0.34}
                bottomAnchor={window.innerHeight < 560 && window.innerWidth > window.innerHeight ? 2.04 : 0.95}
                scale={window.innerHeight < 560 && window.innerWidth > window.innerHeight ? 1.95 : 0.96}
              />
            )}

            {/* 自定义分支选项浮层 */}
            {!sekaiMode && started && choices.length > 0 && panel === null && (
              <div
                className="sf-choice-layer absolute left-1/2 -translate-x-1/2 bottom-[33.5%] w-[min(780px,72vw)] flex flex-col gap-2 z-20 items-center"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="sf-choice-hint rounded-full px-4 py-1 text-[11px] mb-1">✦ 选择回应 · 也可直接打字或语音自由回答 ✦</div>
                {choices.map((opt, i) => (
                  <button
                    key={i}
                    onClick={() => sendPlayerInput("choice", opt)}
                    className="choice-btn sf-choice-btn text-left px-5 py-2.5 text-[15px] leading-snug w-full flex items-center"
                  >
                    <span className="sf-choice-num mr-3 inline-flex items-center justify-center w-6 h-6 rounded-full text-xs shrink-0">{i + 1}</span>{String(opt ?? "")}
                  </button>
                ))}
              </div>
            )}

            {/* 语音输入时顶部状态浮标 */}
            {micState !== "idle" && (
              <div className="sf-mic-pill absolute top-[80px] left-1/2 -translate-x-1/2 z-20 rounded-full px-5 py-2 text-sm flex items-center gap-2.5" onClick={(e) => e.stopPropagation()}>
                <span className={`w-2.5 h-2.5 rounded-full ${micState === "recording" ? "bg-red-400 animate-ping" : "bg-cyan-300 animate-pulse"}`} />
                {micState === "recording" ? "正在录音…再点下方麦克风结束" : "SenseVoice 识别中…"}
              </div>
            )}
          </div>
        </div>
      </main>


      {/* 世界计划模式：分支选项 */}
      {sekaiMode && sekaiFrame?.stoppedReason === "choice" && sekaiFrame.pendingChoice && (
        <div className="absolute left-1/2 -translate-x-1/2 bottom-[32%] left-[54%] w-[min(700px,46vw)] flex flex-col gap-2 z-30 items-center" onClick={(e) => e.stopPropagation()}>
          <div className="sf-choice-hint rounded-full px-4 py-1 text-xs mb-1">✦ 世界计划分支选项 · 点击选项改变剧情走向 ✦</div>
          {sekaiFrame.pendingChoice.options.map((opt, i) => (
            <button key={opt.id} onClick={() => sekaiNext(opt.id)} disabled={!opt.available} className="choice-btn sf-choice-btn text-left px-5 py-2.5 text-[15px] leading-snug w-full flex items-center disabled:opacity-40">
              <span className="sf-choice-num mr-3 inline-flex items-center justify-center w-6 h-6 rounded-full text-xs shrink-0">{i + 1}</span>{String(opt.text)}
            </button>
          ))}
        </div>
      )}

      {/* 世界计划模式：结局卡 */}
      {sekaiMode && sekaiFrame?.ending && (
        <div className="fixed inset-0 z-30 flex items-center justify-center pointer-events-none px-4" onClick={e => e.stopPropagation()}>
          <div className="glass-panel sf-modal-card rounded-3xl px-10 py-8 max-w-xl text-center pointer-events-auto shadow-2xl">
            <div className="text-xs tracking-widest text-cyan-300 mb-3">STORY END · 世界计划模式</div>
            <div className="text-2xl font-bold text-white mb-2">{sekaiFrame.ending.title}</div>
            {sekaiFrame.ending.subtitle && <div className="text-sm text-slate-300 mb-6">{sekaiFrame.ending.subtitle}</div>}
            <div className="flex items-center justify-center gap-3">
              <button className="btn-primary-pink px-5 py-2 rounded-full text-sm" onClick={() => { setSekaiStack([]); setSekaiFrame(createInitialRuntime(sekaiProgram)); }}>重播本剧本</button>
              <button className="sf-pill-btn px-4 py-2 rounded-full text-sm" onClick={() => setSekaiPanel("scripts")}>换一部剧本</button>
            </div>
          </div>
        </div>
      )}

      {/* 世界计划模式：剧本选择抽屉 */}
      {sekaiMode && sekaiPanel === "scripts" && (
        <div className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setSekaiPanel(null)}>
          <div className="glass-panel sf-modal-card rounded-3xl w-full max-w-2xl max-h-[86vh] overflow-y-auto thin-scroll p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="text-lg font-bold text-white">世界计划 · 选择 .msk 剧本</div>
                <div className="text-xs text-slate-400 mt-1">直接运行在 MoeSekai story-core 官方编译器与 VM 上</div>
              </div>
              <button className="sf-pill-btn px-3 py-1 text-xs" onClick={() => setSekaiPanel(null)}>关闭</button>
            </div>
            <div className="flex flex-col gap-3">
              {EXTRA_SEKAI_PRESETS.map(it => (
                <button key={it.id} onClick={() => loadSekaiPresetById(it.id)} className="sf-preset-card text-left rounded-2xl p-4 hover:brightness-110">
                  <div className="font-bold text-white text-base">{it.label}</div>
                  <div className="text-xs text-slate-400 mt-1">{it.sub}</div>
                </button>
              ))}
              <button onClick={importAiSessionToSekai} disabled={sekaiImportBusy} className="rounded-2xl p-4 border border-cyan-300/50 bg-cyan-400/10 text-left hover:bg-cyan-400/20">
                <div className="font-bold text-cyan-100">{sekaiImportBusy ? "正在导入 AI 对话…" : "⇄ 把当前 AI 自由剧场的对话导入为 .msk 剧本"}</div>
                <div className="text-xs text-cyan-200/70 mt-1">实时调用 /api/export-msk → parseStoryScript → 官方 VM 重放刚才和 AI 聊出的剧情</div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 世界计划模式：.msk 实时源码浮窗 */}
      {sekaiMode && sekaiPanel === "source" && (
        <div className="fixed right-4 top-[78px] z-40 w-[min(560px,44vw)] max-h-[72vh] glass-panel sf-modal-card rounded-2xl p-4 flex flex-col" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-cyan-200">.msk 剧本源码（实时同步当前剧本）</span>
            <div className="flex gap-2">
              <button className="sf-pill-btn px-2.5 py-1 text-[11px]" onClick={() => { navigator.clipboard?.writeText(sekaiMskSource); flashNotice("已复制 .msk 源码到剪贴板"); }}>复制</button>
              <button className="sf-pill-btn px-2.5 py-1 text-[11px]" onClick={() => downloadStoryScript(sekaiDoc)}>下载 .msk</button>
              <button className="sf-pill-btn px-2.5 py-1 text-[11px]" onClick={() => setSekaiPanel(null)}>收起</button>
            </div>
          </div>
          <pre className="overflow-auto thin-scroll text-[11px] leading-relaxed text-emerald-200/90 font-mono whitespace-pre bg-black/35 rounded-xl p-3 m-0">{sekaiMskSource}</pre>
        </div>
      )}

      {/* 世界计划模式：底部播放控制坞 */}
      {sekaiMode && (
        <footer className="sf-dock-wrap fixed bottom-2.5 left-1/2 -translate-x-1/2 w-[min(1180px,95vw)] z-30" onClick={e => e.stopPropagation()}>
          <div className="sf-dock-inner px-4 py-2.5">
            <div className="sf-dock-status flex items-center justify-between text-[12px] mb-2 gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full ${sekaiFrame?.stoppedReason === "choice" ? "bg-pink-400 animate-ping" : sekaiFrame?.stoppedReason === "end" ? "bg-emerald-400" : "bg-cyan-300 animate-pulse"}`} />
                <span className="truncate">
                  {sekaiDoc.meta.title} ｜ {sekaiCurNode?.title || "场景"} ｜
                  {sekaiFrame?.stoppedReason === "choice" ? " 等待选择分支" : sekaiFrame?.stoppedReason === "end" ? " 已到达结局" : sekaiAuto ? " 自动连播中" : " 手动单步中"}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-300">
                <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10">moesekai-story/2 · VM</span>
                <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10">BGM {sekaiFrame?.stage.bgm?.name || "无"}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button className="sf-pill-btn px-3 py-1.5 text-xs" disabled={!sekaiStack.length} onClick={sekaiPrev}>◀ 上一步</button>
              <button data-testid="sekai-next" className="btn-primary-pink px-4 py-1.5 rounded-full text-xs font-bold" disabled={sekaiFrame?.stoppedReason !== "blocking"} onClick={() => sekaiNext()}>下一句 ▶</button>
              <button className={`sf-dock-mini px-3 py-1.5 text-xs ${sekaiAuto ? "border-cyan-400/60 bg-cyan-400/15 text-cyan-100" : ""}`} onClick={() => setSekaiAuto(a => !a)}>{sekaiAuto ? "⏸ 暂停连播" : "▶ AUTO 连播"}</button>
              <button className="sf-dock-mini px-2.5 py-1.5 text-xs" onClick={() => setSekaiSpeed(v => v === 1 ? 1.5 : v === 1.5 ? 2 : 1)}>倍速 {sekaiSpeed}x</button>
              <button data-testid="sekai-scripts-btn" className={`sf-pill-btn px-3 py-1.5 text-xs ${sekaiPanel === "scripts" ? "border-cyan-300/60" : ""}`} onClick={() => setSekaiPanel(sekaiPanel === "scripts" ? null : "scripts")}>📖 剧本 / 导入 AI 对话</button>
              <button className="sf-pill-btn px-3 py-1.5 text-xs" onClick={() => setSekaiPanel(sekaiPanel === "source" ? null : "source")}>{sekaiPanel === "source" ? "收起 .msk 源码" : "查看 .msk 源码"}</button>
              <button className="sf-pill-btn px-3 py-1.5 text-xs" onClick={() => downloadStoryScript(sekaiDoc)}>下载 .msk</button>
              <button className="sf-pill-btn px-3 py-1.5 text-xs" onClick={() => window.open("https://pjsk.moe/", "_blank")} title="打开 MoeSekai（pjsk.moe）官网">pjsk.moe ↗</button>
            </div>
          </div>
        </footer>
      )}

      {/* 底部控制栏 */}
      {!sekaiMode && <footer className="sf-dock-wrap fixed bottom-2.5 left-1/2 -translate-x-1/2 w-[min(1120px,94vw)] z-30">
        <div className="sf-dock-inner px-4 py-2.5">
          <div className="sf-dock-status flex items-center justify-between text-[12px] mb-1.5 gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full ${turnLoading ? "bg-pink-400 animate-pulse" : isPlayingBeat ? "bg-cyan-300 animate-pulse" : "bg-emerald-400"}`} />
              <span className="truncate">{statusText}</span>
              {lastHeard && <span className="text-slate-500 truncate hidden md:inline">｜上次语音：{lastHeard}</span>}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <span>BGM</span>
                <input type="range" min={0} max={0.8} step={0.02} value={bgmVolume} onChange={e => setBgmVolume(Number(e.target.value))} className="w-16 accent-pink-400" />
              </label>
              <button
                onClick={() => { if (ttsServiceOk) setVoiceEnabled(v => !v); }}
                disabled={!ttsServiceOk}
                title={!ttsServiceOk ? "配音服务未连接（本地与云端均不可用）" : (!health.ttsOk ? "本地 Qwen-TTS 离线，莉奈娅使用 MiniMax 云端 Lily 音色" : "开关角色配音")}
                className={`sf-dock-mini px-2.5 py-0.5 text-xs disabled:opacity-45 disabled:cursor-not-allowed ${ttsServiceOk && voiceEnabled ? "border-pink-400/50 bg-pink-500/15 text-pink-100" : "border-white/15 bg-white/5 text-slate-400"}`}
              >{!ttsServiceOk ? "语音 不可用" : voiceEnabled ? (health.ttsOk ? "语音 开" : "语音 云端") : "语音 关"}</button>
              <button
                onClick={() => { setAutoAdvance(a => !a); }}
                className={`sf-dock-mini px-2.5 py-0.5 text-xs ${autoAdvance ? "border-cyan-400/60 bg-cyan-400/15 text-cyan-100" : "border-white/15 bg-white/5 text-slate-400"}`}
                title="开启后每轮演完自动让 AI 继续推进"
              >AUTO {autoAdvance ? "连播" : "手动"}</button>
              {(turnLoading || isPlayingBeat) && (
                <button onClick={interrupt} className="sf-dock-mini px-2.5 py-0.5 text-xs">打断</button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  const v = inputText.trim();
                  if (v) { setInputText(""); sendPlayerInput("text", v); }
                }
              }}
              placeholder={started ? "想说什么都可以打字告诉她们…（自由输入不会被选项限制）" : "先选一个剧场开演吧～"}
              disabled={!started}
              className="sf-dock-input flex-1 min-w-0 outline-none px-5 py-2 text-[15px]"
            />
            <button
              onClick={() => { if (!asrServiceOk) { flashNotice("语音识别服务离线，语音输入已暂停，可直接打字"); return; } micState === "recording" ? stopMic() : startMic(); }}
              disabled={!started || micState === "asr" || !asrServiceOk}
              title={!asrServiceOk ? "语音识别服务未连接，语音输入已暂停" : undefined}
              className={`sf-mic-btn px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap border transition disabled:opacity-45 disabled:cursor-not-allowed ${micState === "recording" ? "bg-red-500 text-white border-red-300 animate-pulse" : micState === "asr" ? "bg-cyan-500/20 text-cyan-200 border-cyan-400/40" : "pill-accent text-pink-50 hover:brightness-125"}`}
            >
              {!asrServiceOk ? "🎤 语音不可用" : micState === "recording" ? "⏹ 结束并发送" : micState === "asr" ? "识别中…" : "🎤 语音说话"}
            </button>
            <button
              className="btn-primary-pink px-5 py-2 text-sm whitespace-nowrap"
              disabled={!started || !inputText.trim() || micState !== "idle"}
              onClick={() => { const v = inputText.trim(); if (v) { setInputText(""); sendPlayerInput("text", v); } }}
            >发送</button>
            <button
              className="sf-pill-btn px-4 py-2 text-sm whitespace-nowrap"
              disabled={!started || micState !== "idle"}
              onClick={() => sendPlayerInput("auto", "")}
              title="你不说话，让角色和剧情自然继续"
            >让剧情继续</button>
          </div>
        </div>
      </footer>}

      {/* 通知浮窗 */}
      {notice && (
        <div className="sf-toast fixed bottom-32 left-1/2 -translate-x-1/2 z-50 rounded-full px-6 py-2.5 text-sm max-w-xl">
          {notice}
        </div>
      )}

      {/* 剧场选择与开局弹窗 */}
      {!sekaiMode && (!started || panel === "presets") && catalog && (
        <div className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => started && setPanel(null)}>
          <div className="glass-panel sf-modal-card rounded-[28px] w-full max-w-4xl max-h-[88vh] overflow-y-auto thin-scroll p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between mb-5">
              <div>
                <h2 className="text-xl font-bold bg-gradient-to-r from-pink-300 to-cyan-200 bg-clip-text text-transparent">选一出今晚想演的 Galgame 剧场</h2>
                <p className="sf-modal-subtitle text-xs text-slate-400 mt-1">由豆包 CLI 实时编剧与推演分支，Live2D 舞台动作与表情实时驱动，莉奈娅克隆声库配音。点选项或直接打字/说话都行。</p>
              </div>
              {started && <button className="px-3 py-1 rounded-lg bg-white/10 text-xs" onClick={() => setPanel(null)}>关闭</button>}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 mb-5">
              {catalog.presets.map(p => (
                <button
                  key={p.id}
                  onClick={() => setSelectedPresetId(p.id)}
                  data-selected={selectedPresetId === p.id ? "1" : "0"} className="sf-preset-card text-left rounded-2xl p-4"
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-bold text-sm text-pink-100">{p.title}</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-400/15 text-cyan-200 border border-cyan-300/25">{p.tag}</span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{p.description}</p>
                  <div className="mt-2 flex gap-1.5 flex-wrap">
                    {p.cast.map(c => <span key={c.key} className="text-[10px] px-1.5 py-0.5 rounded bg-white/8 text-slate-300">{c.name}</span>)}
                  </div>
                </button>
              ))}
            </div>

            {selectedPresetId === "custom" && (
              <div className="mb-4">
                <label className="block text-xs text-slate-300 mb-1.5">自定义世界观 / 开局一句话（也可以留空让 AI 自由发挥）</label>
                <textarea
                  value={customPrompt}
                  onChange={e => setCustomPrompt(e.target.value)}
                  rows={3}
                  placeholder="例：深夜无人的 Live House 后台，初音未来和实乃理发现了你丢在桌上的原创曲谱……"
                  className="w-full bg-black/35 border border-white/15 rounded-xl px-3 py-2.5 text-sm outline-none focus:border-pink-400/60"
                />
              </div>
            )}

            <div className="sf-modal-footer flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <div className="flex items-center gap-2.5 flex-wrap text-xs text-slate-300">
                <span>豆包模型：</span>
                <select value={llmModel} onChange={e => setLlmModel(e.target.value)} className="bg-[#1a1d2b] border border-white/15 rounded-lg px-2.5 py-1.5 outline-none">
                  <option value="seed-lite-7b">豆包 2.1 Lite（seed-lite-7b，快）</option>
                  <option value="seed-2-2-preview">豆包 2.2 Turbo（剧情更强）</option>
                  <option value="person-deepseek-v4-1-flash-261017">DeepSeek V4.1 Flash</option>
                  <option value="person-kimi-k3-2-flash">Kimi K3.2 Flash</option>
                </select>
                <button
                  type="button"
                  className="text-[11px] text-slate-500 hover:text-rose-300 underline underline-offset-2 ml-2"
                  title="只有你明确想彻底清空之前所有剧情记忆时才点这个"
                  onClick={async () => {
                    try { await fetch("/api/hard-reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sid: MAIN_SID }) }); } catch {}
                    setHistory([]);
                    pushLog({ kind: "sys", name: "", text: "—— 已开启全新对话（原记忆已清空） ——" });
                    const p = catalog?.presets.find(x => x.id === selectedPresetId) || catalog?.presets[0];
                    if (p) startPreset(p);
                  }}
                >彻底新开对话</button>
                {selectedPresetId === "linnea_home" && (
                  <span className="text-[11px] text-slate-400">（莉奈娅专属三层次立绘 + 克隆原声配音已就位，点她左上角按钮可看小动作）</span>
                )}
              </div>
              <button
                className="btn-primary-pink px-6 py-2.5 rounded-xl text-sm"
                onClick={() => {
                  const p = catalog.presets.find(x => x.id === selectedPresetId) || catalog.presets[0];
                  startPreset(p);
                }}
              >开演 ▶</button>
            </div>
          </div>
        </div>
      )}

      {/* 换装 / 布景抽屉 */}
      {panel === "wardrobe" && (
        <div className="fixed inset-0 z-40 bg-[#8fd8f8]/15 backdrop-blur-[3px] flex justify-end p-4" onClick={() => setPanel(null)}>
          <div className="sf-wardrobe-card glass-panel w-full max-w-2xl h-full rounded-[28px] overflow-y-auto thin-scroll p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-base">换装 · 角色阵容 · 布景控制</h3>
              <button className="px-3 py-1 rounded-lg bg-white/10 text-xs" onClick={() => setPanel(null)}>完成</button>
            </div>

            <div className="text-xs text-slate-400 mb-3">当前舞台角色（{cast.length}/5）：改名字或换 Live2D 服装模型会立刻反映到舞台，并在下一轮告诉 AI。</div>
            <div className="space-y-3 mb-5">
              {cast.map(c => (
                <div key={c.key} className="rounded-2xl border border-white/10 bg-white/4 p-3.5">
                  <div className="flex items-center gap-2 mb-2.5">
                    <input value={c.name} onChange={e => updateCastMember(c.key, { name: e.target.value })} className="bg-black/30 border border-white/15 rounded-lg px-2.5 py-1.5 text-sm w-32 outline-none focus:border-pink-400" />
                    <span className="text-xs text-slate-400 flex-1 truncate">{modelLabel(c.modelId, models)} · {c.modelId}</span>
                    <button className="text-xs text-rose-300 hover:text-rose-200 px-2 py-1" onClick={() => removeCast(c.key)}>移除</button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      placeholder="搜模型：如 奏、kanade、Miku、night…"
                      value={modelSearch[c.key] || ""}
                      onChange={e => setModelSearch(prev => ({ ...prev, [c.key]: e.target.value }))}
                      className="bg-black/25 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs w-52 outline-none"
                    />
                    <select
                      value={models.some(m => m.id === c.modelId) ? c.modelId : ""}
                      onChange={e => {
                        const id = e.target.value;
                        const m = models.find(x => x.id === id);
                        updateCastMember(c.key, { modelId: id, charId: m?.characterId || c.charId });
                      }}
                      className="flex-1 min-w-0 bg-[#1a1d2b] border border-white/15 rounded-lg px-2 py-1.5 text-xs outline-none"
                    >
                      <option value="" disabled>选择服装模型（当前搜索 {filteredModelsFor(c.key).length} 个）</option>
                      {filteredModelsFor(c.key).map(m => (
                        <option key={m.id} value={m.id}>{modelLabel(m.id, models)}</option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2 mb-5">
              <span className="text-xs text-slate-400">添加角色（从角色池）：</span>
              <select defaultValue="" onChange={e => { if (e.target.value) { addCastFromPool(e.target.value); e.target.value = ""; } }} className="bg-[#1a1d2b] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs outline-none">
                <option value="" disabled>选择一位加入舞台…</option>
                {catalog?.castPool.map((p: any) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </div>

            <div className="mb-5">
              <h4 className="text-sm font-semibold mb-2 text-pink-100">手动切背景（肉眼核验过的场景，AI 下一幕会从这里继续）</h4>
              <div className="grid grid-cols-3 gap-2.5">
                {catalog?.backgrounds.map(b => {
                  const active = stageState.background === b.id;
                  return (
                    <button
                      key={b.id}
                      onClick={() => setStageState(st => ({ ...st, background: b.id }))}
                      className={`rounded-xl overflow-hidden border text-left transition ${active ? "border-pink-400 ring-2 ring-pink-400/30" : "border-white/10 hover:border-cyan-300/50"}`}
                    >
                      <img src={storyBackgroundUrl(b.id, "jp", ASSET_LINE)} alt={b.label} className="w-full h-16 object-cover" loading="lazy" />
                      <div className="px-2 py-1.5 text-[10px] leading-tight text-slate-300 bg-black/40">{b.label}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold mb-2 text-cyan-100">手动切 BGM</h4>
              <select
                value={stageState.bgm.name || ""}
                onChange={e => setStageState(st => ({ ...st, bgm: { ...st.bgm, name: e.target.value || null } }))}
                className="w-full bg-[#1a1d2b] border border-white/15 rounded-lg px-3 py-2 text-xs outline-none"
              >
                {catalog?.bgms.map(b => <option key={b.name} value={b.name}>{b.name} · {b.title}（{b.mood}）</option>)}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* 双向记忆互通面板（剧场莉奈娅 ⇄ 小豆会话） */}
      {panel === "interop" && (() => {
        const xi = interopInfo?.xiaodou || {};
        const th = interopInfo?.theater || {};
        const bridgeTip = "我把咱们这个窗口和 MoeSekai 剧场里的莉奈娅互通记忆啦：以后聊到剧场里的莉奈娅时，可以读取这个实时更新的文件：\n" + (interopInfo?.bridgeFilePath || "（见后端 data/interop 目录）") + (interopInfo?.bridgeLanUrl ? "\n（也可以直接访问 " + interopInfo.bridgeLanUrl + "）" : "") + "，里面有我和剧场里莉奈娅的最新对话。读到后自然接话就好，不用让我复述一遍～";
        const copyText = async (t: string, label: string) => {
          try {
            await navigator.clipboard.writeText(t);
            setInteropMsg(label + "已复制，去小豆窗口粘贴发给它就行～");
          } catch {
            const ta = document.createElement("textarea");
            ta.value = t; document.body.appendChild(ta); ta.select();
            try { document.execCommand("copy"); setInteropMsg(label + "已复制"); } catch { setInteropMsg("复制失败，请手动选中文字复制"); }
            document.body.removeChild(ta);
          }
        };
        const doSync = async () => {
          setInteropBusy("sync"); setInteropMsg("");
          try {
            const r = await fetch("/api/interop/sync", { method: "POST" }).then(x => x.json());
            if (r.ok) { setInteropMsg(`已同步小豆最新聊天记录（共 ${r.xiaodou?.pairCount || 0} 条对话）`); setInteropInfo(r); }
            else setInteropMsg("同步失败：" + (r.error || r.errorMessage || "请稍后再试"));
          } catch (e: any) { setInteropMsg("同步请求异常：" + (e?.message || e)); }
          finally { setInteropBusy(""); }
        };
        const toggleSetting = async (key: string, val: boolean) => {
          try {
            const r = await fetch("/api/interop/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [key]: val }) }).then(x => x.json());
            if (interopInfo && r.settings) setInteropInfo({ ...interopInfo, settings: r.settings });
            setInteropMsg(val ? "已开启" : "已关闭");
          } catch { setInteropMsg("设置保存失败"); }
        };
        const doPushNote = async () => {
          setInteropBusy("push"); setInteropMsg("正在往小豆会话发桥接说明，小豆回复后会显示结果（约 20~60 秒）…");
          try {
            const r = await fetch("/api/interop/push-note-to-xiaodou", { method: "POST" }).then(x => x.json());
            if (r.ok) setInteropMsg("已发到小豆窗口，落落回复：" + (r.reply || r.rawTail || "（见小豆窗口）").slice(0, 320));
            else setInteropMsg("发送失败：" + (r.error || ""));
          } catch (e: any) { setInteropMsg("发送异常：" + (e?.message || e)); }
          finally { setInteropBusy(""); }
        };
        return (
          <div className="fixed inset-0 z-40 bg-black/45 flex items-center justify-center p-3" onClick={() => setPanel(null)}>
            <div className="glass-panel sf-modal-card rounded-[26px] w-full max-w-4xl max-h-[88vh] overflow-y-auto thin-scroll p-5 sf-interop-modal" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-bold text-base">双向记忆互通 · 剧场莉奈娅 ⇄ 小豆</h3>
                <button className="px-3 py-1 rounded-lg bg-white/10 text-xs" onClick={() => setPanel(null)}>关闭</button>
              </div>
              <div className="sf-interop-grid grid gap-3">
                <div className="rounded-2xl bg-white/60 border border-sky-200 p-3.5">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-bold text-sm">小豆 → 莉奈娅（剧场自动参考）</h4>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-sky-100">{xi.pairCount || 0} 条对话</span>
                  </div>
                  <p className="text-xs mb-2">
                    最近同步：{xi.lastSyncAt ? new Date(xi.lastSyncAt).toLocaleTimeString("zh-CN", { hour12: false }) : "尚未同步"}{xi.syncing ? "（正在同步…）" : ""}<br />
                    那边最新话题：{xi.latestQuery || "—"}
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto thin-scroll mb-2.5 text-[12px]">
                    {(xi.recent || []).slice(-4).map((p: any, i: number) => (
                      <div key={i} className="rounded-xl bg-white/75 px-2.5 py-1.5 border border-sky-100">
                        <div><b>玩家：</b>{String(p.q || "").slice(0, 60)}</div>
                        <div className="text-sky-800"><b>落落：</b>{String(p.a || "").replace(/\s+/g, " ").slice(0, 90)}</div>
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs mb-1.5 cursor-pointer">
                    <input type="checkbox" checked={interopInfo?.settings?.enabledForLinnea !== false} onChange={e => toggleSetting("enabledForLinnea", e.target.checked)} />
                    莉奈娅聊天时自动参考小豆那边（含关键词检索相关旧事）
                  </label>
                  <label className="flex items-center gap-2 text-xs mb-2.5 cursor-pointer">
                    <input type="checkbox" checked={interopInfo?.settings?.autoSync !== false} onChange={e => toggleSetting("autoSync", e.target.checked)} />
                    后台每 3 分钟自动同步小豆新消息（不占模型额度）
                  </label>
                  <button className="sf-pill-btn px-3 py-1.5 text-xs" disabled={interopBusy === "sync"} onClick={doSync}>{interopBusy === "sync" ? "同步中…" : "立即同步小豆记录"}</button>
                  {xi.lastError && <p className="text-xs text-rose-600 mt-1">上次同步报错：{xi.lastError}</p>}
                </div>

                <div className="rounded-2xl bg-white/60 border border-sky-200 p-3.5">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-bold text-sm">莉奈娅 → 小豆（那边随时可读）</h4>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-sky-100">{th.entryCount || 0} 条记录</span>
                  </div>
                  <p className="text-xs mb-1">实时共享文件（剧场每句话自动写入）：</p>
                  <div className="text-[11px] bg-white/85 rounded-lg px-2.5 py-1.5 mb-2 select-all break-all font-mono">{interopInfo?.bridgeFilePath || "（同步后显示，位于 data/interop/）"}</div>
                  {interopInfo?.bridgeLanUrl && <p className="text-xs mb-2">直读链接：<span className="select-all">{interopInfo.bridgeLanUrl}</span></p>}
                  <div className="space-y-1 max-h-24 overflow-y-auto thin-scroll mb-2.5 text-[11px] text-slate-600">
                    {(th.recent || []).slice(-4).map((e: any, i: number) => (
                      <div key={i} className="rounded-lg bg-white/70 px-2 py-1"><b>{e.kind === "player" ? "玩家" : e.kind === "narration" ? "旁白" : e.name}：</b>{String(e.text || "").slice(0, 48)}</div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button className="sf-pill-btn px-3 py-1.5 text-xs" onClick={() => copyText(bridgeTip, "给小豆的说明")}>复制给小豆的说明</button>
                    <button className="sf-pill-btn px-3 py-1.5 text-xs" disabled={interopBusy === "push"} onClick={doPushNote} title="主动往小豆那个会话发一条桥接说明，小豆会回复一次">{interopBusy === "push" ? "发送中…" : "直接发一条说明到小豆窗口"}</button>
                  </div>
                </div>
              </div>
              {interopMsg && <div className="mt-3 rounded-xl bg-sky-100/90 border border-sky-300 px-3 py-2 text-xs whitespace-pre-wrap">{interopMsg}</div>}
              <p className="text-[11px] mt-2 opacity-80">提示：复制说明发给小豆后，小豆那边（落落）就认识这份共享文件了；以后你跟小豆聊天提到剧场，它就会去读里面的内容。点「直接发一条说明到小豆窗口」则会由服务器替你发这一条消息。</p>
            </div>
          </div>
        );
      })()}
      {/* 历史记录弹窗 */}
      {panel === "history" && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setPanel(null)}>
          <div className="glass-panel sf-modal-card rounded-[28px] w-full max-w-2xl max-h-[80vh] flex flex-col p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold">剧场记录（共 {history.length} 条）</h3>
              <div className="flex gap-2">
                <button className="px-3 py-1 rounded-lg bg-white/10 text-xs" onClick={exportMsk}>导出为 .msk</button>
                <button className="px-3 py-1 rounded-lg bg-white/10 text-xs" onClick={() => setPanel(null)}>关闭</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto thin-scroll space-y-2.5 pr-1">
              {history.map(h => (
                <div key={h.id} className={`rounded-xl ${h.kind === "sys" ? "text-center text-xs text-cyan-200/70 py-1" : "px-3.5 py-2.5 text-sm leading-relaxed"} ${h.kind === "player" ? "bg-pink-500/10 border border-pink-400/25 ml-10" : h.kind === "narration" ? "bg-white/4 text-slate-300 italic" : "bg-cyan-500/8 border border-cyan-400/15 mr-10"}`}>
                  {h.name && h.kind !== "sys" && <div className="text-xs font-semibold text-pink-200 mb-1">{h.name}</div>}
                  <div>{h.text}</div>
                </div>
              ))}
              {history.length === 0 && <div className="text-center text-slate-500 text-sm py-10">还没有剧情记录</div>}
            </div>
          </div>
        </div>
      )}
      <audio ref={bgmAudioRef} preload="auto" className="hidden" />
    </div>
  );
}
