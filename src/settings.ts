/**
 * Settings.
 *
 * Laid out the way Obsidian's own settings pages are: one `SettingGroup` per
 * subject, each rendering as a single rounded card whose rows are hairlined
 * apart, with the group's title as plain text above the card. Every row is a
 * plain `Setting` — name, one short description, controls added through the
 * standard `add*` methods — so Obsidian does the layout itself (control on the
 * right on desktop, stacked on mobile) and this plugin carries no settings CSS
 * of its own.
 *
 * The groups are "Sources" (the vault folder, then a row per .ics file), "Own
 * calendar" (the one calendar Lam writes — its folder, its row in the list, and
 * the optional one-way CalDAV publish target), "CalDAV servers" (the vault folder
 * stays the default source; servers are OPTIONAL and each is a group of its own,
 * and a collection whose privilege set does not grant write carries a faint
 * "read-only" tag) and "Tasks" (how vault tasks are placed). Long explanations
 * live in the README, not under the rows.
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
} from "obsidian";
import { discoverCalendars, normalizeServerUrl, PrincipalAccessError, type DiscoveredCalendar } from "./caldav";
import {
	calendarEntries,
	DEFAULT_CALENDAR_FOLDER,
	normalizeFolder,
	PALETTE,
	type CalendarEntry,
} from "./icsFiles";
import type LamPlugin from "./main";
import { ownFolder } from "./own";
import { caldavKey, caldavKeyParts, newServerId, nonVaultSettings, OWN_KEY } from "./sources";
import type { CalDavServer, CalendarSettings, LamData } from "./types";

/** How often a newly added server is re-fetched, in minutes. */
export const DEFAULT_REFRESH_MINUTES = 15;

export const DEFAULT_SETTINGS: LamData = {
	calendarFolder: DEFAULT_CALENDAR_FOLDER,
	ownCalendarFolder: "",
	calendars: {},
	servers: [],
	cache: {},
	publishServer: "",
	publishPath: "",
	published: {},
	weekStartsMonday: true,
	showDone: false,
	overdueOnToday: true,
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
		this.containerEl.empty();
		this.renderSources();
		this.renderOwn();
		this.renderServers();
		this.renderTasks();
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

	/* ---------------- Sources ---------------- */

	/**
	 * One card: the vault folder, then a row per .ics file it holds. Every row is
	 * a plain Setting, so Obsidian lays the controls out itself — right on
	 * desktop, stacked on mobile.
	 */
	private renderSources(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Sources");
		const folder = this.plugin.settings.calendarFolder;
		const entries = calendarEntries(this.plugin.vaultPaths(), folder, this.plugin.settings.calendars);

		group.addSetting((setting) =>
			setting
				.setName("Calendar folder")
				.setDesc(
					entries.length === 0
						? "Vault folder that holds the .ics files. It holds none yet."
						: "Vault folder that holds the .ics files.",
				)
				.addText((text) =>
					text
						.setPlaceholder(DEFAULT_CALENDAR_FOLDER)
						.setValue(folder)
						.onChange(async (value) => {
							const next = normalizeFolder(value) || DEFAULT_CALENDAR_FOLDER;
							if (next === this.plugin.settings.calendarFolder) return;
							this.plugin.settings.calendarFolder = next;
							await this.plugin.saveSettings();
							await this.plugin.refreshCalendars();
							this.display();
						}),
				),
		);

		for (const entry of entries) {
			group.addSetting((setting) => this.calendarRow(setting, entry));
		}

		group.addSetting((setting) =>
			setting
				.setName("Reset colours")
				.setDesc("Hand the palette out again in file order.")
				.addButton((button) =>
					button.setButtonText("Reset").onClick(async () => {
						const fresh = calendarEntries(this.plugin.vaultPaths(), folder, {});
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

		group.addSetting((setting) =>
			setting
				.setName("Own calendar folder")
				.setDesc(`One file per event. Default: ${fallback}`)
				.addText((text) =>
					text
						.setPlaceholder(fallback)
						.setValue(this.plugin.settings.ownCalendarFolder)
						.onChange(async (value) => {
							const next = normalizeFolder(value);
							if (next === this.plugin.settings.ownCalendarFolder) return;
							this.plugin.settings.ownCalendarFolder = next;
							await this.plugin.saveSettings();
							await this.plugin.refreshCalendars();
						}),
				),
		);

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
	 * The optional one-way mirror. "Publish to" picks a server, "Calendar" the
	 * collection on it; both empty (the default) means the own calendar never
	 * leaves the vault. Changing either forgets what was published — the record
	 * belongs to the collection it was written to, and Lam does not delete
	 * anything it cannot vouch for.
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

	/** One card for how vault tasks are read and placed. */
	private renderTasks(): void {
		const group = new SettingGroup(this.containerEl).setHeading("Tasks");

		group.addSetting((setting) =>
			setting
				.setName("Week starts on Monday")
				.setDesc("Off: weeks start on Sunday.")
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings.weekStartsMonday).onChange(async (value) => {
						this.plugin.settings.weekStartsMonday = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				),
		);

		group.addSetting((setting) =>
			setting
				.setName("Show done tasks")
				.setDesc("Also show checked, ✅-dated and cancelled ([-]) tasks.")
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
				.setName("Excluded folders")
				.setDesc("One folder per line. Tasks in these folders are ignored.")
				// A stacked row: the name and its description above, the textarea full
				// width underneath, like the other multi-line controls in settings.
				// Added to this one setting with `setClass`, so `.setting-item` itself
				// is untouched everywhere else.
				.setClass("lam-setting-wide")
				.addTextArea((area) => {
					area.setPlaceholder("templates\narchive/old");
					area.setValue(this.plugin.settings.excludedFolders.join("\n"));
					// About four lines, and the user can drag it taller.
					area.inputEl.rows = 4;
					area.onChange(async (value) => {
						this.plugin.settings.excludedFolders = value
							.split("\n")
							.map((line) => line.trim().replace(/^\/+|\/+$/g, ""))
							.filter((line) => line !== "");
						await this.plugin.saveSettings();
						await this.plugin.rebuildTasksNow();
						this.plugin.renderViews();
					});
				}),
		);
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
