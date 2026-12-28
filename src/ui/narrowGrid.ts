/** The narrow day grid's gestures: one finger pans the days, two zoom them.

 *  The DOM side of `pan.ts` and `zoom.ts` — every number this decides comes from
 *  those, where it can be read on its own. What the grid draws is one window of
 *  days with a buffer either side; a pan slides it by writing a CSS variable, and
 *  only the settle redraws anything. */

import { clampShift, lockAxis, panBuffer, restShift, settleDays, type PanAxis } from "../pan";

/** How long a released pan takes to land on its whole day (ms). */
const SETTLE_MS = 200;

/** How long a pan or a pinch swallows the clicks it would otherwise end with (ms). */
const TAP_SUPPRESS_MS = 400;

/** How long a wheel pan waits for more before it settles (ms). */
const WHEEL_IDLE_MS = 160;

/** A gesture's own speed, forgotten once its last two samples are this far apart. */
const SAMPLE_MS = 100;

/** Out of the way quickly, then gently onto the day. */
function easeOut(t: number): number {
	return 1 - (1 - t) * (1 - t);
}

/** Whether the reader asked for no animation. */
export function reducedMotion(): boolean {
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

/** What the grid hands the gestures, and what it hears back. */
export interface NarrowGrid {
	/** The box the hours scroll in and the days slide across. */
	scroll: HTMLElement;
	/** What carries `--lam-cw-shift`, which its three rows read. */
	inner: HTMLElement;
	/** Where one day's width is measured. */
	track: HTMLElement;
	/** The days across, and the drawn window's buffer, as rendered. */
	visibleDays: number;
	/** The gesture settled: whole days sideways, and — when a pinched day width
	 *  settled — the days across. */
	onSettle(days: number, visibleDays: number | null): void;
	/** A finger is down (true) or has been lifted (false). */
	onHold(held: boolean): void;
}

export function attachNarrowGrid(grid: NarrowGrid): void {
	const { scroll, inner, track } = grid;
	/** The days across, and the buffer of the window as it is drawn. */
	let visible = grid.visibleDays;
	const buffer = panBuffer(visible);
	/** Which day of the drawn window is at its left edge. Rests at the buffer. */
	let shift = restShift(visible);
	/** How far this gesture has carried the days, and how fast. */
	let dragged = 0;
	let velocity = 0;

	/** A settle in flight: where it is going, and what to tell the grid when it is
	 *  there. */
	let pending: { target: number; days: number } | null = null;
	let frame = 0;
	let wheelTimer = 0;
	let swallowUntil = 0;

	/** The axis this gesture turned out to be, kept until the finger lifts. */
	let axis: PanAxis | null = null;
	let tracking = false;
	let startX = 0;
	let startY = 0;
	let startShift = shift;
	let dayWidth = 0;
	let lastX = 0;
	let lastAt = 0;
	/** Where the finger was when the axis was decided: the days follow it from there,
	 *  so the 8px the gesture needed to make up its mind are never a jump. */
	let lockX = 0;

	const writeShift = (value: number): void => {
		shift = value;
		inner.style.setProperty("--lam-cw-shift", value.toFixed(4));
	};
	const dayPx = (): number => track.clientWidth / Math.max(1, visible);

	/** The click a gesture ends with is the gesture's, not a tap on what is under the
	 *  finger — nor a new event on an hour it crossed. */
	scroll.addEventListener(
		"click",
		(evt) => {
			if (Date.now() >= swallowUntil) return;
			evt.stopPropagation();
			evt.preventDefault();
		},
		true,
	);

	/** Drop a settle in flight, landing where it was going: `deliver` tells the grid
	 *  about it, which redraws the window around it. */
	const dropSettle = (deliver: boolean): void => {
		if (wheelTimer !== 0) {
			window.clearTimeout(wheelTimer);
			wheelTimer = 0;
		}
		if (frame !== 0) {
			window.cancelAnimationFrame(frame);
			frame = 0;
		}
		const waiting = pending;
		pending = null;
		if (!waiting) return;
		writeShift(waiting.target);
		if (deliver && inner.isConnected) grid.onSettle(waiting.days, null);
	};

	/** Slide the days onto `shift`, then let the grid redraw the window around them. */
	const settle = (target: number, days: number): void => {
		dropSettle(false);
		if (reducedMotion() || target === shift) {
			writeShift(target);
			if (inner.isConnected) grid.onSettle(days, null);
			return;
		}
		const from = shift;
		pending = { target, days };
		const started = performance.now();
		const step = (now: number): void => {
			const t = Math.min(1, (now - started) / SETTLE_MS);
			writeShift(from + (target - from) * easeOut(t));
			if (t < 1) {
				frame = window.requestAnimationFrame(step);
				return;
			}
			frame = 0;
			pending = null;
			// The gesture may have outlived the grid it began on.
			if (inner.isConnected) grid.onSettle(days, null);
		};
		frame = window.requestAnimationFrame(step);
	};

	/* ---------------- one finger: the days, sideways ---------------- */

	const beginDrag = (touch: Touch): void => {
		tracking = true;
		axis = null;
		startX = touch.clientX;
		startY = touch.clientY;
		startShift = shift;
		dragged = 0;
		dayWidth = dayPx();
		lastX = touch.clientX;
		lastAt = 0;
		velocity = 0;
	};

	const moveDrag = (evt: TouchEvent, touch: Touch): void => {
		const dx = touch.clientX - startX;
		const dy = touch.clientY - startY;
		if (axis === null) {
			// Decided once, after about 8px, and kept until the finger lifts: the hours
			// scroll, or the days pan, and never one after the other inside a gesture.
			// Until it is decided, neither has moved.
			axis = lockAxis(dx, dy);
			if (axis === null) return;
			if (axis === "hours") return;
			// It is a pan from here: the days stay under the finger, and the click the
			// gesture ends with is not a tap on what it started over.
			startShift = shift;
			lockX = touch.clientX;
			dragged = 0;
			swallowUntil = Date.now() + TAP_SUPPRESS_MS;
		}
		if (axis !== "days") return;
		if (evt.cancelable) evt.preventDefault();
		const elapsed = lastAt === 0 ? 0 : evt.timeStamp - lastAt;
		if (elapsed > 0) {
			velocity = elapsed < SAMPLE_MS ? ((touch.clientX - lastX) / elapsed) * 1000 : 0;
			lastX = touch.clientX;
			lastAt = evt.timeStamp;
		}
		dragged = touch.clientX - lockX;
		writeShift(clampShift(startShift - dragged / Math.max(1, dayWidth), buffer));
	};

	const endDrag = (): void => {
		const wasDays = axis === "days";
		axis = null;
		if (!wasDays) {
			// A gesture on the hours: the browser scrolled it, and the days never moved.
			settle(restShift(visible), 0);
			return;
		}
		const days = settleDays(dragged, dayWidth, velocity, buffer);
		settle(startShift + days, days);
	};

	scroll.addEventListener(
		"touchstart",
		(evt) => {
			// A settle still in flight lands now: the finger that interrupts it starts
			// a new gesture on a grid that has already been drawn around it.
			if (pending || wheelTimer !== 0) {
				dropSettle(true);
				return;
			}
			grid.onHold(true);
			const touch = evt.touches[0];
			if (evt.touches.length === 1 && touch) beginDrag(touch);
			else tracking = false;
		},
		{ passive: true },
	);

	scroll.addEventListener(
		"touchmove",
		(evt) => {
			const touch = evt.touches[0];
			if (!tracking || evt.touches.length !== 1 || !touch) return;
			moveDrag(evt, touch);
		},
		{ passive: false },
	);

	const end = (evt: TouchEvent): void => {
		if (evt.touches.length > 0) return;
		const wasTracking = tracking;
		tracking = false;
		grid.onHold(false);
		if (wasTracking) endDrag();
	};
	for (const kind of ["touchend", "touchcancel"] as const) {
		scroll.addEventListener(kind, end, { passive: true });
	}

	/* ---------------- a mouse or a trackpad, sideways ---------------- */

	// The box has no sideways scrollbar of its own, so a trackpad's sideways travel —
	// and shift+wheel, which some browsers send as the one and some as the other —
	// pans the days here, and settles when it stops.
	let wheelPx = 0;
	let wheelFrom = shift;
	scroll.addEventListener(
		"wheel",
		(evt) => {
			const sidewaysPx =
				Math.abs(evt.deltaX) > Math.abs(evt.deltaY) ? evt.deltaX : evt.shiftKey ? evt.deltaY : 0;
			if (sidewaysPx === 0) return;
			evt.preventDefault();
			if (wheelTimer === 0 && !pending) wheelFrom = shift;
			if (wheelTimer !== 0) window.clearTimeout(wheelTimer);
			wheelPx += sidewaysPx;
			const width = Math.max(1, dayPx());
			// A wheel is a slow finger: no flick, and a settle once it has stopped.
			writeShift(clampShift(wheelFrom + wheelPx / width, buffer));
			const whole = Math.round(wheelPx / width);
			wheelTimer = window.setTimeout(() => {
				wheelTimer = 0;
				wheelPx = 0;
				settle(wheelFrom + whole, whole);
			}, WHEEL_IDLE_MS);
		},
		{ passive: false },
	);
}
