/** The header's filter sheet: one modal that stays open while you tick things. */

import { Modal, ToggleComponent } from "obsidian";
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
import { fitModal } from "./modalFit";
import { clickable, el, iconButton, lamModalShell, type LamHost } from "./view";

/** What the sheet needs from the view that owns it. */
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
		openFilterSheet(host, view);
	});
	button.toggleClass("is-active", filterIsActive(host.settings, view.when));
	return button;
}

/** The sheet on screen, if there is one: it opens once and stays open. */
let openSheet: FilterSheet | null = null;

/** Open the filter sheet. It stays open until the user closes it. */
export function openFilterSheet(host: LamHost, view: FilterMenuView): void {
	if (openSheet) return;
	const sheet = new FilterSheet(host, view);
	openSheet = sheet;
	sheet.open();
}

/** One switch in the sheet, with the row it stands for: `sync` re-reads it. */
interface SheetSwitch {
	component: ToggleComponent;
	value(): boolean;
}

/** The filter sheet: Show, Status, When, every calendar, Reset and Refresh — one
 *  modal, drawn once, whose own rows are updated in place as things change. No tick
 *  closes it, and the colour dots are Lam's own (a native menu would drop them). */
class FilterSheet extends Modal {
	private readonly host: LamHost;
	private readonly view: FilterMenuView;
	/** The switches drawn, so a change — or a Reset — updates them where they stand. */
	private readonly switches: SheetSwitch[] = [];
	/** The "When" chips, by the choice each one stands for. */
	private readonly chips = new Map<WhenFilter, HTMLElement>();
	/** The calendars as one flat list — what "Reset filters" shows again. */
	private entries: FilterEntry[] = [];

	constructor(host: LamHost, view: FilterMenuView) {
		super(host.app);
		this.host = host;
		this.view = view;
	}

	onOpen(): void {
		this.setTitle("Filters");
		this.contentEl.addClass("lam-modal", "lam-filter-sheet");
		lamModalShell(this);
		this.render();
		fitModal(this);
	}

	onClose(): void {
		if (openSheet === this) openSheet = null;
		this.switches.length = 0;
		this.chips.clear();
		this.contentEl.empty();
	}

	/** Draw the whole sheet, once: every row after this is updated in place. */
	private render(): void {
		const content = this.contentEl;
		const kinds = el(content, "div", "lam-filter-kinds");

		// Show and Status: one labelled line each, a switch per kind.
		this.kindLine(kinds, "Show", [
			{
				label: "Events",
				value: () => this.host.settings.showEvents,
				set: (next) => {
					this.host.settings.showEvents = next;
				},
			},
			{
				label: "Tasks",
				value: () => tasksShown(this.host.settings.calendars),
				set: (next) => {
					const current = this.host.settings.calendars[TASKS_KEY];
					this.host.settings.calendars = setCalendarShown(
						this.host.settings.calendars,
						{ key: TASKS_KEY, color: current?.color ?? "" },
						next,
					);
				},
			},
		]);
		this.kindLine(kinds, "Status", [
			{
				label: "Open",
				value: () => this.host.settings.showOpen,
				set: (next) => {
					this.host.settings.showOpen = next;
				},
			},
			{
				label: "Done",
				value: () => this.host.settings.showDone,
				set: (next) => {
					this.host.settings.showDone = next;
				},
			},
		]);

		// When — one choice, view-level, never saved.
		const when = el(kinds, "div", "lam-filter-line");
		el(when, "span", "lam-filter-name", "When");
		const chipRow = el(when, "span", "lam-filter-chips");
		for (const option of WHEN_OPTIONS) {
			const chip = clickable(chipRow, "span", "lam-filter-chip", () => {
				this.view.setWhen(option.value);
				this.sync();
			}, option.label);
			this.chips.set(option.value, chip);
		}

		// Calendars — one list, the colour dot and its own switch per calendar.
		const grouped = this.sections();
		this.entries = grouped.flatMap((section) => section.entries);
		const box = el(content, "div", "lam-filter-calendars");
		el(box, "div", "lam-filter-name", "Calendars");
		if (grouped.length === 0) {
			el(box, "div", "lam-empty", "No calendars yet.");
		}
		// A heading only says something when there is more than one origin to tell
		// apart; with one, the list is just a list.
		const headings = grouped.length > 1;
		for (const section of grouped) {
			if (headings) el(box, "div", "lam-filter-group", section.title);
			for (const entry of section.entries) this.calendarLine(box, entry);
			if (section.entries.length === 0) this.emptyLine(box);
		}

		const actions = el(content, "div", "lam-filter-actions");
		const reset = clickable(actions, "button", "lam-filter-action", () => {
			void this.reset();
		}, "Reset filters");
		reset.setAttribute("type", "button");
		const refresh = clickable(actions, "button", "lam-filter-action", () => {
			void this.refresh();
		}, "Refresh");
		refresh.setAttribute("type", "button");

		this.sync();
	}

