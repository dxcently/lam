import { describe, expect, it } from "vitest";
import { descriptionMarkdown, stripEmbeds, unescapeIcalText } from "./description";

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

describe("stripEmbeds", () => {
	it("removes an internal embed whole", () => {
		expect(stripEmbeds("![[a picture.png]]")).toBe("");
		expect(stripEmbeds("before ![[note#heading]] after")).toBe("before  after");
	});

	it("removes a Markdown image, remote or not", () => {
		expect(stripEmbeds("![alt text](https://example.com/a.png)")).toBe("");
		expect(stripEmbeds("x ![a](b.png) y")).toBe("x  y");
	});

	it("keeps internal and external LINKS: they are for clicking", () => {
		expect(stripEmbeds("see [[Some note]]")).toBe("see [[Some note]]");
		expect(stripEmbeds("see [the docs](https://example.com/docs)")).toBe("see [the docs](https://example.com/docs)");
	});
});

describe("descriptionMarkdown", () => {
	it("unescapes, strips embeds and trims", () => {
		expect(descriptionMarkdown("  Line one\\nLine two ![[a.png]]\n")).toBe("Line one\nLine two");
	});

	it("leaves ordinary Markdown untouched", () => {
		const text = "Agenda:\n\n- **one** thing\n- *another* one\n\nSee [[Notes]] or [docs](https://x.example).";
		expect(descriptionMarkdown(text)).toBe(text);
	});

	it("an empty or embed-only description comes back empty", () => {
		expect(descriptionMarkdown("   ")).toBe("");
		expect(descriptionMarkdown("![[a.png]]")).toBe("");
	});
});
