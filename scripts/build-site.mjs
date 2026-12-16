// Builds gribou.dev, the project's home, into site/dist: the explainer page
// (public/about/, which site/worker.js serves at the root), the widget's tag
// build and the fonts. Only the tag build is written, so extension/ stays as it is.
//   node scripts/build-site.mjs            build site/dist
//   node scripts/build-site.mjs --deploy   build, then deploy with site/wrangler.jsonc
//
// gribou.dev counts its visits (site/visits.js). The count is added here, to
// the site's copy of the page, and nowhere else: public/about/ stays as every
// Gribou server serves it. With no key in site/visits.js, nothing is added.
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildTag } from './build-widget.mjs';
import { loadConfig, root } from './config.mjs';

const out = join(root, 'site', 'dist');

// The places where the site's copy of the page differs from public/about/.
// Each is found by the text it replaces, which must be there once: a page that
// changed under it stops the build instead of shipping half of the count.
const COUNTED = [
	{
		what: 'the policy that names where the page may send requests',
		find: 'policy.content = `img-src blob: data:; connect-src ${location.origin}/fonts/ blob: data:`;',
		put: '// gribou.dev also counts its visits (/visits.js): one more path, on this origin.\n'
			+ '\tpolicy.content = `img-src blob: data:; connect-src ${location.origin}/fonts/ ${location.origin}/m/ blob: data:`;',
	},
	{
		what: 'the sandbox script, which the count follows',
		find: '<script src="/about/sandbox.js" defer></script>',
		put: '<script src="/about/sandbox.js" defer></script>\n<script src="/visits.js" defer></script>',
	},
	{
		what: 'the English footer',
		find: 'under the SIL Open Font License 1.1.</p>',
		put: 'under the SIL Open Font License 1.1. This site counts its visits with PostHog, without cookies. What you draw or write here is never part of the count.</p>',
	},
	{
		what: 'the French footer',
		find: 'sous licence SIL Open Font 1.1.</p>',
		put: 'sous licence SIL Open Font 1.1. Ce site compte ses visites avec PostHog, sans témoins (cookies). Ce que vous dessinez ou écrivez ici n\'entre jamais dans le compte.</p>',
	},
];

async function addCount() {
	const script = await readFile(join(root, 'site', 'visits.js'), 'utf8');
	if (!/const KEY = '[^']+';/.test(script)) return false;
	const file = join(out, 'about', 'index.html');
	let page = await readFile(file, 'utf8');
	for (const { what, find, put } of COUNTED) {
		const n = page.split(find).length - 1;
		if (n !== 1) throw new Error(`site: ${what} was found ${n} times in public/about/index.html (expected once). Update COUNTED in scripts/build-site.mjs.`);
		page = page.replace(find, () => put);
	}
	await writeFile(file, page);
	await writeFile(join(out, 'visits.js'), script);
	return true;
}

try {
	await buildTag();
	// Empty the folder rather than remove it: a running `wrangler dev` holds it open.
	await mkdir(out, { recursive: true });
	for (const name of await readdir(out)) await rm(join(out, name), { recursive: true, force: true });
	for (const name of ['about', 'fonts', '_headers', 'widget.js']) await cp(join(root, 'public', name), join(out, name), { recursive: true });
	const counted = await addCount();
	console.log(`site built: site/dist (${counted ? 'with the visit count' : 'no visit count: site/visits.js has no key'})`);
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
