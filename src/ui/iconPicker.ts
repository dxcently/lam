/** The emoji picker: one field, the recently used ones, Save and Remove. */

import { Modal, type App } from "obsidian";
import { isSingleEmoji, RECENT_ICONS_MAX } from "../icon";
import { fitModal } from "./modalFit";

/** What the picker needs: an app to open in, the recent list, and a way to add to it. */
export interface IconPickerHost {
	app: App;
	settings: { recentIcons: readonly string[] };
	rememberIcon(icon: string): Promise<void>;
}

export function openIconPicker(host: IconPickerHost, current: string, onSave: (icon: string) => void): void {
	new IconPickerModal(host, current, onSave).open();
}

/** A small modal over one emoji. `onSave` gets the emoji, or `""` for Remove. */
class IconPickerModal extends Modal {
	private readonly host: IconPickerHost;
	/** The emoji the item wears now: what Remove takes away. */
	private readonly current: string;
	private readonly onSave: (icon: string) => void;
	private input: HTMLInputElement | null = null;
	private hint: HTMLElement | null = null;
	private save: HTMLButtonElement | null = null;

	constructor(host: IconPickerHost, current: string, onSave: (icon: string) => void) {
		super(host.app);
		this.host = host;
		this.current = current;
		this.onSave = onSave;
	}

	onOpen(): void {
		this.setTitle("Emoji");
		this.contentEl.addClass("lam-modal", "lam-icon-picker");
		this.modalEl.addClass("lam-modal-shell");
		this.containerEl.addClass("lam-modal-shell");

		this.input = this.contentEl.createEl("input", { cls: "lam-icon-input" });
		this.input.type = "text";
		this.input.placeholder = "Paste or type an emoji";
		// No autocapitalise, no spellcheck and no suggestions: the field takes one
		// emoji, and the phone's own emoji keyboard supplies it.
		this.input.autocapitalize = "off";
		this.input.spellcheck = false;
		this.input.setAttribute("enterkeyhint", "done");
		this.input.value = this.current;
		this.input.addEventListener("input", () => this.update());

		const recent = this.host.settings.recentIcons.slice(0, RECENT_ICONS_MAX);
		if (recent.length > 0) {
			const row = this.contentEl.createDiv({ cls: "lam-icon-recent" });
			for (const icon of recent) {
				const button = row.createEl("button", { cls: "lam-icon-recent-button", text: icon });
				button.type = "button";
				button.setAttribute("aria-label", `Use ${icon}`);
				button.addEventListener("click", () => {
					if (this.input) this.input.value = icon;
					this.update();
				});
			}
		}

		this.hint = this.contentEl.createDiv({ cls: "lam-icon-hint", text: "One emoji only." });

		const buttons = this.contentEl.createDiv({ cls: "lam-modal-buttons" });
		this.save = buttons.createEl("button", { cls: "mod-cta", text: "Save" });
		this.save.type = "button";
		this.save.addEventListener("click", () => void this.submit(this.input?.value ?? ""));
		if (this.current !== "") {
			const remove = buttons.createEl("button", { text: "Remove" });
			remove.type = "button";
			remove.addEventListener("click", () => void this.submit(""));
		}

		this.update();
		fitModal(this);
		window.setTimeout(() => this.input?.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** The field's value as a usable emoji, or "" when it is not one. */
	private value(): string {
		const text = (this.input?.value ?? "").trim();
		return isSingleEmoji(text) ? text : "";
	}

	/** Save is offered only for one emoji, and the hint says why it is not. */
	private update(): void {
		const text = (this.input?.value ?? "").trim();
		const valid = isSingleEmoji(text);
		if (this.save) this.save.disabled = !valid;
		if (this.hint) this.hint.hidden = valid || text === "";
	}

	private async submit(icon: string): Promise<void> {
		const value = icon === "" ? "" : this.value();
		if (icon !== "" && value === "") return;
		this.close();
		if (value !== "") await this.host.rememberIcon(value);
		this.onSave(value);
	}
}
