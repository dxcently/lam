import { TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import type { FileTasks, FreshWrite } from "./taskSync";
import type LamPlugin from "./main";
import { DEFAULT_STATUSES } from "./statuses";
import { tasksFromText, rebuildTasks, replaceFileTasks, sameTasks, toggleTask } from "./taskSync";
import type { TaskInstance, TaskStatus, VaultTask } from "./types";

// `taskSync` reaches Obsidian only through the runtime values it imports; the
// rebuild is driven directly here, so two names stand in for the app.
vi.mock("obsidian", () => ({
	Notice: class {
		constructor(_message: string) {}
	},
	TFile: class {},
	TFolder: class {},
}));

const STATUSES: readonly TaskStatus[] = DEFAULT_STATUSES;

/** The mocked `TFile` class's prototype, so a stand-in file passes `instanceof`. */
const TFileProto: object = (TFile as unknown as { prototype: object }).prototype;

/** A note as the fake vault and metadata cache serve it; edit it in place. */
interface FakeNote {
	path: string;
	text: string;
	mtime: number;
	/** Lines the metadata cache lists as task items; omitted = nothing cached. */
	taskLines?: number[];
}

interface FakePlugin {
	app: {
		vault: {
			getMarkdownFiles(): { path: string; stat: { mtime: number } }[];
			cachedRead(file: { path: string }): Promise<string>;
			getAbstractFileByPath(path: string): unknown;
			process(file: { path: string }, edit: (data: string) => string): Promise<string>;
		};
		metadataCache: { getFileCache(file: { path: string }): unknown };
	};
	settings: { excludedFolders: string[] };
	statuses: TaskStatus[];
	fileTasks: Map<string, FileTasks>;
	tasks: VaultTask[];
	taskIndexCache: Map<string, TaskInstance[]> | null;
	/** The Tasks plugin's own `taskFormat`, when a test stands one in. */
	taskFormat?: string;
	recurrenceOnNextLine?: boolean;
	renders: number;
	published: number;
	schedulePublish(): void;
	renderViews(): void;
}

/** A plugin stand-in over `notes`, recording every read and cache lookup. */
function harness(notes: FakeNote[]) {
	const reads: string[] = [];
	const cacheCalls: string[] = [];
	const writes: string[] = [];
	const byPath = new Map(notes.map((note) => [note.path, note]));
	const fake: FakePlugin = {
		app: {
			vault: {
				getMarkdownFiles: () => notes.map((note) => ({ path: note.path, stat: { mtime: note.mtime } })),
				cachedRead: async (file: { path: string }) => {
					reads.push(file.path);
					const note = byPath.get(file.path);
					if (!note) throw new Error(`no such note: ${file.path}`);
					return note.text;
				},
				getAbstractFileByPath: (path: string) => {
					const note = byPath.get(path);
					if (!note) return null;
					const file = Object.create(TFileProto) as Record<string, unknown>;
					file.path = path;
					file.stat = { mtime: note.mtime };
					return file;
				},
				process: async (file: { path: string }, edit: (data: string) => string) => {
					const note = byPath.get(file.path);
					if (!note) throw new Error(`no such note: ${file.path}`);
					note.text = edit(note.text);
					note.mtime++;
					writes.push(note.text);
					return note.text;
				},
			},
			metadataCache: {
				getFileCache: (file: { path: string }) => {
					cacheCalls.push(file.path);
					const note = byPath.get(file.path);
					if (!note?.taskLines) return {};
					return {
						listItems: note.taskLines.map((line) => ({ task: "-", position: { start: { line } } })),
					};
				},
			},
		},
		settings: { excludedFolders: [] },
		statuses: [...STATUSES],
		fileTasks: new Map<string, FileTasks>(),
		tasks: [],
		taskIndexCache: null,
		renders: 0,
		published: 0,
		schedulePublish(): void {
			this.published++;
		},
		renderViews(): void {
			this.renders++;
		},
	};
	return { fake, plugin: fake as unknown as LamPlugin, notes, reads, cacheCalls, writes };
}

/** `line:raw` for every task, so two readers can be compared exactly. */
const marks = (tasks: readonly VaultTask[]): string[] => tasks.map((task) => `${task.line}:${task.raw}`);

const NOTE = [
	"---", //                                    0
	"tags: [tasks]", //                           1
	"- [ ] not a frontmatter task", //             2
	"---", //                                    3
	"# Groceries", //                            4
	"", //                                       5
	"  - [ ] plain task 📅 2026-01-05", //         6
	"    - [x] nested task 📅 2026-01-06", //      7
	"      * [ ] deeper still ⏳ 2026-01-07", //   8
	"+ [ ] plus marker 📅 2026-01-08", //          9
	"1. [ ] numbered ⏳ 2026-01-09", //            10
	"   2) [ ] numbered paren 📅 2026-01-10", //  11
	"\t- [ ] tab indented 📅 2026-01-11", //      12
	"```md", //                                  13
	"- [ ] not a task", //                       14
	"- [ ] neither is this ⏳ 2026-01-01", //     15
	"```", //                                    16
	"- [ ] after the fence  📅 2026-01-12", //    17
	"plain text", //                             18
	"- [ ] dataview [due:: 2026-01-13]", //       19
].join("\n");

const NOTE_TASK_LINES = [6, 7, 8, 9, 10, 11, 12, 17, 19];

describe("tasksFromText", () => {
	it("reads the task lines, and only the task lines", () => {
		const tasks = tasksFromText("note.md", NOTE, STATUSES);
		expect(tasks.map((task) => task.line)).toEqual(NOTE_TASK_LINES);
		expect(tasks[0].raw).toBe("  - [ ] plain task 📅 2026-01-05");
		expect(tasks[0].text).toBe("plain task");
		expect(tasks[0].placement).toBe("2026-01-05");
	});

	it("skips frontmatter and fenced code blocks", () => {
		const sources = tasksFromText("note.md", NOTE, STATUSES).map((task) => task.raw);
		expect(sources.some((raw) => raw.includes("frontmatter"))).toBe(false);
		expect(sources.some((raw) => raw === "- [ ] not a task")).toBe(false);
		expect(sources.some((raw) => raw.includes("neither is this"))).toBe(false);
	});

	it("keeps nested, numbered and plus-marker lines, in both notations", () => {
		const tasks = tasksFromText("note.md", NOTE, STATUSES);
		const byText = new Map(tasks.map((task) => [task.text, task]));
		expect(byText.get("nested task")?.completed).toBe(true);
		expect(byText.get("deeper still")?.scheduled).toBe("2026-01-07");
		expect(byText.get("plus marker")?.placement).toBe("2026-01-08");
		expect(byText.get("numbered")?.placement).toBe("2026-01-09");
		expect(byText.get("numbered paren")?.placement).toBe("2026-01-10");
		expect(byText.get("tab indented")?.placement).toBe("2026-01-11");
		expect(byText.get("after the fence")?.placement).toBe("2026-01-12");
		expect(byText.get("dataview")?.due).toBe("2026-01-13");
		expect(byText.get("dataview")?.format).toBe("dataview");
	});

	it("reads a note with no task line as no tasks", () => {
		expect(tasksFromText("empty.md", "---\nfm: 1\n---\n\n- not a task\n", STATUSES)).toEqual([]);
	});

	it("gives the same lines and text as the metadata-cache reader", async () => {
		const { fake, plugin } = harness([{ path: "note.md", text: NOTE, mtime: 1, taskLines: NOTE_TASK_LINES }]);
		await rebuildTasks(plugin);
		expect(marks(fake.tasks)).toEqual(marks(tasksFromText("note.md", NOTE, STATUSES)));
	});
});

describe("sameTasks", () => {
	const at = (line: number, raw: string): VaultTask => ({ line, raw }) as VaultTask;

	it("holds for the same lines and refuses any difference", () => {
		expect(sameTasks([at(1, "- [ ] a")], [at(1, "- [ ] a")])).toBe(true);
		expect(sameTasks([at(1, "- [ ] a")], [at(1, "- [x] a")])).toBe(false);
		expect(sameTasks([at(1, "- [ ] a")], [at(2, "- [ ] a")])).toBe(false);
		expect(sameTasks([at(1, "- [ ] a")], [])).toBe(false);
		expect(sameTasks([], [])).toBe(true);
	});
});

describe("replaceFileTasks", () => {
	const TEXT = "- [ ] a 📅 2026-01-05\n- [ ] b 📅 2026-01-06\n";

	it("keeps the same entry for an identical list and says nothing changed", () => {
		const map = new Map<string, FileTasks>();
		expect(replaceFileTasks(map, "note.md", 1, tasksFromText("note.md", TEXT, STATUSES))).toBe(true);
		const kept = map.get("note.md");
		// A write that changes nothing but the mtime keeps the very same entry.
		expect(replaceFileTasks(map, "note.md", 2, tasksFromText("note.md", TEXT, STATUSES))).toBe(false);
		expect(map.get("note.md")).toBe(kept);
		expect(kept?.mtime).toBe(2);
		expect(kept?.tasks.map((task) => task.text)).toEqual(["a", "b"]);
	});

	it("replaces the entry when a line moved or changed", () => {
		const map = new Map<string, FileTasks>();
		replaceFileTasks(map, "note.md", 1, tasksFromText("note.md", "- [ ] a 📅 2026-01-05\n", STATUSES));
		const first = map.get("note.md");
		expect(replaceFileTasks(map, "note.md", 2, tasksFromText("note.md", "x\n- [ ] a 📅 2026-01-05\n", STATUSES))).toBe(true);
		expect(map.get("note.md")).not.toBe(first);
		expect(map.get("note.md")?.tasks[0].line).toBe(1);
	});
});

describe("rebuildTasks", () => {
	it("keeps every stored entry when nothing changed", async () => {
		const { fake, plugin } = harness([
			{ path: "a.md", text: "- [ ] a 📅 2026-01-05\n", mtime: 1, taskLines: [0] },
			{ path: "b.md", text: "- [ ] b 📅 2026-01-06\n", mtime: 1, taskLines: [0] },
		]);
		expect(await rebuildTasks(plugin)).toBe(true);
		const before = new Map(fake.fileTasks);
		expect([...before.keys()]).toEqual(["a.md", "b.md"]);
		expect(marks(fake.tasks)).toEqual(["0:- [ ] a 📅 2026-01-05", "0:- [ ] b 📅 2026-01-06"]);

		// Nothing on disk moved: the same entry objects come back, which is what
		// makes a note's tasks impossible to observe as missing mid-rebuild.
		expect(await rebuildTasks(plugin)).toBe(false);
		for (const [path, entry] of before) expect(fake.fileTasks.get(path)).toBe(entry);
		expect(fake.fileTasks.size).toBe(2);
	});

	it("never leaves a note out of the map while another note is being rebuilt", async () => {
		const { fake, plugin, notes } = harness([
			{ path: "a.md", text: "- [ ] a 📅 2026-01-05\n", mtime: 1, taskLines: [0] },
			{ path: "b.md", text: "- [ ] b 📅 2026-01-06\n", mtime: 1, taskLines: [0] },
		]);
		await rebuildTasks(plugin);
		const snapshots: string[][] = [];
		const read = fake.app.vault.cachedRead;
		fake.app.vault.cachedRead = async (file) => {
			// What a redraw would find at this instant, mid-rebuild.
			snapshots.push([...fake.fileTasks.keys()].sort());
			snapshots.push(fake.fileTasks.get("a.md")?.tasks.map((task) => task.text) ?? []);
			return read(file);
		};
		// `b.md` is edited: one day moves, nothing else about the note does.
		notes[1].text = "- [ ] b 📅 2026-01-07\n";
		notes[1].mtime = 2;
		expect(await rebuildTasks(plugin)).toBe(true);
		expect(snapshots).toContainEqual(["a.md", "b.md"]);
		expect(snapshots).toContainEqual(["a"]);
		expect(fake.fileTasks.get("b.md")?.tasks[0].placement).toBe("2026-01-07");
	});

	it("takes the text Lam wrote as the note's tasks, never the stale cache", async () => {
		const { fake, plugin } = harness([{ path: "a.md", text: "- [ ] a 📅 2026-01-05\n", mtime: 1, taskLines: [0] }]);
		await rebuildTasks(plugin);
		// The cache has not caught up with the write yet: it knows no task line.
		fake.app.metadataCache.getFileCache = () => {
			throw new Error("the cache must not be consulted for Lam's own write");
		};
		fake.app.vault.cachedRead = async () => {
			throw new Error("the written text must not be read back");
		};
		const text = "- [x] a 📅 2026-01-05 ✅ 2026-01-05\n- [ ] a 📅 2026-01-06\n";
		const fresh: FreshWrite = { path: "a.md", mtime: 2, tasks: tasksFromText("a.md", text, STATUSES) };

		expect(await rebuildTasks(plugin, fresh)).toBe(true);
		expect(fake.fileTasks.get("a.md")?.tasks.length).toBe(2);
		expect(fake.tasks.map((task) => task.raw)).toEqual(text.trimEnd().split("\n"));
	});

	it("keeps a stored list while the cache lags, and drops it once the lines are gone", async () => {
		const { fake, plugin, notes } = harness([{ path: "a.md", text: "- [ ] a 📅 2026-01-05\n", mtime: 1, taskLines: [0] }]);
		await rebuildTasks(plugin);
		// Edited on disk, but the cache still lists no task item for the note.
		fake.app.metadataCache.getFileCache = () => ({});
		notes[0].mtime = 2;
		expect(await rebuildTasks(plugin)).toBe(false);
		expect(fake.fileTasks.get("a.md")?.mtime).toBe(2);
		expect(fake.fileTasks.get("a.md")?.tasks.length).toBe(1);

		// The line has left the note as well: the entry goes with it, in one step.
		notes[0].text = "no tasks here\n";
		notes[0].mtime = 3;
		expect(await rebuildTasks(plugin)).toBe(true);
		expect(fake.fileTasks.has("a.md")).toBe(false);
		expect(fake.tasks).toEqual([]);
	});

	it("drops a note that left the vault, and none that is still there", async () => {
		const { fake, plugin, notes } = harness([
			{ path: "a.md", text: "- [ ] a 📅 2026-01-05\n", mtime: 1, taskLines: [0] },
			{ path: "b.md", text: "- [ ] b 📅 2026-01-06\n", mtime: 1, taskLines: [0] },
		]);
		await rebuildTasks(plugin);
		const held = fake.fileTasks.get("a.md");
		notes.pop();
		expect(await rebuildTasks(plugin)).toBe(true);
		expect(fake.fileTasks.has("b.md")).toBe(false);
		expect(fake.fileTasks.get("a.md")).toBe(held);
	});
});

/** The five lines a device test left behind, with the Tasks plugin on the Dataview
 *  format: two open repeating lines (44 and 46), finished day copies above them
 *  (42, 43) and one below the repeating line Lam tied it to (45). */
const FINISHED_DAYS = [
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-23] [completion:: 2026-12-13]",
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-24] [completion:: 2026-12-13]",
	"- [ ] Demo: repeats every day #demo  [repeat:: every day]  [scheduled:: 2026-12-15]",
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-17] [completion:: 2026-12-13]",
	"- [ ] Demo: repeats every day #demo  [repeat:: every day]  [scheduled:: 2026-12-14]",
];

