/**
 * Shared pieces of Lam's two views, plus the `lam` code block.
 *
 * Lam shows the same calendar twice: a compact month + agenda in the right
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
 * Lam can change two calendars: its own, and — since 0.6.0 — a server collection
 * that granted write. That modal grows Edit and Delete buttons (or "Edit series" /
 * "Delete series" for a recurring server event), and both headers grow a "+" so a
 * new event can be created on either. Every other event keeps the plain
 * "read-only" line: the exported `.ics` files are only ever read.
 *
 * Since 0.6.5 two more pieces are shared here rather than written twice: the
 * header search (`HeaderSearch` — one icon, one field under the header, and a
 * view-level query that narrows what that view draws; the matching itself is the
 * pure `search.ts`) and the "Go to date" modal (`GoToDateModal`) a tap on a
 * header's range label opens.
 *
 * Since 0.6.8 the LIST rows are shared here too: one renderer draws the sidebar's
 * day agenda and Upcoming list, the panel's Agenda and every ```lam``` block as
 * Org-agenda-like lines (`[time] title … source · when` for an event, and the
 * same starting at a task's real Obsidian checkbox). What a checkbox character
 * means, which glyph it gets and what a tap does all come from the user's Tasks
 * status table (`statuses.ts`) via `LamHost`; the labels are the pure
 * `agenda.ts`. The Week/Day grids, Month and Year are untouched by any of it.
 * Since 0.6.11 a source too wide to be a stamp on the title's line gets a second
 * line of its own under the title — one rule for every list row, decided by the
 * pure `rows.ts` and laid out by styles.css.
 *
 * Since 0.6.12 the vault's tasks are a CALENDAR — `Tasks`, beside the own one
 * (`sources.ts`) — so every surface here that marks a task as belonging to one
 * draws it in that calendar's colour: the outline under a day number, the box in
 * a chip, and the note's name on a list row. That entry's `show` flag is the one
 * switch over whether any task is drawn at all.
 *
 * Since 0.6.17 the CLOCK is one of the inputs every surface reads: an event that
 * has passed is drawn crossed out, or — when it is a deadline — as overdue, and
 * whose deadline it is lives in `passed.ts`. Nothing is stored to say so, so the
 * base view re-decides it once a minute and redraws only when a row's state
 * actually moved (`LamViewBase.tickClock`).
 */

import {
	Component,
	getIconIds,
	ItemView,
	MarkdownRenderer,
	Menu,
	Modal,
	Setting,
	TFile,
	setIcon,
	type App,
	type WorkspaceLeaf,
} from "obsidian";
import {
	dayOfYear,
	formatTime,
	isValidYmd,
	longDayLabel,
	monthName,
	todayYmd,
	weekNumber,
	weekday,
} from "../dates";
import {
	dayDistanceLabel,
	dayHeadingSeparator,
	highPriorityTasks,
	isWithinWarningWindow,
	priorityLetter,
	taskWhenLabel,
	type WhenLabel,
} from "../agenda";
import { filterSlice, listFilter, overdueInstances, overdueSlice, type ListFilter, type WhenFilter } from "../filter";
import type { FilterMenuView } from "./filterMenu";
import { descriptionMarkdown } from "../description";
import { MARK_SLOTS, MARKERS_SQUARES_CLASS, dayMarkPlan, markerColor, squareMarkers } from "../marks";
import { EventIndex, daySlice, eventTimeRange, type DaySlice } from "../model";
import { eventDueRow, type EventState } from "../passed";
import { sourcePlacement, sourceText } from "../rows";
import { matchesTask, parseQuery, type SearchQuery } from "../search";
import { accountLabel, caldavKeyParts, serverSectionTitle, tasksColor, tasksShown } from "../sources";
import { isDone } from "../tasks";
import { ownFilePath } from "../own";
import type { CalendarEvent, EventSeed, LamData, TaskInstance, TaskStatus, VaultTask } from "../types";

/** The right-sidebar view: one compact month plus that day's agenda. */
export const VIEW_TYPE_LAM = "lam-view";
/** The full calendar, opened as a tab in the main workspace area. */
export const VIEW_TYPE_LAM_PANEL = "lam-panel";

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
	/** Re-read the calendar files — and any CalDAV server — now. */
	refreshCalendars(): Promise<void>;
	/**
	 * Run a publish round now (0.6.16): the own calendar is still published
	 * automatically, but the filter menu's "Refresh" is the manual nudge the old
	 * "Publish now" settings row used to be.
	 */
	publishOwn(): Promise<void>;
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
	/**
	 * The state one event OCCURRENCE is drawn in (0.6.17): done (crossed out),
	 * overdue (a passed deadline, in red), or open — see `passed.ts`. It is decided
	 * from the clock on every render, plus the user's own tri-state mark
	 * (`done.ts`), and never written to the calendar.
	 */
	eventState(event: CalendarEvent): EventState;
	/**
	 * True when this occurrence is DRAWN crossed out: marked done from Lam (0.6.13),
	 * or passed with nothing said about it (0.6.17). The mark is Lam's own data —
	 * see `done.ts` — never a field of the calendar, so it works for a read-only
	 * calendar too.
	 */
	isEventDone(event: CalendarEvent): boolean;
	/**
	 * Mark this occurrence done, or clear the mark. Nothing is written to the
	 * calendar (or the server): the mark lives in Lam's settings, synced with the
	 * vault, and publishing ignores it.
	 */
	toggleEventDone(event: CalendarEvent): Promise<void>;
	/**
	 * The status table in force — the user's Obsidian Tasks statuses (or Tasks'
	 * defaults). A row's right-click menu lists these, by name, in this order.
	 */
	taskStatuses(): TaskStatus[];
	/**
	 * Put one status character on a task's line, for the row's status menu. A
	 * DONE-type status goes through the Tasks toggle when that toggle is what
	 * lands there, so recurrence and the ✅ date still happen.
	 */
	setTaskStatus(task: VaultTask, symbol: string): Promise<void>;
	openTask(task: VaultTask): Promise<void>;
	/** Reveal the full calendar panel, reusing its tab when it is open. */
	openPanel(): Promise<void>;
	/** Open the "new event" form for Lam's own calendar, pre-filled from `seed`. */
	createEvent(seed: EventSeed): void;
	/**
	 * Open the edit form — for an own-calendar event, or one on a server calendar
	 * Lam may write. A server event with an `RRULE` is edited as a whole series.
	 */
	editEvent(event: CalendarEvent): void;
	/** Delete one own event, or one server resource (a whole series). */
	deleteEvent(event: CalendarEvent): Promise<void>;
	/** Every `.ics` file path in the vault — what the calendar lists are built from. */
	vaultPaths(): string[];
	/**
	 * Persist `data.json` after a setting changed (this also drops the derived
	 * caches, so the next render sees the new value).
	 */
	saveSettings(): Promise<void>;
	/** Redraw every open view — and every ```lam``` block — in place. */
	renderViews(): void;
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
	// A double click is the "new event here" gesture on a DAY CELL, so a chip
	// inside one must not pass its own double click up to the cell.
	target.addEventListener("dblclick", (evt) => evt.stopPropagation());
	target.addEventListener("keydown", (evt) => {
		if (evt.key !== "Enter" && evt.key !== " ") return;
		evt.preventDefault();
		onActivate(evt);
	});
	return node;
}

/**
 * Lam's own popup chrome (0.6.19): one class on the modal BOX and on its container,
 * so `styles.css` can size Lam's popups for LAM's modals only — every other
 * Obsidian modal keeps Obsidian's own chrome.
 *
 * Both elements carry it deliberately, and both are needed: the height rules are
 * child selectors off the container (`body.is-phone .modal-container.lam-modal-shell
 * > .modal.lam-modal-shell`), and the container itself — a full-screen flex wrapper
 * — must never take a height meant for the popup, which is why the box rules say
 * `.modal.lam-modal-shell` and it does not match them.
 *
 * Since 0.6.20 the class does nothing to Obsidian's close `✕`: that button is
 * Obsidian's and stays exactly as the platform draws it. Lam only reserves room for
 * it in the title bar.
 */
export function lamModalShell(modal: Modal): void {
	modal.modalEl.addClass("lam-modal-shell");
	modal.containerEl.addClass("lam-modal-shell");
}

/**
 * True when Lam may CHANGE this event: it is one of Lam's own, or one on a server
 * collection whose privilege set granted write — and it is not a single changed
 * occurrence of a series, which this version does not edit.
 *
 * 0.6.20 moved the question out of the popup's `onOpen` because the long press
 * asks it too (see `watchEventLongPress`): both must answer it the same way, or a
 * press on a read-only event would open a form with nothing it may save.
 */
export function canEditEvent(host: LamHost, event: CalendarEvent): boolean {
	if (event.recurrenceOverride === true) return false;
	if (event.source === "own") return true;
	if (event.source !== "caldav") return false;
	return host.settings.calendars[event.calendarPath]?.writable === true;
}

/**
 * A LONG PRESS on an event opens the EDIT FORM directly (0.6.20), skipping the
 * details popup a tap would open.
 *
 * Every surface that draws an event attaches this — a list row, a month chip, a
 * Week/Day block — so the gesture is written once, here. A hold is
 * `LONG_PRESS_MS` of stillness: moving more than `LONG_PRESS_SLOP` is a scroll
 * (the hold is cancelled, the list scrolls as it always would) and lifting before
 * the time is up is a tap (nothing happens). A desktop has no hold worth waiting
 * for, so there the same gesture is a RIGHT CLICK (`contextmenu`).
 *
 * Only an event Lam may write gets the form (`canEditEvent`): a read-only one, and
 * a single changed occurrence of a series, does what a tap does — opens its
 * details — because there is no form to open for it.
 *
 * Three things must NOT follow a press:
 *
 *  - the tap that ends it, since the browser still raises a `click` on release.
 *    It is swallowed in the CAPTURE phase on `window`, which runs before any
 *    handler on the element or on a child of it — a list row's "tap the time or
 *    the calendar name to mark done" is a child, and it must not fire either;
 *  - text selection, and on a phone the platform's own callout: the element wears
 *    `lam-hold` (styles.css), and `contextmenu` — which is what a phone's press
 *    raises — never reaches the platform;
 *  - a second action when the phone raises BOTH the timer and `contextmenu` for
 *    one hold: a gesture that ran within `LONG_PRESS_GRACE_MS` is not repeated.
 *
 * The timer and the coordinates are the caller's element's own; nothing is kept
 * once the element leaves the DOM, which is what every re-render does.
 */
