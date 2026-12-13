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
 * so the labels are directly testable. Since 0.6.9 that includes the faint
 * distance a day heading carries ("in 3 d."), and since 0.6.13 the "when" label
 * is decided from the OCCURRENCE — a projected 🔁 copy of a repeating task has no
 * label of its own.
 *
 * Nothing in this module knows about the vault, the DOM or Obsidian.
 */

import { addDays, diffDays } from "./dates";
import { isCoreStatusName } from "./statuses";
import { isDone } from "./tasks";
import type { Priority, VaultTask } from "./types";

/**
 * One "when" label: its text, and what it says — so the row can colour it
 * without re-deciding what it means.
 */
export interface WhenLabel {
	text: string;
	/**
	 * Which of the labels this is (0.6.9): the urgency (`late`, `due`, `soon`,
	 * `sched`) or a custom STATUS NAME, which is the one that is not a date.
	 * It is the row's own class (`is-late`, `is-due`, ...), and the colour.
	 */
	kind: WhenKind;
}

/** What a "when" label says, which is also how it is drawn. */
export type WhenKind = "late" | "due" | "soon" | "sched" | "sched-late" | "status";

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
 * True when `day` is today or no more than `warningDays` ahead of it — the
 * window the warning highlights (0.6.9): a day heading's countdown turns orange,
 * and a task due inside it is what "Due today" / "In N d." are about.
 *
 * `warningDays` of 0 (the warning switched off) highlights nothing, and a day
 * in the past is never inside the window.
 */
export function isWithinWarningWindow(day: string, today: string, warningDays: number): boolean {
	if (!Number.isFinite(warningDays) || warningDays <= 0) return false;
	const days = diffDays(today, day);
	return days >= 0 && days <= Math.round(warningDays);
}

/**
 * What the label needs to know about the occurrence it is drawn for: the task, and
 * whether this is the REAL line or a projected 🔁 copy of it.
 */
export interface LabelInstance {
	task: VaultTask;
	/** True for a projected 🔁 occurrence — a copy drawn on a future day. */
	future?: boolean;
}

/**
 * The label on the right of a task row, after its source note.
 *
 * Instance-aware since 0.6.13: a projected 🔁 occurrence gets NO label at all.
 * Its dates belong to the real line, so the 6 January copy of a task due on the
 * 10th was reading "In 3 d." — a countdown to a day that is not its own, in the
 * colours of an urgency it does not have. A copy is just a day in the series, so
 * it stays plain (and its checkbox stays disabled: changing the copy is changing
 * the line).
 *
 * For the real line, in order of what the user needs first, and each with the
 * `kind` the row colours by (0.6.9 — theme colours only, no hex):
 *
 *  - `N d. late` — the 📅 due date has passed (`kind: "late"`, `--color-red`);
 *  - `Due today` — it is due today (`kind: "due"`, `--color-orange`);
 *  - `In N d.` — due within the deadline-warning window, and not scheduled
 *    (`kind: "soon"`, `--text-muted`);
 *  - `Sched. N d. ago` — its ⏳ scheduled date has passed and nothing is due
 *    (`kind: "sched-late"`, `--color-orange`: the warning window's colour, not
 *    the red of an overdue 📅 — being late for a day you planned is not the same
 *    as missing a deadline, 0.6.12);
 *  - `Sched.` — placed on today by its ⏳ date (`kind: "sched"`, `--text-muted`);
 *  - the status NAME — only for a status that is not one of Tasks' four, so a
 *    custom "Waiting" says so (`kind: "status"`, `--color-yellow`). That is what
 *    makes `Waiting` read as a state rather than as a date.
 *
 * `null` when there is nothing to say. A due date wins when both apply: a task
 * with an overdue 📅 AND a past ⏳ reads `N d. late`, in red.
 */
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

/**
 * How far a day heading is from today, as the faint suffix a list of days
 * carries (0.6.9): `tomorrow`, `in 3 d.`, `2 d. ago`. `null` on the day itself,
 * which every heading already marks with its own "Today".
 *
 * Upcoming and the Agenda view read it after the date — "Wed 16 Dec · in 3 d."
 * — so a list of days is also a list of distances.
 */
export function dayDistanceLabel(day: string, today: string): string | null {
	const days = diffDays(today, day);
	if (days === 0) return null;
	if (days === 1) return "tomorrow";
	if (days > 1) return `in ${days} d.`;
	return `${-days} d. ago`;
}

/**
 * The character a day heading puts between its date and whatever it says next
 * (0.6.21): a middle dot and a space, `· `. `dayHeadingSeparator` is the ONE
 * place it is written, so a distance, a week number, a day of the year and the
 * word "Today" all separate their date the same way — before 0.6.21 "Today" was
 * the odd one out, following the date with only a space ("Sunday, 13 December
 * 2026 Today") while every other heading had the dot ("· in 3 d.").
 */
export const HEADING_SEPARATOR = "·";

/**
 * That separator, ready to open a heading's suffix text (0.6.21) — the pure half
 * of what `distanceSuffix`, `dayHeadingNotes` and the "Today" suffix draw, so a
 * test can pin the character without a DOM.
 *
 * `lead` is the space a heading that is not a flex row needs before the dot: a
 * day heading's own `gap` already spaces its children, while Upcoming's label is
 * inline text, where the dot would otherwise touch the date.
 */
export function dayHeadingSeparator(lead = ""): string {
	return `${lead}${HEADING_SEPARATOR} `;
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
