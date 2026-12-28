import { h, drawing } from './dom.js';

export const ROLES = { checker: 'Ticket checker', tester: 'Test writer', builder: 'Builder', reviewer: 'Reviewer' };
export const JOBS = {
  checker: 'Reads the ticket, compares it with the code and asks about gaps.', tester: 'Writes tests that fail until the feature exists.',
  builder: 'Makes the tests pass without changing them.', reviewer: 'Checks the tests, the code and the whole pull request.',
};
export const DOING = {
  intake: 'Reading the ticket', validate: 'Checking the ticket', tests: 'Writing tests', test_review: 'Reviewing the tests', red: 'Confirming tests fail',
  build: 'Building', checks: 'Running checks', review: 'Reviewing the code', pr: 'Opening the PR', pr_review: 'Reviewing the PR', ready: 'Marking ready',
};
const STAGE_ROLE = { intake: 'checker', validate: 'checker', tests: 'tester', test_review: 'reviewer', build: 'builder', review: 'reviewer', pr_review: 'reviewer' };

const SHAPES = {
  checker: '<circle cx="14" cy="14" r="12"/>',
  tester: '<rect x="2.5" y="2.5" width="23" height="23" rx="7.5"/>',
  builder: '<path d="M11.2 4.4a3.3 3.3 0 0 1 5.6 0l8.4 14.2a3.6 3.6 0 0 1-3.1 5.4H5.9a3.6 3.6 0 0 1-3.1-5.4z"/>',
  reviewer: '<path d="M9.5 2.5h9a4 4 0 0 1 3.4 2l3.6 7.3a5 5 0 0 1 0 4.4l-3.6 7.3a4 4 0 0 1-3.4 2h-9a4 4 0 0 1-3.4-2l-3.6-7.3a5 5 0 0 1 0-4.4l3.6-7.3a4 4 0 0 1 3.4-2z"/>',
  // The factory's own code: not an agent, so it is grey.
  factory: '<rect x="2" y="6" width="24" height="17" rx="5"/>',
};
const bars = (a, b, y) => `<rect x="${a}" y="${y}" width="3" height="7" rx="1.5"/><rect x="${b}" y="${y}" width="3" height="7" rx="1.5"/>`;
const EYES = {
  idle: '<rect x="8" y="14" width="4.5" height="1.8" rx=".9"/><rect x="15.500" y="14" width="4.500" height="1.8" rx=".9"/>',
  work: bars(12.5, 18, 10.5),
  done: '<path d="M8 15.600a2.300 2.300 0 0 1 4.500 0M15.500 15.600a2.300 2.300 0 0 1 4.500 0"/>',
  need: '<circle cx="10.300" cy="14.500" r="2.400"/><circle cx="17.700" cy="14.500" r="2.400"/>',
};
/** state: idle, work, need or done. The words beside it always say the same thing. */
export const character = (role, state, size = 28) => drawing(
  `<g class="body">${SHAPES[role]}</g><g class="eyes">${role === 'builder' && state === 'work' ? bars(11.8, 16.6, 12.8) : EYES[state]}</g>${state === 'need' ? '<circle class="flag" cx="24" cy="4.500" r="4"/>' : ''}`,
  size, 28, `character ${role} ${state}`);

/** Who has the ticket now. Steps done by code, and stops made by code, belong to the factory itself. */
export function holder(s, questions) {
  if (s.status === 'waiting') return [questions.find((q) => q.session === s.id)?.role ?? 'factory', 'need'];
  if (s.status === 'running') return [STAGE_ROLE[s.stage] ?? 'factory', 'work'];
  if (s.status === 'done') return ['reviewer', s.cleared || s.pr_state === 'closed' ? 'idle' : 'done'];
  return [STAGE_ROLE[s.stage] ?? 'factory', 'idle'];
}
/** Finished and still waiting for you. */
export const isReady = (s) => s.status === 'done' && !s.pr_state && !s.cleared;

