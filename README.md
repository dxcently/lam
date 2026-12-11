# Làm

A **read-only** calendar for Obsidian in two views over one data layer:

- a **compact sidebar** pane — one month, the selected day's agenda, and what's
  coming up; and
- a **full calendar** tab in the main area — **Year · Month · Week · Day · Agenda**.

Both show the same thing, always:

- **events** from a CalDAV server (built against [Radicale](https://radicale.org/), works with anything sane), and
- **tasks** already in your vault in [Obsidian Tasks](https://publish.obsidian.md/tasks/) format.

The two views share one CalDAV fetch/cache and one task index, so they cannot
disagree about what a day holds, and opening the second one costs no second
request.

Làm is a viewer. It never edits an event, never writes to CalDAV, and its only
write is the task checkbox you click — which goes back into the exact line the
task came from.

## Install (BRAT)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and enable it.
2. *BRAT → Add beta plugin* → `dxcently/lam`.
3. Enable **Làm** in *Settings → Community plugins*.

Manual install: copy `main.js`, `manifest.json` and `styles.css` from a release
into `<vault>/.obsidian/plugins/lam/`.

Requires Obsidian **1.11.4** or newer (secret storage). Works on desktop and
mobile; all networking goes through Obsidian's `requestUrl`.

## Setup

**Settings → Làm:**

| Setting | What it does |
| --- | --- |
| Server URL | Base URL of the CalDAV server, e.g. `https://radicale.example.com` (the username is appended) |
| Username | The account the calendars live under |
| Password | Chosen from Obsidian's **secret storage**. `data.json` stores only the id of the secret, never the password. If secret storage is unavailable in your Obsidian build, Làm refuses to store a password at all — there is no fallback file. |
| Calendars | **Discover calendars** runs a `PROPFIND Depth: 1` on `/<username>/` and lists each calendar with its display name, colour and supported components; tick the ones to show, and edit their name/colour. |
| Refresh interval | How often to re-fetch while the view is open (default 15 minutes) |
| Week starts on Monday | Off: weeks start on Sunday |
| Show done tasks | Off by default: checked, `✅`-dated and cancelled `[-]` tasks are hidden |
| Overdue tasks on today | On by default: unfinished tasks from past days also appear on today, marked overdue |
| Excluded folders | One folder per line; tasks in them are ignored |

Open the pane from the ribbon calendar icon or the *Open calendar view* command.

## The two views

### Sidebar — one month and today's agenda

The right-sidebar pane is meant to be open all day: a single month grid (never a
continuous scroll), then the selected day's agenda and an **Upcoming** list.

- `‹ Month YYYY ›` steps one month at a time; **Today** jumps back to today.
- Days with events show coloured dots (one per event, in its calendar colour),
  days with tasks show small rings, today's day number is filled with the accent
  colour and the selected day is outlined.
- Tapping a day changes **only** the agenda and Upcoming list beneath the grid —
  it never opens or moves the full calendar. The selected day starts as today.
- Below the grid: that day's events (time + title, with the calendar's colour
  bar) followed by its tasks as tickable checkboxes, using the same overdue
  rule as everywhere else (unfinished past tasks appear on today, marked
  overdue). Then **Upcoming** lists the next 7 days after the selected day that
  actually have something on them.
- **Open full calendar** in the header opens the full panel.

### Full panel — a tab in the main area

Opens with `workspace.getLeaf('tab')`, so it lives beside your notes rather than
in the sidebar. If it is already open, that tab is revealed instead of a second
one being created. Commands: **Open full calendar** (and the sidebar button).

- **Year** — twelve small month grids with a dot on every day that has
  something. Tapping a month opens Month scrolled to it; tapping a day opens Day
  for it.
- **Month** — the continuous vertical scroll through months, with each wide
  cell showing time + title and `+N more` (narrow panes switch to dots).
- **Week** / **Day** — the time grid, one column per day, with overlapping
  events side by side.
- **Agenda** — the next 30 days, grouped by day, empty days skipped.
- `‹ ›` steps by the unit you are in (a year, a month, a week, a day, or 30
  days), **Today** returns to today, and the refresh button re-fetches now.

### ```lam``` code block

Put this in a note to embed that note's agenda:

````
```lam
```
````

The day is the note's filename when it starts with `YYYY-MM-DD`
(`2026-01-12 Monday.md` works), otherwise today. A `YYYY-MM-DD` argument
overrides the filename.

## What it reads

### Events (CalDAV)

`REPORT calendar-query` with a `time-range` covering the visible range plus one
month each side (never more than 12 months at once — beyond that only the
viewed area is fetched). Bodies are parsed with [ical.js](https://github.com/kewisch/ical.js):
`RRULE` / `RDATE` / `EXDATE` are expanded, `RECURRENCE-ID` overrides are placed
at their own time, and all-day, timed, `TZID` and multi-day events are shown in
local time. All-day values stay `YYYY-MM-DD`.

The last successful fetch per calendar is cached in the plugin's `data.json`
(no credentials) and rewritten only when the events change, so an offline start
still shows your calendar with a small `offline · last synced HH:MM` note.

### Tasks (vault)

Any list line with a checkbox is a task. The Tasks emoji fields read are:

```
- [ ] Buy milk ⏳ 2026-01-10 📅 2026-01-12 🛫 2026-01-05 ✅ 2026-01-12 🔁 every week
```

- **placement**: `⏳` when present, otherwise `📅`. A task with neither is ignored.
- `🛫` start and `✅` done are shown as metadata; `[x]`, `✅` and `[-]` count as done.
- `🔁` recurrence is expanded for display: `every day`, `every N days`, `every week`,
  `every N weeks`, `every week on Monday, Thursday`, `every month`, `every N months`,
  `every month on the 1st`, `every month on the last`, `every year`.
  `when done` and unrecognised rules cannot be projected, so only the task's own
  date is shown.
- Projected future occurrences get a **disabled** checkbox; only the real line is
  tickable. Clicking a task's text opens its note at that line.
- Ticking uses the Tasks plugin's API when it is installed
  (`apiV1.executeToggleTaskDoneCommand`), so recurrence and done-dates behave
  exactly as they do in Tasks; without Tasks, the checkbox is toggled in place.
  The line is re-verified before the write — if the note changed underneath, the
  task is re-found by its exact text, and failing that the write is abandoned
  with a notice.

## What is **not** included

- No creating, editing or deleting events. CalDAV is read-only here.
- No task → CalDAV sync, and no `VTODO` support (only `VEVENT`s are read).
- No recurring-task *completion* logic of its own: with the Tasks plugin it
  delegates, without it a tick is just `[ ] ↔ [x]`.
- No lunar dates, holidays, weather, reminders or notifications.
- No settings beyond those listed above.

## Development

```bash
npm ci
npm run dev      # esbuild watch
npm run build    # tsc --noEmit + esbuild production
npm test         # vitest: task lines, 🔁 expansion, iCalendar → occurrences, day buckets
```

Copy (or symlink) `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/lam/` to try a build.

## License

MIT
