/** The list row's pure parts: the priority mark, how late a task is, day labels. */

import { addDays, diffDays } from "./dates";
import { isDone } from "./tasks";
import type { Priority, VaultTask } from "./types";

/** A priority as the row draws it: one Lucide arrow, and the colour it takes. */
export interface PriorityMark {
	/** A Lucide icon name, for `setIcon`. */
	icon: string;
	/** How it is coloured: the late red, the warning orange, or neither. */
	tone: "late" | "warn" | "muted";
	/** Its name, for the arrow's tooltip and label. */
	label: string;
}

/** Highest and high point up in colour; medium and below are a muted pointer. */
export function priorityMark(priority?: Priority): PriorityMark | null {
	switch (priority) {
		case "highest":
			return { icon: "chevrons-up", tone: "late", label: "Highest priority" };
		case "high":
			return { icon: "chevron-up", tone: "warn", label: "High priority" };
		case "medium":
			return { icon: "chevron-up", tone: "muted", label: "Medium priority" };
		case "low":
			return { icon: "chevron-down", tone: "muted", label: "Low priority" };
		case "lowest":
			return { icon: "chevrons-down", tone: "muted", label: "Lowest priority" };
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

export function isWithinWarningWindow(day: string, today: string, warningDays: number): boolean {
	if (!Number.isFinite(warningDays) || warningDays <= 0) return false;
	const days = diffDays(today, day);
	return days >= 0 && days <= Math.round(warningDays);
}

interface LabelInstance {
	task: VaultTask;
	/** True for a projected 🔁 occurrence — a copy drawn on a future day. */
	future?: boolean;
}

/** `3 d. late` on an overdue task's row — the one label a task row still carries.
 *  A task row never names its note, its status or a date that has not come. */
export function taskLateLabel(instance: LabelInstance, today: string): string | null {
	const task = instance.task;
	if (instance.future === true) return null;
	if (isDone(task) || !task.due) return null;
	const days = diffDays(today, task.due);
	return days < 0 ? `${-days} d. late` : null;
}

export function dayDistanceLabel(day: string, today: string): string | null {
	const days = diffDays(today, day);
	if (days === 0) return null;
	if (days === 1) return "tomorrow";
	if (days > 1) return `in ${days} d.`;
	return `${-days} d. ago`;
}

export function dayHeadingSeparator(lead = ""): string {
	return `${lead}· `;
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
