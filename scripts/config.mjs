// A deployment's own values (host name, owners, Cloudflare Access ids, the
// extension's origins) live in annotate.config.json, which git ignores. This
// script writes wrangler.jsonc, the file wrangler reads, from
// wrangler.base.jsonc and those values. The other scripts import its helpers.
//
//   node scripts/config.mjs           # write wrangler.jsonc
//   node scripts/config.mjs --check   # read and check annotate.config.json only
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = join(root, 'annotate.config.json');
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const MATCH_RE = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*:]+)\/.*$/;

/** JSON with comments and trailing commas (wrangler.base.jsonc). */
export function parseJsonc(text) {
	let out = '';
	let comma = false; // a comma seen, not yet known to be followed by a value
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') i++;
			out += '\n';
			continue;
		}
		if (c === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			i = end < 0 ? text.length : end + 1;
			continue;
		}
		if (c === ',') { comma = true; continue; }
		if (/\s/.test(c)) { out += c; continue; }
		if (comma) {
			if (c !== '}' && c !== ']') out += ',';
			comma = false;
		}
		if (c !== '"') { out += c; continue; }
		const start = i;
		for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
		out += text.slice(start, i + 1);
	}
	return JSON.parse(out);
}

export function readBase() {
	return parseJsonc(readFileSync(join(root, 'wrangler.base.jsonc'), 'utf8'));
}

const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.trim());

/** annotate.config.json, checked. null when the file does not exist. */
export function loadConfig() {
	if (!existsSync(CONFIG_FILE)) return null;
	let cfg;
	try {
		cfg = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
	} catch (e) {
		throw new Error(`annotate.config.json is not valid JSON: ${e.message}`);
	}
	const bad = [];
	if (typeof cfg.hostname !== 'string' || !HOST_RE.test(cfg.hostname)) bad.push('hostname: a bare host name such as annotate.example.com (no https://, no path)');
	if (!isStrings(cfg.owners) || !cfg.owners.length || cfg.owners.some((e) => !e.includes('@'))) bad.push('owners: a list with at least one email');
	const access = cfg.access ?? {};
	if (typeof access !== 'object' || [access.teamDomain, access.aud].some((v) => v !== undefined && typeof v !== 'string')) bad.push('access: { "teamDomain": "…", "aud": "…" }');
	const bridge = cfg.extension?.bridge ?? [];
	if (!isStrings(bridge) || bridge.some((m) => !MATCH_RE.test(m))) bad.push('extension.bridge: a list of match patterns such as https://*.example.com/*');
	if (cfg.accountId !== undefined && !/^[0-9a-f]{32}$/.test(cfg.accountId)) bad.push('accountId: the 32 hex characters of the Cloudflare account id');
	if (cfg.vars !== undefined && (typeof cfg.vars !== 'object' || Array.isArray(cfg.vars))) bad.push('vars: an object of Worker variables');
	if (cfg.secrets !== undefined && !isStrings(cfg.secrets)) bad.push('secrets: a list of secret names');
	if (bad.length) throw new Error('annotate.config.json:\n  ' + bad.join('\n  '));
	return cfg;
}

export function requireConfig() {
	const cfg = loadConfig();
	if (!cfg) throw new Error('No annotate.config.json. Copy annotate.config.example.json to annotate.config.json and fill it in (README, "Deploy on Cloudflare").');
	return cfg;
}

/** The server the tools talk to: ANNOTATE_ORIGIN, else the configured host. '' when neither is set. */
export function serverOrigin(cfg = loadConfig()) {
	return (process.env.ANNOTATE_ORIGIN || (cfg ? `https://${cfg.hostname}` : '')).replace(/\/+$/, '');
}

/** The wrangler config of a deployment: the base plus its route, vars and secret names. */
export function wranglerConfig(cfg, base = readBase()) {
	const out = structuredClone(base);
	if (cfg.accountId) out.account_id = cfg.accountId;
	out.routes = [{ pattern: cfg.hostname, custom_domain: true }];
	const extra = Object.fromEntries(Object.entries(cfg.vars ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
	out.vars = {
		...base.vars,
		...extra,
		OWNER_EMAILS: cfg.owners.map((e) => e.trim()).join(','),
		CF_TEAM_DOMAIN: cfg.access?.teamDomain ?? '',
		CF_ACCESS_AUD: cfg.access?.aud ?? '',
	};
	out.secrets = { required: [...new Set([...(base.secrets?.required ?? []), ...(cfg.secrets ?? [])])] };
	return out;
}

/** Does a list of match patterns already cover this server? */
function covers(patterns, origin) {
	const url = new URL(origin);
	return patterns.some((pattern) => {
		const m = MATCH_RE.exec(pattern);
		if (!m || (m[1] !== '*' && m[1] + ':' !== url.protocol)) return false;
		const host = m[2];
		if (host === '*' || host === url.hostname) return true;
		return host.startsWith('*.') && (url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1)));
	});
}

/**
 * The extension's manifest: extension/manifest.base.json plus the origins where
 * the screenshot bridge runs (the server's own, then the deployment's pages).
 */
export function extensionManifest(base, { origin, bridge = [], name }) {
	const out = structuredClone(base);
	const fixed = out.content_scripts[0].matches;
	const matches = [...bridge];
	if (!covers([...matches, ...fixed], origin)) matches.push(`${new URL(origin).protocol}//${new URL(origin).hostname}/*`);
	out.content_scripts[0].matches = [...new Set([...matches, ...fixed])];
	if (name) out.name = name;
	return out;
}

export function writeJsonc(path, value, note) {
	writeFileSync(path, `// ${note}\n${JSON.stringify(value, null, '\t')}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	try {
		const cfg = requireConfig();
		if (!process.argv.includes('--check')) {
			writeJsonc(join(root, 'wrangler.jsonc'), wranglerConfig(cfg), 'Written by scripts/config.mjs from wrangler.base.jsonc and annotate.config.json. Change those two files, then run it again.');
		}
		const missing = [!cfg.access?.teamDomain && 'access.teamDomain', !cfg.access?.aud && 'access.aud'].filter(Boolean);
		console.log(`config: ${cfg.hostname}, ${cfg.owners.length} owner${cfg.owners.length > 1 ? 's' : ''}${process.argv.includes('--check') ? '' : ' → wrangler.jsonc'}`);
		if (missing.length) console.log(`config: ${missing.join(' and ')} not set yet. Nobody can sign in until both are (README, "Cloudflare Access setup").`);
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}
