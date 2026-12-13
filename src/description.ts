/**
 * An event's DESCRIPTION, turned into something safe to render as Markdown
 * (0.6.20).
 *
 * The details popup rendered the description as PLAIN TEXT until 0.6.20 — a
 * `-webkit-line-clamp` box of pre-wrapped text — so a description that was written
 * as Markdown (which is what a calendar full of links and bullet lists holds)
 * showed its asterisks and its brackets. The popup renders it through Obsidian's
 * own `MarkdownRenderer` now, and this module is everything that has to happen
 * BEFORE the text gets there, kept pure so it can be tested without a DOM.
 *
 * Three things, in this order:
 *
 *  1. **iCalendar escapes are undone.** A description is one iCalendar TEXT
 *     value: `\n` is a line break, `\,` and `\;` are a comma and a semicolon, `\\`
 *     is a backslash. ical.js already unescapes what it reads, so for a file Lam
 *     parsed this is a no-op; it is here because a value that reached Lam some
 *     other way (a cached occurrence, a hand-edited body) must not render its
 *     escapes, and because a real line break is what makes Markdown see one line
 *     per line.
 *  2. **Embed syntax is stripped.** `![[note]]` and `![alt](url)` would be turned
 *     into an `.internal-embed` or an `<img>` — something that FETCHES, either a
 *     file or the network. A description comes from a calendar the user does not
 *     control, so nothing embedded in it is worth a request. The popup deletes
 *     whatever slips through anyway (raw HTML in the text, a renderer that found
 *     another way), because defence in depth is cheap here; stripping the syntax
 *     first is what keeps the request from ever being made.
 *  3. Nothing else: a [[note]] link and a [text](url) link are NOT embeds. They
 *     are what the user is meant to be able to click.
 *
 * Pure: no DOM, no Obsidian, no ical.js — just strings.
 */

/** The iCalendar escapes, and what each one stands for. */
const ICS_ESCAPES: Record<string, string> = {
	"\\": "\\",
	",": ",",
	";": ";",
	n: "\n",
	N: "\n",
};

/**
 * Undo iCalendar TEXT escapes: `\n` / `\N` become a real line break, `\,` `\;` and
 * `\\` the character they escape. An escape Lam does not know (`\x`) is left
 * exactly as it is — it is the user's text, not something to guess at.
 */
export function unescapeIcalText(text: string): string {
	return text.replace(/\\([\\,;nN])/g, (_match, character: string) => ICS_ESCAPES[character] ?? character);
}

/**
 * Embed syntax removed whole: `![[a note]]` (an internal embed) and
 * `![alt](url)` (an image, whether the URL is a file or the network). Nothing is
 * fetched for either once the syntax is gone. A plain `[[note]]` or `[text](url)`
 * is left alone — those are links to click, not resources to load.
 *
 * The wikilink form is matched first: `![[a]]` would otherwise be read as the
 * Markdown form's `![` with a title of `[a]`.
 */
const EMBED_SYNTAX = /!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g;

export function stripEmbeds(text: string): string {
	return text.replace(EMBED_SYNTAX, "");
}

/**
 * What the popup hands to `MarkdownRenderer`: the description unescaped, with
 * every embed taken out. Trimmed, so an empty description draws no empty block.
 */
export function descriptionMarkdown(text: string): string {
	return stripEmbeds(unescapeIcalText(text)).trim();
}
