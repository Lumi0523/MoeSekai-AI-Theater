const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ").slice(0, 480);

const SLOT_SETS = {
  1: ["center"],
  2: ["left", "right"],
  3: ["left", "center", "right"],
  4: ["farLeft", "left", "right", "farRight"],
  5: ["farLeft", "left", "center", "right", "farRight"],
};

export function buildMskFromSession(session, presetTitle = "") {
  const castDefs = (session.cast || []).slice(0, 5);
  const keys = new Set(castDefs.map(c => c.key));
  const slotOf = {};
  (SLOT_SETS[Math.max(1, castDefs.length)] || SLOT_SETS[5]).forEach((s, i) => {
    if (castDefs[i]) slotOf[castDefs[i].key] = s;
  });

  // 按 bg/bgm/place 切换切分 scene，并控制每个 scene 不超过 30 个台词beat
  const groups = [];
  let cur = null;
  let stBg = session.bg || presetTitle ? (session.bg || "bg_e000101") : "bg_e000101";
  // 初始值以 record 中跟踪的首状态为准，这里由后端在 recordBeats 中维护 stateAtStart
  stBg = session.bg || "bg_e000101";
  let stBgm = session.bgm || "";
  let stPlace = session.place || "";
  const history = session.stageHistory || { bg: stBg, bgm: stBgm, place: stPlace };

  const startGroup = (bg, bgm, place) => {
    cur = { bg, bgm, place, lines: [] };
    groups.push(cur);
  };
  startGroup(history.bg, history.bgm, history.place);

  for (const b of session.recordedBeats || []) {
    if (b.t === "stage") {
      const nb = b.bg !== undefined ? b.bg : cur.bg;
      const nbgm = b.bgm !== undefined ? b.bgm : cur.bgm;
      const npl = b.place !== undefined ? b.place : cur.place;
      if (nb !== cur.bg || nbgm !== cur.bgm || (npl !== cur.place && cur.lines.length > 0)) {
        startGroup(nb, nbgm, npl);
      } else {
        cur.bg = nb; cur.bgm = nbgm; cur.place = npl;
      }
      if (b.se) cur.lines.push({ kind: "cue", se: b.se });
      continue;
    }
    if (b.t === "line") {
      if (cur.lines.length >= 30) {
        startGroup(cur.bg, cur.bgm, cur.place);
      }
      cur.lines.push(b.who === "narration" ? { kind: "narration", text: b.text, se: b.se } : { kind: "talk", who: b.who, text: b.text, motion: b.motion, facial: b.facial, se: b.se });
    }
  }

  // 过滤没有内容的 scene（避免 sceneEmptyBeats）
  const nonEmpty = groups.filter(g => g.lines.length > 0);
  if (nonEmpty.length === 0) {
    nonEmpty.push({ bg: history.bg, bgm: history.bgm, place: history.place, lines: [{ kind: "narration", text: "故事才刚刚开始。" }] });
  }

  const out = [];
  const title = (session.title || presetTitle || "AI Galgame 剧场").slice(0, 70);
  out.push(`@story "${esc(title)}" region=jp id="ai_export_${Date.now().toString(36).slice(-6)}" author="MoeSekai AI Galgame" summary="由 MoeSekai AI Galgame 实时创作导出的线性剧情记录"`);
  for (const c of castDefs) {
    const cid = c.charId && c.charId > 0 ? ` char=${Math.min(999, Math.floor(c.charId))}` : "";
    out.push(`@cast ${c.key} "${esc(c.name || c.key)}" model="${esc(c.modelId)}"${cid}`);
  }
  out.push("");
  const firstId = "s1";
  out.push(`start -> ${firstId}`);
  out.push("");

  nonEmpty.slice(0, 180).forEach((g, idx) => {
    const id = `s${idx + 1}`;
    const next = idx + 1 < Math.min(nonEmpty.length, 180) ? `s${idx + 2}` : "end_ai";
    out.push(`scene ${id} "${esc(g.place || '场景 ' + (idx + 1))}" {`);
    out.push(g.bg ? `  bg set "${esc(g.bg)}"` : "  bg clear");
    out.push(g.bgm ? `  bgm play "${esc(g.bgm)}" vol=0.75` : "  bgm stop");
    out.push(g.place ? `  place set "${esc(g.place)}"` : "  place hide");
    const castLine = castDefs.map(c => `${c.key} at ${slotOf[c.key] || 'center'} scale=1`).join(" ");
    out.push(`  cast set fixed [ ${castLine} ]`);
    for (const l of g.lines) {
      if (l.kind === "narration") {
        out.push(`  narration "${esc(l.text)}"${l.se ? ` se="${esc(l.se)}"` : ""}`);
      } else if (l.kind === "talk") {
        if (!keys.has(l.who)) continue;
        let tail = "";
        if (l.motion) tail += ` motion="${esc(l.motion)}"`;
        if (l.facial) tail += ` facial="${esc(l.facial)}"`;
        if (l.se) tail += ` se="${esc(l.se)}"`;
        out.push(`  talk ${l.who} "${esc(l.text)}"${tail}`);
      } else if (l.kind === "cue") {
        out.push(`  cue se "${esc(l.se)}"`);
      }
    }
    out.push(`} -> ${next}`);
    out.push("");
  });
  out.push('end end_ai "未完待续" subtitle="在 MoeSekai AI Galgame 中继续创作你的故事"');
  out.push("");
  return out.join("\n");
}
