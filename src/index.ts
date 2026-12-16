import { signToken, verifyToken, type Session } from './jwt';
import { verifyAccessJwt } from './access';
import { confirmPage, parseRedirect, signConfirm, verifyConfirm } from './login';
import { isLoopback, localMode, localPerson } from './local';
import type { AnnotationAnchor, CommentExtra, CommentMark, ElementInfo, RoomBinding, RoomCounts, TextAnchor } from './durable';
import { childRoomName, ROOM_RE, stripHash, urlKey } from './roomurl';
import { fetchCampaignSettings, lookupCampaign, roomConfig, syncPlanToMailchimp, syncSummary, type StoredLink, type SyncRow } from './mailchimp';

export { FeedbackRoom, Registry } from './durable';

const TOKEN_TTL_S = 60 * 60 * 24 * 14; // 14 days
const MAX_SHOT_BYTES = 5 * 1024 * 1024;
// Stays under the 2 MB SQLite-in-DO per-value limit; a campaign plan is ~100 KB-1 MB.
const MAX_CAMPAIGN_BYTES = 1_800_000;
// Images pasted into the funnel editor go to Cloudflare Images (10 MB is the
// Images upload ceiling); plans then carry a link instead of base64.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// Dictation clips: the widget stops recording at 3 minutes (well under 1 MB of
// Opus); the cap only keeps a stray upload from reaching the model.
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo';
// Sets the style of the transcript (sentence case, punctuation), in the two
// languages reviewers dictate in, so it does not pull either toward the other.
const TRANSCRIBE_STYLE = 'Hello, here is my note. Bonjour, voici ma note.';
const IMAGE_EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/svg+xml': 'svg',
};
// Items API shape rules. Statuses are free strings by design — the vocabulary
// belongs to each client page, not the generic Worker.
const ITEM_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,119}$/;
const ITEM_STATUS_RE = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_ITEM_NOTE = 500;
const MAX_ITEM_BATCH = 200;

function itemEntry(value: unknown): { id: string; status: string; note: string } | null {
	if (!value || typeof value !== 'object') return null;
	const { id, status, note } = value as { id?: unknown; status?: unknown; note?: unknown };
	if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return null;
	if (typeof status !== 'string' || !ITEM_STATUS_RE.test(status)) return null;
	if (note !== undefined && (typeof note !== 'string' || note.length > MAX_ITEM_NOTE)) return null;
	return { id, status, note: typeof note === 'string' ? note : '' };
}

function corsHeaders(request: Request): Record<string, string> {
	return {
		'Access-Control-Allow-Origin': request.headers.get('Origin') ?? '*',
		'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
		'Access-Control-Allow-Headers': 'Authorization,Content-Type',
		'Access-Control-Max-Age': '86400',
		'Vary': 'Origin',
	};
}

function withCors(request: Request, response: Response): Response {
	const out = new Response(response.body, response);
	for (const [k, v] of Object.entries(corsHeaders(request))) out.headers.set(k, v);
	return out;
}

function splitList(v: string | undefined): string[] {
	return (v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

// Cloudflare Access decides who gets in at all; the Worker only assigns roles.
function roleFor(email: string, env: Env): Session['role'] {
	return splitList(env.OWNER_EMAILS).includes(email.toLowerCase()) ? 'owner' : 'reviewer';
}

// Human sessions come from the Access login flow, which stamps kind explicitly.
// Minted agent tokens stamp kind too; tokens from before the field default to
// the claude@ convention agents have always used.
function actorKind(session: Session): 'human' | 'agent' {
	if (session.kind === 'agent' || session.kind === 'human') return session.kind;
	return /^claude@/i.test(session.email) ? 'agent' : 'human';
}

// Whose private comments a session sees: its own, or for an AI code, the
// person who generated it.
function principalOf(session: Session): string {
	return (session.principal ?? session.email).toLowerCase();
}

// AI-code lifetimes offered in the widget's settings card.
const AGENT_TOKEN_DAYS = [1, 7, 30, 90];

function authorFrom(session: Session): { email: string; name: string; role: Session['role']; kind: 'human' | 'agent' } {
	return { email: session.email, name: session.name, role: session.role, kind: actorKind(session) };
}

async function sessionFrom(request: Request, env: Env): Promise<Session | null> {
	const header = request.headers.get('Authorization');
	const bearer = header?.startsWith('Bearer ') ? header.slice(7) : null;
	const token = bearer ?? new URL(request.url).searchParams.get('token');
	if (!token) return null;
	const session = await verifyToken(token, env.SESSION_SECRET);
	// AI codes from the widget carry an epoch; "revoke all my AI codes" bumps
	// the principal's epoch and every older code stops working. CLI-minted
	// tokens carry none and keep their fixed expiry.
	if (session && session.kind === 'agent' && typeof session.epoch === 'number') {
		const res = await registry(env).fetch(`https://registry/epoch?principal=${encodeURIComponent(principalOf(session))}`);
		const { epoch } = await res.json<{ epoch: number }>();
		if (epoch !== session.epoch) return null;
	}
	return session;
}

function json(data: unknown, status = 200): Response {
	return Response.json(data, { status });
}

function annotationAnchor(value: unknown): AnnotationAnchor | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const candidate = value as { id?: unknown; rect?: Record<string, unknown> };
	if (typeof candidate.id !== 'string' || !candidate.id.trim() || candidate.id.length > 180 || !candidate.rect) return undefined;
	const rect = candidate.rect;
	const values = [rect.left, rect.top, rect.width, rect.height];
	if (!values.every((item) => typeof item === 'number' && Number.isFinite(item))) return undefined;
	if ((rect.width as number) <= 0 || (rect.height as number) <= 0) return undefined;
	return {
		id: candidate.id.trim(),
		rect: {
			left: rect.left as number,
			top: rect.top as number,
			width: rect.width as number,
			height: rect.height as number,
		},
	};
}

// Caps keep a text-highlight comment's payload bounded: the quote, its local
// context, and the whole section's text (what AI consumers read) all truncate
// rather than reject, so a long selection still posts.
function textAnchorOf(value: unknown): TextAnchor | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const v = value as Record<string, unknown>;
	if (typeof v.selected !== 'string' || !v.selected.trim()) return undefined;
	const str = (x: unknown, cap: number): string | undefined => (typeof x === 'string' && x ? x.slice(0, cap) : undefined);
	return {
		selected: v.selected.slice(0, 2000),
		prefix: str(v.prefix, 300),
		suffix: str(v.suffix, 300),
		sectionText: str(v.sectionText, 8000),
		sectionId: str(v.sectionId, 180),
	};
}

const SHAPES = ['pick', 'rect', 'arrow', 'pen', 'point', 'move'] as const;
const CSS_PROP_RE = /^-{0,2}[a-z][a-z0-9-]{0,48}$/;
const EXTRA_KEYS = ['media', 'shape', 'el', 'styles', 'textEdit', 'marks', 'afterShot', 'refShot', 'extra'];
const MAX_MARKS = 16;

const str = (x: unknown, cap: number): string | undefined => (typeof x === 'string' && x.trim() ? x.slice(0, cap) : undefined);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const obj = (x: unknown): Record<string, unknown> | undefined =>
	(x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : undefined);

function elementInfoOf(value: unknown): ElementInfo | undefined {
	const e = obj(value);
	if (!e || typeof e.tag !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(e.tag)) return undefined;
	return { tag: e.tag, cls: str(e.cls, 200), text: str(e.text, 300) };
}

