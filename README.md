# Lam

A calendar for Obsidian. It reads the `.ics` files in your vault — and,
optionally, the calendars on a CalDAV server you add — and shows them beside the
tasks already in your notes, in two views over the same data:

- a **compact sidebar** pane: one month, the selected day's agenda, and what is
  coming up;
- a **full calendar tab**: Year · Month · Week · Day · Agenda.

It is a reader first: with no server configured it makes **no network requests**
at all. It writes in exactly two places — its own calendar, and a server
collection that grants write.

## Install

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) and enable it.
2. *BRAT → Add beta plugin* → `dxcently/lam`.
3. Enable **Lam** in *Settings → Community plugins*.

Manual: copy `main.js`, `manifest.json` and `styles.css` from a release into
`<vault>/.obsidian/plugins/lam/`. Requires Obsidian **1.11.4** or newer; works on
desktop and mobile.

## Sources

*Settings → Lam → Sources → Calendar sources* is ONE list. Each entry is either

- a **vault folder** — every `.ics` file directly inside it is one read-only
  calendar, named after its file (`Personal.ics` → **Personal**), or
- a single **`.ics` file** from anywhere in the vault — one more read-only
  calendar.

Several folders may be listed, in any order, mixed with files. A file reached
twice (in a listed folder and listed on its own) is one calendar. The add row
takes a path either way: type it with the fuzzy dropdown, or press **Browse**.
Adding a folder adds the folder, so a file dropped into it later is picked up
without touching settings again.

A fresh install reads **no** vault folder: the list starts empty, and the only
calendar is Lam's own `Lam.ics` at the vault root until you add a source.

Under the list sit the calendars those sources yield, each with its colour and a
show toggle, and the colour of the **Tasks** calendar.

A subfolder is never walked, so two calendars cannot share a name. Lam watches
every file it reads and re-reads it when it changes.

### Servers (optional)

*Settings → Lam → Servers → Add server* takes a CalDAV server: base URL, username,
password, and — when you read somebody else's calendars — that account's name.
**Discover calendars** lists what the server offers; tick the ones you want, and
each becomes a calendar like any other, with its own colour and refresh interval.
A collection whose privilege set grants write is editable; the rest are read-only
and say so. The server is labelled by its host.

The password never enters the plugin's data: it lives in **Obsidian's secret
storage**, and Lam keeps only the name of that secret. Without secret storage Lam
refuses to store a password rather than fall back to a file.

The base URL is saved when you **leave the field**, not on every keystroke, and a
password belongs to the origin it was given for: move a server to another host,
port or scheme and Lam detaches the password (the secret itself stays in storage)
and asks for it again, while a change of path only keeps it. Plain `http://` is
refused for every host but this machine (`localhost`, `127.0.0.1`, `[::1]`): the
warning under the field says so, and nothing is sent to that server until its
address is `https://`.

### The own calendar

Lam can create, edit and delete events in **one calendar of its own**, kept in
**one ordinary `.ics` file**: *Settings → Lam → Lam calendar → Own calendar file*,
`Lam.ics` in the vault root by default, anywhere you point it. The file is created
when you save your first event. It is a normal `VCALENDAR` — `PRODID:-//lam//EN`,
`VERSION:2.0` — holding every event Lam wrote, so another app or a sync folder can
take it as it is. It is written in UID order with CRLF line endings, so diffs
between two versions show the events that changed and nothing else. Its colour and
visibility live in the filter menu, like every other calendar's.

**An unreadable file is never overwritten.** If `Lam.ics` is there but cannot be
read or parsed (a truncated sync, a half-written file), Lam refuses to save,
delete or merge — it says so in a notice naming the file and leaves it exactly as
it is. Only a missing file is created. Its writes are queued one at a time, so two
saves cannot interleave.

