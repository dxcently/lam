import { describe, expect, it } from "vitest";
import { eventNoteFrontmatter } from "./eventNote";
import { hasControlCharacters } from "./own";

/** What a note's body would be, were the frontmatter read as `---` fenced YAML. */
function frontmatterLines(note: string): string[] {
	const lines = note.split("\n");
	expect(lines[0]).toBe("---");
	const end = lines.indexOf("---", 1);
	expect(end).toBeGreaterThan(0);
	return lines.slice(1, end);
}

describe("the frontmatter of a note made from an event", () => {
	it("writes a plain UID as a quoted YAML string", () => {
		const note = eventNoteFrontmatter("abc@example.com", "2026-01-05");
		expect(note).toBe('---\nevent: "abc@example.com"\ndate: 2026-01-05\n---\n\n');
		// The block closes where it should, and nothing follows it.
		expect(frontmatterLines(note ?? "").length).toBe(2);
		expect(note?.endsWith("---\n\n")).toBe(true);
	});

	it("quotes a UID that would otherwise mean something in YAML", () => {
		for (const uid of ["a: b", "x #y", 'quote " and \' apostrophe', "- dash", "{}", "*star"]) {
			const note = eventNoteFrontmatter(uid, "2026-01-05");
			expect(note).not.toBeNull();
			// The value is one line, and it reads back as the UID itself.
			const [event, date] = frontmatterLines(note ?? "");
			expect(date).toBe("date: 2026-01-05");
			expect(event.startsWith("event: ")).toBe(true);
			expect(JSON.parse(event.slice("event: ".length))).toBe(uid);
		}
	});

	it("refuses a UID that could break out of the frontmatter", () => {
		const attack = 'uid\n---\n\n# Injected\n\n![x](https://evil.example/x.png)';
		expect(eventNoteFrontmatter(attack, "2026-01-05")).toBeNull();
		for (const uid of ["a\r\nb", "a\nb", "a\rb", "a\u0000b", "a\u001bb", "a\u007fb"]) {
			expect(hasControlCharacters(uid)).toBe(true);
			expect(eventNoteFrontmatter(uid, "2026-01-05")).toBeNull();
		}
		// A date that is not a plain day is no better than a UID that is not one.
		expect(eventNoteFrontmatter("abc@example.com", "2026-01-05\n---\n")).toBeNull();
		expect(hasControlCharacters("abc@example.com")).toBe(false);
	});
});