function stylesOf(value: unknown): CommentExtra['styles'] {
	if (!Array.isArray(value)) return undefined;
	const styles: NonNullable<CommentExtra['styles']> = [];
	for (const raw of value.slice(0, 32)) {
		const s = obj(raw);
		const to = str(s?.to, 300);
		if (!s || typeof s.prop !== 'string' || !CSS_PROP_RE.test(s.prop) || !to) continue;
		styles.push({ prop: s.prop, from: typeof s.from === 'string' ? s.from.slice(0, 300) : '', to });
	}
	return styles.length ? styles : undefined;
}

function textEditOf(value: unknown): CommentExtra['textEdit'] {
	const edit = obj(value);
	if (!edit || typeof edit.from !== 'string' || typeof edit.to !== 'string' || edit.from === edit.to) return undefined;
	return { from: edit.from.slice(0, 4000), to: edit.to.slice(0, 4000) };
}

// A mark's strokes: finite points, a bounded amount of them. Page pixels keep a
// tenth of a pixel; the marks of a video note are fractions of the frame
// (0..1) and keep four decimals.
function strokesOf(value: unknown, fractions = false): [number, number][][] {
	if (!Array.isArray(value)) return [];
	const k = fractions ? 1e4 : 10;
	const out: [number, number][][] = [];
	for (const stroke of value.slice(0, 64)) {
		if (!Array.isArray(stroke)) continue;
		const pts: [number, number][] = [];
		for (const p of stroke.slice(0, 4000)) {
			if (Array.isArray(p) && num(p[0]) !== undefined && num(p[1]) !== undefined) {
				pts.push([Math.round(p[0] * k) / k, Math.round(p[1] * k) / k]);
			}
		}
		if (pts.length) out.push(pts);
	}
	return out;
}

function marksOf(value: unknown, fractions = false): CommentMark[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const marks: CommentMark[] = [];
	for (const raw of value.slice(0, MAX_MARKS)) {
		const m = obj(raw);
		const shape = SHAPES.find((s) => s === m?.shape);
		const points = strokesOf(m?.points, fractions);
		if (!m || !shape || !points.length) continue;
		const mark: CommentMark = { shape, points };
		const anchor = annotationAnchor(m.anchor);
		if (anchor) mark.anchor = anchor;
		const el = elementInfoOf(m.el);
		if (el) mark.el = el;
		const styles = stylesOf(m.styles);
		if (styles) mark.styles = styles;
		const textEdit = textEditOf(m.textEdit);
		if (textEdit) mark.textEdit = textEdit;
		const mv = obj(m.move);
		const dx = num(mv?.dx), dy = num(mv?.dy);
		if (shape === 'move' && dx !== undefined && dy !== undefined && Math.abs(dx) < 1e5 && Math.abs(dy) < 1e5) {
			mark.move = { dx: Math.round(dx), dy: Math.round(dy) };
			const over = elementInfoOf(mv?.over);
			if (over) mark.move.over = over;
		}
		marks.push(mark);
	}
	return marks.length ? marks : undefined;
}

// Optional comment data (see CommentExtra). Everything truncates or drops
// rather than rejects: a comment always posts, with whatever part is valid.
function commentExtra(body: Record<string, unknown>): CommentExtra | undefined {
	const out: CommentExtra = {};

	const shape = SHAPES.find((s) => s === body.shape);
	if (shape) out.shape = shape;

	const m = obj(body.media);
	const mediaId = str(m?.id, 300), t = num(m?.t);
	if (m && mediaId && t !== undefined && t >= 0 && t <= 864_000) {
		const media: NonNullable<CommentExtra['media']> = { id: mediaId, t: Math.round(t * 1000) / 1000, kind: m.kind === 'stream' ? 'stream' : 'file' };
		const src = str(m.src, 2048), duration = num(m.duration), aspect = num(m.aspect), title = str(m.title, 200);
		if (src && /^https?:\/\//i.test(src)) media.src = src;
		if (duration !== undefined && duration > 0) media.duration = Math.round(duration * 1000) / 1000;
		if (aspect !== undefined && aspect > 0.05 && aspect < 20) media.aspect = Math.round(aspect * 10000) / 10000;
		if (title) media.title = title;
		// A note that covers a stretch: its out point, after the in point.
		const end = num(m.end);
		if (end !== undefined && end <= 864_000 && Math.round(end * 1000) / 1000 > media.t) media.end = Math.round(end * 1000) / 1000;
		// The frame rate the player measured: `t` and `end` then name frames.
		const fps = num(m.fps);
		if (fps !== undefined && fps >= 1 && fps <= 240) media.fps = Math.round(fps * 1000) / 1000;
		out.media = media;
	}

	const el = elementInfoOf(body.el);
	if (el) out.el = el;
	const styles = stylesOf(body.styles);
	if (styles) out.styles = styles;
	const textEdit = textEditOf(body.textEdit);
	if (textEdit) out.textEdit = textEdit;
	// On a video note the marks are fractions of the frame, like its points.
	const marks = marksOf(body.marks, !!out.media);
	if (marks) out.marks = marks;
	return Object.keys(out).length ? out : undefined;
}

function toBase64(bytes: Uint8Array): string {
	let bin = '';
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(bin);
}

function htmlPage(title: string, body: string, status = 200): Response {
	return new Response(
		`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:system-ui;max-width:560px;margin:12vh auto;padding:0 20px;color:#17161B">${body}</body></html>`,
		{ status, headers: { 'Content-Type': 'text/html;charset=utf-8' } }
	);
}

// Mirrors a plan's email messages into Mailchimp draft campaigns and persists
// the resulting link map back into the room. Fires after a successful publish
// (source names a version) and on the editor's Push button (source is the
// working draft). Both sources optionally narrow to one message — the editor
// scopes a publish made from a message's Present view to that message alone.
// Returns null when the room has no Mailchimp config. Publishes have already
// committed by the time this runs, so failures land in the rows, never in the
// HTTP status.
async function runMailchimpSync(
	env: Env,
	room: string,
	stub: DurableObjectStub,
	source: { versionId: string; emailId?: string } | { draft: true; emailId?: string },
	actor: { email: string; name: string; role: Session['role']; kind: 'human' | 'agent' }
): Promise<SyncRow[] | null> {
	const cfg = roomConfig(env, room);
	if (!cfg) return null;
	const fromVersion = 'versionId' in source;
	let rows: SyncRow[];
	try {
		const planRes = await stub.fetch(
			fromVersion ? `https://room/campaign/version?id=${source.versionId}` : 'https://room/campaign/draft'
		);
		if (!planRes.ok) return [{ emailId: '', action: 'error', error: fromVersion ? `published plan not found (${source.versionId})` : 'no shared draft to push yet' }];
		const { plan } = await planRes.json<{ plan: Parameters<typeof syncPlanToMailchimp>[0] }>();
		const linksRes = await stub.fetch('https://room/campaign/mailchimp');
		const { links } = await linksRes.json<{ links: Record<string, StoredLink> }>();
		rows = await syncPlanToMailchimp(plan, cfg, links, env.MAILCHIMP_API_KEY!, source.emailId);
	} catch (e) {
		rows = [{ emailId: '', action: 'error', error: e instanceof Error ? e.message : String(e) }];
	}
	const scope = fromVersion ? (source.emailId ? ` (only ${source.emailId})` : '') : ` (push${source.emailId ? ' ' + source.emailId : ''})`;
	await stub.fetch('https://room/campaign/mailchimp', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ rows, summary: `Mailchimp${scope}: ${syncSummary(rows)}`, actor }),
	});
	return rows;
}

