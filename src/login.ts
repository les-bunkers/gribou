// Where /auth/login may send a person back, and the page that asks first.
//
// The sign-in hands the session token to the page that asked for it, in the
// URL fragment, and that page's scripts can then act as the person. A link
// built by someone else can name any site as the return address. So a site
// this person has not signed in on before gets a question that names it, and
// the token leaves only after they answer. The answer is kept per person and
// per origin in the Registry (`login_sites`).

import { b64url, b64urlDecode } from './jwt';

const enc = new TextEncoder();
/** How long the Continue button of one question page stays valid. */
export const CONFIRM_TTL_S = 10 * 60;

export interface LoginTarget {
	/** The return address, without its fragment. */
	href: string;
	origin: string;
	/** What the question shows: the host, with the scheme when it is not https. */
	label: string;
	/** The Annotate server itself (the dashboard's sign-in): never asked. */
	self: boolean;
	/** Set when the address is a browser extension's sign-in return URL. */
	extensionId: string | null;
}

export function parseRedirect(raw: string, selfOrigin: string): LoginTarget | null {
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
	// `https://known.example@other.example/` reads like one site and is another.
	if (u.username || u.password) return null;
	u.hash = '';
	const ext = u.protocol === 'https:' ? /^([a-p]{32})\.chromiumapp\.org$/.exec(u.hostname) : null;
	return {
		href: u.href,
		origin: u.origin,
		label: u.protocol === 'https:' ? u.host : u.origin,
		self: u.origin === selfOrigin,
		extensionId: ext ? ext[1] : null,
	};
}

// The Continue button carries a value only this server can make, tied to the
// person, the site and a few minutes: a request that did not come from the
// question page cannot answer it. The signed text can never be the signing
// input of a session token (that one has no colon, bracket or quote).
const hmacKey = (secret: string) =>
	crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const signedText = (email: string, origin: string, exp: number) =>
	enc.encode('annotate-login-confirm:' + JSON.stringify([email.toLowerCase(), origin, exp]));

export async function signConfirm(secret: string, email: string, origin: string, now = Date.now()): Promise<string> {
	const exp = Math.floor(now / 1000) + CONFIRM_TTL_S;
	const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), signedText(email, origin, exp));
	return `${exp}.${b64url(sig)}`;
}

export async function verifyConfirm(secret: string, value: string, email: string, origin: string, now = Date.now()): Promise<boolean> {
	const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
	if (!m) return false;
	const exp = Number(m[1]);
	if (exp < now / 1000) return false;
	return crypto.subtle.verify('HMAC', await hmacKey(secret), b64urlDecode(m[2]), signedText(email, origin, exp));
}

const esc = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

// No script runs on this page and nothing may frame it, so the button cannot
// be pressed for the person. form-action stays unset: Chrome applies it to
// the redirect that follows the form, which leads to the site.
const PAGE_HEADERS = {
	'Content-Type': 'text/html;charset=utf-8',
	'Cache-Control': 'no-store',
	'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'no-referrer',
	'X-Robots-Tag': 'noindex',
};

const PAGE_CSS = `
@font-face{font-family:"Annotate Allo";src:url(/fonts/allo-1.1.0/AlloVariableFriendly.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{--bg:#F6F5F2;--ink:#17161B;--muted:#5F5E66;--site:#B8301A;--accent:#FF4D2E;--button:#D9381A;--button-hover:#BF3017;--ring:#17161B}
@media (prefers-color-scheme:dark){:root{--bg:#17161B;--ink:#F4F3F0;--muted:#A9A8B0;--site:#FF8163;--button:#D9381A;--button-hover:#BF3017;--ring:#F4F3F0}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:400 17px/1.45 "Annotate Allo",system-ui,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:472px;margin:0 auto;padding:clamp(40px,13vh,128px) 24px 48px}
.brand{display:flex;align-items:center;gap:10px;font-weight:600;font-size:15px;line-height:1}
.disc{display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--accent);color:#fff}
.disc svg{width:15px;height:15px}
h1{margin:40px 0 0;font-size:clamp(30px,8.4vw,40px);line-height:1.04;font-weight:640;letter-spacing:0;text-wrap:balance}
.site{display:block;color:var(--site);overflow-wrap:anywhere}
.site.long{margin-top:8px;font-size:clamp(21px,5.8vw,27px);line-height:1.16}
.id{margin:14px 0 0;color:var(--muted);font-size:14px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
p{margin:20px 0 0;text-wrap:pretty}
.id + p{margin-top:16px}
b{font-weight:600;overflow-wrap:anywhere}
form{margin:32px 0 0}
button{appearance:none;border:0;border-radius:14px;background:var(--button);color:#fff;font:600 17px/1 "Annotate Allo",system-ui,"Segoe UI",Roboto,sans-serif;
	min-height:52px;padding:0 28px;cursor:pointer;scale:1;
	transition:background-color .24s ease-out,scale .24s ease-out}
button:hover{background:var(--button-hover);transition-duration:.16s}
button:active{scale:.96;transition-duration:.08s}
button:focus-visible{outline:2px solid var(--ring);outline-offset:3px}
.note{margin-top:28px;color:var(--muted);font-size:14.5px}
@media (max-width:480px){button{width:100%}}
@media (prefers-reduced-motion:reduce){button{transition:none}button:active{scale:1}}
`;

const PEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

/** The question a person answers once per site: "Sign in on <site>?". `days` = how long the session token lasts. */
export function confirmPage(target: LoginTarget, email: string, confirm: string, days: number): Response {
	const who = `<b>${esc(email)}</b>`;
	const copy = target.extensionId
		? {
			heading: 'Sign in from <span class="site">a browser extension?</span>',
			id: `<p class="id">Extension ID ${esc(target.extensionId)}</p>`,
			what: `You are signing in as ${who}. For ${days} days this extension can use Annotate as you: read comments and post in your name.`,
			when: 'Continue only if you just pressed the Annotate button in your browser.',
			note: 'Annotate asks once for each extension. If you did not start this, close this window.',
		}
		: {
			// A long host is set smaller and may break after its dots, so the end
			// of the name (the part that says whose site it is) stays in one piece.
			heading: `Sign in on <span class="site${target.label.length > 24 ? ' long' : ''}">${esc(target.label).replace(/\./g, '.<wbr>')}?</span>`,
			id: '',
			what: `You are signing in as ${who}. For ${days} days this site can use Annotate as you: read comments and post in your name.`,
			when: 'Continue only if you opened that page yourself to leave feedback on it.',
			note: 'Annotate asks once for each site. If a link you did not expect brought you here, close this tab.',
		};
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Sign in to Annotate</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<main>
	<div class="brand"><span class="disc">${PEN}</span>Annotate</div>
	<h1>${copy.heading}</h1>
	${copy.id}
	<p>${copy.what}</p>
	<p>${copy.when}</p>
	<form method="get" action="/auth/login">
		<input type="hidden" name="redirect" value="${esc(target.href)}">
		<input type="hidden" name="confirm" value="${esc(confirm)}">
		<button type="submit">Continue</button>
	</form>
	<p class="note">${copy.note}</p>
</main>
</body>
</html>`;
	return new Response(html, { headers: PAGE_HEADERS });
}