export function watchEventLongPress(host: LamHost, element: HTMLElement, event: CalendarEvent): void {
	element.addClass("lam-hold");
	let timer: number | null = null;
	let origin: { x: number; y: number } | null = null;
	/** When this element's gesture last ran — see `LONG_PRESS_GRACE_MS`. */
	let firedAt = 0;

	const clear = (): void => {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
		origin = null;
	};

	/** The click that ends a press, stopped before anything on the page hears it. */
	const swallow = (evt: Event): void => {
		evt.preventDefault();
		evt.stopPropagation();
		window.removeEventListener("click", swallow, true);
	};

	const fire = (): void => {
		clear();
		const now = Date.now();
		if (now - firedAt < LONG_PRESS_GRACE_MS) return;
		firedAt = now;
		window.addEventListener("click", swallow, true);
		// A press that produces no click at all must not leave the swallow listening
		// for a later, unrelated one.
		window.setTimeout(() => window.removeEventListener("click", swallow, true), LONG_PRESS_GRACE_MS);
		if (canEditEvent(host, event)) host.editEvent(event);
		else showEventModal(host, event);
	};

	element.addEventListener("pointerdown", (evt) => {
		// A mouse waits for no hold: the right click below is its gesture.
		if (evt.pointerType === "mouse") return;
		// The press is THIS element's. A month chip sits inside a day cell whose own
		// hold makes a new all-day event there; without this, one press would start
		// both timers and open two forms.
		evt.stopPropagation();
		clear();
		origin = { x: evt.clientX, y: evt.clientY };
		timer = window.setTimeout(fire, LONG_PRESS_MS);
	});

	element.addEventListener("pointermove", (evt) => {
		if (!origin) return;
		if (Math.abs(evt.clientX - origin.x) > LONG_PRESS_SLOP || Math.abs(evt.clientY - origin.y) > LONG_PRESS_SLOP) {
			clear();
		}
	});
	element.addEventListener("pointerup", clear);
	element.addEventListener("pointercancel", clear);

	element.addEventListener("contextmenu", (evt) => {
		evt.preventDefault();
		fire();
	});
}

/**
 * Watch `target` for a DOUBLE CLICK or a half-second press — the two gestures
 * that mean "new event here" — and hand back a predicate that reports which
 * clicks to ignore, because the gesture already did its work.
 *
 * Used by the month cells, where a tap selects a day and a double click (or, on
 * touch, a press-and-hold) makes an all-day event on it. The extra predicate is
 * what keeps the tap that ends a long press from also selecting the day.
 */
export function watchLongPress(target: HTMLElement, onActivate: () => void): () => boolean {
	let armed = false;
	let timer: number | null = null;
	let origin: { x: number; y: number } | null = null;

	const clear = (): void => {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
		origin = null;
	};

	target.addEventListener("dblclick", (evt) => {
		evt.preventDefault();
		onActivate();
	});

	target.addEventListener("pointerdown", (evt) => {
		if (evt.pointerType === "mouse") return;
		armed = false;
		clear();
		origin = { x: evt.clientX, y: evt.clientY };
		timer = window.setTimeout(() => {
			timer = null;
			armed = true;
			onActivate();
		}, LONG_PRESS_MS);
	});

	// Scrolling or dragging a finger away cancels the press.
	target.addEventListener("pointermove", (evt) => {
		if (!origin) return;
		if (Math.abs(evt.clientX - origin.x) > LONG_PRESS_SLOP || Math.abs(evt.clientY - origin.y) > LONG_PRESS_SLOP) {
			clear();
		}
	});
	target.addEventListener("pointerup", clear);
	target.addEventListener("pointercancel", clear);

	return (): boolean => {
		if (!armed) return false;
		armed = false;
		return true;
	};
}

/** How long a touch must be held to count as a long press. */
const LONG_PRESS_MS = 500;

/** How far a finger may drift before a long press is cancelled (px). */
const LONG_PRESS_SLOP = 10;

/**
 * How long one press stays "the gesture that just ran" (ms): the window in which
 * the `click` it ends is swallowed, the window in which a phone's `contextmenu`
 * is recognised as the SAME press rather than a second one, and how long a
 * swallow that no click ever came for stays armed.
 */
const LONG_PRESS_GRACE_MS = 700;

/**
 * The icon the header's **Today** button asks for: lucide's `calendar-1`, the
 * calendar with a `1` on it (0.6.10) — a clearer "back to today" than a bare
 * calendar. Obsidian ships the lucide set it ships, so the id is checked against
 * `getIconIds()` first: a build that does not know `calendar-1` would draw an
 * EMPTY button for it, so it falls back to plain `calendar` instead.
 *
 * Icon ids are reported with their set's prefix (`lucide-calendar-1`), which is
 * why the check is not simply `includes("calendar-1")`.
 */
export function todayIcon(): string {
	let ids: string[] = [];
	try {
		ids = getIconIds();
	} catch {
		// An environment without the icon registry: the long-standing name.
		return "calendar";
	}
	return ids.includes("lucide-calendar-1") ? "calendar-1" : "calendar";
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

/* ------------------------------------------------------------------ */
/* Header search (0.6.5)                                               */
/* ------------------------------------------------------------------ */

/** How long the field waits after a keystroke before the view is re-drawn. */
const SEARCH_DEBOUNCE_MS = 150;

/**
 * How long after the ✕ handled a `pointerdown` its `click` is still the same tap
 * — the window in which that click must not dismiss a second time.
 */
const SEARCH_TAP_DEDUPE_MS = 700;

/**
 * The header search: one icon button, and — while it is open — one text field
 * in a row under the header, focused, with a clear `✕` beside it.
 *
 * It is a VIEW-level filter, owned by one view and never written to settings:
 * each view has its own query, and closing the view drops it. The field is
 * Lam's shared input (`lam-input`) with Obsidian's icon button as its clear `✕`,
 * rather than a native `search-input-container` — that component's own JS is
 * what shows and wires its clear button, and a bare copy of the markup gets an
 * unstyled ✕ on some mobile themes.
 *
 * Since 0.6.7 there are exactly three ways out and they all do the SAME thing:
 * the `✕`, `Esc` in the field, and the icon again. Each one drops the query,
 * hides the row, clears the icon's active state and re-draws unfiltered — one
 * tap, always, whether or not the field had text. (`✕` and `Esc` used to clear
 * the text only, which on a phone read as a dead button: the bar stayed open.)
 * They come in through one private `dismiss()`, so the sidebar and the panel
 * cannot diverge.
 *
 * `redraw` re-draws the whole view (the row appearing or disappearing needs
 * that); `refresh` re-draws only what is under the header, so typing never
 * steals focus or jumps the caret.
 */
export class HeaderSearch {
	private text = "";
	private open = false;
	/** Set by `show()`: the next field drawn takes focus, and only that one. */
	private wantsFocus = false;
	private timer: number | null = null;
	private buttonEl: HTMLButtonElement | null = null;
	/** When the ✕ last handled a `pointerdown`, so the `click` it may also fire is ignored. */
	private tappedAt = 0;
	private readonly redraw: () => void;
	private readonly refresh: () => void;

	constructor(redraw: () => void, refresh: () => void) {
		this.redraw = redraw;
		this.refresh = refresh;
	}

	/** What the matcher should see: the empty query while the field is closed. */
	get query(): SearchQuery {
		return parseQuery(this.text);
	}

	/** True while the field holds text — what makes the icon accent-coloured. */
	get active(): boolean {
		return this.text !== "";
	}

	/** The lucide `search` icon, beside the filter icon in the header. */
	button(parent: HTMLElement): void {
		const button = iconButton(parent, "search", "Search", () => this.toggle());
		button.toggleClass("is-active", this.active);
		this.buttonEl = button;
	}

	/** The field's row, under the header — drawn only while the search is open. */
	row(parent: HTMLElement): void {
		if (!this.open) return;
		const row = el(parent, "div", "lam-search");
		const input = el(row, "input", "lam-input lam-search-input");
		// `text`, not `search`: Chromium draws its own clear ✕ on a search field,
		// and this row has one of its own.
		input.type = "text";
		input.value = this.text;
		input.placeholder = "Search";
		input.spellcheck = false;
		input.setAttribute("aria-label", "Search");
		input.addEventListener("input", () => {
			this.text = input.value;
			this.syncButton();
			this.schedule();
		});
		input.addEventListener("keydown", (evt) => {
			if (evt.key !== "Escape") return;
			evt.preventDefault();
			// `Esc` is the ✕ (0.6.7): one press drops the query AND the row.
			this.dismiss();
		});
		const clear = iconButton(row, "x", "Clear search", () => this.tap());
		clear.addClass("lam-search-clear");
		// `pointerdown`, not only `click`: on Android the tap's press blurs the
		// field first, the keyboard closes and the row is re-laid out under the
		// finger — so the `click` never lands and the ✕ reads as dead. Handling
		// the press itself, with `preventDefault()` keeping focus (and the
		// keyboard) where it is until the tap has been handled, makes one tap
		// always work; the `click` that may still follow is the same tap and is
		// ignored. Where pointer events are missing the `click` does the work.
		clear.addEventListener("pointerdown", (evt) => {
			evt.preventDefault();
			this.tappedAt = Date.now();
			this.dismiss();
		});

		if (this.wantsFocus) {
			this.wantsFocus = false;
			window.setTimeout(() => {
				if (input.isConnected) input.focus();
			}, 0);
		}
	}

	/** Drop the query and the field — when the view closes. */
	reset(): void {
		this.cancel();
		this.text = "";
		this.open = false;
		this.wantsFocus = false;
		this.buttonEl = null;
	}

	private toggle(): void {
		if (this.open) {
			this.dismiss();
			return;
		}
		this.open = true;
		this.wantsFocus = true;
		this.redraw();
	}

	/**
	 * THE one way to close the field — the ✕, `Esc` and the icon again all come
	 * through here (0.6.7), so the two views cannot diverge. It drops the query,
	 * the row, the pending re-draw and the icon's active state together, then
	 * re-draws the view unfiltered: one tap, always.
	 */
	private dismiss(): void {
		this.cancel();
		this.text = "";
		this.open = false;
		this.wantsFocus = false;
		this.syncButton();
		this.redraw();
	}

	/** The `click` a ✕ press may also fire — ignored while it is the tap already handled. */
	private tap(): void {
		if (Date.now() - this.tappedAt < SEARCH_TAP_DEDUPE_MS) return;
		this.dismiss();
	}

	private syncButton(): void {
		this.buttonEl?.toggleClass("is-active", this.active);
	}

	private schedule(): void {
		this.cancel();
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.refresh();
		}, SEARCH_DEBOUNCE_MS);
	}

	private cancel(): void {
		if (this.timer === null) return;
		window.clearTimeout(this.timer);
		this.timer = null;
	}
}

