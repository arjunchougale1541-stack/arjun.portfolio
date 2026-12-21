/* Vanilla JS port of FluidType (5 GLSL shaders copied verbatim).
   Renders a liquid-glass cursor overlay matched to real HTML heading spans. */
(function () {
  "use strict";

  const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const head = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
`;

  const COPY = `${head}
uniform sampler2D uTexture;
void main() { o = texture(uTexture, vUv); }`;

  // A 9-tap gaussian, one direction per pass.
  const BLUR = `${head}
uniform sampler2D uTexture;
uniform vec2 uDelta;
void main() {
  vec4 c = texture(uTexture, vUv) * 0.1633;
  vec2 d = uDelta;
  c += (texture(uTexture, vUv - d) + texture(uTexture, vUv + d)) * 0.1531; d += uDelta;
  c += (texture(uTexture, vUv - d) + texture(uTexture, vUv + d)) * 0.12245; d += uDelta;
  c += (texture(uTexture, vUv - d) + texture(uTexture, vUv + d)) * 0.0918; d += uDelta;
  c += (texture(uTexture, vUv - d) + texture(uTexture, vUv + d)) * 0.051;
  o = c;
}`;

  // The paint: a quarter-size texture that remembers the trail. xy is its velocity (0.5 is still), z and w two weights
  // that fade at different rates. Each frame the pointer is drawn as a capsule from its last position to this one, so a
  // fast flick stays one stroke, and a blurred copy pushes the paint along its own flow, so it drifts like liquid.
  const PAINT = `${head}
uniform sampler2D uLow, uPrev;
uniform vec2 uTexel;
uniform vec4 uFrom, uTo; // xy: pixels, z: radius, w: weight
uniform float uPush;
uniform vec3 uFade; // velocity, weight 1, weight 2
uniform vec2 uVel;
vec2 segment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return vec2(length(pa - ba * h), h);
}
void main() {
  vec2 s = segment(gl_FragCoord.xy, uFrom.xy, uTo.xy);
  vec2 rw = mix(uFrom.zw, uTo.zw, s.y);
  float d = (1.0 - smoothstep(-0.01, max(rw.x, 1e-4), s.x)) * step(1e-4, rw.x);
  vec2 push = (0.5 - texture(uLow, vUv).xy) * uPush;
  vec4 data = texture(uPrev, vUv + push * uTexel);
  data.xy -= 0.5;
  vec4 delta = (uFade.xxyz - 1.0) * data;
  delta += vec4(uVel * d, rw.yy * d);
  delta.zw = sign(delta.zw) * max(vec2(0.004), abs(delta.zw));
  data += delta;
  data.xy += 0.5;
  o = clamp(data, 0.0, 1.0);
}`;

  // The lens: the trail is glass over a dark, streaky field of colour. The light is smeared along the motion in nine
  // taps, each colour channel bent a different amount (the aberration), with a rainbow shift on the thin, fast parts of
  // the trail and a highlight from the trail's slope. It shows in full inside the letters and faintly outside. The
  // outline is traced from the edge of the filled letters, so overlapping contours inside the font never show.
  const DISPLAY = `${head}
uniform sampler2D uPaint, uMask, uLow;
uniform vec2 uPaintTexel, uMaskTexel;
uniform float uDisp, uSeed, uTime, spill, still;
uniform vec3 outline, c0, c1, c2, c3;
// A chrome ramp: black, into the deep colour, up to the light one, and a white highlight at the top.
vec3 ramp(vec3 deep, vec3 light, float x) {
  vec3 c = mix(vec3(0.0), deep, smoothstep(0.08, 0.42, x));
  c = mix(c, light, smoothstep(0.42, 0.78, x));
  return mix(c, vec3(1.0), smoothstep(0.93, 1.0, x));
}
// Under reduced motion there's no paint, only the resting sweep, held still.
vec4 paint(vec2 uv) {
  if (still > 0.5) return vec4(0.5, 0.5, 0.0, 0.0);
  return texture(uPaint, uv);
}
float weightAt(vec2 p) { vec4 d = paint(p); return (d.z + d.w) * 0.5; }
// What sits behind the glass: a dark chrome, like a lit scene seen through liquid. Curved streaks of light, each one
// either cool (c0 to c1) or warm (c2 to c3) and changing only in the dark between them, so it never runs through a
// rainbow. The streaks drift slowly.
vec3 scene(vec2 p) {
  vec2 q = p * vec2(4.2, 2.6);
  q += 0.5 * sin(q.yx * 1.1 + vec2(uTime * 0.16, -uTime * 0.12));
  q += 0.22 * sin(q.yx * 2.7 - uTime * 0.1);
  // Streaks alternate warm and cool, so colours only change in the dark between them and any stroke crosses both.
  float phase = q.x * 2.6 + 1.7 * sin(q.y * 1.3 + q.x * 0.4);
  float v = 0.5 + 0.5 * sin(phase);
  float k = floor((phase - 1.5708) / 6.2832 + 0.5);
  float warm = mod(k, 2.0);
  float light = pow(v, 2.4);
  return mix(ramp(c0, c1, light), ramp(c2, c3, light), warm);
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
// How much of a letter edge there is at a point: where the filled letters change from in to out.
float edgeAt(vec2 p) {
  vec2 t = uMaskTexel * 1.5;
  float ex = texture(uMask, p + vec2(t.x, 0.0)).r - texture(uMask, p - vec2(t.x, 0.0)).r;
  float ey = texture(uMask, p + vec2(0.0, t.y)).r - texture(uMask, p - vec2(0.0, t.y)).r;
  return smoothstep(0.15, 0.8, length(vec2(ex, ey)));
}
void main() {
  float inside = texture(uMask, vUv).r;
  float ex = texture(uMask, vUv + vec2(uMaskTexel.x, 0.0)).r - texture(uMask, vUv - vec2(uMaskTexel.x, 0.0)).r;
  float ey = texture(uMask, vUv + vec2(0.0, uMaskTexel.y)).r - texture(uMask, vUv - vec2(0.0, uMaskTexel.y)).r;
  float edge = smoothstep(0.2, 0.8, length(vec2(ex, ey)));
  vec4 data = paint(vUv);
  float weight = (data.z + data.w) * 0.5;
  vec3 rgb = vec3(0.0);
  vec3 rim = vec3(0.0);
  float a = 0.0;
  float cover = smoothstep(0.004, 0.12, weight);
  if (weight > 0.004) {
    vec2 vel = (0.5 - data.xy - 0.001) * 2.0 * weight;
    float bn = hash(gl_FragCoord.xy + uSeed);
    // The glass body: a normal from the trail's thickness.
    vec2 e = uPaintTexel * 2.5;
    vec2 g = vec2(weightAt(vUv + vec2(e.x, 0.0)) - weightAt(vUv - vec2(e.x, 0.0)), weightAt(vUv + vec2(0.0, e.y)) - weightAt(vUv - vec2(0.0, e.y)));
    vec3 n = normalize(vec3(-g * 10.0, 1.0));
    float body = smoothstep(0.0, 0.5, weight);
    vec2 refr = n.xy * 0.09 * body;
    // Where the glass looks into the colour depends mostly on the trail itself and only a little on where it is on
    // screen: its slope, the way it's flowing, how thick it is, and how old each part of it is (the two weights fade
    // at different rates, so their difference grows from the head of a stroke to its tail). So the colours aren't
    // pinned in place: every stroke, anywhere and in any direction, runs through warm and cool along its length.
    // These are read from the paint's blurred copy, not the sharp one, so near the cursor (where the sharp paint
    // changes within a few pixels) the colour turns in soft bands instead of a knot of contour lines.
    vec4 soft = still > 0.5 ? vec4(0.5, 0.5, 0.0, 0.0) : texture(uLow, vUv);
    float softWeight = (soft.z + soft.w) * 0.5;
    float age = clamp(soft.z - soft.w, 0.0, 1.0);
    vec2 look = vUv * 0.3 + n.xy * 0.6 * body + (0.5 - soft.xy) * 2.2 + vec2(0.9, -0.5) * softWeight + vec2(age * 1.8, age * 0.45);
    // Nine taps along the motion, jittered so they never band, long enough that the colour smears in the direction
    // you moved; the channels split apart by the aberration.
    vec2 velocity = vel * 6.0 * uPaintTexel;
    vec2 p = look + bn * velocity;
    // The split grows with the trail's thickness, so a thin, slow trail never tears into separate red, green and blue.
    vec2 disp = (refr * uDisp * 4.0 + velocity * uDisp * 2.0 + n.xy * uDisp * 0.04) * mix(0.2, 1.0, body);
    vec3 col = vec3(0.0);
    for (int i = 0; i < 9; i++) {
      vec2 q = p + velocity * 2.0 * float(i);
      col.r += scene(q + disp).r;
      col.g += scene(q).g;
      col.b += scene(q - disp).b;
    }
    col /= 9.0;
    // Dark where you look straight through the glass, brighter towards its edges.
    float fres = pow(1.0 - n.z, 1.2);
    col *= 0.42 + fres * 2.2;
    // The glass itself: a dark gunmetal body wherever the trail is thick, so the letter reads as solid glass even
    // between the streaks of light.
    col += vec3(0.13, 0.15, 0.18) * body * (0.7 + fres) * (1.0 - min(1.0, max(col.r, max(col.g, col.b))));
    // A thin colour fringe where the trail is thin and fast, kept faint so it never turns into a rainbow.
    col += sin(vec3(vel.x + vel.y) * 40.0 + vec3(0.0, 2.0, 4.0) * 0.5 + bn * 0.6) * (1.0 - smoothstep(-0.9, 0.4, weight)) * max(abs(vel.x), abs(vel.y)) * 0.6;
    float spec = pow(max(dot(n, normalize(vec3(-0.45, 0.6, 0.9))), 0.0), 28.0);
    col += vec3(1.0, 0.98, 0.95) * spec * 1.0 * body;
    col = max(col, 0.0);
    // The bevel: the letter outlines seen through the same lens, each channel bent a different amount, so the edges
    // under the glass catch a bright rim with red and blue fringes.
    // Kept to a few pixels, so the rim stays on the real edge, and fading with the trail.
    vec2 rq = vUv - n.xy * uMaskTexel * 3.0;
    vec2 rd = (n.xy * 2.0 + normalize(vel + 1e-5) * 1.5) * uMaskTexel * (0.5 + uDisp * 10.0) * mix(0.3, 1.0, body);
    vec3 rgbRim = vec3(edgeAt(rq + rd), edgeAt(rq), edgeAt(rq - rd));
    rim = mix(vec3(dot(rgbRim, vec3(0.333))), rgbRim, 0.6) * smoothstep(0.03, 0.3, weight) * (0.5 + fres);
    // Inside the letters the glass shows in full; outside it's a dark, tinted smoke (the same light, mostly drained of
    // colour) that thins out towards its edges.
    float show = mix(spill * smoothstep(0.02, 0.45, weight), 1.0, inside);
    col = mix(mix(vec3(dot(col, vec3(0.3, 0.59, 0.11))), col, 0.45) * 0.7, col, inside);
    rgb = col * cover * show;
    // A little darkening under the glass, so it has a body even where it catches no light.
    a = clamp(max(max(rgb.r, rgb.g), rgb.b) + cover * 0.3 * show, 0.0, 1.0);
  }
  // At rest a band of light travels right to left across the words, measured from the original: half the width
  // wide, a quarter of the width a second, a new band every six seconds. Inside it the outline is lit, with a warm
  // tint on its soft edges; outside it the outline all but disappears.
  float w = fract((vUv.x + uTime * 0.25) / 1.5);
  float sweep = smoothstep(0.0, 0.14, w) * (1.0 - smoothstep(0.44, 0.6, w));
  vec3 tint = mix(vec3(1.0, 0.8, 0.74), vec3(1.0), sweep);
  float lineK = mix(0.1, 1.0, sweep);
  vec3 line = outline * tint * lineK;
  rgb += line * edge * (1.0 - cover);
  // Under the glass the outline becomes a lit bevel.
  rgb += rim * 0.85;
  float fill = (1.0 - sweep) * 0.004 * inside * (1.0 - cover);
  rgb += vec3(fill);
  a = max(a, max(max(line.r, line.g), line.b) * edge);
  a = max(a, fill);
  a = max(a, max(rim.r, max(rim.g, rim.b)) * 0.85);
  o = vec4(rgb, a);
}`;

  const hex = (h) => {
    const v = parseInt(String(h).replace("#", ""), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  };

  function initFluidType(options) {
    const opts = Object.assign(
      {
        heading: null,
        section: null,
        colors: ["#2a1580", "#8b6cff", "#7a1fa8", "#e58cff"],
        spill: 0.08,
        linger: 1,
        swirl: 1,
        aberration: 40,
        outline: "rgba(255,255,255,0)",
        padding: 40,
        lineSelector: ".c-line",
        textSelector: ".c-line-in",
        introThreshold: 0.4,
      },
      options || {}
    );

    const heading = opts.heading;
    const section = opts.section || heading;
    if (!heading || !section) return null;

    // Off on touch devices / coarse pointers and under prefers-reduced-motion.
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;

    // Create canvas off-DOM first and verify WebGL2 + EXT_color_buffer_float.
    const el = document.createElement("canvas");
    let gl = null;
    try {
      gl = el.getContext("webgl2", {
        premultipliedAlpha: true,
        alpha: true,
        antialias: false,
      });
    } catch (_) {
      return null;
    }
    if (!gl) return null;
    const floatExt = gl.getExtension("EXT_color_buffer_float");
    if (!floatExt) return null;

    const pad = opts.padding;
    el.setAttribute("aria-hidden", "true");
    el.style.position = "absolute";
    el.style.left = `-${pad}px`;
    el.style.top = `-${pad}px`;
    el.style.width = `calc(100% + ${pad * 2}px)`;
    el.style.height = `calc(100% + ${pad * 2}px)`;
    el.style.pointerEvents = "none";
    el.style.zIndex = "2";
    el.style.display = "block";

    if (getComputedStyle(heading).position === "static") {
      heading.style.position = "relative";
    }
    heading.appendChild(el);

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT);
    if (!vs) {
      if (el.parentNode) el.parentNode.removeChild(el);
      return null;
    }
    const shaders = [vs];
    const program = (src) => {
      const fs = compile(gl.FRAGMENT_SHADER, src);
      if (!fs) return null;
      shaders.push(fs);
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.bindAttribLocation(p, 0, "aPos");
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        gl.deleteProgram(p);
        return null;
      }
      const uniforms = {};
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const name = gl.getActiveUniform(p, i).name;
        uniforms[name] = gl.getUniformLocation(p, name);
      }
      return { p, u: uniforms };
    };

    const P = {
      copy: program(COPY),
      blur: program(BLUR),
      paint: program(PAINT),
      display: program(DISPLAY),
    };
    if (!P.copy || !P.blur || !P.paint || !P.display) {
      Object.values(P).forEach((p) => { if (p) gl.deleteProgram(p.p); });
      shaders.forEach((s) => gl.deleteShader(s));
      if (el.parentNode) el.parentNode.removeChild(el);
      return null;
    }

    // One triangle that covers the screen.
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const made = [];
    const target = (w, h) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteTexture(tex);
        gl.deleteFramebuffer(fbo);
        return null;
      }
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.5, 0.5, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const t = { tex, fbo, w, h };
      made.push(t);
      return t;
    };

    const freeTargets = () => {
      made.forEach((t) => {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fbo);
      });
      made.length = 0;
    };

    let W = 0;
    let H = 0;
    let dpr = 1;
    let curr = null;
    let prevT = null;
    let low = null;
    let lowTmp = null;
    let disposed = false;
    const mask = gl.createTexture();
    const maskCanvas = document.createElement("canvas");
    const maskCtx = maskCanvas.getContext("2d");

    const draw = (dest) => {
      if (dest) {
        gl.viewport(0, 0, dest.w, dest.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dest.fbo);
      } else {
        gl.viewport(0, 0, el.width, el.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const bind = (unit, t) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      return unit;
    };

    // Match the real DOM spans pixel-for-pixel (left aligned, computed font metrics).
    const paintMask = () => {
      maskCanvas.width = el.width;
      maskCanvas.height = el.height;
      const g = maskCtx;
      g.clearRect(0, 0, maskCanvas.width, maskCanvas.height);

      const canvasRect = el.getBoundingClientRect();
      const lines = heading.querySelectorAll(opts.lineSelector);
      const items = lines.length ? lines : [heading];

      g.textAlign = "left";
      g.textBaseline = "alphabetic";
      g.fillStyle = "rgb(255,0,0)";

      items.forEach((lineEl) => {
        const textEl = lineEl.querySelector(opts.textSelector) || lineEl;
        const txt = (textEl.textContent || "").trim();
        if (!txt) return;

        const cs = getComputedStyle(textEl);
        const fontSizeCss = parseFloat(cs.fontSize) || 16;
        const fontSize = fontSizeCss * dpr;
        const fontWeight = cs.fontWeight || "400";
        const fontStyle = cs.fontStyle || "normal";
        const fontFamily = cs.fontFamily || "sans-serif";
        const trackRaw = parseFloat(cs.letterSpacing);
        const letterSpacing = Number.isFinite(trackRaw) ? trackRaw * dpr : 0;

        g.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
        if ("letterSpacing" in g) {
          g.letterSpacing = `${letterSpacing}px`;
        }

        const lineRect = lineEl.getBoundingClientRect();
        const innerRect = textEl.getBoundingClientRect();
        const m = g.measureText(txt);
        const ascent = m.fontBoundingBoxAscent != null ? m.fontBoundingBoxAscent : fontSize * 0.88;
        const descent = m.fontBoundingBoxDescent != null ? m.fontBoundingBoxDescent : fontSize * 0.22;
        const lineBoxH = innerRect.height * dpr;
        const halfLeading = (lineBoxH - (ascent + descent)) / 2;

        const x = (lineRect.left - canvasRect.left) * dpr;
        const y = (lineRect.top - canvasRect.top) * dpr + halfLeading + ascent;
        g.fillText(txt, x, y);
      });

      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, maskCanvas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };

    // Pointer coordinates in CSS pixels relative to the canvas.
    const mouse = { x: 0, y: 0 };
    const prevMouse = { x: 0, y: 0 };
    let seen = false;
    let fresh = true;
    let idle = 0;
    const from = [0, 0, 0, 0];
    const to = [0, 0, 0, 0];
    const vel = [0, 0];

    const clearScreen = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, el.width, el.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    };

    const layout = () => {
      const rect = el.getBoundingClientRect();
      W = rect.width;
      H = rect.height;
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      el.width = Math.max(1, Math.round(W * dpr));
      el.height = Math.max(1, Math.round(H * dpr));

      freeTargets();
      const pw = Math.max(16, Math.round(W / 4));
      const ph = Math.max(16, Math.round(H / 4));
      const lw = Math.max(8, Math.round(W / 8));
      const lh = Math.max(8, Math.round(H / 8));
      curr = target(pw, ph);
      prevT = target(pw, ph);
      low = target(lw, lh);
      lowTmp = target(lw, lh);
      vel[0] = vel[1] = 0;
      fresh = true;

      paintMask();
      clearScreen();
    };

    const step = (dt) => {
      if (!curr || !prevT || !low || !lowTmp) return;
      const f = dt * 60;
      const moved = Math.hypot(mouse.x - prevMouse.x, mouse.y - prevMouse.y);
      idle = moved > 0.5 ? 0 : idle + dt;
      // The original's brush: 0 to 70 CSS pixels, full size at 90 pixels a frame.
      let radius = 70 * Math.min(moved / 90, 1);
      if (!seen) radius = 0;
      radius = (radius / Math.max(1, H)) * curr.h;
      const fade = Math.min(Math.max((idle - 0.25) * 2, 0), 1);
      const keep = 1 / Math.max(0.2, opts.linger);
      from[0] = to[0];
      from[1] = to[1];
      from[2] = to[2];
      from[3] = to[3];
      to[0] = (mouse.x / Math.max(1, W)) * curr.w;
      to[1] = (1 - mouse.y / Math.max(1, H)) * curr.h;
      to[2] = radius;
      to[3] = 1;
      if (fresh && seen) {
        from[0] = to[0];
        from[1] = to[1];
        from[2] = to[2];
        from[3] = to[3];
        fresh = false;
      }
      const damp = Math.pow(0.8, f);
      vel[0] = vel[0] * damp + (to[0] - from[0]) * dt * 0.8;
      vel[1] = vel[1] * damp + (to[1] - from[1]) * dt * 0.8;
      prevMouse.x = mouse.x;
      prevMouse.y = mouse.y;

      [curr, prevT] = [prevT, curr];
      gl.useProgram(P.paint.p);
      const u = P.paint.u;
      gl.uniform1i(u.uPrev, bind(0, prevT));
      gl.uniform1i(u.uLow, bind(1, low));
      gl.uniform2f(u.uTexel, 1 / curr.w, 1 / curr.h);
      gl.uniform4f(u.uFrom, from[0], from[1], from[2], from[3]);
      gl.uniform4f(u.uTo, to[0], to[1], to[2], to[3]);
      gl.uniform1f(u.uPush, 22 * opts.swirl);
      gl.uniform3f(
        u.uFade,
        Math.pow(0.96 - fade * 0.06, f),
        Math.pow(0.92 - fade * 0.1, f * keep),
        Math.pow(0.75 - fade * 0.1, f * keep)
      );
      gl.uniform2f(u.uVel, vel[0], vel[1]);
      draw(curr);

      gl.useProgram(P.copy.p);
      gl.uniform1i(P.copy.u.uTexture, bind(0, curr));
      draw(low);
      gl.useProgram(P.blur.p);
      for (let i = 0; i < 2; i++) {
        gl.uniform1i(P.blur.u.uTexture, bind(0, low));
        gl.uniform2f(P.blur.u.uDelta, 1 / low.w, 0);
        draw(lowTmp);
        gl.uniform1i(P.blur.u.uTexture, bind(0, lowTmp));
        gl.uniform2f(P.blur.u.uDelta, 0, 1 / low.h);
        draw(low);
      }
    };

    const probe = document.createElement("canvas").getContext("2d");
    const parseColor = (c) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = c;
      probe.fillRect(0, 0, 1, 1);
      const d = probe.getImageData(0, 0, 1, 1).data;
      return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
    };
    const outlineRgba = parseColor(opts.outline);
    const colorVecs = opts.colors.map(hex);
    const born = performance.now();

    const show = () => {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      clearScreen();
      const u = P.display.u;
      gl.useProgram(P.display.p);
      if (curr) {
        gl.uniform1i(u.uPaint, bind(0, curr));
        gl.uniform2f(u.uPaintTexel, 1 / curr.w, 1 / curr.h);
        if (low) gl.uniform1i(u.uLow, bind(3, low));
      } else {
        gl.uniform2f(u.uPaintTexel, 4 / Math.max(1, W), 4 / Math.max(1, H));
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.uniform1i(u.uMask, 1);
      gl.uniform2f(u.uMaskTexel, 1 / el.width, 1 / el.height);
      gl.uniform1f(u.spill, opts.spill);
      // Aberration 50 is the original's dispersion of 0.1.
      gl.uniform1f(u.uDisp, (opts.aberration / 100) * 0.2);
      gl.uniform1f(u.uSeed, Math.random() * 100);
      gl.uniform1f(u.still, 0);
      gl.uniform1f(u.uTime, (performance.now() - born) / 1000);
      gl.uniform3f(
        u.outline,
        outlineRgba[0] * outlineRgba[3],
        outlineRgba[1] * outlineRgba[3],
        outlineRgba[2] * outlineRgba[3]
      );
      gl.uniform3fv(u.c0, colorVecs[0]);
      gl.uniform3fv(u.c1, colorVecs[1 % colorVecs.length]);
      gl.uniform3fv(u.c2, colorVecs[2 % colorVecs.length]);
      gl.uniform3fv(u.c3, colorVecs[3 % colorVecs.length]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    };

    // Render loop: runs only while section is visible and the intro/trail is active.
    let raf = 0;
    let then = performance.now();
    let running = false;
    let visible = false;
    let busyUntil = 0;
    let intro = -1; // -1 = not started, >=0 = running, -2 = done
    let pointing = false;

    const frame = (now) => {
      if (disposed) {
        running = false;
        return;
      }
      const dt = Math.min(1 / 20, Math.max(1 / 240, (now - then) / 1000));
      then = now;

      if (intro >= 0 && !pointing) {
        const t = (now - intro) / 2600;
        if (t <= 1) {
          mouse.x = pad + (W - pad * 2) * (0.04 + 0.92 * t);
          mouse.y = H * (0.5 + Math.sin(t * Math.PI * 2.5) * 0.22);
          if (!seen) {
            prevMouse.x = mouse.x;
            prevMouse.y = mouse.y;
            seen = true;
            fresh = true;
          }
          busyUntil = Math.max(busyUntil, now + 3000 * Math.max(1, opts.linger));
        } else {
          intro = -2;
          seen = false;
        }
      }

      if (now < busyUntil) {
        step(dt);
        show();
        if (visible) {
          raf = requestAnimationFrame(frame);
        } else {
          running = false;
        }
      } else {
        // Trail has fully faded: clear canvas completely so resting HTML text is pixel-identical.
        clearScreen();
        running = false;
      }
    };

    const wake = () => {
      if (running || disposed || !visible) return;
      running = true;
      then = performance.now();
      raf = requestAnimationFrame(frame);
    };

    const ioVis = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        if (visible && (intro >= 0 || performance.now() < busyUntil)) {
          wake();
        }
      },
      { threshold: 0 }
    );
    ioVis.observe(section);

    const ioIntro = new IntersectionObserver(
      (entries) => {
        if (intro === -1 && entries.some((e) => e.isIntersecting)) {
          visible = true;
          intro = performance.now();
          busyUntil = intro + 3000 * Math.max(1, opts.linger);
          wake();
          ioIntro.disconnect();
        }
      },
      { threshold: opts.introThreshold }
    );
    ioIntro.observe(section);

    const onMove = (e) => {
      if (W <= 0 || H <= 0) layout();
      const b = el.getBoundingClientRect();
      mouse.x = e.clientX - b.left;
      mouse.y = e.clientY - b.top;
      if (!seen || !pointing) {
        prevMouse.x = mouse.x;
        prevMouse.y = mouse.y;
        seen = true;
        fresh = true;
      }
      visible = true;
      pointing = true;
      if (intro >= 0) intro = -2;
      busyUntil = performance.now() + 3000 * Math.max(1, opts.linger);
      wake();
    };

    const onLeave = () => {
      pointing = false;
      seen = false;
    };

    section.addEventListener("pointermove", onMove);
    section.addEventListener("pointerleave", onLeave);

    let timer = 0;
    const scheduleLayout = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (disposed) return;
        layout();
        if (visible && (intro >= 0 || performance.now() < busyUntil)) {
          wake();
        }
      }, 100);
    };

    const ro = new ResizeObserver(scheduleLayout);
    ro.observe(heading);

    // Watch root --fit scale changes via style attribute mutations.
    let lastFit = getComputedStyle(document.documentElement).getPropertyValue("--fit").trim();
    const fitObs = new MutationObserver(() => {
      const nextFit = getComputedStyle(document.documentElement).getPropertyValue("--fit").trim();
      if (nextFit !== lastFit) {
        lastFit = nextFit;
        scheduleLayout();
      }
    });
    fitObs.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });

    // Initial mask draw once Anton & webfonts are ready.
    layout();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (disposed) return;
        paintMask();
      });
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      ioVis.disconnect();
      ioIntro.disconnect();
      ro.disconnect();
      fitObs.disconnect();
      section.removeEventListener("pointermove", onMove);
      section.removeEventListener("pointerleave", onLeave);
      if (el.parentNode) el.parentNode.removeChild(el);
      freeTargets();
      gl.deleteTexture(mask);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      Object.values(P).forEach((p) => gl.deleteProgram(p.p));
      shaders.forEach((s) => gl.deleteShader(s));
    };
  }

  window.initFluidType = initFluidType;
})();
