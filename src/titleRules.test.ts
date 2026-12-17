import { describe, expect, it } from "vitest";
import { applyTitleRules, readTitleRules, ruleError } from "./titleRules";
import type { TitleRule } from "./types";

function rule(overrides: Partial<TitleRule> = {}): TitleRule {
	return { match: "", replace: "", calendar: "", ...overrides };
}

/** One rule, applied to a title of the calendar it names (none). */
function shown(title: string, ...rules: TitleRule[]): string {
	return applyTitleRules(title, "Calendar/Work.ics", rules);
}

describe("applyTitleRules", () => {
	it("replaces every occurrence of plain text, literally", () => {
		expect(shown("Standup Standup", rule({ match: "Standup", replace: "Sync" }))).toBe("Sync Sync");
		expect(shown("a.b a.b", rule({ match: "a.b", replace: "x" }))).toBe("x x");
		expect(shown("$1 and $&", rule({ match: "$1", replace: "x" }))).toBe("x and $&");
	});

	it("runs a pattern with capture groups, and $1 inserts one", () => {
		const renamed = rule({ match: "/^(\\w+) sync$/", replace: "$1 meeting" });
		expect(shown("Team sync", renamed)).toBe("Team meeting");
	});

	it("honours the i flag", () => {
		const renamed = rule({ match: "/standup/i", replace: "Sync" });
		expect(shown("Standup STANDUP", renamed)).toBe("Sync Sync");
	});

	it("finds every occurrence without the rule writing a g", () => {
		const renamed = rule({ match: "/a/", replace: "b" });
		expect(shown("banana", renamed)).toBe("bbnbnb");
	});

	it("strips Canvas's course code: Quiz 6 [ISM4220 100 19691]", () => {
		const canvas = rule({ match: "/\\s*\\[[A-Z]{3}\\d{4}[^\\]]*\\]$/", replace: "" });
		expect(shown("Quiz 6 [ISM4220 100 19691]", canvas)).toBe("Quiz 6");
		expect(shown("Essay [ISM4220 100 19692]", canvas)).toBe("Essay");
	});

	it("applies a scoped rule to its own calendar only", () => {
		const canvas = rule({ match: "/\\s*\\[[A-Z]{3}\\d{4}[^\\]]*\\]$/", replace: "", calendar: "Calendar/Work.ics" });
		expect(applyTitleRules("Quiz 6 [ISM4220 100 19691]", "Calendar/Work.ics", [canvas])).toBe("Quiz 6");
		expect(applyTitleRules("Quiz 6 [ISM4220 100 19691]", "Calendar/Personal.ics", [canvas])).toBe(
			"Quiz 6 [ISM4220 100 19691]",
		);
	});

	it("runs top to bottom: the second rule sees what the first wrote", () => {
		const rules = [
			rule({ match: "Lecture:", replace: "Class —" }),
			rule({ match: "/ — /", replace: " " }),
		];
		expect(shown("Lecture: Algebra", ...rules)).toBe("Class Algebra");
		// The other order leaves the dash, because rule two ran first.
		expect(shown("Lecture: Algebra", rules[1]!, rules[0]!)).toBe("Class — Algebra");
	});

	it("skips an invalid pattern, and reports it", () => {
		const broken = rule({ match: "/([a-z/", replace: "x" });
		expect(shown("Keep me", broken)).toBe("Keep me");
		expect(ruleError(broken)).not.toBe("");
	});

	it("skips a pattern that matches the empty string, and reports it", () => {
		const everywhere = rule({ match: "/x*/", replace: "-" });
		expect(shown("abc", everywhere)).toBe("abc");
		expect(ruleError(everywhere)).not.toBe("");
	});

	it("keeps the original title when the rules rewrite it to nothing", () => {
		expect(shown("Standup", rule({ match: "/^.*$/", replace: "   " }))).toBe("Standup");
		expect(shown("Standup", rule({ match: "Standup", replace: "" }))).toBe("Standup");
	});

	it("collapses the whitespace the rules leave, and trims it", () => {
		expect(shown("Quiz 6 [ISM4220]", rule({ match: "/\\[.*\\]/", replace: "" }))).toBe("Quiz 6");
		expect(shown("A  B", rule({ match: "A", replace: "1  2" }))).toBe("1 2 B");
		expect(shown("A", rule({ match: "A", replace: "  done  " }))).toBe("done");
	});

	it("leaves a title alone when there are no rules", () => {
		expect(shown("Quiz 6 [ISM4220 19691]")).toBe("Quiz 6 [ISM4220 19691]");
	});

	it("skips a rule with an empty match", () => {
		expect(shown("Standup", rule({ match: "", replace: "Sync" }))).toBe("Standup");
	});
});

describe("ruleError", () => {
	it("says nothing about a usable rule, or a blank one", () => {
		expect(ruleError(rule({ match: "Standup", replace: "Sync" }))).toBe("");
		expect(ruleError(rule({ match: "/quiz \\d/i", replace: "Quiz" }))).toBe("");
		expect(ruleError(rule())).toBe("");
	});

	it("refuses a pattern over 200 characters", () => {
		const long = `/${"a".repeat(199)}/`;
		expect(ruleError(rule({ match: long }))).not.toBe("");
	});

	it("ignores a flag it does not run with rather than refusing the rule", () => {
		expect(ruleError(rule({ match: "/quiz/y", replace: "Test" }))).toBe("");
		expect(shown("QUIZ", rule({ match: "/quiz/iu", replace: "Test" }))).toBe("Test");
	});
});

describe("readTitleRules", () => {
	it("is no rules for anything that is not a list", () => {
		expect(readTitleRules(undefined)).toEqual([]);
		expect(readTitleRules(null)).toEqual([]);
		expect(readTitleRules("x")).toEqual([]);
		expect(readTitleRules({ match: "x" })).toEqual([]);
	});

	it("normalises every entry to strings, dropping what is not an entry", () => {
		expect(
			readTitleRules([{ match: "Quiz", replace: "Test", calendar: "" }, { match: 7 }, null, "x"]),
		).toEqual([
			{ match: "Quiz", replace: "Test", calendar: "" },
			{ match: "", replace: "", calendar: "" },
		]);
	});
});