/* ------------------------------------------------------------------ */
/* "Go to date" (0.6.5)                                                */
/* ------------------------------------------------------------------ */

/**
 * The small modal a tap on a header's range label opens: one native date field
 * already holding the day the view is on, a **Go** CTA and a **Today** button.
 *
 * Choosing a date hands it back to the view, which moves its focus date and
 * keeps whatever view it is in — "Go to date" navigates, it does not switch
 * modes. The field is Lam's shared `lam-input`, so it looks exactly like the
 * one in the event form.
 */
export class GoToDateModal extends Modal {
	private readonly current: string;
	private readonly onPick: (day: string) => void;
	private input: HTMLInputElement | null = null;

	constructor(app: App, current: string, onPick: (day: string) => void) {
		super(app);
		this.current = current;
		this.onPick = onPick;
	}

	onOpen(): void {
		this.titleEl.setText("Go to date");
		this.contentEl.addClass("lam-form");
		lamModalShell(this);
		new Setting(this.contentEl)
			.setName("Date")
			.setClass("lam-form-field")
			.addText((text) => {
				this.input = text.inputEl;
				text.inputEl.type = "date";
				text.inputEl.addClass("lam-input");
				text.setValue(isValidYmd(this.current) ? this.current : todayYmd());
				// Enter inside a native date field counts as Go.
				text.inputEl.addEventListener("keydown", (evt) => {
					if (evt.key !== "Enter") return;
					evt.preventDefault();
					this.go();
				});
			});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Go").setCta().onClick(() => this.go()))
			.addButton((button) => button.setButtonText("Today").onClick(() => this.pick(todayYmd())));
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** The date in the field, when it is a real one. */
	private go(): void {
		const day = this.input?.value ?? "";
		if (!isValidYmd(day)) return;
		this.pick(day);
	}

	private pick(day: string): void {
		this.close();
		this.onPick(day);
	}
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

/* ------------------------------------------------------------------ */
/* Shared row renderers (views and the code block)                     */
/* ------------------------------------------------------------------ */

/*
 * ONE row renderer for every LIST surface (0.6.8): the sidebar's day agenda,
 * its Upcoming list, the panel's day list and Agenda view, and every ```lam```
 * block. Week / Day grids, Month and Year are untouched.
 *
 * A row is one plain line built from THREE columns, like an Org agenda entry:
 *
 *     14:00–15:00  Stand-up ………………………………………………… Personal
 *  [ ]             [A] Call the plumber ………………………… Notes · Due today
 *   │   │           │    │                              │        └ "when"
 *   │   │           │    │                              └ source
 *   │   │           │    └ title (ellipsis)
 *   │   │           └ priority letter, tasks only
 *   │   └ leading cell: an EVENT's time (0.6.15 — no checkbox), or a TASK's box
 *   └ the same left edge for both kinds of row
 *
 * …and since 0.6.11 only a SHORT source sits on that line. A name too long to be
 * a stamp on it takes a second line of its own, in full, starting at the title's
 * left edge — `rows.ts` decides, from the text, and styles.css lays it out:
 *
 *  16:00–17:00  The quarterly planning meeting with everyone
 *               Team · Due today
 *
 * Tightening the leading cell is what 0.6.9 is (styles.css): 0.6.8 reserved an
 * empty checkbox column for events and then a wide fixed time column, so
 * "all day" and the times sat far from the left edge while the day heading above
 * started at it, and the source was squeezed to a letter. Both kinds now share
 * ONE leading column — a task's box, or an event's time, one fixed width sized to
 * the wider of the two — so every title in a list starts at one offset.
 *
 * 0.6.13 put a checkbox on an event row too, and 0.6.15 takes it away again: the
 * box belongs to a TASK (it is a task's status), and an event's done mark is not
 * something to tick off in a list of meetings. So an event row opens with its
 * TIME at the list's left edge, a task row with its box, and the two share the
 * leading column. An event is still marked done from the row — by tapping its
 * TIME or its CALENDAR NAME at the right, the two things on the line that are
 * not the title (0.6.15); the title and the rest of the row open the details
 * modal, as they always have. Since 0.6.16 a done row is crossed out by ONE
 * continuous hairline across the whole row (no `✓`, no `line-through` on the
 * title), with its text faded; the filter menu's "Status → Done" decides whether
 * a done event is drawn in a list at all.
 *
 * A row carries no colour bar and no dot (0.6.10 removed the small dot 0.6.9 put
 * before an event's source): what a row IS shows in its TEXT — the calendar's
 * name in the calendar's own colour, and the status colours the labels and the
 * task box already use (see styles.css). A list of rows stays a list of rows; the
 * only colour BARS in Lam are inside the Week/Day grid, where a block's extent
 * is the event itself.
 *
 * One exception, since 0.6.20: the SIDEBAR's two lists wear a 3px colour EDGE down
 * the row instead of the calendar's name (see `--lam-row-edge` below). That is a
 * class on the sidebar's list container (`lam-rows-edged`, `sidebar.ts`) and CSS,
 * not a second renderer: the row writes its calendar's colour onto itself wherever
 * it is drawn, and only an edged list draws it. The panel's lists and Agenda are
 * unchanged, calendar names and all.
 */

/** The row's marker: the real Obsidian checkbox, inside the leading cell. */
const MARKER_CLASS = "lam-row-marker";

/** The leading cell: a task's checkbox, or an event's time. */
const LEAD_CLASS = "lam-row-lead";

/** The title cell: the title, and a task's priority letter in front of it. */
const MAIN_CLASS = "lam-row-main";

/** A row whose source is too wide for the title's line, so it gets its own. */
const SOURCE_BELOW_CLASS = "is-source-below";

/**
 * What marks an event OCCURRENCE done from its row (0.6.15): the mark as it
 * stands, and how to flip it. Two things on an event's line carry it — the TIME
 * and the CALENDAR'S NAME — because they are the parts of the row that are not
 * the title, and the title (and the rest of the row) belongs to the details
 * modal. In the SIDEBAR the name is not drawn (0.6.20 draws a colour edge in its
 * place), so there the time is the only control. Left off where the row has
 * nothing to mark: a cancelled event.
 */
interface DoneTarget {
	done: boolean;
	toggle: () => void;
}

/** "Mark done" / "Mark not done" — what the two done controls say they do. */
function doneLabel(done: boolean): string {
	return done ? "Mark not done" : "Mark done";
}

/**
 * An event's time, inside the row's leading cell: `HH:MM–HH:MM`, or `all day`.
 *
 * Since 0.6.15 this is one of the two controls that mark the occurrence done (the
 * calendar's name at the right is the other), so on an event that can be marked
 * the cell is a `role="button"` with a pointer cursor and a hover: it reads as
 * something to tap, and the row underneath stays what opens the details. It stops
 * its own click, so one tap never does both. In the sidebar, where the name gives
 * way to the colour edge (0.6.20), it is the ONE control, and it still works.
 *
 * A done occurrence carries NO mark here (0.6.16 removed the small `✓` that used
 * to sit before the time, and with it the trick that kept it out of the flow):
 * the row itself says it is done, with the one continuous cross-out line
 * `styles.css` draws across it, and its faded text colours. The time is the
 * first thing in the leading cell, at the list's left edge, as before.
 */
function rowTime(lead: HTMLElement, text: string, target?: DoneTarget): void {
	const time = target
		? clickable(lead, "span", "lam-row-time lam-row-toggle", (evt) => {
				// The row's own click opens the details modal; this one marks the day.
				evt.stopPropagation();
				target.toggle();
			})
		: el(lead, "span", "lam-row-time");
	el(time, "span", "lam-row-time-text", text);
	if (target) {
		time.setAttribute("aria-label", doneLabel(target.done));
		time.title = doneLabel(target.done);
	}
}

/**
 * The row's source: the calendar's name (events) or the note's (tasks), then
 * ` · ` and the task's "when" label. Faint and smaller than the title.
 *
 * Where it goes is ONE rule, decided by the pure `rows.ts` from the text it is
 * about to draw (0.6.11): a SHORT source — 10 columns of text or fewer, name and
 * label together — sits at the right of the title's line; anything longer gets a
 * second line UNDER the title, in full and wrapped, never ellipsised. The row
 * carries `is-source-below` so styles.css can lay that out, and the width half of
 * the rule is CSS too: the inline source column is capped (`fit-content(40%)`, so
 * the title keeps 60% of the row) and a narrow list drops even a short name below
 * (a container query).
 *
 * An event's calendar colour is written on the calendar's NAME (0.6.9) and there
 * is no dot in front of it (0.6.10), so nothing is reserved before the source and
 * every row is exactly as wide as its text. In the SIDEBAR the name is not drawn
 * at all (0.6.20 — the row wears the colour as a left edge instead, see
 * `.lam-rows-edged`), which is CSS: the source is still built here, and the
 * colour is still written onto the row for that edge.
 *
 * `late` (0.6.17) is the red `N d. late` an OVERDUE deadline carries: it is drawn
 * at the right of the title's line, BEFORE the calendar's name (`2 d. late ·
 * School`), in the same `.lam-row-when.is-late` a late task's label uses — the
 * one alarm in a row, in the one red. It counts towards the width the placement
 * rule measures, so a long name still drops below.
 */
function rowSource(
	row: HTMLElement,
	name: string,
	when: WhenLabel | null,
	color?: string,
	target?: DoneTarget,
	late = "",
): void {
	const label = when?.text ?? "";
	const placed = late === "" ? name : `${late} · ${name}`;
	row.toggleClass(SOURCE_BELOW_CLASS, sourcePlacement(sourceText(placed, label)) === "below");

	const right = el(row, "span", "lam-row-right");
	if (late !== "") {
		el(right, "span", "lam-row-when is-late lam-row-late", late);
		if (name !== "") el(right, "span", "lam-row-sep", " · ");
	}
	if (name !== "") {
		// An event's calendar name is drawn in that calendar's own colour (0.6.9),
		// which the month grid's marks already use — no second colour scheme.
		//
		// Since 0.6.15 an event's name is also the second control that marks the
		// occurrence done (the time is the first): a `role="button"` that reads as
		// tappable and stops its own click, so the details modal never opens with it.
		// A task's note name is not a control and stays plain text.
		if (target) {
			const source = clickable(right, "span", "lam-row-source lam-row-toggle", (evt) => {
				evt.stopPropagation();
				target.toggle();
			}, name);
			if (color) source.style.color = color;
			source.setAttribute("aria-label", doneLabel(target.done));
			source.title = doneLabel(target.done);
		} else {
			const source = el(right, "span", "lam-row-source", name);
			if (color) source.style.color = color;
		}
	}
	if (when) {
		if (name !== "") el(right, "span", "lam-row-sep", " · ");
		// The class is the label's kind (0.6.9): `is-late`, `is-due`, `is-soon`,
		// `is-sched`, `is-status` — the colour, decided in CSS.
		el(right, "span", `lam-row-when is-${when.kind}`, when.text);
	}
}

/** The note a task lives in, without its path or `.md` — the row's source. */
function taskSource(task: VaultTask): string {
	const name = task.file.split("/").pop() ?? "";
	return name.replace(/\.md$/i, "");
}

/** Two checkbox characters naming the same status — `[X]` is `[x]`. */
function sameStatusSymbol(a: string, b: string): boolean {
	return a === b || a.toLowerCase() === b.toLowerCase();
}

/**
 * Watch an element for the two gestures that open a MENU on it — a right click,
 * and a press-and-hold on touch — and hand back a predicate reporting the click
 * that ends a long press, so one gesture never also fires the tap.
 */
function watchMenuPress(target: HTMLElement, onOpen: (at: { x: number; y: number }) => void): () => boolean {
	let armed = false;
	let timer: number | null = null;
	let origin: { x: number; y: number } | null = null;

	const clear = (): void => {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
		origin = null;
	};

	target.addEventListener("contextmenu", (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		onOpen({ x: evt.clientX, y: evt.clientY });
	});

	target.addEventListener("pointerdown", (evt) => {
		if (evt.pointerType === "mouse") return;
		clear();
		armed = false;
		origin = { x: evt.clientX, y: evt.clientY };
		timer = window.setTimeout(() => {
			timer = null;
			armed = true;
			onOpen({ x: evt.clientX, y: evt.clientY });
		}, LONG_PRESS_MS);
	});

	target.addEventListener("pointermove", (evt) => {
		if (!origin) return;
		if (Math.abs(evt.clientX - origin.x) > LONG_PRESS_SLOP || Math.abs(evt.clientY - origin.y) > LONG_PRESS_SLOP) clear();
	});
	target.addEventListener("pointerup", clear);
	target.addEventListener("pointercancel", clear);

	return (): boolean => {
		if (!armed) return false;
		armed = false;
		return true;
	};
}

/**
 * The task's state menu: every status the user's Tasks settings define, by
 * NAME and in Tasks' own order, with the task's current one ticked. Choosing a
 * status writes that character (or, for a DONE status the toggle lands on, goes
 * through the Tasks toggle so recurrence and the ✅ date happen).
 */
function openStatusMenu(host: LamHost, task: VaultTask, at: { x: number; y: number }): void {
	const menu = new Menu();
	let any = false;
	for (const status of host.taskStatuses()) {
		// A NON_TASK symbol is not a task state; it cannot be chosen here.
		if (status.type === "NON_TASK") continue;
		any = true;
		menu.addItem((item) =>
			item
				.setTitle(status.name === "" ? `[${status.symbol}]` : status.name)
				.setChecked(sameStatusSymbol(status.symbol, task.statusSymbol))
				.onClick(() => void host.setTaskStatus(task, status.symbol)),
		);
	}
	if (!any) return;
	menu.showAtPosition({ x: at.x, y: at.y, overlap: true });
}

/**
 * One task row: a real Obsidian task checkbox (so the theme styles it) as the
 * row's LEADING cell — nothing is reserved before it, so the box starts at the
 * same left edge as the day heading — then the priority letter, the title, then
 * the source note and the "when" label.
 *
 * The row carries `data-task` (the character) and `data-task-type` (`TODO`,
 * `IN_PROGRESS`, `DONE`, `CANCELLED`), so Lam's own glyphs are chosen by what
 * the character MEANS rather than by which character it is — a custom status
 * still gets a sensible box.
 */
function renderTaskRow(host: LamHost, parent: HTMLElement, instance: TaskInstance): void {
	const { task } = instance;
	const type = task.statusType;
	const classes = ["lam-row", "lam-row-task"];
	if (instance.future) classes.push("is-future");
	if (instance.overdue) classes.push("is-overdue");
	if (instance.deadline) classes.push("is-deadline");
	if (type === "DONE") classes.push("is-done");
	if (type === "CANCELLED") classes.push("is-cancelled");
	const row = el(parent, "div", classes.join(" "));
	row.dataset.task = task.statusSymbol;
	row.dataset.taskType = type;

	// The leading cell, holding a real task checkbox — the first thing in the
	// row, in the same column an event puts its time in. `checked` is set for
	// every state except to do; Lam's CSS picks the glyph from the type.
	const lead = el(row, "span", LEAD_CLASS);
	const marker = el(lead, "span", `${MARKER_CLASS} task-list-item`);
	marker.dataset.task = task.statusSymbol;
	marker.dataset.taskType = type;
	if (instance.future) marker.addClass("is-projected");

	const box = el(marker, "input", "task-list-item-checkbox");
	box.type = "checkbox";
	box.dataset.task = task.statusSymbol;
	box.checked = type !== "TODO";
	box.disabled = instance.future;
	box.setAttribute("aria-label", instance.future ? "Projected occurrence" : "Change task status");
	if (instance.future) box.title = "Projected 🔁 occurrence — change the task on its own day";

	const consumePress = watchMenuPress(marker, (at) => {
		if (instance.future) return;
		openStatusMenu(host, task, at);
	});
	box.addEventListener("click", (evt) => {
		evt.stopPropagation();
		if (instance.future) return;
		// The click that ends a long press already opened the menu.
		if (consumePress()) return;
		box.disabled = true;
		void host.toggleTask(task);
	});

	const main = el(row, "span", MAIN_CLASS);
	// The priority letter carries its rank, which is its colour (0.6.9):
	// [A] red, [B] orange, [C] faint.
	const letter = priorityLetter(task.priority);
	if (letter) {
		const prio = el(main, "span", "lam-row-prio", letter);
		// `[A]` -> `A`, which is all the CSS needs to pick a colour.
		prio.dataset.prio = letter.charAt(1);
	}

	const title = el(main, "span", "lam-row-title", task.text);
	title.addEventListener("click", (evt) => {
		evt.stopPropagation();
		void host.openTask(task);
	});

	// The label is the OCCURRENCE's (0.6.13): a projected 🔁 copy carries none, so
	// the 6 January copy of a task due on the 10th no longer claims "In 3 d.".
	const when = taskWhenLabel(instance, todayYmd(), host.settings.deadlineWarningDays);
	// A custom status ("Waiting") is a state, so the row says so quietly: its
	// label and its box take `--color-yellow` (0.6.9).
	row.toggleClass("is-custom-status", when?.kind === "status");
	// Since 0.6.12 a task belongs to the Tasks CALENDAR, so its note's name is
	// drawn in that calendar's colour — the same rule an event's calendar name
	// follows. The "when" label keeps its own status colour.
	//
	// That colour is also the row's EDGE in the sidebar, which is why it is
	// resolved once: a task's edge is the Tasks calendar's colour (0.6.20).
	const color = tasksColor(host.settings.calendars);
	const edge = markerColor(color);
	if (edge !== "") row.style.setProperty("--lam-row-edge", edge);
	rowSource(row, taskSource(task), when, color);
}

/**
 * One event row: the time, then the title, then the calendar's name — and no
 * checkbox (0.6.15; 0.6.13 had put one in front of the time). A task's box is a
 * task's STATUS, and a meeting is not ticked off in a list of meetings: an event
 * row's leading cell is its time, at the list's left edge, and both kinds of row
 * share that one column so their titles line up.
 *
 * Marking the occurrence done moved to the two parts of the row that are not the
 * title: tapping the TIME or the CALENDAR'S NAME flips it (0.6.15), while the
 * title — and anywhere else on the row — still opens the details modal. A
 * cancelled event has nothing left to do, so neither is a control: its time is
 * plain text and it stays struck through and labelled; a tentative one just says
 * so.
 *
 * A DONE event is marked by the ROW, not by a glyph (0.6.16): one continuous
 * hairline crosses it from the list's left padding to its right padding, and its
 * title, time and calendar's name fade. (0.6.15's green `✓` before the time is
 * gone — on a phone it was clipped at the pane's edge, and a done row does not
 * need two signals.) The calendar's colour stays in the row's TEXT (its source
 * name is drawn in it, 0.6.9); 0.6.10 removed the small dot that used to lead
 * the source, because on a list row the name in colour already says which
 * calendar it is.
 *
 * Since 0.6.17 a row can also be OVERDUE, which is the one state that does NOT
 * cross out: the event is a deadline that has passed and the user has not marked
 * it done, so the row keeps its normal text and gains a red `N d. late` label
 * (`late` on the day itself) at the right, in front of the calendar's name. Both
 * states come from `host.eventState` — the row decides nothing itself.
 */
function renderEventRow(host: LamHost, parent: HTMLElement, event: CalendarEvent): void {
	const status = event.status ?? "confirmed";
	const state = host.eventState(event);
	const classes = ["lam-row", "lam-row-event"];
	if (status === "cancelled") classes.push("is-cancelled");
	if (status === "tentative") classes.push("is-tentative");
	if (state.done) classes.push("is-done");
	if (state.overdue) classes.push("is-overdue");
	const row = el(parent, "div", classes.join(" "));

	// The row's calendar colour, for the EDGE only the sidebar draws (0.6.20): the
	// same colour its calendar's name is drawn in, through `markerColor()` so a
	// stored "none" leaves the CSS fallback (`--text-muted`, the month dot's) in
	// place instead of painting a bar in nothing.
	const edge = markerColor(event.color);
	if (edge !== "") row.style.setProperty("--lam-row-edge", edge);

	// A cancelled event has no done mark to flip, so neither of its two controls
	// exists; every other event — a read-only calendar's included — has both.
	const target: DoneTarget | undefined =
		status === "cancelled"
			? undefined
			: {
					done: state.done,
					toggle: () => {
						void host.toggleEventDone(event);
					},
				};

	const lead = el(row, "span", LEAD_CLASS);
	rowTime(lead, eventTimeRange(event), target);

	const main = el(row, "span", MAIN_CLASS);
	const title = el(main, "span", "lam-row-title", event.title);
	if (status === "cancelled") el(title, "span", "lam-row-flag", "cancelled");
	if (status === "tentative") el(title, "span", "lam-row-flag", "tentative");

	rowSource(row, event.calendarName, null, event.color, target, state.late);
	row.addEventListener("click", () => showEventModal(host, event));
	// A long press (or a right click) is the way straight into the form — 0.6.20.
	watchEventLongPress(host, row, event);
}

/**
 * The faint suffix saying how far off a day is (0.6.9): `· in 3 d.`, `· tomorrow`,
 * `· 2 d. ago`. Inside the deadline-warning window it is the theme's orange and
 * semibold instead — the same signal a task's "Due today" carries, so a list of
 * days says what is nearly here (0.6.9's warning window). `lead` is the space
 * a plain-label parent (Upcoming's) needs before the dot.
 *
 * The dot itself comes from `dayHeadingSeparator` (0.6.21), where every day
 * heading's separator and the "Today" suffix take theirs, so the character and
 * the spacing cannot drift between one heading and the next.
 */
export function distanceSuffix(parent: HTMLElement, day: string, warningDays: number, lead = ""): void {
	const today = todayYmd();
	const away = dayDistanceLabel(day, today);
	if (!away) return;
	const near = isWithinWarningWindow(day, today, warningDays);
	el(parent, "span", near ? "lam-heading-away is-near" : "lam-heading-away", `${dayHeadingSeparator(lead)}${away}`);
}

/**
 * The faint notes a day heading carries (0.6.14), after its date and before
 * anything else it says: the WEEK NUMBER when "Show week numbers" is on and this
 * day is the first of its week that the list shows (`firstShownWeek`, or a day
 * that starts a week), and the DAY OF THE YEAR when "Show day numbers" is on.
 *
 * A heading is a flex row, so a note carries no leading space — the gap does
 * that. A plain label (Upcoming's) is not, so it passes `lead: " "`.
 */
export function dayHeadingNotes(
	host: LamHost,
	parent: HTMLElement,
	day: string,
	firstShownWeek = false,
	lead = "",
): void {
	const { showWeekNumbers, showDayNumbers, weekStart } = host.settings;
	if (showWeekNumbers && (firstShownWeek || weekday(day) === weekStart)) {
		el(parent, "span", "lam-heading-note", `${dayHeadingSeparator(lead)}W${weekNumber(day, weekStart)}`);
	}
	if (showDayNumbers) {
		el(parent, "span", "lam-heading-note", `${dayHeadingSeparator(lead)}day ${dayOfYear(day)}`);
	}
}

/**
 * A day's heading: the date, with the word "Today" after it on today. No pill,
 * no background. The date is `--text-accent` and semibold (0.6.10 — it was a
 * fixed palette blue, which clashed with a theme whose accent is not blue), so a
 * list's structure is drawn in the user's own accent and reads before its
 * contents do; today's heading is the same accent, bold (styles.css).
 *
 * With `distance` (0.6.9), a heading that is not today also carries how far off
 * it is: "Friday, 11 December 2026 · in 3 d." Today says "· Today" the same way
 * (`todaySuffix`, 0.6.21 — before that the word followed the date with only a
 * space, so it read as part of the date). With the 0.6.14 settings on, the week
 * number and the day of the year come first (`dayHeadingNotes`).
 */
function dayHeading(host: LamHost, parent: HTMLElement, day: string, distance = false, firstShownWeek = false): void {
	const heading = el(parent, "div", day === todayYmd() ? "lam-day-heading is-today" : "lam-day-heading");
	el(heading, "span", "lam-day-heading-text", longDayLabel(day));
	dayHeadingNotes(host, heading, day, firstShownWeek);
	if (day === todayYmd()) {
		todaySuffix(heading);
	} else if (distance) {
		distanceSuffix(heading, day, host.settings.deadlineWarningDays);
	}
}

/**
 * The word **Today** after a day heading's date (0.6.14 — it names the day the
 * user is reading), separated the way every other day heading separates its
 * distance (0.6.21): "Sunday, 13 December 2026 · Today", against "· in 3 d."
 * beside it. Before 0.6.21 the word followed the date with only a space, so
 * today's heading read as one long date.
 *
 * The dot and the word are ONE child of the heading, exactly as a distance
 * suffix is, so the heading's flex `gap` spaces them the way it spaces every
 * other suffix; the dot is `--text-faint` (`.lam-heading-away`, the class the
 * distance suffix wears, so the two read identically) and only the word itself
 * wears the darker `--lam-today` (`.lam-heading-today`).
 */
function todaySuffix(parent: HTMLElement): void {
	const suffix = el(parent, "span", "lam-heading-away", dayHeadingSeparator());
	el(suffix, "span", "lam-heading-today", "Today");
}

/**
 * The **High priority** section, at the top of a list that starts at today: the
 * open `🔺`/`⏫` tasks that are dated today or earlier or due inside the
 * deadline window. It answers "high priority" without the rest of the list
 * having to be read.
 *
 * Returns the tasks it drew, so the day list below can leave them out — a task
 * shown here is not repeated there.
 */
export function renderHighPrioritySection(
	host: LamHost,
	parent: HTMLElement,
	query?: SearchQuery,
): Set<VaultTask> {
	if (!tasksShown(host.settings.calendars)) return new Set();
	const today = todayYmd();
	const tasks = highPriorityTasks(host.getTasks(), today, host.settings.deadlineWarningDays).filter((task) =>
		query
			? matchesTask(query, { date: task.placement, task, future: false, overdue: task.placement < today }, today)
			: true,
	);
	if (tasks.length === 0) return new Set();

	const box = el(parent, "div", "lam-agenda-priority");
	el(box, "div", "lam-section-title", "High priority");
	const list = el(box, "div", "lam-day-rows");
	for (const task of tasks) {
		renderTaskRow(host, list, {
			date: task.placement,
			task,
			future: false,
			overdue: task.placement < today,
			deadline: false,
		});
	}
	return new Set(tasks);
}

/**
 * A day's slice as a LIST surface draws it: narrowed by the header filter — the
 * Status ticks ("Open", "Done") and, for "Overdue", to the overdue tasks — and
 * emptied altogether when the "When" choice does not reach this day (0.6.16; the
 * rules are the pure ones in `filter.ts`).
 *
 * The grids — the month's dots, the Week/Day blocks — never come through here,
 * because a calendar with holes in it is not a calendar: they draw a done event
 * faded and ignore "When" entirely. A caller that passes no filter gets All with
 * the saved status flags, which is what the ```lam``` block and the High priority
 * section ask for.
 */
function listSlice(
	host: LamHost,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	filter?: ListFilter,
): DaySlice {
	const applied = filter ?? defaultFilter(host);
	const now = new Date();
	let slice = daySlice(day, events, tasks);
	// **Overdue** is not a day at all: an overdue deadline that ended a week ago is
	// pulled onto today's rows, exactly as `overdueInstances` pulls the late tasks
	// there (0.6.17). Nothing is moved in the calendar — only in this list.
	if (applied.when === "overdue" && day === applied.today) {
		slice = overdueSlice(slice, events, host.settings.calendars, host.settings.doneEvents, now);
	}
	return filterSlice(slice, applied, host.settings.doneEvents, host.settings.calendars, now);
}

/** The filter a list surface uses when it has no header of its own. */
export function defaultFilter(host: LamHost): ListFilter {
	return listFilter(host.settings, "all", todayYmd());
}

/**
 * The task index a LIST surface reads. Every "When" choice keeps the day index
 * except **Overdue**, which is not a day at all: it is the vault's overdue open
 * tasks, placed on today so the list draws them as rows — whatever the "Overdue
 * tasks on today" setting says, since asking for Overdue is asking for them.
 */
export function listTasks(
	host: LamHost,
	tasks: Map<string, TaskInstance[]>,
	filter: ListFilter,
): Map<string, TaskInstance[]> {
	if (filter.when !== "overdue") return tasks;
	return new Map([[filter.today, overdueInstances(host.getTasks(), filter.today)]]);
}

/**
 * True when a day holds anything at all that the filter lets through — what the
 * day-scanning lists (Upcoming, the Agenda) ask before drawing a heading.
 */
export function dayHasRows(
	host: LamHost,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	filter?: ListFilter,
): boolean {
	return sliceSize(listSlice(host, day, events, tasks, filter)) > 0;
}

/**
 * One day's rows: all-day events, then timed events, then tasks. `skip` is what
 * the High priority section already drew, so nothing appears twice, and
 * `distance` puts how far off the day is after its heading (Upcoming and the
 * Agenda view, 0.6.9 — a single day's agenda has no use for it).
 *
 * `firstShownWeek` (0.6.14) says this day is the first one of its week that the
 * list has drawn, which is what earns the " · W50" note in its heading.
 *
 * The header filter's Status ticks and "When" choice are applied per day
 * (`listSlice`, 0.6.16), so every list surface obeys them without each one having
 * to remember to.
 */
export function renderDayRows(
	host: LamHost,
	parent: HTMLElement,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	withHeading: boolean,
	skip?: ReadonlySet<VaultTask>,
	distance = false,
	firstShownWeek = false,
	filter?: ListFilter,
): void {
	const slice = listSlice(host, day, events, tasks, filter);
	if (withHeading) dayHeading(host, parent, day, distance, firstShownWeek);
	const list = el(parent, "div", "lam-day-rows");
	for (const event of slice.allDay) renderEventRow(host, list, event);
	for (const event of slice.timed) renderEventRow(host, list, event);
	for (const instance of slice.tasks) {
		if (skip?.has(instance.task)) continue;
		renderTaskRow(host, list, instance);
	}
	// "Nothing scheduled" only when the day really holds nothing: a task drawn
	// in the High priority section above is not a blank day.
	if (slice.allDay.length + slice.timed.length + slice.tasks.length === 0) {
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
 *
 * A task's box is drawn in the Tasks calendar's colour (0.6.12), like everything
 * else that says a task belongs to that calendar. A done event's chip keeps its
 * place in the month (a grid is not a list, 0.6.13) but reads as done: title
 * muted and struck through, its bar and time faded.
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
			showEventModal(host, event);
		});
		// A long press on the chip goes straight to the form (0.6.20) — and never
		// reaches the month CELL under it, whose own hold makes a new event.
		watchEventLongPress(host, chip, event);
		const bar = el(chip, "span", "lam-chip-bar");
		bar.style.backgroundColor = event.color;
		if (!event.allDay) el(chip, "span", "lam-chip-time", formatTime(event.start));
		el(chip, "span", "lam-chip-title", event.title);
		chip.toggleClass("is-done", host.isEventDone(event));
		shown++;
	}
	const color = tasksColor(host.settings.calendars);
	for (const instance of slice.tasks) {
		if (shown >= max) break;
		const chip = clickable(parent, "div", "lam-chip lam-chip-task", (evt) => {
			evt.stopPropagation();
			void host.openTask(instance.task);
		});
		chip.style.setProperty("--lam-cal-color", color);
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
 * A day's marks under its number: round dots for events (filled, in the
 * calendar's colour) and round rings for tasks (0.6.13 — 0.6.10 had made both
 * square). One row of at most `slots` of them, and the plan for what to draw is
 * the pure `dayMarkPlan` in `marks.ts` (0.6.15).
 *
 * `slots` is the cell's room: `MARK_SLOTS` (six) in the sidebar's mini-month and
 * the narrow Month grid, `SMALL_MARK_SLOTS` (three, unchanged) in the narrow
 * Week strip. A day with more items than that draws one mark fewer and a small
 * faint `+` in the last place instead of growing a second row.
 *
 * `tasksColor` is the Tasks calendar's own colour (0.6.12): a task's ring is an
 * outline in it, exactly as an event's dot is a fill in its calendar's, so the two
 * kinds read as two calendars and not as two shapes.
 *
 * A done event's dot stays where it is — a month with days missing marks would be
 * lying about the month (0.6.13) — but is drawn at 35% opacity, whatever "Show
 * done items" says. `done` answers whether one occurrence is marked.
 */
export function renderDayMarks(
	parent: HTMLElement,
	events: CalendarEvent[],
	tasks: TaskInstance[],
	tasksColor: string,
	done?: (event: CalendarEvent) => boolean,
	slots: number = MARK_SLOTS,
): void {
	const plan = dayMarkPlan(events.length, tasks.length, slots);
	const dots = el(parent, "div", "lam-dots");
	if (tasks.length > 0) dots.style.setProperty("--lam-cal-color", tasksColor);
	for (const event of events.slice(0, plan.events)) {
		const dot = el(dots, "span", "lam-dot");
		dot.style.backgroundColor = event.color;
		dot.toggleClass("is-done", done?.(event) === true);
	}
	for (const instance of tasks.slice(0, plan.tasks)) {
		el(dots, "span", "lam-ring").toggleClass("is-done", isDone(instance.task));
	}
	// The day holds more than the cell drew: the last place says so, quietly.
	if (plan.more) el(dots, "span", "lam-mark-more", "+");
}

/* ------------------------------------------------------------------ */
/* Event details (a Modal)                                             */
/* ------------------------------------------------------------------ */

/**
 * One event, in an Obsidian `Modal`: centred, with Obsidian's own close `×`, and
 * closed by Esc, a tap outside it, or the system back button — all chrome we no
 * longer draw or hit-test ourselves (0.3.1 anchored a popover at the click).
 *
 * 0.6.19 keeps Obsidian's chrome and takes charge of ONE thing about it, through
 * `lamModalShell()` and rules in styles.css scoped to it (so no other Obsidian
 * modal changes): on a phone the popup is as tall as its CONTENT. It used to be as
 * tall as the sheet Obsidian gives a mobile modal, because `.modal-content` is a
 * stretching flex item inside it, and the surplus read as blank space under the
 * buttons; the bottom padding under them is now the popup's own side padding and
 * nothing else (a centred popup needs no home-bar inset).
 *
 * The close `×` is Obsidian's own, and 0.6.20 took Lam's hands off it: 0.6.19 had
 * restyled it into an 18px glyph in an unfilled 32px box, repeated for `.is-mobile`
 * and `.is-phone` to beat the platform's big round phone button — a fight with
 * chrome Obsidian owns. All of those rules are gone; what is left is ROOM for the
 * native button at the end of the title bar, so no title runs under it.
 *
 * 0.6.15 is a clean-up of how the content sits in that chrome. The event's TITLE is
 * in the modal's own title bar (`Modal.titleEl`), on the line with the close `×`
 * and wrapped in full — any number of lines, left-aligned, since 0.6.20 — so the
 * body no longer opens with a title block of its own and starts with what the
 * modal is FOR: When, Where. Those are ONE two-column grid (0.6.19): its label
 * column is `max-content`, so it is as wide as the widest label the popup shows — 0.6.15
 * had a fixed 56px track, which on a phone was narrower than the word "Calendar"
 * and let the label paint over its value — with a `--size-4-3` column gap, a
 * `--size-4-2` row gap, and every value wrapping inside its own column. Then the
 * description, MARKDOWN since 0.6.20 and clamped to six lines
 * (`-webkit-line-clamp` in styles.css) across both columns, with a "Show more" /
 * "Show less" text link under it that opens the source details too. The body
 * scrolls when it has to, inside Obsidian's own modal padding.
 *
 * 0.6.20 moved two things around that bar: the status word has its own line under
 * the title (rather than beside it), and the description is Markdown. The
 * calendar's colour stayed where 0.6.16 put it — a 10px marker first in the title
 * bar — after one release drew it as the popup's left edge instead; the marker's
 * placement is `renderTitleBar`, the edge is gone.
 *
 * Two things are conditional. An event Lam may change — an OWN-calendar event, or
 * one on a server calendar whose privilege set granted write — gets its linked
 * notes as real links and an **Edit** button, and NO footer note (0.6.16: the
 * button says what happens to it). A recurring server event offers **Edit series**
 * instead, because this version does not edit a single occurrence; an occurrence
 * that IS a `RECURRENCE-ID` override is shown read-only. Every other event says
 * so, in one faint word: "Read-only".
 *
 * Since 0.6.13 EVERY event that is not cancelled also offers **Mark done** /
 * **Mark not done**, read-only ones included and beside Edit where it exists: the
 * mark is Lam's own data, so "read-only" (a file Lam never writes) is still not
 * "nothing you can do with it".
 *
 * 0.6.20 moved **Delete** out of this popup and into the edit form: a popup that
 * only READS an event — opened by every tap on every row and block — should not
 * hold a destructive button. The form asks the same question first
 * (`deleteEventPrompt`), so the wording did not change, only the place.
 *
 * The buttons are Obsidian's own (0.6.15): one `.modal-button-container` — a
 * right-aligned row that wraps on a narrow modal — with **Edit** as the `mod-cta`,
 * and no bespoke styling of ours on any of them. Since 0.6.19 the row is the
 * popup's last line, with no bottom margin or padding of its own.
 */
class EventModal extends Modal {
	private readonly host: LamHost;
	private readonly event: CalendarEvent;
	private expanded = false;
	/** The description block "Show more" un-clamps; null when there is none. */
	private descEl: HTMLElement | null = null;
	/**
	 * The lifecycle the rendered description's own handlers hang from (0.6.20):
	 * `MarkdownRenderer.render` takes a `Component` and attaches the link handling it
	 * sets up to it, so it is loaded with the popup and unloaded with it — nothing
	 * rendered into a closed popup keeps listening.
	 */
	private markdown: Component | null = null;

