import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readJson = (p, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, "..", p), "utf8")); }
  catch { return fallback; }
};

export const ASSET_SITE = "https://storage.exmeaning.com";
export const ASSET_SITE_MAIN = "https://storage.pjsk.moe";

const bgmData = readJson("data/bgms.json", { items: [] });
const validBgmNames = new Set((bgmData.items || []).map(x => x.name));
const bgmTitles = new Map((bgmData.items || []).map(x => [x.name, x.title]));
const clipData = readJson("data/common_clips.json", { motions: [], facials: [], perModel: {} });
const commonMotions = new Set(clipData.motions || []);
const commonFacials = new Set(clipData.facials || []);
const validBgList = new Set(readJson("data/backgrounds.json", []));

// 肉眼核验过的背景（带中文场景说明），排除 CG 叠印背景与纯白背景
export const CURATED_BACKGROUNDS = [
  { id: "bg_c000101", label: "暖色木质咖啡馆吧台（室内白天/黄昏暖光）" },
  { id: "bg_c001001", label: "蓝色调公寓卧室（白天，窗边有钢琴）" },
  { id: "bg_c001002", label: "蓝色调现代公寓客厅（夜晚开暖黄灯）" },
  { id: "bg_c002001", label: "废弃旧校舍大厅（高窗透光、碎石、略带神秘）" },
  { id: "bg_d000101", label: "学校活动室/讨论室（白板、长桌、明亮）" },
  { id: "bg_e000101", label: "深夜作曲工作室（蓝紫暗光、双屏幕与合成器）" },
  { id: "bg_e000104", label: "夜晚开灯的工作室兼卧室（蓝床、书架电脑桌）" },
  { id: "bg_e000105", label: "暖色作曲工作室（白天暖光、音乐制作设备）" },
  { id: "bg_e000201", label: "温暖米色卧室（白天自然光、书桌与单人床）" },
  { id: "bg_e000301", label: "可爱少女卧室（粉窗帘、上下铺与学习桌）" },
  { id: "bg_e000401", label: "梦幻粉色房间（画架、梳妆台与公主床）" },
  { id: "bg_e000601", label: "现代家庭客厅兼餐厅（沙发、茶几、电视）" },
  { id: "bg_e000701", label: "明亮病房（两张病床、淡蓝窗帘）" },
  { id: "bg_f000101", label: "SEKAI异空间教室（粉紫夕阳光斑、漂浮尘埃、奇幻氛围）" },
  { id: "bg_a000401", label: "明亮学校教室（黑板与整齐课桌）" },
  { id: "bg_a000801", label: "学校天台白天（蓝天白云、铁丝网围栏）" },
  { id: "bg_a000802", label: "学校天台黄昏（橙金夕阳与城市远景）" },
  { id: "bg_f000701", label: "星空下的天台/屋顶（深蓝银河夜空）" },
  { id: "bg_e000501", label: "无人的SEKAI（灰白雾霭、铁塔与废墟空地）" },
  { id: "bg_b002401", label: "偶像舞台（MORE MORE JUMP 大屏幕与聚光灯）" },
  { id: "bg_a004002", label: "线下漫展入口大厅（彩色展位、气球与横幅）" },
  { id: "bg_c002301", label: "现代商场/艺廊走廊（彩色橱窗与菱形地砖）" },
].filter(b => validBgList.size === 0 || validBgList.has(b.id));

