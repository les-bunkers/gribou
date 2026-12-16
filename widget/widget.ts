// Gribou widget — drop into any page with:
//   <script src="https://<worker>/widget.js" data-room="client-page" defer></script>
// Reviewers sign in through Cloudflare Access (email code); the Worker's session
// token lives in localStorage per page origin.
// A single-page app whose items share one path and are named in the hash
// (#item=<slug>) adds data-view="hash": comments and drafts are then per item.
//
// Built twice (scripts/build-widget.mjs): the tag build above, and the extension build
// (EXT), which the Gribou extension runs as a content script on any page
// while its toolbar toggle is on (extension/background.js). The extension
// build lives in the extension's isolated world: one sign-in in chrome.storage
// serves every site, and the page's own scripts never see the token.
import { domToCanvas } from 'modern-screenshot';
import type {
	AnnotationAnchor, Author, Comment, CommentMark, ElementInfo, Me, MediaRef, Pt, Rect, Shape, ShotKind, TextAnchor, Visibility,
} from './types';
import { esc, stampWords, strokesOf } from './types';
import { arrowStrokes, bounds, inkD, moveStrokes, pathD, pinFor, rectStroke, type Box } from './shapes';
import { pageVideos, streamThumb, type PageVideo } from './media';
import { createDictation, DICTATION_OFF } from './dictation';
import { applyChanges, changeSummary, openTweaks, type Changes, type TweakSession } from './tweaks';
import { EXTRA_CSS, ICON, THEATER_HTML, TOOLS_HTML } from './extras';
import { createTheater, videoShotHTML } from './theater';
import { createHistory, putText, typesText, undoKey } from './history';
import { createStage, STAGE_ATTR, STAGE_CLOSING, STAGE_CSS, STAGE_EXIT, STAGE_HTML, STAGE_UI_ID } from './stage';

declare const EXT: boolean;
declare const EXT_ORIGIN: string;
// The extension API, present only in the extension build's content-script world.
declare const chrome: any;

// One widget per page: the build wraps this whole file in a check for an
// existing #annotate-root (scripts/build-widget.mjs), so the extension's widget
// and the page's own tag never both run.

// Comment, anchor and mark types live in ./types (shared with the theater).
// Where a text annotation's quote sits in the CURRENT document. 'found' = the
// exact quote is still there; 'changed' = the quote is gone but its section was
// located (the text was corrected — render green, offer a diff); 'lost' = not
// even the section could be found.
interface TextPlacement {
	state: 'found' | 'changed' | 'lost';
	rects: Rect[];
	currentSectionText?: string;
	// Live handles for cheap geometry refresh when an inner container scrolls:
	// re-measure the same Range/element instead of re-running the text search.
	range?: Range;
	sectionEl?: HTMLElement;
}

const script = EXT ? null : document.currentScript as HTMLScriptElement;
const ORIGIN = EXT ? EXT_ORIGIN : new URL(script!.src).origin;
// The page's slug. One room = one URL: the server binds the slug to the first
// page that uses it and hands every other URL tagged with it (SPA views, deep
// links, a copied tag) a child room — see resolveRoom. The extension build has
// no tag of its own: it borrows the page's tag when one sits in the DOM, else
// asks the server for the room already bound to the URL (SLUG = '').
const tag = EXT
	? document.querySelector<HTMLScriptElement>(`script[src^="${EXT_ORIGIN}/widget.js"][data-room]`)
	: script;
const tagRoom = tag?.dataset.room;
// data-view="hash": a single-page app that keeps one path and names its open
// item in the hash (the funnel editor: #item=<slug>) opts in. The item then
// scopes comments, badge, sidebar and drafts the way a path does; the room
// stays the page's. Without the attribute the hash means nothing, as before.
const HASH_VIEW = tag?.dataset.view === 'hash';
const BASE_ROOM = (tagRoom || `${location.host}${location.pathname}`)
	.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) || 'default';
const SLUG = EXT && !tagRoom ? '' : BASE_ROOM;
let ROOM = BASE_ROOM;
const LS_KEY = 'annotate_token';

// ---- token bootstrap (from #annotate_token= after the auth redirect) ----
// The extension build loads its token from chrome.storage in boot().
const hashMatch = EXT ? null : location.hash.match(/annotate_token=([^&]+)/);
if (hashMatch) {
	localStorage.setItem(LS_KEY, hashMatch[1]);
	history.replaceState(null, '', location.pathname + location.search);
}
let token: string | null = EXT ? null : localStorage.getItem(LS_KEY);

// chrome.storage throws once the extension reloads under a still-open page.
function extStorage<T>(fn: (area: any) => Promise<T>): Promise<T | null> {
	try { return fn(chrome.storage.local).catch(() => null); } catch { return Promise.resolve(null); }
}

// Persisted widget state: UI toggles + unposted drafts (see "persisted state"
// near boot). Tag build: the page's localStorage — per origin, and synchronous,
// so a write from pagehide lands. Extension build: chrome.storage.local — async
// and shared by every site, so per-origin keys carry the origin. These keys
// never hold the session token.
interface Store {
	get(key: string): Promise<unknown>;
	set(key: string, value: unknown): void;
	remove(key: string): void;
	entries(prefix: string): Promise<[string, unknown][]>;
}
const store: Store = EXT
	? {
		get: (key) => extStorage((s) => s.get(key)).then((r) => (r as Record<string, unknown> | null)?.[key] ?? null),
		set: (key, value) => { void extStorage((s) => s.set({ [key]: value })); },
		remove: (key) => { void extStorage((s) => s.remove(key)); },
		entries: (prefix) => extStorage((s) => s.get(null)).then((all) =>
			Object.entries((all ?? {}) as Record<string, unknown>).filter(([k]) => k.startsWith(prefix))),
	}
	: {
		get: async (key) => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } },
		set: (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* blocked or full */ } },
		remove: (key) => { try { localStorage.removeItem(key); } catch { /* blocked */ } },
		entries: async (prefix) => {
			const out: [string, unknown][] = [];
			try {
				for (let i = 0; i < localStorage.length; i++) {
					const k = localStorage.key(i);
					if (!k?.startsWith(prefix)) continue;
					let v: unknown = null;
					try { v = JSON.parse(localStorage.getItem(k) ?? 'null'); } catch { /* corrupt: expires below */ }
					out.push([k, v]);
				}
			} catch { /* blocked */ }
			return out;
		},
	};

// The server's page identity (src/roomurl.ts urlKey): lowercase host + decoded
// path, minus query, hash, trailing slashes and a trailing index.html.
function urlKeyOf(href: string): string {
	let u: URL;
	try { u = new URL(href, location.href); } catch { return location.host.toLowerCase() + location.pathname; }
	let path = u.pathname;
	try { path = decodeURIComponent(path); } catch { /* malformed escape: keep the raw path */ }
	return u.host.toLowerCase() + path.replace(/\/index\.html?$/i, '').replace(/\/+$/, '');
}

// Hash views: the view a URL names, as '#item=<slug>' ('' on the page itself,
// and always '' without data-view="hash"). Other hash parameters (a version,
// the sign-in token) are not part of it.
function viewOf(href: string): string {
	if (!HASH_VIEW) return '';
	const at = href.indexOf('#');
	if (at === -1) return '';
	let item = '';
	try { item = (new URLSearchParams(href.slice(at + 1)).get('item') ?? '').trim().toLowerCase(); } catch { /* malformed hash: no view */ }
	return item ? `#item=${encodeURIComponent(item)}` : '';
}
// This page as comments and drafts record it: the URL without its hash, plus the open view.
const pageHref = (): string => location.href.split('#')[0] + viewOf(location.href);
// A draft belongs to one page and, under hash views, to one view of it.
const draftKeyOf = (href: string): string => urlKeyOf(href) + viewOf(href);

// principal = whose private comments this session sees (itself, or the human behind an AI code)
let me: Me | null = null;
// Composer default; the last choice sticks per origin.
let visibility: Visibility = 'public';
try { if (localStorage.getItem('annotate_visibility') === 'private') visibility = 'private'; } catch { /* storage blocked */ }
let settingsOpen = false;
let comments: Comment[] = [];
let commenting = false;
let drawing = false;
let currentPoints: Pt[] = [];
// Shift with the pen draws straight. `lineFrom` is where a Shift+click starts:
// the end of the drawing's last stroke. `penAt` and `shiftHeld` preview that
// line while the pointer rests between the two clicks.
let lineFrom: Pt | null = null;
let penAt: Pt | null = null;
let shiftHeld = false;
let ghostLine = false;
let pendingStrokes: Pt[][] = [];
let pendingAnchor: AnnotationAnchor | undefined;
// How comment mode marks the page. Select: click an element, drag a box, drag
// across text. Draw: freehand. Arrow: a straight arrow. Box: a rectangle,
// over text too. Move: drag an element where it should go. The last one sticks.
// Interact marks nothing: the pointer goes through to the page, which answers
// it under the marks (a menu opened, a hover state shown, a field filled) before
// it is marked up. It is passed through, so it is never the one that sticks.
type Tool = 'select' | 'pen' | 'arrow' | 'rect' | 'move' | 'interact';
type MarkTool = Exclude<Tool, 'interact'>;
const TOOLS: Tool[] = ['select', 'pen', 'arrow', 'rect', 'move', 'interact'];
let tool: Tool = 'select';
// The marking tool Interact hands the pointer back to.
let markTool: MarkTool = 'select';
// I pressed from a marking tool. Let go at once, Interact stays on; held, or
// with a press on the page meanwhile, it was a pass and the marking tool is back.
let spring: { at: number; used: boolean } | null = null;
// Where the pointer last was, and whether on the page itself (not on the widget).
let lastPointer: { x: number; y: number; page: boolean } | null = null;
// The page's view of the pointer, held where it stood: while it is, the page
// hears nothing of the pointer going elsewhere, so what it shows on hover from
// its scripts (a menu, a tooltip) stays up. `at` = what it believes is pointed at.
// `draft` = held for one comment (C): it ends with that draft. Otherwise it is
// the marking surface's, and lasts until the pointer is the page's again.
let pointerHold: { at: Element | null; draft: boolean } | null = null;
// The screen held as a picture under the ink (Freeze): what the reviewer saw at
// that instant, hover states included, to mark up at leisure.
let still: { shot: ViewShot; left: number; top: number } | null = null;
let freezing = false;
// What the draft is (absent = freehand) and, for a picked element, the element
// itself with whatever the reviewer is trying on it.
let pendingShape: Shape | undefined;
let pendingEl: ElementInfo | undefined;
let pickTarget: HTMLElement | null = null;
let tweaks: TweakSession | null = null;
// Changes restored with a draft, shown again once its element is found.
let pendingChanges: Changes | null = null;
// Select / Arrow drag in progress: where it started (page px) and on what.
let dragFrom: {
	at: Pt; x: number; y: number; target: HTMLElement | null; moved: boolean;
	caret: { node: Text; offset: number } | null;
} | null = null;
// The arrow or box being dragged out, before it becomes the draft.
let liveShape: { strokes: Pt[][]; shape: Shape } | null = null;
// A comment can hold several marks: an element, an arrow, a box, a drawing, a
// move. The newest one lives in the pending* variables above (with its tweak
// session); the earlier ones wait here, each with its own element and changes.
// Marking the page while the composer is open adds to the same comment.
interface MoveState {
	/** where the element stood before the move, page px */
	origin: Box;
	/** the translate it had of its own, px */
	base: Pt;
	/** how far it has been dragged, px */
	d: Pt;
}
interface DraftMark {
	shape: Shape;
	strokes: Pt[][];
	anchor?: AnnotationAnchor;
	el?: ElementInfo;
	target: HTMLElement | null;
	tweaks: TweakSession | null;
	changes: Changes | null;
	move?: MoveState;
}
let doneMarks: DraftMark[] = [];
let pendingMove: MoveState | undefined;
// The text highlight is the newest mark (the composer stands by it).
let textNewest = false;
// Move tool drag in progress. ready = false while the "before" shot is taken:
// the element waits for it before it follows the pointer.
let moveDrag: {
	el: HTMLElement; at: Pt; x: number; y: number; started: boolean; created: boolean;
	ready: boolean; d0: Pt; transition: [string, string] | null;
} | null = null;
// Shown once per page: marks made while the composer is open join the comment.
let addHintShown = false;
// Element under the pointer in Select, and the video it is (or sits in).
let hoverEl: HTMLElement | null = null;
let hoverVideo: PageVideo | null = null;
// A sidebar card previewing its proposed change on the page: comment id → undo.
let previewing: { id: string; undo: () => void } | null = null;
let showResolved = false;
let activeThread: string | null = null;
let panelOpen = false;
let ws: WebSocket | null = null;
let wsRetries = 0;
let pingTimer: ReturnType<typeof setInterval> | undefined;
let editing: { kind: 'comment' | 'reply'; id: string } | null = null;
let armedDelete: string | null = null;
let menuOpen = false;
let inkVisible = true;
// Sidebar filters: live search + author ("from") + created-at date range.
let filterQuery = '';
let filterAuthor = '';
let filterFrom = '';
let filterTo = '';
let filtersOpen = false;
// Text-highlight state: live drag selection, then the captured draft.
let selecting: { start: { node: Text; offset: number }; end: { node: Text; offset: number } } | null = null;
let liveRects: Rect[] = [];
interface TextDraft { anchor: TextAnchor; rects: Rect[]; strokes: Pt[][]; elementAnchor?: AnnotationAnchor }
let pendingText: TextDraft | null = null;
let textHover = false;
// The reviewer's view, grabbed from the live tab when the draft completed.
let pendingShot: ViewShot | null = null;
// Bumped on every cancel, so a frame still in flight never attaches to a dead draft.
let draftSeq = 0;
let snapping = false;
// Draft persistence: the page (URL + its urlKey) the in-memory draft belongs
// to, and the viewport width its points were drawn at when a restore could not
// re-place them on a live anchor (otherwise posts use the current width).
let draftUrl = '';
let draftKey: string | null = null;
let draftViewportW: number | undefined;
// Undo and redo of the draft, one state per step: a mark or pen stroke added or
// removed, a move, a burst of changes tried on an element, a burst of typing, a
// cancel. A mark keeps its live element, so a step back puts the page itself back.
interface HistMark {
	shape: Shape;
	strokes: Pt[][];
	anchor?: AnnotationAnchor;
	el?: ElementInfo;
	target: HTMLElement | null;
	changes: Changes | null;
	move?: MoveState;
}
interface HistState {
	/** oldest first; the last one is the current mark */
	marks: HistMark[];
	text: TextDraft | null;
	textNewest: boolean;
	/** the comment box's text */
	body: string;
	/** what tells two sets of marks apart; empty = no draft */
	sig: string;
	/** where the comment box stood when the state was left */
	popAt: Pt | null;
	/** the view shot of the draft this state belongs to, shared by its states */
	shots: { shot: ViewShot | null };
	viewportW: number | undefined;
}
let histShots: HistState['shots'] = { shot: null };
const draftHist = createHistory<HistState>(
	{ marks: [], text: null, textNewest: false, body: '', sig: '', popAt: null, shots: histShots, viewportW: undefined },
	(a, b) => a.sig === b.sig && a.body === b.body,
);
// True while a step of the history is being shown: what that changes is no new step.
let histBusy = false;
// Pen mode restored from storage has no click behind it, and getDisplayMedia
// needs one: the share prompt waits for the first completed draft.
let captureDeferred = false;
// Bumped whenever the page's DOM or URL changes; invalidates cached text placements.
let domVersion = 0;
// Bumped when an inner container scrolls (lightbox, modal, editor slide):
// content moved without any DOM change, so only geometry needs refreshing.
let geoVersion = 0;
const placementCache = new Map<string, { v: number; g: number; p: TextPlacement }>();

async function api(path: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	headers.set('Authorization', 'Bearer ' + token);
	const res = await fetch(`${ORIGIN}/api${path}`, { ...init, headers });
	if (res.status === 401) {
		token = null;
		if (EXT) void extStorage((s) => s.remove('token'));
		else localStorage.removeItem(LS_KEY);
		renderAll();
	}
	return res;
}

// Extension build: the service worker runs the sign-in in a popup and stores
// the token; chrome.storage.onChanged (boot) picks it up in every tab.
let loginPending = false;
function login(): void {
	if (EXT) {
		loginPending = true;
		try { void chrome.runtime.sendMessage({ type: 'login' }); } catch { /* extension reloaded: page reload needed */ }
		return;
	}
	// The sign-in returns to the page without its hash: a host that keeps state
	// there (hash views) hears this first and can put it aside.
	try { dispatchEvent(new CustomEvent('annotate:login')); } catch { /* no CustomEvent: nothing to tell */ }
	location.href = `${ORIGIN}/auth/login?redirect=${encodeURIComponent(location.href.split('#')[0])}`;
}

function ago(ts: number): string {
	const s = Math.max(0, (Date.now() - ts) / 1000);
	if (s < 60) return 'just now';
	if (s < 3600) return `${Math.floor(s / 60)} min ago`;
	if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
	return new Date(ts).toLocaleDateString();
}

// ---------- page scoping ----------
// A SPA rewrites its path per view (the funnel editor's Present deep links);
// comments render only on the path where they were made. Legacy comments
// without a stored pageUrl keep showing everywhere.
const normPath = (p: string): string => {
	try { return decodeURIComponent(p).replace(/\/+$/, '') || '/'; } catch { return p.replace(/\/+$/, '') || '/'; }
};
// Under hash views the open item counts too: a comment made on one item stays
// off the board and off every other item, and a board comment off the items.
function samePath(pageUrl?: string): boolean {
	if (!pageUrl) return true;
	try {
		const u = new URL(pageUrl, location.href);
		return normPath(u.pathname) === normPath(location.pathname) && viewOf(u.href) === viewOf(location.href);
	} catch { return true; }
}
const commentPath = (c: Comment): string => {
	try { return c.pageUrl ? normPath(new URL(c.pageUrl, location.href).pathname) : ''; } catch { return ''; }
};

// ---------- text search (re-anchoring quotes in the live DOM) ----------
const normText = (s: string): string => s.replace(/\s+/g, ' ').trim();

interface TextIndex { norm: string; pos: { node: Text; offset: number }[] }

// Concatenates the visible text under `root` with whitespace runs collapsed,
// keeping a per-character map back to (text node, offset) so a match converts
// into a live Range.
function buildTextIndex(root: HTMLElement): TextIndex {
	const pos: { node: Text; offset: number }[] = [];
	let norm = '';
	let lastSpace = true;
	const visible = new Map<Element, boolean>();
	const isVisible = (el: Element | null): boolean => {
		if (!el) return false;
		const hit = visible.get(el);
		if (hit !== undefined) return hit;
		const style = getComputedStyle(el);
		const ok = style.display !== 'none' && style.visibility !== 'hidden' && isConnectedVisible(el.parentElement);
		visible.set(el, ok);
		return ok;
	};
	const isConnectedVisible = (el: Element | null): boolean => (el && el !== document.documentElement ? isVisible(el) : true);
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => {
			const parent = node.parentElement;
			if (!parent || parent.closest('script,style,noscript,template,#annotate-root')) return NodeFilter.FILTER_REJECT;
			return isVisible(parent) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
		},
	});
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		const data = node.data;
		for (let i = 0; i < data.length; i++) {
			if (/\s/.test(data[i])) {
				if (lastSpace) continue;
				norm += ' ';
				pos.push({ node, offset: i });
				lastSpace = true;
			} else {
				norm += data[i];
				pos.push({ node, offset: i });
				lastSpace = false;
			}
		}
	}
	return { norm, pos };
}

let bodyIndexCache: { v: number; index: TextIndex } | null = null;
function bodyIndex(): TextIndex {
	if (!bodyIndexCache || bodyIndexCache.v !== domVersion) {
		bodyIndexCache = { v: domVersion, index: buildTextIndex(document.body) };
	}
	return bodyIndexCache.index;
}

function rangeFromMatch(index: TextIndex, start: number, len: number): Range | null {
	const first = index.pos[start], last = index.pos[start + len - 1];
	if (!first || !last) return null;
	const range = document.createRange();
	range.setStart(first.node, first.offset);
	range.setEnd(last.node, last.offset + 1);
	return range;
}

// Page-pixel rects of a range, merged per line so a highlight is one box per
// rendered line instead of one per text-node fragment.
function rectsOfRange(range: Range): Rect[] {
	const [px, py] = origin();
	const raw = Array.from(range.getClientRects())
		.filter((r) => r.width > 0 && r.height > 0)
		.map((r) => ({ x: r.left + px, y: r.top + py, w: r.width, h: r.height }))
		.sort((a, b) => a.y - b.y || a.x - b.x);
	const merged: Rect[] = [];
	for (const r of raw) {
		const prev = merged[merged.length - 1];
		if (prev && Math.abs(prev.y - r.y) < 5 && r.x <= prev.x + prev.w + 8) {
			const right = Math.max(prev.x + prev.w, r.x + r.w);
			prev.w = right - prev.x;
			prev.h = Math.max(prev.h, r.h);
		} else {
			merged.push({ ...r });
		}
	}
	return merged;
}

// Intersects page-px rects with every overflow-clipping ancestor of `node`, so
// marks inside an inner scroller (a lightbox, the funnel editor's Present
// slide) disappear when their text scrolls out of the box instead of floating
// over unrelated content.
function clipToScrollers(node: Node | null, rects: Rect[]): Rect[] {
	let el = node instanceof Element ? node as HTMLElement : node?.parentElement ?? null;
	let out = rects;
	const [px, py] = origin();
	for (; el && el !== document.body && out.length; el = el.parentElement) {
		const s = getComputedStyle(el);
		if (!/(auto|scroll|hidden|clip)/.test(s.overflowX + s.overflowY)) continue;
		const b = el.getBoundingClientRect();
		const cx0 = b.left + px, cy0 = b.top + py;
		const cx1 = cx0 + b.width, cy1 = cy0 + b.height;
		out = out
			.map((r) => {
				const x0 = Math.max(r.x, cx0), y0 = Math.max(r.y, cy0);
				const x1 = Math.min(r.x + r.w, cx1), y1 = Math.min(r.y + r.h, cy1);
				return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
			})
			.filter((r) => r.w > 1 && r.h > 1);
	}
	return out;
}

function sectionRootFor(anchor: TextAnchor): HTMLElement | null {
	if (anchor.sectionId) {
		const el = anchorElement(anchor.sectionId);
		if (el) return el;
	}
	return null;
}

// Locates a text annotation's quote in the current document. Exact quote found
// → 'found' + its rects. Quote gone but the section located → 'changed' (the
// copy was corrected) + the section's rect and current text for the diff.
function placeTextAnchor(c: Comment): TextPlacement {
	const anchor = c.textAnchor!;
	const needle = normText(anchor.selected);
	if (!needle) return { state: 'lost', rects: [] };
	const scoped = sectionRootFor(anchor);
	// Hash views put every item under one path, and the same words can sit on
	// several of them (or on another tab of the same one). A quote is looked for
	// in its own section only; a section that is not on screen is not searched
	// for across the page.
	const strict = HASH_VIEW && !!anchor.sectionId;
	if (strict && !scoped) return { state: 'lost', rects: [] };
	const tryFind = (index: TextIndex): Range | null => {
		const starts: number[] = [];
		for (let at = index.norm.indexOf(needle); at !== -1 && starts.length < 24; at = index.norm.indexOf(needle, at + 1)) starts.push(at);
		if (!starts.length) return null;
		let best = starts[0], bestScore = -1;
		const prefix = normText(anchor.prefix ?? '');
		const suffix = normText(anchor.suffix ?? '');
		for (const at of starts) {
			let score = 0;
			if (prefix) {
				const before = index.norm.slice(Math.max(0, at - prefix.length), at);
				score += sharedSuffix(before, prefix);
			}
			if (suffix) {
				const after = index.norm.slice(at + needle.length, at + needle.length + suffix.length);
				score += sharedPrefix(after, suffix);
			}
			if (score > bestScore) { bestScore = score; best = at; }
		}
		return rangeFromMatch(index, best, needle.length);
	};
	const range = (scoped && tryFind(buildTextIndex(scoped))) || (strict ? null : tryFind(bodyIndex()));
	if (range) {
		const rects = rectsOfRange(range);
		// Clipped-empty still counts as found: the quote exists, it is merely
		// scrolled out of its container right now.
		if (rects.length) return { state: 'found', rects: clipToScrollers(range.commonAncestorContainer, rects), range };
	}
	// Quote gone: find the section for the green "corrected" state + diff.
	// Probe surviving fragments of the stored section text (start, middle, end)
	// to land on the actual edited block; the sectionId element is the fallback,
	// since it may wrap several blocks and would over-scope the diff.
	let sectionEl: HTMLElement | null = null;
	if (anchor.sectionText) {
		const stored = normText(anchor.sectionText);
		const probes = [stored.slice(0, 60), stored.slice(Math.max(0, (stored.length - 60) >> 1), (stored.length + 60) >> 1), stored.slice(-60)];
		const index = scoped ? buildTextIndex(scoped) : bodyIndex();
		for (const probe of probes) {
			if (probe.length < 12) continue;
			const at = index.norm.indexOf(probe);
			if (at === -1) continue;
			const r = rangeFromMatch(index, at, probe.length);
			const el = r?.commonAncestorContainer instanceof Element
				? r.commonAncestorContainer as HTMLElement
				: r?.commonAncestorContainer.parentElement ?? null;
			if (el) { sectionEl = blockAncestor(el); break; }
		}
	}
	if (!sectionEl) sectionEl = scoped;
	if (sectionEl) {
		const r = sectionEl.getBoundingClientRect();
		if (r.width && r.height) {
			return {
				state: 'changed',
				rects: clipToScrollers(sectionEl, [{ x: r.left + ox(), y: r.top + oy(), w: r.width, h: r.height }]),
				currentSectionText: sectionText(sectionEl),
				sectionEl,
			};
		}
	}
	return { state: 'lost', rects: [] };
}

// Content moved without changing (inner-container scroll): re-measure the
// placement's live Range/element — no text search, cheap enough per frame.
function refreshGeometry(p: TextPlacement): void {
	if (p.state === 'found' && p.range) {
		p.rects = clipToScrollers(p.range.commonAncestorContainer, rectsOfRange(p.range));
	} else if (p.state === 'changed' && p.sectionEl) {
		const r = p.sectionEl.getBoundingClientRect();
		p.rects = r.width && r.height
			? clipToScrollers(p.sectionEl, [{ x: r.left + ox(), y: r.top + oy(), w: r.width, h: r.height }])
			: [];
	}
}

function getPlacement(c: Comment): TextPlacement {
	const hit = placementCache.get(c.id);
	if (hit && hit.v === domVersion) {
		if (hit.g !== geoVersion) { refreshGeometry(hit.p); hit.g = geoVersion; holdPlacement(hit.p); }
		return hit.p;
	}
	const p = placeTextAnchor(c);
	placementCache.set(c.id, { v: domVersion, g: geoVersion, p });
	holdPlacement(p);
	return p;
}
// See `held`: a quote inside something that stays put on the screen.
function holdPlacement(p: TextPlacement): void {
	const n = p.state === 'found' ? p.range?.commonAncestorContainer : p.state === 'changed' ? p.sectionEl : null;
	hold(n instanceof Element ? n : n?.parentElement);
}

const sharedPrefix = (a: string, b: string): number => {
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	return i;
};
const sharedSuffix = (a: string, b: string): number => {
	let i = 0;
	while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
	return i;
};

function blockAncestor(el: HTMLElement): HTMLElement {
	let cur: HTMLElement | null = el;
	while (cur && cur !== document.body) {
		const d = getComputedStyle(cur).display;
		if (d && !d.startsWith('inline') && d !== 'contents') return cur;
		cur = cur.parentElement;
	}
	return document.body;
}

const sectionText = (el: HTMLElement): string => normLines(el.innerText ?? el.textContent ?? '').slice(0, 8000);
const normLines = (s: string): string => s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

// ---------- word diff (stored section vs current, for corrected annotations) ----------
type DiffOp = { t: -1 | 0 | 1; text: string };
function wordDiff(before: string, after: string): DiffOp[] {
	const a = before.split(/\s+/).filter(Boolean), b = after.split(/\s+/).filter(Boolean);
	// Trim the common frame first so the LCS table stays small.
	let lo = 0;
	while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
	let hi = 0;
	while (hi < a.length - lo && hi < b.length - lo && a[a.length - 1 - hi] === b[b.length - 1 - hi]) hi++;
	const am = a.slice(lo, a.length - hi), bm = b.slice(lo, b.length - hi);
	const ops: DiffOp[] = [];
	const push = (t: -1 | 0 | 1, words: string[]): void => {
		if (!words.length) return;
		const prev = ops[ops.length - 1];
		if (prev && prev.t === t) prev.text += ' ' + words.join(' ');
		else ops.push({ t, text: words.join(' ') });
	};
	push(0, a.slice(0, lo));
	if (am.length * bm.length > 250_000) {
		// Too big for LCS — mark the whole middle as replaced.
		push(-1, am);
		push(1, bm);
	} else if (am.length || bm.length) {
		const n = am.length, m = bm.length;
		const table = new Uint16Array((n + 1) * (m + 1));
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				table[i * (m + 1) + j] = am[i] === bm[j]
					? table[(i + 1) * (m + 1) + j + 1] + 1
					: Math.max(table[(i + 1) * (m + 1) + j], table[i * (m + 1) + j + 1]);
			}
		}
		let i = 0, j = 0;
		while (i < n && j < m) {
			if (am[i] === bm[j]) { push(0, [am[i]]); i++; j++; }
			else if (table[(i + 1) * (m + 1) + j] >= table[i * (m + 1) + j + 1]) { push(-1, [am[i]]); i++; }
			else { push(1, [bm[j]]); j++; }
		}
		push(-1, am.slice(i));
		push(1, bm.slice(j));
	}
	push(0, a.slice(a.length - hi));
	return ops;
}

function diffHTML(before: string, after: string): string {
	return wordDiff(normText(before), normText(after)).map((op) =>
		op.t === 0 ? `<span>${esc(op.text)}</span>` : op.t === -1 ? `<del>${esc(op.text)}</del>` : `<ins>${esc(op.text)}</ins>`
	).join(' ');
}

// ---------- Typeface ----------
// Allo by Josh Puckett (SIL Open Font License 1.1), served by the Gribou
// server from /fonts. A @font-face rule inside a shadow root registers
// nothing, so the face joins the page's own font set, under a family name no
// page uses. The host gets data-font="allo" once the file has loaded: the
// OpenType settings in the stylesheet belong to Allo and would misfire on the
// system face, which shows until then, and for good on a page whose policy
// (CSP font-src) leaves this server out. That policy only reaches the tag
// build: the extension build loads the file from its isolated world.
const FONT_FAMILY = 'Gribou Allo';
const FONT_URL = `${ORIGIN}/fonts/allo-1.1.0/AlloVariableFriendly.woff2`;
function loadFont(root: HTMLElement, win: Window = window): void {
	try {
		// A face belongs to the window that made it: the tools standing in the
		// window around the frame (width mode) get one of their own.
		const face = new (win as Window & typeof globalThis).FontFace(FONT_FAMILY, `url("${FONT_URL}") format("woff2")`, { weight: '100 900', display: 'swap' });
		win.document.fonts.add(face);
		face.load().then(() => { root.dataset.font = 'allo'; }, () => { win.document.fonts.delete(face); });
	} catch { /* no FontFace API in this browser: the system face stays */ }
}

// ---------- width mode: which copy is this ----------
// Width mode (stage.ts) shows the page a second time, in a frame of a chosen
// width. The widget boots again in there, and that copy is `framed`: its marks
// stay on the page while its tools stand in the window around the frame
// (`uiWin`), so the page keeps the whole width it was given.
const stageFrame = ((): HTMLIFrameElement | null => {
	try {
		const f = window.frameElement as HTMLIFrameElement | null;
		return f?.hasAttribute(STAGE_ATTR) ? f : null;
	} catch { return null; }
})();
const framed = !!stageFrame;
const uiWin: Window = framed ? window.parent : window;
const uiW = (): number => uiWin.innerWidth, uiH = (): number => uiWin.innerHeight;
// The copy around the frame, while its stage is up: hidden, and deaf to keys.
let staged = false;
// Keys and presses arrive in the window that holds the focus: for the framed
// copy that is the page's or the one around it.
// What the framed copy hangs on the outer window is taken off again when its
// page leaves the frame (uiGone): a closure of a page that is gone would
// otherwise keep answering keys there.
const uiAbort = new AbortController();
function onWin<K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, capture = false): void {
	const heard = (e: WindowEventMap[K]): void => { if (!staged) fn(e); };
	addEventListener(type, heard, capture);
	if (framed) uiWin.addEventListener(type, heard, { capture, signal: uiAbort.signal });
}

// ---------- Shadow DOM shell ----------
const host = document.createElement('div');
host.id = 'annotate-root';
loadFont(host);
// Layout pinned inline with !important: page CSS that reaches the host would
// otherwise hide or move the whole widget. Shopify's Dawn themes ship
// `div:empty{display:none}`, and the host's light DOM is empty (everything
// lives in the shadow root). A lightbox that switches the page's pointer events
// off on <body> would switch the widget off with it. right, bottom, the two
// maximums and the background are the browser's own for a popover, which the
// host becomes over a native modal dialog (see followDialog).
host.style.cssText = ['position:absolute', 'top:0', 'left:0', 'right:auto', 'bottom:auto', 'width:100%', 'height:0',
	'max-width:none', 'max-height:none', 'overflow:visible', 'z-index:2147483000', 'display:block', 'visibility:visible',
	'margin:0', 'padding:0', 'border:0', 'background:none', 'transform:none', 'pointer-events:auto']
	.map((d) => `${d}!important`).join(';');
