// Evaluated by both CDP engines. Recompute geometry after scrolling or layout changes.
async function previewProbe({ target, condition, expected, timeout_ms = 0 }) {
  const deadline =
    performance.now() + (condition === 'point' ? 1500 : timeout_ms);
  let previous;
  const ref = /^@?e\d+$/.test(target);
  const lookup = () =>
    ref
      ? window.__hivePreviewRefs?.get(target.replace(/^@/, ''))
      : document.querySelector(target);
  if (condition === 'url' || condition === 'request') {
    if (!expected) throw Error('Expected a URL substring');
  } else if (!target) throw Error('Expected a CSS selector or snapshot ref');
  const describe = (el) =>
    el && {
      tag: el.localName,
      id: el.id,
      role: el.getAttribute('role'),
      label: el.getAttribute('aria-label'),
    };
  while (true) {
    const global = condition === 'url' || condition === 'request';
    const el = global ? null : lookup();
    if (ref && !global && !el)
      throw Error('Expired snapshot ref. Take a new snapshot');
    const attached = !!el?.isConnected;
    if (attached && condition === 'point')
      el.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'instant',
      });
    const r = attached && el.getBoundingClientRect();
    const style = attached && getComputedStyle(el);
    const visible = !!(
      r &&
      r.width &&
      r.height &&
      style.visibility === 'visible' &&
      Number(style.opacity) > 0
    );
    const x = r && (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
    const y = r && (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
    const hit = visible ? el.getRootNode().elementFromPoint(x, y) : null;
    const reachable = !!hit && (el === hit || el.contains(hit));
    const focused = attached && el.getRootNode().activeElement === el;
    const disabled =
      attached &&
      (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true');
    const text = attached ? (el.innerText ?? el.textContent ?? '') : '';
    const state = {
      attached,
      visible,
      focused,
      disabled,
      reachable,
      active: describe(document.activeElement),
      ...(attached && {
        ...describe(el),
        x,
        y,
        width: r.width,
        height: r.height,
        overflowX: el.scrollWidth - el.clientWidth,
        overflowY: el.scrollHeight - el.clientHeight,
        display: style.display,
        visibility: style.visibility,
        zIndex: style.zIndex,
        pointerEvents: style.pointerEvents,
        checked: el.checked,
        expanded: el.getAttribute('aria-expanded'),
        hit: describe(hit),
        text: text.slice(0, 300),
      }),
    };
    let ok;
    switch (condition) {
      case 'inspect':
        return state;
      case 'point':
        if (reachable && !disabled) {
          if (previous?.el === el && previous.x === x && previous.y === y)
            return { x, y };
          previous = { el, x, y };
        } else previous = undefined;
        if (performance.now() >= deadline)
          throw Error(
            'Target missing, disabled or covered: ' + JSON.stringify(state.hit)
          );
        break;
      case 'visible':
        ok = visible;
        break;
      case 'hidden':
        ok = !visible;
        break;
      case 'attached':
        ok = attached;
        break;
      case 'detached':
        ok = !attached;
        break;
      case 'focused':
        ok = focused;
        break;
      case 'enabled':
        ok = attached && !disabled;
        break;
      case 'disabled':
        ok = disabled;
        break;
      case 'checked':
        ok =
          attached &&
          (el.checked || el.getAttribute('aria-checked') === 'true');
        break;
      case 'text':
        ok =
          attached && typeof expected === 'string' && text.includes(expected);
        break;
      case 'value':
        ok = attached && typeof expected === 'string' && el.value === expected;
        break;
      case 'url':
        ok = location.href.includes(expected);
        break;
      case 'request':
        ok = performance
          .getEntriesByType('resource')
          .some((e) => e.name.includes(expected) && e.responseEnd > 0);
        break;
      default:
        throw Error('Unsupported condition');
    }
    if (ok) return { ok: true, condition, ...state };
    if (performance.now() >= deadline)
      throw Error('Unmet condition ' + condition + ' ' + JSON.stringify(state));
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
