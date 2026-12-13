# Lam

A calendar for Obsidian in two views over one data layer:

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

Reading is what Lam is for, and with no CalDAV server configured it makes no
network requests at all — a server-side exporter writes the calendar files into
the vault, and every device only reads them. The exporter's `.ics` files stay
**read-only, always**.

Lam can write in exactly two places:

- **one calendar of its own** (see [The own calendar](#the-own-calendar)): events
  you create in Lam, stored in the vault, optionally mirrored one-way to a CalDAV
  server;
- since **0.6.0**, a **CalDAV collection that grants write** — a server calendar
  whose `DAV:current-user-privilege-set` allows it is editable in place (see
  [Editing a server calendar](#editing-a-server-calendar-060)).

## Install (BRAT)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and enable it.
2. *BRAT → Add beta plugin* → `dxcently/lam`.
3. Enable **Lam** in *Settings → Community plugins*.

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
if your exporter writes elsewhere. A file that lives somewhere else can still be
read: *Settings → Lam → Sources → Additional calendar files* takes an `.ics` file
from anywhere in the vault, or a folder (which adds every `.ics` file directly
inside it).

```bash
# an example of the server side, run by cron — NOT by Obsidian
curl -s -u "$USER:$PASS" \
  "https://calendar.example.com/$USER/personal/?export" \
  > "02 ◇ BALTHASAR/Calendar/Personal.ics"
```

Anything that produces a normal iCalendar file works: Radicale, Nextcloud,
Google Calendar's secret address, `khal`, or a script of your own.

### 2. Settings → Lam

Settings is five groups, each one card with a row per setting:

- **Sources** — the vault folder, then one row per `.ics` file it holds (name,
  path, colour, show/hide), then the additional calendar files chosen from
  elsewhere in the vault, then **Reset colours**.
- **Own calendar** — the one calendar Lam writes: its folder, its row in the
  list, then the **Tasks** calendar's row (0.6.12), and the optional publish
  target. See [The own calendar](#the-own-calendar).
- **CalDAV servers** — optional; one group per server. See
  [CalDAV servers](#caldav-servers-optional).
- **Tasks** — how vault tasks are read and placed. Its show/hide and colour are
  the **Tasks** calendar's row above, beside `Lam`.
- **Display** — how the calendar looks (0.6.14): the marker style, which day a
  week starts on, and whether week numbers and day numbers are shown. Nothing
  here changes what is read.

| Setting | What it does |
| --- | --- |
| Calendar folder | Vault folder holding the `.ics` files (default `02 ◇ BALTHASAR/Calendar`). Every `.ics` file directly in it is one calendar, named after the file; Lam never edits them and makes no network requests for them. Type the path (a fuzzy dropdown of the vault's folders completes it, whole-path, showing full paths) or press **Browse**. A folder that is not in the vault is marked *(missing)* and nothing is read from it. |
| *(one row per file)* | Each `.ics` file found, with its colour and a show/hide toggle. New files get the next colour from a small palette. |
| Additional calendar files | Read-only `.ics` files from **anywhere** in the vault, on top of the folder's: one row each (name, path, colour, show/hide, **×**), and a field under the list that takes an `.ics` file — or a **folder**, which adds every `.ics` file directly inside it. Files already read (in the calendar folder, or already listed) are skipped. They are watched, parsed and de-duplicated exactly like the folder's; one whose file is gone shows *(missing)* and is skipped. |
| Reset colours | Hand the palette out again in file order, additional files included. Server calendars and the own calendar keep their own colours. |
| Own calendar folder | Where Lam's own events live, one file per event (default `<Calendar folder>/lam`). Type it or **Browse** for it; **Reset** goes back to the default. The folder is created when the first event is saved into it, so it does not have to exist yet. |
| Lam | The own calendar's colour and show/hide toggle, like any other calendar's. |
| Tasks | The vault's tasks as one calendar (0.6.12): a colour and a show/hide toggle, exactly like any other calendar's. Nothing is written for it — the tasks stay in their notes. This row replaces the old *Show tasks* switch, whose value it takes over. |
| Publish to / Calendar | Optional one-way mirror of the own calendar to one CalDAV collection. **None** (the default) means nothing is ever sent. |
| Include tasks | On by default: the publish also mirrors the vault's dated open tasks, one all-day event each, into that same collection. See [Publishing](#publishing-optional-one-way). |
| CalDAV servers | Optional; see [CalDAV servers](#caldav-servers-optional) |
| Show done items | Off by default (0.6.13 renamed it — the stored key is still `showDone`): finished work is hidden **in the lists**. That is a task in one of Obsidian Tasks' `DONE` statuses, one of its `CANCELLED` ones, or a line carrying `✅`, and an event marked done from Lam. In-progress and waiting tasks always show, and the month dots and the Week/Day grid always keep a done event, faded, so the calendar has no holes. |
| Overdue tasks on today | On by default: unfinished tasks from past days also appear on today, marked overdue |
| Upcoming range (days) | **14** by default (1–90): how far ahead the sidebar's **Upcoming** list looks. It lists only the days in that range that hold something, so a longer range finds the first quiet week's item. |
| Warning days | **3** by default (`0` turns it off). Tasks and days this close to today are highlighted, and a task due inside the window with no `⏳` scheduled date also appears under today as `In N d.`, counting as urgent in the High priority section. |
| Excluded folders | Tasks in these folders are ignored. One row per folder — its path, with **×** to drop it — and a field under the list that takes an existing folder (typed with the same fuzzy dropdown, or **Browse**); it clears after adding. |
| Marker style | **Dots** (the default) draws the marks under a day number as 5px round dots for events and 5px round rings for tasks — what 0.6.13 drew; **Squares** draws the same two as squares and square outlines. It covers Month, Year and the sidebar mini-month. A done mark is still faded and an out-of-month day still dimmed, either way. |
| Week starts on | **Monday** (the default) … **Sunday**: the dropdown replaced the 0.6.13 *Week starts on Monday* toggle, and a stored `true` was migrated to Monday and a `false` to Sunday. Everything shaped like a week follows it — the weekday headers, the month grids (Month, Year, sidebar), the Week view's range and label, the start-of-week step, and the week numbers below. |
| Show week numbers | Off by default. On: Month and the sidebar mini-month grow a narrow leading column holding each row's week number, the Week view's label ends with "· W50", and the first day heading of each week in a list says it too. The Year mini-months are left alone — another column of tiny numbers would be far too dense. See [Week and day numbers](#week-and-day-numbers-0614). |
| Show day numbers | Off by default. On: the day headings in the lists and the Day view's own label append the day of the year, "· day 347", faint. The events and tasks under them are unchanged. |

Every path setting above offers the same two ways to answer it — type it, with a
fuzzy dropdown of the vault matched against the whole path, or press **Browse**
for Obsidian's own picker — and the value is saved either way. A folder or file
that is no longer in the vault is still shown with a faint *(missing)* rather
than silently replaced.

Open the pane from the ribbon calendar icon or the *Open calendar view* command.

Files are read once and re-parsed only when they change: Lam listens for vault
`create`/`modify`/`delete`/`rename` events for them, and because a non-Markdown
file may never be indexed it also checks the files' mtimes every 60 seconds and
whenever a window gains focus. The refresh button in either view checks
everything immediately — server calendars included, when there are any. The own
calendar folder is watched exactly the same way, so an event another device
wrote shows up here too.

### CalDAV servers (optional)

Calendars can also be read straight from a CalDAV server (Radicale, Nextcloud,
Baïkal, …) instead of — or as well as — a folder of exported `.ics` files. This
is entirely optional: **with no server added, Lam never opens a connection**, and
the vault folder remains the source it always was.

*Settings → Lam → **CalDAV servers** → **Add server***, then fill in the new
server's group:

| Field | What it does |
| --- | --- |
| Name | Your label for the server, shown as its group's heading |
| Base URL | e.g. `https://radicale.example.com`; the principal's path is appended to it. Trailing slashes are trimmed, and a web-calendar address pasted from the browser — one ending in `/.web` — is reduced to the server root. |
| Username | The account used to log in |
| Password | Stored in **Obsidian's secret storage** — see below |
| Calendar owner | *Optional.* The principal whose calendars are listed, when that is not the account you log in with. Logging in as `magi` to read `khoa`'s calendars means owner `khoa`. Empty: the username. **Case matters**: `/Khoa/` and `/khoa/` are different paths. |
| Refresh interval | How often this server is re-fetched, in minutes (default **15**) |
| Calendars | **Discover calendars** — `PROPFIND Depth: 1` on `/<owner>/`, listing the VEVENT calendars it finds, with display name, colour and the `current-user-privilege-set` that decides whether Lam may edit it. Until it has run the row says *No calendars yet — run Discover calendars.* |
| *(one row per calendar)* | Tick the ones to show, and give each its colour. A calendar Lam may not write carries a small faint **read-only** tag. |
| Remove server | Drops the server and its calendars from the plugin. The password is left in Obsidian's secret storage. |

A server is asked for its calendars with `PROPFIND` and for events with `REPORT`,
always through Obsidian's own `requestUrl`; **with no server added, nothing is
fetched.**

The three connection fields turn off the phone keyboard's help
(`autocapitalize="none"`, `autocorrect="off"`, no spellcheck) and values are
trimmed on save, because a URL, an account and a path are used verbatim: a
keyboard that capitalises `khoa` into `Khoa` asks for a different CalDAV path and
gets a `403`. Nothing is lowercased for you, and if Discovery is refused or finds
nothing at the principal path the notice names the exact path it tried —
*No access to `/Khoa/` — check the calendar owner's spelling and capitals.*

**The password never enters `data.json`.** It is written to Obsidian's secret
storage (Obsidian 1.11.4+), and `data.json` records only the *name* of that secret
(`secretId`). If secret storage is unavailable, Lam refuses to save a password,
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

Each collection's `current-user-privilege-set` is read at every Discover and
again on every refresh. A calendar that grants `write` or `write-content` is
editable in Lam; anything else — including a server that sends no privilege
information at all — is read-only. A refused write (HTTP 401/403) marks that
calendar read-only again until the next Discover.

Calendars from every source are listed together, each with its own colour and
show/hide toggle. When two calendars yield the same event — same `UID`, same
`RECURRENCE-ID`/occurrence start — it is shown once, preferring **Lam's own
copy**, then **CalDAV**: the own copy is the one Lam writes, a server calendar is
the live copy, and an `.ics` file is a snapshot an exporter wrote earlier.

## The own calendar

Everything above is read-only. Lam also has **one** calendar it can write —
**Lam** — which appears in the calendar list like any other, with its own colour
and show/hide toggle.

### Where it lives

The vault is the authority. Each event is **its own file**, `<uid>.ics`, in the
own calendar folder (default `<Calendar folder>/lam`), holding a complete
`VCALENDAR` with one `VEVENT` (`PRODID:-//lam//EN`), written through Obsidian's
vault adapter — so it syncs with the rest of the vault and works on mobile.

One file per event is the point: two devices editing two different events never
touch the same file and cannot conflict. A `.ics` file the exporter placed
*directly* in the calendar folder is still a read-only calendar; only the
subfolder is Lam's own.

### Creating and editing

- **+** in either header starts a new event. In **Week** and **Day**, a click on
  an empty hour slot starts one at that hour; in **Month**, a double click — or a
  press-and-hold on touch — on a day starts an all-day one. The sidebar's **+**
  starts a timed event on the selected day.
- The form is **Calendar** (the own calendar, or a writable server calendar),
  **Title** (required), **All day**, **Start** and **End** (the end follows the
  start until you set it yourself), **Location**, **Notes** (written as the
  event's `DESCRIPTION`) and **Linked notes**. A new event starts on Lam's
  own calendar; pick another calendar in the form to put it there instead.
- Every text-like control — Title, the native date and time pickers, Location
  and the Notes textarea — is one and the same field, styled by the theme the way
  Obsidian's own settings fields are: the form-field background, a hairline
  border, a small corner and the accent border on focus. The wide ones sit full
  width under their own label on the same left and right edges; Start and End put
  the date and the time side by side (date three fifths, time two) at equal
  height; the **All day** toggle stays a small control on the right of its own
  row. **Notes** is full width, about five lines tall, and you can drag it
  taller.
- Tapping an own event gives **Edit** and **Delete** (Delete asks for
  confirmation) in its details. A read-only event keeps the plain *Read-only*
  line.
- Editing rewrites the file **in place**: every property Lam does not manage is
  kept, and `SEQUENCE` is bumped with `LAST-MODIFIED` and `DTSTAMP` stamped, so
  other apps see the change. Timed events are written in UTC; all-day events as
  `VALUE=DATE` with an exclusive `DTEND`.
- **No recurrence editing for own events** in this version: there is no repeat
  control, and an own event that somehow carries an `RRULE` opens read-only with a
  note saying so. (A *server* series can be edited as a whole — see
  [Editing a server calendar](#editing-a-server-calendar-060).)

### Linked notes (tracking notes within events)

An event can track notes from the vault. Each one is stored twice in the event
file — `X-LAM-NOTE:<vault path>`, which is what Lam reads, and an `ATTACH` holding
an `obsidian://open?vault=…&file=…` URI, which makes the link visible and
clickable in other calendar apps.

- The form's **Add note** picks a Markdown file with Obsidian's own
  `FuzzySuggestModal`; **Remove** drops it from the list.
- **New note** (0.6.15 — it read "New note for this event", which the row it sits
  on already says) creates `<title> <YYYY-MM-DD>.md` in your default new-note
  location, with `event: <uid>` and `date: <YYYY-MM-DD>` frontmatter, links it and
  opens it. Its `aria-label` is "Create a new note linked to this event".
- The details modal lists linked notes as internal links; tapping one opens the
  note.
- Rename or move a linked note — or a folder holding one — and every event Lam
  can write that points at it is updated (own files in place, server events with a
  `PUT`), so the link does not break.
- Nothing is generated in the other direction yet: the note's `event:` key is
  there to be used, and nothing reads it back.

### Editing a server calendar (0.6.0)

A CalDAV calendar whose privilege set grants write is an equal of the own
calendar in Lam: the **+** can create an event on it, and its events' details
carry **Edit** and **Delete**. The event form is the same one, so **Calendar** is
the only new row — and it is fixed while editing, because this version does not
move an event between calendars.

- **Create** writes `<collection>/<uid>.ics` with a fresh UID, the same body
  builder as an own event (UTC for timed events, `VALUE=DATE` with an exclusive
  `DTEND` for all-day), and `If-None-Match: *` so nothing can be overwritten.
- **Edit** starts from the resource's **own text as fetched** — `VTIMEZONE`,
  `VALARM`, `RRULE` and any property Lam does not manage are kept — changes only
  `SUMMARY`, `DTSTART`/`DTEND`, `LOCATION`, `DESCRIPTION`, the `X-LAM-NOTE` /
  `ATTACH` note links, bumps `SEQUENCE` and stamps `LAST-MODIFIED` / `DTSTAMP`,
  then `PUT`s it back to the resource's own href with `If-Match: <etag>`.
- **Delete** removes the resource href, guarded by the same etag.
- The etag and href of every object are kept **in memory** per resource (never in
  `data.json`), refreshed with each fetch.
- A successful write refetches that one calendar at once, so the view shows the
  change without waiting for the refresh interval.

**Conflicts.** If someone else changed the event between the fetch and the write,
the server answers `412 Precondition Failed`. Lam never overwrites it: it refetches
the calendar, says *"This event changed elsewhere — reloaded"*, and reopens the
form on the fresh version. A `401`/`403` says the login may not write that
calendar and marks it read-only until the next Discover; any other status is
reported with its number and nothing local changes.

**Recurring events.** No single occurrence is ever edited. An event with an
`RRULE` offers **Edit series** (title, location, notes, linked notes and the first
occurrence's start/end — the repeat rule is untouched) and **Delete series**
(which removes every occurrence). An occurrence that is itself a `RECURRENCE-ID`
override — one instance changed separately — opens read-only with a note saying
so. There is no way to create a recurring event in Lam.

**Linked notes** work here exactly as on an own event: `X-LAM-NOTE` plus an
`ATTACH` holding an `obsidian://` URI. Renaming or moving a linked note rewrites
the server event too; if that `PUT` fails it is retried after the next refresh and
never blocks the rename.

The publish-target collection is deliberately **excluded** from all of this: it is
Lam's own mirror of the vault calendar, so it is edited in the vault, not in
place.

### Publishing (optional, one-way)

*Settings → Lam → Own calendar → **Publish to*** picks a configured CalDAV
server, and **Calendar** the collection on it (run **Discover calendars** on that
server first). Pick a collection of its own — one named **Lam** is the safe
choice.

With a target set, Lam **mirrors** the own folder to that collection:

- `PUT <uid>.ics` for every event that is new or whose contents changed, compared
  against a content hash kept in plugin data. Idempotent, so several devices
  publishing the same state is harmless;
- `DELETE <uid>.ics` for an event deleted locally — and **only** for a UID Lam
  published itself and still has a record of. Nothing else in the collection is
  ever touched, and a `404` counts as done.
- It runs after each local change (debounced a couple of seconds), on plugin load,
  and on that server's refresh interval. A failure changes nothing and is retried
  on the next round, shown as the same faint `offline` note a failed fetch uses —
  never as a blocking error.

Since **0.6.12** the same mirror carries the vault's **tasks** — see
[Publishing tasks](#publishing-tasks-0612); **Include tasks** (on by default) is
the switch that adds them.

The mirror is one-way: **Lam never reads events back from it into the folder**, so
edit a Lam event in Lam. To keep the collection from showing every own event twice
when it is also ticked as a source, the publish target is disabled in that
server's calendar list with *Lam publishes here*; and if it is somehow still
ticked, the cross-source de-duplication prefers the own-calendar copy.

The password is only ever used through Obsidian's secret storage, exactly as for
any other server, and every request goes through `requestUrl` — publish requests
included.

#### Publishing tasks (0.6.12)

With a publish target set, **Include tasks** (on by default) also mirrors the
vault's **dated, open** tasks into the same collection, so a calendar app that
adds Lam's calendar sees your tasks beside your events. It is the same mirror:
one content hash per UID in plugin data, `PUT` what changed, `DELETE` what Lam
published and no longer has, debounced a couple of seconds after a vault change,
retried on the next round and shown as the same faint `offline` note on failure —
so several devices publishing the same state stays harmless.

One task is one **all-day event** on the day it is placed on (`⏳` when it has
one, else `📅`):

```
SUMMARY:Pay rent
CATEGORIES:Tasks,home
DESCRIPTION:notes/home/todo.md
  obsidian://open?vault=My%20Vault&file=notes%2Fhome%2Ftodo.md
DTSTART;VALUE=DATE:20261215
TRANSP:TRANSPARENT
X-LAM-TASK:1
RRULE:FREQ=MONTHLY;BYMONTHDAY=15        (when the 🔁 rule is expandable)
```

- The **summary** is the task's text without its `#tags`; the tags ride in
  `CATEGORIES`, together with `Tasks`, so another app can filter on them.
- The **UID** is `lam-task-` plus a short hash of the note's path and the task's
  text — **not** of its dates or status. Ticking a task, moving its date or
  giving it a recurrence therefore rewrites the same resource instead of leaving
  an orphan behind. Two lines in one note that hash alike get `-2`, `-3` in line
  order.
- An expandable `🔁` rule becomes the equivalent `RRULE` (`FREQ`, `INTERVAL`,
  `BYDAY`, `BYMONTHDAY`) counting from the placement date; `when done` and
  unrecognised rules publish as a single event, because their next date is
  Obsidian's decision.
- Done and cancelled tasks, tasks that lose their date, deleted lines and tasks
  in *Excluded folders* simply leave the set, and the diff deletes them. Hiding
  the **Tasks** calendar in the filter does **not** unpublish — that flag is
  about what is drawn.
- **One-way**: Lam never reads the mirror back, and a task is ticked in Obsidian.
  When the publish-target collection is also visible as a source, occurrences
  carrying `X-LAM-TASK` (or a `lam-task-` UID) are ignored on read, so a task
  never shows twice.

## The two views

### Sidebar — one month and today's agenda

The right-sidebar pane is meant to be open all day: a single month grid (never a
continuous scroll), then the selected day's agenda and an **Upcoming** list.
The header is one row we draw ourselves — deliberately **not** Obsidian's native
`nav-header`, because on mobile Obsidian relocates those buttons into the mobile
navbar and strands them at the bottom of the pane. It reads `‹ Month YYYY ›` on
the left, with the Today, reload, [calendar filter](#the-calendar-filter-064) and
**open full calendar** icons on the right.

- `‹ ›` step one month at a time; the **Today** icon — lucide's `calendar-1`, a
  calendar with a `1` on it (0.6.10; plain `calendar` if the running Obsidian
  does not ship that icon) — jumps back to today.
- A day shows up to **six** small marks in ONE row under its number (0.6.15; three
  was the cap before): a round coloured dot per event (in its calendar's colour)
  and a round ring per task, 5px each (round again in 0.6.13; 0.6.10 had squared
  them) — or the same two as SQUARES with **Marker style** set to Squares
  (0.6.14). Events come first, in the order the day lists them, then the task
  rings; nothing else is drawn — no fills, no `+N`. A day holding more than six
  draws **five marks and a small faint `+`** in the sixth place, because a second
  row would make that cell taller than its neighbours. The six marks and the 2px
  between them need 40px: a cell narrower than that inside its own padding (the
  sidebar on a small pane) tightens the gap to 1px (35px) rather than dropping a
  mark, so the row is always one row. The day number is centred over those marks,
  so a single digit sits exactly above them, and a day of the previous or next
  month is faint enough to read as spill-over: `--text-faint` at 45% opacity,
  marks included.
- With **Show week numbers** on, a narrow leading column carries each row's week
  number (0.6.14) — faint, tabular, and not a target.
- Today is its day number in `--text-accent`, bold. The selected day is a 1px
  accent outline with a small theme corner (`--radius-s`), never a tinted block.
- Tapping a day changes **only** the agenda and Upcoming list beneath the grid —
  it never opens or moves the full calendar. The selected day starts as today.
- Below the grid: that day's **High priority** section (only when the day shown
  is today), then the day itself — its events and its tasks, one Org-agenda-like
  row each, described under [List rows](#list-rows-068-tightened-in-069-and-0611). Then
  **Upcoming** lists the next days after the selected day that actually have
  something on them, scanning as far as **Upcoming range (days)** (14 by default)
  and stopping at 7 days, drawn with the same rows — each heading saying how far
  off it is ("Wed 16 Dec · in 3 d.").
- The **open full calendar** icon in the header opens the full panel.

### Full panel — a tab in the main area

Opens with `workspace.getLeaf('tab')`, so it lives beside your notes rather than
in the sidebar. If it is already open, that tab is revealed instead of a second
one being created. Commands: **Open full calendar** (and the sidebar button).

- **Year** — all twelve months of the year in one view as small grids (4
  columns wide, 3 on a narrow pane), with a 5px round dot (or a task's ring) on
  every day that has something, under a day number centred in its cell (0.6.10),
  and the same faint spill-over days each mini-month draws (0.6.13). A year cell
  keeps **three** marks and no `+`: twelve mini-months in one pane have no room
  for more, which is why 0.6.15's six-mark row is Month and the sidebar only.
  These mini-months never take the week-number column of 0.6.14: another column
  of tiny numbers would be far too dense.
  Tapping a day opens **Day** for it; tapping a month's name opens that month.
  `‹ ›` change the year.
- **Month** — **one month at a time**. `‹ ›` or a horizontal swipe change it.
  A wide cell lists up to three events (time + title, calendar colour bar) plus
  `+N more`; tapping any of them opens that day's agenda under the grid. On a
  narrow pane (a phone) the cells turn **square** — each one as tall as it is
  wide, so the six-week grid is about six cell-widths tall instead of stretched
  down the pane — and a cell shows round dots for events and round rings for
  tasks under the day number (or squares, per **Marker style**) — up to six in
  one row, with five and a faint `+` when the day holds more (0.6.15) — which is
  centred so it sits exactly above them. With **Show week numbers** on, a narrow
  leading column carries each row's week number (0.6.14). The grid and the selected day's
  agenda then scroll together under
  the header, and neither is sized from the pane's height, so a pane shortened by
  the on-screen keyboard (with the search field focused) scrolls instead of
  squeezing one row's day numbers onto the next row's line.
- **Week** / **Day** — a real 24-hour time grid: hour labels in a left gutter,
  hour lines, events placed and sized from their start and end as **colour
  blocks** (a soft tint of the calendar's colour, a solid bar down the left, the
  title, and the time range + location on a second line when the block is tall
  enough), overlapping events side by side with a small gap between them, the
  all-day events and tasks in a strip on top, and a red line at the current time.
  Opening the mode scrolls to the current hour (or to 08:00 when today is not on
  screen). The hour rows **zoom** (0.6.14) — see
  [Zooming the time grid](#zooming-the-time-grid-0614).
- **Week on a narrow pane** is a phone calendar's week: the whole week **fits the
  width** — a fixed ~40px hour gutter and seven equal day columns, nothing
  scrolling sideways. The three rows (day header, all-day strip, hours) share one
  column template, so each weekday label sits exactly over its column. A sticky
  header shows the weekday and the day number (today's in `--text-accent` bold,
  the focus day underlined in the accent), and under it a compact strip shows at
  most three round dots (events, in their calendar's colour) and round rings
  (tasks) per day.
  Tapping a day header or its strip opens that **Day**. Timed events are colour
  blocks — a soft tint of the calendar's colour with a solid bar down the left
  and the title on one line; two overlapping events sit side by side and a
  third becomes a small `+N`. Hour rows are ~44px until you zoom them and the
  red now line appears only in today's column. **Day** view on a narrow pane is the same grid with one
  column, keeping the full strip — chips, and tasks with their tick boxes.
- **Agenda** — the next 30 days, grouped by day, empty days skipped. Each item
  is one [list row](#list-rows-068-tightened-in-069-and-0611), and each day heading after
  today also says how far off it is ("· in 3 d.", "· tomorrow"); when the list
  starts at today it opens with a **High priority** section.
- The panel keeps **one focus date** — the day last selected or navigated to —
  across all five views, so picking the 17th in Month and switching to Week shows
  the week that holds the 17th. `‹ ›` step that date by the unit you are in (a
  year, a month, a week, a day, or 30 days), the **Today** icon (`calendar-1`,
  0.6.10) returns to today,
  the reload button re-reads the files and the [calendar
  filter](#the-calendar-filter-064) icon beside it shows or hides any calendar.
  The view switcher is a compact segmented control in the same header, and the
  view plus the focus date are saved in the tab, so a reload restores both.

The two views carry almost no chrome of their own, so they look native in light
and dark themes alike: the pane's background is inherited (never painted), and
**nothing is filled except an event block**, whose tint is
`color-mix(… 22%, transparent)` of its own calendar's colour — day cells, chips
outside the Week/Day strip, agenda rows, Upcoming headings and the view switcher
are all transparent, because they are plain elements rather than `<button>`s (a
theme's button skin cannot leak onto a calendar cell). What separates things is a
hairline: the full panel's grids use single `--background-modifier-border`
lines, the sidebar's mini-month one line under each week. Text uses
`--text-normal` / `--text-muted` / `--text-faint`, today is its day number in
`--text-accent`, bold, and the word "**Today**" beside today's day heading is the
darker `--lam-today` (narrowed in 0.6.14 to that one word; it is
`color-mix(… 68%, black)` of the accent, 58% in a light theme), the focus day is
a 1px accent underline in Week/Day and a 1px
`--interactive-accent` box with a small corner in Month, and the active view is
accent text over an accent underline. List rows have no colour bar and no dot of
their own (0.6.10) — the source name carries the calendar — and answer a hover
with `--background-modifier-hover`. Colour BARS exist only inside the Week/Day
grid, where a block's extent is the event itself. Every corner a calendar surface
draws is square (0.6.10) — event blocks, all-day chips, the filter chip — and
since 0.6.13 the day marks are round dots and rings again, the selected day
takes a `--radius-s` corner, and inputs, buttons, menus and modals keep
Obsidian's own radius. The only literal colours are the per-calendar colours you
pick, the red "now" line, and the black the "Today" word is mixed towards.

On mobile the views clear Obsidian's floating toolbar at the bottom:
`--mobile-toolbar-height` (96px when the theme exposes nothing) plus
`env(safe-area-inset-bottom)`, applied to the pane, the sidebar and the
Agenda / Week / Day views alike, so the toolbar never covers the last week, the
last hour or the end of a list.

### Zooming the time grid (0.6.14)

The Week and Day grids zoom, and there is no button for it — the gesture is the
control:

| Gesture | Where |
| --- | --- |
| **Pinch** with two fingers | touch, any device |
| **Ctrl/⌘ + wheel** | desktop (a trackpad pinch arrives as this) |

Both change the height of an hour row between **24px and 120px** (44px until you
zoom), and the time under the pinch's centre — or under the mouse pointer — stays
where it is on screen, so zooming in on 14:00 leaves 14:00 under your fingers
instead of scrolling away. One value is shared by **Week and Day, wide and
narrow**: zoom Day on a phone, open Week, and the rows are the same height. It is
saved in settings (debounced — one write per gesture, not one per frame), with no
row of its own in Settings.

What does **not** change:

- a one-finger drag and a plain wheel still scroll, and an empty hour slot still
  opens the new-event form on a single tap;
- a two-finger gesture is never read as a tap: for half a second after a pinch,
  taps inside the grid are swallowed, so a pinch that ends over an event block or
  an empty slot opens nothing;
- the blocks keep their proportions, because they are placed from the same hour
  height the gutter uses — an all-day chip, an hour label and an event block on
  the same line stay on the same line;
- the text rules hold at every zoom: a block that cannot show a second line shows
  its title alone, and the time range + location appear exactly when the block is
  tall enough to show them whole (a 30-minute event is always one centred line).

### Week and day numbers (0.6.14)

Two settings, both **off** by default, add a little quiet reference text —
everything else about a day is unchanged.

**Show week numbers** — a narrow leading column in **Month** and in the sidebar
mini-month, holding each row's week number (`--text-faint`, a step smaller,
tabular figures). It is a label: nothing in the grid treats a tap on it as
anything. The Week view's header label ends with "· W50", and a **day heading in
a list** says it too — but only for the **first day of each week the list shows**,
never on all seven. The **Year** mini-months take no column: another column of
tiny numbers would be far too dense.

The numbering follows **Week starts on**:

- weeks that start on **Monday** use **ISO-8601** — week 1 is the week holding
  the year's first Thursday, so a week at either end of the year belongs to the
  year its Thursday is in (Friday 1 January 2027 is still week 53 of 2026);
- any **other** start day uses the plain scheme: week 1 is the week containing
  **1 January**, and weeks begin on the chosen day, so a week that straddles New
  Year belongs to the year whose 1 January it holds — every week gets exactly one
  number.

**Show day numbers** — the day of the year (1–366), appended to the same
headings ("· day 347", faint) and to the **Day** view's own header label. It
counts on UTC midnight, so a daylight-saving hour can never be counted twice or
lost. Leap years have a 29 February and a 366th day.

### The calendar filter (0.6.4)

Both headers carry a **filter** icon next to the reload button. It opens one
menu — a popover on desktop, a sheet on mobile — listing **every** calendar Lam
reads, grouped by source (see [grouped by source](#the-filter-grouped-by-source-066))
and in the same order Settings draws them: the calendar folder's `.ics` files and
the additional calendar files, the own **Lam** calendar, then each server's
calendars. Each row has its calendar's colour as a `●` and a tick for its saved
show/hide flag; tapping one flips that flag (the very same one the settings
toggle writes, so the menu and settings always agree), and both open views
redraw at once. The menu reopens where it was after each tap, so several
calendars can be ticked in a row. Under the list, **Show all** / **Hide all**.
The vault's tasks are a calendar too (0.6.12 — see
[Tasks are a calendar](#tasks-are-a-calendar-0612)), so they are a `Tasks` row
under **Lam** rather than a tick of their own, and on a full panel the **Lam**
section also offers **Show only Lam** / **Show only Tasks**, which sets the
temporary single-calendar filter (the same one an opened `.ics` file sets).
While any calendar is hidden the button itself turns accent
coloured, so a filter that is on is visible without opening anything. The
temporary one-calendar filter from [opening an `.ics`
file](#opening-an-ics-file-061) still wins while it is on: the menu's first line
then reads `Showing only: <name>` with a **Clear** action.

### The filter grouped by source (0.6.6)

Since **0.6.6** the filter menu is no longer one flat list: it is grouped by
where each calendar comes from, with a heading over each section, in this order
— **Vault files** (the calendar folder's `.ics` files, then *Additional calendar
files*), **Lam** (the own calendar, then the **Tasks** calendar since 0.6.12),
then one section per CalDAV server, headed
by the server's name (its host when the name is empty). Headings are plain label
rows in Obsidian's own style, a section with no calendars is left out entirely,
and sections are separated by separators. Everything else is unchanged: the same
checkable rows and colours, the same single saved show/hide state, the accent
active state on the button, and the `Showing only: <name>` line when a single
`.ics` file is open. Settings → Sources already drew the calendars in this same
grouping and order (Sources holds the vault files, *Own calendar* holds Lam, each
server a card of its own), so it needed no change.

### Search and go to date (0.6.5)

- **Search** — the search icon beside the filter icon opens one field under the
  header; while it has text, every view shows only matching events and tasks
  (case-insensitive, all terms must match, `#tag` matches tags by prefix), and the
  query lives in that view alone — never in the settings, gone when it closes.
  The `✕` at the right of the field closes the search in one tap — it clears the
  query, hides the row, drops the icon's accent state and redraws unfiltered —
  and `Esc` in the field does exactly the same, in the sidebar and in the full
  panel alike.
- The term `done` finds finished work of BOTH kinds — a done task by its state
  name and a done event by the mark Lam keeps for it (0.6.13).
- **Go to date** — tap the header's range label (the sidebar's month label too) to
  open a small *Go to date* modal: pick a day, press **Go**, and the panel keeps
  its view and moves its focus date there.

### List rows (0.6.8, tightened in 0.6.9, 0.6.11 and 0.6.15)

The three **list** surfaces — the sidebar's day agenda, its **Upcoming** list and
the full panel's **Agenda** view (and every ```lam``` block, which reuses the same
renderer) — draw each item as one plain line built from three columns, like an
Org agenda entry. Week/Day grids, Month and Year are unchanged.

```
   09:00–10:00   Stand-up                Personal
[ ]             [A] Call the plumber    Notes · Due today
[ ]             [-] Old idea            Todo · 3 d. late
[ ]             [B] Draft the deck      Work · Sched. 2 d. ago
```

Three columns, and the first visible thing in a row starts at the same left edge
as the day heading above it: a **leading cell** that holds an event's **time**, or
a task's **checkbox** (0.6.15 took the checkbox off the event row — a task's box
is a task's status, and a meeting is not ticked off in a list of meetings), the
**title** with a task's **priority** letter in front of it, then the **source** —
a task's note basename, or an event's calendar name, written in that calendar's
own colour.
The leading cell has ONE fixed width, the wider of the two things either kind
puts there — the longest time a day can print (`12:05–14:59`, ~11ch in tabular
figures) and the theme's checkbox — so an event's time sits at the list's left
edge, a task's box sits at it too, and the titles of both kinds line up to the
pixel (every row is its own grid, so only a fixed width can promise that). Rows
are separated by hairlines and hover with `--background-modifier-hover`.

Since **0.6.11** the source earns the title's line only when it is a **stamp** on
it, and the title always has priority for the first line:

- A source is inline at the right of the title ONLY when its rendered text — the
  name plus a task's "when" label — is **≤ 10 columns**, and it still leaves the
  title at least 60% of the row (the source column is `fit-content(40%)`, so the
  title cannot be squeezed further). Short and one-word: `Personal`, `Notes`.
- Anything longer gets a **second line of its own**, under the title, starting at
  the title's left edge (the same column the title starts in, not under the time
  or the task's box), in `--font-ui-smaller`. There it is shown **in full** and may
  wrap — never ellipsised — so `Work Calendar`, `Personal and Family` or
  `Notes · Due today` all read completely. Calendar names keep their calendar
  colour, a note's name stays `--text-faint`, and a task's status-coloured label
  follows the name on that line after ` · `.

```
16:00–17:00   The quarterly planning meeting
              Team · Due today
```

The title keeps its single-line ellipsis and, when the source is below, uses the
whole remaining width. A two-line row is simply taller — the hairline, the
vertical padding and the alignment with the day heading are unchanged. The rule
itself is the pure `sourcePlacement(text, …)` in `src/rows.ts`, decided per row
from the text (full-width CJK and emoji count as two columns, so a CJK name is
measured by its width, not its character count); a **container-query fallback**
still drops even a short source below once the list itself is under ~300px wide (a
phone, a small sidebar).

Since **0.6.10** a row carries **no dot and no colour bar**: the small dot that
used to lead an event's source is gone, because the calendar's name is already
written in the calendar's colour. A row's colours are all in its text, and a row
of a list stays a row of a list.

**Headings** follow the vault's own accent (0.6.10), so the skeleton of a list
reads at a glance and its colours never fight the theme: **day** headings —
"Wednesday, 16 December 2026", "Sat 19 Dec" — in `--text-accent` semibold, today's
the same accent one weight heavier (`font-bold`) and still carrying its "Today"
word; **section** headings ("Upcoming", "High priority") as quiet labels —
`--text-muted`, `--font-ui-smaller`, semibold, uppercase with a little
letter-spacing, not a colour at all. (0.6.9 used a fixed `--color-cyan` and
`--color-blue` here, which clashed on a theme whose accent is not blue.) In
Upcoming and the Agenda view every heading that is not today also says how far
off it is — "Wed 16 Dec · in 3 d.", "tomorrow", or "N d. ago" behind today —
faint, or `--color-orange` and semibold once the day is inside the warning window.

**Colour** is status, not decoration, and only ever the theme's own variables:
the priority letter is `--color-red` `[A]`, `--color-orange` `[B]`,
`--text-faint` `[C]`; the "when" label is `--color-red` for `N d. late`,
`--color-orange` and semibold for `Due today` and `In N d.` inside the warning
window, `--color-orange` for `Sched. N d. ago`, `--text-muted` for `Sched.`, and
`--color-yellow` for a custom status name. An `IN_PROGRESS` box glyph is `--text-accent` (0.6.10 — the accent, so it
follows the theme, where it used to be a palette blue), `DONE` fills
`--color-green`, a custom status edges its box in `--color-yellow`, `CANCELLED`
stays faint and struck through, and a `TENTATIVE` event says so in
`--color-yellow`. Titles stay normal text, so a list stays calm — and so does a
task's source, while an **event's** calendar name is drawn in that calendar's own
colour (0.6.9) — and since 0.6.12 a **task's** note name is drawn in the Tasks
calendar's colour, because the tasks are a calendar too
([Tasks are a calendar](#tasks-are-a-calendar-0612)).

A **projected 🔁 occurrence** carries no "when" label at all (0.6.13): the
copies share the real line's `📅`/`⏳` dates, so the 6 January copy of a task due
on the 10th used to read "In 3 d." — a countdown to a day that is not its own,
in the colouring of an urgency it does not have. A copy is just a day in the
series, so it stays plain, and its checkbox stays disabled.

The **when** label is one of `Sched.` (placed on today by its `⏳` date),
`Sched. N d. ago` (its `⏳` date has passed, in `--color-orange` — a slipped plan,
not a missed deadline, 0.6.12), `Due today`, `In N d.` (due inside the
deadline-warning window), or `N d. late` (overdue, in `--color-red`); with none of
those it is the task's status name whenever that name is not one of Obsidian
Tasks' four core ones, so a custom *Waiting* status reads `Waiting`. A due date
wins when both apply: an overdue `📅` reads `N d. late` even when the `⏳` is also
past.

#### Task states are Obsidian Tasks' states

A checkbox character means whatever the user's **Obsidian Tasks** settings say it
means. Lam reads Tasks' `coreStatuses` + `customStatuses` — each
`{ symbol, name, nextStatusSymbol, type }` — from the running plugin, or from
`<configDir>/plugins/obsidian-tasks-plugin/data.json` when the plugin is not
reachable, and re-reads them on load and when that file changes (checked on the
30-second tick). With Tasks absent it uses Tasks' own four defaults: ` ` Todo,
`x` Done, `/` In Progress, `-` Cancelled. A `NON_TASK` symbol is not a task at
all, so its lines are ignored. A character no status claims is a **to-do** task
whose character is preserved when the line is written back.

- The marker is a real task checkbox carrying `data-task` (the character) and, on
  its wrapping element, `data-task-type` — so Lam's own fallback glyphs follow
  what the character *means*: to do is the theme's empty box, done its tick, in
  progress a half-filled box, cancelled a dash. Any custom symbol gets the glyph
  of its type. The glyphs are the theme's colours — the accent in progress (it
  follows a non-blue theme accent, 0.6.10), green done, faint cancelled, yellow
  for a custom status.
- Row styling follows the type too: **cancelled** is struck through and faint,
  **done** is muted, everything else is normal text.
- **Tapping** the checkbox is exactly what Tasks does: it calls the Tasks API
  (`apiV1.executeToggleTaskDoneCommand`) and writes back the result, so the
  user's own status cycle, recurrence and `✅` date apply. Without the Tasks
  plugin it steps along the fallback table.
- **Right-click** (or press-and-hold on touch) opens a menu of the statuses by
  name, in Tasks' order, with the current one ticked. Choosing one replaces only
  the checkbox character — except a `DONE`-type status, which goes through the
  toggle when that is what the toggle would land on, and otherwise writes the
  character.
- **Show done items** (renamed in 0.6.13, same stored key) still governs finished
  work: `DONE` and `CANCELLED` types are hidden in the lists unless it is on, and
  so are events marked done. In-progress and waiting tasks always show.
- Search matches state names too: `waiting`, `doing`, `done`, `cancelled`.

#### High priority and the deadline warning

A list that **starts at today** — the sidebar's agenda when today is the selected
day, and the panel's Agenda when its focus date is today — opens with a **High
priority** section: the open tasks (`TODO` or `IN_PROGRESS`) at `🔺` or `⏫` that
are dated today or earlier, or whose `📅` due date falls inside the warning
window. Those rows are not repeated in the day list below.

**Warning days** (Settings → Tasks, `3` by default, `0` turns it off) is how far
ahead that window reaches: an unscheduled task due within it also appears under
today with the label `In N d.`, and on its due day it reads `Due today`. A task
with a `⏳` date already has a day of its own, so it gets no warning.

Since **0.6.9** the window is also what the list *colours*: `Due today` and
`In N d.` inside it are `--color-orange` and semibold, a day heading's countdown
suffix (`· in 2 d.`, `· tomorrow`) is orange too instead of faint, and
nothing further out competes with them — overdue stays `--color-red`, everything
outside the window `--text-muted`. Event rows get nothing extra: the warning is
about what is nearly due, not about what is merely coming.

### Tasks are a calendar (0.6.12)

The vault's tasks are listed as **one more calendar of Lam's own**: in the
calendar list — Settings → *Own calendar*, and the header filter menu's **Lam**
group — the own-events calendar `Lam` is followed by **Tasks**.

- It has a **colour** from the palette (changeable like any calendar's) and the
  **same show/hide toggle**; it replaces the separate *Show tasks* switch, whose
  value migrates into it once. **Show all** / **Hide all** include it.
- That colour is what marks a task as belonging to a calendar, wherever tasks
  are drawn: the square outlines under a day number in Month, Year and the
  sidebar, the tick box inside a wide month chip, the task chips in the Week/Day
  all-day strip (the same tint and left bar an all-day event's chip has), and the
  note's name on a list row — which reads exactly as before, now in the Tasks
  colour. Status and "when" label colours are unchanged.
- A full panel's filter menu offers **Show only Tasks** under **Lam**: the
  temporary single-calendar filter, so you can look at the tasks with no events
  around them. Like any temporary filter it is cleared from the header chip and
  never touches a saved toggle.
- Nothing else changes: **tasks still live only in notes**, ticking still goes
  through the Obsidian Tasks plugin, and Lam writes nothing new for them.

### Marking events done (0.6.13, re-homed in 0.6.15)

Every **event** row in a list — the sidebar's day agenda and Upcoming, the
panel's day list and Agenda view, and every ```lam``` block — marks **that
occurrence** done (a weekly meeting can be done on the 6th and still due on the
13th). Since **0.6.15** there is no checkbox on the row (0.6.13 put one there, the
same control a task's is): tapping the row's **time** (`18:35–21:39`, `all day`)
or its **calendar name** at the right flips the mark, and tapping the **title**
— or anywhere else on the row — still opens the details modal. Those two carry
`role="button"`, an `aria-label` of **Mark done** / **Mark not done**, a pointer
cursor and a `--background-modifier-hover` hover on a `--radius-s` corner, and
each stops its own click, so one tap never does both. A done event shows a small
green **✓** immediately before the time (no box), its title muted and struck
through, and its time and calendar name faded; a cancelled event has no such
control at all, because there is nothing left to do.
In the grids a done event is never hidden — a calendar should not have holes —
so its dot is drawn at 35% opacity and its Week/Day block keeps its place at a
10% tint with the title struck through.

**Where the mark lives:** in Lam's **own data**, `data.json`'s `doneEvents`, so
it syncs with the vault and never touches a calendar — which is what makes it
work for a **read-only** `.ics` file, for a server calendar Lam may not write,
and for an event two calendars both list (the key is the event's UID plus that
occurrence's start, so one event is one mark however it arrived). Publishing is
unaffected: what goes to the server is the event as it stands. Marks whose
occurrence is more than 400 days old are pruned on load. The event details modal
carries **Mark done** / **Mark not done** for every event, read-only ones
included, and a cancelled event (`STATUS:CANCELLED`) has no way to be marked done
at all.

### Opening an `.ics` file (0.6.1)

Since **0.6.1** the `ics` extension belongs to the full panel, so clicking a
calendar file in the **file explorer**, picking one in the **quick switcher** or
following a **link** to it opens the panel instead of a blank tab. What it shows
is decided by the path — one small, tested function
(`resolveIcsTarget` in `src/openFile.ts`):

- **`<calendar folder>/<name>.ics`** — one read-only calendar: the full panel,
  **filtered** to that calendar. A small chip in the header reads
  `<name> ✕`; tap it to clear the filter. The filter is *temporary*: it lives in
  the view, is cleared when the panel closes, and **never changes a show/hide
  toggle** — so a calendar you have hidden in settings still shows while
  filtered. **Tasks are hidden** while a filter is on, and only the filter's own
  events are drawn in every mode (Year, Month, Week, Day, Agenda).
- **`<own folder>/<uid>.ics`** — one event of [Lam's own calendar](#the-own-calendar):
  the panel opens on that event's **Day** and its details modal opens with it. No
  filter.
- **Any other `.ics` in the vault** — parsed and shown the same way (filter +
  chip, named after the file), **for this session only**: nothing is added to the
  settings and the file is never written to.
- Anything else is not ours to open.

Opening a file when a full panel is already open never stacks a second one — one
panel is left, showing what you opened. Opening the panel from the ribbon, the
command or the sidebar button is unchanged: no file, no filter.

The filter is bordered only — a hairline `--background-modifier-border` box with
`--radius-s`, muted text and no fill — so it looks native in light and dark
themes like the rest of the header.

### Event details

Tapping an event anywhere — a month chip, an agenda row, a Week/Day block, the
all-day strip — opens an Obsidian **modal**. Since **0.6.15** the calendar's
colour dot and the event's **title** are in the modal's own title bar, on the line
the close `×` sits on, wrapping to at most two lines with an ellipsis, and the body
starts with what the modal is for: **When**, **Where** (when there is one) and the
**Calendar**, as a two-column grid — labels in `--text-muted` at a fixed width,
values aligned beside them, one `--size-4-2` gap between rows — then the
description as plain text clamped to six lines, with **Show more** / **Show less**
as an underlined `--text-muted` text link under it (a link, not a bar) that only
appears when there really is more. It closes with Obsidian's own `×`, with Esc,
with a tap outside it, or with the system back button, and it keeps Obsidian's own
modal padding, so nothing touches its edges.

An event Lam can change — one on the **own calendar**, or on a **server calendar
that granted write** — also lists its linked notes as links and, under a faint
line saying where a change goes, ends with Obsidian's standard
`modal-button-container`: **Edit** as the call to action (the `mod-cta`) and
**Delete** in the warning style (`mod-warning`), right-aligned, wrapping on a
narrow modal. A recurring server event says **Edit series** / **Delete series**
instead. Everything else ends with a faint line saying it is read-only.

Since **0.6.13** every event that is not cancelled also offers **Mark done** /
**Mark not done**, beside Edit and Delete where those exist and on its own for a
read-only event — see [Marking events done](#marking-events-done-0613).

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
placed at their own time, and all-day, timed, `TZID` and multi-day events are
shown in local time. All-day values stay `YYYY-MM-DD`; a timed event with a
`DTSTART` and no `DTEND`/`DURATION` is zero-length and is shown as its start time
alone (`16:00`, never `16:00–16:01`) in every row, cell, modal and grid block,
whose block still gets a sensible 30-minute height (0.6.12). `STATUS` is read too: a
`CANCELLED` event is kept, drawn with its title struck through and the word
*cancelled* after it, and a `TENTATIVE` one carries *tentative* — editing a
status is out of scope, only reading it.

A file is parsed **once** and re-expanded per view, so only a file whose mtime
moved is read again. Nothing about a vault file's events is cached in
`data.json` — the vault is the only copy, and there are no credentials in it.

Opening one of these files opens the full panel filtered to that calendar — see
[Opening an `.ics` file](#opening-an-ics-file-061).

### Events (CalDAV servers, optional)

With a server configured, each ticked collection is fetched with
`REPORT calendar-query` for the visible window (padded a month either side,
capped at 12 months) and parsed by that same `ical.js` path, so a server event and
a vault event are the identical object by the time a view sees it. The last
successful fetch per collection is cached in `data.json` — occurrences only — and
a failed fetch keeps showing it, with `offline · last synced HH:MM` in the header.
A password never appears there: only the name of the secret in Obsidian's secret
storage.

The report asks for `getetag` alongside `calendar-data`, and each object's href,
etag and verbatim body are kept **in memory** for the session — that is what an
edit or a delete is sent to, and why `data.json` still holds no response bodies.

### Events (Lam's own calendar)

Lam's own events are read from the own folder by the same `ical.js` path, so they
are indistinguishable from any other event in the views — colour bar, all-day
strip, day buckets, de-duplication. What differs is only that they can be edited
(see [The own calendar](#the-own-calendar)) and that the folder is one Lam
writes: one file per event, `<uid>.ics`.

### Tasks (vault)

Any list line with a checkbox is a task. The Tasks emoji fields read are:

```
- [ ] Buy milk ⏳ 2026-01-10 📅 2026-01-12 🛫 2026-01-05 ✅ 2026-01-12 🔁 every week 🔺
```

- **placement**: `⏳` when present, otherwise `📅`. A task with neither is ignored.
- **field order does not matter** (0.6.12): every emoji field's value ends at the
  NEXT field emoji — `🔁 ➕ 🛫 ⏳ 📅 ✅ ❌ 🆔 ⛔` and the five priority emoji — or at
  a trailing `#tag` / `^block-id`, whichever comes first. Tasks' own order puts
  the `🔁` rule BEFORE the dates, so
  `- [ ] Pay rent 🔁 every month on the 15th 📅 2026-12-15 #home` reads its rule as
  `every month on the 15th` (before 0.6.12 it swallowed the rest of the line, so
  the task never repeated), and `every week on Monday, Wednesday 📅 …` repeats on
  both days. A task's `#tags` stay in its text, which is what search reads.
- **state**: the checkbox character, read through the Obsidian Tasks status table
  (see [Task states](#task-states-are-obsidian-tasks-states)). A `NON_TASK`
  symbol is not a task at all; an unknown one is a to-do task, preserved.
- **priority**: `🔺`/`⏫`/`🔼`/`🔽`/`⏬`, drawn as `[A]`/`[A]`/`[B]`/`[C]`/`[C]`
  and used by the High priority section. A line with none has no letter.
- `🛫` start and `✅` done are shown as metadata; `✅` counts as done, as does a
  `DONE` or `CANCELLED` status.
- `🔁` recurrence is expanded for display (and published as an `RRULE` — see
  [Publishing tasks](#publishing-tasks-0612)): `every day`, `every N days`, `every week`,
  `every N weeks`, `every week on Monday, Thursday`, `every month`, `every N months`,
  `every month on the 1st`, `every month on the last`, `every year`.
  `when done` and unrecognised rules cannot be projected, so only the task's own
  date is shown.
- Projected future occurrences get a **disabled** checkbox; only the real line is
  tickable. Clicking a task's text opens its note at that line.
- Ticking uses the Tasks plugin's API when it is installed
  (`apiV1.executeToggleTaskDoneCommand`), so the user's own status cycle,
  recurrence and done-dates behave exactly as they do in Tasks; without Tasks it
  steps along Tasks' four default statuses. The line is re-verified before the
  write — if the note changed underneath, the task is re-found by its exact text,
  and failing that the write is abandoned with a notice.

## What is **not** included

- No creating, editing or deleting events in an exporter's `.ics` files, in a
  server calendar that does not grant write, or in the collection the own calendar
  is published to. Those stay read-only, always.
- No recurrence editing: the form has no repeat control, an own event with an
  `RRULE` opens read-only, and a server series is edited only as a whole — never
  one occurrence, and never created from Lam. No reminders/alarms are created
  either.
- No reading back from the published collection: publishing is a one-way mirror,
  so an event edited in another app is not pulled into the vault.
- No network access unless you add a CalDAV server. With no server configured
  there is no client, no discovery, no password and no fetch cache in use at all;
  getting `.ics` files into the vault stays the job of an exporter outside
  Obsidian.
- No OAuth, no Google/Microsoft account sign-in; the server source is Basic-auth
  CalDAV only, and the only request that writes anything is the optional publish
  mirror.
- No `VTODO` support (only `VEVENT`s are read) — but since 0.6.12 the dated open
  tasks ARE published into the own calendar's CalDAV mirror, one all-day `VEVENT`
  each, one-way ([Publishing tasks](#publishing-tasks-0612)).
- No recurring-task *completion* logic of its own: with the Tasks plugin it
  delegates, and without it a tick steps along Tasks' four default statuses.
- No lunar dates, holidays, weather, notifications or alarms.
- No settings beyond those listed above.

## Development

```bash
npm ci
npm run dev      # esbuild watch
npm run build    # tsc --noEmit + esbuild production
npm test         # vitest: task lines and their Tasks statuses, priority → [A]/[B]/[C],
                 #         the "when" labels, the deadline warning, 🔁 expansion,
                 #         .ics → occurrences (STATUS included), folder rules,
                 #         CalDAV replies (privilege sets, per-resource href/etag),
                 #         write requests (If-None-Match / If-Match) and 412 handling,
                 #         editing a fetched resource (VTIMEZONE/VALARM kept, SEQUENCE
                 #         bumped), cross-source de-duplication, day buckets, own-event
                 #         files (round-trip, all-day, linked notes), publish diff,
                 #         the additional-file rules and the excluded-folders list,
                 #         where a row's source sits (inline or on its own line),
                 #         task → VEVENT mapping (RRULE, stable UIDs, collisions),
                 #         the calendar list's Tasks entry and the `showTasks`
                 #         migration, and the point-in-time event label
```

Copy (or symlink) `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/lam/` to try a build.

## License

MIT
