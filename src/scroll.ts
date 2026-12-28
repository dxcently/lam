/** Keeping a view's scroll position across a redraw. */

/** One scrolled box, as a redraw remembers it. */
export interface ScrolledBox {
	/** The box's own name — its class list, and which of them it is (`scrollKey`). */
	key: string;
	/** Where it was scrolled to, in px. */
	top: number;
}

/** The key a box's offset is kept under: its classes and which one of them it is.
 *  A class list is the box's own name (`lam-scroll lam-agenda`), and the ordinal
 *  tells apart boxes that share one — the seven strip columns of a week. */
export function scrollKey(classes: readonly string[], ordinal = 0): string {
	const count = Number.isFinite(ordinal) ? Math.max(0, Math.trunc(ordinal)) : 0;
	return `${classes.join(" ")}#${count}`;
}

/** The offsets worth putting back: a box at rest has nothing to restore, so only
 *  the boxes really scrolled off their top are kept. */
export function scrollMemo(boxes: readonly ScrolledBox[]): Map<string, number> {
	const memo = new Map<string, number>();
	for (const box of boxes) {
		const top = Number.isFinite(box.top) ? Math.max(0, box.top) : 0;
		if (top > 0) memo.set(box.key, top);
	}
	return memo;
}

/** Where a box was, or `null` when this redraw is a navigation and it opens at its
 *  top — a view with somewhere of its own to go (a week's focus hour) then goes. */
export function scrollOffset(memo: ReadonlyMap<string, number>, key: string): number | null {
	const top = memo.get(key);
	return typeof top === "number" && top > 0 ? top : null;
}

/** Where a time grid scrolls to when it opens: the hour it aims at, less the pinned
 *  rows (the weekday header and the all-day strip) that cover the top of the scrolled
 *  box — so the target hour is never hidden under them. `gridTop` is the hours' own
 *  offset inside the scrolled content. */
export function gridScrollTop(gridTop: number, hour: number, hourHeight: number, pinned: number): number {
	const top = Number.isFinite(gridTop) ? gridTop : 0;
	const height = Number.isFinite(hourHeight) ? Math.max(0, hourHeight) : 0;
	const at = Number.isFinite(hour) ? Math.max(0, hour) : 0;
	const covered = Number.isFinite(pinned) ? Math.max(0, pinned) : 0;
	return Math.max(0, top + at * height - covered);
}
