// Video review: the widget's own player over the page, the video's notes as
// dots on its timeline and as a feed beside it. A note is a comment whose
// `media` names the video and the moment, to the millisecond and on the start
// of a frame once the frame rate is known; with an out point it covers a
// stretch. Its marks are fractions of the frame, so they land right at any
// player size. Click the frame to point at something, drag to draw on it, as
// many marks as the note needs; the note goes where the playhead stands.
import type { Comment, Me, MediaRef, Pt, Shape, ShotKind, Visibility } from './types';
import { clock, clockMs, esc, frameOf, keyTarget, stampOf, stampWords, strokesOf } from './types';
import { arrowStrokes, inkD, pinFor, rectStroke } from './shapes';
import { createPlayer, probeAspect, streamThumb, type PageVideo, type Player } from './media';
import { createDictation } from './dictation';
import { ICON } from './extras';
import { createHistory, putText, typesText, undoKey } from './history';

export interface TheaterCtx {
	root: ShadowRoot;
	$<T extends HTMLElement | SVGElement = HTMLElement>(sel: string): T;
	api(path: string, init?: RequestInit): Promise<Response>;
	room(): string;
	me(): Me | null;
	/** every comment of the room, resolved ones included */
	comments(): Comment[];
	refresh(): Promise<void>;
	ago(ts: number): string;
	visibility(): Visibility;
	setVisibility(v: Visibility): void;
	canResolve(c: Comment): boolean;
	pageHref(): string;
	uploadShot(id: string, room: string, canvas: HTMLCanvasElement, kind?: ShotKind): Promise<void>;
	/** one of a comment's pictures as markup: an image, or in the extension a canvas filled in after */
	shotEl(c: Comment, label: string, attrs?: string, kind?: ShotKind): string;
	transcribe(clip: Blob): Promise<string | null>;
	/** opened or closed: the widget repaints around it */
	onToggle(): void;
}

export interface Theater {
	isOpen(): boolean;
	/** the video it shows, when open */
	current(): string | null;
	open(ref: MediaRef, opts?: { at?: number; noteId?: string; pageVideo?: PageVideo }): void;
	close(): void;
	/** Esc: backs out of a recording first, then of a note being edited, then closes */
	escape(): void;
	/** the room's comments changed */
	render(): void;
	syncVisibility(): void;
}

type VTool = 'arrow' | 'pen' | 'rect';
interface Mark { shape: Shape; strokes: Pt[][] }
/** The note being written: its marks, the frame they were last drawn on, and
 *  the in and out points set by hand. */
interface Draft { marks: Mark[]; at: number | null; tin: number | null; tout: number | null }
/** One step of the note being written: what is on the frame and in the text box. */
interface NoteState { draft: Draft; text: string }
const SHAPE_NAME: Record<Shape, string> = { point: 'Point', arrow: 'Arrow', pen: 'Drawing', rect: 'Box', pick: 'Element', move: 'Move' };
const MARK_ICON: Partial<Record<Shape, string>> = { point: ICON.point, arrow: ICON.arrow, pen: ICON.pen, rect: ICON.box };
const RATES = [1, 1.5, 2, 0.5];
// What the server keeps of one comment.
const MAX_MARKS = 16, MAX_STROKES = 64;
// The notes column: its usual width, the least it and the player keep, and
// where the width a reviewer dragged it to is remembered.
const SIDE_DEFAULT = 400, SIDE_MIN = 300, MAIN_MIN = 420, SIDE_KEY = 'annotate_theater_side';
// The scrim around the card and the margin around the frame, in the side-by-side layout.
const GUTTER = 16, STAGE_PAD = 16;
// The longest side of a pasted reference image as it is kept.
const REF_MAX = 2400;
// "The marks on the frame must be drawn again": no real list of notes reads so.
// (An empty key is a real one: the moment no note is on.)
const STALE = '?';
const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const ms = (t: number): number => Math.round(t * 1000) / 1000;
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const isField = (el: HTMLElement | undefined): boolean =>
	!!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.isContentEditable);
const empty = (): Draft => ({ marks: [], at: null, tin: null, tout: null });
const copy = (d: Draft): Draft => ({ ...d, marks: d.marks.map((m) => ({ shape: m.shape, strokes: m.strokes.slice() })) });
/** where a note being written starts once that is settled: its in point, else
 *  the frame its marks stand on */
const startOf = (d: Draft): number | null => d.tin ?? d.at;
const spot = (m: Mark): Pt | undefined => m.strokes.find((s) => s.length)?.[0];

// A note's marks: its list when it has several, else its one shape. A note
// without a mark has none.
function marksOf(c: Pick<Comment, 'points' | 'shape' | 'marks'>): Mark[] {
	const all: Mark[] = c.marks?.length
		? c.marks.map((m) => ({ shape: m.shape, strokes: m.points }))
		: [{ shape: c.shape ?? 'pen', strokes: strokesOf(c) }];
	return all.filter((m) => m.strokes.some((s) => s.length > 0));
}

