// Try a change on the picked element: its text, a handful of common styles,
// any other CSS. The change shows live on the page while the comment is being
// written and is undone when the comment posts or is cancelled; what travels
// with the comment is the list of changes (property, from, to), not the page.
import type { StyleChange, TextEdit } from './types';
import { esc } from './types';

type Styled = HTMLElement | SVGElement;
export interface Changes { styles: StyleChange[]; textEdit?: TextEdit }

export interface TweakSession {
	/** the panel, to mount in the composer */
	el: HTMLElement;
	changes(): Changes;
	count(): number;
	/** puts the element back exactly as it was */
	revert(): void;
	/** sets one property from outside the panel (a drag in the Move tool); null
	 *  puts the page's own value back. Silent: the caller redraws. */
	style(prop: string, value: string | null): void;
}

// Any CSS colour → its sRGB bytes, by painting it: computed values come back
// as rgb(), oklch(), color(srgb …) depending on how the page wrote them.
let probe: CanvasRenderingContext2D | null | undefined;
function rgba(color: string): [number, number, number, number] | null {
	if (probe === undefined) {
		const c = document.createElement('canvas');
		c.width = c.height = 1;
		probe = c.getContext('2d', { willReadFrequently: true });
	}
	if (!probe || !CSS.supports('color', color)) return null;
	probe.clearRect(0, 0, 1, 1);
	probe.fillStyle = color;
	probe.fillRect(0, 0, 1, 1);
	const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
	if (!a) return [0, 0, 0, 0];
	// Canvas stores premultiplied alpha: undo it for the channel values.
	const un = (v: number): number => Math.min(255, Math.round((v * 255) / a));
	return [un(r), un(g), un(b), a];
}
const hex = (c: [number, number, number, number]): string =>
	'#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');

// The element's own text, when it is plain: exactly one text node and nothing
// else. Editing that node in place keeps its identity, which a framework that
// rendered it (React holds the node) needs to keep updating it afterwards.
function plainText(target: Element): Text | null {
	const only = target.childNodes.length === 1 ? target.firstChild : null;
	return only && only.nodeType === Node.TEXT_NODE && (only as Text).data.trim() ? only as Text : null;
}

function setInline(target: Styled, prop: string, value: string): void {
	target.style.setProperty(prop, value, 'important');
}

