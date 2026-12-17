import { describe, expect, it } from "vitest";
import {
	isPublishedTask,
	rruleOf,
	taskPublishSet,
	taskSummary,
	taskTags,
	taskUidStem,
	TASK_UID_PREFIX,
} from "./publishTasks";
import { publishDiff } from "./publish";
import { makeTask } from "./tasks";
import type { VaultTask } from "./types";

function task(file: string, line: number, raw: string): VaultTask {
	return makeTask(file, line, raw)!;
}

/** Only the lines that really are calendar tasks — `makeTask` drops the rest. */
function dated(file: string, lines: string[]): VaultTask[] {
	const out: VaultTask[] = [];
	lines.forEach((line, index) => {
		const parsed = makeTask(file, index, line);
		if (parsed) out.push(parsed);
	});
	return out;
}

/** The publish set of a handful of lines in one note, keyed by UID for reading. */
function publish(lines: string[], file = "notes/todo.md", vault = "My Vault") {
	return taskPublishSet(dated(file, lines), vault);
}

/** The lines of one body, unfolded, so a test can assert on single properties. */
function lines(body: string): string[] {
	return body.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

/** One property's value out of a body, or `undefined`. */
function property(body: string, name: string): string | undefined {
	const prefix = `${name.toUpperCase()}:`;
	const found = lines(body).find((line) => line.toUpperCase().startsWith(prefix));
	return found?.slice(prefix.length).trim();
}

describe("taskSummary and taskTags", () => {
	it("keeps the tags out of the summary and puts them in the categories", () => {
		expect(taskSummary("Call the plumber #home #urgent")).toBe("Call the plumber");
		expect(taskTags("Call the plumber #home #urgent")).toEqual(["home", "urgent"]);
	});

	it("never leaves a summary empty", () => {
		expect(taskSummary("#home")).toBe("(untitled task)");
		expect(taskSummary("")).toBe("(untitled task)");
		// A bare `#` is not a tag and stays in the text.
		expect(taskSummary("Step # 1")).toBe("Step # 1");
		expect(taskTags("Step # 1")).toEqual([]);
	});
});

describe("rruleOf", () => {
	it("writes FREQ and INTERVAL", () => {
		expect(rruleOf("every day")).toBe("FREQ=DAILY");
		expect(rruleOf("every 3 days")).toBe("FREQ=DAILY;INTERVAL=3");
		expect(rruleOf("every week")).toBe("FREQ=WEEKLY");
		expect(rruleOf("every 2 weeks")).toBe("FREQ=WEEKLY;INTERVAL=2");
		expect(rruleOf("every month")).toBe("FREQ=MONTHLY");
		expect(rruleOf("every year")).toBe("FREQ=YEARLY");
	});

	it("writes BYDAY and BYMONTHDAY", () => {
		expect(rruleOf("every week on Monday, Wednesday")).toBe("FREQ=WEEKLY;BYDAY=MO,WE");
		expect(rruleOf("every 2 weeks on Friday")).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=FR");
		expect(rruleOf("every month on the 15th")).toBe("FREQ=MONTHLY;BYMONTHDAY=15");
		expect(rruleOf("every month on the last")).toBe("FREQ=MONTHLY;BYMONTHDAY=-1");
	});

	it("writes nothing for a rule only Obsidian can decide", () => {
		expect(rruleOf("when done")).toBe("");
		expect(rruleOf("every week when done")).toBe("");
		expect(rruleOf("every other day")).toBe("");
		expect(rruleOf(undefined)).toBe("");
	});
});

describe("taskPublishSet", () => {
	it("publishes each open, dated task as one all-day VEVENT", () => {
		const [event] = publish(["- [ ] Pay rent 📅 2026-12-15 #home"]);
		expect(event.uid.startsWith(TASK_UID_PREFIX)).toBe(true);
		const body = event.body;
		expect(property(body, "PRODID")).toBe("-//lam//EN");
		expect(property(body, "UID")).toBe(event.uid);
		expect(property(body, "SUMMARY")).toBe("Pay rent");
		expect(property(body, "DTSTART;VALUE=DATE")).toBe("20261215");
		expect(property(body, "DTEND")).toBeUndefined();
		expect(property(body, "DURATION")).toBeUndefined();
		expect(property(body, "TRANSP")).toBe("TRANSPARENT");
		expect(property(body, "X-LAM-TASK")).toBe("1");
		expect(property(body, "CATEGORIES")).toBe("Tasks,home");
		expect(body).toContain("BEGIN:VEVENT");
		expect(body).toContain("END:VCALENDAR");
	});

	it("describes the note it came from, with a link to it", () => {
		const [event] = publish(["- [ ] Pay rent 📅 2026-12-15"], "notes/home/todo.md");
		const description = property(event.body, "DESCRIPTION") ?? "";
		expect(description).toContain("notes/home/todo.md");
		expect(description).toContain("obsidian://open?vault=My%20Vault&file=notes%2Fhome%2Ftodo.md");
	});

	it("places the task on ⏳ when it has one, else on 📅", () => {
		const [scheduled] = publish(["- [ ] a ⏳ 2026-01-10 📅 2026-01-12"]);
		expect(property(scheduled.body, "DTSTART;VALUE=DATE")).toBe("20260110");
		const [due] = publish(["- [ ] b 📅 2026-01-12"]);
		expect(property(due.body, "DTSTART;VALUE=DATE")).toBe("20260112");
	});

	it("writes the RRULE an expandable 🔁 rule describes", () => {
		const [event] = publish(["- [ ] Pay rent 🔁 every month on the 15th 📅 2026-12-15"]);
		expect(property(event.body, "RRULE")).toBe("FREQ=MONTHLY;BYMONTHDAY=15");
		expect(property(event.body, "DTSTART;VALUE=DATE")).toBe("20261215");
	});

	it("publishes a `when done` task as a single event", () => {
		const [event] = publish(["- [ ] Water 🔁 every week when done 📅 2026-12-15"]);
		expect(property(event.body, "RRULE")).toBeUndefined();
	});

	it("keeps the same UID when the date, the status or the recurrence changes", () => {
		const [before] = publish(["- [ ] Pay rent 📅 2026-12-15"]);
		const [movedDate] = publish(["- [ ] Pay rent 📅 2027-01-15"]);
		const [scheduled] = publish(["- [ ] Pay rent ⏳ 2026-12-01 📅 2026-12-15"]);
		const [repeating] = publish(["- [ ] Pay rent 🔁 every month 📅 2026-12-15"]);
		const [ticked] = publish(["- [x] Pay rent 📅 2026-12-15"]);
		expect(movedDate.uid).toBe(before.uid);
		expect(scheduled.uid).toBe(before.uid);
		expect(repeating.uid).toBe(before.uid);
		// The UID is independent of the checkbox too — that is what lets a tick
		// rewrite the same resource instead of orphaning it.
		expect(taskUidStem("notes/todo.md", "Pay rent")).toBe(before.uid);
		expect(ticked).toBeUndefined();
	});

	it("suffixes colliding lines of one note in line order", () => {
		const events = publish(["- [ ] milk 📅 2026-01-05", "- [ ] milk 📅 2026-01-05", "- [ ] milk 📅 2026-01-05"]);
		const stem = taskUidStem("notes/todo.md", "milk");
		expect(events.map((event) => event.uid)).toEqual([stem, `${stem}-2`, `${stem}-3`]);
		// A different note is a different task, whatever its text.
		const other = taskPublishSet([task("notes/other.md", 0, "- [ ] milk 📅 2026-01-05")], "My Vault");
		expect(other[0].uid).not.toBe(stem);
	});

	it("leaves out done, cancelled and undated tasks", () => {
		expect(publish(["- [x] done 📅 2026-01-05"])).toEqual([]);
		expect(publish(["- [-] cancelled 📅 2026-01-05"])).toEqual([]);
		expect(publish(["- [ ] shipped ✅ 2026-01-04 📅 2026-01-05"])).toEqual([]);
		// A line with no date at all is not a calendar task (`makeTask` drops it).
		expect(publish(["- [ ] no date"])).toEqual([]);
	});

	it("is idempotent: the same state hashes the same, a changed one does not", () => {
		const first = publish(["- [ ] Pay rent 📅 2026-12-15"]);
		const again = publish(["- [ ] Pay rent 📅 2026-12-15"]);
		expect(again).toEqual(first);
		const changed = publish(["- [ ] Pay rent 📅 2026-12-16"]);
		expect(changed[0].hash).not.toBe(first[0].hash);
		// ...and the same hash again for the same state, however often it is built.
		expect(publish(["- [ ] Pay rent 📅 2026-12-16"])[0].hash).toBe(changed[0].hash);
	});

	it("is a complete, sorted set — what the diff compares against `published`", () => {
		const events = publish(["- [ ] b 📅 2026-01-06", "- [ ] a 📅 2026-01-05"]);
		expect(events).toHaveLength(2);
		expect(events.map((event) => event.uid)).toEqual([...events.map((event) => event.uid)].sort());
	});

	it("publishes a timed task as a timed VEVENT, and its title without the time", () => {
		const [event] = publish(["- [ ] 14:00-15:30 Call the bank 📅 2026-12-14"]);
		expect(property(event.body, "SUMMARY")).toBe("Call the bank");
		expect(property(event.body, "DTSTART")).toBe("20261214T140000Z");
		expect(property(event.body, "DTEND")).toBe("20261214T153000Z");
		expect(property(event.body, "DTSTART;VALUE=DATE")).toBeUndefined();
	});

	it("gives a timed task with no end a DTSTART and no DTEND", () => {
		const [event] = publish(["- [ ] 9:00 Standup 📅 2026-12-14"]);
		expect(property(event.body, "DTSTART")).toBe("20261214T090000Z");
		expect(property(event.body, "DTEND")).toBeUndefined();
	});

	it("publishes a keyworded time as that same no-end VEVENT", () => {
		for (const line of ["due 23:59 Submit 📅 2026-12-14", "end 15:00 Call 📅 2026-12-14", "start 9:30 Walk 📅 2026-12-14"]) {
			const [event] = publish([`- [ ] ${line}`]);
			expect(property(event.body, "DTSTART")).toBe(
				line.startsWith("due") ? "20261214T235900Z" : line.startsWith("end") ? "20261214T150000Z" : "20261214T093000Z",
			);
			expect(property(event.body, "DTEND")).toBeUndefined();
			expect(property(event.body, "SUMMARY")).toBe(line.split(" ").slice(2).join(" ").replace(" 📅 2026-12-14", ""));
		}
	});

	it("keeps an untimed task all-day", () => {
		const [event] = publish(["- [ ] Call the bank 📅 2026-12-14"]);
		expect(property(event.body, "DTSTART;VALUE=DATE")).toBe("20261214");
		expect(property(event.body, "DTSTART")).toBeUndefined();
	});
});

describe("the publish plan a task set produces", () => {
	const plan = (lines: string[], published: Record<string, string>) =>
		publishDiff(
			publish(lines).map((event) => ({ uid: event.uid, hash: event.hash })),
			published,
		);

	const hashOf = (lines: string[]): Record<string, string> =>
		Object.fromEntries(publish(lines).map((event) => [event.uid, event.hash]));

	it("sends a new task once, and nothing when it is unchanged", () => {
		const lines = ["- [ ] Pay rent 📅 2026-12-15"];
		const first = plan(lines, {});
		expect(first.put).toHaveLength(1);
		expect(first.remove).toEqual([]);
		expect(plan(lines, hashOf(lines))).toEqual({ put: [], remove: [] });
	});

	it("deletes the resource of a task that was ticked", () => {
		const before = ["- [ ] Pay rent 📅 2026-12-15"];
		const after = ["- [x] Pay rent 📅 2026-12-15"];
		expect(plan(after, hashOf(before))).toEqual({ put: [], remove: [publish(before)[0].uid] });
	});

	it("deletes the resource of a task that lost its date or left the vault", () => {
		const before = ["- [ ] Pay rent 📅 2026-12-15", "- [ ] Call 📅 2026-12-16"];
		const published = hashOf(before);
		// One line lost its 📅 (so it is no longer a calendar task); the other was
		// deleted from the note. Both leave the desired set.
		expect(plan(["- [ ] Pay rent"], published).remove).toEqual(
			publish(before).map((event) => event.uid).sort(),
		);
	});

	it("re-PUTs the same UID when a task moves to another day", () => {
		const before = ["- [ ] Pay rent 📅 2026-12-15"];
		const after = ["- [ ] Pay rent 📅 2026-12-16"];
		const result = plan(after, hashOf(before));
		expect(result.remove).toEqual([]);
		expect(result.put.map((event) => event.uid)).toEqual([publish(before)[0].uid]);
	});
});

describe("isPublishedTask", () => {
	it("recognises Lam's published tasks by UID prefix", () => {
		expect(isPublishedTask({ uid: `${TASK_UID_PREFIX}abc1234` })).toBe(true);
		expect(isPublishedTask({ uid: "standup@example.com" })).toBe(false);
	});

	it("recognises them by their property too, whatever the UID", () => {
		expect(isPublishedTask({ uid: "renamed@example.com", lamTask: true })).toBe(true);
	});
});
