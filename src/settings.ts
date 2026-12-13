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
 * Obsidian's own fuzzy picker (`suggest.ts`). So "Calendar folder", "Own calendar
 * folder", the additional calendar files and the excluded folders all take a path
 * the same way.
 *
 * The groups are "Sources" (the vault folder, a row per .ics file in it, and the
 * additional `.ics` files chosen from elsewhere in the vault), "Own calendar"
 * (the one calendar Lam writes — its folder, its row in the list, and the
 * optional one-way CalDAV publish target), "CalDAV servers" (the vault folder
 * stays the default source; servers are OPTIONAL and each is a group of its own,
 * and a collection whose privilege set does not grant write carries a faint
 * "read-only" tag), "Tasks" (how vault tasks are placed) and "Display" (0.6.14:
 * how the calendar looks — the marker style, the week's first day, week numbers
 * and day numbers). Long explanations live in the README, not under the rows.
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
	type SecretStorage,
	type TextComponent,
} from "obsidian";
import { discoverCalendars, normalizeServerUrl, PrincipalAccessError, type DiscoveredCalendar } from "./caldav";
import {
	calendarEntries,
	DEFAULT_CALENDAR_FOLDER,
	extraEntries,
	filesForExtra,
	normalizeFolder,
	PALETTE,
	type CalendarEntry,
} from "./icsFiles";
import { weekdayName } from "./dates";
import { UPCOMING_RANGE_DEFAULT, UPCOMING_RANGE_MAX, UPCOMING_RANGE_MIN } from "./model";
import { addExcludedFolder, hasFolder, removeExcludedFolder } from "./paths";
import { PathPickerModal, pathItems, PathSuggest, vaultFolders, type PathKind } from "./suggest";
import type LamPlugin from "./main";
import { ownFolder } from "./own";
import { caldavKey, caldavKeyParts, newServerId, nonVaultSettings, OWN_KEY, TASKS_CALENDAR_NAME, TASKS_KEY } from "./sources";
import type { CalDavServer, CalendarSettings, LamData } from "./types";
import { HOUR_HEIGHT_DEFAULT } from "./zoom";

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
	calendarFolder: DEFAULT_CALENDAR_FOLDER,
	ownCalendarFolder: "",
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
	showDone: false,
	overdueOnToday: true,
	deadlineWarningDays: 3,
	upcomingRangeDays: UPCOMING_RANGE_DEFAULT,
	excludedFolders: [],
	extraFiles: [],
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
		this.containerEl.empty();
		this.renderSources();
		this.renderOwn();
		this.renderServers();
		this.renderTasks();
		this.renderDisplay();
	}

	/**
	 * A group heading with a short description under it. `SettingGroup` takes a
	 * fragment, so the title stays the heading text and the description is the
	 * muted line Obsidian's own pages put under it.
	 */
	private headingWithDesc(title: string, desc?: string): DocumentFragment {
		return createFragment((fragment) => {
			fragment.appendText(title);
			if (desc) fragment.createDiv({ cls: "setting-item-description", text: desc });
		});
	}

	/* ---------------- path settings ---------------- */

	/**
	 * THE path picker, shared by every setting that needs a vault path — a folder
	 * (Calendar folder, Own calendar folder, an excluded folder) or an `.ics` file
	 * (an additional calendar file). One Setting row gets BOTH ways to answer it:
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
	 * A settings row's description with a faint "(missing)" after it — how a
	 * folder or file Lam was pointed at but the vault no longer has is shown. The
	 * value is kept, never quietly swapped for something else: it is the user's to
	 * correct, and the row is where they see it.
	 */
	private descWithMissing(text: string, missing: boolean): string | DocumentFragment {
		if (!missing) return text;
		return createFragment((fragment) => {
			fragment.appendText(text);
			fragment.createSpan({ cls: "lam-missing-note", text: " (missing)" });
		});
	}

	/**
	 * Point the calendar folder at a vault folder and re-read the vault. The value
	 * is saved as it is typed (the page is rebuilt when the field is left, not on
	 * every keystroke, so typing does not lose the caret), and an emptied field
	 * falls back to the default folder.
	 */
	private async setCalendarFolder(value: string): Promise<void> {
		const next = normalizeFolder(value) || DEFAULT_CALENDAR_FOLDER;
		if (next === this.plugin.settings.calendarFolder) return;
		this.plugin.settings.calendarFolder = next;
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
	}

	/**
	 * Point the own calendar's folder somewhere, or back at its default: `""`
	 * means "beside the calendar folder", i.e. `<Calendar folder>/lam`. The folder
	 * does not have to exist — it is made when the first event is saved into it.
	 */
	private async setOwnFolder(value: string): Promise<void> {
		const next = normalizeFolder(value);
		if (next === this.plugin.settings.ownCalendarFolder) return;
		this.plugin.settings.ownCalendarFolder = next;
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
	}

	/* ---------------- additional calendar files ---------------- */

	/**
	 * The `.ics` files Lam reads besides the calendar folder: read-only calendars
	 * from anywhere in the vault, each a row with its colour and show toggle like
	 * any other calendar, and an "×" to stop reading it.
	 *
	 * The row under the list adds one through `pathPicker` — typed or browsed. An
	 * `.ics` file is added as it is; a FOLDER adds every `.ics` file directly
	 * inside it. Files Lam already reads are skipped, so adding a folder twice, or
	 * a file that also sits in the calendar folder, cannot make duplicates.
	 */
	private renderExtraFiles(group: SettingGroup, folderEntryCount: number): void {
		const extras = this.plugin.settings.extraFiles;
		const present = new Set(this.plugin.vaultPaths());

		group.addSetting((setting) =>
			setting
				.setName("Additional calendar files")
				.setDesc("Read-only .ics files from anywhere in the vault, on top of the calendar folder."),
		);

		for (const entry of extraEntries(extras, this.plugin.settings.calendars, folderEntryCount)) {
			const missing = !present.has(entry.path);
			group.addSetting((setting) => {
				setting.setName(entry.name).setDesc(this.descWithMissing(entry.path, missing));
				this.calendarControls(setting, entry);
				setting.addExtraButton((button) =>
					button
						.setIcon("x")
						.setTooltip("Stop reading this file")
						.onClick(() => void this.removeExtraFile(entry.path)),
				);
			});
		}

		group.addSetting((setting) => {
			setting.setClass("lam-setting-add");
			this.pathPicker(setting, {
				kind: "ics",
				placeholder: "Add a calendar file or folder…",
				clearOnPick: true,
				onPick: (path) => this.addExtraFiles(path),
			});
		});
	}

	/**
	 * Add `path` to the additional files: the file itself, or every `.ics` file
	 * directly inside it when it is a folder. Nothing to add means nothing happens
	 * beyond a notice, so an already-covered file never looks like it worked.
	 */
	private async addExtraFiles(path: string): Promise<void> {
		const extras = this.plugin.settings.extraFiles;
		const adding = filesForExtra(path, this.plugin.vaultPaths(), this.plugin.settings.calendarFolder, extras);
		if (adding.length === 0) {
			new Notice(`Lam: no new .ics file to add from “${path}”.`);
			return;
		}
		this.plugin.settings.extraFiles = [...extras, ...adding];
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
		this.display();
	}

	private async removeExtraFile(path: string): Promise<void> {
		this.plugin.settings.extraFiles = this.plugin.settings.extraFiles.filter((item) => item !== path);
		await this.plugin.saveSettings();
		await this.plugin.refreshCalendars();
		this.display();
	}

	/* ---------------- Sources ---------------- */

	/**
	 * One card: the vault folder, a row per `.ics` file it holds, the additional
	 * files chosen by hand, then Reset colours. Every row is a plain Setting, so
	 * Obsidian lays the controls out itself — right on desktop, stacked on mobile.
	 *
	 * The folder is `pathPicker` (see it): typed with a fuzzy dropdown, or browsed,
	 * and saved as it is typed. The page is rebuilt when the field is LEFT, not on
	 * every keystroke, so typing does not lose the caret — and the calendar list
	 * under it then follows the folder the user settled on.
	 */
	private renderSources(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Sources");
		const folder = this.plugin.settings.calendarFolder;
		const vaultPaths = this.plugin.vaultPaths();
		const entries = calendarEntries(vaultPaths, folder, this.plugin.settings.calendars);
		const missing = !hasFolder(vaultFolders(this.app), folder);

		group.addSetting((setting) => {
			setting.setName("Calendar folder").setDesc(
				this.descWithMissing(
					entries.length === 0
						? "Vault folder holding the .ics files. It holds none yet."
						: "Vault folder holding the .ics files.",
					missing,
				),
			);
			this.pathPicker(setting, {
				kind: "folder",
				value: folder,
				placeholder: DEFAULT_CALENDAR_FOLDER,
				onPick: (path) => this.setCalendarFolder(path),
				commitOnLeave: true,
				onLeave: () => this.display(),
			});
		});

		for (const entry of entries) {
			group.addSetting((setting) => this.calendarRow(setting, entry));
		}

		this.renderExtraFiles(group, entries.length);

		group.addSetting((setting) =>
			setting
				.setName("Reset colours")
				.setDesc("Hand the palette out again in file order.")
				.addButton((button) =>
					button.setButtonText("Reset").onClick(async () => {
						// The additional files are calendars too, so they get the palette
						// in the same pass.
						const fresh = [
							...calendarEntries(this.plugin.vaultPaths(), folder, {}),
							...extraEntries(this.plugin.settings.extraFiles, {}, 0),
						];
						// Server calendars and the own one keep their own colours: only
						// vault keys are reset.
						const kept = nonVaultSettings(this.plugin.settings.calendars);
						this.plugin.settings.calendars = { ...kept };
						for (const entry of fresh) {
							this.plugin.settings.calendars[entry.path] = { color: entry.color, show: true };
						}
						await this.plugin.saveSettings();
						this.plugin.renderViews();
						new Notice(`Lam: ${fresh.length} calendar(s) recoloured from the palette.`);
						this.display();
					}),
				),
		);
	}

	/* ---------------- Own calendar ---------------- */

	/**
	 * The one calendar Lam writes — the only events it may create, edit or delete.
	 * The folder, its row in the calendar list (colour + show/hide, like every
	 * other calendar), and the optional one-way publish target, which is off until
	 * a server and a collection are picked.
	 */
	private renderOwn(): void {
		const group = new SettingGroup(this.containerEl).setHeading(
			this.headingWithDesc(
				"Own calendar",
				"The one calendar Lam can write. One .ics file per event, kept in the vault.",
			),
		);

		const fallback = ownFolder(this.plugin.settings.calendarFolder);
		const chosen = this.plugin.settings.ownCalendarFolder;

		group.addSetting((setting) => {
			setting
				.setName("Own calendar folder")
				.setDesc(
					`One file per event. Default: ${fallback}; created when the first event is saved there.`,
				);
			this.pathPicker(setting, {
				kind: "folder",
				value: chosen,
				placeholder: fallback,
				onPick: (path) => this.setOwnFolder(path),
				commitOnLeave: true,
			});
			setting.addExtraButton((button) =>
				button
					.setIcon("rotate-ccw")
					.setTooltip("Back to the default")
					.setDisabled(chosen === "")
					.onClick(() => void this.setOwnFolder("").then(() => this.display())),
			);
		});

		const own = this.ownCalendar();
		group.addSetting((setting) =>
			setting
				.setName("Lam")
				.setDesc("The own calendar's colour and visibility, as in the list above.")
				.addColorPicker((picker) =>
					picker.setValue(own.color).onChange(async (value) => {
						this.ownCalendar().color = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				)
				.addToggle((toggle) =>
					toggle
						.setTooltip("Show this calendar")
						.setValue(own.show)
						.onChange(async (value) => {
							this.ownCalendar().show = value;
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		// The vault's tasks, listed with the own calendar since 0.6.12: same row,
		// same colour picker, same show/hide toggle — and no file anywhere, so
		// nothing here writes to the vault.
		const tasks = this.tasksCalendar();
		group.addSetting((setting) =>
			setting
				.setName(TASKS_CALENDAR_NAME)
				.setDesc("The vault's tasks, as one calendar. Nothing is written for it — the tasks stay in their notes.")
				.addColorPicker((picker) =>
					picker.setValue(tasks.color).onChange(async (value) => {
						this.tasksCalendar().color = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				)
				.addToggle((toggle) =>
					toggle
						.setTooltip("Show this calendar")
						.setValue(tasks.show)
						.onChange(async (value) => {
							this.tasksCalendar().show = value;
							await this.plugin.saveSettings();
							this.plugin.renderViews();
						}),
				),
		);

		this.renderPublish(group);
	}

	/** The own calendar's settings entry, created with a palette colour if missing. */
	private ownCalendar(): CalendarSettings {
		const existing = this.plugin.settings.calendars[OWN_KEY];
		if (existing) return existing;
		const created: CalendarSettings = { color: this.nextPaletteColor(), show: true };
		this.plugin.settings.calendars[OWN_KEY] = created;
		return created;
	}

	/**
	 * The Tasks calendar's settings entry — the vault's tasks, listed under `Lam`
	 * with the own calendar since 0.6.12. Its colour and show flag are all it
	 * holds: nothing is ever written for it, and the tasks stay in the notes.
	 */
	private tasksCalendar(): CalendarSettings {
		const existing = this.plugin.settings.calendars[TASKS_KEY];
		if (existing && existing.color !== "") return existing;
		const created: CalendarSettings = { color: existing?.color || this.nextPaletteColor(), show: existing?.show !== false };
		this.plugin.settings.calendars[TASKS_KEY] = created;
		return created;
	}

	/**
	 * The optional one-way mirror. "Publish to" picks a server, "Calendar" the
	 * collection on it; both empty (the default) means the own calendar never
	 * leaves the vault. Changing either forgets what was published — the record
	 * belongs to the collection it was written to, and Lam does not delete
	 * anything it cannot vouch for.
	 *
	 * Since 0.6.12 the same mirror carries the vault's dated open TASKS, one
	 * all-day event each, and "Include tasks" (on by default) is the switch that
	 * adds them. It is one-way too: a tick happens in Obsidian, never in the
	 * calendar app, and nothing is ever read back.
	 */
	private renderPublish(group: SettingGroup): void {
		const servers = this.plugin.settings.servers;
		const current = servers.some((server) => server.id === this.plugin.settings.publishServer)
			? this.plugin.settings.publishServer
			: "";

		group.addSetting((setting) =>
			setting
				.setName("Publish to")
				.setDesc("One-way mirror of the own calendar to one CalDAV collection. None: nothing is sent.")
				.addDropdown((dropdown) => {
					dropdown.addOption("", "None");
					for (const server of servers) {
						dropdown.addOption(server.id, server.name || server.url || server.id);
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
				.setDesc(
					rows.length === 0
						? "Nothing found on that server yet — run Discover calendars first."
						: "The collection Lam publishes into. A collection of its own, e.g. one named “Lam”, is the safe choice.",
				)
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
				.setDesc(
					"Also publish the vault's dated open tasks, one all-day event each, so a " +
						"calendar app subscribed to Lam sees them. One-way: tick a task in Obsidian.",
				)
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.publishTasks !== false).onChange(async (value) => {
						this.plugin.settings.publishTasks = value;
						await this.plugin.saveSettings();
						// Turning it off removes what was published, so publish at once.
						await this.plugin.publishOwn();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Publish now")
				.setDesc("Also happens after every change, on load, and on the server's refresh interval.")
				.addButton((button) =>
					button.setButtonText("Publish").onClick(async () => {
						await this.plugin.publishOwn();
						new Notice("Lam: publish round finished.");
					}),
				),
		);
	}

	/** One vault .ics file: its colour and its show/hide toggle on one row. */
	private calendarRow(setting: Setting, entry: CalendarEntry): void {
		setting.setName(entry.name).setDesc(entry.path);
		this.calendarControls(setting, entry);
	}

	/** The colour picker and show toggle every vault calendar row carries. */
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
	}

	/* ---------------- CalDAV servers ---------------- */

	/**
	 * The optional second source. The section heading carries the description;
	 * each server is a group of its own, and "Add server" closes the section.
	 * With no server configured Lam makes no network requests at all.
	 */
	private renderServers(): void {
		const servers = this.plugin.settings.servers;

		new SettingGroup(this.containerEl).setHeading(
			this.headingWithDesc(
				"CalDAV servers",
				servers.length === 0
					? "Optional. No server added, so Lam makes no network requests."
					: "Optional. Read calendars from a CalDAV server as well as the vault folder.",
			),
		);

		for (const server of servers) this.renderServer(server);

		new SettingGroup(this.containerEl).addSetting((setting) =>
			setting
				.setName("Add server")
				.setDesc("Add an empty server, then fill in its URL, account and password.")
				.addButton((button) =>
					button
						.setButtonText("Add server")
						.setCta()
						.onClick(async () => {
							const id = newServerId(this.plugin.settings.servers);
							this.plugin.settings.servers.push({
								id,
								name: `Server ${this.plugin.settings.servers.length + 1}`,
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
		const group = new SettingGroup(this.containerEl).setHeading(server.name || server.url);

		group.addSetting((setting) =>
			setting
				.setName("Name")
				.setDesc("Your own label for this server.")
				.addText((text) =>
					text.setValue(server.name).onChange(async (value) => {
						const next = value.trim();
						if (next === server.name) return;
						server.name = next;
						await this.plugin.saveSettings();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Base URL")
				.setDesc(
					"e.g. https://radicale.example.com. The owner's path is appended to it; a web " +
						"calendar address ending in /.web is accepted and reduced to the server root.",
				)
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
				.setDesc("The account used to log in.")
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
				.setDesc(
					"Optional. Whose calendars to list, when that is not the login account. " +
						"Paths are case-sensitive, so the capitals must match the server's.",
				)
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
				.setDesc("How often this server is re-fetched, in minutes.")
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
				.setDesc("Drops this server and its calendars.")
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

			setting.setDesc("Kept in Obsidian's secret storage, never in data.json.");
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
				.setDesc(
					rows.length === 0
						? "No calendars yet — run Discover calendars."
						: "Tick the calendars to show.",
				)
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
				setting
					.setName(row.name)
					.setDesc(
						`${row.path}${row.components.length > 0 ? ` · ${row.components.join(", ")}` : ""}`,
					);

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

	/* ---------------- Tasks ---------------- */

	/**
	 * One card for how vault tasks are read and placed.
	 *
	 * There is no "Show tasks" row any more (0.6.12): vault tasks ARE a calendar —
	 * `Tasks`, listed and coloured beside the own one — so its show/hide toggle
	 * sits with every other calendar's, in the Own calendar card above.
	 */
	private renderTasks(): void {
		const group = new SettingGroup(this.containerEl).setHeading(
			this.headingWithDesc(
				"Tasks",
				"Vault tasks are the “Tasks” calendar: its colour and show/hide toggle are in the Own calendar card above.",
			),
		);

		group.addSetting((setting) =>
			setting
				.setName("Upcoming range (days)")
				.setDesc(
					"How many days ahead the sidebar's Upcoming list looks. It lists only " +
						"the days in that range that hold something, so a longer range finds " +
						"the first quiet week's item.",
				)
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
				.setName("Show done items")
				.setDesc(
					"Also show finished work in the lists: a task in a DONE or CANCELLED " +
						"status, as the Obsidian Tasks plugin defines them, and an event " +
						"marked done here. The month dots and the Week/Day grid always show " +
						"a done event, faded, so the calendar keeps no holes. (The stored " +
						"key is still `showDone`.)",
				)
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.showDone).onChange(async (value) => {
						this.plugin.settings.showDone = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Overdue tasks on today")
				.setDesc("Show unfinished tasks from past days on today, marked overdue.")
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
				.setDesc(
					"Tasks and days this close to today are highlighted, and due tasks " +
						"start showing on today. 0 turns the warning off.",
				)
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

	/* ---------------- Display ---------------- */

	/**
	 * How the calendar LOOKS, as opposed to what it reads. Every row here ends up
	 * as a class or a value on the views, so the difference is drawn by CSS and
	 * the data layer never learns about it.
	 *
	 * "Marker style" (0.6.14) is the first of these: the shape of the marks under
	 * a day number, which Month, Year and the sidebar mini-month all draw through
	 * the one `renderDayMarks`.
	 */
	private renderDisplay(): void {
		const group = new SettingGroup(this.containerEl).setHeading(
			this.headingWithDesc("Display", "How the calendar looks. Nothing here changes what is read."),
		);

		group.addSetting((setting) =>
			setting
				.setName("Marker style")
				.setDesc(
					"The marks under a day number in Month, Year and the sidebar: 5px dots " +
						"for events and 5px rings for tasks, or the same two as squares and " +
						"square outlines.",
				)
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
				.setDesc(
					"Which day a week begins on. Every week-shaped surface follows it: " +
						"the weekday headers, the month grids, the Week view's range and " +
						"label, and the week numbers.",
				)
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
				.setDesc(
					"A narrow leading column in Month and the sidebar, each row's week " +
						"number; the Week view's label and the first day heading of each week " +
						"in a list say it too. ISO-8601 numbers when the week starts on " +
						"Monday, otherwise week 1 is the week containing 1 January. The Year " +
						"grid is left alone.",
				)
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
				.setDesc(
					"The day of the year (1–366) after the date: in the day headings of " +
						"the lists and in the Day view's own label. The events and tasks " +
						"under it are unchanged.",
				)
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
	 */
	private renderExcludedFolders(group: SettingGroup): void {
		const excluded = this.plugin.settings.excludedFolders;

		group.addSetting((setting) =>
			setting
				.setName("Excluded folders")
				.setDesc(
					excluded.length === 0
						? "Tasks in these folders are ignored. None excluded yet."
						: "Tasks in these folders are ignored.",
				),
		);

		for (const folder of excluded) {
			group.addSetting((setting) =>
				setting.setName(folder).addExtraButton((button) =>
					button
						.setIcon("x")
						.setTooltip("Stop excluding this folder")
						.onClick(() => void this.removeExcluded(folder)),
				),
			);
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
