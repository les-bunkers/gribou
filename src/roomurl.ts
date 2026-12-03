// One room = one URL. A room's identity is its canonical page key: lowercase
// host + decoded path, minus query, hash, trailing slashes and a trailing
// index.html. `?comments=1`, `#annotate_token=…` and `/` vs `/index.html` all
// land in the same room; a different path or host never does.

export const ROOM_RE = /^[a-z0-9._-]{1,120}$/;
// Child rooms are `<slug>__<page part>`: the slug a page tags itself with,
// split per URL once that slug is already bound to another page.
const SEP = '__';

export function urlKey(raw: string): string | null {
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
	let path = u.pathname;
	try {
		path = decodeURIComponent(path);
	} catch {
		/* malformed escape: keep the raw path */
	}
	return u.host.toLowerCase() + path.replace(/\/index\.html?$/i, '').replace(/\/+$/, '');
}

export const stripHash = (u: string): string => u.split('#')[0];

const slugPart = (s: string): string =>
	s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');

// FNV-1a: short, stable disambiguator for long or colliding child names.
export function shortHash(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(36);
}

// Readable child name: the path when the host matches the slug's own page,
// host + path otherwise. Capped to the 120-char room limit.
export function childRoomName(slug: string, slugKey: string, key: string): string {
	const host = key.split('/', 1)[0];
	const sameHost = slugKey.split('/', 1)[0] === host;
	const part = slugPart(sameHost ? key.slice(host.length) : key) || 'root';
	const name = `${slug}${SEP}${part}`;
	if (name.length <= 120) return name;
	const h = shortHash(key);
	return `${slug.slice(0, 60)}${SEP}${part.slice(-(120 - 60 - SEP.length - h.length - 1))}-${h}`;
}
