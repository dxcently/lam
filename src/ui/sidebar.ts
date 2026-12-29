/** The sidebar: a compact month, its day agenda and the Upcoming list. */

import type { Menu, WorkspaceLeaf } from "obsidian";
import {
	addDays,
	addMonths,
	monthGrid,
	monthKey,
	monthLabel,
	todayYmd,
	weekNumber,
	weekdayHeaders,
	compactDayLabel,
} from "../dates";
import { calendarFilterButton } from "./filterMenu";
import { daySlice, gridTasks, upcomingDays, type EventIndex } from "../model";
import { filterEvents, filterTasks } from "../search";
import { tasksColor } from "../sources";
import {
	GoToDateModal,
	HeaderSearch,
	VIEW_TYPE_LAM,
	LamViewBase,
	attachSwipe,
	clickable,
	dayHasRows,
	dayHeadingNotes,
	distanceSuffix,
	el,
	headerRow,
	iconButton,
	ignoreSwipe,
	listTasks,
	renderDayMarks,
	renderDayRows,
	renderHighPrioritySection,
	renderSyncNote,
	todayIcon,
	watchLongPress,
	weekNumberCell,
	type LamHost,
} from "./view";
import type { TaskInstance } from "../types";

/** How many days with items the Upcoming list shows after the selected day. */
const UPCOMING_LIMIT = 7;

