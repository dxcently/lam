/**
 * The right-sidebar view: ONE month plus the selected day's agenda.
 *
 * Compact by design — it is a glance, not a workspace. A single month grid,
 * and tapping a day only refills that day's agenda and the Upcoming list under
 * it: it never opens the full panel and never moves it. The full calendar lives
 * in `panel.ts` and is one header button away.
 *
 * Visually it is meant to disappear into Obsidian: one header row we draw
 * ourselves (`‹ month ›` plus icons, never a native `nav-header` — Obsidian
 * moves those into the mobile navbar), cells and rows with NO fills (hairlines
 * only, a selected day is an accent hairline box), and the only mark on a day is
 * its number plus one row of up to six small marks — five and a faint `+` when
 * the day holds more (0.6.15; three was the cap before).
 *
 * Events and tasks come from the plugin's single data layer (`LamHost`), so
 * this view and the panel show the same thing for the same day. Since 0.6.4 the
 * header also carries the calendar filter icon: one menu that ticks the saved
 * show/hide flag of any calendar, without opening settings (`filterMenu.ts`).
 *
 * Since 0.6.5 the header carries two more things: a **search** icon that opens
 * one field under the header and, while it has text, narrows the month's dots,
 * the agenda and Upcoming to what matches (`search.ts` — the panel has the same
 * field, with its own query), and a month label that opens "Go to date", which
 * jumps the mini-month and selects the day chosen.
 *
 * Since 0.6.8 both lists under the grid are drawn as Org-agenda-like rows with
 * task checkboxes (`view.ts`'s one shared row renderer), not as compact chips,
 * and a day agenda that starts at today opens with a **High priority** section.
 * The month grid itself is unchanged: no bars, no dots beyond its one row of
 * six marks — but it grows a narrow leading column of week numbers when "Show
 * week numbers" is on (0.6.14).
 */

