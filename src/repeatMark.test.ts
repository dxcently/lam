import { describe, expect, it } from "vitest";
import { buildTaskIndex } from "./model";
import { repeatLabel } from "./repeatMark";
import { makeTask } from "./tasks";
import type { VaultTask } from "./types";

function task(line: string, index = 0, file = "todo.md"): VaultTask {
	return makeTask(file, index, line)!;
}

describe("repeatLabel", () => {
	it("labels a repeating open line on its own day", () => {
		const line = task("- [ ] Water plants 🔁 every week on Monday, Wednesday 📅 2026-12-14");
		expect(repeatLabel([line], line)).toBe("Repeats: every week on Monday, Wednesday");
	});

	it("labels a projected future day as well as the line's own day", () => {
		const line = task("- [ ] Water plants 🔁 every day 📅 2026-12-14");
		const index = buildTaskIndex([line], {
			showDone: true,
			overdueOnToday: false,
			today: "2026-12-13",
			horizonFrom: "2026-12-13",
			horizonTo: "2026-12-20",
		});
		const own = index.get("2026-12-14")![0];
		const projected = index.get("2026-12-16")![0];
		expect(projected.future).toBe(true);
		expect(repeatLabel([line], own.task)).toBe("Repeats: every day");
		expect(repeatLabel([line], projected.task)).toBe("Repeats: every day");
	});

	it("labels a finished copy by the rule of the line it belongs to", () => {
		const parent = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1);
		const copy = task("- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", 0);
		expect(repeatLabel([copy, parent], copy)).toBe("Repeats: every day");
	});

	it("labels a cancelled copy the same way", () => {
		const parent = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1);
		const copy = task("- [-] Water plants 📅 2026-12-16 ✅ 2026-12-13", 0);
		expect(repeatLabel([copy, parent], copy)).toBe("Repeats: every day");
	});

	it("gives an ordinary task no icon at all", () => {
		const ordinary = task("- [ ] Buy stamps 📅 2026-12-16");
		expect(repeatLabel([ordinary], ordinary)).toBe("");
	});

	it("labels a done repeating line drawn on its own date", () => {
		const done = task("- [x] Water plants 🔁 every day 📅 2026-12-13 ✅ 2026-12-13");
		expect(repeatLabel([done], done)).toBe("Repeats: every day");
	});

	it("leaves a finished ordinary task beside a repeating line alone", () => {
		const parent = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1);
		const other = task("- [x] Buy stamps 📅 2026-12-16 ✅ 2026-12-13", 0);
		expect(repeatLabel([other, parent], other)).toBe("");
	});
});
