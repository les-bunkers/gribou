// gribou.dev, the project's home. It serves the explainer page (public/about/)
// at the root, with the widget bundle and the fonts that page loads, from this
// Worker's assets (site/dist, written by scripts/build-site.mjs). There is no
// API here: the page's widget runs in its sandbox and answers itself.
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.hostname.startsWith('www.')) {
			url.hostname = url.hostname.slice(4);
			return Response.redirect(url.href, 301);
		}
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
