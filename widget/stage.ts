// Width mode, the outside half. The page is shown a second time in a frame of a
// chosen width, so its own breakpoints answer as they would on a phone or a
// tablet. The copy of the widget that boots inside that frame keeps the marks on
// the page and stands its tools in the window around the frame (see `framed` in
// widget.ts); the copy that owns this stage goes quiet until the stage closes.
// This file is the stage itself: the backdrop, the width bar and the handle on
// the frame's edge.

// Marks the frame, and tells the widget inside that it is the framed copy.
export const STAGE_ATTR = 'data-annotate-frame';
// The framed copy's tools, mounted in the window around the frame.
export const STAGE_UI_ID = 'annotate-ui';
// Dispatched on the outer document. exit: the framed copy asks to leave;
// closing: the stage is about to go, so the framed copy saves and clears up.
export const STAGE_EXIT = 'annotate:stage-exit';
export const STAGE_CLOSING = 'annotate:stage-closing';

const W_KEY = 'annotate_stage_w';
const ON_KEY = 'annotate_stage';
const MIN_W = 240, MAX_W = 3840;
// Room kept around the frame: its left margin, the handle, a sliver on the right.
const LEFT = 24, HANDLE = 20, RIGHT = 8;
const PRESETS: [number, string][] = [[320, 'Small phone'], [390, 'Phone'], [430, 'Large phone'], [768, 'Tablet'], [1024, 'Small laptop']];

export const STAGE_HTML = `
<div id="stage" role="region" aria-label="Width mode">
	<div class="st-bar">
		<span class="st-title">Width</span>
		<div class="st-presets" role="group" aria-label="Common widths">
			${PRESETS.map(([w, name]) => `<button type="button" data-w="${w}" aria-pressed="false" title="${name}, ${w} px wide">${w}</button>`).join('')}
		</div>
		<label class="st-field" title="Any width, in pixels"><input id="st-w" type="number" inputmode="numeric" min="${MIN_W}" max="${MAX_W}" step="1" aria-label="Width in pixels"><span>px</span></label>
		<button type="button" id="st-exit" title="Back to the full window">Exit</button>
	</div>
	<div class="st-wrap" id="st-wrap">
		<div class="st-handle" id="st-handle" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Width of the page. Drag, or use the left and right arrow keys." title="Drag to change the width"></div>
	</div>
	<p class="st-note" id="st-note" role="status" hidden></p>
</div>`;

