// Annotate extension service worker. Three jobs:
//  1. Toolbar toggle: clicking the icon turns Annotate on or off for every
//     page. On = widget.js (the widget's extension build) runs as a content
//     script on every http(s) page, in the extension's isolated world, so the
//     page's own scripts never see the session token. Off = new pages skip it
//     and pages already showing it hide it (the widget watches `enabled`).
//  2. Sign-in: one token in chrome.storage.local serves every site. The widget
//     asks for {type:'login'}; the Access sign-in runs in a popup and its
//     redirect lands on this extension's chromiumapp.org URL.
//  3. Screenshots via chrome.tabs.captureVisibleTab, which needs the
//     <all_urls> host permission:
//     - {type:'capture-self'} comes from the extension's own widget, which only
//       this extension's content scripts can send;
//     - {type:'capture'} comes through content.js, the bridge for pages that
//       load the widget with their own tag. A page can post to that bridge, so
//       it only exists on the origins in manifest.json → content_scripts and
//       the origin is checked again here.
//     Either way, only the sender's own tab, while it is visible. The bridge
//     answers the top frame only; the extension's own widget may also ask from
//     the frame of width mode (see 'stage-frame').
//  4. Width mode: {type:'stage-frame'} from the top frame's widget runs
//     widget.js in the frame that widget marked (content scripts only reach
//     top frames).

// config.js (written by `npm run build`) = the Annotate server's origin.
importScripts('config.js');
const ORIGIN = self.ANNOTATE_ORIGIN;
const SCRIPT_ID = 'annotate-widget';

const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

// Chrome match pattern → RegExp. `*.host` also matches the bare host, and a
// pattern without a port matches any port (as Chrome does).
function compile(pattern) {
	const m = /^(\*|https?):\/\/(\*|\*\.[^/*]+|[^/*]+)(\/.*)$/.exec(pattern);
	if (!m) return null;
	const scheme = m[1] === '*' ? 'https?' : m[1];
	const host = m[2] === '*' ? '[^/]+'
		: m[2].startsWith('*.') ? `(?:[^/]+\\.)?${escapeRe(m[2].slice(2))}(?::\\d+)?`
		: `${escapeRe(m[2])}(?::\\d+)?`;
	const path = m[3].split('*').map(escapeRe).join('.*');
	return new RegExp(`^${scheme}://${host}${path}$`);
}

const bridgeOrigins = chrome.runtime.getManifest().content_scripts
	.flatMap((c) => c.matches)
	.map(compile)
	.filter(Boolean);

// ---------- toggle ----------

async function isEnabled() {
	return (await chrome.storage.local.get('enabled')).enabled === true;
}

function showState(on) {
	chrome.action.setBadgeText({ text: on ? 'ON' : '' });
	chrome.action.setBadgeBackgroundColor({ color: '#D9381A' });
	chrome.action.setTitle({ title: on ? 'Annotate is on: click to turn it off' : 'Annotate is off: click to turn it on' });
}

// The registered script covers pages loaded from now on; tabs already open
// get the widget injected once. The widget refuses to run twice on one page.
async function apply(on) {
	showState(on);
	const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
	if (!on) {
		if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
		return;
	}
	if (!registered.length) {
		await chrome.scripting.registerContentScripts([{
			id: SCRIPT_ID,
			matches: ['http://*/*', 'https://*/*'],
			excludeMatches: [`${ORIGIN}/*`],
			js: ['widget.js'],
			runAt: 'document_idle',
		}]);
	}
	const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
	await Promise.all(tabs.filter((t) => !t.url.startsWith(ORIGIN + '/')).map(async (t) => {
		try {
			const [{ result: present }] = await chrome.scripting.executeScript({
				target: { tabId: t.id },
				func: () => !!document.getElementById('annotate-root'),
			});
			// Already there: the widget unhides itself from the storage change.
			if (!present) await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['widget.js'] });
		} catch {
			/* discarded tab, error page, store page: nothing to inject into */
		}
	}));
}

chrome.action.onClicked.addListener(async () => {
	const on = !(await isEnabled());
	await chrome.storage.local.set({ enabled: on });
	await apply(on);
});

// Badge and registration survive restarts and extension reloads.
chrome.runtime.onStartup.addListener(async () => showState(await isEnabled()));
chrome.runtime.onInstalled.addListener(async () => apply(await isEnabled()));

// ---------- sign-in ----------

let signingIn = null;
function signIn() {
	signingIn ??= (async () => {
		try {
			const redirect = chrome.identity.getRedirectURL();
			const back = await chrome.identity.launchWebAuthFlow({
				url: `${ORIGIN}/auth/login?redirect=${encodeURIComponent(redirect)}`,
				interactive: true,
			});
			const token = /annotate_token=([^&]+)/.exec(new URL(back).hash)?.[1];
			if (token) await chrome.storage.local.set({ token });
		} catch {
			/* popup closed or sign-in failed: the widget stays signed out */
		} finally {
			signingIn = null;
		}
	})();
	return signingIn;
}

// ---------- messages ----------

function capture(tab, sendResponse) {
	// captureVisibleTab shoots the window's active tab; a background tab asking
	// would get someone else's pixels.
	if (!tab.active) {
		sendResponse({ error: 'tab not visible' });
		return false;
	}
	chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }).then(
		(dataUrl) => sendResponse({ dataUrl }),
		(err) => sendResponse({ error: String(err?.message ?? err) })
	);
	return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
	if (sender.id !== chrome.runtime.id) return false;
	const tab = sender.tab;
	if (msg?.type === 'login') {
		void signIn();
		return false;
	}
	if (msg?.type === 'capture-self') {
		// From the top frame, or from the frame of width mode: the widget only
		// runs in a frame that 'stage-frame' below put it into.
		if (!tab) {
			sendResponse({ error: 'no tab' });
			return false;
		}
		return capture(tab, sendResponse);
	}
	// Width mode: the widget in the top frame shows the page again in a frame it
	// marked, and content scripts only reach top frames. Find that frame and run
	// the widget in it, unless it is there already.
	if (msg?.type === 'stage-frame') {
		if (!tab || sender.frameId !== 0) return false;
		void (async () => {
			try {
				const found = await chrome.scripting.executeScript({
					target: { tabId: tab.id, allFrames: true },
					func: () => {
						try {
							return !!window.frameElement?.hasAttribute('data-annotate-frame') && !document.getElementById('annotate-root');
						} catch {
							return false;
						}
					},
				});
				const frameIds = found.filter((f) => f.result === true && f.frameId !== 0).map((f) => f.frameId);
				if (frameIds.length) await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds }, files: ['widget.js'] });
			} catch {
				/* the frame left, or shows a page nothing can be injected into */
			}
		})();
		return false;
	}
	if (msg?.type === 'capture') {
		if (!tab || sender.frameId !== 0 || !bridgeOrigins.some((re) => re.test(sender.url ?? ''))) {
			sendResponse({ error: 'origin not allowed' });
			return false;
		}
		return capture(tab, sendResponse);
	}
	return false;
});
