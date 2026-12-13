/**
 * Shared pieces of Làm's two views, plus the `lam` code block.
 *
 * Làm shows the same calendar twice: a compact month + agenda in the right
 * sidebar (`sidebar.ts`) and a full calendar in a main-area tab (`panel.ts`).
 * Both draw from ONE data layer: the plugin parses the `.ics` files in the
 * calendar folder once per file change, keeps any optional CalDAV server's
 * occurrences cached, and builds one task index (`getEventIndex` /
 * `getTaskIndex`), so the two views can never disagree about what a day holds,
 * and no file is read twice on their behalf. A view also tells the plugin which
 * days are on screen (`ensureRange`), which is how a fetch window is chosen —
 * and is a no-op when no server is configured.
 *
 * Everything here is DOM-level sharing on top of that: the row/chip renderers,
 * the event-details modal, and the base ItemView that decides "narrow" by
 * measuring the container rather than by detecting a device.
 *
 * Read-only: the only writes are task checkbox toggles, which go back into the
 * original line (see `main.ts`). Events are never edited, the `.ics` files are
 * only ever read, and a server is only ever read from.
 */

import { ItemView, Modal, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import {
	dayLabel,
	formatTime,
	isValidYmd,
	longDayLabel,
	monthName,
	todayYmd,
} from "./dates";
import { EventIndex, daySlice, type DaySlice } from "./model";
import { isDone } from "./tasks";
import type { CalendarEvent, LamData, TaskInstance, VaultTask } from "./types";

/** The right-sidebar view: one compact month plus that day's agenda. */
export const VIEW_TYPE_LAM = "lam-view";
/** The full calendar, opened as a tab in the main workspace area. */
export const VIEW_TYPE_LAM_PANEL = "lam-panel";

/** Height of one hour row in the Week/Day grid; must match `--lam-hour-h`. */
export const HOUR_HEIGHT = 44;
/** Container width below which the compact layouts are used. */
export const NARROW_WIDTH = 560;

/** What the views and the code block need from the plugin. */
export interface LamHost {
	/** Obsidian's app handle — what a modal needs to open itself. */
	app: App;
	settings: LamData;
	getTasks(): VaultTask[];
	/** Every event overlapping a window, indexed by day — built once for all views. */
	getEventIndex(range: { from: string; to: string }): EventIndex;
	/** The one task index (real lines, 🔁 projections, overdue pulls). */
	getTaskIndex(): Map<string, TaskInstance[]>;
	/** Re-read the calendar files — and any CalDAV server — now (the reload button). */
	refreshCalendars(): Promise<void>;
	/**
	 * Tell the plugin which days are on screen, so optional server calendars are
	 * fetched to cover them (and never fetched when no server is configured).
	 */
	ensureRange(range: { from: string; to: string }): void;
	/** True when the last server fetch failed and the cache is what is shown. */
	isOffline(): boolean;
	/** `last synced HH:MM`, or "" before the first successful server fetch. */
	lastSyncLabel(): string;
	toggleTask(task: VaultTask): Promise<void>;
	openTask(task: VaultTask): Promise<void>;
	/** Reveal the full calendar panel, reusing its tab when it is open. */
	openPanel(): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

export function el<K extends keyof HTMLElementTagNameMap>(
	parent: HTMLElement,
	tag: K,
	cls?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = parent.createEl(tag);
	if (cls) node.className = cls;
	if (text !== undefined) node.setText(text);
	return node;
}

/**
 * A clickable element that is NOT a `<button>`.
 *
 * Themes style bare buttons — fills, borders, sometimes decorations on `::after`
 * — and a calendar cell, a chip or a list row must never pick any of that up: a
 * day cell is a surface, not a button. These carry `role="button"`, `tabindex`
 * and the keyboard contract (`Enter` / `Space`) instead, so they still behave
 * like one for the keyboard and for assistive tech, on a transparent box.
 */
export function clickable<K extends keyof HTMLElementTagNameMap>(
	parent: HTMLElement,
	tag: K,
	cls: string,
	onActivate: (evt: Event) => void,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = el(parent, tag, cls, text);
	const target: HTMLElement = node;
	target.setAttribute("role", "button");
	target.tabIndex = 0;
	target.addEventListener("click", (evt) => onActivate(evt));
	target.addEventListener("keydown", (evt) => {
		if (evt.key !== "Enter" && evt.key !== " ") return;
		evt.preventDefault();
		onActivate(evt);
	});
	return node;
}

/**
 * An icon button in Obsidian's own icon style (`clickable-icon`). Deliberately
 * NOT `nav-header` / `nav-buttons-container`: on mobile Obsidian relocates a
 * native `nav-header` into the mobile navbar, which would put these buttons
 * somewhere else than the row they were drawn in.
 */
export function iconButton(parent: HTMLElement, icon: string, title: string, onClick: () => void): HTMLButtonElement {
	const button = el(parent, "button", "clickable-icon");
	button.type = "button";
	button.setAttribute("aria-label", title);
	button.title = title;
	setIcon(button, icon);
	button.addEventListener("click", (evt) => {
		evt.preventDefault();
		onClick();
	});
	return button;
}

/**
 * The header row both views draw themselves: `‹ range ›` on the left, the
 * actions on the right, one row. Returns all three boxes so the caller can fill
 * them — the panel puts the mode switcher between them.
 */
export function headerRow(parent: HTMLElement): {
	header: HTMLElement;
	start: HTMLElement;
	actions: HTMLElement;
} {
	const header = el(parent, "div", "lam-header");
	const start = el(header, "div", "lam-header-start");
	const actions = el(header, "div", "lam-header-actions");
	return { header, start, actions };
}

/**
 * The faint "offline · last synced HH:MM" line, drawn only while a server
 * calendar is unreachable and its cache is what the user is looking at. With
 * no server configured it never appears — there is nothing to be offline from.
 */
export function renderSyncNote(host: LamHost, header: HTMLElement): void {
	if (!host.isOffline()) return;
	const label = host.lastSyncLabel();
	el(header, "span", "lam-sync-note", label === "" ? "offline" : `offline · ${label}`);
}

export function formatRange(from: string, to: string): string {
	const shortMonth = (day: string): string => monthName(Number(day.slice(5, 7)) - 1).slice(0, 3);
	const dayNum = (day: string): string => String(Number(day.slice(8, 10)));
	if (from === to) return `${shortMonth(from)} ${dayNum(from)}, ${from.slice(0, 4)}`;
	if (from.slice(0, 4) === to.slice(0, 4)) {
		return `${shortMonth(from)} ${dayNum(from)} – ${shortMonth(to)} ${dayNum(to)}, ${to.slice(0, 4)}`;
	}
	return `${shortMonth(from)} ${dayNum(from)}, ${from.slice(0, 4)} – ${shortMonth(to)} ${dayNum(to)}, ${to.slice(0, 4)}`;
}

/** e.g. `Mon 12 Jan` — a compact day heading for lists. */
export function compactDayLabel(day: string): string {
	return `${dayLabel(day)} ${monthName(Number(day.slice(5, 7)) - 1).slice(0, 3)}`;
}

function eventTimeLabel(event: CalendarEvent): string {
	if (event.allDay) return "all day";
	const start = formatTime(event.start);
	const end = formatTime(event.end);
	if (start === "" || end === "") return "";
	return `${start}–${end}`;
}

/* ------------------------------------------------------------------ */
/* Shared row renderers (views and the code block)                     */
/* ------------------------------------------------------------------ */

function renderTaskRow(host: LamHost, parent: HTMLElement, instance: TaskInstance): void {
	const { task } = instance;
	const classes = ["lam-row", "lam-row-task"];
	if (instance.future) classes.push("is-future");
	if (instance.overdue) classes.push("is-overdue");
	if (isDone(task)) classes.push("is-done");
	const row = el(parent, "div", classes.join(" "));

	const box = el(row, "input", "lam-check");
	box.type = "checkbox";
	box.checked = isDone(task);
	box.disabled = instance.future;
	box.setAttribute("aria-label", instance.future ? "Projected occurrence" : "Toggle task");
	if (instance.future) box.title = "Projected 🔁 occurrence — tick the task on its own day";
	box.addEventListener("click", (evt) => {
		evt.stopPropagation();
		if (instance.future) return;
		box.disabled = true;
		void host.toggleTask(task);
	});

	const body = el(row, "div", "lam-row-body");
	const title = el(body, "span", "lam-row-title", task.text);
	title.addEventListener("click", (evt) => {
		evt.stopPropagation();
		void host.openTask(task);
	});

	const meta: string[] = [];
	if (task.due && task.due !== task.placement) meta.push(`📅 ${task.due}`);
	if (task.scheduled && task.scheduled !== task.placement) meta.push(`⏳ ${task.scheduled}`);
	if (task.recurrence) meta.push(`🔁 ${task.recurrence}`);
	if (instance.overdue) meta.push(`overdue from ${task.placement}`);
	if (meta.length > 0) el(body, "span", "lam-row-meta", meta.join(" · "));

	el(row, "span", "lam-row-cal", task.file.split("/").pop()?.replace(/\.md$/, "") ?? "");
}

function renderEventRow(host: LamHost, parent: HTMLElement, event: CalendarEvent): void {
	const row = el(parent, "div", "lam-row lam-row-event");
	const bar = el(row, "span", "lam-row-bar");
	bar.style.backgroundColor = event.color;
	el(row, "span", "lam-row-time", eventTimeLabel(event));
	const body = el(row, "div", "lam-row-body");
	el(body, "span", "lam-row-title", event.title);
	if (event.location) el(body, "span", "lam-row-meta", event.location);
	el(row, "span", "lam-row-cal", event.calendarName);
	row.addEventListener("click", () => showEventModal(host.app, event));
}

/**
 * A day's heading: the date in muted small text, with the word "Today" after it
 * on today. No pill, no background — it reads like "Unlinked mentions".
 */
function dayHeading(parent: HTMLElement, day: string): void {
	const heading = el(parent, "div", "lam-day-heading");
	el(heading, "span", "lam-day-heading-text", longDayLabel(day));
	if (day === todayYmd()) el(heading, "span", "lam-heading-today", "Today");
}

/** One day's rows: all-day events, then timed events, then tasks. */
export function renderDayRows(
	host: LamHost,
	parent: HTMLElement,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	withHeading: boolean,
): void {
	const slice = daySlice(day, events, tasks);
	if (withHeading) dayHeading(parent, day);
	const list = el(parent, "div", "lam-day-rows");
	for (const event of slice.allDay) renderEventRow(host, list, event);
	for (const event of slice.timed) renderEventRow(host, list, event);
	for (const instance of slice.tasks) renderTaskRow(host, list, instance);
	if (sliceSize(slice) === 0) {
		el(list, "div", "lam-empty", "Nothing scheduled.");
	}
}

/** How many compact chips a day's slice can produce at most. */
export function sliceSize(slice: DaySlice): number {
	return slice.allDay.length + slice.timed.length + slice.tasks.length;
}

/**
 * A day's compact chips — events first (time + title, calendar colour bar),
 * then tasks as small boxes. Shared by the month cells and the sidebar's
 * Upcoming list, so both read the same way.
 */
export function renderDayChips(
	host: LamHost,
	parent: HTMLElement,
	slice: DaySlice,
	max: number,
	onMore?: () => void,
): void {
	let shown = 0;
	for (const event of [...slice.allDay, ...slice.timed]) {
		if (shown >= max) break;
		const chip = clickable(parent, "div", "lam-chip", (evt) => {
			evt.stopPropagation();
			showEventModal(host.app, event);
		});
		const bar = el(chip, "span", "lam-chip-bar");
		bar.style.backgroundColor = event.color;
		if (!event.allDay) el(chip, "span", "lam-chip-time", formatTime(event.start));
		el(chip, "span", "lam-chip-title", event.title);
		shown++;
	}
	for (const instance of slice.tasks) {
		if (shown >= max) break;
		const chip = clickable(parent, "div", "lam-chip lam-chip-task", (evt) => {
			evt.stopPropagation();
			void host.openTask(instance.task);
		});
		el(chip, "span", "lam-box").toggleClass("is-done", isDone(instance.task));
		el(chip, "span", "lam-chip-title", instance.task.text);
		chip.toggleClass("is-future", instance.future);
		chip.toggleClass("is-overdue", instance.overdue);
		shown++;
	}
	const count = sliceSize(slice);
	if (onMore && count > shown) {
		clickable(parent, "div", "lam-more", (evt) => {
			evt.stopPropagation();
			onMore();
		}, `+${count - shown} more`);
	}
}

/**
 * A day's marks under its number: dots for events (in the calendar's colour)
 * and rings for tasks. At most `MAX_DAY_MARKS` of them — past three the cell
 * says nothing more rather than growing a `+N` line.
 */
export const MAX_DAY_MARKS = 3;

export function renderDayMarks(
	parent: HTMLElement,
	events: CalendarEvent[],
	tasks: TaskInstance[],
): void {
	const dots = el(parent, "div", "lam-dots");
	let shown = 0;
	for (const event of events) {
		if (shown >= MAX_DAY_MARKS) return;
		const dot = el(dots, "span", "lam-dot");
		dot.style.backgroundColor = event.color;
		shown++;
	}
	for (const instance of tasks) {
		if (shown >= MAX_DAY_MARKS) return;
		el(dots, "span", "lam-ring").toggleClass("is-done", isDone(instance.task));
		shown++;
	}
}

/* ------------------------------------------------------------------ */
/* Event details (a Modal)                                             */
/* ------------------------------------------------------------------ */

/**
 * One event, in an Obsidian `Modal`: centred, with Obsidian's own close `×`, and
 * closed by Esc, a tap outside it, or the system back button — all chrome we no
 * longer draw or hit-test ourselves (0.3.1 anchored a popover at the click).
 *
 * Everything in it is read-only text: the calendar colour and the title, when
 * and where, the calendar, then the description clamped to six lines
 * (`-webkit-line-clamp` in styles.css) with a "Show more" / "Show less" toggle
 * that only appears when there really is more. The body scrolls when it has to;
 * the faint note at the bottom says the one thing worth saying about the whole
 * plugin.
 */
class EventModal extends Modal {
	private readonly event: CalendarEvent;
	private expanded = false;

	constructor(app: App, event: CalendarEvent) {
		super(app);
		this.event = event;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		// The title is drawn below, beside the calendar's own colour dot.
		titleEl.remove();
		contentEl.addClass("lam-modal");

		const head = el(contentEl, "div", "lam-modal-head");
		const dot = el(head, "span", "lam-dot");
		dot.style.backgroundColor = this.event.color;
		el(head, "span", "lam-modal-title", this.event.title);

		const rows: [string, string][] = [];
		rows.push(["When", this.event.allDay ? allDayLabel(this.event) : eventTimeLabel(this.event)]);
		if (this.event.location) rows.push(["Where", this.event.location]);
		rows.push(["Calendar", this.event.calendarName]);
		for (const [label, value] of rows) {
			const line = el(contentEl, "div", "lam-modal-row");
			el(line, "span", "lam-modal-label", label);
			el(line, "span", "lam-modal-value", value);
		}

		if (this.event.description.trim() !== "") this.renderDescription(contentEl);
		el(contentEl, "div", "lam-modal-hint", "Read-only · Làm does not edit events");
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** Plain text, clamped — never parsed as Markdown. */
	private renderDescription(parent: HTMLElement): void {
		const desc = el(parent, "div", "lam-modal-desc", this.event.description);
		const toggle = el(parent, "button", "lam-modal-toggle", "Show more");
		toggle.type = "button";
		// The toggle only earns its place when the clamp actually cuts text off;
		// that is only knowable once the modal has been laid out.
		window.requestAnimationFrame(() => {
			if (toggle.isConnected && desc.scrollHeight <= desc.clientHeight + 1) toggle.remove();
		});
		toggle.addEventListener("click", () => {
			this.expanded = !this.expanded;
			desc.toggleClass("is-expanded", this.expanded);
			toggle.setText(this.expanded ? "Show less" : "Show more");
		});
	}
}

/** Open one event's details. */
export function showEventModal(app: App, event: CalendarEvent): void {
	new EventModal(app, event).open();
}

function allDayLabel(event: CalendarEvent): string {
	if (event.start === event.end) return "all day";
	return `${event.start} → ${event.end}`;
}

/* ------------------------------------------------------------------ */
/* The shell both views share                                          */
/* ------------------------------------------------------------------ */

/**
 * An ItemView that owns nothing but the pane: it measures the container,
 * empties it and hands it to the subclass, and redraws when the data changes.
 * The data itself lives in the plugin — see `LamHost`.
 */
export abstract class LamViewBase extends ItemView {
	protected readonly host: LamHost;
	protected narrow = false;
	private resizeObserver: ResizeObserver | null = null;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf);
		this.host = host;
	}

	abstract getViewType(): string;
	abstract getDisplayText(): string;
	abstract getIcon(): string;

	/** Draw the view's own content into an empty container. */
	protected abstract renderView(root: HTMLElement): void;

	async onOpen(): Promise<void> {
		this.contentEl.addClass("lam-root");
		this.narrow = this.contentEl.clientWidth < NARROW_WIDTH;
		this.contentEl.toggleClass("is-narrow", this.narrow);
		this.redraw();
		// Opening a view checks the files again; `.ics` may never raise a vault
		// event, so a view opening is the fallback's second trigger.
		void this.host.refreshCalendars();
		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(this.contentEl);
		this.register(() => {
			this.resizeObserver?.disconnect();
			this.resizeObserver = null;
		});
	}

	async onClose(): Promise<void> {
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
	}

	/**
	 * Re-render in place (after a refresh, a task tick or a settings change). An
	 * open event modal is app-level chrome and survives this untouched.
	 */
	redraw(): void {
		const root = this.contentEl;
		root.empty();
		root.toggleClass("is-narrow", this.narrow);
		// Tell the plugin what is on screen: with a CalDAV server configured this
		// is what keeps its cache covering the visible window.
		this.host.ensureRange(this.visibleRange());
		this.renderView(root);
	}

	/** The days currently on screen, so the plugin can keep its cache covering them. */
	protected abstract visibleRange(): { from: string; to: string };

	private handleResize(): void {
		const narrow = this.contentEl.clientWidth < NARROW_WIDTH;
		if (narrow === this.narrow) return;
		this.narrow = narrow;
		this.redraw();
	}
}

/* ------------------------------------------------------------------ */
/* Code block: the agenda for the note's date                          */
/* ------------------------------------------------------------------ */

/** The `YYYY-MM-DD` a note is named after, if any. */
export function noteDate(path: string | undefined): string | null {
	if (!path) return null;
	const name = (path.split("/").pop() ?? "").replace(/\.md$/i, "");
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(name);
	return match && isValidYmd(match[1]) ? match[1] : null;
}

/**
 * Render a ```lam``` block: the agenda of the note's date (filename
 * `YYYY-MM-DD`, else today). With a `YYYY-MM-DD` argument that date is used.
 * Reads the same shared indexes as the views, so a block and a pane never
 * disagree about a day.
 */
export function renderLamBlock(host: LamHost, container: HTMLElement, source: string, filePath?: string): void {
	container.empty();
	container.addClass("lam-block");
	const requested = source.trim();
	const day = /^\d{4}-\d{2}-\d{2}$/.test(requested) && isValidYmd(requested)
		? requested
		: (noteDate(filePath) ?? todayYmd());

	const head = el(container, "div", "lam-block-head");
	el(head, "span", "lam-block-title", longDayLabel(day));
	if (day === todayYmd()) el(head, "span", "lam-heading-today", "Today");

	host.ensureRange({ from: day, to: day });
	const events = host.getEventIndex({ from: day, to: day });
	const tasks = host.getTaskIndex();
	const body = el(container, "div", "lam-block-body");
	const slice = daySlice(day, events, tasks);
	for (const event of slice.allDay) renderEventRow(host, body, event);
	for (const event of slice.timed) renderEventRow(host, body, event);
	for (const instance of slice.tasks) renderTaskRow(host, body, instance);
	if (sliceSize(slice) === 0) el(body, "div", "lam-empty", "Nothing scheduled.");
}
