/** A day heading's today marker: the whole word when the heading still fits on one
 *  line, its letter when it does not. The heading keeps the colour either way. */
export function todayMark(fitsFull: boolean): string {
	return fitsFull ? "Today" : "T";
}
