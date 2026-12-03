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

export function scrollToMapNode(node) {
  if (!node) return;
  requestAnimationFrame(() => {
    if (node.isConnected && node.getClientRects().length) {
      node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
  });
}
