// Local mode: the Worker runs on a person's own computer (`npm run local`), with
// no Cloudflare Access in front of it. Whoever sits at that computer is the one
// person who signs in, and they are an owner.
//
// Two conditions, both required: the LOCAL_MODE var, and a request addressed to
// a loopback name. The second one stops a page on another site from reaching
// this server under a host name of its own (DNS rebinding): that request
// arrives carrying the site's name and gets no session. A Worker deployed with
// LOCAL_MODE left on signs nobody in, since no request reaches it by a loopback
// name.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface LocalEnv {
	LOCAL_MODE?: string;
	LOCAL_USER_EMAIL?: string;
	LOCAL_USER_NAME?: string;
}

export function localMode(env: LocalEnv): boolean {
	return env.LOCAL_MODE === '1';
}

export function isLoopback(url: URL): boolean {
	return LOOPBACK.has(url.hostname);
}

/** The person at the keyboard, as `npm run local` recorded them. */
export function localPerson(env: LocalEnv): { email: string; name: string } {
	const email = (env.LOCAL_USER_EMAIL ?? '').trim().toLowerCase() || 'you@localhost';
	return { email, name: (env.LOCAL_USER_NAME ?? '').trim() };
}
