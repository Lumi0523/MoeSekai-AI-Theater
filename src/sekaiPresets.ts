// 世界计划模式（MoeSekai 官方 story-core VM）内置演示剧本
// 版权说明：角色模型、SEKAI 背景与 BGM 来自 Project SEKAI（SEGA / Colorful Palette / Crypton Future Media）生态资源站

export type SekaiPresetItem = { id: string; label: string; sub: string; msk?: string; starter?: boolean };

const STAR_STAGE_MSK = `@story "星光舞台 · 把歌传出去" region=jp id="sekai_star_stage" author="MoeSekai AI Galgame" summary="聚光灯亮起前五分钟，初音未来、花里实乃理与凤笑梦正在为开场曲的最后一段编排寻找最闪亮的答案。"
@cast miku "初音未来" model="v2_21miku_idol" char=21
@cast minori "花里实乃理" model="v2_05minori_casual" char=5
@cast emu "凤笑梦" model="v2_14emu_casual" char=14

start -> s1

scene s1 "聚光灯亮起之前" @pos(320, 380) {
  bg set "bg_b002401"
  bgm play "bgm00020" vol=0.68
  place set "SEKAI · 星光舞台侧翼"
  transition fadeBlack 0.5
  cast set [
    miku at left facial="face_smile_01"
    minori at center facial="face_normal_01"
    emu at right facial="face_smile_02"
  ]
  telop "SEKAI 特别公演 —— 开幕前五分钟"
  narration "巨大的屏幕在身后亮起蓝粉色的光，舞台下传来观众席细碎的欢呼声。"
  talk miku "实乃理、笑梦，最后一段副歌的走位，我想再跟你们确认一次。" motion="w-normal15-nod" facial="face_smile_01"
  talk minori "好、好的！说实话……一想到台下有那么多人在看，我的手心还是有一点点冒汗。" motion="w-normal07-tilthead" facial="face_trouble_01"
  talk emu "没关系啦！紧张的时候就先笑一下，ワンダホイ地蹦起来，紧张就会自己跑掉！" motion="w-normal15-nod" facial="face_smile_05"
  talk miku "笑梦说得对。不过今晚的开场第一首歌，我想听听你的建议。" facial="face_smile_02"
} -> choice_stage

choice choice_stage "开场的第一首歌，用哪种方式把气氛推到最高点？" {
  opt_cheer: "把第一句交给实乃理，用最元气的高音开场" -> scene_cheer
  opt_duo: "初音与笑梦先来一段轻快的对唱铺垫" -> scene_duo
  opt_chorus: "三个人肩并肩，第一句就全场大合唱" -> scene_chorus
}

scene scene_cheer "元气全开的开场" @pos(660, 120) {
  bg set "bg_b002401"
  bgm play "bgm00020" vol=0.75
  place set "SEKAI · 星光主舞台"
  transition fadeBlack 0.4
  cast set [
    minori at center facial="face_smile_04"
    miku at left facial="face_smile_03"
    emu at right facial="face_smile_02"
  ]
  narration "实乃理深吸了一口气，向前迈出半步，聚光灯正好落在她的肩上。"
  talk minori "大家——晚上好！今天的第一首歌，请听我们把心意全部唱出来吧！" motion="w-normal15-nod" facial="face_smile_06"
  talk miku "就是这个声音！实乃理，音准特别漂亮！" motion="w-normal07-tilthead" facial="face_smile_01"
  talk emu "哇——台下有人已经开始跟着打拍子了，闪闪发亮耶！" facial="face_smile_05"
} -> scene_final

scene scene_duo "轻快对唱的前奏" @pos(660, 380) {
  bg set "bg_b002401"
  bgm play "bgm00020" vol=0.75
  place set "SEKAI · 星光主舞台"
  transition fadeBlack 0.4
  cast set [
    miku at left facial="face_smile_04"
    emu at center facial="face_smile_03"
    minori at right facial="face_smile_02"
  ]
  talk miku "笑梦，跟着我左边的节拍——准备好了吗？" motion="w-normal15-tilthead" facial="face_smile_04"
  talk emu "好耶！蹦蹦跳跳地出发咯，终点就是笑容满满的大合唱！" motion="w-normal15-nod" facial="face_smile_07"
  talk minori "两个人配合得好默契……我也要加把劲跟上去！" facial="face_smile_01"
  narration "轻快的对唱像抛向空中的彩带，观众席的荧光棒一片片亮起。" 
} -> scene_final

scene scene_chorus "第一句就一起唱" @pos(660, 640) {
  bg set "bg_b002401"
  bgm play "bgm00020" vol=0.75
  place set "SEKAI · 星光主舞台"
  transition fadeBlack 0.4
  cast set [
    miku at left facial="face_smile_06"
    minori at center facial="face_smile_06"
    emu at right facial="face_smile_05"
  ]
  talk miku "不用等待前奏铺垫——音乐响起的第一拍，我们就一起唱！" motion="w-normal15-nod" facial="face_smile_06"
  talk minori "嗯！把最大的声音合在一起，就不会害怕了！" facial="face_smile_06"
  talk emu "三、二、一——要唱咯！哇哈哈！" motion="w-normal15-nod" facial="face_smile_05"
  narration "三个人的声音叠在一起，顺着音响传遍了整个 SEKAI 舞台。"
} -> scene_final

scene scene_final "歌声抵达的地方" @pos(1000, 380) {
  bg set "bg_b002401"
  bgm play "bgm00159" vol=0.65
  place set "SEKAI · 谢幕时刻"
  transition fadeBlack 0.6
  cast set [
    miku at left facial="face_closeeye_01"
    minori at center facial="face_smile_05"
    emu at right facial="face_smile_06"
  ]
  talk miku "谢谢你。刚才那一句起音，让整首歌都亮起来了。" motion="w-normal15-nod" facial="face_smile_01"
  talk minori "下一次你来看公演的时候，我们一定把更好听的版本唱给你听！" facial="face_smile_03"
  talk emu "约好啦！拉钩上吊一百年不许变——ワンダホイ！" motion="w-normal15-nod" facial="face_smile_05"
} -> end_star

end end_star "星光落进每一双眼睛" subtitle="SEKAI 的歌声，因为有想传达的人而响起"
`;

