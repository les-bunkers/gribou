// Undo and redo for something being drafted: a line of states with a cursor.
// The page draft (widget.ts) and the video note (theater.ts) each keep one.

/** Typing or dragging a slider is many small changes: those less than this far
 *  apart fold into one step. */
const FOLD_MS = 800;

export interface History<T> {
	/** the state the cursor is on */
	at(): T;
	/** A step was just taken: `next` becomes the newest state and what had been
	 *  undone is gone. With `fold`, steps of the same kind in quick succession
	 *  stay one step. A state equal to the current one is no step. */
	push(next: T, fold?: string): void;
	/** Moves the cursor one step back (-1) or forward (1): the state to show, or
	 *  null at either end. */
	step(dir: -1 | 1): T | null;
	/** starts over from `base`: nothing before it, nothing after */
	reset(base: T): void;
}

export function createHistory<T>(base: T, same: (a: T, b: T) => boolean, max = 200): History<T> {
	let states: T[] = [base];
	let at = 0;
	let folding = '';
	let foldedAt = 0;
	return {
		at: () => states[at],
		push(next, fold = '') {
			const now = performance.now();
			if (fold && fold === folding && at > 0 && at === states.length - 1 && now - foldedAt < FOLD_MS) {
				states[at] = next;
				foldedAt = now;
				// Changed and put back within one burst: no step at all.
				if (same(states[at - 1], next)) { states.length = at; at--; folding = ''; }
				return;
			}
			if (same(states[at], next)) return;
			states.length = at + 1;
			states.push(next);
			if (states.length > max) states.shift();
			at = states.length - 1;
			folding = fold;
			foldedAt = now;
		},
		step(dir) {
			const to = states[at + dir];
			if (to === undefined) return null;
			at += dir;
			folding = '';
			return to;
		},
		reset(b) {
			states = [b];
			at = 0;
			folding = '';
		},
	};
}

/** Which way a key press travels: -1 for undo (Ctrl/Cmd+Z), 1 for redo (Ctrl+Y,
 *  Ctrl+Alt+Z, Ctrl/Cmd+Shift+Z), 0 for any other key. The letter is read from
 *  the layout (AZERTY and QWERTZ move Z and Y); a layout with no Latin letter on
 *  the key, or one where Ctrl+Alt turns it into another character, falls back to
 *  the key's position. A real AltGr press is typing, never a shortcut. */
export function undoKey(e: KeyboardEvent): -1 | 0 | 1 {
	if (!(e.ctrlKey || e.metaKey) || e.getModifierState('AltGraph')) return 0;
	const k = e.key.toLowerCase();
	const letter = /^[a-z]$/.test(k);
	const z = k === 'z' || (!letter && e.code === 'KeyZ');
	const y = k === 'y' || (!letter && e.code === 'KeyY');
	if (z) return e.shiftKey || e.altKey ? 1 : -1;
	if (y && !e.shiftKey && !e.altKey) return 1;
	return 0;
}

/** True for a field whose text the browser itself can undo. */
export function typesText(el: HTMLElement | undefined): boolean {
	if (!el) return false;
	if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
	return el.tagName === 'INPUT' && !/^(?:checkbox|radio|range|color|button|submit|reset|file|image|hidden)$/.test((el as HTMLInputElement).type);
}

/** Sets a field's text and leaves the caret where the text changed, as an undo
 *  made by the browser would. */
export function putText(field: HTMLTextAreaElement | HTMLInputElement, text: string): void {
	const old = field.value;
	if (old === text) return;
	const most = Math.min(old.length, text.length);
	let head = 0;
	while (head < most && old[head] === text[head]) head++;
	let tail = 0;
	while (tail < most - head && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
	field.value = text;
	try { field.setSelectionRange(text.length - tail, text.length - tail); } catch { /* a field without a caret */ }
}