// Page pixels are the host's own: every layer is laid out from its top-left
// corner. On a page that scrolls, that corner stands at the window's scroll
// offset. A lightbox that locks the page by pinning <html> or <body>
// (position:fixed; top:-<scroll>px) leaves window.scrollY at 0 and takes the
// host up with the page, so the offset is read from the host itself.
function origin(): [number, number] {
	const r = host.getClientRects()[0];
	return r ? [-r.left, -r.top] : [scrollX, scrollY];
}
const ox = (): number => origin()[0];
const oy = (): number => origin()[1];
// Where a pointer stands, in page pixels.
const pagePt = (e: { clientX: number; clientY: number }): Pt => {
	const [x, y] = origin();
	return [e.clientX + x, e.clientY + y];
};
// Closed in the extension build: a page's scripts can't reach in.
const shadow = host.attachShadow({ mode: EXT ? 'closed' : 'open' });
shadow.innerHTML = `
<style>
	/* --accent stays the brand fill (ink, pins, FAB); text on light grounds uses
	   the -ink variants and text on accent fills uses --accent-strong, so every
	   label clears 4.5:1. */
	/* Shown as a popover (see followDialog), the host gets a backdrop of its own: a page that styles every ::backdrop
	   would dim itself twice. */
	:host::backdrop{display:none!important}
	:host{--accent:#FF4D2E;--accent-strong:#D9381A;--accent-ink:#C2341A;--accent-soft:rgba(255,77,46,.12);
		--resolved:#2C9C6A;--resolved-ink:#1D7A50;--ink:#17161B;--surface:#fff;--muted:#6B6A72;--line:rgba(23,22,27,.1);
		--shadow:0 12px 40px rgba(23,22,27,.18);
		--ring:0 0 0 1px rgba(0,0,0,.06),0 1px 2px -1px rgba(0,0,0,.06),0 2px 4px rgba(0,0,0,.04);
		--ring-hover:0 0 0 1px rgba(0,0,0,.08),0 1px 2px -1px rgba(0,0,0,.08),0 2px 4px rgba(0,0,0,.06);
		--float:0 0 0 1px rgba(0,0,0,.06),0 2px 6px -2px rgba(23,22,27,.12),0 16px 40px -8px rgba(23,22,27,.24);
		/* Floating surfaces (comments, comment box, hover card, AI code): frosted
		   glass. .82 white keeps text ≥4.5:1 even over a black page; the inner
		   white hairline reads as the glass edge, the outer one separates it from
		   light pages. */
		--glass:rgba(255,255,255,.82);
		--glass-blur:blur(24px) saturate(1.8);
		--glass-shadow:inset 0 0 0 1px rgba(255,255,255,.55),0 0 0 1px rgba(23,22,27,.07),0 2px 6px -2px rgba(23,22,27,.08),
			0 12px 32px -10px rgba(23,22,27,.16),0 32px 64px -28px rgba(23,22,27,.2);
		--ease-out:cubic-bezier(.2,0,0,1);
		/* Type roles. Running text (comments, replies, notes, fields): regular
		   weight on 1.45 leading. Titles: 640 on .98 leading, no tracking. Only
		   Allo has a 640, so the system fallback keeps 600 (see [data-font]). */
		--lh-body:1.45;--lh-head:.98;--w-head:600;
		/* private = only you + your AI: its own hue everywhere it shows */
		--private:#6E4BE8;--private-strong:#5B3BD0;--private-soft:rgba(110,75,232,.12);
		-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;
		/* Text settings stop at the widget's edge. The host sits in the page, so
		   the page's leading, tracking, alignment and colour scheme would reach
		   every label in here: tall body leading pushed the header's buttons down
		   and pulled reply avatars off their names, centred body text centred the
		   comments. !important: a page rule that reaches the host (div{…}, *{…})
		   beats a plain :host declaration, never an important one. */
		font:400 13px/1.35 "${FONT_FAMILY}",system-ui,"Segoe UI",Roboto,sans-serif!important;color:var(--ink)!important;
		font-feature-settings:normal!important;font-variation-settings:normal!important;font-optical-sizing:auto!important;
		letter-spacing:normal!important;word-spacing:normal!important;text-transform:none!important;text-align:start!important;
		text-indent:0!important;text-shadow:none!important;white-space:normal!important;word-break:normal!important;
		overflow-wrap:normal!important;hyphens:manual!important;direction:ltr!important;cursor:auto!important;
		color-scheme:light!important;-webkit-text-size-adjust:100%!important;text-size-adjust:100%!important}
	/* Allo's OpenType settings, on once the font has loaded (see loadFont):
	   cv04 serifed capital I · cv05 dotted zero (the font lets it win over zero,
	   the slashed one) · tnum figures of one width · frac 1/2 as a fraction
	   (dates such as 11/14/2026 stay as typed) · clig -> as an arrow. */
	:host([data-font="allo"]){--w-head:640;font-feature-settings:"cv04","cv05","zero","tnum","frac","clig"!important}
	/* sups and subs swap every figure they reach, so they stay off the text at
	   large and belong to these two tags, which then use Allo's own small figures */
	:host([data-font="allo"]) :is(sup,sub){font-size:inherit;line-height:inherit;vertical-align:baseline}
	:host([data-font="allo"]) sup{font-feature-settings:"sups"}
	:host([data-font="allo"]) sub{font-feature-settings:"subs"}
	*{box-sizing:border-box;font-family:"${FONT_FAMILY}",system-ui,"Segoe UI",Roboto,sans-serif}
	button{font:inherit}
	::selection{background:rgba(255,77,46,.22)}
	input,textarea{caret-color:var(--accent)}
	::placeholder{color:var(--muted);opacity:1}
	button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
	/* overflow-x:clip: ink and pins drawn at a wider viewport must not widen the
	   page on a phone (it would lay out zoomed-out, the FAB off-screen). */
	#overlay{position:absolute;top:0;left:0;width:100%;pointer-events:none;overflow-x:clip}
	#overlay.commenting{pointer-events:auto;cursor:crosshair}
	#overlay.commenting.text-hover{cursor:text}
	#ink{position:absolute;top:0;left:0;overflow:visible}
	#ink path{fill:none;stroke:var(--accent);stroke-width:3.5;stroke-linecap:round;stroke-linejoin:round}
	#ink path.private{stroke:var(--private)}
	#ink path.resolved{stroke:var(--resolved);opacity:.45}
	#ink path.corrected{stroke:var(--resolved)}
	/* The straight line a Shift+click with the pen would draw. */
	#ink path.ghost{stroke-width:2;stroke-dasharray:1 7}
	#marks{position:absolute;top:0;left:0}
	/* No mix-blend-mode: a blending child isolates the whole widget layer, and the
	   glass surfaces' backdrop blur then sees only the widget, never the page. */
	.mark{position:absolute;background:rgba(255,77,46,.26);border-radius:3px;pointer-events:auto;cursor:pointer;
		transition:background-color .15s}
	.mark:hover{background:rgba(255,77,46,.4)}
	.mark.private{background:rgba(110,75,232,.22)}
	.mark.private:hover{background:rgba(110,75,232,.34)}
	.mark.corrected{background:rgba(44,156,106,.25);outline:1.5px dashed rgba(44,156,106,.55);outline-offset:2px}
	.mark.corrected:hover{background:rgba(44,156,106,.38)}
	.mark.resolved{background:rgba(44,156,106,.16)}
	.mark.draft{background:rgba(255,77,46,.32);pointer-events:none}
	.mark.draft.private{background:rgba(110,75,232,.3)}
	#overlay.commenting .mark{pointer-events:none}
	#hovercard{position:absolute;width:280px;background:var(--glass);border-radius:20px;box-shadow:var(--glass-shadow);
		padding:12px;pointer-events:none;z-index:5;visibility:hidden;opacity:0;translate:0 4px;
		transition:opacity .1s ease-in,translate .1s ease-in,visibility 0s linear .1s}
	#hovercard.on{visibility:visible;opacity:1;translate:0 0;
		transition:opacity .16s var(--ease-out),translate .16s var(--ease-out),visibility 0s}
	.hc-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
	.hc-name{font-size:12.5px;font-weight:600;color:var(--ink);flex:1}
	.hc-time{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
	.hc-state{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:600;letter-spacing:.05em;
		text-transform:uppercase;padding:2px 7px;border-radius:99px;background:var(--accent-soft);color:var(--accent-ink);
		font-variant-numeric:tabular-nums}
	.hc-state.private{background:var(--private-soft);color:var(--private)}
	.hc-state.green{background:rgba(44,156,106,.12);color:var(--resolved-ink)}
	.hc-state svg{width:10px;height:10px}
	.hc-text{font-size:12.5px;line-height:var(--lh-body);color:#2C2B33;margin:0;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere;
		display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}
	.hc-replies{font-size:11px;color:var(--muted);margin-top:6px}
	.diff{font-size:12px;line-height:1.55;background:#F6F6F4;box-shadow:inset 0 0 0 1px rgba(0,0,0,.06);border-radius:8px;
		padding:8px 10px;margin-top:8px;max-height:150px;overflow-y:auto;overflow-wrap:anywhere;text-wrap:pretty}
	/* The tint keeps a margin around its words, on every line a change wraps onto. */
	.diff del,.diff ins{padding:1px 3px;border-radius:3px;-webkit-box-decoration-break:clone;box-decoration-break:clone}
	.diff del{background:rgba(255,77,46,.15);color:#B3300F;text-decoration:line-through}
	.diff ins{background:rgba(44,156,106,.18);color:#186B45;text-decoration:none;font-weight:500}
	.quote{background:var(--accent-soft);border-radius:8px;
		padding:7px 10px;font-size:12.5px;line-height:1.5;color:#2C2B33;margin:0 0 10px;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	.quote.corrected{background:rgba(44,156,106,.1)}
	.corrected-tag{display:inline-flex;align-items:center;gap:5px;margin:0 0 8px;padding:3px 9px;border-radius:99px;
		background:rgba(44,156,106,.12);color:var(--resolved-ink);font-size:11px;font-weight:600}
	.elsewhere{display:inline-flex;max-width:100%;margin:0 0 10px;padding:4px 8px;border-radius:6px;background:rgba(23,22,27,.06);
		color:var(--muted);font-size:11px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	.pin{position:absolute;width:28px;height:28px;border-radius:50% 50% 50% 4px;background:var(--accent);color:#fff;
		font-size:13px;font-weight:600;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums;
		transform:translate(-4px,-24px);cursor:pointer;pointer-events:auto;box-shadow:0 3px 10px rgba(255,77,46,.4);
		border:2px solid #fff;transition:scale .15s var(--ease-out);padding:0}
	.pin::after{content:'';position:absolute;inset:-8px;border-radius:50%}
	.pin:hover{scale:1.08}
	.pin:active{scale:.96}
	.pin.private{background:var(--private);box-shadow:0 3px 10px rgba(110,75,232,.4)}
	.pin.resolved{background:var(--resolved);box-shadow:0 3px 10px rgba(44,156,106,.35)}
	.pin.active{outline:3px solid var(--accent-soft)}
	/* Left side: the comments sidebar docks right, so the button stack stays clear of it. */
	#fabstack{position:fixed;left:var(--stack-x,28px);bottom:28px;display:flex;flex-direction:column;align-items:center;gap:12px;pointer-events:none;z-index:2}
	#fab{position:relative;width:58px;height:58px;border-radius:50%;border:none;background:var(--ink);
		color:#fff;cursor:pointer;box-shadow:var(--shadow);display:flex;align-items:center;justify-content:center;
		transition:background-color .2s,scale .15s var(--ease-out);pointer-events:auto;touch-action:none}
	#fab:hover{scale:1.06}
	#fab:active{scale:.96}
	#fabstack.dragging #fab{cursor:grabbing;scale:1}
	#fab.commenting{background:var(--accent)}
	#fab svg{width:24px;height:24px}
	.mini{position:relative;width:44px;height:44px;border-radius:50%;border:none;background:var(--ink);color:#fff;cursor:pointer;
		box-shadow:var(--shadow);display:flex;align-items:center;justify-content:center;
		opacity:0;transform:translateY(14px) scale(.5);pointer-events:none;
		transition:opacity .18s var(--ease-out),transform .18s var(--ease-out),background-color .2s,scale .15s var(--ease-out)}
	/* .down = FAB in the top half of the viewport: the stack reverses so the
	   minis unfold below the FAB, sliding down out of it instead of up. */
	#fabstack.down{flex-direction:column-reverse}
	#fabstack.down .mini{transform:translateY(-14px) scale(.5)}
	#fabstack.open .mini{opacity:1;transform:none;pointer-events:auto}
	/* The stagger belongs to the unfold (opacity, transform): hover and press answer at once. */
	#fabstack.open .mini:nth-last-child(2){transition-delay:.03s,.03s,0s,0s}
	#fabstack.open .mini:nth-last-child(3){transition-delay:.06s,.06s,0s,0s}
	#fabstack.open .mini:nth-last-child(4){transition-delay:.09s,.09s,0s,0s}
	#fabstack.open .mini:nth-last-child(5){transition-delay:.12s,.12s,0s,0s}
	#fabstack.open .mini:nth-last-child(6){transition-delay:.15s,.15s,0s,0s}
	#fabstack.open .mini:nth-last-child(7){transition-delay:.18s,.18s,0s,0s}
	.mini:hover{scale:1.06}
	.mini:active{scale:.96}
	.mini.on{background:var(--accent)}
	.mini svg{width:20px;height:20px}
	.mini svg,#fab>svg{pointer-events:none}
	/* Two-state icons (pen/close, eye/eye-off) cross-fade instead of swapping. */
	.ic{transition:opacity .3s var(--ease-out),scale .3s var(--ease-out),filter .3s var(--ease-out)}
	.ic.hide{opacity:0;scale:.25;filter:blur(4px)}
	#ic-fab-x,#ic-eye-off{position:absolute;inset:0;margin:auto}
	#fab .badge{position:absolute;top:-4px;right:-4px;background:var(--accent-strong);color:#fff;font-size:11px;font-weight:600;
		min-width:20px;height:20px;border-radius:99px;display:flex;align-items:center;justify-content:center;border:2px solid #fff;padding:0 4px;
		font-variant-numeric:tabular-nums}
	/* Comment-mode tip over the tool bar: brief, out of the page's way (a top
	   banner covered sticky navs, the very thing reviewers mark). */
	#hint{position:fixed;transform:translateX(-50%);width:max-content;max-width:min(320px,calc(100vw - 24px));background:var(--ink);color:#fff;
		font-size:12px;line-height:1.45;padding:8px 12px;border-radius:8px;box-shadow:var(--shadow);pointer-events:none;
		text-align:center;text-wrap:pretty;opacity:0;translate:0 4px;transition:opacity .15s ease-in,translate .15s ease-in}
	#hint.on{opacity:1;translate:0 0;transition:opacity .22s var(--ease-out),translate .22s var(--ease-out)}
	/* The way out of pen mode, for a host page that hides the button stack and
	   drives the widget from its own menus: the drawing layer covers those
	   menus. It now sits in the tool bar as its Done button (#tools #pen-exit
	   in extras.ts overrides the placement below) and shows with comment mode. */
	#pen-exit{position:fixed;left:50%;bottom:max(18px,env(safe-area-inset-bottom));translate:-50% 0;display:none;align-items:center;
		height:44px;padding:0 20px;border:none;border-radius:999px;background:var(--ink);color:#fff;font-family:inherit;font-size:14px;
		font-weight:600;line-height:1;white-space:nowrap;box-shadow:var(--shadow),0 0 0 1px rgba(255,255,255,.24);cursor:pointer;
		pointer-events:auto;z-index:3;
		transition:background-color .16s var(--ease-out),scale .08s ease-out}
	#pen-exit.on{display:inline-flex}
	#pen-exit:hover{background:#2c2b33}
	#pen-exit:active{scale:.96}
	#pen-exit:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
	/* z-index: over the button stack, which a phone's narrow screen puts under it. */
	#popover{position:absolute;z-index:3;width:300px;max-width:calc(100vw - 16px);background:var(--glass);border-radius:20px;box-shadow:var(--glass-shadow);padding:12px;
		pointer-events:auto;visibility:hidden;opacity:0;translate:0 6px;
		transition:opacity .12s ease-in,translate .12s ease-in,visibility 0s linear .12s}
	#popover.open{visibility:visible;opacity:1;translate:0 0;
		transition:opacity .2s var(--ease-out),translate .2s var(--ease-out),visibility 0s}
	/* The composer drags by its bare parts: the handle on top says so. Fields
	   and buttons keep their own cursors (theirs is not inherited). */
	#popover{cursor:grab}
	#popover.dragging{cursor:grabbing;user-select:none;-webkit-user-select:none}
	#popover .tw,#popover .mk-chip,#popover label{cursor:default}
	.pop-grip{position:absolute;top:0;left:0;right:0;height:12px;touch-action:none}
	.pop-grip::before{content:'';position:absolute;top:4px;left:50%;translate:-50% 0;width:30px;height:4px;border-radius:99px;
		background:rgba(23,22,27,.16);transition:background-color .24s var(--ease-out),width .24s var(--ease-out)}
	#popover:hover .pop-grip::before{background:rgba(23,22,27,.3);transition-duration:.16s}
	#popover:active:not(:has(button:active,textarea:active,input:active,select:active,.tw:active,.mk-chip:active)) .pop-grip::before,
	#popover.dragging .pop-grip::before{background:rgba(23,22,27,.5);width:40px;transition-duration:.08s}
	#popover textarea{width:100%;border:1px solid var(--line);border-radius:8px;padding:10px;font-size:13.5px;line-height:var(--lh-body);background:var(--surface);
		resize:vertical;min-height:64px;color:var(--ink)}
	#popover textarea:focus{outline:2px solid var(--accent);border-color:transparent}
	/* Who sees the comment: segmented control above the text (2px inset → 10/8 radii) */
	.vis{display:flex;gap:2px;padding:2px;margin:0 0 8px;border-radius:10px;background:rgba(23,22,27,.06)}
	.vis button{position:relative;flex:1;height:30px;border:none;border-radius:8px;background:none;color:var(--muted);cursor:pointer;
		font-size:12px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:5px;
		transition:background-color .15s,color .15s,box-shadow .15s,scale .15s var(--ease-out)}
	.vis button::after{content:'';position:absolute;inset:-5px 0}
	.vis button:active{scale:.96}
	.vis button:hover{color:var(--ink)}
	.vis button svg{width:13px;height:13px;flex-shrink:0}
	.vis button[aria-checked="true"]{background:var(--surface);color:var(--ink);box-shadow:var(--ring)}
	.vis button[data-vis="private"][aria-checked="true"]{color:var(--private)}
	#popover.private textarea:focus{outline-color:var(--private)}
	#popover.private .btn.primary{background:var(--private)}
	#popover.private .btn.primary:hover{background:var(--private-strong)}
	/* AI code card, beside the button stack (bottom sheet on phones) */
	#settings{position:fixed;width:320px;background:var(--glass);border-radius:20px;box-shadow:var(--glass-shadow);padding:16px;
		pointer-events:auto;z-index:4;visibility:hidden;opacity:0;translate:0 6px;
		transition:opacity .12s ease-in,translate .12s ease-in,visibility 0s linear .12s}
	#settings.open{visibility:visible;opacity:1;translate:0 0;
		transition:opacity .2s var(--ease-out),translate .2s var(--ease-out),visibility 0s}
	@media (max-width:480px){#settings{left:12px!important;right:12px!important;bottom:12px!important;top:auto!important;width:auto}}
	.set-head{display:flex;align-items:center;justify-content:space-between;margin:0 0 6px}
	.set-head h3{margin:0;font-size:14px;line-height:var(--lh-head);font-weight:var(--w-head);letter-spacing:0;color:var(--ink)}
	/* -6px each way: the button sits 10px from the card's top and 10px from its side */
	#set-close{position:relative;width:32px;height:32px;margin:-6px -6px -6px 0;border:none;border-radius:8px;background:none;
		color:var(--muted);cursor:pointer;display:flex;align-items:center;justify-content:center;
		transition:background-color .15s,color .15s,scale .15s var(--ease-out)}
	#set-close::after{content:'';position:absolute;inset:-4px}
	#set-close:hover{background:rgba(23,22,27,.06);color:var(--ink)}
	#set-close:active{scale:.96}
	#set-close svg{width:16px;height:16px;pointer-events:none}
	.set-lede{margin:0 0 12px;font-size:12.5px;line-height:var(--lh-body);color:#2C2B33;text-wrap:pretty}
	.set-lede b{font-weight:600;color:var(--ink)}
	.set-row{display:flex;gap:8px}
	.set-row select{flex:1;min-width:0;border:1px solid var(--line);border-radius:8px;padding:0 9px;height:37px;font-size:12.5px;
		color:var(--ink);background:var(--surface);font-family:inherit}
	.set-row select:focus{outline:2px solid var(--accent);border-color:transparent}
	#ai-out{margin-top:12px;display:flex;flex-direction:column;gap:8px}
	#ai-out[hidden]{display:none}
	.set-code{display:flex;gap:6px}
	#ai-code{flex:1;min-width:0;border:1px solid var(--line);border-radius:8px;padding:0 10px;height:32px;font-size:12px;
		font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-feature-settings:normal;color:var(--ink);background:#F6F6F4}
	#ai-code:focus{outline:2px solid var(--accent);border-color:transparent}
	.btn.wide{justify-content:center;background:rgba(23,22,27,.07);color:var(--ink)}
	.btn.wide:hover{background:rgba(23,22,27,.11)}
	.btn.copy{background:rgba(23,22,27,.07);color:var(--ink)}
	.btn.copy:hover{background:rgba(23,22,27,.11)}
	/* A copy that worked is said on the button that did it, for a moment. */
	.btn.wide.done,.btn.wide.done:hover,.btn.copy.done,.btn.copy.done:hover{background:rgba(44,156,106,.12);color:var(--resolved-ink)}
	#ai-copy-code{min-width:66px;justify-content:center}
	.set-meta{margin:0;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
	/* What went wrong, or what a revoke did: a row of its own. Beside the revoke
	   link, both texts wrapped. .quiet keeps a message for screen readers only. */
	#ai-status{margin:12px 0 0;font-size:11.5px;line-height:1.4;color:var(--resolved-ink);text-wrap:pretty}
	#ai-status:empty{margin:0}
	#ai-status.err{color:var(--accent-ink)}
	#ai-status.quiet{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
	.set-foot{display:flex;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
	#ai-revoke{position:relative;border:none;background:none;padding:0;font-size:11.5px;color:var(--muted);cursor:pointer;
		white-space:nowrap;text-decoration:underline;text-underline-offset:2px;
		transform-origin:left center;transition:color .15s,scale .15s var(--ease-out)}
	#ai-revoke::after{content:'';position:absolute;inset:-11px -6px}
	#ai-revoke:hover{color:var(--ink)}
	#ai-revoke:active{scale:.96}
	#ai-revoke.danger-armed{color:var(--accent-ink);font-weight:600}
	#ai-revoke.danger-armed:hover{color:var(--accent-strong)}
	.pop-row{display:flex;justify-content:space-between;align-items:center;margin-top:10px}
	.pop-row>div{display:flex;gap:4px}
	.pop-hint{font-size:11px;color:var(--muted)}
	.btn{position:relative;border:none;border-radius:8px;padding:8px 16px;font-size:13px;line-height:18px;font-weight:500;cursor:pointer;
		display:inline-flex;align-items:center;gap:5px;transition:background-color .15s,color .15s,scale .15s var(--ease-out)}
	.btn::after{content:'';position:absolute;inset:-4px 0}
	.btn:active{scale:.96}
	.btn svg{width:13px;height:13px;flex-shrink:0}
	.btn.primary{background:var(--accent-strong);color:#fff}
	.btn.primary:hover{background:var(--accent-ink)}
	.btn.ghost{background:none;color:var(--muted)}
	.btn.ghost:hover{background:rgba(23,22,27,.05);color:var(--ink)}
	.btn.small{padding:6px 12px;font-size:12px;line-height:16px}
	.btn.small::after{inset:-5px 0}
	.btn.resolve{background:rgba(44,156,106,.12);color:var(--resolved-ink);padding-left:10px}
	.btn.resolve:hover{background:rgba(44,156,106,.2)}
	.btn.reopen{background:rgba(23,22,27,.07);color:var(--ink)}
	.btn.reopen:hover{background:rgba(23,22,27,.11)}
	/* Comments: a floating card, not an edge drawer. Inset 16px, as tall as its
	   threads up to the viewport, on the side away from the button stack
	   (.left when the stack sits on the right). Grows from its top corner.
	   --inset: how far the head's buttons, the search row and the thread cards
	   stop from the card's edge, one value so the close button sits as far from
	   the top as from the side. Text (title, search, card content) starts one
	   more step in. */
	#panel{--inset:12px;position:fixed;top:16px;right:16px;width:min(380px,calc(100vw - 32px));max-height:calc(100dvh - 32px);
		background:var(--glass);border-radius:24px;box-shadow:var(--glass-shadow);overflow:hidden;
		display:flex;flex-direction:column;pointer-events:auto;transform-origin:top right;
		visibility:hidden;opacity:0;scale:.96;translate:0 -6px;
		transition:opacity .16s ease-in,scale .16s ease-in,translate .16s ease-in,visibility 0s linear .16s}
	#panel.left{right:auto;left:var(--panel-left,16px);transform-origin:top left}
	#panel.open{visibility:visible;opacity:1;scale:1;translate:0 0;
		transition:opacity .28s var(--ease-out),scale .28s var(--ease-out),translate .28s var(--ease-out),visibility 0s}
	#hovercard,#popover,#settings,#panel{-webkit-backdrop-filter:var(--glass-blur);backdrop-filter:var(--glass-blur);--muted:#56555D}
	@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
		#hovercard,#popover,#settings,#panel{background:rgba(255,255,255,.97)}}
	/* Squircle corners where the browser draws them (radii grow to keep the same
	   visual softness); plain rounded rectangles elsewhere. */
	@supports (corner-shape:squircle){
		#panel{border-radius:40px;corner-shape:squircle}
		#hovercard,#popover,#settings{border-radius:30px;corner-shape:squircle}
		.thread{border-radius:28px;corner-shape:squircle}
		.shot,#popover textarea,.vis{border-radius:14px;corner-shape:squircle}
		.vis button{border-radius:12px;corner-shape:squircle}}
	/* Phones: full-width card that covers the button stack (its close button brings the stack back). */
	@media (max-width:520px){#panel{z-index:3;top:12px;right:12px;left:12px;width:auto;max-height:calc(100dvh - 24px)}}
	/* Title + line under it = 20 + 2 + 14 = 36px, the buttons' height: the row is
	   exactly as tall as its buttons, on any page. */
	.panel-head{display:flex;justify-content:space-between;align-items:center;gap:8px;
		padding:var(--inset) var(--inset) var(--inset) calc(var(--inset)*2)}
	.panel-head h2{font-size:15px;line-height:var(--lh-head);font-weight:var(--w-head);letter-spacing:0;margin:0;color:var(--ink)}
	/* 4px: the title's line is shorter than its letters (.98 leading), so the
	   gap to the line under it is set here */
	.panel-sub{font-size:11px;line-height:14px;color:var(--muted);margin-top:4px}
	/* radius 12 = the card's 24 less the 12 inset: the hover square follows the card's corner */
	#close{position:relative;width:36px;height:36px;border:none;border-radius:12px;background:none;cursor:pointer;
		color:var(--muted);display:flex;align-items:center;justify-content:center;
		transition:background-color .15s,color .15s,scale .15s var(--ease-out)}
	#close::after{content:'';position:absolute;inset:-2px}
	#close:hover{background:rgba(23,22,27,.06);color:var(--ink)}
	#close:active{scale:.96}
	#close svg{width:18px;height:18px;pointer-events:none}
	.head-tools{display:flex;align-items:center;gap:2px}
	#expand{position:relative;width:36px;height:36px;border:none;border-radius:12px;background:none;cursor:pointer;color:var(--muted);
		display:flex;align-items:center;justify-content:center;transition:background-color .15s,color .15s,scale .15s var(--ease-out)}
	#expand::after{content:'';position:absolute;inset:-2px}
	#expand:hover{background:rgba(23,22,27,.06);color:var(--ink)}
	#expand:active{scale:.96}
	#expand svg{width:16px;height:16px;pointer-events:none}
	.shot{cursor:zoom-in}

	/* Full-screen comments: the screenshot big on the left, the conversation and
	   a real composer on the right. One frosted squircle card over a scrim. */
	#focus{position:fixed;inset:0;z-index:6;display:flex;padding:16px;background:rgba(23,22,27,0);visibility:hidden;pointer-events:auto;
		transition:background-color .16s ease-in,visibility 0s linear .16s}
	#focus.open{visibility:visible;background:rgba(23,22,27,.3);transition:background-color .24s var(--ease-out),visibility 0s}
	.fx-card{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:rgba(255,255,255,.88);
		-webkit-backdrop-filter:var(--glass-blur);backdrop-filter:var(--glass-blur);box-shadow:var(--glass-shadow);border-radius:28px;
		overflow:hidden;--muted:#56555D;opacity:0;scale:.985;transition:opacity .14s ease-in,scale .14s ease-in}
	#focus.open .fx-card{opacity:1;scale:1;transition:opacity .26s var(--ease-out),scale .26s var(--ease-out)}
	.fx-bar{display:flex;align-items:center;gap:12px;padding:10px 10px 10px 20px;border-bottom:1px solid rgba(23,22,27,.07)}
	.fx-title{flex:1;min-width:0;display:flex;align-items:baseline;gap:10px}
	.fx-title h2{margin:0;font-size:15px;line-height:var(--lh-head);font-weight:var(--w-head);letter-spacing:0;color:var(--ink)}
	#fx-where{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	.fx-nav{display:flex;align-items:center;gap:2px}
	#fx-pos{min-width:56px;text-align:center;font-size:12.5px;font-weight:500;color:var(--ink);font-variant-numeric:tabular-nums}
	.fx-icon{position:relative;width:36px;height:36px;border:none;border-radius:10px;background:none;cursor:pointer;color:var(--muted);
		display:flex;align-items:center;justify-content:center;transition:background-color .15s,color .15s,scale .15s var(--ease-out)}
	.fx-icon::after{content:'';position:absolute;inset:-2px}
	.fx-icon:hover:not(:disabled){background:rgba(23,22,27,.06);color:var(--ink)}
	.fx-icon:active:not(:disabled){scale:.96}
	.fx-icon:disabled{opacity:.35;cursor:default}
	.fx-icon svg{width:18px;height:18px;pointer-events:none}
	.fx-tools{display:flex;align-items:center;gap:6px}
	.fx-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) min(420px,38vw)}
	.fx-stage{min-width:0;min-height:0;display:flex;flex-direction:column;background:rgba(23,22,27,.045)}
	#fx-shot{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto}
	#fx-shot img,#fx-shot canvas,#fx-shot svg{max-width:100%;max-height:100%;border-radius:12px;background:#fff;cursor:zoom-in;
		outline:1px solid rgba(0,0,0,.1);outline-offset:-1px;box-shadow:0 2px 8px -2px rgba(23,22,27,.12),0 18px 40px -16px rgba(23,22,27,.25)}
	#fx-shot svg{width:min(640px,100%);height:auto;aspect-ratio:16/10}
	#fx-shot.zoom{align-items:flex-start;justify-content:flex-start}
	#fx-shot.zoom img,#fx-shot.zoom canvas{max-width:none;max-height:none;cursor:zoom-out}
	.fx-noshot{margin:12px 0 0;font-size:12px;color:var(--muted);text-align:center}
	#fx-strip{display:flex;gap:8px;padding:10px 16px 14px;overflow-x:auto;scrollbar-width:thin;border-top:1px solid rgba(23,22,27,.06)}
	.fx-thumb{position:relative;flex:0 0 auto;width:92px;height:58px;padding:0;border:none;border-radius:10px;overflow:hidden;cursor:pointer;
		background:#fff;box-shadow:var(--ring);transition:box-shadow .15s,scale .15s var(--ease-out),opacity .15s}
	.fx-thumb:hover{box-shadow:var(--ring-hover)}
	.fx-thumb:active{scale:.96}
	.fx-thumb img,.fx-thumb canvas{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
	.fx-thumb .num{position:absolute;left:5px;top:5px;min-width:20px;height:20px;padding:0 5px;border-radius:99px;background:var(--accent);
		color:#fff;font-size:11px;font-weight:600;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
	.fx-thumb.private .num{background:var(--private)}
	.fx-thumb.resolved .num{background:var(--resolved)}
	.fx-thumb .num svg{width:11px;height:11px}
	/* no screenshot: two lines of the comment instead of a blank tile */
	.fx-snip{position:absolute;inset:auto 7px 6px;font-size:9.5px;line-height:1.3;color:var(--muted);text-align:left;
		display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
	.fx-thumb.on{box-shadow:0 0 0 2px var(--accent),0 4px 12px -4px rgba(255,77,46,.35)}
	.fx-thumb.private.on{box-shadow:0 0 0 2px var(--private),0 4px 12px -4px rgba(110,75,232,.35)}
	.fx-side{min-height:0;display:flex;flex-direction:column;border-left:1px solid rgba(23,22,27,.07)}
	#fx-thread{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:20px 20px 8px}
	.fx-op .t-head{margin-bottom:12px}
	.fx-text{margin:0 0 4px;font-size:15px;line-height:var(--lh-body);color:var(--ink);white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	.fx-replies{display:flex;flex-direction:column;gap:12px;margin-top:18px;padding-top:16px;border-top:1px solid rgba(23,22,27,.07)}
	.fx-msg{display:flex;gap:8px;align-items:flex-end;max-width:92%}
	.fx-msg .avatar{--size:24px}
	.fx-msg.me{align-self:flex-end;flex-direction:row-reverse}
	.fx-bubble{background:rgba(23,22,27,.055);border-radius:16px 16px 16px 6px;padding:8px 12px 9px}
	.fx-msg.me .fx-bubble{background:var(--accent-soft);border-radius:16px 16px 6px 16px}
	.fx-side.private .fx-msg.me .fx-bubble{background:var(--private-soft)}
	.fx-meta{font-size:11px;color:var(--muted);margin-bottom:2px;font-variant-numeric:tabular-nums}
	.fx-meta b{font-weight:600;color:var(--ink)}
	.fx-bubble p{margin:0;font-size:13.5px;line-height:var(--lh-body);color:#2C2B33;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	.fx-empty{margin:18px 0 0;font-size:12.5px;color:var(--muted)}
	#fx-compose{padding:12px;border-top:1px solid rgba(23,22,27,.07)}
	.fx-box{display:flex;align-items:flex-end;gap:8px;padding:6px 6px 6px 12px;border-radius:16px;background:var(--surface);
		box-shadow:0 0 0 1px rgba(23,22,27,.12);transition:box-shadow .15s}
	.fx-box:focus-within{box-shadow:0 0 0 2px var(--accent)}
	#fx-compose.private .fx-box:focus-within{box-shadow:0 0 0 2px var(--private)}
	#fx-input{flex:1;min-width:0;border:none;outline:none;resize:none;background:none;padding:6px 0;font-size:14px;line-height:var(--lh-body);
		color:var(--ink);max-height:200px;font-family:inherit}
	#fx-send{position:relative;width:34px;height:34px;flex-shrink:0;border:none;border-radius:11px;background:var(--accent-strong);color:#fff;
		cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background-color .15s,opacity .15s,scale .15s var(--ease-out)}
	#fx-send::after{content:'';position:absolute;inset:-3px}
	#fx-send:hover:not(:disabled){background:var(--accent-ink)}
	#fx-send:active:not(:disabled){scale:.96}
	#fx-send:disabled{opacity:.35;cursor:default}
	#fx-compose.private #fx-send{background:var(--private)}
	#fx-compose.private #fx-send:hover:not(:disabled){background:var(--private-strong)}
	#fx-send svg{width:16px;height:16px;pointer-events:none}
	.fx-compose-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;min-height:30px}
	.fx-hint{font-size:11px;color:var(--muted)}
	@supports (corner-shape:squircle){.fx-card{border-radius:44px;corner-shape:squircle}
		#fx-shot img,#fx-shot canvas,.fx-thumb,.fx-box{corner-shape:squircle}#fx-shot img,#fx-shot canvas{border-radius:18px}.fx-thumb{border-radius:14px}.fx-box{border-radius:22px}}
	@media (max-width:760px){
		#focus{padding:8px}
		.fx-body{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,42%) minmax(0,1fr)}
		.fx-side{border-left:none;border-top:1px solid rgba(23,22,27,.07)}
		#fx-shot{padding:12px}
		#fx-strip{padding:8px 12px 10px}
		.fx-thumb{width:72px;height:46px}
		#fx-where,.fx-hint{display:none}}
	.filterbar{padding:0 var(--inset) var(--inset);border-bottom:1px solid rgba(23,22,27,.07);display:flex;flex-direction:column;gap:8px}
	.search-row{display:flex;gap:8px;align-items:center}
	/* field and filter button: one height, one radius */
	#f-search{flex:1;min-width:0;height:34px;border:1px solid var(--line);border-radius:10px;padding:0 11px;font-size:12.5px;color:var(--ink);
		background:rgba(255,255,255,.7)}
	#f-search:focus{outline:2px solid var(--accent);border-color:transparent}
	#f-toggle{position:relative;width:34px;height:34px;flex-shrink:0;border:none;border-radius:10px;background:none;box-shadow:var(--ring);
		color:var(--muted);cursor:pointer;display:flex;align-items:center;justify-content:center;
		transition:color .15s,box-shadow .15s,scale .15s var(--ease-out)}
	#f-toggle::after{content:'';position:absolute;inset:-4px}
	#f-toggle:active{scale:.96}
	/* the funnel is top-heavy: nudge it down to sit optically centered */
	#f-toggle svg{width:15px;height:15px;pointer-events:none;translate:0 1px}
	#f-toggle:hover,#f-toggle.open{color:var(--ink);box-shadow:var(--ring-hover)}
	#f-toggle.on{color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
	#f-toggle .dot{position:absolute;top:-4px;right:-4px;width:9px;height:9px;border-radius:50%;background:var(--accent);
		border:2px solid var(--surface);display:none}
	#f-toggle.on .dot{display:block}
	.filter-row{display:none;flex-direction:column;gap:7px}
	.filterbar.expanded .filter-row{display:flex}
	.filter-row select,.f-dates input{border:1px solid var(--line);border-radius:8px;padding:6px 9px;font-size:12px;
		color:var(--ink);background:var(--surface);width:100%;font-family:inherit}
	.filter-row select:focus,.f-dates input:focus{outline:2px solid var(--accent);border-color:transparent}
	.f-dates{display:flex;gap:6px;align-items:center}
	.f-dates input{flex:1;min-width:0}
	.f-sep{font-size:11px;color:var(--muted);flex-shrink:0}
	#f-clear{position:relative;border:none;background:none;padding:0;font-size:11.5px;color:var(--muted);cursor:pointer;
		text-decoration:underline;text-underline-offset:2px;align-self:flex-start}
	#f-clear:hover{color:var(--ink)}
	.match-count{font-size:11px;color:var(--muted);margin:0 0 10px;font-variant-numeric:tabular-nums}
	.empty .linkish{position:relative;border:none;background:none;padding:0;font-size:13px;color:var(--accent-ink);cursor:pointer;
		text-decoration:underline;text-underline-offset:2px}
	/* text-link buttons: 40px-tall hit areas without moving the text */
	#f-clear::after,.empty .linkish::after,.own-actions button::after,.reply-tools button::after{content:'';position:absolute;inset:-11px -6px}
	#threads,.diff,#popover textarea,.edit-box{scrollbar-width:thin;scrollbar-color:rgba(23,22,27,.22) transparent}
	#threads{overflow-y:auto;flex:1;min-height:0;padding:12px}
	/* cards sit a step more opaque than the glass so long text stays crisp */
	.thread{border-radius:20px;padding:12px;margin-bottom:10px;cursor:pointer;background:rgba(255,255,255,.78);box-shadow:var(--ring);
		transition:box-shadow .15s}
	.thread:last-child{margin-bottom:0}
	.thread.private .t-num:not(.res){color:var(--private)}
	.thread.private{box-shadow:0 0 0 1px rgba(110,75,232,.32),0 1px 2px -1px rgba(0,0,0,.06),0 2px 4px rgba(0,0,0,.04)}
	.thread:hover{box-shadow:0 0 0 1px rgba(255,77,46,.45),0 2px 8px -2px rgba(23,22,27,.1)}
	.thread.active{box-shadow:0 0 0 1.5px var(--accent),0 4px 12px -4px rgba(255,77,46,.25)}
	.thread.resolved-card{opacity:.65}
	.t-head{display:flex;gap:10px;align-items:center;margin-bottom:8px}
	/* A person's disc, sized by --size; the initials scale with it (40%). */
	.avatar{--size:28px;width:var(--size);height:var(--size);border-radius:50%;background:#24473A;color:#fff;
		display:flex;align-items:center;justify-content:center;flex-shrink:0}
	.avatar>span{font-size:calc(var(--size)*.4);font-weight:600;line-height:1}
	.avatar.owner{background:var(--ink)}
	.t-meta{line-height:1.3;flex:1}
	.t-name{font-size:13px;font-weight:600;color:var(--ink)}
	.t-time{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
	.t-num{font-size:12px;font-weight:600;color:var(--accent-ink);flex-shrink:0;font-variant-numeric:tabular-nums}
	.t-num.res{color:var(--resolved-ink);display:inline-flex;align-items:center;gap:3px}
	.t-num svg,.corrected-tag svg{width:11px;height:11px}
	.pin svg{width:13px;height:13px;pointer-events:none}
	.anchor-tag{display:inline-flex;max-width:100%;margin:0 0 10px;padding:4px 8px;border-radius:6px;background:rgba(47,111,237,.08);
		color:#315da8;font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
	.role-tag{font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:99px;
		background:var(--accent-soft);color:var(--accent-ink)}
	.role-tag.owner{background:rgba(23,22,27,.08);color:var(--ink)}
	.vis-tag{display:inline-flex;align-items:center;gap:3px;vertical-align:1px;font-size:10px;font-weight:600;letter-spacing:.06em;
		text-transform:uppercase;padding:2px 7px;border-radius:99px;background:var(--private-soft);color:var(--private)}
	.vis-tag svg,.hc-state svg{width:10px;height:10px}
	.t-body{font-size:13.5px;line-height:var(--lh-body);color:#2C2B33;margin:0 0 10px;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	.own-actions{display:flex;gap:12px;margin:-4px 0 10px}
	.own-actions button,.reply-tools button{position:relative;border:none;background:none;padding:0;font-size:11.5px;color:var(--muted);
		cursor:pointer;text-decoration:underline;text-underline-offset:2px}
	.own-actions button:hover,.reply-tools button:hover{color:var(--ink)}
	.own-actions button.danger-armed,.reply-tools button.danger-armed{color:var(--accent-ink);font-weight:600}
	.edit-box{width:100%;border:1px solid var(--line);border-radius:8px;padding:8px;font-size:13px;line-height:var(--lh-body);resize:vertical;min-height:56px;margin:0 0 8px}
	.edit-box:focus{outline:2px solid var(--accent);border-color:transparent}
	/* Edit / Delete start under the reply's text, at its left edge, as far below
	   it as the comment's own Edit / Delete are below the comment */
	.reply-tools{display:flex;gap:12px;margin-top:6px}
	.edit-box+.reply-tools{margin-top:0}
	.shot{border-radius:8px;overflow:hidden;margin-bottom:10px;background:#F6F6F4;outline:1px solid rgba(0,0,0,.1);outline-offset:-1px}
	.shot img,.shot canvas,.shot svg{display:block;width:100%;max-height:200px;object-fit:contain}
	/* A reply reads like the comment above it: the same head (disc beside the
	   name over the time), then its text from the card's left edge. 6px under
	   the head leaves the disc as much clear space below, down to the text's
	   capitals, as above, up to the dashed line (about 12px each). */
	.reply{margin:10px 0 0;padding-top:10px;border-top:1px dashed var(--line)}
	.reply .t-head{margin-bottom:6px}
	.reply p{font-size:13px;line-height:var(--lh-body);margin:0;color:#2C2B33;white-space:pre-wrap;text-wrap:pretty;overflow-wrap:anywhere}
	/* reply field and its button: one height */
	.t-actions{display:flex;gap:8px;margin-top:12px;align-items:center}
	.t-actions .btn,.vt-acts .btn{height:32px}
	.reply-input{flex:1;min-width:0;height:32px;border:1px solid var(--line);border-radius:8px;padding:0 10px;font-size:12.5px}
	.reply-input:focus{outline:2px solid var(--accent);border-color:transparent}
	.empty{font-size:13px;color:var(--muted);text-align:center;padding:40px 20px;text-wrap:balance}
	.signin-note{font-size:12px;position:fixed;background:var(--ink);color:#fff;transform:translateY(-50%);
		padding:9px 14px;border-radius:8px;box-shadow:var(--shadow);white-space:nowrap;display:none}
	${EXTRA_CSS}
	${STAGE_CSS}
	/* Width mode, the framed copy: its tools stand in the window around the
	   frame, where the composer is pinned to the screen and not to the page. */
	:host([data-stage]) #popover{position:fixed}
	@media (prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
<div id="overlay">
	<div id="fz-still" aria-hidden="true"></div>
	<svg id="ink"></svg>
	<div id="marks"></div>
	<div id="hoverbox"><span></span></div>
	<div id="pins"></div>
	<div id="vbadges"></div>
	<div id="hovercard" role="tooltip"></div>
	<div id="popover" role="dialog" aria-label="New comment">
		<div class="pop-grip" aria-hidden="true" title="Drag to move. Double-click puts it back by the mark."></div>
		<div class="vis" role="radiogroup" aria-label="Who sees this comment">
			<button type="button" role="radio" data-vis="public" aria-checked="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>Everyone</button>
			<button type="button" role="radio" data-vis="private" aria-checked="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>Only me + my AI</button>
		</div>
		<div class="pick-chip" id="pick-chip" hidden><code></code><span></span></div>
		<div class="mk-row" id="mk-row" role="list" aria-label="Marks in this comment" hidden></div>
		<div id="tw-mount"></div>
		<textarea id="input" placeholder="What should change here?" rows="3"></textarea>
		<div class="pop-row">
			<div class="pop-tools">
				<button type="button" class="icon-btn" id="pop-tweak" aria-label="Try a change on this element" title="Try a change: text, colour, size" aria-expanded="false" hidden>${ICON.sliders}<i></i></button>
				<button type="button" class="icon-btn" id="pop-mic" aria-label="Dictate" title="Dictate">${ICON.mic}</button>
			</div>
			<div><button class="btn ghost" id="cancel" title="Esc">Cancel</button><button class="btn primary" id="post" title="Enter">Post</button></div>
		</div>
	</div>
</div>
<div id="hint" role="status"></div>
<div id="tools">${TOOLS_HTML}</div>
<div class="signin-note" id="signin-note">Sign in to leave feedback</div>
<div id="settings" role="dialog" aria-label="AI code">
	<div class="set-head"><h3>AI code</h3><button id="set-close" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button></div>
	<p class="set-lede">Give this code to your AI assistant so it can read and answer the feedback here. It sees every public comment plus your private ones, and posts as <b id="ai-name">your AI</b>.</p>
	<div class="set-row">
		<select id="ai-days" aria-label="Code valid for"><option value="1">Valid 1 day</option><option value="7">Valid 7 days</option><option value="30" selected>Valid 30 days</option><option value="90">Valid 90 days</option></select>
		<button class="btn primary" id="ai-gen">Generate code</button>
	</div>
	<div id="ai-out" hidden>
		<div class="set-code"><input id="ai-code" readonly aria-label="AI code" spellcheck="false"><button class="btn small copy" id="ai-copy-code">Copy</button></div>
		<button class="btn wide" id="ai-copy-setup">Copy setup for your AI</button>
		<p class="set-meta" id="ai-exp"></p>
	</div>
	<p id="ai-status" role="status"></p>
	<div class="set-foot"><button id="ai-revoke">Revoke all my AI codes</button></div>
</div>
<div id="fabstack">
	<button class="mini" id="b-width" aria-label="Width mode" aria-pressed="false" title="Width mode: see the page at a phone or tablet width">
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/><path d="M1.5 12h3"/><path d="M19.5 12h3"/></svg>
	</button>
	<button class="mini" id="b-cog" aria-label="AI code" title="AI code">
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
	</button>
	<button class="mini" id="b-eye" aria-label="Show or hide annotations" title="Show / hide annotations">
		<svg id="ic-eye" class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>
		</svg>
		<svg id="ic-eye-off" class="ic hide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.4 10.4 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-1.67 2.68"/>
			<path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>
		</svg>
	</button>
	<button class="mini" id="b-done" aria-label="Show or hide resolved comments" title="Show / hide resolved">
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M21.8 10A10 10 0 1 1 17 3.34"/><path d="m9 11 3 3L22 4"/>
		</svg>
	</button>
	<button class="mini" id="b-pen" aria-label="Comment mode" title="Draw a comment">
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
		</svg>
	</button>
	<button class="mini" id="b-list" aria-label="Comments sidebar" title="Comments">
		<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>
		</svg>
	</button>
	<button id="fab" aria-label="Feedback">
		<svg id="ic-fab-pen" class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
		</svg>
		<svg id="ic-fab-x" class="ic hide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>
		</svg>
		<span class="badge" id="badge" style="display:none"></span>
	</button>
</div>
<aside id="panel" aria-label="Comments">
	<div class="panel-head">
		<div><h2>Comments</h2><div class="panel-sub" id="whoami"></div></div>
		<div class="head-tools"><button id="expand" aria-label="Full screen" title="Full screen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg></button>
		<button id="close" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button></div>
	</div>
	<div class="filterbar" id="filterbar">
		<div class="search-row">
			<input id="f-search" type="search" placeholder="Search comments…" aria-label="Search comments">
			<button id="f-toggle" aria-label="More filters" title="Filter by author or date">
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
					<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
				</svg>
				<span class="dot"></span>
			</button>
		</div>
		<div class="filter-row">
			<select id="f-author" aria-label="Filter by author"><option value="">From everyone</option></select>
			<div class="f-dates">
				<input type="date" id="f-from" aria-label="From date">
				<span class="f-sep">→</span>
				<input type="date" id="f-to" aria-label="To date">
			</div>
			<button id="f-clear">Clear filters</button>
		</div>
	</div>
	<div id="threads"></div>
</aside>
<div id="focus" role="dialog" aria-modal="true" aria-label="Comment, full screen">
	<div class="fx-card">
		<div class="fx-bar">
			<div class="fx-title"><h2>Comments</h2><span id="fx-where"></span></div>
			<div class="fx-nav">
				<button class="fx-icon" id="fx-prev" aria-label="Previous comment" title="Previous (←)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
				<span id="fx-pos" aria-live="polite"></span>
				<button class="fx-icon" id="fx-next" aria-label="Next comment" title="Next (→)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>
			</div>
			<div class="fx-tools">
				<button class="fx-icon" id="fx-onpage" aria-label="Show on page" title="Show on page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg></button>
				<button class="fx-icon" id="fx-exit" aria-label="Exit full screen" title="Exit full screen (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/></svg></button>
			</div>
		</div>
		<div class="fx-body">
			<section class="fx-stage" aria-label="Screenshot">
				<div id="fx-shot"></div>
				<div id="fx-strip" aria-label="All comments"></div>
			</section>
			<div class="fx-side">
				<div id="fx-thread"></div>
				<form id="fx-compose">
					<div class="fx-box">
						<textarea id="fx-input" rows="1" placeholder="Reply…" aria-label="Reply"></textarea>
						<button type="submit" id="fx-send" aria-label="Send reply" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" stroke-width="2.4"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg></button>
					</div>
					<div class="fx-compose-row"><span class="fx-hint" id="fx-hint">Enter to send · Shift+Enter for a new line</span><span id="fx-act"></span></div>
				</form>
			</div>
		</div>
	</div>
</div>
<div id="theater" role="dialog" aria-modal="true" aria-label="Video review">${THEATER_HTML}</div>
${STAGE_HTML}`;

