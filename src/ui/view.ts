/** The two views' shared base: the view class, the list rows and ```lam``` blocks. */

import {
	getIconIds,
	ItemView,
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
	priorityMark,
	taskLateLabel,
} from "../agenda";
import { filterSlice, listFilter, overdueInstances, overdueSlice, type ListFilter, type WhenFilter } from "../filter";
import { openFilterSheet, type FilterMenuView } from "./filterMenu";
import { fitModal, stretchModalTitle } from "./modalFit";
import { scrollKey, scrollMemo, scrollOffset } from "../scroll";
import { openIconPicker } from "./iconPicker";
import { descriptionDoc, type BlockNode, type InlineNode } from "../description";
import {
	MARK_COUNT_SIZE,
	MARK_GAP,
	MARK_SIZE,
	MARK_SLOTS,
	MARKER_STYLE_CLASSES,
	dayMarkPlan,
	fitDayMarks,
	hiddenMarkCount,
	hiddenMarkLabel,
	markRoom,
	markerColor,
	markerStyleClass,
	type CountFit,
	type MarksRoom,
} from "../marks";

export type { MarksRoom } from "../marks";
import { EventIndex, daySlice, eventTimeRange, taskTimeText, timedItems, type DaySlice } from "../model";
import { eventDueRow, eventStateLine, type EventState } from "../passed";
import { matchesTask, parseQuery, type SearchQuery } from "../search";
import { accountLabel, caldavKeyParts, serverSectionTitle, tasksColor, tasksShown } from "../sources";
import { isDone } from "../tasks";
import { checkboxLook, isDoneType } from "../statuses";
import { ownFilePath } from "../own";
import { repeatLabel } from "../repeatMark";
import { todayMark } from "../todayMark";
import type {
	CalendarEvent,
	EventSeed,
	LamData,
	MarkerStyle,
	TaskInstance,
	TaskStatus,
	TaskStatusType,
	VaultTask,
} from "../types";

/** The right-sidebar view: one compact month plus that day's agenda. */
export const VIEW_TYPE_LAM = "lam-view";
/** The full calendar, opened as a tab in the main workspace area. */
export const VIEW_TYPE_LAM_PANEL = "lam-panel";

/** Container width below which the compact layouts are used. */
const NARROW_WIDTH = 560;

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
	publishOwn(): Promise<void>;
	ensureRange(range: { from: string; to: string }): void;
	/** True when the last server fetch failed and the cache is what is shown. */
	isOffline(): boolean;
	/** `last synced HH:MM`, or "" before the first successful server fetch. */
	lastSyncLabel(): string;
	toggleTask(task: VaultTask): Promise<void>;
	/** Tick one day of a task — a repeating task's projected occurrence writes a
	 *  finished copy for that day; its own occurrence toggles the line. */
	toggleTaskOn(task: VaultTask, day: string): Promise<void>;
	eventState(event: CalendarEvent): EventState;
	isEventDone(event: CalendarEvent): boolean;
	toggleEventDone(event: CalendarEvent): Promise<void>;
	/** Set (or clear, with `""`) one event's emoji, wherever that event can hold it. */
	setEventIcon(event: CalendarEvent, icon: string): Promise<void>;
	/** The emoji an event wears right now — its own property, else Lam's data. */
	eventIcon(event: CalendarEvent): string;
	/** Remember an emoji in the picker's recent list. */
	rememberIcon(icon: string): Promise<void>;
	/** Set (or clear, with `""`) one task line's `[icon:: …]` field. */
	setTaskIcon(task: VaultTask, icon: string): Promise<void>;
	taskStatuses(): TaskStatus[];
	setTaskStatus(task: VaultTask, symbol: string): Promise<void>;
	/** Set the status of one day; `""` (open) removes that day's finished copy. */
	setTaskStatusOn(task: VaultTask, day: string, symbol: string): Promise<void>;
	openTask(task: VaultTask): Promise<void>;
	/** Reveal the full calendar panel, reusing its tab when it is open. */
	openPanel(): Promise<void>;
	/** Reveal the sidebar view, reusing its leaf when it is open. */
	openSidebar(): Promise<void>;
	/** Open Obsidian's settings on Lam's own tab. */
	openSettings(): void;
	/** Open the "new event" form for Lam's own calendar, pre-filled from `seed`. */
	createEvent(seed: EventSeed): void;
	editEvent(event: CalendarEvent): void;
	/** Delete one own event, or one server resource (a whole series). */
	deleteEvent(event: CalendarEvent): Promise<void>;
	/** Every `.ics` file path in the vault — what the calendar lists are built from. */
	vaultPaths(): string[];
	/** The event UIDs one vault `.ics` file holds, as last read — its fingerprint. */
	calendarUids(path: string): readonly string[];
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

export function lamModalShell(modal: Modal): void {
	modal.modalEl.addClass("lam-modal-shell");
	modal.containerEl.addClass("lam-modal-shell");
}

function canEditEvent(host: LamHost, event: CalendarEvent): boolean {
	if (event.recurrenceOverride === true) return false;
	if (event.source === "own") return true;
	if (event.source !== "caldav") return false;
	return host.settings.calendars[event.calendarPath]?.writable === true;
}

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

const LONG_PRESS_GRACE_MS = 700;

/** A horizontal drag shorter than this does not count as a swipe (px). */
const SWIPE_MIN = 40;

/** A swipe must also be this much more sideways than up-or-down. */
const SWIPE_RATIO = 1.5;

/** How long after a swipe the click it ends with is swallowed (ms). */
const SWIPE_TAP_MS = 400;

/** Left/right swipe on `target`: a mostly sideways drag past `SWIPE_MIN` steps one
 *  whole unit, and the click that ends it is swallowed — a swipe is not a tap. */
export function attachSwipe(target: HTMLElement, onSwipe: (delta: number) => void): void {
	let startX = 0;
	let startY = 0;
	let tracking = false;
	let swallowUntil = 0;
	target.addEventListener(
		"touchstart",
		(evt) => {
			const touch = evt.touches[0];
			tracking = evt.touches.length === 1 && touch !== undefined;
			if (!tracking || !touch) return;
			startX = touch.clientX;
			startY = touch.clientY;
		},
		{ passive: true },
	);
	target.addEventListener(
		"touchend",
		(evt) => {
			if (!tracking) return;
			tracking = false;
			const touch = evt.changedTouches[0];
			if (!touch) return;
			const dx = touch.clientX - startX;
			const dy = touch.clientY - startY;
			if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * SWIPE_RATIO) return;
			swallowUntil = Date.now() + SWIPE_TAP_MS;
			onSwipe(dx < 0 ? 1 : -1);
		},
		{ passive: true },
	);
	// The gesture still ends with a click on the cell it started over; it must not
	// also select that day or drop an hour.
	target.addEventListener(
		"click",
		(evt) => {
			if (Date.now() >= swallowUntil) return;
			evt.stopPropagation();
			evt.preventDefault();
		},
		true,
	);
}

