/**
 * The header's filter menu: one icon button, one `Menu`, and every filter Lam
 * has — in four sections, then two actions.
 *
 * Both views (the sidebar and the full panel) draw this button in their own
 * header row, and since 0.6.16 it is the ONLY filter control there: the reload
 * icon is gone, and "Refresh" lives in this menu.
 *
 *   Show      checkable **Events** and **Tasks** — the two KINDS. Events is
 *             `settings.showEvents`, Tasks is the Tasks calendar's own `show`
 *             flag (which is why there is no "Tasks" row in the calendar list
 *             any more); hiding a kind hides it in the grids too, exactly as the
 *             Tasks calendar always did.
 *   When      single choice — All (the default), Today, This week (following the
 *             week-start setting), Next 7 days, Overdue — drawn as a check on
 *             the active row. It narrows the LIST surfaces only (the sidebar's
 *             agenda and Upcoming, the panel's Agenda and day lists, every
 *             ```lam``` block); the Month/Year/Week/Day grids ignore it. It is
 *             VIEW-level and never saved: each view starts on All when it opens.
 *   Status    checkable **Open** and **Done** (`settings.showOpen`,
 *             `settings.showDone` — the old "Show done items" setting, which is
 *             where that row went). Lists only: a grid keeps drawing a done
 *             event, faded.
 *   Calendars the calendars Lam reads, GROUPED BY SOURCE and in the settings
 *             page's order: a `Vault files` section, then `Lam` with the own
 *             calendar, then one section per CalDAV server headed by its host.
 *             Each row is checkable and carries its colour as a `●` dot in the
 *             row's title. A tick writes the SAME `settings.calendars[key].show`
 *             flag a settings toggle writes, so the two can never disagree.
 *
 * Then **Refresh** (re-read the calendars and run a publish round — what the
 * removed header button and the removed "Publish now" row did) and **Reset
 * filters** (both kinds on, When back to All, Open on, Done off, every calendar
 * shown).
 *
 * The temporary single-calendar filter an opened `.ics` file sets is NOT here
 * (0.6.16 removed the "Showing only …" rows): the header's chip with its `✕` is
 * the one way to see and clear it.
 *
 * A `Menu` closes as soon as an item is clicked (and on mobile the sheet closes
 * on every tap), so the menu is simply drawn again at the same position after
 * each tick: several toggles in a row are the whole point of it.
 */

import { Menu, type MenuPositionDef } from "obsidian";
import { WHEN_OPTIONS, filterIsActive, type WhenFilter } from "../filter";
import {
	filterSections,
	setAllCalendarsShown,
	setCalendarShown,
	tasksShown,
	TASKS_KEY,
	type FilterEntry,
	type FilterSection,
} from "../sources";
import { ownFilePath } from "../own";
import { iconButton, type LamHost } from "./view";

/**
 * How long to wait before drawing the menu again after a tick, in ms: the
 * platform is still closing the old one (a native popover, or the mobile
 * sheet), and a menu cannot be shown twice at once.
 */
const REOPEN_DELAY_MS = 50;

/** What the menu needs from the view that owns it. */
export interface FilterMenuView {
	/** The view-level "When" choice — never persisted. */
	readonly when: WhenFilter;
	/** Set it and redraw this view only. */
	setWhen(when: WhenFilter): void;
	/** Redraw this view in place. */
	redraw(): void;
}

/**
 * The filter icon button: lucide `filter`, aria-label `Filters`, and the accent
 * "active" state whenever anything differs from the defaults — a kind or a
 * status off, a calendar hidden, or a When other than All.
 */
export function calendarFilterButton(
	parent: HTMLElement,
	host: LamHost,
	view: FilterMenuView,
): HTMLButtonElement {
	const button: HTMLButtonElement = iconButton(parent, "filter", "Filters", () => {
		openFilterMenu(host, view, positionFor(button));
	});
	button.toggleClass("is-active", filterIsActive(host.settings, view.when));
	return button;
}

/** Where the menu opens: under the button, as wide as it. */
function positionFor(anchor: HTMLElement): MenuPositionDef {
	const rect = anchor.getBoundingClientRect();
	return { x: rect.left, y: rect.bottom, width: rect.width, overlap: false };
}

/** `● <name>`, the dot in the calendar's own colour. */
function titleWithDot(entry: FilterEntry): DocumentFragment {
	const fragment = createFragment();
	const dot = createSpan({ text: "● " });
	dot.style.color = entry.color;
	fragment.appendChild(dot);
	fragment.appendChild(document.createTextNode(entry.name));
	return fragment;
}

