/** The list row's pure parts: the priority letter, the "when" label, the deadline warning. */

import { addDays, diffDays } from "./dates";
import { isCoreStatusName } from "./statuses";
import { isDone } from "./tasks";
import type { Priority, VaultTask } from "./types";

export interface WhenLabel {
	text: string;
	kind: WhenKind;
}

/** What a "when" label says, which is also how it is drawn. */
export type WhenKind = "late" | "due" | "soon" | "sched" | "sched-late" | "status";

export function priorityLetter(priority?: Priority): string | null {
	switch (priority) {
		case "highest":
		case "high":
			return "[A]";
		case "medium":
			return "[B]";
		case "low":
		case "lowest":
			return "[C]";
		default:
			return null;
	}
}

/** `🔺` or `⏫` — the two priorities the High priority section is about. */
export function isHighPriority(task: VaultTask): boolean {
	return task.priority === "highest" || task.priority === "high";
}

/** Rank used to sort the High priority section: `🔺` before `⏫`. */
function priorityRank(task: VaultTask): number {
	if (task.priority === "highest") return 0;
	if (task.priority === "high") return 1;
	return 2;
}

export function hasDeadlineWarning(task: VaultTask, today: string, warningDays: number): boolean {
	if (!Number.isFinite(warningDays) || warningDays <= 0) return false;
	if (!task.due || task.scheduled) return false;
	if (isDone(task)) return false;
	const days = diffDays(today, task.due);
	return days > 0 && days <= Math.round(warningDays);
}

export function isWithinWarningWindow(day: string, today: string, warningDays: number): boolean {
	if (!Number.isFinite(warningDays) || warningDays <= 0) return false;
	const days = diffDays(today, day);
	return days >= 0 && days <= Math.round(warningDays);
}

export interface LabelInstance {
	task: VaultTask;
	/** True for a projected 🔁 occurrence — a copy drawn on a future day. */
	future?: boolean;
}

export function taskWhenLabel(
	instance: LabelInstance,
	today: string,
	warningDays: number,
): WhenLabel | null {
	const task = instance.task;
	if (instance.future === true) return null;
	if (isDone(task)) return null;
	if (task.due) {
		const days = diffDays(today, task.due);
		if (days < 0) return { text: `${-days} d. late`, kind: "late" };
		if (days === 0) return { text: "Due today", kind: "due" };
		if (!task.scheduled && Number.isFinite(warningDays) && warningDays > 0 && days <= Math.round(warningDays)) {
			return { text: `In ${days} d.`, kind: "soon" };
		}
	}
	if (task.scheduled) {
		const days = diffDays(today, task.scheduled);
		if (days === 0) return { text: "Sched.", kind: "sched" };
		if (days < 0) return { text: `Sched. ${-days} d. ago`, kind: "sched-late" };
	}
	const name = (task.statusName ?? "").trim();
	if (name !== "" && !isCoreStatusName(name)) return { text: name, kind: "status" };
	return null;
}

export function dayDistanceLabel(day: string, today: string): string | null {
	const days = diffDays(today, day);
	if (days === 0) return null;
	if (days === 1) return "tomorrow";
	if (days > 1) return `in ${days} d.`;
	return `${-days} d. ago`;
}

export const HEADING_SEPARATOR = "·";

export function dayHeadingSeparator(lead = ""): string {
	return `${lead}${HEADING_SEPARATOR} `;
}

export function highPriorityTasks(
	tasks: readonly VaultTask[],
	today: string,
	warningDays: number,
): VaultTask[] {
	const limit = Number.isFinite(warningDays) && warningDays > 0 ? addDays(today, Math.round(warningDays)) : today;
	const picked: VaultTask[] = [];
	const seen = new Set<string>();
	for (const task of tasks) {
		if (!isHighPriority(task) || isDone(task)) continue;
		const dated = task.placement <= today;
		const dueSoon = task.due !== undefined && task.due <= limit;
		if (!dated && !dueSoon) continue;
		const key = `${task.file}\u0000${task.line}\u0000${task.raw}`;
		if (seen.has(key)) continue;
		seen.add(key);
		picked.push(task);
	}
	return picked.sort((a, b) => {
		const rank = priorityRank(a) - priorityRank(b);
		if (rank !== 0) return rank;
		if (a.placement !== b.placement) return a.placement < b.placement ? -1 : 1;
		return a.text.localeCompare(b.text);
	});
}
