// End-to-end test of local mode (`npm run local`): part of `npm test`.
//
// Runs the real Worker in workerd (Miniflare) the way scripts/local.mjs sets it
// up: LOCAL_MODE on, no Cloudflare Access values, no Workers AI and no Images
// binding. It covers who gets a session without Access (the person at this
// computer, at a loopback address) and who does not (any other host name), then
// one round of a person and their AI on a comment.
import { createHmac } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { Miniflare } from 'miniflare';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'local-test-secret';
const ME = 'me@example.com';
const HOME = 'http://127.0.0.1:8790';
const script = (await esbuild.build({
	entryPoints: [join(root, 'src/index.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral',
	mainFields: ['module', 'main'], conditions: ['workerd', 'worker', 'browser', 'import'],
	external: ['cloudflare:*', 'node:*'], logLevel: 'silent',
})).outputFiles[0].text;
const worker = (bindings) => new Miniflare({
	modules: [{ type: 'ESModule', path: 'index.mjs', contents: script }],
	compatibilityDate: '2026-07-31',
	compatibilityFlags: ['nodejs_compat'],
	durableObjects: {
		ROOMS: { className: 'FeedbackRoom', useSQLite: true },
		REGISTRY: { className: 'Registry', useSQLite: true },
	},
	r2Buckets: ['SHOTS'],
	bindings: { OWNER_EMAILS: '', CF_TEAM_DOMAIN: '', CF_ACCESS_AUD: '', SESSION_SECRET: SECRET, MAILCHIMP_ROOMS: '', PUBLIC_ITEM_ROOMS: '', ...bindings },
});
const mf = worker({ OWNER_EMAILS: ME, LOCAL_MODE: '1', LOCAL_USER_EMAIL: 'Me@Example.com', LOCAL_USER_NAME: 'Me Myself' });
const deployed = worker({});

const results = [];
const check = (name, ok, detail = '') => {
	results.push(ok);
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  ' + detail : ''}`);
};
async function login(base, { redirect, confirm, headers = {}, on = mf } = {}) {
	const q = new URLSearchParams();
	if (redirect !== undefined) q.set('redirect', redirect);
	if (confirm !== undefined) q.set('confirm', confirm);
	const res = await on.dispatchFetch(`${base}/auth/login?${q}`, { headers, redirect: 'manual' });
	const raw = await res.text();
	return { status: res.status, location: res.headers.get('location') ?? '', raw };
}
const tokenOf = (loc) => (/#annotate_token=([^&]+)$/.exec(loc) ?? [])[1];
const field = (html, name) => (new RegExp(`name="${name}" value="([^"]*)"`).exec(html) ?? [])[1]?.replace(/&amp;/g, '&');
async function api(token, path, init = {}) {
	const res = await mf.dispatchFetch(`${HOME}/api${path}`, {
		...init,
		headers: { Authorization: `Bearer ${token}`, ...(init.body && !init.headers ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
	});
	const text = await res.text();
	let body = null;
	try { body = JSON.parse(text); } catch { /* not JSON */ }
	return { status: res.status, body, text };
}
const sign = (payload, secret) => {
	const b64u = (s) => Buffer.from(s).toString('base64url');
	const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
	const body = b64u(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600, ...payload }));
	return `${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
};

try {
	// --- the person at this computer ---
	let r = await login(HOME);
	check('127.0.0.1: a session, no Access', r.status === 302 && r.location.startsWith(`${HOME}/#annotate_token=`), `status ${r.status}`);
	const mine = tokenOf(r.location);
	const me = (await api(mine, '/me')).body;
	check('the session is the local person, an owner', me?.email === ME && me?.name === 'Me Myself' && me?.role === 'owner' && me?.kind === 'human', JSON.stringify(me));
	for (const base of ['http://localhost:8790', 'http://[::1]:8790']) {
		r = await login(base);
		check(`${base}: a session`, r.status === 302 && !!tokenOf(r.location), `status ${r.status}`);
	}

	// --- any other name for this server ---
	for (const base of ['http://evil.example:8790', 'http://192.168.1.20:8790', 'http://127.0.0.1.evil.example:8790', 'http://localhost.evil.example:8790', 'https://annotate.example.com']) {
		r = await login(base, { redirect: base + '/' });
		check(`${base}: refused, no session`, r.status === 403 && !r.location && !r.raw.includes('annotate_token'), `status ${r.status}`);
	}
	r = await login('http://evil.example:8790', { redirect: 'http://evil.example:8790/', headers: { 'Cf-Access-Jwt-Assertion': sign({ email: ME, aud: [''] }, SECRET) } });
	check('another name with a made-up Access assertion: refused', r.status === 403 && !r.location);

	// --- a page that asks for the session: the question, as on a deployed server ---
	const PAGE = 'http://localhost:3000/app/page';
	r = await login(HOME, { redirect: PAGE });
	check('a site not seen before: question page, no session', r.status === 200 && !r.location && !r.raw.includes('annotate_token'), `status ${r.status}`);
	r = await login(HOME, { redirect: PAGE, confirm: field(r.raw, 'confirm') });
	check('after Continue: back to the page with a session', r.status === 302 && r.location.startsWith(PAGE + '#annotate_token='), r.location.slice(0, 60));
	r = await login(HOME, { redirect: 'https://evil.example/' });
	check('another site: asked again', r.status === 200 && !r.location);
	r = await login(HOME, { redirect: 'javascript:alert(1)' });
	check('a return address that is not http(s): refused', r.status === 400);

	// --- tokens ---
	check('no token: 401', (await api('', '/me')).status === 401);
	check('a token signed with another secret: 401', (await api(sign({ email: ME, name: 'x', role: 'owner', kind: 'human' }, 'another-secret'), '/me')).status === 401);
	const scripted = sign({ email: ME, name: "Me Myself's AI", role: 'owner', kind: 'agent', principal: ME }, SECRET);
	const asAgent = (await api(scripted, '/me')).body;
	check('a token signed as scripts/mint-token.mjs --local does: an owner agent', asAgent?.kind === 'agent' && asAgent?.role === 'owner' && asAgent?.principal === ME, JSON.stringify(asAgent));

	// --- a person and their AI on one comment ---
	const posted = await api(mine, '/rooms/local-test/comments', { method: 'POST', body: JSON.stringify({ text: 'Make this heading shorter', points: [[10, 10], [80, 40]], pageUrl: PAGE }) });
	check('the person posts a comment', posted.status === 200 && posted.body?.ok && !!posted.body?.id, posted.text.slice(0, 120));
	const room = posted.body?.room ?? 'local-test';
	const code = await api(mine, '/agent-token', { method: 'POST', body: JSON.stringify({ days: 1 }) });
	check('the person gets an AI code', code.status === 200 && !!code.body?.token && code.body?.name === "Me Myself's AI", code.text.slice(0, 120));
	const seen = await api(code.body?.token, `/rooms/${room}/comments`);
	check('the AI reads the comment', seen.status === 200 && seen.text.includes('Make this heading shorter'), seen.text.slice(0, 120));
	const reply = await api(code.body?.token, `/rooms/${room}/comments/${posted.body?.id}/replies`, { method: 'POST', body: JSON.stringify({ text: 'Done: six words now.' }) });
	check('the AI answers', reply.status === 200, reply.text.slice(0, 120));
	const thread = await api(mine, `/rooms/${room}/comments`);
	const answer = thread.body?.comments?.[0]?.replies?.[0];
	check('the person sees the answer, under the name of their AI', answer?.text === 'Done: six words now.' && answer?.author?.name === "Me Myself's AI", JSON.stringify(answer ?? thread.body).slice(0, 300));	check('an AI cannot make another AI code', (await api(code.body?.token, '/agent-token', { method: 'POST', body: '{}' })).status === 403);
	const resolved = await api(code.body?.token, `/rooms/${room}/comments/${posted.body?.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolved: true }) });
	const after = (await api(mine, `/rooms/${room}/comments`)).body?.comments?.[0];
	check('the AI resolves the comment, and the person sees it resolved', resolved.status === 200 && after?.resolved === true, `${resolved.text.slice(0, 120)} resolved=${after?.resolved}`);
	const index = await api(mine, '/index');
	check('the dashboard lists the room', index.status === 200 && index.text.includes(room), index.text.slice(0, 160));

	// --- what local mode leaves out ---
	r = await api(mine, '/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: new Uint8Array([1, 2, 3]) });
	check('dictation: 501, said plainly', r.status === 501 && /not set up/.test(r.body?.error ?? ''), r.text);
	r = await api(mine, `/rooms/${room}/images`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array([1, 2, 3]) });
	check('image upload: 501, said plainly', r.status === 501 && /not set up/.test(r.body?.error ?? ''), r.text);

	// --- a server without LOCAL_MODE is untouched ---
	r = await login(HOME, { on: deployed });
	check('no LOCAL_MODE, no Access values: 503 at a loopback address too', r.status === 503 && !r.location, `status ${r.status}`);
	await deployed.setOptions({
		modules: [{ type: 'ESModule', path: 'index.mjs', contents: script }], compatibilityDate: '2026-07-31', compatibilityFlags: ['nodejs_compat'],
		durableObjects: { ROOMS: { className: 'FeedbackRoom', useSQLite: true }, REGISTRY: { className: 'Registry', useSQLite: true } }, r2Buckets: ['SHOTS'],
		bindings: { OWNER_EMAILS: ME, CF_TEAM_DOMAIN: '', CF_ACCESS_AUD: '', SESSION_SECRET: SECRET, MAILCHIMP_ROOMS: '', PUBLIC_ITEM_ROOMS: '', LOCAL_MODE: 'true', LOCAL_USER_EMAIL: ME },
	});
	r = await login(HOME, { on: deployed });
	check('LOCAL_MODE set to anything but 1: not local mode', r.status === 503 && !r.location, `status ${r.status}`);
} catch (e) {
	check('test run', false, e?.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
} finally {
	await mf.dispose();
	await deployed.dispose();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