	constructor(host: LamHost, event: CalendarEvent) {
		super(host.app);
		this.host = host;
		this.event = event;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("lam-modal");
		lamModalShell(this);
		this.markdown = new Component();
		this.markdown.load();
		// The title goes through Obsidian's own `setTitle` first, and the title bar is
		// drawn into the element AFTER it: on mobile a modal's title element is
		// rebuilt when the modal opens, so anything written into `titleEl` before that
		// is thrown away.
		this.setTitle(this.event.title);
		this.renderTitleBar();
		this.renderStatus();

		// The body opens with what the modal is FOR (0.6.15): the title lives in the
		// title bar above, so When is the first thing here. The facts are one grid
		// (0.6.19) — a label column as wide as the widest label, a value column that
		// wraps inside itself — and the description and the notes are its items too,
		// so every row shares one label width.
		//
		// 0.6.20 keeps the "Calendar" row here, right after Where: the popup says
		// which calendar the event is from in words. The title-bar marker says the
		// same thing in colour, and the two do different jobs — a colour needs a
		// name beside it before it means anything. Where that calendar comes FROM (a
		// file path, or a server and its account) is what "Show more" adds
		// (`renderSource`), so nothing is said twice.
		// The first row is the one that changes for a deadline (0.6.20): **Due** and
		// the date it is due, instead of **When** and the event's span — the rule, and
		// the wording an overdue one appends, are `eventDueRow` in passed.ts, where the
		// rest of the deadline logic already lives.
		const rows = el(contentEl, "div", "lam-modal-rows");
		const due = eventDueRow(this.event, this.host.settings.calendars, this.host.eventState(this.event));
		const facts: [string, string][] = [[due.label, due.value]];
		if (this.event.location) facts.push(["Where", this.event.location]);
		facts.push(["Calendar", this.event.calendarName]);
		for (const [label, value] of facts) this.renderRow(rows, label, value);

		if (this.event.description.trim() !== "") this.renderDescription(rows);
		// Always drawn (0.6.20): "Show more" opens the source details below, so it
		// earns its place on every popup — not only on one whose description the clamp
		// cuts off.
		this.renderToggle(rows);
		this.renderSource(rows);

		const notes = this.event.notes ?? [];
		if (notes.length > 0) this.renderNotes(rows, notes);

		const cancelled = (this.event.status ?? "confirmed") === "cancelled";

		// What the footer says, and which buttons follow it: an event Lam may change
		// gets Edit; anything else can still be marked done (Lam's own data, 0.6.13);
		// a cancelled one has nothing left to do. DELETE is not here at all since
		// 0.6.20 — it lives in the edit form, where a change to the event is what the
		// user came for.
		//
		// Since 0.6.16 there is NO footer note for an event Lam can edit — the
		// buttons say what happens to it. A read-only one still says so, in ONE
		// faint word. A RECURRENCE-ID override is read-only too, even on a calendar
		// Lam may write: this version does not edit one occurrence of a series.
		const editable = canEditEvent(this.host, this.event);
		if (!editable) el(contentEl, "div", "lam-modal-hint", "Read-only");
		if (cancelled && !editable) return;
		const buttons = el(contentEl, "div", "modal-button-container lam-modal-buttons");
		if (editable) this.renderActions(buttons, cancelled);
		else this.renderDoneAction(buttons);
	}

