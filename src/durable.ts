import { DurableObject } from 'cloudflare:workers';
import { childRoomName, shortHash, stripHash, urlKey } from './roomurl';

export interface Author {
	email: string;
	name: string;
	role: 'owner' | 'reviewer';
	kind?: 'human' | 'agent';
}

export interface AnnotationAnchor {
	id: string;
	rect: { left: number; top: number; width: number; height: number };
}

/** A text-highlight annotation: the quoted text plus enough context to re-find
 *  it after edits, and the whole section's text for AI consumers. */
export interface TextAnchor {
	selected: string;
	prefix?: string;
	suffix?: string;
	sectionText?: string;
	sectionId?: string;
}

/** Optional comment data beyond the mark itself, stored as one JSON column and
 *  returned top-level on each comment.
 *  media: a note on a video, stamped at `t` seconds (to the millisecond); its
 *    points, its pin and the points of its marks are fractions of the video
 *    frame (0..1), not page pixels. `end` is the out point of a note that covers
 *    a stretch (`t` is then its in point). `fps` is the frame rate the player
 *    measured: `t` and `end` then stand on the start of a frame, and that frame
 *    is `floor(t × fps + 0.25)`, counted from 0.
 *  shape: how the mark was made. el: the element a pick points at.
 *  styles / textEdit: changes the reviewer tried on that element and proposes.
 *  marks: every mark of a comment made of several (or of one move), each with
 *    its own anchor and element; top-level points hold all their strokes.
 *  afterShot: set by the server once the "after" screenshot is stored.
 *  refShot: set by the server once an image the reviewer attached as a
 *    reference is stored (`<id>.ref.png`). */
export interface CommentExtra {
	media?: {
		id: string; t: number; kind: 'stream' | 'file'; src?: string; duration?: number; title?: string; aspect?: number;
		end?: number; fps?: number;
	};
	shape?: MarkShape;
	el?: ElementInfo;
	styles?: { prop: string; from: string; to: string }[];
	textEdit?: { from: string; to: string };
	marks?: CommentMark[];
	afterShot?: boolean;
	refShot?: boolean;
}
export type MarkShape = 'pick' | 'rect' | 'arrow' | 'pen' | 'point' | 'move';
export interface ElementInfo { tag: string; cls?: string; text?: string }
/** One mark of a several-mark comment. A move is a pick whose styles carry the
 *  translate that puts the element where the reviewer dropped it. */
export interface CommentMark {
	shape: MarkShape;
	points: [number, number][][];
	anchor?: AnnotationAnchor;
	el?: ElementInfo;
	styles?: { prop: string; from: string; to: string }[];
	textEdit?: { from: string; to: string };
	move?: { dx: number; dy: number; over?: ElementInfo };
}

export interface NewComment {
	id: string;
	text: string;
	points: [number, number][] | [number, number][][];
	pin: [number, number];
	viewportW: number;
	pageUrl: string;
	author: Author;
	anchor?: AnnotationAnchor;
	textAnchor?: TextAnchor;
	extra?: CommentExtra;
	visibility: Visibility;
	/** The person behind the author: themselves, or the human an agent acts for. */
	principal: string;
}

// public = everyone on the page; private = the principal who wrote it and
// their AI (agent tokens minted for that principal), nobody else.
export type Visibility = 'public' | 'private';

export interface RoomCounts {
	/** public comments only */
	total: number;
	open: number;
	pageUrl: string;
	/** private comments per principal: [open, total] */
	private?: Record<string, [number, number]>;
}

export interface CampaignWrite {
	plan: unknown;
	baseRevision: number;
	author: Author;
	comment?: string;
}

export interface CampaignPublish {
	versionId?: string;
	plan?: unknown;
	baseRevision?: number;
	author: Author;
	comment?: string;
}

export interface CampaignDraft {
	plan: unknown;
	revision: number;
	updatedAt: number;
	updatedBy: string;
}

