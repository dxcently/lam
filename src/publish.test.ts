import { describe, expect, it } from "vitest";
import { publishDiff, type LocalEvent } from "./publish";

const local = (uid: string, hash: string): LocalEvent => ({ uid, hash });

describe("publishDiff", () => {
	it("sends nothing when the published state already matches", () => {
		const plan = publishDiff([local("a", "h1"), local("b", "h2")], { a: "h1", b: "h2" });
		expect(plan.put).toEqual([]);
		expect(plan.remove).toEqual([]);
	});

	it("PUTs a new event and one whose content changed", () => {
		const plan = publishDiff([local("a", "h1"), local("b", "new"), local("c", "h3")], {
			a: "h1",
			b: "old",
		});
		expect(plan.put.map((event) => [event.uid, event.hash])).toEqual([
			["b", "new"],
			["c", "h3"],
		]);
		expect(plan.remove).toEqual([]);
	});

	it("DELETEs the resource of an event that was removed locally", () => {
		const plan = publishDiff([local("a", "h1")], { a: "h1", gone: "h9" });
		expect(plan.put).toEqual([]);
		expect(plan.remove).toEqual(["gone"]);
	});

	it("never deletes a UID it did not publish itself", () => {
		// Someone else's event lives in the same collection; Lam has no record of
		// it, so nothing about the local set can make Lam remove it.
		const plan = publishDiff([], { mine: "h1" });
		expect(plan.remove).toEqual(["mine"]);

		const unrelated = publishDiff([local("a", "h1")], { a: "h1" });
		expect(unrelated.remove).toEqual([]);
	});

	it("handles an empty local set and an empty published state", () => {
		expect(publishDiff([], {})).toEqual({ put: [], remove: [] });
		expect(publishDiff([], { a: "h1" })).toEqual({ put: [], remove: ["a"] });
		expect(publishDiff([local("a", "h1")], {})).toEqual({ put: [local("a", "h1")], remove: [] });
	});

	it("is sorted, so two devices publishing the same state send the same order", () => {
		const plan = publishDiff([local("c", "h"), local("a", "h"), local("b", "h")], { x: "1", y: "2" });
		expect(plan.put.map((event) => event.uid)).toEqual(["a", "b", "c"]);
		expect(plan.remove).toEqual(["x", "y"]);
	});

	it("re-PUTs everything when the publish target changes (the map was cleared)", () => {
		const events = [local("a", "h1")];
		expect(publishDiff(events, {}).put).toHaveLength(1);
	});
});
