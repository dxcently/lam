/**
 * The full calendar panel: a tab in the MAIN workspace area.
 *
 * One ItemView renders all five modes — Year, Month, Week, Day, Agenda — from
 * the plugin's single data layer (`LamHost`), so it always agrees with the
 * sidebar.
 *
 *   - Month is ONE month at a time: `‹` `›` and a horizontal swipe change it,
 *     wide cells list up to three events with `+N more`, narrow cells show dots
 *     for events and rings for tasks under the day number. With "Show week
 *     numbers" on, a narrow leading column carries each row's week number
 *     (0.6.14).
 *   - Year is every month of the year at once as a small grid (4 columns wide,
 *     3 narrow); tapping a day opens that day.
 *   - Week and Day are the same 24-hour time grid, one column per day, with the
 *     all-day/tasks strip on top, overlapping events side by side, a sticky hour
 *     gutter and a red "now" line. Since 0.6.14 the hour rows ZOOM — two fingers
 *     on touch, Ctrl/⌘ + wheel on desktop — between 24px and 120px tall, keeping
 *     the time under the pointer where it is; the height is one setting shared by
 *     both grids, wide and narrow (`zoom.ts` does the arithmetic).
 *   - Agenda is unchanged: the next 30 days grouped by day, empty days skipped.
 *
 * "Narrow" is decided by measuring the container with a ResizeObserver, never
 * by device detection, so a narrow panel behaves like a phone: month cells are
 * square (height from the cell's width, floored at `--lam-cell-h`), and the grid
 * plus the day's agenda under it are ONE scroll box below the header — since
 * 0.6.7 nothing in it is sized from the pane's height, so a pane shortened by
 * the on-screen keyboard scrolls the grid instead of compressing its rows into
 * each other. Since 0.6.2 Week and Day have a narrow
 * shape of their own (`renderCompactGrid`): a fixed ~40px hour gutter and seven
 * EQUAL day columns that fit the width — no sideways scrolling — with one column
 * template shared by the sticky day header, the all-day strip and the hours, so
 * the weekday labels always sit over their columns. Blocks are a calendar-colour
 * bar and a title; a cluster of more than two overlapping events keeps two and
 * shows `+N`. Tapping a day header or the strip opens that day; Day view on a
 * narrow pane is the same grid with one column and the full strip.
 *
 * The header is ours, not a native `nav-header` (Obsidian moves one of those
 * into the mobile navbar): arrows and the range on the left, the view switcher
 * as a compact segmented control and the Today/reload/filter icons on the right
 * — and every grid is flat: hairlines between days, no fills. Since 0.6.4 the
 * filter icon opens the calendar show/hide menu (`filterMenu.ts`), the same one
 * the sidebar has.
 *
 * Since 0.6.5 the panel holds ONE focus date (`focus`, the day last selected or
 * navigated to) across all five modes: switching Year → Month → Week → Day no
 * longer falls back to today, `‹ ›` step that date by the view's unit, and the
 * view plus the date are saved in the leaf's state, so a reload restores both
 * while a freshly opened panel still starts on today (`focus.ts` decides what
 * each mode shows around it). Two more things live in the header: a **search**
 * icon beside the filter, which opens one text field under the header and
 * narrows every mode to what matches (`search.ts`), and a **range label** that
 * opens "Go to date" (`GoToDateModal`) — see item 3 of the 0.6.5 notes in the
 * README.
 *
 * Since 0.6.1 the `ics` extension is registered to this view, so opening a
 * calendar file — from the file explorer, the quick switcher or a link — opens
 * this panel. It reads the file itself (`openFile.ts` decides what the path
 * means) and, for a calendar file or any other `.ics`, holds a TEMPORARY
 * view-level filter: only that calendar's events, no tasks, and a chip in the
 * header to clear it. The filter never writes a show/hide toggle — a calendar
 * hidden in settings is still shown while filtered — and it is dropped when the
 * panel closes. One event of Lam's own calendar instead opens the panel on that
 * event's day with its details modal. Opening the panel the normal way (ribbon,
 * command, sidebar button) still has no file and no filter at all.
 */

