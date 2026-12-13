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

export function zoomedHourHeight(current: number, factor: number): number {
	const height = clampHourHeight(current);
	if (!Number.isFinite(factor) || factor <= 0) return height;
	return clampHourHeight(height * factor);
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