export class LamSidebarView extends LamViewBase {
	/** The `YYYY-MM` on screen — exactly one month at a time. */
	private month: string = monthKey(todayYmd());
	/** The day whose agenda is shown; today until the user taps another. */
	private selectedDay: string = todayYmd();
	/** The search icon and, while it is open, the field under the header. */
	private readonly search: HeaderSearch;
	/** The box under the header, so a search keystroke re-draws only that. */
	private bodyEl: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf, host);
		this.search = new HeaderSearch(
			() => this.redraw(),
			() => this.refreshBody(),
		);
	}

	getViewType(): string {
		return VIEW_TYPE_LAM;
	}

	getDisplayText(): string {
		return "Lam";
	}

	getIcon(): string {
		return "calendar-days";
	}

	/** What decides the layout: the month on screen and the day selected in it. */
	protected layoutKey(): string {
		return `${this.month} ${this.selectedDay}`;
	}

	/** The month grid plus the span Upcoming looks ahead — the events needed. */
	visibleRange(): { from: string; to: string } {
		const days = monthGrid(this.month, this.host.settings.weekStart);
		const last = days[days.length - 1];
		const upcoming = addDays(this.selectedDay, this.host.settings.upcomingRangeDays);
		return { from: days[0], to: upcoming > last ? upcoming : last };
	}

	protected renderView(root: HTMLElement): void {
		this.renderHeader(root);
		this.search.row(root);
		const body = el(root, "div", "lam-sidebar-body");
		this.bodyEl = body;
		this.renderBody(body);
	}

	private renderBody(root: HTMLElement): void {
		const filter = this.rowFilter();
		const events = filterEvents(
			this.host.getEventIndex(this.visibleRange()),
			this.search.query,
			(event) => this.host.eventState(event),
		);
		const tasks = listTasks(
			this.host,
			filterTasks(this.host.getTaskIndex(), this.search.query, todayYmd()),
			filter,
		);
		const keep = (day: string): boolean => dayHasRows(this.host, day, events, tasks, filter);

		// The month below is a grid: it draws no carried-over overdue copy, while
		// the agenda and Upcoming keep them.
		const month = el(root, "div", "lam-sidebar-month");
		this.renderCompactMonth(month, events, gridTasks(tasks));

		const scroll = el(root, "div", "lam-scroll lam-sidebar-scroll");
		const agenda = el(scroll, "div", "lam-sidebar-agenda");
		const skip =
			this.selectedDay === todayYmd() && filter.when !== "overdue"
				? renderHighPrioritySection(this.host, agenda, this.search.query)
				: undefined;
		renderDayRows(this.host, agenda, this.selectedDay, events, tasks, true, skip, false, true, filter);

		// Upcoming is the same list, day after day — the same rows, not chips.
		const upcoming = el(scroll, "div", "lam-upcoming");
		el(upcoming, "div", "lam-section-title", "Upcoming");
		const range = this.host.settings.upcomingRangeDays;
		const days = upcomingDays(this.selectedDay, UPCOMING_LIMIT, events, tasks, range, keep);
		if (days.length === 0) {
			el(upcoming, "div", "lam-empty", `Nothing in the next ${range} days.`);
		}
		let shownWeek = -1;
		for (const day of days) {
			const group = el(upcoming, "div", "lam-upcoming-day");
			const head = el(group, "div", "lam-upcoming-head");
			const label = clickable(
				head,
				"div",
				"lam-upcoming-day-label",
				() => this.select(day),
				compactDayLabel(day),
			);
			const week = weekNumber(day, this.host.settings.weekStart);
			dayHeadingNotes(this.host, label, day, week !== shownWeek, " ");
			shownWeek = week;
			distanceSuffix(label, day, this.host.settings.deadlineWarningDays, " ");
			renderDayRows(this.host, group, day, events, tasks, false, undefined, false, false, filter);
		}
	}

	private refreshBody(): void {
		const body = this.bodyEl;
		if (!body || !body.isConnected) {
			this.redraw();
			return;
		}
		// A search keystroke draws the body again around the same month and day, so
		// what was scrolled stays scrolled.
		this.redrawKeepingScroll(body, true, () => this.renderBody(body));
		this.scheduleFit();
	}

	/* ---------------- header ---------------- */

	private renderHeader(root: HTMLElement): void {
		const { header, start, actions } = headerRow(root);
		iconButton(start, "chevron-left", "Previous month", () => this.step(-1));
		const range = clickable(start, "span", "lam-range", () => this.goToDate(), monthLabel(this.month));
		range.setAttribute("aria-label", "Go to date");
		range.title = "Go to date";
		iconButton(start, "chevron-right", "Next month", () => this.step(1));
		renderSyncNote(this.host, header);

		iconButton(actions, "plus", "New event", () => this.host.createEvent({ day: this.selectedDay, allDay: false }));
		iconButton(actions, todayIcon(), "Today", () => this.select(todayYmd()));
		this.search.button(actions);
		calendarFilterButton(actions, this.host, this);
		iconButton(actions, "maximize-2", "Open full calendar", () => {
			void this.host.openPanel();
		});
	}

	/** The one thing that goes back to today: today becomes the selected day. */
	protected goToday(): void {
		this.select(todayYmd());
	}

	/** The pane menu's own item: the same calendars, in a full tab. */
	protected paneMenuExtras(menu: Menu): void {
		menu.addItem((item) =>
			item
				.setTitle("Open full calendar")
				.setIcon("maximize-2")
				.onClick(() => void this.host.openPanel()),
		);
	}

	/** The month label: "Go to date", jumping the mini-month and selecting the day. */	private goToDate(): void {
		new GoToDateModal(this.app, this.selectedDay, (day) => this.select(day)).open();
	}

	private tasksColor(): string {
		return tasksColor(this.host.settings.calendars);
	}

	/** Closing the sidebar drops its search query: it is never persisted. */
	async onClose(): Promise<void> {
		this.search.reset();
		await super.onClose();
	}

	private step(delta: number): void {
		this.month = addMonths(this.month, delta);
		// Keep the selected day inside the month on screen.
		if (monthKey(this.selectedDay) !== this.month) this.selectedDay = `${this.month}-01`;
		this.redraw();
	}

	/* ---------------- month ---------------- */

	private renderCompactMonth(
		parent: HTMLElement,
		events: EventIndex,
		tasks: Map<string, TaskInstance[]>,
	): void {
		const weekStart = this.host.settings.weekStart;
		const weekColumn = this.host.settings.showWeekNumbers;
		parent.toggleClass("lam-has-weeks", weekColumn);

		const weekdays = el(parent, "div", "lam-weekday-row");
		if (weekColumn) el(weekdays, "div", "lam-weekday lam-week-head", "W");
		for (const label of weekdayHeaders(weekStart)) {
			el(weekdays, "div", "lam-weekday", label);
		}

		const grid = el(parent, "div", "lam-month-grid lam-compact-grid");
		// A swipe over the cells is Lam's, not Obsidian's: the grid steps a month, and
		// swiping the heading or the agenda still opens the drawers.
		ignoreSwipe(grid);
		attachSwipe(grid, (delta) => this.step(delta));
		const days = monthGrid(this.month, weekStart);
		days.forEach((day, index) => {
			if (weekColumn && index % 7 === 0) weekNumberCell(grid, weekNumber(day, weekStart));
			let consumePress = (): boolean => false;
			const cell = clickable(grid, "div", "lam-cell lam-compact-cell", () => {
				if (consumePress()) return;
				this.select(day);
			});
			consumePress = watchLongPress(cell, () => this.host.createEvent({ day, allDay: true }));
			cell.dataset.day = day;
			cell.toggleClass("is-outside", monthKey(day) !== this.month);
			cell.toggleClass("is-today", day === todayYmd());
			cell.toggleClass("is-ahead", day > todayYmd() && monthKey(day) === this.month);
			cell.toggleClass("is-selected", day === this.selectedDay);

			const head = el(cell, "div", "lam-cell-head");
			el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

			const slice = daySlice(day, events, tasks);
			renderDayMarks(cell, [...slice.allDay, ...slice.timed], slice.tasks, this.tasksColor(), {
				done: (event) => this.host.isEventDone(event),
				cap: this.host.settings.markersPerDay,
				icons: true,
				count: true,
			});

			// Tapping a day ONLY changes the agenda below it.
		});
	}

	/* ---------------- selection ---------------- */

	/** Select a day: swap the agenda and Upcoming, never the month layout. */
	private select(day: string): void {
		this.selectedDay = day;
		this.month = monthKey(day);
		this.redraw();
	}
}
