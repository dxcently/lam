import { describe, expect, it } from "vitest";
import { addExcludedFolder, hasFolder, isExcludedPath, rankPaths, removeExcludedFolder } from "./paths";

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
		"Calendars/Personal.ics",
		"Calendars/lam/2026-01-12.ics",
		"03 Resources/Templates",
		"Archive",
	];

	it("shows every path for an empty or blank query", () => {
		expect(rankPaths(paths, "", fuzzy(""))).toEqual(paths);
		expect(rankPaths(paths, "   ", fuzzy(""))).toEqual(paths);
	});

	it("matches a query scattered across the whole path, not just a prefix", () => {
		expect(rankPaths(paths, "clap", fuzzy("clap"))).toEqual(["Calendars/Personal.ics"]);
		expect(rankPaths(paths, "cal/pers", fuzzy("cal/pers"))).toEqual([
			"Calendars/Personal.ics",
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

describe("isExcludedPath (0.6.31)", () => {
	const list = ["Archive", "03 Resources/Lam", "Notes/Todo.md"];

	it("excludes every note inside an excluded folder, nested ones too", () => {
		expect(isExcludedPath("Archive/2019/old.md", list)).toBe(true);
		expect(isExcludedPath("Archive/old.md", list)).toBe(true);
		expect(isExcludedPath("03 Resources/Lam/tasks/2026.md", list)).toBe(true);
	});

	it("excludes the note it names, and only that note", () => {
		expect(isExcludedPath("Notes/Todo.md", list)).toBe(true);
		expect(isExcludedPath("Notes/Todo.md.bak.md", list)).toBe(false);
		expect(isExcludedPath("Notes/Other.md", list)).toBe(false);
	});

	it("does not exclude a note whose name merely starts with a folder's name", () => {
		expect(isExcludedPath("Archive-old.md", list)).toBe(false);
		expect(isExcludedPath("Archives/one.md", list)).toBe(false);
		expect(isExcludedPath("Notes/Todolist.md", list)).toBe(false);
	});

	it("tolerates the slashes around a stored entry", () => {
		expect(isExcludedPath("Archive/old.md", ["/Archive/"])).toBe(true);
		expect(isExcludedPath("Notes/Todo.md", [" /Notes/Todo.md "])).toBe(true);
	});

	it("excludes nothing for an empty list or a blank entry", () => {
		expect(isExcludedPath("Archive/old.md", [])).toBe(false);
		expect(isExcludedPath("Archive/old.md", ["", "/"])).toBe(false);
	});

	it("keeps a note entry stored exactly as it was picked", () => {
		expect(addExcludedFolder([], "Notes/Todo.md")).toEqual(["Notes/Todo.md"]);
	});
});