const ICONS = {
  light: '<circle cx="8" cy="8" r="2.800"/><path d="M8 1.800v1.200M8 13v1.200M1.800 8H3M13 8h1.200M3.600 3.600l.900.900M11.500 11.500l.900.900M12.400 3.600l-.900.900M4.500 11.500l-.900.900"/>', dark: '<path d="M13.500 9.600A5.900 5.900 0 0 1 6.400 2.500a5.900 5.900 0 1 0 7.100 7.100z"/>',
  back: '<path d="M13 8H3.500M7.500 4 3.500 8l4 4"/>',
  tickets: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>', needs: '<path d="M2.5 9.5 4 3.5h8l1.5 6v3h-11zM2.5 9.5H6l1 1.5h2l1-1.5h3.500"/>',
  ready: '<circle cx="8" cy="8" r="5.500"/><path d="m5.700 8.200 1.600 1.600 3-3.400"/>', settings: '<path d="M2.500 5h6M11.500 5h2M2.500 11h2M7.500 11h6"/><circle cx="10" cy="5" r="1.500"/><circle cx="6" cy="11" r="1.500"/>',
};
export const icon = (name) => drawing(ICONS[name], 16, 16, 'icon');
export const PLACES = { '/': 'tickets', '/needs-you': 'needs', '/ready': 'ready', '/settings': 'settings' };

/* Light or dark. The system decides until someone picks one; the choice is kept in this browser. */
const night = matchMedia('(prefers-color-scheme: dark)'), html = document.documentElement, switches = [];
const showTheme = () => { const now = html.dataset.theme || (night.matches ? 'dark' : 'light'); for (const [name, b] of switches) b.setAttribute('aria-pressed', String(name === now)); };
night.addEventListener('change', showTheme);
addEventListener('storage', (e) => { if (e.key === 'theme') { html.dataset.theme = e.newValue ?? ''; showTheme(); } });
function themeSwitch() {
  const option = (name, label) => {
    const b = h('button', { type: 'button', title: label, 'aria-label': label, onclick: () => { html.dataset.theme = name; try { localStorage.setItem('theme', name); } catch { /* kept until the page closes */ } showTheme(); } }, icon(name), h('span', {}, label));
    switches.push([name, b]);
    return b;
  };
  const el = h('div', { className: 'themes', role: 'group', 'aria-label': 'Theme' }, option('light', 'Light'), option('dark', 'Dark'));
  showTheme();
  return el;
}

/** The same on every page: where to go, and what each agent is doing. */
export function sidebar() {
  const count = { needs: h('span', { className: 'count' }), ready: h('span', { className: 'count' }) };
  const link = (href, key, name) => { const a = h('a', { href }, icon(key), h('span', {}, name), count[key]); a.dataset.place = key; return a; };
  const agents = h('ul', { className: 'agents' });
  const el = h('aside', { className: 'side' },
    h('nav', { className: 'places', 'aria-label': 'Main' }, link('/', 'tickets', 'Tickets'), link('/needs-you', 'needs', 'Needs you'), link('/ready', 'ready', 'Ready'), link('/settings', 'settings', 'Settings')),
    h('section', { className: 'team', 'aria-label': 'Agents' }, h('h2', {}, 'Agents'), agents), themeSwitch());
  let drawn = '';
  return {
    el,
    at(place) { for (const a of el.querySelectorAll('nav a')) if (a.dataset.place === place) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); },
    draw({ sessions, questions }) {
      const waiting = sessions.filter((s) => s.status === 'waiting').length;
      count.needs.textContent = waiting || ''; count.needs.classList.toggle('need', waiting > 0);
      count.ready.textContent = sessions.filter(isReady).length || '';
      const held = sessions.map((s) => [s, ...holder(s, questions)]);
      const list = Object.keys(ROLES).map((role) => {
        const state = ['need', 'work'].find((x) => held.some(([, r, st]) => r === role && st === x)) ?? 'idle';
        const on = state === 'idle' ? [] : held.filter(([, r, st]) => r === role && st === state).map(([s]) => s);
        const where = on.length === 1 ? on[0].ref : `${on.length} tickets`;
        return { role, state, id: on.length === 1 && location.pathname !== `/t/${on[0].id}` ? on[0].id : 0, text: state === 'need' ? `Needs you, ${where}` : state === 'work' ? `Working, ${where}` : 'Idle' };
      });
      const sign = JSON.stringify(list);
      if (sign === drawn) return;
      drawn = sign;
      agents.replaceChildren(...list.map((a) => h('li', {}, h(a.id ? 'a' : 'div', { className: `agent ${a.state}`, ...(a.id ? { href: `/t/${a.id}` } : {}) },
        character(a.role, a.state), h('span', {}, h('b', {}, ROLES[a.role]), h('small', { title: a.text }, a.text))))));
    },
  };
}
