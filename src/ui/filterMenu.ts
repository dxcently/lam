/** The header's filter menu. */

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

/** `● <name>`, the dot in the calendar's own colour, and where else it lives. */
function titleWithDot(entry: FilterEntry): DocumentFragment {
	const fragment = createFragment();
	const line = createDiv({ cls: "lam-menu-row" });
	line.style.setProperty("white-space", "normal");
	const dot = createSpan({ text: "● " });
	dot.style.color = entry.color;
	line.appendChild(dot);
	line.appendChild(document.createTextNode(entry.name));
	if (entry.note) {
		const note = createDiv({ cls: "lam-menu-note", text: entry.note });
		note.style.setProperty("white-space", "normal");
		line.appendChild(note);
	}
	fragment.appendChild(line);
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
			// A vault export of a server calendar is that same calendar, not a second one.
			vaultUids: (path) => host.calendarUids(path),
			cache: host.settings.cache,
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

		// One card per group: the separator above it, then its heading, then its own
		// items. The next group's separator closes it, so no heading splits a card.
		let started = false;
		function group(heading: string, fill: () => void): void {
			if (started) next.addSeparator();
			started = true;
			next.addItem((item) => item.setTitle(heading).setIsLabel(true));
			fill();
		}

		// Show — the two kinds.
		group("Show", () => {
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
		});

		// When — one choice, view-level, never saved.
		group("When", () => {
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
		});

		// Status — open and done.
		group("Status", () => {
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
		});

		// Calendars — its own card, then one card per group of calendars.
		const grouped = sections();
		group("Calendars", () => {
			if (grouped.length === 0) {
				next.addItem((item) => item.setTitle("No calendars yet").setIsLabel(true));
			}
		});
		for (const section of grouped) {
			group(section.title, () => {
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
			});
		}

		// The two actions, in one card of their own.
		next.addSeparator();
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
