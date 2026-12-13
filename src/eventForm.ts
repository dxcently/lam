/**
 * The one form in Lam: create or edit an event in the own calendar.
 *
 * It edits an `OwnEventDraft` and nothing else — the writing (which file, which
 * properties, `SEQUENCE`, note links) belongs to `own.ts`, and the host's
 * `saveOwnEvent` puts it in the vault. Nothing here can touch a read-only
 * calendar, because the caller only ever opens it for an own event.
 *
 * Linked notes ("tracking notes within events") are the interesting part:
 *
 *  - **Add note** picks an existing Markdown file with Obsidian's own
 *    `FuzzySuggestModal`;
 *  - **New note for this event** creates `<title> <YYYY-MM-DD>.md` in the
 *    vault's default new-note location (`app.fileManager.getNewFileParent`),
 *    with `event: <uid>` and `date: <YYYY-MM-DD>` frontmatter, links it and opens
 *    it — so the note is where the user is, ready to write in.
 *
 * A recurring own event (one that somehow carries an `RRULE`) is not editable in
 * this version: the form says so instead of flattening the series.
 */

import { FuzzySuggestModal, Modal, Notice, Setting, TFile, type App } from "obsidian";
import { formatLocalDateTime, isValidYmd, parseLocalDateTime, todayYmd } from "./dates";
import { OWN_CALENDAR_NAME, type OwnEventDraft } from "./own";

/** What the form needs from the plugin. */
export interface OwnCalendarHost {
	app: App;
	/**
	 * Write one draft to the vault: a new file named after the UID, or
	 * `existingPath` rewritten in place with its unknown properties kept.
	 */
	saveOwnEvent(draft: OwnEventDraft, existingPath: string | null): Promise<void>;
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
	/** The file being edited; `null` creates a new one. */
	private readonly existingPath: string | null;

	private titleInput: HTMLInputElement | null = null;
	private locationInput: HTMLInputElement | null = null;
	private descriptionInput: HTMLTextAreaElement | null = null;
	private startDate: HTMLInputElement | null = null;
	private startTime: HTMLInputElement | null = null;
	private endDate: HTMLInputElement | null = null;
	private endTime: HTMLInputElement | null = null;
	private notesEl: HTMLElement | null = null;
	/** True once the user has set the end themselves — then it stops following the start. */
	private endTouched = false;

	constructor(host: OwnCalendarHost, draft: OwnEventDraft, existingPath: string | null = null) {
		super(host.app);
		this.host = host;
		this.draft = { ...draft, notes: [...draft.notes] };
		this.existingPath = existingPath;
	}

	onOpen(): void {
		const { contentEl, titleEl } = this;
		titleEl.setText(
			this.existingPath === null ? `New ${OWN_CALENDAR_NAME} event` : `Edit ${OWN_CALENDAR_NAME} event`,
		);
		contentEl.addClass("lam-form");

		if (this.draft.recurring) {
			contentEl.createEl("p", {
				cls: "lam-form-note",
				text:
					"This event repeats. Recurring events are not editable yet — remove its RRULE line " +
					"in the .ics file to edit it as a single event.",
			});
			new Setting(contentEl).addButton((button) => button.setButtonText("Close").onClick(() => this.close()));
			return;
		}

		this.renderFields(contentEl);
		this.renderNotesField(contentEl);

		new Setting(contentEl)
			.addButton((button) =>
				button
					.setButtonText(this.existingPath === null ? "Create" : "Save")
					.setCta()
					.onClick(() => void this.save()),
			)
			.addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()));

		window.setTimeout(() => this.titleInput?.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/* ---------------- fields ---------------- */

	private renderFields(parent: HTMLElement): void {
		new Setting(parent)
			.setName("Title")
			.addText((text) => {
				this.titleInput = text.inputEl;
				text.setPlaceholder("Event title")
					.setValue(this.draft.title)
					.onChange((value) => {
						this.draft.title = value;
					});
			});

		new Setting(parent)
			.setName("All day")
			.setDesc("No times — the whole day, or several.")
			.addToggle((toggle) =>
				toggle.setValue(this.draft.allDay).onChange((value) => this.setAllDay(value)),
			);

		// A draft's start/end are a date, optionally followed by `T HH:mm`.
		const start = this.draft.start.slice(0, 10);
		const end = this.draft.end.slice(0, 10);

		new Setting(parent).setName("Start").addText((text) => {
			this.startDate = text.inputEl;
			text.inputEl.type = "date";
			text.setValue(isValidYmd(start) ? start : todayYmd()).onChange(() => {
				this.syncAutoEnd();
			});
		}).addText((text) => {
			this.startTime = text.inputEl;
			text.inputEl.type = "time";
			text.setValue(this.draft.start.slice(11, 16) || "09:00").onChange(() => {
				this.syncAutoEnd();
			});
		});

		new Setting(parent).setName("End").addText((text) => {
			this.endDate = text.inputEl;
			text.inputEl.type = "date";
			text.setValue(isValidYmd(end) ? end : start).onChange(() => {
				this.endTouched = true;
			});
		}).addText((text) => {
			this.endTime = text.inputEl;
			text.inputEl.type = "time";
			text.setValue(this.draft.end.slice(11, 16) || "10:00").onChange(() => {
				this.endTouched = true;
			});
		});

		new Setting(parent).setName("Location").addText((text) => {
			this.locationInput = text.inputEl;
			text.setPlaceholder("Optional").setValue(this.draft.location);
		});

		new Setting(parent)
			.setName("Notes")
			.setDesc("Free text, written as the event's description.")
			.addTextArea((area) => {
				this.descriptionInput = area.inputEl;
				area.setPlaceholder("Optional").setValue(this.draft.description);
				area.inputEl.rows = 3;
			});

		this.setAllDay(this.draft.allDay);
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

	/* ---------------- linked notes ---------------- */

	private renderNotesField(parent: HTMLElement): void {
		new Setting(parent)
			.setName("Linked notes")
			.setDesc("Notes this event tracks. Stored in the event file, so any device sees them.")
			.addButton((button) =>
				button.setButtonText("Add note").onClick(() => {
					new NoteSuggest(this.app, (file) => {
						if (!this.draft.notes.includes(file.path)) this.draft.notes.push(file.path);
						this.renderNotes();
					}).open();
				}),
			)
			.addButton((button) =>
				button.setButtonText("New note for this event").onClick(() => void this.newNote()),
			);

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

	/**
	 * Make a note for this event, in the vault's default new-note location, link
	 * it and open it. The frontmatter carries the event's UID, so the note can
	 * find its event again from the other side.
	 */
	private async newNote(): Promise<void> {
		const title = (this.titleInput?.value ?? this.draft.title).trim();
		if (title === "") {
			new Notice("Lam: give the event a title first — the note is named after it.");
			return;
		}
		const day = this.startDate?.value && isValidYmd(this.startDate.value) ? this.startDate.value : todayYmd();

		try {
			const parent = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? "");
			const folder = parent.path === "" || parent.path === "/" ? "" : `${parent.path}/`;
			const base = `${folder}${noteBaseName(title)} ${day}`;
			let path = `${base}.md`;
			for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) path = `${base} ${n}.md`;

			const file = await this.app.vault.create(
				path,
				`---\nevent: ${this.draft.uid}\ndate: ${day}\n---\n\n`,
			);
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

		this.draft.title = title;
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
		try {
			await this.host.saveOwnEvent({ ...this.draft, notes: [...this.draft.notes] }, this.existingPath);
			this.close();
		} catch (error) {
			new Notice(`Lam: could not save the event — ${message(error)}`);
		}
	}
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
