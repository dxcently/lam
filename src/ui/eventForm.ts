/**
 * The one form in Lam: create or edit an event.
 *
 * It edits an `OwnEventDraft` and nothing else — the writing (which file or
 * resource, which properties, `SEQUENCE`, note links) belongs to `own.ts` and
 * `main.ts`. Since 0.6.0 the same form serves both calendars Lam may write: the
 * own one (a file per event in the vault) and any server collection whose
 * privilege set grants write. A **Calendar** row picks between them; an existing
 * event never changes calendar — the row is fixed when editing.
 *
 * Linked notes ("tracking notes within events") are the interesting part:
 *
 *  - **Add note** picks an existing Markdown file with Obsidian's own
 *    `FuzzySuggestModal`;
 *  - **New note** (0.6.15 — it was "New note for this event", which the row's own
 *    "Add note" and the event beside it already said) creates
 *    `<title> <YYYY-MM-DD>.md` in the vault's default new-note location
 *    (`app.fileManager.getNewFileParent`),
 *    with `event: <uid>` and `date: <YYYY-MM-DD>` frontmatter, links it and opens
 *    it — so the note is where the user is, ready to write in.
 *
 * A recurring own event (one that somehow carries an `RRULE`) is not editable in
 * this version: the form says so instead of flattening the series.
 *
 * Since 0.6.20 the form is also where an existing event is DELETED from: the
 * details popup no longer offers it. Editing an event — not creating one — adds a
 * **Delete** button beside Save and Cancel, which asks the popup's old question
 * first and closes the form only once the deletion is confirmed.
 *
 * The form's controls are Obsidian's own, never a look of Lam's: every row is a
 * `Setting`, and every text-like field — a text box, a native `date`, a native
 * `time`, the Notes textarea — carries the one shared class `lam-input`, which
 * `styles.css` styles from theme variables only (form-field background, hairline
 * border, small corner, accent on focus). A row whose control is a wide field
 * stacks its label above a full-width control; a small control (the All-day
 * toggle) keeps Obsidian's row, name left and control right. Native date and
 * time inputs draw no icon of Lam's — the platform's own picker indicator is
 * made invisible over the whole field instead, so the value reads from the left
 * edge and a tap anywhere opens the picker.
 */

import { FuzzySuggestModal, Modal, Notice, Setting, TFile, type App } from "obsidian";
import { formatLocalDateTime, isValidYmd, parseLocalDateTime, todayYmd } from "../dates";
import type { OwnEventDraft } from "../own";
import { OWN_KEY } from "../sources";
import type { CalendarEvent } from "../types";
import { confirmDeleteEvent, lamModalShell } from "./view";

/**
 * Which event the form is editing: one of Lam's own (0.6.17 — `path` is the one
 * own calendar FILE, and WHICH event is the draft's UID), or a server resource,
 * which is still one resource per event.
 */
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

/**
 * How a write ended. `conflict` means the event changed elsewhere: Lam reloaded
 * that calendar, showed its notice and reopened the fresh version, so this form
 * closes rather than overwriting it. `failed` leaves the form open.
 */
export type SaveOutcome = "saved" | "conflict" | "failed";

/** What the form needs from the plugin. */
export interface OwnCalendarHost {
	app: App;
	/** The own calendar first, then every server calendar Lam may write. */
	eventCalendars(): CalendarChoice[];
	/**
	 * Write one draft into the own calendar FILE: the event with the draft's UID is
	 * updated in place with its unknown properties kept, or added when it is new.
	 */
	saveOwnEvent(draft: OwnEventDraft, existing: FormTarget | null): Promise<void>;
	/**
	 * Write one draft to a server collection: a new resource (`uid` `null`), or
	 * the resource `uid` rewritten from its own fetched body.
	 */
	saveServerEvent(draft: OwnEventDraft, calendarKey: string, uid: string | null): Promise<SaveOutcome>;
	/**
	 * Delete one event (0.6.20 — the form is where the button lives now; the popup
	 * only reads an event). The form asks first, with the popup's old confirmation.
	 */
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
	/**
	 * The EVENT the form was opened on (0.6.20), when there is one: what the
	 * **Delete** button deletes. Null when creating.
	 */
	private readonly event: CalendarEvent | null;
	/** Every calendar this form may create on, own first. */
	private readonly choices: CalendarChoice[];
	/** The calendar selected now — the one a new event is created on. */
	private calendarKey: string;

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
		const { contentEl, titleEl } = this;
		titleEl.setText(this.target === null ? "New event" : "Edit event");
		contentEl.addClass("lam-form");
		lamModalShell(this);