export const STAGE_CSS = `
	/* ---------- width mode: the stage around the frame ---------- */
	:host([data-staged]) > :not(#stage):not(style){display:none!important}
	#stage{position:fixed;inset:0;z-index:6;display:none;background:#E9E8EC;pointer-events:auto;color:var(--ink)}
	#stage.on{display:block}
	.st-bar{position:absolute;left:${LEFT}px;top:12px;display:flex;align-items:center;gap:4px;height:44px;padding:5px;border-radius:999px;
		background:var(--ink);color:#fff;box-shadow:var(--shadow);font-size:13px;line-height:1;white-space:nowrap}
	.st-title{padding:0 8px 0 12px;font-weight:600;color:rgba(255,255,255,.72)}
	.st-presets{display:flex;gap:2px}
	.st-presets button,#st-exit{height:34px;border:none;border-radius:999px;font:inherit;cursor:pointer;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.st-presets button{padding:0 12px;background:none;color:rgba(255,255,255,.82);font-variant-numeric:tabular-nums}
	.st-presets button:hover{background:rgba(255,255,255,.14);color:#fff;transition-duration:.16s}
	.st-presets button:active,#st-exit:active{scale:.96;transition-duration:.08s}
	.st-presets button[aria-pressed="true"]{background:#fff;color:var(--ink)}
	.st-presets button[aria-pressed="true"]:hover{background:rgba(255,255,255,.88)}
	.st-presets button:focus-visible,#st-exit:focus-visible{outline:2px solid #fff;outline-offset:2px}
	.st-field{display:flex;align-items:center;gap:4px;height:34px;margin-left:4px;padding:0 12px;border-radius:999px;cursor:text;
		background:rgba(255,255,255,.1);box-shadow:inset 0 0 0 1px rgba(255,255,255,.2);color:rgba(255,255,255,.72);
		transition:background-color .24s var(--ease-out),box-shadow .24s var(--ease-out)}
	.st-field:hover{background:rgba(255,255,255,.16);box-shadow:inset 0 0 0 1px rgba(255,255,255,.45);transition-duration:.16s}
	.st-field:focus-within{background:rgba(255,255,255,.16);box-shadow:inset 0 0 0 2px #fff;transition-duration:.08s}
	.st-field input{width:36px;height:30px;padding:0;border:none;outline:none;background:none;color:#fff;font:inherit;
		font-variant-numeric:tabular-nums;text-align:right;-moz-appearance:textfield;appearance:textfield}
	.st-field input::-webkit-outer-spin-button,.st-field input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
	#st-exit{margin-left:4px;padding:0 14px;background:rgba(255,255,255,.14);color:#fff;font-weight:600}
	#st-exit:hover{background:rgba(255,255,255,.28);transition-duration:.16s}
	.st-wrap{position:absolute;left:${LEFT}px;top:68px;bottom:16px}
	.st-wrap iframe{display:block;width:100%;height:100%;border:none;border-radius:10px;background:#fff;
		box-shadow:0 0 0 1px rgba(23,22,27,.12),0 18px 44px rgba(23,22,27,.16)}
	.st-handle{position:absolute;left:100%;top:0;bottom:0;width:${HANDLE}px;cursor:ew-resize;touch-action:none;outline:none}
	.st-handle::before{content:'';position:absolute;left:8px;top:50%;width:4px;height:44px;translate:0 -50%;border-radius:99px;
		background:rgba(23,22,27,.3);transition:background-color .24s var(--ease-out),height .24s var(--ease-out)}
	.st-handle:hover::before{background:rgba(23,22,27,.55);height:56px;transition-duration:.16s}
	.st-handle:active::before,#stage.sizing .st-handle::before{background:var(--ink);height:68px;transition-duration:.08s}
	.st-handle:focus-visible::before{outline:2px solid var(--ink);outline-offset:3px}
	#stage.sizing{cursor:ew-resize;user-select:none;-webkit-user-select:none}
	#stage.sizing iframe{pointer-events:none}
	.st-note{position:absolute;left:${LEFT + 16}px;top:84px;max-width:400px;margin:0;padding:14px 16px;border-radius:14px;background:var(--surface);
		color:var(--ink);font-size:14px;line-height:1.45;box-shadow:0 0 0 1px rgba(23,22,27,.1),0 10px 28px rgba(23,22,27,.14)}
	@media (max-width:640px){.st-title{display:none}.st-bar{left:8px}.st-presets button{padding:0 8px}}
	@media (prefers-reduced-motion:reduce){.st-presets button,#st-exit,.st-field,.st-handle::before{transition:none}}
`;

export interface StageHooks {
	$: <T extends HTMLElement = HTMLElement>(sel: string) => T;
	// The stage is about to cover the page: the widget saves what it holds and
	// goes quiet. The frame is made but shows nothing yet.
	entering(frame: HTMLIFrameElement): void;
	// The frame shows a page (again, after each navigation inside it).
	loaded(frame: HTMLIFrameElement): void;
	// The stage is gone: the widget comes back.
	left(): void;
}

export interface Stage {
	open(): void;
	close(): void;
	isOpen(): boolean;
	// A reload of the tab while the stage was up: back into it.
	resume(): void;
}

const stored = (area: 'local' | 'session', key: string): string | null => {
	try { return (area === 'local' ? localStorage : sessionStorage).getItem(key); } catch { return null; }
};
const keep = (area: 'local' | 'session', key: string, value: string | null): void => {
	try {
		const s = area === 'local' ? localStorage : sessionStorage;
		if (value === null) s.removeItem(key); else s.setItem(key, value);
	} catch { /* storage blocked: the choice lasts as long as the page */ }
};

