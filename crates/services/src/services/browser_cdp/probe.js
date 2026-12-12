// Evaluated by both CDP engines. Recompute geometry after scrolling or layout changes.
async function previewProbe({ target, condition, expected, timeout_ms = 0 }) {
  const interact = [
    'point',
    'select',
    'set_checked',
    'upload',
    'download',
  ].includes(condition);
  const deadline = performance.now() + (interact ? 2000 : timeout_ms);
  let previous;
  const ref = /^@?e\d+$/.test(target);
  const normalize = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const role = (e) =>
    e.getAttribute('role') ||
    (e.localName === 'input'
      ? {
          checkbox: 'checkbox',
          radio: 'radio',
          button: 'button',
          submit: 'button',
          range: 'slider',
          number: 'spinbutton',
          search: 'searchbox',
          hidden: 'none',
        }[e.type] || 'textbox'
      : {
          a: e.href ? 'link' : '',
          button: 'button',
          select: e.multiple ? 'listbox' : 'combobox',
          textarea: 'textbox',
          option: 'option',
          dialog: 'dialog',
          img: 'img',
        }[e.localName]);
  const label = (e) =>
    normalize(
      e.getAttribute('aria-label') ||
        e
          .getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => e.getRootNode().getElementById(id)?.textContent)
          .join(' ') ||
        Array.from(e.labels || [])
          .map((l) => l.textContent)
          .join(' ') ||
        e.alt ||
        e.innerText ||
        e.title
    );
  function find(root, part) {
    if (!/^(role|label|text)=/.test(part)) return root.querySelector(part);
    const [kind, value] = [
      part.slice(0, part.indexOf('=')),
      part.slice(part.indexOf('=') + 1),
    ];
    let nodes = Array.from(root.querySelectorAll('*')).filter((e) => {
      if (kind === 'role') {
        const [wanted, ...name] = value.split('|');
        return (
          role(e) === wanted && (!name.length || label(e) === name.join('|'))
        );
      }
      if (kind === 'label')
        return (
          e.matches(
            'input,select,textarea,button,[aria-label],[aria-labelledby]'
          ) && label(e) === value
        );
      return normalize(e.innerText) === value && e.getClientRects().length;
    });
    if (kind === 'text')
      nodes = nodes.filter(
        (e) =>
          !Array.from(e.children).some((c) => normalize(c.innerText) === value)
      );
    if (nodes.length > 1)
      throw Error(
        'Ambiguous locator: ' + part + ' matched ' + nodes.length + ' elements'
      );
    return nodes[0];
  }
  const lookup = () => {
    if (ref) return window.__hivePreviewRefs?.get(target.replace(/^@/, ''));
    let root = document;
    const parts = target.split(/\s+>>>\s+/);
    for (const part of parts.slice(0, -1)) {
      const host = find(root, part);
      if (!host) return null;
      if (host.localName === 'iframe') {
        if (!host.contentDocument)
          throw Error('Frame unavailable or cross-origin');
        root = host.contentDocument;
      } else {
        if (!host.shadowRoot) return null;
        root = host.shadowRoot;
      }
    }
    return find(root, parts.at(-1));
  };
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
    if (attached && interact)
      el.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'instant',
      });
    const r = attached && el.getBoundingClientRect();
    const win = el?.ownerDocument.defaultView;
    const style = attached && win.getComputedStyle(el);
    const visible = !!(
      r &&
      r.width &&
      r.height &&
      style.visibility === 'visible' &&
      Number(style.opacity) > 0
    );
    let x = r && (Math.max(0, r.left) + Math.min(win.innerWidth, r.right)) / 2;
    let y = r && (Math.max(0, r.top) + Math.min(win.innerHeight, r.bottom)) / 2;
    let hit,
      reachable = visible,
      focused = attached;
    for (let node = attached ? el : null; node; ) {
      const root = node.getRootNode();
      const top = root.elementFromPoint(x, y);
      if (!hit || !top || !(top === node || node.contains(top))) hit = top;
      reachable = reachable && !!top && (node === top || node.contains(top));
      focused = focused && root.activeElement === node;
      if (root.host) {
        node = root.host;
        continue;
      }
      node = root.defaultView.frameElement;
      if (node) {
        const rect = node.getBoundingClientRect();
        x = rect.left + ((x + node.clientLeft) * rect.width) / node.offsetWidth;
        y = rect.top + ((y + node.clientTop) * rect.height) / node.offsetHeight;
      }
    }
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
    if (ref && !attached && interact)
      throw Error('Stale reference, refresh snapshot');
    let ok;
    switch (condition) {
      case 'inspect':
        return state;
      case 'upload':
        if (attached && !disabled) {
          if (!el.matches('input[type=file]'))
            throw Error('Expected file input');
          const transfer = new win.DataTransfer();
          transfer.items.add(
            new win.File(
              [Uint8Array.from(atob(expected.data), (c) => c.charCodeAt(0))],
              expected.name,
              { type: expected.mime }
            )
          );
          el.files = transfer.files;
          for (const name of ['input', 'change'])
            el.dispatchEvent(new win.Event(name, { bubbles: true }));
          return { ok: true };
        }
        break;
      case 'download':
      case 'set_checked':
      case 'select':
      case 'point':
        if (reachable && !disabled) {
          if (previous?.el === el && previous.x === x && previous.y === y) {
            if (condition === 'select') {
              if (!el.matches('select')) throw Error('Expected select');
              const option = Array.from(el.options).find(
                (o) => o.value === expected && !o.matches(':disabled')
              );
              if (!option) break;
              el.value = expected;
              for (const name of ['input', 'change'])
                el.dispatchEvent(new win.Event(name, { bubbles: true }));
              return { ok: true };
            }
            if (condition === 'set_checked') {
              if (
                !el.matches('input[type=checkbox],input[type=radio]') ||
                (el.type === 'radio' && !expected)
              )
                throw Error('Expected checkbox or radio selection');
              if (el.checked !== expected) el.click();
              if (el.checked !== expected) throw Error('Check state rejected');
              return { ok: true };
            }
            if (condition === 'download') {
              if (
                !el.matches('a[href]') ||
                new URL(el.href).origin !== location.origin
              )
                throw Error('Expected same-origin link');
              const response = await fetch(el.href, {
                redirect: 'error',
                signal: AbortSignal.timeout(5000),
              });
              if (!response.ok || !response.body)
                throw Error('Download failed');
              const reader = response.body.getReader();
              let binary = '';
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (binary.length + value.length > 1048576) {
                  await reader.cancel();
                  throw Error('Maximum download is 1 MiB');
                }
                for (let k = 0; k < value.length; k += 8192)
                  binary += String.fromCharCode(...value.subarray(k, k + 8192));
              }
              return { data: btoa(binary) };
            }
            return { x, y };
          }
          previous = { el, x, y };
        } else previous = undefined;
        if (performance.now() >= deadline)
          throw Error(
            ref && !attached
              ? 'Stale reference, refresh snapshot'
              : !attached
                ? 'Target missing'
                : disabled
                  ? 'Target disabled'
                  : !visible
                    ? 'Target hidden'
                    : !reachable
                      ? 'Target covered by ' + JSON.stringify(state.hit)
                      : 'Target moving'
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
