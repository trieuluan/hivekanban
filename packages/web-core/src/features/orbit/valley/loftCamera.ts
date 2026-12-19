// Normalize wheel units before applying a bounded multiplicative step.
export function wheelScale(
  delta: number,
  mode: number,
  page: number,
  pinch: boolean
) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? page : 1);
  const amount = pixels * (pinch ? 0.007 : 0.00125);
  return Math.exp(-Math.max(-0.16, Math.min(0.16, amount)));
}

export function roomZoom(fit: number, value: number) {
  return Math.max(fit, Math.min(2 * fit, value));
}

export function panLimit(span: number, fit: number, zoom: number) {
  return span * 0.5 * (1 - fit / zoom);
}
