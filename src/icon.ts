/** A single emoji an event or a task may wear in place of its marker. Pure: the
 *  validation, the stored maps and the recent list, with no DOM and no plugin. */

import { DONE_KEY_SEP } from "./done";

/** How many recently used emoji the picker offers. */
export const RECENT_ICONS_MAX = 12;

/** One grapheme cluster, as `Intl.Segmenter` reports it — typed here so the
 *  module needs no newer lib than the project's. */
interface Segmenter {
	segment(input: string): Iterable<{ segment: string }>;
}

type SegmenterCtor = new (locales?: string, options?: { granularity: "grapheme" }) => Segmenter;

/** The runtime's grapheme segmenter, or `null` where it has none. */
function graphemeSegmenter(): Segmenter | null {
	const ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
	if (typeof ctor !== "function") return null;
	try {
		return new ctor(undefined, { granularity: "grapheme" });
	} catch {
		return null;
	}
}

const segmenter = graphemeSegmenter();

/** A keycap: a digit, `#` or `*`, an optional VS16, then the enclosing keycap. */
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;

/** Two regional indicators: one flag. */
const FLAG = /^[\u{1F1E6}-\u{1F1FF}]{2}$/u;

/** True when `text` is exactly one emoji: one grapheme cluster that is a pictograph,
 *  a flag or a keycap. Whitespace around it is not part of it. */
export function isSingleEmoji(text: string): boolean {
	const trimmed = text.trim();
	if (trimmed === "") return false;
	// A flag and a keycap carry no pictograph of their own, so they are asked first.
	if (KEYCAP.test(trimmed) || FLAG.test(trimmed)) return true;
	let clusters: string[];
	if (segmenter) {
		clusters = [];
		for (const part of segmenter.segment(trimmed)) clusters.push(part.segment);
	} else {
		// No segmenter: the surrogate pairs are graphemes, so a ZWJ sequence is not one.
		clusters = Array.from(trimmed);
	}
	if (clusters.length !== 1) return false;
	return /\p{Extended_Pictographic}/u.test(clusters[0]);
}

/** A stored value as an icon: a single emoji, trimmed, or `undefined` for anything
 *  else — a name, a letter, two emoji, an empty string. */
export function readIcon(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const value = raw.trim();
	return isSingleEmoji(value) ? value : undefined;
}

/** The events' emoji from plugin data, cleaned: only single emoji are kept. */
export function readEventIcons(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		const icon = readIcon(value);
		if (key === "" || icon === undefined) continue;
		out[key] = icon;
	}
	return out;
}

/** The recently used emoji, newest first, one of each, capped. */
export function readRecentIcons(raw: unknown, max: number = RECENT_ICONS_MAX): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const value of raw) {
		const icon = readIcon(value);
		if (icon === undefined || out.includes(icon)) continue;
		out.push(icon);
		if (out.length >= max) break;
	}
	return out;
}

/** `icon` in front of a recent list, once, capped. */
export function pushRecentIcon(
	recent: readonly string[],
	icon: string,
	max: number = RECENT_ICONS_MAX,
): string[] {
	const value = readIcon(icon);
	if (value === undefined) return readRecentIcons(recent, max);
	return [value, ...recent.filter((item) => item !== value)].slice(0, max);
}

/** The `eventIcons` key of one UID in one calendar: the separator is the done
 *  marks' own, because no iCalendar UID may contain one. */
export function eventIconKey(calendarKey: string, uid: string): string {
	return `${calendarKey}${DONE_KEY_SEP}${uid}`;
}

/** The emoji plugin data holds for one UID, or `undefined` when it holds none. */
export function eventIconAt(
	icons: Record<string, string>,
	calendarKey: string,
	uid: string,
): string | undefined {
	return readIcon(icons[eventIconKey(calendarKey, uid)]);
}

/** The emoji without which a value is stored under `key`, in a new map. */
export function withEventIcon(
	icons: Record<string, string>,
	calendarKey: string,
	uid: string,
	icon: string,
): Record<string, string> {
	const next: Record<string, string> = { ...icons };
	const key = eventIconKey(calendarKey, uid);
	const value = readIcon(icon);
	if (value === undefined) delete next[key];
	else next[key] = value;
	return next;
}