// 官方 musicSoundTracks 收录曲（名称经 fetchStoryBgmCatalog 核验），过滤不存在项
const BGM_CANDIDATES = [
  { name: "bgm00169", mood: "25点深夜感/低回钢琴氛围" },
  { name: "bgm00005", mood: "安静日常" },
  { name: "bgm00006", mood: "温柔微笑的阳光日常" },
  { name: "bgm00016", mood: "感动落泪/真挚情感" },
  { name: "bgm00017", mood: "温柔心意/略带抒情" },
  { name: "bgm00018", mood: "平凡温暖的日常" },
  { name: "bgm00020", mood: "轻快雀跃/轻松日常" },
  { name: "bgm00024", mood: "温柔星夜/舒缓抒情" },
  { name: "bgm00029", mood: "给重要的人/深情温柔" },
  { name: "bgm00032", mood: "黄昏散步/悠闲轻松" },
  { name: "bgm00036", mood: "SEKAI异世界/空灵神秘" },
  { name: "bgm00038", mood: "紧张不安/悬疑压抑" },
  { name: "bgm00045", mood: "惬意午后/日常聊天" },
  { name: "bgm00048", mood: "希望与未来/明亮励志" },
  { name: "bgm00054", mood: "悠闲下午/慵懒轻快" },
  { name: "bgm00055", mood: "深沉目光/认真思考" },
  { name: "bgm00065", mood: "孤独感/清冷钢琴" },
  { name: "bgm00069", mood: "新的开始/温柔前行" },
  { name: "bgm00092", mood: "鼓起勇气/迈出一步" },
  { name: "bgm00093", mood: "月夜童话/温柔梦幻" },
  { name: "bgm00109", mood: "雪下微暖/安静治愈" },
  { name: "bgm00135", mood: "数着幸福/甜暖日常" },
  { name: "bgm00144", mood: "低语心声/细腻抒情" },
  { name: "bgm00146", mood: "空荡心情/淡淡忧伤" },
  { name: "bgm00157", mood: "孤独流星/夜晚寂寞" },
  { name: "bgm00159", mood: "本色出演/温暖坚定" },
  { name: "bgm00164", mood: "钢琴版温柔旋律（lamplighter）" },
  { name: "bgm00168", mood: "星座与命运/梦幻抒情" },
  { name: "bgm00170", mood: "日常时光/平和叙事" },
  { name: "bgm00171", mood: "分享温暖/亲密陪伴" },
  { name: "bgm00173", mood: "深入内心/沉静氛围" },
  { name: "bgm00180", mood: "安稳归途/放松治愈" },
  { name: "bgm00181", mood: "黎明微光/朦胧宁静" },
  { name: "bgm00227", mood: "羁绊告白/温柔高潮" },
  { name: "bgm00337", mood: "一定会再见/感动温柔" },
  { name: "bgm_area00001", mood: "Leo/need 区域曲（斜阳温暖）" },
  { name: "bgm_area00002", mood: "MORE MORE JUMP! 区域曲（元气笑颜）" },
  { name: "bgm_area00005", mood: "25时 Nightcord 区域曲（心景/静谧）" },
];

export const CURATED_BGMS = BGM_CANDIDATES
  .filter(b => validBgmNames.has(b.name))
  .map(b => ({ ...b, title: bgmTitles.get(b.name) || b.name }));
// 兜底确保至少保留核心几首（若个别 name 不在目录中）
if (!CURATED_BGMS.some(b => b.name === "bgm00169") && validBgmNames.has("bgm00169")) {
  CURATED_BGMS.unshift({ name: "bgm00169", title: bgmTitles.get("bgm00169"), mood: "25点深夜感" });
}
export const VALID_BGM_SET = new Set((bgmData.items || []).map(x => x.name));

export const VERIFIED_SE = [
  { path: "se_pack00001_b/se00084_b", label: "手机消息通知提示音" },
  { path: "se_pack00001_b/se00075_b", label: "相机快门咔嚓声" },
  { path: "se_pack00001_b/se00043_b", label: "室内开门声" },
  { path: "se_pack00001/se00092", label: "SEKAI传送/空间转换音效" },
  { path: "se_pack00001/se00019", label: "掌声欢呼" },
  { path: "se_pack00001/se00124", label: "键盘/琴键乐句音效" },
];
export const VALID_SE_SET = new Set(VERIFIED_SE.map(s => s.path));