export function createStage(o: StageHooks): Stage {
	const stageEl = o.$('#stage'), wrap = o.$('#st-wrap'), handle = o.$('#st-handle'), note = o.$('#st-note');
	const field = o.$<HTMLInputElement>('#st-w');
	const presets = [...stageEl.querySelectorAll<HTMLButtonElement>('.st-presets button')];
	let frame: HTMLIFrameElement | null = null;
	let width = Number(stored('local', W_KEY)) || 390;
	let prevOverflow = '';
	let bootTimer: ReturnType<typeof setTimeout> | undefined;
	// While a width is being typed the field is left alone.
	let typing = false;
	field.addEventListener('focus', () => { typing = true; });
	field.addEventListener('blur', () => { typing = false; });

	const maxW = (): number => Math.max(MIN_W, innerWidth - LEFT - HANDLE - RIGHT);
	// The width asked for is kept as asked; a window too small for it shows what fits.
	function setW(w: number, save = true): void {
		if (!isFinite(w)) return;
		width = Math.round(Math.min(Math.max(MIN_W, w), MAX_W));
		const shown = Math.min(width, maxW());
		wrap.style.width = shown + 'px';
		if (!typing) field.value = String(shown);
		for (const b of presets) b.setAttribute('aria-pressed', String(Number(b.dataset.w) === shown));
		if (save) keep('local', W_KEY, String(width));
	}
	const say = (text: string): void => {
		note.textContent = text;
		note.hidden = !text;
	};

	function onLoad(): void {
		if (!frame) return;
		let ok = false;
		try { ok = !!frame.contentDocument?.body && frame.contentWindow?.location.href !== 'about:blank'; } catch { /* another site's page */ }
		clearTimeout(bootTimer);
		if (!ok) {
			say('This page cannot be shown in a frame: it refuses frames, or it belongs to another site. Width mode cannot run on it.');
			return;
		}
		say('');
		o.loaded(frame);
		bootTimer = setTimeout(() => {
			if (frame && !document.getElementById(STAGE_UI_ID)) say('Annotate did not start inside the frame, so its tools are missing. Exit width mode and try again.');
		}, 5000);
	}
	const onResize = (): void => setW(width, false);

	function open(): void {
		if (frame) return;
		frame = document.createElement('iframe');
		o.entering(frame);
		frame.setAttribute(STAGE_ATTR, '');
		frame.title = 'The page at the chosen width';
		frame.allow = 'clipboard-write; microphone; display-capture; fullscreen; autoplay';
		frame.addEventListener('load', onLoad);
		frame.src = location.href;
		wrap.prepend(frame);
		say('');
		stageEl.classList.add('on');
		prevOverflow = document.documentElement.style.overflow;
		document.documentElement.style.overflow = 'hidden';
		keep('session', ON_KEY, '1');
		setW(width, false);
		addEventListener('resize', onResize);
	}

	function close(): void {
		if (!frame) return;
		let href = '';
		try { href = frame.contentWindow?.location.href ?? ''; } catch { /* another site's page */ }
		clearTimeout(bootTimer);
		document.dispatchEvent(new Event(STAGE_CLOSING));
		frame.remove();
		frame = null;
		document.getElementById(STAGE_UI_ID)?.remove();
		stageEl.classList.remove('on', 'sizing');
		document.documentElement.style.overflow = prevOverflow;
		keep('session', ON_KEY, null);
		removeEventListener('resize', onResize);
		o.left();
		// The reviewer walked to another page inside the frame: the window follows.
		if (href && href !== 'about:blank' && href !== location.href) location.href = href;
	}

	for (const b of presets) b.addEventListener('click', () => setW(Number(b.dataset.w)));
	// Typed: applied as soon as it is a width, kept on Enter or on leaving the field.
	field.addEventListener('input', () => { if (Number(field.value) >= MIN_W) setW(Number(field.value), false); });
	field.addEventListener('change', () => {
		setW(Number(field.value) || width);
		field.value = String(Math.min(width, maxW()));
	});
	field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); });
	o.$('#st-exit').addEventListener('click', close);
	document.addEventListener(STAGE_EXIT, close);

	// The handle on the frame's right edge. The pointer is captured: a frame
	// under it would otherwise swallow the moves.
	let drag: { px: number; w: number } | null = null;
	handle.addEventListener('pointerdown', (e) => {
		if (e.button !== 0) return;
		e.preventDefault();
		handle.focus({ preventScroll: true });
		drag = { px: e.clientX, w: wrap.offsetWidth };
		handle.setPointerCapture(e.pointerId);
		stageEl.classList.add('sizing');
	});
	handle.addEventListener('pointermove', (e) => { if (drag) setW(Math.min(maxW(), drag.w + e.clientX - drag.px), false); });
	const endDrag = (): void => {
		if (!drag) return;
		drag = null;
		stageEl.classList.remove('sizing');
		setW(width);
	};
	handle.addEventListener('pointerup', endDrag);
	handle.addEventListener('pointercancel', endDrag);
	handle.addEventListener('keydown', (e) => {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		const step = (e.shiftKey ? 50 : 10) * (e.key === 'ArrowLeft' ? -1 : 1);
		setW(Math.min(maxW(), wrap.offsetWidth + step));
	});

	return {
		open, close,
		isOpen: () => !!frame,
		resume: () => { if (stored('session', ON_KEY) === '1') open(); },
	};
}
