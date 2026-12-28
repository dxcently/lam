/** The settings tab. */

import {
	getIconIds,
	Notice,
	PluginSettingTab,
	SecretComponent,
	Setting,
	SettingGroup,
	setIcon,
	type SecretStorage,
	type TextComponent,
	type ToggleComponent,
} from "obsidian";
import { discoverCalendars, normalizeServerUrl, PrincipalAccessError, type DiscoveredCalendar } from "../caldav";
import { originChanged, serverAddress } from "../serverUrl";
import {
	calendarEntries,
	isSourceFile,
	normalizeFolder,
	unusedColor,
	usedColors,
	sourceToAdd,
	type CalendarEntry,
} from "../icsFiles";
import { weekdayName } from "../dates";
import { UPCOMING_RANGE_DEFAULT, UPCOMING_RANGE_MAX, UPCOMING_RANGE_MIN } from "../model";
import {
	clampMarkersPerDay,
	MARKERS_PER_DAY_DEFAULT,
	MARKERS_PER_DAY_MAX,
	MARKERS_PER_DAY_MIN,
	readMarkerStyle,
} from "../marks";
import { addExcludedFolder, hasFolder, removeExcludedFolder } from "../paths";
import { ruleError } from "../titleRules";
import { PathPickerModal, pathItems, PathSuggest, vaultFolders, vaultNotes, type PathKind } from "./suggest";
import type LamPlugin from "../main";
import { normalizePath, OWN_CALENDAR_NAME, OWN_FILE_NAME } from "../own";
import {
	caldavKey,
	caldavKeyParts,
	newServerId,
	OWN_KEY,
	serverSectionTitle,
	tasksColor,
	TASKS_KEY,
} from "../sources";
import { VISIBLE_DAYS_DEFAULT } from "../pan";
import type { CalDavServer, CalendarSettings, LamData, TitleRule } from "../types";
import { HOUR_HEIGHT_DEFAULT } from "../zoom";

/** How often a newly added server is re-fetched, in minutes. */
export const DEFAULT_REFRESH_MINUTES = 15;

const WEEK_START_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** A dropdown's value as a week start; anything unusable stays Monday. */
function readWeekStartValue(value: string): number {
	const index = Number(value);
	return Number.isInteger(index) && index >= 0 && index <= 6 ? index : 1;
}

export const DEFAULT_SETTINGS: LamData = {
	/** No folder is read until the user adds one to "Calendar sources". */
	sources: [],
	ownCalendarFile: "",
	ownCalendarFolder: "",
	ownMigrated: false,
	calendars: {},
	servers: [],
	cache: {},
	publishServer: "",
	publishPath: "",
	publishTasks: false,
	published: {},
	/** Nothing is marked done until the user ticks an event in a list. */
	doneEvents: {},
	weekStart: 1,
	markerStyle: "dots",
	markersPerDay: MARKERS_PER_DAY_DEFAULT,
	hourHeight: HOUR_HEIGHT_DEFAULT,
	narrowDays: VISIBLE_DAYS_DEFAULT,
	showWeekNumbers: false,
	showDayNumbers: false,
	showEvents: true,
	showOpen: true,
	showDone: false,
	overdueOnToday: true,
	deadlineWarningDays: 3,
	upcomingRangeDays: UPCOMING_RANGE_DEFAULT,
	excludedFolders: [],
	migrations: [],
	/** No event wears an emoji, and the picker has nothing recent, until set. */
	eventIcons: {},
	recentIcons: [],
	/** No title is rewritten until a rule exists. */
	titleRules: [],
};

/** One collection as the settings list shows it, with what discovery learned. */
interface CalendarRow {
	path: string;
	name: string;
	color: string;
	components: string[];
	/** True when the collection's privilege set granted write at the last read. */
	writable: boolean;
}

/** What the "Show" column's "?" says: the same words for every calendar row. */
const SHOW_HELP =
	"Shows or hides this calendar everywhere in Lam. Hiding it does not remove the " +
	"calendar or its file.";

/** What the "Due" column's "?" says. */
const DUE_HELP =
	"On: this calendar's events count as due dates. They read “Due” instead of a time, " +
	"and turn overdue once the date has passed and you have not marked them done. " +
	"Off: they are ordinary events that simply pass. " +
	"Canvas assignments are always treated as deadlines.";

/** What the "Title rules" section's "?" says: the syntax, and what stays untouched. */
const TITLE_RULES_HELP =
	"Rules run top to bottom. Plain text replaces every exact occurrence; /pattern/flags " +
	"is a regular expression, and $1 inserts a captured group. A rule can apply to all " +
	"calendars or to one. A rule that would leave the title empty keeps the original.";

/** One calendar row's three columns, each already bound to its own calendar. */
interface CalendarColumns {
	/** The colour the swatch shows, and whether it can be picked yet. */
	color: string;
	pickable: boolean;
	show: boolean;
	due: boolean;
	setColor(value: string): Promise<void>;
	setShow(value: boolean): Promise<void>;
	setDue(value: boolean): Promise<void>;
}

/** Lucide's help icon, under the name this Obsidian build carries it by. */
let helpIcon: string | null = null;
function helpIconName(): string {
	if (helpIcon === null) {
		const ids = getIconIds();
		helpIcon = ids.includes("circle-help") ? "circle-help" : "help-circle";
	}
	return helpIcon;
}

