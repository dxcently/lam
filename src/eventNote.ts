/** The note an event's "New note" button creates: its frontmatter, written safely. */

/** True when a value holds a control character — a line break, a NUL, an ESC. */
export function hasControlCharacters(value: string): boolean {
	// eslint-disable-next-line no-control-regex
	return /[\u0000-\u001f\u007f]/.test(value);
}

/** One event note's frontmatter body, or `null` when it must not be written.
 *  The UID comes from outside (a server wrote it), so it is quoted as a YAML
 *  string and refused outright when it carries a line break: frontmatter must
 *  never be able to end early and hand the rest to the note body. */
export function eventNoteFrontmatter(uid: string, date: string): string | null {
	if (hasControlCharacters(uid) || hasControlCharacters(date)) return null;
	return `---\nevent: ${JSON.stringify(uid)}\ndate: ${date}\n---\n\n`;
}
