/**
 * Settings.
 *
 * Laid out the way Obsidian's own settings pages are: one `SettingGroup` per
 * subject, each rendering as a single rounded card whose rows are hairlined
 * apart, with the group's title as plain text above the card. Every row is a
 * plain `Setting` — name, one short description, controls added through the
 * standard `add*` methods — so Obsidian does the layout itself (control on the
 * right on desktop, stacked on mobile). Settings inputs are Obsidian's own, with
 * no Lam styling: `styles.css` adds only a faint "(missing)" note and the width
 * of an unlabelled "add one" row.
 *
 * Every path a setting needs — a folder, or an `.ics` file — is answered through
 * the one `pathPicker` helper: a text field with Obsidian's fuzzy suggest over the
 * vault (whole-path matching, full paths shown) AND a "Browse" button that opens
 * Obsidian's own fuzzy picker (`suggest.ts`). So the calendar sources, the own
 * calendar's folder and the excluded folders all take a path the same way.
 *
 * Five groups, plain headings, and short rows (0.6.16: most of the descriptions
 * are gone, because the row names say what the rows do — the long explanations
 * live in the README):
 *
 *   Sources        ONE "Calendar sources" list — each entry a vault FOLDER whose
 *                  `.ics` files are read, or a single `.ics` file — the calendars
 *                  it discovers with their colour and show toggle, and the Tasks
 *                  calendar's colour
 *   Lam calendar   the folder the own calendar is written to
 *   Servers        each server's URL, account, password, owner and interval, its
 *                  discovered calendars, and "Add server"
 *   Lists          how the sidebar's Upcoming list and vault tasks behave
 *   Appearance     the marker style, the week's first day, week/day numbers
 *
 * The password is the one thing that must never land in data.json: it lives in
 * Obsidian's secret storage (`app.secretStorage`) and data.json keeps only the
 * name of that secret (`secretId`). When secret storage is unavailable the
 * plugin refuses to store a password at all — there is no fallback, and it says
 * so.
 */

import {
	Notice,
	PluginSettingTab,
	SecretComponent,
	Setting,
	SettingGroup,
	setIcon,
	type SecretStorage,
	type TextComponent,
} from "obsidian";
import { discoverCalendars, normalizeServerUrl, PrincipalAccessError, type DiscoveredCalendar } from "../caldav";
import {
	calendarEntries,
	DEFAULT_CALENDAR_FOLDER,
	isSourceFile,
	normalizeFolder,
	PALETTE,
	sourceToAdd,
	type CalendarEntry,
} from "../icsFiles";
import { weekdayName } from "../dates";
import { UPCOMING_RANGE_DEFAULT, UPCOMING_RANGE_MAX, UPCOMING_RANGE_MIN } from "../model";
import { addExcludedFolder, hasFolder, removeExcludedFolder } from "../paths";
import { PathPickerModal, pathItems, PathSuggest, vaultFolders, type PathKind } from "./suggest";
import type LamPlugin from "../main";
import { normalizePath, OWN_FILE_NAME } from "../own";
import {
	caldavKey,
	caldavKeyParts,
	newServerId,
	serverSectionTitle,
	tasksColor,
	TASKS_KEY,
} from "../sources";
import type { CalDavServer, CalendarSettings, LamData } from "../types";
import { HOUR_HEIGHT_DEFAULT } from "../zoom";

/** How often a newly added server is re-fetched, in minutes. */
export const DEFAULT_REFRESH_MINUTES = 15;

/**
 * The seven days of the "Week starts on" dropdown, in the order a week is
 * usually read: Monday first, Sunday last. The VALUE is the weekday number
 * (0 = Sunday … 6 = Saturday), which is what the date helpers take.
 */
const WEEK_START_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** A dropdown's value as a week start; anything unusable stays Monday. */
function readWeekStartValue(value: string): number {
	const index = Number(value);
	return Number.isInteger(index) && index >= 0 && index <= 6 ? index : 1;
}

