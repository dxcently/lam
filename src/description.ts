/** The iCalendar escapes, and what each one stands for. */
const ICS_ESCAPES: Record<string, string> = {
	"\\": "\\",
	",": ",",
	";": ";",
	n: "\n",
	N: "\n",
};

export function unescapeIcalText(text: string): string {
	return text.replace(/\\([\\,;nN])/g, (_match, character: string) => ICS_ESCAPES[character] ?? character);
}

const EMBED_SYNTAX = /!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g;

// Embeds go before MarkdownRenderer sees them: an embed would pull vault content (a
// note, a remote image) into a popup that only meant to show a description.
export function stripEmbeds(text: string): string {
	return text.replace(EMBED_SYNTAX, "");
}

export function descriptionMarkdown(text: string): string {
	return stripEmbeds(unescapeIcalText(text)).trim();
}
