import { type App, SuggestModal, setIcon } from "obsidian";

export interface OpenChoice {
	label: string;
	icon: string;
	/** A second line for the row, e.g. the day and time of a found item. */
	note?: string;
	/** The item's own emoji, drawn where the icon would be. */
	emoji?: string;
	/** A dot in this colour, for an item with no emoji of its own. */
	dot?: string;
	open: () => void;
}

/** What a typed query found, and whether more may still load behind it. */
export interface OpenFound {
	choices: OpenChoice[];
	pending: boolean;
}

/** The item search a picker may be given: the calendar's own rows for a query. */
export type OpenSearcher = (query: string) => OpenFound;

/** How long the picker waits before asking the search again. */
const REFRESH_MS = 400;

/** How many times one query may ask again: a server round is not waited on forever. */
const REFRESH_LIMIT = 25;

/** "Open Lam…": one button that asks where to open, or what to open. */
export class OpenPicker extends SuggestModal<OpenChoice> {
	private timer: number | null = null;
	private refreshes = 0;
	private asked = "";

	constructor(
		app: App,
		private readonly choices: OpenChoice[],
		private readonly search?: OpenSearcher,
	) {
		super(app);
		this.setPlaceholder("Open Lam in…");
	}

	getSuggestions(query: string): OpenChoice[] {
		const wanted = query.trim().toLowerCase();
		if (wanted !== this.asked) {
			this.asked = wanted;
			this.refreshes = 0;
			this.clearTimer();
		}
		const own = this.choices.filter((choice) => choice.label.toLowerCase().includes(wanted));
		const found = this.search && wanted !== "" ? this.search(query) : { choices: [], pending: false };
		this.scheduleRefresh(found.pending);
		return [...own, ...found.choices];
	}

	renderSuggestion(choice: OpenChoice, el: HTMLElement): void {
		el.addClass("lam-open-choice");
		if (choice.emoji !== undefined && choice.emoji !== "") {
			el.createSpan({ cls: "lam-open-emoji", text: choice.emoji });
		} else if (choice.dot !== undefined && choice.dot !== "") {
			el.createSpan({ cls: "lam-open-dot" }).style.backgroundColor = choice.dot;
		} else {
			setIcon(el.createSpan({ cls: "lam-open-choice-icon" }), choice.icon);
		}
		el.createSpan({ cls: "lam-open-title", text: choice.label });
		if (choice.note !== undefined && choice.note !== "") {
			el.createSpan({ cls: "lam-open-note", text: choice.note });
		}
	}

	onChooseSuggestion(choice: OpenChoice): void {
		choice.open();
	}

	onClose(): void {
		this.clearTimer();
		super.onClose();
	}

	/** Ask the same query again a moment later, while more may still load. */
	private scheduleRefresh(pending: boolean): void {
		this.clearTimer();
		if (!pending || this.refreshes >= REFRESH_LIMIT) return;
		this.refreshes++;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			// A keystroke is what the modal listens to, so one is what it takes to
			// ask again — the field's own text is left exactly as it is.
			this.inputEl.dispatchEvent(new Event("input"));
		}, REFRESH_MS);
	}

	private clearTimer(): void {
		if (this.timer === null) return;
		window.clearTimeout(this.timer);
		this.timer = null;
	}
}
