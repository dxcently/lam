/**
 * The list row's pure parts: the priority letter, the "when" label, the deadline
 * warning, and which tasks belong in the High priority section.
 *
 * A row reads like an Org agenda line:
 *
 *   [ ] 14:00–15:00  [A] Call the plumber …………… 2026-01-12 · Due today
 *
 * Lam's three LIST surfaces (the sidebar's day agenda, its Upcoming list and the
 * panel's Agenda, plus every ```lam``` block) draw that line through one shared
 * renderer in `view.ts`; everything decidable without the DOM is decided here,
 * so the labels are directly testable.
 *
 * Nothing in this module knows about the vault, the DOM or Obsidian.
 */

import { addDays, diffDays } from "./dates";
import { isCoreStatusName } from "./statuses";
import { isDone } from "./tasks";
import type { Priority, VaultTask } from "./types";

/** One "when" label: its text, and whether it reads as something going wrong. */
export interface WhenLabel {
	text: string;
	/** Overdue: the label is drawn in `--text-error`. */
	error: boolean;
}

/**
 * A task's priority as the agenda's single letter — Org's `[A]`/`[B]`/`[C]`,
 * which is what the five emoji collapse to. `null` when the task has none.
 */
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

/**
 * The day a task's deadline warning puts it on, if any.
 *
 * A task with a 📅 due date `days` ahead, `1 <= days <= warningDays`, and NO ⏳
 * scheduled date, is drawn under today as well — that is the deadline warning.
 * A scheduled task already has its own day, and a task due today is already
 * today's, so neither gets one. `warningDays` of 0 turns the warning off.
 */
export function hasDeadlineWarning(task: VaultTask, today: string, warningDays: number): boolean {
	if (!Number.isFinite(warningDays) || warningDays <= 0) return false;
	if (!task.due || task.scheduled) return false;
	if (isDone(task)) return false;
	const days = diffDays(today, task.due);
	return days > 0 && days <= Math.round(warningDays);
}

/**
 * The label on the right of a task row, after its source note.
 *
 * In order of what the user needs first:
 *
 *  - `N d. late` — the 📅 due date has passed (`--text-error`);
 *  - `Due today` — it is due today;
 *  - `In N d.` — due within the deadline-warning window, and not scheduled;
 *  - `Sched.` — placed on today by its ⏳ date;
 *  - the status NAME — only for a status that is not one of Tasks' four, so a
 *    custom "Waiting" says so. That is what makes `Waiting` read as a state
 *    rather than as a date.
 *
 * `null` when there is nothing to say.
 */
export function taskWhenLabel(
	task: VaultTask,
	today: string,
	warningDays: number,
): WhenLabel | null {
	if (isDone(task)) return null;
	if (task.due) {
		const days = diffDays(today, task.due);
		if (days < 0) return { text: `${-days} d. late`, error: true };
		if (days === 0) return { text: "Due today", error: false };
		if (!task.scheduled && Number.isFinite(warningDays) && warningDays > 0 && days <= Math.round(warningDays)) {
			return { text: `In ${days} d.`, error: false };
		}
	}
	if (task.scheduled && task.scheduled === today) return { text: "Sched.", error: false };
	const name = (task.statusName ?? "").trim();
	if (name !== "" && !isCoreStatusName(name)) return { text: name, error: false };
	return null;
}

/**
 * The tasks the High priority section lists, in the order it lists them: open
 * (to do / in progress) tasks with `🔺` or `⏫` that are dated today or earlier,
 * or whose 📅 due date falls inside the deadline-warning window.
 *
 * Each task appears ONCE however many of those reasons apply — the section is a
 * list of tasks, and a task repeated in it would be a bug, not emphasis.
 */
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
