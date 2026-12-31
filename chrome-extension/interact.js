// Chrome serializes this function into an isolated world in the top frame.
// No agent-provided scripts, selectors, cookie access or desktop input.
export function interact(origin, handle, op, ref, text, confirmed) {
  if (location.origin !== origin || window.top !== window || !document.hidden)
    return {
      error: 'Unexpected site or visible tab. Ask the owner before continuing.',
    };
  const visible = (el) =>
    el.getClientRects().length &&
    getComputedStyle(el).visibility === 'visible' &&
    !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
    !el.disabled;
  const editable = (el) =>
    el instanceof HTMLInputElement &&
    ['text', 'search'].includes(el.type) &&
    !el.readOnly &&
    !/(pass|secret|token|otp|one.time|credit|card|cc-|login|user|email|pin|code)/i.test(
      [
        el.autocomplete,
        el.name,
        el.id,
        el.placeholder,
        el.getAttribute('aria-label'),
      ].join(' ')
    );
  const button = (el) =>
    el instanceof HTMLButtonElement &&
    (!el.form || el.type === 'button') &&
    !el.closest('a');
  const describe = (el) =>
    (el.getAttribute('aria-label') || el.placeholder || el.innerText || '')
      .trim()
      .slice(0, 120);
  if (op === 'read') {
    const elements = [];
    const refs = new Map();
    globalThis.__hiveRefs = { handle, refs };
    for (const el of document.querySelectorAll('button,input,a[href]')) {
      if (elements.length >= 60) break;
      if (!visible(el)) continue;
      const label = describe(el);
      if (el instanceof HTMLAnchorElement) {
        if (
          /^https?:$/.test(el.protocol) &&
          !el.username &&
          !el.password &&
          el.href.length <= 1024
        )
          elements.push({ label, link: el.href });
      } else if (editable(el) || button(el)) {
        // getRandomValues also works on non-secure HTTP pages.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        const id = Array.from(
          bytes,
          (b, i) =>
            ([4, 6, 8, 10].includes(i) ? '-' : '') +
            b.toString(16).padStart(2, '0')
        ).join('');
        const action = button(el) ? 'click' : 'fill';
        refs.set(id, { el, label, action });
        elements.push({ label, element: id, action });
      }
    }
    return {
      title: document.title.slice(0, 200),
      text: (document.body?.innerText || '').slice(0, 12000),
      elements,
    };
  }
  const snapshot = globalThis.__hiveRefs;

  const item = snapshot?.handle === handle && snapshot.refs.get(ref);
  if (
    !item ||
    item.action !== op ||
    !item.el.isConnected ||
    !visible(item.el) ||
    describe(item.el) !== item.label
  )
    return { error: 'Stale or invalid reference. Read the page again.' };
  if (op === 'click' && button(item.el)) {
    // Treat common destructive, financial, publication and account buttons as sensitive.
    const wording = [
      ...new Set(
        [item.label, item.el.innerText, item.el.title].filter(Boolean)
      ),
    ]
      .join(' ')
      .trim();
    const normalized = wording
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replaceAll('đ', 'd');
    const risky =
      !wording ||
      /\b(delete|destroy|erase|remove|wipe|purchase|buy|pay|checkout|transfer|send|publish|post|share|approve|authorize|subscribe|order|confirm|submit|password|sign out|log out|xoa|huy|mua|dat hang|thanh toan|chuyen tien|gui|dang bai|xuat ban|chia se|chap thuan|xac nhan|mat khau|dang xuat)\b/.test(
        normalized
      );
    if (confirmed && item.confirmation !== wording)
      return { error: 'Button changed. Read again.' };
    if (risky && !confirmed) {
      item.confirmation = wording;
      return { confirm: wording.slice(0, 180) || 'Nút không có nhãn' };
    }
    delete globalThis.__hiveRefs;
    item.el.click();
  } else if (
    op === 'fill' &&
    editable(item.el) &&
    typeof text === 'string' &&
    text.length <= 4096
  ) {
    delete globalThis.__hiveRefs;
    item.el.value = text;
    item.el.dispatchEvent(new Event('input', { bubbles: true }));
    item.el.dispatchEvent(new Event('change', { bubbles: true }));
  } else return { error: 'Unsupported control' };
  return { dispatched: true, verify: 'Read the page before another action.' };
}
