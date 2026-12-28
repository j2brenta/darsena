# Roster

Pure black or pure white, with almost no colour except the agents. Each agent is a small character whose eyes show what it is doing, so you see who is working, and who needs you, before you read a word.

This is how the factory looks now. It lives in `public/`: `style.css` has the colours and layout, `roster.js` the characters and sidebar, `next.js` the right side.

![The main screen, with sample tickets](images/roster-built-dark.png)

Also in [light](images/roster-built-light.png). A ticket page: [dark](images/roster-ticket-dark.png), [light](images/roster-ticket-light.png). The [first draft](mockups/2-graphite-daylight-roster.html) is kept as it was.

## Principles

1. **Colour belongs to the agents and to "needs you".** The exceptions are green and red behind changed code, and red for failures. Everything else is black, white or grey.
2. **Orange means a person is needed.** It is never decoration, and never marks an error.
3. **Medium weight, not bold.** Hierarchy comes from brightness and space.
4. **A page is a set of areas.** Each starts with a band, and lines run from edge to edge so that they meet. Surfaces differ by a small step; only the start window has a shadow.
5. **State is always written as well.** Eyes and colour support the words "Idle", "Working" and "Needs you"; they never replace them.

## Characters

![The four characters in each state](images/roster-characters.svg)

| Agent | Shape | Colour |
|---|---|---|
| Ticket checker | Circle | `#8fb7ff` |
| Test writer | Rounded square | `#efd35c` |
| Builder | Rounded triangle | `#8edbb0` |
| Reviewer | Rounded hexagon | `#d7a9f0` |
| The factory itself | Wide rounded box | `#b4b4b4` |

| State | Eyes | Also |
|---|---|---|
| Idle | Closed: two short lines | Shape at 55% opacity |
| Working | Two upright bars, looking to the right | A quick blink every 4 seconds |
| Needs you | Two round, open eyes | Orange dot at the top right |
| Finished | Two small arches, content | Full colour. Also used where the agents are introduced |

- Eyes are `#111` in both themes. Characters are drawn on a 28 by 28 grid and shown at 28px, or 32px at the top of a ticket page.
- They appear in the Agents list, at the start of each ticket row, on questions and beside each chat.
- The grey box is not an agent. It stands for steps and stops made by the factory's own code, so it is not in the Agents list.
- One agent on several tickets is still one character: "Working, 2 tickets". "Needs you" is shown first.
- A ticket row shows the agent that has it now. Queued, stopped and dropped tickets show an idle character, and so do finished ones you set aside.
- Blinking stops when the system asks for reduced motion.
- The drawings are in `public/roster.js`. The picture above shows the first draft: the Test writer has since become yellow, and the Builder's eyes moved inward.

## Colours

| Role | Token | Dark | Light |
|---|---|---|---|
| Page and sidebar | `floor` | `#000000` | `#ffffff` |
| Main panel | `panel` | `#0a0a0a` | `#fcfcfc` |
| Right side | `aside` | `#111111` | `#f7f7f7` |
| Bands | `band` | `#141414` | `#f4f4f4` |
| Selected row, code | `raise` | `#1c1c1c` | `#eeeeee` |
| Lines | `line` | `#262626` | `#e2e2e2` |
| Borders of controls | `edge` | `#3a3a3a` | `#d2d2d2` |
| Borders of text fields | `field` | `#6b6b6b` | `#8c8c8c` |
| Main text | `ink` | `#f5f5f5` | `#0a0a0a` |
| Body text | `mid` | `#cfcfcf` | `#333333` |
| Quiet text | `soft` | `#969696` | `#636363` |
| Main button | `button` with text `on-button` | `#ffffff` with `#000000` | `#0a0a0a` with `#ffffff` |
| Needs you, shapes | `need` | `#ff8a4c` | `#f2661f` |
| Needs you, text | `need-text` | `#ff9d68` | `#ab3c05` |
| Highlighted code line | `need-soft` | `#2e1c11` | `#fdeadd` |
| Row that needs you | `need-wash` | `#1b120c` | `#fef5ef` |
| Failed | `fail` | `#ff7a93` | `#be1240` |
| Station not reached | `track` | `#2e2e2e` | `#dcdcdc` |
| Added, removed code | `add`, `del` | `#183a28`, `#451a24` | `#dbf1e1`, `#fbe1e6` |