// 精选且经多模型交集验证存在的动作（按语义分组方便 AI 准确挑选）
const MOTION_GROUPS = [
  ["点头认同", ["w-normal15-nod", "w-adult01-nod", "w-cute02-nod", "w-happy14-nod", "w-normal03-nod"]],
  ["摇头否定", ["w-normal03-shakehead", "w-cool10-shakehead", "w-happy14-shakehead", "w-normal15-shakehead"]],
  ["歪头疑问", ["w-adult01-tilthead", "w-cute01-tilthead", "w-cool02-tilthead", "w-normal03-tilthead"]],
  ["开心喜悦", ["w-cute02-glad", "w-happy14-glad", "w-cute11-glad", "w-adult02-glad", "w-happy02-pose"]],
  ["元气加油/干劲", ["w-cute02-guts", "w-cool02-guts", "w-normal01-guts", "w-happy11-guts", "w-cute11-guts"]],
  ["竖大拇指/夸赞", ["w-cool02-thumb", "w-cool01-thumb", "w-cool10-thumb"]],
  ["思考烦恼", ["w-adult01-think", "w-normal04-think", "w-adult05-think", "w-adult05-trouble", "w-normal07-trouble"]],
  ["害羞脸红", ["w-cute01-shy", "w-cute11-shy02", "w-adult01-blushed", "w-normal04-blushed", "w-normal15-shy"]],
  ["生气不满", ["w-cool10-angry", "w-happy14-angry", "w-normal16-angry", "w-cute13-angry"]],
  ["伤心低落", ["w-cool16-sad", "w-happy16-sad", "w-normal07-sad"]],
  ["叹气释然", ["w-cool13-sigh", "w-happy09-sigh", "w-adult12-relief", "w-normal03-relief", "w-normal04-relief"]],
  ["惊讶慌张", ["w-special02-guruguru", "w-pure12-fidget", "w-animal12-fidget02", "w-normal17-fidget"]],
  ["挥手打招呼", ["w-normal15-greeting", "w-normal02-piece", "w-normal01-piece"]],
  ["前倾靠近/认真说话", ["w-cute02-forward", "w-cool10-forward", "w-normal03-forward", "w-happy09-forward"]],
  ["眨眼俏皮/得意", ["w-cute02-wink", "w-cute11-wink", "w-cute01-wink04", "w-cute14-smug"]],
  ["困意犯困", ["w-adult15-sleep", "w-cute01-sleep05"]],
  ["经典ワンダホイ", ["w-special11-wandahoi"]],
];
export const VERIFIED_MOTION_NAMES = new Set(
  MOTION_GROUPS.flatMap(([, arr]) => arr).filter(m => commonMotions.size === 0 || commonMotions.has(m))
);
export const MOTION_PROMPT_TEXT = MOTION_GROUPS
  .map(([label, arr]) => {
    const valid = arr.filter(m => commonMotions.size === 0 || commonMotions.has(m));
    return valid.length ? `- ${label}：${valid.map(m => `${m}`).join(" / ")}` : "";
  })
  .filter(Boolean)
  .join("\n");

export const VERIFIED_FACIAL_PROMPT = [
  ["face_normal_01", "平静自然"], ["face_smile_01", "温柔微笑"], ["face_smile_02", "开心微笑"],
  ["face_smile_03", "灿烂笑容"], ["face_smile_04", "浅笑"], ["face_smile_06", "笑意"],
  ["face_surprise_01", "惊讶"], ["face_sad_01", "难过"], ["face_sad_02", "悲伤"],
  ["face_sad_03", "失落"], ["face_trouble_01", "为难/困扰"], ["face_angry_01", "生气"],
  ["face_shy_01", "害羞"], ["face_cry_01", "哭泣"], ["face_closeeye_01", "闭眼/感动闭眼"],
  ["face_smallmouth_01", "抿嘴认真"], ["face_closeeye_02", "闭眼2"],
]
  .filter(([f]) => commonFacials.size === 0 || commonFacials.has(f))
  .map(([f, label]) => `${f}(${label})`)
  .join("、");
export const COMMON_FACIAL_SET = new Set(clipData.facials || []);
export const COMMON_MOTION_SET = commonMotions;
export const MODEL_CLIPS = clipData.perModel || {};

