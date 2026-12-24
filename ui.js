// Small helpers shared by the panel and the settings window. All text goes in as text, never as markup.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'use']);

function h(tag, props = {}, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (name.startsWith('on')) {
      el.addEventListener(name.slice(2), value);
    } else if (name === 'value' || name === 'checked') {
      el[name] = value;
    } else {
      el.setAttribute(name, value === true ? '' : value);
    }
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

function icon(paths, size = 16, cls = '') {
  return h('svg', {
    class: cls, width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true',
    fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
  }, paths.map((shape) => (typeof shape === 'string' ? h('path', { d: shape }) : h('circle', shape))));
}

// Replaces the content of an element without losing keyboard focus or the caret.
function replaceKeepingFocus(parent, ...children) {
  const active = document.activeElement;
  const inside = active && parent.contains(active) ? active : null;
  const caret = inside && inside.tagName === 'INPUT' && /text|password|search/.test(inside.type)
    ? [inside.selectionStart, inside.selectionEnd]
    : null;
  parent.replaceChildren(...children.flat().filter(Boolean));
  if (inside?.id) {
    const next = document.getElementById(inside.id);
    next?.focus({ preventScroll: true });
    if (caret && next?.setSelectionRange) {
      next.setSelectionRange(...caret);
    }
  }
}

function errorText(error, fallback) {
  return String(error?.message || '').replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') || fallback;
}