// "1:15", "1:02:07", "1:15.5" or plain seconds → seconds; NaN when it is none of those.
function parseClock(s: string): number {
	const parts = s.trim().split(':').map((p) => Number(p));
	if (parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
	return parts.reduce((acc, n) => acc * 60 + n, 0);
}

// A moment, or a stretch written "1:15-1:30"; `t` is NaN when it reads as neither.
function parseSpan(s: string): { t: number; end?: number } {
	const parts = s.split(/\s*[-–—]\s*|\s+to\s+/i);
	const t = parseClock(parts[0]);
	if (parts.length === 1) return { t };
	const end = parts.length === 2 ? parseClock(parts[1]) : NaN;
	return Number.isFinite(end) && end > t ? { t, end } : { t: NaN };
}

// A time as a person types it: whole seconds stay "1:15".
const tidy = (t: number): string => (Math.round(t * 1000) % 1000 ? clockMs(t) : clock(t));

// A video note as the comment list shows it: the frame it sits on, its marks
// over it, and the time, which opens the video there. Stream serves any moment
// as an image; a file video shows the shot taken when the note was posted
// (`uploaded`, with the marks baked in), or the time alone.
export function videoShotHTML(c: Comment, uploaded: string, height = 360): string {
	const m = c.media as MediaRef;
	const thumb = streamThumb(m, m.t, height);
	const a = m.aspect && m.aspect > 0 ? m.aspect : 16 / 9;
	const tone = c.resolved ? 'resolved' : c.visibility === 'private' ? 'private' : '';
	let over = '';
	if (thumb) {
		const w = 1000, h = 1000 / a;
		let paths = '', dots = '';
		for (const k of marksOf(c)) {
			const p = spot(k);
			if (k.shape === 'point') { if (p) dots += `<i class="vdot ${tone}" style="left:${p[0] * 100}%;top:${p[1] * 100}%"></i>`; }
			else paths += `<path d="${inkD(k.strokes.map((s) => s.map(([x, y]) => [x * w, y * h] as Pt)))}" class="${tone}${k.shape === 'rect' ? ' shape-rect' : ''}"/>`;
		}
		over = (paths ? `<svg class="vink" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${paths}</svg>` : '') + dots;
	}
	const picture = thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">${over}` : uploaded;
	const s = stampOf(m);
	return `<button type="button" class="vshot${picture ? '' : ' bare'}" data-video-note="${esc(c.id)}" aria-label="Open the video at ${stampWords(m)}">
		${picture ? `<span class="vthumb" style="--a:${a}">${picture}</span>` : ''}
		<span class="vtime">${ICON.clock}${s.at}${s.to ? ` – ${s.to}` : ''}${s.frames ? `<i>${s.frames}</i>` : ''}</span><span class="vname">${esc(m.title || 'Video note')}</span>
	</button>`;
}

export function createTheater(ctx: TheaterCtx): Theater {
	const $ = ctx.$;
	const root = $('#theater'), card = $('.vt-card'), stage = $('#vt-stage'), frame = $('#vt-frame'),
		inkEl = $<SVGElement>('#vt-ink'), hit = $('#vt-hit'), pinsEl = $('#vt-pins'), notice = $('#vt-notice'),
		track = $('#vt-track'), fill = $('#vt-fill'), head = $('#vt-head'), dotsEl = $('#vt-dots'), spansEl = $('#vt-spans'), tip = $('#vt-tip'),
		nowEl = $('#vt-now'), lenEl = $('#vt-len'), frameNoEl = $('#vt-frameno'),
		feed = $('#vt-feed'), compose = $('#vt-compose'), box = $('.vt-box'),
		input = $<HTMLTextAreaElement>('#vt-input'), send = $<HTMLButtonElement>('#vt-send'),
		stamp = $('#vt-stamp'), stampText = $('#vt-stamp-text'), manual = $<HTMLInputElement>('#vt-manual'),
		unpinBtn = $<HTMLButtonElement>('#vt-unpin'), marksEl = $('#vt-marks'), hintEl = $('#vt-hint'),
		playBtn = $<HTMLButtonElement>('#vt-play'), rateBtn = $<HTMLButtonElement>('#vt-rate'),
		muteBtn = $<HTMLButtonElement>('#vt-mute'), prevBtn = $<HTMLButtonElement>('#vt-prev'), nextBtn = $<HTMLButtonElement>('#vt-next'),
		inBtn = $<HTMLButtonElement>('#vt-in'), outBtn = $<HTMLButtonElement>('#vt-out'),
		transport = $('#vt-transport'), split = $('#vt-split'), nameEl = $('#vt-name'),
		spotBox = $('#vt-spot'), spotInput = $<HTMLTextAreaElement>('#vt-spot-input'), spotSend = $<HTMLButtonElement>('#vt-spot-send'),
		refRow = $('#vt-ref'), refThumb = $<HTMLCanvasElement>('#vt-ref-thumb');
	// The stacked layout (the stylesheet's own breakpoint), and a pointer fine
	// enough to write on the frame.
	const narrow = matchMedia('(max-width:760px)'), fine = matchMedia('(pointer: fine)');

	let ref: MediaRef | null = null;
	let player: Player | null = null;
	let aspect = 16 / 9;
	let W = 0, H = 0;
	let tool: VTool = 'arrow';
	let list: Comment[] = [];
	// The frame rate a note of this video was posted with: it names frames before
	// this player has measured the rate itself.
	let knownFps = 0;
	let selected: string | null = null;
	let draft: Draft = empty();
	let live: { t: number; start: Pt; pts: Pt[]; moved: boolean; x: number; y: number; straight: boolean } | null = null;
	// Where the pointer is over the frame and whether Shift is down: together
	// they preview the straight line a Shift+click would draw.
	let hover: Pt | null = null;
	let shift = false;
	let ghostOn = false;
	// The mark whose chip is under the pointer.
	let hot = -1;
	// The bare frame the marks were drawn on, kept for the note's picture: by the
	// time the note is posted the playhead may stand on its out point.
	let shot: { at: number; canvas: HTMLCanvasElement } | null = null;
	let armed: string | null = null;
	// The note whose text is being rewritten in the feed.
	let editing: string | null = null;
	let editError = '';
	let posting = false;
	let flash = '';
	let raf = 0;
	// What is on screen, so the frame loop touches the DOM only on a change.
	let nowKey = STALE, dotsKey = '', spansKey = '', feedKey = '', chipsKey = '', shownPaused: boolean | null = null, shownMuted: boolean | null = null;
	let shownClock = '', shownLen = '', shownFrame = '', shownSec = '', shownStamp = '';
	// A note being written when the theater closed comes back with its video.
	let parked: { id: string; text: string; draft: Draft; pic: HTMLCanvasElement | null } | null = null;
	let lastFocus: Element | null = null;
	// Whether the note held words at the last look, and the in point that playing
	// on gave it by itself: taking the words back takes that one back too.
	let typed = false, autoIn = false;
	// A focus the theater moved to the note, not the reviewer's own click: it
	// does not stop the video.
	let quiet = false;
	// The splitter being dragged: how far the pointer sits from the seam.
	let grab: number | null = null;
	let relaid = 0;
	// The image pasted into the note being written, and the notes whose image
	// the reviewer opened to full width.
	let refPic: HTMLCanvasElement | null = null;
	const bigRefs = new Set<string>();
	// The notes column as the reviewer left it (null: the usual width), and what
	// the last layout came to.
	let sideSaved: number | null = null;
	try {
		const n = Number(localStorage.getItem(SIDE_KEY));
		if (Number.isFinite(n) && n >= SIDE_MIN) sideSaved = n;
	} catch { /* storage blocked: the usual width */ }
	let geo = { availW: 0, fitW: 0, main: 0, side: 0, sideMax: 0 };
	// Undo and redo of the note being written: a mark or pen stroke put on the
	// frame or taken off, an in or out point set or cleared, a burst of typing.
	const noteNow = (): NoteState => ({ draft: copy(draft), text: input.value });
	const past = createHistory<NoteState>({ draft: empty(), text: '' }, (a, b) => JSON.stringify(a) === JSON.stringify(b));

	const dict = createDictation({
		transcribe: ctx.transcribe,
		onText: (text) => {
			input.value = (input.value.trim() ? input.value.replace(/\s*$/, ' ') : '') + text;
			words();
			past.push(noteNow());
			autosize();
			syncComposer();
			paintSpans();
			focusNote();
		},
		onChange: () => box.classList.toggle('dictating', !dict.el.hidden),
	});
	$('#vt-dict').appendChild(dict.el);

	// ---------- time ----------
	const now = (): number => player?.time() ?? 0;
	const failed = (): boolean => !!player?.failed();
	const fps = (): number => (failed() ? 0 : player?.fps() || knownFps);
	// The frame on screen as a note names it: the start of that frame once the
	// frame rate is known, to the millisecond either way.
	function frameNow(): number {
		const t = player?.frameTime() ?? 0, f = fps();
		return ms(f ? frameOf(t, f) / f : t);
	}
	const sameFrame = (a: number, b: number): boolean => {
		const f = fps();
		return f ? frameOf(a, f) === frameOf(b, f) : Math.abs(a - b) < 0.02;
	};
	function duration(): number {
		const d = player?.duration() || ref?.duration || 0;
		if (d) return d;
		// No length yet: the notes still need a line to sit on.
		const last = list.length ? (list[list.length - 1].media as MediaRef) : null;
		const far = last ? Math.max(last.t, last.end ?? 0) : 0;
		return far ? far * 1.1 + 1 : 0;
	}
	const pinned = (): boolean => draft.tin != null || draft.tout != null;
	const hasDraft = (): boolean => draft.marks.length > 0 || pinned();
	// When the note being written happens: its in point or the frame of its
	// marks, else the playhead; and its out point when that comes after.
	function stampRange(): { t: number; end?: number } {
		if (failed()) return parseSpan(manual.value);
		const here = frameNow();
		const t = startOf(draft) ?? (draft.tout != null ? Math.min(here, draft.tout) : here);
		return draft.tout != null && draft.tout > t + 1e-4 ? { t, end: draft.tout } : { t };
	}
	const isNow = (c: Comment): boolean => {
		if (failed()) return false;
		const m = c.media as MediaRef, t = now();
		// A stretch counts through its out frame; a moment stays up a beat and a half.
		const until = m.end !== undefined && m.end > m.t ? m.end + 0.05 : m.t + 1.5;
		return t >= m.t - 0.05 && t <= until;
	};
	function draftShown(): boolean {
		if (!draft.marks.length || failed()) return false;
		const t = now();
		if (draft.at != null && Math.abs(t - draft.at) < 0.3) return true;
		const a = startOf(draft), b = draft.tout;
		return a != null && b != null && b > a && t >= a - 0.05 && t <= b + 0.05;
	}

	// Puts on screen the frame a time names. A frame's start rounded to the
	// millisecond can fall a hair before it: its middle cannot tip the player onto
	// the frame before. Stream keeps its frames to itself and takes the time as is.
	function seekFrame(t: number, rate = fps()): void {
		if (!player || failed()) return;
		const d = duration();
		const to = ref?.kind === 'stream' ? t : rate ? (frameOf(t, rate) + 0.5) / rate : t + 0.001;
		player.seek(Math.max(0, d ? Math.min(to, d) : to));
		nowKey = STALE;
	}

	// Stops on the exact frame and returns its time. A player caught mid-play can
	// have its clock a little past the picture (Stream reports its time a few
	// times a second): a seek makes the picture the frame the stamp names.
	function freeze(): number {
		if (!player) return 0;
		const was = !player.paused();
		player.pause();
		const t = frameNow();
		if (was) seekFrame(t);
		return t;
	}

	function seekTo(t: number): void {
		if (!player || failed()) return;
		const d = duration();
		player.seek(Math.max(0, d ? Math.min(t, d) : t));
		nowKey = STALE;
	}

	// One frame back or forward; a thirtieth of a second while the rate is unknown.
	function stepFrame(dir: 1 | -1): void {
		if (!player || failed()) return;
		const t = freeze();
		const f = fps() || 30;
		const to = (Math.max(0, frameOf(t, f) + dir) + 0.5) / f;
		const d = duration();
		if (d && to >= d) return;
		player.seek(to);
		nowKey = STALE;
	}

	function toggle(): void {
		if (!player || failed()) return;
		if (!player.paused()) { player.pause(); return; }
		// Playing on with words in the note: they are about the frame they were
		// written on. It becomes the note's in point, so an out point set further
		// on makes the note cover the stretch.
		if (input.value.trim() && startOf(draft) == null && draft.tout == null && !posting) {
			draft.tin = frameNow();
			autoIn = true;
			commit();
		}
		const d = player.duration();
		if (d && now() >= d - 0.05) player.seek(0);
		player.play();
	}

	// The note's text box: the one on the frame while it shows, else the
	// composer's. `quiet` holds while the focus goes there, so a video that plays
	// keeps playing.
	function focusNote(): void {
		const el = spotBox.hidden ? input : spotInput;
		if (ctx.root.activeElement === el) return;
		quiet = true;
		el.focus({ preventScroll: true });
		quiet = false;
		try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* no caret to place */ }
	}

	// Alt+P, from anywhere, a text box included: play or pause. A pause lands on
	// a whole frame and hands the keys to the note, so the next thing typed is
	// the comment; a reply or an edit being typed keeps them.
	function playPause(target: HTMLElement | undefined): void {
		if (!player || failed()) return;
		if (player.paused()) { toggle(); return; }
		freeze();
		if (!isField(target) || target === input || target === spotInput) focusNote();
	}

	// The note's words changed. The first ones stop a video that plays, unless
	// the note already has its start: they are about the frame on screen. The
	// last one going takes with it the in point that playing on had set.
	function words(): void {
		const has = input.value.trim().length > 0;
		if (has === typed) return;
		typed = has;
		if (!player || failed()) return;
		if (has) {
			if (!player.paused() && startOf(draft) == null && draft.tout == null) freeze();
		} else if (autoIn && draft.tout == null) {
			draft.tin = null;
			autoIn = false;
		}
	}

	// ---------- notes ----------
	function readList(): void {
		const id = ref?.id;
		list = id
			? ctx.comments().filter((c) => c.media?.id === id)
				.sort((a, b) => (a.media as MediaRef).t - (b.media as MediaRef).t || a.createdAt - b.createdAt)
			: [];
		knownFps = list.find((c) => (c.media?.fps ?? 0) > 0)?.media?.fps ?? 0;
	}

	function select(id: string): void {
		const c = list.find((x) => x.id === id);
		if (!c?.media) return;
		if (editing && editing !== id) { editing = null; editError = ''; }
		selected = id;
		armed = null;
		if (player && !failed()) { player.pause(); seekFrame(c.media.t, c.media.fps || fps()); }
		nowKey = STALE;
		renderFeed();
		paintDots();
		paintSpans();
		paintMarks();
		feed.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
	}

	function stepNote(dir: 1 | -1): void {
		if (!list.length) return;
		let i = list.findIndex((c) => c.id === selected);
		if (i !== -1) i = (i + dir + list.length) % list.length;
		else {
			const t = now();
			if (dir === 1) i = list.findIndex((c) => (c.media as MediaRef).t > t + 0.05);
			else for (let j = list.length - 1; j >= 0 && i === -1; j--) if ((list[j].media as MediaRef).t < t - 0.05) i = j;
			if (i === -1) i = dir === 1 ? 0 : list.length - 1;
		}
		select(list[i].id);
	}

	const post = (path: string, payload: unknown): Promise<Response | null> =>
		ctx.api(`/rooms/${ctx.room()}${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
		}).catch(() => null);
	// Offline: the note stays as it was.
	const call = (path: string, payload: unknown): Promise<void> =>
		post(path, payload).then((res) => (res ? ctx.refresh() : undefined));

	function noteHTML(c: Comment, me: Me | null): string {
		const m = c.media as MediaRef;
		const priv = c.visibility === 'private', on = c.id === selected;
		const edit = on && editing === c.id;
		const cls = ['vt-note', priv && 'private', c.resolved && 'resolved', on && 'on', isNow(c) && 'now'].filter(Boolean).join(' ');
		const n = c.replies.length;
		const replies = on && n
			? `<div class="vt-replies">${c.replies.map((r) =>
				`<div class="vt-reply"><b>${esc(r.author.name)}</b> <span>· ${ctx.ago(r.createdAt)}${r.editedAt ? ' · edited' : ''}</span><p>${esc(r.text)}</p></div>`).join('')}</div>`
			: '';
		const more = !on && n ? `<div class="vt-more">${n} ${n === 1 ? 'reply' : 'replies'}</div>` : '';
		// A note's words are its author's to change; its author or an owner deletes it.
		const mine = !!me && c.author.email === me.email;
		const canDelete = mine || me?.role === 'owner';
		const resolve = !ctx.canResolve(c) ? ''
			: c.resolved
				? '<button type="button" class="btn small reopen" data-act="reopen">Reopen</button>'
				: `<button type="button" class="btn small resolve" data-act="resolve">${ICON.check}Resolve</button>`;
		// Edit and Delete sit in one group, so a narrow feed wraps them together.
		const links = (mine ? '<button type="button" class="vt-link" data-act="edit">Edit</button>' : '')
			+ (canDelete ? `<button type="button" class="vt-link${armed === c.id ? ' danger-armed' : ''}" data-act="delete">${armed === c.id ? 'Confirm delete' : 'Delete'}</button>` : '');
		const acts = on && !edit
			? `<div class="vt-acts"><input class="reply-input" placeholder="${priv ? 'Reply privately…' : 'Reply…'}" aria-label="Reply">${resolve}${
				links ? `<span class="vt-links">${links}</span>` : ''}</div>`
			: '';
		const body = edit
			? `<textarea class="vt-edit" rows="2" aria-label="Edit the note">${esc(c.text)}</textarea>
				<div class="vt-edit-acts"><button type="button" class="btn small primary" data-act="save-edit">Save</button><button type="button" class="vt-link" data-act="cancel-edit">Cancel</button>${
					editError ? `<span class="vt-edit-err" role="alert">${esc(editError)}</span>` : ''}</div>`
			: `<p class="vt-note-text">${esc(c.text)}</p>`;
		// The image pasted into the note: small, and full width once clicked.
		const big = bigRefs.has(c.id);
		const refImg = c.refShot
			? `<button type="button" class="vt-refimg${big ? ' big' : ''}" data-act="ref" aria-expanded="${big}" title="${big ? 'Show smaller' : 'Show larger'}">${
				ctx.shotEl(c, `Reference image for note ${c.num}`, 'loading="lazy"', 'ref')}</button>`
			: '';
		const s = stampOf(m);
		return `<article class="${cls}" data-id="${esc(c.id)}">
			<div class="vt-when"><button type="button" class="vt-chip${s.to ? ' range' : ''}" title="Go to ${stampWords(m)}">${
				s.to ? `<span>${s.at}</span><span>${s.to}</span>` : s.at}</button>${s.frames ? `<span class="vt-frames">${s.frames}</span>` : ''}</div>
			<div>
				<div class="vt-note-head"><b>${esc(c.author.name)}</b><span>${ctx.ago(c.createdAt)}${c.editedAt ? ' · edited' : ''}</span>${
					priv ? `<span class="vis-tag" title="Only you and your AI see this">${ICON.lock}Private</span>` : ''}${
					c.resolved ? `<span class="t-num res">${ICON.check}resolved</span>` : `<span class="t-num">#${c.num}</span>`}</div>
				${body}${refImg}${more}${replies}${acts}
			</div>
		</article>`;
	}

	function sizeEdit(el: HTMLTextAreaElement): void {
		el.style.height = 'auto';
		el.style.height = Math.min(el.scrollHeight + 2, 220) + 'px';
	}

	function renderFeed(): void {
		const me = ctx.me();
		const key = [selected, armed, editing, editError, me?.email, me?.role, ...list.map((c) => {
			const m = c.media as MediaRef;
			return [c.id, c.resolved, c.visibility, c.text, c.editedAt, m.t, m.end, m.fps, !!c.refShot, c.replies.map((r) => r.id + (r.editedAt ?? '')).join('.')].join(':');
		})].join('|');
		if (key === feedKey) return;
		feedKey = key;
		if (!list.length) {
			feed.innerHTML = '<p class="vt-empty">No notes on this video yet.<br>Play to the moment something should change, then click the frame or type your note.</p>';
			return;
		}
		// A rebuild must not eat a reply being typed, nor a note being rewritten.
		const typing = feed.querySelector<HTMLInputElement>('.reply-input');
		const keep = typing && selected ? { id: selected, value: typing.value, focus: ctx.root.activeElement === typing } : null;
		const old = feed.querySelector<HTMLTextAreaElement>('.vt-edit');
		const kept = old && editing
			? { id: editing, value: old.value, focus: ctx.root.activeElement === old, from: old.selectionStart, to: old.selectionEnd }
			: null;
		const top = feed.scrollTop;
		feed.innerHTML = list.map((c) => noteHTML(c, me)).join('');
		feed.scrollTop = top;
		if (keep && keep.id === selected) {
			const again = feed.querySelector<HTMLInputElement>('.reply-input');
			if (again) {
				again.value = keep.value;
				if (keep.focus) again.focus({ preventScroll: true });
			}
		}
		const editor = feed.querySelector<HTMLTextAreaElement>('.vt-edit');
		if (editor) {
			if (kept && kept.id === editing) {
				editor.value = kept.value;
				if (kept.focus) {
					editor.focus({ preventScroll: true });
					editor.setSelectionRange(kept.from, kept.to);
				}
			}
			sizeEdit(editor);
		}
	}

	function startEdit(c: Comment): void {
		selected = c.id;
		editing = c.id;
		editError = '';
		armed = null;
		renderFeed();
		const editor = feed.querySelector<HTMLTextAreaElement>('.vt-edit');
		if (!editor) return;
		editor.focus({ preventScroll: true });
		editor.setSelectionRange(editor.value.length, editor.value.length);
		editor.scrollIntoView({ block: 'nearest' });
	}

	function stopEdit(): void {
		if (!editing) return;
		editing = null;
		editError = '';
		renderFeed();
		card.focus({ preventScroll: true });
	}

	async function saveEdit(c: Comment): Promise<void> {
		const text = feed.querySelector<HTMLTextAreaElement>('.vt-edit')?.value.trim();
		if (!text) return;
		if (text === c.text.trim()) { stopEdit(); return; }
		const res = await post(`/comments/${c.id}/edit`, { text });
		if (editing !== c.id) return;
		if (!res?.ok) {
			editError = 'Could not save. Try again.';
			renderFeed();
			return;
		}
		editing = null;
		editError = '';
		await ctx.refresh();
		renderFeed();
		card.focus({ preventScroll: true });
	}

	function paintDots(): void {
		const d = duration();
		const key = `${d}|${selected}|${list.map((c) => `${c.id}${c.resolved ? 'r' : ''}${c.visibility === 'private' ? 'p' : ''}${(c.media as MediaRef).t}`).join(',')}`;
		if (key === dotsKey) return;
		dotsKey = key;
		dotsEl.innerHTML = d ? list.map((c) => {
			const m = c.media as MediaRef;
			const cls = (c.resolved ? ' resolved' : c.visibility === 'private' ? ' private' : '') + (c.id === selected ? ' on' : '');
			return `<button type="button" class="vt-dot${cls}" data-id="${esc(c.id)}" style="left:${Math.min(100, (m.t / d) * 100)}%" aria-label="Note ${c.num} at ${stampWords(m)}"></button>`;
		}).join('') : '';
		track.setAttribute('aria-valuemax', String(Math.round(d)));
		prevBtn.disabled = nextBtn.disabled = !list.length;
		$('#vt-count').textContent = list.length ? `${list.length} ${list.length === 1 ? 'note' : 'notes'}` : '';
	}

	// The stretches on the timeline: every note that has an out point, and the
	// in and out points of the one being written.
	function paintSpans(): void {
		const d = duration();
		const priv = ctx.visibility() === 'private' ? ' private' : '';
		const a = startOf(draft), b = draft.tout;
		const key = `${d}|${selected}|${priv}|${failed()}|${draft.tin}|${a}|${b}|${list.map((c) => {
			const m = c.media as MediaRef;
			return `${c.id}${c.resolved ? 'r' : ''}${c.visibility === 'private' ? 'p' : ''}${m.t}-${m.end ?? ''}`;
		}).join(',')}`;
		if (key === spansKey) return;
		spansKey = key;
		if (!d) { spansEl.innerHTML = ''; return; }
		const pct = (t: number): number => Math.min(100, Math.max(0, (t / d) * 100));
		let html = list.map((c) => {
			const m = c.media as MediaRef;
			if (m.end === undefined || m.end <= m.t) return '';
			const cls = (c.resolved ? ' resolved' : c.visibility === 'private' ? ' private' : '') + (c.id === selected ? ' on' : '');
			return `<div class="vt-span${cls}" style="left:${pct(m.t)}%;width:${pct(m.end) - pct(m.t)}%"></div>`;
		}).join('');
		if (!failed()) {
			if (a != null && b != null && b > a) html += `<div class="vt-span draft${priv}" style="left:${pct(a)}%;width:${pct(b) - pct(a)}%"></div>`;
			else if (draft.tin != null) html += `<div class="vt-span draft open${priv}" style="left:${pct(draft.tin)}%"></div>`;
			else if (b != null) html += `<div class="vt-span draft close${priv}" style="left:${pct(b)}%"></div>`;
		}
		spansEl.innerHTML = html;
	}

	// ---------- marks on the frame ----------
	const toPx = (strokes: Pt[][]): Pt[][] => strokes.map((s) => s.map(([x, y]) => [x * W, y * H] as Pt));
	const toFrame = (strokes: Pt[][]): Pt[][] => strokes.map((s) => s.map(([x, y]) => [r4(x / W), r4(y / H)] as Pt));
	const strokeCount = (): number => draft.marks.reduce((n, m) => n + m.strokes.length, 0);

	// The note under the playhead shows its marks, as it will while the video
	// plays; a selected one shows alone.
	function shownNotes(): Comment[] {
		const here = list.filter(isNow);
		const sel = here.find((c) => c.id === selected);
		return sel ? [sel] : here;
	}

	// The tool's shape between two spots of the frame, in px: what a drag draws.
	function shapePx(a: Pt, b: Pt): Pt[][] {
		const [p, q] = toPx([[a, b]])[0];
		if (tool === 'rect') return [rectStroke(p, q)];
		return tool === 'pen' ? [[p, q]] : arrowStrokes(p, q, 16);
	}

	function liveStrokes(): Pt[][] {
		if (!live?.moved || live.pts.length < 2) return [];
		// Freehand, unless Shift held it to a straight line.
		if (tool === 'pen' && live.pts.length > 2) return toPx([live.pts]);
		return shapePx(live.pts[0], live.pts[live.pts.length - 1]);
	}

	// Where a Shift+click starts from: the end of the pen's last stroke, or the
	// spot of the last click, on the frame the playhead stands on. The pen carries
	// on from either; an arrow or a box needs the click.
	function anchorFor(t: number): Pt | null {
		const last = draft.marks[draft.marks.length - 1];
		if (!last || draft.at == null || Math.abs(draft.at - t) >= 0.3) return null;
		if (last.shape !== 'point' && !(tool === 'pen' && last.shape === 'pen')) return null;
		const s = last.strokes[last.strokes.length - 1];
		return s?.[s.length - 1] ?? null;
	}

	// Shift held over the frame: the straight line (or arrow, or box) the next
	// click would draw.
	function ghost(): Pt[][] {
		if (live || !shift || !hover || posting || failed()) return [];
		const from = anchorFor(now());
		if (!from || Math.hypot((hover[0] - from[0]) * W, (hover[1] - from[1]) * H) < 6) return [];
		return shapePx(from, hover);
	}

	function paintMarks(): void {
		if (!W || !H) return;
		const priv = ctx.visibility() === 'private';
		const mine = priv ? 'private' : '';
		const path = (px: Pt[][], cls: string): string => `<path d="${inkD(px)}" class="${cls}"/>`;
		const dotAt = (p: Pt): string => `left:${p[0] * 100}%;top:${p[1] * 100}%`;
		let ink = '', pins = '';
		for (const c of shownNotes()) {
			const tone = c.resolved ? 'resolved' : c.visibility === 'private' ? 'private' : '';
			const marks = marksOf(c);
			if (!marks.length) continue;
			marks.forEach((m, i) => {
				if (m.shape !== 'point') ink += path(toPx(m.strokes), `${tone}${m.shape === 'rect' ? ' shape-rect' : ''}`);
				// The numbered pin stands on the first mark; any other point is a dot.
				else if (i > 0) { const p = spot(m); if (p) pins += `<span class="pt ${tone}" style="${dotAt(p)}" aria-hidden="true"></span>`; }
			});
			pins += `<button type="button" class="pin${tone ? ' ' + tone : ''}${c.id === selected ? ' active' : ''}" data-id="${esc(c.id)}"
				style="${dotAt(c.pin)}" aria-label="Note ${c.num}">${c.resolved ? ICON.check : c.num}</button>`;
		}
		if (draftShown()) {
			draft.marks.forEach((m, i) => {
				const lit = i === hot ? ' hot' : '';
				const p = spot(m);
				if (m.shape !== 'point') ink += path(toPx(m.strokes), `${mine}${m.shape === 'rect' ? ' shape-rect' : ''}${lit}`);
				else if (p) pins += `<span class="pin draft${priv ? ' private' : ''}${lit}" style="${dotAt(p)}" aria-hidden="true"></span>`;
			});
		}
		const drawing = liveStrokes();
		if (drawing.length) ink += path(drawing, `${mine}${tool === 'rect' ? ' shape-rect' : ''}`);
		const next = ghost();
		ghostOn = next.length > 0;
		if (ghostOn) ink += path(next, `${mine} ghost`);
		inkEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
		inkEl.innerHTML = ink;
		pinsEl.innerHTML = pins;
		inkEl.classList.toggle('picking', hot >= 0);
		pinsEl.classList.toggle('picking', hot >= 0);
		if (!live) placeSpot();
	}

	// The note written on the frame: a text box beside the newest mark, holding
	// the same words as the composer's. It shows while the note's marks do, for a
	// pointer that can aim at it, and steps aside at the frame's edges.
	function placeSpot(): void {
		const m = draft.marks[draft.marks.length - 1];
		const at = m && draftShown() && fine.matches && !narrow.matches ? pinFor(m.shape, m.strokes) ?? spot(m) : null;
		if (!at || !W || !H) {
			if (spotBox.hidden) return;
			// The words stay in the composer: so does the typing.
			const had = ctx.root.activeElement === spotInput;
			spotBox.hidden = true;
			hintEl.textContent = hint();
			if (had) focusNote();
			return;
		}
		if (spotBox.hidden) {
			spotBox.hidden = false;
			hintEl.textContent = hint();
		}
		if (spotInput.value !== input.value) putText(spotInput, input.value);
		spotInput.style.height = 'auto';
		spotInput.style.height = Math.min(spotInput.scrollHeight, 120) + 'px';
		const w = spotBox.offsetWidth, h = spotBox.offsetHeight, gap = 14, edge = 8;
		const px = at[0] * W, py = at[1] * H;
		let x = px + gap, y = py + gap;
		if (x + w > W - edge) x = px - gap - w;
		if (y + h > H - edge) y = py - gap - h;
		x = Math.max(edge, Math.min(x, W - w - edge));
		y = Math.max(edge, Math.min(y, H - h - edge));
		spotBox.style.left = Math.round(x) + 'px';
		spotBox.style.top = Math.round(y) + 'px';
	}

	function fit(): void {
		const pad = stage.clientWidth < 520 ? 10 : STAGE_PAD;
		const sw = stage.clientWidth - pad * 2, sh = stage.clientHeight - pad * 2;
		if (sw <= 0 || sh <= 0) return;
		const w = Math.min(sw, sh * aspect);
		W = Math.round(w);
		H = Math.round(w / aspect);
		frame.style.width = W + 'px';
		frame.style.height = H + 'px';
		paintMarks();
	}

	// ---------- layout ----------
	// The card is as wide as the video needs. The player takes the width its
	// frame fills at the card's height, the notes column the width the reviewer
	// gave it, and the two sit centred: on a screen much wider than the video the
	// scrim shows at both sides, where black bars beside the picture would be.
	// A player too narrow for one row of controls has a taller transport, so the
	// sum is done again with the height that came out.
	function layout(): void {
		if (!ref) return;
		if (narrow.matches) {
			if (geo.side) {
				card.style.removeProperty('--vt-card');
				card.style.removeProperty('--vt-side');
				geo = { availW: 0, fitW: 0, main: 0, side: 0, sideMax: 0 };
			}
			fit();
			return;
		}
		const availW = root.clientWidth - GUTTER * 2, availH = root.clientHeight - GUTTER * 2;
		if (availW <= 0 || availH <= 0) return;
		const sideMax = Math.max(SIDE_MIN, availW - MAIN_MIN);
		const side = Math.round(Math.min(Math.max(sideSaved ?? SIDE_DEFAULT, SIDE_MIN), sideMax));
		for (let pass = 0; pass < 2; pass++) {
			const bar = transport.offsetHeight;
			const fitW = Math.round((availH - bar - STAGE_PAD * 2) * aspect) + STAGE_PAD * 2;
			let main = Math.max(Math.min(MAIN_MIN, availW - side), Math.min(fitW, availW - side));
			// An odd margin would centre the card on a half pixel and blur every edge in it.
			if ((availW - main - side) % 2) main -= 1;
			if (main !== geo.main || side !== geo.side) {
				card.style.setProperty('--vt-card', main + side + 'px');
				card.style.setProperty('--vt-side', side + 'px');
			}
			geo = { availW, fitW, main, side, sideMax };
			if (transport.offsetHeight === bar) break;
		}
		split.setAttribute('aria-valuemin', String(SIDE_MIN));
		split.setAttribute('aria-valuemax', String(sideMax));
		split.setAttribute('aria-valuenow', String(side));
		split.setAttribute('aria-valuetext', `Notes ${side} pixels wide`);
		fit();
	}

	// ---------- the line between the player and the notes ----------
	function saveSide(): void {
		try {
			if (sideSaved == null) localStorage.removeItem(SIDE_KEY);
			else localStorage.setItem(SIDE_KEY, String(sideSaved));
		} catch { /* storage blocked: the width lasts while the page does */ }
	}
	// The seam goes under the pointer. While the card is narrower than the
	// screen it stays centred, so each pixel the seam moves is two of the notes
	// column; once the card fills the screen it is one.
	function dragSide(clientX: number): void {
		const { availW, sideMax } = geo;
		if (!availW) return;
		const fitW = Math.max(geo.fitW, MAIN_MIN);
		const x = clientX - root.getBoundingClientRect().left - GUTTER;
		const centred = availW + fitW - 2 * x;
		const side = centred <= availW - fitW ? centred : availW - x;
		sideSaved = Math.round(Math.min(Math.max(side, SIDE_MIN), sideMax));
		layout();
	}
	split.addEventListener('pointerdown', (e) => {
		if (e.button !== 0 || !geo.side) return;
		e.preventDefault();
		const r = split.getBoundingClientRect();
		grab = e.clientX - (r.left + r.width / 2);
		split.classList.add('dragging');
		try { split.setPointerCapture(e.pointerId); } catch { /* keep going uncaptured */ }
	});
	split.addEventListener('pointermove', (e) => { if (grab != null) dragSide(e.clientX - grab); });
	const dropSide = (): void => {
		if (grab == null) return;
		grab = null;
		split.classList.remove('dragging');
		saveSide();
	};
	split.addEventListener('pointerup', dropSide);
	split.addEventListener('pointercancel', dropSide);
	split.addEventListener('dblclick', () => { sideSaved = null; layout(); saveSide(); });
	// Arrows move it a step, Home and End go to its ends, Enter back to the usual width.
	split.addEventListener('keydown', (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey || !geo.side) return;
		const k = e.key;
		if (k === 'ArrowLeft' || k === 'ArrowRight') sideSaved = geo.side + (k === 'ArrowLeft' ? 24 : -24);
		else if (k === 'Home') sideSaved = geo.sideMax;
		else if (k === 'End') sideSaved = SIDE_MIN;
		else if (k === 'Enter') sideSaved = null;
		else return;
		e.preventDefault();
		e.stopPropagation();
		if (sideSaved != null) sideSaved = Math.min(Math.max(sideSaved, SIDE_MIN), geo.sideMax);
		layout();
		saveSide();
	});

	// One frame of a file video, bare, for the note's card in the comment list.
	// Same-origin files only: a cross-origin video taints the canvas and the note
	// keeps its time alone.
	function grabFrame(t: number): HTMLCanvasElement | null {
		const v = player?.el;
		if (!(v instanceof HTMLVideoElement) || !v.videoWidth || v.seeking || Math.abs(v.currentTime - t) > 0.3) return null;
		try {
			const k = Math.min(1, 1280 / v.videoWidth);
			const c = document.createElement('canvas');
			c.width = Math.round(v.videoWidth * k);
			c.height = Math.round(v.videoHeight * k);
			const g = c.getContext('2d');
			if (!g) return null;
			g.drawImage(v, 0, 0, c.width, c.height);
			g.getImageData(0, 0, 1, 1);
			return c;
		} catch { return null; }
	}

	// That frame with the note's marks on it.
	function bake(base: HTMLCanvasElement, marks: Mark[], priv: boolean): HTMLCanvasElement | null {
		try {
			const c = document.createElement('canvas');
			c.width = base.width;
			c.height = base.height;
			const g = c.getContext('2d');
			if (!g) return null;
			g.drawImage(base, 0, 0);
			const s = c.width / Math.max(1, W);
			const color = priv ? '#6E4BE8' : '#FF4D2E';
			g.lineCap = g.lineJoin = 'round';
			for (const m of marks) {
				if (m.shape === 'point') {
					const p = spot(m);
					if (!p) continue;
					g.setLineDash([]);
					g.beginPath();
					g.arc(p[0] * c.width, p[1] * c.height, 9 * s, 0, Math.PI * 2);
					g.fillStyle = color;
					g.fill();
					g.lineWidth = 2.5 * s;
					g.strokeStyle = '#fff';
					g.stroke();
				} else {
					g.setLineDash(m.shape === 'rect' ? [8 * s, 6 * s] : []);
					g.strokeStyle = color;
					g.lineWidth = 3.5 * s;
					g.stroke(new Path2D(inkD(m.strokes.map((st) => st.map(([x, y]) => [x * c.width, y * c.height] as Pt)))));
				}
			}
			return c;
		} catch { return null; }
	}

	// Keeps the frame the marks stand on, the first time one is drawn there.
	function keepFrame(): void {
		if (draft.at == null || !draft.marks.length) return;
		if (shot && Math.abs(shot.at - draft.at) < 1e-3) return;
		const canvas = grabFrame(draft.at);
		shot = canvas ? { at: draft.at, canvas } : null;
	}

	// A step of the note was taken: it joins the undo line and shows everywhere.
	function commit(): void {
		past.push(noteNow());
		nowKey = STALE;
		syncComposer();
		paintMarks();
		paintSpans();
	}

	// A mark drawn on the frame at time `t` joins the note. Marks build up on one
	// frame; a mark on another frame starts the note over there, unless an in or
	// out point holds the note in place, and then the stretch grows to take the
	// new frame in.
	function placeMark(mark: Mark, t: number): boolean {
		const d = draft;
		const same = d.at != null && Math.abs(d.at - t) < 0.3;
		const held = pinned();
		const moved = !same && !held && d.marks.length > 0;
		const last = same ? d.marks[d.marks.length - 1] : undefined;
		const joins = mark.shape === 'pen' && last?.shape === 'pen';
		const kept = moved ? 0 : d.marks.length;
		if (!joins && kept >= MAX_MARKS) { flash = `A note holds ${MAX_MARKS} marks at most.`; return false; }
		if ((moved ? 0 : strokeCount()) + mark.strokes.length > MAX_STROKES) { flash = 'That is as much drawing as one note holds.'; return false; }
		flash = moved ? 'New frame: the earlier marks came off. Ctrl+Z brings them back.' : '';
		if (moved) d.marks = [];
		if (!same && held) {
			const a = d.tin ?? d.at ?? d.tout ?? t;
			const b = d.tout ?? a;
			const lo = Math.min(a, t), hi = Math.max(b, t);
			d.tin = lo;
			d.tout = hi > lo ? hi : null;
		}
		if (!same) d.at = t;
		if (joins && last) last.strokes.push(...mark.strokes);
		else d.marks.push(mark);
		return true;
	}

	// Shift+click: straight from the last spot to this one, as the tool draws it.
	// The pen adds a segment and carries on from its end; an arrow or a box takes
	// the place of the click it starts from.
	function lineTo(from: Pt, to: Pt): boolean {
		if (Math.hypot((to[0] - from[0]) * W, (to[1] - from[1]) * H) < 3) return false;
		const i = draft.marks.length - 1;
		const last = draft.marks[i];
		if (tool !== 'pen') draft.marks[i] = { shape: tool, strokes: toFrame(shapePx(from, to)) };
		else if (last.shape === 'point') draft.marks[i] = { shape: 'pen', strokes: [[from, to]] };
		else {
			if (strokeCount() >= MAX_STROKES) { flash = 'That is as much drawing as one note holds.'; return false; }
			last.strokes.push([from, to]);
		}
		flash = '';
		return true;
	}

	const where = (e: PointerEvent): Pt => {
		const r = hit.getBoundingClientRect();
		return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
	};

	hit.addEventListener('pointerdown', (e) => {
		if (!player || e.button !== 0 || posting) return;
		e.preventDefault();
		const p = where(e);
		hover = p;
		shift = e.shiftKey;
		live = { t: freeze(), start: p, pts: [p], moved: false, x: e.clientX, y: e.clientY, straight: e.shiftKey };
		try { hit.setPointerCapture(e.pointerId); } catch { /* keep going uncaptured */ }
		if (ghostOn) paintMarks();
	});
	hit.addEventListener('pointermove', (e) => {
		const p = where(e);
		hover = p;
		shift = e.shiftKey;
		if (!live) {
			if (ghostOn || ghost().length) paintMarks();
			return;
		}
		if (!live.moved && Math.hypot(e.clientX - live.x, e.clientY - live.y) < 4) return;
		live.moved = true;
		// Shift holds the pen to a straight line from where the drag began.
		if (tool === 'pen' && !e.shiftKey) {
			const last = live.pts[live.pts.length - 1];
			if (Math.hypot((p[0] - last[0]) * W, (p[1] - last[1]) * H) < 2.5) return;
			live.pts.push(p);
		} else live.pts = [live.start, p];
		paintMarks();
	});
	hit.addEventListener('pointerup', (e) => {
		const l = live;
		if (!l) return;
		const drawn = liveStrokes();
		live = null;
		const end = l.pts[l.pts.length - 1];
		const span = Math.hypot((end[0] - l.start[0]) * W, (end[1] - l.start[1]) * H);
		// A click, or a drag too short to read as a shape, points at one spot.
		const click = !drawn.length || (tool !== 'pen' && span < 10);
		const here: Pt = [r4(l.start[0]), r4(l.start[1])];
		const from = click && (l.straight || e.shiftKey) ? anchorFor(l.t) : null;
		const mark: Mark = click ? { shape: 'point', strokes: [[here]] } : { shape: tool, strokes: toFrame(drawn) };
		const put = (): void => {
			const done = from ? lineTo(from, here) : placeMark(mark, l.t);
			if (done) { keepFrame(); commit(); } else { syncComposer(); paintMarks(); }
			// Straight to typing with a keyboard; no surprise keyboard on touch screens.
			if (fine.matches) focusNote();
		};
		// A click on another spot while the note has its mark and its words: that
		// note is done. It posts, and the click starts the next one, so each spot
		// of a frame gets its own remark.
		if (click && !from && draft.marks.length && input.value.trim() && !failed()) {
			const mine = ref;
			paintMarks();
			void postNote(true).then((ok) => { if (ok && ref === mine) put(); });
		} else put();
	});
	hit.addEventListener('pointercancel', () => { live = null; paintMarks(); });
	hit.addEventListener('pointerleave', () => {
		hover = null;
		if (ghostOn) paintMarks();
	});
	pinsEl.addEventListener('click', (e) => {
		const id = (e.target as HTMLElement).closest<HTMLElement>('.pin[data-id]')?.dataset.id;
		if (id) select(id);
	});
	// Shift pressed or let go while the pointer rests on the frame. Shift pressed
	// in a text box is a capital letter, not a line.
	const onShift = (e: KeyboardEvent): void => {
		if (!ref || e.key !== 'Shift') return;
		shift = e.type === 'keydown' && !isField(keyTarget(e, ctx.root));
		if (ghostOn !== ghost().length > 0) paintMarks();
	};
	addEventListener('keydown', onShift, true);
	addEventListener('keyup', onShift, true);
	addEventListener('blur', () => {
		shift = false;
		if (ghostOn) paintMarks();
	});

	// ---------- in and out points ----------
	// I starts the note on this frame, O ends it on this one. The same key on the
	// same frame takes the point off again.
	function setIn(): void {
		if (!player || failed() || posting) return;
		const t = freeze();
		flash = '';
		autoIn = false;
		if (draft.tin != null && sameFrame(draft.tin, t)) draft.tin = null;
		else {
			draft.tin = t;
			// An in point at or past the out point leaves a note about one moment.
			if (draft.tout != null && draft.tout <= t + 1e-4) draft.tout = null;
		}
		commit();
	}

	function setOut(): void {
		if (!player || failed() || posting) return;
		const t = freeze();
		const start = startOf(draft);
		flash = '';
		if (draft.tout != null && sameFrame(draft.tout, t)) draft.tout = null;
		else if (start != null && sameFrame(start, t)) { draft.tout = null; flash = 'The out point goes after the start of the note.'; }
		// An out point before the start: the two trade places.
		else if (start != null && t < start) { draft.tout = start; draft.tin = t; }
		else draft.tout = t;
		commit();
	}

	inBtn.addEventListener('click', setIn);
	outBtn.addEventListener('click', setOut);

	// ---------- composer ----------
	function autosize(): void {
		input.style.height = 'auto';
		input.style.height = Math.min(input.scrollHeight, 160) + 'px';
	}

	// The stamp reads what the note will say: its time, its out point when it
	// covers a stretch, and the frames once the frame rate is known.
	function syncStamp(): void {
		if (failed()) return;
		const r = stampRange();
		const s = stampOf({ t: r.t, end: r.end, fps: fps() || undefined });
		const html = `<b>${s.at}</b>${s.to ? `<em>–</em><b>${s.to}</b>` : ''}${s.frames ? `<i>${s.frames}</i>` : ''}`;
		if (html === shownStamp) return;
		shownStamp = html;
		stampText.innerHTML = html;
	}

	// One chip per mark, each with its own way out.
	function paintChips(): void {
		const key = draft.marks.map((m) => m.shape).join(',');
		if (key === chipsKey) return;
		chipsKey = key;
		hot = -1;
		marksEl.innerHTML = draft.marks.map((m, i) => {
			const name = SHAPE_NAME[m.shape];
			return `<span class="vt-stamp vt-shape" data-i="${i}">${MARK_ICON[m.shape] ?? ''}<span>${name}</span><button type="button" data-drop="${i}" aria-label="Remove this ${name.toLowerCase()}" title="Remove this mark">${ICON.x}</button></span>`;
		}).join('');
	}

	// The image pasted into the note, small beside its name; nothing without one.
	function paintRef(): void {
		refRow.hidden = !refPic;
		if (!refPic) { refThumb.width = refThumb.height = 0; return; }
		// 40px tall and 28 to 96 wide, at twice that for a sharp screen: a long
		// strip shows its middle.
		const h = 80, w = Math.round(Math.min(192, Math.max(56, (refPic.width / refPic.height) * h)));
		refThumb.width = w;
		refThumb.height = h;
		refThumb.style.width = w / 2 + 'px';
		const k = Math.max(w / refPic.width, h / refPic.height);
		const sw = w / k, sh = h / k;
		refThumb.getContext('2d')?.drawImage(refPic, (refPic.width - sw) / 2, (refPic.height - sh) / 2, sw, sh, 0, 0, w, h);
	}

	// An image from the clipboard becomes the note's reference: one per note, a
	// second paste takes the place of the first.
	async function takeRef(file: Blob): Promise<void> {
		try {
			const bmp = await createImageBitmap(file);
			const k = Math.min(1, REF_MAX / Math.max(bmp.width, bmp.height));
			const c = document.createElement('canvas');
			c.width = Math.max(1, Math.round(bmp.width * k));
			c.height = Math.max(1, Math.round(bmp.height * k));
			c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
			bmp.close();
			refPic = c;
			flash = '';
		} catch { flash = 'That image could not be read. Copy it again, then paste.'; }
		paintRef();
		syncComposer();
	}

	function hint(): string {
		if (flash) return flash;
		if (failed()) return 'Type the time, then your note.';
		if (!draft.marks.length) return 'Click the frame to point, drag to draw.';
		if (input.value.trim() && !spotBox.hidden) return 'Enter posts. A click on another spot posts too, and starts the next note.';
		if (!anchorFor(draft.at ?? -1)) return '';
		return tool === 'pen' ? 'Shift+click: a straight line from your last point.'
			: tool === 'arrow' ? 'Shift+click: an arrow from your point.' : 'Shift+click: a box from your point.';
	}

	function syncComposer(): void {
		const off = failed();
		const priv = ctx.visibility() === 'private';
		compose.classList.toggle('private', priv);
		input.placeholder = priv ? 'Instructions for your AI at this moment.' : 'What should change at this moment?';
		spotInput.placeholder = priv ? 'Instructions for your AI about this spot.' : 'What should change here?';
		// The box on the frame holds the composer's words.
		if (spotInput.value !== input.value) putText(spotInput, input.value);
		stampText.hidden = off;
		manual.hidden = !off;
		const held = !off && (startOf(draft) ?? draft.tout) != null;
		stamp.classList.toggle('held', held);
		stamp.classList.toggle('pinned', !off && pinned());
		stamp.title = held ? 'Back to this moment' : '';
		unpinBtn.hidden = off || !pinned();
		inBtn.setAttribute('aria-pressed', String(draft.tin != null));
		outBtn.setAttribute('aria-pressed', String(draft.tout != null));
		syncStamp();
		paintChips();
		hintEl.textContent = hint();
		send.disabled = spotSend.disabled = posting || !input.value.trim();
	}

	function syncVisibility(): void {
		const v = ctx.visibility();
		card.dataset.vis = v;
		for (const b of compose.querySelectorAll<HTMLButtonElement>('.vis button')) b.setAttribute('aria-checked', String(b.dataset.vis === v));
		syncComposer();
		paintMarks();
		paintSpans();
	}

	// Posts the note being written; true once it is in. `chain`: another note of
	// the same frame follows, so the posted one is not singled out and every pin
	// of the frame stays in view.
	async function postNote(chain = false): Promise<boolean> {
		const text = input.value.trim();
		if (!text || !ref || !player || posting) return false;
		const r = stampRange();
		if (!Number.isFinite(r.t)) {
			manual.classList.add('bad');
			manual.focus();
			return false;
		}
		const t = ms(Math.max(0, r.t));
		const end = r.end !== undefined && ms(r.end) > t ? ms(r.end) : undefined;
		const marks = failed() ? [] : copy(draft).marks;
		const rate = fps();
		const visibility = ctx.visibility();
		// The picture for the note's card: the frame its marks were drawn on, or
		// the one on screen when it has none.
		const want = marks.length && draft.at != null ? draft.at : t;
		const base = shot && Math.abs(shot.at - want) < 1e-3 ? shot.canvas : grabFrame(want);
		const picture = base && bake(base, marks, visibility === 'private');
		const pasted = refPic;
		const d = player.duration() || ref.duration;
		const strokes = marks.flatMap((m) => m.strokes);
		const first = marks[0] as Mark | undefined;
		posting = true;
		flash = '';
		syncComposer();
		const res = await post('/comments', {
			text,
			// one stroke posts flat, several as a list, like page comments; a
			// note without a mark carries no points and a centred pin
			points: strokes.length === 1 ? strokes[0] : strokes,
			pin: (first && pinFor(first.shape, first.strokes)) ?? [0.5, 0.5],
			visibility,
			viewportW: W || 1,
			pageUrl: ctx.pageHref(),
			shape: first?.shape,
			// several marks: each with its own shape; the points above hold all their strokes
			marks: marks.length > 1 ? marks.map((m) => ({ shape: m.shape, points: m.strokes })) : undefined,
			media: {
				id: ref.id, t, end, kind: ref.kind, src: ref.src, title: ref.title,
				fps: rate || undefined,
				duration: d ? Math.round(d * 100) / 100 : undefined,
				aspect: r4(aspect),
			},
		});
		posting = false;
		if (!res?.ok) {
			flash = 'Could not post. Try again.';
			syncComposer();
			return false;
		}
		const { id, room = ctx.room() } = await res.json() as { id: string; room?: string };
		input.value = '';
		typed = autoIn = false;
		autosize();
		draft = empty();
		shot = null;
		parked = null;
		if (refPic === pasted) { refPic = null; paintRef(); }
		// A posted note is not undone from here.
		past.reset(noteNow());
		selected = chain ? null : id;
		await ctx.refresh();
		nowKey = STALE;
		syncComposer();
		paintMarks();
		paintSpans();
		feed.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
		if (picture) void ctx.uploadShot(id, room, picture);
		if (pasted) void ctx.uploadShot(id, room, pasted, 'ref');
		return true;
	}

	// The composer's box and the one on the frame are two views of one text:
	// what is typed in either shows in both.
	function typedIn(from: HTMLTextAreaElement): void {
		if (from === spotInput) input.value = spotInput.value;
		flash = '';
		words();
		past.push(noteNow(), 'text');
		autosize();
		syncComposer();
		placeSpot();
		paintSpans();
	}
	compose.addEventListener('submit', (e) => { e.preventDefault(); void postNote(); });
	spotSend.addEventListener('click', () => { void postNote(); });
	for (const el of [input, spotInput]) {
		el.addEventListener('input', () => typedIn(el));
		// A click into the note stops the video; a focus the keys sent there does not.
		el.addEventListener('focus', () => { if (!quiet && player && !failed() && !player.paused()) freeze(); });
		el.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void postNote(); }
		});
	}
	// Ctrl+V with an image on the clipboard, in the note or with no text box in
	// use: the image goes with the note. Text pastes as text, also when the
	// clipboard carries a picture of it (a spreadsheet's cells, a word processor's lines).
	card.addEventListener('paste', (e) => {
		const target = e.target as HTMLElement;
		if (!ref || (isField(target) && target !== input && target !== spotInput)) return;
		const data = e.clipboardData;
		if (!data || data.getData('text/plain').trim()) return;
		const file = [...data.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
		if (!file) return;
		e.preventDefault();
		e.stopPropagation();
		void takeRef(file);
	});
	$('#vt-ref-x').addEventListener('click', () => {
		refPic = null;
		paintRef();
		focusNote();
	});
	for (const b of compose.querySelectorAll<HTMLButtonElement>('.vis button')) {
		b.addEventListener('click', () => {
			ctx.setVisibility(b.dataset.vis === 'private' ? 'private' : 'public');
			focusNote();
		});
	}
	$('#vt-mic').addEventListener('click', () => {
		// The microphone would record the video's own sound.
		if (player && !failed() && !player.paused()) freeze();
		void dict.start();
	});
	// A mark's chip: its × takes that mark off; the pointer over it shows which one it is.
	marksEl.addEventListener('click', (e) => {
		const i = Number((e.target as HTMLElement).closest<HTMLElement>('[data-drop]')?.dataset.drop ?? -1);
		if (i < 0 || i >= draft.marks.length || posting) return;
		draft.marks.splice(i, 1);
		if (!draft.marks.length) draft.at = null;
		flash = '';
		commit();
		focusNote();
	});
	function setHot(i: number): void {
		if (i === hot) return;
		hot = i;
		for (const chip of marksEl.querySelectorAll<HTMLElement>('.vt-shape')) chip.classList.toggle('hot', Number(chip.dataset.i) === i);
		paintMarks();
	}
	marksEl.addEventListener('pointerover', (e) => {
		setHot(Number((e.target as HTMLElement).closest<HTMLElement>('.vt-shape')?.dataset.i ?? -1));
	});
	marksEl.addEventListener('pointerout', (e) => {
		const to = e.relatedTarget as Node | null;
		if (!to || !marksEl.contains(to)) setHot(-1);
	});
	stamp.addEventListener('click', (e) => {
		if ((e.target as HTMLElement).closest('input,button')) return;
		const home = startOf(draft) ?? draft.tout;
		if (home == null || !player || failed()) return;
		player.pause();
		seekFrame(home);
	});
	unpinBtn.addEventListener('click', () => {
		draft.tin = draft.tout = null;
		autoIn = false;
		flash = '';
		commit();
		card.focus({ preventScroll: true });
	});
	manual.addEventListener('input', () => manual.classList.remove('bad'));
	manual.addEventListener('blur', () => {
		const r = parseSpan(manual.value);
		if (Number.isFinite(r.t)) manual.value = tidy(r.t) + (r.end !== undefined ? ` - ${tidy(r.end)}` : '');
	});

	// ---------- feed ----------
	feed.addEventListener('click', (e) => {
		const target = e.target as HTMLElement;
		const id = target.closest<HTMLElement>('.vt-note')?.dataset.id;
		const c = id ? list.find((x) => x.id === id) : undefined;
		if (!c) return;
		const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
		if (act === 'resolve' || act === 'reopen') {
			void call(`/comments/${c.id}/resolve`, { resolved: act === 'resolve' });
			return;
		}
		// The pasted image: small, or the column's full width. No repaint, so an
		// image already loaded stays on screen.
		if (act === 'ref') {
			const btn = target.closest<HTMLElement>('.vt-refimg');
			if (!btn) return;
			const big = !bigRefs.has(c.id);
			if (big) bigRefs.add(c.id);
			else bigRefs.delete(c.id);
			btn.classList.toggle('big', big);
			btn.setAttribute('aria-expanded', String(big));
			btn.title = big ? 'Show smaller' : 'Show larger';
			return;
		}
		if (act === 'edit') { startEdit(c); return; }
		if (act === 'cancel-edit') { stopEdit(); return; }
		if (act === 'save-edit') { void saveEdit(c); return; }
		if (act === 'delete') {
			if (armed !== c.id) {
				armed = c.id;
				renderFeed();
				setTimeout(() => { if (armed === c.id) { armed = null; renderFeed(); } }, 3000);
				return;
			}
			armed = null;
			if (selected === c.id) selected = null;
			void call(`/comments/${c.id}/delete`, {});
			return;
		}
		if (target.closest('.vt-acts,.vt-edit,.vt-edit-acts')) return;
		select(c.id);
	});
	feed.addEventListener('keydown', (e) => {
		const field = e.target as HTMLInputElement | HTMLTextAreaElement;
		if (e.key !== 'Enter' || e.isComposing || !selected) return;
		// Enter saves a rewritten note; Shift+Enter breaks the line.
		if (field.classList?.contains('vt-edit')) {
			if (e.shiftKey) return;
			e.preventDefault();
			const c = list.find((x) => x.id === editing);
			if (c) void saveEdit(c);
			return;
		}
		if (!field.classList?.contains('reply-input')) return;
		const text = field.value.trim();
		if (!text) return;
		e.preventDefault();
		field.value = '';
		void call(`/comments/${selected}/replies`, { text });
	});
	feed.addEventListener('input', (e) => {
		const field = e.target as HTMLElement;
		if (field.classList?.contains('vt-edit')) sizeEdit(field as HTMLTextAreaElement);
	});

	// ---------- transport ----------
	playBtn.addEventListener('click', toggle);
	prevBtn.addEventListener('click', () => stepNote(-1));
	nextBtn.addEventListener('click', () => stepNote(1));
	rateBtn.addEventListener('click', () => {
		if (!player) return;
		player.setRate(RATES[(RATES.indexOf(player.rate()) + 1) % RATES.length]);
		syncPlayer();
	});
	muteBtn.addEventListener('click', () => {
		if (!player) return;
		player.setMuted(!player.muted());
		syncPlayer();
	});

	let scrubbing = false, scrubSent = 0;
	const timeAt = (e: PointerEvent): number => {
		const r = track.getBoundingClientRect();
		return clamp01((e.clientX - r.left) / Math.max(1, r.width)) * duration();
	};
	function showTip(html: string, x: number): void {
		tip.innerHTML = html;
		const half = tip.offsetWidth / 2, w = track.clientWidth;
		tip.style.left = Math.min(Math.max(x, Math.min(half, w / 2)), Math.max(w - half, w / 2)) + 'px';
		tip.classList.add('on');
	}
	function noteTip(c: Comment, d: number): void {
		const m = c.media as MediaRef, s = stampOf(m);
		showTip(`<b>${s.at}${s.to ? ` – ${s.to}` : ''}</b>${esc(c.text.length > 90 ? c.text.slice(0, 90) + '…' : c.text)}`, (m.t / d) * track.clientWidth);
	}
	track.addEventListener('pointerdown', (e) => {
		if ((e.target as HTMLElement).closest('.vt-dot') || !duration() || e.button !== 0) return;
		e.preventDefault();
		scrubbing = true;
		track.classList.add('scrubbing');
		try { track.setPointerCapture(e.pointerId); } catch { /* keep going uncaptured */ }
		seekTo(timeAt(e));
	});
	track.addEventListener('pointermove', (e) => {
		const d = duration();
		if (!d) return;
		const t = timeAt(e);
		if (scrubbing) {
			// A Stream seek is a message round trip: a few a second is plenty.
			const sent = performance.now();
			if (sent - scrubSent > 70) { scrubSent = sent; seekTo(t); }
		}
		const dot = scrubbing ? null : (e.target as HTMLElement).closest<HTMLElement>('.vt-dot');
		const c = dot ? list.find((x) => x.id === dot.dataset.id) : undefined;
		if (c) { noteTip(c, d); return; }
		// The time under the pointer, on the frame it falls on.
		const f = fps();
		showTip(`<b>${clockMs(f ? frameOf(t, f) / f : t)}</b>`, (t / d) * track.clientWidth);
	});
	const endScrub = (e: PointerEvent): void => {
		if (!scrubbing) return;
		scrubbing = false;
		track.classList.remove('scrubbing');
		seekTo(timeAt(e));
	};
	track.addEventListener('pointerup', endScrub);
	track.addEventListener('pointercancel', endScrub);
	track.addEventListener('pointerleave', () => tip.classList.remove('on'));
	dotsEl.addEventListener('click', (e) => {
		const id = (e.target as HTMLElement).closest<HTMLElement>('.vt-dot')?.dataset.id;
		if (id) select(id);
	});
	// `focus` and `blur` on the way down: the widget keeps its focusin and
	// focusout from the page (see "the page does not hear the widget").
	dotsEl.addEventListener('focus', (e) => {
		const c = list.find((x) => x.id === (e.target as HTMLElement).dataset?.id);
		const d = duration();
		if (c && d) noteTip(c, d);
	}, true);
	dotsEl.addEventListener('blur', () => tip.classList.remove('on'), true);

	for (const b of card.querySelectorAll<HTMLButtonElement>('[data-vtool]')) {
		b.addEventListener('click', () => {
			tool = b.dataset.vtool as VTool;
			for (const o of card.querySelectorAll<HTMLButtonElement>('[data-vtool]')) o.setAttribute('aria-checked', String(o === b));
			hintEl.textContent = hint();
		});
	}
	$('#vt-exit').addEventListener('click', close);
	// The scrim (outside the card) backs out like Esc.
	root.addEventListener('pointerdown', (e) => { if (e.target === root) close(); });
	// A mouse press on the chrome hands the keys back to the player: Space after
	// choosing a tool plays the video instead of pressing the tool again.
	card.addEventListener('click', (e) => {
		if (e.detail > 0 && (e.target as HTMLElement).closest('.vt-head button,.vt-transport button')) card.focus({ preventScroll: true });
	});
	// The page behind stays put while the wheel is over the player.
	root.addEventListener('wheel', (e) => {
		if (!(e.target as HTMLElement).closest('#vt-feed,textarea')) e.preventDefault();
	}, { passive: false });

	// Ctrl+Z takes the note one step back: the last stroke, straight line or mark
	// off the frame, a mark that was removed back on it, an in or out point back
	// where it was, the last burst of typing out of the text box. Ctrl+Y,
	// Ctrl+Alt+Z and Ctrl+Shift+Z bring it forward again.
	function travel(dir: -1 | 1): void {
		const s = past.step(dir);
		if (!s) return;
		draft = copy(s.draft);
		putText(input, s.text);
		typed = s.text.trim().length > 0;
		autoIn = false;
		flash = '';
		// Marks show on their own moment only: the player goes back to it.
		if (draft.marks.length && draft.at != null && player && !failed() && !draftShown()) { player.pause(); seekFrame(draft.at); }
		nowKey = STALE;
		autosize();
		syncComposer();
		paintMarks();
		paintSpans();
	}
	addEventListener('keydown', (e) => {
		if (!ref || !player) return;
		const dir = undoKey(e);
		if (!dir) return;
		const target = keyTarget(e, ctx.root);
		// The time field, a reply and a note being rewritten keep the browser's
		// own undo; the page hears nothing of it.
		if (typesText(target) && target !== input && target !== spotInput) {
			if (target && ctx.root.contains(target)) e.stopPropagation();
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		if (!live && !posting) travel(dir);
	}, true);

	// Player keys while the theater is open. Capture phase: the page's own
	// shortcuts stay quiet behind the theater.
	// With Alt they work from anywhere, a text box included: Alt+P plays or
	// pauses, Alt+I and Alt+O set the in and out points, Alt+Left and Alt+Right
	// step a frame (and no longer take the browser a page back). Read by `code`:
	// on a Mac, Option makes another letter of the key. AltGr types its own
	// characters and is left alone, and on a Mac so is Option+arrow in a text
	// box, which moves the caret a word.
	// Without Alt they are the player's while no text box has the focus: the
	// arrows step a frame, with Shift five seconds. In the note's own box, while
	// it is empty, Left and Right step a frame too: the caret has nowhere to go.
	const mac = /Mac|iPhone|iPad/.test(navigator.platform);
	addEventListener('keydown', (e) => {
		if (!ref || !player || e.key === 'Escape' || e.ctrlKey || e.metaKey || e.getModifierState?.('AltGraph')) return;
		const target = keyTarget(e, ctx.root);
		const field = isField(target);
		const k = e.key;
		if (e.altKey) {
			const c = e.code;
			if (c === 'KeyP') playPause(target);
			else if (c === 'KeyI') setIn();
			else if (c === 'KeyO') setOut();
			else if ((c === 'ArrowLeft' || c === 'ArrowRight') && !(mac && field)) stepFrame(c === 'ArrowLeft' ? -1 : 1);
			else return;
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		// The splitter keeps its own arrows.
		if (target === split) return;
		const side = k === 'ArrowLeft' || k === 'ArrowRight';
		if (field && !(side && !e.shiftKey && (target === input || target === spotInput) && !input.value)) return;
		if (k === ' ' || k === 'k' || k === 'K') {
			if (k === ' ' && target?.tagName === 'BUTTON') return;
			toggle();
		} else if (side && e.shiftKey) seekTo(now() + (k === 'ArrowLeft' ? -5 : 5));
		else if (side) stepFrame(k === 'ArrowLeft' ? -1 : 1);
		else if (k === ',' || k === '.') stepFrame(k === ',' ? -1 : 1);
		else if (k === 'ArrowUp' || k === 'ArrowDown') stepNote(k === 'ArrowUp' ? -1 : 1);
		else if (k === 'i' || k === 'I') setIn();
		else if (k === 'o' || k === 'O') setOut();
		else if (k === 'm' || k === 'M') { if (!failed()) { player.setMuted(!player.muted()); syncPlayer(); } }
		else return;
		e.preventDefault();
		e.stopPropagation();
	}, true);

	// ---------- player state ----------
	function syncPlayer(): void {
		if (!player) return;
		const a = player.aspect();
		if (a && Math.abs(a - aspect) > 0.005) { aspect = a; layout(); }
		const off = player.failed();
		if (off !== root.classList.contains('failed')) {
			root.classList.toggle('failed', off);
			notice.textContent = !off ? ''
				: ref?.kind === 'stream'
					? 'This player cannot be driven from here. Play it with its own controls, then type the time of your note.'
					: 'This video did not load here. Its notes stay readable, and a new one goes in by time.';
			if (off) { draft = empty(); live = null; shot = null; autoIn = false; manual.value = tidy(now()); past.reset(noteNow()); }
			syncComposer();
			paintMarks();
		}
		const muted = player.muted();
		if (muted !== shownMuted) {
			shownMuted = muted;
			muteBtn.innerHTML = muted ? ICON.muted : ICON.sound;
			muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
		}
		const rate = player.rate();
		rateBtn.textContent = `${rate}×`;
		paintDots();
		paintSpans();
	}

	function tick(): void {
		raf = requestAnimationFrame(tick);
		if (!player) return;
		const t = now(), d = duration();
		const pct = d ? Math.min(100, (t / d) * 100) + '%' : '0%';
		if (fill.style.width !== pct) { fill.style.width = pct; head.style.left = pct; }
		// The clock names the frame on screen, which while playing trails the
		// playhead by a part of a frame.
		const off = failed(), f = fps();
		const shown = off ? t : frameNow();
		const clockText = clockMs(shown);
		if (clockText !== shownClock) { shownClock = clockText; nowEl.textContent = clockText; }
		const lenText = ` / ${clock(d)}`;
		if (lenText !== shownLen) { shownLen = lenText; lenEl.textContent = lenText; }
		const frameText = f ? `frame ${frameOf(shown, f)} · ${f} fps` : '';
		if (frameText !== shownFrame) { shownFrame = frameText; frameNoEl.textContent = frameText; }
		const sec = `${clock(t)} of ${clock(d)}`;
		if (sec !== shownSec) {
			shownSec = sec;
			track.setAttribute('aria-valuenow', String(Math.round(t)));
			track.setAttribute('aria-valuetext', sec);
		}
		syncStamp();
		const paused = player.paused();
		if (paused !== shownPaused) {
			shownPaused = paused;
			playBtn.innerHTML = paused ? ICON.play : ICON.pause;
			playBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
		}
		const here = list.filter(isNow).map((c) => c.id);
		const key = here.join(',') + (draftShown() ? '+' : '');
		if (key !== nowKey) {
			nowKey = key;
			for (const el of feed.querySelectorAll<HTMLElement>('.vt-note')) el.classList.toggle('now', here.includes(el.dataset.id as string));
			paintMarks();
		}
	}

	// ---------- open / close ----------
	function teardown(): void {
		cancelAnimationFrame(raf);
		dict.cancel();
		player?.destroy();
		player?.el.remove();
		player = null;
		ref = null;
		live = null;
		hover = null;
		shift = ghostOn = false;
		hot = -1;
		shot = null;
		draft = empty();
		list = [];
		knownFps = 0;
		selected = armed = editing = null;
		flash = editError = '';
		input.value = spotInput.value = '';
		typed = autoIn = false;
		spotBox.hidden = true;
		refPic = null;
		paintRef();
		bigRefs.clear();
		grab = null;
		split.classList.remove('dragging');
		tip.classList.remove('on');
		inkEl.innerHTML = pinsEl.innerHTML = spansEl.innerHTML = marksEl.innerHTML = '';
	}

	function open(next: MediaRef, opts: { at?: number; noteId?: string; pageVideo?: PageVideo } = {}): void {
		if (ref) teardown();
		else lastFocus = ctx.root.activeElement ?? document.activeElement;
		ref = { ...next, t: 0 };
		readList();
		const note = opts.noteId ? list.find((c) => c.id === opts.noteId) : undefined;
		selected = note?.id ?? null;
		nowKey = STALE;
		dotsKey = spansKey = feedKey = chipsKey = '';
		shownClock = shownLen = shownFrame = shownSec = shownStamp = '';
		shownPaused = shownMuted = null;
		const back = parked?.id === ref.id ? parked : null;
		parked = null;
		opts.pageVideo?.pause();
		const start = Math.max(0, opts.at ?? (back && startOf(back.draft)) ?? opts.pageVideo?.time() ?? 0);
		aspect = ref.aspect && ref.aspect > 0 ? ref.aspect : 16 / 9;
		// A file video opens on the middle of the frame a time names, as a seek does.
		const rate = note?.media?.fps || knownFps;
		const first = ref.kind !== 'file' || !start ? start : rate ? (frameOf(start, rate) + 0.5) / rate : start + 0.001;
		player = createPlayer(ref, first, syncPlayer);
		frame.prepend(player.el);
		const mine = ref;
		void probeAspect(ref).then((a) => { if (a && ref === mine && !player?.aspect()) { aspect = a; layout(); } });
		draft = back ? copy(back.draft) : empty();
		input.value = back?.text ?? '';
		typed = input.value.trim().length > 0;
		refPic = back?.pic ?? null;
		paintRef();
		past.reset(noteNow());
		manual.value = tidy(start);
		manual.classList.remove('bad');
		let name = ref.title ?? '';
		if (!name && ref.kind === 'file') {
			try { name = decodeURIComponent(new URL(ref.src ?? ref.id).pathname.split('/').pop() ?? ''); } catch { /* an odd URL: no name */ }
		}
		nameEl.textContent = name;
		nameEl.title = name;
		nameEl.hidden = !name;
		root.classList.remove('failed');
		notice.textContent = '';
		root.classList.add('open');
		syncVisibility();
		renderFeed();
		paintDots();
		syncPlayer();
		layout();
		autosize();
		raf = requestAnimationFrame(tick);
		card.focus({ preventScroll: true });
		if (selected) feed.querySelector(`[data-id="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
		ctx.onToggle();
	}

	function close(): void {
		if (!ref) return;
		parked = input.value.trim() || hasDraft() || refPic ? { id: ref.id, text: input.value, draft: copy(draft), pic: refPic } : null;
		teardown();
		root.classList.remove('open');
		ctx.onToggle();
		(lastFocus as HTMLElement | null)?.focus?.({ preventScroll: true });
		lastFocus = null;
	}

	function escape(): void {
		if (dict.busy()) dict.cancel();
		else if (editing) stopEdit();
		else close();
	}

	function render(): void {
		if (!ref) return;
		readList();
		if (selected && !list.some((c) => c.id === selected)) selected = null;
		if (editing && editing !== selected) { editing = null; editError = ''; }
		renderFeed();
		paintDots();
		paintSpans();
		nowKey = STALE;
	}

	// The window, the stage or the transport changed size: lay out again, once a
	// frame. (Laying out inside the observer's own delivery would resize what it
	// watches, which the browser reports to the page as an error.)
	const relay = (): void => {
		if (relaid) return;
		relaid = requestAnimationFrame(() => { relaid = 0; if (ref) layout(); });
	};
	if (typeof ResizeObserver === 'function') {
		const seen = new ResizeObserver(relay);
		for (const el of [root, stage, transport]) seen.observe(el);
	} else addEventListener('resize', relay);
	narrow.addEventListener?.('change', relay);

	return { isOpen: () => !!ref, current: () => ref?.id ?? null, open, close, escape, render, syncVisibility };
}
