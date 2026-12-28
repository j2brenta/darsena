import { h } from './dom.js';
import { act, api, clock, dayName, inline, money, plural, safeLink, span } from './lib.js';
import { character, DOING, holder, isReady, JOBS, ROLES } from './roster.js';

/** The last thing an agent did, in words. */
function stepText({ name, input }) {
  let i = {};
  try { i = JSON.parse(input); } catch { /* cut short because it was long */ }
  const file = String(i.file_path ?? i.notebook_path ?? '').split('/').pop();
  if (file) return `${name === 'Read' ? 'Reading' : name === 'Write' ? 'Writing' : 'Editing'} ${file}`;
  if (name === 'Bash' && i.command) return `Running ${i.command.split('\n')[0]}`;
  if (i.pattern) return `Searching for ${i.pattern}`;
  return `Using ${name.replace(/^mcp__/, '').replaceAll('__', ' ')}`;
}

/** The right side answers "what should I look at next?": questions, then finished tickets, then work in progress.
 *  An area with nothing in it is left out, except today's merged tickets. */
export function nextPanel(cards, openDialog) {
  const area = (kind, ...body) => {
    const title = h('span', {}), count = h('span', { className: 'soft' });
    const el = h('section', { className: `area ${kind}` }, h('h2', { className: 'band' }, title, count), ...body);
    return { el, name(text, n) { title.textContent = text; count.textContent = n || ''; } };
  };
  const hands = h('div', {}), problem = h('p', { className: 'soft note' }), rows = h('div', {}), quiet = h('div', {}), done = h('div', {});
  const asks = area('asking', cards), ready = area('ready', hands, problem), work = area('working', rows), idle = area('idle', quiet), merged = area('merged', done);
  const el = h('aside', { className: 'next', 'aria-label': 'What to look at next' }, asks.el, ready.el, work.el, idle.el, merged.el);
  /** Rebuilds a part only when what it shows has changed. */
  const drawn = new Map();
  const part = (box, data, build) => { const sign = JSON.stringify(data); if (drawn.get(box) !== sign) { drawn.set(box, sign); box.replaceChildren(...build()); } };

  function hand(s) {
    const { checks = [], requirements, nits, look = [], built } = s.handover ?? {}, oops = h('p', { className: 'problem', role: 'alert' }), pr = safeLink(s.pr_url);
    const names = checks.map((c) => c.name), failed = checks.filter((c) => !c.ok).map((c) => c.name);
    const list = (x) => x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`;
    const first = (t) => t[0].toUpperCase() + t.slice(1);
    const fact = (name, ...value) => h('div', {}, h('dt', {}, name), h('dd', {}, ...value));
    const d = h('details', { className: 'hand', name: 'ready' },
      h('summary', {}, character('reviewer', 'done'), h('span', {}, h('small', {}, `${s.ref}, finished ${dayName(s.active) === 'Today' ? clock(s.active) : dayName(s.active).replace('Yest', 'yest')}`), h('h3', {}, inline(s.title)))),
      h('div', { className: 'inside' },
        s.handover && h('dl', { className: 'sheet' },
          names.length > 0 && fact('Checks', failed.length ? h('span', { className: 'problem' }, `${first(list(failed))} failed`) : `${first(list(names))} passed`),
          requirements > 0 && fact('Requirements', `${requirements}, all confirmed by the reviewer`),
          look.length > 0 && fact('Look closely at', look.map((x, i) => [i > 0 && ', ', h('a', { className: 'look', href: `/t/${s.id}#${x}` }, x)])),
          fact('Minor notes', nits ? `${nits}, not fixed` : 'None'),
          fact('Estimated spend', money(s.spent), s.returns > 0 && `, ${plural(s.returns, 'return', 'returns')} to build`)),
        built && h('details', {}, h('summary', {}, 'What the builder says it did'), h('p', { className: 'told' }, inline(built))),
        h('div', { className: 'sendrow' }, h('a', { className: 'button main', href: `/t/${s.id}` }, 'Open review'), pr && h('a', { className: 'button', href: pr, target: '_blank', rel: 'noreferrer' }, 'Open PR'),
          'cleared' in s && h('button', { onclick: (e) => act(e.target, oops, () => api('POST', `/api/sessions/${s.id}/clear`)) }, 'Done with this')), oops));
    d.dataset.id = s.id;
    return d;
  }

  const live = new Map();
  function worker(s, questions) {
    const [role] = holder(s, questions), step = h('small', {}), time = h('span', { className: 'soft' });
    live.set(s.id, { step, time, started: s.now?.started });
    return h('a', { className: 'worker', href: `/t/${s.id}` }, character(role, 'work'), h('span', {}, h('b', {}, `${ROLES[role] ?? 'The factory'}, ${s.ref}`), step), time);
  }
  const say = (s) => {
    const l = live.get(s.id);
    if (!l) return;
    const text = s.now?.step ? stepText(s.now.step) : DOING[s.stage];
    if (l.step.textContent !== text) l.step.textContent = l.step.title = text;
    l.time.textContent = s.now ? span(Date.now() - s.now.started) : '';
  };
  let running = [];
  setInterval(() => { if (el.isConnected) running.forEach(say); }, 5000);

  function startBox(repos) {
    const oops = h('p', { className: 'problem', role: 'alert' });
    const ref = h('input', { name: 'ref', autocomplete: 'off', placeholder: 'Linear or Jira link', 'aria-label': 'Ticket link' }), repo = h('select', { 'aria-label': 'Repository', hidden: repos.length < 2 }, repos.map((r) => h('option', { value: r.id }, r.name)));
    const go = h('button', { className: 'main', type: 'submit' }, 'Start');
    return h('form', { className: 'quick', onsubmit: (e) => {
      e.preventDefault();
      const source = /linear\.app/.test(ref.value) ? 'linear' : /atlassian\.net|\/browse\//.test(ref.value) ? 'jira' : '';
      // A bare key does not say which system it is from, so ask.
      if (!source) return openDialog(ref.value.trim());
      act(go, oops, async () => { await api('POST', '/api/sessions', { source, ref: ref.value, repoId: Number(repo.value) }); ref.value = ''; });
    } }, h('div', { className: 'oneline' }, ref, go), repo, oops);
  }

  return {
    el,
    /** Shows an agent's newest step at once, without asking the server again. */
    event(state, m) { const s = state.sessions.find((x) => x.id === m.session); if (m.event.kind === 'tool' && s?.now) { s.now.step = m.event.body; say(s); } },
    draw({ sessions, questions, repos, prProblem }) {
      const finished = sessions.filter(isReady).reverse(), queued = sessions.filter((s) => s.status === 'queued').length;
      running = sessions.filter((s) => s.status === 'running');
      asks.el.hidden = !questions.length; asks.name('Questions for you', questions.length);

      ready.el.hidden = !finished.length; ready.name('Ready for you', finished.length);
      part(hands, [questions.length > 0, finished.map((s) => [s.id, s.active, s.handover])], () => {
        const open = hands.querySelector('details[open]')?.dataset.id, all = finished.map(hand);
        // A question comes first, so finished tickets wait folded under it.
        const pick = all.find((d) => d.dataset.id === open) ?? (questions.length ? undefined : all[0]);
        if (pick) pick.open = true;
        return all;
      });
      problem.hidden = !prProblem; problem.title = prProblem ?? '';
      problem.textContent = 'GitHub could not be asked about these PRs, so one you have merged may still be listed.';

      work.el.hidden = !running.length && !queued; work.name('Working now', running.length);
      part(rows, [running.map((s) => [s.id, s.stage, s.now?.started]), queued], () => { live.clear(); return [...running.map((s) => worker(s, questions)), queued ? h('p', { className: 'soft note' }, `${plural(queued, 'ticket is', 'tickets are')} waiting for a slot.`) : '']; });
      running.forEach(say);

      idle.el.hidden = questions.length + finished.length + running.length + queued > 0; idle.name(repos.length ? 'Start a ticket' : 'Who does what');
      part(quiet, repos.map((r) => [r.id, r.name]), () => [repos.length ? startBox(repos) : '', h('ul', { className: 'cast' }, Object.keys(ROLES).map((r) => h('li', {}, character(r, 'done'), h('span', {}, h('b', {}, ROLES[r]), h('small', {}, JOBS[r])))))]);

      const today = sessions.filter((s) => s.pr_state === 'merged' && dayName(s.pr_ended) === 'Today').sort((a, b) => b.pr_ended - a.pr_ended);
      merged.name('Merged today', today.length);
      part(done, today.map((s) => [s.id, s.title, s.pr_ended]), () => today.length ? today.map((s) => h('a', { className: 'worker', href: `/t/${s.id}` }, character('reviewer', 'done'), h('span', {}, h('b', { title: s.title }, s.title.replaceAll('`', '')), h('small', {}, `${s.ref}, ${money(s.spent)}`)), h('span', { className: 'soft' }, clock(s.pr_ended)))) : [h('p', { className: 'soft note' }, 'None yet. Tickets appear here when you merge their PR.')]);
    },
  };
}
