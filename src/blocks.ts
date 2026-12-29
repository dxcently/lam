/** A time grid's blocks: the cascade that keeps overlapping ones readable, and the
 *  whole lines of text a block's own height shows. */

/** How far one cascade step indents, as a fraction of the column. */
export const CASCADE_STEP = 0.2;

/** The innermost block of a cascade is indented no further than this: it keeps at
 *  least half the column. (Blocks that share one start slot divide that half
 *  between them — the same start cannot be drawn any other way.) */
export const CASCADE_MAX_INDENT = 0.5;

/** Starts this close together share the column side by side instead of stacking:
 *  an upper block would otherwise cover the title line of the one beneath it. */
export const CONFLICT_MINUTES = 15;

/** The fewest blocks a narrow column draws in one start slot before it counts the
 *  rest in a `+N`: three across a phone's column is already the limit. */
export const NARROW_SLOT_LIMIT = 3;

/** What the cascade needs of a block: its span in minutes from midnight. */
export interface Span {
	start: number;
	end: number;
}

/** A block as the cascade places it. */
export interface PlacedSpan<T extends Span = Span> {
	item: T;
	/** Left edge as a fraction of the column — the indent depth's step. */
	left: number;
	/** What is left of the column from `left`. */
	width: number;
	/** The indent depth: one more than the deepest block it lies on. */
	depth: number;
	/** Draw order within the day: a later start is on top of the earlier ones. */
	z: number;
	/** Which of its start group's side-by-side slots it takes, and how many there
	 *  are — 0 and 1 for a block drawn on its own. */
	slot: number;
	slots: number;
	/** True when the column had no room for it: the group's `+N` counts it. */
	hidden: boolean;
	/** The minute the first block lying on it starts, or its own end: its text has
	 *  the space above that to itself. */
	clear: number;
	/** The start group it belongs to, unique within the day. */
	group: number;
	/** The run of transitive overlaps it belongs to. */
	cluster: number;
}

export interface CascadeOptions {
	/** The most blocks one start slot draws side by side. A slot holding more than
	 *  this keeps one fewer and counts the rest in a `+N` — what a narrow column
	 *  has room for. Left out, every block is drawn. */
	slotLimit?: number;
}

/** How far a block at `depth` is indented, as a fraction of the column. */
export function cascadeIndent(depth: number): number {
	const step = Math.max(0, Math.trunc(depth) || 0) * CASCADE_STEP;
	return Math.min(CASCADE_MAX_INDENT, step);
}

/** Blocks as the grid draws them: a later start lies on top of the one it overlaps,
 *  indented by a step and keeping the rest of the column, so the block beneath keeps
 *  its left edge — and the start of its title — visible. Only starts that conflict
 *  (the same start, or less than `CONFLICT_MINUTES` apart) share the column's width
 *  side by side, longer first. Touching is not overlapping. */
