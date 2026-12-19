// Foundry Loft canvas artwork and articulated motion, ported from the approved prototype.
// No independent scheduler, simulated progress, approval or network access.
import { botInfo, botPoses } from './botActivity';
import { studioPhase, studioLabels, furniture } from './studio';
import { roomZoom, panLimit, wheelScale } from './loftCamera';
import { density } from '../graphics';
const GRID_N = 18;
const TILE_W = 64;
const TILE_H = 32;
const ELEV_PX = 26;

const BOT_DEFS = [
  {
    id: 'hero',
    name: 'Honey-01',
    role: 'Kỹ sư trưởng (Hero)',
    body: '#262c3a',
    trim: '#ff6b1a',
    visor: '#ffb84d',
    accent: '#ff6b1a',
    hero: true,
  },
  {
    id: 'design',
    name: 'Pixel-02',
    role: 'Trợ lý Thiết kế UI/UX',
    body: '#323846',
    trim: '#ff8552',
    visor: '#ffd166',
    accent: '#ff8552',
    hero: false,
  },
  {
    id: 'qa',
    name: 'Check-03',
    role: 'Trợ lý Kiểm thử QA',
    body: '#25333a',
    trim: '#2dd4bf',
    visor: '#67e8f9',
    accent: '#2dd4bf',
    hero: false,
  },
  {
    id: 'pack',
    name: 'Forge-04',
    role: 'Trợ lý Đóng gói & Hạ tầng',
    body: '#36302a',
    trim: '#f59e0b',
    visor: '#fde68a',
    accent: '#f59e0b',
    hero: false,
  },
  {
    id: 'captain',
    name: 'Captain',
    role: 'Đội trưởng Điều phối Hive',
    body: '#191d28',
    trim: '#ff5e14',
    visor: '#ffbe55',
    accent: '#ffb84d',
    commander: true,
  },
];
export function createLoft(canvas, width, notify, interact) {
  const listeners = new AbortController();
  function listen(type, fn, options = {}) {
    canvas.addEventListener(
      type,
      (e) => {
        if (type === 'wheel' && !e.deltaY) {
          e.preventDefault();
          return;
        }
        if (tour && (type === 'pointerdown' || type === 'wheel')) {
          tour = false;
          updateHUD();
        }
        fn(e);
        if (type !== 'pointermove' || isDragging || activeTouches.size)
          notify();
      },
      { ...options, signal: listeners.signal }
    );
  }
  let label = '',
    tour = false,
    phase,
    selectedPhase = '';
  function updateHUD() {
    notify();
  }
  function setTour(value) {
    tour = value;
    if (value) {
      state.followBot = false;
      state.selectedBotId = null;
    }
  }
  const PHASES = [
    {
      id: 'assign',
      hologram: { mode: 'brief', station: 'core', color: '#ff8a3d' },
    },
    {
      id: 'docs',
      hologram: { mode: 'docs', station: 'docs', color: '#ffb84d' },
    },
    {
      id: 'plan',
      hologram: { mode: 'plan', station: 'plan', color: '#ff9447' },
    },
    {
      id: 'design',
      hologram: { mode: 'mockup', station: 'design', color: '#ff7a29' },
    },
    {
      id: 'review_changes',
      hologram: { mode: 'review_changes', station: 'review', color: '#fb7185' },
    },
    {
      id: 'qa',
      hologram: { mode: 'qa_dual', station: 'qa', color: '#38e8ff' },
    },
    {
      id: 'endorse',
      hologram: { mode: 'endorse', station: 'review', color: '#34d399' },
    },
    {
      id: 'owner_wait',
      hologram: { mode: 'owner_wait', station: 'core', color: '#ffb84d' },
    },
    {
      id: 'coding',
      hologram: { mode: 'coding', station: 'code', color: '#ff6b1a' },
    },
    {
      id: 'test',
      hologram: { mode: 'test', station: 'test', color: '#34d399' },
    },
    {
      id: 'deliver',
      hologram: { mode: 'deliver', station: 'pack', color: '#ff9447' },
    },
    {
      id: 'done',
      hologram: { mode: 'done', station: 'core', color: '#ff8a3d' },
    },
  ];
  function isoToWorld(gx, gy, gz = 0) {
    return {
      x: (gx - gy) * (TILE_W * 0.5),
      y: (gx + gy) * (TILE_H * 0.5) - gz * ELEV_PX,
    };
  }

  function worldToIso(wx, wy) {
    const a = wx / (TILE_W * 0.5);
    const b = wy / (TILE_H * 0.5);
    return { x: (a + b) * 0.5, y: (b - a) * 0.5 };
  }

  function drawIsoDiamond(ctx, gx, gy, gz, w, d, fill, stroke, lineWidth = 1) {
    const p0 = isoToWorld(gx, gy, gz);
    const p1 = isoToWorld(gx + w, gy, gz);
    const p2 = isoToWorld(gx + w, gy + d, gz);
    const p3 = isoToWorld(gx, gy + d, gz);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  function drawIsoBox(
    ctx,
    gx,
    gy,
    gz,
    w,
    d,
    h,
    topCol,
    leftCol,
    rightCol,
    edgeCol = null
  ) {
    const b0 = isoToWorld(gx, gy, gz);
    const b1 = isoToWorld(gx + w, gy, gz);
    const b2 = isoToWorld(gx + w, gy + d, gz);
    const b3 = isoToWorld(gx, gy + d, gz);

    const t0 = isoToWorld(gx, gy, gz + h);
    const t1 = isoToWorld(gx + w, gy, gz + h);
    const t2 = isoToWorld(gx + w, gy + d, gz + h);
    const t3 = isoToWorld(gx, gy + d, gz + h);

    // Left visible face (south-west: b3 -> b2 -> t2 -> t3)
    ctx.beginPath();
    ctx.moveTo(b3.x, b3.y);
    ctx.lineTo(b2.x, b2.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.lineTo(t3.x, t3.y);
    ctx.closePath();
    ctx.fillStyle = leftCol;
    ctx.fill();

    // Right visible face (south-east: b2 -> b1 -> t1 -> t2)
    ctx.beginPath();
    ctx.moveTo(b2.x, b2.y);
    ctx.lineTo(b1.x, b1.y);
    ctx.lineTo(t1.x, t1.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.closePath();
    ctx.fillStyle = rightCol;
    ctx.fill();

    // Top face
    ctx.beginPath();
    ctx.moveTo(t0.x, t0.y);
    ctx.lineTo(t1.x, t1.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.lineTo(t3.x, t3.y);
    ctx.closePath();
    ctx.fillStyle = topCol;
    ctx.fill();

    if (edgeCol) {
      ctx.strokeStyle = edgeCol;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(t2.x, t2.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.stroke();
    }
  }

  function drawIsoHexPrism(
    ctx,
    cx,
    cy,
    gz,
    radius,
    height,
    topCol,
    sideA,
    sideB,
    glowCol = null
  ) {
    const topPts = [];
    const botPts = [];
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 3) * i + Math.PI / 6;
      const dx = Math.cos(ang) * radius;
      const dy = Math.sin(ang) * radius;
      topPts.push(isoToWorld(cx + dx, cy + dy, gz + height));
      botPts.push(isoToWorld(cx + dx, cy + dy, gz));
    }

    // Draw front-facing vertical faces (indices where midpoint y > center)
    const centerBot = isoToWorld(cx, cy, gz);
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6;
      const midY = (botPts[i].y + botPts[j].y) * 0.5;
      if (midY >= centerBot.y - 2) {
        const midX = (botPts[i].x + botPts[j].x) * 0.5;
        ctx.beginPath();
        ctx.moveTo(botPts[i].x, botPts[i].y);
        ctx.lineTo(botPts[j].x, botPts[j].y);
        ctx.lineTo(topPts[j].x, topPts[j].y);
        ctx.lineTo(topPts[i].x, topPts[i].y);
        ctx.closePath();
        ctx.fillStyle = midX < centerBot.x ? sideA : sideB;
        ctx.fill();
        if (glowCol) {
          ctx.strokeStyle = glowCol;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
      }
    }

    // Top hex
    ctx.beginPath();
    topPts.forEach((p, idx) =>
      idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)
    );
    ctx.closePath();
    ctx.fillStyle = topCol;
    ctx.fill();
    if (glowCol) {
      ctx.strokeStyle = glowCol;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
  }

  function drawIsoCylinder(
    ctx,
    cx,
    cy,
    gz,
    r,
    h,
    topCol,
    sideCol,
    strokeCol = null
  ) {
    const bot = isoToWorld(cx, cy, gz);
    const top = isoToWorld(cx, cy, gz + h);
    const rx = r * TILE_W * 0.62;
    const ry = r * TILE_H * 0.62;

    ctx.beginPath();
    ctx.ellipse(bot.x, bot.y, rx, ry, 0, 0, Math.PI);
    ctx.lineTo(top.x - rx, top.y);
    ctx.ellipse(top.x, top.y, rx, ry, 0, Math.PI, 0, true);
    ctx.closePath();
    ctx.fillStyle = sideCol;
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(top.x, top.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = topCol;
    ctx.fill();
    if (strokeCol) {
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  /* ============================================================
     4. THREE RADICALLY DIFFERENT LAYOUTS (A, B, C)
  ============================================================ */
  function createEmptyGrid() {
    const grid = [];
    for (let y = 0; y < GRID_N; y++) {
      const row = [];
      for (let x = 0; x < GRID_N; x++) {
        row.push({ floor: 0, elev: 0, blocked: true, mat: 'void' });
      }
      grid.push(row);
    }
    return grid;
  }

  function blockRect(grid, x, y, w, h) {
    for (let j = Math.floor(y); j < Math.ceil(y + h); j++) {
      for (let i = Math.floor(x); i < Math.ceil(x + w); i++) {
        if (j >= 0 && j < GRID_N && i >= 0 && i < GRID_N) {
          grid[j][i].blocked = true;
        }
      }
    }
  }

  function findNearestWalkable(grid, gx, gy) {
    const ix = Math.max(0, Math.min(GRID_N - 1, Math.round(gx)));
    const iy = Math.max(0, Math.min(GRID_N - 1, Math.round(gy)));
    if (!grid[iy][ix].blocked) return { x: ix, y: iy };
    for (let r = 1; r < GRID_N; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = ix + dx,
            ny = iy + dy;
          if (
            nx >= 0 &&
            nx < GRID_N &&
            ny >= 0 &&
            ny < GRID_N &&
            !grid[ny][nx].blocked
          ) {
            return { x: nx, y: ny };
          }
        }
      }
    }
    return { x: 8, y: 8 };
  }

  function buildLayoutB() {
    // B: COZY TECH OFFICE — warm oak wood, lush plants, espresso lounge, elevated wooden mezzanine!
    const grid = createEmptyGrid();
    for (let y = 1; y <= 16; y++) {
      for (let x = 1; x <= 16; x++) {
        // Chamfered architectural corner for stylish loft feel
        if ((x === 16 && y === 1) || (x === 1 && y === 16)) continue;
        let mat = 'wood';
        let elev = 0;
        let floor = 1;

        // Mezzanine Loft in NW corner (x:1..5, y:1..5)
        if (x >= 1 && x <= 5 && y >= 1 && y <= 5) {
          mat = 'mezz_wood';
          elev = 1.1;
          floor = 3;
        }
        // Wooden Stairs leading up to Mezzanine at x=6, y=3..4
        if (x === 6 && (y === 3 || y === 4)) {
          mat = 'stairs';
          elev = 0.55;
          floor = 4;
        }
        // Cozy woven rugs under lounge & review
        if (x >= 2 && x <= 5 && y >= 7 && y <= 10) mat = 'rug_warm';
        if (x >= 7 && x <= 10 && y >= 12 && y <= 15) mat = 'rug_review';

        grid[y][x] = { floor, elev, blocked: false, mat };
      }
    }

    // Mezzanine railing edges (keep x=5, y=3..4 open for stairs! Block drop-off along y=5 and x=5 elsewhere)
    // Instead of blocking interior tiles, we block the decorative mezzanine parapet props along (1..5, 5.6) —
    // actually let's place thin visual glass railings and block direct diagonal drop-off from y=5 to y=6 so bots MUST use the stairs at (6,3..4)!
    for (let x = 1; x <= 5; x++) {
      grid[5][x].mezzEdgeSouth = true;
    }
    for (let y = 1; y <= 5; y++) {
      if (y !== 3 && y !== 4) grid[y][5].mezzEdgeEast = true;
    }

    const props = [];
    const addProp = (p, block = true) => {
      props.push(p);
      if (block) blockRect(grid, p.x, p.y, p.w, p.h);
    };

    // Centerpiece: Warm Oak & Brass Honeycomb Hive Core Atrium
    addProp(
      {
        kind: 'core_cozy',
        x: 7.5,
        y: 7.5,
        w: 3,
        h: 3,
        label: 'Trụ Lõi Hive Core Gỗ & Đồng',
      },
      false
    );
    blockRect(grid, 8, 8, 2, 2);

    // Mezzanine Library / Docs Nook (elevated!)
    addProp({
      kind: 'cozy_docs',
      x: 1.5,
      y: 1.5,
      w: 3,
      h: 1.4,
      elev: 1.1,
      label: 'Thư Viện Tài Liệu Gác Lửng',
    });
    addProp({
      kind: 'cozy_plant',
      x: 1.4,
      y: 4.1,
      w: 0.9,
      h: 0.9,
      elev: 1.1,
      label: 'Cây Monstera Gác Lửng',
    });

    // Strategy & Whiteboard Table (N)
    addProp({
      kind: 'cozy_plan',
      x: 7.6,
      y: 2.2,
      w: 3.1,
      h: 1.8,
      label: 'Bàn Kế Hoạch & Bảng Trắng',
    });
    // Design Sunlit Studio (NE)
    addProp({
      kind: 'cozy_design',
      x: 12.2,
      y: 2.2,
      w: 2.8,
      h: 1.8,
      label: 'Góc Thiết Kế Mockup',
    });
    addProp({
      kind: 'cozy_plant',
      x: 15.1,
      y: 2.2,
      w: 0.9,
      h: 0.9,
      label: 'Cây Bàng Singapore',
    });

    // Cozy Espresso Bar & Sofa Lounge (W)
    addProp({
      kind: 'cozy_coffee',
      x: 1.6,
      y: 7.2,
      w: 1.5,
      h: 2.6,
      label: 'Quầy Cà Phê Espresso',
    });
    addProp({
      kind: 'cozy_sofa',
      x: 3.8,
      y: 9.2,
      w: 2,
      h: 1.2,
      label: 'Sofa Nghỉ Ngơi',
    });

    // Coding Wood Desks (SW)
    addProp({
      kind: 'cozy_code',
      x: 2.2,
      y: 12.6,
      w: 2.4,
      h: 1.6,
      label: 'Bàn Lập Trình Gỗ Sồi 01',
    });
    addProp({
      kind: 'cozy_code',
      x: 2.2,
      y: 14.6,
      w: 2.4,
      h: 1.4,
      label: 'Bàn Lập Trình Gỗ Sồi 02',
    });

    // Review Presentation Rug Stage (S)
    props.push({
      kind: 'holo_pad',
      x: 7.4,
      y: 12.5,
      w: 2.6,
      h: 2.6,
      theme: 'B',
      label: 'Khu Trình Chiếu Hologram',
    });

    // QA Device Bar (E)
    addProp({
      kind: 'cozy_qa',
      x: 13.4,
      y: 6.8,
      w: 2.1,
      h: 3.1,
      label: 'Quầy Kiểm Thử Desktop & Mobile',
    });

    // Quiet Server Acoustic Cabinet + Release Packaging Table (SE)
    addProp({
      kind: 'cozy_test',
      x: 11.4,
      y: 13.6,
      w: 1.8,
      h: 2,
      label: 'Tủ Test Tiêu Âm',
    });
    addProp({
      kind: 'cozy_pack',
      x: 13.8,
      y: 12.8,
      w: 2.1,
      h: 2.6,
      label: 'Bàn Đóng Gói Phát Hành',
    });

    // Lush Potted Plants everywhere for cozy vibe
    addProp({
      kind: 'cozy_plant',
      x: 11.1,
      y: 1.8,
      w: 0.9,
      h: 0.9,
      label: 'Chậu Cây Xanh',
    });
    addProp({
      kind: 'cozy_plant',
      x: 15,
      y: 10.6,
      w: 0.9,
      h: 0.9,
      label: 'Chậu Cây Trầu Bà',
    });
    addProp({
      kind: 'cozy_plant',
      x: 6.25,
      y: 15.05,
      w: 0.9,
      h: 0.9,
      label: 'Chậu Cây Lưỡi Hổ',
    });

    const stations = {
      core: {
        anchor: { x: 9, y: 9 },
        slots: [
          { x: 7, y: 10 },
          { x: 10, y: 10 },
          { x: 7, y: 7 },
          { x: 10, y: 7 },
        ],
      },
      docs: {
        anchor: { x: 3, y: 2.2 },
        slots: [
          { x: 2, y: 3 },
          { x: 4, y: 3 },
          { x: 3, y: 4 },
        ],
      },
      plan: {
        anchor: { x: 9.1, y: 3.1 },
        slots: [
          { x: 8, y: 4.6 },
          { x: 9.5, y: 4.6 },
          { x: 11, y: 3.6 },
        ],
      },
      design: {
        anchor: { x: 13.6, y: 3.1 },
        slots: [
          { x: 12.6, y: 4.6 },
          { x: 14.2, y: 4.6 },
          { x: 11.6, y: 4 },
        ],
      },
      review: {
        anchor: { x: 8.7, y: 13.8 },
        slots: [
          { x: 7, y: 13.6 },
          { x: 10.5, y: 13.6 },
          { x: 8.7, y: 13.8 },
        ],
      },
      qa: {
        anchor: { x: 14.3, y: 8.3 },
        slots: [
          { x: 12.4, y: 7.4 },
          { x: 12.4, y: 9.2 },
          { x: 12.4, y: 10.4 },
        ],
      },
      code: {
        anchor: { x: 3.4, y: 13.8 },
        slots: [
          { x: 5.2, y: 13.2 },
          { x: 5.2, y: 15.0 },
          { x: 6, y: 13.6 },
        ],
      },
      test: {
        anchor: { x: 12.3, y: 14.5 },
        slots: [
          { x: 11.4, y: 12.6 },
          { x: 12.8, y: 12.6 },
          { x: 10.6, y: 14.5 },
        ],
      },
      pack: {
        anchor: { x: 14.8, y: 14 },
        slots: [
          { x: 13, y: 11.8 },
          { x: 14.5, y: 11.6 },
          { x: 12.8, y: 13.2 },
        ],
      },
      lounge: {
        anchor: { x: 3.5, y: 8.5 },
        slots: [
          { x: 4, y: 7.8 },
          { x: 5.2, y: 8.2 },
        ],
      },
    };

    const conduits = [
      [
        { x: 9, y: 9 },
        { x: 9, y: 5.2 },
        { x: 13.5, y: 5.2 },
      ],
      [
        { x: 9, y: 9 },
        { x: 9, y: 5.2 },
        { x: 6.4, y: 5.2 },
        { x: 6.4, y: 3.5 },
      ],
      [
        { x: 9, y: 9 },
        { x: 6.2, y: 9 },
        { x: 6.2, y: 13.4 },
        { x: 4.8, y: 13.4 },
      ],
      [
        { x: 9, y: 9 },
        { x: 12.6, y: 9 },
        { x: 12.6, y: 13.2 },
        { x: 13.6, y: 13.2 },
      ],
      [
        { x: 9, y: 9 },
        { x: 12.6, y: 9 },
        { x: 13.2, y: 8.3 },
      ],
      [
        { x: 9, y: 9 },
        { x: 8.7, y: 13.8 },
      ],
    ];

    return {
      id: 'B',
      name: 'HiveDeck Foundry Loft',
      subtitle:
        'Gác lửng gỗ sồi, khung thép công nghiệp & lõi Hive Core cam nóng chảy',
      bgInner: '#211813',
      bgOuter: '#08090c',
      slabSideL: '#4a3525',
      slabSideR: '#312318',
      conduitCol: 'rgba(255, 118, 36, 0.72)',
      corePos: { x: 9, y: 9 },
      grid,
      props,
      stations,
      conduits,
    };
  }

  const LAYOUTS = {
    B: buildLayoutB(),
  };

  // Validate all station slots so every single coordinate is guaranteed walkable!
  Object.values(LAYOUTS).forEach((L) => {
    Object.values(L.stations).forEach((st) => {
      st.slots = st.slots.map((s) => findNearestWalkable(L.grid, s.x, s.y));
    });
  });

  /* ============================================================
     5. REAL OBSTACLE AVOIDANCE — A* PATHFINDING + MEZZANINE RULES
  ============================================================ */
  function canStep(grid, ax, ay, bx, by) {
    if (bx < 0 || bx >= GRID_N || by < 0 || by >= GRID_N) return false;
    const from = grid[ay][ax];
    const to = grid[by][bx];
    if (to.blocked || to.floor === 0) return false;

    // Mezzanine railing guard (Layout B): cannot jump directly between elev 1.1 and 0 without stairs (elev 0.55)
    if (Math.abs(from.elev - to.elev) > 0.7) return false;

    // Prevent diagonal corner cutting around obstacles or elevation drops
    if (ax !== bx && ay !== by) {
      const c1 = grid[ay][bx];
      const c2 = grid[by][ax];
      if (c1.blocked || c2.blocked || c1.floor === 0 || c2.floor === 0)
        return false;
      if (
        Math.abs(from.elev - c1.elev) > 0.7 ||
        Math.abs(from.elev - c2.elev) > 0.7
      )
        return false;
    }
    return true;
  }

  function findPathAStar(grid, startX, startY, goalX, goalY) {
    const sx = Math.max(0, Math.min(GRID_N - 1, Math.floor(startX)));
    const sy = Math.max(0, Math.min(GRID_N - 1, Math.floor(startY)));
    const start = grid[sy][sx].blocked
      ? findNearestWalkable(grid, sx, sy)
      : { x: sx, y: sy };
    const goal =
      grid[Math.round(goalY)]?.[Math.round(goalX)]?.blocked === false
        ? { x: Math.round(goalX), y: Math.round(goalY) }
        : findNearestWalkable(grid, goalX, goalY);

    if (start.x === goal.x && start.y === goal.y)
      return [{ x: goal.x + 0.5, y: goal.y + 0.5 }];

    const key = (x, y) => y * GRID_N + x;
    const open = [start];
    const openSet = new Set([key(start.x, start.y)]);
    const closed = new Set();
    const cameFrom = new Map();
    const gScore = new Map([[key(start.x, start.y), 0]]);
    const fScore = new Map([
      [key(start.x, start.y), Math.hypot(goal.x - start.x, goal.y - start.y)],
    ]);

    const dirs = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, 1.414],
      [-1, 1, 1.414],
      [1, -1, 1.414],
      [-1, -1, 1.414],
    ];

    let iterations = 0;
    while (open.length > 0 && iterations++ < 600) {
      let bestIdx = 0;
      let bestF = Infinity;
      for (let i = 0; i < open.length; i++) {
        const f = fScore.get(key(open[i].x, open[i].y)) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const cur = open.splice(bestIdx, 1)[0];
      const ck = key(cur.x, cur.y);
      openSet.delete(ck);

      if (cur.x === goal.x && cur.y === goal.y) {
        const path = [];
        let node = cur;
        while (node) {
          path.push({ x: node.x + 0.5, y: node.y + 0.5 });
          node = cameFrom.get(key(node.x, node.y));
        }
        path.reverse();
        return smoothPath(grid, path);
      }

      closed.add(ck);
      const curG = gScore.get(ck) ?? 0;

      for (const [dx, dy, cost] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const nk = key(nx, ny);
        if (closed.has(nk)) continue;
        if (!canStep(grid, cur.x, cur.y, nx, ny)) continue;

        const tentativeG = curG + cost;
        if (tentativeG < (gScore.get(nk) ?? Infinity)) {
          cameFrom.set(nk, cur);
          gScore.set(nk, tentativeG);
          fScore.set(nk, tentativeG + Math.hypot(goal.x - nx, goal.y - ny));
          if (!openSet.has(nk)) {
            open.push({ x: nx, y: ny });
            openSet.add(nk);
          }
        }
      }
    }
    // Fallback direct point if unreachable
    return [{ x: goal.x + 0.5, y: goal.y + 0.5 }];
  }

  function hasLineOfSight(grid, a, b) {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 5);
    let prevX = Math.floor(a.x),
      prevY = Math.floor(a.y);
    const offsets = [
      [0, 0],
      [0.2, 0],
      [-0.2, 0],
      [0, 0.2],
      [0, -0.2],
    ];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const sx = a.x + (b.x - a.x) * t;
      const sy = a.y + (b.y - a.y) * t;
      const gx = Math.floor(sx);
      const gy = Math.floor(sy);
      if (gx < 0 || gx >= GRID_N || gy < 0 || gy >= GRID_N) return false;
      if (grid[gy][gx].blocked) return false;
      if (Math.abs(grid[gy][gx].elev - grid[prevY][prevX].elev) > 0.65)
        return false;
      for (const [ox, oy] of offsets) {
        const cx = Math.floor(sx + ox);
        const cy = Math.floor(sy + oy);
        if (
          cx < 0 ||
          cx >= GRID_N ||
          cy < 0 ||
          cy >= GRID_N ||
          grid[cy][cx].blocked
        )
          return false;
      }
      prevX = gx;
      prevY = gy;
    }
    return true;
  }

  function smoothPath(grid, path) {
    if (path.length <= 2) return path;
    const out = [path[0]];
    let i = 0;
    while (i < path.length - 1) {
      let far = path.length - 1;
      while (far > i + 1 && !hasLineOfSight(grid, path[i], path[far])) far--;
      out.push(path[far]);
      i = far;
    }
    return out;
  }

  /* ============================================================
     6. SIMULATION STATE & HIVEBOT ENTITIES
  ============================================================ */
  const state = {
    layoutId: 'B',
    phaseIdx: 0,
    phaseTime: 0,
    paused: false,
    speed: 1,

    deliverDispatched: false,
    selectedBotId: null,
    followBot: false,
    hoverBotId: null,
    hoverLabel: '',
    time: 0,
    particles: [],
    confetti: [],
    packets: [],
    screenHitBoxes: [],
  };

  const bots = BOT_DEFS.map((d, idx) => ({
    ...d,
    x: 8 + (idx % 2) * 2,
    y: 10 + Math.floor(idx / 2),
    z: 0,
    vx: 0,
    vy: 0,
    facing: 0.7, // radians in grid space
    path: [],
    targetStation: 'core',
    action: 'waiting',
    say: '',
    holo: false,
    holoTint: '#ffb84d',
    walkCycle: idx * 1.3,
    blinkTimer: 1.5 + idx * 0.7,
    idleSeed: idx * 2.17 + 0.5,
    socialTarget: null,
    arrived: false,
  }));

  function currentLayout() {
    return LAYOUTS[state.layoutId];
  }
  function currentPhase() {
    return phase;
  }

  function getElevationAt(grid, gx, gy) {
    const ix = Math.max(0, Math.min(GRID_N - 1, Math.floor(gx)));
    const iy = Math.max(0, Math.min(GRID_N - 1, Math.floor(gy)));
    return grid[iy][ix].elev || 0;
  }

  function assignBotsForPhase(teleport = false) {
    const L = currentLayout();
    const ph = currentPhase();

    bots.forEach((b, idx) => {
      const cfg = ph.bots[b.id];
      const st = L.stations[cfg.station] || L.stations.core;
      const slot = st.slots[cfg.slot % st.slots.length] || st.slots[0];

      const same = b.targetStation === cfg.station && b.targetSlot === cfg.slot;
      b.targetSlot = cfg.slot;
      b.targetStation = cfg.station;
      b.action = cfg.action;
      b.say = cfg.say;
      b.holo = !!cfg.holo;
      b.holoTint = cfg.holoTint || '#38e8ff';
      b.lookAt = st.anchor;
      if (same && !teleport) return;

      if (teleport) {
        b.x = slot.x + 0.5;
        b.y = slot.y + 0.5;
        b.z = getElevationAt(L.grid, b.x, b.y);
        b.path = [];
        b.arrived = true;
      } else {
        b.path = findPathAStar(L.grid, b.x, b.y, slot.x, slot.y);
        if (b.path.length && hasLineOfSight(L.grid, b, b.path[1] || b.path[0]))
          b.path.shift();
        b.arrived = b.path.length === 0;
      }
    });
  }

  function spawnConfettiBurst(gx, gy, count = 42) {
    const cols = [
      '#ff6b1a',
      '#ffb84d',
      '#34d399',
      '#38e8ff',
      '#ffffff',
      '#fb7185',
    ];
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.1 + Math.random() * 2.8;
      state.confetti.push({
        gx: gx + (Math.random() - 0.5) * 1.2,
        gy: gy + (Math.random() - 0.5) * 1.2,
        gz: 1.8 + Math.random() * 1.2,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        vz: 2.2 + Math.random() * 2.8,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 10,
        col: cols[i % cols.length],
        life: 2.4 + Math.random() * 1.4,
        maxLife: 3.6,
      });
    }
  }

  let workspace,
    work = {};
  function project(actor, chief, instant = false) {
    const changed = workspace !== actor.id;
    if (changed) {
      workspace = actor.id;
      work = {};
      if (phase) {
        state.followBot = false;
        state.selectedBotId = null;
      }
    }
    label = actor.name;
    const id = studioPhase(actor);
    const key = [
      actor.id,
      id,
      actor.signalsReady,
      chief?.state,
      actor.workflow?.status,
      actor.workflow?.captain_note_kind,
      work.hero,
      work.design,
      work.qa,
      work.pack,
    ].join('/');
    if (selectedPhase === key) return false;
    const first = !phase || changed;
    selectedPhase = key;
    const index = PHASES.findIndex((p) => p.id === id);
    const base = PHASES[Math.max(0, index)];
    state.phaseIdx = index;
    if (first || phase.id !== id) {
      state.phaseTime = 0;
      state.deliverDispatched = false;
      if (id === 'done' && !first && !instant) spawnConfettiBurst(9, 9, 58);
    }
    phase = { ...base, id, bots: botPoses(actor, chief, id, work) };
    assignBotsForPhase(first || instant);
    return true;
  }
  const ctx = canvas.getContext('2d');
  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const cam = {
    x: 0,
    y: 260,
    zoom: 1,
    targetX: 0,
    targetY: 260,
    targetZoom: 1,
  };

  const center = isoToWorld(8.5, 8.5, 0.35);
  let fit = 1,
    offsetX = 0,
    offsetY = 0;

  // Constrain the visible center, not the center hidden underneath the Crew window.
  function constrain() {
    const z = cam.targetZoom;
    const x = center.x + offsetX / z,
      y = center.y + offsetY / z;
    // Allow a small tracking margin even at fit so following remains visible.
    const boundZoom = state.followBot ? Math.max(z, fit * 1.2) : z;
    const dx = panLimit(GRID_N * TILE_W, fit, boundZoom);
    const dy = panLimit(GRID_N * TILE_H, fit, boundZoom);
    cam.targetX = Math.max(x - dx, Math.min(x + dx, cam.targetX));
    cam.targetY = Math.max(y - dy, Math.min(y + dy, cam.targetY));
  }

  function reframe(instant) {
    const available = width();
    const oldZoom = cam.targetZoom;
    const x = cam.targetX - offsetX / oldZoom,
      y = cam.targetY - offsetY / oldZoom;
    const ratio = oldZoom / fit;
    const padY = clean ? 85 : Math.max(235, viewH * 0.28);
    fit = Math.max(
      0.1,
      Math.min(
        1.45,
        (viewH - padY) / (GRID_N * TILE_H * 1.15),
        (available - 16) / (GRID_N * TILE_W)
      )
    );
    offsetX = (viewW - available) / 2;
    offsetY = clean ? -12 : 12;
    cam.targetZoom = roomZoom(fit, fit * ratio);
    cam.targetX = x + offsetX / cam.targetZoom;
    cam.targetY = y + offsetY / cam.targetZoom;
    constrain();
    if (instant) {
      cam.x = cam.targetX;
      cam.y = cam.targetY;
      cam.zoom = cam.targetZoom;
    }
  }

  function zoomBy(factor, sx = viewW / 2 - offsetX, sy = viewH / 2 - offsetY) {
    const old = cam.targetZoom;
    const next = roomZoom(fit, old * factor);
    if (next === old) return;
    // Use the previous target, even when multiple events arrive between frames.
    const shift = 1 / old - 1 / next;
    cam.targetX += (sx - viewW / 2) * shift;
    cam.targetY += (sy - viewH / 2) * shift;
    cam.targetZoom = next;
    constrain();
  }

  function resize() {
    viewW = innerWidth;
    viewH = innerHeight;
    dpr = density(1.25);
    reframe(true);
  }
  function screenToWorld(sx, sy) {
    return {
      x: (sx - viewW * 0.5) / cam.zoom + cam.x,
      y: (sy - viewH * 0.5) / cam.zoom + cam.y,
    };
  }

  function worldToScreen(wx, wy) {
    return {
      x: (wx - cam.x) * cam.zoom + viewW * 0.5,
      y: (wy - cam.y) * cam.zoom + viewH * 0.5,
    };
  }

  // Pointer drag / click / wheel / pinch
  let isDragging = false;
  let dragStartX = 0,
    dragStartY = 0;
  let camStartX = 0,
    camStartY = 0;
  let dragDist = 0;
  const activeTouches = new Map();
  let lastPinchDist = 0;

  listen('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activeTouches.size === 1) {
      isDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      camStartX = cam.targetX;
      camStartY = cam.targetY;
      dragDist = 0;
      canvas.classList.add('dragging');
    } else if (activeTouches.size === 2) {
      isDragging = false;
      canvas.classList.remove('dragging');
      const pts = [...activeTouches.values()];
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });

  listen('pointermove', (e) => {
    if (activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activeTouches.size === 2) {
      const pts = [...activeTouches.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist > 0 && dist > 0)
        zoomBy(
          dist / lastPinchDist,
          (pts[0].x + pts[1].x) / 2,
          (pts[0].y + pts[1].y) / 2
        );
      lastPinchDist = dist;
      return;
    }

    if (isDragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      dragDist = Math.hypot(dx, dy);
      if (dragDist <= 5) return;
      if (dragDist > 5 && state.followBot) {
        state.followBot = false;
        updateHUD();
      }
      cam.targetX = camStartX - dx / cam.zoom;
      cam.targetY = camStartY - dy / cam.zoom;
      constrain();
    } else {
      updateHover(e.clientX, e.clientY);
    }
  });

  function endPointer(e) {
    const wasSingle = activeTouches.size === 1;
    activeTouches.delete(e.pointerId);
    if (activeTouches.size < 2) lastPinchDist = 0;
    if (wasSingle && isDragging) {
      isDragging = false;
      canvas.classList.remove('dragging');
      if (e.type === 'pointerup' && dragDist < 7)
        handleCanvasClick(e.clientX, e.clientY);
    }
  }
  listen('pointerup', endPointer);
  listen('pointercancel', endPointer);

  listen(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomBy(
        wheelScale(e.deltaY, e.deltaMode, viewH, e.ctrlKey),
        e.clientX,
        e.clientY
      );
    },
    { passive: false }
  );

  function pickBotAt(sx, sy) {
    for (let i = state.screenHitBoxes.length - 1; i >= 0; i--) {
      const hb = state.screenHitBoxes[i];
      if (sx >= hb.x && sx <= hb.x + hb.w && sy >= hb.y && sy <= hb.y + hb.h) {
        return hb.botId;
      }
    }
    return null;
  }

  let clean = false;
  const pins = currentLayout()
    .props.filter((p) => furniture[p.kind])
    .map((p) => ({
      prop: p,
      pos: isoToWorld(
        p.x + p.w / 2,
        p.y + p.h / 2,
        (p.elev || 0) +
          (p.kind === 'core_cozy' ? 3.7 : p.kind === 'holo_pad' ? 0.3 : 1.6)
      ),
    }));
  function drawPins() {
    if (clean || !interact) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const { prop, pos } of pins) {
      const { x, y } = worldToScreen(pos.x, pos.y);
      const gate = prop.kind === 'core_cozy' && phase.id === 'owner_wait';
      ctx.fillStyle = '#20160e';
      ctx.strokeStyle = gate ? '#ffb341' : '#f5b873';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(x, y, gate ? 10 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffcc85';
      ctx.textAlign = 'center';
      ctx.font = 'bold 13px system-ui';
      if (gate) ctx.fillText('!', x, y + 4);
      else ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    ctx.restore();
  }
  function pinAt(sx, sy) {
    if (clean || !interact) return;
    for (const { prop, pos } of pins) {
      const { x, y } = worldToScreen(pos.x, pos.y);
      if (Math.hypot(x - sx, y - sy) < 12) return prop;
    }
  }
  function propAt(sx, sy) {
    return pinAt(sx, sy) || pickPropAt(sx, sy);
  }
  function pickPropAt(sx, sy) {
    const w = screenToWorld(sx, sy);
    // A vertical ray through an isometric prop moves equally on both grid axes.
    // Intersect the volume above the floor, including the mezzanine shelf.
    const iso = worldToIso(w.x, w.y);
    let hit,
      top = -Infinity;
    for (const { prop: p } of pins) {
      const height =
        p.kind === 'core_cozy'
          ? 3.7
          : p.kind === 'cozy_docs'
            ? 2.8
            : p.kind === 'holo_pad'
              ? 0.3
              : 1.5;
      const floor = p.elev || 0;
      const near = Math.max(
        (floor * ELEV_PX) / TILE_H,
        p.x - iso.x - 0.15,
        p.y - iso.y - 0.15
      );
      const far = Math.min(
        ((floor + height) * ELEV_PX) / TILE_H,
        p.x + p.w - iso.x + 0.15,
        p.y + p.h - iso.y + 0.15
      );
      if (near <= far && far > top) {
        hit = p;
        top = far;
      }
    }
    return hit;
  }

  function updateHover(x, y) {
    const bid = pinAt(x, y) ? null : pickBotAt(x, y);
    state.hoverBotId = bid;
    const prop = clean ? undefined : propAt(x, y);
    canvas.style.cursor =
      bid || (prop && furniture[prop.kind]) ? 'pointer' : 'grab';
    canvas.title = bid
      ? bots.find((b) => b.id === bid).name
      : prop?.label || '';
  }
  function handleCanvasClick(sx, sy) {
    const pin = pinAt(sx, sy);
    if (pin) {
      interact(furniture[pin.kind]);
      return;
    }
    const bid = pickBotAt(sx, sy);
    if (!clean && interact) {
      if (bid) interact(botInfo[bid].place, bid);
      else {
        const place = furniture[propAt(sx, sy)?.kind];
        if (place) {
          interact(place);
          return;
        }
      }
    }
    if (bid) {
      if (state.selectedBotId === bid && state.followBot) {
        state.followBot = false;
      } else {
        state.selectedBotId = bid;
        state.followBot = true;
      }
      updateHUD();
    } else {
      if (state.selectedBotId) {
        state.selectedBotId = null;
        state.followBot = false;
        updateHUD();
      }
    }
  }
  function settleAtDesk(b, dt) {
    const cfg = currentPhase().bots[b.id];
    const desk = {
      code: [
        [4.27, 13.46],
        [4.27, 15.36],
      ],
      design: [
        [13.52, 3.86],
        [14.72, 4.38],
      ],
      plan: [
        [8.38, 3.9],
        [9.88, 3.9],
      ],
      qa: [
        [13.54, 8.32],
        [12.98, 9.54],
      ],
    }[cfg.station]?.[cfg.slot];
    const sit =
      b.arrived &&
      !b.path.length &&
      desk &&
      Math.hypot(desk[0] - b.x, desk[1] - b.y) < 2.3;
    const dx = sit ? desk[0] - b.x : 0,
      dy = sit ? desk[1] - b.y : 0;
    const k = 1 - Math.exp(-dt * (sit ? 5 : 14));
    b.chairX = (b.chairX || 0) * (1 - k) + k * dx;
    b.chairY = (b.chairY || 0) * (1 - k) + k * dy;
    b.lift = (b.lift || 0) * (1 - k) + k * (sit ? 0.26 : 0);
  }
  function posed(b) {
    return {
      ...b,
      x: b.x + (b.chairX || 0),
      y: b.y + (b.chairY || 0),
      z: b.z + (b.lift || 0),
    };
  }

  function direct(dt) {
    const lead = posed(
      bots.find((b) => b.say && b.action !== 'waiting') || bots[0]
    );
    const pair = [
      'captain',
      null,
      null,
      'design',
      'captain',
      'qa',
      'captain',
      'captain',
      null,
      'qa',
      'pack',
      'captain',
    ][state.phaseIdx];
    const partner = bots.find((b) => b.id === pair);
    const a = isoToWorld(lead.x, lead.y, lead.z + 1.05);
    let x = a.x,
      y = a.y;
    const walking = lead.path.length > 0;
    if (partner && !walking) {
      const p = isoToWorld(partner.x, partner.y, partner.z + 1.05);
      if (Math.hypot(p.x - a.x, p.y - a.y) < 210) {
        x += (p.x - a.x) * 0.38;
        y += (p.y - a.y) * 0.38;
      }
    }
    const pad = (viewW - width()) / 2;
    const wide = state.phaseIdx === 11 || state.phaseIdx === 0;
    const z = roomZoom(
      fit,
      Math.min(
        wide ? 1.32 : walking ? 1.48 : pair ? 1.85 : 2.24,
        (viewW - pad * 2) / 305,
        viewH / 285
      )
    );
    const blend = state.paused ? 1 : 1 - Math.exp(-dt * 2.7);
    cam.targetZoom += (z - cam.targetZoom) * blend;
    cam.targetX = x + pad / cam.targetZoom;
    cam.targetY = y - 19;
  }

  function updateSim(dt) {
    state.time += state.paused ? 0 : dt;
    const simDt = state.paused ? 0 : Math.min(0.18, dt * state.speed);
    const L = currentLayout();
    const ph = currentPhase();

    state.phaseTime += simDt;
    // Stage 2 of Package & Deliver: Hero & Forge march carrying the crate to Hive Core!
    if (
      ph.id === 'deliver' &&
      ph.bots.pack.action === 'carrying' &&
      ph.bots.hero.action === 'carrying' &&
      !state.deliverDispatched &&
      bots.every((b) => b.arrived) &&
      state.phaseTime >= 2.8
    ) {
      state.deliverDispatched = true;
      const coreSlot0 = L.stations.core.slots[0];
      const coreSlot1 = L.stations.core.slots[1];
      const hero = bots.find((b) => b.id === 'hero');
      const packBot = bots.find((b) => b.id === 'pack');
      if (hero && coreSlot0) {
        hero.path = findPathAStar(
          L.grid,
          hero.x,
          hero.y,
          coreSlot0.x,
          coreSlot0.y
        );

        hero.arrived = false;
        hero.say = 'Bàn giao tới Hive Core';
      }
      if (packBot && coreSlot1) {
        packBot.path = findPathAStar(
          L.grid,
          packBot.x,
          packBot.y,
          coreSlot1.x,
          coreSlot1.y
        );

        packBot.arrived = false;
        packBot.say = 'Chuyển gói';
      }
    }
    // Move & animate HiveBots with obstacle-respecting pathing & local separation
    const moveSpeed = 3.65;
    bots.forEach((b) => {
      b.blinkTimer -= dt;
      if (b.blinkTimer <= -0.14) b.blinkTimer = 2.2 + Math.random() * 2.5;

      if (b.path.length > 0) {
        const tgt = b.path[0];
        const dx = tgt.x - b.x;
        const dy = tgt.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.12) {
          b.x = tgt.x;
          b.y = tgt.y;
          b.path.shift();
          if (b.path.length === 0) b.arrived = true;
        } else if (simDt > 0) {
          const step = Math.min(dist, moveSpeed * simDt);
          let nx = b.x + (dx / dist) * step;
          let ny = b.y + (dy / dist) * step;

          // Subtle robot-to-robot separation clamped to walkable floor
          for (const other of bots) {
            if (other.id === b.id) continue;
            const sx = nx - other.x;
            const sy = ny - other.y;
            const sd = Math.hypot(sx, sy);
            if (sd > 0.001 && sd < 0.72) {
              const push = (0.72 - sd) * 0.35 * simDt * 3;
              const candX = nx + (sx / sd) * push;
              const candY = ny + (sy / sd) * push;
              const gx = Math.floor(candX),
                gy = Math.floor(candY);
              if (
                gx >= 0 &&
                gx < GRID_N &&
                gy >= 0 &&
                gy < GRID_N &&
                !L.grid[gy][gx].blocked
              ) {
                nx = candX;
                ny = candY;
              }
            }
          }

          b.vx = (nx - b.x) / Math.max(0.001, simDt);
          b.vy = (ny - b.y) / Math.max(0.001, simDt);
          if (
            !L.grid[Math.floor(ny)]?.[Math.floor(nx)]?.floor ||
            L.grid[Math.floor(ny)][Math.floor(nx)].blocked
          ) {
            b.path = findPathAStar(
              L.grid,
              b.x,
              b.y,
              Math.floor(tgt.x),
              Math.floor(tgt.y)
            ).concat(b.path.slice(1));
            return;
          }
          b.x = nx;
          b.y = ny;
          const moveAng = Math.atan2(dy, dx);
          let angDiff = moveAng - b.facing;
          while (angDiff > Math.PI) angDiff -= Math.PI * 2;
          while (angDiff < -Math.PI) angDiff += Math.PI * 2;
          b.facing += angDiff * Math.min(1, dt * 13);
          b.walkCycle += simDt * 9.8;
          b.arrived = false;
        }
      } else {
        b.vx = 0;
        b.vy = 0;
        b.arrived = true;
        // Detect nearby arrived teammate for warm social gestures
        let nearest = null;
        let nearDist = 2.6;
        for (const other of bots) {
          if (other.id === b.id || !other.arrived) continue;
          const d = Math.hypot(other.x - b.x, other.y - b.y);
          if (d < nearDist) {
            nearDist = d;
            nearest = other;
          }
        }
        b.socialTarget = nearest ? nearest.id : null;

        // Face station anchor (or occasionally glance toward nearby teammate during waiting/gesturing)
        let lookPt = b.lookAt;
        if (
          nearest &&
          (b.action === 'waiting' || b.action === 'gesturing') &&
          Math.sin(state.time * 0.85 + b.idleSeed) > 0.35
        ) {
          lookPt = { x: nearest.x, y: nearest.y };
        }
        if (lookPt) {
          const targetAng = Math.atan2(lookPt.y - b.y, lookPt.x - b.x);
          let diff = targetAng - b.facing;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          b.facing += diff * Math.min(1, dt * 7.5);
        }
      }

      // Smoothly interpolate vertical elevation (for Layout B wooden stairs & mezzanine!)
      const targetZ = getElevationAt(L.grid, b.x, b.y);
      b.z += (targetZ - b.z) * Math.min(1, dt * 10);
    });

    // Ambient VFX particles tailored to layout A / B / C
    if (state.particles.length < 48 && Math.random() < dt * 18) {
      {
        // Foundry Loft B+A: espresso steam + sunlit golden motes + molten amber core embers
        const r = Math.random();
        if (r < 0.32) {
          state.particles.push({
            gx: 2.3 + (Math.random() - 0.5) * 0.35,
            gy: 8.2 + (Math.random() - 0.5) * 0.45,
            gz: 1.45,
            vz: 0.48 + Math.random() * 0.16,
            drift: (Math.random() - 0.5) * 0.16,
            size: 4.2,
            col: 'rgba(255,248,236,0.38)',
            life: 2.5 + Math.random() * 1.4,
            maxLife: 3.9,
            kind: 'steam',
          });
        } else if (r < 0.68) {
          const ang = Math.random() * Math.PI * 2;
          const rad = 0.25 + Math.random() * 0.95;
          state.particles.push({
            gx: 9 + Math.cos(ang) * rad,
            gy: 9 + Math.sin(ang) * rad,
            gz: 0.95 + Math.random() * 1.6,
            vz: 0.62 + Math.random() * 0.55,
            drift: (Math.random() - 0.5) * 0.24,
            size: 1.4 + Math.random() * 1.7,
            col: Math.random() < 0.6 ? '#ff9447' : '#ffd87a',
            life: 1.9 + Math.random() * 1.4,
            maxLife: 3.3,
            kind: 'spark',
          });
        } else {
          state.particles.push({
            gx: 2 + Math.random() * 14,
            gy: 2 + Math.random() * 14,
            gz: 0.8 + Math.random() * 2.2,
            vz: 0.14,
            drift: (Math.random() - 0.5) * 0.18,
            size: 1.7,
            col: '#ffd9a0',
            life: 2.8 + Math.random() * 1.6,
            maxLife: 4.4,
            kind: 'mote',
          });
        }
      }
    }

    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.life -= dt;
      p.gz += p.vz * dt;
      p.gx += p.drift * dt;
      if (p.life <= 0) state.particles.splice(i, 1);
    }

    // Confetti physics
    for (let i = state.confetti.length - 1; i >= 0; i--) {
      const c = state.confetti[i];
      c.life -= dt;
      c.gx += c.vx * dt;
      c.gy += c.vy * dt;
      c.gz += c.vz * dt;
      c.vz -= 5.2 * dt;
      if (c.gz < 0.08) {
        c.gz = 0.08;
        c.vx *= 0.85;
        c.vy *= 0.85;
        c.vz = 0;
      }
      c.rot += c.vrot * dt;
      if (c.life <= 0) state.confetti.splice(i, 1);
    }

    // Camera follow selected bot
    if (!tour && state.followBot && state.selectedBotId) {
      const b = bots.find((k) => k.id === state.selectedBotId);
      if (b) {
        const pose = posed(b);
        const w = isoToWorld(pose.x, pose.y, pose.z + 0.6);
        cam.targetX = w.x + offsetX / cam.targetZoom;
        cam.targetY = w.y - 12;
      }
    }

    for (const b of bots) settleAtDesk(b, simDt);
    if (tour && state.followBot) setTour(false);
    if (tour) direct(dt);
    constrain();
    // Interpolate translation in screen pixels to keep the zoom anchor steady.
    const damp =
      1 - Math.exp(-dt * (isDragging ? 24 : state.followBot ? 10 : 15));
    const next = cam.zoom + (cam.targetZoom - cam.zoom) * damp;
    const weight = (damp * cam.targetZoom) / next;
    cam.x += (cam.targetX - cam.x) * weight;
    cam.y += (cam.targetY - cam.y) * weight;
    cam.zoom = next;
  }

  /* ============================================================
     9. GORGEOUS 2.5D ISOMETRIC RENDERER
  ============================================================ */
  function render() {
    const L = currentLayout();
    const ph = currentPhase();
    const t = state.time;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Atmospheric Backdrop
    const grad = ctx.createRadialGradient(
      viewW * 0.5,
      viewH * 0.45,
      40,
      viewW * 0.5,
      viewH * 0.5,
      Math.max(viewW, viewH) * 0.78
    );
    grad.addColorStop(0, L.bgInner);
    grad.addColorStop(1, L.bgOuter);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, viewW, viewH);

    // Subtle background isometric drafting lines
    ctx.save();
    ctx.strokeStyle = 'rgba(255,148,71,0.03)';
    ctx.lineWidth = 1;
    const spacing = 48;
    for (let x = -viewH; x < viewW + viewH; x += spacing) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + viewH * 2, viewH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x - viewH * 2, viewH);
      ctx.stroke();
    }
    ctx.restore();

    // Enter World Camera Transform
    ctx.save();
    ctx.translate(viewW * 0.5, viewH * 0.5);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    // 2. Under-diorama Glow Shadow & Lab C Sub-floor Ring
    drawDioramaUnderGlow(ctx, L, t);

    // 3. Floor Tiles & 3D Extruded Slab Edges (Back-to-front)
    drawFloorPass(ctx, L, t);

    // 4. Glowing Data Conduits on Floor
    drawConduits(ctx, L, ph, t);

    // 5. Back Architectural Walls (North-West edges)
    drawBackWalls(ctx, L, t);

    // 6. Unified Depth-Sorted Pass (Props + Hive Core + HiveBots + Holograms)
    const drawList = [];

    // Add furniture & props
    for (const p of L.props) {
      const sortKey =
        p.x +
        p.w * 0.5 +
        (p.y + p.h * 0.5) +
        (p.kind === 'holo_pad' ? -2.2 : 0);
      drawList.push({
        sortKey,
        draw: () => drawProp(ctx, p, L, ph, t),
      });
    }

    // Add mezzanine glass railings in Layout B
    {
      for (let x = 1; x <= 5; x++) {
        drawList.push({
          sortKey: x + 5.95,
          draw: () => drawMezzanineRailing(ctx, x, 5.95, 1.1, true),
        });
      }
      for (let y = 1; y <= 5; y++) {
        if (y === 3 || y === 4) continue;
        drawList.push({
          sortKey: 5.95 + y,
          draw: () => drawMezzanineRailing(ctx, 5.95, y, 1.1, false),
        });
      }
    }

    // Add HiveBots
    state.screenHitBoxes = [];
    for (const b of bots) {
      drawList.push({
        sortKey: b.x + b.y + 0.12,
        draw: () => drawHiveBot(ctx, posed(b), ph, t),
      });
    }

    drawList.sort((a, b) => a.sortKey - b.sortKey);
    for (const item of drawList) item.draw();

    // 7. In-world Floating Hologram Display for workspace
    drawPhaseHologram(ctx, L, ph, t);

    // 8. Overhead Architectural Pass (Gantries in A, Sunlight Shafts in B, Outer Glass Arcs in C)
    drawOverheadPass(ctx, L, t);

    // 9. Particles & Confetti
    drawParticles(ctx, t);

    // 10. Bot Speech Bubbles (crisp in-world floating pills)
    drawSpeechBubbles(ctx, t);

    ctx.restore(); // exit world camera
    ctx.restore(); // exit dpr
  }

  function drawDioramaUnderGlow(ctx, L, t) {
    const c = isoToWorld(8.5, 8.5, -0.8);
    const pulse = 0.85 + Math.sin(t * 2.2) * 0.15;
    const rad = ctx.createRadialGradient(c.x, c.y + 20, 30, c.x, c.y + 20, 560);
    {
      rad.addColorStop(0, `rgba(255, 178, 92, ${0.16 * pulse})`);
      rad.addColorStop(1, 'rgba(0,0,0,0)');
    }
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.ellipse(c.x, c.y + 20, 560, 290, 0, 0, Math.PI * 2);
    ctx.fill();

    // Layout C: Illuminated Abyss Energy Rings below the ring chasm
  }

  function drawFloorPass(ctx, L, t) {
    const slabThickness = 0.65;

    for (let sum = 0; sum <= (GRID_N - 1) * 2; sum++) {
      for (let x = 0; x < GRID_N; x++) {
        const y = sum - x;
        if (y < 0 || y >= GRID_N) continue;
        const cell = L.grid[y][x];
        if (cell.floor === 0) continue;

        const elev = cell.elev;
        const hasSouth =
          y + 1 < GRID_N &&
          L.grid[y + 1][x].floor > 0 &&
          L.grid[y + 1][x].elev >= elev - 0.05;
        const hasEast =
          x + 1 < GRID_N &&
          L.grid[y][x + 1].floor > 0 &&
          L.grid[y][x + 1].elev >= elev - 0.05;

        // Draw extruded diorama thickness on exposed south / east edges
        const depthH = elev > 0.2 ? elev + slabThickness : slabThickness;
        if (!hasSouth || !hasEast) {
          const b0 = isoToWorld(x, y + 1, elev - depthH);
          const b1 = isoToWorld(x + 1, y + 1, elev - depthH);
          const b2 = isoToWorld(x + 1, y, elev - depthH);
          const t0 = isoToWorld(x, y + 1, elev);
          const t1 = isoToWorld(x + 1, y + 1, elev);
          const t2 = isoToWorld(x + 1, y, elev);

          if (!hasSouth) {
            ctx.beginPath();
            ctx.moveTo(b0.x, b0.y);
            ctx.lineTo(b1.x, b1.y);
            ctx.lineTo(t1.x, t1.y);
            ctx.lineTo(t0.x, t0.y);
            ctx.closePath();
            ctx.fillStyle =
              cell.mat === 'mezz_wood'
                ? '#5c4028'
                : cell.mat === 'glass_bridge'
                  ? 'rgba(56,232,255,0.28)'
                  : L.slabSideL;
            ctx.fill();
            // B+A Foundry Loft: industrial dark steel fascia beam under mezzanine & outer slab trim
            if (L.id === 'B' && cell.mat === 'mezz_wood') {
              const f0 = isoToWorld(x, y + 1, elev - 0.34);
              const f1 = isoToWorld(x + 1, y + 1, elev - 0.34);
              ctx.beginPath();
              ctx.moveTo(f0.x, f0.y);
              ctx.lineTo(f1.x, f1.y);
              ctx.lineTo(t1.x, t1.y);
              ctx.lineTo(t0.x, t0.y);
              ctx.closePath();
              ctx.fillStyle = '#242a35';
              ctx.fill();
              ctx.strokeStyle = 'rgba(255, 128, 52, 0.55)';
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(f0.x, f0.y);
              ctx.lineTo(f1.x, f1.y);
              ctx.stroke();
              // Support steel I-column under mezzanine corners
              if (x === 1 || x === 3 || x === 5) {
                const c0 = isoToWorld(x + 0.35, y + 1, 0);
                const c1 = isoToWorld(x + 0.55, y + 1, 0);
                const c2 = isoToWorld(x + 0.55, y + 1, elev - 0.32);
                const c3 = isoToWorld(x + 0.35, y + 1, elev - 0.32);
                ctx.beginPath();
                ctx.moveTo(c0.x, c0.y);
                ctx.lineTo(c1.x, c1.y);
                ctx.lineTo(c2.x, c2.y);
                ctx.lineTo(c3.x, c3.y);
                ctx.closePath();
                ctx.fillStyle = '#1b2029';
                ctx.fill();
              }
            } else if (L.id === 'B' && elev === 0) {
              const s0 = isoToWorld(x, y + 1, -0.18);
              const s1 = isoToWorld(x + 1, y + 1, -0.18);
              ctx.beginPath();
              ctx.moveTo(s0.x, s0.y);
              ctx.lineTo(s1.x, s1.y);
              ctx.lineTo(t1.x, t1.y);
              ctx.lineTo(t0.x, t0.y);
              ctx.closePath();
              ctx.fillStyle = '#222731';
              ctx.fill();
              ctx.strokeStyle = 'rgba(255, 138, 61, 0.32)';
              ctx.lineWidth = 0.9;
              ctx.beginPath();
              ctx.moveTo(s0.x, s0.y);
              ctx.lineTo(s1.x, s1.y);
              ctx.stroke();
            }
          }
          if (!hasEast) {
            ctx.beginPath();
            ctx.moveTo(b1.x, b1.y);
            ctx.lineTo(b2.x, b2.y);
            ctx.lineTo(t2.x, t2.y);
            ctx.lineTo(t1.x, t1.y);
            ctx.closePath();
            ctx.fillStyle =
              cell.mat === 'mezz_wood'
                ? '#3d2a1a'
                : cell.mat === 'glass_bridge'
                  ? 'rgba(28,150,190,0.3)'
                  : L.slabSideR;
            ctx.fill();
            if (L.id === 'B' && cell.mat === 'mezz_wood') {
              const f1 = isoToWorld(x + 1, y + 1, elev - 0.34);
              const f2 = isoToWorld(x + 1, y, elev - 0.34);
              ctx.beginPath();
              ctx.moveTo(f1.x, f1.y);
              ctx.lineTo(f2.x, f2.y);
              ctx.lineTo(t2.x, t2.y);
              ctx.lineTo(t1.x, t1.y);
              ctx.closePath();
              ctx.fillStyle = '#191e27';
              ctx.fill();
              ctx.strokeStyle = 'rgba(255, 118, 42, 0.42)';
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              ctx.moveTo(f1.x, f1.y);
              ctx.lineTo(f2.x, f2.y);
              ctx.stroke();
            } else if (L.id === 'B' && elev === 0) {
              const s1 = isoToWorld(x + 1, y + 1, -0.18);
              const s2 = isoToWorld(x + 1, y, -0.18);
              ctx.beginPath();
              ctx.moveTo(s1.x, s1.y);
              ctx.lineTo(s2.x, s2.y);
              ctx.lineTo(t2.x, t2.y);
              ctx.lineTo(t1.x, t1.y);
              ctx.closePath();
              ctx.fillStyle = '#171b23';
              ctx.fill();
              ctx.strokeStyle = 'rgba(255, 128, 52, 0.24)';
              ctx.lineWidth = 0.85;
              ctx.beginPath();
              ctx.moveTo(s1.x, s1.y);
              ctx.lineTo(s2.x, s2.y);
              ctx.stroke();
            }
          }
        }

        // Top tile styling per layout material
        let fill = '#232834';
        let stroke = 'rgba(255,255,255,0.04)';
        const checker = (x + y) % 2 === 0;

        if (cell.mat === 'concrete') {
          fill = checker ? '#252a34' : '#212630';
          stroke = 'rgba(255,255,255,0.04)';
        } else if (cell.mat === 'hazard_edge') {
          fill = checker ? '#2d2926' : '#3a2c20';
          stroke = 'rgba(255,107,26,0.22)';
        } else if (cell.mat === 'grate') {
          fill = checker ? '#1b2029' : '#171c24';
          stroke = 'rgba(255,122,41,0.16)';
        } else if (cell.mat === 'loading') {
          fill = checker ? '#2b2a29' : '#252424';
          stroke = 'rgba(255,184,77,0.16)';
        } else if (cell.mat === 'wood') {
          fill = checker ? '#6b4c34' : '#634630';
          stroke = 'rgba(42,26,15,0.28)';
        } else if (cell.mat === 'mezz_wood') {
          fill = checker ? '#7e5a3d' : '#745237';
          stroke = 'rgba(45,28,15,0.28)';
        } else if (cell.mat === 'stairs') {
          fill = '#8a6547';
          stroke = 'rgba(255,220,175,0.25)';
        } else if (cell.mat === 'rug_warm') {
          fill = checker ? '#523b38' : '#4a3533';
          stroke = 'rgba(255,160,96,0.12)';
        } else if (cell.mat === 'rug_review') {
          fill = checker ? '#3e3d49' : '#383742';
          stroke = 'rgba(255,184,77,0.18)';
        } else if (cell.mat === 'lab_tile') {
          fill = checker ? '#1b2836' : '#172330';
          stroke = 'rgba(56,232,255,0.12)';
        } else if (cell.mat === 'lab_edge') {
          fill = '#223344';
          stroke = 'rgba(56,232,255,0.22)';
        } else if (cell.mat === 'lab_core_ring') {
          fill = checker ? '#21303f' : '#1c2937';
          stroke = 'rgba(255,122,41,0.22)';
        } else if (cell.mat === 'glass_bridge') {
          const glow = 0.24 + Math.sin(t * 2.5 + (x + y) * 0.4) * 0.06;
          fill = `rgba(56, 210, 255, ${glow})`;
          stroke = 'rgba(130, 240, 255, 0.55)';
        }

        drawIsoDiamond(ctx, x, y, elev, 1, 1, fill, stroke, 0.9);

        // Detail overlays on special tiles
        if (cell.mat === 'grate') {
          const pA = isoToWorld(x + 0.2, y + 0.5, elev);
          const pB = isoToWorld(x + 0.8, y + 0.5, elev);
          ctx.strokeStyle = 'rgba(255,107,26,0.14)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.stroke();
        } else if (cell.mat === 'wood' || cell.mat === 'mezz_wood') {
          // Subtle oak plank grain lines
          ctx.strokeStyle =
            cell.mat === 'mezz_wood'
              ? 'rgba(46, 28, 14, 0.26)'
              : 'rgba(38, 22, 12, 0.24)';
          ctx.lineWidth = 0.75;
          for (let p = 0.33; p <= 0.67; p += 0.33) {
            const pA = isoToWorld(x + 0.04, y + p, elev);
            const pB = isoToWorld(x + 0.96, y + p, elev);
            ctx.beginPath();
            ctx.moveTo(pA.x, pA.y);
            ctx.lineTo(pB.x, pB.y);
            ctx.stroke();
          }
          // Subtle warm brass inlay near floor perimeter or core ring
          if (
            L.id === 'B' &&
            Math.abs(x - 8.5) <= 2.1 &&
            Math.abs(y - 8.5) <= 2.1 &&
            (Math.abs(x - 8.5) > 1.3 || Math.abs(y - 8.5) > 1.3)
          ) {
            drawIsoDiamond(
              ctx,
              x + 0.08,
              y + 0.08,
              elev + 0.005,
              0.84,
              0.84,
              null,
              'rgba(255, 152, 72, 0.14)',
              0.8
            );
          }
        } else if (cell.mat === 'rug_warm' || cell.mat === 'rug_review') {
          // Woven carpet pattern stitch & warm accent trim
          const isWarm = cell.mat === 'rug_warm';
          const pA = isoToWorld(x + 0.15, y + 0.15, elev + 0.01);
          const pB = isoToWorld(x + 0.85, y + 0.85, elev + 0.01);
          ctx.strokeStyle = isWarm
            ? 'rgba(255, 178, 110, 0.14)'
            : 'rgba(255, 184, 77, 0.16)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.stroke();
          const isEdge = isWarm
            ? x === 2 || x === 5 || y === 7 || y === 10
            : x === 7 || x === 10 || y === 12 || y === 15;
          if (isEdge) {
            drawIsoDiamond(
              ctx,
              x + 0.06,
              y + 0.06,
              elev + 0.01,
              0.88,
              0.88,
              null,
              isWarm ? 'rgba(255, 138, 61, 0.25)' : 'rgba(255, 184, 77, 0.28)',
              0.9
            );
          }
        } else if (cell.mat === 'stairs') {
          // Dark steel side stringers + warm oak stair treads + subtle amber under-step glow
          const stL0 = isoToWorld(x + 0.05, y + 0.06, elev + 0.35);
          const stL1 = isoToWorld(x + 0.95, y + 0.06, elev - 0.32);
          const stR0 = isoToWorld(x + 0.05, y + 0.94, elev + 0.35);
          const stR1 = isoToWorld(x + 0.95, y + 0.94, elev - 0.32);
          ctx.strokeStyle = '#1e232d';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(stL0.x, stL0.y);
          ctx.lineTo(stL1.x, stL1.y);
          ctx.moveTo(stR0.x, stR0.y);
          ctx.lineTo(stR1.x, stR1.y);
          ctx.stroke();
          for (let s = 0; s < 4; s++) {
            const frac = (s + 0.5) / 4;
            const zStep = elev + 0.32 - s * 0.21;
            const a = isoToWorld(x + frac, y + 0.08, zStep);
            const b = isoToWorld(x + frac, y + 0.92, zStep);
            ctx.strokeStyle = '#9c724d';
            ctx.lineWidth = 3.4;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.strokeStyle = 'rgba(255, 184, 92, 0.58)';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y + 1.5);
            ctx.lineTo(b.x, b.y + 1.5);
            ctx.stroke();
          }
        }
      }
    }
  }

  function drawConduits(ctx, L, ph, t) {
    ctx.save();
    L.conduits.forEach((pts, idx) => {
      const worldPts = pts.map((pt) =>
        isoToWorld(pt.x, pt.y, getElevationAt(L.grid, pt.x, pt.y) + 0.03)
      );

      {
        // B+A Industrial dark-steel floor conduit channels with warm orange glowing cores
        ctx.beginPath();
        worldPts.forEach((w, i) =>
          i === 0 ? ctx.moveTo(w.x, w.y) : ctx.lineTo(w.x, w.y)
        );
        ctx.strokeStyle = 'rgba(20, 24, 32, 0.82)';
        ctx.lineWidth = 6.2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.beginPath();
        worldPts.forEach((w, i) =>
          i === 0 ? ctx.moveTo(w.x, w.y) : ctx.lineTo(w.x, w.y)
        );
        ctx.strokeStyle = '#ff6b1a';
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.beginPath();
        worldPts.forEach((w, i) =>
          i === 0 ? ctx.moveTo(w.x, w.y - 0.7) : ctx.lineTo(w.x, w.y - 0.7)
        );
        ctx.strokeStyle = 'rgba(255, 224, 160, 0.45)';
        ctx.lineWidth = 0.85;
        ctx.stroke();

        // Brass/steel junction nodes at conduit elbows
        for (let i = 1; i < worldPts.length - 1; i++) {
          ctx.beginPath();
          ctx.arc(worldPts[i].x, worldPts[i].y, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = '#252b36';
          ctx.fill();
          ctx.strokeStyle = '#ff9447';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }

      // Animated data pulse traveling along conduit (dual pulses in B+A)
      const pulseCol =
        ph.id === 'review_changes'
          ? '#fb7185'
          : ph.id === 'done' || ph.id === 'test'
            ? '#34d399'
            : '#ffd078';
      const pulses = [0, 0.5];
      pulses.forEach((off) => {
        const prog = (t * 0.38 + idx * 0.23 + off) % 1;
        const segCount = pts.length - 1;
        const segF = prog * segCount;
        const segIdx = Math.min(segCount - 1, Math.floor(segF));
        const localT = segF - segIdx;
        const a = pts[segIdx],
          b = pts[segIdx + 1];
        const gx = a.x + (b.x - a.x) * localT;
        const gy = a.y + (b.y - a.y) * localT;
        const wp = isoToWorld(gx, gy, getElevationAt(L.grid, gx, gy) + 0.06);

        {
          ctx.beginPath();
          ctx.arc(wp.x, wp.y, 6.2, 0, Math.PI * 2);
          ctx.fillStyle =
            ph.id === 'review_changes'
              ? 'rgba(251,113,133,0.28)'
              : ph.id === 'done' || ph.id === 'test'
                ? 'rgba(52,211,153,0.28)'
                : 'rgba(255,138,61,0.34)';
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(wp.x, wp.y, 3.1, 0, Math.PI * 2);
        ctx.fillStyle = pulseCol;
        ctx.fill();
      });
    });
    ctx.restore();
  }

  function drawBackWalls(ctx, L, t) {
    {
      // B+A FOUNDRY LOFT WALLS: Warm timber & brick loft fused with A's dark steel I-beams,
      // panoramic city-view loft windows, warm orange conduits, honeycomb insignia, shelves & vines!
      for (let x = 1; x <= 15; x++) {
        drawIsoBox(
          ctx,
          x,
          0.72,
          0,
          1,
          0.28,
          3.55,
          '#2b313e',
          '#5b3f2b',
          '#6d4c35',
          'rgba(0,0,0,0.14)'
        );
        // Subtle loft brick masonry courses on solid bays
        if (!(x >= 7 && x <= 10) && !(x >= 12 && x <= 14)) {
          ctx.strokeStyle = 'rgba(42, 24, 14, 0.22)';
          ctx.lineWidth = 0.8;
          for (let bz = 0.55; bz <= 3.1; bz += 0.52) {
            const ba = isoToWorld(x + 0.04, 1.01, bz);
            const bb = isoToWorld(x + 0.96, 1.01, bz);
            ctx.beginPath();
            ctx.moveTo(ba.x, ba.y);
            ctx.lineTo(bb.x, bb.y);
            ctx.stroke();
          }
        }
      }
      for (let y = 1; y <= 15; y++) {
        drawIsoBox(
          ctx,
          0.72,
          y,
          0,
          0.28,
          1,
          3.55,
          '#2b313e',
          '#6d4c35',
          '#4b3322',
          'rgba(0,0,0,0.14)'
        );
      }

      // Iconic A: Dark industrial steel I-beam columns with warm orange gussets
      [1.0, 5.85, 11.15, 15.65].forEach((cx) => {
        drawIsoBox(
          ctx,
          cx,
          0.92,
          0,
          0.26,
          0.24,
          3.65,
          '#343c4c',
          '#1b2029',
          '#252c38',
          '#4a5568'
        );
        drawIsoBox(
          ctx,
          cx + 0.03,
          1.08,
          2.95,
          0.2,
          0.14,
          0.34,
          '#ff8a3d',
          '#c94c10',
          '#ff6b1a'
        );
      });
      [1.0, 5.9, 10.6, 15.65].forEach((cy) => {
        drawIsoBox(
          ctx,
          0.92,
          cy,
          0,
          0.24,
          0.26,
          3.65,
          '#343c4c',
          '#252c38',
          '#171c25',
          '#4a5568'
        );
        drawIsoBox(
          ctx,
          1.08,
          cy + 0.03,
          2.95,
          0.14,
          0.2,
          0.34,
          '#ff8a3d',
          '#ff6b1a',
          '#b5430d'
        );
      });

      // Panoramic Industrial Steel-Mullioned Loft Windows with Twilight City View (2 grand bays)
      const drawCityWindow = (xStart, xEnd) => {
        const w1 = isoToWorld(xStart, 1.02, 0.72);
        const w2 = isoToWorld(xEnd, 1.02, 0.72);
        const w3 = isoToWorld(xEnd, 1.02, 2.96);
        const w4 = isoToWorld(xStart, 1.02, 2.96);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(w1.x, w1.y);
        ctx.lineTo(w2.x, w2.y);
        ctx.lineTo(w3.x, w3.y);
        ctx.lineTo(w4.x, w4.y);
        ctx.closePath();
        ctx.clip();

        // Warm twilight sunset sky behind city
        const sky = ctx.createLinearGradient(w4.x, w4.y, w1.x, w1.y);
        sky.addColorStop(0, '#162038');
        sky.addColorStop(0.45, '#39324c');
        sky.addColorStop(0.78, '#9e5846');
        sky.addColorStop(1, '#f0a663');
        ctx.fillStyle = sky;
        ctx.fillRect(
          Math.min(w1.x, w4.x) - 10,
          Math.min(w3.y, w4.y) - 10,
          Math.abs(w2.x - w1.x) + 30,
          Math.abs(w2.y - w4.y) + 90
        );

        // Soft glowing dusk sun haze low on horizon
        const sunP = isoToWorld((xStart + xEnd) * 0.55, 1.02, 1.02);
        const haze = ctx.createRadialGradient(
          sunP.x,
          sunP.y,
          4,
          sunP.x,
          sunP.y,
          58
        );
        haze.addColorStop(0, 'rgba(255, 212, 140, 0.65)');
        haze.addColorStop(1, 'rgba(255, 160, 80, 0)');
        ctx.fillStyle = haze;
        ctx.beginPath();
        ctx.arc(sunP.x, sunP.y, 58, 0, Math.PI * 2);
        ctx.fill();

        // Distant & mid-ground city skyline silhouettes in isometric alignment
        const span = xEnd - xStart;
        const bCount = Math.max(5, Math.floor(span * 2.2));
        for (let i = 0; i < bCount; i++) {
          const frac0 = i / bCount;
          const frac1 = (i + 0.84) / bCount;
          const seed = Math.sin((xStart + i) * 12.9898) * 43758.5453;
          const rnd = seed - Math.floor(seed);
          const bh = 0.55 + rnd * 1.15;
          const bx0 = xStart + frac0 * span;
          const bx1 = xStart + frac1 * span;
          const pA = isoToWorld(bx0, 1.02, 0.68);
          const pB = isoToWorld(bx1, 1.02, 0.68);
          const pC = isoToWorld(bx1, 1.02, 0.68 + bh);
          const pD = isoToWorld(bx0, 1.02, 0.68 + bh);
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.lineTo(pC.x, pC.y);
          ctx.lineTo(pD.x, pD.y);
          ctx.closePath();
          ctx.fillStyle = i % 2 === 0 ? '#1b2033' : '#26293d';
          ctx.fill();

          // Tiny glowing city office windows
          const rows = Math.floor(bh * 4.2);
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < 2; c++) {
              const wSeed = Math.sin((i * 19 + r * 7 + c * 3 + xStart) * 5.13);
              if (wSeed > -0.15) {
                const wx = bx0 + (bx1 - bx0) * (0.28 + c * 0.44);
                const wz = 0.84 + r * 0.22;
                if (wz < 0.64 + bh) {
                  const wp = isoToWorld(wx, 1.02, wz);
                  const twinkle =
                    wSeed > 0.82
                      ? 0.55 + 0.45 * Math.sin(t * 2.2 + i + r)
                      : 0.85;
                  ctx.fillStyle =
                    wSeed > 0.5
                      ? `rgba(255, 214, 138, ${twinkle})`
                      : `rgba(170, 224, 255, ${twinkle * 0.7})`;
                  ctx.fillRect(wp.x - 1.5, wp.y - 1.3, 3, 2.4);
                }
              }
            }
          }
        }

        // Diagonal warm window glass reflection sheen
        const g1 = isoToWorld(xStart + span * 0.15, 1.02, 2.95);
        const g2 = isoToWorld(xStart + span * 0.34, 1.02, 2.95);
        const g3 = isoToWorld(xStart + span * 0.18, 1.02, 0.72);
        const g4 = isoToWorld(xStart + span * 0.02, 1.02, 0.72);
        ctx.beginPath();
        ctx.moveTo(g1.x, g1.y);
        ctx.lineTo(g2.x, g2.y);
        ctx.lineTo(g3.x, g3.y);
        ctx.lineTo(g4.x, g4.y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 236, 200, 0.12)';
        ctx.fill();
        ctx.restore();

        // Industrial dark steel window frame & mullion grid
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(w1.x, w1.y);
        ctx.lineTo(w2.x, w2.y);
        ctx.lineTo(w3.x, w3.y);
        ctx.lineTo(w4.x, w4.y);
        ctx.closePath();
        ctx.strokeStyle = '#181c24';
        ctx.lineWidth = 3.2;
        ctx.stroke();

        // Vertical steel mullions
        const panes = Math.round(xEnd - xStart);
        ctx.strokeStyle = '#202632';
        ctx.lineWidth = 1.8;
        for (let m = 1; m < panes; m++) {
          const mx = xStart + (xEnd - xStart) * (m / panes);
          const ma = isoToWorld(mx, 1.02, 0.72);
          const mb = isoToWorld(mx, 1.02, 2.96);
          ctx.beginPath();
          ctx.moveTo(ma.x, ma.y);
          ctx.lineTo(mb.x, mb.y);
          ctx.stroke();
        }
        // Horizontal muntin bars
        [1.45, 2.2].forEach((mz) => {
          const ma = isoToWorld(xStart, 1.02, mz);
          const mb = isoToWorld(xEnd, 1.02, mz);
          ctx.beginPath();
          ctx.moveTo(ma.x, ma.y);
          ctx.lineTo(mb.x, mb.y);
          ctx.stroke();
        });
        // Deep oak interior window sill
        drawIsoBox(
          ctx,
          xStart - 0.06,
          0.96,
          0.64,
          xEnd - xStart + 0.12,
          0.2,
          0.1,
          '#a3754e',
          '#6d4a2f',
          '#82593a'
        );
        ctx.restore();
      };

      drawCityWindow(6.45, 10.65);
      drawCityWindow(11.75, 14.95);

      // Warm acoustic vertical oak slats along west wall (lower & lounge bays)
      for (let y = 6.2; y <= 14.8; y += 0.42) {
        const a = isoToWorld(1.03, y, 0.28);
        const b = isoToWorld(1.03, y, 2.86);
        ctx.strokeStyle = 'rgba(188, 136, 88, 0.46)';
        ctx.lineWidth = 2.1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      // Iconic A: Twin Upper Wall Industrial Conduits (Dark Steel + Warm Glowing Orange)
      const drawWallPipe = (pA, pB, col, width) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
      };
      // North wall twin pipes
      drawWallPipe(
        isoToWorld(1.15, 1.06, 3.24),
        isoToWorld(15.7, 1.06, 3.24),
        '#222834',
        4.6
      );
      drawWallPipe(
        isoToWorld(1.15, 1.06, 3.09),
        isoToWorld(15.7, 1.06, 3.09),
        '#ff6b1a',
        3.4
      );
      drawWallPipe(
        isoToWorld(1.15, 1.06, 3.11),
        isoToWorld(15.7, 1.06, 3.11),
        'rgba(255,222,155,0.52)',
        1.1
      );
      // West wall twin pipes
      drawWallPipe(
        isoToWorld(1.06, 1.15, 3.24),
        isoToWorld(1.06, 15.7, 3.24),
        '#222834',
        4.6
      );
      drawWallPipe(
        isoToWorld(1.06, 1.15, 3.09),
        isoToWorld(1.06, 15.7, 3.09),
        '#ff6b1a',
        3.4
      );
      drawWallPipe(
        isoToWorld(1.06, 1.15, 3.11),
        isoToWorld(1.06, 15.7, 3.11),
        'rgba(255,222,155,0.45)',
        1.1
      );

      // Animated ember pulse gliding along upper orange conduit
      const pipePulseX = 1.4 + ((t * 2.2) % 14.0);
      const ppN = isoToWorld(pipePulseX, 1.07, 3.09);
      ctx.fillStyle = '#ffe2a6';
      ctx.beginPath();
      ctx.arc(ppN.x, ppN.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
      const pipePulseY = 1.4 + ((t * 1.9 + 5.5) % 14.0);
      const ppW = isoToWorld(1.07, pipePulseY, 3.09);
      ctx.beginPath();
      ctx.arc(ppW.x, ppW.y, 2.6, 0, Math.PI * 2);
      ctx.fill();

      // Wall-Mounted Iconic Honeycomb Insignia Escutcheon (North-West Mezzanine Pier)
      const drawWallHoneycombInsignia = (gx, gy, gz, scale = 1) => {
        const c = isoToWorld(gx, gy, gz);
        const pulse = 0.65 + 0.35 * Math.sin(t * 2.4);
        ctx.save();
        // Dark forged steel hex backing plate
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 6;
          const rx = c.x + Math.cos(a) * 18 * scale;
          const ry = c.y + Math.sin(a) * 16 * scale;
          if (i === 0) ctx.moveTo(rx, ry);
          else ctx.lineTo(rx, ry);
        }
        ctx.closePath();
        ctx.fillStyle = '#191e27';
        ctx.fill();
        ctx.strokeStyle = '#ff8a3d';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // 7 Glowing amber mini honeycomb cells inside insignia
        const miniOffsets = [
          [0, 0],
          [-6.8, -4],
          [6.8, -4],
          [-6.8, 4],
          [6.8, 4],
          [0, -8],
          [0, 8],
        ];
        miniOffsets.forEach(([ox, oy], idx) => {
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = (Math.PI / 3) * i - Math.PI / 6;
            const px = c.x + ox * scale + Math.cos(a) * 3.4 * scale;
            const py = c.y + oy * scale + Math.sin(a) * 3.1 * scale;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle =
            idx === 0
              ? '#ffe49e'
              : `rgba(255, 134, 48, ${0.55 + pulse * 0.38})`;
          ctx.fill();
        });
        ctx.restore();
      };
      drawWallHoneycombInsignia(5.15, 1.07, 2.38, 0.95);
      drawWallHoneycombInsignia(1.07, 10.65, 2.28, 0.88);

      // Lived-in Mezzanine Upper Wall Shelf (North wall x:1.5..4.4, z:2.62) with books & cascading vine
      drawIsoBox(
        ctx,
        1.55,
        1.0,
        2.52,
        2.8,
        0.36,
        0.1,
        '#9c6e49',
        '#66452c',
        '#7c5537',
        '#242a35'
      );
      [
        '#ff6b1a',
        '#34d399',
        '#60a5fa',
        '#fbbf24',
        '#e879f9',
        '#f97316',
      ].forEach((col, i) => {
        drawIsoBox(
          ctx,
          1.7 + i * 0.32,
          1.04,
          2.62,
          0.22,
          0.26,
          0.34 + (i % 3) * 0.08,
          col,
          col,
          '#1c1816'
        );
      });
      // Trailing wall vine cascading from mezzanine shelf right edge
      const vTop = isoToWorld(4.15, 1.24, 2.65);
      ctx.save();
      for (let v = 0; v < 7; v++) {
        const sway = Math.sin(t * 1.9 + v * 0.65) * 1.8;
        ctx.fillStyle = v % 2 === 0 ? '#3a9b65' : '#28754b';
        ctx.beginPath();
        ctx.ellipse(
          vTop.x + sway + (v % 2 ? 3 : -2),
          vTop.y + v * 5.2,
          4.2,
          2.6,
          v % 2 ? 0.4 : -0.4,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }
      ctx.restore();

      // Lived-in West Wall Floating Oak & Iron Shelves (above espresso bar y:6.8..9.4 & coding bay y:12.4..14.8)
      [6.8, 12.3].forEach((sy, sIdx) => {
        drawIsoBox(
          ctx,
          1.0,
          sy,
          2.05,
          0.36,
          2.35,
          0.1,
          '#9c6e49',
          '#7c5537',
          '#5c3d26',
          '#242a35'
        );
        // Dark iron L-brackets
        [sy + 0.3, sy + 1.9].forEach((by) => {
          const b1 = isoToWorld(1.06, by, 2.04);
          const b2 = isoToWorld(1.06, by, 1.78);
          const b3 = isoToWorld(1.28, by, 2.04);
          ctx.strokeStyle = '#1e242e';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(b2.x, b2.y);
          ctx.lineTo(b1.x, b1.y);
          ctx.lineTo(b3.x, b3.y);
          ctx.stroke();
        });
        if (sIdx === 0) {
          // Espresso bar jars, stacked ceramic cups & mini potted vine
          drawIsoCylinder(
            ctx,
            1.18,
            sy + 0.45,
            2.15,
            0.13,
            0.34,
            '#e2e8f0',
            '#94a3b8'
          );
          drawIsoCylinder(
            ctx,
            1.18,
            sy + 0.9,
            2.15,
            0.13,
            0.3,
            '#ffb84d',
            '#b45309'
          );
          drawIsoCylinder(
            ctx,
            1.18,
            sy + 1.38,
            2.15,
            0.12,
            0.24,
            '#f8fafc',
            '#cbd5e1'
          );
          drawIsoCylinder(
            ctx,
            1.18,
            sy + 1.95,
            2.15,
            0.15,
            0.24,
            '#c26d4a',
            '#8c472b'
          );
          const vt = isoToWorld(1.25, sy + 2.0, 2.38);
          for (let lv = 0; lv < 6; lv++) {
            const sw = Math.sin(t * 2 + lv * 0.7) * 1.5;
            ctx.fillStyle = lv % 2 === 0 ? '#43ad72' : '#2b7d50';
            ctx.beginPath();
            ctx.arc(
              vt.x + sw + (lv % 2 ? 2 : -2),
              vt.y + lv * 4.5,
              3.2,
              0,
              Math.PI * 2
            );
            ctx.fill();
          }
        } else {
          // Coding bay tech manuals, miniature bot figurine & glowing amber lamp strip
          ['#ff6b1a', '#38e8ff', '#fbbf24', '#34d399', '#a78bfa'].forEach(
            (c, i) => {
              drawIsoBox(
                ctx,
                1.05,
                sy + 0.25 + i * 0.32,
                2.15,
                0.24,
                0.22,
                0.34 + (i % 2) * 0.1,
                c,
                c,
                '#1d1b1c'
              );
            }
          );
          // Subtle warm under-shelf LED glow bar
          const la = isoToWorld(1.18, sy + 0.15, 2.02);
          const lb = isoToWorld(1.18, sy + 2.2, 2.02);
          ctx.strokeStyle = 'rgba(255, 188, 102, 0.65)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(la.x, la.y);
          ctx.lineTo(lb.x, lb.y);
          ctx.stroke();
        }
      });

      // Sleek Glass & Oak Visual Kanban Board on West Wall (y: 10.9..12.1) — pure visual cards, no noisy text
      const kb1 = isoToWorld(1.06, 10.95, 1.35);
      const kb2 = isoToWorld(1.06, 12.05, 1.35);
      const kb3 = isoToWorld(1.06, 12.05, 2.38);
      const kb4 = isoToWorld(1.06, 10.95, 2.38);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(kb1.x, kb1.y);
      ctx.lineTo(kb2.x, kb2.y);
      ctx.lineTo(kb3.x, kb3.y);
      ctx.lineTo(kb4.x, kb4.y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(246, 239, 228, 0.92)';
      ctx.fill();
      ctx.strokeStyle = '#252c38';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      const noteCols = [
        '#ff6b1a',
        '#fbbf24',
        '#34d399',
        '#38e8ff',
        '#fb7185',
        '#ff9447',
      ];
      for (let i = 0; i < 6; i++) {
        const ny = 11.12 + (i % 3) * 0.31;
        const nz = 2.06 - Math.floor(i / 3) * 0.36;
        const np = isoToWorld(1.08, ny, nz);
        ctx.fillStyle = noteCols[i];
        ctx.fillRect(np.x - 3, np.y - 3, 6.5, 5.5);
      }
      ctx.restore();
    }
  }

  function drawMezzanineRailing(ctx, gx, gy, elev, alongX) {
    const p1 = isoToWorld(gx, gy, elev);
    const p2 = isoToWorld(alongX ? gx + 1 : gx, alongX ? gy : gy + 1, elev);
    const t1 = isoToWorld(gx, gy, elev + 0.76);
    const t2 = isoToWorld(
      alongX ? gx + 1 : gx,
      alongX ? gy : gy + 1,
      elev + 0.76
    );
    const m1 = isoToWorld(gx, gy, elev + 0.38);
    const m2 = isoToWorld(
      alongX ? gx + 1 : gx,
      alongX ? gy : gy + 1,
      elev + 0.38
    );

    ctx.save();
    // Tinted glass balustrade
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.lineTo(t1.x, t1.y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 224, 185, 0.14)';
    ctx.fill();

    // Industrial horizontal steel tension cable + dark steel base shoe
    ctx.strokeStyle = 'rgba(30, 36, 46, 0.85)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(m1.x, m1.y);
    ctx.lineTo(m2.x, m2.y);
    ctx.stroke();

    // Forged dark-iron stanchion posts with warm amber accent collars
    ctx.strokeStyle = '#1e242e';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(t1.x, t1.y);
    ctx.moveTo(p2.x, p2.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.stroke();

    ctx.fillStyle = '#ff8a3d';
    ctx.fillRect(t1.x - 1.5, t1.y + 3, 3, 2.5);

    // Warm oiled-oak top handrail
    ctx.strokeStyle = '#d1985e';
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(t1.x, t1.y);
    ctx.lineTo(t2.x, t2.y);
    ctx.stroke();

    // Cascading hanging vines draping gracefully over selected mezzanine railing bays!
    if ((alongX && (gx === 2 || gx === 4)) || (!alongX && gy === 5)) {
      const anchor = isoToWorld(
        alongX ? gx + 0.52 : gx,
        alongX ? gy : gy + 0.48,
        elev + 0.72
      );
      const tNow = state.time;
      for (let s = -1; s <= 1; s++) {
        const len = s === 0 ? 7 : 5;
        for (let k = 0; k < len; k++) {
          const sw = Math.sin(tNow * 1.7 + gx + gy + k * 0.55 + s) * 1.6;
          const lx = anchor.x + s * 6 + sw + (k % 2 ? 1.8 : -1.8);
          const ly = anchor.y + 3 + k * 5.2;
          ctx.fillStyle = (k + s) % 2 === 0 ? '#3a9b65' : '#267247';
          ctx.beginPath();
          ctx.ellipse(lx, ly, 3.6, 2.2, k % 2 ? 0.45 : -0.45, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  /* ============================================================
     10. DETAILED FURNITURE & PROMINENT HONEYCOMB HIVE CORE
  ============================================================ */
  function drawHoneycombCore(ctx, cx, cy, style, ph, t) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.1);
    const isWarn = ph.id === 'review_changes';
    const isDone = ph.id === 'done';
    const isWait = ph.id === 'owner_wait';

    const coreAccent = isWarn
      ? '#fb7185'
      : isDone
        ? '#34d399'
        : isWait
          ? '#ffb84d'
          : '#ff6b1a';
    const coreBright = isWarn ? '#fda4af' : isDone ? '#6ee7b7' : '#ffd178';

    // Ground glow aura
    const baseP = isoToWorld(cx, cy, 0.05);
    const aura = ctx.createRadialGradient(
      baseP.x,
      baseP.y,
      12,
      baseP.x,
      baseP.y,
      115
    );
    aura.addColorStop(
      0,
      isWarn
        ? 'rgba(251,113,133,0.4)'
        : isDone
          ? 'rgba(52,211,153,0.42)'
          : 'rgba(255,107,26,0.38)'
    );
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.ellipse(baseP.x, baseP.y, 115, 58, 0, 0, Math.PI * 2);
    ctx.fill();

    // Expanding hex energy pulse ring
    const ringR = 1.05 + ((t * 0.45) % 1) * 1.15;
    const ringAlpha = 1 - ((t * 0.45) % 1);
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i + Math.PI / 6;
      const wp = isoToWorld(
        cx + Math.cos(a) * ringR,
        cy + Math.sin(a) * ringR,
        0.06
      );
      if (i === 0) ctx.moveTo(wp.x, wp.y);
      else ctx.lineTo(wp.x, wp.y);
    }
    ctx.closePath();
    ctx.strokeStyle = coreAccent;
    ctx.globalAlpha = ringAlpha * 0.65;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Base Pedestal styled per layout
    {
      // B+A Foundry Loft Centerpiece: Heavy Industrial Dark Steel + Warm Oak/Brass Pedestal + Containment Clamps
      drawIsoHexPrism(
        ctx,
        cx,
        cy,
        0,
        1.5,
        0.26,
        '#232934',
        '#141820',
        '#1c212c',
        'rgba(255, 118, 36, 0.65)'
      );
      drawIsoHexPrism(
        ctx,
        cx,
        cy,
        0.26,
        1.32,
        0.24,
        '#8c613e',
        '#523620',
        '#6d492d',
        'rgba(255, 194, 112, 0.55)'
      );
      drawIsoHexPrism(
        ctx,
        cx,
        cy,
        0.5,
        1.08,
        0.22,
        '#2b3240',
        '#181d26',
        '#212733',
        coreAccent
      );

      // 6 Radial glowing molten magma vents around base collar
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i + Math.PI / 6;
        const vp = isoToWorld(
          cx + Math.cos(ang) * 1.26,
          cy + Math.sin(ang) * 1.26,
          0.16
        );
        ctx.fillStyle = coreAccent;
        ctx.globalAlpha = 0.65 + pulse * 0.35;
        ctx.beginPath();
        ctx.arc(vp.x, vp.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Back containment steel pylon behind the core
      const bp = { dx: -0.78, dy: -0.78 };
      drawIsoBox(
        ctx,
        cx + bp.dx - 0.14,
        cy + bp.dy - 0.14,
        0.48,
        0.28,
        0.28,
        1.55,
        '#363f4f',
        '#1c212b',
        '#262d3b',
        '#ff8a3d'
      );
    }

    // 7-Cell Iconic Glowing Honeycomb Cluster! (Upgraded big molten amber reactor in B+A!)
    const isFoundry = style === 'B';
    const cells = isFoundry
      ? [
          { dx: -0.56, dy: -0.34, h: 1.65, ph: 0.0 },
          { dx: 0.56, dy: -0.34, h: 1.78, ph: 1.1 },
          { dx: -0.62, dy: 0.36, h: 1.52, ph: 2.2 },
          { dx: 0.62, dy: 0.36, h: 1.68, ph: 3.1 },
          { dx: 0.0, dy: -0.64, h: 1.98, ph: 4.0 },
          { dx: 0.0, dy: 0.64, h: 1.48, ph: 5.0 },
          { dx: 0.0, dy: 0.0, h: 2.78, ph: 0.5, center: true },
        ]
      : [
          { dx: -0.52, dy: -0.32, h: 1.45, ph: 0 },
          { dx: 0.52, dy: -0.32, h: 1.55, ph: 1.1 },
          { dx: -0.58, dy: 0.34, h: 1.35, ph: 2.2 },
          { dx: 0.58, dy: 0.34, h: 1.48, ph: 3.1 },
          { dx: 0.0, dy: -0.6, h: 1.72, ph: 4.0 },
          { dx: 0.0, dy: 0.6, h: 1.3, ph: 5.0 },
          { dx: 0.0, dy: 0.0, h: 2.35, ph: 0.5, center: true },
        ];

    // Sort hex cells back to front
    cells.sort((a, b) => a.dx + a.dy - (b.dx + b.dy));

    // Inner molten amber heat bloom behind cluster in Foundry Loft
    if (isFoundry) {
      const heartP = isoToWorld(cx, cy, 1.95);
      const heartGlow = ctx.createRadialGradient(
        heartP.x,
        heartP.y,
        6,
        heartP.x,
        heartP.y,
        76
      );
      heartGlow.addColorStop(
        0,
        isWarn
          ? 'rgba(251,113,133,0.48)'
          : isDone
            ? 'rgba(52,211,153,0.48)'
            : `rgba(255, 166, 62, ${0.42 + pulse * 0.16})`
      );
      heartGlow.addColorStop(
        0.5,
        isWarn
          ? 'rgba(251,113,133,0.16)'
          : isDone
            ? 'rgba(52,211,153,0.16)'
            : 'rgba(255, 96, 20, 0.18)'
      );
      heartGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = heartGlow;
      ctx.beginPath();
      ctx.arc(heartP.x, heartP.y, 76, 0, Math.PI * 2);
      ctx.fill();
    }

    const floatOffset = 0;
    for (const c of cells) {
      const bob = Math.sin(t * 2.5 + c.ph) * (isFoundry ? 0.15 : 0.12);
      const baseZ =
        (isFoundry ? 0.72 : 0.65) + floatOffset + (c.center ? 0.14 : 0) + bob;
      const cellWave = 0.5 + 0.5 * Math.sin(t * 3.4 + c.ph);
      const topC = c.center
        ? isFoundry
          ? '#fff1bd'
          : coreBright
        : isFoundry && cellWave > 0.65
          ? coreBright
          : coreAccent;
      const sideA = c.center
        ? isDone
          ? '#059669'
          : isWarn
            ? '#be123c'
            : '#d64508'
        : isDone
          ? '#047857'
          : isWarn
            ? '#9f1239'
            : '#ad3a08';
      const sideB = c.center
        ? isDone
          ? '#34d399'
          : isWarn
            ? '#fb7185'
            : '#ff7b24'
        : isDone
          ? '#10b981'
          : isWarn
            ? '#f43f5e'
            : '#ea5e14';
      const radius = isFoundry
        ? c.center
          ? 0.44
          : 0.34
        : c.center
          ? 0.39
          : 0.31;
      drawIsoHexPrism(
        ctx,
        cx + c.dx,
        cy + c.dy,
        baseZ,
        radius,
        c.h,
        topC,
        sideA,
        sideB,
        '#fff2d6'
      );

      // Molten amber glowing energy vein / hot crest on Foundry hex columns
      if (isFoundry) {
        const veinBot = isoToWorld(cx + c.dx, cy + c.dy, baseZ + 0.25);
        const veinTop = isoToWorld(cx + c.dx, cy + c.dy, baseZ + c.h - 0.15);
        ctx.save();
        ctx.strokeStyle = c.center
          ? `rgba(255, 248, 200, ${0.55 + cellWave * 0.4})`
          : `rgba(255, 224, 145, ${0.35 + cellWave * 0.35})`;
        ctx.lineWidth = c.center ? 2.2 : 1.3;
        ctx.beginPath();
        ctx.moveTo(veinBot.x, veinBot.y);
        ctx.lineTo(veinTop.x, veinTop.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Front two industrial dark-steel containment clamps in Foundry Loft (layered cleanly in front of lower cluster)
    if (isFoundry) {
      [
        { dx: 0.92, dy: -0.18 },
        { dx: -0.18, dy: 0.92 },
      ].forEach((cl) => {
        drawIsoBox(
          ctx,
          cx + cl.dx - 0.13,
          cy + cl.dy - 0.13,
          0.48,
          0.26,
          0.26,
          1.38,
          '#363f4f',
          '#1c212b',
          '#262d3b',
          '#ff8a3d'
        );
        const tip = isoToWorld(cx + cl.dx, cy + cl.dy, 1.9);
        ctx.fillStyle = coreBright;
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Dual Orbiting Rings around Foundry Core (Industrial Gimbal + Glowing Honeycomb Ring)
    const crownP = isoToWorld(cx, cy, (isFoundry ? 2.65 : 2.3) + floatOffset);
    ctx.save();
    if (isFoundry) {
      // Heavy brushed-iron outer gimbal ring
      const gimP = isoToWorld(cx, cy, 1.85);
      ctx.beginPath();
      ctx.ellipse(gimP.x, gimP.y, 58, 27, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(34, 41, 54, 0.85)';
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.strokeStyle = `rgba(255, 138, 61, ${0.45 + pulse * 0.35})`;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([10, 8]);
      ctx.lineDashOffset = t * 18;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    ctx.ellipse(
      crownP.x,
      crownP.y,
      isFoundry ? 54 : 48,
      isFoundry ? 24 : 22,
      0,
      0,
      Math.PI * 2
    );
    ctx.strokeStyle = `rgba(255, 184, 88, ${0.52 + pulse * 0.32})`;
    ctx.lineWidth = isFoundry ? 1.8 : 1.4;
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -t * 26;
    ctx.stroke();

    // 3 Orbiting molten amber hex pips around upper ring in Foundry Loft
    if (isFoundry) {
      ctx.setLineDash([]);
      for (let i = 0; i < 3; i++) {
        const ang = t * 1.15 + ((Math.PI * 2) / 3) * i;
        const ox = crownP.x + Math.cos(ang) * 54;
        const oy = crownP.y + Math.sin(ang) * 24;
        ctx.fillStyle = coreBright;
        ctx.beginPath();
        ctx.arc(ox, oy, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Clean floating crown jewel insignia (minimal visual emblem, prioritizing isometric art over text)
    if (isFoundry) {
      const jewelP = isoToWorld(cx, cy, 4.05 + Math.sin(t * 2.6) * 0.12);
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        const jx = jewelP.x + Math.cos(a) * 9.5;
        const jy = jewelP.y + Math.sin(a) * 8.5;
        if (i === 0) ctx.moveTo(jx, jy);
        else ctx.lineTo(jx, jy);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(20, 24, 34, 0.86)';
      ctx.fill();
      ctx.strokeStyle = coreBright;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        const jx = jewelP.x + Math.cos(a) * 4.6;
        const jy = jewelP.y + Math.sin(a) * 4.2;
        if (i === 0) ctx.moveTo(jx, jy);
        else ctx.lineTo(jx, jy);
      }
      ctx.closePath();
      ctx.fillStyle = coreAccent;
      ctx.fill();
      ctx.restore();
    } else {
      const labelP = isoToWorld(cx, cy, 3.65 + floatOffset);
      ctx.save();
      ctx.font = '800 10px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = coreBright;
      ctx.fillText('HIVE CORE · ' + label, labelP.x, labelP.y, 164);
      ctx.restore();
    }
  }

  /* --- COZY FOUNDRY LOFT ISOMETRIC FURNITURE MICRO-DETAIL HELPERS --- */
  function drawMechDesk(ctx, x, y, z, w, d, h, topCol, sideL, sideR, edgeCol) {
    const legH = h - 0.13;
    const legCol = '#1c212b';
    const legHi = '#323a4a';
    const corners = [
      [x + 0.1, y + 0.1],
      [x + w - 0.24, y + 0.1],
      [x + 0.1, y + d - 0.24],
      [x + w - 0.24, y + d - 0.24],
    ];
    // Mechanical steel corner legs + foot pads
    corners.forEach(([lx, ly]) => {
      drawIsoBox(
        ctx,
        lx - 0.03,
        ly - 0.03,
        z,
        0.2,
        0.2,
        0.06,
        '#2b3342',
        '#141821',
        '#1a1f29'
      );
      drawIsoBox(
        ctx,
        lx,
        ly,
        z + 0.05,
        0.14,
        0.14,
        legH - 0.05,
        legHi,
        legCol,
        '#141821'
      );
    });
    // Crossbar & horizontal steel stretcher rails
    const c1 = isoToWorld(x + 0.17, y + 0.17, z + 0.24);
    const c2 = isoToWorld(x + w - 0.17, y + 0.17, z + 0.24);
    const c3 = isoToWorld(x + w - 0.17, y + d - 0.17, z + 0.24);
    const c4 = isoToWorld(x + 0.17, y + d - 0.17, z + 0.24);
    ctx.save();
    ctx.strokeStyle = '#262d3b';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(c1.x, c1.y);
    ctx.lineTo(c2.x, c2.y);
    ctx.lineTo(c3.x, c3.y);
    ctx.moveTo(c1.x, c1.y);
    ctx.lineTo(c4.x, c4.y);
    ctx.lineTo(c3.x, c3.y);
    ctx.stroke();
    ctx.restore();
    // Thick butcher-block oak tabletop
    drawIsoBox(ctx, x, y, z + legH, w, d, 0.13, topCol, sideL, sideR, edgeCol);
    // Warm wood plank highlight lines on top
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 224, 185, 0.16)';
    ctx.lineWidth = 0.8;
    const gA = isoToWorld(x + 0.08, y + d * 0.36, z + h + 0.005);
    const gB = isoToWorld(x + w - 0.08, y + d * 0.36, z + h + 0.005);
    const gC = isoToWorld(x + 0.08, y + d * 0.68, z + h + 0.005);
    const gD = isoToWorld(x + w - 0.08, y + d * 0.68, z + h + 0.005);
    ctx.beginPath();
    ctx.moveTo(gA.x, gA.y);
    ctx.lineTo(gB.x, gB.y);
    ctx.moveTo(gC.x, gC.y);
    ctx.lineTo(gD.x, gD.y);
    ctx.stroke();
    ctx.restore();
  }

  function drawSwivelChair(ctx, cx, cy, z, seatCol, backDir = 'S') {
    const base = isoToWorld(cx, cy, z + 0.03);
    ctx.save();
    // 5-star caster wheel base
    ctx.strokeStyle = '#1b2029';
    ctx.lineWidth = 2.1;
    for (let i = 0; i < 5; i++) {
      const a = ((Math.PI * 2) / 5) * i + 0.25;
      const wp = isoToWorld(
        cx + Math.cos(a) * 0.28,
        cy + Math.sin(a) * 0.28,
        z + 0.03
      );
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(wp.x, wp.y);
      ctx.stroke();
      ctx.fillStyle = '#0f131a';
      ctx.beginPath();
      ctx.arc(wp.x, wp.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    // Hydraulic cylinder stem
    drawIsoCylinder(ctx, cx, cy, z + 0.04, 0.07, 0.38, '#3b4456', '#1c212c');
    // Padded seat cushion
    drawIsoBox(
      ctx,
      cx - 0.24,
      cy - 0.24,
      z + 0.42,
      0.48,
      0.48,
      0.11,
      seatCol,
      '#1d222e',
      '#141821',
      'rgba(255,184,120,0.28)'
    );
    // Backrest positioned according to facing side
    if (backDir === 'S') {
      drawIsoBox(
        ctx,
        cx - 0.23,
        cy + 0.16,
        z + 0.52,
        0.46,
        0.11,
        0.48,
        seatCol,
        '#1d222e',
        '#141821',
        'rgba(255,184,120,0.32)'
      );
    } else if (backDir === 'E') {
      drawIsoBox(
        ctx,
        cx + 0.16,
        cy - 0.23,
        z + 0.52,
        0.11,
        0.46,
        0.48,
        seatCol,
        '#1d222e',
        '#141821',
        'rgba(255,184,120,0.32)'
      );
    } else if (backDir === 'W') {
      drawIsoBox(
        ctx,
        cx - 0.27,
        cy - 0.23,
        z + 0.52,
        0.11,
        0.46,
        0.48,
        seatCol,
        '#1d222e',
        '#141821',
        'rgba(255,184,120,0.32)'
      );
    } else {
      drawIsoBox(
        ctx,
        cx - 0.23,
        cy - 0.27,
        z + 0.52,
        0.46,
        0.11,
        0.48,
        seatCol,
        '#1d222e',
        '#141821',
        'rgba(255,184,120,0.32)'
      );
    }
  }

  function drawCodeMonitor(ctx, gx, gy, gz, axis, accentCol, t, mode = 'code') {
    // Articulated steel desk stand
    const standCx = axis === 'X' ? gx + 0.36 : gx + 0.1;
    const standCy = axis === 'X' ? gy + 0.1 : gy + 0.38;
    drawIsoBox(
      ctx,
      standCx - 0.12,
      standCy - 0.12,
      gz,
      0.24,
      0.24,
      0.04,
      '#2a3140',
      '#161a23',
      '#1d2330'
    );
    drawIsoBox(
      ctx,
      standCx - 0.04,
      standCy - 0.04,
      gz + 0.04,
      0.08,
      0.08,
      0.22,
      '#3a4356',
      '#1b202b',
      '#222836'
    );

    const mZ = gz + 0.22;
    if (axis === 'X') {
      // Wide monitor facing South (+y)
      drawIsoBox(
        ctx,
        gx,
        gy,
        mZ,
        0.72,
        0.12,
        0.54,
        '#272e3d',
        '#141821',
        '#1a202c',
        '#3c465c'
      );
      const p1 = isoToWorld(gx + 0.05, gy + 0.13, mZ + 0.06);
      const p2 = isoToWorld(gx + 0.67, gy + 0.13, mZ + 0.06);
      const p3 = isoToWorld(gx + 0.67, gy + 0.13, mZ + 0.49);
      const p4 = isoToWorld(gx + 0.05, gy + 0.13, mZ + 0.49);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.closePath();
      ctx.fillStyle = '#0c111c';
      ctx.fill();
      // Animated code lines or UI cards projected cleanly onto screen quad
      const lines = mode === 'ui' ? 3 : 5;
      for (let i = 0; i < lines; i++) {
        const fracZ = 0.82 - i * (mode === 'ui' ? 0.24 : 0.15);
        const scroll =
          mode === 'code' ? Math.sin(t * 2.5 + i * 1.3 + gx) * 0.15 : 0;
        const len =
          mode === 'ui'
            ? 0.66
            : Math.max(
                0.24,
                Math.min(0.76, 0.45 + scroll + ((i * 7) % 3) * 0.1)
              );
        const a = isoToWorld(gx + 0.1, gy + 0.135, mZ + 0.06 + fracZ * 0.43);
        const b = isoToWorld(
          gx + 0.1 + len * 0.54,
          gy + 0.135,
          mZ + 0.06 + fracZ * 0.43
        );
        ctx.strokeStyle =
          mode === 'ui'
            ? i === 0
              ? '#ff8a3d'
              : '#34d399'
            : i % 3 === 0
              ? accentCol
              : i % 3 === 1
                ? '#38e8ff'
                : '#34d399';
        ctx.lineWidth = mode === 'ui' ? 2.4 : 1.5;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      // Wide monitor facing East (+x) or West (-x), visible on +x side
      drawIsoBox(
        ctx,
        gx,
        gy,
        mZ,
        0.12,
        0.78,
        0.56,
        '#272e3d',
        '#141821',
        '#1a202c',
        '#3c465c'
      );
      const p1 = isoToWorld(gx + 0.13, gy + 0.05, mZ + 0.06);
      const p2 = isoToWorld(gx + 0.13, gy + 0.73, mZ + 0.06);
      const p3 = isoToWorld(gx + 0.13, gy + 0.73, mZ + 0.5);
      const p4 = isoToWorld(gx + 0.13, gy + 0.05, mZ + 0.5);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.closePath();
      ctx.fillStyle = '#0c111c';
      ctx.fill();
      for (let i = 0; i < 5; i++) {
        const fracZ = 0.82 - i * 0.15;
        const len =
          mode === 'qa'
            ? 0.64
            : Math.max(
                0.24,
                Math.min(0.75, 0.46 + Math.sin(t * 2.8 + i + gy) * 0.18)
              );
        const a = isoToWorld(gx + 0.135, gy + 0.1, mZ + 0.06 + fracZ * 0.44);
        const b = isoToWorld(
          gx + 0.135,
          gy + 0.1 + len * 0.58,
          mZ + 0.06 + fracZ * 0.44
        );
        ctx.strokeStyle =
          mode === 'qa'
            ? i < 3
              ? '#34d399'
              : '#38e8ff'
            : i % 3 === 0
              ? accentCol
              : i % 3 === 1
                ? '#38e8ff'
                : '#ffb84d';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawDeskLamp(ctx, gx, gy, gz, reachX, reachY) {
    const base = isoToWorld(gx, gy, gz);
    const elbow = isoToWorld(gx - reachX * 0.25, gy - reachY * 0.25, gz + 0.48);
    const head = isoToWorld(gx + reachX, gy + reachY, gz + 0.64);
    const pool = isoToWorld(gx + reachX * 1.15, gy + reachY * 1.15, gz + 0.02);
    ctx.save();
    // Warm pool of desk light
    const glow = ctx.createRadialGradient(
      pool.x,
      pool.y,
      2,
      pool.x,
      pool.y,
      20
    );
    glow.addColorStop(0, 'rgba(255, 212, 130, 0.36)');
    glow.addColorStop(1, 'rgba(255, 168, 76, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(pool.x, pool.y, 20, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Base puck
    ctx.fillStyle = '#1f2430';
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, 5, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
    // Articulated architect arms
    ctx.strokeStyle = '#394254';
    ctx.lineWidth = 1.9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(elbow.x, elbow.y);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();
    // Brass joint
    ctx.fillStyle = '#e5a04b';
    ctx.beginPath();
    ctx.arc(elbow.x, elbow.y, 1.8, 0, Math.PI * 2);
    ctx.fill();
    // Conical lamp shade + warm bulb
    ctx.fillStyle = '#242a36';
    ctx.beginPath();
    ctx.ellipse(head.x, head.y, 5.5, 3.6, 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d98a44';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.fillStyle = '#fff0c4';
    ctx.beginPath();
    ctx.arc(head.x, head.y + 2.2, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCoffeeMug(ctx, gx, gy, gz, col = '#f5efe6') {
    drawIsoCylinder(
      ctx,
      gx,
      gy,
      gz,
      0.08,
      0.14,
      '#4a2c18',
      col,
      'rgba(0,0,0,0.2)'
    );
  }

  function drawBookStack(
    ctx,
    gx,
    gy,
    gz,
    cols = ['#ff6b1a', '#34d399', '#fbbf24']
  ) {
    cols.forEach((c, i) => {
      drawIsoBox(
        ctx,
        gx + (i % 2) * 0.03,
        gy + (i % 2) * 0.02,
        gz + i * 0.075,
        0.32,
        0.24,
        0.07,
        c,
        '#f5efe6',
        c
      );
    });
  }

  function drawProp(ctx, p, L, ph, t) {
    const ez = p.elev || 0;
    const glowPulse = 0.7 + Math.sin(t * 3.5) * 0.3;

    switch (p.kind) {
      case 'core_cozy':
        drawHoneycombCore(ctx, p.x + 1.5, p.y + 1.5, 'B', ph, t);
        break;

      case 'holo_pad': {
        const cx = p.x + p.w * 0.5;
        const cy = p.y + p.h * 0.5;
        const activeReview = ph.id === 'review_changes' || ph.id === 'endorse';
        const ringCol =
          ph.id === 'review_changes'
            ? '#fb7185'
            : ph.id === 'endorse'
              ? '#34d399'
              : p.theme === 'C'
                ? '#38e8ff'
                : '#ff8a3d';
        drawIsoDiamond(
          ctx,
          p.x,
          p.y,
          0.03,
          p.w,
          p.h,
          'rgba(18, 21, 30, 0.62)',
          ringCol,
          activeReview ? 2.2 : 1.2
        );
        const mid = isoToWorld(cx, cy, 0.06);
        ctx.save();
        // Brushed dark-iron outer projection bezel + glowing hex pattern inside
        ctx.beginPath();
        ctx.ellipse(mid.x, mid.y, 48, 23, 0, 0, Math.PI * 2);
        ctx.strokeStyle = '#262d3b';
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(mid.x, mid.y, 44, 21, 0, 0, Math.PI * 2);
        ctx.strokeStyle = ringCol;
        ctx.globalAlpha = activeReview ? 0.92 : 0.48;
        ctx.lineWidth = 2;
        ctx.stroke();
        // Inner honeycomb emblem inlaid on holo pad
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i + Math.PI / 6;
          const hp = isoToWorld(
            cx + Math.cos(a) * 0.52,
            cy + Math.sin(a) * 0.52,
            0.06
          );
          if (i === 0) ctx.moveTo(hp.x, hp.y);
          else ctx.lineTo(hp.x, hp.y);
        }
        ctx.closePath();
        ctx.strokeStyle = ringCol;
        ctx.globalAlpha = activeReview ? 0.78 : 0.32;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.restore();
        // 4 corner industrial brass & steel emitter beacons
        [
          [p.x + 0.14, p.y + 0.14],
          [p.x + p.w - 0.34, p.y + 0.14],
          [p.x + 0.14, p.y + p.h - 0.34],
          [p.x + p.w - 0.34, p.y + p.h - 0.34],
        ].forEach(([bx, by]) => {
          drawIsoBox(
            ctx,
            bx,
            by,
            0,
            0.2,
            0.2,
            0.22,
            '#2b3342',
            '#171c26',
            '#1e2430',
            '#d98a44'
          );
          drawIsoBox(
            ctx,
            bx + 0.04,
            by + 0.04,
            0.22,
            0.12,
            0.12,
            0.05,
            ringCol,
            ringCol,
            ringCol
          );
        });
        break;
      }

      /* --- LAYOUT A: INDUSTRIAL FURNITURE --- */
      case 'cozy_docs': {
        // Tall industrial dark-iron & warm-oak double mezzanine library bookcase + reading ledge + rolling ladder
        drawIsoBox(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          0.88,
          1.85,
          '#2b3240',
          '#4d331f',
          '#3d2818',
          '#1b202a'
        );
        // 3 warm oak interior shelves packed with varied books & orange spec binders
        const bPalette = [
          '#ff6b1a',
          '#34d399',
          '#fbbf24',
          '#60a5fa',
          '#f472b6',
          '#fb923c',
          '#a78bfa',
        ];
        [0.24, 0.78, 1.32].forEach((sz, tier) => {
          drawIsoBox(
            ctx,
            p.x + 0.08,
            p.y + 0.12,
            ez + sz,
            p.w - 0.16,
            0.78,
            0.07,
            '#a87a54',
            '#6e4b2f',
            '#82593a'
          );
          for (let i = 0; i < 8; i++) {
            const col = bPalette[(i + tier * 2) % bPalette.length];
            const bh = 0.28 + ((i * 3 + tier) % 3) * 0.07;
            drawIsoBox(
              ctx,
              p.x + 0.18 + i * 0.33,
              p.y + 0.42,
              ez + sz + 0.07,
              0.22,
              0.38,
              bh,
              col,
              col,
              '#1e1916'
            );
          }
        });
        // Attached oak reading ledge in front with open leather spec book, brass lamp & mug
        drawMechDesk(
          ctx,
          p.x + 0.12,
          p.y + 0.88,
          ez,
          p.w - 0.24,
          0.5,
          0.76,
          '#b08056',
          '#724e32',
          '#8a5f3e',
          '#d6a97e'
        );
        // Open manual pages on ledge
        drawIsoDiamond(
          ctx,
          p.x + 0.72,
          p.y + 0.96,
          ez + 0.78,
          0.65,
          0.36,
          '#fff8eb',
          '#92400e',
          1.1
        );
        const midBookA = isoToWorld(p.x + 1.04, p.y + 0.96, ez + 0.78);
        const midBookB = isoToWorld(p.x + 1.04, p.y + 1.32, ez + 0.78);
        ctx.strokeStyle = '#b45309';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(midBookA.x, midBookA.y);
        ctx.lineTo(midBookB.x, midBookB.y);
        ctx.stroke();
        drawDeskLamp(ctx, p.x + 0.35, p.y + 1.08, ez + 0.76, 0.25, 0.08);
        drawCoffeeMug(ctx, p.x + 1.65, p.y + 1.12, ez + 0.76, '#ff8a3d');
        // Rolling dark-iron library ladder rail & steps on right bay
        const l1 = isoToWorld(p.x + 2.25, p.y + 0.92, ez + 1.78);
        const l2 = isoToWorld(p.x + 2.25, p.y + 1.32, ez + 0.06);
        const l3 = isoToWorld(p.x + 2.65, p.y + 0.92, ez + 1.78);
        const l4 = isoToWorld(p.x + 2.65, p.y + 1.32, ez + 0.06);
        ctx.save();
        ctx.strokeStyle = '#1e242e';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(l1.x, l1.y);
        ctx.lineTo(l2.x, l2.y);
        ctx.moveTo(l3.x, l3.y);
        ctx.lineTo(l4.x, l4.y);
        for (let r = 1; r <= 5; r++) {
          const fr = r / 6;
          ctx.moveTo(l1.x + (l2.x - l1.x) * fr, l1.y + (l2.y - l1.y) * fr);
          ctx.lineTo(l3.x + (l4.x - l3.x) * fr, l3.y + (l4.y - l3.y) * fr);
        }
        ctx.stroke();
        ctx.restore();
        break;
      }

      case 'cozy_plan': {
        // Strategy & Architecture Butcher-Block War Table on Dark Steel Mechanical Legs + Tucked Swivel Chairs!
        drawSwivelChair(ctx, p.x + 0.78, p.y + 1.56, ez, '#323a4a', 'S');
        drawSwivelChair(ctx, p.x + 2.28, p.y + 1.56, ez, '#323a4a', 'S');
        drawMechDesk(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          p.h - 0.18,
          0.76,
          '#b58459',
          '#755033',
          '#8c613f',
          '#deb286'
        );
        // Unrolled architectural blueprint map with glowing amber hex layout
        drawIsoDiamond(
          ctx,
          p.x + 0.38,
          p.y + 0.24,
          ez + 0.78,
          1.55,
          1.05,
          '#192a3d',
          '#ff9447',
          1.2
        );
        const bpC = isoToWorld(p.x + 1.15, p.y + 0.76, ez + 0.8);
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 184, 77, 0.7)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const hx = bpC.x + Math.cos(a) * 11;
          const hy = bpC.y + Math.sin(a) * 5.5;
          if (i === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
        // Colorful sticky notes, brass scale blocks, coffee mugs & architect lamp
        drawIsoDiamond(
          ctx,
          p.x + 2.1,
          p.y + 0.28,
          ez + 0.78,
          0.34,
          0.34,
          '#fde047',
          '#ca8a04'
        );
        drawIsoDiamond(
          ctx,
          p.x + 2.48,
          p.y + 0.34,
          ez + 0.78,
          0.34,
          0.34,
          '#ff9447',
          '#ea580c'
        );
        drawIsoDiamond(
          ctx,
          p.x + 2.16,
          p.y + 0.74,
          ez + 0.78,
          0.34,
          0.34,
          '#6ee7b7',
          '#059669'
        );
        drawCoffeeMug(ctx, p.x + 0.22, p.y + 1.22, ez + 0.76, '#f8fafc');
        drawCoffeeMug(ctx, p.x + 2.75, p.y + 1.16, ez + 0.76, '#ff8a3d');
        drawDeskLamp(ctx, p.x + 0.22, p.y + 0.22, ez + 0.76, 0.35, 0.22);
        break;
      }

      case 'cozy_design': {
        // Sunlit UI/UX Mockup Drafting Studio Desk with Mechanical Legs, Pen-Display, Lamp, Swatches & Orange Swivel Chair
        drawSwivelChair(ctx, p.x + 1.32, p.y + 1.54, ez, '#d95c26', 'S');
        drawMechDesk(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          p.h - 0.2,
          0.78,
          '#bd8c61',
          '#7c5537',
          '#946743',
          '#e4bf99'
        );
        // Wide pen-display drawing monitor showing live 3-checkbox UI wireframe
        drawCodeMonitor(
          ctx,
          p.x + 0.36,
          p.y + 0.16,
          ez + 0.78,
          'X',
          '#ff8a3d',
          t,
          'ui'
        );
        // Secondary vertical reference tablet
        drawCodeMonitor(
          ctx,
          p.x + 1.28,
          p.y + 0.2,
          ez + 0.78,
          'X',
          '#ffb84d',
          t,
          'ui'
        );
        // Angled physical drawing pad + orange stylus on desk mat
        drawIsoDiamond(
          ctx,
          p.x + 0.56,
          p.y + 0.78,
          ez + 0.8,
          0.92,
          0.52,
          '#1f2533',
          '#ff8a3d',
          1.1
        );
        const stA = isoToWorld(p.x + 0.92, p.y + 0.98, ez + 0.82);
        const stB = isoToWorld(p.x + 1.28, p.y + 1.14, ez + 0.82);
        ctx.strokeStyle = '#ff9447';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(stA.x, stA.y);
        ctx.lineTo(stB.x, stB.y);
        ctx.stroke();
        // Color swatch cards, desk lamp, coffee mug & tiny desk succulent
        drawBookStack(ctx, p.x + 2.18, p.y + 0.28, ez + 0.78, [
          '#ff6b1a',
          '#fbbf24',
          '#38e8ff',
        ]);
        drawDeskLamp(ctx, p.x + 2.48, p.y + 0.86, ez + 0.78, -0.35, -0.1);
        drawCoffeeMug(ctx, p.x + 1.88, p.y + 1.16, ez + 0.78, '#fde68a');
        drawIsoCylinder(
          ctx,
          p.x + 0.24,
          p.y + 1.16,
          ez + 0.78,
          0.11,
          0.16,
          '#43ad72',
          '#c26d4a'
        );
        break;
      }

      case 'cozy_coffee': {
        // Artisan Slatted Oak & Steel Espresso Bar + Chrome/Copper Espresso Machine + Grinder + Pastry Cloche!
        drawIsoBox(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          p.h,
          0.88,
          '#363d4a',
          '#5e3f27',
          '#765033',
          '#232834'
        );
        // Vertical oak slat paneling along east front face
        for (let sy = p.y + 0.2; sy < p.y + p.h - 0.1; sy += 0.26) {
          const sa = isoToWorld(p.x + p.w + 0.01, sy, ez + 0.08);
          const sb = isoToWorld(p.x + p.w + 0.01, sy, ez + 0.82);
          ctx.strokeStyle = 'rgba(220, 165, 112, 0.35)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
          ctx.stroke();
        }
        // Thick stone/oak counter top overhang
        drawIsoBox(
          ctx,
          p.x - 0.04,
          p.y - 0.04,
          ez + 0.86,
          p.w + 0.1,
          p.h + 0.08,
          0.1,
          '#c99b72',
          '#825c3d',
          '#9c714d',
          '#e8c4a0'
        );
        // Chrome & Copper Dual-Group Espresso Machine
        drawIsoBox(
          ctx,
          p.x + 0.22,
          p.y + 0.68,
          ez + 0.96,
          0.82,
          1.05,
          0.68,
          '#d8e0eb',
          '#8c99ad',
          '#505b6d',
          '#d97736'
        );
        drawIsoBox(
          ctx,
          p.x + 0.78,
          p.y + 0.84,
          ez + 1.08,
          0.32,
          0.72,
          0.22,
          '#222731',
          '#141820',
          '#1a1f29'
        );
        // Glowing brew indicator LED & copper accents
        const led = isoToWorld(p.x + 1.08, p.y + 1.2, ez + 1.48);
        ctx.fillStyle = '#ff6b1a';
        ctx.beginPath();
        ctx.arc(led.x, led.y, 2.2, 0, Math.PI * 2);
        ctx.fill();
        // Coffee bean grinder hopper
        drawIsoBox(
          ctx,
          p.x + 0.35,
          p.y + 0.16,
          ez + 0.96,
          0.44,
          0.4,
          0.42,
          '#2b3240',
          '#181d26',
          '#212733'
        );
        drawIsoCylinder(
          ctx,
          p.x + 0.57,
          p.y + 0.36,
          ez + 1.38,
          0.16,
          0.28,
          '#5c341d',
          'rgba(120,76,42,0.82)',
          '#d9a06c'
        );
        // Stacked porcelain espresso cups & glass pastry dome
        drawCoffeeMug(ctx, p.x + 0.5, p.y + 1.98, ez + 0.96, '#f8fafc');
        drawCoffeeMug(ctx, p.x + 0.5, p.y + 2.26, ez + 0.96, '#ff9447');
        drawCoffeeMug(ctx, p.x + 0.5, p.y + 2.26, ez + 1.1, '#f8fafc');
        const dome = isoToWorld(p.x + 1.02, p.y + 2.15, ez + 1.12);
        ctx.save();
        ctx.fillStyle = '#d98a44';
        ctx.beginPath();
        ctx.ellipse(dome.x, dome.y + 2, 6, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(225, 242, 255, 0.24)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(dome.x, dome.y + 2, 8.5, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        break;
      }

      case 'cozy_sofa': {
        // Mid-Century Tufted Terracotta Loft Sofa on Dark Metal Legs + Pillows + Walnut Coffee Side Table!
        [
          [p.x + 0.12, p.y + 0.12],
          [p.x + p.w - 0.22, p.y + 0.12],
          [p.x + 0.12, p.y + p.h - 0.22],
          [p.x + p.w - 0.22, p.y + p.h - 0.22],
        ].forEach(([lx, ly]) => {
          drawIsoBox(
            ctx,
            lx,
            ly,
            ez,
            0.1,
            0.1,
            0.18,
            '#282f3d',
            '#151922',
            '#1c212c'
          );
        });
        // Base frame & plush seat cushions
        drawIsoBox(
          ctx,
          p.x,
          p.y,
          ez + 0.16,
          p.w,
          p.h,
          0.34,
          '#d96b38',
          '#983f1a',
          '#b54f24',
          '#f29364'
        );
        // Backrest & sculpted side armrests
        drawIsoBox(
          ctx,
          p.x,
          p.y,
          ez + 0.5,
          p.w,
          0.34,
          0.54,
          '#e57845',
          '#a3451e',
          '#bd562b',
          '#f5a37a'
        );
        drawIsoBox(
          ctx,
          p.x,
          p.y + 0.24,
          ez + 0.44,
          0.26,
          p.h - 0.24,
          0.32,
          '#de703d',
          '#9e431c',
          '#b85327'
        );
        drawIsoBox(
          ctx,
          p.x + p.w - 0.26,
          p.y + 0.24,
          ez + 0.44,
          0.26,
          p.h - 0.24,
          0.32,
          '#de703d',
          '#9e431c',
          '#b85327'
        );
        // Contrasting cozy throw pillows (mustard amber & teal)
        drawIsoBox(
          ctx,
          p.x + 0.34,
          p.y + 0.34,
          ez + 0.5,
          0.34,
          0.22,
          0.3,
          '#fbbf24',
          '#d97706',
          '#b45309',
          '#fef08a'
        );
        drawIsoBox(
          ctx,
          p.x + p.w - 0.7,
          p.y + 0.34,
          ez + 0.5,
          0.34,
          0.22,
          0.3,
          '#2dd4bf',
          '#0f766e',
          '#115e59',
          '#99f6e4'
        );
        // Open magazine resting on sofa edge
        drawIsoDiamond(
          ctx,
          p.x + 0.85,
          p.y + 0.58,
          ez + 0.52,
          0.42,
          0.32,
          '#fff7ed',
          '#ea580c',
          0.9
        );
        break;
      }

      case 'cozy_code': {
        // Engineering Coding Desk: Mechanical Steel Legs, Under-Desk PC Tower, Dual Monitors with Animated Code Lines, Keyboard, Lamp, Books & Swivel Chair!
        const isFirst = p.y < 13.5;
        drawSwivelChair(ctx, p.x + 2.02, p.y + p.h * 0.54, ez, '#2c3445', 'E');
        // Under-desk matte-black workstation PC tower with subtle glowing orange LED bar
        drawIsoBox(
          ctx,
          p.x + 0.16,
          p.y + 0.14,
          ez + 0.04,
          0.38,
          0.58,
          0.58,
          '#262d3b',
          '#141821',
          '#1b202c',
          '#3c465c'
        );
        const pcLedA = isoToWorld(p.x + 0.55, p.y + 0.22, ez + 0.16);
        const pcLedB = isoToWorld(p.x + 0.55, p.y + 0.22, ez + 0.52);
        ctx.strokeStyle = ph.id === 'coding' ? '#ff6b1a' : '#38e8ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pcLedA.x, pcLedA.y);
        ctx.lineTo(pcLedB.x, pcLedB.y);
        ctx.stroke();

        // Oak standing desk on mechanical steel T-legs
        drawMechDesk(
          ctx,
          p.x,
          p.y,
          ez,
          p.w - 0.42,
          p.h,
          0.78,
          '#b38157',
          '#724e31',
          '#8a603e',
          '#d9ad82'
        );

        // Dual wide code monitors facing the coder (+x side) with live scrolling code lines!
        drawCodeMonitor(
          ctx,
          p.x + 0.22,
          p.y + 0.1,
          ez + 0.78,
          'Y',
          ph.id === 'coding' ? '#ff8a3d' : '#ffb84d',
          t,
          'code'
        );
        drawCodeMonitor(
          ctx,
          p.x + 0.22,
          p.y + Math.min(0.68, p.h - 0.84),
          ez + 0.78,
          'Y',
          '#38e8ff',
          t + 1.4,
          'code'
        );

        // Desk mat, mechanical keyboard & mouse
        drawIsoDiamond(
          ctx,
          p.x + 0.82,
          p.y + 0.28,
          ez + 0.795,
          0.78,
          p.h - 0.56,
          '#1a202c',
          '#334155',
          0.8
        );
        drawIsoBox(
          ctx,
          p.x + 0.94,
          p.y + 0.42,
          ez + 0.79,
          0.26,
          0.62,
          0.05,
          '#2d3546',
          '#161b24',
          '#1e2430',
          '#ff8a3d'
        );
        drawIsoBox(
          ctx,
          p.x + 1.02,
          p.y + p.h - 0.36,
          ez + 0.79,
          0.16,
          0.12,
          0.04,
          '#475569',
          '#1e293b',
          '#334155'
        );

        // Architect desk lamp, tech books & coffee mug
        drawDeskLamp(ctx, p.x + 0.18, p.y + p.h - 0.2, ez + 0.78, 0.34, -0.22);
        drawCoffeeMug(
          ctx,
          p.x + 1.46,
          p.y + 0.24,
          ez + 0.78,
          isFirst ? '#ff8a3d' : '#f5efe6'
        );
        drawBookStack(ctx, p.x + 1.38, p.y + p.h - 0.38, ez + 0.78, [
          '#38e8ff',
          '#ff6b1a',
        ]);
        break;
      }

      case 'cozy_qa': {
        // Multi-Device QA Lab Bench: Mechanical Steel Legs, Desktop QA Monitor, Mobile/Tablet Test Cradle, Braided Cables, Magnifying Lamp & Stool!
        drawSwivelChair(ctx, p.x + 0.26, p.y + 1.55, ez, '#1f5e5b', 'W');
        drawMechDesk(
          ctx,
          p.x + 0.42,
          p.y,
          ez,
          p.w - 0.42,
          p.h,
          0.82,
          '#b58459',
          '#704d31',
          '#8a603e',
          '#dab085'
        );

        // Desktop QA Monitor displaying live 3-checkbox pass screen
        drawCodeMonitor(
          ctx,
          p.x + 1.15,
          p.y + 0.26,
          ez + 0.82,
          'Y',
          '#34d399',
          t,
          'qa'
        );

        // Illuminated Mobile + Tablet Test Cradle with glowing mobile frame
        drawIsoBox(
          ctx,
          p.x + 1.05,
          p.y + 1.62,
          ez + 0.82,
          0.56,
          0.92,
          0.1,
          '#252c38',
          '#151922',
          '#1c212c',
          '#2dd4bf'
        );
        // Upright smartphone in cradle
        drawIsoBox(
          ctx,
          p.x + 1.24,
          p.y + 1.72,
          ez + 0.92,
          0.14,
          0.36,
          0.62,
          '#222936',
          '#0f131c',
          '#181e29',
          '#ff9447'
        );
        const phTop = isoToWorld(p.x + 1.22, p.y + 1.9, ez + 1.36);
        const phBot = isoToWorld(p.x + 1.22, p.y + 1.9, ez + 1.04);
        ctx.strokeStyle = ph.id === 'qa' ? '#34d399' : '#ffb84d';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(phTop.x, phTop.y);
        ctx.lineTo(phBot.x, phBot.y);
        ctx.stroke();
        // Compact tablet leaning beside smartphone
        drawIsoBox(
          ctx,
          p.x + 1.2,
          p.y + 2.18,
          ez + 0.92,
          0.16,
          0.46,
          0.52,
          '#222936',
          '#0f131c',
          '#181e29',
          '#38e8ff'
        );

        // Braided warm-orange USB-C diagnostic cable curving on benchtop
        const cb1 = isoToWorld(p.x + 1.2, p.y + 1.15, ez + 0.84);
        const cb2 = isoToWorld(p.x + 0.8, p.y + 1.48, ez + 0.84);
        const cb3 = isoToWorld(p.x + 1.15, p.y + 1.78, ez + 0.84);
        ctx.save();
        ctx.strokeStyle = '#ff6b1a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cb1.x, cb1.y);
        ctx.quadraticCurveTo(cb2.x, cb2.y, cb3.x, cb3.y);
        ctx.stroke();
        ctx.restore();

        // Inspection desk lamp & clipboard + mug
        drawDeskLamp(ctx, p.x + 1.72, p.y + 2.74, ez + 0.82, -0.35, -0.3);
        drawCoffeeMug(ctx, p.x + 0.72, p.y + 2.66, ez + 0.82, '#2dd4bf');
        break;
      }

      case 'cozy_test': {
        // Industrial-Oak Acoustic Server & Automated Test Rack: Steel Mesh Door, Glowing Blades, Patch Cables, Spinning Top Fan!
        drawIsoBox(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          p.h,
          2.02,
          '#2a313e',
          '#4d3523',
          '#63452d',
          '#1c212b'
        );
        // Dark gunmetal perforated mesh front panel (south face)
        const m1 = isoToWorld(p.x + 0.16, p.y + p.h + 0.01, ez + 0.16);
        const m2 = isoToWorld(p.x + p.w - 0.16, p.y + p.h + 0.01, ez + 0.16);
        const m3 = isoToWorld(p.x + p.w - 0.16, p.y + p.h + 0.01, ez + 1.84);
        const m4 = isoToWorld(p.x + 0.16, p.y + p.h + 0.01, ez + 1.84);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(m1.x, m1.y);
        ctx.lineTo(m2.x, m2.y);
        ctx.lineTo(m3.x, m3.y);
        ctx.lineTo(m4.x, m4.y);
        ctx.closePath();
        ctx.fillStyle = '#141821';
        ctx.fill();
        ctx.strokeStyle = '#384152';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // 5 Illuminated Server Blade Units + Blinking Status LEDs
        for (let r = 0; r < 5; r++) {
          const rz = ez + 0.3 + r * 0.31;
          const bL = isoToWorld(p.x + 0.24, p.y + p.h + 0.02, rz);
          const bR = isoToWorld(p.x + p.w - 0.24, p.y + p.h + 0.02, rz);
          ctx.strokeStyle = '#252c3b';
          ctx.lineWidth = 4.2;
          ctx.beginPath();
          ctx.moveTo(bL.x, bL.y);
          ctx.lineTo(bR.x, bR.y);
          ctx.stroke();
          const blink = Math.sin(t * 7 + r * 1.9) > -0.25;
          const ledCol =
            ph.id === 'test' ? '#34d399' : blink ? '#ff8a3d' : '#38e8ff';
          ctx.fillStyle = ledCol;
          ctx.fillRect(bL.x + 4, bL.y - 1.5, 6, 2.8);
          ctx.fillStyle = blink ? '#34d399' : '#475569';
          ctx.fillRect(bL.x + 14, bL.y - 1.5, 3.5, 2.8);
        }

        // Top spinning industrial exhaust cooling fan
        const fanC = isoToWorld(p.x + p.w * 0.5, p.y + p.h * 0.5, ez + 2.04);
        ctx.beginPath();
        ctx.ellipse(fanC.x, fanC.y, 14, 7, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#12161e';
        ctx.fill();
        ctx.strokeStyle = '#ff8a3d';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        for (let f = 0; f < 4; f++) {
          const fa = t * 5.2 + Math.PI * 0.5 * f;
          ctx.beginPath();
          ctx.moveTo(fanC.x, fanC.y);
          ctx.lineTo(fanC.x + Math.cos(fa) * 11, fanC.y + Math.sin(fa) * 5.2);
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.restore();
        break;
      }

      case 'cozy_pack': {
        // Release Packaging & Parcel Dispatch Bench: Heavy Steel Frame, Stacked Flat Cartons Underneath, Roller Rails & Hero Sealed workspace Crate!
        drawMechDesk(
          ctx,
          p.x,
          p.y,
          ez,
          p.w,
          p.h,
          0.76,
          '#bd8e65',
          '#7a573a',
          '#946b49',
          '#e3be9c'
        );
        // Stacked flat shipping cartons on lower storage shelf
        drawIsoBox(
          ctx,
          p.x + 0.24,
          p.y + 0.25,
          ez + 0.2,
          1.35,
          0.9,
          0.24,
          '#c49a6c',
          '#8c6640',
          '#a67d53',
          '#5c4028'
        );
        // Metallic conveyor roller bars along front bench bay
        for (let i = 0; i < 4; i++) {
          const ra = isoToWorld(p.x + 0.22, p.y + 0.22 + i * 0.34, ez + 0.78);
          const rb = isoToWorld(
            p.x + p.w - 0.22,
            p.y + 0.22 + i * 0.34,
            ez + 0.78
          );
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 2.1;
          ctx.beginPath();
          ctx.moveTo(ra.x, ra.y);
          ctx.lineTo(rb.x, rb.y);
          ctx.stroke();
        }
        // Tape dispenser & hex barcode scanner tool
        drawIsoBox(
          ctx,
          p.x + 0.25,
          p.y + 1.95,
          ez + 0.76,
          0.32,
          0.38,
          0.24,
          '#ff6b1a',
          '#b8420c',
          '#d95414'
        );
        // Hero sealed HiveDeck workspace Release Parcel Crate with honeycomb strap!
        drawIsoBox(
          ctx,
          p.x + 0.62,
          p.y + 0.95,
          ez + 0.78,
          0.96,
          0.96,
          0.82,
          '#e2a66d',
          '#a66d3b',
          '#c2844e',
          '#ff8a3d'
        );
        // Molten orange packing tape & glowing release seal across crate top
        drawIsoDiamond(
          ctx,
          p.x + 0.96,
          p.y + 0.95,
          ez + 1.61,
          0.28,
          0.96,
          '#ff6b1a',
          '#ffd08a',
          0.8
        );
        drawIsoDiamond(
          ctx,
          p.x + 0.62,
          p.y + 1.29,
          ez + 1.61,
          0.96,
          0.28,
          '#ff6b1a',
          '#ffd08a',
          0.8
        );
        break;
      }

      case 'cozy_plant': {
        // 4 Distinct Lush Botanical Species varied deterministically by position!
        const variant = Math.abs(Math.round(p.x * 3 + p.y * 5)) % 4;
        const cx = p.x + 0.45,
          cy = p.y + 0.45;
        const sway = Math.sin(t * 1.7 + p.x * 1.3 + p.y) * 2.2;

        if (variant === 0) {
          // Broad-Leaf Monstera in Terracotta Pot on Black Iron Tripod Stand
          drawIsoBox(
            ctx,
            cx - 0.22,
            cy - 0.22,
            ez,
            0.44,
            0.44,
            0.14,
            '#1e242e',
            '#141820',
            '#191e27'
          );
          drawIsoCylinder(
            ctx,
            cx,
            cy,
            ez + 0.12,
            0.32,
            0.46,
            '#c26d4a',
            '#8c472b',
            '#e08e6d'
          );
          const tp = isoToWorld(cx, cy, ez + 0.95);
          ctx.save();
          [
            [-12, -5, 11, 7, -0.35, '#256c44'],
            [11, -6, 10, 6.5, 0.4, '#36945f'],
            [0, -15, 12, 7.5, 0.1, '#43ad72'],
            [-5, 3, 9, 5.5, -0.2, '#1f5c3a'],
            [6, 2, 8.5, 5.5, 0.35, '#2f8252'],
          ].forEach(([ox, oy, rx, ry, rot, col]) => {
            ctx.beginPath();
            ctx.ellipse(
              tp.x + ox + sway * 0.55,
              tp.y + oy,
              rx,
              ry,
              rot,
              0,
              Math.PI * 2
            );
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = 'rgba(180,245,200,0.22)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          });
          ctx.restore();
        } else if (variant === 1) {
          // Tall Sculpted Fiddle-Leaf Fig (Bàng Singapore) with woody trunk & layered glossy canopy
          drawIsoCylinder(
            ctx,
            cx,
            cy,
            ez,
            0.34,
            0.52,
            '#343c4c',
            '#1e2430',
            '#d98a44'
          );
          const stemB = isoToWorld(cx, cy, ez + 0.48);
          const stemT = isoToWorld(cx, cy, ez + 1.55);
          ctx.save();
          ctx.strokeStyle = '#6b472e';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(stemB.x, stemB.y);
          ctx.lineTo(stemT.x + sway * 0.4, stemT.y);
          ctx.stroke();
          [
            [-10, 6, 9, '#236640'],
            [10, 4, 8.5, '#2e7d50'],
            [-7, -5, 10, '#389660'],
            [8, -7, 9.5, '#42ab6e'],
            [0, -14, 10.5, '#4ec07d'],
          ].forEach(([ox, oy, r, col]) => {
            ctx.beginPath();
            ctx.ellipse(
              stemT.x + ox + sway * 0.65,
              stemT.y + oy,
              r,
              r * 0.72,
              ox * 0.03,
              0,
              Math.PI * 2
            );
            ctx.fillStyle = col;
            ctx.fill();
          });
          ctx.restore();
        } else if (variant === 2) {
          // Architectural Striped Snake Plant (Lưỡi Hổ) in Matte Charcoal & Brass Planter
          drawIsoCylinder(
            ctx,
            cx,
            cy,
            ez,
            0.32,
            0.48,
            '#282f3c',
            '#181d26',
            '#ffb84d'
          );
          const base = isoToWorld(cx, cy, ez + 0.46);
          ctx.save();
          [
            [-8, -28, '#2f8252'],
            [-3, -36, '#43ad72'],
            [3, -33, '#256b44'],
            [8, -25, '#399662'],
            [0, -29, '#62c98d'],
          ].forEach(([ox, h, col], i) => {
            ctx.beginPath();
            ctx.moveTo(base.x + ox - 3.2, base.y);
            ctx.quadraticCurveTo(
              base.x + ox + sway * 0.4,
              base.y + h * 0.5,
              base.x + ox + sway * 0.7,
              base.y + h
            );
            ctx.quadraticCurveTo(
              base.x + ox + 3.2 + sway * 0.3,
              base.y + h * 0.5,
              base.x + ox + 3.2,
              base.y
            );
            ctx.closePath();
            ctx.fillStyle = col;
            ctx.fill();
            ctx.strokeStyle = '#d9f99d';
            ctx.lineWidth = 0.6;
            ctx.stroke();
          });
          ctx.restore();
        } else {
          // Lush Cascading Pothos (Trầu Bà) spilling trailing vines down a ribbed ceramic pot
          drawIsoCylinder(
            ctx,
            cx,
            cy,
            ez,
            0.34,
            0.54,
            '#d99166',
            '#9e5c38',
            '#f2b891'
          );
          const tp = isoToWorld(cx, cy, ez + 0.64);
          ctx.save();
          [
            [-9, -6, 8.5, '#2d7a4f'],
            [8, -5, 8, '#3a9964'],
            [0, -10, 9.5, '#46b576'],
          ].forEach(([ox, oy, rad, col]) => {
            ctx.beginPath();
            ctx.arc(tp.x + ox + sway * 0.4, tp.y + oy, rad, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.fill();
          });
          // Trailing vine strands draping down the ceramic pot
          [-8, 0, 8].forEach((sx, si) => {
            for (let k = 0; k < 5; k++) {
              const sw = Math.sin(t * 2 + si + k * 0.7) * 1.4;
              ctx.fillStyle = k % 2 === 0 ? '#46b576' : '#2b784c';
              ctx.beginPath();
              ctx.ellipse(
                tp.x + sx + sw,
                tp.y + 3 + k * 4.5,
                3.6,
                2.2,
                si * 0.3,
                0,
                Math.PI * 2
              );
              ctx.fill();
            }
          });
          ctx.restore();
        }
        break;
      }

      /* --- LAYOUT C: ADVANCED AI LAB HOLOGRAPHIC PODS --- */
    }
  }

  /* ============================================================
     11. EXPRESSIVE ARTICULATED HIVEBOTS (Walk, Turning, Eyes & Props!)
  ============================================================ */
  function drawHiveBot(ctx, b, ph, t) {
    const isMoving = b.path.length > 0 && !b.arrived;
    const isCarryingWalk = b.action === 'carrying' && isMoving;
    const bob = isMoving
      ? Math.abs(Math.sin(b.walkCycle)) * 0.16
      : Math.sin(t * 2.8 + b.idleSeed) * 0.04;
    const jump =
      b.action === 'celebrating'
        ? Math.abs(Math.sin(t * 7.2 + b.idleSeed)) * 0.36
        : 0;
    const zBase = b.z + bob + jump;

    const footPos = isoToWorld(b.x, b.y, b.z + 0.03);
    const bodyPos = isoToWorld(b.x, b.y, zBase);

    // Record screen hitbox for clicking!
    const sp = worldToScreen(bodyPos.x, bodyPos.y - 26);
    const hitW = 48 * cam.zoom;
    const hitH = 68 * cam.zoom;
    state.screenHitBoxes.push({
      botId: b.id,
      x: sp.x - hitW * 0.5,
      y: sp.y - hitH * 0.5,
      w: hitW,
      h: hitH,
    });

    const isSelected = state.selectedBotId === b.id;
    const isHovered = state.hoverBotId === b.id;

    // Ground Contact Shadow & Selection Ring
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(footPos.x, footPos.y, 15.5, 7.6, 0, 0, Math.PI * 2);
    ctx.fillStyle = b.holo ? 'rgba(56, 232, 255, 0.25)' : 'rgba(0, 0, 0, 0.46)';
    ctx.fill();

    if (isSelected || isHovered || b.hero) {
      ctx.beginPath();
      ctx.ellipse(
        footPos.x,
        footPos.y,
        isSelected ? 21 : 17.5,
        isSelected ? 10.5 : 8.6,
        0,
        0,
        Math.PI * 2
      );
      ctx.strokeStyle = isSelected
        ? '#ff6b1a'
        : isHovered
          ? '#ffb84d'
          : 'rgba(255,107,26,0.38)';
      ctx.lineWidth = isSelected ? 2.4 : 1.3;
      ctx.stroke();
    }

    // Hologram projection cone when Captain is in Hologram Review/Endorse/Wait mode
    if (b.holo) {
      const holoG = ctx.createLinearGradient(
        footPos.x,
        footPos.y,
        footPos.x,
        bodyPos.y - 56
      );
      holoG.addColorStop(0, b.holoTint);
      holoG.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = holoG;
      ctx.beginPath();
      ctx.moveTo(footPos.x - 14, footPos.y);
      ctx.lineTo(footPos.x + 14, footPos.y);
      ctx.lineTo(bodyPos.x + 26, bodyPos.y - 58);
      ctx.lineTo(bodyPos.x - 26, bodyPos.y - 58);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.86 + Math.sin(t * 28) * 0.08;
    }

    // 3/4 Isometric Turning Orientation (faceX: -1 left..+1 right, faceY: -1 away..+1 toward camera)
    const dirVec = isoToWorld(Math.cos(b.facing), Math.sin(b.facing), 0);
    const faceX = Math.max(-1, Math.min(1, dirVec.x / 28));
    const faceY = Math.max(-1, Math.min(1, dirVec.y / 14));
    const facingAway = faceY < -0.45;
    const walkLean = isMoving ? faceX * 2.2 : 0;
    const bx = bodyPos.x;
    const by = bodyPos.y;

    // 1. ARTICULATED 2-SEGMENT LEGS & ROUNDED BOOTS
    const stride = isMoving ? Math.sin(b.walkCycle) : 0;
    const lLift = isMoving ? Math.max(0, Math.cos(b.walkCycle)) * 4.2 : 0;
    const rLift = isMoving ? Math.max(0, -Math.cos(b.walkCycle)) * 4.2 : 0;
    const hipY = by - 9;
    const lHipX = bx - 5;
    const rHipX = bx + 5;
    const lFootX =
      lHipX + stride * 5.2 * (Math.abs(faceX) > 0.25 ? Math.sign(faceX) : 1);
    const rFootX =
      rHipX - stride * 5.2 * (Math.abs(faceX) > 0.25 ? Math.sign(faceX) : 1);
    const lFootY = by - 2.2 - lLift;
    const rFootY = by - 2.2 - rLift;
    const lKneeX = (lHipX + lFootX) * 0.5 + faceX * 1.8;
    const lKneeY = (hipY + lFootY) * 0.5 - (lLift > 0.5 ? 1.5 : 0);
    const rKneeX = (rHipX + rFootX) * 0.5 + faceX * 1.8;
    const rKneeY = (hipY + rFootY) * 0.5 - (rLift > 0.5 ? 1.5 : 0);

    // Draw articulated leg struts
    ctx.strokeStyle = b.holo ? '#ffffff' : '#334155';
    ctx.lineWidth = 3.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lHipX, hipY);
    ctx.lineTo(lKneeX, lKneeY);
    ctx.lineTo(lFootX, lFootY);
    ctx.moveTo(rHipX, hipY);
    ctx.lineTo(rKneeX, rKneeY);
    ctx.lineTo(rFootX, rFootY);
    ctx.stroke();

    // Rounded mechanical boots with subtle trim toe cap
    ctx.fillStyle = b.holo ? b.holoTint : '#141821';
    ctx.beginPath();
    ctx.ellipse(lFootX + faceX * 1.2, lFootY, 4.4, 2.7, 0, 0, Math.PI * 2);
    ctx.ellipse(rFootX + faceX * 1.2, rFootY, 4.4, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
    if (!b.holo) {
      ctx.fillStyle = b.trim;
      ctx.fillRect(lFootX - 1.5, lFootY - 1.8, 3, 1.2);
      ctx.fillRect(rFootX - 1.5, rFootY - 1.8, 3, 1.2);
    }

    // 2. DIMENSIONAL TORSO CHASSIS + ROLE SILHOUETTE ACCENTS
    const bodyW = b.commander ? 24 : b.hero ? 22 : 20;
    const bodyH = b.commander ? 23 : 20;
    const torsoX = bx + walkLean * 0.5;
    const torsoTop = by - 8 - bodyH;

    // Subtle Commander rear cloak/fin when facing forward
    if (b.commander && !facingAway) {
      ctx.fillStyle = b.holo ? 'rgba(255,255,255,0.22)' : '#151923';
      ctx.beginPath();
      ctx.moveTo(torsoX - 11, torsoTop + 3);
      ctx.lineTo(torsoX + 11, torsoTop + 3);
      ctx.lineTo(torsoX + 14, by - 5);
      ctx.lineTo(torsoX - 14, by - 5);
      ctx.closePath();
      ctx.fill();
    }

    roundRectPath(ctx, torsoX - bodyW * 0.5, torsoTop, bodyW, bodyH, 8);
    ctx.fillStyle = b.holo ? b.holoTint : b.body;
    ctx.fill();
    ctx.strokeStyle = b.holo ? '#ffffff' : b.trim;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Subtle specular highlight on upper chassis shoulder
    if (!b.holo) {
      ctx.fillStyle = 'rgba(255,255,255,0.09)';
      roundRectPath(
        ctx,
        torsoX - bodyW * 0.42,
        torsoTop + 2,
        bodyW * 0.84,
        5,
        3
      );
      ctx.fill();
    }

    // Distinct role shoulder/torso accents
    if (!b.holo) {
      if (b.id === 'pack') {
        // Forge-04 sturdy industrial amber shoulder pauldrons
        roundRectPath(
          ctx,
          torsoX - bodyW * 0.5 - 2.5,
          torsoTop + 1,
          5.5,
          7,
          2.5
        );
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
        roundRectPath(ctx, torsoX + bodyW * 0.5 - 3, torsoTop + 1, 5.5, 7, 2.5);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
      } else if (b.commander) {
        // Captain golden epaulettes
        ctx.fillStyle = '#ffb84d';
        ctx.fillRect(torsoX - bodyW * 0.5, torsoTop + 2, 5, 2.5);
        ctx.fillRect(torsoX + bodyW * 0.5 - 5, torsoTop + 2, 5, 2.5);
      } else if (b.hero) {
        // Honey-01 sleek utility belt stripe
        ctx.fillStyle = '#141821';
        ctx.fillRect(
          torsoX - bodyW * 0.46,
          torsoTop + bodyH - 5.5,
          bodyW * 0.92,
          3
        );
        ctx.fillStyle = '#ffb84d';
        ctx.fillRect(torsoX - 2.5 + faceX * 2, torsoTop + bodyH - 5.5, 5, 3);
      }
    }

    if (facingAway) {
      // Back-of-chassis battery pack & glowing honeycomb thermal vent when turned away!
      roundRectPath(ctx, torsoX - 6.5, torsoTop + 4, 13, 12, 3);
      ctx.fillStyle = b.holo ? 'rgba(255,255,255,0.35)' : '#141821';
      ctx.fill();
      ctx.strokeStyle = b.trim;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = b.visor;
      ctx.fillRect(torsoX - 3.5, torsoTop + 7, 7, 2);
      ctx.fillRect(torsoX - 3.5, torsoTop + 11, 5, 2);
    } else {
      // Front Glowing Honeycomb Chest Emblem
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const hx = torsoX + faceX * 2.4 + Math.cos(a) * 4.3;
        const hy = torsoTop + 10.5 + Math.sin(a) * 4.3;
        if (i === 0) ctx.moveTo(hx, hy);
        else ctx.lineTo(hx, hy);
      }
      ctx.closePath();
      ctx.fillStyle = b.holo ? '#ffffff' : b.trim;
      ctx.fill();
    }

    // 3. ARTICULATED NECK, HEAD & EXPRESSIVE VISOR EYES
    const headTilt =
      b.action === 'waiting'
        ? Math.sin(t * 1.4 + b.idleSeed) * 0.09
        : b.action === 'gesturing'
          ? Math.sin(t * 4.2 + b.idleSeed) * 0.06
          : 0;
    const headNod =
      b.action === 'gesturing' || b.action === 'reading'
        ? Math.sin(t * 3.8 + b.idleSeed) * 1.2
        : 0;
    const headCx = torsoX + walkLean * 0.5;
    const headY = torsoTop - 16 + headNod;

    ctx.save();
    ctx.translate(headCx, headY + 9);
    ctx.rotate(headTilt);

    // Head shell
    roundRectPath(ctx, -12.5, -9, 25, 17.5, 7.2);
    ctx.fillStyle = b.holo ? b.holoTint : '#1d2230';
    ctx.fill();
    ctx.strokeStyle = b.holo ? '#ffffff' : b.trim;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Role head details (QA twin optic ear pods / Forge safety stripe / Pixel studio fin)
    if (!b.holo) {
      if (b.id === 'qa') {
        ctx.fillStyle = '#2dd4bf';
        ctx.fillRect(-14.5, -3, 2.5, 6.5);
        ctx.fillRect(12, -3, 2.5, 6.5);
      } else if (b.id === 'pack') {
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(-3.5, -9, 7, 3.2);
      } else if (b.id === 'design') {
        ctx.beginPath();
        ctx.moveTo(-7, -9);
        ctx.lineTo(8, -12);
        ctx.lineTo(10, -8.5);
        ctx.closePath();
        ctx.fillStyle = '#ff8552';
        ctx.fill();
      }
    }

    if (!facingAway) {
      // Glossy dark visor screen shifted gently by horizontal turn
      const vx = -9.2 + faceX * 2.8;
      roundRectPath(ctx, vx, -5.4, 18.4, 10.4, 4.2);
      ctx.fillStyle = '#080b12';
      ctx.fill();

      // Dynamic pupil gaze offset (scans code/book/stylus or glances around when idle)
      let gazeX = 0,
        gazeY = 0;
      if (b.action === 'reading') {
        gazeX = Math.sin(t * 3.2 + b.idleSeed) * 1.5;
        gazeY = 1.2;
      } else if (b.action === 'typing') {
        gazeX = Math.sin(t * 7.5 + b.idleSeed) * 1.2;
        gazeY = 0.6;
      } else if (b.action === 'drawing') {
        gazeX = Math.cos(t * 5.2) * 1.6;
        gazeY = 1.0;
      } else if (b.action === 'waiting') {
        gazeX = Math.sin(t * 1.1 + b.idleSeed) * 1.8;
        gazeY = Math.cos(t * 0.9 + b.idleSeed) * 0.6;
      }

      const blinking = b.blinkTimer < 0;
      const eyeCol = b.holo
        ? '#ffffff'
        : ph.id === 'review_changes' && b.id === 'captain'
          ? '#fb7185'
          : b.visor;
      ctx.fillStyle = eyeCol;
      ctx.strokeStyle = eyeCol;
      ctx.lineWidth = 1.75;
      ctx.lineCap = 'round';
      const exL = -3.6 + faceX * 3.4 + gazeX;
      const exR = 3.6 + faceX * 3.4 + gazeX;
      const ey = -0.2 + gazeY;

      if (b.action === 'celebrating') {
        // Joyful ^ ^ eyes + warm cheek glow
        [exL, exR].forEach((ex) => {
          ctx.beginPath();
          ctx.moveTo(ex - 2.6, ey + 1.3);
          ctx.lineTo(ex, ey - 2.2);
          ctx.lineTo(ex + 2.6, ey + 1.3);
          ctx.stroke();
        });
        ctx.fillStyle = 'rgba(255, 138, 61, 0.55)';
        ctx.beginPath();
        ctx.arc(exL - 2.6, ey + 2.6, 1.4, 0, Math.PI * 2);
        ctx.arc(exR + 2.6, ey + 2.6, 1.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (blinking) {
        ctx.fillRect(exL - 2.5, ey, 5, 1.4);
        ctx.fillRect(exR - 2.5, ey, 5, 1.4);
      } else if (b.action === 'inspecting') {
        // QA precision reticle right eye + focused left eye
        ctx.beginPath();
        ctx.arc(exL, ey, 2.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(exR, ey, 2.7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(exR, ey, 1.1, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.action === 'typing' || b.action === 'drawing') {
        // Concentrated narrowed bright ovals with lively highlight dot
        ctx.beginPath();
        ctx.ellipse(exL, ey, 2.2, 2.7, 0, 0, Math.PI * 2);
        ctx.ellipse(exR, ey, 2.2, 2.7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(exL - 0.6, ey - 0.9, 0.75, 0, Math.PI * 2);
        ctx.arc(exR - 0.6, ey - 0.9, 0.75, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.action === 'gesturing') {
        // Warm friendly curved smile-eyes
        ctx.beginPath();
        ctx.arc(exL, ey + 0.6, 2.3, Math.PI, 0);
        ctx.arc(exR, ey + 0.6, 2.3, Math.PI, 0);
        ctx.fill();
      } else {
        // Expressive round glowing eyes with tiny white specular catchlight
        ctx.beginPath();
        ctx.arc(exL, ey, 2.3, 0, Math.PI * 2);
        ctx.arc(exR, ey, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(exL - 0.6, ey - 0.7, 0.7, 0, Math.PI * 2);
        ctx.arc(exR - 0.6, ey - 0.7, 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Rear head trim band when facing away
      ctx.fillStyle = b.trim;
      ctx.fillRect(-7, -2, 14, 2.2);
    }

    // Antennae / Hero V-Crest / Commander Hexagonal Halo Crown
    ctx.strokeStyle = b.trim;
    ctx.lineWidth = 1.8;
    if (b.hero) {
      ctx.beginPath();
      ctx.moveTo(-4, -9);
      ctx.lineTo(-8.5, -16);
      ctx.moveTo(4, -9);
      ctx.lineTo(8.5, -16);
      ctx.stroke();
      ctx.fillStyle = '#ffb84d';
      ctx.beginPath();
      ctx.arc(-8.5, -16, 2.3, 0, Math.PI * 2);
      ctx.arc(8.5, -16, 2.3, 0, Math.PI * 2);
      ctx.fill();
    } else if (b.commander) {
      ctx.beginPath();
      ctx.ellipse(0, -14, 11.5, 3.8, 0, 0, Math.PI * 2);
      ctx.strokeStyle = b.holo ? '#ffffff' : '#ffb84d';
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(0, -15);
      ctx.stroke();
      ctx.fillStyle = b.visor;
      ctx.beginPath();
      ctx.arc(0, -15.5, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 4. ARTICULATED 2-SEGMENT ARMS (Shoulder -> Elbow -> Hand) & RICH PROP INTERACTIONS!
    const lShX = torsoX - bodyW * 0.48;
    const rShX = torsoX + bodyW * 0.48;
    const shY = torsoTop + 5;

    let lHandX = lShX - 4.5,
      lHandY = shY + 10;
    let rHandX = rShX + 4.5,
      rHandY = shY + 10;
    let lElbowBias = -3.5,
      rElbowBias = 3.5;

    // Thoughtful idle / social wave phase for waiting bots
    const coffee =
      b.action === 'waiting' && b.targetStation === 'lounge' && !isMoving;
    const idleWave =
      b.action === 'waiting' &&
      b.socialTarget &&
      Math.sin(t * 1.2 + b.idleSeed) > 0.42;
    const idlePonder =
      b.action === 'waiting' &&
      !idleWave &&
      Math.sin(t * 0.8 + b.idleSeed) > -0.15;

    if (isCarryingWalk || (!isMoving && b.action === 'carrying')) {
      // Holding workspace parcel box firmly in both arms (both while marching and standing!)
      const carryBob = isMoving
        ? Math.sin(b.walkCycle * 2) * 1.6
        : Math.sin(t * 2.5) * 0.8;
      lHandX = torsoX - 8 + faceX * 6.5;
      rHandX = torsoX + 8 + faceX * 6.5;
      lHandY = shY + 4 + carryBob;
      rHandY = shY + 4 + carryBob;
    } else if (isMoving) {
      // Natural opposing elbow-bent walk arm swing
      lHandX = lShX - 3.5 - stride * 4.5;
      rHandX = rShX + 3.5 + stride * 4.5;
      lHandY = shY + 9 + stride * 4.5;
      rHandY = shY + 9 - stride * 4.5;
    } else if (b.action === 'typing') {
      // Rapid alternating keyboard typing hands reaching forward toward workstation
      lHandX = torsoX + faceX * 8 - 5.2;
      rHandX = torsoX + faceX * 8 + 5.2;
      lHandY = shY + 7.5 + Math.sin(t * 24 + b.idleSeed) * 2.8;
      rHandY = shY + 7.5 + Math.cos(t * 24 + b.idleSeed) * 2.8;
    } else if (b.action === 'drawing') {
      // Left hand holds tilted glowing sketchbook; right hand sweeps stylus smoothly across it!
      lHandX = torsoX - 8.5 + faceX * 4;
      lHandY = shY + 6;
      rHandX = torsoX + 2 + faceX * 4 + Math.cos(t * 5.2) * 5.2;
      rHandY = shY + 3 + Math.sin(t * 7.8) * 3.8;
    } else if (b.action === 'reading') {
      // Holding open hardcover book with periodic page-turn gesture on right hand!
      const turnPulse =
        Math.max(0, Math.sin(t * 2.2 + b.idleSeed) - 0.55) / 0.45;
      lHandX = torsoX - 7.5 + faceX * 5.5;
      lHandY = shY + 6.5;
      rHandX = torsoX + 7.5 + faceX * 5.5 - turnPulse * 9.5;
      rHandY = shY + 6.5 - Math.sin(turnPulse * Math.PI) * 6.5;
    } else if (b.action === 'inspecting') {
      // Left hand holds live QA smartphone/tablet; right hand scans/taps with diagnostic tool!
      lHandX = torsoX - 8 + faceX * 5;
      lHandY = shY + 6;
      rHandX = torsoX + 6 + faceX * 5 + Math.sin(t * 4.2) * 3.2;
      rHandY = shY + 3.5 + Math.cos(t * 4.2) * 3.2;
    } else if (b.action === 'gesturing') {
      // Expressive conversational & presentation gestures
      lHandX = lShX - 5 + Math.sin(t * 3.4 + b.idleSeed) * 2.5;
      lHandY = shY + 5 + Math.cos(t * 3.8) * 3.5;
      rHandX = rShX + 6.5 + Math.cos(t * 4.2) * 3;
      rHandY = shY - 2 + Math.sin(t * 5.2) * 4.5;
    } else if (b.action === 'celebrating') {
      // Enthusiastic double arm cheer!
      lHandX = lShX - 6 + Math.sin(t * 10) * 2.5;
      lHandY = shY - 12 + Math.sin(t * 10) * 3.5;
      rHandX = rShX + 6 - Math.cos(t * 10) * 2.5;
      rHandY = shY - 12 + Math.cos(t * 10) * 3.5;
    } else if (b.action === 'waiting') {
      if (coffee) {
        const lift = Math.max(0, Math.sin(t * 0.92 + b.idleSeed)) ** 3;
        rHandX = torsoX + 10 - 6 * lift + faceX * 3;
        rHandY = shY + 8 - 13 * lift;
      } else if (idleWave) {
        // Friendly social wave toward nearby teammate!
        lHandX = lShX - 3.5;
        lHandY = shY + 10;
        rHandX = rShX + 7 + Math.sin(t * 10) * 3.5;
        rHandY = shY - 7 + Math.cos(t * 10) * 2;
      } else if (idlePonder) {
        // Thoughtful chin-rest idle pose
        lHandX = torsoX - 4;
        lHandY = shY + 9;
        rHandX = torsoX + 4 + faceX * 2;
        rHandY = torsoTop - 1.5;
      } else {
        // Relaxed arms akimbo / gentle breathing sway
        lHandX = lShX - 3.5;
        lHandY = shY + 9.5 + Math.sin(t * 2.2) * 1.2;
        rHandX = rShX + 3.5;
        rHandY = shY + 9.5 - Math.sin(t * 2.2) * 1.2;
      }
    }

    // Compute elbows cleanly for 2-segment articulated arms
    const lElX = (lShX + lHandX) * 0.5 + lElbowBias;
    const lElY = (shY + lHandY) * 0.5 + 2.5;
    const rElX = (rShX + rHandX) * 0.5 + rElbowBias;
    const rElY = (shY + rHandY) * 0.5 + 2.5;

    // Draw articulated 2-segment arms + elbow joints
    ctx.strokeStyle = b.holo ? '#ffffff' : '#64748b';
    ctx.lineWidth = 2.9;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lShX, shY);
    ctx.lineTo(lElX, lElY);
    ctx.lineTo(lHandX, lHandY);
    ctx.moveTo(rShX, shY);
    ctx.lineTo(rElX, rElY);
    ctx.lineTo(rHandX, rHandY);
    ctx.stroke();

    if (!b.holo) {
      ctx.fillStyle = '#1e2430';
      ctx.beginPath();
      ctx.arc(lElX, lElY, 2.0, 0, Math.PI * 2);
      ctx.arc(rElX, rElY, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw articulated hands/cuffs
    ctx.fillStyle = b.holo ? '#ffffff' : b.trim;
    ctx.beginPath();
    ctx.arc(lHandX, lHandY, 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(rHandX, rHandY, 3.4, 0, Math.PI * 2);
    ctx.fill();

    // 5. DETAILED INTERACTIVE PROPS IN HANDS!
    if (b.action === 'carrying') {
      // Detailed kraft & molten-orange sealed workspace release parcel crate (visible while walking & standing!)
      const cx = (lHandX + rHandX) * 0.5;
      const cy = (lHandY + rHandY) * 0.5 - 6;
      // Box body
      roundRectPath(ctx, cx - 10, cy - 8, 20, 16, 2.8);
      ctx.fillStyle = '#d99a62';
      ctx.fill();
      ctx.strokeStyle = '#ff6b1a';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      // Molten orange packing tape cross & honeycomb seal badge
      ctx.fillStyle = '#ff6b1a';
      ctx.fillRect(cx - 2.2, cy - 8, 4.4, 16);
      ctx.fillRect(cx - 10, cy - 1.8, 20, 3.6);
      ctx.fillStyle = '#fff1d0';
      ctx.beginPath();
      ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (!isMoving) {
      if (coffee) {
        ctx.save();
        ctx.translate(rHandX, rHandY - 3);
        ctx.strokeStyle = '#fff0c5';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(3, 0, 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#ffcf8c';
        ctx.fillRect(-3, -3, 6, 6);
        ctx.fillStyle = '#512f24';
        ctx.fillRect(-2, -3, 4, 1.5);
        ctx.strokeStyle = '#fff6d680';
        ctx.beginPath();
        ctx.moveTo(0, -5);
        ctx.quadraticCurveTo(Math.sin(t * 4) * 3, -7, 0, -10);
        ctx.stroke();
        ctx.restore();
      } else if (b.action === 'reading') {
        // Opening & turning pages of a real hardcover technical manual!
        const cx = torsoX + faceX * 5.5;
        const cy = shY + 5;
        const turnPulse =
          Math.max(0, Math.sin(t * 2.2 + b.idleSeed) - 0.55) / 0.45;
        // Book cover (warm leather/orange spine)
        ctx.fillStyle = '#b8420c';
        ctx.beginPath();
        ctx.moveTo(cx - 10, cy - 4);
        ctx.lineTo(cx, cy - 2);
        ctx.lineTo(cx + 10, cy - 4);
        ctx.lineTo(cx + 10, cy + 5);
        ctx.lineTo(cx, cy + 7);
        ctx.lineTo(cx - 10, cy + 5);
        ctx.closePath();
        ctx.fill();
        // Cream open pages
        ctx.fillStyle = '#fff8eb';
        ctx.beginPath();
        ctx.moveTo(cx - 8.5, cy - 3.2);
        ctx.lineTo(cx, cy - 1.5);
        ctx.lineTo(cx + 8.5, cy - 3.2);
        ctx.lineTo(cx + 8.5, cy + 3.8);
        ctx.lineTo(cx, cy + 5.5);
        ctx.lineTo(cx - 8.5, cy + 3.8);
        ctx.closePath();
        ctx.fill();
        // Book spine crease & miniature lines
        ctx.strokeStyle = '#c49a6c';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 1.5);
        ctx.lineTo(cx, cy + 5.5);
        ctx.stroke();
        // Animated turning page leaf arching across spine!
        if (turnPulse > 0.05) {
          const leafX = cx + (1 - turnPulse * 2) * 7.5;
          const leafY = cy - 4 - Math.sin(turnPulse * Math.PI) * 5;
          ctx.fillStyle = '#fffdf7';
          ctx.strokeStyle = '#e5cba8';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(cx, cy - 1.5);
          ctx.lineTo(leafX, leafY);
          ctx.lineTo(leafX, leafY + 6);
          ctx.lineTo(cx, cy + 5.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      } else if (b.action === 'drawing') {
        // Tilted glowing UI sketchpad in left hand + fine glowing orange stylus in right hand!
        const padX = lHandX + 5;
        const padY = lHandY - 2;
        ctx.save();
        ctx.translate(padX, padY);
        ctx.rotate(-0.18);
        roundRectPath(ctx, -8, -6.5, 16, 12, 2.2);
        ctx.fillStyle = '#141925';
        ctx.fill();
        ctx.strokeStyle = '#ff8a3d';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // Miniature wireframe stroke on pad
        ctx.strokeStyle = '#ffb84d';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-5, -2.5);
        ctx.lineTo(4, -2.5);
        ctx.moveTo(-5, 1);
        ctx.lineTo(2, 1);
        ctx.stroke();
        ctx.restore();
        // Stylus pen held in right hand + glowing tip spark
        ctx.strokeStyle = '#ffe2b0';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(rHandX + 4, rHandY - 5);
        ctx.lineTo(rHandX - 3, rHandY + 1);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255, 148, 71, 0.72)';
        ctx.beginPath();
        ctx.arc(rHandX - 3.5, rHandY + 1.5, 3.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.action === 'inspecting') {
        // Handheld QA smartphone/tablet in left hand + glowing teal scanner beam from right hand!
        const dx = lHandX + 2;
        const dy = lHandY - 3;
        roundRectPath(ctx, dx - 4.5, dy - 7, 9, 13, 2);
        ctx.fillStyle = '#111827';
        ctx.fill();
        ctx.strokeStyle = '#2dd4bf';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // Mini 3 green check dots on handheld device screen
        for (let k = 0; k < 3; k++) {
          ctx.fillStyle =
            k === 2 && ph.id === 'review_changes' ? '#fb7185' : '#34d399';
          ctx.fillRect(dx - 2.5, dy - 4.2 + k * 3.2, 5, 1.8);
        }
        // Subtle cyan diagnostic inspection beam from right hand probe
        ctx.strokeStyle = 'rgba(56, 232, 255, 0.55)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(rHandX, rHandY);
        ctx.lineTo(dx + 3, dy + Math.sin(t * 6) * 3);
        ctx.stroke();
      } else if (b.action === 'typing') {
        // Tiny rising code glint particles above typing fingers
        const spY =
          Math.min(lHandY, rHandY) - 6 - ((t * 16 + b.idleSeed * 5) % 10);
        const alpha = 1 - ((t * 16 + b.idleSeed * 5) % 10) / 10;
        ctx.fillStyle = `rgba(255, 184, 77, ${alpha.toFixed(2)})`;
        ctx.fillRect((lHandX + rHandX) * 0.5 - 4, spY, 3.5, 1.8);
        ctx.fillStyle = `rgba(56, 232, 255, ${alpha.toFixed(2)})`;
        ctx.fillRect((lHandX + rHandX) * 0.5 + 1.5, spY - 2, 4, 1.8);
      } else if (b.action === 'celebrating') {
        // Rising golden cheer sparkles around raised hands!
        const sy =
          Math.min(lHandY, rHandY) - 4 - ((t * 22 + b.idleSeed * 7) % 12);
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(lHandX - 2, sy, 1.8, 0, Math.PI * 2);
        ctx.arc(rHandX + 2, sy + 2, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Subtle Hologram Scanlines over Captain Hologram
    if (b.holo) {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1;
      for (let sy = headY; sy < by; sy += 4) {
        ctx.beginPath();
        ctx.moveTo(bx - 14, sy + ((t * 16) % 4));
        ctx.lineTo(bx + 14, sy + ((t * 16) % 4));
        ctx.stroke();
      }
    }

    // Compact Nameplate under bot if selected/hero
    if (isSelected || isHovered) {
      ctx.fillStyle = 'rgba(10,12,18,0.88)';
      roundRectPath(ctx, bx - 30, footPos.y + 8, 60, 15, 5);
      ctx.fill();
      ctx.strokeStyle = b.trim;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '700 9px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.name, bx, footPos.y + 18.5);
    }

    ctx.restore();
  }

  function drawPhaseHologram(ctx, L, ph, t) {
    if (
      tour ||
      cam.zoom > 1.35 ||
      !['endorse', 'review_changes', 'qa'].includes(ph.id)
    )
      return;
    const h = ph.hologram;
    if (!h) return;
    const st = L.stations[h.station] || L.stations.core;
    const elev = getElevationAt(L.grid, st.anchor.x, st.anchor.y);
    const hoverZ = elev + 2.65 + Math.sin(t * 2.4) * 0.14;
    const p = isoToWorld(st.anchor.x, st.anchor.y, hoverZ);
    const base = isoToWorld(st.anchor.x, st.anchor.y, elev + 0.5);

    ctx.save();
    // Subtle projector light beam
    const beam = ctx.createLinearGradient(base.x, base.y, p.x, p.y);
    beam.addColorStop(0, h.color);
    beam.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(base.x - 16, base.y);
    ctx.lineTo(base.x + 16, base.y);
    ctx.lineTo(p.x + 62, p.y + 20);
    ctx.lineTo(p.x - 62, p.y + 20);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    // Hologram floating screen panel
    const W = h.mode === 'qa_dual' ? 168 : 138;
    const H = 82;
    const x = p.x - W * 0.5;
    const y = p.y - H * 0.5;

    roundRectPath(ctx, x, y, W, H, 8);
    ctx.fillStyle = 'rgba(10, 14, 22, 0.86)';
    ctx.fill();
    ctx.strokeStyle = h.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.font = 'bold 11px system-ui';
    ctx.fillStyle = '#ffc383';
    ctx.fillText(label, x + 10, y + 23, W - 20);
    ctx.fillStyle = '#fff';
    ctx.fillText(studioLabels[ph.id], x + 10, y + 46, W - 20);
    ctx.fillStyle = h.color;
    ctx.fillRect(x + 10, y + 61, W - 20, 2);
    ctx.restore();
  }
  function drawOverheadPass(ctx, L, t) {
    {
      // B+A Foundry Loft Overhead: Subtle industrial steel ceiling trusses, golden twilight sun shafts,
      // brass-and-iron Edison pendant lamps & hanging window vine planters!
      ctx.save();

      // 1. Warm Golden Twilight Sunlight Shafts through the two City-View Loft Windows
      [8.55, 13.35].forEach((wx) => {
        const top = isoToWorld(wx, 1.08, 2.85);
        const bot = isoToWorld(wx + 2.4, 5.1, 0.06);
        const lg = ctx.createLinearGradient(top.x, top.y, bot.x, bot.y);
        lg.addColorStop(0, 'rgba(255, 206, 138, 0.18)');
        lg.addColorStop(0.6, 'rgba(255, 178, 98, 0.07)');
        lg.addColorStop(1, 'rgba(255, 160, 80, 0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(top.x - 32, top.y);
        ctx.lineTo(top.x + 32, top.y);
        ctx.lineTo(bot.x + 56, bot.y);
        ctx.lineTo(bot.x - 56, bot.y);
        ctx.closePath();
        ctx.fill();
      });

      // 2. Iconic A-Inspired Dark Steel Loft Ceiling Trusses (delicate translucent beams so view stays unobstructed)
      [5.85, 11.15].forEach((tx, idx) => {
        const aTop = isoToWorld(tx, 1.0, 3.85);
        const bTop = isoToWorld(tx, 15.6, 3.85);
        const aBot = isoToWorld(tx, 1.0, 3.62);
        const bBot = isoToWorld(tx, 15.6, 3.62);

        ctx.strokeStyle =
          idx === 0 ? 'rgba(30, 36, 46, 0.56)' : 'rgba(30, 36, 46, 0.34)';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(aTop.x, aTop.y);
        ctx.lineTo(bTop.x, bTop.y);
        ctx.moveTo(aBot.x, aBot.y);
        ctx.lineTo(bBot.x, bBot.y);
        ctx.stroke();

        // Warm orange steel accent stripe on upper flange
        ctx.strokeStyle =
          idx === 0 ? 'rgba(255, 118, 42, 0.42)' : 'rgba(255, 118, 42, 0.25)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(aTop.x, aTop.y - 1);
        ctx.lineTo(bTop.x, bTop.y - 1);
        ctx.stroke();

        // Truss web diagonals
        ctx.strokeStyle = 'rgba(42, 50, 64, 0.32)';
        ctx.lineWidth = 1.1;
        for (let s = 0; s < 10; s++) {
          const y0 = 1.2 + s * 1.4;
          const y1 = y0 + 1.4;
          const p0 = isoToWorld(tx, y0, 3.85);
          const p1 = isoToWorld(tx, y1, 3.62);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
      });

      // 3. Hanging Brass & Matte-Iron Industrial Edison Pendant Lamps
      [
        { x: 9.1, y: 3.1, z: 2.85 },
        { x: 13.6, y: 3.1, z: 2.85 },
        { x: 4.5, y: 8.6, z: 2.8 },
        { x: 3.5, y: 13.5, z: 2.85 },
      ].forEach((lp) => {
        const top = isoToWorld(lp.x, lp.y, 4.05);
        const bulb = isoToWorld(lp.x, lp.y, lp.z);
        ctx.strokeStyle = 'rgba(30, 35, 44, 0.72)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(bulb.x, bulb.y - 4);
        ctx.stroke();

        // Soft warm ambient halo
        const halo = ctx.createRadialGradient(
          bulb.x,
          bulb.y + 2,
          2,
          bulb.x,
          bulb.y + 2,
          30
        );
        halo.addColorStop(0, 'rgba(255, 212, 134, 0.62)');
        halo.addColorStop(0.5, 'rgba(255, 146, 62, 0.16)');
        halo.addColorStop(1, 'rgba(255, 130, 48, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(bulb.x, bulb.y + 2, 30, 0, Math.PI * 2);
        ctx.fill();

        // Conical dark-iron & brass shade
        ctx.beginPath();
        ctx.moveTo(bulb.x - 9, bulb.y + 1);
        ctx.lineTo(bulb.x - 3.5, bulb.y - 6.5);
        ctx.lineTo(bulb.x + 3.5, bulb.y - 6.5);
        ctx.lineTo(bulb.x + 9, bulb.y + 1);
        ctx.closePath();
        ctx.fillStyle = '#1e2430';
        ctx.fill();
        ctx.strokeStyle = '#d98a44';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Glowing Edison filament bulb
        ctx.fillStyle = '#fff0c4';
        ctx.beginPath();
        ctx.arc(bulb.x, bulb.y + 2, 3.6, 0, Math.PI * 2);
        ctx.fill();
      });

      // 4. Hanging Ceiling Vine Planters near the sunlit windows
      [
        { x: 6.95, y: 1.42 },
        { x: 14.55, y: 1.42 },
      ].forEach((vp, idx) => {
        const top = isoToWorld(vp.x, vp.y, 3.65);
        const pot = isoToWorld(vp.x, vp.y, 2.75);
        ctx.strokeStyle = 'rgba(42, 48, 60, 0.65)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(pot.x - 5, pot.y);
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(pot.x + 5, pot.y);
        ctx.stroke();

        // Terracotta hanging pot
        ctx.fillStyle = '#b96543';
        ctx.beginPath();
        ctx.ellipse(pot.x, pot.y + 2, 7.5, 4.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#389660';
        ctx.beginPath();
        ctx.ellipse(pot.x, pot.y - 1, 8.5, 4.2, 0, 0, Math.PI * 2);
        ctx.fill();

        // Trailing swaying vines
        for (let s = -1; s <= 1; s++) {
          for (let k = 0; k < 5; k++) {
            const sw = Math.sin(t * 1.6 + idx * 2 + k * 0.6 + s) * 1.8;
            ctx.fillStyle = k % 2 === 0 ? '#43ad72' : '#2a7d50';
            ctx.beginPath();
            ctx.ellipse(
              pot.x + s * 5 + sw,
              pot.y + 5 + k * 4.8,
              3.3,
              2,
              s * 0.4,
              0,
              Math.PI * 2
            );
            ctx.fill();
          }
        }
      });

      ctx.restore();
    }
  }

  function drawParticles(ctx, t) {
    ctx.save();
    for (const p of state.particles) {
      const wp = isoToWorld(p.gx, p.gy, p.gz);
      const a = Math.max(0, Math.min(1, p.life / p.maxLife));
      ctx.globalAlpha = a * 0.85;
      ctx.fillStyle = p.col;
      ctx.beginPath();
      ctx.arc(
        wp.x,
        wp.y,
        p.kind === 'steam' ? p.size * (1.6 - a * 0.6) : p.size,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    for (const c of state.confetti) {
      const wp = isoToWorld(c.gx, c.gy, c.gz);
      ctx.save();
      ctx.translate(wp.x, wp.y);
      ctx.rotate(c.rot);
      ctx.globalAlpha = Math.max(0, Math.min(1, c.life / 1.2));
      ctx.fillStyle = c.col;
      ctx.fillRect(-3.5, -2, 7, 4);
      ctx.restore();
    }
    ctx.restore();
  }

  function drawSpeechBubbles(ctx, t) {
    const ph = currentPhase();
    // Show crisp speech bubbles for Hero + Captain (when active) + Selected bot (avoid clutter!)
    const occupied = [];
    const shownIds = new Set(bots.filter((b) => b.say).map((b) => b.id));
    if (
      ph.id === 'review_changes' ||
      ph.id === 'endorse' ||
      ph.id === 'owner_wait' ||
      ph.id === 'assign'
    ) {
      shownIds.add('captain');
    } else if (ph.id === 'qa') {
      shownIds.add('qa');
    } else if (ph.id === 'design') {
      shownIds.add('design');
    } else if (ph.id === 'deliver') {
      shownIds.add('pack');
    }
    if (state.selectedBotId) shownIds.add(state.selectedBotId);

    ctx.save();
    for (const b of bots) {
      if (!shownIds.has(b.id) || !b.say) continue;
      if (
        tour &&
        b.id !==
          (['review_changes', 'endorse', 'owner_wait', 'assign'].includes(ph.id)
            ? 'captain'
            : 'hero')
      )
        continue;
      const pos = posed(b);
      const wp = isoToWorld(pos.x, pos.y, pos.z + 2.35);
      ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, sans-serif';
      const tw = ctx.measureText(b.say).width;
      const bw = tw + 16;
      const bh = 22;
      const bx = wp.x - bw * 0.5;
      let by = wp.y - bh - 4;
      while (
        occupied.some(
          (r) =>
            bx < r.x + r.w + 5 &&
            bx + bw + 5 > r.x &&
            Math.abs(r.y - by) < bh + 4
        )
      )
        by -= bh + 5;
      occupied.push({ x: bx, y: by, w: bw });

      roundRectPath(ctx, bx, by, bw, bh, 7);
      ctx.fillStyle = 'rgba(11, 14, 21, 0.9)';
      ctx.fill();
      ctx.strokeStyle = b.holo ? b.holoTint : b.trim;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Pointer triangle
      ctx.beginPath();
      ctx.moveTo(wp.x - 4, by + bh);
      ctx.lineTo(wp.x + 4, by + bh);
      ctx.lineTo(wp.x, by + bh + 5);
      ctx.closePath();
      ctx.fillStyle = b.holo ? b.holoTint : b.trim;
      ctx.fill();

      ctx.fillStyle = '#f3f6fb';
      ctx.textAlign = 'center';
      ctx.fillText(b.say, wp.x, by + 14.5);
    }
    ctx.restore();
  }

  resize();
  return {
    project,
    setWork(actor, chief, next, instant) {
      if (actor.id !== workspace) return false;
      work = next;
      return project(actor, chief, instant);
    },
    layout(hidden) {
      clean = hidden;
      reframe(false);
    },
    resize,
    get active() {
      return (
        isDragging ||
        Math.abs(cam.targetX - cam.x) > 0.1 ||
        Math.abs(cam.targetY - cam.y) > 0.1 ||
        Math.abs(cam.targetZoom - cam.zoom) > 0.001 ||
        bots.some((b) => b.path.length) ||
        state.confetti.length > 0
      );
    },
    get view() {
      return {
        phase: phase?.id,
        activity: Object.fromEntries(bots.map((b) => [b.id, b.say || 'Nghỉ'])),
        selected: state.selectedBotId,
        close: tour,
        following: state.followBot,
      };
    },
    draw(dt, speed, stopped, reduce) {
      state.paused = stopped;
      state.speed = speed;

      updateSim(dt);
      if (stopped || reduce) {
        cam.x = cam.targetX;
        cam.y = cam.targetY;
        cam.zoom = cam.targetZoom;
      }
      render();
      drawPins();
    },
    action(cmd) {
      if (cmd === 'close') {
        setTour(!tour);
        if (!tour) cmd = 'home';
      }
      if (cmd === 'home') {
        tour = false;
        state.followBot = false;
        state.selectedBotId = null;
        cam.targetZoom = fit;
        constrain();
      }
      if (cmd === 'in' || cmd === 'out') {
        tour = false;

        zoomBy(cmd === 'in' ? 1.15 : 1 / 1.15);
      }
      if (cmd.startsWith('bot-')) {
        const id = cmd.slice(4);
        if (!bots.some((b) => b.id === id)) return;

        tour = false;
        state.followBot = !(state.selectedBotId === id && state.followBot);
        state.selectedBotId = id;
        if (!clean) interact?.(botInfo[id].place, id);
      }
    },
    destroy() {
      listeners.abort();
      canvas.title = '';
      canvas.style.cursor = 'grab';
      canvas.classList.remove('dragging', 'hover-bot');
    },
  };
}
