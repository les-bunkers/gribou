// Cloudflare Access puts a signed JWT on requests that passed its login
// (Cf-Access-Jwt-Assertion). We verify it against the team's public keys —
// never trust the header bare, since the Worker is also reachable off-policy.

interface AccessKey extends JsonWebKey {
	kid: string;
}

let certCache: { keys: AccessKey[]; fetchedAt: number } | null = null;
const CERT_TTL_MS = 60 * 60 * 1000;

function b64urlToBytes(s: string): Uint8Array {
	const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function teamKeys(teamDomain: string): Promise<AccessKey[]> {
	if (certCache && Date.now() - certCache.fetchedAt < CERT_TTL_MS) return certCache.keys;
	const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
	if (!res.ok) throw new Error(`certs fetch failed: ${res.status}`);
	const data = await res.json<{ keys: AccessKey[] }>();
	certCache = { keys: data.keys, fetchedAt: Date.now() };
	return data.keys;
}

/** Returns the verified email, or null if the assertion is missing/invalid. */
export async function verifyAccessJwt(
	request: Request,
	teamDomain: string,
	aud: string
): Promise<string | null> {
	const token = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!token || !teamDomain || !aud) return null;
	const parts = token.split('.');
	if (parts.length !== 3) return null;

	let header: { kid?: string; alg?: string };
	let payload: { email?: string; aud?: string | string[]; exp?: number };
	try {
		header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
		payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
	} catch {
		return null;
	}
	if (header.alg !== 'RS256' || !header.kid) return null;

	const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!auds.includes(aud)) return null;
	if (!payload.exp || payload.exp < Date.now() / 1000) return null;
	if (!payload.email) return null;

	const jwk = (await teamKeys(teamDomain)).find((k) => k.kid === header.kid);
	if (!jwk) {
		certCache = null; // key rotation — refetch once
		const retry = (await teamKeys(teamDomain)).find((k) => k.kid === header.kid);
		if (!retry) return null;
		return (await verifySig(retry, parts)) ? payload.email : null;
	}
	return (await verifySig(jwk, parts)) ? payload.email : null;
}

async function verifySig(jwk: AccessKey, parts: string[]): Promise<boolean> {
	const key = await crypto.subtle.importKey(
		'jwk',
		jwk,
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['verify']
	);
	return crypto.subtle.verify(
		'RSASSA-PKCS1-v1_5',
		key,
		b64urlToBytes(parts[2]),
		new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
	);
}
