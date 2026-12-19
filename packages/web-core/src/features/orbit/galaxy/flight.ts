// Both directions sample one timeline. Switch scenes behind peak cloud cover.
export const flightDuration = 4600;
export const crossover = 0.61;
export function galaxyCloudPhase(approach: number, coverage: number) {
  return coverage < 1 ? 0 : 0.52 * Math.max(0, (approach - 0.7) / 0.3);
}
export function stationCloudPhase(descent: number) {
  return 0.52 + (0.48 * descent) / 0.69;
}

export function shuttle(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  i: number,
  ship: HTMLCanvasElement
) {
  const p = Math.min(1, t / 0.94),
    alpha = Math.min(1, p * 18, (1 - p) * 7);
  if (!alpha || !ship) return;
  const size =
    Math.min(w, h) * (0.05 + 0.065 * Math.sin(p * Math.PI)) * (1 - p ** 5);
  ctx.save();
  ctx.translate(
    w * (0.5 + 0.09 * Math.sin(2 * p * Math.PI)),
    h * (0.48 + 0.12 * Math.sin(p * Math.PI))
  );
  ctx.rotate(0.3 * Math.cos(p * 6.28));
  ctx.globalAlpha = alpha;
  const glow = ctx.createLinearGradient(0, -size * 0.5, 0, -size * 2.7);
  glow.addColorStop(0, ['#ff9a56', '#73ccff', '#50edbb'][i]);
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  for (let k = 0; k <= i; k++) {
    const x = (k - i / 2) * size * 0.29;
    ctx.beginPath();
    ctx.moveTo(x - size * 0.14, -size * 0.49);
    ctx.lineTo(x, -size * 2.7);
    ctx.lineTo(x + size * 0.14, -size * 0.49);
    ctx.fill();
  }
  ctx.drawImage(ship, -size, -size, 2 * size, 2 * size);
  ctx.restore();
}
