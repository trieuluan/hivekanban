import { civilian, position, progress } from './lanes';
import { districts, matchesProject } from './projects';
import { makeAssets } from './station.js';

function plasma(ctx, x, y, r, time, alert) {
  ctx.save();
  const a = alert ? 1 : 0,
    t = time || 0,
    P = Math.PI,
    T = P * 2;
  const p = 0.5 + 0.5 * Math.sin(t * (2.4 + a * 3.6));
  ctx.translate(x, y);
  ctx.globalCompositeOperation = 'lighter';
  const ar = r * (1.6 + p * (0.15 + a * 0.2) + a * 0.3);
  const g0 = ctx.createRadialGradient(0, 0, r * 0.1, 0, 0, ar);
  g0.addColorStop(0, `rgba(255,245,210,${0.55 + a * 0.2})`);
  g0.addColorStop(
    0.38,
    `rgba(255,${155 - a * 35},30,${0.3 + p * 0.15 + a * 0.2})`
  );
  g0.addColorStop(0.72, `rgba(255,${95 - a * 40},10,${0.12 + a * 0.12})`);
  g0.addColorStop(1, 'rgba(255,80,0,0)');
  ctx.fillStyle = g0;
  ctx.beginPath();
  ctx.arc(0, 0, ar, 0, T);
  ctx.fill();
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const rr = r * (1.06 + i * 0.16),
      sp = (i % 2 ? -1 : 1) * (0.55 + i * 0.25 + a * 0.4),
      ang = t * sp + i * 2.1;
    ctx.strokeStyle = `rgba(255,${205 - i * 25 - a * 30},${115 - i * 20},${0.35 + p * 0.2 + a * 0.2})`;
    ctx.lineWidth = Math.max(1, r * (0.044 - i * 0.008));
    ctx.beginPath();
    ctx.arc(0, 0, rr, ang, ang + P * (0.55 + i * 0.1));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, rr, ang + P, ang + P * (1.28 + i * 0.08));
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  const hr = r * 0.82,
    rot = P / 6 + Math.sin(t * 0.6) * 0.04,
    vx = [],
    vy = [];
  for (let i = 0; i < 6; i++) {
    const th = rot + (i * P) / 3;
    vx[i] = Math.cos(th) * hr;
    vy[i] = Math.sin(th) * hr;
  }
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6,
      sh = 0.5 + 0.5 * Math.sin(t * 1.8 + i * 1.05);
    ctx.fillStyle = `hsla(${34 - a * 14 + sh * 8},100%,${42 + sh * 22 + p * 8 + a * 8}%,0.88)`;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(vx[i], vy[i]);
    ctx.lineTo(vx[j], vy[j]);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = `rgba(255,235,175,${0.5 + p * 0.25})`;
  ctx.lineWidth = Math.max(0.8, r * 0.032);
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    ctx.moveTo(0, 0);
    ctx.lineTo(vx[i], vy[i]);
  }
  ctx.stroke();
  ctx.strokeStyle = `rgba(255,${225 - a * 30},145,${0.8 + a * 0.2})`;
  ctx.lineWidth = Math.max(1.1, r * 0.055);
  ctx.beginPath();
  for (let i = 0; i < 6; i++)
    i ? ctx.lineTo(vx[i], vy[i]) : ctx.moveTo(vx[i], vy[i]);
  ctx.closePath();
  ctx.stroke();
  ctx.globalCompositeOperation = 'lighter';
  const cr = r * (0.44 + p * (0.08 + a * 0.08) + a * 0.1);
  const g1 = ctx.createRadialGradient(0, 0, 0, 0, 0, cr);
  g1.addColorStop(0, 'rgba(255,255,255,1)');
  g1.addColorStop(0.45, `rgba(255,250,220,${0.9 + a * 0.1})`);
  g1.addColorStop(0.8, `rgba(255,${185 - a * 35},60,0.45)`);
  g1.addColorStop(1, 'rgba(255,140,0,0)');
  ctx.fillStyle = g1;
  ctx.beginPath();
  ctx.arc(0, 0, cr, 0, T);
  ctx.fill();
  for (let i = 0; i < 9; i++) {
    const ang = i * 2.39996 + t * (0.7 + (i % 3) * 0.35) * (i % 2 ? 1 : -1);
    const pr = r * (0.92 + (i % 4) * 0.16 + 0.06 * Math.sin(t * 2.2 + i));
    ctx.fillStyle = `rgba(255,${240 - a * 20},195,${0.45 + 0.45 * Math.sin(t * 3 + i * 1.7)})`;
    ctx.beginPath();
    ctx.arc(
      Math.cos(ang) * pr,
      Math.sin(ang) * pr,
      Math.max(0.9, r * (0.032 + (i % 3) * 0.012)),
      0,
      T
    );
    ctx.fill();
  }
  ctx.restore();
}

