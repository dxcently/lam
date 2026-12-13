/**
 * The one layout rule a list row's SOURCE follows (0.6.11).
 *
 * Every list surface — the sidebar's day agenda and its Upcoming list, the
 * panel's day list and Agenda view, the High priority section and every
 * ```lam``` block — is drawn by the two row renderers in `view.ts`, and both ask
 * this module where the source goes:
 *
 *   inline   on the title's line, at its right   — only a SHORT source
 *   below    its own line, under the title       — anything longer, in full
 *
 * The "source" is an event's calendar name, or a task's note name plus — for a
 * task — ` · ` and its "when" label, which rides along with the name. The TITLE
 * has priority for the first line: the source may never take so much of the row
 * that the title is squeezed under `TITLE_MIN_SHARE` of it, and a name that does
 * not fit in full is never ellipsised — it moves down and wraps instead.
 *
 * Pure: no DOM, no Obsidian, so the rule is directly testable.
 *
 * A row is not measured while it is being built, so the decision is taken from
 * the TEXT. The width half of the rule is expressed twice, on purpose:
 *
 *   - here, when a caller knows the row's width in columns (`rowColumns`);
 *   - in CSS (`styles.css`), which is where every list actually gets it — the
 *     inline source column is `fit-content(40%)`, so the title always keeps 60%
 *     of the row, and a container query drops even a short name below once the
 *     list itself is very narrow.
 */

/** Where a row's source goes: the title's line, or its own line under it. */
export type SourcePlacement = "inline" | "below";

/**
 * The widest source that may still sit on the title's line: 10 columns of text.
 * Beyond that it is a name the reader has to READ, not a stamp on the line, and
 * it gets the line to itself.
 */
export const SOURCE_INLINE_COLUMNS = 10;

/**
 * The share of a row's width the title keeps on its first line, whatever the
 * source says: a source may shorten the title to 60% of the row, never further.
 */
export const TITLE_MIN_SHARE = 0.6;

/**
 * The row's source as one string: `name`, and ` · ` and the "when" label when
 * there is one — the exact text the two spans in the row add up to, so the
 * placement rule and the drawing can never disagree about what is being placed.
 */
export function sourceText(name: string, label = ""): string {
	const left = name.trim();
	const right = label.trim();
	if (left === "") return right;
	if (right === "") return left;
	return `${left} · ${right}`;
}

/**
 * The source's width in COLUMNS of text — the unit `SOURCE_INLINE_COLUMNS` is
 * counted in. One per character, except a full-width one (CJK, Hangul, Kana, a
 * fullwidth form, an emoji), which is two: "家庭日历" is four characters but eight
 * columns, and it is the WIDTH that decides whether a line still has room.
 */
export function sourceColumns(text: string): number {
	let columns = 0;
	for (const character of text.trim().replace(/\s+/g, " ")) {
		const code = character.codePointAt(0) ?? 0;
		columns += isFullWidth(code) ? 2 : 1;
	}
	return columns;
}

/** A code point that renders about twice as wide as a Latin letter. */
function isFullWidth(code: number): boolean {
	return (
		(code >= 0x1100 && code <= 0x115f) || // Hangul Jamo
		(code >= 0x2e80 && code <= 0x303e) || // CJK radicals, Kangxi, CJK punctuation
		(code >= 0x3041 && code <= 0x33ff) || // Hiragana, Katakana, CJK compatibility
		(code >= 0x3400 && code <= 0x4dbf) || // CJK extension A
		(code >= 0x4e00 && code <= 0x9fff) || // CJK unified ideographs
		(code >= 0xa000 && code <= 0xa4cf) || // Yi
		(code >= 0xac00 && code <= 0xd7a3) || // Hangul syllables
		(code >= 0xf900 && code <= 0xfaff) || // CJK compatibility ideographs
		(code >= 0xfe30 && code <= 0xfe6f) || // CJK compatibility forms
		(code >= 0xff00 && code <= 0xff60) || // Fullwidth forms
		(code >= 0xffe0 && code <= 0xffe6) || // Fullwidth signs
		(code >= 0x1f300 && code <= 0x1f9ff) || // emoji
		(code >= 0x20000 && code <= 0x3fffd) // CJK extensions B and beyond
	);
}

/**
 * `inline` when the source may share the title's line, `below` when it takes its
 * own line under the title.
 *
 * Short — at most `SOURCE_INLINE_COLUMNS` columns of rendered text, name and
 * "when" label together — is what earns the title's line. Then, if the caller
 * knows how wide the row is, the source must also leave the title at least
 * `TITLE_MIN_SHARE` of it; without a width (`rowColumns = 0`, what a renderer
 * sees before the row is laid out) the text decides alone and CSS enforces the
 * title's share. An empty source is always `inline`: there is nothing to place.
 *
 * A multi-word name is not special: `Personal` (8) stays on the title's line,
 * `Work Calendar` (13) goes below, and so does a task whose name is short but
 * whose label is not — `Notes · Due today` is the source, all 17 columns of it.
 */
export function sourcePlacement(text: string, rowColumns = 0): SourcePlacement {
	const columns = sourceColumns(text);
	if (columns === 0) return "inline";
	if (columns > SOURCE_INLINE_COLUMNS) return "below";
	if (rowColumns > 0 && rowColumns - columns < TITLE_MIN_SHARE * rowColumns) return "below";
	return "inline";
}
