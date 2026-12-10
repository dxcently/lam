/**
 * The calendar view (`lam-view`, right sidebar) and the `lam` code block.
 *
 * One ItemView renders all four modes — Month, Week, Day, Agenda — from the
 * same per-day buckets (`model.ts`). "Narrow" is decided by measuring the
 * container with a ResizeObserver, never by device detection, so a narrow
 * sidebar on desktop behaves like a phone.
 *
 * Read-only: the only writes are task checkbox toggles, which go back into the
 * original line (see `main.ts`). Events are never edited.
 */

import { ItemView, setIcon, WorkspaceLeaf } from "obsidian";
import {
	addDays,
	addMonths,
	dayLabel,
	firstOfMonth,
	formatTime,
	isValidYmd,
	lastOfMonth,
	longDayLabel,
	monthKey,
	monthLabel,
	monthName,
	monthGrid,
	pad2,
	todayYmd,
	weekdayHeaders,
} from "./dates";
import { EventIndex, buildTaskIndex, daySlice, layoutDay, type PlacedSegment } from "./model";
import { isDone } from "./tasks";
import type { CalendarEvent, LamData, TaskInstance, VaultTask, ViewMode } from "./types";

export const VIEW_TYPE_LAM = "lam-view";

/** Height of one hour row in the Week/Day grid; must match `--lam-hour-h`. */
const HOUR_HEIGHT = 44;
/** Container width below which the compact layouts are used. */
const NARROW_WIDTH = 560;

const MODES: { mode: ViewMode; label: string }[] = [
	{ mode: "month", label: "Month" },
	{ mode: "week", label: "Week" },
	{ mode: "day", label: "Day" },
	{ mode: "agenda", label: "Agenda" },
];

