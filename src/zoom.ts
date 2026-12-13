/**
 * The Week/Day time grid's zoom (0.6.14): the hour row's height, its bounds, and
 * the one sum that keeps the time under the pinch (or under the pointer) still
 * while the rows grow and shrink.
 *
 * One value — `settings.hourHeight` — is shared by every time grid: Week and
 * Day, wide and narrow. A pinch (two fingers) and Ctrl/⌘ + wheel both change it,
 * and the view saves it as the gesture ends, so the zoom is the same the next
 * time a grid is opened.
 *
 * The same 44px is the floor of `--lam-hour-h` in styles.css: the view writes the
 * variable inline from this value, and the CSS default is only what a grid shows
 * before it has been told.
 *
 * Pure — no DOM, no Obsidian — so `zoom.test.ts` pins the arithmetic.
 */

/** The hour row height a fresh install starts with (px). */
export const HOUR_HEIGHT_DEFAULT = 44;

/** The tightest and the roomiest an hour row may get (px). */
export const HOUR_HEIGHT_MIN = 24;
export const HOUR_HEIGHT_MAX = 120;

/** `value` as an hour height: whole px, inside the bounds, else the default. */
export function clampHourHeight(value: unknown): number {
	const height = Number(value);
	if (value === undefined || value === null || !Number.isFinite(height)) return HOUR_HEIGHT_DEFAULT;
	return Math.min(HOUR_HEIGHT_MAX, Math.max(HOUR_HEIGHT_MIN, Math.round(height)));
}

/**
 * The hour height after one zoom step of `factor` — a pinch's change in finger
 * distance, or what a wheel notch is worth. Clamped, and unchanged for a factor
 * that is not a positive number.
 */
export function zoomedHourHeight(current: number, factor: number): number {
	const height = clampHourHeight(current);
	if (!Number.isFinite(factor) || factor <= 0) return height;
	return clampHourHeight(height * factor);
}

/**
 * The `scrollTop` that keeps the time under the pointer where it is on screen
 * across a zoom.
 *
 * `pointerY` is the pointer's offset inside the scroll box, `gridTop` the hour
 * grid's own offset inside the scrolled content (it does not change with the
 * hour height — the header and the strip above it are fixed), and the two
 * heights are the hour row's before and after. The time under the pointer is
 * kept, so the same hour stays under the finger while the rows spread out.
 */
export function zoomScrollTop(
	scrollTop: number,
	pointerY: number,
	gridTop: number,
	oldHeight: number,
	newHeight: number,
): number {
	if (oldHeight <= 0 || newHeight <= 0) return scrollTop;
	// The pointer's position below the first hour line, then that same instant
	// measured with the new height.
	const intoGrid = scrollTop + pointerY - gridTop;
	return Math.max(0, gridTop + (intoGrid * newHeight) / oldHeight - pointerY);
}
