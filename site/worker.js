// gribou.dev, the project's home. It serves the explainer page (public/about/)
// at the root, with the widget bundle and the fonts that page loads, from this
// Worker's assets (site/dist, written by scripts/build-site.mjs). There is no
// API here: the page's widget runs in its sandbox and answers itself.
//
// The site counts its visits with PostHog (site/visits.js). Those requests come
// here, under /m/, and this Worker passes them on, so the page talks to its own
// origin only.
const COUNT = '/m/';
const COUNT_API = 'us.i.posthog.com';
const COUNT_FILES = 'us-assets.i.posthog.com';

async function count(request, url, ctx) {
	const path = url.pathname.slice(COUNT.length - 1) + url.search;
	// The library and its settings are files: kept in the edge cache.
	if (path.startsWith('/static/') || path.startsWith('/array/')) {
		if (request.method !== 'GET') return new Response(null, { status: 405 });
		let response = await caches.default.match(request);
		if (!response) {
			response = await fetch(`https://${COUNT_FILES}${path}`);
			if (response.ok) ctx.waitUntil(caches.default.put(request, response.clone()));
		}
		return response;
	}
	// An event. PostHog places a visit by its address, so the visitor's is
	// passed on in place of this Worker's; cookies and credentials are not.
	const headers = new Headers(request.headers);
	headers.delete('cookie');
	if (!/^Bearer ph[csx]_/.test(headers.get('authorization') ?? '')) headers.delete('authorization');
	const ip = request.headers.get('CF-Connecting-IP');
	if (ip) headers.set('X-Forwarded-For', ip);
	else headers.delete('X-Forwarded-For');
	const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer();
	return fetch(`https://${COUNT_API}${path}`, { method: request.method, headers, body, redirect: request.redirect });
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.hostname.startsWith('www.')) {
			url.hostname = url.hostname.slice(4);
			return Response.redirect(url.href, 301);
		}
		if (url.pathname.startsWith(COUNT)) return count(request, url, ctx);
		// One address for the page: the root. The page's own links point at /about/.
		if (url.pathname === '/about' || url.pathname === '/about/' || url.pathname === '/about/index.html') {
			return Response.redirect(new URL('/' + url.search, url).href, 301);
		}
		if (url.pathname === '/' || url.pathname === '/index.html') {
			return env.ASSETS.fetch(new Request(new URL('/about/', url), request));
		}
		return env.ASSETS.fetch(request);
	},
};
