// The API already orders files by modification time. Keep that order within
// each tier and leave the full query cache intact for the Artifacts pane.
export function sourceHighlights<T extends { name: string }>(files: T[]) {
  const highlights: T[] = [];
  const rest: T[] = [];
  for (const file of files) {
    if (
      /\.(md|markdown|html?|pdf|png|jpe?g|webp|gif|avif|svg|mov|mp4|webm)$/i.test(
        file.name
      )
    ) {
      highlights.push(file);
      if (highlights.length === 3) break;
    } else if (rest.length < 3) {
      rest.push(file);
    }
  }
  return [...highlights, ...rest].slice(0, 3);
}
