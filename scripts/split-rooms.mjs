// One room = one URL migration: splits every slug room whose comments came
// from several pages into one room per page (see POST /api/admin/split).
// Dry run by default; prints what would move.
//
//   node scripts/split-rooms.mjs                          # plan for every room
//   node scripts/split-rooms.mjs --apply                  # do it
//   node scripts/split-rooms.mjs --apply --home=<room>=<url>   # pin a slug's home page (repeatable)
//   node scripts/split-rooms.mjs --origin=http://127.0.0.1:8799  # against wrangler dev
//
// Without --origin it talks to the server of annotate.config.json.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serverOrigin } from './config.mjs';

const flags = process.argv.slice(2);
const apply = flags.includes('--apply');
const origin = flags.find((f) => f.startsWith('--origin='))?.slice(9) ?? serverOrigin();
if (!origin) {
	console.error('No server: pass --origin=<url>, or set hostname in annotate.config.json.');
	process.exit(1);
}
const homes = Object.fromEntries(
	flags.filter((f) => f.startsWith('--home=')).map((f) => {
		const [room, ...url] = f.slice(7).split('=');
		return [room, url.join('=')];
	})
);
const token = execFileSync('node', [fileURLToPath(new URL('./mint-token.mjs', import.meta.url))]).toString().trim();
const headers = { Authorization: `Bearer ${token}`, 'User-Agent': 'claude-agent', 'Content-Type': 'application/json' };

const index = await fetch(`${origin}/api/index`, { headers });
if (!index.ok) throw new Error(`/api/index -> ${index.status}`);
const { rooms } = await index.json();
for (const r of rooms.filter((x) => !x.parent)) {
	const res = await fetch(`${origin}/api/admin/split`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ room: r.room, home: homes[r.room], dryRun: !apply }),
	});
	const out = await res.json();
	if (!res.ok || out.error) {
		console.log(`${r.room}: ERROR ${res.status} ${out.error ?? ''}`);
		continue;
	}
	const moves = out.moves.map((m) => `\n    ${m.count} → ${m.room} (${m.url})`).join('');
	console.log(`${r.room}: home ${out.home ?? '(none)'}, ${out.stay} stay${moves || ', nothing to move'}`);
}
if (!apply) console.log('\nDry run. Re-run with --apply to move comments.');
