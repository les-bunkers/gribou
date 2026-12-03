// Mark geometry shared by the page overlay and the video theater.
import type { Pt, Shape } from './types';

// Handwriting: quadratic smoothing through the midpoints. One point = a dot.
export function pathD(pts: Pt[]): string {
	if (!pts.length) return '';
	if (pts.length < 2) return `M ${pts[0][0] - 1} ${pts[0][1]} a 1 1 0 1 0 2 0 a 1 1 0 1 0 -2 0`;
	let d = `M ${pts[0][0]} ${pts[0][1]}`;
	for (let i = 1; i < pts.length - 1; i++) {
		d += ` Q ${pts[i][0]} ${pts[i][1]} ${(pts[i][0] + pts[i + 1][0]) / 2} ${(pts[i][1] + pts[i + 1][1]) / 2}`;
	}
	d += ` L ${pts[pts.length - 1][0]} ${pts[pts.length - 1][1]}`;
	return d;
}

// Geometry: straight segments.
export function polyD(pts: Pt[]): string {
	if (pts.length < 2) return pathD(pts);
	return 'M ' + pts.map((p) => `${p[0]} ${p[1]}`).join(' L ');
}

// A stroke of a few points is geometry (an underline, a box, an arrow) and
// stays straight; a longer one is handwriting and gets smoothed.
export const inkD = (strokes: Pt[][]): string => strokes.map((s) => (s.length <= 5 ? polyD(s) : pathD(s))).join(' ');

// Closed rectangle from two opposite corners, starting and ending top-left.
export function rectStroke(a: Pt, b: Pt, grow = 0): Pt[] {
	const x0 = Math.min(a[0], b[0]) - grow, y0 = Math.min(a[1], b[1]) - grow;
	const x1 = Math.max(a[0], b[0]) + grow, y1 = Math.max(a[1], b[1]) + grow;
	return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
}

// Arrow from tail `a` to tip `b`: the shaft, then the head as its own stroke.
export function arrowStrokes(a: Pt, b: Pt, head = 15): Pt[][] {
	const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const h = Math.min(head, len * 0.45);
	const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
	const wing = (d: number): Pt => [b[0] - h * Math.cos(ang + d), b[1] - h * Math.sin(ang + d)];
	return [[a, b], [wing(0.48), b, wing(-0.48)]];
}

// Where a mark's numbered pin stands: beside the mark, never on what it shows.
// An arrow carries it at its tail, a box or picked element at its top-right
// corner, handwriting where the pen lifted.
export function pinFor(shape: Shape | undefined, strokes: Pt[][]): Pt | null {
	const flat = strokes.flat();
	if (!flat.length) return null;
	if (shape === 'arrow') return strokes[0][0];
	// A move: by the element where it now stands (its outline is the last stroke).
	if (shape === 'move') {
		const b = bounds([strokes[strokes.length - 1]]);
		if (b) return [b.x1, b.y0];
	}
	if (shape === 'rect' || shape === 'pick') {
		const b = bounds(strokes);
		if (b) return [b.x1, b.y0];
	}
	return flat[flat.length - 1];
}

export function bounds(strokes: Pt[][]): { x0: number; y0: number; x1: number; y1: number } | null {
	const flat = strokes.flat();
	if (!flat.length) return null;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const [x, y] of flat) {
		if (x < x0) x0 = x;
		if (y < y0) y0 = y;
		if (x > x1) x1 = x;
		if (y > y1) y1 = y;
	}
	return { x0, y0, x1, y1 };
}

export interface Box { x0: number; y0: number; x1: number; y1: number }

// A moved element: a dashed ghost where it stood, an arrow from there to where
// it stands now, and its outline there. The ghost is always the first stroke.
export function moveStrokes(from: Box, now: Box, grow = 3): Pt[][] {
	const ghost = rectStroke([from.x0, from.y0], [from.x1, from.y1], grow);
	const there = rectStroke([now.x0, now.y0], [now.x1, now.y1], grow);
	const a: Pt = [(from.x0 + from.x1) / 2, (from.y0 + from.y1) / 2];
	const b: Pt = [(now.x0 + now.x1) / 2, (now.y0 + now.y1) / 2];
	return Math.hypot(b[0] - a[0], b[1] - a[1]) < 12 ? [ghost, there] : [ghost, ...arrowStrokes(a, b), there];
}
