export async function copyPlainText(text, doc = globalThis.document, nav = globalThis.navigator) {
  if (typeof text !== 'string' || !text.length) {
    return { ok: false, fallbackText: '' };
  }
  try {
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return { ok: true, fallbackText: text };
    }
  } catch {
    // Fall through to legacy selection copy or manual fallback.
  }
  if (doc?.createElement && doc?.body) {
    const el = doc.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    doc.body.appendChild(el);
    try {
      el.select();
      el.setSelectionRange?.(0, text.length);
      const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
      return { ok: !!ok, fallbackText: text };
    } catch {
      return { ok: false, fallbackText: text };
    } finally {
      el.remove();
    }
  }
  return { ok: false, fallbackText: text };
}
