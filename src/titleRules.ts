/** Title rules: user-defined find-and-replace for how event titles are shown.
 *  Display only — a calendar file, a server and a published copy keep their own title. */

import type { TitleRule } from "./types";

/** A pattern longer than this is refused rather than run against every event. */
const MAX_PATTERN_LENGTH = 200;

/** The flags a rule may write; `g` is added to them whatever the rule says. */
const ALLOWED_FLAGS = "imsu";

/** The `/pattern/flags` form of a match, or null when it is plain text. */
function regexForm(match: string): { body: string; flags: string } | null {
	if (!match.startsWith("/")) return null;
	const end = match.lastIndexOf("/");
	if (end <= 0) return null;
	return { body: match.slice(1, end), flags: match.slice(end + 1) };
}

/** The flags a rule runs with: its own allowed ones, then the `g` every rule gets. */
function flagsOf(flags: string): string {
	const out = ["g"];
	for (const flag of flags) if (ALLOWED_FLAGS.includes(flag) && !out.includes(flag)) out.push(flag);
	return out.join("");
}

/** One rule compiled, the reason it cannot run, or null for plain text to split on. */
function compile(rule: TitleRule): { regex: RegExp } | { error: string } | null {
	if (rule.match === "") return null;
	const form = regexForm(rule.match);
	if (form === null) return null;
	if (rule.match.length > MAX_PATTERN_LENGTH) {
		return { error: `A pattern over ${MAX_PATTERN_LENGTH} characters is skipped.` };
	}
	let regex: RegExp;
	try {
		regex = new RegExp(form.body, flagsOf(form.flags));
	} catch {
		return { error: "Not a valid pattern." };
	}
	// A pattern that matches nothing at all would put its text everywhere.
	if (regex.test("")) return { error: "A pattern that matches an empty string is skipped." };
	return { regex };
}

/** Why a rule will not run, for the settings row; "" when it runs or is still blank. */
export function ruleError(rule: TitleRule): string {
	const compiled = compile(rule);
	return compiled !== null && "error" in compiled ? compiled.error : "";
}

export function applyTitleRules(title: string, calendarKey: string, rules: readonly TitleRule[]): string {
	let text = title;
	for (const rule of rules) {
		// A rule with no calendar is for all of them; a scoped one only for its own.
		if (rule.calendar !== "" && rule.calendar !== calendarKey) continue;
		const compiled = compile(rule);
		if (compiled === null) {
			// Plain text is replaced literally, every occurrence, in both directions.
			if (rule.match !== "") text = text.split(rule.match).join(rule.replace);
			continue;
		}
		if (!("regex" in compiled)) continue;
		text = text.replace(compiled.regex, rule.replace);
	}
	// The spacing the rules leave is theirs to leave: runs of it are one space, and
	// none survives at either end. A title rewritten to nothing keeps what it had.
	const collapsed = text === title ? title : text.replace(/\s+/gu, " ").trim();
	return collapsed === "" ? title : collapsed;
}

/** A stored `titleRules` value as rules: a missing one is none, and everything is text. */
export function readTitleRules(raw: unknown): TitleRule[] {
	if (!Array.isArray(raw)) return [];
	const out: TitleRule[] = [];
	for (const value of raw) {
		if (!value || typeof value !== "object" || Array.isArray(value)) continue;
		const entry = value as Partial<TitleRule>;
		out.push({
			match: typeof entry.match === "string" ? entry.match : "",
			replace: typeof entry.replace === "string" ? entry.replace : "",
			calendar: typeof entry.calendar === "string" ? entry.calendar : "",
		});
	}
	return out;
}