	/**
	 * The event's TITLE, in the modal's OWN title bar (0.6.15) — the line
	 * Obsidian's close `×` sits on.
	 *
	 * The bar opens with the calendar's colour MARKER (0.6.16; restored in 0.6.20
	 * after one release drew the colour as the box's left edge instead): 10px, in
	 * the calendar's own colour, round for **Dots** and square for **Squares**, on
	 * the same line as the FIRST line of the title and vertically centred on it.
	 *
	 * It is not put directly in Obsidian's title element. `.modal-title` is
	 * Obsidian's, and its `.is-mobile` / `.is-phone` rules restyle it — on the
	 * phone the marker ended up floating above-left of a centred, two-line title
	 * — so Lam owns a wrapper INSIDE it (`.lam-modal-titleline`) and puts the flex
	 * row on that: `align-items: flex-start`, so the marker sits on the title's
	 * first line rather than in the middle of a wrapped one, and the marker's own
	 * `margin-top` (half of what is left of a line box) centres it on that line.
	 *
	 * "Marker style: Squares" reaches the popup as the one class a view root wears
	 * (`MARKERS_SQUARES_CLASS`), on the wrapper that holds the marker: a modal sits
	 * outside `.lam-root`, so nothing else would carry it here.
	 *
	 * The element is read fresh from the modal each time instead of trusting the
	 * cached `titleEl`: a mobile `Modal` may hand back a new title element.
	 */
	private renderTitleBar(): void {
		const titleEl = this.modalEl.querySelector<HTMLElement>(".modal-title") ?? this.titleEl;
		titleEl.empty();
		titleEl.addClass("lam-modal-titlebar");
		const line = el(titleEl, "div", "lam-modal-titleline");
		// Round for Dots, square for Squares — the same one class a view root wears,
		// on the element that wraps the marker (0.6.19).
		line.toggleClass(MARKERS_SQUARES_CLASS, squareMarkers(this.host.settings.markerStyle));
		const marker = el(line, "span", "lam-modal-marker");
		const color = markerColor(this.event.color);
		if (color !== "") marker.style.setProperty("--lam-marker-color", color);
		marker.setAttribute("aria-hidden", "true");
		el(line, "span", "lam-modal-title", this.event.title);
	}

