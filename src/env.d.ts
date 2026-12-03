// Settings a deployment may leave out. `wrangler types` builds Env from
// wrangler.base.jsonc, which does not list them.
interface OptionalEnv {
	/** Mailchimp bridge (src/mailchimp.ts). Without it the bridge does nothing. */
	MAILCHIMP_API_KEY?: string;
	/** '1' on a server started by `npm run local` (src/local.ts). */
	LOCAL_MODE?: string;
	LOCAL_USER_EMAIL?: string;
	LOCAL_USER_NAME?: string;
}
interface Env extends OptionalEnv {}
declare namespace Cloudflare {
	interface Env extends OptionalEnv {}
}
