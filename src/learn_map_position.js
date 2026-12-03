const keys = { a: 'jc-learn-map-level', b: 'jc-sideb-map-level' };

export function lastMapLevel(side, storage = globalThis.localStorage) {
  try { return storage.getItem(keys[side]); } catch (_) { return null; }
}

export function rememberMapLevel(side, id, storage = globalThis.localStorage) {
  try {
    if (id) storage.setItem(keys[side], id);
    else storage.removeItem(keys[side]);
  } catch (_) { /* storage can be disabled */ }
}

let stopMapScroll;

export function scrollToMapNode(node, { fromTop = false } = {}) {
  stopMapScroll?.();
  if (!node) return;
  requestAnimationFrame(() => {
    if (!node.isConnected || !node.getClientRects().length) return;
    if (!fromTop || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      return;
    }

    stopMapScroll?.();
    const scroll = (top) => window.scrollTo({ top, behavior: 'instant' });
    const bounds = node.getBoundingClientRect();
    const scroller = document.scrollingElement;
    const distance = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight,
      window.scrollY + bounds.top + (bounds.height - window.innerHeight) / 2));
    scroll(0);
    if (distance === 0) return;

    const duration = Math.min(1800, 650 + 9 * Math.sqrt(distance));
    const input = new AbortController();
    let start;
    let frame;
    const stop = () => {
      cancelAnimationFrame(frame);
      input.abort();
      stopMapScroll = undefined;
    };
    function move(now) {
      if (!node.isConnected || !node.getClientRects().length) { stop(); return; }
      start ??= now;
      const time = Math.min((now - start) / duration, 1);
      const eased = time < 0.5 ? 4 * time ** 3 : 1 - (-2 * time + 2) ** 3 / 2;
      scroll(distance * eased);
      if (time < 1) frame = requestAnimationFrame(move);
      else stop();
    }
    stopMapScroll = stop;
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      window.addEventListener(event, stop, { signal: input.signal, passive: true, capture: true });
    }
    frame = requestAnimationFrame(move);
  });
}
