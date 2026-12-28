# Darsena - Software factory

Takes an analyzed Jira or Linear ticket to a reviewed pull request, using Claude Code agents. It stops only to ask you something, and it never merges.

## Start

You need Node 24 or newer, `git`, and `claude` and `gh` signed in.

```sh
pnpm start        # http://localhost:4400
```

1. **Settings, Repositories:** add a GitHub repository. "Suggest commands" fills in the test, lint and format commands; check them.
2. **Settings, Jira and Linear:** "Check connections" shows what is missing and the command that adds it.
3. **Start a ticket:** give a link or key, or paste the text.

Stop the factory with Ctrl+C. Tickets continue from the same step next time.

## What happens to a ticket

| Station | Who | What |
|---|---|---|
| Intake | ticket checker | Copies the ticket, checks it against the repo, lists requirements, asks about gaps |
| Tests | test writer, reviewer | Writes failing tests; the reviewer looks for missing cases |
| Red check | code | Each new test file must load and fail. Then all existing tests are locked |
| Build | builder | Makes the tests pass. Edits to locked tests are undone |
| Checks | code, reviewer | Format, lint, all tests, then a code review and a check of every requirement |
| PR | code, reviewer | Opens a draft PR and reviews it as a whole |
| Ready | code | Marks the PR ready and notifies you |

Code decides the order, the retries and what counts as passing. Agents only do the work inside one step.

**It asks you when** an agent has a real question, the same failure comes back twice, a ticket has gone back 3 times, it reaches $10, or the change is over 1,000 production lines. The limits are in Settings. Spend is Claude Code's own estimate at API prices. Each question shows what it is about: the failing output, the lines in question or the change so far.

**When a ticket is ready**, its Review tab puts every requirement next to the tests and code the reviewer pointed to. The factory reads those lines itself, flags requirements with no test or code, and lists changed code that no requirement points to. It helps you check the work; it does not prove the reviewer right.

**The right side of the main page** shows what to look at next: questions, then finished tickets with the facts you need to judge them, then what the agents are doing now, and today's merged tickets. While a page is open, the factory asks GitHub every two minutes, and when you return to the page, whether your PRs were merged or closed. It only reads. "Done with this" takes a ticket off the list by hand.

## Change how agents work

Each file in `agents/` holds one agent's model, effort, tools and instructions. Edits apply to the next new chat. Per repository, you can also give the builder a skill and extra instructions in Settings.

## What agents can do

- Edit files only in the ticket's own working copy, and run only the configured commands, plus any commands the repository's own `.claude/settings.json` allows. The reviewer and ticket checker can only read.
- Commits, pushes and PRs are made by the factory's code, not by agents.
- Tickets are read with tools whose names start with a reading verb such as `get`, `list` or `search`, so nothing is changed in Jira or Linear.

**Tests run without a sandbox.** An agent writes code and the test command runs it with your user account, as if you ran it yourself. Use repositories and tickets you trust.

## Where things are

Data is in `~/.software-factory`: the database, one clone per repository, one working copy per ticket. Set `FACTORY_DATA` or `FACTORY_PORT` to change the folder or port.

| File | Purpose |
|---|---|
| `src/pipeline.ts` | Stages, returns, limits, answers. Start here |
| `src/agent.ts` | Runs `claude -p` and records the chat |
| `src/git.ts` | Clones, working copies, locked tests, PRs |
| `src/prompts.ts`, `src/schemas.ts` | What agents are told, and the form of their answers |
| `src/server.ts`, `public/` | Local web server and pages |
| `PRODUCT.md`, `docs/design/` | Who it is for, and the chosen design |

```sh
pnpm test         # uses a fake claude and gh, costs nothing
pnpm typecheck
```
