/** Event descriptions: iCalendar unescaping, and Lam's own tiny Markdown parser. */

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

/** One piece of inline content. Only these kinds ever reach the DOM. */
export type InlineNode =
	| { kind: "text"; text: string }
	| { kind: "break" }
	| { kind: "bold"; children: InlineNode[] }
	| { kind: "italic"; children: InlineNode[] }
	/** Inline code: monospace TEXT, never interpreted. */
	| { kind: "code"; text: string }
	/** `[label](url)` or a bare URL — `http:`, `https:` or `mailto:` only. */
	| { kind: "link"; label: InlineNode[]; url: string }
	/** `[[note]]` / `[[note|label]]`. */
	| { kind: "wikilink"; target: string; label: InlineNode[] };

export type BlockNode =
	| { kind: "paragraph"; children: InlineNode[] }
	| { kind: "list"; ordered: boolean; items: InlineNode[][] };

export interface Description {
	blocks: BlockNode[];
}

/** The only schemes that become a link; anything else stays plain text. */
const SAFE_URL = /^(?:https?:|mailto:)/i;

export function isSafeUrl(url: string): boolean {
	return SAFE_URL.test(url.trim());
}

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,9}[.)]\s+(.*)$/;
const BARE_URL = /^https?:\/\/[^\s<>"]+/i;

/** The index of the bracket closing the one `start` opens, or -1. */
function closing(s: string, start: number, open: string, close: string): number {
	let depth = 0;
	for (let i = start; i < s.length; i++) {
		const character = s[i];
		if (character === open) depth++;
		else if (character === close) {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

/** Where an image or embed starting at `i` ends: it is literal text, all of it. */
function embedEnd(s: string, i: number): number {
	const close = closing(s, i + 1, "[", "]");
	if (close < 0) return i + 1;
	let end = close + 1;
	const next = s[end];
	if (next === "(" || next === "[") {
		const inner = closing(s, end, next, next === "(" ? ")" : "]");
		if (inner > 0) end = inner + 1;
	}
	return end;
}

function parseInline(s: string): InlineNode[] {
	const out: InlineNode[] = [];
	let text = "";
	const flush = (): void => {
		if (text !== "") out.push({ kind: "text", text });
		text = "";
	};
	const push = (node: InlineNode): void => {
		flush();
		out.push(node);
	};

	let i = 0;
	while (i < s.length) {
		const rest = s.slice(i);

		// An image, an embed or a reference definition is never a link: literal.
		if (rest.startsWith("![")) {
			const end = embedEnd(s, i);
			text += s.slice(i, end);
			i = end;
			continue;
		}

		if (rest.startsWith("[[")) {
			const close = closing(s, i, "[", "]");
			if (close > i + 2) {
				const inner = s.slice(i + 2, close - 1);
				const bar = inner.indexOf("|");
				const target = (bar < 0 ? inner : inner.slice(0, bar)).trim();
				const label = bar < 0 ? target : inner.slice(bar + 1).trim();
				if (target !== "") {
					push({ kind: "wikilink", target, label: [{ kind: "text", text: label }] });
					i = close + 1;
					continue;
				}
			}
		}

		if (rest[0] === "[") {
			const close = closing(s, i, "[", "]");
			if (close > i && s[close + 1] === "(") {
				const end = closing(s, close + 1, "(", ")");
				if (end > close) {
					const url = s.slice(close + 2, end).trim();
					const label = s.slice(i + 1, close);
					if (isSafeUrl(url)) {
						push({ kind: "link", label: parseInline(label), url });
						i = end + 1;
						continue;
					}
				}
			}
		}

		const bare = BARE_URL.exec(rest);
		if (bare) {
			const url = bare[0].replace(/[.,;:!?]+$/, "");
			push({ kind: "link", label: [{ kind: "text", text: url }], url });
			i += url.length;
			continue;
		}

		const bold = rest.startsWith("**") ? "**" : rest.startsWith("__") ? "__" : "";
		if (bold !== "") {
			const close = s.indexOf(bold, i + 2);
			if (close > i + 2) {
				push({ kind: "bold", children: parseInline(s.slice(i + 2, close)) });
				i = close + 2;
				continue;
			}
		}

		if (rest[0] === "*" || rest[0] === "_") {
			const mark = rest[0];
			const afterWord = i > 0 && /[A-Za-z0-9]/.test(s[i - 1]);
			const close = s.indexOf(mark, i + 1);
			if (!afterWord && close > i + 1) {
				push({ kind: "italic", children: parseInline(s.slice(i + 1, close)) });
				i = close + 1;
				continue;
			}
		}

		if (rest[0] === "`") {
			const close = s.indexOf("`", i + 1);
			if (close > i + 1) {
				push({ kind: "code", text: s.slice(i + 1, close) });
				i = close + 1;
				continue;
			}
		}

		text += s[i];
		i++;
	}
	flush();
	return out;
}

/** Parse already-unescaped description text. Everything unrecognised stays literal. */
export function parseDescription(text: string): Description {
	const blocks: BlockNode[] = [];
	let paragraph: InlineNode[] = [];
	let list: { kind: "list"; ordered: boolean; items: InlineNode[][] } | null = null;

	const flushParagraph = (): void => {
		if (paragraph.length > 0) blocks.push({ kind: "paragraph", children: paragraph });
		paragraph = [];
	};
	const flushList = (): void => {
		if (list !== null) blocks.push(list);
		list = null;
	};

	for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
		if (line.trim() === "") {
			flushParagraph();
			flushList();
			continue;
		}
		const numbered = NUMBERED.exec(line);
		const item = numbered ?? BULLET.exec(line);
		if (item !== null) {
			const ordered = numbered !== null;
			if (list === null || list.ordered !== ordered) {
				flushParagraph();
				flushList();
				list = { kind: "list", ordered, items: [] };
			}
			list.items.push(parseInline(item[1]));
			continue;
		}
		flushList();
		if (paragraph.length > 0) paragraph.push({ kind: "break" });
		paragraph.push(...parseInline(line));
	}
	flushParagraph();
	flushList();
	return { blocks };
}

/** The whole description as the modal shows it: unescaped, then parsed. */
export function descriptionDoc(icalText: string): Description {
	return parseDescription(unescapeIcalText(icalText));
}
