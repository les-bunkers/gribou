// Annotate on this computer alone: the same Worker, run by wrangler's local
// runtime, with its rooms and screenshots on disk in local/data. No Cloudflare
// account and no deployment. The person at the keyboard is the owner, and an AI
// agent on the same computer reads and answers through the API.
//
//   npm run local                        # http://127.0.0.1:8790
//   npm run local -- --port=8800 --email=me@example.com --name="My Name"
//   npm run local -- --extension         # also build local/extension, to load unpacked
//
// Everything it writes sits under local/ (ignored by git): .dev.vars (this
// server's own session secret, made on the first run), config.json (who you
// are, the port), wrangler.jsonc, data/. Delete local/data to start empty.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { buildExtension, buildTag } from './build-widget.mjs';
import { readBase, root, writeJsonc } from './config.mjs';

const dir = join(root, 'local');
const flags = Object.fromEntries(process.argv.slice(2).map((a) => {
	const [k, ...v] = a.replace(/^--/, '').split('=');
	return [k, v.join('=')];
}));
const git = (key) => {
	try { return execFileSync('git', ['config', '--get', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};

mkdirSync(dir, { recursive: true });

// Who signs in, and where. Kept from run to run, so comments keep their author.
const savedPath = join(dir, 'config.json');
const saved = existsSync(savedPath) ? JSON.parse(readFileSync(savedPath, 'utf8')) : {};
const me = {
	email: (flags.email || saved.email || git('user.email') || 'you@localhost').trim().toLowerCase(),
	name: (flags.name || saved.name || git('user.name') || 'You').trim(),
	port: Number(flags.port || saved.port || 8790),
};
if (!me.email.includes('@') || !Number.isInteger(me.port) || me.port < 1024 || me.port > 65535) {
	console.error('usage: npm run local -- [--port=<1024-65535>] [--email=<you@example.com>] [--name="Your Name"] [--extension]');
	process.exit(1);
}
writeFileSync(savedPath, JSON.stringify(me, null, '\t') + '\n');
const origin = `http://127.0.0.1:${me.port}`;

// This server's own secret. Never the one in the root .dev.vars: a token signed
// here must be worth nothing on a deployed server.
const varsPath = join(dir, '.dev.vars');
if (!existsSync(varsPath)) writeFileSync(varsPath, `SESSION_SECRET=${randomBytes(32).toString('base64url')}\n`);

// The base config minus what needs Cloudflare: no route, no Workers AI
// (dictation), no Cloudflare Images (image upload). Durable Objects and R2 are
// kept, and wrangler stores them on disk.
const config = readBase();
for (const key of ['ai', 'images', 'observability', 'workers_dev']) delete config[key];
Object.assign(config, { name: 'annotate-local', main: '../src/index.ts', assets: { directory: '../public' } });
config.vars = { ...config.vars, OWNER_EMAILS: me.email, LOCAL_MODE: '1', LOCAL_USER_EMAIL: me.email, LOCAL_USER_NAME: me.name };
const configPath = join(dir, 'wrangler.jsonc');
writeJsonc(configPath, config, 'Written by scripts/local.mjs from wrangler.base.jsonc at every start.');

await buildTag();
if ('extension' in flags) {
	await buildExtension({ origin, out: join(dir, 'extension'), name: 'Annotate (local)' });
}

const free = await new Promise((done) => {
	const probe = createServer();
	probe.once('error', () => done(false));
	probe.listen(me.port, '127.0.0.1', () => probe.close(() => done(true)));
});
if (!free) {
	console.error(`Port ${me.port} is taken. Stop what uses it, or pick another: npm run local -- --port=<number>`);
	process.exit(1);
}

console.log(`
Annotate, local mode
  Server   ${origin}  (the dashboard; sign in there)
  You      ${me.name} <${me.email}>, owner
  Data     local/data
  Tag      <script src="${origin}/widget.js" defer></script>
  AI       node scripts/mint-token.mjs --local  (prints a code for an AI on this computer)${'extension' in flags ? '\n  Ext      local/extension  (chrome://extensions → Load unpacked)' : ''}
  Stop     Ctrl+C
`);

const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const child = spawn(process.execPath, [
	wrangler, 'dev', '--config', configPath, '--local',
	'--ip', '127.0.0.1', '--port', String(me.port),
	'--persist-to', join(dir, 'data'),
	'--show-interactive-dev-session=false',
], { cwd: root, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
// Ctrl+C reaches wrangler by itself (same terminal): wait for it to shut its
// runtime down, and leave when it has.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 0));