/**
 * The "?" itself: a 28px tap target around a 14px glyph that opens `help`, and a
 * tap that stops at the button rather than reaching the row's own switch.
 */
function helpButton(help: HTMLElement): HTMLButtonElement {
	const button = createEl("button", {
		cls: "clickable-icon lam-help",
		attr: {
			type: "button",
			"aria-label": "What does this do?",
			"aria-expanded": "false",
		},
	});
	setIcon(button, helpIconName());
	button.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		const open = help.classList.toggle("is-open");
		button.classList.toggle("is-active", open);
		button.setAttribute("aria-expanded", open ? "true" : "false");
	});
	return button;
}

/**
 * A "?" after a row's name, opening one explanation under it — the row form of
 * what the calendar header gives its own labels, kept for any row that wants one.
 */
export function addHelp(setting: Setting, text: string): void {
	const nameEl = setting.nameEl;
	nameEl.addClass("lam-has-help");
	// The name's own box, so a long name still ellipsises beside the "?".
	let label = nameEl.querySelector<HTMLElement>(":scope > .lam-setting-name-text");
	if (!label) {
		label = createSpan({ cls: "lam-setting-name-text" });
		while (nameEl.firstChild) label.appendChild(nameEl.firstChild);
		nameEl.appendChild(label);
	}
	const help = createDiv({ cls: "lam-help-text", text });
	setting.infoEl.appendChild(help);
	nameEl.appendChild(helpButton(help));
}

