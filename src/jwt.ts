const enc = new TextEncoder();

export interface Session {
	email: string;
	name: string;
	role: 'owner' | 'reviewer';
	/** Who is behind the session: a person or an automated agent. Absent on tokens minted before this field existed. */
	kind?: 'human' | 'agent';
	/** The human an agent token acts for ("Sam's AI" → Sam). It sees that person's private comments. */
	principal?: string;
	/** Revocation epoch of the principal's AI codes when this agent token was minted. */
	epoch?: number;
	exp: number;
}

export function b64url(data: ArrayBuffer | Uint8Array): string {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
	const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signToken(payload: Session, secret: string): Promise<string> {
	const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
	const body = b64url(enc.encode(JSON.stringify(payload)));
	const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`${header}.${body}`));
	return `${header}.${body}.${b64url(sig)}`;
}

export async function verifyToken(token: string, secret: string): Promise<Session | null> {
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	let sig: Uint8Array;
	try {
		sig = b64urlDecode(parts[2]);
	} catch {
		return null;
	}
	const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), sig, enc.encode(`${parts[0]}.${parts[1]}`));
	if (!ok) return null;
	try {
		const p = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]))) as Session;
		if (!p.exp || p.exp < Date.now() / 1000) return null;
		if (p.role !== 'owner' && p.role !== 'reviewer') return null;
		return p;
	} catch {
		return null;
	}
}
