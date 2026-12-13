import { describe, expect, it } from "vitest";
import { isSafeUrl, parseDescription, unescapeIcalText, type BlockNode, type InlineNode } from "./description";

/** Every inline node in a document, flattened, so a test can say "no link here". */
function inlines(blocks: readonly BlockNode[]): InlineNode[] {
	const out: InlineNode[] = [];
	const walk = (nodes: readonly InlineNode[]): void => {
		for (const node of nodes) {
			out.push(node);
			if (node.kind === "bold" || node.kind === "italic") walk(node.children);
			else if (node.kind === "link" || node.kind === "wikilink") walk(node.label);
		}
	};
	for (const block of blocks) {
		if (block.kind === "paragraph") walk(block.children);
		else for (const item of block.items) walk(item);
	}
	return out;
}

/** The words a reader sees: every literal text and code span, in order. */
function flatText(blocks: readonly BlockNode[]): string {
	return inlines(blocks)
		.map((node) => (node.kind === "text" || node.kind === "code" ? node.text : ""))
		.join("");
}

describe("unescapeIcalText", () => {
	it("turns the iCalendar line break into a real one", () => {
		expect(unescapeIcalText("Line one\\nLine two")).toBe("Line one\nLine two");
		expect(unescapeIcalText("Line one\\NLine two")).toBe("Line one\nLine two");
	});

	it("undoes the escaped punctuation", () => {
		expect(unescapeIcalText("Doe\\, Jane\\; 09:00")).toBe("Doe, Jane; 09:00");
		expect(unescapeIcalText("a\\\\b")).toBe("a\\b");
	});

	it("leaves an escape it does not know alone", () => {
		expect(unescapeIcalText("C:\\x")).toBe("C:\\x");
	});

	it("leaves plain text exactly as it is", () => {
		expect(unescapeIcalText("Staff meeting, room 4; bring the deck")).toBe("Staff meeting, room 4; bring the deck");
	});
});