/** Untick the task on one line of a note holding exactly those five. */
async function untickLine(index: number): Promise<string[]> {
	const note: FakeNote = {
		path: "note.md",
		text: FINISHED_DAYS.join("\n"),
		mtime: 1,
		taskLines: FINISHED_DAYS.map((_line, line) => line),
	};
	const { fake, plugin } = harness([note]);
	await rebuildTasks(plugin);
	const task = fake.tasks.find((candidate) => candidate.line === index);
	expect(task).toBeDefined();
	await toggleTask(plugin, task as VaultTask);
	return note.text.split("\n");
}

describe("unticking a finished day copy (0.6.34)", () => {
	it("removes the tapped line itself when the copy sits below the repeating line", async () => {
		// Line 45: the copy is below line 44, the repeating line tied to it.
		expect(await untickLine(3)).toEqual([FINISHED_DAYS[0], FINISHED_DAYS[1], FINISHED_DAYS[2], FINISHED_DAYS[4]]);
	});

	it("removes the tapped line itself when the copy sits above the repeating line", async () => {
		// Line 42, the first of the five, above both repeating lines.
		expect(await untickLine(0)).toEqual(FINISHED_DAYS.slice(1));
	});
});

describe("undoing a completed repeat from the note (0.6.34)", () => {
	/** Untick the task on one line, answering the note's lines afterwards. */
	async function untick(lines: string[], index: number): Promise<string[]> {
		const note: FakeNote = {
			path: "note.md",
			text: lines.join("\n"),
			mtime: 1,
			taskLines: lines.map((_line, line) => line),
		};
		const { fake, plugin } = harness([note]);
		await rebuildTasks(plugin);
		const task = fake.tasks.find((candidate) => candidate.line === index);
		expect(task).toBeDefined();
		await toggleTask(plugin, task as VaultTask);
		return note.text.split("\n");
	}

	const NEXT_DV = "- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-14]";
	const DONE_DV = "- [x] Water plants  [repeat:: every day]  [due:: 2026-12-13]  [completion:: 2026-12-13]";
	const OPEN_DV = "- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-13]";
	const NEXT_EMOJI = "- [ ] Water plants 🔁 every day 📅 2026-12-14";
	const DONE_EMOJI = "- [x] Water plants 🔁 every day 📅 2026-12-13 ✅ 2026-12-13";
	const OPEN_EMOJI = "- [ ] Water plants 🔁 every day 📅 2026-12-13";

	it("re-opens the done line and removes the occurrence above it", async () => {
		expect(await untick([NEXT_DV, DONE_DV], 1)).toEqual([OPEN_DV]);
	});

	it("re-opens the done line and removes the occurrence below it", async () => {
		expect(await untick([DONE_EMOJI, NEXT_EMOJI], 0)).toEqual([OPEN_EMOJI]);
	});

	it("leaves a neighbour that is not that occurrence alone", async () => {
		const other = "- [ ] Buy stamps 📅 2026-12-14";
		expect(await untick([other, DONE_EMOJI], 1)).toEqual([other, OPEN_EMOJI]);
	});
});