/** Obsidian's mobile drawer opens on a sideways swipe unless an ancestor opts out —
 *  the undocumented `data-ignore-swipe` its own sliders and drag handles wear. A grid
 *  whose swipes are Lam's says so, and nothing else in the view does. */
export function ignoreSwipe(target: HTMLElement): void {
	target.setAttribute("data-ignore-swipe", "true");
}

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

export function renderSyncNote(host: LamHost, header: HTMLElement): void {
	if (!host.isOffline()) return;
	const label = host.lastSyncLabel();
	el(header, "span", "lam-sync-note", label === "" ? "offline" : `offline · ${label}`);
}

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */

/** How long the field waits after a keystroke before the view is re-drawn. */
const SEARCH_DEBOUNCE_MS = 150;

const SEARCH_TAP_DEDUPE_MS = 700;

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
			this.dismiss();
		});
		const clear = iconButton(row, "x", "Clear search", () => this.tap());
		clear.addClass("lam-search-clear");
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
/* ------------------------------------------------------------------ */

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

/** The row's marker: the real Obsidian checkbox, inside the leading cell. */
const MARKER_CLASS = "lam-row-marker";

/** The leading cell: a task's checkbox, or an event's time. */
const LEAD_CLASS = "lam-row-lead";

/** The title cell: the title, and a task's priority icon in front of it. */
const MAIN_CLASS = "lam-row-main";

/** The trailing cell: only a "3 d. late" ever goes in it. */
const RIGHT_CLASS = "lam-row-right";

/** One flex run across the lead and title columns: an untimed task's box and title. */
const RUN_CLASS = "lam-row-run";

interface DoneTarget {
	done: boolean;
	toggle: () => void;
}

/** "Mark done" / "Mark not done" — what the two done controls say they do. */
function doneLabel(done: boolean): string {
	return done ? "Mark not done" : "Mark done";
}

/** The time cell: an optional muted `start`/`end`/`due`, then the time itself. */
function rowTime(lead: HTMLElement, text: string, target?: DoneTarget, keyword = ""): void {
	const time = target
		? clickable(lead, "span", "lam-row-time lam-row-toggle", (evt) => {
				// The row's own click opens the details modal; this one marks the day.
				evt.stopPropagation();
				target.toggle();
			})
		: el(lead, "span", "lam-row-time");
	if (keyword !== "") el(time, "span", "lam-row-time-keyword", keyword);
	el(time, "span", "lam-row-time-text", text);
	if (target) {
		time.setAttribute("aria-label", doneLabel(target.done));
		time.title = doneLabel(target.done);
	}
}

/** The class a row wears when it has no trailing cell: its title then runs to the
 *  row's own end instead of stopping where a badge would have started. */
const TITLE_ONLY_CLASS = "is-title-only";

/** The row's trailing cell: nothing but how late it is, when it is. A late task
 *  wears the same one as a late event, and no other row has a third cell — so a row
 *  that gets none says so, and takes that column back for its title. */
function rowLate(row: HTMLElement, late: string): boolean {
	if (late === "") return false;
	const right = el(row, "span", RIGHT_CLASS);
	el(right, "span", "lam-row-when is-late lam-row-late", late);
	return true;
}

/** Two checkbox characters naming the same status — `[X]` is `[x]`. */
function sameStatusSymbol(a: string, b: string): boolean {
	return a === b || a.toLowerCase() === b.toLowerCase();
}

/** The one mark a task's box carries: Obsidian's own checkbox, ticked for a done
 *  status alone, and the status's character in the box for every other one. */
export function taskCheckbox(
	parent: HTMLElement,
	statusSymbol: string,
	statusType: TaskStatusType,
): HTMLInputElement {
	const look = checkboxLook(statusType);
	const box = el(parent, "input", "task-list-item-checkbox");
	box.type = "checkbox";
	box.checked = look.checked;
	box.dataset.task = statusSymbol;
	if (look.symbolShown) {
		const mark = el(parent, "span", "lam-task-mark", statusSymbol);
		mark.setAttribute("aria-hidden", "true");
	}
	return box;
}

