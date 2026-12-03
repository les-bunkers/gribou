// End-to-end test of /auth/login: `npm test`.
//
// Runs the real Worker in workerd (Miniflare, which comes with wrangler) with
// empty local storage. Cloudflare Access is stood in for by a key pair made
// here: the Worker's request for the team's certs is answered with the public
// half, and the test signs the identity assertions with the private half.
//
//   node scripts/test-login.mjs [--pages=<dir>]
//
// --pages writes the question pages it received into <dir> (site, extension,
// long host), to look at them in a browser. Served from another address, they
// need the font at <dir>/fonts/allo-1.1.0/ to show it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto as wc } from 'node:crypto';
import esbuild from 'esbuild';
import { Miniflare, Response as MfResponse } from 'miniflare';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pagesArg = process.argv.find((a) => a.startsWith('--pages='));
const pagesDir = pagesArg ? resolve(pagesArg.slice('--pages='.length)) : null;
if (pagesDir) mkdirSync(pagesDir, { recursive: true });
const savePage = (name, html) => pagesDir && writeFileSync(join(pagesDir, name), html);

const SELF = 'https://annotate.test';
const AUD = 'aud-test';
const SECRET = 'test-secret';
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const bundle = async (entry) =>
	(await esbuild.build({
		entryPoints: [join(root, entry)], bundle: true, format: 'esm', write: false, platform: 'neutral',
		mainFields: ['module', 'main'], conditions: ['workerd', 'worker', 'browser', 'import'],
		external: ['cloudflare:*', 'node:*'], logLevel: 'silent',
	})).outputFiles[0].text;

const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const pair = await wc.subtle.generateKey(RSA, true, ['sign', 'verify']);
const jwk = { ...(await wc.subtle.exportKey('jwk', pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
async function assertion(email, { aud = AUD, exp = Math.floor(Date.now() / 1000) + 600, key = pair.privateKey } = {}) {
	const head = b64url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }));
	const body = b64url(JSON.stringify({ email, aud: [aud], exp }));
	const sig = await wc.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(`${head}.${body}`));
	return `${head}.${body}.${b64url(sig)}`;
}

let certFetches = 0;
const mf = new Miniflare({
	modules: [{ type: 'ESModule', path: 'index.mjs', contents: await bundle('src/index.ts') }],
	compatibilityDate: '2026-07-31',
	compatibilityFlags: ['nodejs_compat'],
	durableObjects: {
		ROOMS: { className: 'FeedbackRoom', useSQLite: true },
		REGISTRY: { className: 'Registry', useSQLite: true },
	},
	r2Buckets: ['SHOTS'],
	bindings: {
		OWNER_EMAILS: 'owner@example.com', CF_TEAM_DOMAIN: 'team.example', CF_ACCESS_AUD: AUD,
		SESSION_SECRET: SECRET, MAILCHIMP_ROOMS: '{}', PUBLIC_ITEM_ROOMS: '',
	},
	outboundService(request) {
		if (request.url === 'https://team.example/cdn-cgi/access/certs') {
			certFetches++;
			return new MfResponse(JSON.stringify({ keys: [jwk] }), { headers: { 'Content-Type': 'application/json' } });
		}
		return new MfResponse('not stubbed', { status: 404 });
	},
});

