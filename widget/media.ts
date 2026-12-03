// Videos: recognising them on a page, naming them, and playing them inside the
// widget's own player so notes can be stamped and drawn on a frame.
import type { MediaRef } from './types';

// Cloudflare Stream embeds: customer subdomain, or the legacy delivery hosts.
const STREAM_RE = /^https:\/\/(customer-[a-z0-9]+\.cloudflarestream\.com|(?:iframe\.)?videodelivery\.net|iframe\.cloudflarestream\.com)\/([a-f0-9]{32})(?=[/?#]|$)/i;

// What a URL plays, or null when it is not something the widget can reopen
// (blob:, data:, a MediaStream). Stream videos are identified by their uid, a
// file by its URL without query or hash.
export function mediaRefOf(url: string | null | undefined, title?: string): MediaRef | null {
	if (!url) return null;
	let u: URL;
	try { u = new URL(url, location.href); } catch { return null; }
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
	const m = u.href.match(STREAM_RE);
	const name = title?.trim().slice(0, 200) || undefined;
	if (m) {
		const host = m[1].toLowerCase().replace(/^iframe\.(videodelivery\.net|cloudflarestream\.com)$/, 'videodelivery.net');
		const uid = m[2].toLowerCase();
		return { id: uid, t: 0, kind: 'stream', src: `https://${host}/${uid}`, title: name };
	}
	return { id: u.origin + u.pathname, t: 0, kind: 'file', src: u.href.split('#')[0], title: name };
}

const streamFrameUrl = (src: string): string =>
	(/\/\/videodelivery\.net\//.test(src) ? src.replace('//videodelivery.net/', '//iframe.videodelivery.net/') : src + '/iframe');

// A frame of a Stream video at `t` seconds, as an image URL.
export function streamThumb(ref: Pick<MediaRef, 'kind' | 'src'>, t: number, height = 270): string | null {
	if (ref.kind !== 'stream' || !ref.src) return null;
	return `${ref.src}/thumbnails/thumbnail.jpg?time=${Math.max(0, Math.floor(t))}s&height=${height}`;
}

// ---------- videos on the page ----------
export interface PageVideo {
	ref: MediaRef;
	/** the element on the page that shows it (badge position, hover outline) */
	el: HTMLElement;
	/** where the page's own player stands, when it can be read */
	time(): number;
	/** stops the page's own player while the widget's plays */
	pause(): void;
}

const boxOk = (el: Element): boolean => {
	const r = el.getBoundingClientRect();
	return r.width >= 120 && r.height >= 68;
};

// Every video the widget can review, in document order, one per identity.
// A host page can point at a video that is not in the DOM yet (a poster that
// mounts the player on click) with data-annotate-video="<url>" on its frame.
export function pageVideos(skip: Element): PageVideo[] {
	const out: PageVideo[] = [];
	const seen = new Set<string>();
	const add = (v: PageVideo): void => {
		if (seen.has(v.ref.id) || skip.contains(v.el) || !boxOk(v.el)) return;
		seen.add(v.ref.id);
		out.push(v);
	};
	for (const el of document.querySelectorAll<HTMLElement>('[data-annotate-video]')) {
		const ref = mediaRefOf(el.dataset.annotateVideo, el.dataset.annotateVideoTitle || el.getAttribute('aria-label') || '');
		if (!ref) continue;
		const inner = (): HTMLVideoElement | null => el.querySelector('video');
		add({
			ref, el,
			time: () => inner()?.currentTime ?? 0,
			pause: () => { inner()?.pause(); pauseStreamFrame(el.querySelector('iframe')); },
		});
	}
	for (const el of document.querySelectorAll<HTMLVideoElement>('video')) {
		const ref = mediaRefOf(el.currentSrc || el.src || el.querySelector('source')?.src, el.getAttribute('aria-label') || el.title);
		if (!ref) continue;
		if (el.videoWidth && el.videoHeight) ref.aspect = el.videoWidth / el.videoHeight;
		add({ ref, el, time: () => el.currentTime || 0, pause: () => el.pause() });
	}
	for (const el of document.querySelectorAll<HTMLIFrameElement>('iframe[src]')) {
		const ref = mediaRefOf(el.src, el.title);
		if (ref?.kind !== 'stream') continue;
		add({ ref, el, time: () => 0, pause: () => pauseStreamFrame(el) });
	}
	return out;
}

function pauseStreamFrame(frame: HTMLIFrameElement | null): void {
	if (!frame?.src || !STREAM_RE.test(frame.src)) return;
	try { frame.contentWindow?.postMessage({ __privateUnstableMessageType: 'pauseCommand' }, new URL(frame.src).origin); } catch { /* cross-origin edge: leave it playing */ }
}

// ---------- the widget's own player ----------
export interface Player {
	el: HTMLElement;
	time(): number;
	/** The time of the frame on screen, where the player can tell (a file video
	 *  in a browser that reports its frames); its clock anywhere else. */
	frameTime(): number;
	/** Frames per second, measured while the video plays: 0 until about half a
	 *  second has played, and always 0 for a player that hides its frames. */
	fps(): number;
	duration(): number;
	paused(): boolean;
	muted(): boolean;
	rate(): number;
	/** frame width / height; 0 until the video reports it */
	aspect(): number;
	/** the player cannot be driven from here: it shows its own controls instead */
	failed(): boolean;
	play(): void;
	pause(): void;
	seek(t: number): void;
	setMuted(muted: boolean): void;
	setRate(rate: number): void;
	destroy(): void;
}

export function createPlayer(ref: MediaRef, startAt: number, onChange: () => void): Player {
	return ref.kind === 'stream' ? streamPlayer(ref, startAt, onChange) : filePlayer(ref, startAt, onChange);
}

// Frame rates videos are made at. A measured rate within half a percent of one
// of them is that one: 29.97 stays apart from 30, which a rounded average loses.
const RATES_FPS = [12, 15, 23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60, 90, 100, 119.88, 120];

// The frame rate behind a run of gaps between frames shown one after the other,
// in seconds; 0 while there are too few of them or they do not agree (a video
// with no steady rate). A dropped frame makes a gap of two: those are left out.
export function fpsFrom(gaps: number[]): number {
	if (gaps.length < 12) return 0;
	const sorted = gaps.slice().sort((a, b) => a - b);
	const mid = sorted[sorted.length >> 1];
	const steady = gaps.filter((g) => g > mid * 0.8 && g < mid * 1.2);
	if (steady.length < gaps.length * 0.6) return 0;
	const raw = steady.length / steady.reduce((sum, g) => sum + g, 0);
	let best = 0;
	for (const r of RATES_FPS) if (Math.abs(r - raw) < Math.abs(best - raw)) best = r;
	return Math.abs(best - raw) / best < 0.005 ? best : Math.round(raw * 1000) / 1000;
}

type FrameMeta = { mediaTime: number };
type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: FrameMeta) => void) => number };