/** One instance per reviewed page. Holds comments + replies, broadcasts changes to connected widgets. */
export class FeedbackRoom extends DurableObject<Env> {
	private sql: SqlStorage;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`CREATE TABLE IF NOT EXISTS comments(
			id TEXT PRIMARY KEY, num INTEGER NOT NULL, author_email TEXT NOT NULL, author_name TEXT NOT NULL,
			author_role TEXT NOT NULL, text TEXT NOT NULL, points TEXT NOT NULL, pin_x REAL NOT NULL, pin_y REAL NOT NULL,
			viewport_w INTEGER NOT NULL, has_shot INTEGER NOT NULL DEFAULT 0, resolved INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL, anchor TEXT)`);
		this.sql.exec(`CREATE TABLE IF NOT EXISTS replies(
			id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, author_email TEXT NOT NULL, author_name TEXT NOT NULL,
			author_role TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL)`);
		this.sql.exec(`CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
		this.sql.exec(`CREATE TABLE IF NOT EXISTS campaign_draft(
			id INTEGER PRIMARY KEY CHECK(id=1), plan TEXT NOT NULL, revision INTEGER NOT NULL,
			updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)`);
		this.sql.exec(`CREATE TABLE IF NOT EXISTS campaign_versions(
			num INTEGER PRIMARY KEY, plan TEXT NOT NULL, created_at INTEGER NOT NULL, published_by TEXT NOT NULL)`);
		// Append-only audit trail of campaign lifecycle acts (draft edits are
		// coalesced per author; saves, publishes, and restores get one row each).
		this.sql.exec(`CREATE TABLE IF NOT EXISTS campaign_events(
			id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, version TEXT NOT NULL DEFAULT '',
			actor_email TEXT NOT NULL, actor_name TEXT NOT NULL, actor_role TEXT NOT NULL,
			actor_kind TEXT NOT NULL DEFAULT 'human', comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
		// Free-form notes attached to a saved version (review remarks, context).
		this.sql.exec(`CREATE TABLE IF NOT EXISTS campaign_notes(
			id TEXT PRIMARY KEY, version TEXT NOT NULL, author_email TEXT NOT NULL, author_name TEXT NOT NULL,
			author_kind TEXT NOT NULL DEFAULT 'human', text TEXT NOT NULL, created_at INTEGER NOT NULL)`);
		// Generic per-room item statuses (review pipelines: submitted/approved/…).
		// Statuses are free strings; the Worker validates shape, clients own vocabulary.
		this.sql.exec(`CREATE TABLE IF NOT EXISTS items(
			id TEXT PRIMARY KEY, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
			updated_by_email TEXT NOT NULL, updated_by_name TEXT NOT NULL DEFAULT '',
			updated_by_kind TEXT NOT NULL DEFAULT 'human', updated_at INTEGER NOT NULL)`);
		// Append-only audit trail of item status changes and deletes.
		this.sql.exec(`CREATE TABLE IF NOT EXISTS item_events(
			id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL DEFAULT 'status', item_id TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
			actor_email TEXT NOT NULL, actor_name TEXT NOT NULL DEFAULT '', actor_role TEXT NOT NULL DEFAULT 'reviewer',
			actor_kind TEXT NOT NULL DEFAULT 'human', created_at INTEGER NOT NULL)`);
		// Sidecar link map: which Mailchimp campaign mirrors which message. Lives
		// outside the plan JSON so versions stay immutable and drafts race-free.
		this.sql.exec(`CREATE TABLE IF NOT EXISTS mailchimp_links(
			email_id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, web_id INTEGER,
			dc TEXT NOT NULL DEFAULT '', campaign_type TEXT NOT NULL DEFAULT 'regular',
			last_synced_at INTEGER, last_action TEXT NOT NULL DEFAULT '',
			last_error TEXT NOT NULL DEFAULT '', segment_name TEXT NOT NULL DEFAULT '')`);
		for (const stmt of [
			'ALTER TABLE comments ADD COLUMN edited_at INTEGER',
			'ALTER TABLE replies ADD COLUMN edited_at INTEGER',
			'ALTER TABLE comments ADD COLUMN anchor TEXT',
			`ALTER TABLE campaign_versions ADD COLUMN created_by_name TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE campaign_versions ADD COLUMN created_by_kind TEXT NOT NULL DEFAULT ''`,
			`ALTER TABLE campaign_versions ADD COLUMN comment TEXT NOT NULL DEFAULT ''`,
			'ALTER TABLE comments ADD COLUMN page_url TEXT',
			'ALTER TABLE comments ADD COLUMN text_anchor TEXT',
			`ALTER TABLE comments ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'`,
			'ALTER TABLE comments ADD COLUMN principal TEXT',
			'ALTER TABLE comments ADD COLUMN extra TEXT',
		]) {
			try {
				this.sql.exec(stmt);
			} catch {
				/* column already exists */
			}
		}
		this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;

		if (path === '/ws') {
			const pair = new WebSocketPair();
			const [client, server] = Object.values(pair);
			this.ctx.acceptWebSocket(server);
			return new Response(null, { status: 101, webSocket: client });
		}

		if (path === '/comments' && request.method === 'GET') {
			return Response.json({ comments: this.list(url.searchParams.get('viewer') ?? '') });
		}
		const visibleMatch = path.match(/^\/comments\/([\w-]+)\/visible$/);
		if (visibleMatch && request.method === 'GET') {
			return this.canSee(visibleMatch[1], url.searchParams.get('viewer') ?? '')
				? Response.json({ ok: true })
				: new Response('not found', { status: 404 });
		}

		// Room split (one room = one URL): raw rows out of the source room, into
		// the target room, then out of the source. Ids, authors, timestamps,
		// resolution and shots flags travel unchanged.
		if (path === '/export' && request.method === 'GET') {
			return Response.json({
				comments: this.sql.exec('SELECT * FROM comments ORDER BY num').toArray(),
				replies: this.sql.exec('SELECT * FROM replies ORDER BY created_at').toArray(),
			});
		}
		if (path === '/import' && request.method === 'POST') {
			const b = await request.json<{ comments: Record<string, SqlStorageValue>[]; replies: Record<string, SqlStorageValue>[] }>();
			const nums = new Set(this.sql.exec('SELECT num FROM comments').toArray().map((r) => Number(r.num)));
			let max = Math.max(0, ...nums);
			for (const c of b.comments) {
				if (this.sql.exec('SELECT 1 AS x FROM comments WHERE id=?', c.id).toArray().length) continue;
				// Keep the reviewer-facing #number unless the target already uses it.
				let num = Number(c.num);
				if (nums.has(num)) num = ++max;
				nums.add(num);
				max = Math.max(max, num);
				this.sql.exec(
					`INSERT INTO comments(id,num,author_email,author_name,author_role,text,points,pin_x,pin_y,viewport_w,has_shot,
					 resolved,created_at,anchor,edited_at,page_url,text_anchor,visibility,principal,extra) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
					c.id, num, c.author_email, c.author_name, c.author_role, c.text, c.points, c.pin_x, c.pin_y, c.viewport_w,
					c.has_shot, c.resolved, c.created_at, c.anchor ?? null, c.edited_at ?? null, c.page_url ?? null, c.text_anchor ?? null,
					c.visibility ?? 'public', c.principal ?? null, c.extra ?? null
				);
			}
			for (const r of b.replies) {
				this.sql.exec(
					`INSERT OR IGNORE INTO replies(id,comment_id,author_email,author_name,author_role,text,created_at,edited_at)
					 VALUES(?,?,?,?,?,?,?,?)`,
					r.id, r.comment_id, r.author_email, r.author_name, r.author_role, r.text, r.created_at, r.edited_at ?? null
				);
			}
			this.setPageUrl(this.latestPageUrl());
			this.broadcast();
			return Response.json(this.counts());
		}
		if (path === '/purge' && request.method === 'POST') {
			const b = await request.json<{ ids: string[]; pageUrl?: string }>();
			for (const id of b.ids) {
				this.sql.exec('DELETE FROM replies WHERE comment_id=?', id);
				this.sql.exec('DELETE FROM comments WHERE id=?', id);
			}
			this.setPageUrl(b.pageUrl || this.latestPageUrl());
			this.broadcast();
			return Response.json(this.counts());
		}

		// Campaign state: one shared draft (optimistic concurrency via revision),
		// append-only saved versions, plus a pointer naming the published version.
		// Save appends a version; Publish moves the pointer to an existing one.
		if (path === '/campaign' && request.method === 'GET') {
			return Response.json({
				draft: this.campaignDraft(),
				versions: this.campaignVersions(),
				published: this.campaignPublished(),
				publishedMeta: this.campaignPublishedMeta(),
				events: this.campaignEvents(),
				mailchimp: { links: this.mailchimpLinks() },
			});
		}

		// One version's plan, for the Mailchimp sync (cheaper than /campaign).
		if (path === '/campaign/version' && request.method === 'GET') {
			const num = Number(/^v(\d+)$/.exec(url.searchParams.get('id') ?? '')?.[1]);
			const rows = Number.isFinite(num)
				? this.sql.exec('SELECT plan FROM campaign_versions WHERE num=?', num).toArray()
				: [];
			if (!rows.length) return Response.json({ error: 'unknown version' }, { status: 404 });
			return Response.json({ plan: JSON.parse(String(rows[0].plan)) });
		}

		// The working draft alone, for on-demand Mailchimp pushes and the
		// editor's live-sync re-check (cheaper than /campaign with its versions).
		if (path === '/campaign/draft' && request.method === 'GET') {
			const draft = this.campaignDraft();
			if (!draft) return Response.json({ error: 'no draft yet' }, { status: 404 });
			return Response.json({ plan: draft.plan, revision: draft.revision, updatedAt: draft.updatedAt, updatedBy: draft.updatedBy });
		}

		if (path === '/campaign/mailchimp' && request.method === 'GET') {
			return Response.json({ links: this.mailchimpLinks() });
		}

		// Upserts sync results / manual links, removes unlinked rows, and logs
		// one activity row when the caller passes a summary.
		if (path === '/campaign/mailchimp' && request.method === 'POST') {
			const b = await request.json<{
				rows?: {
					emailId: string; action?: string; campaignId?: string; webId?: number;
					dc?: string; campaignType?: string; segment?: string; warning?: string; error?: string;
				}[];
				remove?: string[];
				summary?: string;
				actor?: Author;
			}>();
			const now = Date.now();
			for (const row of b.rows ?? []) {
				if (!row?.emailId) continue;
				if (row.campaignId) {
					this.sql.exec(
						`INSERT INTO mailchimp_links(email_id,campaign_id,web_id,dc,campaign_type,last_synced_at,last_action,last_error,segment_name)
						 VALUES(?,?,?,?,?,?,?,?,?)
						 ON CONFLICT(email_id) DO UPDATE SET campaign_id=excluded.campaign_id, web_id=excluded.web_id,
						 dc=excluded.dc, campaign_type=excluded.campaign_type, last_synced_at=excluded.last_synced_at,
						 last_action=excluded.last_action, last_error=excluded.last_error, segment_name=excluded.segment_name`,
						row.emailId, row.campaignId, row.webId ?? null, row.dc ?? '', row.campaignType ?? 'regular',
						now, row.action ?? '', row.error ?? row.warning ?? '', row.segment ?? ''
					);
				} else {
					// No campaign resolved (skip or error): keep any existing link, refresh status fields.
					this.sql.exec(
						'UPDATE mailchimp_links SET last_synced_at=?, last_action=?, last_error=? WHERE email_id=?',
						now, row.action ?? '', row.error ?? row.warning ?? '', row.emailId
					);
				}
			}
			for (const emailId of b.remove ?? []) {
				this.sql.exec('DELETE FROM mailchimp_links WHERE email_id=?', String(emailId));
			}
			if (b.summary && b.actor) this.logEvent('mailchimp', '', b.actor, b.summary.slice(0, 2000));
			this.broadcast('campaign');
			return Response.json({ links: this.mailchimpLinks() });
		}

		if (path === '/campaign/publish' && request.method === 'POST') {
			const b = await request.json<CampaignPublish>();
			const comment = String(b.comment ?? '').slice(0, 2000);
			if (b.versionId) {
				const num = Number(/^v(\d+)$/.exec(b.versionId)?.[1]);
				const exists = Number.isFinite(num)
					&& this.sql.exec('SELECT 1 AS x FROM campaign_versions WHERE num=?', num).toArray().length > 0;
				if (!exists) return Response.json({ error: 'unknown version' }, { status: 404 });
				this.setPublishedNum(num, b.author, comment);
				this.logEvent('publish', `v${num}`, b.author, comment);
				this.broadcast('campaign');
				return Response.json({ published: `v${num}`, publishedMeta: this.campaignPublishedMeta() });
			}
			// Legacy one-shot publish: save the plan as a version and point at it.
			const saved = this.writeCampaign(b as CampaignWrite, true);
			if (saved instanceof Response) return saved;
			this.setPublishedNum(saved.num, b.author, comment);
			this.logEvent('publish', `v${saved.num}`, b.author, comment);
			this.broadcast('campaign');
			return Response.json({ ...saved.body, published: `v${saved.num}` });
		}

		// Approve: save the plan as a version and point the published reference at
		// it in one step. Logged as a save plus a publish, so the activity feed
		// reads the same as the two manual acts.
		if (path === '/campaign/approve' && request.method === 'POST') {
			const b = await request.json<CampaignWrite>();
			const comment = String(b.comment ?? '').slice(0, 2000);
			const saved = this.writeCampaign(b, true);
			if (saved instanceof Response) return saved;
			this.logEvent('save', `v${saved.num}`, b.author, comment);
			this.setPublishedNum(saved.num, b.author, comment);
			this.logEvent('publish', `v${saved.num}`, b.author, comment);
			this.broadcast('campaign');
			return Response.json({ ...saved.body, published: `v${saved.num}`, publishedMeta: this.campaignPublishedMeta() });
		}

		if ((path === '/campaign/draft' || path === '/campaign/save') && request.method === 'POST') {
			const b = await request.json<CampaignWrite>();
			const asVersion = path === '/campaign/save';
			const saved = this.writeCampaign(b, asVersion);
			if (saved instanceof Response) return saved;
			if (asVersion) this.logEvent('save', `v${saved.num}`, b.author, String(b.comment ?? '').slice(0, 2000));
			else this.logDraftEvent(b.author);
			this.broadcast('campaign');
			return Response.json(saved.body);
		}

		// A note pinned to a saved version — review remarks that travel with it.
		if (path === '/campaign/notes' && request.method === 'POST') {
			const b = await request.json<{ versionId: string; text: string; author: Author }>();
			const num = Number(/^v(\d+)$/.exec(b.versionId ?? '')?.[1]);
			const exists = Number.isFinite(num)
				&& this.sql.exec('SELECT 1 AS x FROM campaign_versions WHERE num=?', num).toArray().length > 0;
			if (!exists) return Response.json({ error: 'unknown version' }, { status: 404 });
			const note = {
				id: crypto.randomUUID(),
				version: `v${num}`,
				author: { email: b.author.email, name: b.author.name, kind: b.author.kind ?? 'human' },
				text: String(b.text ?? '').slice(0, 2000),
				createdAt: Date.now(),
			};
			this.sql.exec(
				'INSERT INTO campaign_notes(id,version,author_email,author_name,author_kind,text,created_at) VALUES(?,?,?,?,?,?,?)',
				note.id, note.version, note.author.email, note.author.name, note.author.kind, note.text, note.createdAt
			);
			this.broadcast('campaign');
			return Response.json({ ok: true, note });
		}

		// Client-reported lifecycle acts that have no server write of their own.
		if (path === '/campaign/event' && request.method === 'POST') {
			const b = await request.json<{ type: string; versionId?: string; author: Author }>();
			if (b.type !== 'restore') return Response.json({ error: 'unknown event type' }, { status: 400 });
			const version = /^v\d+$/.test(b.versionId ?? '') ? String(b.versionId) : '';
			this.logEvent('restore', version, b.author, '');
			this.broadcast('campaign');
			return Response.json({ ok: true });
		}

		// Item statuses. ?public=1 redacts actor emails for unauthenticated reads;
		// ?events=1 appends the audit trail (authed reads only — the Worker never
		// combines it with public=1).
		if (path === '/items' && request.method === 'GET') {
			const publicView = url.searchParams.get('public') === '1';
			const body: Record<string, unknown> = { items: this.itemsMap(publicView) };
			if (!publicView && url.searchParams.get('events') === '1') body.events = this.itemEvents();
			return Response.json(body);
		}

		// Batch upsert (single-status Worker calls arrive as a batch of one).
		// Idempotent: an entry matching the stored status+note writes nothing
		// and logs no event.
		if (path === '/items' && request.method === 'POST') {
			const b = await request.json<{ items?: { id: string; status: string; note?: string }[]; actor: Author }>();
			const now = Date.now();
			let changed = 0;
			for (const it of b.items ?? []) {
				const note = String(it.note ?? '');
				const rows = this.sql.exec('SELECT status, note FROM items WHERE id=?', it.id).toArray();
				if (rows.length && String(rows[0].status) === it.status && String(rows[0].note) === note) continue;
				this.sql.exec(
					`INSERT INTO items(id,status,note,updated_by_email,updated_by_name,updated_by_kind,updated_at) VALUES(?,?,?,?,?,?,?)
					 ON CONFLICT(id) DO UPDATE SET status=excluded.status, note=excluded.note,
					 updated_by_email=excluded.updated_by_email, updated_by_name=excluded.updated_by_name,
					 updated_by_kind=excluded.updated_by_kind, updated_at=excluded.updated_at`,
					it.id, it.status, note, b.actor.email, b.actor.name ?? '', b.actor.kind ?? 'human', now
				);
				this.logItemEvent('status', it.id, it.status, note, b.actor);
				changed++;
			}
			if (changed) this.broadcast('items');
			return Response.json({ changed, items: this.itemsMap(false) });
		}

		const itemDeleteMatch = path.match(/^\/items\/([^/]+)\/delete$/);
		if (itemDeleteMatch && request.method === 'POST') {
			const b = await request.json<{ actor: Author }>();
			const id = itemDeleteMatch[1];
			if (!this.sql.exec('SELECT 1 AS x FROM items WHERE id=?', id).toArray().length) {
				return Response.json({ error: 'not found' }, { status: 404 });
			}
			this.sql.exec('DELETE FROM items WHERE id=?', id);
			this.logItemEvent('delete', id, '', '', b.actor);
			this.broadcast('items');
			return Response.json({ ok: true, items: this.itemsMap(false) });
		}

		if (path === '/comments' && request.method === 'POST') {
			const b = await request.json<NewComment>();
			const num = Number(this.sql.exec('SELECT COALESCE(MAX(num),0)+1 AS n FROM comments').one().n);
			this.sql.exec(
				`INSERT INTO comments(id,num,author_email,author_name,author_role,text,points,pin_x,pin_y,viewport_w,created_at,anchor,page_url,text_anchor,
				 visibility,principal,extra) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				b.id, num, b.author.email, b.author.name, b.author.role, b.text,
				JSON.stringify(b.points), b.pin[0], b.pin[1], b.viewportW, Date.now(), b.anchor ? JSON.stringify(b.anchor) : null,
				b.pageUrl || null, b.textAnchor ? JSON.stringify(b.textAnchor) : null, b.visibility, b.principal,
				b.extra ? JSON.stringify(b.extra) : null
			);
			if (b.pageUrl) this.setPageUrl(b.pageUrl);
			this.broadcast();
			return Response.json(this.counts());
		}

		const replyMatch = path.match(/^\/comments\/([\w-]+)\/replies$/);
		if (replyMatch && request.method === 'POST') {
			const b = await request.json<{ id: string; text: string; author: Author; viewer: string }>();
			if (!this.canSee(replyMatch[1], b.viewer)) return new Response('not found', { status: 404 });
			this.sql.exec(
				`INSERT INTO replies(id,comment_id,author_email,author_name,author_role,text,created_at) VALUES(?,?,?,?,?,?,?)`,
				b.id, replyMatch[1], b.author.email, b.author.name, b.author.role, b.text, Date.now()
			);
			this.broadcast();
			return Response.json(this.counts());
		}

		const resolveMatch = path.match(/^\/comments\/([\w-]+)\/resolve$/);
		if (resolveMatch && request.method === 'POST') {
			// Owners resolve public comments; a private comment is resolved by its
			// principal (the only one who can see it) or their AI.
			const b = await request.json<{ resolved: boolean; viewer: string; owner: boolean }>();
			const row = this.visibleRow(resolveMatch[1], b.viewer);
			if (!row) return new Response('not found', { status: 404 });
			if (row.visibility !== 'private' && !b.owner) return new Response('forbidden', { status: 403 });
			this.sql.exec('UPDATE comments SET resolved=? WHERE id=?', b.resolved ? 1 : 0, resolveMatch[1]);
			this.broadcast();
			return Response.json(this.counts());
		}

		// Author-only edit; author or owner delete. The Worker supplies `requester` from the verified session.
		const cActMatch = path.match(/^\/comments\/([\w-]+)\/(edit|delete)$/);
		if (cActMatch && request.method === 'POST') {
			const [, id, action] = cActMatch;
			const b = await request.json<{ text?: string; requester: Author; viewer: string }>();
			const row = this.visibleRow(id, b.viewer);
			if (!row) return new Response('not found', { status: 404 });
			const isAuthor = row.authorEmail === b.requester.email;
			if (action === 'edit') {
				if (!isAuthor) return new Response('forbidden', { status: 403 });
				this.sql.exec('UPDATE comments SET text=?, edited_at=? WHERE id=?', b.text ?? '', Date.now(), id);
			} else {
				if (!isAuthor && b.requester.role !== 'owner') return new Response('forbidden', { status: 403 });
				this.sql.exec('DELETE FROM replies WHERE comment_id=?', id);
				this.sql.exec('DELETE FROM comments WHERE id=?', id);
			}
			this.broadcast();
			return Response.json(this.counts());
		}

		const rActMatch = path.match(/^\/replies\/([\w-]+)\/(edit|delete)$/);
		if (rActMatch && request.method === 'POST') {
			const [, id, action] = rActMatch;
			const b = await request.json<{ text?: string; requester: Author; viewer: string }>();
			const rows = this.sql.exec('SELECT author_email, comment_id FROM replies WHERE id=?', id).toArray();
			if (!rows.length || !this.canSee(String(rows[0].comment_id), b.viewer)) return new Response('not found', { status: 404 });
			const isAuthor = String(rows[0].author_email) === b.requester.email;
			if (action === 'edit') {
				if (!isAuthor) return new Response('forbidden', { status: 403 });
				this.sql.exec('UPDATE replies SET text=?, edited_at=? WHERE id=?', b.text ?? '', Date.now(), id);
			} else {
				if (!isAuthor && b.requester.role !== 'owner') return new Response('forbidden', { status: 403 });
				this.sql.exec('DELETE FROM replies WHERE id=?', id);
			}
			this.broadcast();
			return Response.json(this.counts());
		}

		const shotMatch = path.match(/^\/comments\/([\w-]+)\/shot$/);
		if (shotMatch && request.method === 'POST') {
			// The "after" picture (the page with the proposed change on) and a
			// reference image are flagged in the extra column; the main shot keeps
			// its own column.
			const kind = url.searchParams.get('kind');
			if (kind === 'after' || kind === 'ref') {
				this.sql.exec(
					`UPDATE comments SET extra=json_set(COALESCE(extra,'{}'),?,json('true')) WHERE id=?`,
					kind === 'after' ? '$.afterShot' : '$.refShot', shotMatch[1]
				);
			} else this.sql.exec('UPDATE comments SET has_shot=1 WHERE id=?', shotMatch[1]);
			this.broadcast();
			return Response.json({ ok: true });
		}

		return new Response('not found', { status: 404 });
	}

	async webSocketClose(ws: WebSocket, code: number): Promise<void> {
		try {
			ws.close(code);
		} catch {
			/* already closed */
		}
	}

	// A comment row as `viewer` (a principal) may see it, or null.
	private visibleRow(id: string, viewer: string): { visibility: Visibility; authorEmail: string } | null {
		const r = this.sql.exec('SELECT visibility, principal, author_email FROM comments WHERE id=?', id).toArray()[0];
		if (!r) return null;
		const visibility = r.visibility === 'private' ? 'private' : 'public';
		const principal = String(r.principal ?? r.author_email).toLowerCase();
		if (visibility === 'private' && principal !== viewer.toLowerCase()) return null;
		return { visibility, authorEmail: String(r.author_email) };
	}

	private canSee(id: string, viewer: string): boolean {
		return this.visibleRow(id, viewer) !== null;
	}

	private list(viewer: string): unknown[] {
		const replies = new Map<string, unknown[]>();
		for (const r of this.sql.exec('SELECT * FROM replies ORDER BY created_at').toArray()) {
			const list = replies.get(String(r.comment_id)) ?? [];
			list.push({
				id: r.id,
				author: { email: r.author_email, name: r.author_name, role: r.author_role },
				text: r.text,
				createdAt: r.created_at,
				editedAt: r.edited_at,
			});
			replies.set(String(r.comment_id), list);
		}
		return this.sql.exec(
			`SELECT * FROM comments WHERE visibility <> 'private' OR lower(COALESCE(principal, author_email)) = ? ORDER BY created_at`,
			viewer.toLowerCase()
		).toArray().map((c) => ({
			id: c.id,
			num: c.num,
			author: { email: c.author_email, name: c.author_name, role: c.author_role },
			text: c.text,
			points: JSON.parse(String(c.points)) as [number, number][],
			pin: [c.pin_x, c.pin_y],
			viewportW: c.viewport_w,
			hasShot: !!c.has_shot,
			resolved: !!c.resolved,
			createdAt: c.created_at,
			editedAt: c.edited_at,
			anchor: this.parseAnchor(c.anchor),
			pageUrl: c.page_url ? String(c.page_url) : undefined,
			textAnchor: this.parseTextAnchor(c.text_anchor),
			visibility: c.visibility === 'private' ? 'private' : 'public',
			...this.parseExtra(c.extra),
			replies: replies.get(String(c.id)) ?? [],
		}));
	}

	private parseExtra(value: unknown): CommentExtra {
		if (!value) return {};
		try {
			const extra = JSON.parse(String(value)) as CommentExtra;
			return extra && typeof extra === 'object' ? extra : {};
		} catch {
			return {};
		}
	}

	private parseTextAnchor(value: unknown): TextAnchor | undefined {
		if (!value) return undefined;
		try {
			const anchor = JSON.parse(String(value)) as TextAnchor;
			return anchor && typeof anchor.selected === 'string' ? anchor : undefined;
		} catch {
			return undefined;
		}
	}

	private parseAnchor(value: unknown): AnnotationAnchor | undefined {
		if (!value) return undefined;
		try {
			const anchor = JSON.parse(String(value)) as AnnotationAnchor;
			return anchor && typeof anchor.id === 'string' && anchor.rect ? anchor : undefined;
		} catch {
			return undefined;
		}
	}

	// Updates the shared draft, and appends a saved version when asked. Returns
	// the 409 Response directly on a revision conflict.
	private writeCampaign(
		b: CampaignWrite,
		asVersion: boolean
	): Response | { num: number; body: Record<string, unknown> } {
		const current = this.campaignDraft();
		if ((current?.revision ?? 0) !== b.baseRevision) {
			return Response.json({ error: 'conflict', draft: current }, { status: 409 });
		}
		const now = Date.now();
		const revision = (current?.revision ?? 0) + 1;
		this.sql.exec(
			`INSERT INTO campaign_draft(id,plan,revision,updated_at,updated_by) VALUES(1,?,?,?,?)
			 ON CONFLICT(id) DO UPDATE SET plan=excluded.plan, revision=excluded.revision,
			 updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
			JSON.stringify(b.plan), revision, now, b.author.email
		);
		if (!asVersion) return { num: 0, body: { revision, updatedAt: now } };
		const num = Number(this.sql.exec('SELECT COALESCE(MAX(num),0)+1 AS n FROM campaign_versions').one().n);
		const comment = String(b.comment ?? '').slice(0, 2000);
		this.sql.exec(
			'INSERT INTO campaign_versions(num,plan,created_at,published_by,created_by_name,created_by_kind,comment) VALUES(?,?,?,?,?,?,?)',
			num, JSON.stringify(b.plan), now, b.author.email, b.author.name ?? '', b.author.kind ?? 'human', comment
		);
		return {
			num,
			body: {
				version: {
					id: `v${num}`,
					plan: b.plan,
					createdAt: now,
					publishedBy: b.author.email,
					savedBy: { email: b.author.email, name: b.author.name ?? '', kind: b.author.kind ?? 'human' },
					comment,
					notes: [],
				},
				revision,
				updatedAt: now,
			},
		};
	}

	private setPublishedNum(num: number, author?: Author, comment = ''): void {
		this.sql.exec(
			`INSERT INTO meta(key,value) VALUES('campaign_published',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
			String(num)
		);
		const meta = {
			versionId: `v${num}`,
			at: Date.now(),
			by: author ? { email: author.email, name: author.name ?? '', kind: author.kind ?? 'human' } : null,
			comment,
		};
		this.sql.exec(
			`INSERT INTO meta(key,value) VALUES('campaign_published_meta',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
			JSON.stringify(meta)
		);
	}

	private campaignPublishedMeta(): unknown {
		const rows = this.sql.exec(`SELECT value FROM meta WHERE key='campaign_published_meta'`).toArray();
		if (!rows.length) return null;
		try {
			return JSON.parse(String(rows[0].value));
		} catch {
			return null;
		}
	}

	private logEvent(type: string, version: string, author: Author, comment: string): void {
		this.sql.exec(
			'INSERT INTO campaign_events(type,version,actor_email,actor_name,actor_role,actor_kind,comment,created_at) VALUES(?,?,?,?,?,?,?,?)',
			type, version, author.email, author.name ?? '', author.role ?? 'reviewer', author.kind ?? 'human', comment, Date.now()
		);
	}

	// Draft autosaves fire every few seconds while someone types; one activity row
	// per author per half hour tells the story without drowning it.
	private logDraftEvent(author: Author): void {
		const last = this.sql.exec(
			'SELECT id, actor_email, created_at FROM campaign_events WHERE type=? ORDER BY id DESC LIMIT 1', 'draft'
		).toArray();
		const now = Date.now();
		if (last.length && String(last[0].actor_email) === author.email && now - Number(last[0].created_at) < 30 * 60 * 1000) {
			this.sql.exec('UPDATE campaign_events SET created_at=? WHERE id=?', now, last[0].id);
			return;
		}
		this.logEvent('draft', '', author, '');
	}

	private campaignEvents(limit = 60): unknown[] {
		return this.sql.exec('SELECT * FROM campaign_events ORDER BY id DESC LIMIT ?', limit).toArray().map((r) => ({
			type: String(r.type),
			version: String(r.version || ''),
			actor: {
				email: String(r.actor_email),
				name: String(r.actor_name || ''),
				role: String(r.actor_role || ''),
				kind: String(r.actor_kind || 'human'),
			},
			comment: String(r.comment || ''),
			at: Number(r.created_at),
		}));
	}

	private campaignNotes(): Map<string, unknown[]> {
		const notes = new Map<string, unknown[]>();
		for (const r of this.sql.exec('SELECT * FROM campaign_notes ORDER BY created_at').toArray()) {
			const list = notes.get(String(r.version)) ?? [];
			list.push({
				id: String(r.id),
				author: { email: String(r.author_email), name: String(r.author_name || ''), kind: String(r.author_kind || 'human') },
				text: String(r.text),
				createdAt: Number(r.created_at),
			});
			notes.set(String(r.version), list);
		}
		return notes;
	}

	private itemsMap(publicView: boolean): Record<string, unknown> {
		const items: Record<string, unknown> = {};
		for (const r of this.sql.exec('SELECT * FROM items').toArray()) {
			const by: Record<string, unknown> = {
				name: String(r.updated_by_name || ''),
				kind: String(r.updated_by_kind || 'human'),
			};
			if (!publicView) by.email = String(r.updated_by_email);
			items[String(r.id)] = {
				status: String(r.status),
				note: String(r.note || ''),
				updatedBy: by,
				updatedAt: Number(r.updated_at),
			};
		}
		return items;
	}

	private itemEvents(limit = 100): unknown[] {
		return this.sql.exec('SELECT * FROM item_events ORDER BY id DESC LIMIT ?', limit).toArray().map((r) => ({
			type: String(r.type || 'status'),
			itemId: String(r.item_id),
			status: String(r.status || ''),
			note: String(r.note || ''),
			actor: {
				email: String(r.actor_email),
				name: String(r.actor_name || ''),
				role: String(r.actor_role || ''),
				kind: String(r.actor_kind || 'human'),
			},
			at: Number(r.created_at),
		}));
	}

	private logItemEvent(type: string, itemId: string, status: string, note: string, actor: Author): void {
		this.sql.exec(
			'INSERT INTO item_events(type,item_id,status,note,actor_email,actor_name,actor_role,actor_kind,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
			type, itemId, status, note, actor.email, actor.name ?? '', actor.role ?? 'reviewer', actor.kind ?? 'human', Date.now()
		);
	}

	private mailchimpLinks(): Record<string, unknown> {
		const links: Record<string, unknown> = {};
		for (const r of this.sql.exec('SELECT * FROM mailchimp_links').toArray()) {
			links[String(r.email_id)] = {
				campaignId: String(r.campaign_id),
				webId: r.web_id === null ? null : Number(r.web_id),
				dc: String(r.dc || ''),
				type: String(r.campaign_type || 'regular'),
				lastSyncedAt: r.last_synced_at === null ? null : Number(r.last_synced_at),
				lastAction: String(r.last_action || ''),
				error: String(r.last_error || ''),
				segment: String(r.segment_name || ''),
			};
		}
		return links;
	}

	private campaignPublished(): string | null {
		const rows = this.sql.exec(`SELECT value FROM meta WHERE key='campaign_published'`).toArray();
		return rows.length ? `v${rows[0].value}` : null;
	}

	private campaignDraft(): CampaignDraft | null {
		const rows = this.sql.exec('SELECT * FROM campaign_draft WHERE id=1').toArray();
		if (!rows.length) return null;
		const r = rows[0];
		return {
			plan: JSON.parse(String(r.plan)),
			revision: Number(r.revision),
			updatedAt: Number(r.updated_at),
			updatedBy: String(r.updated_by),
		};
	}

	private campaignVersions(limit = 12): unknown[] {
		const notes = this.campaignNotes();
		return this.sql.exec('SELECT * FROM campaign_versions ORDER BY num DESC LIMIT ?', limit).toArray().map((r) => ({
			id: `v${r.num}`,
			plan: JSON.parse(String(r.plan)),
			createdAt: Number(r.created_at),
			publishedBy: String(r.published_by),
			savedBy: {
				email: String(r.published_by),
				name: String(r.created_by_name || ''),
				// Versions saved before the kind column follow the claude@ convention.
				kind: String(r.created_by_kind || '') || (/^claude@/i.test(String(r.published_by)) ? 'agent' : 'human'),
			},
			comment: String(r.comment || ''),
			notes: notes.get(`v${r.num}`) ?? [],
		}));
	}

	private latestPageUrl(): string {
		const r = this.sql.exec('SELECT page_url FROM comments WHERE page_url IS NOT NULL ORDER BY created_at DESC LIMIT 1').toArray()[0];
		return r ? String(r.page_url) : '';
	}

	// The room's page, without the view a comment may name in its hash (hash
	// views keep #item=<slug> on their comments): a room is one page.
	private setPageUrl(pageUrl: string): void {
		const page = stripHash(pageUrl);
		if (page) this.sql.exec(`INSERT INTO meta(key,value) VALUES('page_url',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, page);
	}

	private counts(): RoomCounts {
		const r = this.sql.exec(
			`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN resolved=0 THEN 1 ELSE 0 END),0) AS open FROM comments
			 WHERE visibility <> 'private'`
		).one();
		const priv: Record<string, [number, number]> = {};
		for (const p of this.sql.exec(
			`SELECT lower(COALESCE(principal, author_email)) AS who, COUNT(*) AS total,
			 SUM(CASE WHEN resolved=0 THEN 1 ELSE 0 END) AS open FROM comments WHERE visibility = 'private' GROUP BY who`
		).toArray()) {
			priv[String(p.who)] = [Number(p.open), Number(p.total)];
		}
		const meta = this.sql.exec(`SELECT value FROM meta WHERE key='page_url'`).toArray();
		return { total: Number(r.total), open: Number(r.open), pageUrl: meta.length ? String(meta[0].value) : '', private: priv };
	}

	private broadcast(type = 'update'): void {
		const msg = JSON.stringify({ type });
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(msg);
			} catch {
				/* socket mid-close */
			}
		}
	}
}

/** A room's URL binding: the page whose feedback it holds, and its parent slug when it is a child room. */
export interface RoomBinding {
	room: string;
	url: string;
	parent: string | null;
}

/** Index of every room (one instance), so the dashboard can list pages without probing every room: counts, plus each room's URL binding. */
export class Registry extends DurableObject<Env> {
	private sql: SqlStorage;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms(
			room TEXT PRIMARY KEY, page_url TEXT NOT NULL DEFAULT '', open INTEGER NOT NULL DEFAULT 0,
			total INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`);
		// url_key = the one page this room belongs to (see roomurl.ts); parent =
		// the slug a child room was split from. Both stay NULL on legacy rows
		// until the first resolve or bind.
		// Revocation for AI codes: each principal's agent tokens carry the epoch
		// they were minted at; "revoke all" bumps it.
		this.sql.exec('CREATE TABLE IF NOT EXISTS agent_epochs(principal TEXT PRIMARY KEY, epoch INTEGER NOT NULL)');
		// Sites a person has agreed to sign in on (see login.ts): /auth/login
		// asks once per person and per origin before the token goes there.
		this.sql.exec('CREATE TABLE IF NOT EXISTS login_sites(email TEXT NOT NULL, origin TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(email, origin))');
		for (const stmt of ['ALTER TABLE rooms ADD COLUMN url_key TEXT', 'ALTER TABLE rooms ADD COLUMN parent TEXT',
			'ALTER TABLE rooms ADD COLUMN private_counts TEXT']) {
			try {
				this.sql.exec(stmt);
			} catch {
				/* column already exists */
			}
		}
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === '/touch' && request.method === 'POST') {
			const b = await request.json<{ room: string; counts: RoomCounts }>();
			this.sql.exec(
				`INSERT INTO rooms(room,page_url,open,total,updated_at,private_counts) VALUES(?,?,?,?,?,?)
				 ON CONFLICT(room) DO UPDATE SET page_url=CASE WHEN excluded.page_url='' THEN rooms.page_url ELSE excluded.page_url END,
				 open=excluded.open, total=excluded.total, updated_at=excluded.updated_at, private_counts=excluded.private_counts`,
				b.room, b.counts.pageUrl, b.counts.open, b.counts.total, Date.now(), JSON.stringify(b.counts.private ?? {})
			);
			return Response.json({ ok: true });
		}
		if (url.pathname === '/epoch' && request.method === 'GET') {
			return Response.json({ epoch: this.epoch(url.searchParams.get('principal') ?? '') });
		}
		if (url.pathname === '/epoch/bump' && request.method === 'POST') {
			const { principal } = await request.json<{ principal: string }>();
			const next = this.epoch(principal) + 1;
			this.sql.exec(
				'INSERT INTO agent_epochs(principal,epoch) VALUES(?,?) ON CONFLICT(principal) DO UPDATE SET epoch=excluded.epoch',
				principal.toLowerCase(), next
			);
			return Response.json({ epoch: next });
		}
		if (url.pathname === '/login-site') {
			const email = (url.searchParams.get('email') ?? '').toLowerCase();
			const origin = url.searchParams.get('origin') ?? '';
			if (!email || !origin) return new Response('email and origin required', { status: 400 });
			if (request.method === 'POST') {
				this.sql.exec('INSERT OR IGNORE INTO login_sites(email,origin,at) VALUES(?,?,?)', email, origin, Date.now());
				return Response.json({ known: true });
			}
			const known = this.sql.exec('SELECT 1 FROM login_sites WHERE email=? AND origin=?', email, origin).toArray().length > 0;
			return Response.json({ known });
		}
		if (url.pathname === '/list' && request.method === 'GET') {
			return Response.json({ rooms: this.rows('SELECT * FROM rooms ORDER BY updated_at DESC') });
		}
		if (url.pathname === '/resolve' && request.method === 'POST') {
			const b = await request.json<{ room: string; url: string }>();
			return Response.json(b.room ? this.resolve(b.room, b.url) : this.resolveUrl(b.url));
		}
		if (url.pathname === '/bind' && request.method === 'POST') {
			const b = await request.json<{ room: string; url: string }>();
			const key = urlKey(b.url);
			if (!key) return Response.json({ error: 'invalid url' }, { status: 400 });
			this.sql.exec(
				`INSERT INTO rooms(room,page_url,open,total,updated_at,url_key) VALUES(?,?,0,0,?,?)
				 ON CONFLICT(room) DO UPDATE SET url_key=excluded.url_key, parent=NULL`,
				b.room, stripHash(b.url), Date.now(), key
			);
			return Response.json({ room: b.room, url: key, parent: null } satisfies RoomBinding);
		}
		if (url.pathname === '/family' && request.method === 'GET') {
			const room = url.searchParams.get('room') ?? '';
			const root = this.row(room)?.parent ?? room;
			return Response.json({
				root,
				rooms: this.rows('SELECT * FROM rooms WHERE room=? OR parent=? ORDER BY room', root, root),
			});
		}
		return new Response('not found', { status: 404 });
	}

	// The room a page lands in: the slug itself when the slug is bound to this
	// URL (or unclaimed), else the slug's child room for this URL, created on
	// first use. Resolving from a child resolves from its slug, so a comment
	// posted to the wrong sibling still lands on its own page's room.
	private resolve(room: string, rawUrl: string): RoomBinding {
		const key = urlKey(rawUrl);
		const own = this.row(room);
		if (!key) return { room, url: own?.url ?? '', parent: own?.parent ?? null };
		const slug = own?.parent ?? room;
		const root = own?.parent ? this.row(slug) : own;
		if (!root) {
			this.sql.exec(
				'INSERT INTO rooms(room,page_url,open,total,updated_at,url_key) VALUES(?,?,0,0,?,?)',
				slug, stripHash(rawUrl), Date.now(), key
			);
			return { room: slug, url: key, parent: null };
		}
		let slugKey = root.url;
		if (!slugKey) {
			// Legacy room from before bindings: it belongs to the page it last
			// recorded, or to this one if it never recorded any.
			slugKey = urlKey(root.pageUrl) ?? key;
			this.sql.exec('UPDATE rooms SET url_key=? WHERE room=?', slugKey, slug);
		}
		if (slugKey === key) return { room: slug, url: key, parent: null };
		const child = this.sql.exec('SELECT room FROM rooms WHERE parent=? AND url_key=?', slug, key).toArray()[0];
		if (child) return { room: String(child.room), url: key, parent: slug };
		let name = childRoomName(slug, slugKey, key);
		const taken = this.row(name);
		if (taken && taken.url === key) return { room: name, url: key, parent: taken.parent };
		if (taken) {
			const h = shortHash(key);
			name = `${name.slice(0, 120 - h.length - 1)}-${h}`;
		}
		this.sql.exec(
			'INSERT INTO rooms(room,page_url,open,total,updated_at,url_key,parent) VALUES(?,?,0,0,?,?,?)',
			name, stripHash(rawUrl), Date.now(), key, slug
		);
		return { room: name, url: key, parent: slug };
	}

	// The room a page lands in when it carries no slug (the extension injects the
	// widget into any page): the room already bound to this URL, so a tagged
	// page's comments stay in its tag's room, else a new room named after the URL.
	private resolveUrl(rawUrl: string): RoomBinding {
		const key = urlKey(rawUrl);
		if (!key) return { room: 'default', url: '', parent: null };
		const hit = this.sql.exec(
			'SELECT room, parent FROM rooms WHERE url_key=? ORDER BY parent IS NULL DESC, total DESC, updated_at DESC LIMIT 1', key
		).toArray()[0];
		if (hit) return { room: String(hit.room), url: key, parent: hit.parent === null ? null : String(hit.parent) };
		// Legacy rooms from before bindings only know the page they last recorded.
		for (const r of this.sql.exec('SELECT room, page_url FROM rooms WHERE url_key IS NULL AND parent IS NULL').toArray()) {
			if (urlKey(String(r.page_url ?? '')) === key) return this.resolve(String(r.room), rawUrl);
		}
		const slug = key.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 120) || 'default';
		return this.resolve(slug, rawUrl);
	}

	private epoch(principal: string): number {
		const r = this.sql.exec('SELECT epoch FROM agent_epochs WHERE principal=?', principal.toLowerCase()).toArray()[0];
		return r ? Number(r.epoch) : 0;
	}

	private row(room: string): { url: string; pageUrl: string; parent: string | null } | null {
		const r = this.sql.exec('SELECT page_url,url_key,parent FROM rooms WHERE room=?', room).toArray()[0];
		return r ? { url: String(r.url_key ?? ''), pageUrl: String(r.page_url ?? ''), parent: r.parent === null ? null : String(r.parent) } : null;
	}

	private rows(query: string, ...binds: string[]): unknown[] {
		return this.sql.exec(query, ...binds).toArray().map((r) => ({
			room: r.room,
			url: r.url_key ?? '',
			parent: r.parent ?? null,
			pageUrl: r.page_url,
			open: Number(r.open),
			total: Number(r.total),
			private: JSON.parse(String(r.private_counts || '{}')) as Record<string, [number, number]>,
			updatedAt: Number(r.updated_at),
		}));
	}
}
