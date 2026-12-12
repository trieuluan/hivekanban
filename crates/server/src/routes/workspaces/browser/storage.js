function storage({ area, key, value, remove }) {
  const store =
    area === 'cookie' ? null : area === 'local' ? localStorage : sessionStorage;
  const cookies = () =>
    document.cookie
      .split(/; */)
      .filter(Boolean)
      .map((c) => c.split('=')[0]);
  if (key == null) {
    if (value != null || remove) throw Error('Specify a qa_ key');
    return { keys: (store ? Object.keys(store) : cookies()).slice(0, 100) };
  }
  if (
    !/^qa_[A-Za-z0-9_-]{1,64}$/.test(key) ||
    /token|pass|secret|auth|session/i.test(key)
  )
    throw Error('Use a non-sensitive qa_ key');
  if (value != null && (remove || value.length > 1024))
    throw Error('Use a short value or remove');
  if (store) {
    if (remove) store.removeItem(key);
    else if (value != null) store.setItem(key, value);
    return { value: store.getItem(key)?.slice(0, 1024) ?? null };
  }
  if (remove || value != null)
    document.cookie =
      key +
      '=' +
      encodeURIComponent(value ?? '') +
      '; Path=/; SameSite=Strict; Max-Age=' +
      (remove ? 0 : 300);
  return { present: cookies().includes(key) };
}
