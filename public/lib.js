import { h } from './dom.js';

export const OFFLINE = 'The factory is not running. Start it with pnpm start. This page reconnects by itself.';
export async function api(method, path, body) {
  const r = await fetch(path, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    .catch(() => { throw Object.assign(new Error('The factory is not running. Start it with pnpm start, then try again.'), { offline: true }); });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
export const money = (n) => `$${n.toFixed(2)}`;
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const stamp = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const span = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} sec` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
export function dayName(t) {
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(new Date(t))) / 86_400_000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : new Date(t).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}
export const safeLink = (u) => (/^https?:\/\//.test(u ?? '') ? u : undefined);

/** Runs an action from a button: blocks double clicks and shows what went wrong beside it. */
export async function act(button, problem, fn) {
  button.disabled = true; problem.textContent = '';
  try { await fn(); } catch (e) { problem.textContent = e.message; } finally { button.disabled = false; }
}

/** Inline code and bold; everything else stays as written. */
export const inline = (text) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((t) => t.startsWith('`') && t.length > 2 ? h('code', {}, t.slice(1, -1)) : t.startsWith('**') && t.length > 4 ? h('b', {}, t.slice(2, -2)) : t);

/** Enough Markdown to read tickets and agent messages: code blocks, headings, lists, inline code and bold. */
export function prose(text) {
  const out = h('div', { className: 'prose' });
  text.split(/```[^\n]*\n([\s\S]*?)```/).forEach((part, i) => {
    if (i % 2) return out.append(h('pre', {}, part.trimEnd()));
    let list = null, open = null; // `open` takes the lines that continue a paragraph or a list item
    for (const line of part.split('\n')) {
      const title = /^#{1,6}\s+(.+)/.exec(line), item = /^(\s*)([-*]|\d+[.)])\s+(.+)/.exec(line);
      if (!line.trim()) open = null;
      else if (title) { out.append(h('h3', {}, inline(title[1]))); list = open = null; }
      else if (item) {
        const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
        if (list?.localName !== tag) out.append(list = h(tag, {}));
        list.append(open = h('li', { className: item[1].length > 1 ? 'deep' : '', value: tag === 'ol' && parseInt(item[2], 10) }, inline(item[3])));
      } else if (open) open.append('\n', ...inline(line.trim()));
      else { out.append(open = h('p', {}, inline(line))); list = null; }
    }
  });
  return out;
}