// Width mode, the framed copy: everything that is not drawn on the page moves
// to a root of its own in the window around the frame. The layers bound to the
// page (ink, pins, marks, the hover card, the video review) stay here.
let uiHost = host;
let uiRoot: ShadowRoot = shadow;
if (framed) {
	const doc = uiWin.document;
	// Left behind by the page this frame showed before.
	doc.getElementById(STAGE_UI_ID)?.remove();
	uiHost = doc.createElement('div');
	uiHost.id = STAGE_UI_ID;
	uiHost.setAttribute('data-stage', '');
	uiHost.style.cssText = ['position:fixed', 'top:0', 'left:0', 'width:0', 'height:0', 'overflow:visible',
		'z-index:2147483001', 'display:block', 'visibility:visible', 'margin:0', 'padding:0', 'border:0', 'transform:none',
		'pointer-events:auto']
		.map((d) => `${d}!important`).join(';');
	loadFont(uiHost, uiWin);
	uiRoot = uiHost.attachShadow({ mode: EXT ? 'closed' : 'open' });
	uiRoot.append((shadow.querySelector('style') as HTMLStyleElement).cloneNode(true),
		...['#popover', '#hint', '#tools', '#signin-note', '#settings', '#fabstack', '#panel', '#focus']
			.map((sel) => shadow.querySelector(sel) as HTMLElement));
}
const roots = uiRoot === shadow ? [shadow] : [shadow, uiRoot];
// A key's real target: from the window, one pressed inside a closed root
// (extension build) arrives retargeted to that root's host.
function keyEl(e: Event): HTMLElement | undefined {
	const t = e.composedPath()[0] as HTMLElement | undefined;
	if (t === host) return (shadow.activeElement as HTMLElement | null) ?? t;
	if (t === uiHost) return (uiRoot.activeElement as HTMLElement | null) ?? t;
	return t;
}