const results = [];
const check = (name, ok, detail = '') => {
	results.push(ok);
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  ' + detail : ''}`);
};
/** One request to /auth/login. `text` is the page without the <wbr> break hints of a host name. */
async function login(email, redirect, { confirm, jwt } = {}) {
	const q = new URLSearchParams();
	if (redirect !== undefined) q.set('redirect', redirect);
	if (confirm !== undefined) q.set('confirm', confirm);
	const headers = {};
	const a = jwt !== undefined ? jwt : email ? await assertion(email) : null;
	if (a) headers['Cf-Access-Jwt-Assertion'] = a;
	const res = await mf.dispatchFetch(`${SELF}/auth/login?${q}`, { headers, redirect: 'manual' });
	const raw = await res.text();
	return { status: res.status, location: res.headers.get('location') ?? '', headers: res.headers, raw, text: raw.replaceAll('<wbr>', '') };
}
const field = (html, name) => (new RegExp(`name="${name}" value="([^"]*)"`).exec(html) ?? [])[1]?.replace(/&amp;/g, '&');
const tokenOf = (loc) => (/#annotate_token=([^&]+)$/.exec(loc) ?? [])[1];
const me = async (token) => (await mf.dispatchFetch(`${SELF}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).json();

try {
	const A = 'reviewer@client.example', B = 'other@client.example', O = 'owner@example.com';
	const PAGE = 'https://client.example/review/page?x=1&y=a%20b#section';
	const PAGE_BACK = 'https://client.example/review/page?x=1&y=a%20b';

	// --- who gets in at all ---
	let r = await login(null, PAGE);
	check('no Access assertion: 401, no token', r.status === 401 && !r.location);
	r = await login(A, PAGE, { jwt: await assertion(A, { aud: 'another-app' }) });
	check('assertion for another Access application: 401', r.status === 401);
	r = await login(A, PAGE, { jwt: await assertion(A, { exp: Math.floor(Date.now() / 1000) - 5 }) });
	check('expired assertion: 401', r.status === 401);
	const stranger = await wc.subtle.generateKey(RSA, true, ['sign', 'verify']);
	r = await login(A, PAGE, { jwt: await assertion(A, { key: stranger.privateKey }) });
	check('assertion signed by another key: 401', r.status === 401);

	// --- return addresses refused outright ---
	for (const bad of ['javascript:alert(1)', '//evil.example/', 'ftp://evil.example/', 'https://client.example@evil.example/', 'https://u:p@evil.example/', 'not a url', 'data:text/html,x', '/relative']) {
		r = await login(A, bad);
		check(`refused: ${bad}`, r.status === 400 && !r.location, `status ${r.status}`);
	}

	// --- the Annotate server itself is never asked about ---
	r = await login(O, undefined);
	check('no redirect: back to the dashboard with a token', r.status === 302 && r.location.startsWith(`${SELF}/#annotate_token=`), r.location.slice(0, 60));
	const owner = await me(tokenOf(r.location));
	check('owner email gets the owner role', owner.role === 'owner' && owner.email === O && owner.kind === 'human', JSON.stringify(owner));
	r = await login(A, SELF + '/');
	check('own origin: no question', r.status === 302 && r.location.startsWith(`${SELF}/#annotate_token=`));

	// --- a site this person has not signed in on: the question ---
	r = await login(A, PAGE);
	check('first sign-in on a site: question page, no token', r.status === 200 && !r.location && !r.raw.includes('annotate_token'), `status ${r.status}`);
	check('question names the site, the person and the 14 days', r.text.includes('client.example?</span>') && r.text.includes(`<b>${A}</b>`) && r.text.includes('For 14 days'));
	check('form returns to /auth/login with the address minus its fragment', field(r.raw, 'redirect') === PAGE_BACK && r.raw.includes('<form method="get" action="/auth/login">'), field(r.raw, 'redirect'));
	const csp = r.headers.get('content-security-policy') ?? '';
	check('page cannot be framed, cached or scripted',
		r.headers.get('x-frame-options') === 'DENY' && csp.includes("frame-ancestors 'none'") && csp.includes("default-src 'none'")
		&& r.headers.get('cache-control') === 'no-store' && !/<script/i.test(r.raw), csp);
	const confirmA = field(r.raw, 'confirm') ?? '';
	check('confirm value has the expected shape', /^\d+\.[A-Za-z0-9_-]{43}$/.test(confirmA), confirmA);
	savePage('confirm-site.html', r.raw);
	r = await login(A, PAGE);
	check('asking again without answering: still the question', r.status === 200);

	// --- answers that must not count ---
	r = await login(A, PAGE, { confirm: confirmA.slice(0, -2) + (confirmA.endsWith('AA') ? 'BB' : 'AA') });
	check('altered confirm: question again', r.status === 200 && !r.location);
	r = await login(A, PAGE, { confirm: '' });
	check('empty confirm: question again', r.status === 200);
	r = await login(A, PAGE, { confirm: '1' });
	check('made-up confirm: question again', r.status === 200);
	r = await login(A, 'https://evil.example/', { confirm: confirmA });
	check("another site with this site's confirm: question for that site", r.status === 200 && r.text.includes('evil.example?</span>') && !r.location);
	r = await login(B, PAGE, { confirm: confirmA });
	check("another person with this person's confirm: question", r.status === 200 && r.text.includes(`<b>${B}</b>`) && !r.location);
	const [exp, sig] = confirmA.split('.');
	r = await login(A, PAGE, { confirm: `${Number(exp) + 3600}.${sig}` });
	check('confirm with a later expiry: question again', r.status === 200);
	const session = tokenOf((await login(A, SELF + '/')).location);
	r = await login(A, PAGE, { confirm: session });
	check('a session token is not a confirm', r.status === 200);
	const asSession = await mf.dispatchFetch(`${SELF}/api/me`, { headers: { Authorization: `Bearer ${confirmA}` } });
	await asSession.arrayBuffer();
	check('a confirm is not a session token', asSession.status === 401, `status ${asSession.status}`);
	r = await login(A, PAGE);
	check('none of those attempts made the site known', r.status === 200);

	// --- the answer ---
	r = await login(A, PAGE, { confirm: confirmA });
	check('valid confirm: back to the page with a token', r.status === 302 && r.location.startsWith(PAGE_BACK + '#annotate_token='), r.location.slice(0, 70));
	const reviewer = await me(tokenOf(r.location));
	check('token is this person, reviewer role', reviewer.email === A && reviewer.role === 'reviewer', JSON.stringify(reviewer));
	r = await login(A, PAGE);
	check('same person, same site, later: no question', r.status === 302 && !!tokenOf(r.location));
	r = await login(A, 'https://client.example/another/page');
	check('same site, another page: no question', r.status === 302 && r.location.startsWith('https://client.example/another/page#annotate_token='));
	r = await login('Reviewer@Client.Example', PAGE);
	check('same person, other letter case: no question', r.status === 302);

	// --- what stays unknown ---
	r = await login(B, PAGE);
	check('another person on that site: asked', r.status === 200);
	for (const other of ['http://client.example/review/page', 'https://client.example:8443/', 'https://www.client.example/', 'https://client.example.evil.example/', 'https://evil.example/']) {
		r = await login(A, other);
		check(`still asked: ${other}`, r.status === 200 && !r.location, `status ${r.status}`);
	}
	r = await login(A, 'http://client.example/review/page');
	check('plain http is shown with its scheme', r.text.includes('http://client.example?</span>'));

	// --- the extension's sign-in ---
	const EXT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/';
	r = await login(A, EXT);
	check('extension return address: asked in extension words, with its ID', r.status === 200 && r.text.includes('a browser extension?') && r.text.includes('Extension ID abcdefghijklmnopabcdefghijklmnop'));
	savePage('confirm-ext.html', r.raw);
	r = await login(A, EXT, { confirm: field(r.raw, 'confirm') });
	check('extension confirm: token back to the extension', r.status === 302 && r.location.startsWith(EXT + '#annotate_token='));
	r = await login(A, 'https://ponmlkjihgfedcbaponmlkjihgfedcba.chromiumapp.org/');
	check('another extension: asked', r.status === 200);

	// --- text that reaches the page ---
	r = await login(`a"<i>&'x@client.example`, 'https://xn--e1afmkfd.xn--p1ai/%22%3E%3Cscript%3Ealert(1)%3C/script%3E?q="><b>');
	check('person and address are escaped', r.status === 200 && !/<i>|<script|"><b>/.test(r.raw.replace(/<style>[\s\S]*?<\/style>/, '')) && r.raw.includes('&lt;i&gt;'));
	r = await login(A, 'https://a-very-long-subdomain-name-for-a-preview-deployment.staging.client-company-name.example/');
	check('long host: smaller type, breaks after its dots', r.raw.includes('class="site long"') && r.raw.includes('.<wbr>staging.<wbr>'));
	savePage('confirm-long.html', r.raw);

	// --- the Continue value runs out ---
	const lib = await import('data:text/javascript;base64,' + Buffer.from(await bundle('src/login.ts')).toString('base64'));
	const who = ['a@b.example', 'https://x.example'];
	const fresh = await lib.signConfirm('s', ...who);
	const stale = await lib.signConfirm('s', ...who, Date.now() - (lib.CONFIRM_TTL_S + 5) * 1000);
	check(`confirm: a fresh one verifies; one past its ${lib.CONFIRM_TTL_S / 60} minutes or made with another secret does not`,
		(await lib.verifyConfirm('s', fresh, ...who)) === true && (await lib.verifyConfirm('s', stale, ...who)) === false && (await lib.verifyConfirm('t', fresh, ...who)) === false);

	check('team certs fetched once (cached)', certFetches === 1, `fetches: ${certFetches}`);
} catch (e) {
	check('test run', false, e?.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
	await mf.dispose();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${pagesDir ? `, pages in ${pagesDir}` : ''}`);
process.exit(failed ? 1 : 0);