	/** One labelled line of kind switches: "Show  [Events ⚫] [Tasks ⚫]". */
	private kindLine(
		parent: HTMLElement,
		name: string,
		rows: { label: string; value: () => boolean; set: (next: boolean) => void }[],
	): void {
		const line = el(parent, "div", "lam-filter-line");
		el(line, "span", "lam-filter-name", name);
		const group = el(line, "span", "lam-filter-switches");
		for (const row of rows) {
			const box = el(group, "span", "lam-filter-switch");
			el(box, "span", "lam-filter-label", row.label);
			const component = new ToggleComponent(box);
			component.setValue(row.value());
			component.onChange((value) => {
				row.set(value);
				void this.commit();
			});
			this.switches.push({ component, value: row.value });
		}
	}

	/** A server nothing was chosen from yet: say so, and offer the page that fixes it. */
	private emptyLine(parent: HTMLElement): void {
		const line = el(parent, "div", "lam-filter-calendar");
		el(line, "span", "lam-filter-calendar-text lam-filter-note", "No calendars loaded yet");
		const open = clickable(line, "button", "lam-filter-action lam-filter-setup", () => {
			this.close();
			this.host.openSettings();
		}, "Set up");
		open.setAttribute("type", "button");
	}

	/** One calendar: its colour dot, its name, and its own switch. */
	private calendarLine(parent: HTMLElement, entry: FilterEntry): void {
		const line = el(parent, "div", "lam-filter-calendar");
		const dot = el(line, "span", "lam-filter-dot", "●");
		dot.style.color = entry.color;
		dot.setAttribute("aria-hidden", "true");
		const names = el(line, "span", "lam-filter-calendar-text");
		el(names, "span", "lam-filter-calendar-name", entry.name);
		if (entry.note) el(names, "span", "lam-filter-note", entry.note);
		const current = () => this.entryShown(entry);
		const component = new ToggleComponent(line);
		component.setValue(current());
		component.onChange((value) => {
			this.host.settings.calendars = setCalendarShown(this.host.settings.calendars, entry, value);
			entry.show = value;
			void this.commit();
		});
		this.switches.push({ component, value: current });
	}

	/** True when the calendar's row is ticked now — read off the settings, not the
	 *  snapshot the sheet was drawn from, so a Reset and a tick agree. */
	private entryShown(entry: FilterEntry): boolean {
		const { calendars } = this.host.settings;
		const own = calendars[entry.key];
		if (own) return own.show !== false;
		return entry.twinKey ? (calendars[entry.twinKey]?.show !== false) : entry.show;
	}

	/** Every calendar Lam reads, grouped by origin, read fresh for each opening. */
	private sections(): FilterSection[] {
		return filterSections({
			sources: this.host.settings.sources,
			vaultPaths: this.host.vaultPaths(),
			stored: this.host.settings.calendars,
			servers: this.host.settings.servers,
			// Lam's own file is its own section, never one of the vault files.
			ownFile: ownFilePath(this.host.settings.ownCalendarFile),
			// A vault export of a server calendar is that same calendar, not a second one.
			vaultUids: (path) => this.host.calendarUids(path),
			cache: this.host.settings.cache,
		});
	}

	/** Write a change through: save it, and redraw the views behind the sheet. */
	private async commit(): Promise<void> {
		await this.host.saveSettings();
		this.host.renderViews();
		this.sync();
	}

	/** Put every row back in step with the settings, without redrawing the sheet —
	 *  so the sheet keeps its scroll and its place. */
	private sync(): void {
		for (const item of this.switches) {
			const value = item.value();
			if (item.component.getValue() !== value) item.component.setValue(value);
		}
		for (const [value, chip] of this.chips) {
			chip.toggleClass("is-selected", this.view.when === value);
			chip.setAttribute("aria-pressed", String(this.view.when === value));
		}
	}

	private async reset(): Promise<void> {
		this.view.setWhen("all");
		this.host.settings.showEvents = true;
		this.host.settings.showOpen = true;
		this.host.settings.showDone = false;
		this.host.settings.calendars = setAllCalendarsShown(this.host.settings.calendars, this.entries, true);
		for (const entry of this.entries) entry.show = true;
		await this.commit();
	}

	private async refresh(): Promise<void> {
		await this.host.refreshCalendars();
		await this.host.publishOwn();
	}
}
