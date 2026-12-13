/** Fitting a Lam modal to its content: inline `!important` styles, never a selector. */

import type { Modal } from "obsidian";

/** The empty space below the last row worth trimming, in pixels. */
const MAX_GAP = 32;

/** The content's own bottom padding — the one box that keeps it. */
const CONTENT_PAD = "var(--size-4-4, 16px)";

/** Sets one property with `!important`: what the platform's own rules cannot beat. */
export function important(el: HTMLElement, prop: string, value: string): void {
	el.style.setProperty(prop, value, "important");
}

/** The card is as tall as its content, and scrolls when the content is longer. */
export function fitModalHeight(modal: Modal): void {
	const card = modal.modalEl;
	important(card, "height", "auto");
	important(card, "min-height", "0");
	important(card, "max-height", "85vh");
	important(card, "overflow-y", "auto");
	const content = modal.contentEl;
	important(content, "flex", "0 0 auto");
	important(content, "height", "auto");
	important(content, "min-height", "0");
	important(content, "max-height", "none");
	important(content, "padding-bottom", CONTENT_PAD);
}

/** Size the card now, and trim whatever is still empty once it has been laid out. */
export function fitModal(modal: Modal): void {
	fitModalHeight(modal);
	window.requestAnimationFrame(() => trimModalGap(modal));
}

/**
 * Nothing may stand empty between the last row and the card's bottom edge: every
 * box on the way up is shrunk, without knowing which stylesheet grew it.
 */
function trimModalGap(modal: Modal): void {
	const card = modal.modalEl;
	const content = modal.contentEl;
	if (!card.isConnected) return;
	const last = content.lastElementChild as HTMLElement | null;
	if (last === null) return;
	const gap = card.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
	if (gap <= MAX_GAP) return;
	dropTrailingEmpties(last);
	for (let node: HTMLElement | null = last; node !== null && node !== card; node = node.parentElement) {
		important(node, "min-height", "0");
		important(node, "height", "auto");
		important(node, "flex-grow", "0");
		// A margin the platform's phone rules hang under the row is empty space too.
		important(node, "margin-bottom", "0");
		important(node, "padding-bottom", node === content ? CONTENT_PAD : "0");
	}
	important(card, "min-height", "0");
	important(card, "height", "auto");
	important(card, "flex-grow", "0");
	important(card, "padding-bottom", "0");
}

/** Empty siblings after the last row: Lam's own are removed, anyone else's hidden. */
function dropTrailingEmpties(last: HTMLElement): void {
	const after: Element[] = [];
	for (let node = last.nextElementSibling; node !== null; node = node.nextElementSibling) after.push(node);
	for (const node of after) {
		if (node.textContent?.trim() !== "" || node.childElementCount > 0) continue;
		const own = Array.from(node.classList).some((cls) => cls.startsWith("lam-"));
		if (own) node.remove();
		else if (node instanceof HTMLElement) important(node, "display", "none");
	}
}

/**
 * The title line runs the full width of the card: from the content's own left
 * edge to just before the platform's close button, wrapping as it likes.
 */
export function stretchModalTitle(modal: Modal, titleEl: HTMLElement): void {
	const pad = window.getComputedStyle(modal.contentEl).paddingLeft || "16px";
	for (let node: HTMLElement | null = titleEl; node !== null && node !== modal.modalEl; node = node.parentElement) {
		important(node, "text-align", "left");
		important(node, "margin", "0");
		important(node, "width", "auto");
		important(node, "justify-content", "flex-start");
	}
	important(titleEl, "padding-left", pad);
	important(titleEl, "padding-right", `calc(${pad} + 44px)`);
	for (let node = titleEl.parentElement; node !== null && node !== modal.modalEl; node = node.parentElement) {
		important(node, "padding-left", "0");
	}
}