const registry = (env: Env) => env.REGISTRY.get(env.REGISTRY.idFromName('index'));
const postJson = (body: unknown): RequestInit => ({
	method: 'POST',
	body: JSON.stringify(body),
	headers: { 'Content-Type': 'application/json' },
});

async function touchRegistry(env: Env, room: string, counts: RoomCounts): Promise<void> {
	await registry(env).fetch('https://registry/touch', postJson({ room, counts }));
}

// One room = one URL: the room a page tagged `room` lands in at `url`.
async function resolveRoom(env: Env, room: string, url: string): Promise<RoomBinding> {
	return (await registry(env).fetch('https://registry/resolve', postJson({ room, url }))).json<RoomBinding>();
}

// Registry rows carry public counts plus private counts per principal; each
// caller sees the public numbers plus their own private ones, never others'.
interface RegistryRow { open: number; total: number; private?: Record<string, [number, number]>; [k: string]: unknown }
function personalize(rows: RegistryRow[], principal: string): unknown[] {
	return rows.map(({ private: priv, ...r }) => {
		const [open, total] = priv?.[principal] ?? [0, 0];
		return { ...r, open: r.open + open, total: r.total + total };
	});
}

interface RawComment { id: string; page_url: string | null; has_shot: number; resolved: number; extra?: string | null }

// Every R2 object a comment owns, by file name: its shot and, once stored,
// its "after" shot and its reference image (both flagged in the extra column).
const shotFiles = (comments: RawComment[]): string[] => comments.flatMap((c) => [
	...(c.has_shot ? [`${c.id}.png`] : []),
	...(String(c.extra ?? '').includes('"afterShot":true') ? [`${c.id}.after.png`] : []),
	...(String(c.extra ?? '').includes('"refShot":true') ? [`${c.id}.ref.png`] : []),
]);
interface RawReply { comment_id: string }

// Splits a legacy room that collected comments from several pages: binds the
// slug to its home page, then moves every comment made on another page (with
// its replies and shot) into that page's child room. Campaign and items state
// never move. Re-running is safe: imports skip ids already present.
async function splitRoom(env: Env, slug: string, home: string | undefined, dryRun: boolean) {
	const src = env.ROOMS.get(env.ROOMS.idFromName(slug));
	const { comments, replies } = await (await src.fetch('https://room/export')).json<{ comments: RawComment[]; replies: RawReply[] }>();
	const family = await (await registry(env).fetch(`https://registry/family?room=${encodeURIComponent(slug)}`))
		.json<{ rooms: { room: string; url: string; parent: string | null; pageUrl: string }[] }>();
	const own = family.rooms.find((r) => r.room === slug);
	if (own?.parent) return { error: `${slug} is a child room of ${own.parent}; split the slug instead` };
	const groups = new Map<string, { url: string; comments: RawComment[] }>();
	for (const c of comments) {
		const key = c.page_url ? urlKey(c.page_url) : null;
		if (!key) continue;
		const g = groups.get(key) ?? { url: stripHash(c.page_url as string), comments: [] };
		g.comments.push(c);
		groups.set(key, g);
	}
	// Home: as told, else the existing binding, else the most-commented page,
	// else the last page the room recorded.
	const busiest = [...groups].sort((a, b) => b[1].comments.length - a[1].comments.length)[0]?.[0];
	const homeKey = (home && urlKey(home)) || own?.url || busiest || (own?.pageUrl ? urlKey(own.pageUrl) : null);
	if (!homeKey) return { room: slug, home: null, stay: comments.length, moves: [] };
	const homeUrl = home ? stripHash(home)
		: groups.get(homeKey)?.url ?? (own?.pageUrl && urlKey(own.pageUrl) === homeKey ? stripHash(own.pageUrl) : `https://${homeKey}`);
	groups.delete(homeKey);
	const moving = [...groups].reduce((n, [, g]) => n + g.comments.length, 0);
	const plan = { room: slug, home: homeKey, stay: comments.length - moving };
	if (dryRun) {
		return { ...plan, dryRun: true, moves: [...groups].map(([key, g]) => ({ url: key, count: g.comments.length, room: childRoomName(slug, homeKey, key) })) };
	}
	await registry(env).fetch('https://registry/bind', postJson({ room: slug, url: homeUrl }));
	const moves = [];
	for (const [key, g] of groups) {
		const { room: target } = await resolveRoom(env, slug, g.url);
		const ids = new Set(g.comments.map((c) => c.id));
		const dst = env.ROOMS.get(env.ROOMS.idFromName(target));
		const imported = await dst.fetch('https://room/import', postJson({ comments: g.comments, replies: replies.filter((r) => ids.has(r.comment_id)) }));
		await touchRegistry(env, target, await imported.json<RoomCounts>());
		const shots = shotFiles(g.comments);
		for (const name of shots) {
			const obj = await env.SHOTS.get(`${slug}/${name}`);
			if (obj) await env.SHOTS.put(`${target}/${name}`, await obj.arrayBuffer(), { httpMetadata: { contentType: 'image/png' } });
		}
		const purged = await src.fetch('https://room/purge', postJson({ ids: [...ids], pageUrl: homeUrl }));
		await touchRegistry(env, slug, await purged.json<RoomCounts>());
		await Promise.all(shots.map((name) => env.SHOTS.delete(`${slug}/${name}`)));
		moves.push({ url: key, count: g.comments.length, room: target });
	}
	return { ...plan, moves };
}