// ---------- the page does not hear the widget ----------
// A lightbox watches the document for what happens outside itself: focus that
// lands elsewhere is taken back, a press elsewhere closes it. The widget is
// "elsewhere" to it, so the comment box would lose its caret as it opens, and
// a press on the widget would close the very thing being marked up.
const hosts: EventTarget[] = uiHost === host ? [host] : [host, uiHost];
const fromWidget = (e: Event): boolean => e.composedPath().some((n) => hosts.includes(n));
// Focus moving into, within or out of the widget is stopped at the window,
// ahead of every listener of the page (focus traps listen on the document, some
// while the event travels down). The widget's own parts listen for `focus` and
// `blur`, which this leaves alone.
{
	const hush = (e: FocusEvent): void => {
		// Not the browser's own: the stand-in sent below, or one the page made.
		if (!e.isTrusted) return;
		if (fromWidget(e)) { e.stopImmediatePropagation(); return; }
		// A field of the page losing the focus to the widget. The page is told
		// so (its own blur handling runs), without the name of the next holder:
		// a trap takes the focus back from any holder it does not know, and
		// lets a loss to nowhere be.
		if (e.type === 'focusout' && e.relatedTarget && hosts.includes(e.relatedTarget)) {
			e.stopImmediatePropagation();
			e.composedPath()[0]?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, view: window }));
		}
	};
	for (const type of ['focusin', 'focusout'] as const) {
		addEventListener(type, hush, true);
		if (framed) uiWin.addEventListener(type, hush, { capture: true, signal: uiAbort.signal });
	}
}
// A press on the widget stops at its root, once its own parts have heard it.
// So does the wheel over its panels and its comment box: a scroll lock cancels
// every wheel outside its lightbox, and the list of comments would not scroll.
// Over the marking surface the page still hears the wheel, as some pages scroll
// themselves from it.
for (const r of roots) {
	for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click']) r.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
	for (const type of ['wheel', 'touchmove']) {
		r.addEventListener(type, (e) => {
			const t = e.target as Node;
			if (!overlay.contains(t) || popover.contains(t) || hovercard.contains(t)) e.stopPropagation();
		}, { passive: true });
	}
	// While the page's view of the pointer is held (see pointerHold), what the
	// pointer does over the widget stays in the widget too: a menu that closes
	// when the document sees the pointer elsewhere would close under the marks.
	for (const type of ['pointermove', 'mousemove', 'pointerover', 'mouseover', 'pointerout', 'mouseout']) {
		r.addEventListener(type, (e) => { if (pointerHold) e.stopPropagation(); }, { passive: true });
	}
}
// Lightboxes take the rest of the page out of reach by marking the other
// children of <body> inert or hidden from assistive technology, and the widget
// is one of them.
{
	const reach = new MutationObserver((records) => {
		for (const r of records) if (r.attributeName) (r.target as Element).removeAttribute(r.attributeName);
	});
	for (const h of hosts) reach.observe(h as Element, { attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
}

const $ =<T extends HTMLElement | SVGElement = HTMLElement>(sel: string): T =>
	(shadow.querySelector(sel) ?? uiRoot.querySelector(sel)) as T;
const overlay = $('#overlay'), ink = $<SVGElement>('#ink'), pinsEl = $('#pins'), popover = $('#popover'),
	input = $<HTMLTextAreaElement>('#input'), fab = $('#fab'), panel = $('#panel'), threads = $('#threads'),
	fabstack = $('#fabstack'), marksEl = $('#marks'), hovercard = $('#hovercard'),
	hoverbox = $('#hoverbox'), vbadges = $('#vbadges'), toolsEl = $('#tools'),
	pickChip = $('#pick-chip'), tweakBtn = $<HTMLButtonElement>('#pop-tweak'), twMount = $('#tw-mount'), marksRow = $('#mk-row');

// The video review surface. Created before anything paints: the first render
// and the visibility switch both reach into it.
const theater = createTheater({
	root: shadow, $, api, room: () => ROOM, me: () => me, comments: () => visibleComments(), refresh, ago,
	visibility: () => visibility, setVisibility, canResolve, pageHref, uploadShot, shotEl, transcribe,
	onToggle: () => renderAll(),
});

// ---------- width mode: the two copies ----------
// The copy that owns the stage (stage.ts) hands over to the framed one and
// takes back from it through what both already save: the stack's toggles and
// this page's unposted draft.
const stage = createStage({
	$,
	entering(frame) {
		hideHint();
		openSettings(false);
		if (focusOpen) closeFocus();
		theater.close();
		// Saved, not dropped: the framed copy picks the draft up.
		cancelDraft(false);
		saveUi();
		stopTabCapture();
		// Tag build: the framed copy shoots through this one (see SHOT_ASK).
		if (extCapture) frame.dataset.capture = '1';
		staged = true;
		commenting = false;
		host.setAttribute('data-staged', '');
		renderAll();
	},
	loaded() {
		// Extension build: content scripts only reach the top frame, so the
		// service worker puts the widget into this one.
		if (EXT) {
			try { void chrome.runtime.sendMessage({ type: 'stage-frame' }).catch(() => { /* worker asleep or reloaded */ }); } catch { /* extension reloaded */ }
		}
	},
	left() {
		staged = false;
		host.removeAttribute('data-staged');
		void (async () => {
			await restoreUi(true);
			await refresh();
			void restoreDraft();
		})();
	},
});
// The framed copy leaves the outer window as it found it.
function uiGone(): void {
	uiAbort.abort();
	uiHost.remove();
}
if (framed) {
	const closing = (): void => { saveDraftNow(); uiGone(); };
	uiWin.document.addEventListener(STAGE_CLOSING, closing, { signal: uiAbort.signal });
	addEventListener('pagehide', uiGone);
	// Its tools follow the frame as it is resized, and the window around it.
	onWin('resize', () => { stageVars(); placePopover(); });
	// The composer follows its mark as the page scrolls in the frame.
	addEventListener('scroll', () => { if (popAt && !popManual) placePopover(); }, { passive: true });
}

// ---------- draggable FAB ----------
// The stack is anchored to the FAB, not the other way round: in the bottom
// half of the viewport the stack pins to `bottom` and unfolds upward; in the
// top half it flips (.down) and unfolds below the FAB. Position persists per
// origin in localStorage as the FAB's viewport top-left corner.
// Width mode keeps places of its own: the room around the frame is another room.
const FAB_POS_KEY = framed ? 'annotate_fab_pos_stage' : 'annotate_fab_pos';
const FAB_SIZE = 58, FAB_MARGIN = 10;
let fabPos: { x: number; y: number } | null = null;
try { fabPos = JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null'); } catch { /* default corner */ }

// ---------- width mode: the room beside the page ----------
// The framed copy's tools start in the gutter on the right of the frame: the
// button stack against the page, the tool bar centred in what is left, the
// comments sidebar on the far side. Each is a CSS variable the usual rules fall
// back from, so a tool the reviewer dragged somewhere keeps its own place.
const STAGE_GAP = 28;
function stageGutter(): { x0: number; x1: number } {
	const r = (stageFrame as HTMLIFrameElement).getBoundingClientRect();
	return { x0: Math.round(r.right) + STAGE_GAP, x1: uiWin.document.documentElement.clientWidth || uiW() };
}
function stageVars(): void {
	if (!framed) return;
	const { x0, x1 } = stageGutter();
	// No room beside the page: the right edge of the window, over the page.
	const stackX = Math.max(FAB_MARGIN, Math.min(x0, x1 - FAB_SIZE - 16));
	uiHost.style.setProperty('--stack-x', stackX + 'px');
	uiHost.style.setProperty('--panel-left', Math.min(x0, Math.max(16, x1 - 396)) + 'px');
	const from = stackX + FAB_SIZE + 16, room = x1 - 12 - from;
	const barW = $('#tools').offsetWidth || 480;
	uiHost.style.setProperty('--tools-cx', room >= barW ? Math.round(from + room / 2) + 'px' : '50%');
}

function placeFab(): void {
	if (!fabPos) return;
	const x = Math.min(Math.max(FAB_MARGIN, fabPos.x), uiW() - FAB_SIZE - FAB_MARGIN);
	const y = Math.min(Math.max(FAB_MARGIN, fabPos.y), uiH() - FAB_SIZE - FAB_MARGIN);
	const down = y + FAB_SIZE / 2 < uiH() / 2;
	fabstack.classList.toggle('down', down);
	fabstack.style.left = x + 'px';
	if (down) {
		fabstack.style.top = y + 'px';
		fabstack.style.bottom = 'auto';
	} else {
		fabstack.style.bottom = (uiH() - y - FAB_SIZE) + 'px';
		fabstack.style.top = 'auto';
	}
}

let fabDrag: { px: number; py: number; x: number; y: number } | null = null;
let fabDragged = false;
fab.addEventListener('pointerdown', (e) => {
	const r = fab.getBoundingClientRect();
	fabDrag = { px: e.clientX, py: e.clientY, x: r.left, y: r.top };
	fabDragged = false;
	fab.setPointerCapture(e.pointerId);
});
fab.addEventListener('pointermove', (e) => {
	if (!fabDrag) return;
	const dx = e.clientX - fabDrag.px, dy = e.clientY - fabDrag.py;
	if (!fabDragged && Math.hypot(dx, dy) < 6) return;
	fabDragged = true;
	hideHint();
	fabstack.classList.add('dragging');
	fabPos = { x: fabDrag.x + dx, y: fabDrag.y + dy };
	placeFab();
});
fab.addEventListener('pointerup', () => {
	if (fabDragged && fabPos) {
		// store the clamped position so reloads don't resurrect an off-screen spot
		const r = fab.getBoundingClientRect();
		fabPos = { x: r.left, y: r.top };
		localStorage.setItem(FAB_POS_KEY, JSON.stringify(fabPos));
	}
	fabstack.classList.remove('dragging');
	fabDrag = null;
});
onWin('resize', placeFab);
placeFab();

// ---------- movable tool bar ----------
// The tool bar starts along the bottom of the screen, which is sometimes the
// very thing being marked: its grip drags it anywhere. The place is kept per
// origin as a share of the free room each way (0 = left or top, 1 = right or
// bottom), so it holds through a resize and on the narrower phone bar. A
// double-click on the grip puts the bar back.
const TOOLS_POS_KEY = framed ? 'annotate_tools_pos_stage' : 'annotate_tools_pos';
const TOOLS_MARGIN = 8;
const share = (v: number): number => Math.min(1, Math.max(0, v));
let toolsPos: { fx: number; fy: number } | null = null;
try {
	const p = JSON.parse(localStorage.getItem(TOOLS_POS_KEY) || 'null') as { fx?: unknown; fy?: unknown } | null;
	if (p && typeof p.fx === 'number' && typeof p.fy === 'number' && isFinite(p.fx) && isFinite(p.fy)) toolsPos = { fx: share(p.fx), fy: share(p.fy) };
} catch { /* its usual place */ }

// The room the bar can travel in, each way.
function toolsRoom(): { w: number; h: number } {
	const vw = uiWin.document.documentElement.clientWidth || uiW();
	return {
		w: Math.max(0, vw - toolsEl.offsetWidth - TOOLS_MARGIN * 2),
		h: Math.max(0, uiH() - toolsEl.offsetHeight - TOOLS_MARGIN * 2),
	};
}
function placeTools(): void {
	stageVars();
	toolsEl.classList.toggle('moved', !!toolsPos);
	if (!toolsPos) { toolsEl.style.left = toolsEl.style.top = ''; return; }
	// Hidden: it has no size yet, and is placed when it shows.
	if (!toolsEl.offsetWidth) return;
	const room = toolsRoom();
	toolsEl.style.left = Math.round(TOOLS_MARGIN + toolsPos.fx * room.w) + 'px';
	toolsEl.style.top = Math.round(TOOLS_MARGIN + toolsPos.fy * room.h) + 'px';
}
// left, top: where the bar's corner should be, in the viewport.
function moveToolsTo(left: number, top: number): void {
	const room = toolsRoom();
	toolsPos = {
		fx: room.w ? share((left - TOOLS_MARGIN) / room.w) : 0.5,
		fy: room.h ? share((top - TOOLS_MARGIN) / room.h) : 1,
	};
	placeTools();
}
function keepToolsPos(): void {
	try {
		if (toolsPos) localStorage.setItem(TOOLS_POS_KEY, JSON.stringify({ fx: +toolsPos.fx.toFixed(4), fy: +toolsPos.fy.toFixed(4) }));
		else localStorage.removeItem(TOOLS_POS_KEY);
	} catch { /* this visit only */ }
	// The composer stays off the bar, wherever the bar now is.
	placePopover();
}

const toolsGrip = $('#tl-grip');
let toolsDrag: { px: number; py: number; x: number; y: number; moved: boolean } | null = null;
let toolsDropAt = 0;
toolsGrip.addEventListener('pointerdown', (e) => {
	if (e.button !== 0) return;
	const r = toolsEl.getBoundingClientRect();
	toolsDrag = { px: e.clientX, py: e.clientY, x: r.left, y: r.top, moved: false };
	toolsGrip.setPointerCapture(e.pointerId);
});
toolsGrip.addEventListener('pointermove', (e) => {
	if (!toolsDrag) return;
	const dx = e.clientX - toolsDrag.px, dy = e.clientY - toolsDrag.py;
	if (!toolsDrag.moved) {
		if (Math.hypot(dx, dy) < 4) return;
		toolsDrag.moved = true;
		hideHint();
		toolsEl.classList.add('dragging');
	}
	moveToolsTo(toolsDrag.x + dx, toolsDrag.y + dy);
});
function endToolsDrag(): void {
	if (!toolsDrag) return;
	if (toolsDrag.moved) {
		toolsDropAt = performance.now();
		keepToolsPos();
	}
	toolsEl.classList.remove('dragging');
	toolsDrag = null;
}
toolsGrip.addEventListener('pointerup', endToolsDrag);
toolsGrip.addEventListener('pointercancel', endToolsDrag);
// Two quick drags must not read as the double-click that sends the bar home.
toolsGrip.addEventListener('dblclick', () => {
	if (!toolsPos || performance.now() - toolsDropAt < 500) return;
	toolsPos = null;
	placeTools();
	keepToolsPos();
});
// The arrow keys move it too, for a keyboard on the grip.
toolsGrip.addEventListener('keydown', (e) => {
	const by: Record<string, [number, number]> = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
	const d = by[e.key];
	if (!d || e.ctrlKey || e.metaKey || e.altKey) return;
	e.preventDefault();
	e.stopPropagation();
	hideHint();
	const r = toolsEl.getBoundingClientRect();
	moveToolsTo(r.left + d[0], r.top + d[1]);
	keepToolsPos();
});
onWin('resize', placeTools);

function anchorElement(id: string): HTMLElement | null {
	// 'css:' anchors are synthesized at draw time for pages without
	// data-annotate-id markup — the id is a generated CSS path.
	if (id.startsWith('css:')) {
		try { return document.querySelector<HTMLElement>(id.slice(4)); } catch { return null; }
	}
	for (const element of document.querySelectorAll<HTMLElement>('[data-annotate-id]')) {
		if (element.dataset.annotateId === id) return element;
	}
	return null;
}

// Resolves an anchor's element with a sanity check for synthetic css anchors:
// a page edit can make the path land on a different element — if the resolved
// element's size is wildly off the stored rect, treat the anchor as unresolved
// (the comment then falls back to its raw page coordinates).
function resolvedAnchorElement(anchor: AnnotationAnchor): HTMLElement | null {
	const el = anchorElement(anchor.id);
	if (!el) return null;
	if (anchor.id.startsWith('css:') && anchor.rect.width && anchor.rect.height) {
		const r = el.getBoundingClientRect();
		if (r.width && r.height) {
			const sx = r.width / anchor.rect.width, sy = r.height / anchor.rect.height;
			if (sx < 0.25 || sx > 4 || sy < 0.25 || sy > 4) return null;
		}
	}
	hold(el);
	return el;
}

// What the marks hang on, and where each stood on the page when it was last
// measured. Scrolling the window moves nothing in page pixels, except what
// stays put on the screen: a sticky header, a lightbox over a page left free
// to scroll. The marks on those are drawn again as the window scrolls.
const held = new Map<Element, Pt>();
function hold(el: Element | null | undefined): void {
	if (!el) return;
	const r = el.getBoundingClientRect(), [x, y] = origin();
	held.set(el, [r.left + x, r.top + y]);
}
function heldMoved(): boolean {
	const [x, y] = origin();
	for (const [el, at] of held) {
		if (!el.isConnected) { held.delete(el); continue; }
		const r = el.getBoundingClientRect();
		if (Math.abs(r.left + x - at[0]) >= 0.5 || Math.abs(r.top + y - at[1]) >= 0.5) return true;
	}
	return false;
}

// Compact unique CSS path for an element, rooted at the nearest id /
// data-annotate-id ancestor (or body). Null when it can't be made unique or
// won't fit the server's 180-char anchor id cap.
function cssPath(el: HTMLElement): string | null {
	const parts: string[] = [];
	let node: HTMLElement | null = el;
	let rooted = false;
	for (let depth = 0; node && node !== document.body && depth < 12; depth++, node = node.parentElement) {
		if (node.id) { parts.unshift('#' + CSS.escape(node.id)); rooted = true; break; }
		if (node.dataset.annotateId) { parts.unshift(`[data-annotate-id="${CSS.escape(node.dataset.annotateId)}"]`); rooted = true; break; }
		const tag = node.tagName.toLowerCase();
		let n = 1;
		for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
			if (sib.tagName === node.tagName) n++;
		}
		parts.unshift(`${tag}:nth-of-type(${n})`);
	}
	if (!rooted) {
		if (node !== document.body) return null; // ran out of depth without an id root
		parts.unshift('body');
	}
	const sel = parts.join('>');
	if (sel.length > 176) return null;
	try { return document.querySelector(sel) === el ? sel : null; } catch { return null; }
}

// Raw strokes over untagged markup: anchor to the block element under the
// pointer via a generated CSS path so the ink tracks inner-scroller movement.
function syntheticAnchor(target: HTMLElement | null): AnnotationAnchor | undefined {
	if (!target || host.contains(target)) return undefined;
	const el = blockAncestor(target);
	if (el === document.body || el === document.documentElement) return undefined;
	const rect = el.getBoundingClientRect();
	if (!rect.width || !rect.height) return undefined;
	const sel = cssPath(el);
	if (!sel) return undefined;
	return {
		id: 'css:' + sel,
		rect: { left: rect.left + ox(), top: rect.top + oy(), width: rect.width, height: rect.height },
	};
}

function anchorFromElement(target: HTMLElement | null): AnnotationAnchor | undefined {
	const element = target?.closest<HTMLElement>('[data-annotate-id]');
	if (!element?.dataset.annotateId) return undefined;
	const rect = element.getBoundingClientRect();
	if (!rect.width || !rect.height) return undefined;
	return {
		id: element.dataset.annotateId,
		rect: {
			left: rect.left + ox(),
			top: rect.top + oy(),
			width: rect.width,
			height: rect.height,
		},
	};
}

// What the page shows under a viewport point, the widget's own layer aside.
function pageElementAt(clientX: number, clientY: number): HTMLElement | null {
	const prior = overlay.style.pointerEvents;
	overlay.style.pointerEvents = 'none';
	const target = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
	overlay.style.pointerEvents = prior;
	return target && !host.contains(target) ? target : null;
}

function anchorAt(clientX: number, clientY: number): AnnotationAnchor | undefined {
	const target = pageElementAt(clientX, clientY);
	return anchorFromElement(target) ?? syntheticAnchor(target);
}

// The element a click in Select means: the thing under the pointer, an SVG's
// inner shapes standing for the whole drawing. The page itself and wrappers
// the size of it are not picks: outlining the whole screen points at nothing.
function pickable(target: Element | null): HTMLElement | null {
	let el: Element | null = target;
	if (el instanceof SVGElement) el = el.ownerSVGElement ?? el;
	if (!el || el === document.body || el === document.documentElement || host.contains(el)) return null;
	const r = el.getBoundingClientRect();
	if (r.width < 4 || r.height < 4) return null;
	if (r.width >= innerWidth * 0.94 && r.height >= innerHeight * 1.2) return null;
	return el as HTMLElement;
}

// An anchor on exactly this element. A drawn stroke settles for the block
// around it; a pick outlines one thing and must follow that thing.
function exactAnchor(el: HTMLElement): AnnotationAnchor | undefined {
	const rect = el.getBoundingClientRect();
	if (!rect.width || !rect.height) return undefined;
	const own = el.dataset?.annotateId;
	const sel = own ? null : cssPath(el);
	if (!own && !sel) return undefined;
	return {
		id: own || 'css:' + sel,
		rect: { left: rect.left + ox(), top: rect.top + oy(), width: rect.width, height: rect.height },
	};
}

// What a picked element is, in words an AI (or a developer) can find it by.
function elementInfo(el: Element): ElementInfo {
	const cls = (el.getAttribute('class') ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
	const said = (el as HTMLElement).innerText ?? el.textContent ?? '';
	const text = normText(said || el.getAttribute('alt') || el.getAttribute('aria-label') || '').slice(0, 300);
	return { tag: el.tagName.toLowerCase(), cls: cls || undefined, text: text || undefined };
}

// The outline of an element as a stroke, in page pixels, a little outside it.
function outlineOf(el: Element): Pt[] | null {
	const r = el.getBoundingClientRect();
	if (!r.width || !r.height) return null;
	return rectStroke([r.left + ox(), r.top + oy()], [r.right + ox(), r.bottom + oy()], 3);
}

// Videos on the page the widget can open in its own player. The list is
// rebuilt at most a few times a second: hover and badge passes share it.
let videoCache: { at: number; list: PageVideo[] } | null = null;
function videosNow(): PageVideo[] {
	const now = performance.now();
	if (!videoCache || now - videoCache.at > 400) videoCache = { at: now, list: pageVideos(host) };
	return videoCache.list;
}
const videoAt = (target: Element | null): PageVideo | null =>
	(target && videosNow().find((v) => v.el === target || v.el.contains(target))) || null;

function placePoint(point: Pt, anchor?: AnnotationAnchor): Pt {
	if (!anchor) return point;
	const element = resolvedAnchorElement(anchor);
	if (!element) return point;
	const rect = element.getBoundingClientRect();
	const scaleX = rect.width / anchor.rect.width;
	const scaleY = rect.height / anchor.rect.height;
	return [
		rect.left + ox() + (point[0] - anchor.rect.left) * scaleX,
		rect.top + oy() + (point[1] - anchor.rect.top) * scaleY,
	];
}

const placedStrokes = (comment: Comment): Pt[][] =>
	strokesOf(comment).map((stroke) => stroke.map((point) => placePoint(point, comment.anchor)));

const placedPin = (comment: Comment): Pt => placePoint(comment.pin, comment.anchor);

function anchorLabel(anchor?: AnnotationAnchor): string {
	if (!anchor) return '';
	if (anchor.id.startsWith('css:')) return ''; // generated path, not a human-readable place name
	const [kind, id, ...field] = anchor.id.split(':');
	const parts = [kind, id, field.join(' ')].filter(Boolean).map((part) => part.replace(/[-_]+/g, ' '));
	return parts.map((part) => part.replace(/\b\w/g, (character) => character.toUpperCase())).join(' · ');
}

function sizeOverlay(): void {
	// Measure the page without the overlay. It is absolute and as tall as the page, so measuring with it in place
	// holds the page at its tallest height ever and leaves white space under the footer once the page settles shorter.
	overlay.style.height = '0px';
	ink.style.height = '0px';
	// A page locked behind a lightbox (see origin) reports the height of the screen while it stands scrolled above it:
	// the overlay reaches the bottom of what is shown all the same, or a press lower down would miss it.
	const h = Math.max(document.documentElement.scrollHeight, Math.ceil(oy() + document.documentElement.clientHeight));
	overlay.style.height = h + 'px';
	ink.style.width = '100%';
	ink.style.height = h + 'px';
}

const visibleComments = (): Comment[] => comments.filter((c) => showResolved || !c.resolved);

// A comment's text was corrected when its quote no longer exists on the page.
// Under hash views a quote that cannot be placed at all sits on a tab or item
// that is not open: only a located section without the quote reads as corrected.
const isCorrected = (c: Comment): boolean => {
	if (!c.textAnchor) return false;
	const state = getPlacement(c).state;
	return HASH_VIEW ? state === 'changed' : state !== 'found';
};

// Whether a comment belongs on the CURRENT view: its path matches, and either
// its quote/section is locatable or its anchor element exists. An anchored
// comment whose element is absent (another SPA view) stays off the page —
// never fall back to raw coordinates on top of unrelated content.
function onPage(c: Comment): boolean {
	if (!samePath(c.pageUrl)) return false;
	if (c.textAnchor && getPlacement(c).state !== 'lost') return true;
	// Synthetic css anchors are best-effort: unresolvable ones degrade to raw
	// coordinates instead of hiding the comment (they'd have been raw strokes
	// before css anchors existed). data-annotate-id anchors stay strict.
	return !c.anchor || c.anchor.id.startsWith('css:') || !!anchorElement(c.anchor.id);
}

// A video note is marked on a frame of its video, not on the page: it lives in
// the sidebar and the video theater, never as page ink or a page pin.
const pageComments = (): Comment[] => visibleComments().filter((c) => !c.media && onPage(c));
const notesOn = (id: string): Comment[] => visibleComments().filter((c) => c.media?.id === id);

// Where a comment's pin sits right now: end of its highlight when the text was
// located, otherwise its (possibly element-anchored) stored position.
function pinOf(c: Comment): Pt {
	if (c.textAnchor) {
		const p = getPlacement(c);
		const last = p.rects[p.rects.length - 1];
		if (last) return [last.x + last.w, last.y + last.h];
	}
	return placedPin(c);
}

// An element-anchored comment hides while its element is invisible or fully
// scrolled out of a clipping ancestor (closed/scrolled lightbox).
function anchorOnScreen(c: Comment): boolean {
	if (!c.anchor) return true;
	const el = resolvedAnchorElement(c.anchor);
	if (!el) return true; // missing/unreliable anchor → raw-coordinate fallback stays visible
	const r = el.getBoundingClientRect();
	if (!r.width || !r.height) return false;
	return clipToScrollers(el, [{ x: r.left + ox(), y: r.top + oy(), w: r.width, h: r.height }]).length > 0;
}

// A picked element or a dragged box draws as a thin outline, not as pen ink.
const shapeCls = (shape?: Shape): string => (shape === 'pick' ? ' shape-pick' : shape === 'rect' ? ' shape-rect' : '');

// One mark as SVG. A move draws its ghost dashed and its arrow and new outline
// as thin ink; anything else is one path.
function markPaths(shape: Shape | undefined, strokes: Pt[][], cls: string): string {
	if (!strokes.length) return '';
	if (shape === 'move' && strokes.length > 1) {
		return `<path d="${inkD(strokes.slice(0, 1))}" class="${cls} shape-ghost"></path><path d="${inkD(strokes.slice(1))}" class="${cls} shape-move"></path>`;
	}
	return `<path d="${inkD(strokes)}" class="${cls}${shapeCls(shape)}"></path>`;
}

// Page-px box of an element as it stands now.
function pageBox(el: Element): Box | null {
	const r = el.getBoundingClientRect();
	if (!r.width || !r.height) return null;
	return { x0: r.left + ox(), y0: r.top + oy(), x1: r.right + ox(), y1: r.bottom + oy() };
}

// A draft mark as it stands now. A picked element is outlined where it is at
// this moment (trying a size or padding on it moves its edges); a moved one
// shows where it stood, where it stands, and the arrow between.
function liveStrokes(m: Pick<DraftMark, 'shape' | 'strokes' | 'target' | 'move'>): Pt[][] {
	if (m.target?.isConnected) {
		if (m.shape === 'pick') {
			const box = outlineOf(m.target);
			if (box) return [box];
		}
		if (m.shape === 'move' && m.move) {
			const now = pageBox(m.target);
			if (now) return moveStrokes(m.move.origin, now);
		}
	}
	return m.strokes;
}

function currentMark(): DraftMark | null {
	if (!pendingStrokes.length) return null;
	return {
		shape: pendingShape ?? 'pen', strokes: pendingStrokes, anchor: pendingAnchor, el: pendingEl,
		target: pickTarget, tweaks, changes: pendingChanges, move: pendingMove,
	};
}
const allMarks = (): DraftMark[] => {
	const m = currentMark();
	return m ? [...doneMarks, m] : doneMarks.slice();
};
// Makes a mark the newest one (null: none). The change panel belongs to the
// newest mark only; another mark's session stays live on the page, unmounted.
function setCurrent(m: DraftMark | null): void {
	twMount.replaceChildren();
	if (m?.tweaks) m.tweaks.el.hidden = true;
	pendingStrokes = m?.strokes ?? [];
	pendingShape = m?.shape;
	pendingAnchor = m?.anchor;
	pendingEl = m?.el;
	pickTarget = m?.target ?? null;
	tweaks = m?.tweaks ?? null;
	pendingChanges = m?.changes ?? null;
	pendingMove = m?.move;
}
// The newest mark joins the earlier ones, making room for the next.
function freezeCurrent(): void {
	const m = currentMark();
	if (m) doneMarks.push({ ...m, strokes: liveStrokes(m) });
	setCurrent(null);
}

// The draft's newest mark as it stands now.
function draftStrokes(): Pt[][] {
	const m = currentMark();
	return m ? liveStrokes(m) : [];
}

// Where a Shift+click with the pen would start its straight line: the end of
// the last stroke of the drawing in progress, while Shift is held over the page.
function ghostFrom(): Pt | null {
	if (!commenting || tool !== 'pen' || drawing || snapping || !shiftHeld || !penAt || pendingShape !== 'pen') return null;
	const s = pendingStrokes[pendingStrokes.length - 1];
	const from = s?.length ? s[s.length - 1] : null;
	return from && Math.hypot(penAt[0] - from[0], penAt[1] - from[1]) >= 6 ? from : null;
}

function renderInk(): void {
	const tone = visibility === 'private' ? 'private' : '';
	let live = allMarks().map((m) => markPaths(m.shape, liveStrokes(m), tone)).join('');
	if (drawing) live += `<path d="${currentPoints.length === 2 ? inkD([currentPoints]) : pathD(currentPoints)}" class="${tone}"></path>`;
	const from = ghostFrom();
	ghostLine = !!from;
	if (from && penAt) live += `<path d="${inkD([[from, penAt]])}" class="${tone} ghost"></path>`;
	if (liveShape) live += `<path d="${inkD(liveShape.strokes)}" class="${tone}${shapeCls(liveShape.shape)}"></path>`;
	ink.innerHTML = pageComments()
		// Text comments with a located quote/section render as marks, not strokes
		// (clipped-empty rects still count as located — never fall back to stale
		// stroke coordinates while the quote is just scrolled out of its box).
		// Their other marks (arrows, boxes, elements) still draw as ink.
		.filter((c) => !!c.marks?.length || !(c.textAnchor && getPlacement(c).state !== 'lost'))
		.filter(anchorOnScreen)
		.map((c) => {
			const cls = c.resolved ? 'resolved' : isCorrected(c) ? 'corrected' : c.visibility === 'private' ? 'private' : '';
			if (c.marks?.length) {
				// Each mark sits on its own anchor. A text comment's own points are
				// its underline, drawn only while the quote cannot be found.
				const lost = !!c.textAnchor && getPlacement(c).state === 'lost';
				return c.marks.map((m) => markPaths(m.shape, m.points.map((s) => s.map((p) => placePoint(p, m.anchor))), cls)).join('')
					+ (lost ? `<path d="${inkD(placedStrokes(c))}" class="${cls}"></path>` : '');
			}
			return `<path d="${inkD(placedStrokes(c))}" class="${cls}${shapeCls(c.shape)}"></path>`;
		}).join('') + live;
}

function renderMarks(): void {
	marksEl.innerHTML = '';
	const addRects = (rects: Rect[], cls: string, c?: Comment): void => {
		for (const r of rects) {
			const el = document.createElement('div');
			el.className = 'mark' + (cls ? ' ' + cls : '');
			el.style.left = r.x - 2 + 'px';
			el.style.top = r.y - 1 + 'px';
			el.style.width = r.w + 4 + 'px';
			el.style.height = r.h + 2 + 'px';
			if (c) {
				el.addEventListener('click', (e) => { e.stopPropagation(); openThread(c.id); });
				el.addEventListener('mouseenter', () => showHovercard(c, r));
				el.addEventListener('mouseleave', hideHovercard);
			}
			marksEl.appendChild(el);
		}
	};
	for (const c of pageComments()) {
		if (!c.textAnchor) continue;
		const p = getPlacement(c);
		if (!p.rects.length) continue;
		addRects(p.rects, c.resolved ? 'resolved' : p.state !== 'found' ? 'corrected' : c.visibility === 'private' ? 'private' : '', c);
	}
	const draftCls = visibility === 'private' ? 'draft private' : 'draft';
	if (pendingText) addRects(pendingText.rects, draftCls);
	else if (selecting) addRects(liveRects, draftCls);
}

function renderPins(): void {
	pinsEl.innerHTML = '';
	for (const c of pageComments()) {
		// Located text comment whose highlight is scrolled out of its container,
		// or an anchored comment whose element is off-screen: no pin either.
		if (c.textAnchor && getPlacement(c).state !== 'lost' && !getPlacement(c).rects.length) continue;
		if (!anchorOnScreen(c)) continue;
		const pin = pinOf(c);
		const corrected = !c.resolved && isCorrected(c);
		const el = document.createElement('button');
		el.className = 'pin' + (c.resolved || corrected ? ' resolved' : c.visibility === 'private' ? ' private' : '') + (activeThread === c.id ? ' active' : '');
		el.style.left = pin[0] + 'px';
		el.style.top = pin[1] + 'px';
		if (c.resolved) el.innerHTML = CHECK_SVG;
		else el.textContent = String(c.num);
		el.setAttribute('aria-label', `${c.visibility === 'private' ? 'Private comment' : 'Comment'} ${c.num}`);
		el.addEventListener('click', (e) => { e.stopPropagation(); openThread(c.id); });
		el.addEventListener('mouseenter', () => showHovercard(c, { x: pin[0], y: pin[1] - 24, w: 28, h: 28 }));
		el.addEventListener('mouseleave', hideHovercard);
		pinsEl.appendChild(el);
	}
}

const LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
// Drawn check (same stroke family as the stack icons) wherever a state reads 'done'.
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

// ---------- hover card (comment preview over a highlight or pin) ----------
function showHovercard(c: Comment, near: Rect): void {
	const corrected = isCorrected(c);
	const state = c.resolved
		? `<span class="hc-state green">${CHECK_SVG}Resolved</span>`
		: corrected
			? '<span class="hc-state green">Corrected</span>'
			: c.visibility === 'private'
				? `<span class="hc-state private">${LOCK_SVG}#${c.num}</span>`
				: `<span class="hc-state">#${c.num}</span>`;
	const diff = corrected && c.textAnchor?.sectionText
		? `<div class="diff">${diffHTML(c.textAnchor.sectionText, getPlacement(c).currentSectionText ?? '')}</div>`
		: '';
	hovercard.innerHTML = `
		<div class="hc-head"><span class="hc-name">${esc(c.author.name)}</span><span class="hc-time">${ago(c.createdAt)}</span>${state}</div>
		<p class="hc-text">${esc(c.text)}</p>
		${diff}
		${c.replies.length ? `<div class="hc-replies">${c.replies.length} ${c.replies.length === 1 ? 'reply' : 'replies'} — click to open</div>` : '<div class="hc-replies">Click to open the thread</div>'}`;
	const w = 280;
	const x = Math.min(Math.max(8, near.x), document.documentElement.clientWidth - w - 12);
	hovercard.style.left = x + 'px';
	hovercard.style.top = near.y + near.h + 8 + 'px';
	hovercard.classList.add('on');
}
function hideHovercard(): void {
	hovercard.classList.remove('on');
}

// A comment's screenshot element. Tag build: an <img> with the token in its
// URL. Extension build: any page could read that URL (DOM, resource timing,
// session-replay tools), and a strict page CSP blocks blob: and data: images,
// so the shot is fetched with the Authorization header and painted into a
// <canvas>; hydrateShots fills each one in after a render.
function shotEl(c: Comment, label: string, attrs = '', kind: ShotKind = ''): string {
	const file = c.id + (kind ? '.' + kind : '');
	if (EXT) {
		const a11y = label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"';
		return `<canvas data-shot="${ROOM}/${file}" ${a11y} width="0" height="0"></canvas>`;
	}
	const src = `${ORIGIN}/api/rooms/${ROOM}/shots/${file}.png?token=${encodeURIComponent(token ?? '')}`;
	return `<img src="${src}" alt="${esc(label)}" ${attrs}>`;
}

const shotBlobs = new Map<string, Promise<Blob | null>>();
function hydrateShots(): void {
	for (const canvas of roots.flatMap((r) => [...r.querySelectorAll<HTMLCanvasElement>('canvas[data-shot]:not([data-drawn])')])) {
		canvas.dataset.drawn = '';
		const key = canvas.dataset.shot as string;
		let blob = shotBlobs.get(key);
		if (!blob) {
			const [room, id] = key.split('/');
			blob = api(`/rooms/${room}/shots/${id}.png`).then((res) => (res.ok ? res.blob() : null), () => null);
			shotBlobs.set(key, blob);
		}
		void blob.then(async (b) => {
			if (!b) { shotBlobs.delete(key); return; }
			const bmp = await createImageBitmap(b);
			canvas.width = bmp.width;
			canvas.height = bmp.height;
			canvas.getContext('2d')?.drawImage(bmp, 0, 0);
			bmp.close();
		}).catch(() => { /* undecodable: the canvas stays empty */ });
	}
}
if (EXT) new MutationObserver(hydrateShots).observe(shadow, { childList: true, subtree: true });

function shotHTML(c: Comment): string {
	if (c.hasShot && token) return shotEl(c, `Screenshot for comment ${c.num}`, 'loading="lazy"');
	const box = bounds(strokesOf(c));
	if (!box) return '';
	const pad = 46, x0 = box.x0 - pad, y0 = box.y0 - pad;
	const w = box.x1 - x0 + pad, h = box.y1 - y0 + pad;
	return `<svg viewBox="${x0} ${y0} ${w} ${h}" preserveAspectRatio="xMidYMid meet">
		<path d="${inkD(strokesOf(c))}" fill="none" stroke="${c.resolved ? '#2C9C6A' : '#FF4D2E'}" stroke-width="${Math.max(3, w / 90)}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

// A comment's picture in the sidebar: a video note shows its frame with the
// time (a button that opens the video there), anything else its screenshot.
function pictureHTML(c: Comment): string {
	if (c.media) {
		const frame = videoShotHTML(c, c.hasShot && token ? shotEl(c, `Frame for note ${c.num}`, 'loading="lazy"') : '');
		// The image the reviewer pasted into the note, under the frame it is about.
		return c.refShot && token
			? `${frame}<div class="shot ref"><figure>${shotEl(c, `Reference image for note ${c.num}`, 'loading="lazy"', 'ref')}<figcaption>Reference</figcaption></figure></div>`
			: frame;
	}
	const shot = shotHTML(c);
	// A proposed change comes with the page as it was and the page with it on.
	if (c.afterShot && token) {
		return `<div class="shot pair">
			<figure>${shot}<figcaption>Before</figcaption></figure>
			<figure>${shotEl(c, `After, comment ${c.num}`, 'loading="lazy"', 'after')}<figcaption>After</figcaption></figure>
		</div>`;
	}
	return shot ? `<div class="shot">${shot}</div>` : '';
}

// "40px right, 12px up" for a move.
function moveWords(dx: number, dy: number): string {
	const parts: string[] = [];
	if (Math.round(dx)) parts.push(`${Math.abs(Math.round(dx))}px ${dx > 0 ? 'right' : 'left'}`);
	if (Math.round(dy)) parts.push(`${Math.abs(Math.round(dy))}px ${dy > 0 ? 'down' : 'up'}`);
	return parts.join(', ') || 'in place';
}

// What each mark is, in a word or two: the element's tag, or the shape.
function markLabel(shape: Shape | undefined, el?: ElementInfo): string {
	if (shape === 'pick') return el ? `<code>${esc(elementName(el))}</code>` : 'Element';
	if (shape === 'move') return `Move${el ? ` <code>${esc(elementName(el))}</code>` : ''}`;
	return shape === 'arrow' ? 'Arrow' : shape === 'rect' ? 'Box' : shape === 'point' ? 'Point' : 'Drawing';
}
function markIcon(shape: Shape | undefined): string {
	return shape === 'pick' ? ICON.select : shape === 'move' ? ICON.move : shape === 'arrow' ? ICON.arrow : shape === 'rect' ? ICON.box
		: shape === 'point' ? ICON.point : ICON.pen;
}

// The marks of a several-mark comment, as a row of chips; a single picked
// element as its chip.
function marksHTML(c: Comment): string {
	if (c.marks && (c.marks.length > 1 || c.textAnchor || c.marks[0]?.shape === 'move')) {
		return `<div class="mk-row static">${c.marks.map((m) =>
			`<span class="mk-chip" role="listitem">${markIcon(m.shape)}<span class="mk-lbl">${markLabel(m.shape, m.el)}${m.move ? ` · ${esc(moveWords(m.move.dx, m.move.dy))}` : ''}</span></span>`).join('')}</div>`;
	}
	return c.shape === 'pick' && c.el ? `<div class="pick-chip"><code>${esc(elementName(c.el))}</code><span>${esc(c.el.text ?? '')}</span></div>` : '';
}

// The changes a comment proposes, one group per element: from its marks when
// it has several, else from its top-level fields.
interface ChangeGroup { el?: ElementInfo; anchor?: AnnotationAnchor; styles: { prop: string; from: string; to: string }[]; textEdit?: { from: string; to: string } }
function changeGroups(c: Comment): ChangeGroup[] {
	const groups: ChangeGroup[] = c.marks?.length
		? c.marks.map((m) => ({ el: m.el, anchor: m.anchor, styles: m.styles ?? [], textEdit: m.textEdit }))
		: [{ el: c.el, anchor: c.anchor, styles: c.styles ?? [], textEdit: c.textEdit }];
	return groups.filter((g) => g.styles.length || g.textEdit);
}

// What the reviewer tried on the picked elements and proposes: one line per
// property, with a switch that shows it all on the page.
function changesHTML(c: Comment, preview = true): string {
	const groups = changeGroups(c);
	const n = groups.reduce((sum, g) => sum + g.styles.length + (g.textEdit ? 1 : 0), 0);
	if (!n) return '';
	const on = previewing?.id === c.id;
	// The switch needs an element on this page; without one the list stands alone.
	const button = preview && groups.some((g) => g.anchor && resolvedAnchorElement(g.anchor))
		? `<button type="button" data-act="preview" aria-pressed="${on}">${on ? 'Undo preview' : 'Preview on page'}</button>`
		: '';
	const rows = groups.map((g) => {
		const head = groups.length > 1 && g.el ? `<div class="change-el"><code>${esc(elementName(g.el))}</code></div>` : '';
		const styles = g.styles.map((s) =>
			`<div class="change"><b>${esc(s.prop)}</b><s title="${esc(s.from)}">${esc(s.from)}</s><span title="${esc(s.to)}">→ ${esc(s.to)}</span></div>`).join('');
		const text = g.textEdit ? `<div class="diff">${diffHTML(g.textEdit.from, g.textEdit.to)}</div>` : '';
		return head + styles + text;
	}).join('');
	return `<div class="changes">
		<div class="changes-head"><span>Proposed change${n === 1 ? '' : 's'}</span>${button}</div>
		${rows}
	</div>`;
}

// Shows (or takes back) a comment's proposed changes on the live page. One
// comment at a time: a second preview puts the first one's elements back first.
function togglePreview(c: Comment): void {
	const was = previewing;
	stopPreview();
	if (was?.id === c.id) { renderPanel(); return; }
	const undos: (() => void)[] = [];
	for (const g of changeGroups(c)) {
		const el = g.anchor ? resolvedAnchorElement(g.anchor) : null;
		if (el) undos.push(applyChanges(el, { styles: g.styles, textEdit: g.textEdit }));
	}
	if (undos.length) previewing = { id: c.id, undo: () => { for (const u of undos.reverse()) u(); } };
	renderPanel();
}
function stopPreview(): void {
	previewing?.undo();
	previewing = null;
}

// Opens the widget's player on a video: from a note (at its second, the note
// selected) or from the video on the page (where its own player stands).
function openVideo(ref: MediaRef, opts: { at?: number; noteId?: string; pageVideo?: PageVideo } = {}): void {
	if (!token) { login(); return; }
	clearHover();
	hideHint();
	const pageVideo = opts.pageVideo ?? videosNow().find((v) => v.ref.id === ref.id);
	// The page knows things about its video a stored note may not: title, shape.
	theater.open({ ...pageVideo?.ref, ...ref, title: ref.title ?? pageVideo?.ref.title }, { ...opts, pageVideo });
}
const openNote = (c: Comment): void => { if (c.media) openVideo(c.media, { at: c.media.t, noteId: c.id }); };

// ---------- sidebar filters ----------
const advancedFiltersOn = (): boolean => !!(filterAuthor || filterFrom || filterTo);
const filtersActive = (): boolean => !!filterQuery.trim() || advancedFiltersOn();

function matchesFilters(c: Comment): boolean {
	if (filterAuthor && c.author.email !== filterAuthor) return false;
	if (filterFrom && c.createdAt < new Date(filterFrom + 'T00:00:00').getTime()) return false;
	if (filterTo && c.createdAt > new Date(filterTo + 'T23:59:59.999').getTime()) return false;
	const q = filterQuery.trim().toLowerCase();
	if (q) {
		const hay = [c.text, c.author.name, c.textAnchor?.selected ?? '',
			...c.replies.flatMap((r) => [r.text, r.author.name])].join('\n').toLowerCase();
		if (!hay.includes(q)) return false;
	}
	return true;
}

function clearFilters(): void {
	filterQuery = filterAuthor = filterFrom = filterTo = '';
	($('#f-search') as HTMLInputElement).value = '';
	($('#f-author') as HTMLSelectElement).value = '';
	($('#f-from') as HTMLInputElement).value = '';
	($('#f-to') as HTMLInputElement).value = '';
	renderPanel();
}

// Rebuild the author dropdown from this page's comment authors, keeping the
// current selection alive even if that author has no comments right now.
function syncAuthorOptions(here: Comment[]): void {
	const sel = $('#f-author') as HTMLSelectElement;
	const authors = new Map<string, string>();
	for (const c of here) authors.set(c.author.email, c.author.name);
	if (filterAuthor && !authors.has(filterAuthor)) authors.set(filterAuthor, filterAuthor);
	const opts = ['<option value="">From everyone</option>'];
	for (const [email, name] of [...authors].sort((a, b) => a[1].localeCompare(b[1]))) {
		opts.push(`<option value="${esc(email)}">${esc(name)}</option>`);
	}
	sel.innerHTML = opts.join('');
	sel.value = filterAuthor;
}

function renderPanel(): void {
	// Sidebar and badge are page-scoped: comments made on other paths of the
	// same room stay out of this view entirely.
	const here = comments.filter((c) => samePath(c.pageUrl));
	const open = here.filter((c) => !c.resolved).length;
	const badge = $('#badge');
	badge.style.display = open ? 'flex' : 'none';
	badge.textContent = String(open);
	$('#whoami').textContent = me ? `${me.name} · ${me.role}` : '';
	syncAuthorOptions(here);
	$('#filterbar').classList.toggle('expanded', filtersOpen);
	$('#f-toggle').classList.toggle('on', advancedFiltersOn());
	$('#f-toggle').classList.toggle('open', filtersOpen);
	$('#filterbar').style.display = here.length || filtersActive() ? 'flex' : 'none';
	const vis = here.filter((c) => showResolved || !c.resolved);
	if (!vis.length) {
		const elsewhere = comments.filter((c) => !samePath(c.pageUrl) && !c.resolved).length;
		const elsewhereNote = elsewhere ? `<br>${elsewhere} open ${HASH_VIEW ? 'elsewhere on this page' : 'on other pages'}.` : '';
		threads.innerHTML = here.length
			? `<div class="empty">No open comments on this page.<br>${here.length} resolved — tap ✓ in the button stack to show.${elsewhereNote}</div>`
			: `<div class="empty">No comments on this page.<br>Click the pen button and draw on the page.${elsewhereNote}</div>`;
		return;
	}
	const shown = vis.filter(matchesFilters);
	if (!shown.length) {
		threads.innerHTML = `<div class="empty">No comments match your filters.<br><button class="linkish" id="f-clear-empty">Clear filters</button></div>`;
		threads.querySelector('#f-clear-empty')?.addEventListener('click', clearFilters);
		return;
	}
	threads.innerHTML = '';
	if (filtersActive() && shown.length < vis.length) {
		const count = document.createElement('div');
		count.className = 'match-count';
		count.textContent = `${shown.length} of ${vis.length} comments`;
		threads.appendChild(count);
	}
	for (const c of shown) {
		const card = document.createElement('div');
		const isPrivate = c.visibility === 'private';
		card.className = 'thread' + (isPrivate ? ' private' : '') + (c.resolved ? ' resolved-card' : '') + (activeThread === c.id ? ' active' : '');
		card.dataset.id = c.id;
		const mine = (a: Author): boolean => !!me && a.email === me.email;
		const edited = (ts?: number | null): string => (ts ? ' · edited' : '');
		const replies = c.replies.map((r) => {
			const body = editing?.kind === 'reply' && editing.id === r.id
				? `<textarea class="edit-box" data-edit-box="1">${esc(r.text)}</textarea>
				   <span class="reply-tools"><button data-act="save-edit">Save</button><button data-act="cancel-edit">Cancel</button></span>`
				: `<p>${esc(r.text)}</p>` + (mine(r.author) || me?.role === 'owner'
					? `<span class="reply-tools">${mine(r.author) ? '<button data-act="edit-r" data-rid="' + r.id + '">Edit</button>' : ''}
					   <button data-act="del-r" data-rid="${r.id}" class="${armedDelete === r.id ? 'danger-armed' : ''}">${armedDelete === r.id ? 'Confirm delete' : 'Delete'}</button></span>`
					: '');
			return `<div class="reply">
				<div class="t-head">${avatar(r.author)}
					<div class="t-meta"><div class="t-name">${esc(r.author.name)}</div><div class="t-time">${ago(r.createdAt)}${edited(r.editedAt)}</div></div>
				</div>${body}</div>`;
		}).join('');
		// Owners resolve public comments; a private comment is its author's to close.
		const ownerActions = me?.role === 'owner' || isPrivate
			? (c.resolved
				? '<button class="btn small reopen" data-act="reopen">Reopen</button>'
				: `<button class="btn small resolve" data-act="resolve">${CHECK_SVG}Resolve</button>`)
			: (c.resolved ? '<span class="t-time">Resolved</span>' : '');
		const bodyHtml = editing?.kind === 'comment' && editing.id === c.id
			? `<textarea class="edit-box" data-edit-box="1">${esc(c.text)}</textarea>
			   <div class="own-actions"><button data-act="save-edit">Save</button><button data-act="cancel-edit">Cancel</button></div>`
			: `<p class="t-body">${esc(c.text)}</p>` + (mine(c.author) || me?.role === 'owner'
				? `<div class="own-actions">${mine(c.author) ? '<button data-act="edit-c">Edit</button>' : ''}
				   <button data-act="del-c" class="${armedDelete === c.id ? 'danger-armed' : ''}">${armedDelete === c.id ? 'Confirm delete' : 'Delete'}</button></div>`
				: '');
		// Corrected state is only meaningful against THIS page's text: a quote
		// from another SPA view is absent here without having been corrected.
		const corrected = !c.resolved && samePath(c.pageUrl) && isCorrected(c);
		const away = !onPage(c);
		const awayPath = commentPath(c);
		const quote = c.textAnchor
			? `<blockquote class="quote ${corrected ? 'corrected' : ''}">${esc(c.textAnchor.selected.length > 240 ? c.textAnchor.selected.slice(0, 240) + '…' : c.textAnchor.selected)}</blockquote>`
			: '';
		const correction = corrected && c.textAnchor?.sectionText
			? `<div class="corrected-tag">${CHECK_SVG}Text was corrected</div><div class="diff">${diffHTML(c.textAnchor.sectionText, getPlacement(c).currentSectionText ?? '')}</div>`
			: '';
		card.innerHTML = `
			<div class="t-head">
				${avatar(c.author)}
				<div class="t-meta">
					<div class="t-name">${esc(c.author.name)} ${isPrivate ? `<span class="vis-tag" title="Only you and your AI see this">${LOCK_SVG}Private</span>` : `<span class="role-tag ${c.author.role === 'owner' ? 'owner' : ''}">${c.author.role}</span>`}</div>
					<div class="t-time">${ago(c.createdAt)}${edited(c.editedAt)}</div>
				</div>
				<span class="t-num ${c.resolved || corrected ? 'res' : ''}">${c.resolved ? CHECK_SVG + 'resolved' : corrected ? CHECK_SVG + 'corrected' : '#' + c.num}</span>
			</div>
			${away ? `<div class="elsewhere" title="${esc(c.pageUrl ?? '')}">${awayPath && awayPath !== normPath(location.pathname) ? 'On another page: ' + esc(awayPath) : 'Not on this view'}</div>` : ''}
			${c.anchor && anchorLabel(c.anchor) ? `<div class="anchor-tag" title="${esc(c.anchor.id)}">${esc(anchorLabel(c.anchor))}</div>` : ''}
			${quote}
			${correction}
			${marksHTML(c)}
			${pictureHTML(c)}
			${changesHTML(c)}
			${bodyHtml}
			${replies}
			<div class="t-actions"><input class="reply-input" placeholder="${isPrivate ? 'Reply privately…' : 'Reply…'}" data-act="reply">${ownerActions}</div>`;
		card.addEventListener('click', (e) => {
			const target = e.target as HTMLElement;
			const act = target.dataset?.act;
			// A video note's frame opens the video at its second; a screenshot
			// opens the full-screen view on this comment.
			if (target.closest('.vshot')) { openNote(c); return; }
			if (target.closest('.shot')) { openFocus(c.id); return; }
			if (act === 'preview') { togglePreview(c); return; }
			const post = (path: string, payload?: unknown): Promise<void> =>
				api(path, {
					method: 'POST',
					body: payload === undefined ? undefined : JSON.stringify(payload),
					headers: { 'Content-Type': 'application/json' },
				}).then(refresh);
			if (act === 'resolve' || act === 'reopen') {
				void post(`/rooms/${ROOM}/comments/${c.id}/resolve`, { resolved: act === 'resolve' });
				return;
			}
			if (act === 'edit-c') { editing = { kind: 'comment', id: c.id }; armedDelete = null; renderPanel(); return; }
			if (act === 'edit-r') { editing = { kind: 'reply', id: target.dataset.rid! }; armedDelete = null; renderPanel(); return; }
			if (act === 'cancel-edit') { editing = null; renderPanel(); return; }
			if (act === 'save-edit' && editing) {
				const box = card.querySelector('[data-edit-box]') as HTMLTextAreaElement | null;
				const text = box?.value.trim();
				if (!text) return;
				const path = editing.kind === 'comment'
					? `/rooms/${ROOM}/comments/${editing.id}/edit`
					: `/rooms/${ROOM}/replies/${editing.id}/edit`;
				editing = null;
				void post(path, { text });
				return;
			}
			if (act === 'del-c' || act === 'del-r') {
				const id = act === 'del-c' ? c.id : target.dataset.rid!;
				if (armedDelete !== id) {
					armedDelete = id;
					renderPanel();
					setTimeout(() => { if (armedDelete === id) { armedDelete = null; renderPanel(); } }, 3000);
					return;
				}
				armedDelete = null;
				const path = act === 'del-c' ? `/rooms/${ROOM}/comments/${id}/delete` : `/rooms/${ROOM}/replies/${id}/delete`;
				if (act === 'del-c' && activeThread === id) activeThread = null;
				void post(path, {});
				return;
			}
			if (act === 'reply' || target.dataset.editBox) return;
			openThread(c.id, !c.media);
		});
		(card.querySelector('.reply-input') as HTMLInputElement).addEventListener('keydown', (e) => {
			const t = e.target as HTMLInputElement;
			if (e.key === 'Enter' && t.value.trim()) {
				void api(`/rooms/${ROOM}/comments/${c.id}/replies`, {
					method: 'POST', body: JSON.stringify({ text: t.value.trim() }),
					headers: { 'Content-Type': 'application/json' },
				}).then(refresh);
				t.value = '';
			}
		});
		threads.appendChild(card);
	}
}

const initials = (name: string): string =>
	name.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';

/** A person's disc: initials on the owner's or a reviewer's colour (see .avatar). */
const avatar = (a: { name: string; role: string }): string =>
	`<span class="avatar${a.role === 'owner' ? ' owner' : ''}"><span>${esc(initials(a.name))}</span></span>`;

// "button.cta" for a picked element: its tag and first class.
const elementName = (el: ElementInfo): string => {
	const cls = el.cls?.split(' ')[0] ?? '';
	return el.tag + (cls && cls.length <= 28 ? '.' + cls : '');
};

// ---------- videos on the page ----------
// A "Review video" badge on each video the widget can open: always in comment
// mode, and whenever a video has notes while annotations show. Badges are kept
// by video id and moved in place, so a hover or press survives a repaint.
const badgeEls = new Map<string, HTMLButtonElement>();
function renderBadges(): void {
	const show = !!token && inkVisible;
	const seen = new Set<string>();
	if (show) {
		for (const v of videosNow()) {
			const n = notesOn(v.ref.id).length;
			if (!commenting && !n) continue;
			const r = v.el.getBoundingClientRect();
			const box = clipToScrollers(v.el, [{ x: r.left + ox(), y: r.top + oy(), w: r.width, h: r.height }])[0];
			if (!box || box.w < 120 || box.h < 44) continue;
			seen.add(v.ref.id);
			let el = badgeEls.get(v.ref.id);
			if (!el) {
				el = document.createElement('button');
				el.type = 'button';
				el.className = 'vbadge';
				el.addEventListener('click', (e) => {
					e.stopPropagation();
					const now = videosNow().find((x) => x.ref.id === v.ref.id) ?? v;
					openVideo(now.ref, { pageVideo: now });
				});
				badgeEls.set(v.ref.id, el);
				vbadges.appendChild(el);
			}
			const label = `${ICON.film}Review video${n ? `<b>${n}</b>` : ''}`;
			if (el.dataset.label !== label) { el.dataset.label = label; el.innerHTML = label; }
			el.style.left = box.x + 10 + 'px';
			el.style.top = box.y + 10 + 'px';
		}
	}
	for (const [id, el] of badgeEls) {
		if (seen.has(id)) continue;
		el.remove();
		badgeEls.delete(id);
	}
}

function renderAll(): void {
	sizeOverlay();
	renderInk();
	renderMarks();
	renderPins();
	renderBadges();
	renderPanel();
	panel.classList.toggle('open', panelOpen);
	renderFocus();
	theater.render();
	// Float on the side away from the button stack (it is draggable).
	const stackBox = $('#fabstack').getBoundingClientRect();
	// Width mode: the two sides are those of the room beside the page.
	const mid = framed ? (stageGutter().x0 + stageGutter().x1) / 2 : innerWidth / 2;
	panel.classList.toggle('left', stackBox.left + stackBox.width / 2 > mid);
	const widthBtn = $('#b-width');
	widthBtn.classList.toggle('on', framed);
	widthBtn.setAttribute('aria-pressed', String(framed));
	fab.classList.toggle('commenting', commenting);
	overlay.classList.toggle('commenting', commenting);
	$('#fabstack').classList.toggle('open', menuOpen);
	$('#ic-fab-pen').classList.toggle('hide', menuOpen);
	$('#ic-fab-x').classList.toggle('hide', !menuOpen);
	$('#b-pen').classList.toggle('on', commenting);
	// The tool bar carries the way out of comment mode (#pen-exit), which a host
	// page that hides the button stack relies on.
	toolsEl.classList.toggle('on', commenting);
	placeTools();
	$('#pen-exit').classList.toggle('on', commenting);
	if (!commenting) clearHover();
	// A held screen and a held pointer only live in comment mode: whatever way
	// it ends, the page is itself again.
	if (!commenting) { spring = null; thaw(false); releasePointer(); }
	syncFreeze();
	$('#b-list').classList.toggle('on', panelOpen);
	$('#b-eye').classList.toggle('on', !inkVisible);
	$('#b-done').classList.toggle('on', showResolved);
	$('#ic-eye').classList.toggle('hide', !inkVisible);
	$('#ic-eye-off').classList.toggle('hide', inkVisible);
	(ink as SVGElement).style.display = inkVisible ? 'block' : 'none';
	pinsEl.style.display = inkVisible ? 'block' : 'none';
	marksEl.style.display = inkVisible ? 'block' : 'none';
	// A proposed change stays on the page only while its card can take it back.
	if (previewing && (!panelOpen || !comments.some((c) => c.id === previewing?.id))) stopPreview();
	saveUi();
}

let placementFrame = 0;
function schedulePlacementRender(): void {
	if (placementFrame) return;
	placementFrame = requestAnimationFrame(() => {
		placementFrame = 0;
		sizeOverlay();
		renderInk();
		renderMarks();
		renderPins();
		renderBadges();
		paintHover();
		syncAwayTags();
	});
}

// The sidebar is rebuilt on data and state changes only (a rebuild would drop
// a reply being typed). Under hash views a tab change inside the open item
// moves comments on and off the view with neither, so each card's "Not on
// this view" line follows the page here, in place.
function syncAwayTags(): void {
	if (!HASH_VIEW || !panelOpen) return;
	for (const card of threads.querySelectorAll<HTMLElement>('.thread')) {
		const c = comments.find((x) => x.id === card.dataset.id);
		if (!c) continue;
		const tag = card.querySelector('.elsewhere');
		const away = !onPage(c);
		if (away && !tag) card.querySelector('.t-head')?.insertAdjacentHTML('afterend', '<div class="elsewhere">Not on this view</div>');
		else if (!away && tag) tag.remove();
	}
}

function openThread(id: string, scroll = false): void {
	activeThread = id;
	panelOpen = true;
	renderAll();
	threads.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
	if (scroll) {
		const c = comments.find((x) => x.id === id);
		if (c && !c.media && onPage(c)) window.scrollTo({ top: Math.max(0, scrollY + pinOf(c)[1] - oy() - innerHeight / 2), behavior: 'smooth' });
	}
}

// ---------- full-screen comments ----------
const focusEl = $('#focus'), fxShot = $('#fx-shot'), fxStrip = $('#fx-strip'), fxThread = $('#fx-thread');
const fxInput = $('#fx-input') as HTMLTextAreaElement, fxSend = $('#fx-send') as HTMLButtonElement;
let focusOpen = false;
let focusId: string | null = null;
let focusZoom = false;
// What the stage and feed currently show, so live refreshes neither reload
// the big image nor yank the feed's scroll position.
let stageKey = '';
let feedFor = '';

// Same set and order as the compact list; the focused comment stays even
// when resolving it would filter it out, so it doesn't vanish mid-reply.
function focusList(): Comment[] {
	return comments.filter((c) => samePath(c.pageUrl) &&
		(c.id === focusId || ((showResolved || !c.resolved) && matchesFilters(c))));
}

function openFocus(id?: string): void {
	const list = comments.filter((c) => samePath(c.pageUrl) && (showResolved || !c.resolved) && matchesFilters(c));
	focusId = id ?? (activeThread && list.some((c) => c.id === activeThread) ? activeThread : list[0]?.id) ?? null;
	if (!focusId) return;
	activeThread = focusId;
	focusOpen = true;
	focusZoom = false;
	hideHovercard();
	openSettings(false);
	renderAll();
	// Straight to typing with a keyboard; no surprise keyboard on touch screens.
	if (matchMedia('(pointer: fine)').matches) fxInput.focus({ preventScroll: true });
}

function closeFocus(): void {
	focusOpen = false;
	stageKey = feedFor = '';
	renderAll();
}

function stepFocus(delta: number): void {
	const list = focusList();
	if (list.length < 2) return;
	const i = list.findIndex((c) => c.id === focusId);
	focusId = list[(i + delta + list.length) % list.length].id;
	activeThread = focusId;
	focusZoom = false;
	renderAll();
}

function canResolve(c: Comment): boolean {
	return me?.role === 'owner' || c.visibility === 'private';
}

function feedHTML(c: Comment): string {
	const isPrivate = c.visibility === 'private';
	const corrected = !c.resolved && isCorrected(c);
	// "me" = this person; their AI posts under the same email with another name.
	const isMe = (a: Author): boolean => !!me && a.email === me.email && a.name === me.name;
	const quote = c.textAnchor
		? `<blockquote class="quote ${corrected ? 'corrected' : ''}">${esc(c.textAnchor.selected.length > 400 ? c.textAnchor.selected.slice(0, 400) + '…' : c.textAnchor.selected)}</blockquote>`
		: '';
	const correction = corrected && c.textAnchor?.sectionText
		? `<div class="corrected-tag">${CHECK_SVG}Text was corrected</div><div class="diff">${diffHTML(c.textAnchor.sectionText, getPlacement(c).currentSectionText ?? '')}</div>`
		: '';
	const replies = c.replies.map((r) => `
		<div class="fx-msg ${isMe(r.author) ? 'me' : ''}">
			${avatar(r.author)}
			<div class="fx-bubble"><div class="fx-meta"><b>${esc(r.author.name)}</b> · ${ago(r.createdAt)}${r.editedAt ? ' · edited' : ''}</div><p>${esc(r.text)}</p></div>
		</div>`).join('');
	return `
		<article class="fx-op">
			<div class="t-head">
				${avatar(c.author)}
				<div class="t-meta">
					<div class="t-name">${esc(c.author.name)} ${isPrivate ? `<span class="vis-tag" title="Only you and your AI see this">${LOCK_SVG}Private</span>` : `<span class="role-tag ${c.author.role === 'owner' ? 'owner' : ''}">${c.author.role}</span>`}</div>
					<div class="t-time">${ago(c.createdAt)}${c.editedAt ? ' · edited' : ''}</div>
				</div>
				<span class="t-num ${c.resolved || corrected ? 'res' : ''}">${c.resolved ? CHECK_SVG + 'resolved' : corrected ? CHECK_SVG + 'corrected' : '#' + c.num}</span>
			</div>
			${c.anchor && anchorLabel(c.anchor) ? `<div class="anchor-tag" title="${esc(c.anchor.id)}">${esc(anchorLabel(c.anchor))}</div>` : ''}
			${c.media ? `<div class="anchor-tag">Video note at ${stampWords(c.media)}${c.media.title ? ' · ' + esc(c.media.title) : ''}</div>` : ''}
			${quote}${correction}
			${marksHTML(c)}
			${changesHTML(c, false)}
			<p class="fx-text">${esc(c.text)}</p>
		</article>
		${replies ? `<div class="fx-replies">${replies}</div>` : '<p class="fx-empty">No replies yet.</p>'}`;
}

// A comment's thumbnail in the strip: its shot, a Stream video's frame at the
// note's second, or the start of its text.
function thumbOf(x: Comment): string {
	if (x.hasShot && token) return shotEl(x, '', 'loading="lazy"');
	const frame = x.media ? streamThumb(x.media, x.media.t, 120) : null;
	return frame ? `<img src="${esc(frame)}" alt="" loading="lazy">` : `<span class="fx-snip">${esc(x.text.slice(0, 80))}</span>`;
}

function renderFocus(): void {
	focusEl.classList.toggle('open', focusOpen);
	if (!focusOpen) return;
	const list = focusList();
	const c = list.find((x) => x.id === focusId);
	if (!c) { closeFocus(); return; }
	const i = list.indexOf(c);
	$('#fx-pos').textContent = `${i + 1} / ${list.length}`;
	$('#fx-where').textContent = document.title || normPath(location.pathname);
	($('#fx-prev') as HTMLButtonElement).disabled = ($('#fx-next') as HTMLButtonElement).disabled = list.length < 2;
	const onPageBtn = $<HTMLButtonElement>('#fx-onpage');
	onPageBtn.disabled = !c.media && !onPage(c);
	onPageBtn.title = c.media ? 'Open the video' : 'Show on page';
	onPageBtn.setAttribute('aria-label', onPageBtn.title);

	const key = `${c.id}:${c.hasShot}:${!!c.afterShot}`;
	if (key !== stageKey) {
		stageKey = key;
		focusZoom = false;
		fxShot.innerHTML = c.media
			? videoShotHTML(c, c.hasShot && token ? shotEl(c, `Frame for note ${c.num}`, 'decoding="async"') : '', 1080)
			: c.afterShot && token
				? `<div class="fx-pair">
					<figure>${c.hasShot ? shotEl(c, `Before, comment ${c.num}`, 'decoding="async"') : shotHTML(c)}<figcaption>Before</figcaption></figure>
					<figure>${shotEl(c, `After, comment ${c.num}`, 'decoding="async"', 'after')}<figcaption>After</figcaption></figure>
				</div>`
			: c.hasShot && token
				? shotEl(c, `Screenshot for comment ${c.num}`, 'decoding="async"')
				: `<div>${shotHTML(c)}<p class="fx-noshot">No screenshot for this comment: the mark as drawn.</p></div>`;
		fxShot.scrollTo(0, 0);
	}
	fxShot.classList.toggle('zoom', focusZoom);

	const stripLeft = fxStrip.scrollLeft;
	fxStrip.innerHTML = list.map((x) => `
		<button class="fx-thumb${x.id === c.id ? ' on' : ''}${x.visibility === 'private' ? ' private' : ''}${x.resolved ? ' resolved' : ''}" data-id="${x.id}"
			aria-label="Comment ${x.num}"${x.id === c.id ? ' aria-current="true"' : ''}>
			${thumbOf(x)}<span class="num">${x.resolved ? CHECK_SVG : x.num}</span>
		</button>`).join('');
	fxStrip.scrollLeft = stripLeft;

	const sameThread = feedFor === c.id;
	const atBottom = fxThread.scrollHeight - fxThread.scrollTop - fxThread.clientHeight < 40;
	const top = fxThread.scrollTop;
	fxThread.innerHTML = feedHTML(c);
	fxThread.scrollTop = !sameThread ? 0 : atBottom ? fxThread.scrollHeight : top;
	if (!sameThread) fxStrip.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	feedFor = c.id;

	const isPrivate = c.visibility === 'private';
	$('.fx-side').classList.toggle('private', isPrivate);
	$('#fx-compose').classList.toggle('private', isPrivate);
	fxInput.placeholder = isPrivate ? 'Reply privately…' : 'Reply…';
	$('#fx-act').innerHTML = canResolve(c)
		? c.resolved
			? '<button type="button" class="btn small reopen" data-fx="reopen">Reopen</button>'
			: `<button type="button" class="btn small resolve" data-fx="resolve">${CHECK_SVG}Resolve</button>`
		: '';
}

function autosizeFx(): void {
	fxInput.style.height = 'auto';
	fxInput.style.height = Math.min(fxInput.scrollHeight, 200) + 'px';
	fxSend.disabled = !fxInput.value.trim();
}

async function sendFocusReply(): Promise<void> {
	const text = fxInput.value.trim();
	const id = focusId;
	if (!text || !id) return;
	fxSend.disabled = true;
	const res = await api(`/rooms/${ROOM}/comments/${id}/replies`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ text }),
	});
	if (res.ok) {
		fxInput.value = '';
		autosizeFx();
		$('#fx-hint').textContent = 'Enter to send · Shift+Enter for a new line';
		await refresh();
		fxThread.scrollTop = fxThread.scrollHeight;
	} else {
		fxSend.disabled = false;
		$('#fx-hint').textContent = 'Could not send. Try again.';
	}
}

fxInput.addEventListener('input', autosizeFx);
fxInput.addEventListener('keydown', (e) => {
	if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void sendFocusReply(); }
});
$('#fx-compose').addEventListener('submit', (e) => { e.preventDefault(); void sendFocusReply(); });
$('#fx-act').addEventListener('click', (e) => {
	const act = (e.target as HTMLElement).closest<HTMLElement>('[data-fx]')?.dataset.fx;
	if (!act || !focusId) return;
	void api(`/rooms/${ROOM}/comments/${focusId}/resolve`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ resolved: act === 'resolve' }),
	}).then(refresh);
});
$('#fx-prev').addEventListener('click', () => stepFocus(-1));
$('#fx-next').addEventListener('click', () => stepFocus(1));
$('#fx-exit').addEventListener('click', closeFocus);
$('#fx-onpage').addEventListener('click', () => {
	const id = focusId;
	const c = comments.find((x) => x.id === id);
	closeFocus();
	if (c?.media) openNote(c);
	else if (id) openThread(id, true);
});
fxStrip.addEventListener('click', (e) => {
	const id = (e.target as HTMLElement).closest<HTMLElement>('.fx-thumb')?.dataset.id;
	if (!id || id === focusId) return;
	focusId = id;
	activeThread = id;
	renderAll();
});
// Fit ↔ actual size; actual size scrolls to pan.
fxShot.addEventListener('click', (e) => {
	// A video note's frame opens the video at its second.
	if ((e.target as HTMLElement).closest('.vshot')) {
		const c = comments.find((x) => x.id === focusId);
		if (c) openNote(c);
		return;
	}
	if (!(e.target as HTMLElement).closest('img, canvas')) return;
	focusZoom = !focusZoom;
	fxShot.classList.toggle('zoom', focusZoom);
});
// The scrim (outside the card) backs out like Esc.
focusEl.addEventListener('pointerdown', (e) => { if (e.target === focusEl) closeFocus(); });
// ←/→ walk the comments unless the keys belong to a text field.
onWin('keydown', (e) => {
	if (!focusOpen || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
	const t = keyEl(e);
	if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) return;
	e.preventDefault();
	stepFocus(e.key === 'ArrowLeft' ? -1 : 1);
});

// ---------- text selection (highlighter) ----------
// The overlay owns every pointer event in comment mode, so text selection is
// implemented with caret hit-testing instead of native selection: the page
// underneath never receives a click, keeping contenteditable regions and links
// inert while highlighting.
function caretAt(clientX: number, clientY: number): { node: Text; offset: number } | null {
	const doc = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	const prior = overlay.style.pointerEvents;
	overlay.style.pointerEvents = 'none';
	let node: Node | null = null, offset = 0;
	if (doc.caretPositionFromPoint) {
		const p = doc.caretPositionFromPoint(clientX, clientY);
		if (p) { node = p.offsetNode; offset = p.offset; }
	} else if (doc.caretRangeFromPoint) {
		const r = doc.caretRangeFromPoint(clientX, clientY);
		if (r) { node = r.startContainer; offset = r.startOffset; }
	}
	overlay.style.pointerEvents = prior;
	if (!node || node.nodeType !== Node.TEXT_NODE) return null;
	const text = node as Text;
	if (!text.data.trim() || text.parentElement?.closest('#annotate-root')) return null;
	// The caret APIs snap from anywhere; only count it when the pointer is
	// actually over the text's rendered box.
	const probe = document.createRange();
	probe.selectNodeContents(text);
	for (const rect of probe.getClientRects()) {
		if (clientX >= rect.left - 3 && clientX <= rect.right + 3 && clientY >= rect.top - 3 && clientY <= rect.bottom + 3) {
			return { node: text, offset };
		}
	}
	return null;
}

function selectionRange(): Range | null {
	if (!selecting) return null;
	const range = document.createRange();
	range.setStart(selecting.start.node, selecting.start.offset);
	range.setEnd(selecting.end.node, selecting.end.offset);
	if (range.collapsed) {
		// Backward drag: swap ends.
		range.setStart(selecting.end.node, selecting.end.offset);
		range.setEnd(selecting.start.node, selecting.start.offset);
	}
	return range.collapsed ? null : range;
}

// Underline strokes along each highlighted line: the compatibility shape for
// `points`, so older consumers, shots, and the dashboard keep working.
const underlineStrokes = (rects: Rect[]): Pt[][] =>
	rects.map((r) => [[r.x, r.y + r.h + 2], [r.x + r.w, r.y + r.h + 2]] as Pt[]);

// Builds the TextAnchor payload for a captured selection: exact quote, local
// context, and the whole section's text for AI consumers.
function buildTextAnchor(range: Range): TextAnchor {
	const startEl = range.startContainer instanceof Element
		? range.startContainer as HTMLElement
		: range.startContainer.parentElement;
	const section = startEl ? blockAncestor(startEl) : document.body;
	const full = normText(range.toString());
	const selected = full.slice(0, 2000);
	const index = buildTextIndex(section);
	const at = index.norm.indexOf(full);
	const anchor: TextAnchor = { selected, sectionText: sectionText(section) };
	if (at !== -1) {
		anchor.prefix = index.norm.slice(Math.max(0, at - 200), at).trim() || undefined;
		anchor.suffix = index.norm.slice(at + full.length, at + full.length + 200).trim() || undefined;
	}
	const idHost = section.closest<HTMLElement>('[data-annotate-id]');
	if (idHost?.dataset.annotateId) anchor.sectionId = idHost.dataset.annotateId;
	return anchor;
}

function captureSelection(): void {
	const range = selectionRange();
	selecting = null;
	liveRects = [];
	if (!range || !normText(range.toString())) { renderMarks(); return; }
	const rects = rectsOfRange(range);
	if (!rects.length) { renderMarks(); return; }
	const startEl = range.startContainer instanceof Element
		? range.startContainer as HTMLElement
		: range.startContainer.parentElement;
	pendingText = {
		anchor: buildTextAnchor(range),
		rects,
		strokes: underlineStrokes(rects),
		elementAnchor: anchorFromElement(startEl),
	};
	textNewest = true;
	const last = rects[rects.length - 1];
	markAdded([last.x + last.w, last.y + last.h]);
}

// ---------- drawing ----------
// Shown beside the pen for a few seconds when comment mode turns on, gone at
// the first stroke; the orange pen and FAB carry the mode after that.
const hint = $('#hint');
let hintTimer: ReturnType<typeof setTimeout> | undefined;
function hideHint(): void {
	clearTimeout(hintTimer);
	hint.classList.remove('on');
}
// A host page can hide the button stack and drive the widget from its own
// menus (the funnel editor does at phone widths). Pen mode then needs a way
// out of its own: the drawing layer covers the page, those menus included, and
// a phone has no Esc: the tool bar's Done is that way out.
$('#pen-exit').addEventListener('click', () => setMode(false));

const HINTS: Record<Tool, string> = {
	select: 'Click an element, drag a box, or drag across text. Esc exits.',
	pen: 'Draw on anything, or drag across text. Hold Ctrl for several strokes · Esc exits.',
	arrow: 'Drag an arrow to what should change. Esc exits.',
	rect: 'Drag a box around anything, text included. Esc exits.',
	move: 'Drag an element where it should go. Esc exits.',
	interact: 'The page is live under the pointer. C comments on what it points at · F freezes the screen.',
};
const ADD_HINT = 'Mark more with any tool: it joins this comment.';
// No keyboard behind a finger: the keys are left out.
const INTERACT_TOUCH_HINT = 'The page is live. Open what you want to show, then pick a tool to mark it.';
const MOVE_HELD_HINT = 'Move works on the live page. Press F to let the screen go first.';
const toolHint = (): string => {
	if (tool === 'interact') return matchMedia('(pointer: coarse)').matches ? INTERACT_TOUCH_HINT : HINTS.interact;
	return popover.classList.contains('open') ? `${HINTS[tool].replace(/ Esc exits\.$/, '')} It joins this comment.` : HINTS[tool];
};

// The tool the next mark is made with. Marks already in the draft stay.
function setTool(next: Tool, tell = true): void {
	// Move drags the element itself, which a held screen hides.
	if (next === 'move' && still) { showHint(MOVE_HELD_HINT); return; }
	// The page cannot answer the pointer from under a picture of itself.
	if (next === 'interact' && still) thaw(false);
	const was = tool;
	if (next !== 'interact') { markTool = next; spring = null; }
	tool = next;
	// Out of Interact, the marking surface takes the pointer: the page goes on
	// believing it is where it was, and what it opened on hover stays up to be
	// marked. Back in Interact, the page is told where the pointer is.
	if (commenting && was === 'interact' && next !== 'interact') holdPointer();
	else if (next === 'interact') releasePointer();
	for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
		b.setAttribute('aria-checked', String(b.dataset.tool === tool));
	}
	for (const t of TOOLS) overlay.classList.toggle('tool-' + t, tool === t);
	clearHover();
	if (!tell) return;
	if (commenting) showHint(toolHint());
	saveUi();
}
for (const b of toolsEl.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
	b.addEventListener('click', (e) => {
		setTool(b.dataset.tool as Tool);
		// A press on Interact means the page next: the keys go back to it (its own
		// Esc, its own shortcuts), not to this button.
		if (tool === 'interact' && e.detail) b.blur();
	});
}
setTool(tool, false);

// ---------- hover outline (Select) ----------
function clearHover(): void {
	hoverEl = null;
	hoverVideo = null;
	hoverbox.classList.remove('on');
	for (const b of badgeEls.values()) b.classList.remove('hot');
}
// Outlines what a click would take: the element under the pointer, or the
// video it belongs to (a click there opens the video instead).
function paintHover(): void {
	const el = hoverVideo?.el ?? hoverEl;
	if (!el) return;
	const r = el.isConnected ? el.getBoundingClientRect() : null;
	if (!r || !r.width || !r.height || !commenting || (tool !== 'select' && tool !== 'move')) { clearHover(); return; }
	hoverbox.style.left = r.left + ox() + 'px';
	hoverbox.style.top = r.top + oy() + 'px';
	hoverbox.style.width = r.width + 'px';
	hoverbox.style.height = r.height + 'px';
	// A video's badge already says what the click does: it lights up, and the
	// outline carries its own label only for a video too small to wear a badge.
	const badge = hoverVideo ? badgeEls.get(hoverVideo.ref.id) : undefined;
	for (const b of badgeEls.values()) b.classList.toggle('hot', b === badge);
	const label = hoverbox.firstElementChild as HTMLElement;
	const text = hoverVideo && !badge ? `${ICON.film}Review video` : '';
	if (label.dataset.label !== text) { label.dataset.label = text; label.innerHTML = text; }
	hoverbox.classList.toggle('video', !!text);
	// No room above a video at the top of the screen: the label goes inside.
	hoverbox.classList.toggle('in', r.top < 40);
	hoverbox.classList.toggle('private', visibility === 'private' && !hoverVideo);
	hoverbox.classList.add('on');
}
// Move outlines what a drag would carry; Select what a click would take. With
// a comment open a video is an element like any other (no player over a draft).
function hoverAt(clientX: number, clientY: number): void {
	const target = pageElementAt(clientX, clientY);
	if (tool === 'move') {
		hoverVideo = null;
		hoverEl = movable(target);
	} else {
		hoverVideo = hasDraft() ? null : videoAt(target);
		hoverEl = hoverVideo ? null : pickable(target);
	}
	if (hoverVideo || hoverEl) paintHover();
	else clearHover();
}

function showHint(text = toolHint()): void {
	hint.textContent = text;
	// The tip sits over the tool bar it describes, which shows with the mode;
	// under it when the bar was moved to the top of the screen.
	toolsEl.classList.toggle('on', commenting);
	placeTools();
	const r = toolsEl.getBoundingClientRect();
	if (!r.width) return;
	const half = hint.offsetWidth / 2 + 8;
	hint.style.left = Math.max(half, Math.min(r.left + r.width / 2, uiW() - half)) + 'px';
	const over = r.top >= hint.offsetHeight + 18;
	hint.style.bottom = over ? uiH() - r.top + 10 + 'px' : 'auto';
	hint.style.top = over ? 'auto' : r.bottom + 10 + 'px';
	hint.classList.add('on');
	clearTimeout(hintTimer);
	hintTimer = setTimeout(hideHint, 4500);
}

function setMode(on: boolean): void {
	if (on && !token) return login();
	// Comment mode opens on a tool that marks: Interact is where one passes.
	if (on && !commenting && tool === 'interact') setTool(markTool, false);
	commenting = on;
	captureDeferred = false;
	if (on) {
		inkVisible = true;
		// The pen click is the user gesture getDisplayMedia needs.
		void startTabCapture();
		showHint();
	} else hideHint();
	if (!on) cancelDraft();
	renderAll();
}

fab.addEventListener('click', () => {
	if (fabDragged) { fabDragged = false; return; }
	if (!token) return login();
	menuOpen = !menuOpen;
	if (menuOpen) inkVisible = true;
	else closeStack();
	renderAll();
});

// Closing the stack puts the page back to normal: comment mode off, draft
// cleared, ink and pins hidden, sidebar closed. discard=false (sign-out, the
// extension toggled off) keeps the draft's stored copy for the next load.
function closeStack(discard = true): void {
	menuOpen = false;
	commenting = false;
	captureDeferred = false;
	hideHint();
	openSettings(false);
	cancelDraft(discard);
	inkVisible = false;
	panelOpen = false;
	stopTabCapture();
	theater.close();
}
$('#b-pen').addEventListener('click', () => setMode(!commenting));

// ---------- AI code (settings card behind the cog) ----------
const settings = $('#settings');
const aiCode = $('#ai-code') as HTMLInputElement;
let aiToken: { token: string; exp: number } | null = null;
let revokeArmed = false;

function placeSettings(): void {
	if (uiW() <= 480) return; // bottom sheet via CSS
	const r = $('#b-cog').getBoundingClientRect();
	// Width mode: on the side away from the page whenever it fits there.
	const leftSide = framed ? r.right + 12 + settings.offsetWidth <= uiW() - 8 : r.left + r.width / 2 < uiW() / 2;
	settings.style.left = leftSide ? r.right + 12 + 'px' : 'auto';
	settings.style.right = leftSide ? 'auto' : uiW() - r.left + 12 + 'px';
	const h = settings.offsetHeight;
	settings.style.top = Math.max(12, Math.min(r.top, uiH() - h - 12)) + 'px';
	settings.style.bottom = 'auto';
}

function openSettings(on: boolean): void {
	settingsOpen = on;
	settings.classList.toggle('open', on);
	$('#b-cog').classList.toggle('on', on);
	if (on) {
		hideHint();
		$('#ai-name').textContent = me ? `${me.name}'s AI` : 'your AI';
		placeSettings();
	} else {
		// The code is shown once; it never lingers in the page after closing.
		aiToken = null;
		aiCode.value = '';
		($('#ai-out') as HTMLElement).hidden = true;
		aiSay('');
		restCopy($('#ai-copy-code') as HTMLElement);
		restCopy($('#ai-copy-setup') as HTMLElement);
		revokeArmed = false;
		$('#ai-revoke').classList.remove('danger-armed');
		$('#ai-revoke').textContent = 'Revoke all my AI codes';
	}
}

// The card's one message line: what went wrong, or what a revoke did. 'quiet'
// is for a copy that worked: its button shows it, and the line only tells
// screen readers.
function aiSay(text: string, kind: '' | 'err' | 'quiet' = ''): void {
	const line = $('#ai-status');
	const before = settings.offsetHeight;
	line.className = kind;
	line.textContent = text;
	// Placed again only when the card grew or shrank by a line: a needless
	// placement reads the cog mid-animation and nudges the card by a pixel.
	if (settingsOpen && settings.offsetHeight !== before) placeSettings();
}

// A copy button says "Copied" in place of its label for a moment.
const copiedTimers = new Map<HTMLElement, number>();
function showCopied(btn: HTMLElement, label: string): void {
	if (btn.dataset.rest === undefined) btn.dataset.rest = btn.textContent ?? '';
	clearTimeout(copiedTimers.get(btn));
	btn.textContent = label;
	btn.classList.add('done');
	copiedTimers.set(btn, window.setTimeout(() => restCopy(btn), 2400));
}
function restCopy(btn: HTMLElement): void {
	clearTimeout(copiedTimers.get(btn));
	copiedTimers.delete(btn);
	if (btn.dataset.rest !== undefined) btn.textContent = btn.dataset.rest;
	btn.classList.remove('done');
}

// Everything an AI assistant needs, in one paste.
function aiSetup(token: string, exp: number): string {
	const owner = me?.role === 'owner';
	return [
		`You can read and answer reviewer feedback left with Gribou (pen comments) on ${location.href.split('#')[0]}.`,
		'',
		`Token (secret, expires ${new Date(exp * 1000).toLocaleDateString()}): ${token}`,
		`API: ${ORIGIN}/api`,
		'Send on every request: Authorization: Bearer <token>, plus any User-Agent header.',
		'',
		`This page's comments: GET /api/rooms/${ROOM}/comments`,
		`Related rooms: GET /api/rooms/${ROOM}/family lists the family root and its child rooms with open counts. Other pages on the same site can belong to separate families.`,
		(owner
			? `For site-wide feedback, use GET /api/index. Filter rooms by the exact host ${location.host} (including the port) in pageUrl or the host portion of url. Read GET /api/rooms/<room>/comments for each matching room with comments. Recheck the index before reporting what's left. If any reads fail, report partial coverage.`
			: 'For feedback across the whole site, ask the owner to run a site-wide check. A single family can omit other pages.'),
		'Reply: POST /api/rooms/<room>/comments/<id>/replies  {"text": "..."}',
		'Mark done: POST /api/rooms/<room>/comments/<id>/resolve  {"resolved": true}',
		'Add a comment: POST /api/rooms/<room>/comments  {"text", "points": [[x,y],...], "pin": [x,y], "viewportW", "pageUrl", "visibility": "public" | "private"}',
		'Screenshot with the mark baked in: GET /api/rooms/<room>/shots/<id>.png?token=<token>',
		'',
		'A comment says how it was marked in "shape": pen (drawn), arrow (tail to tip), rect (a box around an area), pick (one element), ' +
			'move (an element dragged to where it should go), point (a spot on a video frame). ' +
			'A pick names the element in "el" {tag, cls, text} and anchor.id (the element\'s data-annotate-id, or a CSS path after "css:"). ' +
			'"styles" [{prop, from, to}] and "textEdit" {from, to} are changes the reviewer tried live on that element and wants made in the source. ' +
			'A comment with several marks, or with a move, lists them in "marks", each with its own shape, el, styles, textEdit or move. ' +
			'"move" {dx, dy} is a distance in page pixels: make it as a layout change in the source, not as a translate. ' +
			'When "afterShot" is true, GET /api/rooms/<room>/shots/<id>.after.png?token=<token> shows the page with the proposed changes applied. ' +
			'When "refShot" is true, GET /api/rooms/<room>/shots/<id>.ref.png?token=<token> is an image the reviewer attached as a reference for what they want.',
		'A comment with "media" {id, t, kind, src, title} is a note on a video at second t: points and pin are fractions (0..1) of the video frame, not page pixels. ' +
			'kind "stream" is Cloudflare Stream (id = video uid; the frame at t: <src>/thumbnails/thumbnail.jpg?time=<t>s), kind "file" a video file at src.',
		'',
		`Comments with "visibility": "private" are instructions from ${me?.name ?? 'me'} to you alone; nobody else sees them or your replies to them. ` +
			'Public comments come from everyone reviewing the page. For text highlights, textAnchor.selected is the exact text marked and textAnchor.sectionText the whole section. ' +
			(owner ? 'After a change, reply with what you did, then resolve the comment.' : 'After a change, reply with what you did; resolve your private comments (public ones are resolved by an owner).'),
	].join('\n');
}

async function copyText(text: string, btn: HTMLElement, label: string, said: string): Promise<void> {
	try {
		// The window that holds the button: a copy needs the focus to be there.
		await uiWin.navigator.clipboard.writeText(text);
		showCopied(btn, label);
		aiSay(said, 'quiet');
	} catch {
		aiCode.focus();
		aiCode.select();
		aiSay('Copy blocked: the code is selected, press Ctrl+C.', 'err');
	}
}

$('#b-cog').addEventListener('click', () => openSettings(!settingsOpen));
$('#set-close').addEventListener('click', () => openSettings(false));
$('#ai-gen').addEventListener('click', async () => {
	const gen = $('#ai-gen') as HTMLButtonElement;
	gen.disabled = true;
	aiSay('');
	try {
		const res = await api('/agent-token', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ days: Number(($('#ai-days') as HTMLSelectElement).value) }),
		});
		if (!res.ok) {
			aiSay(res.status === 403 ? 'Only people can create AI codes.' : 'Could not create a code. Try again.', 'err');
			return;
		}
		const { token: t, exp, name } = await res.json() as { token: string; exp: number; name: string };
		aiToken = { token: t, exp };
		aiCode.value = t;
		// A "Copied" still showing belongs to the code this one replaces.
		restCopy($('#ai-copy-code') as HTMLElement);
		restCopy($('#ai-copy-setup') as HTMLElement);
		$('#ai-name').textContent = name;
		$('#ai-exp').textContent = `Expires ${new Date(exp * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}. Shown once: copy it now.`;
		($('#ai-out') as HTMLElement).hidden = false;
		placeSettings();
	} finally {
		gen.disabled = false;
	}
});
$('#ai-copy-code').addEventListener('click', (e) => {
	if (aiToken) void copyText(aiToken.token, e.currentTarget as HTMLElement, 'Copied', 'Code copied.');
});
$('#ai-copy-setup').addEventListener('click', (e) => {
	if (aiToken) void copyText(aiSetup(aiToken.token, aiToken.exp), e.currentTarget as HTMLElement, 'Copied. Paste it to your AI.', 'Setup copied. Paste it to your AI.');
});
$('#ai-revoke').addEventListener('click', async () => {
	const btn = $('#ai-revoke');
	if (!revokeArmed) {
		revokeArmed = true;
		btn.classList.add('danger-armed');
		btn.textContent = 'Click again to revoke every code';
		return;
	}
	const res = await api('/agent-token/revoke', { method: 'POST' });
	revokeArmed = false;
	btn.classList.remove('danger-armed');
	btn.textContent = 'Revoke all my AI codes';
	if (res.ok) {
		aiToken = null;
		aiCode.value = '';
		($('#ai-out') as HTMLElement).hidden = true;
	}
	if (res.ok) aiSay('All your AI codes stopped working.');
	else aiSay('Could not revoke. Try again.', 'err');
});
// A press anywhere else closes the card (the cog toggles it itself). Two
// listeners: from the window, a press inside a closed shadow root (extension
// build) arrives retargeted to the host with the card hidden from its path, so
// the window only judges presses on the page and the root judges its own.
onWin('pointerdown', (e) => {
	if (settingsOpen && !e.composedPath().includes(host) && !e.composedPath().includes(uiHost)) openSettings(false);
}, true);
uiRoot.addEventListener('pointerdown', (e) => {
	if (!settingsOpen) return;
	const path = e.composedPath();
	if (!path.includes(settings) && !path.includes($('#b-cog'))) openSettings(false);
}, true);
onWin('resize', () => { if (settingsOpen) placeSettings(); });
// Width mode. Outside the frame the button raises the stage; on the framed
// copy it is lit, and asks the copy that owns the stage to take it down.
$('#b-width').addEventListener('click', () => {
	if (framed) uiWin.document.dispatchEvent(new Event(STAGE_EXIT));
	else stage.open();
});
$('#b-done').addEventListener('click', () => { showResolved = !showResolved; renderAll(); });
$('#b-list').addEventListener('click', () => { panelOpen = !panelOpen; renderAll(); });
$('#b-eye').addEventListener('click', () => {
	inkVisible = !inkVisible;
	if (!inkVisible && commenting) { commenting = false; hideHint(); cancelDraft(); }
	renderAll();
});
fab.addEventListener('mouseenter', () => {
	if (token) return;
	const note = $('#signin-note');
	const r = fab.getBoundingClientRect();
	if (r.left + r.width / 2 < uiW() / 2) {
		note.style.left = (r.right + 14) + 'px';
		note.style.right = 'auto';
	} else {
		note.style.right = (uiW() - r.left + 14) + 'px';
		note.style.left = 'auto';
	}
	note.style.top = (r.top + r.height / 2) + 'px';
	note.style.display = 'block';
});
fab.addEventListener('mouseleave', () => { $('#signin-note').style.display = 'none'; });

