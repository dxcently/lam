/** The full calendar: Year, Month, Week, Day and Agenda.

 *  A wide pane draws Week and Day as the two time grids they always were. A narrow
 *  one draws Week and Day as ONE grid of N days across — 1 to 7, panned and
 *  pinched — whose arithmetic is `pan.ts` and whose gestures are `narrowGrid.ts`. */

import { Menu, Notice, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import {
	addDays,
	dayLabel,
	dayOfYear,
	firstOfMonth,
	formatTime,
	isValidYmd,
	longDayLabel,
	monthGrid,
	monthKey,
	monthLabel,
	pad2,
	startOfWeek,
	todayYmd,
	weekNumber,
	weekdayHeaders,
} from "../dates";
import { calendarFilterButton } from "./filterMenu";
import { dayNumberClass, focusRange, readViewMode, stepFocus, weekDays } from "../focus";
import {
	clampVisibleDays,
	panBuffer,
	VISIBLE_DAYS_MAX,
	tabFor,
	tabDays,
	keptDays,
	isPanMode,
	recentre,
	shownDays,
	windowDays,
} from "../pan";
import { IcsCalendar } from "../ics";
import { paletteColor } from "../icsFiles";
import { blockLines, blockText, moreChipTop, NARROW_SLOT_LIMIT } from "../blocks";
import { SMALL_MARK_SLOTS } from "../marks";
import { EventIndex, daySlice, eventTimeRange, gridTasks, layoutDay, taskEvent, type PlacedSegment } from "../model";
import { resolveIcsTarget, sessionEvents, type SessionCalendar } from "../openFile";
import { OWN_CALENDAR_NAME, ownFilePath } from "../own";
import { filterEvents, filterTasks } from "../search";
import { OWN_KEY, TASKS_KEY, tasksColor } from "../sources";
import { isDone } from "../tasks";
import { checkboxLook } from "../statuses";
import { VIEW_MODES, type CalendarEvent, type TaskInstance, type ViewMode } from "../types";
import {
	CW_SCROLL_KEY,
	GoToDateModal,
	HeaderSearch,
	LamViewBase,
	TG_SCROLL_KEY,
	VIEW_TYPE_LAM_PANEL,
	attachSwipe,
	cellMarkRoom,
	clickable,
	el,
	formatRange,
	dayHasRows,
	headerRow,
	ignoreSwipe,
	listTasks,
	iconButton,
	renderDayChips,
	renderDayMarks,
	renderDayRows,
	renderHighPrioritySection,
	renderSyncNote,
	showEventModal,
	taskCheckbox,
	todayIcon,
	watchEventLongPress,
	watchLongPress,
	watchTaskStatusMenu,
	weekNumberCell,
	type LamHost,
	type MarksRoom,
} from "./view";
import { gridScrollTop } from "../scroll";
import { attachNarrowGrid } from "./narrowGrid";
import { clampHourHeight, HOUR_HEIGHT_MIN, minHourHeight, zoomScrollTop, zoomedHourHeight } from "../zoom";

/** What each view mode is called in the header's switcher. */
const MODE_LABELS: Record<ViewMode, string> = {
	year: "Year",
	month: "Month",
	week: "Week",
	day: "Day",
	agenda: "Agenda",
};

/** How many titles a wide month cell lists before `+N more`. */
const MONTH_CHIPS = 3;

/** The gap between two event blocks, and from a block to its neighbours (px). */
const SEGMENT_GAP = 1;
/** Where a grid's blocks start in the stack: above the hour lines, below the now
 *  line (95) and the pinned rows (500). */
const BLOCK_Z = 2;
/** The deepest cascade step still worth its own layer: past it, blocks share one. */
const BLOCK_Z_MAX = 30;
/** The `+N` chip's layer: over its own group's blocks, under the now line. */
const MORE_Z = BLOCK_Z + 40;
/** How tall a narrow column's `+N` chip is, in px. */
const COMPACT_MORE_HEIGHT = 16;
/** The shortest a timed block can be and still hold a readable title (px). */
const SEGMENT_MIN_HEIGHT = 20;
/** The height at which a block can carry its second line — time and location. */
const SEGMENT_META_HEIGHT = 36;
/** A block this share of a multi-day column or narrower writes its start alone. */
const HALF_COLUMN = 0.5;
/** A block whose narrow-column minimum keeps one line of small text readable. */
const COMPACT_MIN_HEIGHT = 16;
/** A wide block's line box and the padding above and below it, in px. `styles.css`
 *  sets the very same numbers on `.lam-segment`, so the clamp counts real lines. */
const SEGMENT_LINE = 15;
const SEGMENT_PAD = 2;
/** A narrow block's: 11px text at 1.2, tight padding — `.lam-cw-event` in the CSS. */
const COMPACT_LINE = 13.2;
const COMPACT_PAD = 1;
/** The fewest days a narrow time grid needs the width to show a block's time. */
const TIME_LINE_DAYS = 3;
/** How many all-day chips a 3-day column draws before its `+N`. */
const STRIP_CHIP_ROWS = 3;
/** Half an hour or less: the title alone, on one centred line. */
const SHORT_MINUTES = 30;
const WHEEL_ZOOM_RATE = 0.0025;
const ZOOM_TAP_SUPPRESS_MS = 500;
/** How long the zoom waits for the fingers/pointer to settle before saving. */
const ZOOM_SAVE_DELAY_MS = 600;

/** The first and the last of a run of days. */
function spanOf(days: string[]): { from: string; to: string } {
	return { from: days[0], to: days[days.length - 1] };
}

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

/** How much of a day's all-day strip a column draws before it counts the rest. */
interface StripOptions {
	/** The chips to draw; the rest become a `+N`. Left out, every one of them. */
	limit?: number;
}

/** What a positioned thing in the time grid is, which decides its floor height. */
type PlacedKind = "segment" | "compact" | "more" | "now";

/** Put a block across its column: flush with the grid lines on both sides, a gap
 *  only before a neighbour, and an outline only where it lies on another block. */
function placeAcross(node: HTMLElement, segment: PlacedSegment): void {
	const gap = segment.left + segment.width < 0.999 ? SEGMENT_GAP : 0;
	node.style.left = `${segment.left * 100}%`;
	node.style.width = `calc(${segment.width * 100}% - ${gap}px)`;
	node.toggleClass("is-stacked", segment.depth > 0);
}

function placeBlock(node: HTMLElement, start: number, minutes: number, hourHeight: number, kind: PlacedKind): void {
	node.dataset.lamStart = String(start);
	node.dataset.lamMinutes = String(minutes);
	node.dataset.lamKind = kind;
	node.style.top = `${(start / 60) * hourHeight}px`;
	if (kind === "now") return;
	const floor = kind === "segment" ? SEGMENT_MIN_HEIGHT : COMPACT_MIN_HEIGHT;
	const height = Math.max(floor, (minutes / 60) * hourHeight - SEGMENT_GAP);
	node.style.height = `${height}px`;
	// Text keeps to what no later block covers, so no line of it is half hidden.
	const clear = Number(node.dataset.lamClear);
	const open = Number.isFinite(clear) ? Math.min(height, ((clear - start) / 60) * hourHeight - SEGMENT_GAP) : height;
	if (kind === "segment") node.toggleClass("is-tall", minutes > SHORT_MINUTES && open >= SEGMENT_META_HEIGHT);
	fitBlockText(node, open, kind);
}

/** Give a block's text the whole lines its own height holds: the title clamped to
 *  them — never a line cut in half — and, in a narrow view wide enough for it, the
 *  time on a line of its own under the title. Re-run by the zoom, which changes the
 *  height without drawing the grid again. */
function fitBlockText(node: HTMLElement, height: number, kind: PlacedKind): void {
	if (kind !== "segment" && kind !== "compact") return;
	const line = Number(node.dataset.lamLine);
	if (!Number.isFinite(line) || line <= 0) return;
	const padding = Number(node.dataset.lamPad) || 0;
	if (kind === "segment") {
		// A block tall enough for its time and place gives that line up first.
		const reserve = node.classList.contains("is-tall") ? SEGMENT_LINE : 0;
		node.style.setProperty("--lam-clamp", String(blockLines(height, line, padding, reserve)));
		return;
	}
	const text = blockText(
		height,
		line,
		padding,
		{ start: node.dataset.lamTimeStart ?? "", range: node.dataset.lamTimeRange ?? "" },
		node.classList.contains("is-timed"),
	);
	node.style.setProperty("--lam-clamp", String(text.lines));
	const time = node.querySelector<HTMLElement>(".lam-cw-event-time");
	if (!time) return;
	time.setText(text.time);
	time.toggleClass("is-empty", text.time === "");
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

const EMPTY_TASKS: Map<string, TaskInstance[]> = new Map();

/** The same, for events: a panel filtered to the Tasks calendar has none. */
const EMPTY_EVENTS = new EventIndex([]);

export class LamPanelView extends LamViewBase {
	mode: ViewMode = "month";
	focus: string = todayYmd();
	/** The search icon and, while it is open, the field under the header. */
	private readonly search: HeaderSearch;
	/** The box under the header, so a search keystroke re-draws only that. */
	private bodyEl: HTMLElement | null = null;
	private detailEl: HTMLElement | null = null;
	private filter: { key: string; name: string } | null = null;
	private session: SessionCalendar | null = null;
	/** The filtered index for one window, rebuilt when the window or key changes. */
	private filterCache: { base: EventIndex; key: string; index: EventIndex } | null = null;
	/** The pending debounced save of the grids' zoom, so a pinch writes once. */
	private zoomSaveTimer: number | null = null;
	/** The narrow grid's zoom: how many days one pane width holds. `hourHeight`'s
	 *  sibling: one day is Day, anything wider is Week. */
	private narrowDays: number;
	/** The first day the narrow grid shows, once a pan has carried it off the start
	 *  its zoom gives it; `null` puts it back at that start. */
	private narrowFirst: string | null = null;
	/** Until when a click is still the two-finger zoom that preceded it. */
	private tapSuppressedUntil = 0;
	/** A finger is on the narrow grid, and a redraw it would find half-way through a
	 *  gesture waits for it — `heldRedraw` is the one it asked for meanwhile. */
	private holding = false;
	private heldRedraw = false;
	/** The room the narrow grid's hours have, which decides the lowest hour height. */
	private narrowRoom = 0;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf, host);
		this.narrowDays = keptDays(host.settings.weekSpan);
		this.search = new HeaderSearch(
			() => this.redraw(),
			() => this.refreshBody(),
		);
	}

	getViewType(): string {
		return VIEW_TYPE_LAM_PANEL;
	}

	getDisplayText(): string {
		return "Full calendar";
	}

	getIcon(): string {
		return "calendar-days";
	}

	/* ---------------- opened from a file, and what a reload restores ---------------- */

	getState(): Record<string, unknown> {
		return { ...super.getState(), mode: this.mode, focus: this.focus, zoom: this.narrowDays };
	}

	async setState(state: any, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		this.restoreState(state);
		const path = typeof state?.file === "string" ? state.file : null;
		if (!path) {
			if (this.contentEl.childElementCount > 0) this.redraw();
			return;
		}
		const sibling = this.siblingPanel();
		if (sibling) {
			// Detached once this state has settled, never while a leaf is being set up.
			const leaf = sibling.leaf;
			window.setTimeout(() => leaf.detach(), 0);
		}
		await this.openIcsFile(path);
	}

	/** Put the view, the day and the grid's zoom back from a leaf's saved state, when
	 *  they are sane. A pane saved without a zoom opens at its mode's own. */
	private restoreState(state: any): void {
		const mode = readViewMode(state?.mode);
		if (mode) this.mode = mode;
		if (typeof state?.focus === "string" && isValidYmd(state.focus)) this.focus = state.focus;
		this.narrowFirst = null;
		if (typeof state?.zoom === "number") this.narrowDays = clampVisibleDays(state.zoom);
		else this.narrowDays = tabDays(this.mode, this.host.settings.weekSpan, false);
	}

	/** Another full-calendar tab in this workspace, when there is one. */
	private siblingPanel(): LamPanelView | null {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM_PANEL)) {
			if (leaf !== this.leaf && leaf.view instanceof LamPanelView) return leaf.view;
		}
		return null;
	}

	async openIcsFile(path: string): Promise<void> {
		const target = resolveIcsTarget(
			path,
			this.host.settings.sources,
			ownFilePath(this.host.settings.ownCalendarFile),
		);
		if (target.kind === "none") return;
		if (target.kind === "own") {
			this.session = null;
			this.filter = { key: OWN_KEY, name: OWN_CALENDAR_NAME };
			this.filterCache = null;
			this.redraw();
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

	async onClose(): Promise<void> {
		this.filter = null;
		this.session = null;
		this.filterCache = null;
		this.search.reset();
		// A pinch that ended just as the panel closed still gets written.
		this.flushZoom();
		await super.onClose();
	}

	/* ---------------- shell ---------------- */

	/** Nothing redraws the grid under a finger: a gesture that outlives the draw it
	 *  began in would settle onto a window that is no longer on screen. */
	redraw(): void {
		if (this.holding) {
			this.heldRedraw = true;
			return;
		}
		super.redraw();
	}

	protected renderView(root: HTMLElement): void {
		this.renderHeader(root);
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
			case "day":
				// One grid for both on a narrow pane; a wide one keeps the plain two.
				if (this.narrow) this.renderCompactGrid(body);
				else this.renderTimeGrid(body, this.mode === "day" ? [this.focus] : this.weekDays(this.focus));
				break;
			case "agenda":
				this.renderAgenda(body);
				break;
		}
	}

	private refreshBody(): void {
		const body = this.bodyEl;
		if (!body || !body.isConnected) {
			this.redraw();
			return;
		}
		// Under a finger nothing is drawn again: `redraw` is where that is decided, and a
		// search keystroke goes through it too.
		if (this.holding) {
			this.heldRedraw = true;
			return;
		}
		// A search keystroke draws the body again around the same mode and day, so
		// what was scrolled stays scrolled.
		this.redrawKeepingScroll(body, true, () => this.renderBody(body));
		this.scheduleFit();
	}

	/** The days currently on screen — the window their events are expanded for. The
	 *  narrow grid draws a buffer either side of its visible span, and the server
	 *  events for those are what a pan moves onto, so all of it is asked for. */
	visibleRange(): { from: string; to: string } {
		if (this.panGrid()) return spanOf(windowDays(this.narrowStart(), this.narrowDays));
		return focusRange(this.mode, this.focus, this.host.settings.weekStart);
	}

	/** What decides the layout: the mode, the day, and which grid a pane that narrow
	 *  gets. A redraw that draws the same one again keeps its scroll. */
	protected layoutKey(): string {
		// The narrow day grid pans and zooms in place, so every redraw of it is the
		// same layout: the hours stay where they were scrolled, whatever the days did.
		if (this.panGrid()) return "pan";
		return `${this.mode} ${this.focus} ${this.narrow ? "narrow" : "wide"}`;
	}

	/** A month cell's marks use every whole row of free height below its day
	 *  number, which a big cell may give three or four of and a phone's cell one. */
	protected marksRows(cell: HTMLElement, rowHeight: number, rowGap: number): MarksRoom {
		return cellMarkRoom(cell, rowHeight, rowGap);
	}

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
		const active = this.activeTab();
		for (const mode of VIEW_MODES) {
			const on = active === mode;
			const button = clickable(modes, "div", "lam-mode", () => this.setMode(mode), MODE_LABELS[mode]);
			button.toggleClass("is-active", on);
			button.setAttribute("aria-pressed", String(on));
		}

		iconButton(actions, "plus", "New event", () => this.host.createEvent(this.newEventSeed()));
		iconButton(actions, todayIcon(), "Today", () => this.goToday());
		this.search.button(actions);
		calendarFilterButton(actions, this.host, this);
	}

	/** The pane menu's own item: the sidebar has the same month, one click away. */
	protected paneMenuExtras(menu: Menu): void {
		menu.addItem((item) =>
			item
				.setTitle("Open in sidebar")
				.setIcon("panel-right")
				.onClick(() => void this.host.openSidebar()),
		);
	}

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

	private newEventSeed(): { day: string; allDay: boolean; time?: string } {
		const day = this.focus;
		const shown = this.mode;
		if (shown === "week" || shown === "day") {
			const now = new Date();
			return { day, allDay: false, time: `${pad2(now.getHours())}:00` };
		}
		return { day, allDay: true };
	}

	private rangeNotes(range: HTMLElement): void {
		const { showWeekNumbers, showDayNumbers, weekStart } = this.host.settings;
		if (this.panGrid()) {
			// The notes follow what is really on screen: a whole week's number, or a
			// single day's place in the year.
			const days = this.narrowDaysShown();
			if (days.length === 7 && showWeekNumbers) {
				el(range, "span", "lam-heading-note", ` · W${weekNumber(days[0], weekStart)}`);
			}
			if (days.length === 1 && showDayNumbers) {
				el(range, "span", "lam-heading-note", ` · day ${dayOfYear(days[0])}`);
			}
			return;
		}
		const shown = this.mode;
		if (shown === "week" && showWeekNumbers) {
			el(range, "span", "lam-heading-note", ` · W${weekNumber(this.focus, weekStart)}`);
		}
		if (shown === "day" && showDayNumbers) {
			el(range, "span", "lam-heading-note", ` · day ${dayOfYear(this.focus)}`);
		}
	}

	private rangeLabel(): string {
		if (this.panGrid()) {
			const days = this.narrowDaysShown();
			return days.length === 1 ? longDayLabel(days[0]) : formatRange(days[0], days[days.length - 1]);
		}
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

	/** The tab on screen: in the narrow grid the zoom says which, pinched or tapped. */
	private activeTab(): ViewMode {
		return this.panGrid() ? tabFor(this.narrowDays) : this.mode;
	}

	private setMode(mode: ViewMode): void {
		const lit = this.activeTab() === mode;
		const days = isPanMode(mode) ? tabDays(mode, this.host.settings.weekSpan, lit) : this.narrowDays;
		if (lit && (!this.panGrid() || days === this.narrowDays)) return;
		this.mode = mode;
		this.narrowFirst = null;
		if (lit) this.rememberNarrowDays(days);
		else this.narrowDays = days;
		this.redraw();
	}

	/** `‹ ›`: one unit either way — in the narrow grid, the days across it. */
	private step(delta: number): void {
		if (this.panGrid()) {
			// The days across it, and the focus day with them, so that `+` and Today keep
			// their bearings on what is on screen.
			this.narrowFirst = addDays(this.narrowStart(), delta * this.narrowDays);
			this.focus = addDays(this.focus, delta * this.narrowDays);
			this.redraw();
			return;
		}
		this.focus = stepFocus(this.focus, this.mode, delta);
		this.redraw();
	}

	/** The only thing that goes back to today. */
	protected goToday(): void {
		this.narrowFirst = null;
		this.focus = todayYmd();
		this.redraw();
	}

	/** The range label: "Go to date", keeping the view we are in. */
	private goToDate(): void {
		new GoToDateModal(this.app, this.focus, (day) => {
			this.focus = day;
			this.narrowFirst = null;
			this.redraw();
		}).open();
	}

	private weekDays(day: string): string[] {
		return weekDays(day, this.host.settings.weekStart);
	}

	/* ---------------- the narrow grid's zoom and where it starts ---------------- */

	/** True when this pane draws the one narrow day grid: Week or Day. */
	private panGrid(): boolean {
		return this.narrow && isPanMode(this.mode);
	}

	/** The first day that grid shows: its own once panned, else the focus
	 *  day — or the week's first day, when a whole week fits. */
	private narrowStart(): string {
		if (this.narrowFirst) return this.narrowFirst;
		if (this.narrowDays === VISIBLE_DAYS_MAX) return startOfWeek(this.focus, this.host.settings.weekStart);
		return this.focus;
	}

	/** The days it really draws: its zoom, from where it starts. */
	private narrowDaysShown(): string[] {
		return shownDays(this.narrowStart(), this.narrowDays);
	}

	/** Keep the zoom the narrow grid settled on, as `hourHeight` is kept. One day is
	 *  Day, not a zoom of Week's, so it is not remembered. */
	private rememberNarrowDays(days: number): void {
		const next = clampVisibleDays(days);
		this.narrowDays = next;
		if (next === 1 || this.host.settings.weekSpan === next) return;
		this.host.settings.weekSpan = next;
		this.scheduleSave();
	}

	/* ---------------- data ---------------- */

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
						: sessionEvents(this.session, range.from, range.to, this.host.settings.titleRules);
				index = new EventIndex(events);
				this.filterCache = { base, key: filter.key, index };
			}
		}
		return filterEvents(index, this.search.query, (event) => this.host.eventState(event));
	}

	private taskIndex(): Map<string, TaskInstance[]> {
		if (this.filter && this.filter.key !== TASKS_KEY) return EMPTY_TASKS;
		return filterTasks(this.host.getTaskIndex(), this.search.query, todayYmd());
	}

	/** The same index for the grids: a late task is drawn on its own date, never
	 *  carried onto today — that copy belongs to the lists. */
	private gridIndex(): Map<string, TaskInstance[]> {
		return gridTasks(this.taskIndex());
	}

	/** True when `event` belongs to the calendar a temporary filter names. */
	private inFilter(event: CalendarEvent, key: string): boolean {
		return key === OWN_KEY ? event.source === "own" : event.calendarPath === key;
	}

	/* ---------------- month: one month at a time ---------------- */

	private renderMonth(body: HTMLElement): void {
		const month = monthKey(this.focus);
		const events = this.eventIndex();
		const tasks = this.gridIndex();
		const weekStart = this.host.settings.weekStart;
		const weekColumn = this.host.settings.showWeekNumbers;

		const box = this.narrow ? el(body, "div", "lam-month-scroll") : body;

		const wrap = el(box, "div", weekColumn ? "lam-month lam-has-weeks" : "lam-month");
		const weekdays = el(wrap, "div", "lam-weekday-row");
		if (weekColumn) el(weekdays, "div", "lam-weekday lam-week-head", "W");
		for (const label of weekdayHeaders(weekStart)) {
			el(weekdays, "div", "lam-weekday", label);
		}

		const grid = el(wrap, "div", this.narrow ? "lam-month-grid is-fixed-rows" : "lam-month-grid");
		// A swipe over the cells is Lam's, not Obsidian's: the grid steps a month, and
		// swiping the headings or the agenda below still opens the drawers.
		ignoreSwipe(grid);
		const days = monthGrid(month, weekStart);
		days.forEach((day, index) => {
			// One cell per week, opening its row: the number is the row's, so only the
			// first day of each week draws it.
			if (weekColumn && index % 7 === 0) weekNumberCell(grid, weekNumber(day, weekStart));
			this.renderMonthCell(grid, day, month, events, tasks);
		});

		const detail = el(box, "div", "lam-day-detail");
		this.detailEl = detail;
		this.fillDetail();

		// A left/right swipe is the phone's ‹ ›: one month either way.
		attachSwipe(grid, (delta) => this.step(delta));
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
		cell.toggleClass("is-ahead", day > todayYmd() && monthKey(day) === month);
		cell.toggleClass("is-selected", day === this.focus);

		const head = el(cell, "div", "lam-cell-head");
		el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

		const slice = daySlice(day, events, tasks);
		let consumePress = (): boolean => false;
		cell.addEventListener("click", () => {
			if (consumePress()) return;
			this.selectDay(day);
		});
		consumePress = watchLongPress(cell, () => this.host.createEvent({ day, allDay: true }));

		if (this.narrow) {
			// A phone's cell is limited only by what fits: every mark is built, the
			// fit pass keeps the ones its 72px hold, and the corner counts the rest.
			// "Markers per day" caps the sidebar, not this grid.
			renderDayMarks(cell, [...slice.allDay, ...slice.timed], slice.tasks, this.tasksColor(), {
				done: (event) => this.host.isEventDone(event),
				cap: slice.allDay.length + slice.timed.length + slice.tasks.length,
				icons: true,
				count: true,
			});
			return;
		}

		// Wide cells show what the day holds; "+N more" opens the agenda below.
		const list = el(cell, "div", "lam-cell-items");
		renderDayChips(this.host, list, slice, MONTH_CHIPS, () => this.selectDay(day));
	}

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
		// The agenda below took its share of the height, so the cells' own may have
		// changed: their marks are fitted again on the next frame.
		this.scheduleFit();
	}

	/** The focus day's agenda, under the month grid. */
	private fillDetail(): void {
		const detail = this.detailEl;
		if (!detail) return;
		detail.empty();
		renderDayRows(
			this.host,
			detail,
			this.focus,
			this.eventIndex(),
			this.taskIndex(),
			true,
			undefined,
			false,
			true,
			this.rowFilter(),
		);
	}

	/* ---------------- year: all twelve months at once ---------------- */

	private renderYear(body: HTMLElement): void {
		const events = this.eventIndex();
		const tasks = this.gridIndex();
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
		let shown = 0;
		for (const event of [...slice.allDay, ...slice.timed]) {
			if (shown >= SMALL_MARK_SLOTS) break;
			const dot = el(dots, "span", "lam-mini-dot");
			dot.style.backgroundColor = event.color;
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
		const tasks = this.gridIndex();
		const hourHeight = this.hourHeight();
		this.applyHourHeight(hourHeight);

		const wrap = el(body, "div", "lam-tg");
		const scroll = el(wrap, "div", "lam-tg-scroll");
		const inner = el(scroll, "div", "lam-tg-inner");

		// The day headers and the all-day strip pin together at the top of the scrolled
		// box: the hours slide under both of them.
		const pin = el(inner, "div", "lam-tg-pin");

		// Row 1: day headers. The row sticks to the top; the corner pins left.
		const header = el(pin, "div", "lam-tg-header");
		el(header, "div", "lam-tg-corner").setAttribute("aria-hidden", "true");
		const heads = el(header, "div", "lam-tg-heads");
		for (const day of days) {
			const head = el(heads, "div", "lam-tg-head");
			const dayClass = dayNumberClass(day === todayYmd(), day === this.focus);
			if (dayClass) head.addClass(dayClass);
			el(head, "span", "lam-wd", dayLabel(day).slice(0, 3));
			el(head, "span", "lam-dn", String(Number(day.slice(8, 10))));
		}

		// Row 2: all-day events and tasks, one cell per day.
		const strip = el(pin, "div", "lam-tg-strip");
		el(strip, "div", "lam-tg-strip-corner").setAttribute("aria-hidden", "true");
		const strips = el(strip, "div", "lam-tg-strips");
		for (const day of days) {
			const cell = el(strips, "div", "lam-strip-col");
			this.renderStrip(cell, day, events, tasks);
		}

		// Row 3: the hours. The gutter pins left while the days scroll sideways.
		const grid = el(inner, "div", "lam-tg-grid");
		// Sideways swipes on the hours scroll the columns; they do not open a drawer.
		ignoreSwipe(grid);
		const gutter = el(grid, "div", "lam-tg-hours");
		for (let hour = 0; hour < 24; hour++) hourLabel(gutter, "lam-hour", hour);

		const cols = el(grid, "div", "lam-tg-cols");
		for (const day of days) {
			const column = el(cols, "div", "lam-tg-col");
			column.toggleClass("is-today", day === todayYmd());
			column.toggleClass("is-ahead", day > todayYmd());
			for (let hour = 0; hour < 24; hour++) {
				const line = el(column, "div", "lam-hour-line");
				line.addEventListener("click", () =>
					this.host.createEvent({ day, allDay: false, time: `${pad2(hour)}:00` }),
				);
			}
			for (const segment of layoutDay(this.timedBlocks(day, events, tasks), day)) {
				this.renderSegment(column, segment);
			}
			if (day === todayYmd()) this.renderNowLine(column);
		}

		this.attachZoom(scroll, grid);

		// Open on the current hour — or on 08:00 when today is not on screen — unless
		// this draw is the same week drawn again, which stays where it was scrolled to.
		// The pinned header AND strip are taken out of the offset, so the hour it aims
		// at is not hidden under them.
		const hour = days.includes(todayYmd()) ? new Date().getHours() : 8;
		const kept = this.keptScroll(TG_SCROLL_KEY);
		window.requestAnimationFrame(() => {
			if (!scroll.isConnected) return;
			const top = grid.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
			scroll.scrollTop = kept ?? gridScrollTop(top, hour, hourHeight, pin.offsetHeight);
		});
	}

	/** The hour height in use. A narrow grid admits a lower one, so that a phone may
	 *  zoom right out and still see all 24 hours in the room it has. */
	private hourHeight(): number {
		return clampHourHeight(this.host.settings.hourHeight, this.narrow ? this.minHourHeight() : HOUR_HEIGHT_MIN);
	}

	/** The lowest hour height this pane admits. */
	private minHourHeight(): number {
		return minHourHeight(this.narrowRoom);
	}

	/** Write the hour height onto the view root, which the two grids read. */
	private applyHourHeight(hourHeight: number): void {
		this.contentEl.style.setProperty("--lam-hour-h", `${hourHeight}px`);
	}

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

	private zoomAt(scroll: HTMLElement, grid: HTMLElement, clientY: number, factor: number): void {
		const from = this.hourHeight();
		const to = zoomedHourHeight(from, factor, this.narrow ? this.minHourHeight() : HOUR_HEIGHT_MIN);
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

	private saveHourHeight(hourHeight: number): void {
		this.host.settings.hourHeight = hourHeight;
		this.scheduleSave();
	}

	/** Write this zoom once the gesture has settled — one write for a whole pinch. */
	private scheduleSave(): void {
		if (this.zoomSaveTimer !== null) window.clearTimeout(this.zoomSaveTimer);
		this.zoomSaveTimer = window.setTimeout(() => {
			this.zoomSaveTimer = null;
			void this.host.saveSettings();
		}, ZOOM_SAVE_DELAY_MS);
	}

	/** Write a pending zoom now — the panel closed before the delay elapsed. */
	private flushZoom(): void {
		if (this.zoomSaveTimer === null) return;
		window.clearTimeout(this.zoomSaveTimer);
		this.zoomSaveTimer = null;
		void this.host.saveSettings();
	}

	/** One day's all-day strip: its chips, and — in a column with no room for them
	 *  all — a `+N` that opens the day. */
	private renderStrip(
		column: HTMLElement,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
		options: StripOptions = {},
	): void {
		const slice = daySlice(day, events, tasks);
		// What the strip draws, in its own order: the day's all-day events, then its
		// untimed tasks. A narrow 3-day column draws only the first few (`limit`) and
		// counts the rest in a `+N` that opens the day.
		const allDay = slice.allDay;
		const untimed = slice.tasks.filter((instance) => !instance.task.time);
		const rows = allDay.length + untimed.length;
		const limit = Math.max(0, options.limit ?? rows);
		const shownEvents = allDay.slice(0, limit);
		const shownTasks = untimed.slice(0, Math.max(0, limit - shownEvents.length));
		for (const event of shownEvents) {
			const chip = clickable(column, "div", "lam-chip lam-strip-chip", (evt) => {
				evt.stopPropagation();
				showEventModal(this.host, event);
			});
			watchEventLongPress(this.host, chip, event);
			chip.style.setProperty("--lam-cal-color", event.color);
			if (event.icon) el(chip, "span", "lam-icon", event.icon);
			el(chip, "span", "lam-chip-title", event.title);
			chip.toggleClass("is-done", this.host.isEventDone(event));
		}
		const color = this.tasksColor();
		for (const instance of shownTasks) {
			const row = el(column, "div", "lam-strip-task lam-strip-chip");
			row.style.setProperty("--lam-cal-color", color);
			row.toggleClass("is-future", instance.future);
			row.toggleClass("is-overdue", instance.overdue);
			const box = el(row, "span", "lam-strip-check");
			const input = taskCheckbox(box, instance.task.statusSymbol, instance.task.statusType);
			input.setAttribute(
				"aria-label",
				instance.future ? `Finish ${instance.date}` : "Toggle task",
			);
			const consumePress = watchTaskStatusMenu(this.host, row, instance);
			input.addEventListener("click", (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				input.checked = checkboxLook(instance.task.statusType).checked;
				// The click that ends a long press already opened the menu.
				if (consumePress()) return;
				input.disabled = true;
				if (instance.future) void this.host.toggleTaskOn(instance.task, instance.date);
				else void this.host.toggleTask(instance.task);
			});
			if (instance.task.icon) el(row, "span", "lam-icon", instance.task.icon);
			const title = el(row, "span", "lam-strip-task-title", instance.task.text);
			title.addEventListener("click", (evt) => {
				evt.stopPropagation();
				if (consumePress()) return;
				void this.host.openTask(instance.task);
			});
		}
		const hidden = rows - shownEvents.length - shownTasks.length;
		if (hidden <= 0) return;
		// `+N` is a control of its own: a chip that opens the day, readable at the
		// strip's width, never a label over a mark.
		const more = clickable(column, "div", "lam-chip lam-strip-chip lam-strip-more", () =>
			this.openDay(day),
		);
		el(more, "span", "lam-chip-title", `+${hidden}`);
		more.title = `${hidden} more on ${longDayLabel(day)} — open the day`;
		more.setAttribute("aria-label", `${hidden} more on ${longDayLabel(day)}. Open the day.`);
	}

	private tasksColor(): string {
		return tasksColor(this.host.settings.calendars);
	}

	/** Everything the time grid places: the day's timed events, and its timed
	 *  tasks as the events they are drawn as. */
	private timedBlocks(day: string, events: EventIndex, tasks: Map<string, TaskInstance[]>): CalendarEvent[] {
		const slice = daySlice(day, events, tasks);
		const color = this.tasksColor();
		const blocks = [...slice.timed];
		for (const instance of slice.tasks) {
			const block = taskEvent(instance, color);
			if (block) blocks.push(block);
		}
		// Yesterday's task that runs past midnight has its last part here, as an event does.
		for (const instance of tasks.get(addDays(day, -1)) ?? []) {
			const block = taskEvent(instance, color);
			if (block && block.end > `${day}T00:00`) blocks.push(block);
		}
		return blocks;
	}

	private renderSegment(column: HTMLElement, segment: PlacedSegment): void {
		const instance = segment.event.task;
		const minutes = Math.max(1, segment.end - segment.start);
		// A long press on a timed task opens its status menu, and the click that ends
		// that press is the press, not a tap: it must not also open the note.
		let consume = (): boolean => false;
		const block = clickable(column, "div", instance ? "lam-segment lam-segment-task" : "lam-segment", (evt) => {
			evt.stopPropagation();
			if (consume()) return;
			if (instance) void this.host.openTask(instance.task);
			else showEventModal(this.host, segment.event);
		});
		if (instance) consume = watchTaskStatusMenu(this.host, block, instance);
		else watchEventLongPress(this.host, block, segment.event);
		block.style.setProperty("--lam-cal-color", instance ? this.tasksColor() : segment.event.color);
		block.dataset.lamLine = String(SEGMENT_LINE);
		block.dataset.lamPad = String(SEGMENT_PAD);
		block.dataset.lamClear = String(segment.clear);
		// Its place and size come from `placeBlock`, so a zoom can re-run the very
		// same sum on this block without re-rendering the grid.
		placeBlock(block, segment.start, minutes, this.hourHeight(), "segment");
		// The cascade's own place: an overlap indents a step and keeps the rest, so
		// the block beneath keeps its left edge and stays on top of nothing.
		placeAcross(block, segment);
		block.style.zIndex = String(BLOCK_Z + Math.min(segment.z, BLOCK_Z_MAX));
		block.toggleClass("is-short", minutes <= SHORT_MINUTES);
		block.toggleClass("is-done", instance ? isDone(instance.task) : this.host.isEventDone(segment.event));

		// The title wraps from the block's top edge, the emoji inline before it.
		const head = el(block, "div", "lam-segment-head");
		if (segment.event.icon) el(head, "span", "lam-icon", segment.event.icon);
		el(head, "span", "lam-segment-title", segment.event.title);
		if (minutes > SHORT_MINUTES) {
			const meta = eventTimeMeta(segment.event);
			el(block, "span", "lam-segment-meta", segment.continuesBefore ? `↦ ${meta}` : meta);
		}
		block.title = instance ? instance.task.text : eventTooltip(segment.event);
	}

	/* ---------------- the narrow grid: N days across, panned and pinched ---------------- */

	private renderCompactGrid(body: HTMLElement): void {
		const visibleDays = this.narrowDays;
		const buffer = panBuffer(visibleDays);
		const days = windowDays(this.narrowStart(), visibleDays);
		const events = this.eventIndex();
		const tasks = this.gridIndex();
		// Three days across (or fewer) is wide enough to write a block's time under its
		// title, and to draw the strip as chips; a seventh of a phone draws marks.
		const timeLine = visibleDays <= TIME_LINE_DAYS;

		const wrap = el(body, "div", "lam-cw");
		// The whole grid — the pinned rows included — takes its sideways travel itself:
		// it pans the days, and never opens Obsidian's side drawer.
		ignoreSwipe(wrap);
		const scroll = el(wrap, "div", "lam-cw-scroll");
		// The room the hours have is what the lowest hour height has to fit 24 into, and
		// the box can be measured now that it is here.
		this.narrowRoom = scroll.clientHeight || this.narrowRoom;
		const hourHeight = this.hourHeight();
		this.applyHourHeight(hourHeight);
		const inner = el(scroll, "div", "lam-cw-inner");
		// The window drawn, the days of it across the box, and which of its days is at
		// the left edge — all three of its rows read the same three numbers.
		inner.style.setProperty("--lam-cw-window", String(days.length));
		inner.style.setProperty("--lam-cw-visible", String(visibleDays));
		inner.style.setProperty("--lam-cw-shift", String(buffer));

		// The header and the all-day strip are pinned together, so neither scrolls away
		// above the hours: both rows live in one sticky box, over the days they head.
		const pin = el(inner, "div", "lam-cw-pin");

		// Row 1: weekday + day number, sticky above the scrolling hours.
		const head = el(pin, "div", "lam-cw-head");
		el(head, "div", "lam-cw-corner").setAttribute("aria-hidden", "true");
		const heads = el(el(head, "div", "lam-cw-track"), "div", "lam-cw-run");
		for (const day of days) {
			const cell = clickable(heads, "div", "lam-cw-day", () => this.openDay(day));
			const dayClass = dayNumberClass(day === todayYmd(), day === this.focus);
			if (dayClass) cell.addClass(dayClass);
			cell.title = longDayLabel(day);
			cell.setAttribute("aria-label", `${longDayLabel(day)} — open the day`);
			el(cell, "span", "lam-cw-wd", dayLabel(day).slice(0, 3));
			el(cell, "span", "lam-cw-dn", String(Number(day.slice(8, 10))));
		}

		// Row 2: the all-day strip, in the same columns.
		const strip = el(pin, "div", "lam-cw-strip");
		el(strip, "div", "lam-cw-strip-corner").setAttribute("aria-hidden", "true");
		const strips = el(el(strip, "div", "lam-cw-track"), "div", "lam-cw-run");
		for (const day of days) this.renderStripCell(strips, day, events, tasks, visibleDays);

		// Row 3: the hours, one gutter of labels beside one column per day.
		const grid = el(inner, "div", "lam-cw-grid");
		const gutter = el(grid, "div", "lam-cw-hours");
		for (let hour = 0; hour < 24; hour++) hourLabel(gutter, "lam-cw-hour", hour);
		const track = el(grid, "div", "lam-cw-track");
		const cols = el(track, "div", "lam-cw-run");
		for (const day of days) {
			const column = el(cols, "div", "lam-cw-col");
			column.toggleClass("is-today", day === todayYmd());
			column.toggleClass("is-ahead", day > todayYmd());
			for (let hour = 0; hour < 24; hour++) {
				// The same "new event here" target as the wide grid: an empty hour is
				// a plain div, so 24 of them add no tab stops and carry no theme skin.
				const line = el(column, "div", "lam-cw-hourline");
				line.addEventListener("click", () =>
					this.host.createEvent({ day, allDay: false, time: `${pad2(hour)}:00` }),
				);
			}
			this.renderCompactDay(column, day, events, tasks, timeLine);
			if (day === todayYmd()) this.renderNowLine(column);
		}

		// One finger pans these days; two zoom the hours, or their width.
		attachNarrowGrid({
			scroll,
			inner,
			track,
			visibleDays,
			minHourHeight: () => this.minHourHeight(),
			zoomHours: (clientY, factor) => this.zoomAt(scroll, grid, clientY, factor),
			onSettle: (moved, across) => this.settleNarrow(moved, across),
			onHold: (held) => this.holdRedraw(held),
			onRoom: (height) => {
				this.narrowRoom = height;
			},
		});

		// Open on the current hour — or on 08:00 when today is not on screen — unless
		// this draw is the same window drawn again, which stays where it was scrolled
		// to. What counts is the span really in view, not the buffer either side of it.
		// Both pinned rows — the weekday header and the strip under it — are taken out
		// of the offset, so the hour it aims at is not hidden under them.
		const hour = this.narrowDaysShown().includes(todayYmd()) ? new Date().getHours() : 8;
		const kept = this.keptScroll(CW_SCROLL_KEY);
		window.requestAnimationFrame(() => {
			if (!scroll.isConnected) return;
			const top = grid.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
			scroll.scrollTop = kept ?? gridScrollTop(top, hour, hourHeight, pin.offsetHeight);
		});
	}

	/** One day of the all-day strip: chips with their tick boxes when the column has
	 *  the width to read them, and marks with their count when it is a seventh of a
	 *  phone — the same call the month and the wide grid make. */
	private renderStripCell(
		column: HTMLElement,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
		visibleDays: number,
	): void {
		if (visibleDays <= TIME_LINE_DAYS) {
			// Day, and up to three days: the full strip — chips and tasks with their
			// ticks. A multi-day column draws three rows of them and counts the rest.
			this.renderStrip(
				el(column, "div", "lam-cw-strip-cell lam-strip-col"),
				day,
				events,
				tasks,
				visibleDays === 1 ? {} : { limit: STRIP_CHIP_ROWS },
			);
			return;
		}
		const cell = clickable(column, "div", "lam-cw-strip-cell", () => this.openDay(day));
		cell.title = `${longDayLabel(day)} — open the day`;
		cell.setAttribute("aria-label", `${longDayLabel(day)} — open the day`);
		const slice = daySlice(day, events, tasks);
		// A timed task is a block in the hours below, so it is not marked here too.
		renderDayMarks(cell, slice.allDay, slice.tasks.filter((task) => !taskEvent(task)), this.tasksColor(), {
			done: (event) => this.host.isEventDone(event),
			cap: SMALL_MARK_SLOTS,
			icons: true,
			count: true,
		});
	}

	/** The narrow grid settled: `days` further along, and — after a pinched day
	 *  width — how many days it now holds. Both the drawn window and its offset move
	 *  by the same whole days, so the rebuild shows the very same picture: the day
	 *  that was at the left edge still is, with the hours where they were scrolled.
	 */
	private settleNarrow(days: number, across: number | null): void {
		const moved = Number.isFinite(days) ? Math.round(days) : 0;
		const visible = across === null ? this.narrowDays : clampVisibleDays(across);
		if (moved === 0 && visible === this.narrowDays) return;
		const start = this.narrowStart();
		if (visible !== this.narrowDays) this.rememberNarrowDays(visible);
		// The window and its own offset move by the same whole days (`recentre`), which
		// is what puts the day that was at the left edge back at it.
		this.narrowFirst = recentre(start, moved, visible).first;
		// The new window is what the server's events are expanded for, and the range
		// label follows the days that settled. The layout key of this grid does not
		// change, so the hours stay where they were scrolled to.
		this.host.ensureRange(this.visibleRange());
		this.redraw();
	}

	/** A finger is on the narrow grid: a redraw now would pull the days out from
	 *  under it, so it waits for the lift. */
	private holdRedraw(held: boolean): void {
		this.holding = held;
		if (held || !this.heldRedraw) return;
		this.heldRedraw = false;
		this.redraw();
	}

	private renderCompactDay(
		column: HTMLElement,
		day: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
		timeLine: boolean,
	): void {
		// A narrow column draws the cascade too, but a start slot it cannot hold
		// keeps two blocks and counts the rest in a `+N` rather than squeezing them.
		const placed = layoutDay(this.timedBlocks(day, events, tasks), day, {
			slotLimit: NARROW_SLOT_LIMIT,
		});
		if (placed.length === 0) return;

		const groups = new Map<number, PlacedSegment[]>();
		for (const segment of placed) {
			const bucket = groups.get(segment.group);
			if (bucket) bucket.push(segment);
			else groups.set(segment.group, [segment]);
		}

		for (const members of groups.values()) {
			const drawn = members.filter((segment) => !segment.hidden);
			for (const segment of drawn) this.renderCompactBlock(column, segment, timeLine);
			if (drawn.length < members.length) this.renderCompactMore(column, day, members, drawn);
		}
	}

	private renderCompactBlock(column: HTMLElement, segment: PlacedSegment, timeLine: boolean): void {
		const instance = segment.event.task;
		const minutes = Math.max(1, segment.end - segment.start);
		let consume = (): boolean => false;
		const block = clickable(column, "div", instance ? "lam-cw-event lam-cw-task" : "lam-cw-event", (evt) => {
			evt.stopPropagation();
			if (consume()) return;
			if (instance) void this.host.openTask(instance.task);
			else showEventModal(this.host, segment.event);
		});
		if (instance) consume = watchTaskStatusMenu(this.host, block, instance);
		else watchEventLongPress(this.host, block, segment.event);
		block.style.setProperty("--lam-cal-color", instance ? this.tasksColor() : segment.event.color);
		block.title = instance ? instance.task.text : eventTooltip(segment.event);
		block.toggleClass("is-done", instance ? isDone(instance.task) : this.host.isEventDone(segment.event));

		// From the block's top edge: the emoji inline, the title wrapping under it, and
		// the time on a line of its own when the height has one to give.
		const head = el(block, "div", "lam-cw-event-head");
		if (segment.event.icon) el(head, "span", "lam-icon", segment.event.icon);
		el(head, "span", "lam-cw-event-title", segment.event.title);
		el(block, "span", "lam-cw-event-time");

		// Its own line box and the times it may write: `placeBlock` reads both, here
		// and again on a zoom, and fills the line in when there is room for it.
		block.dataset.lamLine = String(COMPACT_LINE);
		block.dataset.lamPad = String(COMPACT_PAD);
		block.dataset.lamClear = String(segment.clear);
		block.toggleClass("is-timed", timeLine);
		const range = blockTimeRange(segment.event);
		const mark = segment.continuesBefore ? "↦ " : "";
		block.dataset.lamTimeStart = `${mark}${formatTime(segment.event.start)}`;
		// Half of a column with more than one day across has no room for a range, so
		// its start stands alone — and a zoom that widens the days widens it too.
		const cramped = this.narrowDays > 1 && segment.width <= HALF_COLUMN;
		block.dataset.lamTimeRange = range === "" || cramped ? "" : `${mark}${range}`;
		placeBlock(block, segment.start, minutes, this.hourHeight(), "compact");
		// The cascade's own place, over the blocks a `+N` counts.
		placeAcross(block, segment);
		block.style.zIndex = String(BLOCK_Z + Math.min(segment.z, BLOCK_Z_MAX));
	}

	/** The `+N` a narrow column's start slot counts what it could not draw in: a chip
	 *  of its own, across the whole column, that opens the day. */
	private renderCompactMore(
		column: HTMLElement,
		day: string,
		members: PlacedSegment[],
		drawn: PlacedSegment[],
	): void {
		const hourHeight = this.hourHeight();
		// As many minutes as the chip's own height, so it is placed and zoomed like a
		// block while staying one readable line tall.
		const chipMinutes = Math.max(1, Math.ceil((COMPACT_MORE_HEIGHT / hourHeight) * 60));
		const start = members.reduce((min, item) => Math.min(min, item.start), members[0].start);
		const top = moreChipTop(start, drawn.map((item) => item.end), chipMinutes);
		const more = clickable(column, "div", "lam-cw-more", (evt) => {
			evt.stopPropagation();
			this.openDay(day);
		});
		placeBlock(more, top, chipMinutes, hourHeight, "more");
		more.style.left = "0";
		more.style.width = "100%";
		more.style.zIndex = String(MORE_Z);
		const count = members.length - drawn.length;
		el(more, "span", "lam-cw-more-text", `+${count}`);
		more.title = `${count} more on ${longDayLabel(day)} — open the day`;
		more.setAttribute("aria-label", `${count} more on ${longDayLabel(day)}. Open the day.`);
	}

	/** The red "now" line, on today's column only. */
	private renderNowLine(column: HTMLElement): void {
		el(column, "div", "lam-now").setAttribute("aria-hidden", "true");
		this.placeNow(column);
	}

	/** Put today's line, and the edge of its shading, at the current minute. */
	private placeNow(column: HTMLElement): void {
		const now = new Date();
		const minutes = now.getHours() * 60 + now.getMinutes();
		column.style.setProperty("--lam-now-at", `${(minutes / 1440) * 100}%`);
		const line = column.querySelector<HTMLElement>(":scope > .lam-now");
		if (line) placeBlock(line, minutes, 0, this.hourHeight(), "now");
	}

	protected moveNow(): void {
		const column = this.contentEl.querySelector<HTMLElement>(".lam-tg-col.is-today, .lam-cw-col.is-today");
		if (column) this.placeNow(column);
	}

	/* ---------------- agenda ---------------- */

	private renderAgenda(body: HTMLElement): void {
		const filter = this.rowFilter();
		const events = this.eventIndex();
		const tasks = listTasks(this.host, this.taskIndex(), filter);
		const list = el(body, "div", "lam-scroll lam-agenda");
		const days: string[] = [];
		for (let i = 0; i < 30; i++) {
			const day = addDays(this.focus, i);
			if (dayHasRows(this.host, day, events, tasks, filter)) days.push(day);
		}
		if (days.length === 0) {
			el(list, "div", "lam-empty", "Nothing scheduled in these 30 days.");
			return;
		}

		// The High priority section, at the top — and only when this list starts
		// at today. Whatever it draws is left out of today's rows below.
		const skip =
			this.focus === todayYmd() && filter.when !== "overdue"
				? renderHighPrioritySection(this.host, list, this.search.query)
				: undefined;

		let shownWeek = -1;
		for (const day of days) {
			const group = el(list, "div", "lam-agenda-day");
			group.toggleClass("is-today", day === todayYmd());
			const week = weekNumber(day, this.host.settings.weekStart);
			const firstShownWeek = week !== shownWeek;
			shownWeek = week;
			renderDayRows(this.host, group, day, events, tasks, true, skip, true, firstShownWeek, filter);
		}
	}

	/* ---------------- navigation into a month or a day ---------------- */

	private openMonth(ym: string): void {
		this.mode = "month";
		this.narrowFirst = null;
		if (monthKey(this.focus) !== ym) this.focus = firstOfMonth(ym);
		this.redraw();
	}

	/** Year → Day, for the day that was tapped. */
	private openDay(day: string): void {
		this.mode = "day";
		this.focus = day;
		this.narrowFirst = null;
		// Tapping a day is asking for that day: one day across.
		this.rememberNarrowDays(1);
		this.redraw();
	}

	/** Show one day where it belongs: the month that holds it, that day selected. */
	showDay(day: string): void {
		if (this.mode === "year" || this.mode === "agenda") this.mode = "month";
		this.focus = day;
		this.narrowFirst = null;
		this.redraw();
	}
}