		// A repeating OWN event is not editable — the form says so instead of
		// flattening the series. A repeating SERVER event reaches this form only
		// through "Edit series", which changes the master and keeps the RRULE.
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

	/**
	 * The form's last row: **Create** / **Save** (the call to action), **Cancel**,
	 * and — since 0.6.20, and only when this form is EDITING an event — **Delete**,
	 * in the theme's warning style.
	 *
	 * Delete is here rather than in the details popup because this is the form that
	 * changes an event: the popup reads one, and a destructive button sitting in it
	 * was one stray press from the thing it says. The confirmation is the popup's
	 * old one, word for word (`deleteEventPrompt`), and a user who thinks better of
	 * it gets the form back exactly as it was — the form closes only once the
	 * deletion is confirmed.
	 *
	 * Since 0.6.21 the row is also the form's ONLY separator under the linked
	 * notes (`.lam-form-buttons`): the notes box and its empty state draw no
	 * border, so an event with no notes no longer has three hairlines stacked
	 * around one faint sentence.
	 */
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

	/**
	 * One row of the form whose control is a WIDE field (title, start, end,
	 * location, notes, linked notes): the name and any description on a line of
	 * their own, the control full width underneath, so every one of them shares
	 * the same left and right edges. Small controls keep Obsidian's own row —
	 * name on the left, the control on the right — so the All-day toggle is NOT
	 * built through here.
	 *
	 * The class is per setting (`Setting.setClass`), so nothing about
	 * `.setting-item` elsewhere moves.
	 */
	private field(parent: HTMLElement, name: string, desc?: string): Setting {
		const setting = new Setting(parent).setName(name).setClass("lam-form-field");
		if (desc !== undefined) setting.setDesc(desc);
		return setting;
	}

	/**
	 * The one input look in Lam: `lam-input` is what `styles.css` styles — the
	 * theme's form-field background, a hairline border, a modest corner and the
	 * accent on focus — so a text box, a native date, a native time and a
	 * textarea are the same control as in Obsidian's own settings. Nothing about
	 * any of them is styled here.
	 */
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

	/**
	 * Where the event goes: the own calendar, or any server collection whose
	 * server granted Lam write. Disabled while editing — moving an event between
	 * calendars is not in this version.
	 *
	 * Not a wide field, so this row keeps Obsidian's own layout: the name on the
	 * left, the dropdown on the right of it.
	 */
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

	/* ---------------- linked notes ---------------- */

	private renderNotesField(parent: HTMLElement): void {
		// A wide row, like the fields above it: the name and its description, then
		// the buttons and (below them) the list, all on the same left and right
		// edges as the Notes textarea.
		this.field(parent, "Linked notes")
			.addButton((button) =>
				button.setButtonText("Add note").onClick(() => {
					new NoteSuggest(this.app, (file) => {
						if (!this.draft.notes.includes(file.path)) this.draft.notes.push(file.path);
						this.renderNotes();
					}).open();
				}),
			)
			// "New note", and the aria-label says what it is next to: a note linked to
			// THIS event, in the vault's default new-note location (0.6.15 shortened
			// the visible text — the row is already the event's own Linked notes row).
			.addButton((button) => {
				button.setButtonText("New note").onClick(() => void this.newNote());
				button.buttonEl.setAttribute("aria-label", "Create a new note linked to this event");
				return button;
			});

		this.notesEl = parent.createDiv({ cls: "lam-form-notes" });
		this.renderNotes();
	}

	/**
	 * The linked notes the event tracks, as a row each: the note's path (a link
	 * that opens it) and a faint **Remove**. The rows are separated from each
	 * other and from nothing else — the one hairline before the form's buttons
	 * belongs to the button row (0.6.21), and the empty state below is plain
	 * faint text, so "No linked notes." sits under the buttons with normal
	 * spacing instead of between two lines.
	 */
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

/**
 * The calendar the form starts on: the target's own when editing, else the one
 * the caller asked for, else the own calendar — so a new event lands in Lam's
 * calendar unless another one is picked for it.
 */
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