	/**
	 * The event's `STATUS` — `cancelled`, `tentative` — on its own line directly
	 * under the title, small and muted (0.6.20). It used to sit beside the title in
	 * the title bar, where it competed with the one thing that bar is for: the line
	 * a long title has to wrap inside is now the whole width.
	 *
	 * A confirmed event says nothing: "confirmed" is what an event is, not news.
	 */
	private renderStatus(): void {
		const status = this.event.status ?? "confirmed";
		if (status === "confirmed") return;
		el(this.contentEl, "div", "lam-modal-status", status);
	}

	onClose(): void {
		// The rendered description's handlers die with the popup (0.6.20), before the
		// nodes they were attached to go.
		this.markdown?.unload();
		this.markdown = null;
		this.contentEl.empty();
	}

	/**
	 * One label/value row of the popup's grid: the label, then its value beside it.
	 * `more` marks a row "Show more" reveals (0.6.20, `renderSource`): it is written
	 * into the same grid — same label column, same gap — and simply not drawn until
	 * the grid carries `is-expanded` (`styles.css`), because a row wrapper is
	 * `display: contents` and has no box of its own to hide.
	 */
	private renderRow(parent: HTMLElement, label: string, value: string, more = false): void {
		const line = el(parent, "div", more ? "lam-modal-row lam-modal-more" : "lam-modal-row");
		el(line, "span", "lam-modal-label", label);
		el(line, "span", "lam-modal-value", value);
	}