// Native canvas renderer adapted from the Orbit A+ flight prototype.
import {
  density,
  frameInterval,
  nextFrame,
  subscribeGraphics,
} from '../graphics';
import worlds from './worlds.json';
import { clamp, lerp, terrain as generate } from './terrain.js';
export function createGalaxy(root, notify, ui) {
  const canvas = root.querySelector('#galaxyCanvas');
  const mini = root.querySelector('#railMiniPlanet').getContext('2d');
  const hud = root.querySelectorAll(
    '.hud-header,.bottom-rail,.controls-hint,.orbit-pages,.g2-hangar'
  );
  let PROJECTS = [],
    raf = 0,
    disposed = false,
    active = false,
    ready = false;
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  const resources = worlds.map((w) => {
    const cache = document.createElement('canvas');
    cache.width = cache.height = 164;
    const cacheCtx = cache.getContext('2d');
    return {
      ...w,
      cache,
      cacheCtx,
      cacheImg: cacheCtx.createImageData(164, 164),
      hasRings: w.planetType === 'gas_ringed',
    };
  });
  const SPHERE_SIZE = 164;
  const SPHERE_R = 76;

  // Shared unit sphere pixel table for ultra-fast re-lighting
  const sphereLUT = makeLUT(SPHERE_SIZE, SPHERE_R);
  function makeLUT(SPHERE_SIZE, SPHERE_R) {
    const cx = SPHERE_SIZE * 0.5;
    const cy = SPHERE_SIZE * 0.5;
    const size = SPHERE_SIZE ** 2;
    let count = 0;
    const pixIdx = new Int32Array(size);
    const nxArr = new Float32Array(size);
    const nyArr = new Float32Array(size);
    const nzArr = new Float32Array(size);
    const latArr = new Float32Array(size);
    const lonArr = new Float32Array(size);
    const alphaArr = new Float32Array(size);
    const fresnelArr = new Float32Array(size);

    for (let y = 0; y < SPHERE_SIZE; y++) {
      for (let x = 0; x < SPHERE_SIZE; x++) {
        const dx = (x + 0.5 - cx) / SPHERE_R;
        const dy = (cy - (y + 0.5)) / SPHERE_R; // +Y up
        const d2 = dx * dx + dy * dy;
        const dist = Math.sqrt(d2);
        if (dist > 1.022) continue;
        const edgeAlpha =
          dist <= 0.985 ? 1 : clamp((1.022 - dist) / 0.037, 0, 1);
        const clampedD2 = Math.min(d2, 0.9999);
        const nz = Math.sqrt(1 - clampedD2);
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + nz * nz);
        const nx = dx * inv,
          ny = dy * inv,
          nzz = nz * inv;

        pixIdx[count] = (y * SPHERE_SIZE + x) * 4;
        nxArr[count] = nx;
        nyArr[count] = ny;
        nzArr[count] = nzz;
        latArr[count] = Math.asin(clamp(ny, -1, 1));
        lonArr[count] = Math.atan2(nx, nzz);
        alphaArr[count] = edgeAlpha;
        fresnelArr[count] = Math.pow(1 - nzz, 2.65);
        count++;
      }
    }
    return {
      count,
      pixIdx: pixIdx,
      nx: nxArr,
      ny: nyArr,
      nz: nzArr,
      lat: latArr,
      lon: lonArr,
      alpha: alphaArr,
      fresnel: fresnelArr,
    };
  }
  function shadePlanetCache(
    planet,
    lx,
    ly,
    lz,
    spinAngle,
    lut = sphereLUT,
    TEX_W = 256,
    TEX_H = 128
  ) {
    const tex = planet.tex;
    const albedo = tex.albedo;
    const emissive = tex.emissive;
    const specMap = tex.spec;
    const bumpMap = tex.bump;
    const img = planet.cacheImg;
    const data = img.data;
    const rim = planet.rimColor;

    // Halfway vector for Blinn-Phong specular (view vector is (0, 0, 1))
    const hx0 = lx,
      hy0 = ly,
      hz0 = lz + 1;
    const hLen = Math.hypot(hx0, hy0, hz0) || 1;
    const hx = hx0 / hLen,
      hy = hy0 / hLen,
      hz = hz0 / hLen;

    const inv2Pi = 1 / (Math.PI * 2);
    const invPi = 1 / Math.PI;
    const count = lut.count;
    const pixIdx = lut.pixIdx;
    const nxArr = lut.nx;
    const nyArr = lut.ny;
    const nzArr = lut.nz;
    const latArr = lut.lat;
    const lonArr = lut.lon;
    const alphaArr = lut.alpha;
    const fresnelArr = lut.fresnel;

    for (let k = 0; k < count; k++) {
      let nx = nxArr[k],
        ny = nyArr[k],
        nz = nzArr[k];
      let u = (lonArr[k] + spinAngle) * inv2Pi + 0.5;
      u = u - Math.floor(u);
      const v = 0.5 - latArr[k] * invPi;

      const tx = Math.min(TEX_W - 1, (u * TEX_W) | 0);
      const ty = Math.min(TEX_H - 1, (v * TEX_H) | 0);
      const tIdx = ty * TEX_W + tx;
      const tIdx3 = tIdx * 3;

      // Subtle micro-bump normal perturbation from cached heightmap
      const txR = (tx + 1) & (TEX_W - 1);
      const tyD = ty + 1 < TEX_H ? ty + 1 : ty;
      const dHdx = (bumpMap[ty * TEX_W + txR] - bumpMap[tIdx]) * 0.55;
      const dHdy = (bumpMap[tyD * TEX_W + tx] - bumpMap[tIdx]) * 0.55;
      nx -= dHdx;
      ny += dHdy;

      const ndlRaw = nx * lx + ny * ly + nz * lz;
      const ndl = ndlRaw > 0 ? ndlRaw : 0;
      // Soft atmospheric wrap + crisp terminator contrast
      const diffuse = Math.pow(ndl, 0.84) * 1.12;
      const ambient = 0.21;
      // Warm twilight scattering right along terminator band
      const twilight = Math.exp(-Math.pow((ndlRaw - 0.04) * 5.2, 2)) * 0.2;

      // Specular glint
      const ndh = nx * hx + ny * hy + nz * hz;
      const spStrength = specMap[tIdx] / 255;
      const specGlint =
        ndh > 0 && ndl > 0.02 ? Math.pow(ndh, 28) * spStrength * 0.92 : 0;

      // Sun-biased Fresnel atmospheric rim
      const sunRimBias = clamp(ndlRaw * 0.85 + 0.52, 0.06, 1.0);
      const rimAmt = fresnelArr[k] * sunRimBias * 0.88;

      // Emissive shines strongest on night hemisphere
      const nightFactor = clamp(1 - ndl * 1.75, 0.25, 1.0);
      const ar = albedo[tIdx3],
        ag = albedo[tIdx3 + 1],
        ab = albedo[tIdx3 + 2];
      const er = emissive[tIdx3],
        eg = emissive[tIdx3 + 1],
        eb = emissive[tIdx3 + 2];

      const light = ambient + diffuse;
      let r =
        ar * light +
        twilight * (rim[0] * 0.72 + 55) +
        specGlint * 255 +
        rim[0] * rimAmt +
        er * nightFactor;
      let g =
        ag * light +
        twilight * (rim[1] * 0.65 + 22) +
        specGlint * 246 +
        rim[1] * rimAmt +
        eg * nightFactor;
      let b =
        ab * light +
        twilight * (rim[2] * 0.72 + 12) +
        specGlint * 238 +
        rim[2] * rimAmt +
        eb * nightFactor;

      const p = pixIdx[k];
      data[p] = r > 255 ? 255 : r < 0 ? 0 : r;
      data[p + 1] = g > 255 ? 255 : g < 0 ? 0 : g;
      data[p + 2] = b > 255 ? 255 : b < 0 ? 0 : b;
      data[p + 3] = (alphaArr[k] * 255) | 0;
    }

    planet.cacheCtx.putImageData(img, 0, 0);
  }

  /* =========================================================================
     PROCEDURAL VOLUMETRIC SUN CACHE
     ========================================================================= */
  const bgCanvas = document.createElement('canvas');
  const bgCtx = bgCanvas.getContext('2d');

  function buildSpaceBackdrop(W, H) {
    bgCanvas.width = W;
    bgCanvas.height = H;
    const c = bgCtx;

    // 1. Deep charcoal-obsidian outer space base
    const baseGrad = c.createRadialGradient(
      W * 0.5,
      H * 0.48,
      20,
      W * 0.5,
      H * 0.5,
      Math.max(W, H) * 0.78
    );
    baseGrad.addColorStop(0, '#10141f');
    baseGrad.addColorStop(0.35, '#090c14');
    baseGrad.addColorStop(0.75, '#05070c');
    baseGrad.addColorStop(1, '#030408');
    c.fillStyle = baseGrad;
    c.fillRect(0, 0, W, H);

    // Deterministic RNG for reproducible cinematic composition
    let seed = 771299;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // 2. Sweeping luminous star-dust nebulae clouds (layered diagonal galactic band)
    c.save();
    c.globalCompositeOperation = 'screen';

    // Large atmospheric nebula washes — cool slate-blue, subtle teal, and warm copper-amber dust
    const nebulaClouds = [
      {
        x: W * 0.24,
        y: H * 0.66,
        rx: W * 0.34,
        ry: H * 0.2,
        rot: -0.38,
        col: 'rgba(28, 72, 118, 0.20)',
      },
      {
        x: W * 0.74,
        y: H * 0.31,
        rx: W * 0.36,
        ry: H * 0.22,
        rot: -0.34,
        col: 'rgba(26, 86, 112, 0.18)',
      },
      {
        x: W * 0.52,
        y: H * 0.49,
        rx: W * 0.3,
        ry: H * 0.16,
        rot: -0.36,
        col: 'rgba(186, 84, 28, 0.14)',
      },
      {
        x: W * 0.36,
        y: H * 0.67,
        rx: W * 0.22,
        ry: H * 0.12,
        rot: -0.25,
        col: 'rgba(249, 115, 22, 0.11)',
      },
      {
        x: W * 0.68,
        y: H * 0.38,
        rx: W * 0.24,
        ry: H * 0.13,
        rot: -0.42,
        col: 'rgba(56, 146, 184, 0.14)',
      },
      {
        x: W * 0.84,
        y: H * 0.64,
        rx: W * 0.22,
        ry: H * 0.15,
        rot: 0.22,
        col: 'rgba(64, 58, 118, 0.13)',
      },
      {
        x: W * 0.18,
        y: H * 0.26,
        rx: W * 0.24,
        ry: H * 0.16,
        rot: 0.18,
        col: 'rgba(42, 62, 108, 0.14)',
      },
    ];

    for (const n of nebulaClouds) {
      c.save();
      c.translate(n.x, n.y);
      c.rotate(n.rot);
      c.scale(1, n.ry / n.rx);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, n.rx);
      g.addColorStop(0, n.col);
      g.addColorStop(0.5, n.col.replace(/[\d.]+\)$/, '0.06)'));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, n.rx, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    // Fine procedural luminous star-dust wisps along the diagonal Milky Way axis
    for (let i = 0; i < 165; i++) {
      const t = rand();
      const spread = (rand() - 0.5) * 2;
      const bandX = lerp(-W * 0.05, W * 1.05, t) + spread * W * 0.08;
      const bandY = lerp(H * 0.84, H * 0.14, t) + spread * H * 0.19;
      const rad = 28 + rand() * 118;
      const isWarm = rand() < 0.34;
      const alpha = (0.018 + rand() * 0.042) * (1 - Math.abs(spread) * 0.55);
      const g = c.createRadialGradient(bandX, bandY, 0, bandX, bandY, rad);
      if (isWarm) {
        g.addColorStop(0, `rgba(245, 134, 62, ${alpha.toFixed(3)})`);
        g.addColorStop(0.55, `rgba(148, 66, 36, ${(alpha * 0.45).toFixed(3)})`);
      } else {
        g.addColorStop(0, `rgba(92, 174, 218, ${alpha.toFixed(3)})`);
        g.addColorStop(0.55, `rgba(48, 86, 138, ${(alpha * 0.45).toFixed(3)})`);
      }
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(bandX, bandY, rad, 0, Math.PI * 2);
      c.fill();
    }

    // Subtle dark absorption dust lanes carving realistic depth into the nebula
    c.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 36; i++) {
      const t = rand();
      const bx = lerp(W * 0.05, W * 0.95, t) + (rand() - 0.5) * W * 0.1;
      const by = lerp(H * 0.78, H * 0.2, t) + (rand() - 0.5) * H * 0.12;
      const rad = 36 + rand() * 88;
      const g = c.createRadialGradient(bx, by, 0, bx, by, rad);
      g.addColorStop(0, 'rgba(4, 6, 10, 0.34)');
      g.addColorStop(1, 'rgba(4, 6, 10, 0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(bx, by, rad, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();

    // 3. Dense multi-tier cosmic starfield + dust micro-speckles
    const starPalette = [
      [255, 255, 255],
      [208, 228, 255],
      [176, 212, 255],
      [255, 236, 204],
      [255, 206, 158],
      [226, 232, 240],
    ];

    // 980 background field stars + 520 nebula-band dense dust stars
    for (let i = 0; i < 1500; i++) {
      let x, y;
      if (i < 980) {
        x = rand() * W;
        y = rand() * H;
      } else {
        const t = rand();
        const spread = (rand() - 0.5 + rand() - 0.5) * 0.5;
        x = lerp(-W * 0.05, W * 1.05, t) + spread * W * 0.14;
        y = lerp(H * 0.86, H * 0.12, t) + spread * H * 0.26;
      }
      const col = starPalette[(rand() * starPalette.length) | 0];
      const mag = rand();
      const radius =
        mag > 0.985
          ? 1.55 + rand() * 0.85
          : mag > 0.88
            ? 0.95 + rand() * 0.55
            : 0.45 + rand() * 0.55;
      const alpha =
        mag > 0.985
          ? 0.85 + rand() * 0.15
          : mag > 0.88
            ? 0.45 + rand() * 0.4
            : 0.15 + rand() * 0.38;

      c.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha.toFixed(3)})`;
      c.beginPath();
      c.arc(x, y, radius, 0, Math.PI * 2);
      c.fill();

      // Subtle 4-point diffraction spikes on hero bright stars
      if (mag > 0.988) {
        const spikeLen = 6 + rand() * 9;
        const sg = c.createRadialGradient(x, y, 0, x, y, spikeLen);
        sg.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0.38)`);
        sg.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = sg;
        c.beginPath();
        c.arc(x, y, spikeLen, 0, Math.PI * 2);
        c.fill();

        c.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},0.35)`;
        c.lineWidth = 0.7;
        c.beginPath();
        c.moveTo(x - spikeLen, y);
        c.lineTo(x + spikeLen, y);
        c.moveTo(x, y - spikeLen);
        c.lineTo(x, y + spikeLen);
        c.stroke();
      }
    }
  }

  /* =========================================================================
     STATE & 3D CAMERA CONTROLLER
     ========================================================================= */
  const state = {
    selectedId: null,
    focusedId: null, // null = panoramic overview of all 7 planets
    hoveredId: null,
    filter: 'all',
    paused: media.matches,
    drawerOpen: false,
    classicOpen: false,
    time: 0,
    // Camera spherical orientation & target
    yaw: -0.22,
    pitch: 0.67,
    dist: 930,
    targetYaw: -0.22,
    targetPitch: 0.67,
    targetDist: 930,
    tx: 0,
    ty: 0,
    tz: 0,
    targetTx: 0,
    targetTy: 0,
    targetTz: 0,
    dragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    lastMouseX: 0,
    lastMouseY: 0,
    mouseX: -999,
    mouseY: -999,
  };

  const ctx = canvas.getContext('2d', { alpha: false });
  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = density(1.5);

  function computeOverviewDist() {
    // Fit the full 514-unit outer orbit generously on 1440x900 and any desktop viewport
    return viewW < 700
      ? 1340
      : 1000 * Math.max(1, (Math.min(viewW, viewH) * 1.58) / viewW);
  }

  function resize() {
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    dpr = density(1.5);
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.style.width = viewW + 'px';
    canvas.style.height = viewH + 'px';
    buildSpaceBackdrop(viewW, viewH);
    if (!state.focusedId && !docked && following < 0) {
      state.targetDist = computeOverviewDist();
    }
  }

  /* =========================================================================
     3D ORBITAL MECHANICS & PROJECTION
     ========================================================================= */
  function getOrbitPoint3D(planet, theta) {
    const a = planet.orbitRadius * 1.36;
    const e = planet.eccentricity;
    const b = a * Math.sqrt(1 - e * e);
    const x0 = a * Math.cos(theta) - a * e * 0.6;
    const z0 = b * Math.sin(theta);

    const ci = Math.cos(planet.inclination);
    const si = Math.sin(planet.inclination);
    const cn = Math.cos(planet.ascendingNode);
    const sn = Math.sin(planet.ascendingNode);

    // Tilt by inclination around X, then rotate by ascending node around Y
    const y1 = -z0 * si;
    const z1 = z0 * ci;
    return {
      x: x0 * cn + z1 * sn,
      y: y1,
      z: -x0 * sn + z1 * cn,
    };
  }

  function projectPoint(wx, wy, wz, out = {}) {
    const rx = wx - state.tx;
    const ry = wy - state.ty;
    const rz = wz - state.tz;

    const cy = Math.cos(state.yaw);
    const sy = Math.sin(state.yaw);
    const cp = Math.cos(state.pitch);
    const sp = Math.sin(state.pitch);

    const x1 = rx * cy - rz * sy;
    const z1 = rx * sy + rz * cy;
    const yCam = ry * cp + z1 * sp;
    const zCam = -ry * sp + z1 * cp + state.dist;

    const fov = Math.min(viewW, viewH) * 1.12;
    const safeZ = Math.max(40, zCam);
    const scale = fov / safeZ;

    out.sx = viewW * 0.5 + x1 * scale;
    out.sy = viewH * 0.46 - yCam * scale;
    out.scale = scale;
    out.zCam = zCam;
    out.visible = zCam > 45;
    return out;
  }

  function worldDirToSphereLight(dx, dy, dz) {
    const len = Math.hypot(dx, dy, dz) || 1;
    const nx = dx / len,
      ny = dy / len,
      nz = dz / len;
    const cy = Math.cos(state.yaw);
    const sy = Math.sin(state.yaw);
    const cp = Math.cos(state.pitch);
    const sp = Math.sin(state.pitch);

    const x1 = nx * cy - nz * sy;
    const z1 = nx * sy + nz * cy;
    const yCam = ny * cp + z1 * sp;
    const zCam = -ny * sp + z1 * cp;
    return { lx: x1, ly: yCam, lz: -zCam };
  }

  /* =========================================================================
     RINGED GAS GIANT 3D RING RENDERER (BACK / FRONT + PLANET CAST SHADOW)
     ========================================================================= */
  function drawPlanetRings(planet, half) {
    const segs = 88;

    // Tilted ring basis vectors in world space
    const tiltX = 0.42;
    const tiltZ = -0.24;
    const cx = Math.cos(tiltX),
      sx = Math.sin(tiltX);
    const cz = Math.cos(tiltZ),
      sz = Math.sin(tiltZ);
    // U = (cz, sz, 0), V = (-sz*cx, cz*cx, sx)
    const ux = cz,
      uy = sz,
      uz = 0;
    const vx = -sz * cx,
      vy = cz * cx,
      vz = sx;

    // Direction away from central Sun for planet umbra shadow on rings
    const pLen = Math.hypot(planet.wx, planet.wy, planet.wz) || 1;
    const awayX = planet.wx / pLen,
      awayY = planet.wy / pLen,
      awayZ = planet.wz / pLen;

    const bands = [
      { r0: 1.36, r1: 1.56, col: [176, 154, 128], alpha: 0.28 },
      { r0: 1.58, r1: 1.92, col: [236, 206, 162], alpha: 0.56 },
      { r0: 1.93, r1: 2.02, col: [120, 96, 76], alpha: 0.12 }, // Cassini division
      { r0: 2.04, r1: 2.34, col: [222, 186, 144], alpha: 0.46 },
      { r0: 2.36, r1: 2.52, col: [164, 146, 134], alpha: 0.22 },
    ];

    const isFilteredDim = !allowed(planet);
    const dimMul = isFilteredDim ? 0.25 : 1;

    ctx.save();
    for (let b = 0; b < bands.length; b++) {
      const band = bands[b];
      const rIn = planet.worldRadius * band.r0;
      const rOut = planet.worldRadius * band.r1;
      const rMid = (rIn + rOut) * 0.5;

      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const am = (a0 + a1) * 0.5;

        const cm = Math.cos(am),
          sm = Math.sin(am);
        const mx = (ux * cm + vx * sm) * rMid;
        const my = (uy * cm + vy * sm) * rMid;
        const mz = (uz * cm + vz * sm) * rMid;

        const pm = projectPoint(planet.wx + mx, planet.wy + my, planet.wz + mz);
        const isBack = pm.zCam > planet.zCam;
        if ((half === 'back' && !isBack) || (half === 'front' && isBack))
          continue;

        const c0 = Math.cos(a0),
          s0 = Math.sin(a0);
        const c1 = Math.cos(a1),
          s1 = Math.sin(a1);

        const p00 = projectPoint(
          planet.wx + (ux * c0 + vx * s0) * rIn,
          planet.wy + (uy * c0 + vy * s0) * rIn,
          planet.wz + (uz * c0 + vz * s0) * rIn
        );
        const p01 = projectPoint(
          planet.wx + (ux * c0 + vx * s0) * rOut,
          planet.wy + (uy * c0 + vy * s0) * rOut,
          planet.wz + (uz * c0 + vz * s0) * rOut
        );
        const p11 = projectPoint(
          planet.wx + (ux * c1 + vx * s1) * rOut,
          planet.wy + (uy * c1 + vy * s1) * rOut,
          planet.wz + (uz * c1 + vz * s1) * rOut
        );
        const p10 = projectPoint(
          planet.wx + (ux * c1 + vx * s1) * rIn,
          planet.wy + (uy * c1 + vy * s1) * rIn,
          planet.wz + (uz * c1 + vz * s1) * rIn
        );

        // Compute planet umbra shadow on this ring quad
        const along = mx * awayX + my * awayY + mz * awayZ;
        let shade = 1.0;
        if (along > 0) {
          const px = mx - awayX * along;
          const py = my - awayY * along;
          const pz = mz - awayZ * along;
          const perp = Math.hypot(px, py, pz);
          if (perp < planet.worldRadius * 1.04) {
            const umbra = clamp(
              (planet.worldRadius * 1.04 - perp) / (planet.worldRadius * 0.14),
              0,
              1
            );
            shade = 1 - umbra * 0.82;
          }
        }
        // Subtle phase brightening
        const bright = (0.76 + 0.24 * Math.sin(am + 0.9)) * shade;

        const r = Math.round(band.col[0] * bright);
        const g = Math.round(band.col[1] * bright);
        const bl = Math.round(band.col[2] * bright);

        ctx.fillStyle = `rgba(${r},${g},${bl},${(band.alpha * dimMul).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(p00.sx, p00.sy);
        ctx.lineTo(p01.sx, p01.sy);
        ctx.lineTo(p11.sx, p11.sy);
        ctx.lineTo(p10.sx, p10.sy);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /* =========================================================================
     ORBITAL STATIONS / SATELLITES 3D RENDERER
     ========================================================================= */
  function getSatelliteWorldPos(planet, sat) {
    const a = sat.angle + state.time * sat.speed;
    const rad = planet.worldRadius * sat.dist;
    const lx = Math.cos(a) * rad;
    const lz = Math.sin(a) * rad;
    const ct = Math.cos(sat.tilt),
      st = Math.sin(sat.tilt);
    return {
      x: planet.wx + lx,
      y: planet.wy + lz * st,
      z: planet.wz + lz * ct,
    };
  }

  function drawSatellite(planet, sat, proj, dimMul) {
    const s = clamp(proj.scale * 3.8, 2.2, 8.5);
    const sx = proj.sx,
      sy = proj.sy;

    ctx.save();
    ctx.globalAlpha = 0.94 * dimMul;
    ctx.translate(sx, sy);

    // Solar panel arrays
    ctx.strokeStyle = 'rgba(148, 198, 236, 0.85)';
    ctx.lineWidth = Math.max(1.1, s * 0.28);
    ctx.beginPath();
    ctx.moveTo(-s * 1.65, -s * 0.35);
    ctx.lineTo(s * 1.65, s * 0.35);
    ctx.stroke();

    // Central industrial hub
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1.4, s * 0.38), 0, Math.PI * 2);
    ctx.fill();

    // Blinking beacon LED
    const pulse = 0.55 + 0.45 * Math.sin(state.time * 4.5 + sat.angle * 3);
    ctx.fillStyle = sat.color;
    ctx.globalAlpha = pulse * dimMul;
    ctx.beginPath();
    ctx.arc(0, -s * 0.55, Math.max(1.1, s * 0.26), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /* =========================================================================
     VOLUMETRIC CENTRAL SUN RENDERER
     ========================================================================= */
  function drawOrbits() {
    // Ultra-subtle outer tactical azimuth ring on ecliptic plane
    ctx.save();
    const outerR = 562;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.075)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * Math.PI * 2;
      const p = projectPoint(Math.cos(a) * outerR, 0, Math.sin(a) * outerR);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.stroke();

    // Fine degree ticks around outer ecliptic ring
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.18)';
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const len = i % 3 === 0 ? 11 : 5;
      const p0 = projectPoint(Math.cos(a) * outerR, 0, Math.sin(a) * outerR);
      const p1 = projectPoint(
        Math.cos(a) * (outerR + len),
        0,
        Math.sin(a) * (outerR + len)
      );
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.stroke();
    }

    // Individual fine perspective elliptical orbits
    const segs = 128;
    for (const planet of PROJECTS) {
      const isSelected = planet.id === state.selectedId;
      const isHovered = planet.id === state.hoveredId;
      const matchesFilter = allowed(planet);

      ctx.beginPath();
      for (let i = 0; i <= segs; i++) {
        const th = (i / segs) * Math.PI * 2;
        const pt = getOrbitPoint3D(planet, th);
        const pr = projectPoint(pt.x, pt.y, pt.z);
        if (i === 0) ctx.moveTo(pr.sx, pr.sy);
        else ctx.lineTo(pr.sx, pr.sy);
      }

      if (isSelected) {
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.44)';
        ctx.lineWidth = 1.25;
      } else if (isHovered) {
        ctx.strokeStyle = 'rgba(241, 245, 249, 0.34)';
        ctx.lineWidth = 1.1;
      } else {
        ctx.strokeStyle = matchesFilter
          ? 'rgba(148, 163, 184, 0.15)'
          : 'rgba(148, 163, 184, 0.05)';
        ctx.lineWidth = 0.85;
      }
      ctx.stroke();

      // Luminous trailing orbital wake arc behind each planet
      if (matchesFilter) {
        const wakeSteps = 22;
        const wakeSpan = 0.62;
        for (let k = 0; k < wakeSteps; k++) {
          const t0 = k / wakeSteps;
          const t1 = (k + 1) / wakeSteps;
          const a0 = planet.angle - t0 * wakeSpan;
          const a1 = planet.angle - t1 * wakeSpan;
          const p0 = getOrbitPoint3D(planet, a0);
          const p1 = getOrbitPoint3D(planet, a1);
          const s0 = projectPoint(p0.x, p0.y, p0.z);
          const s1 = projectPoint(p1.x, p1.y, p1.z);
          const fadeAlpha = (1 - t0) * (isSelected ? 0.65 : 0.28);
          ctx.strokeStyle = isSelected
            ? `rgba(249, 115, 22, ${fadeAlpha.toFixed(3)})`
            : `rgba(${planet.rimColor[0]},${planet.rimColor[1]},${planet.rimColor[2]},${fadeAlpha.toFixed(3)})`;
          ctx.lineWidth = isSelected ? 1.8 : 1.15;
          ctx.beginPath();
          ctx.moveTo(s0.sx, s0.sy);
          ctx.lineTo(s1.sx, s1.sy);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  /* =========================================================================
     TACTICAL PLANET SELECTION RETICLE & NON-OVERLAPPING LABELS
     ========================================================================= */
  function drawSelectionReticle(planet) {
    const sx = planet.sx,
      sy = planet.sy;
    const r = planet.sr + 10;

    ctx.save();
    ctx.translate(sx, sy);

    // Subtle rotating dashed outer tracking ring
    ctx.save();
    ctx.rotate(state.time * 0.35);
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.68)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 4 crisp corner target brackets
    const b = r + 1;
    const arm = Math.max(6, Math.min(11, r * 0.28));
    ctx.strokeStyle = '#f97316';
    ctx.lineWidth = 1.5;
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const [cx, cy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx * b, cy * (b - arm));
      ctx.lineTo(cx * b, cy * b);
      ctx.lineTo(cx * (b - arm), cy * b);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawPlanetLabels(sunProj) {
    ctx.save();
    ctx.font =
      '600 11.5px "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

    const safeTop = 68;
    const safeBottom = viewH - (viewW < 860 ? 168 : 104);
    const safeLeft = 18;
    const safeRight = viewW - 18;

    const items = [];
    for (const p of PROJECTS) {
      if (!p.visible || (state.focusedId && p.id !== state.focusedId)) continue;
      const matchesFilter = allowed(p);
      const isSelected = p.id === state.selectedId;
      const isHovered = p.id === state.hoveredId;

      const subText =
        p.status === 'running'
          ? `${p.activeTask} · ${p.openCount} mở`
          : p.status === 'waiting'
            ? `${p.activeTask} · ${p.waitingCount} chờ`
            : `${p.openCount} mở · Nhàn rỗi`;

      ctx.font =
        '600 11.5px "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';
      const wName = ctx.measureText(p.name).width;
      ctx.font =
        '500 9.5px "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';
      const wSub = ctx.measureText(subText).width;
      const boxW = Math.ceil(Math.max(wName + 24, wSub + 18, 108));
      const boxH = 34;

      // Smart initial quadrant offset away from central sun
      const dxSun = p.sx - sunProj.sx;
      const dySun = p.sy - sunProj.sy;
      const preferRight = dxSun >= -20;
      const preferUp = dySun < 45;

      const offsetX = preferRight ? p.sr + 18 : -(p.sr + 18 + boxW);
      const offsetY = preferUp ? -(p.sr + boxH + 10) : p.sr + 12;

      let x = clamp(p.sx + offsetX, safeLeft, safeRight - boxW);
      let y = clamp(p.sy + offsetY, safeTop, safeBottom - boxH);

      items.push({
        planet: p,
        subText,
        x,
        y,
        w: boxW,
        h: boxH,
        matchesFilter,
        isSelected,
        isHovered,
      });
    }

    // Iterative collision resolution: separate label boxes from each other, from planet disks, and from the sun
    const pad = 8;
    for (let iter = 0; iter < 12; iter++) {
      // Label-vs-label separation
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i],
            b = items[j];
          const overlapX =
            Math.min(a.x + a.w + pad, b.x + b.w + pad) - Math.max(a.x, b.x);
          const overlapY =
            Math.min(a.y + a.h + pad, b.y + b.h + pad) - Math.max(a.y, b.y);
          if (overlapX > 0 && overlapY > 0) {
            if (overlapY < overlapX) {
              const push = overlapY * 0.55;
              if (a.y + a.h * 0.5 <= b.y + b.h * 0.5) {
                a.y -= push;
                b.y += push;
              } else {
                a.y += push;
                b.y -= push;
              }
            } else {
              const push = overlapX * 0.55;
              if (a.x + a.w * 0.5 <= b.x + b.w * 0.5) {
                a.x -= push;
                b.x += push;
              } else {
                a.x += push;
                b.x -= push;
              }
            }
          }
        }
      }

      // Label-vs-planet-body & sun avoidance
      for (const it of items) {
        for (const p of PROJECTS) {
          const cx = it.x + it.w * 0.5;
          const cy = it.y + it.h * 0.5;
          const closestX = clamp(p.sx, it.x - 4, it.x + it.w + 4);
          const closestY = clamp(p.sy, it.y - 4, it.y + it.h + 4);
          const dx = closestX - p.sx;
          const dy = closestY - p.sy;
          const dist = Math.hypot(dx, dy);
          const minR = p.sr + (p.hasRings ? 16 : 9);
          if (dist < minR) {
            const push = (minR - dist) * 0.7;
            const ang =
              dist > 0.01
                ? Math.atan2(dy, dx)
                : Math.atan2(cy - p.sy, cx - p.sx);
            it.x += Math.cos(ang) * push;
            it.y += Math.sin(ang) * push;
          }
        }
        // Keep clear of sun disk
        const sCloseX = clamp(sunProj.sx, it.x - 4, it.x + it.w + 4);
        const sCloseY = clamp(sunProj.sy, it.y - 4, it.y + it.h + 4);
        const sdx = sCloseX - sunProj.sx;
        const sdy = sCloseY - sunProj.sy;
        const sDist = Math.hypot(sdx, sdy);
        const avoid = Math.min(110, Math.max(39, 85 * sunProj.scale));
        if (sDist < avoid) {
          const ang = sDist > 0.01 ? Math.atan2(sdy, sdx) : -Math.PI * 0.5;
          it.x += Math.cos(ang) * (avoid - sDist) * 0.7;
          it.y += Math.sin(ang) * (avoid - sDist) * 0.7;
        }

        it.x = clamp(it.x, safeLeft, safeRight - it.w);
        it.y = clamp(it.y, safeTop, safeBottom - it.h);
      }
    }

    // Draw crisp leader lines & industrial label pills
    for (const it of items) {
      const p = it.planet;
      const alpha = it.matchesFilter
        ? it.isSelected || it.isHovered
          ? 1
          : 0.9
        : state.selectedId
          ? 0.28
          : 0.62;
      ctx.save();
      ctx.globalAlpha = alpha * (1 - smooth(fly / 0.16));

      // Anchor point on label box nearest to planet
      const anchorX =
        p.sx < it.x
          ? it.x
          : p.sx > it.x + it.w
            ? it.x + it.w
            : clamp(p.sx, it.x + 8, it.x + it.w - 8);
      const anchorY =
        p.sy < it.y
          ? it.y
          : p.sy > it.y + it.h
            ? it.y + it.h
            : it.y + it.h * 0.5;

      const ang = Math.atan2(anchorY - p.sy, anchorX - p.sx);
      const startX = p.sx + Math.cos(ang) * (p.sr + 4);
      const startY = p.sy + Math.sin(ang) * (p.sr + 4);

      // Precision leader line
      ctx.strokeStyle = it.isSelected
        ? 'rgba(249, 115, 22, 0.85)'
        : it.isHovered
          ? 'rgba(241, 245, 249, 0.65)'
          : 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = it.isSelected ? 1.25 : 0.9;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(anchorX, anchorY);
      ctx.stroke();

      // Tiny target node at planet rim
      ctx.fillStyle = it.isSelected ? '#f97316' : 'rgba(203, 213, 225, 0.75)';
      ctx.beginPath();
      ctx.arc(startX, startY, it.isSelected ? 2.1 : 1.5, 0, Math.PI * 2);
      ctx.fill();

      // Label charcoal pill background
      const rx = it.x,
        ry = it.y,
        rw = it.w,
        rh = it.h;
      ctx.fillStyle = it.isSelected
        ? 'rgba(20, 23, 30, 0.90)'
        : 'rgba(13, 16, 22, 0.78)';
      ctx.strokeStyle = it.isSelected
        ? 'rgba(249, 115, 22, 0.85)'
        : it.isHovered
          ? 'rgba(255, 255, 255, 0.32)'
          : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = it.isSelected ? 1.2 : 0.9;

      roundRectPath(ctx, rx, ry, rw, rh, 5);
      ctx.fill();
      ctx.stroke();

      // Left orange accent bar on selected label
      if (it.isSelected) {
        ctx.fillStyle = '#f97316';
        ctx.fillRect(rx + 1, ry + 5, 2.5, rh - 10);
      }

      // Status LED dot
      const ledColor =
        p.status === 'running'
          ? '#22c55e'
          : p.status === 'waiting'
            ? '#f59e0b'
            : '#64748b';
      const ledX = rx + 11;
      const ledY = ry + 12;
      ctx.fillStyle = ledColor;
      ctx.beginPath();
      ctx.arc(ledX, ledY, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f5f6fc';
      ctx.font = '600 11.5px monospace';
      ctx.fillText(p.name, rx + 19, ry + 15);
      ctx.fillStyle = '#b3bfce';
      ctx.font = '10px monospace';
      ctx.fillText(it.subText, rx + 9, ry + 28);
      p.label = it;
      ctx.restore();
    }
    ctx.restore();
  }
  function roundRectPath(c, x, y, w, h, r) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
  }

  const selected = () => PROJECTS.find((p) => p.id === state.selectedId);
  const allowed = (p) => matchesProject(p, state.filter);
  function schedule() {
    if (!raf && !disposed && active && ready && !frozen && !document.hidden)
      raf = requestAnimationFrame(draw);
  }
  function invalidate() {
    dirty = true;
    schedule();
  }
  function update() {
    const p = selected();
    mini.clearRect(0, 0, 68, 68);
    if (p) mini.drawImage(p.cache, 0, 0, 68, 68);
    notify(p?.id ?? '', !!state.focusedId, state.paused);
    invalidate();
  }
  const kit = makeAssets();
  const hub = { wx: 0, wy: 0, wz: 0 },
    routes = ['#ff9a56', '#73ccff', '#50edbb'];
  let docked = false,
    hubR = 0,
    spots = [],
    saved,
    shipClock = 0;
  const overlay = document.createElement('div');
  overlay.id = 'nodes';
  overlay.innerHTML = [
    'Hive Station  ↗',
    'Mission',
    'Spaces',
    'Artifacts',
    'Resources',
    'Router',
    'Settings',
  ]
    .map((s, i) => '<button hidden data-node="' + i + '">' + s + '</button>')
    .join('');
  root.append(overlay);
  const pins = [...overlay.children];
  pins.forEach(
    (b, i) => (b.onclick = () => (i ? ui.module(i - 1) : approach()))
  );
  function approach() {
    if (frozen || !active) return;
    if (following >= 0) follow(-1);
    if (!docked)
      saved = {
        yaw: state.targetYaw,
        pitch: state.targetPitch,
        dist: state.targetDist,
        focusedId: state.focusedId,
      };
    docked = true;
    state.focusedId = null;
    Object.assign(state, {
      targetDist: viewW < 650 ? 246 : 277,
      targetPitch: 0.81,
      targetYaw: -0.13,
    });
    root.classList.add('at-hub');
    root.querySelector('#navGalaxy').classList.remove('active');
    root.querySelector('#navStation').classList.add('active');
    ui.dock(true);
    update();
  }
  function depart(restore = true) {
    if (!docked) return;
    docked = false;
    if (restore)
      Object.assign(state, {
        targetYaw: saved.yaw,
        targetPitch: saved.pitch,
        targetDist: saved.dist,
        focusedId: saved.focusedId,
      });
    root.classList.remove('at-hub');
    root.querySelector('#navGalaxy').classList.add('active');
    root.querySelector('#navStation').classList.remove('active');
    ui.dock(false);
    update();
  }
  let fleet = [],
    inFlight = false,
    showLabels = true,
    alert = false;
  let following = -1,
    shipSaved = null;
  function follow(i) {
    if (frozen || (i >= 0 && !fleet[i])) return;
    if (i < 0) {
      if (shipSaved) Object.assign(state, shipSaved);
      following = -1;
      shipSaved = null;
    } else {
      if (docked) depart();
      if (following < 0)
        shipSaved = {
          targetDist: state.targetDist,
          targetPitch: state.targetPitch,
          targetYaw: state.targetYaw,
          focusedId: state.focusedId,
        };
      following = i;
      state.focusedId = null;
      state.targetDist = 318;
      state.targetPitch = 0.79;
    }
    root.classList.toggle('tracking', following >= 0);
    ui.track(fleet[following]?.id);
    update();
  }
  const scratch = {},
    ahead = {};
  function track(dt) {
    if (!state.paused) shipClock += dt;
    for (const s of fleet) {
      s.u = progress(s.mode, s.lane, shipClock, shipClock - s.since);
      position(s, s.mode, s.lane, s.planet, s.u);
      if (s.from) {
        const k = media.matches
          ? 1
          : Math.min(
              1,
              (shipClock - s.since) / (s.mode === 'completed' ? 3.6 : 1.15)
            );
        const f = k * k * (3 - 2 * k);
        s.wx = lerp(s.from.wx, s.wx, f);
        s.wy = lerp(s.from.wy, s.wy, f) + Math.sin(k * Math.PI) * 18;
        s.wz = lerp(s.from.wz, s.wz, f);
        if (k === 1) s.from = null;
      }
    }
  }
  function project(a) {
    return projectPoint(a.wx, a.wy, a.wz, a);
  }
  function transport() {
    const count = PROJECTS.length;
    if (count < 2) return;
    ctx.save();
    for (let i = 0; i < Math.min(count, 4); i++) {
      const a = PROJECTS[i],
        b = PROJECTS[(i + Math.max(1, Math.floor((count - 1) / 2))) % count];
      const u = (shipClock * (0.027 + i * 0.003) + i * 0.31 + 0.12) % 1;
      const q = project(civilian(scratch, a, b, u, i));
      if (!q.visible || q.sx < 0 || q.sy < 0 || q.sx > viewW || q.sy > viewH)
        continue;
      const d = project(civilian(ahead, a, b, u + 0.002, i));
      ctx.save();
      ctx.globalAlpha = Math.min(0.9, u * 8, (1 - u) * 8);
      ctx.translate(q.sx, q.sy);
      ctx.rotate(Math.atan2(d.sy - q.sy, d.sx - q.sx));
      const k = clamp(q.scale, 0.65, 1.55);
      ctx.scale(k, k);
      ctx.fillStyle = '#9edcff77';
      ctx.fillRect(-19, -0.8, 15, 1.6);
      ctx.fillStyle = '#7891ab';
      ctx.fillRect(-6, -3, 9, 6);
      ctx.fillStyle = '#d9f3ff';
      ctx.fillRect(3, -2, 4, 4);
      ctx.fillStyle = '#ffbe6e';
      ctx.fillRect(-4, -3, 2, 6);
      ctx.fillStyle = '#77edff';
      ctx.fillRect(-8, -2, 2, 4);
      ctx.restore();
    }
    ctx.restore();
  }
  function lights(p, opacity) {
    const r = p.sr,
      t = shipClock;
    if (r < 9) return;
    ctx.save();
    ctx.translate(p.sx, p.sy);
    const alpha = ctx.globalAlpha * opacity;
    const glow = ctx.createRadialGradient(0, 0, r * 0.88, 0, 0, r * 1.16);
    glow.addColorStop(0, '#64cbff00');
    glow.addColorStop(0.42, '#74eaff80');
    glow.addColorStop(1, '#509cff00');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = glow;
    ctx.fillRect(-1.2 * r, -1.2 * r, 2.4 * r, 2.4 * r);
    for (let i = 0; i < p.districts.length; i++) {
      const s = p.districts[i],
        a = t * 0.062 + i * 2.094,
        x = r * 0.71 * Math.sin(a),
        y = r * (0.37 * i - 0.4 + 0.12 * Math.cos(a * 2));
      const c =
        s.mode === 'review'
          ? '#90deff'
          : s.mode === 'failed'
            ? '#ff5353'
            : s.mode === 'waiting'
              ? '#ffc95a'
              : s.mode === 'completed'
                ? '#83ffd3'
                : routes[s.variant];
      ctx.fillStyle = c;
      ctx.strokeStyle = c;
      const live = s.mode !== 'idle',
        pulse = (t * 0.7 + i * 0.33) % 1;
      for (let j = 0; j < (live ? 18 : 4); j++) {
        const k = j * 0.93,
          d = r * (0.018 + (0.14 * (j % 11)) / 11);
        ctx.globalAlpha = alpha * (0.6 + 0.4 * Math.cos(k + t * 2));
        ctx.fillRect(
          x + Math.sin(k) * d,
          y + Math.cos(k) * d * 0.65,
          Math.max(1, r * 0.021),
          Math.max(1, r * 0.021)
        );
      }
      if (!live) continue;
      ctx.globalAlpha = alpha * (1 - pulse);
      ctx.beginPath();
      ctx.arc(x, y, r * (0.05 + 0.19 * pulse), 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.5, r * 0.029), 0, Math.PI * 2);
      ctx.fill();
      if (s.running) {
        const b = t * 0.85 + i * 2.094;
        ctx.fillRect(
          Math.sin(b) * r * 1.17 - 1,
          Math.cos(b) * r * 0.81 - 1,
          3,
          3
        );
      }
    }
    ctx.restore();
  }

  function traffic() {
    // Draw each shared orbit once. Point buffers are reused by all lanes.
    for (const s of fleet) {
      const review = s.mode === 'review',
        ring = review || s.mode === 'waiting';
      if (
        ring
          ? s.lane % (review ? 7 : 9) !== 0
          : !s.running && !(s.mode === 'completed' && s.u < 1)
      )
        continue;
      ctx.save();
      ctx.strokeStyle = ring
        ? review
          ? '#74dbff'
          : '#ffc559'
        : routes[s.variant];
      ctx.globalAlpha = ring ? 0.36 : 0.62;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      const steps = ring ? 64 : 24;
      let pen = false;
      for (let n = 0; n <= steps; n++) {
        const b = project(
          position(scratch, s.mode, s.lane, s.planet, n / steps)
        );
        if (b.visible) {
          if (pen) ctx.lineTo(b.sx, b.sy);
          else ctx.moveTo(b.sx, b.sy);
        }
        pen = b.visible;
      }
      ctx.stroke();
      ctx.restore();
    }
    for (const s of fleet) {
      const q = project(s);
      if (q.visible) {
        const selected = following === s.i || state.hoveredId === 'ship' + s.i;
        const parked =
          s.mode === 'failed' ||
          s.mode === 'idle' ||
          (s.mode === 'completed' && s.u === 1);
        const r =
          following === s.i
            ? clamp(19 * q.scale, 23, 36)
            : clamp((parked ? 9 : 12) * q.scale, 7, 30);
        s.r = r;
        const next = progress(
          s.mode,
          s.lane,
          shipClock + 0.04,
          shipClock - s.since + 0.04
        );
        const d = project(position(ahead, s.mode, s.lane, s.planet, next));
        ctx.save();
        ctx.translate(q.sx, q.sy);
        ctx.rotate(
          parked
            ? s.u * 2 * Math.PI - state.yaw
            : Math.atan2(d.sy - q.sy, d.sx - q.sx) - Math.PI / 2
        );
        const beacon =
          s.mode === 'failed'
            ? '#ff5050'
            : s.mode === 'waiting'
              ? '#ffc13d'
              : s.mode === 'review'
                ? '#89e8ff'
                : routes[s.variant];
        ctx.fillStyle = beacon;
        if (!parked) {
          ctx.globalAlpha = 0.42;
          const flame =
            r * (1.85 + 0.38 * Math.sin(shipClock * 11 + s.variant));
          for (let k = 0; k <= s.variant; k++) {
            const x = (k - s.variant / 2) * r * 0.32;
            ctx.beginPath();
            ctx.moveTo(x - r * 0.14, -r * 0.55);
            ctx.lineTo(x, -flame);
            ctx.lineTo(x + r * 0.14, -r * 0.55);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }
        ctx.drawImage(kit.ships[s.variant], -r, -r, 2 * r, 2 * r);
        ctx.globalAlpha = 0.66 + 0.33 * Math.cos(shipClock * 4 + s.lane);
        ctx.beginPath();
        ctx.arc(0, -r * 0.82, Math.max(2, r * 0.19), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        if (selected) {
          ctx.save();
          ctx.strokeStyle = routes[s.variant];
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(q.sx, q.sy, r + 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = '#0b101ced';
          ctx.fillRect(q.sx - 41, q.sy + r + 10, 82, 22);
          ctx.font = 'bold 12px monospace';
          ctx.fillStyle = routes[s.variant];
          ctx.textAlign = 'center';
          ctx.fillText(s.name, q.sx, q.sy + r + 25);
          ctx.restore();
        }
      }
    }
  }
  const shipAt = (x, y) =>
    fleet
      .filter(
        (s) => s.visible && Math.hypot(x - s.sx, y - s.sy) < Math.max(15, s.r)
      )
      .sort(
        (a, b) =>
          Math.hypot(x - a.sx, y - a.sy) - Math.hypot(x - b.sx, y - b.sy)
      )[0];
  function drawStation() {
    const q = projectPoint(hub.wx, hub.wy, hub.wz);
    Object.assign(hub, q);
    spots = [];
    if (!q.visible) {
      pins.forEach((b) => (b.hidden = true));
      return;
    }
    const r = (hubR = Math.max(33, 81 * q.scale)),
      k = r / 7.5;
    if (q.sx + r < 0 || q.sy + r < 0 || q.sx - r > viewW || q.sy - r > viewH) {
      pins.forEach((b) => (b.hidden = true));
      return;
    }
    // Keep one buffer through camera motion instead of reallocating at each zoom level.
    const movingCamera =
      state.dragging ||
      Math.abs(state.targetDist - state.dist) > 1 ||
      Math.abs(state.targetYaw - state.yaw) > 0.002 ||
      Math.abs(state.targetPitch - state.pitch) > 0.002;
    const size = movingCamera
      ? 384
      : Math.min(768, Math.ceil((2 * r * dpr * 1.2) / 96) * 96);
    ctx.save();
    ctx.translate(q.sx, q.sy);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.48);
    glow.addColorStop(0, '#ff8a235c');
    glow.addColorStop(1, '#ff7c1000');
    ctx.fillStyle = glow;
    ctx.fillRect(-1.5 * r, -1.5 * r, 3 * r, 3 * r);
    ctx.drawImage(
      kit.draw(state.yaw, state.pitch, size, 7.5),
      -r,
      -r,
      2 * r,
      2 * r
    );

    const clock = state.time;
    plasma(
      ctx,
      0,
      -k * 1.56 * Math.cos(state.pitch),
      Math.max(9, k * 1.06),
      clock,
      alert
    );
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3 - state.yaw,
        h = k * (1.9 + 3 * ((clock * 0.39 + i * 0.163) % 1));
      ctx.fillStyle = alert ? '#fff6b0' : '#90fff3';
      ctx.beginPath();
      ctx.arc(
        h * Math.sin(a),
        -h * Math.cos(a) * Math.sin(state.pitch),
        Math.max(1, k * 0.066),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.restore();
    const detail = docked && r > Math.min(viewW, viewH) * 0.145,
      labels = showLabels;
    function place(i, x, y, show) {
      const b = pins[i];
      b.hidden = !show || y < 64 || y > viewH - 35 || x < 0 || x > viewW;
      if (!b.hidden)
        b.style.transform =
          'translate(' +
          clamp(x, 47, viewW - 47) +
          'px,' +
          y +
          'px) translate(-50%,-50%)';
    }
    place(
      0,
      q.sx,
      q.sy + r * Math.sin(state.pitch) + 18,
      !docked && !state.focusedId && following < 0
    );
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3 - state.yaw;
      const x = q.sx + k * 5.25 * Math.sin(angle),
        y = q.sy - k * 5.25 * Math.cos(angle) * Math.sin(state.pitch);
      spots.push({ x, y, i });
      place(
        i + 1,
        x,
        y + 1.38 * k * Math.sin(state.pitch) + 11,
        detail && labels
      );
    }
  }
  function hubHit(x, y) {
    if (!hub.visible) return false;
    if (!docked) return Math.hypot(x - hub.sx, y - hub.sy) < hubR * 0.95;
    return spots.some(
      (s) => Math.hypot(x - s.x, y - s.y + hubR * 0.06) < hubR * 0.24
    );
  }
  function reset() {
    if (following >= 0) follow(-1);
    depart(false);
    Object.assign(state, {
      targetYaw: -0.22,
      targetPitch: 0.67,
      targetDist: computeOverviewDist(),
      focusedId: null,
    });
    update();
  }
  function choose(p, focus = !!state.focusedId) {
    if (!active || !p) return;
    if (following >= 0) follow(-1);
    depart();
    requestDetail(p);
    state.selectedId = p.id;
    state.focusedId = focus ? p.id : null;
    state.targetDist = focus
      ? Math.max(250, p.worldRadius * 7)
      : computeOverviewDist();
    update();
  }
  function hit(x, y) {
    return PROJECTS.find((p) => {
      const b = p.label;
      return (
        p.visible &&
        allowed(p) &&
        (Math.hypot(x - p.sx, y - p.sy) < Math.max(18, p.sr + 5) ||
          (b && x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h))
      );
    });
  }
  canvas.style.touchAction = 'none';
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    Object.assign(state, {
      dragging: true,
      dragMoved: false,
      dragStartX: e.clientX,
      dragStartY: e.clientY,
      lastMouseX: e.clientX,
      lastMouseY: e.clientY,
    });
  };
  canvas.onpointermove = (e) => {
    const x = e.clientX,
      y = e.clientY;
    if (state.dragging) {
      if (Math.hypot(x - state.dragStartX, y - state.dragStartY) > 4)
        state.dragMoved = true;
      state.targetYaw += (x - state.lastMouseX) * 0.005;
      state.targetPitch = clamp(
        state.targetPitch + (y - state.lastMouseY) * 0.004,
        docked ? 0.54 : 0.12,
        1.46
      );
      state.lastMouseX = x;
      state.lastMouseY = y;
    } else
      state.hoveredId = shipAt(x, y)
        ? 'ship' + shipAt(x, y).i
        : hubHit(x, y)
          ? 'hub'
          : hit(x, y)?.id;
    canvas.style.cursor = state.dragging
      ? 'grabbing'
      : state.hoveredId
        ? 'pointer'
        : 'grab';
  };
  canvas.onpointercancel = () => (state.dragging = false);
  canvas.onpointerup = (e) => {
    state.dragging = false;
    if (state.dragMoved) return;
    const { clientX: x, clientY: y } = e;
    const ship = shipAt(x, y);
    if (ship) return follow(ship.i);
    if (docked && Math.hypot(x - hub.sx, y - hub.sy) < hubR * 0.22)
      return ui.module(0);
    if (hubHit(x, y)) {
      if (!docked) return approach();
      const pick = spots.find(
        (s) => Math.hypot(x - s.x, y - s.y + hubR * 0.06) < hubR * 0.24
      );
      if (pick) ui.module(pick.i);
    } else choose(hit(x, y));
  };
  canvas.ondblclick = (e) => choose(hit(e.clientX, e.clientY), true);
  canvas.onwheel = (e) => {
    e.preventDefault();
    state.targetDist = clamp(
      state.targetDist * Math.exp(e.deltaY * 0.001),
      docked ? 222 : 220,
      docked ? 474 : 2350
    );
  };
  let due = 0,
    previous = 0,
    motionUntil = 0;
  let last = 0,
    frame = 0,
    dirty = true;
  function draw(now, manual = false) {
    if (!manual) {
      raf = 0;
      if (!active || frozen || document.hidden || disposed) return;
      const interval = frameInterval(
        following >= 0 || inFlight,
        now < motionUntil,
        now
      );
      if (interval === previous && now + 1 < due) {
        schedule();
        return;
      }
      due = nextFrame(now, previous === interval ? due : now, interval);
      previous = interval;
    }
    const dt = Math.min((now - last) / 1000, 0.09);
    const reduced = media.matches;
    last = now;
    if (!manual && !state.paused) state.time += dt;
    for (const p of PROJECTS) {
      p.angle =
        p.initialAngle +
        (viewW < 700 && p.index === 6 ? -1.65 : 0) +
        state.time * p.orbitSpeed * 0.17;
      const q = getOrbitPoint3D(p, p.angle);
      p.wx = q.x;
      p.wy = q.y;
      p.wz = q.z;
    }
    track(dt);
    const target =
      following >= 0
        ? fleet[following]
        : docked
          ? hub
          : state.focusedId
            ? selected()
            : null;
    let moving = false;
    for (const [k, v] of Object.entries({
      tx: target?.wx || 0,
      ty: target?.wy || 0,
      tz: target?.wz || 0,
      yaw: state.targetYaw,
      pitch: state.targetPitch,
      dist: state.targetDist,
    })) {
      if (Math.abs(v - state[k]) > 0.0001) moving = true;
      if (!manual) {
        if (
          ['yaw', 'pitch', 'dist'].includes(k) &&
          Math.abs(v - state[k]) > 0.0001
        )
          motionUntil = now + 180;
        state[k] = reduced ? v : lerp(state[k], v, 1 - Math.pow(0.81, dt * 30));
      }
    }

    if (!manual && (!state.paused || moving)) schedule();
    if (!manual && state.paused && !moving && !dirty) return;
    dirty = false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(bgCanvas, 0, 0, viewW, viewH);
    ctx.save();
    ctx.globalAlpha = manual ? 1 - smooth(fly / 0.34) : 1;
    if (ctx.globalAlpha > 0) drawOrbits();
    ctx.restore();
    const sun = projectPoint(0, 0, 0);
    for (const p of PROJECTS) {
      Object.assign(p, projectPoint(p.wx, p.wy, p.wz));
      p.sr = manual && p === selected() ? radius : p.scale * p.worldRadius;
      p.label = null;
      p.visible =
        ((manual && p === selected()) || p.visible) &&
        p.sx > -p.sr &&
        p.sx < viewW + p.sr &&
        p.sy > -p.sr &&
        p.sy < viewH + p.sr;
    }

    for (const p of [...PROJECTS].sort((a, b) => b.zCam - a.zCam)) {
      if (!p.visible || (manual && fly >= 0.5 && p !== selected())) continue;
      const { lx, ly, lz } = worldDirToSphereLight(-p.wx, -p.wy, -p.wz);
      if (
        !manual &&
        (frame % 5 === p.index % 5 || state.dragging || state.paused)
      )
        shadePlanetCache(p, lx, ly, lz, state.time * p.spinSpeed);
      ctx.save();
      ctx.globalAlpha =
        (allowed(p) ? 1 : state.selectedId ? 0.18 : 0.55) *
        (manual && p !== selected() ? 1 - smooth((fly - 0.18) / 0.32) : 1);
      const r = (p.sr * SPHERE_SIZE) / (2 * SPHERE_R);
      if (p.hasRings && (!manual || fly < 0.47)) {
        ctx.save();
        if (manual) ctx.globalAlpha *= 1 - smooth((fly - 0.25) / 0.22);
        drawPlanetRings(p, 'back');
        ctx.restore();
      }

      ctx.drawImage(p.cache, p.sx - r, p.sy - r, 2 * r, 2 * r);
      if (p.districts && (!manual || fly < 0.35))
        lights(p, manual ? 1 - smooth(fly / 0.35) : 1);
      if (manual && p === selected()) {
        ctx.globalAlpha = smooth((fly - 0.08) / 0.18);
        ctx.drawImage(detail, p.sx - r, p.sy - r, 2 * r, 2 * r);
        ctx.globalAlpha = 1 - smooth((fly - 0.25) / 0.22);
      }
      if (p.hasRings && (!manual || fly < 0.47)) drawPlanetRings(p, 'front');
      if (selected() === p && (!manual || fly < 0.07)) drawSelectionReticle(p);
      if (!manual || fly < 0.47)
        for (const sat of p.satellites) {
          const q = getSatelliteWorldPos(p, sat),
            proj = projectPoint(q.x, q.y, q.z);
          if (proj.visible) drawSatellite(p, sat, proj, allowed(p) ? 1 : 0.2);
        }
      ctx.restore();
    }
    if (following < 0 && !docked && (!manual || fly < 0.16))
      drawPlanetLabels(sun);
    if (!manual) {
      transport();
      drawStation();
      traffic();
    } else pins.forEach((b) => (b.hidden = true));
    frame++;
  }
  state.paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frozen = false,
    fly = 0,
    start,
    radius;
  const smooth = (t) => {
    const a = clamp(t, 0, 1);
    return a * a * (3 - 2 * a);
  };
  // Reuse the original texture and lighting with a denser sphere for close-ups.
  const detail = document.createElement('canvas');
  detail.width = detail.height = 492;
  const detailCtx = detail.getContext('2d');
  const detailImg = detailCtx.createImageData(492, 492);
  let closeLUT;
  // Only prepare terrain for the destination. Keep generation off the animation thread.

  let worker, terrain, requested, timer;
  function load() {
    if (disposed) return;
    closeLUT = makeLUT(492, 228);
    try {
      worker = new Worker(new URL('./terrain.worker.js', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = ({ data }) => {
        if (data.hd) {
          terrain = data;
          if (active && selected()?.index !== data.index)
            requestDetail(selected());
          return;
        }
        const r = resources.find((w) => w.index === data.index);
        r.tex = data.tex;
        if (resources.every((r) => r.tex)) initialize();
      };
      worker.onerror = fallback;
      for (const { planetType, index } of worlds)
        worker.postMessage({ planetType, index });
    } catch {
      fallback();
    }
  }
  function fallback() {
    worker?.terminate();
    worker = null;
    if (ready || disposed) return;
    for (const r of resources) r.tex ??= generate(r, r.index + 1);
    initialize();
  }
  function initialize() {
    for (const r of resources) shadePlanetCache(r, -0.6, 0.5, 0.6, 0);
    PROJECTS.forEach((p, i) => (p.tex = resources[i].tex));
    ready = true;
    resize();
    state.dist = state.targetDist;
    update();
    requestDetail(selected());
  }
  function requestDetail(p) {
    clearTimeout(timer);
    if (!worker || !p || requested === p.index || terrain?.index === p.index)
      return;
    timer = setTimeout(() => {
      if (disposed || !worker || !active) return;
      requested = p.index;
      worker.postMessage({
        planetType: p.planetType,
        index: p.index,
        hd: true,
      });
    }, 160);
  }
  function visibility() {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else invalidate();
  }
  function motion() {
    state.paused = media.matches;
    update();
  }
  function dimensions() {
    if (!active || !ready || frozen) return;
    resize();
    invalidate();
  }
  const unsubscribe = subscribeGraphics(dimensions);
  window.addEventListener('resize', dimensions);
  document.addEventListener('visibilitychange', visibility);
  media.addEventListener('change', motion);
  canvas.addEventListener('pointermove', invalidate);
  canvas.addEventListener('wheel', invalidate);
  queueMicrotask(load);
  return {
    approach,
    depart,
    follow,
    invalidate,
    current: selected,
    sprite: (i) => kit.ships[i],
    labels(value) {
      showLabels = value;
      invalidate();
    },
    sync(rows, id, filter, enabled, ships) {
      if (frozen) return;
      active = enabled && rows.length > 0;
      if (!active) {
        if (!rows.length) {
          if (following >= 0) follow(-1);
          depart(false);
          fleet = [];
          pins.forEach((b) => (b.hidden = true));
          PROJECTS = [];
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        cancelAnimationFrame(raf);
        raf = 0;
        clearTimeout(timer);
        return;
      }
      const groups = districts(ships);
      PROJECTS = rows.map((row, i) => ({
        ...resources[i],
        ...row,
        districts: groups.get(row.id),
      }));
      const tracked = fleet[following]?.id;
      const previousShips = new Map(fleet.map((s) => [s.id, s]));
      fleet = ships.map((ship, i) => {
        const old = previousShips.get(ship.id);
        const item = old ?? {
          visible: false,
          since: shipClock - (ship.mode === 'completed' ? 4 : 0),
        };
        if (old && (old.mode !== ship.mode || old.lane !== ship.lane)) {
          item.from = Number.isFinite(old.wx)
            ? { wx: old.wx, wy: old.wy, wz: old.wz }
            : null;
          item.since = shipClock;
        }
        return Object.assign(item, ship, {
          i,
          planet: PROJECTS.find((p) => p.id === ship.project),
        });
      });
      inFlight = ships.some((s) => s.running);
      alert = rows.some((p) => p.waitingCount > 0);
      if (tracked) {
        const next = fleet.findIndex((s) => s.id === tracked);
        if (next < 0) follow(-1);
        else following = next;
      }
      state.filter = filter;
      // Filtering affects selection and brightness, never the existence of the scene.
      if (!id || !PROJECTS.some((p) => p.id === state.selectedId)) {
        if (state.focusedId) state.targetDist = computeOverviewDist();
        state.focusedId = null;
      }
      state.selectedId = id;
      if (state.focusedId) state.focusedId = id;
      if (ready) {
        if (
          viewW !== innerWidth ||
          viewH !== innerHeight ||
          dpr !== density(1.5)
        )
          resize();
        update();
        requestDetail(selected());
      }
    },

    focus() {
      if (state.focusedId) reset();
      else choose(selected(), true);
    },
    pause() {
      state.paused = !state.paused;
      update();
    },
    reset,
    dispose() {
      unsubscribe();
      overlay.remove();
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      worker?.terminate();
      window.removeEventListener('resize', dimensions);
      document.removeEventListener('visibilitychange', visibility);
      media.removeEventListener('change', motion);
      canvas.removeEventListener('pointermove', invalidate);
      canvas.removeEventListener('wheel', invalidate);
      canvas.onpointermove =
        canvas.onpointerdown =
        canvas.onpointerup =
        canvas.onpointercancel =
        canvas.ondblclick =
        canvas.onwheel =
          null;
    },
    prepare() {
      if (following >= 0) follow(-1);
      if (docked) depart();
      if (!ready || !selected()) return false;
      cancelAnimationFrame(raf);
      raf = 0;
      dirty = true;
      draw(performance.now());
      cancelAnimationFrame(raf);
      raf = 0;
      state.dragging = false;
      frozen = true;
      start = { ...state };
      const p = selected(),
        { lx, ly, lz } = worldDirToSphereLight(-p.wx, -p.wy, -p.wz);
      const hd = terrain?.index === p.index;
      shadePlanetCache(
        {
          ...p,
          tex: hd ? terrain.tex : p.tex,
          cacheCtx: detailCtx,
          cacheImg: detailImg,
        },
        lx,
        ly,
        lz,
        state.time * p.spinSpeed,
        closeLUT,
        hd ? 1024 : 256,
        hd ? 512 : 128
      );

      return true;
    },
    paint(u) {
      fly = u;
      const p = selected(),
        d0 = projectPointDepth(p, start);
      const focal = Math.min(viewW, viewH) * 1.12;
      const edge = Math.hypot(viewW * 0.5, viewH * 0.54);
      const initial = (focal * p.worldRadius) / d0;
      // Close the gap exponentially, then fly over the horizon at a gentler rate.
      const approach = clamp(u / 0.7, 0, 1);
      const near = edge * 1.08;
      const extra = clamp((u - 0.7) / 0.3, 0, 1);
      const logSpan = Math.log(near / initial);
      const slope = Math.min(1.25, logSpan * 0.65);
      radius =
        initial *
        Math.exp(
          logSpan * smooth(approach) +
            slope * 0.7 * approach ** 2 * (approach - 1) +
            slope * 0.3 * extra +
            0.38 * extra ** 2
        );
      // Tangent cone of a sphere, with the overview projection matched at u=0.
      const d = Math.hypot(p.worldRadius, (focal * p.worldRadius) / radius);
      const depth = lerp(d0, d, smooth(u / 0.15));
      const k = 1 - ((1 - smooth(u / 0.48)) * depth) / d0;
      state.tx = lerp(start.tx, p.wx, k);
      state.ty = lerp(start.ty, p.wy, k);
      state.tz = lerp(start.tz, p.wz, k);
      state.dist = depth - (1 - k) * (d0 - start.dist);
      for (const h of hud) h.style.opacity = 1 - smooth(u / 0.18);
      draw(performance.now(), true);
      return radius / edge;
    },

    end(enabled) {
      if (!frozen) return;
      Object.assign(state, start);
      fly = 0;
      dirty = true;
      frozen = false;
      active = enabled && PROJECTS.length > 0;
      for (const h of hud) h.style.opacity = '';
      schedule();
    },
  };
  function projectPointDepth(p, s) {
    const z = (p.wx - s.tx) * Math.sin(s.yaw) + (p.wz - s.tz) * Math.cos(s.yaw);
    return Math.max(
      55,
      s.dist + z * Math.cos(s.pitch) - (p.wy - s.ty) * Math.sin(s.pitch)
    );
  }
}
