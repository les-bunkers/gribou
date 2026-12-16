// The explainer's sandbox. The real widget (/widget.js) runs on this page, and
// everything it would send to a server is answered here, in memory:
//
//   - localStorage and sessionStorage are swapped for in-memory stand-ins, so a
//     real session on this Gribou server is never read, changed or removed;
//   - every request to /api/* on this origin is answered from a store that
//     lives in this tab and is gone at the next load;
//   - the live feed (WebSocket) is a stand-in that only tells the widget to
//     read the store again.
//
// Nothing a visitor draws or writes leaves the page. The widget itself is not
// changed: it is loaded at the end of this file, once the sandbox stands. If
// the browser refuses the stand-ins, the widget is not loaded at all.
(() => {
	'use strict';

	const root = document.documentElement;
	const FR = root.lang === 'fr';
	const ROOM = 'about';
	const UI_KEY = 'annotate_ui:v1';
	const WIDE = 1180;
	const off = (why) => { root.dataset.sandbox = 'off'; console.warn('[annotate sandbox] off:', why); };

	// ---------- storage stand-ins ----------
	function memoryStorage(onSet) {
		const map = new Map();
		return {
			get length() { return map.size; },
			key: (i) => [...map.keys()][i] ?? null,
			getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
			setItem: (k, v) => { map.set(String(k), String(v)); onSet?.(String(k), String(v)); },
			removeItem: (k) => { map.delete(String(k)); },
			clear: () => { map.clear(); },
		};
	}
	const swap = (name, value) => {
		try {
			Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => value });
			return window[name] === value;
		} catch { return false; }
	};

	// The layout makes room for the comments card while it is open on a wide
	// screen; the widget writes its state here, and the page follows.
	let relayout = 0;
	// Set further down, once the seeded review exists.
	let reseed = () => {};
	const followPanel = (open) => {
		const next = open ? 'open' : 'closed';
		if (root.dataset.panel === next) return;
		root.dataset.panel = next;
		// Marks are tied to elements that are about to slide: redraw them along.
		const until = performance.now() + 520;
		cancelAnimationFrame(relayout);
		const tick = () => {
			dispatchEvent(new Event('annotate:layout'));
			if (performance.now() < until) relayout = requestAnimationFrame(tick);
			else reseed();
		};
		relayout = requestAnimationFrame(tick);
	};
	const local = memoryStorage((k, v) => {
		if (k !== UI_KEY) return;
		try { followPanel(!!JSON.parse(v).panelOpen); } catch { /* not the widget's state */ }
	});
	const session = memoryStorage();
	if (!swap('localStorage', local) || !swap('sessionStorage', session)) { off('storage could not be replaced'); return; }

	const wide = () => innerWidth >= WIDE;
	local.setItem('annotate_token', 'sandbox');
	// The browser's "share this tab" prompt has no place in a demo: the widget
	// takes its screenshots by drawing the page again instead.
	session.setItem('annotate_capture_declined', '1');
	// Resolved threads show from the start: the review on this page has one
	// settled comment, and its green mark is part of what the page shows.
	local.setItem(UI_KEY, JSON.stringify({
		v: 1, menuOpen: wide(), commenting: false, inkVisible: true, showResolved: true,
		panelOpen: wide(), filtersOpen: false, tool: 'select',
	}));

	// ---------- the room, in memory ----------
	const SAM = { email: 'sam.rivera@example.com', name: 'Sam Rivera', role: 'owner' };
	const ALEX = { email: 'alex.chen@example.com', name: 'Alex Chen', role: 'reviewer' };
	const AI = { email: SAM.email, name: "Sam Rivera's AI", role: 'owner' };
	const ME = { ...SAM, kind: 'human', principal: SAM.email };

	const T = FR ? {
		tag: 'Ajoute defer, sinon la balise retarde la page.',
		tagDone: 'Ajouté.',
		head: 'Six mots, et on comprend ce que ça fait. On garde.',
		headSam: "D'accord. La ligne d'installation est bonne?",
		headAi: "Vérifié avec le README. L'adresse du dépôt et la commande concordent.",
		copy: 'Un clic devrait copier la commande.',
		copyAi: "C'est fait. Un clic sur la pastille copie la commande.",
		same: "L'IA voit aussi ma capture d'écran?",
		sameAi: "Oui. Je lis le commentaire, l'élément auquel il est rattaché et la capture d'écran par l'API.",
		scriptedNew: "Réponse écrite d'avance : cette page est un bac à sable, aucun agent n'a lu votre commentaire. Sur votre serveur, votre agent le lit par l'API et répond ici.",
		scriptedReply: "Réponse écrite d'avance : Alex Chen est inventé et ne répondra pas. Sur votre serveur, chaque réponse arrive chez tous ceux qui ont la page ouverte.",
	} : {
		tag: 'Add defer, or the tag holds up the page.',
		tagDone: 'Added.',
		head: 'Says what it does in six words. Keep it.',
		headSam: 'Agreed. Is the install line right?',
		headAi: 'Checked against the README. The clone address and the command match.',
		copy: 'A click should copy the command.',
		copyAi: 'Done. A click on the pill copies the command.',
		same: 'Does the AI see my screenshot too?',
		sameAi: 'Yes. I read the comment, the element it is tied to and the screenshot through the API.',
		scriptedNew: 'Scripted reply: this page is a sandbox, so no agent read your comment. On your own server, your agent reads it through the API and answers here.',
		scriptedReply: 'Scripted reply: Alex Chen is invented and will not answer. On your own server, each reply reaches everyone who has the page open.',
	};

	let comments = [];
	// Screenshots, by "<comment id>", "<comment id>.after" or "<comment id>.ref"
	// (an image attached as a reference): the picture, and an address for it
	// that works inside this tab only.
	const shots = new Map();
	const shotUrls = new Map();
	const dropShot = (key) => {
		const old = shotUrls.get(key);
		if (old) URL.revokeObjectURL(old);
		shots.delete(key);
		shotUrls.delete(key);
	};
	const keepShot = (key, blob) => {
		dropShot(key);
		if (!blob) return;
		shots.set(key, blob);
		shotUrls.set(key, URL.createObjectURL(blob));
	};
	const scripted = new Set();
	let nextNum = 1;
	const uid = () => 's' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
	const find = (id) => comments.find((c) => c.id === id);
	const pageUrl = () => location.href.split('#')[0];

	// The live feed's one message: "something changed, read again".
	const sockets = new Set();
	const changed = (viaFeed) => {
		if (viaFeed) for (const s of sockets) s.say('changed');
		dispatchEvent(new CustomEvent('annotate-sandbox:change'));
	};

	// ---------- seeded review ----------
	const box = (r, grow = 0) => {
		const x0 = r.left - grow, y0 = r.top - grow, x1 = r.left + r.width + grow, y1 = r.top + r.height + grow;
		return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
	};
	const arrow = (a, b, head = 15) => {
		const len = Math.hypot(b[0] - a[0], b[1] - a[1]), h = Math.min(head, len * 0.45), ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
		const wing = (d) => [b[0] - h * Math.cos(ang + d), b[1] - h * Math.sin(ang + d)];
		return [[a, b], [wing(0.48), b, wing(-0.48)]];
	};
	// A hand-drawn loop: an ellipse that wobbles and overshoots its start.
	const loop = (cx, cy, rx, ry, start = -1.75) => {
		const pts = [];
		for (let i = 0; i <= 44; i++) {
			const t = start + (i / 40) * Math.PI * 2;
			const k = 1 + 0.045 * Math.sin(i * 0.9) + i * 0.0018;
			pts.push([cx + rx * k * Math.cos(t), cy + ry * k * Math.sin(t)]);
		}
		return pts;
	};
	// An element's box in page pixels.
	const pageRect = (el) => {
		const r = el.getBoundingClientRect();
		return { left: r.left + scrollX, top: r.top + scrollY, width: r.width, height: r.height };
	};
	const anchorOf = (el) => ({ id: el.getAttribute('data-annotate-id'), rect: pageRect(el) });
	// The words of an element as boxes, one per run of text on a line.
	const linesOf = (el) => {
		const range = document.createRange();
		range.selectNodeContents(el);
		return [...range.getClientRects()].filter((r) => r.width > 1).map((r) => ({ left: r.left + scrollX, top: r.top + scrollY, width: r.width, height: r.height }));
	};

	// Where each seeded mark stands, from the page as it is laid out now.
	function geometry() {
		const g = {};
		const headline = document.querySelector('[data-annotate-id="hero:headline"]');
		const lede = document.querySelector('[data-annotate-id="hero:lede"]');
		const thread = document.querySelector('[data-annotate-id="hero:same-thread"]');
		const clone = document.querySelector('[data-annotate-id="hero:clone"]');
		const tag = document.querySelector('[data-annotate-id="tag:code"]');
		const tagTitle = document.querySelector('[data-annotate-id="tag:heading"]');
		const narrow = innerWidth < 720;
		// Each mark's picture (`view`) is cut in the white between two parts of
		// the page: it holds its mark whole and slices no line of words.
		const brand = document.querySelector('.brand');
		const note = document.querySelector('[data-annotate-id="hero:note"]');
		const bottomOf = (r) => r.top + r.height;
		const lr = lede ? pageRect(lede) : null;
		if (headline) {
			const r = pageRect(headline);
			// A box drawn by hand: closer on the left than on the right.
			const k = Math.min(1, r.height / 191);
			const padL = Math.max(8, 18 * k), padR = Math.max(10, 30 * k), padY = Math.max(6, 11 * k);
			const grown = { left: r.left - padL, top: r.top - padY, width: r.width + padL + padR, height: r.height + padY * 2 };
			const pts = box(grown);
			// The box and the white around it: under the header, above the paragraph.
			const m = 24;
			const view = {
				x0: grown.left - m, x1: grown.left + grown.width + m,
				y0: Math.max(grown.top - m, brand ? bottomOf(pageRect(brand)) + 6 : 0),
				y1: lr ? Math.min(bottomOf(grown) + m, lr.top - 2) : bottomOf(grown) + m,
			};
			g.head = { points: [pts], pin: pts[1], anchor: anchorOf(headline), shape: 'rect', view };
		}
		if (tag) {
			const r = pageRect(tag);
			const lines = tagTitle ? linesOf(tagTitle) : [];
			// A box around the whole tag, drawn in the white around the block. On
			// a narrow screen the section's title stands right above the tag: the
			// box's upper edge comes down, so the pin keeps clear of the title.
			const above = lines.filter((l) => bottomOf(l) <= r.top && l.left < r.left + r.width && l.left + l.width > r.left);
			const room = above.length ? r.top - Math.max(...above.map(bottomOf)) : Infinity;
			const pad = 9, padTop = Math.max(5, Math.min(pad, room - 30));
			const pts = box({ left: r.left - pad, top: r.top - padTop, width: r.width + pad * 2, height: r.height + padTop + pad });
			const top = pts[0][1];
			// The widget puts a box's pin on its upper right corner. Where the pin
			// would leave the column (a phone, the comments card beside the page)
			// or come near the section's title, it moves left along the upper edge.
			const limit = root.dataset.panel === 'open' && wide() ? innerWidth - 408 : root.clientWidth - 6;
			const near = (x) => lines.some((l) => x + 30 > l.left && x - 10 < l.left + l.width && top + 4 > l.top && top - 30 < bottomOf(l));
			let x = pts[1][0];
			for (let i = 0; i < 12 && (x + 24 > limit || near(x)); i++) x -= 32;
			if (x < r.left) x = Math.min(pts[1][0], limit - 24);
			// The block with white around it; the title of a wide layout stays out.
			const view = { x0: r.left - 44, y0: r.top - 20, x1: r.left + r.width + 44, y1: bottomOf(r) + 20 };
			g.tag ={ points: [pts], pin: [x, top], anchor: anchorOf(tag), shape: 'rect', view };
		}
		if (clone) {
			const r = pageRect(clone);
			// From the lower right toward the end of the command; on a phone the
			// pill takes the whole width, so the arrow comes from below.
			const tip = narrow ? [r.left + r.width * 0.7, r.top + r.height + 8] : [r.left + r.width - 2, r.top + r.height + 3];
			const tail = narrow ? [tip[0] + 44, tip[1] + 58] : [tip[0] + 72, tip[1] + 40];
			// The whole command with its arrow. The picture stops above the note
			// under the command; where the arrow reaches lower than the note's
			// first line, it stops under a whole line of the note.
			const under = tail[1] + 10;
			let y1 = tail[1] + 46;
			const nr = note ? pageRect(note) : null;
			if (nr?.height) {
				y1 = Math.min(y1, nr.top);
				if (y1 < under) {
					const line = linesOf(note).find((l) => bottomOf(l) >= under);
					y1 = line ? bottomOf(line) + 4 : under;
				}
			}
			const view = {
				x0: r.left - 20, x1: Math.max(r.left + r.width + 20, tail[0] + 24),
				y0: lr ? Math.max(r.top - 36, bottomOf(lr) + 2) : r.top - 36,
				y1,
			};
			g.copy = { points: arrow(tail, tip), pin: tail, anchor: anchorOf(clone), shape: 'arrow', view };
		}
		if (thread) {
			const r = pageRect(thread);
			// The pen lifts where the pin will not sit on words. Three places are
			// tried in turn, as the paragraph is laid out now: above the loop,
			// at its right end, under it.
			const lines = lede ? linesOf(lede) : [];
			const covers = (p) => lines.some((l) => p[0] + 10 > l.left && p[0] - 10 < l.left + l.width && p[1] + 13 > l.top + l.height * 0.2 && p[1] - 13 < l.top + l.height * 0.8);
			let pts = null;
			for (const start of [-1.75, -0.15, 1.2]) {
				pts = loop(r.left + r.width / 2, r.top + r.height / 2, r.width / 2 + 14, r.height / 2 + 9, start);
				if (!covers(pts[pts.length - 1])) break;
			}
			// The whole paragraph, and the loop where it goes past the last line.
			const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
			const view = lr ? {
				x0: Math.min(lr.left, ...xs) - 16, y0: Math.min(lr.top, ...ys) - 10,
				x1: Math.max(lr.left + lr.width, ...xs) + 16, y1: Math.max(bottomOf(lr), ...ys) + 12,
			} : undefined;
			g.same = { points: [pts], pin: pts[pts.length - 1], anchor: anchorOf(thread), shape: 'pen', view };
		}
		return g;
	}

	const HOUR = 3600_000;
	async function seed() {
		const g = geometry();
		const now = Date.now();
		const make = (key, author, text, at, replies = [], resolved = false) => {
			if (!g[key]) return;
			const c = {
				id: uid(), seed: key, num: nextNum++, author, text, ...g[key],
				viewportW: root.clientWidth, pageUrl: pageUrl(), visibility: 'public',
				hasShot: true, resolved, createdAt: now - at,
				replies: replies.map(([who, body, ago]) => ({ id: uid(), author: who, text: body, createdAt: now - ago })),
			};
			comments.push(c);
		};
		make('tag', ALEX, T.tag, 5 * HOUR, [[SAM, T.tagDone, 4.6 * HOUR]], true);
		make('head', ALEX, T.head, 2 * HOUR, [[SAM, T.headSam, 1.5 * HOUR], [AI, T.headAi, 1.4 * HOUR]]);
		make('copy', SAM, T.copy, 1.1 * HOUR, [[AI, T.copyAi, 52 * 60_000]]);
		make('same', ALEX, T.same, 38 * 60_000, [[AI, T.sameAi, 31 * 60_000]]);
		await Promise.all(comments.map(async (c) => keepShot(c.id, await paint(c))));
	}

	// The page was laid out again (the window changed size, the comments card
	// opened or closed). The widget moves each mark with its element by itself;
	// a seeded mark whose shape no longer fits the new layout (the paragraph
	// wraps another way, the arrow has to come from under the command) is
	// drawn again, with its picture.
	const shapeOf = (m) => {
		const a = m.anchor?.rect;
		if (!a || !m.pin || !m.points) return '';
		const at = (p) => [Math.round(p[0] - a.left), Math.round(p[1] - a.top)];
		return JSON.stringify([Math.round(a.width), Math.round(a.height), at(m.pin), m.points.map((stroke) => stroke.map(at))]);
	};
	let settle = 0;
	reseed = () => {
		clearTimeout(settle);
		settle = setTimeout(async () => {
			const g = geometry();
			let any = false;
			for (const c of comments) {
				const m = c.seed && g[c.seed];
				if (!m || shapeOf(m) === shapeOf(c)) continue;
				Object.assign(c, m, { viewportW: root.clientWidth });
				keepShot(c.id, await paint(c));
				any = true;
			}
			if (any) changed(true);
		}, 220);
	};
	addEventListener('resize', reseed);

	// ---------- screenshots of the seeded marks ----------
	// The widget stores, with each comment, a picture of the marked area with
	// the ink on it. The seeded comments get theirs the same way the widget
	// does without tab capture: the area is drawn again from the live page.
	const icons = new Map();
	async function loadIcons() {
		await Promise.all([...document.querySelectorAll('svg[data-paint]')].map(async (svg) => {
			try {
				const copy = svg.cloneNode(true);
				const r = svg.getBoundingClientRect();
				copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
				copy.setAttribute('width', String(r.width));
				copy.setAttribute('height', String(r.height));
				copy.style.color = getComputedStyle(svg).color;
				const img = new Image();
				img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
				await img.decode();
				icons.set(svg, img);
			} catch { /* the picture goes without this icon */ }
		}));
	}

	function paint(c) {
		const pts = c.points.flat();
		const pad = 60;
		const around = c.view ?? {
			x0: Math.min(...pts.map((p) => p[0])) - pad, y0: Math.min(...pts.map((p) => p[1])) - pad,
			x1: Math.max(...pts.map((p) => p[0])) + pad, y1: Math.max(...pts.map((p) => p[1])) + pad,
		};
		const x0 = Math.max(0, around.x0), y0 = Math.max(0, around.y0);
		const x1 = Math.min(root.scrollWidth, around.x1), y1 = around.y1;
		const w = Math.max(1, Math.round(x1 - x0)), h = Math.max(1, Math.round(y1 - y0));
		const canvas = document.createElement('canvas');
		canvas.width = w;
		canvas.height = h;
		const g = canvas.getContext('2d');
		if (!g) return Promise.resolve(null);
		const sx = scrollX, sy = scrollY;
		g.fillStyle = getComputedStyle(document.body).backgroundColor || '#fff';
		g.fillRect(0, 0, w, h);

		for (const el of document.querySelectorAll('[data-paint="box"]')) {
			const r = el.getBoundingClientRect();
			if (!r.width) continue;
			const cs = getComputedStyle(el);
			g.fillStyle = cs.backgroundColor;
			g.beginPath();
			g.roundRect(r.left + sx - x0, r.top + sy - y0, r.width, r.height, Math.min(parseFloat(cs.borderTopLeftRadius) || 0, r.height / 2));
			g.fill();
		}
		for (const [svg, img] of icons) {
			const r = svg.getBoundingClientRect();
			if (r.width) g.drawImage(img, r.left + sx - x0, r.top + sy - y0, r.width, r.height);
		}

		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const draw = (text, r, asc, desc) => {
			const x = r.left + sx - x0, y = r.top + sy - y0;
			if (x > w || y > h || x + r.width < 0 || y + r.height < 0) return;
			g.fillText(text, x, y + (r.height - asc - desc) / 2 + asc);
		};
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const p = n.parentElement;
			// `.sr` holds a label for screen readers: it is not on the screen.
			if (!p || !n.nodeValue.trim() || p.closest('#annotate-root,script,style,noscript,svg,.sr')) continue;
			const pr = p.getBoundingClientRect();
			if (!pr.width || pr.bottom + sy < y0 || pr.top + sy > y1) continue;
			const cs = getComputedStyle(p);
			if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
			g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
			g.fillStyle = cs.color;
			if ('letterSpacing' in g) g.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
			const m = g.measureText('Hg');
			const asc = m.fontBoundingBoxAscent, desc = m.fontBoundingBoxDescent;
			const words = /\S+/g;
			for (let hit = words.exec(n.nodeValue); hit; hit = words.exec(n.nodeValue)) {
				range.setStart(n, hit.index);
				range.setEnd(n, hit.index + hit[0].length);
				if (range.getClientRects().length <= 1) { draw(hit[0], range.getBoundingClientRect(), asc, desc); continue; }
				// A word broken over two lines (a long address on a phone): letter by letter.
				for (let i = 0; i < hit[0].length; i++) {
					range.setStart(n, hit.index + i);
					range.setEnd(n, hit.index + i + 1);
					draw(hit[0][i], range.getBoundingClientRect(), asc, desc);
				}
			}
		}

		// The ink, as the widget bakes it into a screenshot.
		g.strokeStyle = '#FF4D2E';
		g.lineWidth = 3.5;
		g.lineCap = g.lineJoin = 'round';
		g.beginPath();
		for (const stroke of c.points) stroke.forEach(([x, y], i) => (i ? g.lineTo(x - x0, y - y0) : g.moveTo(x - x0, y - y0)));
		g.stroke();
		return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
	}

	// ---------- the API, answered here ----------
	const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
	const visible = (c) => {
		const { seed: _seed, view: _view, ...rest } = c;
		return rest;
	};
	const list = () => comments.slice().sort((a, b) => a.createdAt - b.createdAt).map(visible);

	function aiAnswers(c, text) {
		if (scripted.has(c.id)) return;
		scripted.add(c.id);
		setTimeout(() => {
			if (!find(c.id)) return;
			c.replies.push({ id: uid(), author: AI, text, createdAt: Date.now() });
			changed(true);
		}, 1700);
	}

	async function answer(method, path, init) {
		let body = {};
		if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = {}; } }

		if (path === '/me') return json(ME);
		if (path === '/resolve' && method === 'POST') return json({ room: ROOM });
		if (path === '/index') return json({ rooms: [] });
		if (path === '/transcribe') return json({ error: 'dictation is not set up on this server' }, 501);
		if (path === '/agent-token' && method === 'POST') {
			const days = Math.min(90, Math.max(1, Number(body.days) || 30));
			return json({ token: 'sandbox-code-valid-nowhere', exp: Math.floor(Date.now() / 1000) + days * 86400, name: AI.name });
		}
		if (path === '/agent-token/revoke') return json({ ok: true });

		const room = path.match(/^\/rooms\/[^/]+(\/.*)$/);
		if (!room) return json({ error: 'not found' }, 404);
		const rest = room[1];

		if (rest === '/comments' && method === 'GET') return json({ comments: list() });
		if (rest === '/comments' && method === 'POST') {
			const text = String(body.text ?? '').trim();
			const c = {
				id: uid(), num: nextNum++, author: SAM, text, points: body.points ?? [], pin: body.pin ?? [0, 0],
				viewportW: body.viewportW ?? root.clientWidth, pageUrl: body.pageUrl ?? pageUrl(),
				visibility: body.visibility === 'private' ? 'private' : 'public',
				hasShot: false, resolved: false, createdAt: Date.now(), replies: [],
			};
			for (const k of ['anchor', 'textAnchor', 'shape', 'el', 'styles', 'textEdit', 'marks', 'media']) if (body[k] != null) c[k] = body[k];
			comments.push(c);
			aiAnswers(c, T.scriptedNew);
			changed(false);
			return json({ id: c.id, room: ROOM });
		}
		if (rest === '/family') return json({ rooms: [] });

		const shot = rest.match(/^\/shots\/([\w-]+)(\.after|\.ref)?\.png$/);
		if (shot) {
			const key = shot[1] + (shot[2] ?? '');
			const c = find(shot[1]);
			if (!c) return json({ error: 'not found' }, 404);
			if (method === 'POST') {
				keepShot(key, init.body instanceof Blob ? init.body : new Blob([init.body ?? ''], { type: 'image/png' }));
				if (shot[2] === '.after') c.afterShot = true;
				else if (shot[2] === '.ref') c.refShot = true;
				else c.hasShot = true;
				changed(false);
				return json({ ok: true });
			}
			const blob = shots.get(key);
			return blob ? new Response(blob, { headers: { 'Content-Type': 'image/png' } }) : json({ error: 'not found' }, 404);
		}

		const onComment = rest.match(/^\/comments\/([\w-]+)\/(replies|resolve|edit|delete)$/);
		if (onComment && method === 'POST') {
			const c = find(onComment[1]);
			if (!c) return json({ error: 'not found' }, 404);
			const act = onComment[2];
			if (act === 'replies') {
				const text = String(body.text ?? '').trim();
				if (!text) return json({ error: 'empty' }, 400);
				const r = { id: uid(), author: SAM, text, createdAt: Date.now() };
				c.replies.push(r);
				if (c.seed) aiAnswers(c, T.scriptedReply);
				changed(false);
				return json({ id: r.id });
			}
			if (act === 'resolve') c.resolved = !!body.resolved;
			if (act === 'edit') { c.text = String(body.text ?? c.text); c.editedAt = Date.now(); }
			if (act === 'delete') { comments = comments.filter((x) => x !== c); dropShot(c.id); dropShot(c.id + '.after'); dropShot(c.id + '.ref'); }
			changed(false);
			return json({ ok: true });
		}
		const onReply = rest.match(/^\/replies\/([\w-]+)\/(edit|delete)$/);
		if (onReply && method === 'POST') {
			for (const c of comments) {
				const r = c.replies.find((x) => x.id === onReply[1]);
				if (!r) continue;
				if (onReply[2] === 'edit') { r.text = String(body.text ?? r.text); r.editedAt = Date.now(); }
				else c.replies = c.replies.filter((x) => x !== r);
				changed(false);
				return json({ ok: true });
			}
		}
		return json({ error: 'not found' }, 404);
	}

	const realFetch = window.fetch.bind(window);
	window.fetch = (input, init = {}) => {
		let url;
		try { url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href); } catch { return realFetch(input, init); }
		if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
		const method = String(init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
		return answer(method, url.pathname.slice(4), init).catch(() => json({ error: 'sandbox' }, 500));
	};

	// ---------- the live feed, answered here ----------
	const RealSocket = window.WebSocket;
	class SandboxSocket extends EventTarget {
		constructor(url) {
			super();
			this.url = url;
			this.readyState = 0;
			this.protocol = '';
			this.extensions = '';
			this.bufferedAmount = 0;
			this.binaryType = 'blob';
			sockets.add(this);
			setTimeout(() => {
				if (this.readyState !== 0) return;
				this.readyState = 1;
				this.dispatchEvent(new Event('open'));
			}, 0);
		}
		say(data) { if (this.readyState === 1) this.dispatchEvent(new MessageEvent('message', { data })); }
		send(data) { if (data === 'ping') setTimeout(() => this.say('pong'), 0); }
		close() {
			if (this.readyState === 3) return;
			this.readyState = 3;
			sockets.delete(this);
			setTimeout(() => this.dispatchEvent(new CloseEvent('close', { code: 1000, wasClean: true })), 0);
		}
	}
	window.WebSocket = new Proxy(RealSocket, {
		construct(target, args) {
			try {
				const u = new URL(String(args[0]), location.href);
				if (u.host === location.host && /^\/api\/rooms\/[^/]+\/ws$/.test(u.pathname)) return new SandboxSocket(u.href);
			} catch { /* not an address: let the real constructor say so */ }
			return new target(...args);
		},
	});

	// ---------- screenshots, shown from here ----------
	// The widget shows a screenshot with an <img> whose address is on the
	// server (/api/rooms/<room>/shots/<id>.png). An <img> is not a fetch, so
	// each one is pointed at the picture kept in this tab as soon as the widget
	// writes it. The page's own policy (the <meta> its head script adds)
	// refuses any image or request that would still go to /api.
	const SHOT = new RegExp('/api/rooms/[^/]+/shots/([A-Za-z0-9_-]+(?:[.](?:after|ref))?)[.]png');
	const watched = new WeakSet();
	const point = (img) => {
		const hit = SHOT.exec(img.getAttribute('src') ?? '');
		if (!hit) return;
		const url = shotUrls.get(hit[1]);
		if (url) img.setAttribute('src', url); else img.removeAttribute('src');
	};
	function watchShadow(shadow) {
		if (!shadow || watched.has(shadow)) return;
		watched.add(shadow);
		new MutationObserver((records) => {
			for (const rec of records) {
				if (rec.type === 'attributes') { if (rec.target.localName === 'img') point(rec.target); continue; }
				for (const node of rec.addedNodes) {
					if (node.nodeType !== 1) continue;
					if (node.localName === 'img') point(node);
					for (const img of node.querySelectorAll('img')) point(img);
				}
			}
		}).observe(shadow, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
		for (const img of shadow.querySelectorAll('img')) point(img);
	}
	// The widget's host, and the one it adds around the page in width mode
	// (there the tools stand in the window around the frame).
	function watchDocument(doc) {
		const scan = () => { for (const id of ['annotate-root', 'annotate-ui']) watchShadow(doc.getElementById(id)?.shadowRoot); };
		new MutationObserver(scan).observe(doc.documentElement, { childList: true, subtree: true });
		scan();
	}

	// What the page shows of the store (the thread as an agent reads it).
	window.annotateSandbox = { comments: list, me: () => ({ ...ME }), shot: (id) => shotUrls.get(id) ?? null };

	// ---------- start ----------
	// The marks are measured on the page as it is laid out, so the type has to
	// be in first. Then the widget loads and finds a review in progress.
	const ready = document.readyState === 'loading'
		? new Promise((resolve) => addEventListener('DOMContentLoaded', resolve, { once: true }))
		: Promise.resolve();
	const fonts = async () => {
		try {
			await Promise.race([
				Promise.all([document.fonts.load('300 96px Allo'), document.fonts.load('400 24px Allo'), document.fonts.ready]),
				new Promise((resolve) => setTimeout(resolve, 2500)),
			]);
		} catch { /* the fallback face is measured instead */ }
	};
	ready.then(fonts).then(loadIcons).then(() => new Promise((resolve) => requestAnimationFrame(resolve))).then(async () => {
		followPanel(wide());
		await seed();
		changed(false);
		watchDocument(document);
		try { if (window.frameElement?.hasAttribute('data-annotate-frame')) watchDocument(window.parent.document); } catch { /* not in the widget's own frame */ }
		const tag = document.createElement('script');
		tag.src = '/widget.js';
		tag.dataset.room = ROOM;
		tag.addEventListener('error', () => off('widget.js did not load'));
		document.head.appendChild(tag);
		root.dataset.sandbox = 'on';
	}).catch((e) => off(e));
})();
