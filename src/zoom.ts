/** The hour row height a fresh install starts with (px). */
export const HOUR_HEIGHT_DEFAULT = 44;

/** The tightest and the roomiest an hour row may get (px). */
export const HOUR_HEIGHT_MIN = 24;
export const HOUR_HEIGHT_MAX = 120;

/** The tightest an hour row may get when a pane's room is all a phone has: a narrow
 *  grid may zoom out until all 24 hours fit it, and no further than this. */
export const HOUR_HEIGHT_FLOOR = 8;

/** The lowest hour height that still fits all 24 hours into `room` px — what a
 *  narrow pane's zoom-out bottoms out at, and an ordinary pane's 24. */
export function minHourHeight(room: number): number {
	const height = Number(room);
	if (!Number.isFinite(height) || height <= 0) return HOUR_HEIGHT_MIN;
	return Math.max(HOUR_HEIGHT_FLOOR, Math.min(HOUR_HEIGHT_MIN, Math.floor(height / 24)));
}

/** `value` as an hour height: whole px, inside the bounds, else the default. A pane
 *  with a lower floor than 24 passes its own (`minHourHeight`). */
export function clampHourHeight(value: unknown, min = HOUR_HEIGHT_MIN): number {
	const height = Number(value);
	if (value === undefined || value === null || !Number.isFinite(height)) return HOUR_HEIGHT_DEFAULT;
	const floor = Number.isFinite(min) ? Math.min(HOUR_HEIGHT_MAX, Math.max(1, min)) : HOUR_HEIGHT_MIN;
	return Math.min(HOUR_HEIGHT_MAX, Math.max(floor, Math.round(height)));
}

export function zoomedHourHeight(current: number, factor: number, min = HOUR_HEIGHT_MIN): number {
	const height = clampHourHeight(current, min);
	if (!Number.isFinite(factor) || factor <= 0) return height;
	return clampHourHeight(height * factor, min);
}

// Keeps the time under the pointer still while the rows grow or shrink.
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
