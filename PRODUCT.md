# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers on one small team. Each person runs their own copy on their own computer, with their own Claude Code account, tickets and questions. The shared parts are GitHub and the team's Jira or Linear.

They keep the factory open beside other work, on a second screen or in another window, and glance at it often. They come to it for three jobs: see where every ticket is, answer a question an agent is stuck on, and check a finished pull request before merging it.

## Product Purpose

The factory takes simple, already analyzed tickets (about 500 to 600 lines of production code) from Jira or Linear to a reviewed GitHub pull request, using Claude Code agents. A person answers questions and makes the final check.

It succeeds when a developer can trust the result: the work is easy to check before merging, and nothing uncertain is hidden.

## Positioning

Code, not an agent, decides the order of steps, the retries and the limits. Tests are written first, shown to fail, then locked before the builder starts. Every requirement ends up next to the test and code the reviewer pointed to, read by the factory from the real files.

## Operating Context

- Tickets are read through the MCP servers in the person's own Claude Code. The factory never changes a ticket.
- Each ticket gets its own git working copy, branch and draft pull request. The factory marks the pull request ready and never merges it.
- The seven stations are Intake, Tests, Red check, Build, Checks, PR and Ready.
- Any agent chat can be continued in a terminal once its ticket is stopped.
- On macOS, the factory sends a notification when it needs someone or when a ticket is ready. On other systems the open page is the only signal.

## Capabilities and Constraints

- It runs locally at `http://localhost:4400` and only that computer can open it. There is no sign-in and no shared board. A shared factory is out of scope.
- It uses Node 24 or newer, plain HTML, CSS and JavaScript, no runtime dependencies and no build step for the interface.
- The page may only load files served by the factory itself (`content-security-policy: default-src 'self'`). Fonts and other assets must ship with the project.
- Ticket text and agent output are untrusted and are always shown as text, never as HTML.
- Updates arrive live. A half-written answer must survive them.
- Settings hold the limits: tickets at once, returns before it asks, spend, production lines and minutes. When one stops a ticket, the person decides what happens next.
- Spend is Claude Code's estimate at API prices, not a bill, and must be labelled as an estimate.
- The reviewer's citations help a person check the work. They are not proof, and the interface must not present them as proof.

Terms to keep: ticket, station, question, return (sent back to an earlier step), working copy, take over, hand back, red check.

These four parts stay in any redesign:

1. Tickets grouped by the day they were last worked on.
2. A stations view, with each ticket moving through the same seven steps.
3. The question queue on the main screen, with context, options and a recommended answer.
4. A page for each ticket, with its full chats and review. It opens in the same window; going back finds the list and any half-written answer as they were. (Changed on 29 December 2026: tickets used to open in their own tab.)

## Brand Commitments

- The name is "Darsena" (since 29 December 2026; before that, "Software factory"). "The factory" stays as the everyday word for what it does. The data folder `~/.software-factory`, the `FACTORY_` settings and the `factory/` branches keep their names, so existing tickets keep working.
- The voice is plain and direct: sentence case, everyday words, and buttons that say what happens.
- The owner finds Linear, Grok Bot and Antigravity elegant and well balanced. The chosen visual direction is Roster, described in `docs/design/roster.md`. It is built into `public/`.

## Evidence on Hand

- One real ticket has gone from Linear to a ready GitHub pull request, with no returns.
- The automated tests in `test/` cover the pipeline, limits, locked tests, handover and server.
- Reading tickets from Jira has not been tried for real.
- There are no user studies, testimonials or usage figures. Do not invent any.

## Product Principles

1. **Confidence comes first.** When goals conflict, choose what makes the result easier to check, even if it costs time or money.
2. **Show the evidence with the claim.** Put the test, code or output beside any statement about the work.
3. **Say what is uncertain.** Missing evidence, estimates and failed checks are visible, not softened.
4. **Readable at a glance.** From across the desk, it must be clear whether anything needs the person.
5. **The person decides.** Agents recommend and people answer. Nothing merges by itself.

## Open Decisions

- How a colleague installs and sets up their own copy, beyond the README.
- Whether colleagues use anything other than macOS, which would need another way to notify them.
- Whether a specific accessibility standard is required.
