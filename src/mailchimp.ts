import { marked } from 'marked';

// Mailchimp bridge for funnel-editor rooms. On publish, every email-channel
// message in the published plan is mirrored into a Mailchimp DRAFT campaign.
// Sending, scheduling, and deleting are human acts in Mailchimp — this module
// structurally cannot perform them (see the guard in MailchimpClient.call).

export interface MailchimpRoomConfig {
	audienceId: string;
	fromName: string;
	replyTo: string;
	titlePrefix?: string;
	accentColor?: string;
	// Message-id prefix (first two chars, e.g. "W1") → Mailchimp tag name.
	segmentTags?: Record<string, string>;
}

export interface SyncRow {
	emailId: string;
	action: 'created' | 'updated' | 'linked' | 'recreated' | 'skipped' | 'error';
	campaignId?: string;
	webId?: number;
	dc?: string;
	campaignType?: string;
	segment?: string;
	warning?: string;
	error?: string;
}

export interface StoredLink {
	campaignId: string;
	webId: number | null;
	dc: string;
	type: string;
}

interface PlanEmail {
	id: string;
	channel?: string;
	status?: string;
	active?: boolean;
	subject?: string;
	preview?: string;
	body?: string;
	job?: string;
	cta?: string;
}

export function roomConfig(env: Env, room: string): MailchimpRoomConfig | null {
	if (!env.MAILCHIMP_ROOMS || !env.MAILCHIMP_API_KEY) return null;
	try {
		const map = JSON.parse(env.MAILCHIMP_ROOMS) as Record<string, MailchimpRoomConfig>;
		const cfg = map[room];
		return cfg && cfg.audienceId ? cfg : null;
	} catch {
		return null;
	}
}

class McError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export class MailchimpClient {
	readonly dc: string;
	private readonly auth: string;

	constructor(apiKey: string) {
		this.dc = apiKey.split('-').pop() ?? '';
		this.auth = 'Basic ' + btoa('any:' + apiKey);
	}

