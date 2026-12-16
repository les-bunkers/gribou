# Gribou

Gribou puts a feedback layer on a live web page. A reviewer draws on the page or picks an element, writes a comment, and the mark becomes a numbered pin with a screenshot and a thread. Everyone on the page sees new comments as they arrive, and an AI agent can read the same threads through the API and answer them.

It runs in two places. On your own computer, `npm run local` starts it without an account and keeps everything on disk, for one person and their AI agent ([Local mode](#local-mode)). On Cloudflare it serves a team from a Worker, with one Durable Object per page and R2 for the screenshots: people sign in with an email code through Cloudflare Access and are owners or reviewers ([Deploy on Cloudflare](#deploy-on-cloudflare)).

Every server also shows Gribou at work, in English and French: open `/about/` on yours, or see it at [gribou.dev](https://gribou.dev). The widget on that page runs in a sandbox on a staged review, and nothing a visitor draws or writes there is saved or sent.

The name comes from *gribouiller*, French for to scribble. Until December 2026 the project was called Annotate, and its file names, HTML attributes, storage keys and Worker still say `annotate` so that servers and pages set up before the rename keep working.

The examples below use `gribou.example.com`: put your own server's address there (`http://127.0.0.1:8790` in local mode).

## Contents

- [What it does](#what-it-does)
- [Local mode](#local-mode)
- [Embed on any page](#embed-on-any-page)
- [The widget](#the-widget)
- [Private comments and AI codes](#private-comments-and-ai-codes)
- [Gribou extension (optional)](#gribou-extension-optional)
- [API](#api)
- [Architecture](#architecture)
- [Deploy on Cloudflare](#deploy-on-cloudflare)
- [Develop](#develop)
- [Credits](#credits)
- [Licence](#licence)

## What it does

- **Marks on the page.** Pick an element, drag a box or an arrow, draw freehand, highlight a sentence, or drag an element to where it should go. One comment can hold several marks.
- **Proposed changes.** Edit an element's text and styles in place. The comment keeps the changes as data, with a picture of the page before and after.
- **Threads.** Replies, resolve and reopen, search and filters, and a full-screen view with the screenshot beside the conversation.
- **Video review.** Notes on a frame or a stretch of a video, timed to the millisecond and the frame number, with several marks on the frame.
- **Private comments and AI codes.** A comment can be for its author and their AI alone. Anyone signed in can hand an AI agent a code that reads and answers the feedback.
- **Dictation.** Speak a comment and Workers AI writes it down (deployed servers).
- **An extension (optional).** Comments on any page without a tag, and screenshots without the browser's share prompt.

## Local mode

Local mode runs Gribou on one computer, for the person who works there and their AI agent. It is the same Worker, started by wrangler's local runtime. Rooms and screenshots are stored on disk, nothing is deployed, and no Cloudflare account is needed. It asks for Node 22 or later.

```bash
git clone https://github.com/les-bunkers/gribou.git
cd gribou
npm install
npm run local
```

The server listens on `http://127.0.0.1:8790` and prints the lines below. Open that address for the dashboard and sign in there. No email code is asked: whoever opens the server at a loopback address on this computer is its owner. The name and email come from `git config` on the first run.

```
Gribou, local mode
  Server   http://127.0.0.1:8790  (the dashboard; sign in there)
  You      Your Name <you@example.com>, owner
  Data     local/data
  Tag      <script src="http://127.0.0.1:8790/widget.js" defer></script>
  AI       node scripts/mint-token.mjs --local  (prints a code for an AI on this computer)
  Stop     Ctrl+C
```

Put the tag on a page served from this computer (a dev server, a static file server) and reload it. The first click on the round button leads to a page that names the site and asks before the session goes there, once per site, as on a deployed server. Everything under [The widget](#the-widget) then works, apart from dictation and image upload: both need Cloudflare services and answer 501 here.

### Your AI on the same pages

An agent on this computer reads and answers the comments through the [API](#api). `node scripts/mint-token.mjs --local` prints a session token for it: an owner agent named "<your name>'s AI", valid one day (`--days=30` for longer). The AI code card in the widget (the cog) gives an equivalent code, with a setup text to paste into the agent.

```bash
TOKEN=$(node scripts/mint-token.mjs --local)
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8790/api/index
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8790/api/rooms/<room>/comments
```

`/api/index` lists the rooms. From there the agent replies, resolves, or posts comments of its own, and a comment marked *Only me + my AI* stays between the two of you.

### What it writes

Everything sits in `local/`, which git ignores.

| Path | What |
|---|---|
| `local/data` | the rooms and the screenshots. Delete the folder to start empty |
| `local/.dev.vars` | this server's own session secret, made on the first run |
| `local/config.json` | your name, your email and the port, kept from run to run |
| `local/wrangler.jsonc` | the local Worker's config, written again at every start |

`npm run local -- --port=8800 --email=me@example.com --name="My Name"` changes the port and the person. `--extension` also builds the [extension](#gribou-extension-optional) against the local server, into `local/extension`.

### What it trusts

The server listens on `127.0.0.1` alone, so other machines cannot reach it. It gives a session only when the request names a loopback address (`127.0.0.1`, `localhost`, `[::1]`): a page that reaches it under another host name, as a DNS rebinding attack does, gets a 403. A token signed by the local server is worth nothing on a deployed one, because each has its own secret. A program that runs under your account can read `local/.dev.vars` and sign a token of its own, so local mode suits a computer you trust. For several people, [deploy it on Cloudflare](#deploy-on-cloudflare).

## Embed on any page

```html
<script src="https://gribou.example.com/widget.js" data-room="client-page-slug" defer></script>
```

`data-room` names the comment room (one Durable Object per room). Omit it to derive the room from the page's host + path. Add the tag to the page's HTML: the widget shows one round button (the FAB) in the lower left, and visitors who never click it see nothing else. The button can be dragged anywhere on the screen, and its place is remembered per site (`annotate_fab_pos` in `localStorage`).

### One room, one URL

A room holds the feedback of exactly one page, identified by lowercase host + path (query, hash, trailing slashes and a trailing `index.html` ignored). The Registry binds each `data-room` slug to the first page that uses it. Any other URL carrying the same tag gets a child room `<slug>__<path>`, or `<slug>__<host-path>` on another host, created on first use. That covers SPA views, deep links, and a tag copied to a second page. After sign-in the widget asks `POST /api/resolve {room, url}` which room it is in, and asks again when the SPA changes path, switching its comments and live feed. The server enforces the rule on write: `POST /api/rooms/<any>/comments` with a `pageUrl` is filed in that page's room, and the response's `room` names it. Campaign and items state stay on the slug the page code addresses, so splitting comments never moves them. `GET /api/rooms/<room>/family` (any session) lists a slug and its child rooms with each page and its counts.

### Feedback that follows an element

Add `data-annotate-id="email:N02"` to a movable interface element when feedback should follow that element through layout changes, graph movement, or zoom. Gribou stores the element rectangle with the comment and repositions its ink and pin against the current rectangle. An anchored comment whose element is absent from the DOM stays hidden (it belongs to another view of a SPA): it never falls back to raw page coordinates on top of unrelated content. A mark on untagged markup gets a generated anchor (`css:` plus a CSS path to the block under the pointer), so its ink follows that block too. When that path no longer resolves, the comment falls back to its stored page coordinates. Dispatch `annotate:layout` after canvas transforms so anchored feedback redraws immediately.

Every comment also records the `pageUrl` it was made on. The widget patches `history.pushState`/`replaceState` to follow client-side navigation into the new URL's room, and still renders ink, marks, and pins only when the current pathname matches the comment's `pageUrl` (a guard for comments filed before rooms were split).

### Hash views (opt-in)

A single-page app that keeps one path and names its open item in the hash (the funnel editor, a campaign planner whose plans live in the room: `/emails/#item=<slug>`) adds `data-view="hash"` to the tag. The room stays the page's; inside it, the `#item=<slug>` part of the address becomes a view:

- a comment's `pageUrl` records it (`…/emails/#item=e08`), and comments, pins, marks, the badge and the sidebar show only on the view they were made on. A comment made on the page itself (no item open) stays off the items;
- an unposted draft is stored per view (`annotate_draft:v1:<urlKey>#item=<slug>`) and comes back on its own item;
- the widget follows `pushState`, `replaceState`, `popstate` and `hashchange`, so opening, stepping or closing an item refilters without a page load. Other hash parameters (`&v=<hash>`, the sign-in token) are not part of the view;
- text highlights are strict: a quote is looked for inside its `sectionId` element only. When that element is not on screen (another tab of the same item) the quote is not placed, instead of being searched across the page where the same words may sit. The sidebar card reads « Not on this view », never « corrected »;
- the room's own page URL (dashboard link, registry) never carries a view.

Without the attribute nothing changes: the hash is ignored, as before.

### A host that hides the button stack

A page may hide `#fabstack` (open shadow root) and drive the widget from its own menus by clicking the mini buttons (`#b-pen`, `#b-list`, `#b-eye`, `#b-done`); the funnel editor does at phone widths. While pen mode is on, the drawing layer covers the page, those menus included, and a phone has no Esc. The tool bar's Done button (`#pen-exit`) is the way out: it shows whenever comment mode is on, with the stack hidden or visible. Before leaving for the sign-in, the widget dispatches an `annotate:login` event on `window` (every page, opt-in or not), so a host that keeps state in the hash can put it aside: the login returns to the page without its hash.

## The widget

### Button stack and comment mode

Clicking the round button (after sign-in) opens a stack of buttons: [width mode](#width-mode) (phone), the AI code card (cog), show or hide annotations (eye), show or hide resolved comments (check; resolved are hidden by default), enter or leave comment mode (pen), and the comments card (chat). A badge on the round button counts this page's open comments. When the button sits in the top half of the screen, the stack opens downward. Entering comment mode opens a tool bar at the bottom of the screen (bottom right on a phone) and shows a short tip above it for a few seconds (gone at the first mark); the orange pen and round button mark the mode after that, so nothing covers the page's own sticky navs. In comment mode, hold **Ctrl** (or Cmd) to draw several strokes (arrows, boxes) that post as one comment; the comment box opens when the modifier is released.

### Comment tools

The tool bar picks what the next mark is: Select (`V`), Draw (`D`), Arrow (`A`), Box (`B`) or Move (`M`), with a Done button that leaves comment mode. Select is the default. The element under the pointer gets an outline, a click picks that element, and a drag draws a box. Draw is the freehand pen. Shift held during a drag keeps the stroke straight, and a Shift+click draws a straight line from the end of the last stroke, or from a single click, to the pointer, so a click followed by Shift+clicks makes a chain of straight lines. While Shift is held, a dotted line shows the segment before the click. Arrow drags a straight arrow toward what should change. Box drags a rectangle. Dragging across text highlights it with Select and Draw alike. The first mark opens the comment box beside it, clear of the marked element and of the tool bar. A comment stores how it was made in `shape`: `pick`, `rect`, `arrow`, `pen`, `move`, or `point` for a spot on a video frame. A picked element also stores `el` (`{tag, cls, text}`) next to its `anchor`, and its pin sits on the element's corner. The tool keys work while the comment box is open, except when its text field has focus.

### Interact and Freeze

A sixth tool, Interact (`I`), marks nothing. The marking surface lets the pointer through and the page under the marks answers it: links and buttons work, menus open, fields take text. Marks, pins, the tool bar and an open comment box stay on screen. While Interact is on, Esc belongs to the page, and the widget's letter keys are off whenever a field of the page has the focus. `I` again returns to the marking tool used before. Holding `I` passes through only while the key is down: letting go after about a third of a second, or after a press on the page, returns to the marking tool. Comment mode always opens on a marking tool, and the tool kept between page loads is a marking tool too.

What a page shows on hover from its scripts (a menu, a tooltip, a card) closes when the page hears the pointer leave. The widget holds that back in three cases. Leaving Interact with a key keeps the page believing the pointer is where it was, so a menu opened in Interact stays open under the marking tools, comment after comment, until Interact is chosen again or comment mode ends. `C` in Interact picks the element under the pointer, takes the screenshot at once with its hover state showing, and opens the comment box; the page hears of the pointer again when that comment is posted or cancelled. Freeze is the third case.

Freeze (`F`, or the snowflake switch in the tool bar) lays a picture of the tab under the ink, as it stood: a hover state that comes from CSS alone, an open menu, one frame of an animation. Every marking tool except Move then draws on that picture, the page stays where it is scrolled, and the comment's screenshot is the picture. Posting the comment, Esc, `F` again or choosing Interact lets the screen go. Freeze needs the tab's real pixels: the extension, or Chrome or Edge sharing the tab. Pressing `F` asks for that share, even after an earlier refusal, and the switch is hidden where neither exists. Changes tried on an element wait until the screen is let go.

Limits. A hover state from CSS alone (`:hover`) ends as soon as the marking surface or the comment box takes the pointer: the screenshot keeps it, and a mark on something only `:hover` reveals anchors to the element that lies under it in the live page. A page listener set on `window` in the capture phase before the widget loaded still hears the pointer during a hold. The events sent to the page when a hold ends are synthetic (`isTrusted` is false). The page keeps running under a held screen.

### Moving the tool bar and the comment box

The tool bar starts along the bottom of the screen, which is sometimes the part of the page under review. The grip at its left end drags it anywhere on the screen, and the arrow keys move it 24 px at a time while the grip has the focus. The place is kept per site under `annotate_tools_pos`, as a share of the free room each way, so it holds through a resize and on the narrower phone bar. A double-click on the grip sends the bar back to the bottom. The tip sits under a bar that was moved near the top of the screen.

The comment box drags by the handle along its top edge and by any bare part of it; its fields, buttons and chips keep their own clicks. It stays where it was dropped until the comment is posted or cancelled, and a double-click on a bare part sends it back beside the mark. It cannot be dropped off the screen, and on its own it never opens over the tool bar, wherever the bar now is.

### Several marks in one comment

With the comment box open, the tool bar keeps working: every new pick, stroke, arrow, box, move or text highlight joins the same comment (one highlight per comment). Once a comment holds two marks, the box shows one chip per mark, each with its ×; the lit chip is the newest mark, and clicking an element's chip makes it current, so the sliders edit that element. The comment then stores `marks`, a list of `{shape, points, anchor?, el?, styles?, textEdit?, move?}` in drawing order (the server keeps the first 16), and the sidebar card lists them as chips with proposed changes grouped per element. The one-mark fields stay as they were for a single mark: `shape`, `el`, `styles` and `textEdit` at the top level, and no `marks`. A text highlight with other marks keeps its `textAnchor` and adds the other marks to `marks`. The top-level `points` hold every mark's strokes, `anchor` and pin come from the first mark.

### Undo and redo

In comment mode, **Ctrl+Z** takes the comment being written one step back. **Ctrl+Y**, **Ctrl+Alt+Z** and **Ctrl+Shift+Z** bring it forward again (Cmd replaces Ctrl on a Mac). A step is a pen stroke, a mark added or removed with its ×, a move, a burst of changes tried on an element, or a burst of typing in the comment box. Esc and Cancel are steps too, so Ctrl+Z after an accidental Esc brings back the marks and the text. What a step did to the page goes back with it: undoing a move returns the element to its place, and undoing a tried change restores its style. The keys work while the comment box has the focus, and with Ctrl held between pen strokes. The history ends when the comment is posted, when comment mode is left and when the page changes.

While comment mode is on, the page under the widget does not receive these keys, so an editor under review never undoes its own work by accident. The widget's other text fields (the change panel, replies, search) keep the browser's own undo. The video review answers to the same keys for the note being written: each mark on the frame, its in and out points and its text. The field that edits a posted note keeps the browser's own undo.

### Move

The Move tool drags an element to where it should go. The press grabs the outlined element; a press on a card's text grabs the card (a text block without a background, border or shadow of its own hands the move to its container, unless that container covers more than a quarter of the screen). The page shows the element at its new place through a CSS `translate` until post or cancel. The mark draws the element's original outline dashed, an arrow and the outline at its new place. The comment stores the mark with `shape: 'move'`, `move: {dx, dy, over?}` (page px, `over` = the element now under its centre) and the `translate` among its `styles`, so the sliders can add other changes to the same element. A move always travels in `marks`, even alone. An agent reads it as a layout change to make where the page is built, not as a literal `translate`.

### Proposed changes

On a picked element, the sliders button in the comment box opens a panel that edits the element in place: its text, text colour, background, font size, weight, corner radius, padding and opacity, plus a free field for any other CSS declaration, and a *Reset* button. The page shows each change live while the comment box is open and returns to its original state at post or cancel. The comment keeps the changes as data: `styles` is a list of `{prop, from, to}` (32 at most) and `textEdit` is `{from, to}`. The sidebar card lists them under « Proposed changes », with a word diff for the text, and *Preview on page* applies them to the element for whoever reads the comment until *Undo preview*. Nothing is written to the page's source. An agent reads the values and makes the change where the page is built.

### Before and after

A comment that proposes changes (sliders or Move) carries two pictures: the usual shot of the page as it is, with the marks, and an "after" shot of the page with the changes applied, each changed element outlined. The sidebar card shows them side by side, labelled Before and After. Silent capture (extension or a live tab stream) takes the after picture just before the page goes back; otherwise the DOM re-render paints the changes into its copy of the page (cropped to the same frame as the before picture when that one is a DOM render too). The comment then has `afterShot: true`.

### Text annotations

In comment mode the Select and Draw tools highlight text (over text the cursor switches to a caret): drag across words to highlight them, and the comment box opens on release. The selection is hit-tested through the overlay, so the page underneath never receives a click: contenteditable regions and links stay inert. A text comment stores a `textAnchor` (the exact quote, ~200 chars of prefix/suffix context, the whole section's text, and the enclosing `data-annotate-id`) alongside compatibility underline strokes in `points`, and the screenshot bakes the highlight fill. On later visits the widget re-finds the quote in the live DOM (context disambiguates repeats) and paints the highlight there. While annotations are visible, hovering a highlight or a pin shows a preview card with the author, the comment, and the thread hint; clicking opens the thread.

### Corrected state

When a text annotation's quote no longer exists on the page, the copy was corrected: the highlight, its pin, and its sidebar card flip from orange to green ("Corrected"), and both the hover card and the sidebar show a word-level diff of the stored section text against the section's current text. Resolving the comment still hides it as usual: corrected is a visual state, not a workflow one.

### Dictation

The microphone in the comment box and in the video composer records a note and writes its transcript into the field. The clip goes to `POST /api/transcribe` (any signed-in session, raw audio body, 8 MiB at most, optional `?lang=fr`), which runs Whisper (`@cf/openai/whisper-large-v3-turbo` through the `AI` binding) and answers `{text}`. A recording stops by itself after 3 minutes. The audio is never stored. A server without the `AI` binding (local mode) answers 501, and the widget says that dictation is not set up.

### Video review

In comment mode every video on the page carries a *Review video* badge. Outside comment mode the badge stays on the videos that have notes, with their count. The widget recognises a `<video>` element, a Cloudflare Stream iframe, and any element the host marks with `data-annotate-video="<file or Stream URL>"` (optional `data-annotate-video-title`), which covers a poster that mounts its player on click. The badge pauses the page's player and opens the widget's own player over the page. Notes show on its timeline (a dot for a moment, a bracket for a stretch) and as a feed beside the video (under it on a phone), each with its time, and a click on either seeks to the note and shows its marks on the frame. The composer under the feed carries the time and the marks, with the same *Everyone / Only me + my AI* switch and the microphone. Keys: Space or `K` plays and pauses, ←/→ step one frame (so do `,` and `.`), Shift+←/→ move 5 s, `I` and `O` set the in and out points, ↑/↓ walk the notes, `M` mutes. These keys act while no text field has the focus, and ←/→ also step frames from the note's field while it is empty. Drawing a mark puts the caret in the note, so they then type there, and the In and Out buttons keep working. With Alt held, the main keys work from anywhere, a text field included: Alt+P plays and pauses, Alt+I and Alt+O set the in and out points, Alt+←/→ step one frame (inside a field on a Mac, Option+←/→ keeps moving the caret by word). A speed button cycles 1×, 1.5×, 2× and 0.5×. When a Stream player cannot be driven or a file does not load, a note still goes in by typing its time, or a stretch such as `1:15-1:30`.

**Marks on the frame.** A click on the frame pauses and drops a point at that moment; the Arrow, Draw and Box tools mark the frame instead. Marks made on the same frame add up in one note, 16 at most: an arrow, a box, a drawing and points sit together, and pen strokes drawn one after the other join the same drawing. The composer shows one chip per mark. Pointing at a chip makes its mark stand out on the frame, and the chip's × removes that mark alone. A mark made on another frame starts the note's marks over, and Ctrl+Z brings the earlier ones back. When the note has an in or an out point, the marks add up across frames and the stretch grows to take in the new frame.

**Notes written on the frame.** With a mouse, a mark opens a small field beside it on the frame. It holds the same words as the composer, and Enter posts the note. A click on another spot while the note has words posts it and starts the next note there, so several remarks on one frame go in one click after the other, each with its own numbered dot. While the note has no words, clicks keep adding marks to it.

**A note typed while watching.** Alt+P during playback pauses and puts the caret in the note. After a few words, Alt+P plays on: the note's in point goes on the frame where it paused, and the words stay. Alt+O then sets the out point and pauses, and Enter posts the note over that stretch. Typing the first words of a note while the video plays pauses it too.

**Reference image.** An image pasted into a note (Ctrl+V while the theater has the focus) joins it as a reference. A thumbnail shows over the field with a *Remove* link, and a second paste replaces the first. Pasted text goes into the note as usual. The image is scaled to 2400 px on its long side at most and uploaded after the note (`…/shots/<id>.ref.png`); the comment then carries `refShot: true`. The feed shows it under the note's words, small, and full width after a click. The sidebar card shows it under the frame.

**Player size.** The player takes the width the video needs at the window's height, and the card sits centred: on a screen much wider than the video there are no bars beside the picture. The line between the player and the notes drags to resize the notes column, 300 px at least. A double-click on it brings the usual 400 px back. With the focus on it, ←/→ move it by 24 px, Home and End go to the widest and the narrowest, and Enter resets it. The browser remembers the width (`localStorage`, key `annotate_theater_side`).

**Straight lines.** Shift held during a pen drag keeps the stroke straight. After a click, a Shift+click joins the two points: a straight line with Draw (each further Shift+click carries on from its end), an arrow with Arrow, a box with Box. While Shift is held, a dotted line shows the segment before the click.

**Time and frames.** The clock reads to the millisecond. On a file video the player reads the time of the frame on screen from the browser (`requestVideoFrameCallback`) and measures the frame rate over the first frames it plays at 1×, about half a second. From then on the frame number shows under the clock, counted from 0, and `,` and `.` step exactly one frame; before that they step 1/30 s. A video that already has a note with a frame rate reuses that rate without playing. A note's time is the start of the frame on screen, rounded to the millisecond. A video faster than the screen's refresh rate measures as the screen's rate. Stream videos give the time only, because the Stream player reports no frames.

**In and out points.** The In and Out buttons beside the timeline (keys `I` and `O`) set the note's in and out points on the current frame, and a second press on the same frame takes the point off. An out point set before the in point trades places with it. The composer's time chip then reads both times and both frames, and its × clears the two points. During playback such a note shows its marks from its in point to its out point.

**Editing a note.** The author of a note rewrites its text from the feed: *Edit* turns the text into a field, Enter saves, Shift+Enter breaks the line, and Esc or *Cancel* leaves the text as it was. The note then reads *edited*. The time and the marks of a posted note cannot be changed.

A video note is a regular comment that carries `media: {id, t, kind, src?, duration?, aspect?, title?, end?, fps?}`. `id` names the video (the Stream uid, or origin + path for a file), `kind` is `stream` or `file`, and `t` is the time in seconds, to the millisecond. `end` is the out point of a note that covers a stretch, and `t` is then its in point. `fps` is the frame rate the player measured (1 to 240): with it, `t` and `end` stand on frame starts, and the frame number is `floor(t × fps + 0.25)`, counted from 0. Its `points` and `pin` are fractions of the video frame (0 to 1), where every other comment uses page pixels. A note with several marks stores them in `marks` as a page comment does, with points as fractions kept to four decimals, and `shape` names the first mark. Video notes stay off the page's ink. The sidebar card and the full-screen view show the frame at that time with the marks on it, the time with its frame numbers, and open the player at the note.

### Width mode

The phone button at the top of the stack shows the page at a chosen width, with Gribou's tools beside it. The page loads again in a frame on the left of the window, and its media queries answer to the frame's width, as on a phone or a tablet of that size. A bar above the frame sets the width: 320, 390, 430, 768 and 1024, a field for any other number, and *Exit*. The handle on the frame's right edge drags the width, and the arrow keys change it by 10 px while the handle has the focus (50 with Shift). The width is kept per site under `annotate_stage_w` (390 at first, 240 at least) and never exceeds what the window can show. Width mode is kept per tab (`annotate_stage` in `sessionStorage`), so a reload comes back into it.

The button stack, the tool bar, the tip, the comment box and the comments card stand in the empty part of the window, off the page. The comment box opens beside the page, level with its mark, and follows the mark while the page scrolls. The marks, the pins and the video review stay on the page inside the frame. Where the window leaves no room beside the page, the tools go back over it. The tool bar and the round button keep a separate place for width mode (`annotate_tools_pos_stage`, `annotate_fab_pos_stage`). A comment made there stores the width of the page in the frame as its `viewportW`, like a comment made on a phone.

Two copies of the widget share the work. The one in the top window owns the frame and the width bar and hides everything else it has. The one that starts inside the frame recognises it by its `data-annotate-frame` attribute, keeps its page layers there and mounts its tools in a second shadow root on `#annotate-ui`, in the top window's document. Keys pressed in either window reach the framed copy. Comment mode, the open cards and an unposted comment cross over in both directions through the saved state described under [State across page loads](#state-across-page-loads). The two copies talk through events on the top document: `annotate:stage-exit` when the lit phone button in the frame's stack asks to leave, and `annotate:stage-closing` before the frame goes, so the framed copy saves its draft.

Limits: the page starts over inside the frame, so what was typed into its forms or opened in its menus does not follow, while the signed-in session does (same site). A site that refuses to be framed (`X-Frame-Options`, or a `frame-ancestors` policy) cannot be shown, and a note says so. A link inside the frame that leads to another site ends the tools there; after a move within the site, *Exit* opens the top window on the page the frame had reached.

### Comments card

The comments list is a floating card: 16px from the screen's edges (12px on a phone), as tall as its threads up to the viewport, on the side away from the button stack. Its header, its search row and its threads share one 12px inset, and the close button sits 12px from the top and 12px from the side. The search field filters the threads by their text, author, quoted text and replies (Esc empties it), and the filter button beside it adds an author filter and a date range, with *Clear* to drop them. A reply opens like the comment above it: the avatar beside the name with the time under it, then the text from the card's left edge. People edit their own comments and replies. They delete their own, and an owner deletes anyone's, with a second click on *Confirm delete*.

The card, the comment box, the hover card and the AI code card share one surface: frosted glass (`rgba(255,255,255,.82)` + `backdrop-filter: blur(24px) saturate(1.8)`), a hairline edge, a soft layered shadow, and squircle corners (`corner-shape: squircle`) where the browser supports them, plain rounded corners elsewhere. Keep `mix-blend-mode` out of the widget: one blending element isolates the whole widget layer, and the backdrop blur then sees only the widget, never the page.

### Full screen

The expand button in the comments card (or a click on any card's screenshot) opens one large frosted card over a scrim. The left side holds the screenshot big (click toggles fit and actual size, which then pans by scrolling) and a filmstrip of every comment in the current list order (thumbnails, or a two-line excerpt when there is no shot). The right side holds the conversation as a chat feed (your messages on the right, everyone else's and your AI's on the left) above a composer that grows with the text: Enter sends, Shift+Enter starts a new line, and Resolve/Reopen sit beside it. ‹ › and ←/→ walk the comments, the pin button jumps back to the comment on the page, and Esc or a click on the scrim returns to the compact card. Live updates refresh the feed without reloading the image or losing your place. On phones the screenshot stacks above the conversation.

### Typeface

The widget is set in [Allo](https://allo.joshpuckett.me) by Josh Puckett (SIL Open Font License 1.1), on every page and every device. The Worker serves one variable file, `public/fonts/allo-1.1.0/AlloVariableFriendly.woff2` (291 KB: weights 100 to 900, optical sizes, roundness fixed at 50), with the licence beside it. `public/_headers` gives `/fonts/*` two headers. `Access-Control-Allow-Origin: *` is there because the widget runs on other origins, and a browser refuses a cross-origin font without it. The cache header lasts a year and says `immutable`: the folder name carries the font's version, so a new version gets a new URL.

A `@font-face` rule inside a shadow root registers nothing, so the widget adds the face to the page's own font set through the FontFace API, under the family name `Gribou Allo`. The system font shows first and Allo takes over when the file arrives. The host element then gets `data-font="allo"`, and Allo's settings apply from that moment: titles at weight 640, the serifed capital I (`cv04`), the dotted zero (`cv05`, which the font lets win over the slashed `zero`), figures of one width (`tnum`), fractions (`frac`: 1/2 or 16/9 become fractions, a date such as 11/14/2026 stays as typed) and typed arrows (`clig`: `->` becomes an arrow). The same tags do other things in a system font, and a system font has no 640, so the fallback keeps weight 600 and no features. `sups` and `subs` swap every figure they reach, so they stay off the running text and belong to `<sup>` and `<sub>`.

Running text is weight 400 on a 1.45 line height (`--lh-body`). Titles are weight 640 on .98 (`--w-head`, `--lh-head`). Neither has letter spacing.

A page whose Content Security Policy has a `font-src` without the Gribou server keeps the system font in the tag build, and the browser logs the blocked request in that page's console. The extension build loads the file from its isolated world, which the page's policy does not reach.

### Text settings stop at the widget's edge

The widget's host element sits in the page, so the page's inherited text settings would reach every label inside the shadow root: tall body line height stretches the card's header, centred body text centres the comments. The host resets them with `!important`: font, colour, letter and word spacing, `text-transform`, `text-align`, `text-indent`, `text-shadow`, `white-space`, `word-break`, `overflow-wrap`, `hyphens`, `direction`, `cursor`, `color-scheme` and `text-size-adjust`. A page rule that reaches the host (`div{…}`, `*{…}`) beats a plain `:host` declaration and loses to an important one. The host's own layout is pinned the same way, inline, so a page rule such as `div:empty{display:none}` cannot hide the widget.

### State across page loads

The widget keeps the reviewer's place when they move between pages, whether by a full load or a SPA path change. The stack's toggles are stored per site under `annotate_ui:v1`: stack open, comment mode, annotations shown, resolved shown, comments card open, the filter row and the current tool. They come back once sign-in is confirmed, so a signed-out visitor never sees them restored or overwritten. Comment mode restored on load does not open the tab-share prompt, because `getDisplayMedia` needs a click. The prompt waits for the first finished draft, whose press counts as that click; with the extension installed no prompt appears at all.

An unposted comment is saved per page under `annotate_draft:v1:<page key>`, where the page key is the lowercase host + path the server uses for rooms. The record holds the marks (each with its strokes, anchor, element, the changes tried on it and a move's distance) or the highlight, the viewport width, the comment text and the *Everyone / Only me* choice. It is written at every stroke end (Ctrl strokes included), while typing (debounced), on the visibility switch and when the page is left. Back on that page, the widget redraws each mark's ink on its anchor, puts tried changes and moves back on their elements, or re-finds the highlighted quote, waiting up to 6 s for content that renders late. When the anchor is gone it falls back to the stored page coordinates, as posted comments do. The comment box then reopens with its text, ready to post. Screenshots never go into storage: the shot is taken at post time, silently through the extension or a live tab stream, otherwise by the DOM re-render. Posting clears the draft, and so do Esc, Cancel, turning the pen off or closing the stack. A failed post puts it back. Drafts older than 14 days are dropped on load, and a draft only returns for the person who drew it. The extension build keeps both kinds of keys in `chrome.storage.local`, with the UI key suffixed by the page origin. None of these keys holds the session token.

More keys sit in the page's `localStorage`. Both builds keep `annotate_visibility` (the last *Everyone / Only me* choice), `annotate_fab_pos` (where the round button was dragged), `annotate_tools_pos` (where the tool bar was dragged) and the three keys of [width mode](#width-mode). `annotate_token` (the session) exists in the tag build only. In `sessionStorage`, `annotate_capture_declined` remembers a declined share prompt until the tab closes, and `annotate_stage` says that the tab is in width mode.

## Private comments and AI codes

Every comment is **public** (everyone on the page, the default) or **private** (only its author and the author's AI). The comment box has an *Everyone / Only me + my AI* switch above the text. The last choice is remembered per site, and private mode tints the box, ink, pin, highlight, card and screenshot violet (`--private #6E4BE8`). The API takes `visibility: "public" | "private"` on `POST …/comments` and returns it on every comment. Replies to a private comment stay private with it.

Who "the author" is: a comment stores its `principal`, meaning the person behind it. For a person that is their own email. For an AI it is the person who generated its code. A private comment is visible to its principal's sessions only: no other reviewer and no other owner sees it in lists, counts, replies, edits or screenshots (`/visible` check before any shot is served). Owners resolve public comments; a private comment is resolved by its principal or their AI. `/api/index` and `…/family` return public counts plus the caller's own private ones.

### AI codes

The cog in the button stack opens the *AI code* card. Any signed-in person picks a lifetime (1/7/30/90 days, default 30) and generates a code: an agent token with their role, `principal` = their email, posting as "<name>'s AI" (`POST /api/agent-token {days}`, humans only). *Copy* copies the bare code, and *Copy setup for your AI* copies it together with the API base, this page's room, the family route, the reply/resolve/comment calls and the rule that private comments are instructions for it alone. The code is shown once and cleared when the card closes. *Revoke all my AI codes* (`POST /api/agent-token/revoke`, after a second click to confirm) bumps the person's epoch in the Registry. Every agent token carrying an older epoch then gets 401 (checked on each agent request). `scripts/mint-token.mjs` tokens carry no epoch and keep their fixed expiry. An owner agent minted there acts for the first owner in `annotate.config.json` unless `--principal=` says otherwise.

## Gribou extension (optional)

`extension/` is a Manifest V3 Chrome/Edge extension with two jobs: comments on any page from a toolbar toggle, and silent screenshots.

### Toolbar toggle

Clicking the extension icon turns Gribou on or off for every page (badge `ON`, off by default). On, the service worker registers `extension/widget.js` (the widget's extension build) as a content script on every http(s) page except the Gribou server itself, and injects it once into tabs already open. Off, it unregisters the script, and widgets already on screen hide (they watch `enabled` in `chrome.storage.local`). The extension build runs in the extension's isolated world:
- One sign-in for every site. The token lives in `chrome.storage.local`, never in the page's `localStorage`. The FAB sends `{type:'login'}`; the service worker runs `/auth/login` in a `chrome.identity.launchWebAuthFlow` popup that redirects to the extension's `chromiumapp.org` URL. The first sign-in shows the question page in that popup once (see Auth under Architecture). A 401 anywhere signs every tab out.
- The page's scripts can't reach the token: the shadow root is closed, API calls and the WebSocket run from the isolated world, and screenshots load with the Authorization header and paint into a `<canvas>`. No `?token=` URL reaches the DOM or resource timing, and a strict page CSP (`img-src 'self'`, `connect-src 'self'`, `font-src 'self'`) blocks nothing.
- Rooms: the widget sends `POST /api/resolve {room:'', url}`. The server answers with the room already bound to that URL, so a page that carries its own tag keeps its tag's room. A page never seen before gets a new room named after its URL (`127.0.0.1-8811-b.html`). When the page's own `<script … data-room>` tag is in the DOM, its slug is used.
- One widget per page: both builds are wrapped in a check for an existing `#annotate-root`, so whichever loads second (extension or tag) skips itself.
- SPA navigation is detected through the Navigation API (`currententrychange`): the `history.pushState` patch only sees calls from its own world.
- Screenshots: the widget asks the service worker directly (`{type:'capture-self'}`), so no page script can trigger or read a capture.
- Width mode: content scripts reach top frames only. When the frame of [width mode](#width-mode) loads, the widget in the top frame sends `{type:'stage-frame'}` and the service worker runs `widget.js` in the frame that carries `data-annotate-frame`. That copy asks for its own screenshots and cuts the frame's box out of the picture of the tab.

### Build

`npm run build` builds both widgets (`scripts/build-widget.mjs`). The tag build goes to `public/widget.js`. The extension build needs the server's address, which it takes from `hostname` in `annotate.config.json` or from `ANNOTATE_ORIGIN`; without one it is skipped. It writes three files into `extension/`: `widget.js`, `config.js` (the server origin the service worker signs in against) and `manifest.json` (`manifest.base.json` plus the origins of the screenshot bridge). All three are build outputs (gitignored): after `git pull`, run `npm run build`, then reload the extension card. `ANNOTATE_ORIGIN=http://127.0.0.1:8799 npm run build` points the extension at a local `wrangler dev` for testing; rebuild without it before real use. For local mode, `npm run local -- --extension` builds a separate copy in `local/extension`. After reloading the extension, reload open pages too: a widget injected by the previous version keeps running but can no longer reach the extension.

### Silent screenshots for tagged pages

The extension gives the tag-loaded widget silent screenshots too: no "share this tab" prompt and no sharing bar. A bridge script runs on the top frame of the origins in `manifest.json` → `content_scripts.matches`: the patterns of `extension.bridge` in `annotate.config.json`, the server's own origin, `localhost` and `127.0.0.1`. When a draft completes, the widget posts `{type:'annotate:capture', id}` on its window. The bridge asks the service worker, which calls `captureVisibleTab` and only accepts the sender's own active tab on an allowlisted origin. The PNG comes back as `{type:'annotate:captured', id, dataUrl}`. The widget detects the bridge with an `annotate:capture-hello` / `annotate:capture-ready` handshake at load and then never opens a `getDisplayMedia` stream. `captureVisibleTab` requires the `<all_urls>` host permission, so Chrome warns "Read and change all your data on all websites" at install; the bridge itself exists only on the allowlisted origins. The bridge answers the top frame alone, so in width mode the framed copy asks the copy in the top window (`annotate:stage-shot` on the top document), which shoots through the bridge and hands the picture back (`annotate:stage-shot-done`).

### Install

`npm run build`, then `chrome://extensions` (or `edge://extensions`) → Developer mode → **Load unpacked** → this repo's `extension/` folder (`local/extension` for local mode). After `git pull`, run `npm run build` and press the reload icon on the extension card. A page hosted on a new domain needs a pattern for that domain in `extension.bridge`, then a new build; until then it falls back to the share prompt. People who cannot load a folder need a Chrome Web Store listing (unlisted) of your build.

## API

Every route under `/api` needs a session token, except the public item read described under Architecture. Send it as `Authorization: Bearer <token>`, or as `?token=<token>` where a header cannot go (the WebSocket, an image URL). Responses carry CORS headers for the calling origin. A person's token comes from the sign-in, an agent's from an AI code or from `scripts/mint-token.mjs`. The setup text that comes with an AI code also asks for a `User-Agent` header on every request.

| Route | Who | What |
|---|---|---|
| `GET /api/me` | any session | `{email, name, role, kind, principal}` |
| `POST /api/resolve` `{room, url}` | any session | the room bound to that page URL |
| `GET /api/rooms/<room>/comments` | any session | the room's comments with their replies: the public ones plus the caller's private ones |
| `POST /api/rooms/<room>/comments` | any session | a new comment. `text` and `points` are required. `pin` (the first point when left out), `viewportW` (0 when left out), `pageUrl` (2048 chars at most), `visibility`, `anchor`, `textAnchor`, `shape`, `el`, `styles`, `textEdit`, `marks` and `media` are optional. Answers `{ok, id, room}`, where `room` is the room the comment was filed in |
| `POST …/comments/<id>/replies` `{text}` | any session that sees the comment | a reply |
| `POST …/comments/<id>/resolve` `{resolved}` | owners; the principal or their AI for a private comment | resolve or reopen |
| `POST …/comments/<id>/edit` `{text}` | the author | new text |
| `POST …/comments/<id>/delete` | the author or an owner | removes the comment, its replies and both screenshots |
| `POST …/replies/<id>/edit` `{text}` | the author | new text |
| `POST …/replies/<id>/delete` | the author or an owner | removes the reply |
| `GET` / `POST …/shots/<id>.png` | any session that sees the comment | the screenshot, a PNG of 5 MiB at most (`Content-Length` required on upload) |
| `GET` / `POST …/shots/<id>.after.png` | same | the picture with the proposed changes applied |
| `GET` / `POST …/shots/<id>.ref.png` | same | the reference image pasted into a video note |
| `GET …/ws` (WebSocket) | any session | live feed: `{type: 'update' \| 'campaign' \| 'items'}` says what to fetch again; `ping` is answered with `pong` |
| `GET …/family` | any session | a slug and its child rooms, each with its page and counts |
| `GET /api/index` | owners | every room with its page and counts |
| `POST /api/agent-token` `{days}` | people (not agents) | an AI code |
| `POST /api/agent-token/revoke` | people (not agents) | revokes every AI code of the caller |
| `POST /api/transcribe` | any session | dictation: raw audio in, `{text}` out. 501 on a server without the `AI` binding |
| `POST …/images` | any session | image upload to Cloudflare Images. 501 on a server without the `IMAGES` binding |

The campaign, Mailchimp, items and room split/merge routes are described under [Architecture](#architecture).

## Architecture

- **Worker** (`src/index.ts`): routes `/widget.js`, `/about/` (the page that explains Gribou, `public/about/`) and `/fonts/*` (static assets from `public/`, the font files with the headers in `public/_headers`), `/auth/login` (Access-gated identity), `/api/*` (comments, screenshots, WebSocket, `POST /api/transcribe` for dictation), `/` (owner dashboard). Served only on its custom domain (`workers_dev` off, so all traffic crosses the zone where Access can intercept). A comment POST takes optional `shape`, `media`, `el`, `styles`, `textEdit` and `marks` beside the stroke data; each one is truncated or dropped when malformed, so a comment always posts with whatever part is valid.
- **Widget** (`widget/widget.ts` + modules, bundled by `scripts/build-widget.mjs`): `shapes.ts` (arrow, box and pin geometry), `media.ts` (finding the page's videos, driving a file or a Stream player), `theater.ts` (the video player with its timeline and feed), `tweaks.ts` (the proposed-changes panel), `dictation.ts` (recording and the transcript), `history.ts` (the undo and redo steps of the comment being written), `extras.ts` (markup and styles of those parts), `types.ts`.
- **`FeedbackRoom` DO** (`src/durable.ts`): one per page; SQLite tables for comments and replies; WebSocket hibernation broadcasts updates to connected widgets. Also holds campaign state for funnel-editor pages: a shared working draft (`campaign_draft`, optimistic concurrency via an integer revision: stale saves get 409 + the current draft), append-only saved versions (`campaign_versions`), and a published-version pointer (`meta` key `campaign_published`). Routes: `GET /api/rooms/<room>/campaign` (returns `draft`, the latest 12 `versions`, `published`, `publishedMeta`, the last 60 `events` and `mailchimp.links`), `GET …/campaign/draft` (the draft alone, for the re-check after a `campaign` message on the WebSocket), `POST …/campaign/draft` and `POST …/campaign/save` taking `{plan, baseRevision}` (save also appends version `vN`), and `POST …/campaign/publish` (owner-only) taking `{versionId}` to move the pointer; a legacy `{plan, baseRevision}` body still saves-and-points in one shot. All three take an optional `comment` (2000 chars at most). `POST …/campaign/notes {versionId, text}` attaches a note to a saved version, and `POST …/campaign/event {type: 'restore', versionId?}` logs a restore (any signed-in session). `POST …/campaign/approve` (any signed-in session) is the editor's Approve button: `{plan, baseRevision, emailId, comment?}`, where the plan's record for `emailId` must already carry `status: 'approved'`; it saves the plan as `vN`, points `published` at it, logs a save and a publish, and runs the Mailchimp mirror scoped to that message. A plan is a JSON object with an `emails` array; the Worker stores the rest as it comes. A request is capped at ~1.8 MB (SQLite per-value limit). `POST /api/rooms/<room>/images` (any signed-in session) takes raw image bytes (`Content-Type` png, jpeg, gif, webp or svg+xml, 10 MB max) and stores them in Cloudflare Images through the `IMAGES` binding (`env.IMAGES.hosted`, no API token), id `annotate/<room>/<first 32 hex of sha256>` so the same bytes answer with the existing image; it returns `{id, url, bytes}` with the public `imagedelivery.net/…/public` link. The funnel editor uploads pasted images there so plans carry links, never base64.
- **Mailchimp bridge** (`src/mailchimp.ts`): rooms listed in the `MAILCHIMP_ROOMS` var (JSON, per-room `{audienceId, fromName, replyTo, titlePrefix?, accentColor?, segmentTags?}`) mirror their published plan into Mailchimp **draft** campaigns on every publish. A publish carrying `emailId` (sent by the editor when publishing from a message's Present view) narrows the mirror to that one message; otherwise every active email syncs. Each email-channel message gets its campaign created/updated (subject, preview text, recipients from `segmentTags` by 2-char id prefix, markdown body rendered to email HTML with merge tags passed through byte-exact); messages whose editor status is `scheduled`/`sent`, variate campaigns, and campaigns whose Mailchimp status is not `save` or `paused`, are never touched. An unlinked message first adopts an existing campaign whose Mailchimp title starts with its id before creating a new one. Links + sync results live in the room DO (`mailchimp_links`), returned under `mailchimp.links` in `GET …/campaign`; `POST …/campaign/mailchimp/link` (owner) links/unlinks a campaign id by hand. On demand, any signed-in session can `POST …/campaign/mailchimp/push` `{emailId?}` to mirror the shared working draft (one message, or all) into the draft campaigns without publishing, and `POST …/campaign/mailchimp/fetch` `{emailId}` for a read-only pull of the linked campaign's live subject/preview/status. Sending, scheduling, and deleting are structurally blocked (`MailchimpClient.call` rejects `/actions/` paths and DELETE), so the blast radius of any publish (including agent-token publishes minted for an owner email) is a stray draft. Needs the `MAILCHIMP_API_KEY` secret; sync results ride the publish response as `mailchimpSync`.
- **Items API**: generic per-room review statuses ("items"), used by inventory pages that run a submit → review pipeline. One row per item id in the room DO (`items` table) plus an append-only audit trail (`item_events`). Routes: `GET /api/rooms/<room>/items` returns `{items: {<id>: {status, note, updatedBy, updatedAt}}}`. Unauthenticated **read** is allowed only for rooms listed in the `PUBLIC_ITEM_ROOMS` var and redacts `updatedBy` to `{name, kind}` (no email); authed callers get the email too and may pass `?events=1` for the last 100 audit rows. `POST …/items/<id>/status` `{status, note?}` sets one verdict (any signed-in session; the actor is stamped from the session, never the body). `POST …/items` `{items:[{id,status,note?}]}` batch-upserts up to 200 entries (agent submit/seed flows) and returns the fresh full map. `POST …/items/<id>/delete` is owner-only (reset / typo cleanup). Ids match `[a-z0-9][a-z0-9._:-]{0,119}`; statuses are **free strings** (`[a-z][a-z0-9-]{0,31}`): the vocabulary belongs to the client page, not the Worker; notes ≤ 500 chars. Writes are idempotent: re-posting the stored status+note changes nothing and logs no event. There is no server-side state machine: any status can follow any other; history lives in the audit trail.
- **`Registry` DO**: one instance (`index`): per room its counts and last page for the dashboard, plus its URL binding (`url_key`) and, for child rooms, the `parent` slug. `GET /api/index` (owners) returns `{room, url, parent, pageUrl, open, total, updatedAt}` per room; the dashboard lists rooms that have comments. It also keeps the sites each person agreed to sign in on (`login_sites`: email, origin).
- **Room split**: `POST /api/admin/split {room, home?, dryRun?}` (owners; dry run unless `dryRun:false`) migrates a room that collected comments from several pages before the one-URL rule. It binds the slug to `home` (default: its existing binding, else its most-commented page) and moves every other page's comments, replies and shots into that page's child room. `#numbers` are kept unless the target already uses one, and re-running is a no-op. `node scripts/split-rooms.mjs [--apply] [--home=<room>=<url>] [--origin=…]` runs it over every slug.
- **Room merge**: the reverse, for an app that moved its views from paths to the hash (see hash views). `POST /api/admin/merge {room, moves: [{from, pageUrl}], dryRun?}` (owners; dry run unless `dryRun:false`; 1-50 moves) folds each named child room into its slug: comments land in the slug's room with `page_url` set to the given address (which must be on the slug's own page), replies and shots with them, then leave the child. Ids, authors, timestamps and resolution travel unchanged; a `#number` already used in the slug's room is renumbered; re-running is a no-op. The answer lists per move `{from, url, pageUrl, count, open, replies, shots}` or an `error`. `node scripts/merge-rooms.mjs --room=<slug> [--apply] [--origin=…]` plans it for a funnel editor campaign: every child room `<home>/<item-slug>` (or `<home>/<item-slug>/<version-hash>`) goes to `<home>/#item=<item-slug>`, anything else is listed as skipped. The dry run reads only, and works against a Worker that does not have the route yet (counts are then this token's view).
- **R2** (`annotate-shots`): screenshots (full-viewport tab frames, or stroke crops from the fallback renderer), keyed `room/commentId.png`, and the proposed-changes picture at `room/commentId.after.png` (`POST`/`GET /api/rooms/<room>/shots/<id>.after.png`; the upload sets `afterShot` on the comment). A video note's pasted reference image sits at `room/commentId.ref.png` (the upload sets `refShot`). Comment delete, room split and merge carry the three keys.
- **Auth**: widget redirects to `/auth/login`; a path-scoped Cloudflare Access application runs its email-code login first, then forwards the request with a signed identity JWT. `src/access.ts` verifies it against the team's public certs (never trust the bare header), the Worker mints its own HS256 token (14 d) returned via URL fragment; widget stores it in localStorage and sends `Authorization: Bearer`. No cookies, so no third-party-cookie trouble. [Local mode](#local-mode) has no Access in front: when the `LOCAL_MODE` var is `1` and the request names a loopback address, `/auth/login` signs in the person named by `LOCAL_USER_EMAIL` as an owner, and under any other host name it answers 403 (`src/local.ts`).
- **Sign-in question** (`src/login.ts`): the token goes to the address in `redirect`, and anyone can build that link. On a site (origin) where this person has never signed in, `/auth/login` therefore answers with a page that names the site and the person, and sends nothing. Its Continue button returns with a value signed for that person and that origin, valid for 10 minutes; the Worker records the pair in the Registry and later sign-ins on that site go straight through. The page runs no script and cannot be framed. The Gribou server's own origin is never asked about. The extension's return address is asked about once, like a site. A `redirect` that is not http(s), or that carries a user name, is refused.
- **Screenshots**: the shot is the reviewer's real view. With the **Gribou** extension installed (below), the widget takes it silently through `chrome.tabs.captureVisibleTab`. Without it, in Chromium desktop browsers, turning on comment mode asks once to share the current tab (`getDisplayMedia` with `preferCurrentTab`); the stream stays open while the comment stack is expanded and stops when it closes (or when the reviewer clicks Chrome's "Stop sharing"). When a draft completes (stroke released, Ctrl released, or text drag released), the widget turns itself transparent for a frame, grabs the tab frame, and only then opens the comment box. On post it bakes the ink and highlight into that frame and uploads the whole viewport as a PNG (≤ 1920 px wide, stepped down if it would exceed the 5 MB cap). Sticky headers, fixed bars, video, canvas and cross-origin iframes come out exactly as seen. Chrome shows its "sharing this tab" bar while the stream is live, which shortens the viewport by roughly one bar height. Mobile browsers, Firefox, Safari, and reviewers who decline the prompt (remembered for the browser-tab session) fall back to the old path: `modern-screenshot` re-renders the smallest element containing the stroke, crops around it, and bakes the ink in. That re-render puts sticky and fixed elements in their layout position, not their on-screen one.
- **Points format**: a comment's `points` is one stroke (`[x,y][]`, legacy and single-stroke) or several (`[x,y][][]`, Ctrl multi-stroke). Consumers should normalize: if `points[0][0]` is an array, it's a stroke list. Text-highlight comments store underline strokes here for compatibility.
- **Comment payload extras**: `pageUrl` (the exact URL the comment was made on; the widget scopes rendering by its pathname, and by its `#item=` view on a hash-view page) and, for text highlights, `textAnchor: {selected, prefix?, suffix?, sectionText?, sectionId?}`. `sectionText` carries the whole enclosing block's text, so AI consumers get the full context without reading the shot; caps: selected 2000, prefix/suffix 300, sectionText 8000 chars.

## Deploy on Cloudflare

A deployment serves a team: people sign in through Cloudflare Access and reach the same rooms from any machine. It needs a Cloudflare account with a domain on it and a Zero Trust team (free up to 50 users). The values of your deployment go in one file, `annotate.config.json`, which git ignores.

1. `npm install`, then `npx wrangler login`.
2. Copy `annotate.config.example.json` to `annotate.config.json`, then set `hostname` and `owners` (see [Configuration](#configuration)).
3. Create the R2 bucket the Worker binds as `SHOTS`: `npx wrangler r2 bucket create annotate-shots`.
4. Create the Cloudflare Access application (below) and copy its team domain and AUD tag into the config file.
5. Make the session secret, then deploy:

```bash
npm run secret                               # writes SESSION_SECRET to .dev.vars, which git ignores
npm run deploy -- --secrets-file .dev.vars   # the first deploy creates the Worker with its secret
```

Later deploys are `npm run deploy` alone. It writes `wrangler.jsonc` from `wrangler.base.jsonc` and the config file, builds the widget and the extension, then runs `wrangler deploy`. The Worker is served on `hostname` as a custom domain, and wrangler creates the DNS record. `workers_dev` stays off, so every request crosses the zone where Access can intercept.

The `IMAGES` binding (image upload) needs Cloudflare Images on the account, and the `AI` binding (dictation) needs Workers AI.

The extension build, `scripts/split-rooms.mjs` and `scripts/merge-rooms.mjs` read the server's address from the config file. `ANNOTATE_ORIGIN` replaces it for one command, and the two room scripts also take `--origin=`.

### Access control

Who can sign in at all = the **Access policy** in the Zero Trust dashboard (emails / email domains). The Worker only assigns roles. Emails in `OWNER_EMAILS` are owners: they resolve and reopen public comments, delete any comment or reply, publish campaign versions, link Mailchimp campaigns, delete items, run the room split and merge, and see the dashboard. Everyone else the policy admits is a reviewer.

The first time a person signs in on a site, Gribou names that site and asks before their session goes there (once per person and per site, see Sign-in question under Architecture). Their answer covers the whole origin: on a host that serves several people's pages from one origin, each of those pages can receive the session afterwards.

### Cloudflare Access setup (one-time)

1. [one.dash.cloudflare.com](https://one.dash.cloudflare.com) → pick/create the Zero Trust team (free ≤ 50 users).
2. Access → Applications → Add an application → **Self-hosted**. Domain: your Gribou hostname (`gribou.example.com`), path `auth/login`. Session duration: 24 h or more.
3. Policy → Allow, include: the emails / email domains who may review (e.g. domain `example.com`, plus individual emails).
4. Login method: One-time PIN is enough (on by default).
5. Copy the application's **Audience (AUD) tag** and the team domain (`<team>.cloudflareaccess.com`) into `access.aud` / `access.teamDomain` in `annotate.config.json`, then deploy. Until both are set, `/auth/login` answers 503 and nobody can sign in.

### Configuration

`annotate.config.json`:

| Key | What |
|---|---|
| `hostname` | the host name the Worker is served on, on a zone of your Cloudflare account (`gribou.example.com`, without `https://`) |
| `owners` | the owners' emails (the Worker's `OWNER_EMAILS` var) |
| `access.teamDomain` | the Zero Trust team domain, `<team>.cloudflareaccess.com` (`CF_TEAM_DOMAIN`) |
| `access.aud` | the Access application's Audience (AUD) tag (`CF_ACCESS_AUD`) |
| `extension.bridge` | optional. Match patterns of the sites whose tagged pages get silent screenshots through the extension, such as `https://*.example.com/*` |
| `accountId` | optional. The Cloudflare account to deploy to, for a login that reaches several |
| `vars` | optional. Further Worker vars, each a string or JSON. `MAILCHIMP_ROOMS` has one entry per room that mirrors its plan into Mailchimp: `{audienceId, fromName, replyTo, titlePrefix?, accentColor?, segmentTags?}`. `PUBLIC_ITEM_ROOMS` lists, separated by commas, the rooms whose items can be read without a session |
| `secrets` | optional. Names of further secrets the Worker uses, such as `["MAILCHIMP_API_KEY"]`. A deploy fails while one of them is missing on the Worker, and `npm run dev` loads from `.dev.vars` only `SESSION_SECRET` and the secrets named here |
| `agent` | optional. `{email, name}` of the token `scripts/mint-token.mjs` signs by default (`agent@<hostname>` and `AI` otherwise) |
| `leakCheck` | optional. `{words, allow}` for `npm run leaks` (see [Develop](#develop)) |

`wrangler.jsonc` is a build output: `npm run config` writes it, and `npm run deploy` and `npm run dev` run that first. Bindings and compatibility settings are in `wrangler.base.jsonc`, which git tracks.

### Secrets

`SESSION_SECRET` signs the session tokens. `npm run secret` writes a random one to `.dev.vars`, and the first deploy uploads it with `--secrets-file .dev.vars`: wrangler refuses to create a Worker while a required secret is missing. To replace it later, change the line in `.dev.vars` and give the same value to `npx wrangler secret put SESSION_SECRET`; every session and every AI code ends at that moment. `.dev.vars` keeps the value for `npm run dev` and for `scripts/mint-token.mjs`, which signs a session token on your computer so a script or an agent can call the API without the Access sign-in. Its default is an owner agent for one day; `--email`, `--name`, `--role`, `--kind`, `--days` and `--principal` change that, and `--local` signs for the local-mode server.

`MAILCHIMP_API_KEY`: Mailchimp Marketing API key for the Mailchimp bridge, set via `npx wrangler secret put MAILCHIMP_API_KEY` and named in `secrets` of the config file. Optional: without it the bridge is inert. Mailchimp expires keys by itself; a `401 API Key Expired` from the bridge means a new key from the Mailchimp dashboard and a new `secret put`.

## Develop

```bash
npm run local    # local mode: the whole server on this computer, no account
npm run dev      # wrangler dev with your deployment's config (uses .dev.vars)
npm run check    # wrangler types + tsc
npm test         # the sign-in flow and local mode, against the Worker in workerd
npm run deploy   # write wrangler.jsonc, build the widget, deploy
npm run leaks    # before a public push: deployment values in the tracked files
npm run site     # build gribou.dev (the explainer page at the root) into site/dist
```

`site/` holds gribou.dev, the project's home: a small Worker of its own (`site/worker.js`, `site/wrangler.jsonc`) that serves `public/about/` at the root with the widget and the fonts, and no API. `npm run site:deploy` builds and deploys it; a Gribou server does not need it.

gribou.dev counts its visits with PostHog. The count is `site/visits.js`, which the site build adds to its own copy of the page: the `/about/` page of a Gribou server, the widget and the server carry no analytics. It sets no cookie, keeps nothing in the browser and records no screen. It sends a page view and a few named events (the demo was opened, a comment was posted, a command was copied, a link was followed), never what a visitor drew or wrote. A browser that sends Do Not Track is not counted. The requests go to the site's own origin under `/m/`, and `site/worker.js` passes them on to PostHog. With no key in `site/visits.js`, the build adds nothing.

`npm run check` covers the Worker (`src/`). The widget is bundled by esbuild, which does not check types.

`npm test` runs two scripts against the Worker in workerd (Miniflare, which comes with wrangler), each with empty storage and without `annotate.config.json`. `scripts/test-login.mjs` puts a stand-in for Cloudflare Access in front and covers `/auth/login`: who gets a token, which return addresses are refused, when the question appears and which answers count. Its `--pages=<dir>` flag writes the question pages it received, to look at them in a browser. `scripts/test-local.mjs` covers local mode: the sign-in at a loopback address, the refusal under any other host name, one round of a person and their AI on a comment, and the 501 answers.

`npm run build` also writes the extension's three files when it knows the server's address: an unpacked extension loaded from `extension/` runs the new build after a reload of its card.

`npm run leaks` is for a fork that is public and also carries a deployment. It takes the host names, emails, ids and room names of `annotate.config.json`, adds the words of `leakCheck.words`, and looks for all of them in the files git tracks. `npm run leaks -- --history` looks through every commit too, files and messages (`--history main` for the commits of one branch). An entry of `leakCheck.allow` such as `"README.md: example.org"` lets one word stay in one file.

## Credits

- Gribou was built at La Tranchée, which uses it to review pages with its clients.
- Typeface: [Allo](https://allo.joshpuckett.me) by Josh Puckett, under the SIL Open Font License 1.1 (`public/fonts/allo-1.1.0/OFL.txt`, which also credits The Inter Project Authors).
- [modern-screenshot](https://github.com/qq15725/modern-screenshot) renders the fallback screenshots, and [marked](https://github.com/markedjs/marked) turns message bodies into email HTML for the Mailchimp bridge.

## Licence

MIT, in `LICENSE`. The typeface in `public/fonts/allo-1.1.0` keeps its own licence, the SIL Open Font License 1.1 (`OFL.txt` in that folder).