	/**
	 * WHERE this event comes from (0.6.20) — the thing behind the calendar's name
	 * that a user actually needs when a calendar looks wrong or an event is being
	 * written somewhere unexpected:
	 *
	 *  - Lam's own calendar: **File**, the vault path of the one `.ics` Lam writes;
	 *  - a vault `.ics` file: **File**, that file's path;
	 *  - a server calendar: **Server** (the host that identifies it, the same heading
	 *    settings shows), **Account** (the owner the calendars were listed for, and
	 *    the login when it is a different account), and **Path** (the collection).
	 *
	 * Every one of them is behind "Show more", and not one repeats the calendar's
	 * NAME — that is a row of its own in the body (`onOpen`), said once.
	 *
	 * A password and a secret id are NEVER shown: the account is the user's name,
	 * which is public to the server, and the password lives in Obsidian's secret
	 * storage under a name this row has no business printing.
	 */
	private renderSource(parent: HTMLElement): void {
		const event = this.event;
		if (event.source === "own") {
			this.renderRow(parent, "File", ownFilePath(this.host.settings.ownCalendarFile), true);
			return;
		}
		const parts = caldavKeyParts(event.calendarPath);
		if (event.source !== "caldav" || parts === null) {
			this.renderRow(parent, "File", event.calendarPath, true);
			return;
		}
		const server = this.host.settings.servers.find((entry) => entry.id === parts.serverId);
		if (server) {
			this.renderRow(parent, "Server", serverSectionTitle(server), true);
			this.renderRow(parent, "Account", accountLabel(server), true);
		}
		this.renderRow(parent, "Path", parts.path, true);
	}

	/**
	 * The description as MARKDOWN (0.6.20), rendered by Obsidian's own renderer — so
	 * bullet lists, bold, italics, external hyperlinks and `[[internal links]]` all
	 * read and behave as they do in a note. Until 0.6.20 it was plain text in a
	 * `white-space: pre-wrap` box: a description holding Markdown showed its
	 * asterisks, and a link was a string.
	 *
	 * Three guards, because a description comes from a calendar the user does not
	 * control:
	 *
	 *  - the TEXT is unescaped and stripped of embed syntax first
	 *    (`descriptionMarkdown` in description.ts), so `![[…]]` and `![…](…)` never
	 *    reach the renderer and nothing is ever fetched for them;
	 *  - whatever the renderer produced that could still load something —
	 *    `img`, `iframe`, `audio`, `video`, `.internal-embed`, `.external-embed`,
	 *    from raw HTML in the text — is deleted as soon as it lands;
	 *  - the `Component` the renderer registers its handlers on is loaded with the
	 *    popup and unloaded with it, so nothing outlives the block.
	 *
	 * Clicking an `a.internal-link` opens the note and closes the popup — a link in
	 * a popup is a way to leave it. The click is caught in the CAPTURE phase here,
	 * so it is decided before any handler the renderer itself put on the anchor.
	 * An external link is left to Obsidian, which opens it in the browser.
	 *
	 * `sourcePath` is the first linked note's path when the event has one — that is
	 * what makes a relative link inside the description resolve against the note the
	 * event belongs to — and "" otherwise.
	 */
	private renderDescription(parent: HTMLElement): void {
		const text = descriptionMarkdown(this.event.description);
		if (text === "") return;
		const desc = el(parent, "div", "lam-modal-desc");
		this.descEl = desc;
		const component = this.markdown;
		if (component === null) return;

		desc.addEventListener(
			"click",
			(evt) => {
				const target = evt.target;
				const link = target instanceof HTMLElement ? target.closest("a.internal-link") : null;
				if (link === null) return;
				evt.preventDefault();
				evt.stopPropagation();
				const note = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
				this.close();
				void this.app.workspace.openLinkText(note, this.descriptionSourcePath(), false);
			},
			true,
		);

		void MarkdownRenderer.render(this.app, text, desc, this.descriptionSourcePath(), component).then(() => {
			// Nothing remote survives, whatever way it got in.
			const remote = desc.querySelectorAll("img, iframe, audio, video, .internal-embed, .external-embed");
			for (const node of Array.from(remote)) node.remove();
		});
	}

	/** What a relative link in the description resolves against: the event's note, or "". */
	private descriptionSourcePath(): string {
		return this.event.notes?.[0] ?? "";
	}

