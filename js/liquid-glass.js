/* Vanilla JS port of the Apple Tahoe Liquid Glass engine (no React/CVA/framer-motion). */
(function (global) {
  "use strict";

  // --------------------------------------------------------------------------
  // Environment detection
  // --------------------------------------------------------------------------

  let detectedEngine = null;

  /** Chromium renders SVG filters in backdrop-filter; Safari/Firefox frost. */
  function detectEngine() {
    if (detectedEngine) return detectedEngine;
    if (typeof navigator === "undefined") return "webkit";
    const ua = navigator.userAgent;
    if (/Firefox\//.test(ua)) {
      detectedEngine = "gecko";
      return detectedEngine;
    }
    const brands = navigator.userAgentData && navigator.userAgentData.brands;
    if (brands && brands.length) {
      const chromium = brands.some((b) =>
        /Chromium|Google Chrome|Microsoft Edge/i.test(b.brand)
      );
      detectedEngine = chromium ? "chromium" : "webkit";
      return detectedEngine;
    }
    const chromium =
      /(Chrome|Chromium|Edg|SamsungBrowser)\/\d+/.test(ua) && !/Firefox\//.test(ua);
    detectedEngine = chromium ? "chromium" : "webkit";
    return detectedEngine;
  }

  let detectedMode = null;

  function detectMode() {
    if (detectedMode) return detectedMode;
    detectedMode = detectEngine() === "chromium" ? "refract" : "frost";
    return detectedMode;
  }

  // --------------------------------------------------------------------------
  // Material presets & tone tables
  // --------------------------------------------------------------------------

  const MATERIALS = {
    clear: {
      light: { shadowLift: 0.18, highlightRolloff: 0 },
      dark: { shadowLift: 0.15, highlightRolloff: 0.2 },
    },
    regular: {
      blur: 4.5,
      light: { fillSigma: 15, fillOpacity: 0.34, tone: [0.36, 0.67, -0.1113, 1.1031] },
      dark: { fillSigma: 14, fillOpacity: 0.65, tone: [0.105, 0.83, -0.2091, 1.0648] },
    },
  };

  const toneTableCache = new Map();

  function toneTable(material, appearance, nested) {
    const key = `${material}|${appearance}|${nested ? "n" : ""}`;
    const cached = toneTableCache.get(key);
    if (cached) return cached;
    const dark = appearance === "dark";
    let values;
    if (material === "regular") {
      const spec = dark ? MATERIALS.regular.dark : MATERIALS.regular.light;
      const [a, b, q] = spec.tone;
      const toneWeight = dark ? 0.9 : 0.8;
      values = Array.from({ length: 33 }, (_, n) => {
        const v = n / 32;
        return toneWeight * (a + b * v + q * v * v) + (1 - toneWeight) * v;
      });
    } else {
      const spec = dark ? MATERIALS.clear.dark : MATERIALS.clear.light;
      values = Array.from({ length: 33 }, (_, n) => {
        const v = n / 32;
        const tone = v + spec.shadowLift * (1 - v) ** 3 - spec.highlightRolloff * v ** 3;
        const tinted = dark ? 0.38 * v + 0.2 : 0.78 * v + 0.26;
        const tintWeight = dark ? 0.14 : 0.06;
        const layerLight = dark && nested ? 0.08 * (1 - v) : 0;
        return Math.max(0, Math.min(1, (1 - tintWeight) * tone + tintWeight * tinted + layerLight));
      });
    }
    const table = values.map((v) => v.toFixed(5)).join(" ");
    toneTableCache.set(key, table);
    return table;
  }

  function tintChannels(tint) {
    if (!tint || !/^#[\da-f]{6}$/i.test(tint)) return undefined;
    return [
      parseInt(tint.slice(1, 3), 16) / 255,
      parseInt(tint.slice(3, 5), 16) / 255,
      parseInt(tint.slice(5, 7), 16) / 255,
    ];
  }

  // --------------------------------------------------------------------------
  // Squircle outline & signed distance field
  // --------------------------------------------------------------------------

  const SMOOTHING = 0.8125;
  const rad = (d) => (d * Math.PI) / 180;
  const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const pow = Math.pow;
  const sqrt = Math.sqrt;
  const COS_SPREAD = Math.cos(1.08);
  const COS_DIFFUSE = Math.cos(1.08 * 0.65);
  const COS_SIDE = Math.cos(0.98);

  function cornerParams(radius, budget) {
    const e = radius;
    let p = (1 + SMOOTHING) * e;
    const o = 90 * (1 - SMOOTHING);
    const i = Math.sin(rad(o / 2)) * e * Math.SQRT2;
    const g = e * Math.tan(rad((90 - o) / 4));
    const c = g * Math.cos(rad(45 * SMOOTHING));
    const d = c * Math.tan(rad(45 * SMOOTHING));
    let u = (p - i - c - d) / 3;
    let a = 2 * u;
    if (p > budget) {
      const rem = budget - d - i - c;
      const m = rem / 6;
      const l = rem - m;
      u = Math.min(u, l);
      a = rem - u;
      p = budget;
    }
    return { a, b: u, c, d, p, i, radius: e };
  }

  function bezier(out, x0, y0, x1, y1, x2, y2, x3, y3, steps) {
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const w = 1 - t;
      out.push(
        x0 * w * w * w + 3 * w * w * t * x1 + 3 * w * t * t * x2 + t * t * t * x3,
        y0 * w * w * w + 3 * w * w * t * y1 + 3 * w * t * t * y2 + t * t * t * y3
      );
    }
  }

  const outlineCache = new Map();

  function squircleOutline(w, h, radius) {
    const key = `${w}|${h}|${radius}`;
    const cached = outlineCache.get(key);
    if (cached) return cached;
    const hw = w / 2;
    const hh = h / 2;
    const budget = Math.min(hw, hh);
    const r = Math.min(radius, budget);
    if (r < 0.5) {
      const outline = {
        corners: [new Float64Array(0), new Float64Array(0), new Float64Array(0), new Float64Array(0)],
        extent: 0,
        polygon: `polygon(0px 0px, ${w}px 0px, ${w}px ${h}px, 0px ${h}px)`,
        width: w,
        height: h,
        radius: 0,
      };
      outlineCache.set(key, outline);
      return outline;
    }
    const { a, b, c, d, p, i } = cornerParams(r, budget);

    const pts = [];
    const x0 = hw - p;
    const y0 = -hh;
    bezier(pts, x0, y0, x0 + a, y0, x0 + a + b, y0, x0 + a + b + c, y0 + d, 24);
    const ax = x0 + a + b + c;
    const ay = y0 + d;
    const chord = i * Math.SQRT2;
    const dx = i;
    const dy = i;
    const offset = Math.sqrt(Math.max(0, r * r - (chord * chord) / 4));
    const cx = ax + dx / 2 - (dy / chord) * offset;
    const cy = ay + dy / 2 + (dx / chord) * offset;
    const angle = Math.atan2(ay - cy, ax - cx);
    const extent = 2 * Math.asin(Math.min(1, chord / (2 * r)));
    for (let s = 1; s <= 8; s++) {
      const theta = angle + (extent * s) / 8;
      pts.push(cx + r * Math.cos(theta), cy + r * Math.sin(theta));
    }
    const qx = ax + dx;
    const qy = ay + dy;
    bezier(pts, qx, qy, qx + d, qy + c, qx + d, qy + b + c, qx + d, qy + a + b + c, 24);

    const withAnchors = [x0, y0, ...pts, hw, -hh + p];
    const count = withAnchors.length / 2;
    const trPts = new Float64Array(count * 2);
    const trNormals = new Float64Array(count * 2);
    for (let k = 0; k < count; k++) {
      const px = withAnchors[2 * k];
      const py = withAnchors[2 * k + 1];
      const prevX = withAnchors[2 * Math.max(0, k - 1)];
      const prevY = withAnchors[2 * Math.max(0, k - 1) + 1];
      const nextX = withAnchors[2 * Math.min(count - 1, k + 1)];
      const nextY = withAnchors[2 * Math.min(count - 1, k + 1) + 1];
      let tdx = nextX - prevX;
      let tdy = nextY - prevY;
      if (k === 0) { tdx = 1; tdy = 0; }
      if (k === count - 1) { tdx = 0; tdy = 1; }
      const len = Math.hypot(tdx, tdy) || 1;
      trPts[2 * k] = px;
      trPts[2 * k + 1] = py;
      trNormals[2 * k] = tdy / len;
      trNormals[2 * k + 1] = -tdx / len;
    }

    const mirror = (mx, my) => {
      const run = new Float64Array(count * 4);
      const sx = mx ? -1 : 1;
      const sy = my ? -1 : 1;
      for (let k = 0; k < count; k++) {
        run[4 * k] = sx * trPts[2 * k];
        run[4 * k + 1] = sy * trPts[2 * k + 1];
        run[4 * k + 2] = sx * trNormals[2 * k];
        run[4 * k + 3] = sy * trNormals[2 * k + 1];
      }
      return run;
    };

    const tr = mirror(false, false);
    const br = mirror(false, true);
    const bl = mirror(true, true);
    const tl = mirror(true, false);

    const poly = [];
    const push = (run, step) => {
      for (let k = step > 0 ? 0 : count - 1; step > 0 ? k < count : k >= 0; k += step) {
        poly.push(`${(run[4 * k] + hw).toFixed(2)}px ${(run[4 * k + 1] + hh).toFixed(2)}px`);
      }
    };
    push(tr, 1);
    push(br, -1);
    push(bl, 1);
    push(tl, -1);

    const outline = {
      corners: [tr, br, bl, tl],
      extent: p,
      polygon: `polygon(${poly.join(", ")})`,
      width: w,
      height: h,
      radius: r,
    };
    if (outlineCache.size > 256) outlineCache.delete(outlineCache.keys().next().value);
    outlineCache.set(key, outline);
    return outline;
  }

  function outlineField(px, py, outline) {
    const hw = outline.width / 2;
    const hh = outline.height / 2;
    const p = outline.extent;
    const ax = Math.abs(px);
    const ay = Math.abs(py);
    const qx = ax - (hw - p);
    const qy = ay - (hh - p);
    if (qx > 0 && qy > 0) {
      const run =
        px >= 0
          ? (py < 0 ? outline.corners[0] : outline.corners[1])
          : (py < 0 ? outline.corners[3] : outline.corners[2]);
      if (run.length === 0) {
        const dx = ax - hw;
        const dy = ay - hh;
        const distance = Math.hypot(dx, dy);
        return { d: distance, nx: dx / (distance || 1), ny: dy / (distance || 1) };
      }
      let best2 = Infinity;
      let bx = 0;
      let by = 0;
      let bnx = 0;
      let bny = 0;
      const n = run.length / 4;
      for (let k = 0; k < n - 1; k++) {
        const x1 = run[4 * k];
        const y1 = run[4 * k + 1];
        const ex = run[4 * k + 4] - x1;
        const ey = run[4 * k + 5] - y1;
        const len2 = ex * ex + ey * ey;
        const t = len2 > 1e-12 ? sat(((px - x1) * ex + (py - y1) * ey) / len2) : 0;
        const sqx = x1 + ex * t;
        const sqy = y1 + ey * t;
        const dx = px - sqx;
        const dy = py - sqy;
        const d2 = dx * dx + dy * dy;
        if (d2 < best2) {
          best2 = d2;
          bx = sqx;
          by = sqy;
          bnx = run[4 * k + 2];
          bny = run[4 * k + 3];
        }
      }
      const distance = Math.sqrt(best2);
      const delta = distance > 1e-5 ? 1 / distance : 0;
      const dx = px - bx;
      const dy = py - by;
      const direction = dx * bnx + dy * bny >= 0 ? 1 : -1;
      return {
        d: distance * direction,
        nx: distance > 1e-5 ? dx * delta * direction : bnx,
        ny: distance > 1e-5 ? dy * delta * direction : bny,
      };
    }
    if (qx > qy) return { d: qx - p, nx: Math.sign(px) || 1, ny: 0 };
    return { d: qy - p, nx: 0, ny: Math.sign(py) || 1 };
  }

  function resolveRadius(value, w, h) {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return 0;
    const r = value.trim().endsWith("%") ? (n / 100) * Math.min(w, h) : n;
    return Math.max(0, Math.min(r, w / 2, h / 2));
  }

  // --------------------------------------------------------------------------
  // Canvas map rendering (field + rim overlay)
  // --------------------------------------------------------------------------

  const pixelScale = (w, h) =>
    w * h > 250000 ? 0.5 : Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);

  function renderCanvases(w, h, radius, bezel, dark, tint) {
    try {
      const outline = squircleOutline(w, h, radius);
      const hw = w / 2;
      const hh = h / 2;
      const p = outline.extent;
      const bz = Math.max(1, Math.min(bezel, hw, hh));
      const k = pixelScale(w, h);
      const mw = Math.max(1, Math.round(w * k));
      const mh = Math.max(1, Math.round(h * k));

      const fieldCanvas = document.createElement("canvas");
      fieldCanvas.width = mw;
      fieldCanvas.height = mh;
      const fctx = fieldCanvas.getContext("2d");
      if (!fctx) return { field: null, overlay: null };
      const fimg = fctx.createImageData(mw, mh);

      const pad = 2;
      const bw = w + pad * 2;
      const bh = h + pad * 2;
      const ok = pixelScale(bw, bh);
      const omw = Math.max(1, Math.round(bw * ok));
      const omh = Math.max(1, Math.round(bh * ok));
      const overlayCanvas = document.createElement("canvas");
      overlayCanvas.width = omw;
      overlayCanvas.height = omh;
      const octx = overlayCanvas.getContext("2d");
      if (!octx) return { field: null, overlay: null };
      const oimg = octx.createImageData(omw, omh);

      for (let pass = 0; pass < 2; pass++) {
        const isField = pass === 0;
        const cw = isField ? w : bw;
        const ch = isField ? h : bh;
        const scale = isField ? k : ok;
        const width = isField ? mw : omw;
        const height = isField ? mh : omh;
        const data = (isField ? fimg : oimg).data;
        const aa = 1;

        for (let j = 0; j < height; j++) {
          const py = (j + 0.5) / scale - ch / 2;
          for (let i = 0; i < width; i++) {
            const px = (i + 0.5) / scale - cw / 2;
            const { d, nx, ny } = outlineField(px, py, outline);
            const o = (j * width + i) * 4;
            if (isField) {
              const coverage = sat(0.5 - d / aa);
              if (d < -(bz + 4)) {
                data[o] = 128;
                data[o + 1] = 128;
                data[o + 2] = 128;
                data[o + 3] = 255;
                continue;
              }
              const depth = sat(-d / bz);
              const edge = 1 - sat(sqrt((2 - depth) * depth));
              data[o] = Math.round(255 * (0.5 - nx * edge * 0.5));
              data[o + 1] = Math.round(255 * (0.5 - ny * edge * 0.5));
              data[o + 2] = 128;
              data[o + 3] = Math.round(255 * coverage);
            } else {
              const qx = Math.abs(px) - (hw - p);
              const qy = Math.abs(py) - (hh - p);
              if (Math.max(qx, qy) - p > pad + 6) continue;
              const coverage = sat(0.5 - d / aa);
              const directional = pow(sat((Math.abs(ny) - COS_SPREAD) / (1 - COS_SPREAD)), 1.25);
              const diffuseDir = pow(sat((Math.abs(ny) - COS_DIFFUSE) / (1 - COS_DIFFUSE)), 1.25);
              const stroke = sat((d + 0.9) / aa + 0.5) * sat(0.5 - d / aa);
              let specular = directional * stroke;
              specular = specular / (1 + 0.5 * (1 - specular));
              const diffuse = diffuseDir * 0.18 * pow(1 - sat(-d / 4.5), 2) * coverage;
              const highlight = sat(specular * (dark ? 0.82 : 1) + diffuse * (dark ? 0.4 : 1));
              const adjusted = d - 0.5;
              const falloff = 1 - sat(-adjusted / 0.5);
              const ramp = (falloff > 0 ? 1 : 0) * 0.25 + falloff * 0.75;
              const outlineBand =
                ramp * sat((adjusted + 0.5) / aa + 0.5) * sat(-adjusted / aa + 0.5);
              const wx = sat((nx - COS_SIDE) / (1 - COS_SIDE)) * outlineBand;
              const wy = sat((-nx - COS_SIDE) / (1 - COS_SIDE)) * outlineBand;
              const shade =
                (wx / (1 + 0.4 * (1 - wx)) + wy / (1 + 0.4 * (1 - wy))) * (dark ? 0.6 : 0.48);
              const alpha = highlight + shade * (1 - highlight);
              if (alpha <= 0.002) continue;
              if (tint) {
                const base = highlight / Math.max(alpha, 1e-5);
                data[o] = Math.round(255 * Math.min(1, base * (0.45 + 0.55 * tint[0])));
                data[o + 1] = Math.round(255 * Math.min(1, base * (0.45 + 0.55 * tint[1])));
                data[o + 2] = Math.round(255 * Math.min(1, base * (0.45 + 0.55 * tint[2])));
                data[o + 3] = Math.round(255 * alpha);
              } else {
                const light = ((dark ? 0.82 : 1) * highlight) / Math.max(alpha, 1e-5);
                data[o] = data[o + 1] = data[o + 2] = Math.round(255 * Math.min(1, light));
                data[o + 3] = Math.round(255 * alpha);
              }
            }
          }
        }
        (isField ? fctx : octx).putImageData(isField ? fimg : oimg, 0, 0);
      }
      return { field: fieldCanvas, overlay: overlayCanvas };
    } catch {
      return { field: null, overlay: null };
    }
  }

  // --------------------------------------------------------------------------
  // URL caches
  // --------------------------------------------------------------------------

  const mapCache = new Map();
  const CACHE_LIMIT = 48;

  function getMaps(w, h, radius, bezel, dark, tint, needField) {
    const key = `${w}x${h}|r${radius}|b${bezel}|${dark ? "d" : "l"}|${tint ? tint.join(",") : ""}|${needField ? "f" : "o"}`;
    const cached = mapCache.get(key);
    if (cached) return cached;
    const canvases = renderCanvases(w, h, radius, bezel, dark, tint);
    const result = {
      field: needField && canvases.field ? canvases.field.toDataURL("image/png") : "",
      overlay: canvases.overlay ? canvases.overlay.toDataURL("image/png") : "",
    };
    if (result.overlay || result.field) {
      mapCache.set(key, result);
      if (mapCache.size > CACHE_LIMIT) {
        mapCache.delete(mapCache.keys().next().value);
      }
    }
    return result;
  }

  // --------------------------------------------------------------------------
  // Shared hidden <svg> defs host
  // --------------------------------------------------------------------------

  let defsHost = null;
  const filterRefs = new Map();

  function host() {
    if (defsHost) return defsHost;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.style.position = "fixed";
    svg.style.width = "0";
    svg.style.height = "0";
    svg.style.overflow = "hidden";
    svg.style.pointerEvents = "none";
    document.body.appendChild(svg);
    defsHost = svg;
    return svg;
  }

  function acquireFilter(id, w, h, markup) {
    const existing = filterRefs.get(id);
    if (existing) {
      existing.count++;
      return;
    }
    const filter = document.createElementNS("http://www.w3.org/2000/svg", "filter");
    filter.setAttribute("id", id);
    filter.setAttribute("color-interpolation-filters", "sRGB");
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("x", "0");
    filter.setAttribute("y", "0");
    filter.setAttribute("width", String(w));
    filter.setAttribute("height", String(h));
    filter.innerHTML = markup;
    host().appendChild(filter);
    filterRefs.set(id, { el: filter, count: 1 });
  }

  function releaseFilter(id) {
    const entry = filterRefs.get(id);
    if (!entry) return;
    if (--entry.count <= 0) {
      entry.el.remove();
      filterRefs.delete(id);
    }
  }

  function filterMarkup(opts) {
    const { w, h, field, material, appearance, refraction, dispersion, tint, nested } = opts;
    const dark = appearance === "dark";
    const spec = material === "regular" ? (dark ? MATERIALS.regular.dark : MATERIALS.regular.light) : null;
    const parts = [
      `<feImage href="${field}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="field"/>`,
    ];
    let base = "SourceGraphic";
    if (spec) {
      parts.push(
        `<feGaussianBlur in="SourceGraphic" stdDeviation="${MATERIALS.regular.blur}" result="frost"/>`,
        `<feGaussianBlur in="SourceGraphic" stdDeviation="${spec.fillSigma}" result="fill"/>`,
        `<feBlend in="frost" in2="fill" mode="${dark ? "darken" : "lighten"}" result="blend"/>`,
        `<feComposite in="blend" in2="frost" operator="arithmetic" k2="${spec.fillOpacity}" k3="${1 - spec.fillOpacity}" result="mix"/>`
      );
      base = "mix";
    }
    if (dispersion > 0) {
      const s = refraction * 2;
      parts.push(
        `<feDisplacementMap in="${base}" in2="field" scale="${s * (1 + dispersion)}" xChannelSelector="R" yChannelSelector="G" result="dr"/>`,
        `<feDisplacementMap in="${base}" in2="field" scale="${s}" xChannelSelector="R" yChannelSelector="G" result="dg"/>`,
        `<feDisplacementMap in="${base}" in2="field" scale="${s * (1 - dispersion)}" xChannelSelector="R" yChannelSelector="G" result="db"/>`,
        `<feColorMatrix in="dr" type="matrix" values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0" result="r"/>`,
        `<feColorMatrix in="dg" type="matrix" values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0" result="g"/>`,
        `<feColorMatrix in="db" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0" result="b"/>`,
        `<feBlend in="r" in2="g" mode="screen" result="rg"/>`,
        `<feBlend in="rg" in2="b" mode="screen" result="refracted"/>`
      );
    } else {
      parts.push(
        `<feDisplacementMap in="${base}" in2="field" scale="${refraction * 2}" xChannelSelector="R" yChannelSelector="G" result="refracted"/>`
      );
    }
    const table = toneTable(material, appearance, nested);
    parts.push(
      `<feComponentTransfer in="refracted" result="tone"><feFuncR type="table" tableValues="${table}"/><feFuncG type="table" tableValues="${table}"/><feFuncB type="table" tableValues="${table}"/></feComponentTransfer>`
    );
    let color = "tone";
    if (material === "regular") {
      parts.push(`<feColorMatrix in="tone" type="saturate" values="${spec.tone[3]}" result="color"/>`);
      color = "color";
    }
    if (tint) {
      const body = material === "regular" ? 0.78 : 0.68;
      const rest = 1 - body;
      parts.push(
        `<feColorMatrix in="${color}" type="saturate" values="0" result="luminance"/>`,
        `<feComponentTransfer in="luminance" result="tinted">`,
        `<feFuncR type="linear" slope="${tint[0] * rest}" intercept="${tint[0] * body}"/>`,
        `<feFuncG type="linear" slope="${tint[1] * rest}" intercept="${tint[1] * body}"/>`,
        `<feFuncB type="linear" slope="${tint[2] * rest}" intercept="${tint[2] * body}"/>`,
        `<feFuncA type="linear" slope="${rest}" intercept="${body}"/>`,
        `</feComponentTransfer>`
      );
      color = "tinted";
    }
    parts.push(`<feComposite in="${color}" in2="field" operator="in"/>`);
    return parts.join("");
  }

  // --------------------------------------------------------------------------
  // applyLiquidGlass(element, options)
  // --------------------------------------------------------------------------

  const instances = new WeakMap();

  function applyLiquidGlass(element, options) {
    if (!element) return null;
    if (instances.has(element)) return instances.get(element);

    const opts = Object.assign(
      {
        material: "clear",
        appearance: "light",
        refraction: 24,
        bezel: 24,
        blur: 1,
        dispersion: 0,
        tint: undefined,
      },
      options || {}
    );

    const dark = opts.appearance === "dark";
    const tintRGB = tintChannels(opts.tint);
    const mode = detectMode();
    const nested = Boolean(element.parentElement && element.parentElement.closest("[data-liquid-glass]"));

    const prevPos = element.style.position;
    const prevIso = element.style.isolation;
    const computedPos = getComputedStyle(element).position;
    if (computedPos === "static") {
      element.style.position = "relative";
    }
    element.style.isolation = "isolate";
    element.setAttribute("data-liquid-glass", mode);

    const makeLayer = () => {
      const span = document.createElement("span");
      span.setAttribute("aria-hidden", "true");
      span.setAttribute("data-lg-layer", "");
      span.style.position = "absolute";
      span.style.inset = "0";
      span.style.zIndex = "-1";
      span.style.borderRadius = "inherit";
      span.style.pointerEvents = "none";
      return span;
    };

    const lens = makeLayer();
    const overlay = makeLayer();
    overlay.style.inset = "-2px";
    overlay.style.borderRadius = "0";
    overlay.style.backgroundSize = "100% 100%";
    overlay.style.backgroundRepeat = "no-repeat";

    const tintFill = makeLayer();
    tintFill.style.backgroundColor = "rgba(255,255,255,0.12)";

    // Insert as the first three children: lens (bottom) -> tint -> overlay rim (top)
    element.insertBefore(overlay, element.firstChild);
    element.insertBefore(tintFill, element.firstChild);
    element.insertBefore(lens, element.firstChild);

    let raf = 0;
    let lastKey = "";
    let heldFilter = null;

    function build() {
      raf = 0;
      const w = Math.round(element.offsetWidth);
      const h = Math.round(element.offsetHeight);
      if (w < 2 || h < 2) return;
      const radius = Math.round(resolveRadius(getComputedStyle(element).borderTopLeftRadius, w, h));
      const sizeKey = `${w}x${h}|r${radius}`;
      if (sizeKey === lastKey) return;
      lastKey = sizeKey;

      const bz = Math.round(opts.bezel != null ? opts.bezel : Math.min(32, Math.min(w, h) / 2));
      const outline = squircleOutline(w, h, radius);
      const maps = getMaps(w, h, radius, bz, dark, tintRGB, mode === "refract");

      lens.style.clipPath = outline.polygon;
      lens.style.webkitClipPath = outline.polygon;

      if (maps.overlay) {
        overlay.style.backgroundImage = `url(${maps.overlay})`;
      }

      if (mode === "refract" && maps.field) {
        const filterId = `lgf${w}x${h}r${radius}b${bz}f${Math.round(opts.refraction * 10)}${dark ? "d" : "l"}${opts.material === "regular" ? "R" : "C"}${opts.tint || ""}p${Math.round(opts.dispersion * 100)}${nested ? "n" : ""}`
          .replace(/[^a-zA-Z0-9-]/g, "");
        const markup = filterMarkup({
          w,
          h,
          field: maps.field,
          material: opts.material,
          appearance: opts.appearance,
          refraction: opts.refraction,
          dispersion: opts.dispersion,
          tint: tintRGB,
          nested,
        });
        if (heldFilter && heldFilter !== filterId) releaseFilter(heldFilter);
        acquireFilter(filterId, w, h, markup);
        heldFilter = filterId;
        const backdrop = `url(#${filterId})${opts.blur > 0 ? ` blur(${opts.blur}px)` : ""}`;
        lens.style.backdropFilter = backdrop;
        lens.style.webkitBackdropFilter = backdrop;
      } else {
        if (heldFilter) {
          releaseFilter(heldFilter);
          heldFilter = null;
        }
        const fallback = "blur(10px) saturate(1.2) brightness(1.05)";
        lens.style.backdropFilter = fallback;
        lens.style.webkitBackdropFilter = fallback;
      }
    }

    const observer = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(build);
    });
    build();
    observer.observe(element);

    const api = {
      rebuild: build,
      destroy() {
        observer.disconnect();
        cancelAnimationFrame(raf);
        if (heldFilter) {
          releaseFilter(heldFilter);
          heldFilter = null;
        }
        lens.remove();
        overlay.remove();
        tintFill.remove();
        element.style.position = prevPos;
        element.style.isolation = prevIso;
        element.removeAttribute("data-liquid-glass");
        instances.delete(element);
      },
    };
    instances.set(element, api);
    return api;
  }

  global.LiquidGlass = {
    detectEngine,
    detectMode,
    squircleOutline,
    outlineField,
    renderCanvases,
    toneTable,
    filterMarkup,
    applyLiquidGlass,
  };
  global.applyLiquidGlass = applyLiquidGlass;
})(window);