const NIGHT_SEKAI_MSK = `@story "无人的 SEKAI · 雾与星轨" region=jp id="sekai_night_snow" author="MoeSekai AI Galgame" summary="无人的 SEKAI 上空裂开一道不属于这个世界的星轨，宵崎奏与25点的初音未来循着歌声的残响走近雾原深处。"
@cast miku "初音未来" model="v2_21miku_night" char=21
@cast kanade "宵崎奏" model="v2_17kanade_casual" char=17

start -> ns1

scene ns1 "雾原里的陌生星光" @pos(320, 380) {
  bg set "bg_e000501"
  bgm play "bgm00157" vol=0.62
  place set "无人的SEKAI · 灰白雾原"
  transition fadeBlack 0.8
  cast set [
    miku at left facial="face_normal_01"
    kanade at right facial="face_normal_01"
  ]
  telop "无人的 SEKAI · 00:25"
  narration "灰白色的雾霭像潮水一样漫过铁塔的残骸，天边却浮起一条细细的蓝色星轨。"
  talk kanade "Miku……你看那边。这个地方以前从来没有过真正的星星。" motion="w-normal07-tilthead" facial="face_smallmouth_01"
  talk miku "嗯。那不是这个世界原本的光。是从现实世界的某台设备里，漏进来的旋律。" motion="w-normal07-tilthead" facial="face_normal_01"
  talk kanade "旋律漏进了无人的世界……是因为有人还在深夜，反复听着同一首歌吗？" facial="face_sad_02"
} -> choice_ns

choice choice_ns "面对那道陌生的星轨，你们决定怎么做？" {
  opt_listen: "停下来，用耳机仔细分辨旋律里的声音" -> ns_listen
  opt_follow: "顺着星轨照亮的方向，往雾原深处走" -> ns_follow
}

scene ns_listen "把呼吸调慢一拍" @pos(660, 120) {
  bg set "bg_e000501"
  bgm play "bgm00169" vol=0.6
  place set "无人的SEKAI · 星轨下方"
  transition fadeBlack 0.5
  cast set [
    miku at left facial="face_closeeye_01"
    kanade at right facial="face_normal_01"
  ]
  talk miku "闭上眼睛听……主旋律下面，藏着一个很慢的呼吸声。有人在强撑着不让自己难过。" motion="w-normal07-tilthead" facial="face_closeeye_02"
  talk kanade "……我也听见了。就像写歌卡住的时候，明明很累了，手指还不肯离开琴键。" motion="w-normal15-nod" facial="face_sad_01"
  narration "两个人安静地站着，让旋律在空荡的雾原上多停留了一会儿。"
} -> ns_end

scene ns_follow "往星光落下的方向" @pos(660, 640) {
  bg set "bg_f000701"
  bgm play "bgm00169" vol=0.6
  place set "SEKAI 边缘 · 星光天台"
  transition fadeBlack 0.5
  cast set [
    miku at left facial="face_smile_01"
    kanade at right facial="face_smallmouth_01"
  ]
  talk kanade "越往前走，雾越薄……这里是能看见整个夜空的地方吗？" motion="w-normal07-tilthead" facial="face_surprise_01"
  talk miku "嗯。雾散掉的时候，迷路的人就能看见回家的方向了。" motion="w-normal15-nod" facial="face_smile_01"
  narration "脚下的铁锈色地面渐渐变成屋顶的水泥地，夜风把远处的歌声吹得很清楚。"
} -> ns_end

scene ns_end "把旋律写下来" @pos(1000, 380) {
  bg set "bg_e000101"
  bgm play "bgm00169" vol=0.55
  place set "深夜作曲室 · 回到终端前"
  transition fadeBlack 0.6
  cast set [
    kanade at left facial="face_smile_01"
    miku at right facial="face_smile_02"
  ]
  talk kanade "我想到刚才那四小节该怎么接了。不用很复杂的和弦，只要把刚才的呼吸声放进去就好。" motion="w-normal15-nod" facial="face_smile_01"
  talk miku "一定会传到那个人耳朵里的。因为这一次，你把他写进了歌里。" motion="w-normal15-nod" facial="face_smile_01"
} -> end_ns

end end_ns "未完成的歌有了下一小节" subtitle="世界计划的剧本演出模式 · 基于 MoeSekai story-core 官方运行时"
`;

export const EXTRA_SEKAI_PRESETS: SekaiPresetItem[] = [
  { id: "starter_nightcord", label: "25时的未名余音", sub: "MoeSekai 官方示例 · 25点全员多结局分支", starter: true },
  { id: "sekai_star_stage", label: "星光舞台 · 把歌传出去", sub: "初音未来 / 花里实乃理 / 凤笑梦 · 偶像舞台", msk: STAR_STAGE_MSK },
  { id: "sekai_night_snow", label: "无人的 SEKAI · 雾与星轨", sub: "宵崎奏 / 25点初音未来 · 雾原与天台", msk: NIGHT_SEKAI_MSK },
];
