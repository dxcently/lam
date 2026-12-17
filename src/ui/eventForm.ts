/** The event form modal: create, edit and delete. */

import { FuzzySuggestModal, Modal, Notice, Setting, TFile, type App } from "obsidian";
import { formatLocalDateTime, isValidYmd, parseLocalDateTime, todayYmd } from "../dates";
import type { OwnEventDraft } from "../own";
import { eventNoteFrontmatter } from "../eventNote";
import { isSingleEmoji } from "../icon";
import { OWN_KEY } from "../sources";
import type { CalendarEvent } from "../types";
import { confirmDeleteEvent, lamModalShell } from "./view";
import { fitModal } from "./modalFit";

export type FormTarget =
	| { kind: "own"; path: string }
	| { kind: "server"; calendarKey: string; uid: string };

/** One calendar a NEW event may be created on. */
export interface CalendarChoice {
	/** `own`, or the `caldav:<server id>:<collection path>` key. */
	key: string;
	/** What the dropdown shows. */
	name: string;
}

export type SaveOutcome = "saved" | "conflict" | "failed";

/** What the form's Emoji row says under itself. */
const ICON_HINT = "Shown before the title, in place of this event's marker.";

/** What the form needs from the plugin. */
export interface OwnCalendarHost {
	app: App;
	/** The own calendar first, then every server calendar Lam may write. */
	eventCalendars(): CalendarChoice[];
	saveOwnEvent(draft: OwnEventDraft, existing: FormTarget | null): Promise<void>;
	saveServerEvent(draft: OwnEventDraft, calendarKey: string, uid: string | null): Promise<SaveOutcome>;
	deleteEvent(event: CalendarEvent): Promise<void>;
}

