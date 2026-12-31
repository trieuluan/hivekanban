// Serialized into the isolated world of an owned background tab. All selectors,
// event types and element IDs are produced here, never supplied by page scripts.
export function interact(origin, handle, params, confirmed) {
  const { op, element: ref, text, frame, key } = params;
  if (location.origin !== origin || window.top !== window || !document.hidden)
    return {
      error: 'Unexpected site or visible tab. Ask the owner before continuing.',
    };
  const uuid = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(
      bytes,
      (b, i) =>
        ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')
    ).join('');
  };
  if (!globalThis.__hiveRefs || globalThis.__hiveRefs.handle !== handle)
    globalThis.__hiveRefs = { handle, frames: new Map() };
  const state = globalThis.__hiveRefs;
  const visible = (el) =>
    el.isConnected &&
    el.getClientRects().length &&
    el.ownerDocument.defaultView.getComputedStyle(el).visibility ===
      'visible' &&
    !el.closest(
      '[hidden],[aria-hidden="true"],[inert],[aria-disabled="true"]'
    ) &&
    !el.matches(':disabled');
  let doc = document;
  if (frame) {
    const entry = state.frames.get(frame);
    if (
      !entry ||
      !visible(entry.el) ||
      entry.el.contentDocument !== entry.doc ||
      entry.doc.location.origin !== origin
    )
      return { error: 'Frame unavailable. Read the top document again.' };
    doc = entry.doc;
  }
  const view = doc.defaultView;
  const root = doc.scrollingElement || doc.documentElement;
  const metrics = (el) => ({
    x: el.scrollLeft,
    y: el.scrollTop,
    width: el.clientWidth,
    height: el.clientHeight,
    scrollWidth: el.scrollWidth,
    scrollHeight: el.scrollHeight,
    atBottom: el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
  });
  if (op === 'wait') {
    const content = doc.body?.innerText || '';
    const index = content.indexOf(text);
    return {
      matched: index >= 0,
      offset: index,
      excerpt:
        index < 0 ? '' : content.slice(Math.max(0, index - 80), index + 240),
    };
  }
  if (op === 'back' || op === 'forward') {
    const entries = window.navigation.entries();
    const delta = op === 'back' ? -1 : 1;
    const entry = entries[window.navigation.currentEntry.index + delta];
    if (!entry?.url || new URL(entry.url).origin !== origin)
      return { error: 'No same-site history entry available' };
    window.history.go(delta);
    return {
      dispatched: true,
      verify: 'Wait for the destination before another action.',
    };
  }
  if (['reload', 'screenshot'].includes(op)) return { ready: true };
  const editable = (el) =>
    el.matches('input,textarea') &&
    ['text', 'search', 'textarea'].includes(el.type) &&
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
  const describe = (el) =>
    (
      el.getAttribute('aria-label') ||
      el.placeholder ||
      el.labels?.[0]?.innerText ||
      el.title ||
      el.innerText ||
      el.id ||
      ''
    )
      .trim()
      .slice(0, 120);
  const clickable =
    'button,[role=tab],[role=button],[role=option],[role=menuitem],[role=switch],[role=checkbox],[role=radio],[role=combobox],[onclick],[tabindex="0"]';
  const selector =
    clickable +
    ',input,textarea,select,a[href],[draggable=true],[ondrop],[data-droppable]';
  const action = (el) => {
    if (el.matches('input,textarea'))
      return editable(el)
        ? 'fill'
        : el.matches('input[type=checkbox],input[type=radio]')
          ? 'click'
          : null;
    if (el.matches('select')) return 'select';
    if (el.closest('a[href]')) return el.matches('a[href]') ? 'link' : null;
    if (el.matches('button') && el.form && el.type !== 'button') return null;
    if (el.matches(clickable)) return 'click';
    if (el.matches('[draggable=true],[ondrop],[data-droppable]')) return 'drag';
    return null;
  };
  const scrollable = (el) => {
    if (
      el === root ||
      el.matches('input,textarea,select') ||
      (el.scrollHeight <= el.clientHeight + 1 &&
        el.scrollWidth <= el.clientWidth + 1)
    )
      return false;
    const style = view.getComputedStyle(el);
    return /auto|scroll|overlay/.test(style.overflowY + ' ' + style.overflowX);
  };
  if (op === 'read') {
    const refs = new Map(),
      elements = [],
      regions = [],
      frames = [];
    state.refs = refs;
    state.frame = frame;
    if (!frame) {
      state.frames.clear();
      for (const el of doc.querySelectorAll('iframe')) {
        if (frames.length >= 32) break;
        if (!visible(el)) continue;
        const child = el.contentDocument;
        if (!child || child.location.origin !== origin) continue;
        const id = uuid();
        state.frames.set(id, { el, doc: child });
        frames.push({
          frame: id,
          title: (el.title || child.title || el.name || 'iframe').slice(0, 120),
        });
      }
    }
    const register = (el, kind, label) => {
      const id = uuid();
      refs.set(id, { el, kind, label });
      return id;
    };
    const start = params.start ?? 0;
    let count = 0,
      nextStart = null;
    for (const el of doc.querySelectorAll(selector)) {
      const kind = action(el);
      if (!kind || !visible(el)) continue;
      if (
        kind === 'link' &&
        (!/^https?:$/.test(el.protocol) ||
          el.username ||
          el.password ||
          el.href.length > 1024)
      )
        continue;
      if (count++ < start) continue;
      if (elements.length >= 60) {
        nextStart = start + 60;
        break;
      }
      const label = describe(el);
      if (kind === 'link') {
        elements.push({ label, link: el.href });
        continue;
      }
      const entry = {
        label,
        action: kind,
        element: register(el, kind, label),
        role: el.getAttribute('role') || el.type || el.localName,
      };
      if (kind === 'select') {
        entry.options = Array.from(el.options)
          .slice(0, 50)
          .map((o) => o.label.slice(0, 120));
        entry.selected = el.selectedOptions[0]?.label?.slice(0, 120);
      }
      if (el.matches('input[type=checkbox],input[type=radio]'))
        entry.checked = el.checked;
      if (el.hasAttribute('aria-selected'))
        entry.selected = el.getAttribute('aria-selected') === 'true';
      if (el.hasAttribute('aria-checked'))
        entry.checked = el.getAttribute('aria-checked') === 'true';
      elements.push(entry);
    }
    for (const el of doc.querySelectorAll(
      'div,main,aside,section,ul,ol,article,nav,dialog,table,tbody,[role],[style]'
    )) {
      if (regions.length >= 24) break;
      if (!scrollable(el) || !visible(el)) continue;
      const label = el.getAttribute('aria-label') || el.id || el.localName;
      regions.push({
        label: label.slice(0, 120),
        element: register(el, 'scroll', label),
        ...metrics(el),
      });
    }
    const content = doc.body?.innerText || '',
      offset = params.offset ?? 0;
    return {
      title: doc.title.slice(0, 200),
      text: content.slice(offset, offset + 12000),
      nextOffset: content.length > offset + 12000 ? offset + 12000 : null,
      nextStart,
      elements,
      frames,
      regions,
      viewport: metrics(root),
    };
  }
  const resolve = (id) => {
    const item = state.frame === frame && state.refs?.get(id);
    if (!item || item.el.ownerDocument !== doc || !visible(item.el))
      return null;
    if (
      item.kind !== 'scroll' &&
      (describe(item.el) !== item.label || action(item.el) !== item.kind)
    )
      return null;
    return item;
  };
  const item = resolve(ref);
  if (op === 'scroll') {
    if (ref && item?.kind !== 'scroll')
      return {
        error:
          'Choose an element from regions or omit element to scroll the page.',
      };
    const area = item?.el || root;
    if (!area) return { error: 'No scrolling element' };
    const direction = params.direction ?? 'down',
      horizontal = ['left', 'right'].includes(direction);
    if (!['up', 'down', 'left', 'right', 'top', 'bottom'].includes(direction))
      return { error: 'Invalid scroll direction' };
    const amount = Math.min(
      10000,
      Math.max(
        1,
        params.pixels ??
          Math.round((horizontal ? area.clientWidth : area.clientHeight) * 0.85)
      )
    );
    const delta = ['up', 'left'].includes(direction) ? -amount : amount;
    const before = metrics(area);
    state.refs = null;
    area.scrollTo({
      behavior: 'instant',
      left: before.x + (horizontal ? delta : 0),
      top:
        direction === 'top'
          ? 0
          : direction === 'bottom'
            ? area.scrollHeight
            : before.y + (horizontal ? 0 : delta),
    });
    const after = metrics(area);
    const moved = after.x !== before.x || after.y !== before.y;
    return { ...after, moved };
  }
  if (!item)
    return { error: 'Stale or invalid reference. Read the page again.' };
  const { el, kind } = item;
  const target = op === 'drag' && resolve(params.target);
  if (
    op === 'drag' &&
    (!target || target === item || !el.draggable || target.kind === 'fill')
  )
    return { error: 'Invalid drag source or destination' };
  if (
    op === 'key' &&
    ![
      'Enter',
      'Escape',
      'Tab',
      'Shift+Tab',
      'ArrowDown',
      'ArrowUp',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'Space',
      'Ctrl+A',
      'Meta+A',
    ].includes(key)
  )
    return { error: 'Unsupported shortcut' };
  if (
    (op === 'select' && kind !== 'select') ||
    (op === 'fill' && kind !== 'fill') ||
    (op === 'click' && kind !== 'click')
  )
    return { error: 'Unsupported action for element' };
  const option =
    op === 'select' &&
    Array.from(el.options).find(
      (o) => !o.matches(':disabled') && (o.label === text || o.value === text)
    );
  if (op === 'select' && !option) return { error: 'Option unavailable' };
  if (
    ['click', 'select', 'drag'].includes(op) ||
    (op === 'key' && ['Enter', 'Space'].includes(key))
  ) {
    const wording = [
      ...new Set(
        [
          item.label,
          el.innerText,
          el.title,
          option?.label,
          target?.label,
        ].filter(Boolean)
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
      return { error: 'Control changed. Read again.' };
    if (risky && !confirmed) {
      item.confirmation = wording;
      return {
        confirm: op + ' · ' + (wording.slice(0, 180) || 'Không có nhãn'),
      };
    }
  }
  state.refs = null;
  const emit = () => {
    for (const event of ['input', 'change'])
      el.dispatchEvent(new view.Event(event, { bubbles: true }));
  };
  if (op === 'click') el.click();
  else if (op === 'fill' && typeof text === 'string' && text.length <= 4096) {
    const proto =
      el.localName === 'textarea'
        ? view.HTMLTextAreaElement.prototype
        : view.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    emit();
  } else if (op === 'select') {
    el.selectedIndex = option.index;
    emit();
  } else if (op === 'hover') {
    for (const type of [
      'pointerover',
      'pointerenter',
      'mouseover',
      'mouseenter',
      'mousemove',
    ]) {
      const EventType = type.startsWith('pointer')
        ? view.PointerEvent
        : view.MouseEvent;
      el.dispatchEvent(
        new EventType(type, { bubbles: !type.endsWith('enter'), view })
      );
    }
  } else if (op === 'drag') {
    const dataTransfer = new view.DataTransfer();
    const drag = (node, type) =>
      node.dispatchEvent(
        new view.DragEvent(type, {
          dataTransfer,
          bubbles: true,
          cancelable: true,
        })
      );
    if (!drag(el, 'dragstart')) return { error: 'Drag cancelled' };
    drag(target.el, 'dragenter');
    drag(target.el, 'dragover');
    drag(target.el, 'drop');
    drag(el, 'dragend');
  } else if (op === 'key') {
    el.focus({ preventScroll: true });
    const name = key === 'Space' ? ' ' : key.split('+').pop();
    const event = (type) =>
      el.dispatchEvent(
        new view.KeyboardEvent(type, {
          key: name === 'A' ? 'a' : name,
          code: name === ' ' ? 'Space' : name === 'A' ? 'KeyA' : name,
          bubbles: true,
          cancelable: true,
          shiftKey: key.startsWith('Shift+'),
          ctrlKey: key.startsWith('Ctrl+'),
          metaKey: key.startsWith('Meta+'),
        })
      );
    if (event('keydown')) {
      if (kind === 'fill' && ['Meta+A', 'Ctrl+A'].includes(key)) el.select();
      if (
        kind === 'click' &&
        el.matches('button,input[type=checkbox],input[type=radio]') &&
        ['Enter', 'Space'].includes(key)
      )
        el.click();
      if (key === 'Tab' || key === 'Shift+Tab') {
        const list = Array.from(doc.querySelectorAll(selector)).filter(
          (n) => action(n) && visible(n) && n.tabIndex >= 0
        );
        const next = list[list.indexOf(el) + (key === 'Tab' ? 1 : -1)];
        next?.focus({ preventScroll: true });
      }
    }
    event('keyup');
  } else return { error: 'Unsupported control' };
  return { dispatched: true, verify: 'Read the page before another action.' };
}
