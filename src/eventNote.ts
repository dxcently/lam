/** The note an event's "New note" button creates: its frontmatter, written safely. */

import { hasControlCharacters } from "./own";

/** One event note's frontmatter, or `null` when it must not be written.
 *  The UID comes from outside (a server wrote it), so it is quoted as a YAML
 *  string and refused outright when it carries a line break: frontmatter must
 *  never be able to end early and hand the rest to the note body. */
export function eventNoteFrontmatter(uid: string, date: string): string | null {
	if (hasControlCharacters(uid) || hasControlCharacters(date)) return null;
	return `---\nevent: ${JSON.stringify(uid)}\ndate: ${date}\n---\n\n`;
}