export function cascadeLayout<T extends Span>(
	spans: readonly T[],
	options: CascadeOptions = {},
): PlacedSpan<T>[] {
	const limit = Math.max(1, Math.trunc(options.slotLimit ?? Number.POSITIVE_INFINITY) || Number.POSITIVE_INFINITY);
	const sorted = spans
		.map((item, index) => ({ item, index, start: item.start, end: Math.max(item.start, item.end) }))
		.sort((a, b) => a.start - b.start || b.end - a.end || a.index - b.index);

	const placed: PlacedSpan<T>[] = [];
	const drawnGroups: { end: number; depth: number }[] = [];
	const place = (group: number, cluster: number, members: typeof sorted): void => {
		// One step in from what it really lies on: a block that ended earlier in the
		// same run is no reason to move over.
		const under = drawnGroups.filter((entry) => entry.end > members[0].start).map((entry) => entry.depth);
		const depth = under.length === 0 ? 0 : Math.max(...under) + 1;
		drawnGroups.push({ end: Math.max(...members.map((member) => member.end)), depth });
		const drawn = members.length > limit ? Math.max(1, limit - 1) : members.length;
		const left = cascadeIndent(depth);
		const share = (1 - left) / drawn;
		members.forEach((member, slot) => {
			const hidden = slot >= drawn;
			// A hidden block keeps the last drawn slot's place: nothing draws it, and
			// the `+N` it belongs to stands for it.
			const shown = hidden ? drawn - 1 : slot;
			placed.push({
				item: member.item,
				left: left + share * shown,
				width: share,
				depth,
				z: placed.length + 1,
				slot: shown,
				slots: drawn,
				hidden,
				clear: member.end,
				group,
				cluster,
			});
		});
	};

	let cluster = -1;
	let clusterEnd = Number.NEGATIVE_INFINITY;
	let group = -1;
	let groupStart = Number.NEGATIVE_INFINITY;
	let members: typeof sorted = [];

	for (const span of sorted) {
		if (span.start >= clusterEnd) {
			if (members.length > 0) place(group, cluster, members);
			members = [];
			cluster++;
			group++;
			groupStart = span.start;
			clusterEnd = span.end;
		} else if (span.start - groupStart >= CONFLICT_MINUTES) {
			place(group, cluster, members);
			members = [];
			group++;
			groupStart = span.start;
			clusterEnd = Math.max(clusterEnd, span.end);
		} else {
			clusterEnd = Math.max(clusterEnd, span.end);
		}
		members.push(span);
	}
	if (members.length > 0) place(group, cluster, members);

	for (const under of placed) {
		for (const over of placed) {
			if (over.group <= under.group || over.cluster !== under.cluster) continue;
			if (over.item.start < under.item.end) under.clear = Math.min(under.clear, over.item.start);
		}
	}
	return placed;
}

/** Where a `+N` chip stands: under the blocks it counts, so it never covers one,
 *  never above its own group's start, and never off the foot of the day. */
export function moreChipTop(
	start: number,
	drawnEnds: readonly number[],
	chipMinutes: number,
	dayMinutes = 24 * 60,
): number {
	const chip = Math.max(1, Number.isFinite(chipMinutes) ? chipMinutes : 1);
	let end = start;
	for (const value of drawnEnds) if (Number.isFinite(value)) end = Math.max(end, value);
	const foot = Math.max(start, (Number.isFinite(dayMinutes) ? dayMinutes : 24 * 60) - chip);
	return Math.min(foot, Math.max(start + chip, end));
}

/** How many WHOLE lines a block of `height` px shows, `reserve` px kept back for a
 *  line of its own (a block's time, say): a line cut in half is never one. */
export function blockLines(height: number, lineHeight: number, padding: number, reserve = 0): number {
	const room = height - Math.max(0, padding) * 2 - Math.max(0, reserve);
	const line = Math.max(1, Number.isFinite(lineHeight) ? lineHeight : 1);
	const lines = Math.floor((room + 0.01) / line);
	return Number.isFinite(lines) ? Math.max(1, lines) : 1;
}

/** What a narrow block writes: its whole title lines, and the time line that goes
 *  under them when the block is tall enough for one. */
export interface BlockText {
	/** The title's whole lines. */
	lines: number;
	/** The line under the title — `""` when there is no room for it. */
	time: string;
}

/** A narrow block's text at `height` px: the title first, wrapping, and — in a view
 *  with the width for it — the start under the title, the whole range when a third
 *  line is there for it. */
export function blockText(
	height: number,
	lineHeight: number,
	padding: number,
	times: { start: string; range: string },
	showTime: boolean,
): BlockText {
	const total = blockLines(height, lineHeight, padding);
	const start = times.start ?? "";
	if (!showTime || start === "" || total < 2) return { lines: total, time: "" };
	const range = times.range ?? "";
	return { lines: total - 1, time: total >= 3 && range !== "" ? range : start };
}