function looksLikeSecretId(value: string): boolean {
	return /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function noTextAssist(input: HTMLInputElement): HTMLInputElement {
	input.setAttribute("autocapitalize", "none");
	input.setAttribute("autocorrect", "off");
	input.spellcheck = false;
	return input;
}

export class LamSettingTab extends PluginSettingTab {
	private readonly plugin: LamPlugin;
	/** What the last "Discover calendars" click found, per server id. */
	private readonly discovered = new Map<string, DiscoveredCalendar[]>();
	private warnedNoSecretStorage = false;

	constructor(plugin: LamPlugin) {
		super(plugin.app, plugin);
		this.plugin = plugin;
	}

	/** Secret storage, or null when this Obsidian build does not have it. */
	private secretStorage(): SecretStorage | null {
		return this.plugin.secretStorage();
	}

	display(): void {
		this.containerEl.addClass("lam-settings");
		this.containerEl.empty();
		this.renderSources();
		this.renderTitleRules();
		this.renderOwn();
		this.renderServers();
		this.renderTasks();
		this.renderDisplay();
	}

	/** Draw the page again where it is scrolled: emptying it would drop every box
	 *  around it to the top. */
	private redraw(): void {
		const kept: { box: HTMLElement; top: number }[] = [];
		for (let box: HTMLElement | null = this.containerEl; box !== null; box = box.parentElement) {
			if (box.scrollTop > 0) kept.push({ box, top: box.scrollTop });
		}
		this.display();
		const restore = (): void => {
			for (const { box, top } of kept) box.scrollTop = top;
		};
		restore();
		window.requestAnimationFrame(restore);
	}

	/* ---------------- path settings ---------------- */

	/** Take a field's value when it is left, never on every keystroke: a half-typed
	 *  address must not be saved between two of them. */
	private commitOnLeave(
		input: HTMLInputElement,
		read: () => string,
		take: (value: string) => void | Promise<void>,
		when: { blur: boolean; enter: boolean } = { blur: true, enter: true },
	): void {
		const commit = (): void => {
			void Promise.resolve(take(read().trim()));
		};
		if (when.blur) input.addEventListener("blur", commit);
		if (when.enter) {
			input.addEventListener("keydown", (event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				commit();
			});
		}
	}

	private pathPicker(
		setting: Setting,
		options: {
			kind: PathKind;
			onPick: (path: string) => void | Promise<void>;
			/** The value the field starts with, for a setting that holds one. */
			value?: string;
			/** The field's placeholder, and what the picker modal asks for. */
			placeholder: string;
			/** Clear the field once the pick is handled — for an "add one" row. */
			clearOnPick?: boolean;
			commitOnLeave?: boolean;
			/** Called after a value was taken on leaving the field. */
			onLeave?: () => void;
		},
	): void {
		const items = () => pathItems(this.app, options.kind);
		let field: TextComponent | null = null;

		const take = async (path: string): Promise<void> => {
			const picked = path.trim();
			if (picked === "") return;
			await options.onPick(picked);
			if (options.clearOnPick) field?.setValue("");
		};

		setting.addText((text) => {
			field = text;
			if (options.value !== undefined) text.setValue(options.value);
			text.setPlaceholder(options.placeholder);
			text.inputEl.setAttribute("aria-label", options.placeholder);
			new PathSuggest(this.app, text.inputEl, { items, onPick: take });
			// Enter takes a pick on every row; leaving the field only commits a
			// row that HOLDS a value — an "add one" row must not add a stray path.
			const rendered = (options.value ?? "").trim();
			this.commitOnLeave(
				text.inputEl,
				() => text.getValue(),
				async (typed) => {
					await take(typed);
					if (typed !== rendered) options.onLeave?.();
				},
				{ blur: options.commitOnLeave === true, enter: true },
			);
		});

		setting.addExtraButton((button) =>
			button
				.setIcon("folder-open")
				.setTooltip("Browse")
				.onClick(() => {
					void items().then((list) => {
						new PathPickerModal(this.app, list, options.placeholder, (picked) => {
							void take(picked);
						}).open();
					});
				}),
		);
	}

	private async setOwnFile(value: string): Promise<void> {
		const typed = value.trim().replace(/\\/g, "/");
		if (typed !== "" && !typed.toLowerCase().endsWith(".ics")) {
			new Notice("Lam: the own calendar has to be an .ics file.");
			this.redraw();
			return;
		}
		const next = normalizePath(typed) === OWN_FILE_NAME ? "" : normalizePath(typed);
		if (next === this.plugin.settings.ownCalendarFile) return;
		this.plugin.settings.ownCalendarFile = next;
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
	}

	/* ---------------- Calendar sources ---------------- */

	private renderSources(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Sources");
		const sources = this.plugin.settings.sources;
		const vaultPaths = this.plugin.vaultPaths();
		const folders = new Set(vaultFolders(this.app));

		for (const source of sources) {
			const missing = isSourceFile(source) ? !vaultPaths.includes(source) : !folders.has(normalizeFolder(source));
			group.addSetting((setting) => {
				setting.setClass("lam-inline-row");
				setting.setName(this.sourceLabel(source, missing));
				setting.nameEl.setAttribute("title", source);
				setting.addExtraButton((button) =>
					button
						.setIcon("x")
						.setTooltip("Stop reading this source")
						.onClick(() => void this.removeSource(source)),
				);
			});
		}

		group.addSetting((setting) => {
			setting.setClass("lam-setting-add");
			this.pathPicker(setting, {
				kind: "ics",
				placeholder: "Add a folder or .ics file…",
				clearOnPick: true,
				onPick: (path) => this.addSource(path),
			});
		});

		const entries = calendarEntries(vaultPaths, sources, this.plugin.settings.calendars, [
			this.plugin.ownCalendarPath(),
		]);
		if (entries.length > 0) this.calendarHeader(group);
		for (const entry of entries) this.calendarBlock(group, entry);

		group.addSetting((setting) =>
			setting.setClass("lam-inline-row").setName("Tasks colour").addColorPicker((picker) =>
				picker.setValue(tasksColor(this.plugin.settings.calendars)).onChange(async (value) => {
					this.tasksCalendar().color = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			),
		);
	}

	/* ---------------- Title rules ---------------- */

	/** Every calendar a rule can be scoped to: the `calendars` key it matches, and its name. */
	private ruleCalendars(): { key: string; name: string }[] {
		const settings = this.plugin.settings;
		const rows = calendarEntries(this.plugin.vaultPaths(), settings.sources, settings.calendars, [
			this.plugin.ownCalendarPath(),
		]).map((entry) => ({ key: entry.path, name: entry.name }));
		// Lam's own calendar is stored under its own key, not its file path.
		rows.push({ key: OWN_KEY, name: OWN_CALENDAR_NAME });
		for (const [key, value] of Object.entries(settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts) continue;
			rows.push({ key, name: value.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path });
		}
		return rows.sort((a, b) => a.name.localeCompare(b.name));
	}

	private renderTitleRules(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Title rules");

		group.addSetting((setting) => {
			setting.setName("Rewrite how event titles are shown.").setDesc("Nothing in your calendars changes.");
			addHelp(setting, TITLE_RULES_HELP);
		});

		const rules = this.plugin.settings.titleRules;
		const calendars = this.ruleCalendars();
		rules.forEach((rule, index) => this.titleRuleRow(group, rule, index, calendars));

		group.addSetting((setting) =>
			setting.setClass("lam-setting-add").addButton((button) =>
				button
					.setButtonText("Add rule")
					.onClick(async () => {
						this.plugin.settings.titleRules = [...rules, { match: "", replace: "", calendar: "" }];
						await this.plugin.saveSettings();
						this.afterTitleRules(true);
					}),
			),
		);
	}

	/** A rule change reaches the views at once: every title was built into the events.
	 *  `rebuild` redraws the settings rows too — a rule added, moved or removed needs it. */
	private afterTitleRules(rebuild: boolean): void {
		this.plugin.invalidateEvents();
		this.plugin.renderViews();
		if (rebuild) this.redraw();
	}

	private moveTitleRule(index: number, delta: number): void {
		const rules = [...this.plugin.settings.titleRules];
		const [moved] = rules.splice(index, 1);
		if (!moved) return;
		rules.splice(index + delta, 0, moved);
		this.plugin.settings.titleRules = rules;
	}

	/** One rule: Match over Replace over its calendar and its three buttons. */
	private titleRuleRow(
		group: SettingGroup,
		rule: TitleRule,
		index: number,
		calendars: readonly { key: string; name: string }[],
	): void {
		const count = this.plugin.settings.titleRules.length;

		group.addSetting((setting) => {
			setting.setClass("lam-title-rule");
			setting.setName(`Rule ${index + 1}`);

			// The row's own error line: rewritten in place, so a commit does not
			// rebuild the row under the cursor.
			const error = setting.settingEl.createDiv({ cls: "lam-title-rule-error" });
			const paintError = (): void => {
				error.setText(ruleError(rule));
			};
			paintError();

			const save = async (): Promise<void> => {
				paintError();
				await this.plugin.saveSettings();
				this.afterTitleRules(false);
			};

			setting.addText((text) => {
				noTextAssist(text.inputEl);
				text.setPlaceholder("Match").setValue(rule.match);
				text.inputEl.setAttribute("aria-label", "Match");
				this.commitOnLeave(text.inputEl, () => text.getValue(), (value) => {
					if (value === rule.match) return;
					rule.match = value;
					void save();
				});
			});

			setting.addText((text) => {
				noTextAssist(text.inputEl);
				text.setPlaceholder("Replace with").setValue(rule.replace);
				text.inputEl.setAttribute("aria-label", "Replace with");
				this.commitOnLeave(text.inputEl, () => text.getValue(), (value) => {
					if (value === rule.replace) return;
					rule.replace = value;
					void save();
				});
			});

			setting.addDropdown((dropdown) => {
				dropdown.addOption("", "All calendars");
				for (const entry of calendars) dropdown.addOption(entry.key, entry.name);
				// A calendar that has gone still shows, so the rule is not silently reset.
				if (rule.calendar !== "" && !calendars.some((entry) => entry.key === rule.calendar)) {
					dropdown.addOption(rule.calendar, rule.calendar);
				}
				dropdown.setValue(rule.calendar);
				dropdown.selectEl.setAttribute("aria-label", "Calendar");
				dropdown.onChange(async (value) => {
					if (value === rule.calendar) return;
					rule.calendar = value;
					await this.plugin.saveSettings();
					this.afterTitleRules(false);
				});
			});

			setting.addExtraButton((button) =>
				button
					.setIcon("arrow-up")
					.setTooltip("Move up")
					.setDisabled(index === 0)
					.onClick(async () => {
						this.moveTitleRule(index, -1);
						await this.plugin.saveSettings();
						this.afterTitleRules(true);
					}),
			);
			setting.addExtraButton((button) =>
				button
					.setIcon("arrow-down")
					.setTooltip("Move down")
					.setDisabled(index >= count - 1)
					.onClick(async () => {
						this.moveTitleRule(index, 1);
						await this.plugin.saveSettings();
						this.afterTitleRules(true);
					}),
			);
			setting.addExtraButton((button) =>
				button
					.setIcon("x")
					.setTooltip("Remove this rule")
					.onClick(async () => {
						this.plugin.settings.titleRules = this.plugin.settings.titleRules.filter(
							(_rule, at) => at !== index,
						);
						await this.plugin.saveSettings();
						this.afterTitleRules(true);
					}),
			);
		});
	}

	/** A source as its row shows it: a folder/file icon, the path, and "(missing)". */
	private sourceLabel(source: string, missing: boolean): DocumentFragment {
		return createFragment((fragment) => {
			setIcon(fragment.createSpan({ cls: "lam-source-icon" }), isSourceFile(source) ? "file" : "folder");
			fragment.appendText(source);
			if (missing) fragment.createSpan({ cls: "lam-missing-note", text: " (missing)" });
		});
	}

	private async addSource(path: string): Promise<void> {
		const sources = this.plugin.settings.sources;
		const source = sourceToAdd(path, this.plugin.vaultPaths(), vaultFolders(this.app));
		if (source === null) {
			new Notice(`Lam: there is no folder or .ics file at “${path}”.`);
			return;
		}
		if (sources.includes(source)) return;
		this.plugin.settings.sources = [...sources, source];
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
		this.redraw();
	}

	private async removeSource(source: string): Promise<void> {
		this.plugin.settings.sources = this.plugin.settings.sources.filter((item) => item !== source);
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
		this.redraw();
	}

	/** The Tasks calendar's settings entry, created with a palette colour if missing. */
	private tasksCalendar(): CalendarSettings {
		const existing = this.plugin.settings.calendars[TASKS_KEY];
		if (existing && existing.color !== "") return existing;
		const created: CalendarSettings = {
			color: existing?.color || this.nextPaletteColor(),
			show: existing?.show !== false,
		};
		this.plugin.settings.calendars[TASKS_KEY] = created;
		return created;
	}

	/** The column labels over a section's calendar rows, each "?" opening under them. */
	private calendarHeader(group: SettingGroup): void {
		group.addSetting((setting) => {
			setting.setClass("lam-inline-row");
			setting.setClass("lam-calendar-header");
			setting.controlEl.addClass("lam-calendar-controls");
			const label = (text: string, help?: string): void => {
				const cell = setting.controlEl.createSpan({ cls: "lam-col-label", text });
				if (help === undefined) return;
				const block = createDiv({ cls: "lam-help-text", text: help });
				setting.settingEl.appendChild(block);
				cell.appendChild(helpButton(block));
			};
			label("Colour");
			label("Show", SHOW_HELP);
			label("Due", DUE_HELP);
		});
	}

	/** One calendar as one row: its name, then the swatch, Show and Due columns. */
	private calendarBlock(group: SettingGroup, entry: CalendarEntry): void {
		const save = async (change: (calendar: CalendarSettings) => void): Promise<void> => {
			const calendar = this.plugin.settings.calendars[entry.path];
			if (!calendar) return;
			change(calendar);
			await this.plugin.saveSettings();
			this.plugin.renderViews();
		};
		group.addSetting((setting) => {
			setting.setClass("lam-inline-row");
			setting.setClass("lam-calendar-row");
			setting.setName(entry.name).setDesc(entry.path);
			setting.descEl.setAttribute("title", entry.path);
			this.calendarColumns(setting, {
				color: entry.color,
				pickable: true,
				show: entry.show,
				due: this.plugin.settings.calendars[entry.path]?.deadline === true,
				setColor: (value) => save((calendar) => { calendar.color = value; }),
				setShow: (value) => save((calendar) => { calendar.show = value; }),
				setDue: (value) => save((calendar) => { calendar.deadline = value; }),
			});
		});
	}

	/**
	 * A row's three controls, in the header's own columns: the swatch, then Show,
	 * then Due — the last dimmed and inert while the calendar is hidden.
	 */
	private calendarColumns(setting: Setting, columns: CalendarColumns): void {
		setting.controlEl.addClass("lam-calendar-controls");
		let due: ToggleComponent | null = null;
		setting.addColorPicker((picker) => {
			picker.setValue(columns.color).onChange((value) => void columns.setColor(value));
			// The swatch carries no visible name: named for a screen reader.
			const swatch = setting.controlEl.querySelector('input[type="color"]');
			swatch?.setAttribute("aria-label", "Colour");
			if (!columns.pickable) picker.setDisabled(true);
		});
		setting.addToggle((toggle) => {
			toggle.setTooltip("Show this calendar").setValue(columns.show).onChange(async (value) => {
				due?.setDisabled(!value);
				await columns.setShow(value);
			});
			toggle.toggleEl.setAttribute("aria-label", "Show calendar");
		});
		setting.addToggle((toggle) => {
			due = toggle;
			toggle.setValue(columns.due).onChange((value) => void columns.setDue(value));
			toggle.toggleEl.setAttribute("aria-label", "Events are deadlines");
			toggle.setDisabled(!columns.show);
		});
	}

	/* ---------------- Lam calendar ---------------- */

	private renderOwn(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Lam calendar");

		const chosen = this.plugin.settings.ownCalendarFile;

		group.addSetting((setting) => {
			setting.setName("Own calendar file").setDesc("The .ics file Lam keeps its events in.");
			this.pathPicker(setting, {
				kind: "icsFile",
				value: chosen,
				placeholder: OWN_FILE_NAME,
				onPick: (path) => this.setOwnFile(path),
				commitOnLeave: true,
			});
			setting.addExtraButton((button) =>
				button
					.setIcon("rotate-ccw")
					.setTooltip("Back to the default")
					.setDisabled(chosen === "")
					.onClick(() => void this.setOwnFile("").then(() => this.redraw())),
			);
		});

		this.renderPublish(group);
	}

	private renderPublish(group: SettingGroup): void {
		const servers = this.plugin.settings.servers;
		const current = servers.some((server) => server.id === this.plugin.settings.publishServer)
			? this.plugin.settings.publishServer
			: "";

		group.addSetting((setting) =>
			setting
				.setName("Publish to")
				.setDesc("One-way copy to a server calendar.")
				.addDropdown((dropdown) => {
					dropdown.addOption("", "None");
					for (const server of servers) {
						dropdown.addOption(server.id, serverSectionTitle(server));
					}
					dropdown.setValue(current);
					dropdown.onChange(async (value) => {
						if (value === this.plugin.settings.publishServer) return;
						this.plugin.settings.publishServer = value;
						this.plugin.settings.publishPath = "";
						this.plugin.settings.published = {};
						this.forgetPublishSource();
						await this.plugin.saveSettings();
						this.redraw();
					});
				}),
		);

		if (current === "") return;

		const server = servers.find((item) => item.id === current);
		if (!server) return;
		const rows = this.calendarRows(server, this.discovered.get(server.id) ?? []);

		group.addSetting((setting) =>
			setting
				.setName("Calendar")
				.addDropdown((dropdown) => {
					dropdown.addOption("", "—");
					for (const row of rows) dropdown.addOption(row.path, row.name);
					dropdown.setValue(this.plugin.settings.publishPath);
					dropdown.onChange(async (value) => {
						if (value === this.plugin.settings.publishPath) return;
						this.plugin.settings.publishPath = value;
						this.plugin.settings.published = {};
						this.forgetPublishSource();
						await this.plugin.saveSettings();
						this.redraw();
					});
				}),
		);

		group.addSetting((setting) =>
			setting
				.setName("Include tasks")
				.setDesc("Dated open tasks, as all-day entries.")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.publishTasks).onChange(async (value) => {
						this.plugin.settings.publishTasks = value;
						await this.plugin.saveSettings();
						// Turning it off removes what was published, so publish at once.
						await this.plugin.publishOwn();
					}),
				),
		);
	}

	/* ---------------- CalDAV servers ---------------- */

	private renderServers(): void {
		const servers = this.plugin.settings.servers;

		new SettingGroup(this.containerEl).setHeading("Servers");

		for (const server of servers) this.renderServer(server);

		new SettingGroup(this.containerEl).addSetting((setting) =>
			setting
				.setName("Add server")
				.addButton((button) =>
					button
						.setButtonText("Add server")
						.setCta()
						.onClick(async () => {
							const id = newServerId(this.plugin.settings.servers);
							this.plugin.settings.servers.push({
								id,
								url: "",
								username: "",
								owner: "",
								secretId: "",
								refreshMinutes: DEFAULT_REFRESH_MINUTES,
							});
							await this.plugin.saveSettings();
							this.redraw();
						}),
				),
		);
	}

	/** One server: a connection (URL, account, password, owner, interval) plus its calendars. */
	private renderServer(server: CalDavServer): void {
		const group = new SettingGroup(this.containerEl).setHeading(serverSectionTitle(server));
		// Repainted when the address is committed, so the rows under it stay honest.
		const repaint: (() => void)[] = [];

		group.addSetting((setting) => {
			setting.setName("Base URL");
			// The address a password may go to: said under the field, not in a dialog.
			const warning = setting.descEl.createDiv({ cls: "lam-server-url-warning" });
			const paintWarning = (): void => {
				const refusal = serverAddress(server.url).refusal;
				warning.setText(refusal === "" ? "" : `⚠ ${refusal}`);
				warning.toggleClass("is-hidden", refusal === "");
			};
			paintWarning();
			repaint.push(paintWarning);

			setting.addText((text) => {
				noTextAssist(text.inputEl);
				text.setPlaceholder("https://radicale.example.com").setValue(server.url);
				// Saved on leaving the field, never on a keystroke: a half-typed
				// address must never be the one the password is sent to.
				this.commitOnLeave(text.inputEl, () => text.getValue(), (value) =>
					this.setServerUrl(server, value, repaint),
				);
			});
		});

		group.addSetting((setting) =>
			setting
				.setName("Username")
				.addText((text) => {
					noTextAssist(text.inputEl);
					text.setValue(server.username).onChange(async (value) => {
						const next = value.trim();
						if (next === server.username) return;
						server.username = next;
						await this.plugin.saveSettings();
					});
				}),
		);

		repaint.push(this.renderPassword(group, server));

		group.addSetting((setting) =>
			setting
				.setName("Calendar owner")
				.setDesc("Whose calendars to list, if not yours.")
				.addText((text) => {
					noTextAssist(text.inputEl);
					text
						.setPlaceholder("same as username")
						.setValue(server.owner)
						.onChange(async (value) => {
							const next = value.trim();
							if (next === server.owner) return;
							server.owner = next;
							this.forgetServerCalendars(server, false);
							await this.plugin.saveSettings();
						});
				}),
		);

		group.addSetting((setting) =>
			setting
				.setName("Refresh interval")
				.addSlider((slider) =>
					slider
						.setLimits(1, 120, 1)
						.setValue(server.refreshMinutes)
						.setDynamicTooltip()
						.onChange(async (value) => {
							server.refreshMinutes = Math.max(1, Math.round(value));
							await this.plugin.saveSettings();
						}),
				),
		);

		this.renderDiscovery(group, server);

		group.addSetting((setting) =>
			setting
				.setName("Remove server")
				.addButton((button) =>
					button
						.setButtonText("Remove")
						.setWarning()
						.onClick(async () => {
							this.forgetServerCalendars(server, true);
							this.plugin.settings.servers = this.plugin.settings.servers.filter(
								(item) => item.id !== server.id,
							);
							this.discovered.delete(server.id);
							await this.plugin.saveSettings();
							this.plugin.renderViews();
							this.redraw();
						}),
				),
		);
	}

	/** The password row; the returned call re-reads it after the address moved. */
	private renderPassword(group: SettingGroup, server: CalDavServer): () => void {
		const storage = this.secretStorage();
		let component: SecretComponent | null = null;

		group.addSetting((setting) => {
			setting.setName("Password");

			if (!storage) {
				if (!this.warnedNoSecretStorage) {
					this.warnedNoSecretStorage = true;
					new Notice(
						"Lam: Obsidian's secret storage is unavailable here, so no CalDAV password can be saved. " +
							"Obsidian 1.11.4 or newer is required.",
					);
				}
				setting.setDesc("Secret storage is unavailable here, so a password cannot be saved.");
				setting.addButton((button) => button.setButtonText("Unavailable").setDisabled(true));
				return;
			}

			setting.setDesc("Stored in Obsidian's secret storage.");
			setting.addComponent((el) => {
				component = new SecretComponent(this.app, el);
				component.setValue(server.secretId);
				component.onChange(async (value) => {
					const id = value ?? "";
					if (id !== "" && !looksLikeSecretId(id)) {
						new Notice("Lam: that is not a secret reference, so nothing was saved.");
						return;
					}
					if (id === server.secretId) return;
					server.secretId = id;
					await this.plugin.saveSettings();
					await this.plugin.refreshCalendars();
				});
				return component;
			});
		});

		return () => component?.setValue(server.secretId);
	}

	/** Take the address a field was left with, and unbind a password from another one. */
	private async setServerUrl(server: CalDavServer, value: string, repaint: readonly (() => void)[]): Promise<void> {
		const next = normalizeServerUrl(value);
		if (next === server.url) return;
		// A different server means every cached body is suspect, and a password given
		// to one origin is not the password for another: it is detached here, though
		// the secret itself stays in Obsidian's storage.
		const moved = originChanged(server.url, next);
		server.url = next;
		this.forgetServerCalendars(server, false);
		if (moved) {
			server.secretId = "";
			new Notice("Lam: Server address changed — enter the password again.");
		}
		await this.plugin.saveSettings();
		for (const paint of repaint) paint();
		// The dropped cache is gone from the views at once; the next round refills it,
		// and until a password is set again no request leaves for this server.
		this.plugin.invalidateEvents();
		this.plugin.renderViews();
	}

	/** "Discover calendars" plus the calendars it found, each with colour + toggle. */
	private renderDiscovery(group: SettingGroup, server: CalDavServer): void {
		const found = this.discovered.get(server.id) ?? [];
		const rows = this.calendarRows(server, found);

		group.addSetting((setting) =>
			setting
				.setName("Calendars")
				.addButton((button) =>
					button
						.setButtonText("Discover calendars")
						.setCta()
						.onClick(async () => {
							// Discovery carries the password too, so a refused address is
							// asked nothing at all.
							const refusal = serverAddress(server.url).refusal;
							if (refusal !== "") {
								new Notice(`Lam: ${refusal}.`);
								return;
							}
							button.setDisabled(true);
							button.setButtonText("Discovering…");
							try {
								const calendars = await discoverCalendars(
									server.url,
									server.username,
									this.plugin.serverPassword(server) ?? "",
									server.owner,
								);
								this.discovered.set(server.id, calendars);
								await this.plugin.applyDiscovery(server.id, calendars);
								new Notice(
									calendars.length === 0
										? "Lam: no calendars found under that principal."
										: `Lam: found ${calendars.length} calendar(s).`,
								);
							} catch (error) {
								this.discovered.delete(server.id);
								// A refused/missing principal path already says which path
								// it tried, so it is reported as it is rather than wrapped.
								new Notice(
									error instanceof PrincipalAccessError
										? `Lam: ${error.message}`
										: `Lam: discovery failed — ${errorMessage(error)}`,
								);
							} finally {
								button.setDisabled(false);
								button.setButtonText("Discover calendars");
								this.redraw();
							}
						}),
				),
		);

		if (rows.length > 0) this.calendarHeader(group);
		for (const row of rows) this.serverCalendarBlock(group, server, row);
	}

	/** One server calendar as one row, the same block a vault calendar gets. */
	private serverCalendarBlock(group: SettingGroup, server: CalDavServer, row: CalendarRow): void {
		const key = caldavKey(server.id, row.path);
		const known = this.plugin.settings.calendars[key];
		// The path, and a discovered collection's components with it: the row's
		// description, and its `title` once the row may ellipsise it.
		const detail = `${row.path}${row.components.length > 0 ? ` · ${row.components.join(", ")}` : ""}`;

		// The publish target is a MIRROR of the own calendar: reading it back in
		// would show every own event twice, so it is not offered as a source.
		if (key === this.publishKey()) {
			group.addSetting((setting) =>
				setting
					.setName(row.name)
					.setDesc(`${row.path} · Lam publishes here`)
					.addButton((button) => button.setButtonText("Publish target").setDisabled(true)),
			);
			return;
		}

		const show = !!known && known.show;
		const save = async (change: (calendar: CalendarSettings) => void): Promise<void> => {
			const calendar = this.plugin.settings.calendars[key];
			if (!calendar) return;
			change(calendar);
			await this.plugin.saveSettings();
			this.plugin.renderViews();
		};

		group.addSetting((setting) => {
			setting.setClass("lam-inline-row");
			setting.setClass("lam-calendar-row");
			setting.setName(row.name).setDesc(detail);
			setting.descEl.setAttribute("title", detail);
			if (!row.writable) setting.nameEl.createSpan({ cls: "lam-readonly-tag", text: "read-only" });
			this.calendarColumns(setting, {
				color: known?.color || row.color || this.nextPaletteColor(),
				// A calendar that is not shown yet has nowhere to store a colour.
				pickable: known !== undefined,
				show,
				due: known?.deadline === true,
				setColor: (value) => save((calendar) => { calendar.color = value; }),
				setShow: async (value) => {
					if (value) {
						this.plugin.settings.calendars[key] = {
							color: known?.color || row.color || this.nextPaletteColor(),
							show: true,
							name: row.name,
							writable: row.writable,
							// Re-showing a calendar must not forget its switch: off unless stored `true`.
							...(known?.deadline === true ? { deadline: true } : {}),
						};
					} else {
						delete this.plugin.settings.calendars[key];
						delete this.plugin.settings.cache[key];
					}
					await this.plugin.saveSettings();
					await this.plugin.refreshCalendars();
					this.redraw();
				},
				setDue: (value) => save((calendar) => { calendar.deadline = value; }),
			});
		});
	}

	/* ---------------- Lists ---------------- */

	private renderTasks(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Lists");

		group.addSetting((setting) =>
			setting
				.setName("Upcoming range (days)")
				.addSlider((slider) =>
					slider
						.setLimits(UPCOMING_RANGE_MIN, UPCOMING_RANGE_MAX, 1)
						.setValue(this.plugin.settings.upcomingRangeDays)
						.setDynamicTooltip()
						.onChange(async (value) => {
							this.plugin.settings.upcomingRangeDays = value;
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Overdue tasks on today")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.overdueOnToday).onChange(async (value) => {
						this.plugin.settings.overdueOnToday = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Warning days")
				.setDesc("Highlight and pull forward items this close.")
				.addSlider((slider) =>
					slider
						.setLimits(0, 14, 1)
						.setValue(this.plugin.settings.deadlineWarningDays)
						.setDynamicTooltip()
						.onChange(async (value) => {
							this.plugin.settings.deadlineWarningDays = value;
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		this.renderExcludedFolders(group);
	}

	/* ---------------- Appearance ---------------- */

	private renderDisplay(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Appearance");

		group.addSetting((setting) =>
			setting
				.setName("Marker style")
				.addDropdown((dropdown) =>
					dropdown
						.addOption("dots", "Dots")
						.addOption("squares", "Squares")
						.addOption("squircles", "Squircles")
						.setValue(this.plugin.settings.markerStyle)
						.onChange(async (value) => {
							this.plugin.settings.markerStyle = readMarkerStyle(value);
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Markers per day")
				.setDesc("How many a sidebar day cell draws before a + sums up the rest. The full calendar's month cells draw as many as fit.")
				.addSlider((slider) =>
					slider
						.setLimits(MARKERS_PER_DAY_MIN, MARKERS_PER_DAY_MAX, 1)
						.setValue(this.plugin.settings.markersPerDay)
						.setDynamicTooltip()
						.onChange(async (value) => {
							this.plugin.settings.markersPerDay = clampMarkersPerDay(value);
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Week starts on")
				.addDropdown((dropdown) => {
					for (const index of WEEK_START_ORDER) {
						dropdown.addOption(String(index), weekdayName(index));
					}
					dropdown.setValue(String(this.plugin.settings.weekStart)).onChange(async (value) => {
						this.plugin.settings.weekStart = readWeekStartValue(value);
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					});
				}),
		);

		group.addSetting((setting) =>
			setting
				.setName("Show week numbers")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.showWeekNumbers).onChange(async (value) => {
						this.plugin.settings.showWeekNumbers = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Show day numbers")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.showDayNumbers).onChange(async (value) => {
						this.plugin.settings.showDayNumbers = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				),
		);
	}

	private renderExcludedFolders(group: SettingGroup): void {
		const excluded = this.plugin.settings.excludedFolders;

		group.addSetting((setting) => setting.setName("Excluded folders and notes"));

		for (const entry of excluded) {
			group.addSetting((setting) => {
				setting.setClass("lam-inline-row");
				setting.setName(entry);
				setting.nameEl.setAttribute("title", entry);
				setting.addExtraButton((button) =>
					button
						.setIcon("x")
						.setTooltip("Stop excluding this folder or note")
						.onClick(() => void this.removeExcluded(entry)),
				);
			});
		}

		group.addSetting((setting) => {
			setting.setClass("lam-setting-add");
			this.pathPicker(setting, {
				kind: "markdown",
				placeholder: "Add a folder or note…",
				clearOnPick: true,
				onPick: (path) => this.addExcluded(path),
			});
		});
	}

	private async addExcluded(entry: string): Promise<void> {
		const path = normalizeFolder(entry);
		const known =
			hasFolder(vaultFolders(this.app), path) || vaultNotes(this.app).some((note) => note === path);
		if (!known) {
			new Notice(`Lam: there is no folder or note “${path}” in the vault.`);
			return;
		}
		await this.saveExcluded(addExcludedFolder(this.plugin.settings.excludedFolders, path));
	}

	private async removeExcluded(folder: string): Promise<void> {
		await this.saveExcluded(removeExcludedFolder(this.plugin.settings.excludedFolders, folder));
	}

	/** Save the excluded list, re-read the vault's tasks with it, and redraw the page. */
	private async saveExcluded(list: string[]): Promise<void> {
		this.plugin.settings.excludedFolders = list;
		await this.plugin.saveSettings();
		await this.plugin.rebuildTasksNow();
		this.plugin.renderViews();
		this.redraw();
	}

	private calendarRows(server: CalDavServer, found: readonly DiscoveredCalendar[]): CalendarRow[] {
		const rows = new Map<string, CalendarRow>();
		for (const calendar of found) {
			rows.set(calendar.path, {
				path: calendar.path,
				name: calendar.name,
				color: calendar.color,
				components: calendar.components,
				writable: calendar.writable,
			});
		}
		for (const [key, value] of Object.entries(this.plugin.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== server.id) continue;
			const path = parts.path;
			if (rows.has(path)) continue;
			rows.set(path, {
				path,
				name: value.name || path.replace(/\/+$/, "").split("/").pop() || path,
				color: value.color,
				components: [],
				// A calendar already ticked from an earlier session keeps what the
				// last Discover or refresh learned; absent means read-only.
				writable: value.writable === true,
			});
		}
		return Array.from(rows.values()).sort((a, b) => a.name.localeCompare(b.name));
	}

	/** The `caldav:` key of the publish-target collection, or `""` when unset. */
	private publishKey(): string {
		const { publishServer, publishPath } = this.plugin.settings;
		return publishServer !== "" && publishPath !== "" ? caldavKey(publishServer, publishPath) : "";
	}

	private forgetPublishSource(): void {
		const key = this.publishKey();
		if (key === "") return;
		delete this.plugin.settings.calendars[key];
		delete this.plugin.settings.cache[key];
	}

	/** A palette colour no configured calendar is using yet. */
	private nextPaletteColor(): string {
		return unusedColor(usedColors(this.plugin.settings.calendars), Object.keys(this.plugin.settings.calendars).length);
	}

	private forgetServerCalendars(server: CalDavServer, withCalendars: boolean): void {
		for (const key of Object.keys(this.plugin.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== server.id) continue;
			if (withCalendars) delete this.plugin.settings.calendars[key];
			delete this.plugin.settings.cache[key];
		}
	}
}
