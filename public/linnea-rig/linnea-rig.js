/* 莉奈娅 Live2D 风格分层立绘驱动器 v4（WebGL2 三层分离绘制：无手臂身体 + 左右独立手臂骨骼图层） */
(function (global) {
  "use strict";
  const TEX_W = 1254, TEX_H = 1881;
  const NX = 36, NY = 52;      // 身体网格
  const AX = 24, AY = 26;      // 单臂网格

  const VS = `#version 300 es
precision highp float;
in vec2 aPos;
in vec2 aUV;
uniform vec2 uTexSize;
uniform vec4 uRect;
out vec2 vUV;
void main() {
  vec2 ndc = uRect.xy + (aPos / uTexSize) * uRect.zw;
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUV = aUV;
}`;

  // 身体着色器：底图为无手臂底图，五官表情只在脸部椭圆内混合
  const FS_BODY = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uBase, uHappy, uClosed, uSurp, uTroub;
uniform vec2 uTexSize;
uniform vec4 uExpr;
uniform float uBlink;
uniform float uWinkL, uWinkR;
uniform float uMouthOpen;
uniform float uMouthForm;
uniform float uBlush;

float ell(vec2 p, vec2 c, vec2 r, float edge0, float edge1) {
  return 1.0 - smoothstep(edge0, edge1, length((p - c) / r));
}

void main() {
  vec2 p = vUV * uTexSize;
  vec4 c0 = texture(uBase, vUV);
  float wH = uExpr.x, wC = uExpr.y, wS = uExpr.z, wT = uExpr.w;
  float sum = wH + wC + wS + wT;
  if (sum > 1.0) { wH /= sum; wC /= sum; wS /= sum; wT /= sum; sum = 1.0; }
  float fm = ell(p, vec2(630.0, 258.0), vec2(108.0, 74.0), 0.84, 1.06);
  vec4 expr = c0 * (1.0 - sum) + texture(uHappy, vUV) * wH + texture(uClosed, vUV) * wC + texture(uSurp, vUV) * wS + texture(uTroub, vUV) * wT;
  vec4 col = mix(c0, expr, fm);

  float emL = ell(p, vec2(575.0, 247.0), vec2(50.0, 28.0), 0.75, 1.15);
  float emR = ell(p, vec2(686.0, 247.0), vec2(50.0, 28.0), 0.75, 1.15);
  float eyeSuppress = 1.0 - uExpr.y * 0.85;
  float bL = clamp(max(uBlink, uWinkL) * eyeSuppress, 0.0, 1.0);
  float bR = clamp(max(uBlink, uWinkR) * eyeSuppress, 0.0, 1.0);
  col = mix(col, texture(uClosed, vUV), clamp(emL * bL + emR * bR - emL * emR * bL * bR, 0.0, 1.0));

  if (uBlush > 0.01) {
    vec2 d1 = (p - vec2(560.0, 276.0)) / vec2(28.0, 14.0);
    vec2 d2 = (p - vec2(700.0, 276.0)) / vec2(28.0, 14.0);
    float b = exp(-dot(d1, d1)) + exp(-dot(d2, d2));
    float k = clamp(b * uBlush * 0.38, 0.0, 0.38) * col.a;
    col.rgb = mix(col.rgb, vec3(0.96, 0.40, 0.50) * col.a, k);
  }

  if (uMouthOpen > 0.02) {
    vec2 mc = vec2(630.0, 299.0);
    float sx = 0.82 + 0.50 * uMouthOpen;
    float sy = 0.28 + 1.38 * uMouthOpen;
    vec2 mUV = (mc + (p - mc) / vec2(sx, sy)) / uTexSize;
    vec4 mcCol = mix(texture(uHappy, mUV), texture(uSurp, mUV), uMouthForm);
    float mm = ell(p, mc, vec2(23.0 + 8.0 * uMouthOpen, 11.5 + 10.0 * uMouthOpen), 0.65, 1.15);
    col = mix(col, mcCol, mm * smoothstep(0.03, 0.20, uMouthOpen));
  }
  outColor = vec4(col.rgb * col.a, col.a);
}`;

  // 手臂独立图层着色器
  const FS_LAYER = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uLayer;
void main() {
  vec4 c = texture(uLayer, vUV);
  outColor = vec4(c.rgb * c.a, c.a);
}`;

  const FACIAL_MAP = {
    face_normal_01: { e: [0, 0, 0, 0], b: 0 }, face_smallmouth_01: { e: [0, 0, 0, 0], b: 0 },
    face_smile_01: { e: [0.22, 0.12, 0, 0], b: 0.2 }, face_smile_02: { e: [0, 0.95, 0, 0], b: 0.35 },
    face_smile_03: { e: [0.35, 0.45, 0, 0], b: 0.3 }, face_smile_04: { e: [0.95, 0, 0, 0], b: 0.3 },
    face_smile_06: { e: [0, 1.0, 0, 0], b: 0.4 }, face_closeeye_01: { e: [0, 0.9, 0, 0], b: 0.15 },
    face_closeeye_02: { e: [0.5, 0.4, 0, 0], b: 0.2 }, face_surprise_01: { e: [0, 0, 1, 0], b: 0 },
    face_sad_01: { e: [0, 0, 0, 0.85], b: 0 }, face_sad_02: { e: [0, 0, 0, 1.0], b: 0 },
    face_sad_03: { e: [0, 0, 0, 1.0], b: 0.2 }, face_cry_01: { e: [0, 0, 0, 1.0], b: 0.3 },
    face_trouble_01: { e: [0, 0, 0, 0.92], b: 0 }, face_angry_01: { e: [0, 0, 0, 0.85], b: 0.1 },
    face_shy_01: { e: [0.2, 0.3, 0, 0.25], b: 1.0 },
  };

  const TRICKS = {
    tilt:    { dur: 2.4, face: "face_smile_02", desc: "歪头卖萌" },
    wink:    { dur: 1.9, face: "face_smile_04", desc: "单眼 wink" },
    wave:    { dur: 3.4, face: "face_smile_04", desc: "整条手臂挥手" },
    cheer:   { dur: 2.8, face: "face_smile_02", desc: "双手举高欢呼" },
    no:      { dur: 2.4, face: "face_trouble_01", desc: "摆手不是啦" },
    feather: { dur: 1.6, face: "face_smile_01", desc: "抖头顶羽饰" },
    hum:     { dur: 4.4, face: "face_smile_06", desc: "哼歌摇摆" },
    shy:     { dur: 2.8, face: "face_shy_01", desc: "害羞扭捏" },
    startle: { dur: 2.0, face: "face_surprise_01", desc: "受惊跳起来" },
    pouch:   { dur: 2.8, face: "face_smile_02", desc: "露米包包蹦一下" },
  };

  function smoothstep(a, b, x) {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // 左臂两段式骨骼：肩 S(445,515)，肘 E0(360,668)，腕 W0(272,822)
  const ASX = 445, ASY = 515, AEX = 360, AEY = 668, AWX = 272, AWY = 822;
  const FL = Math.hypot(AWX - AEX, AWY - AEY);
  const FDX = (AWX - AEX) / FL, FDY = (AWY - AEY) / FL;

  // 纯手臂图层骨骼变换（图层外为透明，不需要与身体混权；手指刚性旋转不拉伸）
  function skinArmL(x0, y0, lift, bend, wrist) {
    const cl = Math.cos(lift), sl = Math.sin(lift);
    const pux = ASX + (x0 - ASX) * cl - (y0 - ASY) * sl;
    const puy = ASY + (x0 - ASX) * sl + (y0 - ASY) * cl;
    const ex = ASX + (AEX - ASX) * cl - (AEY - ASY) * sl;
    const ey = ASY + (AEX - ASX) * sl + (AEY - ASY) * cl;
    const a2 = lift + bend, c2 = Math.cos(a2), s2 = Math.sin(a2);
    const wx = ex + (AWX - AEX) * c2 - (AWY - AEY) * s2;
    const wy = ey + (AWX - AEX) * s2 + (AWY - AEY) * c2;
    let pfx = ex + (x0 - AEX) * c2 - (y0 - AEY) * s2;
    let pfy = ey + (x0 - AEX) * s2 + (y0 - AEY) * c2;
    const alongF = (x0 - AEX) * FDX + (y0 - AEY) * FDY;
    // 手掌整只刚性绕新腕旋转（25px 袖口过渡带）
    const wWr = smoothstep(FL - 25, FL, alongF);
    if (wWr > 0.0005 && wrist !== 0) {
      const cw = Math.cos(wrist * wWr), sw = Math.sin(wrist * wWr);
      const dxw = pfx - wx, dyw = pfy - wy;
      pfx = wx + dxw * cw - dyw * sw; pfy = wy + dxw * sw + dyw * cw;
    }
    // 手肘 -22..+22px 平滑蒙皮过渡
    const wB = smoothstep(-22, 22, alongF);
    return [pux + (pfx - pux) * wB, puy + (pfy - puy) * wB];
  }

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("shader: " + gl.getShaderInfoLog(s));
    return s;
  }
  function makeProg(gl, vsSrc, fsSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("link: " + gl.getProgramInfoLog(p));
    return p;
  }

  function buildGrid(x0, x1, y0, y1, nx, ny, cx, cy) {
    // cx,cy 可选局部镜像中心（右臂在局部坐标直接以镜像 X 构建，简化后续变换）
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        const bx = x0 + (x1 - x0) * (i / nx);
        const by = y0 + (y1 - y0) * (j / ny);
        pos.push(bx, by);
        uv.push(bx / TEX_W, by / TEX_H);
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    return { pos: new Float32Array(pos), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
  }

  class LinneaLive2D {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.opts = Object.assign({ basePath: "", centerX: 0.5, bottomAnchor: 0.97, scale: 0.95, autoIdle: true }, opts);
      this.centerX = this.opts.centerX;
      this.bottomAnchor = this.opts.bottomAnchor;
      this.scale = this.opts.scale;
      this.autoIdle = this.opts.autoIdle !== false;
      this.time = 0;
      this.talking = false;
      this.audioEl = null;
      this.facial = "face_normal_01";
      this.motionProgress = 1;
      this.motionName = "";
      this.blinkTimer = 2.2;
      this.blinkVal = 0;
      this.expr = [0, 0, 0, 0];
      this.blush = 0;
      this.headX = 0; this.headZ = 0; this.nodY = 0;
      this.bowY = 0; this.bodyX = 0; this.jumpY = 0; this.shakeX = 0; this.leanScale = 0;
      this.hairPos = 0; this.hairVel = 0; this.prevAngleX = 0;
      this.featherL = 0; this.featherVelL = 0;
      this.featherR = 0; this.featherVelR = 0;
      this.winkL = 0; this.winkR = 0;
      this.armL = { l: 0, b: 0, w: 0 }; this.armR = { l: 0, b: 0, w: 0 };
      this.mouthOpen = 0;
      this.trick = null;
      this.lastInteractTime = 0;
      this.nextIdleIn = 8 + Math.random() * 5;
      this.audioCtx = null;
      this.analyserMap = new WeakMap();
      this.disposed = false;
      this.ready = false;
      this._posArr = new Float32Array((NX + 1) * (NY + 1) * 2);
      this._armArrL = new Float32Array((AX + 1) * (AY + 1) * 2);
      this._armArrR = new Float32Array((AX + 1) * (AY + 1) * 2);
      this._initGL();
    }

    _makeMesh(prog, grid) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, grid.pos, gl.DYNAMIC_DRAW);
      const locPos = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(locPos);
      gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, grid.uv, gl.STATIC_DRAW);
      const locUV = gl.getAttribLocation(prog, "aUV");
      gl.enableVertexAttribArray(locUV);
      gl.vertexAttribPointer(locUV, 2, gl.FLOAT, false, 0, 0);

      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, grid.idx, gl.STATIC_DRAW);
      return { vao, posBuf, count: grid.idx.length, basePos: new Float32Array(grid.pos) };
    }

    _initGL() {
      const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
      if (!gl) throw new Error("WebGL2 unavailable");
      this.gl = gl;
      this.progBody = makeProg(gl, VS, FS_BODY);
      this.progArm = makeProg(gl, VS, FS_LAYER);

      const ub = {};
      ["uTexSize","uRect","uExpr","uBlink","uWinkL","uWinkR","uMouthOpen","uMouthForm","uBlush","uBase","uHappy","uClosed","uSurp","uTroub"].forEach(n => {
        ub[n] = gl.getUniformLocation(this.progBody, n);
      });
      this.ub = ub;
      this.ua = {
        uTexSize: gl.getUniformLocation(this.progArm, "uTexSize"),
        uRect: gl.getUniformLocation(this.progArm, "uRect"),
        uLayer: gl.getUniformLocation(this.progArm, "uLayer"),
      };

      this.meshBody = this._makeMesh(this.progBody, buildGrid(0, TEX_W, 0, TEX_H, NX, NY));
      this.meshArmL = this._makeMesh(this.progArm, buildGrid(95, 515, 495, 965, AX, AY));
      this.meshArmR = this._makeMesh(this.progArm, buildGrid(740, 1160, 495, 965, AX, AY));

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

      const names = ["armlessBase", "happy", "closed", "surprise", "trouble", "armL_layer", "armR_layer"];
      Promise.all(names.map(n => new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error("load texture failed: " + n));
        im.src = this.opts.basePath + n + ".webp";
      }))).then(imgs => {
        if (this.disposed) return;
        this.textures = imgs.map((im, i) => {
          const t = gl.createTexture();
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          return t;
        });
        gl.useProgram(this.progBody);
        gl.uniform1i(this.ub.uBase, 0);
        gl.uniform1i(this.ub.uHappy, 1);
        gl.uniform1i(this.ub.uClosed, 2);
        gl.uniform1i(this.ub.uSurp, 3);
        gl.uniform1i(this.ub.uTroub, 4);
        gl.uniform2f(this.ub.uTexSize, TEX_W, TEX_H);
        gl.useProgram(this.progArm);
        gl.uniform1i(this.ua.uLayer, 5); // 手臂纹理单独绑到 TEXTURE5（armL 在5? 在循环里设置）
        this.ready = true;
      }).catch(e => { console.error("[LinneaLive2D]", e); });

      this._lastTs = performance.now();
      const loop = (ts) => {
        if (this.disposed) return;
        const dt = clamp((ts - this._lastTs) / 1000, 0.001, 0.05);
        this._lastTs = ts;
        this._step(dt);
        this._draw();
        this._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    }

    _touchIdle() { this.lastInteractTime = this.time; this.nextIdleIn = 9 + Math.random() * 7; }

    setFacial(f, internal = false) {
      if (!f) return;
      const s = String(f);
      let next = "face_normal_01";
      if (FACIAL_MAP[s]) next = s;
      else if (/shy/i.test(s)) next = "face_shy_01";
      else if (/surprise/i.test(s)) next = "face_surprise_01";
      else if (/cry/i.test(s)) next = "face_cry_01";
      else if (/sad/i.test(s)) next = "face_sad_02";
      else if (/trouble|angry|hate/i.test(s)) next = "face_trouble_01";
      else if (/closeeye/i.test(s) || /smile_06/.test(s)) next = "face_closeeye_01";
      else if (/smile_04/i.test(s)) next = "face_smile_04";
      else if (/smile|happy|laugh/i.test(s)) next = "face_smile_02";
      this.facial = next;
      if (!internal) {
        if (this.trick) this.trick = null;
        this._touchIdle();
      }
    }

    setPosition({ centerX, bottomAnchor, scale } = {}) {
      if (centerX !== undefined) this.centerX = centerX;
      if (bottomAnchor !== undefined) this.bottomAnchor = bottomAnchor;
      if (scale !== undefined) this.scale = scale;
    }

    setAutoIdle(on) { this.autoIdle = !!on; }

    playTrick(name, opts = {}) {
      const def = TRICKS[name] || TRICKS.tilt;
      name = TRICKS[name] ? name : "tilt";
      const origFace = opts.restoreFacial || this.facial;
      this.trick = {
        name, dur: opts.dur || def.dur, t: 0,
        origFace, restoreFace: opts.restoreFace !== false,
        dir: opts.dir || (Math.random() < 0.5 ? 1 : -1),
        stage2: false,
      };
      this._touchIdle();
      if (def.face) this.setFacial(def.face, true);
      if (name === "feather") { this.featherVelL += 9.5; this.featherVelR -= 8.5; }
      if (name === "startle") { this.featherVelL -= 8; this.featherVelR -= 7; }
      if (name === "wave" || name === "tilt") { this.featherVelL += 4; this.featherVelR += 3; }
    }

    playMotion(m) {
      if (!m) return;
      this.motionName = m;
      this.motionProgress = 0;
      this._touchIdle();
    }

    setTalking(on, audioEl = null) {
      const changed = (this.talking !== !!on);
      this.talking = !!on;
      if (audioEl) this.audioEl = audioEl;
      if (changed) this._touchIdle();
      if (this.talking && this.opts.audioCtxResume !== false) {
        try { this._ensureAudioCtx(this.audioEl)?.resume(); } catch {}
      }
    }

    _ensureAudioCtx(el) {
      if (!this.audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.audioCtx = new AC();
      }
      if (!this.audioCtx || !el) return null;
      if (this.analyserMap.has(el)) return this.analyserMap.get(el);
      try {
        const ctx = this.audioCtx;
        const src = ctx.createMediaElementSource(el);
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        an.smoothingTimeConstant = 0.35;
        src.connect(an);
        an.connect(ctx.destination);
        const entry = { an, data: new Uint8Array(an.fftSize) };
        this.analyserMap.set(el, entry);
        return entry;
      } catch { return null; }
    }

    _step(dt) {
      this.time += dt;
      const t = this.time;

      if (this.autoIdle && !this.talking && !this.trick && this.motionProgress >= 1) {
        if (t - this.lastInteractTime >= this.nextIdleIn) {
          const pool = ["tilt", "feather", "hum", "wink", "wave", "tilt", "cheer", "pouch"];
          this.playTrick(pool[Math.floor(Math.random() * pool.length)]);
        }
      }

      let trAngZ = 0, trAngX = 0, trNod = 0, trBodyX = 0, trBow = 0, trJump = 0, trShake = 0, trScale = 0;
      let winkLT = 0, winkRT = 0, blushExtra = 0;
      let bagBounce = 0, bagRot = 0;
      let aL = { l: 0, b: 0, w: 0 }, aR = { l: 0, b: 0, w: 0 };

      if (this.trick) {
        const tr = this.trick;
        tr.t += dt;
        const p = clamp(tr.t / tr.dur, 0, 1);
        const bell = Math.sin(Math.PI * p);
        const d = tr.dir;

        switch (tr.name) {
          case "tilt": {
            const env = Math.pow(bell, 0.65);
            trAngZ += 0.145 * d * env;
            trAngX += 0.28 * d * env;
            trNod += -0.12 * env;
            aL.l = 0.12 * env; aL.b = 0.22 * env;
            blushExtra = 0.35 * env;
            if (!tr.stage2 && tr.t > tr.dur * 0.42) {
              tr.stage2 = true;
              this.featherVelL += 5 * d; this.featherVelR += 5 * d;
            }
            break;
          }
          case "wink": {
            const w = smoothstep(0.04, 0.24, p) * (1 - smoothstep(0.60, 0.84, p));
            if (d > 0) winkRT = w; else winkLT = w;
            trAngZ -= 0.11 * d * bell;
            trAngX += 0.22 * d * bell;
            // 单眼 wink 配同侧小手轻抬一下
            aR.l = 0.18 * bell; aR.b = 0.25 * bell;
            blushExtra = 0.3 * bell;
            break;
          }
          case "wave": {
            const env = smoothstep(0, 0.18, p) * (1 - smoothstep(0.82, 1.0, p));
            aL.l = 1.02 * env;
            aL.b = 0.62 * env + Math.sin(t * 15.0) * 0.10 * env;
            aL.w = Math.sin(t * 15.0) * 0.48 * env;
            trAngZ -= 0.06 * env;
            trAngX += 0.26 * env;
            trNod += -0.08 * env;
            break;
          }
          case "cheer": {
            const env = smoothstep(0, 0.16, p) * (1 - smoothstep(0.84, 1.0, p));
            const pump = Math.sin(t * 11.0) * 0.10 * env;
            aL.l = 1.45 * env; aR.l = 1.45 * env;
            aL.b = (0.45 + pump) * env; aR.b = (0.45 - pump) * env;
            aL.w = Math.sin(t * 11) * 0.2 * env; aR.w = Math.sin(t * 11) * 0.2 * env;
            trJump = -Math.abs(Math.sin(t * 7.5)) * 18 * env;
            trBodyX = Math.sin(t * 7.5) * 6 * env;
            trAngZ += Math.sin(t * 7.5) * 0.05 * env;
            break;
          }
          case "no": {
            const env = smoothstep(0, 0.2, p) * (1 - smoothstep(0.8, 1.0, p));
            aR.l = 0.66 * env;
            aR.b = (0.52 + Math.sin(t * 13.0) * 0.26) * env;
            aR.w = Math.sin(t * 13.0) * 0.30 * env;
            trAngX += Math.sin(t * 9.5) * 0.22 * env;
            trAngZ += Math.sin(t * 9.5) * 0.05 * env;
            break;
          }
          case "feather": {
            trNod += Math.sin(t * 26) * 0.28 * bell;
            trAngX += Math.sin(t * 13) * 0.15 * bell;
            break;
          }
          case "hum": {
            const env = smoothstep(0, 0.16, p) * (1 - smoothstep(0.85, 1.0, p));
            const beat = Math.sin(t * 5.4) * env;
            trBodyX = beat * 16;
            trAngZ += beat * 0.085;
            trAngX += beat * 0.32;
            trNod += Math.sin(t * 10.8) * 0.14 * env;
            trJump = -Math.abs(Math.sin(t * 5.4)) * 6 * env;
            aL.l = 0.12 * env; aR.l = 0.12 * env;
            aL.b = 0.15 * env; aR.b = 0.15 * env;
            break;
          }
          case "shy": {
            const env = smoothstep(0, 0.25, p) * (1 - smoothstep(0.8, 1, p));
            trNod += 0.42 * env;
            trAngX -= 0.38 * bell;
            trAngZ += Math.sin(t * 12) * 0.04 * bell + 0.05 * d * bell;
            trBodyX += Math.sin(t * 11) * 5 * bell;
            // 双手轻轻收在身前搓一搓的感觉（小幅内收前臂，不穿模）
            aL.l = 0.22 * env; aL.b = -0.22 * env + Math.sin(t * 12) * 0.05 * env;
            aR.l = 0.22 * env; aR.b = -0.22 * env - Math.sin(t * 12) * 0.05 * env;
            blushExtra = 0.45 * bell;
            break;
          }
          case "startle": {
            const pop = Math.exp(-p * 5) * Math.sin(p * 22);
            const flinch = Math.exp(-p * 2.6);
            trJump = -Math.exp(-p * 4.5) * 30;
            trBow = -18 * Math.exp(-p * 4) * (1 - p);
            trShake = Math.sin(t * 52) * 7 * Math.exp(-p * 5);
            trAngZ += pop * 0.12;
            trNod += -0.45 * Math.exp(-p * 4);
            // 受惊时双臂向两侧小炸一下
            aL.l = 0.48 * flinch; aR.l = 0.48 * flinch;
            aL.b = 0.38 * flinch; aR.b = 0.38 * flinch;
            if (!tr.stage2 && p > 0.52) {
              tr.stage2 = true;
              this.setFacial("face_trouble_01", true);
            }
            break;
          }
          case "pouch": {
            const env = smoothstep(0, 0.2, p) * (1 - smoothstep(0.82, 1.0, p));
            trNod += 0.25 * env;
            trAngZ -= 0.07 * env;
            trAngX += 0.25 * env;
            bagBounce = -Math.abs(Math.sin(t * 18)) * 19 * env;
            bagRot = Math.sin(t * 18) * 0.09 * env;
            aR.l = 0.24 * env; aR.b = 0.46 * env; aR.w = Math.sin(t * 9) * 0.18 * env;
            blushExtra = 0.25 * env;
            break;
          }
        }

        if (tr.t >= tr.dur) {
          if (tr.restoreFace) this.setFacial(tr.origFace, true);
          this.trick = null;
          this._touchIdle();
        }
      }

      const fm = FACIAL_MAP[this.facial] || { e: [0, 0, 0, 0], b: 0 };
      const k = 1 - Math.exp(-dt / 0.13);
      for (let i = 0; i < 4; i++) this.expr[i] += (fm.e[i] - this.expr[i]) * k;
      this.blush += (fm.b + blushExtra - this.blush) * k;

      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) { this.blinkTimer = 2.6 + Math.random() * 3.0; this._blinkStart = t; }
      if (this._blinkStart !== undefined) {
        const bp = (t - this._blinkStart) / 0.24;
        this.blinkVal = bp >= 0 && bp <= 1 ? Math.sin(bp * Math.PI) : 0;
        if (bp > 1) this._blinkStart = undefined;
      }
      const kw = 1 - Math.exp(-dt / 0.035);
      this.winkL += (winkLT - this.winkL) * kw;
      this.winkR += (winkRT - this.winkR) * kw;

      if (this.motionProgress < 1) this.motionProgress = Math.min(1, this.motionProgress + dt / 1.6);
      const mp = this.motionProgress, mname = this.motionName || "";

      let tAngleX = Math.sin(t * 0.55) * 0.15 + Math.sin(t * 1.27) * 0.04;
      let tAngleZ = Math.sin(t * 0.43 + 1.0) * 0.028;
      let tNodY = 0;
      if (this.facial.includes("sad") || this.facial.includes("cry") || this.facial.includes("trouble")) { tNodY = 0.24; tAngleZ += 0.04; }
      if (this.facial.includes("surprise")) tNodY = -0.2;

      tAngleX += trAngX; tAngleZ += trAngZ; tNodY += trNod;

      let bowY = 0, jumpY = 0, shakeX = 0, leanScale = 0;
      if (mp < 1) {
        const s = Math.sin(Math.PI * mp);
        if (/nod/i.test(mname)) { bowY = s * s * 11; tNodY += s * 0.28; }
        else if (/sleep/i.test(mname)) { tNodY += s * 0.55; tAngleX += s * 0.32; }
        else if (/sigh|relief/i.test(mname)) { tNodY += s * 0.3; bowY = s * 10; }
        else if (/greeting|bow|normal15/i.test(mname)) { bowY = s * s * 22; tNodY += s * 0.45; tAngleX += s * 0.1; }
        else if (/forward|cute02/i.test(mname)) { bowY = s * 18; tAngleX += s * 0.25; leanScale = s * 0.025; }
        else if (/think|adult01/i.test(mname)) { tAngleZ += s * 0.1; tAngleX -= s * 0.18; }
        else if (/shake|angry|no/i.test(mname)) { shakeX = Math.sin(mp * 42) * (1 - mp) * 14; }
        else if (/w-special|wanda|joy|excited/i.test(mname)) {
          jumpY = -Math.abs(Math.sin(mp * Math.PI * 2)) * Math.sin(mp * Math.PI) * 28;
          tAngleZ += Math.sin(mp * Math.PI * 4) * 0.035;
        }
      }
      this.bowY += (bowY + trBow - this.bowY) * (1 - Math.exp(-dt / 0.08));
      this.jumpY = jumpY + trJump;
      this.shakeX = shakeX + trShake;
      this.leanScale = leanScale + trScale;
      this.bodyX += (trBodyX - this.bodyX) * (1 - Math.exp(-dt / 0.07));

      const kb = 1 - Math.exp(-dt / 0.13);
      this.headX += (tAngleX - this.headX) * kb;
      this.headZ += (tAngleZ - this.headZ) * kb;
      this.nodY += (tNodY - this.nodY) * kb;

      const dAngleX = (this.headX - this.prevAngleX) / dt;
      this.prevAngleX = this.headX;
      const hairTarget = -(this.headX * 15 + dAngleX * 2.0) + Math.sin(t * 1.65) * 2.2;
      const hv = this.hairVel + ((hairTarget - this.hairPos) * 34 - this.hairVel * 5.5) * dt;
      this.hairVel = hv;
      this.hairPos = clamp(this.hairPos + hv * dt, -26, 26);

      const fTargetL = -this.headX * 6 + Math.sin(t * 2.7) * 0.9;
      const fTargetR = -this.headX * 6 + Math.sin(t * 2.9 + 1.3) * 0.9;
      this.featherVelL += ((fTargetL - this.featherL) * 165 - this.featherVelL * 6.2) * dt;
      this.featherVelR += ((fTargetR - this.featherR) * 165 - this.featherVelR * 6.2) * dt;
      this.featherL = clamp(this.featherL + this.featherVelL * dt, -0.34, 0.34);
      this.featherR = clamp(this.featherR + this.featherVelR * dt, -0.34, 0.34);

      // 说话时自然手势辅助
      if (this.talking && !this.trick) {
        const g1 = Math.max(0, Math.sin(t * 1.9)) * (0.4 + 0.6 * this.mouthOpen);
        const g2 = Math.max(0, Math.sin(t * 1.9 + 2.4)) * (0.4 + 0.6 * this.mouthOpen);
        aL.l += g1 * 0.24; aL.b += g1 * 0.36; aL.w = Math.sin(t * 4.2) * 0.14 * g1;
        aR.l += g2 * 0.22; aR.b += g2 * 0.32; aR.w = Math.sin(t * 3.8 + 1) * 0.14 * g2;
      }
      const ka = 1 - Math.exp(-dt / 0.11);
      for (const [st, tg] of [[this.armL, aL], [this.armR, aR]]) {
        st.l += (clamp(tg.l, -0.1, 1.55) - st.l) * ka;
        st.b += (clamp(tg.b, -0.55, 0.95) - st.b) * ka;
        st.w += (clamp(tg.w, -0.65, 0.65) - st.w) * (1 - Math.exp(-dt / 0.04));
      }

      // 身体网格（无手臂底图：头部/发丝/羽饰/呼吸/披风/包包，不碰手臂）
      const arr = this._posArr;
      const breath = Math.sin(t * 1.85);
      let n = 0;
      for (let j = 0; j <= NY; j++) {
        const Y0 = (j / NY) * TEX_H;
        const wHead = smoothstep(395, 285, Y0);
        const wBreath = smoothstep(620, 280, Y0);
        const wWaist = smoothstep(380, 950, Y0) * (1 - smoothstep(950, 1100, Y0));
        for (let i = 0; i <= NX; i++) {
          const X0 = (i / NX) * TEX_W;
          let X = X0, Y = Y0 - breath * 3.5 * wBreath;
          X += this.bodyX * smoothstep(1160, 420, Y0);
          Y += this.bowY * wWaist;
          if (wHead > 0.0005) {
            const rot = this.headZ * wHead;
            const dx = X - 630, dy = Y - 352;
            const c = Math.cos(rot), s = Math.sin(rot);
            X = 630 + dx * c - dy * s + this.headX * 20 * wHead + this.shakeX * wHead;
            Y = 352 + dx * s + dy * c + this.nodY * 15 * wHead;
          }
          if (Y0 < 175) {
            const wFeaL = smoothstep(330, 360, X0) * (1 - smoothstep(495, 552, X0)) * (1 - smoothstep(130, 172, Y0));
            if (wFeaL > 0.001) {
              const a = this.featherL * wFeaL;
              const dx = X - 535, dy = Y - 122, c = Math.cos(a), s = Math.sin(a);
              X = 535 + dx * c - dy * s; Y = 122 + dx * s + dy * c;
            }
            const wFeaR = smoothstep(696, 752, X0) * (1 - smoothstep(892, 922, X0)) * (1 - smoothstep(130, 172, Y0));
            if (wFeaR > 0.001) {
              const a = this.featherR * wFeaR;
              const dx = X - 718, dy = Y - 122, c = Math.cos(a), s = Math.sin(a);
              X = 718 + dx * c - dy * s; Y = 122 + dx * s + dy * c;
            }
          }
          const wBag = smoothstep(645, 680, X0) * (1 - smoothstep(828, 862, X0)) * smoothstep(690, 725, Y0) * (1 - smoothstep(845, 880, Y0));
          if (wBag > 0.001) {
            const dx = X - 758, dy = Y - 785, a = bagRot * wBag;
            const c = Math.cos(a), s = Math.sin(a);
            X = 758 + dx * c - dy * s;
            Y = 785 + dx * s + dy * c + bagBounce * wBag;
          }
          const wFaceSafe = smoothstep(78, 135, Math.abs(X0 - 630));
          const lenFactor = 0.45 + 0.75 * smoothstep(170, 560, Y0);
          const wLock = wFaceSafe * smoothstep(170, 255, Y0) * (1 - smoothstep(540, 700, Y0));
          const wCape = smoothstep(720, 1250, Y0) * clamp(Math.abs(X0 - 630) / 260, 0, 1);
          X += this.hairPos * wLock * lenFactor + this.hairPos * 0.6 * wCape;
          Y += Math.abs(this.hairPos) * 0.14 * wLock;
          X = 630 + (X - 630) * (1 + this.leanScale);
          Y += this.jumpY;
          arr[n++] = X; arr[n++] = Y;
        }
      }

      // 左臂网格：纯手臂图层骨骼 + 跟随身体的全局偏移（肩膀处对齐身体）
      const bpL = this.meshArmL.basePos, aLArr = this._armArrL;
      for (let i = 0, m = 0; i < bpL.length; i += 2, m += 2) {
        const bx = bpL[i], by = bpL[i + 1];
        const s = skinArmL(bx, by, this.armL.l, this.armL.b, this.armL.w);
        let px = s[0], py = s[1];
        py -= breath * 3.5 * smoothstep(620, 280, by);
        px += this.bodyX * smoothstep(1160, 420, by);
        py += this.bowY * smoothstep(380, 950, by) * (1 - smoothstep(950, 1100, by));
        px = 630 + (px - 630) * (1 + this.leanScale);
        py += this.jumpY;
        aLArr[m] = px; aLArr[m + 1] = py;
      }
      // 右臂网格：镜像到左臂求解再镜像回右半屏
      const bpR = this.meshArmR.basePos, aRArr = this._armArrR;
      for (let i = 0, m = 0; i < bpR.length; i += 2, m += 2) {
        const bx = bpR[i], by = bpR[i + 1];
        const s = skinArmL(1260 - bx, by, this.armR.l, this.armR.b, -this.armR.w);
        let px = 1260 - s[0], py = s[1];
        py -= breath * 3.5 * smoothstep(620, 280, by);
        px += this.bodyX * smoothstep(1160, 420, by);
        py += this.bowY * smoothstep(380, 950, by) * (1 - smoothstep(950, 1100, by));
        px = 630 + (px - 630) * (1 + this.leanScale);
        py += this.jumpY;
        aRArr[m] = px; aRArr[m + 1] = py;
      }

      // 口型同步
      let mTarget = 0;
      if (this.talking) {
        let rms = 0;
        if (this.audioEl) {
          const ent = this._ensureAudioCtx(this.audioEl);
          if (ent && this.audioCtx && this.audioCtx.state === "running") {
            ent.an.getByteTimeDomainData(ent.data);
            let sum = 0;
            for (let i = 0; i < ent.data.length; i += 2) {
              const v = (ent.data[i] - 128) / 128; sum += v * v;
            }
            rms = Math.sqrt(sum / (ent.data.length / 2));
          }
        }
        const proc = Math.max(0, Math.sin(t * 10.5) * 0.48 + Math.sin(t * 16.3) * 0.28 + 0.32) * (Math.sin(t * 3.1) > -0.6 ? 1 : 0.2);
        const amp = rms > 0.012 ? clamp((rms - 0.015) * 6.2, 0, 1) : proc * 0.85;
        mTarget = amp;
      }
      this.mouthOpen += (mTarget - this.mouthOpen) * (1 - Math.exp(-dt / (mTarget > this.mouthOpen ? 0.035 : 0.065)));
    }

    _draw() {
      if (!this.ready || this.disposed) return;
      const gl = this.gl, c = this.canvas;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(2, Math.round((c.clientWidth || 600) * dpr));
      const h = Math.max(2, Math.round((c.clientHeight || 900) * dpr));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const cw = c.clientWidth || 600, ch = c.clientHeight || 900;
      const hPx = ch * this.scale, wPx = hPx * (TEX_W / TEX_H);
      const wNdc = (wPx / cw) * 2, hNdc = (hPx / ch) * 2;
      const feetY = 1 - this.bottomAnchor * 2;
      const topY = feetY + hNdc;
      const cxNdc = this.centerX * 2 - 1;
      const rectX = cxNdc - wNdc / 2;

      // Pass 1: 身体 + 五官
      const ub = this.ub;
      gl.useProgram(this.progBody);
      gl.bindVertexArray(this.meshBody.vao);
      gl.uniform4f(ub.uRect, rectX, topY, wNdc, -hNdc);
      gl.uniform2f(ub.uTexSize, TEX_W, TEX_H);
      gl.uniform4fv(ub.uExpr, this.expr);
      gl.uniform1f(ub.uBlink, this.blinkVal);
      gl.uniform1f(ub.uWinkL, this.winkL);
      gl.uniform1f(ub.uWinkR, this.winkR);
      gl.uniform1f(ub.uMouthOpen, this.mouthOpen);
      gl.uniform1f(ub.uMouthForm, smoothstep(0.55, 0.85, Math.sin(this.time * 6.7)));
      gl.uniform1f(ub.uBlush, this.blush);
      // 身体底图绑在 unit0，表情纹理 unit1..4 重绑一次防冲突
      for (let i = 0; i < 5; i++) {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, this.textures[i]);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBody.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._posArr);
      gl.drawElements(gl.TRIANGLES, this.meshBody.count, gl.UNSIGNED_SHORT, 0);

      // Pass 2/3: 左右独立手臂图层（放在 TEXTURE5 绑定采样）
      gl.useProgram(this.progArm);
      gl.uniform4f(this.ua.uRect, rectX, topY, wNdc, -hNdc);
      gl.uniform2f(this.ua.uTexSize, TEX_W, TEX_H);
      gl.uniform1i(this.ua.uLayer, 5);
      gl.activeTexture(gl.TEXTURE5);

      gl.bindTexture(gl.TEXTURE_2D, this.textures[5]); // armL
      gl.bindVertexArray(this.meshArmL.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshArmL.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._armArrL);
      gl.drawElements(gl.TRIANGLES, this.meshArmL.count, gl.UNSIGNED_SHORT, 0);

      gl.bindTexture(gl.TEXTURE_2D, this.textures[6]); // armR
      gl.bindVertexArray(this.meshArmR.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshArmR.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._armArrR);
      gl.drawElements(gl.TRIANGLES, this.meshArmR.count, gl.UNSIGNED_SHORT, 0);

      gl.activeTexture(gl.TEXTURE0);
    }

    dispose() {
      this.disposed = true;
      cancelAnimationFrame(this._raf);
    }
  }

  global.LinneaLive2D = LinneaLive2D;
  global.LinneaTricks = TRICKS;
})(window);
