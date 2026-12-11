/**
 * The right-sidebar view: ONE month plus the selected day's agenda.
 *
 * Compact by design — it is a glance, not a workspace. A single month grid,
 * and tapping a day only refills that day's agenda and the Upcoming list under
 * it: it never opens the full panel and never moves it. The full calendar lives
 * in `panel.ts` and is one header button away.
 *
 * Visually it is meant to disappear into Obsidian: the header is Obsidian's own
 * `nav-header` markup (icon buttons, the month as plain text), cells have no
 * fill, and the only mark on a day is its number plus at most three small dots.
 *
 * Events and tasks come from the plugin's single data layer (`LamHost`), so
 * this view and the panel show the same thing for the same day.
 */

import { addDays, addMonths, monthGrid, monthKey, monthLabel, todayYmd, weekdayHeaders } from "./dates";
import { daySlice, upcomingDays, type EventIndex } from "./model";
import {
	VIEW_TYPE_LAM,
	LamViewBase,
	compactDayLabel,
	el,
	iconButton,
	navButtons,
	renderDayChips,
	renderDayMarks,
	renderDayRows,
} from "./view";
import type { TaskInstance } from "./types";

/** How many days with items the Upcoming list shows after the selected day. */
const UPCOMING_LIMIT = 7;
/** How far ahead Upcoming looks before it stops filling. */
const UPCOMING_SPAN = 60;

export class LamSidebarView extends LamViewBase {
	/** The `YYYY-MM` on screen — exactly one month at a time. */
	private month: string = monthKey(todayYmd());
	/** The day whose agenda is shown; today until the user taps another. */
	private selectedDay: string = todayYmd();

	getViewType(): string {
		return VIEW_TYPE_LAM;
	}

	getDisplayText(): string {
		return "Làm";
	}

	getIcon(): string {
		return "calendar-days";
	}

	/** The month grid plus the span Upcoming looks ahead — the events needed. */
	visibleRange(): { from: string; to: string } {
		const days = monthGrid(this.month, this.host.settings.weekStartsMonday);
		const last = days[days.length - 1];
		const upcoming = addDays(this.selectedDay, UPCOMING_SPAN);
		return { from: days[0], to: upcoming > last ? upcoming : last };
	}

	protected renderView(root: HTMLElement): void {
		this.renderHeader(root);
		const events = this.host.getEventIndex(this.visibleRange());
		const tasks = this.host.getTaskIndex();

		const month = el(root, "div", "lam-sidebar-month");
		this.renderCompactMonth(month, events, tasks);

		const scroll = el(root, "div", "lam-scroll lam-sidebar-scroll");
		const agenda = el(scroll, "div", "lam-sidebar-agenda");
		renderDayRows(this.host, agenda, this.selectedDay, events, tasks, true);

		const upcoming = el(scroll, "div", "lam-upcoming");
		el(upcoming, "div", "lam-section-title", "Upcoming");
		const days = upcomingDays(this.selectedDay, UPCOMING_LIMIT, events, tasks, UPCOMING_SPAN);
		if (days.length === 0) {
			el(upcoming, "div", "lam-empty", "Nothing in the next 60 days.");
		}
		for (const day of days) {
			const group = el(upcoming, "div", "lam-upcoming-day");
			const head = el(group, "div", "lam-upcoming-head");
			const label = el(head, "button", "lam-upcoming-day-label", compactDayLabel(day));
			label.addEventListener("click", () => this.select(day));
			const list = el(group, "div", "lam-upcoming-items");
			renderDayChips(this.host, list, daySlice(day, events, tasks), Number.POSITIVE_INFINITY);
		}
	}

	/* ---------------- header ---------------- */

	/**
	 * A native pane header: Obsidian's own `nav-header` markup, icon buttons in
	 * `nav-buttons-container`, and the month as plain text. No bespoke buttons.
	 */
	private renderHeader(root: HTMLElement): void {
		const header = el(root, "div", "nav-header lam-header");
		const nav = navButtons(header);
		iconButton(nav, "chevron-left", "Previous month", () => this.step(-1));
		iconButton(nav, "chevron-right", "Next month", () => this.step(1));
		iconButton(nav, "calendar", "Today", () => this.select(todayYmd()));
		el(header, "div", "lam-range", monthLabel(this.month));

		const actions = navButtons(header, "lam-header-end");
		iconButton(actions, "refresh-cw", "Reload calendar files", () => {
			void this.host.refreshCalendars();
		});
		iconButton(actions, "maximize-2", "Open full calendar", () => {
			void this.host.openPanel();
		});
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
		const weekdays = el(parent, "div", "lam-weekday-row");
		for (const label of weekdayHeaders(this.host.settings.weekStartsMonday)) {
			el(weekdays, "div", "lam-weekday", label);
		}

		const grid = el(parent, "div", "lam-month-grid lam-compact-grid");
		for (const day of monthGrid(this.month, this.host.settings.weekStartsMonday)) {
			const cell = el(grid, "button", "lam-cell lam-compact-cell");
			cell.dataset.day = day;
			cell.toggleClass("is-outside", monthKey(day) !== this.month);
			cell.toggleClass("is-today", day === todayYmd());
			cell.toggleClass("is-selected", day === this.selectedDay);

			const head = el(cell, "div", "lam-cell-head");
			el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

			const slice = daySlice(day, events, tasks);
			// Events are dots in their calendar's colour, tasks are rings.
			renderDayMarks(cell, [...slice.allDay, ...slice.timed], slice.tasks);

			// Tapping a day ONLY changes the agenda below it.
			cell.addEventListener("click", () => this.select(day));
		}
	}

	/* ---------------- selection ---------------- */

	/** Select a day: swap the agenda and Upcoming, never the month layout. */
	private select(day: string): void {
		this.selectedDay = day;
		this.month = monthKey(day);
		this.redraw();
	}
}
