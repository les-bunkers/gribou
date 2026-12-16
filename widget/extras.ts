// Styles, markup and icons for the comment tools, the richer composer and the
// video theater. They ride the tokens the main sheet sets on :host, and its
// last rule (reduced motion: no transitions) covers everything here too.

const stroke = (body: string, width = 2): string =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICON = {
	select: stroke('<path d="M5 3.5 18.5 10l-5.6 2.1L10.8 18Z"/><path d="m13.2 13.2 5 5"/>'),
	pen: stroke('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
	arrow: stroke('<path d="M5 19 19 5"/><path d="M9 5h10v10"/>'),
	box: stroke('<rect x="4" y="5" width="16" height="14" rx="2" stroke-dasharray="3.2 3.2"/>'),
	point: stroke('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/>'),
	move: stroke('<path d="M12 3v18"/><path d="M3 12h18"/><path d="m9 6 3-3 3 3"/><path d="m9 18 3 3 3-3"/><path d="m6 9-3 3 3 3"/><path d="m18 9 3 3-3 3"/>'),
	// A hand with its first finger out: the pointer a link gives.
	interact: stroke('<path d="M9 12.5V5.2a1.7 1.7 0 0 1 3.4 0V11"/><path d="M12.4 10.4a1.6 1.6 0 0 1 3.2 0v1.2"/><path d="M15.6 11.3a1.6 1.6 0 0 1 3.2 0v3.4a6.3 6.3 0 0 1-6.3 6.3h-.9a5.6 5.6 0 0 1-4.4-2.1l-3-3.9a1.65 1.65 0 0 1 2.5-2.1L9 15"/>'),
	freeze: stroke('<path d="M12 2.5v19"/><path d="m3.8 7.25 16.4 9.5"/><path d="m20.2 7.25-16.4 9.5"/><path d="m9.3 4.4 2.7 2.5 2.7-2.5"/><path d="m9.3 19.6 2.7-2.5 2.7 2.5"/>'
		+ '<path d="M6.78 5.86 7.59 9.44 4.07 10.53"/><path d="M17.22 5.86 16.41 9.44 19.93 10.53"/><path d="M6.78 18.14 7.59 14.56 4.07 13.47"/><path d="M17.22 18.14 16.41 14.56 19.93 13.47"/>', 1.7),
	text: stroke('<path d="M5 7V5h14v2"/><path d="M12 5v14"/><path d="M9 19h6"/>'),
	mic: stroke('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/>'),
	sliders: stroke('<path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="2"/>'),
	x: stroke('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>'),
	grip: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>',
	clock: stroke('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
	lock: stroke('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', 2.25),
	check: stroke('<path d="M20 6 9 17l-5-5"/>', 2.5),
	film: stroke('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m10 9.2 5 2.8-5 2.8Z"/>'),
	up: stroke('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', 2.4),
	prev: stroke('<path d="M18 6 9 12l9 6Z"/><path d="M6 5v14"/>'),
	next: stroke('<path d="m6 6 9 6-9 6Z"/><path d="M18 5v14"/>'),
	sound: stroke('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5Z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
	muted: stroke('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5Z"/><path d="m16 9.5 5 5"/><path d="m21 9.5-5 5"/>'),
	play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.3v13.4a1 1 0 0 0 1.52.85l10.9-6.7a1 1 0 0 0 0-1.7L9.52 4.45A1 1 0 0 0 8 5.3Z"/></svg>',
	pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4.4" height="15" rx="1.3"/><rect x="13.6" y="4.5" width="4.4" height="15" rx="1.3"/></svg>',
};

const VIS_BUTTONS = `
	<button type="button" role="radio" data-vis="public" aria-checked="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>Everyone</button>
	<button type="button" role="radio" data-vis="private" aria-checked="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>Only me + my AI</button>`;

// Comment-mode tool bar. #pen-exit lives in it: the way out of comment mode
// when the host page hides the button stack. #tl-grip drags the bar off
// whatever it covers. Interact is the one tool that marks nothing: the page
// answers the pointer. #tl-freeze holds the screen as a picture to mark up.
export const TOOLS_HTML = `
<button type="button" id="tl-grip" aria-label="Move the tool bar" title="Drag to move the tool bar. Double-click puts it back.">${ICON.grip}</button>
<div class="tl-seg" role="radiogroup" aria-label="What the pointer does">
	<button type="button" role="radio" data-tool="select" aria-checked="true" title="Select: click an element, drag a box (V)">${ICON.select}<span>Select</span></button>
	<button type="button" role="radio" data-tool="pen" aria-checked="false" title="Draw freehand (D). Shift+click: a straight line from your last point">${ICON.pen}<span>Draw</span></button>
	<button type="button" role="radio" data-tool="arrow" aria-checked="false" title="Arrow (A)">${ICON.arrow}<span>Arrow</span></button>
	<button type="button" role="radio" data-tool="rect" aria-checked="false" title="Box: drag a rectangle, even over text (B)">${ICON.box}<span>Box</span></button>
	<button type="button" role="radio" data-tool="move" aria-checked="false" title="Move: drag an element where it should go (M)">${ICON.move}<span>Move</span></button>
	<button type="button" role="radio" data-tool="interact" aria-checked="false" title="Interact: the page answers the pointer (I). Hold I for a quick pass. C comments on what you point at">${ICON.interact}<span>Interact</span></button>
</div>
<button type="button" id="tl-freeze" aria-pressed="false" aria-label="Freeze the screen" title="Freeze the screen as it is (F). For a hover state: point at it, then press F" hidden>${ICON.freeze}</button>
<button id="pen-exit" type="button">Done</button>`;

export const THEATER_HTML = `
<div class="vt-card" tabindex="-1">
	<div class="vt-body">
		<section class="vt-main" aria-label="Player">
			<div class="vt-stage" id="vt-stage">
				<div class="vt-frame" id="vt-frame">
					<svg id="vt-ink" aria-hidden="true"></svg>
					<div id="vt-hit"></div>
					<div id="vt-pins"></div>
					<div class="vt-spot" id="vt-spot" hidden>
						<textarea id="vt-spot-input" rows="1" placeholder="What should change here?" aria-label="Note for this spot"></textarea>
						<button type="button" id="vt-spot-send" aria-label="Post note" title="Post (Enter)" disabled>${ICON.up}</button>
					</div>
				</div>
				<p class="vt-notice" id="vt-notice" role="status"></p>
			</div>
			<div class="vt-transport" id="vt-transport">
				<button type="button" class="vt-btn" id="vt-play" aria-label="Play" title="Play / pause (Space, or Alt+P while you type)">${ICON.play}</button>
				<span id="vt-time" aria-live="off"><span id="vt-clock"><b id="vt-now">0:00.000</b><span id="vt-len"> / 0:00</span></span><span id="vt-frameno"></span></span>
				<div class="vt-rail">
					<button type="button" class="vt-btn vt-io" id="vt-in" aria-pressed="false" aria-label="Start the note here" title="Start the note here: in point (I, or Alt+I while you type)">In</button>
					<div class="vt-track" id="vt-track" role="slider" tabindex="0" aria-label="Position in the video" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
						<div id="vt-fill"></div>
						<div id="vt-spans"></div>
						<div id="vt-dots"></div>
						<div id="vt-head"></div>
						<div id="vt-tip" role="tooltip"></div>
					</div>
					<button type="button" class="vt-btn vt-io" id="vt-out" aria-pressed="false" aria-label="End the note here" title="End the note here: out point (O, or Alt+O while you type)">Out</button>
				</div>
				<button type="button" class="vt-btn" id="vt-prev" aria-label="Previous note" title="Previous note (↑)">${ICON.prev}</button>
				<button type="button" class="vt-btn" id="vt-next" aria-label="Next note" title="Next note (↓)">${ICON.next}</button>
				<button type="button" class="vt-btn" id="vt-rate" aria-label="Playback speed" title="Playback speed">1×</button>
				<button type="button" class="vt-btn" id="vt-mute" aria-label="Mute" title="Mute (M)">${ICON.sound}</button>
			</div>
		</section>
		<div class="vt-split" id="vt-split" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Width of the notes column" title="Drag to resize. Double-click for the usual width"></div>
		<aside class="vt-side" aria-label="Notes">
			<header class="vt-head">
				<h2 id="vt-name"></h2>
				<div class="vt-tools" role="radiogroup" aria-label="How to mark the frame">
					<button type="button" role="radio" data-vtool="arrow" aria-checked="true" title="Arrow: drag from its tail to its tip">${ICON.arrow}<span>Arrow</span></button>
					<button type="button" role="radio" data-vtool="pen" aria-checked="false" title="Draw freehand. Shift+click: a straight line from your last point">${ICON.pen}<span>Draw</span></button>
					<button type="button" role="radio" data-vtool="rect" aria-checked="false" title="Box: drag a rectangle">${ICON.box}<span>Box</span></button>
				</div>
				<span id="vt-count"></span>
				<button type="button" class="fx-icon" id="vt-exit" aria-label="Close video review" title="Close (Esc)">${ICON.x}</button>
			</header>
			<div id="vt-feed"></div>
			<form id="vt-compose">
				<div class="vis" role="radiogroup" aria-label="Who sees this note">${VIS_BUTTONS}</div>
				<div class="vt-stamps">
					<span class="vt-stamp" id="vt-stamp">${ICON.clock}<span id="vt-stamp-text"></span><input id="vt-manual" aria-label="Time of the note: minutes:seconds, or a stretch like 1:15-1:30" value="0:00" hidden><button type="button" id="vt-unpin" aria-label="Clear the in and out points" title="Clear the in and out points" hidden>${ICON.x}</button></span>
					<span id="vt-marks"></span>
					<span id="vt-hint"></span>
				</div>
				<div class="vt-ref" id="vt-ref" hidden>
					<canvas id="vt-ref-thumb" width="0" height="0" aria-hidden="true"></canvas>
					<span>Reference image</span>
					<button type="button" class="vt-link" id="vt-ref-x">Remove</button>
				</div>
				<div class="fx-box vt-box">
					<textarea id="vt-input" rows="1" placeholder="What should change at this moment?" aria-label="Note"></textarea>
					<div id="vt-dict"></div>
					<button type="button" class="icon-btn" id="vt-mic" aria-label="Dictate" title="Dictate">${ICON.mic}</button>
					<button type="submit" id="vt-send" aria-label="Post note" disabled>${ICON.up}</button>
				</div>
			</form>
		</aside>
	</div>
</div>`;

// Teardrop pin as the Select tool's cursor (hot spot at its tip). A page CSP
// that refuses data: images falls through to crosshair.
const PIN_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 26 26"><path d="M13 2.5a9 9 0 0 1 9 9c0 5-4 9-9 9H5.2a1.2 1.2 0 0 1-1.2-1.2V11.5A9 9 0 0 1 13 2.5Z" fill="#FF4D2E" stroke="#fff" stroke-width="2"/></svg>')}") 4 21,crosshair`;

// The transport on two rows: the timeline between In and Out, the controls under it.
const VT_NARROW = `.vt-transport{height:auto;flex-wrap:wrap;gap:0 4px;padding:0 8px 6px}
		.vt-rail{order:-1;flex-basis:100%}
		.vt-track{height:34px}
		#vt-time{min-width:0;margin-right:auto}`;

export const EXTRA_CSS = `
	/* ---------- comment tools ---------- */
	#overlay.commenting.tool-select{cursor:${PIN_CURSOR}}
	#overlay.commenting.tool-select.text-hover{cursor:text}
	/* Drawing tools own the touch gesture; Select leaves scrolling to the page. */
	#overlay.commenting.tool-pen,#overlay.commenting.tool-arrow,#overlay.commenting.tool-rect,#overlay.commenting.tool-move{touch-action:none}
	#overlay.commenting.tool-move{cursor:move}
	#overlay.commenting.moving{cursor:grabbing}
	/* Interact: the marking surface lets the pointer through, and the page under
	   the marks answers it. Pins, the comment box and video badges keep theirs. */
	#overlay.commenting.tool-interact{pointer-events:none;cursor:auto}
	/* Freeze: the screen as it stood, a picture under the ink, cut to the page's
	   own box (the scrollbar's strip stays the browser's). Its ring says that what
	   shows is no longer the page itself. */
	#fz-still{position:absolute;display:none;overflow:hidden;pointer-events:none}
	#overlay.fz-on #fz-still{display:block}
	#overlay.fz-on{touch-action:none}
	#fz-still canvas{display:block}
	#fz-still::after{content:'';position:absolute;inset:0;box-shadow:inset 0 0 0 3px #8FD3FF,inset 0 0 0 4px rgba(23,22,27,.45)}
	/* A move: dashed ghost where the element stood, then arrow + outline where it stands. */
	#ink path.shape-ghost{stroke-width:2;stroke-dasharray:6 5;fill:rgba(255,77,46,.04)}
	#ink path.shape-move{stroke-width:2.25}
	#ink path.shape-ghost.private{fill:rgba(110,75,232,.05)}
	#ink path.shape-ghost.resolved{fill:none}
	#ink path.shape-pick{stroke-width:2;fill:rgba(255,77,46,.05)}
	#ink path.shape-rect{stroke-width:2;stroke-dasharray:7 5;fill:rgba(255,77,46,.05)}
	#ink path.shape-pick.private,#ink path.shape-rect.private{fill:rgba(110,75,232,.06)}
	#ink path.shape-pick.resolved,#ink path.shape-rect.resolved{fill:none}
	#hoverbox{position:absolute;display:none;pointer-events:none;border-radius:6px;outline:2px solid var(--accent);outline-offset:1px;
		background:rgba(255,77,46,.06);
		transition:left .09s var(--ease-out),top .09s var(--ease-out),width .09s var(--ease-out),height .09s var(--ease-out)}
	#hoverbox.on{display:block}
	#hoverbox.private{outline-color:var(--private);background:rgba(110,75,232,.06)}
	#hoverbox span{position:absolute;left:-3px;bottom:calc(100% + 6px);display:none;align-items:center;gap:5px;height:26px;padding:0 10px;
		border-radius:99px;background:var(--accent-strong);color:#fff;font-size:11.5px;font-weight:600;line-height:1;white-space:nowrap}
	#hoverbox span svg{width:12px;height:12px}
	#hoverbox.video span{display:inline-flex}
	/* No room above a video at the top of the screen: the label sits inside. */
	#hoverbox.in span{bottom:auto;top:8px;left:8px}
	#tools{position:fixed;left:var(--tools-cx,50%);bottom:max(18px,env(safe-area-inset-bottom));translate:-50% 0;display:none;align-items:center;gap:6px;
		padding:5px;border-radius:999px;background:var(--ink);box-shadow:var(--shadow),0 0 0 1px rgba(255,255,255,.24);
		pointer-events:auto;z-index:3}
	#tools.on{display:inline-flex}
	/* Dragged somewhere: left and top come from the script (placeTools). */
	#tools.moved{right:auto;bottom:auto;translate:none}
	#tools.dragging{user-select:none;-webkit-user-select:none}
	#tl-grip{position:relative;flex:none;width:24px;height:36px;margin-right:-4px;padding:0;border:none;border-radius:999px;background:none;
		color:rgba(255,255,255,.56);cursor:grab;display:inline-flex;align-items:center;justify-content:center;touch-action:none;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	#tl-grip::after{content:'';position:absolute;inset:-5px -1px -5px -5px}
	#tl-grip:hover{background:rgba(255,255,255,.14);color:#fff;transition-duration:.16s}
	#tl-grip:active{scale:.94;transition-duration:.08s}
	#tools.dragging #tl-grip{background:rgba(255,255,255,.22);color:#fff;cursor:grabbing}
	#tl-grip:focus-visible{outline:2px solid #fff;outline-offset:2px}
	#tl-grip svg{width:16px;height:16px;pointer-events:none}
	.tl-seg{display:flex;gap:2px}
	.tl-seg button{position:relative;height:36px;padding:0 14px 0 11px;border:none;border-radius:999px;background:none;
		color:rgba(255,255,255,.76);cursor:pointer;display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:500;
		line-height:1;white-space:nowrap;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.tl-seg button::after{content:'';position:absolute;inset:-5px -1px}
	.tl-seg button:hover{background:rgba(255,255,255,.14);color:#fff;transition-duration:.16s}
	.tl-seg button:active{scale:.96;transition-duration:.08s}
	.tl-seg button[aria-checked="true"]{background:#fff;color:var(--ink)}
	.tl-seg button[aria-checked="true"]:hover{background:#E9E8EE;color:var(--ink)}
	.tl-seg button:focus-visible{outline:2px solid #fff;outline-offset:2px}
	.tl-seg button svg{width:16px;height:16px;flex-shrink:0;pointer-events:none}
	/* Move drags the element itself, which a held screen hides. */
	.tl-seg button[aria-disabled="true"],.tl-seg button[aria-disabled="true"]:hover{background:none;color:rgba(255,255,255,.5);cursor:default}
	.tl-seg button[aria-disabled="true"]:active{scale:none}
	/* A switch, not a tool: lit for as long as the screen is held. */
	#tl-freeze{position:relative;flex:none;width:36px;height:36px;padding:0;border:none;border-radius:999px;background:none;
		color:rgba(255,255,255,.76);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	#tl-freeze[hidden]{display:none}
	#tl-freeze::after{content:'';position:absolute;inset:-5px -1px}
	#tl-freeze:hover{background:rgba(255,255,255,.14);color:#fff;transition-duration:.16s}
	#tl-freeze:active{scale:.96;transition-duration:.08s}
	#tl-freeze[aria-pressed="true"]{background:#BFE6FF;color:var(--ink)}
	#tl-freeze[aria-pressed="true"]:hover{background:#A6D9F8;color:var(--ink)}
	#tl-freeze:focus-visible{outline:2px solid #fff;outline-offset:2px}
	#tl-freeze svg{width:16px;height:16px;pointer-events:none}
	#tools #pen-exit{position:static;translate:none;height:36px;padding:0 16px;box-shadow:none;background:var(--accent-strong);font-size:13px;
		transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	#tools #pen-exit:hover{background:var(--accent-ink);transition-duration:.16s}
	#tools #pen-exit:active{scale:.96;transition-duration:.08s}
	#tools #pen-exit:focus-visible{outline:2px solid #fff;outline-offset:2px}
	/* Six tools with their names take about 650px, centred: under 880px that
	   would reach the button stack in the bottom-left corner. Icons only. */
	@media (max-width:880px){.tl-seg button span{display:none}.tl-seg button{padding:0 12px}}
	/* Phone: off the bottom-left corner where the button stack lives, and no
	   wider with six tools than it was with five. */
	@media (max-width:520px){#tools{left:auto;right:12px;translate:none}.tl-seg{gap:0}.tl-seg button{padding:0 9px}}
	/* The narrowest phones: the bar must not run off the screen. */
	@media (max-width:360px){#tl-grip{width:22px}#tools{gap:4px}#tools #pen-exit{padding:0 12px}}
	/* A window this narrow that can still freeze is a desktop one squeezed: F does it. */
	@media (max-width:350px){#tools #tl-freeze{display:none}}

	/* ---------- videos on the page ---------- */
	#vbadges{position:absolute;top:0;left:0}
	.vbadge{position:absolute;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px 0 10px;border:none;border-radius:99px;
		background:var(--ink);color:#fff;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;pointer-events:auto;
		box-shadow:0 0 0 1px rgba(255,255,255,.24),0 4px 14px -4px rgba(23,22,27,.5);
		transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vbadge::after{content:'';position:absolute;inset:-7px -4px}
	.vbadge:hover,.vbadge.hot{background:var(--accent-strong);transition-duration:.16s}
	.vbadge:active{scale:.96;transition-duration:.08s}
	.vbadge svg{width:12px;height:12px;pointer-events:none}
	.vbadge b{min-width:18px;height:18px;margin-right:-5px;padding:0 5px;border-radius:99px;background:var(--accent-strong);font-size:11px;font-weight:600;
		display:inline-flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out)}
	.vbadge:hover b,.vbadge.hot b{background:#fff;color:var(--accent-strong);transition-duration:.16s}

	/* ---------- composer: picked element, tweaks, dictation ---------- */
	.pick-chip{display:flex;align-items:center;gap:7px;min-width:0;margin:0 0 8px;padding:6px 10px;border-radius:8px;background:rgba(23,22,27,.06);
		font-size:11.5px;color:var(--muted)}
	.pick-chip[hidden]{display:none}
	.pick-chip code{flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;font-size:11px;color:var(--ink)}
	.pick-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	/* Several marks in one comment: one chip each; the composer's can be removed,
	   and an element's chip brings its change panel back. */
	.mk-row{display:flex;flex-wrap:wrap;gap:6px;min-width:0;margin:0 0 8px}
	.mk-row[hidden]{display:none}
	.mk-chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;height:28px;padding:0 10px;border:none;border-radius:999px;
		background:rgba(23,22,27,.06);color:#2C2B33;font:inherit;font-size:12px;line-height:1;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.mk-chip svg{width:14px;height:14px;flex-shrink:0}
	.mk-chip .mk-lbl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	.mk-chip code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;font-size:11px}
	.mk-chip.on{background:rgba(255,77,46,.13);color:var(--accent-ink)}
	#popover .mk-chip{padding-right:3px}
	#popover .mk-chip.el{cursor:pointer}
	#popover .mk-chip.el:hover{background:rgba(23,22,27,.11);transition-duration:.16s}
	#popover .mk-chip.el.on:hover{background:rgba(255,77,46,.2)}
	#popover .mk-chip.el:active:not(:has(.mk-x:active)){scale:.96;transition-duration:.08s}
	.mk-x{position:relative;display:inline-grid;place-items:center;width:22px;height:22px;flex-shrink:0;padding:0;border:none;border-radius:50%;
		background:none;color:var(--muted);cursor:pointer;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.mk-x::after{content:'';position:absolute;inset:-4px}
	.mk-x svg{width:12px;height:12px}
	.mk-x:hover{background:rgba(23,22,27,.1);color:var(--ink);transition-duration:.16s}
	.mk-x:active{scale:.9;transition-duration:.08s}
	.mk-x:focus-visible,.mk-chip:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
	/* Before / after screenshots of a comment that proposes a change. */
	.shot.pair{display:grid;gap:1px;background:rgba(0,0,0,.1)}
	.shot.pair figure{position:relative;margin:0;background:#F6F6F4}
	.shot.pair img,.shot.pair canvas,.shot.pair svg{max-height:150px}
	/* The image a reviewer pasted into a video note, under the note's frame. */
	.shot.ref{margin-top:-4px}
	.shot.ref figure{position:relative;margin:0}
	.shot.ref img,.shot.ref canvas{max-height:120px}
	.shot figcaption,.fx-pair figcaption{position:absolute;left:8px;top:8px;padding:4px 8px;border-radius:99px;background:rgba(23,22,27,.78);
		color:#fff;font-size:10.5px;font-weight:600;line-height:1;letter-spacing:.02em;pointer-events:none}
	.fx-pair{display:flex;flex-direction:column;gap:16px;width:100%;max-height:100%}
	.fx-pair figure{position:relative;margin:0;min-height:0;display:flex;justify-content:center}
	#fx-shot .fx-pair img,#fx-shot .fx-pair canvas,#fx-shot .fx-pair svg{max-height:calc((100vh - 220px) / 2)}
	#fx-shot.zoom .fx-pair img,#fx-shot.zoom .fx-pair canvas{max-height:none}
	.mk-row.static{margin:0 0 10px}
	.change-el{margin:6px 0 2px;font-size:11px;color:var(--muted)}
	.change-el:first-of-type{margin-top:0}
	.change-el code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;color:var(--ink)}
	.dictating>textarea{display:none}
	.pop-tools{display:flex;gap:2px;margin-left:-4px}
	.icon-btn{position:relative;width:32px;height:32px;flex-shrink:0;border:none;border-radius:8px;background:none;color:var(--muted);cursor:pointer;
		display:inline-flex;align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.icon-btn[hidden]{display:none}
	.icon-btn::after{content:'';position:absolute;inset:-4px -1px}
	.icon-btn:hover{background:rgba(23,22,27,.07);color:var(--ink);transition-duration:.16s}
	.icon-btn:active{scale:.96;transition-duration:.08s}
	.icon-btn:disabled,.icon-btn:disabled:hover{background:none;color:var(--muted);opacity:.45;cursor:default}
	.icon-btn:disabled:active{scale:none}
	.icon-btn.on{background:var(--accent-soft);color:var(--accent-ink)}
	.private .icon-btn.on{background:var(--private-soft);color:var(--private)}
	.icon-btn svg{width:16px;height:16px;pointer-events:none}
	.icon-btn i{position:absolute;top:-3px;right:-3px;min-width:15px;height:15px;padding:0 4px;border-radius:99px;background:var(--accent-strong);
		color:#fff;font-size:9.5px;font-weight:600;font-style:normal;line-height:15px;text-align:center;font-variant-numeric:tabular-nums}
	.icon-btn i:empty{display:none}
	.dict{display:flex;align-items:center;gap:8px;min-height:64px;padding:8px;border-radius:8px;background:var(--surface);
		box-shadow:inset 0 0 0 1px var(--line)}
	.dict[hidden]{display:none}
	.dict-wave{flex:1;min-width:0;height:30px;color:var(--accent-strong)}
	.private .dict-wave{color:var(--private)}
	.dict-time{min-width:32px;font-size:12px;color:var(--muted);text-align:right;font-variant-numeric:tabular-nums}
	.dict-msg{display:none;flex:1;min-width:0;padding:0 6px;font-size:12.5px;line-height:var(--lh-body);color:var(--muted);text-wrap:pretty}
	.dict:not([data-state="recording"]) .dict-wave,.dict:not([data-state="recording"]) .dict-time,
	.dict:not([data-state="recording"]) .dict-ok,.dict[data-state="note"] .dict-x{display:none}
	.dict:not([data-state="recording"]) .dict-msg{display:block}
	.dict-btn{position:relative;width:32px;height:32px;flex-shrink:0;border:none;border-radius:50%;cursor:pointer;display:inline-flex;
		align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.dict-btn::after{content:'';position:absolute;inset:-4px}
	.dict-btn:active{scale:.96;transition-duration:.08s}
	.dict-btn svg{width:15px;height:15px;pointer-events:none}
	.dict-x{background:rgba(23,22,27,.07);color:var(--ink)}
	.dict-x:hover{background:rgba(23,22,27,.13);transition-duration:.16s}
	.dict-ok{background:var(--ink);color:#fff}
	.dict-ok:hover{background:#3a3942;transition-duration:.16s}
	.pop-msg{margin:8px 0 0;font-size:11.5px;line-height:var(--lh-body);color:var(--accent-ink)}
	.pop-msg:empty{display:none}
	/* Scrolls inside itself on a short screen, so the note field and Post stay reachable. */
	.tw{display:grid;gap:6px;margin:0 0 8px;padding:8px 10px 10px;border-radius:12px;background:rgba(23,22,27,.05);
		max-height:max(170px,calc(100dvh - 330px));overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
	.tw[hidden]{display:none}
	.tw-head{display:flex;align-items:center;justify-content:space-between;min-height:24px}
	.tw-tag{padding:2px 7px;border-radius:6px;background:rgba(23,22,27,.08);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;
		font-size:11.5px;color:var(--ink)}
	.tw-reset{position:relative;border:none;background:none;padding:0;font-size:11.5px;color:var(--muted);cursor:pointer;
		text-decoration:underline;text-underline-offset:2px;transition:color .24s var(--ease-out)}
	.tw-reset::after{content:'';position:absolute;inset:-9px -6px}
	.tw-reset:hover:not(:disabled){color:var(--ink);transition-duration:.16s}
	.tw-reset:active:not(:disabled){color:var(--accent-ink)}
	.tw-reset:disabled{opacity:.45;cursor:default}
	.tw-row{display:grid;grid-template-columns:78px minmax(0,1fr);align-items:center;gap:8px;font-size:12px;color:var(--muted)}
	.tw-row.tw-wide{grid-template-columns:minmax(0,1fr);gap:4px}
	.tw-row input[type="text"],.tw-row input[type="number"],.tw-row select,.tw-row textarea{width:100%;min-width:0;height:28px;
		border:1px solid var(--line);border-radius:7px;padding:0 8px;font-size:12px;font-family:inherit;color:var(--ink);background:var(--surface);
		transition:border-color .24s var(--ease-out)}
	.tw-row input[type="text"]:hover,.tw-row input[type="number"]:hover,.tw-row select:hover,.tw-row textarea:hover{border-color:rgba(23,22,27,.28);transition-duration:.16s}
	.tw-row textarea{height:auto;min-height:30px;padding:6px 8px;line-height:var(--lh-body);resize:vertical}
	.tw-row input[type="text"]:focus,.tw-row input[type="number"]:focus,.tw-row select:focus,.tw-row textarea:focus{outline:2px solid var(--accent);border-color:transparent}
	.tw-row [data-k="more"],.tw-row [data-k="color"],.tw-row [data-k="bg"],.tw-row [data-k="radius"],.tw-row [data-k="padding"]{
		font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;font-size:11.5px}
	.tw-row .bad{border-color:var(--accent-strong);color:var(--accent-ink)}
	/* The composer styles its own textarea by id: the panel's fields answer back. */
	#popover .tw textarea{min-height:30px;padding:6px 8px;border-radius:7px;font-size:12px;line-height:var(--lh-body)}
	#popover .tw textarea:focus{outline:2px solid var(--accent);border-color:transparent}
	.tw-color{display:flex;align-items:center;gap:6px}
	.tw-color input[type="color"]{width:28px;height:28px;flex-shrink:0;padding:0;border:1px solid var(--line);border-radius:7px;background:var(--surface);
		cursor:pointer;transition:border-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.tw-color input[type="color"]:hover{border-color:rgba(23,22,27,.28);transition-duration:.16s}
	.tw-color input[type="color"]:active{scale:.94;transition-duration:.08s}
	.tw-color input[type="color"]::-webkit-color-swatch-wrapper{padding:3px}
	.tw-color input[type="color"]::-webkit-color-swatch{border:none;border-radius:4px}
	.tw-unit{position:relative;display:block}
	/* No native spinner: it lands on the unit. Arrow keys still step the value. */
	.tw-unit input{padding-right:26px;appearance:textfield;-moz-appearance:textfield}
	.tw-unit input::-webkit-inner-spin-button,.tw-unit input::-webkit-outer-spin-button{appearance:none;-webkit-appearance:none;margin:0}
	.tw-unit em{position:absolute;right:9px;top:50%;translate:0 -50%;font-style:normal;font-size:11px;color:var(--muted);pointer-events:none}
	.tw-range{display:flex;align-items:center;gap:8px}
	.tw-range input{flex:1;min-width:0;height:28px;accent-color:var(--accent-strong);cursor:pointer}
	.tw-range output{min-width:36px;text-align:right;color:var(--ink);font-variant-numeric:tabular-nums}

	/* ---------- sidebar: proposed changes, video notes ---------- */
	.changes{margin:0 0 10px;padding:8px 10px 9px;border-radius:8px;background:rgba(23,22,27,.05)}
	.changes-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;font-size:11px;font-weight:600;color:var(--muted)}
	.changes-head button{position:relative;border:none;background:none;padding:0;font-size:11.5px;font-weight:500;color:var(--accent-ink);cursor:pointer;
		text-decoration:underline;text-underline-offset:2px;transition:color .24s var(--ease-out)}
	.changes-head button::after{content:'';position:absolute;inset:-10px -6px}
	.changes-head button:hover{color:var(--ink);transition-duration:.16s}
	.changes-head button:active{color:var(--accent-strong)}
	.changes-head button[aria-pressed="true"]{color:var(--resolved-ink);font-weight:600}
	.change{display:flex;gap:6px;min-width:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;font-size:11.5px;line-height:1.6;color:#2C2B33}
	.change b{flex-shrink:0;font-weight:600;color:var(--ink)}
	.change s{min-width:0;max-width:38%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
	.change span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--resolved-ink)}
	.changes .diff{margin-top:6px;background:var(--surface)}
	.vshot{position:relative;display:block;width:100%;min-height:44px;margin:0 0 10px;padding:0;border:none;border-radius:8px;overflow:hidden;background:#17161B;
		cursor:pointer;text-align:left;outline:1px solid rgba(0,0,0,.1);outline-offset:-1px;transition:scale .24s var(--ease-out)}
	.vshot:active{scale:.985;transition-duration:.08s}
	.vshot img{display:block;width:100%;max-height:200px;object-fit:contain;transition:opacity .24s var(--ease-out)}
	.vshot:hover img{opacity:.82;transition-duration:.16s}
	.vshot .vtime{position:absolute;left:8px;bottom:8px;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px 0 8px;border-radius:99px;
		background:rgba(23,22,27,.82);color:#fff;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;
		transition:background-color .24s var(--ease-out)}
	.vshot:hover .vtime{background:var(--accent-strong);transition-duration:.16s}
	.vshot .vtime svg{width:11px;height:11px}
	.vshot .vtime i{margin-left:2px;font-style:normal;font-weight:500;color:rgba(255,255,255,.74);transition:color .24s var(--ease-out)}
	.vshot:hover .vtime i{color:#fff;transition-duration:.16s}
	.vthumb{position:relative;display:block;margin:0 auto;width:min(100%,calc(200px*var(--a,1.7778)));aspect-ratio:var(--a,1.7778)}
	.vthumb img,.vthumb canvas{position:absolute;inset:0;display:block;width:100%;height:100%;max-height:none;object-fit:cover}
	.vink{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
	.vink path{fill:none;stroke:var(--accent);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
	.vink path.private{stroke:#9B82FF}
	.vink path.resolved{stroke:#4CC38A}
	.vink path.shape-rect{stroke-width:2;stroke-dasharray:6 4}
	.vdot{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border:2px solid #fff;border-radius:50%;background:var(--accent);
		box-shadow:0 1px 4px rgba(0,0,0,.5);pointer-events:none}
	.vdot.private{background:#9B82FF}
	.vdot.resolved{background:#4CC38A}
	.vshot .vname{display:none}
	.vshot.bare{display:flex;align-items:center;gap:8px;height:44px;padding:0 12px 0 8px;background:rgba(23,22,27,.06);color:var(--ink);font-size:12px;outline:none}
	.vshot.bare .vthumb{display:none}
	.vshot.bare .vtime{position:static;flex-shrink:0}
	.vshot.bare .vname{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
	#fx-shot .vshot{width:min(100%,900px);margin:0;border-radius:12px}
	#fx-shot .vshot .vthumb{width:min(100%,calc(64vh*var(--a,1.7778)))}
	#fx-shot .vshot img{max-height:none;border-radius:0;box-shadow:none;cursor:pointer}
	/* The focus view frames a lone svg as a snapshot; inside a video shot the svgs are its ink and its clock. */
	#fx-shot .vshot svg{width:auto;height:auto;max-width:none;max-height:none;aspect-ratio:auto;border-radius:0;background:none;outline:none;box-shadow:none;cursor:inherit}
	#fx-shot .vshot .vink{width:100%;height:100%}
	#fx-shot .vshot .vtime svg{width:11px;height:11px}

	/* ---------- video theater ---------- */
	#theater{position:fixed;inset:0;z-index:7;display:flex;justify-content:center;padding:16px;background:rgba(23,22,27,0);visibility:hidden;pointer-events:auto;
		transition:background-color .16s ease-in,visibility 0s linear .16s}
	#theater.open{visibility:visible;background:rgba(23,22,27,.45);transition:background-color .24s var(--ease-out),visibility 0s}
	/* As wide as the video needs (--vt-card, set by the theater's layout), centred.
	   The card paints no surface of its own: the player and the notes each draw
	   theirs out to the card's corners, so no light pixel of one shows along the
	   rounded edge of the other at a fractional display scale. --vt-r is the
	   card's corner; the frame inside the player's 16px margin takes --vt-fr. */
	.vt-card{--vt-r:28px;--vt-fr:calc(var(--vt-r) - 16px);flex:0 1 auto;width:var(--vt-card,100%);min-width:0;min-height:0;display:flex;flex-direction:column;
		box-shadow:0 0 0 1px rgba(23,22,27,.07),0 2px 6px -2px rgba(23,22,27,.08),0 12px 32px -10px rgba(23,22,27,.16),0 32px 64px -28px rgba(23,22,27,.2);
		border-radius:var(--vt-r);overflow:hidden;outline:none;--muted:#56555D;opacity:0;scale:.985;transition:opacity .14s ease-in,scale .14s ease-in}
	#theater.open .vt-card{opacity:1;scale:1;transition:opacity .26s var(--ease-out),scale .26s var(--ease-out)}
	/* The notes column's own top row: the video's name when there is room, the
	   marking tools, the count, the way out. 10px right: the 36px close button
	   sits as far from the side as from the top. */
	.vt-head{display:flex;align-items:center;gap:12px;height:56px;flex-shrink:0;padding:0 10px 0 12px;border-bottom:1px solid rgba(23,22,27,.07)}
	#vt-name{flex:1;min-width:0;margin:0 0 0 4px;font-size:13px;line-height:1.3;font-weight:var(--w-head);letter-spacing:0;color:var(--ink);
		overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	#vt-count{margin-left:auto;font-size:12px;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
	.vt-tools{display:flex;gap:2px;padding:2px;border-radius:10px;background:rgba(23,22,27,.06)}
	.vt-tools button{position:relative;height:30px;padding:0 11px 0 9px;border:none;border-radius:8px;background:none;color:var(--muted);cursor:pointer;
		display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),box-shadow .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-tools button::after{content:'';position:absolute;inset:-7px 0}
	.vt-tools button:hover{background:rgba(23,22,27,.07);color:var(--ink);transition-duration:.16s}
	.vt-tools button:active{scale:.96;transition-duration:.08s}
	.vt-tools button[aria-checked="true"]{background:var(--surface);color:var(--ink);box-shadow:var(--ring)}
	.vt-tools button[aria-checked="true"]:hover{background:#F1F0F5}
	.vt-tools button svg{width:14px;height:14px;flex-shrink:0;pointer-events:none}
	.vt-body{position:relative;flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) var(--vt-side,min(400px,36vw))}
	.vt-main{min-width:0;min-height:0;display:flex;flex-direction:column;background:#131217;color:#fff;border-radius:var(--vt-r) 0 0 var(--vt-r)}
	/* The line between the player and the notes: drag it, or focus it and use the
	   arrow keys. 14px wide over the seam, so it is easy to catch. */
	.vt-split{position:absolute;top:0;bottom:0;right:calc(var(--vt-side,min(400px,36vw)) - 7px);z-index:3;width:14px;cursor:col-resize;touch-action:none;outline:none}
	.vt-split::before{content:'';position:absolute;top:0;bottom:0;left:6px;width:2px;background:var(--accent);opacity:0;
		transition:opacity .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-split::after{content:'';position:absolute;top:50%;left:5px;width:4px;height:36px;margin-top:-18px;border-radius:99px;background:#8F8E98;
		box-shadow:0 0 0 1px rgba(19,18,23,.3);transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-split:hover::before,.vt-split:focus-visible::before,.vt-split.dragging::before{opacity:1;transition-duration:.16s}
	.vt-split:hover::after,.vt-split:focus-visible::after{background:var(--accent);scale:1 1.2;transition-duration:.16s}
	.vt-split.dragging::before{scale:2 1;transition-duration:.08s}
	.vt-split.dragging::after{background:var(--accent-strong);scale:1.5 .9;transition-duration:.08s}
	.vt-card[data-vis="private"] .vt-split::before,.vt-card[data-vis="private"] .vt-split:hover::after,
	.vt-card[data-vis="private"] .vt-split:focus-visible::after{background:var(--private)}
	.vt-card[data-vis="private"] .vt-split.dragging::after{background:var(--private-strong)}
	.vt-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
	/* The frame does not clip: a pin near the top edge stands above it. */
	.vt-frame{position:relative;flex:none;border-radius:var(--vt-fr);background:#000;
		box-shadow:0 0 0 1px rgba(255,255,255,.09),0 24px 60px -24px rgba(0,0,0,.8)}
	.vt-frame>video,.vt-frame>iframe{position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:var(--vt-fr);display:block;background:#000}
	.vt-frame>video{object-fit:contain}
	#vt-ink{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
	#vt-ink path{fill:none;stroke:var(--accent);stroke-width:3.5;stroke-linecap:round;stroke-linejoin:round;
		filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
	#vt-ink path.private{stroke:#9B82FF}
	#vt-ink path.resolved{stroke:#4CC38A;opacity:.7}
	#vt-ink path.shape-rect{stroke-width:2.5;stroke-dasharray:8 6}
	/* Shift with the pen: the straight line the next click would draw. */
	#vt-ink path.ghost{stroke-width:2;stroke-dasharray:1 7;filter:drop-shadow(0 1px 1px rgba(0,0,0,.7))}
	/* A mark's chip under the pointer: its mark stands out, the others step back. */
	#vt-ink.picking path:not(.hot),#vt-pins.picking .pin.draft:not(.hot){opacity:.28}
	#vt-hit{position:absolute;inset:0;cursor:crosshair;touch-action:none}
	#theater.failed #vt-hit{display:none}
	#vt-pins{position:absolute;inset:0;pointer-events:none}
	/* The spot a new note points at, before it has a number. */
	#vt-pins .pin.draft{width:18px;height:18px;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none;cursor:default}
	/* A note with several marks: its number stands on the first, the other points are dots. */
	#vt-pins .pt{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border:2px solid #fff;border-radius:50%;background:var(--accent);
		box-shadow:0 1px 4px rgba(0,0,0,.5)}
	#vt-pins .pt.private{background:#9B82FF}
	#vt-pins .pt.resolved{background:#4CC38A}
	.vt-notice{position:absolute;left:50%;top:14px;translate:-50% 0;width:max-content;max-width:calc(100% - 40px);margin:0;padding:8px 14px;
		border-radius:10px;background:rgba(0,0,0,.78);color:#fff;font-size:12.5px;line-height:1.45;text-align:center;text-wrap:pretty}
	.vt-notice:empty{display:none}
	/* A note written on the frame itself, beside the mark it is about. The same
	   words as the composer's box: either one posts them. */
	.vt-spot{position:absolute;left:0;top:0;z-index:2;width:264px;max-width:calc(100% - 16px);display:flex;align-items:flex-end;gap:6px;padding:5px 5px 5px 12px;
		border-radius:16px;background:#fff;color:var(--ink);box-shadow:0 0 0 1px rgba(23,22,27,.14),0 12px 28px -8px rgba(0,0,0,.65);
		transition:box-shadow .24s var(--ease-out)}
	.vt-spot[hidden]{display:none}
	.vt-spot:hover{box-shadow:0 0 0 1px rgba(23,22,27,.34),0 12px 28px -8px rgba(0,0,0,.65);transition-duration:.16s}
	.vt-spot:focus-within{box-shadow:0 0 0 2px var(--accent),0 12px 28px -8px rgba(0,0,0,.65);transition-duration:.08s}
	.vt-card[data-vis="private"] .vt-spot:focus-within{box-shadow:0 0 0 2px var(--private),0 12px 28px -8px rgba(0,0,0,.65)}
	#vt-spot-input{flex:1;min-width:0;border:none;outline:none;resize:none;background:none;padding:5px 0;font-size:14px;line-height:var(--lh-body);color:var(--ink);
		max-height:120px;font-family:inherit}
	/* 11px on both sides: the play button sits as far from the left edge as from the bottom one. */
	.vt-transport{display:flex;align-items:center;gap:8px;height:64px;flex-shrink:0;padding:0 14px 0 11px}
	#theater.failed .vt-transport{display:none}
	.vt-btn{position:relative;width:38px;height:38px;flex-shrink:0;border:none;border-radius:50%;background:none;color:rgba(255,255,255,.84);
		cursor:pointer;display:inline-flex;align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-btn::after{content:'';position:absolute;inset:-3px}
	.vt-btn:hover:not(:disabled){background:rgba(255,255,255,.14);color:#fff;transition-duration:.16s}
	.vt-btn:active:not(:disabled){scale:.94;transition-duration:.08s}
	.vt-btn:disabled{opacity:.35;cursor:default}
	.vt-btn:focus-visible,.vt-track:focus-visible{outline:2px solid #fff;outline-offset:2px}
	.vt-btn svg{width:18px;height:18px;pointer-events:none}
	#vt-play{width:42px;height:42px;background:#fff;color:#131217}
	#vt-play:hover{background:#DEDDE3;color:#131217}
	#vt-play svg{width:20px;height:20px}
	/* The clock to the millisecond, the frame under it once the frame rate is known. */
	#vt-time{display:flex;flex-direction:column;justify-content:center;gap:4px;min-width:128px;padding-left:4px;line-height:1;white-space:nowrap;
		font-variant-numeric:tabular-nums}
	#vt-clock{font-size:12.5px;color:rgba(255,255,255,.74)}
	#vt-now{font-weight:600;color:#fff}
	#vt-frameno{font-size:11px;color:rgba(255,255,255,.7)}
	#vt-frameno:empty{display:none}
	#vt-rate{width:auto;min-width:44px;padding:0 9px;border-radius:99px;font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums}
	/* In and Out stand at the two ends of the timeline they cut. */
	.vt-rail{flex:1;min-width:0;display:flex;align-items:center;gap:4px}
	.vt-io{width:auto;min-width:40px;padding:0 10px;border-radius:99px;font-size:12.5px;font-weight:600}
	.vt-io[aria-pressed="true"],.vt-io[aria-pressed="true"]:hover:not(:disabled){background:var(--accent-strong);color:#fff}
	.vt-io[aria-pressed="true"]:hover:not(:disabled){background:var(--accent-ink)}
	.vt-card[data-vis="private"] .vt-io[aria-pressed="true"]{background:var(--private)}
	.vt-card[data-vis="private"] .vt-io[aria-pressed="true"]:hover:not(:disabled){background:var(--private-strong)}
	.vt-track{position:relative;flex:1;min-width:60px;height:38px;margin:0 4px;border-radius:8px;cursor:pointer;touch-action:none}
	.vt-track::before{content:'';position:absolute;left:0;right:0;top:50%;height:4px;translate:0 -50%;border-radius:99px;
		background:rgba(255,255,255,.22);transition:height .24s var(--ease-out)}
	#vt-fill{position:absolute;left:0;top:50%;width:0;height:4px;translate:0 -50%;border-radius:99px;background:#fff;pointer-events:none;
		transition:height .24s var(--ease-out)}
	.vt-track:hover::before,.vt-track:hover #vt-fill,.vt-track.scrubbing::before,.vt-track.scrubbing #vt-fill{height:6px;transition-duration:.16s}
	#vt-head{position:absolute;left:0;top:50%;width:14px;height:14px;margin-left:-7px;translate:0 -50%;border-radius:50%;background:#fff;
		box-shadow:0 1px 4px rgba(0,0,0,.55);pointer-events:none;transition:scale .24s var(--ease-out)}
	.vt-track.scrubbing #vt-head{scale:1.2;transition-duration:.08s}
	.vt-dot{position:absolute;top:50%;width:13px;height:13px;margin-left:-6.5px;translate:0 -50%;padding:0;border:2px solid #131217;border-radius:50%;
		background:var(--accent);cursor:pointer;transition:scale .24s var(--ease-out),box-shadow .24s var(--ease-out)}
	.vt-dot::after{content:'';position:absolute;inset:-9px -4px}
	.vt-dot:hover{scale:1.4;transition-duration:.16s}
	.vt-dot:active{scale:1.15;transition-duration:.08s}
	.vt-dot.private{background:#9B82FF}
	.vt-dot.resolved{background:#4CC38A}
	.vt-dot.on{scale:1.3;box-shadow:0 0 0 2px #fff}
	.vt-dot:focus-visible{outline:2px solid #fff;outline-offset:2px}
	/* A note that covers a stretch: a bracket over the line, from its in point to
	   its out point. The one being written is filled. */
	#vt-spans{position:absolute;inset:0;pointer-events:none}
	.vt-span{position:absolute;top:calc(50% - 13px);height:11px;min-width:3px;box-sizing:border-box;border:2px solid var(--accent);border-bottom:0;
		border-radius:4px 4px 0 0;opacity:.62}
	.vt-span.private{border-color:#9B82FF}
	.vt-span.resolved{border-color:#4CC38A}
	.vt-span.on{opacity:1}
	.vt-span.draft{opacity:1;background:rgba(255,77,46,.34)}
	.vt-span.draft.private{background:rgba(155,130,255,.34)}
	/* Only one end set so far: a flag that opens toward the missing one. */
	.vt-span.open{width:9px;border-right:0;border-radius:4px 0 0 0;background:none}
	.vt-span.close{width:9px;translate:-100% 0;border-left:0;border-radius:0 4px 0 0;background:none}
	#vt-tip{position:absolute;bottom:calc(100% - 2px);left:0;translate:-50% 0;max-width:280px;padding:6px 10px;border-radius:8px;background:#fff;
		color:var(--ink);font-size:12px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;
		box-shadow:0 6px 20px -6px rgba(0,0,0,.6);opacity:0;visibility:hidden;transition:opacity .12s ease-in,visibility 0s linear .12s}
	#vt-tip.on{opacity:1;visibility:visible;transition:opacity .16s var(--ease-out),visibility 0s}
	#vt-tip b{margin-right:6px;font-weight:600;font-variant-numeric:tabular-nums}
	.vt-side{min-width:0;min-height:0;display:flex;flex-direction:column;background:rgba(255,255,255,.9);
		-webkit-backdrop-filter:var(--glass-blur);backdrop-filter:var(--glass-blur);box-shadow:inset 0 0 0 1px rgba(255,255,255,.55);
		border-radius:0 var(--vt-r) var(--vt-r) 0}
	#vt-feed{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(23,22,27,.22) transparent;padding:12px}
	.vt-empty{margin:0;padding:36px 20px;font-size:13px;line-height:var(--lh-body);color:var(--muted);text-align:center;text-wrap:balance}
	.vt-note{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px;margin-bottom:8px;padding:10px 12px;border-radius:16px;
		background:rgba(255,255,255,.74);box-shadow:var(--ring);cursor:pointer;
		transition:box-shadow .24s var(--ease-out),background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-note:last-child{margin-bottom:0}
	.vt-note:hover{box-shadow:0 0 0 1px rgba(255,77,46,.45),0 2px 8px -2px rgba(23,22,27,.1);transition-duration:.16s}
	.vt-note:active:not(:has(button:active,input:active,textarea:active)){scale:.985;transition-duration:.08s}
	.vt-note.private{box-shadow:0 0 0 1px rgba(110,75,232,.32),0 1px 2px -1px rgba(0,0,0,.06),0 2px 4px rgba(0,0,0,.04)}
	.vt-note.now{background:#FFF1EC}
	.vt-note.private.now{background:#F1EDFE}
	.vt-note.on{background:#fff;box-shadow:0 0 0 1.5px var(--accent),0 4px 12px -4px rgba(255,77,46,.25)}
	.vt-note.private.on{box-shadow:0 0 0 1.5px var(--private),0 4px 12px -4px rgba(110,75,232,.25)}
	.vt-note.resolved:not(.on){opacity:.66}
	.vt-chip{position:relative;align-self:start;height:24px;padding:0 9px;border:none;border-radius:99px;background:var(--accent-soft);color:var(--accent-ink);
		font-size:12px;font-weight:600;line-height:1;cursor:pointer;font-variant-numeric:tabular-nums;
		transition:background-color .24s var(--ease-out),color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-chip::after{content:'';position:absolute;inset:-8px -3px}
	.vt-chip:hover{background:var(--accent-strong);color:#fff;transition-duration:.16s}
	.vt-chip:active{scale:.94;transition-duration:.08s}
	.vt-note.private .vt-chip{background:var(--private-soft);color:var(--private)}
	.vt-note.private .vt-chip:hover{background:var(--private);color:#fff}
	.vt-note.resolved .vt-chip{background:rgba(44,156,106,.14);color:var(--resolved-ink)}
	.vt-note.resolved .vt-chip:hover{background:var(--resolved-ink);color:#fff}
	/* A stretch stacks its in point over its out point; the frames sit under the chip. */
	.vt-when{display:grid;justify-items:start;align-content:start;gap:5px}
	.vt-chip.range{display:grid;gap:5px;height:auto;padding:6px 9px;border-radius:12px;text-align:left}
	.vt-frames{padding-left:9px;font-size:11px;line-height:1.2;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
	.vt-note-head{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:11.5px;color:var(--muted)}
	.vt-note-head b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;color:var(--ink)}
	.vt-note-head span{white-space:nowrap}
	.vt-note-head .t-num{margin-left:auto}
	.vt-note-text{margin:3px 0 0;font-size:13.5px;line-height:var(--lh-body);color:#2C2B33;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	/* The image pasted into a note: small under its words, full width on a click. */
	.vt-refimg{display:block;max-width:100%;margin:8px 0 0;padding:0;border:none;border-radius:10px;background:#F6F6F4;overflow:hidden;cursor:zoom-in;
		outline:1px solid rgba(23,22,27,.12);outline-offset:-1px;transition:outline-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-refimg img,.vt-refimg canvas{display:block;width:auto;height:auto;max-width:100%;max-height:96px}
	.vt-refimg.big{cursor:zoom-out}
	.vt-refimg.big img,.vt-refimg.big canvas{width:100%;max-height:none}
	.vt-refimg:hover{outline-color:rgba(255,77,46,.7);transition-duration:.16s}
	.vt-refimg:active{scale:.98;transition-duration:.08s}
	.vt-refimg:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
	.vt-note.private .vt-refimg:hover{outline-color:rgba(110,75,232,.7)}
	.vt-more{margin-top:4px;font-size:11.5px;color:var(--muted)}
	.vt-replies{display:grid;gap:8px;margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)}
	.vt-reply{font-size:12.5px;line-height:var(--lh-body);color:#2C2B33}
	.vt-reply b{font-weight:600;color:var(--ink)}
	.vt-reply span{font-size:11px;color:var(--muted)}
	.vt-reply p{margin:1px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
	.vt-acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
	.vt-acts .reply-input{flex:1 1 96px;min-width:0;background:var(--surface);color:var(--ink);font-family:inherit;transition:border-color .24s var(--ease-out)}
	.vt-acts .reply-input:hover{border-color:rgba(23,22,27,.28);transition-duration:.16s}
	.vt-links{display:inline-flex;align-items:center;gap:12px;margin-left:auto;white-space:nowrap}
	/* The quiet actions of a note: Edit, Delete, Cancel. */
	.vt-link{position:relative;border:none;background:none;padding:0;font-size:11.5px;color:var(--muted);cursor:pointer;text-decoration:underline;
		text-underline-offset:2px;transition:color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-link::after{content:'';position:absolute;inset:-10px -4px}
	.vt-link:hover{color:var(--ink);transition-duration:.16s}
	.vt-link:active{color:var(--accent-strong);scale:.96;transition-duration:.08s}
	.vt-link.danger-armed{color:var(--accent-ink);font-weight:600}
	/* A note's text while its author rewrites it. */
	.vt-edit{display:block;width:100%;min-height:56px;margin:6px 0 0;padding:8px 10px;border:1px solid var(--line);border-radius:10px;
		background:var(--surface);color:var(--ink);font-size:13.5px;line-height:var(--lh-body);resize:none;
		scrollbar-width:thin;scrollbar-color:rgba(23,22,27,.22) transparent;transition:border-color .24s var(--ease-out)}
	.vt-edit:hover{border-color:rgba(23,22,27,.28);transition-duration:.16s}
	.vt-edit:focus{outline:2px solid var(--accent);border-color:transparent}
	.vt-note.private .vt-edit:focus{outline-color:var(--private)}
	.vt-edit-acts{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-top:8px}
	.vt-edit-acts .btn{height:32px}
	.vt-note.private .btn.primary{background:var(--private)}
	.vt-note.private .btn.primary:hover{background:var(--private-strong)}
	.vt-edit-err{font-size:11.5px;font-weight:600;color:var(--accent-ink)}
	#vt-compose{flex-shrink:0;padding:12px;border-top:1px solid rgba(23,22,27,.07)}
	.vt-stamps{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:26px;margin:0 0 8px}
	.vt-stamp{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px 0 8px;border-radius:99px;background:rgba(23,22,27,.07);
		color:var(--ink);font-size:12px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
	.vt-stamp[hidden]{display:none}
	.vt-stamp svg{width:12px;height:12px;flex-shrink:0}
	.vt-stamp b{font-weight:600}
	/* The time, its frame, and for a stretch the same again after a dash. */
	#vt-stamp-text{display:inline-flex;align-items:baseline;gap:5px;white-space:nowrap}
	#vt-stamp-text[hidden]{display:none}
	.vt-stamp i,.vt-stamp em{font-style:normal;font-weight:500;color:var(--muted)}
	.vt-stamp.pinned{padding-right:3px}
	.vt-stamp.held{cursor:pointer;transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-stamp.held:hover{background:rgba(23,22,27,.14);transition-duration:.16s}
	.vt-stamp.held:active:not(:has(button:active)){scale:.96;transition-duration:.08s}
	/* One chip per mark on the frame. Darker than the ink tokens: it sits on the
	   glass of the composer, not on a white note. */
	#vt-marks{display:contents}
	.vt-stamp.vt-shape{padding:0 3px 0 8px;background:var(--accent-soft);color:#B32F17;transition:background-color .24s var(--ease-out)}
	.vt-stamp.vt-shape.hot{background:rgba(255,77,46,.22);transition-duration:.16s}
	#vt-compose.private .vt-stamp.vt-shape{background:var(--private-soft);color:var(--private-strong)}
	#vt-compose.private .vt-stamp.vt-shape.hot{background:rgba(110,75,232,.22)}
	.vt-stamp button{position:relative;width:20px;height:20px;flex-shrink:0;padding:0;border:none;border-radius:50%;background:none;color:inherit;cursor:pointer;
		display:inline-flex;align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),scale .24s var(--ease-out)}
	.vt-stamp button[hidden]{display:none}
	.vt-stamp button::after{content:'';position:absolute;inset:-8px -4px}
	.vt-stamp button:hover{background:rgba(23,22,27,.12);transition-duration:.16s}
	.vt-stamp button:active{scale:.9;transition-duration:.08s}
	.vt-stamp button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
	.vt-stamp button svg{width:11px;height:11px;pointer-events:none}
	#vt-manual{width:112px;height:20px;border:none;border-bottom:1px solid var(--line);border-radius:0;background:none;padding:0;font:inherit;color:var(--ink)}
	#vt-manual[hidden]{display:none}
	#vt-manual:focus{outline:none;border-bottom-color:var(--accent)}
	#vt-manual.bad{border-bottom-color:var(--accent-strong);color:var(--accent-ink)}
	#vt-hint{flex:1 1 120px;min-width:0;font-size:11.5px;line-height:1.4;color:var(--muted);text-align:right;text-wrap:pretty}
	/* The image waiting to go up with the note. 12px row, 6px margin: the thumbnail's corner is 6px. */
	.vt-ref{display:flex;align-items:center;gap:10px;margin:0 0 8px;padding:6px 12px 6px 6px;border-radius:12px;background:rgba(23,22,27,.06)}
	.vt-ref[hidden]{display:none}
	.vt-ref canvas{display:block;flex-shrink:0;width:auto;height:40px;border-radius:6px;background:#fff;outline:1px solid rgba(23,22,27,.12);outline-offset:-1px}
	.vt-ref span{flex:1;min-width:0;font-size:12px;font-weight:600;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	.vt-box{align-items:center;padding:6px 6px 6px 12px}
	.vt-box.dictating{padding-left:6px}
	#vt-dict{display:contents}
	.vt-box .dict{flex:1;min-width:0;min-height:34px;padding:0 2px;box-shadow:none;background:none}
	#vt-input{flex:1;min-width:0;border:none;outline:none;resize:none;background:none;padding:6px 0;font-size:14px;line-height:var(--lh-body);color:var(--ink);
		max-height:160px;font-family:inherit}
	.vt-box.dictating #vt-mic{display:none}
	#vt-mic{width:34px;height:34px;border-radius:11px}
	#vt-compose.private .vt-box:focus-within{box-shadow:0 0 0 2px var(--private)}
	#vt-send,#vt-spot-send{position:relative;width:34px;height:34px;flex-shrink:0;border:none;border-radius:11px;background:var(--accent-strong);color:#fff;
		cursor:pointer;display:flex;align-items:center;justify-content:center;
		transition:background-color .24s var(--ease-out),opacity .24s var(--ease-out),scale .24s var(--ease-out)}
	#vt-send::after,#vt-spot-send::after{content:'';position:absolute;inset:-3px}
	#vt-send:hover:not(:disabled),#vt-spot-send:hover:not(:disabled){background:var(--accent-ink);transition-duration:.16s}
	#vt-send:active:not(:disabled),#vt-spot-send:active:not(:disabled){scale:.96;transition-duration:.08s}
	#vt-send:disabled,#vt-spot-send:disabled{opacity:.35;cursor:default}
	#vt-spot-send:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
	#vt-compose.private #vt-send,.vt-card[data-vis="private"] #vt-spot-send{background:var(--private)}
	#vt-compose.private #vt-send:hover:not(:disabled),.vt-card[data-vis="private"] #vt-spot-send:hover:not(:disabled){background:var(--private-strong)}
	#vt-send svg,#vt-spot-send svg{width:16px;height:16px;pointer-events:none}
	@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.vt-side{background:rgba(255,255,255,.98)}}
	@supports (corner-shape:squircle){.vt-card{--vt-r:44px;corner-shape:squircle}
		.vt-main,.vt-side,.vt-frame,.vt-frame>video,.vt-frame>iframe{corner-shape:squircle}
		.vt-note{border-radius:24px;corner-shape:squircle}.vt-box{border-radius:22px;corner-shape:squircle}}
	/* The notes column is its own container: its top row gives up the video's
	   name first, then the tools' words. */
	.vt-side{container:vtside / inline-size}
	@container vtside (max-width:539px){#vt-name{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}}
	@container vtside (max-width:379px){.vt-tools button span{display:none}.vt-tools button{padding:0 10px}}
	/* Stacked: the top row, the player, the notes, the composer, one under the
	   other. The notes column is no box of its own here, so each of its rows
	   paints the light surface; the player still has none under it. */
	@media (max-width:760px){
		#theater{padding:8px}
		.vt-card{--vt-fr:10px;width:100%}
		.vt-body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,46%) minmax(0,1fr) auto}
		.vt-side{display:contents}
		.vt-head{order:-1;gap:8px;padding:0 10px 0 14px}
		.vt-head,#vt-feed,#vt-compose{background:#fff}
		.vt-main{border-radius:0}
		.vt-split{display:none}
		#vt-name{margin:0}
		#vt-count,.vt-tools button span{display:none}
		.vt-tools button{padding:0 10px}
		${VT_NARROW}
		#vt-hint{display:none}}
	@media (max-width:420px){#vt-len{display:none}}
	/* A player column too narrow for one row of controls (a small window beside
	   the notes): the timeline takes its own row, as on a phone. */
	.vt-main{container:vtmain / inline-size}
	@container vtmain (max-width:660px){${VT_NARROW}}
`;

export { VIS_BUTTONS };