export const DEFAULT_SETTINGS: LamData = {
	/** One folder to begin with; "Calendar sources" takes any number of them. */
	sources: [DEFAULT_CALENDAR_FOLDER],
	/** Empty: `Lam.ics` in the vault root (0.6.17). */
	ownCalendarFile: "",
	/** The pre-0.6.17 folder — only the migration reads it. */
	ownCalendarFolder: "",
	ownMigrated: false,
	calendars: {},
	servers: [],
	cache: {},
	publishServer: "",
	publishPath: "",
	publishTasks: true,
	published: {},
	/** Nothing is marked done until the user ticks an event in a list. */
	doneEvents: {},
	weekStart: 1,
	/** 0.6.14: round dots and rings, as 0.6.13 drew them. */
	markerStyle: "dots",
	/** 0.6.14: the Week/Day hour row, 44px until a pinch or Ctrl/⌘ + wheel. */
	hourHeight: HOUR_HEIGHT_DEFAULT,
	/** 0.6.14: off until asked for — the grids stay as clean as they were. */
	showWeekNumbers: false,
	/** 0.6.14: off by default too — a heading says the date, not the day count. */
	showDayNumbers: false,
	/** The filter menu's saved ticks (0.6.16): both kinds and Open on, Done off. */
	showEvents: true,
	showOpen: true,
	showDone: false,
	overdueOnToday: true,
	deadlineWarningDays: 3,
	upcomingRangeDays: UPCOMING_RANGE_DEFAULT,
	excludedFolders: [],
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

/**
 * A secret *reference*, not a password: secret names are lowercase alphanumeric
 * with optional dashes, so a value that is not one is refused rather than
 * written into data.json.
 */
function looksLikeSecretId(value: string): boolean {
	return /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * An input that holds a URL, an account or a path — text that is used verbatim
 * and is case-sensitive on the server. Mobile keyboards otherwise capitalise the
 * first letter (`khoa` → `Khoa`, which is a different CalDAV path and a 403) and
 * the spellchecker underlines every path. Nothing here changes the VALUE: only
 * the keyboard's help is switched off.
 */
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
		// Lam's own settings container, so the one layout rule this tab needs
		// (`lam-inline-row`, below and in styles.css) can be scoped to it and never
		// reach a core setting.
		this.containerEl.addClass("lam-settings");
		this.containerEl.empty();
		this.renderSources();
		this.renderOwn();
		this.renderServers();
		this.renderTasks();
		this.renderDisplay();
	}

	/* ---------------- path settings ---------------- */

	/**
	 * THE path picker, shared by every setting that needs a vault path — a folder
	 * (Own calendar folder, an excluded folder) or an `.ics` file (a calendar
	 * source). One Setting row gets BOTH ways to answer it:
	 *
	 *  - a text field with Obsidian's own fuzzy suggest (`PathSuggest`), matching
	 *    the whole path and showing full vault paths — typed, pasted or completed;
	 *  - a small "Browse" button that opens Obsidian's own fuzzy picker modal
	 *    (`PathPickerModal`) over the same items.
	 *
	 * Enter in the field and leaving the field both accept what was typed, so the
	 * two ways end in the same `onPick` call. `kind` chooses what is offered: the
	 * vault's folders, or its `.ics` files AND folders (picking a folder there
	 * adds every `.ics` file directly inside it).
	 *
	 * The field and the popover are Obsidian's: the input is a plain
	 * `Setting.addText` with no Lam class, so it looks like every other setting.
	 */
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
			/**
			 * Accept what is typed when the field is left, not only on Enter. A
			 * setting's own value does (there is nothing else to do with it); an
			 * "add one" row does not — leaving it half-typed must not add anything.
			 */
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
			text.inputEl.addEventListener("keydown", (event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				void take(text.getValue());
			});
			if (options.commitOnLeave === true) {
				// Leaving the field accepts what was typed — but the page is only
				// rebuilt when the value actually moved. A plain focus-and-leave (or
				// the blur that a click on Browse causes) must not swap the row out
				// from under the click.
				const rendered = (options.value ?? "").trim();
				text.inputEl.addEventListener("blur", () => {
					const typed = text.getValue().trim();
					void Promise.resolve(take(typed)).then(() => {
						if (typed !== rendered) options.onLeave?.();
					});
				});
			}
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

	/**
	 * Point the own calendar's FILE somewhere, or back at its default: `""` means
	 * `Lam.ics` in the vault root (0.6.17 replaced the old per-event folder with
	 * this one file). Anything that is not an `.ics` path is refused rather than
	 * turned into one — a folder is not a calendar file, and a typo must not
	 * silently become `Lam.ics` and look like it worked. The file does not have to
	 * exist: it is created when the first event is saved into it.
	 */
	private async setOwnFile(value: string): Promise<void> {
		const typed = value.trim().replace(/\\/g, "/");
		if (typed !== "" && !typed.toLowerCase().endsWith(".ics")) {
			new Notice("Lam: the own calendar has to be an .ics file.");
			this.display();
			return;
		}
		const next = normalizePath(typed) === OWN_FILE_NAME ? "" : normalizePath(typed);
		if (next === this.plugin.settings.ownCalendarFile) return;
		this.plugin.settings.ownCalendarFile = next;
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
	}

	/* ---------------- Calendar sources ---------------- */

	/**
	 * THE sources list (0.6.16): one entry per vault FOLDER whose `.ics` files are
	 * read as calendars, or per single `.ics` FILE from anywhere in the vault. It
	 * replaced the old "Calendar folder" + "Additional calendar files" pair, and a
	 * 0.6.15 data.json is migrated into it on load (`readSources`), so the folder
	 * it named is the first row and its additional files follow.
	 *
	 * Each row is the path itself with a folder or file icon beside it, and an
	 * "×" to stop reading it. A path the vault no longer has keeps its row — the
	 * user's to correct — with a faint "(missing)" note and no events.
	 *
	 * The path row carries `lam-inline-row` (0.6.18): a phone stacks a Setting's
	 * control under its name, which put that "×" on a line of its own, and this
	 * class keeps label and buttons on one line (styles.css). The label ellipsises,
	 * so the row's `title` carries the whole path.
	 *
	 * The add row is the shared `pathPicker` in its `.ics` mode, which offers the
	 * vault's FOLDERS and its `.ics` FILES alike: picking a folder adds the folder
	 * itself (not its files one by one), so later files in it are picked up
	 * without touching settings again.
	 */
	private renderSources(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Sources");
		const sources = this.plugin.settings.sources;
		const vaultPaths = this.plugin.vaultPaths();
		const folders = new Set(vaultFolders(this.app));

		for (const source of sources) {
			const missing = isSourceFile(source) ? !vaultPaths.includes(source) : !folders.has(normalizeFolder(source));
			group.addSetting((setting) => {
				// Label + one small "×": it stays on ONE line on a phone (0.6.18).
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

		// The calendars those sources yield, with their colour and show toggle —
		// the same rows, keyed the same way, as before.
		// Lam's own file is not one of these, even when it sits in a source folder:
		// it is the calendar Lam WRITES, and it is its own row above.
		const entries = calendarEntries(vaultPaths, sources, this.plugin.settings.calendars, [
			this.plugin.ownCalendarPath(),
		]);
		for (const entry of entries) {
			group.addSetting((setting) => this.calendarRow(setting, entry));
		}

		// The Tasks calendar's colour, and only its colour (0.6.16): whether the
		// tasks are shown at all is the filter menu's "Show → Tasks". One more
		// `lam-inline-row` (0.6.18): a label and a small swatch, on one line.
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

	/** A source as its row shows it: a folder/file icon, the path, and "(missing)". */
	private sourceLabel(source: string, missing: boolean): DocumentFragment {
		return createFragment((fragment) => {
			setIcon(fragment.createSpan({ cls: "lam-source-icon" }), isSourceFile(source) ? "file" : "folder");
			fragment.appendText(source);
			if (missing) fragment.createSpan({ cls: "lam-missing-note", text: " (missing)" });
		});
	}

	/**
	 * Add one path to the sources: the `.ics` file itself, or the FOLDER (its
	 * files are read through it, so a file added to it later needs nothing more).
	 * Only something the vault has is taken — a typo must not become a
	 * "(missing)" row — and a path already listed is left as the row it is.
	 */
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
		this.display();
	}

	private async removeSource(source: string): Promise<void> {
		this.plugin.settings.sources = this.plugin.settings.sources.filter((item) => item !== source);
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
		this.display();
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

	/**
	 * One vault .ics file: its colour and its show/hide toggle on one row.
	 *
	 * `lam-inline-row` (0.6.18) keeps the name, the colour and the switches on one
	 * line on a phone too, instead of stacking them under the label; the path in the
	 * description ellipsises and its whole value is the element's `title`.
	 */
	private calendarRow(setting: Setting, entry: CalendarEntry): void {
		setting.setClass("lam-inline-row");
		setting.setName(entry.name).setDesc(entry.path);
		setting.descEl.setAttribute("title", entry.path);
		this.calendarControls(setting, entry);
	}

	/** The colour picker, show toggle and deadline switch every vault calendar row carries. */
	private calendarControls(setting: Setting, entry: CalendarEntry): void {
		setting.addColorPicker((picker) =>
			picker.setValue(entry.color).onChange(async (value) => {
				const calendar = this.plugin.settings.calendars[entry.path];
				if (!calendar) return;
				calendar.color = value;
				await this.plugin.saveSettings();
				this.plugin.renderViews();
			}),
		);

		setting.addToggle((toggle) =>
			toggle
				.setTooltip("Show this calendar")
				.setValue(entry.show)
				.onChange(async (value) => {
					const calendar = this.plugin.settings.calendars[entry.path];
					if (!calendar) return;
					calendar.show = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
		);

		this.addDeadlineToggle(setting, entry.path);
	}

	/**
	 * "Events are deadlines" (0.6.17), on every calendar that can carry it — a
	 * vault `.ics` file and a server collection, never `Lam` (the one Lam writes) or
	 * `Tasks` (a view of the notes). Off by default.
	 *
	 * It says one thing: an event of this calendar that has PASSED and is not marked
	 * done is OVERDUE — normal text with a red `N d. late` label, its mark in the
	 * grids at full strength — instead of being crossed out. A Canvas assignment
	 * entry is a deadline whatever this says (`passed.ts`).
	 *
	 * No description: the name is the whole rule, and a row already carrying a
	 * colour and two switches has no room for a paragraph.
	 */
	private addDeadlineToggle(setting: Setting, key: string, saved?: CalendarSettings): void {
		const current = saved ?? this.plugin.settings.calendars[key];
		setting.addToggle((toggle) =>
			toggle.setValue(current?.deadline === true).onChange(async (value) => {
				const calendar = this.plugin.settings.calendars[key];
				if (!calendar) return;
				calendar.deadline = value;
				await this.plugin.saveSettings();
				this.plugin.renderViews();
			}),
		);
	}

	/* ---------------- Lam calendar ---------------- */

	/**
	 * The one calendar Lam writes — the only events it may create, edit or delete
	 * — and the single `.ics` FILE it writes them into (0.6.17; before that, a
	 * folder of one file per event).
	 *
	 * Its colour and show/hide flag live where every calendar's do: in the filter
	 * menu. (0.6.16 removed the two rows that repeated them here, and the second
	 * "Tasks" row with them — the Tasks calendar keeps its colour picker, beside
	 * the calendar list, and nothing else.)
	 */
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
					.onClick(() => void this.setOwnFile("").then(() => this.display())),
			);
		});

		this.renderPublish(group);
	}

	/**
	 * The optional one-way copy of the own calendar into one CalDAV collection.
	 * "Publish to" picks a server, "Calendar" the collection on it; both empty
	 * (the default) means the own calendar never leaves the vault. Changing
	 * either forgets what was published — the record belongs to the collection it
	 * was written to, and Lam does not delete anything it cannot vouch for.
	 *
	 * Since 0.6.12 the same copy carries the vault's dated open TASKS, one
	 * all-day event each, and "Include tasks" (on by default) is the switch that
	 * adds them. It is one-way too: a tick happens in Obsidian, never in the
	 * calendar app, and nothing is ever read back.
	 *
	 * There is no "Publish now" row any more (0.6.16): publishing stays automatic
	 * — after every change, on load, and on the server's refresh interval — and
	 * the filter menu's "Refresh" runs a round by hand.
	 */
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
						this.display();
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
						this.display();
					});
				}),
		);

		group.addSetting((setting) =>
			setting
				.setName("Include tasks")
				.setDesc("Dated open tasks, as all-day entries.")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.publishTasks !== false).onChange(async (value) => {
						this.plugin.settings.publishTasks = value;
						await this.plugin.saveSettings();
						// Turning it off removes what was published, so publish at once.
						await this.plugin.publishOwn();
					}),
				),
		);
	}

	/* ---------------- CalDAV servers ---------------- */

	/**
	 * The optional second source. Each server is a group of its own, headed by
	 * its host (0.6.16 dropped the user-set "Name" field), and "Add server"
	 * closes the section. With no server configured Lam makes no network
	 * requests at all.
	 */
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
							this.display();
						}),
				),
		);
	}

	/** One server: a connection (URL, account, password, owner, interval) plus its calendars. */
	private renderServer(server: CalDavServer): void {
		// Headed by its host: there is no user-set name any more (0.6.16), and a
		// server that is still being filled in says its URL for now.
		const group = new SettingGroup(this.containerEl).setHeading(serverSectionTitle(server));

		group.addSetting((setting) =>
			setting
				.setName("Base URL")
				.addText((text) => {
					noTextAssist(text.inputEl);
					text
						.setPlaceholder("https://radicale.example.com")
						.setValue(server.url)
						.onChange(async (value) => {
							// Pasting the address the browser shows is normal, so the value
							// is normalised rather than rejected: trailing `/.web` and
							// slashes are the two things a copied UI URL always carries.
							const next = normalizeServerUrl(value);
							if (next === server.url) return;
							server.url = next;
							// A different server means every cached body is suspect.
							this.forgetServerCalendars(server, false);
							await this.plugin.saveSettings();
						});
				}),
		);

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

		this.renderPassword(group, server);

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
							this.display();
						}),
				),
		);
	}

	/**
	 * The password row. There is deliberately no fallback: without secret
	 * storage the field is disabled and a notice says why, rather than writing a
	 * password into data.json.
	 */
	private renderPassword(group: SettingGroup, server: CalDavServer): void {
		const storage = this.secretStorage();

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
				const component = new SecretComponent(this.app, el);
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
								// The privilege set each collection reported decides
								// whether Lam may edit events there, so a Discover is
								// also what re-opens a calendar a write was refused on.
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
								this.display();
							}
						}),
				),
		);

		for (const row of rows) {
			const key = caldavKey(server.id, row.path);
			const known = this.plugin.settings.calendars[key];

			group.addSetting((setting) => {
				// The path, and a discovered collection's components with it: the row's
				// description, and its `title` once the row may ellipsise it.
				const detail = `${row.path}${row.components.length > 0 ? ` · ${row.components.join(", ")}` : ""}`;
				setting.setName(row.name).setDesc(detail);

				// The collection's privilege set decides whether Lam may edit its
				// events; a missing one is read as read-only, so the tag is honest.
				// The publish target is excluded from editing anyway, so it gets the
				// tag only from its own row below.
				if (!row.writable && key !== this.publishKey()) {
					setting.nameEl.createSpan({ cls: "lam-readonly-tag", text: "read-only" });
				}

				// The publish target is a MIRROR of the own calendar: reading it back in
				// would show every own event twice, so it is not offered as a source.
				if (key === this.publishKey()) {
					setting.setDesc(`${row.path} · Lam publishes here`);
					setting.addButton((button) =>
						button.setButtonText("Publish target").setDisabled(true),
					);
					return;
				}

				// A source row: the name, its colour and its switches — a
				// `lam-inline-row` (0.6.18), so a phone keeps them on one line instead
				// of stacking them under the name. The path (with its components)
				// ellipsises in the description, and its whole value is the `title`.
				setting.setClass("lam-inline-row");
				setting.descEl.setAttribute("title", detail);

				if (known) {
					setting.addColorPicker((picker) =>
						picker.setValue(known.color).onChange(async (value) => {
							const calendar = this.plugin.settings.calendars[key];
							if (!calendar) return;
							calendar.color = value;
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
					);
					// "Events are deadlines" (0.6.17): a server calendar may hold due
					// dates too, so it gets the same switch a vault file does.
					this.addDeadlineToggle(setting, key, known);
				}

				setting.addToggle((toggle) =>
					toggle
						.setTooltip("Show this calendar")
						.setValue(!!known && known.show)
						.onChange(async (value) => {
							if (value) {
								this.plugin.settings.calendars[key] = {
									color: known?.color || row.color || this.nextPaletteColor(),
									show: true,
									name: row.name,
									writable: row.writable,
									// Re-showing a calendar must not forget its switch.
									...(known?.deadline === true ? { deadline: true } : {}),
								};
							} else {
								delete this.plugin.settings.calendars[key];
								delete this.plugin.settings.cache[key];
							}
							await this.plugin.saveSettings();
							await this.plugin.refreshCalendars();
							this.display();
						}),
				);
			});
		}
	}

	/* ---------------- Lists ---------------- */

	/**
	 * One card for what the LISTS do: how far the sidebar's Upcoming looks, and
	 * how vault tasks are placed on days.
	 *
	 * There is no "Show tasks" row (0.6.12) and no "Show done items" row (0.6.16):
	 * the first is the filter menu's "Show → Tasks", the second its "Status →
	 * Done".
	 */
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

	/**
	 * How the calendar LOOKS, as opposed to what it reads. Every row here ends up
	 * as a class or a value on the views, so the difference is drawn by CSS and
	 * the data layer never learns about it.
	 *
	 * "Marker style" (0.6.14): the shape of the marks under a day number, which
	 * Month, Year and the sidebar mini-month all draw through `renderDayMarks`.
	 */
	private renderDisplay(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Appearance");

		group.addSetting((setting) =>
			setting
				.setName("Marker style")
				.addDropdown((dropdown) =>
					dropdown
						.addOption("dots", "Dots")
						.addOption("squares", "Squares")
						.setValue(this.plugin.settings.markerStyle)
						.onChange(async (value) => {
							this.plugin.settings.markerStyle = value === "squares" ? "squares" : "dots";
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

	/**
	 * Excluded folders as a native list: one row per folder with its path as the
	 * name and an "×" to drop it, and under the list a `pathPicker` row that adds
	 * one — typed with the folder dropdown, or browsed. A folder that exists in the
	 * vault is added as it is; the field clears afterwards.
	 *
	 * The stored value is still a plain array of vault paths
	 * (`settings.excludedFolders`), so data.json does not change shape and a list
	 * written by an earlier version keeps working.
	 *
	 * Each path row is a `lam-inline-row` (0.6.18), so its "×" stays beside the path
	 * on a phone rather than dropping under it; the add row below keeps the full
	 * field stacked, as a wide control should.
	 */
	private renderExcludedFolders(group: SettingGroup): void {
		const excluded = this.plugin.settings.excludedFolders;

		group.addSetting((setting) => setting.setName("Excluded folders"));

		for (const folder of excluded) {
			group.addSetting((setting) => {
				// Path + "×" on one line, phone included (0.6.18).
				setting.setClass("lam-inline-row");
				setting.setName(folder);
				setting.nameEl.setAttribute("title", folder);
				setting.addExtraButton((button) =>
					button
						.setIcon("x")
						.setTooltip("Stop excluding this folder")
						.onClick(() => void this.removeExcluded(folder)),
				);
			});
		}

		group.addSetting((setting) => {
			setting.setClass("lam-setting-add");
			this.pathPicker(setting, {
				kind: "folder",
				placeholder: "Add a folder…",
				clearOnPick: true,
				onPick: (path) => this.addExcluded(path),
			});
		});
	}

	/**
	 * Exclude one folder. Only a folder the vault has is taken — a mistyped path
	 * would exclude nothing and clutter the list — and a folder already excluded
	 * is left as the entry it is.
	 */
	private async addExcluded(folder: string): Promise<void> {
		if (!hasFolder(vaultFolders(this.app), folder)) {
			new Notice(`Lam: there is no folder “${folder}” in the vault.`);
			return;
		}
		await this.saveExcluded(addExcludedFolder(this.plugin.settings.excludedFolders, folder));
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
		this.display();
	}

	/**
	 * What this server should list: the collections it just discovered, unioned
	 * with the ones already ticked (so a closed settings tab does not hide a
	 * calendar that is still on the agenda).
	 */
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

	/**
	 * The published collection is a MIRROR, not a source: if it was ticked before
	 * it became the publish target, untick it, so a device never shows every own
	 * event twice and never fetches what it just wrote.
	 */
	private forgetPublishSource(): void {
		const key = this.publishKey();
		if (key === "") return;
		delete this.plugin.settings.calendars[key];
		delete this.plugin.settings.cache[key];
	}

	/** A palette colour no configured calendar is using yet. */
	private nextPaletteColor(): string {
		const used = new Set(Object.values(this.plugin.settings.calendars).map((calendar) => calendar.color));
		for (const color of PALETTE) if (!used.has(color)) return color;
		return PALETTE[Object.keys(this.plugin.settings.calendars).length % PALETTE.length];
	}

	/**
	 * Drop this server's calendars (and their cached occurrences) — used when the
	 * server is removed, and when its URL or owner changes so the cache cannot be
	 * trusted. With `withCalendars: false` the ticked calendars stay configured
	 * but their cache is cleared, ready for the next fetch.
	 */
	private forgetServerCalendars(server: CalDavServer, withCalendars: boolean): void {
		for (const key of Object.keys(this.plugin.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== server.id) continue;
			if (withCalendars) delete this.plugin.settings.calendars[key];
			delete this.plugin.settings.cache[key];
		}
	}
}