/** What the view and the code block need from the plugin. */
export interface LamHost {
	settings: LamData;
	getEvents(): CalendarEvent[];
	getTasks(): VaultTask[];
	isOffline(): boolean;
	/** e.g. `last synced 14:05`; empty when nothing has been synced yet. */
	lastSyncLabel(): string;
	refresh(): Promise<void>;
	/** Ask for a fetch when the visible range is not covered by the cache. */
	ensureRange(range: { from: string; to: string }): void;
	toggleTask(task: VaultTask): Promise<void>;
	openTask(task: VaultTask): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

function el<K extends keyof HTMLElementTagNameMap>(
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

function iconButton(parent: HTMLElement, icon: string, title: string, onClick: () => void): HTMLButtonElement {
	const button = el(parent, "button", "lam-btn lam-icon-btn");
	button.setAttribute("aria-label", title);
	button.title = title;
	setIcon(button, icon);
	button.addEventListener("click", (evt) => {
		evt.preventDefault();
		onClick();
	});
	return button;
}

function formatRange(from: string, to: string): string {
	const shortMonth = (day: string): string => monthName(Number(day.slice(5, 7)) - 1).slice(0, 3);
	const dayNum = (day: string): string => String(Number(day.slice(8, 10)));
	if (from === to) return `${shortMonth(from)} ${dayNum(from)}, ${from.slice(0, 4)}`;
	if (from.slice(0, 4) === to.slice(0, 4)) {
		return `${shortMonth(from)} ${dayNum(from)} – ${shortMonth(to)} ${dayNum(to)}, ${to.slice(0, 4)}`;
	}
	return `${shortMonth(from)} ${dayNum(from)}, ${from.slice(0, 4)} – ${shortMonth(to)} ${dayNum(to)}, ${to.slice(0, 4)}`;
}

function eventTimeLabel(event: CalendarEvent): string {
	if (event.allDay) return "all day";
	const start = formatTime(event.start);
	const end = formatTime(event.end);
	if (start === "" || end === "") return "";
	return `${start}–${end}`;
}

/* ------------------------------------------------------------------ */
/* Shared row renderers (used by the view, the day detail and the code block) */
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
	void host;
	const row = el(parent, "div", "lam-row lam-row-event");
	const bar = el(row, "span", "lam-row-bar");
	bar.style.backgroundColor = event.color;
	el(row, "span", "lam-row-time", eventTimeLabel(event));
	const body = el(row, "div", "lam-row-body");
	el(body, "span", "lam-row-title", event.title);
	if (event.location) el(body, "span", "lam-row-meta", event.location);
	el(row, "span", "lam-row-cal", event.calendarName);
	row.addEventListener("click", (evt) => showEventPopover(event, evt));
}

/** One day's rows: all-day events, then timed events, then tasks. */
function renderDayRows(
	host: LamHost,
	parent: HTMLElement,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	withHeading: boolean,
): void {
	const slice = daySlice(day, events, tasks);
	if (withHeading) {
		const heading = el(parent, "div", "lam-day-heading");
		el(heading, "span", "lam-day-heading-text", longDayLabel(day));
		if (day === todayYmd()) el(heading, "span", "lam-today-chip", "today");
	}
	const list = el(parent, "div", "lam-day-rows");
	for (const event of slice.allDay) renderEventRow(host, list, event);
	for (const event of slice.timed) renderEventRow(host, list, event);
	for (const instance of slice.tasks) renderTaskRow(host, list, instance);
	if (slice.allDay.length + slice.timed.length + slice.tasks.length === 0) {
		el(list, "div", "lam-empty", "Nothing scheduled.");
	}
}

/* ------------------------------------------------------------------ */
/* Event popover                                                       */
/* ------------------------------------------------------------------ */

let activePopover: HTMLElement | null = null;
let popoverCleanup: (() => void) | null = null;

export function closeEventPopover(): void {
	popoverCleanup?.();
	popoverCleanup = null;
	activePopover?.remove();
	activePopover = null;
}

function showEventPopover(event: CalendarEvent, evt: MouseEvent): void {
	closeEventPopover();
	const pop = document.body.createDiv("lam-popover");

	const head = el(pop, "div", "lam-popover-head");
	const dot = el(head, "span", "lam-dot");
	dot.style.backgroundColor = event.color;
	el(head, "span", "lam-popover-title", event.title);

	const rows: [string, string][] = [];
	rows.push(["When", event.allDay ? allDayLabel(event) : eventTimeLabel(event)]);
	if (event.location) rows.push(["Where", event.location]);
	rows.push(["Calendar", event.calendarName]);
	for (const [label, value] of rows) {
		const line = el(pop, "div", "lam-popover-row");
		el(line, "span", "lam-popover-label", label);
		el(line, "span", "lam-popover-value", value);
	}
	if (event.description) el(pop, "div", "lam-popover-desc", event.description);
	el(pop, "div", "lam-popover-hint", "Read-only · Làm does not edit events");

	const rect = pop.getBoundingClientRect();
	const x = Math.min(Math.max(8, evt.clientX - rect.width / 2), window.innerWidth - rect.width - 8);
	const y = Math.min(evt.clientY + 12, window.innerHeight - rect.height - 8);
	pop.style.left = `${Math.max(8, x)}px`;
	pop.style.top = `${Math.max(8, y)}px`;

	activePopover = pop;
	const onDocClick = (e: MouseEvent): void => {
		if (activePopover && !activePopover.contains(e.target as Node)) closeEventPopover();
	};
	const onKey = (e: KeyboardEvent): void => {
		if (e.key === "Escape") closeEventPopover();
	};
	// Defer so the click that opened the popover does not immediately close it.
	const timer = window.setTimeout(() => {
		document.addEventListener("click", onDocClick);
		document.addEventListener("keydown", onKey);
	}, 0);
	popoverCleanup = () => {
		window.clearTimeout(timer);
		document.removeEventListener("click", onDocClick);
		document.removeEventListener("keydown", onKey);
	};
}

function allDayLabel(event: CalendarEvent): string {
	if (event.start === event.end) return "all day";
	return `${event.start} → ${event.end}`;
}

/* ------------------------------------------------------------------ */
/* The view                                                            */
/* ------------------------------------------------------------------ */

export class LamView extends ItemView {
	private readonly host: LamHost;
	mode: ViewMode = "month";
	anchor: string = todayYmd();
	private narrow = false;
	private selectedDay: string | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private monthEls: HTMLElement[] = [];
	private rangeLabelEl: HTMLElement | null = null;
	private detailEl: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf);
		this.host = host;
	}

	getViewType(): string {
		return VIEW_TYPE_LAM;
	}

	getDisplayText(): string {
		return "Làm";
	}

	getIcon(): string {
		return "calendar-days";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("lam-root");
		this.render();
		// Opening the view refreshes it.
		void this.host.refresh();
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
		closeEventPopover();
	}

	/** Re-render in place (after a refresh, a task tick or a settings change). */
	redraw(): void {
		this.render();
	}

	private handleResize(): void {
		const narrow = this.contentEl.clientWidth < NARROW_WIDTH;
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.render();
		}
	}

	/* ---------------- shell ---------------- */

	private render(): void {
		closeEventPopover();
		const root = this.contentEl;
		root.empty();
		this.detailEl = null;
		root.toggleClass("is-narrow", this.narrow);
		this.renderHeader(root);
		const body = el(root, "div", "lam-body");
		switch (this.mode) {
			case "month":
				this.renderMonth(body);
				break;
			case "week":
				this.renderWeek(body, this.weekDays(this.anchor));
				break;
			case "day":
				this.renderWeek(body, [this.anchor]);
				break;
			case "agenda":
				this.renderAgenda(body);
				break;
		}
		// Fetching follows the visible range: the plugin only hits the network
		// when the cache does not already cover what is on screen.
		this.host.ensureRange(this.visibleRange());
	}

	/** The days currently on screen (for the fetch window). */
	visibleRange(): { from: string; to: string } {
		switch (this.mode) {
			case "month": {
				const days = monthGrid(monthKey(this.anchor), this.host.settings.weekStartsMonday);
				return { from: days[0], to: days[days.length - 1] };
			}
			case "week": {
				const days = this.weekDays(this.anchor);
				return { from: days[0], to: days[days.length - 1] };
			}
			case "day":
				return { from: this.anchor, to: this.anchor };
			case "agenda":
				return { from: this.anchor, to: addDays(this.anchor, 29) };
		}
	}

	private renderHeader(root: HTMLElement): void {
		const header = el(root, "div", "lam-header");
		const nav = el(header, "div", "lam-nav");
		iconButton(nav, "chevron-left", "Previous", () => this.step(-1));
		iconButton(nav, "chevron-right", "Next", () => this.step(1));
		const todayButton = el(nav, "button", "lam-btn lam-today", "Today");
		todayButton.addEventListener("click", () => this.goToday());
		this.rangeLabelEl = el(nav, "div", "lam-range", this.rangeLabel());

		const actions = el(header, "div", "lam-actions");
		const modes = el(actions, "div", "lam-modes");
		for (const { mode, label } of MODES) {
			const button = el(modes, "button", "lam-btn lam-mode", label);
			button.toggleClass("is-active", this.mode === mode);
			button.setAttribute("aria-pressed", String(this.mode === mode));
			button.addEventListener("click", () => this.setMode(mode));
		}
		iconButton(actions, "refresh-cw", "Refresh", () => {
			void this.host.refresh();
		});
		if (this.host.isOffline()) {
			const label = this.host.lastSyncLabel();
			el(actions, "span", "lam-offline", label ? `offline · ${label}` : "offline");
		}
	}

	private rangeLabel(): string {
		switch (this.mode) {
			case "month":
				return monthLabel(monthKey(this.anchor));
			case "week": {
				const days = this.weekDays(this.anchor);
				return formatRange(days[0], days[days.length - 1]);
			}
			case "day":
				return longDayLabel(this.anchor);
			case "agenda":
				return formatRange(this.anchor, addDays(this.anchor, 29));
		}
	}

	private setMode(mode: ViewMode): void {
		if (this.mode === mode) return;
		this.mode = mode;
		this.selectedDay = null;
		this.render();
	}

	private step(delta: number): void {
		switch (this.mode) {
			case "month":
				this.anchor = `${addMonths(monthKey(this.anchor), delta)}-01`;
				break;
			case "week":
				this.anchor = addDays(this.anchor, 7 * delta);
				break;
			case "day":
				this.anchor = addDays(this.anchor, delta);
				break;
			case "agenda":
				this.anchor = addDays(this.anchor, 30 * delta);
				break;
		}
		this.render();
	}

	private goToday(): void {
		this.anchor = todayYmd();
		this.selectedDay = null;
		this.render();
	}

	private weekDays(day: string): string[] {
		const start = this.startOfWeek(day);
		return Array.from({ length: 7 }, (_unused, i) => addDays(start, i));
	}

	private startOfWeek(day: string): string {
		const monday = this.host.settings.weekStartsMonday;
		const index = new Date(`${day}T00:00:00Z`).getUTCDay();
		const back = monday ? (index + 6) % 7 : index;
		return addDays(day, -back);
	}

	/* ---------------- data ---------------- */

	private horizon(): { from: string; to: string } {
		const today = todayYmd();
		let from: string;
		let to: string;
		if (this.mode === "month") {
			const month = monthKey(this.anchor);
			// Wide enough that scrolling the continuous month list keeps tasks,
			// while the occurrence cap keeps the work bounded.
			from = firstOfMonth(addMonths(month, -24));
			to = lastOfMonth(addMonths(month, 24));
		} else {
			from = addDays(this.anchor, -31);
			to = addDays(this.anchor, 92);
		}
		// An overdue pull onto today must survive any horizon.
		if (today < from) from = today;
		if (today > to) to = today;
		return { from, to };
	}

	private taskIndex(): Map<string, TaskInstance[]> {
		const { from, to } = this.horizon();
		const settings = this.host.settings;
		return buildTaskIndex(this.host.getTasks(), {
			showDone: settings.showDone,
			overdueOnToday: settings.overdueOnToday,
			today: todayYmd(),
			horizonFrom: from,
			horizonTo: to,
		});
	}

	private eventIndex(): EventIndex {
		return new EventIndex(this.host.getEvents());
	}

	/* ---------------- month ---------------- */

	private renderMonth(body: HTMLElement): void {
		const month = monthKey(this.anchor);
		const events = this.eventIndex();
		const tasks = this.taskIndex();

		const scroll = el(body, "div", "lam-scroll lam-month-scroll");
		const weekdays = el(scroll, "div", "lam-weekday-row");
		for (const label of weekdayHeaders(this.host.settings.weekStartsMonday)) {
			el(weekdays, "div", "lam-weekday", label);
		}

		const months = el(scroll, "div", "lam-months");
		this.monthEls = [];
		for (const offset of [-1, 0, 1]) {
			this.appendMonth(months, addMonths(month, offset), events, tasks);
		}

		const detail = el(body, "div", "lam-day-detail");
		this.detailEl = detail;
		this.fillDetail(events, tasks);

		this.attachMonthScroll(scroll, months, events, tasks);

		const requested = this.monthEls.find((node) => node.dataset.ym === month);
		window.requestAnimationFrame(() => {
			if (requested && requested.isConnected) scroll.scrollTop = requested.offsetTop;
		});
	}

	/** Fill the panel under the month grid for the selected day. */
	private fillDetail(events: EventIndex, tasks: Map<string, TaskInstance[]>): void {
		const detail = this.detailEl;
		if (!detail) return;
		detail.empty();
		if (this.selectedDay) {
			renderDayRows(this.host, detail, this.selectedDay, events, tasks, true);
		} else {
			el(detail, "div", "lam-hint", "Tap a day for its agenda.");
		}
	}

	/** Select a day without re-rendering the whole month (keeps the scroll). */
	private selectDay(day: string): void {
		this.selectedDay = this.selectedDay === day ? null : day;
		for (const cell of Array.from(this.contentEl.querySelectorAll(".lam-cell"))) {
			cell.toggleClass("is-selected", (cell as HTMLElement).dataset.day === this.selectedDay);
		}
		this.fillDetail(this.eventIndex(), this.taskIndex());
	}

	private appendMonth(
		parent: HTMLElement,
		month: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): HTMLElement {
		const monthEl = parent.createDiv("lam-month");
		monthEl.dataset.ym = month;
		el(monthEl, "div", "lam-month-title", monthLabel(month));

		const grid = el(monthEl, "div", "lam-month-grid");
		for (const day of monthGrid(month, this.host.settings.weekStartsMonday)) {
			this.renderMonthCell(grid, day, month, events, tasks);
		}

		this.monthEls.push(monthEl);
		this.monthEls.sort((a, b) => (a.dataset.ym ?? "").localeCompare(b.dataset.ym ?? ""));
		return monthEl;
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
		cell.toggleClass("is-selected", day === this.selectedDay);

		const head = el(cell, "div", "lam-cell-head");
		el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

		const slice = daySlice(day, events, tasks);
		const count = slice.allDay.length + slice.timed.length + slice.tasks.length;

		if (this.narrow) {
			const dots = el(cell, "div", "lam-dots");
			for (const event of slice.allDay) {
				const dot = el(dots, "span", "lam-dot");
				dot.style.backgroundColor = event.color;
			}
			for (const event of slice.timed) {
				const dot = el(dots, "span", "lam-dot");
				dot.style.backgroundColor = event.color;
			}
			for (const instance of slice.tasks) {
				el(dots, "span", "lam-ring").toggleClass("is-done", isDone(instance.task));
			}
			cell.addEventListener("click", () => this.selectDay(day));
			return;
		}

		const list = el(cell, "div", "lam-cell-items");
		const max = 3;
		let shown = 0;
		for (const event of [...slice.allDay, ...slice.timed]) {
			if (shown >= max) break;
			const chip = el(list, "button", "lam-chip");
			const bar = el(chip, "span", "lam-chip-bar");
			bar.style.backgroundColor = event.color;
			if (!event.allDay) el(chip, "span", "lam-chip-time", formatTime(event.start));
			el(chip, "span", "lam-chip-title", event.title);
			chip.addEventListener("click", (evt) => {
				evt.stopPropagation();
				showEventPopover(event, evt);
			});
			shown++;
		}
		for (const instance of slice.tasks) {
			if (shown >= max) break;
			const chip = el(list, "button", "lam-chip lam-chip-task");
			el(chip, "span", "lam-box").toggleClass("is-done", isDone(instance.task));
			el(chip, "span", "lam-chip-title", instance.task.text);
			chip.toggleClass("is-future", instance.future);
			chip.toggleClass("is-overdue", instance.overdue);
			chip.addEventListener("click", (evt) => {
				evt.stopPropagation();
				void this.host.openTask(instance.task);
			});
			shown++;
		}
		if (count > shown) {
			const more = el(list, "button", "lam-more", `+${count - shown} more`);
			more.addEventListener("click", (evt) => {
				evt.stopPropagation();
				this.selectDay(day);
			});
		}
	}

	private attachMonthScroll(
		scroll: HTMLElement,
		months: HTMLElement,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): void {
		let pending = false;
		const update = (): void => {
			pending = false;
			const els = this.monthEls;
			if (els.length === 0) return;
			const first = els[0];
			const last = els[els.length - 1];

			// The label (and ‹ › step) follows the month at the top of the viewport.
			let visible = first.dataset.ym ?? monthKey(this.anchor);
			for (const node of els) {
				if (node.offsetTop <= scroll.scrollTop + 40) visible = node.dataset.ym ?? visible;
			}
			if (this.rangeLabelEl && monthKey(this.anchor) !== visible) {
				this.anchor = `${visible}-01`;
				this.rangeLabelEl.setText(monthLabel(visible));
			}

			if (scroll.scrollTop + scroll.clientHeight > last.offsetTop + last.offsetHeight - 120) {
				const next = addMonths(last.dataset.ym ?? visible, 1);
				if (next <= addMonths(visible, 24)) this.appendMonth(months, next, events, tasks);
			}
			if (scroll.scrollTop < first.offsetTop + 120) {
				const previous = addMonths(first.dataset.ym ?? visible, -1);
				if (previous >= addMonths(visible, -24)) {
					const before = this.monthEls.length;
					const node = this.prependMonth(months, previous, events, tasks);
					if (this.monthEls.length > before) scroll.scrollTop += node.offsetHeight;
				}
			}
		};
		scroll.addEventListener("scroll", () => {
			if (pending) return;
			pending = true;
			window.requestAnimationFrame(update);
		});
	}

	private prependMonth(
		parent: HTMLElement,
		month: string,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): HTMLElement {
		const monthEl = this.appendMonth(parent, month, events, tasks);
		parent.insertBefore(monthEl, parent.firstChild);
		return monthEl;
	}

	/* ---------------- week / day ---------------- */

	private renderWeek(body: HTMLElement, days: string[]): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const single = days.length === 1;

		if (this.narrow && !single) {
			const stack = el(body, "div", "lam-stack");
			for (const day of days) {
				const box = el(stack, "div", "lam-stack-day");
				box.toggleClass("is-today", day === todayYmd());
				renderDayRows(this.host, box, day, events, tasks, true);
			}
			return;
		}

		// One column per day, so the Day view is the same code as the Week view.
		const template = `44px repeat(${days.length}, minmax(0, 1fr))`;
		const wrap = el(body, "div", "lam-week");
		const head = el(wrap, "div", "lam-week-head");
		head.style.gridTemplateColumns = template;
		el(head, "div", "lam-week-corner");
		for (const day of days) {
			const cell = el(head, "div", "lam-week-day-head");
			cell.toggleClass("is-today", day === todayYmd());
			el(cell, "span", "lam-wd", dayLabel(day).slice(0, 3));
			el(cell, "span", "lam-dn", String(Number(day.slice(8, 10))));
		}

		const strip = el(wrap, "div", "lam-week-strip");
		strip.style.gridTemplateColumns = template;
		el(strip, "div", "lam-week-gutter");
		for (const day of days) {
			const column = el(strip, "div", "lam-strip-col");
			const slice = daySlice(day, events, tasks);
			for (const event of slice.allDay) {
				const chip = el(column, "button", "lam-chip lam-chip-allday");
				const bar = el(chip, "span", "lam-chip-bar");
				bar.style.backgroundColor = event.color;
				el(chip, "span", "lam-chip-title", event.title);
				chip.addEventListener("click", (evt) => {
					evt.stopPropagation();
					showEventPopover(event, evt);
				});
			}
			for (const instance of slice.tasks) {
				const row = el(column, "div", "lam-strip-task");
				row.toggleClass("is-future", instance.future);
				row.toggleClass("is-overdue", instance.overdue);
				const box = el(row, "input", "lam-check");
				box.type = "checkbox";
				box.checked = isDone(instance.task);
				box.disabled = instance.future;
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

		const grid = el(wrap, "div", "lam-week-grid");
		grid.style.gridTemplateColumns = template;
		const gutter = el(grid, "div", "lam-hours");
		for (let hour = 0; hour < 24; hour++) {
			el(gutter, "div", "lam-hour", `${pad2(hour)}:00`);
		}

		let firstHour = -1;
		for (const day of days) {
			const column = el(grid, "div", "lam-day-col");
			column.toggleClass("is-today", day === todayYmd());
			for (let hour = 0; hour < 24; hour++) el(column, "div", "lam-hour-line");

			const placed = layoutDay(daySlice(day, events, tasks).timed, day);
			for (const segment of placed) {
				if (firstHour < 0) firstHour = Math.floor(segment.start / 60);
				this.renderSegment(column, segment);
			}
		}

		if (firstHour > 1) {
			window.requestAnimationFrame(() => {
				if (grid.isConnected) grid.scrollTop = (firstHour - 1) * HOUR_HEIGHT;
			});
		}
	}

	private renderSegment(column: HTMLElement, segment: PlacedSegment): void {
		const top = (segment.start / 60) * HOUR_HEIGHT;
		const height = Math.max(16, ((segment.end - segment.start) / 60) * HOUR_HEIGHT);
		const width = 100 / segment.columns;
		const block = el(column, "button", "lam-segment");
		block.style.top = `${top}px`;
		block.style.height = `${height}px`;
		block.style.left = `calc(${segment.column * width}% + 1px)`;
		block.style.width = `calc(${width}% - 3px)`;
		block.style.borderLeftColor = segment.event.color;

		const time = el(block, "span", "lam-segment-time", `${formatTime(segment.event.start)}`);
		if (segment.continuesBefore) time.setText("↦");
		el(block, "span", "lam-segment-title", segment.event.title);
		block.addEventListener("click", (evt) => {
			evt.stopPropagation();
			showEventPopover(segment.event, evt);
		});
	}

	/* ---------------- agenda ---------------- */

	private renderAgenda(body: HTMLElement): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const list = el(body, "div", "lam-scroll lam-agenda");
		let any = false;
		for (let i = 0; i < 30; i++) {
			const day = addDays(this.anchor, i);
			const slice = daySlice(day, events, tasks);
			if (slice.allDay.length + slice.timed.length + slice.tasks.length === 0) continue;
			any = true;
			const group = el(list, "div", "lam-agenda-day");
			group.toggleClass("is-today", day === todayYmd());
			renderDayRows(this.host, group, day, events, tasks, true);
		}
		if (!any) el(list, "div", "lam-empty", "Nothing scheduled in these 30 days.");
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
	if (day === todayYmd()) el(head, "span", "lam-today-chip", "today");

	const events = new EventIndex(host.getEvents());
	const settings = host.settings;
	const tasks = buildTaskIndex(host.getTasks(), {
		showDone: settings.showDone,
		overdueOnToday: settings.overdueOnToday,
		today: todayYmd(),
		horizonFrom: addDays(day, -31),
		horizonTo: addDays(day, 92),
	});

	const body = el(container, "div", "lam-block-body");
	const slice = daySlice(day, events, tasks);
	for (const event of slice.allDay) renderEventRow(host, body, event);
	for (const event of slice.timed) renderEventRow(host, body, event);
	for (const instance of slice.tasks) renderTaskRow(host, body, instance);
	if (slice.allDay.length + slice.timed.length + slice.tasks.length === 0) {
		el(body, "div", "lam-empty", "Nothing scheduled.");
	}
}