function filePlayer(ref: MediaRef, startAt: number, onChange: () => void): Player {
	const v: FrameVideo = document.createElement('video');
	v.playsInline = true;
	v.preload = 'auto';
	v.tabIndex = -1;
	let failed = false;
	// The frame on screen (its own timestamp, -1 when unknown) and the rate
	// measured from frames shown in a row at normal speed.
	let shown = -1, before = -1, fps = 0;
	const gaps: number[] = [];
	const onFrame = (_now: number, meta: FrameMeta): void => {
		const t = meta.mediaTime;
		const playing = !v.paused && !v.seeking && v.playbackRate === 1;
		if (playing && before >= 0 && gaps.length < 360) {
			const gap = t - before;
			if (gap > 0.002 && gap < 0.25) {
				gaps.push(gap);
				if (gaps.length % 12 === 0) {
					const next = fpsFrom(gaps);
					if (next !== fps) { fps = next; onChange(); }
				}
			}
		}
		before = playing ? t : -1;
		shown = t;
		v.requestVideoFrameCallback?.(onFrame);
	};
	v.requestVideoFrameCallback?.(onFrame);
	// A seek puts another frame on screen: until it is there, the clock answers.
	v.addEventListener('seeking', () => { shown = before = -1; });
	v.addEventListener('loadedmetadata', () => {
		if (startAt > 0) { try { v.currentTime = Math.min(startAt, v.duration || startAt); } catch { /* not seekable yet */ } }
		onChange();
	});
	for (const ev of ['play', 'pause', 'seeked', 'durationchange', 'volumechange', 'ratechange', 'ended', 'resize']) v.addEventListener(ev, onChange);
	// A file the browser cannot play here: fall back to nothing but the message.
	v.addEventListener('error', () => { failed = true; onChange(); });
	v.src = ref.src ?? ref.id;
	return {
		el: v,
		time: () => v.currentTime || 0,
		frameTime: () => {
			const clock = v.currentTime || 0;
			return shown >= 0 && Math.abs(shown - clock) < 0.25 ? shown : clock;
		},
		fps: () => fps,
		duration: () => (Number.isFinite(v.duration) ? v.duration : 0),
		paused: () => v.paused,
		muted: () => v.muted,
		rate: () => v.playbackRate,
		aspect: () => (v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 0),
		failed: () => failed,
		play: () => { void v.play().catch(() => { v.muted = true; void v.play().catch(() => { /* blocked: stays paused */ }); }); },
		pause: () => v.pause(),
		seek: (t) => { try { v.currentTime = t; } catch { /* metadata not loaded */ } },
		setMuted: (m) => { v.muted = m; },
		setRate: (r) => { v.playbackRate = r; },
		destroy: () => { v.pause(); v.removeAttribute('src'); v.load(); },
	};
}