import { Notice, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import {
	addDays,
	dayLabel,
	dayOfYear,
	firstOfMonth,
	isValidYmd,
	longDayLabel,
	monthGrid,
	monthKey,
	monthLabel,
	pad2,
	todayYmd,
	weekNumber,
	weekdayHeaders,
} from "./dates";
import { calendarFilterButton } from "./filterMenu";
import { focusRange, stepFocus, weekDays } from "./focus";
import { IcsCalendar } from "./ics";
import { paletteColor } from "./icsFiles";
import { MARK_SLOTS, SMALL_MARK_SLOTS } from "./marks";
import { EventIndex, daySlice, eventTimeRange, layoutDay, type PlacedSegment } from "./model";
import { resolveIcsTarget, sessionEvents, type SessionCalendar } from "./openFile";
import { ownFolderFrom, parseOwnEvent } from "./own";
import { filterEvents, filterTasks } from "./search";
import { OWN_KEY, TASKS_KEY, tasksColor } from "./sources";
import { isDone } from "./tasks";
import type { CalendarEvent, TaskInstance, ViewMode } from "./types";
import {
	GoToDateModal,
	HeaderSearch,
	LamViewBase,
	VIEW_TYPE_LAM_PANEL,
	clickable,
	el,
	formatRange,
	headerRow,
	iconButton,
	listEventIndex,
	renderDayChips,
	renderDayMarks,
	renderDayRows,
	renderHighPrioritySection,
	renderSyncNote,
	showEventModal,
	sliceSize,
	todayIcon,
	watchLongPress,
	type LamHost,
} from "./view";
import { clampHourHeight, zoomScrollTop, zoomedHourHeight } from "./zoom";

const MODES: { mode: ViewMode; label: string }[] = [
	{ mode: "year", label: "Year" },
	{ mode: "month", label: "Month" },
	{ mode: "week", label: "Week" },
	{ mode: "day", label: "Day" },
	{ mode: "agenda", label: "Agenda" },
];

/** How many titles a wide month cell lists before `+N more`. */
const MONTH_CHIPS = 3;

/**
 * How many overlapping events a compact week column shows side by side; the rest
 * become a small `+N`. A narrow Day has the width for all of them.
 */
const COMPACT_COLUMNS = 2;

/** A horizontal drag shorter than this does not count as a swipe. */
const SWIPE_MIN = 40;

/** The gap between two event blocks, and from a block to its neighbours (px). */
const SEGMENT_GAP = 1;
/** The shortest a timed block can be and still hold a readable title (px). */
const SEGMENT_MIN_HEIGHT = 20;
/** The height at which a block can carry its second line — time and location. */
const SEGMENT_META_HEIGHT = 36;
/** A block whose narrow-column minimum keeps one line of small text readable. */
const COMPACT_MIN_HEIGHT = 16;
/** Half an hour or less: the title alone, on one centred line. */
const SHORT_MINUTES = 30;
/**
 * How much one pixel of wheel travel is worth to the zoom, as an exponent: a
 * trackpad pinch and a mouse wheel both arrive as `wheel`, and a gentle curve
 * makes a flick neither jump nor crawl.
 */
const WHEEL_ZOOM_RATE = 0.0025;
/**
 * How long after a two-finger zoom a click is still that gesture — a pinch must
 * never be read as a tap on an empty hour slot, nor as a tap on an event block.
 */
const ZOOM_TAP_SUPPRESS_MS = 500;
/** How long the zoom waits for the fingers/pointer to settle before saving. */
const ZOOM_SAVE_DELAY_MS = 600;

/**
 * An hour label in the gutter. The text sits in its own span, half a line above
 * its own hour line (`translateY(-50%)` in styles.css), which is why the grid
 * carries a little top padding: the first label must not be cut off.
 */
function hourLabel(parent: HTMLElement, cls: string, hour: number): void {
	const cell = el(parent, "div", cls);
	el(cell, "span", "lam-hour-text", `${pad2(hour)}:00`);
}

/** How far apart two fingers are — the measure a pinch changes. */
function touchSpan(touches: TouchList): number {
	const [a, b] = [touches[0], touches[1]];
	return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
}

/** The two fingers' midpoint, which is what a pinch zooms around. */
function touchMidY(touches: TouchList): number {
	const [a, b] = [touches[0], touches[1]];
	return a && b ? (a.clientY + b.clientY) / 2 : 0;
}

/** What a positioned thing in the time grid is, which decides its floor height. */
type PlacedKind = "segment" | "compact" | "more" | "now";

/**
 * Place one thing in the time grid from minutes since midnight and the hour
 * height in force — the ONE sum that positions an event block, a narrow
 * column's block, a `+N` label and the "now" line, so a zoom can re-run it on
 * every one of them without re-rendering the grid.
 *
 * A block is never shorter than its floor (a title has to fit), and the wide
 * grid's second line (`is-tall`) is decided HERE rather than at render time, so
 * the rule "title alone when short, time and place when the block can show them"
 * holds at every hour height.
 */
function placeBlock(node: HTMLElement, start: number, minutes: number, hourHeight: number, kind: PlacedKind): void {
	node.dataset.lamStart = String(start);
	node.dataset.lamMinutes = String(minutes);
	node.dataset.lamKind = kind;
	node.style.top = `${(start / 60) * hourHeight}px`;
	if (kind === "now") return;
	const floor = kind === "segment" ? SEGMENT_MIN_HEIGHT : COMPACT_MIN_HEIGHT;
	const height = Math.max(floor, (minutes / 60) * hourHeight - SEGMENT_GAP);
	node.style.height = `${height}px`;
	if (kind === "segment") node.toggleClass("is-tall", minutes > SHORT_MINUTES && height >= SEGMENT_META_HEIGHT);
}

/** `HH:MM – HH:MM` for a timed event, `HH:MM` for one with no end of its own. */
function blockTimeRange(event: CalendarEvent): string {
	return eventTimeRange(event, " – ");
}

/** A block's second line: `HH:MM – HH:MM · location`. */
function eventTimeMeta(event: CalendarEvent): string {
	const range = blockTimeRange(event);
	if (range === "") return event.location;
	return event.location === "" ? range : `${range} · ${event.location}`;
}

/** What a block shows on hover: the whole time range, then the title. */
function eventTooltip(event: CalendarEvent): string {
	const range = blockTimeRange(event);
	return range === "" ? event.title : `${range} ${event.title}`;
}

/**
 * What a filtered panel returns for tasks: nothing. A shared empty map, so the
 * render path never builds one per call.
 */
const EMPTY_TASKS: Map<string, TaskInstance[]> = new Map();

/** The same, for events: a panel filtered to the Tasks calendar has none. */
const EMPTY_EVENTS = new EventIndex([]);

export class LamPanelView extends LamViewBase {
	mode: ViewMode = "month";
	/**
	 * THE day this panel is looking at — the one `‹ ›`, a tapped day, the Year
	 * grid and "Go to date" all move. Every mode is drawn around it (`focus.ts`),
	 * and only the Today button puts it back on today.
	 */
	focus: string = todayYmd();
	/** The search icon and, while it is open, the field under the header. */
	private readonly search: HeaderSearch;
	/** The box under the header, so a search keystroke re-draws only that. */
	private bodyEl: HTMLElement | null = null;
	private detailEl: HTMLElement | null = null;
	/**
	 * The temporary, view-level filter: only one calendar is drawn, and the header
	 * shows a chip to clear it. It is set by opening an `.ics` file — that
	 * calendar's events, and no tasks — or by "Show only" in the filter menu, which
	 * is how TASKS can be shown alone (0.6.12: the Tasks calendar is a calendar, so
	 * a filter can name it). Never written to settings, and cleared when the panel
	 * closes.
	 */
	private filter: { key: string; name: string } | null = null;
	/**
	 * The filter's file, parsed for this session. It is what makes a calendar
	 * hidden in settings, or one outside the calendar folder, still showable
	 * without adding anything to the settings.
	 */
	private session: SessionCalendar | null = null;
	/** The filtered index for one window, rebuilt when the window or key changes. */
	private filterCache: { base: EventIndex; key: string; index: EventIndex } | null = null;
	/** The pending debounced save of the hour height, so a pinch writes once. */
	private zoomSaveTimer: number | null = null;
	/** Until when a click is still the two-finger zoom that preceded it. */
	private tapSuppressedUntil = 0;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf, host);
		this.search = new HeaderSearch(
			() => this.redraw(),
			() => this.refreshBody(),
		);
	}

	getViewType(): string {
		return VIEW_TYPE_LAM_PANEL;
	}

	getDisplayText(): string {
		return "Lam — full calendar";
	}

	getIcon(): string {
		return "calendar-days";
	}

	/* ---------------- opened from a file, and what a reload restores ---------------- */

	/**
	 * Everything this leaf keeps across a reload: which view is on screen and the
	 * day it is looking at. Both are read back in `setState` — that is what makes
	 * a reload land on the same month/week/day instead of on today.
	 */
	getState(): Record<string, unknown> {
		return { ...super.getState(), mode: this.mode, focus: this.focus };
	}

	/**
	 * Obsidian hands a file to a view through the view's state: opening a `.ics`
	 * file — from the file explorer, the quick switcher, or a link — calls this
	 * with `state.file`, because the `ics` extension is registered to this view
	 * type. `openFile.ts` decides what that path means.
	 *
	 * The same state carries `mode` and `focus` when a reload is restoring this
	 * leaf (see `getState`); anything unreadable is ignored, so a freshly opened
	 * panel still starts on Month + today.
	 *
	 * This view is deliberately NOT a `FileView`: it owns no file, keeps none in
	 * its state, and opening the panel the normal way (ribbon, command, sidebar
	 * button) carries no file at all — `setState` is simply never called with one.
	 */
	async setState(state: any, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		this.restoreState(state);
		const path = typeof state?.file === "string" ? state.file : null;
		if (!path) {
			if (this.contentEl.childElementCount > 0) this.redraw();
			return;
		}
		// Obsidian opened this file into a leaf of its own. A full calendar that is
		// already open somewhere else would make that a second panel, so it is
		// dropped instead: exactly one panel is left, the one the file opened into.
		const sibling = this.siblingPanel();
		if (sibling) {
			// Detached once this state has settled, never while a leaf is being set up.
			const leaf = sibling.leaf;
			window.setTimeout(() => leaf.detach(), 0);
		}
		await this.openIcsFile(path);
	}

	/** Put the view and the day back from a leaf's saved state, when they are sane. */
	private restoreState(state: any): void {
		const mode = state?.mode;
		if (typeof mode === "string" && MODES.some((entry) => entry.mode === mode)) {
			this.mode = mode as ViewMode;
		}
		if (typeof state?.focus === "string" && isValidYmd(state.focus)) this.focus = state.focus;
	}

	/** Another full-calendar tab in this workspace, when there is one. */
	private siblingPanel(): LamPanelView | null {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM_PANEL)) {
			if (leaf !== this.leaf && leaf.view instanceof LamPanelView) return leaf.view;
		}
		return null;
	}

	/**
	 * Show what one `.ics` file means: a calendar file — or any other `.ics` in the
	 * vault — as a TEMPORARY filter over this panel, and an own-calendar event file
	 * as its day and details modal. Nothing here writes a setting.
	 */
	async openIcsFile(path: string): Promise<void> {
		const target = resolveIcsTarget(
			path,
			this.host.settings.calendarFolder,
			ownFolderFrom(this.host.settings.calendarFolder, this.host.settings.ownCalendarFolder),
			this.host.settings.extraFiles,
		);
		if (target.kind === "none") return;
		if (target.kind === "event") {
			await this.openOwnEvent(target.path);
			return;
		}

		const calendar = await this.readSessionFile(target.path);
		this.session = calendar
			? { path: target.path, name: target.name, color: this.calendarColor(target.path), calendar }
			: null;
		// A calendar-folder file that will not parse falls back to the plugin's own
		// index for it; one from elsewhere in the vault has nothing to fall back to.
		if (!calendar && target.kind === "file") {
			new Notice(`Lam: ${target.name} is not a usable .ics file.`);
		}
		this.filter = { key: target.path, name: target.name };
		this.filterCache = null;
		this.redraw();
	}

	/** One own-calendar event file: its day, and its details modal. No filter. */
	private async openOwnEvent(path: string): Promise<void> {
		this.filter = null;
		this.session = null;
		this.filterCache = null;

		const source = await this.readText(path);
		const draft = source === null ? null : parseOwnEvent(source);
		const day = draft ? draft.start.slice(0, 10) : "";
		if (draft && isValidYmd(day)) {
			// Day view is the simpler of the two: one day on screen, which IS the focus.
			this.mode = "day";
			this.focus = day;
		}
		this.redraw();
		if (!draft || !isValidYmd(day)) return;

		// The event is in the plugin's index — one refresh covers the case of a file
		// the scan has not reached yet. Anything else (a hand-written file that is
		// not really an own event) still opens its day, just without a modal. The
		// index is asked for directly, not through `eventIndex()`, so an active
		// header search cannot hide the very event the file was opened for.
		const found = (): CalendarEvent | undefined =>
			this.host
				.getEventIndex({ from: day, to: day })
				.on(day)
				.find((candidate) => candidate.uid === draft.uid);
		let event = found();
		if (!event) {
			await this.host.refreshCalendars();
			event = found();
		}
		if (event) showEventModal(this.host, event);
	}

	/** The calendar's colour as it is already configured, else a default. */
	private calendarColor(path: string): string {
		return this.host.settings.calendars[path]?.color ?? paletteColor(0);
	}

	/** One `.ics` file's text, through the adapter — which works on mobile too. */
	private async readText(path: string): Promise<string | null> {
		try {
			return await this.app.vault.adapter.read(path);
		} catch (error) {
			console.error("Lam: could not read calendar file", path, error);
			return null;
		}
	}

	/** One `.ics` file parsed for this session only; `null` when unusable. */
	private async readSessionFile(path: string): Promise<IcsCalendar | null> {
		const source = await this.readText(path);
		return source === null ? null : IcsCalendar.parse(source);
	}

	/**
	 * Closing the panel ends the temporary filter and the search: neither is ever
	 * persisted, so the next opening starts clean.
	 */
	async onClose(): Promise<void> {
		this.filter = null;
		this.session = null;
		this.filterCache = null;
		this.search.reset();
		// A pinch that ended just as the panel closed still gets written.
		this.flushHourHeight();
		await super.onClose();
	}

	/* ---------------- shell ---------------- */

	protected renderView(root: HTMLElement): void {
		this.renderHeader(root);
		// The search field sits in a row of its own, under the header (0.6.5).
		this.search.row(root);

		const body = el(root, "div", "lam-body");
		this.bodyEl = body;
		this.renderBody(body);
	}

	/** What is under the header: the mode on screen, drawn around the focus date. */
	private renderBody(body: HTMLElement): void {
		this.detailEl = null;
		switch (this.mode) {
			case "year":
				this.renderYear(body);
				break;
			case "month":
				this.renderMonth(body);
				break;
			case "week":
				if (this.narrow) this.renderCompactGrid(body, this.weekDays(this.focus));
				else this.renderTimeGrid(body, this.weekDays(this.focus));
				break;
			case "day":
				if (this.narrow) this.renderCompactGrid(body, [this.focus]);
				else this.renderTimeGrid(body, [this.focus]);
				break;
			case "agenda":
				this.renderAgenda(body);
				break;
		}
	}

	/**
	 * Re-draw only what is under the header. A search keystroke goes through
	 * here: the field itself is left alone, so focus and the caret stay put.
	 */
	private refreshBody(): void {
		const body = this.bodyEl;
		if (!body || !body.isConnected) {
			this.redraw();
			return;
		}
		body.empty();
		this.renderBody(body);
	}

	/** The days currently on screen — the window their events are expanded for. */
	visibleRange(): { from: string; to: string } {
		return focusRange(this.mode, this.focus, this.host.settings.weekStart);
	}

	/**
	 * Our own header row, not a native `nav-header`: on mobile Obsidian moves a
	 * `nav-header`'s buttons into the mobile navbar, which would leave the row
	 * here empty and the actions somewhere else. `‹ range ›` on the left, the
	 * mode switcher and the icons on the right (the switcher wraps to a second
	 * line on a narrow pane).
	 *
	 * The filter icon (`filterMenu.ts`) sits beside the reload button and lists
	 * every calendar with a tick for its saved show/hide flag. While the
	 * temporary one-calendar filter is on it says `Showing only: <name>` first
	 * and offers **Clear** — that filter decides what is drawn, not the flags.
	 *
	 * Since 0.6.5 the range label is a control: tapping it opens "Go to date"
	 * (`GoToDateModal`), which moves the focus date and keeps the view. And the
	 * **search** icon sits beside the filter icon — its field opens under the
	 * header and narrows every mode to what matches (`search.ts`).
	 */
	private renderHeader(root: HTMLElement): void {
		const { header, start, actions } = headerRow(root);
		iconButton(start, "chevron-left", "Previous", () => this.step(-1));
		const range = clickable(start, "span", "lam-range", () => this.goToDate(), this.rangeLabel());
		this.rangeNotes(range);
		range.setAttribute("aria-label", "Go to date");
		range.title = "Go to date";
		iconButton(start, "chevron-right", "Next", () => this.step(1));
		if (this.filter) this.renderFilterChip(start);
		renderSyncNote(this.host, header);

		const modes = el(header, "div", "lam-modes");
		for (const { mode, label } of MODES) {
			const button = clickable(modes, "div", "lam-mode", () => this.setMode(mode), label);
			button.toggleClass("is-active", this.mode === mode);
			button.setAttribute("aria-pressed", String(this.mode === mode));
		}

		iconButton(actions, "plus", "New event", () => this.host.createEvent(this.newEventSeed()));
		iconButton(actions, todayIcon(), "Today", () => this.goToday());
		iconButton(actions, "refresh-cw", "Refresh calendars", () => {
			void this.host.refreshCalendars();
		});
		this.search.button(actions);
		// While the temporary file filter is on it decides what is drawn, so the
		// menu says so first and offers Clear instead. "Show only" is the panel's
		// own affordance: a temporary filter naming one calendar — the Tasks one
		// included — never a saved flag.
		calendarFilterButton(
			actions,
			this.host,
			() => (this.filter ? { name: this.filter.name, clear: () => this.clearFilter() } : null),
			(entry) => this.showOnly(entry.key, entry.name),
		);
	}

	/**
	 * The one-calendar filter, in the header: `<name> ✕`. The whole chip is the
	 * target — tapping the `✕` (or the name) drops the filter, and the calendar's
	 * saved show/hide toggle is never touched. Bordered only: no fill, so it
	 * reads the same in every theme.
	 */
	private renderFilterChip(parent: HTMLElement): void {
		const filter = this.filter;
		if (!filter) return;
		const chip = clickable(parent, "div", "lam-filter-chip", () => this.clearFilter());
		chip.title = `Showing only ${filter.name} — click to clear`;
		chip.setAttribute("aria-label", `Showing only ${filter.name}. Clear the filter.`);
		el(chip, "span", "lam-filter-chip-name", filter.name);
		el(chip, "span", "lam-filter-chip-x", "✕").setAttribute("aria-hidden", "true");
	}

	/** Drop the temporary filter — the chip, closing the panel, or another file. */
	private clearFilter(): void {
		if (!this.filter) return;
		this.filter = null;
		this.session = null;
		this.filterCache = null;
		this.redraw();
	}

	/**
	 * Show ONLY one calendar, from the filter menu's "Show only" — the same
	 * temporary filter an opened `.ics` file sets, and never a saved show/hide
	 * flag. Naming the Tasks calendar shows the vault's tasks and no events
	 * (0.6.12), which is the one way to look at them on their own.
	 */
	showOnly(key: string, name: string): void {
		this.filter = { key, name };
		this.session = null;
		this.filterCache = null;
		this.redraw();
	}

	/**
	 * Where the header's "+" starts: a day on screen, at the current hour in the
	 * time-grid modes and all-day in the ones that show whole days.
	 */
	private newEventSeed(): { day: string; allDay: boolean; time?: string } {
		const day = this.focus;
		if (this.mode === "week" || this.mode === "day") {
			const now = new Date();
			return { day, allDay: false, time: `${pad2(now.getHours())}:00` };
		}
		return { day, allDay: true };
	}

	/**
	 * The faint notes the range label carries (0.6.14), after what it says: the
	 * week number in Week ("· W50") and the day of the year in Day ("· day 347"),
	 * each only while its setting is on. They are spans, not part of the label's
	 * text, so they can be `--text-faint` — and a label that has neither reads
	 * exactly as it did before.
	 */
	private rangeNotes(range: HTMLElement): void {
		const { showWeekNumbers, showDayNumbers, weekStart } = this.host.settings;
		if (this.mode === "week" && showWeekNumbers) {
			el(range, "span", "lam-heading-note", ` · W${weekNumber(this.focus, weekStart)}`);
		}
		if (this.mode === "day" && showDayNumbers) {
			el(range, "span", "lam-heading-note", ` · day ${dayOfYear(this.focus)}`);
		}
	}

	private rangeLabel(): string {
		switch (this.mode) {
			case "year":
				return this.focus.slice(0, 4);
			case "month":
				return monthLabel(monthKey(this.focus));
			case "week": {
				const days = this.weekDays(this.focus);
				return formatRange(days[0], days[days.length - 1]);
			}
			case "day":
				return longDayLabel(this.focus);
			case "agenda":
				return formatRange(this.focus, addDays(this.focus, 29));
		}
	}

	/**
	 * Switch modes — and nothing else. The focus date is what carries across, so
	 * the 17th selected in Month is the week, the day and the year that Week, Day
	 * and Year then show. (Until 0.6.5 this reset to today.)
	 */
	private setMode(mode: ViewMode): void {
		if (this.mode === mode) return;
		this.mode = mode;
		this.redraw();
	}

	/** `‹ ›`: one unit either way, in whatever the focus date means here. */
	private step(delta: number): void {
		this.focus = stepFocus(this.focus, this.mode, delta);
		this.redraw();
	}

	/** The only thing that goes back to today. */
	private goToday(): void {
		this.focus = todayYmd();
		this.redraw();
	}

	/** The range label: "Go to date", keeping the view we are in. */
	private goToDate(): void {
		new GoToDateModal(this.app, this.focus, (day) => {
			this.focus = day;
			this.redraw();
		}).open();
	}

	private weekDays(day: string): string[] {
		return weekDays(day, this.host.settings.weekStart);
	}

	/* ---------------- data ---------------- */

	/**
	 * The one index for what is on screen, built once by the plugin.
	 *
	 * While the temporary file filter is on, this is a narrower index instead:
	 * every event of that one calendar and nothing else. Those come from the
	 * plugin's own index when it has them — so a filtered view still follows the
	 * file as it changes — and from the session-parsed copy when it does not,
	 * which is what keeps a calendar hidden in settings (or one outside the
	 * calendar folder) visible. No setting is touched either way.
	 *
	 * The header search then narrows what is left (`search.ts`), so every mode
	 * draws only the events that match. Both narrowings are cached on the index
	 * they were derived from, which is rebuilt only when the window or the data
	 * changes — so a keystroke re-filters, and a re-render does not.
	 */
	private eventIndex(): EventIndex {
		const range = this.visibleRange();
		const base = this.host.getEventIndex(range);
		const filter = this.filter;
		let index: EventIndex;
		if (!filter) {
			index = base;
		} else if (filter.key === TASKS_KEY) {
			// Showing only the Tasks calendar: it holds no events at all.
			index = EMPTY_EVENTS;
		} else {
			const cached = this.filterCache;
			if (cached && cached.base === base && cached.key === filter.key) {
				index = cached.index;
			} else {
				const fromHost = base.all().filter((event) => this.inFilter(event, filter.key));
				// Only a `.ics` file has a session copy to fall back on; the own
				// calendar's events always come from the plugin's own index.
				const events =
					fromHost.length > 0 || !this.session || filter.key !== this.session.path
						? fromHost
						: sessionEvents(this.session, range.from, range.to);
				index = new EventIndex(events);
				this.filterCache = { base, key: filter.key, index };
			}
		}
		return filterEvents(index, this.search.query, (event) => this.host.isEventDone(event));
	}

	/**
	 * The task index — or nothing at all while a FILE filter is on: a calendar
	 * file holds events, so a filtered panel shows that calendar alone and no
	 * vault tasks beside it. A filter naming the Tasks calendar is the other way
	 * round: tasks and no events (0.6.12). The header search narrows it like the
	 * events.
	 */
	private taskIndex(): Map<string, TaskInstance[]> {
		if (this.filter && this.filter.key !== TASKS_KEY) return EMPTY_TASKS;
		return filterTasks(this.host.getTaskIndex(), this.search.query);
	}

	/** True when `event` belongs to the calendar a temporary filter names. */
	private inFilter(event: CalendarEvent, key: string): boolean {
		return key === OWN_KEY ? event.source === "own" : event.calendarPath === key;
	}

	/* ---------------- month: one month at a time ---------------- */

	private renderMonth(body: HTMLElement): void {
		const month = monthKey(this.focus);
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const weekStart = this.host.settings.weekStart;
		const weekColumn = this.host.settings.showWeekNumbers;

		// Narrow: the grid and the day's agenda are ONE scroll box under the header
		// (`lam-month-scroll`, 0.6.7), so a pane shortened by the on-screen keyboard
		// scrolls them instead of squeezing the grid's rows into each other. Wide:
		// both are the body's own children, as before.
		const box = this.narrow ? el(body, "div", "lam-month-scroll") : body;

		const wrap = el(box, "div", weekColumn ? "lam-month lam-has-weeks" : "lam-month");
		const weekdays = el(wrap, "div", "lam-weekday-row");
		// With week numbers on, the leading column gets a one-letter heading so the
		// numbers under it are read as weeks. The Year grid takes no column at all:
		// twelve mini-months are far too dense for one (0.6.14).
		if (weekColumn) el(weekdays, "div", "lam-weekday lam-week-head", "W");
		for (const label of weekdayHeaders(weekStart)) {
			el(weekdays, "div", "lam-weekday", label);
		}

		// Narrow: roughly square cells sized from the column width (CSS
		// `aspect-ratio`, floored at `--lam-cell-h`), so the six weeks are about six
		// cell-widths tall and the day's agenda follows them — never rows bent to the
		// pane's height. Wide: the grid fills the pane as before.
		const grid = el(wrap, "div", this.narrow ? "lam-month-grid is-square" : "lam-month-grid");
		const days = monthGrid(month, weekStart);
		days.forEach((day, index) => {
			// One cell per week, opening its row: the number is the row's, so only the
			// first day of each week draws it.
			if (weekColumn && index % 7 === 0) el(grid, "div", "lam-week-num", String(weekNumber(day, weekStart)));
			this.renderMonthCell(grid, day, month, events, tasks);
		});

		const detail = el(box, "div", "lam-day-detail");
		this.detailEl = detail;
		this.fillDetail();

		// A left/right swipe is the phone's ‹ ›: one month either way.
		this.attachSwipe(wrap);
	}

	private renderMonthCell(
		grid: HTMLElement,
		day: string,
		month: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): void {
		const cell = el(grid, "div", "lam-cell");
		cell.dataset.day = day;
		cell.toggleClass("is-outside", monthKey(day) !== month);
		cell.toggleClass("is-today", day === todayYmd());
		cell.toggleClass("is-selected", day === this.focus);

		const head = el(cell, "div", "lam-cell-head");
		el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

		const slice = daySlice(day, events, tasks);
		// A tap selects the day; a double click — or a press-and-hold on touch —
		// makes an all-day event on it. `consumePress` swallows the click that ends
		// the press, so one gesture never does both.
		let consumePress = (): boolean => false;
		cell.addEventListener("click", () => {
			if (consumePress()) return;
			this.selectDay(day);
		});
		consumePress = watchLongPress(cell, () => this.host.createEvent({ day, allDay: true }));

		if (this.narrow) {
			// A phone's month cell: one row of up to six marks under the number, and a
			// day with more items shows five and a small `+` (0.6.15 — five and a `+`
			// is what a 5px row of marks has room for).
			renderDayMarks(
				cell,
				[...slice.allDay, ...slice.timed],
				slice.tasks,
				this.tasksColor(),
				(event) => this.host.isEventDone(event),
				MARK_SLOTS,
			);
			return;
		}

		// Wide cells show what the day holds; "+N more" opens the agenda below.
		const list = el(cell, "div", "lam-cell-items");
		renderDayChips(this.host, list, slice, MONTH_CHIPS, () => this.selectDay(day));
	}

	/**
	 * Tap a day: it becomes the focus date, and every other mode is drawn around
	 * it from now on. Within the month on screen only the selection and the agenda
	 * below swap, so the grid does not jump; a day from a leading or trailing cell
	 * is in another month, so the whole month moves to it (Month is drawn from the
	 * focus date, like every other mode).
	 */
	private selectDay(day: string): void {
		if (this.focus === day) return;
		const sameMonth = monthKey(day) === monthKey(this.focus);
		this.focus = day;
		if (!sameMonth) {
			this.redraw();
			return;
		}
		for (const cell of Array.from(this.contentEl.querySelectorAll<HTMLElement>(".lam-cell"))) {
			cell.toggleClass("is-selected", cell.dataset.day === this.focus);
		}
		this.fillDetail();
	}

	/** The focus day's agenda, under the month grid. */
	private fillDetail(): void {
		const detail = this.detailEl;
		if (!detail) return;
		detail.empty();
		renderDayRows(this.host, detail, this.focus, this.eventIndex(), this.taskIndex(), true, undefined, false, true);
	}

	/** A horizontal swipe steps the view, exactly like the header arrows. */
	private attachSwipe(target: HTMLElement): void {
		let startX = 0;
		let startY = 0;
		let tracking = false;
		target.addEventListener(
			"touchstart",
			(evt) => {
				const touch = evt.touches[0];
				tracking = evt.touches.length === 1 && touch !== undefined;
				if (!tracking || !touch) return;
				startX = touch.clientX;
				startY = touch.clientY;
			},
			{ passive: true },
		);
		target.addEventListener(
			"touchend",
			(evt) => {
				if (!tracking) return;
				tracking = false;
				const touch = evt.changedTouches[0];
				if (!touch) return;
				const dx = touch.clientX - startX;
				const dy = touch.clientY - startY;
				if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 1.5) return;
				this.step(dx < 0 ? 1 : -1);
			},
			{ passive: true },
		);
	}

	/* ---------------- year: all twelve months at once ---------------- */

	private renderYear(body: HTMLElement): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const year = this.focus.slice(0, 4);

		const scroll = el(body, "div", "lam-scroll lam-year-scroll");
		const grid = el(scroll, "div", this.narrow ? "lam-year is-narrow" : "lam-year");
		for (let index = 0; index < 12; index++) {
			const ym = `${year}-${pad2(index + 1)}`;
			const box = el(grid, "div", "lam-year-month");

			const title = clickable(box, "div", "lam-year-title", () => this.openMonth(ym), monthLabel(ym));
			title.title = `Open ${monthLabel(ym)}`;

			const weekdays = el(box, "div", "lam-mini-weekdays");
			for (const label of weekdayHeaders(this.host.settings.weekStart)) {
				el(weekdays, "div", "lam-mini-weekday", label.slice(0, 1));
			}

			const days = el(box, "div", "lam-mini-grid");
			for (const day of monthGrid(ym, this.host.settings.weekStart)) {
				this.renderMiniDay(days, ym, day, events, tasks);
			}
		}
	}

	/** One day in a year-grid month: its number plus up to three marks. */
	private renderMiniDay(
		parent: HTMLElement,
		ym: string,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): void {
		const cell = clickable(parent, "div", "lam-mini-day", () => this.openDay(day));
		cell.toggleClass("is-outside", monthKey(day) !== ym);
		cell.toggleClass("is-today", day === todayYmd());
		// Year marks the focus date too, so switching to Year shows where it is.
		cell.toggleClass("is-selected", day === this.focus);
		el(cell, "span", "lam-mini-day-num", String(Number(day.slice(8, 10))));

		const slice = daySlice(day, events, tasks);
		const dots = el(cell, "span", "lam-mini-marks");
		if (slice.tasks.length > 0) dots.style.setProperty("--lam-cal-color", this.tasksColor());
		// The Year grid keeps the three marks it has had since 0.6.13 (0.6.15 leaves
		// it alone): twelve mini-months in one pane have room for no more, and its
		// cells never grow a `+`.
		let shown = 0;
		for (const event of [...slice.allDay, ...slice.timed]) {
			if (shown >= SMALL_MARK_SLOTS) break;
			const dot = el(dots, "span", "lam-mini-dot");
			dot.style.backgroundColor = event.color;
			// A done event keeps its dot in the year grid, faded (0.6.13): a month
			// with a day's marks missing would be lying about the month.
			dot.toggleClass("is-done", this.host.isEventDone(event));
			shown++;
		}
		for (const instance of slice.tasks) {
			if (shown >= SMALL_MARK_SLOTS) break;
			el(dots, "span", "lam-mini-ring").toggleClass("is-done", isDone(instance.task));
			shown++;
		}
	}

	/* ---------------- week / day: one 24-hour grid, always ---------------- */

	private renderTimeGrid(body: HTMLElement, days: string[]): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const hourHeight = this.hourHeight();
		this.applyHourHeight(hourHeight);

		const wrap = el(body, "div", "lam-tg");
		const scroll = el(wrap, "div", "lam-tg-scroll");
		const inner = el(scroll, "div", "lam-tg-inner");

		// Row 1: day headers. The row sticks to the top; the corner pins left.
		const header = el(inner, "div", "lam-tg-header");
		el(header, "div", "lam-tg-corner").setAttribute("aria-hidden", "true");
		const heads = el(header, "div", "lam-tg-heads");
		for (const day of days) {
			const head = el(heads, "div", "lam-tg-head");
			head.toggleClass("is-today", day === todayYmd());
			// The focus date keeps a subtle accent underline — never a box (0.6.5).
			head.toggleClass("is-selected", day === this.focus);
			el(head, "span", "lam-wd", dayLabel(day).slice(0, 3));
			el(head, "span", "lam-dn", String(Number(day.slice(8, 10))));
		}

		// Row 2: all-day events and tasks, one cell per day.
		const strip = el(inner, "div", "lam-tg-strip");
		el(strip, "div", "lam-tg-strip-corner").setAttribute("aria-hidden", "true");
		const strips = el(strip, "div", "lam-tg-strips");
		for (const day of days) {
			const cell = el(strips, "div", "lam-strip-col");
			this.renderStrip(cell, day, events, tasks);
		}

		// Row 3: the hours. The gutter pins left while the days scroll sideways.
		const grid = el(inner, "div", "lam-tg-grid");
		const gutter = el(grid, "div", "lam-tg-hours");
		for (let hour = 0; hour < 24; hour++) hourLabel(gutter, "lam-hour", hour);

		const cols = el(grid, "div", "lam-tg-cols");
		for (const day of days) {
			const column = el(cols, "div", "lam-tg-col");
			column.toggleClass("is-today", day === todayYmd());
			for (let hour = 0; hour < 24; hour++) {
				// An empty hour slot is the "new event here" target: a click fills the
				// form in with that day and hour. It is a plain div, not a button, so
				// 24 of them per column add no tab stops and carry no theme skin.
				const line = el(column, "div", "lam-hour-line");
				line.addEventListener("click", () =>
					this.host.createEvent({ day, allDay: false, time: `${pad2(hour)}:00` }),
				);
			}
			for (const segment of layoutDay(daySlice(day, events, tasks).timed, day)) {
				this.renderSegment(column, segment);
			}
			if (day === todayYmd()) this.renderNowLine(column);
		}

		// Pinch and Ctrl/⌘ + wheel: this grid zooms (0.6.14).
		this.attachZoom(scroll, grid);

		// Open on the current hour — or on 08:00 when today is not on screen.
		const focus = days.includes(todayYmd()) ? new Date().getHours() : 8;
		window.requestAnimationFrame(() => {
			if (!scroll.isConnected) return;
			const top = grid.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
			scroll.scrollTop = Math.max(0, top + focus * hourHeight - header.offsetHeight);
		});
	}

	/* ---------------- zoom (0.6.14) ---------------- */

	/**
	 * The hour row height in force, in px — ONE value for Week and Day, wide and
	 * narrow, clamped to 24–120 (`zoom.ts`). It is what `--lam-hour-h` is set to
	 * and what every block's position is computed from, so the gutter's labels,
	 * the hour lines and the blocks cannot drift apart at any zoom.
	 */
	private hourHeight(): number {
		return clampHourHeight(this.host.settings.hourHeight);
	}

	/** Write the hour height onto the view root, which the two grids read. */
	private applyHourHeight(hourHeight: number): void {
		this.contentEl.style.setProperty("--lam-hour-h", `${hourHeight}px`);
	}

	/**
	 * Pinch (two fingers) and Ctrl/⌘ + wheel both zoom the time grid, and NOTHING
	 * else on the pane reacts to them:
	 *
	 *  - a plain wheel and a one-finger drag stay what they were — the scroll box
	 *    scrolls, and "tap an empty hour to create" still needs one finger;
	 *  - a two-finger gesture is never read as a tap: for half a second after one,
	 *    every click inside the grid is swallowed, so a pinch that ends over an
	 *    empty slot or an event block opens neither the form nor the details;
	 *  - the time under the pinch's centre (or under the pointer) stays where it
	 *    is on screen — `zoomScrollTop` does that sum — so zooming in on 14:00
	 *    leaves 14:00 under your fingers.
	 */
	private attachZoom(scroll: HTMLElement, grid: HTMLElement): void {
		scroll.addEventListener(
			"wheel",
			(evt) => {
				// A trackpad pinch arrives as a wheel with Ctrl held; a mouse wheel
				// with Ctrl/⌘ too. Anything else is ordinary scrolling.
				if (!evt.ctrlKey && !evt.metaKey) return;
				evt.preventDefault();
				this.zoomAt(scroll, grid, evt.clientY, Math.exp(-evt.deltaY * WHEEL_ZOOM_RATE));
			},
			{ passive: false },
		);

		// Two fingers: the ratio their distance changed by since the last move.
		let span = 0;
		scroll.addEventListener(
			"touchstart",
			(evt) => {
				span = evt.touches.length === 2 ? touchSpan(evt.touches) : 0;
				if (span > 0) this.tapSuppressedUntil = Date.now() + ZOOM_TAP_SUPPRESS_MS;
			},
			{ passive: true },
		);
		scroll.addEventListener(
			"touchmove",
			(evt) => {
				if (evt.touches.length !== 2) {
					span = 0;
					return;
				}
				const next = touchSpan(evt.touches);
				const previous = span;
				span = next;
				if (previous <= 0 || next <= 0) return;
				// Ours, not the browser's: a pinch must not also zoom the whole app.
				evt.preventDefault();
				this.tapSuppressedUntil = Date.now() + ZOOM_TAP_SUPPRESS_MS;
				this.zoomAt(scroll, grid, touchMidY(evt.touches), next / previous);
			},
			{ passive: false },
		);
		for (const kind of ["touchend", "touchcancel"] as const) {
			scroll.addEventListener(
				kind,
				(evt) => {
					if (evt.touches.length < 2) span = 0;
				},
				{ passive: true },
			);
		}

		// The click a pinch may still fire, swallowed in the capture phase so it
		// reaches neither an hour slot nor a block.
		scroll.addEventListener(
			"click",
			(evt) => {
				if (Date.now() >= this.tapSuppressedUntil) return;
				evt.stopPropagation();
				evt.preventDefault();
			},
			true,
		);
	}

	/**
	 * One zoom step of `factor` around `clientY`: the row height changes, every
	 * positioned thing in this grid is re-placed in place (no re-render, so a
	 * pinch neither flickers nor loses focus), the value is saved once the gesture
	 * settles, and the scroll is moved so the time under the pointer stays put.
	 */
	private zoomAt(scroll: HTMLElement, grid: HTMLElement, clientY: number, factor: number): void {
		const from = this.hourHeight();
		const to = zoomedHourHeight(from, factor);
		if (to === from) return;
		const rect = scroll.getBoundingClientRect();
		// The grid's own offset inside the SCROLLED content — the header and the
		// strip above it do not change with the hour height, so this is stable.
		const gridTop = grid.getBoundingClientRect().top - rect.top + scroll.scrollTop;
		this.applyHourHeight(to);
		this.saveHourHeight(to);
		for (const node of Array.from(scroll.querySelectorAll<HTMLElement>("[data-lam-kind]"))) {
			const start = Number(node.dataset.lamStart);
			const minutes = Number(node.dataset.lamMinutes);
			if (!Number.isFinite(start) || !Number.isFinite(minutes)) continue;
			placeBlock(node, start, minutes, to, (node.dataset.lamKind ?? "segment") as PlacedKind);
		}
		scroll.scrollTop = zoomScrollTop(scroll.scrollTop, clientY - rect.top, gridTop, from, to);
	}

	/**
	 * Hold the new height in settings at once and write it to disk once the
	 * gesture settles: a pinch produces dozens of steps and data.json needs one
	 * write. The renderers read `settings.hourHeight`, so the value is live before
	 * the save lands.
	 */
	private saveHourHeight(hourHeight: number): void {
		this.host.settings.hourHeight = hourHeight;
		if (this.zoomSaveTimer !== null) window.clearTimeout(this.zoomSaveTimer);
		this.zoomSaveTimer = window.setTimeout(() => {
			this.zoomSaveTimer = null;
			void this.host.saveSettings();
		}, ZOOM_SAVE_DELAY_MS);
	}

	/** Write a pending zoom now — the panel closed before the delay elapsed. */
	private flushHourHeight(): void {
		if (this.zoomSaveTimer === null) return;
		window.clearTimeout(this.zoomSaveTimer);
		this.zoomSaveTimer = null;
		void this.host.saveSettings();
	}

	/**
	 * A day's strip: all-day events as colour blocks, and tasks as the SAME colour
	 * block — the Tasks calendar's tint with its solid bar on the left (0.6.12) —
	 * still carrying the tick box that changes the task. A task belongs to a
	 * calendar like an event does, so it is drawn like one.
	 */
	private renderStrip(
		column: HTMLElement,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): void {
		const slice = daySlice(day, events, tasks);
		for (const event of slice.allDay) {
			// The same colour block as a timed event: a soft tint of the calendar's
			// colour, a solid bar on the left, one ellipsised line (0.6.5).
			const chip = clickable(column, "div", "lam-chip lam-strip-chip", (evt) => {
				evt.stopPropagation();
				showEventModal(this.host, event);
			});
			chip.style.setProperty("--lam-cal-color", event.color);
			el(chip, "span", "lam-chip-title", event.title);
			chip.toggleClass("is-done", this.host.isEventDone(event));
		}
		const color = this.tasksColor();
		for (const instance of slice.tasks) {
			const row = el(column, "div", "lam-strip-task lam-strip-chip");
			row.style.setProperty("--lam-cal-color", color);
			row.toggleClass("is-future", instance.future);
			row.toggleClass("is-overdue", instance.overdue);
			const box = el(row, "input", "lam-check");
			box.type = "checkbox";
			box.checked = isDone(instance.task);
			box.disabled = instance.future;
			box.setAttribute("aria-label", instance.future ? "Projected occurrence" : "Toggle task");
			box.addEventListener("click", (evt) => {
				evt.stopPropagation();
				if (instance.future) return;
				box.disabled = true;
				void this.host.toggleTask(instance.task);
			});
			const title = el(row, "span", "lam-strip-task-title", instance.task.text);
			title.addEventListener("click", (evt) => {
				evt.stopPropagation();
				void this.host.openTask(instance.task);
			});
		}
	}

	/** The Tasks calendar's colour — what marks a task as that calendar's (0.6.12). */
	private tasksColor(): string {
		return tasksColor(this.host.settings.calendars);
	}

	/**
	 * One timed event, placed and sized from its start/end on this day — a colour
	 * BLOCK since 0.6.5: a soft tint of the calendar's colour, a solid 3px bar on
	 * its left, a semibold title and (when the block is tall enough) the time
	 * range and location under it. Overlapping events share the column and keep a
	 * 2px gap between them; every block leaves 1px under it, so two neighbours
	 * never touch.
	 *
	 * `is-short` (30 minutes or less) keeps the title alone on one line, centred,
	 * because a second line would not fit and the title is the point.
	 */
	private renderSegment(column: HTMLElement, segment: PlacedSegment): void {
		const minutes = Math.max(1, segment.end - segment.start);
		const width = 100 / segment.columns;
		const block = clickable(column, "div", "lam-segment", (evt) => {
			evt.stopPropagation();
			showEventModal(this.host, segment.event);
		});
		block.style.setProperty("--lam-cal-color", segment.event.color);
		// Its place and size come from `placeBlock`, so a zoom can re-run the very
		// same sum on this block without re-rendering the grid.
		placeBlock(block, segment.start, minutes, this.hourHeight(), "segment");
		block.style.left = `calc(${segment.column * width}% + ${SEGMENT_GAP}px)`;
		block.style.width = `calc(${width}% - ${SEGMENT_GAP * 2}px)`;
		block.toggleClass("is-short", minutes <= SHORT_MINUTES);
		block.toggleClass("is-done", this.host.isEventDone(segment.event));

		el(block, "span", "lam-segment-title", segment.event.title);
		// The second line is drawn whenever the event is longer than half an hour;
		// whether it FITS is `is-tall`'s call (set by `placeBlock`, and re-set on
		// every zoom), so "title alone when short, time and place when there is
		// room" holds at every hour height.
		if (minutes > SHORT_MINUTES) {
			const meta = eventTimeMeta(segment.event);
			el(block, "span", "lam-segment-meta", segment.continuesBefore ? `↦ ${meta}` : meta);
		}
		block.title = eventTooltip(segment.event);
	}

	/* ---------------- week / day on a narrow pane: the whole week fits ---------------- */

	/**
	 * The compact time grid a narrow pane gets — a phone calendar's week.
	 *
	 * One fixed hour gutter and as many EQUAL day columns as are on screen (7 for
	 * a week, 1 for a day), drawn as three CSS grids that share one column
	 * template — the day header, the all-day strip and the hours. Because they
	 * share it, a weekday label always sits exactly over its column, and the whole
	 * week fits the width: nothing scrolls sideways.
	 *
	 * The header is the only sticky row. Under it the strip carries at most three
	 * marks per day (event dots, task rings) and nothing else; tapping either the
	 * header cell or the strip opens that day. The hours then scroll under them,
	 * opened at the current hour (or 08:00 when today is not on screen).
	 */
	private renderCompactGrid(body: HTMLElement, days: string[]): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const single = days.length === 1;
		const hourHeight = this.hourHeight();
		this.applyHourHeight(hourHeight);

		const wrap = el(body, "div", "lam-cw");
		const scroll = el(wrap, "div", "lam-cw-scroll");
		const inner = el(scroll, "div", "lam-cw-inner");
		// The one template all three rows share (styles.css reads it).
		inner.style.setProperty("--lam-cw-cols", `repeat(${days.length}, minmax(0, 1fr))`);

		// Row 1: weekday + day number, sticky above the scrolling hours.
		const head = el(inner, "div", "lam-cw-head");
		el(head, "div", "lam-cw-corner").setAttribute("aria-hidden", "true");
		for (const day of days) {
			const cell = clickable(head, "div", "lam-cw-day", () => this.openDay(day));
			cell.toggleClass("is-today", day === todayYmd());
			cell.toggleClass("is-selected", day === this.focus);
			cell.title = longDayLabel(day);
			cell.setAttribute("aria-label", `${longDayLabel(day)} — open the day`);
			el(cell, "span", "lam-cw-wd", dayLabel(day).slice(0, 3));
			el(cell, "span", "lam-cw-dn", String(Number(day.slice(8, 10))));
		}

		// Row 2: the all-day strip, in the same columns.
		const strip = el(inner, "div", "lam-cw-strip");
		el(strip, "div", "lam-cw-strip-corner").setAttribute("aria-hidden", "true");
		for (const day of days) {
			// A day on its own has the width for the full strip — chips, and tasks
			// with their tick boxes — so nothing Day view could do is lost here.
			if (single) {
				this.renderStrip(el(strip, "div", "lam-cw-strip-cell lam-strip-col"), day, events, tasks);
				continue;
			}
			const cell = clickable(strip, "div", "lam-cw-strip-cell", () => this.openDay(day));
			cell.title = `${longDayLabel(day)} — open the day`;
			const slice = daySlice(day, events, tasks);
			// The narrow week strip keeps its three marks (0.6.13): seven day columns
			// across a phone have no room for a row of six (0.6.15 leaves it alone).
			renderDayMarks(
				cell,
				slice.allDay,
				slice.tasks,
				this.tasksColor(),
				(event) => this.host.isEventDone(event),
				SMALL_MARK_SLOTS,
			);
		}

		// Row 3: the hours, one gutter of labels beside one column per day.
		const grid = el(inner, "div", "lam-cw-grid");
		const gutter = el(grid, "div", "lam-cw-hours");
		for (let hour = 0; hour < 24; hour++) hourLabel(gutter, "lam-cw-hour", hour);
		for (const day of days) {
			const column = el(grid, "div", "lam-cw-col");
			column.toggleClass("is-today", day === todayYmd());
			for (let hour = 0; hour < 24; hour++) {
				// The same "new event here" target as the wide grid: an empty hour is
				// a plain div, so 24 of them add no tab stops and carry no theme skin.
				const line = el(column, "div", "lam-cw-hourline");
				line.addEventListener("click", () =>
					this.host.createEvent({ day, allDay: false, time: `${pad2(hour)}:00` }),
				);
			}
			this.renderCompactDay(column, day, events, tasks, single);
			if (day === todayYmd()) this.renderNowLine(column);
		}

		// The same zoom as the wide grid: one height, shared by every time grid.
		this.attachZoom(scroll, grid);

		// Open on the current hour — or on 08:00 when today is not on screen.
		const focus = days.includes(todayYmd()) ? new Date().getHours() : 8;
		window.requestAnimationFrame(() => {
			if (!scroll.isConnected) return;
			const top = grid.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
			scroll.scrollTop = Math.max(0, top + focus * hourHeight - head.offsetHeight);
		});
	}

	/**
	 * One day's timed events inside a compact column: side by side when they
	 * overlap — at most two of them in a week, where the width is not there, with
	 * a small `+N` beside them for the rest; a day on its own shows them all.
	 */
	private renderCompactDay(
		column: HTMLElement,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
		single: boolean,
	): void {
		const placed = layoutDay(daySlice(day, events, tasks).timed, day);
		if (placed.length === 0) return;

		const clusters = new Map<number, PlacedSegment[]>();
		for (const segment of placed) {
			const bucket = clusters.get(segment.cluster);
			if (bucket) bucket.push(segment);
			else clusters.set(segment.cluster, [segment]);
		}

		for (const members of clusters.values()) {
			const visible = single ? members.length : Math.min(members.length, COMPACT_COLUMNS);
			const hidden = members.length - visible;
			// The `+N` takes a slot of its own beside the visible blocks.
			const slots = visible + (hidden > 0 ? 1 : 0);
			for (const segment of members) {
				if (segment.column < visible) this.renderCompactBlock(column, segment, segment.column, slots);
			}
			if (hidden > 0) this.renderCompactMore(column, members, visible, slots);
		}
	}

	/**
	 * One timed event in a narrow column: the same colour block as the wide grid,
	 * one size down — the tint, the solid left bar, and the title alone on one
	 * line in `--font-ui-smaller`, because a seven-day column has no width for a
	 * time range. The full time and location are in the block's tooltip.
	 */
	private renderCompactBlock(column: HTMLElement, segment: PlacedSegment, slot: number, slots: number): void {
		const minutes = Math.max(1, segment.end - segment.start);
		const block = clickable(column, "div", "lam-cw-event", (evt) => {
			evt.stopPropagation();
			showEventModal(this.host, segment.event);
		});
		block.style.setProperty("--lam-cal-color", segment.event.color);
		placeBlock(block, segment.start, minutes, this.hourHeight(), "compact");
		block.style.left = `calc(${(slot * 100) / slots}% + ${SEGMENT_GAP}px)`;
		block.style.width = `calc(${100 / slots}% - ${SEGMENT_GAP * 2}px)`;
		block.title = eventTooltip(segment.event);
		block.toggleClass("is-done", this.host.isEventDone(segment.event));
		el(block, "span", "lam-cw-event-title", segment.event.title);
	}

	/**
	 * `+N` beside the two blocks a narrow week column has room for: the count of
	 * the events in that cluster that had to be left out. A label, not a control —
	 * the day header is how you get to the day they are all on.
	 */
	private renderCompactMore(
		column: HTMLElement,
		members: PlacedSegment[],
		slot: number,
		slots: number,
	): void {
		const start = members.reduce((min, item) => Math.min(min, item.start), members[0].start);
		const end = members.reduce((max, item) => Math.max(max, item.end), members[0].end);
		const more = el(column, "div", "lam-cw-more", `+${members.length - slot}`);
		placeBlock(more, start, Math.max(1, end - start), this.hourHeight(), "more");
		more.style.left = `calc(${(slot * 100) / slots}% + ${SEGMENT_GAP}px)`;
		more.style.width = `calc(${100 / slots}% - ${SEGMENT_GAP * 2}px)`;
		more.setAttribute("aria-hidden", "true");
	}

	/** The red "now" line, on today's column only. */
	private renderNowLine(column: HTMLElement): void {
		const now = new Date();
		const minutes = now.getHours() * 60 + now.getMinutes();
		const line = el(column, "div", "lam-now");
		placeBlock(line, minutes, 0, this.hourHeight(), "now");
		line.setAttribute("aria-hidden", "true");
	}

	/* ---------------- agenda ---------------- */

	private renderAgenda(body: HTMLElement): void {
		// "Show done items" is off: a day holding nothing but a done event is not a
		// day this list has anything to say about, so the index is narrowed BEFORE
		// the scan (0.6.13) and the headings never stand over an empty day.
		const events = listEventIndex(this.host, this.eventIndex());
		const tasks = this.taskIndex();
		const list = el(body, "div", "lam-scroll lam-agenda");
		const days: string[] = [];
		for (let i = 0; i < 30; i++) {
			const day = addDays(this.focus, i);
			if (sliceSize(daySlice(day, events, tasks)) > 0) days.push(day);
		}
		if (days.length === 0) {
			el(list, "div", "lam-empty", "Nothing scheduled in these 30 days.");
			return;
		}

		// The High priority section, at the top — and only when this list starts
		// at today. Whatever it draws is left out of today's rows below.
		const skip =
			this.focus === todayYmd() ? renderHighPrioritySection(this.host, list, this.search.query) : undefined;

		let shownWeek = -1;
		for (const day of days) {
			const group = el(list, "div", "lam-agenda-day");
			group.toggleClass("is-today", day === todayYmd());
			// The week number goes on the FIRST day of a week this list shows, never on
			// all seven (0.6.14) — a skipped empty week still starts a new one.
			const week = weekNumber(day, this.host.settings.weekStart);
			const firstShownWeek = week !== shownWeek;
			shownWeek = week;
			// Each day after today also says how far off it is ("· in 3 d.", 0.6.9).
			renderDayRows(this.host, group, day, events, tasks, true, skip, true, firstShownWeek);
		}
	}

	/* ---------------- navigation into a month or a day ---------------- */

	/**
	 * Year → Month, for the month that was tapped. The focus date moves into that
	 * month — kept where it already is, so opening the month it is in changes
	 * nothing — and is otherwise its first day.
	 */
	private openMonth(ym: string): void {
		this.mode = "month";
		if (monthKey(this.focus) !== ym) this.focus = firstOfMonth(ym);
		this.redraw();
	}

	/** Year → Day, for the day that was tapped. */
	private openDay(day: string): void {
		this.mode = "day";
		this.focus = day;
		this.redraw();
	}
}
