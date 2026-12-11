/**
 * The full calendar panel: a tab in the MAIN workspace area.
 *
 * One ItemView renders all five modes — Year, Month, Week, Day, Agenda — from
 * the plugin's single data layer (`LamHost`), so it always agrees with the
 * sidebar. Month is the existing continuous vertical scroll through months
 * (titles in wide cells, dots when narrow); Year is twelve small month grids
 * that jump into Month or Day; Week and Day are the same time grid, one column
 * per day, with overlapping events side by side.
 *
 * "Narrow" is decided by measuring the container with a ResizeObserver, never
 * by device detection, so a narrow panel behaves like a phone.
 */

import { dayLabel, formatTime, pad2, monthGrid, monthKey, monthLabel, firstOfMonth, addMonths, addDays, todayYmd, weekdayHeaders, longDayLabel } from "./dates";
import { daySlice, layoutDay, type EventIndex, type PlacedSegment } from "./model";
import { isDone } from "./tasks";
import type { TaskInstance, ViewMode } from "./types";
import {
	HOUR_HEIGHT,
	LamViewBase,
	VIEW_TYPE_LAM_PANEL,
	el,
	formatRange,
	iconButton,
	renderDayChips,
	renderDayMarks,
	renderDayRows,
	showEventPopover,
	sliceSize,
	type LamHost,
} from "./view";
import type { WorkspaceLeaf } from "obsidian";

const MODES: { mode: ViewMode; label: string }[] = [
	{ mode: "year", label: "Year" },
	{ mode: "month", label: "Month" },
	{ mode: "week", label: "Week" },
	{ mode: "day", label: "Day" },
	{ mode: "agenda", label: "Agenda" },
];

export class LamPanelView extends LamViewBase {
	mode: ViewMode = "month";
	anchor: string = todayYmd();
	private selectedDay: string | null = null;
	private monthEls: HTMLElement[] = [];
	private rangeLabelEl: HTMLElement | null = null;
	private detailEl: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf, host);
	}

	getViewType(): string {
		return VIEW_TYPE_LAM_PANEL;
	}

	getDisplayText(): string {
		return "Làm — full calendar";
	}

	getIcon(): string {
		return "calendar-days";
	}

	/* ---------------- shell ---------------- */

	protected renderView(root: HTMLElement): void {
		this.detailEl = null;
		this.rangeLabelEl = null;
		this.renderHeader(root);

		const body = el(root, "div", "lam-body");
		switch (this.mode) {
			case "year":
				this.renderYear(body);
				break;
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
			case "year": {
				const year = this.anchor.slice(0, 4);
				return { from: `${year}-01-01`, to: `${year}-12-31` };
			}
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
			case "year":
				return this.anchor.slice(0, 4);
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
		this.redraw();
	}

	private step(delta: number): void {
		switch (this.mode) {
			case "year":
				this.anchor = `${Number(this.anchor.slice(0, 4)) + delta}-01-01`;
				break;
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
		this.redraw();
	}

	private goToday(): void {
		this.anchor = todayYmd();
		this.selectedDay = null;
		this.redraw();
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

	/** One index, built once by the plugin and shared with the sidebar. */
	private eventIndex(): EventIndex {
		return this.host.getEventIndex();
	}

	private taskIndex(): Map<string, TaskInstance[]> {
		return this.host.getTaskIndex();
	}

	/* ---------------- year ---------------- */

	private renderYear(body: HTMLElement): void {
		const events = this.eventIndex();
		const tasks = this.taskIndex();
		const year = this.anchor.slice(0, 4);

		const scroll = el(body, "div", "lam-scroll lam-year-scroll");
		const grid = el(scroll, "div", "lam-year");
		for (let index = 0; index < 12; index++) {
			const ym = `${year}-${pad2(index + 1)}`;
			const box = el(grid, "div", "lam-year-month");

			const title = el(box, "button", "lam-year-title", monthLabel(ym));
			title.title = `Open ${monthLabel(ym)}`;
			title.addEventListener("click", () => this.openMonth(ym));

			const weekdays = el(box, "div", "lam-mini-weekdays");
			for (const label of weekdayHeaders(this.host.settings.weekStartsMonday)) {
				el(weekdays, "div", "lam-mini-weekday", label.slice(0, 1));
			}

			const days = el(box, "div", "lam-mini-grid");
			for (const day of monthGrid(ym, this.host.settings.weekStartsMonday)) {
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
		const cell = el(parent, "button", "lam-mini-day");
		cell.toggleClass("is-outside", monthKey(day) !== ym);
		cell.toggleClass("is-today", day === todayYmd());
		el(cell, "span", "lam-mini-day-num", String(Number(day.slice(8, 10))));

		const slice = daySlice(day, events, tasks);
		const dots = el(cell, "span", "lam-mini-marks");
		const timed = [...slice.allDay, ...slice.timed];
		if (timed.length > 0) {
			for (const event of timed.slice(0, 3)) {
				const dot = el(dots, "span", "lam-mini-dot");
				dot.style.backgroundColor = event.color;
			}
		} else {
			for (const instance of slice.tasks.slice(0, 3)) {
				el(dots, "span", "lam-mini-ring").toggleClass("is-done", isDone(instance.task));
			}
		}
		cell.addEventListener("click", () => this.openDay(day));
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
		cell.addEventListener("click", () => this.selectDay(day));

		if (this.narrow) {
			renderDayMarks(cell, [...slice.allDay, ...slice.timed], slice.tasks);
			return;
		}

		// Wide cells show what the day holds; "+N more" opens the day detail.
		const list = el(cell, "div", "lam-cell-items");
		renderDayChips(this.host, list, slice, 3, () => this.selectDay(day));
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
			if (sliceSize(slice) === 0) continue;
			any = true;
			const group = el(list, "div", "lam-agenda-day");
			group.toggleClass("is-today", day === todayYmd());
			renderDayRows(this.host, group, day, events, tasks, true);
		}
		if (!any) el(list, "div", "lam-empty", "Nothing scheduled in these 30 days.");
	}

	/* ---------------- navigation into a month or a day ---------------- */

	/** Year → Month, scrolled to the month that was tapped. */
	private openMonth(ym: string): void {
		this.mode = "month";
		this.anchor = firstOfMonth(ym);
		this.selectedDay = null;
		this.redraw();
	}

	/** Year → Day, for the day that was tapped. */
	private openDay(day: string): void {
		this.mode = "day";
		this.anchor = day;
		this.selectedDay = null;
		this.redraw();
	}
}