describe("the description parser", () => {
	it("keeps plain text as one paragraph, line breaks and all", () => {
		const doc = parseDescription("Line one\nLine two");
		expect(doc.blocks).toEqual([
			{
				kind: "paragraph",
				children: [
					{ kind: "text", text: "Line one" },
					{ kind: "break" },
					{ kind: "text", text: "Line two" },
				],
			},
		]);
	});

	it("splits paragraphs on a blank line", () => {
		const doc = parseDescription("One\n\nTwo");
		expect(doc.blocks).toHaveLength(2);
		expect(doc.blocks[1]).toEqual({ kind: "paragraph", children: [{ kind: "text", text: "Two" }] });
	});

	it("reads bold and italic", () => {
		expect(parseDescription("**bold** and *italic*").blocks[0]).toEqual({
			kind: "paragraph",
			children: [
				{ kind: "bold", children: [{ kind: "text", text: "bold" }] },
				{ kind: "text", text: " and " },
				{ kind: "italic", children: [{ kind: "text", text: "italic" }] },
			],
		});
		expect(inlines(parseDescription("__bold__ _it_").blocks)[0]).toEqual({
			kind: "bold",
			children: [{ kind: "text", text: "bold" }],
		});
	});

	it("reads unordered and ordered lists, and keeps the kind apart", () => {
		const unordered = parseDescription("- one\n* two\n+ three");
		expect(unordered.blocks).toHaveLength(1);
		expect(unordered.blocks[0].kind).toBe("list");
		expect(unordered.blocks[0]).toMatchObject({ kind: "list", ordered: false });
		expect((unordered.blocks[0] as { items: InlineNode[][] }).items).toHaveLength(3);

		const ordered = parseDescription("1. one\n2. two");
		expect(ordered.blocks[0]).toMatchObject({ kind: "list", ordered: true });
	});

	it("renders inline code as monospace text, never as markup", () => {
		expect(parseDescription("see `**x**`").blocks[0]).toEqual({
			kind: "paragraph",
			children: [
				{ kind: "text", text: "see " },
				{ kind: "code", text: "**x**" },
			],
		});
	});

	it("reads an external link and a bare URL", () => {
		expect(parseDescription("[docs](https://x.example/a)").blocks[0]).toEqual({
			kind: "paragraph",
			children: [{ kind: "link", label: [{ kind: "text", text: "docs" }], url: "https://x.example/a" }],
		});
		expect(parseDescription("go to http://x.example/b now").blocks[0]).toEqual({
			kind: "paragraph",
			children: [
				{ kind: "text", text: "go to " },
				{ kind: "link", label: [{ kind: "text", text: "http://x.example/b" }], url: "http://x.example/b" },
				{ kind: "text", text: " now" },
			],
		});
	});

	it("reads internal links, with and without a label", () => {
		expect(parseDescription("[[Notes]]").blocks[0]).toEqual({
			kind: "paragraph",
			children: [{ kind: "wikilink", target: "Notes", label: [{ kind: "text", text: "Notes" }] }],
		});
		expect(parseDescription("[[Notes|the notes]]").blocks[0]).toEqual({
			kind: "paragraph",
			children: [{ kind: "wikilink", target: "Notes", label: [{ kind: "text", text: "the notes" }] }],
		});
	});

	it("leaves raw HTML as text, never as markup", () => {
		for (const source of ["<img src=x onerror=alert(1)>", "<script>alert(1)</script>"]) {
			const doc = parseDescription(source);
			expect(inlines(doc.blocks).every((node) => node.kind === "text")).toBe(true);
			expect(flatText(doc.blocks)).toBe(source);
		}
	});

	it("makes no link of an image, an embed or a reference image", () => {
		for (const source of ["![a](http://x/y.png)", "![a[b]c](http://x)", "![a][ref]", "![[note]]"]) {
			const doc = parseDescription(source);
			expect(inlines(doc.blocks).some((node) => node.kind === "link" || node.kind === "wikilink")).toBe(false);
			expect(flatText(doc.blocks)).toBe(source);
		}
	});

	it("keeps a fenced block literal, dataviewjs included", () => {
		const source = "```dataviewjs\ndv.list()\n```";
		const doc = parseDescription(source);
		expect(inlines(doc.blocks).every((node) => node.kind === "text" || node.kind === "break")).toBe(true);
		expect(flatText(doc.blocks)).toContain("dataviewjs");
		expect(flatText(doc.blocks)).toContain("dv.list()");
	});

	it("keeps heading markers and tables literal", () => {
		expect(flatText(parseDescription("# Heading").blocks)).toBe("# Heading");
		expect(flatText(parseDescription("| a | b |").blocks)).toBe("| a | b |");
	});

	it("refuses a link whose scheme is not http, https or mailto", () => {
		for (const url of ["javascript:alert(1)", "obsidian://open?x", "file:///etc/passwd"]) {
			const doc = parseDescription(`[x](${url})`);
			expect(inlines(doc.blocks).some((node) => node.kind === "link")).toBe(false);
			expect(flatText(doc.blocks)).toBe(`[x](${url})`);
		}
		expect(parseDescription("[me](mailto:a@b.example)").blocks[0]).toMatchObject({
			children: [{ kind: "link", url: "mailto:a@b.example" }],
		});
	});

	it("knows which URL schemes it may link to", () => {
		expect(isSafeUrl("https://x.example")).toBe(true);
		expect(isSafeUrl("http://x.example")).toBe(true);
		expect(isSafeUrl("MAILTO:a@b.example")).toBe(true);
		expect(isSafeUrl("javascript:alert(1)")).toBe(false);
		expect(isSafeUrl("data:text/html,x")).toBe(false);
		expect(isSafeUrl("obsidian://open")).toBe(false);
		expect(isSafeUrl("file:///etc/passwd")).toBe(false);
	});

	it("leaves an empty or whitespace-only description with no blocks", () => {
		expect(parseDescription("").blocks).toEqual([]);
		expect(parseDescription("  \n\n ").blocks).toEqual([]);
	});
});
