import { h } from './dom.js';
import { act, api, clock, dayName, inline, money, OFFLINE, plural, safeLink, span, stamp } from './lib.js';
import { nextPanel } from './next.js';
import { character, DOING, holder, icon, isReady, PLACES, ROLES, sidebar } from './roster.js';

const STATIONS = [
  ['Intake', ['intake', 'validate']], ['Tests', ['tests', 'test_review']], ['Red check', ['red']], ['Build', ['build']],
  ['Checks', ['checks', 'review']], ['PR', ['pr', 'pr_review']], ['Ready', ['ready']],
];
/** Who does the work at each station, for the colour of its bar. */
const CREW = ['checker', 'tester', 'factory', 'builder', 'reviewer', 'reviewer', 'finish'];
const STATUS = { queued: 'Waiting for a slot', waiting: 'Needs you', paused: 'Stopped', handed_over: 'With you', done: 'Ready for you', dropped: 'Dropped' };

const station = (s) => STATIONS.findIndex(([, stages]) => stages.includes(s.stage));
const doing = (s) => s.status === 'running' ? DOING[s.stage] : s.status !== 'done' || isReady(s) ? STATUS[s.status] : { merged: 'Merged', closed: 'PR closed without merging' }[s.pr_state] ?? 'Done';
const stationNames = () => h('div', { className: 'rail names', 'aria-hidden': 'true' }, STATIONS.map(([n]) => h('span', {}, n)));
function rail(s) {
  const at = station(s);
  return h('div', { className: 'rail', role: 'img', 'aria-label': `Station ${STATIONS[at][0]}, ${at + 1} of 7` }, STATIONS.map((_, i) => h('i', { className: `${CREW[i]} ${i < at ? 'past' : i === at ? 'here' : ''}` })));
}

const diffLines = (text) => text.split('\n').map((l) => h('span', { className: l.startsWith('diff --git') ? 'file' : /^\+(?!\+\+)/.test(l) ? 'add' : /^-(?!--)/.test(l) ? 'del' : '' }, l));
const codeLines = (lines) => h('div', { className: 'code', tabIndex: 0 }, lines.map((l) => h('div', { className: l.mark ? 'mark' : l.changed ? 'new' : '' }, h('i', {}, String(l.n)), h('span', {}, l.text || ' '))));

/** What the question is about, so it can be answered without opening the ticket. The first item is open. */
const evidence = (items) => items.map((e, i) => h('details', { className: 'proof', open: i === 0 }, h('summary', {}, h('b', {}, e.title), e.note && h('span', {}, inline(e.note))),
  e.kind === 'code' ? codeLines(e.lines) : h('pre', { className: e.kind === 'diff' ? 'diff' : '', tabIndex: 0 }, e.kind === 'diff' ? diffLines(e.text) : e.text)));

/* A question is built once and then left alone, so a half-written answer survives live updates. */
function questionCard(q, onTicketPage = false) {
  let choice = q.recommended;
  const problem = h('span', { className: 'problem', role: 'alert' });
  const send = h('button', { className: 'main', type: 'submit' });
  const label = () => { const o = q.options[choice]; send.textContent = !o || o.action === 'reply' ? 'Send answer' : o.label; };
  const note = h('textarea', { placeholder: q.kind === 'agent' ? 'Add detail, or answer in your own words' : 'Add a note for the agent', 'aria-label': 'Your note' });
  const radio = (i, title, detail, tag) => h('label', { className: 'choice' },
    h('input', { type: 'radio', name: `q${q.id}`, checked: i === choice, onchange: () => { choice = i; label(); if (i === null) note.focus(); } }),
    h('span', {}, h('b', {}, title), tag && h('em', {}, 'Recommended'), detail && h('small', {}, detail)));
  label();
  const when = dayName(q.created) === 'Today' ? clock(q.created) : stamp(q.created);
  return h('details', { className: 'ask', name: 'questions' },
    h('summary', {}, character(q.role ?? 'factory', 'need'), h('span', {}, h('small', {}, `${q.role ? ROLES[q.role] : 'The factory stopped'}${onTicketPage ? '' : `, ${q.ref}`}, ${when}`), h('h3', {}, inline(q.problem)))),
    h('form', { onsubmit: (e) => { e.preventDefault(); act(send, problem, () => api('POST', `/api/questions/${q.id}/answer`, { choice, text: note.value })); } },
      !onTicketPage && h('a', { href: `/t/${q.session}` }, `Open ${q.title === q.ref ? 'the ticket' : q.title}`),
      q.context && h('div', { className: 'context', tabIndex: 0 }, inline(q.context)),
      evidence(q.evidence ?? []),
      h('fieldset', {}, h('legend', {}, 'Your answer'),
        q.options.map((o, i) => radio(i, o.label, o.detail, i === q.recommended)), q.kind === 'agent' && radio(null, 'Something else', 'Write it below.')),
      q.reason && h('p', { className: 'soft' }, `Why it is recommended: ${q.reason}`),
      note, h('div', { className: 'sendrow' }, send, problem)));
}
/** Adds new questions and removes answered ones without touching the rest. One is always open. */
function syncCards(box, questions, onTicketPage) {
  const ids = new Set(questions.map((q) => String(q.id)));
  let answered = false;
  for (const el of [...box.querySelectorAll('.ask')]) if (!ids.has(el.dataset.id)) { answered ||= el.open; el.remove(); }
  for (const q of questions) if (!box.querySelector(`[data-id="${q.id}"]`)) { const c = questionCard(q, onTicketPage); c.dataset.id = q.id; box.append(c); }
  const first = box.querySelector('.ask');
  if (first && !box.dataset.ready) first.open = true;
  // After an answer, move on to the next question.
  if (first && answered) { first.open = true; if (document.activeElement === document.body) first.querySelector('summary').focus(); }
  box.dataset.ready = first ? '1' : '';
}

