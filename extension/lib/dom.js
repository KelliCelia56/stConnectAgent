export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export const icon = name => el('i', { class: 'fa-solid fa-' + name, 'aria-hidden': 'true' });

export function button(label, action, { glyph, className = 'stca-btn', iconOnly = false, disabled = false } = {}) {
  return el('button', {
    class: className, type: 'button', disabled,
    ...(iconOnly ? { title: label, 'aria-label': label } : {}),
    onClick: action,
  }, [glyph ? icon(glyph) : null, iconOnly ? null : label]);
}

export const iconButton = (label, glyph, action, className = '') =>
  button(label, action, { glyph, className: 'stca-icon ' + className, iconOnly: true });

export function fitInput(field) {
  field.style.height = 'auto';
  field.style.height = field.scrollHeight + 'px';
}
