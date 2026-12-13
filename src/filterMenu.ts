/**
 * The header's calendar filter: one icon button, one `Menu`, and the same saved
 * show/hide flags the settings page writes.
 *
 * Both views (the sidebar and the full panel) draw this button next to the
 * reload icon, in their own header row. Tapping it opens an Obsidian `Menu` —
 * a native popover on desktop, a native sheet on mobile — listing every calendar
 * Lam reads, GROUPED BY WHERE IT COMES FROM and in the order the settings page
 * draws them: a `Vault files` section (the `.ics` files in the calendar folder,
 * then the additional calendar files), then `Lam` with the own calendar, then one
 * section per CalDAV server, headed by the server's name (its host when the name
 * is empty) and holding that server's calendars. Each heading is a
 * non-interactive label row (`setIsLabel`), so Obsidian styles it; sections are
 * separated by separators, and a section with no calendars is left out
 * altogether.
 *
 * Each calendar row is checkable, says the calendar's name and carries its
 * colour as a `●` dot in the row's title (a `DocumentFragment`; a native menu
 * with no DOM of its own still shows the same `●`, just uncoloured).
 *
 * A tick writes the SAME `settings.calendars[key].show` flag a settings toggle
 * writes and redraws both views, so the menu and the settings page can never
 * disagree — there is one source of truth, not a second list to keep in sync.
 * Under the calendars sit "Show all" / "Hide all".
 *
 * Since 0.6.12 the vault's TASKS are a calendar too — the `Tasks` row under
 * `Lam`, beside the own one — so the separate "Tasks" tick is gone: the same row
 * shows and hides them, and it carries their colour. A panel also offers "Show
 * only …" under that section, which sets its TEMPORARY single-calendar filter
 * (the one an opened `.ics` file sets) to that calendar — so Tasks can be shown
 * on their own, with no events around them.
 *
 * A `Menu` closes as soon as an item is clicked (and on mobile the sheet closes
 * on every tap), so the menu is simply drawn again at the same position after
 * each tick: several toggles in a row are the whole point of it.
 *
 * The temporary single-calendar filter from opening an `.ics` file (see
 * `openFile.ts`) keeps precedence: while it is on, the menu's first line says
 * `Showing only: <name>` and offers **Clear**, rather than pretending the saved
 * flags decide what is drawn.
 */

import { Menu, type MenuPositionDef } from "obsidian";
import {
	anyCalendarHidden,
	filterSections,
	OWN_SECTION_TITLE,
	setAllCalendarsShown,
	setCalendarShown,
	type FilterEntry,
	type FilterSection,
} from "./sources";
import { iconButton, type LamHost } from "./view";

/**
 * How long to wait before drawing the menu again after a tick, in ms: the
 * platform is still closing the old one (a native popover, or the mobile
 * sheet), and a menu cannot be shown twice at once.
 */
const REOPEN_DELAY_MS = 50;

/** The temporary one-calendar filter a full panel can be showing. */
export interface FilterOverride {
	/** The calendar's name, as the `.ics` chip in the header says it. */
	name: string;
	/** Drop the filter and redraw — never touches a saved show/hide flag. */
	clear: () => void;
}

/**
 * The filter icon button: lucide `filter`, aria-label `Calendars`, and the
 * active (accent) state while any calendar is saved as hidden. `override` is
 * read each time the menu opens, so a filter cleared meanwhile is gone from it.
 */
export function calendarFilterButton(
	parent: HTMLElement,
	host: LamHost,
	override: () => FilterOverride | null,
	showOnly?: (entry: FilterEntry) => void,
): HTMLButtonElement {
	const button: HTMLButtonElement = iconButton(parent, "filter", "Calendars", () => {
		openFilterMenu(host, positionFor(button), override, showOnly);
	});
	button.toggleClass("is-active", anyCalendarHidden(host.settings.calendars));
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
function openFilterMenu(
	host: LamHost,
	position: MenuPositionDef,
	override: () => FilterOverride | null,
	showOnly?: (entry: FilterEntry) => void,
): void {
	let menu: Menu | null = null;

	/** Every calendar Lam reads, grouped by source, read fresh for each opening. */
	function sections(): FilterSection[] {
		return filterSections({
			calendarFolder: host.settings.calendarFolder,
			extraFiles: host.settings.extraFiles,
			vaultPaths: host.vaultPaths(),
			stored: host.settings.calendars,
			servers: host.settings.servers,
		});
	}

	/** The same calendars as one flat list — what "Show all" / "Hide all" act on. */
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
		// The position is the one the button had when it was tapped: redrawing the
		// view replaces the button element, so it is captured once, up front.
		const filter = override();
		if (filter) {
			next.addItem((item) =>
				item.setTitle(`Showing only: ${filter.name}`).setIsLabel(true).setDisabled(true),
			);
			next.addItem((item) =>
				item.setTitle("Clear").setIcon("x").onClick(() => {
					filter.clear();
					menu?.hide();
				}),
			);
			next.addSeparator();
		}

		for (const section of sections()) {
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
			// "Show only" is the panel's temporary filter, which is not a saved flag:
			// it is offered for Lam's own two calendars (the own one and Tasks),
			// where looking at one alone is what the section is for.
			if (showOnly && section.title === OWN_SECTION_TITLE) {
				for (const entry of section.entries) {
					next.addItem((item) =>
						item.setTitle(`Show only ${entry.name}`).setIcon("filter").onClick(() => {
							menu?.hide();
							showOnly(entry);
						}),
					);
				}
			}
			next.addSeparator();
		}

		next.addItem((item) =>
			item.setTitle("Show all").onClick(() => {
				void commit(() => {
					host.settings.calendars = setAllCalendarsShown(
						host.settings.calendars,
						entries(),
						true,
					);
				});
			}),
		);
		next.addItem((item) =>
			item.setTitle("Hide all").onClick(() => {
				void commit(() => {
					host.settings.calendars = setAllCalendarsShown(
						host.settings.calendars,
						entries(),
						false,
					);
				});
			}),
		);

		next.showAtPosition(position);
	}

	show();
}