function watchMenuPress(target: HTMLElement, onOpen: (at: { x: number; y: number }) => void): () => boolean {
	// A hold on a row is a gesture, not a selection: the row's text is not there
	// to be selected, and a callout popping up over the menu would swallow it.
	target.addClass("lam-hold");
	let armed = false;
	let timer: number | null = null;
	let origin: { x: number; y: number } | null = null;
	/** When this gesture last opened its menu — see `LONG_PRESS_GRACE_MS`. */
	let firedAt = 0;

	/** One press, one menu: the `contextmenu` Android fires after a long press is
	 *  the same gesture, not a second one, so the sheet is not drawn twice. */
	const open = (at: { x: number; y: number }): void => {
		const now = Date.now();
		if (now - firedAt < LONG_PRESS_GRACE_MS) return;
		firedAt = now;
		onOpen(at);
	};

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
		open({ x: evt.clientX, y: evt.clientY });
	});

	target.addEventListener("pointerdown", (evt) => {
		if (evt.pointerType === "mouse") return;
		// A row inside another one that watches the same gesture must not also arm.
		evt.stopPropagation();
		clear();
		armed = false;
		origin = { x: evt.clientX, y: evt.clientY };
		timer = window.setTimeout(() => {
			timer = null;
			armed = true;
			open({ x: evt.clientX, y: evt.clientY });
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

/** A status as its menu row reads: the box it writes, then its name — `[ ] Todo`. */
function statusMenuTitle(status: TaskStatus): DocumentFragment {
	const fragment = createFragment();
	fragment.createSpan({ cls: "lam-status-mark", text: `[${status.symbol}]` });
	if (status.name !== "") fragment.appendText(` ${status.name}`);
	return fragment;
}

/** The status menu: the task's own text as its title, then every status the
 *  Tasks settings hold, in their order, the current one ticked. */
function openStatusMenu(host: LamHost, task: VaultTask, at: { x: number; y: number }): void {
	const menu = new Menu();
	menu.addItem((item) => item.setTitle(task.text).setIsLabel(true));
	menu.addSeparator();
	for (const status of host.taskStatuses()) {
		// A NON_TASK symbol is not a task state; it cannot be chosen here.
		if (status.type === "NON_TASK") continue;
		menu.addItem((item) =>
			item
				.setTitle(statusMenuTitle(status))
				.setChecked(sameStatusSymbol(status.symbol, task.statusSymbol))
				.onClick(() => void host.setTaskStatus(task, status.symbol)),
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item.setTitle("Set emoji…").onClick(() =>
			openIconPicker(host, task.icon ?? "", (icon) => void host.setTaskIcon(task, icon)),
		),
	);
	if (task.icon) {
		menu.addItem((item) =>
			item.setTitle("Remove emoji").onClick(() => void host.setTaskIcon(task, "")),
		);
	}
	menu.showAtPosition({ x: at.x, y: at.y, overlap: true });
}

/** One day of a repeating task: it can only be finished, cancelled or left
 *  open, because anything else would be a line Lam does not write for a day. */
function openDayStatusMenu(
	host: LamHost,
	task: VaultTask,
	day: string,
	at: { x: number; y: number },
): void {
	const menu = new Menu();
	menu.addItem((item) => item.setTitle(`${task.text} — ${day}`).setIsLabel(true));
	menu.addSeparator();
	for (const status of host.taskStatuses()) {
		if (!isDoneType(status.type)) continue;
		menu.addItem((item) =>
			item
				.setTitle(statusMenuTitle(status))
				.onClick(() => void host.setTaskStatusOn(task, day, status.symbol)),
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item.setTitle("Open").onClick(() => void host.setTaskStatusOn(task, day, "")),
	);
	menu.showAtPosition({ x: at.x, y: at.y, overlap: true });
}

/** A long press (or a right click) anywhere on a task's row opens its status
 *  menu; the caller asks `consume()` in its taps so the press fires only one. */
export function watchTaskStatusMenu(
	host: LamHost,
	element: HTMLElement,
	instance: { task: VaultTask; future?: boolean; date?: string },
): () => boolean {
	return watchMenuPress(element, (at) => {
		if (instance.future === true && instance.date) {
			openDayStatusMenu(host, instance.task, instance.date, at);
			return;
		}
		openStatusMenu(host, instance.task, at);
	});
}

function renderTaskRow(host: LamHost, parent: HTMLElement, instance: TaskInstance): void {
	const { task } = instance;
	const type = task.statusType;
	const classes = ["lam-row", "lam-row-task"];
	if (instance.future) classes.push("is-future");
	if (instance.overdue) classes.push("is-overdue");
	if (type === "DONE") classes.push("is-done");
	if (type === "CANCELLED") classes.push("is-cancelled");
	const row = el(parent, "div", classes.join(" "));

	// An untimed task's box and title are one run across the lead and title
	// columns: the title starts a gap after the box, not at the time column.
	const time = task.time;
	const lead = time ? el(row, "span", LEAD_CLASS) : el(row, "span", RUN_CLASS);
	const marker = el(lead, "span", `${MARKER_CLASS} task-list-item`);
	if (time) rowTime(lead, taskTimeText(time), undefined, time.kind ?? "");

	const look = checkboxLook(type);
	const box = taskCheckbox(marker, task.statusSymbol, type);
	if (instance.future) {
		box.setAttribute("aria-label", `Finish ${instance.date}`);
		box.title = `Finish this day of the repeating task (${instance.date})`;
	} else {
		box.setAttribute("aria-label", "Change task status");
	}

	// The whole row takes the press, not just the box: a long hold anywhere on it
	// is "change this task's status".
	const consumePress = watchTaskStatusMenu(host, row, instance);
	box.addEventListener("click", (evt) => {
		// Obsidian's box is unchecked and checked from the note, never by the browser.
		evt.preventDefault();
		evt.stopPropagation();
		box.checked = look.checked;
		// The click that ends a long press already opened the menu.
		if (consumePress()) return;
		box.disabled = true;
		if (instance.future) void host.toggleTaskOn(task, instance.date);
		else void host.toggleTask(task);
	});

	// The title is the second column's cell; an untimed task's box shares it.
	const main = el(time ? row : lead, "span", MAIN_CLASS);
	const mark = priorityMark(task.priority);
	if (mark) {
		const prio = el(main, "span", `lam-row-prio is-${mark.tone}`);
		setIcon(prio, mark.icon);
		prio.setAttribute("aria-label", mark.label);
		prio.title = mark.label;
	}

	if (task.icon) el(main, "span", "lam-icon", task.icon);
	const title = el(main, "span", "lam-row-title", task.text);
	// A repeating line — its own day, a projected one, or a day's finished copy —
	// carries a small repeat icon after its title, so it is told apart at a glance.
	const repeats = repeatLabel(host.getTasks(), task);
	if (repeats !== "") {
		const icon = el(main, "span", "lam-row-repeat");
		setIcon(icon, "repeat");
		icon.setAttribute("aria-label", repeats);
		icon.title = repeats;
		// The title keeps its own width so the icon sits right after the text.
		main.addClass("has-repeat");
	}
	title.addEventListener("click", (evt) => {
		evt.stopPropagation();
		// A press that ended here opened the status menu; it is not a tap.
		if (consumePress()) return;
		void host.openTask(task);
	});

	const late = taskLateLabel(instance, todayYmd());
	const color = tasksColor(host.settings.calendars);
	const edge = markerColor(color);
	if (edge !== "") row.style.setProperty("--lam-row-edge", edge);
	if (!rowLate(row, late ?? "")) row.addClass(TITLE_ONLY_CLASS);
}

function renderEventRow(host: LamHost, parent: HTMLElement, event: CalendarEvent): void {
	const status = event.status ?? "confirmed";
	const state = host.eventState(event);
	const classes = ["lam-row", "lam-row-event"];
	if (status === "cancelled") classes.push("is-cancelled");
	if (status === "tentative") classes.push("is-tentative");
	if (state.done) classes.push("is-done");
	if (state.overdue) classes.push("is-overdue");
	const row = el(parent, "div", classes.join(" "));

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
	if (event.icon) el(main, "span", "lam-icon", event.icon);
	const title = el(main, "span", "lam-row-title", event.title);
	if (status === "cancelled") el(title, "span", "lam-row-flag", "cancelled");
	if (status === "tentative") el(title, "span", "lam-row-flag", "tentative");

	// No calendar name: the row's colour edge says which calendar it is.
	if (!rowLate(row, state.late)) row.addClass(TITLE_ONLY_CLASS);
	row.addEventListener("click", () => showEventModal(host, event));
	watchEventLongPress(host, row, event);
}

/** A heading unit is `white-space: nowrap`, and no space inside one can break, so the
 *  space that separates it from the unit before it is a text node of its own. */
function headingUnit(parent: HTMLElement, cls: string, text: string, lead: string): HTMLElement {
	if (lead !== "") parent.appendText(lead);
	return el(parent, "span", cls, `${dayHeadingSeparator()}${text}`);
}

export function distanceSuffix(parent: HTMLElement, day: string, warningDays: number, lead = ""): void {
	const today = todayYmd();
	const away = dayDistanceLabel(day, today);
	if (!away) return;
	const near = isWithinWarningWindow(day, today, warningDays);
	headingUnit(parent, near ? "lam-heading-away is-near" : "lam-heading-away", away, lead);
}

export function dayHeadingNotes(
	host: LamHost,
	parent: HTMLElement,
	day: string,
	firstShownWeek = false,
	lead = "",
): void {
	const { showWeekNumbers, showDayNumbers, weekStart } = host.settings;
	if (showWeekNumbers && (firstShownWeek || weekday(day) === weekStart)) {
		headingUnit(parent, "lam-heading-note", `W${weekNumber(day, weekStart)}`, lead);
	}
	if (showDayNumbers) {
		headingUnit(parent, "lam-heading-note", `day ${dayOfYear(day)}`, lead);
	}
}

function dayHeading(host: LamHost, parent: HTMLElement, day: string, distance = false, firstShownWeek = false): void {
	const heading = el(parent, "div", day === todayYmd() ? "lam-day-heading is-today" : "lam-day-heading");
	el(heading, "span", "lam-day-heading-text", longDayLabel(day));
	// The heading flows as text: each gap is a plain space, so a narrow heading
	// wraps the notes under the date instead of running past the edge.
	dayHeadingNotes(host, heading, day, firstShownWeek, " ");
	if (day === todayYmd()) {
		todaySuffix(heading, " ");
	} else if (distance) {
		distanceSuffix(heading, day, host.settings.deadlineWarningDays, " ");
	}
}

const TODAY_CLASS = "lam-heading-today";

/** The dot and the word are one span, so the dot cannot take a different colour.
 *  The whole word is drawn; the caller fits it once the heading is laid out. */
function todaySuffix(parent: HTMLElement, lead = ""): void {
	const span = headingUnit(parent, TODAY_CLASS, todayMark(true), lead);
	span.setAttribute("aria-label", "Today");
	span.title = "Today";
}

/** Whether the today marker starts on the line the date starts on. Positions, not
 *  heights: the heading's padding made every heading look taller than one line. */
function todayFitsHeading(heading: HTMLElement): boolean {
	const first = heading.firstElementChild;
	const mark = heading.querySelector<HTMLElement>(`.${TODAY_CLASS}`);
	if (!(first instanceof HTMLElement) || !mark) return true;
	const line = mark.getBoundingClientRect().height;
	return mark.getBoundingClientRect().top - first.getBoundingClientRect().top < line / 2;
}

/** "· Today" when that leaves the heading on one line, "· T" when it does not —
 *  measured with the whole word in place each time, so it cannot flap. */
function fitTodayMark(mark: HTMLElement): void {
	const heading = mark.parentElement;
	const lead = dayHeadingSeparator();
	mark.setText(`${lead}${todayMark(true)}`);
	if (!heading) return;
	mark.setText(`${lead}${todayMark(todayFitsHeading(heading))}`);
}

/** Fit every today marker under `root` and answer the headings that carry one, so a
 *  view can watch them as the phone folds and the panel is dragged narrow. */
export function fitTodayMarks(root: HTMLElement): HTMLElement[] {
	const headings: HTMLElement[] = [];
	for (const mark of Array.from(root.querySelectorAll<HTMLElement>(`.${TODAY_CLASS}`))) {
		fitTodayMark(mark);
		const heading = mark.parentElement;
		if (heading) headings.push(heading);
	}
	return headings;
}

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
		});
	}
	fitRowColumns(list);
	return new Set(tasks);
}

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
	if (applied.when === "overdue" && day === applied.today) {
		slice = overdueSlice(slice, events, host.settings.calendars, host.settings.doneEvents, now);
	}
	return filterSlice(slice, applied, host.settings.doneEvents, host.settings.calendars, now);
}

/** The filter a list surface uses when it has no header of its own. */
function defaultFilter(host: LamHost): ListFilter {
	return listFilter(host.settings, "all", todayYmd());
}

export function listTasks(
	host: LamHost,
	tasks: Map<string, TaskInstance[]>,
	filter: ListFilter,
): Map<string, TaskInstance[]> {
	if (filter.when !== "overdue") return tasks;
	return new Map([[filter.today, overdueInstances(host.getTasks(), filter.today)]]);
}

export function dayHasRows(
	host: LamHost,
	day: string,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	filter?: ListFilter,
): boolean {
	return sliceSize(listSlice(host, day, events, tasks, filter)) > 0;
}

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
	// A timed task sorts among the timed events; the untimed ones follow them.
	for (const item of timedItems(slice)) {
		if (item.kind === "event") {
			renderEventRow(host, list, item.event);
			continue;
		}
		if (skip?.has(item.task.task)) continue;
		renderTaskRow(host, list, item.task);
	}
	for (const instance of slice.tasks) {
		if (instance.task.time) continue;
		if (skip?.has(instance.task)) continue;
		renderTaskRow(host, list, instance);
	}
	// "Nothing scheduled" only when the day really holds nothing: a task drawn
	// in the High priority section above is not a blank day.
	if (slice.allDay.length + slice.timed.length + slice.tasks.length === 0) {
		el(list, "div", "lam-empty", "Nothing scheduled.");
	}
	fitRowColumns(list);
}