// The reverse of splitRoom, for an app that moved its views from paths to the
// hash (the funnel editor: /emails/<slug> became /emails/#item=<slug>): each
// named child room's comments land in the slug's room with their page_url set
// to the view's new address, replies and shots with them. The caller names
// every move and its new address; nothing is inferred here. Ids, authors,
// timestamps and resolution travel unchanged; a #number already taken in the
// slug's room is renumbered by the import. Re-running is safe.
async function mergeRooms(env: Env, slug: string, moves: { from: string; pageUrl: string }[], dryRun: boolean) {
	const family = await (await registry(env).fetch(`https://registry/family?room=${encodeURIComponent(slug)}`))
		.json<{ rooms: { room: string; url: string; parent: string | null; pageUrl: string }[] }>();
	const own = family.rooms.find((r) => r.room === slug);
	if (!own || own.parent) return { error: `${slug} is not a slug room` };
	const home = own.url || (own.pageUrl ? urlKey(own.pageUrl) : null);
	if (!home) return { error: `${slug} is not bound to a page` };
	const dst = env.ROOMS.get(env.ROOMS.idFromName(slug));
	const done = [];
	for (const m of moves) {
		const child = family.rooms.find((r) => r.room === m.from);
		if (!child || child.parent !== slug) {
			done.push({ from: m.from, error: `not a child room of ${slug}` });
			continue;
		}
		if (urlKey(m.pageUrl) !== home) {
			done.push({ from: m.from, error: `${m.pageUrl} is not a view of ${home}` });
			continue;
		}
		const src = env.ROOMS.get(env.ROOMS.idFromName(m.from));
		const { comments, replies } = await (await src.fetch('https://room/export')).json<{ comments: RawComment[]; replies: RawReply[] }>();
		const shots = shotFiles(comments);
		const row = {
			from: m.from, url: child.url, pageUrl: m.pageUrl,
			count: comments.length, open: comments.filter((c) => !c.resolved).length, replies: replies.length, shots: shots.length,
		};
		done.push(row);
		if (dryRun || !comments.length) continue;
		const imported = await dst.fetch('https://room/import', postJson({ comments: comments.map((c) => ({ ...c, page_url: m.pageUrl })), replies }));
		await touchRegistry(env, slug, await imported.json<RoomCounts>());
		for (const name of shots) {
			const obj = await env.SHOTS.get(`${m.from}/${name}`);
			if (obj) await env.SHOTS.put(`${slug}/${name}`, await obj.arrayBuffer(), { httpMetadata: { contentType: 'image/png' } });
		}
		const purged = await src.fetch('https://room/purge', postJson({ ids: comments.map((c) => c.id), pageUrl: child.pageUrl }));
		await touchRegistry(env, m.from, await purged.json<RoomCounts>());
		await Promise.all(shots.map((name) => env.SHOTS.delete(`${m.from}/${name}`)));
	}
	return { room: slug, home, dryRun, moves: done };
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;

		try {
			// ---------- Auth flow ----------
			// /auth/login sits behind a Cloudflare Access application (path-scoped).
			// Access runs its email-code login before the request ever reaches us,
			// then attaches a signed identity JWT that we verify against team certs.
			// A server started by `npm run local` has no Access: see local.ts.
			if (path === '/auth/login') {
				const target = parseRedirect(url.searchParams.get('redirect') ?? url.origin + '/', url.origin);
				if (!target) return htmlPage('Gribou', '<p>Invalid redirect.</p>', 400);
				let email: string | null;
				let localName = '';
				if (localMode(env)) {
					// Local mode (local.ts): no Access. The person at this computer
					// signs in, and only at this computer's own address.
					if (!isLoopback(url)) {
						return htmlPage('Gribou', '<p>This Gribou server runs in local mode. Open it at 127.0.0.1 or localhost, on the computer it runs on.</p>', 403);
					}
					({ email, name: localName } = localPerson(env));
				} else {
					if (!env.CF_TEAM_DOMAIN || !env.CF_ACCESS_AUD) {
						return htmlPage('Gribou', '<p>Auth is not configured yet (missing Access team domain / AUD).</p>', 503);
					}
					email = await verifyAccessJwt(request, env.CF_TEAM_DOMAIN, env.CF_ACCESS_AUD);
				}
				if (!email) {
					return htmlPage(
						'Gribou — sign-in failed',
						'<h2>Sign-in failed</h2><p>Your Access session could not be verified. Go back to the page you were reviewing and try again.</p>',
						401
					);
				}
				// The token goes to the page named in `redirect`, and anyone can build
				// that link. A site this person has not signed in on before asks first
				// (see login.ts); their Continue is remembered for that site.
				if (!target.self) {
					const site = `https://registry/login-site?email=${encodeURIComponent(email.toLowerCase())}&origin=${encodeURIComponent(target.origin)}`;
					if (await verifyConfirm(env.SESSION_SECRET, url.searchParams.get('confirm') ?? '', email, target.origin)) {
						await registry(env).fetch(site, { method: 'POST' });
					} else if (!(await (await registry(env).fetch(site)).json<{ known: boolean }>()).known) {
						return confirmPage(target, email, await signConfirm(env.SESSION_SECRET, email, target.origin), TOKEN_TTL_S / 86400);
					}
				}
				const name = localName || email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
				const token = await signToken(
					{ email, name, role: localMode(env) ? 'owner' : roleFor(email, env), kind: 'human', exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_S },
					env.SESSION_SECRET
				);
				return Response.redirect(target.href + '#annotate_token=' + token, 302);
			}

			// ---------- API (CORS, Bearer auth) ----------
			if (path.startsWith('/api/')) {
				if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });

				const session = await sessionFrom(request, env);
				if (!session) {
					// Public unauthenticated READ of item statuses, only for rooms
					// allowlisted in PUBLIC_ITEM_ROOMS. Actor emails are redacted;
					// writes and the audit trail stay behind auth.
					const publicItems = request.method === 'GET' && path.match(/^\/api\/rooms\/([a-z0-9._-]+)\/items$/);
					if (publicItems && splitList(env.PUBLIC_ITEM_ROOMS).includes(publicItems[1])) {
						const stub = env.ROOMS.get(env.ROOMS.idFromName(publicItems[1]));
						return withCors(request, await stub.fetch('https://room/items?public=1'));
					}
					return withCors(request, json({ error: 'unauthorized' }, 401));
				}

				if (path === '/api/me') {
					return withCors(request, json({
						email: session.email, name: session.name, role: session.role, kind: actorKind(session), principal: principalOf(session),
					}));
				}

				// Dictation: the widget's microphone clip in, its text out. Any
				// signed-in session; the audio is transcribed and never stored.
				if (path === '/api/transcribe' && request.method === 'POST') {
					// No Workers AI binding (local mode, or a deployment without it).
					if (!env.AI) return withCors(request, json({ error: 'dictation is not set up on this server' }, 501));
					if (Number(request.headers.get('Content-Length') ?? '0') > MAX_AUDIO_BYTES) {
						return withCors(request, json({ error: 'recording too long' }, 413));
					}
					const bytes = new Uint8Array(await request.arrayBuffer());
					if (!bytes.byteLength) return withCors(request, json({ error: 'empty recording' }, 400));
					if (bytes.byteLength > MAX_AUDIO_BYTES) return withCors(request, json({ error: 'recording too long' }, 413));
					const lang = url.searchParams.get('lang') ?? '';
					try {
						const out = await env.AI.run(TRANSCRIBE_MODEL, {
							audio: toBase64(bytes),
							vad_filter: true,
							// Without a punctuated lead-in the model sometimes returns a
							// lowercase run with no punctuation for the very same clip.
							initial_prompt: TRANSCRIBE_STYLE,
							...(/^[a-z]{2}$/.test(lang) ? { language: lang } : {}),
						}) as { text?: string };
						return withCors(request, json({ text: (out.text ?? '').trim() }));
					} catch (error) {
						console.error('transcription failed', bytes.byteLength, error instanceof Error ? error.message : String(error));
						return withCors(request, json({ error: 'transcription failed' }, 502));
					}
				}

				// AI codes: a person mints a token for their own AI. It carries their
				// role, reads their private comments, and posts as "<name>'s AI". Only
				// humans mint; an AI cannot mint more AIs.
				if (path === '/api/agent-token' && request.method === 'POST') {
					if (actorKind(session) !== 'human') return withCors(request, json({ error: 'only people can create AI codes' }, 403));
					const b = await request.json<{ days?: unknown }>().catch(() => ({ days: undefined }));
					const days = AGENT_TOKEN_DAYS.includes(Number(b.days)) ? Number(b.days) : 30;
					const principal = principalOf(session);
					const { epoch } = await (await registry(env).fetch(`https://registry/epoch?principal=${encodeURIComponent(principal)}`)).json<{ epoch: number }>();
					const exp = Math.floor(Date.now() / 1000) + days * 86400;
					const name = `${session.name}'s AI`;
					const token = await signToken({ email: session.email, name, role: session.role, kind: 'agent', principal, epoch, exp }, env.SESSION_SECRET);
					return withCors(request, json({ token, name, role: session.role, exp }));
				}
				if (path === '/api/agent-token/revoke' && request.method === 'POST') {
					if (actorKind(session) !== 'human') return withCors(request, json({ error: 'only people can revoke AI codes' }, 403));
					const res = await registry(env).fetch('https://registry/epoch/bump', postJson({ principal: principalOf(session) }));
					return withCors(request, json({ ok: true, ...(await res.json<{ epoch: number }>()) }));
				}

				if (path === '/api/index') {
					if (session.role !== 'owner') return withCors(request, json({ error: 'owners only' }, 403));
					const { rooms } = await (await registry(env).fetch('https://registry/list')).json<{ rooms: RegistryRow[] }>();
					return withCors(request, json({ rooms: personalize(rooms, principalOf(session)) }));
				}

				// The widget's room for the page it runs on: its data-room slug when
				// the slug belongs to this URL, else the slug's child room for it.
				// No room (the extension's widget) = the room already bound to the URL.
				if (path === '/api/resolve' && request.method === 'POST') {
					const b = await request.json<{ room?: unknown; url?: unknown }>();
					b.room ??= '';
					if (typeof b.room !== 'string' || (b.room && !ROOM_RE.test(b.room)) || typeof b.url !== 'string' || b.url.length > 2048) {
						return withCors(request, json({ error: 'invalid room or url' }, 400));
					}
					return withCors(request, json(await resolveRoom(env, b.room, b.url)));
				}

				// One-off migration of a multi-page room. Dry run unless dryRun:false.
				if (path === '/api/admin/split' && request.method === 'POST') {
					if (session.role !== 'owner') return withCors(request, json({ error: 'owners only' }, 403));
					const b = await request.json<{ room?: unknown; home?: unknown; dryRun?: unknown }>();
					if (typeof b.room !== 'string' || !ROOM_RE.test(b.room)) return withCors(request, json({ error: 'invalid room' }, 400));
					const home = typeof b.home === 'string' && b.home ? b.home : undefined;
					return withCors(request, json(await splitRoom(env, b.room, home, b.dryRun !== false)));
				}

				// One-off migration the other way: child rooms back into their slug,
				// each with the address its comments now belong to. Dry run unless
				// dryRun:false. See scripts/merge-rooms.mjs.
				if (path === '/api/admin/merge' && request.method === 'POST') {
					if (session.role !== 'owner') return withCors(request, json({ error: 'owners only' }, 403));
					const b = await request.json<{ room?: unknown; moves?: unknown; dryRun?: unknown }>();
					if (typeof b.room !== 'string' || !ROOM_RE.test(b.room)) return withCors(request, json({ error: 'invalid room' }, 400));
					const moves = Array.isArray(b.moves) ? b.moves : [];
					const valid = moves.length > 0 && moves.length <= 50 && moves.every((m) => {
						const move = m as { from?: unknown; pageUrl?: unknown } | null;
						return typeof move?.from === 'string' && ROOM_RE.test(move.from)
							&& typeof move.pageUrl === 'string' && move.pageUrl.length <= 2048 && urlKey(move.pageUrl) !== null;
					});
					if (!valid) return withCors(request, json({ error: 'moves must be 1-50 entries of {from, pageUrl}' }, 400));
					return withCors(request, json(await mergeRooms(env, b.room, moves as { from: string; pageUrl: string }[], b.dryRun !== false)));
				}

				const roomMatch = path.match(/^\/api\/rooms\/([a-z0-9._-]+)(\/.*)$/);
				if (!roomMatch) return withCors(request, json({ error: 'not found' }, 404));
				const [, room, rest] = roomMatch;
				const stub = env.ROOMS.get(env.ROOMS.idFromName(room));

				// A slug and its per-URL child rooms, with each one's page and counts.
				// Open to any session (reviewer agents cannot read /api/index).
				if (rest === '/family' && request.method === 'GET') {
					const fam = await (await registry(env).fetch(`https://registry/family?room=${encodeURIComponent(room)}`))
						.json<{ root: string; rooms: RegistryRow[] }>();
					return withCors(request, json({ root: fam.root, rooms: personalize(fam.rooms, principalOf(session)) }));
				}

				// WebSocket upgrade for live sync — auth already validated via ?token=
				if (rest === '/ws') {
					if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
					return stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket' } });
				}

				// Screenshots to/from R2
				// <id>.png = the page as the reviewer saw it; <id>.after.png = the
				// same view with the comment's proposed change on (moves, styles);
				// <id>.ref.png = an image the reviewer attached as a reference.
				const shotMatch = rest.match(/^\/shots\/([\w-]+)(\.after|\.ref)?\.png$/);
				if (shotMatch) {
					const kind = (shotMatch[2] ?? '').slice(1);
					const key = `${room}/${shotMatch[1]}${shotMatch[2] ?? ''}.png`;
					const seen = await stub.fetch(`https://room/comments/${shotMatch[1]}/visible?viewer=${encodeURIComponent(principalOf(session))}`);
					if (!seen.ok) return withCors(request, json({ error: 'not found' }, 404));
					if (request.method === 'POST') {
						const len = Number(request.headers.get('Content-Length') ?? '0');
						if (!len || len > MAX_SHOT_BYTES) return withCors(request, json({ error: 'shot too large' }, 413));
						await env.SHOTS.put(key, request.body, { httpMetadata: { contentType: 'image/png' } });
						await stub.fetch(`https://room/comments/${shotMatch[1]}/shot${kind ? `?kind=${kind}` : ''}`, { method: 'POST' });
						return withCors(request, json({ ok: true }));
					}
					const obj = await env.SHOTS.get(key);
					if (!obj) return withCors(request, json({ error: 'not found' }, 404));
					return withCors(
						request,
						new Response(obj.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' } })
					);
				}

				// Image upload for the funnel editor: raw bytes in, a public
				// imagedelivery.net link out. Any signed-in session, like draft saves.
				// The id is content-addressed, so a retried or re-pasted image
				// answers with its first upload instead of storing a copy.
				if (rest === '/images' && request.method === 'POST') {
					// No Cloudflare Images binding (local mode, or a deployment without it).
					if (!env.IMAGES) return withCors(request, json({ error: 'image upload is not set up on this server' }, 501));
					const type =(request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
					const ext = IMAGE_EXT[type];
					if (!ext) return withCors(request, json({ error: `unsupported image type ${type || '(none)'}` }, 415));
					const declared = Number(request.headers.get('Content-Length') ?? '0');
					if (declared > MAX_IMAGE_BYTES) return withCors(request, json({ error: 'image too large (10 MB max)' }, 413));
					const bytes = await request.arrayBuffer();
					if (!bytes.byteLength) return withCors(request, json({ error: 'empty image' }, 400));
					if (bytes.byteLength > MAX_IMAGE_BYTES) return withCors(request, json({ error: 'image too large (10 MB max)' }, 413));
					const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
					const hash = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
					const id = `annotate/${room}/${hash}`;
					const author = authorFrom(session);
					try {
						const meta = (await env.IMAGES.hosted.image(id).details())
							?? (await env.IMAGES.hosted.upload(bytes, {
								id,
								filename: `${hash}.${ext}`,
								metadata: { room, by: author.email },
								creator: author.email,
							}));
						const url = meta.variants.find((v) => v.endsWith('/public')) ?? meta.variants[0];
						if (!url) return withCors(request, json({ error: 'image stored without a delivery URL' }, 502));
						return withCors(request, json({ id: meta.id, url, bytes: bytes.byteLength }));
					} catch (error) {
						console.error('image upload failed', room, type, bytes.byteLength, error instanceof Error ? error.message : String(error));
						return withCors(request, json({ error: 'image upload failed' }, 502));
					}
				}

				// Campaign state for the funnel editor: shared draft + saved versions +
				// the published-version pointer. Reads, draft saves, and version saves
				// take any signed-in session; moving the published pointer is an owner
				// act. Legacy publish bodies carrying a plan still save-and-point.
				if (rest === '/campaign' && request.method === 'GET') {
					return withCors(request, await stub.fetch('https://room/campaign'));
				}
				// Draft alone (plan + revision + updatedAt/updatedBy) — the live-sync
				// re-check after a 'campaign' WebSocket ping, without the versions.
				if (rest === '/campaign/draft' && request.method === 'GET') {
					return withCors(request, await stub.fetch('https://room/campaign/draft'));
				}
				if (rest === '/campaign/notes' && request.method === 'POST') {
					const body = await request.json<{ versionId?: unknown; text?: unknown }>();
					if (typeof body.versionId !== 'string' || !/^v\d+$/.test(body.versionId)) {
						return withCors(request, json({ error: 'invalid version' }, 400));
					}
					if (typeof body.text !== 'string' || !body.text.trim()) return withCors(request, json({ error: 'invalid note' }, 400));
					const res = await stub.fetch('https://room/campaign/notes', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ versionId: body.versionId, text: body.text.trim(), author: authorFrom(session) }),
					});
					return withCors(request, res);
				}
				if (rest === '/campaign/event' && request.method === 'POST') {
					const body = await request.json<{ type?: unknown; versionId?: unknown }>();
					if (body.type !== 'restore') return withCors(request, json({ error: 'unknown event type' }, 400));
					const res = await stub.fetch('https://room/campaign/event', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							type: body.type,
							versionId: typeof body.versionId === 'string' ? body.versionId : '',
							author: authorFrom(session),
						}),
					});
					return withCors(request, res);
				}
				// Approve one message end to end: save the plan (already carrying the
				// message's approved stamp) as a version, publish that version, and
				// mirror that message alone into its Mailchimp draft campaign. Any
				// signed-in session — approval is how a client reviewer signs off,
				// so it cannot be owner-only like a bare publish. The blast radius
				// stays a draft campaign; scheduling and sending stay manual.
				if (rest === '/campaign/approve' && request.method === 'POST') {
					const raw = await request.text();
					if (raw.length > MAX_CAMPAIGN_BYTES) return withCors(request, json({ error: 'campaign too large' }, 413));
					let body: { plan?: unknown; baseRevision?: unknown; emailId?: unknown; comment?: unknown };
					try {
						body = JSON.parse(raw) as typeof body;
					} catch {
						return withCors(request, json({ error: 'invalid json' }, 400));
					}
					const emailId = typeof body.emailId === 'string' ? body.emailId.trim() : '';
					if (!emailId) return withCors(request, json({ error: 'invalid emailId' }, 400));
					const emails = (body.plan as { emails?: unknown } | null)?.emails;
					if (!Array.isArray(emails)) return withCors(request, json({ error: 'invalid plan' }, 400));
					const target = emails.find((e) => (e as { id?: unknown } | null)?.id === emailId) as { status?: unknown } | undefined;
					if (!target) return withCors(request, json({ error: `${emailId} is not in the plan` }, 400));
					if (target.status !== 'approved') return withCors(request, json({ error: `${emailId} is not marked approved in the plan` }, 400));
					const author = authorFrom(session);
					const comment = typeof body.comment === 'string' && body.comment.trim() ? body.comment.slice(0, 2000) : `Approved ${emailId}`;
					const res = await stub.fetch('https://room/campaign/approve', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							plan: body.plan,
							baseRevision: typeof body.baseRevision === 'number' ? body.baseRevision : 0,
							author,
							comment,
						}),
					});
					if (!res.ok) return withCors(request, res);
					const out = await res.json<Record<string, unknown>>();
					const versionId = typeof out.published === 'string' ? out.published : '';
					const mailchimpSync = versionId ? await runMailchimpSync(env, room, stub, { versionId, emailId }, author) : null;
					return withCors(request, json(mailchimpSync ? { ...out, mailchimpSync } : out));
				}

				if ((rest === '/campaign/draft' || rest === '/campaign/save' || rest === '/campaign/publish') && request.method === 'POST') {
					if (rest === '/campaign/publish' && session.role !== 'owner') {
						return withCors(request, json({ error: 'owners only' }, 403));
					}
					const raw = await request.text();
					if (raw.length > MAX_CAMPAIGN_BYTES) return withCors(request, json({ error: 'campaign too large' }, 413));
					let body: { plan?: unknown; baseRevision?: unknown; versionId?: unknown; comment?: unknown; emailId?: unknown };
					try {
						body = JSON.parse(raw) as typeof body;
					} catch {
						return withCors(request, json({ error: 'invalid json' }, 400));
					}
					const author = authorFrom(session);
					const comment = typeof body.comment === 'string' ? body.comment.slice(0, 2000) : '';
					if (rest === '/campaign/publish' && typeof body.versionId === 'string') {
						if (!/^v\d+$/.test(body.versionId)) return withCors(request, json({ error: 'invalid version' }, 400));
						const res = await stub.fetch(`https://room${rest}`, {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ versionId: body.versionId, author, comment }),
						});
						if (!res.ok) return withCors(request, res);
						const published = await res.json<Record<string, unknown>>();
						// Optional emailId scopes the Mailchimp mirror to one message —
						// sent when the publish came from a message's Present view.
						const scopeId = typeof body.emailId === 'string' && body.emailId.trim() ? body.emailId.trim() : undefined;
						const mailchimpSync = await runMailchimpSync(env, room, stub, { versionId: body.versionId, emailId: scopeId }, author);
						return withCors(request, json(mailchimpSync ? { ...published, mailchimpSync } : published));
					}
					const plan = body.plan;
					if (!plan || typeof plan !== 'object' || !Array.isArray((plan as { emails?: unknown }).emails)) {
						return withCors(request, json({ error: 'invalid plan' }, 400));
					}
					const res = await stub.fetch(`https://room${rest}`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							plan,
							baseRevision: typeof body.baseRevision === 'number' ? body.baseRevision : 0,
							author,
							comment,
						}),
					});
					if (rest !== '/campaign/publish' || !res.ok) return withCors(request, res);
					// Legacy save-and-point publish: the DO response names the version.
					const out = await res.json<Record<string, unknown>>();
					const versionId = typeof out.published === 'string' ? out.published : '';
					const mailchimpSync = versionId ? await runMailchimpSync(env, room, stub, { versionId }, author) : null;
					return withCors(request, json(mailchimpSync ? { ...out, mailchimpSync } : out));
				}

				// On-demand push from the editor: mirror the shared working draft
				// (one message, or all of them) into Mailchimp draft campaigns
				// without waiting for a publish. Any signed-in session — the same
				// guardrails as the publish sync apply, so the blast radius is a
				// draft campaign; sending stays a human act in Mailchimp.
				if (rest === '/campaign/mailchimp/push' && request.method === 'POST') {
					const body = await request.json<{ emailId?: unknown }>().catch(() => ({}) as { emailId?: unknown });
					const emailId = typeof body.emailId === 'string' && body.emailId.trim() ? body.emailId.trim() : undefined;
					const rows = await runMailchimpSync(env, room, stub, { draft: true, emailId }, authorFrom(session));
					if (!rows) return withCors(request, json({ error: 'Mailchimp is not configured for this room' }, 503));
					const linksRes = await stub.fetch('https://room/campaign/mailchimp');
					const { links } = await linksRes.json<{ links: Record<string, unknown> }>();
					return withCors(request, json({ rows, links }));
				}

				// Read-only pull of one message's linked campaign settings, so the
				// editor can show the live Mailchimp status and adopt subject or
				// preview edits made on the Mailchimp side.
				if (rest === '/campaign/mailchimp/fetch' && request.method === 'POST') {
					const body = await request.json<{ emailId?: unknown }>();
					if (typeof body.emailId !== 'string' || !body.emailId.trim()) {
						return withCors(request, json({ error: 'invalid emailId' }, 400));
					}
					if (!roomConfig(env, room)) return withCors(request, json({ error: 'Mailchimp is not configured for this room' }, 503));
					const linksRes = await stub.fetch('https://room/campaign/mailchimp');
					const { links } = await linksRes.json<{ links: Record<string, { campaignId?: string }> }>();
					const link = links[body.emailId.trim()];
					if (!link?.campaignId) return withCors(request, json({ error: 'no campaign linked yet — push or publish first' }, 404));
					try {
						const campaign = await fetchCampaignSettings(env.MAILCHIMP_API_KEY!, link.campaignId);
						return withCors(request, json({ campaign }));
					} catch (e) {
						return withCors(request, json({ error: `campaign fetch failed: ${e instanceof Error ? e.message : String(e)}` }, 502));
					}
				}

				// Manual campaign link/unlink for one message ("Link existing
				// campaign id…" in the editor Inspector). Owner act, like publish.
				if (rest === '/campaign/mailchimp/link' && request.method === 'POST') {
					if (session.role !== 'owner') return withCors(request, json({ error: 'owners only' }, 403));
					const body = await request.json<{ emailId?: unknown; campaignId?: unknown }>();
					if (typeof body.emailId !== 'string' || !body.emailId.trim()) {
						return withCors(request, json({ error: 'invalid emailId' }, 400));
					}
					const emailId = body.emailId.trim();
					const author = authorFrom(session);
					if (body.campaignId === null || body.campaignId === '') {
						const res = await stub.fetch('https://room/campaign/mailchimp', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ remove: [emailId], summary: `Mailchimp: unlinked ${emailId}`, actor: author }),
						});
						return withCors(request, res);
					}
					if (typeof body.campaignId !== 'string' || !/^[a-z0-9]{6,20}$/i.test(body.campaignId.trim())) {
						return withCors(request, json({ error: 'invalid campaignId' }, 400));
					}
					if (!env.MAILCHIMP_API_KEY) return withCors(request, json({ error: 'Mailchimp is not configured' }, 503));
					let info;
					try {
						info = await lookupCampaign(env.MAILCHIMP_API_KEY, body.campaignId.trim());
					} catch (e) {
						return withCors(
							request,
							json({ error: `campaign lookup failed: ${e instanceof Error ? e.message : String(e)}` }, 404)
						);
					}
					const res = await stub.fetch('https://room/campaign/mailchimp', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							rows: [{
								emailId,
								action: 'linked',
								campaignId: info.campaignId,
								webId: info.webId,
								dc: info.dc,
								campaignType: info.type,
							}],
							summary: `Mailchimp: linked ${emailId} → ${info.campaignId}`,
							actor: author,
						}),
					});
					const { links } = await res.json<{ links: Record<string, unknown> }>();
					return withCors(request, json({ ok: true, link: links[emailId] ?? null }));
				}

				// Item statuses (generic review pipeline). Public unauthenticated
				// reads for allowlisted rooms are handled above the auth gate; here
				// every caller has a session, so the payload keeps actor emails and
				// may include the audit trail.
				if (rest === '/items' && request.method === 'GET') {
					const events = url.searchParams.get('events') === '1' ? '?events=1' : '';
					return withCors(request, await stub.fetch('https://room/items' + events));
				}
				// Single-item verdict (any signed-in session). Actor comes from the
				// session, never the body. Forwarded as a batch of one.
				const itemStatusMatch = rest.match(/^\/items\/([^/]+)\/status$/);
				if (itemStatusMatch && request.method === 'POST') {
					const body = await request.json<{ status?: unknown; note?: unknown }>();
					const entry = itemEntry({ id: itemStatusMatch[1], status: body.status, note: body.note });
					if (!entry) return withCors(request, json({ error: 'invalid item' }, 400));
					const res = await stub.fetch('https://room/items', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ items: [entry], actor: authorFrom(session) }),
					});
					return withCors(request, res);
				}
				// Batch upsert for agent submit/seed flows.
				if (rest === '/items' && request.method === 'POST') {
					const body = await request.json<{ items?: unknown }>();
					if (!Array.isArray(body.items) || !body.items.length || body.items.length > MAX_ITEM_BATCH) {
						return withCors(request, json({ error: `items must be 1-${MAX_ITEM_BATCH} entries` }, 400));
					}
					const entries: { id: string; status: string; note: string }[] = [];
					for (const raw of body.items) {
						const entry = itemEntry(raw);
						if (!entry) return withCors(request, json({ error: 'invalid item entry' }, 400));
						entries.push(entry);
					}
					const res = await stub.fetch('https://room/items', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ items: entries, actor: authorFrom(session) }),
					});
					return withCors(request, res);
				}
				// Reset / typo cleanup — owner act, like campaign publish.
				const itemDeleteMatch = rest.match(/^\/items\/([^/]+)\/delete$/);
				if (itemDeleteMatch && request.method === 'POST') {
					if (session.role !== 'owner') return withCors(request, json({ error: 'owners only' }, 403));
					if (!ITEM_ID_RE.test(itemDeleteMatch[1])) return withCors(request, json({ error: 'invalid id' }, 400));
					const res = await stub.fetch(`https://room/items/${itemDeleteMatch[1]}/delete`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ actor: authorFrom(session) }),
					});
					return withCors(request, res);
				}

				// Comment routes proxied to the room DO
				if (rest === '/comments' && request.method === 'GET') {
					return withCors(request, await stub.fetch(`https://room/comments?viewer=${encodeURIComponent(principalOf(session))}`));
				}
				if (rest === '/comments' && request.method === 'POST') {
					const body = await request.json<Record<string, unknown>>();
					if (typeof body.text !== 'string' || !body.text.trim() || !Array.isArray(body.points)) {
						return withCors(request, json({ error: 'invalid comment' }, 400));
					}
					const anchor = annotationAnchor(body.anchor);
					if (anchor) body.anchor = anchor;
					else delete body.anchor;
					const textAnchor = textAnchorOf(body.textAnchor);
					if (textAnchor) body.textAnchor = textAnchor;
					else delete body.textAnchor;
					const extra = commentExtra(body);
					for (const key of EXTRA_KEYS) delete body[key];
					if (extra) body.extra = extra;
					if (typeof body.pageUrl !== 'string' || body.pageUrl.length > 2048) delete body.pageUrl;
					// The widget sends both; a script or an AI may leave them out. The pin
					// then sits on the first point drawn.
					const isPoint = (p: unknown): p is [number, number] =>
						Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]);
					if (!isPoint(body.pin)) {
						const first: unknown = isPoint(body.points[0]) ? body.points[0] : Array.isArray(body.points[0]) ? body.points[0][0] : null;
						body.pin = isPoint(first) ? [first[0], first[1]] : [0, 0];
					}
					if (typeof body.viewportW !== 'number' || !Number.isFinite(body.viewportW)) body.viewportW = 0;
					body.id = crypto.randomUUID();
					body.author = { email: session.email, name: session.name, role: session.role };
					body.visibility = body.visibility === 'private' ? 'private' : 'public';
					body.principal = principalOf(session);
					// One room = one URL: whatever room the caller addressed, the comment
					// is filed in the room bound to the page it was made on.
					const target = typeof body.pageUrl === 'string' ? (await resolveRoom(env, room, body.pageUrl)).room : room;
					const dst = target === room ? stub : env.ROOMS.get(env.ROOMS.idFromName(target));
					const res = await dst.fetch('https://room/comments', { method: 'POST', body: JSON.stringify(body) });
					const counts = await res.json<RoomCounts>();
					ctx.waitUntil(touchRegistry(env, target, counts));
					return withCors(request, json({ ok: true, id: body.id, room: target }));
				}
				const replyMatch = rest.match(/^\/comments\/([\w-]+)\/replies$/);
				if (replyMatch && request.method === 'POST') {
					const body = await request.json<{ text?: string }>();
					if (typeof body.text !== 'string' || !body.text.trim()) return withCors(request, json({ error: 'invalid reply' }, 400));
					const res = await stub.fetch(`https://room/comments/${replyMatch[1]}/replies`, {
						method: 'POST',
						body: JSON.stringify({
							id: crypto.randomUUID(),
							text: body.text,
							author: { email: session.email, name: session.name, role: session.role },
							viewer: principalOf(session),
						}),
					});
					if (!res.ok) return withCors(request, json({ error: 'not found' }, 404));
					ctx.waitUntil(touchRegistry(env, room, await res.json<RoomCounts>()));
					return withCors(request, json({ ok: true }));
				}
				const cActMatch = rest.match(/^\/comments\/([\w-]+)\/(edit|delete)$/);
				if (cActMatch && request.method === 'POST') {
					const [, cid, action] = cActMatch;
					let text: string | undefined;
					if (action === 'edit') {
						const body = await request.json<{ text?: string }>();
						if (typeof body.text !== 'string' || !body.text.trim()) return withCors(request, json({ error: 'invalid text' }, 400));
						text = body.text;
					}
					const res = await stub.fetch(`https://room/comments/${cid}/${action}`, {
						method: 'POST',
						body: JSON.stringify({ text, requester: { email: session.email, name: session.name, role: session.role }, viewer: principalOf(session) }),
					});
					if (!res.ok) return withCors(request, json({ error: 'forbidden' }, res.status));
					if (action === 'delete') ctx.waitUntil(env.SHOTS.delete([`${room}/${cid}.png`, `${room}/${cid}.after.png`, `${room}/${cid}.ref.png`]));
					ctx.waitUntil(touchRegistry(env, room, await res.json<RoomCounts>()));
					return withCors(request, json({ ok: true }));
				}
				const rActMatch = rest.match(/^\/replies\/([\w-]+)\/(edit|delete)$/);
				if (rActMatch && request.method === 'POST') {
					const [, rid, action] = rActMatch;
					let text: string | undefined;
					if (action === 'edit') {
						const body = await request.json<{ text?: string }>();
						if (typeof body.text !== 'string' || !body.text.trim()) return withCors(request, json({ error: 'invalid text' }, 400));
						text = body.text;
					}
					const res = await stub.fetch(`https://room/replies/${rid}/${action}`, {
						method: 'POST',
						body: JSON.stringify({ text, requester: { email: session.email, name: session.name, role: session.role }, viewer: principalOf(session) }),
					});
					if (!res.ok) return withCors(request, json({ error: 'forbidden' }, res.status));
					ctx.waitUntil(touchRegistry(env, room, await res.json<RoomCounts>()));
					return withCors(request, json({ ok: true }));
				}
				const resolveMatch = rest.match(/^\/comments\/([\w-]+)\/resolve$/);
				if (resolveMatch && request.method === 'POST') {
					// Owners resolve public comments; private ones are resolved by their principal (checked in the room).
					const body = await request.json<{ resolved?: boolean }>();
					const res = await stub.fetch(`https://room/comments/${resolveMatch[1]}/resolve`, {
						method: 'POST',
						body: JSON.stringify({ resolved: !!body.resolved, viewer: principalOf(session), owner: session.role === 'owner' }),
					});
					if (!res.ok) return withCors(request, json({ error: res.status === 403 ? 'owners only' : 'not found' }, res.status));
					ctx.waitUntil(touchRegistry(env, room, await res.json<RoomCounts>()));
					return withCors(request, json({ ok: true }));
				}
				return withCors(request, json({ error: 'not found' }, 404));
			}

			// ---------- Owner dashboard ----------
			if (path === '/') return new Response(DASHBOARD_HTML, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });

			return htmlPage('Gribou', '<p>Not found.</p>', 404);
		} catch (e) {
			console.error(JSON.stringify({ message: 'unhandled error', path, error: e instanceof Error ? e.stack : String(e) }));
			return withCors(request, json({ error: 'internal error' }, 500));
		}
	},
} satisfies ExportedHandler<Env>;

