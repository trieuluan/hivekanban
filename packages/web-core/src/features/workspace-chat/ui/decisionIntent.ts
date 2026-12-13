// Only parse the Owner's direct composer input. Never run on model messages,
// quoted text, workflow ticks or tool output. A match opens a review.
export function decisionIntent(raw: string) {
  const text = raw.trim().normalize('NFC');
  const pick =
    /^(?:chọn|duyệt|xác nhận|approve|choose|select)\s+(?:pa|phương án|option)\s*#?([1-4])(?:\s+(?:(?:cho|for|thẻ)\s+)?([a-z][a-z0-9]*-\d+))?[.!]?$/iu.exec(
      text
    );
  if (pick) return { card: pick[2]?.toUpperCase(), index: Number(pick[1]) - 1 };
  const pause = /^(?:tạm dừng|pause)\s+([a-z][a-z0-9]*-\d+)[.!]?$/iu.exec(text);
  if (pause) return { card: pause[1].toUpperCase(), mode: 'pause' };
  if (
    /^(?:ok(?:ay)?[ ,]+)?(?:chạy đi|duyệt và chạy|go ahead|run it)[.!]?$/iu.test(
      text
    )
  )
    return { mode: 'run' };
  return null;
}
