// Signs an Annotate session token on this computer, so a script or an AI agent
// can call the API without the sign-in page.
//
//   node scripts/mint-token.mjs                 # an owner agent on the deployed server, 1 day
//   node scripts/mint-token.mjs --local         # an owner agent on the server of `npm run local`
//   node scripts/mint-token.mjs --email=x@y.z --name="X Y" --role=reviewer --kind=human --days=7
//   node scripts/mint-token.mjs --principal=someone@example.com   # sees that person's private comments
//
// The secret is SESSION_SECRET in .dev.vars (the deployed server's, kept there
// for `npm run dev`), or with --local the one in local/.dev.vars.
import { existsSync, readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { loadConfig, root } from './config.mjs';

const args = Object.fromEntries(
	process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, ...v]) => [k, v.join('=')])
);
const local = 'local' in args;
const varsPath = local ? join(root, 'local', '.dev.vars') : join(root, '.dev.vars');
const match = existsSync(varsPath) && readFileSync(varsPath, 'utf8').match(/^SESSION_SECRET=(.+)$/m);
if (!match) {
	console.error(local ? 'No local server yet: run `npm run local` once, then try again.' : 'SESSION_SECRET not found in .dev.vars');
	process.exit(1);
}
const secret = match[1].trim();

// Who the token is, unless the flags say otherwise. Local: the AI of the person
// at this computer, as an AI code from the widget would be. Deployed: `agent`
// in annotate.config.json, acting for the first owner.
let who;
if (local) {
	const me = JSON.parse(readFileSync(join(root, 'local', 'config.json'), 'utf8'));
	who = { email: me.email, name: `${me.name}'s AI`, owner: me.email };
} else {
	const cfg = loadConfig();
	who = {
		email: cfg?.agent?.email || (cfg ? `agent@${cfg.hostname}` : 'agent@localhost'),
		name: cfg?.agent?.name || 'AI',
		owner: cfg?.owners[0]?.trim() ?? '',
	};
}
const b64u = (s) => Buffer.from(s).toString('base64url');
const payload = {
	email: args.email || who.email,
	name: args.name || who.name,
	role: args.role || 'owner',
	kind: args.kind || 'agent',
	exp: Math.floor(Date.now() / 1000) + Number(args.days || 1) * 86400,
};
// Whose private comments the token sees. An owner agent acts for the first
// owner unless --principal says otherwise; any other token sees only its own
// (principal = its email).
const principal = args.principal || (payload.kind === 'agent' && payload.role === 'owner' ? who.owner : '');
if (principal) payload.principal = principal.toLowerCase();
const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
const body = b64u(JSON.stringify(payload));
const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
console.log(`${head}.${body}.${sig}`);
