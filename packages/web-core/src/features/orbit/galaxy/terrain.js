/* =========================================================================
     FAST DETERMINISTIC 3D NOISE FOR PROCEDURAL PLANETS & NEBULAE
     ========================================================================= */
const PERM = new Uint8Array(512);
(() => {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let seed = 133791;
  for (let i = 255; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
})();

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash3(x, y, z) {
  return (
    PERM[(PERM[(PERM[x & 255] + (y & 255)) & 255] + (z & 255)) & 255] / 255
  );
}

function noise3(x, y, z) {
  const X = Math.floor(x),
    Y = Math.floor(y),
    Z = Math.floor(z);
  const fx = fade(x - X),
    fy = fade(y - Y),
    fz = fade(z - Z);
  const n000 = hash3(X, Y, Z),
    n100 = hash3(X + 1, Y, Z);
  const n010 = hash3(X, Y + 1, Z),
    n110 = hash3(X + 1, Y + 1, Z);
  const n001 = hash3(X, Y, Z + 1),
    n101 = hash3(X + 1, Y, Z + 1);
  const n011 = hash3(X, Y + 1, Z + 1),
    n111 = hash3(X + 1, Y + 1, Z + 1);
  const nx00 = lerp(n000, n100, fx),
    nx10 = lerp(n010, n110, fx);
  const nx01 = lerp(n001, n101, fx),
    nx11 = lerp(n011, n111, fx);
  return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz);
}

function fbm3(x, y, z, octaves) {
  let val = 0,
    amp = 0.5,
    freq = 1,
    norm = 0;
  for (let i = 0; i < octaves; i++) {
    val += noise3(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return val / norm;
}

function ridged3(x, y, z, octaves) {
  let val = 0,
    amp = 0.5,
    freq = 1,
    norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise3(x * freq, y * freq, z * freq) * 2 - 1);
    val += n * n * amp;
    norm += amp;
    freq *= 2.08;
    amp *= 0.5;
  }
  return val / norm;
}
function mixRGB(c1, c2, t) {
  t = clamp(t, 0, 1);
  return [
    c1[0] + (c2[0] - c1[0]) * t,
    c1[1] + (c2[1] - c1[1]) * t,
    c1[2] + (c2[2] - c1[2]) * t,
  ];
}

