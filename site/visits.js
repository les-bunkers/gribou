// gribou.dev counts its visits with PostHog, and this file is the whole of it.
// scripts/build-site.mjs adds it to the site's copy of the page: the /about/
// page that a Gribou server serves carries none of this.
//
// The page tells its visitors that nothing they draw or write is saved or
// sent, and the count keeps to that:
//   - no cookie and no storage (PostHog's cookieless mode), no profile of a
//     person, no recording of the screen, no heatmap;
//   - no automatic capture of clicks, which would send the text of whatever
//     was clicked. What goes out is a page view and the few events below. Each
//     says that something happened, never what was drawn or written;
//   - every request goes to this origin, under /m/ (site/worker.js passes it
//     on to PostHog), so the page still talks to no other server;
//   - a browser that sends Do Not Track is not counted.
//
// The PostHog project has to have cookieless tracking turned on (Settings,
// Web analytics): without it PostHog drops every event this file sends.
(() => {
	// The project's public key: it identifies the project and reads nothing.
	const KEY = 'phc_wCQYfFFScA8Ytrd57dbabWsmvshc8hcYhqGRBqTekghC';
	// The count belongs to this site. A copy served anywhere else stays quiet.
	const HOME = 'gribou.dev';
	if (!KEY || location.hostname !== HOME) return;
	// A browser that asks not to be tracked is not counted. PostHog's own
	// setting for this has no effect in cookieless mode, so the check is made
	// here and the library never loads.
	if (navigator.doNotTrack === '1' || window.doNotTrack === '1') return;

	const HOST = location.origin + '/m';
	let hog = null;
	const early = [];

	// `leaving` is for a click that takes the visitor away: the event has to
	// outlive the page.
	function send(name, props = {}, leaving = false) {
		const options = leaving ? { transport: 'sendBeacon' } : undefined;
		if (hog) hog.capture(name, props, options);
		else { early.push([name, props, options]); boot(); }
	}

	// The library loads once the page has settled, or at the first press or
	// key, whichever comes first: the page paints without waiting for it.
	let booted = false;
	function boot() {
		if (booted) return;
		booted = true;
		const tag = document.createElement('script');
		tag.src = HOST + '/static/array.js';
		tag.async = true;
		tag.addEventListener('load', () => {
			const lib = window.posthog;
			if (typeof lib?.init !== 'function') return;
			lib.init(KEY, {
				api_host: HOST,
				ui_host: 'https://us.posthog.com',
				defaults: '2025-11-30',
				cookieless_mode: 'always',
				person_profiles: 'never',
				autocapture: false,
				rageclick: false,
				capture_pageview: true,
				capture_pageleave: true,
				capture_heatmaps: false,
				capture_dead_clicks: false,
				capture_exceptions: false,
				capture_performance: { web_vitals: true, network_timing: false },
				disable_session_recording: true,
				disable_surveys: true,
				disable_web_experiments: true,
				advanced_disable_flags: true,
				loaded: (ready) => {
					// The language the page is shown in, on every event.
					ready.register({ page_lang: document.documentElement.lang });
					hog = ready;
					for (const [name, props, options] of early.splice(0)) ready.capture(name, props, options);
				},
			});
		});
		document.head.appendChild(tag);
	}
	const settled = () => (window.requestIdleCallback ? requestIdleCallback(boot, { timeout: 2000 }) : setTimeout(boot, 200));
	if (document.readyState === 'complete') settled();
	else addEventListener('load', settled, { once: true });
	for (const type of ['pointerdown', 'keydown']) addEventListener(type, boot, { once: true, capture: true, passive: true });

	// Where on the page something was clicked: the section's id, else its name.
	const place = (el) => {
		const at = el.closest('section, header, footer');
		return at ? (at.id || at.classList[0] || at.tagName.toLowerCase()) : 'page';
	};

	document.addEventListener('click', (e) => {
		const el = e.target instanceof Element ? e.target : null;
		if (!el) return;
		// A command copied from the page (the page's own text, not the visitor's).
		const copy = el.closest('button[data-copy]');
		if (copy) { send('command_copied', { command: copy.dataset.copy.split('\n')[0].slice(0, 80), place: place(copy) }); return; }
		const a = el.closest('a[href]');
		if (!a) return;
		if (a.dataset.lang) { send('language_switched', { to: a.dataset.lang }, true); return; }
		// A link that leaves the site: the repository, the README, the typeface.
		let url = null;
		try { url = new URL(a.href, location.href); } catch { return; }
		if (url.origin !== location.origin && url.protocol.startsWith('http')) send('outbound_clicked', { to: url.host + url.pathname + url.hash, place: place(a) }, true);
	}, true);

	// The demo. The sandbox says when its room changed, and its store tells a
	// visitor's comment from the staged ones by its date: the staged review is
	// older than the page. Only the kind of mark is read, never its text.
	const opened = performance.timeOrigin;
	const counted = new Set();
	function readDemo() {
		const room = window.annotateSandbox;
		if (!room) return;
		const me = room.me().name;
		for (const c of room.comments()) {
			const mine = c.createdAt >= opened;
			if (mine && !counted.has(c.id)) {
				counted.add(c.id);
				send('demo_comment_posted', {
					shape: c.shape ?? c.marks?.[0]?.shape ?? 'none',
					marks: c.marks?.length ?? 1,
					text_edit: !!(c.textEdit ?? c.marks?.some((m) => m.textEdit)),
					style_change: !!(c.styles ?? c.marks?.some((m) => m.styles)),
				});
			}
			for (const r of c.replies ?? []) {
				if (r.createdAt < opened || r.author?.name !== me || counted.has(r.id)) continue;
				counted.add(r.id);
				send('demo_reply_posted', { on: mine ? 'own_comment' : 'staged_comment' });
			}
		}
	}
	addEventListener('annotate-sandbox:change', readDemo);
	readDemo();

	// A visitor who opens comment mode has started the demo. The widget's
	// marking surface says so (its shadow root is open in the build this page
	// loads), and the widget arrives after the page, so look for it for a while.
	let tries = 0;
	const look = setInterval(() => {
		const surface = document.getElementById('annotate-root')?.shadowRoot?.getElementById('overlay');
		if (!surface) { if (++tries > 120) clearInterval(look); return; }
		clearInterval(look);
		const check = () => {
			if (!surface.classList.contains('commenting')) return;
			watch.disconnect();
			send('demo_started');
		};
		const watch = new MutationObserver(check);
		watch.observe(surface, { attributes: true, attributeFilter: ['class'] });
		check();
	}, 500);
})();
