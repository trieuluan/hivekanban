export function size(n: number) {
  const scale = n >= 2 ** 30 ? 3 : n >= 2 ** 20 ? 2 : n >= 1024 ? 1 : 0;
  return (
    (n / 1024 ** scale).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB'][scale]
  );
}
export function displayCachePath(path: string) {
  return path.endsWith('/target/debug')
    ? path + '/{build, incremental, deps, .fingerprint}'
    : path;
}