const DASHBOARD_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gribou — all pages</title>
<style>
	body{font-family:system-ui;margin:0;background:#F6F6F4;color:#17161B}
	.wrap{max-width:760px;margin:0 auto;padding:48px 24px}
	h1{font-size:22px;margin:0 0 4px}
	.sub{color:#6B6A72;font-size:13px;margin:0 0 28px}
	table{width:100%;border-collapse:collapse;background:#fff;border:1px solid rgba(23,22,27,.1);border-radius:12px;overflow:hidden}
	th,td{text-align:left;padding:12px 16px;font-size:14px;border-bottom:1px solid rgba(23,22,27,.07)}
	th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#6B6A72}
	tr:last-child td{border-bottom:none}
	a{color:#FF4D2E;text-decoration:none;font-weight:500}
	.open-count{display:inline-block;min-width:22px;text-align:center;background:#FF4D2E;color:#fff;border-radius:99px;padding:2px 8px;font-size:12px;font-weight:600}
	.open-count.zero{background:#2C9C6A}
	.empty{padding:60px;text-align:center;color:#6B6A72}
	.url{font-size:12px;color:#6B6A72;margin-top:3px;word-break:break-all}
</style></head><body><div class="wrap">
<h1>Gribou</h1><p class="sub">Open feedback across all client pages · <a href="/about/">What Gribou does</a></p>
<div id="out">Loading…</div>
<script>
(async () => {
	const m = location.hash.match(/annotate_token=([^&]+)/);
	if (m) { localStorage.setItem('annotate_token', m[1]); history.replaceState(null, '', location.pathname); }
	const token = localStorage.getItem('annotate_token');
	const login = () => location.href = '/auth/login?redirect=' + encodeURIComponent(location.origin + '/');
	if (!token) return login();
	const res = await fetch('/api/index', { headers: { Authorization: 'Bearer ' + token } });
	if (res.status === 401) { localStorage.removeItem('annotate_token'); return login(); }
	if (res.status === 403) { document.getElementById('out').textContent = 'Owners only.'; return; }
	const all = (await res.json()).rooms;
	// Every page a signed-in reviewer opens gets a room; list only the ones with feedback.
	const rooms = all.filter(r => r.total > 0);
	const out = document.getElementById('out');
	if (!rooms.length) { out.innerHTML = '<div class="empty">No comments anywhere yet.</div>'; return; }
	const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
	out.innerHTML = '<table><tr><th>Page</th><th>Open</th><th>Total</th><th>Last activity</th></tr>' + rooms.map(r =>
		'<tr><td>' + (r.pageUrl ? '<a href="' + esc(r.pageUrl) + '">' + esc(r.room) + '</a>' : esc(r.room)) +
		(r.url ? '<div class="url">' + esc(r.url) + '</div>' : '') +
		'</td><td><span class="open-count' + (r.open ? '' : ' zero') + '">' + r.open + '</span></td><td>' + r.total +
		'</td><td>' + new Date(r.updatedAt).toLocaleString() + '</td></tr>').join('') + '</table>' +
		(all.length > rooms.length ? '<p class="sub" style="margin-top:12px">' + (all.length - rooms.length) + ' pages without comments hidden.</p>' : '');
})();
</script>
</div></body></html>`;