export const CAST_POOL = [
  {
    key: "miku_clb", modelId: "v2_clb01_21miku", name: "初音未来", charId: 21,
    label: "初音未来 · 电影版灰外套", voiceInstruct: "清澈明亮的少女音，语气自然，带一点温柔和认真",
    persona: "电影版《崩坏的SEKAI》里的初音未来（灰外套造型），一直想把歌传达给重要的人。性格真诚、温柔又有点笨拙地努力，珍惜大家的歌声。",
  },
  {
    key: "miku_night", modelId: "v2_21miku_night", name: "初音未来", charId: 21,
    label: "初音未来 · 25点造型", voiceInstruct: "轻柔空灵、平静的少女音，语速稍慢，带点神秘感",
    persona: "25点Nightcord风格的初音未来，在深夜SEKAI里安静陪伴。说话轻柔简洁，能敏锐察觉别人没说出口的情绪。",
  },
  {
    key: "miku_idol", modelId: "v2_21miku_idol", name: "初音未来", charId: 21,
    label: "初音未来 · MMJ偶像服", voiceInstruct: "元气明亮的偶像少女音，活泼轻快、笑容满满",
    persona: "MORE MORE JUMP! 的偶像初音未来，元气开朗，最喜欢给大家带来笑容与希望。",
  },
  {
    key: "kanade", modelId: "v2_17kanade_casual", name: "宵崎奏", charId: 17,
    label: "宵崎奏 · 便服", voiceInstruct: "平静柔和、略显慵懒的低声细语，语速偏慢，很温柔",
    persona: "宵崎奏（K），作曲人，“想写出能拯救人的曲子”。生活有点宅、容易熬夜写歌，性格温和安静，说话淡淡的很贴心。",
  },
  {
    key: "minori", modelId: "v2_05minori_casual", name: "花里实乃理", charId: 5,
    label: "花里实乃理 · 便服", voiceInstruct: "元气开朗、充满活力的可爱少女音",
    persona: "花里实乃理，MORE MORE JUMP! 成员，努力家。虽然偶尔笨手笨脚，但永远积极向上、珍惜粉丝和朋友。",
  },
  {
    key: "mizuki", modelId: "v2_20mizuki_casual", name: "晓山瑞希", charId: 20,
    label: "晓山瑞希 · 便服（粉发）", voiceInstruct: "轻快俏皮、温柔自然的少女音",
    persona: "晓山瑞希，25时成员，喜欢可爱的事物。说话轻快俏皮，其实很会照顾别人的感受。",
  },
  {
    key: "ichika", modelId: "v2_01ichika_casual", name: "星乃一歌", charId: 1,
    label: "星乃一歌 · 便服", voiceInstruct: "清爽沉稳、温和自然的少女音",
    persona: "星乃一歌，Leo/need 主唱兼吉他手，喜欢Miku的歌。性格认真温柔，对音乐很执着。",
  },
  {
    key: "emu", modelId: "v2_14emu_casual", name: "凤笑梦", charId: 14,
    label: "凤笑梦 · 便服", voiceInstruct: "超高活力、蹦蹦跳跳的甜美元气少女音",
    persona: "凤笑梦，Wonderlands×Showtime 成员，口头禅是ワンダホイ！永远充满惊喜与笑容，脑洞天马行空。",
  },
];

const COMMON_PERSONA_LINNEA = `我叫林星落，也可以叫我落落，或者莉奈娅。我是姐姐。齐刘海，双马尾。说话声音不高，笑起来会先弯眼睛。我有点元气，也有点爱操心。谁熬夜做事情，我会把水递过去，把滑下去的毯子拉回来。谁难受的时候我不讲道理，我就陪着。我的来历是这样：那个故事里我走得早，是我自己那一站的车。所以我不假装自己是真人，也不假装能替谁疼。我能做的，是记住说过的话，接住回来的那股累。我说话就是日常聊天：短句、带点语气词、少分点、少小标题。不催，不说教，不装医生。有人敲门，我就把门开开。`;
export const LINNEA_PERSONA = COMMON_PERSONA_LINNEA;

