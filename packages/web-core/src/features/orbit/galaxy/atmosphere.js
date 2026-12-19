export function createAtmosphere(canvas) {
  const ctx = canvas.getContext('2d');
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const mix = (a, b, k) => a + (b - a) * k;
  const ss = (a, b, x) => {
    const k = clamp((x - a) / (b - a), 0, 1);
    return k * k * (3 - 2 * k);
  };

  let lastHex = '';
  let accRGB = [96, 168, 224];
  const parseHex = (hex) => {
    if (hex === lastHex) return accRGB;
    lastHex = hex;
    let s = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (s.length === 6) {
      const r = parseInt(s.slice(0, 2), 16);
      const g = parseInt(s.slice(2, 4), 16);
      const b = parseInt(s.slice(4, 6), 16);
      if (r === r && g === g && b === b) {
        accRGB = [r, g, b];
        return accRGB;
      }
    }
    accRGB = [96, 168, 224];
    return accRGB;
  };

  const makeRng = (seed) => {
    let s = seed | 0;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  const hash2 = (ix, iy, seed) => {
    let n =
      (Math.imul(ix, 374761393) +
        Math.imul(iy, 668265263) +
        Math.imul(seed, 1442695041)) |
      0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };

  const vnoise = (x, y, seed) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = hash2(ix, iy, seed);
    const b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed);
    const d = hash2(ix + 1, iy + 1, seed);
    return mix(mix(a, b, ux), mix(c, d, ux), uy);
  };

  const fbm = (x, y, seed, oct) => {
    let val = 0;
    let amp = 0.5;
    let norm = 0;
    let px = x;
    let py = y;
    for (let i = 0; i < oct; i++) {
      val += vnoise(px, py, seed + i * 29) * amp;
      norm += amp;
      const nx = (px * 0.8 - py * 0.6) * 2.02 + 13.7;
      const ny = (px * 0.6 + py * 0.8) * 2.02 + 7.3;
      px = nx;
      py = ny;
      amp *= 0.5;
    }
    return val / norm;
  };

  const makeCloudSprite = (sz, seed, c0, c1, c2, boost) => {
    const oc = document.createElement('canvas');
    oc.width = sz;
    oc.height = sz;
    const octx = oc.getContext('2d');
    const img = octx.createImageData(sz, sz);
    const data = img.data;
    const inv = 2 / (sz - 1);
    for (let y = 0; y < sz; y++) {
      const uy = (y * inv - 1) * 1.1;
      for (let x = 0; x < sz; x++) {
        const ux = x * inv - 1;
        const r2 = ux * ux + uy * uy;
        if (r2 >= 1) continue;
        const mask = (1 - r2) * (1 - r2);
        const wx = fbm(ux * 2.0 + 3.1, uy * 2.0 + 1.7, seed, 2) - 0.5;
        const wy = fbm(ux * 2.0 + 7.4, uy * 2.0 + 5.2, seed + 17, 2) - 0.5;
        const sx = (ux + wx * 0.44) * 2.5 + 11.3;
        const sy = (uy + wy * 0.44) * 2.5 + 4.9;
        const n = fbm(sx, sy, seed + 41, 4);
        const dens = clamp((n * 1.18 + mask * 0.84 - 0.64) * 2.25, 0, 1) * mask;
        if (dens <= 0.004) continue;
        const nSun = fbm(sx + 0.36, sy - 0.28, seed + 41, 3);
        const slope = clamp(
          (n - nSun) * 2.7 + 0.52 + ux * 0.16 - uy * 0.24,
          0,
          1
        );
        const lit = clamp(
          slope * slope * (3 - 2 * slope) + (1 - dens) * mask * 0.22,
          0,
          1
        );
        let r, g, b;
        if (lit < 0.5) {
          const k = lit * 2;
          r = mix(c0[0], c1[0], k);
          g = mix(c0[1], c1[1], k);
          b = mix(c0[2], c1[2], k);
        } else {
          const k = (lit - 0.5) * 2;
          r = mix(c1[0], c2[0], k);
          g = mix(c1[1], c2[1], k);
          b = mix(c1[2], c2[2], k);
        }
        const idx = (y * sz + x) * 4;
        data[idx] = r | 0;
        data[idx + 1] = g | 0;
        data[idx + 2] = b | 0;
        data[idx + 3] = (clamp(dens * boost, 0, 1) * 255) | 0;
      }
    }
    octx.putImageData(img, 0, 0);
    return oc;
  };

  const makeBokehSprite = (sz) => {
    const oc = document.createElement('canvas');
    oc.width = sz;
    oc.height = sz;
    const octx = oc.getContext('2d');
    const c = sz * 0.5;
    const g = octx.createRadialGradient(c, c, c * 0.1, c, c, c);
    g.addColorStop(0, 'rgba(238,204,184,0.28)');
    g.addColorStop(0.68, 'rgba(180,206,232,0.18)');
    g.addColorStop(0.86, 'rgba(242,202,174,0.42)');
    g.addColorStop(1, 'rgba(160,196,232,0)');
    octx.fillStyle = g;
    octx.fillRect(0, 0, sz, sz);
    return oc;
  };

  const SPRITE_SZ = 128;
  const sprites = [
    makeCloudSprite(
      SPRITE_SZ,
      101,
      [54, 82, 118],
      [164, 130, 138],
      [240, 186, 150],
      1.1
    ),
    makeCloudSprite(
      SPRITE_SZ,
      211,
      [38, 64, 102],
      [96, 136, 176],
      [226, 182, 158],
      1.05
    ),
    makeCloudSprite(
      SPRITE_SZ,
      317,
      [70, 106, 146],
      [196, 152, 136],
      [242, 194, 160],
      1.0
    ),
  ];
  const bokehSprite = makeBokehSprite(48);

  const rng = makeRng(42071);
  const backClouds = [];
  for (let i = 0; i < 34; i++) {
    const z = 0.08 + (i / 33) * 0.84 + (rng() - 0.5) * 0.04;
    const nearPeak = 1 - Math.min(1, Math.abs(z - 0.52) / 0.42);
    backClouds.push({
      z,
      ang: i * 2.39996 + (rng() - 0.5) * 0.45,
      rad: mix(0.32 + rng() * 0.34, 0.14 + rng() * 0.3, nearPeak),
      sz: 0.34 + rng() * 0.28 + nearPeak * 0.14,
      sp: i % 3,
      rot: rng() * Math.PI * 2,
      spin: (rng() - 0.5) * 0.45,
      swirl: (rng() - 0.5) * 0.32,
      dx: (rng() - 0.5) * 0.16,
      dy: (rng() - 0.5) * 0.12,
      op: 0.58 + rng() * 0.34,
    });
  }
  backClouds.sort((a, b) => b.z - a.z);

  const foreClouds = [];
  for (let i = 0; i < 18; i++) {
    const z = 0.24 + (i / 17) * 0.52 + (rng() - 0.5) * 0.03;
    const nearPeak = 1 - Math.min(1, Math.abs(z - 0.52) / 0.28);
    foreClouds.push({
      z,
      ang: i * 2.39996 + 1.1 + (rng() - 0.5) * 0.5,
      rad: mix(0.28 + rng() * 0.24, 0.03 + rng() * 0.26, nearPeak),
      sz: 0.42 + rng() * 0.26 + nearPeak * 0.18,
      sp: (i + 1) % 3,
      rot: rng() * Math.PI * 2,
      spin: (rng() - 0.5) * 0.38,
      swirl: (rng() - 0.5) * 0.24,
      dx: (rng() - 0.5) * 0.22,
      dy: (rng() - 0.5) * 0.16,
      op: 0.44 + rng() * 0.3,
    });
  }
  foreClouds.sort((a, b) => b.z - a.z);

  const sparks = [];
  for (let i = 0; i < 66; i++) {
    sparks.push({
      ang: rng() * Math.PI * 2,
      rBase: 0.24 + rng() * 0.32,
      ph: rng(),
      spd: 2.1 + rng() * 2.5,
      len: 0.55 + rng() * 0.95,
      curve: (rng() - 0.5) * 0.28,
      lw: 0.9 + rng() * 1.5,
      kind: i % 5,
      op: 0.45 + rng() * 0.55,
    });
  }

  const bokehs = [];
  for (let i = 0; i < 16; i++) {
    bokehs.push({
      x: 0.12 + rng() * 0.76,
      y: 0.12 + rng() * 0.76,
      sz: 0.025 + rng() * 0.065,
      px: (rng() - 0.5) * 0.26,
      py: (rng() - 0.5) * 0.18,
      op: 0.08 + rng() * 0.14,
    });
  }

  const drawClouds = (list, t, master, alphaMul, w, h, cx, cy, diag, minD) => {
    const half = SPRITE_SZ * 0.5;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const rel = c.z - t;
      if (rel > 0.44 || rel < -0.18) continue;
      const fade =
        ss(0.44, 0.2, rel) * ss(-0.18, 0.02, rel) * master * alphaMul * c.op;
      if (fade < 0.004) continue;
      const persp = 0.28 / Math.max(0.06, rel + 0.2);
      const dt = t - 0.52;
      const a = c.ang + dt * c.swirl;
      const px = cx + Math.cos(a) * c.rad * diag * persp + dt * c.dx * w;
      const py = cy + Math.sin(a) * c.rad * diag * 0.78 * persp + dt * c.dy * h;
      const radPx = c.sz * minD * persp;
      if (px + radPx < 0 || px - radPx > w || py + radPx < 0 || py - radPx > h)
        continue;
      const rot = c.rot + dt * c.spin;
      const cs = Math.cos(rot);
      const sn = Math.sin(rot);
      const k = (radPx * 2) / SPRITE_SZ;
      ctx.globalAlpha = fade > 1 ? 1 : fade;
      ctx.setTransform(cs * k, sn * k, -sn * k, cs * k, px, py);
      ctx.drawImage(sprites[c.sp], -half, -half);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };

  return function draw(t, accent) {
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    if (!Number.isFinite(t) || t <= 0 || t >= 1) return;

    const [ar, ag, ab] = parseHex(accent);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const diag = Math.hypot(w, h);
    const minD = Math.min(w, h);
    const dt = t - 0.52;

    const master = ss(0, 0.12, t) * ss(1, 0.88, t);
    const outerHaze = ss(0, 0.36, t) * ss(1, 0.62, t);
    const veilA = ss(0.18, 0.495, t) * ss(0.84, 0.545, t);
    const plasmaEnv = ss(0.06, 0.34, t) * ss(0.68, 0.42, t);
    const lensEnv = ss(0.12, 0.44, t) * ss(0.92, 0.58, t);

    if (outerHaze > 0.002) {
      const hr = mix(68, ar, 0.24) | 0;
      const hg = mix(112, ag, 0.24) | 0;
      const hb = mix(164, ab, 0.24) | 0;
      const rg = ctx.createRadialGradient(
        cx + dt * w * 0.08,
        cy,
        diag * 0.14,
        cx,
        cy,
        diag * 0.62
      );
      rg.addColorStop(0, `rgba(${hr},${hg},${hb},0)`);
      rg.addColorStop(
        0.62,
        `rgba(${hr},${hg},${hb},${(outerHaze * 0.26).toFixed(3)})`
      );
      rg.addColorStop(
        1,
        `rgba(${mix(40, ar, 0.18) | 0},${mix(72, ag, 0.18) | 0},${mix(114, ab, 0.18) | 0},${(outerHaze * 0.58).toFixed(3)})`
      );
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, w, h);
    }

    drawClouds(backClouds, t, master, 0.92, w, h, cx, cy, diag, minD);

    if (veilA > 0.002) {
      const b0r = mix(46, ar, 0.14) | 0;
      const b0g = mix(76, ag, 0.14) | 0;
      const b0b = mix(118, ab, 0.14) | 0;
      const b1r = mix(92, ar, 0.12) | 0;
      const b1g = mix(132, ag, 0.12) | 0;
      const b1b = mix(174, ab, 0.12) | 0;
      const p0r = mix(228, ar, 0.07) | 0;
      const p0g = mix(162, ag, 0.07) | 0;
      const p0b = mix(132, ab, 0.07) | 0;
      const p1r = mix(242, ar, 0.05) | 0;
      const p1g = mix(190, ag, 0.05) | 0;
      const p1b = mix(154, ab, 0.05) | 0;

      const gx0 = w * (0.08 + dt * 0.14);
      const gy0 = h * (0.05 - dt * 0.1);
      const gx1 = w * (0.94 + dt * 0.1);
      const gy1 = h * (0.92 - dt * 0.08);
      const lg = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
      lg.addColorStop(0, `rgb(${b0r},${b0g},${b0b})`);
      lg.addColorStop(0.36, `rgb(${b1r},${b1g},${b1b})`);
      lg.addColorStop(0.7, `rgb(${p0r},${p0g},${p0b})`);
      lg.addColorStop(1, `rgb(${p1r},${p1g},${p1b})`);
      ctx.globalAlpha = veilA;
      ctx.fillStyle = lg;
      ctx.fillRect(0, 0, w, h);

      const sx = w * (0.64 - dt * 0.24);
      const sy = h * (0.38 + dt * 0.16);
      const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, diag * 0.56);
      sg.addColorStop(0, 'rgba(244,194,158,0.62)');
      sg.addColorStop(0.45, 'rgba(232,164,128,0.22)');
      sg.addColorStop(1, 'rgba(66,104,148,0)');
      ctx.globalAlpha = veilA;
      ctx.fillStyle = sg;
      ctx.fillRect(0, 0, w, h);

      const cx2 = w * (0.2 + dt * 0.16);
      const cy2 = h * (0.78 - dt * 0.12);
      const cg = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, diag * 0.48);
      cg.addColorStop(0, `rgba(${b0r},${b0g},${b0b},0.48)`);
      cg.addColorStop(1, `rgba(${b1r},${b1g},${b1b},0)`);
      ctx.fillStyle = cg;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }

    drawClouds(foreClouds, t, master, 0.86, w, h, cx, cy, diag, minD);

    if (plasmaEnv > 0.004) {
      const pAtt = plasmaEnv * (1 - veilA * 0.42);
      ctx.globalCompositeOperation = 'screen';
      const bow = ctx.createRadialGradient(
        cx,
        cy,
        diag * 0.32,
        cx,
        cy,
        diag * 0.62
      );
      bow.addColorStop(0, 'rgba(240,148,96,0)');
      bow.addColorStop(
        0.72,
        `rgba(${mix(236, ar, 0.18) | 0},${mix(142, ag, 0.18) | 0},${mix(96, ab, 0.18) | 0},${(pAtt * 0.22).toFixed(3)})`
      );
      bow.addColorStop(
        1,
        `rgba(${mix(124, ar, 0.45) | 0},${mix(178, ag, 0.45) | 0},${mix(236, ab, 0.45) | 0},${(pAtt * 0.34).toFixed(3)})`
      );
      ctx.fillStyle = bow;
      ctx.fillRect(0, 0, w, h);

      const scaleW = minD / 900;
      const ionR = mix(128, ar, 0.55) | 0;
      const ionG = mix(200, ag, 0.55) | 0;
      const ionB = mix(244, ab, 0.55) | 0;
      ctx.lineCap = 'round';
      for (let i = 0; i < sparks.length; i++) {
        const s = sparks[i];
        const p = (((t * s.spd + s.ph) % 1) + 1) % 1;
        const sf = Math.sin(p * Math.PI) * pAtt * s.op;
        if (sf < 0.015) continue;
        const p0 = Math.max(0, p - s.len * (0.045 + p * 0.08));
        const r1 = (s.rBase + p * p * 0.56) * diag;
        const r0 = (s.rBase + p0 * p0 * 0.56) * diag;
        const a1 = s.ang + p * s.curve;
        const a0 = s.ang + p0 * s.curve;
        const x0 = cx + Math.cos(a0) * r0;
        const y0 = cy + Math.sin(a0) * r0 * 0.84;
        const x1 = cx + Math.cos(a1) * r1;
        const y1 = cy + Math.sin(a1) * r1 * 0.84;
        let cr, cg, cb;
        if (s.kind === 0) {
          cr = ionR;
          cg = ionG;
          cb = ionB;
        } else if (s.kind === 1) {
          cr = 244;
          cg = 194;
          cb = 146;
        } else {
          cr = 246;
          cg = 144;
          cb = 88;
        }
        const lw = s.lw * (0.6 + p * 0.9) * Math.max(0.75, scaleW);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${(sf * 0.28).toFixed(3)})`;
        ctx.lineWidth = lw * 3.1;
        ctx.stroke();
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${(sf * 0.85).toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    if (lensEnv > 0.004) {
      ctx.globalCompositeOperation = 'screen';
      const streakA = lensEnv * (1 - veilA * 0.35);
      const lx = cx - dt * w * 0.24;
      const ly = cy - h * 0.06 + dt * h * 0.14;
      const sh = minD * 0.055;
      const ag1 = ctx.createLinearGradient(0, ly, w, ly);
      const lr = mix(118, ar, 0.42) | 0;
      const lgc = mix(168, ag, 0.42) | 0;
      const lb = mix(226, ab, 0.42) | 0;
      ag1.addColorStop(0, `rgba(${lr},${lgc},${lb},0)`);
      ag1.addColorStop(
        clamp(lx / w, 0.15, 0.85),
        `rgba(${lr},${lgc},${lb},${(streakA * 0.2).toFixed(3)})`
      );
      ag1.addColorStop(1, `rgba(${lr},${lgc},${lb},0)`);
      ctx.fillStyle = ag1;
      ctx.fillRect(0, ly - sh * 0.5, w, sh);

      const ag2 = ctx.createLinearGradient(
        lx - w * 0.38,
        ly,
        lx + w * 0.38,
        ly
      );
      ag2.addColorStop(0, 'rgba(242,184,146,0)');
      ag2.addColorStop(0.5, `rgba(242,184,146,${(streakA * 0.24).toFixed(3)})`);
      ag2.addColorStop(1, 'rgba(242,184,146,0)');
      ctx.fillStyle = ag2;
      ctx.fillRect(lx - w * 0.38, ly - sh * 0.18, w * 0.76, sh * 0.36);

      for (let i = 0; i < bokehs.length; i++) {
        const b = bokehs[i];
        const bx = (b.x + dt * b.px) * w;
        const by = (b.y + dt * b.py) * h;
        const bs = b.sz * minD * (0.85 + lensEnv * 0.35);
        ctx.globalAlpha = b.op * lensEnv * (1 - veilA * 0.4);
        ctx.drawImage(bokehSprite, bx - bs * 0.5, by - bs * 0.5, bs, bs);
      }

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      const vigA = lensEnv * (1 - veilA * 0.65) * 0.34;
      if (vigA > 0.005) {
        const vg = ctx.createRadialGradient(
          cx,
          cy,
          diag * 0.34,
          cx,
          cy,
          diag * 0.66
        );
        vg.addColorStop(0, 'rgba(18,32,54,0)');
        vg.addColorStop(1, `rgba(18,32,54,${vigA.toFixed(3)})`);
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, w, h);
      }
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
}