// Pointer capture can throw on an already-released (or synthetic) pointer;
// losing capture only degrades drag tracking, never the draft itself.
const capturePointer = (e: PointerEvent): void => {
	try { overlay.setPointerCapture(e.pointerId); } catch { /* keep going uncaptured */ }
};

overlay.addEventListener('pointerdown', (e) => {
	// Mid-snap the widget is transparent but still hit-tested: swallow the press
	// so it neither starts a stroke nor reaches the page.
	if (snapping) { e.preventDefault(); return; }
	// Interact: only the surface's own parts (a pin, the comment box) get a press.
	if (!commenting || tool === 'interact') return;
	if (e.button !== 0 && e.pointerType === 'mouse') return;
	hideHint();
	if ((e.target as HTMLElement).closest?.('.pin,#popover,.vbadge')) return;
	clearHover();
	// With the composer open, a new mark joins the comment being written.
	const adding = popover.classList.contains('open');
	// Move: press on an element, drag it where it should go.
	if (tool === 'move') {
		const el = movable(pageElementAt(e.clientX, e.clientY));
		if (!el) return;
		moveDrag = {
			el, at: pagePt(e), x: e.clientX, y: e.clientY, started: false, created: false,
			ready: true, d0: [0, 0], transition: null,
		};
		capturePointer(e);
		e.preventDefault();
		return;
	}
	// Arrow and Box: a straight drag, wherever it starts (often on text).
	if (tool === 'arrow' || tool === 'rect') {
		dragFrom = { at: pagePt(e), x: e.clientX, y: e.clientY, target: null, moved: false, caret: null };
		capturePointer(e);
		e.preventDefault();
		return;
	}
	// Over text, the pointer is a highlighter: a drag there selects from caret
	// to caret instead of drawing. One highlight per comment, and none between
	// the strokes of a Ctrl drawing.
	// Shift with the pen means a straight line, on text as anywhere else.
	const straight = tool === 'pen' && e.shiftKey;
	const caret = straight || pendingText || (pendingStrokes.length && !adding) ? null : caretAt(e.clientX, e.clientY);
	// Select: nothing is decided until the pointer moves or lifts. A click picks
	// the element, a drag from text highlights, a drag from anywhere else boxes.
	if (tool === 'select') {
		dragFrom = {
			at: pagePt(e), x: e.clientX, y: e.clientY,
			target: pageElementAt(e.clientX, e.clientY), moved: false, caret,
		};
		capturePointer(e);
		e.preventDefault();
		return;
	}
	if (caret) {
		selecting = { start: caret, end: caret };
		liveRects = [];
		capturePointer(e);
		e.preventDefault();
		return;
	}
	// Strokes in a row make one drawing; after any other mark they start a new one.
	if (pendingShape !== 'pen') freezeCurrent();
	if (!pendingStrokes.length) pendingAnchor = anchorAt(e.clientX, e.clientY);
	const lastStroke = pendingStrokes[pendingStrokes.length - 1];
	lineFrom = straight && lastStroke?.length ? lastStroke[lastStroke.length - 1] : null;
	drawing = true;
	currentPoints = [pagePt(e)];
	capturePointer(e);
	renderInk();
});
let hoverFrame = 0;
overlay.addEventListener('pointermove', (e) => {
	if (moveDrag) { dragMove(e); return; }
	if (dragFrom && !selecting) {
		if (!dragFrom.moved && Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y) < 4) return;
		dragFrom.moved = true;
		if (dragFrom.caret) {
			// The drag began on text: from here on it is a text selection.
			selecting = { start: dragFrom.caret, end: dragFrom.caret };
			liveRects = [];
			dragFrom = null;
		} else {
			const to: Pt = pagePt(e);
			liveShape = tool === 'arrow'
				? { strokes: arrowStrokes(dragFrom.at, to), shape: 'arrow' }
				: { strokes: [rectStroke(dragFrom.at, to)], shape: 'rect' };
			renderInk();
			return;
		}
	}
	if (selecting) {
		const caret = caretAt(e.clientX, e.clientY);
		if (caret) {
			selecting.end = caret;
			const range = selectionRange();
			liveRects = range ? rectsOfRange(range) : [];
			renderMarks();
		}
		return;
	}
	if (drawing) {
		// Shift holds the pen to a straight line from where the drag began.
		if (e.shiftKey) {
			const start = currentPoints[0];
			const at = pagePt(e);
			if (currentPoints.length === 1 && Math.hypot(at[0] - start[0], at[1] - start[1]) < 4) return;
			currentPoints = [start, at];
			renderInk();
			return;
		}
		const last = currentPoints[currentPoints.length - 1], at = pagePt(e);
		if (Math.hypot(at[0] - last[0], at[1] - last[1]) < 3) return;
		currentPoints.push(at);
		renderInk();
		return;
	}
	// The pen at rest: where it is, for the straight line Shift would draw.
	if (commenting && tool === 'pen' && e.pointerType !== 'touch') {
		penAt = (e.target as HTMLElement).closest?.('.pin,#popover,.vbadge') ? null : pagePt(e);
		shiftHeld = e.shiftKey;
		if (ghostLine || ghostFrom()) renderInk();
	}
	// Idle in comment mode (rAF-throttled hit test): a text cursor over text,
	// and in Select / Move the outline of what a click or drag would take. A
	// touch has no hover.
	if (!commenting || hoverFrame || dragFrom || e.pointerType === 'touch') return;
	const { clientX, clientY } = e;
	const onWidget = !!(e.target as HTMLElement).closest?.('.pin,#popover,.vbadge');
	hoverFrame = requestAnimationFrame(() => {
		hoverFrame = 0;
		const over = !onWidget && (tool === 'select' || tool === 'pen') && !pendingText && !!caretAt(clientX, clientY);
		if (over !== textHover) {
			textHover = over;
			overlay.classList.toggle('text-hover', textHover);
		}
		if (!onWidget && (tool === 'select' || tool === 'move') && commenting) hoverAt(clientX, clientY);
		else clearHover();
	});
});
overlay.addEventListener('pointerleave', () => {
	if (!dragFrom && !moveDrag) clearHover();
	penAt = null;
	if (ghostLine) renderInk();
});
// Shift pressed or let go while the pen rests on the page. Shift pressed in a
// text box is a capital letter, not a line.
const onShiftKey = (e: KeyboardEvent): void => {
	if (e.key !== 'Shift' || !commenting) return;
	shiftHeld = e.type === 'keydown' && !typesText(keyEl(e));
	if (ghostLine !== !!ghostFrom()) renderInk();
};
onWin('keydown', onShiftKey, true);
onWin('keyup', onShiftKey, true);
overlay.addEventListener('pointerup', (e) => {
	if (moveDrag) { endMove(); return; }
	if (selecting) { dragFrom = null; captureSelection(); return; }
	if (dragFrom) {
		const from = dragFrom;
		const shape = liveShape;
		dragFrom = null;
		liveShape = null;
		const box = shape ? bounds(shape.strokes) : null;
		const span = box ? Math.hypot(box.x1 - box.x0, box.y1 - box.y0) : 0;
		if (from.moved && shape && box && span >= 14) {
			// An arrow hangs on what its tip points at, a box on what it encloses.
			const tip = shape.shape === 'arrow' ? shape.strokes[0][1] : [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
			freezeCurrent();
			pendingStrokes = shape.strokes;
			pendingShape = shape.shape;
			pendingAnchor = anchorAt(tip[0] - ox(), tip[1] - oy());
			textNewest = false;
			markAdded(shape.shape === 'arrow' ? [shape.strokes[0][0][0], box.y1] : [box.x1, box.y1]);
			return;
		}
		renderInk();
		// A click. Arrow and Box have none; Select takes the element under it, or
		// opens the video it is (unless a comment is being written).
		if (tool !== 'select') return;
		const video = hasDraft() ? null : videoAt(from.target);
		if (video) { openVideo(video.ref, { pageVideo: video }); return; }
		const el = pickable(from.target);
		if (el) pickElement(el);
		return;
	}
	if (!drawing) return;
	drawing = false;
	const from = lineFrom;
	lineFrom = null;
	const here = currentPoints[0];
	if (from && currentPoints.length === 1 && Math.hypot(here[0] - from[0], here[1] - from[1]) >= 3) {
		// Shift+click: straight from the end of the last stroke to here. A lone
		// click before it becomes the line's first end.
		const prev = pendingStrokes[pendingStrokes.length - 1];
		if (prev.length === 1) pendingStrokes[pendingStrokes.length - 1] = [from, here];
		else pendingStrokes.push([from, here]);
	} else pendingStrokes.push(currentPoints.slice());
	pendingShape = 'pen';
	const end = currentPoints[currentPoints.length - 1];
	currentPoints = [];
	textNewest = false;
	// Ctrl (or Cmd) held: keep collecting strokes — arrows, boxes, anything
	// multi-stroke. The popover opens when the modifier is released.
	if ((e.ctrlKey || e.metaKey) && !popover.classList.contains('open')) { saveDraftNow(); histPush(); renderInk(); return; }
	markAdded(end);
});
overlay.addEventListener('pointercancel', () => {
	if (moveDrag) { endMove(); return; }
	if (!dragFrom) return;
	dragFrom = null;
	liveShape = null;
	renderInk();
});

// A mark just went into the draft. The first one snaps the view and opens the
// composer beside it; later ones join the open composer, which stays where the
// reviewer is typing unless it now covers the new mark.
function markAdded(end: Pt, snap = true): void {
	saveDraftNow();
	histPush();
	renderInk();
	renderMarks();
	if (!popover.classList.contains('open')) {
		if (snap) void snapThenOpen(end);
		else openPopoverAt(end);
		return;
	}
	syncComposer();
	const mark = newestBounds();
	const r = popover.getBoundingClientRect();
	const px0 = r.left + ox(), py0 = r.top + oy();
	if (mark && mark.x0 < px0 + r.width && mark.x1 > px0 && mark.y0 < py0 + r.height && mark.y1 > py0) {
		popAt = end;
		placePopover();
	}
	input.focus({ preventScroll: true });
}

// A mark of the draft goes (its chip's ×): what it tried on the page goes back.
// The newest left becomes the current one; nothing left is no draft at all.
function removeMark(i: number): void {
	const marks = allMarks();
	if (i < 0) {
		pendingText = null;
		textNewest = false;
	} else if (i < doneMarks.length) {
		doneMarks.splice(i, 1)[0]?.tweaks?.revert();
	} else if (marks[i]) {
		tweaks?.revert();
		setCurrent(doneMarks.pop() ?? null);
	}
	if (!hasDraft()) { cancelDraft(); return; }
	if (!pendingStrokes.length) textNewest = true;
	saveDraftNow();
	histPush();
	syncComposer();
	renderInk();
	renderMarks();
	placePopover();
	input.focus({ preventScroll: true });
}

// An earlier mark becomes the newest again: its element's change panel is the
// one the sliders open.
function focusMark(i: number): void {
	const m = doneMarks[i];
	if (!m) return;
	doneMarks.splice(i, 1);
	freezeCurrent();
	setCurrent(m);
	textNewest = false;
	saveDraftNow();
	syncComposer();
	renderInk();
}

// A click in Select: the comment is about this element. Its outline is the
// mark, and the composer offers to try a change on it. An element already in
// the comment is not marked twice: it becomes the newest mark again.
function pickElement(el: HTMLElement): void {
	const known = doneMarks.findIndex((m) => m.target === el);
	if (known >= 0) { focusMark(known); input.focus({ preventScroll: true }); return; }
	if (pickTarget === el) { input.focus({ preventScroll: true }); return; }
	const box = outlineOf(el);
	if (!box) return;
	freezeCurrent();
	pendingStrokes = [box];
	pendingShape = 'pick';
	pendingAnchor = exactAnchor(el) ?? anchorFromElement(el) ?? syntheticAnchor(el);
	pendingEl = elementInfo(el);
	pickTarget = el;
	textNewest = false;
	markAdded([box[0][0] + 150, box[2][1]]);
}

// ---------- Move tool ----------
// What a drag in Move carries: the element Select would pick, or the nearest
// box above it that takes a translate (a plain inline box takes none).
const ATOMIC = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'svg', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'OBJECT', 'EMBED', 'PICTURE']);
function movable(target: Element | null): HTMLElement | null {
	let el = pickable(target);
	for (let depth = 0; el && depth < 12; depth++) {
		const d = getComputedStyle(el).display;
		if (d !== 'contents' && !(d === 'inline' && !ATOMIC.has(el.tagName))) return blockOf(el);
		el = pickable(el.parentElement);
	}
	return null;
}