const WEIGHTS: [number, string][] = [[300, 'Light'], [400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extrabold']];
const FIELD_PROPS = ['color', 'background-color', 'font-size', 'font-weight', 'border-radius', 'padding', 'opacity'];

export function openTweaks(target: Styled, onChange: () => void, initial?: Changes): TweakSession {
	const computed = getComputedStyle(target);
	const read = (prop: string): string => computed.getPropertyValue(prop).trim();
	// What the page had inline before any change, per property touched.
	const inline = new Map<string, [string, string]>();
	const from = new Map<string, string>();
	const to = new Map<string, string>();
	const textNode = plainText(target);
	const textFrom = textNode?.data ?? '';
	let textTo: string | null = null;
	let moreProps: string[] = [];

	function set(prop: string, value: string | null): void {
		if (!inline.has(prop)) {
			inline.set(prop, [target.style.getPropertyValue(prop), target.style.getPropertyPriority(prop)]);
			from.set(prop, read(prop));
		}
		if (value === null || value === '') {
			const [v, p] = inline.get(prop) as [string, string];
			if (v) target.style.setProperty(prop, v, p); else target.style.removeProperty(prop);
			to.delete(prop);
		} else {
			setInline(target, prop, value);
			to.set(prop, value);
		}
	}

	const start = {
		color: rgba(read('color')), bg: rgba(read('background-color')),
		size: parseFloat(read('font-size')) || 16, weight: parseInt(read('font-weight'), 10) || 400,
		radius: read('border-radius') || '0px', padding: read('padding') || '0px',
		opacity: Math.round((parseFloat(read('opacity')) || 0) * 100),
	};
	if (Number.isNaN(parseFloat(read('opacity')))) start.opacity = 100;
	const weights = WEIGHTS.some(([w]) => w === start.weight) ? WEIGHTS : [...WEIGHTS, [start.weight, String(start.weight)] as [number, string]].sort((a, b) => a[0] - b[0]);
	const colorText = (c: [number, number, number, number] | null): string =>
		(!c || !c[3] ? 'none' : c[3] < 255 ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.round((c[3] / 255) * 100) / 100})` : hex(c));
	const tag = target.tagName.toLowerCase();

	const el = document.createElement('div');
	el.className = 'tw';
	el.innerHTML = `
		<div class="tw-head"><code class="tw-tag">&lt;${esc(tag)}&gt;</code><button type="button" class="tw-reset" disabled>Reset</button></div>
		${textNode ? `<label class="tw-row tw-wide"><span>Text</span><textarea data-k="text" rows="2" spellcheck="true"></textarea></label>` : ''}
		<label class="tw-row"><span>Text color</span><span class="tw-color"><input type="color" data-k="color-pick" aria-label="Text color picker"><input type="text" data-k="color" spellcheck="false" aria-label="Text color value"></span></label>
		<label class="tw-row"><span>Background</span><span class="tw-color"><input type="color" data-k="bg-pick" aria-label="Background color picker"><input type="text" data-k="bg" spellcheck="false" aria-label="Background color value"></span></label>
		<label class="tw-row"><span>Size</span><span class="tw-unit"><input type="number" data-k="size" min="1" max="400" step="1"><em>px</em></span></label>
		<label class="tw-row"><span>Weight</span><select data-k="weight">${weights.map(([w, n]) => `<option value="${w}">${n} · ${w}</option>`).join('')}</select></label>
		<label class="tw-row"><span>Radius</span><input type="text" data-k="radius" spellcheck="false"></label>
		<label class="tw-row"><span>Padding</span><input type="text" data-k="padding" spellcheck="false"></label>
		<label class="tw-row"><span>Opacity</span><span class="tw-range"><input type="range" data-k="opacity" min="0" max="100" step="1"><output>100%</output></span></label>
		<label class="tw-row tw-wide"><span>More CSS</span><textarea data-k="more" rows="1" spellcheck="false" placeholder="letter-spacing: -0.01em; gap: 12px"></textarea></label>`;
	const f = <T extends HTMLElement = HTMLInputElement>(k: string): T => el.querySelector(`[data-k="${k}"]`) as T;
	const reset = el.querySelector('.tw-reset') as HTMLButtonElement;
	const opacityOut = el.querySelector('output') as HTMLOutputElement;

	function fill(): void {
		if (textNode) f<HTMLTextAreaElement>('text').value = textTo ?? textFrom;
		f('color-pick').value = start.color ? hex(start.color) : '#000000';
		f('color').value = colorText(start.color);
		f('bg-pick').value = start.bg && start.bg[3] ? hex(start.bg) : '#ffffff';
		f('bg').value = colorText(start.bg);
		f('size').value = String(Math.round(start.size * 10) / 10);
		f<HTMLSelectElement>('weight').value = String(start.weight);
		f('radius').value = start.radius;
		f('padding').value = start.padding;
		f('opacity').value = String(start.opacity);
		opacityOut.textContent = `${start.opacity}%`;
		f<HTMLTextAreaElement>('more').value = '';
	}

	function changed(): void {
		reset.disabled = !count();
		onChange();
	}

	function color(prop: string, pick: string, text: string, value: string, fromPicker: boolean): void {
		const v = value.trim();
		const startValue = prop === 'color' ? colorText(start.color) : colorText(start.bg);
		const ok = v === 'none' ? prop !== 'color' : !!v && CSS.supports('color', v);
		f(text).classList.toggle('bad', !fromPicker && !!v && !ok);
		if (!ok) return;
		if (v === startValue) set(prop, null);
		else set(prop, v === 'none' ? 'transparent' : v);
		const c = v === 'none' ? null : rgba(v);
		if (fromPicker) f(text).value = v;
		else if (c && c[3]) f(pick).value = hex(c);
		changed();
	}

	function more(value: string): void {
		const next: [string, string][] = [];
		let bad = false;
		for (const line of value.split(/[;\n]/)) {
			const at = line.indexOf(':');
			if (!line.trim()) continue;
			const prop = line.slice(0, at).trim().toLowerCase(), val = line.slice(at + 1).trim().replace(/\s*!important$/i, '');
			if (at < 1 || !val || !CSS.supports(prop, val)) { bad = true; continue; }
			if (FIELD_PROPS.includes(prop)) continue;
			next.push([prop, val]);
		}
		for (const prop of moreProps) if (!next.some(([p]) => p === prop)) set(prop, null);
		for (const [prop, val] of next) set(prop, val);
		moreProps = next.map(([p]) => p);
		f('more').classList.toggle('bad', bad);
		changed();
	}

	el.addEventListener('input', (e) => {
		const t = e.target as HTMLInputElement;
		const k = t.dataset.k;
		if (k === 'text' && textNode) {
			textNode.data = t.value;
			textTo = t.value === textFrom ? null : t.value;
			changed();
		} else if (k === 'color-pick') color('color', 'color-pick', 'color', t.value, true);
		else if (k === 'color') color('color', 'color-pick', 'color', t.value, false);
		else if (k === 'bg-pick') color('background-color', 'bg-pick', 'bg', t.value, true);
		else if (k === 'bg') color('background-color', 'bg-pick', 'bg', t.value, false);
		else if (k === 'size') {
			const n = parseFloat(t.value);
			if (n > 0) { set('font-size', n === Math.round(start.size * 10) / 10 ? null : `${n}px`); changed(); }
		} else if (k === 'weight') { set('font-weight', Number(t.value) === start.weight ? null : t.value); changed(); }
		else if (k === 'radius' || k === 'padding') {
			const prop = k === 'radius' ? 'border-radius' : 'padding';
			const v = t.value.trim();
			const ok = !!v && CSS.supports(prop, v);
			t.classList.toggle('bad', !!v && !ok);
			if (ok) { set(prop, v === start[k] ? null : v); changed(); }
		} else if (k === 'opacity') {
			const n = Number(t.value);
			opacityOut.textContent = `${n}%`;
			set('opacity', n === start.opacity ? null : String(n / 100));
			changed();
		} else if (k === 'more') more(t.value);
	});
	// The weight menu reports through change in some browsers only.
	f('weight').addEventListener('change', (e) => {
		const v = (e.target as HTMLSelectElement).value;
		set('font-weight', Number(v) === start.weight ? null : v);
		changed();
	});

	function revert(): void {
		for (const prop of [...inline.keys()]) set(prop, null);
		if (textNode && textTo !== null) textNode.data = textFrom;
		textTo = null;
		moreProps = [];
	}
	reset.addEventListener('click', () => {
		revert();
		for (const bad of el.querySelectorAll('.bad')) bad.classList.remove('bad');
		fill();
		changed();
	});

	const count = (): number => to.size + (textTo !== null ? 1 : 0);
	fill();
	// A draft that came back from storage: its changes go back on, the fields show them.
	if (initial) {
		const extra: string[] = [];
		for (const s of initial.styles) {
			if (!CSS.supports(s.prop, s.to)) continue;
			set(s.prop, s.to);
			if (s.prop === 'color') { f('color').value = s.to; const c = rgba(s.to); if (c?.[3]) f('color-pick').value = hex(c); }
			else if (s.prop === 'background-color') { f('bg').value = s.to; const c = rgba(s.to); if (c?.[3]) f('bg-pick').value = hex(c); }
			else if (s.prop === 'font-size') f('size').value = String(parseFloat(s.to) || start.size);
			else if (s.prop === 'font-weight') f<HTMLSelectElement>('weight').value = s.to;
			else if (s.prop === 'border-radius') f('radius').value = s.to;
			else if (s.prop === 'padding') f('padding').value = s.to;
			else if (s.prop === 'opacity') { const n = Math.round(Number(s.to) * 100); f('opacity').value = String(n); opacityOut.textContent = `${n}%`; }
			else { extra.push(`${s.prop}: ${s.to}`); moreProps.push(s.prop); }
		}
		if (extra.length) f<HTMLTextAreaElement>('more').value = extra.join('; ');
		if (initial.textEdit && textNode) {
			textTo = initial.textEdit.to;
			textNode.data = textTo;
			f<HTMLTextAreaElement>('text').value = textTo;
		}
		reset.disabled = !count();
	}

	return {
		el,
		changes: () => ({
			styles: [...to].map(([prop, value]) => ({ prop, from: from.get(prop) ?? '', to: value })),
			textEdit: textTo !== null ? { from: textFrom, to: textTo } : undefined,
		}),
		count,
		revert,
		style: (prop, value) => {
			set(prop, value);
			reset.disabled = !count();
		},
	};
}

// A posted comment's proposal, shown on the page on request. Returns the undo.
export function applyChanges(target: Styled, changes: Changes): () => void {
	const inline = changes.styles.map((s) => [s.prop, target.style.getPropertyValue(s.prop), target.style.getPropertyPriority(s.prop)] as const);
	for (const s of changes.styles) if (CSS.supports(s.prop, s.to)) setInline(target, s.prop, s.to);
	const textNode = changes.textEdit ? plainText(target) : null;
	const textWas = textNode?.data ?? '';
	if (textNode && changes.textEdit) textNode.data = changes.textEdit.to;
	return () => {
		for (const [prop, value, priority] of inline) {
			if (value) target.style.setProperty(prop, value, priority); else target.style.removeProperty(prop);
		}
		if (textNode) textNode.data = textWas;
	};
}

// One line of words for a comment that carries only changes.
export function changeSummary(changes: Changes): string {
	const parts = changes.styles.map((s) => `${s.prop}: ${s.to}`);
	if (changes.textEdit) parts.unshift(`text: "${changes.textEdit.to.trim().slice(0, 120)}"`);
	return parts.length ? `Proposed change: ${parts.join('; ')}` : '';
}