/** A name that is safe as a note file name, from an event title. */
function noteBaseName(title: string): string {
	return title
		.replace(/[\\/:*?"<>|#^[\]]+/g, "-")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[-.]+|[-.]+$/g, "")
		.slice(0, 80) || "Event";
}

/** Obsidian's own file picker, over the vault's Markdown notes. */
class NoteSuggest extends FuzzySuggestModal<TFile> {
	private readonly onPick: (file: TFile) => void;

	constructor(app: App, onPick: (file: TFile) => void) {
		super(app);
		this.onPick = onPick;
		this.setPlaceholder("Link a note");
	}

	getItems(): TFile[] {
		return this.app.vault.getMarkdownFiles();
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onPick(file);
	}
}

export class EventFormModal extends Modal {
	private readonly host: OwnCalendarHost;
	private draft: OwnEventDraft;
	/** The event being edited; `null` creates a new one. */
	private readonly target: FormTarget | null;
	private readonly event: CalendarEvent | null;
	/** Every calendar this form may create on, own first. */
	private readonly choices: CalendarChoice[];
	/** The calendar selected now — the one a new event is created on. */
	private calendarKey: string;

	private titleInput: HTMLInputElement | null = null;
	private iconInput: HTMLInputElement | null = null;
	/** The Emoji row, whose hint says whether the field holds one emoji. */
	private iconField: Setting | null = null;
	private locationInput: HTMLInputElement | null = null;
	private descriptionInput: HTMLTextAreaElement | null = null;
	private startDate: HTMLInputElement | null = null;
	private startTime: HTMLInputElement | null = null;
	private endDate: HTMLInputElement | null = null;
	private endTime: HTMLInputElement | null = null;
	private notesEl: HTMLElement | null = null;
	/** True once the user has set the end themselves — then it stops following the start. */
	private endTouched = false;

	constructor(
		host: OwnCalendarHost,
		draft: OwnEventDraft,
		target: FormTarget | null = null,
		selectedKey = "",
		event: CalendarEvent | null = null,
	) {
		super(host.app);
		this.host = host;
		this.draft = { ...draft, notes: [...draft.notes] };
		this.target = target;
		this.event = event;
		this.choices = host.eventCalendars();
		this.calendarKey = resolveCalendar(this.choices, target, selectedKey);
	}

	onOpen(): void {
		this.renderContent();
		// After the fields: the card is sized from JS, not from a stylesheet rule.
		fitModal(this);
	}

	private renderContent(): void {
		const { contentEl, titleEl } = this;
		titleEl.setText(this.target === null ? "New event" : "Edit event");
		contentEl.addClass("lam-form");
		lamModalShell(this);

		if (this.draft.recurring && this.target !== null && this.target.kind === "own") {
			contentEl.createEl("p", {
				cls: "lam-form-note",
				text:
					"This event repeats. Recurring own events are not editable yet — remove its RRULE line " +
					"in the .ics file to edit it as a single event.",
			});
			new Setting(contentEl).addButton((button) => button.setButtonText("Close").onClick(() => this.close()));
			return;
		}

		if (this.draft.recurring) {
			contentEl.createEl("p", {
				cls: "lam-form-note",
				text:
					"This event repeats. The change applies to the whole series — its repeat rule is kept " +
					"as it is, and single occurrences are not edited here.",
			});
		}

		this.renderFields(contentEl);
		this.renderNotesField(contentEl);
		this.renderButtons(contentEl);

		window.setTimeout(() => this.titleInput?.focus(), 0);
	}

	private renderButtons(parent: HTMLElement): void {
		const row = new Setting(parent)
			.setClass("lam-form-buttons")
			.addButton((button) =>
				button
					.setButtonText(this.target === null ? "Create" : "Save")
					.setCta()
					.onClick(() => void this.save()),
			)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));
		if (this.event === null) return;
		const event = this.event;
		const series = event.source === "caldav" && event.recurring === true;
		row.addButton((button) =>
			button
				.setButtonText(series ? "Delete series" : "Delete")
				.setWarning()
				.onClick(() => confirmDeleteEvent(this.host, event, () => this.close())),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/* ---------------- fields ---------------- */

	private field(parent: HTMLElement, name: string, desc?: string): Setting {
		const setting = new Setting(parent).setName(name).setClass("lam-form-field");
		if (desc !== undefined) setting.setDesc(desc);
		return setting;
	}

	private input(component: { inputEl: HTMLElement }): void {
		component.inputEl.addClass("lam-input");
	}

	private renderFields(parent: HTMLElement): void {
		this.renderCalendarField(parent);

		this.field(parent, "Title").addText((text) => {
			this.titleInput = text.inputEl;
			this.input(text);
			text.setPlaceholder("Event title")
				.setValue(this.draft.title)
				.onChange((value) => {
					this.draft.title = value;
				});
		});

		this.iconField = this.field(parent, "Emoji", ICON_HINT);
		this.iconField.addText((text) => {
			this.iconInput = text.inputEl;
			this.input(text);
			text
				.setPlaceholder("Optional — one emoji")
				.setValue(this.draft.icon ?? "")
				.onChange((value) => {
					this.draft.icon = value;
					this.updateIconField();
				});
		});

		// A small control, so it keeps Obsidian's row: the name on the left, the
		// toggle on the right OF THAT ROW — not stranded on a line of its own.
		new Setting(parent)
			.setName("All day")
			.addToggle((toggle) => toggle.setValue(this.draft.allDay).onChange((value) => this.setAllDay(value)));

		// A draft's start/end are a date, optionally followed by `T HH:mm`.
		const start = this.draft.start.slice(0, 10);
		const end = this.draft.end.slice(0, 10);

		// Start and End are one row each: the date and the time side by side, the
		// date three fifths of it and the time two (see `styles.css`).
		this.field(parent, "Start").addText((text) => {
			this.startDate = text.inputEl;
			text.inputEl.type = "date";
			this.input(text);
			text.setValue(isValidYmd(start) ? start : todayYmd()).onChange(() => {
				this.syncAutoEnd();
			});
		}).addText((text) => {
			this.startTime = text.inputEl;
			text.inputEl.type = "time";
			this.input(text);
			text.setValue(this.draft.start.slice(11, 16) || "09:00").onChange(() => {
				this.syncAutoEnd();
			});
		});

		this.field(parent, "End").addText((text) => {
			this.endDate = text.inputEl;
			text.inputEl.type = "date";
			this.input(text);
			text.setValue(isValidYmd(end) ? end : start).onChange(() => {
				this.endTouched = true;
			});
		}).addText((text) => {
			this.endTime = text.inputEl;
			text.inputEl.type = "time";
			this.input(text);
			text.setValue(this.draft.end.slice(11, 16) || "10:00").onChange(() => {
				this.endTouched = true;
			});
		});

		this.field(parent, "Location").addText((text) => {
			this.locationInput = text.inputEl;
			this.input(text);
			text.setPlaceholder("Optional").setValue(this.draft.location);
		});

		this.field(parent, "Notes").addTextArea((area) => {
			this.descriptionInput = area.inputEl;
			this.input(area);
			area.setPlaceholder("Optional").setValue(this.draft.description);
			// About five lines, and the user can drag it taller.
			area.inputEl.rows = 5;
		});

		this.setAllDay(this.draft.allDay);
	}

	private renderCalendarField(parent: HTMLElement): void {
		const setting = new Setting(parent).setName("Calendar").setDesc("Where the event is kept.");
		if (this.target !== null) setting.setDesc("The calendar of an existing event is fixed.");
		setting.addDropdown((dropdown) => {
			for (const choice of this.choices) dropdown.addOption(choice.key, choice.name);
			dropdown.setValue(this.calendarKey);
			dropdown.setDisabled(this.target !== null);
			dropdown.onChange((value) => {
				this.calendarKey = value;
			});
		});
	}

	private setAllDay(allDay: boolean): void {
		this.draft.allDay = allDay;
		if (this.startTime) this.startTime.disabled = allDay;
		if (this.endTime) this.endTime.disabled = allDay;
		if (allDay && this.endDate && this.startDate && !this.endTouched) {
			this.endDate.value = this.startDate.value;
		}
	}

	/** The end follows the start (+1h) until the user sets it themselves. */
	private syncAutoEnd(): void {
		if (this.endTouched) return;
		const day = this.startDate?.value ?? "";
		if (!isValidYmd(day)) return;
		if (this.draft.allDay) {
			if (this.endDate) this.endDate.value = day;
			return;
		}
		const start = parseLocalDateTime(`${day}T${this.startTime?.value || "09:00"}`);
		if (!start || !this.endDate || !this.endTime) return;
		const end = formatLocalDateTime(new Date(start.getTime() + 3600_000));
		this.endDate.value = end.slice(0, 10);
		this.endTime.value = end.slice(11, 16);
	}

	/** The Emoji row's hint says what the field wants once it holds something else. */
	private updateIconField(): void {
		const value = (this.iconInput?.value ?? "").trim();
		const bad = value !== "" && !isSingleEmoji(value);
		this.iconField?.setDesc(bad ? "One emoji only — or leave it empty for none." : ICON_HINT);
	}

	/* ---------------- linked notes ---------------- */

	private renderNotesField(parent: HTMLElement): void {
		this.field(parent, "Linked notes")
			.addButton((button) =>
				button.setButtonText("Add note").onClick(() => {
					new NoteSuggest(this.app, (file) => {
						if (!this.draft.notes.includes(file.path)) this.draft.notes.push(file.path);
						this.renderNotes();
					}).open();
				}),
			)
			.addButton((button) => {
				button.setButtonText("New note").onClick(() => void this.newNote());
				button.buttonEl.setAttribute("aria-label", "Create a new note linked to this event");
				return button;
			});

		this.notesEl = parent.createDiv({ cls: "lam-form-notes" });
		this.renderNotes();
	}

	private renderNotes(): void {
		const box = this.notesEl;
		if (!box) return;
		box.empty();
		if (this.draft.notes.length === 0) {
			box.createDiv({ cls: "lam-form-empty", text: "No linked notes." });
			return;
		}
		for (const note of this.draft.notes) {
			const row = box.createDiv({ cls: "lam-form-note-row" });
			const link = row.createEl("span", { cls: "lam-form-note-path", text: note });
			link.addEventListener("click", () => this.openNote(note));
			const remove = row.createEl("button", { cls: "lam-form-remove", text: "Remove" });
			remove.type = "button";
			remove.addEventListener("click", () => {
				this.draft.notes = this.draft.notes.filter((item) => item !== note);
				this.renderNotes();
			});
		}
	}

	private openNote(note: string): void {
		const file = this.app.vault.getAbstractFileByPath(note);
		if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
		else void this.app.workspace.openLinkText(note, "", false);
	}

	private async newNote(): Promise<void> {
		const title = (this.titleInput?.value ?? this.draft.title).trim();
		if (title === "") {
			new Notice("Lam: give the event a title first — the note is named after it.");
			return;
		}
		const day = this.startDate?.value && isValidYmd(this.startDate.value) ? this.startDate.value : todayYmd();
		// The UID comes from the file or the server, so it is quoted — and an event
		// whose UID cannot be written gets no note rather than a broken one.
		const frontmatter = eventNoteFrontmatter(this.draft.uid, day);
		if (frontmatter === null) {
			new Notice("Lam: this event's UID holds characters a note cannot store, so no note was made.");
			return;
		}

		try {
			const parent = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? "");
			const folder = parent.path === "" || parent.path === "/" ? "" : `${parent.path}/`;
			const base = `${folder}${noteBaseName(title)} ${day}`;
			let path = `${base}.md`;
			for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) path = `${base} ${n}.md`;

			const file = await this.app.vault.create(path, frontmatter);
			this.draft.notes.push(file.path);
			this.renderNotes();
			await this.app.workspace.getLeaf(false).openFile(file);
		} catch (error) {
			new Notice(`Lam: could not create the note — ${message(error)}`);
		}
	}

	/* ---------------- save ---------------- */

	/** Fold the inputs back into the draft. Returns the problem, or `null`. */
	private commit(): string | null {
		const title = (this.titleInput?.value ?? this.draft.title).trim();
		if (title === "") return "a title is required.";

		const startDay = this.startDate?.value ?? "";
		const endDay = this.endDate?.value || startDay;
		if (!isValidYmd(startDay) || !isValidYmd(endDay)) return "the start and end dates are missing.";

		if (this.draft.allDay) {
			if (endDay < startDay) return "the event ends before it starts.";
			this.draft.start = startDay;
			this.draft.end = endDay;
		} else {
			const start = `${startDay}T${this.startTime?.value || "09:00"}`;
			const end = `${endDay}T${this.endTime?.value || "10:00"}`;
			if (end < start) return "the event ends before it starts.";
			this.draft.start = start;
			this.draft.end = end;
		}

		const icon = (this.iconInput?.value ?? "").trim();
		if (icon !== "" && !isSingleEmoji(icon)) return "the emoji is not one emoji.";

		this.draft.title = title;
		this.draft.icon = icon;
		this.draft.location = (this.locationInput?.value ?? "").trim();
		this.draft.description = (this.descriptionInput?.value ?? "").trim();
		return null;
	}

	private async save(): Promise<void> {
		const problem = this.commit();
		if (problem !== null) {
			new Notice(`Lam: ${problem}`);
			return;
		}
		const draft = { ...this.draft, notes: [...this.draft.notes] };
		try {
			if (this.target === null) {
				if (this.calendarKey === OWN_KEY) {
					await this.host.saveOwnEvent(draft, null);
				} else if ((await this.host.saveServerEvent(draft, this.calendarKey, null)) === "failed") {
					return;
				}
			} else if (this.target.kind === "own") {
				await this.host.saveOwnEvent(draft, this.target);
			} else if ((await this.host.saveServerEvent(draft, this.target.calendarKey, this.target.uid)) === "failed") {
				return;
			}
			this.close();
		} catch (error) {
			new Notice(`Lam: could not save the event — ${message(error)}`);
		}
	}
}

function resolveCalendar(
	choices: readonly CalendarChoice[],
	target: FormTarget | null,
	wanted: string,
): string {
	if (target !== null) return target.kind === "own" ? OWN_KEY : target.calendarKey;
	if (choices.some((choice) => choice.key === wanted)) return wanted;
	return choices[0]?.key ?? OWN_KEY;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