/** Open the filter menu, and keep it open across any number of ticks. */
function openFilterMenu(host: LamHost, view: FilterMenuView, position: MenuPositionDef): void {
	let menu: Menu | null = null;

	/** Every calendar Lam reads, grouped by source, read fresh for each opening. */
	function sections(): FilterSection[] {
		return filterSections({
			sources: host.settings.sources,
			vaultPaths: host.vaultPaths(),
			stored: host.settings.calendars,
			servers: host.settings.servers,
			// Lam's own file is its own section, never one of the vault files.
			ownFile: ownFilePath(host.settings.ownCalendarFile),
		});
	}

	/** The same calendars as one flat list — what "Reset filters" shows again. */
	function entries(): FilterEntry[] {
		return sections().flatMap((section) => section.entries);
	}

	/** Draw the menu again at the same spot once the platform has closed the old one. */
	function reopen(): void {
		menu?.hide();
		menu = null;
		window.setTimeout(() => show(), REOPEN_DELAY_MS);
	}

	/** Apply a change to the settings, save it, redraw both views, reopen the menu. */
	async function commit(change: () => void): Promise<void> {
		change();
		await host.saveSettings();
		host.renderViews();
		reopen();
	}

	function show(): void {
		const next = new Menu();
		menu = next;

		// Show — the two kinds.
		next.addItem((item) => item.setTitle("Show").setIsLabel(true));
		next.addItem((item) =>
			item
				.setTitle("Events")
				.setChecked(host.settings.showEvents)
				.onClick(() => {
					void commit(() => {
						host.settings.showEvents = !host.settings.showEvents;
					});
				}),
		);
		next.addItem((item) =>
			item
				.setTitle("Tasks")
				.setChecked(tasksShown(host.settings.calendars))
				.onClick(() => {
					void commit(() => {
						const current = host.settings.calendars[TASKS_KEY];
						host.settings.calendars = setCalendarShown(
							host.settings.calendars,
							{ key: TASKS_KEY, color: current?.color ?? "" },
							!tasksShown(host.settings.calendars),
						);
					});
				}),
		);
		next.addSeparator();

		// When — one choice, view-level, never saved.
		next.addItem((item) => item.setTitle("When").setIsLabel(true));
		for (const option of WHEN_OPTIONS) {
			next.addItem((item) =>
				item
					.setTitle(option.label)
					.setChecked(view.when === option.value)
					.onClick(() => {
						view.setWhen(option.value);
						reopen();
					}),
			);
		}
		next.addSeparator();

		// Status — open and done.
		next.addItem((item) => item.setTitle("Status").setIsLabel(true));
		next.addItem((item) =>
			item
				.setTitle("Open")
				.setChecked(host.settings.showOpen)
				.onClick(() => {
					void commit(() => {
						host.settings.showOpen = !host.settings.showOpen;
					});
				}),
		);
		next.addItem((item) =>
			item
				.setTitle("Done")
				.setChecked(host.settings.showDone)
				.onClick(() => {
					void commit(() => {
						host.settings.showDone = !host.settings.showDone;
					});
				}),
		);
		next.addSeparator();

		// Calendars — the one grouped list, each row a saved show/hide flag.
		const grouped = sections();
		next.addItem((item) => item.setTitle("Calendars").setIsLabel(true));
		for (const section of grouped) {
			// A non-interactive label row: Obsidian styles it as a heading, and it
			// cannot be ticked or focused like the calendars under it.
			next.addItem((item) => item.setTitle(section.title).setIsLabel(true));
			for (const entry of section.entries) {
				next.addItem((item) =>
					item
						.setTitle(titleWithDot(entry))
						.setChecked(entry.show)
						.onClick(() => {
							void commit(() => {
								host.settings.calendars = setCalendarShown(
									host.settings.calendars,
									entry,
									!entry.show,
								);
							});
						}),
				);
			}
		}
		if (grouped.length === 0) {
			next.addItem((item) => item.setTitle("No calendars yet").setIsLabel(true));
		}
		next.addSeparator();

		// The two actions at the bottom.
		next.addItem((item) =>
			item
				.setTitle("Refresh")
				.setIcon("refresh-cw")
				.onClick(() => {
					menu?.hide();
					menu = null;
					void host.refreshCalendars().then(() => host.publishOwn());
				}),
		);
		next.addItem((item) =>
			item
				.setTitle("Reset filters")
				.setIcon("rotate-ccw")
				.onClick(() => {
					view.setWhen("all");
					host.settings.showEvents = true;
					host.settings.showOpen = true;
					host.settings.showDone = false;
					host.settings.calendars = setAllCalendarsShown(host.settings.calendars, entries(), true);
					menu?.hide();
					menu = null;
					void host.saveSettings().then(() => host.renderViews());
				}),
		);

		next.showAtPosition(position);
	}

	show();
}