	// Every Mailchimp request funnels through here. Campaign actions (send,
	// schedule, test, …) all live under /actions/, and deletes are DELETEs, so
	// these two checks make destructive calls impossible no matter what the
	// sync logic above them does.
	async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
		const method = (init.method ?? 'GET').toUpperCase();
		if (path.includes('/actions/')) throw new Error(`blocked: Mailchimp campaign actions are never automated (${path})`);
		if (method === 'DELETE') throw new Error(`blocked: Mailchimp DELETE is never automated (${path})`);
		const res = await fetch(`https://${this.dc}.api.mailchimp.com/3.0${path}`, {
			method,
			headers: { Authorization: this.auth, 'Content-Type': 'application/json' },
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
		if (!res.ok) {
			let detail = `HTTP ${res.status}`;
			try {
				const body = await res.json<{ detail?: string; title?: string }>();
				detail = `${res.status} ${body.title ?? ''}${body.detail ? ': ' + body.detail : ''}`.trim();
			} catch {
				/* non-JSON error body */
			}
			throw new McError(res.status, detail);
		}
		return res.json<T>();
	}
}

interface CampaignInfo {
	id: string;
	web_id: number;
	type: string;
	status: string;
	settings?: { title?: string };
}

// Resolves a campaign id pasted by hand in the editor ("link existing").
export async function lookupCampaign(apiKey: string, campaignId: string): Promise<StoredLink & { status: string }> {
	const client = new MailchimpClient(apiKey);
	const c = await client.call<CampaignInfo>(`/campaigns/${campaignId}?fields=id,web_id,type,status`);
	return { campaignId: c.id, webId: c.web_id, dc: client.dc, type: c.type, status: c.status };
}

export interface CampaignSnapshot extends StoredLink {
	status: string;
	title: string;
	subject: string;
	preview: string;
}

// Read-only pull of a campaign's current settings, for the editor's Fetch
// button: shows the live Mailchimp status and lets subject/preview edits made
// in Mailchimp flow back into the plan.
export async function fetchCampaignSettings(apiKey: string, campaignId: string): Promise<CampaignSnapshot> {
	const client = new MailchimpClient(apiKey);
	const c = await client.call<CampaignInfo & { settings?: { subject_line?: string; preview_text?: string; title?: string } }>(
		`/campaigns/${campaignId}?fields=id,web_id,type,status,settings.subject_line,settings.preview_text,settings.title`
	);
	return {
		campaignId: c.id,
		webId: c.web_id,
		dc: client.dc,
		type: c.type,
		status: c.status,
		title: c.settings?.title ?? '',
		subject: c.settings?.subject_line ?? '',
		preview: c.settings?.preview_text ?? '',
	};
}

const EDITABLE_STATUSES = new Set(['save', 'paused']);

export async function syncPlanToMailchimp(
	plan: { emails?: PlanEmail[] },
	cfg: MailchimpRoomConfig,
	links: Record<string, StoredLink>,
	apiKey: string,
	onlyEmailId?: string
): Promise<SyncRow[]> {
	const client = new MailchimpClient(apiKey);
	const emails = (plan.emails ?? []).filter(
		(e) =>
			e && typeof e.id === 'string' && e.channel !== 'sms' && e.channel !== 'webinar' && e.active !== false
			&& (!onlyEmailId || e.id === onlyEmailId)
	);
	const rows: SyncRow[] = [];

	// Lazy caches: fetched once per publish, only when first needed.
	let segmentsByName: Map<string, number> | null = null;
	let segmentsError = '';
	const loadSegments = async (): Promise<Map<string, number>> => {
		if (segmentsByName) return segmentsByName;
		segmentsByName = new Map();
		try {
			const res = await client.call<{ segments: { id: number; name: string }[] }>(
				`/lists/${cfg.audienceId}/segments?type=static&count=500&fields=segments.id,segments.name`
			);
			for (const s of res.segments) segmentsByName.set(s.name.toLowerCase(), s.id);
		} catch (e) {
			segmentsError = e instanceof Error ? e.message : String(e);
		}
		return segmentsByName;
	};

	// Recent campaigns in the audience, newest first, so an unlinked message can
	// adopt a hand-built campaign whose title starts with its id ("W51 — …")
	// instead of creating a duplicate draft.
	let recentCampaigns: CampaignInfo[] | null = null;
	const loadRecentCampaigns = async (): Promise<CampaignInfo[]> => {
		if (recentCampaigns) return recentCampaigns;
		try {
			const res = await client.call<{ campaigns: CampaignInfo[] }>(
				`/campaigns?list_id=${cfg.audienceId}&count=100&sort_field=create_time&sort_dir=DESC` +
					`&fields=campaigns.id,campaigns.web_id,campaigns.type,campaigns.status,campaigns.settings.title`
			);
			recentCampaigns = res.campaigns;
		} catch {
			recentCampaigns = [];
		}
		return recentCampaigns;
	};

	for (const email of emails) {
		try {
			rows.push(await syncOne(email));
		} catch (e) {
			rows.push({
				emailId: email.id,
				action: 'error',
				dc: client.dc,
				error: e instanceof Error ? e.message : String(e),
			});
		}
	}
	return rows;

	async function recipientsFor(email: PlanEmail): Promise<{ recipients: Record<string, unknown>; segment: string; warning?: string }> {
		const prefix = email.id.slice(0, 2).toUpperCase();
		const tag = cfg.segmentTags?.[prefix];
		if (!tag) return { recipients: { list_id: cfg.audienceId }, segment: '' };
		const segments = await loadSegments();
		const segmentId = segments.get(tag.toLowerCase());
		if (segmentId === undefined) {
			return {
				recipients: { list_id: cfg.audienceId },
				segment: '',
				warning:
					`tag "${tag}" not found in the audience` +
					(segmentsError ? ` (segment lookup failed: ${segmentsError})` : '') +
					' — recipients set to the full audience; fix in Mailchimp before sending',
			};
		}
		return { recipients: { list_id: cfg.audienceId, segment_opts: { saved_segment_id: segmentId } }, segment: tag };
	}

	function settingsFor(email: PlanEmail): Record<string, unknown> {
		const title = `${cfg.titlePrefix ? cfg.titlePrefix + ' ' : ''}${email.id}${email.job ? ' — ' + email.job : ''}`.slice(0, 99);
		return {
			subject_line: String(email.subject ?? '').slice(0, 150),
			preview_text: String(email.preview ?? '').slice(0, 150),
			title,
			from_name: cfg.fromName,
			reply_to: cfg.replyTo,
		};
	}

	async function updateCampaign(email: PlanEmail, info: CampaignInfo, action: SyncRow['action']): Promise<SyncRow> {
		const base: SyncRow = {
			emailId: email.id,
			action,
			campaignId: info.id,
			webId: info.web_id,
			dc: client.dc,
			campaignType: info.type,
		};
		if (info.type !== 'regular') {
			return { ...base, warning: `${info.type} campaign — subject and content are managed in Mailchimp, not synced` };
		}
		if (!EDITABLE_STATUSES.has(info.status)) {
			return { ...base, warning: `campaign is ${info.status} — left untouched` };
		}
		const target = await recipientsFor(email);
		// Only rewrite recipients when a segmentTags mapping resolved to a real
		// segment. Messages without a mapping (E## one-offs) keep whatever
		// targeting was set on the campaign in Mailchimp — resetting them to the
		// full audience on every push would silently retarget a hand-scoped send.
		const body: Record<string, unknown> = { settings: settingsFor(email) };
		if (target.segment) body.recipients = target.recipients;
		await client.call(`/campaigns/${info.id}`, {
			method: 'PATCH',
			body,
		});
		await client.call(`/campaigns/${info.id}/content`, {
			method: 'PUT',
			body: { html: renderEmailHtml(email, cfg) },
		});
		const warning = body.recipients
			? target.warning
			: target.warning?.replace(/ — recipients set to the full audience.*$/, ' — existing recipients left untouched');
		return { ...base, segment: target.segment, warning };
	}

	async function createCampaign(email: PlanEmail, action: SyncRow['action']): Promise<SyncRow> {
		const target = await recipientsFor(email);
		const created = await client.call<CampaignInfo>('/campaigns', {
			method: 'POST',
			body: { type: 'regular', recipients: target.recipients, settings: settingsFor(email) },
		});
		await client.call(`/campaigns/${created.id}/content`, {
			method: 'PUT',
			body: { html: renderEmailHtml(email, cfg) },
		});
		return {
			emailId: email.id,
			action,
			campaignId: created.id,
			webId: created.web_id,
			dc: client.dc,
			campaignType: 'regular',
			segment: target.segment,
			warning: target.warning,
		};
	}

	async function syncOne(email: PlanEmail): Promise<SyncRow> {
		const link = links[email.id];
		const status = email.status === 'scheduled' || email.status === 'sent' ? email.status : null;
		if (status) {
			return {
				emailId: email.id,
				action: 'skipped',
				campaignId: link?.campaignId,
				webId: link?.webId ?? undefined,
				dc: client.dc,
				campaignType: link?.type,
				warning: `message is ${status} — campaign left untouched`,
			};
		}

		if (link?.campaignId) {
			let info: CampaignInfo;
			try {
				info = await client.call<CampaignInfo>(`/campaigns/${link.campaignId}?fields=id,web_id,type,status`);
			} catch (e) {
				if (e instanceof McError && e.status === 404) return createCampaign(email, 'recreated');
				throw e;
			}
			return updateCampaign(email, info, 'updated');
		}

		// No stored link: adopt a same-id hand-built campaign before creating one.
		const idPattern = new RegExp(`^${email.id}\\b`, 'i');
		const match = (await loadRecentCampaigns()).find((c) => idPattern.test(c.settings?.title ?? ''));
		if (match) return updateCampaign(email, match, 'linked');
		return createCampaign(email, 'created');
	}
}

// ---------- Markdown → email HTML ----------

// Mailchimp merge tags (*|FNAME|*, *|IF:FNAME|*, …) collide with Markdown
// emphasis. They are swapped for private-use-area placeholders before parsing
// and restored byte-exact afterwards.
const MERGE_TAG = /\*\|[^|*]+\|\*/g;

export function renderMarkdownBody(markdown: string): string {
	const tags: string[] = [];
	const protectedMd = String(markdown ?? '').replace(MERGE_TAG, (tag) => {
		tags.push(tag);
		return `${tags.length - 1}`;
	});
	let html = marked.parse(protectedMd, { async: false, gfm: true, breaks: false });
	html = html.replace(/(\d+)/g, (_, i: string) => tags[Number(i)] ?? '');
	// Inside hrefs, marked's encodeURI turns the placeholder wrappers into
	// %EE%80%80…%EE%80%81 — restore those too, or merge tags in URLs corrupt.
	html = html.replace(/%EE%80%80(\d+)%EE%80%81/gi, (_, i: string) => tags[Number(i)] ?? '');
	return html;
}

function inlineStyles(html: string, accent: string): string {
	const font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
	return html
		.replace(/<p>/g, `<p style="margin:0 0 16px;${font};font-size:16px;line-height:1.6;color:#17161B;">`)
		.replace(/<ul>/g, '<ul style="margin:0 0 16px;padding-left:24px;">')
		.replace(/<ol>/g, '<ol style="margin:0 0 16px;padding-left:24px;">')
		.replace(/<li>/g, `<li style="margin:0 0 8px;${font};font-size:16px;line-height:1.6;color:#17161B;">`)
		.replace(/<h1>/g, `<h1 style="margin:0 0 16px;${font};font-size:26px;line-height:1.3;color:#17161B;">`)
		.replace(/<h2>/g, `<h2 style="margin:24px 0 12px;${font};font-size:21px;line-height:1.3;color:#17161B;">`)
		.replace(/<h3>/g, `<h3 style="margin:20px 0 10px;${font};font-size:18px;line-height:1.35;color:#17161B;">`)
		.replace(/<blockquote>/g, '<blockquote style="margin:0 0 16px;padding:0 0 0 16px;border-left:3px solid #DDDCD8;color:#55545C;">')
		.replace(/<a href=/g, `<a style="color:${accent};text-decoration:underline;" href=`)
		.replace(/<img /g, '<img style="display:block;width:100%;max-width:536px;height:auto;border-radius:6px;margin:0 0 16px;" ');
}

// "Register free — Thursday 12 PM ET → https://…" → button label + URL.
function parseCta(cta: string | undefined): { label: string; url: string } | null {
	const text = String(cta ?? '').trim();
	const urlMatch = /(https?:\/\/\S+)\s*$/.exec(text);
	if (!urlMatch) return null;
	const label = text
		.slice(0, urlMatch.index)
		.replace(/[\s→—>-]+$/g, '')
		.trim();
	return label ? { label, url: urlMatch[1] } : null;
}

export function renderEmailHtml(email: PlanEmail, cfg: MailchimpRoomConfig): string {
	const accent = cfg.accentColor ?? '#1F6FEB';
	const font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
	const body = inlineStyles(renderMarkdownBody(email.body ?? ''), accent);
	const cta = parseCta(email.cta);
	const button = cta
		? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr>` +
			`<td style="border-radius:6px;background:${accent};">` +
			`<a href="${cta.url}" style="display:inline-block;padding:14px 28px;${font};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;">${cta.label}</a>` +
			`</td></tr></table>`
		: '';
	return (
		`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${String(email.subject ?? '').replace(/</g, '&lt;')}</title></head>` +
		`<body style="margin:0;padding:0;background:#FFFFFF;">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="left" style="padding:24px 12px;">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:700px;">` +
		`<tr><td>${body}${button}</td></tr>` +
		`</table>` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:700px;">` +
		`<tr><td style="padding:20px 0;${font};font-size:12px;line-height:1.6;color:#6B6A72;text-align:left;">` +
		`*|LIST:DESCRIPTION|*<br>*|HTML:LIST_ADDRESS_HTML|*<br>` +
		`<a href="*|UNSUB|*" style="color:#6B6A72;">Unsubscribe</a> &middot; <a href="*|UPDATE_PROFILE|*" style="color:#6B6A72;">Update preferences</a>` +
		`</td></tr></table>` +
		`</td></tr></table></body></html>`
	);
}

export function syncSummary(rows: SyncRow[]): string {
	const counts = new Map<string, number>();
	for (const row of rows) {
		if (row.action === 'error') continue; // counted via the error field below
		counts.set(row.action, (counts.get(row.action) ?? 0) + 1);
	}
	const parts = [...counts.entries()].map(([action, n]) => `${n} ${action}`);
	const warnings = rows.filter((r) => r.warning).length;
	const errors = rows.filter((r) => r.error).length;
	if (warnings) parts.push(`${warnings} warning${warnings > 1 ? 's' : ''}`);
	if (errors) parts.push(`${errors} error${errors > 1 ? 's' : ''}`);
	return parts.join(', ') || 'nothing to sync';
}