export function terrain(planet, seedOffset, TEX_W = 256, TEX_H = 128) {
  const total = TEX_W * TEX_H;
  const albedo = new Uint8ClampedArray(total * 3);
  const emissive = new Uint8ClampedArray(total * 3);
  const spec = new Uint8Array(total);
  const bump = new Float32Array(total);
  const type = planet.planetType;

  // Pre-generate deterministic crater list for obsidian world
  const craters = [];
  if (type === 'obsidian') {
    let s = 918273 + seedOffset * 997;
    for (let i = 0; i < 28; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const u = (s / 4294967296) * 2 - 1;
      s = (s * 1664525 + 1013904223) >>> 0;
      const th = (s / 4294967296) * Math.PI * 2;
      const sq = Math.sqrt(1 - u * u);
      s = (s * 1664525 + 1013904223) >>> 0;
      const rad = 0.11 + (s / 4294967296) * 0.24;
      craters.push({
        x: sq * Math.cos(th),
        y: u,
        z: sq * Math.sin(th),
        r: rad,
      });
    }
  }

  const ox = seedOffset * 13.7 + 4.1;
  const oy = seedOffset * 7.3 + 2.5;
  const oz = seedOffset * 19.1 + 8.3;

  for (let j = 0; j < TEX_H; j++) {
    const v = (j + 0.5) / TEX_H;
    const lat = (0.5 - v) * Math.PI; // +PI/2 north, -PI/2 south
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);

    for (let i = 0; i < TEX_W; i++) {
      const u = i / TEX_W;
      const lon = (u - 0.5) * Math.PI * 2;
      const sx = cosLat * Math.cos(lon);
      const sy = sinLat;
      const sz = cosLat * Math.sin(lon);

      const idx = j * TEX_W + i;
      const idx3 = idx * 3;
      let col = [100, 100, 110];
      let em = [0, 0, 0];
      let sp = 16;
      let h = 0.5;

      if (type === 'ocean') {
        const cont = fbm3(sx * 2.3 + ox, sy * 2.3 + oy, sz * 2.3 + oz, 5);
        const detail = fbm3(sx * 6.5 + ox, sy * 6.5 + oy, sz * 6.5 + oz, 3);
        const elev = cont * 0.78 + detail * 0.22;
        const polar = Math.abs(sinLat) + (detail - 0.5) * 0.18;

        if (polar > 0.87) {
          col = mixRGB([212, 228, 240], [244, 250, 255], (polar - 0.87) * 6);
          sp = 95;
          h = 0.7;
        } else if (elev < 0.53) {
          const depth = clamp(elev / 0.53, 0, 1);
          col = mixRGB([9, 32, 66], [22, 108, 146], Math.pow(depth, 2.2));
          if (depth > 0.88)
            col = mixRGB(col, [48, 168, 186], (depth - 0.88) / 0.12);
          sp = 175;
          h = 0.35;
        } else {
          const landH = clamp((elev - 0.53) / 0.42, 0, 1);
          const moist = fbm3(
            sx * 3.8 + ox + 12,
            sy * 3.8 + oy,
            sz * 3.8 + oz,
            3
          );
          let baseLand = mixRGB(
            [34, 84, 58],
            [134, 112, 74],
            clamp((moist - 0.38) * 2.6, 0, 1)
          );
          if (landH > 0.55)
            baseLand = mixRGB(baseLand, [118, 108, 102], (landH - 0.55) * 2.1);
          if (landH > 0.82)
            baseLand = mixRGB(baseLand, [226, 234, 240], (landH - 0.82) * 5.2);
          col = baseLand;
          sp = 24;
          h = 0.55 + landH * 0.45;
          // Subtle nocturnal city clusters on coastal lowlands
          if (landH < 0.35 && Math.abs(sinLat) < 0.65) {
            const city = fbm3(sx * 16 + ox, sy * 16 + oy, sz * 16 + oz, 2);
            if (city > 0.7) {
              const intensity = (city - 0.7) / 0.25;
              em = [255 * intensity, 152 * intensity, 64 * intensity];
            }
          }
        }
        // Atmospheric cloud layer
        const warp = fbm3(sx * 2.2 + 30, sy * 2.2 + 12, sz * 2.2 + 8, 3);
        const cloud = fbm3(
          sx * 3.6 + warp * 1.4 + 41,
          sy * 5.1 + 19,
          sz * 3.6 - warp * 1.2,
          4
        );
        if (cloud > 0.57) {
          const ca = clamp((cloud - 0.57) * 3.4, 0, 0.86);
          col = mixRGB(col, [238, 246, 255], ca);
          sp = Math.round(lerp(sp, 35, ca));
          em = [
            em[0] * (1 - ca * 0.8),
            em[1] * (1 - ca * 0.8),
            em[2] * (1 - ca * 0.8),
          ];
        }
      } else if (type === 'lava') {
        const crust = fbm3(sx * 3.0 + ox, sy * 3.0 + oy, sz * 3.0 + oz, 4);
        const rift1 = ridged3(
          sx * 3.6 + ox + 5,
          sy * 3.6 + oy,
          sz * 3.6 + oz,
          4
        );
        const rift2 = ridged3(
          sx * 7.2 + ox,
          sy * 7.2 + oy + 9,
          sz * 7.2 + oz,
          3
        );
        const magma = Math.max(
          clamp((rift1 - 0.67) * 4.5, 0, 1),
          clamp((rift2 - 0.76) * 4.2, 0, 1) * 0.75
        );
        col = mixRGB([26, 22, 24], [76, 52, 46], crust);
        if (magma > 0.04) {
          const lavaCol =
            magma > 0.62
              ? mixRGB([249, 115, 22], [255, 232, 166], (magma - 0.62) / 0.38)
              : mixRGB([132, 28, 12], [249, 115, 22], magma / 0.62);
          col = mixRGB(col, lavaCol, clamp(magma * 1.15, 0, 1));
          em = [
            lavaCol[0] * magma * 1.15,
            lavaCol[1] * magma * 0.95,
            lavaCol[2] * magma * 0.6,
          ];
        }
        sp = 28;
        h = crust * (1 - magma * 0.6);
      } else if (type === 'arid') {
        const warp = fbm3(sx * 2.2 + ox, sy * 2.2 + oy, sz * 2.2 + oz, 3);
        const canyon = fbm3(
          sx * 3.4 + warp * 0.9 + ox,
          sy * 4.8 + oy,
          sz * 3.4 + oz,
          5
        );
        const strata = Math.sin(sy * 16 + warp * 6) * 0.5 + 0.5;
        const polar = Math.abs(sinLat) + (canyon - 0.5) * 0.12;
        if (polar > 0.9) {
          col = mixRGB([214, 198, 186], [238, 232, 228], (polar - 0.9) * 9);
          sp = 50;
        } else {
          let c = mixRGB([98, 44, 28], [186, 102, 58], canyon);
          c = mixRGB(c, [218, 152, 98], strata * 0.32);
          if (canyon < 0.38) c = mixRGB([56, 30, 24], c, canyon / 0.38);
          col = c;
          sp = 20;
        }
        h = canyon;
      } else if (type === 'gas_ringed') {
        const turb = fbm3(sx * 3.2 + ox, sy * 6.5 + oy, sz * 3.2 + oz, 4);
        const fine = fbm3(sx * 8.0 + ox, sy * 16.0 + oy, sz * 8.0 + oz, 3);
        const latWarp = sy + (turb - 0.5) * 0.24 + (fine - 0.5) * 0.05;
        const b1 = Math.sin(latWarp * 15.0) * 0.5 + 0.5;
        const b2 = Math.cos(latWarp * 7.5 + 1.1) * 0.5 + 0.5;
        let c = mixRGB([112, 78, 52], [228, 196, 148], b1);
        c = mixRGB(c, [176, 118, 72], b2 * 0.48);
        c = mixRGB(c, [78, 66, 62], Math.abs(sy) * 0.55);
        // Anticyclonic storm oval
        const dxS = (lon - 0.55) * 0.85;
        const dyS = (lat + 0.32) * 1.9;
        const dStorm = Math.sqrt(dxS * dxS + dyS * dyS);
        if (dStorm < 0.32) {
          const st = Math.pow(1 - dStorm / 0.32, 1.4);
          c = mixRGB(c, [238, 134, 68], st * 0.85);
        }
        col = c;
        sp = 32;
        h = 0.5 + (b1 - 0.5) * 0.14;
      } else if (type === 'ice') {
        const iceBase = fbm3(sx * 3.1 + ox, sy * 3.1 + oy, sz * 3.1 + oz, 4);
        const cracks = ridged3(
          sx * 5.2 + ox + 4,
          sy * 5.2 + oy,
          sz * 5.2 + oz,
          4
        );
        const crackAmt = clamp((cracks - 0.71) * 4.8, 0, 1);
        let c = mixRGB([152, 194, 218], [234, 246, 255], iceBase);
        c = mixRGB(c, [34, 82, 128], crackAmt * 0.85);
        col = c;
        sp = Math.round(135 - crackAmt * 70);
        h = 0.7 - crackAmt * 0.45 + iceBase * 0.2;
        if (crackAmt > 0.55) {
          const g = (crackAmt - 0.55) * 0.55;
          em = [48 * g, 165 * g, 235 * g];
        }
      } else if (type === 'emerald') {
        const w = fbm3(sx * 2.5 + ox, sy * 4.2 + oy, sz * 2.5 + oz, 4);
        const swirl = fbm3(
          sx * 4.6 + w * 1.5,
          sy * 7.2 + oy,
          sz * 4.6 - w * 1.3,
          4
        );
        let c = mixRGB([14, 52, 58], [42, 148, 128], swirl);
        if (swirl > 0.62) c = mixRGB(c, [174, 232, 206], (swirl - 0.62) * 2.4);
        const band = Math.sin(sy * 11 + w * 4.5) * 0.5 + 0.5;
        c = mixRGB(c, [26, 92, 96], band * 0.3);
        col = c;
        sp = 78;
        h = swirl;
      } else {
        // obsidian frontier world with procedural impact craters
        const rock = fbm3(sx * 3.8 + ox, sy * 3.8 + oy, sz * 3.8 + oz, 4);
        const veins = ridged3(sx * 5.8 + ox, sy * 5.8 + oy, sz * 5.8 + oz, 3);
        let craterDepth = 0;
        let craterRim = 0;
        for (let c = 0; c < craters.length; c++) {
          const cr = craters[c];
          const ddx = sx - cr.x,
            ddy = sy - cr.y,
            ddz = sz - cr.z;
          const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
          if (dist < cr.r) {
            const t = dist / cr.r;
            if (t < 0.78) craterDepth = Math.max(craterDepth, 1 - t / 0.78);
            else
              craterRim = Math.max(craterRim, 1 - Math.abs((t - 0.89) / 0.11));
          }
        }
        let c = mixRGB([34, 38, 54], [92, 98, 124], rock);
        c = mixRGB(c, [20, 22, 34], craterDepth * 0.68);
        c = mixRGB(c, [152, 160, 192], craterRim * 0.55);
        if (veins > 0.78) {
          const vAmt = (veins - 0.78) * 4.0;
          c = mixRGB(c, [218, 164, 96], vAmt * 0.5);
          em = [165 * vAmt * 0.35, 118 * vAmt * 0.35, 58 * vAmt * 0.25];
        }
        col = c;
        sp = 42;
        h = clamp(rock - craterDepth * 0.35 + craterRim * 0.25, 0, 1);
      }

      albedo[idx3] = clamp(col[0], 0, 255);
      albedo[idx3 + 1] = clamp(col[1], 0, 255);
      albedo[idx3 + 2] = clamp(col[2], 0, 255);
      emissive[idx3] = clamp(em[0], 0, 255);
      emissive[idx3 + 1] = clamp(em[1], 0, 255);
      emissive[idx3 + 2] = clamp(em[2], 0, 255);
      spec[idx] = sp;
      bump[idx] = h;
    }
  }
  return { albedo, emissive, spec, bump };
}
export { fbm3, noise3, clamp, lerp, ridged3 };
