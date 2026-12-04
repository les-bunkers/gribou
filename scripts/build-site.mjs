// Builds gribou.dev, the project's home, into site/dist: the explainer page
// (public/about/, which site/worker.js serves at the root), the widget's tag
// build and the fonts. Only the tag build is written, so extension/ stays as it is.
//   node scripts/build-site.mjs            build site/dist
//   node scripts/build-site.mjs --deploy   build, then deploy with site/wrangler.jsonc
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildTag } from './build-widget.mjs';
import { loadConfig, root } from './config.mjs';

const out = join(root, 'site', 'dist');
try {
	await buildTag();
	// Empty the folder rather than remove it: a running `wrangler dev` holds it open.
	await mkdir(out, { recursive: true });
	for (const name of await readdir(out)) await rm(join(out, name), { recursive: true, force: true });
	for (const name of ['about', 'fonts', '_headers', 'widget.js']) await cp(join(root, 'public', name), join(out, name), { recursive: true });
	console.log('site built: site/dist');
} catch (e) {
	console.error(e.message ?? e);
	process.exit(1);
}

if (process.argv.includes('--deploy')) {
	const accountId = loadConfig()?.accountId;
	const env = accountId ? { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId } : process.env;
	const r = spawnSync('npx', ['wrangler', 'deploy', '--config', 'site/wrangler.jsonc'], { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' });
	process.exit(r.status ?? 1);
}
