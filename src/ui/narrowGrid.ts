/** The narrow day grid's gestures: one finger pans the days, two zoom them.

 *  The DOM side of `pan.ts` and `zoom.ts` — every number this decides comes from
 *  those, where it can be read on its own. What the grid draws is one window of
 *  days with a buffer either side; a pan slides it by writing a CSS variable, and
 *  only the settle redraws anything. */

import {
	VISIBLE_DAYS_MAX,
	VISIBLE_DAYS_MIN,
	clampShift,
	lockAxis,
	panBuffer,
	pinchAxis,
	restShift,
	settleDays,
	shiftAtDayWidth,
	type PanAxis,
} from "../pan";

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

/** The two fingers' own spread — across, up-and-down — and where they are across. */
function pinchSpan(touches: TouchList): { width: number; height: number; x: number; y: number } {
	const [a, b] = [touches[0], touches[1]];
	if (!a || !b) return { width: 0, height: 0, x: 0, y: 0 };
	return {
		width: Math.abs(a.clientX - b.clientX),
		height: Math.abs(a.clientY - b.clientY),
		x: (a.clientX + b.clientX) / 2,
		y: (a.clientY + b.clientY) / 2,
	};
}

/** Whether the reader asked for no animation. */
function reducedMotion(): boolean {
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
	/** The lowest hour height this pane admits — a phone's whole day may fit. */
	minHourHeight(): number;
	/** Zoom the hours around a y, exactly as the wide grid does. */
	zoomHours(clientY: number, factor: number): void;
	/** The gesture settled: whole days sideways, and — when a pinched day width
	 *  settled — the days across. */
	onSettle(days: number, visibleDays: number | null): void;
	/** A finger is down (true) or has been lifted (false). */
	onHold(held: boolean): void;
	/** The room the hours have, which is what the lowest hour height fits 24 into. */
	onRoom(height: number): void;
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
	let pending: { target: number; days: number; across: number | null } | null = null;
	/** A finger is down, and the grid it is on may not be redrawn until it is up and
	 *  the days have settled — the redraw would pull them out from under it. */
	let holding = false;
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

	/** The gesture is over: the grid may be redrawn again, at the window the settle
	 *  left it on. */
	const release = (): void => {
		if (!holding) return;
		holding = false;
		grid.onHold(false);
	};

	const writeShift = (value: number): void => {
		shift = value;
		inner.style.setProperty("--lam-cw-shift", value.toFixed(4));
	};
	/** A pinch changes the width of a day as it goes: one style write, no redraw. */
	const writeVisible = (days: number): void => {
		visible = days;
		inner.style.setProperty("--lam-cw-visible", days.toFixed(4));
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
		if (waiting.across !== null) writeVisible(waiting.across);
		if (deliver && inner.isConnected) grid.onSettle(waiting.days, waiting.across);
		release();
	};

	/** Slide the days onto `shift` — and the day width onto `across`, when a pinch
	 *  settled one — then let the grid redraw the window around them. */
	const settle = (target: number, days: number, across: number | null = null): void => {
		dropSettle(false);
		const atRest = target === shift && (across === null || across === visible);
		if (reducedMotion() || atRest) {
			writeShift(target);
			if (across !== null) writeVisible(across);
			if (inner.isConnected) grid.onSettle(days, across);
			release();
			return;
		}
		const from = shift;
		const fromVisible = visible;
		const toVisible = across ?? visible;
		pending = { target, days, across };
		const started = performance.now();
		const step = (now: number): void => {
			const t = Math.min(1, (now - started) / SETTLE_MS);
			const eased = easeOut(t);
			writeShift(from + (target - from) * eased);
			if (across !== null) writeVisible(fromVisible + (toVisible - fromVisible) * eased);
			if (t < 1) {
				frame = window.requestAnimationFrame(step);
				return;
			}
			frame = 0;
			pending = null;
			// The gesture may have outlived the grid it began on.
			if (inner.isConnected) grid.onSettle(days, across);
			release();
		};
		frame = window.requestAnimationFrame(step);
	};

	/* ---------------- two fingers: the hours, or the days across ---------------- */

	/** The pinch as it began: the two spans it may change, and which one it is. */
	let pinch: { axis: PanAxis | null; width: number; height: number; span: number } | null = null;

	const beginPinch = (touches: TouchList): void => {
		const span = pinchSpan(touches);
		pinch = { axis: null, width: span.width, height: span.height, span: 0 };
		tracking = false;
		axis = null;
	};

	const endPinch = (): void => {
		const ended = pinch;
		pinch = null;
		if (!ended || ended.axis === null) return;
		// A pinch is no tap on the day or the block it ended over, however long the
		// fingers were down.
		swallowUntil = Date.now() + TAP_SUPPRESS_MS;
		if (ended.axis !== "days") return;
		// The width settles on a whole number of days, and the days on the nearest
		// whole one; the window is then drawn again around both.
		const across = Math.min(VISIBLE_DAYS_MAX, Math.max(VISIBLE_DAYS_MIN, Math.round(visible)));
		const whole = Math.round(shift);
		settle(whole, whole - buffer, across);
	};

	const movePinch = (evt: TouchEvent): void => {
		const active = pinch;
		if (!active || evt.touches.length < 2) return;
		const span = pinchSpan(evt.touches);
		if (active.axis === null) {
			// Which of the two it is, decided once: a mostly upright pinch is the hours'
			// height, a mostly sideways one the days' width.
			const locked = pinchAxis(span.width - active.width, span.height - active.height);
			if (locked === null) return;
			active.axis = locked;
			active.span = locked === "hours" ? span.height : span.width;
			swallowUntil = Date.now() + TAP_SUPPRESS_MS;
			return;
		}
		const next = active.axis === "hours" ? span.height : span.width;
		const previous = active.span;
		active.span = next;
		if (previous <= 0 || next <= 0) return;
		// Ours, not the browser's: a pinch must not also zoom the whole app.
		if (evt.cancelable) evt.preventDefault();
		if (active.axis === "hours") {
			// The same zoom as the wide grid's: the time under the fingers stays put, and
			// the blocks are re-fitted in place rather than redrawn.
			grid.zoomHours(span.y, next / previous);
			return;
		}
		// Across: the day under the fingers keeps its place, and the redraw waits for
		// the release — a whole pinch is one style write per move.
		const across = Math.min(VISIBLE_DAYS_MAX, Math.max(VISIBLE_DAYS_MIN, visible * (previous / next)));
		const at = span.x - track.getBoundingClientRect().left;
		const nextShift = shiftAtDayWidth(shift, visible, across, track.clientWidth, at);
		writeVisible(across);
		writeShift(clampShift(nextShift, buffer));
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
		const elapsed = evt.timeStamp - lastAt;
		if (elapsed > 0) {
			velocity = elapsed < SAMPLE_MS ? ((touch.clientX - lastX) / elapsed) * 1000 : 0;
			lastX = touch.clientX;
			lastAt = evt.timeStamp;
		}
		dragged = touch.clientX - lockX;
		writeShift(clampShift(startShift - dragged / Math.max(1, dayWidth), buffer));
	};

	const endDrag = (at: number): void => {
		const wasDays = axis === "days";
		axis = null;
		if (!wasDays) {
			// A gesture on the hours: the browser scrolled it, and the days never moved.
			settle(restShift(visible), 0);
			return;
		}
		// The click the drag ends with belongs to the gesture, not to whatever it
		// started over — an hour line would otherwise make an event on the lift.
		swallowUntil = Date.now() + TAP_SUPPRESS_MS;
		// A finger that stopped before it lifted was placing the days, not flicking them.
		const speed = at - lastAt < SAMPLE_MS ? velocity : 0;
		const days = settleDays(dragged, dayWidth, speed, buffer);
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
			holding = true;
			grid.onHold(true);
			grid.onRoom(scroll.clientHeight);
			if (evt.touches.length >= 2) {
				beginPinch(evt.touches);
				return;
			}
			const touch = evt.touches[0];
			if (evt.touches.length === 1 && touch) beginDrag(touch);
			else tracking = false;
		},
		{ passive: true },
	);

	scroll.addEventListener(
		"touchmove",
		(evt) => {
			if (pinch) {
				movePinch(evt);
				return;
			}
			const touch = evt.touches[0];
			if (!tracking || evt.touches.length !== 1 || !touch) return;
			moveDrag(evt, touch);
		},
		{ passive: false },
	);

	const end = (evt: TouchEvent): void => {
		if (pinch && evt.touches.length < 2) endPinch();
		if (evt.touches.length > 0) return;
		const wasTracking = tracking;
		tracking = false;
		// The lift settles the days first; `release` lets the grid be redrawn then.
		if (wasTracking) endDrag(evt.timeStamp);
		else release();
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

	// The room the hours have is what the lowest hour height has to fit 24 into.
	grid.onRoom(scroll.clientHeight);
}
