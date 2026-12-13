/** Where a row's source goes: the title's line, or its own line under it. */
export type SourcePlacement = "inline" | "below";

export const SOURCE_INLINE_COLUMNS = 10;

export const TITLE_MIN_SHARE = 0.6;

export function sourceText(name: string, label = ""): string {
	const left = name.trim();
	const right = label.trim();
	if (left === "") return right;
	if (right === "") return left;
	return `${left} · ${right}`;
}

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

export function sourcePlacement(text: string, rowColumns = 0): SourcePlacement {
	const columns = sourceColumns(text);
	if (columns === 0) return "inline";
	if (columns > SOURCE_INLINE_COLUMNS) return "below";
	if (rowColumns > 0 && rowColumns - columns < TITLE_MIN_SHARE * rowColumns) return "below";
	return "inline";
}