import type { WorkspaceLeaf } from "obsidian";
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
import { MARK_SLOTS } from "../marks";
import { daySlice, upcomingDays, type EventIndex } from "../model";
import { filterEvents, filterTasks } from "../search";
import { tasksColor } from "../sources";
import {
	GoToDateModal,
	HeaderSearch,
	VIEW_TYPE_LAM,
	LamViewBase,
	clickable,
	dayHasRows,
	dayHeadingNotes,
	distanceSuffix,
	el,
	headerRow,
	iconButton,
	listTasks,
	renderDayMarks,
	renderDayRows,
	renderHighPrioritySection,
	renderSyncNote,
	todayIcon,
	watchLongPress,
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

	/** The month grid plus the span Upcoming looks ahead — the events needed. */
	visibleRange(): { from: string; to: string } {
		const days = monthGrid(this.month, this.host.settings.weekStart);
		const last = days[days.length - 1];
		const upcoming = addDays(this.selectedDay, this.host.settings.upcomingRangeDays);
		return { from: days[0], to: upcoming > last ? upcoming : last };
	}

	protected renderView(root: HTMLElement): void {
		this.renderHeader(root);
		// The search field sits in a row of its own, under the header (0.6.5).
		this.search.row(root);
		const body = el(root, "div", "lam-sidebar-body");
		this.bodyEl = body;
		this.renderBody(body);
	}

	/**
	 * What is under the header: the mini-month, the selected day's agenda and
	 * Upcoming — all three narrowed to the search query, so a query hides a day
	 * from the month's dots exactly as it hides it from the agenda.
	 */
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
		// The mini-month keeps every event, done ones included (a grid is not a list);
		// the two lists below it obey the header filter, and Upcoming's scan asks the
		// same rows the lists will draw (so it never shows a heading over nothing).
		const keep = (day: string): boolean => dayHasRows(this.host, day, events, tasks, filter);

		const month = el(root, "div", "lam-sidebar-month");
		this.renderCompactMonth(month, events, tasks);

		const scroll = el(root, "div", "lam-scroll lam-sidebar-scroll");
		// `lam-rows-edged` is the sidebar's own row treatment (0.6.20): the rows in
		// this container and in each Upcoming day wear a 3px colour edge down their
		// left side instead of their calendar's name. It is a class on the LIST, not a
		// second renderer — the shared one writes `--lam-row-edge` and `styles.css`
		// draws it here only. The panel's Agenda and day lists keep their names.
		const agenda = el(scroll, "div", "lam-sidebar-agenda lam-rows-edged");
		// The High priority section sits at the top of the day agenda, and only
		// when that agenda starts at today — an agenda for a day next week has no
		// business claiming what is urgent now. It is never drawn for "Overdue",
		// which is a list of overdue tasks and nothing else.
		const skip =
			this.selectedDay === todayYmd() && filter.when !== "overdue"
				? renderHighPrioritySection(this.host, agenda, this.search.query)
				: undefined;
		// The agenda is one day, so that day always opens its week (0.6.14).
		renderDayRows(this.host, agenda, this.selectedDay, events, tasks, true, skip, false, true, filter);

		// Upcoming is the same list, day after day — the same rows, not chips.
		const upcoming = el(scroll, "div", "lam-upcoming");
		el(upcoming, "div", "lam-section-title", "Upcoming");
		// The range is a setting (0.6.9): a quiet week is skipped, so how far ahead
		// to keep looking is the user's call.
		const range = this.host.settings.upcomingRangeDays;
		const days = upcomingDays(this.selectedDay, UPCOMING_LIMIT, events, tasks, range, keep);
		if (days.length === 0) {
			el(upcoming, "div", "lam-empty", `Nothing in the next ${range} days.`);
		}
		let shownWeek = -1;
		for (const day of days) {
			const group = el(upcoming, "div", "lam-upcoming-day lam-rows-edged");
			const head = el(group, "div", "lam-upcoming-head");
			const label = clickable(
				head,
				"div",
				"lam-upcoming-day-label",
				() => this.select(day),
				compactDayLabel(day),
			);
			// The week number only on the first day of each week this list reaches
			// (0.6.14); a plain label is not a flex row, so the note brings its space.
			const week = weekNumber(day, this.host.settings.weekStart);
			dayHeadingNotes(this.host, label, day, week !== shownWeek, " ");
			shownWeek = week;
			// How far off the day is, after its date (0.6.9): "Wed 16 Dec · in 3 d." —
			// faint, or orange inside the warning window.
			distanceSuffix(label, day, this.host.settings.deadlineWarningDays, " ");
			renderDayRows(this.host, group, day, events, tasks, false, undefined, false, false, filter);
		}
	}

	/**
	 * Re-draw only what is under the header. A search keystroke goes through
	 * here: the field is not touched, so focus and the caret stay where they are.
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

	/* ---------------- header ---------------- */

	/**
	 * One row we draw ourselves: `‹ Month YYYY ›` on the left, the actions on the
	 * right. Deliberately not a native `nav-header` — on mobile Obsidian relocates
	 * a `nav-header` into the mobile navbar, which strands the icon buttons at the
	 * bottom of the pane, far from the month they act on.
	 *
	 * The filter icon (`filterMenu.ts`) is the whole filter (0.6.16): kinds, the
	 * list-only "When" choice, the status ticks and every calendar's saved
	 * show/hide flag — plus Refresh and Reset filters. The reload icon that used
	 * to sit beside it is gone.
	 *
	 * Since 0.6.5 the month label is a control — "Go to date", which jumps the
	 * mini-month to the day chosen and selects it — and the search icon sits
	 * beside the filter icon, opening one field under this header.
	 */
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

	/** The month label: "Go to date", jumping the mini-month and selecting the day. */	private goToDate(): void {
		new GoToDateModal(this.app, this.selectedDay, (day) => this.select(day)).open();
	}

	/** The Tasks calendar's colour — what marks a task as that calendar's (0.6.12). */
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
		const days = monthGrid(this.month, weekStart);
		days.forEach((day, index) => {
			if (weekColumn && index % 7 === 0) {
				el(grid, "div", "lam-week-num", String(weekNumber(day, weekStart)));
			}
			// A tap selects the day; a double click — or a press-and-hold on touch —
			// makes an all-day event on it. `consumePress` swallows the click that
			// ends the press, so one gesture never does both.
			let consumePress = (): boolean => false;
			const cell = clickable(grid, "div", "lam-cell lam-compact-cell", () => {
				if (consumePress()) return;
				this.select(day);
			});
			consumePress = watchLongPress(cell, () => this.host.createEvent({ day, allDay: true }));
			cell.dataset.day = day;
			cell.toggleClass("is-outside", monthKey(day) !== this.month);
			cell.toggleClass("is-today", day === todayYmd());
			cell.toggleClass("is-selected", day === this.selectedDay);

			const head = el(cell, "div", "lam-cell-head");
			el(head, "span", "lam-day-num", String(Number(day.slice(8, 10))));

			const slice = daySlice(day, events, tasks);
			// Events are round dots in their calendar's colour, tasks are round rings in
			// the Tasks calendar's (0.6.12, round again since 0.6.13): the two kinds
			// read as two calendars. The mini-month's cells have room for a row of six
			// marks (0.6.15), and a day with more items shows five and a `+`.
			renderDayMarks(
				cell,
				[...slice.allDay, ...slice.timed],
				slice.tasks,
				this.tasksColor(),
				(event) => this.host.isEventDone(event),
				MARK_SLOTS,
			);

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