// A press on a card's text moves the card: a bare text block (no background,
// border or shadow of its own) hands the move to its container, unless that
// container is a big part of the page (moving a whole section by its heading
// is rarely the intent). A pill or button with its own box stays itself.
const TEXT_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SPAN', 'A', 'STRONG', 'EM', 'B', 'I', 'SMALL', 'LABEL', 'CODE', 'TIME', 'MARK', 'SUP', 'SUB']);
function ownBox(el: HTMLElement): boolean {
	const cs = getComputedStyle(el);
	return !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor) || cs.backgroundImage !== 'none' ||
		cs.boxShadow !== 'none' || (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') ||
		(parseFloat(cs.borderLeftWidth) > 0 && cs.borderLeftStyle !== 'none');
}
function blockOf(el: HTMLElement): HTMLElement {
	const most = innerWidth * innerHeight * 0.25;
	for (let depth = 0; depth < 4 && TEXT_TAGS.has(el.tagName) && !ownBox(el); depth++) {
		const up = pickable(el.parentElement);
		if (!up) break;
		const r = up.getBoundingClientRect();
		if (r.width * r.height > most) break;
		el = up;
	}
	return el;
}

// "12px 4px" → [12, 4]; none, or units other than px, count as 0.
function parseTranslate(value: string): Pt {
	const [x, y] = (value || 'none').trim().split(/\s+/).map((v) => (/^-?[\d.]+px$/.test(v) ? parseFloat(v) : 0));
	return [x || 0, y || 0];
}

// The move as a translate on the element, on top of any it had of its own.
function applyMove(): void {
	if (!tweaks || !pendingMove) return;
	const [bx, by] = pendingMove.base, [dx, dy] = pendingMove.d;
	tweaks.style('translate', Math.round(dx) || Math.round(dy) ? `${Math.round(bx + dx)}px ${Math.round(by + dy)}px` : null);
}

// The drag passed its dead zone: the element becomes the newest mark (a new
// one, or the mark it already is), with a tweak session holding the translate.
function beginMove(m: NonNullable<typeof moveDrag>): void {
	m.started = true;
	overlay.classList.add('moving');
	clearHover();
	const first = !hasDraft();
	const known = doneMarks.findIndex((x) => x.target === m.el);
	if (known >= 0) focusMark(known);
	else if (pickTarget !== m.el) {
		const box = outlineOf(m.el);
		freezeCurrent();
		pendingAnchor = exactAnchor(m.el) ?? anchorFromElement(m.el) ?? syntheticAnchor(m.el);
		pendingEl = elementInfo(m.el);
		pickTarget = m.el;
		pendingStrokes = box ? [box] : [[[m.at[0], m.at[1]]]];
		m.created = true;
	}
	pendingShape = 'move';
	textNewest = false;
	if (!pendingMove) {
		pendingMove = {
			origin: pageBox(m.el) ?? { x0: m.at[0], y0: m.at[1], x1: m.at[0] + 1, y1: m.at[1] + 1 },
			base: parseTranslate(getComputedStyle(m.el).translate),
			d: [0, 0],
		};
	}
	if (!tweaks) {
		tweaks = openTweaks(m.el, onTweak, pendingChanges ?? undefined);
		tweaks.el.hidden = true;
		pendingChanges = null;
	}
	m.d0 = [pendingMove.d[0], pendingMove.d[1]];
	// The element follows the pointer with no easing of its own.
	m.transition = [m.el.style.getPropertyValue('transition'), m.el.style.getPropertyPriority('transition')];
	m.el.style.setProperty('transition', 'none', 'important');
	// The first mark of a comment: the "before" shot is the page before anything
	// moves, so the element waits for it.
	if (first && !pendingShot && !captureDeferred && (extCapture || (tabVideo && tabStream?.active))) {
		m.ready = false;
		const seq = draftSeq;
		void snapView().then((shot) => {
			if (seq === draftSeq) pendingShot = shot;
			m.ready = true;
			if (seq === draftSeq && pickTarget === m.el) { applyMove(); renderInk(); }
		});
	}
	syncComposer();
}

function dragMove(e: PointerEvent): void {
	const m = moveDrag;
	if (!m) return;
	if (!m.started) {
		if (Math.hypot(e.clientX - m.x, e.clientY - m.y) < 4) return;
		beginMove(m);
	}
	if (!pendingMove || pickTarget !== m.el) return;
	const at = pagePt(e);
	pendingMove.d = [m.d0[0] + at[0] - m.at[0], m.d0[1] + at[1] - m.at[1]];
	if (m.ready) applyMove();
	renderInk();
}

function endMove(): void {
	const m = moveDrag;
	moveDrag = null;
	overlay.classList.remove('moving');
	if (!m?.started) return;
	const [t, p] = m.transition ?? ['', ''];
	if (t) m.el.style.setProperty('transition', t, p); else m.el.style.removeProperty('transition');
	if (pickTarget !== m.el || !pendingMove) return;
	// Dropped where it started: a new mark is no mark; an existing one is a pick again.
	if (Math.round(pendingMove.d[0]) === 0 && Math.round(pendingMove.d[1]) === 0) {
		if (m.created) {
			tweaks?.revert();
			setCurrent(doneMarks.pop() ?? null);
			if (!hasDraft()) { cancelDraft(); return; }
		} else {
			pendingShape = 'pick';
			pendingMove = undefined;
		}
		saveDraftNow();
		histPush();
		syncComposer();
		renderInk();
		return;
	}
	const box = bounds(draftStrokes());
	markAdded(box ? [box.x1, box.y1] : m.at, false);
}

// ---------- composer: marks, picked element, tweaks, dictation ----------
let marksSig = '';
function syncComposer(): void {
	const marks = allMarks();
	const total = marks.length + (pendingText ? 1 : 0);
	// One mark on an element: its chip, as always. Several: one chip per mark,
	// each with its ×, the newest lit (its element is the one the sliders change).
	const one = total === 1 && (pendingShape === 'pick' || pendingShape === 'move') && !!pendingEl;
	pickChip.hidden = !one;
	if (one && pendingEl) {
		(pickChip.firstElementChild as HTMLElement).textContent = pendingShape === 'move' ? `Move ${elementName(pendingEl)}` : elementName(pendingEl);
		(pickChip.lastElementChild as HTMLElement).textContent = pendingShape === 'move' && pendingMove
			? moveWords(pendingMove.d[0], pendingMove.d[1]) : pendingEl.text ?? '';
	}
	const chips = total < 2 ? [] : [
		...(pendingText ? [{ i: -1, cls: textNewest ? ' on' : '', icon: ICON.text, label: `“${esc(pendingText.anchor.selected.slice(0, 40))}”` }] : []),
		...marks.map((m, i) => ({
			i, cls: (m.target ? ' el' : '') + (i === marks.length - 1 && !textNewest ? ' on' : ''), icon: markIcon(m.shape),
			label: markLabel(m.shape, m.el) + (m.shape === 'move' && m.move ? ` · ${esc(moveWords(m.move.d[0], m.move.d[1]))}` : ''),
		})),
	];
	const sig = JSON.stringify(chips);
	if (sig !== marksSig) {
		marksSig = sig;
		marksRow.innerHTML = chips.map((c) =>
			`<span class="mk-chip${c.cls}" role="listitem" data-mark="${c.i}"${c.cls.includes('el') ? ' tabindex="0" title="Change this element"' : ''}>${c.icon}<span class="mk-lbl">${c.label}</span>` +
			`<button type="button" class="mk-x" data-drop="${c.i}" aria-label="Remove this mark" title="Remove this mark">${ICON.x}</button></span>`).join('');
	}
	marksRow.hidden = !chips.length;
	tweakBtn.hidden = !((pendingShape === 'pick' || pendingShape === 'move') && pickTarget?.isConnected);
	// The translate a move holds is the move itself, not a tried change.
	const n = tweaks ? tweaks.changes().styles.filter((s) => !(pendingShape === 'move' && s.prop === 'translate')).length + (tweaks.changes().textEdit ? 1 : 0)
		: pendingChanges?.styles.length ?? 0;
	(tweakBtn.querySelector('i') as HTMLElement).textContent = n ? String(n) : '';
	const open = !!tweaks && !tweaks.el.hidden && tweaks.el.parentNode === twMount;
	tweakBtn.classList.toggle('on', open);
	tweakBtn.setAttribute('aria-expanded', String(open));
}
marksRow.addEventListener('click', (e) => {
	const t = e.target as HTMLElement;
	const drop = t.closest<HTMLElement>('[data-drop]');
	if (drop) { removeMark(Number(drop.dataset.drop)); return; }
	const chip = t.closest<HTMLElement>('.mk-chip.el');
	const i = Number(chip?.dataset.mark);
	if (chip && i >= 0 && i < doneMarks.length) { focusMark(i); input.focus({ preventScroll: true }); }
});
marksRow.addEventListener('keydown', (e) => {
	const chip = (e.target as HTMLElement).closest?.<HTMLElement>('.mk-chip.el');
	if (!chip || (e.key !== 'Enter' && e.key !== ' ')) return;
	e.preventDefault();
	chip.click();
});

// The newest mark's box: where the composer stands.
function newestBounds(): ReturnType<typeof bounds> {
	return pendingText && (textNewest || !pendingStrokes.length) ? bounds(pendingText.strokes) : bounds(draftStrokes());
}

// Where the composer goes: next to the mark and off it, so what the comment is
// about (and a change being tried on it) stays in view. Under the mark first;
// then beside it, which is where a composer made tall by the tweak panel lands;
// a text selection takes the line above before the sides, which would cover
// the rest of its sentence. A mark with no room around it gets the composer
// inside the viewport, under the last point.
let popAt: Pt | null = null;
// Where the reviewer dragged the composer (page px, its top-left corner). It
// then stays there until this comment is posted or dropped.
let popManual: Pt | null = null;
// The space the composer is placed in: the page; in width mode, the window
// around the frame, where it is pinned to the screen.
const popSpace = (): { sx: number; sy: number; vw: number; vh: number } => (framed
	? { sx: 0, sy: 0, vw: uiWin.document.documentElement.clientWidth || uiW(), vh: uiH() }
	: { sx: ox(), sy: oy(), vw: document.documentElement.clientWidth, vh: innerHeight });
// Width mode: the composer stands beside the page, level with its mark, past
// the button stack when that stands against the page. A gutter too narrow for
// it leaves it at the window's right edge, over the page, to be dragged.
function dockPopover(): void {
	if (!popAt || !stageFrame) return;
	const { vw, vh } = popSpace();
	const w = popover.offsetWidth, h = popover.offsetHeight;
	const bar = toolsEl.classList.contains('on') ? toolsEl.getBoundingClientRect() : null;
	const strip = bar && !toolsPos ? vh - bar.top + 8 : 12;
	const x1 = Math.max(8, vw - 8 - w), y1 = Math.max(8, vh - strip - h);
	const clampX = (x: number): number => Math.min(Math.max(8, x), x1);
	const clampY = (y: number): number => Math.min(Math.max(8, y), y1);
	let left: number, top: number;
	if (popManual) {
		left = clampX(popManual[0]);
		top = Math.min(Math.max(8, popManual[1]), Math.max(8, vh - 8 - h));
	} else {
		const f = stageFrame.getBoundingClientRect();
		const { x0 } = stageGutter();
		const b = fab.getBoundingClientRect();
		left = clampX(b.left < x0 + FAB_SIZE && b.right > x0 - 8 ? b.right + 14 : x0);
		const mark = newestBounds();
		top = clampY(f.top + (mark ? mark.y0 : popAt[1]) - oy());
		if (bar && toolsPos && left < bar.right + 8 && left + w > bar.left - 8 && top < bar.bottom + 8 && top + h > bar.top - 8) {
			const over = bar.top - 8 - h;
			top = over >= 8 ? over : clampY(bar.bottom + 8);
		}
	}
	popover.style.left = Math.round(left) + 'px';
	popover.style.top = Math.round(top) + 'px';
}
function placePopover(): void {
	if (!popAt) return;
	if (framed) { dockPopover(); return; }
	const w = popover.offsetWidth, h = popover.offsetHeight, gap = 12;
	// The tool bar keeps its strip along the bottom of the screen; dragged
	// elsewhere, it is a box the composer stays off.
	const bar = toolsEl.classList.contains('on') ? toolsEl.getBoundingClientRect() : null;
	const strip = bar && !toolsPos ? innerHeight - bar.top + 8 : 12;
	const x0 = ox() + 8, x1 = Math.max(x0, ox() + document.documentElement.clientWidth - 8 - w);
	const y0 = oy() + 8, y1 = Math.max(y0, oy() + innerHeight - strip - h);
	const clampX = (x: number): number => Math.min(Math.max(x0, x), x1);
	const clampY = (y: number): number => Math.min(Math.max(y0, y), y1);
	if (popManual) {
		// Still in view: a composer that grew (a change being tried, a recording)
		// is pulled back up into the screen. Scrolled away: left where it was put.
		const inView = popManual[1] >= oy() && popManual[1] <= oy() + innerHeight;
		popover.style.left = clampX(popManual[0]) + 'px';
		popover.style.top = (inView ? clampY(popManual[1]) : popManual[1]) + 'px';
		return;
	}
	const onBar = (x: number, y: number): boolean => !!bar && !!toolsPos
		&& x < bar.right + ox() + 8 && x + w > bar.left + ox() - 8
		&& y < bar.bottom + oy() + 8 && y + h > bar.top + oy() - 8;
	let left = clampX(popAt[0] - w / 2), top = clampY(popAt[1] + 16);
	const textMark = !!pendingText && (textNewest || !pendingStrokes.length);
	const mark = newestBounds();
	if (mark) {
		const below: Pt = [left, mark.y1 + gap], above: Pt = [left, mark.y0 - gap - h];
		const right: Pt = [mark.x1 + gap, clampY(mark.y0)], leftOf: Pt = [mark.x0 - gap - w, clampY(mark.y0)];
		const spot = (textMark ? [below, above, right, leftOf] : [below, right, leftOf, above])
			.find(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && !onBar(x, y));
		if (spot) [left, top] = spot;
	}
	if (bar && onBar(left, top)) {
		// No free spot by the mark: over the bar if there is room, else under it.
		const over = bar.top + oy() - 8 - h;
		top = over >= y0 ? over : clampY(bar.bottom + oy() + 8);
	}
	popover.style.left = left + 'px';
	popover.style.top = top + 'px';
}

// The composer drags by its handle and by any bare part of it (not its fields
// and buttons), off whatever it covers. A double-click sends it back to its
// place by the mark.
let popDrag: { px: number; py: number; x: number; y: number; moved: boolean } | null = null;
let popDropAt = 0;
const bareComposer = (t: EventTarget | null): boolean =>
	!(t as HTMLElement | null)?.closest?.('button,textarea,input,select,a,label,[contenteditable],.mk-chip,.tw');
// A press on a bare part keeps the caret in the comment box, and selects no text.
popover.addEventListener('mousedown', (e) => { if (bareComposer(e.target)) e.preventDefault(); });
popover.addEventListener('pointerdown', (e) => {
	if (e.button !== 0 || !popAt || !bareComposer(e.target)) return;
	// Pinned to the screen (width mode), its place is read off the screen.
	const at = framed ? popover.getBoundingClientRect() : null;
	popDrag = { px: e.clientX, py: e.clientY, x: at ? at.left : popover.offsetLeft, y: at ? at.top : popover.offsetTop, moved: false };
	popover.setPointerCapture(e.pointerId);
});
popover.addEventListener('pointermove', (e) => {
	if (!popDrag) return;
	const dx = e.clientX - popDrag.px, dy = e.clientY - popDrag.py;
	if (!popDrag.moved) {
		if (Math.hypot(dx, dy) < 4) return;
		popDrag.moved = true;
		popover.classList.add('dragging');
	}
	// It cannot be dropped outside the screen.
	const w = popover.offsetWidth, h = popover.offsetHeight;
	const s = popSpace();
	const x0 = s.sx + 8, y0 = s.sy + 8;
	popManual = [
		Math.min(Math.max(x0, popDrag.x + dx), Math.max(x0, s.sx + s.vw - 8 - w)),
		Math.min(Math.max(y0, popDrag.y + dy), Math.max(y0, s.sy + s.vh - 8 - h)),
	];
	popover.style.left = popManual[0] + 'px';
	popover.style.top = popManual[1] + 'px';
});
function endPopDrag(): void {
	if (!popDrag) return;
	if (popDrag.moved) popDropAt = performance.now();
	popover.classList.remove('dragging');
	popDrag = null;
}
popover.addEventListener('pointerup', endPopDrag);
popover.addEventListener('pointercancel', endPopDrag);
popover.addEventListener('dblclick', (e) => {
	if (!popManual || !bareComposer(e.target) || performance.now() - popDropAt < 500) return;
	popManual = null;
	placePopover();
});

function onTweak(): void {
	// A slider dragged or a value typed is one step, not one per event.
	if (pickTarget) histPush('tweak:' + histId(pickTarget));
	syncComposer();
	scheduleDraftSave();
	// The element may have changed size under the composer.
	renderInk();
	placePopover();
}
function openTweakPanel(): void {
	if (!pickTarget?.isConnected) return;
	if (!tweaks) {
		tweaks = openTweaks(pickTarget, onTweak, pendingChanges ?? undefined);
		pendingChanges = null;
	}
	// A session made by a move or a restore has its panel unmounted: show it.
	if (tweaks.el.parentNode !== twMount) {
		twMount.replaceChildren(tweaks.el);
		tweaks.el.hidden = false;
	} else tweaks.el.hidden = !tweaks.el.hidden;
	syncComposer();
	renderInk();
	placePopover();
}
tweakBtn.addEventListener('click', openTweakPanel);

async function transcribe(clip: Blob): Promise<string | null> {
	let res: Response;
	try {
		res = await api('/transcribe', { method: 'POST', headers: { 'Content-Type': clip.type || 'audio/webm' }, body: clip });
	} catch { return null; }
	// A server without Workers AI (local mode, for one) says so with 501.
	if (res.status === 501) throw DICTATION_OFF;
	if (!res.ok) return null;
	try {
		const { text } = await res.json() as { text?: string };
		return typeof text === 'string' ? text.trim() : null;
	} catch { return null; }
}
const dict = createDictation({
	transcribe,
	onText: (text) => {
		input.value = (input.value.trim() ? input.value.replace(/\s*$/, ' ') : '') + text;
		histPush();
		scheduleDraftSave();
		input.focus();
	},
	onChange: () => {
		popover.classList.toggle('dictating', !dict.el.hidden);
		placePopover();
	},
});
input.after(dict.el);
$('#pop-mic').addEventListener('click', () => void dict.start());

function openPopoverAt(end: Pt): void {
	popAt = end;
	popManual = null;
	clearHover();
	input.value = '';
	popover.classList.add('open');
	syncComposer();
	placePopover();
	input.focus({ preventScroll: true });
	renderInk();
	// Once per page: the tool bar still works while the composer is open.
	if (!addHintShown && commenting) {
		addHintShown = true;
		showHint(ADD_HINT);
	}
}

// Snaps the reviewer's view (when tab capture is live) before the comment box
// opens, so the box never lands in the shot.
async function snapThenOpen(end: Pt): Promise<void> {
	// The screen is held: the picture it was marked on is the comment's own.
	if (still) { pendingShot = still.shot; openPopoverAt(end); return; }
	const seq = draftSeq;
	// Pen mode came back from storage without a click: the press that started
	// this draft is the gesture getDisplayMedia needs, so the share prompt (if
	// any) shows now rather than on page load. Retried on the next draft unless
	// declined or unavailable.
	if (captureDeferred) {
		await startTabCapture();
		captureDeferred = !tabStream && !extCapture && canCaptureTab() && !captureDeclined();
		if (seq !== draftSeq) return;
	}
	const shot = await snapView();
	if (seq !== draftSeq) return;
	pendingShot = shot;
	openPopoverAt(end);
}

function openDraftPopover(): void {
	const last = pendingStrokes[pendingStrokes.length - 1];
	if (!last) return;
	void snapThenOpen(last[last.length - 1]);
}

// Everything a draft holds beyond its strokes: the marks' elements, the changes
// tried on them (taken back off the page, newest first), a recording under way.
function dropDraftExtras(revert = true): void {
	if (revert) {
		tweaks?.revert();
		for (const m of doneMarks.slice().reverse()) m.tweaks?.revert();
	}
	tweaks = null;
	doneMarks = [];
	twMount.replaceChildren();
	pendingChanges = null;
	pendingShape = undefined;
	pendingEl = undefined;
	pendingMove = undefined;
	pickTarget = null;
	textNewest = false;
	dragFrom = null;
	liveShape = null;
	moveDrag = null;
	overlay.classList.remove('moving');
	popAt = null;
	popManual = null;
	dict.cancel();
	popover.classList.remove('dictating');
}

onWin('keyup', (e) => {
	if (e.key !== 'Control' && e.key !== 'Meta') return;
	if (commenting && !drawing && !snapping && pendingStrokes.length && !popover.classList.contains('open')) openDraftPopover();
});

// discard = the reviewer threw the draft away (Esc, Cancel, pen off, stack
// closed): its stored copy goes too. discard=false only takes it off the page
// (SPA navigation, sign-out, extension off) after saving its latest text.
function cancelDraft(discard = true): void {
	// Thrown away by hand with comment mode still on (Esc, Cancel, the last
	// mark's ×): a step like any other, so an undo brings the draft back. Any
	// other way out (pen off, another page, sign-out) ends the history with it.
	const step = discard && commenting && hasDraft();
	if (step && !histBusy) histLeave();
	if (discard) { if (draftKey) store.remove(DRAFT_PREFIX + draftKey); }
	else saveDraftNow();
	clearTimeout(draftTimer);
	pendingRestore = null;
	draftUrl = '';
	draftKey = null;
	draftViewportW = undefined;
	popover.classList.remove('open');
	draftSeq++;
	pendingShot = null;
	pendingStrokes = [];
	pendingAnchor = undefined;
	pendingText = null;
	selecting = null;
	liveRects = [];
	currentPoints = [];
	drawing = false;
	dropDraftExtras();
	syncComposer();
	renderInk();
	renderMarks();
	if (step) histPush();
	else if (!discard || !commenting) histReset();
	// A pointer held for this draft alone (C) goes back to the page; a held
	// screen stays until it is let go.
	if (!still && pointerHold?.draft) releasePointer();
}

const changedOf = (c: Changes | null | undefined): c is Changes => !!c && (c.styles.length > 0 || !!c.textEdit);

// ---------- undo / redo ----------
const histIds = new WeakMap<Element, number>();
let histIdSeq = 0;
function histId(el: Element): number {
	let id = histIds.get(el);
	if (!id) histIds.set(el, id = ++histIdSeq);
	return id;
}

// The draft as it stands: every mark with its element and what is tried on it.
function histState(): HistState {
	const marks: HistMark[] = allMarks().map((m) => {
		const c = m.tweaks?.changes() ?? m.changes;
		return {
			shape: m.shape, strokes: liveStrokes(m).slice(), anchor: m.anchor, el: m.el, target: m.target,
			changes: changedOf(c) ? { styles: c.styles.map((s) => ({ ...s })), textEdit: c.textEdit && { ...c.textEdit } } : null,
			move: m.move && { origin: { ...m.move.origin }, base: [m.move.base[0], m.move.base[1]] as Pt, d: [m.move.d[0], m.move.d[1]] as Pt },
		};
	});
	const open = popover.classList.contains('open');
	// The same marks in another order are the same draft: which one is current is no step.
	const sig = marks.length || pendingText
		? JSON.stringify([marks.map((m) => JSON.stringify([
			m.shape, m.target ? histId(m.target) : m.strokes, m.changes,
			m.move ? [Math.round(m.move.d[0]), Math.round(m.move.d[1])] : 0,
		])).sort(), pendingText?.anchor ?? 0])
		: '';
	return {
		marks, text: pendingText, textNewest, body: open ? input.value : '', sig,
		popAt: open ? popAt : null, shots: histShots, viewportW: draftViewportW,
	};
}

