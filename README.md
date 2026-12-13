# Làm

A **read-only** calendar for Obsidian in two views over one data layer:

- a **compact sidebar** pane — one month, the selected day's agenda, and what's
  coming up; and
- a **full calendar** tab in the main area — **Year · Month · Week · Day · Agenda**.

Both show the same thing, always:

- **events** from the `.ics` files in a vault folder — one file per calendar — and,
  optionally, from **CalDAV servers** you add yourself, and
- **tasks** already in your vault in [Obsidian Tasks](https://publish.obsidian.md/tasks/) format.

The two views share one parsed event index and one task index, so they cannot
disagree about what a day holds, and opening the second one costs no second file
read.

Làm is a viewer. **With no CalDAV server configured it makes no network requests
at all**: it never talks to a calendar server, never logs in, and never edits an
`.ics` file. A server-side exporter — a cron job running somewhere that does have
the credentials — writes the calendar files into the vault, and every device only
reads them. Adding a server is optional (see
[CalDAV servers](#caldav-servers-optional)); once one is configured the plugin
fetches that server through Obsidian's own `requestUrl`. Either way the plugin's
only write is the task checkbox you click, which goes back into the exact line the
task came from.

## Install (BRAT)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and enable it.
2. *BRAT → Add beta plugin* → `dxcently/lam`.
3. Enable **Làm** in *Settings → Community plugins*.

Manual install: copy `main.js`, `manifest.json` and `styles.css` from a release
into `<vault>/.obsidian/plugins/lam/`.

Requires Obsidian **1.11.4** or newer. Works on desktop and mobile; there is
nothing to configure per device except the folder (and any servers you add).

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

Settings is three groups, each one card with a row per setting:

- **Sources** — the vault folder, then one row per `.ics` file it holds (name,
  path, colour, show/hide), then **Reset colours**.
- **CalDAV servers** — optional; one group per server. See
  [CalDAV servers](#caldav-servers-optional).
- **Tasks** — how vault tasks are read and placed.

| Setting | What it does |
| --- | --- |
| Calendar folder | Vault folder holding the `.ics` files (default `02 ◇ BALTHASAR/Calendar`). Every `.ics` file directly in it is one calendar, named after the file; Làm never edits them and makes no network requests for them. |
| *(one row per file)* | Each `.ics` file found, with its colour and a show/hide toggle. New files get the next colour from a small palette. |
| Reset colours | Hand the palette out again in file order. Server calendars keep their own colours. |
| CalDAV servers | Optional; see [CalDAV servers](#caldav-servers-optional) |
| Week starts on Monday | Off: weeks start on Sunday |
| Show done tasks | Off by default: checked, `✅`-dated and cancelled `[-]` tasks are hidden |
| Overdue tasks on today | On by default: unfinished tasks from past days also appear on today, marked overdue |
| Excluded folders | One folder per line; tasks in them are ignored |

Open the pane from the ribbon calendar icon or the *Open calendar view* command.

Files are read once and re-parsed only when they change: Làm listens for vault
`create`/`modify`/`delete`/`rename` events for them, and because a non-Markdown
file may never be indexed it also checks the files' mtimes every 60 seconds and
whenever a window gains focus. The refresh button in either view checks
everything immediately — server calendars included, when there are any.

### CalDAV servers (optional)

Calendars can also be read straight from a CalDAV server (Radicale, Nextcloud,
Baïkal, …) instead of — or as well as — a folder of exported `.ics` files. This
is entirely optional: **with no server added, Làm never opens a connection**, and
the vault folder remains the source it always was.

*Settings → Làm → **CalDAV servers** → **Add server***, then fill in the new
server's group:

| Field | What it does |
| --- | --- |
| Name | Your label for the server, shown as its group's heading |
| Base URL | e.g. `https://radicale.example.com`; the principal's path is appended to it |
| Username | The account used to log in |
| Password | Stored in **Obsidian's secret storage** — see below |
| Calendar owner | *Optional.* The principal whose calendars are listed, when that is not the account you log in with. Logging in as `magi` to read `khoa`'s calendars means owner `khoa`. Empty: the username. |
| Refresh interval | How often this server is re-fetched, in minutes (default **15**) |
| Calendars | **Discover calendars** — `PROPFIND Depth: 1` on `/<owner>/`, listing the VEVENT calendars it finds, with display name and colour. Until it has run the row says *No calendars yet — run Discover calendars.* |
| *(one row per calendar)* | Tick the ones to show, and give each its colour |
| Remove server | Drops the server and its calendars from the plugin. The password is left in Obsidian's secret storage. |

A server is asked for its calendars with `PROPFIND` and for events with `REPORT`,
always through Obsidian's own `requestUrl`; **with no server added, nothing is
fetched.**

**The password never enters `data.json`.** It is written to Obsidian's secret
storage (Obsidian 1.11.4+), and `data.json` records only the *name* of that secret
(`secretId`). If secret storage is unavailable, Làm refuses to save a password,
says so with a notice, and CalDAV cannot be used — there is deliberately no
fallback that would put the password in the plugin's data file.

Networking goes exclusively through Obsidian's `requestUrl` (so it works on
mobile, with no `fetch` and no Node APIs):

- `REPORT calendar-query` with a `time-range` covering the days on screen padded
  one month either side — never more than **12 months** at a time;
- the reply is parsed by the same `ical.js` path as a vault `.ics` file, so both
  source types produce exactly the same occurrence objects.

The last successful fetch of each server calendar is cached in `data.json`
(occurrences only — no response bodies, no credentials) and rewritten only when
something actually changed. If a fetch fails, the previous cache keeps being
shown and the header gains a small faint **`offline · last synced HH:MM`** note
until a fetch succeeds again.

Calendars from both sources are listed together, each with its own colour and
show/hide toggle. When two calendars yield the same event — same `UID`, same
`RECURRENCE-ID`/occurrence start — it is shown once, preferring the **CalDAV**
copy: a server calendar is the live copy, an `.ics` file is a snapshot an exporter
wrote earlier.

## The two views

### Sidebar — one month and today's agenda

The right-sidebar pane is meant to be open all day: a single month grid (never a
continuous scroll), then the selected day's agenda and an **Upcoming** list.
The header is one row we draw ourselves — deliberately **not** Obsidian's native
`nav-header`, because on mobile Obsidian relocates those buttons into the mobile
navbar and strands them at the bottom of the pane. It reads `‹ Month YYYY ›` on
the left, with the Today, reload and **open full calendar** icons on the right.

- `‹ ›` step one month at a time; the calendar icon jumps back to today.
- A day shows at most three small marks under its number: a coloured dot per
  event (in its calendar's colour) and a ring per task. Nothing else is drawn —
  no fills, no `+N`.
- Today is its day number in the accent colour and bold. The selected day is a
  1px accent outline, never a tinted block.
- Tapping a day changes **only** the agenda and Upcoming list beneath the grid —
  it never opens or moves the full calendar. The selected day starts as today.
- Below the grid: that day's events (time + title, with the calendar's colour
  bar, the location on a second line) followed by its tasks as tickable
  checkboxes, using the same overdue rule as everywhere else. Then **Upcoming**
  lists the next 7 days after the selected day that actually have something on
  them. Both lists are plain rows separated by hairlines, with the calendar's
  thin colour bar on the left.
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
  narrow pane (a phone) the cells turn **square** — each one as tall as it is
  wide, so the six-week grid is about six cell-widths tall instead of stretched
  down the pane — and a cell shows dots for events and rings for tasks under the
  day number. The selected day's agenda then takes the height that is left below
  the grid and scrolls inside itself when the day is long.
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
and dark themes alike: the pane's background is inherited (never painted), and
**nothing is filled** — day cells, chips, agenda rows, Upcoming headings and the
view switcher are all transparent, because they are plain elements rather than
`<button>`s (a theme's button skin cannot leak onto a calendar cell). What
separates things is a hairline: the full panel's grids use single
`--background-modifier-border` lines, the sidebar's mini-month one line under
each week. Text uses `--text-normal` / `--text-muted` / `--text-faint`, today is
the accent-coloured bold day number, the selected day is a 1px
`--interactive-accent` box and the active view is accent text over an accent
underline. Rows keep the thin calendar-colour bar and answer a hover with a
colour change, not a grey wash. The only literal colours are the per-calendar
colours you pick and the red "now" line.

On mobile the views clear Obsidian's floating toolbar at the bottom:
`--mobile-toolbar-height` (96px when the theme exposes nothing) plus
`env(safe-area-inset-bottom)`, applied to the pane, the sidebar and the
Agenda / Week / Day views alike, so the toolbar never covers the last week, the
last hour or the end of a list.

### Event details

Tapping an event anywhere — a month chip, an agenda row, a Week/Day block, the
all-day strip — opens an Obsidian **modal**: the calendar's dot and the title,
**When**, **Where** (when there is one), the calendar, then the description as
plain text clamped to six lines with a **Show more** / **Show less** toggle. It
closes with Obsidian's own `×`, with Esc, with a tap outside it, or with the
system back button. A faint line at the bottom says it is read-only.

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
moved is read again. Nothing about a vault file's events is cached in
`data.json` — the vault is the only copy, and there are no credentials in it.

### Events (CalDAV servers, optional)

With a server configured, each ticked collection is fetched with
`REPORT calendar-query` for the visible window (padded a month either side,
capped at 12 months) and parsed by that same `ical.js` path, so a server event and
a vault event are the identical object by the time a view sees it. The last
successful fetch per collection is cached in `data.json` — occurrences only — and
a failed fetch keeps showing it, with `offline · last synced HH:MM` in the header.
A password never appears there: only the name of the secret in Obsidian's secret
storage.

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

- No creating, editing or deleting events, and no writing to `.ics` files or to a
  CalDAV server. Fetching is read-only (`PROPFIND` + `REPORT`); nothing is ever
  `PUT` or `DELETE`d.
- No network access unless you add a CalDAV server. With no server configured
  there is no client, no discovery, no password and no fetch cache in use at all;
  getting `.ics` files into the vault stays the job of an exporter outside
  Obsidian.
- No OAuth, no Google/Microsoft account sign-in, and no CalDAV *writes*; the server
  source is Basic-auth CalDAV only.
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
npm test         # vitest: task lines, 🔁 expansion, .ics → occurrences, folder rules,
                 #         CalDAV replies, cross-source de-duplication, day buckets
```

Copy (or symlink) `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/lam/` to try a build.

## License

MIT
