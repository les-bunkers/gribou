// Shapes shared by the widget's modules. The server's twin lives in src/durable.ts.

export type Pt = [number, number];
export interface Author { email: string; name: string; role: 'owner' | 'reviewer' }
export interface Me extends Author { principal?: string; kind?: string }
export interface Reply { id: string; author: Author; text: string; createdAt: number; editedAt?: number | null }
export interface AnnotationAnchor {
	id: string;
	rect: { left: number; top: number; width: number; height: number };
}
// A text-highlight annotation: the quoted text plus context to re-find it after
// edits, and the whole section's text so AI consumers get it without the shot.
export interface TextAnchor {
	selected: string;
	prefix?: string;
	suffix?: string;
	sectionText?: string;
	sectionId?: string;
}
// How a mark was made. pen = freehand (also every comment older than shapes);
// pick = one element, outlined; rect = a dragged selection rectangle;
// arrow = a straight arrow; point = a single click (video notes);
// move = an element dragged elsewhere (a pick whose styles carry the translate).
export type Shape = 'pick' | 'rect' | 'arrow' | 'pen' | 'point' | 'move';
// A note on a video. Its comment's points and pin are fractions of the video
// frame (0..1 on both axes), so they land right at any player size.
export interface MediaRef {
	/** the video's identity: a Stream uid, or a file URL without query and hash */
	id: string;
	/** seconds from the start */
	t: number;
	kind: 'stream' | 'file';
	/** where to load it from: Stream base URL (…/<uid>) or the file URL */
	src?: string;
	duration?: number;
	title?: string;
	/** frame width / height */
	aspect?: number;
	/** the out point, in seconds, of a note that covers a stretch of the video
	 *  (`t` is then its in point); absent on a note about one moment */
	end?: number;
	/** frames per second, when the player could measure it: `t` and `end` then
	 *  stand on the start of a frame, and that frame is `frameOf(t, fps)` */
	fps?: number;
}
export interface ElementInfo { tag: string; cls?: string; text?: string }
export interface StyleChange { prop: string; from: string; to: string }
export interface TextEdit { from: string; to: string }
/** One mark of a comment made of several (or of a move). Its points are page px
 *  at draw time, placed on its own anchor like a comment's; on a video note they
 *  are fractions of the frame, like the note's own points. */
export interface CommentMark {
	shape: Shape;
	points: Pt[][];
	anchor?: AnnotationAnchor;
	el?: ElementInfo;
	styles?: StyleChange[];
	textEdit?: TextEdit;
	/** move: how far the element was dragged (px), and what it landed on */
	move?: { dx: number; dy: number; over?: ElementInfo };
}
export interface Comment {
	// points: one stroke (Pt[]) for legacy/single-stroke comments, or several strokes (Pt[][])
	id: string; num: number; author: Author; text: string; points: Pt[] | Pt[][]; pin: Pt;
	viewportW: number; hasShot: boolean; resolved: boolean; createdAt: number; editedAt?: number | null; replies: Reply[];
	anchor?: AnnotationAnchor;
	pageUrl?: string;
	textAnchor?: TextAnchor;
	/** private = only the author's principal and their AI see it (absent on old comments = public) */
	visibility?: 'public' | 'private';
	shape?: Shape;
	media?: MediaRef;
	/** the element a pick points at */
	el?: ElementInfo;
	/** CSS the reviewer tried on that element and proposes */
	styles?: StyleChange[];
	/** replacement text the reviewer typed for that element */
	textEdit?: TextEdit;
	/** every mark, when there are several (or one move); top-level points hold all their strokes */
	marks?: CommentMark[];
	/** a second screenshot exists: the view with the proposed changes on */
	afterShot?: boolean;
	/** a reference image exists: one the reviewer pasted into the note */
	refShot?: boolean;
}
/** Which of a comment's pictures: the screenshot, the view with the changes on, or the pasted reference. */
export type ShotKind = '' | 'after' | 'ref';
export type Visibility = 'public' | 'private';
// Page-pixel rectangle.
export interface Rect { x: number; y: number; w: number; h: number }

// The element a key event really started on. A window listener outside a closed
// shadow root (the extension build) sees the event retargeted to the root's
// host; the root itself still knows which of its fields has the focus.
export function keyTarget(e: Event, root: ShadowRoot): HTMLElement | undefined {
	const t = e.composedPath()[0] as HTMLElement | undefined;
	return t && t === root.host ? (root.activeElement as HTMLElement | null) ?? t : t;
}

export const strokesOf = (c: Pick<Comment, 'points'>): Pt[][] =>
	Array.isArray((c.points as Pt[][])[0]?.[0]) ? (c.points as Pt[][]) : [c.points as Pt[]];

export const esc = (s: string): string =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

// 75.4 → "1:15"; past an hour "1:02:07".
export function clock(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds || 0));
	const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
	return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// 75.4321 → "1:15.432": the same clock, to the millisecond.
export function clockMs(seconds: number): string {
	const ms = Math.max(0, Math.round((seconds || 0) * 1000));
	return `${clock(Math.floor(ms / 1000))}.${String(ms % 1000).padStart(3, '0')}`;
}

// Which frame a time falls on, counted from 0. The quarter frame of slack takes
// a frame's start rounded to the millisecond (0.033 s at 30 fps is frame 1) as
// well as its middle, which is where the player seeks to show it.
export const frameOf = (t: number, fps: number): number => Math.max(0, Math.floor(t * fps + 0.25));

// When a video note happens, in the parts its chips and labels show: the in
// point, the out point of a note that covers a stretch, and the frames when the
// frame rate is known.
export function stampOf(m: Pick<MediaRef, 't' | 'end' | 'fps'>): { at: string; to: string; frames: string } {
	const end = m.end !== undefined && m.end > m.t ? m.end : undefined;
	const f = m.fps && m.fps > 0 ? m.fps : 0;
	return {
		at: clockMs(m.t),
		to: end === undefined ? '' : clockMs(end),
		frames: !f ? '' : end === undefined ? `f ${frameOf(m.t, f)}` : `f ${frameOf(m.t, f)}–${frameOf(end, f)}`,
	};
}

// The same in a sentence: "0:07.233 (frame 217)", "0:07.233 to 0:09.100 (frames 217 to 273)".
export function stampWords(m: Pick<MediaRef, 't' | 'end' | 'fps'>): string {
	const end = m.end !== undefined && m.end > m.t ? m.end : undefined;
	const f = m.fps && m.fps > 0 ? m.fps : 0;
	if (end === undefined) return clockMs(m.t) + (f ? ` (frame ${frameOf(m.t, f)})` : '');
	return `${clockMs(m.t)} to ${clockMs(end)}` + (f ? ` (frames ${frameOf(m.t, f)} to ${frameOf(end, f)})` : '');
}