Until 0.6.16 the own calendar was a FOLDER with one file per event. On the first
load that finds that folder, Lam merges every event of every file it wrote into
the one file (`PRODID:-//lam//EN` is what identifies them), moves the old files to
the vault trash, and records `ownMigrated`. If anything fails part-way the old
files stay where they are and the next load tries again — merging twice is
merging once, and UIDs do not change, so nothing is published a second time.

**One file can collide.** Two devices that edit it offline (Syncthing, Obsidian
Sync) leave a conflict copy beside it — `Lam.sync-conflict-<date>-<time>-<device>.ics`,
`Lam (conflicted copy …).ics`, or a numbered `Lam 1.ics`. On load, and whenever such
a file appears next to the own one, Lam merges it in by UID, keeps the copy with
the higher `SEQUENCE` (then the newer `LAST-MODIFIED`, then the main file's), moves
the copy to the vault trash and says so in one notice. A numbered copy is only
merged when it also says `PRODID:-//lam//EN` and shares an event with the file (or
was made in the last day). **One caveat: a file cannot record a deletion**, so an
event present on only one side is kept — a deleted event may come back once, and
is deleted again.

**Publishing** (optional) mirrors it one way into one collection on one server:
*Publish to* picks the server, *Calendar* the collection. One resource per event,
split out of the one file. Nothing is read back, and Lam only deletes what it put
there itself. *Include tasks* also sends your dated open tasks, one all-day entry
each — off unless you turn it on (see Tasks). A round runs after every change, on
load, and on the server's interval; the filter menu's **Refresh** runs one by hand.

## Views

Both views share one parsed index, so they always agree about a day.

- **Sidebar** — a month grid, the selected day's agenda, and **Upcoming**. Tap a
  day to change the agenda; it never opens the panel.
- **Panel** — Year (twelve mini-months), Month (a grid plus the selected day's
  list), Week, 3 days, Day (a time grid you can pinch or Ctrl/⌘-scroll to zoom),
  and Agenda (a run of days, one row per item).
- **Day, 3 days and Week are one grid at three zooms** in a narrow pane — a phone,
  or a split pane. It holds between one and seven days across, and **Day**,
  **3 days** and **Week** are its presets of 1, 3 and 7: the tab lit is the nearest
  preset at or below what is on screen, so a pane zoomed to five days highlights
  **3 days**. Drag the days sideways to carry them on across week boundaries and
  they settle on a whole one — a flick moves on at least one — and `‹` `›` step the
  days the pane holds. The hours stay pinned on the left and the weekday header
  and all-day strip on top, moving sideways with their own columns; the range in
  the header follows the days that settled. Two fingers decide by direction: mostly
  upright changes the hour height, mostly sideways the width of a day, and either
  settles on a whole value on release. A zoomed-out phone may see all 24 hours at
  once. `Ctrl`/`⌘`-scroll zooms a mouse's grid, and a trackpad's sideways travel —
  or shift+wheel — pans a narrow one. A wide pane keeps the plain week and day it
  always had, and offers no **3 days** tab; a mode saved as **3 days** draws the
  whole week there, without rewriting what the pane saved.

Every list row — either view, the Agenda's High priority section, a search
result, a `lam` block — wears a 3px colour edge down its left side in its
calendar's colour instead of its calendar's name (a task's edge is the Tasks
calendar's colour); a task row never names the note it lives in — that stays in
the task's note — and carries nothing after its title but `N d. late` when it is
overdue. A row with no `N d. late` runs its title to the row's own end, so the
column that badge would have used is never left empty; rows that do carry one
keep their columns, so every title still starts at one left.

The time grids — Week, 3 days and Day, narrow or wide — never squeeze two
overlapping blocks into half a column each. A block that starts inside another
is drawn on top of it, indented a step and keeping the rest of the column, so
the block underneath keeps its left edge and the start of its title; only starts
that conflict (the same start, or less than fifteen minutes apart) share the
width side by side, longer first. Indenting stops at half the column. A
column with more than three blocks on one start slot draws two and a `+N` that
opens that day. A title starts at its block's top edge and wraps over the whole
lines the block's height holds — never a half line, never a `…` — with the emoji
inline before it; in a narrow grid of three days or fewer a tall enough block also
writes its start, or the whole range, on a small muted line under the title. The weekday header and
the all-day strip above the hours pin together, so neither scrolls away, and
opening a grid scrolls to the current hour — 08:00 when today is not on screen —
with both of them taken out of the offset.

A timed event lasting 24 hours or more counts as a whole-day one: it is shown in
the all-day strip on every day it touches, never as a block in the hours. An
ordinary overnight event stays a block, on both of its days. With four days or
more across, a phone's strip draws each item's own emoji where a month cell does,
and puts the count of what it left out on its own line under the marks; three days
or fewer has the room for titled chips and their tick boxes.

A day's double click — or a press-and-hold on a phone — makes an all-day event
on it. On the panel, `‹` `›` step the range, the range label opens **Go to
date**, and the search icon opens a field that narrows what is on screen. A
sideways swipe over either month grid does the same as the arrows — one month
either way. Over a narrow pane's day grid a sideways drag pans its days, never a
drawer; a wide pane's Week and Day hours pan their columns under their own
gesture the same way. Only the grid takes the gesture, so a swipe on the headings,
the agenda or a list still opens Obsidian's side drawers as it always did.

A day heading names today with a coloured **· Today**: the whole word whenever
the heading still fits on one line, and **· T** only when it would wrap (it goes
back to the whole word as soon as there is room again).

## Commands

**Open Lam…** asks where to go: with an empty field it offers **Sidebar** and **Full
calendar**, and as soon as you type it also searches the calendar — the same
matcher the header search uses, over events and tasks from six months back to a
year ahead. A repeating item appears once, at its next occurrence on or after
today (or the latest one behind it), and the upcoming come first, nearest today
first. Picking a found item opens the full calendar on its day, with the item's
own popup over it. **Open calendar view** and **Open full calendar** skip the
question and open one straight away.

The pane's own **⋮** menu carries Lam's **Go to today**, **Filters…**, **Refresh
calendars** and **Lam settings**, and each view adds the way to the other —
**Open in sidebar** from the full calendar, **Open full calendar** from the
sidebar.

## The event popup

Tap an event — a row, a block, a chip — and it opens: the title in full (it wraps,
never truncates), then one short state — **Open**, **Done**, **Overdue**,
**Passed**, **Tentative** or **Cancelled**, with **· Read-only** when Lam may not
write to that calendar — then **Due** with the date (and the time, when it has one)
for a deadline, or **When** with the date, the time range and the length for
anything else, where it is, its **Calendar**, and its description as **Markdown** —
bold, lists, `[[note]]` links and web links all behave as they do in a note.
**Show more** adds where that calendar comes from: the `.ics` file's path, or the
server, its account and the collection's path. It never prints a password or a
secret id.

The buttons are about the event: **Mark done** writes Lam's own mark (never the
calendar's), **Edit** opens the form, and **Emoji** gives the event one emoji to
wear in place of its marker — read-only calendars included. **Delete** lives in the form, behind a
confirmation, not in the popup — a popup that only reads an event should not hold
a destructive button one stray tap away.

A **press-and-hold** on a row (or a right click) skips the popup and opens the
edit form directly, on an event Lam may change.

Opening an `.ics` file (file explorer, quick switcher, a link) opens the panel
filtered to that one calendar, with a chip in the header to clear the filter.
Nothing is written: the saved show/hide flags stay as they are.

## Title rules

Some calendars write titles that say more than you want to read: Canvas puts the
course and assignment ids on the end of every one — `Quiz 6 [ISM4220 100 19691]`.

*Settings → Lam → Title rules* rewrites how an event title is **shown** — in every
list, grid, chip and popup, and in `lam` blocks. Nothing in your calendars changes:
the files, the server and anything published keep the title they had. A rule is a
**Match** and a **Replace with**, plus the calendar it applies to — *All calendars*
or one — and rules run **top to bottom**:

| Match | Replace with |
| --- | --- |
| `/\\s*\\[[A-Z]{3}\\d{4}[^\\]]*\\]$/` | (nothing) |

Plain text replaces every exact occurrence of itself, literally. A **Match** of the
form `/pattern/flags` is a JavaScript regular expression — `i`, `m`, `s` and `u`
work, and `$1` in **Replace with** inserts a captured group, `$&` the whole match.
A pattern that does not compile, is over 200 characters long, or matches an empty
string is skipped and says why under its row; a title a rule would leave empty
keeps the original. The popup's **Show more** lists the calendar's own **Original
title** whenever a rule changed it, and search finds an event by either title.

## Emoji

Any event — even one in a calendar Lam may not write — and any task can wear one
emoji instead of its marker. In the sidebar's month and in the panel's **Month**
the emoji is drawn where the day's dot or ring would be, in the same slot order;
its box is exactly as wide as its font, so a row's width is predictable, and in
the panel's **Month** that box is a quarter of the cell's width (11 to 16px) so a
phone's narrow cell still holds three. A cell draws only the whole rows of them it
really has room for, with a row cut in half never counted: two in the sidebar's
month, under the **Markers per day** cap, and in the panel's **Month** whatever
fits in its fixed 72px row — no cap there, only the room — and the corner's `+N`
counts the rest, always drawn whole, so nothing spills into the week below.
**Year** keeps its plain marks.
Everywhere else — lists, chips, week and day blocks, the popup's title line — it
sits before the title, a small gap away. It is never part of the title, so search,
title rules and sorting still see the text alone.

**Events.** **Emoji** in the popup opens a small picker: one field, where you type
or paste one emoji (the phone's own emoji keyboard works), the last twelve you
used to tap, **Save**, and **Remove** once one is set. Only a single emoji is
accepted — a family, a skin tone, a flag and a keycap each count as one — and
**Save** stays disabled with a quiet hint until the field holds one. An event Lam
may write keeps its emoji on the event itself, as `X-LAM-ICON`, so every
occurrence of a series wears it and publishing copies it along; a read-only
event's emoji is kept in Lam's own data instead, keyed by its calendar and UID.
The event form has the same field, where empty means none.

**Tasks.** A task's emoji is a field on its line — `[icon:: 🎂]` — read in either
notation and written in the line's own, with the two spaces the Dataview notation
uses. A repeating task's day copies and its next occurrence keep it. In a note
whose tasks are written in the emoji notation, the Tasks plugin itself shows this
field as plain text in its own queries; Lam draws the emoji and leaves the field
out of the title.

## Tasks

Lam reads tasks in [Obsidian Tasks](https://publish.obsidian.md/tasks/) format
from your notes. What a checkbox character *means* is never Lam's decision: it
comes from your Tasks settings, and a tick is delegated to that plugin when it is
installed. A task is placed on its scheduled day, else its due day; an unfinished
task from a past day shows under today in the lists, marked overdue — the grids
draw it on its own day only; a repeating task also appears on the days it repeats.

**Both of the notations Tasks reads are read**: the emoji fields — `📅` due,
`⏳` scheduled, `🛫` start, `➕` created, `✅` done, `❌` cancelled, `🔁` repeat,
`🆔` id, `⛔` depends on, and the five priority emoji — and the Dataview fields a
`"taskFormat": "dataview"` install writes: `[due:: 2026-12-16]`,
`[repeat:: every week]`, `[priority:: high]` and the rest, in square brackets or
round ones. Both may be mixed on one line, the first field of a name wins, an
unknown `[key:: value]` stays in the title, and a task line's fields leave the
title either way. **Lam writes in the notation the line it is rewriting came
from**, and follows the Tasks plugin's own `taskFormat` for a line that carries
no fields at all: Dataview square brackets in Tasks' own field order, two spaces
before the first field and between every field after it, the way Tasks writes them.

A task's box is Obsidian's own checkbox: unchecked and empty for an open task,
the theme's accent fill and tick for a done one, and for every other status — in
progress, cancelled, or a custom one of yours — an unchecked box with that
status's own character (`/`, `-`, `>`, …) drawn in it. One mark, one box.

A repeating task is *one* open line and a rule, so ticking one of its later days
does not move the line. Lam writes a finished line for that day instead, directly
above the repeating line: the same text, the rule dropped, the dates shifted to
that day, and today's done date on it. Unticking that day removes the line again —
the finished line the tap was on, wherever it sits relative to the repeating line.
When the day arrives the line is already there and Tasks still creates its own
open occurrence as it would; Lam draws the finished line for the day. A long press
on a later occurrence offers only the finished statuses, and **Open**, which
removes that day's line.

**A repeating task always gets its next occurrence.** Ticking its current
occurrence hands the line to Tasks as usual; when the answer comes back with no
new open line — which is what happens when the plugin's configured format does not
match the line's notation — Lam writes it itself: the done date is stamped in the
line's own notation if it has none, and the next open occurrence is written with
the reference date (due, else scheduled, else start) advanced to the next date the
rule produces after the current one — or after today, for a rule that says
`when done` — and every other date keeping its distance. Where that line goes is
the Tasks setting `recurrenceOnNextLine`: below the done line when it is on, above
it otherwise. A rule Lam cannot read writes nothing at all, and says so.

**Unticking a done repeat undoes the whole tick.** The line is re-opened in the
notation it carries, its done date stripped, and the next occurrence completing it
wrote beside it — directly above or below, the same text and rule, the date the rule
names next — is removed in the same write. Undoing a completion therefore leaves the
one open line it started from; a neighbour that is not that occurrence is left alone.

A task is drawn only under its own day: no deadline warning repeats it on today,
and the window's days only highlight the day headings. A priority is a small
arrow before the title — red `chevrons-up` for 🔺, orange `chevron-up` for ⏫, a
muted pointer for the rest. A repeating line carries a small `repeat` icon after
its title, and so do its projected days and a finished day copy Lam ties back to
it; its tooltip and label read `Repeats: every week on Monday, Wednesday`. The
grid's chips and blocks are unchanged, and it is not a setting.

The Tasks format has no time of day, so a task's time is read from the START of
its text: `14:00 Call the bank`, or a range `9:30-10:15 Standup` (24-hour,
`-`/`–`/`—`/`to`). The time leaves the title, and the task becomes timed: a time
column in the list, a block in the Week/Day grid, a timed VEVENT when published.

An optional keyword before a SINGLE time says what it means, in either case:

- `start 9:30 Call` — the time it begins, exactly as a bare `9:30`.
- `end 15:00 Call` — the time it must be finished by.
- `due 23:59 Submit` — the time it is due.

The keyword leaves the title with the time, shows muted before it in the row and
after the date in the popup (`Mon 14 Dec, due 23:59`), and all three are timed
items on the task's day like a bare time. Before a range a keyword is ignored
(`start 9:00–10:00` is just a range), and without a valid time after it the
keyword is plain title text.

*Lists* holds the few knobs: how far **Upcoming** looks ahead, whether overdue
tasks are pulled onto today, how many days the warning window covers, and
**Excluded folders and notes** — an entry there is a folder whose notes are not
read for tasks, or a single `.md` note left out on its own. The exclusion holds
everywhere tasks are read: the lists, the grids, search and publishing.

**Publishing tasks is off by default.** Tasks are not sent to a server unless
*Include tasks* is turned on under Publishing, and the first load of this version
turns it off once, with a notice, for anyone who had it on — because Lam now reads
every task format in the vault, and a publish target would have carried all of
them. Lam's own events are published as before.

## Filter and search

The filter icon is in both headers, and it is the whole filter:

- **Show** — Events and Tasks. Unticking one hides that kind everywhere, grids
  included.
- **When** — All, Today, This week, Next 7 days, Overdue. It narrows the *lists*
  only (the sidebar agenda and Upcoming, the panel's Agenda and day lists, and
  `lam` blocks); the grids always show the whole month. It is not saved: a newly
  opened view starts on All. **Overdue** keeps the open tasks whose placed or due
  day is behind today, and every overdue deadline.
- **Status** — Open and Done. Done covers finished and cancelled tasks, and events
  that read done — marked done, or passed with nothing said about them. The grids
  keep drawing a done event, faded.
- **Calendars** — every calendar Lam reads, with a tick each, grouped by **origin**:
  each server (its host and the account it reads), then **Vault files** for the
  `.ics` files no server also holds, then **Lam**. A calendar Lam finds in both a
  server and a vault export is the same calendar when at least half of the file's
  event UIDs are among the server calendar's cached events, and it is listed
  **once**, under the server, in the server's colour, with the file's path under
  its name (*also in `Calendars/personal.ics`*): ticking it shows or hides both.

The sheet stays open while you work through it — it is one window whose own rows
change as you tick, not a menu that reopens — so every change applies to the views
behind it straight away and it closes only when you close it. The icon turns
accent-coloured whenever anything differs from the defaults.
**Refresh** re-reads every calendar and runs a publish round; **Reset filters**
puts both kinds on, When back to All, Open on, Done off, and every calendar
shown.

An event row's time flips that event's own done mark — Lam's data, never written
to a calendar, so a read-only file can be marked too. A task's checkbox is its
status; a long press anywhere on its row (a right click on desktop) opens a menu
titled with the task's text and listing every status you defined, name and
checkbox character, the current one ticked.

### Passed events

An event whose time is behind you is drawn accordingly, with nothing stored to
say so — re-decided on every render, and on a minute tick while a view is open:

- a **plain** event that has passed reads exactly like a done one: one cross-out
  line across the row, faded text, a faded dot in the grids;
- a **deadline** that has passed and was not marked done reads **overdue**: normal
  text, a red `late` (on the day it ended) or `N d. late`, and its mark in the
  grids at full strength. It counts as open for **Status**, and **When → Overdue**
  shows it.

An event is a deadline when its UID starts with `event-assignment-` (a Canvas
assignment feed) or when its calendar's **Due** switch is on — the third column of
that calendar's row, in *Settings → Lam → Sources*, off by default.
Marking a deadline done crosses it out; un-marking a passed event keeps it
un-crossed.

The `lam` code block prints one day's agenda in a note: ` ```lam ` with no
argument uses the note's date (`YYYY-MM-DD` filename), or today; an argument
names a day.

## Settings, briefly

**Sources** — the calendar sources, the calendars they yield (one row each under a
*Colour* · *Show* · *Due* header: the calendar's name, then its colour, its *Show*
switch and its *Due* switch; the header's **?** explains Show and Due), the Tasks
colour. **Title rules** — find-and-replace for how event titles are shown: a Match,
a Replace with, the calendar it applies to, moved up or down or removed.
**Lam calendar** — the own calendar's file and the publish target.
**Servers** — per-server URL, account, password, owner, refresh interval,
calendars; Add server. **Lists** — Upcoming range, overdue on today, warning days,
excluded folders and notes. **Appearance** — marker style (dots, squares or squircles), how many
markers a sidebar day cell shows (*Markers per day*, 3–10 — a cell fills every whole row it
has room for and counts what it left out as `+N` in its bottom-right corner; the full
calendar's month cells are capped by their own 72px row instead), the week's first
day, week numbers, day numbers.

## Privacy

Settings, cached server occurrences and the marks you make live in the plugin's
own `data.json` in your vault, and are synced with it like any other setting. A
CalDAV password is stored only in Obsidian's secret storage — never in
`data.json`, never in a note, never in a log. Lam sends nothing anywhere except
to the servers you configure.

## License

MIT.