// Cloudflare Stream's iframe player, driven over the message protocol its own
// SDK uses (embed.cloudflarestream.com/embed/sdk.latest.js). The SDK script is
// not loaded: a strict page CSP, or the extension's isolated world, would keep
// it out. The message names carry "privateUnstable": when the player stops
// answering, `failed` turns true and the frame reloads with its own controls.
function streamPlayer(ref: MediaRef, startAt: number, onChange: () => void): Player {
	const frame = document.createElement('iframe');
	const base = streamFrameUrl(ref.src ?? '');
	const url = (controls: boolean): string => {
		const q = new URLSearchParams({ controls: String(controls), preload: 'auto', letterboxColor: 'transparent' });
		if (startAt > 0) q.set('startTime', `${Math.floor(startAt)}s`);
		return `${base}?${q}`;
	};
	frame.src = url(false);
	frame.allow = 'accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture';
	frame.title = ref.title || 'Video';
	frame.tabIndex = -1;
	const origin = new URL(frame.src).origin;
	const props: Record<string, number | boolean> = {
		currentTime: startAt, duration: 0, paused: true, muted: false, playbackRate: 1, videoWidth: 0, videoHeight: 0,
	};
	let stamp = performance.now();
	let ready = false, failed = false, retried = false, seq = 0;
	const queue: unknown[] = [];
	const send = (msg: Record<string, unknown>): void => {
		if (!ready) { queue.push(msg); return; }
		frame.contentWindow?.postMessage(msg, origin);
	};
	const set = (property: string, value: unknown): void => send({ __privateUnstableMessageType: 'setProperty', property, value });
	// A paused player shows its poster, which is some other moment of the video:
	// a seek puts the real frame on screen, so a mark lands on what it means.
	set('currentTime', startAt);
	const onMessage = (e: MessageEvent): void => {
		if (e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
		const d = e.data as { __privateUnstableMessageType?: string; property?: string; value?: unknown; eventName?: string };
		switch (d.__privateUnstableMessageType) {
			case 'iframeReady':
				ready = true;
				clearTimeout(timer);
				for (const msg of queue.splice(0)) frame.contentWindow?.postMessage(msg, origin);
				break;
			case 'propertyChange':
				if (typeof d.property !== 'string' || !(d.property in props)) return;
				props[d.property] = d.value as number | boolean;
				if (d.property === 'currentTime') stamp = performance.now();
				break;
			case 'event':
				if (d.eventName === 'play' || d.eventName === 'playing') { props.paused = false; stamp = performance.now(); }
				else if (d.eventName === 'pause' || d.eventName === 'ended') props.paused = true;
				else if (d.eventName !== 'seeked' && d.eventName !== 'loadedmetadata' && d.eventName !== 'durationchange') return;
				break;
			case 'playFailure':
				// Autoplay with sound refused: the browser allows a muted start.
				if (retried) break;
				retried = true;
				set('muted', true);
				send({ __privateUnstableMessageType: 'playCommand', promiseId: ++seq });
				break;
			default:
				return;
		}
		onChange();
	};
	addEventListener('message', onMessage);
	const timer = setTimeout(() => {
		if (ready) return;
		failed = true;
		frame.src = url(true);
		onChange();
	}, 8000);
	const num = (k: string): number => (typeof props[k] === 'number' ? props[k] as number : 0);
	// The player reports its time a few times a second: run a local clock
	// between reports so the playhead moves evenly.
	const time = (): number => {
		const t = num('currentTime');
		if (props.paused) return t;
		const live = t + ((performance.now() - stamp) / 1000) * (num('playbackRate') || 1);
		return num('duration') ? Math.min(live, num('duration')) : live;
	};
	return {
		el: frame,
		time,
		// Stream keeps its frames to itself: the clock is all there is.
		frameTime: time,
		fps: () => 0,
		duration: () => num('duration'),
		paused: () => props.paused !== false,
		muted: () => props.muted === true,
		rate: () => num('playbackRate') || 1,
		aspect: () => (num('videoWidth') && num('videoHeight') ? num('videoWidth') / num('videoHeight') : 0),
		failed: () => failed,
		play: () => { retried = false; send({ __privateUnstableMessageType: 'playCommand', promiseId: ++seq }); },
		pause: () => { props.paused = true; send({ __privateUnstableMessageType: 'pauseCommand' }); },
		seek: (t) => { props.currentTime = t; stamp = performance.now(); set('currentTime', t); },
		setMuted: (m) => { props.muted = m; set('muted', m); },
		setRate: (r) => { props.playbackRate = r; set('playbackRate', r); },
		destroy: () => { clearTimeout(timer); removeEventListener('message', onMessage); frame.src = 'about:blank'; },
	};
}

// A Stream video's shape before its player says so: the poster image has it.
export function probeAspect(ref: MediaRef): Promise<number> {
	const src = streamThumb(ref, 0, 180);
	if (!src) return Promise.resolve(0);
	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0);
		img.onerror = () => resolve(0);
		img.src = src;
	});
}
