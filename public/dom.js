/** Builds elements. Text always goes in as text, never as HTML, because tickets and agents write it. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== undefined && k !== null && k !== false && k !== ''));
  return el;
}

/** For drawings written in this folder only. Never pass it text from a ticket, an agent or a person. */
export function drawing(markup, size, box, className) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" aria-hidden="true">${markup}</svg>`;
  return t.content.firstChild;
}