	/**
	 * **Show more** / **Show less** (0.6.15), under the description it belongs to: a
	 * text link, not a bar, underlined and muted.
	 *
	 * 0.6.20 made it do more than un-clamp the description — it opens the source
	 * details too (`renderSource`), so it is always drawn. 0.6.19's "only when the
	 * clamp actually cuts something off" check is gone with that: there is always
	 * more behind it now, and it can no longer vanish a frame after the popup opens.
	 */
	private renderToggle(parent: HTMLElement): void {
		const toggle = el(parent, "button", "lam-modal-toggle", "Show more");
		toggle.type = "button";
		toggle.addEventListener("click", () => {
			this.expanded = !this.expanded;
			parent.toggleClass("is-expanded", this.expanded);
			this.descEl?.toggleClass("is-expanded", this.expanded);
			toggle.setText(this.expanded ? "Show less" : "Show more");
		});
	}

	/** The notes this own event tracks, as internal links that open them. */
	private renderNotes(parent: HTMLElement, notes: string[]): void {
		const line = el(parent, "div", "lam-modal-row");
		el(line, "span", "lam-modal-label", "Notes");
		const list = el(line, "span", "lam-modal-value lam-modal-notes");
		for (const note of notes) {
			const link = clickable(list, "span", "lam-modal-link", () => this.openNote(note), note);
			link.title = `Open ${note}`;
		}
	}

	private openNote(note: string): void {
		this.close();
		const file = this.app.vault.getAbstractFileByPath(note);
		if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
		else void this.app.workspace.openLinkText(note, "", false);
	}

	/**
	 * **Mark done** / **Mark not done** (0.6.13), a native Obsidian button in the
	 * modal's button row (0.6.15 dropped its bespoke styling). A cancelled event
	 * never gets one: there is nothing left to do.
	 */
	private renderDoneAction(actions: HTMLElement): void {
		const done = this.host.isEventDone(this.event);
		const button = el(actions, "button", "", done ? "Mark not done" : "Mark done");
		button.type = "button";
		button.addEventListener("click", () => {
			this.close();
			void this.host.toggleEventDone(this.event);
		});
	}

	/**
	 * The buttons of an event Lam may change: **Mark done** (unless it is
	 * cancelled), then **Edit** — the call to action, since it is the one that
	 * changes the event.
	 *
	 * 0.6.20 took **Delete** out of here: the popup is where an event is READ, and
	 * a destructive button in it sat one tap from a stray press. It is in the edit
	 * form now, behind the same confirmation (`deleteEventPrompt`).
	 */
	private renderActions(actions: HTMLElement, cancelled = false): void {
		// Only a server series gets the "series" wording: deleting an own event
		// removes the whole event from its file, and its form refuses an RRULE.
		const series = this.event.source === "caldav" && this.event.recurring === true;

		if (!cancelled) this.renderDoneAction(actions);
		const edit = el(actions, "button", "mod-cta", series ? "Edit series" : "Edit");
		edit.type = "button";
		edit.addEventListener("click", () => {
			this.close();
			this.host.editEvent(this.event);
		});
	}
}

/** A one-question confirmation, in Obsidian's own modal chrome. */
class ConfirmModal extends Modal {
	private readonly question: string;
	private readonly message: string;
	private readonly confirmLabel: string;
	private readonly onConfirm: () => void;

	constructor(app: App, question: string, message: string, confirmLabel: string, onConfirm: () => void) {
		super(app);
		this.question = question;
		this.message = message;
		this.confirmLabel = confirmLabel;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		this.titleEl.setText(this.question);
		this.contentEl.addClass("lam-modal");
		lamModalShell(this);
		el(this.contentEl, "p", "lam-modal-value", this.message);
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((button) =>
				button
					.setButtonText(this.confirmLabel)
					.setWarning()
					.onClick(() => {
						this.close();
						this.onConfirm();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * What a deletion needs from the plugin — nothing the details popup or the event
 * form does not already have.
 */
export interface DeleteHost {
	app: App;
	deleteEvent(event: CalendarEvent): Promise<void>;
}

/**
 * What deleting THIS event asks, and the word that does it: a server series loses
 * every occurrence of it, an own event goes out of Lam's one file, and anything
 * else is deleted from the collection its calendar names.
 *
 * "Delete series" is the server wording only: deleting an own event already
 * removes the whole event, and its form refuses an RRULE in the first place.
 */
export function deleteEventPrompt(event: CalendarEvent): { question: string; message: string; label: string } {
	const series = event.source === "caldav" && event.recurring === true;
	const own = event.source === "own";
	const where = own ? "Lam's own calendar" : `“${event.calendarName}”`;
	if (series) {
		return {
			question: "Delete this series?",
			message: `Every occurrence of “${event.title}” will be removed from ${where}. This cannot be undone.`,
			label: "Delete series",
		};
	}
	return {
		question: "Delete this event?",
		message: own
			? `“${event.title}” will be removed from Lam's own calendar. This cannot be undone.`
			: `“${event.title}” will be deleted from ${where}. This cannot be undone.`,
		label: "Delete",
	};
}

/**
 * Ask, then delete (0.6.20): the one confirmation and the one call, now that the
 * edit form owns the button rather than the details popup. `after` runs when the
 * user has confirmed and before the write starts — the form closes itself with it,
 * so a cancelled confirmation leaves the form exactly where it was.
 */
export function confirmDeleteEvent(host: DeleteHost, event: CalendarEvent, after?: () => void): void {
	const { question, message, label } = deleteEventPrompt(event);
	new ConfirmModal(host.app, question, message, label, () => {
		after?.();
		void host.deleteEvent(event);
	}).open();
}

/** Open one event's details. */
export function showEventModal(host: LamHost, event: CalendarEvent): void {
	new EventModal(host, event).open();
}

/* ------------------------------------------------------------------ */
/* The shell both views share                                          */
/* ------------------------------------------------------------------ */

/**
 * How often an open view asks the clock whether any row's state changed (0.6.17),
 * in milliseconds. A minute is the resolution of everything a passed event is
 * decided by: an event's end is a local `YYYY-MM-DDTHH:mm`, and the day rolls
 * over at midnight.
 */
const PASSED_TICK_MS = 60_000;

/**
 * An ItemView that owns nothing but the pane: it measures the container,
 * empties it and hands it to the subclass, and redraws when the data changes.
 * The data itself lives in the plugin — see `LamHost`.
 *
 * It also owns the one filter the header menu cannot save (0.6.16): the "When"
 * choice, which is view-level by design and is back on All every time the view
 * opens.
 *
 * And it owns the clock (0.6.17): whether an event has passed is decided on every
 * render, so an open view has to notice the minute it changes. A one-minute tick
 * takes a fingerprint of the states on screen — the days on show, and which of
 * their events read done or overdue — and redraws only when that fingerprint
 * moved. A quiet minute costs one pass over the events already in memory; a month
 * of them is nothing, and a redraw is what would cost.
 */
export abstract class LamViewBase extends ItemView implements FilterMenuView {
	protected readonly host: LamHost;
	protected narrow = false;
	private resizeObserver: ResizeObserver | null = null;
	/** The "When" choice on screen — never written to settings. */
	private whenChoice: WhenFilter = "all";
	/** The states the last render drew — what the minute tick compares against. */
	private stateFingerprint = "";

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf);
		this.host = host;
	}

	/** The header filter menu's "When" (see `FilterMenuView`). */
	get when(): WhenFilter {
		return this.whenChoice;
	}

	setWhen(when: WhenFilter): void {
		if (this.whenChoice === when) return;
		this.whenChoice = when;
		this.redraw();
	}

	/**
	 * The filter every LIST surface in this view draws with: the saved status
	 * flags, today, the week start, and this view's "When".
	 */
	protected rowFilter(): ListFilter {
		return listFilter(this.host.settings, this.whenChoice, todayYmd());
	}

	abstract getViewType(): string;
	abstract getDisplayText(): string;
	abstract getIcon(): string;

	/** Draw the view's own content into an empty container. */
	protected abstract renderView(root: HTMLElement): void;

	async onOpen(): Promise<void> {
		// "When" is view-level: a freshly opened view starts on All.
		this.whenChoice = "all";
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
		// A passed event has to LOOK passed without anything being touched: the tick
		// that notices is cheap and only redraws when a row's state really moved.
		this.registerInterval(window.setInterval(() => this.tickClock(), PASSED_TICK_MS));
	}

	/**
	 * The states on screen, as one string: today, and every event drawn done or
	 * overdue. Two of them changing is the only thing the clock can do to this view
	 * — an event passes once, and the day ends once — so an equal string means
	 * there is nothing to redraw.
	 */
	private stateSignature(): string {
		const events = this.host.getEventIndex(this.visibleRange()).all();
		const marked: string[] = [];
		for (const event of events) {
			const state = this.host.eventState(event);
			if (!state.done && !state.overdue) continue;
			marked.push(`${event.uid}\u0000${event.start}\u0000${state.overdue ? "o" : "d"}`);
		}
		return `${todayYmd()}\u0000${marked.sort().join("\u0001")}`;
	}

	/** Ask the clock whether anything on screen changed; redraw when it did. */
	private tickClock(): void {
		const next = this.stateSignature();
		if (next === this.stateFingerprint) return;
		this.stateFingerprint = next;
		this.redraw();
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
		// "Marker style" (0.6.14) is one class on the view root: dots (the default)
		// or squares, for every mark Month, Year and the sidebar draw — and, since
		// 0.6.19, the popup's own marker, which asks the same question of `marks.ts`.
		root.toggleClass(MARKERS_SQUARES_CLASS, squareMarkers(this.host.settings.markerStyle));
		// Tell the plugin what is on screen: with a CalDAV server configured this
		// is what keeps its cache covering the visible window.
		this.host.ensureRange(this.visibleRange());
		this.renderView(root);
		// What was just drawn is what the next minute compares against.
		this.stateFingerprint = this.stateSignature();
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
	// A block shows one day, so that day is always the first of its week.
	dayHeadingNotes(host, head, day, true);
	// The same "· Today" a day heading draws (0.6.21): the block's head is the
	// same flex row of date, notes and suffix.
	if (day === todayYmd()) todaySuffix(head);

	host.ensureRange({ from: day, to: day });
	const events = host.getEventIndex({ from: day, to: day });
	const tasks = host.getTaskIndex();
	const body = el(container, "div", "lam-block-body");
	// The same row renderer as every other list surface (the block draws its own
	// heading, so the day heading is left out).
	renderDayRows(host, body, day, events, tasks, false);
}
