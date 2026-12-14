/** The repeat icon a list row wears: which rows are a repeating line's day, and
 *  what its tooltip says. Pure, so a row's decision is testable without a DOM. */

import { repeatingParent } from "./taskCopies";
import { isDone } from "./tasks";
import type { VaultTask } from "./types";

/** One row's repeat label — `Repeats: <rule>` — or "" for a row that gets no icon:
 *  a repeating line on its own day or a projected one, and a finished or
 *  cancelled day copy Lam ties back to such a line. */
export function repeatLabel(tasks: readonly VaultTask[], task: VaultTask): string {
	if (task.recurrence) return `Repeats: ${task.recurrence}`;
	// A copy drops the rule, so the line it belongs to is where the rule is.
	const parent = isDone(task) ? repeatingParent(tasks, task) : null;
	return parent?.recurrence ? `Repeats: ${parent.recurrence}` : "";
}
