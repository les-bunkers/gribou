// Hash-view migration for a funnel editor campaign: its items used to be pages
// (<base>/<slug>, one child room each) and are now views of one page
// (<base>/#item=<slug>, all in the slug's own room). This folds every child
// room back into the slug's room, each comment's page_url rewritten to its
// item's new address (see POST /api/admin/merge). Replies and screenshots move
// with them; a #number already used in the slug's room is renumbered.
// Dry run by default: reads only, prints what would move.
//
//   node scripts/merge-rooms.mjs --room=<slug>                               # plan
//   node scripts/merge-rooms.mjs --room=<slug> --apply                       # do it
//   node scripts/merge-rooms.mjs --room=<slug> --origin=http://127.0.0.1:8799  # against wrangler dev
//
// Without --origin it talks to the server of annotate.config.json.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serverOrigin } from './config.mjs';

const flags = process.argv.slice(2);
const flag = (name) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);
const apply = flags.includes('--apply');
const origin = flag('origin') ?? serverOrigin();
if (!origin) {
	console.error('No server: pass --origin=<url>, or set hostname in annotate.config.json.');
	process.exit(1);
}
const room = flag('room');
if (!room) {
	console.error('usage: node scripts/merge-rooms.mjs --room=<slug> [--apply] [--origin=<url>]');
	process.exit(1);
}
const token = process.env.ANNOTATE_TOKEN
	|| execFileSync('node', [fileURLToPath(new URL('./mint-token.mjs', import.meta.url))]).toString().trim();
const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'claude-agent', 'Content-Type': 'application/json' };
const get = async (path) => {
	const res = await fetch(`${origin}/api${path}`, { headers });
	if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
	return res.json();
};
const merge = (moves, dryRun) =>
	fetch(`${origin}/api/admin/merge`, { method: 'POST', headers, body: JSON.stringify({ room, moves, dryRun }) });

// The editor's item slug (funnel-editor src/deep-link.js messageSlug): the
// Markdown filename without its extension, or the id.
const messageSlug = (email) => {
	const file = String(email?.sourceFile || '').split('/').pop() || '';
	const slug = file.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
	return slug || String(email?.id || '').toLowerCase();
};
const HASH_SEGMENT = /^[0-9a-f]{6,64}$/;

const family = await get(`/rooms/${room}/family`);
if (family.root !== room) throw new Error(`${room} is a child room of ${family.root}; pass the slug`);
const own = family.rooms.find((r) => r.room === room);
const home = own?.url || (own?.pageUrl ? new URL(own.pageUrl).host + new URL(own.pageUrl).pathname.replace(/\/+$/, '') : '');
if (!home) throw new Error(`${room} is not bound to a page`);
const children = family.rooms.filter((r) => r.parent === room);
// http only for a local test server; a deployed page is https.
const scheme = /^http:/.test(own?.pageUrl ?? '') ? 'http' : 'https';

// Slugs the campaign knows, from the shared draft and every saved version.
const slugs = new Map();
try {
	const campaign = await get(`/rooms/${room}/campaign`);
	for (const plan of [campaign.draft?.plan, ...(campaign.versions ?? []).map((v) => v.plan)]) {
		for (const email of plan?.emails ?? []) if (!slugs.has(messageSlug(email))) slugs.set(messageSlug(email), email);
	}
} catch (error) {
	console.log(`(no campaign read: ${error.message}; item slugs are taken from the URLs as they are)`);
}

// Where a child room's page went. <home>/<slug> -> #item=<slug>; a version
// page <home>/<slug>/<hash> joins its item (the view key has no version).
const plan = [];
const skipped = [];
for (const child of children) {
	if (!child.url.startsWith(`${home}/`)) {
		skipped.push({ room: child.room, why: `not under ${home}: ${child.url}` });
		continue;
	}
	const segments = child.url.slice(home.length + 1).split('/').filter(Boolean).map((s) => s.toLowerCase());
	let slug = segments[segments.length - 1];
	if (segments.length === 2 && HASH_SEGMENT.test(segments[1])) slug = segments[0];
	else if (segments.length !== 1) {
		skipped.push({ room: child.room, why: `not an item page: ${child.url}` });
		continue;
	}
	plan.push({ from: child.room, url: child.url, slug, pageUrl: `${scheme}://${home}/#item=${encodeURIComponent(slug)}`, known: slugs.has(slug), listed: child });
}

// What each child holds. The Worker's own dry run counts everything (other
// people's private comments included); an older Worker without the merge
// route is read comment by comment, which shows this token's view only.
const anchorKind = (id) => (id.startsWith('css:') ? 'css' : id.split(':').slice(2).join(':') || id);
let exact = true;
let total = 0, open = 0, shots = 0, replies = 0;
const kinds = new Map();
console.log(`${room}: home ${home}, ${children.length} child rooms, ${slugs.size} item slugs known\n`);
for (const move of plan) {
	let row = null;
	const res = await merge([{ from: move.from, pageUrl: move.pageUrl }], true);
	if (res.ok) row = (await res.json()).moves?.[0] ?? null;
	else exact = false;
	const { comments } = await get(`/rooms/${move.from}/comments`);
	for (const c of comments) {
		const id = c.textAnchor?.sectionId ?? c.anchor?.id;
		const kind = id ? anchorKind(id) : c.textAnchor ? 'text, no section' : 'no anchor';
		kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
	}
	if (row?.error) {
		skipped.push({ room: move.from, why: row.error });
		move.skip = true;
		continue;
	}
	const count = row?.count ?? comments.length;
	const stillOpen = row?.open ?? comments.filter((c) => !c.resolved).length;
	total += count;
	open += stillOpen;
	shots += row?.shots ?? comments.filter((c) => c.hasShot).length;
	replies += row?.replies ?? comments.reduce((n, c) => n + (c.replies?.length ?? 0), 0);
	move.count = count;
	console.log(`  ${String(count).padStart(3)} (${stillOpen} open)  ${move.from}\n       -> ${move.pageUrl}${move.known ? '' : '   [slug not in the campaign plan]'}`);
}
for (const s of skipped) console.log(`  skipped ${s.room}: ${s.why}`);
console.log(`\n${total} comments (${open} open), ${replies} replies, ${shots} screenshots in ${plan.filter((m) => !m.skip).length} rooms`
	+ (exact ? '' : '  [counted through this token: private comments of other people are not in it]'));
console.log(`anchors: ${[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ') || 'none'}`);

if (!apply) {
	console.log('\nDry run. Re-run with --apply to move comments.');
	process.exit(0);
}
if (!exact) throw new Error('this Worker has no /api/admin/merge route: deploy it first');
let moved = 0;
for (const move of plan.filter((m) => !m.skip && m.count)) {
	const res = await merge([{ from: move.from, pageUrl: move.pageUrl }], false);
	const out = await res.json();
	const row = out.moves?.[0];
	if (!res.ok || out.error || row?.error) {
		console.log(`  ERROR ${move.from}: ${res.status} ${out.error ?? row?.error ?? ''}`);
		continue;
	}
	moved += row.count;
	console.log(`  moved ${row.count} from ${move.from}`);
}
const after = await get(`/rooms/${room}/family`);
const left = after.rooms.filter((r) => r.parent === room).reduce((n, r) => n + r.total, 0);
console.log(`\nmoved ${moved}. ${room} now shows ${after.rooms.find((r) => r.room === room)?.total} comments; ${left} left in child rooms (your view).`);
