import React, { useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    LinneaLive2D?: any;
    __linneaRig?: any;
  }
}

const QUICK_TRICKS = [
  { id: "wave", label: "挥手" },
  { id: "wink", label: "wink" },
  { id: "cheer", label: "欢呼" },
  { id: "shy", label: "害羞" },
  { id: "no", label: "摆手" },
  { id: "startle", label: "受惊" },
];

export default function LinneaRigLayer({
  facial,
  motion,
  talking,
  audioGetter,
  centerX = 0.5,
  bottomAnchor = 0.95,
  scale = 0.96,
}: {
  facial?: string | null;
  motion?: string | null;
  talking: boolean;
  audioGetter: () => HTMLAudioElement | null;
  centerX?: number;
  bottomAnchor?: number;
  scale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rigRef = useRef<any>(null);
  const prevMotionRef = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!canvasRef.current || !window.LinneaLive2D) return;
    const rig = new window.LinneaLive2D(canvasRef.current, {
      basePath: "/linnea-rig/",
      centerX,
      bottomAnchor,
      scale,
      autoIdle: true,
    });
    rigRef.current = rig;
    window.__linneaRig = rig;
    const t = window.setInterval(() => { if (rig.ready) { setLoaded(true); window.clearInterval(t); } }, 150);
    return () => {
      window.clearInterval(t);
      try { rig.dispose(); } catch {}
      rigRef.current = null;
      if (window.__linneaRig === rig) delete window.__linneaRig;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    rigRef.current?.setPosition({ centerX, bottomAnchor, scale });
  }, [centerX, bottomAnchor, scale]);

  useEffect(() => {
    if (facial) rigRef.current?.setFacial(facial);
  }, [facial]);

  useEffect(() => {
    const rig = rigRef.current;
    if (!rig || !motion || motion === prevMotionRef.current) return;
    prevMotionRef.current = motion;
    if (/greeting|piece/i.test(motion)) rig.playTrick("wave");
    else if (/wink/i.test(motion)) rig.playTrick("wink");
    else if (/shy|blushed/i.test(motion)) rig.playTrick("shy");
    else if (/glad|guts|wandahoi|pose/i.test(motion)) rig.playTrick("cheer");
    else if (/shakehead/i.test(motion)) rig.playTrick("no");
    else if (/tilthead/i.test(motion)) rig.playTrick("tilt");
    else if (/guruguru|fidget/i.test(motion)) rig.playTrick("startle");
    else rig.playMotion(motion);
  }, [motion]);

  useEffect(() => {
    const sync = () => {
      const rig = rigRef.current;
      if (rig) rig.setTalking(talking, audioGetter() || undefined);
    };
    sync();
    if (!talking) return;
    const id = window.setInterval(sync, 300);
    return () => window.clearInterval(id);
  }, [talking, audioGetter]);

  return (
    <div className="pointer-events-none absolute inset-0 z-[2] overflow-hidden" data-testid="linnea-rig-layer">
      <canvas ref={canvasRef} className="block w-full h-full" />
      <div className="pointer-events-auto absolute left-4 top-[132px] flex flex-wrap items-center gap-1.5 max-w-[42%]">
        <span className={`px-2.5 py-1 rounded-full text-[11px] backdrop-blur-sm border ${loaded ? "bg-[#3a1f38]/85 border-pink-300/45 text-pink-100 shadow" : "bg-black/40 border-white/15 text-slate-300"}`}>
          {loaded ? "莉奈娅专属立绘" : "莉奈娅立绘加载中…"}
        </span>
        {loaded && QUICK_TRICKS.map(b => (
          <button
            key={b.id}
            type="button"
            data-linnea-trick={b.id}
            onClick={(e) => {
              e.stopPropagation();
              rigRef.current?.playTrick(b.id);
            }}
            className="px-2 py-1 rounded-full text-[11px] bg-[#1d1a29]/85 hover:bg-pink-500/45 border border-pink-200/35 shadow text-pink-50 backdrop-blur-sm transition"
            title={`让莉奈娅做「${b.label}」小动作（不影响当前台词）`}
          >{b.label}</button>
        ))}
      </div>
    </div>
  );
}

