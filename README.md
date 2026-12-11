# Làm

A **read-only** calendar for Obsidian in two views over one data layer:

- a **compact sidebar** pane — one month, the selected day's agenda, and what's
  coming up; and
- a **full calendar** tab in the main area — **Year · Month · Week · Day · Agenda**.

Both show the same thing, always:

- **events** from the `.ics` files in a vault folder — one file per calendar, and
- **tasks** already in your vault in [Obsidian Tasks](https://publish.obsidian.md/tasks/) format.

The two views share one parsed event index and one task index, so they cannot
disagree about what a day holds, and opening the second one costs no second file
read.

Làm is a viewer. It **makes no network requests**: it never talks to a calendar
server, never logs in, and never edits an `.ics` file. A server-side exporter —
a cron job running somewhere that does have the credentials — writes the
calendar files into the vault, and every device only reads them. The plugin's
only write is the task checkbox you click, which goes back into the exact line
the task came from.

## Install (BRAT)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and enable it.
2. *BRAT → Add beta plugin* → `dxcently/lam`.
3. Enable **Làm** in *Settings → Community plugins*.

Manual install: copy `main.js`, `manifest.json` and `styles.css` from a release
into `<vault>/.obsidian/plugins/lam/`.

Requires Obsidian **1.11.4** or newer. Works on desktop and mobile; there is
nothing to configure per device except the folder.

## Setup

### 1. Get some `.ics` files into the vault

One file per calendar. The name of the file is the name of the calendar, so
`Personal.ics` shows up as **Personal**. Subfolders are ignored — only `.ics`
files directly in the calendar folder count.

The default folder is `02 ◇ BALTHASAR/Calendar`; point the setting anywhere else
if your exporter writes elsewhere.

```bash
# an example of the server side, run by cron — NOT by Obsidian
curl -s -u "$USER:$PASS" \
  "https://calendar.example.com/$USER/personal/?export" \
  > "02 ◇ BALTHASAR/Calendar/Personal.ics"
```

Anything that produces a normal iCalendar file works: Radicale, Nextcloud,
Google Calendar's secret address, `khal`, or a script of your own.

### 2. Settings → Làm

| Setting | What it does |
| --- | --- |
| Calendar folder | Vault folder holding the `.ics` files (default `02 ◇ BALTHASAR/Calendar`) |
| *(one row per file)* | Each `.ics` file found, with its colour and a show/hide toggle. New files get the next colour from a small palette. |
| Reset colours | Hand the palette out again in file order |
| Week starts on Monday | Off: weeks start on Sunday |
| Show done tasks | Off by default: checked, `✅`-dated and cancelled `[-]` tasks are hidden |
| Overdue tasks on today | On by default: unfinished tasks from past days also appear on today, marked overdue |
| Excluded folders | One folder per line; tasks in them are ignored |

Open the pane from the ribbon calendar icon or the *Open calendar view* command.

Files are read once and re-parsed only when they change: Làm listens for vault
`create`/`modify`/`delete`/`rename` events for them, and because a non-Markdown
file may never be indexed it also checks the files' mtimes every 60 seconds and
whenever a window gains focus. The refresh button in either view checks
everything immediately.

## The two views

### Sidebar — one month and today's agenda

The right-sidebar pane is meant to be open all day: a single month grid (never a
continuous scroll), then the selected day's agenda and an **Upcoming** list.
The header is Obsidian's own `nav-header`, so it sits where a native pane's
header sits: `‹` `›` (also a **calendar** icon for Today), the month as plain
text, then the reload and **open full calendar** icons.

- `‹ ›` step one month at a time; the calendar icon jumps back to today.
- A day shows at most three small marks under its number: a coloured dot per
  event (in its calendar's colour) and a ring per task. Nothing else is drawn —
  no fills, no `+N`.
- Today is its day number in the accent colour and bold. The selected day is
  tinted like a hovered nav item.
- Tapping a day changes **only** the agenda and Upcoming list beneath the grid —
  it never opens or moves the full calendar. The selected day starts as today.
- Below the grid: that day's events (time + title, with the calendar's colour
  bar, the location on a second line) followed by its tasks as tickable
  checkboxes, using the same overdue rule as everywhere else. Then **Upcoming**
  lists the next 7 days after the selected day that actually have something on
  them.
- The **open full calendar** icon in the header opens the full panel.

### Full panel — a tab in the main area

Opens with `workspace.getLeaf('tab')`, so it lives beside your notes rather than
in the sidebar. If it is already open, that tab is revealed instead of a second
one being created. Commands: **Open full calendar** (and the sidebar button).

- **Year** — all twelve months of the year in one view as small grids (4
  columns wide, 3 on a narrow pane), with dots on every day that has something.
  Tapping a day opens **Day** for it; tapping a month's name opens that month.
  `‹ ›` change the year.
- **Month** — **one month at a time**. `‹ ›` or a horizontal swipe change it.
  A wide cell lists up to three events (time + title, calendar colour bar) plus
  `+N more`; tapping any of them opens that day's agenda under the grid. On a
  narrow pane a cell shows dots for events and rings for tasks under the day
  number instead.
- **Week** / **Day** — a real 24-hour time grid: hour labels in a left gutter,
  hour lines, events placed and sized from their start and end, overlapping
  events side by side, the all-day events and tasks in a strip on top, and a red
  line at the current time. Opening the mode scrolls to the current hour (or to
  08:00 when today is not on screen). On a narrow pane the seven day columns
  keep a usable width and scroll sideways under a sticky hour gutter.
- **Agenda** — the next 30 days, grouped by day, empty days skipped.
- `‹ ›` steps by the unit you are in (a year, a month, a week, a day, or 30
  days), the calendar icon returns to today, and the reload button re-reads the
  files. The view switcher is a compact segmented control in the same header.

The two views carry almost no chrome of their own, so they look native in light
and dark themes alike: the pane's background is inherited (never painted), day
cells have no fill, the full panel's grids are separated by single
`--background-modifier-border` hairlines and the sidebar's mini-month has none
at all. Text uses `--text-normal` / `--text-muted` / `--text-faint`, today is the
accent-coloured bold day number, selection and hover are
`--background-modifier-hover`, and agenda rows are plain hoverable rows with a
thin calendar-colour bar — no boxes, pills or filled backgrounds. The only
literal colours are the per-calendar colours you pick and the red "now" line.
On mobile the views keep enough bottom padding that the toolbar never covers the
last week.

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

### Events (`.ics` files)

Every `.ics` file in the calendar folder is parsed with
[ical.js](https://github.com/kewisch/ical.js) and expanded for the days on
screen: `RRULE` / `RDATE` / `EXDATE` are expanded, `RECURRENCE-ID` overrides are
placed at their own time, `STATUS:CANCELLED` events are skipped, and all-day,
timed, `TZID` and multi-day events are shown in local time. All-day values stay
`YYYY-MM-DD`.

A file is parsed **once** and re-expanded per view, so only a file whose mtime
moved is read again. Nothing about the events is cached in `data.json` — the
vault is the only copy, and there are no credentials anywhere in the plugin.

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

- No creating, editing or deleting events, and no writing to `.ics` files.
- No network access of any kind: no CalDAV client, no calendar discovery, no
  account or password on the device, no sync of its own. Getting the files into
  the vault is the job of an exporter outside Obsidian.
- No task → calendar sync, and no `VTODO` support (only `VEVENT`s are read).
- No recurring-task *completion* logic of its own: with the Tasks plugin it
  delegates, without it a tick is just `[ ] ↔ [x]`.
- No lunar dates, holidays, weather, reminders or notifications.
- No settings beyond those listed above.

## Development

```bash
npm ci
npm run dev      # esbuild watch
npm run build    # tsc --noEmit + esbuild production
npm test         # vitest: task lines, 🔁 expansion, .ics → occurrences, folder rules, day buckets
```

Copy (or symlink) `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/lam/` to try a build.

## License

MIT