// What the comment box holds as a state is left comes back with that state.
function histLeave(): void {
	const s = draftHist.at();
	if (!s.sig) return;
	if (popAt && popover.classList.contains('open')) s.popAt = popAt;
	if (pendingShot) s.shots.shot = pendingShot;
}

// A step was just taken on the draft. With fold, steps of that kind in quick
// succession stay one.
function histPush(fold?: string): void {
	if (histBusy) return;
	const was = draftHist.at();
	// A new draft: the one before it lets its view shot go (one shot is megabytes).
	if (!was.sig && hasDraft()) {
		histShots.shot = null;
		histShots = { shot: pendingShot };
	} else histLeave();
	draftHist.push(histState(), fold);
}

// Typing in the comment box: the marks are the current state's own.
function histTyped(): void {
	if (histBusy || !hasDraft()) return;
	const s = draftHist.at();
	if (s.sig) draftHist.push({ ...s, body: input.value, popAt: popAt ?? s.popAt }, 'text');
	else histPush('text');
}

// Nothing to go back to: the draft as it stands is where the history starts.
function histReset(): void {
	if (histBusy) return;
	histShots.shot = null;
	histShots = { shot: pendingShot };
	draftHist.reset(histState());
}

function histStep(dir: -1 | 1): void {
	if (histBusy) return;
	histLeave();
	const to = draftHist.step(dir);
	if (!to) return;
	histBusy = true;
	try { histShow(to); } finally { histBusy = false; }
}

// Puts a state of the history on the page: its marks, what they try on their
// elements, its text in the comment box.
function histShow(s: HistState): void {
	const wasOpen = popover.classList.contains('open');
	// Pen strokes still being collected with Ctrl held: the comment box waits
	// for the key's release, as it does after a stroke.
	const collecting = hasDraft() && !wasOpen;
	const panelOn = tweaks && !tweaks.el.hidden && tweaks.el.parentNode === twMount ? pickTarget : null;
	if (!s.sig) { cancelDraft(); return; }
	const live = allMarks();
	// A session whose element and changes are the state's own stays on the page
	// untouched (an element this step does not concern never flickers); any
	// other comes off, newest first, before the state's own go on.
	const keep = new Map<HistMark, TweakSession>();
	for (const m of s.marks) {
		if (!m.changes || !m.target?.isConnected) continue;
		const session = live.find((x) => x.target === m.target)?.tweaks;
		if (session && JSON.stringify(session.changes()) === JSON.stringify(m.changes)) keep.set(m, session);
	}
	const kept = new Set(keep.values());
	for (const x of live.reverse()) if (x.tweaks && !kept.has(x.tweaks)) x.tweaks.revert();
	const marks: DraftMark[] = s.marks.map((m) => {
		// An element that left the page keeps its outline, as a restored draft does.
		const target = m.target?.isConnected ? m.target : null;
		let session = keep.get(m) ?? null;
		if (!session && target && m.changes) {
			session = openTweaks(target, onTweak, m.changes);
			session.el.hidden = true;
		}
		return {
			shape: m.shape, strokes: m.strokes.slice(), anchor: m.anchor, el: m.el, target, tweaks: session, changes: null,
			move: m.move && target
				? { origin: { ...m.move.origin }, base: [m.move.base[0], m.move.base[1]] as Pt, d: [m.move.d[0], m.move.d[1]] as Pt }
				: undefined,
		};
	});
	pendingText = s.text;
	doneMarks = marks.slice(0, -1);
	setCurrent(marks[marks.length - 1] ?? null);
	textNewest = !!s.text && (s.textNewest || !marks.length);
	draftViewportW = s.viewportW;
	histShots = s.shots;
	pendingShot = pendingShot ?? s.shots.shot;
	if (wasOpen) {
		if (s.popAt) popAt = s.popAt;
	} else if (!collecting) {
		// The draft is back from nothing: its comment box opens where it stood.
		const at = newestBounds();
		openPopoverAt(s.popAt ?? (at ? [at.x1, at.y1] : [ox() + innerWidth / 2, oy() + innerHeight / 2]));
	}
	const open = popover.classList.contains('open');
	if (open) putText(input, s.body);
	saveDraftNow();
	syncComposer();
	renderInk();
	renderMarks();
	// The change panel stays open on the element it was open on.
	if (open && panelOn && panelOn === pickTarget) openTweakPanel();
	placePopover();
	if (open) input.focus({ preventScroll: true });
}

// A change can stand as the whole comment: its summary is then the text.
function markSummary(m: DraftMark, c: Changes | null): string {
	const parts: string[] = [];
	if (m.shape === 'move' && m.move && (Math.round(m.move.d[0]) || Math.round(m.move.d[1]))) {
		parts.push(`Move ${m.el ? elementName(m.el) : 'element'} ${moveWords(m.move.d[0], m.move.d[1])}`);
	}
	const rest = c ? { styles: c.styles.filter((s) => !(m.shape === 'move' && s.prop === 'translate')), textEdit: c.textEdit } : null;
	if (changedOf(rest)) parts.push(changeSummary(rest));
	return parts.join('; ');
}

// What sits under the middle of a moved element, itself and its own boxes aside.
function landedOn(el: HTMLElement): ElementInfo | undefined {
	const r = el.getBoundingClientRect();
	const x = r.left + r.width / 2, y = r.top + r.height / 2;
	if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return undefined;
	const prior = overlay.style.pointerEvents;
	overlay.style.pointerEvents = 'none';
	const stack = document.elementsFromPoint(x, y);
	overlay.style.pointerEvents = prior;
	const hit = stack.find((n) => !host.contains(n) && !el.contains(n) && !n.contains(el));
	const at = hit ? pickable(hit) : null;
	return at ? elementInfo(at) : undefined;
}

async function postDraft(): Promise<void> {
	const marks = allMarks();
	const changes = marks.map((m) => m.tweaks?.changes() ?? m.changes);
	// What was tried on the elements can stand as the whole comment: its summary
	// ("Move div.card 40px right; font-size: 20px") is then the text.
	const summary = marks.map((m, i) => markSummary(m, changes[i])).filter(Boolean).join(' · ');
	const text = input.value.trim() || summary;
	if (!text || (!marks.length && !pendingText)) return;
	// The stored copy goes as the post starts (a page left mid-post never brings
	// back a comment that landed); a failed post writes it back and, when the
	// session still holds, puts the draft back on the page.
	const retry = draftSnapshot();
	const retryKey = draftKey;
	if (retryKey) store.remove(DRAFT_PREFIX + retryKey);
	// Measured while the proposal is still on the page: where moved elements
	// stand and what they landed on, and every changed element's outline.
	const live = marks.map((m) => (m.target?.isConnected ? m.target : null));
	const moved = marks.map((m, i) => {
		const el = live[i];
		const holds = !!changes[i]?.styles.some((s) => s.prop === 'translate');
		return m.shape === 'move' && m.move && el && holds ? { strokes: liveStrokes(m), over: landedOn(el) } : null;
	});
	const afterStrokes = marks.flatMap((m, i) => {
		const box = live[i] && changedOf(changes[i]) ? outlineOf(live[i] as HTMLElement) : null;
		return box ? [box] : [];
	});
	const proposing = afterStrokes.length > 0;
	const sessions = marks.map((m) => m.tweaks);
	const textAnchor = pendingText?.anchor;
	const highlightRects = pendingText?.rects;
	const textStrokes = pendingText?.strokes;
	const textElementAnchor = pendingText?.elementAnchor;
	let shot = pendingShot ?? still?.shot ?? null;
	const sentVisibility = visibility;
	const viewportW = draftViewportW ?? document.documentElement.clientWidth;
	popover.classList.remove('open');
	pendingShot = null;
	pendingStrokes = [];
	pendingAnchor = undefined;
	pendingText = null;
	// The sessions go back below, after the "after" picture.
	dropDraftExtras(false);
	clearTimeout(draftTimer);
	draftUrl = '';
	draftKey = null;
	draftViewportW = undefined;
	renderInk();
	renderMarks();
	// A posted comment is not undone from here.
	histReset();
	// The page with the proposal on, before it goes back: the "after" picture.
	// Silent capture only (extension or live tab stream); else the DOM render
	// below paints the changes into its copy of the page.
	const silent = (): boolean => !!(extCapture || (tabVideo && tabStream?.active));
	const after = proposing && silent() ? await snapView() : null;
	// The page goes back to how its author left it: outlines, anchors and the
	// "before" picture are of the elements as they are; the change travels as data.
	// Without its transition, so the element is back in place at once rather
	// than gliding home while the shots below are taken.
	const glide = sessions.map((s, i) => {
		const el = s ? live[i] : null;
		if (!el) return null;
		const prior = el.style.getPropertyValue('transition'), prio = el.style.getPropertyPriority('transition');
		el.style.setProperty('transition', 'none', 'important');
		return { el, prior, prio };
	});
	for (const s of sessions.slice().reverse()) s?.revert();
	for (const g of glide) {
		if (!g) continue;
		void g.el.offsetWidth;
		if (g.prior) g.el.style.setProperty('transition', g.prior, g.prio);
		else g.el.style.removeProperty('transition');
	}
	// No shot yet (a draft restored from storage, or a snap that failed): take
	// one now when it can be silent — extension or a live tab stream. Otherwise
	// the DOM re-render below covers it; posting never opens a share prompt.
	if (!shot && silent()) shot = await snapView();
	// The pictures are taken: a held screen goes, and the page hears of the
	// pointer again (what it showed on hover closes as it would have).
	thaw(false);
	if (pointerHold?.draft) releasePointer();
	// stay in comment mode so feedback can be chained; FAB/Escape exits
	const sent: CommentMark[] = marks.map((m, i) => {
		const el = live[i];
		let points = m.strokes, anchor = m.anchor;
		let shape: Shape = m.shape;
		if (shape === 'move' && !moved[i]) shape = 'pick';
		if (moved[i]) points = (moved[i] as { strokes: Pt[][] }).strokes;
		else if (shape === 'pick' && el) { const box = outlineOf(el); if (box) points = [box]; }
		if (el && (shape === 'pick' || shape === 'move')) anchor = exactAnchor(el) ?? anchor;
		// Stroke started over background (no anchor captured at pointerdown):
		// retry from the stroke's centroid — a circle around content starts
		// outside the content but centers on it.
		const flat = points.flat();
		if (!anchor && flat.length) {
			const cx = flat.reduce((s, p) => s + p[0], 0) / flat.length - ox();
			const cy = flat.reduce((s, p) => s + p[1], 0) / flat.length - oy();
			anchor = anchorAt(cx, cy);
		}
		const c = changes[i];
		const mv = m.move;
		return {
			shape, points, anchor,
			el: shape === 'pick' || shape === 'move' ? m.el : undefined,
			styles: changedOf(c) && c.styles.length ? c.styles : undefined,
			textEdit: changedOf(c) ? c.textEdit : undefined,
			move: shape === 'move' && mv ? { dx: Math.round(mv.d[0]), dy: Math.round(mv.d[1]), over: moved[i]?.over } : undefined,
		};
	});
	// A text comment's own points are its underline; otherwise every mark's
	// strokes. Several marks (or a move) also travel one by one, each with its
	// anchor; a single mark keeps the one-mark fields agents already read.
	const strokes = textStrokes ?? sent.flatMap((m) => m.points);
	const flat = strokes.flat();
	const first = sent[0];
	const single = !textAnchor && sent.length === 1 ? first : undefined;
	const withMarks = sent.length > 1 || (!!textAnchor && sent.length > 0) || sent.some((m) => m.shape === 'move');
	const res = await api(`/rooms/${ROOM}/comments`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			// single stroke posts flat (legacy shape); multi-stroke posts Pt[][]
			text, points: strokes.length === 1 ? strokes[0] : strokes,
			// beside the mark, never on what it shows; a highlight keeps its end
			pin: (!textAnchor && first ? pinFor(first.shape, first.points) : null) ?? flat[flat.length - 1],
			anchor: textAnchor ? textElementAnchor : first?.anchor,
			textAnchor,
			visibility: sentVisibility,
			viewportW,
			pageUrl: pageHref(),
			shape: textAnchor ? undefined : first?.shape,
			el: single?.el,
			styles: single?.styles,
			textEdit: single?.textEdit,
			marks: withMarks ? sent : undefined,
		}),
	}).catch(() => null);
	if (res?.ok) {
		// The server files a comment in its page's room, which can differ from
		// ROOM if the view changed mid-draft; the shot must follow it.
		const { id, room = ROOM } = await res.json() as { id: string; room?: string };
		await refresh();
		const priv = sentVisibility === 'private';
		const baked = [...(textStrokes ?? []), ...sent.flatMap((m) => m.points)];
		const proposals = proposing
			? marks.flatMap((m, i) => (live[i] && changedOf(changes[i]) ? [{ el: live[i] as HTMLElement, changes: changes[i] as Changes }] : []))
			: [];
		void (async () => {
			const frame = proposing ? { need: [...baked, ...afterStrokes] } : {};
			await (shot ? uploadShot(id, room, bakeViewShot(shot, baked, highlightRects, priv)) : captureShot(id, room, baked, highlightRects, priv, frame));
			if (after) await uploadShot(id, room, bakeViewShot(after, afterStrokes, undefined, priv), 'after');
			else if (proposals.length) await captureShot(id, room, afterStrokes, undefined, priv, { need: [...baked, ...afterStrokes], proposals });
		})();
		return;
	}
	if (retry && retryKey) {
		store.set(DRAFT_PREFIX + retryKey, retry);
		if (token && !hasDraft() && !drawing && !selecting && retryKey === draftKeyOf(location.href)) {
			applyDraft(retryKey, retry);
			return;
		}
	}
	renderAll();
}

$('#post').addEventListener('click', () => void postDraft());

// Who sees the next comment. Private = only me and my AI; the popover takes
// the private hue so the mode is unmistakable while typing.
function applyVisibility(render = true): void {
	for (const b of popover.querySelectorAll<HTMLButtonElement>('.vis button')) {
		b.setAttribute('aria-checked', String(b.dataset.vis === visibility));
	}
	popover.classList.toggle('private', visibility === 'private');
	(input as HTMLTextAreaElement).placeholder = visibility === 'private'
		? 'Instructions for your AI. Only you and it see this.'
		: 'What should change here?';
	theater.syncVisibility();
	// the draft's ink/highlight previews the hue it will be saved in
	if (!render) return;
	renderInk();
	renderMarks();
}
// One switch for the page composer and the video composer.
function setVisibility(v: Visibility): void {
	visibility = v;
	try { localStorage.setItem('annotate_visibility', visibility); } catch { /* storage blocked */ }
	applyVisibility();
	saveDraftNow();
}
for (const b of popover.querySelectorAll<HTMLButtonElement>('.vis button')) {
	b.addEventListener('click', () => {
		setVisibility(b.dataset.vis === 'private' ? 'private' : 'public');
		input.focus();
	});
}
input.addEventListener('input', scheduleDraftSave);
input.addEventListener('input', histTyped);
// Load time: set the remembered state only; the first renderAll draws.
applyVisibility(false);
$('#cancel').addEventListener('click', () => cancelDraft());
input.addEventListener('keydown', (e) => {
	if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void postDraft(); }
	// Stop here: the host's handler would also see this Esc and leave comment
	// mode. Prevented too: over a native dialog the browser itself closes the
	// dialog on Esc, whoever heard the key.
	if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelDraft(); }
});
// Esc backs the widget out one step. While it is marking something up (a draft,
// comment mode, one of its own screens) the key is the widget's alone: the page
// must not close the lightbox under the marks with the same press. The panel
// and the button stack stand beside the page, so there the page hears it too.
// In Interact the page is the one being used: the key is its own (its menu, its
// dialog, its field), and the comment box takes Esc only with the caret in it.
// A held screen is one step: after the draft on it, before comment mode.
function escapeStep(): 'own' | 'shared' | null {
	if (theater.isOpen()) theater.escape();
	else if (focusOpen) closeFocus();
	else if (settingsOpen) openSettings(false);
	else if (dict.busy()) dict.cancel();
	else if (commenting && tool === 'interact') return null;
	else if (popover.classList.contains('open') || selecting || dragFrom || moveDrag || hasDraft()) cancelDraft();
	else if (still) thaw();
	else if (commenting) setMode(false);
	else {
		if (panelOpen) { panelOpen = false; renderAll(); }
		else if (menuOpen) { menuOpen = false; stopTabCapture(); renderAll(); }
		else return null;
		return 'shared';
	}
	return 'own';
}
// Pressed on the page: taken at the window, ahead of the page's own listeners.
onWin('keydown', (e) => {
	if (e.key !== 'Escape' || fromWidget(e)) return;
	if (escapeStep() === 'own') { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
// Pressed inside the widget: its fields answer first (the search box clears
// itself), and what is left goes no further than the widget's root.
for (const h of hosts) {
	h.addEventListener('keydown', (e) => {
		if ((e as KeyboardEvent).key !== 'Escape' || staged) return;
		const step = escapeStep();
		if (step === 'own') e.preventDefault();
		// Interact with nothing of the widget to close: the key was meant for the
		// page, whose menu the pointer opened while the focus stayed on a button here.
		if (step === null && commenting && tool === 'interact') return;
		e.stopPropagation();
	});
}
// V / D / A / B / M / I switch tools in comment mode, F holds the screen still
// and C (in Interact) comments on what the pointer is on, when the keys are not
// going anywhere: the composer's text box and the page's own fields keep their
// letters. Taken at the window, ahead of the page: a key that is the widget's
// is not also a shortcut of the page under it.
const TOOL_KEYS: Record<string, Tool> = { v: 'select', d: 'pen', a: 'arrow', b: 'rect', m: 'move', i: 'interact' };
const SPRING_MS = 350;
onWin('keydown', (e) => {
	if (!commenting || e.ctrlKey || e.metaKey || e.altKey) return;
	if (theater.isOpen() || focusOpen || settingsOpen) return;
	const key = e.key.toLowerCase();
	const mine = (): void => { e.preventDefault(); e.stopImmediatePropagation(); };
	// I held down repeats: not letters for the field of the page a press may
	// have just put the caret in.
	if (spring && key === 'i') { mine(); return; }
	if (e.repeat) return;
	const target = keyEl(e);
	if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
	if (key === 'f') {
		mine();
		toggleFreeze();
		return;
	}
	if (key === 'c') {
		if (tool !== 'interact') return;
		mine();
		commentHere();
		return;
	}
	const next = TOOL_KEYS[key] ?? null;
	if (!next) return;
	mine();
	if (next !== 'interact') { setTool(next); return; }
	// Mid-gesture the surface keeps the pointer it holds.
	if (drawing || selecting || dragFrom || moveDrag || snapping) return;
	if (tool === 'interact') { setTool(markTool); return; }
	spring = { at: performance.now(), used: false };
	setTool('interact');
}, true);
onWin('keyup', (e) => {
	if (!spring || e.key.toLowerCase() !== 'i') return;
	const { at, used } = spring;
	spring = null;
	if (commenting && tool === 'interact' && (used || performance.now() - at > SPRING_MS)) setTool(markTool);
}, true);
// The key's release is lost with the window's focus.
onWin('blur', () => { spring = null; });
// Ctrl+Z takes the draft one step back; Ctrl+Y, Ctrl+Alt+Z and Ctrl+Shift+Z
// bring it forward again (Cmd on a Mac). Comment mode owns these keys: the page
// underneath must not undo something of its own while it is being marked up,
// hence the capture phase. The comment box's typing is part of the same line of
// steps; any other text field keeps the browser's own undo.
onWin('keydown', (e) => {
	const dir = undoKey(e);
	if (!dir || !commenting || theater.isOpen() || focusOpen || settingsOpen) return;
	const target = keyEl(e);
	if (typesText(target) && target !== input) {
		// One of the widget's own fields: the browser undoes its text, and the
		// page hears nothing of it.
		if (target && roots.some((r) => r.contains(target))) e.stopPropagation();
		return;
	}
	e.preventDefault();
	e.stopPropagation();
	// Mid-gesture there is no step to take yet.
	if (drawing || selecting || dragFrom || moveDrag || snapping) return;
	histStep(dir);
}, true);
$('#close').addEventListener('click', () => { panelOpen = false; renderAll(); });
$('#expand').addEventListener('click', () => openFocus());

// ---------- sidebar filter events ----------
const fSearch = $('#f-search') as HTMLInputElement;
fSearch.addEventListener('input', () => { filterQuery = fSearch.value; renderPanel(); });
fSearch.addEventListener('keydown', (e) => {
	// Esc in the search box clears it instead of closing the panel.
	if (e.key === 'Escape' && fSearch.value) { e.preventDefault(); e.stopPropagation(); fSearch.value = ''; filterQuery = ''; renderPanel(); }
});
$('#f-toggle').addEventListener('click', () => { filtersOpen = !filtersOpen; renderPanel(); saveUi(); });
($('#f-author') as HTMLSelectElement).addEventListener('change', (e) => {
	filterAuthor = (e.target as HTMLSelectElement).value;
	renderPanel();
});
($('#f-from') as HTMLInputElement).addEventListener('change', (e) => {
	filterFrom = (e.target as HTMLInputElement).value;
	renderPanel();
});
($('#f-to') as HTMLInputElement).addEventListener('change', (e) => {
	filterTo = (e.target as HTMLInputElement).value;
	renderPanel();
});
$('#f-clear').addEventListener('click', clearFilters);

// ---------- screenshot: the reviewer's real view ----------
// Chromium desktop can capture its own tab (getDisplayMedia + preferCurrentTab),
// so the shot holds the exact pixels the reviewer saw: stuck sticky headers,
// fixed bars, video, canvas, cross-origin iframes. Chrome asks on every
// getDisplayMedia call, so one stream opens with comment mode and lives until
// the comment stack closes. The Gribou Capture extension, when installed,
// replaces the stream (no prompt). Mobile, Firefox, Safari, or a declined
// prompt fall back to the DOM re-render further down.
interface ViewShot { canvas: HTMLCanvasElement; scrollX: number; scrollY: number; scale: number }
let tabStream: MediaStream | null = null;
let tabVideo: HTMLVideoElement | null = null;
let tabStarting = false;
const CAPTURE_DECLINED = 'annotate_capture_declined';
let captureRefused = false;

const canCaptureTab = (): boolean => !!navigator.mediaDevices?.getDisplayMedia && 'CaptureController' in window;

// A declined prompt is remembered for the browser-tab session: no re-asking on
// every pen click. Memory covers blocked storage.
function captureDeclined(set?: boolean): boolean {
	if (set) captureRefused = true;
	try {
		if (set) sessionStorage.setItem(CAPTURE_DECLINED, '1');
		return captureRefused || !!sessionStorage.getItem(CAPTURE_DECLINED);
	} catch { return captureRefused; }
}

// The Gribou extension (repo extension/) shoots the visible tab with
// chrome.tabs.captureVisibleTab: same pixels, no share prompt, no sharing bar.
// Its bridge answers a hello on this window; once it has, the widget never
// opens a getDisplayMedia stream. The extension build asks the service worker
// directly, so no page script can trigger or read a capture.
// Width mode, tag build: the bridge only lives in the top window, so the copy
// around the frame shoots for the framed one, which crops the page out of the
// shot. The two talk through events on the outer document; a page there can
// already ask the bridge for the same picture.
const SHOT_ASK = 'annotate:stage-shot', SHOT_DONE = 'annotate:stage-shot-done';
let extCapture = EXT || stageFrame?.dataset.capture === '1';
const extRequests = new Map<string, (dataUrl: string | null) => void>();
if (!EXT) {
	if (!framed) {
		document.addEventListener(SHOT_ASK, () => {
			if (!staged) return;
			void extensionCapture().then((url) => document.dispatchEvent(new CustomEvent(SHOT_DONE, { detail: url ?? '' })));
		});
	}
	addEventListener('message', (e) => {
		if (e.source !== window || !e.data || typeof e.data !== 'object') return;
		const d = e.data as { type?: unknown; id?: unknown; dataUrl?: unknown };
		if (d.type === 'annotate:capture-ready') extCapture = true;
		if (d.type === 'annotate:captured' && typeof d.id === 'string') {
			extRequests.get(d.id)?.(typeof d.dataUrl === 'string' ? d.dataUrl : null);
			extRequests.delete(d.id);
		}
	});
	// Self-post: only this window's listeners (page + bridge) receive it.
	postMessage({ type: 'annotate:capture-hello' }, '*');
}

function extensionCapture(): Promise<string | null> {
	if (EXT) {
		try {
			return chrome.runtime.sendMessage({ type: 'capture-self' })
				.then((res: { dataUrl?: string } | undefined) => res?.dataUrl ?? null, () => null);
		} catch { return Promise.resolve(null); }
	}
	if (framed) {
		const doc = uiWin.document;
		return new Promise<string | null>((resolve) => {
			const done = (e?: Event): void => {
				clearTimeout(timer);
				doc.removeEventListener(SHOT_DONE, done);
				resolve((e as CustomEvent<string> | undefined)?.detail || null);
			};
			const timer = setTimeout(() => done(), 2500);
			doc.addEventListener(SHOT_DONE, done);
			doc.dispatchEvent(new Event(SHOT_ASK));
		});
	}
	const id = Math.random().toString(36).slice(2);
	return new Promise<string | null>((resolve) => {
		const timer = setTimeout(() => { extRequests.delete(id); resolve(null); }, 2000);
		extRequests.set(id, (url) => { clearTimeout(timer); resolve(url); });
		postMessage({ type: 'annotate:capture', id }, '*');
	});
}

// Decoded by hand, not through <img src=data:…>: a page CSP without data: in
// img-src would block the image.
async function extensionShot(): Promise<ImageBitmap | null> {
	const dataUrl = await extensionCapture();
	if (!dataUrl?.startsWith('data:image/')) return null;
	const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

async function startTabCapture(): Promise<void> {
	if (extCapture || tabStream || tabStarting || !canCaptureTab() || captureDeclined()) return;
	tabStarting = true;
	try {
		const stream = await navigator.mediaDevices.getDisplayMedia({
			// Without a size hint Chrome caps the frame near screen size (800 px wide
			// headless); a bigger one upscales. Ask for the viewport in device px.
			video: {
				frameRate: { max: 30 },
				width: { ideal: Math.round(uiW() * devicePixelRatio) },
				height: { ideal: Math.round(uiH() * devicePixelRatio) },
			},
			audio: false,
			preferCurrentTab: true,
			selfBrowserSurface: 'include',
			surfaceSwitching: 'exclude',
			monitorTypeSurfaces: 'exclude',
		} as DisplayMediaStreamOptions);
		const track = stream.getVideoTracks()[0];
		// Only this tab maps onto page coordinates; a window or screen picked in a
		// generic picker does not, so treat it as a decline.
		if (track?.getSettings().displaySurface !== 'browser') captureDeclined(true);
		if (track?.getSettings().displaySurface !== 'browser' || !menuOpen) {
			stream.getTracks().forEach((t) => t.stop());
			return;
		}
		const video = document.createElement('video');
		video.muted = true;
		video.playsInline = true;
		video.srcObject = stream;
		await video.play();
		// Chrome's "Stop sharing" ends the track: drop to the fallback renderer.
		track.addEventListener('ended', stopTabCapture);
		tabStream = stream;
		tabVideo = video;
	} catch (e) {
		if ((e as DOMException).name === 'NotAllowedError') captureDeclined(true);
		else console.warn('[annotate] tab capture unavailable', e);
	} finally {
		tabStarting = false;
	}
}

function stopTabCapture(): void {
	tabStream?.getTracks().forEach((t) => t.stop());
	if (tabVideo) tabVideo.srcObject = null;
	tabStream = null;
	tabVideo = null;
}

const nextPaint = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

// One frame of the tab with the widget made transparent, so the shot holds only
// the page; the comment's own mark is baked in at upload. Opacity, not
// visibility: a transparent overlay still catches presses (see pointerdown).
// Source: the extension when installed, else the live tab stream.
async function snapView(): Promise<ViewShot | null> {
	const video = tabVideo && tabStream?.active ? tabVideo : null;
	if (!extCapture && !video) return null;
	snapping = true;
	host.style.opacity = uiHost.style.opacity = '0';
	let done = false;
	try {
		const hiddenAt = performance.now();
		// Tab capture emits frames only on repaint, and the transparent repaint
		// lands within milliseconds, so listen from the moment of hiding.
		const fresh = video && new Promise<void>((resolve) => {
			const onFrame = (_now: number, meta: VideoFrameCallbackMetadata): void => {
				if (done) return;
				if (meta.captureTime === undefined || meta.captureTime >= hiddenAt) resolve();
				else video.requestVideoFrameCallback(onFrame);
			};
			video.requestVideoFrameCallback(onFrame);
		});
		// Two paints: the transparent widget is on screen before anything shoots.
		await nextPaint();
		await nextPaint();
		let frame: { src: CanvasImageSource; w: number; h: number } | null = null;
		if (extCapture) {
			const bmp = await extensionShot();
			if (bmp) frame = { src: bmp, w: bmp.width, h: bmp.height };
		}
		if (!frame && video && fresh) {
			// Draw the first frame taken after the hide. None within 500ms (a page
			// that never repaints): the frame on hand predates the hide and shows
			// the widget (an open comment box), so no shot; the DOM render covers it.
			const got = await Promise.race([fresh.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 500))]);
			if (got) frame = { src: video, w: video.videoWidth, h: video.videoHeight };
		}
		const vw = innerWidth, vh = innerHeight;
		if (!frame?.w || !frame.h) return null;
		const { src, w: fw, h: fh } = frame;
		// The frame is the viewport (scrollbar included) in device px; Chrome
		// letterboxes a downsized stream, so fit and center instead of stretching.
		// Width mode: the shot is of the window around the frame, and the page is
		// the frame's box inside it.
		const box = stageFrame?.getBoundingClientRect();
		const tw = uiW(), th = uiH();
		const s = Math.min(fw / tw, fh / th);
		const cw = vw * s, ch = vh * s;
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(cw);
		canvas.height = Math.round(ch);
		canvas.getContext('2d')?.drawImage(src, (fw - tw * s) / 2 + (box?.left ?? 0) * s, (fh - th * s) / 2 + (box?.top ?? 0) * s, cw, ch,
			0, 0, canvas.width, canvas.height);
		return { canvas, scrollX: ox(), scrollY: oy(), scale: s };
	} catch (e) {
		console.warn('[annotate] tab snapshot failed', e);
		return null;
	} finally {
		done = true;
		host.style.opacity = uiHost.style.opacity = '';
		snapping = false;
	}
}

// Paints the comment's mark onto a shot: highlight fill for text comments, then
// the ink. `map` turns page px into shot px; `scale` = shot px per CSS px.
function bakeMark(g: CanvasRenderingContext2D, map: (x: number, y: number) => Pt, scale: number,
	strokes: Pt[][], highlightRects?: Rect[], priv = false): void {
	if (highlightRects) {
		g.fillStyle = priv ? 'rgba(110,75,232,.28)' : 'rgba(255,77,46,.28)';
		for (const r of highlightRects) {
			const [x, y] = map(r.x, r.y);
			g.fillRect(x, y, r.w * scale, r.h * scale);
		}
	}
	g.strokeStyle = priv ? '#6E4BE8' : '#FF4D2E';
	g.lineWidth = 3.5 * scale;
	g.lineCap = g.lineJoin = 'round';
	g.beginPath();
	for (const stroke of strokes) {
		stroke.forEach(([x, y], i) => {
			const [cx, cy] = map(x, y);
			i ? g.lineTo(cx, cy) : g.moveTo(cx, cy);
		});
	}
	g.stroke();
}

// The whole viewport as the reviewer saw it, mark baked in, capped at 1920 px wide.
function bakeViewShot(shot: ViewShot, strokes: Pt[][], highlightRects?: Rect[], priv = false): HTMLCanvasElement {
	const k = Math.min(1, 1920 / shot.canvas.width);
	const out = document.createElement('canvas');
	out.width = Math.round(shot.canvas.width * k);
	out.height = Math.round(shot.canvas.height * k);
	const g = out.getContext('2d');
	if (!g) return shot.canvas;
	g.drawImage(shot.canvas, 0, 0, out.width, out.height);
	const scale = shot.scale * k;
	bakeMark(g, (x, y) => [(x - shot.scrollX) * scale, (y - shot.scrollY) * scale], scale, strokes, highlightRects, priv);
	return out;
}

// PNG upload under the server's 5 MB cap: a photo-heavy view can blow past it
// at full size, so step the resolution down instead of dropping the shot.
async function uploadShot(id: string, room: string, canvas: HTMLCanvasElement, kind: ShotKind = ''): Promise<void> {
	try {
		let src = canvas;
		for (let attempt = 0; attempt < 4; attempt++) {
			const blob = await new Promise<Blob | null>((r) => src.toBlob(r, 'image/png'));
			if (!blob) return;
			if (blob.size <= 4.5 * 1024 * 1024) {
				await api(`/rooms/${room}/shots/${id}${kind ? '.' + kind : ''}.png`, { method: 'POST', body: blob });
				await refresh();
				return;
			}
			const smaller = document.createElement('canvas');
			smaller.width = Math.round(src.width * 0.7);
			smaller.height = Math.round(src.height * 0.7);
			smaller.getContext('2d')?.drawImage(src, 0, 0, smaller.width, smaller.height);
			src = smaller;
		}
		console.warn('[annotate] screenshot too large — comment saved without shot');
	} catch (e) {
		console.warn('[annotate] screenshot upload failed', e);
	}
}

// ---------- Interact: the pointer, held for the page ----------
// Where the pointer is, heard at the window ahead of everything else: in
// Interact the marking surface is out of its way and hears nothing of it.
addEventListener('pointermove', (e) => {
	lastPointer = { x: e.clientX, y: e.clientY, page: !fromWidget(e) };
}, { capture: true, passive: true });
addEventListener('pointerdown', (e) => {
	lastPointer = { x: e.clientX, y: e.clientY, page: !fromWidget(e) };
	if (!lastPointer.page) return;
	if (spring) spring.used = true;
	// A press on the page is the reviewer back at it: the page hears where the
	// pointer is first, then the press.
	if (pointerHold && !still) releasePointer();
}, { capture: true, passive: true });

// What a page shows on hover from its scripts (a menu, a tooltip, a card)
// closes when it hears the pointer leave. Marking that up takes the pointer
// away, to the comment box or onto the marking surface. So the page's view of
// the pointer is held: it hears nothing of where the pointer goes until the
// hold ends, and is then told where the pointer is, the way the browser would
// have. A hover state that is pure CSS is the browser's own and cannot be held:
// a picture of the screen keeps that one (the comment's shot, or Freeze).
const POINTER_VIEW = ['pointermove', 'mousemove', 'pointerover', 'mouseover', 'pointerenter', 'mouseenter',
	'pointerout', 'mouseout', 'pointerleave', 'mouseleave'];
for (const type of POINTER_VIEW) {
	addEventListener(type, (e) => {
		// The widget's own parts keep hearing the pointer (it goes no further
		// than their root, see the top of the file); what releasePointer sends
		// is not the browser's and passes.
		if (!pointerHold || !e.isTrusted || fromWidget(e)) return;
		e.stopImmediatePropagation();
	}, true);
}

function holdPointer(draft = false): void {
	if (pointerHold) { pointerHold.draft &&= draft; return; }
	const p = lastPointer;
	pointerHold = { at: p?.page ? pageElementAt(p.x, p.y) : null, draft };
}

// The hold ends: the page is told the pointer left what it believed pointed
// at (and every box around it the pointer is no longer in) and entered what it
// is on now. On the page only while nothing of the widget takes the pointer.
function releasePointer(): void {
	const hold = pointerHold;
	if (!hold) return;
	pointerHold = null;
	const p = lastPointer;
	const from = hold.at?.isConnected ? hold.at : null;
	const to = p?.page && !(commenting && tool !== 'interact') ? pageElementAt(p.x, p.y) : null;
	if (from === to) return;
	const up = (el: Element | null): Element[] => {
		const out: Element[] = [];
		for (let n = el; n; n = n.parentElement) out.push(n);
		return out;
	};
	const a = up(from), b = up(to);
	const left = a.filter((el) => !b.includes(el));
	const entered = b.filter((el) => !a.includes(el)).reverse();
	const send = (el: Element, type: string, related: Element | null, bubbles: boolean): void => {
		const init: PointerEventInit = {
			bubbles, cancelable: bubbles, composed: true, view: window, clientX: p?.x ?? 0, clientY: p?.y ?? 0,
			relatedTarget: related, pointerId: 1, pointerType: 'mouse', isPrimary: true,
		};
		el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, init) : new MouseEvent(type, init));
	};
	if (from) {
		send(from, 'pointerout', to, true);
		for (const el of left) send(el, 'pointerleave', to, false);
		send(from, 'mouseout', to, true);
		for (const el of left) send(el, 'mouseleave', to, false);
	}
	if (to) {
		send(to, 'pointerover', from, true);
		for (const el of entered) send(el, 'pointerenter', from, false);
		send(to, 'mouseover', from, true);
		for (const el of entered) send(el, 'mouseenter', from, false);
	}
}

