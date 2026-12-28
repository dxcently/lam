import { type App, SuggestModal, setIcon } from "obsidian";

export interface OpenChoice {
	label: string;
	icon: string;
	open: () => void;
}

/** "Open Lam…": one button that asks where to open. */
export class OpenPicker extends SuggestModal<OpenChoice> {
	constructor(
		app: App,
		private readonly choices: OpenChoice[],
	) {
		super(app);
		this.setPlaceholder("Open Lam in…");
	}

	getSuggestions(query: string): OpenChoice[] {
		const q = query.trim().toLowerCase();
		return this.choices.filter((choice) => choice.label.toLowerCase().includes(q));
	}

	renderSuggestion(choice: OpenChoice, el: HTMLElement): void {
		el.addClass("lam-open-choice");
		setIcon(el.createSpan({ cls: "lam-open-choice-icon" }), choice.icon);
		el.createSpan({ text: choice.label });
	}

	onChooseSuggestion(choice: OpenChoice): void {
		choice.open();
	}
}
