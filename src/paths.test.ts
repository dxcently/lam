import { describe, expect, it } from "vitest";
import { addExcludedFolder, hasFolder, rankPaths, removeExcludedFolder } from "./paths";

/** A stand-in for Obsidian's fuzzy matcher: every query letter, in order. */
function fuzzy(query: string) {
	const needle = query.toLowerCase();
	return (text: string) => {
		const haystack = text.toLowerCase();
		let at = 0;
		let score = 0;
		for (const char of needle) {
			const found = haystack.indexOf(char, at);
			if (found === -1) return null;
			// Consecutive characters and earlier matches score higher, like the real thing.
			score += found === at ? 3 : 1;
			at = found + 1;
		}
		return { score };
	};
}

describe("rankPaths", () => {
	const paths = [
		"02 ◇ BALTHASAR/Calendar/Personal.ics",
		"02 ◇ BALTHASAR/Calendar/lam/2026-01-12.ics",
		"03 Resources/Templates",
		"Archive",
	];

	it("shows every path for an empty or blank query", () => {
		expect(rankPaths(paths, "", fuzzy(""))).toEqual(paths);
		expect(rankPaths(paths, "   ", fuzzy(""))).toEqual(paths);
	});

	it("matches a query scattered across the whole path, not just a prefix", () => {
		expect(rankPaths(paths, "clap", fuzzy("clap"))).toEqual(["02 ◇ BALTHASAR/Calendar/Personal.ics"]);
		expect(rankPaths(paths, "balt/pers", fuzzy("balt/pers"))).toEqual([
			"02 ◇ BALTHASAR/Calendar/Personal.ics",
		]);
	});

	it("puts the best score first and breaks ties by path", () => {
		const ranked = rankPaths(["b/Archive", "Archive", "a/Archive"], "archive", fuzzy("archive"));
		expect(ranked[0]).toBe("Archive");
		expect(ranked.slice(1)).toEqual(["a/Archive", "b/Archive"]);
	});

	it("drops what does not match at all", () => {
		expect(rankPaths(paths, "zzz", fuzzy("zzz"))).toEqual([]);
	});

	it("does not mutate the list it was given", () => {
		const list = ["a", "b"];
		rankPaths(list, "", fuzzy("")).push("c");
		expect(list).toEqual(["a", "b"]);
	});
});

describe("hasFolder", () => {
	const vault = ["Archive", "03 Resources", "03 Resources/Lam"];

	it("finds a folder the vault has", () => {
		expect(hasFolder(vault, "Archive")).toBe(true);
		expect(hasFolder(vault, "03 Resources/Lam")).toBe(true);
	});

	it("is false for a folder that is gone", () => {
		expect(hasFolder(vault, "Archive/2019")).toBe(false);
		expect(hasFolder(vault, "Archive/Lam")).toBe(false);
	});

	it("counts the vault root, which Lam stores as an empty path", () => {
		expect(hasFolder(vault, "")).toBe(true);
		expect(hasFolder(vault, "/")).toBe(true);
	});

	it("ignores the slashes around a stored path", () => {
		expect(hasFolder(vault, "/Archive/")).toBe(true);
	});
});

describe("addExcludedFolder", () => {
	it("appends a folder, normalised", () => {
		expect(addExcludedFolder([], "/templates/")).toEqual(["templates"]);
		expect(addExcludedFolder(["templates"], "  archive/old  ")).toEqual(["templates", "archive/old"]);
	});

	it("keeps one entry per folder, however the path is written", () => {
		expect(addExcludedFolder(["templates"], "templates")).toEqual(["templates"]);
		expect(addExcludedFolder(["/templates/"], "templates")).toEqual(["/templates/"]);
	});

	it("ignores a blank path, so the vault root is never excluded", () => {
		expect(addExcludedFolder(["templates"], "")).toEqual(["templates"]);
		expect(addExcludedFolder(["templates"], " / ")).toEqual(["templates"]);
	});

	it("returns a new list rather than editing the old one", () => {
		const list = ["templates"];
		const next = addExcludedFolder(list, "archive");
		expect(next).not.toBe(list);
		expect(list).toEqual(["templates"]);
	});
});

describe("removeExcludedFolder", () => {
	it("drops the named folder", () => {
		expect(removeExcludedFolder(["templates", "archive"], "templates")).toEqual(["archive"]);
	});

	it("matches every stored spelling of the path", () => {
		expect(removeExcludedFolder(["/templates/", "archive"], "templates")).toEqual(["archive"]);
	});

	it("leaves the list alone when the folder is not in it", () => {
		expect(removeExcludedFolder(["templates"], "archive")).toEqual(["templates"]);
	});
});
