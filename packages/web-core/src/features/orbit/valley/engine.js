import {
  Traffic,
  owner,
  address,
  enqueue,
  livery,
  destinations,
} from './dispatch';
import {
  graphicsMode,
  density,
  frameInterval,
  nextFrame,
  subscribeGraphics,
} from '../graphics';
import { createLoft } from './foundry';
import { laneOffset, routeWidth } from './motion';
import layouts from './rooms.json';
import { labels } from '../activity';
import { radioStatus } from './studio';
import { deliveryRoute, newRoutes } from '../events';
import { building, transfers, facilities, visits } from './signals';
const cityStatus = (actor) =>
  actor.workflow?.enabled && actor.workflow.status !== 'approved'
    ? radioStatus(actor)
    : labels[actor.state];

// A single instance owns its canvas, camera, caches and animation clock.
export function createCity(screen, notify, select, menu, interact) {
  let dim = 0,
    skyKind = 1,
    pendingCount = 0,
    qaError = false,
    projectInset = 0;
  const clouds = ['#15233723', '#eef9ff8a'].map((color) => {
    const layer = document.createElement('canvas');
    layer.width = layer.height = 192;
    const c = layer.getContext('2d'),
      grad = c.createRadialGradient(96, 96, 0, 96, 96, 96);
    grad.addColorStop(0, color);
    grad.addColorStop(1, '#ffffff00');
    c.fillStyle = grad;
    c.fillRect(0, 0, 192, 192);
    return layer;
  });

  function sky(now) {
    if (reduce.matches || graphicsMode() === 'eco') return;
    const g = ctx,
      w = innerWidth,
      h = innerHeight;
    g.save();
    for (let i = 0; i < 5; i++) {
      let x = (((i * 0.29 + now / 55000) % 1.6) - 0.3) * w,
        y = h * (0.1 + ((i * 0.39) % 0.8));
      g.drawImage(
        clouds[skyKind === 3 ? 1 : 0],
        x - w * 0.27,
        y - w * 0.27,
        w * 0.54,
        w * 0.54
      );
    }
    if (skyKind === 2) {
      g.strokeStyle = '#e7fbff99';
      g.beginPath();
      for (let i = 0; i < 220; i++) {
        let y = (i * 237 + now * (0.41 + (i % 5) * 0.038)) % h,
          x = (i * 157 - y * 0.18 + w) % w;
        g.moveTo(x, y);
        g.lineTo(x - 2, y + 10);
      }
      g.stroke();
    }
    if (dim > 0.5) {
      g.fillStyle = '#ffe491';
      for (let i = 0; i < 48; i++) {
        g.globalAlpha = 0.45 + 0.4 * Math.sin(i + now / 640);
        g.fillRect(
          ((i * 307) % w) + 9 * Math.sin(now / 900 + i),
          ((i * 257) % h) + 13 * Math.cos(i + now / 700),
          2,
          2
        );
      }
      g.globalAlpha = 1;
    }

    g.restore();
  }
  const ctx = screen.getContext('2d'),
    U = 32,
    X = (x, y) => (x - y) * U,
    Y = (x, y) => (x + y) * 16;
  let c = ctx,
    mi = 0,
    time = 0,
    L,
    props,
    crew,
    tiles,
    focus = null,
    rate = 1,
    playing = true;
  const mint = '#5ff5ce',
    ice = '#69dfff',
    gold = '#ffad50',
    ink = '#101b30',
    ivory = '#f1e3c7',
    colors = [gold, ice, mint, '#fa829d', '#ac96ff', '#f6d973'];
  function poly(ps, f, s) {
    c.beginPath();
    ps.forEach(([x, y]) => c.lineTo(x, y));
    c.closePath();
    if (f) {
      c.fillStyle = f;
      c.fill();
    }
    if (s) {
      c.strokeStyle = s;
      c.lineWidth = 0.8;
      c.stroke();
    }
  }
  function ln(x, y, a, b, s, w = 1) {
    c.strokeStyle = s;
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  }
  function dot(x, y, r, f, h = r) {
    c.fillStyle = f;
    c.beginPath();
    c.ellipse(x, y, r, h, 0, 0, 7);
    c.fill();
  }
  function rr(x, y, w, h, r, f) {
    c.fillStyle = f;
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  }
  function text(s, x, y, size = 11, col = '#fff') {
    c.font = 'bold ' + size + 'px system-ui';
    c.textAlign = 'center';
    c.fillStyle = col;
    c.fillText(s, x, y);
  }
  function shade(hex, k) {
    return (
      '#' +
      hex
        .slice(1)
        .match(/../g)
        .map((x) =>
          Math.min(255, Math.round(parseInt(x, 16) * k))
            .toString(16)
            .padStart(2, '0')
        )
        .join('')
    );
  }
  function box(x, y, z, w, d, h, f, l = shade(f, 0.69), r = shade(f, 0.46)) {
    const a = X(x, y),
      b = Y(x, y) - z,
      w1 = w * 32,
      d1 = d * 32,
      q = [a, b - h],
      e = [a + w1, b - h + w1 / 2],
      v = [a + w1 - d1, b - h + (w1 + d1) / 2],
      u = [a - d1, b - h + d1 / 2],
      low = ([i, j]) => [i, j + h];
    if (h) {
      poly([u, v, low(v), low(u)], l);
      poly([v, e, low(e), low(v)], r);
    }
    poly([q, e, v, u], f);
  }
  function B(x, y, z, w, d, h, f, ...p) {
    box(x - w / 2, y - d / 2, z, w, d, h, f, ...p);
  }
  const orange = '#ff812d',
    metal = '#394657';
  function halo(x, y, r, col) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col + 'a0');
    g.addColorStop(1, col + '00');
    dot(x, y, r, g);
  }
  function ring(x, y, r, h, col, w = 1, t = 0, len = 6.29, tilt = 0) {
    c.strokeStyle = col;
    c.lineWidth = w;
    c.beginPath();
    c.ellipse(x, y, r, h, tilt, t, t + len);
    c.stroke();
  }
  function emblem(x, y, s, col) {
    c.save();
    c.translate(x, y);
    c.scale(s, s);
    for (let j = 0; j < 3; j++) {
      c.rotate((Math.PI * 2) / 3);
      poly(
        [
          [-2, -3],
          [-2, -15],
          [9, -9],
          [9, 3],
        ],
        col
      );
      ln(0, -11, 6, -8, '#fff6', 1.5);
    }
    c.restore();
  }
  function botGear(a, col) {
    let i = a.i % 4;
    if (mi === 1 && a.i) {
      for (let d of [-1, 1])
        poly(
          [
            [15 * d, -34],
            [d * 25, -46 + Math.sin(time * 4) * 3],
            [d * 20, -32],
          ],
          mint,
          '#186e61'
        );
    }
    if (mi === 2 && a.i) {
      rr(-13, -24, 26, 4, 2, orange);
      rr(8, -22, 5, 10, 2, '#ef784d');
    }
    if (!a.i) {
      poly(
        [
          [-18, -46],
          [-19, -54],
          [0, -59],
          [19, -54],
          [18, -46],
          [0, -42],
        ],
        '#172333',
        gold
      );
      rr(-16, -46, 32, 4, 2, orange);
      emblem(0, -50, 0.35, gold);
    } else if (i === 1) {
      ring(0, -32, 17, 15, ink, 3, Math.PI, Math.PI);
      ln(15, -30, 9, -23, ink, 2);
      dot(9, -23, 2, ice);
    } else if (i === 2) {
      rr(-14, -37, 28, 11, 4, '#1fdcb64d');
      ln(
        -11,
        -31 + 3 * Math.sin(time * 5),
        11,
        -31 + 3 * Math.sin(time * 5),
        mint,
        1
      );
    } else if (i === 3) {
      ln(-13, -41, -18, -54, col, 3);
      ln(13, -41, 18, -54, col, 3);
    } else {
      dot(-3, -45, 14, col, 5);
      dot(-6, -49, 2, ink);
    }
  }
  let touring = false;

  let actors = [],
    total = 4,
    inside = -1,
    preview,
    positions = [],
    sceneZoom = 1,
    ox = 0,
    oy = 0,
    trans = null,
    last = 0,
    raf,
    drag,
    over = -1,
    followId = -1,
    autoClock = 0,
    collapsed = false;
  const flightScale = 1,
    worlds = [],
    hues = [orange, '#cb98ff', ice, mint];
  const short = (i) => actors[i]?.name.slice(0, 16) ?? '';
  let loft,
    inset = 0;
  const studioAt = (i) => !!menu && i > 0 && !!actors[i] && !actors[i].captain;
  const kind = (i) => (studioAt(i) ? 2 : building(actors[i]));
  function syncLoft() {
    if (studioAt(inside)) {
      loft ??= createLoft(
        screen,
        () => Math.max(200, w() - inset),
        ui,
        interact
      );
      loft.project(actors[inside], actors[0], reduce.matches);
    } else {
      loft?.destroy();
      loft = undefined;
    }
  }
  const moving = (i) => ['planning', 'running'].includes(actors[i]?.state);
  const w = () =>
      innerWidth -
      projectInset -
      (collapsed || innerWidth <= 860 ? 0 : innerWidth <= 1320 ? 350 : 384),
    h = () => Math.max(190, innerHeight - 195),
    mid = () => innerHeight / 2 - 8,
    baseScale = () =>
      Math.min(
        (w() - 30) / (total === 4 ? 1430 : total === 12 ? 1960 : 2670),
        h() / (total === 4 ? 820 : total === 12 ? 1100 : 1510)
      );
  function drone(x, y, col) {
    c.save();
    c.translate(x, y);
    halo(0, 0, 23, col);
    rr(-11, -8, 22, 16, 4, ivory);
    rr(-8, -6, 16, 9, 3, ink);
    dot(0, -2, 3, col);
    for (let s of [-1, 1]) {
      ln(s * 9, 0, s * 17, -8, metal, 3);
      dot(s * 17, -9, 9, col, 2);
    }
    rr(-6, 8, 12, 8, 2, orange);
    c.restore();
  }

  // Cache the four static isometric silhouettes. Only the arrival lights animate.
  const hubArt = [];
  function facilityArt(index) {
    if (hubArt[index]) return hubArt[index];
    const tile = document.createElement('canvas');
    tile.width = 400;
    tile.height = 340;
    const prev = c;
    c = tile.getContext('2d');
    c.scale(2, 2);
    c.translate(100, 115);
    const accent = facilities[index].color;
    B(0, 0, 1, 2.42, 2.13, 6, metal);
    B(0, 0, 7, 2.34, 2.06, 3, accent);
    if (index === 0) {
      // Stepped library stacks and a glazed atrium
      for (let j = -1; j <= 1; j++) {
        const x = j * 0.69,
          h = 42 - j * 10;
        B(x, 0, 10, 0.63, 1.82, h, '#f1d4a2');
        for (let k = 0; k < 3; k++)
          B(x, 0.93, 16 + k * 10, 0.45, 0.05, 6, accent, metal);
        B(x, 0, 10 + h, 0.67, 1.9, 4, metal);
        B(x, 0, 14 + h, 0.35, 1.52, 3, accent);
      }
    } else if (index === 1) {
      // Stacked containers and a gantry crane
      for (let y of [-0.58, 0, 0.58])
        for (let k = 0; k < (y < 0 ? 3 : 2); k++) {
          B(-0.18, y, 10 + k * 12, 1.42, 0.52, 11, k === 1 ? metal : accent);
          for (let x of [-0.67, -0.35, 0, 0.33])
            B(x, y + 0.26, 11 + k * 12, 0.04, 0.04, 9, ivory);
        }
      for (let x of [-1, 1]) B(x, 0, 10, 0.13, 0.18, 55, orange);
      B(0, 0, 65, 2.45, 0.24, 6, gold);
      ln(17, -56, 17, -40, ink, 2);
      dot(17, -40, 3, ink);
    } else if (index === 2) {
      // Clean room with test chamber
      B(0, 0, 10, 2, 1.8, 24, ivory);
      B(0, 0, 20, 2.04, 1.84, 8, metal);
      B(0, 0, 34, 1.9, 1.7, 4, accent);
      dot(0, -40, 29, ink, 15);
      dot(0, -49, 23, accent, 20);
      dot(-8, -57, 6, ivory, 4);
      ln(-9, -48, -3, -42, ink, 4);
      ln(-3, -42, 10, -55, ink, 4);
    }
    c = prev;
    hubArt[index] = tile;
    return tile;
  }
  function works(i, t) {
    const p = (x, y, z) => [32 * (x - y), 16 * (x + y) - z];
    const quad = (a, b, d, e, f, s) =>
      poly([p(...a), p(...b), p(...d), p(...e)], f, s);
    const bush = (x, y, z, r) => {
      const [sx, sy] = p(x, y, z);
      dot(sx, sy + 1, r * 1.1, '#2d5434', r * 0.7);
      dot(sx - r * 0.35, sy - r * 0.2, r * 0.75, '#4e8549', r * 0.58);
      dot(sx + r * 0.35, sy - r * 0.15, r * 0.7, '#68a65b', r * 0.55);
      dot(sx, sy - r * 0.45, r * 0.55, '#89c46e', r * 0.42);
    };
    const winL = (x, y, z, w, h, col = '#8fd3e8', frm = '#25313a') => {
      quad(
        [x - w / 2, y, z],
        [x + w / 2, y, z],
        [x + w / 2, y, z + h],
        [x - w / 2, y, z + h],
        col,
        frm
      );
    };
    const winR = (x, y, z, d, h, col = '#68a8be', frm = '#1f2a32') => {
      quad(
        [x, y - d / 2, z],
        [x, y + d / 2, z],
        [x, y + d / 2, z + h],
        [x, y - d / 2, z + h],
        col,
        frm
      );
    };
    const cyl = (x, y, z, r, h, topCol, bodyL, bodyR) => {
      const [bx, by] = p(x, y, z),
        [tx, ty] = p(x, y, z + h);
      poly(
        [
          [bx - r, by],
          [bx - r, ty],
          [bx + r, ty],
          [bx + r, by],
        ],
        bodyL
      );
      poly(
        [
          [bx, by],
          [bx, ty],
          [bx + r, ty],
          [bx + r, by],
        ],
        bodyR
      );
      dot(bx, by, r, bodyR, r * 0.5);
      dot(tx, ty, r, topCol, r * 0.5);
    };

    if (i === 0) {
      // Captain Clocktower with gold hive insignia (max height ~108px)
      B(-0.55, -0.35, 0, 0.95, 1.15, 28, '#546875', '#384854', '#293640');
      B(-0.55, -0.35, 28, 0.85, 1.05, 4, '#4d7d47', '#3a6137', '#2d4d2a');
      bush(-0.75, -0.55, 33, 5);
      bush(-0.35, -0.1, 33, 4.5);
      bush(-0.65, -0.05, 33, 4);

      B(0.15, 0.1, 0, 1.25, 1.25, 38, '#465866', '#354652', '#26333d');
      B(0.15, 0.1, 38, 1.32, 1.32, 4, '#c97d4c', '#a66035', '#874a26');
      for (let k = -1; k <= 1; k++) {
        winL(0.15 + k * 0.32, 0.73, 10, 0.2, 12, '#f7d97e', '#232e36');
        winR(0.78, 0.1 + k * 0.32, 10, 0.2, 12, '#d4b259', '#1c252b');
      }
      B(0.15, 0.1, 42, 0.88, 0.88, 36, '#d8dee3', '#bcc5cc', '#9da8b0');
      B(0.15, 0.1, 78, 0.98, 0.98, 5, '#d48650', '#b06636', '#8c4d24');
      // Copper mansard spire + finial
      const base = [
        p(-0.29, -0.34, 83),
        p(0.59, -0.34, 83),
        p(0.59, 0.54, 83),
        p(-0.29, 0.54, 83),
      ];
      const peak = p(0.15, 0.1, 102);
      poly([base[3], base[2], peak], '#c77744', '#7d421e');
      poly([base[2], base[1], peak], '#9c562c', '#6b3718');
      const [fx, fy] = p(0.15, 0.1, 102),
        [ftx, fty] = p(0.15, 0.1, 108);
      ln(fx, fy, ftx, fty, '#f2c95c', 2);
      dot(ftx, fty, 2.5, '#ffe07d');
      // Clock faces
      const [clx, cly] = p(0.15, 0.55, 62);
      dot(clx, cly, 8.5, '#2a353d', 9.5);
      dot(clx, cly, 7, '#f7f3e6', 7.8);
      const a1 = t * 0.8,
        a2 = t * 0.12;
      ln(
        clx,
        cly,
        clx + Math.cos(a1) * 5,
        cly + Math.sin(a1) * 5,
        '#232b30',
        1.2
      );
      ln(
        clx,
        cly,
        clx + Math.cos(a2) * 3.5,
        cly + Math.sin(a2) * 3.5,
        '#b85e2a',
        1.6
      );
      const [crx, cry] = p(0.6, 0.1, 62);
      dot(crx, cry, 7.5, '#232c33', 8.5);
      dot(crx, cry, 6, '#e3dfd3', 6.8);
      ln(
        crx,
        cry,
        crx + Math.cos(a1) * 4.2,
        cry + Math.sin(a1) * 4.2,
        '#232b30',
        1.1
      );
      // Gold hive insignia on front facade
      const [ex, ey] = p(0.15, 0.74, 27);
      emblem(ex, ey, 0.48, '#f5c542');
      // Entry terrace greenery
      B(0.15, 0.88, 0, 0.7, 0.3, 6, '#627582', '#45545e', '#34414a');
      bush(-0.25, 0.92, 7, 3.5);
      bush(0.55, 0.92, 7, 3.5);
    } else if (i === 1) {
      // Sawtooth glass creative workshop (max height ~68px)
      B(0, 0, 0, 2.1, 1.8, 32, '#4c5e6b', '#3c4c57', '#2b3842');
      // Copper horizontal trim
      B(0, 0, 15, 2.14, 1.84, 2.5, '#c97b49', '#a85f32', '#874923');
      // Large studio windows
      for (let k = -2; k <= 2; k++) {
        winL(k * 0.38, 0.91, 4, 0.28, 10, '#9de0f0', '#243038');
        winL(k * 0.38, 0.91, 19, 0.28, 9, '#f5d982', '#243038');
      }
      for (let k = -1; k <= 1; k++) {
        winR(1.06, k * 0.5, 5, 0.36, 9, '#74b4c7', '#1e282e');
        winR(1.06, k * 0.5, 19, 0.36, 9, '#d4b868', '#1e282e');
      }
      // 3 Sawtooth roof bays with glass northlights
      for (let b = 0; b < 3; b++) {
        const x0 = -1.02 + b * 0.68,
          x1 = x0 + 0.68;
        // Sloped copper/steel roof back
        quad(
          [x0, -0.88, 32],
          [x1, -0.88, 48],
          [x1, 0.88, 48],
          [x0, 0.88, 32],
          '#425663',
          '#2a3842'
        );
        // Steep skylight glass face
        quad(
          [x1, -0.88, 48],
          [x1, 0.88, 48],
          [x1, 0.88, 32],
          [x1, -0.88, 32],
          '#9ee3f5',
          '#3b5463'
        );
        // Front gable triangle
        poly(
          [p(x0, 0.88, 32), p(x1, 0.88, 32), p(x1, 0.88, 48)],
          '#c77946',
          '#7d4521'
        );
        // Rib lines
        const [rx1, ry1] = p(x0 + 0.34, -0.88, 40),
          [rx2, ry2] = p(x0 + 0.34, 0.88, 40);
        ln(rx1, ry1, rx2, ry2, '#c97b49', 1.2);
      }
      // Roof terrace planter box & greenery
      B(-0.7, 0.55, 32, 0.55, 0.55, 5, '#578a4e', '#3d6636', '#2e4f28');
      bush(-0.75, 0.55, 38, 5);
      bush(-0.55, 0.65, 38, 4);
      // Copper exhaust vent
      cyl(-0.85, -0.65, 32, 4.5, 24, '#d98b55', '#b56938', '#8c4d24');
      const [sx, sy] = p(-0.85, -0.65, 58);
      dot(
        sx + Math.sin(t * 2) * 2,
        sy - 3 - ((t * 8) % 10),
        3.2,
        'rgba(240,248,255,0.45)'
      );
    } else if (i === 2) {
      // Heavy assembly shed with tanks, chimney steam, and animated crane (max height ~74px)
      // Back cylindrical tanks
      cyl(-0.75, -0.65, 0, 10, 30, '#c97e4d', '#9e5c32', '#7a4321');
      cyl(-0.3, -0.72, 0, 9, 26, '#b8c4cc', '#8a98a3', '#6c7982');
      // Main heavy shed
      B(0.15, 0.15, 0, 1.65, 1.45, 30, '#3e4d57', '#313f47', '#232e36');
      // Pitched industrial roof
      quad(
        [-0.68, -0.58, 30],
        [0.15, -0.58, 42],
        [0.15, 0.88, 42],
        [-0.68, 0.88, 30],
        '#526573',
        '#2c3942'
      );
      quad(
        [0.15, -0.58, 42],
        [0.98, -0.58, 30],
        [0.98, 0.88, 30],
        [0.15, 0.88, 42],
        '#394854',
        '#222d36'
      );
      poly(
        [p(-0.68, 0.88, 30), p(0.15, 0.88, 42), p(0.98, 0.88, 30)],
        '#465866',
        '#253138'
      );
      // Bay door + clerestory windows
      winL(0.15, 0.89, 2, 0.62, 16, '#1c242b', '#c97a49');
      for (let k = -2; k <= 2; k++)
        winL(0.15 + k * 0.26, 0.89, 22, 0.18, 5, '#f2c95c', '#212b33');
      for (let k = -1; k <= 1; k++)
        winR(0.99, 0.15 + k * 0.42, 14, 0.28, 10, '#7bb7c9', '#1d262e');
      // Tall smokestack + rising steam
      cyl(-0.78, 0.45, 0, 5.5, 56, '#4a5861', '#c47543', '#8f4f28');
      for (let s = 0; s < 4; s++) {
        const ph = (t * 0.6 + s * 0.25) % 1;
        const [px, py] = p(-0.78, 0.45, 58 + ph * 15);
        dot(
          px + Math.sin(t * 2 + s) * 3 + ph * 5,
          py,
          2.8 + ph * 4.5,
          `rgba(235,242,247,${(1 - ph) * 0.65})`,
          2.2 + ph * 3
        );
      }
      // Animated steel crane on roof/side
      B(0.75, -0.45, 30, 0.26, 0.26, 24, '#d9953b', '#b87828', '#915c1b');
      const ang = Math.sin(t * 0.9) * 0.55;
      const cx = 0.75,
        cy = -0.45,
        cz = 54;
      const jx = cx + Math.cos(ang) * 0.95,
        jy = cy + Math.sin(ang) * 0.95;
      const [c1x, c1y] = p(cx, cy, cz),
        [c2x, c2y] = p(jx, jy, cz + 4);
      ln(c1x, c1y, c2x, c2y, '#e3a244', 3);
      ln(c1x, c1y - 6, c2x, c2y, '#2a353d', 1);
      const hoist = 12 + Math.sin(t * 1.8) * 5;
      ln(c2x, c2y, c2x, c2y + hoist, '#1e272e', 1.2);
      rr(c2x - 4, c2y + hoist, 8, 6, 1, '#c77542');
      // Alpine roof moss strip
      bush(-0.45, 0.65, 33, 4.5);
      bush(-0.2, 0.72, 35, 3.8);
    } else if (i === 3) {
      // White laboratory greenhouse with radar (max height ~72px)
      B(0, 0, 0, 1.95, 1.85, 18, '#e8eef2', '#cfd8de', '#b2bec7');
      // Greenhouse glass atrium on front-left
      B(
        -0.32,
        0.28,
        18,
        1.15,
        1.15,
        22,
        'rgba(165,228,242,0.75)',
        'rgba(130,205,224,0.7)',
        'rgba(95,175,198,0.7)'
      );
      // White structural ribs over glass
      for (let k = -1; k <= 1; k++) {
        const [a1, a2] = p(-0.32 + k * 0.38, 0.86, 18),
          [b1, b2] = p(-0.32 + k * 0.38, 0.86, 40);
        ln(a1, a2, b1, b2, '#eef4f7', 1.4);
      }
      // Lush interior & roof greenery visible
      bush(-0.5, 0.3, 23, 5.5);
      bush(-0.15, 0.2, 23, 5);
      bush(-0.3, 0.5, 23, 4.5);
      // Clean white lab block on back-right
      B(0.42, -0.32, 18, 0.95, 1.05, 30, '#f2f6f9', '#d8e1e8', '#bcc7d1');
      B(0.42, -0.32, 48, 1.0, 1.1, 3, '#c97d4b', '#a35d31', '#824621');
      winL(0.42, 0.21, 28, 0.6, 10, '#7ed3eb', '#516675');
      winR(0.9, -0.32, 26, 0.62, 12, '#5fb0c9', '#435561');
      // Rotating radar dish on lab roof
      B(0.42, -0.32, 51, 0.24, 0.24, 9, '#8e9ea8', '#6f7e87', '#56636b');
      const [rx, ry] = p(0.42, -0.32, 62);
      const ra = t * 1.6,
        dx = Math.cos(ra) * 9,
        dy = Math.sin(ra) * 4;
      dot(rx, ry, 8.5, '#e3ebf0', 5.5);
      ln(rx - dx, ry - dy, rx + dx, ry + dy, '#c97a49', 2);
      ln(rx, ry, rx + dx * 0.6, ry - 6, '#2f3e47', 1.4);
      dot(rx + dx * 0.6, ry - 6, 2, '#5ce6b8');
      // Lower lab windows & planters
      for (let k = -1; k <= 1; k++)
        winL(k * 0.52, 0.93, 5, 0.34, 8, '#78c8de', '#6a7a85');
      bush(0.75, 0.72, 20, 4.5);
      bush(0.82, 0.42, 20, 3.8);
    } else {
      // Warehouse with stacked containers (max height ~68px)
      // Main steel warehouse back-left
      B(-0.35, -0.25, 0, 1.45, 1.45, 32, '#4f616e', '#3c4b57', '#2b3740');
      B(-0.35, -0.25, 32, 1.5, 1.5, 3, '#5c8f52', '#436e3b', '#31542b');
      bush(-0.7, -0.5, 37, 5);
      bush(-0.35, -0.55, 37, 4.5);
      bush(-0.05, -0.2, 37, 4.2);
      // Loading dock bays
      winL(-0.62, 0.48, 2, 0.42, 15, '#232c33', '#c77846');
      winL(-0.08, 0.48, 2, 0.42, 15, '#232c33', '#c77846');
      for (let k = -1; k <= 1; k++)
        winL(-0.35 + k * 0.42, 0.48, 22, 0.28, 6, '#f2cf66', '#253038');
      // Roof skylight strip
      B(-0.35, -0.25, 35, 0.8, 0.45, 5, '#9be0f2', '#74b9cc', '#5896a8');
      // Stacked shipping containers on right & front yard
      // Bottom row
      B(0.68, -0.32, 0, 0.58, 1.15, 15, '#cc6b47', '#a85131', '#853d22');
      B(0.68, 0.62, 0, 0.58, 0.72, 15, '#4a8268', '#386651', '#294d3c');
      B(-0.15, 0.78, 0, 0.92, 0.46, 14, '#d99c43', '#b57d2c', '#8f601d');
      // Second tier containers
      B(0.68, -0.22, 15, 0.56, 1.08, 15, '#4c7ea3', '#386280', '#284a63');
      B(0.68, 0.62, 15, 0.54, 0.68, 14, '#c97b49', '#a35d31', '#804622');
      // Top third-tier container
      B(0.68, -0.18, 30, 0.52, 0.95, 14, '#609658', '#487541', '#355930');
      // Container corrugation lines
      for (let k = 0; k < 3; k++) {
        const [a1, a2] = p(0.97, -0.6 + k * 0.32, 2),
          [b1, b2] = p(0.97, -0.6 + k * 0.32, 13);
        ln(a1, a2, b1, b2, '#6e3019', 1);
        const [c1, c2] = p(0.96, -0.5 + k * 0.32, 17),
          [d1, d2] = p(0.96, -0.5 + k * 0.32, 28);
        ln(c1, c2, d1, d2, '#1e3a4f', 1);
      }
      // Small solar/beacon post
      const [bx, by] = p(-0.95, 0.75, 0),
        [btx, bty] = p(-0.95, 0.75, 22);
      ln(bx, by, btx, bty, '#3c4a54', 2);
      dot(btx, bty, 2.2, Math.sin(t * 4) > 0 ? '#f7d154' : '#8c6f23');
    }
  }

  let backdrop,
    land,
    avenues,
    streets,
    lots,
    extent,
    traffic = true;
  const iso = (a, b) => [a - b, (a + b) / 2 + 34];
  function position() {
    land = backdrop = null;
    const n = total === 4 ? 0 : total === 12 ? 1 : 2;
    extent = [640, 1010, 1400][n];
    avenues = [-333, -147, 39, 147, 333];
    streets = n ? [-279, -93, 93, 279] : [-186, 0, 186];
    for (let j = 0; j < n; j++) {
      avenues.unshift(avenues[0] - 186);
      avenues.push(avenues.at(-1) + 186);
    }
    if (n === 2) (streets.unshift(-465), streets.push(465));
    streets.unshift(streets[0] - 186);
    streets.push(streets.at(-1) + 186);
    lots = [];
    for (let a of avenues.slice(1))
      for (let b of streets.slice(1)) {
        if (a === 147) continue;
        let u = a - 93,
          v = b - 93,
          [x, y] = iso(u, v);
        lots.push({ x, y, u, v });
      }
    let choose = (u, v) => lots.find((p) => p.u === u && p.v === v);
    let front = n ? 0 : -93;
    let first = [
      choose(-54, front),
      choose(-240, front + 186),
      choose(240, front),
      choose(-240, front),
      choose(240, front + 186),
    ];
    choose(-54, front + 186).core = true;
    choose(-54, front + 372).empty = true;
    const hubs = [
      choose(-240, front - 186),
      choose(240, front + 372),
      choose(240, front - 186),
    ];
    positions = [
      ...first,
      ...lots.filter(
        (p) =>
          !p.empty &&
          !first.includes(p) &&
          !hubs.includes(p) &&
          p !== choose(-54, front + 186)
      ),
    ].slice(0, total + 2);
    positions.push(...hubs);
    if (positions.length !== total + 2 + facilities.length)
      throw Error('Missing city dock');
    lots.forEach((p) => (p.i = positions.indexOf(p)));
    roadsInit();
  }
  function tree(x, y, h, shade) {
    dot(x + 5, y + 2, h * 0.54, '#14382d66', h * 0.24);
    ln(x, y, x, y - h * 0.55, '#56382a', 3);
    for (let i = 0; i < 3; i++) {
      let w = h * (0.38 - i * 0.06),
        b = y - h * (0.15 + i * 0.22);
      poly(
        [
          [x - w, b],
          [x, b - h * 0.6],
          [x + w, b],
          [x, b + w * 0.36],
        ],
        shade
          ? ['#18493f', '#21634c', '#40855c'][i]
          : ['#37623b', '#628b3b', '#9bbd51'][i]
      );
      poly(
        [
          [x, b + w * 0.36],
          [x, b - h * 0.6],
          [x + w, b],
        ],
        '#103e363f'
      );
    }
  }
  function terrain() {
    let seed = 813,
      r = () => (seed = (16807 * seed) % 2147483647) / 2147483647,
      e = extent + 330,
      a0 = avenues[0],
      a1 = avenues.at(-1),
      b0 = streets[0],
      b1 = streets.at(-1);
    rr(-e * 2, -e * 2, 4 * e, 4 * e, 0, '#628756');
    for (let j = 0; j < 6400; j++) {
      let x = (r() - 0.5) * e * 3,
        y = (r() - 0.5) * e * 2;
      dot(
        x,
        y,
        20 + 60 * r(),
        ['#578652', '#709659', '#739952', '#54805a'][j % 4],
        8 + 20 * r()
      );
    }
    for (let j = 0; j < 3600; j++) {
      let a = (r() - 0.5) * e * 2,
        b = (r() - 0.5) * e * 2;
      if (
        (a > a0 - 40 && a < a1 + 40 && b > b0 - 40 && b < b1 + 40) ||
        Math.abs(a - 93) < 72
      )
        continue;
      let [x, y] = iso(a, b);
      if (j % 12 === 0) {
        let z = 20 + r() * 58;
        poly(
          [
            [x - 55, y],
            [x - 28, y - z],
            [x + 4, y - z - 14],
            [x + 36, y - z],
            [x + 46, y],
            [x + 6, y + 17],
          ],
          '#53695d'
        );
        poly(
          [
            [x + 4, y - z],
            [x + 36, y - z],
            [x + 46, y],
            [x + 6, y + 17],
          ],
          '#3e534e'
        );
        dot(x, y - z, 34, '#849d60', 14);
      } else tree(x, y, 14 + 44 * r(), r() > 0.2);
    }
    c.save();
    c.translate(0, 34);
    c.transform(1, 0.5, -1, 0.5, 0, 0);
    const slab = (a, b, w, h, color) => {
      c.fillStyle = color;
      c.fillRect(a, b, w, h);
    };
    for (let [radius, color] of [
      [50, '#456c53'],
      [45, '#cbc082'],
      [40, '#74cdbe'],
      [36, '#3aaca9'],
      [26, '#248c9b'],
    ]) {
      c.beginPath();
      for (let j = -2 * e; j <= 2 * e; j += 5)
        c.lineTo(93 + Math.sin(j / 60) * 2, j);
      c.strokeStyle = color;
      c.lineWidth = radius * 2;
      c.stroke();
    }
    for (let j = 0; j < 450; j++)
      slab(60 + r() * 65, (r() - 0.5) * e * 2, 1, 2 + r() * 15, '#d5ffff6e');
    for (let p of lots) {
      let { u, v } = p;
      slab(u - 74, v - 74, 148, 148, '#8baa61');
      if (p.empty) continue;
      if (p.i < 0) {
        slab(u - 8, v - 75, 16, 150, '#ddc88c');
        slab(u - 75, v - 8, 150, 16, '#ddc88c');
        continue;
      }
      slab(u - 61, v - 59, 122, 119, '#606d64');
      slab(u - 59, v - 57, 118, 114, '#a5aaa0');
      for (let j = -54; j < 56; j += 14) {
        slab(u + j, v - 57, 0.6, 114, '#919990');
        slab(u - 59, v + j, 118, 0.6, '#919990');
      }
      slab(u - 12, v + 44, 24, 36, '#646a68');
      slab(u + 42, v - 9, 38, 18, '#646a68');
      for (let j = -44; j <= 42; j += 15) {
        slab(u + j, v + 39, 1, 14, '#f6edd3');
        slab(u + 37, v + j, 15, 1, '#f6edd3');
      }
    }
    for (let [wid, col] of [
      [47, '#40584a'],
      [44, '#bec1ad'],
      [35, '#ede6c8'],
      [32, '#303943'],
    ]) {
      for (let a of avenues)
        slab(a - wid / 2, b0 - wid / 2, wid, b1 - b0 + wid, col);
      for (let b of streets)
        slab(a0 - wid / 2, b - wid / 2, a1 - a0 + wid, wid, col);
    }
    for (let a of avenues)
      for (let j = b0; j < b1; j += 16) slab(a - 0.9, j, 1.8, 8, '#ffcf68');
    for (let b of streets)
      for (let j = a0; j < a1; j += 16) slab(j, b - 0.9, 8, 1.8, '#ffcf68');
    for (let a of avenues)
      for (let b of streets) {
        slab(a - 21, b - 16, 42, 32, '#303943');
        slab(a - 16, b - 21, 32, 42, '#303943');
        for (let d of [-1, 1])
          for (let j = -13; j < 15; j += 4) {
            slab(a + d * 20 - 3, b + j, 6, 2, '#ede4cf');
            slab(a + j, b + d * 20 - 3, 2, 6, '#ede4cf');
          }
      }
    c.restore();
    for (let b of streets)
      for (let d of [-1, 1]) {
        let line = (a, z) => {
          let [x, y] = iso(a, b + d * 20);
          return [x, y - z];
        };
        for (let a = 66; a < 122; a += 11) {
          ln(...line(a, 0), ...line(a, 13), ink, 3);
          ln(...line(a, 13), ...line(a + 11, 0), orange, 2);
        }
        ln(...line(66, 13), ...line(132, 13), gold, 3);
      }
    for (let side of [-1, 1]) {
      let b = side < 0 ? b0 - 81 : b1 + 81;
      for (let u of new Set(lots.map((lot) => lot.u))) {
        if (Math.abs(u - 93) < 95) continue;
        let [x, y] = iso(u, b);
        c.save();
        c.translate(x, y);
        B(0, 0, -3, 4.2, 2.9, 3, '#789653');
        B(0, -side * 1.2, 0, 4, 0.3, 1, '#c8bc92');
        for (let j of [-1.34, 0, 1.34]) {
          let z = 12 + Math.floor(r() * 12);
          B(j, 0, 0, 1.09, 1.03, z, ivory, '#bd936d', '#936e53');
          B(j, 0, z, 1.2, 1.16, 4, r() > 0.5 ? '#aa5538' : '#384854');
          B(j + 0.24, 0, z + 4, 0.21, 0.21, 6, metal);
          for (let a of [-0.31, 0.07, 0.36]) {
            B(j + a, 0.53, 5, 0.15, 0.02, 6, ink, ivory);
            B(j + 0.55, a, 5, 0.02, 0.16, 6, ink, ink, '#ffcc76');
          }
          B(j, -side * 1.5, 0, 0.18, 1.0, 1, '#c8bc92');
        }
        c.restore();
      }
    }
    for (let { u, v, i, x, y, empty } of lots) {
      for (let j = -60; j <= 60; j += 20) {
        tree(...iso(u + j, v - 66), 23 + r() * 14, true);
        if (Math.abs(j) > 25)
          tree(...iso(u - 67, v + j), 21 + 19 * r(), r() > 0.3);
      }
      for (let d of [-1, 1]) {
        let [lx, ly] = iso(u + 68 * d, v + 67);
        ln(lx, ly, lx, ly - 30, ink, 2);
        ln(lx, ly - 30, lx - 7, ly - 34, ink, 3);
        dot(lx - 7, ly - 34, 2.5, '#ffe5a3');
        halo(lx - 7, ly - 34, 9, gold);
      }
      if (empty) continue;
      if (i < 0) {
        dot(x, y, 74, '#c4be91', 37);
        dot(x, y, 60, '#668d7d', 30);
        dot(x, y, 55, '#46bab4', 27);
      } else
        for (let j = 0; j < 3; j++) {
          let [lx, ly] = iso(u - 36 + j * 16, v + 47);
          c.save();
          c.translate(lx, ly);
          B(0, 0, 0, 0.28, 0.43, 5, [ivory, metal, orange][j]);
          B(0, 0, 5, 0.24, 0.23, 4, ink);
          c.restore();
        }
    }
  }
  function truck(a, b, axis, dir, j) {
    let [x, y] = iso(a, b);
    c.save();
    c.translate(x, y);
    let hue = [orange, '#fdf3da', ice, '#e74e3b', mint][Math.abs(j) % 5];
    dot(0, 2, 14, '#0005', 6);
    let part = (l, z, w, h, color) =>
      B(
        axis ? 0 : l * dir,
        axis ? l * dir : 0,
        z,
        axis ? 0.28 : w,
        axis ? w : 0.28,
        h,
        color
      );
    part(0, 0, 0.62, 4, ink);
    part(-0.11, 4, 0.39, 9, hue);
    part(0.21, 4, 0.19, 6, '#314f63');
    part(0.21, 10, 0.21, 1.5, ivory);
    for (let d of [-1, 1])
      dot(
        (dir * 10 - d * 3) * (axis ? -1 : 1),
        (dir * 10 + d * 3) * 0.5 - 3,
        1.3,
        '#fff8bb'
      );
    c.restore();
  }
  function outside(x, y, padding) {
    if (trans || inside >= 0 || sceneZoom <= 1) return false;
    const scale = baseScale() * sceneZoom;
    const px = w() / 2 + ox + x * scale,
      py = mid() + oy + y * scale;
    const margin = padding * scale;
    return (
      px < -margin ||
      px > innerWidth + margin ||
      py < -margin ||
      py > innerHeight + margin
    );
  }
  function flow() {
    let cycle = time % 10;
    for (let a of avenues)
      for (let b of streets)
        for (let axis of [0, 1]) {
          let [x, y] = iso(a + (axis ? 20 : -20), b + 20);
          if (outside(x, y, 34)) continue;
          ln(x, y, x, y - 22, ink, 2);
          rr(x - 4, y - 29, 8, 13, 2, ink);
          let go = (cycle + axis * 5) % 10 < 4.5;
          dot(x, y - (go ? 20 : 26), 2.5, go ? mint : '#ff5346');
        }
    for (let v of fleet)
      if (!outside(v.x, v.y, 38)) truck(v.a, v.b, v.axis, v.dir, v.id);
  }
  function paintTerrain() {
    if (!land) {
      land = document.createElement('canvas');
      land.width = mapWidth();
      land.height = mapHeight();
      c = land.getContext('2d');
      c.translate(land.width / 2, land.height / 2);
      terrain();
      c = ctx;
    }
  }
  // Cache falloff textures; only opacity changes at dusk.
  const gradients = new Map();
  function glow(x, y, r, h, color, power = 1) {
    let tile = gradients.get(color);
    if (!tile) {
      tile = document.createElement('canvas');
      tile.width = tile.height = 128;
      const g = tile.getContext('2d'),
        f = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      for (const [t, a] of [
        [0, 'ff'],
        [0.13, 'c5'],
        [0.36, '63'],
        [0.68, '1e'],
        [1, '00'],
      ])
        f.addColorStop(t, color + a);
      g.fillStyle = f;
      g.fillRect(0, 0, 128, 128);
      gradients.set(color, tile);
    }
    const opacity = c.globalAlpha;
    c.globalAlpha *= power;
    c.drawImage(tile, x - r, y - h, 2 * r, 2 * h);
    c.globalAlpha = opacity;
  }
  function bulb(x, y, r = 2) {
    glow(x, y, r * 11, r * 10, '#ff9330', 0.84);
    glow(x, y, r * 4, r * 4, '#ffcb63');
    dot(x, y, r, '#fffee4');
  }
  function pane(x, y, z, w, h, side = 1) {
    let u = 32 * (x - y),
      v = 16 * (x + y) - z - h / 2;
    glow(u, v, 24, 20, '#ff982e', 0.54);
    c.save();
    c.translate(u, v);
    c.transform(1, side * 0.5, 0, 1, 0, 0);
    rr(-16 * w, -h / 2, 32 * w, h, 1, '#ffe69b');
    c.restore();
  }
  function beams(x, y, axis, dir, big) {
    c.save();
    c.translate(x, y - 3);
    c.rotate(Math.atan2(dir * 0.5, axis ? -dir : dir));
    const d = big ? 17 : 11;
    glow(d + 15, 0, big ? 42 : 30, big ? 13 : 9, '#ffe59a', 0.74);
    for (let side of [-1, 1]) {
      const b = side * (big ? 4 : 2.5);
      glow(d, b, 9, 6, '#ffdc83');
      dot(d, b, 1.7, '#fffbd9');
      glow(-d, b, 7, 5, '#ff351b');
      dot(-d, b, 1.2, '#ff5633');
    }
    c.restore();
  }
  // Reuse a small set of light masks across every lot and camera zoom.
  const masks = new Map();
  function lightMask(key, paint) {
    let tile = masks.get(key);
    if (!tile) {
      tile = document.createElement('canvas');
      tile.width = 320;
      tile.height = 256;
      const target = c;
      c = tile.getContext('2d');
      c.translate(160, 152);
      c.globalCompositeOperation = 'lighter';
      paint();
      c = target;
      masks.set(key, tile);
    }
    return tile;
  }
  function nightLighting() {
    c.save();
    c.globalAlpha *= dim;
    c.globalCompositeOperation = 'lighter';
    for (const { x, y, i, core } of lots) {
      if (outside(x, y, 216)) continue;
      const hub = i - total - 2;
      const key = core
        ? 'core'
        : hub >= 0
          ? hub
          : !actors[i]
            ? 'land'
            : i === 0
              ? 'hq'
              : 'crew';
      const tile = lightMask(key, () => {
        for (const d of [-1, 1]) {
          const a = 68 * d - 67,
            b = (68 * d + 67) / 2;
          glow(a - 7, b, 62, 30, '#ffa83b', 0.58);
          glow(a - 7, b - 15, 18, 35, '#ffac45', 0.27);
          bulb(a - 7, b - 34, 2.7);
        }
        if (core) {
          glow(0, -39, 91, 83, '#ff9028', 0.7);
          emblem(0, -42, 1.4, gold);
        } else if (hub >= 0) {
          glow(0, -36, 98, 63, facilities[hub].color, 0.38);
          if (hub === 0)
            for (let j = -1; j <= 1; j++)
              for (let k = 0; k < 3; k++)
                pane(j * 0.69, 0.95, 16 + k * 10, 0.45, 5);
          if (hub === 1) for (let d of [-1, 1]) bulb(33 * d, 16 * d - 67, 3);
          if (hub === 2) {
            glow(0, -49, 45, 36, '#36ffc6', 0.56);
            for (let d of [-1, 1]) ln(0, 7, 60 * d, -23, '#62ffdf', 2);
          }
        } else if (actors[i]) {
          glow(0, 21, 76, 37, '#ff9936', 0.52);
          if (i === 0) {
            for (let k = -1; k <= 1; k++) {
              pane(0.15 + k * 0.32, 0.73, 10, 0.2, 12);
              pane(0.78, 0.1 + k * 0.32, 10, 0.2, 12, -1);
            }
            for (let d of [-1, 1]) glow(14 * d, -51, 32, 31, '#ffb949', 0.68);
            bulb(1.6, -104, 3.3);
          } else {
            for (let k = -2; k <= 2; k++)
              pane(0.15 + k * 0.26, 0.89, 22, 0.18, 5);
            for (let k = -1; k <= 1; k++)
              pane(0.99, 0.15 + k * 0.42, 14, 0.28, 10, -1);
            glow(-24, 5, 29, 28, '#ffae4f', 0.67);
          }
        }
      });
      c.drawImage(tile, x - 160, y - 152);
    }
    const lamp = lightMask('lamp', () => {
      bulb(0, -13, 1.9);
      glow(0, 4, 28, 13, '#ff8b36', 0.51);
    });
    for (const b of streets)
      for (const d of [-1, 1])
        for (const a of [66, 132]) {
          const [x, y] = iso(a, b + d * 20);
          if (!outside(x, y, 46))
            c.drawImage(lamp, 125, 114, 70, 60, x - 35, y - 38, 70, 60);
        }
    if (traffic)
      for (const v of fleet)
        if (!outside(v.x, v.y, 52)) beams(v.x, v.y, v.axis, v.dir, false);
    c.restore();
  }
  function overview() {
    paintTerrain();
    c.drawImage(land, -land.width / 2, -land.height / 2);
    for (let j = 0; j < 6; j++) {
      let b = ((time * 18 + 181 * j) % 1086) - 543;
      if (streets.some((s) => Math.abs(s - b) < 32)) continue;
      let [x, y] = iso(88, b);
      dot(x, y, 17, ink, 7);
      ln(x - 10, y + 4, x + 10, y - 6, ivory, 7);
      rr(x - 6, y - 9, 12, 7, 2, orange);
    }
    if (traffic) flow();
    for (let d of [-1, 1])
      for (let j = 0; j < 3; j++) {
        let [x, y] = iso(
          d * (Math.abs(avenues[0]) + 65 + j * 31),
          -106 + 76 * j
        );
        ln(x, y, x, y - 69, '#e6e6cf', 4);
        dot(x, y - 69, 5, orange);
        for (let l = 0; l < 3; l++) {
          let t = l * 2.094 + time * 0.95 + j;
          ln(
            x,
            y - 69,
            x + 29 * Math.cos(t),
            y - 69 + 32 * Math.sin(t),
            ivory,
            3
          );
        }
      }
    const van = trucks.get(tracking);
    let from = sites.get(van?.job?.from),
      to = sites.get(van?.job?.to),
      scale = baseScale() * sceneZoom;
    for (let { x, y, i, core } of lots) {
      if (outside(x, y, 180)) continue;
      c.save();
      c.translate(x, y);
      if (i < 0 && !core) {
        c.restore();
        continue;
      }
      if (i < 0) {
        if (pendingCount || over === positions.length) {
          halo(0, -41, 85 + 10 * Math.sin(time * 4), gold);
          ring(0, 0, 77, 38, gold, 3, time, 5.6);
        }
        halo(0, -32, 68, orange);
        for (let j = 0; j < 3; j++)
          ring(0, -24 - j * 12, 47 - 5 * j, 20 - j * 2, gold, 2, time + j, 5);
        dot(0, -41, 24, ink);
        emblem(0, -42, 1.4, gold);
        rr(-42, -5, 84, 17, 6, ink);
        text('HIVE CORE', 0, 7, 11, gold);
      } else {
        const hub = i - total - 2;
        if (hub >= 0) {
          c.drawImage(facilityArt(hub), -100, -115, 200, 170);
          if (from === i || to === i || over === i || (hub === 2 && qaError))
            ring(0, 0, 106, 51, facilities[hub].color, 3, time, 5.6);
          c.restore();
          continue;
        }
        const vacant = menu && i === actors.length;
        let selected =
          (preview &&
            (actors[i]?.id === preview || (vacant && preview === 'new'))) ||
          over === i ||
          from === i ||
          to === i;
        if (selected)
          ring(0, 0, 112, 56, i === over ? ivory : gold, 3, time * 0.6, 5.6);
        if (vacant) {
          poly(
            [
              [-92, 0],
              [0, -46],
              [92, 0],
              [0, 46],
            ],
            '#364737',
            gold
          );
          dot(0, -10, 18, ink);
          text('+', 0, -4, 19, gold);
          c.restore();
          continue;
        }
        if (actors[i]) works(kind(i), time);
        else {
          for (const x of [-35, 0, 35])
            tree(x, 6, 34 + Math.abs(x) * 0.4, true);
        }
        if (!actors[i]) {
          c.restore();
          continue;
        }
        for (let j = 0; j < (moving(i) && scale >= 0.5 ? 2 : 1); j++) {
          let t = (moving(i) ? time * 0.94 : 0) + i + j * 3.14;
          c.save();
          c.translate(Math.sin(t) * 60, 39 - 24 * Math.abs(Math.sin(t)));
          c.scale(0.58, 0.58);
          sprite({
            i: j + 2,
            goal: { thing: moving(i) ? 'terminal' : 'idle' },
            dir: Math.cos(t) > 0 ? 1 : -1,
            path: moving(i) ? [0] : [],
          });
          c.restore();
        }
      }
      c.restore();
    }
    if (dim > 0) {
      c.save();
      c.globalAlpha *= dim * 0.49;
      c.fillStyle = '#071740';
      c.fillRect(-5000, -5000, 10000, 10000);
      c.restore();
      nightLighting();
    }
    for (const v of trucks.values()) if (v !== van) drawRoute(v, false, scale);
    if (van) drawRoute(van, true, scale);
    labelBounds.length = 0;
    if (pendingCount) {
      const center = lots.find((p) => p.core);
      c.save();
      c.translate(center.x, center.y - 78);
      c.scale(Math.min(1 / scale, 1.55), Math.min(1 / scale, 1.55));
      rr(-57, -15, 114, 22, 7, ink);
      text(pendingCount + ' cần rà soát', 0, 0, 12, gold);
      labelBounds.push([
        center.x,
        center.y - 78,
        60 * Math.min(1 / scale, 1.55),
        18 * Math.min(1 / scale, 1.55),
      ]);
      c.restore();
    }
    for (let { x, y, i } of positions) {
      if (outside(x, y, 200)) continue;
      if (tracking && Math.hypot(x - van.x, y + 81 - van.y) < 80) continue;
      const vacant = menu && i === actors.length;
      const hub = facilities[i - total - 2];
      if (!actors[i] && !vacant && !hub) continue;
      let title = hub
        ? hub.title
        : vacant
          ? 'Ô đất trống · Crew mới'
          : (i ? short(i) : 'Captain') + ' · ' + cityStatus(actors[i]);
      c.save();
      c.translate(x, y + 56);
      let z = Math.min(1 / scale, 1.55);
      c.scale(z, z);
      let width = title.length * 7 + 26;
      labelBounds.push([x, y + 56, (width * z) / 2, 12 * z]);
      if (menu && !hub && !vacant && actors[i]?.id === lastDelivery)
        rr(-width / 2 - 1.5, -11.5, width + 3, 24, 7, gold);
      rr(-width / 2, -10, width, 21, 6, ink);
      dot(
        -width / 2 + 10,
        1,
        3,
        hub
          ? hub.color
          : vacant
            ? gold
            : moving(i)
              ? mint
              : ['waiting', 'failed', 'review'].includes(actors[i].state)
                ? gold
                : '#9eacc0'
      );
      text(title, 5, 4, 11, ivory);
      c.restore();
    }
    for (const v of trucks.values())
      if (v !== van && !outside(v.x, v.y, 90)) drawShipment(v, false);
    if (van) drawShipment(van, true);
  }
  let fleet = [],
    trucks = new Map(),
    sites = new Map(),
    garages = [],
    lanes = new Traffic(),
    routesCache = new Map(),
    pendingFollow,
    tracking = false,
    graph = [],
    docks = [],
    targetZoom = 1;
  const mapWidth = () => extent * 2 + 790,
    mapHeight = () => extent * 1.75 + 890;
  function roadsInit() {
    graph = [];
    docks = [];
    fleet = [];
    lanes = new Traffic();
    garages = [];
    routesCache.clear();
    const buildings = [...positions, lots.find((p) => p.core)];
    const node = (a, b, junction = false) => {
      let n = { a, b, junction, links: [], key: graph.length };
      graph.push(n);
      return n;
    };
    const join = (a, b) => {
      a.links.push(b);
      b.links.push(a);
    };
    for (let x of avenues) for (let y of streets) node(x, y, true);
    for (const p of buildings) {
      node(p.u, p.v + 93);
      if (p.i >= 0 && p.i <= total) node(p.u + 39, p.v + 93);
    }
    for (let line of [
      ...avenues.map((x) => graph.filter((n) => n.a === x)),
      ...streets.map((y) => graph.filter((n) => n.b === y)),
    ]) {
      line.sort((a, b) => a.a + a.b - b.a - b.b);
      line.slice(1).forEach((n, i) => join(line[i], n));
    }
    for (let p of buildings) {
      let n = graph.find((n) => n.a === p.u && n.b === p.v + 93);
      let dock = node(p.u, p.v + 53);
      dock.dock = true;
      join(n, dock);
      docks.push(dock);
      if (p.i >= 0 && p.i <= total) {
        const bay = node(p.u + 39, p.v + 53);
        bay.dock = true;
        join(
          graph.find((n) => n.a === bay.a && n.b === p.v + 93),
          bay
        );
        garages[p.i] = bay;
      }
    }
    for (let i = 0; i < Math.min(24, avenues.length * streets.length); i++) {
      let n = graph[i],
        car = { id: i, velocity: 32 + (i % 4) * 6 };
      setPath(car, [n, n.links[(i * 7 + 1) % n.links.length]]);
      if (!traffic) lanes.remove(car);
      fleet.push(car);
    }
  }
  function shortest(a, b) {
    const key = a.key * graph.length + b.key;
    if (routesCache.has(key)) return routesCache.get(key);
    const q = new Set(graph),
      cost = new Map([[a, 0]]),
      prev = new Map();
    while (q.size) {
      let n;
      for (let v of q)
        if (cost.has(v) && (!n || cost.get(v) < cost.get(n))) n = v;
      if (!n) throw Error('No connected road');
      if (n === b) break;
      q.delete(n);
      for (let v of n.links) {
        let d = cost.get(n) + Math.hypot(v.a - n.a, v.b - n.b);
        if (d < (cost.get(v) ?? Infinity)) {
          prev.set(v, n);
          cost.set(v, d);
        }
      }
    }
    let path = [b];
    while (path[0] !== a) path.unshift(prev.get(path[0]));
    routesCache.set(key, path);
    return path;
  }
  function setPath(car, path) {
    car.path = path;
    car.index = 0;
    car.offset = 0;
    car.done = 0;
    car.length = 0;
    for (let i = 1; i < path.length; i++)
      car.length += Math.hypot(
        path[i].a - path[i - 1].a,
        path[i].b - path[i - 1].b
      );
    locate(car);
    lanes.enter(car);
  }
  function locate(v) {
    let a = v.path[v.index],
      b = v.path[v.index + 1];
    v.axis = +(a.a === b.a);
    v.dir = Math.sign(b.a - a.a + b.b - a.b);
    v.len = Math.hypot(b.a - a.a, b.b - a.b);
    const side = laneOffset(v.path, v.index, v.offset, v.len) * v.dir;
    // Follow the street centerline, independent of lateral steering.
    if (v.owner) {
      const [x, y] = iso(
        a.a + (v.axis ? 0 : v.dir * v.offset),
        a.b + (v.axis ? v.dir * v.offset : 0)
      );
      v.cameraX = x;
      v.cameraY = y;
    }
    v.a = a.a + (v.axis ? -side : v.dir * v.offset);
    v.b = a.b + (v.axis ? v.dir * v.offset : side);
    [v.x, v.y] = iso(v.a, v.b);
  }
  function drive(v, dt) {
    let end = v.path[v.index + 1],
      left = v.len - v.offset;
    if (!v.owner && v.path.length === 2) {
      const choices = end.links.filter((n) => n !== v.path[0] && !n.dock);
      v.path.push(choices[(v.id + Math.floor(time / 5)) % choices.length]);
    }
    const step = lanes.step(v, time, Math.min(left, dt * v.velocity));
    if (!step) return false;
    v.offset += step;
    v.done += step;
    locate(v);
    if (v.offset < v.len - 0.001) return false;
    lanes.leave(v);
    if (!v.owner) {
      setPath(v, [end, v.path[2]]);
      return false;
    }
    if (v.index + 2 < v.path.length) {
      v.index++;
      v.offset = 0;
      locate(v);
      lanes.enter(v);
      return false;
    }
    v.at = end;
    return true;
  }
  function park(v) {
    lanes.release(v);
    v.at = v.home;
    v.part = 'park';
    v.path = null;
    v.job = null;
    v.progress = 0;
    v.waiting = v.blocked = false;
    v.axis = 1;
    v.dir = 1;
    [v.x, v.y] = iso(v.home.a, v.home.b);
    v.cameraX = v.x;
    v.cameraY = v.y;
  }
  function depart(v, to, part) {
    v.timer = 0;
    v.part = part;
    setPath(v, shortest(v.at, to));
  }
  function load(v) {
    v.part = 'load';
    v.timer = 0;
  }
  function nextJob(v) {
    v.job = v.queue.shift();
    v.progress = 0;
    if (!v.job) {
      if (v.at !== v.home) depart(v, v.home, 'return');
      else park(v);
      return;
    }
    const pickup =
      v.job.from === v.owner ? v.home : docks[sites.get(v.job.from)];
    if (pickup === v.at) load(v);
    else depart(v, pickup, 'empty');
  }
  function cargoTick(dt) {
    if (traffic) for (let car of fleet) drive(car, dt);
    for (const v of trucks.values()) {
      if (v.part === 'park') continue;
      v.timer += dt;
      if (v.part === 'load') {
        v.progress = Math.min(10, (10 * v.timer) / 1.7);
        if (v.timer >= 1.7)
          depart(
            v,
            v.job.to === v.owner ? v.home : docks[sites.get(v.job.to)],
            'run'
          );
      } else if (v.part === 'drop') {
        v.progress = 80 + Math.min(20, (20 * v.timer) / 1.6);
        if (v.timer >= 1.6) {
          v.part = 'received';
          v.timer = 0;
        }
      } else if (v.part === 'received') {
        if (v.timer >= 1.2) nextJob(v);
      } else {
        const arrived = drive(v, dt);
        if (v.part === 'run') v.progress = 10 + (70 * v.done) / v.length;
        if (arrived) {
          if (v.part === 'return') nextJob(v);
          else if (v.part === 'empty') load(v);
          else {
            v.part = 'drop';
            v.timer = 0;
          }
        }
      }
    }
  }
  function cargoState(v) {
    return v.waiting
      ? 'Chờ đèn xanh'
      : v.blocked
        ? 'Nhường đường'
        : {
            park: 'Đang đỗ',
            return: 'Về bãi',
            empty: 'Đến lấy hàng',
            load: 'Nhận hàng',
            run: 'Đang giao',
            drop: 'Dỡ hàng',
            received: 'Đã giao',
          }[v.part];
  }
  // Render routes under labels and trucks, including paths entering the viewport.
  function drawRoute(v, focused, scale) {
    if (!v.path) return;
    const width = routeWidth(v.part, scale, focused);
    if (!width) return;
    c.save();
    if (tracking && !focused) c.globalAlpha *= 0.42;
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(v.x, v.y);
    for (let k = v.index + 1; k < v.path.length; k++) {
      const n = v.path[k];
      c.lineTo(...iso(n.a, n.b));
    }
    c.lineWidth = width + 2 / scale;
    c.strokeStyle = '#131f30a1';
    c.stroke();
    const step = Math.max(1, 0.7 / scale);
    c.setLineDash([9 * step, 5 * step]);
    c.lineDashOffset = -time * 15;
    c.lineWidth = width;
    c.strokeStyle = v.color;
    c.stroke();
    c.restore();
  }

  const labelBounds = [];
  function drawShipment(v, focused) {
    const paint = v.color;
    if (v.part === 'park' && !focused) {
      truck(v.home.a, v.home.b, 1, 1, 0);
      dot(v.x, v.y - 10, 4, paint);
      return;
    }
    c.save();
    c.translate(v.x, v.y);
    ring(0, 0, 29, 15, paint, 2);
    if (focused) halo(0, -9, 28, paint);
    hauler(
      v.axis,
      v.dir,
      v.part === 'run' ||
        (v.part === 'drop' && v.timer < 0.75) ||
        (v.part === 'load' && v.timer > 0.8),
      time,
      paint
    );
    if (dim && v.part === 'run') {
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha *= dim;
      beams(0, 0, v.axis, v.dir, true);
      c.restore();
    }
    if (['load', 'drop'].includes(v.part)) {
      let t = Math.min(1, v.timer / 1.5);
      if (v.part === 'load') t = 1 - t;
      rr(-6 + 29 * t, -24 - 20 * Math.sin(t * Math.PI), 13, 13, 2, gold);
    }
    let z = Math.min(1.85, 1 / (fit() * sceneZoom));
    c.translate(0, -35);
    c.scale(z, z);
    if (!focused && (tracking || (trucks.size > 13 && z >= 1.8))) {
      c.restore();
      return;
    }
    let label = focused ? v.name + ' · ' + cargoState(v) : v.name,
      width = label.length * 7 + 24;
    const left = v.x,
      top = v.y - 35 - 12 * z,
      half = (width * z) / 2;
    if (
      !tracking &&
      labelBounds.some(
        ([x, y, w, h]) =>
          Math.abs(x - left) < w + half && Math.abs(y - top) < h + 12 * z
      )
    ) {
      c.restore();
      return;
    }
    labelBounds.push([left, top, half, 12 * z]);
    rr(-width / 2, -23, width, 22, 6, paint);
    text(label, 0, -8, 12, ink);
    poly(
      [
        [-5, -2],
        [5, -2],
        [0, 4],
      ],
      orange
    );
    c.restore();
  }
  function primary() {
    return (
      trucks.get(tracking) ??
      [...trucks.values()].find((v) => v.job) ??
      trucks.get(lastDelivery) ??
      trucks.values().next().value
    );
  }
  function trackTruck(v = primary()) {
    if (!v || trans) return;
    if (tracking === v.owner) {
      reset();
      return;
    }
    if (inside >= 0) {
      pendingFollow = v.owner;
      openRoom(-1);
      return;
    }
    touring = false;
    tracking = v.owner;
    targetZoom = Math.min(7, 2.25 / fit());
    ui();
  }
  function constrain(dt) {
    if (inside >= 0) return;
    let d = 1 - Math.exp(-8 * dt);
    if (tracking) {
      sceneZoom += (targetZoom - sceneZoom) * d;
      if (Math.abs(targetZoom - sceneZoom) < 0.00001) sceneZoom = targetZoom;
    }
    sceneZoom = Math.max(
      sceneZoom,
      (w() + 4) / mapWidth() / fit(),
      (innerHeight + 16) / mapHeight() / fit()
    );
    let s = fit() * sceneZoom;
    if (tracking) {
      const van = trucks.get(tracking);
      ox += (-van.cameraX * s - ox) * d;
      oy += ((16 - van.cameraY) * s - oy) * d;
    }
    let x = (mapWidth() * s) / 2 - 1,
      y = (mapHeight() * s) / 2 - 1;
    ox = Math.min(x - w() / 2, Math.max(w() / 2 - x, ox));
    oy = Math.min(y - mid(), Math.max(innerHeight - mid() - y, oy));
  }

  function hauler(axis, dir, loaded, t, paint) {
    const ns = axis ? -dir : dir,
      pulse = 0.65 + 0.35 * Math.sin(t * 6),
      rot = t * 5.5;
    const P = (u, v, z) => {
      const gx = axis ? -v * dir : u * dir,
        gy = axis ? u * dir : v * dir;
      return [32 * (gx - gy), 16 * (gx + gy) - z];
    };
    const bx = (u, v, z, l, w, h, tC, lC, rC) => {
      const gx = axis ? -v * dir : u * dir,
        gy = axis ? u * dir : v * dir;
      B(gx, gy, z, axis ? w : l, axis ? l : w, h, tC, lC, rC);
    };
    const wheel = (u, v) => {
      const [x, y] = P(u, v, 2.3);
      dot(x, y, 3.1, '#16191f', 2.7);
      dot(x, y, 1.3, '#8e9aa8', 1.1);
    };
    const drawTrailer = () => {
      bx(-0.19, 0, 2.4, 0.58, 0.38, 2.2, '#343a46', '#242830', '#1b1e25');
      bx(-0.19, 0, 4.6, 0.58, 0.38, 1.1, '#f2741f', '#c9530e', '#9c3d08');
      if (loaded) {
        const [gx, gy] = P(-0.19, 0, 11.5);
        c.save();
        c.globalAlpha = 0.22 + 0.14 * pulse;
        dot(gx, gy, 12, '#ffbe2e', 8);
        c.restore();
        bx(-0.19, 0, 5.7, 0.46, 0.3, 7.2, paint, paint, '#845935');
        bx(-0.19, 0, 12.9, 0.38, 0.22, 0.7, '#fff0a6', '#ffd24d', '#d99110');
        const [ex, ey] = P(-0.19, 0, 13.7);
        emblem(ex, ey, 0.24, '#4a2800');
        const [a1, b1] = P(-0.36, ns * 0.155, 9.2),
          [a2, b2] = P(-0.02, ns * 0.155, 9.2);
        ln(a1, b1, a2, b2, '#fff3b0', 1.1);
      } else {
        for (let i = -3; i <= 2; i++) {
          const u = -0.19 + i * 0.085,
            [x1, y1] = P(u, -0.16, 5.8),
            [x2, y2] = P(u, 0.16, 5.8);
          ln(x1, y1, x2, y2, '#7c350c', 1);
        }
      }
      if (dir < 0) {
        const [t1, y1] = P(-0.48, -0.12, 4.2),
          [t2, y2] = P(-0.48, 0.12, 4.2);
        dot(t1, y1, 1.3, '#ff3b30', 1.1);
        dot(t2, y2, 1.3, '#ff3b30', 1.1);
      }
    };
    const drawHitch = () => {
      bx(0.13, 0, 2.9, 0.1, 0.15, 1.8, '#495160', '#313742', '#232730');
    };
    const drawCab = () => {
      bx(0.33, 0, 2.4, 0.3, 0.37, 2.4, '#2d323d', '#1f232b', '#171a20');
      bx(0.33, 0, 4.8, 0.3, 0.37, 8.2, paint, '#d95b12', '#a6400a');
      bx(0.3, 0, 13.0, 0.23, 0.33, 1.7, '#ff9b4a', '#e06619', '#b34a0d');
      const sv = ns * 0.188;
      poly(
        [
          P(0.24, sv, 8.5),
          P(0.43, sv, 8.5),
          P(0.43, sv, 12.1),
          P(0.26, sv, 12.1),
        ],
        '#243b4d',
        '#172633'
      );
      const [w1, wy1] = P(0.27, sv, 11.6),
        [w2, wy2] = P(0.41, sv, 11.6);
      ln(w1, wy1, w2, wy2, '#7cd4ff', 1);
      if (dir > 0) {
        poly(
          [
            P(0.483, -0.14, 8.6),
            P(0.483, 0.14, 8.6),
            P(0.483, 0.14, 12.2),
            P(0.483, -0.14, 12.2),
          ],
          '#32536b',
          '#192a38'
        );
        const [g1, gy1] = P(0.485, -0.11, 11.6),
          [g2, gy2] = P(0.485, 0.11, 11.6);
        ln(g1, gy1, g2, gy2, '#9ce2ff', 1.1);
        const [h1, hy1] = P(0.485, -0.12, 4.5),
          [h2, hy2] = P(0.485, 0.12, 4.5);
        dot(h1, hy1, 1.4, '#fff4b8', 1.2);
        dot(h2, hy2, 1.4, '#fff4b8', 1.2);
      }
      const [bx0, by0] = P(0.31, 0, 15.3);
      dot(bx0, by0, 1.7, '#3a3f4a', 1.1);
      const sx = Math.cos(rot) * 5.5,
        sy = Math.sin(rot) * 2.8;
      c.save();
      c.globalAlpha = 0.35 + 0.25 * pulse;
      poly(
        [
          [bx0, by0 - 1],
          [bx0 + sx - sy * 0.4, by0 - 1 + sy + sx * 0.2],
          [bx0 + sx + sy * 0.4, by0 - 1 + sy - sx * 0.2],
        ],
        '#ffcf40'
      );
      dot(bx0, by0 - 1, 3.2, '#ffaa00', 2.4);
      c.restore();
      dot(bx0, by0 - 1, 1.3, '#fff0a0', 1.1);
    };
    poly(
      [P(-0.5, -0.22, 0), P(0.5, -0.22, 0), P(0.5, 0.22, 0), P(-0.5, 0.22, 0)],
      'rgba(0,0,0,0.28)'
    );
    const axles = [-0.36, -0.08, 0.34];
    for (const u of axles) wheel(u, -ns * 0.18);
    if (dir > 0) {
      drawTrailer();
      drawHitch();
      drawCab();
    } else {
      drawCab();
      drawHitch();
      drawTrailer();
    }
    for (const u of axles) wheel(u, ns * 0.19);
  }

  const key = (x, y) => x + 100 * y,
    act = {},
    plans = [];
  let paths, grid;
  const tile = (x, y) => tiles.has(key(Math.floor(x), Math.floor(y))),
    dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function buildGrid() {
    grid = new Map();
    for (let x = 0.5; x < 24; x += 0.5)
      for (let y = 0.5; y < 20; y += 0.5) {
        if (
          !tile(x - 0.2, y - 0.2) ||
          !tile(x + 0.2, y + 0.2) ||
          !tile(x - 0.2, y + 0.2) ||
          !tile(x + 0.2, y - 0.2)
        )
          continue;
        if (
          props.some(
            (p) =>
              Math.abs(x - p.x) < (p.thing === 'holotable' ? 1.45 : 0.98) &&
              Math.abs(y - p.y) < (p.thing === 'holotable' ? 1.45 : 0.6)
          )
        )
          continue;
        grid.set(key(x, y), { x, y });
      }
    for (let n of grid.values())
      n.links = [0.5, -0.5, 50, -50]
        .map((d) => grid.get(key(n.x, n.y) + d))
        .filter(Boolean);
    let seen = new Set([grid.values().next().value]);
    for (let n of seen) for (let v of n.links) seen.add(v);
    paths = [...seen];
    for (let p of props) {
      p.at = {
        x: p.x,
        y:
          p.y +
          (p.type === 'map'
            ? 1.5
            : ['desk', 'lab'].includes(p.type)
              ? 0.8
              : ['read', 'bench', 'sofa'].includes(p.type)
                ? 0
                : 0.86),
      };
      p.near = nearest(p.at);
    }
  }
  function nearest(a) {
    return paths.reduce((b, n) => (dist(a, n) < dist(a, b) ? n : b));
  }
  function route(a, p) {
    let n = nearest(a),
      end = p.near,
      q = [n],
      prev = new Map([[n, null]]);
    for (let b of q) {
      if (b === end) break;
      for (let v of b.links)
        if (!prev.has(v)) {
          q.push(v);
          prev.set(v, b);
        }
    }
    let r = [p.at];
    for (let i = end; i; i = prev.get(i)) r.unshift(i);
    return r;
  }
  function sprite(a) {
    const resting = inside >= 0 && !moving(inside);
    let k = resting ? 'idle' : pose(a.goal.thing),
      walk = !resting && a.path.length,
      t = time * 6 + a.i,
      col = a.i ? colors[a.i % 6] : hues[kind(inside)],
      code = !walk && (k === 'desk' || k === 'lab'),
      read = !walk && k === 'read',
      sit = code || read || (!walk && ['sofa', 'bench'].includes(k));
    if (a === focus) {
      dot(0, 0, 20, '#ffbe51', 10);
      dot(0, 0, 17, ink, 8);
    }
    if (sit) rr(-12, -12, 24, 9, 4, ink);
    dot(0, 1, 15, '#0006', 6);
    c.save();
    if (!a.i) c.scale(1.22, 1.22);
    c.scale(!walk && a.facing ? a.facing : code ? -1 : walk ? a.dir : 1, 1);
    c.translate(
      0,
      (walk ? Math.abs(Math.sin(t * 2)) * -3 : Math.sin(t * 0.45) * 0.8) -
        (sit ? 6 : 0)
    );
    for (let i of [-1, 1]) {
      let dx = code ? -8 : walk ? Math.sin(t * 2) * 6 * i : 0;
      rr(i * 6 - 5 + dx, -9, 10, 9, 4, ink);
      rr(i * 6 - 5 + dx, -8, 9, 5, 2, col);
    }
    rr(-10, -24, 20, 18, 6, ink);
    rr(-8, -22, 16, 12, 4, col);
    rr(-5, -21, 10, 9, 3, '#425470');
    let bob = (read ? 4 : 0) + (code ? Math.sin(t) * 1.4 : 0);
    c.save();
    c.translate(0, bob);
    ln(0, -40, 1, -50, ink, 2);
    dot(1, -50, 3, col);
    rr(-16, -44, 32, 25, 10, ink);
    rr(
      -14,
      -42,
      28,
      20,
      8,
      !a.i ? '#39465b' : ['#8396ac', '#f5faf1', '#f5d6ad'][mi]
    );
    rr(-12, -41, 24, 4, 3, col);
    rr(code ? -14 : -10, -39, code ? 15 : 25, 16, 7, '#101e35');
    for (let i of [0, 1])
      dot(
        (code ? -11 : -3) + i * (code ? 5 : 10),
        -31,
        2,
        col,
        Math.sin(t * 0.56) > 0.98 ? 0.6 : 3
      );
    rr(-17, -35, 5, 10, 2, col);
    rr(13, -35, 5, 10, 2, col);
    botGear(a, col);
    c.restore();
    for (let i of [-1, 1]) {
      let x = i * 6 + (code ? -15 : i * 6),
        y = code
          ? -20 + Math.sin(t * 3) * i * 3
          : walk
            ? -13 + Math.cos(t * 2) * i * 6
            : k === 'shelf'
              ? -25 - 9 * Math.sin(t)
              : -12;
      if (a.facing && !walk && i === 1) {
        x = 19;
        y = -25 + 5 * Math.sin(t);
      }
      ln(i * 9, -20, x, y, ink, 6);
      dot(x, y, 4, ivory);
    }
    if (!walk && k === 'design') {
      rr(-9, -21, 19, 14, 2, ink);
      rr(-7, -19, 15, 10, 1, '#ce86ff');
      ln(4 + 5 * Math.sin(t), -14, 14, -25, ivory, 2);
    } else if (!walk && k === 'review') {
      rr(-9, -20, 20, 14, 2, ink);
      for (let j = 0; j < 3; j++)
        ln(-6, -17 + j * 4, 7, -17 + j * 4, j % 2 ? mint : '#f88', 2);
    } else if (read || a.book) {
      poly(
        [
          [-13, -19],
          [0, -15],
          [13, -19],
          [12, -6],
          [0, -2],
          [-12, -6],
        ],
        ivory,
        '#bd5c29'
      );
      ln(0, -15, Math.sin(t * 0.65) * 10, -19, '#fff', 2);
      ln(0, -15, 0, -3, '#bf7435', 1);
      for (let i = 0; i < 3; i++)
        ln(-10, -15 + 3 * i, -3, -13 + 3 * i, '#987751');
    } else if (k === 'cafe' && !walk) {
      rr(7, -16, 10, 10, 2, ivory);
      dot(12, -22 + Math.sin(t) * 2, 3, '#ffffff88');
    }
    c.restore();
    if (code) {
      rr(-10, -21, 17, 14, 4, '#263b54');
      rr(-8, -20, 13, 3, 1, col);
      ln(-3, -8, -3, -4, ink, 3);
    }
    if (focus === a || !a.i || a.i === 1) {
      rr(-32, -72, 64, 16, 5, ink);
      text(a.name, 0, -60, 10, col);
    }
  }
  function cache(fn, w, h, x, y) {
    const b = document.createElement('canvas');
    const density = Math.min(1.25, devicePixelRatio);
    b.width = w * density;
    b.height = h * density;
    c = b.getContext('2d');
    c.scale(density, density);
    c.translate(x, y);
    fn();
    c = ctx;
    return () => ctx.drawImage(b, -x, -y, w, h);
  }
  const actions = {
    'Chỉ huy': 'throne pedestal banner',
    'Điều phối': 'holotable tactical',
    'Định tuyến': 'astrolabe navdesk helm viewport',
    'Truyền tin': 'comms radardish telemetry console',
    'Vẽ mẫu': 'easel drafttable paintcart',
    'Phối màu': 'colorwall swatchrack fabricrack lightbox',
    'Dựng cảnh': 'cyclorama tripod backdrop softbox sculpture',
    'Xem tài liệu': 'moodboard lounge planter bugboard',
    'In thử': 'plotter',
    'Kiểm tra máy chủ': 'serverrack thermalunit cablespool patchpanel',
    'Đo tải': 'chiller generator pipevalve',
    'Lập trình': 'terminal triplescreen',
    'Lắp ráp': 'roboarm conveyor welder gantry',
    'Chạy thử': 'trackgate pylon lidar',
    'Quét lỗi': 'scanner airlock biopod decon sterilizer',
    'Test mobile': 'devicerack',
    'Phân tích': 'oscilloscope microscope',
  };
  const labelOf = (t) =>
    Object.keys(actions).find((n) => actions[n].split(' ').includes(t));
  function pose(t) {
    return (
      {
        'Chỉ huy': 'review',
        'Phối màu': 'design',
        'Vẽ mẫu': 'design',
        'Xem tài liệu': 'read',
        'Lập trình': 'desk',
        'Truyền tin': 'desk',
        'Test mobile': 'lab',
        'Đo tải': 'review',
        'Phân tích': 'lab',
        'Kiểm tra máy chủ': 'shelf',
        'Quét lỗi': 'review',
      }[labelOf(t)] || 'review'
    );
  }
  function deckFloor(k) {
    const f = k ? hues[k] : gold;
    const mat = [
      {
        carpet: '#9f303b',
        tile: '#394257',
        steel: '#283143',
        glass: '#265573',
      },
      {
        wood: '#d79962',
        park: '#609576',
        carpet: '#896193',
        tile: '#efc99c',
        glass: '#8285ac',
      },
      { steel: '#37455b', tile: '#607385', carpet: '#224665' },
      { tile: '#bfd5de', glass: '#779ab6', steel: '#557687' },
    ][k];
    for (let [x, y, w, d, m] of L.floors) {
      box(x, y, -43, w, d, 37, metal, ink, '#243247');
      box(x, y, -9, w, d, 3, f, f, f);
      box(x, y, -6, w, d, 6, mat[m]);
      for (let i = x; i < x + w; i++)
        for (let j = y; j < y + d; j++) {
          box(
            i + 0.01,
            j + 0.01,
            0,
            0.98,
            0.98,
            0.2,
            shade(mat[m], 1.03 + 0.04 * Math.cos(i * 31 + j * 3))
          );
          if (!tile(i + 0.5, j - 0.5)) {
            box(i, j, 0, 1, 0.14, 54, metal, k === 1 ? '#975846' : ink);
            box(
              i + 0.04,
              j + 0.16,
              7,
              0.92,
              0.02,
              39,
              f,
              k === 1 ? '#ffdb9f' : '#38617b'
            );
            box(i, j, 54, 1, 0.14, 2, f, f, f);
          }
          if (!tile(i - 0.5, j + 0.5)) {
            box(i, j, 0, 0.15, 1, 53, metal);
            box(
              i + 0.16,
              j + 0.04,
              6,
              0.02,
              0.92,
              42,
              f,
              f,
              k === 1 ? '#ffc381' : '#20455d'
            );
            box(i, j, 53, 0.16, 1, 2, f, f, f);
          }
          if (!tile(i + 0.5, j + 1.5))
            box(i + 0.08, j + 1, -32, 0.84, 0.04, 15, ink, metal);
          if (!tile(i + 1.5, j + 0.5))
            box(i + 1, j + 0.08, -32, 0.04, 0.84, 15, ink, ink, metal);
        }
    }
    if (!k) {
      box(10.7, 1.5, 1, 2.6, 17, 1, '#8c2637');
      for (let x of [10.7, 13.2]) box(x, 1.5, 2, 0.08, 17, 1, gold);
      for (let j = 0; j < 4; j++) {
        B(12, 3, 2 + 6 * j, 5 - 0.55 * j, 3.8 - 0.4 * j, 6, metal, gold, ink);
      }
    } else if (k === 1) {
      for (let [x, y, r] of [
        [5, 5, 130],
        [6, 14, 133],
        [14, 4, 90],
      ]) {
        dot(X(x, y), Y(x, y), r, '#ac354855', r / 2);
        ring(X(x, y), Y(x, y), r - 6, r / 2 - 3, ivory, 2);
      }
    } else if (k === 2) {
      for (let x of [4, 16])
        for (let j = 3; j < 17; j++) {
          box(x, j, 1, 0.45, 1, 1, ink);
          box(x, j, 2, 0.45, 0.55, 1, gold);
        }
    } else {
      box(2, 2, 1, 20, 3, 1, '#27526c');
      for (let j = 2; j < 22; j++) box(j, 3.4, 2, 0.6, 0.1, 1, ivory);
      for (let y of [2, 5]) box(2, y, 2, 20, 0.07, 1, mint);
    }
  }
  function item(p, k) {
    const t = p.thing,
      f = k ? hues[k] : gold,
      u = time + p.id,
      v = Math.sin(u * 2),
      white = '#e1eff3',
      rose = '#ff6279',
      wood = '#d98b58';
    dot(0, 2, 46, '#03061640', 21);
    const table = (col = metal) => {
      B(0, 0, 0, 1.65, 0.7, 24, metal);
      B(0, 0, 23, 2.1, 1, 6, col);
    };
    function monitor(x, y, w, h, col) {
      rr(x - w / 2 - 3, y - h - 3, w + 6, h + 6, 4, ink);
      rr(x - w / 2, y - h, w, h, 2, '#213750');
      for (let j = 0; j < 5; j++)
        rr(
          x - w * 0.43,
          y - h + 3 + j * h * 0.18,
          w * (0.48 + 0.28 * Math.sin(u + j)),
          2,
          1,
          j === 2 ? white : col
        );
    }
    if (t === 'throne') {
      halo(0, -97, 119, gold);
      ring(0, -103, 74, 74, gold, 2);
      ring(0, -103, 67, 67, gold, 4, time * 0.35, 4);
      for (let j = -4; j <= 4; j++) {
        let h = 151 - Math.abs(j) * 17;
        rr(j * 12 - 5, -h - 28, 10, h, 2, j % 2 ? gold : metal);
      }
      rr(-35, -152, 70, 111, 13, ink);
      emblem(0, -121, 1.65, gold);
      rr(-27, -88, 54, 48, 6, '#ae283d');
      rr(-30, -60, 60, 20, 6, rose);
      for (let j of [-1, 1]) rr(j * 34 - 6, -73, 12, 40, 3, gold);
      rr(-54, -203, 108, 19, 5, ink);
      text('CAPTAIN HQ', 0, -190, 12, gold);
    } else if (t === 'banner') {
      ln(0, 0, 0, -146, gold, 5);
      ln(-28, -140, 28, -140, gold, 5);
      poly(
        [
          [-23, -138],
          [23, -138],
          [23, -53],
          [0, -32],
          [-23, -53],
        ],
        '#95233a',
        gold
      );
      emblem(0, -97, 1.2, gold);
    } else if (t === 'holotable') {
      c.translate(-36, 26);
      c.scale(0.88, 0.88);
      for (let j = 0; j <= 26; j += 3)
        dot(0, -j, 102, j === 15 ? gold : ink, 49);
      ring(0, -27, 96, 44, ice, 2);
      halo(0, -67, 98, ice);
      for (let j = 1; j < 5; j++) {
        let r = j * 21,
          a = u / j + j;
        ring(0, -63, r, r * 0.45, ice + '99', 1.4);
        dot(r * Math.cos(a), -63 + 0.45 * r * Math.sin(a), 4 + j, colors[j]);
      }
      dot(0, -65, 17, gold);
      halo(0, -65, 42, gold);
    } else if (
      [
        'telemetry',
        'comms',
        'tactical',
        'helm',
        'navdesk',
        'viewport',
      ].includes(t)
    ) {
      B(0, 0, 0, 1.5, 0.65, 29, metal);
      B(0, 0, 29, 1.8, 0.7, 3, gold);
      rr(-45, -91, 90, 63, 7, ink);
      if (['telemetry', 'helm', 'viewport'].includes(t)) {
        for (let j = 1; j <= 3; j++) ring(0, -59, j * 9, j * 9, ice + '88');
        ln(0, -59, 26 * Math.cos(u), -59 + 26 * Math.sin(u), mint, 2);
        dot(9, -49, 3, orange);
        dot(-11, -68, 3, ice);
      } else {
        text('HIVE', 0, -76, 10, gold);
        for (let j = 0; j < 3; j++) {
          rr(-34, -68 + j * 12, 68, 6, 2, metal);
          rr(
            -34,
            -68 + j * 12,
            42 + 17 * Math.sin(j + u),
            6,
            2,
            [mint, ice, orange][j]
          );
        }
      }
    } else if (
      [
        'pedestal',
        'astrolabe',
        'radardish',
        'lidar',
        'sculpture',
        'pylon',
      ].includes(t)
    ) {
      B(0, 0, 0, 1, 1, 38, k ? white : metal);
      halo(0, -65, 48, f);
      for (let j = 0; j < 3; j++)
        ring(0, -70, 33, 12, f, 2, 0, 6.29, u * 0.6 + j);
      emblem(0, -70 + v * 4, 1, f);
    } else if (t === 'planter') {
      B(0, 0, 0, 1, 1, 25, ivory);
      for (let j = -4; j < 5; j++) {
        ln(0, -20, j * 9, -70 + j * j * 2, metal, 2);
        dot(j * 9, -75 + j * j * 2, 13, j % 2 ? mint : '#159c80', 23);
      }
    } else if (t === 'lounge') {
      B(0, 0, 0, 3, 1.3, 20, '#f88065');
      B(0, -0.55, 20, 3, 0.28, 26, '#fca880');
      for (let x of [-1, 0, 1]) B(x, 0, 20, 0.84, 0.8, 6, ivory);
    } else if (t === 'moodboard' || t === 'fabricrack' || t === 'bugboard') {
      B(0, 0, 0, 2.3, 0.6, 80, wood);
      for (let j = 0; j < 3; j++)
        for (let i = 0; i < 9; i++) {
          let x = -1 + i * 0.244;
          B(
            x,
            0.36,
            2 + j * 26,
            0.21,
            0.28,
            15 + 7 * Math.abs(Math.sin(i + j)),
            colors[(i + j) % 6]
          );
        }
    } else if (
      [
        'easel',
        'backdrop',
        'cyclorama',
        'moodboard',
        'colorwall',
        'fabricrack',
        'swatchrack',
        'lightbox',
        'bugboard',
      ].includes(t)
    ) {
      let w = t === 'easel' ? 58 : 108;
      for (let j of [-1, 1]) ln(j * w * 0.4, 0, 0, -106, wood, 6);
      rr(-w / 2 - 4, -100, w + 8, 76, 4, wood);
      rr(-w / 2, -96, w, 68, 2, ivory);
      if (['easel', 'backdrop', 'cyclorama'].includes(t)) {
        dot(-8, -69, 16, orange);
        poly(
          [
            [-w / 2, -29],
            [3, -72],
            [w / 2, -29],
          ],
          '#664c80'
        );
        poly(
          [
            [-w / 2, -29],
            [-9, -52],
            [w / 2, -29],
          ],
          '#428497'
        );
      } else
        for (let j = 0; j < 12; j++)
          rr(
            -50 + (j % 4) * 26,
            -92 + Math.floor(j / 4) * 21,
            22,
            18,
            2,
            colors[(p.id + j) % 6]
          );
    } else if (t === 'tripod' || t === 'softbox') {
      for (let j of [-1, 0, 1]) ln(j * 26, 0, 0, -74, ink, 4);
      rr(-21, -91, 42, 31, 5, ink);
      dot(0, -77, t === 'tripod' ? 11 : 29, t === 'tripod' ? ice : ivory);
      halo(0, -77, 44, ivory);
    } else if (t === 'roboarm' || t === 'welder') {
      B(0, 0, 0, 1.3, 1.3, 20, metal);
      let points = [
        [0, -20],
        [-24, -72],
        [24 + v * 22, -97],
        [32 + v * 22, -57 + 12 * v],
      ];
      points.slice(1).forEach((b, i) => {
        ln(...points[i], ...b, ink, 19);
        ln(...points[i], ...b, orange, 13);
        dot(...points[i], 12, metal);
        dot(...points[i], 6, gold);
      });
      halo(...points[3], 25, ice);
    } else if (['serverrack', 'devicerack', 'patchpanel'].includes(t)) {
      B(0, 0, 0, 1.5, 1.3, 94, k === 3 ? white : metal);
      for (let j = 0; j < 6; j++) {
        rr(-41, -91 + j * 14, 81, 11, 2, ink);
        for (let i = 0; i < 6; i++)
          rr(
            -37 + i * 12,
            -88 + j * 14,
            8,
            5,
            1,
            Math.sin(u * 3 + j + i) > 0 ? f : metal
          );
      }
      if (k === 3)
        for (let j = -1; j <= 1; j++) {
          rr(j * 25 - 11, -66, 22, 42, 5, white);
          rr(j * 25 - 9, -62, 18, 32, 3, colors[j + 3]);
          dot(j * 25, -27, 1, ink);
        }
    } else if (['trackgate', 'gantry', 'airlock'].includes(t)) {
      for (let j of [-1, 1]) {
        rr(j * 45 - 7, -98, 14, 98, 3, metal);
        rr(j * 45 - 3, -90, 6, 78, 2, f);
      }
      rr(-55, -103, 110, 19, 4, ink);
      text(k === 3 ? 'QA LAB' : 'ASSEMBLY', 0, -89, 11, f);
      rr(-40, -50 + 36 * v, 80, 3, 1, f);
    } else if (
      [
        'generator',
        'thermalunit',
        'chiller',
        'decon',
        'scanner',
        'biopod',
        'sterilizer',
        'pipevalve',
        'cablespool',
      ].includes(t)
    ) {
      rr(-32, -86, 64, 86, 11, metal);
      dot(0, -6, 32, ink, 13);
      dot(0, -86, 32, white, 15);
      rr(-27, -71, 54, 58, 10, f + '77');
      ring(0, -44 + 24 * v, 31, 12, f, 3);
      emblem(0, -43, 1.3, white);
    } else if (k === 1 || t === 'conveyor') {
      table(k === 1 ? wood : metal);
      for (let j = -2; j <= 2; j++)
        B(j * 0.35, 0, 30, 0.31, 0.7, 4, k === 1 ? colors[j + 2] : white);
    } else {
      table(k === 3 ? white : metal);
      for (let i of t === 'triplescreen' ? [-1, 0, 1] : [0])
        monitor(i * 43, -39, i || t === 'triplescreen' ? 37 : 69, 36, f);
      rr(-17, -32, 38, 8, 2, white);
      dot(28, -26, 3, f);
    }
  }
  function visibleTeam(i) {
    return moving(i) ? worlds[i] : worlds[i].slice(0, 1);
  }
  function drawRoom(i) {
    let pl = room(i),
      k = pl.k;
    if (!pl.paint) pl.paint = cache(() => deckFloor(k), 1540, 960, 710, 140);
    pl.paint();
    const scale = fit() * sceneZoom;
    const cx = w() / 2 + ox - 64 * scale,
      cy = mid() + oy - 300 * scale;
    for (let p of [...props, ...visibleTeam(i)].sort(
      (a, b) => a.x + a.y - b.x - b.y
    )) {
      const x = X(p.x, p.y),
        y = Y(p.x, p.y);
      if (!trans && sceneZoom > 1) {
        const px = cx + x * scale,
          py = cy + y * scale;
        if (
          px < -180 * scale ||
          px > innerWidth + 180 * scale ||
          py < -100 * scale ||
          py > innerHeight + 220 * scale
        )
          continue;
      }
      c.save();
      c.translate(x, y);
      if (p.thing) item(p, k);
      else if (p.i === 5) drone(0, -39 + Math.sin(4 * time) * 4, gold);
      else sprite(p);
      c.restore();
    }
    if (moving(i)) exchange();
  }
  function room(i) {
    let pl = plans[kind(i)];
    ({ props, paths, tiles, L } = pl);
    crew = worlds[i];
    return pl;
  }
  function prepare() {
    layouts.forEach((layout, k) => {
      L = layout;
      tiles = new Map();
      for (let [x, y, w, d, m] of L.floors)
        for (let i = x; i < x + w; i++)
          for (let j = y; j < y + d; j++) tiles.set(key(i, j), m);
      props = L.props.map(([thing, x, y], id) => ({
        thing,
        x,
        y,
        id,
        type: 'k' + k + '_' + id,
      }));
      buildGrid();
      for (let p of props) {
        act[p.type] = labelOf(p.thing);
        p.at = nearest({ x: p.x, y: p.y + 1 });
        p.near = p.at;
      }
      let meet =
        k === 0
          ? [nearest({ x: 11, y: 9 }), nearest({ x: 13, y: 8 })]
          : [nearest({ x: 11, y: 10.5 }), nearest({ x: 13, y: 9.5 })];
      let routes = [
        [
          [0, 5, 3],
          [6, 8, 9],
          [11, 13, 12],
          [14, 15, 16],
          [7, 9, 8],
          [17, 10, 4],
        ],
        [
          [3, 0, 2],
          [9, 11, 12],
          [13, 14, 15],
          [7, 8, 16],
          [17, 1, 4],
          [6, 5, 10],
        ],
        [
          [17, 11, 18],
          [12, 14, 15],
          [0, 1, 2, 3],
          [7, 8, 9],
          [10, 18, 6],
          [13, 16, 4, 5],
        ],
        [
          [14, 15, 13],
          [5, 6, 7, 8],
          [9, 10, 11],
          [2, 0, 4],
          [12, 16, 10],
          [1, 3, 4],
        ],
      ][k];
      plans.push({
        routes,
        slots: routes.map((v) => v[0]),
        props,
        paths,
        tiles,
        L,
        meet,
        k,
      });
    });
  }
  function makeRoom(i) {
    let pl = room(i),
      team = [];
    for (let j = 0; j < 6; j++) {
      const goal = props[pl.slots[j]];
      team.push({
        i: j,
        name: j
          ? ['', 'Vega', 'Lex', 'Pulse', 'Byte', 'Relay'][j]
          : short(i).slice(0, 10),
        role: [
          'Lead Bot',
          'Specialist Bot',
          'Service · Docs',
          'Service · Test',
          'Service · IDE',
          'Courier',
        ][j],
        goal,
        ...goal.at,
        path: [],
        dir: 1,
        left: 2 + ((i + j) % 5),
      });
    }
    team.wait = 3 + (i % 8);
    team.count = 0;
    return team;
  }
  function send(a, p) {
    a.goal = p;
    a.path = route(a, p);
    a.left = 3 + Math.random() * 4;
  }
  function talk(i, manual = false) {
    let pl = room(i);
    if (!crew.pair) {
      const pair = manual ? [0, 1] : crew.count % 2 ? [1, 4] : [0, 1];
      crew.pair = pair;
      crew.clock = 0;
      crew.ticket = crew.count % 2;
      crew.count++;
      pair.forEach((id, j) => {
        let a = crew[id],
          at = pl.meet[j];
        a.returnTo = a.goal;
        send(a, { type: 'meeting', near: at, at });
        a.facing = j ? -1 : 1;
      });
    }
    if (manual) {
      crew.clock = 0;
      touring = false;
      followId = -1;
      focus = { x: 12, y: i ? 10 : 8.5 };
      targetZoom = 2.6;
      ui();
    }
  }
  act.meeting = 'Trao đổi';
  function tickBots(dt) {
    time += dt;
    cargoTick(dt);
    if (loft) return;
    if (inside < 0) return;
    {
      let i = inside;
      if (!moving(i)) return;
      let pl = room(i);
      if (!crew.pair && (crew.wait -= dt) <= 0) talk(i);
      for (let a of crew) {
        let next = a.path[0];
        if (next) {
          let d = dist(a, next),
            s = d ? Math.min(1, (dt * (a.i === 5 ? 6 : 4.4)) / d) : 1;
          a.dir = X(next.x - a.x, next.y - a.y) < 0 ? -1 : 1;
          a.x += (next.x - a.x) * s;
          a.y += (next.y - a.y) * s;
          if (s === 1) a.path.shift();
        } else if (!a.returnTo && (a.left -= dt) <= 0) {
          let options = pl.routes[a.i]
            .map((n) => props[n])
            .filter(
              (p) => p && !crew.some((b) => b.goal === p || b.returnTo === p)
            );
          if (options.length)
            send(a, options[(crew.count + a.i) % options.length]);
          else a.left = 2;
        }
      }
      if (crew.pair && crew.pair.every((j) => !crew[j].path.length)) {
        crew.clock += dt;
        if (crew.clock > 5.5) {
          for (let j of crew.pair) {
            let a = crew[j];
            send(a, a.returnTo);
            delete a.returnTo;
            delete a.facing;
          }
          crew.pair = null;
          crew.wait = 5.5 + (i % 4);
        }
      }
    }
  }
  function exchange() {
    if (!crew.pair || !crew.clock) return;
    let t = crew.clock,
      s = [short(inside), cityStatus(actors[inside])],
      v = Math.max(0, Math.min(1, (t - 1.5) / 2));
    let a = crew[crew.pair[0]],
      b = crew[crew.pair[1]];
    const px = X(a.x, a.y),
      py = Y(a.x, a.y),
      qx = X(b.x, b.y),
      qy = Y(b.x, b.y);
    let x = px + (qx - px) * v,
      y = py + (qy - py) * v - 20 - 28 * Math.sin(v * Math.PI);
    ln(px, py - 19, x, y, gold, 2);
    ln(x, y, qx, qy - 19, mint, 2);
    halo(x, y, 22, gold);
    rr(x - 9, y - 7, 18, 14, 3, gold);
    emblem(x, y, 0.44, ink);
    let text1 = s[t < 2.7 ? 0 : 1],
      cx = t < 2.7 ? px : qx,
      cy = (t < 2.7 ? py : qy) - 102,
      ww = text1.length * 7.1 + 28;
    rr(cx - ww / 2, cy - 16, ww, 29, 8, '#0e1628');
    text(text1, cx, cy + 3, 12, t < 2.7 ? ivory : mint);
  }
  function reset() {
    tracking = false;
    sceneZoom = 1;
    ox = oy = 0;
    focus = null;
    followId = -1;
    over = -1;
    ui();
  }
  function resize() {
    let d = density(1.25);
    screen.width = innerWidth * d;
    screen.height = innerHeight * d;
    loft?.resize();
    c.setTransform(d, 0, 0, d, 0, 0);
  }
  function fit() {
    return inside < 0 ? baseScale() : Math.min((w() - 20) / 1340, h() / 820);
  }
  function center() {
    return inside < 0 ? [0, 0] : [64, 300];
  }
  function screenPos(x, y) {
    let [a, b] = center(),
      s = fit() * sceneZoom;
    return [w() / 2 + ox + (x - a) * s, mid() + oy + (y - b) * s];
  }
  function drawScene(alpha, scale, at) {
    let [x, y] = center(),
      s = fit() * sceneZoom * flightScale;
    c.save();
    c.globalAlpha = alpha;
    c.translate(w() / 2, mid());
    c.scale(scale, scale);
    c.translate(ox, oy);
    c.scale(s, s);
    if (at) {
      c.translate(-at.x, -at.y);
    } else c.translate(-x, -y);
    if (inside < 0) overview();
    else {
      c.save();
      c.translate(x, y);
      c.scale(1.6, 1.6);
      paintTerrain();
      if (!backdrop) {
        const buf = document.createElement('canvas');
        buf.width = 1680;
        buf.height = 1050;
        c = buf.getContext('2d');
        c.translate(840, 525);
        c.drawImage(land, -land.width / 2, -land.height / 2);
        c = ctx;
        backdrop = buf;
      }
      c.drawImage(backdrop, -840, -525);
      rr(-1500, -1000, 3000, 2000, 0, '#06122399');
      c.restore();
      drawRoom(inside);
    }
    c.restore();
  }
  function render(dt, progress) {
    c.clearRect(0, 0, innerWidth, innerHeight);
    if (trans) {
      let t = progress,
        v = t * t * (3 - 2 * t),
        z = trans.down ? v : 1 - v,
        p = positions[trans.id];
      if (z < 0.64) {
        let u = z / 0.64,
          s = u * (2 - u);
        ox = trans.ox * (1 - s);
        oy = trans.oy * (1 - s);
        sceneZoom = trans.zoom * (1 - s) + Math.min(3.4, trans.zoom * 2.4) * s;
        drawScene(Math.min(1, (0.64 - z) * 6), 1, {
          x: p.x * s,
          y: p.y * s,
        });
      } else {
        ox = oy = 0;
        sceneZoom = 1;
        if (loft) {
          // Fade the finished scene once. Per-primitive alpha blends thousands
          // of overlapping paths and lets opaque details flash through.
          loft.draw(dt, rate, paused || reduce.matches, reduce.matches);
          if (z < 0.84) {
            ctx.save();
            ctx.globalAlpha = Math.min(1, (0.84 - z) * 5);
            ctx.fillStyle = '#0d1823';
            ctx.fillRect(0, 0, innerWidth, innerHeight);
            ctx.restore();
          }
        } else
          drawScene(
            Math.min(1, (z - 0.64) * 5),
            0.5 + (0.5 * (z - 0.64)) / 0.36
          );
      }
      if (t === 1) {
        trans = null;
        reset();
      }
      return;
    }
    if (loft) {
      loft.draw(dt, rate, paused || reduce.matches || !playing, reduce.matches);
      return;
    }
    constrain(dt);
    if (focus) {
      let d = 1 - Math.exp(-8 * dt);
      // Interpolate in world space so a zoom doesn't pull the target sideways.
      const previousScale = fit() * sceneZoom;
      sceneZoom += (targetZoom - sceneZoom) * d;
      if (Math.abs(sceneZoom - targetZoom) < 0.0001) sceneZoom = targetZoom;
      const scale = fit() * sceneZoom;
      ox =
        ((ox / previousScale) * (1 - d) + (64 - X(focus.x, focus.y)) * d) *
        scale;
      oy =
        ((oy / previousScale) * (1 - d) + (335 - Y(focus.x, focus.y)) * d) *
        scale;
    }
    drawScene(1, 1);
  }
  function openRoom(i, automated = false) {
    if (trans || i > total) return;
    tracking = false;
    if (!automated) touring = false;
    if (inside === i) {
      loft?.action('home');
      reset();
      return;
    }
    if (i >= actors.length) return;
    if (inside >= 0 && i >= 0) {
      openRoom(-1, true);
      if (trans) trans.then = i;
      return;
    }
    let down = i >= 0,
      id = down ? i : inside;
    trans = {
      down,
      id,
      start: performance.now(),
      ms: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 960,
      ox: down ? ox : 0,
      oy: down ? oy : 0,
      zoom: down ? sceneZoom : 1,
    };
    focus = null;
    followId = -1;
    over = -1;
  }
  function change(i) {
    tracking = false;
    inside = i;
    syncLoft();
    crew = worlds[Math.max(0, i)];
    ui();
  }
  function autoTour() {
    touring = !touring;
    autoClock = 0;
    if (touring) {
      openRoom(inside === -1 ? 0 : -1, true);
    }
    ui();
  }
  function follow(i) {
    if (trans || inside < 0) return;
    touring = false;
    followId = i;
    focus = worlds[inside][i];
    targetZoom = 2.55;
    ui();
  }
  let zoomUntil = 0;
  function magnify(q) {
    zoomUntil = performance.now() + 250;
    if (trans) return;
    dirty = true;
    if (focus) {
      targetZoom = Math.max(0.52, Math.min(4, targetZoom * q));
      return;
    }
    if (tracking) {
      targetZoom = Math.max(1, Math.min(8, targetZoom * q));
      return;
    }
    sceneZoom = Math.max(0.52, Math.min(4, sceneZoom * q));
  }
  screen.onwheel = (e) => {
    e.preventDefault();
    if (loft) return;
    magnify(Math.exp(-e.deltaY * 0.0014));
  };
  function hit(e) {
    if (inside < 0) {
      let scale = fit() * sceneZoom;
      let nearest = Math.max(10, scale * 19),
        index = -1;
      for (const v of trucks.values()) {
        const [x, y] = screenPos(v.x, v.y - 9),
          distance = Math.hypot(e.x - x, e.y - y);
        if (distance < nearest) {
          nearest = distance;
          index = -2 - sites.get(v.owner);
        }
      }
      if (index < -1) return index;
      if (menu)
        for (const p of lots) {
          if (!p.core && p.i < total + 2) continue;
          const [x, y] = screenPos(p.x, p.y),
            r = Math.min(1, scale * 1.55);
          if (
            (Math.abs(e.x - x) < 79 * scale &&
              e.y > y - 90 * scale &&
              e.y < y + 38 * scale) ||
            (!p.core &&
              Math.abs(e.x - x) < 65 * r &&
              Math.abs(e.y - y - 56 * scale) < 14 * r)
          )
            return p.core ? positions.length : p.i;
        }
      for (let p of positions.slice(0, actors.length + (menu ? 1 : 0))) {
        let [x, y] = screenPos(p.x, p.y);
        if (
          Math.abs(e.x - x) < 87 * scale &&
          e.y > y - (p.i ? 98 : 132) * scale &&
          e.y < y + 69 * scale
        )
          return p.i;
      }
      return -1;
    }
    let best = -1,
      min = Infinity;
    visibleTeam(inside).forEach((p, i) => {
      let [x, y] =
        inside < 0
          ? screenPos(p.x, p.y - 15)
          : screenPos(X(p.x, p.y), Y(p.x, p.y) - 26);
      let d = Math.hypot(e.x - x, e.y - y);
      if (
        d < min &&
        d < Math.max(18, fit() * sceneZoom * (inside < 0 ? 101 : 32))
      ) {
        min = d;
        best = i;
      }
    });
    return best;
  }
  screen.onpointerdown = (e) => {
    if (loft || e.button !== 0) return;
    if (trans) return;
    screen.setPointerCapture(e.pointerId);
    drag = [e.x, e.y, ox, oy, false, hit(e)];
  };
  screen.onpointermove = (e) => {
    if (loft) return;
    if (trans) return;
    if (!drag) {
      const hover = hit(e);
      if (over !== hover) dirty = true;
      over = hover;
      screen.style.cursor = over !== -1 ? 'pointer' : 'grab';
      return;
    }
    if (Math.hypot(e.x - drag[0], e.y - drag[1]) > 4) {
      const release = tracking || followId !== -1;
      tracking = false;
      dirty = true;
      drag[4] = true;
      focus = null;
      followId = -1;
      if (release) ui();
      ox = drag[2] + e.x - drag[0];
      oy = drag[3] + e.y - drag[1];
    }
  };
  screen.onpointerup = (e) => {
    if (!drag) return;
    let i = hit(e);
    if (!drag[4] && drag[5] <= -2)
      trackTruck(trucks.get(actors[-drag[5] - 2]?.id));
    else if (!drag[4] && i >= 0) {
      if (inside < 0 && menu)
        menu(
          i === positions.length
            ? 'core'
            : (facilities[i - total - 2]?.key ?? actors[i]?.id ?? 'new'),
          e.x,
          e.y
        );
      else if (inside < 0) openRoom(i);
      else follow(i);
    }
    drag = null;
  };
  screen.onpointercancel = () => (drag = null);
  let signature = '',
    disposed = false,
    wasVisible = true,
    dirty = true,
    paused = false,
    stamp = '',
    lastDelivery = '';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function ui() {
    dirty = true;
    const van = primary();
    const view = {
      inside,
      actorId: actors[inside]?.id,
      loft: loft?.view,
      tracking: !!tracking,
      truckId: van?.owner,
      vehicles: [...trucks.values()].map((v) => ({
        id: v.owner,
        name: v.name,
        color: v.color,
        state: cargoState(v),
        progress: Math.round(v.progress || 0),
        active: v.part !== 'park',
      })),
      traffic,
      touring,
      rate,
      paused,
      following: followId,
      job: van ? (van.job?.name ?? van.name) + ' · ' + cargoState(van) : '',
      progress: Math.round(van?.progress ?? 0),
    };
    const key = JSON.stringify(view);
    if (key !== stamp) {
      stamp = key;
      notify(view);
    }
  }
  let lastDeliveryEvent;
  const seenTrips = new Set(),
    seenVisits = new Set();
  function update(next, compact, play, selected, delivery, trips = []) {
    const resizedPanel = collapsed !== compact;
    collapsed = compact;
    playing = play;
    const id = next.map((a) => a.id).join('|');
    const capacity = next.length <= 5 ? 4 : next.length <= 13 ? 12 : 30;
    const changes = transfers(actors, next, capacity + 2);
    const extra = visits(next, capacity + 2, seenVisits);
    const old = actors;
    actors = next;
    if (id !== signature) {
      const oldTrucks = trucks,
        previousSites = sites,
        previousLanes = lanes;
      const followed = tracking;
      signature = id;
      total = capacity;
      inside = loft ? next.findIndex((a) => a.id === old[inside]?.id) : -1;
      trans = null;
      touring = false;
      worlds.length = 0;
      sites = destinations(next, capacity);
      if (
        !graph.length ||
        !garages[capacity] ||
        garages.length !== capacity + 1
      )
        position();
      trucks = new Map();
      for (const v of oldTrucks.values()) {
        if (v.path) previousLanes.leave(v);
        if (!sites.has(v.owner)) previousLanes.release(v);
      }
      next.forEach((actor, i) => {
        let v = oldTrucks.get(actor.id);
        const valid = (q) => sites.has(q.from) && sites.has(q.to);
        const home = garages[i];
        if (!v)
          v = {
            owner: actor.id,
            queue: [],
            velocity: 67,
            color: livery(actor.id),
          };
        v.name = actor.name;
        v.queue = v.queue.filter(valid);
        if (
          v.home !== home ||
          (v.job &&
            (!valid(v.job) ||
              previousSites.get(v.job.to) !== sites.get(v.job.to) ||
              previousSites.get(v.job.from) !== sites.get(v.job.from)))
        ) {
          previousLanes.release(v);
          if (v.job && valid(v.job)) v.queue.unshift(v.job);
          v.home = home;
          park(v);
        } else if (v.path && ['empty', 'run', 'return'].includes(v.part))
          lanes.enter(v);
        trucks.set(actor.id, v);
      });
      if (followed && !trucks.has(followed)) reset();
    } else if (!loft && inside >= 0 && kind(inside) !== building(old[inside])) {
      focus = null;
      followId = -1;
    }
    for (let i = 0; i < actors.length; i++) {
      if (!studioAt(i) && (!worlds[i] || building(old[i]) !== kind(i)))
        worlds[i] = makeRoom(i);
    }
    syncLoft();
    if (resizedPanel) loft?.resize();
    if (
      inside >= 0 &&
      !moving(inside) &&
      focus &&
      old[inside]?.state !== actors[inside].state
    )
      reset();
    const routes = newRoutes(next, trips, seenTrips);
    if (delivery && delivery !== lastDeliveryEvent) {
      const manual = deliveryRoute(next, delivery);
      if (manual) {
        lastDeliveryEvent = delivery;
        routes.push(manual);
      }
    }
    for (const a of next) {
      const v = trucks.get(a.id);
      v.name = a.name;
      if (a.state !== 'waiting')
        v.queue = v.queue.filter((q) => q.facility !== 'approval');
      if (
        a.captain &&
        a.state === 'running' &&
        old.find((o) => o.id === a.id)?.state !== 'running'
      ) {
        enqueue(v.queue, {
          from: a.id,
          to: 'core',
          facility: 'core',
          name: 'Captain · Điều phối',
        });
      }
    }
    for (const event of [...changes, ...extra, ...routes]) {
      if (!event.from && routes.some((r) => r.to === event.to)) continue;
      const q = address(event, next);
      if (!q) continue;
      const v = trucks.get(owner(q));
      if (!v || (q.facility && q.facility === v.job?.facility)) continue;
      enqueue(v.queue, q);
    }
    for (const v of trucks.values())
      if (v.part === 'park' && v.queue.length) nextJob(v);
    if (
      !focus &&
      selected &&
      selected !== lastDelivery &&
      inside >= 0 &&
      !trans &&
      !touring
    ) {
      let idx = actors.findIndex((a) => a.id === selected);
      if (idx >= 0 && idx !== inside) openRoom(idx);
    }
    lastDelivery = selected;
    ui();
  }
  let due = 0,
    previousInterval = 0;
  function tick(now) {
    raf = requestAnimationFrame(tick);
    const animated = playing && !paused && !reduce.matches;
    const interval = frameInterval(
      inside >= 0 && moving(inside),
      !!(loft?.active || trans || tracking || focus || drag || now < zoomUntil),
      now
    );
    if (
      animated || trans
        ? interval === previousInterval && now + 1 < due
        : !dirty
    )
      return;
    due = nextFrame(now, previousInterval === interval ? due : now, interval);
    previousInterval = interval;
    let dt = Math.max(0, Math.min(0.07, (now - last) / 1000));
    last = now;
    if (animated) tickBots(dt * rate);
    if (touring && !trans && animated && (autoClock += dt) > 6) {
      autoClock = 0;
      openRoom(inside >= actors.length - 1 ? -1 : inside + 1, true);
    }
    const prev = trans;
    // Switch rooms and draw using the same timestamp, even on a late frame.
    const progress = trans
      ? Math.min(1, Math.max(0, (now - trans.start) / trans.ms))
      : 0;
    if (trans) {
      let t = progress,
        z = t * t * (3 - 2 * t);
      let dst = (trans.down ? z : 1 - z) < 0.64 ? -1 : trans.id;
      const fade = Math.max(
        0,
        1 - Math.abs((trans.down ? z : 1 - z) - 0.64) * 5
      );
      screen.style.backgroundColor = 'rgba(13,24,35,' + fade + ')';
      if (dst !== inside) change(dst);
    }
    render(animated || loft ? dt : 1, progress);
    if (inside < 0 && !trans) sky(time * 1000);
    if (prev && !trans && prev.then != null) openRoom(prev.then, true);
    dirty = false;
    if (pendingFollow && !trans && inside < 0) {
      const truck = trucks.get(pendingFollow);
      pendingFollow = undefined;
      if (truck) trackTruck(truck);
    }
    if (inside < 0 && trucks.size && Math.floor(time * 4) !== lastStatus) {
      lastStatus = Math.floor(time * 4);
      ui();
    }
  }
  let lastStatus = -1;
  function visibility() {
    cancelAnimationFrame(raf);
    if (!document.hidden && wasVisible) {
      last = performance.now();
      dirty = true;
      raf = requestAnimationFrame(tick);
    }
  }
  function resized() {
    resize();
    dirty = true;
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (disposed) return;
    wasVisible = entry.isIntersecting;
    visibility();
  });
  observer.observe(screen);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('resize', resized);
  function keydown(e) {
    if (
      loft &&
      !e.defaultPrevented &&
      !e.repeat &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.target.closest('input,textarea,button,[contenteditable=true]')
    ) {
      if (e.code === 'KeyC' || e.code === 'KeyF') {
        loft.action(e.code === 'KeyC' ? 'close' : 'home');
        ui();
      }
      if (e.code === 'Space') {
        e.preventDefault();
        paused = !paused;
        ui();
      }
    }
    if (
      !document.querySelector('dialog[open], [aria-modal=true]') &&
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      !e.target.closest('input,textarea,[contenteditable=true]')
    )
      openRoom(-1);
  }
  window.addEventListener('keydown', keydown);
  const unsubscribe = subscribeGraphics(resized);
  prepare();
  resize();
  return {
    update,
    environment(light, weather, count, error, width) {
      if (
        dim === light &&
        skyKind === weather &&
        pendingCount === count &&
        qaError === error &&
        projectInset === width
      )
        return;
      dim = light;
      skyKind = weather;
      pendingCount = count;
      qaError = error;
      projectInset = width;
      dirty = true;
    },
    followVehicle(id) {
      const v = trucks.get(id);
      if (v) trackTruck(v);
    },
    visit(id) {
      const i = actors.findIndex((a) => a.id === id);
      if (i >= 0) openRoom(i);
    },
    target(x, y, highlight) {
      const i = inside < 0 && !trans && x >= 0 ? hit({ x, y }) : -1;
      const id = i < 0 || i >= total + 2 ? undefined : (actors[i]?.id ?? 'new');
      const next = highlight ? id : undefined;
      if (next !== preview) {
        preview = next;
        dirty = true;
      }
      return id;
    },
    setWork(id, work) {
      if (
        loft &&
        actors[inside]?.id === id &&
        loft.setWork(actors[inside], actors[0], work, reduce.matches)
      )
        ui();
    },
    layout(size, hidden) {
      inset = size;
      loft?.layout(hidden);
      dirty = true;
    },
    action(cmd) {
      if (cmd === 'stopTour') {
        touring = false;
        ui();
        return;
      }
      if (trans) return;
      if (
        loft &&
        (['close', 'in', 'out', 'home'].includes(cmd) || cmd.startsWith('bot-'))
      ) {
        loft.action(cmd);
        ui();
        return;
      }
      if (cmd === 'ride') trackTruck();
      if (cmd === 'tour') autoTour();
      if (cmd === 'cars') {
        traffic = !traffic;
        for (const v of fleet)
          if (traffic) lanes.enter(v);
          else lanes.remove(v);
      }
      if (cmd === 'pause') paused = !paused;
      if (cmd === 'speed') rate = rate === 4 ? 1 : rate * 2;
      if (cmd === 'back') openRoom(-1);
      if (cmd === 'select' && inside >= 0) select(actors[inside].id);
      if (cmd === 'meet' && inside >= 0) talk(inside, true);
      if (cmd === 'home') reset();
      if (cmd === 'in' || cmd === 'out') magnify(cmd === 'in' ? 1.25 : 0.8);
      if (cmd === 'visit') {
        let i = actors.findIndex((a) => a.id === lastDelivery);
        openRoom(Math.max(i, 0));
      }
      ui();
    },
    destroy() {
      loft?.destroy();
      unsubscribe();
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', resized);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('keydown', keydown);
      screen.onpointerup =
        screen.onpointerdown =
        screen.onpointermove =
        screen.onwheel =
        screen.onpointercancel =
          null;
    },
  };
}