// C in Interact: the comment is about what the pointer is on, as it shows
// right now. The shot is taken with the pointer still there (its hover state in
// the picture), and the page's view of the pointer is held until the draft
// ends, so what it opened on hover stays up while the comment is typed.
function commentHere(): void {
	if (drawing || selecting || dragFrom || moveDrag || snapping || freezing) return;
	const p = lastPointer;
	const el = p?.page ? pickable(pageElementAt(p.x, p.y)) : null;
	if (!el) { showHint('Point at something on the page, then press C.'); return; }
	hideHint();
	holdPointer(true);
	pickElement(el);
	if (!hasDraft() && pointerHold?.draft) releasePointer();
}

// ---------- Freeze: the screen held as a picture ----------
// F (or the tool bar's switch) lays the tab's own pixels under the ink, as they
// stood: a hover state, an open menu, a frame of an animation. Every marking
// tool then works on the picture, and the comment's shot is that picture. The
// page behind it is held too: no scrolling, and nothing heard of the pointer.
// Post, Esc or F again lets it go. Move and tried changes act on the element
// itself, which the picture hides: they wait for the page to be live again.
const stillEl = $('#fz-still');
const freezeBtn = $<HTMLButtonElement>('#tl-freeze');
const moveBtn = toolsEl.querySelector<HTMLButtonElement>('[data-tool="move"]');
const FREEZE_TITLE = freezeBtn.title, TWEAK_TITLE = tweakBtn.title;
const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
let stillAbort: AbortController | null = null;
// Real pixels or nothing: the extension's capture, or this tab shared with the page.
const canFreeze = (): boolean => extCapture || canCaptureTab();

function syncFreeze(): void {
	const on = !!still;
	freezeBtn.hidden = !canFreeze();
	freezeBtn.setAttribute('aria-pressed', String(on));
	freezeBtn.setAttribute('aria-label', on ? 'Let the screen go' : 'Freeze the screen');
	freezeBtn.title = on ? 'Let the screen go: the page is live again (F)' : FREEZE_TITLE;
	overlay.classList.toggle('fz-on', on);
	moveBtn?.setAttribute('aria-disabled', String(on));
	tweakBtn.disabled = on;
	tweakBtn.title = on ? 'Changes are tried on the live page. Press F to let the screen go first.' : TWEAK_TITLE;
}

async function freezeScreen(): Promise<void> {
	if (still || freezing || !commenting || drawing || selecting || dragFrom || moveDrag || snapping) return;
	freezing = true;
	const heldBefore = !!pointerHold;
	// From here the page believes the pointer stays where it is: what its
	// scripts show on hover outlives the share prompt and the marking.
	holdPointer();
	try {
		// No source of pixels yet (comment mode back from a reload, or a prompt
		// declined earlier): the key or the click is the gesture the share prompt
		// needs, and pressing F is asking for it.
		if (!extCapture && !(tabVideo && tabStream?.active) && canCaptureTab()) {
			captureRefused = false;
			try { sessionStorage.removeItem(CAPTURE_DECLINED); } catch { /* storage blocked */ }
			await startTabCapture();
			captureDeferred = false;
		}
		const shot = commenting && !still ? await snapView() : null;
		if (!shot || !commenting) {
			if (!heldBefore) releasePointer();
			if (commenting) {
				showHint(canFreeze()
					? 'No picture of the tab came back. Allow sharing this tab when the browser asks, then press F again.'
					: 'Freeze needs a picture of the tab: Chrome or Edge on a computer, or the Gribou extension.');
			}
			return;
		}
		// The picture is the viewport, scrollbar included; its box is the page's own.
		shot.canvas.style.width = innerWidth + 'px';
		shot.canvas.style.height = innerHeight + 'px';
		stillEl.replaceChildren(shot.canvas);
		stillEl.style.left = shot.scrollX + 'px';
		stillEl.style.top = shot.scrollY + 'px';
		stillEl.style.width = document.documentElement.clientWidth + 'px';
		stillEl.style.height = document.documentElement.clientHeight + 'px';
		still = { shot, left: scrollX, top: scrollY };
		stillAbort = new AbortController();
		const signal = stillAbort.signal;
		// The page stays where the picture was taken: the wheel and a finger over
		// the marking surface, the keys that scroll, and whatever else moves it.
		for (const r of roots) {
			for (const type of ['wheel', 'touchmove']) {
				r.addEventListener(type, (e) => {
					const t = e.target as Node;
					if (overlay.contains(t) && !popover.contains(t) && !hovercard.contains(t)) { e.preventDefault(); e.stopPropagation(); }
				}, { passive: false, signal });
			}
		}
		addEventListener('keydown', (e) => {
			const target = keyEl(e);
			if (!SCROLL_KEYS.has(e.key) || typesText(target)) return;
			// On one of the widget's own controls the key keeps its meaning there
			// (Space presses a button, arrows move in a list); it only stops
			// scrolling the page from a button, which has no use for the others.
			if (fromWidget(e)) {
				if (e.key !== ' ' && target?.tagName === 'BUTTON') e.preventDefault();
				return;
			}
			e.preventDefault();
			e.stopImmediatePropagation();
		}, { capture: true, signal });
		addEventListener('scroll', () => {
			if (still && (scrollX !== still.left || scrollY !== still.top)) scrollTo({ left: still.left, top: still.top, behavior: 'instant' });
		}, { passive: true, signal });
		// A window of another size is another view: the picture no longer fits it.
		addEventListener('resize', () => thaw(), { signal });
		// A draft already open goes on, on the picture: that is its view now.
		// One that tries a change on the page keeps the "before" it has.
		const proposes = allMarks().some((m) => changedOf(m.tweaks?.changes() ?? m.changes));
		if ((popover.classList.contains('open') || hasDraft()) && !proposes) pendingShot = shot;
		if (tweaks && !tweaks.el.hidden && tweaks.el.parentNode === twMount) {
			tweaks.el.hidden = true;
			syncComposer();
			placePopover();
		}
		syncFreeze();
		// Marking starts at once: out of Interact, and off Move.
		if (tool === 'interact' || tool === 'move') setTool(markTool === 'move' ? 'select' : markTool, false);
		placeTools();
		showHint('Screen frozen. Mark it up · F or Esc lets it go.');
		saveUi();
	} finally {
		freezing = false;
	}
}

function thaw(tell = true): void {
	if (!still) return;
	still = null;
	stillAbort?.abort();
	stillAbort = null;
	stillEl.replaceChildren();
	syncFreeze();
	releasePointer();
	if (tell && commenting) showHint('The page is live again.');
}

function toggleFreeze(): void {
	if (still) thaw();
	else void freezeScreen();
}
freezeBtn.addEventListener('click', toggleFreeze);

// ---------- screenshot fallback: DOM re-render around the stroke ----------
// No live tab stream (see above). Renders only the smallest ancestor element
// that contains the stroke (plus padding) — a full-body render takes 30 s+ on
// heavy pages. The widget UI is excluded via `filter`, never by hiding live
// DOM, which would blank the whole tool for as long as the render takes.
function captureRoot(need: { x0: number; y0: number; x1: number; y1: number }): HTMLElement {
	const cx = (need.x0 + need.x1) / 2 - ox(), cy = (need.y0 + need.y1) / 2 - oy();
	// The page under the stroke, not the marking surface that lies over it: from
	// there the search stays inside a lightbox instead of ending at <body>.
	let el = pageElementAt(Math.max(0, Math.min(innerWidth - 1, cx)), Math.max(0, Math.min(innerHeight - 1, cy)));
	while (el && el !== document.body && el !== document.documentElement) {
		const r = el.getBoundingClientRect();
		const ex0 = r.left + ox(), ey0 = r.top + oy();
		if (ex0 <= need.x0 && ey0 <= need.y0 && ex0 + r.width >= need.x1 && ey0 + r.height >= need.y1) return el;
		el = el.parentElement;
	}
	return document.body;
}

// opts.need: the strokes the crop must hold (default: the baked ones), so a
// before and an after picture share one frame. opts.proposals: render the
// "after" picture instead, each element's changes painted into the copy of the
// page (the live page is already back as it was).
interface CaptureOpts { need?: Pt[][]; proposals?: { el: HTMLElement; changes: Changes }[] }
async function captureShot(id: string, room: string, strokes: Pt[][], highlightRects?: Rect[], priv = false, opts: CaptureOpts = {}): Promise<void> {
	const tagged = opts.proposals ?? [];
	tagged.forEach((p, i) => p.el.setAttribute('data-annotate-after', String(i)));
	try {
		const pts = (opts.need ?? strokes).flat();
		const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
		const pad = 60;
		const need = { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
		const root = captureRoot(need);
		const rootRect = root.getBoundingClientRect();
		const rootX = rootRect.left + ox(), rootY = rootRect.top + oy();
		// A pair whose element was moved past the end of the page: the copy grows
		// to hold it (both pictures, so they share one frame).
		const tall = opts.need && need.y1 > rootY + rootRect.height ? Math.ceil(need.y1 - rootY) : undefined;
		const canvas = await Promise.race([
			domToCanvas(root, {
				backgroundColor: getComputedStyle(root).backgroundColor?.replace('rgba(0, 0, 0, 0)', '') ||
					getComputedStyle(document.body).backgroundColor || '#fff',
				scale: 1,
				height: tall,
				filter: (node) => node !== host,
				// The copy may live in another document: no instanceof, node types only.
				onCloneNode: tagged.length ? (clone) => {
					if (clone.nodeType !== 1) return;
					const top = clone as Element;
					for (const n of [top, ...top.querySelectorAll('[data-annotate-after]')]) {
						const at = n.getAttribute('data-annotate-after');
						const p = at === null ? undefined : tagged[Number(at)];
						if (p) applyChanges(n as HTMLElement, p.changes);
					}
				} : null,
			}),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
		]);
		if (!canvas) {
			console.warn('[annotate] screenshot capture timed out — comment saved without shot');
			return;
		}
		const x0 = Math.max(0, need.x0 - rootX), y0 = Math.max(0, need.y0 - rootY);
		const w = Math.min(canvas.width - x0, need.x1 - rootX - x0);
		const h = Math.min(canvas.height - y0, need.y1 - rootY - y0);
		if (w <= 0 || h <= 0) return;
		const scale = Math.min(1, 1400 / w);
		const out = document.createElement('canvas');
		out.width = Math.round(w * scale);
		out.height = Math.round(h * scale);
		const g = out.getContext('2d');
		if (!g) return;
		g.drawImage(canvas, x0, y0, w, h, 0, 0, out.width, out.height);
		bakeMark(g, (x, y) => [(x - rootX - x0) * scale, (y - rootY - y0) * scale], scale, strokes, highlightRects, priv);
		await uploadShot(id, room, out, tagged.length > 0 ? 'after' : '');
	} catch (e) {
		console.warn('[annotate] screenshot capture failed', e);
	} finally {
		for (const p of tagged) p.el.removeAttribute('data-annotate-after');
	}
}

// ---------- data + live sync ----------
async function refresh(): Promise<void> {
	if (!token) { renderAll(); return; }
	const room = ROOM;
	const res = await api(`/rooms/${room}/comments`);
	if (!res.ok || room !== ROOM) return;
	const data = await res.json() as { comments: Comment[] };
	comments = data.comments;
	renderAll();
}

// Asks the server which room this URL belongs to. Answers are stable per
// page, so each path is asked once. An unreachable or older server leaves
// the slug in place.
const resolved = new Map<string, string>();
async function resolveRoom(): Promise<string> {
	const key = location.host + location.pathname;
	const known = resolved.get(key);
	if (known) return known;
	try {
		const res = await api('/resolve', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ room: SLUG, url: location.href.split('#')[0] }),
		});
		if (!res.ok) return BASE_ROOM;
		const { room } = await res.json() as { room?: string };
		if (!room) return BASE_ROOM;
		resolved.set(key, room);
		return room;
	} catch {
		return BASE_ROOM;
	}
}

// SPA view change: move to the new URL's room — its comments, its live feed.
let roomSwitch = 0;
// Either way the incoming page's saved draft comes back, as on a full load.
async function switchRoom(): Promise<void> {
	if (!token || !me) return;
	const seq = ++roomSwitch;
	const room = await resolveRoom();
	if (seq !== roomSwitch) return;
	if (room !== ROOM) {
		ROOM = room;
		// A draft drawn on another URL is parked in storage (leaveDraftPage
		// normally did this already, at the navigation itself).
		if (drawing || selecting || (draftKey && draftKey !== draftKeyOf(location.href))) cancelDraft(false);
		activeThread = null;
		comments = [];
		ws?.close();
		ws = null;
		wsRetries = 0;
		renderAll();
		await refresh();
		connectWS();
		if (seq !== roomSwitch) return;
	}
	void restoreDraft();
}

function connectWS(): void {
	if (!token || ws) return;
	const proto = ORIGIN.startsWith('https') ? 'wss' : 'ws';
	const sock = new WebSocket(`${proto}://${new URL(ORIGIN).host}/api/rooms/${ROOM}/ws?token=${encodeURIComponent(token)}`);
	ws = sock;
	sock.addEventListener('message', (e) => { if (e.data !== 'pong') void refresh(); });
	sock.addEventListener('close', () => {
		// A room switch closed this socket on purpose and already opened the next.
		if (ws !== sock) return;
		ws = null;
		if (wsRetries++ < 5) setTimeout(connectWS, 1000 * 2 ** wsRetries);
	});
	sock.addEventListener('open', () => { wsRetries = 0; });
	clearInterval(pingTimer);
	pingTimer = setInterval(() => { ws?.readyState === WebSocket.OPEN && ws.send('ping'); }, 30_000);
}

// ---------- boot ----------
// Layout, DOM, or URL changed: cached text placements are stale.
function invalidatePlacements(): void {
	domVersion++;
	schedulePlacementRender();
	// A saved draft waiting for its anchor or quote to render may be placeable now.
	if (pendingRestore) tryRestore();
}

// ---------- persisted state: UI toggles + unposted drafts ----------
// Full page loads (the emails editor opens each message as its own page) and
// SPA path changes keep the reviewer's place. Two kinds of keys in `store`:
//   annotate_ui:v1                 the stack's toggles (extension build: one per origin)
//   annotate_draft:v1:<urlKey>     the unposted comment drawn on that page
//                                  (hash views: <urlKey>#item=<slug>, one per view)
// UI state is written from renderAll once restored, and only while signed in.
const UI_KEY = EXT ? `annotate_ui:v1:${location.origin}` : 'annotate_ui:v1';
const DRAFT_PREFIX = 'annotate_draft:v1:';
const DRAFT_TTL = 14 * 86400_000;
interface UiState {
	v: 1; menuOpen: boolean; commenting: boolean; inkVisible: boolean;
	showResolved: boolean; panelOpen: boolean; filtersOpen: boolean;
	tool?: Tool;
}
interface StoredDraft {
	v: 1;
	t: number;
	/** the signed-in email that drew it; another person's draft never comes back */
	by: string;
	room: string;
	url: string;
	viewportW: number;
	/** page px at draw time; empty for a text highlight */
	strokes: Pt[][];
	anchor?: AnnotationAnchor;
	text?: { anchor: TextAnchor; rects: Rect[]; elementAnchor?: AnnotationAnchor };
	body: string;
	visibility: Visibility;
	/** how the mark was made; absent on drafts stored before shapes existed */
	shape?: Shape;
	/** the picked element, and what was tried on it */
	el?: ElementInfo;
	styles?: Changes['styles'];
	textEdit?: Changes['textEdit'];
	/** every mark, oldest first (drafts since several-mark comments); the
	 *  one-mark fields above are then empty */
	marks?: StoredMark[];
}
interface StoredMark {
	shape: Shape;
	strokes: Pt[][];
	anchor?: AnnotationAnchor;
	el?: ElementInfo;
	styles?: Changes['styles'];
	textEdit?: Changes['textEdit'];
	/** a move: how far it was dragged (its translate is in styles) */
	move?: { d: Pt };
}
const DRAFT_SHAPES: Shape[] = ['pick', 'rect', 'arrow', 'pen', 'move'];
let uiReady = false;
let uiSaved = '';
let draftTimer: ReturnType<typeof setTimeout> | undefined;
let pendingRestore: { key: string; d: StoredDraft; deadline: number } | null = null;

// Interact is passed through: the marking tool it goes back to is the one kept.
const uiSnapshot = (): UiState => ({ v: 1, menuOpen, commenting, inkVisible, showResolved, panelOpen, filtersOpen, tool: tool === 'interact' ? markTool : tool });

function saveUi(): void {
	// Behind its stage (width mode) this copy leaves the saved state to the framed one.
	if (!uiReady || !token || staged) return;
	const s = uiSnapshot();
	const json = JSON.stringify(s);
	if (json === uiSaved) return;
	uiSaved = json;
	store.set(UI_KEY, s);
}

// Once per page, after sign-in is confirmed. Comment mode comes back only with
// its stack open and ink on (the only way the UI reaches it); its share prompt
// is deferred to the first draft, which carries a user gesture.
async function restoreUi(again = false): Promise<void> {
	if (uiReady && !again) return;
	const s = await store.get(UI_KEY) as Partial<UiState> | null;
	uiReady = true;
	if (s && typeof s === 'object') {
		const b = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
		menuOpen = b(s.menuOpen, menuOpen);
		inkVisible = b(s.inkVisible, inkVisible);
		showResolved = b(s.showResolved, showResolved);
		panelOpen = b(s.panelOpen, panelOpen);
		filtersOpen = b(s.filtersOpen, filtersOpen);
		if (TOOLS.includes(s.tool as Tool) && s.tool !== 'interact') setTool(s.tool as Tool, false);
		if (menuOpen && inkVisible && s.commenting === true && !commenting) {
			commenting = true;
			captureDeferred = true;
		}
	}
	uiSaved = JSON.stringify(uiSnapshot());
	renderAll();
}

const hasDraft = (): boolean => pendingStrokes.length > 0 || !!pendingText || doneMarks.length > 0;

function draftSnapshot(): StoredDraft | null {
	if (!hasDraft()) return null;
	const marks: StoredMark[] = allMarks().map((m) => {
		const c = m.tweaks?.changes() ?? m.changes;
		return {
			shape: m.shape, strokes: liveStrokes(m), anchor: m.anchor, el: m.el,
			styles: c?.styles.length ? c.styles : undefined, textEdit: c?.textEdit,
			move: m.move ? { d: m.move.d } : undefined,
		};
	});
	return {
		v: 1,
		t: Date.now(),
		by: me?.email ?? '',
		room: ROOM,
		url: draftUrl || pageHref(),
		viewportW: draftViewportW ?? document.documentElement.clientWidth,
		strokes: [],
		text: pendingText ? { anchor: pendingText.anchor, rects: pendingText.rects, elementAnchor: pendingText.elementAnchor } : undefined,
		body: input.value,
		visibility,
		marks: marks.length ? marks : undefined,
	};
}

// Stroke end, text capture, visibility switch, pagehide, leaving the page.
function saveDraftNow(): void {
	clearTimeout(draftTimer);
	if (!hasDraft()) return;
	if (!draftKey) {
		draftUrl = pageHref();
		draftKey = draftKeyOf(draftUrl);
	}
	const d = draftSnapshot();
	if (d) store.set(DRAFT_PREFIX + draftKey, d);
}

// Composer typing: debounced.
function scheduleDraftSave(): void {
	clearTimeout(draftTimer);
	if (hasDraft()) draftTimer = setTimeout(saveDraftNow, 400);
}

// The URL changed in place (SPA): park the outgoing page's draft in storage and
// take its ink off this view; switchRoom then loads the incoming page's draft.
function leaveDraftPage(): void {
	pendingRestore = null;
	if (draftKey && draftKey !== draftKeyOf(location.href)) cancelDraft(false);
	// Steps taken on the view just left hold its elements: none of them is
	// redone on this one.
	else if (!hasDraft()) histReset();
}

async function expireDrafts(): Promise<void> {
	const now = Date.now();
	for (const [key, value] of await store.entries(DRAFT_PREFIX)) {
		const t = (value as StoredDraft | null)?.t;
		if (typeof t !== 'number' || now - t > DRAFT_TTL) store.remove(key);
	}
}

// After sign-in and after every SPA room switch: this URL's saved draft, if any.
async function restoreDraft(): Promise<void> {
	if (!token || !me || hasDraft() || drawing || selecting || staged) return;
	const key = draftKeyOf(location.href);
	const d = await store.get(DRAFT_PREFIX + key) as StoredDraft | null;
	// Behind its stage (width mode): the draft now belongs to the framed copy.
	if (!d || typeof d !== 'object' || d.v !== 1 || !me || staged) return;
	if (key !== draftKeyOf(location.href) || hasDraft()) return; // navigated or started drawing meanwhile
	if (typeof d.t !== 'number' || Date.now() - d.t > DRAFT_TTL || (d.by && d.by !== me.email)) return;
	const strokesOk = (x: unknown): x is Pt[][] => Array.isArray(x) && x.length > 0 && x.every((s) => Array.isArray(s) && s.length > 0);
	const textOk = !!d.text && typeof d.text.anchor?.selected === 'string' && Array.isArray(d.text.rects) && d.text.rects.length > 0;
	// Marks: the list, or the one mark a draft from before several-mark comments held.
	d.marks = Array.isArray(d.marks)
		? d.marks.filter((m) => m && typeof m === 'object' && DRAFT_SHAPES.includes(m.shape) && strokesOk(m.strokes))
		: strokesOk(d.strokes)
			? [{ shape: DRAFT_SHAPES.includes(d.shape as Shape) ? d.shape as Shape : 'pen', strokes: d.strokes, anchor: d.anchor, el: d.el, styles: d.styles, textEdit: d.textEdit }]
			: [];
	if (!(textOk || d.marks.length)) return;
	if (!textOk) d.text = undefined;
	// The page may still be rendering (a SPA fetching its content): wait for the
	// anchor element / quote, then fall back to stored page coordinates.
	pendingRestore = { key, d, deadline: performance.now() + 6000 };
	setTimeout(tryRestore, 6100);
	tryRestore();
}

function draftAnchorReady(d: StoredDraft): boolean {
	if (d.text && placeTextAnchor({ textAnchor: d.text.anchor } as Comment).state !== 'found') return false;
	return (d.marks ?? []).every((m) => !m.anchor || !!resolvedAnchorElement(m.anchor));
}

// One stored mark back on the page: strokes re-placed on its live anchor (or
// left at their stored page px), its element found again, what was tried on it
// put back on the page (a move's translate included). lost = no live anchor.
function restoreMark(m: StoredMark): { mark: DraftMark; lost: boolean } {
	let strokes = m.strokes, anchor = m.anchor;
	const el = anchor ? resolvedAnchorElement(anchor) : null;
	if (anchor && el) {
		const r = el.getBoundingClientRect();
		const a = anchor.rect;
		const sx = a.width ? r.width / a.width : 1, sy = a.height ? r.height / a.height : 1;
		const left = r.left + ox(), top = r.top + oy();
		strokes = strokes.map((s) => s.map(([x, y]) => [left + (x - a.left) * sx, top + (y - a.top) * sy] as Pt));
		anchor = { id: anchor.id, rect: { left, top, width: r.width, height: r.height } };
	}
	const shape = m.shape;
	// An element mark comes back with its element only: without it the mark is
	// the outline it had, and there is nothing to try a change on.
	const target = shape === 'pick' || shape === 'move' ? el : null;
	const styles = Array.isArray(m.styles) ? m.styles.filter((x) => x && typeof x.prop === 'string' && typeof x.to === 'string') : [];
	const textEdit = m.textEdit && typeof m.textEdit.to === 'string' ? m.textEdit : undefined;
	let changes: Changes | null = target && (styles.length || textEdit) ? { styles, textEdit } : null;
	let move: MoveState | undefined;
	let session: TweakSession | null = null;
	if (shape === 'move' && target) {
		// Measured before the translate goes back on: where it stands of its own.
		const d = Array.isArray(m.move?.d) && m.move.d.every((v) => typeof v === 'number' && Number.isFinite(v)) ? m.move.d : [0, 0] as Pt;
		move = {
			origin: pageBox(target) ?? { x0: 0, y0: 0, x1: 1, y1: 1 },
			base: parseTranslate(getComputedStyle(target).translate),
			d: [d[0], d[1]],
		};
	}
	if (target && changes) {
		session = openTweaks(target, onTweak, changes);
		session.el.hidden = true;
		changes = null;
	}
	return {
		mark: {
			shape, strokes, anchor, target, tweaks: session, changes, move,
			el: target || shape === 'pick' || shape === 'move' ? (m.el && typeof m.el.tag === 'string' ? m.el : undefined) : undefined,
		},
		lost: !!m.anchor && !el,
	};
}

function tryRestore(): void {
	const r = pendingRestore;
	if (!r) return;
	if (!token || hasDraft() || drawing || selecting || r.key !== draftKeyOf(location.href)) { pendingRestore = null; return; }
	if (!draftAnchorReady(r.d) && performance.now() < r.deadline) return;
	pendingRestore = null;
	applyDraft(r.key, r.d);
}

// Puts a saved draft back on the page, ready to post: ink re-placed on its live
// anchor (a missing one falls back to the stored page coordinates, as posted
// comments do), the highlight re-found in the live text, the comment box open
// with its text. Its screenshot is taken at post time.
function applyDraft(key: string, d: StoredDraft): void {
	draftKey = key;
	draftUrl = d.url || pageHref();
	draftViewportW = undefined;
	visibility = d.visibility === 'private' ? 'private' : 'public';
	applyVisibility(false);
	let end: Pt = [ox() + innerWidth / 2, oy() + innerHeight / 2];
	if (d.text) {
		let rects = d.text.rects, elementAnchor = d.text.elementAnchor;
		const p = placeTextAnchor({ textAnchor: d.text.anchor } as Comment);
		const live = p.state === 'found' && p.range ? rectsOfRange(p.range) : [];
		if (p.range && live.length) {
			rects = live;
			const start = p.range.startContainer;
			elementAnchor = anchorFromElement(start instanceof Element ? start as HTMLElement : start.parentElement);
		} else draftViewportW = d.viewportW;
		pendingText = { anchor: d.text.anchor, rects, strokes: underlineStrokes(rects), elementAnchor };
		const last = rects[rects.length - 1];
		end = [last.x + last.w, last.y + last.h];
	}
	const restored = (d.marks ?? []).map(restoreMark);
	if (restored.some((r) => r.lost)) draftViewportW = d.viewportW;
	doneMarks = restored.slice(0, -1).map((r) => r.mark);
	setCurrent(restored[restored.length - 1]?.mark ?? null);
	textNewest = !!pendingText && !restored.length;
	const strokes = draftStrokes();
	if (strokes.length) {
		const box = bounds(strokes);
		const last = strokes[strokes.length - 1];
		end = !box || pendingShape === 'pen' ? last[last.length - 1]
			: pendingShape === 'arrow' ? [strokes[0][0][0], box.y1]
			: pendingShape === 'pick' ? [box.x0 + 150, box.y1] : [box.x1, box.y1];
	}
	// A draft only exists in comment mode.
	menuOpen = true;
	inkVisible = true;
	if (!commenting) {
		commenting = true;
		captureDeferred = true;
	}
	pendingShot = null;
	renderAll();
	openPopoverAt(end);
	input.value = typeof d.body === 'string' ? d.body : '';
	// What was being tried on the newest element goes back on it, panel open.
	if (tweaks && pendingShape === 'pick' && tweaks.count()) openTweakPanel();
	else syncComposer();
	renderInk();
	// A draft that came back is where its history starts.
	histReset();
}

// SPA navigations (the funnel editor rewrites its path per view) refilter
// which comments belong on screen; history is patched to surface them. The
// patch only sees calls from the widget's own world, so the extension build
// (isolated world) relies on the Navigation API's entry-change event.
function watchNavigation(): void {
	// Under hash views the open item is part of where the reviewer is: opening,
	// stepping or closing one refilters like a path change (the room stays).
	const place = (): string => location.pathname + viewOf(location.href);
	let lastPlace = place();
	const onNav = (): void => {
		if (place() === lastPlace) return;
		lastPlace = place();
		domVersion++;
		leaveDraftPage();
		// Another view: the picture of the one before it, and the pointer held on it, go.
		thaw(false);
		releasePointer();
		// A thread open on the view just left has nothing to point at here.
		if (activeThread && !comments.some((c) => c.id === activeThread && samePath(c.pageUrl))) activeThread = null;
		renderAll();
		void switchRoom();
	};
	for (const method of ['pushState', 'replaceState'] as const) {
		const orig = history[method].bind(history);
		history[method] = ((...args: Parameters<History['pushState']>) => {
			orig(...args);
			onNav();
		}) as History['pushState'];
	}
	addEventListener('popstate', onNav);
	if (HASH_VIEW) addEventListener('hashchange', onNav);
	(window as { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', onNav);
}

// Page edits move or invalidate text highlights; watch the DOM (debounced) so
// corrected copy flips highlights green without a reload.
function watchMutations(): void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	new MutationObserver(() => {
		clearTimeout(timer);
		timer = setTimeout(invalidatePlacements, 250);
	}).observe(document.body, { childList: true, subtree: true, characterData: true });
}

// ---------- native modal dialogs ----------
// <dialog>.showModal() lifts the dialog into the browser's top layer, above every z-index, and makes the rest of the
// document inert: nothing outside the dialog can be pressed or focused, whatever its CSS says. The host goes in with
// it. As the dialog's last child it can be reached again; shown as a popover it stands in the top layer above the
// dialog, where no ancestor clips or moves it, laid out from the document's corner as it is under <body>.
// The top layer stacks dialogs in the order they opened, which the document does not record: `modals` keeps it.
const modals: HTMLDialogElement[] = [];
let lodged: HTMLDialogElement | null = null;
function followDialog(): void {
	if (typeof host.showPopover !== 'function') return;
	let open: HTMLDialogElement[];
	try { open = [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')]; } catch { return; }
	for (let i = modals.length; i--;) if (!open.includes(modals[i])) modals.splice(i, 1);
	for (const d of open) if (!modals.includes(d)) modals.push(d);
	const top = modals[modals.length - 1] ?? null;
	const home: Element = top ?? document.body;
	const shown = host.matches(':popover-open');
	if (host.parentNode === home && shown === !!top) return;
	if (shown) { try { host.hidePopover(); } catch { /* already hidden */ } }
	host.removeAttribute('popover');
	if (host.parentNode !== home) {
		// moveBefore keeps what a plain move drops (the caret in the composer, the panel's scroll); where the browser
		// lacks it, or the host is off the page with a dialog that was removed, a plain move does.
		try { (home as Element & { moveBefore(node: Node, before: Node | null): void }).moveBefore(host, null); } catch { home.appendChild(host); }
	}
	lodged = top;
	if (top) {
		host.setAttribute('popover', 'manual');
		try { host.showPopover(); } catch { /* the dialog left the page meanwhile: the next pass brings the host home */ }
	}
	invalidatePlacements();
}

async function boot(): Promise<void> {
	document.body.appendChild(host);
	if (framed) uiWin.document.body.appendChild(uiHost);
	// showModal() and close() show as the dialog's `open` attribute; a dialog taken off the page with the host in it
	// shows as the host gone.
	new MutationObserver((records) => {
		if ((lodged && !host.isConnected) || records.some((r) => r.type === 'attributes')) followDialog();
	}).observe(document.documentElement, { attributes: true, attributeFilter: ['open'], childList: true, subtree: true });
	followDialog();
	sizeOverlay();
	addEventListener('resize', invalidatePlacements);
	// Layout that shifts without a DOM mutation (web fonts swapping in, images sizing, a canvas settling) changes the
	// body's height; the overlay follows it. The overlay is absolute, so it never feeds the body's own size.
	if (typeof ResizeObserver === 'function') new ResizeObserver(() => schedulePlacementRender()).observe(document.body);
	addEventListener('annotate:layout', invalidatePlacements);
	// Inner scrollers (a lightbox, a modal, the funnel editor's Present slide)
	// move content without any DOM mutation, so track them: refresh geometry
	// from live Ranges/elements. Window scroll keeps page-px coords valid on its
	// own, but for what stays put on the screen (see `held`); scrolls inside the
	// widget's shadow DOM retarget to `host` and move nothing of the page.
	addEventListener('scroll', (e) => {
		const t = e.target as Node;
		if (t === host) return;
		if (t === document) {
			if (!heldMoved()) return;
			held.clear();
		}
		geoVersion++;
		schedulePlacementRender();
	}, { capture: true, passive: true });
	watchNavigation();
	watchMutations();
	// A lightbox that locks the page (see origin) pins <html> or <body> with a class or a style, and lets go the same
	// way: nothing under <body> need change. The overlay is measured again and an open composer placed again.
	let pinned = [ox() - scrollX, oy() - scrollY];
	const relock = new MutationObserver(() => {
		const now = [ox() - scrollX, oy() - scrollY];
		if (Math.abs(now[0] - pinned[0]) < 1 && Math.abs(now[1] - pinned[1]) < 1) return;
		pinned = now;
		schedulePlacementRender();
		if (popAt && !popManual) placePopover();
	});
	for (const el of [document.documentElement, document.body]) relock.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
	// The draft's composer text is saved debounced; leaving flushes it.
	addEventListener('pagehide', saveDraftNow);
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveDraftNow(); });
	void expireDrafts();
	if (EXT) {
		const saved = await extStorage((s) => s.get(['token', 'enabled'])) as { token?: string; enabled?: boolean } | null;
		token = saved?.token ?? null;
		setEnabled(saved?.enabled !== false);
		// The toolbar toggle and a sign-in or sign-out in any tab reach every tab.
		try {
			chrome.storage.onChanged.addListener((changes: Record<string, { newValue?: unknown }>, area: string) => {
				if (area !== 'local') return;
				if (changes.enabled) setEnabled(changes.enabled.newValue !== false);
				if (changes.token) void signIn((changes.token.newValue as string | undefined) ?? null);
			});
		} catch { /* extension reloaded mid-boot */ }
	}
	renderAll();
	await start();
	if (hashMatch) { panelOpen = true; renderAll(); }
	// The tab was reloaded with width mode up: back into it.
	if (!framed && host.style.display !== 'none') stage.resume();
}

// Signed in: who am I, which room, its comments, its live feed.
async function start(): Promise<void> {
	if (!token) return;
	const res = await api('/me');
	if (!res.ok) return;
	me = await res.json() as Author;
	// Numbered like a switch, so a navigation during boot wins over this answer.
	const seq = ++roomSwitch;
	const room = await resolveRoom();
	if (seq === roomSwitch) ROOM = room;
	// Signed in: the stack's toggles and this page's unposted draft come back.
	await restoreUi();
	await refresh();
	connectWS();
	void restoreDraft();
}

// Extension build: the token changed in chrome.storage (sign-in popup, or a
// 401 in another tab). Drop the old session's state, then start over.
async function signIn(next: string | null): Promise<void> {
	if (next === token) return;
	token = next;
	me = null;
	comments = [];
	ws?.close();
	ws = null;
	wsRetries = 0;
	shotBlobs.clear();
	if (!token) closeStack(false);
	renderAll();
	await start();
	// The tab that asked for the sign-in opens its stack, as the redirect does.
	if (token && loginPending && host.style.display !== 'none') { menuOpen = true; inkVisible = true; renderAll(); }
	loginPending = false;
}

// Extension build: the toolbar toggle. Off hides the widget and puts the page
// back to normal; pages opened while off never get it injected.
function setEnabled(on: boolean): void {
	if (!on) { closeStack(false); stage.close(); }
	host.style.setProperty('display', on ? 'block' : 'none', 'important');
	if (framed) uiHost.style.setProperty('display', on ? 'block' : 'none', 'important');
	renderAll();
}

if (document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', () => void boot());
} else {
	void boot();
}