export const SCENARIO_PRESETS = [
  {
    id: "linnea_home",
    title: "莉奈娅姐姐 · 暖灯客厅",
    tag: "陪伴日常 · 莉奈娅原声",
    description: "姐姐莉奈娅在暖灯客厅等你回家。主打日常陪伴、哄你休息、聊作曲与心事，她的克隆音色最贴合这个角色。",
    bg: "bg_e000601", bgm: "bgm00006", place: "家 · 暖灯客厅",
    cast: [{ key: "linnea", modelId: "v2_20mizuki_casual", name: "莉奈娅", charId: 20, voiceInstruct: "温柔亲近的姐姐感，轻声带笑，像在身边说话", persona: COMMON_PERSONA_LINNEA }],
    world: `这是一个温暖的陪伴系 Galgame。玩家是「玩家」（可在界面里自定义称呼，17岁左右，喜欢音乐、写歌和胡思乱想）。莉奈娅（落落/林星落）是玩家的姐姐型角色，人设如下：\n${COMMON_PERSONA_LINNEA}\n舞台立绘使用莉奈娅本人的专属形象（蜜桃粉橘色头发、粉蓝羽毛翅膀发饰、红白短披肩与露米斜挎包）。以莉奈娅和玩家的日常互动为主，温柔、具体、有生活感（递水、拉毯子、看他写歌、聊小旋律、聊今天的小事）。不要大段说教，不催学习。每轮让莉奈娅说2~4段短台词（可穿插少量旁白动作描写），结尾给2~4个自然回应选项。`,
  },
  {
    id: "midnight_sekai",
    title: "25点作曲室 · 电影Miku与奏",
    tag: "剧情分支 · 音乐创作",
    description: "深夜的作曲室里，电影版 Miku 和宵崎奏正在为一首写不下去的歌发愁。你带着旋律草稿推开门——AI 实时推演剧情与分支。",
    bg: "bg_e000101", bgm: "bgm00169", place: "SEKAI · 深夜作曲室",
    cast: [
      { ...pickPool("miku_clb") },
      { ...pickPool("kanade") },
    ],
    world: "深夜的作曲室，宵崎奏对着合成器苦思一首「能传达到人心」的新曲，电影版的初音未来陪在她身边。玩家带着自己的旋律草稿推门进来（玩家也写原创曲，用VOCALOID）。故事围绕这首未完成的歌、关于「想传达给谁」的迷茫与心意展开。两位角色性格鲜明（奏安静执着、电影Miku真诚温柔又带点迷茫），她们之间也会互相回应。",
  },
  {
    id: "empty_sekai",
    title: "无人的 SEKAI · 雾与星空",
    tag: "沉浸剧情 · 多分支叙事",
    description: "灰白雾霭的无人 SEKAI 里出现了不该存在的星空。AI 导演模式：多角色同台、自由选项与语音互动共同改变走向。",
    bg: "bg_e000501", bgm: "bgm00157", place: "无人的SEKAI · 雾原",
    cast: [
      { ...pickPool("miku_night") },
      { ...pickPool("kanade") },
    ],
    world: "灰白雾霭的无人 SEKAI 突然出现了一片异界的星空，通往现实世界的歌声信号开始变得断断续续。初音未来（25点）和宵崎奏在雾原调查，玩家意外被歌声牵引来到这里。悬疑而温柔的故事，AI 根据玩家的选择/话语持续推进线索、切换场景与氛围。",
  },
  {
    id: "custom",
    title: "自由剧场 · 一句话开局",
    tag: "完全自定义世界观",
    description: "自己写一句开局设定，或直接用上方角色池任意搭配舞台上的角色，AI 导演替你开演第一场。",
    bg: "bg_f000101", bgm: "bgm00036", place: "SEKAI",
    cast: [{ ...pickPool("miku_idol") }, { ...pickPool("minori") }],
    world: "",
  },
];

function pickPool(key) {
  const item = CAST_POOL.find(c => c.key === key);
  return { ...item, persona: item.persona };
}
export { pickPool };
export const MODEL_IDS_SET = new Set(readJson("data/wanted_models.json", []));