function ticketDialog(repos, given = '') {
  let source = 'linear';
  const problem = h('p', { className: 'problem', role: 'alert' });
  const ref = h('input', { name: 'ref', autocomplete: 'off', value: given });
  const EXAMPLE = { linear: 'https://linear.app/team/issue/ENG-123 or ENG-123', jira: 'https://team.atlassian.net/browse/ENG-123 or ENG-123' };
  const key = h('input', { name: 'key', placeholder: 'ENG-123' }), title = h('input', { name: 'title' }), body = h('textarea', { name: 'body', rows: 9 });
  const repo = h('select', {}, repos.map((r) => h('option', { value: r.id }, r.name)));
  const byRef = h('label', { className: 'field' }, 'Ticket link or key', ref);
  const pasted = h('div', { className: 'stack', hidden: true }, h('label', { className: 'field' }, 'Title', title), h('label', { className: 'field' }, 'Description', body), h('label', { className: 'field' }, 'Key', h('small', {}, 'Optional. Used in the branch and PR title.'), key));
  const seg = h('div', { className: 'segments' });
  const choose = (s) => { source = s; ref.placeholder = EXAMPLE[s] ?? ''; byRef.hidden = s === 'pasted'; pasted.hidden = s !== 'pasted'; for (const b of seg.children) b.setAttribute('aria-pressed', b.dataset.s === s); };
  seg.append(...[['linear', 'Linear'], ['jira', 'Jira'], ['pasted', 'Paste the text']].map(([s, l]) => { const b = h('button', { type: 'button', onclick: () => { choose(s); (s === 'pasted' ? title : ref).focus(); } }, l); b.dataset.s = s; return b; }));
  ref.addEventListener('input', () => { if (/linear\.app/.test(ref.value)) choose('linear'); if (/atlassian\.net|\/browse\//.test(ref.value)) choose('jira'); });
  choose(source);
  const go = h('button', { className: 'main', type: 'submit' }, 'Start ticket');
  const d = h('dialog', { 'aria-labelledby': 'start-title', onclose: () => d.remove() }, h('form', { onsubmit: (e) => { e.preventDefault(); act(go, problem, async () => { await api('POST', '/api/sessions', { source, ref: ref.value, key: key.value, title: title.value, body: body.value, repoId: Number(repo.value) }); d.close(); }); } },
    h('h2', { id: 'start-title' }, 'Start a ticket'), seg, byRef, pasted, h('label', { className: 'field' }, 'Repository', repo), problem,
    h('div', { className: 'sendrow' }, go, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'))));
  document.body.append(d);
  d.showModal();
  ref.focus();
}

const unanswered = (state) => (state.questions.length ? `(${state.questions.length}) ` : '');

/** Every page: the sidebar, and one panel with a header. */
function page(root, place, title, side, ...body) {
  side.at(place);
  root.append(h('div', { className: 'shell' }, side.el, h('main', { className: 'panel' }, h('header', { className: 'head' }, ...title), ...body)));
}

/* Tickets, and the same list narrowed to "Needs you" or "Ready" */
const LISTS = {
  tickets: ['Tickets', () => true, 'No tickets yet', 'Start one with a Linear or Jira link, or paste its text.'],
  needs: ['Needs you', (s) => s.status === 'waiting', 'Nothing needs you', 'When an agent has a question, it appears here and on the right.'],
  ready: ['Ready', isReady, 'Nothing is ready yet', 'Finished tickets appear here with a pull request for you to review.'],
};
function home(root) {
  let state, drawn = '';
  const where = () => PLACES[location.pathname] ?? 'tickets';
  const side = sidebar();
  const title = h('h1', { tabIndex: -1 }), slots = h('span', { className: 'soft' });
  const start = h('button', { className: 'main', disabled: true, onclick: () => ticketDialog(state.repos) }, 'Start a ticket');
  const list = h('section', { className: 'board', 'aria-label': 'Tickets by day' });
  const cards = h('div', {}), next = nextPanel(cards, (given) => ticketDialog(state.repos, given));
  page(root, where(), [title, slots, start], side, h('div', { className: 'split' }, list, next.el));

  const row = (s) => {
    const [role, look] = holder(s, state.questions);
    return h('a', { className: `row ticket is-${s.status}`, href: `/t/${s.id}` }, character(role, look),
      h('span', { className: 'what' }, h('b', { title: s.title }, s.title.replaceAll('`', '')), h('small', {}, `${s.ref}, `, s.stage !== 'ready' && h('span', { className: 'at' }, `${STATIONS[station(s)][0]}, `), h('span', { className: 'status' }, doing(s)))),
      rail(s), h('span', { className: 'cost' }, h('span', {}, clock(s.active)), h('small', { title: 'Estimated spend' }, money(s.spent), s.returns > 0 && `, ${plural(s.returns, 'return', 'returns')}`)));
  };
  const empty = (name, text) => h('div', { className: 'empty' }, h('h2', {}, name), h('p', {}, text));

  function draw() {
    const { sessions, questions, repos, settings } = state, place = where(), [name, keep, none, hint] = LISTS[place];
    if (root.isConnected) document.title = `${unanswered(state)}Software factory`;
    side.at(place); side.draw(state);
    title.textContent = name;
    slots.textContent = `${state.running} of ${plural(settings.concurrency, 'slot', 'slots')} busy`;
    start.disabled = !repos.length;
    syncCards(cards, questions, false);
    next.draw(state);

    const shown = sessions.filter(keep);
    const sign = JSON.stringify([place, repos.length > 0, dayName(Date.now()), shown, questions.map((q) => [q.id, q.role])]);
    if (sign === drawn) return;
    drawn = sign;
    const focus = list.contains(document.activeElement) && document.activeElement.getAttribute('href');
    if (!repos.length) {
      const e = empty('Add a repository first', 'The factory needs to know which repository to work in and how to run its tests.');
      e.append(h('a', { className: 'button main', href: '/settings' }, 'Add a repository'));
      list.replaceChildren(e);
    } else if (!shown.length) {
      list.replaceChildren(empty(none, hint));
    } else {
      list.replaceChildren(h('div', { className: 'row columns', 'aria-hidden': 'true' }, h('span', {}), h('span', {}, 'Ticket'), stationNames(), h('span', { className: 'cost' }, 'Updated, spend')),
        ...[...Map.groupBy(shown, (s) => dayName(s.active))].flatMap(([day, tickets]) => [h('h2', { className: 'day' }, day), ...tickets.map(row)]));
    }
    if (focus) list.querySelector(`a[href="${focus}"]`)?.focus();
  }
  const refresh = async () => { state = await api('GET', '/api/state'); draw(); };
  refresh.event = (m) => { if (state) next.event(state, m); };
  return refresh;
}

/** Enough Markdown to read agent messages: code blocks, inline code and bold. */
function prose(text) {
  return text.split(/```[^\n]*\n([\s\S]*?)```/).map((part, i) => i % 2 ? h('pre', {}, part.trimEnd()) : part.trim() && h('div', { className: 'say' },
    inline(part.trim())));
}
function toolLine(b, dir) {
  let input = {};
  try { input = JSON.parse(b.input); } catch { /* cut short because it was long */ }
  const what = input.command ?? input.file_path ?? input.pattern ?? input.query ?? input.skill ?? '';
  return h('details', { className: `tool${b.nested ? ' nested' : ''}` }, h('summary', {}, h('b', {}, b.name.replace(/^mcp__/, '').replaceAll('__', ' ')), ` ${String(what).replaceAll(`${dir}/`, '').slice(0, 160)}`), h('pre', {}, Object.keys(input).length ? JSON.stringify(input, null, 2) : b.input));
}

/* Ticket page */
function ticket(root, id) {
  let s, tab, picked = null, shown = null, tools = new Map();
  const side = sidebar(), title = h('h1', { tabIndex: -1 }), acts = h('div', { className: 'acts' }), who = h('span', { className: 'who' });
  const facts = h('div', { className: 'facts' }), track = h('div', { className: 'track' }), asks = h('div', { className: 'asks' });
  const tabs = h('div', { className: 'tabs', role: 'tablist', 'aria-label': 'About this ticket' }), pane = h('div', { role: 'tabpanel' });
  const runs = h('nav', { className: 'runs', 'aria-label': 'Agent chats' }), term = h('div', { className: 'term' }), talk = h('div', { className: 'talk' });
  const chat = h('div', { className: 'chat' }, runs, h('section', {}, term, talk));
  const problem = h('p', { className: 'problem', role: 'alert' });
  const body = h('div', { className: 'body' }, problem, facts, track, asks, tabs, pane), opened = new Set();
  const back = h('a', { className: 'back', href: cameFrom, 'aria-label': 'Back to the list' }, icon('back'));
  page(root, 'tickets', [back, who, title, acts], side, body);

  function addEvent(e) {
    const b = e.body;
    if (e.kind === 'prompt') talk.append(h('details', { className: 'sent' }, h('summary', {}, `Factory to agent, ${clock(e.ts)}`), h('pre', {}, b.text)));
    else if (e.kind === 'text') { const d = h('div', { className: b.nested ? 'nested stack' : 'stack' }); d.append(...prose(b.text).filter(Boolean)); talk.append(d); }
    else if (e.kind === 'tool') { const t = toolLine(b, s.worktree); tools.set(b.id, t); talk.append(t); }
    else if (e.kind === 'result') { const t = tools.get(b.id); (t ?? talk).append(h('pre', {}, b.text || '(no output)')); if (b.error && t) t.firstChild.append(h('span', { className: 'problem' }, ' failed')); }
    else if (e.kind === 'denied') talk.append(h('p', { className: 'soft' }, `${b.tool} was refused: agents may only edit the working copy and run the configured commands.`));
    else if (e.kind === 'error') talk.append(h('p', { className: 'problem' }, b.text));
    else if (e.kind === 'output') talk.append(h('div', { className: 'final' }, h('h3', {}, b.status === 'done' ? 'Result' : 'Stopped to ask'), ...prose(b.summary ?? '').filter(Boolean), h('details', {}, h('summary', { className: 'soft' }, 'Full result'), h('pre', {}, JSON.stringify(b, null, 2)))));
  }
  async function showRun(run) {
    if (!run) return talk.replaceChildren(h('p', { className: 'soft' }, 'No agent has started on this ticket yet.'));
    if (shown !== run.id) {
      shown = run.id;
      const events = await api('GET', `/api/runs/${run.id}/events`).catch((e) => { shown = null; throw e; });
      if (shown !== run.id) return;
      tools = new Map(); talk.replaceChildren(); talk.dataset.last = 0;
      for (const e of events) { addEvent(e); talk.dataset.last = e.id; }
    }
    const cmd = s.worktree && `cd ${/^[\w./-]+$/.test(s.worktree) ? s.worktree : `'${s.worktree}'`} && claude --resume ${run.claude_sid}`;
    if (!cmd) term.replaceChildren(h('span', { className: 'soft' }, 'The working copy is gone, so this chat can only be read here.'));
    else if (['running', 'queued'].includes(s.status)) term.replaceChildren(h('span', { className: 'soft' }, 'Stop the ticket to continue this chat in your terminal.'));
    else if (term.dataset.cmd !== cmd || !term.querySelector('code')) {
      const copy = h('button', { onclick: async () => { await navigator.clipboard.writeText(cmd); copy.textContent = 'Copied'; setTimeout(() => (copy.textContent = 'Copy'), 1500); } }, 'Copy');
      term.replaceChildren(h('span', {}, 'Continue this chat in your terminal:'), h('code', {}, cmd), copy);
    }
    term.dataset.cmd = cmd;
  }

  function reviewPane() {
    const r = s.review;
    if (!r) return h('div', {}, h('p', { className: 'soft' }, 'Each requirement appears here next to its tests and code once the code review passes.'));
    const repo = /^https:\/\/github\.com\/[^/]+\/[^/]+(?=\/pull\/)/.exec(s.pr_url ?? '')?.[0];
    const piece = (x) => {
      const a = x.lines[0]?.n, z = x.lines.at(-1)?.n, name = a ? `${x.file}:${a}${z > a ? `-${z}` : ''}` : x.file;
      return h('figure', {}, h('figcaption', {}, repo && a && s.status === 'done' ? h('a', { href: `${repo}/blob/${r.sha}/${x.file.split('/').map(encodeURIComponent).join('/')}#L${a}-L${z}`, target: '_blank', rel: 'noreferrer' }, name) : h('b', {}, name), x.note && h('span', {}, inline(x.note))), x.lines.length > 0 && codeLines(x.lines));
    };
    const side = (title, items, none) => h('div', { className: 'part' }, h('h4', {}, title), items.length ? items.map(piece) : h('p', {}, h('span', { className: 'look' }, none)));
    const open = r.requirements.filter((q) => !q.tests.length || !q.code.length || q.missing.length).map((q) => q.id);
    return h('div', { className: 'stack' },
      h('div', { className: 'lead' }, !r.sha
        ? h('p', {}, 'This ticket was reviewed before the factory recorded line numbers, so only the reviewer’s words are here. Use Changes to see the code.')
        : [h('p', {}, open.length ? [h('span', { className: 'look' }, 'Look closely at'), ' ', open.map((x, i) => [i > 0 && ', ', h('a', { href: `#${x}` }, x)]), '. The reviewer pointed to no test, no code, or lines that do not exist.'] : `The reviewer pointed to a test and code for ${r.requirements.length === 1 ? 'the requirement' : `all ${r.requirements.length} requirements`}. Check that each one shows what it claims.`),
          h('p', { className: 'soft' }, `Version ${r.sha.slice(0, 7)}. Green line numbers are new or edited in this change.${s.status === 'done' ? '' : ' The ticket has not finished, so this may not be the final version.'}`)]),
      r.requirements.map((q) => h('section', { id: q.id, className: `req${r.sha ? '' : ' words'}` }, h('div', { className: 'claim' }, h('h3', {}, q.id), h('p', {}, inline(q.text)), q.evidence && h('p', { className: 'soft' }, 'Reviewer: ', inline(q.evidence)), q.missing.length > 0 && h('p', { className: 'problem' }, `The reviewer also cited lines that do not exist: ${q.missing.join(', ')}`)),
        r.sha && side('Tests', q.tests, 'No test cited'), r.sha && side('Code', q.code, 'No code cited'))),
      r.sha && h('section', { className: 'loose' }, h('h3', {}, 'Changed code that no requirement points to'),
        h('p', { className: 'soft' }, r.loose.length ? 'It may be supporting code, or something the ticket did not ask for.' : 'None. Every changed production line is shown above, apart from imports and brackets.'), r.loose.map(piece)));
  }

  const panes = {
    review: ['Review', reviewPane],
    chat: ['Chats', () => {
      const last = s.runs.at(-1)?.id, sign = JSON.stringify(s.runs.map((r) => [r.id, r.status]));
      if (runs.dataset.sign !== sign) {
        runs.dataset.sign = sign;
        runs.replaceChildren(...s.runs.map((r) => {
          const b = h('button', { onclick: () => { picked = r.id === s.runs.at(-1).id ? null : r.id; draw(); } },
            character(r.role, r.status === 'running' ? 'work' : 'idle'), h('span', {}, h('b', {}, ROLES[r.role]), h('small', {}, DOING[r.stage]), h('small', { className: r.status === 'error' ? 'problem' : '' }, r.status === 'running' ? 'Working now' : r.status === 'ok' ? `${clock(r.started)}, ${span(r.ended - r.started)}` : r.status === 'error' ? 'Failed' : 'Interrupted')));
          b.dataset.run = r.id;
          return b;
        }));
      }
      for (const b of runs.children) b.setAttribute('aria-current', String(Number(b.dataset.run) === (picked ?? last)));
      showRun(s.runs.find((r) => r.id === picked) ?? s.runs.at(-1)).catch(fail);
      return chat;
    }],
    ticket: ['Ticket', () => {
      const list = (title, items) => items?.length ? h('section', {}, h('h3', {}, title), h('ul', {}, items.map((x) => h('li', {}, x)))) : null;
      return h('div', { className: 'stack' }, list('Requirements', s.requirements?.map((r) => `${r.id}: ${r.text}`)), list('Your decisions', s.decisions), list('Locked test files', s.testFiles), list('Minor review notes, not fixed', s.nits?.map((n) => `${n.title}${n.file ? ` (${n.file})` : ''}: ${n.detail}`)),
        h('section', {}, h('h3', {}, 'Ticket text'), s.ticket ? h('pre', {}, [s.ticket.body, s.ticket.comments && `Comments\n\n${s.ticket.comments}`].filter(Boolean).join('\n\n')) : h('p', { className: 'soft' }, 'Not read yet.')));
    }],
    checks: ['Test and lint runs', () => h('div', { className: 'stack' }, s.checks.length ? [...s.checks].reverse().map((c) => h('details', { className: 'checkrow', open: opened.has(c.id), ontoggle: (e) => (e.target.open ? opened.add(c.id) : opened.delete(c.id)) }, h('summary', {}, h('span', { className: `res ${c.ok ? 'good' : 'bad'}` }, c.ok ? 'Passed' : 'Failed'), h('span', {}, c.name), h('span', { className: 'soft num' }, `${clock(c.started)}, ${span(c.ended - c.started)}`)), h('pre', {}, `$ ${c.command}\n\n${c.output}`))) : h('p', { className: 'soft' }, 'Nothing has been run yet.'))],
    diff: ['Changes', () => {
      const box = h('pre', { className: 'diff' }, 'Loading');
      api('GET', `/api/sessions/${id}/diff`).then(({ diff }) => box.replaceChildren(...(diff ? diffLines(diff) : ['No changes yet.']))).catch((e) => (box.textContent = e.message));
      return h('div', {}, box);
    }],
    history: ['History', () => h('div', {}, h('div', { className: 'when' }, s.log.flatMap((l) => [h('span', { className: 'soft num' }, stamp(l.ts)), h('span', {}, l.text)])))],
  };

  const openTab = (k) => { tab = k; drawn = ''; draw(); };
  tabs.append(...Object.entries(panes).map(([k, [name]]) => { const b = h('button', { role: 'tab', onclick: () => openTab(k) }, name); b.dataset.tab = k; return b; }));
  tabs.addEventListener('keydown', (e) => {
    const all = [...tabs.children], at = all.indexOf(e.target), to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = all[(to + all.length) % all.length];
    openTab(next.dataset.tab); next.focus();
  });

  let drawn = '', headed = '', pressed = false;
  const button = (text, path, cls) => { const b = h('button', { className: cls, onclick: () => { pressed = true; act(b, problem, () => api('POST', `/api/sessions/${id}/${path}`)); } }, text); return b; };
  /* Redrawn only when it changed: a running ticket updates several times a second, and a button must not be swapped under the pointer. */
  function drawHead(open) {
    const pr = safeLink(s.pr_url), link = safeLink(s.ticket?.url), [role, look] = holder(s, open);
    const sign = JSON.stringify([s.title, s.status, s.stage, s.pr_state, s.cleared, s.branch, s.worktree, pr, link, s.spent, s.spend_limit, s.returns, role, look]);
    if (sign === headed) return;
    headed = sign;
    who.replaceChildren(character(role, look, 32));
    title.replaceChildren(...inline(s.title));
    acts.replaceChildren(...[
      ['running', 'queued'].includes(s.status) && button('Stop', 'stop'), ['paused', 'handed_over'].includes(s.status) && button('Drop the ticket', 'drop', 'warn'),
      s.status === 'done' && s.worktree && button('Delete the working copy', 'cleanup'),
      isReady(s) && 'cleared' in s && button('Done with this', 'clear'), s.cleared && !s.pr_state && button('Put back in Ready', 'unclear'),
      s.status === 'paused' && button('Continue', 'continue', 'main'), s.status === 'handed_over' && button('Hand back to the factory', 'continue', 'main'),
      pr && h('a', { className: isReady(s) ? 'button main' : 'button', href: pr, target: '_blank', rel: 'noreferrer' }, 'Open PR')].filter(Boolean));
    const fact = (name, value) => h('div', {}, h('dt', {}, name), h('dd', {}, value));
    facts.replaceChildren(h('dl', {}, fact('Ticket', link ? h('a', { href: link, target: '_blank', rel: 'noreferrer' }, s.ref) : s.ref), fact('Repository', s.repo.name), s.branch && fact('Branch', s.branch),
      fact('Estimated spend', `${money(s.spent)} of ${money(s.spend_limit)}`), fact('Returns to build', String(s.returns))));
    track.className = `track is-${s.status}`;
    track.replaceChildren(stationNames(), rail(s), h('p', { className: 'status' }, s.stage !== 'ready' && h('span', { className: 'at' }, `${STATIONS[station(s)][0]}, `), doing(s)));
    // Never onto "Drop the ticket", where a second Enter would end it.
    if (pressed && document.activeElement === document.body) (acts.querySelector('.main') ?? title).focus();
    pressed = false;
  }

  function draw() {
    tab ??= s.review && s.status === 'done' ? 'review' : 'chat';
    const open = s.questions.filter((q) => q.status === 'open');
    drawHead(open);
    syncCards(asks, open, true);
    for (const b of tabs.children) { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on) pane.setAttribute('aria-label', b.textContent); }
    // Rebuild a pane only when its content changed, so opened details stay open.
    const sign = tab === 'chat' ? Math.random() : `${tab}${s.checks.length}${s.log.length}${s.stage}${s.status}${s.review?.sha}`;
    pane.className = `pane on-${tab}`;
    if (sign !== drawn) { const el = panes[tab][1](); if (pane.firstChild !== el) pane.replaceChildren(el); drawn = sign; }
  }
  const others = async () => { const state = await api('GET', '/api/state'); side.draw(state); if (root.isConnected) document.title = `${unanswered(state)}${s ? `${s.ref} ${s.title}` : 'No such ticket'}`; };
  const refresh = async () => {
    try { s = await api('GET', `/api/sessions/${id}`); draw(); } catch (e) {
      if (!e.message.startsWith('No session')) throw e;
      title.textContent = 'No such ticket';
      body.replaceChildren(h('div', { className: 'empty' }, h('h2', {}, 'There is no ticket at this address'), h('p', {}, 'The link may be from another copy of the factory. Each person runs their own.'), h('a', { className: 'button main', href: '/' }, 'See your tickets')));
    }
    await others();
  };
  /** For links that point at one requirement. */
  refresh.review = () => { tab = 'review'; };
  // Other tickets only change the sidebar.
  refresh.others = others;
  refresh.wants = (m) => m.session === id;
  refresh.missed = async () => {
    const run = shown;
    if (run) for (const e of await api('GET', `/api/runs/${run}/events`)) if (shown === run && e.id > Number(talk.dataset.last ?? 0)) { addEvent(e); talk.dataset.last = e.id; }
  };
  refresh.event = (m) => {
    if (m.run !== shown || m.event.id <= Number(talk.dataset.last ?? 0)) return;
    const atEnd = innerHeight + scrollY >= document.body.scrollHeight - 80;
    addEvent(m.event); talk.dataset.last = m.event.id;
    if (atEnd && tab === 'chat') scrollTo(0, document.body.scrollHeight);
  };
  return refresh;
}

/* Settings */
function settings(root) {
  const side = sidebar(), body = h('div', { className: 'body settings' });
  page(root, 'settings', [h('h1', { tabIndex: -1 }, 'Settings')], side, body);
  const field = (label, name, value, hint, big) => h('label', { className: 'field' }, label, hint && h('small', {}, hint), h(big ? 'textarea' : 'input', { name, inputMode: typeof value === 'number' ? 'decimal' : undefined, value: value ?? '', autocomplete: 'off', spellcheck: false }));
  const values = (form) => Object.fromEntries(new FormData(form));

  /* Opening, saving or closing one repository leaves everything else on the page as you typed it. */
  const repoRow = (r) => {
    const edit = h('button', { 'aria-label': `Edit ${r.name}`, onclick: () => { const f = repoForm(r); row.replaceWith(f); f.elements.address.focus(); } }, 'Edit');
    const row = h('div', { className: 'repo' }, h('span', {}, h('b', {}, r.name), h('br'), h('code', {}, r.test)), edit);
    return row;
  };
  const rows = h('div', {}), adding = h('details', {});
  const reload = async () => { const state = await api('GET', '/api/state'); side.draw(state); return state; };
  function repoForm(r) {
    const problem = h('p', { className: 'problem', role: 'alert' }), found = h('p', { className: 'soft' });
    const save = h('button', { className: 'main', type: 'submit' }, r ? 'Save repository' : 'Add repository');
    const suggest = h('button', { type: 'button', onclick: () => act(suggest, problem, async () => {
      found.textContent = 'Cloning to look at the project files.';
      try {
        const d = await api('POST', '/api/repos/detect', { address: form.elements.address.value });
        for (const [k, v] of Object.entries(d)) if (v) form.elements[k].value = v;
        found.textContent = d.test ? 'Filled in from the project files. Check them before saving.' : 'Found the base branch, but no known test setup. Fill in the commands yourself.';
      } catch (e) { found.textContent = ''; throw e; }
    }) }, 'Suggest commands');
    const back = (now) => { const row = repoRow(now); form.replaceWith(row); row.querySelector('button').focus(); };
    const form = h('form', { className: r ? 'editing' : '', onsubmit: (e) => { e.preventDefault(); act(save, problem, async () => {
      const { id = r?.id } = await api(r ? 'PUT' : 'POST', r ? `/api/repos/${r.id}` : '/api/repos', values(form));
      const now = (await reload()).repos.find((x) => x.id === id);
      if (r) return back(now);
      const row = repoRow(now);
      rows.append(row); form.reset(); found.textContent = ''; adding.open = false; row.querySelector('button').focus();
    }); } },
      field('GitHub address', 'address', r?.address, 'owner/name or the full link'), h('div', { className: 'sendrow' }, suggest, found),
      h('div', { className: 'pair' }, field('Name', 'name', r?.name, 'Optional'), field('Base branch', 'base', r?.base ?? 'main', 'PRs are opened against it')),
      h('div', { className: 'pair' }, field('Run all tests', 'test', r?.test, 'Must pass before any change'), field('Run specific test files', 'test_files', r?.test_files, 'Use {files} for the paths. Lets the red check test each new file by itself.')),
      h('div', { className: 'pair' }, field('Lint', 'lint', r?.lint, 'Optional'), field('Format', 'format', r?.format, 'Optional. May change files.')),
      field('Set up a fresh copy', 'setup', r?.setup, 'Optional. Runs once per ticket, such as npm ci.'),
      field('Skill for the builder', 'skill', r?.skill, 'Optional. The name of a Claude Code skill of yours or of the repository.'), field('Instructions for the builder', 'instructions', r?.instructions, 'Optional', true),
      problem, h('div', { className: 'sendrow' }, save, r && h('button', { type: 'button', onclick: () => back(r) }, 'Cancel')));
    return form;
  }

  async function draw() {
    const { repos, settings: c } = await reload();
    const problem = h('p', { className: 'problem', role: 'alert' }), saved = h('span', { className: 'soft', role: 'status' });
    const save = h('button', { className: 'main', type: 'submit' }, 'Save limits');
    const limits = h('form', { oninput: () => (saved.textContent = ''), onsubmit: (e) => { e.preventDefault(); act(save, problem, async () => { const v = values(limits); await api('PUT', '/api/settings', { ...v, trackers: { jira: { server: v.jira }, linear: { server: v.linear } } }); saved.textContent = 'Limits saved'; }); } },
      h('div', { className: 'pair' }, field('Tickets at once', 'concurrency', c.concurrency), field('Returns before it asks you', 'maxReturns', c.maxReturns)),
      h('div', { className: 'pair' }, field('Spend per ticket, in dollars', 'maxSpendUsd', c.maxSpendUsd, 'Claude Code’s estimate at API prices'), field('Production lines per ticket', 'maxProdLines', c.maxProdLines, 'Tests and lock files are not counted')),
      h('div', { className: 'pair' }, field('Minutes per agent run', 'agentMinutes', c.agentMinutes), field('Minutes per command', 'commandMinutes', c.commandMinutes)),
      h('div', { className: 'pair' }, field('Jira server name', 'jira', c.trackers.jira.server, 'As shown by claude mcp list'), field('Linear server name', 'linear', c.trackers.linear.server, 'As shown by claude mcp list')),
      problem, h('div', { className: 'sendrow' }, save, saved));

    const trackers = h('div', { className: 'stack' }), tp = h('p', { className: 'problem', role: 'alert' });
    const check = h('button', { onclick: () => act(check, tp, async () => {
      check.textContent = 'Checking';
      const t = await api('GET', '/api/trackers').finally(() => (check.textContent = 'Check connections'));
      const add = { jira: `claude mcp add --scope user --transport http ${c.trackers.jira.server} https://mcp.atlassian.com/v1/mcp/authv2`, linear: `claude mcp add --scope user --transport http ${c.trackers.linear.server} https://mcp.linear.app/mcp` };
      trackers.replaceChildren(...['jira', 'linear'].map((k) => h('section', {}, h('h3', {}, `${k === 'jira' ? 'Jira' : 'Linear'}: ${{ connected: 'connected', signin: 'needs you to sign in', missing: 'not set up' }[t[k]]}`),
        t[k] === 'missing' && h('p', {}, 'Run this in a terminal, then sign in: ', h('code', {}, add[k])), t[k] !== 'connected' && h('p', {}, 'To sign in, open ', h('code', {}, 'claude'), ', type ', h('code', {}, '/mcp'), ' and choose ', h('code', {}, c.trackers[k].server), '.'))));
    }) }, 'Check connections');

    rows.replaceChildren(...repos.map(repoRow));
    adding.replaceChildren(h('summary', {}, 'Add a repository'), repoForm());
    adding.open = !repos.length;
    body.replaceChildren(
      h('section', { className: 'stack' }, h('h2', {}, 'Repositories'), rows, adding),
      h('section', { className: 'stack' }, h('h2', {}, 'Jira and Linear'), h('p', {}, 'The factory reads tickets through the MCP servers in your Claude Code. It never changes a ticket.'), trackers, tp, h('div', {}, check)),
      h('section', { className: 'stack' }, h('h2', {}, 'Limits'), limits));
  }
  // Drawn once: coming back later finds the page as you left it.
  let built = false;
  const refresh = async () => { if (root.isConnected) document.title = 'Settings'; if (built) return reload(); await draw(); built = true; };
  refresh.wants = () => false;
  refresh.others = reload;
  return refresh;
}

const lost = h('div', { className: 'lost', hidden: true, role: 'alert' });
const root = h('div', {});
document.body.append(lost, root);
const warn = (text) => { lost.textContent = text; lost.hidden = false; };
const fail = (e) => warn(e.offline ? OFFLINE : e.message);

/* Pages open in this window. Each is kept as it was left, so a half-written answer and your place in the list survive. */
const pages = new Map();
let current, cameFrom = '/';
function show(returning) {
  const id = Number(/^\/t\/(\d+)$/.exec(location.pathname)?.[1] ?? 0), name = id ? `ticket ${id}` : location.pathname === '/settings' ? 'settings' : 'home';
  const before = current;
  if (before) before.scroll = scrollY;
  let next = pages.get(name);
  const known = !!next;
  if (!next) {
    const el = h('div', {});
    next = { el, scroll: 0, refresh: id ? ticket(el, id) : name === 'settings' ? settings(el) : home(el) };
    pages.set(name, next);
  }
  current = next;
  if (name === 'home') cameFrom = location.pathname;
  next.el.querySelector('.back')?.setAttribute('href', cameFrom);
  document.querySelector('dialog')?.close();
  if (location.hash) next.refresh.review?.();
  if (next !== before) { root.replaceChildren(next.el); if (before) next.el.querySelector('h1').focus({ preventScroll: true }); }
  if (known) next.refresh.missed?.().catch(fail);
  const place = () => {
    const at = document.getElementById(location.hash.slice(1));
    if (at) at.scrollIntoView(); else if (next !== before && next === current) scrollTo(0, returning || name === 'home' ? next.scroll : 0);
  };
  place();
  return next.refresh().then(place).catch(fail);
}
addEventListener('popstate', () => show(true));
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (!a || a.target || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (a.href !== location.href) history.pushState(null, '', a.href);
  show(false);
});
history.scrollRestoration = 'manual';
// You may be coming back from merging a PR on GitHub.
document.addEventListener('visibilitychange', () => { if (!document.hidden) api('POST', '/api/prs/check').catch(() => {}); });

// Agents can produce many updates a second; draw at most four times a second.
let timer, later;
const soon = () => { timer ??= setTimeout(() => { timer = undefined; current.refresh().catch(fail); }, 250); };
const others = () => { later ??= setTimeout(() => { later = undefined; current.refresh.others?.().catch(fail); }, 250); };
await show(false);
const stream = new EventSource('/api/stream');
stream.onopen = () => {
  // Messages sent while the page was cut off are not sent again, so fetch them.
  current.refresh.missed?.().catch(fail);
  if (!lost.hidden) { lost.hidden = true; soon(); }
};
stream.onerror = () => warn(OFFLINE);
stream.onmessage = ({ data }) => { const msg = JSON.parse(data), { refresh } = current; if (msg.type === 'event') refresh.event?.(msg); else if (refresh.wants?.(msg) ?? true) soon(); else others(); };