/** A list whose every row lacks a trailing cell drops that column, so its titles
 *  run to the edge instead of stopping where a label would have started. */
function fitRowColumns(list: HTMLElement): void {
	if (list.querySelector(`.${RIGHT_CLASS}`)) return;
	list.addClass(TITLE_ONLY_CLASS);
}

/** How many compact chips a day's slice can produce at most. */
function sliceSize(slice: DaySlice): number {
	return slice.allDay.length + slice.timed.length + slice.tasks.length;
}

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
		watchEventLongPress(host, chip, event);
		const bar = el(chip, "span", "lam-chip-bar");
		bar.style.backgroundColor = event.color;
		if (!event.allDay) el(chip, "span", "lam-chip-time", formatTime(event.start));
		if (event.icon) el(chip, "span", "lam-icon", event.icon);
		el(chip, "span", "lam-chip-title", event.title);
		chip.toggleClass("is-done", host.isEventDone(event));
		shown++;
	}
	for (const instance of slice.tasks) {
		if (shown >= max) break;
		const chip = clickable(parent, "div", "lam-chip lam-chip-task", (evt) => {
			evt.stopPropagation();
			void host.openTask(instance.task);
		});
		const box = el(chip, "span", "lam-box");
		// A chip is a shortcut to the note, so its box is a picture of the status.
		taskCheckbox(box, instance.task.statusSymbol, instance.task.statusType).tabIndex = -1;
		if (instance.task.icon) el(chip, "span", "lam-icon", instance.task.icon);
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

/** A row's week number, in either month grid: one leading cell holding the number
 *  in the day number's own line box, so the two sit on one baseline (styles.css). */
export function weekNumberCell(parent: HTMLElement, week: number): void {
	const cell = el(parent, "div", "lam-week-num");
	el(cell, "span", "lam-week-label", String(week));
}

/** The one marker-style class a root (or a title line) wears: a style replaces
 *  the last, so a change of setting cannot leave two of them on the element. */
function applyMarkerStyle(root: HTMLElement, style: MarkerStyle | undefined): void {
	const styleClass = markerStyleClass(style);
	for (const cls of MARKER_STYLE_CLASSES) root.toggleClass(cls, cls === styleClass);
}

/** What a day's marks are drawn with: how many to build, the emoji slot, the done
 *  test, and whether the cell's corner counts what it left out. */
export interface DayMarksOptions {
	/** How many marks to build — "Markers per day", which caps the sidebar's cells;
	 *  a phone panel cell passes the day's whole count and lets the fit decide. */
	cap?: number;
	icons?: boolean;
	done?: (event: CalendarEvent) => boolean;
	/** A month cell counts its hidden items in its corner; a strip keeps them quiet. */
	count?: boolean;
}

/** The class on the span that says how many of a day's items a cell left out. */
const MARKS_COUNT_CLASS = "lam-marks-count";

/** The class a cell wears so that count has a corner to sit in. */
const MARKS_HOST_CLASS = "lam-marks-host";

/** One day's marks, by the container they are drawn in: the day's whole item
 *  count and the corner that says what was left out. */
interface DayMarks {
	container: HTMLElement;
	total: number;
	badge: HTMLElement | null;
}

const dayMarks = new WeakMap<HTMLElement, DayMarks>();

/** Write the corner count: the day's total less what the cell really drew. */
function writeMarksCount(marks: DayMarks, drawn: number): void {
	const text = hiddenMarkLabel(hiddenMarkCount(marks.total, drawn));
	if (text === "") {
		marks.badge?.remove();
		marks.badge = null;
		return;
	}
	if (marks.badge === null || !marks.badge.isConnected) {
		const cell = marks.container.parentElement;
		if (!cell) return;
		cell.addClass(MARKS_HOST_CLASS);
		marks.badge = el(cell, "span", MARKS_COUNT_CLASS);
		marks.badge.setAttribute("aria-hidden", "true");
	}
	marks.badge.setText(text);
}

/** A day's marks in a cell: `cap` of them ("Markers per day", the sidebar's cap, or
 *  all of them in a phone panel cell), and a corner count of what was left out — by
 *  that cap or by the room the cell has. */
export function renderDayMarks(
	parent: HTMLElement,
	events: CalendarEvent[],
	tasks: TaskInstance[],
	tasksColor: string,
	options: DayMarksOptions = {},
): void {
	const cap = options.cap ?? MARK_SLOTS;
	const done = options.done;
	const plan = dayMarkPlan(events.length, tasks.length, cap);
	const dots = el(parent, "div", "lam-dots");
	if (tasks.length > 0) dots.style.setProperty("--lam-cal-color", tasksColor);
	for (const event of events.slice(0, plan.events)) {
		// A month grid draws an item's own emoji in its place; the week strip's
		// slots are smaller than one and keep their marks.
		if (options.icons && event.icon) {
			const mark = el(dots, "span", "lam-icon-mark", event.icon);
			mark.toggleClass("is-done", done?.(event) === true);
			continue;
		}
		const dot = el(dots, "span", "lam-dot");
		dot.style.backgroundColor = event.color;
		dot.toggleClass("is-done", done?.(event) === true);
	}
	for (const instance of tasks.slice(0, plan.tasks)) {
		if (options.icons && instance.task.icon) {
			const mark = el(dots, "span", "lam-icon-mark", instance.task.icon);
			mark.toggleClass("is-done", isDone(instance.task));
			continue;
		}
		el(dots, "span", "lam-ring").toggleClass("is-done", isDone(instance.task));
	}
	// What the cap left out is said in the corner, where it takes no mark's place.
	const marks: DayMarks = { container: dots, total: events.length + tasks.length, badge: null };
	dayMarks.set(dots, marks);
	if (options.count) writeMarksCount(marks, plan.events + plan.tasks);
}

/** One mark a pass left out, with the width it had, so a bigger cell takes it back. */
interface StashedMark {
	node: HTMLElement;
	width: number;
}

/** What each marks box put aside, by its container: a resize may hold more. */
const stashedMarks = new WeakMap<HTMLElement, StashedMark[]>();

/** A day cell's marks as measured: what a fit needs, and nothing it does not. */
interface MarksBox {
	container: HTMLElement;
	/** The marks standing in the cell, in their slot order. */
	marks: HTMLElement[];
	widths: number[];
	/** The marks an earlier pass left out, in slot order after what stands there. */
	stash: StashedMark[];
	rowWidth: number;
	gap: number;
	rowHeight: number;
	rowGap: number;
	/** The room the cell has for marks: its free height and the whole rows in it,
	 *  before the corner count's own line is taken (`fitDayMarks`). */
	room: MarksRoom;
	/** The corner count this cell would wear: its size, the longest label it can
	 *  wear, and the day's whole count. */
	count: CountFit;
}

/** A computed length in px, or `fallback` when it is not one (`normal`, `auto`). */
function cssPx(value: string, fallback: number): number {
	const px = Number.parseFloat(value);
	return Number.isFinite(px) ? px : fallback;
}

/** Read one cell's marks without writing anything: every width, the gaps, and the
 *  room the cell has — `rowsFor` answers that last part for the view. */
function measureDayMarks(
	cell: HTMLElement,
	rowsFor: (cell: HTMLElement, rowHeight: number, rowGap: number) => MarksRoom,
): MarksBox | null {
	let container: HTMLElement | null = null;
	for (const child of Array.from(cell.children)) {
		if (child.classList.contains("lam-dots")) container = child as HTMLElement;
	}
	if (!container) return null;
	const marks = Array.from(container.children).filter((node): node is HTMLElement => node instanceof HTMLElement);
	if (marks.length === 0) return null;
	// A dot, a ring, an emoji: each is its own width, so a row's fit is arithmetic.
	const widths: number[] = [];
	let rowHeight = MARK_SIZE;
	for (const mark of marks) {
		const rect = mark.getBoundingClientRect();
		widths.push(rect.width);
		if (rect.height > rowHeight) rowHeight = rect.height;
	}
	// What an earlier pass put aside keeps its slot, and the width it had.
	const stash = stashedMarks.get(container) ?? [];
	widths.push(...stash.map((item) => item.width));
	const style = window.getComputedStyle(container);
	const gap = cssPx(style.columnGap, MARK_GAP);
	const rowGap = cssPx(style.rowGap, gap);
	const rowWidth = container.clientWidth;
	if (!(rowWidth > 0) || !(rowHeight > 0)) return null;
	const room = rowsFor(cell, rowHeight, rowGap);
	// The count's own line is reserved off the day's whole count, the marks the cap
	// cut included — those are hidden items the corner has to say.
	const total = dayMarks.get(container)?.total ?? widths.length;
	return {
		container,
		marks,
		widths,
		stash,
		rowWidth,
		gap,
		rowHeight,
		rowGap,
		room,
		count: { size: cssPx(style.getPropertyValue("--lam-count-size"), MARK_COUNT_SIZE), label: hiddenMarkLabel(total), total },
	};
}

/** The room a day cell's marks really hold below its day number — the whole ones in
 *  the cell's content box, counted from the number's bottom margin to the padding. */
export function cellMarkRoom(cell: HTMLElement, rowHeight: number, rowGap: number): MarksRoom {
	const rect = cell.getBoundingClientRect();
	const style = window.getComputedStyle(cell);
	// The day number's own line, wherever a cell puts it: the head, or the cell's
	// first element when a view draws the number bare.
	const head = cell.querySelector<HTMLElement>(":scope > .lam-cell-head") ?? cell.firstElementChild;
	return markRoom({
		top: rect.top,
		bottom: rect.bottom,
		paddingTop: cssPx(style.paddingTop, 0),
		paddingBottom: cssPx(style.paddingBottom, 0),
		borderBottom: cssPx(style.borderBottomWidth, 0),
		headBottom: head ? head.getBoundingClientRect().bottom + cssPx(window.getComputedStyle(head).marginBottom, 0) : null,
		gap: cssPx(style.rowGap, 0),
		rowHeight,
		rowGap,
	});
}

/** Write one measured box: draw as many marks as its room holds — the corner
 *  count's own line taken out when the day has more — drop the rest from the end
 *  into the stash, and let that corner count what is not drawn. */
function applyDayMarks(box: MarksBox): void {
	const all: StashedMark[] = [
		...box.marks.map((node, index) => ({ node, width: box.widths[index] })),
		...box.stash,
	];
	const fit = fitDayMarks(box.widths, box.rowWidth, box.room, box.gap, box.rowHeight, box.rowGap, box.count);
	const drawn = Math.min(fit.drawn, all.length);
	const keep = all.slice(0, drawn);
	const kept = new Set(keep.map((item) => item.node));
	for (const item of all) if (!kept.has(item.node)) item.node.remove();
	for (const item of keep) if (item.node.parentElement !== box.container) box.container.appendChild(item.node);
	stashedMarks.set(box.container, all.slice(keep.length));
	// Only a cell too short for even one whole row is clipped; the fit itself has
	// already kept the drawn marks inside the room, so nothing here is measured again.
	const needed = fit.rows * box.rowHeight + Math.max(0, fit.rows - 1) * box.rowGap;
	box.container.style.maxHeight = needed > fit.free ? `${fit.free}px` : "";
	// A cell with less than one whole row's room lets its own row be cut by its edge.
	box.container.style.minHeight = fit.free < box.rowHeight ? "0px" : "";
	const marks = dayMarks.get(box.container);
	if (marks) writeMarksCount(marks, keep.length);
}

/* ------------------------------------------------------------------ */
/* Event details (a Modal)                                             */
/* ------------------------------------------------------------------ */

/** Render a parsed description inline: text nodes, `createEl` and nothing else. */
function renderInline(parent: HTMLElement, nodes: readonly InlineNode[], openNote: (note: string) => void): void {
	for (const node of nodes) {
		if (node.kind === "text") {
			parent.appendText(node.text);
		} else if (node.kind === "break") {
			el(parent, "br");
		} else if (node.kind === "code") {
			el(parent, "code", "", node.text);
		} else if (node.kind === "bold" || node.kind === "italic") {
			renderInline(el(parent, node.kind === "bold" ? "strong" : "em"), node.children, openNote);
		} else if (node.kind === "link") {
			const link = el(parent, "a");
			link.setAttribute("href", node.url);
			link.setAttribute("target", "_blank");
			link.setAttribute("rel", "noopener noreferrer");
			renderInline(link, node.label, openNote);
		} else {
			const link = clickable(parent, "span", "lam-modal-link internal-link", () => openNote(node.target));
			link.title = `Open ${node.target}`;
			renderInline(link, node.label, openNote);
		}
	}
}

class EventModal extends Modal {
	private readonly host: LamHost;
	private readonly event: CalendarEvent;
	private expanded = false;
	/** The description block "Show more" un-clamps; null when there is none. */
	private descEl: HTMLElement | null = null;

	constructor(host: LamHost, event: CalendarEvent) {
		super(host.app);
		this.host = host;
		this.event = event;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("lam-modal");
		lamModalShell(this);
		this.setTitle(this.event.title);
		this.renderTitleBar();
		this.renderState();

		const rows = el(contentEl, "div", "lam-modal-rows");
		const due = eventDueRow(this.event, this.host.settings.calendars, this.host.eventState(this.event));
		const facts: [string, string][] = [[due.label, due.value]];
		// A popup drawn for a task says the rule a repeating line repeats on.
		const task = this.event.task?.task;
		if (task?.recurrence) facts.push(["Repeats", task.recurrence]);
		if (this.event.location) facts.push(["Where", this.event.location]);
		facts.push(["Calendar", this.event.calendarName]);
		for (const [label, value] of facts) this.renderRow(rows, label, value);
		// A title a rule rewrote keeps the calendar's own spelling under "Show more".
		if (this.event.rawTitle !== undefined && this.event.rawTitle !== this.event.title) {
			this.renderRow(rows, "Original title", this.event.rawTitle, true);
		}

		if (this.event.description.trim() !== "") {
			// One grid row for the description and its link: the gap between them is
			// the block's own 2px, never the grid's row gap.
			const block = el(rows, "div", "lam-modal-descblock");
			this.renderDescription(block);
			this.renderToggle(block);
		} else {
			// No description to un-clamp, but the link still opens the source rows.
			this.renderToggle(rows);
		}
		this.renderSource(rows);

		const notes = this.event.notes ?? [];
		if (notes.length > 0) this.renderNotes(rows, notes);

		const cancelled = (this.event.status ?? "confirmed") === "cancelled";

		const editable = canEditEvent(this.host, this.event);
		if (!(cancelled && !editable)) {
			const buttons = el(contentEl, "div", "lam-modal-buttons");
			if (editable) this.renderActions(buttons, cancelled);
			else this.renderDoneAction(buttons);
			this.renderIconAction(buttons);
		}
		// After the content: the card is sized from JS, not from a stylesheet rule.
		fitModal(this);
	}

	private renderTitleBar(): void {
		const titleEl = this.modalEl.querySelector<HTMLElement>(".modal-title") ?? this.titleEl;
		titleEl.empty();
		titleEl.addClass("lam-modal-titlebar");
		const line = el(titleEl, "div", "lam-modal-titleline");
		applyMarkerStyle(line, this.host.settings.markerStyle);
		const marker = el(line, "span", "lam-modal-marker");
		const color = markerColor(this.event.color);
		if (color !== "") marker.style.setProperty("--lam-marker-color", color);
		marker.setAttribute("aria-hidden", "true");
		const icon = this.host.eventIcon(this.event);
		if (icon !== "") el(line, "span", "lam-icon", icon);
		el(line, "span", "lam-modal-title", this.event.title);
		// The phone's stylesheets centre the title; the left edge is set inline.
		stretchModalTitle(this, titleEl);
	}

	/** The one short state under the title: always there, whatever the status. */
	private renderState(): void {
		const line = eventStateLine(
			this.event,
			this.host.settings.calendars,
			this.host.settings.doneEvents,
			new Date(),
			!canEditEvent(this.host, this.event),
		);
		el(this.contentEl, "div", `lam-modal-state is-${line.tone}`, line.text);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private renderRow(parent: HTMLElement, label: string, value: string, more = false): void {
		const line = el(parent, "div", more ? "lam-modal-row lam-modal-more" : "lam-modal-row");
		el(line, "span", "lam-modal-label", label);
		el(line, "span", "lam-modal-value", value);
	}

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

	private renderDescription(parent: HTMLElement): void {
		const doc = descriptionDoc(this.event.description);
		if (doc.blocks.length === 0) return;
		const desc = el(parent, "div", "lam-modal-desc");
		this.descEl = desc;
		for (const block of doc.blocks) this.renderBlock(desc, block);
	}

	/** A description is untrusted text, so it is built from text nodes only. */
	private renderBlock(parent: HTMLElement, block: BlockNode): void {
		if (block.kind === "paragraph") {
			renderInline(el(parent, "p"), block.children, this.openDescriptionNote);
			return;
		}
		const list = el(parent, block.ordered ? "ol" : "ul");
		for (const item of block.items) renderInline(el(list, "li"), item, this.openDescriptionNote);
	}

	/** A `[[note]]` in a description opens it and closes the popup. */
	private openDescriptionNote = (note: string): void => {
		this.close();
		void this.app.workspace.openLinkText(note, "", false);
	};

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

	/** The Emoji button: any event may wear one, even one Lam may not write — a
	 *  read-only calendar's emoji is kept in Lam's own data instead. */
	private renderIconAction(actions: HTMLElement): void {
		const button = el(actions, "button", "", "Emoji");
		button.type = "button";
		button.addEventListener("click", () => {
			openIconPicker(this.host, this.host.eventIcon(this.event), (icon) => {
				this.close();
				void this.host.setEventIcon(this.event, icon);
			});
		});
	}

	private renderDoneAction(actions: HTMLElement): void {
		const done = this.host.isEventDone(this.event);
		const button = el(actions, "button", "", done ? "Mark not done" : "Mark done");
		button.type = "button";
		button.addEventListener("click", () => {
			this.close();
			void this.host.toggleEventDone(this.event);
		});
	}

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

interface DeleteHost {
	app: App;
	deleteEvent(event: CalendarEvent): Promise<void>;
}

function deleteEventPrompt(event: CalendarEvent): { question: string; message: string; label: string } {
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

const PASSED_TICK_MS = 60_000;

/** The rows the sidebar month's marks may use: its weeks are one fixed height. */
const SIDEBAR_MARK_ROWS = 2;

/** Every box a view can put a scrollbar on — the ones `styles.css` gives an
 *  overflow. A redraw carries their offsets across; nothing else scrolls. */
const SCROLL_BOXES =
	".lam-scroll, .lam-month-scroll, .lam-month-grid, .lam-day-detail, .lam-tg-scroll, .lam-cw-scroll, .lam-strip-col, .lam-sidebar-body";

/** Walk every scroll box under `root`, with the key a later redraw finds it under:
 *  its class list, and which of that name it is in document order. */
function eachScrollBox(root: HTMLElement, visit: (node: HTMLElement, key: string) => void): void {
	const seen = new Map<string, number>();
	for (const node of Array.from(root.querySelectorAll<HTMLElement>(SCROLL_BOXES))) {
		const classes = Array.from(node.classList).filter((cls) => cls.startsWith("lam-"));
		const name = classes.join(" ");
		const ordinal = seen.get(name) ?? 0;
		seen.set(name, ordinal + 1);
		visit(node, scrollKey(classes, ordinal));
	}
}

/** What each scroll box under `root` is scrolled to. A box at rest, or one with no
 *  more content than it shows, has nothing worth keeping. */
function saveScroll(root: HTMLElement): Map<string, number> {
	const boxes: { key: string; top: number }[] = [];
	eachScrollBox(root, (node, key) => {
		if (node.scrollHeight <= node.clientHeight) return;
		boxes.push({ key, top: node.scrollTop });
	});
	return scrollMemo(boxes);
}

/** Put each box back where it was, by key: the boxes this draw drew again. */
function restoreScroll(root: HTMLElement, memo: ReadonlyMap<string, number>): void {
	if (memo.size === 0) return;
	eachScrollBox(root, (node, key) => {
		const top = scrollOffset(memo, key);
		if (top !== null) node.scrollTop = top;
	});
}

/** The keys the two 24-hour grids' scroll boxes are remembered under: each is the
 *  only box of its class in a view, so its class list alone names it. */
export const TG_SCROLL_KEY = scrollKey(["lam-tg-scroll"]);
export const CW_SCROLL_KEY = scrollKey(["lam-cw-scroll"]);

export abstract class LamViewBase extends ItemView implements FilterMenuView {
	protected readonly host: LamHost;
	protected narrow = false;
	/** What the last redraw drew (`layoutKey`), so a redraw of the same thing keeps
	 *  its scroll and a navigation does not. */
	private drawnLayout = "";
	/** The offsets the redraw in progress found, read by `keptScroll` while it draws
	 *  and emptied once it is done. */
	private scrollMemo: ReadonlyMap<string, number> = new Map();
	private resizeObserver: ResizeObserver | null = null;
	/** Re-measures today's marker(s) when their headings change size — one per view. */
	private todayObserver: ResizeObserver | null = null;
	/** Re-fits the month's marks when a day cell changes size — one per view. */
	private markObserver: ResizeObserver | null = null;
	private readonly watchedCells = new Set<HTMLElement>();
	private readonly watchedHeadings = new Set<HTMLElement>();
	/** The "When" choice on screen — never written to settings. */
	private whenChoice: WhenFilter = "all";
	/** The states the last render drew — what the minute tick compares against. */
	private stateFingerprint = "";

	constructor(leaf: WorkspaceLeaf, host: LamHost) {
		super(leaf);
		this.host = host;
	}

	/** Obsidian's "More options" for this pane and its tab: Lam's four, each the
	 *  code something else already calls, plus the one the view itself adds. */
	onPaneMenu(menu: Menu, source: string): void {
		super.onPaneMenu(menu, source);
		menu.addItem((item) =>
			item
				.setTitle("Go to today")
				.setIcon(todayIcon())
				.onClick(() => this.goToday()),
		);
		menu.addItem((item) =>
			item
				.setTitle("Filters…")
				.setIcon("filter")
				.onClick(() => openFilterSheet(this.host, this)),
		);
		menu.addItem((item) =>
			item
				.setTitle("Refresh calendars")
				.setIcon("refresh-cw")
				.onClick(() => void this.host.refreshCalendars()),
		);
		menu.addItem((item) =>
			item
				.setTitle("Lam settings")
				.setIcon("settings")
				.onClick(() => this.host.openSettings()),
		);
		this.paneMenuExtras(menu);
	}

	/** What only this view's menu carries — the way to the other one. */
	protected paneMenuExtras(_menu: Menu): void {}

	/** The one thing that goes back to today, whatever the view is showing. */
	protected abstract goToday(): void;

	/** The header filter menu's "When" (see `FilterMenuView`). */
	get when(): WhenFilter {
		return this.whenChoice;
	}

	setWhen(when: WhenFilter): void {
		if (this.whenChoice === when) return;
		this.whenChoice = when;
		this.redraw();
	}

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

	/** Move what stands at the current minute; a view with no hours has nothing to. */
	protected moveNow(): void {}

	/** Ask the clock whether anything on screen changed; redraw when it did. */
	private tickClock(): void {
		this.moveNow();
		const next = this.stateSignature();
		if (next === this.stateFingerprint) return;
		this.stateFingerprint = next;
		this.redraw();
	}

	async onClose(): Promise<void> {
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.todayObserver?.disconnect();
		this.todayObserver = null;
		this.markObserver?.disconnect();
		this.markObserver = null;
		this.watchedCells.clear();
		this.watchedHeadings.clear();
	}

	/** Fit today's marker(s) now, and watch the headings from here on: a fold, a
	 *  rotation or a dragged panel re-asks whether the whole word fits. */
	private fitToday(): void {
		const headings = fitTodayMarks(this.contentEl);
		const observer = (this.todayObserver ??= new ResizeObserver(() => this.fitToday()));
		for (const heading of Array.from(this.watchedHeadings)) {
			if (heading.isConnected) continue;
			observer.unobserve(heading);
			this.watchedHeadings.delete(heading);
		}
		for (const heading of headings) {
			if (this.watchedHeadings.has(heading)) continue;
			this.watchedHeadings.add(heading);
			observer.observe(heading);
		}
	}

	/** A name for what decides the layout: the mode and the day on screen. A redraw
	 *  that draws the same name again keeps its scroll; a different one is a
	 *  navigation, and a navigation opens the new view at its top. */
	protected abstract layoutKey(): string;

	/** Where a scroll box was before this redraw, or `null` when this draw is a
	 *  navigation — a view with somewhere of its own to go then goes there. */
	protected keptScroll(key: string): number | null {
		return scrollOffset(this.scrollMemo, key);
	}

	/** Empty a box, draw into it, and put back what it had scrolled to. `keep` false
	 *  for a navigation, which opens at the top; the memo is emptied afterwards, so
	 *  only a draw reads it. */
	protected redrawKeepingScroll(container: HTMLElement, keep: boolean, draw: () => void): void {
		const memo = keep ? saveScroll(container) : new Map<string, number>();
		this.scrollMemo = memo;
		container.empty();
		draw();
		restoreScroll(container, memo);
		this.scrollMemo = new Map();
	}

	redraw(): void {
		const root = this.contentEl;
		const layout = this.layoutKey();
		const keep = layout === this.drawnLayout;
		this.drawnLayout = layout;
		root.toggleClass("is-narrow", this.narrow);
		applyMarkerStyle(root, this.host.settings.markerStyle);
		// Tell the plugin what is on screen: with a CalDAV server configured this
		// is what keeps its cache covering the visible window.
		this.host.ensureRange(this.visibleRange());
		// A filter change or a settings change draws the same view again, so the
		// calendar stays where it was scrolled to instead of jumping to its top.
		this.redrawKeepingScroll(root, keep, () => this.renderView(root));
		// What was just drawn is what the next minute compares against.
		this.stateFingerprint = this.stateSignature();
		this.scheduleFit();
	}

	/** Fit the month grids' marks and the today marker on the next frame: both are
	 *  questions about layout, and these boxes have no size until then. */
	protected scheduleFit(): void {
		window.requestAnimationFrame(() => {
			if (!this.contentEl.isConnected) return;
			this.fitGridMarks();
			this.fitToday();
		});
	}

	/** The rows a day cell's marks may use: the sidebar month's two, in the room the
	 *  cell really has (see `LamPanelView`). */
	protected marksRows(cell: HTMLElement, rowHeight: number, rowGap: number): MarksRoom {
		const room = cellMarkRoom(cell, rowHeight, rowGap);
		return { free: room.free, rows: Math.min(SIDEBAR_MARK_ROWS, room.rows) };
	}

	/** Fit each day cell's marks to the room it really has: every width is read
	 *  before anything is written, and one pass per render or resize. */
	private fitGridMarks(): void {
		const boxes: MarksBox[] = [];
		const cells = Array.from(this.contentEl.querySelectorAll<HTMLElement>(".lam-cell"));
		for (const cell of cells) {
			const box = measureDayMarks(cell, (node, height, gap) => this.marksRows(node, height, gap));
			if (box) boxes.push(box);
		}
		for (const box of boxes) applyDayMarks(box);
		this.watchMarkCells(cells);
	}

	/** Watch the fitted cells themselves: a grid row that stretches after the first
	 *  frame — or a cell a neighbour's content pushed shorter — refits on its own. */
	private watchMarkCells(cells: readonly HTMLElement[]): void {
		const observer = (this.markObserver ??= new ResizeObserver(() => this.scheduleFit()));
		for (const cell of Array.from(this.watchedCells)) {
			if (cell.isConnected) continue;
			observer.unobserve(cell);
			this.watchedCells.delete(cell);
		}
		for (const cell of cells) {
			if (this.watchedCells.has(cell)) continue;
			this.watchedCells.add(cell);
			observer.observe(cell);
		}
	}

	/** The days currently on screen, so the plugin can keep its cache covering them. */
	protected abstract visibleRange(): { from: string; to: string };

	private handleResize(): void {
		const narrow = this.contentEl.clientWidth < NARROW_WIDTH;
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.redraw();
			return;
		}
		// The cells may still have changed size (a fold, a rotation, a dragged
		// panel), so what their marks fit is asked again — once.
		this.fitGridMarks();
	}
}

/* ------------------------------------------------------------------ */
/* Code block: the agenda for the note's date                          */
/* ------------------------------------------------------------------ */

/** The `YYYY-MM-DD` a note is named after, if any. */
function noteDate(path: string | undefined): string | null {
	if (!path) return null;
	const name = (path.split("/").pop() ?? "").replace(/\.md$/i, "");
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(name);
	return match && isValidYmd(match[1]) ? match[1] : null;
}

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
	dayHeadingNotes(host, head, day, true, " ");
	if (day === todayYmd()) {
		todaySuffix(head, " ");
		// A block has no view to watch it; it is fitted once, when it is laid out.
		window.requestAnimationFrame(() => fitTodayMarks(head));
	}

	host.ensureRange({ from: day, to: day });
	const events = host.getEventIndex({ from: day, to: day });
	const tasks = host.getTaskIndex();
	const body = el(container, "div", "lam-block-body");
	// The same row renderer as every other list surface (the block draws its own
	// heading, so the day heading is left out).
	renderDayRows(host, body, day, events, tasks, false);
}