All text and background pairs checked reach at least 4.5:1. The lowest are quiet text on a highlighted row in dark, 5.5:1, and the orange band's title in light, 4.9:1.

## Type

| Use | Font | Size | Weight |
|---|---|---|---|
| Interface | Geist | 14px, line height 1.5 | 400, or 500 for titles and buttons |
| Question and section titles | Geist | 15px | 500 |
| Settings, start window and empty lists: headings | Geist | 20px | 500 |
| Day headings, station names, details | Geist | 13px, quiet text | 400 |
| Code | Geist Mono | 12.5px, line height 1.6 | 400 |

Ticket pages are read, not scanned, so their type is larger. Sizes are in rem, so the browser's own text size counts.

| On a ticket page | Size | Weight |
|---|---|---|
| Ticket title | 22px, or 20px in the narrowest window | 500 |
| Section headings and questions | 18px | 500 |
| Text, requirement numbers, tabs | 16px, line height 1.65, lines up to 608px (about 75 characters) | 400, or 500 for names |
| Labels, details, code | 14px | 400 |

The Review tab puts each requirement beside what the reviewer says, with its tests and code below. The Ticket tab has names on the left, as in Settings. Ticket text and agent messages show headings, lists, code and bold; anything else stays as written.

Letter spacing is -0.008em, and 0 in code. The fonts are in `public/` under the SIL Open Font License, because the pages may only load their own files.

## Shape and spacing

- **Corners:** main panel 14px; rows, options and code 9px; buttons fully round.
- **Heights:** ticket row 60px, day band 34px, area band 40px, agent row 52px, navigation row 42px, panel header 56px, button 36px, or 44px on phones.
- **Columns:** sidebar 224px, right side 348 to 400px, tickets in between.
- **Stations:** seven bars under their names. A bar is grey until the ticket gets there, then takes the colour of whoever did that step: blue, yellow, grey, green, purple, purple, and black or white for Ready. The current one is the strongest, or orange when it needs you. When the list is narrow the names go, and the row says the station in words.

## The right side

It answers "what should I look at next?" and is always there. An area with nothing in it is left out, except the last.

| Area | Shows |
|---|---|
| Questions for you | Orange band. One question open at a time |
| Ready for you | The reviewer's purple band. Checks, requirements, anything to look at closely, minor notes, spend, what the builder says it did. Folded while there are questions |
| Working now | Each agent, its latest step and how long it has run |
| Start a ticket | Only when nothing else is going on: a box for a link, and who does what |
| Merged today | Tickets whose PR was merged today, newest first |

| Window | What changes |
|---|---|
| Up to 1240px | Questions and finished tickets move above the list, the other areas below it |
| Up to 960px | The sidebar becomes two strips on top: places, then agents |
| Up to 560px | Larger buttons and fields for touch |

## Behaviour

- One question is open at a time. After an answer, the next one opens.
- Light or dark is chosen at the bottom of the sidebar, at the top right when the sidebar is a strip, or below the page in the narrowest window. The system decides until someone picks one; the choice is kept in that browser. Colours are written once in `style.css` as `light-dark(light, dark)`.
- Every page opens in the same window. Going back finds the list where you left it, with half-written answers and settings kept. Cmd-click still opens a tab.
- When the factory stops, a banner says so and the agents stop blinking. On return, the page fetches the chat messages it missed.
- Saving one part of Settings leaves the rest as you typed it.
- The ticket tabs also work with the arrow keys, Home and End.
- Every control shows a 2px outline when reached with the keyboard.
