// Before a push to a public repository: do the files git tracks hold anything
// of this deployment? The words it looks for come from annotate.config.json:
// every host name, email, id and room name in it, plus that file's optional
//   "leakCheck": { "words": ["a client's name"], "allow": ["README.md: example.org"] }
// `allow` lets one word stay in one file (path, colon, word).
//
//   node scripts/leak-check.mjs                  # the tracked files as they are now
//   node scripts/leak-check.mjs --history        # every commit of every branch too
//   node scripts/leak-check.mjs --history main   # the commits of `main` alone
// What follows --history goes to `git rev-list` as it is. A commit counts for
// its files and for its message. --skip-files leaves the working tree out.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requireConfig, root } from './config.mjs';

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
let cfg;
try { cfg = requireConfig(); } catch (e) { console.error(e.message); process.exit(1); }
const { words: extra = [], allow = [] } = cfg.leakCheck ?? {};

// Domains many deployments share: the part in front is what names this one.
const SHARED = new Set(['cloudflareaccess.com', 'workers.dev', 'pages.dev', 'gmail.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'proton.me', 'example.com']);
// Words any deployment may hold.
const GENERIC = new Set(['claude', 'agent', 'annotate', 'localhost']);
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const words = new Set(extra.map((w) => w.trim().toLowerCase()).filter(Boolean));
const add = (s, min = 3) => { const w = s.trim().toLowerCase(); if (w.length >= min && !GENERIC.has(w)) words.add(w); };
function addHost(host) {
	const labels = host.toLowerCase().split('.');
	const base = labels.slice(-2).join('.');
	if (!SHARED.has(base)) { add(host); add(base); return; }
	if (labels.length > 2) { add(host); add(labels.at(-3), 5); }
}
// A plain string may be a list ("room-a, room-b"): each piece is a word.
const addPieces = (s) => s.split(/[,\s]+/).forEach((piece) => (HOST.test(piece) ? addHost(piece) : add(piece, 4)));
(function walk(value, key) {
	if (key === 'leakCheck' || key === 'secrets') return; // its own settings; names of secrets, not their values
	if (typeof value === 'string') {
		const s = value.trim();
		const email = /^[^@\s]+@([^@\s]+)$/.exec(s);
		const pattern = /^(?:\*|https?):\/\/(?:\*\.)?([^/*:]+)/.exec(s);
		if (email) { add(s); addHost(email[1]); }
		else if (pattern) addHost(pattern[1]);
		else addPieces(s);
	} else if (Array.isArray(value)) value.forEach((v) => walk(v));
	else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
})(cfg);
// A var that holds an object is keyed by room name.
for (const v of Object.values(cfg.vars ?? {})) {
	if (v && typeof v === 'object' && !Array.isArray(v)) Object.keys(v).forEach(addPieces);
}

const allowed = new Set(allow.map((a) => a.toLowerCase().replace(/\s*:\s*/, ':')));
const list = [...words];
// A host, an email or a long word counts anywhere in a line. A short plain word
// counts only when it stands alone (not inside another word or a hash).
const tests = list.map((w) => {
	if (/[.@]/.test(w) || w.length >= 8) return (line) => line.includes(w);
	const alone = new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
	return (line) => alone.test(line);
});
const isText = (path) => !/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|pdf|zip)$/i.test(path);
function wordsIn(path, raw) {
	if (path === 'package-lock.json' && raw.includes('"integrity"')) return [];
	const line = raw.toLowerCase();
	return list.filter((w, n) => tests[n](line) && !allowed.has(`${path.toLowerCase()}:${w}`));
}

const args = process.argv.slice(2).filter((a) => a !== '--skip-files');
let found = 0;
if (!process.argv.includes('--skip-files')) {
	for (const path of git('ls-files').split('\n').filter((p) => p && isText(p))) {
		let text;
		try { text = readFileSync(join(root, path), 'utf8'); } catch { continue; } // deleted, not yet committed
		text.split('\n').forEach((raw, i) => {
			for (const word of wordsIn(path, raw)) {
				found++;
				console.log(`${path}:${i + 1}  [${word}]  ${raw.trim().slice(0, 110)}`);
			}
		});
	}
	console.log(found ? `\n${found} match${found > 1 ? 'es' : ''} in the tracked files.` : `Tracked files: clean (${list.length} words looked for).`);
}

let dirty = 0;
const at = args.indexOf('--history');
if (at > -1) {
	const range = args.slice(at + 1).length ? args.slice(at + 1) : ['--all'];
	const revs = git('rev-list', ...range, '--').split('\n').filter(Boolean);
	const patterns = list.flatMap((w) => ['-e', w]);
	const hit = new Set();
	// The message of a commit is as public as its files.
	for (const entry of git('log', '--format=%H%x00%B%x01', ...range, '--').split('\x01')) {
		const [sha, message = ''] = entry.trim().split('\0');
		if (sha && message.split('\n').some((line) => wordsIn('commit message', line).length)) hit.add(sha);
	}
	for (let i = 0; i < revs.length; i += 50) {
		let out = '';
		try { out = git('grep', '-I', '-i', '-n', '-F', ...patterns, ...revs.slice(i, i + 50), '--'); } catch (e) {
			if (e.status !== 1) throw e; // 1: no line matched
		}
		for (const row of out.split('\n')) {
			const m = /^([0-9a-f]{40,64}):(.+?):(\d+):(.*)$/.exec(row);
			if (m && wordsIn(m[2], m[4]).length) hit.add(m[1]);
		}
	}
	dirty = hit.size;
	console.log(dirty
		? `History: ${dirty} of ${revs.length} commits hold deployment values. Publish from a fresh history, not from this one.`
		: `History: clean (${revs.length} commits).`);
}
process.exit(found || dirty ? 1 : 0);
